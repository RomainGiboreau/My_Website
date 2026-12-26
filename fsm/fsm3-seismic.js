// SPDX-License-Identifier: MIT
// Synthetic seismic section of the 3D block (spec specs/2026-12-24-fsm-seismic.md). No page code: runs in the page and in node (scripts/fsm3_seismic_test.mjs). SI units inside: m, s, Pa, kg/m3; temperature in degC.
// Chain: solid thickness per sediment and per layer -> compaction (Athy) -> dry frame (Hertz-Mindlin and Hashin-Shtrikman) -> Gassmann with brine, oil or gas (Batzle & Wang 1992) -> P impedance -> reflection coefficients at normal incidence
// -> two-way time -> zero-phase wavelet. Primaries only: no multiple, no transmission loss, no absorption, no offset.
"use strict";
const FSM3S_G = 9.81;
// K, G (Pa), density (kg/m3). Quartz and calcite: DOE report DE-FC26-05NT42663 (2008), tables 1 and 5.1; clay: Helgerud et al. 1999 as listed by Chand et al. 2004, table 1.
const FSM3S_MIN = { quartz: [36.6e9, 45e9, 2650], clay: [20.9e9, 6.85e9, 2580], calcite: [76.8e9, 32e9, 2710] };
// Sediments of the page, in the order of LN: share of quartz, clay and calcite in the solid (assumption), Athy law (names of FSM_LITH, same choice as LATHY), porous enough to hold oil or gas, stiffness 0-1 of the frame between
// loose grains and a rigid skeleton (reef 0.5: assumption, a coral framework is rigid from the start; the others are loose).
const FSM3S_SED = [['quartz', 1, 'sand', true, 0], ['quartz', 1, 'sand', true, 0], ['quartz', 1, 'sand', true, 0], ['quartz', 0.6, 'shalySand', false, 0], ['quartz', 0.4, 'shale', false, 0], ['calcite', 1, 'chalk', false, 0], ['calcite', 1, 'chalk', true, 0], ['calcite', 1, 'chalk', true, 0.5]];

