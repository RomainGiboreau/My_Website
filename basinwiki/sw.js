// SPDX-License-Identifier: MIT
// Service worker of the published Basin wiki: decrypts its files (pages, layers, tiles, exports) when a page of the wiki asks for them.
// Without a valid key every wiki address leads to the unlock page (gate.js). File written by scripts/encrypt_basinwiki.mjs:
// enc/<name>, name = first 40 hex digits of HMAC-SHA256(path); content = 12-byte IV + AES-GCM(1 flag byte + data), the path being authenticated;
// flag 1 = data is gzipped. Nothing decrypted is stored: the browser cache only ever holds the encrypted files.
'use strict';
const SCOPE = new URL(self.registration.scope), ASSETS = new URL('../assets/basinwiki/', SCOPE), enc = new TextEncoder();
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', geojson: 'application/geo+json', csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  zip: 'application/zip', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' };
let mem = null;   // keys kept while the worker is alive; IndexedDB is read again after it was stopped

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

function readKey() {
  return new Promise((ok, no) => {
    const r = indexedDB.open('bw-lock', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('k');
    r.onerror = () => no(r.error);
    r.onsuccess = () => { const t = r.result.transaction('k', 'readonly'), x = t.objectStore('k').get('key'); t.oncomplete = () => { r.result.close(); ok(x.result || null); }; t.onerror = () => no(t.error); };
  });
}
async function currentKey(fresh) {
  if (fresh || !mem) mem = await readKey();   // a page load reads the store again, so that "lock" and a new password are seen at once
  if (mem && mem.until < Date.now()) mem = null;
  return mem;
}
function wikiPath(u) {   // path as the encryption script saw it, or null when the request is not for the wiki
  const p = u.pathname.startsWith(SCOPE.pathname) ? 'basinwiki/' + u.pathname.slice(SCOPE.pathname.length)
    : u.pathname.startsWith(ASSETS.pathname) ? 'assets/basinwiki/' + u.pathname.slice(ASSETS.pathname.length) : null;
  if (p === null || /^basinwiki\/(enc\/|gate\.js$|sw\.js$)/.test(p) || u.searchParams.has('gate') || u.searchParams.has('lock')) return null;
  return decodeURIComponent(p);
}
const gate = p => Response.redirect(SCOPE.href + '?gate&go=' + encodeURIComponent(p.replace(/^basinwiki\/(index\.html$)?/, '')), 302);   // the #fragment follows the redirection
const plain = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

async function load(k, path) {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k.names, enc.encode(path)));
  const name = Array.from(mac.subarray(0, 20), b => b.toString(16).padStart(2, '0')).join('');
  const r = await fetch(SCOPE.href + 'enc/' + name);
  if (!r.ok) return null;
  const b = new Uint8Array(await r.arrayBuffer());
  const d = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: enc.encode(path) }, k.data, b.subarray(12)));
  const body = new Blob([d.subarray(1)]), ext = (path.match(/\.(\w+)$/) || [, ''])[1].toLowerCase();
  const h = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (/^basinwiki\/data\//.test(path) && /^(csv|zip|geojson)$/.test(ext)) h['Content-Disposition'] = 'attachment; filename="' + path.split('/').pop() + '"';
  return new Response(d[0] === 1 ? body.stream().pipeThrough(new DecompressionStream('gzip')) : body, { headers: h });
}
async function stale(k) {   // the site was published again since: the salt of the unlock page is no longer that of the key
  const t = await (await fetch(SCOPE.href + '?gate', { cache: 'no-cache' })).text();
  return !t.includes(k.s);
}
async function serve(req, path) {
  const nav = req.mode === 'navigate', k = await currentKey(nav);
  if (!k) return nav ? gate(path) : plain(401, 'The Basin wiki is locked.');
  if (nav && !/\/$|\.\w+$/.test(path)) return Response.redirect(req.url.replace(/[?#].*/, '') + '/', 302);
  const r = await load(k, path.endsWith('/') ? path + 'index.html' : path);
  if (r) return r;
  return nav && await stale(k) ? gate(path) : plain(404, 'Not found in the Basin wiki.');
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin || e.request.method !== 'GET') return;
  const p = wikiPath(u);
  if (p !== null) e.respondWith(serve(e.request, p));
});
