#!/usr/bin/env node
/**
 * 飞艇 A 线（城中·柳江画廊环线）规划校验脚本 —— 纯 Node，无需浏览器 / GPU。
 *
 * 校验项：
 *  1) 曲线闭合、全长在 11–15km，航点高度在 110–280m，最小水平转弯半径 ≥ 150m；
 *  2) 对核心区 40m 地形网格净空 ≥ 60m；
 *  3) 对 70m 走廊内任意建筑顶净空 ≥ 45m；
 *  4) 与 303m 地王大厦视觉塔体横向距离 ≥ 300m；
 *  5) 四座站点：周边 20m 内无建筑（可立系留塔）、90m 内建筑顶对站台净空 ≥ 50m；
 *  6) 输出站点弧长、分段里程与一圈运行时分（含加减速与停站）。
 *
 * 用法：node scripts/verify-airship-route.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { AIRSHIP_ROUTE_A } from '../src/map/transit/AirshipRouteA.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const geo = JSON.parse(readFileSync(resolve(ROOT, 'public/data/geometry.json'), 'utf8'));

const T = geo.terrain;
const NX = T.nx;
const NZ = T.nz;
const H = T.heights;
function terrainH(x, z) {
  const fx = Math.max(0, Math.min(NX - 1.001, (x - T.minX) / T.step));
  const fz = Math.max(0, Math.min(NZ - 1.001, (z - T.minZ) / T.step));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fz - iz;
  const a = H[iz * NX + ix];
  const b = H[iz * NX + ix + 1];
  const c = H[(iz + 1) * NX + ix];
  const d = H[(iz + 1) * NX + ix + 1];
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

const blds = geo.buildings.map((b, i) => {
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const p of b.ring) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < z0) z0 = p[1];
    if (p[1] > z1) z1 = p[1];
  }
  return { i, x0, x1, z0, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, top: (b.base || 0) + (b.height || 0) };
});
function bldBoxDist(b, x, z) {
  const dx = Math.max(b.x0 - x, 0, x - b.x1);
  const dz = Math.max(b.z0 - z, 0, z - b.z1);
  return Math.hypot(dx, dz);
}

const R = AIRSHIP_ROUTE_A;
const pts = R.waypoints.map(([x, z, alt]) => new THREE.Vector3(x, alt, z));
const curve = new THREE.CatmullRomCurve3(pts, R.closed, R.curveType, R.curveTension);
const total = curve.getLength();
const step = 15;
const samples = curve.getSpacedPoints(Math.ceil(total / step));

let worstTerr = { clr: 1e9 };
let worstBld = { clr: 1e9 };
let minAlt = 1e9, maxAlt = -1e9;
let diwangDist = 1e9;
for (const p of samples) {
  const th = terrainH(p.x, p.z);
  if (p.y - th < worstTerr.clr) worstTerr = { clr: p.y - th, x: p.x, z: p.z, y: p.y, th };
  minAlt = Math.min(minAlt, p.y);
  maxAlt = Math.max(maxAlt, p.y);
  diwangDist = Math.min(diwangDist, Math.hypot(p.x + 481.6, p.z + 815.6));
  let localTop = -1e9;
  let localB = null;
  for (const b of blds) {
    if (bldBoxDist(b, p.x, p.z) < 70 && b.top > localTop) { localTop = b.top; localB = b; }
  }
  if (localB && p.y - localTop < worstBld.clr) {
    worstBld = { clr: p.y - localTop, x: p.x, z: p.z, y: p.y, top: localTop, bx: localB.cx, bz: localB.cz };
  }
}

// 最小水平转弯半径（隔 3 个采样点取三点外接圆半径，10m 步长）
let minR = { R: 1e9 };
for (let i = 0; i < samples.length; i++) {
  const a = samples[(i - 3 + samples.length) % samples.length];
  const b = samples[i];
  const c = samples[(i + 3) % samples.length];
  const ab = Math.hypot(b.x - a.x, b.z - a.z);
  const bc = Math.hypot(c.x - b.x, c.z - b.z);
  const ac = Math.hypot(c.x - a.x, c.z - a.z);
  const cr = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
  const Rr = cr > 1e-9 ? (ab * bc * ac) / (2 * cr) : 1e9;
  if (Rr < minR.R) minR = { R: Rr, x: b.x, z: b.z };
}

// 站点检查
const stReports = [];
let stOk = true;
for (const s of R.stations) {
  let nearest = 1e9;
  let maxTop = -1e9;
  for (const b of blds) {
    const d = bldBoxDist(b, s.x, s.z);
    if (d < nearest) nearest = d;
    if (d < 90 && b.top > maxTop) maxTop = b.top;
  }
  const clr = maxTop === -1e9 ? Infinity : s.dockAlt - maxTop;
  if (nearest < 20 || clr < 50) stOk = false;
  stReports.push({ s, nearest, maxTop, clr });
}

// 站序弧长 & 时刻表
const NS = 4000;
const stationArc = R.stations.map((s) => {
  let bd = 1e9, bt = 0;
  for (let k = 0; k < NS; k++) {
    const t = k / NS;
    const p = curve.getPointAt(t);
    const d = Math.hypot(p.x - s.x, p.z - s.z);
    if (d < bd) { bd = d; bt = t; }
  }
  return { t: bt, arc: bt * total, snapDist: bd };
});
const v = R.cruiseSpeed;
const a = R.accel;
const legs = R.stations.map((s, i) => {
  const j = (i + 1) % R.stations.length;
  let d = stationArc[j].arc - stationArc[i].arc;
  if (d <= 0) d += total;
  const run = d / v + v / a; // 匀速 + 起停附加（v/a）
  return { from: s.name, to: R.stations[j].name, km: d / 1000, run: run, dwell: R.dwellSec };
});
let cum = 0;
const timetable = [];
for (const leg of legs) {
  cum += leg.run + leg.dwell;
  timetable.push({ arrive: cum - leg.dwell, dep: cum });
}
const lapSec = cum;

const checks = [
  ['闭合环线', R.closed === true],
  ['全长 11–15km', total >= 11000 && total <= 15000],
  ['航点高度 110–280m', minAlt >= 110 && maxAlt <= 280],
  ['最小水平转弯半径 ≥ 150m', minR.R >= 150],
  ['对地净空 ≥ 60m', worstTerr.clr >= 60],
  ['70m 走廊建筑净空 ≥ 45m', worstBld.clr >= 45],
  ['距 303m 地王 ≥ 300m', diwangDist >= 300],
  ['四站可立塔且站台净空 ≥ 50m', stOk],
];

const f = (n) => n.toFixed(0);
const f1 = (n) => n.toFixed(1);
console.log('=== 飞艇 A 线 · 城中·柳江画廊环线 · 规划校验 ===');
console.log(`全长 ${f(total)} m，采样 ${samples.length} 点 @${step}m；高度 ${f(minAlt)}–${f(maxAlt)}m；巡航 ${v}m/s`);
console.log(`对地最小净空 ${f1(worstTerr.clr)}m @ (${f(worstTerr.x)}, ${f(worstTerr.z)}) 地面 ${f1(worstTerr.th)}m，航高 ${f(worstTerr.y)}m`);
console.log(`建筑最小净空 ${f1(worstBld.clr)}m @ (${f(worstBld.x)}, ${f(worstBld.z)}) 航高 ${f(worstBld.y)}m，建筑顶 ${f1(worstBld.top)}m @ (${f(worstBld.bx)}, ${f(worstBld.bz)})`);
console.log(`最小水平转弯半径 ${f1(minR.R)}m @ (${f(minR.x)}, ${f(minR.z)})`);
console.log(`距地王（303m 视觉塔体）横向最近 ${f(diwangDist)}m`);
for (let i = 0; i < stReports.length; i++) {
  const r = stReports[i];
  console.log(
    `站 ${i} ${r.s.name} (${r.s.x}, ${r.s.z}) 站台 ${r.s.dockAlt}m 地面 ${r.s.groundY}m 塔高 ${f1(r.s.mastHeight)}m | 弧长 ${f(stationArc[i].arc)}m | 周边最近建筑 ${f(r.nearest)}m，90m 内最高 ${r.maxTop === -1e9 ? '—' : f(r.maxTop) + 'm'}（净空 ${r.clr === Infinity ? '∞' : f1(r.clr) + 'm'}）`
  );
}
console.log('\n分段：');
legs.forEach((l, i) => console.log(`  ${l.from} → ${l.to}: ${l.km.toFixed(2)}km，运行 ${f(l.run)}s + 停靠 ${l.dwell}s，到站 t=${f(timetable[i].arrive)}s 发车 t=${f(timetable[i].dep)}s`));
console.log(`一圈合计 ${f(lapSec)}s = ${(lapSec / 60).toFixed(1)} 分钟`);
let allOk = true;
console.log('\n检查项：');
for (const [name, ok] of checks) { console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}`); if (!ok) allOk = false; }
console.log(allOk ? '\n[OK] 飞艇 A 线规划校验通过' : '\n[FAIL] 飞艇 A 线规划校验未通过');
process.exit(allOk ? 0 : 1);
