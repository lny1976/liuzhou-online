import * as THREE from 'three';
import { BLOCK_SIZE, blockOrder, finishBalconies, ROOF_SETS } from '../urban/OldTownPlan.js';
import { PLINTH_BOUNDS, isInsidePlinth } from '../MapBounds.js';
import { isInsideLandmarkExclusion } from '../LandmarkExclusions.js';
import { riverHomeProfile } from './RiversideHomes.js';
import { emitBuilding3D, resetBuildingDetailCaches } from './BuildingDetailGeometries.js';
import { attachBuildingTile, bindBuildingLights } from './BuildingTiles.js';
export { registerBuildingView } from './BuildingTiles.js';
import { packBuildingSurface, releaseCompactScratch } from './BuildingTileBuffers.js';
import {
  BUILDING_ARCHETYPES,
  resolveDistrictEffectiveHeight,
  pickBuildingVisualProfile,
} from './LiuzhouDistrictPalettes.js';
import {
  applyCoreAxisProfileOverride,
  emitCoreAxisSignatureAccent,
} from './CoreAxisBuildingOverrides.js';
import {
  applyHedongProfileOverride,
  emitHedongSignatureAccent,
} from './HedongBuildingOverrides.js';
import {
  applyLiunanProfileOverride,
  emitLiunanSignatureAccent,
} from './LiunanBuildingOverrides.js';
import {
  applyLiubeiProfileOverride,
  emitLiubeiSignatureAccent,
} from './LiubeiBuildingOverrides.js';
import {
  applyYufengProfileOverride,
  emitYufengSignatureAccent,
} from './YufengBuildingOverrides.js';
import { ROAD_SPECS, clampRoadWidth, distPointToSegment } from './RoadNetworkLayer.js';

/**
 * 阶段 2 独立模块：带真 3D 细节的程序化全城建筑图层（ProceduralBuildingsLayer）
 * - 独立 ES Module 与独立 THREE.Group（'ProceduralBuildingsLayer'），与阶段 1 地形/水系/道路彻底解耦；
 * - 动态耦合 mapCtx.sampleHeight(x, z)，确保后续微调地形或路网时全城建筑自动贴合，绝不悬空；
 * - 严格过滤：收藏底座 -6m 边界内缩、阶段 4 核心地标排斥区、柳江河道、机动车道与立体高架/桥梁净空；
 * - 按建筑中心归入 320m 空间瓦片（BuildingTile_tx_tz）分块按材质合并，支持分区独立显隐与视锥裁剪，
 *   全城保持极低 Draw Calls 与 60 FPS 流畅帧率；
 * - 原生接入 ClayToonMaterialLibrary，按 B 键零重建实时切换纯白膜 / 宫崎骏三渲二淡彩。
 */

// 离线预烘焙保留大包，在线构建直接按整栋楼分配给较小的近景、远景共用瓦片。
export const BUILDING_TILE_SIZE = BLOCK_SIZE;
const LIVE_TILE_SIZE = 320;

const PLINTH_INSET_MARGIN = -6.0;
const MIN_FOOTPRINT_AREA = 12.0;
const MIN_BUILDING_HEIGHT = 2.5;
// Muted roof colours from coherent interior patches of registered aerial imagery.
const SURVEY_ROOF_COLOURS = {brick:0xa96758, blue:0x5a7996, slate:0x83817d, chalk:0xcac7bc};
const ROAD_CENTROID_CLEARANCE = 1.2;
const ROAD_PERIMETER_PENETRATION = 0.05;
const ELEVATED_CENTROID_CLEARANCE = 1.2;
const ELEVATED_PERIMETER_CLEARANCE = 1.0;

/**
 * 确定性柳州城区真实高度校准函数（代理至 LiuzhouDistrictPalettes.resolveDistrictEffectiveHeight，
 * 供 ProceduralBuildingsLayer 与 LiuzhouNightLightsLayer 共享 100% 一致天际线标高）。
 */
export function resolveEffectiveUrbanHeight(raw, cx = 0, cz = 0, area = 0, streetRank = 0) {
  return resolveDistrictEffectiveHeight(raw, cx, cz, area, streetRank);
}

class Float32List {
  constructor(initialCap = 4096) {
    this.data = new Float32Array(initialCap);
    this.length = 0;
  }
  ensure(add) {
    const need = this.length + add;
    if (need <= this.data.length) return this.data;
    let next = this.data.length || 4096;
    while (next < need) next *= 2;
    const grown = new Float32Array(next);
    grown.set(this.data.subarray(0, this.length));
    this.data = grown;
    return grown;
  }
  push() {
    const n = arguments.length;
    const d = this.ensure(n);
    const o = this.length;
    for (let i = 0; i < n; i++) d[o + i] = arguments[i];
    this.length = o + n;
    return this.length;
  }
  push6(a0, a1, a2, a3, a4, a5) {
    const d = this.ensure(6);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2;
    d[o + 3] = a3; d[o + 4] = a4; d[o + 5] = a5;
    this.length = o + 6;
  }
  push9(a0, a1, a2, a3, a4, a5, a6, a7, a8) {
    const d = this.ensure(9);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2;
    d[o + 3] = a3; d[o + 4] = a4; d[o + 5] = a5;
    d[o + 6] = a6; d[o + 7] = a7; d[o + 8] = a8;
    this.length = o + 9;
  }
  push12(a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11) {
    const d = this.ensure(12);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2; d[o + 3] = a3;
    d[o + 4] = a4; d[o + 5] = a5; d[o + 6] = a6; d[o + 7] = a7;
    d[o + 8] = a8; d[o + 9] = a9; d[o + 10] = a10; d[o + 11] = a11;
    this.length = o + 12;
  }
  push18(a0, a1, a2, a3, a4, a5, a6, a7, a8, b0, b1, b2, b3, b4, b5, b6, b7, b8) {
    const d = this.ensure(18);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2;
    d[o + 3] = a3; d[o + 4] = a4; d[o + 5] = a5;
    d[o + 6] = a6; d[o + 7] = a7; d[o + 8] = a8;
    d[o + 9] = b0; d[o + 10] = b1; d[o + 11] = b2;
    d[o + 12] = b3; d[o + 13] = b4; d[o + 14] = b5;
    d[o + 15] = b6; d[o + 16] = b7; d[o + 17] = b8;
    this.length = o + 18;
  }
  fillRepeat(val, count) {
    if (count <= 0) return;
    const d = this.ensure(count);
    d.fill(val, this.length, this.length + count);
    this.length += count;
  }
  reset() {
    this.length = 0;
  }
  release() {
    this.length = 0;
    this.data = new Float32Array(0);
  }
}

