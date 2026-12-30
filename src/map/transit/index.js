import * as THREE from 'three';
import { assetUrl } from '../../engine/AssetUrl.js';
import { createStationCameraLimit } from './ElevatorCamera.js';
import { MONORAIL_CONFIG, createMonorailRoute, getTrainDoorPhase } from './SkyMonorailRoute.js';
import { createSkyMonorailTrack } from './SkyMonorailTrack.js';
import { STATION_DIMS, createSkyMonorailStations } from './SkyMonorailStations.js';
import { REST_RAIL } from '../../net/NetSyncFlags.js';
import { TRAIN_DIMS, TRAIN_BENCHES, createSkyMonorailTrains } from './SkyMonorailTrain.js';
export { createAirshipSystem } from './AirshipSystem.js';

/**
 * 「龙城云轨」总控集成模块（src/map/transit/index.js）
 * 统一装配：
 * - SkyMonorailRoute（8.5km 闭合零穿模空中环线 + 8 站 + 5 列确定性时刻表）
 * - SkyMonorailTrack（16 Draw Call 跨座式箱梁 + 检修步廊 + 214 根 Y 型墩/水中承台 + 赛博双色霓虹导光条）
 * - SkyMonorailStations（8 座高架弧顶观光站 + 联动半高屏蔽门 + 街面玻璃观光电梯 + 1Hz LED 到站屏）
 * - SkyMonorailTrain（5 列 3 编组全景观光单轨列车，暖木复古内饰 + 落地巨窗 + 静谧旅伴）
 *
 * 无缝乘车状态机：
 * - 'none'        : 街头或高架站台自由漫步；靠近电梯按 F 乘玻璃观光电梯上下站台；列车开门后可步行穿门或按 F 登车
 * - 'riding-walk' : 在行驶中的 3 节编组车厢内像平地一样用 WASD 自由漫步穿梭贯通通道（保持原视角/FOV 不劫持镜头）；靠站开门时步行出门或按 F 下车；V 切换视角 · R 云轨音乐
 */

