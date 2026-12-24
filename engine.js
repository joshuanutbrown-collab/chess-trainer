/* A small UCI client: one search at a time, with a queue. */
class Engine{
  constructor(url,opts={}){
    this.q=[];this.cur=null;this.ready=false;this.opts=opts;
    this.boot=new Promise((res,rej)=>{
      this.fail=rej;
      try{this.w=new Worker(url)}catch(e){rej(e);return}
      this.w.onerror=e=>rej(new Error(e.message||'engine failed to load'));
      this.w.onmessage=e=>String(e.data).split('\n').forEach(l=>this.line(l,res));
      this.send('uci');
    });
  }
  send(c){this.w.postMessage(c)}
  quit(){
    if(this.w)this.w.terminate();
    this.ready=false;const j=this.cur;this.cur=null;
    if(j)j.res(null);this.q.splice(0).forEach(x=>x.res(null));
  }
  // resolves to {lines:[{cp|mate,depth,pv}], best, stopped} or null when cancelled. Scores are from the side to move.
  run(fen,{depth,movetime,multipv=1,options={},first=false,onInfo,tag}={}){
    return new Promise(res=>{
      const j={fen,depth,movetime,multipv,options,onInfo,tag,res,lines:[],batch:[]};
      first?this.q.unshift(j):this.q.push(j);
      this.next();
    });
  }
  next(){
    if(!this.ready||this.cur||!this.q.length)return;
    const j=this.cur=this.q.shift();
    for(const[k,v]of Object.entries({MultiPV:j.multipv,...j.options}))this.send(`setoption name ${k} value ${v}`);
    this.send('position fen '+j.fen);
    this.send(`go depth ${j.depth} movetime ${j.movetime}`);
  }
  stop(){if(this.cur&&!this.cur.stopped){this.cur.stopped=true;this.send('stop')}}
  cancelAll(){this.q.splice(0).forEach(j=>j.res(null));if(this.cur){this.cur.dead=true;this.stop()}}
  // Lines arrive as a set, best first. Take a set only when it is whole and
  // all of one depth: a search cut off by the clock can leave
  // provisional scores, or the same move twice, which would drop one of the real top moves.
  commit(j){
    const b=j.batch;if(!b.length||j.taken===b)return;
    if(b.length<j.lines.length||b.includes(undefined)||b.some(x=>x.bound||x.depth!==b[0].depth)||new Set(b.map(x=>x.pv[0])).size<b.length)return;
    j.taken=b;j.lines=[...b];
    if(j.onInfo&&!j.dead)j.onInfo(j.lines);
  }
  line(l,booted){
    if(!this.ready&&/^Failed to allocate/.test(l)){this.fail(new Error('Out of memory'));return} // it hangs after this
    if(l==='uciok'){for(const[k,v]of Object.entries(this.opts))this.send(`setoption name ${k} value ${v}`);this.send('isready');return}
    if(l==='readyok'){this.ready=true;booted(this);this.next();return}
    const j=this.cur;if(!j)return;
    if(l.startsWith('info ')&&l.includes(' pv ')){
      const t=l.split(' '),g=k=>t[t.indexOf(k)+1],s=t.indexOf('score'),k=(t.includes('multipv')?+g('multipv'):1)-1;
      if(k===0){this.commit(j);j.batch=[]}
      j.batch[k]={[t[s+1]]:+t[s+2],depth:+g('depth'),pv:t.slice(t.indexOf('pv')+1),bound:/ (lower|upper)bound /.test(l)};
      if(k===j.multipv-1)this.commit(j);
    }else if(l.startsWith('bestmove')){
      this.commit(j);
      if(!j.lines.length)j.lines=j.batch.filter(Boolean); // stopped before any full set: better than nothing
      this.cur=null;
      const best=l.split(' ')[1];
      j.res(j.dead?null:{lines:j.lines.filter(Boolean),best:best==='(none)'?null:best,stopped:!!j.stopped});
      this.next();
    }
  }
}