class Uint8ColorList {
  constructor(initialCap = 4096) {
    this.data = new Uint8Array(initialCap);
    this.length = 0;
    this.isUint8ColorList = true;
  }
  ensure(add) {
    const need = this.length + add;
    if (need <= this.data.length) return this.data;
    let next = this.data.length || 4096;
    while (next < need) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.data.subarray(0, this.length));
    this.data = grown;
    return grown;
  }
  push() {
    const n = arguments.length;
    const d = this.ensure(n);
    const o = this.length;
    for (let i = 0; i < n; i++) {
      const c = Math.round(arguments[i] * 255);
      d[o + i] = c < 0 ? 0 : c > 255 ? 255 : c;
    }
    this.length = o + n;
    return this.length;
  }
  fillRgbU8(rU, gU, bU, floatCount) {
    if (floatCount <= 0) return;
    const d = this.ensure(floatCount);
    let o = this.length;
    const end = o + floatCount;
    const end12 = end - 12;
    while (o <= end12) {
      d[o] = rU; d[o + 1] = gU; d[o + 2] = bU;
      d[o + 3] = rU; d[o + 4] = gU; d[o + 5] = bU;
      d[o + 6] = rU; d[o + 7] = gU; d[o + 8] = bU;
      d[o + 9] = rU; d[o + 10] = gU; d[o + 11] = bU;
      o += 12;
    }
    while (o < end) {
      d[o] = rU; d[o + 1] = gU; d[o + 2] = bU;
      o += 3;
    }
    this.length = end;
  }
  push18U8(a0, a1, a2, a3, a4, a5, a6, a7, a8, b0, b1, b2, b3, b4, b5, b6, b7, b8) {
    const d = this.ensure(18);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2;
    d[o + 3] = a3; d[o + 4] = a4; d[o + 5] = a5;
    d[o + 6] = a6; d[o + 7] = a7; d[o + 8] = a8;
    d[o + 9] = b0; d[o + 10] = b1; d[o + 11] = b2;
    d[o + 12] = b3; d[o + 13] = b4; d[o + 14] = b5;
    d[o + 15] = b6; d[o + 16] = b7; d[o + 17] = b8;
    this.length = o + 18;
  }
  push9U8(a0, a1, a2, a3, a4, a5, a6, a7, a8) {
    const d = this.ensure(9);
    const o = this.length;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2;
    d[o + 3] = a3; d[o + 4] = a4; d[o + 5] = a5;
    d[o + 6] = a6; d[o + 7] = a7; d[o + 8] = a8;
    this.length = o + 9;
  }
  reset() {
    this.length = 0;
  }
  release() {
    this.length = 0;
    this.data = new Uint8Array(0);
  }
}

function createEmptyBuckets({ includeOutlines = true } = {}) {
  return {
    primary: { pos: new Float32List(65536), col: new Uint8ColorList(65536) },
    secondary: { pos: new Float32List(131072), col: new Uint8ColorList(131072) },
    roof: { pos: new Float32List(32768), col: new Uint8ColorList(32768) },
    glass: { pos: new Float32List(65536), col: new Uint8ColorList(65536), base: new Float32List(32768) },
    signage: { pos: new Float32List(16384), col: new Uint8ColorList(16384) },
    signText: { pos: new Float32List(8192), uv: new Float32List(8192) },
    verticalSign: { pos: new Float32List(4096), uv: new Float32List(4096) },
    rooftopSign: { pos: new Float32List(4096), uv: new Float32List(4096) },
    shopGlass: { pos: new Float32List(16384), col: new Uint8ColorList(16384), base: new Float32List(8192) },
    lod: { pos: new Float32List(32768), col: new Uint8ColorList(32768) },
    outlines: includeOutlines ? new Float32List(32768) : null,
  };
}

function resetBuckets(b) {
  b.primary.pos.reset(); b.primary.col.reset();
  b.secondary.pos.reset(); b.secondary.col.reset();
  b.roof.pos.reset(); b.roof.col.reset();
  b.glass.pos.reset(); b.glass.col.reset(); b.glass.base.reset();
  b.signage.pos.reset(); b.signage.col.reset();
  b.signText.pos.reset(); b.signText.uv.reset();
  b.verticalSign.pos.reset(); b.verticalSign.uv.reset();
  b.rooftopSign.pos.reset(); b.rooftopSign.uv.reset();
  b.shopGlass.pos.reset(); b.shopGlass.col.reset(); b.shopGlass.base.reset();
  b.lod.pos.reset(); b.lod.col.reset();
  if (b.outlines) b.outlines.reset();
}

function releaseBuckets(b) {
  b.primary.pos.release(); b.primary.col.release();
  b.secondary.pos.release(); b.secondary.col.release();
  b.roof.pos.release(); b.roof.col.release();
  b.glass.pos.release(); b.glass.col.release(); b.glass.base.release();
  b.signage.pos.release(); b.signage.col.release();
  b.signText.pos.release(); b.signText.uv.release();
  b.verticalSign.pos.release(); b.verticalSign.uv.release();
  b.rooftopSign.pos.release(); b.rooftopSign.uv.release();
  b.shopGlass.pos.release(); b.shopGlass.col.release(); b.shopGlass.base.release();
  b.lod.pos.release(); b.lod.col.release();
  if (b.outlines) b.outlines.release();
}

function encodeColU8(v) {
  const c = Math.round(v * 255);
  return c < 0 ? 0 : c > 255 ? 255 : c;
}

function initBuildingsBuildState(geometryData, mapCtx, roadShared, materialLib, opts = {}) {
  ROOF_SETS.delete(mapCtx);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const isMobileLite =
    typeof opts?.mobileLite === 'boolean' ? opts.mobileLite : opts?.qualityTier === 'mobile';
  const group = new THREE.Group();
  group.name = 'ProceduralBuildingsLayer';

  const rawBuildings = (geometryData && geometryData.buildings) || [];
  const groundFootprint = roadShared ? roadShared.groundFootprint : null;
  const elevatedIndex = buildElevatedAvoidanceIndex(geometryData, roadShared, mapCtx);

  const tilePlans = new Map();
  const archetypeTotals = {
    [BUILDING_ARCHETYPES.MODERN_OFFICE]: 0,
    [BUILDING_ARCHETYPES.COMMERCIAL_MALL]: 0,
    [BUILDING_ARCHETYPES.RIVERVIEW_MODERN]: 0,
    [BUILDING_ARCHETYPES.HIGHRISE_RES]: 0,
    [BUILDING_ARCHETYPES.QILOU_ARCADE]: 0,
    [BUILDING_ARCHETYPES.COURTYARD_MIDRISE]: 0,
  };
  const districtTotals = {};
  const roofStyleTotals = {};
  const paletteTotals = {};
  const landmarkByZone = {};

  const counters = {
    outsidePlinth: 0,
    degenerate: 0,
    excludedLandmark: 0,
    excludedRiver: 0,
    excludedRoad: 0,
    excludedViaduct: 0,
    renderedBuildings: 0,
    totalTriangles: 0,
    totalOutlineSegs: 0,
    totalMeshes: 0,
  };

  return {
    t0,
    group,
    rawBuildings,
    groundFootprint,
    elevatedIndex,
    mapCtx,
    materialLib,
    tilePlans,
    tileSize: opts.baked ? BUILDING_TILE_SIZE : LIVE_TILE_SIZE,
    emitTile: opts.emitTile || null,
    builtTiles: 0,
    archetypeTotals,
    districtTotals,
    roofStyleTotals,
    paletteTotals,
    landmarkByZone,
    counters,
    renderedBuildingIndices: new Set(),
    renderedBuildingsForNightLights: [],
    isMobileLite,
    emitCtx: {
      mapCtx,
      roadFootprint: groundFootprint,
      bounds: PLINTH_BOUNDS,
      mobileLite: isMobileLite,
    },
    workBuckets: createEmptyBuckets({ includeOutlines: !isMobileLite }),
    workInstances: { rooftopBoxes: [], waterTanks: [], acUnits: [] },
  };
}

