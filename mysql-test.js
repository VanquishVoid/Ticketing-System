import {connect,tables} from './mysql.js';
import {spawnSync} from 'node:child_process';

for(const args of [['--test','test.js'],['campus-check.mjs']]){
  const db=await connect('qa');
  try{
    const [[{name}]]=await db.query('SELECT DATABASE() name');
    if(name!=='relay_qa')throw Error('Wrong test database');
    await db.beginTransaction();
    for(const table of [...tables].reverse())await db.query('DELETE FROM ??',[table]);
    await db.commit();
  }finally{await db.end()}
  const result=spawnSync(process.execPath,args,{env:{...process.env,RELAY_TEST_MYSQL:'1'},stdio:'inherit'});
  if(result.status!==0)process.exit(1);
}
