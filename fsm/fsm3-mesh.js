// SPDX-License-Identifier: MIT
// Moving mesh for the forward stratigraphic model (spec specs/2026-12-30-fsm-maillage-mobile.md). Not used by the page yet; no page code, so it runs in a page, in a Web Worker and in node.
// Each node is a Lagrangian column of strata. Connectivity is a fixed structured (i, j) grid of quads, each cut into two triangles along the same diagonal (P1 finite elements, lumped mass).
// The stored quantity is the SOLID VOLUME of a column (m3): V[k][node * NL + l], sediment k, layer l (l = 0 oldest). Thickness = V / lumped area, so that stretching thins the strata and shortening thickens
// them without touching V: the balance does not depend on the motion. Units: m, yr, m2/yr. Kinematics are prescribed (no mechanics, no compaction, no isostasy).
function FSM3_MESH() {
"use strict";
const bad = m => { throw new Error('FSM mesh: ' + m); };

// o: {nx, ny (nodes, >= 2), Lx, Ly, K (sediments), NL (layers), x0, y0, zb(x, y) (top of the basement, m, up), th(x, y, l, k) (thickness, m)}
function create(o) {
  const { nx, ny, Lx, Ly, K, NL, x0 = 0, y0 = 0 } = o, N = nx * ny;
  if (!(nx >= 2 && ny >= 2 && Lx > 0 && Ly > 0 && K >= 1 && NL >= 1)) bad('nx, ny >= 2; Lx, Ly > 0; K, NL >= 1');
  const m = { nx, ny, K, NL, d0: [Lx / (nx - 1), Ly / (ny - 1)], X: new Float64Array(N), Y: new Float64Array(N), zb: new Float64Array(N), V: null };
  for (let j = 0, a = 0; j < ny; j++) for (let i = 0; i < nx; i++, a++) { m.X[a] = x0 + i * m.d0[0]; m.Y[a] = y0 + j * m.d0[1]; m.zb[a] = o.zb ? o.zb(m.X[a], m.Y[a]) : 0; }
  const A = areas(m);
  m.V = Array.from({ length: K }, (_, k) => { const v = new Float64Array(N * NL); if (o.th) for (let a = 0; a < N; a++) for (let l = 0; l < NL; l++) v[a * NL + l] = A[a] * o.th(m.X[a], m.Y[a], l, k); return v; });
  return m;
}
function triangles(m) {
  const t = [];
  for (let j = 0; j < m.ny - 1; j++) for (let i = 0; i < m.nx - 1; i++) { const a = i + m.nx * j; t.push([a, a + 1, a + m.nx + 1], [a, a + m.nx + 1, a + m.nx]); }
  return t;
}
const twice = (X, Y, a, b, c) => (X[b] - X[a]) * (Y[c] - Y[a]) - (X[c] - X[a]) * (Y[b] - Y[a]);   // twice the signed area
// lumped area of each node: a third of each of its triangles. An inverted triangle (the motion folded the mesh) is an error, not something to clip
function areas(m) {
  const A = new Float64Array(m.nx * m.ny);
  for (const [a, b, c] of triangles(m)) { const s = twice(m.X, m.Y, a, b, c) / 6; if (!(s > 0)) bad('inverted triangle at node ' + a); A[a] += s; A[b] += s; A[c] += s; }
  return A;
}
// f(x, y, node) -> [x, y]. The mesh is left as it was if the motion would invert a triangle
function move(m, f) {
  const X = new Float64Array(m.X.length), Y = new Float64Array(m.Y.length);
  for (let a = 0; a < X.length; a++) [X[a], Y[a]] = f(m.X[a], m.Y[a], a);
  areas({ ...m, X, Y }); m.X = X; m.Y = Y;
}
function thickness(m, A = areas(m)) {
  const h = new Float64Array(A.length);
  for (const V of m.V) for (let a = 0; a < A.length; a++) for (let l = 0; l < m.NL; l++) h[a] += V[a * m.NL + l] / A[a];
  return h;
}
const surface = (m, A) => thickness(m, A).map((h, a) => m.zb[a] + h);
const volume = (m, k) => m.V[k].reduce((s, v) => s + v, 0);

// P1 stiffness: the flux from node q to node p is D * w_pq * (z_q - z_p), w_pq = (cot alpha + cot beta) / 2 over the two triangles of the edge. On a square grid this is the five point scheme (w = 0 on diagonals).
// w < 0 (sheared mesh, not Delaunay) keeps the balance exact but not the monotony: counted in diffuse()
function edges(m) {
  const E = new Map(), { X, Y } = m;
  for (const t of triangles(m)) for (let c = 0; c < 3; c++) {
    const o = t[c], p = t[(c + 1) % 3], q = t[(c + 2) % 3], w = ((X[p] - X[o]) * (X[q] - X[o]) + (Y[p] - Y[o]) * (Y[q] - Y[o])) / (2 * twice(X, Y, t[0], t[1], t[2])), key = p < q ? p * X.length + q : q * X.length + p, e = E.get(key);
    if (e) e.w += w; else E.set(key, { p, q, w });
  }
  return [...E.values()];
}
// composition of the top ha metres of a column
function composition(m, a, ha, area, out) {
  out.fill(0); let rem = ha * area, tot = 0;
  for (let l = m.NL - 1; l >= 0 && rem > 0; l--) { const q = a * m.NL + l; let v = 0; for (let k = 0; k < m.K; k++) v += m.V[k][q]; if (!(v > 0)) continue; const f = Math.min(1, rem / v); for (let k = 0; k < m.K; k++) out[k] += m.V[k][q] * f; rem -= v * f; tot += v * f; }
  if (tot > 0) for (let k = 0; k < m.K; k++) out[k] /= tot;
  return tot;
}
// takes up to v m3 of sediment k from a column, youngest first; returns what was taken
function take(m, a, k, v) {
  let need = v;
  for (let l = m.NL - 1; l >= 0 && need > 0; l--) { const q = a * m.NL + l, t = Math.min(need, m.V[k][q]); m.V[k][q] -= t; need -= t; }
  return v - need;
}
const stock = (m, a, k) => { let s = 0; for (let l = 0; l < m.NL; l++) s += m.V[k][a * m.NL + l]; return s; };

// Diffusion of the surface, explicit in time, upstream composition. o: {D: m2/yr per sediment, layer (where deposits go), ha (m, active layer), z (surface of the nodes if not zb + thickness), skip(node) (buried)}
// Stability: dt <= 0.9 min over the nodes of area / (max D * sum of the positive w), the new surface is then a weighted mean of its neighbours (when all w >= 0). Sub-steps are chosen here.
function diffuse(m, dt, o) {
  const A = areas(m), N = A.length, E = edges(m).filter(e => !o.skip || (!o.skip(e.p) && !o.skip(e.q))), sum = new Float64Array(N), D = o.D, ha = o.ha || 10, layer = o.layer === undefined ? m.NL - 1 : o.layer;
  if (D.length !== m.K) bad('one D per sediment');
  let rate = 0, negative = 0; const Dmax = Math.max(...D);
  for (const e of E) { if (e.w < -1e-12) negative++; sum[e.p] += Math.max(0, e.w); sum[e.q] += Math.max(0, e.w); }
  for (let a = 0; a < N; a++) rate = Math.max(rate, Dmax * sum[a] / A[a]);
  const n = Math.max(1, Math.ceil(dt * rate / 0.9)), s = dt / n, phi = Array.from({ length: N }, () => new Float64Array(m.K));
  const z0 = o.z, h0 = z0 ? thickness(m, A) : null;
  for (let it = 0; it < n; it++) {
    const h = thickness(m, A), z = z0 ? z0.map((v, a) => v + h[a] - h0[a]) : h.map((v, a) => v + m.zb[a]);
    for (let a = 0; a < N; a++) composition(m, a, ha, A[a], phi[a]);
    const out = Array.from({ length: m.K }, () => new Float64Array(N)), flux = E.map(e => { const d = e.w * (z[e.q] - z[e.p]) * s, up = d > 0 ? e.q : e.p, down = d > 0 ? e.p : e.q, f = Array.from(D, (Dk, k) => Dk * phi[up][k] * Math.abs(d)); f.forEach((v, k) => { out[k][up] += v; }); return { up, down, f }; });
    const share = out.map((o2, k) => o2.map((v, a) => v > 0 ? Math.min(1, stock(m, a, k) / v) : 0));   // a node never gives more than it holds
    const gain = Array.from({ length: m.K }, () => new Float64Array(N));
    for (const { up, down, f } of flux) f.forEach((v, k) => { const q = v * share[k][up]; gain[k][up] -= q; gain[k][down] += q; });
    for (let k = 0; k < m.K; k++) for (let a = 0; a < N; a++) if (gain[k][a] < 0) take(m, a, k, -gain[k][a]); else m.V[k][a * m.NL + layer] += gain[k][a];
  }
  return { substeps: n, negative };
}

// ---- refinement and merging. The grid stays structured, so a whole line of nodes is inserted or removed. dir 0: lines i = const, dir 1: lines j = const
const dims = (m, dir) => dir ? [m.ny, m.nx] : [m.nx, m.ny];
const id = (nx, dir, i, j) => dir ? j + nx * i : i + nx * j;
// new mesh with n lines along dir; src(i, j) -> old nodes [a] or [a, b] whose position and basement are averaged
function rebuild(m, dir, n, src) {
  const [, nj] = dims(m, dir), nx = dir ? m.nx : n, ny = dir ? n : m.ny, N = nx * ny, out = { ...m, nx, ny, X: new Float64Array(N), Y: new Float64Array(N), zb: new Float64Array(N), V: m.V.map(() => new Float64Array(N * m.NL)) };
  for (let j = 0; j < nj; j++) for (let i = 0; i < n; i++) { const a = id(nx, dir, i, j), s = src(i, j); for (const f of ['X', 'Y', 'zb']) out[f][a] = s.reduce((t, b) => t + m[f][b], 0) / s.length; }
  return out;
}
const give = (from, a, to, b, f) => { for (let k = 0; k < from.K; k++) for (let l = 0; l < from.NL; l++) to.V[k][b * from.NL + l] += f * from.V[k][a * from.NL + l]; };
// bisection of the strip between lines i and i + 1. An old node keeps its thickness (it keeps the share A'/A of its volume); what it releases goes to the new node of the same row. Exact balance, never negative;
// on a rectangular or uniformly stretched mesh the new thickness is the mean of the two neighbours (weighted 2:1 on the two border rows, where the diagonals are not symmetric)
function refine(m, dir, i) {
  const [ni, nj] = dims(m, dir); if (!(i >= 0 && i < ni - 1)) bad('no such strip');
  const old = a => id(m.nx, dir, a[0], a[1]), out = rebuild(m, dir, ni + 1, (p, j) => p <= i ? [old([p, j])] : p === i + 1 ? [old([i, j]), old([i + 1, j])] : [old([p - 1, j])]), A = areas(m), B = areas(out);
  for (let j = 0; j < nj; j++) for (let p = 0; p < ni; p++) {
    const a = old([p, j]), b = id(out.nx, dir, p <= i ? p : p + 1, j), r = p === i || p === i + 1 ? Math.min(1, B[b] / A[a]) : 1;
    give(m, a, out, b, r); if (r < 1) give(m, a, out, id(out.nx, dir, i + 1, j), 1 - r);
  }
  return out;
}
// removal of the inner line i: its volume goes to the two neighbour lines, layer by layer in proportion to (area each one gains) x (its own thickness). Exact inverse of the bisection; on any other line it
// smooths, so only for columns that look alike
function merge(m, dir, i) {
  const [ni, nj] = dims(m, dir); if (!(i > 0 && i < ni - 1)) bad('only an inner line can be removed');
  const out = rebuild(m, dir, ni - 1, (p, j) => [id(m.nx, dir, p < i ? p : p + 1, j)]), A = areas(m), B = areas(out);
  for (let j = 0; j < nj; j++) {
    for (let p = 0; p < ni; p++) if (p !== i) give(m, id(m.nx, dir, p, j), out, id(out.nx, dir, p < i ? p : p - 1, j), 1);
    const l0 = id(m.nx, dir, i - 1, j), r0 = id(m.nx, dir, i + 1, j), a = id(m.nx, dir, i, j), l1 = id(out.nx, dir, i - 1, j), r1 = id(out.nx, dir, i, j), gl = Math.max(0, B[l1] - A[l0]), gr = Math.max(0, B[r1] - A[r0]), w0 = gl + gr > 0 ? gl / (gl + gr) : 0.5;
    for (let k = 0; k < m.K; k++) for (let l = 0; l < m.NL; l++) {
      const u = gl * m.V[k][l0 * m.NL + l] / A[l0], v = gr * m.V[k][r0 * m.NL + l] / A[r0], w = u + v > 0 ? u / (u + v) : w0, q = m.V[k][a * m.NL + l];
      out.V[k][l1 * m.NL + l] += w * q; out.V[k][r1 * m.NL + l] += (1 - w) * q;
    }
  }
  return out;
}
const stripLength = (m, dir, i) => { let L = 0; for (let j = 0; j < dims(m, dir)[1]; j++) { const a = id(m.nx, dir, i, j), b = id(m.nx, dir, i + 1, j); L = Math.max(L, Math.hypot(m.X[b] - m.X[a], m.Y[b] - m.Y[a])); } return L; };
// largest departure (m) of line i from the linear interpolation of its neighbours, over the basement and every layer and sediment: what a merge would erase
function roughness(m, dir, i) {
  const A = areas(m); let d = 0;
  for (let j = 0; j < dims(m, dir)[1]; j++) {
    const a = id(m.nx, dir, i - 1, j), b = id(m.nx, dir, i, j), c = id(m.nx, dir, i + 1, j), u = Math.hypot(m.X[b] - m.X[a], m.Y[b] - m.Y[a]), v = Math.hypot(m.X[c] - m.X[b], m.Y[c] - m.Y[b]), f = u / (u + v), dev = (p, q, r) => Math.abs(q - (1 - f) * p - f * r);
    d = Math.max(d, dev(m.zb[a], m.zb[b], m.zb[c]));
    for (const V of m.V) for (let l = 0; l < m.NL; l++) d = Math.max(d, dev(V[a * m.NL + l] / A[a], V[b * m.NL + l] / A[b], V[c * m.NL + l] / A[c]));
  }
  return d;
}
// Refine strips longer than max * d0; remove a line when both strips beside it are shorter than min * d0 and roughness < tol (m). min far below max / 2 (hysteresis): a merge never triggers a bisection
function adapt(m, o = {}) {
  const max = o.max || 1.5, min = o.min || 0.4, tol = o.tol === undefined ? 0.1 : o.tol; if (!(2 * min < max)) bad('2 min must be below max');
  let refined = 0, merged = 0;
  for (const dir of [0, 1]) {
    const d = m.d0[dir];
    for (let i = 0; i < dims(m, dir)[0] - 1; i++) while (stripLength(m, dir, i) > max * d) { m = refine(m, dir, i); refined++; }
    for (let i = 1; i < dims(m, dir)[0] - 1; i++) if (stripLength(m, dir, i - 1) < min * d && stripLength(m, dir, i) < min * d && roughness(m, dir, i) < tol) { m = merge(m, dir, i); merged++; i--; }
  }
  return { mesh: m, refined, merged };
}

// ---- faults: sheets of mesh that overlap in map view, listed from bottom to top. A fault is a line along which a sheet was cut; the upper sheet then moves over the lower one
// cuts a mesh along the line i (dir): the columns of the line are shared between the two sheets in proportion to their area in each, hence unchanged thickness and exact balance
function split(m, dir, i) {
  const [ni, nj] = dims(m, dir); if (!(i > 0 && i < ni - 1)) bad('the cut must be an inner line');
  const A = areas(m);
  return [[0, i + 1], [i, ni - i]].map(([i0, n]) => {
    const s = rebuild(m, dir, n, (p, j) => [id(m.nx, dir, i0 + p, j)]), B = areas(s);
    for (let j = 0; j < nj; j++) for (let p = 0; p < n; p++) { const a = id(m.nx, dir, i0 + p, j), b = id(s.nx, dir, p, j); give(m, a, s, b, i0 + p === i ? B[b] / A[a] : 1); }
    return s;
  });
}
// triangle of the sheet that holds (x, y): {nodes, w (barycentric)} or null. Plain search over the triangles
function locate(m, x, y, T = triangles(m), eps = 1e-9) {
  const { X, Y } = m;
  for (const t of T) {
    const [a, b, c] = t, s = twice(X, Y, a, b, c), u = ((X[b] - x) * (Y[c] - y) - (X[c] - x) * (Y[b] - y)) / s, v = ((X[c] - x) * (Y[a] - y) - (X[a] - x) * (Y[c] - y)) / s, w = 1 - u - v;
    if (u >= -eps && v >= -eps && w >= -eps) return { nodes: t, w: [u, v, w] };
  }
  return null;
}
const interp = (hit, f) => hit.w[0] * f[hit.nodes[0]] + hit.w[1] * f[hit.nodes[1]] + hit.w[2] * f[hit.nodes[2]];
// triangles near a point: each one is filed in the boxes of a regular grid that its bounding box touches, so that a search does not run over the whole sheet
function finder(m, T = triangles(m)) {
  const s = 2 * Math.max(...m.d0), B = new Map(), at = v => Math.floor(v / s);
  for (const t of T) { const xs = t.map(a => m.X[a]), ys = t.map(a => m.Y[a]); for (let p = at(Math.min(...xs) - 1e-6); p <= at(Math.max(...xs) + 1e-6); p++) for (let q = at(Math.min(...ys) - 1e-6); q <= at(Math.max(...ys) + 1e-6); q++) { const key = p + ',' + q; if (!B.has(key)) B.set(key, []); B.get(key).push(t); } }
  return (x, y) => B.get(at(x) + ',' + at(y)) || [];
}
const cache = sheets => sheets.map(m => { const A = areas(m); return { m, A, near: finder(m), h: thickness(m, A) }; });
// column at (x, y): each sheet that covers the point lies on the ones below (its base is its basement or their top, the higher of the two)
function column(sheets, x, y, C = cache(sheets), upto = sheets.length) {
  const parts = []; let top = null;
  for (let s = 0; s < upto; s++) { const c = C[s], hit = locate(c.m, x, y, c.near(x, y)); if (!hit) continue; const zb = interp(hit, c.m.zb), base = top === null ? zb : Math.max(zb, top), th = interp(hit, c.h); top = base + th; parts.push({ sheet: s, base, thickness: th }); }
  return { top, parts };
}
// nodes of the outline of a sheet with their outward normal and length of outline
function outline(m) {
  const ring = []; for (let i = 0; i < m.nx - 1; i++) ring.push(i); for (let j = 0; j < m.ny - 1; j++) ring.push(m.nx - 1 + m.nx * j); for (let i = m.nx - 1; i > 0; i--) ring.push(i + m.nx * (m.ny - 1)); for (let j = m.ny - 1; j > 0; j--) ring.push(m.nx * j);
  const out = new Map();
  ring.forEach((a, q) => { const b = ring[(q + 1) % ring.length], tx = m.X[b] - m.X[a], ty = m.Y[b] - m.Y[a], L = Math.hypot(tx, ty); for (const n of [a, b]) { const e = out.get(n) || { nx: 0, ny: 0, len: 0 }; e.nx += ty / 2; e.ny -= tx / 2; e.len += L / 2; out.set(n, e); } });
  return out;
}
// Diffusion on overlapping sheets. Inside a sheet: diffuse() on its exposed nodes, with the stacked surface. Across a fault front: a node of the outline of an upper sheet sends
// D * (its surface - surface beyond the front) / d0 * length of outline, to the lower sheet at the point one d0 outwards. Nothing flows back up. o: {D, layer, ha}
function diffuseSheets(sheets, dt, o) {
  let C = cache(sheets); const d0 = Math.min(...sheets[0].d0);
  const info = sheets.map((m, s) => {
    const z = new Float64Array(m.X.length), buried = new Uint8Array(m.X.length);
    for (let a = 0; a < z.length; a++) { const below = s ? column(sheets, m.X[a], m.Y[a], C, s).top : null; z[a] = (below === null ? m.zb[a] : Math.max(m.zb[a], below)) + C[s].h[a]; for (let t = s + 1; t < sheets.length && !buried[a]; t++) if (locate(sheets[t], m.X[a], m.Y[a], C[t].near(m.X[a], m.Y[a]), -1e-9)) buried[a] = 1; }
    return { z, buried };
  });
  sheets.forEach((m, s) => diffuse(m, dt, { ...o, z: info[s].z, skip: a => info[s].buried[a] }));
  let across = 0; C = cache(sheets); const ha = o.ha || 10, layer = o.layer;
  for (let s = 1; s < sheets.length; s++) {
    const m = sheets[s], phi = new Float64Array(m.K);
    for (const [a, e] of outline(m)) {
      if (info[s].buried[a]) continue;
      const L = Math.hypot(e.nx, e.ny) || 1, x = m.X[a] + e.nx / L * d0, y = m.Y[a] + e.ny / L * d0;
      let t = s - 1, hit = null; for (; t >= 0 && !hit; t--) hit = locate(sheets[t], x, y, C[t].near(x, y));
      if (!hit) continue; t++;
      const here = column(sheets, m.X[a], m.Y[a], C, s + 1).top, there = column(sheets, x, y, C, s + 1).top, drop = here - there;
      if (!(drop > 0)) continue;
      composition(m, a, ha, C[s].A[a], phi);
      // one explicit step is bounded so that the front cannot lose more than the step it makes: stable whatever dt, first order only if D dt len / (d0 area) < 1
      const area = C[s].A[a], want = Math.min(Math.max(...o.D) * dt * e.len / d0, area) * drop, weights = hit.w.map((w, q) => info[t].buried[hit.nodes[q]] ? 0 : w), sw = weights.reduce((p, w) => p + w, 0), use = sw > 0 ? weights.map(w => w / sw) : hit.w;
      for (let k = 0; k < m.K; k++) { const v = take(m, a, k, want * phi[k] * o.D[k] / Math.max(...o.D)), low = sheets[t]; hit.nodes.forEach((n, q) => { low.V[k][n * low.NL + (layer === undefined ? low.NL - 1 : layer)] += v * use[q]; }); across += v; }
    }
  }
  return { across };
}
return { create, triangles, areas, move, thickness, surface, volume, edges, composition, diffuse, refine, merge, stripLength, roughness, adapt, split, locate, column, outline, diffuseSheets };
}