function planSingleRawBuilding(st, idx) {
  const {
    rawBuildings,
    groundFootprint,
    elevatedIndex,
    mapCtx,
    tilePlans,
    archetypeTotals,
    districtTotals,
    roofStyleTotals,
    paletteTotals,
    landmarkByZone,
    counters,
  } = st;
  const raw = rawBuildings[idx];
  if (!raw || !Array.isArray(raw.ring) || raw.ring.length < 3) {
    counters.degenerate++;
    return;
  }

  if (raw.facade === 'wuxing-balconies') return;
  const rawHeight = Number(raw.height);
  if (!Number.isFinite(rawHeight) || rawHeight < MIN_BUILDING_HEIGHT) {
    counters.degenerate++;
    return;
  }

  // 1. 轮廓清洗 + 统一绕向为从 +Y 俯视逆时针（signedAreaXZ < 0，确保全城零反面法线）
  const ring = cleanAndNormalizeRing(raw.ring);
  if (!ring) {
    counters.degenerate++;
    return;
  }

  // 2. 底座边界严格校验（任意顶点均不得超出 PLINTH_BOUNDS 内缩 6m 范围）
  for (let i = 0; i < ring.length; i++) {
    if (!isInsidePlinth(ring[i][0], ring[i][1], PLINTH_INSET_MARGIN)) {
      counters.outsidePlinth++;
      return;
    }
  }

  // 3. 面积与质心计算
  const metrics = computeRingMetrics(ring);
  if (!metrics || metrics.area < MIN_FOOTPRINT_AREA) {
    counters.degenerate++;
    return;
  }
  const { cx, cz, area } = metrics;

  // 4. 阶段 4 核心地标排斥区过滤
  const exclZone = isInsideLandmarkExclusion(cx, cz, ring);
  if (exclZone) {
    counters.excludedLandmark++;
    const zKey = typeof exclZone === 'string' ? exclZone : 'landmark';
    landmarkByZone[zKey] = (landmarkByZone[zKey] || 0) + 1;
    return;
  }

  // 5. 柳江主河道过滤（质心或任意角点落水即剔除）
  if (isFootprintInRiver(ring, cx, cz, mapCtx)) {
    counters.excludedRiver++;
    return;
  }

  // 6. 地面机动车道与立体高架/跨溪桥/跨江桥引道避让过滤（零挡路、零穿高架）
  const overlapReason = checkRoadAndViaductOverlap(ring, cx, cz, groundFootprint, elevatedIndex);
  if (overlapReason === 'road') {
    counters.excludedRoad++;
    return;
  }
  if (overlapReason === 'viaduct') {
    counters.excludedViaduct++;
    return;
  }

  // 7. 动态地形耦合采样（覆盖角点、长边采样点、质心及地形网格对角三角面，彻底杜绝坡地悬空或埋没）
  const terrainSpan = sampleBuildingTerrain(ring, cx, cz, mapCtx);
  const { minGroundY, maxGroundY, avgGroundY } = terrainSpan;
  if (!Number.isFinite(minGroundY) || !Number.isFinite(maxGroundY)) {
    counters.degenerate++;
    return;
  }
  const slopeDelta = maxGroundY - minGroundY;
  const baseY = slopeDelta > 1.2 ? Math.max(avgGroundY, maxGroundY - 0.6) : avgGroundY;

  // 8. 临街属性查询 + 分区真实高度与 8 色系 × 6 建筑类型档案解析
  const roadInfo = findNearestRoadInfo(cx, cz, groundFootprint, 28);
  const height = resolveEffectiveUrbanHeight(raw, cx, cz, area, roadInfo.rank);
  let profile = pickBuildingVisualProfile(cx, cz, area, height, roadInfo.rank);
  const roofHex = SURVEY_ROOF_COLOURS[raw.roofTone];
  if (roofHex) profile.palette = { ...profile.palette, roofHex };
  profile = applyCoreAxisProfileOverride(profile, raw, idx, cx, cz, area, height);
  profile = applyHedongProfileOverride(profile, raw, idx, cx, cz, area, height);
  profile = applyLiunanProfileOverride(profile, raw, idx, cx, cz, area, height);
  profile = applyLiubeiProfileOverride(profile, raw, idx, cx, cz, area, height);
  profile = applyYufengProfileOverride(profile, raw, idx, cx, cz, area, height);
  if (profile.archetype === BUILDING_ARCHETYPES.HIGHRISE_RES) {
    profile = riverHomeProfile(profile, cx, cz, height);
  }
  const cls = profile.archetype;

  // 规范化可选内庭院孔洞（反绕向 CW）
  let holes = null;
  if (Array.isArray(raw.holes) && raw.holes.length > 0) {
    const cleanedHoles = [];
    for (const h of raw.holes) {
      const ch = cleanAndNormalizeRing(h);
      if (ch) {
        ch.reverse();
        cleanedHoles.push(ch);
      }
    }
    if (cleanedHoles.length > 0) holes = cleanedHoles;
  }

  const building = {
    id: idx,
    ring,
    _ringNormalized: true,
    holes,
    cx,
    cz,
    area,
    height,
    baseY,
    minGroundY,
    maxGroundY,
    zone: raw.zone || 'context',
    streetDist: roadInfo.dist,
    streetRank: roadInfo.rank,
    streetDir: roadInfo.dir,
  };

  archetypeTotals[cls] = (archetypeTotals[cls] || 0) + 1;
  districtTotals[profile.district] = (districtTotals[profile.district] || 0) + 1;
  roofStyleTotals[profile.roofStyle] = (roofStyleTotals[profile.roofStyle] || 0) + 1;
  paletteTotals[profile.palette.id] = (paletteTotals[profile.palette.id] || 0) + 1;

  const tx = Math.floor((cx - PLINTH_BOUNDS.minX) / st.tileSize);
  const tz = Math.floor((cz - PLINTH_BOUNDS.minZ) / st.tileSize);
  const tileKey = `${tx}_${tz}`;
  let plan = tilePlans.get(tileKey);
  if (!plan) {
    plan = { tx, tz, buildingCount: 0, archetypes: {}, items: [] };
    tilePlans.set(tileKey, plan);
  }
  plan.items.push({ building, profile, cls });
  plan.buildingCount++;
  plan.archetypes[cls] = (plan.archetypes[cls] || 0) + 1;
  counters.renderedBuildings++;
}

