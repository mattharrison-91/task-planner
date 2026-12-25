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

let tasks=new Map(),people=new Map(),draws=new Map(),jobs=new Map(),bibles=new Map(),spends=new Map(),budgets=new Map(),bib=null,bOpen=false;
let view='today',justId=null,newIds=new Set(),picking=false,lastGone=null,pGroup='friend',undoP=null;
const sel=new Set();

/* ======================================================================
   Storage: everything is kept on this device first (works offline),
   and every change is queued and pushed to Supabase when signed in.
   ====================================================================== */
const LKEY='planner.data.v1',QKEY='planner.queue.v1';
const MAPS={task:()=>tasks,person:()=>people,draw:()=>draws,job:()=>jobs,bible:()=>bibles,spend:()=>spends,budget:()=>budgets};
const KINDS=Object.keys(MAPS);
const syncBib=()=>{const b=bibles.get('plan');bib=b?(({id,...x})=>x)(b):null};
function loadLocal(){try{const d=JSON.parse(lsGet(LKEY)||'{}');tasks=new Map((d.tasks||[]).map(x=>[x.id,x]));people=new Map((d.people||[]).map(x=>[x.id,x]));draws=new Map((d.draws||[]).map(x=>[x.id,x]));jobs=new Map((d.jobs||[]).map(x=>[x.id,x]));bibles=new Map((d.bibles||[]).map(x=>[x.id,x]));spends=new Map((d.spends||[]).map(x=>[x.id,x]));budgets=new Map((d.budgets||[]).map(x=>[x.id,x]))}catch(e){}syncBib()}
function saveLocal(){lsSet(LKEY,JSON.stringify({tasks:[...tasks.values()],people:[...people.values()],draws:[...draws.values()],jobs:[...jobs.values()],bibles:[...bibles.values()],spends:[...spends.values()],budgets:[...budgets.values()]}))}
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
  if(!user){setSync('signedout');ensureDraw();ensureJobs();render();return}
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
  const fresh=Object.fromEntries(KINDS.map(k=>[k,new Map()]));
  for(const r of rows)if(fresh[r.kind])fresh[r.kind].set(r.id,{...r.data,id:r.id});
  for(const q of queue){if(!fresh[q.kind])continue;if(q.op==='put')fresh[q.kind].set(q.id,q.data);else fresh[q.kind].delete(q.id)}
  tasks=fresh.task;people=fresh.person;draws=fresh.draw;jobs=fresh.job;bibles=fresh.bible;spends=fresh.spend;budgets=fresh.budget;syncBib();saveLocal();pulled=true;
  setSync(queue.length?'syncing':'synced');ensureDraw();ensureJobs();render();
}
let pullT;function pullSoon(){clearTimeout(pullT);pullT=setTimeout(()=>{if(!flushing&&!queue.length)pull();else pullSoon()},600)}
let flushT;function flushSoon(){clearTimeout(flushT);flushT=setTimeout(flush,250)}
async function flush(){
  if(!sb||!user||flushing||!queue.length)return;
  if(!navigator.onLine){setSync('offline');return}
  flushing=true;setSync('syncing');
  try{
    const held=[];
    while(queue.some(q=>!held.includes(q))){
      const q=queue.find(x=>!held.includes(x));let r;
      if(q.op==='put'){const{id,...rest}=q.data;r=await sb.from('items').upsert({user_id:user.id,kind:q.kind,id:q.id,data:rest,updated_at:new Date().toISOString()})}
      else r=await sb.from('items').delete().match({user_id:user.id,kind:q.kind,id:q.id});
      if(r.error){if(r.error.code==='23514'){held.push(q);continue}throw r.error}
      queue=queue.filter(x=>x!==q);saveQ();
    }
    if(held.length)setSync('error','Spending can’t sync yet: run the updated supabase/schema.sql once in Supabase (SQL Editor).');else setSync('synced');
  }catch(e){setSync(navigator.onLine?'error':'offline',e.message||String(e))}
  finally{flushing=false}
}
addEventListener('online',()=>{flush().then(pull)});
addEventListener('offline',()=>user&&setSync('offline'));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){mAsOf=new Date();head();if(user){flush().then(pull)}render()}});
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
  const blob=new Blob([JSON.stringify({app:'task-planner',exported:new Date().toISOString(),tasks:[...tasks.values()],people:[...people.values()],draws:[...draws.values()],jobs:[...jobs.values()],bible:bib,spends:[...spends.values()],budget:budgets.get('plan')||null},null,2)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`planner-backup-${today()}.json`;document.body.append(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);
}
$('#importf').addEventListener('change',async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  try{const d=JSON.parse(await f.text());let n=0;
    for(const t of d.tasks||[])if(t&&t.id&&typeof t.title==='string'){S.put('task',t);n++}
    for(const p of d.people||[])if(p&&p.id&&typeof p.name==='string'){S.put('person',p);n++}
    for(const x of d.draws||[])if(x&&x.id&&x.pid&&!draws.has(x.id))S.put('draw',x);
    for(const j of d.jobs||[])if(j&&j.id&&typeof j.title==='string'){S.put('job',j);n++}
    for(const x of d.spends||[])if(x&&x.id&&Number.isInteger(x.cents)&&/^\d{4}-\d{2}-\d{2}$/.test(x.date)){S.put('spend',x);n++}
    if(d.budget&&Number.isInteger(d.budget.cents)&&/^\d{4}-\d{2}-\d{2}$/.test(d.budget.start))S.put('budget',{...d.budget,id:'plan'});
    if(d.bible&&d.bible.plan==='nav555'&&!bib){bib=d.bible;S.put('bible',{...d.bible,id:'plan'})}
    ensureJobs();
    $('#settings').close();render();toast(`Imported ${n} item${n===1?'':'s'}`);
  }catch(err){toast('That file couldn’t be read')}
});

/* ---------- install prompt (Chrome / Edge) ---------- */
let deferredPrompt=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredPrompt=e});

/* ---------- lists ---------- */
const isToday=t=>!t.done&&t.due===today();
const isAll=t=>!t.done&&!isToday(t);
/* priority: 0 = E (carried over, most urgent), 1 = high, 2 = medium, 3 = low. Older tasks used pri 0/1 (star). */
const prio=t=>[0,1,2,3].includes(t.p)?t.p:(t.pri?1:2);
const PN=['E','1','2','3'],PL=['E · carried over','1 · High','2 · Medium','3 · Low'];
const sort=a=>a.sort((x,y)=>(prio(x)-prio(y))||(x.created-y.created));
/* anything planned for an earlier day and not ticked off goes back to All tasks as priority E */
function carryOver(){if(!dataReady())return;const t0=today();for(const t of[...tasks.values()])if(!t.done&&t.due&&t.due<t0)S.put('task',{...t,due:null,p:0,carried:t.due})}

function head(){const d=new Date(),h=d.getHours();$('#num').textContent=d.getDate();$('#mo').textContent=d.toLocaleDateString('en-AU',{month:'short'}).toUpperCase();$('#greet').textContent=h<12?'Good morning':h<17?'Good afternoon':'Good evening';$('#day').textContent=d.toLocaleDateString('en-AU',{weekday:'long',day:'numeric',month:'long'})}

