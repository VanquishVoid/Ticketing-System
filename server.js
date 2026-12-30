import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes, scrypt, timingSafeEqual, createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const port = Number(process.env.PORT || 3210);
const origin = process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:'+port;
const hosted = Boolean(process.env.PUBLIC_ORIGIN);
if(hosted && (!origin.startsWith('https://') || new URL(origin).origin!==origin))
  throw Error('PUBLIC_ORIGIN requires an HTTPS origin without a trailing slash');
if(!hosted && process.env.NODE_ENV==='production') throw Error('Set PUBLIC_ORIGIN');
const dir = process.env.DATA_DIR || './data';
mkdirSync(dir,{recursive:true});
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
function transaction(fn){
  db.exec('BEGIN IMMEDIATE');
  try {const result=fn();db.exec('COMMIT');return result}
  catch(e){db.exec('ROLLBACK');throw e}
}
const check=(ok,status=400,message='Check your entries and try again.')=>{
  if(!ok) throw Object.assign(Error(message),{status});
};
const field=(s,max)=>{
  check(typeof s==='string' && s.trim() && s.length<=max);
  return s.trim();
};
const roles=['admin','agent','user'], priorities=['Urgent','High','Normal','Low'];
const states=['Open','In progress','Waiting','Solved'];
const first=()=>!one('SELECT 1 FROM users LIMIT 1');
const token=()=>randomBytes(32).toString('hex');
const digest=s=>createHash('sha256').update(s).digest('hex');
const derive=promisify(scrypt);
let jobs=0;
async function hash(password,salt=token()){
  check(typeof password==='string' && password.length<=256);
  check(jobs<3,429,'Please try again shortly.');
  jobs++;
  try{
    const key=await derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
    return salt+':'+key.toString('hex');
  } finally{jobs--}
}
async function verify(password,secret){
  const result=await hash(password,secret?.split(':')[0]);
  check(secret && timingSafeEqual(Buffer.from(secret),Buffer.from(result)),401,'Incorrect email or password.');
}
function newPassword(p){
  check(typeof p==='string' && p.trim().length>=12 && p.length<=256,400,'Use 12 to 256 characters for your password.');
  return hash(p);
}
const limits=new Map();
setInterval(()=>{for(const [k,v] of limits) if(v.until<Date.now()) limits.delete(k)},60000).unref();
function limit(key,max){
  let slot=limits.get(key);
  if(!slot || slot.until<Date.now()) limits.set(key,slot={count:0,until:Date.now()+60000});
  check(++slot.count<=max,429,'Too many attempts. Please wait a minute.');
}
const cookieName=hosted?'__Host-relay':'relay';
const cookie=(res,value,seconds)=>res.setHeader('Set-Cookie',
  cookieName+'='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+seconds+(hosted?'; Secure':''));
