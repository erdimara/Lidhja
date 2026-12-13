'use strict';
const $=s=>document.querySelector(s), MAX=25*1024*1024;
const el=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids.filter(k=>k!=null));return e};
const uid=()=>crypto.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2);
const rid=()=>'lj-'+[...crypto.getRandomValues(new Uint8Array(12))].map(b=>(b%36).toString(36)).join('');
const load=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}};
const save=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}};
const validId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{4,64}$/.test(s);

const me=load('me',{id:rid(),name:'',lang:(navigator.language||'sq').slice(0,2),theme:matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'});
const contacts=load('contacts',{}), conns={}, boards={}, urls=new Map(), ttls=load('ttls',{});
let peer, cur=null, reply=null, editing=null, ink=false, msgs=[];
const persist=()=>{save('me',me);save('contacts',contacts);save('ttls',ttls)};

/* ---------- ruajtja (IndexedDB) ---------- */
const dbp=new Promise((res,rej)=>{const r=indexedDB.open('lidhja',1);r.onupgradeneeded=()=>r.result.createObjectStore('m',{keyPath:'key'}).createIndex('peer','peer');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
async function db(mode,fn){const d=await dbp;return new Promise((res,rej)=>{const t=d.transaction('m',mode),r=fn(t.objectStore('m'));t.oncomplete=()=>res(r?.result);t.onerror=()=>rej(t.error)})}
const put=m=>db('readwrite',s=>s.put(m)), drop=k=>db('readwrite',s=>s.delete(k));
const get=(p,id)=>db('readonly',s=>s.get(p+':'+id));
const history=p=>db('readonly',s=>s.index('peer').getAll(p)).then(l=>l.sort((a,b)=>a.ts-b.ts));

/* ---------- ndihmës UI ---------- */
function toast(t){const e=$('#toast');e.textContent=t;e.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>e.hidden=true,3500)}
function dialog(...nodes){const d=$('#dlg');$('#dlgBody').replaceChildren(...nodes,el('button',{textContent:'Mbyll',onclick:()=>d.close()}));if(!d.open)d.showModal()}
function ask(title,fields,ok='OK'){return new Promise(res=>{let done=false;const inputs=fields.map(f=>el('input',{placeholder:f.ph,type:f.type||'text',value:f.value||''}));
 dialog(el('b',{textContent:title}),...inputs,el('button',{className:'on',textContent:ok,onclick:()=>{done=true;res(inputs.map(i=>i.value.trim()));$('#dlg').close()}}));
 $('#dlg').addEventListener('close',()=>{if(!done)res(null)},{once:true})})}
function notify(title,body){if(!document.hidden||self.Notification?.permission!=='granted')return;navigator.serviceWorker?.ready.then(r=>r.showNotification(title,{body,icon:'icons/192.png',tag:'lidhja'}))}
const nameOf=p=>contacts[p]?.name||p.slice(0,9);
const online=p=>!!conns[p]?.open;

/* ---------- rrjeti ---------- */
function start(){
 // ?server=host:port për server sinjalizimi tëndin
 const q=new URLSearchParams(location.search).get('server')||'';let opt={};
 if(q){const [host,port]=q.split(':');opt={host,port:+port||443,path:'/',secure:location.protocol==='https:'}}
 peer=new Peer(me.id,opt);
 peer.on('open',()=>{$('#net').textContent='Online · '+me.id;Object.keys(contacts).forEach(connect)});
 peer.on('disconnected',()=>{$('#net').textContent='Pa lidhje me serverin, po provoj…';setTimeout(()=>!peer.destroyed&&peer.disconnected&&peer.reconnect(),3000)});
 peer.on('error',e=>{if(e.type==='peer-unavailable')return;$('#net').textContent=e.type==='unavailable-id'?'ID e zënë: mbyll dritaret e tjera dhe rifresko':'Problem me lidhjen: '+e.type});
 peer.on('connection',c=>{if(!validId(c.peer))return c.close();wire(c)});
 peer.on('call',incomingCall);
}
function connect(p){if(!peer?.open||online(p))return;wire(peer.connect(p,{reliable:true}))}
function wire(c){const p=c.peer;
 c.on('open',async()=>{
  if(!contacts[p]){if(!confirm('Kërkesë e re për bisedë nga '+p+'. Ta pranoj?'))return c.close();contacts[p]={name:''};persist()}
  conns[p]=c;c.send({t:'hello',name:me.name});refresh();
  for(const m of await history(p)) if(m.mine&&(m.status==='pending'||m.status==='sent')&&!(m.sendAt>Date.now()))transmit(m);
 });
 let q=Promise.resolve(); // mesazhet përpunohen me radhë
 c.on('data',d=>{q=q.then(()=>contacts[p]&&handle(p,d)).catch(e=>console.warn(e))});
 c.on('close',()=>{if(conns[p]===c)delete conns[p];refresh()});
}
const send=(p,o)=>{if(!online(p))return false;conns[p].send(o);return true};
const WIRE=['id','kind','text','ts','reply','ttl','ink','file','name','mime','opts','board','turn','x','o','lat','lon'];
function transmit(m){const o={};for(const k of WIRE)if(m[k]!==undefined)o[k]=m[k];if(send(m.peer,{t:'msg',m:o})&&m.status==='pending'){m.status='sent';put(m);if(cur===m.peer)redraw(m)}}

async function handle(p,d){
 if(!d||typeof d.t!=='string')return;
 const m=d.id?await get(p,String(d.id)):null;
 switch(d.t){
  case 'hello':contacts[p].name=String(d.name||'').slice(0,30);persist();refresh();break;
  case 'msg':{const x=d.m;if(!x||typeof x.id!=='string'||!['text','file','poll','ttt','loc'].includes(x.kind))return;
   if(await get(p,x.id)){send(p,{t:'ack',id:x.id});return}
   const n={};for(const k of WIRE)if(x[k]!==undefined)n[k]=x[k];
   Object.assign(n,{key:p+':'+x.id,peer:p,mine:false,ts:Date.now(),reacts:{}});
   if(n.file&&n.file.byteLength>MAX)return;
   if(n.ttl)n.expires=Date.now()+n.ttl*1000;
   await put(n);send(p,{t:'ack',id:n.id});
   if(cur===p){add(n);if(!document.hidden)send(p,{t:'read',id:n.id});else n.unread=true,put(n)}
   else{n.unread=true;await put(n);contacts[p].unread=(contacts[p].unread||0)+1;persist();refresh()}
   notify(nameOf(p),n.kind==='text'&&!n.ink?n.text:'Mesazh i ri');break}
  case 'ack':if(m?.mine&&m.status!=='read'){m.status='delivered';await put(m);redraw(m)}break;
  case 'read':if(m?.mine){m.status='read';await put(m);redraw(m)}break;
  case 'typing':if(cur===p){$('#typing').hidden=false;clearTimeout(handle.t);handle.t=setTimeout(()=>$('#typing').hidden=true,2000)}break;
  case 'react':if(m){m.reacts={...m.reacts,them:String(d.e).slice(0,4)};await put(m);redraw(m)}break;
  case 'edit':if(m&&!m.mine&&m.kind==='text'){m.text=String(d.text);m.edited=true;await put(m);redraw(m)}break;
  case 'del':if(m&&!m.mine){await remove(m)}break;
  case 'vote':if(m?.kind==='poll'){m.votes={...m.votes,them:d.i|0};await put(m);redraw(m)}break;
  case 'ttt':if(m?.kind==='ttt')await move(m,d.i|0,false);break;
  case 'draw':{const s=d.s;if(s&&Array.isArray(s)){(boards[p]||=[]).push(s);paint(p,s)}break}
  case 'wipe':boards[p]=[];repaint(p);break;
  case 'caption':showCaption(String(d.text).slice(0,200),String(d.lang||'').slice(0,5));break;
  case 'hangup':endCall(false);break;
 }
}

/* ---------- lista & biseda ---------- */
function refresh(){
 $('#contacts').replaceChildren(...Object.keys(contacts).map(p=>el('li',{className:p===cur?'sel':'',onclick:()=>openChat(p)},
  el('span',{className:'dot'+(online(p)?' up':'')}),el('span',{textContent:nameOf(p)}),contacts[p].unread?el('span',{className:'badge',textContent:contacts[p].unread}):null)));
 if(cur){$('#pName').textContent=nameOf(cur);$('#pState').textContent=(online(cur)?'online':'offline · mesazhet presin në radhë')+(ttls[cur]?` · zhduken pas ${ttls[cur]}s`:'')}
}
async function openChat(p){cur=p;reply=editing=null;ctx();contacts[p].unread=0;persist();
 $('#empty').hidden=true;$('#chat').hidden=false;$('#app').classList.add('open');$('#search').hidden=true;$('#search').value='';
 msgs=await history(p);$('#msgs').replaceChildren(...msgs.map(render));bottom();refresh();markRead();connect(p)}
async function markRead(){if(!cur||document.hidden)return;for(const m of await history(cur))if(m.unread&&send(cur,{t:'read',id:m.id})){delete m.unread;put(m)}}
const bottom=()=>{const l=$('#msgs');l.scrollTop=l.scrollHeight};
function add(m){$('#msgs').append(render(m));bottom()}
const node=m=>document.querySelector(`[data-k="${CSS.escape(m.key)}"]`);
function redraw(m){node(m)?.replaceWith(render(m))}
async function remove(m){await drop(m.key);node(m)?.remove();URL.revokeObjectURL(urls.get(m.key));urls.delete(m.key)}
const preview=m=>m.kind==='text'?(m.ink?'mesazh i fshehur':m.text.slice(0,80)):({file:'📎 '+m.name,poll:'📊 '+m.text,ttt:'❌⭕ Lojë',loc:'📍 Vendndodhje'})[m.kind];
function render(m){
 const li=el('li',{className:'msg'+(m.mine?' mine':'')+(m.ink?' ink':'')});li.dataset.k=m.key;
 if(m.reply)li.append(el('div',{className:'quote',textContent:String(m.reply).slice(0,100)}));
 const b=el('div',{className:'body'});li.append(b);
 if(m.kind==='text')linkify(b,String(m.text));
 else if(m.kind==='file'){let u=urls.get(m.key);if(!u)urls.set(m.key,u=URL.createObjectURL(new Blob([m.file],{type:String(m.mime)})));
  const t=String(m.mime).split('/')[0];
  b.append(t==='image'?el('img',{src:u,alt:m.name}):t==='audio'?el('audio',{src:u,controls:true}):t==='video'?el('video',{src:u,controls:true}):'',el('a',{href:u,download:String(m.name),textContent:'⬇ '+m.name}))}
 else if(m.kind==='poll'){const v=m.votes||{};b.append(el('b',{textContent:'📊 '+m.text}),...(m.opts||[]).slice(0,6).map((o,i)=>el('button',{className:'opt'+(v.me===i?' on':''),textContent:`${o} · ${[v.me,v.them].filter(x=>x===i).length}`,onclick:async()=>{if(!send(m.peer,{t:'vote',id:m.id,i}))return toast('Miku është offline');m.votes={...v,me:i};await put(m);redraw(m)}})))}
 else if(m.kind==='ttt'){const s=state(m),myMark=m.mine?'X':'O';b.append(el('div',{textContent:s.win?(s.win===myMark?'Fitove 🎉':'Humbe'):s.full?'Barazim':s.turn===myMark?`Radha jote (${myMark})`:'Radha e mikut'}),
  el('div',{className:'ttt'},...s.cells.map((c,i)=>el('button',{textContent:c||'',ariaLabel:'kutia '+(i+1),onclick:()=>{if(s.turn!==myMark||s.win||c)return;if(!online(m.peer))return toast('Miku është offline');move(m,i,true)}}))))}
 else if(m.kind==='loc'){const u=`https://www.openstreetmap.org/?mlat=${+m.lat}&mlon=${+m.lon}#map=16/${+m.lat}/${+m.lon}`;b.append(el('a',{href:u,target:'_blank',rel:'noopener',textContent:'📍 Hap vendndodhjen në hartë'}))}
 if(m.tr)li.append(el('div',{className:'tr',textContent:m.tr}));
 const st=m.sendAt>Date.now()?'⏳ '+new Date(m.sendAt).toLocaleString():{pending:'🕓',sent:'✓',delivered:'✓✓',read:'✓✓ lexuar'}[m.status]||'';
 li.append(el('div',{className:'meta',textContent:`${m.ttl?'💨 ':''}${m.edited?'ndryshuar · ':''}${new Date(m.ts).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})} ${m.mine?st:''}`}));
 const r=Object.values(m.reacts||{}).join(' ');if(r)li.append(el('div',{className:'reacts',textContent:r}));
 li.onclick=e=>{if(e.target.closest('button,a,audio,video'))return;if(m.ink&&!li.classList.contains('show'))return li.classList.add('show');actions(m)};
 return li}
function linkify(box,t){t.split(/(https?:\/\/[^\s]+)/).forEach((s,i)=>box.append(i%2?el('a',{href:s,target:'_blank',rel:'noopener noreferrer',textContent:s}):s))}
function actions(m){const close=()=>$('#dlg').close(), B=(t,f)=>el('button',{textContent:t,onclick:()=>{close();f()}});
 dialog(el('div',{className:'row'},...['👍','❤️','😂','😮','😢','🔥'].map(e=>B(e,async()=>{if(!send(m.peer,{t:'react',id:m.id,e}))return toast('Miku është offline');m.reacts={...m.reacts,me:e};await put(m);redraw(m)}))),
  B('↩️ Përgjigju',()=>{reply=preview(m);editing=null;ctx();$('#text').focus()}),
  m.kind==='text'?B('📋 Kopjo',()=>navigator.clipboard.writeText(m.text)):null,
  m.kind==='text'?B('🌐 Përkthe',()=>translate(m)):null,
  m.kind==='text'?B('🔊 Lexo me zë',()=>speechSynthesis.speak(new SpeechSynthesisUtterance(m.text))):null,
  m.mine&&m.kind==='text'?B('✏️ Ndrysho',()=>{editing=m;reply=null;$('#text').value=m.text;ctx();$('#text').focus()}):null,
  B('🗑️ Fshi për mua',()=>remove(m)),
  m.mine?B('🗑️ Fshi për të dy',()=>{if(m.status!=='pending'&&!send(m.peer,{t:'del',id:m.id}))return toast('Miku është offline');remove(m)}):null)}
async function translate(m){
 if(!('Translator' in self)||!('LanguageDetector' in self))return toast('Përkthimi në pajisje kërkon Chrome të ri në kompjuter');
 try{toast('Po përkthej…');const det=await LanguageDetector.create(),[g]=await det.detect(m.text);
  const tr=await Translator.create({sourceLanguage:g.detectedLanguage,targetLanguage:me.lang});m.tr=await tr.translate(m.text);await put(m);redraw(m)}
 catch{toast('Kjo gjuhë nuk mbështetet nga përkthyesi i shfletuesit')}}

/* ---------- dërgimi ---------- */
async function post(p,extra,sendAt){
 const m={id:uid(),peer:p,mine:true,ts:sendAt||Date.now(),status:'pending',reacts:{},...extra};m.key=p+':'+m.id;
 if(ttls[p]){m.ttl=ttls[p];m.expires=(sendAt||Date.now())+m.ttl*1000} if(sendAt)m.sendAt=sendAt;
 await put(m);if(cur===p)add(m);if(!sendAt)transmit(m);return m}
function ctx(){const c=$('#ctx');c.hidden=!reply&&!editing;c.firstElementChild.textContent=editing?'✏️ Po ndryshon mesazhin':'↩️ '+reply}
$('#ctx button').onclick=()=>{if(editing)$('#text').value='';reply=editing=null;ctx()};
$('#composer').onsubmit=async e=>{e.preventDefault();const t=$('#text').value.trim();if(!t||!cur)return;
 if(editing){const m=editing;if(m.status!=='pending'&&!send(cur,{t:'edit',id:m.id,text:t}))return toast('Miku është offline');m.text=t;m.edited=true;await put(m);redraw(m)}
 else await post(cur,{kind:'text',text:t,reply:reply||undefined,ink:ink||undefined});
 $('#text').value='';reply=editing=null;ink=false;$('#bInk').classList.remove('on');ctx()};
let lastTyping=0;
$('#text').oninput=()=>{if(Date.now()-lastTyping>1000){lastTyping=Date.now();send(cur,{t:'typing'})}};
$('#text').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&matchMedia('(pointer:fine)').matches){e.preventDefault();$('#composer').requestSubmit()}};
$('#bInk').onclick=()=>{ink=!ink;$('#bInk').classList.toggle('on',ink)};
$('#emojis').append(...[...'😀😂🥹😊😍😘😎🤔😴😭😡👍👎👏🙏💪🔥🎉❤💔👀✅🤝☕'].map(c=>el('button',{type:'button',textContent:c,onclick:()=>$('#text').value+=c})));
$('#bEmoji').onclick=()=>$('#emojis').hidden=!$('#emojis').hidden;
async function sendFile(f,p=cur){if(!f||!p)return;if(f.size>MAX)return toast('Maksimumi është 25 MB');
 await post(p,{kind:'file',name:f.name||'skedar',mime:f.type||'application/octet-stream',file:await f.arrayBuffer()})}
$('#bFile').onclick=()=>$('#file').click();$('#file').onchange=e=>{sendFile(e.target.files[0]);e.target.value=''};
$('#chat').ondragover=e=>e.preventDefault();$('#chat').ondrop=e=>{e.preventDefault();sendFile(e.dataTransfer.files[0])};
$('#text').onpaste=e=>{const f=e.clipboardData.files[0];if(f){e.preventDefault();sendFile(f)}};
let rec;
$('#bRec').onclick=async()=>{if(rec?.state==='recording')return rec.stop();
 try{const s=await navigator.mediaDevices.getUserMedia({audio:true}),parts=[],p=cur;rec=new MediaRecorder(s);
  rec.ondataavailable=e=>parts.push(e.data);rec.onstop=()=>{s.getTracks().forEach(t=>t.stop());$('#bRec').classList.remove('on');const type=rec.mimeType.split(';')[0];sendFile(new File(parts,'zanor.'+(type.split('/')[1]||'webm'),{type}),p)};
  rec.start();$('#bRec').classList.add('on');toast('Po regjistroj. Shtyp sërish 🎙️ për ta dërguar')}catch{toast('Nuk u lejua mikrofoni')}};
const SR=self.SpeechRecognition||self.webkitSpeechRecognition;
$('#bDict').onclick=()=>{if(!SR)return toast('Ky shfletues nuk ka diktim');const r=new SR();r.lang=me.lang==='sq'?'sq-AL':me.lang;r.onresult=e=>$('#text').value+=e.results[0][0].transcript+' ';r.onerror=()=>toast('Diktimi nuk funksionoi për këtë gjuhë');r.onend=()=>$('#bDict').classList.remove('on');r.start();$('#bDict').classList.add('on')};

/* ---------- lojë, tabelë ---------- */
function state(m){const cells=Array(9).fill(null);(m.turn||[]).forEach((c,i)=>cells[c]=i%2?'O':'X');
 const w=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]].find(([a,b,c])=>cells[a]&&cells[a]===cells[b]&&cells[a]===cells[c]);
 return{cells,win:w&&cells[w[0]],full:cells.every(Boolean),turn:(m.turn||[]).length%2?'O':'X'}}
