// SPDX-License-Identifier: MIT
// Organic carbon of a finished 3D run (spec section 29): marine production in the photic zone, organic matter brought by the rivers with the fines, degradation in the water, at the bottom and after burial.
// It reads the run and does not act on it: the volume of organic matter is not added to the sediment (a few % at most). No page, no solver: same result for the processor and the graphics card.
// fsm3Organic(o, p)
//   o: {NX, NY, nt, NL, K, T (yr), Lx, Ly (m), hist [(nt+1)*N] m, sunk [nt+1] m, surf [(nt+1)*N*K] 0-255, lay[k][cell*NL + l] m, E(t) m, src: [{Q}] m3/yr, fin [K], fine: [k] fines brought by rivers, mud: [k] all fines, coast: true if x = 0 is a coast}
//   p: {ppC, ppO (gC/m2/yr), Ld (m), zp (m), ex (0-1), b (-), O2(z) (umol/L), O2c, poc (kg C/kg), hiM, hiT, nu}
// Units inside: m, yr, kg C. The thicknesses of the solver are SOLID thicknesses: mass = thickness * FSM3_GRAIN.
const FSM3_GRAIN = 2650;    // kg/m3, grain density (quartz)
const FSM3_PHI0 = 0.63;     // porosity of a mud at the sea floor (Sclater & Christie 1980, shale, as in the compaction of the page): solid rate -> linear sedimentation rate
const FSM3_BEMAX = 0.54;    // largest burial efficiency (Betts & Holland 1991, as written in Pathirana et al. 2014, eq. 1)
// Burial efficiency of marine carbon, lsr in cm/kyr, ox from 0 (no oxygen) to 1. ox = 1: 0.54 - 0.54/(0.037 lsr^1.5 + 1), Betts & Holland 1991 as in Knies & Mann 2002. ox = 0: the largest value whatever the rate (assumption;
// Burdige 2007 gives 50-60 % for an oxygen exposure close to zero). So oxygen counts where sedimentation is slow and hardly at all where it is fast.
function fsm3Burial(lsr, ox) { return FSM3_BEMAX * (1 - ox / (1 + 0.037 * Math.pow(Math.max(lsr, 0), 1.5))); }
// Production (share of the open-water one) and carbon reaching a bottom at depth z. Light falls to 1 % at zp (definition of the photic zone): k = ln(100)/zp, production cut by the bottom where z < zp.
// Export below zp: Martin et al. 1987, (z/zp)^-b, b = 0.86 (0.59 to 1.28 between sites, Berelson 2001).
function fsm3Export(z, zp, ex, b) { if (!(z > 0)) return [0, 0]; const pr = z >= zp ? 1 : (1 - Math.exp(-Math.log(100) * z / zp)) / 0.99; return [pr, ex * pr * (z > zp ? Math.pow(z / zp, -b) : 1)]; }
// Distance (m) from every cell centre to the nearest land (or to the edge x = 0 when it is a coast): two sweeps that hand on the nearest land cell. Approximate by less than a cell. Infinity if there is no land at all.
function fsm3Shore(land, NX, NY, dx, dy, coast, d, near) {
  const N = NX * NY, L = (a, s) => Math.hypot((a % NX - s % NX) * dx, (Math.floor(a / NX) - Math.floor(s / NX)) * dy);
  for (let a = 0; a < N; a++) { near[a] = land[a] ? a : -1; d[a] = land[a] ? 0 : Infinity; }
  const take = (a, b) => { if (near[b] >= 0) { const v = L(a, near[b]); if (v < d[a]) { d[a] = v; near[a] = near[b]; } } };
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < NY; j++) { for (let i = 0; i < NX; i++) { const a = i + NX * j; if (i) take(a, a - 1); if (j) { take(a, a - NX); if (i) take(a, a - NX - 1); if (i < NX - 1) take(a, a - NX + 1); } } for (let i = NX - 2; i >= 0; i--) take(i + NX * j, i + 1 + NX * j); }
    for (let j = NY - 1; j >= 0; j--) { for (let i = NX - 1; i >= 0; i--) { const a = i + NX * j; if (i < NX - 1) take(a, a + 1); if (j < NY - 1) { take(a, a + NX); if (i) take(a, a + NX - 1); if (i < NX - 1) take(a, a + NX + 1); } } for (let i = 1; i < NX; i++) take(i + NX * j, i - 1 + NX * j); }
  }
  if (coast) for (let a = 0; a < N; a++) d[a] = Math.min(d[a], (a % NX + 0.5) * dx);
}
function fsm3Organic(o, p) {
  const { NX, NY, nt, NL, K, hist, sunk, surf, lay } = o, N = NX * NY, dt = o.T / nt, dx = o.Lx / NX, dy = o.Ly / NY, area = dx * dy, bad = m => { throw new Error('Organic matter: ' + m); };
  if (!(p.ppC >= 0 && p.ppO >= 0 && p.poc >= 0 && p.nu >= 0 && p.b >= 0)) bad('values must be >= 0'); if (!(p.zp > 0 && p.Ld > 0 && p.O2c > 0)) bad('photic depth, width of the coastal belt and oxygen limit must be > 0'); if (!(p.ex >= 0 && p.ex <= 1)) bad('exported share: from 0 to 1'); if (!(p.poc < 0.5)) bad('carbon of the river fines: below 50 %');
  const isMud = new Uint8Array(K), isFine = new Uint8Array(K); for (const k of o.mud) isMud[k] = 1; for (const k of o.fine) isFine[k] = 1;
  const F = () => new Float64Array(N * NL), thk = F(), cM = F(), cT = F(), t0 = F(), top = new Int32Array(N), land = new Uint8Array(N), dist = new Float64Array(N), near = new Int32Array(N), eT = new Float32Array((nt + 1) * N), eM = new Float32Array((nt + 1) * N), wd = new Float32Array(N * NL);   // per layer: solid thickness (m), marine and river carbon (kg/m2), time to be buried 1 m deep (yr), water depth
  const B = { produced: 0, water: 0, bottom: 0, buried: 0, late: 0, eroded: 0, kept: 0, river: 0, bottomT: 0, keptT: 0, reworkedT: 0, pool: 0 }, muddy = new Float64Array(N), fines = new Float64Array(N), dep = new Float64Array(N); let pool = 0;
  const riverIn = o.src.reduce((s, q) => s + q.Q, 0) * o.fine.reduce((s, k) => s + o.fin[k], 0) * FSM3_GRAIN * p.poc * dt;   // kg C per output step
  // share of the marine carbon left after a time "age" (yr) below the first metre: (t0/(t0 + age))^nu, the ageing law of the reactive continuum model (Boudreau & Ruddick 1991). nu = 0.125: Bradley et al. 2022 for fresh matter; the first metre as the start is an assumption. River carbon: no loss after burial (assumption)
  const left = (q, t) => Math.pow(t0[q] / (t0[q] + Math.max(t, 0)), p.nu);
  for (let n = 0; n < nt; n++) {
    const t1 = (n + 1) * dt, E0 = o.E(n * dt), E1 = o.E(t1), l = n + 1; let massF = 0, back = 0; B.river += riverIn;
    for (let a = 0; a < N; a++) land[a] = hist[l * N + a] >= E1 ? 1 : 0; fsm3Shore(land, NX, NY, dx, dy, o.coast, dist, near);
    for (let a = 0; a < N; a++) {
      const dz = hist[l * N + a] - hist[n * N + a] + sunk[l] - sunk[n]; dep[a] = Math.max(dz, 0); muddy[a] = fines[a] = 0;   // net change of the solid column during the step
      if (dz < 0) { let need = -dz; for (; top[a] > 0 && need > 0;) { const q = a * NL + top[a]; if (!(thk[q] > 0)) { top[a]--; continue; } const f = Math.min(1, need / thk[q]), age = t1 - top[a] * dt, m = cM[q] * f, v = m * left(q, age);
        B.eroded += v * area; B.late += (m - v) * area; back += cT[q] * f * area; cM[q] -= m; cT[q] -= cT[q] * f; need -= thk[q]; thk[q] *= 1 - f; if (f < 1) break; thk[q] = cM[q] = cT[q] = 0; top[a]--; } }   // eroded marine carbon is oxidised; eroded river carbon goes back to the water with its clay
      else if (dz > 1e-6) { let s = 0, m = 0, r = 0; for (let k = 0; k < K; k++) { const v = lay[k][a * NL + l]; s += v; if (isMud[k]) m += v; if (isFine[k]) r += v; } if (s < 0.01) { s = m = r = 0; for (let k = 0; k < K; k++) { const v = surf[(l * N + a) * K + k]; s += v; if (isMud[k]) m += v; if (isFine[k]) r += v; } }   // composition of the layer, or of the surface where nothing of the layer is left
        if (s > 0) { muddy[a] = m / s; fines[a] = r / s; } massF += dz * fines[a] * area * FSM3_GRAIN; }
    }
    pool += riverIn + back; B.reworkedT += back; const conc = massF > 0 ? Math.min(p.poc, pool / massF) : 0; pool -= conc * massF;   // one well-mixed suspension: river carbon (new and reworked) shared between the fines laid down in the step
    for (let a = 0; a < N; a++) {
      const z = 0.5 * (Math.max(E0 - hist[n * N + a], 0) + Math.max(E1 - hist[l * N + a], 0)), D = dep[a], q = a * NL + l, lsr = D / dt * 1e5 / (1 - FSM3_PHI0), ox = z > 0 ? Math.min(1, Math.max(0, p.O2(z)) / p.O2c) : 1, be = fsm3Burial(lsr, ox);   // lsr: cm/kyr
      const pp = (p.ppO + (p.ppC - p.ppO) * Math.exp(-dist[a] / p.Ld)) * 1e-3 * dt, [pr, down] = fsm3Export(z, p.zp, p.ex, p.b), P = pp * pr, J = pp * down, m = D > 1e-6 ? J * be * muddy[a] : 0;   // kg C/m2 during the step. Carbon stays with the fines: what falls on sand is winnowed and respired (assumption)
      B.produced += P * area; B.water += (P - J) * area; B.bottom += (J - m) * area; B.buried += m * area;
      let r = 0; if (D > 1e-6) { const s = conc * D * fines[a] * FSM3_GRAIN; r = s * (0.3 + 0.7 * be / FSM3_BEMAX); B.bottomT += (s - r) * area; top[a] = l; thk[q] = D; cM[q] = m; cT[q] = r; t0[q] = dt / D * (1 - FSM3_PHI0); wd[q] = z; }   // river carbon: kept between 30 and 100 % (bounds of Galy et al. 2015), along the same law (assumption)
      if (m + r > 0) { eT[l * N + a] = (m + r) / (D * FSM3_GRAIN + m + r); eM[l * N + a] = m / (m + r); }
    }
  }
  // what is left at the end: marine carbon aged to the end of the run
  const toc = new Float32Array(N * NL), mar = new Float32Array(N * NL); for (let a = 0; a < N; a++) for (let l = 1; l <= nt; l++) { const q = a * NL + l; if (!(thk[q] > 0)) continue; const m = cM[q] * left(q, o.T - l * dt), c = m + cT[q]; B.late += (cM[q] - m) * area; B.kept += m * area; B.keptT += cT[q] * area; if (c > 0) { toc[q] = c / (thk[q] * FSM3_GRAIN + c); mar[q] = m / c; } }
  B.pool = pool; const res = Math.max(Math.abs(B.produced - B.water - B.bottom - B.eroded - B.late - B.kept), Math.abs(B.river - B.bottomT - B.keptT - B.pool));
  return { toc, mar, depth: wd, thk, stepToc: eT, stepMar: eM, budget: B, residual: res, moved: B.produced + B.river };   // toc: mass of carbon over mass of sediment and carbon
}
// Kerogen from the hydrogen index of the mixture: II from 300 mg/g (Peters & Cassa 1994), III below 200, a mixture between. A label for fresh, unoxidised matter, not a measurement.
function fsm3Kerogen(hi) { return hi >= 300 ? 'II' : hi >= 200 ? 'II/III' : 'III'; }