function emitTileItem(st, item) {
  const {
    emitCtx,
    renderedBuildingIndices,
    renderedBuildingsForNightLights,
    workBuckets,
    workInstances,
  } = st;
  const { building, profile, cls } = item;
  // 手机轻量档：中心城区之外只生成远景体块（FarLOD），不生成整栋楼的门窗/阳台/招牌/屋顶细节网格；
  // 中心城区仍保留完整立面，约省下外围大半建筑几何体量，避免 WebView 启动期 ArrayBuffer 分配失败。
  if (st.isMobileLite) {
    const ddx = building.cx + 280;
    const ddz = building.cz + 120;
    if (ddx * ddx + ddz * ddz > 1350 * 1350) {
      const y0 = building.baseY;
      const roofline = y0 + building.height + 0.9;
      emitFarLodPrism(workBuckets.lod, building.ring, y0, roofline, profile.palette);
      renderedBuildingIndices.add(building.id);
      renderedBuildingsForNightLights.push({
        id: building.id,
        ring: building.ring,
        cx: building.cx,
        cz: building.cz,
        area: building.area,
        height: building.height,
        baseY: y0,
        roofY: y0 + building.height + 1.0,
        cls,
        district: profile.district,
      });
      return;
    }
  }
  const emitted = emitBuilding3D(building, profile, workBuckets, workInstances, emitCtx);
  let accentRoofY = null;
  if (emitted) {
    accentRoofY = emitCoreAxisSignatureAccent(building, profile, workBuckets, emitted);
    const hedongRoofY = emitHedongSignatureAccent(building, profile, workBuckets, emitted);
    if (Number.isFinite(hedongRoofY)) {
      accentRoofY = Number.isFinite(accentRoofY) ? Math.max(accentRoofY, hedongRoofY) : hedongRoofY;
    }
    const liunanRoofY = emitLiunanSignatureAccent(building, profile, workBuckets, emitted);
    if (Number.isFinite(liunanRoofY)) {
      accentRoofY = Number.isFinite(accentRoofY) ? Math.max(accentRoofY, liunanRoofY) : liunanRoofY;
    }
    const liubeiRoofY = emitLiubeiSignatureAccent(building, profile, workBuckets, emitted);
    if (Number.isFinite(liubeiRoofY)) {
      accentRoofY = Number.isFinite(accentRoofY) ? Math.max(accentRoofY, liubeiRoofY) : liubeiRoofY;
    }
    const yufengRoofY = emitYufengSignatureAccent(building, profile, workBuckets, emitted);
    if (Number.isFinite(yufengRoofY)) {
      accentRoofY = Number.isFinite(accentRoofY) ? Math.max(accentRoofY, yufengRoofY) : yufengRoofY;
    }
    emitFarLodPrism(workBuckets.lod, building.ring, emitted.baseY, emitted.baseY + building.height + 0.9, profile.palette);
    renderedBuildingIndices.add(building.id);
  }

  // 记录实际渲染的每栋建筑精确顶标高供 LiuzhouNightLightsLayer 1:1 严格对齐
  if (!emitted?.skipNightContour) {
    const slopeSpan = Math.max(0, building.maxGroundY - building.minGroundY);
    const groundFloorY = emitted ? emitted.baseY : slopeSpan > 1.6 ? Math.max(building.baseY, building.maxGroundY - 0.55) : building.baseY;
    const baseRoofTopY = emitted ? emitted.roofTopY : groundFloorY + building.height + 1.0;
    const roofTopY = Number.isFinite(accentRoofY) ? Math.max(baseRoofTopY, accentRoofY) : baseRoofTopY;
    const contourRing =
      Array.isArray(emitted?.roofContourRing) && emitted.roofContourRing.length >= 3
        ? emitted.roofContourRing
        : building.ring;
    renderedBuildingsForNightLights.push({
      id: building.id,
      ring: contourRing,
      cx: building.cx,
      cz: building.cz,
      area: building.area,
      height: building.height,
      baseY: groundFloorY,
      roofY: roofTopY,
      cls,
      district: profile.district,
    });
  }
}

function finalizeSingleTileMeshes(st, plan) {
  const { group, materialLib, counters, workBuckets: b, workInstances } = st;
  if (!st.isMobileLite) bakeRooftopInstancesIntoBuckets(workInstances, b);

  const layers = {};
  function pack(key, options) {
    const position = b[key]?.pos;
    if (!position || position.length < 9) return;
    const layer = packBuildingSurface(position,options);
    if (!layer) return;
    layers[key] = layer;
    // 原来的统计只计入近景三角形与单独的轮廓线。
    if (key !== 'lod') {
      counters.totalTriangles += position.length / 9;
      counters.totalMeshes++;
    }
  }
  for (const key of ['primary','secondary','roof','glass','signage','lod']) {
    const bucket=b[key];
    const options={colArr:bucket.col};
    if (key==='glass') {
      const n=bucket.pos.length/3;
      options.baseArr=bucket.base?.length===n?bucket.base:new Float32Array(n);
    }
    pack(key,options);
  }
  if (b.shopGlass.base.length===b.shopGlass.pos.length/3) {
    pack('shopGlass',{colArr:b.shopGlass.col,baseArr:b.shopGlass.base});
  }
  for (const key of ['signText','verticalSign','rooftopSign']) {
    if (key==='signText' || b[key].uv.length===b[key].pos.length/3*2) pack(key,{uvArr:b[key].uv});
  }
  if (!st.isMobileLite && b.outlines?.length>=6) {
    layers.outlines={position:b.outlines.data.slice(0,b.outlines.length)};
    counters.totalOutlineSegs+=b.outlines.length/6;
    counters.totalMeshes++;
  }
  if (!Object.keys(layers).length) return;
  const {tx,tz,buildingCount,archetypes}=plan;
  const mobileFarLodOnly = st.isMobileLite && Object.keys(layers).length === 1 && Boolean(layers.lod);
  const tile={info:{isBuildingTile:true,tx,tz,buildingCount,archetypes,mobileFarLodOnly},layers};
  st.builtTiles++;
  if(st.emitTile)st.emitTile(tile);
  else attachBuildingTile(group,materialLib,tile);
}

function buildSingleTileFromPlan(st, plan) {
  resetBuckets(st.workBuckets);
  st.workInstances.rooftopBoxes.length = 0;
  st.workInstances.waterTanks.length = 0;
  st.workInstances.acUnits.length = 0;

  const items = plan.items;
  for (let i = 0; i < items.length; i++) {
    emitTileItem(st, items[i]);
  }
  items.length = 0;
  finalizeSingleTileMeshes(st, plan);
}

async function buildSingleTileFromPlanAsync(st, plan, maybeYield) {
  resetBuckets(st.workBuckets);
  st.workInstances.rooftopBoxes.length = 0;
  st.workInstances.waterTanks.length = 0;
  st.workInstances.acUnits.length = 0;

  const items = plan.items;
  for (let i = 0; i < items.length; i++) {
    emitTileItem(st, items[i]);
    if ((i & 63) === 63) {
      await maybeYield(45);
    }
  }
  items.length = 0;
  await maybeYield(45);
  finalizeSingleTileMeshes(st, plan);
}

function finalizeBuildingsLayer(st) {
  // 清空并释放复用临时数组与单遍打包暂存缓冲，确保零常驻临时堆内存
  releaseBuckets(st.workBuckets);
  releaseCompactScratch();
  _nearestRoadVisited = null;
  _nearestRoadStamp = 1;
  resetBuildingDetailCaches();
  st.workInstances.rooftopBoxes.length = 0;
  st.workInstances.waterTanks.length = 0;
  st.workInstances.acUnits.length = 0;
  st.tilePlans.clear();

  const { group, mapCtx, counters, renderedBuildingIndices, renderedBuildingsForNightLights } = st;
  if (mapCtx) {
    renderedBuildingsForNightLights.sort(blockOrder);
    finishBalconies(mapCtx);
    mapCtx.renderedBuildingsForNightLights = renderedBuildingsForNightLights;
    mapCtx.renderedBuildingIndices = renderedBuildingIndices;
  }
  group.userData.renderedBuildingIndices = renderedBuildingIndices;

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  group.userData.stats = {
    totalRaw: st.rawBuildings.length,
    renderedBuildings: counters.renderedBuildings,
    renderedBuildingIndexCount: renderedBuildingIndices.size,
    tileCount: st.builtTiles,
    tileSize: st.tileSize,
    meshCount: counters.totalMeshes,
    triangles: Math.round(counters.totalTriangles),
    outlineSegments: Math.round(counters.totalOutlineSegs),
    archetypes: st.archetypeTotals,
    districts: st.districtTotals,
    roofStyles: st.roofStyleTotals,
    palettes: st.paletteTotals,
    excluded: {
      outsidePlinth: counters.outsidePlinth,
      degenerate: counters.degenerate,
      landmark: counters.excludedLandmark,
      landmarkByZone: st.landmarkByZone,
      river: counters.excludedRiver,
      road: counters.excludedRoad,
      viaduct: counters.excludedViaduct,
    },
    buildTimeMs: Number((t1 - st.t0).toFixed(1)),
    mobileLite: Boolean(st.isMobileLite),
  };

  return st.emitTile ? group : bindBuildingLights(group);
}

