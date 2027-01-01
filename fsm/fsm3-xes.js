// SPDX-License-Identifier: MIT
// Tab "Compare with XES-02" of the page /fsm/: the finished run of the XES-02 scenario of the 3D block beside the measured surfaces (spec sections 54 and 55). Data: fsm3-xes-data.js (XES02).
// The run is at basin scale (FLUME3 of fsm3-ui.js); everything here is brought back to the units of the flume: m and hours.
"use strict";
(() => {
const D = XES02, { NX, NY, dx, X0 } = D, N = NX * NY, Q = id => document.getElementById(id);
Q('xesCard').innerHTML = `<h3>XES-02: measured and computed</h3><p class="msg">A delta 5.5 m long, fed for ${D.end.t.toFixed(0)} hours in the laboratory (St. Anthony Falls, University of Minnesota). Values below are in the units of the experiment. Only the two diffusivities of medium sand were adjusted, on the first ${D.tCal} hours. <b>The model fails this test</b>: its shoreline is too far basinward, and a two-slope profile with no physics does better on shoreline and thickness. With another process switched on, the figures are only a distance to the measurements.</p><p class="msg err" id="xOut" role="status"></p>
<div id="xBody"><h3>Shoreline: distance from the feed</h3><canvas id="xShore" role="img" aria-label="Shoreline position against time, measured, computed and geometric profile"></canvas>
<h3>Dip section, mean over the width, at <span id="xAt"></span></h3><canvas id="xSec" role="img" aria-label="Measured and computed surface along the flume"></canvas><input type="range" id="xT" min="0" max="${D.obs.length - 1}" value="${D.obs.length - 1}" aria-label="Time of the section" style="width:100%">
<h3>Surface at the end, map view (feed on the left)</h3><p class="msg">Measured</p><canvas class="xmap" id="xM0" role="img" aria-label="Measured final surface"></canvas><p class="msg">Computed</p><canvas class="xmap" id="xM1" role="img" aria-label="Computed final surface"></canvas><p class="msg">Computed minus measured: red = too high, blue = too low (full colour at 0.2 m)</p><canvas class="xmap" id="xM2" role="img" aria-label="Difference between computed and measured"></canvas>
<h3>Score on the hours the model was not adjusted on (after ${D.tCal} h)</h3><table class="lt orgT" id="xTab"></table></div>
<p class="msg">Criteria written before the first run. Data: Martin, Paola, Abreu, Neal &amp; Sheets 2009, AAPG Bulletin 93(4), 503–533, as distributed by <a href="https://github.com/zsylvester/stratigraph" rel="noopener">zsylvester/stratigraph</a>, reduced here to cells of 0.1 m. No licence of their own was found for the measurements; they are removed on request.</p>`;
let res = null;
const grid = a => Float64Array.from(a, v => v / 1e3), rms = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);
const row = h => Array.from({ length: NX }, (_, i) => { let s = 0; for (let j = 0; j < NY; j++) s += h[i + NX * j]; return s / NY; });
function shore(h, level) { let s = 0; for (let j = 0; j < NY; j++) { let i = 0; while (i < NX && h[i + NX * j] >= level) i++; if (i === 0) s += X0; else if (i === NX) s += X0 + NX * dx; else { const a = h[i - 1 + NX * j] - level, b = level - h[i + NX * j]; s += X0 + (i - 0.5 + a / (a + b)) * dx; } } return s / NY; }
// Surface of the run at t hours, in flume metres: linear between the two output steps around t.
function surface(L, t) { const c = L.conf, u = Math.max(0, Math.min(c.nt, t * FLUME3.t / (c.T / c.nt))), k = Math.min(c.nt - 1, Math.floor(u)), w = u - k; return Float64Array.from({ length: N }, (_, a) => ((1 - w) * L.hist[k * N + a] + w * L.hist[(k + 1) * N + a]) / FLUME3.z); }
function score(L) {
  const sh = D.obs.map(o => shore(surface(L, o.t), o.sl / 1e3)), blind = D.obs.map((o, i) => i).filter(i => D.obs[i].t > D.tCal), pick = k => blind.map(i => (k === 'mod' ? sh[i] : D.obs[i][k]));
  const a = D.a2, z = D.end, thick = (top0, top1) => top1.map((v, i) => v - top0[i] + (a.B[i] - z.B[i]) / 1e3), tObs = thick(grid(a.T), grid(z.T)), tMod = thick(surface(L, a.t), surface(L, z.t)), tGeo = thick(grid(a.geo), grid(z.geo));
  return { L, sh, end: surface(L, z.t), shore: { model: rms(pick('mod'), pick('shore')), geo: rms(pick('geo'), pick('shore')) }, thick: { model: rms(tMod, tObs), geo: rms(tGeo, tObs), mean: tObs.reduce((s, v) => s + v, 0) / N }, final: { model: rms(surface(L, z.t), grid(z.T)), geo: rms(grid(z.geo), grid(z.T)) } };
}
function table() {
  const f = v => v.toFixed(3), r = res, line = (n, m, g, c, ok) => `<tr><th scope="row">${n}</th><td>${m}</td><td>${g}</td><td>${c}</td><td>${ok}</td></tr>`, pass = (v, lim, geo) => (v <= lim && v < geo ? 'met' : 'not met');
  Q('xTab').innerHTML = '<tr><th scope="col">Root-mean-square error (m)</th><th scope="col">our model</th><th scope="col">two slopes, no physics</th><th scope="col">required</th><th scope="col">verdict</th></tr>' +
    line('shoreline position', f(r.shore.model), f(r.shore.geo), '≤ 0.250 and better than two slopes', pass(r.shore.model, 0.25, r.shore.geo)) +
    line(`thickness after ${D.tCal} h (mean measured ${f(r.thick.mean)})`, f(r.thick.model), f(r.thick.geo), `≤ ${f(0.25 * r.thick.mean)} and better than two slopes`, pass(r.thick.model, 0.25 * r.thick.mean, r.thick.geo)) +
    line('surface at the end (not a criterion)', f(r.final.model), f(r.final.geo), '–', '–');
}
function canvas(id, H) { const c = Q(id), r = window.devicePixelRatio || 1, W = c.clientWidth || 800; c.width = W * r; c.height = H * r; c.style.height = H + 'px'; const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.font = '12px sans-serif'; return { g, W, H }; }
const COL = { obs: '#232220', mod: '#9c2f1f', geo: '#8f8b7f' };
function plot(id, H, xr, yr, xl, yl, series, mark) {   // series: [name, colour, [[x, y]], dash]
  const { g, W } = canvas(id, H), m = { l: 52, r: 10, t: 20, b: 34 }, X = x => m.l + (x - xr[0]) / (xr[1] - xr[0]) * (W - m.l - m.r), Y = y => H - m.b - (y - yr[0]) / (yr[1] - yr[0]) * (H - m.t - m.b);
  g.strokeStyle = '#d8d5ca'; g.fillStyle = '#5c5a52'; for (let k = 0; k <= 4; k++) { const x = xr[0] + (xr[1] - xr[0]) * k / 4, y = yr[0] + (yr[1] - yr[0]) * k / 4; g.beginPath(); g.moveTo(m.l, Y(y)); g.lineTo(W - m.r, Y(y)); g.stroke(); g.textAlign = 'right'; g.fillText(y.toFixed(2), m.l - 6, Y(y) + 4); g.textAlign = 'center'; g.fillText(x.toFixed(x > 20 ? 0 : 1), Math.min(X(x), W - m.r - 10), H - m.b + 15); }
  g.fillText(xl, m.l + (W - m.l - m.r) / 2, H - 4); g.textAlign = 'left'; g.fillText(yl, 4, 12);
  if (mark) { g.strokeStyle = '#2f6f9f'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(X(mark[0]), m.t); g.lineTo(X(mark[0]), H - m.b); g.stroke(); g.setLineDash([]); g.fillStyle = '#2f6f9f'; g.textAlign = 'left'; g.fillText(mark[1], X(mark[0]) + 5, H - m.b - 6); }
  let lx = m.l + 70; for (const [name, col, pts, dash] of series) { g.strokeStyle = col; g.lineWidth = 1.8; g.setLineDash(dash || []); g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke(); if (name) { g.beginPath(); g.moveTo(lx, 8); g.lineTo(lx + 20, 8); g.stroke(); g.fillStyle = col; g.textAlign = 'left'; g.fillText(name, lx + 25, 12); lx += 40 + g.measureText(name).width; } g.setLineDash([]); g.lineWidth = 1; }
}
function map(id, h, colour) { const c = Q(id); c.width = NX; c.height = NY; const g = c.getContext('2d'), im = g.createImageData(NX, NY); for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const q = colour(h[i + NX * j], i + NX * j), o = 4 * (i + NX * (NY - 1 - j)); im.data[o] = q[0]; im.data[o + 1] = q[1]; im.data[o + 2] = q[2]; im.data[o + 3] = 255; } g.putImageData(im, 0, 0); }
function draw() {
  const series = [['measured', COL.obs, D.obs.map(o => [o.t, o.shore])], ['two slopes', COL.geo, D.obs.map(o => [o.t, o.geo]), [5, 4]], ['our model', COL.mod, D.obs.map((o, i) => [o.t, res.sh[i]])]];
  const all = series.flatMap(s => s[2].map(p => p[1])); plot('xShore', 260, [0, D.end.t], [Math.min(...all) - 0.1, Math.max(...all) + 0.1], 'hours', 'm', series, [D.tCal, 'not used to adjust']);
  const o = D.obs[+Q('xT').value], xs = i => X0 + (i + 0.5) * dx, line = v => v.map((y, i) => [xs(i), y]), p = o.p.map(v => v / 1e3), b = o.b.map(v => v / 1e3), sl = o.sl / 1e3, s = [['measured', COL.obs, line(p)], ['our model', COL.mod, line(row(surface(res.L, o.t)))], ['floor', '#b08a5a', line(b)], ['water level', '#2f6f9f', [[xs(0), sl], [xs(NX - 1), sl]], [6, 4]]];
  Q('xAt').textContent = `${o.t.toFixed(0)} h`; const ys = s.flatMap(q => q[2].map(v => v[1])); plot('xSec', 280, [X0, X0 + NX * dx], [Math.min(...ys) - 0.05, Math.max(...ys) + 0.05], 'm from the feed end', 'm', s);
  const z = grid(D.end.T), slE = D.end.sl / 1e3, lo = Math.min(...z) - slE, hi = Math.max(...z) - slE, mix = (a, c, u) => a.map((v, k) => Math.round(v + (c[k] - v) * Math.max(0, Math.min(1, u))));
  const alt = v => (v < slE ? mix([206, 226, 234], [28, 54, 92], (slE - v) / -lo) : mix([236, 226, 190], [124, 100, 72], (v - slE) / hi));
  map('xM0', z, alt); map('xM1', res.end, alt); map('xM2', res.end, (v, a) => { const d = (v - z[a]) / 0.2; return mix([245, 243, 237], d > 0 ? [170, 40, 30] : [30, 80, 160], Math.abs(d)); });
}
// Drawn when the tab is shown (and on resize): needs the finished run of this scenario, on the cells of the measurements and over the whole experiment.
function show() {
  if (Q('xesCard').classList.contains('vh') || !runDone || !flume3() || !last3 || !last3.hist) return;
  const c = last3.conf, ok = c.NX === NX && c.NY === NY && c.T >= D.end.t * FLUME3.t; Q('xBody').hidden = !ok; Q('xOut').textContent = ok ? '' : `The comparison needs ${NX} × ${NY} cells and at least ${(D.end.t * FLUME3.t / 1e6).toFixed(2)} Myr: run the scenario with these values.`;
  if (!ok) return; if (!res || res.L !== last3) { res = score(last3); table(); } draw();
}
Q('xT').addEventListener('input', show); window.addEventListener('resize', show);
if (location.hash === '#xes') { const i = SCEN3.findIndex(s => s[4] && s[4].flume); Q('scen').value = i; viewWanted = 'xes'; setScen3(i); run3(); }
})();
