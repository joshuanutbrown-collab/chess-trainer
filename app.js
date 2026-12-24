(async()=>{
const $=id=>document.getElementById(id);
const START='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES='abcdefgh',VAL={p:1,n:3,b:3,r:5,q:9,k:0},NAME={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};
// Below about 1300 Stockfish can't limit itself, so the first levels pick among its candidate moves at random,
// weighted by quality (temp, in centipawns). Higher temp = more mistakes.
const LEVELS=[
  {n:'Beginner',d:'Makes frequent blunders.',depth:3,temp:220},
  {n:'Novice',d:'Sees simple threats, still blunders.',depth:4,temp:110},
  {n:'Casual',d:'Makes small mistakes regularly.',depth:6,temp:50},
  {n:'1500',elo:1500,time:300},{n:'1800',elo:1800,time:400},{n:'2100',elo:2100,time:600},{n:'2500',elo:2500,time:900},
  {n:'Max',d:'Full strength, no limits.',time:2500}];
const CLS={book:['Book move','var(--book)',''],best:['Best move','var(--best)','★'],good:['Good','var(--good)',''],inacc:['Inaccuracy','var(--inacc)','?!'],mist:['Mistake','var(--mist)','?'],blun:['Blunder','var(--blun)','??']};
const BAD=['inacc','mist','blun'],DAY=864e5;
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store={get(k,d){try{return JSON.parse(localStorage.getItem(k))??d}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};

if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').then(reg=>{
  // a home-screen app is resumed, not reloaded, so look for updates whenever it comes back
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)reg.update().catch(()=>{})});
}).catch(()=>{});
let book={};
const [sprite]=await Promise.all([fetch('pieces.svg').then(r=>r.text()),fetch('openings.json').then(r=>r.json()).then(b=>book=b).catch(()=>{})]);
$('sprite').innerHTML=sprite;
const piece=(color,type,cls='pc')=>`<svg class="${cls}" viewBox="0 0 45 45" aria-hidden="true"><use href="#${S.set}-${color}${type.toUpperCase()}"/></svg>`;

/* ---------- state ---------- */
let S={mode:'play',level:3,color:'w',orient:'w',showEval:true,lines:false,sound:true,name:'',theme:'slate',set:'c',look:'auto',startFen:START,sans:[],...store.get('sf-trainer',{})};
S.pick=S.pick||S.color;
let moves=[],fens=[],view=0,bookN=0,sel=null,targets=[],arrow=null,gen=0,thinking=false,pendingPromo=null,drag=null;
let branch=null;   // the reviewed game, kept while the user explores a side line
let stash=null;    // the normal game, kept while practising
let drill=null;    // {item,state,left,done}
let drills=store.get('sf-drills',[]);
let hist=store.get('sf-hist',[]); // finished games: {id,t,vs,lvl,res,acc}
let youTab=false;
const evals=new Map(); // position -> {lines (White's view), best, depth, eng, deep}
const fenKey=f=>f.split(' ').slice(0,4).join(' ');
const n=()=>moves.length;
const gameAt=i=>new Chess(fens[i]);
const evAt=i=>fens[i]&&evals.get(fenKey(fens[i]));
const myColor=()=>S.mode==='play'?S.color:S.mode==='analyze'?S.me:null;

function save(){
  const g=stash||{mode:S.mode,orient:S.orient,startFen:S.startFen,sans:branch?branch.sans:moves.map(m=>m.san)};
  store.set('sf-trainer',{...S,...g,view:stash?stash.view:branch?branch.at:view});
}
function rebuild(startFen,sans){
  const c=new Chess(startFen);fens=[c.fen()];moves=[];
  for(const s of sans){const m=c.move(s,{sloppy:true});if(!m)break;moves.push(m);fens.push(c.fen())}
  S.startFen=startFen;view=n();
  const t=terminal(fens[n()]);if(t)evals.set(fenKey(fens[n()]),t);
  clearMarks();countBook();
}
function countBook(){bookN=0;while(bookN<n()&&book[fenKey(fens[bookN+1])])bookN++}
function clearMarks(){sel=null;targets=[];arrow=null}
function truncate(i){moves.length=i;fens.length=i+1;countBook()}

/* ---------- rules helpers ---------- */
function resultAt(i){
  const g=gameAt(i);
  if(g.in_checkmate())return g.turn()==='w'?'Black wins by checkmate':'White wins by checkmate';
  if(g.in_stalemate())return'Draw by stalemate';
  if(g.insufficient_material())return'Draw by insufficient material';
  if(fens.slice(0,i+1).filter(f=>fenKey(f)===fenKey(fens[i])).length>=3)return'Draw by repetition';
  if(+fens[i].split(' ')[4]>=100)return'Draw by the 50-move rule';
  return null;
}
const mv=u=>({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});
const uciOf=m=>m.from+m.to+(m.promotion||'');
function playPv(fen,pv,max){const g=new Chess(fen),out=[];for(const u of (pv||[]).slice(0,max)){const m=g.move(mv(u));if(!m)break;out.push(m)}return out}
const sanOf=(fen,u)=>{const m=playPv(fen,[u],1)[0];return m?m.san:u};
const pvSan=(fen,pv,max=8)=>playPv(fen,pv,max).map(m=>m.san).join(' ');

/* ---------- evaluation ---------- */
const wp=e=>e.mate!=null?(e.mate>0||(e.mate===0&&!e.matedWhite)?100:0):100/(1+Math.exp(-0.00368208*e.cp));
const fmt=e=>e.mate!=null?(e.mate===0?'#':(e.mate>0?'+':'−')+'M'+Math.abs(e.mate)):(Math.abs(e.cp)<5?'':e.cp>0?'+':'−')+(Math.abs(e.cp)/100).toFixed(1);
function terminal(fen){
  const g=new Chess(fen);
  if(g.in_checkmate())return{lines:[{mate:0,matedWhite:g.turn()==='w',pv:[]}],best:null,done:true,eng:9,deep:true};
  if(g.in_stalemate()||g.insufficient_material())return{lines:[{cp:0,pv:[]}],best:null,done:true,eng:9,deep:true};
  return null;
}
function classify(i){
  const a=evAt(i),b=evAt(i+1);if(!a||!b||!a.lines[0]||!b.lines[0])return null;
  const white=moves[i].color==='w',side=e=>white?wp(e.lines[0]):100-wp(e.lines[0]);
  const pa=side(a),drop=Math.max(0,pa-side(b));
  const top=uciOf(moves[i])===a.best;
  const cls=i<bookN&&drop<10?'book':top||drop<1?'best':drop<5?'good':drop<10?'inacc':drop<20?'mist':'blun';
  return{cls,drop,pa,top,a,b,acc:top?100:Math.max(0,Math.min(100,103.1668*Math.exp(-0.04354*drop)-3.1669))};
}
// Material won by `color` along a line, measured at its last quiet moment.
function gain(line,color){
  let bal=0,at=0;
  line.forEach((m,k)=>{
    const v=(m.captured?VAL[m.captured]:0)+(m.promotion?VAL[m.promotion]-1:0);
    bal+=m.color===color?v:-v;
    if(!line[k+1]||!line[k+1].captured)at=bal;
  });
  return at;
}
function explain(i,c){
  const m=moves[i],me=m.color,him=me==='w'?'Black':'White',hc=me==='w'?'b':'w',sgn=me==='w'?1:-1;
  const a=c.a.lines[0],b=c.b.lines[0],best=c.a.best&&!c.top?sanOf(fens[i],c.a.best):'';
  const reply=playPv(fens[i+1],b.pv,7),mine=playPv(fens[i],a.pv,7),r=reply[0],w=mine[0],seq=l=>l.slice(0,5).map(x=>x.san).join(' ');
  const lost=gain(reply,hc)-(m.captured?VAL[m.captured]:0);
  let t;
  if(b.mate!=null&&b.mate*sgn<0&&r)t=`${m.san} lets ${him} force mate in ${Math.abs(b.mate)}, starting with ${r.san}.`;
  else if(a.mate!=null&&a.mate*sgn>0&&!(b.mate!=null&&b.mate*sgn>=0))t=`${m.san} misses a forced mate in ${Math.abs(a.mate)}: ${seq(mine)}.`;
  else if(lost>=2&&r)t=r.captured&&VAL[r.captured]>=3?`After ${m.san}, ${him} can take the ${NAME[r.captured]} on ${r.to} with ${r.san}.`:`After ${m.san}, ${him} wins material with ${seq(reply)}.`;
  else if(w&&gain(mine,me)-Math.max(0,-lost)>=2)t=w.captured&&VAL[w.captured]>=3?`${m.san} misses ${w.san}, which wins the ${NAME[w.captured]} on ${w.to}.`:`${m.san} misses a way to win material: ${seq(mine)}.`;
  else t=r?`${m.san} runs into ${r.san}.`:`${m.san} gives something away.`;
  if(best&&!t.includes(best))t+=` ${best} was better.`;
  return `${t} The evaluation went from ${fmt(a)} to ${fmt(b)}.`;
}

