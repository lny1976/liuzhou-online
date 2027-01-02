import * as THREE from 'three';
import { finishBuild, finishBuildAsync } from '../BuildSteps.js';
import { createStaticBoundsIndex } from '../StaticBoundsIndex.js';
import { PLINTH_BOUNDS, isInsidePlinth, pointInStaticRing } from '../MapBounds.js';
import {
  ROAD_SPECS,
  clampRoadWidth,
  polylineLength,
  simpleResample,
  distPointToSegment,
  pushStrip,
  pushUpQuad,
  pushSideQuad,
} from './RoadNetworkLayer.js';
import {
  isLiunanEnhancedViaduct,
  emitLiunanViaductMarkings,
  buildLiunanViaductFixtures,
} from './LiunanRoadUpgrade.js';
import {
  isLiubeiEnhancedViaduct,
  emitLiubeiViaductMarkings,
  buildLiubeiViaductFixtures,
} from './LiubeiRoadUpgrade.js';

/**
 * 阶段 1 独立模块（全城行车安全净空与零坠落精修版）：
 * 全城多层城市立交高架（L1 +6.2m / L2 +12.0m / L3 +17.8m 真立体分层）+ 竹鹅溪跨溪小桥
 * - 独立 THREE.Group（ViaductAndCreekBridgeLayer），与地面路网、阶段 3 跨江大桥彻底解耦；
 * - 净空硬约束：跨地面车行道/滨江步道梁底净空 >= 5.0m，跨下层高架梁底净空 >= 4.6m；
 * - 零坠落护栏保护：仅在 |ΔY| <= 0.32m 且无缝贴合的真同层汇流处收口，任何高差 >= 0.35m 或双幅间隙绝不丢护栏；
 * - Y 型分岔延迟起坡（水平脱离后再分高），彻底消除分岔口挤压净空与无护栏断崖；
 * - 精确底座矩形与江岸线交点裁切 + 端对端/T 型中段/阶段 3 跨江引道实时高程对齐 + 紧弯防折叠实心箱梁。
 */

const LAYER_HEIGHTS = {
  0: 0.0,
  1: 6.2,
  2: 12.0,
  3: 17.8,
};

const STAGE3_FALLBACK_CLEARANCE = 6.2;
const BEAM_DEPTH_FULL = 1.05;
const MIN_GROUND_HEADROOM = 5.15;   // 严格 >= 5.0m 梁底净空（含余量）
const MIN_VIADUCT_HEADROOM = 4.75;  // 严格 >= 4.6m 梁底净空（含余量）
const FLUSH_GUARDRAIL_DY = 0.32;    // 仅在 |ΔY| <= 0.32m 的真齐平汇流处允许收口护栏

export function createViaductAndCreekBridgeLayer(geometryData, mapCtx, roadShared, materialLib) {
  return finishBuild(viaductSteps(geometryData, mapCtx, roadShared, materialLib));
}

export function createViaductAndCreekBridgeLayerAsync(geometryData, mapCtx, roadShared, materialLib, yieldIfNeeded) {
  return finishBuildAsync(viaductSteps(geometryData, mapCtx, roadShared, materialLib), yieldIfNeeded);
}

function* viaductSteps(
  geometryData,
  mapCtx,
  roadShared,
  materialLib
) {
  const group = new THREE.Group();
  group.name = 'ViaductAndCreekBridgeLayer';

  const { viaductCandidates, creekBridges, groundFootprint, groundEndGrid, stage3Endpoints } = roadShared;

  // 预构建阶段 3 跨江桥头引道精确高程与净空索引（优先使用 RoadNetworkLayer 导出的 queryStage3Approach）
  const s3Index = buildStage3ApproachIndex(geometryData, mapCtx, roadShared, stage3Endpoints);

  // 预收集地面人行步道/滨江步道线段，保证高架跨越滨江步道同样留足净空
  const footwayIndex = buildFootwayCrossIndex(geometryData, mapCtx);

  // 1. 构建真多层高架与立交（飞鹅、红光、文昌东、潭中、龙屯、广雅西、白沙北）
  yield;
  const viaductSub = yield* buildMultiLevelViaducts(
    viaductCandidates,
    mapCtx,
    groundFootprint,
    groundEndGrid,
    footwayIndex,
    s3Index,
    materialLib,
    geometryData
  );
  if (viaductSub) group.add(viaductSub);
  yield;

  // 2. 构建西南角竹鹅溪及城区小支流跨溪小桥（含广雅大桥东岸引道无缝衔接，传入 groundFootprint 防止桥墩堵地面主干道）
  const creekSub = buildCreekBridges(creekBridges, mapCtx, s3Index, materialLib, groundFootprint);
  if (creekSub) group.add(creekSub);

  return group;
}

/* ============================================================================
 * 0. 精确地形三角高程采样 + 阶段 3 跨江引道与步道空间索引
 * ============================================================================ */

function sampleTerrainMeshHeight(x, z, mapCtx) {
  const t = mapCtx.terrain;
  if (!t || !t.heights) return mapCtx.sampleHeight(x, z);
  const { minX, minZ, step, nx, nz, heights } = t;
  const fx = (x - minX) / step;
  const fz = (z - minZ) / step;
  const ix = Math.max(0, Math.min(nx - 2, Math.floor(fx)));
  const iz = Math.max(0, Math.min(nz - 2, Math.floor(fz)));
  const u = Math.max(0, Math.min(1, fx - ix));
  const v = Math.max(0, Math.min(1, fz - iz));
  const i00 = iz * nx + ix;
  const h00 = heights[i00];
  const h10 = heights[i00 + 1];
  const h01 = heights[i00 + nx];
  const h11 = heights[i00 + nx + 1];
  const triA = u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
  const triB = u >= v ? h00 + (h10 - h00) * u + (h11 - h10) * v : h00 + (h11 - h01) * u + (h01 - h00) * v;
  return Math.max(mapCtx.sampleHeight(x, z), triA, triB);
}

function prepareSecondaryWaterBodies(geometryData, mapCtx) {
  const bodies = [];
  const waters = (geometryData && geometryData.waters) || [];
  for (let i = 1; i < waters.length; i++) {
    const w = waters[i];
    const ring = w && w.rings && w.rings[0];
    if (!Array.isArray(ring) || ring.length < 3) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let minEdgeH = Infinity;
    for (const p of ring) {
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]);
      minEdgeH = Math.min(minEdgeH, sampleTerrainMeshHeight(p[0], p[1], mapCtx));
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minEdgeH)) continue;
    // 与 WorldCollision 的二级水体标高算法保持一致，另在约束处预留 0.20m 安全余量。
    const level = Number.isFinite(w.level) ? Math.max(w.level, minEdgeH + 0.06) : minEdgeH + 0.06;
    bodies.push({ ring, holes: w.rings.length > 1 ? w.rings.slice(1) : null, minX, maxX, minZ, maxZ, level });
  }
  return bodies;
}

