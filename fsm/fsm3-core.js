// SPDX-License-Identifier: MIT
// 3D forward stratigraphic model (spec specs/2026-12-22-fsm-pinn.md, section 22): the section model of "fsm-litho-core" (docs/fsm/index.html) on a map. x: offshore, y: along the coast; the strata are the stack of
// layers under each cell. Same laws and same units as fsmLithoRun (m, yr, m2/yr). No page code here: FSM3_CORE gets the functions of the section core and returns the 3D ones, so it runs in a page, in a Web Worker
// (built from FSM3_CORE.toString()) and in node (scripts/fsm3_load.mjs).
// Scheme, made to be the same on a processor (double precision) and on a graphics card:
// - lagged step (as the sub-steps of the section): composition of the active layer, diffusivities, waves, production and the stock each cell can supply are frozen;
// - inside it, explicit finite-volume steps on the surface and on the stock of each sediment. dt <= 0.9 / max over the cells of sum(D_eff/dx^2 over the faces): the new surface is then a weighted mean of its neighbours (no oscillation).
//   A cell never gives more of a sediment than it holds: its outgoing fluxes are scaled down. Everything is local, no linear system and no ordering of the cells.
// - what a face takes from a cell it gives to the next one, so the balance per sediment is exact to round-off.
// Sides y = 0 and y = Ly and the offshore side are closed; sediment enters through x = 0 at the sources.
function FSM3_CORE(S) {
"use strict";
const { fsmLithoCheck, fsmProdRate, fsmCarbMix, fsmWaveTable, fsmWave, fsmDunham, fsmPwl, FSM_LAGMAX, FSM_PRODLAG, FSM_MAXSUB, fsmFaceTab, fsmFaceD } = S;
const FSM3_RHO = 1027, FSM3_CLOUD = 3;   // sea water (kg/m3); width of the suspended load over that of the current, as in the section
const FSM3_BREAK = 0.78;   // wave height over depth at breaking, as in the section
const FSM3_COMPFRAC = 1;   // a cell changes by at most this share of the active layer per lagged step. Test on a delta with two sources (40 x 40 cells, against 0.25): 0.2 m rms on the surface with 1, 1.2 m with 2, 4.8 m with 4
// Kernels of one explicit step, kept as small functions so that the browser compiles them well.
// drop across each face (times dt/dx^2); sx, sy hold one more row of zeros after the map; h then takes subsidence and production
function fsm3Drop(NX, N, h0, h, sx, sy, cx, cy, pr, sdt, gs) {
  let i = 0;
  for (let a = 0; a < N; a++) { const v = h0[a] + h[a]; sx[a] = i ? (h0[a - 1] + h[a - 1] - v) * cx : 0; sy[a] = a >= NX ? (h0[a - NX] + h[a - NX] - v) * cy : 0; if (++i === NX) i = 0; }
  for (let a = 0; a < N; a++) h[a] += (pr[a] - sdt[a]) * gs;
}
// what each cell can supply: g = the composition times the share of the wanted outflow it holds; out = its outflow (m).
// Below 1e-30 m the outflow is set to zero: no effect on the result, and it keeps the processor away from denormal numbers, about 100 times slower
function fsm3Share(NX, N, X, Y, sx, sy, f, A, s, P, pf, g, out, Jx, Jy, r) {   // Jx, Jy: longshore drift through the faces (m per yr over the size of the cell, null if none), r: explicit step (yr)
  for (let a = 0; a < N; a++) {
    const w = sx[a], e = sx[a + 1], u = sy[a], v = sy[a + NX]; let o = 0;
    if (w < 0) o -= w * X[a]; if (e > 0) o += e * X[a + 1]; if (u < 0) o -= u * Y[a]; if (v > 0) o += v * Y[a + NX];
    if (Jx) o += r * ((a % NX ? Math.max(0, -Jx[a]) : 0) + (a % NX < NX - 1 ? Math.max(0, Jx[a + 1]) : 0) + Math.max(0, -Jy[a]) + Math.max(0, Jy[a + NX]));
    const wt = o * f[a];
    if (wt < 1e-30) { g[a] = 0; out[a] = 0; continue; }
    const can = Math.max(0, A[a] + s[a] + P[a] * pf); if (wt > can) { g[a] = can / o; out[a] = can; } else { g[a] = f[a]; out[a] = wt; }
  }
}
// balance of each cell: the flux of a face is the same number seen from both sides. Returns the sum of what arrives (m)
function fsm3Move(NX, N, X, Y, sx, sy, g, out, s, sg, h, Jx, Jy, r, lat) {
  let br = 0;
  for (let a = 0; a < N; a++) {
    const w = sx[a], e = sx[a + 1], u = sy[a], v = sy[a + NX]; let q = 0;
    if (w > 0) q += w * X[a] * g[a - 1]; if (e < 0) q -= e * X[a + 1] * g[a + 1]; if (u > 0) q += u * Y[a] * g[a - NX]; if (v < 0) q -= v * Y[a + NX] * g[a + NX];
    if (Jx) {   // through the sides y = 0 and y = Ly the drift goes on as in the cell (open coast): lat keeps the account
      const i = a % NX; if (i && Jx[a] > 0) q += r * Jx[a] * g[a - 1]; if (i < NX - 1 && Jx[a + 1] < 0) q -= r * Jx[a + 1] * g[a + 1];
      if (Jy[a] > 0) { const m = r * Jy[a] * (a < NX ? g[a] : g[a - NX]); q += m; if (a < NX) lat[0] += m; } else if (a < NX) lat[0] += r * Jy[a] * g[a];
      const t = Jy[a + NX]; if (t < 0) { const m = r * -t * (a >= N - NX ? g[a] : g[a + NX]); q += m; if (a >= N - NX) lat[0] += m; } else if (a >= N - NX) lat[0] -= r * t * g[a];
    }
    s[a] -= out[a]; sg[a] += q; h[a] += q - out[a]; br += q;
  }
  return br;
}
// Waves on the map (spec section 24). March from the open sea, column by column, with two unknowns per row: F = H^2 cg cos(th) (m3/s, energy flux towards the coast over rho g/8) and ky = k sin(th), th from the x axis.
//   d(ky)/ds = d(kx)/dy  (the wave number has no curl: Snell's law when the contours are parallel, refraction towards shoals and away from hollows otherwise)
//   dF/ds + d(F tan th)/dy = - breaking - friction, the same losses as in the section (fsmExposure)
// Explicit steps across the rows with upwind (Rusanov) fluxes: stable for ds tan(th)/dy <= 1, hence |th| limited to 70 degrees and n steps per column. One direction per point: waves bent around an island
// from both sides cannot cross, their energy would pile up on the axis. A sideways diffusion FSM3_SPREAD of F and ky stands for the directional spread of real seas: 20 degrees seen at 10 km, tan^2(20)/2 x 10 km (assumption). For the same reason the energy that
// piles up is dropped above the open-sea value (twice that value for the drift, so that capes still concentrate the waves): the shelter of an island is too well filled on its axis. No diffraction. The direction uses the depth at breaking as smallest depth (H0/0.78): beyond, the wave is broken. Nothing enters or leaves with a gradient at the sides y = 0, Ly.
// Longshore drift: the breaking loss of F in a cell drives K/(8 (s - 1)(1 - p)) x loss x sin(th - shore) of sand along the contours; summed over a straight coast it is the CERC formula of the section.
// For this the waves lose at once what the depth does not allow (R below), not over len: len is a width wanted for the facies, real breaking takes tens of metres. What reaches the shore is lost in the last cell under water. The contour direction is
// that of the relief, with a slope FSM3_S0 below which the drift fades out (flat floors have no direction).
const FSM3_SPREAD = 660;   // m
const FSM3_SMAX = Math.sin(70 * Math.PI / 180), FSM3_S0 = 1e-3, FSM3_CERC = 2 * 0.77 / (16 * 1.65 * 0.6) * 31557600;   // m3/yr per m3/s of F
function fsm3WaveSet(w, NX, NY, dx, dy) {
  const t0 = fsmWaveTable({ ...w, angle: 0 }), t1 = fsmWaveTable({ ...w, angle: 30 }), n = NY > 1 ? Math.ceil(Math.tan(70 * Math.PI / 180) * dx / dy + 2 * FSM3_SPREAD * dx / (dy * dy)) : 1;
  return { w, zb: t0.zb, n, a: Math.exp(-dx / w.len), nu: FSM3_SPREAD * dx / n / (dy * dy), zr: w.H0 / 0.78, F0: t0.F0 * Math.cos(w.angle * Math.PI / 180), E0: t0.E0, s0: Math.sin(w.angle * Math.PI / 180), cg: t0.G, ub: t0.ib, cr: z => 2 * t1.sin(z), NX, NY, dx, dy };   // cr = c/c0; ub: friction length of the table at normal incidence
}
// fills ex (exposure 0-1) and, if q is given, q.x and q.y (m2/yr, potential drift of a floor of sand)
function fsm3Waves(W, h, E, ex, q) {
  const { NX, NY, dx, dy, n, w } = W, F = new Float64Array(NY), R = new Float64Array(NY), fR = new Float64Array(NY + 1), ky = new Float64Array(NY), kk = new Float64Array(NY), tn = new Float64Array(NY), kx = new Float64Array(NY), fF = new Float64Array(NY + 1), fK = new Float64Array(NY + 1), ds = dx / n / dy, nu = W.nu / ds;   // nu: spread, as a speed relative to the march
  ex.fill(0); if (q) { q.x.fill(0); q.y.fill(0); }
  for (const dir of w.from === 'both' ? [-1, 1] : [-1]) {
    F.fill(W.F0); R.fill(W.F0); ky.fill(W.s0);
    for (let c = 0; c < NX; c++) { const i = dir < 0 ? NX - 1 - c : c;
      for (let j = 0; j < NY; j++) {
        const a = i + NX * j, z = E - h[a]; kk[j] = 1 / W.cr(Math.max(z, W.zr)); const sn = Math.max(-FSM3_SMAX, Math.min(FSM3_SMAX, ky[j] / kk[j])), cs = Math.sqrt(1 - sn * sn); let f = Math.min(F[j], W.E0 * cs), g = Math.min(R[j], 2 * W.E0 * cs), loss = 0, b = a;
        const e = Math.min(1, f / W.E0 / cs), fr = v => v / (1 + 0.5 * (W.ub(z) * Math.sqrt(cs)) ** -3 * Math.sqrt(v) * dx) ** 2; if (e > ex[a]) ex[a] = e;
        if (z < -w.H0) f = 0; else { const st = z > 0 ? (FSM3_BREAK * z) ** 2 * W.cg(z) * cs : 0; if (f > st) f = st + (f - st) * W.a; else if (z < W.zb && w.fw > 0) f = fr(f); }
        F[j] = f; if (!q) continue;
        if (z <= 0) { loss = g; g = 0; if (c) b = a - dir; } else { const st = (FSM3_BREAK * z) ** 2 * W.cg(z) * cs; if (g > st) { loss = g - st; g = st; } else if (z < W.zb && w.fw > 0) g = fr(g); }
        R[j] = g;
        if (loss > 0) { const ii = b % NX, l = ii ? b - 1 : b, r = ii < NX - 1 ? b + 1 : b, d = j ? b - NX : b, u = j < NY - 1 ? b + NX : b, gx = (h[r] - h[l]) / ((r - l) * dx), gy = u > d ? (h[u] - h[d]) / ((u - d) / NX * dy) : 0, G = Math.max(FSM3_S0, Math.hypot(gx, gy)), tx = -gy / G, ty = gx / G, m = FSM3_CERC * loss / dx * (dir * cs * tx + sn * ty); q.x[b] += m * tx; q.y[b] += m * ty; }
      }
      if (NY > 1) for (let it = 0; it < n; it++) {
        for (let j = 0; j < NY; j++) { const sn = Math.max(-FSM3_SMAX, Math.min(FSM3_SMAX, ky[j] / kk[j])), cs = Math.sqrt(1 - sn * sn); tn[j] = sn / cs; kx[j] = kk[j] * cs; }
        for (let j = 0; j <= NY; j++) { const p = Math.max(j - 1, 0), r = Math.min(j, NY - 1), v = 0.5 * (tn[p] + tn[r]), m = Math.max(Math.abs(tn[p]), Math.abs(tn[r])); fF[j] = (v > 0 ? v * F[p] : v * F[r]) - nu * (F[r] - F[p]); fR[j] = (v > 0 ? v * R[p] : v * R[r]) - nu * (R[r] - R[p]); fK[j] = -0.5 * (kx[p] + kx[r]) - (0.5 * m + nu) * (ky[r] - ky[p]); }
        for (let j = 0; j < NY; j++) { F[j] = Math.max(0, F[j] - ds * (fF[j + 1] - fF[j])); R[j] = Math.max(0, R[j] - ds * (fR[j + 1] - fR[j])); ky[j] -= ds * (fK[j + 1] - fK[j]); }
      }
    }
  }
  if (q) { fsm3Smooth(NX, NY, q.x); fsm3Smooth(NX, NY, q.y); }
}
// 1-2-1 average of the drift in x and y (sum kept): the coast is a staircase on the grid, and its steps would otherwise act as small capes.
function fsm3Smooth(NX, NY, v) {
  const o = new Float64Array(v.length), at = (i, j) => v[Math.min(NX - 1, Math.max(0, i)) + NX * Math.min(NY - 1, Math.max(0, j))];
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { let t = 0; for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) t += (a ? 1 : 2) * (b ? 1 : 2) * at(i + a, j + b); o[i + NX * j] = t / 16; } v.set(o);
}
// Bottom current on the map (spec section 25), towards increasing y. Its core follows the contour at w.depth: in each row, the first crossing of that depth going offshore from the shallowest cell, as in the section.
// w: the current of the section (U, depth, half, Cd, side, M, S, td, te) and La (m), distance over which the load would settle in still water (assumption). The load (m3/yr per sediment) enters at y = 0 with S x Ly, is laid down
// where the stress allows (Krone's law, weights of the section), takes what it erodes, and leaves at y = Ly: along the slope the supply is no longer an input, except at the upstream end.
function fsm3Core(h, E, depth, NX, j, dx) { const o = NX * j; let i = 0; for (let q = 1; q < NX; q++) if (h[o + q] > h[o + i]) i = q; for (i++; i < NX; i++) if (E - h[o + i] >= depth) { const a = E - h[o + i - 1], b = E - h[o + i]; return (i - 0.5 + Math.min(1, Math.max(0, (depth - a) / (b - a)))) * dx; } return -1; }
// Rivers (spec section 28). Water enters with the sediment of a source (src.water, m3/s) and runs down the relief; where it runs, each sediment gets an extra diffusivity Kw (q/q0)^m, q: specific discharge (m2/s), on land only. Same form as Armitage 2019
// (Earth Surf. Dynam. 7, 67-75, eq. 1: kappa + c q^n, n = 1.5). With m > 1 two flows carry less than one flow with the same water: the water digs its own way and gathers. This gain grows without limit towards short waves, so the law alone gives channels one cell wide on any grid.
// The width is therefore an input, B: the discharge used by the law is the average of the discharge over a Gaussian of equivalent width B (sigma = B/sqrt(2 pi)). What is drawn is a channel belt of width B, not a channel; B must cover about three cells.
// Water level: v = max(h, sea, lowest neighbour + 1 mm), hence a slope towards an outlet everywhere, lakes included. Water leaves a cell through its lower faces in proportion to slope x width of the face (4 faces: the discharge vector is along the gradient). The sea takes it.
// Both are relaxed by local sweeps that start from the state of the lagged step before (a few cells per lagged step, all the map at the start): no ordering of the cells, the same on a graphics card. Nothing here is drawn at random: an avulsion is the water finding a lower way.
const FSM3_SWEEPS = 6, FSM3_WLAG = 0.25;   // sweeps of the water per lagged step; largest change of the surface (m) in a lagged step with rivers, within FSM_MAXSUB: a rule of accuracy, not of stability, so reaching the cap is not reported (0.03 to 0.25 m: same size and pace, spec)
const FSM3_EPS = 1e-3, FSM3_YR = 31557600;   // m; s per yr
function fsm3RiverSet(r, src, share, NX, NY, dx, dy) {
  const N = NX * NY, sg = r.B / Math.sqrt(2 * Math.PI), ker = d => { const n = Math.min(64, Math.ceil(3 * sg / d)), k = Float64Array.from({ length: n + 1 }, (_, i) => Math.exp(-0.5 * (i * d / sg) ** 2)); let s = k[0]; for (let i = 1; i <= n; i++) s += 2 * k[i]; return k.map(v => v / s); };
  const inQ = new Float64Array(NY); let tot = 0; src.forEach((s, q) => { const w = s.water || 0; tot += w; for (let j = 0; j < NY; j++) inQ[j] += w * share[q][j]; });
  return { ...r, NX, NY, dx, dy, inQ, tot, cap: tot / r.B, kx: ker(dx), ky: ker(dy), v: new Float64Array(N).fill(-Infinity), v2: new Float64Array(N), Q: new Float64Array(N), Q2: new Float64Array(N), qx: new Float64Array(N), q: new Float64Array(N), Kmax: Math.max(...r.Kw) };
}
// n sweeps of the water, then R.q: discharge of the belt (m2/s). R.Q: water that crosses each cell (m3/s)
function fsm3River(R, h, E, n) {
  const { NX, NY, dx, dy, inQ } = R, N = NX * NY; if (R.v[0] === -Infinity) for (let a = 0; a < N; a++) R.v[a] = Math.max(h[a], E);
  const wx = dy / dx, wy = dx / dy, out = new Float64Array(N);
  for (let it = 0; it < n; it++) {
    const v = R.v, u = R.v2, Q = R.Q, P = R.Q2;
    for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) {
      if (h[a] < E) { u[a] = E; continue; } let m = Infinity; if (i && v[a - 1] < m) m = v[a - 1]; if (i < NX - 1 && v[a + 1] < m) m = v[a + 1]; if (j && v[a - NX] < m) m = v[a - NX]; if (j < NY - 1 && v[a + NX] < m) m = v[a + NX]; u[a] = Math.max(h[a], m + FSM3_EPS);
    }
    for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) {   // discharge per unit of (drop x width / length); nothing leaves the sea
      const z = u[a]; let s = 0; if (h[a] >= E) { if (i && u[a - 1] < z) s += (z - u[a - 1]) * wx; if (i < NX - 1 && u[a + 1] < z) s += (z - u[a + 1]) * wx; if (j && u[a - NX] < z) s += (z - u[a - NX]) * wy; if (j < NY - 1 && u[a + NX] < z) s += (z - u[a + NX]) * wy; } out[a] = s > 0 ? Q[a] / s : 0;
    }
    for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) {
      const z = u[a]; let s = i ? 0 : inQ[j]; if (i && u[a - 1] > z) s += out[a - 1] * (u[a - 1] - z) * wx; if (i < NX - 1 && u[a + 1] > z) s += out[a + 1] * (u[a + 1] - z) * wx; if (j && u[a - NX] > z) s += out[a - NX] * (u[a - NX] - z) * wy; if (j < NY - 1 && u[a + NX] > z) s += out[a + NX] * (u[a + NX] - z) * wy; P[a] = s;
    }
    R.v = u; R.v2 = v; R.Q = P; R.Q2 = Q;
  }
  // specific discharge from the water crossing the cell and the direction of its slope, then average over the belt (mirror at the sides)
  const v = R.v, Q = R.Q, T = R.qx, q = R.q, kx = R.kx, ky = R.ky, mir = (i, n) => { while (i < 0 || i >= n) i = i < 0 ? -1 - i : 2 * n - 1 - i; return i; };
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { const gx = Math.max(0, i ? v[a] - v[a - 1] : 0, i < NX - 1 ? v[a] - v[a + 1] : 0) / dx, gy = Math.max(0, j ? v[a] - v[a - NX] : 0, j < NY - 1 ? v[a] - v[a + NX] : 0) / dy, s = gx * dy + gy * dx; out[a] = h[a] < E ? Q[a] / dy : s > 0 ? Q[a] * Math.hypot(gx, gy) / s : 0; }
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { let s = kx[0] * out[a]; for (let k = 1; k < kx.length; k++) s += kx[k] * (out[j * NX + mir(i - k, NX)] + out[j * NX + mir(i + k, NX)]); T[a] = s; }
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { let s = ky[0] * T[a]; for (let k = 1; k < ky.length; k++) s += ky[k] * (T[mir(j - k, NY) * NX + i] + T[mir(j + k, NY) * NX + i]); q[a] = Math.min(s, R.cap); }
}
// c: {Lx, Ly, NX, NY, T, nt, h0(x, y), E(t), s(x, y, t), src: [{y, w, Q(t)}] (m, m, m3/yr; box of width w centred at y, cut at the sides, the whole Q always enters), fin(t), lith, delta, ha, Hs, c0, rock, zb | waves, diss, prod, shore: {f (share of the potential longshore drift), lith (sediments it moves)}, current (see fsm3Core), river: {Kw (m2/yr per sediment at the discharge q0), q0 (m2/s), m, B (m)}, with src.water (m3/s)}
// opt: {frame(f): called at t = 0 and every `every` output steps with {n, t, h, lay, NL, top, ex}; every; compFrac}
// Returns {h, hist (surface at the end of each output step, Float32, [step][cell]), sunk (subsidence since the start, m, first cell), surf (composition of the active layer, 0-255, [step][cell*K + k]), lay (lay[k][cell*NL + l], l = 0 rock, l = n + 1 step n), NL, K, x, y, hErr (m), massAbs (m3), inV, prodV, dissV, rockV, brkV, clamp, substeps, inner (explicit steps in all), capped}.
function fsm3Run(c, opt) {
  opt = opt || {}; const NX = c.NX, NY = c.NY, N = NX * NY, K = c.lith.length, bad = m => { throw new Error('FSM 3D input: ' + m); };
  if (!(NX >= 3 && NY >= 1 && Number.isInteger(NX) && Number.isInteger(NY))) bad('NX >= 3 and NY >= 1 cells'); if (!c.rock) bad('rock is required'); if (!(c.Ly > 0)) bad('Ly must be > 0');
  fsmLithoCheck({ ...c, L: c.Lx, N: NX, Q: () => 0, s: () => 0, h0: () => 0 });
  const nt = c.nt, dx = c.Lx / NX, dy = c.Ly / NY, area = dx * dy, dtOut = c.T / nt, NL = nt + 1;
  const F = n => new Float64Array(n), many = n => Array.from({ length: K }, () => F(n)), x = F(NX), y = F(NY), h = F(N), h0 = F(N), cumS = F(N), top = new Int32Array(N), lay = many(N * NL);
  for (let i = 0; i < NX; i++) x[i] = (i + 0.5) * dx; for (let j = 0; j < NY; j++) y[j] = (j + 0.5) * dy;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = i + NX * j; h[a] = h0[a] = c.h0(x[i], y[j]); if (!isFinite(h[a])) bad('initial relief'); for (let k = 0; k < K; k++) lay[k][a * NL] = c.Hs * c.c0[k]; }
  const tab = c.waves ? fsm3WaveSet(c.waves, NX, NY, dx, dy) : null, shore = tab && c.shore && c.shore.f > 0 ? c.shore : null, sq = shore ? { x: F(N), y: F(N) } : null, Jx = F(shore ? N + NX : 0), Jy = F(shore ? N + NX : 0), isS = c.lith.map((_, k) => !!shore && shore.lith.includes(k)), cur = c.current || null, curV = F(K), load = F(K), wr = F(NX), cl = F(NX), latV = F(K), lat = F(1), zb = tab ? tab.zb : c.zb || 0, rock = c.rock, mix = c.prod ? c.prod.mix : null, kr = mix ? mix.lith[2] : -1, kg = mix ? mix.lith[1] : -1, dissL = c.diss ? [].concat(c.diss.lith) : [];
  const hOld = F(N), sdt = F(N), pr = F(N), ex = F(N).fill(1), en = F(N), phi = F(N * K), D = many(N), av = many(N), loose = many(N), dS = many(N), g = F(N + NX), o3 = F(N), ph = many(N), src = many(NY), sx = F(N + NX), sy = F(N + NX), pk = many(N), hb = Array.from({ length: K }, () => new Int32Array(N)), acc = F(K);
  const Gx = many(N + NX), Gy = many(N + NX), hist = [Float32Array.from(h)], sunk = [0], surf = [], snap = () => { const o = new Uint8Array(N * K); for (let a = 0; a < N; a++) { surfaceComp(a); for (let k = 0; k < K; k++) o[a * K + k] = Math.round(255 * phi[a * K + k]); } surf.push(o); };   // Gx[k][a]: mean of D over the face between a - 1 and a (0 on the edge); Gy: between a - NX and a
  const inV = F(K), prodK = F(K), dissK = F(K), clampV = F(K); let rockV = 0, brkV = 0, subs = 0, rate = 0, rateH = 0, capped = false, t = 0, inner = 0;
  // share of each source that enters through the row j (sum = 1), exact overlap of the box with the row
  const share = (c.src || []).map(s => { const lo = Math.max(0, s.y - s.w / 2), hi = Math.min(c.Ly, s.y + s.w / 2); if (!(hi > lo)) bad('a source lies outside the map'); return Float64Array.from(y, v => Math.max(0, Math.min(hi, v + dy / 2) - Math.max(lo, v - dy / 2)) / (hi - lo)); }), qin = F(NY), riv = c.river && (c.src || []).some(s => s.water > 0) ? fsm3RiverSet(c.river, c.src, share, NX, NY, dx, dy) : null, Rw = F(riv ? N : 0), flow = riv ? [] : null, sweeps = opt.sweeps || FSM3_SWEEPS;
  if (riv) { if (!(riv.B > 0 && riv.q0 > 0 && riv.m >= 1 && riv.Kw.length === K && riv.Kw.every(v => v >= 0))) bad('river'); if (riv.B < 2 * Math.max(dx, NY > 1 ? dy : 0)) bad('the channel belt must be at least two cells wide'); fsm3River(riv, h, c.E(0), 4 * (NX + NY)); flow.push(Float32Array.from(riv.q)); }
  const water = (E, n) => { fsm3River(riv, h, E, n); let mx = 0; for (let a = 0; a < N; a++) { Rw[a] = (riv.q[a] / riv.q0) ** riv.m * 0.5 * (1 + Math.tanh((h[a] - E) / c.delta)); if (Rw[a] > mx) mx = Rw[a]; } return mx * riv.Kmax; };
  const inflow = tt => { qin.fill(0); (c.src || []).forEach((s, q) => { const Q = s.Q(tt); if (!(Q >= 0)) bad('source flux'); for (let j = 0; j < NY; j++) qin[j] += Q * share[q][j] / dy; }); };   // m2/yr per row
  const colSum = (a, l) => { let s = 0; const q = a * NL + l; for (let k = 0; k < K; k++) s += lay[k][q]; return s; };
  const surfaceComp = a => {   // composition of the top ha metres
    while (top[a] > 0 && colSum(a, top[a]) < 1e-12) top[a]--; acc.fill(0); let rem = c.ha, tot = 0;
    for (let l = top[a]; l >= 0 && rem > 1e-15; l--) { const th = colSum(a, l); if (th <= 0) continue; const f = Math.min(1, rem / th), q = a * NL + l; for (let k = 0; k < K; k++) acc[k] += lay[k][q] * f; rem -= th * f; tot += th * f; }
    for (let k = 0; k < K; k++) phi[a * K + k] = tot > 0 ? acc[k] / tot : c.c0[k];
  };
  const mixable = c.lith.map((_, k) => rock.zc[k] !== 0), mixLayer = a => {   // as in the section: once per output step
    let lb = 0, tot = 0; acc.fill(0); for (let k = 0; k < K; k++) if (mixable[k]) lb = Math.max(lb, hb[k][a]);
    for (let pass = 0; pass < 2; pass++) { let rem = c.ha; if (pass && !(tot > 1e-12)) return;
      for (let l = top[a]; l > lb && rem > 1e-15; l--) { const q = a * NL + l, th = colSum(a, l); if (th <= 0) continue; const f = Math.min(1, rem / th); rem -= th * f; let m = 0;
        for (let k = 0; k < K; k++) if (mixable[k]) { if (pass) m += lay[k][q]; else { acc[k] += lay[k][q] * f; tot += lay[k][q] * f; } }
        if (pass) for (let k = 0; k < K; k++) if (mixable[k]) { const v = lay[k][q] * (1 - f) + m * f * acc[k] / tot; lay[k][q] = v > 1e-30 ? v : 0; } } }
  };
  const energy = E => {
    if (tab) fsm3Waves(tab, h, E, ex, sq);
    for (let a = 0; a < N; a++) en[a] = h[a] < E && zb > 0 ? ex[a] * fsmWave(E - h[a], zb) : 0;
  };
  const diffus = E => { let mx = 0; for (let a = 0; a < N; a++) { const w = 0.5 * (1 + Math.tanh((h[a] - E) / c.delta)), dp = Math.max(E - h[a], 0), f = zb > 0 ? ex[a] * fsmWave(E - h[a], zb) : 0; let d0 = 0, fade = 1; for (let k = 0; k < K; k++) { const P = c.lith[k]; if (P.d0 !== d0) { d0 = P.d0; fade = Math.exp(-dp / d0); } const v = P.Kc * w + (P.Km * fade + (P.Kw || 0) * f) * (1 - w); D[k][a] = v; if (v > mx) mx = v; } } return mx; };
  const driftMax = () => { let m = 0; for (let a = 0; a < N; a++) m = Math.max(m, Math.abs(sq.x[a]), Math.abs(sq.y[a])); return m; };   // the drift turns the coast that turns it: a diffusion of coefficient 2 q/slope along the coast, lagged, hence dt < 0.5 dy^2/(2 q/s0) in ms
  const currents = (E, dt, lt) => {   // split from the transport (first order in dt)
    const xc = Array.from(y, (_, j) => fsm3Core(h, E, cur.depth, NX, j, dx)); for (let k = 0; k < K; k++) load[k] = cur.S[k] * c.Ly;
    for (let j = 0; j < NY; j++) { if (xc[j] < 0) continue; const p = j && xc[j - 1] >= 0 ? j - 1 : j, u = j < NY - 1 && xc[j + 1] >= 0 ? j + 1 : j, sl = u > p ? (xc[u] - xc[p]) / ((u - p) * dy) : 0, cs = 1 / Math.sqrt(1 + sl * sl);   // cs: cosine of the angle between the contour and y
      for (let k = 0; k < K; k++) { let sw = 0, sc = 0, er = 0;
        for (let i = 0; i < NX; i++) { const a = i + NX * j; wr[i] = 0; if (h[a] >= E) continue; const d = (x[i] - xc[j]) * cs, v = cur.U * Math.exp(-((d / cur.half) ** 2)), tau = FSM3_RHO * cur.Cd * v * v, q = Math.exp(-((d / (FSM3_CLOUD * cur.half)) ** 2)); sc += q; if (tau < cur.td[k]) { wr[i] = (1 - tau / cur.td[k]) * q * (d < 0 ? 1 - cur.side : 1); sw += wr[i]; }
          let need = cur.M * Math.min(1, Math.max(0, tau / cur.te[k] - 1)) * dt; if (need > 0) { const want = need; let rem = c.ha; for (let l = Math.max(top[a], lt); l > hb[k][a] && need > 0 && rem > 0; l--) { const m = a * NL + l, th = colSum(a, l), tk = Math.min(need, lay[k][m]); lay[k][m] -= tk; need -= tk; rem -= th; } const e = want - need; h[a] -= e; loose[k][a] -= e; er += e; } }
        const lay_ = sw > 0 ? load[k] * (1 - Math.exp(-dy / cs / cur.La * sw / sc)) : 0; load[k] += er * area / dt - lay_; curV[k] += lay_ * dt - er * area;
        if (lay_ > 0) for (let i = 0; i < NX; i++) if (wr[i] > 0) { const a = i + NX * j, e = lay_ * wr[i] / sw * dt / area; lay[k][a * NL + lt] += e; loose[k][a] += e; h[a] += e; if (top[a] < lt) top[a] = lt; if (e / dt > rate) rate = e / dt; }
      } }
  };
  const ft = fsmFaceTab(c, zb); snap(); const V0 = lay.map(a => { let s = 0; for (let q = 0; q < a.length; q++) s += a[q]; return s * area; }), every = opt.every || nt;
  if (opt.frame) opt.frame({ n: 0, t: 0, h, lay, NL, top, ex });
  for (let n = 0; n < nt; n++) {
    { inflow(t); for (let j = 0; j < NY; j++) rate = Math.max(rate, qin[j] / dx); if (cur) rate = Math.max(rate, cur.M); } energy(c.E(t)); const Dmax = diffus(c.E(t)) + (riv ? water(c.E(t), 0) : 0), mw = riv ? Math.ceil((n ? rateH : rate) * dtOut / (opt.wlag || FSM3_WLAG)) : 1;
    const m0 = Math.max(1, Math.ceil(Dmax * dtOut / Math.min(dx, NY > 1 ? dy : dx) ** 2 / FSM_LAGMAX)), mc = Math.ceil(rate * dtOut / ((opt.compFrac || FSM3_COMPFRAC) * c.ha)), ms = shore ? Math.ceil(dtOut * driftMax() * shore.f * Math.max(1 / (Math.min(dx, dy) * c.ha), 2 / FSM3_S0 / (0.5 * dy * dy))) : 1, mp = c.prod ? Math.ceil(0.5 * c.prod.gm * c.prod.k * dtOut / FSM_PRODLAG) : 1, m = Math.min(FSM_MAXSUB, Math.max(m0, mc, mp, ms, mw)); if (Math.max(mc, ms) > FSM_MAXSUB) capped = true;   // same rules as the section. The input flux counts in the rate, not only the change of the surface: a cell that sediment only crosses renews its active layer too (without it the composition oscillates, 19 m of error on the test delta)
    subs = Math.max(subs, m); const dt = dtOut / m, lt = n + 1; rate = 0; rateH = 0;
    for (let k = 0; k < K; k++) { const L = lay[k], H = hb[k]; for (let a = 0; a < N; a++) { let v = 0; for (let l = top[a]; l > H[a]; l--) v += L[a * NL + l]; loose[k][a] = v; } }   // loose stock, summed afresh once per output step, then followed
    for (let sub = 0; sub < m; sub++) {
      const t1 = t + dt, E0 = c.E(t), fin = c.fin(t1); inflow(t1);
      if (c.diss) for (let a = 0; a < N; a++) if (h[a] > E0) {
        surfaceComp(a); let room = h[a] - E0;
        for (const kd of dissL) { let need = Math.min(c.diss.R * dt * phi[a * K + kd], room); const want = need; for (let l = top[a]; l >= 0 && need > 0; l--) { const q = a * NL + l, tk = Math.min(need, lay[kd][q]); if (l > hb[kd][a]) loose[kd][a] -= tk; lay[kd][q] -= tk; need -= tk; } h[a] -= want - need; room -= want - need; dissK[kd] += (want - need) * area; }
      }
      if (cur) currents(E0, dt, lt);
      if (riv) water(E0, sweeps);
      energy(E0);
      for (let a = 0; a < N; a++) {
        surfaceComp(a); if (sub === 0) mixLayer(a); if (!c.prod) continue; const dp = E0 - h[a]; pr[a] = dp > 0 ? Math.min(fsmProdRate(dp, c.prod) * (mix ? mix.calm + (1 - mix.calm) * en[a] : 1) * dt, dp) : 0;
        if (mix) { const w = fsmCarbMix(en[a], mix); for (let j = 0; j < 3; j++) pk[mix.lith[j]][a] = pr[a] * w[j]; } else pk[c.prod.lith][a] = pr[a];
      }
      diffus(E0); hOld.set(h);
      for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { sdt[a] = c.s(x[i], y[j], t1) * dt; cumS[a] += sdt[a]; }
      for (let k = 0; k < K; k++) { const L = lay[k], H = hb[k]; for (let a = 0; a < N; a++) {
        const b0 = a * NL; 
        const want = rock.W[k] * dt * phi[a * K + k] * (hOld[a] > E0 ? 1 : zb > 0 ? ex[a] * fsmWave(E0 - hOld[a], zb) : 0); let deep = 0; for (let l = H[a]; l >= 0 && deep < want; l--) deep += L[b0 + l]; av[k][a] = Math.max(0, loose[k][a]) + Math.min(want, deep); dS[k][a] = 0;
      } }
      // face coefficients (mean of D over the altitudes crossed) and the largest explicit step that keeps the surface a mean of its neighbours
      let sm = 0;
      for (let k = 0; k < K; k++) { const d = D[k], X = Gx[k], Y = Gy[k];
        const P = c.lith[k], fc = (p, q) => fsmFaceD(ft, k, P, hOld[p] - E0, hOld[q] - E0, ex[p], ex[q], d[p], d[q]);
        for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) { const b = i + NX * j; X[b] = fc(b - 1, b); }
        for (let b = NX; b < N; b++) Y[b] = fc(b - NX, b);
        if (riv) { const kw = riv.Kw[k]; for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) { const b = i + NX * j; X[b] += kw * (hOld[b - 1] > hOld[b] ? Rw[b - 1] : Rw[b]); } for (let b = NX; b < N; b++) Y[b] += kw * (hOld[b - NX] > hOld[b] ? Rw[b - NX] : Rw[b]); } }   // rivers: value of the higher cell, a mean would choke the river at its mouth
      if (shore) { const fx = shore.f / dx, fy = shore.f / dy; for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { Jx[a] = i ? 0.5 * (sq.x[a - 1] + sq.x[a]) * fx : 0; Jy[a] = (j ? 0.5 * (sq.y[a - NX] + sq.y[a]) : sq.y[a]) * fy; if (j === NY - 1) Jy[a + NX] = sq.y[a] * fy; } }
      const ixx = 1 / (dx * dx), iyy = 1 / (dy * dy), eff = (G, f, u, v) => { let p = 0, q = 0; for (let k = 0; k < K; k++) { p += G[k][f] * phi[u * K + k]; q += G[k][f] * phi[v * K + k]; } return Math.max(p, q); };
      for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { const v = ((i ? eff(Gx, a, a - 1, a) : 0) + (i < NX - 1 ? eff(Gx, a + 1, a, a + 1) : 0)) * ixx + ((j ? eff(Gy, a, a - NX, a) : 0) + (j < NY - 1 ? eff(Gy, a + NX, a, a + NX) : 0)) * iyy; if (v > sm) sm = v; }
      const mi = Math.max(1, Math.ceil(dt * sm / 0.9), Math.ceil(Math.max(NX, NY) / m))   // at least enough steps for sediment to cross the map in one output step: one step moves it by one cell, and a deposit that turns to rock at once (zc = 0) could not travel otherwise
        , di = dt / mi, cx = di * ixx, cy = di * iyy; inner += mi;
      h.fill(0);   // h holds the change of the surface during the lagged step
      const gs = 1 / mi;   // input, subsidence and production spread evenly over the explicit steps
      for (let j = 0; j < NY; j++) for (let k = 0; k < K; k++) src[k][j] = qin[j] * fin[k] * di / dx;
      for (let k = 0; k < K; k++) { const f = ph[k]; for (let a = 0; a < N; a++) f[a] = phi[a * K + k]; }
      for (let it = 0; it < mi; it++) {
        fsm3Drop(NX, N, hOld, h, sx, sy, cx, cy, pr, sdt, gs);
        for (let k = 0; k < K; k++) {
          const to = k === kr ? kg : k;   // what leaves the reef arrives as grains (kg)
          fsm3Share(NX, N, Gx[k], Gy[k], sx, sy, ph[k], av[k], dS[k], pk[k], gs * (it + 1), g, o3, isS[k] ? Jx : null, Jy, di);
          const v = fsm3Move(NX, N, Gx[k], Gy[k], sx, sy, g, o3, dS[k], dS[to], h, isS[k] ? Jx : null, Jy, di, lat); if (k === kr) brkV += v * area; latV[k] += lat[0] * area; lat[0] = 0;
          const s = dS[k], q = src[k]; for (let j = 0; j < NY; j++) { s[NX * j] += q[j]; h[NX * j] += q[j]; }
        }
      }
      for (let k = 0; k < K; k++) { let s = 0; for (let j = 0; j < NY; j++) s += qin[j]; inV[k] += s * fin[k] * dt * dy; if (c.prod) { let v = 0; for (let a = 0; a < N; a++) v += pk[k][a]; prodK[k] += v * area; } }
      for (let a = 0; a < N; a++) h[a] = hOld[a] - sdt[a];   // surface rebuilt from the balance of each sediment
      for (let k = 0; k < K; k++) { const L = lay[k], H = hb[k], P = pk[k], s = dS[k], Z = loose[k];
        for (let a = 0; a < N; a++) {
          const dep = s[a] + P[a]; h[a] += dep; const v = Math.abs(dep) / dt; if (v > rate) rate = v; const b0 = a * NL;
          if (dep > 0) { L[b0 + lt] += dep; Z[a] += dep; if (top[a] < lt) top[a] = lt; } else if (dep < 0) { let need = -dep; for (let l = Math.max(top[a], lt); l >= 0 && need > 0; l--) { const tk = Math.min(need, L[b0 + l]); L[b0 + l] -= tk; need -= tk; if (l <= H[a]) rockV += tk * area; else Z[a] -= tk; } if (need > 0) clampV[k] += need * area; }
        } }
      if (riv) for (let a = 0; a < N; a++) { const v = Math.abs(h[a] - hOld[a]) / dt; if (v > rateH) rateH = v; }
      t = t1;
    }
    t = (n + 1) * dtOut;
    for (let a = 0; a < N; a++) for (let k = 0; k < K; k++) { let over = 0; for (let l = n + 1; l > hb[k][a]; l--) { if (over >= rock.zc[k]) { hb[k][a] = l; break; } over += colSum(a, l); } }
    hist.push(Float32Array.from(h)); sunk.push(cumS[0]); snap(); if (riv) { water(c.E(t), 0); flow.push(Float32Array.from(riv.q)); }
    if (opt.frame && ((n + 1) % every === 0 || n + 1 === nt)) opt.frame({ n: n + 1, t, h, lay, NL, top, ex });
  }
  let massAbs = 0, hErr = 0, prodV = 0, dissV = 0, clamp = 0;
  for (let k = 0; k < K; k++) { let s = 0; const L = lay[k]; for (let q = 0; q < L.length; q++) s += L[q]; prodV += prodK[k]; dissV += dissK[k]; clamp += clampV[k]; massAbs = Math.max(massAbs, Math.abs(s * area - V0[k] - inV[k] - prodK[k] - clampV[k] - latV[k] - curV[k] + dissK[k] + (k === kr ? brkV : k === kg ? -brkV : 0))); }
  for (let a = 0; a < N; a++) { let s = 0; for (let l = 0; l < NL; l++) s += colSum(a, l); hErr = Math.max(hErr, Math.abs(h[a] - (h0[a] - c.Hs - cumS[a] + s))); }
  return { h, hist, sunk, surf, lay, NL, K, x, y, top, ex, hErr, massAbs, inV, latV, curV, prodV, dissV, rockV, brkV, clamp, substeps: subs, inner, capped, flow };
}
// Run described by plain numbers (JSON: saved, sent to the worker, replayed by a script) -> the functions the solver wants. Lengths m, times yr.
// f: {Lx, Ly, NX, NY, T, nt, delta, ha, Hs, relief: {shape: 'coast' | 'island', nodes [[m, m]], bend}, E: [[yr, m]], S: [[yr, m/yr]], src: [{y, w, Q}], fin, c0, lith, rock, waves, diss, prod}
// 'coast': the nodes are a profile from the coast to the open sea, shifted by bend * cos(2 pi y / Ly) (one bay, one headland). 'island': the nodes are distances to the centre of the map.
// relief.rough: {rms (m), len (m), seed}: small hills added to the initial relief, 60 waves of random direction and phase and of wavelength len to 4 len: the same relief on every grid. They break the symmetry (which side a river takes first), nothing else is random.
function fsm3Rough(f) {
  const r = f.relief.rough; if (!r || !(r.rms > 0)) return () => 0; let a = r.seed | 0; const rnd = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const w = Array.from({ length: 60 }, () => { const d = 2 * Math.PI * rnd(), k = 2 * Math.PI / (r.len * 4 ** rnd()); return [k * Math.cos(d), k * Math.sin(d), 2 * Math.PI * rnd()]; }), s = r.rms * Math.sqrt(2 / w.length); return (x, y) => { let v = 0; for (const q of w) v += Math.cos(q[0] * x + q[1] * y + q[2]); return s * v; };
}
function fsm3Conf(f) {
  const rg = fsm3Rough(f), z = fsmPwl(f.relief.nodes), E = fsmPwl(f.E), S = fsmPwl(f.S), b = f.relief.bend || 0, isl = f.relief.shape === 'island';
  return { ...f, h0: isl ? (x, y) => z(Math.hypot(x - f.Lx / 2, y - f.Ly / 2)) + rg(x, y) : (x, y) => z(Math.max(0, x - b * Math.cos(2 * Math.PI * y / f.Ly))) + rg(x, y), E, s: (x, y, t) => S(t), src: f.src.map(q => ({ y: q.y, w: q.w, Q: () => q.Q, water: q.water })), fin: () => f.fin };
}
return { fsm3Run, fsm3Conf, fsm3RiverSet, fsm3River, FSM3_SWEEPS, FSM3_WLAG, FSM3_EPS, FSM3_RHO, FSM3_CLOUD, fsm3WaveSet, fsm3Waves, FSM3_CERC, FSM3_SMAX, FSM3_S0 };
}