const current=key=>one('SELECT id,name,email,role FROM users JOIN sessions ON user=id WHERE active=1 AND token=? AND expires>?',key,Date.now());
function login(res,id,key){
  const raw=token();
  run('DELETE FROM sessions WHERE expires<=? OR token=?',Date.now(),key);
  run('INSERT INTO sessions VALUES(?,?,?)',digest(raw),id,Date.now()+43200000);
  cookie(res,raw,43200);
}
function workspace(user){
  const staff=user.role!=='user';
  const people=staff?all('SELECT id,name,role,active'+(user.role==='admin'?',email':'')+' FROM users ORDER BY name'):[];
  const where=staff?'':' WHERE requester=?';
  const args=staff?[]:[user.id];
  const tickets=all('SELECT t.*,u.name person FROM tickets t JOIN users u ON requester=u.id'+where+' ORDER BY t.id DESC',...args);
  const map=new Map(tickets.map(t=>[t.id,{...t,messages:[]}]));
  for(const m of all('SELECT ticket,author,name person,body,time FROM messages m JOIN tickets t ON ticket=t.id JOIN users u ON author=u.id'+where+' ORDER BY m.id',...args)){
    map.get(m.ticket).messages.push(m);
  }
  return {user,people,tickets:[...map.values()]};
}
async function api(req,res,path){
  const key=digest((req.headers.cookie||'').split(/; */).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'');
  let user=current(key);
  if(req.method==='GET' && path==='/api/state')
    return user?workspace(user):{setup:first(),hosted};
  check(req.method==='POST' && req.headers.origin===origin && req.headers['content-type']==='application/json',403,'Invalid request origin.');
  let raw='';
  req.setEncoding('utf8');
  for await(const piece of req){raw+=piece;check(raw.length<=64000,413)}
  let b;
  try{b=JSON.parse(raw)}catch{check(false)}
  check(b && typeof b==='object');
  user=current(key);
  if(path==='/api/logout'){
    run('DELETE FROM sessions WHERE token=?',key);
    cookie(res,'',0);
    return {};
  }
  if(['/api/login','/api/setup','/api/users'].includes(path)){
    const email=field(b.email,254).toLowerCase();
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
    if(path==='/api/login'){
      limit('login',100);limit('email:'+email,10);
      const row=one('SELECT id,secret FROM users WHERE active=1 AND email=?',email);
      await verify(b.password,row?.secret);
      check(one('SELECT 1 FROM users WHERE id=? AND active=1 AND secret=?',row.id,row.secret),401);
      login(res,row.id,key);
      return {};
    }
    const setup=path==='/api/setup';
    if(setup){
      limit('setup',10);
      check(first() && (!hosted || (process.env.SETUP_TOKEN?.length>=32 && b.token===process.env.SETUP_TOKEN)),403,'Setup is locked or the setup key is incorrect.');
    }else check(user?.role==='admin',403);
    const role=setup?'admin':b.role;
    check(roles.includes(role));
    const name=field(b.name,60), secret=await newPassword(b.password);
    check(setup?first():current(key)?.role==='admin',403);
    check(!one('SELECT 1 FROM users WHERE email=?',email),409,'That email is already registered.');
    const id=run('INSERT INTO users(name,email,role,secret) VALUES(?,?,?,?)',name,email,role,secret).lastInsertRowid;
    if(setup) login(res,id,key);
    return {id};
  }
  check(user,401,'Please sign in again.');
  const staff=user.role!=='user';
  if(path==='/api/password'){
    limit('password:'+user.id,10);
    const old=one('SELECT secret FROM users WHERE id=?',user.id).secret;
    await verify(b.current,old);
    const secret=await newPassword(b.password);
    check(current(key),401);
    run('UPDATE users SET secret=? WHERE id=?',secret,user.id);
    run('DELETE FROM sessions WHERE user=?',user.id);
    login(res,user.id,key);
    return {};
  }
  if(path==='/api/member'){
    check(user.role==='admin' && b.id!==user.id,403,'You cannot edit your own role or access.');
    check(Number.isSafeInteger(b.id) && roles.includes(b.role) && typeof b.active==='boolean');
    transaction(()=>{
      check(run('UPDATE users SET role=?,active=? WHERE id=?',b.role,+b.active,b.id).changes,404);
      if(!b.active || b.role==='user') run('UPDATE tickets SET owner=NULL WHERE owner=?',b.id);
      run('DELETE FROM sessions WHERE user=?',b.id);
    });
    return {};
  }
  if(path==='/api/tickets'){
    const requester=staff?b.requester:user.id;
    check(Number.isSafeInteger(requester) && one('SELECT 1 FROM users WHERE active=1 AND id=?',requester));
    check(priorities.includes(b.priority));
    const due=Date.now()+3600000*[1,4,8,24][priorities.indexOf(b.priority)];
    return transaction(()=>{
      const id=run('INSERT INTO tickets(requester,title,priority,due) VALUES(?,?,?,?)',requester,field(b.title,120),b.priority,due).lastInsertRowid;
      run('INSERT INTO messages(ticket,author,body,time) VALUES(?,?,?,?)',id,user.id,field(b.body,10000),Date.now());
      return {id};
    });
  }
  check(Number.isSafeInteger(b.id));
  const ticket=one('SELECT * FROM tickets WHERE id=?',b.id);
  check(ticket && (staff || ticket.requester===user.id),404,'Ticket unavailable.');
  if(path==='/api/reply'){
    transaction(()=>{
      run('INSERT INTO messages(ticket,author,body,time) VALUES(?,?,?,?)',b.id,user.id,field(b.body,10000),Date.now());
      if(!staff && ['Waiting','Solved'].includes(ticket.status)) run("UPDATE tickets SET status='Open' WHERE id=?",b.id);
    });
    return {};
  }
  check(path==='/api/update' && staff,403,'Staff access required.');
  if(b.field==='owner'){
    check(b.value===null || (Number.isSafeInteger(b.value) && one("SELECT 1 FROM users WHERE id=? AND active=1 AND role!='user'",b.value)));
    run('UPDATE tickets SET owner=? WHERE id=?',b.value,b.id);
  }else if(b.field==='status'){
    check(states.includes(b.value));
    run('UPDATE tickets SET status=? WHERE id=?',b.value,b.id);
  }else{
    check(b.field==='priority' && priorities.includes(b.value));
    run('UPDATE tickets SET priority=? WHERE id=?',b.value,b.id);
  }
  return {};
}
const assets=new Map([['/','index.html'],['/app.js','app.js'],['/style.css','style.css']]);
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  res.setHeader('Content-Type','application/json; charset=utf-8');
  try{
    if(!hosted) check(req.headers.host===new URL(origin).host,403,'Open '+origin);
    if(req.method==='GET' && assets.has(req.url)){
      const file=assets.get(req.url);
      res.setHeader('Content-Type',({'index.html':'text/html','app.js':'text/javascript','style.css':'text/css'})[file]+'; charset=utf-8');
      return res.end(readFileSync(new URL(file,import.meta.url)));
    }
    if(req.url==='/health') return res.end('{"ok":true}');
    check(req.url.startsWith('/api/'),404);
    res.end(JSON.stringify(await api(req,res,req.url)));
  }catch(e){
    res.statusCode=e.status||500;
    if(!e.status) console.error(e.code||e.name);
    res.end(JSON.stringify({error:e.status?e.message:'Unable to complete request.'}));
  }
});
const bindAddress=hosted?(process.env.IP || '0.0.0.0'):'127.0.0.1';
server.listen(port,bindAddress,()=>console.log('Relay running at '+origin));

