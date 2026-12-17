'use strict';
{
const CFG=window.PLANNER_CONFIG||{};
const $=s=>document.querySelector(s);
const pad=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const shift=n=>{const d=new Date();return iso(new Date(d.getFullYear(),d.getMonth(),d.getDate()+n))};
const pISO=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today=()=>iso(new Date());
const dayName=s=>{if(s===shift(-1))return'yesterday';const d=pISO(s),n=(pISO(today())-d)/864e5;return n<7?d.toLocaleDateString('en-AU',{weekday:'long'}):d.toLocaleDateString('en-AU',{day:'numeric',month:'short'})};
const uid=p=>(p||'t')+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const lsGet=k=>{try{return localStorage.getItem(k)}catch(e){return null}},lsSet=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}};

let tasks=new Map(),people=new Map(),draws=new Map();
let view='today',justId=null,newIds=new Set(),picking=false,lastGone=null,pGroup='friend',undoP=null;
const sel=new Set();

/* ======================================================================
   Storage: everything is kept on this device first (works offline),
   and every change is queued and pushed to Supabase when signed in.
   ====================================================================== */
const LKEY='planner.data.v1',QKEY='planner.queue.v1';
const MAPS={task:()=>tasks,person:()=>people,draw:()=>draws};
function loadLocal(){try{const d=JSON.parse(lsGet(LKEY)||'{}');tasks=new Map((d.tasks||[]).map(x=>[x.id,x]));people=new Map((d.people||[]).map(x=>[x.id,x]));draws=new Map((d.draws||[]).map(x=>[x.id,x]))}catch(e){}}
function saveLocal(){lsSet(LKEY,JSON.stringify({tasks:[...tasks.values()],people:[...people.values()],draws:[...draws.values()]}))}
let queue=[];try{queue=JSON.parse(lsGet(QKEY)||'[]')}catch(e){}
const saveQ=()=>lsSet(QKEY,JSON.stringify(queue));
function enqueue(op){queue=queue.filter(q=>!(q.kind===op.kind&&q.id===op.id));queue.push(op);saveQ();flushSoon()}
const S={
  put(kind,o){MAPS[kind]().set(o.id,o);saveLocal();enqueue({op:'put',kind,id:o.id,data:o})},
  del(kind,id){MAPS[kind]().delete(id);saveLocal();enqueue({op:'del',kind,id})}
};

let sb=null,user=null,chan=null,flushing=false,pulled=false,sync='local',syncErr='';
const configured=()=>!!(CFG.supabaseUrl&&CFG.supabaseAnonKey&&window.supabase);
function setSync(s,err){sync=s;syncErr=err||'';showStatus();if($('#settings').open)renderSettings()}
async function initSync(){
  if(!configured()){setSync('local');return}
  sb=window.supabase.createClient(CFG.supabaseUrl,CFG.supabaseAnonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
  sb.auth.onAuthStateChange((ev,s)=>{const u=s?.user||null;if((u?.id||null)!==(user?.id||null)){user=u;setTimeout(onUser,0)}});
  const {data}=await sb.auth.getSession().catch(()=>({data:{}}));
  const u=data?.session?.user||null;
  if((u?.id||null)!==(user?.id||null)||!u){user=u;onUser()}
}
async function onUser(){
  if(chan){sb.removeChannel(chan);chan=null}
  pulled=false;
  if(!user){setSync('signedout');ensureDraw();render();return}
  const last=lsGet('planner.uid');
  if(last&&last!==user.id){tasks.clear();people.clear();draws.clear();queue=[];saveQ();saveLocal()}
  lsSet('planner.uid',user.id);
  setSync('syncing');render();
  await flush();await pull();
  chan=sb.channel('planner-'+user.id).on('postgres_changes',{event:'*',schema:'public',table:'items'},()=>pullSoon()).subscribe();
}
async function pull(){
  if(!sb||!user)return;
  if(!navigator.onLine){setSync('offline');return}
  const rows=[];
  for(let from=0;;from+=1000){
    const {data,error}=await sb.from('items').select('kind,id,data').eq('user_id',user.id).order('kind').order('id').range(from,from+999);
    if(error){setSync('error',error.message);return}
    rows.push(...data);if(data.length<1000)break;
  }
  const fresh={task:new Map(),person:new Map(),draw:new Map()};
  for(const r of rows)if(fresh[r.kind])fresh[r.kind].set(r.id,{...r.data,id:r.id});
  for(const q of queue){if(!fresh[q.kind])continue;if(q.op==='put')fresh[q.kind].set(q.id,q.data);else fresh[q.kind].delete(q.id)}
  tasks=fresh.task;people=fresh.person;draws=fresh.draw;saveLocal();pulled=true;
  setSync(queue.length?'syncing':'synced');ensureDraw();render();
}
let pullT;function pullSoon(){clearTimeout(pullT);pullT=setTimeout(()=>{if(!flushing&&!queue.length)pull();else pullSoon()},600)}
let flushT;function flushSoon(){clearTimeout(flushT);flushT=setTimeout(flush,250)}
async function flush(){
  if(!sb||!user||flushing||!queue.length)return;
  if(!navigator.onLine){setSync('offline');return}
  flushing=true;setSync('syncing');
  try{
    while(queue.length){
      const q=queue[0];let r;
      if(q.op==='put'){const{id,...rest}=q.data;r=await sb.from('items').upsert({user_id:user.id,kind:q.kind,id:q.id,data:rest,updated_at:new Date().toISOString()})}
      else r=await sb.from('items').delete().match({user_id:user.id,kind:q.kind,id:q.id});
      if(r.error)throw r.error;
      queue=queue.filter(x=>x!==q);saveQ();
    }
    setSync('synced');
  }catch(e){setSync(navigator.onLine?'error':'offline',e.message||String(e))}
  finally{flushing=false}
}
addEventListener('online',()=>{flush().then(pull)});
addEventListener('offline',()=>user&&setSync('offline'));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){head();if(user){flush().then(pull)}render()}});
setInterval(()=>{if(user&&document.visibilityState==='visible'){if(queue.length)flush();else pull()}},60000);

