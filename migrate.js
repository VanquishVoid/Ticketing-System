import {DatabaseSync,backup} from 'node:sqlite';
import {existsSync,renameSync,writeFileSync} from 'node:fs';
import {connect,tables,profile} from './mysql.js';

const mode=process.argv[2];
if(!['check','activate','verify'].includes(mode))throw Error('Expected check, activate or verify');
const live=mode==='verify';
if(!live&&existsSync(profile('active')))throw Error('Relay already active');
const src=new DatabaseSync('data/relay.sqlite',{readOnly:true});
const db=await connect(live?'active':'pending');
function canonical(rows,cols){
  return rows.map(row=>JSON.stringify(cols.map(c=>{
    const v=row[c];
    return v instanceof Uint8Array?{bytes:Buffer.from(v).toString('base64')}:v;
  }))).sort();
}
async function compare(table){
  const rows=src.prepare('SELECT * FROM '+table).all();
  const cols=src.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name);
  const [actual,fields]=await db.query('SELECT * FROM ??',[table]);
  if(fields.length!==cols.length||fields.some(f=>!cols.includes(f.name)))throw Error('Schema mismatch in '+table);
  const expected=canonical(rows,cols), result=canonical(actual,cols);
  if(result.length!==expected.length||expected.some((r,i)=>r!==result[i]))throw Error('Mismatch in '+table);
  console.log(table,rows.length,'verified');
}
try{
  src.exec('BEGIN');
  if(src.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||src.prepare('PRAGMA foreign_key_check').get())throw Error('SQLite integrity check failed');
  if(!src.prepare("SELECT id FROM users WHERE active=1 AND role='admin'").get())throw Error('No active admin');
  const names=src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  if(names.some(r=>!tables.includes(r.name)))throw Error('Unmapped SQLite table');
  if(mode==='activate'){
    const file='data/relay-cutover-'+Date.now()+'.sqlite';
    await backup(src,file);
    console.log('Backup',file);
  }
  await db.beginTransaction();
  if(!live){
    for(const table of tables){
      const [existing]=await db.query('SELECT 1 FROM ?? LIMIT 1',[table]);
      if(existing.length)throw Error('Nonempty destination '+table);
      for(const row of src.prepare('SELECT * FROM '+table).iterate()){
        const values=Object.values(row).map(v=>v instanceof Uint8Array?Buffer.from(v):v);
        const cols=Object.keys(row).map(c=>db.escapeId(c)).join(',');
        await db.execute('INSERT INTO '+table+' ('+cols+') VALUES ('+values.map(()=>'?').join(',')+')',values);
      }
    }
  }
  for(const table of tables)await compare(table);
  if(mode==='check'){
    await db.rollback();
    console.log('Dry run rolled back');
  }else{
    await db.commit();
    if(!live){
      for(const table of tables)await compare(table);
      writeFileSync('data/mysql.active','relay_db\n');
      renameSync(profile('pending'),profile('active'));
      console.log('MySQL activated');
    }
  }
}catch(e){
  await db.rollback();
  console.error(e.code||e.message);
  process.exitCode=1;
}finally{src.close();await db.end()}