// ---- pore fluids, Batzle & Wang (1992), Geophysics 57, 1396-1408. T degC, P Pa; returns [bulk modulus (adiabatic, Pa), density]. Their formulas want MPa and g/cm3.
const FSM3S_W = [[1402.85, 1.524, 3.437e-3, -1.197e-5], [4.871, -0.0111, 1.739e-4, -1.628e-6], [-0.04783, 2.747e-4, -2.135e-6, 1.237e-8], [1.487e-4, -6.503e-7, -1.455e-8, 1.327e-10], [-2.197e-7, 7.987e-10, 5.23e-11, -4.614e-13]];
function fsm3sBrine(T, Pa, S) {   // S: weight fraction of NaCl
  const P = Pa / 1e6, rw = 1 + 1e-6 * (-80 * T - 3.3 * T * T + 0.00175 * T ** 3 + 489 * P - 2 * T * P + 0.016 * T * T * P - 1.3e-5 * T ** 3 * P - 0.333 * P * P - 0.002 * T * P * P);
  const r = rw + S * (0.668 + 0.44 * S + 1e-6 * (300 * P - 2400 * P * S + T * (80 + 3 * T - 3300 * S - 13 * P + 47 * P * S))); let v = 0; for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) v += FSM3S_W[i][j] * T ** i * P ** j;
  v += S * (1170 - 9.6 * T + 0.055 * T * T - 8.5e-5 * T ** 3 + 2.6 * P - 0.0029 * T * P - 0.0476 * P * P) + S ** 1.5 * (780 - 10 * P + 0.16 * P * P) - 820 * S * S; return [r * 1e3 * v * v, r * 1e3];
}
function fsm3sGas(T, Pa, G) {   // G: gravity (air = 1)
  const P = Pa / 1e6, Ta = T + 273.15, pr = P / (4.892 - 0.4048 * G), tr = Ta / (94.72 + 170.75 * G), a = 0.03 + 0.00527 * (3.5 - tr) ** 3, b = (0.45 + 8 * (0.56 - 1 / tr) ** 2) / tr, c = 0.109 * (3.85 - tr) ** 2, ex = Math.exp(-b * pr ** 1.2);
  const Z = a * pr + 0.642 * tr - 0.007 * tr ** 4 - 0.52 + c * ex, dZ = a - c * 1.2 * b * pr ** 0.2 * ex, g0 = 0.85 + 5.6 / (pr + 2) + 27.1 / (pr + 3.5) ** 2 - 8.7 * Math.exp(-0.65 * (pr + 1)); return [Pa / (1 - pr / Z * dZ) * g0, 28.8 * G * P / (Z * 8.3145 * Ta) * 1e3];
}
function fsm3sOil(T, Pa, r0, G, Rs) {   // r0: density at 15.6 degC (kg/m3), Rs: dissolved gas (sm3/sm3), limited to what the pressure keeps in solution (their equation 21a)
  const P = Pa / 1e6, d = r0 / 1e3, R = Math.min(Rs, 0.02123 * G * (P * Math.exp(4.072 / d - 0.00377 * T)) ** 1.205), vel = r => 2096 * Math.sqrt(r / (2.6 - r)) - 3.7 * T + 4.64 * P + 0.0115 * (4.12 * Math.sqrt(1.08 / r - 1) - 1) * T * P;
  const B = 0.972 + 0.00038 * (2.4 * R * Math.sqrt(G / d) + T + 17.8) ** 1.175, rp = d / B / (1 + 0.001 * R), rg = (d + 0.0012 * G * R) / B, r = R > 0 ? rg : (d + (0.00277 * P - 1.71e-7 * P ** 3) * (d - 1.15) ** 2 + 3.49e-4 * P) / (0.972 + 3.81e-4 * (T + 17.78) ** 1.175), v = vel(R > 0 ? rp : d); return [r * 1e3 * v * v, r * 1e3];
}
const fsm3sWood = (a, b, Sa) => [1 / (Sa / a[0] + (1 - Sa) / b[0]), Sa * a[1] + (1 - Sa) * b[1]];   // uniform mixture (Reuss average): share Sa of a