async function move(m,i,local){const s=state(m),mark=(local===m.mine)?'X':'O';if(i<0||i>8||s.cells[i]||s.win||s.turn!==mark)return;
 m.turn=[...(m.turn||[]),i];await put(m);redraw(m);if(local)send(m.peer,{t:'ttt',id:m.id,i})}
let canvas;
function paint(p,[x1,y1,x2,y2,col]){if(!canvas?.isConnected||canvas.dataset.p!==p)return;const g=canvas.getContext('2d');g.strokeStyle=String(col);g.lineWidth=4;g.lineCap='round';g.beginPath();g.moveTo(x1*canvas.width,y1*canvas.height);g.lineTo(x2*canvas.width,y2*canvas.height);g.stroke()}
function repaint(p){if(!canvas?.isConnected||canvas.dataset.p!==p)return;canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);(boards[p]||[]).forEach(s=>paint(p,s))}
function board(){const p=cur;canvas=el('canvas',{width:800,height:600});canvas.dataset.p=p;let last=null;
 const color=el('input',{type:'color',value:'#0f766e'});
 const pt=e=>{const r=canvas.getBoundingClientRect();return[(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height]};
 canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);last=pt(e)};canvas.onpointerup=canvas.onpointercancel=()=>last=null;
 canvas.onpointermove=e=>{if(!last)return;const n=pt(e),s=[...last,...n,color.value];last=n;(boards[p]||=[]).push(s);paint(p,s);send(p,{t:'draw',s})};
 dialog(el('b',{textContent:'Tabela e përbashkët (vizatoni të dy live)'}),canvas,el('div',{className:'row'},color,el('button',{textContent:'Pastro',onclick:()=>{boards[p]=[];repaint(p);send(p,{t:'wipe'})}})));repaint(p)}