const LEG_SCENIC_HIGHLIGHTS = Object.freeze([
  '前方掠过风情港水上凌波段 · 贴水 15.5m 俯瞰音乐喷泉',
  '平缓攀升净跨柳江大桥 · 远眺西来古寺与青云老街',
  '穿行城中半岛开阔空廊 · 驶向人民广场霓虹天际线',
  '正对 303m 地王国际财富中心 · 掠过步步高赛博峡谷',
  '跨越柳江东岸画卷 · 驶入东堤水上凌波低空段',
  '东堤镜面水面贴行 · 远眺壶东五跨连拱与白沙白塔',
  '串联柳州工业博物馆与窑埠古镇 · 古今飞檐同框',
  '凌空飞越文惠双红拱 · 仰望马鞍山 178m 峰俯瞰柳江',
]);

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function smoothstep01(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export function createSkyMonorailSystem({
  mapCtx = null,
  roadShared = null,
  materials = null,
  worldCollision = null,
  meshObstacles = null,
  player = null,
  hud = null,
  sound = null,
  worldClock = null,
  progressStore = null,
  isSeatTaken = null,
} = {}) {
  const route = createMonorailRoute(mapCtx, { roadShared });
  const track = createSkyMonorailTrack({ route, mapCtx, materials });
  const stations = createSkyMonorailStations({ route, mapCtx, worldCollision });
  const trains = createSkyMonorailTrains({ route });

  const group = new THREE.Group();
  group.name = 'SkyMonorailSystem';
  group.add(track.group, stations.group, trains.group);

  // 预采样 180 点闭合环线折线（供 M 大地图与小地图实时绘制，零每帧开销）
  const mapPolyline = [];
  const POLY_SAMPLES = 180;
  const _polySample = {
    pos: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
  };
  for (let i = 0; i < POLY_SAMPLES; i++) {
    route.sampleAtT(i / POLY_SAMPLES, _polySample);
    mapPolyline.push({ x: _polySample.pos.x, z: _polySample.pos.z });
  }

  // -------------------------------------------------------------------------
  // 1. 物理碰撞与可行走表面注册（精准支持水上高架站台 + 动态屏蔽门开合通行）
  // -------------------------------------------------------------------------
  let latestTrainStates = route.getAllTrainStates(0);

  function getStationDoorOpen(stationIndex) {
    let maxOpen = 0;
    for (let i = 0; i < latestTrainStates.length; i++) {
      const tr = latestTrainStates[i];
      if (tr && tr.phase === 'docked' && tr.stationIndex === stationIndex) {
        if (tr.doorOpen > maxOpen) maxOpen = tr.doorOpen;
      }
    }
    return maxOpen;
  }

  function getDockedTrainAtStation(stationIndex) {
    for (let i = 0; i < latestTrainStates.length; i++) {
      const tr = latestTrainStates[i];
      if (tr && tr.phase === 'docked' && tr.stationIndex === stationIndex) {
        return tr;
      }
    }
    return null;
  }

  const HALF_LEN = STATION_DIMS.platformLength * 0.5; // 21.0
  const HALF_WID = STATION_DIMS.platformWidth * 0.5;  // 3.75
  const WALKWAY_HALF_W = STATION_DIMS.walkwayWidth * 0.5; // 2.10
  const SHAFT_HALF = STATION_DIMS.elevatorShaftSize * 0.5; // 1.60

  if (worldCollision && typeof worldCollision.registerCustomSurfaceProvider === 'function') {
    worldCollision.registerCustomSurfaceProvider('sky-monorail-stations', {
      limitCameraDistance: createStationCameraLimit(stations.stationsMeta, SHAFT_HALF, trains.trains, TRAIN_DIMS),

      sampleSurface(x, z, refY, opts = null) {
        const hasRef = Number.isFinite(refY);
        const stepUp = Number.isFinite(opts?.stepUp) ? opts.stepUp : 0.55;
        for (let i = 0; i < stations.stationsMeta.length; i++) {
          const m = stations.stationsMeta[i];
          const dx = x - m.platformCenter.x;
          const dz = z - m.platformCenter.z;
          const maxR = Math.max(72, m.elevLocalX + 18);
          if (dx * dx + dz * dz > maxR * maxR) continue;

          const lx = dx * m.outward.x + dz * m.outward.z;
          const lz = dx * m.along.x + dz * m.along.z;

          // A. 高架站台主甲板 + 登车渡板 + 空中连桥（仅在高度接近站台层且未坠落至甲板下方时生效，绝不把地面/坠落行人吸回高空）
          if (!hasRef || (refY >= m.platformFloorY - 0.65 && refY <= m.platformFloorY + 4.5)) {
            const onMain =
              lx >= -HALF_WID - 0.65 &&
              lx <= HALF_WID + 0.15 &&
              lz >= -HALF_LEN - 0.08 &&
              lz <= HALF_LEN + 0.08;
            const onWalkway =
              lx >= HALF_WID - 0.45 &&
              lx <= m.elevLocalX - SHAFT_HALF + 0.45 &&
              Math.abs(lz) <= WALKWAY_HALF_W + 0.08;
            if (onMain || onWalkway) {
              return {
                y: m.platformFloorY,
                surfaceType: 'bridge',
                surfaceName: 'MonorailStationPlatformDeck',
                overrideWater: true,
                forceOverride: true,
              };
            }
          }

          // B. 街面电梯前坪（位于电梯井 +localX 侧，确保迎宾台平稳衔接街面）
          if (!hasRef || Math.abs(refY - m.groundEntry.y) <= 2.4) {
            const onApron =
              lx >= m.elevLocalX + SHAFT_HALF - 0.25 &&
              lx <= m.elevLocalX + SHAFT_HALF + 3.85 &&
              Math.abs(lz) <= 2.45;
            if (onApron) {
              return {
                y: m.groundEntry.y + 0.04,
                surfaceType: 'stone',
                surfaceName: 'MonorailStationApron',
                overrideWater: true,
              };
            }
          }

          // C. 陆地桥墩矩形承台顶面（可行走：跳上/翻上承台时稳稳站在米色混凝土顶面，绝不穿进空心基座内部！）
          const footings = m.landFootings;
          if (footings && footings.length > 0) {
            for (let fi = 0; fi < footings.length; fi++) {
              const f = footings[fi];
              if (Math.abs(lx - f.lx) <= f.halfX && Math.abs(lz - f.lz) <= f.halfZ) {
                if (!hasRef || (refY >= f.topY - Math.max(0.55, stepUp + 0.05) && refY <= f.topY + 2.5)) {
                  return {
                    y: f.topY,
                    surfaceType: 'stone',
                    surfaceName: 'MonorailStationPierFooting',
                    overrideWater: true,
                  };
                }
              }
            }
          }
        }

        // D. 全线 8.5km 陆地轨道桥墩基座顶面（同样支持跳上顶面站立、防穿入内部）
        const bases = track.landPierBases;
        if (bases && bases.length > 0) {
          for (let bi = 0; bi < bases.length; bi++) {
            const b = bases[bi];
            const dx = x - b.x;
            const dz = z - b.z;
            if (dx * dx + dz * dz > 5.0) continue;
            const blx = dx * b.cos - dz * b.sin;
            const blz = dx * b.sin + dz * b.cos;
            if (Math.abs(blx) <= b.halfW && Math.abs(blz) <= b.halfL) {
              if (!hasRef || (refY >= b.topY - Math.max(0.55, stepUp + 0.05) && refY <= b.topY + 2.5)) {
                return {
                  y: b.topY,
                  surfaceType: 'stone',
                  surfaceName: 'MonorailTrackPierBase',
                  overrideWater: true,
                };
              }
            }
          }
        }
        return null;
      },

      resolveHorizontal(x, refY, z, radius = 0.32) {
        if (!Number.isFinite(refY)) return null;
        const r = Math.max(0.26, radius);
        let curX = x;
        let curZ = z;
        let anyBlocked = false;
        let anyGuardrail = false;

        for (let i = 0; i < stations.stationsMeta.length; i++) {
          const m = stations.stationsMeta[i];
          // 站台护栏仅在甲板物理高度范围（-0.45m ~ +1.02m）阻挡水平穿出；翻越护栏后或坠落到甲板下方时彻底放行，保证真实重力自由落体！
          const nearPlatform = refY >= m.platformFloorY - 0.45 && refY <= m.platformFloorY + 1.02;
          const nearGround = Math.abs(refY - m.groundEntry.y) <= 5.0;
          if (!nearPlatform && !nearGround) continue;

          const dx = curX - m.platformCenter.x;
          const dz = curZ - m.platformCenter.z;
          const maxR = Math.max(72, m.elevLocalX + 18);
          if (dx * dx + dz * dz > maxR * maxR) continue;

          let lx = dx * m.outward.x + dz * m.outward.z;
          let lz = dx * m.along.x + dz * m.along.z;

          // 0. 街面电梯井道实体封闭 + 陆地桥墩承台实心防穿入（当脚底低于承台顶面 -0.14m 时严禁进入矩形内部）
          if (nearGround && !nearPlatform) {
            let stBlocked = false;
            if (Math.abs(refY - m.groundEntry.y) <= 2.4) {
              const shaftMinX = m.elevLocalX - SHAFT_HALF - r;
              const shaftMaxX = m.elevLocalX + SHAFT_HALF + r;
              const shaftHalfZ = SHAFT_HALF + r;
              if (lx > shaftMinX && lx < shaftMaxX && Math.abs(lz) < shaftHalfZ) {
                const pRight = shaftMaxX - lx;
                const pLeft = lx - shaftMinX;
                const pPosZ = shaftHalfZ - lz;
                const pNegZ = lz + shaftHalfZ;
                const minP = Math.min(pRight, pLeft, pPosZ, pNegZ);
                if (minP === pRight) lx = shaftMaxX;
                else if (minP === pLeft) lx = shaftMinX;
                else if (minP === pPosZ) lz = shaftHalfZ;
                else lz = -shaftHalfZ;
                stBlocked = true;
              }
            }
            const footings = m.landFootings;
            if (footings && footings.length > 0) {
              for (let fi = 0; fi < footings.length; fi++) {
                const f = footings[fi];
                if (refY >= f.topY - 0.14 || refY < f.baseY - 1.5) continue;
                const minX = f.lx - f.halfX - r;
                const maxX = f.lx + f.halfX + r;
                const minZ = f.lz - f.halfZ - r;
                const maxZ = f.lz + f.halfZ + r;
                if (lx > minX && lx < maxX && lz > minZ && lz < maxZ) {
                  const pR = maxX - lx;
                  const pL = lx - minX;
                  const pF = maxZ - lz;
                  const pB = lz - minZ;
                  const minP = Math.min(pR, pL, pF, pB);
                  if (minP === pR) lx = maxX;
                  else if (minP === pL) lx = minX;
                  else if (minP === pF) lz = maxZ;
                  else lz = minZ;
                  stBlocked = true;
                }
              }
            }
            if (stBlocked) {
              curX = m.platformCenter.x + m.outward.x * lx + m.along.x * lz;
              curZ = m.platformCenter.z + m.outward.z * lx + m.along.z * lz;
              anyBlocked = true;
            }
            continue;
          }

          const inMainRange = lx >= -HALF_WID - 1.2 && lx <= HALF_WID + 0.5 && Math.abs(lz) <= HALF_LEN + 0.8;
          const inWalkRange =
            lx >= HALF_WID - 0.6 &&
            lx <= m.elevLocalX - SHAFT_HALF + 0.8 &&
            Math.abs(lz) <= WALKWAY_HALF_W + 0.8;
          if (!inMainRange && !inWalkRange) continue;

          let blocked = false;
          let hitGuardrail = false;

          // 1. 轨道侧半高屏蔽门（动态感知门开合！关门时严防坠落，开门时 3 处车门洞完全畅通！）
          const doorOpen = getStationDoorOpen(i);
          let inOpenDoorway = false;
          if (doorOpen > 0.65) {
            for (let d = 0; d < STATION_DIMS.psdDoorOffsets.length; d++) {
              if (Math.abs(lz - STATION_DIMS.psdDoorOffsets[d]) <= 1.15) {
                inOpenDoorway = true;
                break;
              }
            }
          }
          const minTrackX = inOpenDoorway ? -HALF_WID - 0.55 : -HALF_WID + 0.28 + r;
          if (lx < minTrackX) {
            lx = minTrackX;
            blocked = true;
            hitGuardrail = true;
          }

          // 2. 主站台两端封端护栏与外侧护栏（连桥入口 lz ∈ [-1.85, +1.85] 留出 4.2m 净口）
          if (lx <= HALF_WID + 0.1) {
            const maxZ = HALF_LEN - 0.22 - r;
            if (lz < -maxZ) {
              lz = -maxZ;
              blocked = true;
              hitGuardrail = true;
            } else if (lz > maxZ) {
              lz = maxZ;
              blocked = true;
              hitGuardrail = true;
            }
            if (Math.abs(lz) > WALKWAY_HALF_W - 0.25 - r) {
              const maxOutX = HALF_WID - 0.22 - r;
              if (lx > maxOutX) {
                lx = maxOutX;
                blocked = true;
                hitGuardrail = true;
              }
            }
          }

          // 3. 空中连桥双侧护栏与电梯口端面
          if (lx > HALF_WID - 0.1) {
            const maxWalkZ = WALKWAY_HALF_W - 0.20 - r;
            if (lz < -maxWalkZ) {
              lz = -maxWalkZ;
              blocked = true;
              hitGuardrail = true;
            } else if (lz > maxWalkZ) {
              lz = maxWalkZ;
              blocked = true;
              hitGuardrail = true;
            }
            const maxElevX = m.elevLocalX - SHAFT_HALF - 0.16 - r;
            if (lx > maxElevX) {
              lx = maxElevX;
              blocked = true;
            }
          }

          if (blocked) {
            curX = m.platformCenter.x + m.outward.x * lx + m.along.x * lz;
            curZ = m.platformCenter.z + m.outward.z * lx + m.along.z * lz;
            anyBlocked = true;
            if (hitGuardrail) anyGuardrail = true;
          }
        }

        // 4. 全线陆地单轨桥墩基座实心防穿入（脚底低于基座顶面 -0.14m 时推离至外缘）
        const bases = track.landPierBases;
        if (bases && bases.length > 0) {
          for (let bi = 0; bi < bases.length; bi++) {
            const b = bases[bi];
            if (refY >= b.topY - 0.14 || refY < b.baseY - 1.5) continue;
            const dx = curX - b.x;
            const dz = curZ - b.z;
            const maxR = b.halfL + r + 0.6;
            if (dx * dx + dz * dz > maxR * maxR) continue;
            let blx = dx * b.cos - dz * b.sin;
            let blz = dx * b.sin + dz * b.cos;
            const hw = b.halfW + r;
            const hl = b.halfL + r;
            if (Math.abs(blx) < hw && Math.abs(blz) < hl) {
              const penX = hw - Math.abs(blx);
              const penZ = hl - Math.abs(blz);
              if (penX < penZ) {
                blx = (blx >= 0 ? 1 : -1) * hw;
              } else {
                blz = (blz >= 0 ? 1 : -1) * hl;
              }
              curX = b.x + blx * b.cos + blz * b.sin;
              curZ = b.z - blx * b.sin + blz * b.cos;
              anyBlocked = true;
            }
          }
        }

        if (anyBlocked) {
          return { x: curX, z: curZ, blocked: true, hitGuardrail: anyGuardrail };
        }
        return null;
      },
    });
  }

  // 注册静态护栏/立柱/桥墩至 3D 障碍网格（活动屏蔽门/电梯门洞/站台地板均已打标 obstacle=false，绝不卡人）
  if (meshObstacles && typeof meshObstacles.addStaticLayer === 'function') {
    stations.group.updateMatrixWorld(true);
    track.group.updateMatrixWorld(true);
    meshObstacles.addStaticLayer(stations.group);
    meshObstacles.addStaticLayer(track.group);
  }

  // -------------------------------------------------------------------------
  // 2. 乘车状态机（'none' | 'riding-walk'）+ 玻璃电梯平滑升降 + 语音播报
  // -------------------------------------------------------------------------
  let state = 'none'; // 'none' | 'riding-walk'
  let ridingTrainIndex = -1;
  let bench = null, lastPlatform = null;
  const benchPoint = new THREE.Vector3();
  const seatedMotion = { rest: REST_RAIL, speed: 0, grounded: true, emote: null };
  let localX = 0;
  let trainZ = 0; // 全车连续坐标 [-16.8, +16.8]
  let chaseCamera = false;
  let savedOutdoorView = null;
  let prevCarYaw = 0;
  let prevYawCarIdx = -1;
  let walkBodyYaw = 0;
  let boardCooldown = 0;
  const rideVisitedStations = new Set();
  let rideLoopRewarded = false;
  let lastAwardedStationIdx = -1;
  let rideLastLoopAt = 0;
  let monorailTimeSec = 0;
  let speedScale = 1.0;
  let lastNightFactor = 0;
  let railGlidePhase = 0;
  let lastTrainPhase = null;
  let lastDoorChimeOpen = false;
  let currentPlatformStationIndex = -1;
  let elevatorRide = null; // { stationIndex, mode, t, dur, startPos, targetPos, targetYaw, label }
  let pendingLookInit = null;
  let voiceAudio = null;

  function playMonorailVoice(url, volume = 0.88) {
    if (typeof Audio === 'undefined' || !url) return;
    try {
      if (voiceAudio) {
        voiceAudio.pause();
        voiceAudio.currentTime = 0;
      } else {
        voiceAudio = new Audio();
      }
      voiceAudio.src = assetUrl(url);
      voiceAudio.volume = volume;
      const p = voiceAudio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (err) {
      /* 忽略自动播放或无音频环境异常 */
    }
  }

  const _tmpWorldPos = new THREE.Vector3();
  const _tmpEyePos = new THREE.Vector3();
  const _tmpChaseCamPos = new THREE.Vector3();
  const _tmpChaseLookPos = new THREE.Vector3();
  const _tmpLocal = { x: 0, y: 0, z: 0 };

  function resolveCarIndexFromTrainZ(z) {
    if (z > TRAIN_DIMS.carPitch * 0.5) return 0;
    if (z < -TRAIN_DIMS.carPitch * 0.5) return 2;
    return 1;
  }

  function detectPlatformStation(pos) {
    if (!pos) return -1;
    for (let i = 0; i < stations.stationsMeta.length; i++) {
      const m = stations.stationsMeta[i];
      if (Math.abs(pos.y - m.platformFloorY) > 3.2) continue;
      if (m.walkableBounds.isPointOnPlatform(pos, 0.7)) {
        return i;
      }
    }
    return -1;
  }

  function getActiveTrainState() {
    if (ridingTrainIndex < 0 || ridingTrainIndex >= latestTrainStates.length) return null;
    return latestTrainStates[ridingTrainIndex] || null;
  }

  function getActiveTrainObj() {
    if (ridingTrainIndex < 0 || ridingTrainIndex >= trains.trains.length) return null;
    return trains.trains[ridingTrainIndex] || null;
  }

  function computePlatformExitSpot(stationIdx, carIdx) {
    const m = stations.stationsMeta[stationIdx] || stations.stationsMeta[0];
    // 车厢 0/1/2 在站台局部 Z 上对应哪扇屏蔽门：直接用当前车厢世界位置投影至站台局部 Z，彻底避免符号假设！
    let targetLz = 0;
    const carTr = ridingTrainIndex >= 0 ? trains.getCarTransform(ridingTrainIndex, carIdx) : null;
    if (carTr && m) {
      const loc = m.walkableBounds.worldToStationLocal(carTr.position, _tmpLocal);
      targetLz = THREE.MathUtils.clamp(loc.z, -HALF_LEN + 2.0, HALF_LEN - 2.0);
    }
    const targetLx = -HALF_WID + 1.45; // 稳落站台黄色安全线内侧，距轨道边 1.45m
    const wx = m.platformCenter.x + m.outward.x * targetLx + m.along.x * targetLz;
    const wz = m.platformCenter.z + m.outward.z * targetLx + m.along.z * targetLz;
    const wy = m.platformFloorY + 0.04;
    const yaw = Math.atan2(m.outward.x, m.outward.z);
    return { x: wx, y: wy, z: wz, yaw, stationName: m.name };
  }

  function exitRide({ teleporting = false, silent = false } = {}) {
    if (state === 'none' && !elevatorRide) return false;
    const wasRiding = state !== 'none';
    const curCarIdx = resolveCarIndexFromTrainZ(trainZ);
    const trState = getActiveTrainState();
    const stIdx =
      trState && trState.phase === 'docked'
        ? trState.stationIndex
        : trState
          ? trState.stationIndex
          : 0;

    let exitSpot = null;
    if (wasRiding && !teleporting) {
      exitSpot = computePlatformExitSpot(stIdx, curCarIdx);
    }

    bench = null;
    state = 'none';
    ridingTrainIndex = -1;
    prevYawCarIdx = -1;
    chaseCamera = false;
    const restoreView = savedOutdoorView;
    savedOutdoorView = null;
    elevatorRide = null;
    lastTrainPhase = null;
    lastDoorChimeOpen = false;
    boardCooldown = 1.6;

    player?.setExternalRide?.(null);
    if (restoreView && player?.view !== restoreView) {
      player.setView?.(restoreView, { notify: false });
    }
    sound?.stopMonorailMusic?.();
    sound?.updateMonorailAmbience?.(false, 0, false);

    if (exitSpot && player) {
      // 平地感无缝下车：保留玩家当前相机朝向与俯仰，零镜头突变！
      player.teleport?.(exitSpot.x, exitSpot.z, exitSpot.y, {
        exact: true,
        silent: true,
        keepExternalRide: false,
      });
      if (!silent) {
        sound?.playMonorailChime?.('door');
        hud?.toast?.(`已下车 · ${exitSpot.stationName}`, 2200);
      }
    }
    return true;
  }

  function boardTrain(openInfo, { silent = false } = {}) {
    if (!openInfo || !player) return false;
    if (elevatorRide) return false;
    bench = null;
    ridingTrainIndex = openInfo.trainIndex;
    const entry = openInfo.interiorEntryLocal || {
      carIndex: openInfo.carIndex ?? 1,
      x: 0,
      trainZ: 0,
    };
    localX = THREE.MathUtils.clamp(entry.x * 0.55, -0.75, 0.75);
    trainZ = THREE.MathUtils.clamp(entry.trainZ ?? 0, -15.5, 15.5);
    state = 'riding-walk';
    chaseCamera = true;
    savedOutdoorView = player?.view || 'third';
    boardCooldown = 0.8;

    const carIdx = resolveCarIndexFromTrainZ(trainZ);
    const carTr = trains.getCarTransform(ridingTrainIndex, carIdx);
    const midCar = trains.getCarTransform(ridingTrainIndex, 1) || carTr;
    const yawRefCar = chaseCamera ? midCar : carTr;
    prevCarYaw = yawRefCar ? yawRefCar.yaw : 0;
    prevYawCarIdx = chaseCamera ? 1 : carIdx;
    walkBodyYaw = Number.isFinite(player.lookYaw) ? player.lookYaw : prevCarYaw;
    lastTrainPhase = openInfo.state?.phase || 'docked';
    lastDoorChimeOpen = Boolean((openInfo.state?.doorOpen ?? 0) > 0.5);
    rideVisitedStations.clear();
    rideLoopRewarded = false;
    lastAwardedStationIdx = Number.isInteger(openInfo.state?.stationIndex) ? openInfo.state.stationIndex : -1;
    if (lastAwardedStationIdx >= 0) {
      rideVisitedStations.add(lastAwardedStationIdx);
    }

    // 乘车仅保留「车外电影视角」与「车内第一视角」：进车默认直接切入电影视角，按 V 切换第一视角
    pendingLookInit = midCar ? { yaw: midCar.yaw - 0.58, pitch: 0.24 } : null;
    player.setView?.('third', { notify: false });
    player.setExternalRide?.(monorailRideController);
    if (!silent) {
      sound?.playMonorailChime?.('door');
      playMonorailVoice('/public/audio/monorail-welcome.mp3', 0.88);
      const isTouchUi = typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active');
      hud?.toast?.(
        isTouchUi
          ? '欢迎乘坐龙城云轨 · 电影视角（可点顶部「视角」切换）'
          : '欢迎乘坐龙城云轨 · 电影视角（按 V 切第一视角）',
        2600
      );
    }
    return true;
  }

  function applyTrainChaseCamera(dt, api) {
    const midCar = trains.getCarTransform(ridingTrainIndex, 1);
    if (!midCar) return;
    // 电影级车外环绕视角：以 3 编组列车中段为中心，默认在斜后上方 22m 处俯瞰发光云轨掠过百里柳江与大桥
    const dist = 21.5;
    const pitch = THREE.MathUtils.clamp(api.camPitch, -0.35, 0.85);
    const yaw = api.camYaw;
    const cp = Math.cos(pitch);
    const lookY = midCar.position.y + 1.9;
    _tmpChaseLookPos.set(midCar.position.x, lookY, midCar.position.z);
    _tmpChaseCamPos.set(
      midCar.position.x - Math.sin(yaw) * cp * dist,
      lookY + Math.sin(pitch) * dist + 2.4,
      midCar.position.z - Math.cos(yaw) * cp * dist
    );
    api.applyChaseCamera(dt, _tmpChaseCamPos, _tmpChaseLookPos, 54);
  }

  // 观光玻璃电梯平滑升降控制器（0.55s 丝滑升降，透过透明井道赏柳江！）
  const elevatorRideController = {
    onKeyDown(e) {
      if (e.code === 'KeyR' || e.code === 'KeyV' || e.code === 'Space' || e.code === 'KeyE') {
        return true;
      }
      return false;
    },
    onTeleport() {
      elevatorRide = null;
      player?.setExternalRide?.(null);
    },
    update(dt, api) {
      if (!elevatorRide) {
        player?.setExternalRide?.(null);
        return;
      }
      elevatorRide.t += dt;
      const u = smoothstep01(elevatorRide.t / elevatorRide.dur);
      const x = THREE.MathUtils.lerp(elevatorRide.startPos.x, elevatorRide.targetPos.x, u);
      const y = THREE.MathUtils.lerp(elevatorRide.startPos.y, elevatorRide.targetPos.y, u);
      const z = THREE.MathUtils.lerp(elevatorRide.startPos.z, elevatorRide.targetPos.z, u);
      api.setPose(x, y, z, elevatorRide.targetYaw, { speed: 0, grounded: true, velY: 0, turnRate: 0, crouch: 0, emote: null }, dt);
      if (!api.photo) {
        _tmpEyePos.set(x, y + api.standingEyeHeight, z);
        api.applyFirstPersonCamera(dt, _tmpEyePos, 66, 0.2);
      }
      if (elevatorRide.t >= elevatorRide.dur) {
        const done = elevatorRide;
        elevatorRide = null;
        player?.setExternalRide?.(null);
        player?.teleport?.(done.targetPos.x, done.targetPos.z, done.targetPos.y, {
          exact: true,
          yaw: done.targetYaw,
          pitch: 0.05,
          silent: true,
        });
        const msg =
          done.mode === 'to-platform'
            ? `${done.stationName} · 龙城云轨已通车`
            : `已回到 ${done.stationName} 街面`;
        if (done.mode === 'to-platform') {
          playMonorailVoice('/public/audio/monorail-station-arrive.mp3', 0.88);
        }
        hud?.toast?.(msg, 2400);
      }
    },
  };

  function startElevatorRide(elevInfo) {
    if (!elevInfo || !player || state !== 'none' || elevatorRide) return false;
    stations.triggerElevatorRide?.(elevInfo.stationIndex, elevInfo.mode);
    sound?.playMonorailChime?.('elevator');
    const stName = elevInfo.station?.name || '龙城云轨站';
    elevatorRide = {
      stationIndex: elevInfo.stationIndex,
      stationName: stName,
      mode: elevInfo.mode,
      t: 0,
      dur: 0.55,
      startPos: player.position.clone(),
      targetPos: elevInfo.targetPos.clone(),
      targetYaw: elevInfo.targetYaw,
    };
    player.setExternalRide?.(elevatorRideController);
    return true;
  }

  // 主列车乘车控制器（无缝接管 PlayerController.update，0 帧延迟、0 抖动！）
  const monorailRideController = {
    get restPose() { return bench ? REST_RAIL : 0; },
    get restExit() {
      if (!bench) return null;
      const station = getActiveTrainState()?.stationIndex ?? 0;
      if (!lastPlatform || lastPlatform.station !== station) {
        lastPlatform = { station, ...computePlatformExitSpot(station, bench.car) };
      }
      return lastPlatform;
    },
    onReplaced() { bench = null; },
    allowEmotes: () => !bench,
    onTeleport() {
      exitRide({ teleporting: true, silent: true });
    },
    onKeyDown(e) {
      if (bench && !e.repeat && /^(Key[WASDE]|Arrow(Up|Down|Left|Right)|Space)$/.test(e.code)) {
        bench = null;
        if (e.code === 'Space' || e.code === 'KeyE') return true;
      }
      if (e.code === 'KeyR' && !e.repeat) {
        const playing = Boolean(sound?.toggleMonorailMusic?.());
        const isTouchUi = typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active');
        hud?.toast?.(
          playing
            ? isTouchUi
              ? '已开启「龙城云轨」治愈电钢音乐'
              : '已开启「龙城云轨」治愈电钢音乐（按 R 暂停）'
            : '已暂停云轨音乐',
          2400
        );
        return true;
      }
      if (e.code === 'KeyV' && !e.repeat) {
        sound?.playUiClick?.();
        const isTouchUi = typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active');
        if (setChaseCamera(!chaseCamera)) {
          hud?.toast?.(isTouchUi ? '已切至车外电影视角' : '已切至车外电影视角 · 按 V 切第一视角', 2200);
        } else {
          hud?.toast?.(isTouchUi ? '已切入车内第一视角' : '已切入车内第一视角 · 按 V 切电影视角', 1800);
        }
        return true;
      }
      if (e.code === 'Space' && !e.repeat) {
        return true;
      }
      if (e.code === 'KeyE' || e.code === 'KeyG' || e.code === 'KeyC') {
        return true;
      }
      return false;
    },
    update(dt, api) {
      if (state === 'none' || ridingTrainIndex < 0) {
        player?.setExternalRide?.(null);
        return;
      }

      if (pendingLookInit) {
        api.setLookAngles(pendingLookInit.yaw, pendingLookInit.pitch);
        pendingLookInit = null;
      }

      const trState = getActiveTrainState();
      const trObj = getActiveTrainObj();
      const isDockedOpen = getTrainDoorPhase(trState) === 'open';
      const floorYOff = TRAIN_DIMS.floorOffsetY;
      const curTrainSpeed = trState ? Math.max(0, trState.speed || 0) : 0;
      // 通知渲染引擎当前云轨巡航速度，自动启用高速阴影与倒影节流，消除 2Hz 阴影重建卡顿
      api.setDrivingHint?.(curTrainSpeed);

      // 柔和空气悬架微呼吸律动（<= 8mm 低频丝滑起伏，增强巡航滑行质感，0 抖动 0 眩晕）
      const glideMix = smoothstep01((curTrainSpeed - 2.0) / 14.0);
      if (glideMix > 0.001) {
        railGlidePhase += dt * (0.65 + (curTrainSpeed / 24.0) * 1.15);
      }
      const glideBobY = glideMix * (Math.sin(railGlidePhase * 2.15) * 0.0055 + Math.sin(railGlidePhase * 0.9) * 0.0025);
      const glideSwayX = glideMix * Math.sin(railGlidePhase * 1.35) * 0.003;

      // ---- 3 节车厢贯通平地感自由漫步（完全保留玩家原视角与 FOV，零镜头劫持）----
      const curCarIdx = resolveCarIndexFromTrainZ(trainZ);
      const carTr = trains.getCarTransform(ridingTrainIndex, curCarIdx);
      if (!carTr) return;

      // 电影视角跟随中段 Car 1 朝向；第一视角跟随所在车厢朝向，跨贯通风挡切换车厢时重置参考角防瞬间甩头
      const yawRefIdx = chaseCamera ? 1 : curCarIdx;
      const yawRefCar = chaseCamera ? (trains.getCarTransform(ridingTrainIndex, 1) || carTr) : carTr;
      if (prevYawCarIdx === yawRefIdx) {
        const dYaw = wrapAngle(yawRefCar.yaw - prevCarYaw);
        api.addLookYawDelta(dYaw);
        walkBodyYaw += dYaw;
      }
      prevCarYaw = yawRefCar.yaw;
      prevYawCarIdx = yawRefIdx;

      // Keep the aisle return point in carriage coordinates. The platform
      // and static-seat grid cannot describe a bench moving around a bend.
      if (bench && api.movingStick && !api.photo && !player.isInputLocked) bench = null;
      if (bench) {
        const { car, x, y, z, yaw } = bench;
        trains.localToWorld(ridingTrainIndex, car, x, y, z, _tmpWorldPos);
        walkBodyYaw = carTr.yaw + yaw;
        api.setPose(_tmpWorldPos.x, _tmpWorldPos.y, _tmpWorldPos.z, walkBodyYaw, seatedMotion, dt);
        if (!api.photo) {
          if (chaseCamera) applyTrainChaseCamera(dt, api);
          else {
            trains.localToWorld(ridingTrainIndex, car, x * 0.88 + glideSwayX, y + 0.86 + glideBobY, z, _tmpEyePos);
            api.applyFirstPersonCamera(dt, _tmpEyePos, null, 0);
          }
        }
        return;
      }

      let walkSpeed = 0;
      if (!api.photo) {
        const fx = Math.sin(api.camYaw);
        const fz = Math.cos(api.camYaw);
        const rx = -fz;
        const rz = fx;
        let wx = 0;
        let wz = 0;
        if (api.keys.has('KeyW') || api.keys.has('ArrowUp')) {
          wx += fx;
          wz += fz;
        }
        if (api.keys.has('KeyS') || api.keys.has('ArrowDown')) {
          wx -= fx;
          wz -= fz;
        }
        if (api.keys.has('KeyD') || api.keys.has('ArrowRight')) {
          wx += rx;
          wz += rz;
        }
        if (api.keys.has('KeyA') || api.keys.has('ArrowLeft')) {
          wx -= rx;
          wz -= rz;
        }
        const wl = Math.hypot(wx, wz);
        if (wl > 1e-4) {
          wx /= wl;
          wz /= wl;
          const sprint = api.keys.has('ShiftLeft') || api.keys.has('ShiftRight');
          walkSpeed = sprint ? 3.2 : 2.25;
          walkBodyYaw = Math.atan2(wx, wz);

          // 将世界行走方向精准投影至当前车厢局部 (+X=left, +Z=forward)
          const dLocX = (wx * carTr.left.x + wz * carTr.left.z) * walkSpeed * dt;
          const dLocZ = (wx * carTr.forward.x + wz * carTr.forward.z) * walkSpeed * dt;

          localX += dLocX;
          trainZ += dLocZ;
        }
      }

      // 贯通走廊 + 车厢内壁/长椅碰撞夹紧（允许 3 节车厢自由穿行，靠站开门时支持步行直接下车！）
      const minZ = -15.6;
      const maxZ = 15.6;
      trainZ = THREE.MathUtils.clamp(trainZ, minZ, maxZ);

      const newCarIdx = resolveCarIndexFromTrainZ(trainZ);
      const carOffset = newCarIdx === 0 ? TRAIN_DIMS.carPitch : newCarIdx === 2 ? -TRAIN_DIMS.carPitch : 0;
      const carLocalZ = trainZ - carOffset;

      const inGangway =
        Math.abs(trainZ - TRAIN_DIMS.carPitch * 0.5) < 0.95 ||
        Math.abs(trainZ + TRAIN_DIMS.carPitch * 0.5) < 0.95;

      const doorSign = trObj ? trObj.openLocalXSign : 1;
      const atOpenDoorway = isDockedOpen && !inGangway && Math.abs(carLocalZ) <= 1.12;

      if (atOpenDoorway && localX * doorSign > 1.24 && boardCooldown <= 0) {
        // 步行跨出开启的车门 -> 无缝平滑下车至高架站台！
        exitRide();
        return;
      }

      const maxHalfX = inGangway ? 0.66 : 0.84;
      if (atOpenDoorway) {
        // 开门侧放开至 1.38m 便于自然走出去，另一侧仍紧锁车壁
        if (doorSign > 0) {
          localX = THREE.MathUtils.clamp(localX, -maxHalfX, 1.38);
        } else {
          localX = THREE.MathUtils.clamp(localX, -1.38, maxHalfX);
        }
      } else {
        localX = THREE.MathUtils.clamp(localX, -maxHalfX, maxHalfX);
      }

      // 车头/车尾流线鼻锥处适度收窄防贴穿前窗
      if (trainZ > 13.8 || trainZ < -13.8) {
        localX = THREE.MathUtils.clamp(localX, -0.62, 0.62);
      }

      const useFirstPerson = !chaseCamera;
      trains.localToWorld(ridingTrainIndex, null, localX, floorYOff, trainZ, _tmpWorldPos);
      api.setPose(
        _tmpWorldPos.x,
        _tmpWorldPos.y,
        _tmpWorldPos.z,
        useFirstPerson ? api.camYaw : walkBodyYaw,
        { speed: walkSpeed, grounded: true, velY: 0, turnRate: 0, crouch: 0, emote: null },
        dt
      );

      if (!api.photo) {
        if (chaseCamera) {
          applyTrainChaseCamera(dt, api);
        } else {
          trains.localToWorld(
            ridingTrainIndex,
            null,
            localX + glideSwayX,
            floorYOff + api.standingEyeHeight + glideBobY,
            trainZ,
            _tmpEyePos
          );
          api.applyFirstPersonCamera(dt, _tmpEyePos, null, 0);
        }
      }
    },
  };

  // -------------------------------------------------------------------------
  // 3. F 键互动提示与触发（与 main.js / GameHUD 无缝协同）
  // -------------------------------------------------------------------------
  function isNearOpenDoorInside() {
    if (state !== 'riding-walk' || ridingTrainIndex < 0) return false;
    const trState = getActiveTrainState();
    if (getTrainDoorPhase(trState) !== 'open') return false;
    const carIdx = resolveCarIndexFromTrainZ(trainZ);
    const carOffset = carIdx === 0 ? TRAIN_DIMS.carPitch : carIdx === 2 ? -TRAIN_DIMS.carPitch : 0;
    const carLocalZ = trainZ - carOffset;
    return Math.abs(carLocalZ) <= 2.35;
  }

  function getInteractPrompt(playerPos) {
    if (elevatorRide) return null;

    // At a doorway the exit always has priority over an adjacent seat.
    if (state === 'riding-walk') {
      if (bench) return { key: 'F', label: '起身 · 云轨长椅', action: 'stand' };
      const trState = getActiveTrainState();
      if (isNearOpenDoorInside()) {
        const st = route.stations[trState.stationIndex];
        return {
          key: 'F',
          label: `下车前往「${st ? st.name : '云轨站'}」站台`,
          action: 'disembark',
        };
      }
      const seat = nearestBench();
      return seat ? { key: 'F', label: '坐下 · 云轨长椅', action: 'sit', seat } : null;
    }

    // 地面或高架站台步行态
    if (!playerPos || (player && player.mode !== 'foot')) return null;

    // 优先检测是否靠近已开门的云轨列车车门（高架站台登车）
    const openTrain = trains.findNearbyOpenTrain(playerPos, 4.6);
    if (getTrainDoorPhase(openTrain?.state) === 'open') {
      return {
        key: 'F',
        label: '登上龙城云轨',
        action: 'board',
        openTrain,
      };
    }

    // 检测是否靠近 8 座车站的地面/高架玻璃观光电梯
    const elev = stations.getNearbyElevator(playerPos);
    if (elev) {
      return {
        key: 'F',
        label: elev.label,
        action: 'elevator',
        elev,
      };
    }

    return null;
  }

  function triggerInteract(playerPos) {
    if (elevatorRide) return false;
    const prompt = getInteractPrompt(playerPos);
    if (!prompt) return false;

    if (prompt.action === 'stand') {
      bench = null;
      return true;
    }
    if (prompt.action === 'sit') return setSeat(prompt.seat.id);
    if (prompt.action === 'disembark') {
      return exitRide();
    }
    if (prompt.action === 'board' && prompt.openTrain) {
      return boardTrain(prompt.openTrain);
    }
    if (prompt.action === 'elevator' && prompt.elev) {
      return startElevatorRide(prompt.elev);
    }
    return false;
  }

  /**
   * 站台快进候车（仅保留给开发者调试接口使用，玩家侧快捷键与入口已移除）：
   * 当位于高架站台且下一班列车 ETA > 10s 时，将本地云轨时刻表推进至进站前 6 秒。
   */
  function fastForwardPlatformWait() {
    if (state !== 'none' || elevatorRide || currentPlatformStationIndex < 0) return false;
    const dockedTr = getDockedTrainAtStation(currentPlatformStationIndex);
    if (dockedTr) return false;
    const nextArr = route.getNextArrivalForStation(currentPlatformStationIndex, monorailTimeSec);
    if (!nextArr || !(nextArr.etaSec > 10.0)) return false;

    const jumpSec = Math.max(0, nextArr.etaSec - 6.0);
    monorailTimeSec += jumpSec;
    const camPos = player?.position || null;
    latestTrainStates = trains.update(0.016, monorailTimeSec, lastNightFactor, camPos);
    stations.update(0.016, monorailTimeSec, lastNightFactor, latestTrainStates, camPos);
    sound?.playMonorailChime?.('station');
    hud?.toast?.('已快进候车 · 列车即将进站', 2600);
    return true;
  }

  const TRAIN_OBB_MAX_DIST_SQ = 130.0 * 130.0;
  const trainObbRegistered = new Uint8Array(trains.trainCount * TRAIN_DIMS.carCount);

  function syncTrainDynamicOBBs(refPos = null) {
    if (!worldCollision || typeof worldCollision.setDynamicOBB !== 'function') return;
    const halfW = TRAIN_DIMS.halfWidth;
    const halfL = TRAIN_DIMS.carLength * 0.5;
    for (let ti = 0; ti < trains.trainCount; ti++) {
      const trState = latestTrainStates[ti];
      const openOrRiding = (state !== 'none' && ridingTrainIndex === ti) || (trState?.doorOpen ?? 0) > 0.5;
      let tooFar = false;
      if (!openOrRiding && refPos) {
        const midTr = trains.getCarTransform(ti, 1);
        if (midTr && midTr.position) {
          const dx = midTr.position.x - refPos.x;
          const dz = midTr.position.z - refPos.z;
          tooFar = dx * dx + dz * dz > TRAIN_OBB_MAX_DIST_SQ;
        }
      }
      for (let ci = 0; ci < TRAIN_DIMS.carCount; ci++) {
        const slot = ti * TRAIN_DIMS.carCount + ci;
        const id = `monorail-train-${ti}-car-${ci}`;
        if (openOrRiding || tooFar) {
          if (trainObbRegistered[slot]) {
            worldCollision.removeDynamicOBB?.(id);
            trainObbRegistered[slot] = 0;
          }
          continue;
        }
        const tr = trains.getCarTransform(ti, ci);
        if (!tr || !tr.position) continue;
        worldCollision.setDynamicOBB(id, {
          cx: tr.position.x,
          cz: tr.position.z,
          halfW,
          halfL,
          yaw: tr.yaw,
          yMin: tr.position.y,
          yMax: tr.position.y + TRAIN_DIMS.roofTopY,
          tag: 'monorail-train',
        });
        trainObbRegistered[slot] = 1;
      }
    }
  }

  function clearTrainDynamicOBBs() {
    if (!worldCollision || typeof worldCollision.removeDynamicOBB !== 'function') return;
    for (let ti = 0; ti < trains.trainCount; ti++) {
      for (let ci = 0; ci < TRAIN_DIMS.carCount; ci++) {
        const slot = ti * TRAIN_DIMS.carCount + ci;
        if (trainObbRegistered[slot]) {
          worldCollision.removeDynamicOBB(`monorail-train-${ti}-car-${ci}`);
          trainObbRegistered[slot] = 0;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. 每帧更新（列车动力学、站台屏蔽门/到站屏、自然跨门登车、报站音效与轨声）
  // -------------------------------------------------------------------------
  function update(dt = 0.016, elapsedSec = 0, nightFactor = 0, cameraPos = null) {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0.016, 0), 0.05);
    lastNightFactor = Number.isFinite(nightFactor) ? nightFactor : 0;
    monorailTimeSec += safeDt * speedScale;
    if (boardCooldown > 0) boardCooldown = Math.max(0, boardCooldown - safeDt);

    const pPos = player?.position || null;
    // 1. 先更新列车位置与车厢姿态，确保后续 PlayerController.update 读取当帧零滞后世界矩阵！
    latestTrainStates = trains.update(
      safeDt,
      monorailTimeSec,
      nightFactor,
      cameraPos,
      pPos,
      state !== 'none' ? ridingTrainIndex : -1
    );
    syncTrainDynamicOBBs(pPos || cameraPos);

    // 2. 更新轨道赛博导光条与车站屏蔽门 / 观光电梯轿厢 / 1Hz LED 到站屏
    track.update(safeDt, nightFactor, monorailTimeSec);
    stations.update(safeDt, monorailTimeSec, nightFactor, latestTrainStates, cameraPos);

    // 3. 判定玩家是否处于某高架站台上（用于站台报站条 + 步行自然穿门登车）
    if (state === 'none' && !elevatorRide && pPos && player?.enabled && player.mode === 'foot') {
      currentPlatformStationIndex = detectPlatformStation(pPos);
      if (currentPlatformStationIndex >= 0 && boardCooldown <= 0) {
        const m = stations.stationsMeta[currentPlatformStationIndex];
        const openTrain = trains.findNearbyOpenTrain(pPos, 3.2);
        if (getTrainDoorPhase(openTrain?.state) === 'open') {
          const loc = m.walkableBounds.worldToStationLocal(pPos, _tmpLocal);
          if (loc.x < -HALF_WID + 0.18) {
            boardTrain(openTrain);
          }
        }
      }
    } else {
      currentPlatformStationIndex = -1;
    }

    // 4. 乘车报站钟声 + 轨道平稳滑行氛围声
    const isRiding = state !== 'none';
    const weather = worldClock?.getWeather?.();
    const isRaining = Boolean(weather && weather.rainIntensity > 0.15);
    if (isRiding) {
      const trState = getActiveTrainState();
      const speed = trState ? trState.speed : 0;
      sound?.updateMonorailAmbience?.(true, speed, isRaining);

      if (trState) {
        if (trState.phase === 'arriving' && lastTrainPhase !== 'arriving') {
          sound?.playMonorailChime?.('station');
        }
        const doorNowOpen = (trState.doorOpen ?? 0) > 0.55;
        if (trState.phase === 'docked' && doorNowOpen && !lastDoorChimeOpen) {
          sound?.playMonorailChime?.('door');
        }
        // 云轨空中环线观光打卡收益：每抵达一座新站点奖励观光柳币，坐满整圈百里柳江环线触发全环线大奖！
        if (trState.phase === 'docked' && Number.isInteger(trState.stationIndex)) {
          const stIdx = trState.stationIndex;
          const totalSt = Array.isArray(route.stations) ? route.stations.length : 0;
          if (stIdx !== lastAwardedStationIdx) {
            lastAwardedStationIdx = stIdx;
            if (!rideVisitedStations.has(stIdx)) {
              rideVisitedStations.add(stIdx);
              const stName = route.stations[stIdx]?.name || '龙城云轨站';
              progressStore?.addCoins?.(25, `monorail_station:${stIdx}`);
              progressStore?.addXp?.(15, 'monorail_station');
              if (totalSt > 0 && rideVisitedStations.size >= totalSt && !rideLoopRewarded) {
                const nowMs = Date.now();
                if (nowMs - rideLastLoopAt > 90000) {
                  rideLoopRewarded = true;
                  rideLastLoopAt = nowMs;
                  progressStore?.addCoins?.(180, 'monorail_full_loop');
                  progressStore?.addXp?.(90, 'monorail_full_loop');
                  sound?.playQuestStepDone?.();
                  hud?.toast?.(`完成龙城云轨百里柳江全景环线！观光大奖 +¥180 · +90XP`, 4200);
                } else {
                  hud?.toast?.(`云轨观光抵达「${stName}」(${rideVisitedStations.size}/${totalSt}) · +¥25`, 2800);
                }
              } else if (totalSt > 0) {
                hud?.toast?.(`云轨观光打卡「${stName}」(${rideVisitedStations.size}/${totalSt}) · +¥25`, 2800);
              }
            }
          }
        }
        lastDoorChimeOpen = doorNowOpen;
        lastTrainPhase = trState.phase;
      }
    } else {
      sound?.updateMonorailAmbience?.(false, 0, false);
    }
  }

  // -------------------------------------------------------------------------
  // 5. HUD 极简云轨报站条数据接口 + M 大地图数据接口
  // -------------------------------------------------------------------------
  function getHudState() {
    if (state !== 'none' && ridingTrainIndex >= 0) {
      const trState = getActiveTrainState();
      if (!trState) return { visible: false };
      const curSt = route.stations[trState.stationIndex];
      const nextSt = route.stations[trState.nextStationIndex];
      const docked = trState.phase === 'docked';
      const doorPhase = getTrainDoorPhase(trState);
      const doorReady = doorPhase === 'open';
      const etaSec = Math.max(0, Math.ceil(trState.etaNextSec || 0));
      const kmh = Math.round((trState.speed || 0) * 3.6);
      const musicOn = Boolean(sound?.isMonorailMusicPlaying?.());

      const badge = chaseCamera
        ? '电影视角'
        : doorReady
          ? '车门已开'
          : '第一视角';

      const stationText = docked
        ? `当前停靠 · ${curSt?.name || '云轨站'}`
        : `下一站 · ${nextSt?.name || '云轨站'}`;

      const etaText = docked
        ? doorReady
          ? '车门已开启'
          : doorPhase === 'opening' ? '车门开启中' : '即将发车'
        : `${kmh} km/h · ${etaSec}s`;

      const scenicKey = docked
        ? `dock:${trState.stationIndex}`
        : trState.phase === 'arriving'
          ? `arr:${trState.nextStationIndex}`
          : `leg:${trState.stationIndex}`;
      const scenicText = docked
        ? curSt?.scenicNote || ''
        : trState.phase === 'arriving'
          ? `即将抵达「${nextSt?.name || '云轨站'}」· ${nextSt?.subtitle || ''}`
          : LEG_SCENIC_HIGHLIGHTS[trState.stationIndex] || nextSt?.scenicNote || '';

      return {
        visible: true,
        mode: state,
        docked: doorReady,
        badge,
        stationText,
        etaText,
        scenicKey,
        scenicText,
        chaseCamera,
        musicPlaying: musicOn,
        canFastForward: false,
      };
    }

    if (currentPlatformStationIndex >= 0) {
      const st = route.stations[currentPlatformStationIndex];
      const dockedTr = getDockedTrainAtStation(currentPlatformStationIndex);
      const nextArr = route.getNextArrivalForStation(currentPlatformStationIndex, monorailTimeSec);
      const doorPhase = getTrainDoorPhase(dockedTr);
      const doorReady = doorPhase === 'open';
      const etaSec = nextArr ? Math.max(0, Math.ceil(nextArr.etaSec || 0)) : 0;
      const canFastForward = Boolean(!dockedTr && nextArr && nextArr.etaSec > 10.0);

      const stationText = `${st.name} · 站台`;
      const etaText = dockedTr
        ? doorReady
          ? '列车已进站'
          : doorPhase === 'opening' ? '车门开启中' : '请候下一班'
        : `下一班 ${etaSec}s`;

      return {
        visible: true,
        mode: 'platform',
        docked: doorReady,
        badge: doorReady ? '列车进站' : '候车站台',
        stationText,
        etaText,
        scenicKey: `plat:${currentPlatformStationIndex}`,
        scenicText: st.scenicNote || st.subtitle || '',
        musicPlaying: false,
        canFastForward,
      };
    }

    return { visible: false };
  }

  function getStations() {
    return stations.stationsMeta.map((m) => ({
      index: m.stationIndex,
      id: m.id,
      name: m.name,
      englishName: m.englishName,
      subtitle: m.subtitle,
      scenicNote: m.scenicNote,
      pos: { x: m.station.pos.x, y: m.station.pos.y, z: m.station.pos.z },
      platformCenter: { x: m.platformCenter.x, y: m.platformCenter.y, z: m.platformCenter.z },
      platformFloorY: m.platformFloorY,
      groundEntry: { x: m.groundPadPos.x, y: m.groundPadPos.y, z: m.groundPadPos.z },
      elevatorPos: { x: m.platformLandingPos.x, y: m.platformFloorY, z: m.platformLandingPos.z },
      isOverWater: Boolean(m.station.isOverWater),
    }));
  }

  function getTrainMapPositions() {
    const out = [];
    for (let i = 0; i < trains.trainCount; i++) {
      const tr = trains.getCarTransform(i, 1);
      if (!tr) continue;
      out.push({
        trainIndex: i,
        x: tr.position.x,
        z: tr.position.z,
        tx: tr.forward.x,
        tz: tr.forward.z,
        isPlayerTrain: state !== 'none' && ridingTrainIndex === i,
      });
    }
    return out;
  }

  function getState() {
    const trState = getActiveTrainState();
    return {
      state,
      trainIndex: ridingTrainIndex,
      carIndex: state === 'riding-walk' ? resolveCarIndexFromTrainZ(trainZ) : -1,
      seatId: bench?.id || null,
      seatLabel: bench ? '云轨长椅' : null,
      chaseCamera,
      musicPlaying: Boolean(sound?.isMonorailMusicPlaying?.()),
      platformStationIndex: currentPlatformStationIndex,
      trainSpeed: trState ? trState.speed : 0,
      trainPhase: trState ? trState.phase : null,
      doorOpen: trState ? trState.doorOpen : 0,
      stationIndex: trState ? trState.stationIndex : currentPlatformStationIndex,
      nextStationIndex: trState ? trState.nextStationIndex : -1,
      localX,
      trainZ,
      speedScale,
      monorailTimeSec,
      elevatorActive: Boolean(elevatorRide),
      canFastForward: Boolean(
        state === 'none' &&
          !elevatorRide &&
          currentPlatformStationIndex >= 0 &&
          !getDockedTrainAtStation(currentPlatformStationIndex) &&
          (route.getNextArrivalForStation(currentPlatformStationIndex, monorailTimeSec)?.etaSec ?? 0) > 10.0
      ),
    };
  }

  function getStats() {
    const trackDC = Number(track.stats?.drawCalls) || 0;
    const stationsDC = Number(stations.stats?.totalMeshes) || 0;
    const trainsDC = Number(trains.stats?.totalVisibleMeshes) || 0;
    return {
      totalLengthMeters: Math.round(route.totalLength),
      cycleDurationSec: Math.round(route.cycleDurationSec),
      headwaySec: Number(route.headwaySec.toFixed(1)),
      stationCount: route.stations.length,
      trainCount: trains.trainCount,
      track: track.stats,
      stations: stations.stats,
      trains: trains.stats,
      estimatedTotalDrawCalls: trackDC + stationsDC + trainsDC,
      dynamicLights: 0,
    };
  }

  // 调试/测试辅助接口（暴露于 window.__MAP_STUDIO__.monorail，严禁用于作弊跳过真按键验收）
  function boardNearest(preferredTrainIndex = null) {
    let idx = Number.isInteger(preferredTrainIndex)
      ? THREE.MathUtils.clamp(preferredTrainIndex, 0, trains.trainCount - 1)
      : 0;
    if (!Number.isInteger(preferredTrainIndex) && player?.position) {
      let bestD = Infinity;
      for (let i = 0; i < trains.trainCount; i++) {
        const c = trains.getCarTransform(i, 1);
        if (!c) continue;
        const d = c.position.distanceTo(player.position);
        if (d < bestD) {
          bestD = d;
          idx = i;
        }
      }
    }
    const st = latestTrainStates[idx] || route.getTrainState(idx, monorailTimeSec);
    return boardTrain({
      trainIndex: idx,
      carIndex: 1,
      stationIndex: st.stationIndex,
      interiorEntryLocal: { carIndex: 1, x: 0, y: TRAIN_DIMS.floorOffsetY, z: 0, trainZ: 0 },
      state: st,
    });
  }

  function nearestBench() {
    const car = resolveCarIndexFromTrainZ(trainZ);
    const along = trainZ - (1 - car) * TRAIN_DIMS.carPitch;
    if (Math.abs(along) < 1.08 || Math.abs(along) > 5.14) return null;
    const carTr = trains.getCarTransform(ridingTrainIndex, car);
    if (!carTr) return null;
    const gaze = Math.sin(player.lookYaw - carTr.yaw);
    let best = null, score = 1.47 ** 2;
    for (const seat of TRAIN_BENCHES[car]) {
      const dz = seat.z - along, dx = seat.x - localX;
      if (Math.abs(dz) > 0.94) continue;
      const value = dx * dx + dz * dz - 0.24 * dx * gaze;
      if (value >= score) continue;
      trains.localToWorld(ridingTrainIndex, car, seat.x, seat.y, seat.z, benchPoint);
      if (isSeatTaken?.(benchPoint)) continue;
      best = seat;
      score = value;
    }
    return best;
  }

  function setSeat(id) {
    if (state !== 'riding-walk' || bench || isNearOpenDoorInside()) return false;
    const seat = nearestBench();
    if (!seat || (id && id !== seat.id)) return false;
    bench = seat;
    lastPlatform = null;
    setChaseCamera(false);
    return true;
  }

  function setChaseCamera(on) {
    if (state === 'none') return false;
    chaseCamera = Boolean(on);
    const midCar = trains.getCarTransform(ridingTrainIndex, 1);
    if (chaseCamera) {
      player?.setView?.('third', { notify: false });
      if (midCar) pendingLookInit = { yaw: midCar.yaw - 0.58, pitch: 0.24 };
    } else {
      player?.setView?.('first', { notify: false });
      const seatCar = bench && trains.getCarTransform(ridingTrainIndex, bench.car);
      if (seatCar) pendingLookInit = { yaw: seatCar.yaw + bench.yaw, pitch: 0.08 };
      else if (midCar) pendingLookInit = { yaw: midCar.yaw + 0.35, pitch: 0.02 };
    }
    return chaseCamera;
  }

  function setSpeedScale(scale = 1.0) {
    const v = Number(scale);
    speedScale = Number.isFinite(v) ? THREE.MathUtils.clamp(v, 0, 20) : 1.0;
    return speedScale;
  }

  function advanceTime(deltaSec = 0) {
    const d = Number(deltaSec);
    if (Number.isFinite(d)) {
      monorailTimeSec = Math.max(0, monorailTimeSec + d);
      latestTrainStates = trains.update(0.016, monorailTimeSec, 0, player?.position || null);
    }
    return monorailTimeSec;
  }

  function dispose() {
    if (voiceAudio) {
      try {
        voiceAudio.pause();
      } catch (err) {
        /* ignore */
      }
      voiceAudio = null;
    }
    exitRide({ teleporting: true, silent: true });
    clearTrainDynamicOBBs();
    worldCollision?.unregisterCustomSurfaceProvider?.('sky-monorail-stations');
    track.dispose?.();
    stations.dispose?.();
    trains.dispose?.();
    if (group.parent) group.parent.remove(group);
  }

  return {
    config: MONORAIL_CONFIG,
    group,
    route,
    track,
    stations,
    trains,
    update,
    getInteractPrompt,
    triggerInteract,
    fastForwardPlatformWait,
    getHudState,
    getMapPolyline: () => mapPolyline,
    getTrainMapPositions,
    getStations,
    getState,
    isRiding: () => state !== 'none',
    getStats,
    boardNearest,
    setSeat,
    setChaseCamera,
    setSpeedScale,
    advanceTime,
    disembark: () => exitRide(),
    exitRide,
    dispose,
  };
}