export function createProceduralBuildingsLayer(geometryData, mapCtx, roadShared, materialLib, opts = {}) {
  const st = initBuildingsBuildState(geometryData, mapCtx, roadShared, materialLib, opts);
  const totalRaw = st.rawBuildings.length;
  for (let idx = 0; idx < totalRaw; idx++) {
    planSingleRawBuilding(st, idx);
  }
  const plans = [...st.tilePlans.values()].sort((a, b) => a.tx - b.tx || a.tz - b.tz);
  for (let ti = 0; ti < plans.length; ti++) {
    buildSingleTileFromPlan(st, plans[ti]);
  }
  return finalizeBuildingsLayer(st);
}

/**
 * 异步分帧构建版本（零主线程长卡顿）：
 * - 分块规划与逐瓦片构建之间每隔 ~60ms 主动让出主线程，杜绝 4.5s 启动卡顿与定时器断档；
 * - 流式逐瓦片构建并复用缓冲，峰值临时 JS 堆降低 100×，彻底根除 Chrome 刷新 OOM；
 * - 同步 `createProceduralBuildingsLayer` 保持 100% 向后兼容。
 */
export async function createProceduralBuildingsLayerAsync(
  geometryData,
  mapCtx,
  roadShared,
  materialLib,
  { yieldIfNeeded = null, onProgress = null, qualityTier = null, mobileLite = null } = {}
) {
  let lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maybeYield = async (budgetMs = 60) => {
    if (typeof yieldIfNeeded === 'function') {
      await yieldIfNeeded(budgetMs);
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastYield >= budgetMs) {
      await new Promise((r) => setTimeout(r, 0));
      lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }
  };

  const st = initBuildingsBuildState(geometryData, mapCtx, roadShared, materialLib, { qualityTier, mobileLite });
  const totalRaw = st.rawBuildings.length;
  for (let idx = 0; idx < totalRaw; idx++) {
    planSingleRawBuilding(st, idx);
    if ((idx & 255) === 255) {
      if (typeof onProgress === 'function') onProgress((idx + 1) / Math.max(1, totalRaw) * 0.35);
      await maybeYield(45);
    }
  }
  await maybeYield(45);

  const plans = [...st.tilePlans.values()].sort((a, b) => a.tx - b.tx || a.tz - b.tz);
  const totalPlans = plans.length;
  for (let ti = 0; ti < totalPlans; ti++) {
    await buildSingleTileFromPlanAsync(st, plans[ti], maybeYield);
    if (typeof onProgress === 'function') {
      onProgress(0.35 + ((ti + 1) / Math.max(1, totalPlans)) * 0.65);
    }
    await maybeYield(45);
  }
  return finalizeBuildingsLayer(st);
}

/* ============================================================================
 * 1. 轮廓清洗、绕向归一化与几何度量
 * ============================================================================ */

function signedAreaXZ(ring) {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

/* 远景体块：外墙（主色与玻璃色混合，下深上浅）+ 平屋顶，每栋约 2×边数 + 屋顶三角面 */
const _lc = new THREE.Color();
const _lg = new THREE.Color();
const _lodWallTop = new THREE.Color();
const _lodWallBot = new THREE.Color();
const _lodRoofC = new THREE.Color();
function emitFarLodPrism(bucket, ring, y0, y1, pal) {
  if (!bucket || !ring || ring.length < 3 || !(y1 > y0)) return;
  const primary = (pal && pal.primaryHex) ?? 0xe8e4dc;
  const glass = (pal && pal.glassHex) ?? 0x6aa8db;
  const roof = (pal && pal.roofHex) ?? 0xd6d2c8;
  _lc.setHex(primary);
  _lg.setHex(glass);
  _lodWallTop.copy(_lc).lerp(_lg, 0.38);
  _lodWallBot.copy(_lodWallTop).multiplyScalar(0.82);
  _lodRoofC.setHex(roof);
  const wtr = encodeColU8(_lodWallTop.r), wtg = encodeColU8(_lodWallTop.g), wtb = encodeColU8(_lodWallTop.b);
  const wbr = encodeColU8(_lodWallBot.r), wbg = encodeColU8(_lodWallBot.g), wbb = encodeColU8(_lodWallBot.b);
  const rr = encodeColU8(_lodRoofC.r), rg = encodeColU8(_lodRoofC.g), rb = encodeColU8(_lodRoofC.b);
  const n = ring.length;
  // 判断绕向：取第一条边的 (-dz, dx) 法线，若指向多边形内部则整体反向
  let flip = false;
  {
    const ax = ring[0][0], az = ring[0][1];
    const bx = ring[1][0], bz = ring[1][1];
    const dx = bx - ax;
    const dz = bz - az;
    const L = Math.sqrt(dx * dx + dz * dz) || 1;
    const mx = (ax + bx) * 0.5 - (dz / L) * 0.3;
    const mz = (az + bz) * 0.5 + (dx / L) * 0.3;
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[i][0], zi = ring[i][1];
      const xj = ring[j][0], zj = ring[j][1];
      if (zi > mz !== zj > mz && mx < ((xj - xi) * (mz - zi)) / (zj - zi + 1e-9) + xi) inside = !inside;
    }
    flip = inside;
  }
  const P = bucket.pos;
  const C = bucket.col;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const ax = a[0], az = a[1];
    const bx = b[0], bz = b[1];
    if (!flip) {
      P.push18(
        ax, y0, az, bx, y0, bz, bx, y1, bz,
        ax, y0, az, bx, y1, bz, ax, y1, az
      );
      C.push18U8(
        wbr, wbg, wbb, wbr, wbg, wbb, wtr, wtg, wtb,
        wbr, wbg, wbb, wtr, wtg, wtb, wtr, wtg, wtb
      );
    } else {
      P.push18(
        ax, y0, az, bx, y1, bz, bx, y0, bz,
        ax, y0, az, ax, y1, az, bx, y1, bz
      );
      C.push18U8(
        wbr, wbg, wbb, wtr, wtg, wtb, wbr, wbg, wbb,
        wbr, wbg, wbb, wtr, wtg, wtb, wtr, wtg, wtb
      );
    }
  }
  if (n === 3) {
    const a = ring[0], b = ring[1], c = ring[2];
    const cy = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    if (cy >= 0) {
      P.push9(a[0], y1, a[1], b[0], y1, b[1], c[0], y1, c[1]);
    } else {
      P.push9(a[0], y1, a[1], c[0], y1, c[1], b[0], y1, b[1]);
    }
    C.push9U8(rr, rg, rb, rr, rg, rb, rr, rg, rb);
    return;
  }
  const contour = new Array(n);
  for (let i = 0; i < n; i++) contour[i] = new THREE.Vector2(ring[i][0], ring[i][1]);
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, []);
  } catch (err) {
    faces = [];
  }
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const a = ring[f[0]];
    const b = ring[f[1]];
    const c = ring[f[2]];
    const cy = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    if (cy >= 0) {
      P.push9(a[0], y1, a[1], b[0], y1, b[1], c[0], y1, c[1]);
    } else {
      P.push9(a[0], y1, a[1], c[0], y1, c[1], b[0], y1, b[1]);
    }
    C.push9U8(rr, rg, rb, rr, rg, rb, rr, rg, rb);
  }
}