/* ---------- menuja ---------- */
$('#bMore').onclick=e=>{e.stopPropagation();$('#menu').hidden=!$('#menu').hidden};
document.addEventListener('click',()=>$('#menu').hidden=true);
const menu={
 search(){$('#search').hidden=false;$('#search').focus()},
 board,
 game(){if(!online(cur))return toast('Miku është offline');post(cur,{kind:'ttt',turn:[]})},
 async poll(){const p=cur,v=await ask('Sondazh i ri',[{ph:'Pyetja'},{ph:'Opsioni 1'},{ph:'Opsioni 2'},{ph:'Opsioni 3 (opsionale)'}],'Dërgo');if(v&&v[0]&&v[1]&&v[2])post(p,{kind:'poll',text:v[0],opts:v.slice(1).filter(Boolean)})},
 loc(){const p=cur;navigator.geolocation.getCurrentPosition(g=>{if(confirm('T’ia dërgoj vendndodhjen '+nameOf(p)+'?'))post(p,{kind:'loc',lat:g.coords.latitude,lon:g.coords.longitude})},()=>toast('Nuk u lejua vendndodhja'))},
 async sched(){const p=cur,v=await ask('Kapsulë kohore: dërgohet më vonë (aplikacioni duhet të jetë i hapur)',[{ph:'Mesazhi'},{ph:'Kur',type:'datetime-local'}],'Planifiko');if(!v)return;const at=+new Date(v[1]);if(!v[0]||!(at>Date.now()))return toast('Shkruaj mesazhin dhe një kohë në të ardhmen');post(p,{kind:'text',text:v[0]},at)},
 async ttl(){const p=cur,v=await ask('Zhduk mesazhet e mia pas sa sekondash? (0 = jo)',[{ph:'sekonda',type:'number',value:ttls[p]||0}]);if(!v)return;const n=Math.max(0,Math.floor(+v[0]||0));if(n)ttls[p]=n;else delete ttls[p];persist();refresh()},
 async lang(){const v=await ask('Gjuha për përkthim dhe diktim (sq, en, it, de…)',[{ph:'kodi',value:me.lang}]);if(v&&/^[a-z]{2,3}$/i.test(v[0])){me.lang=v[0].toLowerCase();persist()}},
 async safety(){const pc=conns[cur]?.peerConnection;if(!pc)return toast('Duhet të jeni të dy online');
  const fp=d=>(d.sdp.match(/a=fingerprint:\S+ (\S+)/)||[])[1];const data=[fp(pc.localDescription),fp(pc.remoteDescription)].sort().join('|');
  const h=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data)));
  dialog(el('b',{textContent:'Kodi i sigurisë'}),el('h2',{textContent:[0,1,2,3,4].map(i=>String((h[i*2]<<8|h[i*2+1])%100000).padStart(5,'0')).join(' ')}),el('p',{textContent:'Krahasojeni me zë ose ballë për ballë. Nëse është i njëjtë te të dy, askush nuk është futur në mes.'}))},
 async export(){const l=(await history(cur)).map(m=>`[${new Date(m.ts).toLocaleString()}] ${m.mine?'Unë':nameOf(cur)}: ${m.kind==='text'?m.text:preview(m)}`);
  const a=el('a',{href:URL.createObjectURL(new Blob([l.join('\n')],{type:'text/plain'})),download:'biseda.txt'});a.click()},
 async clear(){if(!confirm('Të fshihet e gjithë biseda nga kjo pajisje?'))return;for(const m of await history(cur))await remove(m)},
 async remove(){if(!confirm('Të hiqet kontakti dhe biseda?'))return;const p=cur;await menu.clearNow(p);delete contacts[p];conns[p]?.close();delete conns[p];persist();cur=null;$('#chat').hidden=true;$('#empty').hidden=false;$('#app').classList.remove('open');refresh()},
 async clearNow(p){for(const m of await history(p))await drop(m.key)}
};
$('#menu').onclick=e=>{const a=e.target.dataset.a;if(a)menu[a]()};
$('#search').oninput=e=>{const q=e.target.value.toLowerCase();document.querySelectorAll('.msg').forEach(n=>n.hidden=!n.textContent.toLowerCase().includes(q))};
$('#bBack').onclick=()=>{cur=null;$('#app').classList.remove('open');$('#chat').hidden=true;$('#empty').hidden=false;refresh()};