/* ---------- adding ---------- */
const catOf=t=>t.cat==='personal'?'personal':'work',CATN={work:'Work',personal:'Personal'};
let addCat=lsGet('planner.cat')==='personal'?'personal':'work';
function make(raw,catIn,pIn){let s=raw.trim().replace(/\s+/g,' ');if(!s)return null;let p=2,cat=catIn||addCat;s=s.replace(/(^|\s)#(work|w|job|personal|p|home|me)\b/gi,(m,sp,k)=>{cat=/^(work|w|job)$/i.test(k)?'work':'personal';return sp}).trim();if(/!+$/.test(s)){p=1;s=s.replace(/\s*!+$/,'')}if(!s)return null;if([1,2,3].includes(pIn))p=pIn;s=s[0].toUpperCase()+s.slice(1);return{id:uid('t'),title:s.slice(0,300),due:null,p,cat,done:false,doneAt:null,created:Date.now()}}
function addMany(list){const ts=list.map(x=>typeof x==='string'?make(x):make(x.title,x.cat,x.p)).filter(Boolean);if(!ts.length)return;ts.forEach(t=>{newIds.add(t.id);S.put('task',t)});render();if(view!=='all')toast(ts.length===1?'Added to All tasks':`Added ${ts.length} tasks to All tasks`,false,'View',()=>setView('all'));setTimeout(()=>newIds.clear(),600)}
function setAddCat(c){addCat=c;lsSet('planner.cat',c)}
$('#add').addEventListener('submit',e=>{e.preventDefault();stopDictation();openWizard($('#q').value);$('#q').value=''});

/* ---------- new task wizard: 1 what, 2 work or personal, 3 priority ---------- */
let wz=null;
function openWizard(raw){const s=(raw||'').trim(),m=s&&make(s);wz={step:m?2:1,title:m?m.title:'',cat:m?m.cat:addCat,p:m&&m.p===1?1:null};renderWizard();const d=$('#wiz');if(!d.open)d.showModal();if(wz.step===1)$('#wt')?.focus()}
function renderWizard(){if(!wz)return;const st=wz.step,dots=[1,2,3].map(i=>`<i class="${i<=st?'on':''}"></i>`).join('');
  let b;
  if(st===1)b=`<form id="wf1" class="wz1" autocomplete="off"><label for="wt">What needs doing?</label><input id="wt" value="${esc(wz.title)}" placeholder="e.g. Book the car service" enterkeyhint="next" maxlength="300"><div class="vb"><span></span><button class="btn p" type="submit">Next</button></div></form>`;
  else if(st===2)b=`<p class="wtt">${esc(wz.title)}</p><h3 class="wq">Is this work or personal?</h3><div class="wc"><button class="wb work${wz.cat==='work'?' sel':''}" data-w="cat" data-v="work"><i></i>Work</button><button class="wb personal${wz.cat==='personal'?' sel':''}" data-w="cat" data-v="personal"><i></i>Personal</button></div><div class="vb"><button class="btn" data-w="back">Back</button><span></span></div>`;
  else b=`<p class="wtt">${esc(wz.title)} <span class="tag ${wz.cat}">${CATN[wz.cat]}</span></p><h3 class="wq">How important is it?</h3><div class="wp">${[1,2,3].map(n=>`<button class="wb pr${n}${wz.p===n?' sel':''}" data-w="p" data-v="${n}"><b>${n}</b><span>${['','High — top priority','Medium','Low — when there’s time'][n]}</span></button>`).join('')}</div><div class="vb"><button class="btn" data-w="back">Back</button><span></span></div>`;
  $('#wizb').innerHTML=`<h2><span>New task</span><button data-w="close" aria-label="Close">${X}</button></h2><div class="wdots" aria-label="Step ${st} of 3">${dots}</div>${b}`}
function wizardDone(){const t=make(wz.title,wz.cat,wz.p);wz=null;$('#wiz').close();if(!t)return;setAddCat(t.cat);newIds.add(t.id);S.put('task',t);render();toast(`Added to All tasks · priority ${t.p}`,false,view==='all'?'':'View',view==='all'?null:()=>setView('all'));setTimeout(()=>newIds.clear(),600)}
$('#wiz').addEventListener('submit',e=>{e.preventDefault();if(e.target.id!=='wf1')return;const v=$('#wt').value.trim();if(!v)return $('#wt').focus();const m=make(v,wz.cat);wz.title=m.title;wz.cat=m.cat;if(m.p===1)wz.p=1;wz.step=2;renderWizard()});
$('#wiz').addEventListener('click',e=>{const b=e.target.closest('[data-w]');if(e.target===$('#wiz')){wz=null;return $('#wiz').close()}if(!b||!wz)return;const w=b.dataset.w;
  if(w==='close'){wz=null;return $('#wiz').close()}
  if(w==='back'){wz.step--;renderWizard();if(wz.step===1)$('#wt')?.focus();return}
  if(w==='cat'){wz.cat=b.dataset.v;wz.step=3;return renderWizard()}
  if(w==='p'){wz.p=+b.dataset.v;return wizardDone()}});
$('#wiz').addEventListener('close',()=>{wz=null});

/* ---------- Plan with Claude: a conversation that turns into tasks ----------
   Runs through the Supabase Edge Function "plan-tasks" (supabase/functions/plan-tasks), which holds the
   Anthropic API key as a server secret. Only signed-in users can call it. Nothing is added until you tick and confirm. */
let chat={msgs:[],busy:false,err:''};
const SPARK='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg>';
function openChat(){if(!chat.msgs.length)chat.msgs=[{role:'assistant',text:'Hi! Tell me what’s on your plate — work, home, anything. I’ll turn it into tasks with Work or Personal and a priority from 1 (high) to 3 (low). You can tick the ones you want and add them to All tasks.',tasks:[]}];renderChat();const d=$('#chat');if(!d.open)d.showModal();$('#cq')?.focus()}
function sugg(x,mi,ti){const p=[1,2,3].includes(x.p)?x.p:2,c=x.cat==='personal'?'personal':'work';return`<label class="sg${x.added?' added':''}"><input type="checkbox" data-sg="${mi}:${ti}"${x.on&&!x.added?' checked':''}${x.added?' disabled':''}><span class="pbs p${p}">${p}</span><span class="sgt">${esc(x.title)}</span><button type="button" class="tag ${c}" data-c="cat" data-i="${mi}:${ti}">${CATN[c]}</button></label>`}
function renderChat(){
  const box=$('#chatb');if(!box)return;
  const msgs=chat.msgs.map((m,mi)=>{const ts=(m.tasks||[]);const sel=ts.filter(x=>x.on&&!x.added).length;
    return`<div class="cm ${m.role==='user'?'me':'ai'}"><div class="bub">${esc(m.text).replace(/\n/g,'<br>')}</div>${ts.length?`<div class="sgs">${ts.map((x,ti)=>sugg(x,mi,ti)).join('')}${ts.every(x=>x.added)?'<p class="meta ok">Added to All tasks ✓</p>':`<button class="btn p" data-c="add" data-m="${mi}"${sel?'':' disabled'}>Add ${sel||''} to All tasks</button>`}</div>`:''}</div>`}).join('');
  const busy=chat.busy?`<div class="cm ai"><div class="bub typing"><i></i><i></i><i></i></div></div>`:'';
  const err=chat.err?`<div class="cerr">${chat.err}</div>`:'';
  box.innerHTML=`<h2><span class="ch">${SPARK} Plan with Claude</span><button data-c="close" aria-label="Close">${X}</button></h2><div class="cl" id="cl">${msgs}${busy}${err}</div><form id="cf" class="cform" autocomplete="off"><textarea id="cq" data-keep rows="1" placeholder="Tell me what you need to do…" aria-label="Message"></textarea><button class="btn p" type="submit"${chat.busy?' disabled':''} aria-label="Send">Send</button></form>${chat.msgs.length>1?'<button class="lnk" data-c="new">Start a new conversation</button>':''}`;
  const cl=$('#cl');cl.scrollTop=cl.scrollHeight}
/* free fallback when Claude isn't set up: split what you wrote into separate tasks */
function splitLocal(text){return text.split(/\n|;|•|(?:,\s*|\s+)(?:and then|then|also)\s+|\.\s+(?=[A-Z])|,\s+(?=[a-z]+\s)/).map(x=>x.replace(/^[\s\-*\d.)]+/,'').replace(/^(this week|this weekend|today|tomorrow|next week),?\s+/i,'').replace(/^(i need to|i have to|i should|need to|have to|must|remember to|to)\s+/i,'').trim()).filter(x=>x.length>2).slice(0,20).map(x=>({title:x[0].toUpperCase()+x.slice(1),cat:addCat,p:2,on:true}))}
async function sendChat(text){
  chat.err='';chat.msgs.push({role:'user',text});chat.busy=true;renderChat();
  const open=[...tasks.values()].filter(t=>!t.done).slice(0,150).map(t=>({title:t.title,cat:catOf(t),priority:prio(t),when:isToday(t)?'today':t.due===tomorrow()?'tomorrow':'later'}));
  const hist=chat.msgs.slice(1).map(m=>({role:m.role,content:m.role==='assistant'&&m.tasks?.length?m.text+'\n\nSuggested tasks: '+m.tasks.map(x=>`${x.title} (${x.cat}, priority ${x.p})`).join('; '):m.text})).slice(-20);
  let res=null,why='';
  if(!sb)why='setup';else if(!user)why='signin';
  else{try{const {data,error}=await sb.functions.invoke('plan-tasks',{body:{messages:hist,tasks:open,today:today()}});
      if(error){const st=error.context?.status;why=st===404?'setup':st===401?'signin':'fail';try{const j=await error.context?.json?.();if(j?.error==='not_configured')why='setup'}catch(e){}}
      else res=data}catch(e){why='fail'}}
  chat.busy=false;
  if(res&&typeof res.reply==='string'){chat.msgs.push({role:'assistant',text:res.reply.slice(0,4000),tasks:(Array.isArray(res.tasks)?res.tasks:[]).slice(0,30).filter(x=>x&&typeof x.title==='string'&&x.title.trim()).map(x=>({title:x.title.trim().slice(0,300),cat:x.cat==='personal'?'personal':'work',p:[1,2,3].includes(x.priority)?x.priority:2,on:true}))})}
  else{const ts=splitLocal(text);
    const lead=why==='signin'?'Claude needs you to be signed in (tap Settings at the bottom of the page).':why==='setup'?'Claude isn’t connected yet — the README explains the one-time setup.':'I couldn’t reach Claude just now.';
    chat.msgs.push({role:'assistant',text:lead+(ts.length?' In the meantime I’ve split what you wrote into tasks — change Work/Personal or untick any you don’t want.':''),tasks:ts})}
  renderChat();$('#cq')?.focus()}
$('#chat').addEventListener('submit',e=>{e.preventDefault();if(e.target.id!=='cf'||chat.busy)return;const q=$('#cq'),v=q.value.trim().slice(0,2000);if(!v)return q.focus();q.value='';sendChat(v)});
$('#chat').addEventListener('keydown',e=>{if(e.target.id==='cq'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#cf').requestSubmit()}});
$('#chat').addEventListener('change',e=>{const k=e.target.dataset?.sg;if(!k)return;const[mi,ti]=k.split(':').map(Number);const x=chat.msgs[mi]?.tasks?.[ti];if(x){x.on=e.target.checked;renderChat()}});
$('#chat').addEventListener('click',e=>{if(e.target===$('#chat'))return $('#chat').close();const b=e.target.closest('[data-c]');if(!b)return;const c=b.dataset.c;
  if(c==='close')return $('#chat').close();
  if(c==='new'){chat={msgs:[],busy:false,err:''};return openChat()}
  if(c==='cat'){e.preventDefault();const[mi,ti]=b.dataset.i.split(':').map(Number);const x=chat.msgs[mi]?.tasks?.[ti];if(x&&!x.added){x.cat=x.cat==='work'?'personal':'work';renderChat()}return}
  if(c==='add'){const m=chat.msgs[+b.dataset.m];if(!m)return;const ts=m.tasks.filter(x=>x.on&&!x.added);if(!ts.length)return;ts.forEach(x=>x.added=true);addMany(ts.map(x=>({title:x.title,cat:x.cat,p:x.p})));renderChat();toast(`Added ${ts.length} to All tasks`)}});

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
function put(t,quiet){const old=tasks.get(t.id);S.put('task',t);if(t.job&&old&&!!old.done!==!!t.done)jobDone(t);if(!quiet)render()}
function upd(id,ch){const t=tasks.get(id);if(t)put({...t,...ch})}
function del(id){const t=tasks.get(id);if(!t)return;if(t.job&&!t.done)jobSkip(t);S.del('task',id);sel.delete(id);render();lastGone=t;toast('Deleted “'+t.title.slice(0,30)+'”',true)}

/* ---------- rendering ---------- */
const I={
 del:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
 sun:'<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
 back:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></svg>',
 tmw:'<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h18M6 18a6 6 0 0112 0"/><path d="M12 10V3M9 6l3-3 3 3"/><path d="M4.2 11.2l1.4 1M19.8 11.2l-1.4 1"/></svg>',
 edit:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
 check:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
 star:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>'};
const ck=t=>`<button class="ck" aria-label="${t.done?'Mark not done':'Complete'}: ${esc(t.title)}"></button>`;
const ti=t=>`<span class="ti" title="Tap to rename">${esc(t.title)}</span>`;
const cls=t=>`t c-${catOf(t)}${prio(t)<2?' hi':''}${t.done?' dn':''}${t.id===justId?' just':''}${newIds.has(t.id)?' new':''}`;
const tag=t=>`<button class="tag ${catOf(t)}" data-a="cat" aria-label="${CATN[catOf(t)]} task. Tap to switch" title="Switch Work / Personal">${CATN[catOf(t)]}</button>`;
const pb=t=>{const n=prio(t);return`<button class="pb p${n}" data-a="prio" aria-label="Priority ${PL[n]}. Tap to change" title="Priority ${PL[n]} (tap to change)">${PN[n]}</button>`};
const late=t=>t.carried&&prio(t)===0?`<span class="meta late">Not finished ${esc(dayName(t.carried))}</span>`:'';
const delB=`<button class="ib del" data-a="del" aria-label="Delete" title="Delete">${I.del}</button>`;
const repB=t=>t.job?`<span class="rep" title="House job"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 013-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 01-3 3H3"/></svg>${esc(jobs.get(t.job)?every(jobs.get(t.job)):'House job')}</span>`:'';
const tomorrow=()=>shift(1);
const rowAll=t=>{const tm=t.due===tomorrow();return`<li class="${cls(t)} na" data-id="${esc(t.id)}"><div class="tx">${ti(t)}<div class="mrow">${pb(t)}${tag(t)}${repB(t)}${late(t)}${t.due&&!tm?`<span class="meta">Planned for ${esc(pISO(t.due).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'}))}</span>`:''}</div></div><div class="acts"><button class="ib sun" data-a="today" aria-label="Work on this today" title="Work on this today">${I.sun}</button><button class="ib tmw" data-a="tomorrow" aria-pressed="${tm}" aria-label="${tm?'Planned for tomorrow. Tap to undo':'Do this tomorrow'}" title="${tm?'Planned for tomorrow (tap to undo)':'Do tomorrow'}">${I.tmw}</button>${delB}</div></li>`};
const rowToday=t=>`<li class="${cls(t)}" data-id="${esc(t.id)}">${ck(t)}<div class="tx">${ti(t)}<div class="mrow">${pb(t)}${tag(t)}${repB(t)}</div></div><div class="acts">${t.done?'':`<button class="ib" data-a="all" aria-label="Move back to All tasks" title="Move back to All tasks">${I.back}</button>`}${delB}</div></li>`;
const rowDoneAll=t=>{const dd=iso(new Date(t.doneAt||Date.now()));return`<li class="${cls(t)} na" data-id="${esc(t.id)}"><div class="tx">${ti(t)}<span class="meta">${t.closed?'Closed':'Done'} ${esc(dd===today()?'today':dayName(dd))}</span></div><div class="acts">${delB}</div></li>`};
const rowDone=t=>{const dd=iso(new Date(t.doneAt||Date.now()));return`<li class="${cls(t)}" data-id="${esc(t.id)}">${ck(t)}<div class="tx">${ti(t)}<span class="meta">${t.closed?'Closed':'Done'} ${esc(dd===today()?'today':dayName(dd))}</span></div><div class="acts">${delB}</div></li>`};
const group=(h,a,r,extra='')=>a.length?`<h3><span>${esc(h)}</span><span>${a.length}</span></h3><ul class="${extra}">${a.map(r).join('')}</ul>`:'';
const ART={
 today:'<svg width="96" height="80" viewBox="0 0 96 80"><circle cx="48" cy="42" r="22" fill="var(--sun)"/><g stroke="var(--coral)" stroke-width="5" stroke-linecap="round"><path d="M48 6v6M48 72v4M12 42h6M78 42h6M22 16l4 4M70 64l4 4M74 16l-4 4M26 64l-4 4"/></g><path d="M38 42l7 7 13-14" fill="none" stroke="#151a2b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
 all:'<svg width="96" height="80" viewBox="0 0 96 80"><rect x="22" y="8" width="52" height="64" rx="10" fill="var(--blue)"/><rect x="32" y="22" width="32" height="6" rx="3" fill="#fff"/><rect x="32" y="36" width="24" height="6" rx="3" fill="#fff9"/><rect x="32" y="50" width="28" height="6" rx="3" fill="#fff9"/><circle cx="76" cy="14" r="9" fill="var(--sun)"/></svg>',
 people:'<svg width="96" height="80" viewBox="0 0 96 80"><circle cx="36" cy="30" r="14" fill="var(--coral)"/><path d="M12 70a24 22 0 0148 0z" fill="var(--coral)"/><circle cx="62" cy="34" r="12" fill="var(--pers)"/><path d="M42 70a20 19 0 0140 0z" fill="var(--pers)"/><circle cx="80" cy="14" r="8" fill="var(--sun)"/></svg>',
 house:'<svg width="96" height="80" viewBox="0 0 96 80"><path d="M16 40L48 14l32 26v32H16z" fill="#8a5cf6"/><rect x="40" y="50" width="16" height="22" rx="3" fill="#fff"/><circle cx="78" cy="18" r="9" fill="var(--sun)"/><path d="M10 72h76" stroke="var(--coral)" stroke-width="5" stroke-linecap="round"/></svg>'};
const emptyBox=(k,b,p)=>`<div class="empty">${ART[k]}<b>${b}</b>${p}</div>`;
function picker(first){
  const pool=sort([...tasks.values()].filter(isAll));
  if(!pool.length)return first?emptyBox('today','What would you like to work on today?','Add a task above — it lands in All tasks — then pick it for today.'):`<div class="pick"><p>Everything in All tasks is already planned. Add a new task above to pick more.</p><div class="vb"><span></span><button class="btn" data-a="pickclose">Done</button></div></div>`;
  for(const id of[...sel])if(!pool.some(t=>t.id===id))sel.delete(id);
  return`<div class="pick">${first?ART.today.replace('width="96" height="80"','width="72" height="60"'):''}<h4>${first?'What would you like to work on today?':'Pick more for today'}</h4><p>Choose from All tasks.</p>${pool.map(t=>`<label><input type="checkbox" data-pick="${esc(t.id)}"${sel.has(t.id)?' checked':''}><span><i class="pdot" style="background:var(${catOf(t)==='work'?'--work':'--pers'})" title="${CATN[catOf(t)]}"></i><b class="pbs p${prio(t)}">${PN[prio(t)]}</b>${esc(t.title)}</span></label>`).join('')}<div class="vb"><span>${first?'':'<button class="btn" data-a="pickclose">Cancel</button>'}</span><button class="btn p" data-a="plan"${sel.size?'':' disabled'}>${sel.size?`Add ${sel.size} to Today`:'Add to Today'}</button></div></div>`;
}
function counts(){const v=[...tasks.values()],t=today();return{all:v.filter(isAll).length,today:v.filter(isToday).length,done:v.filter(x=>x.done).length,doneToday:v.filter(x=>x.done&&x.due===t&&x.doneAt&&iso(new Date(x.doneAt))===t).length}}
const cheer=(d,t)=>!t?'Nothing planned for today':d===t?`All ${t} done — nice work!`:d===0?`${t} planned for today`:d/t<.5?`${d} of ${t} done · warming up`:`${d} of ${t} done · nearly there`;

/* ---------- Bible reading: The Navigators 5x5x5 New Testament plan — 5 minutes a day, 5 days a week, 5 ways to dig deeper ---------- */
const BOOKS='Mark 16|Acts 28|Hebrews 13|Galatians 6|James 5|Matthew 28|Romans 16|Ephesians 6|Philippians 4|Colossians 4|Philemon 1|Luke 24|1 Corinthians 16|2 Corinthians 13|1 Timothy 6|2 Timothy 4|Titus 3|1 John 5|2 John 1|3 John 1|1 Peter 5|John 21|1 Thessalonians 5|2 Thessalonians 3|2 Peter 3|Jude 1|Revelation 22'.split('|').map(x=>{const i=x.lastIndexOf(' ');return[x.slice(0,i),+x.slice(i+1)]});
const CH=[];BOOKS.forEach(([b,n])=>{for(let c=1;c<=n;c++)CH.push([b,c])});
const PLAN_DAYS=CH.length; // 260 chapters = 52 weeks x 5 days
const reading=i=>{const[b,c]=CH[i]||CH[CH.length-1];return BOOKS.find(x=>x[0]===b)[1]===1?b:`${b} ${c}`};
const DIG=[['Underline it','Mark the key words and phrases that stand out to you.'],['Say it your way','Rewrite a verse or two in your own words.'],['Ask questions','Who, what, why, when, where, how? Jot down your answers.'],['Find the big idea','What is the main point of this chapter?'],['Live it','How could your life be different today because of what you read?']];
const isGrace=d=>{const w=pISO(d).getDay();return w===0||w===6};
function readingDaysThrough(start,end){if(end<start)return 0;let n=0;const x=pISO(start),e=pISO(end);while(x<=e){const w=x.getDay();if(w&&w<6)n++;x.setDate(x.getDate()+1)}return n}
const BVER=['NIV','ESV','NLT','CSB','NKJV','NRSVA'];
const bLink=(r,v)=>'https://www.biblegateway.com/passage/?search='+encodeURIComponent(r)+'&version='+encodeURIComponent(v);
function bibleCard(){if(!dataReady())return'';const book='<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2z"/><path d="M4 21V5M19 19v2H6M12 7v6M9.5 9.5h5"/></svg>';
  if(!bib||bib.plan!=='nav555')return`<div class="bib"><div class="bk" aria-hidden="true">${book}</div><div><small>Navigators 5x5x5 plan</small><h4>The New Testament in a year</h4><span class="meta">5 minutes a day · 5 days a week · 5 ways to dig deeper. One chapter a day, starting in Mark. Saturdays and Sundays are grace and prayer days.</span></div><div class="cbtn"><button class="btn gold" data-a="bstart">Start today</button></div></div>`;
  const t0=today(),done=+bib.done||0,ver=bib.ver||'NIV',exp=Math.min(PLAN_DAYS,readingDaysThrough(bib.start,t0)),readToday=(bib.log||[]).filter(x=>x.d===t0).length,grace=isGrace(t0),gap=exp-done;
  if(done>=PLAN_DAYS)return`<div class="bib"><div class="bk" aria-hidden="true">${book}</div><div><small>Bible reading plan</small><h4>You read the whole New Testament!</h4><span class="meta ok">All ${PLAN_DAYS} chapters done</span></div><div class="cbtn"><button class="btn" data-a="brestart">Start again</button></div></div>`;
  const r=reading(done),link=`<a href="${esc(bLink(r,ver))}" target="_blank" rel="noopener">${esc(r)}</a>`;
  let label,head,meta,btns;
  if(readToday&&gap<=0){label='Today’s Bible reading';const last=(bib.log||[]).filter(x=>x.d===t0).map(x=>reading(x.i)).join('; ');head=esc(last);meta='<span class="ok">Done for today ✓</span>';btns=`<button class="btn" data-a="bundo">Undo</button><button class="btn" data-a="bread">Read ahead: ${esc(r)}</button>`}
  else if(grace&&gap<=0){label=pISO(t0).getDay()===0?'Sunday · grace and prayer day':'Saturday · grace and prayer day';head='Rest, pray and reflect';meta='<span class="ok">You’re up to date</span> · next: '+esc(r);btns=`<button class="btn" data-a="bread">Read ahead</button>`}
  else{label=grace?'Grace day · catch up':'Today’s Bible reading';head=link;const dg=DIG[done%5];meta=gap>1?`<span class="behind">${gap} readings to catch up</span>${grace?'':' · the weekend grace days are there for that'}`:gap===1&&grace?'<span class="behind">1 reading to catch up</span>':'Week '+(Math.floor(done/5)+1)+', day '+(done%5+1)+' of 5';meta+=`<br><b>Dig deeper · ${dg[0]}:</b> ${dg[1]}`;btns=`<button class="btn gold" data-a="bread">✓ Read</button>${readToday?'<button class="btn" data-a="bundo">Undo</button>':''}`}
  const pct=Math.round(100*done/PLAN_DAYS),endD=(()=>{const x=pISO(bib.start);let n=0;while(n<PLAN_DAYS){const w=x.getDay();if(w&&w<6)n++;if(n<PLAN_DAYS)x.setDate(x.getDate()+1)}return x.toLocaleDateString('en-AU',{month:'long',year:'numeric'})})();
  const prog=bOpen?`<div class="bprog"><div><b>5 ways to dig deeper</b> — pick one or more each day:<ol style="margin:4px 0 0;padding-left:20px">${DIG.map(d=>`<li><b>${d[0]}:</b> ${d[1]}</li>`).join('')}</ol></div><div class="bar"><i style="width:${Math.max(pct,done?1:0)}%"></i></div><div>${done} of ${PLAN_DAYS} chapters · week ${Math.min(52,Math.floor(done/5)+1)} of 52 · ${pct}% · started ${esc(pISO(bib.start).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'}))} · finishes ${esc(endD)} on schedule</div><div class="r"><label for="bver">Translation</label><select id="bver">${BVER.map(v=>`<option${v===ver?' selected':''}>${v}</option>`).join('')}</select><button class="btn" data-a="brestart">Restart plan</button></div></div>`:'';
  return`<div class="bib"><div class="bk" aria-hidden="true">${book}</div><div><small>${label}</small><h4>${head}</h4><span class="meta">${meta}</span></div><div class="cbtn">${btns}<button class="btn" data-a="bmore" aria-expanded="${bOpen}">${bOpen?'Less':'Progress'}</button></div>${prog}</div>`}
function bSave(n){bib=n;S.put('bible',{...n,id:'plan'});render()}
/* ---------- house jobs: repeating chores that add themselves to Today ---------- */
const UNITS={day:['day','days'],week:['week','weeks'],month:['month','months']};
const every=j=>{const n=Math.max(1,parseInt(j.every)||1),u=UNITS[j.unit]?j.unit:'week';return n===1?(u==='day'?'Every day':u==='week'?'Every week':'Every month'):`Every ${n} ${UNITS[u][1]}`};
function addI(d,n,u){const x=pISO(d);if(u==='month'){const day=x.getDate();x.setDate(1);x.setMonth(x.getMonth()+n);x.setDate(Math.min(day,new Date(x.getFullYear(),x.getMonth()+1,0).getDate()))}else x.setDate(x.getDate()+n*(u==='week'?7:1));return iso(x)}
const jobTask=j=>[...tasks.values()].find(t=>t.job===j.id&&!t.done);
function ensureJobs(){if(!dataReady())return;const t0=today();let made=0;for(const j of jobs.values()){if(!j.next||j.next>t0||jobTask(j))continue;const id='j'+j.id+'_'+j.next.replace(/-/g,'');if(tasks.has(id))continue;
  const t={id,title:j.title,due:t0,p:2,cat:'personal',job:j.id,done:false,doneAt:null,created:Date.now()};S.put('task',t);made++}if(made)render()}
function jobDone(t){const j=jobs.get(t.job);if(!j)return;let n;if(t.done)n={...j,prevNext:j.next,prevLast:j.last||null,last:today(),next:addI(today(),+j.every||1,j.unit)};else n={...j,next:j.prevNext||j.next,last:j.prevLast||null};S.put('job',n)}
function jobSkip(t){const j=jobs.get(t.job);if(!j)return;const n={...j,next:addI(today(),+j.every||1,j.unit)};S.put('job',n)}
const jIcon='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/></svg>';
const PRESETS=[['Clean the shower',1,'month'],['Change the bed sheets',1,'week'],['Take the bins out',1,'week'],['Vacuum the house',1,'week'],['Clean the fridge',1,'month'],['Water the plants',3,'day']];
let jEdit=null;
function houseView(){const a=[...jobs.values()].sort((x,y)=>(x.next||'')<(y.next||'')?-1:1),e=jEdit&&jobs.get(jEdit);
  const form=`<form class="jform" id="jform" autocomplete="off"><input id="jt" placeholder="A house job, e.g. Clean the shower" aria-label="House job" value="${e?esc(e.title):''}"><div class="r"><span>Every</span><input type="number" id="jn" min="1" max="365" value="${e?+e.every:1}" aria-label="How many"><select id="ju" aria-label="Days, weeks or months">${Object.keys(UNITS).map(u=>`<option value="${u}"${(e?e.unit:'week')===u?' selected':''}>${UNITS[u][1]}</option>`).join('')}</select><span>starting</span><input type="date" id="jd" value="${esc(e?e.next||today():today())}" aria-label="First time"></div><div class="r" style="justify-content:space-between">${e?'<button class="btn" type="button" data-a="jcancel">Cancel</button>':`<div class="presets">${PRESETS.filter(p=>![...jobs.values()].some(j=>j.title===p[0])).slice(0,4).map((p,i)=>`<button type="button" data-a="jpre" data-i="${PRESETS.indexOf(p)}">+ ${esc(p[0])}</button>`).join('')}</div>`}<button class="btn p" type="submit">${e?'Save':'Add job'}</button></div></form>`;
  if(!a.length)return form+emptyBox('house','Set up your house jobs','Add chores with how often they repeat. Each one lands in Today, as a Personal task, on the day it’s due.');
  return form+`<h3><span>House jobs</span><span>${a.length}</span></h3><ul>`+a.map(j=>{const open=jobTask(j),due=j.next&&j.next<=today();
    const when=open?`<span class="due">In ${open.due===today()?'Today':open.due?'Tomorrow':'All tasks'}</span>`:due?'<span class="due">Due today</span>':`Next: ${esc(pISO(j.next).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'}))}`;
    const last=j.last?` · Last done ${esc(dayName(j.last)==='yesterday'?'yesterday':j.last===today()?'today':pISO(j.last).toLocaleDateString('en-AU',{day:'numeric',month:'short'}))}`:'';
    return`<li class="hj" data-jid="${esc(j.id)}"><div class="ico" aria-hidden="true">${jIcon}</div><div><div class="nm">${esc(j.title)}</div><div class="meta">${esc(every(j))} · ${when}${last}</div></div><div class="acts">${open?'':`<button class="ib sun" data-a="jnow" aria-label="Add ${esc(j.title)} to Today now" title="Do it today">${I.sun}</button>`}<button class="ib" data-a="jedit" aria-label="Edit ${esc(j.title)}" title="Edit"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button><button class="ib del" data-a="jdel" aria-label="Remove ${esc(j.title)}" title="Remove">${I.del}</button></div></li>`}).join('')+'</ul>'}

/* ---------- spending money: an allowance that builds up by the hour, minus what's been spent ----------
   Budget so far = hours (with decimals) since midnight at the start of the start date x the budget per hour.
   The budget per hour comes from the amount and how often you get it (e.g. $170 a fortnight = 170 / 336 hours).
   Left = budget so far - everything spent on or after the start date. Amounts are stored in cents. */
const FREQ={day:['day',24],week:['week',168],fortnight:['fortnight',336],month:['month',730.5],year:['year',8766]}; // month = 365.25 / 12 days
const BUDGET0={cents:17000,per:'fortnight',start:'2026-07-01'};
const budget=()=>{const b=budgets.get('plan');return b&&Number.isInteger(b.cents)&&/^\d{4}-\d{2}-\d{2}$/.test(b.start)?{...b,per:FREQ[b.per]?b.per:'fortnight'}:BUDGET0};
const money=c=>{const n=Math.abs(c)/100;return(c<0?'−':'')+'$'+n.toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})};
const toCents=v=>{const n=Number(String(v).replace(/[$,\s]/g,''));return Number.isFinite(n)?Math.round(n*100):NaN};
let mSet=false,mAsOf=new Date();
/* midnight at the start of a date in Sydney (AEST +10 / AEDT +11), whatever time zone the device is set to */
const SYD='Australia/Sydney';
function tzOffset(ms){const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:SYD,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date(ms)).map(x=>[x.type,x.value]));return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second)-ms}
function sydMidnight(s){const[y,m,d]=s.split('-').map(Number),g=Date.UTC(y,m-1,d);let t=g-tzOffset(g);t=g-tzOffset(t);return new Date(t)}
/* Over-spending: when spending goes past what you have, the extra becomes an over-spend to pay back.
   While any is owed, 1/3 of the money coming in pays it off and 2/3 is yours to spend.
   Daily fresh start: at midnight (Sydney), if nothing is owed, the spending list is cleared and what you have left
   is carried over as the new starting amount (stored on the budget as carry + from).
   Worked through in time order from the last fresh start: money comes in by the hour, each spend lands when it was added. */
const sydDate=ms=>new Intl.DateTimeFormat('en-CA',{timeZone:SYD,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
const spendAt=x=>{const c=+x.created;return c&&sydDate(c)===x.date?c:+sydMidnight(x.date)+12*36e5};
function base(b){const st=+sydMidnight(b.start);if(b.from&&b.from>b.start&&Number.isFinite(b.carry))return{t0:Math.max(st,+sydMidnight(b.from)),A:Math.max(0,b.carry)};return{t0:st,A:0}}
function simulate(b,until){const ph=b.cents/FREQ[b.per][1],o=base(b);
  const ev=[...spends.values()].filter(x=>x.date>=b.start).map(x=>[Math.max(o.t0,spendAt(x)),x.cents,x.type==='pay']).filter(e=>e[0]<=until).sort((x,y)=>x[0]-y[0]);
  let A=o.A,D=0,t=o.t0,earned=0,spent=0;
  const earn=x=>{if(x<=0)return;earned+=x;if(D>0){const x1=Math.min(x,3*D);D-=x1/3;A+=x1*2/3;x-=x1;if(D<1e-9)D=0}A+=x};
  for(const[when,c,pay]of ev){earn((when-t)/36e5*ph);t=when;
    if(pay){const x=Math.min(c,A,D);A-=x;D-=x;if(D<1e-9)D=0;continue} // spending money used to pay off the over-spend
    spent+=c;
    if(c>=0){if(c<=A)A-=c;else{D+=c-A;A=0}}
    else{const r=-c,pay=Math.min(D,r);D-=pay;A+=r-pay}}
  if(until>t)earn((until-t)/36e5*ph);
  return{A,D,earned,spent,carry:o.A,t0:o.t0,ph}}
function budgetNow(now=new Date()){const b=budget(),st=sydMidnight(b.start),r=simulate(b,+now);
  return{b,ph:r.ph,left:Math.round(r.A),debt:Math.round(r.D),carry:Math.round(r.carry),earned:Math.round(r.earned),spent:r.spent,since:r.t0,started:now>=st}}
/* at each midnight with nothing owed: clear the list and carry what's left. Catches up on missed midnights too. */
let resetKey='';
function dailyReset(){if(!dataReady())return;const b=budget(),todayS=sydDate(Date.now());if(todayS<=b.start)return;
  const key=todayS+'|'+spends.size+'|'+JSON.stringify(budgets.get('plan')||null);if(key===resetKey)return;resetKey=key;
  const floor=b.from&&b.from>b.start?b.from:b.start;
  for(let d=todayS,i=0;d>floor&&i<800;i++){const M=+sydMidnight(d),r=simulate(b,M);
    if(r.D===0){const old=[...spends.values()].filter(x=>x.date>=b.start?spendAt(x)<M:true);
      S.put('budget',{...(budgets.get('plan')||BUDGET0),id:'plan',carry:Math.round(r.A*100)/100,from:d});old.forEach(x=>S.del('spend',x.id));resetKey='';return}
    const p=new Date(M-12*36e5);d=sydDate(+p)}}
function moneyView(){const m=budgetNow(mAsOf),b=m.b,neg=m.debt>0;
  const fmtD=d=>d.toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'});
  const card=`<div class="mcard${neg?' neg':''}"><small>Spending money left</small><div class="big">${money(m.left)}</div>${neg?`<div class="mdebt">Over-spent ${money(m.debt)} · paying back 1/3 of new money</div>`:''}${neg&&m.left>0?`<form class="mpay" id="mpay" autocomplete="off"><label for="mpa">Use spending money to pay some off</label><span>$</span><input id="mpa" inputmode="decimal" value="${(Math.min(m.left,m.debt)/100).toFixed(2)}" aria-label="Amount to pay off"><button class="btn" type="submit">Pay off</button></form>`:''}
    ${m.started?'':`<div class="meta">Your budget starts ${esc(fmtD(pISO(b.start)))}</div>`}
    ${(()=>{const sinceS=sydDate(m.since),lbl=sinceS===sydDate(Date.now())?'today':'since '+pISO(sinceS).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'});return`<div class="mst"><span><b>${money(m.carry)}</b>carried over</span><span><b>${money(m.earned)}</b>added ${esc(lbl)}</span><span><b>${money(m.spent)}</b>spent ${esc(lbl)}</span></div>`})()}
    <div class="masof">Updated ${esc(mAsOf.toLocaleTimeString('en-AU',{hour:'numeric',minute:'2-digit'}))} · refreshes every hour<button class="lnk" data-a="mset">${mSet?'Hide budget settings':'Budget settings'}</button></div></div>`;
  const set=mSet?`<form class="jform" id="mbud" autocomplete="off"><b>Budget</b><div class="r"><span>$</span><input id="mba" inputmode="decimal" value="${(b.cents/100).toFixed(2)}" aria-label="Budget amount" style="width:110px"><span>every</span><select id="mbp" aria-label="How often">${Object.keys(FREQ).map(k=>`<option value="${k}"${b.per===k?' selected':''}>${FREQ[k][0]}</option>`).join('')}</select><span>starting</span><input type="date" id="mbs" value="${esc(b.start)}" aria-label="Start date"></div><div class="r" style="justify-content:flex-end"><button class="btn p" type="submit">Save budget</button></div></form>`:'';
  const form=`<form class="jform" id="mform" autocomplete="off"><div class="r"><span>$</span><input id="ma" data-keep inputmode="decimal" placeholder="0.00" aria-label="Amount spent" style="width:110px"><input id="mn" data-keep placeholder="What for? (optional)" aria-label="What for" style="flex:1;min-width:140px" maxlength="80"></div><div class="r" style="justify-content:flex-end"><button class="btn p" type="submit">Add spending</button></div></form>`;
  const list=[...spends.values()].sort((x,y)=>x.date<y.date?1:x.date>y.date?-1:(y.created||0)-(x.created||0));
  const rows=list.length?`<h3><span>Spending</span><span>${list.length}</span></h3><ul>`+list.slice(0,200).map(x=>`<li class="hj ms" data-sid="${esc(x.id)}"><div class="amt${x.cents<0?' ref':''}${x.type==='pay'?' pay':''}">${money(x.cents)}</div><div><div class="nm">${esc(x.type==='pay'?'Paid off over-spend':x.note||(x.cents<0?'Refund':'Spending'))}</div><div class="meta">${esc(pISO(x.date).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short',year:'numeric'}))}${x.date<b.start?' · before your budget started, not counted':''}</div></div><div class="acts"><button class="ib del" data-a="mdel" aria-label="Remove ${esc(money(x.cents))}" title="Remove">${I.del}</button></div></li>`).join('')+'</ul>':`<p style="color:var(--mut);font-size:14px;margin:14px 4px 0">Add what you spend and the total above keeps track. A minus amount (like −20) counts as a refund.</p>`;
  return card+set+form+rows}
$('#list').addEventListener('submit',e=>{if(e.target.id==='mpay'){e.preventDefault();const n=budgetNow(),max=Math.min(n.left,n.debt),c=toCents($('#mpa').value);
    if(!Number.isFinite(c)||c<=0){toast('Enter an amount to pay off');return $('#mpa').focus()}if(c>max){toast(`You can pay up to ${money(max)}`);$('#mpa').value=(max/100).toFixed(2);return $('#mpa').focus()}
    S.put('spend',{id:uid('s'),type:'pay',cents:c,date:today(),created:Date.now()});mAsOf=new Date();render();const a=budgetNow();toast(a.debt?`Paid off ${money(c)} · ${money(a.debt)} still over`:`Over-spend paid off · ${money(a.left)} left`);return}
  if(e.target.id==='mform'){e.preventDefault();const c=toCents($('#ma').value);if(!Number.isFinite(c)||c===0||Math.abs(c)>10000000){toast('Enter an amount, like 12.50');return $('#ma').focus()}
    const d=today();S.put('spend',{id:uid('s'),cents:c,note:$('#mn').value.trim().replace(/\s+/g,' ').slice(0,80),date:d,created:Date.now()});$('#ma').value='';$('#mn').value='';mAsOf=new Date();render();toast((()=>{const n=budgetNow();return`${c<0?'Refund':'Spent'} ${money(Math.abs(c))} · ${money(n.left)} left${n.debt?` · ${money(n.debt)} over`:''}`})());$('#ma')?.focus();return}
  if(e.target.id==='mbud'){e.preventDefault();const c=toCents($('#mba').value),st=$('#mbs').value;if(!Number.isFinite(c)||c<=0||c>10000000){toast('Enter a budget amount');return $('#mba').focus()}if(!/^\d{4}-\d{2}-\d{2}$/.test(st))return $('#mbs').focus();{const old=budgets.get('plan')||{},nb={...old,id:'plan',cents:c,per:FREQ[$('#mbp').value]?$('#mbp').value:'fortnight',start:st};if(old.start!==st){delete nb.from;delete nb.carry}S.put('budget',nb)}mSet=false;mAsOf=new Date();render();toast('Budget saved')}});

/* ---------- people: a daily, weighted draw ---------- */
const PDAYS=d=>d?Math.max(0,Math.round((pISO(today())-pISO(d))/864e5)):null;
const initials=n=>n.trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?';
// Seen in person within the last 30 days: they come up much less often, so friends you don't see regularly come first.
const SEEN_DAYS=30,seenRecently=p=>{const n=PDAYS(p.lastSeen);return n!=null&&n<SEEN_DAYS};
const seenText=p=>{const n=PDAYS(p.lastSeen);return n===0?'Seen in person today':n===1?'Seen in person yesterday':`Seen in person ${n} days ago`};
// Names: first + optional last. Older entries only have "name", so split it on the first space.
const clean=v=>String(v||'').trim().replace(/\s+/g,' ').slice(0,40);
const nameParts=p=>p.first!=null?{first:p.first,last:p.last||''}:(()=>{const n=clean(p.name),i=n.indexOf(' ');return i<0?{first:n,last:''}:{first:n.slice(0,i),last:n.slice(i+1)}})();
const joinName=(f,l)=>[f,l].filter(Boolean).join(' ');
const firstName=p=>nameParts(p).first||p.name;
let pEdit=null,eGroup='friend';
const lastSpoke=p=>{const n=PDAYS(p.lastContact);return n==null?'Not contacted yet':n===0?'Spoke today':n===1?'Spoke yesterday':`Last spoke ${n} days ago`};
// Weight grows with time since you last spoke (never contacted counts as 45 days). A recent unanswered try lowers it for a few days.
function weight(p){const n=PDAYS(p.lastContact);let w=n==null?45:Math.min(n,90)+1;const tr=PDAYS(p.lastTry);if(tr!=null&&tr<3&&(!p.lastContact||p.lastTry>p.lastContact))w*=0.35;if(seenRecently(p))w*=0.2;return Math.pow(w,1.5)}
function odds(){const a=[...people.values()],tot=a.reduce((s,p)=>s+weight(p),0)||1;return new Map(a.map(p=>[p.id,weight(p)/tot]))}
function seeded(str){let h=2166136261;for(const ch of str){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)}return()=>{h=Math.imul(h^(h>>>15),2246822507);h=Math.imul(h^(h>>>13),3266489909);return((h^=h>>>16)>>>0)/4294967296}}
function pick(exclude=[],salt=''){const a=[...people.values()].filter(p=>!exclude.includes(p.id)).sort((x,y)=>x.id<y.id?-1:1);if(!a.length)return null;const r=seeded(today()+salt+a.map(p=>p.id).join())(),tot=a.reduce((s,p)=>s+weight(p),0);let x=r*tot;for(const p of a){x-=weight(p);if(x<=0)return p.id}return a[a.length-1].id}
// When signed in, wait for the first download so two devices don't each make their own copy of today's pick or chores.
const dataReady=()=>!((user&&!pulled)||(configured()&&sync==='syncing'&&!pulled));
function ensureDraw(){if(!dataReady()||!people.size||draws.has(today()))return;const id=pick();if(!id)return;S.put('draw',{id:today(),pid:id,at:Date.now(),outcome:null,skipped:[]});
  [...draws.keys()].filter(k=>(pISO(today())-pISO(k))/864e5>60).forEach(k=>S.del('draw',k))}
function catchCard(){const d=draws.get(today());if(!d)return people.size?'':`<div class="catch"><div class="av sm" aria-hidden="true">+</div><div><small>Keep in touch</small><span class="meta">Add friends and family in <b>People</b> and one gets picked for you each day.</span></div><div class="cbtn"><button class="btn" data-a="gopeople">Add people</button></div></div>`;
  const p=people.get(d.pid);if(!p)return'';const fam=p.group==='family';
  const body=d.outcome?`<span class="done-msg">${d.outcome==='contacted'?'Contacted — nice one!':d.outcome==='seen'?'Seen recently — nice':'Tried — they’ll get more chances soon'}</span>`:`<span class="meta">${esc(lastSpoke(p))} · ${fam?'Family':'Friend'}</span>`;
  const btns=d.outcome?`<button class="btn" data-a="pundo">Undo</button>`:`<button class="btn g" data-a="pcontact">✓ Contacted</button><button class="btn" data-a="ptried">Tried, no answer</button><button class="btn" data-a="pseen" title="You've seen them in person in the past month">Seen recently</button>`;
  const redraw=!d.outcome&&people.size>1?`<button class="redraw" data-a="predraw" aria-label="Pick someone else" title="Pick someone else"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg></button>`:'';
  return`<div class="catch">${redraw}<div class="av${fam?' fam':''}" aria-hidden="true">${esc(initials(p.name))}</div><div><small>Today’s catch-up</small><h4>${esc(p.name)}</h4>${body}</div><div class="cbtn">${btns}</div></div>`}
function peopleView(){const o=odds(),max=Math.max(...o.values(),0.0001),a=[...people.values()].sort((x,y)=>weight(y)-weight(x));
  const form=`<form class="padd" id="padd" autocomplete="off"><input id="pfirst" data-keep placeholder="First name" aria-label="First name" autocapitalize="words" enterkeyhint="next"><input id="plast" data-keep placeholder="Last name" aria-label="Last name" autocapitalize="words" enterkeyhint="done"><button type="button" class="grp" id="pgrp" data-g="${pGroup}">${pGroup==='family'?'Family':'Friend'}</button><button class="btn g" type="submit">Add</button></form>`;
  if(!a.length)return form+emptyBox('people','Who do you want to keep in touch with?','Add people above. Each day one is picked for you, and people you haven’t spoken to for a while come up more often.');
  const d=draws.get(today());
  return form+`<p style="color:var(--mut);font-size:14px;margin:14px 4px 0">Sorted by who’s most due. The bar is each person’s chance of being picked next.</p>`+`<h3><span>Friends and family</span><span>${a.length}</span></h3><ul>`+a.map(p=>{const fam=p.group==='family',pc=Math.round(100*(o.get(p.id)||0)),h=(p.hist||[]).slice(-8);
    if(pEdit===p.id){const np=nameParts(p);return`<li class="pr pe" data-pid="${esc(p.id)}"><form id="pedit" autocomplete="off"><div class="r2"><label>First name<input id="efirst" data-keep value="${esc(np.first)}" autocapitalize="words" enterkeyhint="next"></label><label>Last name<input id="elast" data-keep value="${esc(np.last)}" placeholder="Optional" autocapitalize="words" enterkeyhint="done"></label></div><div class="r3"><button type="button" class="grp" id="egrp" data-g="${eGroup}">${eGroup==='family'?'Family':'Friend'}</button><span></span><button type="button" class="btn" data-a="pcancel">Cancel</button><button type="submit" class="btn g">Save</button></div></form></li>`}
    return`<li class="pr" data-pid="${esc(p.id)}"><div class="av sm${fam?' fam':''}" aria-hidden="true">${esc(initials(p.name))}</div><div><div class="nm">${esc(p.name)}${d?.pid===p.id?' <span class="tag personal">Today</span>':''}</div><div class="meta">${fam?'Family':'Friend'} · ${esc(seenRecently(p)?seenText(p):lastSpoke(p))}</div><div class="odds"><b><i style="width:${Math.round(100*(o.get(p.id)||0)/max)}%"></i></b>${pc<1?'<1':pc}% chance${h.length?`<span class="hist" aria-label="Recent: ${h.map(x=>x.o==='c'?'contacted':x.o==='s'?'seen in person':'tried').join(', ')}">${h.map(x=>`<span class="h${x.o==='c'?'c':x.o==='s'?'s':'t'}"></span>`).join('')}</span>`:''}</div></div><div class="acts"><button class="ib" data-a="pspoke" aria-label="Spoke with ${esc(p.name)} today" title="Spoke today">${I.check}</button><button class="ib" data-a="pedit" aria-label="Edit ${esc(p.name)}" title="Edit">${I.edit}</button><button class="ib del" data-a="pdel" aria-label="Remove ${esc(p.name)}" title="Remove">${I.del}</button></div></li>`}).join('')+'</ul>'}
function logContact(pid,o){const p=people.get(pid);if(!p)return;undoP={...p,hist:[...(p.hist||[])]};const n={...p,hist:[...(p.hist||[]),{d:today(),o}].slice(-12)};if(o==='c')n.lastContact=today();else if(o==='s'){n.lastContact=today();n.lastSeen=today()}else n.lastTry=today();S.put('person',n);
  const d=draws.get(today());if(d&&d.pid===pid&&!d.outcome)S.put('draw',{...d,outcome:o==='c'?'contacted':'tried'})}

function render(){
  carryOver();dailyReset();
  const v=[...tasks.values()],c=counts(),t=today();let h='';
  if(view==='today'){
    const td=sort(v.filter(isToday)),dn=v.filter(x=>x.done&&x.due===t&&x.doneAt&&iso(new Date(x.doneAt))===t);
    if(configured()&&!user&&!lsGet('planner.nosync'))h+=`<div class="note"><span>Sign in to sync your tasks between your phone and computer</span><button data-a="signin">Sign in</button></div>`;
    h+=bibleCard()+catchCard();
    if(!td.length&&!dn.length)h+=picker(true);
    else{h+=group('Today',td,rowToday)+group('Done today',dn,rowDone);h+=picking?picker(false):`<button class="more" data-a="pickopen">+ Pick more from All tasks</button>`}
  }else if(view==='all'){
    const tm=sort(v.filter(x=>isAll(x)&&x.due===tomorrow())),a=sort(v.filter(x=>isAll(x)&&x.due!==tomorrow())),d=v.filter(x=>x.done).sort((x,y)=>(y.doneAt||0)-(x.doneAt||0)).slice(0,40);
    h=`<button class="aib" data-a="chat"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg><span><b>Plan with Claude</b><small>Talk through what’s on your plate and turn it into tasks</small></span></button>`+(tm.length||a.length?group('Tomorrow',tm,rowAll)+group('To do',a,rowAll):emptyBox('all','A fresh start','Add a task above to get going.'));
    if(tm.length)h+=`<p style="color:var(--mut);font-size:14px;margin:14px 4px 0">Tasks planned for tomorrow move into Today on their own. Anything not finished on the day comes back here as priority E.</p>`;
    h+=group('Completed',d,rowDoneAll);
  }else if(view==='people'){h=peopleView();
  }else if(view==='money'){h=moneyView();
  }else{h=houseView()}
  const kept=[...document.querySelectorAll('#list [data-keep]')].map(x=>[x.id,x.value]),focused=document.activeElement?.closest?.('#list')?document.activeElement.id:null;
  $('#list').innerHTML=h;
  for(const[id,v]of kept){const x=document.getElementById(id);if(x&&x.value!==v)x.value=v}if(focused)document.getElementById(focused)?.focus({preventScroll:true});
  for(const k of['all','today'])$('#c-'+k).textContent=c[k]?c[k]:'';$('#c-people').textContent=people.size||'';$('#c-house').textContent=jobs.size||'';{const m=budgetNow(mAsOf);$('#c-money').textContent=spends.size||budgets.size?money(m.left).replace(/\.\d\d$/,''):'';$('#c-money').classList.toggle('neg',m.debt>0)}
  const tot=c.today+c.doneToday;$('#prog').textContent=cheer(c.doneToday,tot);$('#rg').style.strokeDashoffset=169.6*(1-(tot?c.doneToday/tot:0));$('#rt').textContent=tot?Math.round(100*c.doneToday/tot)+'%':'–';$('#ringw').setAttribute('aria-label',`Today: ${c.doneToday} of ${tot} done`);
  $('#actions').innerHTML=view==='all'&&c.done?'<button id="clr">Clear completed</button>':'';
  justId=null;
  if('setAppBadge' in navigator){(c.today?navigator.setAppBadge(c.today):navigator.clearAppBadge()).catch(()=>{})}
}
function setView(v){view=v;mAsOf=new Date();picking=false;pEdit=null;document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-selected',b.dataset.v===v));render();scrollTo({top:0})}
document.querySelector('nav').addEventListener('click',e=>{const b=e.target.closest('button');if(b)setView(b.dataset.v)});

/* ---------- actions ---------- */
$('#list').addEventListener('submit',e=>{if(e.target.id!=='padd')return;e.preventDefault();const first=clean($('#pfirst').value),last=clean($('#plast').value);if(!first)return $('#pfirst').focus();const p={id:uid('p'),first,last,name:joinName(first,last),group:pGroup,lastContact:null,lastTry:null,hist:[],created:Date.now()};$('#pfirst').value='';$('#plast').value='';S.put('person',p);ensureDraw();render();$('#pfirst')?.focus()});
$('#list').addEventListener('submit',e=>{if(e.target.id!=='pedit')return;e.preventDefault();const p=people.get(pEdit);if(!p){pEdit=null;return render()}const first=clean($('#efirst').value),last=clean($('#elast').value);if(!first)return $('#efirst').focus();S.put('person',{...p,first,last,name:joinName(first,last),group:eGroup});pEdit=null;render();toast('Saved')});
$('#list').addEventListener('submit',e=>{if(e.target.id!=='jform')return;e.preventDefault();const title=$('#jt').value.trim().replace(/\s+/g,' ').slice(0,80);if(!title)return $('#jt').focus();
  const n=Math.max(1,Math.min(365,parseInt($('#jn').value)||1)),u=UNITS[$('#ju').value]?$('#ju').value:'week',d=/^\d{4}-\d{2}-\d{2}$/.test($('#jd').value)?$('#jd').value:today();
  const j=jEdit&&jobs.get(jEdit)?{...jobs.get(jEdit),title,every:n,unit:u,next:d}:{id:'h'+Date.now().toString(36)+Math.random().toString(36).slice(2,5),title,every:n,unit:u,next:d,last:null,created:Date.now()};
  jEdit=null;S.put('job',j);ensureJobs();render();toast(d<=today()?'Added — it’s in Today now':'Added — first one '+pISO(d).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short'}))});
document.addEventListener('click',e=>{if(e.target.id==='egrp'){eGroup=eGroup==='family'?'friend':'family';e.target.dataset.g=eGroup;e.target.textContent=eGroup==='family'?'Family':'Friend';return}if(e.target.id==='pgrp'){pGroup=pGroup==='family'?'friend':'family';e.target.dataset.g=pGroup;e.target.textContent=pGroup==='family'?'Family':'Friend'}});
$('#list').addEventListener('change',e=>{if(e.target.id==='bver'&&bib){bSave({...bib,ver:e.target.value});return}const id=e.target.dataset?.pick;if(!id)return;e.target.checked?sel.add(id):sel.delete(id);const b=$('[data-a=plan]');if(b){b.disabled=!sel.size;b.textContent=sel.size?`Add ${sel.size} to Today`:'Add to Today'}});
$('#list').addEventListener('click',e=>{
  const a=e.target.closest('[data-a]')?.dataset.a,li=e.target.closest('.t'),id=li?.dataset.id,t=id&&tasks.get(id);
  if(a==='signin')return openSettings();
  if(a==='chat')return openChat();
  if(a==='mset'){mSet=!mSet;return render()}
  if(a==='mdel'){const x=spends.get(e.target.closest('[data-sid]').dataset.sid);if(!x)return;S.del('spend',x.id);render();toast('Removed '+money(x.cents),false,'Undo',()=>{S.put('spend',x);render()});return}
  if(a==='gopeople')return setView('people');
  if(a==='bstart'){bOpen=false;return bSave({plan:'nav555',start:today(),done:0,log:[],ver:bib?.ver||'NIV'})}
  if(a==='bread'&&bib){const i=+bib.done||0;if(i>=PLAN_DAYS)return;burst(e.target.closest('button'));bSave({...bib,done:i+1,log:[...(bib.log||[]),{d:today(),i}].slice(-30)});toast('Reading logged — well done');return}
  if(a==='bundo'&&bib){const l=[...(bib.log||[])],k=l.map(x=>x.d).lastIndexOf(today());if(k<0)return;const x=l.splice(k,1)[0];bSave({...bib,done:Math.max(0,(+bib.done||0)-1),log:l});return}
  if(a==='bmore'){bOpen=!bOpen;return render()}
  if(a==='brestart'){const old=bib;bSave({plan:'nav555',start:today(),done:0,log:[],ver:bib?.ver||'NIV'});toast('Plan restarted from Mark 1',false,'Undo',()=>bSave(old));return}
  if(a==='jpre'){const p=PRESETS[+e.target.closest('[data-i]').dataset.i];if(p){$('#jt').value=p[0];$('#jn').value=p[1];$('#ju').value=p[2];$('#jt').focus()}return}
  if(a==='jcancel'){jEdit=null;return render()}
  const hj=e.target.closest('.hj');if(hj){const j=jobs.get(hj.dataset.jid);if(!j)return;
    if(a==='jnow'){const t={id:'j'+j.id+'_now'+Date.now().toString(36),title:j.title,due:today(),p:2,cat:'personal',job:j.id,done:false,doneAt:null,created:Date.now()};put(t);toast('Added to Today');return}
    if(a==='jedit'){jEdit=j.id;render();$('#jt')?.focus();return}
    if(a==='jdel'){S.del('job',j.id);render();toast('Removed '+j.title,false,'Undo',()=>{S.put('job',j);render()});return}
    return}
  if(a==='pcontact'||a==='ptried'){const d=draws.get(today());if(d){if(a==='pcontact')burst(e.target.closest('button'));logContact(d.pid,a==='pcontact'?'c':'t');render();toast(a==='pcontact'?'Logged — nice catch-up':'Logged the try')}return}
  if(a==='pseen'){const d=draws.get(today());const p=d&&people.get(d.pid);if(!p)return;const prevP={...p,hist:[...(p.hist||[])]};
    const n={...p,lastContact:today(),lastSeen:today(),hist:[...(p.hist||[]),{d:today(),o:'s'}].slice(-12)};S.put('person',n);
    const skipped=[...(d.skipped||[]),d.pid],nid=pick(skipped.length>=people.size?[d.pid]:skipped,String(skipped.length));
    S.put('draw',nid&&nid!==d.pid?{...d,pid:nid,skipped,outcome:null}:{...d,outcome:'seen'});render();
    toast(nid&&nid!==d.pid?`Noted — here’s someone you see less`:'Noted',false,'Undo',()=>{S.put('person',prevP);S.put('draw',d);render()});return}
  if(a==='predraw'){const d=draws.get(today());if(!d)return;const skipped=[...(d.skipped||[]),d.pid],nid=pick(skipped.length>=people.size?[d.pid]:skipped,String(skipped.length));if(!nid)return;S.put('draw',{...d,pid:nid,skipped});return render()}
  if(a==='pundo'){const d=draws.get(today());if(d&&undoP&&undoP.id===d.pid)S.put('person',undoP);if(d)S.put('draw',{...d,outcome:null});undoP=null;return render()}
  const pr=e.target.closest('.pr');if(pr){const pid=pr.dataset.pid,p=people.get(pid);if(!p)return;
    if(a==='pspoke'){logContact(pid,'c');render();toast('Logged — spoke with '+firstName(p));return}
    if(a==='pedit'){pEdit=pid;eGroup=p.group==='family'?'family':'friend';render();$('#efirst')?.focus();return}
    if(a==='pcancel'){pEdit=null;return render()}
    if(a==='pdel'){S.del('person',pid);render();toast('Removed '+p.name,false,'Undo',()=>{S.put('person',p);render()});return}
    return}
  if(a==='pickopen'){picking=true;return render()}
  if(a==='pickclose'){picking=false;sel.clear();return render()}
  if(a==='plan'){const n=sel.size;for(const i of sel){const x=tasks.get(i);if(x)put({...x,due:today()},true)}sel.clear();picking=false;render();toast(`${n} added to Today — you’ve got this`);return}
  if(!t)return;
  if(e.target.closest('.ck')){if(!t.done)burst(e.target.closest('.ck'));justId=id;upd(id,{done:!t.done,doneAt:t.done?null:Date.now(),closed:false});return}
  if(a==='del')return del(id);
  if(a==='prio'){const n=prio(t),nx=n>=3?1:n+1;upd(id,{p:nx,pri:0});return toast('Priority '+PL[nx])}
  if(a==='cat'){upd(id,{cat:catOf(t)==='work'?'personal':'work'});return}
  if(a==='today'){upd(id,{due:today()});return toast('Moved to Today')}
  if(a==='tomorrow'){const on=t.due===tomorrow();upd(id,{due:on?null:tomorrow()});return toast(on?'No longer planned for tomorrow':'Planned for tomorrow — it’ll be in Today')}
  if(a==='all'){upd(id,{due:null});return toast('Moved back to All tasks')}
  if(e.target.closest('.ti'))editTitle(e.target.closest('.ti'));
});
function editTitle(s){const id=s.closest('.t').dataset.id;const inp=document.createElement('input');inp.className='ed';inp.value=tasks.get(id).title;inp.enterKeyHint='done';s.replaceWith(inp);inp.focus();inp.select();let done=false;const fin=ok=>{if(done)return;done=true;const v=inp.value.trim();if(ok&&v&&v!==tasks.get(id)?.title)upd(id,{title:v.slice(0,300)});else render()};inp.onkeydown=k=>{if(k.key==='Enter')fin(true);if(k.key==='Escape')fin(false)};inp.onblur=()=>fin(true)}
function burst(el){if(!el||matchMedia('(prefers-reduced-motion:reduce)').matches)return;const r=el.getBoundingClientRect(),cs=['#2f5bff','#ff5a3c','#ffc83d','#2bb673'];for(let i=0;i<14;i++){const p=document.createElement('i');p.className='cf';const a=Math.random()*Math.PI*2,d=30+Math.random()*40;p.style.cssText=`left:${r.left+r.width/2-4}px;top:${r.top+r.height/2-4}px;background:${cs[i%4]};--x:${Math.cos(a)*d}px;--y:${Math.sin(a)*d}px;--r:${Math.random()*360}deg`;document.body.append(p);setTimeout(()=>p.remove(),750)}}
$('#foot').addEventListener('click',e=>{if(e.target.id==='clr'){const d=[...tasks.values()].filter(x=>x.done);if(!d.length)return;lastGone=d;d.forEach(x=>S.del('task',x.id));render();toast(`Cleared ${d.length} completed`,true)}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&pEdit&&document.activeElement?.closest?.('#pedit')){pEdit=null;render();return}if(e.key==='n'&&!/INPUT|TEXTAREA/.test(document.activeElement.tagName)&&!$('#settings').open&&!e.metaKey&&!e.ctrlKey){e.preventDefault();$('#q').focus()}});

let tt,tAct=null;
function toast(m,undo,label,fn){$('#tmsg').textContent=m;const b=$('#undo');tAct=undo?()=>{if(lastGone)[].concat(lastGone).forEach(x=>put(x,true));lastGone=null;render()}:fn||null;b.hidden=!tAct;b.textContent=undo?'Undo':label||'';$('#toast').classList.add('on');clearTimeout(tt);tt=setTimeout(()=>{$('#toast').classList.remove('on');lastGone=null},5000)}
$('#undo').addEventListener('click',()=>{tAct?.();tAct=null;$('#toast').classList.remove('on')});

/* ---------- start ---------- */
/* the money total refreshes every hour (and whenever you come back to the app) */
setInterval(()=>{mAsOf=new Date();if(view==='money'||spends.size)render()},3600000);
let lastDay=today();setInterval(()=>{if(today()!==lastDay){lastDay=today();head();ensureDraw();ensureJobs();render()}},60000);
loadLocal();if(configured())sync='syncing';head();showStatus();ensureDraw();ensureJobs();render();initSync();
if('serviceWorker' in navigator&&location.protocol==='https:')navigator.serviceWorker.register('sw.js').catch(()=>{});
}
