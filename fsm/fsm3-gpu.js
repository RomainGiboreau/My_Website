// SPDX-License-Identifier: MIT
// 3D forward stratigraphic model on a graphics card (WebGPU). Same scheme as fsm3Run of fsm3-core.js, in single precision (spec specs/2026-12-22-fsm-pinn.md, section 23).
// What is done against round-off (32-bit numbers keep about 7 digits): no altitude is carried as one number, the surface is the value at the start of the output step plus its change since then; the initial rock is stored
// as what was eroded from it, not as 5000 m minus something; volumes brought, produced and dissolved are read back at each output step and summed in double precision, so the residual given at the end is the true one.
// One read-back per output step (surface, budgets, fastest change); everything else stays on the card.
function FSM3_GPU(S) {   // S: the shared functions of the section core and what FSM3_CORE returns
"use strict";
const { fsmLithoCheck, fsm3WaveSet, FSM3_RHO, FSM3_CLOUD, FSM3_CERC, FSM3_SMAX, FSM3_S0, fsm3RiverSet, FSM3_SWEEPS, FSM3_WLAG, FSM3_EPS, FSM_LAGMAX, FSM_PRODLAG, FSM_MAXSUB, fsmFaceTab, FSM_NF, FSM_DZF } = S, FSM3_COMPFRAC = 1, SLOT = 256, MAXIT = 1024;
// The card, or a reason why not. A software adapter is refused unless soft is true (tests): it is slower than the processor version.
async function fsm3GpuDevice(soft) {
  if (typeof navigator === 'undefined' || !navigator.gpu) return { why: 'this browser has no WebGPU' };
  let ad = null; try { ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (e) { return { why: e.message }; } if (!ad) return { why: 'WebGPU finds no graphics card' };
  const f = ad.info || {}, isSoft = !!(ad.isFallbackAdapter || f.isFallbackAdapter || /swiftshader|llvmpipe|software|basic render/i.test([f.vendor, f.architecture, f.device, f.description].join(' '))); if (isSoft && !soft) return { why: 'WebGPU only has a software adapter here' };
  const lim = { maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize };
  try { const dev = await ad.requestDevice({ requiredLimits: lim }); return { dev, name: [f.vendor, f.architecture, f.description].filter(Boolean).join(' ') || 'unnamed card', soft: isSoft }; } catch (e) { return { why: e.message }; }
}
const flt = v => { const s = String(Math.fround(v)); return /[.e]/.test(s) ? s : s + '.0'; }, arr = v => `array<f32, ${v.length}>(${Array.from(v, flt).join(', ')})`;
// Fields per cell (C) and per cell and sediment (V), stored one after the other
const CF = ['HB', 'HD', 'DH', 'PR', 'EX', 'SX', 'SY', 'QX', 'QY', 'RX', 'RY'], CR = ['WV', 'WQ', 'WV2', 'WQ2', 'WO', 'WT', 'WB', 'RW'], VF = ['PHI', 'D', 'AV', 'LOOSE', 'DS', 'PK', 'G', 'GX', 'GY'];
function shader(c, tab, NT, riv, TR, ft, TF) {   // CR: fields of the rivers, after the others, only if there are rivers; TR: place of their tables in T
  const K = c.lith.length, mix = c.prod && c.prod.mix, N = c.NX * c.NY, i = v => v + 'i', isl = f => c.lith.map((_, k) => (f(k) ? 1 : 0)), cu = c.current || null, sh = tab && c.shore && c.shore.f > 0 ? c.shore : null, w = c.waves, dx = c.Lx / c.NX, dy = c.Ly / c.NY, dl = c.diss ? [].concat(c.diss.lith) : [], zb = tab ? tab.zb : c.zb || 0;
  return `
const NX = ${i(c.NX)}; const NY = ${i(c.NY)}; const N = ${i(N)}; const NL = ${i(c.nt + 1)}; const K = ${i(K)}; const HS = ${flt(c.Hs)}; const HA = ${flt(c.ha)}; const DEL = ${flt(c.delta)}; const ZB = ${flt(zb)}; const E2PI = ${flt(Math.exp(-2 * Math.PI))};
${CF.concat(riv ? CR : []).map((n, q) => `const ${n} = ${i(q * N)};`).join(' ')} ${VF.map((n, q) => `const ${n} = ${i(q * N * K)};`).join(' ')}
const B_PROD = 0i; const B_DISS = ${i(N * K)}; const B_BRK = ${i(2 * N * K)}; const B_ROCK = ${i(2 * N * K + N)}; const B_CLAMP = ${i(2 * N * K + 2 * N)}; const B_RATE = ${i(2 * N * K + 3 * N)}; const B_Q = ${i(2 * N * K + 4 * N)}; const B_LAT = ${i(2 * N * K + 5 * N)}; const B_CUR = ${i(3 * N * K + 5 * N)}; const B_RH = ${i((cu ? 4 : 3) * N * K + 5 * N)};
const KC = ${arr(c.lith.map(l => l.Kc))}; const KM = ${arr(c.lith.map(l => l.Km))}; const KW = ${arr(c.lith.map(l => l.Kw || 0))}; const D0 = ${arr(c.lith.map(l => l.d0))}; const C0 = ${arr(c.c0)}; const W = ${arr(c.rock.W)}; const ZC = ${arr(c.rock.zc)};
const MIXABLE = array<i32, ${K}>(${isl(k => c.rock.zc[k] !== 0).join(', ')}); const KR = ${i(mix ? mix.lith[2] : -1)}; const KG = ${i(mix ? mix.lith[1] : -1)}; const KMUD = ${i(mix ? mix.lith[0] : -1)};
struct Sub { E: f32, dt: f32, sdt: f32, first: i32, lt: i32, gs: f32, cx: f32, cy: f32 }
struct Vec { v: array<f32, ${K}> }
@group(0) @binding(0) var<uniform> u: Sub;
@group(0) @binding(1) var<uniform> it: vec4<i32>;
@group(0) @binding(2) var<storage, read_write> lay: array<f32>;   // [(cell*NL + l)*K + k], m; l = 0: rock removed from the initial substrate
@group(0) @binding(3) var<storage, read_write> C: array<f32>;
@group(0) @binding(4) var<storage, read_write> V: array<f32>;     // [field + cell*K + k]
@group(0) @binding(5) var<storage, read_write> I: array<i32>;     // top layer [cell], then highest consolidated layer [N + cell*K + k]
@group(0) @binding(6) var<storage, read_write> B: array<f32>;     // budgets of the output step
@group(0) @binding(7) var<storage, read> T: array<f32>;           // input per row and sediment (m per explicit step and unit of dt: see src), then the wave tables
fn thick(a: i32, l: i32, k: i32) -> f32 { let v = lay[(a * NL + l) * K + k]; if (l == 0) { return max(0.0, HS * C0[k] - v); } return v; }
fn colSum(a: i32, l: i32) -> f32 { var s = 0.0; for (var k = 0; k < K; k++) { s += thick(a, l, k); } return s; }
fn take(a: i32, l: i32, k: i32, q: f32) { let j = (a * NL + l) * K + k; if (l == 0) { lay[j] += q; } else { lay[j] = max(0.0, lay[j] - q); } }
fn surf(a: i32) -> f32 { return C[HB + a] + C[HD + a]; }
fn wave(z: f32) -> f32 { if (z <= 0.0) { return 1.0; } if (z >= ZB) { return 0.0; } return (exp(-6.2831853 * z / ZB) - E2PI) / (1.0 - E2PI); }
// composition of the top HA metres
fn comp(a: i32) -> Vec {
  var o: Vec; var tp = I[a]; while (tp > 0 && colSum(a, tp) < 1e-7) { tp--; } I[a] = tp; var rem = HA; var tot = 0.0;
  for (var l = tp; l >= 0 && rem > 1e-6; l--) { let th = colSum(a, l); if (th <= 0.0) { continue; } let f = min(1.0, rem / th); for (var k = 0; k < K; k++) { o.v[k] += thick(a, l, k) * f; } rem -= th * f; tot += th * f; }
  for (var k = 0; k < K; k++) { if (tot > 0.0) { o.v[k] /= tot; } else { o.v[k] = C0[k]; } } return o;
}
fn mixLayer(a: i32) {
  var lb = 0; for (var k = 0; k < K; k++) { if (MIXABLE[k] == 1) { lb = max(lb, I[N + a * K + k]); } } var ac: Vec; var tot = 0.0; let tp = I[a];
  for (var pass_ = 0; pass_ < 2; pass_++) { var rem = HA; if (pass_ == 1 && tot <= 1e-6) { return; }
    for (var l = tp; l > lb && rem > 1e-6; l--) { let th = colSum(a, l); if (th <= 0.0) { continue; } let f = min(1.0, rem / th); rem -= th * f; var m = 0.0; let q = (a * NL + l) * K;
      for (var k = 0; k < K; k++) { if (MIXABLE[k] == 1) { let v = lay[q + k]; if (pass_ == 1) { m += v; } else { ac.v[k] += v * f; tot += v * f; } } }
      if (pass_ == 1) { for (var k = 0; k < K; k++) { if (MIXABLE[k] == 1) { lay[q + k] = lay[q + k] * (1.0 - f) + m * f * ac.v[k] / tot; } } } } }
}
${dl.length ? `const DL = array<i32, ${dl.length}>(${dl.join(', ')});
@compute @workgroup_size(64) fn diss(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } var room = surf(a) - u.E; if (room <= 0.0) { return; } let ph = comp(a);
  for (var q = 0; q < ${dl.length}; q++) { let k = DL[q]; var need = min(${flt(c.diss.R)} * u.dt * ph.v[k], room); let want = need;
    for (var l = I[a]; l >= 0 && need > 0.0; l--) { let tk = min(need, thick(a, l, k)); if (tk > 0.0) { if (l > I[N + a * K + k]) { V[LOOSE + a * K + k] -= tk; } take(a, l, k, tk); need -= tk; } }
    let d = want - need; C[HD + a] -= d; room -= d; B[B_DISS + a * K + k] += d; }
}` : ''}
${tab ? `const NT = ${i(NT)}; const TB = ${i(c.NY * K)};
fn at(f: i32, z: f32) -> f32 { let x = min(max(z, 0.05) / 0.05, f32(NT) - 1.001); let j = i32(floor(x)); let p = TB + f * NT + j; return T[p] + (T[p + 1] - T[p]) * (x - f32(j)); }
const SPR = ${flt(tab.nu)}; const SMAX = ${flt(FSM3_SMAX)};
var<workgroup> wF: array<f32, NY>; var<workgroup> wR: array<f32, NY>; var<workgroup> wK: array<f32, NY>; var<workgroup> wN: array<f32, NY>; var<workgroup> wT: array<f32, NY>; var<workgroup> wX: array<f32, NY>;
fn fric(v: f32, z: f32, cs: f32) -> f32 { ${w.fw > 0 ? `let b = at(2, z) * sqrt(cs); let r = 1.0 + 0.5 * sqrt(v) * ${flt(dx)} / (b * b * b); return v / (r * r);` : 'return v;'} }
// the march of fsm3Waves: one thread per row, all rows in one workgroup, in step from column to column
@compute @workgroup_size(${c.NY}) fn waves(@builtin(local_invocation_id) id: vec3<u32>) {
  let j = i32(id.x); for (var i = 0; i < NX; i++) { let a = i + NX * j; C[EX + a] = 0.0; C[RX + a] = 0.0; C[RY + a] = 0.0; }
  for (var side = 0; side < ${w.from === 'both' ? 2 : 1}; side++) { let dir = select(1, -1, side == 0); wF[j] = ${flt(tab.F0)}; wR[j] = ${flt(tab.F0)}; wK[j] = ${flt(tab.s0)};
    for (var q = 0; q < NX; q++) {
      let i = select(q, NX - 1 - q, side == 0); let a = i + NX * j; let z = u.E - surf(a); let kn = 1.0 / at(1, max(z, ${flt(tab.zr)})); wN[j] = kn; let sn = clamp(wK[j] / kn, -SMAX, SMAX); let cs = sqrt(1.0 - sn * sn); var f = min(wF[j], ${flt(tab.E0)} * cs); C[EX + a] = max(C[EX + a], min(1.0, f / ${flt(tab.E0)} / cs));
      var st = 0.0; if (z > 0.0) { let hb = 0.78 * z; st = hb * hb * at(0, z) * cs; }
      if (z < ${flt(-w.H0)}) { f = 0.0; } else if (f > st) { f = st + (f - st) * ${flt(tab.a)}; } else if (z < ZB) { f = fric(f, z, cs); } wF[j] = f;
      ${sh ? `var g = min(wR[j], ${flt(2 * tab.E0)} * cs); var loss = 0.0; var b = a; if (z <= 0.0) { loss = g; g = 0.0; if (q > 0) { b = a - dir; } } else if (g > st) { loss = g - st; g = st; } else if (z < ZB) { g = fric(g, z, cs); } wR[j] = g;
      if (loss > 0.0) { let ii = b % NX; let l = select(b, b - 1, ii > 0); let r = select(b, b + 1, ii < NX - 1); let d = select(b, b - NX, j > 0); let up = select(b, b + NX, j < NY - 1); let gx = drop0(r, l) / (f32(r - l) * ${flt(dx)}); var gy = 0.0; if (up > d) { gy = drop0(up, d) / (f32((up - d) / NX) * ${flt(dy)}); }
        let sl = max(${flt(FSM3_S0)}, sqrt(gx * gx + gy * gy)); let tx = -gy / sl; let ty = gx / sl; let m = ${flt(FSM3_CERC / dx)} * loss * (f32(dir) * cs * tx + sn * ty); C[RX + b] += m * tx; C[RY + b] += m * ty; }` : ''}
      ${c.NY > 1 ? `workgroupBarrier(); for (var n = 0; n < ${tab.n}; n++) { let s2 = clamp(wK[j] / wN[j], -SMAX, SMAX); let c2 = sqrt(1.0 - s2 * s2); wT[j] = s2 / c2; wX[j] = wN[j] * c2; workgroupBarrier();
        let p = max(j - 1, 0); let r = min(j + 1, NY - 1); let vp = 0.5 * (wT[p] + wT[j]); let vr = 0.5 * (wT[j] + wT[r]); let ds = ${flt(dx / tab.n / dy)};
        let nF = max(0.0, wF[j] - ds * (vr * select(wF[r], wF[j], vr > 0.0) - vp * select(wF[j], wF[p], vp > 0.0)) + SPR * (wF[r] - 2.0 * wF[j] + wF[p])); let nR = max(0.0, wR[j] - ds * (vr * select(wR[r], wR[j], vr > 0.0) - vp * select(wR[j], wR[p], vp > 0.0)) + SPR * (wR[r] - 2.0 * wR[j] + wR[p]));
        let nK = wK[j] + SPR * (wK[r] - 2.0 * wK[j] + wK[p]) + ds * 0.5 * ((wX[r] - wX[p]) + max(abs(wT[j]), abs(wT[r])) * (wK[r] - wK[j]) - max(abs(wT[p]), abs(wT[j])) * (wK[j] - wK[p])); workgroupBarrier(); wF[j] = nF; wR[j] = nR; wK[j] = nK; workgroupBarrier(); }` : ''}
    } }
}
${sh ? `fn drop0(a: i32, b: i32) -> f32 { return (C[HB + a] - C[HB + b]) + (C[HD + a] - C[HD + b]); }
const SAND = array<i32, ${K}>(${isl(k => sh.lith.includes(k)).join(', ')});
@compute @workgroup_size(64) fn smooth_(@builtin(global_invocation_id) id: vec3<u32>) {   // fsm3Smooth
  let a = i32(id.x); if (a >= N) { return; } let i = a % NX; let j = a / NX; var x = 0.0; var y = 0.0;
  for (var q = -1; q < 2; q++) { for (var p = -1; p < 2; p++) { let b = clamp(i + p, 0, NX - 1) + NX * clamp(j + q, 0, NY - 1); let w = f32((2 - abs(p)) * (2 - abs(q))) / 16.0; x += w * C[RX + b]; y += w * C[RY + b]; } } C[QX + a] = x; C[QY + a] = y; B[B_Q + a] = max(abs(x), abs(y));
}
fn jx(a: i32) -> f32 { return 0.5 * (C[QX + a - 1] + C[QX + a]) * ${flt(sh.f / dx)}; }   // drift through the face between a - 1 and a, m/yr over the cell
fn jy(a: i32) -> f32 { if (a < NX) { return C[QY + a] * ${flt(sh.f / dy)}; } if (a >= N) { return C[QY + a - NX] * ${flt(sh.f / dy)}; } return 0.5 * (C[QY + a - NX] + C[QY + a]) * ${flt(sh.f / dy)}; }` : ''}` : ''}
${cu ? `const CS = ${arr(cu.S.map(v => v * c.Ly))}; const TD = ${arr(cu.td)}; const TE = ${arr(cu.te)};
var<workgroup> cX: array<f32, NY>; var<workgroup> cW: array<f32, NX>; var<workgroup> cC: array<f32, NX>; var<workgroup> cE: array<f32, NX>; var<workgroup> cL: array<f32, K>; var<workgroup> cQ: f32;
fn coreX(j: i32) -> f32 { let o = NX * j; var i = 0; for (var q = 1; q < NX; q++) { if (surf(o + q) > surf(o + i)) { i = q; } } for (i++; i < NX; i++) { let b = u.E - surf(o + i); if (b >= ${flt(cu.depth)}) { let a = u.E - surf(o + i - 1); return (f32(i) - 0.5 + clamp((${flt(cu.depth)} - a) / (b - a), 0.0, 1.0)) * ${flt(dx)}; } } return -1.0; }
// bottom current of fsm3Run: one thread per column of the map, row after row downstream; thread 0 keeps the account of the load
@compute @workgroup_size(${c.NX}) fn current(@builtin(local_invocation_id) id: vec3<u32>) {
  let i = i32(id.x); for (var j = i; j < NY; j += NX) { cX[j] = coreX(j); } if (i == 0) { for (var k = 0; k < K; k++) { cL[k] = CS[k]; } } workgroupBarrier();
  for (var j = 0; j < NY; j++) { let a = i + NX * j; let xc = cX[j]; var p = j; var n = j; if (j > 0) { if (cX[j - 1] >= 0.0) { p = j - 1; } } if (j < NY - 1) { if (cX[j + 1] >= 0.0) { n = j + 1; } } var sl = 0.0; if (n > p) { sl = (cX[n] - cX[p]) / (f32(n - p) * ${flt(dy)}); } let cs = 1.0 / sqrt(1.0 + sl * sl);
    for (var k = 0; k < K; k++) { var w = 0.0; var q = 0.0; var er = 0.0;
      if (xc >= 0.0 && surf(a) < u.E) { let d = ((f32(i) + 0.5) * ${flt(dx)} - xc) * cs; let v = ${flt(cu.U)} * exp(-(d * d) / ${flt(cu.half ** 2)}); let tau = ${flt(FSM3_RHO * cu.Cd)} * v * v; q = exp(-(d * d) / ${flt((FSM3_CLOUD * cu.half) ** 2)}); if (tau < TD[k]) { w = (1.0 - tau / TD[k]) * q * select(1.0, ${flt(1 - cu.side)}, d < 0.0); }
        var need = ${flt(cu.M)} * clamp(tau / TE[k] - 1.0, 0.0, 1.0) * u.dt; if (need > 0.0) { let want = need; var rem = HA; for (var l = max(I[a], u.lt); l > I[N + a * K + k] && need > 0.0 && rem > 0.0; l--) { let th = colSum(a, l); let tk = min(need, thick(a, l, k)); take(a, l, k, tk); need -= tk; rem -= th; } er = want - need; C[HD + a] -= er; V[LOOSE + a * K + k] -= er; } }
      cW[i] = w; cC[i] = q; cE[i] = er; workgroupBarrier();
      if (i == 0) { var sw = 0.0; var sc = 0.0; var se = 0.0; for (var m = 0; m < NX; m++) { sw += cW[m]; sc += cC[m]; se += cE[m]; } var t = 0.0; if (sw > 0.0) { t = cL[k] * (1.0 - exp(-${flt(dy / cu.La)} / cs * sw / sc)); cQ = t / sw / ${flt(dx * dy)}; } else { cQ = 0.0; } cL[k] += se * ${flt(dx * dy)} / u.dt - t; } workgroupBarrier();
      let e = cQ * w * u.dt; if (e > 0.0) { lay[(a * NL + u.lt) * K + k] += e; V[LOOSE + a * K + k] += e; C[HD + a] += e; I[a] = max(I[a], u.lt); B[B_RATE + a] = max(B[B_RATE + a], cQ * w); } B[B_CUR + a * K + k] += e - er; workgroupBarrier(); } }
}` : ''}
${riv ? `// rivers (fsm3River): sweeps go from the fields WV, WQ to WV2, WQ2 and back, an even number of them
const KWR = ${arr(riv.Kw)}; const TR = ${i(TR)}; const NKX = ${i(riv.kx.length)}; const NKY = ${i(riv.ky.length)}; const WX = ${flt(dy / dx)}; const WY = ${flt(dx / dy)};
fn fv(o: i32) -> i32 { return select(WV, WV2, (it.x + o) % 2 == 1); } fn fq(o: i32) -> i32 { return select(WQ, WQ2, (it.x + o) % 2 == 1); }
@compute @workgroup_size(64) fn wlevel(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let f = fv(0); let g = fv(1); let h = surf(a); if (h < u.E) { C[g + a] = u.E; return; } let i = a % NX; var m = 1e30; if (i > 0) { m = min(m, C[f + a - 1]); } if (i < NX - 1) { m = min(m, C[f + a + 1]); } if (a >= NX) { m = min(m, C[f + a - NX]); } if (a < N - NX) { m = min(m, C[f + a + NX]); } C[g + a] = max(h, m + ${flt(FSM3_EPS)});
}
@compute @workgroup_size(64) fn wout(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let g = fv(1); let z = C[g + a]; let i = a % NX; var s = 0.0;
  if (surf(a) >= u.E) { if (i > 0) { s += max(0.0, z - C[g + a - 1]) * WX; } if (i < NX - 1) { s += max(0.0, z - C[g + a + 1]) * WX; } if (a >= NX) { s += max(0.0, z - C[g + a - NX]) * WY; } if (a < N - NX) { s += max(0.0, z - C[g + a + NX]) * WY; } }
  var o = 0.0; if (s > 0.0) { o = C[fq(0) + a] / s; } C[WO + a] = o;
}
@compute @workgroup_size(64) fn wflow(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let g = fv(1); let z = C[g + a]; let i = a % NX; var s = 0.0;
  if (i > 0) { s += C[WO + a - 1] * max(0.0, C[g + a - 1] - z) * WX; } else { s = T[TR + a / NX]; } if (i < NX - 1) { s += C[WO + a + 1] * max(0.0, C[g + a + 1] - z) * WX; } if (a >= NX) { s += C[WO + a - NX] * max(0.0, C[g + a - NX] - z) * WY; } if (a < N - NX) { s += C[WO + a + NX] * max(0.0, C[g + a + NX] - z) * WY; } C[fq(1) + a] = s;
}
@compute @workgroup_size(64) fn wspec(@builtin(global_invocation_id) id: vec3<u32>) {   // specific discharge, in WO
  let a = i32(id.x); if (a >= N) { return; } let z = C[WV + a]; let i = a % NX; var x = 0.0; var y = 0.0; if (i > 0) { x = max(x, z - C[WV + a - 1]); } if (i < NX - 1) { x = max(x, z - C[WV + a + 1]); } if (a >= NX) { y = max(y, z - C[WV + a - NX]); } if (a < N - NX) { y = max(y, z - C[WV + a + NX]); }
  x /= ${flt(dx)}; y /= ${flt(dy)}; let s = x * ${flt(dy)} + y * ${flt(dx)}; var o = 0.0; if (surf(a) < u.E) { o = C[WQ + a] / ${flt(dy)}; } else if (s > 0.0) { o = C[WQ + a] * sqrt(x * x + y * y) / s; } C[WO + a] = o;
}
fn mir(p: i32, n: i32) -> i32 { var i = p; while (i < 0 || i >= n) { if (i < 0) { i = -1 - i; } else { i = 2 * n - 1 - i; } } return i; }
@compute @workgroup_size(64) fn wblurx(@builtin(global_invocation_id) id: vec3<u32>) { let a = i32(id.x); if (a >= N) { return; } let i = a % NX; let o = WO + a - i; let q = TR + NY; var s = T[q] * C[WO + a]; for (var k = 1; k < NKX; k++) { s += T[q + k] * (C[o + mir(i - k, NX)] + C[o + mir(i + k, NX)]); } C[WT + a] = s; }
@compute @workgroup_size(64) fn wblury(@builtin(global_invocation_id) id: vec3<u32>) {   // then the extra diffusivity for Kw = 1
  let a = i32(id.x); if (a >= N) { return; } let i = a % NX; let j = a / NX; let q = TR + NY + NKX; var s = T[q] * C[WT + a]; for (var k = 1; k < NKY; k++) { s += T[q + k] * (C[WT + mir(j - k, NY) * NX + i] + C[WT + mir(j + k, NY) * NX + i]); } s = min(s, ${flt(riv.cap)}); C[WB + a] = s; C[RW + a] = pow(s / ${flt(riv.q0)}, ${flt(riv.m)}) * 0.5 * (1.0 + tanh(clamp((surf(a) - u.E) / DEL, -20.0, 20.0)));
}` : ''}
// mean of D over the altitudes between two cells (fsmFaceD): integrals tabulated in T, two tables per sediment
const TF = ${i(TF)}; const NF = ${i(FSM_NF)}; const ZLO = ${flt(ft.zlo)}; const ZHI = ${flt(ft.zhi)}; const ZST = ${flt(ft.st)};
fn ftab(o: i32, z: f32) -> f32 { let f = clamp((z - ZLO) / ZST, 0.0, f32(NF) - 0.001); let q = i32(floor(f)); return T[o + q] + (f - f32(q)) * (T[o + q + 1] - T[o + q]); }
fn primA(k: i32, z: f32) -> f32 { if (z < ZLO) { let x = (z - ZLO) / D0[k]; var e = x * (1.0 + 0.5 * x); if (abs(x) > 1e-2) { e = exp(x) - 1.0; } return KM[k] * exp(ZLO / D0[k]) * e * D0[k]; } if (z >= ZHI) { return T[TF + (2 * k + 1) * (NF + 1) - 1] + KC[k] * (z - ZHI); } return ftab(TF + 2 * k * (NF + 1), z); }
fn faceD(k: i32, a: i32, b: i32) -> f32 { let u1 = surf(a) - u.E; let u2 = surf(b) - u.E; let df = drop(a, b); let d1 = V[D + a * K + k]; let d2 = V[D + b * K + k]; if (abs(df) < ${flt(FSM_DZF)}) { return 0.5 * (d1 + d2); }
  var e = 0.5 * (C[EX + a] + C[EX + b]); if (u1 > 0.0) { e = C[EX + b]; } else if (u2 > 0.0) { e = C[EX + a]; } let o = TF + (2 * k + 1) * (NF + 1); return (primA(k, u1) - primA(k, u2) + e * (ftab(o, u1) - ftab(o, u2))) / df; }
// frozen for the lagged step: composition, production, diffusivities, stock that can leave
@compute @workgroup_size(64) fn prep(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let ph = comp(a); if (u.first == 1) { mixLayer(a); }
  let dp = u.E - surf(a); let fw = ${zb > 0 ? 'C[EX + a] * wave(dp)' : '0.0'}; let en = select(0.0, fw, dp > 0.0); var pr = 0.0;
  ${c.prod ? `if (dp > 0.0) { pr = min(${flt(c.prod.gm)} * tanh(${flt(c.prod.I0Ik)} * exp(-${flt(c.prod.k)} * dp)) * ${mix ? `(${flt(mix.calm)} + ${flt(1 - mix.calm)} * en)` : '1.0'} * u.dt, dp); }
  ${mix ? `let mud = ${flt(mix.mudMax)} * max(0.0, 1.0 - en / ${flt(mix.eMud)}); let reef = clamp((en - ${flt(mix.eMud)}) / ${flt(mix.eReef - mix.eMud)}, 0.0, 1.0); V[PK + a * K + KMUD] = pr * mud; V[PK + a * K + KG] = pr * (1.0 - mud - reef); V[PK + a * K + KR] = pr * reef;` : `V[PK + a * K + ${c.prod.lith}] = pr;`}` : ''}
  C[PR + a] = pr; C[DH + a] = 0.0; let w = 0.5 * (1.0 + tanh(clamp(-dp / DEL, -20.0, 20.0))); let ex = select(fw, 1.0, dp < 0.0);
  for (var k = 0; k < K; k++) { let j = a * K + k; V[PHI + j] = ph.v[k]; V[D + j] = KC[k] * w + (KM[k] * exp(-max(dp, 0.0) / D0[k]) + KW[k] * fw) * (1.0 - w); V[DS + j] = 0.0;
    let want = W[k] * u.dt * ph.v[k] * ex; var deep = 0.0; for (var l = I[N + j]; l >= 0 && deep < want; l--) { deep += thick(a, l, k); } V[AV + j] = max(0.0, V[LOOSE + j]) + min(want, deep); }
}
@compute @workgroup_size(64) fn faces(@builtin(global_invocation_id) id: vec3<u32>) {   // D on the faces to a - 1 and to a - NX
  let a = i32(id.x); if (a >= N) { return; } for (var k = 0; k < K; k++) { let j = a * K + k; var x = 0.0; var y = 0.0; if (a % NX > 0) { x = faceD(k, a - 1, a); } if (a >= NX) { y = faceD(k, a - NX, a); } ${riv ? 'if (a % NX > 0) { x += KWR[k] * select(C[RW + a], C[RW + a - 1], drop(a - 1, a) > 0.0); } if (a >= NX) { y += KWR[k] * select(C[RW + a], C[RW + a - NX], drop(a - NX, a) > 0.0); }' : ''} V[GX + j] = x; V[GY + j] = y; }
}
fn drop(a: i32, b: i32) -> f32 { return (C[HB + a] - C[HB + b]) + ((C[HD + a] - C[HD + b]) + (C[DH + a] - C[DH + b])); }   // differences first: the large part cancels exactly
// explicit step, part 1: drops on the faces and share of the wanted outflow that the cell holds
@compute @workgroup_size(64) fn share(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let i = a % NX; var w = 0.0; var e = 0.0; var s = 0.0; var n = 0.0;
  if (i > 0) { w = drop(a - 1, a) * u.cx; } if (i < NX - 1) { e = drop(a, a + 1) * u.cx; } if (a >= NX) { s = drop(a - NX, a) * u.cy; } if (a < N - NX) { n = drop(a, a + NX) * u.cy; } C[SX + a] = w; C[SY + a] = s; ${sh ? 'let r = u.dt * u.gs; var jo = 0.0; if (i > 0) { jo += max(0.0, -jx(a)); } if (i < NX - 1) { jo += max(0.0, jx(a + 1)); }' : ''}
  for (var k = 0; k < K; k++) { let j = a * K + k; var o = max(0.0, -w) * V[GX + j] + max(0.0, -s) * V[GY + j]; if (i < NX - 1) { o += max(0.0, e) * V[GX + j + K]; } if (a < N - NX) { o += max(0.0, n) * V[GY + j + NX * K]; }
    ${sh ? `if (SAND[k] == 1) { o += r * (jo + max(0.0, -jy(a)) + max(0.0, jy(a + NX))); }` : ''}
    let f = V[PHI + j]; let wt = o * f; var g = 0.0; if (wt > 1e-20) { let can = max(0.0, V[AV + j] + V[DS + j] + V[PK + j] * u.gs * f32(it.x + 1)); g = select(f, can / o, wt > can); } V[G + j] = g; }
}
// part 2: balance of the cell; what a face takes from one side it gives to the other
@compute @workgroup_size(64) fn move_(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } let i = a % NX; let w = C[SX + a]; let s = C[SY + a]; var e = 0.0; var n = 0.0; if (i < NX - 1) { e = C[SX + a + 1]; } if (a < N - NX) { n = C[SY + a + NX]; } var tot = 0.0; var reef = 0.0;
  for (var k = 0; k < K; k++) { let j = a * K + k; let g = V[G + j]; var q = 0.0; var o = 0.0;
    if (i > 0) { let x = V[GX + j]; if (w > 0.0) { q += w * x * V[G + j - K]; } else { o -= w * x * g; } }
    if (i < NX - 1) { let x = V[GX + j + K]; if (e < 0.0) { q -= e * x * V[G + j + K]; } else { o += e * x * g; } }
    if (a >= NX) { let y = V[GY + j]; if (s > 0.0) { q += s * y * V[G + j - NX * K]; } else { o -= s * y * g; } }
    if (a < N - NX) { let y = V[GY + j + NX * K]; if (n < 0.0) { q -= n * y * V[G + j + NX * K]; } else { o += n * y * g; } }
    ${sh ? `if (SAND[k] == 1) { let r = u.dt * u.gs; var lat = 0.0;   // longshore drift; the sides y = 0 and y = Ly are open
      if (i > 0) { let x = jx(a); if (x > 0.0) { q += r * x * V[G + j - K]; } else { o -= r * x * g; } } if (i < NX - 1) { let x = jx(a + 1); if (x < 0.0) { q -= r * x * V[G + j + K]; } else { o += r * x * g; } }
      let y = jy(a); if (y > 0.0) { if (a < NX) { q += r * y * g; lat += r * y * g; } else { q += r * y * V[G + j - NX * K]; } } else { o -= r * y * g; if (a < NX) { lat += r * y * g; } }
      let t = jy(a + NX); if (t < 0.0) { if (a >= N - NX) { q -= r * t * g; lat -= r * t * g; } else { q -= r * t * V[G + j + NX * K]; } } else { o += r * t * g; if (a >= N - NX) { lat -= r * t * g; } } if (lat != 0.0) { B[B_LAT + j] += lat; } }` : ''}
    if (i == 0) { q += T[(a / NX) * K + k] * u.dt * u.gs; }   // river input
    tot += q - o; if (k == KR) { reef = q; V[DS + j] -= o; } else { V[DS + j] += q - o; } }
  if (KR >= 0) { V[DS + a * K + KG] += reef; B[B_BRK + a] += reef; }   // reef debris arrives as grains
  C[DH + a] += tot + (C[PR + a] - u.sdt) * u.gs;
}
// end of the lagged step: deposit in the layer of the output step, or erosion from the top down
@compute @workgroup_size(64) fn settle(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } var sum = -u.sdt; var r = B[B_RATE + a];
  for (var k = 0; k < K; k++) { let j = a * K + k; let dep = V[DS + j] + V[PK + j]; sum += dep; r = max(r, abs(dep) / u.dt); B[B_PROD + j] += V[PK + j];
    if (dep > 0.0) { lay[(a * NL + u.lt) * K + k] += dep; V[LOOSE + j] += dep; I[a] = max(I[a], u.lt); }
    else if (dep < 0.0) { var need = -dep; for (var l = max(I[a], u.lt); l >= 0 && need > 0.0; l--) { let tk = min(need, thick(a, l, k)); if (tk > 0.0) { take(a, l, k, tk); need -= tk; if (l <= I[N + j]) { B[B_ROCK + a] += tk; } else { V[LOOSE + j] -= tk; } } } B[B_CLAMP + a] += need; } }
  C[HD + a] += sum; B[B_RATE + a] = r; ${riv ? 'B[B_RH + a] = max(B[B_RH + a], abs(sum) / u.dt);' : ''}
}
// end of the output step: consolidation, loose stock summed afresh, surface folded into its base value
@compute @workgroup_size(64) fn harden(@builtin(global_invocation_id) id: vec3<u32>) {
  let a = i32(id.x); if (a >= N) { return; } for (var k = 0; k < K; k++) { let j = a * K + k; var over = 0.0; for (var l = u.lt; l > I[N + j]; l--) { if (over >= ZC[k]) { I[N + j] = l; break; } over += colSum(a, l); } var z = 0.0; for (var l = u.lt; l > I[N + j]; l--) { z += thick(a, l, k); } V[LOOSE + j] = z; }
  C[HB + a] += C[HD + a]; C[HD + a] = 0.0; let ph = comp(a); for (var k = 0; k < K; k++) { V[PHI + a * K + k] = ph.v[k]; }   // read back as the surface sediment of the step
}`;
}
// c: as fsm3Run, with a subsidence and a sea level that depend on time only. opt: {device (from fsm3GpuDevice), frame(f): as fsm3Run, lay only when wantLay(n) is true, wantLay, cancelled()}. Returns the same fields as fsm3Run.
async function fsm3RunGpu(c, opt) {
  fsmLithoCheck({ ...c, L: c.Lx, N: c.NX * c.NY, Q: () => 0, s: () => 0, h0: () => 0 }); const dev = opt.device, NX = c.NX, NY = c.NY, N = NX * NY, K = c.lith.length, NL = c.nt + 1, dx = c.Lx / NX, dy = c.Ly / NY, area = dx * dy, dtOut = c.T / c.nt, GB = GPUBufferUsage, q = dev.queue;
  const layB = N * NL * K * 4; if (layB > dev.limits.maxStorageBufferBindingSize) throw new Error(`the layers need ${(layB / 1e6).toFixed(0)} MB in one block, the card gives ${(dev.limits.maxStorageBufferBindingSize / 1e6).toFixed(0)}`);
  const x = Float64Array.from({ length: NX }, (_, i) => (i + 0.5) * dx), y = Float64Array.from({ length: NY }, (_, j) => (j + 0.5) * dy), h0 = new Float64Array(N); for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) h0[i + NX * j] = c.h0(x[i], y[j]);
  const share = (c.src || []).map(s => { const lo = Math.max(0, s.y - s.w / 2), hi = Math.min(c.Ly, s.y + s.w / 2); if (!(hi > lo)) throw new Error('FSM 3D input: a source lies outside the map'); return Float64Array.from(y, v => Math.max(0, Math.min(hi, v + dy / 2) - Math.max(lo, v - dy / 2)) / (hi - lo)); });
  const tab = c.waves ? fsm3WaveSet(c.waves, NX, NY, dx, dy) : null, shore = tab && c.shore && c.shore.f > 0 ? c.shore : null, NT = tab ? Math.ceil(tab.zb / 0.05) + 2 : 0, TT0 = new Float32Array(NY * K + 3 * NT + 1); if (tab) for (let j = 0; j < NT; j++) { const z = Math.max(j, 1) * 0.05; TT0[NY * K + j] = tab.cg(z); TT0[NY * K + NT + j] = tab.cr(z); TT0[NY * K + 2 * NT + j] = tab.ub(z); }
  if (NY > 256) throw new Error('at most 256 cells along the coast on the card');
  if (c.current && NX > 256) throw new Error('at most 256 cells offshore on the card with a bottom current');
  const riv = c.river && (c.src || []).some(s => s.water > 0) ? fsm3RiverSet(c.river, c.src, share, NX, NY, dx, dy) : null, TR = TT0.length; if (riv && riv.B < 2 * Math.max(dx, NY > 1 ? dy : 0)) throw new Error('FSM 3D input: the channel belt must be at least two cells wide'); const T1 = riv ? [...TT0, ...riv.inQ, ...riv.kx, ...riv.ky] : Array.from(TT0), TF = T1.length, ft = fsmFaceTab(c, tab ? tab.zb : c.zb || 0); for (let k = 0; k < K; k++) for (const t of [ft.A[k], ft.B[k]]) for (const v of t) T1.push(v); const TT = Float32Array.from(T1);
  const nB = (c.current ? 4 : 3) * N * K + (riv ? 6 : 5) * N, nC = CF.length + (riv ? CR.length : 0), nR = nB + N + N * K, mk = (size, usage) => dev.createBuffer({ size, usage }), ST = GB.STORAGE | GB.COPY_DST | GB.COPY_SRC, all = [], add = b => { all.push(b); return b; };
  const bLay = add(mk(layB, ST)), bC = add(mk(nC * N * 4, ST)), bV = add(mk(VF.length * N * K * 4, ST)), bI = add(mk((N + N * K) * 4, ST)), bB = add(mk(nB * 4, ST)), bT = add(mk(TT.byteLength, ST)), bU = add(mk(SLOT * (FSM_MAXSUB + 1), GB.UNIFORM | GB.COPY_DST)), bIt = add(mk(SLOT * MAXIT, GB.UNIFORM | GB.COPY_DST)), bR = add(mk((nR + (riv ? N : 0)) * 4, GB.MAP_READ | GB.COPY_DST));
  try {
    dev.pushErrorScope('validation'); dev.pushErrorScope('out-of-memory');
    q.writeBuffer(bT, 0, TT); q.writeBuffer(bC, 0, Float32Array.from(h0)); if (riv) q.writeBuffer(bC, CF.length * N * 4, Float32Array.from(h0, z => Math.max(z, c.E(0)))); if (!tab) q.writeBuffer(bC, CF.indexOf('EX') * N * 4, new Float32Array(N).fill(1)); { const a = new Int32Array(MAXIT * SLOT / 4); for (let i = 0; i < MAXIT; i++) a[i * SLOT / 4] = i; q.writeBuffer(bIt, 0, a); }
    const mod = dev.createShaderModule({ code: shader(c, tab, NT, riv, TR, ft, TF) }), msg = (await mod.getCompilationInfo()).messages.filter(m => m.type === 'error'); if (msg.length) throw new Error('shader: ' + msg.slice(0, 3).map(m => `${m.lineNum}: ${m.message}`).join(' | '));
    const vis = GPUShaderStage.COMPUTE, bgl = dev.createBindGroupLayout({ entries: [0, 1].map(b => ({ binding: b, visibility: vis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: b ? 16 : 32 } })).concat([2, 3, 4, 5, 6].map(b => ({ binding: b, visibility: vis, buffer: { type: 'storage' } })), [{ binding: 7, visibility: vis, buffer: { type: 'read-only-storage' } }]) }), layout = dev.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const pipe = {}; await Promise.all(['prep', 'faces', 'share', 'move_', 'settle', 'harden'].concat(tab ? ['waves'] : [], shore ? ['smooth_'] : [], riv ? ['wlevel', 'wout', 'wflow', 'wspec', 'wblurx', 'wblury'] : [], c.current ? ['current'] : [], c.diss ? ['diss'] : []).map(async e => { pipe[e] = await dev.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: e } }); }));
    const bg = dev.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: bU, size: 32 } }, { binding: 1, resource: { buffer: bIt, size: 16 } }].concat([bLay, bC, bV, bI, bB, bT].map((b, k) => ({ binding: k + 2, resource: { buffer: b } }))) });
    for (const s of [1, 2]) { const e = await dev.popErrorScope(); if (e) throw new Error(e.message); void s; }
    const wg = Math.ceil(N / 64), flow = riv ? [new Float32Array(N)] : null;
    const inV = new Float64Array(K), prodK = new Float64Array(K), dissK = new Float64Array(K), latV = new Float64Array(K), curV = new Float64Array(K), hist = [Float32Array.from(h0)], sunk = [0], surf = [Uint8Array.from({ length: N * K }, (_, i) => Math.round(255 * c.c0[i % K]))]; let cumS = 0, rockV = 0, brkV = 0, clamp = 0, rate = 0, rateH = 0, qmax = 0, subs = 0, inner = 0, capped = false, h = hist[0];
    const layers = async () => { const b = mk(layB, GB.MAP_READ | GB.COPY_DST); try { const en = dev.createCommandEncoder(); en.copyBufferToBuffer(bLay, 0, b, 0, layB); q.submit([en.finish()]); await b.mapAsync(GPUMapMode.READ); const s = new Float32Array(b.getMappedRange()), o = Array.from({ length: K }, () => new Float64Array(N * NL)); for (let k = 0; k < K; k++) { const L = o[k], r0 = c.Hs * c.c0[k]; for (let i = 0; i < L.length; i++) L[i] = s[i * K + k]; for (let a = 0; a < N; a++) L[a * NL] = r0 - L[a * NL]; } return o; } finally { b.destroy(); } };
    for (let n = 0; n < c.nt; n++) {
      if (opt.cancelled && opt.cancelled()) return null; const t0 = n * dtOut, qin = new Float64Array(NY); (c.src || []).forEach((s, i) => { const Q = s.Q(t0 + dtOut / 2); for (let j = 0; j < NY; j++) qin[j] += Q * share[i][j] / dy; }); const fin = c.fin(t0 + dtOut / 2);   // input constant over an output step (value at its middle)
      for (let j = 0; j < NY; j++) { rate = Math.max(rate, qin[j] / dx, c.current ? c.current.M : 0); for (let k = 0; k < K; k++) { TT[j * K + k] = qin[j] * fin[k] / dx; inV[k] += qin[j] * fin[k] * dtOut * dy; } } q.writeBuffer(bT, 0, TT, 0, NY * K);
      // Largest value D can take during this output step, hence the largest stability sum, without a read-back at each lagged step: the highest cell of the map, raised by three times its fastest change so far, against the lowest sea level of the step
      let Emin = Infinity, hm = -Infinity; for (let i = 0; i <= 20; i++) Emin = Math.min(Emin, c.E(t0 + dtOut * i / 20)); for (let a = 0; a < N; a++) if (h[a] > hm) hm = h[a]; hm += 2 + 3 * rate * dtOut + (c.prod ? c.prod.gm * dtOut : 0) + (c.current ? 3 * c.current.S.reduce((a, b) => a + b, 0) * dtOut / c.current.half : 0);
      const wl = 0.5 * (1 + Math.tanh((hm - Emin) / c.delta)), Dm = Math.max(...c.lith.map(l => Math.max(l.Kc, l.Km + (l.Kw || 0)) * wl + (l.Km + (l.Kw || 0)) * (1 - wl))) + (riv ? riv.Kmax * (riv.cap / riv.q0) ** riv.m : 0), sm = 2 * Dm * (1 / dx ** 2 + (NY > 1 ? 1 / dy ** 2 : 0));
      // same rules for the lagged steps as on the processor
      const m0 = Math.ceil(Dm * dtOut / Math.min(dx, NY > 1 ? dy : dx) ** 2 / FSM_LAGMAX), mc = Math.ceil(rate * dtOut / (FSM3_COMPFRAC * c.ha)), ms = shore ? Math.ceil(dtOut * qmax * shore.f * Math.max(1 / (Math.min(dx, dy) * c.ha), 2 / FSM3_S0 / (0.5 * dy * dy))) : 1, mp = c.prod ? Math.ceil(0.5 * c.prod.gm * c.prod.k * dtOut / FSM_PRODLAG) : 1, mw = riv ? Math.ceil((n ? rateH : rate) * dtOut / FSM3_WLAG) : 1, m = Math.min(FSM_MAXSUB, Math.max(1, m0, mc, mp, ms, mw)); if (Math.max(mc, ms) > FSM_MAXSUB) capped = true; subs = Math.max(subs, m);
      const dt = dtOut / m, mi = Math.max(1, Math.ceil(dt * sm / 0.9), Math.ceil(Math.max(NX, NY) / m)), di = dt / mi; if (mi > MAXIT) throw new Error('too many explicit steps for one time step: add time steps'); inner += m * mi;
      const U = new ArrayBuffer(SLOT * m), F = new Float32Array(U), Z = new Int32Array(U); for (let s = 0; s < m; s++) { const p = s * SLOT / 4, sd = c.s(0, 0, t0 + (s + 1) * dt) * dt; cumS += sd; F[p] = c.E(t0 + s * dt); F[p + 1] = dt; F[p + 2] = sd; Z[p + 3] = s === 0 ? 1 : 0; Z[p + 4] = n + 1; F[p + 5] = 1 / mi; F[p + 6] = di / dx ** 2; F[p + 7] = di / dy ** 2; } q.writeBuffer(bU, 0, U);
      for (let s0 = 0; s0 < m; s0 += 40) {   // short submissions: the system stops a card that stays busy for seconds
        const en = dev.createCommandEncoder(); if (s0 === 0) en.clearBuffer(bB); const ps = en.beginComputePass();
        for (let s = s0; s < Math.min(m, s0 + 40); s++) { const go = (p, w, i) => { ps.setPipeline(pipe[p]); ps.setBindGroup(0, bg, [s * SLOT, (i || 0) * SLOT]); ps.dispatchWorkgroups(w); };
          if (c.diss) go('diss', wg); if (c.current) go('current', 1); if (riv) { for (let i = 0, k = n + s ? FSM3_SWEEPS : 4 * (NX + NY); i < k; i++) { go('wlevel', wg, i % 2); go('wout', wg, i % 2); go('wflow', wg, i % 2); } go('wspec', wg); go('wblurx', wg); go('wblury', wg); } if (tab) go('waves', 1); if (shore) go('smooth_', wg); go('prep', wg); go('faces', wg); for (let i = 0; i < mi; i++) { go('share', wg, i); go('move_', wg, i); } go('settle', wg); if (s === m - 1) go('harden', wg); }
        ps.end(); if (s0 + 40 >= m) { en.copyBufferToBuffer(bB, 0, bR, 0, nB * 4); en.copyBufferToBuffer(bC, 0, bR, nB * 4, N * 4); en.copyBufferToBuffer(bV, 0, bR, (nB + N) * 4, N * K * 4); if (riv) en.copyBufferToBuffer(bC, (CF.length + CR.indexOf('WB')) * N * 4, bR, nR * 4, N * 4); } q.submit([en.finish()]);
      }
      await bR.mapAsync(GPUMapMode.READ); const R = new Float32Array(bR.getMappedRange().slice(0)); bR.unmap(); rate = 0; rateH = 0; qmax = 0; if (riv) { flow.push(R.slice(nR, nR + N)); for (let a = nB - N; a < nB; a++) if (R[a] > rateH) rateH = R[a]; } h = R.slice(nB, nB + N); surf.push(Uint8Array.from(R.subarray(nB + N, nR), v => Math.round(255 * v))); sunk.push(cumS); if (!h.every(isFinite)) throw new Error('the card returned values that are not numbers');
      for (let a = 0; a < N; a++) { for (let k = 0; k < K; k++) { prodK[k] += R[a * K + k] * area; dissK[k] += R[N * K + a * K + k] * area; latV[k] += R[2 * N * K + 5 * N + a * K + k] * area; if (c.current) curV[k] += R[3 * N * K + 5 * N + a * K + k] * area; } const o = 2 * N * K + a; brkV += R[o] * area; rockV += R[o + N] * area; clamp += R[o + 2 * N] * area; if (R[o + 3 * N] > rate) rate = R[o + 3 * N]; if (R[o + 4 * N] > qmax) qmax = R[o + 4 * N]; }
      hist.push(h); if (opt.frame) await opt.frame({ n: n + 1, t: (n + 1) * dtOut, h, NL, lay: n + 1 < c.nt && opt.wantLay && opt.wantLay(n + 1) ? await layers() : null });
    }
    const lay = await layers(), kr = c.prod && c.prod.mix ? c.prod.mix.lith[2] : -1, kg = kr < 0 ? -1 : c.prod.mix.lith[1], sumH = new Float64Array(N); let massAbs = 0, hErr = 0, prodV = 0, dissV = 0;
    for (let k = 0; k < K; k++) { const L = lay[k], r0 = c.Hs * c.c0[k]; let s = 0; for (let a = 0; a < N; a++) for (let l = 0; l < NL; l++) { const v = L[a * NL + l] - (l ? 0 : r0); s += v; sumH[a] += v; } prodV += prodK[k]; dissV += dissK[k]; massAbs = Math.max(massAbs, Math.abs(s * area - inV[k] - prodK[k] - latV[k] - curV[k] + dissK[k] + (k === kr ? brkV : k === kg ? -brkV : 0))); }
    for (let a = 0; a < N; a++) hErr = Math.max(hErr, Math.abs(h[a] - (h0[a] - cumS + sumH[a])));
    return { h: Float64Array.from(h), hist, sunk, surf, lay, NL, K, x, y, hErr, massAbs, inV, latV, curV, prodV, dissV, rockV, brkV, clamp, substeps: subs, inner, capped, flow };
  } finally { for (const b of all) b.destroy(); }
}
return { fsm3GpuDevice, fsm3RunGpu };
}