/* ---------- thirrjet ---------- */
let call=null,local=null,screen=null,fx=0,fxRaf=0,captions=null;
const FX=['none','grayscale(1)','sepia(.9)','blur(6px)','hue-rotate(120deg) saturate(1.6)'];
const media=video=>navigator.mediaDevices.getUserMedia({audio:true,video});
function bind(c,p){call=c;c.callPeer=p;$('#call').hidden=false;$('#localV').srcObject=local;$('#callInfo').textContent=nameOf(p)+' · po lidhet…';
 $('#cCam').hidden=$('#cFx').hidden=$('#cScreen').hidden=!local.getVideoTracks().length;
 c.on('stream',s=>{$('#remoteV').srcObject=s;$('#callInfo').textContent=nameOf(p)});c.on('close',()=>endCall(false))}
async function startCall(video){if(call)return;if(!online(cur))return toast('Miku është offline');const p=cur;
 try{local=await media(video)}catch{return toast('Nuk u lejua mikrofoni ose kamera')}bind(peer.call(p,local,{metadata:{video}}),p)}
async function incomingCall(c){if(call||!contacts[c.peer])return c.close();const video=!!c.metadata?.video;notify(nameOf(c.peer),'Thirrje hyrëse');
 if(!confirm(`${nameOf(c.peer)} po të thërret (${video?'video':'zë'}). Ta pranoj?`)){send(c.peer,{t:'hangup'});return c.close()}
 try{local=await media(video)}catch{send(c.peer,{t:'hangup'});return c.close()}c.answer(local);bind(c,c.peer)}