/* ---------- engines ---------- */
const LITE='engine/stockfish-19-lite-single.js',FULL='engine/stockfish-19.js',FULL_WASM='engine/stockfish-19.wasm',FULL_SIZE=99076105;
// Phones: reserve far less than the engine's usual 2 GB. It needs about 320 MB. Second try is the smallest that works.
const PHONE=[{max:8192,threads:3,hash:32},{max:6144,threads:1,hash:16}]; // max in 64 KB pages
let opp=null,ana=null,rank=0,threads=1;
let full={st:'off',pct:0,msg:''};
function useLite(){
  opp=new Engine(LITE);ana=new Engine(LITE);
  Promise.all([opp.boot,ana.boot]).then(()=>{if(!rank)rank=1;renderEngine();pump();maybeEngine();renderControls()})
    .catch(()=>{$('eng').textContent='The engine could not start in this browser.'});
}
const autoFull=()=>{
  if(S.full!=null)return S.full;
  const c=navigator.connection;
  if(matchMedia('(pointer:coarse)').matches)return false; // phones: ask before a 95 MB download
  return !(c&&(c.saveData||c.type==='cellular'))&&!(navigator.deviceMemory<4);
};
async function loadFull(){
  if(full.st==='dl'||full.st==='start'||full.st==='on')return;
  S.full=true;save();full={st:'dl',pct:0};renderEngine();
  const fail=msg=>{S.full=false;save();full={st:'err',msg};renderEngine()};
  try{
    if(!window.crossOriginIsolated){
      // Threads need headers that our service worker adds, so the page has to be loaded through it once.
      if(!('serviceWorker' in navigator)||sessionStorage.getItem('iso'))return fail('This browser can’t run the full engine here.');
      await Promise.race([navigator.serviceWorker.ready,new Promise((_,r)=>setTimeout(()=>r(new Error('sw')),30000))]);
      sessionStorage.setItem('iso','1');location.reload();return;
    }
    sessionStorage.removeItem('iso');
    const have=async()=>{try{return !!await (await caches.open('chess-trainer-engine-19')).match(FULL_WASM)}catch(e){return false}};
    if(!await have()){ // already downloaded: don't read all 95 MB an extra time
    const r=await fetch(FULL_WASM);if(!r.ok)throw new Error('download');
    const rd=r.body.getReader();let got=0;
    for(;;){const{done,value}=await rd.read();if(done)break;got+=value.length;const p=Math.floor(got/FULL_SIZE*100);if(p!==full.pct){full.pct=p;renderEngine()}}
    for(let i=0;i<20&&!await have();i++)await new Promise(r=>setTimeout(r,250)); // let it finish saving
    }
    full.st='start';renderEngine();
    const phone=matchMedia('(pointer:coarse)').matches,cores=Math.max(1,(navigator.hardwareConcurrency||2)-1);
    const tries=phone?PHONE.slice(store.get('sf-full-try',0)):[{threads:8,hash:128}];
    if(phone)ana.quit(); // make room; analysis pauses for the few seconds this takes
    let e=null,err=null;
    for(const t of tries){
      // if the tab dies here (low memory), the next visit starts with the smaller setup, then gives up
      store.set('sf-full-starting',phone?PHONE.indexOf(t)+1:9);
      threads=Math.min(cores,t.threads);
      e=new Engine(phone?`engine/phone.js?max=${t.max}#${encodeURIComponent(new URL(FULL_WASM,location.href).href)}`:FULL,{Threads:threads,Hash:t.hash});
      try{await Promise.race([e.boot,new Promise((_,r)=>setTimeout(()=>r(new Error('Timed out')),60000))]);err=null;break}
      catch(x){e.quit();e=null;err=x;await new Promise(r=>setTimeout(r,1500))} // Safari frees the memory a moment later
    }
    if(!e){
      if(phone){const q=ana.q;ana=new Engine(LITE);ana.q=q;ana.boot.then(()=>pump()).catch(()=>{})}
      throw err;
    }
    const old=ana;ana=e;rank=2;full.st='on';analysing=null;
    if(phone){e.q.push(...old.q.splice(0));e.next()}
    else{old.cancelAll();setTimeout(()=>old.quit(),1000)}
    pump();maybeEngine();
  }catch(e){fail(e.message==='download'||e instanceof TypeError?(navigator.onLine?'The full engine could not download.':'You’re offline, so the full engine can’t download.')
    :/memory|allocat/i.test(e.message)?'Not enough free memory for the full engine. Close other tabs and apps, then try again. Using Stockfish 19 lite.'
    :`The full engine could not start (${e.message}). Using Stockfish 19 lite.`)}
  finally{store.set('sf-full-starting',0);renderEngine()}
}
function renderEngine(){
  const el=$('eng');
  if(full.st==='dl')el.innerHTML=`<progress max="100" value="${full.pct}" aria-label="Download progress"></progress>Downloading full Stockfish 19, ${full.pct}%`;
  else if(full.st==='start')el.textContent='Starting full Stockfish 19…';
  else if(full.st==='on')el.textContent=`Stockfish 19, full strength, ${threads} thread${threads>1?'s':''}`;
  else el.innerHTML=`${esc(full.msg||(rank?'Stockfish 19 lite':'Loading Stockfish 19…'))}${rank?' <button id="fullBtn">'+(full.st==='err'?'Try again':'Get full engine (95 MB)')+'</button>':''}`;
}
$('eng').addEventListener('click',e=>{if(e.target.id==='fullBtn'){store.set('sf-full-try',0);loadFull()}});
// Safari can hold on to a running engine's memory after a reload, so stop the engines when leaving.
addEventListener('pagehide',()=>{for(const e of[opp,ana])if(e)e.quit()});
addEventListener('pageshow',e=>{if(e.persisted)location.reload()});

/* ---------- analysis queue ---------- */
let analysing=null;
const ANA_OPT={UCI_LimitStrength:false,'Skill Level':20};
function toEval(fen,r,extra){
  const f=fen.split(' ')[1]==='b'?-1:1;
  const lines=r.map(l=>({cp:l.cp!=null?l.cp*f:undefined,mate:l.mate!=null?l.mate*f:undefined,pv:l.pv}));
  return{lines,best:lines[0]&&lines[0].pv[0],depth:r[0]&&r[0].depth,eng:rank,deep:false,...extra};
}
function pump(){
  if(!rank||!ana.ready||S.mode==='drill')return;
  const need=k=>k>=0&&k<fens.length&&(!evAt(k)||evAt(k).eng<rank);
  if(analysing){if(analysing.deep&&analysing.key!==fenKey(fens[view]))ana.stop();return}
  let i=[view,view-1].find(need),deep=false;
  if(i==null&&S.mode==='play')i=[...fens.keys()].find(need); // fast play: rate skipped moves before looking deeper
  if(i==null&&!thinking&&evAt(view)&&!evAt(view).deep){i=view;deep=evAt(view).eng<=rank}
  if(i===view&&!deep&&!need(view))i=null; // analysed by the stronger engine already
  if(i==null)i=[...fens.keys()].find(need);
  if(i==null)return;
  const fen=fens[i],key=fenKey(fen),t=terminal(fen);
  if(t){evals.set(key,t);update();return pump()}
  const job=analysing={key,deep},was=rank;
  const lim=deep?{depth:26,movetime:rank===2?5000:2500,multipv:3}:{depth:rank===2?18:14,movetime:rank===2?900:700,multipv:3};
  ana.run(fen,{...lim,options:ANA_OPT,onInfo:deep?ls=>{
    const old=evals.get(key);
    if(analysing===job&&ls[0].depth>=(old.depth||0)&&ls.length>1&&new Set(ls.map(l=>l.pv[0])).size===ls.length){evals.set(key,toEval(fen,ls));if(fenKey(fens[view])===key){renderEval();drawArrows()}}
  }:null}).then(r=>{
    if(analysing===job)analysing=null;
    if(r&&r.lines.length&&was===rank&&!(r.stopped&&deep))evals.set(key,toEval(fen,r.lines,{deep}));
    if(r&&!r.lines.length&&!evals.has(key))evals.set(key,{lines:[{cp:0,pv:[]}],best:r.best,eng:rank,deep:true});
    keepEvals();collect();record();update();pump();
  });
}

/* ---------- analysis kept between visits, one entry per position ---------- */
const EVAL_CAP=1500;
const slim=e=>({l:e.lines.map(x=>({cp:x.cp,mate:x.mate,pv:x.pv.slice(0,10)})),b:e.best,d:e.depth,g:e.eng,p:e.deep?1:0});
const unslim=e=>({lines:e.l,best:e.b,depth:e.d,eng:e.g,deep:!!e.p});
try{localStorage.removeItem('sf-evals')}catch(e){} // earlier format could hold incomplete move sets
let kept=new Map(store.get('sf-evals-2',[])),keepT=0;
for(const[k,e]of kept)evals.set(k,unslim(e));
function flushEvals(){
  clearTimeout(keepT);keepT=0;if(S.mode==='drill')return;
  for(const f of fens){const k=fenKey(f),e=evals.get(k);if(e&&!e.done&&e.lines[0]){kept.delete(k);kept.set(k,slim(e))}} // newest last
  if(kept.size>EVAL_CAP)kept=new Map([...kept].slice(-EVAL_CAP));
  store.set('sf-evals-2',[...kept]);
  // positions saved before their analysis finished
  const got=p=>{const e=evals.get(fenKey(p.fen));return !p.e&&e&&!e.done&&e.lines[0]?slim(e):null};
  if(saved.some(got)&&putSaved(saved.map(p=>{const e=got(p);return e?{...p,e}:p})))renderSaved();
}
const keepEvals=()=>{keepT=keepT||setTimeout(flushEvals,1500)};
addEventListener('pagehide',flushEvals);

