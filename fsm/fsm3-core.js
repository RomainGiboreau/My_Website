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
// Surface at the end of the lagged step for the bed composition ph: W.z (change without the inputs' split), W.q = hOld + z
function fsm3Solve(W, NX, NY, Gx, Gy, ph, pk, src, sdt, cx, cy, hOld, Jx, Jy, isS, dt) {
  const N = NX * NY, K = Gx.length, { Cx, Cy, b, z, r, p, q, M, lim } = W;
  Cx.fill(0); Cy.fill(0);
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) {
    if (i) { const up = hOld[a - 1] > hOld[a] ? a - 1 : a; let v = 0; for (let k = 0; k < K; k++) v += Gx[k][a] * ph[k][up] * lim[k][up]; Cx[a] = v * cx; }
    if (j) { const up = hOld[a - NX] > hOld[a] ? a - NX : a; let v = 0; for (let k = 0; k < K; k++) v += Gy[k][a] * ph[k][up] * lim[k][up]; Cy[a] = v * cy; }
  }
  for (let a = 0; a < N; a++) { let s = -sdt[a]; for (let k = 0; k < K; k++) s += pk[k][a]; b[a] = s; M[a] = 1; }
  for (let k = 0; k < K; k++) for (let j = 0; j < NY; j++) b[NX * j] += src[k][j];
  if (Jx) for (let k = 0; k < K; k++) if (isS[k]) { const f = ph[k], L = lim[k], move = (from, to, v) => { v *= dt * f[from] * L[from]; b[from] -= v; b[to] += v; };   // the drift is explicit (bound of ms)
    for (let a = 0; a < N; a++) { const i = a % NX;
      if (i) move(Jx[a] > 0 ? a - 1 : a, Jx[a] > 0 ? a : a - 1, Math.abs(Jx[a]));
      if (a >= NX) move(Jy[a] > 0 ? a - NX : a, Jy[a] > 0 ? a : a - NX, Math.abs(Jy[a]));
      else b[a] += dt * f[a] * L[a] * Jy[a];
      if (a >= N - NX) b[a] -= dt * f[a] * L[a] * Jy[a + NX]; } }
  for (let a = 0; a < N; a++) {
    if (a % NX) { const c = Cx[a], f = c * (hOld[a - 1] - hOld[a]); b[a] += f; b[a - 1] -= f; M[a] += c; M[a - 1] += c; }
    if (a >= NX) { const c = Cy[a], f = c * (hOld[a - NX] - hOld[a]); b[a] += f; b[a - NX] -= f; M[a] += c; M[a - NX] += c; }
  }
  const mul = (u, o) => { o.set(u); for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { if (i) { const f = Cx[a] * (u[a] - u[a - 1]); o[a] += f; o[a - 1] -= f; } if (j) { const f = Cy[a] * (u[a] - u[a - NX]); o[a] += f; o[a - NX] -= f; } } };
  mul(z, q); let rz = 0, bb = 0; for (let a = 0; a < N; a++) { r[a] = b[a] - q[a]; p[a] = r[a] / M[a]; rz += r[a] * p[a]; bb += b[a] * b[a] / M[a]; }
  for (let it = 0; it < 200 && rz > 1e-8 * bb; it++) {   // relative residual 1e-4 in the norm of the preconditioner
    mul(p, q); let pq = 0; for (let a = 0; a < N; a++) pq += p[a] * q[a]; const al = rz / pq; let next = 0;
    for (let a = 0; a < N; a++) { z[a] += al * p[a]; r[a] -= al * q[a]; next += r[a] * r[a] / M[a]; }
    const be = next / rz; rz = next; for (let a = 0; a < N; a++) p[a] = r[a] / M[a] + be * p[a];
  }
  for (let a = 0; a < N; a++) q[a] = hOld[a] + z[a];
}
// Highest first: the fluxes go down the solved surface, so every supplier comes before its receiver. Insertion sort: the order of the step before is nearly right
function fsm3Order(order, q, N) { for (let n = 1; n < N; n++) { const a = order[n], v = q[a]; let m = n; while (m && q[order[m - 1]] < v) { order[m] = order[m - 1]; m--; } order[m] = a; } }
// Bed composition at the end of the lagged step (spec specs/2026-12-31-fsm-pas-rivieres.md). A river passes more sediment through a cell in one step than its active layer holds: with a frozen composition the bed overshoots its equilibrium, one way then the other (checkerboard).
// Balance of the active layer ha (Hirano) taken at the end of the step, all terms in m: I_k received, R_k = dt sum over the lower faces of D_k drop/size^2, e net deposit:
//   e >= 0: ph_k = (ha ph0_k + I_k)/(ha + R_k + e); e < 0: ph_k = ((ha - e) ph0_k + I_k)/(ha + R_k); e such that the shares add up to 1. Longshore drift left out (explicit, small per step).
// From the highest cell down the surface W.q, so that I_k is already the new flux of the suppliers.
function fsm3Bed(W, NX, NY, Gx, Gy, ph, av, pk, src, cx, cy, ha, first) {
  const N = NX * NY, K = Gx.length, { q, order, ph0, inK, R, num } = W;
  for (let k = 0; k < K; k++) { if (first) ph0[k].set(ph[k]); inK[k].set(pk[k]); for (let j = 0; j < NY; j++) inK[k][NX * j] += src[k][j]; }
  for (let n = 0; n < N; n++) {
    const a = order[n], i = a % NX, h = q[a], dl = i ? h - q[a - 1] : 0, dr = i < NX - 1 ? h - q[a + 1] : 0, dd = a >= NX ? h - q[a - NX] : 0, du = a < N - NX ? h - q[a + NX] : 0; let move = 0;
    for (let k = 0; k < K; k++) { let v = 0; if (dl > 0) v += Gx[k][a] * cx * dl; if (dr > 0) v += Gx[k][a + 1] * cx * dr; if (dd > 0) v += Gy[k][a] * cy * dd; if (du > 0) v += Gy[k][a + NX] * cy * du; R[k] = v; num[k] = ha * ph0[k][a] + inK[k][a]; move += v * ph0[k][a] + inK[k][a]; }
    if (move < 1e-3 * ha) for (let k = 0; k < K; k++) ph[k][a] = ph0[k][a];   // hardly anything moves: the bed keeps its composition
    else {
      let s = 0, s0 = 0, e = 0; for (let k = 0; k < K; k++) { s += num[k] / (ha + R[k]); s0 += ph0[k][a] / (ha + R[k]); }
      if (s < 1) { e = (1 - s) / s0; for (let k = 0; k < K; k++) ph[k][a] = (num[k] + e * ph0[k][a]) / (ha + R[k]); }
      else { for (let it = 0; it < 30; it++) { let f = -1, g = 0; for (let k = 0; k < K; k++) { const w = 1 / (ha + R[k] + e); f += num[k] * w; g += num[k] * w * w; } e += f / g; if (f < 1e-9) break; }   // Newton from below on a convex decreasing function: no overshoot
        for (let k = 0; k < K; k++) ph[k][a] = num[k] / (ha + R[k] + e); }
    }
    for (let k = 0; k < K; k++) { const o = R[k] * ph[k][a]; if (!(o > 0)) continue; const can = Math.max(0, av[k][a] + inK[k][a]), f = ph[k][a] * (o > can ? can / o : 1);
      if (dl > 0) inK[k][a - 1] += Gx[k][a] * cx * dl * f; if (dr > 0) inK[k][a + 1] += Gx[k][a + 1] * cx * dr * f; if (dd > 0) inK[k][a - NX] += Gy[k][a] * cy * dd * f; if (du > 0) inK[k][a + NX] += Gy[k][a + NX] * cy * du * f; }
  }
}
// Implicit transport of one lagged step (rivers only, spec section 57). The explicit steps are bound by the largest diffusivity of the map, which the rivers raise a hundredfold in a few cells.
// Backward Euler on the surface, coefficients and composition frozen as in the explicit steps: (I - dt div C grad) z = sources + div C grad h0, C = sum over the sediments of D x share x lim in the higher cell.
// Symmetric and positive: conjugate gradients, Jacobi preconditioner, started from the z of the step before. lim (share of its demand a cell could supply in the step before) keeps a cell short of sediment from being solved as if it could give all.
// The flux of each sediment is then taken from the solved surface, from the highest cell down, so that a cell never gives more than it holds plus what it has just received (same rule as fsm3Share). Balance exact per sediment.
// Returns what left the reef grains kr (m), as fsm3Move does.
function fsm3Implicit(W, NX, NY, Gx, Gy, ph, av, pk, src, sdt, cx, cy, hOld, dS, kr, kg, Jx, Jy, isS, dt, lat, ha) {   // lat[k]: what the longshore drift brings in through the sides y (m)
  const N = NX * NY, K = Gx.length, { Cx, Cy, b, z, r, p, q, M, order, lim } = W;
  for (let n = 0; n < FSM3_BEDIT; n++) { if (n) fsm3Solve(W, NX, NY, Gx, Gy, ph, pk, src, sdt, cx, cy, hOld, Jx, Jy, isS, dt); else for (let a = 0; a < N; a++) q[a] = hOld[a] + z[a]; fsm3Order(order, q, N); fsm3Bed(W, NX, NY, Gx, Gy, ph, av, pk, src, cx, cy, ha, !n); }
  fsm3Solve(W, NX, NY, Gx, Gy, ph, pk, src, sdt, cx, cy, hOld, Jx, Jy, isS, dt); fsm3Order(order, q, N);
  const { to, amt } = W; let br = 0;
  for (let k = 0; k < K; k++) { const X = Gx[k], Y = Gy[k], f = ph[k], s = dS[k], into = k === kr ? dS[kg] : s, A = av[k], P = pk[k], L = lim[k];
    for (let j = 0; j < NY; j++) s[NX * j] += src[k][j];
    for (let n = 0; n < N; n++) {
      const a = order[n], i = a % NX, h = q[a], drift = Jx && isS[k]; let m = 0, o = 0, d, v;
      if (drift) {   // through the sides y = 0 and y = Ly the drift goes on as in the cell (open coast): lat keeps the account
        const bot = a < NX ? dt * Jy[a] * f[a] * L[a] : 0, top = a >= N - NX ? -dt * Jy[a + NX] * f[a] * L[a] : 0;
        if (bot > 0) { s[a] += bot; lat[k] += bot; } if (top > 0) { s[a] += top; lat[k] += top; }
      }
      if (f[a] > 0) {
        if (i && (d = h - q[a - 1]) > 0 && (v = X[a] * cx * d * f[a]) > 0) { to[m] = a - 1; amt[m++] = v; o += v; }
        if (i < NX - 1 && (d = h - q[a + 1]) > 0 && (v = X[a + 1] * cx * d * f[a]) > 0) { to[m] = a + 1; amt[m++] = v; o += v; }
        if (a >= NX && (d = h - q[a - NX]) > 0 && (v = Y[a] * cy * d * f[a]) > 0) { to[m] = a - NX; amt[m++] = v; o += v; }
        if (a < N - NX && (d = h - q[a + NX]) > 0 && (v = Y[a + NX] * cy * d * f[a]) > 0) { to[m] = a + NX; amt[m++] = v; o += v; }
        if (drift) {
          const give = (t, w) => { if (w > 0) { to[m] = t; amt[m++] = w *= dt * f[a]; o += w; } };
          if (i) give(a - 1, -Jx[a]); if (i < NX - 1) give(a + 1, Jx[a + 1]);
          if (a >= NX) give(a - NX, -Jy[a]); else give(-1, -Jy[a]);
          if (a < N - NX) give(a + NX, Jy[a + NX]); else give(-1, Jy[a + NX]);
        }
      }
      if (o < 1e-30) { L[a] = 1; continue; }
      const can = Math.max(0, A[a] + s[a] + P[a]), g = o > can ? can / o : 1; L[a] = g;
      for (let e = 0; e < m; e++) { const w = amt[e] * g; s[a] -= w; if (to[e] < 0) lat[k] -= w; else { into[to[e]] += w; if (k === kr) br += w; } }
    }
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
  // Several swells (spec section 58): w.dirs = [[azimuth the waves come from (deg, 0 = north, 90 = east; x of the map is east, y north), strength relative to the strongest]]. Each direction is marched on the grid turned by
  // quarter turns so that its source side is +x (angle left: -45 to 45 degrees), and each cell keeps the largest of strength x exposure: a coast is built by the strongest swell that reaches it (assumption; a mean over the time would be lower). Same wave height and period for all. No drift with several swells.
  if (w.dirs) {
    const top = Math.max(...w.dirs.map(d => d[1])), sets = w.dirs.map(([az, strength]) => { const turn = ((Math.round((az - 90) / 90) % 4) + 4) % 4, angle = ((az - 90 - 90 * turn) % 360 + 540) % 360 - 180, odd = turn % 2, nx = odd ? NY : NX, ny = odd ? NX : NY;
      const map = new Int32Array(NX * NY); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const x = [i, j, NX - 1 - i, NX - 1 - j][turn], y = [j, NY - 1 - i, NY - 1 - j, i][turn]; map[i + nx * j] = x + NX * y; }
      return { map, share: strength / top, set: fsm3WaveSet({ ...w, dirs: null, angle }, nx, ny, odd ? dy : dx, odd ? dx : dy), h: new Float64Array(NX * NY), ex: new Float64Array(NX * NY) }; });
    return { dirs: sets, zb: sets[0].set.zb, w };
  }
  const t0 = fsmWaveTable({ ...w, angle: 0 }), t1 = fsmWaveTable({ ...w, angle: 30 }), n = NY > 1 ? Math.ceil(Math.tan(70 * Math.PI / 180) * dx / dy + 2 * FSM3_SPREAD * dx / (dy * dy)) : 1;
  return { w, zb: t0.zb, n, a: Math.exp(-dx / w.len), nu: FSM3_SPREAD * dx / n / (dy * dy), zr: w.H0 / 0.78, F0: t0.F0 * Math.cos(w.angle * Math.PI / 180), E0: t0.E0, s0: Math.sin(w.angle * Math.PI / 180), cg: t0.G, ub: t0.ib, cr: z => 2 * t1.sin(z), NX, NY, dx, dy };   // cr = c/c0; ub: friction length of the table at normal incidence
}
// fills ex (exposure 0-1) and, if q is given, q.x and q.y (m2/yr, potential drift of a floor of sand)
function fsm3Waves(W, h, E, ex, q) {
  if (W.dirs) {
    if (q) throw new Error('Longshore drift needs one wave direction');
    ex.fill(0); for (const d of W.dirs) { const m = d.map; for (let a = 0; a < m.length; a++) d.h[a] = h[m[a]]; fsm3Waves(d.set, d.h, E, d.ex); for (let a = 0; a < m.length; a++) ex[m[a]] = Math.max(ex[m[a]], d.share * d.ex[a]); }
    return;
  }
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
// Sorting by suspension (spec section 56). A sediment with a settling length L (m) travels in suspension: its load goes down the surface, on land and under water, from each cell to its lower neighbours
// (share: drop x width of the face / distance, as for the water) and leaves behind the share 1 - exp(-ds / L) at every cell crossed, ds the length of the step. L = u h / ws (flow velocity, depth, settling velocity).
// Cells are taken from the highest to the lowest: one pass, exact balance. A cell with no lower neighbour keeps what reaches it. Under the sea a cell takes no more than its water depth. load (m3/yr) is used up, dep receives it.
// Discretisation: four neighbours, so a path at 45 degrees is counted sqrt(2) too long; explicit in time (the surface of the sub-step before).
function fsm3Suspend(NX, N, h, E, dx, dy, dt, L, order, load, dep) {
  const NY = N / NX, area = dx * dy, wx = dy / dx, wy = dx / dy, to = [0, 0, 0, 0], w = [0, 0, 0, 0];
  for (let n = 0; n < N; n++) {
    const a = order[n], q = load[a]; if (!(q > 0)) continue; load[a] = 0; const i = a % NX, j = (a - i) / NX, z = h[a]; let m = 0, s = 0, ds = 0;
    const low = (b, k, d) => { if (h[b] < z) { to[m] = b; w[m] = (z - h[b]) * k; s += w[m]; ds += w[m] * d; m++; } };
    if (i) low(a - 1, wx, dx); if (i < NX - 1) low(a + 1, wx, dx); if (j) low(a - NX, wy, dy); if (j < NY - 1) low(a + NX, wy, dy);
    if (!m) { dep[a] += q; continue; }
    let d = q * -Math.expm1(-ds / s / L); if (z < E) d = Math.min(d, (E - z) * area / dt); dep[a] += d;
    for (let p = 0; p < m; p++) load[to[p]] += (q - d) * w[p] / s;
  }
}
// Rivers (spec section 28). Water enters with the sediment of a source (src.water, m3/s) and runs down the relief; where it runs, each sediment gets an extra diffusivity Kw (q/q0)^m, q: specific discharge (m2/s), on land only. Same form as Armitage 2019
// (Earth Surf. Dynam. 7, 67-75, eq. 1: kappa + c q^n, n = 1.5). With m > 1 two flows carry less than one flow with the same water: the water digs its own way and gathers. This gain grows without limit towards short waves, so the law alone gives channels one cell wide on any grid.
// The width is therefore an input, B: the discharge used by the law is the average of the discharge over a Gaussian of equivalent width B (sigma = B/sqrt(2 pi)). What is drawn is a channel belt of width B, not a channel; B must cover about three cells.
// Water level: v = max(h, sea, lowest neighbour + 1 mm), hence a slope towards an outlet everywhere, lakes included. Water leaves a cell through its lower faces in proportion to slope x width of the face (4 faces: the discharge vector is along the gradient). The sea takes it.
// Both are solved exactly at every lagged step (spec specs/2026-12-31-fsm-rivieres-pente.md): the local sweeps used before raised a hollow by 1 mm at a time and lost the water that entered it. The graphics card has no such ordering: rivers run on the processor. Nothing here is drawn at random: an avulsion is the water finding a lower way.
const FSM3_WLAG = 0.25;   // largest change of the surface (m) in a lagged step with rivers, within FSM_MAXSUB: a rule of accuracy, not of stability, so reaching the cap is not reported (0.03 to 0.25 m: same size and pace, spec)
const FSM3_IMPLICIT = 24;   // rivers: the implicit step replaces the explicit ones when more than this many are needed in a lagged step (one implicit step costs about as much as 8 explicit ones; 24 leaves the single-river example of the page exactly as before)
const FSM3_BEDIT = 2;   // solves of the bed composition per implicit step: 1 leaves the checkerboard, 3 changes nothing more (spec)
const FSM3_EPS = 1e-3, FSM3_YR = 31557600;   // m; s per yr
function fsm3RiverSet(r, src, share, NX, NY, dx, dy) {
  const N = NX * NY, sg = r.B / Math.sqrt(2 * Math.PI), ker = d => { const n = Math.min(64, Math.ceil(3 * sg / d)), k = Float64Array.from({ length: n + 1 }, (_, i) => Math.exp(-0.5 * (i * d / sg) ** 2)); let s = k[0]; for (let i = 1; i <= n; i++) s += 2 * k[i]; return k.map(v => v / s); };
  const inQ = new Float64Array(NY); let tot = 0; src.forEach((s, q) => { const w = s.water || 0; tot += w; for (let j = 0; j < NY; j++) inQ[j] += w * share[q][j]; });
  return { ...r, NX, NY, dx, dy, inQ, tot, cap: tot / r.B, kx: ker(dx), ky: ker(dy), v: new Float64Array(N), Q: new Float64Array(N), heap: new Int32Array(N), order: new Int32Array(N), seen: new Uint8Array(N), qx: new Float64Array(N), q: new Float64Array(N), Kmax: Math.max(...r.Kw) };
}
// Water on the surface h, then R.q: discharge of the belt (m2/s). R.Q: water that crosses each cell (m3/s)
function fsm3River(R, h, E) {
  const { NX, NY, dx, dy, inQ } = R, N = NX * NY;
  const wx = dy / dx, wy = dx / dy, out = new Float64Array(N), { v, Q, heap, order } = R, seen = R.seen; seen.fill(0);
  // level: flood from the sea with a priority queue (Barnes et al. 2014, with a step of 1 mm); without sea, from the lowest cell
  let len = 0, done = 0; const push = (a, z) => { v[a] = z; seen[a] = 1; let i = len++; while (i) { const p = (i - 1) >> 1; if (v[heap[p]] <= z) break; heap[i] = heap[p]; i = p; } heap[i] = a; };
  let low = 0; for (let a = 0; a < N; a++) { Q[a] = 0; if (h[a] < h[low]) low = a; if (h[a] < E) push(a, E); } if (!len) push(low, h[low]);
  while (len) {
    const a = heap[0], last = heap[--len], z = v[last]; for (let i = 0; len;) { let c = 2 * i + 1; if (c >= len) { heap[i] = last; break; } if (c + 1 < len && v[heap[c + 1]] < v[heap[c]]) c++; if (v[heap[c]] >= z) { heap[i] = last; break; } heap[i] = heap[c]; i = c; }
    order[done++] = a; const i = a % NX, w = v[a] + FSM3_EPS;
    if (i && !seen[a - 1]) push(a - 1, Math.max(h[a - 1], w)); if (i < NX - 1 && !seen[a + 1]) push(a + 1, Math.max(h[a + 1], w)); if (a >= NX && !seen[a - NX]) push(a - NX, Math.max(h[a - NX], w)); if (a < N - NX && !seen[a + NX]) push(a + NX, Math.max(h[a + NX], w));
  }
  // discharge, from the highest cell down: every supplier comes before its receivers. Nothing leaves the sea
  for (let j = 0; j < NY; j++) Q[NX * j] += inQ[j];
  for (let n = N - 1; n >= 0; n--) {
    const a = order[n], q = Q[a], z = v[a], i = a % NX; if (!(q > 0) || h[a] < E) continue;
    const l = i ? Math.max(0, z - v[a - 1]) * wx : 0, r = i < NX - 1 ? Math.max(0, z - v[a + 1]) * wx : 0, d = a >= NX ? Math.max(0, z - v[a - NX]) * wy : 0, u = a < N - NX ? Math.max(0, z - v[a + NX]) * wy : 0, s = l + r + d + u; if (!(s > 0)) continue;
    if (l) Q[a - 1] += q * l / s; if (r) Q[a + 1] += q * r / s; if (d) Q[a - NX] += q * d / s; if (u) Q[a + NX] += q * u / s;
  }
  // specific discharge from the water crossing the cell and the direction of its slope, then average over the belt (mirror at the sides)
  const T = R.qx, q = R.q, kx = R.kx, ky = R.ky, mir = (i, n) => { while (i < 0 || i >= n) i = i < 0 ? -1 - i : 2 * n - 1 - i; return i; };
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { const gx = Math.max(0, i ? v[a] - v[a - 1] : 0, i < NX - 1 ? v[a] - v[a + 1] : 0) / dx, gy = Math.max(0, j ? v[a] - v[a - NX] : 0, j < NY - 1 ? v[a] - v[a + NX] : 0) / dy, s = gx * dy + gy * dx; out[a] = h[a] < E ? Q[a] / dy : s > 0 ? Q[a] * Math.hypot(gx, gy) / s : 0; }
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { let s = kx[0] * out[a]; for (let k = 1; k < kx.length; k++) s += kx[k] * (out[j * NX + mir(i - k, NX)] + out[j * NX + mir(i + k, NX)]); T[a] = s; }
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { let s = ky[0] * T[a]; for (let k = 1; k < ky.length; k++) s += ky[k] * (T[mir(j - k, NY) * NX + i] + T[mir(j + k, NY) * NX + i]); q[a] = Math.min(s, R.cap); }
}
// Drainage for rain and incision (spec section 46). Priority-flood (Barnes et al. 2014) from the sea and, if open, from the edges; D8 receiver = steepest drop, on the filled surface, among the cells already flooded (hence no cycle).
// Returns order (from the outlets upstream), rec (-1: outlet), fill (level of the water in the depressions, m).
function fsm3Drain(h, E, NX, NY, dx, dy, open) {
  const N = NX * NY, fill = new Float64Array(N), rec = new Int32Array(N).fill(-1), seen = new Uint8Array(N), done = new Uint8Array(N), held = new Uint8Array(N), order = new Int32Array(N), heap = [];
  const push = (a, v) => { seen[a] = 1; fill[a] = v; let i = heap.length; heap.push(a); while (i) { const p = (i - 1) >> 1; if (fill[heap[p]] <= v) break; heap[i] = heap[p]; i = p; } heap[i] = a; };
  const pop = () => { const top = heap[0], last = heap.pop(), n = heap.length; if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && fill[heap[c + 1]] < fill[heap[c]]) c++; if (fill[heap[c]] >= fill[last]) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return top; };
  for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) if (h[a] < E || (open && (!i || !j || i === NX - 1 || j === NY - 1))) { push(a, h[a]); if (open === 'fixed' && h[a] >= E) held[a] = 1; }
  if (!heap.length) { let low = 0; for (let a = 1; a < N; a++) if (h[a] < h[low]) low = a; push(low, h[low]); }   // closed and dry: the lowest cell is the sink
  for (let n = 0; n < N; n++) {
    const a = pop(), i = a % NX, j = (a - i) / NX; order[n] = a; done[a] = 1; let best = -1, slope = -1;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const p = i + di, q = j + dj; if ((!di && !dj) || p < 0 || q < 0 || p >= NX || q >= NY) continue; const b = p + NX * q;
      if (done[b]) { const s = (fill[a] - fill[b]) / Math.hypot(di * dx, dj * dy); if (s > slope) { slope = s; best = b; } }
      else if (!seen[b]) push(b, Math.max(h[b], fill[a])); }
    rec[a] = held[a] ? -1 : best;
  }
  return { order, rec, fill };
}
// Flexure (spec section 47): deflection w (m, down) of an elastic plate on the mantle under the load q (Pa), D laplacian^2 w + rhoM g w = q. Exact for each cosine of the map (mirror at the four sides).
// Te: elastic thickness (m; 0 = local isostasy), Young modulus 70 GPa, Poisson ratio 0.25, mantle 3300 kg/m3 (usual textbook values: Turcotte & Schubert).
function fsm3Flex(q, NX, NY, dx, dy, Te) {
  const D = 70e9 * Te ** 3 / (12 * (1 - 0.25 ** 2)), N = NX * NY, basis = n => Array.from({ length: n }, (_, m) => Float64Array.from({ length: n }, (_, i) => Math.cos(Math.PI * m * (i + 0.5) / n))), bx = basis(NX), by = basis(NY), A = new Float64Array(N), B = new Float64Array(N), w = new Float64Array(N);
  for (let j = 0; j < NY; j++) for (let m = 0; m < NX; m++) { let v = 0; for (let i = 0; i < NX; i++) v += q[i + NX * j] * bx[m][i]; A[m + NX * j] = v * (m ? 2 : 1) / NX; }
  for (let l = 0; l < NY; l++) for (let m = 0; m < NX; m++) { let v = 0; for (let j = 0; j < NY; j++) v += A[m + NX * j] * by[l][j]; const k2 = (Math.PI * m / (NX * dx)) ** 2 + (Math.PI * l / (NY * dy)) ** 2; B[m + NX * l] = v * (l ? 2 : 1) / NY / (3300 * 9.81 + D * k2 * k2); }
  for (let j = 0; j < NY; j++) for (let m = 0; m < NX; m++) { let v = 0; for (let l = 0; l < NY; l++) v += B[m + NX * l] * by[l][j]; A[m + NX * j] = v; }
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { let v = 0; for (let m = 0; m < NX; m++) v += A[m + NX * j] * bx[m][i]; w[i + NX * j] = v; }
  return w;
}
// c: {Lx, Ly, NX, NY, T, nt, h0(x, y), E(t), s(x, y, t), src: [{y, w, Q(t)}] (m, m, m3/yr; box of width w centred at y, cut at the sides, the whole Q always enters), fin(t), lith, delta, ha, Hs, c0, rock, zb | waves, diss, prod, shore: {f (share of the potential longshore drift), lith (sediments it moves)}, current (see fsm3Core), river: {Kw (m2/yr per sediment at the discharge q0), q0 (m2/s), m, B (m)}, with src.water (m3/s), rain: {P (m/yr, or t -> m/yr), Ke (yr^(m-1) m^(1-3m)), m, open (the edges drain out; 'fixed': they also keep their altitude, base level), dt (yr, longest step), ds (m, spacing of the drainage grid; 0: the cells of the model)}, flex: {Te (m), rho (kg/m3 of the sediment with its pore water or air, default 2300)}}
// opt: {frame(f): called at t = 0 and every `every` output steps with {n, t, h, lay, NL, top, ex}; every; compFrac}
// Returns {h, hist (surface at the end of each output step, Float32, [step][cell]), sunk (subsidence since the start, m, first cell), surf (composition of the active layer, 0-255, [step][cell*K + k]), lay (lay[k][cell*NL + l], l = 0 rock, l = n + 1 step n), NL, K, x, y, hErr (m), massAbs (m3), inV, prodV, dissV, rockV, brkV, clamp, substeps, inner (explicit steps in all), capped}.
function fsm3Run(c, opt) {
  opt = opt || {}; const NX = c.NX, NY = c.NY, N = NX * NY, K = c.lith.length, bad = m => { throw new Error('FSM 3D input: ' + m); };
  if (!(NX >= 3 && NY >= 1 && Number.isInteger(NX) && Number.isInteger(NY))) bad('NX >= 3 and NY >= 1 cells'); if (!c.rock) bad('rock is required'); if (!(c.Ly > 0)) bad('Ly must be > 0');
  fsmLithoCheck({ ...c, L: c.Lx, N: NX, Q: () => 0, s: () => 0, h0: () => 0 });
  // suspended sediments do not enter the grid at the coast with the others: fsm3Suspend carries them
  const so = c.sort || null, finAll = c.fin; if (so) c = { ...c, fin: tt => finAll(tt).map((v, k) => (so.L[k] > 0 ? 0 : v)) };
  const nt = c.nt, dx = c.Lx / NX, dy = c.Ly / NY, area = dx * dy, dtOut = c.T / nt, NL = nt + 1;
  const F = n => new Float64Array(n), many = n => Array.from({ length: K }, () => F(n)), x = F(NX), y = F(NY), h = F(N), h0 = F(N), cumS = F(N), top = new Int32Array(N), lay = many(N * NL);
  for (let i = 0; i < NX; i++) x[i] = (i + 0.5) * dx; for (let j = 0; j < NY; j++) y[j] = (j + 0.5) * dy;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = i + NX * j; h[a] = h0[a] = c.h0(x[i], y[j]); if (!isFinite(h[a])) bad('initial relief'); for (let k = 0; k < K; k++) lay[k][a * NL] = c.Hs * c.c0[k]; }
  const tab = c.waves ? fsm3WaveSet(c.waves, NX, NY, dx, dy) : null, shore = tab && c.shore && c.shore.f > 0 ? c.shore : null, sq = shore ? { x: F(N), y: F(N) } : null, Jx = F(shore ? N + NX : 0), Jy = F(shore ? N + NX : 0), isS = c.lith.map((_, k) => !!shore && shore.lith.includes(k)), cur = c.current || null, curV = F(K), load = F(K), wr = F(NX), cl = F(NX), latV = F(K), lat = F(1), zb = tab ? tab.zb : c.zb || 0, rock = c.rock, mix = c.prod ? c.prod.mix : null, kr = mix ? mix.lith[2] : -1, kg = mix ? mix.lith[1] : -1, dissL = c.diss ? [].concat(c.diss.lith) : [];
  const hOld = F(N), sdt = F(N), pr = F(N), ex = F(N).fill(1), en = F(N), phi = F(N * K), D = many(N), av = many(N), loose = many(N), dS = many(N), g = F(N + NX), o3 = F(N), ph = many(N), src = many(NY), sx = F(N + NX), sy = F(N + NX), pk = many(N), hb = Array.from({ length: K }, () => new Int32Array(N)), acc = F(K);
  const Gx = many(N + NX), Gy = many(N + NX), hist = [Float32Array.from(h)], sunk = [0], surf = [], snap = () => { const o = new Uint8Array(N * K); for (let a = 0; a < N; a++) { surfaceComp(a); for (let k = 0; k < K; k++) o[a * K + k] = Math.round(255 * phi[a * K + k]); } surf.push(o); };   // Gx[k][a]: mean of D over the face between a - 1 and a (0 on the edge); Gy: between a - NX and a
  const inV = F(K), prodK = F(K), dissK = F(K), denK = F(K), clampV = F(K); let rockV = 0, brkV = 0, subs = 0, rate = 0, rateH = 0, capped = false, t = 0, inner = 0;
  // share of each source that enters through the row j (sum = 1), exact overlap of the box with the row
  const share = (c.src || []).map(s => { const lo = Math.max(0, s.y - s.w / 2), hi = Math.min(c.Ly, s.y + s.w / 2); if (!(hi > lo)) bad('a source lies outside the map'); return Float64Array.from(y, v => Math.max(0, Math.min(hi, v + dy / 2) - Math.max(lo, v - dy / 2)) / (hi - lo)); }), qin = F(NY), riv = c.river && (c.src || []).some(s => s.water > 0) ? fsm3RiverSet(c.river, c.src, share, NX, NY, dx, dy) : null, Rw = F(riv ? N : 0), flow = riv ? [] : null;
  if (riv) { if (!(riv.B > 0 && riv.q0 > 0 && riv.m >= 1 && riv.Kw.length === K && riv.Kw.every(v => v >= 0))) bad('river'); if (riv.B < 2 * Math.max(dx, NY > 1 ? dy : 0)) bad('the channel belt must be at least two cells wide'); fsm3River(riv, h, c.E(0)); flow.push(Float32Array.from(riv.q)); }
  const water = E => { fsm3River(riv, h, E); let mx = 0; for (let a = 0; a < N; a++) { Rw[a] = (riv.q[a] / riv.q0) ** riv.m * 0.5 * (1 + Math.tanh((h[a] - E) / c.delta)); if (Rw[a] > mx) mx = Rw[a]; } return mx * riv.Kmax; };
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
  const hr = c.prod && c.prod.Href > 0 && c.waves ? Math.min(1, (c.waves.H0 / c.prod.Href) ** 2) : 1;
  const energy = E => {
    if (tab) fsm3Waves(tab, h, E, ex, sq);
    for (let a = 0; a < N; a++) en[a] = h[a] < E && zb > 0 ? hr * ex[a] * fsmWave(E - h[a], zb) : 0;
  };
  // Wave height seen by the carbonates (spec section 52): the exposure is relative to the offshore waves; with prod.Href (m), their energy is also scaled by (H0/Href)^2, at most 1.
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
  if (so && !(so.L.length === K && so.L.every(v => v >= 0) && so.W >= 0)) bad('sorting');
  const order = so ? Array.from({ length: N }, (_, a) => a) : null, sl = so ? many(N) : null, sd = so ? many(N) : null; let winV = 0;
  // Sorting (spec section 56), split from the creep like the rain. Sources of suspended sediment, and winnowing: where waves stir the bed, a suspended sediment is lifted out of the active layer at W x share x stirring (m/yr) and carried on; sand stays.
  const sorting = (E, t1, dt, lt) => {
    for (let a = 0; a < N; a++) surfaceComp(a);
    const f = finAll(t1);
    for (let k = 0; k < K; k++) { const l_ = sl[k]; l_.fill(0); sd[k].fill(0); if (!(so.L[k] > 0)) continue;
      for (let j = 0; j < NY; j++) { const q = qin[j] * f[k] * dy; l_[NX * j] += q; inV[k] += q * dt; }
      if (so.W > 0) for (let a = 0; a < N; a++) { let need = so.W * dt * phi[a * K + k] * en[a]; if (!(need > 0)) continue; const want = need;
        for (let l = top[a]; l >= 0 && need > 0; l--) { const m = a * NL + l, tk = Math.min(need, lay[k][m]); if (l > hb[k][a]) loose[k][a] -= tk; lay[k][m] -= tk; need -= tk; }
        h[a] -= want - need; l_[a] += (want - need) * area / dt; winV += (want - need) * area; }
    }
    // the surface is sorted after all the winnowing: a load only goes to a cell not yet treated
    for (let a = 0; a < N; a++) order[a] = a; order.sort((a, b) => h[b] - h[a]);
    for (let k = 0; k < K; k++) if (so.L[k] > 0) fsm3Suspend(NX, N, h, E, dx, dy, dt, so.L[k], order, sl[k], sd[k]);
    for (let a = 0; a < N; a++) { let tot = 0; for (let k = 0; k < K; k++) { const e = sd[k][a] * dt / area; if (e > 0) { lay[k][a * NL + lt] += e; loose[k][a] += e; h[a] += e; tot += e; } } if (tot > 0) { if (top[a] < lt) top[a] = lt; if (tot / dt > rate) rate = tot / dt; } }
  };
  const W = riv ? { Cx: F(N), Cy: F(N), b: F(N), z: F(N), r: F(N), p: F(N), q: F(N), M: F(N), order: Int32Array.from({ length: N }, (_, a) => a), to: new Int32Array(8), amt: F(8), lim: Array.from({ length: K }, () => F(N).fill(1)), lat: F(K), ph0: many(N), inK: many(N), R: F(K), num: F(K) } : null;
  const rn = c.rain || null, rainOut = F(K), rainEro = F(K), rainDep = F(K);
  if (rn && !(rn.Ke >= 0 && rn.m >= 0 && NY >= 3 && !(rn.ds < 0))) bad('rain');
  // Rain, incision and transport of the cut sediment (spec sections 46 and 48), split from the creep like the currents (first order in dt).
  // Incision: detachment-limited stream power dh/dt = -Ke Q^m S, Q (m3/yr) = rain summed over the drainage area. Implicit, receiver first (Braun & Willett 2013): unconditionally stable, n = 1 only.
  // Transport: everything cut goes down the drainage; it settles in depressions (up to the spill) and in the sea (up to sea level), the rest goes on; what reaches an open emerged edge leaves the map.
  // The law has no channel width, so its result depends on the spacing of the grid that carries the water: that grid has its own spacing rn.ds, each cell cut in rx * ry (surface interpolated), so that the cells of the model can change without changing the law.
  const rx = rn && rn.ds ? Math.max(1, Math.round(dx / rn.ds)) : 1, ry = rn && rn.ds ? Math.max(1, Math.round(dy / rn.ds)) : 1, FX = NX * rx, FY = NY * ry, FN = rn ? FX * FY : 0, fdx = dx / rx, fdy = dy / ry, farea = fdx * fdy;
  const fh = F(FN), f0 = F(FN), Qf = F(FN), cut = F(FN), up = new Int32Array(FN), need_ = F(rn ? N : 0), got = many(rn ? N : 0), flux = rn ? many(FN) : null, put = rn ? many(N) : null;
  for (let a = 0; a < FN; a++) up[a] = Math.floor((a % FX) / rx) + NX * Math.floor(Math.floor(a / FX) / ry);   // model cell of a drainage cell
  const refine = () => { if (rx === 1 && ry === 1) { fh.set(h); return; }
    for (let j = 0, a = 0; j < FY; j++) { const v = Math.min(NY - 1, Math.max(0, (j + 0.5) / ry - 0.5)), q = Math.min(NY - 2, Math.floor(v)), t = v - q;
      for (let i = 0; i < FX; i++, a++) { const u = Math.min(NX - 1, Math.max(0, (i + 0.5) / rx - 0.5)), p = Math.min(NX - 2, Math.floor(u)), s = u - p, o = p + NX * q;
        fh[a] = (1 - t) * ((1 - s) * h[o] + s * h[o + 1]) + t * ((1 - s) * h[o + NX] + s * h[o + NX + 1]); } } };
  const rain = (E, t, dt, lt) => {
    refine(); f0.set(fh);   // f0: before the cut, it decides what is a depression
    const d = fsm3Drain(fh, E, FX, FY, fdx, fdy, rn.open), P = typeof rn.P === 'function' ? rn.P(t) : rn.P, ns = rx * ry;
    Qf.fill(P * farea); cut.fill(0); need_.fill(0); for (let k = 0; k < K; k++) { flux[k].fill(0); got[k].fill(0); put[k].fill(0); }
    for (let n = FN - 1; n >= 0; n--) { const a = d.order[n]; if (d.rec[a] >= 0) Qf[d.rec[a]] += Qf[a]; }
    for (let n = 0; n < FN; n++) { const a = d.order[n], r = d.rec[a]; if (r < 0 || fh[a] <= E || d.fill[a] > f0[a]) continue;
      const base = Math.max(fh[r], E); if (!(fh[a] > base)) continue; const L = Math.hypot(((a % FX) - (r % FX)) * fdx, (Math.floor(a / FX) - Math.floor(r / FX)) * fdy), w = rn.Ke * Qf[a] ** rn.m * dt / L, z = (fh[a] + w * base) / (1 + w);
      cut[a] = fh[a] - z; fh[a] = z; need_[up[a]] += cut[a] / ns;
    }
    for (let a = 0; a < N; a++) { let need = need_[a]; if (!(need > 0)) continue; const want = need;   // taken from the layers of the model cell, top first
      for (let l = top[a]; l >= 0 && need > 0; l--) { const q = a * NL + l, th = colSum(a, l); if (th <= 0) continue; const f = Math.min(1, need / th); need -= th * f; for (let k = 0; k < K; k++) { const v = lay[k][q] * f; lay[k][q] -= v; if (l > hb[k][a]) loose[k][a] -= v; got[k][a] += v; rainEro[k] += v * area; } }
      h[a] -= want - need;
    }
    for (let a = 0; a < FN; a++) if (cut[a] > 0) { const c_ = up[a], f = cut[a] / need_[c_]; for (let k = 0; k < K; k++) flux[k][a] = got[k][c_] * f; }   // flux: m of sediment spread over one drainage cell
    for (let n = FN - 1; n >= 0; n--) { const a = d.order[n], r = d.rec[a]; let tot = 0; for (let k = 0; k < K; k++) tot += flux[k][a]; if (!(tot > 0)) continue;
      const sink = r < 0 && (f0[a] < E || !rn.open), room = sink ? tot : f0[a] < E ? Math.max(0, E - fh[a]) : d.fill[a] > f0[a] ? Math.max(0, d.fill[a] - fh[a]) : 0, f = Math.min(1, room / tot);
      if (f > 0) { fh[a] += tot * f; for (let k = 0; k < K; k++) put[k][up[a]] += flux[k][a] * f / ns; }
      for (let k = 0; k < K; k++) { const v = flux[k][a] * (1 - f); if (r >= 0) flux[k][r] += v; else rainOut[k] += v * farea; }
    }
    for (let a = 0; a < N; a++) { let tot = 0; for (let k = 0; k < K; k++) { const e = put[k][a]; if (e > 0) { lay[k][a * NL + lt] += e; loose[k][a] += e; h[a] += e; rainDep[k] += e * area; tot += e; } } if (tot > 0) { if (top[a] < lt) top[a] = lt; if (tot / dt > rate) rate = tot / dt; } }
  };
  // Flexure: the weight added during an output step (sediment, and water over the cells under the sea) bends the plate during the next one (explicit, converges as nt grows; the load of the last step is not compensated).
  const fx = c.flex || null, hL = F(fx ? N : 0), sL = F(fx ? N : 0), load_ = F(fx ? N : 0); let bend = null;
  if (fx && !(fx.Te >= 0)) bad('flex');
  const flexStep = (t0, t1) => { const rho = fx.rho || 2300, E0 = c.E(t0), E1 = c.E(t1);
    for (let a = 0; a < N; a++) load_[a] = 9.81 * (rho * (h[a] - hL[a] + cumS[a] - sL[a]) + 1030 * (Math.max(0, E1 - h[a]) - Math.max(0, E0 - hL[a])));
    bend = fsm3Flex(load_, NX, NY, dx, NY > 1 ? dy : c.Ly, fx.Te); for (let a = 0; a < N; a++) bend[a] /= dtOut; };
  // Murky water near the land (spec section 52): production times min(1, (d/Ls)^2), d: distance to the nearest cell of the initial ground above the sea level of the end of the run (the island; a reef does not count as land).
  // River mouths (spec section 58): prod.mouths [[x, y, r]] (m): production times min(1, (d/r)^2), d: distance to the mouth (fresh and muddy water).
  const Ls = c.prod && c.prod.shade > 0 ? c.prod.shade : 0, mouths = (c.prod && c.prod.mouths) || [], shade = Ls || mouths.length ? F(N).fill(1) : null;
  if (Ls) { const E = c.E(c.T), land = []; for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) if (h0[a] >= E && ((i && h0[a - 1] < E) || (i < NX - 1 && h0[a + 1] < E) || (j && h0[a - NX] < E) || (j < NY - 1 && h0[a + NX] < E))) land.push(x[i], y[j]);
    for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { let m = Ls * Ls; for (let q = 0; q < land.length; q += 2) { const d = (x[i] - land[q]) ** 2 + (y[j] - land[q + 1]) ** 2; if (d < m) m = d; } shade[a] = h0[a] >= E ? 0 : m / (Ls * Ls); } }
  for (const [mx, my, r] of mouths) for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { const s = ((x[i] - mx) ** 2 + (y[j] - my) ** 2) / (r * r); if (s < 1) shade[a] *= s; }
  const ft = fsmFaceTab(c, zb); snap(); const V0 = lay.map(a => { let s = 0; for (let q = 0; q < a.length; q++) s += a[q]; return s * area; }), every = opt.every || nt;
  if (opt.frame) opt.frame({ n: 0, t: 0, h, lay, NL, top, ex });
  for (let n = 0; n < nt; n++) {
    if (fx) { hL.set(h); sL.set(cumS); }
    { inflow(t); for (let j = 0; j < NY; j++) rate = Math.max(rate, qin[j] / dx); if (cur) rate = Math.max(rate, cur.M); } energy(c.E(t)); const Dmax = diffus(c.E(t)) + (riv ? water(c.E(t)) : 0), mw = riv ? Math.ceil((n ? rateH : rate) * dtOut / (opt.wlag || FSM3_WLAG)) : 1;
    const m0 = Math.max(1, Math.ceil(Dmax * dtOut / Math.min(dx, NY > 1 ? dy : dx) ** 2 / FSM_LAGMAX)), mc = Math.ceil(rate * dtOut / ((opt.compFrac || FSM3_COMPFRAC) * c.ha)), ms = shore ? Math.ceil(dtOut * driftMax() * shore.f * Math.max(1 / (Math.min(dx, dy) * c.ha), 2 / FSM3_S0 / (0.5 * dy * dy))) : 1, mp = c.prod ? Math.ceil(0.5 * c.prod.gm * c.prod.k * dtOut / FSM_PRODLAG) : 1, mr = rn && rn.dt ? Math.ceil(dtOut / rn.dt) : 1, m = Math.min(FSM_MAXSUB, Math.max(m0, mc, mp, ms, mw, mr)); if (Math.max(mc, ms) > FSM_MAXSUB) capped = true;   // same rules as the section. The input flux counts in the rate, not only the change of the surface: a cell that sediment only crosses renews its active layer too (without it the composition oscillates, 19 m of error on the test delta)
    subs = Math.max(subs, m); const dt = dtOut / m, lt = n + 1; rate = 0; rateH = 0;
    for (let k = 0; k < K; k++) { const L = lay[k], H = hb[k]; for (let a = 0; a < N; a++) { let v = 0; for (let l = top[a]; l > H[a]; l--) v += L[a * NL + l]; loose[k][a] = v; } }   // loose stock, summed afresh once per output step, then followed
    for (let sub = 0; sub < m; sub++) {
      const t1 = t + dt, E0 = c.E(t), fin = c.fin(t1); inflow(t1);
      if (c.diss || c.denud) for (let a = 0; a < N; a++) if (h[a] > E0) {
        surfaceComp(a); let room = h[a] - E0;
        if (c.denud) for (let k = 0; k < K && room > 0; k++) { let need = Math.min(c.denud * dt * phi[a * K + k], room); const want = need; for (let l = top[a]; l >= 0 && need > 0; l--) { const q = a * NL + l, tk = Math.min(need, lay[k][q]); if (l > hb[k][a]) loose[k][a] -= tk; lay[k][q] -= tk; need -= tk; } h[a] -= want - need; room -= want - need; denK[k] += (want - need) * area; }   // mechanical lowering of the emerged surface, all sediments, exported (spec section 37)
        for (const kd of dissL) { let need = Math.min(c.diss.R * dt * phi[a * K + kd], room); const want = need; for (let l = top[a]; l >= 0 && need > 0; l--) { const q = a * NL + l, tk = Math.min(need, lay[kd][q]); if (l > hb[kd][a]) loose[kd][a] -= tk; lay[kd][q] -= tk; need -= tk; } h[a] -= want - need; room -= want - need; dissK[kd] += (want - need) * area; }
      }
      if (cur) currents(E0, dt, lt);
      if (riv) water(E0);
      if (rn) rain(E0, t1, dt, lt);
      energy(E0);
      if (so) sorting(E0, t1, dt, lt);
      for (let a = 0; a < N; a++) {
        surfaceComp(a); if (sub === 0) mixLayer(a); if (!c.prod) continue; const dp = E0 - h[a]; pr[a] = dp > 0 ? Math.min(fsmProdRate(dp, c.prod) * (mix ? mix.calm + (1 - mix.calm) * en[a] : 1) * (shade ? shade[a] : 1) * dt, dp) : 0;
        if (mix) { const w = fsmCarbMix(en[a], mix); for (let j = 0; j < 3; j++) pk[mix.lith[j]][a] = pr[a] * w[j]; } else pk[c.prod.lith][a] = pr[a];
      }
      diffus(E0); hOld.set(h);
      for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { sdt[a] = (c.s(x[i], y[j], t1) + (bend ? bend[a] : 0)) * dt; cumS[a] += sdt[a]; }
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
        if (c.crit > 0) {   // threshold slope on land (spec section 40): q = D (S - crit), nothing below. Secant D (1 - crit/S) on the emerged share of the face, frozen for the lagged step like D (never above D, so the explicit bound holds)
          const cut = (p, q, along, across) => { const hi = Math.max(hOld[p], hOld[q]) - E0, lo = Math.min(hOld[p], hOld[q]) - E0; if (hi <= 0) return 1; const S = Math.hypot(along, across), land = lo >= 0 ? 1 : hi / (hi - lo); return 1 - land * (S > c.crit ? c.crit / S : 1); };
          const gy = (i, j) => (hOld[i + NX * Math.min(NY - 1, j + 1)] - hOld[i + NX * Math.max(0, j - 1)]) / (2 * dy), gx = (i, j) => (hOld[Math.min(NX - 1, i + 1) + NX * j] - hOld[Math.max(0, i - 1) + NX * j]) / (2 * dx);
          for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) { const b = i + NX * j; X[b] *= cut(b - 1, b, (hOld[b] - hOld[b - 1]) / dx, 0.5 * (gy(i - 1, j) + gy(i, j))); }
          for (let j = 1; j < NY; j++) for (let i = 0; i < NX; i++) { const b = i + NX * j; Y[b] *= cut(b - NX, b, (hOld[b] - hOld[b - NX]) / dy, 0.5 * (gx(i, j - 1) + gx(i, j))); } }
        if (riv) { const kw = riv.Kw[k]; for (let j = 0; j < NY; j++) for (let i = 1; i < NX; i++) { const b = i + NX * j; X[b] += kw * (hOld[b - 1] > hOld[b] ? Rw[b - 1] : Rw[b]); } for (let b = NX; b < N; b++) Y[b] += kw * (hOld[b - NX] > hOld[b] ? Rw[b - NX] : Rw[b]); } }   // rivers: value of the higher cell, a mean would choke the river at its mouth
      if (shore) { const fx = shore.f / dx, fy = shore.f / dy; for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { Jx[a] = i ? 0.5 * (sq.x[a - 1] + sq.x[a]) * fx : 0; Jy[a] = (j ? 0.5 * (sq.y[a - NX] + sq.y[a]) : sq.y[a]) * fy; if (j === NY - 1) Jy[a + NX] = sq.y[a] * fy; } }
      const ixx = 1 / (dx * dx), iyy = 1 / (dy * dy), eff = (G, f, u, v) => { let p = 0, q = 0; for (let k = 0; k < K; k++) { p += G[k][f] * phi[u * K + k]; q += G[k][f] * phi[v * K + k]; } return Math.max(p, q); };
      for (let j = 0, a = 0; j < NY; j++) for (let i = 0; i < NX; i++, a++) { const v = ((i ? eff(Gx, a, a - 1, a) : 0) + (i < NX - 1 ? eff(Gx, a + 1, a, a + 1) : 0)) * ixx + ((j ? eff(Gy, a, a - NX, a) : 0) + (j < NY - 1 ? eff(Gy, a + NX, a, a + NX) : 0)) * iyy; if (v > sm) sm = v; }
      const mi = Math.max(1, Math.ceil(dt * sm / 0.9), Math.ceil(Math.max(NX, NY) / m))   // at least enough steps for sediment to cross the map in one output step: one step moves it by one cell, and a deposit that turns to rock at once (zc = 0) could not travel otherwise
        , di = dt / mi, cx = di * ixx, cy = di * iyy;
      const imp = riv && opt.implicit !== false && mi > FSM3_IMPLICIT;
      inner += imp ? 1 : mi;
      if (imp) {
        for (let k = 0; k < K; k++) { const f = ph[k]; for (let a = 0; a < N; a++) f[a] = phi[a * K + k]; for (let j = 0; j < NY; j++) src[k][j] = qin[j] * fin[k] * dt / dx; }
        W.lat.fill(0); brkV += area * fsm3Implicit(W, NX, NY, Gx, Gy, ph, av, pk, src, sdt, dt * ixx, dt * iyy, hOld, dS, kr, kg, shore ? Jx : null, Jy, isS, dt, W.lat, c.ha); for (let k = 0; k < K; k++) latV[k] += W.lat[k] * area;
      } else {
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
    if (fx) flexStep(t - dtOut, t);
    for (let a = 0; a < N; a++) for (let k = 0; k < K; k++) { let over = 0; for (let l = n + 1; l > hb[k][a]; l--) { if (over >= rock.zc[k]) { hb[k][a] = l; break; } over += colSum(a, l); } }
    hist.push(Float32Array.from(h)); sunk.push(cumS[0]); snap(); if (riv) { water(c.E(t)); flow.push(Float32Array.from(riv.q)); }
    if (opt.frame && ((n + 1) % every === 0 || n + 1 === nt)) opt.frame({ n: n + 1, t, h, lay, NL, top, ex });
  }
  let massAbs = 0, hErr = 0, prodV = 0, dissV = 0, clamp = 0;
  for (let k = 0; k < K; k++) { let s = 0; const L = lay[k]; for (let q = 0; q < L.length; q++) s += L[q]; prodV += prodK[k]; dissV += dissK[k]; clamp += clampV[k]; massAbs = Math.max(massAbs, Math.abs(s * area - V0[k] - inV[k] - prodK[k] - clampV[k] - latV[k] - curV[k] + rainOut[k] + dissK[k] + denK[k] + (k === kr ? brkV : k === kg ? -brkV : 0))); }
  for (let a = 0; a < N; a++) { let s = 0; for (let l = 0; l < NL; l++) s += colSum(a, l); hErr = Math.max(hErr, Math.abs(h[a] - (h0[a] - c.Hs - cumS[a] + s))); }
  return { h, hist, sunk, surf, lay, NL, K, x, y, top, ex, hErr, massAbs, inV, latV, curV, prodV, dissV, rockV, brkV, winV, clamp, denV: denK.reduce((a, b) => a + b, 0), rainV: { ero: rainEro.reduce((a, b) => a + b, 0), dep: rainDep.reduce((a, b) => a + b, 0), out: rainOut.reduce((a, b) => a + b, 0) }, substeps: subs, inner, capped, flow };
}
// Run described by plain numbers (JSON: saved, sent to the worker, replayed by a script) -> the functions the solver wants. Lengths m, times yr.
// f: {Lx, Ly, NX, NY, T, nt, delta, ha, Hs, relief: {shape: 'coast' | 'island', nodes [[m, m]], bend}, E: [[yr, m]], S: [[yr, m/yr]], src: [{y, w, Q}], fin, c0, lith, rock, waves, diss, prod}
// 'coast': the nodes are a profile from the coast to the open sea, shifted by bend * cos(2 pi y / Ly) (one bay, one headland). 'island': the nodes are distances to the centre of the map.
// Slope (-) of a plain that carries the input of its rivers at equilibrium, with the water in one belt (spec specs/2026-12-31-fsm-rivieres-pente.md). The solver moves Kw_k (q/q0)^m S x (share of k in the bed) of each sediment (m2/yr); that is f_k Qs/B, and the shares add up to 1.
// src: [{Q (m3/yr), water (m3/s)}], f: shares of the input. One value per source with water; Infinity if a sediment that enters has no K.
function fsm3RiverSlope(src, f, river) { const t = f.reduce((a, v, k) => a + (v > 0 ? v / river.Kw[k] : 0), 0); return src.filter(s => s.water > 0).map(s => s.Q / river.B * t / (s.water / river.B / river.q0) ** river.m); }
// relief.rough: {rms (m), len (m), seed}: small hills added to the initial relief, 60 waves of random direction and phase and of wavelength len to 4 len: the same relief on every grid. They break the symmetry (which side a river takes first), nothing else is random.
function fsm3Rough(f) {
  const r = f.relief.rough; if (!r || !(r.rms > 0)) return () => 0; let a = r.seed | 0; const rnd = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const w = Array.from({ length: 60 }, () => { const d = 2 * Math.PI * rnd(), k = 2 * Math.PI / (r.len * 4 ** rnd()); return [k * Math.cos(d), k * Math.sin(d), 2 * Math.PI * rnd()]; }), s = r.rms * Math.sqrt(2 / w.length); return (x, y) => { let v = 0; for (const q of w) v += Math.cos(q[0] * x + q[1] * y + q[2]); return s * v; };
}
// Subsidence map (spec section 37): M = {nx, ny, v: nx * ny rates (m/yr), x fastest}, nodes spread over the whole map, bilinear, constant in time.
function fsm3Grid(M, u, v) {
  const p = Math.min(M.nx - 1, Math.max(0, u * (M.nx - 1))), q = Math.min(M.ny - 1, Math.max(0, v * (M.ny - 1))), i = Math.min(M.nx - 2, Math.floor(p)), j = Math.min(M.ny - 2, Math.floor(q)), a = p - i, b = q - j, o = i + M.nx * j;
  return (1 - b) * ((1 - a) * M.v[o] + a * M.v[o + 1]) + b * ((1 - a) * M.v[o + M.nx] + a * M.v[o + M.nx + 1]);
}
// f.relief.grid {nx, ny, v} replaces the profile: one value per block of the map (nearest block, no interpolation). f.subSeq [{t (yr), v}]: subsidence maps on the same blocks, the rate of
// the first entry whose time t is not passed; none after the last. Both are for runs that carry measured maps (XES-02, spec section 55).
function fsm3Cell(f, M, x, y) { return M.v[Math.min(M.nx - 1, Math.floor(x / f.Lx * M.nx)) + M.nx * Math.min(M.ny - 1, Math.floor(y / f.Ly * M.ny))]; }
function fsm3Conf(f) {
  const rg = fsm3Rough(f), z = fsmPwl(f.relief.nodes), E = fsmPwl(f.E), S = fsmPwl(f.S), M = f.sub, b = f.relief.bend || 0, isl = f.relief.shape === 'island', G = f.relief.grid, Q = f.subSeq;
  const seq = Q && ((x, y, t) => { const m = Q.find(p => t <= p.t); return m ? fsm3Cell(f, { nx: m.nx, ny: m.ny, v: m.v }, x, y) : 0; });
  return { ...f, h0: G ? (x, y) => fsm3Cell(f, G, x, y) + rg(x, y) : isl ? (x, y) => z(Math.hypot(x - f.Lx / 2, y - f.Ly / 2)) + rg(x, y) : (x, y) => z(Math.max(0, x - b * Math.cos(2 * Math.PI * y / f.Ly))) + rg(x, y), E, s: seq || (M ? (x, y) => fsm3Grid(M, x / f.Lx, y / f.Ly) : (x, y, t) => S(t)), src: f.src.map(q => ({ y: q.y, w: q.w, Q: () => q.Q, water: q.water })), fin: () => f.fin };
}
return { fsm3Run, fsm3Flex, fsm3Conf, fsm3RiverSlope, fsm3RiverSet, fsm3River, FSM3_RHO, FSM3_CLOUD, fsm3WaveSet, fsm3Waves, FSM3_CERC, FSM3_SMAX, FSM3_S0 };
}
