// App files: network first (so updates arrive), cache when offline or slow.
// Engine, font, icons, openings: cache first. The 95 MB engine has its own cache so app updates never re-download it.
// Every same-origin response gets COOP/COEP headers: static hosts can't send them, and multithreaded Stockfish needs them.
// Bump APP (and the version in the index.html footer) with every release: that makes phones replace their saved copy.
const APP='chess-trainer-v4',ENGINE='chess-trainer-engine-19';
const LITE=['engine/stockfish-19-lite-single.js','engine/stockfish-19-lite-single.wasm'];
const SHELL=['./','index.html','app.css','app.js','engine.js','chess.js','pieces.svg','openings.json','archivo.woff2','manifest.webmanifest','icon-192.png','icon-512.png','icon-180.png'];
const isolate=r=>{
  if(!r||r.status!==200)return r;
  const h=new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy','same-origin');h.set('Cross-Origin-Embedder-Policy','require-corp');h.set('Cross-Origin-Resource-Policy','same-origin');
  return new Response(r.body,{status:r.status,statusText:r.statusText,headers:h});
};
self.addEventListener('install',e=>e.waitUntil((async()=>{
  await (await caches.open(APP)).addAll(SHELL.map(u=>new Request(u,{cache:'reload'})));
  const c=await caches.open(ENGINE);
  for(const u of LITE)if(!await c.match(u))await c.add(u);
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  let updated=false;
  for(const k of await caches.keys())if(k.startsWith('chess-trainer')&&k!==APP&&k!==ENGINE){await caches.delete(k);updated=true}
  await self.clients.claim();
  // Pages opened from the previous version reload once. Not awaited: the reload itself waits for activation.
  if(updated)self.clients.matchAll({type:'window'}).then(l=>l.forEach(c=>c.navigate(c.url).catch(()=>{})));
})()));
self.addEventListener('fetch',e=>{
  const req=e.request,url=new URL(req.url);
  if(req.method!=='GET'||url.origin!==location.origin)return;
  const engine=url.pathname.includes('/engine/'),fresh=req.mode==='navigate'||/\.(html|js|css|webmanifest)$/.test(url.pathname);
  e.respondWith((async()=>{
    const c=await caches.open(engine?ENGINE:APP),key=url.origin+url.pathname;
    const fromNet=async opt=>{
      const r=await fetch(req.url,opt);
      if(r.status===200)e.waitUntil(c.put(key,r.clone()).catch(()=>{}));
      return r;
    };
    if(engine||!fresh)return isolate(await c.match(key)||await fromNet());
    const hit=await c.match(key);
    if(!hit)return isolate(await fromNet());
    const net=fromNet({cache:'no-cache'}).then(r=>r.ok?r:hit).catch(()=>hit);
    e.waitUntil(net);
    return isolate(await Promise.race([net,new Promise(r=>setTimeout(()=>r(hit),2500))]));
  })());
});
