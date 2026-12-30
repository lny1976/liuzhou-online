import * as THREE from 'three';
import { AIRSHIP_ROUTE_A } from './AirshipRouteA.js';
import { createAirshipModel, OBSERVATION_DECK } from './AirshipModel.js';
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

export function createAirshipSystem({ mapCtx = null, materials = null, player = null, hud = null, sound = null } = {}) {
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
  const stations = createAirshipStations(route, mapCtx);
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
  let lastElapsed = 0;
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

  function buildHudState(cur) {
    return {
      mode: sim.mode,
      legIndex: sim.legIndex,
      stationIndex: cur.stationIdx,
      stationName: cur.stationIdx >= 0 ? stationNameOf(cur.stationIdx) : '',
      speed: Number(cur.speed.toFixed(2)),
      altitude: Number(airshipGroup.position.y.toFixed(1)),
      arc: Number(cur.arc.toFixed(1)),
      x: Number(airshipGroup.position.x.toFixed(1)),
      z: Number(airshipGroup.position.z.toFixed(1)),
      lapIndex: sim.lapIndex,
      legTime: Number(sim.legTime.toFixed(1)),
      dwellRemain: Number(sim.dwellRemain.toFixed(1)),
      cycleTime: Number(cycleTime.toFixed(1)),
      totalLength: Number(totalLength.toFixed(1)),
    };
  }

  function update(dt, elapsed, nightFactor = 0) {
    lastElapsed = Number.isFinite(elapsed) ? elapsed : lastElapsed;
    const safeDt = Math.max(0, Math.min(0.25, Number.isFinite(dt) ? dt : 0));
    if (ride.boardCooldown > 0) ride.boardCooldown = Math.max(0, ride.boardCooldown - safeDt);
    // 兜底：若外部直接清空/替换了 externalRide 而没走 exitRide，自动清理乘坐状态避免幽灵提示
    if (ride.active && player?.getExternalRide && player.getExternalRide() !== rideController) {
      ride.active = false;
      ride.chaseCamera = true;
      ride.pendingLookInit = null;
      ride.savedView = null;
    }
    stepSim(safeDt);
    const cur = applyTransform(elapsed, safeDt);
    // 灯光随夜色 + 螺旋桨转速
    model.setNight(nightFactor);
    model.update(safeDt, cur.speed / V_MAX, elapsed);
    stations.update(safeDt, elapsed, nightFactor);
    hudState = buildHudState(cur);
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


  // -------------------------------------------------------------------------
  // 4. 乘坐飞艇（登艇 / 电影视角 / 艇顶甲板第一视角 / 下艇）
  //    沿用 PlayerController 的 externalRide 机制：站在艇顶露天观景甲板上，
  //    飞艇按原时刻表环线运行，停靠时可按 F 下艇，飞行中按 F 可就近站点下艇。
  // -------------------------------------------------------------------------
  const stationEntities = stations.stations;
  const _rideFwd = new THREE.Vector3();
  const _ridePos = new THREE.Vector3();
  const _rideEye = new THREE.Vector3();
  const _rideLook = new THREE.Vector3();
  const _rideCam = new THREE.Vector3();
  const _deckLocalY = OBSERVATION_DECK.y + DOCK_KEEL_OFFSET;

  const ride = {
    active: false,
    chaseCamera: true,
    savedView: null,
    pendingLookInit: null,
    prevYaw: 0,
    boardCooldown: 0,
  };

  function getAirshipYaw() {
    _rideFwd.set(0, 0, 1).applyQuaternion(airshipGroup.quaternion);
    return Math.atan2(_rideFwd.x, _rideFwd.z);
  }

  function localToWorld(lx, modelLocalY, lz, out) {
    out.set(lx, modelLocalY + DOCK_KEEL_OFFSET, lz).applyQuaternion(airshipGroup.quaternion).add(airshipGroup.position);
    return out;
  }

  function getNearestStationIndex(x, z) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < stationEntities.length; i++) {
      const e = stationEntities[i];
      const d = Math.hypot(x - e.x, z - e.z);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function getBoardingSpot(idx) {
    const e = stationEntities[Math.max(0, Math.min(stationEntities.length - 1, idx))];
    const x = Number.isFinite(e?.boardingX) ? e.boardingX : e.x - 11.5;
    const z = Number.isFinite(e?.boardingZ) ? e.boardingZ : e.z;
    const y = Number.isFinite(e?.boardingY) ? e.boardingY : e.groundY ?? -2.2;
    const shore = Math.hypot(x - e.x, z - e.z) > 20;
    const yaw = Math.atan2(x - e.x, z - e.z);
    return { x, y, z, name: e.name, shore, yaw };
  }

  function currentSpeed() {
    if (sim.mode === 'dwell') return 0;
    return legDistance(legProfiles[sim.legIndex], sim.legTime).v;
  }

  /** 让飞艇立刻停靠到指定站（登艇时若飞艇不在站，自动进站并重置该站停靠倒计时） */
  function dockAtStation(idx, dwellSec = DWELL) {
    const n = stationSpecs.length;
    const i = ((Math.round(idx) % n) + n) % n;
    sim.mode = 'dwell';
    sim.legIndex = i;
    sim.dwellRemain = Math.max(DWELL, Number.isFinite(dwellSec) ? dwellSec : DWELL);
    sim.speed = 0;
    const cur = applyTransform(lastElapsed, 1 / 60);
    hudState = buildHudState(cur);
    return i;
  }

  function setRideChaseCamera(on) {
    if (!ride.active) return false;
    ride.chaseCamera = Boolean(on);
    const yaw = getAirshipYaw();
    if (ride.chaseCamera) {
      player?.setView?.('third', { notify: false });
      ride.pendingLookInit = { yaw: yaw - 0.55, pitch: 0.24 };
    } else {
      player?.setView?.('first', { notify: false });
      ride.pendingLookInit = { yaw, pitch: 0.08 };
    }
    return ride.chaseCamera;
  }

  function toggleRideView() {
    if (!ride.active) return false;
    sound?.playUiClick?.();
    const isTouchUi = typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active');
    if (setRideChaseCamera(!ride.chaseCamera)) {
      hud?.toast?.(isTouchUi ? '已切至飞艇电影视角' : '已切至飞艇电影视角 · 按 V 切艇顶甲板视角', 2200);
    } else {
      hud?.toast?.(isTouchUi ? '已切至艇顶甲板第一视角' : '已切至艇顶甲板第一视角 · 按 V 切电影视角', 2200);
    }
    return true;
  }

  function exitRide({ teleporting = false, silent = false } = {}) {
    if (!ride.active) return false;
    const stIdx = sim.mode === 'dwell' ? sim.legIndex : getNearestStationIndex(airshipGroup.position.x, airshipGroup.position.z);
    const spot = getBoardingSpot(stIdx);
    const restoreView = ride.savedView;
    ride.active = false;
    ride.chaseCamera = true;
    ride.pendingLookInit = null;
    ride.savedView = null;
    ride.boardCooldown = 1.2;

    player?.setExternalRide?.(null);
    if (restoreView && player?.view !== restoreView) {
      player.setView?.(restoreView, { notify: false });
    }
    if (!teleporting && player) {
      player.teleport?.(spot.x, spot.z, spot.y, {
        exact: true,
        silent: true,
        keepExternalRide: false,
        yaw: Number.isFinite(spot.yaw) ? spot.yaw : undefined,
        pitch: 0.12,
      });
      if (!silent) {
        sound?.playMonorailChime?.('door');
        hud?.toast?.(`已下艇 · ${spot.name}${spot.shore ? '（岸边接驳点）' : ''}`, 2300);
      }
    }
    return true;
  }

  function boardAtStation(idx) {
    if (ride.active || !player) return false;
    if (player.mode !== 'foot' || player.isExternalRiding) return false;
    const dockedIdx = dockAtStation(idx, DWELL);
    ride.active = true;
    ride.chaseCamera = true;
    ride.savedView = player.view || 'third';
    ride.prevYaw = getAirshipYaw();
    ride.pendingLookInit = { yaw: ride.prevYaw - 0.55, pitch: 0.24 };
    ride.boardCooldown = 0.8;

    player.setView?.('third', { notify: false });
    player.setExternalRide?.(rideController);
    sound?.playMonorailChime?.('door');
    const isTouchUi = typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active');
    const st = stationSpecs[dockedIdx];
    hud?.toast?.(
      isTouchUi
        ? `已登上飞艇 A 线 · ${st.name}（点「视角」切艇顶甲板）`
        : `欢迎乘坐飞艇 A 线 · ${st.name}（电影视角 · 按 V 切甲板视角 · 按 F 下艇）`,
      3200
    );
    return true;
  }

  function getInteractPrompt(playerPos) {
    if (ride.active) {
      if (sim.mode === 'dwell') {
        const e = stationEntities[sim.legIndex];
        const suffix = e && Math.hypot(e.boardingX - e.x, e.boardingZ - e.z) > 20 ? '（岸边）' : '';
        return { key: 'F', label: `下艇 · ${stationNameOf(sim.legIndex)}${suffix}`, action: 'disembark' };
      }
      const nearIdx = getNearestStationIndex(airshipGroup.position.x, airshipGroup.position.z);
      return { key: 'F', label: `下艇 · 就近${stationNameOf(nearIdx)}`, action: 'disembark' };
    }
    if (!player || !playerPos || player.mode !== 'foot' || player.isExternalRiding || player.photo) return null;
    if (ride.boardCooldown > 0) return null;
    for (let i = 0; i < stationEntities.length; i++) {
      const e = stationEntities[i];
      const gy = Number.isFinite(e.groundY) ? e.groundY : -2.2;
      if (Math.abs((playerPos.y ?? gy) - gy) > 10) continue;
      const dBase = Math.hypot(playerPos.x - e.x, playerPos.z - e.z);
      const dSpot = Math.hypot(playerPos.x - e.boardingX, playerPos.z - e.boardingZ);
      if (dBase <= 12.4 || dSpot <= 6.5) {
        const suffix = Math.hypot(e.boardingX - e.x, e.boardingZ - e.z) > 20 ? '（岸边接驳点）' : '';
        return { key: 'F', label: `登艇 · ${e.name}${suffix}`, action: 'board', stationIndex: i };
      }
    }
    return null;
  }

  function triggerInteract(playerPos) {
    const prompt = getInteractPrompt(playerPos);
    if (!prompt) return false;
    if (prompt.action === 'board') return boardAtStation(prompt.stationIndex);
    if (prompt.action === 'disembark') return exitRide({ teleporting: false, silent: false });
    return false;
  }

  function isRiding() {
    return ride.active;
  }

  function getRideState() {
    const docked = sim.mode === 'dwell';
    const nearIdx = getNearestStationIndex(airshipGroup.position.x, airshipGroup.position.z);
    return {
      riding: ride.active,
      docked,
      stationIndex: docked ? sim.legIndex : nearIdx,
      stationName: stationNameOf(docked ? sim.legIndex : nearIdx),
      nearestStationIndex: nearIdx,
      nearestStationName: stationNameOf(nearIdx),
      chaseCamera: ride.chaseCamera,
      speed: Number(currentSpeed().toFixed(2)),
      altitude: Number(airshipGroup.position.y.toFixed(1)),
    };
  }

  function getHudState() {
    if (!ride.active) return { visible: false };
    const n = stationSpecs.length;
    const docked = sim.mode === 'dwell';
    const curIdx = docked ? sim.legIndex : (sim.legIndex + 1) % n;
    const curSt = stationSpecs[curIdx];
    const etaSec = docked ? Math.max(0, Math.ceil(sim.dwellRemain)) : Math.max(0, Math.ceil(legProfiles[sim.legIndex].total - sim.legTime));
    const kmh = Math.round(currentSpeed() * 3.6);
    const badge = ride.chaseCamera ? '电影视角' : '甲板视角';
    const stationText = docked ? `停靠 · ${stationNameOf(sim.legIndex)}` : `下一站 · ${curSt?.name || '飞艇站'}`;
    const etaText = docked
      ? etaSec > 0
        ? `可下艇 · ${etaSec}s 后发车`
        : '即将发车'
      : `${kmh} km/h · ${etaSec}s 到站`;
    return {
      visible: true,
      kind: 'airship',
      brand: '飞艇 A 线 · 柳江画廊',
      mode: 'riding',
      docked,
      badge,
      stationText,
      etaText,
      scenicKey: docked ? `dock:${sim.legIndex}` : `leg:${sim.legIndex}`,
      scenicText: curSt ? `「${curSt.name}」${curSt.viewNote || ''}` : '',
      chaseCamera: ride.chaseCamera,
      musicPlaying: false,
      canFastForward: false,
    };
  }

  const rideController = {
    id: 'airship',
    allowEmotes: () => false,
    onReplaced() {
      ride.active = false;
      ride.chaseCamera = true;
      ride.pendingLookInit = null;
      ride.savedView = null;
    },
    onTeleport() {
      exitRide({ teleporting: true, silent: true });
    },
    onKeyDown(e) {
      if (!ride.active) return false;
      if (e.code === 'KeyV' && !e.repeat) {
        toggleRideView();
        return true;
      }
      if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'KeyG' || e.code === 'KeyC') {
        return true;
      }
      return false;
    },
    update(dt, api) {
      if (!ride.active) {
        player?.setExternalRide?.(null);
        return;
      }
      if (ride.pendingLookInit) {
        api.setLookAngles(ride.pendingLookInit.yaw, ride.pendingLookInit.pitch);
        ride.pendingLookInit = null;
      }

      const yaw = getAirshipYaw();
      const dYaw = wrapAngle(yaw - ride.prevYaw);
      if (Number.isFinite(dYaw) && Math.abs(dYaw) > 1e-5) {
        api.addLookYawDelta(dYaw);
        ride.prevYaw = yaw;
      }

      const cur = currentArcAndAlt();
      api.setDrivingHint?.(cur.speed || 0);

      const firstPerson = !ride.chaseCamera;
      const bodyYaw = firstPerson ? api.camYaw : yaw;
      localToWorld(OBSERVATION_DECK.x, OBSERVATION_DECK.y, OBSERVATION_DECK.z, _ridePos);
      api.setPose(
        _ridePos.x,
        _ridePos.y,
        _ridePos.z,
        bodyYaw,
        { speed: 0, grounded: true, velY: 0, turnRate: 0, crouch: 0, emote: null },
        dt
      );

      if (api.photo) return;
      if (ride.chaseCamera) {
        // 电影级飞艇环绕视角：斜后上方 58m 俯瞰 44m 观景飞艇与柳江画廊
        const pitch = THREE.MathUtils.clamp(api.camPitch, -0.32, 0.86);
        const yawCam = api.camYaw;
        const cp = Math.cos(pitch);
        const dist = 58;
        const lookY = airshipGroup.position.y + 10.5;
        _rideLook.set(airshipGroup.position.x, lookY, airshipGroup.position.z);
        _rideCam.set(
          airshipGroup.position.x - Math.sin(yawCam) * cp * dist,
          lookY + Math.sin(pitch) * dist + 3.2,
          airshipGroup.position.z - Math.cos(yawCam) * cp * dist
        );
        api.applyChaseCamera(dt, _rideCam, _rideLook, 56);
      } else {
        // 艇顶观景甲板第一视角：站在栏杆内侧望向艇首与前方天际线
        localToWorld(OBSERVATION_DECK.x, OBSERVATION_DECK.y + api.standingEyeHeight, OBSERVATION_DECK.z + 0.12, _rideEye);
        api.applyFirstPersonCamera(dt, _rideEye, 68, 0);
      }
    },
  };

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
    isRiding,
    getRideState,
    getHudState,
    getInteractPrompt,
    triggerInteract,
    exitRide,
    toggleRideView,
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