function buildFootwayCrossIndex(geometryData, mapCtx) {
  const cellSize = 24;
  const grid = new Map();
  const segs = [];
  const rawRoads = (geometryData && geometryData.roads) || [];

  for (const r of rawRoads) {
    if (!r.path || r.path.length < 2 || r.bridge || r.kind !== 'footway') continue;
    if (!r.path.some(([x, z]) => isInsidePlinth(x, z, 60))) continue;
    const halfW = clampRoadWidth(r.width, 'footway') * 0.5;
    for (let i = 0; i + 1 < r.path.length; i++) {
      const a = r.path[i], b = r.path[i + 1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.2) continue;
      const seg = {
        ax: a[0], az: a[1], bx: b[0], bz: b[1], halfW,
        minX: Math.min(a[0], b[0]) - halfW - 3,
        maxX: Math.max(a[0], b[0]) + halfW + 3,
        minZ: Math.min(a[1], b[1]) - halfW - 3,
        maxZ: Math.max(a[1], b[1]) + halfW + 3,
      };
      const id = segs.length;
      segs.push(seg);
      const gx0 = Math.floor(seg.minX / cellSize);
      const gx1 = Math.floor(seg.maxX / cellSize);
      const gz0 = Math.floor(seg.minZ / cellSize);
      const gz1 = Math.floor(seg.maxZ / cellSize);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let list = grid.get(key);
          if (!list) { list = []; grid.set(key, list); }
          list.push(id);
        }
      }
    }
  }

  return {
    findCrossingGroundY(x, z, margin) {
      const gx0 = Math.floor((x - margin - 4) / cellSize);
      const gx1 = Math.floor((x + margin + 4) / cellSize);
      const gz0 = Math.floor((z - margin - 4) / cellSize);
      const gz1 = Math.floor((z + margin + 4) / cellSize);
      let maxY = -Infinity;
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const list = grid.get(`${gx},${gz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const s = segs[list[k]];
            const d = distPointToSegment(x, z, s.ax, s.az, s.bx, s.bz);
            if (d <= s.halfW + margin) {
              const gy = sampleTerrainMeshHeight(x, z, mapCtx) + ROAD_SPECS.footway.deckLift;
              if (gy > maxY) maxY = gy;
            }
          }
        }
      }
      return maxY;
    },
  };
}

function measureWetLengthLocal(path, mapCtx) {
  let wet = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.1) continue;
    const steps = Math.max(2, Math.ceil(len / 8));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      if (mapCtx.isInRiver(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) {
        wet += len / steps;
      }
    }
  }
  return wet;
}

function buildStage3ApproachIndex(geometryData, mapCtx, roadShared, stage3Endpoints = []) {
  const segments = [];
  const rawRoads = (geometryData && geometryData.roads) || [];

  for (const r of rawRoads) {
    if (!r.path || r.path.length < 2 || !r.bridge) continue;
    if (!r.path.some(([x, z]) => isInsidePlinth(x, z, 80))) continue;
    if (measureWetLengthLocal(r.path, mapCtx) <= 45) continue;

    const spec = ROAD_SPECS[r.kind] || ROAD_SPECS.primary;
    const halfW = clampRoadWidth(r.width, r.kind) * 0.5;
    const pts = simpleResample(r.path, 4.0);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const aIn = mapCtx.isInRiver(a[0], a[1]);
      const bIn = mapCtx.isInRiver(b[0], b[1]);
      if (aIn && bIn && mapCtx.distanceToRiverShore(a[0], a[1], 25) > 20 && mapCtx.distanceToRiverShore(b[0], b[1], 25) > 20) {
        continue;
      }
      segments.push({
        ax: a[0], az: a[1],
        bx: b[0], bz: b[1],
        halfW,
        deckLift: spec.deckLift,
        isStartCap: i === 0,
        isEndCap: i === pts.length - 2,
        minX: Math.min(a[0], b[0]) - halfW - 16,
        maxX: Math.max(a[0], b[0]) + halfW + 16,
        minZ: Math.min(a[1], b[1]) - halfW - 16,
        maxZ: Math.max(a[1], b[1]) + halfW + 16,
      });
    }
  }

  const segmentsAt = createStaticBoundsIndex(segments, 32);
  const hasSharedQuery = Boolean(roadShared && typeof roadShared.queryStage3Approach === 'function');

  function fallbackClearance(x, z) {
    const dist = mapCtx.distanceToRiverShore(x, z, 80);
    const t = Math.max(0, Math.min(1, 1 - dist / 68));
    return t * t * (3 - 2 * t) * STAGE3_FALLBACK_CLEARANCE;
  }

  function query(x, z, maxDist = 14) {
    if (hasSharedQuery) {
      const hit = roadShared.queryStage3Approach(x, z, maxDist);
      if (hit && Number.isFinite(hit.y)) {
        const px = Number.isFinite(hit.px) ? hit.px : x;
        const pz = Number.isFinite(hit.pz) ? hit.pz : z;
        const dist = Number.isFinite(hit.dist) ? hit.dist : Math.hypot(x - px, z - pz);
        const clearance = Number.isFinite(hit.clearance)
          ? hit.clearance
          : hit.y - mapCtx.sampleHeight(px, pz) - 0.188;
        return {
          y: hit.y,
          clearance,
          dist,
          px,
          pz,
          isShoreEnd: mapCtx.distanceToRiverShore(px, pz, 25) < 18,
          source: 'roadShared',
        };
      }
    }

    let bestSeg = null;
    let bestD = maxDist;
    let bestPx = x;
    let bestPz = z;
    const candidates = segmentsAt(x, z);
    for (let i = 0; i < candidates.length; i++) {
      const s = candidates[i];
      if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 1e-8 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.ax + t * dx;
      const pz = s.az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < bestD) {
        bestD = d;
        bestSeg = s;
        bestPx = px;
        bestPz = pz;
      }
    }
    if (bestSeg) {
      const shoreD = mapCtx.distanceToRiverShore(bestPx, bestPz, 80);
      const isWet = mapCtx.isInRiver(bestPx, bestPz);
      const clearance = isWet ? STAGE3_FALLBACK_CLEARANCE : fallbackClearance(bestPx, bestPz);
      const baseH = isWet
        ? Math.max(mapCtx.sampleHeight(bestPx, bestPz), PLINTH_BOUNDS.waterY + 2.8)
        : mapCtx.sampleHeight(bestPx, bestPz);
      return {
        y: baseH + bestSeg.deckLift + clearance,
        clearance,
        dist: bestD,
        px: bestPx,
        pz: bestPz,
        isShoreEnd: isWet || shoreD < 18,
        source: 'fallbackSeg',
      };
    }

    let bestEp = null;
    let bestEpD = maxDist;
    for (const ep of stage3Endpoints) {
      const d = Math.hypot(x - ep.x, z - ep.z);
      if (d < bestEpD) {
        bestEpD = d;
        bestEp = ep;
      }
    }
    if (bestEp) {
      const isWet = mapCtx.isInRiver(bestEp.x, bestEp.z);
      const clearance = isWet ? STAGE3_FALLBACK_CLEARANCE : fallbackClearance(bestEp.x, bestEp.z);
      const baseH = isWet
        ? Math.max(mapCtx.sampleHeight(bestEp.x, bestEp.z), PLINTH_BOUNDS.waterY + 2.8)
        : mapCtx.sampleHeight(bestEp.x, bestEp.z);
      return {
        y: baseH + 0.188 + clearance,
        clearance,
        dist: bestEpD,
        px: bestEp.x,
        pz: bestEp.z,
        isShoreEnd: isWet || mapCtx.distanceToRiverShore(bestEp.x, bestEp.z, 25) < 18,
        source: 'shoreEndpoint',
      };
    }

    return null;
  }

  function clearanceToDeck(x, y, z, maxDy = FLUSH_GUARDRAIL_DY) {
    let minClr = 14;
    const candidates = segmentsAt(x, z);
    for (let i = 0; i < candidates.length; i++) {
      const s = candidates[i];
      if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz;
      const rawT = l2 > 1e-8 ? ((x - s.ax) * dx + (z - s.az) * dz) / l2 : 0;
      // 端对端顺向对接（如广雅西高架 #386/#671 在 x=-2001.10 处齐平接入主桥）时，
      // 绝不因前方跨江段端点误判把高架外侧护栏提前截停！
      if ((rawT <= 0.02 && s.isStartCap) || (rawT >= 0.98 && s.isEndCap)) continue;
      let t = rawT;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.ax + t * dx;
      const pz = s.az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      const clr = d - s.halfW;
      if (clr >= minClr) continue;

      let deckY;
      if (hasSharedQuery) {
        const hit = roadShared.queryStage3Approach(px, pz, 4.0);
        if (hit && Number.isFinite(hit.y)) {
          deckY = hit.y;
        }
      }
      if (deckY === undefined) {
        const isWet = mapCtx.isInRiver(px, pz);
        const c = isWet ? STAGE3_FALLBACK_CLEARANCE : fallbackClearance(px, pz);
        const bh = isWet
          ? Math.max(mapCtx.sampleHeight(px, pz), PLINTH_BOUNDS.waterY + 2.8)
          : mapCtx.sampleHeight(px, pz);
        deckY = bh + s.deckLift + c;
      }

      if (Math.abs(deckY - y) <= maxDy) {
        minClr = clr;
      }
    }
    return minClr;
  }

  return { query, clearanceToDeck };
}

/* ============================================================================
 * 1. 多层城市高架立交（净空约束包络求解 + 延迟分高 + 零坠落严密护栏）
 * ============================================================================ */

function* buildMultiLevelViaducts(
  candidates,
  mapCtx,
  groundFootprint,
  groundEndGrid,
  footwayIndex,
  s3Index,
  materialLib,
  geometryData
) {
  if (!candidates || candidates.length === 0) return null;

  // 1.1 预处理高架折线：精确矩形+岸线交点裁切 + 闭环检测 + 平滑重采样
  const viaducts = [];
  let vid = 200000;
  const rawRoadsForStubs = (geometryData && geometryData.roads) || [];
  const usedStubRoads = new Set();
  for (const item of candidates) {
    const spec = item.spec;
    let road = item.road;
    // 吸收与候选高架端点直接相连的短桥段（如 OSM 被拆开的 <8m 接驳桥），避免端点前留下水面断口。
    let extPath = road.path.map((p) => [p[0], p[1]]);
    let extended = true;
    while (extended) {
      extended = false;
      const end = extPath[extPath.length - 1];
      for (const rr of rawRoadsForStubs) {
        if (!rr || rr === road || !rr.bridge || !rr.path || rr.path.length < 2 || usedStubRoads.has(rr)) continue;
        if (rr.kind !== road.kind || (rr.layer || 1) !== (road.layer || 1)) continue;
        const rp = rr.path;
        let rpLen = 0;
        for (let k = 1; k < rp.length; k++) rpLen += Math.hypot(rp[k][0] - rp[k - 1][0], rp[k][1] - rp[k - 1][1]);
        if (rpLen > 15 || Math.abs((rr.width || 0) - (road.width || 0)) > (rpLen < 8 ? 2.5 : 0.25)) continue;
        if ((rr.name || '') !== (road.name || '')) continue;
        const dEndToStart = Math.hypot(rp[0][0] - end[0], rp[0][1] - end[1]);
        const dEndToEnd = Math.hypot(rp[rp.length - 1][0] - end[0], rp[rp.length - 1][1] - end[1]);
        if (dEndToStart < 1.6) {
          extPath = extPath.concat(rp.slice(1).map((p) => [p[0], p[1]]));
          usedStubRoads.add(rr); extended = true; break;
        }
        if (dEndToEnd < 1.6) {
          extPath = extPath.concat(rp.slice(0, -1).reverse().map((p) => [p[0], p[1]]));
          usedStubRoads.add(rr); extended = true; break;
        }
      }
    }
    if (extPath.length !== road.path.length) {
      road = { ...road, path: extPath };
    }
    const clippedRuns = clipViaductToDryPlinth(road.path, mapCtx);
    const width = clampRoadWidth(road.width, road.kind);
    const layer = Math.max(1, Math.min(3, Number(road.layer || 1)));

    for (const run of clippedRuns) {
      const len = polylineLength(run);
      if (len < 8.0) continue;
      const isClosedLoop =
        run.length >= 4 &&
        Math.hypot(run[0][0] - run[run.length - 1][0], run[0][1] - run[run.length - 1][1]) < 1.5;
      const smoothed = smoothCurvePreserveEnds(run, isClosedLoop ? 2 : 3, isClosedLoop);
      const pts = adaptiveResampleViaduct(smoothed, isClosedLoop);
      if (pts.length < 2) continue;

      const cumLen = [0];
      for (let i = 1; i < pts.length; i++) {
        cumLen.push(cumLen[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      }
      viaducts.push({
        id: vid++,
        name: road.name || '',
        spec,
        width,
        layer,
        isClosedLoop,
        pts,
        cumLen,
        totalLen: cumLen[cumLen.length - 1],
      });
    }
  }
  if (viaducts.length === 0) return null;

  // 1.2 构建精确端点拓扑聚类（2.2m 容差）
  const nodes = [];
  function getOrAddNode(x, z) {
    for (const n of nodes) {
      if (Math.hypot(n.x - x, n.z - z) < 2.2) return n;
    }
    const n = {
      x,
      z,
      layers: [],
      viaductRefs: [],
      stage3Hit: null,
      tMergeHost: null,
      touchesGroundEnd: false,
      exactY: null,
      clearance: LAYER_HEIGHTS[1],
      atPlinthBorder:
        Math.abs(x - PLINTH_BOUNDS.minX) < 8.0 ||
        Math.abs(x - PLINTH_BOUNDS.maxX) < 8.0 ||
        Math.abs(z - PLINTH_BOUNDS.minZ) < 8.0 ||
        Math.abs(z - PLINTH_BOUNDS.maxZ) < 8.0,
    };
    nodes.push(n);
    return n;
  }

  for (const v of viaducts) {
    if (v.isClosedLoop) {
      v.startNode = null;
      v.endNode = null;
      continue;
    }
    const pStart = v.pts[0];
    const pEnd = v.pts[v.pts.length - 1];
    v.startNode = getOrAddNode(pStart[0], pStart[1]);
    v.endNode = getOrAddNode(pEnd[0], pEnd[1]);
    v.startNode.layers.push(v.layer);
    v.endNode.layers.push(v.layer);
    v.startNode.viaductRefs.push({ v, isStart: true });
    v.endNode.viaductRefs.push({ v, isStart: false });
  }

  // 1.3 节点归属四级优先级识别
  for (const n of nodes) {
    if (n.atPlinthBorder) continue;

    // Priority 1: 阶段 3 跨江桥头引道
    const s3 = s3Index.query(n.x, n.z, 14.5);
    if (s3) {
      const directTouch = s3.dist < 5.5;
      const shoreBridgeAlign =
        s3.isShoreEnd && s3.dist < 14.5 && n.viaductRefs.length === 1 && isAlignedToward(n.viaductRefs[0], s3.px, s3.pz);
      if (directTouch || shoreBridgeAlign) {
        n.stage3Hit = s3;
        n.exactY = s3.y;
        n.clearance = s3.clearance;
        if (shoreBridgeAlign && s3.dist > 0.5) {
          extendViaductEndTo(n.viaductRefs[0], s3.px, s3.pz);
          n.x = s3.px;
          n.z = s3.pz;
        }
        continue;
      }
    }

    // Priority 2: 端对中段 T 型汇流至另一条高架（优先于地面回退）
    if (n.viaductRefs.length === 1) {
      const ref = n.viaductRefs[0];
      const selfV = ref.v;
      const hitsGroundEnd = groundEndGrid && groundEndGrid.hasNear(n.x, n.z, 3.0);
      const mergeHit = findBestTMergeHost(n.x, n.z, selfV, viaducts, hitsGroundEnd);
      if (mergeHit) {
        n.tMergeHost = mergeHit;
        if (mergeHit.dist > 0.08 && mergeHit.dist <= 2.5) {
          snapViaductEndSmoothly(ref, mergeHit.px, mergeHit.pz);
        }
        continue;
      }
    }

    // Priority 4: 真实地面道路端点 或 孤立残端 -> 一律平滑落地 (0.0m)
    const hitsGroundEndpoint = groundEndGrid && groundEndGrid.hasNear(n.x, n.z, 3.2);
    const isIsolatedStub = n.viaductRefs.length === 1;
    if (hitsGroundEndpoint || isIsolatedStub) {
      n.touchesGroundEnd = true;
      n.clearance = 0.0;
    } else {
      const minLayer = Math.min(...n.layers);
      n.clearance = LAYER_HEIGHTS[minLayer] ?? LAYER_HEIGHTS[1];
    }
  }

  for (const n of nodes) {
    if (n.atPlinthBorder) {
      const minLayer = Math.min(...n.layers);
      n.clearance = LAYER_HEIGHTS[minLayer] ?? LAYER_HEIGHTS[1];
    } else if (n.tMergeHost) {
      n.clearance = LAYER_HEIGHTS[n.tMergeHost.host.layer] ?? LAYER_HEIGHTS[1];
    }
  }

  yield;
  const secondaryWaterBodies = prepareSecondaryWaterBodies(geometryData, mapCtx);
  // 1.4 预计算每条高架的切法线、地面高程、地面道路跨越净空包络、以及 Y 型分岔水平脱离距离 sHold
  for (const v of viaducts) {
    const nPts = v.pts.length;
    v.nxArr = new Float64Array(nPts);
    v.nzArr = new Float64Array(nPts);
    v.yArr = new Float64Array(nPts);
    v.clearArr = new Float64Array(nPts);
    v.hGroundArr = new Float64Array(nPts);
    v.reqGroundY = new Float64Array(nPts);
    v.reqViaductY = new Float64Array(nPts);
    v.reqWaterY = new Float64Array(nPts);
    v.reqGroundY.fill(-1e9);
    v.reqViaductY.fill(-1e9);
    v.reqWaterY.fill(-1e9);

    computeSmoothNormals(v);
    for (let i = 0; i < nPts; i++) {
      v.hGroundArr[i] = sampleTerrainMeshHeight(v.pts[i][0], v.pts[i][1], mapCtx);
      const px = v.pts[i][0], pz = v.pts[i][1];
      if (mapCtx.isInRiver(px, pz)) {
        v.reqWaterY[i] = mapCtx.waterY + 0.55; // 江面通行阈值 +0.35m，再留 0.20m 余量
        continue;
      }
      for (const w of secondaryWaterBodies) {
        if (px < w.minX || px > w.maxX || pz < w.minZ || pz > w.maxZ) continue;
        if (!pointInStaticRing(px, pz, w.ring)) continue;
        if (w.holes && w.holes.some((hole) => pointInStaticRing(px, pz, hole))) continue;
        if (v.hGroundArr[i] > w.level + 0.45) continue; // 地形已高出水面，按陆地处理
        // 内湖通行阈值为水面 +0.15m；额外 +0.20m 防止厘米级贴水桥面被误判成水域。
        v.reqWaterY[i] = Math.max(v.reqWaterY[i], w.level + 0.35);
      }
    }

    // 计算跨地面车行道/步道的最低桥面高程约束（>= lowerGroundY + BEAM_DEPTH_FULL + MIN_GROUND_HEADROOM）
    computeGroundCrossingConstraints(v, groundFootprint, footwayIndex, mapCtx);

    // 预检该高架中段是否实际跨越底层地面车行道
    v.crossesGroundRoad = false;
    for (let i = 0; i < nPts; i++) {
      if (v.reqGroundY[i] > -1e8) {
        v.crossesGroundRoad = true;
        break;
      }
    }

    // 计算起止端 Y 型分岔的水平脱离距离（防止高架在水平尚未脱离下层桥面时提前爬升造成挤压净空与无护栏断崖！）
    v.holdStartDist = 0;
    v.holdEndDist = 0;
  }

  // 计算同节点分岔高架的水平脱离保持距离 sHold
  for (const n of nodes) {
    if (n.viaductRefs.length < 2) continue;
    for (let a = 0; a < n.viaductRefs.length; a++) {
      const refA = n.viaductRefs[a];
      for (let b = 0; b < n.viaductRefs.length; b++) {
        if (a === b) continue;
        const refB = n.viaductRefs[b];
        // 若两段同向分叉且 refA 属于更高层（后续要起坡分离）
        const dirA = getEndInwardDir(refA);
        const dirB = getEndInwardDir(refB);
        if (dirA[0] * dirB[0] + dirA[1] * dirB[1] < 0.35) continue;
        if (refA.v.layer > refB.v.layer) {
          const sClr = measureLateralClearDist(refA, refB);
          const capped = Math.min(sClr, Math.min(54, refA.v.totalLen * 0.16));
          if (refA.isStart) refA.v.holdStartDist = Math.max(refA.v.holdStartDist, capped);
          else refA.v.holdEndDist = Math.max(refA.v.holdEndDist, capped);
        }
      }
    }
  }

  // 预检测高架跨高架的真正立体跨越点（如白沙西 #752 跨环岛 #747、潭中 L2 跨 L1、飞鹅 L3 跨 L2）
  const viaductCrossings = detectMidSpanViaductCrossings(viaducts);

  // 1.5 六轮迭代高程求解：
  //     同时满足 (1) 端对端/阶段 3/T-merge 0.00m 衔接，(2) Y 型分岔延迟起坡，
  //     (3) 跨地面道路/步道梁底净空 >= 5.0m，(4) 跨下层高架梁底净空 >= 4.6m！
  for (let pass = 0; pass < 6; pass++) {
    yield;
    // 每轮先根据上一轮高程更新高架跨高架净空约束
    if (pass >= 1) {
      for (const v of viaducts) v.reqViaductY.fill(-1e9);
      for (const cr of viaductCrossings) {
        const lowerY = cr.lower.yArr[cr.lowerIdx];
        const minUpperY = lowerY + BEAM_DEPTH_FULL + MIN_VIADUCT_HEADROOM;
        const upper = cr.upper;
        const sCenter = upper.cumLen[cr.upperIdx];
        const spread = cr.lower.width * 0.5 + 5.0;
        for (let i = 0; i < upper.pts.length; i++) {
          if (Math.abs(upper.cumLen[i] - sCenter) <= spread) {
            if (minUpperY > upper.reqViaductY[i]) upper.reqViaductY[i] = minUpperY;
          }
        }
      }
    }

    for (const v of viaducts) {
      const nPts = v.pts.length;
      const targetH = LAYER_HEIGHTS[v.layer] ?? LAYER_HEIGHTS[1];
      const microBias = ((v.id % 5) - 2) * 0.004;

      if (v.isClosedLoop) {
        for (let i = 0; i < nPts; i++) {
          const yBase = v.hGroundArr[i] + v.spec.deckLift + targetH;
          const yReq = Math.max(yBase, v.reqGroundY[i], v.reqViaductY[i], v.reqWaterY[i]);
          v.yArr[i] = yReq + microBias;
          v.clearArr[i] = v.yArr[i] - v.hGroundArr[i] - v.spec.deckLift;
        }
        continue;
      }

      const hStart =
        v.startNode.exactY !== null
          ? v.startNode.exactY - v.hGroundArr[0] - v.spec.deckLift
          : v.startNode.clearance;
      const hEnd =
        v.endNode.exactY !== null
          ? v.endNode.exactY - v.hGroundArr[nPts - 1] - v.spec.deckLift
          : v.endNode.clearance;

      const yStartWorld =
        v.startNode.exactY !== null
          ? v.startNode.exactY
          : v.hGroundArr[0] + v.spec.deckLift + hStart;
      const yEndWorld =
        v.endNode.exactY !== null
          ? v.endNode.exactY
          : v.hGroundArr[nPts - 1] + v.spec.deckLift + hEnd;

      const oneGroundEnd = v.startNode.touchesGroundEnd !== v.endNode.touchesGroundEnd;
      const flatBothGround =
        v.layer === 1 && hStart < 0.45 && hEnd < 0.45 && v.totalLen < 95 && !v.crossesGroundRoad;
      const useMonotonicWorldY =
        oneGroundEnd ||
        flatBothGround ||
        v.totalLen < 65 ||
        targetH <= Math.max(hStart, hEnd) + 1.15;

      // 1) 生成基础纵坡曲线 baseY[i]（考虑 Y 型分岔水平脱离延迟起坡 holdStartDist / holdEndDist）
      const baseY = new Float64Array(nPts);
      const effStart = v.holdStartDist;
      const effEnd = v.totalLen - v.holdEndDist;
      const effLen = Math.max(10, effEnd - effStart);
      const rampSpan = Math.min(72, effLen * 0.36);

      for (let i = 0; i < nPts; i++) {
        const s = v.cumLen[i];
        const yFloor = v.hGroundArr[i] + v.spec.deckLift;

        if (useMonotonicWorldY) {
          const u = v.totalLen > 0.1 ? s / v.totalLen : 0.5;
          const smFull = u * u * (3 - 2 * u);
          baseY[i] = Math.max(yStartWorld + (yEndWorld - yStartWorld) * smFull, yFloor);
        } else {
          let clearH;
          if (s <= effStart) {
            clearH = hStart;
          } else if (s >= effEnd) {
            clearH = hEnd;
          } else {
            const sLocal = s - effStart;
            if (sLocal < rampSpan) {
              const t = sLocal / rampSpan;
              clearH = hStart + (targetH - hStart) * (t * t * (3 - 2 * t));
            } else if (effLen - sLocal < rampSpan) {
              const t = (effLen - sLocal) / rampSpan;
              clearH = hEnd + (targetH - hEnd) * (t * t * (3 - 2 * t));
            } else {
              clearH = targetH;
            }
          }
          baseY[i] = yFloor + clearH;
        }
      }

      // 2) 应用跨地面道路 (>=5.0m) 与跨下层高架 (>=4.6m) 最低净空包络（严格保端点、严格平顺无折角！）
      const envY = applySmoothMinimumEnvelope(v, baseY, yStartWorld, yEndWorld);

      for (let i = 0; i < nPts; i++) {
        const u = v.totalLen > 0.1 ? v.cumLen[i] / v.totalLen : 0.5;
        const bias = microBias * Math.sin(u * Math.PI);
        v.yArr[i] = envY[i] + bias;
        v.clearArr[i] = v.yArr[i] - v.hGroundArr[i] - v.spec.deckLift;
      }

      // 严格锁定精确端点 Y
      if (v.startNode.exactY !== null) {
        v.yArr[0] = v.startNode.exactY;
        v.clearArr[0] = v.startNode.exactY - v.hGroundArr[0] - v.spec.deckLift;
      }
      if (v.endNode.exactY !== null) {
        v.yArr[nPts - 1] = v.endNode.exactY;
        v.clearArr[nPts - 1] = v.endNode.exactY - v.hGroundArr[nPts - 1] - v.spec.deckLift;
      }
    }

    // 更新所有 T-merge 节点到宿主高架投影点的实时精准高程
    for (const n of nodes) {
      if (!n.tMergeHost) continue;
      const { host, segIdx, t } = n.tMergeHost;
      const idx0 = Math.min(host.yArr.length - 1, Math.max(0, segIdx));
      const idx1 = Math.min(host.yArr.length - 1, idx0 + 1);
      n.exactY = host.yArr[idx0] * (1 - t) + host.yArr[idx1] * t;
      n.clearance = host.clearArr[idx0] * (1 - t) + host.clearArr[idx1] * t;
    }
  }

  yield;
  // 1.6 建立 3D 高差感知高架空间索引
  const v3dIndex = build3DViaductIndex(viaducts);

  const subGroup = new THREE.Group();
  subGroup.name = 'MultiLevelUrbanViaducts';

  const deckPos = [];
  const boxGirderPos = [];
  const parapetPos = [];
  const markWhitePos = [];
  const markYellowPos = [];
  const outlineSegs = [];
  const pierMatrices = [];
  const capMatrices = [];
  const openParapetEnds = [];
  const liunanViaductRecords = [];
  const liubeiViaductRecords = [];
  const dummy = new THREE.Object3D();

  // 1.7 仅为真正存在折角的多向同层高架汇合节点添加实心衔接盘
  for (const n of nodes) {
    if (n.viaductRefs.length < 2) continue;
    if (n.touchesGroundEnd || n.stage3Hit || n.atPlinthBorder || n.tMergeHost) continue;
    const dirs = n.viaductRefs.map((ref) => getEndOutwardDir(ref));
    let needsHubFill = n.viaductRefs.length >= 3;
    if (!needsHubFill && dirs.length === 2) {
      const dot = dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1];
      if (dot > -0.95) needsHubFill = true;
    }
    if (!needsHubFill) continue;

    let minHalfW = Infinity;
    let avgY = 0;
    for (const ref of n.viaductRefs) {
      minHalfW = Math.min(minHalfW, ref.v.width * 0.5);
      avgY += ref.isStart ? ref.v.yArr[0] : ref.v.yArr[ref.v.yArr.length - 1];
    }
    avgY /= n.viaductRefs.length;
    const fillR = Math.max(1.5, minHalfW * 0.96);
    pushSolidDisk(deckPos, boxGirderPos, n.x, avgY, n.z, fillR, BEAM_DEPTH_FULL, 14);
  }

  // 1.8 逐条挤出防折叠梯形箱梁 + 零坠落 6 面实心护栏 + 标线 + 避让桥墩
  for (const v of viaducts) {
    yield;
    const pts = v.pts;
    const nPts = pts.length;
    const segCount = nPts - 1;
    const halfW = v.width * 0.5;
    const bellyHalfW = Math.max(1.2, halfW - 0.85);
    const baseParapetW = 0.42;
    const baseParapetH = 0.84;
    const wingDrop = 0.28;

    const deckL = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, -halfW, v.isClosedLoop);
    const deckR = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, halfW, v.isClosedLoop);
    const outL = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, -(halfW + baseParapetW), v.isClosedLoop);
    const outR = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, halfW + baseParapetW, v.isClosedLoop);
    const bellyL = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, -bellyHalfW, v.isClosedLoop);
    const bellyR = buildSafeOffsetCurve(pts, v.nxArr, v.nzArr, bellyHalfW, v.isClosedLoop);

    const parapetHArr = new Float64Array(nPts);
    const beamDepthArr = new Float64Array(nPts);
    const stage3ParapetH = 0.68;
    for (let i = 0; i < nPts; i++) {
      const clr = v.clearArr[i];
      let pH = baseParapetH;
      if (!v.isClosedLoop) {
        const dStart = v.cumLen[i];
        const dEnd = v.totalLen - v.cumLen[i];
        if (v.startNode.stage3Hit && dStart < 18.0) {
          const t = dStart / 18.0;
          pH = Math.min(pH, stage3ParapetH + (baseParapetH - stage3ParapetH) * (t * t * (3 - 2 * t)));
        }
        if (v.endNode.stage3Hit && dEnd < 18.0) {
          const t = dEnd / 18.0;
          pH = Math.min(pH, stage3ParapetH + (baseParapetH - stage3ParapetH) * (t * t * (3 - 2 * t)));
        }
        const nearGroundStart = v.startNode.touchesGroundEnd && dStart < 10.0;
        const nearGroundEnd = v.endNode.touchesGroundEnd && dEnd < 10.0;
        if ((nearGroundStart || nearGroundEnd) && clr < 0.95) {
          const t = Math.max(0, Math.min(1, clr / 0.95));
          pH = Math.min(pH, 0.22 + (baseParapetH - 0.22) * (t * t * (3 - 2 * t)));
        }
      }
      parapetHArr[i] = pH;

      if (clr < 1.25) {
        const t = Math.max(0, Math.min(1, clr / 1.25));
        beamDepthArr[i] = 0.34 + (BEAM_DEPTH_FULL - 0.34) * (t * t * (3 - 2 * t));
      } else {
        beamDepthArr[i] = BEAM_DEPTH_FULL;
      }
    }

    // 零坠落护栏判定（核心安全不变量）：
    //   - 严格限制 |ΔY| <= 0.34m，任何高差 >= 0.35m 的立体分岔/跨越 100% 保留完整护栏！
    //   - 平行双幅（|cosAngle| > 0.94）：仅在真正叠合时收口，窄缝隙保留自适应中央防撞护栏密闭高空缝隙；
    //   - 真齐平斜交汇流/环岛路口（|ΔY| <= 0.34m 且 |cosAngle| <= 0.94）：护栏一接触汇流车道即精准收口，绝不横穿路面！
    const wallOk = { '-1': new Uint8Array(segCount), '1': new Uint8Array(segCount) };
    const wallWidthScale = { '-1': new Float32Array(segCount).fill(1.0), '1': new Float32Array(segCount).fill(1.0) };
    const wallNearFlush = { '-1': new Uint8Array(segCount), '1': new Uint8Array(segCount) };

    for (let i = 0; i < segCount; i++) {
      const a = pts[i], b = pts[i + 1];
      const sl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const segTx = (b[0] - a[0]) / sl;
      const segTz = (b[1] - a[1]) / sl;
      const ya = v.yArr[i], yb = v.yArr[i + 1];
      const ym = (ya + yb) * 0.5;
      const clearMid = (v.clearArr[i] + v.clearArr[i + 1]) * 0.5;

      for (const side of [-1, 1]) {
        const sideKey = String(side);
        const inC = side === -1 ? deckL : deckR;
        const outC = side === -1 ? outL : outR;
        const inAx = inC[i][0], inAz = inC[i][1];
        const inBx = inC[i + 1][0], inBz = inC[i + 1][1];
        const inMx = (inAx + inBx) * 0.5, inMz = (inAz + inBz) * 0.5;
        const mx = (inMx + (outC[i][0] + outC[i + 1][0]) * 0.5) * 0.5;
        const mz = (inMz + (outC[i][1] + outC[i + 1][1]) * 0.5) * 0.5;

        // 1. 同层真齐平高架检验（严格限制 maxDy = FLUSH_GUARDRAIL_DY）
        const hitInM = v3dIndex.clearanceSameLevelInfo(inMx, ym, inMz, v.id, i, segTx, segTz, FLUSH_GUARDRAIL_DY);
        const hitInA = v3dIndex.clearanceSameLevelInfo(inAx, ya, inAz, v.id, i, segTx, segTz, FLUSH_GUARDRAIL_DY);
        const hitInB = v3dIndex.clearanceSameLevelInfo(inBx, yb, inBz, v.id, i + 1, segTx, segTz, FLUSH_GUARDRAIL_DY);
        const hitMid = v3dIndex.clearanceSameLevelInfo(mx, ym, mz, v.id, i, segTx, segTz, FLUSH_GUARDRAIL_DY);

        const isParallelTwin = hitMid.absDot > 0.94 && hitInM.absDot > 0.94;
        let mergedIntoFlushViaduct;
        if (isParallelTwin) {
          // 平行双幅：仅当真正无缝重叠时收口；若存在窄缝隙则保留自适应防撞护栏
          mergedIntoFlushViaduct =
            hitInM.clr <= 0.03 && Math.max(hitInA.clr, hitInB.clr) <= 0.14 && hitMid.clr <= -0.04;
        } else {
          // 真齐平斜交汇流/环岛（|ΔY| <= 0.34m）：只要护栏侵入汇流车道边缘即干净让行收口！
          mergedIntoFlushViaduct =
            hitMid.clr <= 0.24 || Math.min(hitInA.clr, hitInB.clr) <= 0.04 || hitInM.clr <= 0.15;
        }

        // 2. 同层真齐平阶段 3 跨江引道检验
        const s3ClrInM = s3Index.clearanceToDeck(inMx, ym, inMz, FLUSH_GUARDRAIL_DY);
        const s3ClrInA = s3Index.clearanceToDeck(inAx, ya, inAz, FLUSH_GUARDRAIL_DY);
        const s3ClrInB = s3Index.clearanceToDeck(inBx, yb, inBz, FLUSH_GUARDRAIL_DY);
        const s3ClrMid = s3Index.clearanceToDeck(mx, ym, mz, FLUSH_GUARDRAIL_DY);
        const mergedIntoFlushStage3 =
          s3ClrMid <= 0.36 || Math.min(s3ClrInA, s3ClrInB) <= 0.10 || s3ClrInM <= 0.14;

        // 3. 地面平接落地段让行地面交叉路面
        const mergedIntoGround =
          clearMid < 0.38 && groundFootprint.clearanceToOther(mx, mz, -1, -999, 1, 8) < 0.05;

        // 4. 防止下层 0.84m 护栏向上顶穿刚起坡分离的上层桥面沥青（仅裁剪下层顶穿段，绝不裁剪上层防坠护栏！）
        const piercesUpperDeck = v3dIndex.piercesUpperDeck(mx, ym, mz, v.id, i, parapetHArr[i] + 0.10);

        if (Math.min(hitInM.clr, s3ClrInM) <= 1.35) {
          wallNearFlush[sideKey][i] = 1;
        }

        if (!mergedIntoFlushViaduct && !mergedIntoFlushStage3 && !mergedIntoGround && !piercesUpperDeck) {
          wallOk[sideKey][i] = 1;
          const narrowGap = Math.min(hitInM.clr, s3ClrInM);
          if (narrowGap > 0.02 && narrowGap < baseParapetW * 2.0) {
            const fitW = Math.max(0.18, Math.min(baseParapetW, narrowGap * 0.48));
            wallWidthScale[sideKey][i] = fitW / baseParapetW;
          }
        }
      }
    }

    // 清除近地面 (<0.45m) 或真齐平汇流区内残留的 < 3.0m 碎护栏片；绝不删除悬空断崖边的有效防坠护栏！
    for (const sideKey of ['-1', '1']) {
      const arr = wallOk[sideKey];
      const nearF = wallNearFlush[sideKey];
      let start = -1, len = 0, maxClr = 0, allNearFlush = true;
      for (let i = 0; i <= segCount; i++) {
        if (i < segCount && arr[i]) {
          if (start < 0) start = i;
          len += v.cumLen[i + 1] - v.cumLen[i];
          maxClr = Math.max(maxClr, v.clearArr[i], v.clearArr[i + 1]);
          if (!nearF[i]) allNearFlush = false;
        } else {
          if (start >= 0 && ((len < 2.0 && maxClr < 0.45) || (len < 3.0 && allNearFlush))) {
            for (let k = start; k < i; k++) arr[k] = 0;
          }
          start = -1;
          len = 0;
          maxClr = 0;
          allNearFlush = true;
        }
      }
    }

    // 仅在底座边界封闭箱梁端面
    if (!v.isClosedLoop) {
      if (v.startNode.atPlinthBorder) {
        capBoxGirderEnd(
          boxGirderPos,
          outL[0], outR[0], bellyL[0], bellyR[0],
          v.yArr[0], wingDrop, beamDepthArr[0],
          -(pts[1][0] - pts[0][0]), -(pts[1][1] - pts[0][1])
        );
      }
      if (v.endNode.atPlinthBorder) {
        const last = nPts - 1;
        capBoxGirderEnd(
          boxGirderPos,
          outL[last], outR[last], bellyL[last], bellyR[last],
          v.yArr[last], wingDrop, beamDepthArr[last],
          pts[last][0] - pts[last - 1][0], pts[last][1] - pts[last - 1][1]
        );
      }
    }

    let pierAccum = 14;
    let jointAccum = 20;
    const prevWallEnd = { '-1': null, '1': null };

    for (let i = 0; i < segCount; i++) {
      const a = pts[i], b = pts[i + 1];
      const segLen = v.cumLen[i + 1] - v.cumLen[i];
      if (segLen < 0.12) continue;
      const rx0 = v.nxArr[i], rz0 = v.nzArr[i];
      const rx1 = v.nxArr[i + 1], rz1 = v.nzArr[i + 1];
      const ya = v.yArr[i], yb = v.yArr[i + 1];
      const ym = (ya + yb) * 0.5;
      const clearMid = (v.clearArr[i] + v.clearArr[i + 1]) * 0.5;
      const midX = (a[0] + b[0]) * 0.5;
      const midZ = (a[1] + b[1]) * 0.5;
      const segDx = (b[0] - a[0]) / segLen;
      const segDz = (b[1] - a[1]) / segLen;

      // 桥面沥青顶面 (+Y)
      pushUpQuad(
        deckPos,
        deckL[i][0], ya, deckL[i][1],
        deckR[i][0], ya, deckR[i][1],
        deckR[i + 1][0], yb, deckR[i + 1][1],
        deckL[i + 1][0], yb, deckL[i + 1][1]
      );

      // 梯形混凝土箱梁底面 (-Y)
      const botA = ya - beamDepthArr[i];
      const botB = yb - beamDepthArr[i + 1];
      pushDownQuad(
        boxGirderPos,
        bellyR[i][0], botA, bellyR[i][1],
        bellyL[i][0], botA, bellyL[i][1],
        bellyL[i + 1][0], botB, bellyL[i + 1][1],
        bellyR[i + 1][0], botB, bellyR[i + 1][1]
      );

      // 两侧斜腹板
      for (const side of [-1, 1]) {
        const sideKey = String(side);
        const hasWall = wallOk[sideKey][i] === 1;
        const inC = side === -1 ? deckL : deckR;
        const fullOutC = side === -1 ? outL : outR;
        const wScale = wallWidthScale[sideKey][i];
        const tAx = hasWall ? inC[i][0] + (fullOutC[i][0] - inC[i][0]) * wScale : inC[i][0];
        const tAz = hasWall ? inC[i][1] + (fullOutC[i][1] - inC[i][1]) * wScale : inC[i][1];
        const tBx = hasWall ? inC[i + 1][0] + (fullOutC[i + 1][0] - inC[i + 1][0]) * wScale : inC[i + 1][0];
        const tBz = hasWall ? inC[i + 1][1] + (fullOutC[i + 1][1] - inC[i + 1][1]) * wScale : inC[i + 1][1];
        const topYA = hasWall ? ya - wingDrop : ya;
        const topYB = hasWall ? yb - wingDrop : yb;
        const bC = side === -1 ? bellyL : bellyR;
        const outNx = side * (rx0 + rx1) * 0.5;
        const outNz = side * (rz0 + rz1) * 0.5;

        pushSideQuad(
          boxGirderPos,
          tAx, topYA, tAz,
          tBx, topYB, tBz,
          bC[i + 1][0], botB, bC[i + 1][1],
          bC[i][0], botA, bC[i][1],
          outNx, outNz
        );
      }

      // 桥面标线（同层真齐平汇流区自动断开；文昌桥东高架落坡、Zone C 柳南与 Zone D 柳北高架由专属模块精准接管！）
      const isHedongWenchangEastLanding =
        midX >= 1145 && midX <= 1365 && midZ >= -1012 && midZ <= -965;
      const markClear =
        !isHedongWenchangEastLanding &&
        !isLiunanEnhancedViaduct(midX, midZ) &&
        !isLiubeiEnhancedViaduct(midX, midZ) &&
        v3dIndex.clearanceSameLevel(midX, ym, midZ, v.id, i, FLUSH_GUARDRAIL_DY) >= 0.45 &&
        s3Index.clearanceToDeck(midX, ym, midZ, FLUSH_GUARDRAIL_DY) >= 0.45;
      if (markClear) {
        if (v.width >= 10.2) {
          for (const off of [-0.14, 0.14]) {
            pushStrip(markYellowPos, a, b, rx0, rz0, rx1, rz1, ya + 0.026, yb + 0.026, off, 0.11);
          }
        } else if (Math.floor(v.cumLen[i] / 9.5) % 2 === 0) {
          pushStrip(markWhitePos, a, b, rx0, rz0, rx1, rz1, ya + 0.026, yb + 0.026, 0, 0.12);
        }
      }

      // 桥面伸缩缝微线
      jointAccum += segLen;
      if (jointAccum >= 42 && clearMid > 1.8 && markClear) {
        jointAccum %= 42;
        outlineSegs.push(
          midX - rx0 * (halfW - 0.15), ym + 0.03, midZ - rz0 * (halfW - 0.15),
          midX + rx0 * (halfW - 0.15), ym + 0.03, midZ + rz0 * (halfW - 0.15)
        );
      }

      // 双侧 100% 封闭 6 面实心混凝土防撞护栏墙
      for (const side of [-1, 1]) {
        const sideKey = String(side);
        if (!wallOk[sideKey][i]) {
          if (prevWallEnd[sideKey]) {
            capParapetEnd(parapetPos, prevWallEnd[sideKey], segDx, segDz);
            openParapetEnds.push({ ...prevWallEnd[sideKey], roadId: v.id, segIdx: i, dirX: segDx, dirZ: segDz });
            prevWallEnd[sideKey] = null;
          }
          continue;
        }

        const inC = side === -1 ? deckL : deckR;
        const fullOutC = side === -1 ? outL : outR;
        const wScale = wallWidthScale[sideKey][i];
        const aInX = inC[i][0], aInZ = inC[i][1];
        const aOutX = aInX + (fullOutC[i][0] - aInX) * wScale;
        const aOutZ = aInZ + (fullOutC[i][1] - aInZ) * wScale;
        const bInX = inC[i + 1][0], bInZ = inC[i + 1][1];
        const bOutX = bInX + (fullOutC[i + 1][0] - bInX) * wScale;
        const bOutZ = bInZ + (fullOutC[i + 1][1] - bInZ) * wScale;
        const pHA = parapetHArr[i];
        const pHB = parapetHArr[i + 1];
        const outNx = side * (rx0 + rx1) * 0.5;
        const outNz = side * (rz0 + rz1) * 0.5;

        const skipLoopStartCap = v.isClosedLoop && i === 0 && wallOk[sideKey][segCount - 1] === 1;
        if (!prevWallEnd[sideKey] && !skipLoopStartCap) {
          const startEnd = {
            inX: aInX, inZ: aInZ, outX: aOutX, outZ: aOutZ,
            yBot: ya - wingDrop, yTop: ya + pHA,
          };
          capParapetEnd(parapetPos, startEnd, -segDx, -segDz);
          openParapetEnds.push({ ...startEnd, roadId: v.id, segIdx: i, dirX: -segDx, dirZ: -segDz });
        }

        pushUpQuad(
          parapetPos,
          aInX, ya + pHA, aInZ,
          aOutX, ya + pHA, aOutZ,
          bOutX, yb + pHB, bOutZ,
          bInX, yb + pHB, bInZ
        );
        pushDownQuad(
          parapetPos,
          aOutX, ya - wingDrop, aOutZ,
          aInX, ya - wingDrop, aInZ,
          bInX, yb - wingDrop, bInZ,
          bOutX, yb - wingDrop, bOutZ
        );
        pushSideQuad(
          parapetPos,
          aOutX, ya + pHA, aOutZ,
          bOutX, yb + pHB, bOutZ,
          bOutX, yb - wingDrop, bOutZ,
          aOutX, ya - wingDrop, aOutZ,
          outNx, outNz
        );
        pushSideQuad(
          parapetPos,
          aInX, ya - wingDrop, aInZ,
          bInX, yb - wingDrop, bInZ,
          bInX, yb + pHB, bInZ,
          aInX, ya + pHA, aInZ,
          -outNx, -outNz
        );

        outlineSegs.push(
          aOutX, ya + pHA + 0.02, aOutZ,
          bOutX, yb + pHB + 0.02, bOutZ
        );

        prevWallEnd[sideKey] = {
          inX: bInX, inZ: bInZ, outX: bOutX, outZ: bOutZ,
          yBot: yb - wingDrop, yTop: yb + pHB,
        };
      }

      // 避让底层道路、步道、下层高架与跨江引道的建筑桥墩 + 盖梁
      pierAccum += segLen;
      if (pierAccum >= 28 && clearMid > 2.4) {
        const safeGround = !groundFootprint.isInsideOther(midX, midZ, -1, -999, 2.4, 1);
        const safeFootway = footwayIndex.findCrossingGroundY(midX, midZ, 1.8) < -1e8;
        const safeLowerDeck = !v3dIndex.hasLowerDeckUnder(midX, ym, midZ, v.id, 1.8);
        const safeStage3 = s3Index.clearanceToDeck(midX, ym, midZ, 8.0) > 2.0;
        if (safeGround && safeFootway && safeLowerDeck && safeStage3) {
          pierAccum %= 28;
          const midGround = (v.hGroundArr[i] + v.hGroundArr[i + 1]) * 0.5;
          const beamD = (beamDepthArr[i] + beamDepthArr[i + 1]) * 0.5;
          const capY = ym - beamD - 0.35;
          const pierTopY = capY - 0.32;
          const pierH = Math.max(0.8, pierTopY - (midGround - 0.8));
          const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);

          dummy.position.set(midX, capY, midZ);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(bellyHalfW * 2.15, 0.72, 1.45);
          dummy.updateMatrix();
          capMatrices.push(dummy.matrix.clone());

          dummy.position.set(midX, midGround - 0.8 + pierH * 0.5, midZ);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, pierH, 1);
          dummy.updateMatrix();
          pierMatrices.push(dummy.matrix.clone());
        }
      }
    }

    // 收集 Zone C 与 Zone D 高架精确顶点与护栏拓扑，供专属模块零沉陷增强
    let touchesLiunanViaduct = false;
    let touchesLiubeiViaduct = false;
    for (let i = 0; i < nPts; i += 2) {
      if (!touchesLiunanViaduct && isLiunanEnhancedViaduct(pts[i][0], pts[i][1])) {
        touchesLiunanViaduct = true;
      }
      if (!touchesLiubeiViaduct && isLiubeiEnhancedViaduct(pts[i][0], pts[i][1])) {
        touchesLiubeiViaduct = true;
      }
      if (touchesLiunanViaduct && touchesLiubeiViaduct) break;
    }
    if (touchesLiunanViaduct) {
      liunanViaductRecords.push({
        v,
        deckL,
        deckR,
        outL,
        outR,
        wallOk,
        parapetHArr,
        wallWidthScale,
      });
    }
    if (touchesLiubeiViaduct) {
      liubeiViaductRecords.push({
        v,
        deckL,
        deckR,
        outL,
        outR,
        wallOk,
        parapetHArr,
        wallWidthScale,
      });
    }

    // 封闭高架末端的左右护栏端面
    const lastDx = pts[nPts - 1][0] - pts[nPts - 2][0];
    const lastDz = pts[nPts - 1][1] - pts[nPts - 2][1];
    const lastL = Math.hypot(lastDx, lastDz) || 1;
    for (const sideKey of ['-1', '1']) {
      const skipLoopEndCap = v.isClosedLoop && wallOk[sideKey][0] === 1 && wallOk[sideKey][segCount - 1] === 1;
      if (prevWallEnd[sideKey] && !skipLoopEndCap) {
        capParapetEnd(parapetPos, prevWallEnd[sideKey], lastDx / lastL, lastDz / lastL);
        openParapetEnds.push({
          ...prevWallEnd[sideKey],
          roadId: v.id,
          segIdx: segCount - 1,
          dirX: lastDx / lastL,
          dirZ: lastDz / lastL,
        });
      }
    }
  }

  // 1.9 自动桥接同高程外缘拐角与锐角导流岛尖端护栏（严格 |ΔY| <= 0.35m）
  stitchNearbyParapetEnds(openParapetEnds, v3dIndex, s3Index, parapetPos, outlineSegs);

  function addM(pos, matKey, name, cast = true, flags = null) {
    if (pos.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, materialLib.get(matKey));
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (flags) {
      if (typeof flags.walkable === 'boolean') mesh.userData.walkable = flags.walkable;
      if (typeof flags.obstacle === 'boolean') mesh.userData.obstacle = flags.obstacle;
      if (typeof flags.isThinBarrier === 'boolean') mesh.userData.isThinBarrier = flags.isThinBarrier;
    }
    subGroup.add(mesh);
  }

  yield;
  // Zone C 与 Zone D 高架多车道标线、逐顶点贴坡箭头与导流岛直接合批写入 ViaductMarkingsWhite/Yellow（0 新增 Draw Call）
  emitLiunanViaductMarkings({ viaductRecords: liunanViaductRecords, markWhitePos });
  emitLiubeiViaductMarkings({ viaductRecords: liubeiViaductRecords, markWhitePos, markYellowPos });

  addM(deckPos, 'roadAsphalt', 'ViaductDecks', true, { walkable: true, obstacle: false });
  addM(boxGirderPos, 'roadCurb', 'ViaductTrapezoidBoxGirders', true, { walkable: false, obstacle: false }); // collision-allow-passthrough: overhead viaduct underside box girder >= 5m clearance
  addM(parapetPos, 'embankmentCoping', 'ViaductParapetWalls', true, { walkable: false, obstacle: true, isThinBarrier: true });
  addM(markWhitePos, 'roadMarkingWhite', 'ViaductMarkingsWhite', false, { walkable: false, obstacle: false });
  addM(markYellowPos, 'roadMarkingYellow', 'ViaductMarkingsYellow', false, { walkable: false, obstacle: false });

  // Zone C 与 Zone D 高架声屏障、白蓝反光带、单臂高架路灯与跨高架真实目的地蓝色龙门牌
  buildLiunanViaductFixtures({ viaductRecords: liunanViaductRecords, subGroup });
  buildLiubeiViaductFixtures({ viaductRecords: liubeiViaductRecords, subGroup });

  if (outlineSegs.length > 0) {
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(outlineSegs, 3));
    const lines = new THREE.LineSegments(lineGeo, materialLib.get('outlineLine'));
    lines.name = 'ViaductCreaseOutlines';
    subGroup.add(lines);
  }

  if (capMatrices.length > 0) {
    const capGeo = new THREE.BoxGeometry(1, 1, 1);
    const capInst = new THREE.InstancedMesh(capGeo, materialLib.get('embankmentCoping'), capMatrices.length);
    capInst.name = 'ViaductPierCaps';
    capInst.castShadow = true;
    capInst.receiveShadow = true;
    capInst.userData.obstacle = true;
    capInst.userData.walkable = false;
    for (let i = 0; i < capMatrices.length; i++) capInst.setMatrixAt(i, capMatrices[i]);
    capInst.instanceMatrix.needsUpdate = true;
    subGroup.add(capInst);
  }

  if (pierMatrices.length > 0) {
    const pierGeo = new THREE.CylinderGeometry(0.68, 0.78, 1, 12);
    const pierInst = new THREE.InstancedMesh(pierGeo, materialLib.get('roadCurb'), pierMatrices.length);
    pierInst.name = 'ViaductConcretePiers';
    pierInst.castShadow = true;
    pierInst.receiveShadow = true;
    pierInst.userData.obstacle = true;
    pierInst.userData.walkable = false;
    for (let i = 0; i < pierMatrices.length; i++) pierInst.setMatrixAt(i, pierMatrices[i]);
    pierInst.instanceMatrix.needsUpdate = true;
    subGroup.add(pierInst);
  }

  return subGroup;
}

/* ============================================================================
 * 净空包络计算与高架跨高架检测
 * ============================================================================ */

/**
 * 扫描高架沿线所有非延续性底层地面车行道与滨江步道，写入最低安全桥面高程约束 v.reqGroundY[i]
 * （确保每一处桥下穿行空间梁底净空 >= 5.0m！）
 */
function computeGroundCrossingConstraints(v, groundFootprint, footwayIndex, mapCtx) {
  const nPts = v.pts.length;
  const halfW = v.width * 0.5;
  const startIsGround = !v.isClosedLoop && v.startNode.touchesGroundEnd;
  const endIsGround = !v.isClosedLoop && v.endNode.touchesGroundEnd;
  const startPt = v.pts[0];
  const endPt = v.pts[nPts - 1];
  const { readSegment, grid, cellSize } = groundFootprint;
  const segments = readSegment ? null : groundFootprint.segments;
  const scratch = {};
  const getSegment = readSegment ? (i) => readSegment(i, scratch) : (i) => segments[i];

  // 收集本高架落地端所衔接的地面延续道路 roadId（不对其强行抬高 5m）
  const continuationRoadIds = new Set();
  function collectContinuationIds(endPoint) {
    if (!grid || !(readSegment || segments)) return;
    const gx = Math.floor(endPoint[0] / cellSize);
    const gz = Math.floor(endPoint[1] / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = grid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const seg = getSegment(list[k]);
          const d = distPointToSegment(endPoint[0], endPoint[1], seg.ax, seg.az, seg.bx, seg.bz);
          if (d <= seg.halfW + 4.5) continuationRoadIds.add(seg.roadId);
        }
      }
    }
  }
  if (startIsGround) collectContinuationIds(startPt);
  if (endIsGround) collectContinuationIds(endPt);

  const rawReq = new Float64Array(nPts).fill(-1e9);
  for (let i = 0; i < nPts; i++) {
    const s = v.cumLen[i];
    const dStart = s;
    const dEnd = v.totalLen - s;
    // 落地端点 36m 以内不触发 6.2m 跨越硬约束，杜绝 45° 跳台陡降！
    if (startIsGround && dStart < 36.0) continue;
    if (endIsGround && dEnd < 36.0) continue;

    const px = v.pts[i][0];
    const pz = v.pts[i][1];
    const vtx = -v.nzArr[i];
    const vtz = v.nxArr[i];
    let maxLowerDeckY = -Infinity;

    // 1. 检测所有地面机动车道（排除落地端 75m 内的平行辅道/延续道路！）
    if (grid && (readSegment || segments)) {
      const searchR = halfW + 14;
      const gx0 = Math.floor((px - searchR) / cellSize);
      const gx1 = Math.floor((px + searchR) / cellSize);
      const gz0 = Math.floor((pz - searchR) / cellSize);
      const gz1 = Math.floor((pz + searchR) / cellSize);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const list = grid.get(`${gx},${gz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const seg = getSegment(list[k]);
            const sdx = seg.bx - seg.ax, sdz = seg.bz - seg.az;
            const sl = Math.hypot(sdx, sdz) || 1;
            const absDot = Math.abs((vtx * sdx + vtz * sdz) / sl);

            // 落地端 75m 内的平行辅道/主路（|cosAngle| > 0.80）为同向接坡辅路，不强制抬高造成跳台！
            if (absDot > 0.80 && ((startIsGround && dStart < 75.0) || (endIsGround && dEnd < 75.0))) {
              continue;
            }
            if (continuationRoadIds.has(seg.roadId)) {
              if ((startIsGround && dStart < 55.0) || (endIsGround && dEnd < 55.0)) continue;
            }
            const d = distPointToSegment(px, pz, seg.ax, seg.az, seg.bx, seg.bz);
            const effMargin = absDot > 0.80 ? -0.6 : 1.0;
            if (d <= halfW + seg.halfW + effMargin) {
              const gY = sampleTerrainMeshHeight(px, pz, mapCtx) + 0.22;
              if (gY > maxLowerDeckY) maxLowerDeckY = gY;
            }
          }
        }
      }
    }

    // 2. 检测滨江步道等地面步行道（同样保证 >= 5.0m 净空，距落地端 >= 36m）
    const fwY = footwayIndex.findCrossingGroundY(px, pz, halfW + 0.8);
    if (fwY > maxLowerDeckY) maxLowerDeckY = fwY;

    if (maxLowerDeckY > -1e8) {
      rawReq[i] = maxLowerDeckY + BEAM_DEPTH_FULL + MIN_GROUND_HEADROOM;
    }
  }

  // 向前后各扩展 4.0m 水平余量
  for (let i = 0; i < nPts; i++) {
    if (rawReq[i] < -1e8) continue;
    const si = v.cumLen[i];
    for (let j = i; j >= 0 && si - v.cumLen[j] <= 4.0; j--) {
      if (startIsGround && v.cumLen[j] < 32.0) break;
      if (rawReq[i] > v.reqGroundY[j]) v.reqGroundY[j] = rawReq[i];
    }
    for (let j = i; j < nPts && v.cumLen[j] - si <= 4.0; j++) {
      if (endIsGround && v.totalLen - v.cumLen[j] < 32.0) break;
      if (rawReq[i] > v.reqGroundY[j]) v.reqGroundY[j] = rawReq[i];
    }
  }
}