function endCall(tell=true){if(!call&&!local)return;const c=call;call=null;if(tell&&c)send(c.callPeer,{t:'hangup'});c?.close();
 [local,screen].forEach(s=>s?.getTracks().forEach(t=>t.stop()));local=screen=null;cancelAnimationFrame(fxRaf);fx=0;captions?.stop();captions=null;
 $('#call').hidden=true;$('#remoteV').srcObject=$('#localV').srcObject=null;$('#caption').textContent='';document.querySelectorAll('.bar .on').forEach(b=>b.classList.remove('on'))}
const swap=track=>call?.peerConnection.getSenders().find(s=>s.track?.kind==='video')?.replaceTrack(track);
$('#bCall').onclick=()=>startCall(false);$('#bVideo').onclick=()=>startCall(true);$('#cEnd').onclick=()=>endCall();
for(const [id,kind] of [['#cMic','audio'],['#cCam','video']])$(id).onclick=()=>{local?.getTracks().filter(t=>t.kind===kind).forEach(t=>{t.enabled=!t.enabled;$(id).classList.toggle('on',!t.enabled)})};
$('#cScreen').onclick=async()=>{if(!navigator.mediaDevices.getDisplayMedia)return toast('Kjo pajisje nuk e ndan dot ekranin');
 try{screen=await navigator.mediaDevices.getDisplayMedia({video:true});cancelAnimationFrame(fxRaf);fx=0;const t=screen.getVideoTracks()[0];await swap(t);t.onended=()=>local&&swap(local.getVideoTracks()[0])}catch{}};
