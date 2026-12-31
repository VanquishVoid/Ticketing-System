import mysql from 'mysql2/promise';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';

export const tables=['users','sessions','directory','tickets','messages','alerts','files','events'];
export const profile=key=>join(process.env.LOCALAPPDATA,'Relay',key+'.dpapi');
const local={host:'127.0.0.1',port:3306,ssl:{rejectUnauthorized:false},supportBigNumbers:true};
function protect(input,decode=false){
  const method=decode?'Unprotect':'Protect';
  const cmd='Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd());'+
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+method+'($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  return Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{
    input:Buffer.from(input).toString('base64'),windowsHide:true,encoding:'utf8'
  }).trim(),'base64');
}
export function connect(key,pool=false){
  const {user,password}=JSON.parse(protect(readFileSync(profile(key)),true));
  const config={...local,user,password,database:key==='qa'?'relay_qa':'relay_db'};
  return pool?mysql.createPool({...config,connectionLimit:1}):mysql.createConnection(config);
}

export async function prepare(password){
  const root=await mysql.createConnection({...local,user:'root',password});
  try{
    mkdirSync(join(process.env.LOCALAPPDATA,'Relay'),{recursive:true});
    for(const [key,db] of [['pending','relay_db'],['qa','relay_qa']]){
      if(existsSync(profile(key))||(key==='pending'&&existsSync(profile('active'))))continue;
      const auth={user:'relay_'+randomBytes(8).toString('hex'),password:randomBytes(28).toString('hex')+'A!7b'};
      const encrypted=protect(JSON.stringify(auth));
      await root.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin',[db]);
      await root.query('USE ??',[db]);
      for(const sql of readFileSync(new URL('./mysql.sql',import.meta.url),'utf8').split(';')){
        if(sql.trim())await root.query(sql);
      }
      await root.query("CREATE USER ?@'localhost' IDENTIFIED BY ? REQUIRE SSL",[auth.user,auth.password]);
      for(const table of tables)await root.query("GRANT SELECT,INSERT,UPDATE,DELETE ON ??.?? TO ?@'localhost'",[db,table,auth.user]);
      writeFileSync(profile(key),encrypted,{flag:'wx'});
      const check=await connect(key);
      await check.end();
    }
  }finally{await root.end()}
}