// ---- frame. Hertz-Mindlin pack of n contacts per grain at the critical porosity phc (s: effective stress; fr: share of the contacts that do not slip), then the lower Hashin-Shtrikman bound between it and the mineral below phc
// (Dvorkin & Nur 1996), and between it and empty space above phc (extension of Dvorkin et al. 1999, doi:10.1029/1999GL900332). phc 0.37 and n 9: values used by Guerin et al. 2006.
function fsm3sHM(K, G, s, p) {
  const nu = (3 * K - 2 * G) / (2 * (3 * K + G)), q = (p.n * (1 - p.phc) * G / (Math.PI * (1 - nu))) ** 2 * s;
  return [Math.cbrt(q / 18), (2 + 3 * p.fr - nu * (1 + 3 * p.fr)) / (5 * (2 - nu)) * Math.cbrt(1.5 * q)];
}
function fsm3sDry(K, G, ph, s, stiff, p) {   // [K, G] of the dry frame
  const [Kh, Gh] = fsm3sHM(K, G, Math.max(s, 1e4), p), z = (k, g) => g / 6 * (9 * k + 8 * g) / (k + 2 * g), hs = (g4, zz, a, k1, g1, k2, g2) => [1 / (a / (k1 + g4) + (1 - a) / (k2 + g4)) - g4, 1 / (a / (g1 + zz) + (1 - a) / (g2 + zz)) - zz];   // stress floor 10 kPa: about one metre of mud
  const lo = ph <= p.phc ? hs(4 / 3 * Gh, z(Kh, Gh), ph / p.phc, Kh, Gh, K, G) : hs(4 / 3 * Gh, z(Kh, Gh), (1 - ph) / (1 - p.phc), Kh, Gh, 0, 0); if (!(stiff > 0)) return lo;
  const up = hs(4 / 3 * G, z(K, G), 1 - ph, K, G, 0, 0); return [lo[0] + stiff * (up[0] - lo[0]), lo[1] + stiff * (up[1] - lo[1])];   // upper bound: rigid skeleton
}
const fsm3sGassmann = (Kd, K, Kf, ph) => Kd + (1 - Kd / K) ** 2 / (ph / Kf + (1 - ph) / K - Kd / (K * K));
const FSM3S_ROCK = { phc: 0.37, n: 9, fr: 1 };
// Solid of a mixture of the sediments: v = thickness (or share) of each, ids = their rows in FSM3S_SED, athy = FSM_LITH of the page
function fsm3sSolid(v, ids, athy) {
  let t = 0, q = 0, c = 0, ca = 0, res = 0, st = 0; for (let k = 0; k < ids.length; k++) t += v[k]; const w = [];
  for (let k = 0; k < ids.length; k++) { const f = v[k] / t, s = FSM3S_SED[ids[k]]; if (!(f > 0)) continue; if (s[0] === 'calcite') ca += f; else { q += f * s[1]; c += f * (1 - s[1]); } if (s[3]) res += f; st += f * s[4]; w.push([f * athy[s[2]].phi0, athy[s[2]].c]); }
  const M = [[q, FSM3S_MIN.quartz], [c, FSM3S_MIN.clay], [ca, FSM3S_MIN.calcite]]; let Kv = 0, Kr = 0, Gv = 0, Gr = 0, rho = 0; for (const [f, m] of M) { Kv += f * m[0]; Kr += f / m[0]; Gv += f * m[1]; Gr += f / m[1]; rho += f * m[2]; }
  return { K: (Kv + 1 / Kr) / 2, G: (Gv + 1 / Gr) / 2, rho, res, stiff: st, w };   // Hill average
}
const fsm3sPhi = (S, z) => { let p = 0; for (const [a, c] of S.w) p += a * Math.exp(-c * z); return p; };   // Athy, z below the sediment surface
function fsm3sThick(S, z1, h) {   // thickness of h metres of solid whose top is at z1: Newton on the solid between z1 and z2, as fsmCompactThickness
  let z2 = z1 + h / (1 - fsm3sPhi(S, z1)); for (let it = 0; it < 30; it++) { let ip = 0; for (const [a, c] of S.w) ip += a / c * Math.exp(-c * z1) * -Math.expm1(-c * (z2 - z1)); const d = (z2 - z1 - ip - h) / (1 - fsm3sPhi(S, z2)); z2 -= d; if (Math.abs(d) < 1e-9 * (1 + h)) break; } return z2 - z1;
}
// P velocity, density, S velocity and impedance of a rock: S solid, ph porosity, s effective stress, fl = [K, rho] of the fluid
function fsm3sElastic(S, ph, s, fl, p) { const [Kd, Gd] = fsm3sDry(S.K, S.G, ph, s, S.stiff, p || FSM3S_ROCK), K = fsm3sGassmann(Kd, S.K, fl[0], ph), rho = (1 - ph) * S.rho + ph * fl[1], vp = Math.sqrt((K + 4 / 3 * Gd) / rho); return { vp, vs: Math.sqrt(Gd / rho), rho, Z: vp * rho, phi: ph }; }