$('#cFx').onclick=()=>{fx=(fx+1)%FX.length;cancelAnimationFrame(fxRaf);if(!fx)return swap(local.getVideoTracks()[0]);
 const v=$('#localV'),c=el('canvas',{width:v.videoWidth||640,height:v.videoHeight||480}),g=c.getContext('2d');if(g.filter===undefined)return toast('Efektet nuk mbështeten këtu');
 const loop=()=>{g.filter=FX[fx];g.drawImage(v,0,0,c.width,c.height);fxRaf=requestAnimationFrame(loop)};loop();swap(c.captureStream(24).getVideoTracks()[0]);toast('Efekti shihet nga miku yt')};
$('#cCap').onclick=()=>{if(captions){captions.onend=null;captions.stop();captions=null;return $('#cCap').classList.remove('on')}
 if(!SR)return toast('Ky shfletues nuk ka njohje zëri');if(!confirm('Njohja e zërit mund ta dërgojë audion te shërbimi i shfletuesit (p.sh. Google). Të vazhdoj?'))return;
 captions=new SR();captions.continuous=true;captions.lang=me.lang==='sq'?'sq-AL':me.lang;captions.onresult=e=>send(call?.callPeer,{t:'caption',text:e.results[e.results.length-1][0].transcript,lang:me.lang});
 captions.onerror=()=>toast('Titrat nuk funksionuan për këtë gjuhë');captions.onend=()=>{try{call&&captions?.start()}catch{}};captions.start();$('#cCap').classList.add('on')};
