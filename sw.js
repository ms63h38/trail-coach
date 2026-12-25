/* Trail Coach 3.0 PWA shell. Never cache Intervals/API responses. */
const CACHE='trailcoach-3-v300-r1';
const SHELL=['./','./index.html','./manifest.json','./icon-192.png','./icon-512.png','./app.css?v=3.0.0','./health.js?v=3.0.0','./app.js?v=3.0.0'];
const ASSET_URLS=new Set(SHELL.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('trailcoach-')&&k!==CACHE).map(k=>caches.delete(k)))),self.clients.claim()])));
self.addEventListener('fetch',event=>{
 const req=event.request,u=new URL(req.url);if(req.method!=='GET'||u.origin!==self.location.origin||!u.href.startsWith(self.registration.scope))return;
 if(req.mode==='navigate'){
  event.respondWith((async()=>{const cache=await caches.open(CACHE);try{const res=await fetch(req,{cache:'no-store'});if(res.ok)return res;throw Error('Navigation unavailable');}catch{const saved=await cache.match('./index.html');return saved||new Response('Trail Coach är offline. Öppna appen med internetanslutning.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});}})());return;
 }
 if(!ASSET_URLS.has(u.href))return;
 event.respondWith((async()=>{const cache=await caches.open(CACHE),saved=await cache.match(req);if(saved)return saved;const res=await fetch(req);if(res.ok)await cache.put(req,res.clone());return res;})());
});