/**
 * 检测全城所有真正的高架-跨-高架中段立体交叉点（必须存在真实 2D 中心线线段相交，
 * 排除平行双幅匝道邻近误判及共享节点/T-merge 附近 28m 内的正常汇流区！）
 */
function detectMidSpanViaductCrossings(viaducts) {
  function segHit2D(x1, z1, x2, z2, x3, z3, x4, z4) {
    const denom = (x1 - x2) * (z3 - z4) - (z1 - z2) * (x3 - x4);
    if (Math.abs(denom) < 1e-6) return null;
    const t = ((x1 - x3) * (z3 - z4) - (z1 - z3) * (x3 - x4)) / denom;
    const u = -((x1 - x2) * (z1 - z3) - (z1 - z2) * (x1 - x3)) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { t, u };
    return null;
  }

  const crossings = [];
  for (let a = 0; a < viaducts.length; a++) {
    const vA = viaducts[a];
    for (let b = a + 1; b < viaducts.length; b++) {
      const vB = viaducts[b];

      const sharedNode =
        (!vA.isClosedLoop && !vB.isClosedLoop && (
          vA.startNode === vB.startNode || vA.startNode === vB.endNode ||
          vA.endNode === vB.startNode || vA.endNode === vB.endNode
        ));
      const aMergesB = !vA.isClosedLoop && (
        vA.startNode.tMergeHost?.host === vB || vA.endNode.tMergeHost?.host === vB
      );
      const bMergesA = !vB.isClosedLoop && (
        vB.startNode.tMergeHost?.host === vA || vB.endNode.tMergeHost?.host === vA
      );

      // 快速包围盒过滤
      let minAx = Infinity, maxAx = -Infinity, minAz = Infinity, maxAz = -Infinity;
      for (const p of vA.pts) {
        if (p[0] < minAx) minAx = p[0];
        if (p[0] > maxAx) maxAx = p[0];
        if (p[1] < minAz) minAz = p[1];
        if (p[1] > maxAz) maxAz = p[1];
      }
      let minBx = Infinity, maxBx = -Infinity, minBz = Infinity, maxBz = -Infinity;
      for (const p of vB.pts) {
        if (p[0] < minBx) minBx = p[0];
        if (p[0] > maxBx) maxBx = p[0];
        if (p[1] < minBz) minBz = p[1];
        if (p[1] > maxBz) maxBz = p[1];
      }
      if (maxAx < minBx || maxBx < minAx || maxAz < minBz || maxBz < minAz) continue;

      for (let i = 0; i + 1 < vA.pts.length; i++) {
        if (sharedNode || aMergesB || bMergesA) {
          if (!vA.isClosedLoop) {
            if (vA.cumLen[i] < 28 && (vA.startNode === vB.startNode || vA.startNode === vB.endNode || vA.startNode.tMergeHost?.host === vB)) continue;
            if (vA.totalLen - vA.cumLen[i] < 28 && (vA.endNode === vB.startNode || vA.endNode === vB.endNode || vA.endNode.tMergeHost?.host === vB)) continue;
          }
        }
        const a0 = vA.pts[i], a1 = vA.pts[i + 1];
        const sMinX = Math.min(a0[0], a1[0]), sMaxX = Math.max(a0[0], a1[0]);
        const sMinZ = Math.min(a0[1], a1[1]), sMaxZ = Math.max(a0[1], a1[1]);
        if (sMaxX < minBx || sMinX > maxBx || sMaxZ < minBz || sMinZ > maxBz) continue;

        for (let j = 0; j + 1 < vB.pts.length; j++) {
          const b0 = vB.pts[j], b1 = vB.pts[j + 1];
          if (Math.max(b0[0], b1[0]) < sMinX || Math.min(b0[0], b1[0]) > sMaxX) continue;
          if (Math.max(b0[1], b1[1]) < sMinZ || Math.min(b0[1], b1[1]) > sMaxZ) continue;
          const hit = segHit2D(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]);
          if (!hit) continue;

          if (sharedNode || aMergesB || bMergesA) {
            if (!vB.isClosedLoop) {
              if (vB.cumLen[j] < 28 && (vB.startNode === vA.startNode || vB.startNode === vA.endNode || vB.startNode.tMergeHost?.host === vA)) continue;
              if (vB.totalLen - vB.cumLen[j] < 28 && (vB.endNode === vA.startNode || vB.endNode === vA.endNode || vB.endNode.tMergeHost?.host === vA)) continue;
            }
          }

          let upper = vA, lower = vB, uIdx = i, lIdx = j;
          const bWins =
            vB.layer > vA.layer ||
            (vB.layer === vA.layer && vA.isClosedLoop && !vB.isClosedLoop) ||
            (vB.layer === vA.layer && vA.isClosedLoop === vB.isClosedLoop && vB.totalLen > vA.totalLen);
          if (bWins) {
            upper = vB; lower = vA; uIdx = j; lIdx = i;
          }
          crossings.push({ upper, lower, upperIdx: uIdx, lowerIdx: lIdx });
        }
      }
    }
  }
  return crossings;
}

