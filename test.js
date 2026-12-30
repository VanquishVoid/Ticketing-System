import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

test('Relay accounts, ticket permissions, persistence and sessions',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'relay-test-'));
  const port=35000+Math.floor(Math.random()*10000);
  const origin='http://127.0.0.1:'+port;
  let child;
  async function start(){
    child=spawn(process.execPath,['server.js'],{env:{...process.env,PORT:port,DATA_DIR:dir,PUBLIC_ORIGIN:'',NODE_ENV:'test'},stdio:['ignore','pipe','inherit']});
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Server stopped')})]);
  }
  t.after(()=>child.kill());
  await start();
  function client(){
    let cookie='';
    return async (route,body,status=200,source=origin)=>{
      const res=await fetch(origin+'/api/'+route,{method:body?'POST':'GET',body:JSON.stringify(body),headers:{cookie,origin:source,'Content-Type':'application/json'}});
      const result=await res.json();
      assert.equal(res.status,status,route+' '+result.error);
      if(res.headers.has('set-cookie')){
        const header=res.headers.get('set-cookie');
        assert.match(header,/HttpOnly; SameSite=Strict/);
        cookie=header.split(';')[0];
      }
      return result;
    };
  }
  const admin=client(), agent=client(), user=client(), other=client();
  const password=randomUUID();
  const account=role=>({role,name:role,email:role+'@example.test',password});
  assert.equal((await admin('state')).setup,true);
  await admin('setup',account('admin'),403,'https://example.test');
  await admin('setup',account('admin'));
  await other('setup',account('admin'),403);
  await other('tickets',{},401);
  for(const [role,call] of [['agent',agent],['user',user],['user2',other]]){
    const info=account(role);
    await admin('users',{...info,role:role==='agent'?'agent':'user'});
    await call('login',info);
  }
  await admin('member',{id:1,role:'user',active:false},403);
  await agent('users',account('admin'),403);
  await user('member',{id:3,role:'admin',active:true},403);
  await user('tickets',{title:'Empty',priority:'High',body:' '},400);
  const {id}=await user('tickets',{title:'Help',body:'Private',priority:'High',requester:4});
  assert.equal((await user('state')).tickets[0].requester,3);
  assert.deepEqual((await other('state')).tickets,[]);
  await other('reply',{id,body:'Not mine'},404);
  await user('update',{id,field:'status',value:'Solved'},403);
  await agent('update',{id,field:'owner',value:3},400);
  await agent('update',{id,field:'owner',value:2});
  await agent('reply',{id,body:'Fixed'});
  await agent('update',{id,field:'status',value:'Solved'});
  await user('reply',{id,body:'Still broken'});
  const exit=once(child,'exit');
  child.kill();
  await exit;
  await start();
  const ticket=(await admin('state')).tickets[0];
  assert.equal(ticket.messages.length,3);
  assert.equal(ticket.status,'Open');
  assert.equal(ticket.owner,2);
  await admin('member',{id:2,role:'agent',active:false});
  assert.equal((await agent('state')).user,undefined);
  await agent('login',account('agent'),401);
  await user('password',{current:password,password:randomUUID()});
  await user('logout',{});
  await user('login',account('user'),401);
  assert.equal((await fetch(origin+'/data/relay.sqlite')).status,404);
});
