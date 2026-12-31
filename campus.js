let departments=[],categories=[],alerts=[];
const optionsFor=(list,chosen)=>list.map(name=>`<option ${name===chosen?'selected':''}>${safe(name)}</option>`).join('');
function loadOptions(select,list){
  const value=select.value;
  select.length=1;
  for(const name of list)select.add(new Option(name,name));
  if(list.includes(value))select.value=value;
}
function register(){
  document.title='Request access · Relay';
  $('#auth').innerHTML=`<h1>Request access</h1><p>Use your campus email. An administrator will review your request.</p>
    <form>${fields}${email}${password}<button class="primary">Request approval</button></form>
    <div class="switch">Already registered? <a href="#login">Sign in</a></div>`;
  submit($('#auth form'),async body=>{
    await request('register',body);
    $('#auth').innerHTML='<h1>Request sent</h1><p>Your account is waiting for campus approval. Sign in to check its status.</p><button class="primary">Back to sign in</button>';
    $('#auth button').onclick=()=>location.hash='login';
  });
}
async function attachments(form){
  const files=[...form.querySelector('input[type=file]').files];
  if(files.length>3||files.reduce((n,f)=>n+f.size,0)>5242880)throw Error('Choose up to 3 files, 5 MB total.');
  return Promise.all(files.map(f=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error('Unable to read file.'));
    reader.onload=()=>resolve({name:f.name,data:reader.result.split(',')[1]});
    reader.readAsDataURL(f);
  })));
}
function notifications(){
  const count=alerts.filter(n=>!n.seen).length;
  $('#bell span').hidden=!count;
  $('#bell span').textContent=count;
  $('#bell').setAttribute('aria-label','Notifications'+(count?', '+count+' unread':''));
  $('#alerts').innerHTML=`<div class="bar"><h2>Notifications</h2>${count?'<button id="readAll">Mark all read</button>':''}</div>`+
    (alerts.map(n=>`<button class="alert-row ${n.seen?'':'unread'}" data-id="${n.id}">
      <span>${safe(n.text)}</span><small>${n.ticket?'#'+n.ticket+' · ':''}${day(n.time)} · ${time(n.time)}</small></button>`).join('')||'<small>No notifications yet.</small>');
}
$('#alerts').onclick=async e=>{
  const btn=e.target.closest('button');
  if(!btn)return;
  const id=Number(btn.dataset.id)||null;
  const n=alerts.find(a=>a.id===id);
  try{
    await request('read',{id});
    await refresh();
    $('#alerts').hidePopover();
    if(!n)return;
    const t=data.find(t=>t.id===n.ticket);
    const target=t?(t.status==='Solved'?'resolved':'inbox')+'/'+t.id:me.role==='admin'?'people':'inbox';
    if(location.hash==='#'+target)render();else location.hash=target;
  }catch(err){notify(err.message)}
};
function routing(){
  const p=$('#settings');
  p.innerHTML='<h1>Service directory</h1><small>Harborview College · Campus support</small>'+
    [['department',departments],['category',categories]].map(([kind,list])=>`<div class="directory">
    <h2>${kind==='department'?'Departments':'Categories'}</h2>
    <p>${list.map(safe).join(' · ')}</p>
    <form data-kind="${kind}"><input name="name" placeholder="New ${kind}" aria-label="New ${kind}" required maxlength="40"><button class="primary">Add</button></form></div>`).join('');
  for(const f of p.querySelectorAll('form'))submit(f,async b=>{
    await request('directory',{kind:f.dataset.kind,name:b.name});await refresh();routing();
  });
}
function portal(){
  const el=$('#portal');
  el.hidden=staff||view!=='inbox';
  if(el.hidden)return;
  el.innerHTML=`<small>Harborview College · Employee support</small>
    <h1>What do you need help with?</h1>
    <div class="shortcuts">${[['IT','Classroom AV','Projector or display'],['IT','Network','Wi-Fi or network'],['Facilities','Maintenance','Room or equipment']].map(([dep,cat,title])=>
      `<button data-dep="${dep}" data-cat="${cat}">${title} <span>↗</span></button>`).join('')}</div>`;
  el.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn)return;
    $('#new').click();
    $('#create').elements.department.value=btn.dataset.dep;
    $('#create').elements.category.value=btn.dataset.cat;
  };
}
function queueNote(t){
  if(t.status==='Solved')return 'Resolved · Reply to reopen this request.';
  if(t.status==='Waiting')return 'Waiting for your reply.';
  if(t.assignee)return 'Assigned to '+safe(t.assignee)+' · '+safe(t.status);
  if(t.ahead==null)return safe(t.status);
  return `Request received · ${t.ahead===0?'First in the queue':t.ahead+' request'+(t.ahead===1?'':'s')+' ahead'}<small>Unassigned requests in ${safe(t.department)}, ordered by priority and then ticket number. Your position can change.</small>`;
}
function reviewPeople(){
  for(const button of document.querySelectorAll('[data-approve]'))button.onclick=async()=>{
    const approve=button.dataset.approve==='yes';
    const id=Number(button.closest('[data-id]').dataset.id);
    if(!approve&&!confirm('Decline this registration?'))return;
    button.disabled=true;
    try{
      await request('approval',{id,approve});
      await refresh();settings(true);notify(approve?'Employee approved.':'Registration declined.');
    }catch(err){notify(err.message)}finally{button.disabled=false}
  };
}
function downloadReport(rows){
  const cell=v=>{
    let text=String(v??'');
    if(/^[\s]*[=+@-]/.test(text))text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  };
  const csv=rows.map(r=>r.map(cell).join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));
  a.download='Harborview-tickets-'+new Date().toISOString().slice(0,10)+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