/**
 * 严格保端点 + 平滑 C1 最低净空包络整形：
 * - 在所有受约束位置 k 保证 envY[k] >= req[k]（净空 100% 达标）；
 * - 向起止端点按三次 S 曲线平滑柔和过渡，端点高程 0.000m 无漂移！
 */
function applySmoothMinimumEnvelope(v, baseY, yStartWorld, yEndWorld) {
  const nPts = v.pts.length;
  const envY = new Float64Array(baseY);
  const reqY = new Float64Array(nPts);
  const startIsGround = !v.isClosedLoop && v.startNode.touchesGroundEnd;
  const endIsGround = !v.isClosedLoop && v.endNode.touchesGroundEnd;
  const oneGroundEnd = startIsGround !== endIsGround;
  const maxAllowedEndY = Math.max(yStartWorld, yEndWorld);
  const MAX_LANDING_GRADE = 0.115; // 最大落地纵坡 <= 11.5%，彻底消灭 45° 跳台！
  let hasConstraint = false;

  for (let i = 0; i < nPts; i++) {
    let r = Math.max(v.reqGroundY[i], v.reqViaductY[i], v.reqWaterY[i]);
    // 严格限制靠近落地端的最大允许坡度，且单端落地匝道不得高于高架衔接端（零鼓包！）
    if (r > -1e8) {
      if (startIsGround) {
        const cap = yStartWorld + Math.max(0, v.cumLen[i] - 3.0) * MAX_LANDING_GRADE;
        if (r > cap) r = cap;
      }
      if (endIsGround) {
        const cap = yEndWorld + Math.max(0, v.totalLen - v.cumLen[i] - 3.0) * MAX_LANDING_GRADE;
        if (r > cap) r = cap;
      }
      if (oneGroundEnd && v.reqViaductY[i] < -1e8 && r > maxAllowedEndY + 0.15) {
        r = maxAllowedEndY;
      }
    }
    reqY[i] = r;
    if (r > baseY[i] + 0.01) hasConstraint = true;
  }
  if (!hasConstraint) return envY;

  const maxTransition = 82.0;
  for (let k = 0; k < nPts; k++) {
    const r = reqY[k];
    if (r <= baseY[k] + 0.01) continue;
    if (r > envY[k]) envY[k] = r;

    const sk = v.cumLen[k];
    const spanLeft = Math.min(maxTransition, sk);
    if (spanLeft > 0.5) {
      const s0 = sk - spanLeft;
      const yAnchorLeft = s0 <= 0.1 ? yStartWorld : baseY[findIdxAtS(v.cumLen, s0)];
      for (let j = k - 1; j >= 0; j--) {
        const sj = v.cumLen[j];
        if (sj <= s0) break;
        const t = (sj - s0) / spanLeft;
        const sm = t * t * (3 - 2 * t);
        const yCand = yAnchorLeft + (r - yAnchorLeft) * sm;
        if (yCand > envY[j]) envY[j] = yCand;
      }
    }

    const remRight = v.totalLen - sk;
    const spanRight = Math.min(maxTransition, remRight);
    if (spanRight > 0.5) {
      const s1 = sk + spanRight;
      const yAnchorRight = s1 >= v.totalLen - 0.1 ? yEndWorld : baseY[findIdxAtS(v.cumLen, s1)];
      for (let j = k + 1; j < nPts; j++) {
        const sj = v.cumLen[j];
        if (sj >= s1) break;
        const t = (s1 - sj) / spanRight;
        const sm = t * t * (3 - 2 * t);
        const yCand = yAnchorRight + (r - yAnchorRight) * sm;
        if (yCand > envY[j]) envY[j] = yCand;
      }
    }
  }

  // 单端落地匝道强制向落地端单调下降，绝不在落地前先拱起再急坠！
  if (oneGroundEnd) {
    if (startIsGround && yEndWorld > yStartWorld) {
      for (let i = nPts - 2; i >= 0; i--) {
        if (envY[i] > envY[i + 1]) envY[i] = envY[i + 1];
      }
    } else if (endIsGround && yStartWorld > yEndWorld) {
      for (let i = 1; i < nPts; i++) {
        if (envY[i] > envY[i - 1]) envY[i] = envY[i - 1];
      }
    }
  }

  const tmp = new Float64Array(nPts);
  for (let iter = 0; iter < 4; iter++) {
    tmp[0] = envY[0];
    tmp[nPts - 1] = envY[nPts - 1];
    for (let i = 1; i + 1 < nPts; i++) {
      const avg = envY[i - 1] * 0.25 + envY[i] * 0.5 + envY[i + 1] * 0.25;
      tmp[i] = Math.max(avg, reqY[i], baseY[i]);
    }
    envY.set(tmp);
  }
  return envY;
}