async function showCaption(text,lang){
 if(lang&&lang!==me.lang&&'Translator' in self)try{const t=await Translator.create({sourceLanguage:lang,targetLanguage:me.lang});text=await t.translate(text)}catch{}
 $('#caption').textContent=text;clearTimeout(showCaption.t);showCaption.t=setTimeout(()=>$('#caption').textContent='',5000)}

/* ---------- ftesa & nisja ---------- */
function addContact(raw){let id=raw.trim();const m=id.match(/#add=([\w-]+)/);if(m)id=m[1];
 if(!validId(id)||id===me.id)return toast('ID e pavlefshme');contacts[id]||={name:''};persist();refresh();openChat(id)}
$('#addForm').onsubmit=e=>{e.preventDefault();addContact($('#addId').value);$('#addId').value=''};
$('#bShare').onclick=()=>{const link=location.origin+location.pathname+location.search+'#add='+me.id;const q=qrcode(0,'M');q.addData(link);q.make();
 const box=el('div',{className:'qr'});box.innerHTML=q.createSvgTag({cellSize:4,margin:0,scalable:true});
 dialog(el('b',{textContent:'Skanoje ose dërgoja mikut'}),box,el('code',{textContent:link}),el('button',{className:'on',textContent:'Ndaj / kopjo linkun',onclick:()=>navigator.share?navigator.share({url:link}).catch(()=>{}):navigator.clipboard.writeText(link).then(()=>toast('U kopjua'))}))};
$('#myName').value=me.name;$('#myName').onchange=e=>{me.name=e.target.value.trim();persist();Object.keys(conns).forEach(p=>send(p,{t:'hello',name:me.name}));if(self.Notification?.permission==='default')Notification.requestPermission()};
const theme=()=>document.documentElement.dataset.theme=me.theme;theme();
$('#bTheme').onclick=()=>{me.theme=me.theme==='dark'?'light':'dark';persist();theme()};
let installEvt;addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvt=e;$('#bInstall').hidden=false});
$('#bInstall').onclick=()=>{installEvt?.prompt();$('#bInstall').hidden=true};
document.addEventListener('visibilitychange',()=>{if(!document.hidden){markRead();if(peer?.disconnected)peer.reconnect();Object.keys(contacts).forEach(connect)}});
setInterval(async()=>{for(const m of await db('readonly',s=>s.getAll())){
 if(m.expires&&m.expires<Date.now())await remove(m);
 else if(m.sendAt&&m.sendAt<=Date.now()&&m.status==='pending'&&online(m.peer)){transmit(m)}}},1000);
setInterval(()=>Object.keys(contacts).forEach(connect),15000);
function fromHash(){const m=location.hash.match(/^#add=([\w-]+)$/);if(m){window.history.replaceState(null,'',location.pathname+location.search);if(confirm('Të shtoj kontaktin '+m[1]+'?'))addContact(m[1])}}
persist();refresh();start();fromHash();addEventListener('hashchange',fromHash);
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js');
