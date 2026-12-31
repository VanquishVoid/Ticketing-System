const $ = s => document.querySelector(s);
const safe = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const levels=['Urgent','High','Normal','Low'], states=['Open','In progress','Waiting','Solved'];
const minute=60000;
let data=[], people=[], me, staff;
const roles=['user','agent','admin'];
const fields = `<label>Full name<input name="name" autocomplete="name" maxlength="60" required></label>`;
const email = '<label>Email<input name="email" type="email" autocomplete="username" required maxlength="254"></label>';
const password = '<label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>';
function passwordControls(form){
  for(const input of form.querySelectorAll('input[type=password]:not([name=token])')){
    const label=input.parentElement;
    const group=document.createElement('div');
    group.className='password-field';
    label.before(group);
    group.append(label);
    const toggle=document.createElement('button');
    toggle.type='button';
    function reveal(visible){
      input.type=visible?'text':'password';
      toggle.textContent=visible?'Hide':'Show';
      toggle.setAttribute('aria-label',toggle.textContent+' '+label.firstChild.textContent.toLowerCase());
    }
    reveal(false);
    toggle.onclick=()=>reveal(input.type==='password');
    group.append(toggle);
    const hint=document.createElement('span');
    function validate(){
      const remaining=12-input.value.trim().length;
      const message=remaining+' more character'+(remaining===1?'':'s')+' needed.';
      hint.textContent=!input.value?'At least 12 characters. Try a phrase of 15 or more.':remaining>0?message:'Minimum length met.';
      input.setCustomValidity(input.value && remaining>0?message:'');
    }
    if(input.autocomplete==='new-password'){
      hint.id='password-hint-'+(form.closest('section')?.id || 'form');
      hint.className='password-hint';
      input.setAttribute('aria-describedby',hint.id);
      group.after(hint);
      input.oninput=validate;
      validate();
    }
    form.addEventListener('reset',()=>{
      reveal(false);
      if(input.autocomplete==='new-password')queueMicrotask(validate);
    });
  }
}
const values=form=>Object.fromEntries(new FormData(form));
const initials=name=>safe(name.trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase());
function avatar(name){
  const tone=Array.from(name).reduce((n,c)=>n+c.codePointAt(0),0)%5;
  return `<span aria-hidden="true" class="avatar tone-${tone}">${initials(name)}</span>`;
}
let timer;
function notify(message){
  const el=$('#notice');
  ($('dialog').open?$('dialog'):document.body).append(el);
  el.textContent=message;
  el.hidden=false;
  clearTimeout(timer);
  timer=setTimeout(()=>el.hidden=true,5000);
}
async function request(path,body){
  const res=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const result=await res.json();
  if(!res.ok){
    if(res.status===401 && me && path!=='password') location.reload();
    throw Error(result.error);
  }
  return result;
}
function submit(form,fn){
  passwordControls(form);
  form.onsubmit=async e=>{
    e.preventDefault();
    const btn=form.querySelector('.primary');
    if(btn.disabled)return;
    btn.disabled=true;
    try{await fn(values(form))}catch(err){notify(err.message)}
    finally{btn.disabled=false}
  };
}
function welcome(state){
  $('.brand').href='#home';
  $('#welcome').hidden=false;
  function navigate(){
    const home=!state.setup&&!['#login','#register'].includes(location.hash);
    $('#welcome').classList.toggle('landing',home);
    $('#notice').hidden=true;
    if(home){
      document.title='Relay · Harborview College';
      $('#auth').innerHTML=`<h1>Campus support,<br>simplified<span>.</span></h1>
        <p>Report IT and facilities issues and track your requests in one place.</p>
        <div class="actions"><a class="primary" href="#login">Sign in
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h17m-7-7 7 7-7 7"/></svg></a>
        <a id="register" href="#register">Request access</a></div>`;
    }else if(!state.setup && location.hash==='#register')register();
    else auth(state);
    $('#auth h1').tabIndex=-1;
    $('#auth h1').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  window.addEventListener('hashchange',navigate);
  navigate();
}
function auth({setup,hosted}){
  const title=setup?'Create your admin account':'Welcome back';
  document.title=title+' · Relay';
  $('#auth').hidden=false;
  $('#auth').innerHTML=`<h1>${title}</h1>
    <p>${setup?'Set up Harborview College support.':'Sign in with your campus account.'}</p>
    <form>${setup?fields:''}${email}${setup?password:'<label>Password<input name="password" type="password" autocomplete="current-password" required></label>'}
    ${setup&&hosted?'<label>Setup key<input type="password" name="token" required></label>':''}
    <button class="primary">${setup?'Create account':'Sign in'}</button></form>
    ${setup?'':'<div class="switch">New to Relay? <a href="#register">Request access</a></div>'}`;
  submit($('#auth form'),async body=>{
    await request(setup?'setup':'login',body);
    history.replaceState(null,'','/');location.reload();
  });
}
async function refresh(){
  const state=await request('state');
  if(!state.user){
    if(me)location.reload();
    else welcome(state);
    return false;
  }
  if(me && (me.id!==state.user.id || me.role!==state.user.role)){
    location.reload();
    return false;
  }
  me=state.user;
  staff=me.role!=='user';
  data=state.tickets;
  people=state.people;
  departments=state.departments;
  categories=state.categories;
  alerts=state.alerts;
  notifications();
  loadOptions(options.elements.department,departments);
  loadOptions(options.elements.category,categories);
  if($('#peopleLink'))$('#peopleLink').textContent=people.some(p=>p.approval==='pending')?'People · Requests':'People';
  const owner=options.elements.owner;
  const previous=owner.value;
  owner.length=1;
  owner.add(new Option('Unassigned','none'));
  for(const p of people.filter(p=>p.active&&p.role!=='user'))owner.add(new Option(p.name,p.id));
  owner.value=previous;
  if(owner.selectedIndex<0)owner.selectedIndex=0;
  return true;
}
function roleOptions(role){
  return roles.map(r=>`<option ${r===role?'selected':''}>${r}</option>`).join('');
}
function settings(team){
  const panel=$('#settings');
  if(!team){
    panel.innerHTML=`<h1>Account</h1><small>${safe(me.email)} · ${me.role}</small>
      <form><label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
      ${password}<button class="primary">Change password</button></form>`;
    submit($('#settings form'),async body=>{
      await request('password',body);
      $('#settings form').reset();
      notify('Password changed. Other sessions have been signed out.');
    });
    return;
  }
  const pending=people.filter(p=>p.approval==='pending');
  panel.innerHTML=`<h1>People</h1>
    ${pending.length?`<h2>Access requests</h2><small>Verify the employee’s campus identity before approval.</small>
      ${pending.map(p=>`<div class="member pending" data-id="${p.id}"><div><b>${safe(p.name)}</b><small>${safe(p.email)}</small></div>
        <button data-approve="no">Decline</button><button class="primary" data-approve="yes">Approve</button></div>`).join('')}`:''}
    <h2>Accounts</h2><details><summary>Add account</summary>
    <form>${fields}${email}<label>Role<select name="role">${roleOptions('user')}</select></label>
    <label id="agentScope" hidden>Agent department<select name="department"><option value="">All departments</option>${optionsFor(departments)}</select></label>
    ${password}<button class="primary">Create account</button></form></details>
    ${people.filter(p=>p.approval==='approved').map(p=>`<div class="member" data-id="${p.id}">${avatar(p.name)}
      <div><b>${safe(p.name)}</b><small>${safe(p.email)}</small></div>
      ${p.id===me.id?'<small>You · admin</small>':`<select aria-label="Role for ${safe(p.name)}">${roleOptions(p.role)}</select>
      <select class="scope" aria-label="Department for ${safe(p.name)}" ${p.role==='agent'?'':'hidden'}><option value="">All departments</option>${optionsFor(departments,p.department)}</select>
      <button>${p.active?'Disable':'Enable'}</button>`}</div>`).join('')}`;
  reviewPeople();
  $('#settings [name=role]').onchange=e=>$('#agentScope').hidden=e.target.value!=='agent';
  submit($('#settings form'),async body=>{
    await request('users',body);
    await refresh();
    settings(true);
    notify('Account created.');
  });
  for(const row of panel.querySelectorAll('.member:not(.pending)')){
    const p=people.find(item=>item.id===Number(row.dataset.id));
    if(p.id===me.id)continue;
    const select=row.querySelector('select');
    const scope=row.querySelector('.scope');
    scope.onchange=()=>update(Boolean(p.active));
    async function update(active){
      try{
        await request('member',{id:p.id,role:select.value,active,department:scope.value});
        await refresh();
        settings(true);
        notify('Access updated.');
      }catch(err){select.value=p.role;scope.value=p.department||'';notify(err.message)}
    }
    select.onchange=()=>{
      if(confirm('Change access for '+p.email+' to '+select.value+'?'))update(Boolean(p.active));
      else select.value=p.role;
    };
    row.querySelector('button').onclick=()=>{
      if(confirm((p.active?'Disable ':'Enable ')+p.email+'?'))update(!p.active);
    };
  }
}
async function start(){
  if(!await refresh())return;
  document.body.classList.remove('guest');
  $('main').hidden=false;
  $('.profile').innerHTML=initials(me.name);
  $('nav a[href="#mine"]').hidden=!staff;
  if(!staff)views.inbox=$('nav a').textContent='My tickets';
  $('#account').innerHTML=`<b>${safe(me.name)}</b><small>${me.role}</small>
    ${me.role==='admin'?'<a id="peopleLink" href="#people">People</a><a href="#directory">Service directory</a>':''}
    ${staff?`<a href="#analytics">${me.role==='admin'?'Analytics & reports':'Queue overview'}</a>`:''}
    <a href="#settings">Account</a><button>Sign out</button>`;
  $('#account button').onclick=async()=>{
    try{await request('logout',{});history.replaceState(null,'','/');location.reload()}catch(err){notify(err.message)}
  };
  window.addEventListener('hashchange',render);
  render();
  let polling=false, pendingRender=false;
  async function poll(){
    if(polling||document.hidden||$('dialog').open||options.matches(':popover-open')||$('#alerts').matches(':popover-open'))return;
    polling=true;
    try{
      const snapshot=()=>JSON.stringify([data,people,departments,categories]);
      const old=snapshot();
      if(await refresh() && !$('dialog').open){
        pendingRender ||= old!==snapshot();
        const removed=!$('article').hidden&&!data.some(t=>t.id===Number(location.hash.split('/')[1]));
        const editing=document.activeElement.matches('select,textarea,input') || $('#settings:not([hidden]) details[open]') ||
          Array.from(document.querySelectorAll('#settings:not([hidden]) form input')).some(input=>input.value) ||
          $('#account').matches(':popover-open') || $('#alerts').matches(':popover-open') || options.matches(':popover-open');
        if(removed || (pendingRender&&!editing)){
          const y=scrollY;
          const file=$('article:not([hidden]) #reply input[type=file]');
          render();
          if(!removed&&file?.files.length&&$('#reply'))$('#reply input[type=file]').replaceWith(file);
          pendingRender=false;
          scrollTo(0,y);
          if(removed)notify('This ticket is no longer in your queue.');
        }else if(!$('#queue').hidden)list();
      }
      const opened=data.find(t=>t.id===Number(location.hash.split("/")[1]));
      if(opened && $("#due"))$("#due").textContent=deadline(opened);
    }catch(err){notify(err.message)}
    finally{polling=false}
  }
  setInterval(poll,10000);
  window.addEventListener('focus',poll);
}
const views = {inbox:'Inbox', mine:'My tickets', resolved:'Resolved'};
const drafts = new Map();
const options = $('#options'), query = $('#query');
const choices={status:states.slice(0,3),priority:levels};
for (const [key, values] of Object.entries(choices)) {
  for (const value of values) options.elements[key].add(new Option(value,value));
}
let view = 'inbox';
const label = s => s==='Solved' ? 'Resolved' : s;
const latest = t => t.messages.at(-1).time;
const time = ms => new Date(ms).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
function day(ms){
  const date = new Date(ms), today = new Date();
  if(date.toDateString()===today.toDateString()) return 'Today';
  today.setDate(today.getDate()-1);
  if(date.toDateString()===today.toDateString()) return 'Yesterday';
  return date.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
}
function deadline(t){
  const n = Math.ceil((t.due-Date.now())/minute);
  return t.status==='Solved'?'Resolved':n<=0?'Overdue':'Due in '+(n<60?n+'m':Math.floor(n/60)+'h '+n%60+'m');
}
function list(){
  const q = query.value.trim().toLowerCase();
  const {sort,...filters} = Object.fromEntries(new FormData(options));
  const active = Object.entries(filters).filter(([,v])=>v);
  const filtered=active.length>0 || sort!=='Latest';
  $('#filter').classList.toggle('applied',filtered);
  $('#clear').hidden=!filtered&&!q;
  const rows = data.filter(t=>{
    if((view==='resolved') !== (t.status==='Solved') || (view==='mine' && t.owner!==me.id)) return false;
    if(!active.every(([k,v])=>String(t[k]??'none')===v)) return false;
    return [t.title,t.person,t.department,t.category,t.room,'#'+t.id,people.find(p=>p.id===t.owner)?.name,t.priority,label(t.status),...t.messages.map(m=>m.body)].join(' ').toLowerCase().includes(q);
  });
  const compare = {
    Latest:(a,b)=>latest(b)-latest(a),
    Priority:(a,b)=>levels.indexOf(a.priority)-levels.indexOf(b.priority)||a.id-b.id,
    'Due first':(a,b)=>a.due-b.due
  };
  rows.sort(compare[sort]);
  let group = '';
  $('#list').innerHTML = rows.map(t=>{
    const date = day(latest(t));
    const next = sort==='Latest'?date:sort==='Priority'?t.priority:'By deadline';
    const heading = next!==group ? `<h2>${next}</h2>` : '';
    group = next;
    const stamp = sort==='Due first'?deadline(t):sort==='Latest'||date==='Today'?time(latest(t)):date;
    return `${heading}<a class="ticket" href="#${view}/${t.id}">
      ${avatar(t.person)}<div><b>${safe(t.title)}</b><small>${safe(staff?t.person:t.category)} · ${safe(t.department)} · #${t.id}</small></div>
      <span class="status"><i class="s${states.indexOf(t.status)}"></i>${label(t.status)}</span>
      <time>${stamp}</time></a>`;
  }).join('') || emptyState(q || active.length);
}
function emptyState(searching){
  const [title,copy]=searching?['No matching tickets','Try a different search or clear your filters.']:
    view==='resolved'?['No resolved tickets yet','Finished conversations will appear here.']:
    view==='mine'?['Nothing assigned to you','Open the inbox to pick up a ticket.']:
    staff?['Your inbox is clear','New support requests will appear here.']:
    ['How can we help?','Create a ticket to start a conversation with support.'];
  return `<div class="empty">
    <svg viewBox="0 0 100 84" aria-hidden="true">
      <path fill="#eef2ff" stroke="none" d="M10 54 25 24H75L90 54V72H10Z"/>
      <g transform="rotate(-9 49 35)"><rect x="26" y="10" width="46" height="50" rx="6" fill="white" stroke="#91a6f5"/>
      <path d="M37 24H60M37 32H54M37 40H47" stroke="#6884ed" stroke-width="3"/></g>
      <path fill="#dae4ff" stroke="#5072ec" d="M10 51H36Q40 62 50 62T64 51H90V70Q90 75 85 75H15Q10 75 10 70Z"/>
      <path d="M83 6V18M77 12H89M11 25H19M15 21V29" stroke="#244af0" stroke-width="2.5"/>
    </svg><strong>${title}</strong><p>${copy}</p>
    ${!searching && view==='mine'?'<a href="#inbox">Browse inbox →</a>':''}</div>`;
}

function field(t,key,title){
  const entries=key==='owner'?[['','Unassigned'],...people.filter(p=>p.active&&p.role!=='user'&&(!p.department||p.department===t.department)).map(p=>[p.id,p.name+' · #'+p.id])]:
    (key==='status'?states:key==='department'?departments:key==='category'?categories:levels).map(v=>[v,label(v)]);
  if(key==='owner'&&t.owner&&!entries.some(([id])=>id===t.owner))entries.push([t.owner,t.assignee+' · Previous']);
  return `<label>${title}<select name="${key}">${entries.map(([id,text])=>
    `<option value="${safe(id)}" ${t[key]===id?'selected':''}>${safe(text)}</option>`).join('')}</select></label>`;
}
function detail(t){
  const panel = $('article');
  const canWork=staff&&(!me.department||me.department===t.department);
  panel.innerHTML = `<div class="bar"><a href="#${view}">← ${views[view]}</a><time id="due"></time></div>
    <h1>${safe(t.title)}</h1><small>#${t.id} · ${safe(t.person)}${t.room?' · '+safe(t.room):''}</small>
    ${!canWork?`<div class="ack">${queueNote(t)}</div>`:''}
    ${canWork?`<div class="fields">${field(t,'status','Status')}${field(t,'priority','Priority')}${field(t,'owner','Assignee')}${field(t,'department','Department')}${field(t,'category','Category')}</div>`:`<p class="summary">${safe(t.department)} · ${safe(t.category)} · ${t.priority} priority</p>`}
    <div class="thread-title"><h2>Conversation</h2>${canWork&&!t.owner&&t.status!=='Solved'?'<button id="claim">Assign to me</button>':''}</div>
    <div id="thread"></div>
    <details class="history"><summary>Ticket history</summary>${t.history.map(e=>`<p>${safe(e.text)}<small>${safe(e.name)} · ${day(e.time)} · ${time(e.time)}</small></p>`).join('')||'<small>No recorded changes.</small>'}</details>
    <form id="reply"><textarea maxlength="10000" required rows="3" placeholder="Write a reply…" aria-label="Reply"></textarea>
    <label class="upload">Attach files · Up to 3 files, 5 MB total<input type="file" multiple accept=".png,.jpg,.jpeg,.txt,.pdf"></label>
    <div class="bar"><small>${!staff&&t.status==='Solved'?'Replying reopens this ticket.':'Ctrl / ⌘ + Enter to reply'}</small><button class="primary">Add reply</button></div></form>`;
  $('#due').textContent=deadline(t);
  $('#due').title=new Date(t.due).toLocaleString();
  if($('#claim'))$('#claim').onclick=()=>{
    const owner=panel.querySelector('[name=owner]');
    owner.dataset.claim='yes';owner.value=me.id;
    owner.dispatchEvent(new Event('change'));
  };

  panel.querySelectorAll('select').forEach(el=>el.onchange=async()=>{
    const value=el.name==='owner'?Number(el.value)||null:el.value;
    el.disabled=true;
    if($('#claim'))$('#claim').disabled=true;
    try{
      const claim=el.dataset.claim==='yes';delete el.dataset.claim;
      await request('update',{id:t.id,field:el.name,value,claim});
      t[el.name]=value;
      if(panel.contains(el)){
        $('#due').textContent=deadline(t);
        const oldFile=$('#reply input[type=file]');
        await refresh();
        if(!panel.contains(el))return;
        const next=data.find(x=>x.id===t.id);
        if(!next)location.hash='inbox';
        else{
          detail(next);
          if(oldFile.files.length)$('#reply input[type=file]').replaceWith(oldFile);
          panel.querySelector('select[name='+el.name+']')?.focus({preventScroll:true});
        }
        notify('Ticket updated.');
      }
    }catch(err){el.value=t[el.name]??'';notify(err.message)}
    finally{el.disabled=false;if($('#claim'))$('#claim').disabled=false}
  });
  function thread(){
    $('#thread').innerHTML=t.messages.map(m=>`<div class="message">${avatar(m.person)}<div>
      <b>${safe(m.person)}</b>${m.author===me.id?' <span class="you">You</span>':''} <time>${day(m.time)} · ${time(m.time)}</time><p>${safe(m.body)}</p>${m.files.map(f=>`<a class="file" href="/api/files/${f.id}" download>↓ ${safe(f.name)} · ${Math.ceil(f.size/1024)} KB</a>`).join('')}</div></div>`).join('');
  }
  thread();
  const input=$('#reply textarea');
  input.value=drafts.get(t.id)||'';
  input.oninput=()=>{
    drafts.set(t.id,input.value);
    $('#reply button').disabled=!input.value.trim();
  };
  input.oninput();
  input.onkeydown=e=>{
    if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.isComposing){
      e.preventDefault();
      if(input.value.trim())input.form.requestSubmit();
    }
  };

  submit($('#reply'),async()=>{
    await request('reply',{id:t.id,body:input.value,files:await attachments(input.form)});
    drafts.delete(t.id);
    await refresh();
    if(panel.contains(input)){
      render();
      $('#reply').scrollIntoView({block:'center'});
    }
  });
}
function reset(){
  options.reset();
  query.hidden=true;
  query.value='';
}
function render(){
  const [page,id]=location.hash.slice(1).split('/');
  const stats=staff&&page==='analytics';
  const manage=page==='settings'||(me.role==='admin'&&['people','directory'].includes(page));
  $('#settings').hidden=!manage;
  if(manage)page==='directory'?routing():settings(page==='people');
  const next=Object.hasOwn(views,page)&&(staff||page!=='mine')?page:'inbox';
  if(view!==next) reset();
  view=next;
  const t=data.find(row=>row.id===Number(id));
  const showList=!manage&&!stats&&!t;
  $('#account').hidePopover();$('#alerts').hidePopover();
  options.hidePopover();
  $('#queue').hidden=!showList;
  $('article').hidden=!t||stats||manage;
  if($('article').hidden)$('article').replaceChildren();
  $('#analytics').hidden=!stats;
  $('#heading').textContent=views[view];
  options.elements.status.closest('label').hidden=view==='resolved';
  options.elements.owner.closest('label').hidden=!staff||view==='mine';
  for(const a of document.querySelectorAll('nav a')){
    if(!manage && !stats && a.hash==='#'+view) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  document.title=(stats?'Analytics':t?t.title:views[view])+' · Relay';
  if(manage)document.title=(page==='people'?'People':page==='directory'?'Service directory':'Account')+' · Relay';
  else if(stats) analytics();
  else if(t) detail(t);
  else {portal();list()}
  window.scrollTo(0,0);
}
options.onchange=list;
options.onreset=()=>queueMicrotask(list);
options.onsubmit=e=>{e.preventDefault();options.hidePopover()};
query.oninput=list;
$('#clear').onclick=()=>{reset();list();$('#filter').focus()};
function search(){
  if($('#queue').hidden){
    location.hash=view;
    return;
  }
  query.hidden=false;
  query.focus();
}
$('#search').onclick=()=>{
  if($('#queue').hidden) window.addEventListener('hashchange',search,{once:true});
  search();
};
document.onkeydown=e=>{
  if(me && e.key==='/' && !e.target.matches('input,textarea,select') && !$('dialog').open){
    e.preventDefault();
    $('#search').click();
  }
  if(e.key==='Escape' && e.target===query){query.value='';query.hidden=true;list()}
};

$('#new').onclick=()=>{
  const sel=$('#create select[name=requester]');
  sel.parentElement.hidden=!staff;
  sel.length=0;
  for(const p of people.filter(p=>p.active))sel.add(new Option(p.name+' · #'+p.id,p.id));
  sel.value=me.id;
  $('#create').elements.department.innerHTML=optionsFor(me.department?[me.department]:departments,'IT');
  $('#create').elements.category.innerHTML=optionsFor(categories,'General');
  $('dialog').showModal();
};
$('#close').onclick=()=>$('dialog').close();
submit($('#create'),async body=>{
  const {id}=await request('tickets',{...body,requester:Number(body.requester),files:await attachments($('#create'))});
  $('dialog').close();
  $('#create').reset();
  reset();
  await refresh();
  location.hash='inbox/'+id;
});