function findIdxAtS(cumLen, targetS) {
  let lo = 0, hi = cumLen.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid] < targetS) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function getEndInwardDir(ref) {
  const [ox, oz] = getEndOutwardDir(ref);
  return [-ox, -oz];
}

function measureLateralClearDist(refUpper, refLower) {
  const vU = refUpper.v;
  const vL = refLower.v;
  const minW = (vU.width + vL.width) * 0.5 + 0.85;
  const nU = vU.pts.length;
  const maxCheck = Math.min(80, vU.totalLen * 0.3);

  for (let step = 1; step < nU; step++) {
    const idx = refUpper.isStart ? step : nU - 1 - step;
    const s = refUpper.isStart ? vU.cumLen[idx] : vU.totalLen - vU.cumLen[idx];
    if (s > maxCheck) return maxCheck;
    const px = vU.pts[idx][0], pz = vU.pts[idx][1];
    let minD = Infinity;
    for (let j = 0; j + 1 < vL.pts.length; j++) {
      const d = distPointToSegment(px, pz, vL.pts[j][0], vL.pts[j][1], vL.pts[j + 1][0], vL.pts[j + 1][1]);
      if (d < minD) minD = d;
    }
    if (minD >= minW) return s;
  }
  return 0;
}

/* ============================================================================
 * 几何裁切、拓扑匹配与紧弯防折叠辅助工具
 * ============================================================================ */

function clipViaductToDryPlinth(path, mapCtx) {
  if (!path || path.length < 2) return [];
  const minX = PLINTH_BOUNDS.minX + 2.5;
  const maxX = PLINTH_BOUNDS.maxX - 2.5;
  const minZ = PLINTH_BOUNDS.minZ + 2.5;
  const maxZ = PLINTH_BOUNDS.maxZ - 2.5;

  function clipSegToRect(ax, az, bx, bz) {
    const dx = bx - ax;
    const dz = bz - az;
    let t0 = 0;
    let t1 = 1;
    const checks = [
      [-dx, ax - minX],
      [dx, maxX - ax],
      [-dz, az - minZ],
      [dz, maxZ - az],
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return null;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return null;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return null;
          if (r < t1) t1 = r;
        }
      }
    }
    return [
      [ax + dx * t0, az + dz * t0],
      [ax + dx * t1, az + dz * t1],
    ];
  }

  function findDryShoreCrossing(dryPt, wetPt) {
    let ax = dryPt[0], az = dryPt[1];
    let bx = wetPt[0], bz = wetPt[1];
    for (let k = 0; k < 14; k++) {
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (mapCtx.isInRiver(mx, mz)) {
        bx = mx;
        bz = mz;
      } else {
        ax = mx;
        az = mz;
      }
    }
    return [ax, az];
  }

  const rectRuns = [];
  let cur = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const clipped = clipSegToRect(path[i][0], path[i][1], path[i + 1][0], path[i + 1][1]);
    if (!clipped) {
      if (cur.length >= 2) rectRuns.push(cur);
      cur = [];
      continue;
    }
    const [pA, pB] = clipped;
    if (cur.length === 0) {
      cur.push(pA, pB);
    } else {
      const last = cur[cur.length - 1];
      if (Math.hypot(last[0] - pA[0], last[1] - pA[1]) < 0.08) {
        if (Math.hypot(last[0] - pB[0], last[1] - pB[1]) > 0.05) cur.push(pB);
      } else {
        if (cur.length >= 2) rectRuns.push(cur);
        cur = [pA, pB];
      }
    }
  }
  if (cur.length >= 2) rectRuns.push(cur);

  const dryRuns = [];
  for (const rRun of rectRuns) {
    const fine = simpleResample(rRun, 6.0);
    let dCur = [];
    for (let i = 0; i < fine.length; i++) {
      const p = fine[i];
      const wet = mapCtx.isInRiver(p[0], p[1]);
      if (!wet) {
        if (dCur.length === 0 && i > 0 && mapCtx.isInRiver(fine[i - 1][0], fine[i - 1][1])) {
          dCur.push(findDryShoreCrossing(p, fine[i - 1]));
        }
        const prev = dCur[dCur.length - 1];
        if (!prev || Math.hypot(prev[0] - p[0], prev[1] - p[1]) > 0.05) {
          dCur.push(p);
        }
      } else {
        if (dCur.length > 0) {
          const cross = findDryShoreCrossing(dCur[dCur.length - 1], p);
          if (Math.hypot(dCur[dCur.length - 1][0] - cross[0], dCur[dCur.length - 1][1] - cross[1]) > 0.05) {
            dCur.push(cross);
          }
          if (dCur.length >= 2) dryRuns.push(dCur);
          dCur = [];
        }
      }
    }
    if (dCur.length >= 2) dryRuns.push(dCur);
  }
  return dryRuns;
}

