import * as THREE from 'three';
import { AIRSHIP_ROUTE_A } from './AirshipRouteA.js';
import { createAirshipModel } from './AirshipModel.js';
import { createAirshipStations } from './AirshipStations.js';

/**
 * 飞艇 A 线运行系统（AirshipSystem.js）
 *
 * 职责：
 *   1. 按 AIRSHIP_ROUTE_A 的 31 个航点生成闭合 CatmullRom 曲线（centripetal / tension 0.5），与规划校验同一套参数；
 *   2. 生成 4 座「系留塔 + 环形浮台」（AirshipStations）并挂入本系统的 group；
 *   3. 生成飞艇低模（AirshipModel），按时刻表沿环线运行：
 *        站内停靠 dwellSec=45s（站台 120m）→ 加速 0.8m/s²（160m 加速段）→ 巡航 16m/s（≈58km/h）→ 减速进站；
 *        每段 站内停靠 45s + 路段耗时（见 getTimetable），一圈约 17 分钟；
 *   4. 每帧更新：位置/姿态（偏航 + 俯仰 + 缓坡压弯 + 轻微浮沉摇摆）、螺旋桨转速、夜航灯与灯塔灯环。
 *
 * 接口（与云轨 monorail 对齐）：
 *   createAirshipSystem({ mapCtx }) → { group, update(dt, elapsed, nightFactor, cameraPosition), getState(), getTimetable(), setNight(nf), stats, dispose() }
 *   group 已是世界坐标（站点/航点均为世界 x/z，y 为绝对高程）。
 */

