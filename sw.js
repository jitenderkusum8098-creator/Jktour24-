const CACHE='jktour24-pwa-v7';
const SHELL=[
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/admin-bookings.html',
  '/visitor-tracking.js',
  '/visitor-analytics-admin.html',
  '/admin-manifest.webmanifest',
  '/tour-admin.html',
  '/tour-management-admin.html',
  '/tour-manager.html',
  '/tour-manager-manifest.webmanifest',
  '/logo.svg',
  '/jktour24-icon-512.png'
];
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('jktour24-pwa-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET'||new URL(req.url).origin!==self.location.origin)return;
  if(req.mode==='navigate'){
    event.respondWith(fetch(req).then(res=>{
      if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(req,copy));}
      return res;
    }).catch(()=>caches.match(req).then(hit=>hit||caches.match('/tour-manager.html'))));
    return;
  }
  event.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(res=>{
    if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(req,copy));}
    return res;
  })));
});