function getEndOutwardDir(ref) {
  const pts = ref.v.pts;
  let dx, dz;
  if (ref.isStart) {
    dx = pts[0][0] - pts[1][0];
    dz = pts[0][1] - pts[1][1];
  } else {
    const last = pts.length - 1;
    dx = pts[last][0] - pts[last - 1][0];
    dz = pts[last][1] - pts[last - 1][1];
  }
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

function isAlignedToward(ref, tx, tz) {
  const pts = ref.v.pts;
  const p = ref.isStart ? pts[0] : pts[pts.length - 1];
  const vx = tx - p[0];
  const vz = tz - p[1];
  const d = Math.hypot(vx, vz);
  if (d < 0.2) return true;
  const [dx, dz] = getEndOutwardDir(ref);
  return (dx * vx + dz * vz) / d > 0.65;
}

function extendViaductEndTo(ref, tx, tz) {
  const v = ref.v;
  const pts = v.pts;
  const p = ref.isStart ? pts[0] : pts[pts.length - 1];
  const d = Math.hypot(tx - p[0], tz - p[1]);
  if (d < 0.2) return;
  const steps = Math.max(1, Math.ceil(d / 2.0));
  const extra = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    extra.push([p[0] + (tx - p[0]) * t, p[1] + (tz - p[1]) * t]);
  }
  if (ref.isStart) {
    extra.reverse();
    v.pts = [...extra, ...pts];
  } else {
    v.pts = [...pts, ...extra];
  }
  rebuildCumLen(v);
}

function snapViaductEndSmoothly(ref, tx, tz) {
  const v = ref.v;
  const pts = v.pts;
  const n = pts.length;
  const p = ref.isStart ? pts[0] : pts[n - 1];
  const ox = tx - p[0];
  const oz = tz - p[1];
  const blendDist = Math.min(18.0, v.totalLen * 0.35);
  for (let i = 0; i < n; i++) {
    const dFromEnd = ref.isStart ? v.cumLen[i] : v.totalLen - v.cumLen[i];
    if (dFromEnd >= blendDist) continue;
    const w = 1 - dFromEnd / Math.max(1, blendDist);
    const sm = w * w * (3 - 2 * w);
    pts[i] = [pts[i][0] + ox * sm, pts[i][1] + oz * sm];
  }
  rebuildCumLen(v);
}

function rebuildCumLen(v) {
  const cumLen = [0];
  for (let i = 1; i < v.pts.length; i++) {
    cumLen.push(cumLen[i - 1] + Math.hypot(v.pts[i][0] - v.pts[i - 1][0], v.pts[i][1] - v.pts[i - 1][1]));
  }
  v.cumLen = cumLen;
  v.totalLen = cumLen[cumLen.length - 1];
}

function findBestTMergeHost(x, z, selfV, viaducts, hitsGroundEnd) {
  let best = null;
  let bestDist = Infinity;

  for (const host of viaducts) {
    if (host.id === selfV.id) continue;
    const pts = host.pts;
    let localBestD = Infinity;
    let localIdx = 0;
    let localT = 0;
    let localPx = 0;
    let localPz = 0;

    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0], az = pts[i][1];
      const bx = pts[i + 1][0], bz = pts[i + 1][1];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 1e-8 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + t * dx;
      const pz = az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < localBestD) {
        localBestD = d;
        localIdx = i;
        localT = t;
        localPx = px;
        localPz = pz;
      }
    }

    const maxAllowed = Math.min(7.5, host.width * 0.5 + 1.5);
    if (localBestD > maxAllowed) continue;

    if (localBestD <= 2.2) {
      if (localBestD < bestDist) {
        bestDist = localBestD;
        best = { host, segIdx: localIdx, t: localT, px: localPx, pz: localPz, dist: localBestD };
      }
      continue;
    }

    if (hitsGroundEnd) continue;
    const sHost = host.cumLen[localIdx] + localT * (host.cumLen[localIdx + 1] - host.cumLen[localIdx]);
    const isInterior = host.isClosedLoop || (sHost > 5.0 && host.totalLen - sHost > 5.0);
    if (!isInterior) continue;

    if (localBestD < bestDist) {
      bestDist = localBestD;
      best = { host, segIdx: localIdx, t: localT, px: localPx, pz: localPz, dist: localBestD };
    }
  }

  return best;
}

function computeSmoothNormals(v) {
  const pts = v.pts;
  const nPts = pts.length;
  for (let i = 0; i < nPts; i++) {
    let tx = 0, tz = 0;
    if (i > 0) {
      const dx = pts[i][0] - pts[i - 1][0], dz = pts[i][1] - pts[i - 1][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l; tz += dz / l;
    } else if (v.isClosedLoop && nPts >= 3) {
      const dx = pts[nPts - 1][0] - pts[nPts - 2][0], dz = pts[nPts - 1][1] - pts[nPts - 2][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l; tz += dz / l;
    }
    if (i + 1 < nPts) {
      const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l; tz += dz / l;
    } else if (v.isClosedLoop && nPts >= 3) {
      const dx = pts[1][0] - pts[0][0], dz = pts[1][1] - pts[0][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l; tz += dz / l;
    }
    const tl = Math.hypot(tx, tz) || 1;
    v.nxArr[i] = -tz / tl;
    v.nzArr[i] = tx / tl;
  }
}

function buildSafeOffsetCurve(pts, nxArr, nzArr, offset, isClosedLoop) {
  const n = pts.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = [pts[i][0] + nxArr[i] * offset, pts[i][1] + nzArr[i] * offset];
  }
  if (isClosedLoop && n >= 2) {
    const mx = (out[0][0] + out[n - 1][0]) * 0.5;
    const mz = (out[0][1] + out[n - 1][1]) * 0.5;
    out[0] = [mx, mz];
    out[n - 1] = [mx, mz];
  }

  for (let iter = 0; iter < 3; iter++) {
    let anyFold = false;
    for (let i = 0; i + 1 < n; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dz = pts[i + 1][1] - pts[i][1];
      const sl2 = dx * dx + dz * dz;
      if (sl2 < 1e-4) continue;
      const odx = out[i + 1][0] - out[i][0];
      const odz = out[i + 1][1] - out[i][1];
      const proj = (odx * dx + odz * dz) / sl2;
      if (proj < 0.08) {
        anyFold = true;
        const midX = (out[i][0] + out[i + 1][0]) * 0.5;
        const midZ = (out[i][1] + out[i + 1][1]) * 0.5;
        const sl = Math.sqrt(sl2);
        const ux = dx / sl;
        const uz = dz / sl;
        const halfMin = sl * 0.08;
        if (i > 0 || isClosedLoop) {
          out[i][0] = midX - ux * halfMin;
          out[i][1] = midZ - uz * halfMin;
        }
        if (i + 1 < n - 1 || isClosedLoop) {
          out[i + 1][0] = midX + ux * halfMin;
          out[i + 1][1] = midZ + uz * halfMin;
        }
      }
    }
    if (!anyFold) break;
  }
  return out;
}

function adaptiveResampleViaduct(pts, isClosedLoop) {
  if (!pts || pts.length < 2) return pts;
  const out = [pts[0]];
  const n = pts.length;
  for (let i = 0; i + 1 < n; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < 0.15) continue;

    let minCos = 1.0;
    if (i > 0) {
      const p = pts[i - 1];
      const la = Math.hypot(a[0] - p[0], a[1] - p[1]);
      if (la > 0.1) minCos = Math.min(minCos, ((a[0] - p[0]) * (b[0] - a[0]) + (a[1] - p[1]) * (b[1] - a[1])) / (la * d));
    }
    if (i + 2 < n) {
      const q = pts[i + 2];
      const lb = Math.hypot(q[0] - b[0], q[1] - b[1]);
      if (lb > 0.1) minCos = Math.min(minCos, ((b[0] - a[0]) * (q[0] - b[0]) + (b[1] - a[1]) * (q[1] - b[1])) / (d * lb));
    }

    const step = minCos < 0.992 ? 1.55 : 2.3;
    const steps = Math.max(1, Math.ceil(d / step));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (isClosedLoop && out.length >= 3) {
    out[out.length - 1] = [out[0][0], out[0][1]];
  }
  return out;
}

function smoothCurvePreserveEnds(pts, iterations = 2, isClosed = false) {
  if (!pts || pts.length < 3) return pts;
  let cur = pts;
  for (let iter = 0; iter < iterations; iter++) {
    if (isClosed) {
      const ring = cur.slice(0, cur.length - 1);
      if (ring.length < 3) break;
      const next = [];
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (d < 1.8) {
          next.push(a);
          continue;
        }
        next.push(
          [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
          [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]
        );
      }
      next.push([next[0][0], next[0][1]]);
      cur = next;
      continue;
    }

    const next = [cur[0]];
    for (let i = 0; i + 1 < cur.length; i++) {
      const a = cur[i];
      const b = cur[i + 1];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < 1.8) {
        if (i > 0) next.push(a);
        continue;
      }
      if (i === 0) {
        next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      } else if (i === cur.length - 2) {
        next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      } else {
        next.push(
          [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
          [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]
        );
      }
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

function pushDownQuad(positions, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) {
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  if (ny <= 0) {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    positions.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
  } else {
    positions.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    positions.push(ax, ay, az, dx, dy, dz, cx, cy, cz);
  }
}

function pushSolidDisk(deckPos, boxPos, cx, yTop, cz, radius, depth = 1.05, segments = 14) {
  const yBot = yTop - depth;
  const botR = Math.max(0.8, radius - 0.65);
  for (let s = 0; s < segments; s++) {
    const a0 = (s / segments) * Math.PI * 2;
    const a1 = ((s + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);

    deckPos.push(
      cx, yTop, cz,
      cx + c1 * radius, yTop, cz + s1 * radius,
      cx + c0 * radius, yTop, cz + s0 * radius
    );
    boxPos.push(
      cx, yBot, cz,
      cx + c0 * botR, yBot, cz + s0 * botR,
      cx + c1 * botR, yBot, cz + s1 * botR
    );
  }
}

function capParapetEnd(parapetPos, st, dirX, dirZ) {
  pushSideQuad(
    parapetPos,
    st.inX, st.yBot, st.inZ,
    st.outX, st.yBot, st.outZ,
    st.outX, st.yTop, st.outZ,
    st.inX, st.yTop, st.inZ,
    dirX, dirZ
  );
}

function stitchNearbyParapetEnds(ends, v3dIndex, s3Index, parapetPos, outlineSegs) {
  const used = new Uint8Array(ends.length);
  for (let i = 0; i < ends.length; i++) {
    if (used[i]) continue;
    const a = ends[i];
    const amx = (a.inX + a.outX) * 0.5;
    const amz = (a.inZ + a.outZ) * 0.5;
    const ay = (a.yTop + a.yBot) * 0.5;

    let bestJ = -1;
    let bestD = 5.4;
    for (let j = i + 1; j < ends.length; j++) {
      if (used[j]) continue;
      const b = ends[j];
      // 严格仅桥接同一齐平高程的护栏端头（|ΔY| <= 0.35m）
      if (Math.abs(a.yTop - b.yTop) > 0.35) continue;
      const bmx = (b.inX + b.outX) * 0.5;
      const bmz = (b.inZ + b.outZ) * 0.5;
      const d = Math.hypot(bmx - amx, bmz - amz);
      if (d < 0.08 || d > bestD) continue;

      const vx = (bmx - amx) / d;
      const vz = (bmz - amz) / d;
      const facingEachOther = a.dirX * vx + a.dirZ * vz >= 0.15 && b.dirX * (-vx) + b.dirZ * (-vz) >= 0.15;
      const acuteGoreTip =
        d <= 2.2 &&
        a.roadId !== b.roadId &&
        a.dirX * b.dirX + a.dirZ * b.dirZ > 0.35;
      if (!facingEachOther && !acuteGoreTip) continue;

      const midX = (amx + bmx) * 0.5;
      const midZ = (amz + bmz) * 0.5;
      if (v3dIndex.clearanceSameLevel(midX, ay, midZ, -1, -999, 0.38) < -0.04) continue;
      if (s3Index.clearanceToDeck(midX, ay, midZ, 0.38) < 0.08) continue;

      bestD = d;
      bestJ = j;
    }

    if (bestJ >= 0) {
      used[i] = 1;
      used[bestJ] = 1;
      const b = ends[bestJ];
      const directDist =
        Math.hypot(a.outX - b.outX, a.outZ - b.outZ) + Math.hypot(a.inX - b.inX, a.inZ - b.inZ);
      const crossDist =
        Math.hypot(a.outX - b.inX, a.outZ - b.inZ) + Math.hypot(a.inX - b.outX, a.inZ - b.outZ);

      const bOutX = directDist <= crossDist ? b.outX : b.inX;
      const bOutZ = directDist <= crossDist ? b.outZ : b.inZ;
      const bInX = directDist <= crossDist ? b.inX : b.outX;
      const bInZ = directDist <= crossDist ? b.inZ : b.outZ;

      const outNx = (a.outX - a.inX) + (bOutX - bInX);
      const outNz = (a.outZ - a.inZ) + (bOutZ - bInZ);

      pushUpQuad(
        parapetPos,
        a.inX, a.yTop, a.inZ,
        a.outX, a.yTop, a.outZ,
        bOutX, b.yTop, bOutZ,
        bInX, b.yTop, bInZ
      );
      pushDownQuad(
        parapetPos,
        a.outX, a.yBot, a.outZ,
        a.inX, a.yBot, a.inZ,
        bInX, b.yBot, bInZ,
        bOutX, b.yBot, bOutZ
      );
      pushSideQuad(
        parapetPos,
        a.outX, a.yTop, a.outZ,
        bOutX, b.yTop, bOutZ,
        bOutX, b.yBot, bOutZ,
        a.outX, a.yBot, a.outZ,
        outNx, outNz
      );
      pushSideQuad(
        parapetPos,
        a.inX, a.yBot, a.inZ,
        bInX, b.yBot, bInZ,
        bInX, b.yTop, bInZ,
        a.inX, a.yTop, a.inZ,
        -outNx, -outNz
      );

      outlineSegs.push(a.outX, a.yTop + 0.02, a.outZ, bOutX, b.yTop + 0.02, bOutZ);
    }
  }
}

function capBoxGirderEnd(pos, outL, outR, bellyL, bellyR, yTop, wingDrop, beamDepth, dirX, dirZ) {
  const len = Math.hypot(dirX, dirZ) || 1;
  const nx = dirX / len;
  const nz = dirZ / len;
  const yWing = yTop - wingDrop;
  const yBot = yTop - beamDepth;
  pushSideQuad(
    pos,
    outL[0], yTop, outL[1],
    outR[0], yTop, outR[1],
    outR[0], yWing, outR[1],
    outL[0], yWing, outL[1],
    nx, nz
  );
  pushSideQuad(
    pos,
    outL[0], yWing, outL[1],
    outR[0], yWing, outR[1],
    bellyR[0], yBot, bellyR[1],
    bellyL[0], yBot, bellyL[1],
    nx, nz
  );
}

function build3DViaductIndex(viaducts) {
  const cellSize = 24;
  const grid = new Map();
  const segments = [];

  for (const v of viaducts) {
    const halfW = v.width * 0.5;
    for (let i = 0; i + 1 < v.pts.length; i++) {
      const ax = v.pts[i][0], az = v.pts[i][1];
      const bx = v.pts[i + 1][0], bz = v.pts[i + 1][1];
      const seg = {
        ax, az, bx, bz,
        ya: v.yArr[i],
        yb: v.yArr[i + 1],
        halfW,
        roadId: v.id,
        segIdx: i,
        minX: Math.min(ax, bx) - halfW - 3,
        maxX: Math.max(ax, bx) + halfW + 3,
        minZ: Math.min(az, bz) - halfW - 3,
        maxZ: Math.max(az, bz) + halfW + 3,
      };
      const id = segments.length;
      segments.push(seg);

      const gx0 = Math.floor(seg.minX / cellSize);
      const gx1 = Math.floor(seg.maxX / cellSize);
      const gz0 = Math.floor(seg.minZ / cellSize);
      const gz1 = Math.floor(seg.maxZ / cellSize);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = gx * 65536 + gz;
          let list = grid.get(key);
          if (!list) {
            list = [];
            grid.set(key, list);
          }
          list.push(id);
        }
      }
    }
  }

  const visited = new Uint32Array(segments.length);
  let stamp = 1;
  const nextStamp = () => {
    stamp++;
    if (stamp === 0xffffffff) {
      visited.fill(0);
      stamp = 1;
    }
    return stamp;
  };

  function clearanceSameLevelInfo(x, y, z, selfId, selfSegIdx, tx, tz, maxDy = FLUSH_GUARDRAIL_DY) {
    const s = nextStamp();
    const r = 12;
    const gx0 = Math.floor((x - r) / cellSize);
    const gx1 = Math.floor((x + r) / cellSize);
    const gz0 = Math.floor((z - r) / cellSize);
    const gz1 = Math.floor((z + r) / cellSize);
    let minClr = r;
    let bestAbsDot = 0;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = grid.get(gx * 65536 + gz);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const id = list[k];
          if (visited[id] === s) continue;
          visited[id] = s;
          const seg = segments[id];
          if (seg.roadId === selfId && Math.abs(seg.segIdx - selfSegIdx) <= 6) continue;
          // 包围盒已包含半幅路宽及 3m 余量。只剔除不可能比当前最近值更近的段。
          const extra = Math.max(0, minClr - 3) + 1e-8;
          if (x < seg.minX - extra || x > seg.maxX + extra ||
              z < seg.minZ - extra || z > seg.maxZ + extra) continue;
          const dx = seg.bx - seg.ax, dz = seg.bz - seg.az;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 1e-8 ? ((x - seg.ax) * dx + (z - seg.az) * dz) / l2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const segY = seg.ya + (seg.yb - seg.ya) * t;
          if (Math.abs(segY - y) > maxDy) continue;
          const a = x - (seg.ax + t * dx), b = z - (seg.az + t * dz);
          const limit = minClr + seg.halfW + 1e-8;
          if (limit <= 0 || a * a + b * b > limit * limit) continue;
          const d = Math.hypot(a, b);
          const clr = d - seg.halfW;
          if (clr < minClr) {
            minClr = clr;
            const sl = Math.sqrt(l2) || 1;
            bestAbsDot = Math.abs((tx * dx + tz * dz) / sl);
          }
        }
      }
    }
    return { clr: minClr, absDot: bestAbsDot };
  }

  function clearanceSameLevel(x, y, z, selfId, selfSegIdx, maxDy = FLUSH_GUARDRAIL_DY) {
    return clearanceSameLevelInfo(x, y, z, selfId, selfSegIdx, 1, 0, maxDy).clr;
  }

  function hasLowerDeckUnder(x, y, z, selfId, margin = 1.8) {
    const s = nextStamp();
    const r = 10;
    const gx0 = Math.floor((x - r) / cellSize);
    const gx1 = Math.floor((x + r) / cellSize);
    const gz0 = Math.floor((z - r) / cellSize);
    const gz1 = Math.floor((z + r) / cellSize);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = grid.get(gx * 65536 + gz);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const id = list[k];
          if (visited[id] === s) continue;
          visited[id] = s;
          const seg = segments[id];
          if (seg.roadId === selfId) continue;
          const segY = (seg.ya + seg.yb) * 0.5;
          if (segY >= y - 1.5) continue;
          const d = distPointToSegment(x, z, seg.ax, seg.az, seg.bx, seg.bz);
          if (d < seg.halfW + margin) return true;
        }
      }
    }
    return false;
  }

  function piercesUpperDeck(x, y, z, selfId, selfSegIdx, wallHeight = 0.94) {
    const s = nextStamp();
    const r = 10;
    const gx0 = Math.floor((x - r) / cellSize);
    const gx1 = Math.floor((x + r) / cellSize);
    const gz0 = Math.floor((z - r) / cellSize);
    const gz1 = Math.floor((z + r) / cellSize);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = grid.get(gx * 65536 + gz);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const id = list[k];
          if (visited[id] === s) continue;
          visited[id] = s;
          const seg = segments[id];
          if (seg.roadId === selfId && Math.abs(seg.segIdx - selfSegIdx) <= 6) continue;
          const dx = seg.bx - seg.ax, dz = seg.bz - seg.az;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 1e-8 ? ((x - seg.ax) * dx + (z - seg.az) * dz) / l2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const segY = seg.ya + (seg.yb - seg.ya) * t;
          // 仅当另一高架桥面正好位于本护栏顶部区间内 (y + 0.02 .. y + wallHeight) 且水平侵入其车行道时，裁剪本下层护栏
          if (segY <= y + 0.02 || segY >= y + wallHeight) continue;
          const d = Math.hypot(x - (seg.ax + t * dx), z - (seg.az + t * dz));
          if (d < seg.halfW + 0.12) return true;
        }
      }
    }
    return false;
  }

  return { clearanceSameLevel, clearanceSameLevelInfo, hasLowerDeckUnder, piercesUpperDeck };
}