function showStatus(){
  const el=$('#status'),dot=c=>`<span class="dot ${c}"></span>`;
  const m={local:dot('')+'Saved on this device · <button data-s="open">Sync settings</button>',
    signedout:dot('')+'Saved on this device · <button data-s="open">Sign in to sync</button>',
    syncing:dot('busy')+'Syncing…',synced:dot('ok')+'Synced · <button data-s="open">Settings</button>',
    offline:dot('busy')+'Offline · changes will sync later',error:dot('bad')+'Couldn’t sync · <button data-s="open">Details</button>'};
  el.innerHTML=m[sync]||'';
}
$('#status').addEventListener('click',e=>{if(e.target.dataset.s==='open')openSettings()});

/* ---------- settings sheet: sign in, sign out, backup ---------- */
const X='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
let authMsg='',authOk=false,authBusy=false;
function renderSettings(){
  const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  let acct;
  if(!configured())acct=`<div class="box"><b>Sync isn’t set up</b><p>Tasks are saved on this device only. Add your Supabase details to <code>config.js</code> to sync between your phone and computer.</p></div>`;
  else if(!user)acct=`<form class="box" id="authf"><b>Sign in to sync</b><p>Use the same email and password on your iPhone and your computer.</p>
    <label>Email<input id="ae" type="email" autocomplete="username" required></label>
    <label>Password<input id="ap" type="password" autocomplete="current-password" minlength="6" required></label>
    <div class="msg${authOk?' ok':''}">${esc(authMsg)}</div>
    <div class="row"><button class="btn p" type="submit" data-m="in"${authBusy?' disabled':''}>Sign in</button><button class="btn" type="submit" data-m="up"${authBusy?' disabled':''}>Create account</button></div></form>`;
  else acct=`<div class="box"><b>Signed in</b><p>${esc(user.email||'')}</p><p>${sync==='error'?'<span class="dot bad"></span>Couldn’t sync: '+esc(syncErr):sync==='offline'?'<span class="dot busy"></span>Offline. Changes will sync when you’re back online.':sync==='syncing'?'<span class="dot busy"></span>Syncing…':'<span class="dot ok"></span>Up to date'}${queue.length?` · ${queue.length} change${queue.length>1?'s':''} waiting`:''}</p>
    <div class="row">${sync==='error'?'<button class="btn" data-s="retry">Try again</button>':''}<button class="btn" data-s="out">Sign out</button></div></div>`;
  const inst=standalone?'':isIOS?`<div class="box"><b>Install on this iPhone</b><p>In Safari, tap the Share button, then <b>Add to Home Screen</b>.</p></div>`:`<div class="box"><b>Install on this computer</b><p>Safari on Mac: <b>File → Add to Dock</b>. Chrome or Edge: the install icon in the address bar.</p>${deferredPrompt?'<div class="row"><button class="btn p" data-s="install">Install app</button></div>':''}</div>`;
  $('#shb').innerHTML=`<h2 id="sett">Settings<button data-s="close" aria-label="Close">${X}</button></h2>${acct}${inst}
  <div class="box"><b>Backup</b><p>Save a copy of all your tasks and people, or bring one back in.</p><div class="row"><button class="btn" data-s="export">Export</button><button class="btn" data-s="import">Import</button></div></div>`;
}
function openSettings(){authMsg='';renderSettings();const d=$('#settings');if(!d.open)d.showModal()}
$('#settings').addEventListener('click',async e=>{
  if(e.target===$('#settings'))return $('#settings').close();
  const a=e.target.closest('[data-s]')?.dataset.s;
  if(a==='close')$('#settings').close();
  if(a==='out'){await sb.auth.signOut().catch(()=>{});user=null;onUser();renderSettings()}
  if(a==='retry'){flush().then(pull)}
  if(a==='install'&&deferredPrompt){deferredPrompt.prompt();deferredPrompt=null;renderSettings()}
  if(a==='export')exportData();
  if(a==='import')$('#importf').click();
});
$('#settings').addEventListener('submit',async e=>{
  if(e.target.id!=='authf')return;e.preventDefault();
  const mode=e.submitter?.dataset.m||'in',email=$('#ae').value.trim(),password=$('#ap').value;
  authBusy=true;authMsg=mode==='in'?'Signing in…':'Creating your account…';authOk=true;renderSettings();$('#ae').value=email;$('#ap').value=password;
  const r=mode==='in'?await sb.auth.signInWithPassword({email,password}):await sb.auth.signUp({email,password,options:{emailRedirectTo:location.origin+location.pathname}});
  authBusy=false;
  if(r.error){authMsg=r.error.message;authOk=false}
  else if(mode==='up'&&!r.data.session){authMsg='Check your email to confirm your account, then sign in here.';authOk=true}
  else{authMsg='';$('#settings').close();toast('Signed in — syncing your tasks')}
  if($('#settings').open){renderSettings();const ae=$('#ae');if(ae){ae.value=email;$('#ap').value=password}}
});
function exportData(){
  const blob=new Blob([JSON.stringify({app:'task-planner',exported:new Date().toISOString(),tasks:[...tasks.values()],people:[...people.values()],draws:[...draws.values()]},null,2)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`planner-backup-${today()}.json`;document.body.append(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);
}
$('#importf').addEventListener('change',async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  try{const d=JSON.parse(await f.text());let n=0;
    for(const t of d.tasks||[])if(t&&t.id&&typeof t.title==='string'){S.put('task',t);n++}
    for(const p of d.people||[])if(p&&p.id&&typeof p.name==='string'){S.put('person',p);n++}
    for(const x of d.draws||[])if(x&&x.id&&x.pid&&!draws.has(x.id))S.put('draw',x);
    $('#settings').close();render();toast(`Imported ${n} item${n===1?'':'s'}`);
  }catch(err){toast('That file couldn’t be read')}
});

/* ---------- install prompt (Chrome / Edge) ---------- */
let deferredPrompt=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredPrompt=e});

