// SPDX-License-Identifier: MIT
// Unlock page of the Basin wiki (site/basinwiki/index.html of the PUBLISHED site, written by scripts/encrypt_basinwiki.mjs).
// It derives two keys from the password (PBKDF2, then HKDF), checks them on a short encrypted token, keeps them NON-EXTRACTABLE in IndexedDB for
// 12 hours, installs sw.js (which decrypts the files on the fly) and opens the page that was asked for.
(function () {
  'use strict';
  var BASE = new URL('.', document.currentScript.src);   // .../basinwiki/
  var P = JSON.parse(document.getElementById('bw-lock').textContent);   // s: salt, i: iterations, t: encrypted token
  var q = new URLSearchParams(location.search), msg = document.getElementById('msg'), form = document.getElementById('f'), btn = form.querySelector('button');
  // only a path inside the wiki is accepted as destination
  var go = /^[\w\/.-]*$/.test(q.get('go') || '') && !/\.\.|^\//.test(q.get('go') || '') ? q.get('go') || '' : '';
  var enc = new TextEncoder(), unb64 = function (s) { return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); };

  function db(mode, fn) {
    return new Promise(function (ok, no) {
      var r = indexedDB.open('bw-lock', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('k'); };
      r.onerror = function () { no(r.error); };
      r.onsuccess = function () { var t = r.result.transaction('k', mode), x = fn(t.objectStore('k')); t.oncomplete = function () { r.result.close(); ok(x.result); }; t.onerror = function () { no(t.error); }; };
    });
  }
  async function derive(pw) {
    var km = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unb64(P.s), iterations: P.i, hash: 'SHA-256' }, km, 256);
    var hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    var h = function (info) { return { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }; };
    return { s: P.s, until: Date.now() + 12 * 3600 * 1000,
      data: await crypto.subtle.deriveKey(h('data'), hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']),
      names: await crypto.subtle.deriveKey(h('names'), hk, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']) };
  }
  async function check(k) {   // throws on a wrong password
    var b = unb64(P.t); await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: enc.encode('token') }, k.data, b.subarray(12));
  }
  async function open() {
    // a reload that bypasses the service worker would come back here for ever: stop after one automatic try
    var last = 0; try { last = +sessionStorage.getItem('bw-go') || 0; sessionStorage.setItem('bw-go', Date.now()); } catch (e) { }
    if (Date.now() - last < 4000) { msg.textContent = 'The browser did not let the wiki start. Reload the page normally (not a forced reload).'; return; }
    await navigator.serviceWorker.register(new URL('sw.js', BASE), { scope: BASE.pathname, updateViaCache: 'none' });
    var reg = await navigator.serviceWorker.ready;
    if (reg.active.state !== 'activated') await new Promise(function (ok) { reg.active.addEventListener('statechange', function () { if (reg.active.state === 'activated') ok(); }); });
    var to = new URL(go, BASE), here = new URL(location.href);
    if (to.pathname === here.pathname && !here.search) location.reload(); else location.replace(to.pathname + location.hash);
  }
  function busy(on) { btn.disabled = on; btn.textContent = on ? 'Opening...' : 'Open'; }

  if (!window.isSecureContext || !('serviceWorker' in navigator) || !window.indexedDB || !crypto.subtle) {
    msg.textContent = 'This browser window cannot open the wiki: it needs service workers, which some private windows switch off. Use a normal window.'; btn.disabled = true; return;
  }
  form.addEventListener('submit', async function (e) {
    e.preventDefault(); msg.textContent = ''; busy(true);
    try {
      var k = await derive(document.getElementById('pw').value);
      try { await check(k); } catch (x) { msg.textContent = 'Wrong password.'; busy(false); return; }
      try { sessionStorage.removeItem('bw-go'); } catch (x) { }
      await db('readwrite', function (s) { return s.put(k, 'key'); }); await open();
    } catch (x) { msg.textContent = 'The wiki could not start: ' + x.message; }
    busy(false);
  });
  (async function () {
    if (q.has('lock')) { await db('readwrite', function (s) { return s.delete('key'); }); msg.textContent = 'Locked.'; return; }
    var k = await db('readonly', function (s) { return s.get('key'); });
    if (k && k.s === P.s && k.until > Date.now()) await open();   // already unlocked in this browser (first request not handled by the service worker)
  })().catch(function () { });
})();