function cleanAndNormalizeRing(rawRing) {
  const pts = [];
  const minDistSq = 0.12 * 0.12;
  for (let i = 0; i < rawRing.length; i++) {
    const p = rawRing[i];
    if (!p || p.length < 2) continue;
    const x = Number(p[0]);
    const z = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const len = pts.length;
    if (len === 0) {
      pts.push([x, z]);
    } else {
      const prev = pts[len - 1];
      const dx = x - prev[0];
      const dz = z - prev[1];
      if (dx * dx + dz * dz > minDistSq) {
        pts.push([x, z]);
      }
    }
  }
  while (pts.length > 1) {
    const dx = pts[0][0] - pts[pts.length - 1][0];
    const dz = pts[0][1] - pts[pts.length - 1][1];
    if (dx * dx + dz * dz <= minDistSq) pts.pop();
    else break;
  }
  if (pts.length < 3) return null;

  const sArea = signedAreaXZ(pts);
  if (Math.abs(sArea) < 1e-3) return null;

  // 严格保证从 +Y 俯视逆时针（sum(x_i*z_{i+1} - x_{i+1}*z_i) < 0）
  if (sArea > 0) {
    pts.reverse();
  }
  // 清除 GIS 直线墙上的严格共线冗余顶点（垂直偏离 <0.05m 且夹角 <2.5°）
  if (pts.length > 4) {
    const simp = [];
    const m = pts.length;
    for (let i = 0; i < m; i++) {
      const prev = pts[(i - 1 + m) % m];
      const curr = pts[i];
      const next = pts[(i + 1) % m];
      const ax = curr[0] - prev[0];
      const az = curr[1] - prev[1];
      const bx = next[0] - curr[0];
      const bz = next[1] - curr[1];
      const la = Math.sqrt(ax * ax + az * az);
      const lb = Math.sqrt(bx * bx + bz * bz);
      if (la > 1e-4 && lb > 1e-4) {
        const dot = (ax * bx + az * bz) / (la * lb);
        if (dot > 0.999) {
          const cx = next[0] - prev[0];
          const cz = next[1] - prev[1];
          const lc = Math.sqrt(cx * cx + cz * cz);
          const perp = lc > 1e-4 ? Math.abs(ax * cz - az * cx) / lc : 0;
          if (perp < 0.05) continue;
        }
      }
      simp.push(curr);
    }
    if (simp.length >= 3 && Math.abs(signedAreaXZ(simp)) >= 1e-3) {
      return simp;
    }
  }
  return pts;
}

export function computeRingMetrics(ring) {
  const n = ring.length;
  let twiceArea = 0;
  let cxSum = 0;
  let czSum = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    const cross = x0 * z1 - x1 * z0;
    twiceArea += cross;
    cxSum += (x0 + x1) * cross;
    czSum += (z0 + z1) * cross;
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (z0 < minZ) minZ = z0;
    if (z0 > maxZ) maxZ = z0;
  }

  const area = Math.abs(twiceArea) * 0.5;
  if (area < 1e-3) return null;

  let cx = cxSum / (3 * twiceArea);
  let cz = czSum / (3 * twiceArea);
  if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
    cx = (minX + maxX) * 0.5;
    cz = (minZ + maxZ) * 0.5;
  }
  return { cx, cz, area, minX, maxX, minZ, maxZ };
}

/* ============================================================================
 * 2. 水系、地面路网与高架/跨江桥避让索引
 * ============================================================================ */

function isFootprintInRiver(ring, cx, cz, mapCtx) {
  if (!mapCtx || typeof mapCtx.isInRiver !== 'function') return false;
  if (mapCtx.isInRiver(cx, cz)) return true;
  for (let i = 0; i < ring.length; i++) {
    if (mapCtx.isInRiver(ring[i][0], ring[i][1])) return true;
  }
  return false;
}

function buildElevatedAvoidanceIndex(geometryData, roadShared, mapCtx) {
  const cellSize = 24;
  const invCellSize = 1 / cellSize;
  const grid = new Map();
  const segments = [];

  function addPolyline(path, halfW) {
    if (!path || path.length < 2) return;
    for (let i = 0; i + 1 < path.length; i++) {
      const ax = path[i][0];
      const az = path[i][1];
      const bx = path[i + 1][0];
      const bz = path[i + 1][1];
      const dx = bx - ax;
      const dz = bz - az;
      if (dx * dx + dz * dz < 0.0225) continue;
      if (!isInsidePlinth(ax, az, 80) && !isInsidePlinth(bx, bz, 80)) continue;

      const pad = halfW + 4;
      const seg = {
        ax, az, bx, bz, halfW,
        minX: Math.min(ax, bx) - pad,
        maxX: Math.max(ax, bx) + pad,
        minZ: Math.min(az, bz) - pad,
        maxZ: Math.max(az, bz) + pad,
      };
      const id = segments.length;
      segments.push(seg);

      const gx0 = Math.floor(seg.minX * invCellSize);
      const gx1 = Math.floor(seg.maxX * invCellSize);
      const gz0 = Math.floor(seg.minZ * invCellSize);
      const gz1 = Math.floor(seg.maxZ * invCellSize);
      for (let gx = gx0; gx <= gx1; gx++) {
        const keyBase = (gx + 32768) * 65536;
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = keyBase + (gz + 32768);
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

  if (roadShared) {
    for (const item of roadShared.viaductCandidates || []) {
      if (!item || !item.road) continue;
      const w = clampRoadWidth(item.road.width, item.road.kind);
      addPolyline(item.road.path, w * 0.5 + 0.9);
    }
    for (const item of roadShared.creekBridges || []) {
      if (!item || !item.road) continue;
      const w = clampRoadWidth(item.road.width, item.road.kind);
      addPolyline(item.road.path, w * 0.5 + 0.7);
    }
    for (const run of roadShared.approachRuns || []) {
      if (!run || !Array.isArray(run.pts) || run.pts.length < 2) continue;
      const hw = Number.isFinite(run.halfW) ? run.halfW : 4.5;
      addPolyline(run.pts, hw + 1.1);
    }
  }

  // 同步纳入阶段 3 跨江大桥及其桥头引道，杜绝建筑侵占引桥空间
  const rawRoads = (geometryData && geometryData.roads) || [];
  for (let i = 0; i < rawRoads.length; i++) {
    const r = rawRoads[i];
    if (!r || !r.bridge || !r.path || r.path.length < 2) continue;
    const spec = ROAD_SPECS[r.kind] || ROAD_SPECS.primary;
    if (spec.rank < 1) continue;
    let touchesRiver = false;
    if (mapCtx && typeof mapCtx.isInRiver === 'function') {
      for (let k = 0; k < r.path.length; k++) {
        if (mapCtx.isInRiver(r.path[k][0], r.path[k][1])) {
          touchesRiver = true;
          break;
        }
      }
    }
    if (touchesRiver) {
      const w = clampRoadWidth(r.width, r.kind);
      addPolyline(r.path, w * 0.5 + 1.2);
    }
  }

  const hasSegments = segments.length > 0;
  const visited = new Uint32Array(segments.length);
  let stamp = 1;

  function minClearance(x, z, searchRadius = 16) {
    if (!hasSegments) return Infinity;
    stamp++;
    if (stamp === 0xffffffff) {
      visited.fill(0);
      stamp = 1;
    }
    const gx0 = Math.floor((x - searchRadius) * invCellSize);
    const gx1 = Math.floor((x + searchRadius) * invCellSize);
    const gz0 = Math.floor((z - searchRadius) * invCellSize);
    const gz1 = Math.floor((z + searchRadius) * invCellSize);
    let minClr = searchRadius;
    for (let gx = gx0; gx <= gx1; gx++) {
      const keyBase = (gx + 32768) * 65536;
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = grid.get(keyBase + (gz + 32768));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const id = list[k];
          if (visited[id] === stamp) continue;
          visited[id] = stamp;
          const s = segments[id];
          const d = distPointToSegment(x, z, s.ax, s.az, s.bx, s.bz) - s.halfW;
          if (d < minClr) minClr = d;
        }
      }
    }
    return minClr;
  }

  return { minClearance, hasSegments };
}

function checkRoadAndViaductOverlap(ring, cx, cz, groundFootprint, elevatedIndex) {
  const checkElev = Boolean(elevatedIndex && elevatedIndex.hasSegments !== false);
  if (checkElev) {
    if (elevatedIndex.minClearance(cx, cz, 16) < ELEVATED_CENTROID_CLEARANCE) {
      return 'viaduct';
    }
  }
  if (groundFootprint) {
    if (groundFootprint.clearanceToOther(cx, cz, -1, -999, 1, 14) < ROAD_CENTROID_CLEARANCE) {
      return 'road';
    }
  }

  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const edx = b[0] - a[0];
    const edz = b[1] - a[1];
    const edgeLen = Math.sqrt(edx * edx + edz * edz);
    const steps = Math.max(1, Math.ceil(edgeLen / 2.0));
    const invSteps = 1 / steps;
    for (let s = 0; s < steps; s++) {
      const t = s * invSteps;
      const sx = a[0] + edx * t;
      const sz = a[1] + edz * t;
      if (checkElev && elevatedIndex.minClearance(sx, sz, 14) < ELEVATED_PERIMETER_CLEARANCE) {
        return 'viaduct';
      }
      if (
        groundFootprint &&
        groundFootprint.clearanceToOther(sx, sz, -1, -999, 1, 12) < ROAD_PERIMETER_PENETRATION
      ) {
        return 'road';
      }
    }
  }
  return null;
}