const reportFilter={department:'',range:'0'};
function analytics(){
  const panel=$('#analytics');
  const admin=me.role==='admin';
  panel.innerHTML=`<a href="#inbox">← Inbox</a><h1>${admin?'Analytics & reports':'Queue overview'}</h1>
    <div class="bar report"><select id="period" aria-label="Tickets created"><option value="0">All time</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select>
    <select id="dept" aria-label="Report department" ${me.department?'disabled':''}>${me.department?optionsFor([me.department],me.department):'<option value="">All departments</option>'+optionsFor(departments,reportFilter.department)}</select>
    ${admin?'<button class="primary" id="csv">Export CSV</button>':''}</div><div id="numbers"></div>`;
  $('#period').value=reportFilter.range;
  $('#period').onchange=e=>{reportFilter.range=e.target.value;analytics()};
  $('#dept').onchange=e=>{reportFilter.department=e.target.value;analytics()};
  const now=Date.now(),since=reportFilter.range==='0'?0:now-Number(reportFilter.range)*86400000;
  const department=me.department||reportFilter.department;
  const rows=data.filter(t=>t.messages[0].time>=since&&(!department||t.department===department));
  const active=rows.filter(t=>t.status!=='Solved');
  const average=key=>{
    const timed=rows.filter(t=>t[key]!=null);
    if(!timed.length)return '—';
    const duration=timed.reduce((sum,t)=>sum+t[key]-t.messages[0].time,0)/timed.length;
    if(duration<60000)return '&lt;1m';
    const minutes=Math.round(duration/60000);
    return minutes<60?minutes+'m':Math.floor(minutes/60)+'h '+minutes%60+'m';
  };
  const section=(name,key,values,format=v=>v)=>'<h2>'+name+'</h2>'+values.map(v=>{
    const n=rows.filter(t=>t[key]===v).length;
    const text=safe(format(v));
    return n||key==='status'?`<div class="metric"><span>${text}</span><progress aria-label="${text}" max="${rows.length||1}" value="${n}"></progress><b>${n}</b></div>`:'';
  }).join('');
  const stats=[['Created',rows.length],['Active',active.length],['Overdue',active.filter(t=>t.due<now).length],['Resolved',rows.length-active.length]];
  if(admin)stats.push(['Avg. first reply',average('response')],['Avg. resolution',average('resolved')]);
  $('#numbers').innerHTML='<div class="stats">'+stats.map(([k,v])=>`<div><small>${k}</small><b class="${k==='Overdue'&&v?'late':''}">${v}</b></div>`).join('')+'</div>'+
    '<small>Based on tickets created in the selected period. Averages include only recorded times.</small>'+
    (rows.length?section('Status','status',states,label)+section('Departments','department',departments)+section('Categories','category',categories)+
    (admin?section('Assignments','owner',[...new Set(rows.map(t=>t.owner))],id=>id?rows.find(t=>t.owner===id).assignee+' · #'+id:'Unassigned'):''):
    '<div class="empty"><strong>No tickets in this report</strong><p>Try a different period or department.</p></div>');
  if(admin)$('#csv').onclick=()=>{
    const iso=n=>n?new Date(n).toISOString():'';
    downloadReport([['Ticket','Subject','Requester','Department','Category','Location','Priority','Status','Assigned to','Created UTC','Due UTC','First reply UTC','Resolved UTC'],
      ...rows.map(t=>[t.id,t.title,t.person,t.department,t.category,t.room,t.priority,label(t.status),t.assignee,iso(t.messages[0].time),iso(t.due),iso(t.response),iso(t.resolved)])]);
  };
}
start().catch(err=>notify(location.protocol==='file:'?'Start Relay with npm start and open http://127.0.0.1:3210':err.message));