/* ---------- saved positions ---------- */
let saved=store.get('sf-saved',[]),removed=null;
const posId=()=>S.startFen+'|'+moves.slice(0,view).map(m=>m.san).join(' ');
const savedHere=()=>S.mode==='analyze'?saved.find(p=>p.id===posId()):null;
function putSaved(list){
  try{localStorage.setItem('sf-saved',JSON.stringify(list));saved=list;return true}
  catch(e){$('savedMsg').textContent='This browser is out of storage, so the change was not saved. Remove some saved positions and try again.';$('savedBox').hidden=false;$('savedMsg').hidden=false;return false}
}
function toggleSaved(){
  const p=savedHere();if(p)return removeSaved(p.id);
  const e=evAt(view),m=moves[view-1],f=view?fens[view-1].split(' '):null;
  removed=null;
  putSaved([{id:posId(),t:Date.now(),fen:fens[view],startFen:S.startFen,sans:moves.map(x=>x.san),ply:view,orient:S.orient,me:S.me||null,vs:S.vs||null,result:S.result||null,
    move:m?`${f[5]}${f[1]==='w'?'.':'…'} ${m.san}`:'Start position',note:'',main:branch,e:e&&!e.done?slim(e):null},...saved]);
  update();
}
function removeSaved(id){
  const at=saved.findIndex(p=>p.id===id);if(at<0)return;
  const p=saved[at];if(putSaved(saved.filter(x=>x!==p)))removed={p,at};
  update();
}
function openSaved(p){
  cancelEngine();S.me=p.me;S.vs=p.vs;S.result=p.result;S.orient=p.orient;ccOn=-1;
  branch=null;rebuild(p.startFen,p.sans);branch=p.main||null;view=Math.min(p.ply,n());
  if(p.e&&!evAt(view))evals.set(fenKey(p.fen),unslim(p.e));
  save();update();renderCC();pump();
  if(matchMedia('(max-width:860px)').matches)scrollTo({top:0,behavior:'smooth'});
}
function thumb(p){
  let x=0,y=0,o='';const flip=p.orient==='b';
  for(const ch of p.fen.split(' ')[0]){
    if(ch==='/'){y++;x=0}else if(/\d/.test(ch))x+=+ch;
    else{const l=ch.toLowerCase();o+=`<use href="#${S.set}-${ch===l?'b':'w'}${l.toUpperCase()}" x="${flip?7-x:x}" y="${flip?7-y:y}" width="1" height="1"/>`;x++}
  }
  return `<svg class="thumb" viewBox="0 0 8 8" aria-hidden="true"><rect width="8" height="8" fill="var(--lt)"/><path fill="var(--dk)" d="${[...Array(32).keys()].map(i=>{const r=i>>2;return`M${(i%4)*2+(r%2?0:1)} ${r}h1v1h-1z`}).join('')}"/>${o}</svg>`;
}
let savedSig='';
function renderSaved(){
  const here=savedHere(),rev=S.mode==='analyze',b=$('saveBtn');
  b.hidden=!rev;b.setAttribute('aria-pressed',!!here);b.lastElementChild.textContent=here?'Saved':'Save';
  b.title=here?'Remove this saved position':'Save this position';
  $('noteRow').hidden=!here;
  if(here&&($('note').dataset.id!==here.id||document.activeElement!==$('note'))){$('note').dataset.id=here.id;$('note').value=here.note}
  const sig=JSON.stringify([saved.map(p=>[p.id,p.note,!!p.e]),here&&here.id,S.set,removed&&removed.p.id]);if(sig===savedSig)return;savedSig=sig;
  $('savedBox').hidden=!saved.length&&!removed;
  $('savedN').textContent=saved.length||'';
  $('savedMsg').hidden=!removed;
  if(removed)$('savedMsg').innerHTML=`Removed ${esc(removed.p.move)}. <button data-undo>Put it back</button>`;
  $('savedList').innerHTML=saved.map((p,i)=>`<div class="sv${here===p?' on':''}"><button data-open="${i}">${thumb(p)}<span><strong>${esc(p.move)}${p.e&&p.e.l[0]?` <em>${fmt(p.e.l[0])}</em>`:''}</strong><small>${esc(p.vs?'vs '+p.vs:'Free board')}${p.main?', side line':''}, ${new Date(p.t).toLocaleDateString(undefined,{day:'numeric',month:'short'})}</small>${p.note?`<span class="nt">${esc(p.note)}</span>`:''}</span></button><button data-del="${i}" aria-label="Remove ${esc(p.move)}" title="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join('');
}

/* ---------- engine opponent ---------- */
const engineTurn=()=>S.mode==='play'&&!resultAt(n())&&gameAt(n()).turn()!==S.color;
function pickWeak(lines,temp){
  const sc=l=>l.mate!=null?(l.mate>0?1500:-1500):Math.max(-1500,Math.min(1500,l.cp)),top=sc(lines[0]);
  const w=lines.map(l=>Math.exp((sc(l)-top)/temp));let x=Math.random()*w.reduce((a,b)=>a+b,0);
  for(let i=0;i<w.length;i++)if((x-=w[i])<=0)return lines[i].pv[0];
  return lines[0].pv[0];
}
async function maybeEngine(){
  if(!rank||thinking||!opp.ready||!engineTurn())return;
  thinking=true;renderControls();
  const my=++gen,fen=fens[n()],L=LEVELS[S.level-1],t0=Date.now();
  let r;
  if(L.temp)r=await opp.run(fen,{depth:L.depth,movetime:500,multipv:40,options:{UCI_LimitStrength:false}});
  else if(L.elo)r=await opp.run(fen,{depth:30,movetime:L.time,options:{UCI_LimitStrength:true,UCI_Elo:L.elo}});
  else if(rank===2){if(analysing)ana.stop();r=await ana.run(fen,{depth:40,movetime:L.time,first:true,options:ANA_OPT})}
  else r=await opp.run(fen,{depth:40,movetime:L.time,options:{UCI_LimitStrength:false}});
  await new Promise(x=>setTimeout(x,Math.max(0,500-(Date.now()-t0))));
  if(my!==gen)return;
  thinking=false;
  if(!r||!r.best){renderControls();return}
  const back=view;const following=view===n();
  view=n();applyMove(mv(L.temp?pickWeak(r.lines,L.temp):r.best));
  if(!following){view=back;update();pump()}
}
function cancelEngine(){gen++;thinking=false;if(opp)opp.cancelAll()}

/* ---------- making moves ---------- */
function applyMove(m0){
  const g=gameAt(view),m=g.move(m0);if(!m)return false;
  if(view<n()){
    if(moves[view].san===m.san){go(view+1);return true}
    if(S.mode==='analyze'&&!branch)branch={startFen:S.startFen,sans:moves.map(x=>x.san),at:view};
    truncate(view);
  }
  moves.push(m);fens.push(g.fen());view=n();countBook();clearMarks();
  save();sound(m);update();pump();maybeEngine();return true;
}
function userMove(from,to){
  if(!canTouch())return;
  const g=gameAt(view),leg=g.moves({square:from,verbose:true}).filter(m=>m.to===to);
  if(!leg.length)return;
  if(leg.some(m=>m.promotion)){
    pendingPromo={from,to};
    $('promoBtns').innerHTML=['q','r','b','n'].map(p=>`<button data-p="${p}" aria-label="Promote to ${NAME[p]}">${piece(g.turn(),p)}</button>`).join('');
    $('promo').classList.add('on');return;
  }
  commit({from,to});
}
const commit=m=>drill?answer(m):applyMove(m);
$('promo').addEventListener('click',e=>{
  const b=e.target.closest('button'),p=pendingPromo;$('promo').classList.remove('on');pendingPromo=null;
  if(b&&p)commit({...p,promotion:b.dataset.p});
});
function undo(){
  cancelEngine();if(!n())return;
  let k=n()-1;if(S.mode==='play')while(k>0&&gameAt(k).turn()!==S.color)k--;
  truncate(k);view=n();if(branch&&n()<=branch.at&&S.mode==='analyze'){backToGame();return}
  clearMarks();save();update();pump();maybeEngine();
}
function retryFrom(i){cancelEngine();truncate(i);view=i;clearMarks();save();update();pump();maybeEngine()}
function backToGame(){const b=branch;branch=null;rebuild(b.startFen,b.sans);view=b.at;save();update();pump()}
function newGame(){
  cancelEngine();branch=null;
  S.color=S.pick==='r'?(Math.random()<.5?'w':'b'):S.pick;S.orient=S.color;S.me=null;S.result=null;
  rebuild(START,[]);save();update();pump();maybeEngine();
}
function go(v){
  if(drill)return;
  const fwd=v===view+1;view=Math.max(0,Math.min(n(),v));clearMarks();save();
  if(fwd&&moves[view-1])sound(moves[view-1]);
  update();pump();
}

/* ---------- sound ---------- */
let ac=null;
function sound(m){
  if(!S.sound)return;
  try{
    ac=ac||new AudioContext();if(ac.state==='suspended')ac.resume();
    const t=ac.currentTime,cap=!!m.captured,len=cap?.09:.06;
    const buf=ac.createBuffer(1,ac.sampleRate*len,ac.sampleRate),d=buf.getChannelData(0);
    for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.exp(-i/d.length*7);
    const s=ac.createBufferSource(),f=ac.createBiquadFilter(),g=ac.createGain();
    s.buffer=buf;f.type='lowpass';f.frequency.value=cap?2400:1300;g.gain.value=cap?.6:.45;s.connect(f).connect(g).connect(ac.destination);s.start(t);
    if(/[+#]/.test(m.san)){const o=ac.createOscillator(),q=ac.createGain();o.frequency.value=660;q.gain.setValueAtTime(.12,t+.05);q.gain.exponentialRampToValueAtTime(.001,t+.3);o.connect(q).connect(ac.destination);o.start(t+.05);o.stop(t+.3)}
  }catch(e){}
}

/* ---------- practice: your own mistakes, spaced out ---------- */
const GAPS=[0,1,3,7,21]; // days until a position comes back after 0,1,2… correct answers
const saveDrills=()=>store.set('sf-drills',drills);
const active=()=>drills.filter(d=>d.box<GAPS.length),due=()=>active().filter(d=>d.due<=Date.now());
function collect(){
  const me=myColor();if(!me||branch||S.mode==='drill')return;
  let added=false;
  moves.forEach((m,i)=>{
    if(m.color!==me)return;
    const c=classify(i);if(!c||!['mist','blun'].includes(c.cls)||c.pa<20||!c.a.best)return;
    const id=fenKey(fens[i]);if(drills.some(d=>d.id===id))return;
    drills.push({id,fen:fens[i],prev:i?uciOf(moves[i-1]):'',best:c.a.best,pv:c.a.lines[0].pv.slice(0,6),pa:c.pa,played:m.san,box:0,due:Date.now(),from:S.mode==='play'?`your game against ${LEVELS[S.level-1].n}`:S.vs?`your game against ${S.vs}`:'a reviewed game'});
    added=true;
  });
  if(added){if(drills.length>300)drills=drills.filter(d=>d.box<GAPS.length).slice(-300);saveDrills()}
}
function startDrills(){
  const pool=due().length?due():active();
  drill={left:pool.sort((a,b)=>a.due-b.due).slice(0,20),done:0,right:0,item:null,state:'idle'};nextDrill();
}
function nextDrill(){
  if(drill.item)drill.left.shift();
  drill.item=drill.left[0]||null;drill.state=drill.item?'ask':'end';drill.failed=false;
  if(drill.item)showDrill();else{rebuild(START,[]);update()}
}
function showDrill(){const d=drill.item;rebuild(d.fen,[]);S.orient=gameAt(0).turn();drill.state='ask';update()}
function grade(ok){
  const d=drill.item;
  if(!ok){drill.failed=true;d.box=0;d.due=Date.now()+6e5}
  else if(!drill.failed){d.box++;d.due=Date.now()+(GAPS[d.box]||0)*DAY;drill.right++}
  if(ok)drill.done++;
  saveDrills();
}
async function answer(m0){
  const d=drill.item,g=gameAt(0),m=g.move(m0);if(!m)return;
  moves.push(m);fens.push(g.fen());view=1;clearMarks();sound(m);
  if(uciOf(m)===d.best||g.in_checkmate()){drill.state='right';drill.note='That is the engine’s choice.';grade(true);update();return}
  drill.state='check';update();
  const t=terminal(fens[1]),fen=fens[1];
  const r=t||(rank?await ana.run(fen,{depth:18,movetime:900,first:true,options:ANA_OPT}):null);
  if(!drill||drill.item!==d||fens[1]!==fen)return;
  const e=t||(r&&r.lines.length&&toEval(fen,r.lines));
  if(!e){showDrill();return}
  const w=wp(e.lines[0]),mine=m.color==='w'?w:100-w,ok=d.pa-mine<4;
  drill.state=ok?'right':'wrong';
  drill.note=ok?`${m.san} also works. The engine’s first choice was ${sanOf(d.fen,d.best)}.`:'';
  if(!ok&&e.lines[0].pv[0])drill.note=`${m.san===d.played?`${m.san} is what you played in the game. `:''}The answer to ${m.san} is ${pvSan(fen,e.lines[0].pv,3)}.`;
  grade(ok);update();
}
function setMode(m){
  if(m===S.mode)return;
  cancelEngine();
  if(m==='drill'){
    stash={mode:S.mode,orient:S.orient,startFen:branch?branch.startFen:S.startFen,sans:branch?branch.sans:moves.map(x=>x.san)};stash.view=branch?branch.at:view;
    branch=null;S.mode='drill';if(analysing)ana.stop();drill={state:'idle',item:null};rebuild(START,[]);
  }else{
    if(stash){const s=stash;stash=null;drill=null;S.orient=s.orient;S.mode=s.mode;rebuild(s.startFen,s.sans);view=Math.min(s.view,n())}
    if(m==='play'){if(branch)backToGame();if(S.mode!=='play'){S.me=null;S.result=null}}
    else if(S.mode==='play'){S.me=S.color;S.vs='Stockfish '+LEVELS[S.level-1].n;S.result=null}
    S.mode=m;if(m==='play')view=n();
  }
  pendingPromo=null;$('promo').classList.remove('on');clearMarks();save();update();pump();maybeEngine();
}

/* ---------- you: look, name, history ---------- */
const THEMES={slate:['Slate','#dfe6ec','#7089a3'],forest:['Forest','#e9ebdc','#66896b'],walnut:['Walnut','#ecd8b8','#a57850'],graphite:['Graphite','#dcdcdf','#84848e'],plum:['Plum','#ebe2ea','#8d7096']};
function applyLook(){
  const d=document.documentElement;d.dataset.board=S.theme;d.dataset.theme=S.look;
  $('title').textContent=S.name?`${S.name}’s board`:'Chess trainer';document.title=S.name?`${S.name}’s board`:'Stockfish chess trainer';
  document.querySelector('meta[name=theme-color]').content=getComputedStyle(document.body).backgroundColor;
}
function record(){
  const me=myColor();if(!me||branch||n()<10||!moves.every((m,i)=>classify(i)))return;
  const end=resultAt(n())||(S.mode==='analyze'?S.result:null);if(!end)return;
  const id=me+moves.map(m=>m.san).join(' ');if(hist.some(h=>h.id===id))return;
  const a=moves.map((m,i)=>m.color===me?classify(i).acc:null).filter(x=>x!=null);
  const res=/^Draw/.test(end)?'D':/^You won/.test(end)||end.startsWith(me==='w'?'White wins':'Black wins')?'W':'L';
  hist.push({id,t:Date.now(),vs:S.mode==='play'?'Stockfish '+LEVELS[S.level-1].n:S.vs||'Opponent',lvl:S.mode==='play'?S.level:0,res,acc:Math.round(a.reduce((x,y)=>x+y,0)/a.length)});
  hist=hist.slice(-200);store.set('sf-hist',hist);
}
function renderYou(){
  const press=(id,v)=>[...$(id).children].forEach(b=>b.setAttribute('aria-pressed',b.dataset.v===v));
  press('themes',S.theme);press('setSeg',S.set);press('modeSeg',S.look);
  if(document.activeElement!==$('myName'))$('myName').value=S.name;
  const c=r=>hist.filter(h=>h.res===r).length,last=hist.slice(-10),avg=last.length?Math.round(last.reduce((a,h)=>a+h.acc,0)/last.length):0;
  $('stats').innerHTML=hist.length?`<div class="lab">Your games</div><div class="kpi"><div><strong>${c('W')}</strong>won</div><div><strong>${c('D')}</strong>drawn</div><div><strong>${c('L')}</strong>lost</div><div><strong>${avg}%</strong>accuracy, last ${last.length}</div></div>`+
    `<table class="hist"><tr><th>Opponent</th><th></th><th colspan="2">Accuracy</th></tr>${[...last].reverse().map(h=>`<tr><td>${esc(h.vs)}</td><td>${{W:'Won',D:'Drew',L:'Lost'}[h.res]}</td><td class="bar"><u style="width:${h.acc}%"></u></td><td>${h.acc}%</td></tr>`).join('')}</table>`
    :'<div class="note">Finish or review a game to start your record.</div>';
}
$('themes').innerHTML=Object.entries(THEMES).map(([k,[t,l,d]])=>`<button data-v="${k}"><span style="background:conic-gradient(${d} 25%,${l} 0 50%,${d} 0 75%,${l} 0)"></span>${t}</button>`).join('');
for(const[id,k]of[['themes','theme'],['setSeg','set'],['modeSeg','look']])$(id).addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;S[k]=b.dataset.v;save();applyLook();boardSig='';update()});
$('myName').addEventListener('input',e=>{S.name=e.target.value.trim();save();applyLook();renderWho()});
matchMedia('(prefers-color-scheme:dark)').addEventListener('change',applyLook);

/* ---------- board ---------- */
const sqName=(r,c)=>S.orient==='w'?FILES[c]+(8-r):FILES[7-c]+(r+1);
function sqXY(s){const f=FILES.indexOf(s[0]),r=+s[1];return S.orient==='w'?[f,8-r]:[7-f,r-1]}
let boardSig='',shown={fen:'',view:-1,orient:''};
function renderBoard(){
  const last=moves[view-1],lastSq=last?[last.from,last.to]:drill&&drill.item&&drill.item.prev?[drill.item.prev.slice(0,2),drill.item.prev.slice(2,4)]:[];
  const c=last&&S.mode!=='drill'?classify(view-1):null,bad=c&&CLS[c.cls][2]&&(BAD.includes(c.cls)||c.top)?c.cls:null;
  const sig=[fens[view],S.orient,sel,targets,lastSq,bad,drag&&drag.sq].join('|');
  drawArrows();
  if(sig===boardSig)return;boardSig=sig;
  const g=gameAt(view),chk=g.in_check();
  let h='';
  for(let r=0;r<8;r++)for(let k=0;k<8;k++){
    const s=sqName(r,k),p=g.get(s),cl=['sq',(r+k)%2?'d':'l'];
    if(lastSq.includes(s))cl.push('last');if(sel===s)cl.push('sel');
    if(chk&&p&&p.type==='k'&&p.color===g.turn())cl.push('chk');
    h+=`<div class="${cl.join(' ')}" data-s="${s}">${k===0?`<span class="co r">${s[1]}</span>`:''}${r===7?`<span class="co f">${s[0]}</span>`:''}`+
      (p?piece(p.color,p.type,'pc'+(drag&&drag.sq===s?' hide':'')):'')+(targets.includes(s)?p?'<span class="ring"></span>':'<span class="dot"></span>':'')+
      (bad&&last.to===s?`<span class="badge" style="background:${CLS[bad][1]}">${CLS[bad][2]}</span>`:'')+'</div>';
  }
  const el=$('board');el.innerHTML=h;if(drag)el.appendChild(drag.el);
  // slide the piece when stepping one move forward or back
  if(shown.orient===S.orient&&shown.fen!==fens[view]&&!noSlide&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
    if(last&&shown.fen===fens[view-1])slide(last.from,last.to);
    else if(moves[view]&&shown.fen===fens[view+1])slide(moves[view].to,moves[view].from);
  }
  noSlide=false;shown={fen:fens[view],orient:S.orient};
}
let noSlide=false;
function slide(from,to){
  const el=$('board').querySelector(`[data-s=${to}] .pc`);if(!el)return;
  const a=sqXY(from),b=sqXY(to),k=100/.92;el.parentNode.style.zIndex=8;
  el.animate([{transform:`translate(${(a[0]-b[0])*k}%,${(a[1]-b[1])*k}%)`},{transform:'none'}],{duration:180,easing:'ease-out'}).onfinish=()=>{el.parentNode.style.zIndex=''};
}
const top3=e=>e?e.lines.filter((l,i,all)=>l.pv[0]&&all.findIndex(x=>x.pv[0]===l.pv[0])===i).slice(0,3):[];
let hint={fen:'',on:false}; // the Hint button, for one position; otherwise the "Always show hints" setting decides
const canHint=()=>!drill&&!resultAt(view)&&!(S.mode==='play'&&(thinking||view<n()||gameAt(view).turn()!==S.color));
const hintOn=()=>canHint()&&(hint.fen===fens[view]?hint.on:!!S.autoHint);
// Arrows run strongest to weakest: colour, number and thickness all say the same thing.
function drawArrows(){
  const hints=hintOn()?top3(evAt(view)):[];
  const list=(arrow?[].concat(arrow):hints.map(l=>({uci:l.pv[0]}))).map((r,k)=>({k,...r}));
  $('arrows').innerHTML=list.map(r=>{
    const[a,b]=[sqXY(r.uci.slice(0,2)),sqXY(r.uci.slice(2,4))].map(p=>[p[0]*100+50,p[1]*100+50]);
    const L=Math.hypot(b[0]-a[0],b[1]-a[1]),deg=Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI,w=9-r.k*1.5,q=Math.max(.38,(L-64)/L);
    return `<path transform="translate(${a}) rotate(${deg})" style="fill:var(--r${r.k+1})" stroke="#fff" stroke-opacity=".75" stroke-width="2.5" stroke-linejoin="round" opacity=".92" d="M18 ${-w}H${L-42}V${-w*3-1}L${L-4} 0L${L-42} ${w*3+1}V${w}H18z"/>`+
      (list.length>1?`<g transform="translate(${a[0]+(b[0]-a[0])*q} ${a[1]+(b[1]-a[1])*q})"><circle r="17" style="fill:var(--r${r.k+1})" stroke="#fff" stroke-width="3"/><text y="7.5" text-anchor="middle" fill="#fff" font-size="21" font-weight="800">${r.k+1}</text></g>`:'');
  }).reverse().join('');
  const row=$('hintRow');row.hidden=!hintOn()||!!arrow;
  row.innerHTML=hints.length?hints.map((l,k)=>`<span><i class="r${k+1}">${k+1}</i><strong>${esc(sanOf(fens[view],l.pv[0]))}</strong> ${fmt(l)}</span>`).join(''):'<span>Finding the best moves…</span>';
  $('hintBtn').setAttribute('aria-pressed',hintOn());
}
const boardEl=$('board');
function sqAt(e){const r=boardEl.getBoundingClientRect(),c=Math.floor((e.clientX-r.left)/r.width*8),w=Math.floor((e.clientY-r.top)/r.height*8);return c<0||c>7||w<0||w>7?null:sqName(w,c)}
function canTouch(){
  if(drill)return drill.state==='ask';
  if(resultAt(view))return false;
  return S.mode==='analyze'||(view===n()&&gameAt(view).turn()===S.color&&!thinking);
}
boardEl.addEventListener('pointerdown',e=>{
  if(e.button)return;
  const s=sqAt(e);if(!s||pendingPromo)return;
  if(sel&&targets.includes(s)){const f=sel;sel=null;targets=[];userMove(f,s);renderBoard();return}
  const g=gameAt(view),p=g.get(s),again=sel===s;
  if(p&&p.color===g.turn()&&canTouch()){
    sel=s;targets=g.moves({square:s,verbose:true}).map(m=>m.to);
    const t=document.createElement('div');t.innerHTML=piece(p.color,p.type,'ghost');
    drag={sq:s,el:t.firstChild,again};moveGhost(e);boardEl.setPointerCapture(e.pointerId);
  }else{sel=null;targets=[]}
  renderBoard();
});
function moveGhost(e){const r=boardEl.getBoundingClientRect();drag.el.style.left=(e.clientX-r.left)+'px';drag.el.style.top=(e.clientY-r.top)+'px'}
boardEl.addEventListener('pointermove',e=>{if(drag)moveGhost(e)});
boardEl.addEventListener('pointerup',e=>{
  if(!drag)return;const from=drag.sq,to=sqAt(e),again=drag.again;drag=null;
  if(to&&to!==from&&targets.includes(to)){sel=null;targets=[];noSlide=true;userMove(from,to);noSlide=false}
  else if(to===from&&again){sel=null;targets=[]}
  renderBoard();
});
boardEl.addEventListener('pointercancel',()=>{drag=null;renderBoard()});

/* ---------- panels ---------- */
function renderWho(){
  const cnt={w:{},b:{}};
  for(const ch of fens[view].split(' ')[0])if(/[a-z]/i.test(ch)){const t=ch.toLowerCase(),c=ch===t?'b':'w';cnt[c][t]=(cnt[c][t]||0)+1}
  const total=c=>Object.entries(cnt[c]).reduce((a,[t,k])=>a+VAL[t]*k,0);
  const me=S.name||'You',name=c=>S.mode==='play'?(c===S.color?me:`Stockfish (${LEVELS[S.level-1].n})`):S.me&&S.mode==='analyze'?(c===S.me?me:S.vs||'Opponent'):c==='w'?'White':'Black';
  const row=c=>{
    const o=c==='w'?'b':'w',adv=total(c)-total(o);
    const caps=['p','n','b','r','q'].map(t=>piece(o,t,'').repeat(Math.max(0,(cnt[c][t]||0)-(cnt[o][t]||0)))).join('');
    return `<i class="chip ${c}"></i><span>${esc(name(c))}</span><span class="cap">${caps}${adv>0?`<b>+${adv}</b>`:''}</span>`;
  };
  $('whoBot').innerHTML=row(S.orient);$('whoTop').innerHTML=row(S.orient==='w'?'b':'w');
}
function renderEval(){
  const e=evAt(view),l=e&&e.lines[0],hide=!S.showEval||S.mode==='drill';
  $('evbar').classList.toggle('off',hide);
  const w=l?wp(l):50,flipped=S.orient==='b',t=$('evtxt');
  $('evfill').style.height=w+'%';$('evbar').style.flexDirection=flipped?'column':'column-reverse';
  t.textContent=l?fmt(l).replace(/[+−]/,''):'';
  const atBottom=(w>=50)!==flipped;t.style.top=atBottom?'auto':'3px';t.style.bottom=atBottom?'3px':'auto';t.style.color=w>=50?'#2a2f35':'#f6f5f1';
  const show=e&&!e.done&&(S.mode==='analyze'||(S.mode==='play'&&S.lines));
  $('lines').innerHTML=show?'<div class="lab">Best moves from here</div>'+e.lines.map((x,k)=>x.pv.length?`<button data-u="${x.pv[0]}" title="Depth ${e.depth}. ${S.mode==='analyze'?'Opens the position after this move.':'Shows this move.'}"><b>${fmt(x)}</b><span>${esc(pvSan(fens[view],x.pv,10))}</span></button>`:'').join('')+`<div class="status" style="color:var(--mute);font-size:13px">Depth ${e.depth||'…'}</div>`:'';
}
function renderMoves(){
  const off=fens[0].split(' ')[1]==='b'?1:0,no=+fens[0].split(' ')[5]||1,cells=off?[null]:[];
  moves.forEach((m,i)=>cells.push(i));
  const marks=new Set();
  if(S.mode==='analyze'){let id=S.startFen+'|';const ids=new Set(saved.map(p=>p.id));moves.forEach((m,i)=>{id+=(i?' ':'')+m.san;if(ids.has(id))marks.add(i)})}
  let h='';
  for(let k=0;k<cells.length;k+=2){
    h+=`<span>${no+k/2}.</span>`;
    for(const i of[cells[k],cells[k+1]]){
      if(i==null){h+='<span></span>';continue}
      const c=classify(i);
      h+=`<button data-i="${i+1}" class="${view===i+1?'cur':''}">${c?`<i style="background:${CLS[c.cls][1]}" title="${CLS[c.cls][0]}"></i>`:'<i></i>'}${moves[i].san}${c&&BAD.includes(c.cls)?CLS[c.cls][2]:''}${marks.has(i)?'<svg class="flag" viewBox="0 0 24 24" aria-label="Saved"><path d="M6 3h12v18l-6-5-6 5z"/></svg>':''}</button>`;
    }
  }
  const el=$('moves');el.innerHTML=h||'<span style="grid-column:1/-1">No moves yet.</span>';
  const cur=el.querySelector('.cur');
  if(cur){if(cur.offsetTop<el.scrollTop)el.scrollTop=cur.offsetTop;else if(cur.offsetTop+cur.offsetHeight>el.scrollTop+el.clientHeight)el.scrollTop=cur.offsetTop+cur.offsetHeight-el.clientHeight}
  let o='';for(let i=view;i>0&&!o;i--)o=book[fenKey(fens[i])]||'';
  $('opening').textContent=o;
}
function renderGraph(){
  const show=n()>=4&&(S.mode==='analyze'||S.showEval);$('graph').hidden=!show;if(!show)return;
  const N=n(),pts=[];let y=50;
  for(let i=0;i<=N;i++){const e=evAt(i);if(e&&e.lines[0])y=100-wp(e.lines[0]);pts.push([i/N*100,y])}
  $('gArea').setAttribute('d',`M0 100L${pts.map(p=>p.map(v=>v.toFixed(2)).join(' ')).join('L')}L100 100z`);
  $('gDots').innerHTML=moves.map((m,i)=>{const c=classify(i);return c&&['mist','blun'].includes(c.cls)?`<i style="left:${pts[i+1][0]}%;top:${Math.max(6,Math.min(94,pts[i+1][1]))}%;background:${CLS[c.cls][1]}"></i>`:''}).join('');
  $('gCur').style.left=view/N*100+'%';
}
const plyAt=e=>{const r=$('graph').getBoundingClientRect();return Math.max(0,Math.min(n(),Math.round((e.clientX-r.left)/r.width*n())))};
$('graph').addEventListener('click',e=>go(plyAt(e)));
$('graph').addEventListener('pointermove',e=>{
  const i=plyAt(e),t=$('gTip'),ev=evAt(i),c=i?classify(i-1):null,no=i?gameAt(i-1).fen().split(' ')[5]+(moves[i-1].color==='w'?'. ':'… ')+moves[i-1].san:'Start';
  t.hidden=false;t.textContent=no+(ev?`  ${fmt(ev.lines[0])}`:'')+(c&&BAD.includes(c.cls)?`  ${CLS[c.cls][0]}`:'');
  t.style.left=Math.max(20,Math.min(80,i/n()*100))+'%';
});
$('graph').addEventListener('pointerleave',()=>{$('gTip').hidden=true});

let coachSig='';
function setCoach(tag,col,msg,btns=''){
  const mark=(Object.values(CLS).find(c=>c[0]===tag)||[])[2]||'';
  const sig=[tag,col,msg,btns].join('|');if(sig===coachSig)return;coachSig=sig;
  $('ctag').textContent=tag;$('cmark').style.background=col||'';$('cmark').textContent=mark;$('cmsg').textContent=msg;$('cbtns').innerHTML=btns;
}
const btn=(a,t,i=0,pri)=>`<button data-a="${a}" data-i="${i}"${pri?' class="pri"':''}>${esc(t)}</button>`;
function renderCoach(){
  if(drill)return renderDrillCoach();
  const back=branch?btn('main','Back to the game',0,true):'';
  const end=view===n()&&!branch?(resultAt(view)||(S.mode==='analyze'?S.result:null)):null;
  if(end){
    const me=myColor(),won=/^You won/.test(end)||(me&&end.startsWith(me==='w'?'White wins':'Black wins')),lost=/^You lost/.test(end)||(me&&/wins/.test(end)&&!won);
    setCoach(/^Draw/.test(end)?'Draw':won?'You won':lost?'You lost':'Game over',won?'var(--best)':'',end+'.',S.mode==='play'?btn('review','Review this game',0,true)+btn('new','Play again'):me?btn('mist','Go to my first mistake',0,true):'');
    return;
  }
  let i=view-1;if(S.mode==='play')while(i>=0&&moves[i].color!==S.color)i--;
  if(i<0){
    if(S.mode==='play')setCoach(engineTurn()?'Stockfish to move':'Your move','',n()?'Play on from here.':'Make a move. The coach rates each one and shows what would have been better.');
    else setCoach('Review','',n()?'Step through the game with the arrows, or click the graph.':'Load a game, paste a PGN, or just move the pieces for both sides.',S.me?btn('mist','Go to my first mistake',0,true):'');
    return;
  }
  const c=classify(i),m=moves[i];
  const next=S.mode==='analyze'&&S.me&&!branch?btn('mist','Next mistake',view):'';
  if(!c){setCoach('Checking…','',`Looking at ${m.san}.`,back+next);return}
  const[name,col]=CLS[c.cls],best=c.a.best&&!c.top?sanOf(fens[i],c.a.best):'';
  let t=m.san+' is ';
  if(c.cls==='book')t+=`a known opening move${book[fenKey(fens[i+1])]?` (${book[fenKey(fens[i+1])].slice(4)})`:''}.`;
  else if(c.top)t+='exactly what Stockfish would play.';
  else if(rankOf(i,c)>0&&!BAD.includes(c.cls))t+=`Stockfish’s ${['','second','third'][rankOf(i,c)]} choice. ${best} came first.`;
  else if(c.cls==='best')t+=`as good as Stockfish’s first choice, ${best}.`;
  else if(c.cls==='good')t+=`a solid move. ${best} was slightly more precise.`;
  else t=explain(i,c);
  let b=back;
  if(best&&c.cls!=='book'&&c.cls!=='best')b+=btn('better','Show top 3 on the board',i);
  if(S.mode==='play'&&BAD.includes(c.cls)&&view===n()&&!thinking)b+=btn('retry','Try again',i);
  setCoach(name,col,t,b+next);
}
const rankOf=(i,c)=>c.a.lines.findIndex(l=>l.pv[0]===uciOf(moves[i]));
let topAt=-1;
function renderTop(){
  let i=view-1;if(S.mode==='play')while(i>=0&&moves[i].color!==S.color)i--;
  const a=!drill&&i>=0?evAt(i):null,ls=top3(a);
  topAt=i;$('top').hidden=!ls.length;if(!ls.length)return;
  const f=fens[i].split(' ');
  $('top').innerHTML=`<div class="lab">Stockfish’s top 3 for move ${f[5]}${f[1]==='w'?'':', Black'}</div>`+ls.map((l,k)=>{
    const you=l.pv[0]===uciOf(moves[i]);
    return `<button data-u="${l.pv[0]}" class="${you?'on':''}" title="${S.mode==='analyze'?'Open this position':'Show on the board'}"><i class="r${k+1}">${k+1}</i><strong>${esc(sanOf(fens[i],l.pv[0]))}</strong><b>${fmt(l)}</b><span>${you?'Played':esc(playPv(fens[i],l.pv,6).slice(1).map(m=>m.san).join(' '))}</span></button>`}).join('');
}
function openTop(u){
  const i=topAt;
  if(S.mode==='play'){view=i;clearMarks();arrow={uci:u,k:top3(evAt(i)).findIndex(l=>l.pv[0]===u)};update();pump();return}
  if(u===uciOf(moves[i])){go(i+1);return}
  const had=branch;view=i;applyMove(mv(u));
  if(branch&&!had){branch.at=i+1;save()} // "Back to the game" returns to the move being compared
}
function renderDrillCoach(){
  const d=drill.item;
  if(drill.state==='idle')return setCoach('Practice','',active().length?'Find the move you missed. Positions you solve come back later at longer gaps, and ones you miss come back sooner.':'Nothing to practise yet. Play or review a game, and your mistakes and blunders will be saved here.',active().length?btn('dstart',due().length?`Start (${due().length} due)`:'Practise anyway',0,true):'');
  if(drill.state==='end')return setCoach('Session done','var(--best)',`You solved ${drill.right} on the first try.`,due().length?btn('dstart',`Continue (${due().length} due)`,0,true):'');
  const next=btn('dnext',drill.left.length>1?'Next position':'Finish',0,true);
  if(drill.state==='ask')setCoach(gameAt(0).turn()==='w'?'White to move':'Black to move','',`From ${d.from}. You played ${d.played} here. Find something better.`,btn('dshow','Show the answer'));
  if(drill.state==='check')setCoach('Checking…','','Stockfish is checking your move.');
  if(drill.state==='right')setCoach('Correct','var(--best)',drill.note,next);
  if(drill.state==='wrong')setCoach('Not quite','var(--mist)',drill.note,btn('dagain','Try again',0,true)+btn('dshow','Show the answer'));
  if(drill.state==='shown')setCoach('Answer','',`${pvSan(d.fen,d.pv,5)}. This one will come back soon.`,next);
}
function renderSummary(){
  const ok=n()>=4&&S.mode!=='drill'&&!branch;$('sumCard').hidden=!ok;if(!ok)return;
  const st={w:{acc:[],c:{}},b:{acc:[],c:{}}};let done=true;
  moves.forEach((m,i)=>{const c=classify(i);if(!c){done=false;return}st[m.color].acc.push(c.acc);st[m.color].c[c.cls]=(st[m.color].c[c.cls]||0)+1});
  const me=myColor(),sides=me==='b'?['b','w']:['w','b'],nm=s=>me?(s===me?'You':S.mode==='play'?'Stockfish':'Opponent'):s==='w'?'White':'Black';
  const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length)+'%':'–';
  $('sumTitle').textContent=done?'Accuracy':'Accuracy (still analysing)';
  $('sum').innerHTML=sides.map(s=>`<div><strong>${avg(st[s].acc)}</strong>${nm(s)}</div>`).join('');
  $('counts').innerHTML=`<tr><th>Moves</th>${sides.map(s=>`<th>${nm(s)}</th>`).join('')}</tr>`+Object.entries(CLS).map(([k,[t,col]])=>`<tr><td><i style="background:${col}"></i>${t}</td>${sides.map(s=>`<td>${st[s].c[k]||0}</td>`).join('')}</tr>`).join('');
}
/* ---------- running accuracy, both sides (Review) ---------- */
let accRun=[]; // index = half-moves played: {w,b} averages so far, move = accuracy of that move
const moveNo=i=>{const f=fens[i].split(' ');return f[5]+(f[1]==='w'?'. ':'… ')+moves[i].san};
const pct=v=>v==null?'–':Math.round(v)+'%';
function runAccuracy(){
  const N=n(),sum={w:0,b:0},k={w:0,b:0};accRun=[{w:null,b:null}];
  for(let i=0;i<N;i++){ // stops at the first move that has no rating yet, so an average never skips one
    const q=classify(i);if(!q)break;
    const s=moves[i].color;sum[s]+=q.acc;k[s]++;
    accRun.push({w:k.w?sum.w/k.w:null,b:k.b?sum.b/k.b:null,move:q.acc,cls:q.cls});
  }
}
// Always under the board in Play and Review. While a move is being checked the last known average stays, dimmed.
function renderLive(){
  const el=$('live');el.hidden=S.mode==='drill';if(el.hidden)return;
  const wait=view>=accRun.length,at=accRun[Math.min(view,accRun.length-1)];
  el.innerHTML=['w','b'].map(s=>{
    let i=view-1;while(i>=0&&moves[i].color!==s)i--;
    const c=i>=0?classify(i):null;
    return `<div><i class="chip ${s}"></i><strong${wait?' class="wait"':''}>${pct(at[s])}</strong><span>${s==='w'?'White':'Black'} overall<br>${i<0?'No move yet':`${esc(moves[i].san)}: ${c?`<b>${pct(c.acc)}</b>`:'checking…'}`}</span></div>`;
  }).join('');
}
function renderAccuracy(){
  const ok=S.mode!=='drill'&&n()>=1;$('accCard').hidden=!ok;if(!ok)return;
  const N=n();
  const done=accRun.length-1,at=accRun[view],who=s=>(s==='w'?'White':'Black')+(S.me===s?` (${S.name||'You'})`:'');
  $('accTitle').textContent=(view?`Overall accuracy after ${moveNo(view-1)}`:'Overall accuracy')+(branch?', side line':'')+(done<N?' (still analysing)':'');
  $('accNow').innerHTML=['w','b'].map(s=>`<div><i class="chip ${s}"></i><strong>${pct(at&&at[s])}</strong><span>${esc(who(s))}</span></div>`).join('');
  const vals=accRun.flatMap(p=>[p.w,p.b]).filter(v=>v!=null),lo=vals.length?Math.min(80,Math.max(0,Math.floor((Math.min(...vals)-2)/20)*20)):0;
  const X=i=>i/N*100,Y=v=>4+(100-v)/(100-lo)*92; // small margin so lines at 100% stay visible
  const ticks=[];for(let v=lo;v<=100;v+=lo===80?5:lo===60?10:20)ticks.push(v);
  $('accY').innerHTML=ticks.map(v=>`<span style="top:${Y(v)}%">${v}%</span>`).join('');
  $('accGrid').innerHTML=ticks.map(v=>`<line x1="0" x2="100" y1="${Y(v)}" y2="${Y(v)}"/>`).join('');
  for(const s of['w','b']){
    const p=accRun.map((q,i)=>q[s]!=null?[X(i),Y(q[s])]:null).filter(Boolean);
    $(s==='w'?'accW':'accB').setAttribute('d',p.length?'M'+p.map(q=>q.map(v=>v.toFixed(2)).join(' ')).join('L'):'');
  }
  const near=at&&at.w!=null&&at.b!=null&&Math.abs(Y(at.w)-Y(at.b))<7; // side by side when they would cover each other
  $('accDots').innerHTML=at?['b','w'].map(s=>at[s]==null?'':`<i class="${s}" style="left:${X(view)}%;top:${Y(at[s])}%${near?`;transform:translateX(${s==='w'?-8:8}px)`:''}"></i>`).join(''):'';
  $('accCur').style.left=X(view)+'%';$('accLater').style.left=X(view)+'%';
  const first=+fens[0].split(' ')[5],last=+fens[N-1].split(' ')[5],step=[1,2,5,10,20,50].find(q=>(last-first+1)/q<=10)||100;
  let x='';for(let i=0;i<N;i++){const f=fens[i].split(' ');if(f[1]==='w'&&(+f[5]===1||+f[5]%step===0))x+=`<span style="left:${X(i+1)}%">${f[5]}</span>`}
  $('accX').innerHTML=x+'<em>Move</em>';
  const rows=[];
  for(let i=0;i<N;i++){const f=fens[i].split(' ');let q=rows[rows.length-1];if(!q||q.no!==f[5])rows.push(q={no:f[5]});q[moves[i].color]=i}
  const cell=i=>i==null?'<td></td><td></td><td></td>':`<td><button data-i="${i+1}" class="${view===i+1?'cur':''}">${moves[i].san}</button></td><td>${pct(accRun[i+1]&&accRun[i+1].move)}</td><td>${pct(accRun[i+1]&&accRun[i+1][moves[i].color])}</td>`;
  $('accTable').innerHTML=`<tr><th></th><th>White</th><th>Move</th><th>Overall</th><th>Black</th><th>Move</th><th>Overall</th></tr>`+rows.map(q=>`<tr><td>${q.no}.</td>${cell(q.w)}${cell(q.b)}</tr>`).join('');
}
const accPly=e=>{const r=$('accPlot').getBoundingClientRect();return Math.max(0,Math.min(n(),Math.round((e.clientX-r.left)/r.width*n())))};
$('accPlot').addEventListener('click',e=>go(accPly(e)));
$('accPlot').addEventListener('pointermove',e=>{
  const i=accPly(e),p=accRun[i],t=$('accTip');t.hidden=!i||!p;if(t.hidden)return;
  t.textContent=`${moveNo(i-1)} ${pct(p.move)}. Overall: White ${pct(p.w)}, Black ${pct(p.b)}`;
  const half=t.offsetWidth/2,w=$('accPlot').clientWidth;t.style.left=Math.max(half,Math.min(w-half,i/n()*w))+'px';
});
$('accPlot').addEventListener('pointerleave',()=>{$('accTip').hidden=true});

function renderControls(){
  const press=(id,f)=>[...$(id).children].forEach((b,i)=>b.setAttribute('aria-pressed',f(b,i)));
  press('tabs',b=>b.dataset.m===(youTab?'you':S.mode));press('lvlSeg',(b,i)=>i+1===S.level);press('colSeg',b=>b.dataset.c===S.pick);
  $('pPlay').hidden=youTab||S.mode!=='play';$('pReview').hidden=youTab||S.mode!=='analyze';$('pDrill').hidden=youTab||S.mode!=='drill';$('pYou').hidden=!youTab;
  if(youTab)renderYou();
  $('gameCard').hidden=S.mode==='drill';
  const L=LEVELS[S.level-1];$('lvlNote').textContent=L.elo?`${L.n}: Stockfish limited to about ${L.elo} Elo.`:`${L.n}: ${L.d}`;
  const run=hist.filter(h=>h.lvl).slice(-2);
  if(run.length===2&&run.every(h=>h.lvl===S.level&&h.res==='W')&&S.level<8)$('lvlNote').textContent+=` You won your last two games here, so try level ${S.level+1}.`;
  const k=due().length;$('dueN').textContent=k||'';
  if(S.mode==='drill'){const a=active().length,l=drills.length-a;$('pDrill').innerHTML=`<div class="note" style="margin:0">${a} position${a===1?'':'s'} in rotation, ${k} due now, ${l} learned.</div>`}
  $('nPrev').disabled=$('nFirst').disabled=!!drill||view===0;$('nNext').disabled=$('nLast').disabled=!!drill||view===n();
  $('backBtn').disabled=!!drill||!n()||(S.mode==='analyze'&&!branch&&!!S.me);
  $('backBtn').hidden=S.mode==='analyze'&&!branch&&!!S.me;
  $('hintBtn').disabled=drill?drill.state!=='ask':!canHint();
  for(const c of $('toggles').querySelectorAll('input'))c.checked=!!S[c.dataset.k];
}
function update(){runAccuracy();renderBoard();renderWho();renderEval();renderMoves();renderGraph();renderCoach();renderTop();renderSummary();renderAccuracy();renderLive();renderControls();renderSaved()}

/* ---------- events ---------- */
$('lvlSeg').innerHTML=LEVELS.map((l,i)=>`<button title="${l.n}" aria-label="Level ${i+1}, ${l.n}">${i+1}</button>`).join('');
const onBtn=(id,f)=>$(id).addEventListener('click',e=>{const b=e.target.closest('button');if(b&&!b.disabled)f(b)});
onBtn('lvlSeg',b=>{S.level=[...b.parentNode.children].indexOf(b)+1;save();update()});
onBtn('colSeg',b=>{S.pick=b.dataset.c;save();renderControls()});
onBtn('tabs',b=>{const m=b.dataset.m;youTab=m==='you';if(!youTab&&m!==S.mode)setMode(m);else renderControls()});
onBtn('moves',b=>go(+b.dataset.i));onBtn('accTable',b=>go(+b.dataset.i));
onBtn('lines',b=>{if(S.mode==='analyze')applyMove(mv(b.dataset.u));else{arrow={uci:b.dataset.u,k:top3(evAt(view)).findIndex(l=>l.pv[0]===b.dataset.u)};drawArrows()}});
onBtn('top',b=>openTop(b.dataset.u));
$('toggles').addEventListener('change',e=>{S[e.target.dataset.k]=e.target.checked;save();update()});
$('saveBtn').onclick=toggleSaved;
$('note').addEventListener('input',e=>{const id=e.target.dataset.id;putSaved(saved.map(p=>p.id===id?{...p,note:e.target.value}:p));renderSaved()});
$('note').addEventListener('keydown',e=>{if(e.key==='Enter')e.target.blur()});
$('savedBox').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.open)openSaved(saved[+b.dataset.open]);
  if(b.dataset.del)removeSaved(saved[+b.dataset.del].id);
  if('undo' in b.dataset){const l=[...saved];l.splice(removed.at,0,removed.p);if(putSaved(l))removed=null;update()}
});
$('newBtn').onclick=newGame;$('backBtn').onclick=undo;
$('flipBtn').onclick=()=>{S.orient=S.orient==='w'?'b':'w';save();update()};
$('hintBtn').onclick=()=>{
  const best=drill&&drill.item.best;
  if(drill){sel=best.slice(0,2);targets=[];drill.failed=true;renderBoard();return} // practice hint: only which piece
  hint={fen:fens[view],on:arrow?true:!hintOn()};arrow=null;drawArrows();
};
$('nFirst').onclick=()=>go(0);$('nPrev').onclick=()=>go(view-1);$('nNext').onclick=()=>go(view+1);$('nLast').onclick=()=>go(n());
document.addEventListener('keydown',e=>{
  if(e.target.closest('textarea,input:not([type=checkbox])')||e.ctrlKey||e.metaKey||e.altKey)return;
  const f={ArrowLeft:'nPrev',ArrowRight:'nNext',f:'flipBtn',h:'hintBtn',s:'saveBtn'}[e.key];
  if(f&&!$(f).hidden){e.preventDefault();$(f).click()}
});
onBtn('cbtns',b=>{
  const i=+b.dataset.i,a=b.dataset.a;
  if(a==='new')newGame();
  if(a==='review'){setMode('analyze');go(0)}
  if(a==='main')backToGame();
  if(a==='retry')retryFrom(i);
  if(a==='better'){const c=classify(i);if(!c)return;view=i;clearMarks();arrow=top3(c.a).map(l=>({uci:l.pv[0]}));update();pump()}
  if(a==='mist'){
    const k=moves.findIndex((m,j)=>j>=i&&m.color===S.me&&BAD.includes((classify(j)||{}).cls));
    if(k<0){const all=moves.every((m,j)=>classify(j));setCoach(all?'No more mistakes':'Still analysing',all?'var(--best)':'',all?'None after this point.':'No mistakes found so far. Try again in a moment.',btn('mist','Look again from the start'));return}
    go(k+1);
  }
  if(a==='dstart')startDrills();
  if(a==='dnext')nextDrill();
  if(a==='dagain')showDrill();
  if(a==='dshow'){const d=drill.item;grade(false);showDrill();drill.state='shown';arrow={uci:d.best};update()}
});

/* ---------- import / export ---------- */
function pgnText(){
  const c=new Chess(fens[0]);moves.forEach(m=>c.move(m.san));
  const sf='Stockfish 19 ('+LEVELS[S.level-1].n+')',me=S.name||'Me',nm=x=>S.mode==='play'?(x===S.color?me:sf):S.me?(x===S.me?me:S.vs||'Opponent'):'?';
  if(fens[0]!==START)c.header('SetUp','1','FEN',fens[0]);
  c.header('Event','Chess trainer','White',nm('w'),'Black',nm('b'));
  return c.pgn();
}
async function copy(t,label){
  try{await navigator.clipboard.writeText(t);$('ioMsg').textContent=label+' copied.'}
  catch(e){$('io').value=t;$('io').select();$('ioMsg').textContent='Copying is blocked here. The text is selected in the box above.'}
}
$('copyPgn').onclick=()=>copy(pgnText(),'PGN');$('copyFen').onclick=()=>copy(fens[view],'FEN');
function loadText(t){
  const g=new Chess();
  if(g.validate_fen(t).valid)rebuild(t,[]);
  else if(g.load_pgn(t,{sloppy:true})&&g.history().length)rebuild(g.header().FEN||START,g.history());
  else return false;
  branch=null;return true;
}
$('loadBtn').onclick=()=>{
  const t=$('io').value.trim();if(!t)return;
  cancelEngine();
  if(!loadText(t)){$('ioMsg').textContent='That is not a PGN or FEN I can read.';return}
  S.me=null;S.vs=null;S.result=null;ccOn=-1;view=0;save();update();renderCC();pump();
  $('ioMsg').textContent=n()?`Loaded ${n()} half-moves.`:'Position loaded.';
};

/* ---------- chess.com games ---------- */
const DRAWS=['agreed','repetition','stalemate','insufficient','50move','timevsinsufficient'];
const HOW={checkmated:'by checkmate',resigned:'by resignation',timeout:'on time',abandoned:'by abandonment',agreed:'by agreement',repetition:'by repetition',stalemate:'by stalemate',insufficient:'(insufficient material)','50move':'by the 50-move rule',timevsinsufficient:'(timeout vs insufficient material)'};
let{games:ccGames=[],user:ccUser=''}=store.get('sf-cc',{}),ccOn=-1;
function ccInfo(g){
  const me=g.white.username.toLowerCase()===ccUser?'w':'b',mine=me==='w'?g.white:g.black,opp=me==='w'?g.black:g.white;
  const r=mine.result,out=r==='win'?'W':DRAWS.includes(r)?'D':'L',how=HOW[out==='W'?opp.result:r]||'';
  const[base,inc]=String(g.time_control).split('+');
  return{me,opp,out,result:`${out==='W'?'You won':out==='D'?'Draw':'You lost'} ${how}`.trim(),
    tc:base.includes('/')?'':(base>=60?Math.round(base/60):base+'s')+(inc?'+'+inc:''),d:new Date(g.end_time*1000).toLocaleDateString(undefined,{day:'numeric',month:'short'})};
}
function renderCC(){
  if(document.activeElement!==$('ccUser'))$('ccUser').value=ccUser||$('ccUser').value;
  const col={W:'var(--best)',D:'#667079',L:'var(--blun)'};
  $('ccList').innerHTML=ccGames.map((g,k)=>{const x=ccInfo(g);
    return `<button data-k="${k}" class="${k===ccOn?'on':''}"><b style="background:${col[x.out]}">${x.out==='W'?'Won':x.out==='D'?'Draw':'Lost'}</b><strong>${esc(x.opp.username)} (${esc(x.opp.rating)})</strong><small>${esc(g.time_class)} ${esc(x.tc)}, ${x.me==='w'?'White':'Black'}, ${esc(x.d)}</small></button>`}).join('');
}
async function getJSON(url){
  const r=await fetch(url,{cache:'no-store'});
  if(r.status===404)throw new Error('nouser');if(!r.ok)throw new Error('http '+r.status);
  return r.json();
}
$('ccForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const user=$('ccUser').value.trim().toLowerCase(),msg=t=>{$('ccMsg').textContent=t};
  if(!/^[a-z0-9_-]{3,25}$/.test(user))return msg('That doesn’t look like a chess.com username.');
  msg('Fetching your games from chess.com…');
  try{
    const{archives=[]}=await getJSON(`https://api.chess.com/pub/player/${user}/games/archives`);
    let games=[];
    for(const url of archives.slice(-3).reverse()){
      games.push(...((await getJSON(url)).games||[]).filter(g=>g.rules==='chess'&&g.pgn));
      if(games.length>=30)break;
    }
    ccGames=games.sort((a,b)=>b.end_time-a.end_time).slice(0,30);ccUser=user;ccOn=-1;
    store.set('sf-cc',{user,games:ccGames});renderCC();
    msg(ccGames.length?`${ccGames.length} recent game${ccGames.length===1?'':'s'}. Pick one to review it.`:'No finished standard games found in your last 3 months of play.');
  }catch(x){msg(x.message==='nouser'?'chess.com has no player with that username.':navigator.onLine?'Couldn’t reach chess.com just now. Try again in a minute.':'You’re offline. Saved games below still work.')}
});
onBtn('ccList',b=>{
  const k=+b.dataset.k,g=ccGames[k],x=ccInfo(g);cancelEngine();
  if(!loadText(g.pgn)){$('ccMsg').textContent='Couldn’t read that game.';return}
  ccOn=k;S.me=S.orient=x.me;S.vs=x.opp.username;S.result=x.result;view=0;
  save();update();renderCC();pump();
  if(matchMedia('(max-width:860px)').matches)scrollTo({top:0,behavior:'smooth'});
});

/* ---------- start ---------- */
if(S.mode==='drill')S.mode='play';
const at=S.view;rebuild(S.startFen||START,S.sans||[]);
if(S.mode==='analyze'&&at>=0)view=Math.min(at,n());
if(!THEMES[S.theme])S.theme='slate';applyLook();renderCC();update();renderEngine();useLite();
const died=store.get('sf-full-starting',0);
if(died){
  store.set('sf-full-starting',0);
  if(died<PHONE.length)store.set('sf-full-try',died);
  else{S.full=false;save();full={st:'err',msg:'Not enough free memory for the full engine. Close other tabs and apps, then try again. Using Stockfish 19 lite.'};renderEngine()}
}
if(autoFull())loadFull();
})();