const _p = new THREE.Vector3();
const _t = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _t3 = new THREE.Vector3();

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createAirshipSystem({ mapCtx = null } = {}) {
  const route = AIRSHIP_ROUTE_A;
  const group = new THREE.Group();
  group.name = 'AirshipSystem';

  // -------------------------------------------------------------------------
  // 1. 曲线 + 弧长表 + 站弧长
  // -------------------------------------------------------------------------
  const wp = route.waypoints;
  const N = wp.length;
  const curve = new THREE.CatmullRomCurve3(
    wp.map(([x, z, alt]) => new THREE.Vector3(x, alt, z)),
    Boolean(route.closed),
    route.curveType || 'centripetal',
    Number.isFinite(route.curveTension) ? route.curveTension : 0.5
  );
  curve.arcLengthDivisions = 2400;
  const totalLength = curve.getLength();
  const ARC_SAMPLES = 2400;
  const arcTable = curve.getLengths(ARC_SAMPLES); // 按参数 t 均匀采样的累计弧长表（长度 ARC_SAMPLES+1）

  function arcAtT(t) {
    // t ∈ [0,1] → 弧长（线性插值弧长表，误差 < 0.01m）
    const f = ((t % 1) + 1) % 1;
    const idxF = f * ARC_SAMPLES;
    const i0 = Math.floor(idxF);
    const i1 = Math.min(ARC_SAMPLES, i0 + 1);
    const k = idxF - i0;
    return arcTable[i0] * (1 - k) + arcTable[i1] * k;
  }

  // 站点按航点顺序 S0→S1→S2→S3
  const stationSpecs = [...route.stations].sort((a, b) => a.waypointIndex - b.waypointIndex);
  const stationArcs = stationSpecs.map((s) => arcAtT(s.waypointIndex / N));

  // 每段（站 i → 站 i+1）里程
  const legLengths = stationArcs.map((a, i) => {
    const b = stationArcs[(i + 1) % stationArcs.length];
    return (b - a + totalLength) % totalLength;
  });

  const V_MAX = route.cruiseSpeed; // 16
  const ACCEL = route.accel; // 0.8
  const DWELL = route.dwellSec; // 45
  const D_ACC = (V_MAX * V_MAX) / (2 * ACCEL); // 160m 加速段
  const T_RAMP = V_MAX / ACCEL; // 20s

  // 每段限速：路段长度小于 2×D_ACC 时（无）——A 线最短段 1.63km，全部满足巡航班次
  function legProfile(len) {
    const acc = Math.min(D_ACC, len / 2);
    const vPeak = Math.min(V_MAX, Math.sqrt(2 * ACCEL * acc));
    const tRamp = vPeak / ACCEL;
    const dCruise = Math.max(0, len - 2 * acc);
    const tCruise = dCruise / vPeak;
    const total = 2 * tRamp + tCruise;
    return { len, acc, vPeak, tRamp, tCruise, total };
  }
  const legProfiles = legLengths.map(legProfile);
  const legTimes = legProfiles.map((p) => p.total);
  const cycleTime = legTimes.reduce((a, b) => a + b, 0) + DWELL * stationSpecs.length;

  function legDistance(prof, t) {
    // 梯形速度曲线：已行驶距离 s(t) 与当前速度 v(t)
    if (t <= 0) return { s: 0, v: 0 };
    if (t >= prof.total) return { s: prof.len, v: 0 };
    if (t < prof.tRamp) {
      return { s: 0.5 * ACCEL * t * t, v: ACCEL * t };
    }
    const t1 = t - prof.tRamp;
    const s1 = prof.acc;
    if (t1 <= prof.tCruise) {
      return { s: s1 + prof.vPeak * t1, v: prof.vPeak };
    }
    const td = t1 - prof.tCruise;
    const s2 = s1 + prof.vPeak * prof.tCruise;
    return { s: s2 + prof.vPeak * td - 0.5 * ACCEL * td * td, v: Math.max(0, prof.vPeak - ACCEL * td) };
  }

  // -------------------------------------------------------------------------
  // 2. 站点 + 飞艇模型
  // -------------------------------------------------------------------------
  const stations = createAirshipStations(route);
  group.add(stations.group);

  const model = createAirshipModel();
  // 模型原点在气囊中心：上移 DOCK_KEEL_OFFSET 使吊舱龙骨底（局部 y=-11.75）恰好悬停在站台甲板（y=120）上方 ~0.85m，
  // 停靠时不再被环形浮台甲板/环梁穿过；巡航时整体抬高 12.6m（净空只增不减）。
  const DOCK_KEEL_OFFSET = 12.6;
  model.group.position.y = DOCK_KEEL_OFFSET;
  const airshipGroup = new THREE.Group();
  airshipGroup.name = 'AirshipA';
  airshipGroup.rotation.order = 'YXZ';
  airshipGroup.add(model.group);
  group.add(airshipGroup);

  // -------------------------------------------------------------------------
  // 3. 运行状态
  // -------------------------------------------------------------------------
  const sim = {
    mode: 'moving', // 'moving' | 'dwell'
    legIndex: 0, // moving：当前所在路段（站 legIndex → legIndex+1）；dwell：停靠站序号
    legTime: 0.42 * legTimes[0], // 开场：第一段（窑埠→文庙）巡航途中，进游戏即见飞艇在空中
    dwellRemain: 0,
    speed: 0,
    lapIndex: 0,
  };
  let bankSmoothed = 0;
  let lastStationIndex = -1;
  const stationNameOf = (i) => stationSpecs[i]?.name || '';

  function stepSim(dt) {
    let left = dt;
    let guard = 0;
    while (left > 1e-6 && guard++ < 8) {
      if (sim.mode === 'dwell') {
        const step = Math.min(left, sim.dwellRemain);
        sim.dwellRemain -= step;
        left -= step;
        if (sim.dwellRemain <= 1e-6) {
          sim.mode = 'moving';
          sim.legTime = 0;
        }
      } else {
        const prof = legProfiles[sim.legIndex];
        const step = Math.min(left, Math.max(0, prof.total - sim.legTime));
        sim.legTime += step;
        left -= step;
        if (sim.legTime >= prof.total - 1e-6) {
          sim.legTime = prof.total;
          sim.mode = 'dwell';
          sim.dwellRemain = DWELL;
          const arrived = (sim.legIndex + 1) % stationSpecs.length;
          sim.legIndex = arrived; // 停靠站 = 本段终点；停靠完从此站出发
          if (arrived === 0) sim.lapIndex += 1;
        }
      }
    }
  }

  function currentArcAndAlt() {
    if (sim.mode === 'dwell') {
      const si = sim.legIndex; // 停靠站
      return { arc: stationArcs[si], speed: 0, stationIdx: si };
    }
    const prof = legProfiles[sim.legIndex];
    const { s, v } = legDistance(prof, sim.legTime);
    let arc = stationArcs[sim.legIndex] + s;
    if (arc >= totalLength) arc -= totalLength;
    return { arc, speed: v, stationIdx: -1 };
  }

  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

  function applyTransform(elapsed, dt = 1 / 60) {
    const { arc, speed, stationIdx } = currentArcAndAlt();
    const u = ((arc / totalLength) % 1 + 1) % 1;
    curve.getPointAt(u, _p);
    curve.getTangentAt(u, _t);

    // 轻微浮沉（停在站台时也保持 0.3m 浮动）
    const bob = 0.55 * Math.sin(elapsed * 0.55) + 0.22 * Math.sin(elapsed * 0.83 + 1.3);
    airshipGroup.position.set(_p.x, _p.y + bob, _p.z);

    let yaw = Math.atan2(_t.x, _t.z);
    let pitch = -Math.asin(Math.max(-0.6, Math.min(0.6, _t.y)));

    // 转弯压弯：取前后各 26m 的切线夹角
    const du = 26 / totalLength;
    curve.getTangentAt((u + du) % 1, _t2);
    curve.getTangentAt((u - du + 1) % 1, _t3);
    const yawA = Math.atan2(_t2.x, _t2.z);
    const yawB = Math.atan2(_t3.x, _t3.z);
    const yawDelta = wrapAngle(yawA - yawB);
    const targetBank = Math.max(-0.16, Math.min(0.16, -yawDelta * 0.7));

    const speedFrac = Math.min(1, speed / V_MAX);
    bankSmoothed += (targetBank - bankSmoothed) * (1 - Math.exp(-1.6 * Math.max(0, dt)));

    if (sim.mode === 'dwell') {
      // 停靠站台：机头顺着站弧切线，轻微左右摆头
      yaw += Math.sin(elapsed * 0.28) * 0.045;
      pitch = Math.sin(elapsed * 0.4) * 0.008;
    } else {
      pitch += Math.sin(elapsed * 0.5 + 0.7) * 0.006 * speedFrac;
    }

    _euler.set(pitch, yaw, bankSmoothed * (sim.mode === 'dwell' ? 0 : 1));
    airshipGroup.quaternion.setFromEuler(_euler);

    return { arc, speed, stationIdx, u };
  }

  let hudState = null;

  function update(dt, elapsed, nightFactor = 0) {
    const safeDt = Math.max(0, Math.min(0.25, Number.isFinite(dt) ? dt : 0));
    stepSim(safeDt);
    const cur = applyTransform(elapsed, safeDt);
    // 灯光随夜色 + 螺旋桨转速
    model.setNight(nightFactor);
    model.update(safeDt, cur.speed / V_MAX, elapsed);
    stations.update(safeDt, elapsed, nightFactor);
    hudState = {
      mode: sim.mode,
      legIndex: sim.legIndex,
      stationIndex: cur.stationIdx,
      stationName: cur.stationIdx >= 0 ? stationNameOf(cur.stationIdx) : '',
      speed: Number(cur.speed.toFixed(2)),
      altitude: Number((airshipGroup.position.y).toFixed(1)),
      arc: Number(cur.arc.toFixed(1)),
      x: Number(airshipGroup.position.x.toFixed(1)),
      z: Number(airshipGroup.position.z.toFixed(1)),
      lapIndex: sim.lapIndex,
      legTime: Number(sim.legTime.toFixed(1)),
      dwellRemain: Number(sim.dwellRemain.toFixed(1)),
      cycleTime: Number(cycleTime.toFixed(1)),
      totalLength: Number(totalLength.toFixed(1)),
    };
    lastStationIndex = cur.stationIdx;
    return hudState;
  }

  function getState() {
    return hudState || {
      mode: sim.mode,
      legIndex: sim.legIndex,
      stationIndex: sim.mode === 'dwell' ? sim.legIndex : -1,
      speed: 0,
      cycleTime: Number(cycleTime.toFixed(1)),
      totalLength: Number(totalLength.toFixed(1)),
    };
  }

  function getTimetable() {
    // 从 S0 窑埠发车起算的运营时刻表（秒）
    const rows = [];
    let t = DWELL; // S0 停靠完发车
    for (let i = 0; i < stationSpecs.length; i++) {
      const arriveStation = (i + 1) % stationSpecs.length;
      rows.push({
        from: stationNameOf(i),
        to: stationNameOf(arriveStation),
        legMeters: Math.round(legLengths[i]),
        legSec: Math.round(legTimes[i]),
        arriveAtSec: Math.round(t + legTimes[i]),
        departAtSec: Math.round(t + legTimes[i] + DWELL),
      });
      t += legTimes[i] + DWELL;
    }
    return { cycleSec: Math.round(cycleTime), totalLengthM: Math.round(totalLength), dwellSec: DWELL, cruiseSpeed: V_MAX, rows };
  }

  // 初始姿态（第一帧前就有正确位置）
  applyTransform(0);

  return {
    group,
    stations: stations.group,
    stationEntities: stations.stations,
    model,
    curve,
    update,
    getState,
    getTimetable,
    stats: {
      totalLengthM: Math.round(totalLength),
      cycleSec: Math.round(cycleTime),
      stationCount: stationSpecs.length,
      stationArcs: stationArcs.map((a) => Math.round(a)),
      legLengths: legLengths.map((l) => Math.round(l)),
      legTimes: legTimes.map((t) => Math.round(t)),
      airshipTris: model.stats.tris,
      stationTris: stations.stats.tris,
      mapCtx: Boolean(mapCtx),
    },
    dispose() {
      model.dispose();
      stations.dispose();
    },
  };
}