/* ============================================================================
 * 2. 西南角竹鹅溪及城区小支流跨溪小桥（含广雅大桥东岸引桥高程无缝衔接）
 * ============================================================================ */

function buildCreekBridges(creekBridges, mapCtx, s3Index, materialLib, groundFootprint = null) {
  if (!creekBridges || creekBridges.length === 0) return null;
  const subGroup = new THREE.Group();
  subGroup.name = 'CreekAndStreamBridges';

  const deckPos = [];
  const sidewalkPos = [];
  const stonePos = [];
  const markPos = [];
  const yellowMarkPos = [];
  const outlineSegs = [];
  const pierMatrices = [];
  const dummy = new THREE.Object3D();

  // Pass 1: 预处理全部跨溪桥骨架，识别对接 Stage-3 跨江大桥的平行双幅跨溪桥（如广雅大桥东岸 #384/#661）
  const preparedCreeks = [];
  for (const { road, spec } of creekBridges) {
    let pts = simpleResample(road.path, 2.5);
    if (pts.length < 2) continue;
    if (!pts.some(([x, z]) => isInsidePlinth(x, z, -2))) continue;

    const width = clampRoadWidth(road.width, road.kind);
    const halfW = width * 0.5;
    const swW = spec.rank >= 2 ? 1.35 : 0.45;
    const parapetW = 0.32;
    const parapetH = 0.88;
    const deckThick = 0.72;

    const pStart0 = pts[0];
    const pEnd0 = pts[pts.length - 1];
    const s3Start0 = s3Index.query(pStart0[0], pStart0[1], 10.0);
    const s3End0 = s3Index.query(pEnd0[0], pEnd0[1], 10.0);
    const startHitsS3 = Boolean(s3Start0 && s3Start0.dist < 6.0);
    const endHitsS3 = Boolean(s3End0 && s3End0.dist < 6.0);
    // 若仅尾端对接 Stage-3，统一反转为 pts[0] = Stage-3 接驳端，方便双幅配对与中缝封闭
    if (!startHitsS3 && endHitsS3) {
      pts = [...pts].reverse();
    }

    const cumLen = [0];
    for (let i = 1; i < pts.length; i++) {
      cumLen.push(cumLen[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    const totalLen = cumLen[cumLen.length - 1];
    if (totalLen < 3.0) continue;

    const pStart = pts[0];
    const pEnd = pts[pts.length - 1];
    const s3Start = s3Index.query(pStart[0], pStart[1], 10.0);
    const s3End = s3Index.query(pEnd[0], pEnd[1], 10.0);

    const hGroundStart = Math.max(mapCtx.sampleHeight(pStart[0], pStart[1]), PLINTH_BOUNDS.waterY + 2.75);
    const hGroundEnd = Math.max(mapCtx.sampleHeight(pEnd[0], pEnd[1]), PLINTH_BOUNDS.waterY + 2.75);

    const yStart = s3Start && s3Start.dist < 6.0 ? s3Start.y : hGroundStart + spec.deckLift;
    const yEnd = s3End && s3End.dist < 6.0 ? s3End.y : hGroundEnd + spec.deckLift;
    const connectsStage3 = (s3Start && s3Start.dist < 6.0) || (s3End && s3End.dist < 6.0);
    const archRise = connectsStage3 ? 0.0 : Math.min(0.85, totalLen * 0.022);

    const nPts = pts.length;
    const nxArr = new Float64Array(nPts);
    const nzArr = new Float64Array(nPts);
    const yArr = new Float64Array(nPts);

    for (let i = 0; i < nPts; i++) {
      const u = cumLen[i] / totalLen;
      const interp = connectsStage3 ? u * u * (3 - 2 * u) : u;
      yArr[i] = yStart + (yEnd - yStart) * interp + Math.sin(u * Math.PI) * archRise;

      let tx = 0, tz = 0;
      if (i > 0) {
        const dx = pts[i][0] - pts[i - 1][0], dz = pts[i][1] - pts[i - 1][1];
        const l = Math.hypot(dx, dz) || 1;
        tx += dx / l; tz += dz / l;
      }
      if (i + 1 < nPts) {
        const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
        const l = Math.hypot(dx, dz) || 1;
        tx += dx / l; tz += dz / l;
      }
      const tl = Math.hypot(tx, tz) || 1;
      nxArr[i] = -tz / tl;
      nzArr[i] = tx / tl;
    }

    const dirX = (pts[nPts - 1][0] - pts[0][0]) / (Math.hypot(pts[nPts - 1][0] - pts[0][0], pts[nPts - 1][1] - pts[0][1]) || 1);
    const dirZ = (pts[nPts - 1][1] - pts[0][1]) / (Math.hypot(pts[nPts - 1][0] - pts[0][0], pts[nPts - 1][1] - pts[0][1]) || 1);
    preparedCreeks.push({
      road, spec, pts, cumLen, totalLen, nPts,
      width, halfW, swW, parapetW, parapetH, deckThick,
      nxArr, nzArr, yArr, connectsStage3, dirX, dirZ,
      partner: null, innerSide: 0, isPrimary: false,
    });
  }

  function reversePreparedCreek(item) {
    item.pts.reverse();
    item.yArr.reverse();
    item.cumLen = [0];
    for (let i = 1; i < item.pts.length; i++) {
      item.cumLen.push(item.cumLen[i - 1] + Math.hypot(item.pts[i][0] - item.pts[i - 1][0], item.pts[i][1] - item.pts[i - 1][1]));
    }
    for (let i = 0; i < item.nPts; i++) {
      let tx = 0, tz = 0;
      if (i > 0) {
        const dx = item.pts[i][0] - item.pts[i - 1][0], dz = item.pts[i][1] - item.pts[i - 1][1];
        const l = Math.hypot(dx, dz) || 1;
        tx += dx / l; tz += dz / l;
      }
      if (i + 1 < item.nPts) {
        const dx = item.pts[i + 1][0] - item.pts[i][0], dz = item.pts[i + 1][1] - item.pts[i][1];
        const l = Math.hypot(dx, dz) || 1;
        tx += dx / l; tz += dz / l;
      }
      const tl = Math.hypot(tx, tz) || 1;
      item.nxArr[i] = -tz / tl;
      item.nzArr[i] = tx / tl;
    }
    item.dirX = -item.dirX;
    item.dirZ = -item.dirZ;
  }

  // Pass 1.5: 配对平行双幅跨溪桥（含普通地面双幅桥），消除内侧重叠护栏与空洞。
  // 接 Stage-3 时保持原接驳方向；普通双幅允许先反转其中一幅，使两幅同向后再配对。
  const usedCreek = new Set();
  for (let i = 0; i < preparedCreeks.length; i++) {
    if (usedCreek.has(i)) continue;
    const a = preparedCreeks[i];
    let bestJ = -1, bestD = 24.0;
    for (let j = i + 1; j < preparedCreeks.length; j++) {
      if (usedCreek.has(j)) continue;
      const b = preparedCreeks[j];
      const ordinaryPair = !a.connectsStage3 && !b.connectsStage3;
      if (ordinaryPair && (!a.road.name || a.road.name !== b.road.name)) continue;
      let dot = a.dirX * b.dirX + a.dirZ * b.dirZ;
      if (ordinaryPair && dot < -0.85) {
        reversePreparedCreek(b);
        dot = a.dirX * b.dirX + a.dirZ * b.dirZ;
      }
      if (dot < 0.85) continue;
      const d = Math.hypot(a.pts[0][0] - b.pts[0][0], a.pts[0][1] - b.pts[0][1]);
      if (d < bestD) { bestD = d; bestJ = j; }
    }
    if (bestJ >= 0) {
      usedCreek.add(i);
      usedCreek.add(bestJ);
      const b = preparedCreeks[bestJ];
      const vx = b.pts[0][0] - a.pts[0][0];
      const vz = b.pts[0][1] - a.pts[0][1];
      a.innerSide = vx * a.nxArr[0] + vz * a.nzArr[0] >= 0 ? 1 : -1;
      b.innerSide = (-vx) * b.nxArr[0] + (-vz) * b.nzArr[0] >= 0 ? 1 : -1;
      a.partner = b;
      b.partner = a;
      a.isPrimary = true;
      b.isPrimary = false;
      // 同步双幅沿程高程避免中缝填充面扭曲；普通双幅两端也统一，Stage-3 保留原接驳端逻辑。
      const sharedY0 = Math.max(a.yArr[0], b.yArr[0]);
      const ordinaryPair = !a.connectsStage3 && !b.connectsStage3;
      const sharedY1 = ordinaryPair ? Math.max(a.yArr[a.nPts - 1], b.yArr[b.nPts - 1]) : null;
      for (const item of [a, b]) {
        const yEndVal = ordinaryPair ? sharedY1 : item.yArr[item.nPts - 1];
        for (let k = 0; k < item.nPts; k++) {
          const u = item.cumLen[k] / item.totalLen;
          const sm = u * u * (3 - 2 * u);
          item.yArr[k] = sharedY0 + (yEndVal - sharedY0) * sm;
        }
      }
    }
  }

  function projectCreekPartner(x, z, partner) {
    let bestD = Infinity, best = null;
    for (let i = 0; i + 1 < partner.nPts; i++) {
      const ax = partner.pts[i][0], az = partner.pts[i][1];
      const bx = partner.pts[i + 1][0], bz = partner.pts[i + 1][1];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 1e-8 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const px = ax + t * dx, pz = az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < bestD) {
        bestD = d;
        const nX = partner.nxArr[i] + (partner.nxArr[i + 1] - partner.nxArr[i]) * t;
        const nZ = partner.nzArr[i] + (partner.nzArr[i + 1] - partner.nzArr[i]) * t;
        const nl = Math.hypot(nX, nZ) || 1;
        best = {
          dist: d, x: px, z: pz,
          y: partner.yArr[i] + (partner.yArr[i + 1] - partner.yArr[i]) * t,
          nx: nX / nl, nz: nZ / nl,
        };
      }
    }
    return best;
  }

  // Pass 2: 挤出所有跨溪桥网格
  for (const item of preparedCreeks) {
    const {
      spec, pts, cumLen, totalLen, nPts,
      width, halfW, swW, parapetW, parapetH, deckThick,
      nxArr, nzArr, yArr, connectsStage3, partner, innerSide, isPrimary,
    } = item;

    const fullOut = halfW + swW + parapetW;
    const soffitLeft = partner && innerSide < 0 ? halfW : fullOut;
    const soffitRight = partner && innerSide > 0 ? halfW : fullOut;

    const partnerProjs = partner
      ? pts.map((p, idx) =>
          idx === 0
            ? {
                dist: Math.hypot(partner.pts[0][0] - p[0], partner.pts[0][1] - p[1]),
                x: partner.pts[0][0], z: partner.pts[0][1],
                y: partner.yArr[0], nx: partner.nxArr[0], nz: partner.nzArr[0],
              }
            : projectCreekPartner(p[0], p[1], partner)
        )
      : null;

    for (let i = 0; i + 1 < nPts; i++) {
      const a = pts[i], b = pts[i + 1];
      const rx0 = nxArr[i], rz0 = nzArr[i];
      const rx1 = nxArr[i + 1], rz1 = nzArr[i + 1];
      const ya = yArr[i], yb = yArr[i + 1];

      pushUpQuad(
        deckPos,
        a[0] - rx0 * halfW, ya, a[1] - rz0 * halfW,
        a[0] + rx0 * halfW, ya, a[1] + rz0 * halfW,
        b[0] + rx1 * halfW, yb, b[1] + rz1 * halfW,
        b[0] - rx1 * halfW, yb, b[1] - rz1 * halfW
      );
      pushDownQuad(
        stonePos,
        a[0] + rx0 * soffitRight, ya - deckThick, a[1] + rz0 * soffitRight,
        a[0] - rx0 * soffitLeft, ya - deckThick, a[1] - rz0 * soffitLeft,
        b[0] - rx1 * soffitLeft, yb - deckThick, b[1] - rz1 * soffitLeft,
        b[0] + rx1 * soffitRight, yb - deckThick, b[1] + rz1 * soffitRight
      );

      // 配对双幅主幅：用等高沥青与实心混凝土底板封闭两幅中间夹缝，并补双黄中线
      if (partner && isPrimary && partnerProjs[i] && partnerProjs[i + 1]) {
        const p0 = partnerProjs[i], p1 = partnerProjs[i + 1];
        const aInX0 = a[0] + rx0 * innerSide * halfW;
        const aInZ0 = a[1] + rz0 * innerSide * halfW;
        const aInX1 = b[0] + rx1 * innerSide * halfW;
        const aInZ1 = b[1] + rz1 * innerSide * halfW;
        const bInX0 = p0.x + p0.nx * partner.innerSide * partner.halfW;
        const bInZ0 = p0.z + p0.nz * partner.innerSide * partner.halfW;
        const bInX1 = p1.x + p1.nx * partner.innerSide * partner.halfW;
        const bInZ1 = p1.z + p1.nz * partner.innerSide * partner.halfW;

        pushUpQuad(deckPos, aInX0, ya, aInZ0, bInX0, p0.y, bInZ0, bInX1, p1.y, bInZ1, aInX1, yb, aInZ1);
        pushDownQuad(
          stonePos,
          aInX0, ya - deckThick, aInZ0,
          bInX0, p0.y - deckThick, bInZ0,
          bInX1, p1.y - deckThick, bInZ1,
          aInX1, yb - deckThick, aInZ1
        );

        // 统一双幅中心双黄线
        const m0 = [(aInX0 + bInX0) * 0.5, (aInZ0 + bInZ0) * 0.5];
        const m1 = [(aInX1 + bInX1) * 0.5, (aInZ1 + bInZ1) * 0.5];
        const my0 = (ya + p0.y) * 0.5 + 0.030;
        const my1 = (yb + p1.y) * 0.5 + 0.030;
        for (const off of [-0.14, 0.14]) {
          pushStrip(yellowMarkPos, m0, m1, rx0, rz0, rx1, rz1, my0, my1, off, 0.11);
        }

        if (i === 0) {
          const sdx = b[0] - a[0], sdz = b[1] - a[1], sl = Math.hypot(sdx, sdz) || 1;
          pushSideQuad(
            stonePos,
            aInX0, ya - 0.02, aInZ0,
            bInX0, p0.y - 0.02, bInZ0,
            bInX0, p0.y - deckThick, bInZ0,
            aInX0, ya - deckThick, aInZ0,
            -sdx / sl, -sdz / sl
          );
        }
        if (i === nPts - 2) {
          const sdx = b[0] - a[0], sdz = b[1] - a[1], sl = Math.hypot(sdx, sdz) || 1;
          pushSideQuad(
            stonePos,
            aInX1, yb - 0.02, aInZ1,
            bInX1, p1.y - 0.02, bInZ1,
            bInX1, p1.y - deckThick, bInZ1,
            aInX1, yb - deckThick, aInZ1,
            sdx / sl, sdz / sl
          );
        }
      }

      if (spec.rank >= 3 && Math.floor(cumLen[i] / 5) % 2 === 0) {
        pushStrip(markPos, a, b, rx0, rz0, rx1, rz1, ya + 0.028, yb + 0.028, 0, 0.11);
      }

      for (const side of [-1, 1]) {
        // 配对双幅的内侧不生成互相碰撞的内侧人行道与 0.88m 护栏墙！
        if (partner && side === innerSide) continue;

        const inner = side * halfW;
        const swOut = side * (halfW + swW);
        const railOut = side * fullOut;
        const swLift = 0.18;

        pushUpQuad(
          sidewalkPos,
          a[0] + rx0 * inner, ya + swLift, a[1] + rz0 * inner,
          a[0] + rx0 * swOut, ya + swLift, a[1] + rz0 * swOut,
          b[0] + rx1 * swOut, yb + swLift, b[1] + rz1 * swOut,
          b[0] + rx1 * inner, yb + swLift, b[1] + rz1 * inner
        );
        pushSideQuad(
          stonePos,
          a[0] + rx0 * inner, ya, a[1] + rz0 * inner,
          b[0] + rx1 * inner, yb, b[1] + rz1 * inner,
          b[0] + rx1 * inner, yb + swLift, b[1] + rz1 * inner,
          a[0] + rx0 * inner, ya + swLift, a[1] + rz0 * inner,
          -side * rx0, -side * rz0
        );

        const rTopA = ya + swLift + parapetH;
        const rTopB = yb + swLift + parapetH;
        pushUpQuad(
          stonePos,
          a[0] + rx0 * swOut, rTopA, a[1] + rz0 * swOut,
          a[0] + rx0 * railOut, rTopA, a[1] + rz0 * railOut,
          b[0] + rx1 * railOut, rTopB, b[1] + rz1 * railOut,
          b[0] + rx1 * swOut, rTopB, b[1] + rz1 * swOut
        );
        pushSideQuad(
          stonePos,
          a[0] + rx0 * railOut, rTopA, a[1] + rz0 * railOut,
          b[0] + rx1 * railOut, rTopB, b[1] + rz1 * railOut,
          b[0] + rx1 * railOut, yb - deckThick, b[1] + rz1 * railOut,
          a[0] + rx0 * railOut, ya - deckThick, a[1] + rz0 * railOut,
          side * rx0, side * rz0
        );
        pushSideQuad(
          stonePos,
          a[0] + rx0 * swOut, ya + swLift, a[1] + rz0 * swOut,
          b[0] + rx1 * swOut, yb + swLift, b[1] + rz1 * swOut,
          b[0] + rx1 * swOut, rTopB, b[1] + rz1 * swOut,
          a[0] + rx0 * swOut, rTopA, a[1] + rz0 * swOut,
          -side * rx0, -side * rz0
        );

        outlineSegs.push(
          a[0] + rx0 * railOut, rTopA + 0.02, a[1] + rz0 * railOut,
          b[0] + rx1 * railOut, rTopB + 0.02, b[1] + rz1 * railOut
        );
      }
    }

    const startDx = pts[1][0] - pts[0][0], startDz = pts[1][1] - pts[0][1];
    const startL = Math.hypot(startDx, startDz) || 1;
    const endDx = pts[nPts - 1][0] - pts[nPts - 2][0], endDz = pts[nPts - 1][1] - pts[nPts - 2][1];
    const endL = Math.hypot(endDx, endDz) || 1;

    pushSideQuad(
      stonePos,
      pts[0][0] - nxArr[0] * soffitLeft, yArr[0] - 0.02, pts[0][1] - nzArr[0] * soffitLeft,
      pts[0][0] + nxArr[0] * soffitRight, yArr[0] - 0.02, pts[0][1] + nzArr[0] * soffitRight,
      pts[0][0] + nxArr[0] * soffitRight, yArr[0] - deckThick, pts[0][1] + nzArr[0] * soffitRight,
      pts[0][0] - nxArr[0] * soffitLeft, yArr[0] - deckThick, pts[0][1] - nzArr[0] * soffitLeft,
      -startDx / startL, -startDz / startL
    );
    pushSideQuad(
      stonePos,
      pts[nPts - 1][0] - nxArr[nPts - 1] * soffitLeft, yArr[nPts - 1] - 0.02, pts[nPts - 1][1] - nzArr[nPts - 1] * soffitLeft,
      pts[nPts - 1][0] + nxArr[nPts - 1] * soffitRight, yArr[nPts - 1] - 0.02, pts[nPts - 1][1] + nzArr[nPts - 1] * soffitRight,
      pts[nPts - 1][0] + nxArr[nPts - 1] * soffitRight, yArr[nPts - 1] - deckThick, pts[nPts - 1][1] + nzArr[nPts - 1] * soffitRight,
      pts[nPts - 1][0] - nxArr[nPts - 1] * soffitLeft, yArr[nPts - 1] - deckThick, pts[nPts - 1][1] - nzArr[nPts - 1] * soffitLeft,
      endDx / endL, endDz / endL
    );

    for (const side of [-1, 1]) {
      if (partner && side === innerSide) continue;
      const swOut = side * (halfW + swW);
      const railOut = side * fullOut;
      capParapetEnd(
        stonePos,
        {
          inX: pts[0][0] + nxArr[0] * swOut, inZ: pts[0][1] + nzArr[0] * swOut,
          outX: pts[0][0] + nxArr[0] * railOut, outZ: pts[0][1] + nzArr[0] * railOut,
          yBot: yArr[0] - deckThick, yTop: yArr[0] + 0.18 + parapetH,
        },
        -startDx / startL, -startDz / startL
      );
      capParapetEnd(
        stonePos,
        {
          inX: pts[nPts - 1][0] + nxArr[nPts - 1] * swOut, inZ: pts[nPts - 1][1] + nzArr[nPts - 1] * swOut,
          outX: pts[nPts - 1][0] + nxArr[nPts - 1] * railOut, outZ: pts[nPts - 1][1] + nzArr[nPts - 1] * railOut,
          yBot: yArr[nPts - 1] - deckThick, yTop: yArr[nPts - 1] + 0.18 + parapetH,
        },
        endDx / endL, endDz / endL
      );
    }

    const isCreekPierClearOfRoads = (idxCheck, pierFullW) => {
      if (!groundFootprint) return true;
      const p = pts[idxCheck];
      const rx = nxArr[idxCheck];
      const rz = nzArr[idxCheck];
      const halfSpan = pierFullW * 0.5;
      // 采样 5 个横断面点确保宽墙墩左右全宽不落入任何地面机动车道（如西堤路/滨江西路/雅儒路/飞鹅路）
      const probes = [-1, -0.5, 0, 0.5, 1];
      for (let pi = 0; pi < probes.length; pi++) {
        const px = p[0] + rx * halfSpan * probes[pi];
        const pz = p[1] + rz * halfSpan * probes[pi];
        if (groundFootprint.clearanceToOther(px, pz, -1, -999, 1, 14) < 0.85) {
          return false;
        }
      }
      return true;
    };

    const pickClearCreekPierIdx = (baseIdx, pierFullW) => {
      if (isCreekPierClearOfRoads(baseIdx, pierFullW)) return baseIdx;
      for (let step = 1; step <= 5; step++) {
        for (const dir of [1, -1]) {
          const cand = baseIdx + dir * step;
          if (cand <= 1 || cand >= nPts - 2) continue;
          if (isCreekPierClearOfRoads(cand, pierFullW)) return cand;
        }
      }
      return -1;
    };

    if (connectsStage3 && totalLen >= 30) {
      const pierCount = Math.max(2, Math.floor(totalLen / 24));
      const pierFullW = width + swW * 1.4;
      const placedIndices = [];
      for (let k = 1; k <= pierCount; k++) {
        const u = k / (pierCount + 0.35);
        const targetS = u * totalLen;
        let baseIdx = 0;
        while (baseIdx + 1 < nPts && cumLen[baseIdx + 1] < targetS) baseIdx++;
        const idx = pickClearCreekPierIdx(baseIdx, pierFullW);
        if (idx < 0) continue;
        if (placedIndices.some((pi) => Math.abs(cumLen[pi] - cumLen[idx]) < 12.0)) continue;
        const mp = pts[idx];
        const nextP = pts[Math.min(nPts - 1, idx + 1)];
        const yaw = Math.atan2(nextP[0] - mp[0], nextP[1] - mp[1]);
        const pierTop = yArr[idx] - deckThick;
        const groundY = mapCtx.isInRiver(mp[0], mp[1])
          ? PLINTH_BOUNDS.riverBedY
          : mapCtx.sampleHeight(mp[0], mp[1]) - 1.0;
        if (pierTop - groundY < 1.2) continue;
        placedIndices.push(idx);
        const pierH = pierTop - groundY;
        dummy.position.set(mp[0], groundY + pierH * 0.5, mp[1]);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(pierFullW, pierH, 1.4);
        dummy.updateMatrix();
        pierMatrices.push(dummy.matrix.clone());
      }
    } else if (totalLen >= 18) {
      const pierFullW = width + swW * 1.6;
      const midIdx = pickClearCreekPierIdx(Math.floor(nPts * 0.5), pierFullW);
      if (midIdx >= 0) {
        const mp = pts[midIdx];
        const nextP = pts[Math.min(nPts - 1, midIdx + 1)];
        const yaw = Math.atan2(nextP[0] - mp[0], nextP[1] - mp[1]);
        const pierTop = yArr[midIdx] - deckThick;
        const pierBot = PLINTH_BOUNDS.riverBedY;
        const pierH = Math.max(2, pierTop - pierBot);
        dummy.position.set(mp[0], pierBot + pierH * 0.5, mp[1]);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(pierFullW, pierH, 1.35);
        dummy.updateMatrix();
        pierMatrices.push(dummy.matrix.clone());
      }
    }
  }

  function addM(pos, matKey, name, cast = true, flags = null) {
    if (pos.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, materialLib.get(matKey));
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (flags) {
      if (typeof flags.walkable === 'boolean') mesh.userData.walkable = flags.walkable;
      if (typeof flags.obstacle === 'boolean') mesh.userData.obstacle = flags.obstacle;
      if (typeof flags.isThinBarrier === 'boolean') mesh.userData.isThinBarrier = flags.isThinBarrier;
    }
    subGroup.add(mesh);
  }

  addM(deckPos, 'roadAsphalt', 'CreekBridgeDecks', true, { walkable: true, obstacle: false });
  addM(sidewalkPos, 'roadSidewalk', 'CreekBridgeSidewalks', true, { walkable: true, obstacle: false });
  addM(stonePos, 'embankmentCoping', 'CreekBridgeParapets', true, { walkable: false, obstacle: true, isThinBarrier: true });
  addM(markPos, 'roadMarkingWhite', 'CreekBridgeMarkings', false, { walkable: false, obstacle: false });
  addM(yellowMarkPos, 'roadMarkingYellow', 'CreekBridgeMarkingsYellow', false, { walkable: false, obstacle: false });

  if (outlineSegs.length > 0) {
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(outlineSegs, 3));
    subGroup.add(new THREE.LineSegments(lineGeo, materialLib.get('outlineLine')));
  }

  if (pierMatrices.length > 0) {
    const pierGeo = new THREE.BoxGeometry(1, 1, 1);
    const pierInst = new THREE.InstancedMesh(pierGeo, materialLib.get('embankmentWall'), pierMatrices.length);
    pierInst.name = 'CreekBridgePiers';
    pierInst.castShadow = true;
    pierInst.receiveShadow = true;
    pierInst.userData.obstacle = true;
    pierInst.userData.walkable = false;
    for (let i = 0; i < pierMatrices.length; i++) pierInst.setMatrixAt(i, pierMatrices[i]);
    pierInst.instanceMatrix.needsUpdate = true;
    subGroup.add(pierInst);
  }

  return subGroup;
}
