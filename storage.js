import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {connect,profile} from './mysql.js';

function sqlite(dir){
  const db = new DatabaseSync(join(dir,'relay.sqlite'));
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=${process.env.SQLITE_JOURNAL==='DELETE'?'DELETE':'WAL'};
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, secret TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','agent','admin')), active INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token TEXT PRIMARY KEY, user INTEGER REFERENCES users, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tickets(
      id INTEGER PRIMARY KEY, requester INTEGER REFERENCES users NOT NULL, title TEXT NOT NULL,
      priority TEXT NOT NULL, status TEXT DEFAULT 'Open', owner INTEGER REFERENCES users, due INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY, ticket INTEGER REFERENCES tickets, author INTEGER REFERENCES users,
      body TEXT NOT NULL, time INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_ticket ON messages(ticket,id);
    CREATE INDEX IF NOT EXISTS by_requester ON tickets(requester);
  `);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  // Additive upgrade for workspaces created before departments and approvals.
  db.exec('BEGIN IMMEDIATE');
  try{
    db.exec(`
      CREATE TABLE IF NOT EXISTS directory(kind TEXT, name TEXT COLLATE NOCASE, PRIMARY KEY(kind,name));
      CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY, recipient INTEGER REFERENCES users,
        ticket INTEGER REFERENCES tickets, text TEXT, time INTEGER, seen INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS alertRecipient ON alerts(recipient,id);
      CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY,message INTEGER REFERENCES messages,
        name TEXT,bytes BLOB);
      CREATE INDEX IF NOT EXISTS fileMessage ON files(message);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,ticket INTEGER REFERENCES tickets,
        actor INTEGER REFERENCES users,text TEXT,time INTEGER);
    `);
    for(const [table,columns] of Object.entries({
      users:{approval:"TEXT DEFAULT 'approved'",department:'TEXT'},
      tickets:{room:"TEXT DEFAULT ''",department:"TEXT DEFAULT 'IT'",category:"TEXT DEFAULT 'General'",resolved:'INTEGER',response:'INTEGER'}
    })){
      const existing=all('PRAGMA table_info('+table+')');
      for(const [key,type] of Object.entries(columns))
        if(!existing.some(c=>c.name===key))db.exec('ALTER TABLE '+table+' ADD COLUMN '+key+' '+type);
    }
    for(const [kind,names] of Object.entries({department:['IT','Facilities'],category:['General','Hardware','Software','Network','Access','Classroom AV','Equipment request','Maintenance','Electrical','Plumbing']}))
      for(const name of names)run('INSERT OR IGNORE INTO directory VALUES(?,?)',kind,name);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}
  return {one,all,run,exec:sql=>db.exec(sql)};
}

async function mysql(key){
  const pool=connect(key,true);
  let db=pool;
  const all=async(sql,...args)=>(await db.execute(sql,args))[0];
  const one=async(...args)=>(await all(...args))[0];
  const run=async(sql,...args)=>{
    const result=await all(sql.replace('INSERT OR IGNORE','INSERT IGNORE'),...args);
    return {changes:result.affectedRows,lastInsertRowid:result.insertId};
  };
  if(key==='qa'){
    for(const [kind,names] of Object.entries({department:['IT','Facilities'],category:['General','Hardware','Software','Network','Access','Classroom AV','Equipment request','Maintenance','Electrical','Plumbing']}))
      for(const name of names)await run('INSERT IGNORE INTO directory VALUES(?,?)',kind,name);
  }else if(!await one("SELECT id FROM users WHERE role='admin' AND active=1 LIMIT 1")){
    throw Error('Missing Relay administrator');
  }
  return {
    one,all,run,exec:sql=>db.query(sql),
    async acquire(){db=await pool.getConnection()},
    release(){db.release();db=pool}
  };
}

export async function storage(dir){
  const qa=process.env.RELAY_TEST_MYSQL==='1';
  if(qa&&(!process.env.DATA_DIR||process.env.NODE_ENV!=='test'))throw Error('QA requires a test directory');
  const live=!process.env.DATA_DIR&&(existsSync(join(dir,'mysql.active'))||
    (process.platform==='win32'&&existsSync(profile('active'))));
  const useMysql=qa||live;
  const db=useMysql?await mysql(qa?'qa':'active'):sqlite(dir);
  // One connection, one request at a time. Read the HTTP body before taking the connection.
  let tail=Promise.resolve();
  function request(fn){
    const task=tail.then(async()=>{
      if(useMysql)await db.acquire();
      try{
        await db.exec(useMysql?'START TRANSACTION':'BEGIN IMMEDIATE');
        const result=await fn();
        await db.exec('COMMIT');
        return result;
      }catch(e){await db.exec('ROLLBACK');throw e}
      finally{if(useMysql)db.release()}
    });
    tail=task.catch(()=>{});
    return task;
  }
  return {...db,request,engine:qa?'MySQL QA':live?'MySQL':'SQLite'};
}
