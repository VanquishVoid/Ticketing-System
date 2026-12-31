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
const current=key=>one('SELECT id,name,email,role,department FROM users JOIN sessions ON user=id WHERE active=1 AND token=? AND expires>?',key,Date.now());
function login(res,id,key){
  const raw=token();
  run('DELETE FROM sessions WHERE expires<=? OR token=?',Date.now(),key);
  run('INSERT INTO sessions VALUES(?,?,?)',digest(raw),id,Date.now()+43200000);
  cookie(res,raw,43200);
}
// Additive upgrade for workspaces created before departments and approvals.
transaction(()=>{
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
});
const names=kind=>all('SELECT name FROM directory WHERE kind=? ORDER BY name',kind).map(r=>r.name);
function routeName(kind,value){
  check(names(kind).includes(value),400,'Choose a valid '+kind+'.');
  return value;
}
function allowed(u,t){
  return u.role==='admin'||u.id===t.requester||(u.role==='agent'&&(!u.department||u.department===t.department));
}
function eligibleOwner(ticket){
  return one("SELECT id FROM users WHERE id=? AND active=1 AND role!='user' AND (department IS NULL OR department=?)",ticket.owner,ticket.department)?.id??null;
}
function alert(uid,text,ticket=null){
  run('INSERT INTO alerts(recipient,text,ticket,time) VALUES(?,?,?,?)',uid,text,ticket,Date.now());
}
function record(id,actor,text,acknowledge=false){
  const t=one('SELECT * FROM tickets WHERE id=?',id);
  run('INSERT INTO events(ticket,actor,text,time) VALUES(?,?,?,?)',id,actor,text,Date.now());
  if(acknowledge)alert(t.requester,'Request received · '+t.title,id);
  else if(actor!==t.requester)alert(t.requester,text,id);
  for(const u of all("SELECT id,role,department FROM users WHERE active=1 AND role!='user'")){
    if(u.id===actor||u.id===t.requester||!allowed(u,t))continue;
    if(!t.owner||u.id===t.owner||u.role==='admin')alert(u.id,text,id);
  }
}
function message(ticket,author,b){
  const mid=run('INSERT INTO messages(ticket,author,body,time) VALUES(?,?,?,?)',ticket,author,field(b.body,10000),Date.now()).lastInsertRowid;
  const files=b.files??[];
  check(Array.isArray(files)&&files.length<=3,400,'Attach up to three files.');
  let total=0;
  for(const f of files){
    const name=field(f?.name,140);
    check(!/[\\/\x00-\x1f\x7f]/.test(name)&&typeof f.data==='string');
    const bytes=Buffer.from(f.data,'base64');
    total+=bytes.length;
    check(bytes.length&&total<=5242880,400,'Files must be nonempty and total at most 5 MB.');
    const ext=name.toLowerCase().split('.').pop();
    const valid=ext==='png'?bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a':
      ['jpg','jpeg'].includes(ext)?bytes.subarray(0,3).toString('hex')==='ffd8ff':
      ext==='pdf'?bytes.subarray(0,5).toString()==='%PDF-':
      ext==='txt'&&!bytes.includes(0)&&!bytes.toString().includes('\uFFFD');
    check(valid,400,'Attach valid PNG, JPG, PDF or UTF-8 text files.');
    run('INSERT INTO files(message,name,bytes) VALUES(?,?,?)',mid,name,bytes);
  }
}
function workspace(user){
  const admin=user.role==='admin',staff=user.role!=='user';
  const people=staff?all('SELECT id,name,role,active,department'+(admin?',email,approval':'')+
    ' FROM users '+(admin?'':"WHERE active=1 AND approval='approved'")+' ORDER BY name'):[];
  const where=!staff?' WHERE t.requester=?':!admin&&user.department?' WHERE (t.department=? OR t.requester=?)':'';
  const args=!staff?[user.id]:where?[user.department,user.id]:[];
  const tickets=all('SELECT t.*,u.name person,o.name assignee FROM tickets t JOIN users u ON requester=u.id LEFT JOIN users o ON owner=o.id'+where+' ORDER BY t.id DESC',...args);
  const map=new Map(tickets.map(t=>[t.id,{...t,messages:[],history:[]}]));
  const messages=new Map();
  for(const m of all('SELECT m.id,ticket,author,name person,body,time FROM messages m JOIN tickets t ON ticket=t.id JOIN users u ON author=u.id'+where+' ORDER BY m.id',...args)){
    m.files=[];messages.set(m.id,m);map.get(m.ticket).messages.push(m);
  }
  for(const f of all('SELECT f.id,f.name,f.message,length(f.bytes) size FROM files f JOIN messages m ON f.message=m.id JOIN tickets t ON m.ticket=t.id'+where,...args))
    messages.get(f.message).files.push(f);
  for(const e of all('SELECT ticket,name,text,time FROM events e JOIN users u ON actor=u.id JOIN tickets t ON ticket=t.id'+where+' ORDER BY e.id DESC',...args))
    map.get(e.ticket).history.push(e);
  const waiting=all("SELECT id,department,priority FROM tickets WHERE owner IS NULL AND status='Open' ORDER BY id")
    .sort((a,b)=>priorities.indexOf(a.priority)-priorities.indexOf(b.priority));
  const counts=new Map();
  for(const t of waiting){
    const ahead=counts.get(t.department)||0;
    if(map.has(t.id))map.get(t.id).ahead=ahead;
    counts.set(t.department,ahead+1);
  }
  const alerts=all('SELECT * FROM alerts WHERE recipient=? ORDER BY id DESC LIMIT 100',user.id)
    .filter(n=>n.ticket?map.has(n.ticket):admin||n.text.startsWith('Welcome'));
  return {user,people,tickets:[...map.values()],alerts,departments:names('department'),categories:names('category')};
}
async function api(req,res,path){
  const key=digest((req.headers.cookie||'').split(/; */).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'');
  let user=current(key);
  if(req.method==='GET' && path==='/api/state')
    return user?workspace(user):{setup:first(),hosted};
  if(req.method==='GET' && /^\/api\/files\/\d+$/.test(path)){
    check(user,401);
    const id=Number(path.split('/').at(-1));
    const t=one('SELECT t.* FROM files f JOIN messages m ON f.message=m.id JOIN tickets t ON m.ticket=t.id WHERE f.id=?',id);
    check(t&&allowed(user,t),404,'File unavailable.');
    const file=one('SELECT name,bytes FROM files WHERE id=?',id);
    res.setHeader('Content-Type','application/octet-stream');
    res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replaceAll("'","%27"));
    res.end(file.bytes);
    return;
  }
  check(req.method==='POST' && req.headers.origin===origin && req.headers['content-type']==='application/json',403,'Invalid request origin.');
  let raw='';
  req.setEncoding('utf8');
  for await(const piece of req){raw+=piece;check(raw.length<=((user&&['/api/tickets','/api/reply'].includes(path))?7100000:64000),413,'Request too large.')}
  let b;
  try{b=JSON.parse(raw)}catch{check(false)}
  check(b && typeof b==='object');
  user=current(key);
  if(path==='/api/logout'){
    run('DELETE FROM sessions WHERE token=?',key);
    cookie(res,'',0);
    return {};
  }
  if(['/api/login','/api/register','/api/setup','/api/users'].includes(path)){
    const email=field(b.email,254).toLowerCase();
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
    if(path==='/api/register'){
      limit('join',15);
      check(!first(),403,'Set up the administrator first.');
      const name=field(b.name,60),secret=await newPassword(b.password);
      return transaction(()=>{
        const prev=one('SELECT id,approval FROM users WHERE email=?',email);
        check(!prev||prev.approval==='rejected',409,'This email already has an account or a pending request.');
        if(prev)run("UPDATE users SET name=?,secret=?,approval='pending',active=0,role='user' WHERE id=?",name,secret,prev.id);
        else run("INSERT INTO users(name,email,secret,role,active,approval) VALUES(?,?,?,'user',0,'pending')",name,email,secret);
        for(const a of all("SELECT id FROM users WHERE active=1 AND role='admin'"))alert(a.id,'Access requested by '+name);
        return {pending:true};
      });
    }
    if(path==='/api/login'){
      limit('login',100);limit('email:'+email,10);
      const row=one('SELECT id,secret,approval,active FROM users WHERE email=?',email);
      await verify(b.password,row?.secret);
      check(row.active,row.approval==='approved'?401:403,row.approval==='pending'?'Your request is waiting for campus approval.':row.approval==='rejected'?'Access was declined. Contact the campus office.':'Account disabled. Contact your administrator.');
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
    const dep=role==='agent'&&b.department?routeName('department',b.department):null;
    const id=run('INSERT INTO users(name,email,role,secret,department) VALUES(?,?,?,?,?)',name,email,role,secret,dep).lastInsertRowid;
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
  if(path==='/api/read'){
    check(b.id===null||Number.isSafeInteger(b.id));
    run('UPDATE alerts SET seen=1 WHERE recipient=? AND (? IS NULL OR id=?)',user.id,b.id,b.id);
    return {};
  }
  if(path==='/api/directory'){
    check(user.role==='admin',403);
    check(['department','category'].includes(b.kind));
    const name=field(b.name,40);
    check(run('INSERT OR IGNORE INTO directory VALUES(?,?)',b.kind,name).changes,409,'Already exists.');
    return {};
  }
  if(path==='/api/approval'){
    check(user.role==='admin',403);
    check(Number.isSafeInteger(b.id)&&typeof b.approve==='boolean');
    return transaction(()=>{
      check(run("UPDATE users SET approval=?,active=? WHERE id=? AND approval='pending' AND role='user'",b.approve?'approved':'rejected',+b.approve,b.id).changes,409,'Request already reviewed.');
      if(b.approve)alert(b.id,'Welcome to Harborview College support. Your account is approved.');
      return {};
    });
  }
  if(path==='/api/member'){
    check(user.role==='admin' && b.id!==user.id,403,'You cannot edit your own role or access.');
    check(Number.isSafeInteger(b.id) && roles.includes(b.role) && typeof b.active==='boolean');
    transaction(()=>{
      const dep=b.role==='agent'&&b.department?routeName('department',b.department):null;
      check(run("UPDATE users SET role=?,active=?,department=? WHERE id=? AND approval='approved'",b.role,+b.active,dep,b.id).changes,404);
      for(const t of all("SELECT id,department FROM tickets WHERE owner=? AND status!='Solved'",b.id)){
        if(!b.active||b.role==='user'||(dep&&t.department!==dep)){
          run("UPDATE tickets SET owner=NULL,status='Open' WHERE id=?",t.id);
          record(t.id,user.id,'Returned to the department queue');
        }
      }
      run('DELETE FROM sessions WHERE user=?',b.id);
    });
    return {};
  }
  if(path==='/api/tickets'){
    const requester=staff?b.requester:user.id;
    check(Number.isSafeInteger(requester) && one('SELECT 1 FROM users WHERE active=1 AND id=?',requester));
    check(priorities.includes(b.priority));
    const department=routeName('department',b.department??user.department??'IT');
    const category=routeName('category',b.category??'General');
    check(!user.department||user.department===department,403,'Select your support department.');
    const due=Date.now()+3600000*[1,4,8,24][priorities.indexOf(b.priority)];
    return transaction(()=>{
      const id=run('INSERT INTO tickets(requester,title,priority,due,department,category,room) VALUES(?,?,?,?,?,?,?)',requester,field(b.title,120),b.priority,due,department,category,b.room?field(b.room,90):'').lastInsertRowid;
      message(id,user.id,b);
      record(id,user.id,'New '+department+' ticket · '+category,true);
      return {id};
    });
  }
  check(Number.isSafeInteger(b.id));
  const ticket=one('SELECT * FROM tickets WHERE id=?',b.id);
  check(ticket&&allowed(user,ticket),404,'Ticket unavailable.');
  const support=staff&&(!user.department||ticket.department===user.department);
  if(path==='/api/reply'){
    return transaction(()=>{
      message(b.id,user.id,b);
      const reopen=(!support||ticket.requester===user.id)&&['Waiting','Solved'].includes(ticket.status);
      if(reopen){
        run("UPDATE tickets SET status='Open',resolved=NULL,owner=? WHERE id=?",eligibleOwner(ticket),b.id);
      }
      if(support&&user.id!==ticket.requester)run('UPDATE tickets SET response=COALESCE(response,?) WHERE id=?',Date.now(),b.id);
      record(b.id,user.id,reopen?'Reopened by '+user.name:'Reply from '+user.name);
      return {};
    });
  }
  check(path==='/api/update'&&support,403,'Staff access required.');
  return transaction(()=>{
    let text;
    if(b.field==='owner'){
      const owner=Number.isSafeInteger(b.value)&&one("SELECT name,department FROM users WHERE id=? AND active=1 AND role!='user'",b.value);
      check(b.value===null||(owner&&(!owner.department||owner.department===ticket.department)));
      if(b.claim)check(!ticket.owner&&b.value===user.id,409,'Already assigned. Refresh the ticket.');
      run("UPDATE tickets SET owner=?,status=CASE WHEN ? IS NULL AND status!='Solved' THEN 'Open' ELSE status END WHERE id=?",b.value,b.value,b.id);
      text=owner?'Assigned to '+owner.name:'Returned to the queue';
    }else if(b.field==='status'){
      check(states.includes(b.value));
      if(b.value!=='Solved'&&!eligibleOwner(ticket)){
        const next=b.value==='Open'?null:user.id;
        run('UPDATE tickets SET owner=? WHERE id=?',next,b.id);
        if(next)record(b.id,user.id,'Assigned to '+user.name);
      }
      run("UPDATE tickets SET status=?,resolved=CASE WHEN ?='Solved' THEN COALESCE(resolved,?) ELSE NULL END WHERE id=?",b.value,b.value,Date.now(),b.id);
      text='Status · '+(b.value==='Solved'?'Resolved':b.value);
    }else if(b.field==='department'){
      routeName('department',b.value);
      run("UPDATE tickets SET department=?,owner=NULL,status=CASE WHEN status='Solved' THEN status ELSE 'Open' END WHERE id=?",b.value,b.id);
      text='Transferred to '+b.value;
    }else if(b.field==='category'){
      run('UPDATE tickets SET category=? WHERE id=?',routeName('category',b.value),b.id);
      text='Category · '+b.value;
    }else{
      check(b.field==='priority'&&priorities.includes(b.value));
      run('UPDATE tickets SET priority=? WHERE id=?',b.value,b.id);
      text='Priority · '+b.value;
    }
    record(b.id,user.id,text);
    return {};
  });
}
const assets=new Map([['/','index.html'],['/app.js','app.js'],['/campus.js','campus.js'],['/style.css','style.css']]);
assets.set('/campus.png','campus.png');
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  res.setHeader('Content-Type','application/json; charset=utf-8');
  try{
    if(!hosted) check(req.headers.host===new URL(origin).host,403,'Open '+origin);
    if(req.method==='GET' && assets.has(req.url)){
      const file=assets.get(req.url);
      const mime={'index.html':'text/html','app.js':'text/javascript','campus.js':'text/javascript','style.css':'text/css'};
      res.setHeader('Content-Type',file==='campus.png'?'image/png':mime[file]+'; charset=utf-8');
      return res.end(readFileSync(new URL(file,import.meta.url)));
    }
    if(req.url==='/health') return res.end('{"ok":true}');
    check(req.url.startsWith('/api/'),404);
    const result=await api(req,res,req.url);
    if(!res.writableEnded)res.end(JSON.stringify(result));
  }catch(e){
    res.statusCode=e.status||500;
    if(!e.status) console.error(e.code||e.name);
    res.end(JSON.stringify({error:e.status?e.message:'Unable to complete request.'}));
  }
});
const bindAddress=hosted?(process.env.IP || '0.0.0.0'):'127.0.0.1';
server.listen(port,bindAddress,()=>console.log('Relay running at '+origin));