// ---- block. B: {NX, NY, Lx, Ly, NL, K, last, lay (lay[k][cell*NL + l], m of solid, l = 0: initial rock), h (surface, m), ids}; E: sea level (m); athy: FSM_LITH.
const FSM3S_THIN = 1e-3;   // m of solid under which a layer is taken as absent
// What the grid adds to the strata. The sand belt of the shore is narrower than a cell, so the shore advances by jumps of one cell and every jump sends a pulse of sand down the slope: reflections with the period of a cell crossing, which move when the
// cells change (spec, section 7). fsm3sFront: number of output steps the shore takes to cross a cell, median over the rows whose shore moves by two cells at least (0: none does). hist: surface, [step*N + cell]; sea: sea level at each step.
function fsm3sFront(hist, sea, NX, NY, nt) {
  const N = NX * NY, st = Math.max(1, Math.round(nt / 40)), w = []; for (let j = 0; j < NY; j++) { let path = 0, last = null; for (let n = 0; n <= nt; n += st) { const o = n * N + j * NX, E = sea[n]; let p = 0; for (let i = 0; i < NX - 1; i++) { const a = hist[o + i], b = hist[o + i + 1]; if (a >= E && b < E) p = i + (a - E) / (a - b); } if (last !== null) path += Math.abs(p - last); last = p; } if (path >= 2) w.push(nt / path); }
  return w.length ? Math.min(nt / 8, w.sort((a, b) => a - b)[w.length >> 1]) : 0;
}
// Block whose compositions are averaged over w output steps in each cell, weighted by thickness: the pulses of the crossing cancel. Thicknesses, surface and gaps are kept. Nothing faster than a crossing survives, real or not: the grid cannot tell them apart.
function fsm3sSmooth(B, w) {
  if (!(w > 1)) return { ...B, gap: 1 }; const { NL, last, K } = B, N = B.NX * B.NY, h = w / 2, m = Math.floor(h + 0.5), lay = B.lay.map(a => Float32Array.from(a)), T = new Float64Array(NL), v = new Float64Array(K);
  for (let a = 0; a < N; a++) { const o = a * NL; T.fill(0); for (let l = 1; l <= last; l++) for (let k = 0; k < K; k++) T[l] += B.lay[k][o + l]; for (let l = 1; l <= last; l++) { if (!(T[l] > 0)) continue; let s = 0; v.fill(0); for (let j = Math.max(1, l - m); j <= Math.min(last, l + m); j++) { const g = Math.min(1, h + 0.5 - Math.abs(j - l)); s += g * T[j]; for (let k = 0; k < K; k++) v[k] += g * B.lay[k][o + j]; } for (let k = 0; k < K; k++) lay[k][o + l] = T[l] * v[k] / s; } }
  return { ...B, lay, gap: Math.max(1, w) };
}
// Traps. A layer of a cell is a reservoir if sediments able to hold oil or gas make up at least `res` of its solid. Oil and gas rise: through the same layer of the four neighbours (strata are followed, a layer that wedges out closes the way)
// and through the reservoir just above or below in the cell. They leave where a reservoir reaches the surface under less than `seal` metres of cover, and at the four sides of the block (what lies beyond is unknown).
// Level L of a cell = the highest, over all the ways out, of the lowest point of the way (altitude): priority flood upside down, one pass with a heap. A layer is filled from its top down to L; L >= its top: no trap.
// A reservoir with no way out is filled down to its lowest top. The buoyancy of the column, drho g times its height, never exceeds the vertical effective stress of the cover at any point of the trap: beyond, the cover breaks (upper bound, the
// least stress is smaller and capillary leakage is ignored). o: {res, seal (m), drho (kg/m3, water less fluid)}. Returns {level (cell*NL + l, altitude of the contact, NaN outside the reservoirs), alt (altitude of the top of each layer), n (traps), vol (m3 of rock)}
function fsm3sTraps(B, athy, o) {
  const { NX, NY, NL, K, last, lay, h, ids } = B, N = NX * NY, alt = new Float64Array(N * NL).fill(NaN), low = new Float64Array(N * NL).fill(NaN), level = new Float64Array(N * NL).fill(NaN), up = new Int32Array(N * NL).fill(-1), dn = new Int32Array(N * NL).fill(-1), v = new Float64Array(K), H = [];
  const push = q => { let i = H.push(q) - 1; while (i) { const p = (i - 1) >> 1; if (level[H[p]] >= level[q]) break; H[i] = H[p]; i = p; } H[i] = q; }, pop = () => { const t = H[0], q = H.pop(); if (H.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= H.length) break; if (c + 1 < H.length && level[H[c + 1]] > level[H[c]]) c++; if (level[H[c]] <= level[q]) break; H[i] = H[c]; i = c; } H[i] = q; } return t; };
  const seen = new Uint8Array(N * NL), isR = new Uint8Array(N * NL), str = new Float64Array(N * NL), seeds = [];
  for (let a = 0; a < N; a++) { let z = 0, pr = -1, sg = 0; const i = a % NX, j = (a - i) / NX, side = i === 0 || i === NX - 1 || (NY > 1 && (j === 0 || j === NY - 1));
    for (let l = last; l >= 1; l--) { const q = a * NL + l; let s = 0; for (let k = 0; k < K; k++) { v[k] = lay[k][q]; s += v[k]; } if (s < FSM3S_THIN) continue; const S = fsm3sSolid(v, ids, athy); alt[q] = h[a] - z; const cover = z; str[q] = sg; sg += s * (S.rho - 1030) * FSM3S_G; z += fsm3sThick(S, z, s); low[q] = h[a] - z;
      if (S.res >= o.res) { isR[q] = 1; if (pr >= 0) { up[q] = pr; dn[pr] = q; } pr = q; if (side || cover < o.seal) seeds.push(q); } else pr = -1; } }
  for (const q of seeds) { level[q] = alt[q]; seen[q] = 1; } for (const q of seeds) push(q);
  const near = (q, f) => { const l = q % NL, a = (q - l) / NL, i = a % NX; if (i) f(q - NL); if (i < NX - 1) f(q + NL); if (a >= NX) f(q - NX * NL); if (a < N - NX) f(q + NX * NL); if (up[q] >= 0) f(up[q]); if (dn[q] >= 0) f(dn[q]); };
  while (H.length) { const q = pop(); near(q, p => { if (isR[p] && !seen[p]) { seen[p] = 1; level[p] = Math.min(level[q], alt[p]); push(p); } }); }
  for (let q = 0; q < N * NL; q++) if (isR[q] && !seen[q]) { const C = [q]; seen[q] = 1; let lo = Infinity; for (let c = 0; c < C.length; c++) { lo = Math.min(lo, alt[C[c]]); near(C[c], p => { if (isR[p] && !seen[p]) { seen[p] = 1; C.push(p); } }); } for (const p of C) level[p] = lo; }   // closed on all sides
  // traps: connected cells whose top is above their level; the cover limits the column
  const done = new Uint8Array(N * NL), trap = new Uint8Array(N * NL), cell = B.Lx / NX * B.Ly / NY, list = []; for (let q = 0; q < N * NL; q++) if (isR[q] && !done[q] && alt[q] > level[q] + 1e-6) { const C = [q], L = level[q]; done[q] = 1; let top = -Infinity, vol = 0, w = L; for (let c = 0; c < C.length; c++) { top = Math.max(top, alt[C[c]]); w = Math.max(w, alt[C[c]] - str[C[c]] / (o.drho * FSM3S_G)); near(C[c], p => { if (isR[p] && !done[p] && alt[p] > level[p] + 1e-6 && Math.abs(level[p] - L) < 1e-6) { done[p] = 1; C.push(p); } }); } for (const p of C) { trap[p] = 1; level[p] = w; if (alt[p] > w) vol += (alt[p] - Math.max(w, low[p])) * cell; } list.push({ level: w, top, vol, cells: C }); }
  list.sort((a, b) => b.vol - a.vol); return { level, alt, low, isR, trap, list, n: list.length, vol: list.reduce((a, t) => a + t.vol, 0) };
}
// Column under (x, y): layers interpolated along the strata between the four cell centres around (same rule as FSM3View.column), clamped to the block, hence no jump beyond its borders. No lateral detail is created below the size of a cell.
// p: {sal, T0 (degC at the sediment surface), grad (degC/m), rock (m of extra burial of the initial rock), rockStiff, ...FSM3S_ROCK}; fl: null or {sat (1 - Sw), prop(T, P) -> [K, rho]}, tr: result of fsm3sTraps, or 'all': every reservoir is full (test of the fluid effect, not a trap).
// The model knows one mean composition per layer and time step, not a sharp bed: between two layers that follow each other in time the contrast is spread from the middle of one to the middle of the other (g). Left as steps, layers thicker than a
// quarter of a wavelength would give reflections that depend on the number of time steps (spec, section 5). The contrast stays sharp (r) at the sea floor, at the initial rock, across a gap in time longer than B.gap steps (erosion, no deposit) and for its fluid part.
// Returns {z (m below sea level or above it if negative, borders of the pieces, top first), t (two-way time, s, from sea level), r and g (sharp and spread part of the reflection coefficient at each border), Z, vp, phi, hc, mix (thickness of each sediment), e (altitude of the surface)}
const FSM3S_VREP = 1600;   // m/s, from sea level to a surface above it (replacement velocity, assumption)
function fsm3sColumn(B, athy, E, x, y, p, tr, fl) {
  const { NX, NY, NL, K, last, lay, h, ids } = B, fx = Math.min(NX - 1, Math.max(0, x / (B.Lx / NX) - 0.5)), fy = Math.min(NY - 1, Math.max(0, y / (B.Ly / NY) - 0.5)), i = Math.min(NX - 2, Math.floor(fx)), j = Math.min(Math.max(NY - 2, 0), Math.floor(fy)), a = fx - i, b = fy - j;
  const C = [[i + NX * j, (1 - a) * (1 - b)], [i + 1 + NX * j, a * (1 - b)], [i + NX * (j + 1), (1 - a) * b], [i + 1 + NX * (j + 1), a * b]].filter(w => w[1] > 1e-9); let e = 0; for (const [c, w] of C) e += w * h[c];
  const wd = E - e, z = [wd], t = [], r = [], Z = [], vp = [], phi = [], hc = [], mix = [], g = [], lys = [], P0 = Math.max(wd, 0) * 1030 * FSM3S_G; let zb = 0, sg = 0;   // zb: below the sediment surface; sg: effective stress = weight of the solid less the water it displaces, hydrostatic pressure
  const water = fsm3sBrine(p.T0, P0 / 2 + 1e5, p.sal), cw = Math.sqrt(water[0] / water[1]), F = new Map(), brine = d => { const k = Math.floor(d / 50); let q = F.get(k); if (!q) { const f = n => fsm3sBrine(p.T0 + p.grad * 50 * n, P0 + 1e5 + 1030 * FSM3S_G * 50 * n, p.sal); q = [f(k), f(k + 1)]; F.set(k, q); } const u = d / 50 - k; return [q[0][0] + u * (q[1][0] - q[0][0]), q[0][1] + u * (q[1][1] - q[0][1])]; };   // table every 50 m, linear in between
  const fluid = (d, on) => (on ? fsm3sWood(fl.prop(p.T0 + p.grad * d, P0 + 1e5 + 1030 * FSM3S_G * d), brine(d), fl.sat) : brine(d)), el = (S, d, s, on, ph) => fsm3sElastic(S, ph === undefined ? fsm3sPhi(S, d) : ph, s, fluid(d, on), p); let prev = null, tt = wd > 0 ? 2 * wd / cw : 2 * wd / FSM3S_VREP; t.push(tt);
  const piece = (S, H, sH, on, l, v) => {   // piece of layer of thickness H and solid thickness sH; contrast at its top between the two rocks taken at the same depth: the compaction trend inside a uniform sediment reflects nothing
    const A = el(S, zb, sg, on).Z, U = prev ? el(prev.S, zb, sg, prev.on).Z : wd > 0 ? cw * water[1] : A, R = (A - U) / (A + U); let gr = 0; if (prev && prev.l - l <= (B.gap || 1)) { if (!on && !prev.on) gr = R; else { const a = el(S, zb, sg, false).Z, u = el(prev.S, zb, sg, false).Z; gr = (a - u) / (a + u); } } g.push(gr); r.push(R - gr); const ds = sH * (S.rho - 1030) * FSM3S_G, m = el(S, zb + H / 2, sg + ds / 2, on);
    zb += H; sg += ds; tt += 2 * H / m.vp; z.push(wd + zb); t.push(tt); Z.push(m.Z); vp.push(m.vp); phi.push(m.phi); hc.push(on ? 1 : 0); mix.push(v); lys.push(l); prev = { S, on, l };
  };
  for (let l = last; l >= 1; l--) { const v = new Float64Array(K); let s = 0; for (const [c, w] of C) for (let k = 0; k < K; k++) { const q = w * lay[k][c * NL + l]; v[k] += q; s += q; } if (s < FSM3S_THIN) continue; const S = fsm3sSolid(v, ids, athy), H = fsm3sThick(S, zb, s);
    let lev = -Infinity; if (fl && S.res >= p.res && tr !== 'all' && C.some(([c]) => tr.trap[c * NL + l])) for (const [c] of C) { const q = tr.level[c * NL + l]; if (q > lev) lev = q; }   // highest level of the reservoirs around: the flat contact of the trap
    let near = 0; if (lev > -Infinity) for (const [c, w] of C) { const q = c * NL + l; if (tr.trap[q] || (tr.isR[q] && tr.alt[q] <= lev + 1e-6)) near += w; }   // where the trap ends against a cell that is no reservoir, the filled thickness fades to zero at its centre instead of stopping at a cell border
    const top = e - zb, on = fl && tr === 'all' ? (S.res >= p.res ? H : 0) : Math.min(H, Math.max(0, lev > -Infinity ? top - lev : 0)) * near; if (on > 0.05 && on < H - 0.05) { const z0 = zb, s1 = on - S.w.reduce((q, [f, c]) => q + f / c * Math.exp(-c * z0) * -Math.expm1(-c * on), 0); piece(S, on, s1, true, l, v); piece(S, H - on, s - s1, false, l, v); } else piece(S, H, s, on > 0 && on >= H - 0.05, l, v); }
  // initial rock: porosity and stress of a burial p.rock deeper, one value for the whole half-space: no reflection from its base
  const v = new Float64Array(K); for (const [c, w] of C) for (let k = 0; k < K; k++) v[k] += w * lay[k][c * NL]; const S = fsm3sSolid(v, ids, athy); S.stiff = Math.max(S.stiff, p.rockStiff); const R = el(S, zb, sg + (1 - fsm3sPhi(S, zb + p.rock)) * (S.rho - 1030) * FSM3S_G * p.rock, false, fsm3sPhi(S, zb + p.rock)), q = prev ? el(prev.S, zb, sg, prev.on).Z : wd > 0 ? cw * water[1] : R.Z; r.push((R.Z - q) / (R.Z + q)); g.push(0);
  return { z, t, r, g, Z, vp, phi, hc, mix, l: lys, e, wd, cw, Zw: cw * water[1], rock: R };
}
// Ricker wavelet of peak frequency f (Hz), zero phase, 1 at t = 0. Normal polarity: a rise of impedance is a positive peak.
// Its integral from 0 to t is t exp(-(pi f t)^2): a contrast spread evenly from time a to time b is summed exactly.
const fsm3sRicker = (t, f) => { const a = (Math.PI * f * t) ** 2; return (1 - 2 * a) * Math.exp(-a); };
// Traces: sum of the wavelets centred at the exact times of the borders (no spike moved to a sample). cols: columns; t0, dt, nt: window (s). Nothing outside the block reflects and the window ends below the last border: no truncation.
function fsm3sTraces(cols, f, t0, dt, nt) {
  const out = new Float32Array(cols.length * nt), half = 1.6 / f, W = t => t * Math.exp(-((Math.PI * f * t) ** 2)), span = (a, b, put) => { const n1 = Math.min(nt - 1, Math.floor((b + half - t0) / dt)); for (let n = Math.max(0, Math.ceil((a - half - t0) / dt)); n <= n1; n++) put(n, t0 + n * dt); };
  cols.forEach((c, i) => { const o = i * nt; for (let b = 0; b < c.r.length; b++) { const R = c.r[b], G = c.g[b], t = c.t[b]; if (R) span(t, t, (n, u) => { out[o + n] += R * fsm3sRicker(u - t, f); });
    if (G) { const p = (c.t[b - 1] + t) / 2, q = (t + c.t[b + 1]) / 2; if (q - p < 1e-6) span(t, t, (n, u) => { out[o + n] += G * fsm3sRicker(u - t, f); }); else span(p, q, (n, u) => { out[o + n] += G / (q - p) * (W(u - p) - W(u - q)); }); } } }); return out;
}
// Section along a line: [xa, ya, xb, yb] (m), n traces drawn, `pad` more on each side for the lateral average (columns clamped to the block). o: {f, noise (rms of the noise over rms of the signal), seed, blur}
// Lateral average: Gaussian of full width at half maximum V/(2 f), half the local wavelength, about the least width of the Fresnel zone after a perfect migration. In the plane of the section only.
function fsm3sSection(B, athy, E, line, n, p, tr, fl, o) {
  const [xa, ya, xb, yb] = line, len = Math.hypot(xb - xa, yb - ya), ds = len / n, bmax = o.blur === false ? 0 : 5000 / (2 * o.f) / ds, pad = bmax > 0.5 ? Math.ceil(1.3 * bmax) + 1 : 0, cols = []; for (let i = -pad; i < n + pad; i++) { const u = (i + 0.5) / n; cols.push(fsm3sColumn(B, athy, E, xa + u * (xb - xa), ya + u * (yb - ya), p, tr, fl)); }
  let lo = Infinity, hi = -Infinity; for (const c of cols) { lo = Math.min(lo, c.t[0]); hi = Math.max(hi, c.t[c.t.length - 1]); } const w = o.window || [Math.min(0, lo) - 1.6 / o.f, hi + 3 / o.f], dt = Math.min(0.002, 1 / (16 * o.f)), nt = Math.ceil((w[1] - w[0]) / dt) + 1; let tr0 = fsm3sTraces(cols, o.f, w[0], dt, nt);
  const M = cols.length, out = new Float32Array(n * nt); for (let q = 0; q < nt; q++) { const t = w[0] + q * dt; for (let i = 0; i < n; i++) { const k = pad ? fsm3sVel(cols[i + pad], t) / (2 * o.f) / ds / 2.3548 : 0; if (k < 0.2) { out[i * nt + q] = tr0[(i + pad) * nt + q]; continue; } let s = 0, g = 0; const m = Math.min(pad, Math.ceil(3 * k)); for (let d = -m; d <= m; d++) { const u = Math.exp(-0.5 * (d / k) ** 2); g += u; s += u * tr0[Math.min(M - 1, Math.max(0, i + pad + d)) * nt + q]; } out[i * nt + q] = s / g; } }
  let m = 0, rms = 0; for (let i = 0; i < n; i++) { const c = cols[i + pad]; rms += c.r[c.r.length - 1] ** 2; m++; } rms = Math.sqrt(rms / m);   // rms echo of the initial rock: reference of the noise
  return { cols: cols.slice(pad, n + pad), amp: out, noise: fsm3sNoise(n, nt, dt, o.f, o.seed || 1), rms, t0: w[0], dt, nt, n, ds, len };
}
function fsm3sVel(c, t) { const q = c.t.length - 1; if (t < c.t[0]) return c.cw; if (t >= c.t[q]) return c.rock.vp; let a = 0, b = q; while (b - a > 1) { const m = (a + b) >> 1; if (c.t[m] <= t) a = m; else b = m; } return c.vp[a]; }   // P velocity at the time t of a column
// Random noise of the band of the wavelet, rms 1, the same for the same seed
function fsm3sNoise(n, nt, dt, f, seed) {
  let a = seed | 0; const rnd = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }, h = Math.ceil(1.6 / f / dt), w = Array.from({ length: 2 * h + 1 }, (_, i) => fsm3sRicker((i - h) * dt, f)), g = Math.sqrt(w.reduce((s, v) => s + v * v, 0)), out = new Float32Array(n * nt), x = new Float64Array(nt + 2 * h);
  for (let i = 0; i < n; i++) { for (let q = 0; q < x.length; q++) x[q] = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()); for (let q = 0; q < nt; q++) { let s = 0; for (let k = 0; k <= 2 * h; k++) s += w[k] * x[q + k]; out[i * nt + q] = s / g; } } return out;
}