let _nearestRoadVisited = null;
let _nearestRoadStamp = 1;

function findNearestRoadInfo(x, z, groundFootprint, searchRadius = 28) {
  if (!groundFootprint || !groundFootprint.grid || !groundFootprint.segments) {
    return { dist: Infinity, rank: 0, dir: null };
  }
  const { grid, segments, cellSize } = groundFootprint;
  const segLen = segments.length;
  if (!_nearestRoadVisited || _nearestRoadVisited.length < segLen) {
    _nearestRoadVisited = new Uint32Array(segLen);
    _nearestRoadStamp = 1;
  }
  if (++_nearestRoadStamp === 0xffffffff) {
    _nearestRoadVisited.fill(0);
    _nearestRoadStamp = 1;
  }
  const visited = _nearestRoadVisited;
  const stamp = _nearestRoadStamp;
  const invCellSize = 1 / cellSize;
  const gx0 = Math.floor((x - searchRadius) * invCellSize);
  const gx1 = Math.floor((x + searchRadius) * invCellSize);
  const gz0 = Math.floor((z - searchRadius) * invCellSize);
  const gz1 = Math.floor((z + searchRadius) * invCellSize);

  let bestClr = searchRadius;
  let bestRank = 0;
  let bestDx = 0;
  let bestDz = 0;
  let found = false;

  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gz = gz0; gz <= gz1; gz++) {
      const list = grid.get(`${gx},${gz}`);
      if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const id = list[k];
        if (visited[id] === stamp) continue;
        visited[id] = stamp;
        const seg = segments[id];
        const dx = seg.bx - seg.ax;
        const dz = seg.bz - seg.az;
        const lenSq = dx * dx + dz * dz;
        let t = lenSq > 1e-8 ? ((x - seg.ax) * dx + (z - seg.az) * dz) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const vx = seg.ax + t * dx - x;
        const vz = seg.az + t * dz - z;
        const dSq = vx * vx + vz * vz;
        const maxD = bestClr + seg.halfW;
        if (maxD > 0 && dSq >= maxD * maxD) continue;
        const dist = Math.sqrt(dSq);
        const clr = dist - seg.halfW;
        if (clr < bestClr) {
          bestClr = clr;
          bestRank = seg.rank;
          if (dist > 1e-4) {
            bestDx = vx / dist;
            bestDz = vz / dist;
            found = true;
          }
        }
      }
    }
  }

  return {
    dist: found ? Math.max(0, bestClr) : Infinity,
    rank: found ? bestRank : 0,
    dir: found ? [bestDx, bestDz] : null,
  };
}

/* ============================================================================
 * 3. 动态地形高程采样（同步匹配 TerrainSurfaceMesh 对角三角剖分，杜绝陡坡悬空）
 * ============================================================================ */

function sampleBuildingTerrain(ring, cx, cz, mapCtx) {
  const t = mapCtx.terrain;
  const heights = t && t.heights;
  let minGroundY = Infinity;
  let maxGroundY = -Infinity;
  let sumH = 0;
  let count = 0;

  if (!heights) {
    const cH = mapCtx.sampleHeight(cx, cz);
    minGroundY = cH;
    maxGroundY = cH;
    sumH = cH;
    count = 1;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const h = mapCtx.sampleHeight(a[0], a[1]);
      if (h < minGroundY) minGroundY = h;
      if (h > maxGroundY) maxGroundY = h;
      sumH += h;
      count++;
      const edx = b[0] - a[0];
      const edz = b[1] - a[1];
      const edgeLen = Math.sqrt(edx * edx + edz * edz);
      if (edgeLen > 12) {
        const steps = Math.ceil(edgeLen / 10);
        for (let s = 1; s < steps; s++) {
          const frac = s / steps;
          const hm = mapCtx.sampleHeight(a[0] + edx * frac, a[1] + edz * frac);
          if (hm < minGroundY) minGroundY = hm;
          if (hm > maxGroundY) maxGroundY = hm;
        }
      }
    }
    return { minGroundY, maxGroundY, avgGroundY: sumH / count };
  }

  const { minX, minZ, step, nx, nz } = t;
  const invStep = 1 / step;
  const maxIx = nx - 2;
  const maxIz = nz - 2;

  const samplePt = (x, z, accumAvg) => {
    const fx = (x - minX) * invStep;
    const fz = (z - minZ) * invStep;
    let ix = Math.floor(fx);
    if (ix < 0) ix = 0;
    else if (ix > maxIx) ix = maxIx;
    let iz = Math.floor(fz);
    if (iz < 0) iz = 0;
    else if (iz > maxIz) iz = maxIz;
    let u = fx - ix;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    let v = fz - iz;
    if (v < 0) v = 0;
    else if (v > 1) v = 1;
    const i00 = iz * nx + ix;
    const h00 = heights[i00];
    const h10 = heights[i00 + 1];
    const h01 = heights[i00 + nx];
    const h11 = heights[i00 + nx + 1];
    const hBil = (h00 * (1 - u) + h10 * u) * (1 - v) + (h01 * (1 - u) + h11 * u) * v;
    const triA =
      u + v <= 1
        ? h00 + (h10 - h00) * u + (h01 - h00) * v
        : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
    const triB =
      u >= v
        ? h00 + (h10 - h00) * u + (h11 - h10) * v
        : h00 + (h11 - h01) * u + (h01 - h00) * v;
    const lo = hBil < triA ? (hBil < triB ? hBil : triB) : (triA < triB ? triA : triB);
    const hi = hBil > triA ? (hBil > triB ? hBil : triB) : (triA > triB ? triA : triB);
    if (lo < minGroundY) minGroundY = lo;
    if (hi > maxGroundY) maxGroundY = hi;
    if (accumAvg) {
      sumH += hBil;
      count++;
    }
  };

  samplePt(cx, cz, true);

  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    samplePt(a[0], a[1], true);

    const edx = b[0] - a[0];
    const edz = b[1] - a[1];
    const edgeLenSq = edx * edx + edz * edz;
    if (edgeLenSq > 144) {
      const steps = Math.ceil(Math.sqrt(edgeLenSq) / 10);
      const invSteps = 1 / steps;
      for (let s = 1; s < steps; s++) {
        const frac = s * invSteps;
        samplePt(a[0] + edx * frac, a[1] + edz * frac, false);
      }
    }
  }

  return {
    minGroundY,
    maxGroundY,
    avgGroundY: sumH / count,
  };
}

