// SPDX-License-Identifier: MIT
// 3D block of the forward stratigraphic model, drawn with plain WebGL 2 (no library). The top is the surface of the run, the four walls show the stack of layers, the sea is a transparent slab.
// new FSM3View(canvas, overlay canvas): set(data) with data = {NX, NY, Lx, Ly, NL, K, last (index of the last layer to draw), lay (lay[k][cell*NL + l]), h, E, base (altitude of the base of the stack: h minus all its layers >= 1 is recomputed here),
// lost and topCol: only for a past step (see column), flow (discharge per cell or null) and cap (its largest value): the belts of the rivers are tinted blue on land, fence [x0, y0, x1, y1] (m on the map, any vertical section, border to border) or null,
// colour(v): mixes the K thicknesses of a layer into [r, g, b] 0-255}. Properties az, el (rad), zoom, ve (vertical exaggeration), cut {i0, i1, j0, j1} (cells kept, inclusive); then draw().
(function (root) {
"use strict";
const VS = `#version 300 es
in vec3 p; in vec3 n; in vec4 c; uniform mat4 M; uniform vec3 S; out vec3 vn; out vec4 vc; out float z; out vec2 xy;
void main(){ xy = p.xy; gl_Position = M * vec4(p * S, 1.0); vn = n; vc = c; z = p.z; }`;
// mode 0: lit surface with contours every "step" metres and the shoreline; 1: wall; 2: flat colour (water, lines)
const FS = `#version 300 es
precision highp float; in vec3 vn; in vec4 vc; in float z; in vec2 xy; uniform int mode; uniform float E, stp; uniform vec3 clip; out vec4 o;
void main(){ if (dot(clip.xy, xy) > clip.z) discard; vec3 c = vc.rgb; if (mode != 2) { float l = mode == 0 ? 0.52 + 0.55 * max(dot(normalize(vn), normalize(vec3(-0.5, -0.45, 0.75))), 0.0) : 0.86 + 0.14 * abs(normalize(vn).y); c *= l; }
if (mode == 0) { float f = z / stp, w = fwidth(f), d = abs(fract(f - 0.5) - 0.5) / max(w, 1e-6); c = mix(c * 0.72, c, clamp(d - 0.1 + smoothstep(0.25, 0.6, w) + step(w, 1e-4), 0.0, 1.0)); float e = abs(z - E) / max(fwidth(z), 1e-6); c = mix(vec3(0.13, 0.13, 0.12), c, clamp(e - 0.6, 0.0, 1.0)); }
o = vec4(c * vc.a, vc.a); }`;
const mul = (a, b) => { const r = new Float32Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) r[j * 4 + i] += a[k * 4 + i] * b[j * 4 + k]; return r; };
// part of the infinite line through (x0, y0) and (x1, y1) inside the rectangle; null if none or if the points coincide
const clipLine = ([x0, y0, x1, y1], a, b, c, d) => { const u = x1 - x0, v = y1 - y0; if (Math.hypot(u, v) < 1) return null; let lo = -Infinity, hi = Infinity; for (const [p, s, mn, mx] of [[x0, u, a, b], [y0, v, c, d]]) { if (Math.abs(s) < 1e-9) { if (p < mn || p > mx) return null; continue; } const q = (mn - p) / s, r = (mx - p) / s; lo = Math.max(lo, Math.min(q, r)); hi = Math.min(hi, Math.max(q, r)); } return hi - lo > 1e-9 ? [x0 + lo * u, y0 + lo * v, x0 + hi * u, y0 + hi * v] : null; };
class FSM3View {
  constructor(cv, ov) {
    this.cv = cv; this.ov = ov; this.az = -0.9; this.el = 0.55; this.zoom = 1; this.fit = 1; this.ve = 0; this.cut = null; this.water = true; this.d = null;
    const gl = this.gl = cv.getContext('webgl2', { antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true }); if (!gl) return;   // the page says it when gl is null
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const pg = this.pg = gl.createProgram(); gl.attachShader(pg, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pg, sh(gl.FRAGMENT_SHADER, FS)); ['p', 'n', 'c'].forEach((a, i) => gl.bindAttribLocation(pg, i, a)); gl.linkProgram(pg);
    this.u = Object.fromEntries(['M', 'S', 'mode', 'E', 'stp', 'clip'].map(k => [k, gl.getUniformLocation(pg, k)])); this.buf = {};
    let last = null; cv.style.touchAction = 'none';
    cv.addEventListener('pointerdown', e => { last = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', e => { if (!last) return; this.az -= (e.clientX - last[0]) * 0.008; this.el = Math.min(1.55, Math.max(0.03, this.el + (e.clientY - last[1]) * 0.006)); last = [e.clientX, e.clientY]; this.later(); });
    for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, () => { last = null; });
    cv.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.min(6, Math.max(0.4, this.zoom * Math.exp(-e.deltaY * 0.0012))); this.later(); }, { passive: false });
    cv.addEventListener('keydown', e => { const k = { ArrowLeft: [0.1, 0], ArrowRight: [-0.1, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key]; if (k) { this.az += k[0]; this.el = Math.min(1.55, Math.max(0.03, this.el + k[1])); } else if (e.key === '+' || e.key === '=') this.zoom = Math.min(6, this.zoom * 1.15); else if (e.key === '-') this.zoom = Math.max(0.4, this.zoom / 1.15); else return; e.preventDefault(); this.later(); });
  }
  later() { if (this.q) return; this.q = requestAnimationFrame(() => { this.q = 0; this.draw(); }); }
  set(d) { const n = !this.d || d.Lx !== this.d.Lx || d.Ly !== this.d.Ly; this.d = d; this.build(); this.draw(); if (n) { this.frame(); this.draw(); } }
  frame() {   // scale at which the whole block fills most of the canvas, set when the size of the map changes
    this.fit = 1; const { Lx, Ly } = this.d, z = this.zoom, a = this.az, e = this.el; this.zoom = 1; this.az = -0.9; this.el = 0.55; const M = this.matrix(), q = []; Object.assign(this, { zoom: z, az: a, el: e }); for (const x of [-Lx / 2, Lx / 2]) for (const y of [-Ly / 2, Ly / 2]) for (const h of [this.lo, this.hi]) q.push(this.project(x, y, h, M));
    const mx = Math.max(...q.map(p => Math.abs(p[0] / this.cv.width - 0.5))), my = Math.max(...q.map(p => Math.abs(p[1] / this.cv.height - 0.5))); this.fit = Math.min(0.42 / mx, 0.41 / my);
  }
  // Stack under the point (x, y) of the map (m): bilinear between the four cell centres around it. z: limits from the top down; q: colours (null: nothing); layers grouped by G output steps.
  // At a past step d.lost[cell] metres have been eroded since: they come first, in the colour of the surface at that step (d.topCol).
  column(x, y, G) {
    const { NX, NY, NL, K, lay, h, last, lost, topCol, colour } = this.d, fx = Math.min(NX - 1, Math.max(0, x / (this.d.Lx / NX) - 0.5)), fy = Math.min(NY - 1, Math.max(0, y / (this.d.Ly / NY) - 0.5)), i = Math.min(NX - 2, Math.floor(fx)), j = Math.min(Math.max(NY - 2, 0), Math.floor(fy)), a = fx - i, b = fy - j;
    const C = [[i + NX * j, (1 - a) * (1 - b)], [i + 1 + NX * j, a * (1 - b)], [i + NX * (j + 1), (1 - a) * b], [i + 1 + NX * (j + 1), a * b]].filter(w => w[1] > 1e-9), near = C.reduce((p, w) => (w[1] > p[1] ? w : p))[0], v = new Float64Array(K), z = [C.reduce((s, w) => s + w[1] * h[w[0]], 0)], q = [], e = z[0];
    if (lost) { const t = C.reduce((s, w) => s + w[1] * Math.max(0, lost[w[0]]), 0); q.push(t > 1e-3 ? topCol(near) : null); z.push(e - t); }
    for (let n = last; n >= 1; n -= G) { let s = 0; v.fill(0); for (let l = n; l > Math.max(0, n - G); l--) for (const w of C) for (let k = 0; k < K; k++) { const t = w[1] * lay[k][w[0] * NL + l]; v[k] += t; s += t; } q.push(s > 1e-3 ? colour(v) : null); z.push(z[z.length - 1] - s); }
    return { z, q, e };
  }
  // geometry: vertices at the cell centres. x offshore, y along the coast, z up (m); the scale to the screen is a uniform.
  build() {
    const d = this.d, gl = this.gl; if (!d || !gl) return; const { NX, NY, NL, K, lay, h, colour } = d, N = NX * NY, dx = d.Lx / NX, dy = d.Ly / NY, c = this.cut || {}, i0 = Math.max(0, c.i0 || 0), i1 = Math.min(NX - 1, c.i1 ?? NX - 1), j0 = Math.max(0, c.j0 || 0), j1 = Math.min(NY - 1, c.j1 ?? NY - 1), last = d.last;
    let lo = Infinity, hi = -Infinity; for (let a = 0; a < N; a++) { let z = h[a] - (d.lost ? Math.max(0, d.lost[a]) : 0); for (let l = 1; l <= last; l++) for (let k = 0; k < K; k++) z -= lay[k][a * NL + l]; if (z < lo) lo = z; if (h[a] > hi) hi = h[a]; }   // whole block, so that the frame does not move with the cuts
    lo = Math.min(lo, d.E); hi = Math.max(hi, d.E); const base = lo - 0.12 * (hi - lo) - 1; this.lo = base; this.hi = hi;
    const X = i => (i + 0.5) * dx - d.Lx / 2, Y = j => (j + 0.5) * dy - d.Ly / 2, ROCK = d.rock || [200, 194, 180], v = new Float64Array(K);
    const mk = () => ({ p: [], n: [], c: [] }), put = (m, x, y, z, n, q, al) => { m.p.push(x, y, z); m.n.push(n[0], n[1], n[2]); m.c.push(q[0], q[1], q[2], al === undefined ? 255 : al); };
    const top = mk(), wall = mk(), line = mk(), sea = mk(), sN = Math.max(d.Lx, d.Ly), zs = this.scaleZ() / (1 / sN);   // zs: vertical over horizontal scale, for the normals
    const topCol = new Array(N); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const a = i + NX * j; if (d.topCol) { topCol[a] = d.topCol(a) || ROCK; continue; } let l = last, s = 0; v.fill(0); for (; l >= 1 && s < 0.5; l--) for (let k = 0; k < K; k++) { const w = lay[k][a * NL + l]; v[k] += w; s += w; } topCol[a] = s > 0.02 ? colour(v) : ROCK; } if (d.flow && d.cap > 0) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const a = i + NX * j; if (h[a] >= d.E) { const f = 0.85 * Math.min(1, Math.max(0, d.flow[a] / d.cap - 0.1) / 0.45), q = topCol[a]; topCol[a] = [q[0] + f * (40 - q[0]), q[1] + f * (105 - q[1]), q[2] + f * (165 - q[2])]; } }   // what covers the surface: the last half metre
    const nor = (i, j) => { const q = (a, b) => h[Math.min(i1, Math.max(i0, a)) + NX * Math.min(j1, Math.max(j0, b))], gx = (q(i + 1, j) - q(i - 1, j)) / (2 * dx) * zs, gy = (q(i, j + 1) - q(i, j - 1)) / (2 * dy) * zs, r = Math.hypot(gx, gy, 1); return [-gx / r, -gy / r, 1 / r]; };
    const tv = (i, j) => put(top, X(i), Y(j), h[i + NX * j], nor(i, j), topCol[i + NX * j]);
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) { tv(i, j); tv(i + 1, j); tv(i + 1, j + 1); tv(i, j); tv(i + 1, j + 1); tv(i, j + 1); }
    const G = Math.max(1, Math.round(last / 120)), five = Math.max(1, Math.round((d.nt || last) / 5));
    const side = (cells, n, wall, line) => {   // cells: points [x, y] of the map from one end to the other
      const cols = cells.map(([x, y]) => ({ x: x - d.Lx / 2, y: y - d.Ly / 2, ...this.column(x, y, G) })), off = d.lost ? 1 : 0;
      for (let s = 0; s + 1 < cols.length; s++) { const A = cols[s], B = cols[s + 1], quad = (za, zb, zc, zd, ca, cb) => { put(wall, A.x, A.y, za, n, ca); put(wall, B.x, B.y, zb, n, cb); put(wall, B.x, B.y, zd, n, cb); put(wall, A.x, A.y, za, n, ca); put(wall, B.x, B.y, zd, n, cb); put(wall, A.x, A.y, zc, n, ca); };
        for (let q = 0; q < A.q.length; q++) if (A.q[q] || B.q[q]) quad(A.z[q], B.z[q], A.z[q + 1], B.z[q + 1], A.q[q] || B.q[q], B.q[q] || A.q[q]);
        const m = A.q.length; quad(A.z[m], B.z[m], base, base, ROCK, ROCK);
        const o = [n[0] * sN * 1e-3, n[1] * sN * 1e-3], ln = (za, zb, al) => { put(line, A.x + o[0], A.y + o[1], za, n, [35, 34, 32], al); put(line, B.x + o[0], B.y + o[1], zb, n, [35, 34, 32], al); };
        ln(A.z[0], B.z[0], 255); ln(base, base, 160); for (let q = 0; q <= m; q++) { const b = Math.max(0, last - (q - off) * G); if (q > off && (b === 0 || Math.floor(b / five) !== Math.floor((b + G) / five) || b % five === 0 && G === 1)) ln(A.z[q], B.z[q], 130); }   // package limits: one fifth of the run each
        if (Math.min(A.e, B.e) < d.E) { const W = [70, 130, 175], al = 70, E = d.E, za = Math.min(A.e, E), zb = Math.min(B.e, E); put(sea, A.x, A.y, E, n, W, al); put(sea, B.x, B.y, E, n, W, al); put(sea, B.x, B.y, zb, n, W, al); put(sea, A.x, A.y, E, n, W, al); put(sea, B.x, B.y, zb, n, W, al); put(sea, A.x, A.y, za, n, W, al); } }
      for (const q of [cols[0], cols[cols.length - 1]]) { put(line, q.x + n[0] * sN * 1e-3, q.y + n[1] * sN * 1e-3, q.z[0], n, [35, 34, 32], 200); put(line, q.x + n[0] * sN * 1e-3, q.y + n[1] * sN * 1e-3, base, n, [35, 34, 32], 200); }
    };
    const run = (a, b, f) => Array.from({ length: b - a + 1 }, (_, k) => f(a + k));
    const px = i => (i + 0.5) * dx, py = j => (j + 0.5) * dy; side(run(i0, i1, i => [px(i), py(j0)]), [0, -1, 0], wall, line); side(run(i0, i1, i => [px(i), py(j1)]), [0, 1, 0], wall, line); side(run(j0, j1, j => [px(i0), py(j)]), [-1, 0, 0], wall, line); side(run(j0, j1, j => [px(i1), py(j)]), [1, 0, 0], wall, line);
    const cut = mk(), cutl = mk(), cuts = mk(); this.plane = null; if (d.fence) { const f = clipLine(d.fence, px(i0), px(i1), py(j0), py(j1)); if (f) { const [xa, ya, xb, yb] = f, L = Math.hypot(xb - xa, yb - ya), m = Math.max(2, Math.ceil(1.5 * L / Math.min(dx, dy))), n = [(yb - ya) / L, (xa - xb) / L, 0], keep = sea.p.length; side(run(0, m, k => [xa + (xb - xa) * k / m, ya + (yb - ya) * k / m]), n, cut, cutl); cuts.p = sea.p.splice(keep); cuts.n = sea.n.splice(keep); cuts.c = sea.c.splice(keep / 3 * 4); this.plane = [n[0], n[1], n[0] * (xa - d.Lx / 2) + n[1] * (ya - d.Ly / 2)]; } }
    const W = [70, 130, 175], U = [0, 0, 1]; for (const [i, j] of [[i0, j0], [i1, j0], [i1, j1], [i0, j0], [i1, j1], [i0, j1]]) put(sea, X(i), Y(j), d.E, U, W, 85);
    for (const [k, m] of Object.entries({ top, wall, line, sea, cut, cutl, cuts })) { const b = this.buf[k] || (this.buf[k] = { p: gl.createBuffer(), n: gl.createBuffer(), c: gl.createBuffer() }); b.count = m.p.length / 3; for (const [q, A] of [['p', Float32Array], ['n', Float32Array], ['c', Uint8Array]]) { gl.bindBuffer(gl.ARRAY_BUFFER, b[q]); gl.bufferData(gl.ARRAY_BUFFER, new A(m[q]), gl.DYNAMIC_DRAW); } }
    this.box = [X(i0), X(i1), Y(j0), Y(j1)];
  }
  autoVe() { const d = this.d; return Math.max(1, 0.22 * Math.max(d.Lx, d.Ly) / Math.max(this.hi - this.lo, 1)); }   // vertical exaggeration that makes the block about a fifth as high as it is long
  scaleZ() { return (this.ve || this.autoVe()) / Math.max(this.d.Lx, this.d.Ly); }
  matrix() {
    const cv = this.cv, asp = cv.width / cv.height, dist = 2.6, f = 2.6 * this.fit * this.zoom, ca = Math.cos(this.az), sa = Math.sin(this.az), ce = Math.cos(this.el), se = Math.sin(this.el), near = 0.1, far = 10;
    const zc = (this.lo + this.hi) / 2 * this.scaleZ();
    // eye frame: right (ca, -sa, 0), up (sa se, ca se, ce), towards the back (sa ce, ca ce, -se); the camera looks along -z of its frame
    const R = new Float32Array([ca, sa * se, -sa * ce, 0, -sa, ca * se, -ca * ce, 0, 0, ce, se, 0, 0, -ce * zc, -se * zc - dist, 1]);
    const P = new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
    return mul(P, R);
  }
  project(x, y, z, M) { const s = 1 / Math.max(this.d.Lx, this.d.Ly), v = [x * s, y * s, z * this.scaleZ(), 1], r = [0, 1, 2, 3].map(i => v.reduce((a, w, j) => a + w * M[j * 4 + i], 0)); return [(r[0] / r[3] + 1) / 2 * this.cv.width, (1 - r[1] / r[3]) / 2 * this.cv.height, r[3]]; }
  draw() {
    const gl = this.gl, d = this.d; if (!gl || !d) return; const cv = this.cv, dpr = Math.min(2, root.devicePixelRatio || 1), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const s = 1 / Math.max(d.Lx, d.Ly), M = this.matrix(); gl.viewport(0, 0, W, H); gl.clearColor(0.984, 0.98, 0.965, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.useProgram(this.pg); gl.enable(gl.DEPTH_TEST);
    gl.uniformMatrix4fv(this.u.M, false, M); gl.uniform3f(this.u.S, s, s, this.scaleZ()); gl.uniform1f(this.u.E, d.E); gl.uniform1f(this.u.stp, this.step());
    const go = (k, mode, prim) => { const b = this.buf[k]; if (!b || !b.count) return; [['p', 3, gl.FLOAT, false], ['n', 3, gl.FLOAT, false], ['c', 4, gl.UNSIGNED_BYTE, true]].forEach(([q, n, t, nm], i) => { gl.bindBuffer(gl.ARRAY_BUFFER, b[q]); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, t, nm, 0, 0); }); gl.uniform1i(this.u.mode, mode); gl.drawArrays(prim, 0, b.count); };
    // the half of the block on the side of the eye is removed when a vertical section is asked: the section stays in view whatever the rotation
    const P = this.plane, sg = P ? Math.sign(P[0] * Math.sin(this.az) + P[1] * Math.cos(this.az)) * -1 || 1 : 0, all = () => gl.uniform3f(this.u.clip, 0, 0, 1), part = () => (P ? gl.uniform3f(this.u.clip, sg * P[0], sg * P[1], sg * P[2]) : all());
    gl.disable(gl.BLEND); part(); go('top', 0, gl.TRIANGLES); go('wall', 1, gl.TRIANGLES); all(); go('cut', 1, gl.TRIANGLES); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); go('cutl', 2, gl.LINES); part(); go('line', 2, gl.LINES); if (this.water) { gl.depthMask(false); go('sea', 2, gl.TRIANGLES); all(); go('cuts', 2, gl.TRIANGLES); gl.depthMask(true); }
    this.labels(M, dpr);
  }
  step() { const r = (this.hi - this.lo) / 12, p = Math.pow(10, Math.floor(Math.log10(r))), m = r / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }   // contour interval (m)
  labels(M, dpr) {
    const o = this.ov, d = this.d; if (!o) return; if (o.width !== this.cv.width || o.height !== this.cv.height) { o.width = this.cv.width; o.height = this.cv.height; } const g = o.getContext('2d'); g.clearRect(0, 0, o.width, o.height); g.font = `${12 * dpr}px Inter,sans-serif`; g.fillStyle = '#3c3a34'; g.strokeStyle = '#fbfaf6'; g.lineWidth = 3 * dpr; g.lineJoin = 'round'; g.textBaseline = 'middle';
    const [xa, xb, ya, yb] = this.box, tx = (t, x, y, z, dx, al) => { const q = this.project(x, y, z, M); g.textAlign = al || 'center'; g.strokeText(t, q[0] + (dx || 0), q[1]); g.fillText(t, q[0] + (dx || 0), q[1]); }, dep = (x, y) => this.project(x, y, this.lo, M)[2];
    const yf = dep(0, ya) < dep(0, yb) ? ya : yb, xf = dep(xa, 0) < dep(xb, 0) ? xa : xb, gx = 0.05 * d.Lx * (xf === xa ? -1 : 1), gy = 0.05 * d.Ly * (yf === ya ? -1 : 1), km = v => (v / 1e3).toFixed(0);
    for (const x of [xa, (xa + xb) / 2, xb]) tx(x === (xa + xb) / 2 ? 'offshore (km)' : km(x + d.Lx / 2), x, yf + gy, this.lo); for (const y of [ya, (ya + yb) / 2, yb]) tx(y === (ya + yb) / 2 ? 'along the coast (km)' : km(y + d.Ly / 2), xf + gx, y, this.lo);
    const cs = [[xa, ya], [xa, yb], [xb, ya], [xb, yb]].sort((p, q) => this.project(...p, this.lo, M)[0] - this.project(...q, this.lo, M)[0])[0], px = Math.abs(this.project(cs[0], cs[1], this.hi, M)[1] - this.project(cs[0], cs[1], this.lo, M)[1]) / (this.hi - this.lo); let st = this.step(); while (st * px < 18 * dpr && st < 1e5) st *= 2; for (let z = Math.ceil(this.lo / st) * st; z <= this.hi + 1e-9; z += st) tx(z.toFixed(0) + ' m', cs[0], cs[1], z, -8 * dpr, 'right');
  }
}
root.FSM3View = FSM3View; root.fsm3ClipLine = clipLine;
})(typeof window === 'undefined' ? globalThis : window);