/* ---------- lists ---------- */
const isToday=t=>!t.done&&t.due===today();
const isFollow=t=>!t.done&&t.due&&t.due<today();
const isAll=t=>!t.done&&!isToday(t)&&!isFollow(t);
const sort=a=>a.sort((x,y)=>(y.pri-x.pri)||(x.created-y.created));

function head(){const d=new Date(),h=d.getHours();$('#num').textContent=d.getDate();$('#mo').textContent=d.toLocaleDateString('en-AU',{month:'short'}).toUpperCase();$('#greet').textContent=h<12?'Good morning':h<17?'Good afternoon':'Good evening';$('#day').textContent=d.toLocaleDateString('en-AU',{weekday:'long',day:'numeric',month:'long'})}

/* ---------- adding ---------- */
const catOf=t=>t.cat==='personal'?'personal':'work',CATN={work:'Work',personal:'Personal'};
let addCat=lsGet('planner.cat')==='personal'?'personal':'work';
function setAddCat(c){addCat=c;const b=$('#cat');b.dataset.c=c;b.querySelector('span').textContent=CATN[c];b.setAttribute('aria-label',`New tasks are ${CATN[c]} tasks. Tap to switch`);lsSet('planner.cat',c)}
function make(raw,catIn){let s=raw.trim().replace(/\s+/g,' ');if(!s)return null;let pri=0,cat=catIn||addCat;s=s.replace(/(^|\s)#(work|w|job|personal|p|home|me)\b/gi,(m,sp,k)=>{cat=/^(work|w|job)$/i.test(k)?'work':'personal';return sp}).trim();if(/!+$/.test(s)){pri=1;s=s.replace(/\s*!+$/,'')}if(!s)return null;s=s[0].toUpperCase()+s.slice(1);return{id:uid('t'),title:s.slice(0,300),due:null,pri,cat,done:false,doneAt:null,created:Date.now()}}
function addMany(list){const ts=list.map(x=>make(x)).filter(Boolean);if(!ts.length)return;ts.forEach(t=>{newIds.add(t.id);S.put('task',t)});render();if(view!=='all')toast(ts.length===1?'Added to All tasks':`Added ${ts.length} tasks to All tasks`,false,'View',()=>setView('all'));setTimeout(()=>newIds.clear(),600)}
$('#cat').addEventListener('click',()=>setAddCat(addCat==='work'?'personal':'work'));
setAddCat(addCat);
$('#add').addEventListener('submit',e=>{e.preventDefault();stopDictation();addMany([$('#q').value]);$('#q').value=''});

/* ---------- dictation (where the browser supports it) ---------- */
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;let rec=null;
function stopDictation(){try{rec?.stop()}catch(e){}}
if(SR){
  $('#mic').hidden=false;
  $('#mic').addEventListener('click',()=>{
    if(rec){stopDictation();return}
    rec=new SR();rec.lang=navigator.language||'en-AU';rec.interimResults=true;rec.continuous=false;
    const before=$('#q').value.trim();
    rec.onresult=e=>{const t=[...e.results].map(r=>r[0].transcript).join(' ').trim();$('#q').value=(before?before+' ':'')+t};
    rec.onerror=e=>{if(e.error==='not-allowed'||e.error==='service-not-allowed')toast('Microphone access is off for this app')};
    rec.onend=()=>{rec=null;$('#mic').setAttribute('aria-pressed','false');$('#q').focus()};
    try{rec.start();$('#mic').setAttribute('aria-pressed','true')}catch(e){rec=null}
  });
}

/* ---------- task changes ---------- */
function put(t,quiet){S.put('task',t);if(!quiet)render()}
function upd(id,ch){const t=tasks.get(id);if(t)put({...t,...ch})}
function del(id){const t=tasks.get(id);if(!t)return;S.del('task',id);sel.delete(id);render();lastGone=t;toast('Deleted “'+t.title.slice(0,30)+'”',true)}

/* ---------- rendering ---------- */
const I={
 del:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
 sun:'<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
 back:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></svg>',
 check:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
 star:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>'};
const ck=t=>`<button class="ck" aria-label="${t.done?'Mark not done':'Complete'}: ${esc(t.title)}"></button>`;
const ti=t=>`<span class="ti" title="Tap to rename">${esc(t.title)}</span>`;
const cls=t=>`t c-${catOf(t)}${t.pri?' hi':''}${t.done?' dn':''}${t.id===justId?' just':''}${newIds.has(t.id)?' new':''}`;
const tag=t=>`<button class="tag ${catOf(t)}" data-a="cat" aria-label="${CATN[catOf(t)]} task. Tap to switch" title="Switch Work / Personal">${CATN[catOf(t)]}</button>`;
const star=t=>`<button class="ib star" data-a="star" aria-pressed="${!!t.pri}" aria-label="Important" title="Important">${I.star}</button>`;
const delB=`<button class="ib del" data-a="del" aria-label="Delete" title="Delete">${I.del}</button>`;
const rowAll=t=>`<li class="${cls(t)}" data-id="${esc(t.id)}">${ck(t)}<div class="tx">${ti(t)}<div class="mrow">${tag(t)}${t.due?`<span class="meta">Planned for ${esc(pISO(t.due).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'}))}</span>`:''}</div></div><div class="acts">${star(t)}<button class="ib sun" data-a="today" aria-label="Work on this today" title="Work on this today">${I.sun}</button>${delB}</div></li>`;
const rowToday=t=>`<li class="${cls(t)}" data-id="${esc(t.id)}">${ck(t)}<div class="tx">${ti(t)}<div class="mrow">${tag(t)}</div></div><div class="acts">${t.done?'':star(t)+`<button class="ib" data-a="all" aria-label="Move back to All tasks" title="Move back to All tasks">${I.back}</button>`}${delB}</div></li>`;
const rowDone=t=>{const dd=iso(new Date(t.doneAt||Date.now()));return`<li class="${cls(t)}" data-id="${esc(t.id)}">${ck(t)}<div class="tx">${ti(t)}<span class="meta">${t.closed?'Closed':'Done'} ${esc(dd===today()?'today':dayName(dd))}</span></div><div class="acts">${delB}</div></li>`};
const rowFollow=t=>`<li class="${cls(t)}" data-id="${esc(t.id)}"><div class="tx">${ti(t)}<div class="mrow">${tag(t)}<span class="meta late">Not finished ${esc(dayName(t.due))}</span></div><div class="acts"><button class="chip today" data-a="today">Do today</button><button class="chip" data-a="all">Back to All tasks</button><button class="chip" data-a="close">Close it off</button>${delB}</div></div></li>`;
const group=(h,a,r,extra='')=>a.length?`<h3><span>${esc(h)}</span><span>${a.length}</span></h3><ul class="${extra}">${a.map(r).join('')}</ul>`:'';
const ART={
 today:'<svg width="96" height="80" viewBox="0 0 96 80"><circle cx="48" cy="42" r="22" fill="var(--sun)"/><g stroke="var(--coral)" stroke-width="5" stroke-linecap="round"><path d="M48 6v6M48 72v4M12 42h6M78 42h6M22 16l4 4M70 64l4 4M74 16l-4 4M26 64l-4 4"/></g><path d="M38 42l7 7 13-14" fill="none" stroke="#151a2b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
 all:'<svg width="96" height="80" viewBox="0 0 96 80"><rect x="22" y="8" width="52" height="64" rx="10" fill="var(--blue)"/><rect x="32" y="22" width="32" height="6" rx="3" fill="#fff"/><rect x="32" y="36" width="24" height="6" rx="3" fill="#fff9"/><rect x="32" y="50" width="28" height="6" rx="3" fill="#fff9"/><circle cx="76" cy="14" r="9" fill="var(--sun)"/></svg>',
 people:'<svg width="96" height="80" viewBox="0 0 96 80"><circle cx="36" cy="30" r="14" fill="var(--coral)"/><path d="M12 70a24 22 0 0148 0z" fill="var(--coral)"/><circle cx="62" cy="34" r="12" fill="var(--pers)"/><path d="M42 70a20 19 0 0140 0z" fill="var(--pers)"/><circle cx="80" cy="14" r="8" fill="var(--sun)"/></svg>',
 follow:'<svg width="96" height="80" viewBox="0 0 96 80"><path d="M14 20h50a8 8 0 018 8v22a8 8 0 01-8 8H36l-14 12V58h-8a8 8 0 01-8-8V28a8 8 0 018-8z" fill="var(--sun)"/><path d="M27 39l7 7 13-14" fill="none" stroke="#151a2b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="80" cy="18" r="10" fill="var(--coral)"/></svg>'};
const emptyBox=(k,b,p)=>`<div class="empty">${ART[k]}<b>${b}</b>${p}</div>`;
function picker(first){
  const pool=sort([...tasks.values()].filter(isAll));
  if(!pool.length)return first?emptyBox('today','What would you like to work on today?','Add a task above — it lands in All tasks — then pick it for today.'):`<div class="pick"><p>Everything in All tasks is already planned. Add a new task above to pick more.</p><div class="vb"><span></span><button class="btn" data-a="pickclose">Done</button></div></div>`;
  for(const id of[...sel])if(!pool.some(t=>t.id===id))sel.delete(id);
  return`<div class="pick">${first?ART.today.replace('width="96" height="80"','width="72" height="60"'):''}<h4>${first?'What would you like to work on today?':'Pick more for today'}</h4><p>Choose from All tasks.</p>${pool.map(t=>`<label><input type="checkbox" data-pick="${esc(t.id)}"${sel.has(t.id)?' checked':''}><span><i class="pdot" style="background:var(${catOf(t)==='work'?'--work':'--pers'})" title="${CATN[catOf(t)]}"></i>${t.pri?'<b style="color:var(--coral)">! </b>':''}${esc(t.title)}</span></label>`).join('')}<div class="vb"><span>${first?'':'<button class="btn" data-a="pickclose">Cancel</button>'}</span><button class="btn p" data-a="plan"${sel.size?'':' disabled'}>${sel.size?`Add ${sel.size} to Today`:'Add to Today'}</button></div></div>`;
}
function counts(){const v=[...tasks.values()],t=today();return{all:v.filter(isAll).length,today:v.filter(isToday).length,follow:v.filter(isFollow).length,done:v.filter(x=>x.done).length,doneToday:v.filter(x=>x.done&&x.due===t&&x.doneAt&&iso(new Date(x.doneAt))===t).length}}
const cheer=(d,t)=>!t?'Nothing planned for today':d===t?`All ${t} done — nice work!`:d===0?`${t} planned for today`:d/t<.5?`${d} of ${t} done · warming up`:`${d} of ${t} done · nearly there`;

/* ---------- people: a daily, weighted draw ---------- */
const PDAYS=d=>d?Math.max(0,Math.round((pISO(today())-pISO(d))/864e5)):null;
const initials=n=>n.trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?';
const lastSpoke=p=>{const n=PDAYS(p.lastContact);return n==null?'Not contacted yet':n===0?'Spoke today':n===1?'Spoke yesterday':`Last spoke ${n} days ago`};
// Weight grows with time since you last spoke (never contacted counts as 45 days). A recent unanswered try lowers it for a few days.
function weight(p){const n=PDAYS(p.lastContact);let w=n==null?45:Math.min(n,90)+1;const tr=PDAYS(p.lastTry);if(tr!=null&&tr<3&&(!p.lastContact||p.lastTry>p.lastContact))w*=0.35;return Math.pow(w,1.5)}
function odds(){const a=[...people.values()],tot=a.reduce((s,p)=>s+weight(p),0)||1;return new Map(a.map(p=>[p.id,weight(p)/tot]))}
function seeded(str){let h=2166136261;for(const ch of str){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)}return()=>{h=Math.imul(h^(h>>>15),2246822507);h=Math.imul(h^(h>>>13),3266489909);return((h^=h>>>16)>>>0)/4294967296}}
function pick(exclude=[],salt=''){const a=[...people.values()].filter(p=>!exclude.includes(p.id)).sort((x,y)=>x.id<y.id?-1:1);if(!a.length)return null;const r=seeded(today()+salt+a.map(p=>p.id).join())(),tot=a.reduce((s,p)=>s+weight(p),0);let x=r*tot;for(const p of a){x-=weight(p);if(x<=0)return p.id}return a[a.length-1].id}
// When signed in, wait for the first download so two devices don't each draw someone different.
function ensureDraw(){if((user&&!pulled)||(configured()&&sync==='syncing'&&!pulled)||!people.size||draws.has(today()))return;const id=pick();if(!id)return;S.put('draw',{id:today(),pid:id,at:Date.now(),outcome:null,skipped:[]});
  [...draws.keys()].filter(k=>(pISO(today())-pISO(k))/864e5>60).forEach(k=>S.del('draw',k))}
function catchCard(){const d=draws.get(today());if(!d)return people.size?'':`<div class="catch"><div class="av sm" aria-hidden="true">+</div><div><small>Keep in touch</small><span class="meta">Add friends and family in <b>People</b> and one gets picked for you each day.</span></div><div class="cbtn"><button class="btn" data-a="gopeople">Add people</button></div></div>`;
  const p=people.get(d.pid);if(!p)return'';const fam=p.group==='family';
  const body=d.outcome?`<span class="done-msg">${d.outcome==='contacted'?'Contacted — nice one!':'Tried — they’ll get more chances soon'}</span>`:`<span class="meta">${esc(lastSpoke(p))} · ${fam?'Family':'Friend'}</span>`;
  const btns=d.outcome?`<button class="btn" data-a="pundo">Undo</button>`:`<button class="btn g" data-a="pcontact">✓ Contacted</button><button class="btn" data-a="ptried">Tried, no answer</button><button class="btn" data-a="predraw"${people.size<2?' disabled':''}>Someone else</button>`;
  return`<div class="catch"><div class="av${fam?' fam':''}" aria-hidden="true">${esc(initials(p.name))}</div><div><small>Today’s catch-up</small><h4>${esc(p.name)}</h4>${body}</div><div class="cbtn">${btns}</div></div>`}
function peopleView(){const o=odds(),max=Math.max(...o.values(),0.0001),a=[...people.values()].sort((x,y)=>weight(y)-weight(x));
  const form=`<form class="padd" id="padd" autocomplete="off"><input id="pname" placeholder="Add a friend or family member" aria-label="Name" enterkeyhint="done"><button type="button" class="grp" id="pgrp" data-g="${pGroup}">${pGroup==='family'?'Family':'Friend'}</button><button class="btn g" type="submit">Add</button></form>`;
  if(!a.length)return form+emptyBox('people','Who do you want to keep in touch with?','Add people above. Each day one is picked for you, and people you haven’t spoken to for a while come up more often.');
  const d=draws.get(today());
  return form+`<p style="color:var(--mut);font-size:14px;margin:14px 4px 0">Sorted by who’s most due. The bar is each person’s chance of being picked next.</p>`+`<h3><span>Friends and family</span><span>${a.length}</span></h3><ul>`+a.map(p=>{const fam=p.group==='family',pc=Math.round(100*(o.get(p.id)||0)),h=(p.hist||[]).slice(-8);
    return`<li class="pr" data-pid="${esc(p.id)}"><div class="av sm${fam?' fam':''}" aria-hidden="true">${esc(initials(p.name))}</div><div><div class="nm">${esc(p.name)}${d?.pid===p.id?' <span class="tag personal">Today</span>':''}</div><div class="meta">${fam?'Family':'Friend'} · ${esc(lastSpoke(p))}</div><div class="odds"><b><i style="width:${Math.round(100*(o.get(p.id)||0)/max)}%"></i></b>${pc<1?'<1':pc}% chance${h.length?`<span class="hist" aria-label="Recent: ${h.map(x=>x.o==='c'?'contacted':'tried').join(', ')}">${h.map(x=>`<span class="h${x.o}"></span>`).join('')}</span>`:''}</div></div><div class="acts"><button class="ib" data-a="pspoke" aria-label="Spoke with ${esc(p.name)} today" title="Spoke today">${I.check}</button><button class="ib del" data-a="pdel" aria-label="Remove ${esc(p.name)}" title="Remove">${I.del}</button></div></li>`}).join('')+'</ul>'}
function logContact(pid,o){const p=people.get(pid);if(!p)return;undoP={...p,hist:[...(p.hist||[])]};const n={...p,hist:[...(p.hist||[]),{d:today(),o}].slice(-12)};if(o==='c')n.lastContact=today();else n.lastTry=today();S.put('person',n);
  const d=draws.get(today());if(d&&d.pid===pid&&!d.outcome)S.put('draw',{...d,outcome:o==='c'?'contacted':'tried'})}

function render(){
  const v=[...tasks.values()],c=counts(),t=today();let h='';
  if(view==='today'){
    const td=sort(v.filter(isToday)),dn=v.filter(x=>x.done&&x.due===t&&x.doneAt&&iso(new Date(x.doneAt))===t);
    if(configured()&&!user&&!lsGet('planner.nosync'))h+=`<div class="note"><span>Sign in to sync your tasks between your phone and computer</span><button data-a="signin">Sign in</button></div>`;
    h+=catchCard();
    if(c.follow)h+=`<div class="note"><span>${c.follow} unfinished from before ${c.follow===1?'needs':'need'} a decision</span><button data-a="gofollow">Review</button></div>`;
    if(!td.length&&!dn.length)h+=picker(true);
    else{h+=group('Today',td,rowToday)+group('Done today',dn,rowDone);h+=picking?picker(false):`<button class="more" data-a="pickopen">+ Pick more from All tasks</button>`}
  }else if(view==='all'){
    const a=sort(v.filter(isAll)),d=v.filter(x=>x.done).sort((x,y)=>(y.doneAt||0)-(x.doneAt||0)).slice(0,40);
    h=a.length?group('To do',a,rowAll):emptyBox('all','A fresh start','Add a task above to get going.');
    h+=group('Completed',d,rowDone);
  }else if(view==='people'){h=peopleView();
  }else{
    const f=sort(v.filter(isFollow)).sort((x,y)=>x.due<y.due?-1:x.due>y.due?1:0);
    h=f.length?`<p style="color:var(--mut);font-size:14px;margin:14px 4px 0">These were planned but not ticked off. Decide where each one goes.</p>`+group('To decide',f,rowFollow,'fu'):emptyBox('follow','Nothing to follow up','Anything planned for Today that isn’t ticked off by midnight shows up here.');
  }
  const pn=$('#pname')?.value;
  $('#list').innerHTML=h;
  if(pn&&$('#pname'))$('#pname').value=pn;
  for(const k of['all','today','follow'])$('#c-'+k).textContent=c[k]?c[k]:'';$('#c-people').textContent=people.size||'';
  const tot=c.today+c.doneToday;$('#prog').textContent=cheer(c.doneToday,tot);$('#rg').style.strokeDashoffset=169.6*(1-(tot?c.doneToday/tot:0));$('#rt').textContent=tot?Math.round(100*c.doneToday/tot)+'%':'–';$('#ringw').setAttribute('aria-label',`Today: ${c.doneToday} of ${tot} done`);
  $('#actions').innerHTML=view==='all'&&c.done?'<button id="clr">Clear completed</button>':'';
  justId=null;
  if('setAppBadge' in navigator){(c.today?navigator.setAppBadge(c.today):navigator.clearAppBadge()).catch(()=>{})}
}
function setView(v){view=v;picking=false;document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-selected',b.dataset.v===v));render();scrollTo({top:0})}
document.querySelector('nav').addEventListener('click',e=>{const b=e.target.closest('button');if(b)setView(b.dataset.v)});

/* ---------- actions ---------- */
$('#list').addEventListener('submit',e=>{if(e.target.id!=='padd')return;e.preventDefault();const v=$('#pname').value.trim().replace(/\s+/g,' ').slice(0,60);if(!v)return;const p={id:uid('p'),name:v,group:pGroup,lastContact:null,lastTry:null,hist:[],created:Date.now()};$('#pname').value='';S.put('person',p);ensureDraw();render();$('#pname')?.focus()});
document.addEventListener('click',e=>{if(e.target.id==='pgrp'){pGroup=pGroup==='family'?'friend':'family';e.target.dataset.g=pGroup;e.target.textContent=pGroup==='family'?'Family':'Friend'}});
$('#list').addEventListener('change',e=>{const id=e.target.dataset?.pick;if(!id)return;e.target.checked?sel.add(id):sel.delete(id);const b=$('[data-a=plan]');if(b){b.disabled=!sel.size;b.textContent=sel.size?`Add ${sel.size} to Today`:'Add to Today'}});
$('#list').addEventListener('click',e=>{
  const a=e.target.closest('[data-a]')?.dataset.a,li=e.target.closest('.t'),id=li?.dataset.id,t=id&&tasks.get(id);
  if(a==='signin')return openSettings();
  if(a==='gofollow')return setView('follow');
  if(a==='gopeople')return setView('people');
  if(a==='pcontact'||a==='ptried'){const d=draws.get(today());if(d){if(a==='pcontact')burst(e.target.closest('button'));logContact(d.pid,a==='pcontact'?'c':'t');render();toast(a==='pcontact'?'Logged — nice catch-up':'Logged the try')}return}
  if(a==='predraw'){const d=draws.get(today());if(!d)return;const skipped=[...(d.skipped||[]),d.pid],nid=pick(skipped.length>=people.size?[d.pid]:skipped,String(skipped.length));if(!nid)return;S.put('draw',{...d,pid:nid,skipped});return render()}
  if(a==='pundo'){const d=draws.get(today());if(d&&undoP&&undoP.id===d.pid)S.put('person',undoP);if(d)S.put('draw',{...d,outcome:null});undoP=null;return render()}
  const pr=e.target.closest('.pr');if(pr){const pid=pr.dataset.pid,p=people.get(pid);if(!p)return;
    if(a==='pspoke'){logContact(pid,'c');render();toast('Logged — spoke with '+p.name.split(' ')[0]);return}
    if(a==='pdel'){S.del('person',pid);render();toast('Removed '+p.name,false,'Undo',()=>{S.put('person',p);render()});return}
    return}
  if(a==='pickopen'){picking=true;return render()}
  if(a==='pickclose'){picking=false;sel.clear();return render()}
  if(a==='plan'){const n=sel.size;for(const i of sel){const x=tasks.get(i);if(x)put({...x,due:today()},true)}sel.clear();picking=false;render();toast(`${n} added to Today — you’ve got this`);return}
  if(!t)return;
  if(e.target.closest('.ck')){if(!t.done)burst(e.target.closest('.ck'));justId=id;upd(id,{done:!t.done,doneAt:t.done?null:Date.now(),closed:false});return}
  if(a==='del')return del(id);
  if(a==='star')return upd(id,{pri:t.pri?0:1});
  if(a==='cat'){upd(id,{cat:catOf(t)==='work'?'personal':'work'});return}
  if(a==='today'){upd(id,{due:today()});return toast('Moved to Today')}
  if(a==='all'){upd(id,{due:null});return toast('Moved back to All tasks')}
  if(a==='close'){upd(id,{done:true,closed:true,doneAt:Date.now()});return toast('Closed off')}
  if(e.target.closest('.ti'))editTitle(e.target.closest('.ti'));
});
function editTitle(s){const id=s.closest('.t').dataset.id;const inp=document.createElement('input');inp.className='ed';inp.value=tasks.get(id).title;inp.enterKeyHint='done';s.replaceWith(inp);inp.focus();inp.select();let done=false;const fin=ok=>{if(done)return;done=true;const v=inp.value.trim();if(ok&&v&&v!==tasks.get(id)?.title)upd(id,{title:v.slice(0,300)});else render()};inp.onkeydown=k=>{if(k.key==='Enter')fin(true);if(k.key==='Escape')fin(false)};inp.onblur=()=>fin(true)}
function burst(el){if(!el||matchMedia('(prefers-reduced-motion:reduce)').matches)return;const r=el.getBoundingClientRect(),cs=['#2f5bff','#ff5a3c','#ffc83d','#2bb673'];for(let i=0;i<14;i++){const p=document.createElement('i');p.className='cf';const a=Math.random()*Math.PI*2,d=30+Math.random()*40;p.style.cssText=`left:${r.left+r.width/2-4}px;top:${r.top+r.height/2-4}px;background:${cs[i%4]};--x:${Math.cos(a)*d}px;--y:${Math.sin(a)*d}px;--r:${Math.random()*360}deg`;document.body.append(p);setTimeout(()=>p.remove(),750)}}
$('#foot').addEventListener('click',e=>{if(e.target.id==='clr'){const d=[...tasks.values()].filter(x=>x.done);if(!d.length)return;lastGone=d;d.forEach(x=>S.del('task',x.id));render();toast(`Cleared ${d.length} completed`,true)}});
document.addEventListener('keydown',e=>{if(e.key==='n'&&!/INPUT|TEXTAREA/.test(document.activeElement.tagName)&&!$('#settings').open&&!e.metaKey&&!e.ctrlKey){e.preventDefault();$('#q').focus()}});

let tt,tAct=null;
function toast(m,undo,label,fn){$('#tmsg').textContent=m;const b=$('#undo');tAct=undo?()=>{if(lastGone)[].concat(lastGone).forEach(x=>put(x,true));lastGone=null;render()}:fn||null;b.hidden=!tAct;b.textContent=undo?'Undo':label||'';$('#toast').classList.add('on');clearTimeout(tt);tt=setTimeout(()=>{$('#toast').classList.remove('on');lastGone=null},5000)}
$('#undo').addEventListener('click',()=>{tAct?.();tAct=null;$('#toast').classList.remove('on')});

/* ---------- start ---------- */
let lastDay=today();setInterval(()=>{if(today()!==lastDay){lastDay=today();head();ensureDraw();render()}},60000);
loadLocal();if(configured())sync='syncing';head();showStatus();ensureDraw();render();initSync();
if('serviceWorker' in navigator&&location.protocol==='https:')navigator.serviceWorker.register('sw.js').catch(()=>{});
}