/* ============================================================================
 * 4. 屋顶实例构件轻量烘焙（零额外 Draw Call + 完整 3D 立体阴影）
 * ============================================================================ */

const _bakeColor = new THREE.Color();
const _bakeHexCache = new Map();

function getBakeLinearRgb(hex) {
  let rgb = _bakeHexCache.get(hex);
  if (!rgb) {
    _bakeColor.setHex(hex);
    rgb = [encodeColU8(_bakeColor.r), encodeColU8(_bakeColor.g), encodeColU8(_bakeColor.b)];
    _bakeHexCache.set(hex, rgb);
  }
  return rgb;
}

function bakeColored(bucket, hex, fn) {
  const pos = bucket.pos;
  const col = bucket.col;
  const start = pos.length;
  fn(pos);
  const end = pos.length;
  if (end <= start) return;
  const rgb = getBakeLinearRgb(hex);
  col.fillRgbU8(rgb[0], rgb[1], rgb[2], end - start);
}

function bakeRooftopInstancesIntoBuckets(instances, buckets) {
  if (!instances || !buckets.secondary) return;

  const boxes = instances.rooftopBoxes;
  if (boxes) {
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      bakeColored(buckets.secondary, box.colorHex ?? 0xc8c3ba, (out) => {
        pushOrientedBox(out, box.x, box.y + (box.sy || 1) * 0.5, box.z, box.sx, box.sy, box.sz, box.rotY || 0);
      });
    }
  }
  const acUnits = instances.acUnits;
  if (acUnits) {
    for (let i = 0; i < acUnits.length; i++) {
      const ac = acUnits[i];
      bakeColored(buckets.secondary, ac.colorHex ?? 0x8f99a6, (out) => {
        pushOrientedBox(out, ac.x, ac.y + (ac.sy || 1) * 0.5, ac.z, ac.sx, ac.sy, ac.sz, ac.rotY || 0);
      });
    }
  }
  const tanks = instances.waterTanks;
  if (tanks) {
    for (let i = 0; i < tanks.length; i++) {
      const tank = tanks[i];
      const h = tank.sy || 1.6;
      bakeColored(buckets.secondary, tank.colorHex ?? 0xd4dbe2, (out) => {
        pushCylinderY(out, tank.x, tank.y + h * 0.5, tank.z, (tank.sx || 1.2) * 0.5, h, 8);
      });
    }
  }
}

function pushOrientedBox(out, cx, cy, cz, sx, sy, sz, rotY) {
  if (!(sx > 0 && sy > 0 && sz > 0)) return;
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const hxc = hx * c;
  const hxs = hx * s;
  const hzc = hz * c;
  const hzs = hz * s;

  const y0 = cy - hy;
  const y1 = cy + hy;
  // 0: (-hx, -hz), 1: (+hx, -hz), 2: (+hx, +hz), 3: (-hx, +hz)
  const x0 = cx - hxc - hzs, z0 = cz + hxs - hzc;
  const x1 = cx + hxc - hzs, z1 = cz - hxs - hzc;
  const x2 = cx + hxc + hzs, z2 = cz - hxs + hzc;
  const x3 = cx - hxc + hzs, z3 = cz + hxs + hzc;

  // 严格朝外绕向（右手系 +Y 向上，CCW 朝外），零临时数组分配
  const d = out.ensure(108);
  let o = out.length;
  // +Y top (4, 7, 6, 5)
  d[o++] = x0; d[o++] = y1; d[o++] = z0; d[o++] = x3; d[o++] = y1; d[o++] = z3; d[o++] = x2; d[o++] = y1; d[o++] = z2;
  d[o++] = x0; d[o++] = y1; d[o++] = z0; d[o++] = x2; d[o++] = y1; d[o++] = z2; d[o++] = x1; d[o++] = y1; d[o++] = z1;
  // -Y bottom (0, 1, 2, 3)
  d[o++] = x0; d[o++] = y0; d[o++] = z0; d[o++] = x1; d[o++] = y0; d[o++] = z1; d[o++] = x2; d[o++] = y0; d[o++] = z2;
  d[o++] = x0; d[o++] = y0; d[o++] = z0; d[o++] = x2; d[o++] = y0; d[o++] = z2; d[o++] = x3; d[o++] = y0; d[o++] = z3;
  // +Z front (3, 2, 6, 7)
  d[o++] = x3; d[o++] = y0; d[o++] = z3; d[o++] = x2; d[o++] = y0; d[o++] = z2; d[o++] = x2; d[o++] = y1; d[o++] = z2;
  d[o++] = x3; d[o++] = y0; d[o++] = z3; d[o++] = x2; d[o++] = y1; d[o++] = z2; d[o++] = x3; d[o++] = y1; d[o++] = z3;
  // -Z back (1, 0, 4, 5)
  d[o++] = x1; d[o++] = y0; d[o++] = z1; d[o++] = x0; d[o++] = y0; d[o++] = z0; d[o++] = x0; d[o++] = y1; d[o++] = z0;
  d[o++] = x1; d[o++] = y0; d[o++] = z1; d[o++] = x0; d[o++] = y1; d[o++] = z0; d[o++] = x1; d[o++] = y1; d[o++] = z1;
  // +X right (2, 1, 5, 6)
  d[o++] = x2; d[o++] = y0; d[o++] = z2; d[o++] = x1; d[o++] = y0; d[o++] = z1; d[o++] = x1; d[o++] = y1; d[o++] = z1;
  d[o++] = x2; d[o++] = y0; d[o++] = z2; d[o++] = x1; d[o++] = y1; d[o++] = z1; d[o++] = x2; d[o++] = y1; d[o++] = z2;
  // -X left (0, 3, 7, 4)
  d[o++] = x0; d[o++] = y0; d[o++] = z0; d[o++] = x3; d[o++] = y0; d[o++] = z3; d[o++] = x3; d[o++] = y1; d[o++] = z3;
  d[o++] = x0; d[o++] = y0; d[o++] = z0; d[o++] = x3; d[o++] = y1; d[o++] = z3; d[o++] = x0; d[o++] = y1; d[o++] = z0;
  out.length = o;
}

function pushCylinderY(out, cx, cy, cz, radius, height, segs = 10) {
  if (!(radius > 0 && height > 0)) return;
  const yBot = cy - height * 0.5;
  const yTop = cy + height * 0.5;
  const step = (Math.PI * 2) / segs;

  const d = out.ensure(segs * 27);
  let o = out.length;
  for (let i = 0; i < segs; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    // 在 XZ 平面顺时针增角，确保侧面法线严格朝外、顶面朝 +Y
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz - Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz - Math.sin(a1) * radius;

    // 顶面 (+Y)
    d[o++] = cx; d[o++] = yTop; d[o++] = cz;
    d[o++] = x0; d[o++] = yTop; d[o++] = z0;
    d[o++] = x1; d[o++] = yTop; d[o++] = z1;
    // 侧面 (径向朝外)
    d[o++] = x0; d[o++] = yBot; d[o++] = z0;
    d[o++] = x1; d[o++] = yBot; d[o++] = z1;
    d[o++] = x1; d[o++] = yTop; d[o++] = z1;
    d[o++] = x0; d[o++] = yBot; d[o++] = z0;
    d[o++] = x1; d[o++] = yTop; d[o++] = z1;
    d[o++] = x0; d[o++] = yTop; d[o++] = z0;
  }
  out.length = o;
}
