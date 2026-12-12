const CACHE='chess-trainer-v2';
const FILES=['./','index.html','sf.js','chess.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-180.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const req=e.request;if(req.method!=='GET')return;
  const url=new URL(req.url);
  // chess.com data: always ask the network; the page keeps its own saved copy for offline use
  if(url.hostname==='api.chess.com')return;
  // app files and fonts: answer from the cache at once, refresh it in the background
  e.respondWith(caches.open(CACHE).then(async c=>{
    const hit=await c.match(req,{ignoreSearch:true});
    const net=fetch(req).then(res=>{if(res.ok||res.type==='opaque')c.put(req,res.clone());return res}).catch(()=>hit||c.match('index.html'));
    return hit||net;
  }));
});
