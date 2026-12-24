import { inLiudong, liudongPlace, LD_BOUNDS, plazaSurface, liudongFootprints } from '../landmarks/liudong/LiudongPlan.js';
import { cityAreaAt, onLuobozhou, districtEntrances } from '../CityOrientation.js';
import { sampleWenchangUnderpass } from '../layers/WenchangUnderpass.js';
import * as THREE from 'three';
import {
  PLINTH_BOUNDS,
  isInsidePlinth,
  pointInRing,
} from '../MapBounds.js';
import {
  LANDMARK_EXCLUSION_ZONES,
  getLandmarkExclusionZone,
  isInsideLandmarkExclusion,
} from '../LandmarkExclusions.js';

/**
 * M1 全城统一碰撞、多层可行走表面与互动小区抬杆道闸系统（src/game/WorldCollision.js）
 * - 覆盖 7.4km × 8.8km 柳州实景城邦（含南扩区），单次 resolveMove < 0.2ms（零热路径 GC 分配）；
 * - A. 40m 空间哈希 2D 障碍索引：~14.5k 建筑轮廓（自动剔除阶段 4 精雕地标排斥区）、
 *      全城小区/学校/医院/政府实心围墙（自动在每个 gate 处留出 >=10m 通行缺口）、
 *      O2O 透明玻璃门店核心轮廓、底座 -12m 安全边界夹紧；
 * - B. 60m 空间分桶多层可行走表面求解器（sampleWalkableY）：
 *      懒构建 12m 朝上三角面空间索引（Bridges / Viaducts / Landmarks / Urban），
 *      支持风情港上下两层 (+7.6m / -2.2m)、楼梯上下、9 座跨江大桥桥面、亲水挑台，
 *      同时自动阻挡落入柳江主河道及 40+ 内湖池塘；
 * - C. 60m 互动大门索引 + 4 组可复用 3D 红白道闸抬杆动画池（gateOverlayGroup）；
 * - D. 全城地标 / 跨江大桥 / 709 功能区实时区域名称查询（getLocationInfo）；
 * - E. 迭代光滑贴墙滑动求解器（resolveMove）与螺旋安全出生点求解（getSafeSpawnPoint）。
 */

const BLDG_CELL = 40;
const WALL_CELL = 40;
const WALKABLE_CELL = 60;
const TRI_SUBCELL = 12;
const GATE_CELL = 60;
const DISTRICT_CELL = 120;
const DYN_CELL = 16;
const DYN_CELL_EPS = 0.05;

const WATER_PERIM_DIRS_4 = Object.freeze([
  [1, 0], [-1, 0], [0, 1], [0, -1],
]);
const WATER_PERIM_DIRS_8 = Object.freeze([
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
]);

const PLINTH_INSET = 12.0;
const WALL_HALF_THICK = 0.24;
const WALL_SUBSEG_MAX = 8.0;
const GATE_ACTIVE_RANGE = 55.0;
const GATE_OPEN_RANGE = 11.0;
const GATE_OPEN_ANGLE = (72 * Math.PI) / 180;
const GATE_POOL_SIZE = 6;

const WALLED_CATEGORIES = new Set(['residential', 'school', 'hospital', 'gov']);
const GATE_CATEGORIES = new Set(['residential', 'school', 'hospital', 'gov', 'park']);

const LANDMARK_DISPLAY_NAMES = Object.freeze({
  'wenchang-ramp-0': '文昌路下穿通道',
  'wenchang-ramp-1': '文昌路下穿通道',
  'wenchang-ramp-2': '文昌路下穿通道',
  'wenchang-ramp-3': '文昌路下穿通道',
  'wenchang-west-lookout': '文昌桥西观景台',
  'hudong-north-covered-walk': '壶东桥西风雨长廊（北）',
  'hudong-south-covered-walk': '壶东桥西风雨长廊（南）',
  'dongdi-north-hall': '东堤北馆',
  'dongdi-south-hall': '东堤南馆',
  'dongdi-silver-dome': '东堤银白穹顶',
  'dongdi-riverside-steps': '东堤阶梯广场',
  'luobozhou-mainland-terminal': '萝卜洲登船码头',
  'fengqing-port': '风情港广场',
  'diwang-tower': '地王国际财富中心',
  'diwang-gongguan': '地王公馆',
  'bubugao-plaza': '步步高广场',
  'peoples-square': '人民广场',
  'wuxing-pedestrian': '五星步行街',
  'gubujie-mall': '谷埠街国际商城',
  'yaobu-ancient-town': '窑埠古镇',
  'dongmen-gate': '东门城楼',
  'jinshajiao': '金沙角观景台',
  'shiwu-east-gate': '市委东门挑台',
  'xilai-temple': '西来古寺',
  'maanshan-peak': '马鞍山公园',
  'yufengshan-park': '鱼峰山公园',
  'panlongshan-towers': '蟠龙山双塔',
  'liuzhou-wenmiao': '柳州文庙',
  'baisha-sail-plaza': '白沙白帆广场',
  'industrial-museum': '柳州工业博物馆',
});

const BRIDGE_CORRIDORS = Object.freeze([
  { id: 'wenhui', name: '文惠桥', ax: 114.6, az: 294.1, bx: 218.7, bz: 740.4, halfW: 18 },
  { id: 'liujiang', name: '柳江大桥', ax: -590.4, az: 529.2, bx: -601.9, bz: 785.6, halfW: 16 },
  { id: 'baisha', name: '白沙大桥', ax: 282.0, az: -3851.6, bx: 727.6, bz: -3855.2, halfW: 20 },
  { id: 'wenchang', name: '文昌大桥', ax: 365.3, az: -908.2, bx: 946.1, bz: -958.9, halfW: 19 },
  { id: 'hongguang', name: '红光大桥', ax: -1241.8, az: 87.4, bx: -1531.2, bz: 429.6, halfW: 16 },
  { id: 'huxi', name: '壶西大桥', ax: -1784.9, az: -2476.9, bx: -1441.6, bz: -2476.2, halfW: 18 },
  { id: 'hudong', name: '壶东大桥', ax: 150.1, az: -2395.7, bx: 632.3, bz: -2407.0, halfW: 18 },
  { id: 'guangya', name: '广雅大桥', ax: -2001.1, az: -1050.2, bx: -1457.8, bz: -1053.0, halfW: 20 },
  { id: 'rail', name: '柳江铁桥', ax: -1974.7, az: -463.75, bx: -1362.6, bz: -573.73, halfW: 14 },
]);

/**
 * 明确允许作为可行走表面的玻璃甲板/观景平台白名单（优先于玻璃幕墙/透明材质排除规则）
 */
const WALKABLE_GLASS_DECK_RE =
  /(?:glass(?:lookout|viewing|cantilever|sky)?(?:deck|platform|floor|walkway)|skyglass.*deck)/i;

/**
 * 精准排除不可行走网格名称：
 * - 纯水面/水柱/喷泉/瀑布/浮筒/停泊船只/水下基础（不误杀 Waterfront/Riverside/RiverPark/RiverPier/Quay/WaterSteps/CanalPromenade）
 * - 天空穹顶/云/热气球（不误杀 SkyGlass/Skybridges）
 * - 植物/树冠/花草/灌木/草坪（不误杀石材步道）
 * - 灯具/灯杆/灯箱/发光体/光晕（绝不匹配 StoneLight/GraniteLight/PlazaLight/AmphitheaterLight/PromenadeLight/LightGranite）
 * - 护栏/栏杆/扶手/拉索/标线/招牌/文字/描边（不误杀 LiujiangRailBridge/LiujiangRailInspectionWalkways）
 * - 立面玻璃幕墙/窗/采光顶/玻璃栏板（已放行 WALKABLE_GLASS_DECK_RE）
 */
const SKIP_WALKABLE_NAME_RE = new RegExp(
  [
    // 纯水面/水柱/喷泉/瀑布/浮筒/水下基础
    'water(?:surface|drops?|particles?|fall|mist)',
    'mirrorwater',
    'canalwater',
    'poolwater',
    'pondssurface',
    'fountain',
    'spray',
    'mistshader',
    'mistparticles',
    'nozzle',
    'waterfall',
    'pontoon',
    'mooredboat',
    'submerged',
    // 天空/云/热气球
    'skydome',
    'skybox',
    'cloud',
    'balloon',
    // 植物/树冠/花草灌木（放行 lawn/turf/grass 草坪地面，用非 lookbehind 写法避免误匹配 Street/OldStreet 且兼容 iOS <16.4 Safari）
    '(?:^|[^s])tree',
    'foliage',
    'canopy',
    'canopies',
    'crown',
    'leaf',
    'leaves',
    'petal',
    'blossom',
    'shrub',
    'hedge',
    'flower',
    // 灯具与发光体（严禁泛匹配 light）
    'streetlight',
    'lightpole',
    'lightbox(?:es)?',
    'spotlight',
    'floodlight',
    'walllight',
    'downlight',
    'uplight',
    'nightlight',
    'lamp',
    'lantern',
    'bulb',
    'glow',
    'halo',
    // 护栏/栏杆/拉索/标线/招牌/描边
    'railing',
    'fence',
    'handrail',
    'balustrade',
    'guardrail',
    'pavilionrail',
    'rails(?:\\b|_)',
    'cable',
    'wire',
    'suspender',
    'marking',
    'banner',
    '(?:^|[^e]|^e|[^d]e)sign(?:age|panel|accent|text|board)?',
    'lettering',
    'billboard',
    'outline',
    // 立面玻璃幕墙/窗/玻璃栏板/采光顶
    'window',
    'glazing',
    'curtainglass',
    'glasscurtain',
    'glassfacade',
    'glasswall',
    'glassbalustrade',
    'glasspavilioncurtain',
    'canopyglass',
    'podiumglass',
    'towerglass',
    'upperglass',
    'crystalglass',
    'kioskglass',
    'latticeglass',
    'cabinglass',
    'entranceglass',
    'retailglass',
    'hallglass',
    'skylight',
  ].join('|'),
  'i'
);

/**
 * 父节点仅排除明确的纯非陆地组（严禁再用 water|river|sky 宽泛子串误杀亲水码头/栈道/玻璃观景台/空中连廊）
 */
const SKIP_WALKABLE_PARENT_RE =
  /(?:skydome|skybox|cloud|balloon|petal|blossom|musicalfountain|fountainjet|fountainwater|fountainpool|watersurface|waterfall|sampletrees|ancientbanyans|karstforest)/i;

function isNonWalkableTransparentMaterial(material) {
  if (!material) return false;
  const checkOne = (m) => Boolean(m && m.transparent === true && (typeof m.opacity !== 'number' || m.opacity < 0.85));
  if (Array.isArray(material)) {
    return material.length > 0 && material.every(checkOne);
  }
  return checkOne(material);
}

/**
 * 判断 Three.js 对象是否应参与可行走表面（供 StaticMerge 预打标与 WorldCollision 共同调用）
 * @param {THREE.Object3D} obj
 * @returns {boolean}
 */
export function classifyWalkableObject(obj) {
  if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return false;

  // 1. 优先尊重显式 userData.walkable（支持 StaticMerge 合并前预打标透传）
  if (typeof obj.userData?.walkable === 'boolean') {
    return obj.userData.walkable;
  }

  const name = obj.name || '';

  // 2. 放行明确的玻璃观景甲板/平台（先于幕墙玻璃和透明材质检查）
  const isWalkableGlassDeck = name.length > 0 && WALKABLE_GLASS_DECK_RE.test(name);

  // 3. 检查祖先链，仅排除明确的纯非陆地组
  let p = obj.parent;
  while (p) {
    if (p.name && SKIP_WALKABLE_PARENT_RE.test(p.name)) {
      return false;
    }
    p = p.parent;
  }

  if (isWalkableGlassDeck) {
    return true;
  }

  // 4. 精准排除不可行走网格名称
  if (name.length > 0 && SKIP_WALKABLE_NAME_RE.test(name)) {
    return false;
  }

  // 5. 排除非玻璃地板的透明材质（如幕墙玻璃/光晕/水面贴片）
  if (isNonWalkableTransparentMaterial(obj.material)) {
    return false;
  }

  return true;
}

/* ============================================================================
 * 1. 纯数学与空间哈希工具（零分配热路径）
 * ============================================================================ */

function cellKey(gx, gz) {
  return ((gx + 16384) << 15) | (gz + 16384);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function distSqPointToSeg2D(px, pz, ax, az, bx, bz, outClosest) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  let t = 0;
  if (lenSq > 1e-10) {
    t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const cx = ax + t * dx;
  const cz = az + t * dz;
  if (outClosest) {
    outClosest.x = cx;
    outClosest.z = cz;
  }
  const ex = px - cx;
  const ez = pz - cz;
  return ex * ex + ez * ez;
}

function computeRingMeta(ring) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumZ = 0;
  let count = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const x = p[0];
    const z = p[1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    sumX += x;
    sumZ += z;
    count++;
  }
  if (count < 3) return null;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx: sumX / count,
    cz: sumZ / count,
  };
}

function getWorldBox3Fast(mesh, targetBox) {
  const geo = mesh.geometry;
  if (!geo) return false;
  if (!geo.boundingBox) {
    geo.computeBoundingBox();
  }
  const bb = geo.boundingBox;
  if (!bb || bb.isEmpty()) return false;
  if (
    !Number.isFinite(bb.min.x) || !Number.isFinite(bb.min.y) || !Number.isFinite(bb.min.z) ||
    !Number.isFinite(bb.max.x) || !Number.isFinite(bb.max.y) || !Number.isFinite(bb.max.z)
  ) {
    return false;
  }
  targetBox.copy(bb).applyMatrix4(mesh.matrixWorld);
  return (
    Number.isFinite(targetBox.min.x) &&
    Number.isFinite(targetBox.max.x) &&
    Number.isFinite(targetBox.min.y) &&
    Number.isFinite(targetBox.max.y) &&
    Number.isFinite(targetBox.min.z) &&
    Number.isFinite(targetBox.max.z)
  );
}

// 索引构造是同步的，按网格复用最多 2.25 MiB 的临时区。最终索引各自持有独立数组。
let walkableScratch = new Float32Array(0);
function reserveWalkableTriangles(count) {
  if (count > 65536) return new Float32Array(count * 9);
  if (count * 9 > walkableScratch.length) {
    const capacity = 2 ** Math.ceil(Math.log2(count));
    walkableScratch = new Float32Array(capacity * 9);
  }
  return walkableScratch;
}

/**
 * 为单个大型可行走 Mesh 懒构建 12m 2D 朝上三角面空间索引（世界坐标）
 * - 只保留法线朝上（ny >= 0.45，双面材质 |ny| >= 0.45）的三角形；
 * - 之后任意垂直向下射线查询只需检验当前 12m 格内 5–30 个三角形，耗时 < 0.01ms。
 */
function buildWalkableTriIndex(entry) {
  entry.largeTris = null;
  const mesh = entry.mesh;
  const geo = mesh.geometry;
  const pos = geo && geo.attributes && geo.attributes.position;
  if (!pos || pos.count < 3) {
    entry.triIndex = { empty: true };
    return entry.triIndex;
  }

  mesh.updateMatrixWorld(true);
  const m = mesh.matrixWorld.elements;
  const isDoubleSide = Boolean(
    entry.isGroundRoad ||
    (mesh.material &&
      (Array.isArray(mesh.material)
        ? mesh.material.some((mt) => mt && mt.side === THREE.DoubleSide)
        : mesh.material.side === THREE.DoubleSide))
  );

  const indexAttr = geo.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(pos.count / 3);
  const arr = pos.array;
  const idxArr = indexAttr ? indexAttr.array : null;

  // 紧凑保存朝上三角形：[ax,ay,az, bx,by,bz, cx,cy,cz]
  const tris = reserveWalkableTriangles(triCount);
  let used = 0;
  const grid = new Map();

  const m0 = m[0], m1 = m[1], m2 = m[2];
  const m4 = m[4], m5 = m[5], m6 = m[6];
  const m8 = m[8], m9 = m[9], m10 = m[10];
  const m12 = m[12], m13 = m[13], m14 = m[14];

  for (let t = 0; t < triCount; t++) {
    const i0 = (idxArr ? idxArr[t * 3] : t * 3) * 3;
    const i1 = (idxArr ? idxArr[t * 3 + 1] : t * 3 + 1) * 3;
    const i2 = (idxArr ? idxArr[t * 3 + 2] : t * 3 + 2) * 3;

    const lx0 = arr[i0], ly0 = arr[i0 + 1], lz0 = arr[i0 + 2];
    const lx1 = arr[i1], ly1 = arr[i1 + 1], lz1 = arr[i1 + 2];
    const lx2 = arr[i2], ly2 = arr[i2 + 1], lz2 = arr[i2 + 2];

    const ax = m0 * lx0 + m4 * ly0 + m8 * lz0 + m12;
    const ay = m1 * lx0 + m5 * ly0 + m9 * lz0 + m13;
    const az = m2 * lx0 + m6 * ly0 + m10 * lz0 + m14;

    const bx = m0 * lx1 + m4 * ly1 + m8 * lz1 + m12;
    const by = m1 * lx1 + m5 * ly1 + m9 * lz1 + m13;
    const bz = m2 * lx1 + m6 * ly1 + m10 * lz1 + m14;

    const cx = m0 * lx2 + m4 * ly2 + m8 * lz2 + m12;
    const cy = m1 * lx2 + m5 * ly2 + m9 * lz2 + m13;
    const cz = m2 * lx2 + m6 * ly2 + m10 * lz2 + m14;

    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLenSq = nx * nx + ny * ny + nz * nz;
    if (nLenSq < 1e-10) continue;

    const nyNorm = ny / Math.sqrt(nLenSq);
    if (isDoubleSide) {
      if (Math.abs(nyNorm) < 0.45) continue;
    } else {
      if (nyNorm < 0.45) continue;
    }

    // 2D 投影面积过滤（跳过极细退化边）
    const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(det) < 1e-6) continue;

    const triId = used / 9;
    tris[used++] = ax; tris[used++] = ay; tris[used++] = az;
    tris[used++] = bx; tris[used++] = by; tris[used++] = bz;
    tris[used++] = cx; tris[used++] = cy; tris[used++] = cz;

    const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
    const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);

    const gx0 = Math.floor(minX / TRI_SUBCELL);
    const gx1 = Math.floor(maxX / TRI_SUBCELL);
    const gz0 = Math.floor(minZ / TRI_SUBCELL);
    const gz1 = Math.floor(maxZ / TRI_SUBCELL);

    // 防止极端超大单三角塞爆过多格子（上限合理夹紧）
    const spanX = gx1 - gx0;
    const spanZ = gz1 - gz0;
    if (spanX > 64 || spanZ > 64) {
      if (!entry.largeTris) entry.largeTris = [];
      entry.largeTris.push(triId);
      continue;
    }

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let bucket = grid.get(k);
        if (!bucket) {
          bucket = [];
          grid.set(k, bucket);
        }
        bucket.push(triId);
      }
    }
  }

  entry.triIndex = {
    empty: used === 0,
    tris: used === tris.length && tris !== walkableScratch ? tris : tris.slice(0, used),
    grid,
    largeTris: entry.largeTris || null,
  };
  return entry.triIndex;
}

/**
 * 纯数学 2D 重心垂直向下求交（返回落在 triangle 内且 y <= maxY 的精确高度，未命中返回 -Infinity）
 */
function sampleTriVerticalY(tris, triId, px, pz, maxY) {
  const o = triId * 9;
  const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
  const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
  const cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];

  // 快速 AABB 裁剪
  const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
  if (px < minX - 1e-4) return -Infinity;
  const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
  if (px > maxX + 1e-4) return -Infinity;
  const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
  if (pz < minZ - 1e-4) return -Infinity;
  const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
  if (pz > maxZ + 1e-4) return -Infinity;

  const minY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
  if (minY > maxY + 1e-4) return -Infinity;

  const v0x = bx - ax, v0z = bz - az;
  const v1x = cx - ax, v1z = cz - az;
  const v2x = px - ax, v2z = pz - az;

  const denom = v0x * v1z - v1x * v0z;
  if (Math.abs(denom) < 1e-8) return -Infinity;
  const invDenom = 1 / denom;
  const u = (v2x * v1z - v1x * v2z) * invDenom;
  if (u < -1e-4 || u > 1.0001) return -Infinity;
  const v = (v0x * v2z - v2x * v0z) * invDenom;
  if (v < -1e-4 || u + v > 1.0001) return -Infinity;

  const w = 1 - u - v;
  const y = w * ay + u * by + v * cy;
  if (!Number.isFinite(y) || y > maxY) return -Infinity;
  return y;
}

/* ============================================================================
 * 2. 3D 互动红白抬杆道闸模型池（4 组复用，0 额外常驻 DrawCall 开销）
 * ============================================================================ */

function createAnimatedBarrierPool(poolSize = GATE_POOL_SIZE) {
  const group = new THREE.Group();
  group.name = 'InteractiveGateBarriers';

  const bodyMat = new THREE.MeshToonMaterial({ color: 0xf4a261 });
  const capMat = new THREE.MeshToonMaterial({ color: 0x2b3442 });
  const redMat = new THREE.MeshToonMaterial({ color: 0xe63946 });
  const whiteMat = new THREE.MeshToonMaterial({ color: 0xfffdf8 });
  const ledClosedMat = new THREE.MeshBasicMaterial({ color: 0xff4d4f });
  const ledOpenMat = new THREE.MeshBasicMaterial({ color: 0x2ec4b6 });

  const bodyGeo = new THREE.BoxGeometry(0.46, 1.12, 0.4);
  const capGeo = new THREE.BoxGeometry(0.52, 0.1, 0.46);
  const ledGeo = new THREE.SphereGeometry(0.08, 8, 8);
  const segGeo = new THREE.BoxGeometry(0.52, 0.12, 0.08);
  const tipGeo = new THREE.BoxGeometry(0.18, 0.14, 0.1);

  const slots = [];
  for (let i = 0; i < poolSize; i++) {
    const unit = new THREE.Group();
    unit.name = `GateBarrierSlot_${i}`;
    unit.visible = false;

    // 机箱 + 指示灯 + 抬杆整体放在 cabinetAnchor 下，按每座大门的实际门墩间距动态锚定在左侧门墩内侧，绝不穿插岗亭或门柱
    const cabinetAnchor = new THREE.Group();
    cabinetAnchor.position.set(-2.96, 0, 0.85);

    const cabinet = new THREE.Mesh(bodyGeo, bodyMat);
    cabinet.position.set(0, 0.56, 0);
    cabinet.castShadow = false;
    cabinet.receiveShadow = true;
    cabinetAnchor.add(cabinet);

    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(0, 1.15, 0);
    cabinetAnchor.add(cap);

    const led = new THREE.Mesh(ledGeo, ledClosedMat);
    led.position.set(0, 1.26, 0);
    cabinetAnchor.add(led);

    const armPivot = new THREE.Group();
    armPivot.position.set(0.16, 0.98, 0);

    const segCount = 8; // 基础长度 8 * 0.52m = 4.16m，运行时按 gate.armScale 精确适配不同门宽
    for (let s = 0; s < segCount; s++) {
      const seg = new THREE.Mesh(segGeo, s % 2 === 0 ? redMat : whiteMat);
      seg.position.set(0.26 + s * 0.52, 0, 0);
      armPivot.add(seg);
    }
    const tip = new THREE.Mesh(tipGeo, redMat);
    tip.position.set(0.26 + segCount * 0.52 - 0.15, 0, 0);
    armPivot.add(tip);

    cabinetAnchor.add(armPivot);
    unit.add(cabinetAnchor);
    group.add(unit);

    slots.push({
      unit,
      cabinetAnchor,
      armPivot,
      led,
      assignedGateId: null,
      angle: 0,
    });
  }

  function dispose() {
    bodyGeo.dispose();
    capGeo.dispose();
    ledGeo.dispose();
    segGeo.dispose();
    tipGeo.dispose();
    bodyMat.dispose();
    capMat.dispose();
    redMat.dispose();
    whiteMat.dispose();
    ledClosedMat.dispose();
    ledOpenMat.dispose();
  }

  return {
    group,
    slots,
    ledClosedMat,
    ledOpenMat,
    dispose,
  };
}

/* ============================================================================
 * 3. 主工厂：createWorldCollision
 * ============================================================================ */

export function createWorldCollision({
  geometryData = null,
  urbanData = null,
  mapCtx = null,
  roadShared = null,
  roadLayer = null,
  terrainLayer = null,
  bridgesLayer = null,
  landmarksLayer = null,
  viaductLayer = null,
  urbanLayer = null,
  sponsorLayer = null,
} = {}) {
  const waterY = mapCtx && Number.isFinite(mapCtx.waterY)
    ? mapCtx.waterY
    : (geometryData && Number.isFinite(geometryData.waterY) ? geometryData.waterY : PLINTH_BOUNDS.waterY);

  const minBoundX = PLINTH_BOUNDS.minX + PLINTH_INSET;
  const maxBoundX = PLINTH_BOUNDS.maxX - PLINTH_INSET;
  const minBoundZ = PLINTH_BOUNDS.minZ + PLINTH_INSET;
  const maxBoundZ = PLINTH_BOUNDS.maxZ - PLINTH_INSET;
  const cityBounds = { minBoundX, maxBoundX, minBoundZ, maxBoundZ };
  function boundsAt(x,z) {
    return inLiudong(x,z) ? LD_BOUNDS : cityBounds;
  }

  const groundFootprint = roadShared ? roadShared.groundFootprint : null;
  const viaductFootprint = roadShared ? roadShared.viaductFootprint : null;

  // 预建与 TerrainAndRiverLayer.js `TerrainSurfaceMesh` 100% 一致的对角线三角剖分 + 岸线 partial 精确地形高度采样器
  // （避免 mapCtx.sampleHeight 双线性插值与真实渲染三角面在缓坡/江岸公园产生 10~35cm 偏差导致陷地或悬空）
  const terrainData = (mapCtx && mapCtx.terrain) || (geometryData && geometryData.terrain) || null;
  const tMinX = terrainData ? terrainData.minX : 0;
  const tMinZ = terrainData ? terrainData.minZ : 0;
  const tStep = terrainData ? terrainData.step : 40;
  const tNx = terrainData ? terrainData.nx : 0;
  const tNz = terrainData ? terrainData.nz : 0;
  const tCellsX = tNx > 1 ? tNx - 1 : 0;
  const tCellsZ = tNz > 1 ? tNz - 1 : 0;
  const tHeights = terrainData && terrainData.heights ? terrainData.heights : null;

  const partialTriMap = new Map();
  if (
    terrainData &&
    terrainData.shore &&
    Array.isArray(terrainData.shore.partial) &&
    mapCtx &&
    typeof mapCtx.sampleHeight === 'function'
  ) {
    const rawPartial = terrainData.shore.partial;
    for (let pIdx = 0; pIdx < rawPartial.length; pIdx++) {
      const pair = rawPartial[pIdx];
      if (!pair || !Array.isArray(pair[1]) || pair[1].length < 6) continue;
      const cellIdx = pair[0];
      const coords = pair[1];
      const nTris = Math.floor(coords.length / 6);
      const triArr = new Float32Array(nTris * 9);
      let validTris = 0;
      for (let t = 0; t < nTris; t++) {
        const ax = coords[t * 6];
        const az = coords[t * 6 + 1];
        const bx = coords[t * 6 + 2];
        const bz = coords[t * 6 + 3];
        const cx = coords[t * 6 + 4];
        const cz = coords[t * 6 + 5];
        const ay = mapCtx.sampleHeight(ax, az);
        const by = mapCtx.sampleHeight(bx, bz);
        const cy = mapCtx.sampleHeight(cx, cz);
        if (!Number.isFinite(ay) || !Number.isFinite(by) || !Number.isFinite(cy)) continue;
        const o = validTris * 9;
        triArr[o] = ax; triArr[o + 1] = ay; triArr[o + 2] = az;
        triArr[o + 3] = bx; triArr[o + 4] = by; triArr[o + 5] = bz;
        triArr[o + 6] = cx; triArr[o + 7] = cy; triArr[o + 8] = cz;
        validTris++;
      }
      if (validTris > 0) {
        partialTriMap.set(cellIdx, validTris === nTris ? triArr : triArr.subarray(0, validTris * 9));
      }
    }
  }

  function sampleTerrainY(x, z) {
    if (tHeights && tCellsX > 0 && tCellsZ > 0) {
      const fx = (x - tMinX) / tStep;
      const fz = (z - tMinZ) / tStep;
      const ix = fx < 0 ? 0 : fx >= tCellsX ? tCellsX - 1 : Math.floor(fx);
      const iz = fz < 0 ? 0 : fz >= tCellsZ ? tCellsZ - 1 : Math.floor(fz);
      const cellIdx = iz * tCellsX + ix;

      // 1) 岸线 partial 格：按渲染同款精确岸线三角形线性插值
      if (partialTriMap.size > 0) {
        const pTris = partialTriMap.get(cellIdx);
        if (pTris) {
          const nTris = pTris.length / 9;
          for (let t = 0; t < nTris; t++) {
            const hy = sampleTriVerticalY(pTris, t, x, z, Infinity);
            if (hy > -Infinity) return hy;
          }
        }
      }

      // 2) 常规陆地格：严格复刻 TerrainSurfaceMesh / FlatUrbanParksMesh 的对角线曲率自适应三角剖分
      const rawX0 = tMinX + ix * tStep;
      const rawX1 = rawX0 + tStep;
      const rawZ0 = tMinZ + iz * tStep;
      const rawZ1 = rawZ0 + tStep;
      const x0 = rawX0 < PLINTH_BOUNDS.minX ? PLINTH_BOUNDS.minX : rawX0;
      const x1 = rawX1 > PLINTH_BOUNDS.maxX ? PLINTH_BOUNDS.maxX : rawX1;
      const cz0 = rawZ0 < PLINTH_BOUNDS.minZ ? PLINTH_BOUNDS.minZ : rawZ0;
      const cz1 = rawZ1 > PLINTH_BOUNDS.maxZ ? PLINTH_BOUNDS.maxZ : rawZ1;

      if (x1 - x0 > 1e-4 && cz1 - cz0 > 1e-4) {
        let h00, h10, h01, h11;
        if (x0 === rawX0 && x1 === rawX1 && cz0 === rawZ0 && cz1 === rawZ1) {
          const i00 = iz * tNx + ix;
          h00 = tHeights[i00];
          h10 = tHeights[i00 + 1];
          h01 = tHeights[i00 + tNx];
          h11 = tHeights[i00 + tNx + 1];
        } else if (mapCtx && typeof mapCtx.sampleHeight === 'function') {
          h00 = mapCtx.sampleHeight(x0, cz0);
          h10 = mapCtx.sampleHeight(x1, cz0);
          h01 = mapCtx.sampleHeight(x0, cz1);
          h11 = mapCtx.sampleHeight(x1, cz1);
        } else {
          const i00 = iz * tNx + ix;
          h00 = tHeights[i00];
          h10 = tHeights[i00 + 1];
          h01 = tHeights[i00 + tNx];
          h11 = tHeights[i00 + tNx + 1];
        }

        const u = clamp((x - x0) / (x1 - x0), 0, 1);
        const v = clamp((z - cz0) / (cz1 - cz0), 0, 1);
        const y =
          Math.abs(h00 - h11) <= Math.abs(h10 - h01)
            ? (v >= u
                ? h00 + (h01 - h00) * v + (h11 - h01) * u
                : h00 + (h10 - h00) * u + (h11 - h10) * v)
            : (u + v <= 1
                ? h00 + (h10 - h00) * u + (h01 - h00) * v
                : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v));
        if (Number.isFinite(y)) return y;
      }
    }

    if (mapCtx && typeof mapCtx.sampleHeight === 'function') {
      const y = mapCtx.sampleHeight(x, z);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  /* --------------------------------------------------------------------------
   * A0. 二级水体（内湖 / 池塘 waters[1..]）16m 空间哈希索引（含与 TerrainAndRiverLayer 一致的实际水面标高）
   * -------------------------------------------------------------------------- */
  const ponds = [];
  const pondGrid = new Map();
  const largePonds = [];
  const rawWaters = (geometryData && geometryData.waters) || [];
  for (let i = 1; i < rawWaters.length; i++) {
    const w = rawWaters[i];
    if (!w || !w.rings || !w.rings[0] || w.rings[0].length < 3) continue;
    const meta = computeRingMeta(w.rings[0]);
    if (!meta) continue;
    let minEdgeH = Infinity;
    const outerRing = w.rings[0];
    for (let k = 0; k < outerRing.length; k++) {
      const pt = outerRing[k];
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
      const h = sampleTerrainY(pt[0], pt[1]);
      if (h < minEdgeH) minEdgeH = h;
    }
    if (!Number.isFinite(minEdgeH)) minEdgeH = waterY;
    const pondLevel =
      typeof w.level === 'number' && Number.isFinite(w.level)
        ? Math.max(w.level, minEdgeH + 0.06)
        : minEdgeH + 0.06;
    const pondEntry = {
      ring: outerRing,
      holes: w.rings.length > 1 ? w.rings.slice(1) : null,
      minX: meta.minX,
      maxX: meta.maxX,
      minZ: meta.minZ,
      maxZ: meta.maxZ,
      waterLevel: pondLevel,
    };
    const pondId = ponds.length;
    ponds.push(pondEntry);

    const pgx0 = Math.floor((meta.minX - DYN_CELL_EPS) / DYN_CELL);
    const pgx1 = Math.floor((meta.maxX + DYN_CELL_EPS) / DYN_CELL);
    const pgz0 = Math.floor((meta.minZ - DYN_CELL_EPS) / DYN_CELL);
    const pgz1 = Math.floor((meta.maxZ + DYN_CELL_EPS) / DYN_CELL);
    if (pgx1 - pgx0 > 96 || pgz1 - pgz0 > 96) {
      largePonds.push(pondEntry);
    } else {
      for (let gx = pgx0; gx <= pgx1; gx++) {
        for (let gz = pgz0; gz <= pgz1; gz++) {
          const k = cellKey(gx, gz);
          let list = pondGrid.get(k);
          if (!list) {
            list = [];
            pondGrid.set(k, list);
          }
          list.push(pondId);
        }
      }
    }
  }

  const _waterInfo = { inWater: false, isRiver: false, surfaceY: waterY };

  function testPondHit(p, x, z, terrainYHint) {
    if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) return false;
    if (!pointInRing(x, z, p.ring)) return false;
    if (p.holes) {
      for (let h = 0; h < p.holes.length; h++) {
        if (pointInRing(x, z, p.holes[h])) return false;
      }
    }
    // 内湖/池塘边缘若原始山坡/广场地形已明显高出水平面（> +0.45m，如小龙潭西岸歌仙/山坡重叠区），
    // 视觉上地形盖在水平面之上，属于陆地而非深水，避免误报落水
    const ty = Number.isFinite(terrainYHint) ? terrainYHint : sampleTerrainY(x, z);
    if (ty > p.waterLevel + 0.45) return false;
    _waterInfo.inWater = true;
    _waterInfo.isRiver = false;
    _waterInfo.surfaceY = p.waterLevel;
    return true;
  }

  function getWaterSurfaceInfo(x, z, terrainYHint = null) {
    if (mapCtx && typeof mapCtx.isInRiver === 'function' && mapCtx.isInRiver(x, z)) {
      _waterInfo.inWater = true;
      _waterInfo.isRiver = true;
      _waterInfo.surfaceY = waterY;
      return _waterInfo;
    }
    const cellPonds = pondGrid.get(cellKey(Math.floor(x / DYN_CELL), Math.floor(z / DYN_CELL)));
    if (cellPonds) {
      for (let i = 0; i < cellPonds.length; i++) {
        if (testPondHit(ponds[cellPonds[i]], x, z, terrainYHint)) return _waterInfo;
      }
    }
    if (largePonds.length > 0) {
      for (let i = 0; i < largePonds.length; i++) {
        if (testPondHit(largePonds[i], x, z, terrainYHint)) return _waterInfo;
      }
    }
    _waterInfo.inWater = false;
    _waterInfo.isRiver = false;
    _waterInfo.surfaceY = waterY;
    return _waterInfo;
  }

  function isInWater(x, z) {
    return getWaterSurfaceInfo(x, z).inWater;
  }

  function sampleTerrainSlope(x, z) {
    if (!mapCtx || typeof mapCtx.sampleNormal !== 'function') return 0;
    const [nx, ny, nz] = mapCtx.sampleNormal(x, z, 8);
    return Math.hypot(nx, nz) / Math.max(0.01, ny);
  }

  function roadClearance(x, z, searchR = 12) {
    if (!groundFootprint || typeof groundFootprint.clearanceToOther !== 'function') return Infinity;
    return groundFootprint.clearanceToOther(x, z, -1, -999, 1, searchR);
  }

  /* --------------------------------------------------------------------------
   * A1. 40m 空间哈希建筑障碍索引（与 ProceduralBuildingsLayer 单一数据源 1:1 严格对齐，彻底根治幽灵建筑空气墙）
   * -------------------------------------------------------------------------- */
  const bldgs = [];
  const bldgGrid = new Map();
  const rawBuildings = (geometryData && geometryData.buildings) || [];
  const renderedBuildingIndices =
    mapCtx && mapCtx.renderedBuildingIndices instanceof Set
      ? mapCtx.renderedBuildingIndices
      : null;
  let skippedGhostBuildings = 0;

  for (let i = 0; i < rawBuildings.length; i++) {
    // 1) 主路径：与实际渲染建筑索引 1:1 严格对齐（视觉上剔除的压路/压高架/落水/界外建筑，碰撞层零残留）
    if (renderedBuildingIndices !== null) {
      if (!renderedBuildingIndices.has(i)) {
        skippedGhostBuildings++;
        continue;
      }
    }

    const b = rawBuildings[i];
    if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
    const meta = computeRingMeta(b.ring);
    if (!meta) continue;
    if (
      meta.maxX < PLINTH_BOUNDS.minX - 20 ||
      meta.minX > PLINTH_BOUNDS.maxX + 20 ||
      meta.maxZ < PLINTH_BOUNDS.minZ - 20 ||
      meta.minZ > PLINTH_BOUNDS.maxZ + 20
    ) {
      skippedGhostBuildings++;
      continue;
    }
    // 剔除阶段 4 核心精雕地标排斥区内的程序化旧白膜轮廓，避免在风情港/地王/窑埠等内部产生空气墙
    if (isInsideLandmarkExclusion(meta.cx, meta.cz, b.ring)) {
      skippedGhostBuildings++;
      continue;
    }
    // 剔除落入主河道的误标建筑
    if (mapCtx && typeof mapCtx.isInRiver === 'function' && mapCtx.isInRiver(meta.cx, meta.cz)) {
      skippedGhostBuildings++;
      continue;
    }
    // 2) 独立无头测试兜底路径（未先构建 ProceduralBuildingsLayer 时）：同步跳过压入地面机动车道/高架的幽灵建筑
    if (renderedBuildingIndices === null && groundFootprint && typeof groundFootprint.clearanceToOther === 'function') {
      let overlapsRoad = groundFootprint.clearanceToOther(meta.cx, meta.cz, -1, -999, 1, 14) < 1.2;
      if (!overlapsRoad) {
        const ring = b.ring;
        const rn = ring.length;
        outerRoadCheck: for (let k = 0; k < rn; k++) {
          const a = ring[k];
          const c = ring[(k + 1) % rn];
          const edgeLen = Math.hypot(c[0] - a[0], c[1] - a[1]);
          const steps = Math.max(1, Math.ceil(edgeLen / 6.0));
          for (let s = 0; s < steps; s++) {
            const t = s / steps;
            const sx = a[0] + (c[0] - a[0]) * t;
            const sz = a[1] + (c[1] - a[1]) * t;
            if (groundFootprint.clearanceToOther(sx, sz, -1, -999, 1, 12) < -0.45) {
              overlapsRoad = true;
              break outerRoadCheck;
            }
          }
        }
      }
      if (overlapsRoad) {
        skippedGhostBuildings++;
        continue;
      }
    }

    indexStructure(b,meta);
  }
  for (const b of liudongFootprints()) indexStructure(b,computeRingMeta(b.ring));

  function indexStructure(b,meta){
    // 展开扁平坐标 Float32Array 提速热路径遍历
    const n = b.ring.length;
    const coords = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      coords[k * 2] = b.ring[k][0];
      coords[k * 2 + 1] = b.ring[k][1];
    }

    const baseY = Number.isFinite(b.base) ? b.base : sampleTerrainY(meta.cx, meta.cz);
    const bHeight = Number.isFinite(b.height) && b.height > 0 ? b.height : 12;
    const id = bldgs.length;
    bldgs.push({
      ring: b.ring,
      coords,
      n,
      minX: meta.minX,
      maxX: meta.maxX,
      minZ: meta.minZ,
      maxZ: meta.maxZ,
      cx: meta.cx,
      cz: meta.cz,
      topY: baseY + bHeight,
    });

    const gx0 = Math.floor((meta.minX - 2) / BLDG_CELL);
    const gx1 = Math.floor((meta.maxX + 2) / BLDG_CELL);
    const gz0 = Math.floor((meta.minZ - 2) / BLDG_CELL);
    const gz1 = Math.floor((meta.maxZ + 2) / BLDG_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let list = bldgGrid.get(k);
        if (!list) {
          list = [];
          bldgGrid.set(k, list);
        }
        list.push(id);
      }
    }
  }

  const bldgVisited = new Uint32Array(Math.max(1, bldgs.length));
  let bldgStamp = 1;

  function isPointInsideAnyBuilding(x, z, pad = 0.5) {
    const gx0 = Math.floor((x - pad) / BLDG_CELL);
    const gx1 = Math.floor((x + pad) / BLDG_CELL);
    const gz0 = Math.floor((z - pad) / BLDG_CELL);
    const gz1 = Math.floor((z + pad) / BLDG_CELL);
    const padSq = pad * pad;

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = bldgGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = bldgs[list[i]];
          if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue;
          if (pointInRing(x, z, b.ring)) return true;
          if (pad > 0.01) {
            const c = b.coords;
            const n = b.n;
            for (let k = 0; k < n; k++) {
              const nk = k + 1 < n ? k + 1 : 0;
              if (distSqPointToSeg2D(x, z, c[k * 2], c[k * 2 + 1], c[nk * 2], c[nk * 2 + 1], null) < padSq) {
                return true;
              }
            }
          }
        }
      }
    }
    return false;
  }

  /* --------------------------------------------------------------------------
   * A2. 709 功能区空间索引 + 非居住地块重叠保护 + 实心围墙与大门索引
   * -------------------------------------------------------------------------- */
  const districts = [];
  const districtGrid = new Map();
  const nonResDistricts = [];
  const nonResGrid = new Map();

  const rawDistricts = (urbanData && urbanData.districts) || [];
  for (let i = 0; i < rawDistricts.length; i++) {
    const d = rawDistricts[i];
    if (!d || !Array.isArray(d.ring) || d.ring.length < 3) continue;
    const meta = computeRingMeta(d.ring);
    if (!meta) continue;
    const entry = {
      id: d.id || `district_${i}`,
      cat: d.cat || 'residential',
      name: d.name || '',
      ring: d.ring,
      gates: Array.isArray(d.gates) ? d.gates : [],
      area: Number.isFinite(d.area) ? d.area : (meta.maxX - meta.minX) * (meta.maxZ - meta.minZ),
      minX: meta.minX,
      maxX: meta.maxX,
      minZ: meta.minZ,
      maxZ: meta.maxZ,
      cx: Number.isFinite(d.cx) ? d.cx : meta.cx,
      cz: Number.isFinite(d.cz) ? d.cz : meta.cz,
    };
    const id = districts.length;
    districts.push(entry);

    const gx0 = Math.floor((meta.minX - 6) / DISTRICT_CELL);
    const gx1 = Math.floor((meta.maxX + 6) / DISTRICT_CELL);
    const gz0 = Math.floor((meta.minZ - 6) / DISTRICT_CELL);
    const gz1 = Math.floor((meta.maxZ + 6) / DISTRICT_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let list = districtGrid.get(k);
        if (!list) {
          list = [];
          districtGrid.set(k, list);
        }
        list.push(id);
      }
    }

    if (entry.cat !== 'residential') {
      const nrId = nonResDistricts.length;
      nonResDistricts.push(entry);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = cellKey(gx, gz);
          let list = nonResGrid.get(k);
          if (!list) {
            list = [];
            nonResGrid.set(k, list);
          }
          list.push(nrId);
        }
      }
    }
  }

  function isInsideNonResDistrict(x, z) {
    const list = nonResGrid.get(cellKey(Math.floor(x / DISTRICT_CELL), Math.floor(z / DISTRICT_CELL)));
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      const d = nonResDistricts[list[i]];
      if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
      if (pointInRing(x, z, d.ring)) return true;
    }
    return false;
  }

  // 索引全城大门（60m 空间网格）+ 实心围墙线段（40m 空间网格）
  // 若 urbanLayer.userData 已导出真实渲染的围墙与大门（builtCompoundDistrictIds / builtCompoundWalls / builtCompoundGates），
  // 则对这些地块完全以真实渲染几何为准，彻底消除 2D 围墙空气墙与大门位置漂移。
  const builtCompoundDistrictIds =
    urbanLayer && urbanLayer.userData && urbanLayer.userData.builtCompoundDistrictIds instanceof Set
      ? urbanLayer.userData.builtCompoundDistrictIds
      : null;
  const builtCompoundWalls =
    urbanLayer && urbanLayer.userData && Array.isArray(urbanLayer.userData.builtCompoundWalls)
      ? urbanLayer.userData.builtCompoundWalls
      : null;
  const builtCompoundGates =
    urbanLayer && urbanLayer.userData && Array.isArray(urbanLayer.userData.builtCompoundGates)
      ? urbanLayer.userData.builtCompoundGates
      : null;

  const districtById = new Map();
  for (let i = 0; i < districts.length; i++) {
    districtById.set(districts[i].id, districts[i]);
  }

  const gates = [];
  const gateGrid = new Map();
  const wallSegs = [];
  const wallGrid = new Map();

  function addGateEntry(g) {
    const gx = g.x;
    const gz = g.z;
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) return null;
    const nLen = Math.hypot(g.nx || 0, g.nz || 1) || 1;
    const nx = (g.nx || 0) / nLen;
    const nz = (g.nz || 1) / nLen;
    const tx = -nz;
    const tz = nx;
    const gy = sampleTerrainY(gx, gz);
    const rotY = Math.atan2(-tz, tx);
    const gateId = gates.length;
    const cat = g.cat || 'residential';
    const isMainGate = Boolean(g.main);
    const gateName = g.name || (isMainGate ? '主门' : '侧门');
    const districtName = g.districtName || '社区大院';
    let halfSpan = isMainGate ? 5.5 : 3.9;
    let pillarHalf = 0.58;
    let armLen = isMainGate ? 3.8 : 3.2;
    if (cat === 'school') {
      halfSpan = isMainGate ? 6.5 : 4.5;
      pillarHalf = 0.80;
      armLen = isMainGate ? 4.2 : 3.4;
    } else if (cat === 'hospital') {
      halfSpan = isMainGate ? 6.25 : 4.5;
      pillarHalf = 0.68;
      armLen = isMainGate ? 4.2 : 3.4;
    } else if (cat === 'gov') {
      halfSpan = isMainGate ? 7.0 : 4.75;
      pillarHalf = 0.95;
      armLen = isMainGate ? 4.4 : 3.6;
    }
    const cabinetX = -(halfSpan - pillarHalf - 0.36);
    const cabinetZ = 0.85;
    const armScale = armLen / 4.16;
    const gateObj = {
      id: gateId,
      districtId: g.districtId,
      districtName,
      gateName,
      fullName: `${districtName}${gateName}`,
      cat,
      main: isMainGate,
      hasBarrier: cat !== 'park',
      x: gx,
      y: gy,
      z: gz,
      rawX: Number.isFinite(g.rawX) ? g.rawX : gx,
      rawZ: Number.isFinite(g.rawZ) ? g.rawZ : gz,
      nx,
      nz,
      rotY,
      cabinetX,
      cabinetZ,
      armScale,
      openRatio: 0,
    };
    gates.push(gateObj);

    const cellX = Math.floor(gx / GATE_CELL);
    const cellZ = Math.floor(gz / GATE_CELL);
    const k = cellKey(cellX, cellZ);
    let list = gateGrid.get(k);
    if (!list) {
      list = [];
      gateGrid.set(k, list);
    }
    list.push(gateId);
    return gateObj;
  }

  function addWallSegEntry(x0, z0, x1, z1, cat, halfThick = WALL_HALF_THICK, wallHeight = null) {
    if (!Number.isFinite(x0) || !Number.isFinite(z0) || !Number.isFinite(x1) || !Number.isFinite(z1)) return;
    if (Math.hypot(x1 - x0, z1 - z0) < 0.05) return;
    const segId = wallSegs.length;
    const minX = x0 < x1 ? x0 : x1;
    const maxX = x0 > x1 ? x0 : x1;
    const minZ = z0 < z1 ? z0 : z1;
    const maxZ = z0 > z1 ? z0 : z1;
    const ht = Number.isFinite(halfThick) && halfThick > 0.05 ? halfThick : WALL_HALF_THICK;
    const wh = Number.isFinite(wallHeight) && wallHeight > 0.2 ? wallHeight : (cat === 'gov' ? 2.5 : 2.25);
    wallSegs.push({
      ax: x0,
      az: z0,
      bx: x1,
      bz: z1,
      minX,
      maxX,
      minZ,
      maxZ,
      halfThick: ht,
      cat: cat || 'residential',
      wallHeight: wh,
    });

    const gx0 = Math.floor((minX - 1) / WALL_CELL);
    const gx1 = Math.floor((maxX + 1) / WALL_CELL);
    const gz0 = Math.floor((minZ - 1) / WALL_CELL);
    const gz1 = Math.floor((maxZ + 1) / WALL_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let list = wallGrid.get(k);
        if (!list) {
          list = [];
          wallGrid.set(k, list);
        }
        list.push(segId);
      }
    }
  }

  for (let dIdx = 0; dIdx < districts.length; dIdx++) {
    const d = districts[dIdx];
    const isRes = d.cat === 'residential';

    // 真实渲染器已接管的地块直接跳过回退生成，下面统一消费 builtCompoundWalls / builtCompoundGates
    if (builtCompoundDistrictIds && builtCompoundDistrictIds.has(d.id)) {
      continue;
    }

    // 与 ResidentialCompoundsBuilder 保持一致：剔除落入非居住区（如柳州站东广场）的重叠住宅小区
    if (isRes) {
      if (d.name && (d.name.includes('广场') || d.name.includes('站'))) continue;
      if (isInsideNonResDistrict(d.cx, d.cz)) continue;
    }

    // 1) 去重并索引此地块的互动大门
    const keptGates = [];
    if (GATE_CATEGORIES.has(d.cat) && d.gates.length > 0) {
      const sorted = [...d.gates].sort((a, b) => (b.main ? 1 : 0) - (a.main ? 1 : 0));
      for (let gIdx = 0; gIdx < sorted.length; gIdx++) {
        const rawG = sorted[gIdx];
        if (!rawG || !Number.isFinite(rawG.x) || !Number.isFinite(rawG.z)) continue;
        if (keptGates.some((kg) => Math.hypot(kg.rawX - rawG.x, kg.rawZ - rawG.z) < 14.0)) continue;

        const nLen = Math.hypot(rawG.nx || 0, rawG.nz || 1) || 1;
        const nx = (rawG.nx || 0) / nLen;
        const nz = (rawG.nz || 1) / nLen;

        let gx = rawG.x;
        let gz = rawG.z;
        if (roadClearance(gx, gz, 10) < 1.2) {
          gx -= nx * 1.8;
          gz -= nz * 1.8;
        }
        if (
          !isInsidePlinth(gx, gz, -6) ||
          isInsideLandmarkExclusion(gx, gz) ||
          isInWater(gx, gz) ||
          (isRes && isInsideNonResDistrict(gx, gz))
        ) {
          continue;
        }

        const gateObj = addGateEntry({
          districtId: d.id,
          districtName: d.name || '社区大院',
          cat: d.cat,
          main: Boolean(rawG.main),
          name: rawG.name,
          x: gx,
          z: gz,
          rawX: rawG.x,
          rawZ: rawG.z,
          nx,
          nz,
        });
        if (gateObj) keptGates.push(gateObj);
      }
    }

    // 2) 索引实心围墙线段（仅 residential / school / hospital / gov）
    if (!WALLED_CATEGORIES.has(d.cat)) continue;

    // 合并所有原始 gates + keptGates 作为 10m+ 自动通行开口（确保即使大门略偏移也能丝滑穿行）
    const openings = [];
    for (let k = 0; k < d.gates.length; k++) {
      const rg = d.gates[k];
      if (!rg || !Number.isFinite(rg.x) || !Number.isFinite(rg.z)) continue;
      openings.push({ x: rg.x, z: rg.z, halfGap: rg.main ? 6.5 : 5.2 });
    }
    for (let k = 0; k < keptGates.length; k++) {
      const kg = keptGates[k];
      openings.push({ x: kg.x, z: kg.z, halfGap: kg.main ? 6.5 : 5.2 });
    }

    function isInGateOpening(px, pz) {
      for (let k = 0; k < openings.length; k++) {
        const op = openings[k];
        const dx = px - op.x;
        const dz = pz - op.z;
        if (dx * dx + dz * dz < op.halfGap * op.halfGap) return true;
      }
      return false;
    }

    function isClearForWallPt(px, pz, rMargin) {
      if (!isInsidePlinth(px, pz, -6)) return false;
      if (isInsideLandmarkExclusion(px, pz)) return false;
      if (isInWater(px, pz)) return false;
      if (isRes && isInsideNonResDistrict(px, pz)) return false;
      if (sampleTerrainSlope(px, pz) > 0.35) return false;
      if (roadClearance(px, pz, 12) < rMargin) return false;
      if (
        viaductFootprint &&
        typeof viaductFootprint.clearanceToOther === 'function' &&
        viaductFootprint.clearanceToOther(px, pz, -1, -999, 1, 14) < 1.4
      ) {
        return false;
      }
      if (isPointInsideAnyBuilding(px, pz, 0.5)) return false;
      return true;
    }

    const ring = d.ring;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (!a || !b) continue;
      const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (edgeLen < 1.2) continue;

      const steps = Math.max(1, Math.ceil(edgeLen / WALL_SUBSEG_MAX));
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const x0 = a[0] + (b[0] - a[0]) * t0;
        const z0 = a[1] + (b[1] - a[1]) * t0;
        const x1 = a[0] + (b[0] - a[0]) * t1;
        const z1 = a[1] + (b[1] - a[1]) * t1;
        const mx = (x0 + x1) * 0.5;
        const mz = (z0 + z1) * 0.5;
        const q1x = x0 * 0.75 + x1 * 0.25;
        const q1z = z0 * 0.75 + z1 * 0.25;
        const q3x = x0 * 0.25 + x1 * 0.75;
        const q3z = z0 * 0.25 + z1 * 0.75;

        if (
          isInGateOpening(mx, mz) ||
          isInGateOpening(x0, z0) ||
          isInGateOpening(x1, z1) ||
          !isClearForWallPt(mx, mz, 1.2) ||
          !isClearForWallPt(x0, z0, 1.0) ||
          !isClearForWallPt(x1, z1, 1.0) ||
          roadClearance(q1x, q1z, 12) < 0.4 ||
          roadClearance(q3x, q3z, 12) < 0.4
        ) {
          continue;
        }

        addWallSegEntry(x0, z0, x1, z1, d.cat, WALL_HALF_THICK, d.cat === 'gov' ? 2.5 : 2.25);
      }
    }
  }

  // 消费 UrbanDistrictsLayer 真实渲染的大院大门与围墙线段（100% 消除空气墙与大门漂移）
  if (builtCompoundGates) {
    for (let i = 0; i < builtCompoundGates.length; i++) {
      const bg = builtCompoundGates[i];
      if (!bg) continue;
      const dRef = districtById.get(bg.districtId);
      addGateEntry({
        districtId: bg.districtId,
        districtName: bg.districtName || (dRef && dRef.name) || '社区大院',
        cat: bg.cat || (dRef && dRef.cat) || 'residential',
        main: Boolean(bg.main),
        name: bg.name,
        x: bg.x,
        z: bg.z,
        rawX: bg.rawX,
        rawZ: bg.rawZ,
        nx: bg.nx,
        nz: bg.nz,
      });
    }
  }
  if (builtCompoundWalls) {
    for (let i = 0; i < builtCompoundWalls.length; i++) {
      const bw = builtCompoundWalls[i];
      if (!bw) continue;
      const dRef = districtById.get(bw.districtId);
      const cat = bw.cat || (dRef && dRef.cat) || 'residential';
      addWallSegEntry(bw.x1, bw.z1, bw.x2, bw.z2, cat, bw.halfThick ?? WALL_HALF_THICK, bw.wallHeight ?? null);
    }
  }

  const wallVisited = new Uint32Array(Math.max(1, wallSegs.length));
  let wallStamp = 1;
  const _probeClosest = { x: 0, z: 0 };
  const _probeTmp = { x: 0, z: 0 };

  /**
   * 围墙前向探测（供人物攀爬/翻越跑酷系统使用）
   * @param {number} x
   * @param {number} y
   * @param {number} z
   * @param {number} dirX
   * @param {number} dirZ
   * @param {number} [maxDist=1.25]
   */
  function probeWallAhead(x, y, z, dirX, dirZ, maxDist = 1.25) {
    if (
      wallSegs.length === 0 ||
      !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
      !Number.isFinite(dirX) || !Number.isFinite(dirZ)
    ) {
      return null;
    }
    const dLen = Math.hypot(dirX, dirZ);
    if (dLen < 1e-5) return null;
    const ux = dirX / dLen;
    const uz = dirZ / dLen;
    const mDist = Number.isFinite(maxDist) && maxDist > 0.1 ? maxDist : 1.25;

    const p0x = x + ux * 0.05;
    const p0z = z + uz * 0.05;
    const p1x = x + ux * mDist;
    const p1z = z + uz * mDist;
    const pmx = x + ux * (mDist * 0.5);
    const pmz = z + uz * (mDist * 0.5);

    const proxMax = 0.45;
    const proxMaxSq = proxMax * proxMax;
    const pad = proxMax + 0.15;
    const rMinX = Math.min(p0x, p1x) - pad;
    const rMaxX = Math.max(p0x, p1x) + pad;
    const rMinZ = Math.min(p0z, p1z) - pad;
    const rMaxZ = Math.max(p0z, p1z) + pad;

    const wgx0 = Math.floor(rMinX / WALL_CELL);
    const wgx1 = Math.floor(rMaxX / WALL_CELL);
    const wgz0 = Math.floor(rMinZ / WALL_CELL);
    const wgz1 = Math.floor(rMaxZ / WALL_CELL);

    wallStamp++;
    if (wallStamp === 0xffffffff) {
      wallVisited.fill(0);
      wallStamp = 1;
    }

    let bestSeg = null;
    let bestScore = Infinity;
    let bestDist = Infinity;
    let bestHitX = 0;
    let bestHitZ = 0;

    for (let gx = wgx0; gx <= wgx1; gx++) {
      for (let gz = wgz0; gz <= wgz1; gz++) {
        const list = wallGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const id = list[i];
          if (wallVisited[id] === wallStamp) continue;
          wallVisited[id] = wallStamp;

          const s = wallSegs[id];
          if (s.maxX < rMinX || s.minX > rMaxX || s.maxZ < rMinZ || s.minZ > rMaxZ) {
            continue;
          }

          let matched = false;
          let candDist = Infinity;
          let candPerp = Infinity;
          let hx = 0;
          let hz = 0;

          // 1) 精确 2D 射线-线段相交检测（t ∈ [0.05, mDist]）
          const sx = s.bx - s.ax;
          const sz = s.bz - s.az;
          const denom = ux * sz - uz * sx;
          if (Math.abs(denom) > 1e-7) {
            const rx = s.ax - x;
            const rz = s.az - z;
            const t = (rx * sz - rz * sx) / denom;
            const u = (rx * uz - rz * ux) / denom;
            if (t >= 0.05 && t <= mDist && u >= -0.02 && u <= 1.02) {
              const uc = clamp(u, 0, 1);
              hx = s.ax + uc * sx;
              hz = s.az + uc * sz;
              candDist = t;
              candPerp = 0;
              matched = true;
            }
          }

          // 2) 极近距离兜底检测（射线与围墙线段最小距离 < 0.45m）
          if (!matched) {
            let minDSq = distSqPointToSeg2D(p1x, p1z, s.ax, s.az, s.bx, s.bz, _probeClosest);
            let cx = _probeClosest.x;
            let cz = _probeClosest.z;

            const dMidSq = distSqPointToSeg2D(pmx, pmz, s.ax, s.az, s.bx, s.bz, _probeTmp);
            if (dMidSq < minDSq) {
              minDSq = dMidSq;
              cx = _probeTmp.x;
              cz = _probeTmp.z;
            }

            const d0Sq = distSqPointToSeg2D(p0x, p0z, s.ax, s.az, s.bx, s.bz, _probeTmp);
            if (d0Sq < minDSq) {
              minDSq = d0Sq;
              cx = _probeTmp.x;
              cz = _probeTmp.z;
            }

            const dASq = distSqPointToSeg2D(s.ax, s.az, p0x, p0z, p1x, p1z, null);
            if (dASq < minDSq) {
              minDSq = dASq;
              cx = s.ax;
              cz = s.az;
            }

            const dBSq = distSqPointToSeg2D(s.bx, s.bz, p0x, p0z, p1x, p1z, null);
            if (dBSq < minDSq) {
              minDSq = dBSq;
              cx = s.bx;
              cz = s.bz;
            }

            if (minDSq < proxMaxSq) {
              const along = (cx - x) * ux + (cz - z) * uz;
              if (along >= 0.05 && along <= mDist + proxMax) {
                hx = cx;
                hz = cz;
                candDist = clamp(along, 0.05, mDist);
                candPerp = Math.sqrt(minDSq);
                matched = true;
              }
            }
          }

          if (!matched) continue;
          const score = candDist + candPerp * 0.5;
          if (score < bestScore) {
            bestScore = score;
            bestDist = candDist;
            bestHitX = hx;
            bestHitZ = hz;
            bestSeg = s;
          }
        }
      }
    }

    if (!bestSeg) return null;

    // 计算指向玩家一侧的墙体法线
    const segDx = bestSeg.bx - bestSeg.ax;
    const segDz = bestSeg.bz - bestSeg.az;
    const segLen = Math.hypot(segDx, segDz) || 1;
    let nx = -segDz / segLen;
    let nz = segDx / segLen;
    const toPlayerX = x - bestHitX;
    const toPlayerZ = z - bestHitZ;
    const sideDot = toPlayerX * nx + toPlayerZ * nz;
    if (Math.abs(sideDot) > 1e-4) {
      if (sideDot < 0) {
        nx = -nx;
        nz = -nz;
      }
    } else if (-ux * nx - uz * nz < 0) {
      nx = -nx;
      nz = -nz;
    }

    const baseY = sampleTerrainY(bestHitX, bestHitZ);
    const wallHeight = Number.isFinite(bestSeg.wallHeight)
      ? bestSeg.wallHeight
      : (bestSeg.cat === 'gov' ? 2.5 : 2.25);
    const topY = baseY + wallHeight;

    // 墙另一侧翻越落点（沿朝向越过墙中心 +1.05m，若斜角过浅则补足沿墙外法线至少 0.75m）
    let landX = bestHitX + ux * 1.05;
    let landZ = bestHitZ + uz * 1.05;
    const pastWall = (landX - bestHitX) * (-nx) + (landZ - bestHitZ) * (-nz);
    if (pastWall < 0.75) {
      const extra = 0.75 - pastWall;
      landX -= nx * extra;
      landZ -= nz * extra;
    }

    if (landX < minBoundX || landX > maxBoundX || landZ < minBoundZ || landZ > maxBoundZ) {
      return null;
    }

    const landSurf = sampleWalkableY(landX, landZ, baseY + 0.5, { stepUp: 1.4 });
    if (!landSurf || landSurf.inWaterBlocked || !Number.isFinite(landSurf.y)) {
      return null;
    }
    if (isPointInsideAnyBuilding(landX, landZ, 0.35)) {
      return null;
    }

    return {
      kind: 'compound_wall',
      dist: bestDist,
      hitX: bestHitX,
      hitZ: bestHitZ,
      normalX: nx,
      normalZ: nz,
      topY,
      baseY,
      landX,
      landZ,
      landY: landSurf.y,
    };
  }

  /* --------------------------------------------------------------------------
   * A2b. 通用动态/自定义地表与边界碰撞注册池（水上动态浮台 / 马鞍山盘山赛道护栏等）
   * -------------------------------------------------------------------------- */
  const customSurfaceProviders = new Map([['liudong-plaza',plazaSurface]]);

  function registerCustomSurfaceProvider(id, provider) {
    if (!id || !provider || typeof provider !== 'object') return false;
    customSurfaceProviders.set(String(id), provider);
    return true;
  }

  // 仅处理自定义地表附带的镜头遮挡。每帧至多一次，不参与角色与车辆的移动判定。
  function limitCameraDistance(x, y, z, dx, dy, dz, distance) {
    for (const provider of customSurfaceProviders.values()) {
      if (!provider.limitCameraDistance) continue;
      const cap = provider.limitCameraDistance(x, y, z, dx, dy, dz, distance);
      if (Number.isFinite(cap) && cap > 0 && cap < distance) distance = cap;
    }
    return distance;
  }

  function unregisterCustomSurfaceProvider(id) {
    if (!id) return false;
    return customSurfaceProviders.delete(String(id));
  }

  /* --------------------------------------------------------------------------
   * A3. O2O 玻璃门店核心轮廓（16m 空间哈希，保留门前露台与环店通道畅通，防止直穿吧台与后墙）
   * -------------------------------------------------------------------------- */
  let sponsorBoxes = [];
  const sponsorGrid = new Map();
  let sponsorVisited = new Uint32Array(1);
  let sponsorStamp = 1;
  let lastSponsorCount = -1;

  function syncSponsorFootprints() {
    if (!sponsorLayer || !sponsorLayer.userData || typeof sponsorLayer.userData.getSponsors !== 'function') {
      sponsorBoxes = [];
      sponsorGrid.clear();
      lastSponsorCount = 0;
      return;
    }
    const list = sponsorLayer.userData.getSponsors() || [];
    if (list.length === lastSponsorCount && sponsorBoxes.length > 0) return;
    lastSponsorCount = list.length;
    const boxes = [];
    sponsorGrid.clear();
    for (let i = 0; i < list.length; i++) {
      const sp = list[i];
      if (!sp || !sp.storefront || sp.storefront.enabled === false || !Array.isArray(sp.coords)) continue;
      const cx = Number(sp.coords[0]);
      const cz = Number(sp.coords[1]);
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
      const yaw = Number.isFinite(sp.yaw) ? sp.yaw : 0;
      const w = Math.max(2.5, (Number(sp.storefront.width) || 11) - 0.8);
      const d = Math.max(2.0, (Number(sp.storefront.depth) || 8) - 0.8);
      const hw = w * 0.5;
      const hd = d * 0.5;
      const boundR = Math.hypot(hw, hd) + 1.2;
      const idx = boxes.length;
      boxes.push({
        id: sp.id,
        name: sp.name || 'O2O门店',
        cx,
        cz,
        hw,
        hd,
        cos: Math.cos(yaw),
        sin: Math.sin(yaw),
        boundR,
      });
      const gx0 = Math.floor((cx - boundR - DYN_CELL_EPS) / DYN_CELL);
      const gx1 = Math.floor((cx + boundR + DYN_CELL_EPS) / DYN_CELL);
      const gz0 = Math.floor((cz - boundR - DYN_CELL_EPS) / DYN_CELL);
      const gz1 = Math.floor((cz + boundR + DYN_CELL_EPS) / DYN_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = cellKey(gx, gz);
          let cellList = sponsorGrid.get(k);
          if (!cellList) {
            cellList = [];
            sponsorGrid.set(k, cellList);
          }
          cellList.push(idx);
        }
      }
    }
    sponsorBoxes = boxes;
    if (sponsorVisited.length < Math.max(1, boxes.length)) {
      sponsorVisited = new Uint32Array(Math.max(1, boxes.length));
      sponsorStamp = 1;
    }
  }
  syncSponsorFootprints();

  /* --------------------------------------------------------------------------
   * B. 60m 空间分桶多层可行走网格索引（Bridges / Approaches / Viaducts / Landmarks / Urban）
   * -------------------------------------------------------------------------- */
  const walkableMeshes = [];
  const walkableGrid = new Map();
  const registeredWalkableSet = new Set();
  const _tmpBox = new THREE.Box3();
  const BRIDGE_APPROACH_NAME_RE = /^BridgeHeadApproaches/i;
  const GROUND_ROAD_WALKABLE_NAME_RE =
    /^(?:MajorRoadCarriageway|MinorRoadCarriageway|RaisedSidewalks3D|PedestrianFootways)(?:$|_)/i;
  const FLAT_URBAN_PARK_NAME_RE = /^FlatUrbanParksMesh(?:$|_)/i;

  function isBridgeApproachMesh(obj) {
    if (!obj) return false;
    if (obj.userData?.walkable === false || obj.userData?.isBridgeApproachParapet === true) return false;
    if (obj.name && /parapet/i.test(obj.name)) return false;
    if (obj.userData?.isBridgeApproach === true) return true;
    if (obj.name && BRIDGE_APPROACH_NAME_RE.test(obj.name)) return true;
    if (obj.userData?.tileOf && BRIDGE_APPROACH_NAME_RE.test(obj.userData.tileOf)) return true;
    return false;
  }

  function isGroundRoadWalkableMesh(obj) {
    if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return false;
    if (obj.userData?.walkable === false || obj.userData?.obstacle === true || obj.userData?.isBridgeApproachParapet === true) return false;
    if (isBridgeApproachMesh(obj)) return false;
    if (obj.userData?.walkable === true) return true;
    const baseName = (obj.userData && obj.userData.tileOf) || obj.name || '';
    if (!baseName) return false;
    return GROUND_ROAD_WALKABLE_NAME_RE.test(baseName);
  }

  function isFlatUrbanParkMesh(obj) {
    if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return false;
    if (obj.userData?.walkable === false) return false;
    const baseName = (obj.userData && obj.userData.tileOf) || obj.name || '';
    if (!baseName) return false;
    return FLAT_URBAN_PARK_NAME_RE.test(baseName);
  }

  function isEmbankmentCopingMesh(obj) {
    if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return false;
    if (obj.userData?.walkable === false) return false;
    const baseName = (obj.userData && obj.userData.tileOf) || obj.name || '';
    return /^EmbankmentCopingCap$/i.test(baseName);
  }

  function registerWalkableMesh(obj, surfaceType, layerOpts = null) {
    if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return false;
    if (registeredWalkableSet.has(obj)) return false;

    const forceInclude = Boolean(layerOpts && layerOpts.forceInclude);
    if (!forceInclude && !classifyWalkableObject(obj)) return false;

    obj.updateMatrixWorld(true);
    if (!getWorldBox3Fast(obj, _tmpBox)) return false;
    const sizeX = _tmpBox.max.x - _tmpBox.min.x;
    const sizeY = _tmpBox.max.y - _tmpBox.min.y;
    const sizeZ = _tmpBox.max.z - _tmpBox.min.z;

    // 过滤过细的柱子、栏杆、灯杆与垂直薄片墙
    if (sizeX < 0.45 && sizeZ < 0.45) return false;
    if ((sizeX < 0.22 || sizeZ < 0.22) && sizeY > 1.2) return false;
    if (sizeX * sizeZ < 0.35) return false;

    const isUrban = Boolean(layerOpts && layerOpts.isUrban);
    const isGroundRoad = Boolean(layerOpts && layerOpts.isGroundRoad);
    const meshId = walkableMeshes.length;
    const entry = {
      id: meshId,
      mesh: obj,
      name: obj.name || (obj.parent && obj.parent.name) || surfaceType,
      surfaceType,
      isUrban,
      isGroundRoad,
      minX: _tmpBox.min.x,
      maxX: _tmpBox.max.x,
      minY: _tmpBox.min.y,
      maxY: _tmpBox.max.y,
      minZ: _tmpBox.min.z,
      maxZ: _tmpBox.max.z,
      triIndex: null,
      largeTris: null,
    };
    walkableMeshes.push(entry);
    registeredWalkableSet.add(obj);

    const gx0 = Math.floor(entry.minX / WALKABLE_CELL);
    const gx1 = Math.floor(entry.maxX / WALKABLE_CELL);
    const gz0 = Math.floor(entry.minZ / WALKABLE_CELL);
    const gz1 = Math.floor(entry.maxZ / WALKABLE_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let list = walkableGrid.get(k);
        if (!list) {
          list = [];
          walkableGrid.set(k, list);
        }
        list.push(meshId);
      }
    }
    return true;
  }

  function registerWalkableLayer(root, surfaceType, layerOpts = null) {
    if (!root || typeof root.traverse !== 'function') return;
    const filterFn = layerOpts && typeof layerOpts.filter === 'function' ? layerOpts.filter : null;
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!obj || !obj.isMesh || obj.isInstancedMesh || !obj.geometry) return;
      if (filterFn && !filterFn(obj)) return;
      registerWalkableMesh(obj, surfaceType, layerOpts);
    });
  }

  registerWalkableLayer(bridgesLayer, 'bridge');
  registerWalkableLayer(viaductLayer, 'bridge');
  // 注册跨江大桥桥头引桥坡道网格（'bridge'）与全城地面道路/人行道/步行道网格（'road'），均兼容 DetailTiler 拆块
  if (roadLayer) {
    registerWalkableLayer(roadLayer, 'bridge', {
      filter: isBridgeApproachMesh,
      forceInclude: true,
    });
    registerWalkableLayer(roadLayer, 'road', {
      filter: isGroundRoadWalkableMesh,
      forceInclude: true,
      isGroundRoad: true,
    });
  }
  if (roadShared && Array.isArray(roadShared.bridgeApproachMeshes)) {
    for (let i = 0; i < roadShared.bridgeApproachMeshes.length; i++) {
      const m = roadShared.bridgeApproachMeshes[i];
      if (!m || !m.isMesh || !m.geometry) continue;
      // 若已传入 roadLayer，跳过被 DetailTiler 拆块移除的孤立原网格（其子块已在上面通过 roadLayer 注册）
      if (roadLayer && !m.parent) continue;
      registerWalkableMesh(m, 'bridge', { forceInclude: true });
    }
  }
  registerWalkableLayer(landmarksLayer, 'landmark');
  registerWalkableLayer(urbanLayer, 'road', { isUrban: true });
  // 注册城区平地公园草地台地（FlatUrbanParksMesh）与滨江驳岸压顶石盖板（EmbankmentCopingCap，+0.26m 宽 2.18m）
  if (terrainLayer) {
    registerWalkableLayer(terrainLayer, 'terrain', {
      filter: isFlatUrbanParkMesh,
      forceInclude: true,
    });
    registerWalkableLayer(terrainLayer, 'stone', {
      filter: isEmbankmentCopingMesh,
      forceInclude: true,
    });
  }

  // 预提取跨江桥头物理切面与引桥端头，仅用于桥头主桥/引桥 ±1.2m 极窄接缝补漏（严禁在引桥外侧或分叉缺口生成隐形空气地板）
  const stage3ApproachRuns =
    roadShared && Array.isArray(roadShared.approachRuns) ? roadShared.approachRuns : null;
  const stage3ShoreCutPlanes =
    roadShared && Array.isArray(roadShared.shoreCutPlanes) ? roadShared.shoreCutPlanes : null;

  const SEAM_ALONG_MAX = 1.2;
  const SEAM_EDGE_INSET = 0.25;

  function sampleStage3ApproachFallbackY(x, z, refY, hasRef, stepUp, terrainY, wet) {
    if (!stage3ShoreCutPlanes && !stage3ApproachRuns) return -Infinity;

    let hitY = -Infinity;
    let bestAlongAbs = Infinity;

    // 1) 优先匹配双幅桥头物理切面（shoreCutPlanes）：仅允许纵向 |along| <= 1.2m 且横向严格在真实沥青宽以内（asphaltW*0.5 - 0.25m）
    if (stage3ShoreCutPlanes && stage3ShoreCutPlanes.length > 0) {
      for (let i = 0; i < stage3ShoreCutPlanes.length; i++) {
        const cp = stage3ShoreCutPlanes[i];
        if (!cp || !Array.isArray(cp.center) || !Array.isArray(cp.axisToRiver) || !Number.isFinite(cp.y)) continue;
        const cx = cp.center[0];
        const cz = cp.center[1];
        const ax = cp.axisToRiver[0];
        const az = cp.axisToRiver[1];
        const aLen = Math.hypot(ax, az);
        if (aLen < 1e-6) continue;
        const ux = ax / aLen;
        const uz = az / aLen;
        const rx = -uz;
        const rz = ux;

        const dx = x - cx;
        const dz = z - cz;
        const alongAbs = Math.abs(dx * ux + dz * uz);
        if (alongAbs > SEAM_ALONG_MAX) continue;

        const maxLat = Math.max(0.5, (Number.isFinite(cp.asphaltW) ? cp.asphaltW * 0.5 : 6.0) - SEAM_EDGE_INSET);
        const lat = Math.abs(dx * rx + dz * rz);
        if (lat > maxLat) continue;

        if (alongAbs < bestAlongAbs) {
          bestAlongAbs = alongAbs;
          hitY = cp.y;
        }
      }
    }

    // 2) 单幅桥头兜底：仅检查每条引桥的江岸端头 pts[0]（桥头接缝处 ±1.2m，横向严格在 hw - 0.25m 以内），绝不覆盖引桥中段、外侧或分叉缺口
    if (!Number.isFinite(hitY) && stage3ApproachRuns && stage3ApproachRuns.length > 0) {
      for (let rIdx = 0; rIdx < stage3ApproachRuns.length; rIdx++) {
        const run = stage3ApproachRuns[rIdx];
        const pts = run && run.pts;
        if (!pts || pts.length < 2 || !run.yArr || !Number.isFinite(run.yArr[0])) continue;
        const p0 = pts[0];
        const p1 = pts[1];
        const segX = p1[0] - p0[0];
        const segZ = p1[1] - p0[1];
        const segLen = Math.hypot(segX, segZ);
        if (segLen < 1e-5) continue;
        const tx = segX / segLen;
        const tz = segZ / segLen;
        const rx = -tz;
        const rz = tx;

        const dx = x - p0[0];
        const dz = z - p0[1];
        const alongAbs = Math.abs(dx * tx + dz * tz);
        if (alongAbs > SEAM_ALONG_MAX) continue;

        const hw = Number.isFinite(run.halfW) ? run.halfW : 6.0;
        const maxLat = Math.max(0.5, hw - SEAM_EDGE_INSET);
        const lat = Math.abs(dx * rx + dz * rz);
        if (lat > maxLat) continue;

        if (alongAbs < bestAlongAbs) {
          bestAlongAbs = alongAbs;
          hitY = run.yArr[0];
        }
      }
    }

    if (!Number.isFinite(hitY)) return -Infinity;

    if (hasRef) {
      // 严禁把桥下穿行者吸上桥：仅当引桥接缝高度接近当前 refY（<= refY + stepUp 且 >= refY - 1.5）时才补缝
      if (hitY > refY + stepUp || hitY < refY - 1.5) return -Infinity;
      if (hitY < terrainY - 0.15) return -Infinity;
      return hitY;
    }

    // 无 refY 查询时，仅在水岸接缝上方补漏
    if (wet && hitY > terrainY + 0.25) {
      return hitY;
    }
    return -Infinity;
  }

  const MICRO_SEAM_PAIRS = Object.freeze([
    [0.16, 0],
    [0, 0.16],
    [0.12, 0.12],
    [0.12, -0.12],
  ]);

  // 可行走三角索引 LRU 容量封顶（最多常驻 48 个非空网格索引，超限释放远距 triIndex 下次按需重建，防全城跑图堆膨胀）
  const MAX_TRI_INDEX_CACHE = 48;
  const triIndexLru = new Map();

  function getOrBuildTriIndex(entry) {
    let triIndex = entry.triIndex;
    if (!triIndex) {
      triIndex = buildWalkableTriIndex(entry);
    }
    if (!triIndex.empty) {
      if (triIndexLru.has(entry)) {
        triIndexLru.delete(entry);
      }
      triIndexLru.set(entry, true);
      while (triIndexLru.size > MAX_TRI_INDEX_CACHE) {
        const oldest = triIndexLru.keys().next().value;
        triIndexLru.delete(oldest);
        if (oldest && oldest !== entry) {
          oldest.triIndex = null;
          oldest.largeTris = null;
        }
      }
    }
    return triIndex;
  }

  function sampleWalkablePoint(x, z, refY, hasRef, stepUp) {
    const terrainY = sampleTerrainY(x, z);
    const maxAllowedY = hasRef ? Math.max(refY + stepUp, terrainY + stepUp) : Infinity;
    const meshMaxY = hasRef ? refY + stepUp : Infinity;
    // urbanLayer 仅保留贴地铺装/低台阶/球场台基，严格剔除 > terrainY + 1.4m 的门楼顶棚/雨棚/廊架横梁/岗亭顶
    const urbanCapY = terrainY + 1.4;
    const waterInfo = getWaterSurfaceInfo(x, z, terrainY);
    const wet = waterInfo.inWater;
    const localWaterY = waterInfo.surfaceY;
    const isRiverWater = waterInfo.isRiver;

    let bestMeshY = -Infinity;
    let bestSurfaceType = null;
    let bestMeshName = null;

    const gx = Math.floor(x / WALKABLE_CELL);
    const gz = Math.floor(z / WALKABLE_CELL);
    const cellList = walkableGrid.get(cellKey(gx, gz));

    if (cellList && cellList.length > 0) {
      const subKey = cellKey(Math.floor(x / TRI_SUBCELL), Math.floor(z / TRI_SUBCELL));
      for (let i = 0; i < cellList.length; i++) {
        const entry = walkableMeshes[cellList[i]];
        // 桥面/引桥始终参与物理采样；其他静态可行走面不受 DetailTiler 视距裁剪影响，仅跳过显式禁用碰撞的对象
        if (entry.surfaceType !== 'bridge' && entry.mesh.userData && entry.mesh.userData.collisionDisabled === true) {
          continue;
        }
        if (x < entry.minX - 0.05 || x > entry.maxX + 0.05 || z < entry.minZ - 0.05 || z > entry.maxZ + 0.05) {
          continue;
        }
        const entryMaxY = entry.isUrban ? Math.min(meshMaxY, urbanCapY) : meshMaxY;
        if (entry.minY > entryMaxY + 0.05) continue;
        if (entry.maxY < bestMeshY) continue;

        const triIndex = getOrBuildTriIndex(entry);
        if (triIndex.empty) continue;

        const tris = triIndex.tris;
        const subBucket = triIndex.grid.get(subKey);
        if (subBucket) {
          for (let k = 0; k < subBucket.length; k++) {
            const hy = sampleTriVerticalY(tris, subBucket[k], x, z, entryMaxY);
            if (hy > bestMeshY) {
              bestMeshY = hy;
              bestSurfaceType = entry.surfaceType;
              bestMeshName = entry.name;
            }
          }
        }
        if (triIndex.largeTris) {
          const lt = triIndex.largeTris;
          for (let k = 0; k < lt.length; k++) {
            const hy = sampleTriVerticalY(tris, lt[k], x, z, entryMaxY);
            if (hy > bestMeshY) {
              bestMeshY = hy;
              bestSurfaceType = entry.surfaceType;
              bestMeshName = entry.name;
            }
          }
        }
      }

      // 地面道路防陷路基兜底：若玩家掉到裸 terrainY（未命中任何下穿路面/地标/桥面），
      // 且头顶 0.5m~2.6m 内就是普通地面道路/人行道（isGroundRoad，绝不含高架桥/地标顶/建筑顶），
      // 自动抬升回地面沥青/人行道顶面，避免卡在垫高马路肚子里半身下陷
      if (hasRef && !wet && bestMeshY === -Infinity) {
        const roadRecoverMaxY = Math.min(refY + 2.6, terrainY + 2.8);
        if (roadRecoverMaxY > meshMaxY + 0.02) {
          let recoverY = Infinity;
          let recoverName = null;
          for (let i = 0; i < cellList.length; i++) {
            const entry = walkableMeshes[cellList[i]];
            if (!entry.isGroundRoad) continue;
            if (entry.mesh.userData && entry.mesh.userData.collisionDisabled === true) continue;
            if (x < entry.minX - 0.05 || x > entry.maxX + 0.05 || z < entry.minZ - 0.05 || z > entry.maxZ + 0.05) {
              continue;
            }
            if (entry.minY > roadRecoverMaxY + 0.05 || entry.maxY < meshMaxY) continue;

            const triIndex = getOrBuildTriIndex(entry);
            if (triIndex.empty) continue;

            const tris = triIndex.tris;
            const subBucket = triIndex.grid.get(subKey);
            if (subBucket) {
              for (let k = 0; k < subBucket.length; k++) {
                const hy = sampleTriVerticalY(tris, subBucket[k], x, z, roadRecoverMaxY);
                if (hy > meshMaxY && hy >= terrainY - 0.15 && hy < recoverY) {
                  recoverY = hy;
                  recoverName = entry.name;
                }
              }
            }
            if (triIndex.largeTris) {
              const lt = triIndex.largeTris;
              for (let k = 0; k < lt.length; k++) {
                const hy = sampleTriVerticalY(tris, lt[k], x, z, roadRecoverMaxY);
                if (hy > meshMaxY && hy >= terrainY - 0.15 && hy < recoverY) {
                  recoverY = hy;
                  recoverName = entry.name;
                }
              }
            }
          }
          if (Number.isFinite(recoverY)) {
            bestMeshY = recoverY;
            bestSurfaceType = 'road';
            bestMeshName = recoverName;
          }
        }
      }
    }

    // 跨江桥头极窄物理接缝兜底（仅当真实桥面三角未命中时才在 ±1.2m 桥头切面宽内补缝，严禁造出浮空空气地板）
    if (bestMeshY === -Infinity || (hasRef && bestMeshY < refY - 1.0)) {
      const approachFallbackY = sampleStage3ApproachFallbackY(x, z, refY, hasRef, stepUp, terrainY, wet);
      if (approachFallbackY > bestMeshY + 0.05 && approachFallbackY <= meshMaxY) {
        bestMeshY = approachFallbackY;
        bestSurfaceType = 'bridge';
        bestMeshName = 'BridgeHeadApproachesSeamFallback';
      }
    }

    // 位于江河/池塘内时：仅当存在高于当地水面安全净空（江面 +0.35m / 内湖 +0.15m）的有效桥梁/挑台/码头网格命中才允许通行
    if (wet) {
      const minDryY = isRiverWater ? localWaterY + 0.35 : localWaterY + 0.15;
      if (bestMeshY >= minDryY && bestMeshY <= maxAllowedY) {
        return {
          y: bestMeshY,
          surfaceType: bestSurfaceType || 'bridge',
          hitMeshName: bestMeshName,
          inWaterBlocked: false,
          terrainY,
        };
      }
      return {
        y: Number.isFinite(refY) ? refY : Math.max(terrainY, localWaterY),
        surfaceType: 'water',
        hitMeshName: null,
        inWaterBlocked: true,
        terrainY,
      };
    }

    // 陆地区域：取不高于 maxAllowedY 的最高可行走表面（网格优先于低 0.18m 以内的原始地形）
    if (bestMeshY > -Infinity && bestMeshY >= terrainY - 0.18) {
      return {
        y: bestMeshY,
        surfaceType: bestSurfaceType || 'landmark',
        hitMeshName: bestMeshName,
        inWaterBlocked: false,
        terrainY,
      };
    }

    return {
      y: terrainY,
      surfaceType: 'terrain',
      hitMeshName: null,
      inWaterBlocked: false,
      terrainY,
    };
  }

  /**
   * 垂直向下查询可行走表面高度
   * @param {number} x
   * @param {number} z
   * @param {number|null} [refY=null] 玩家当前参考高度（用于多层立交/广场分层判定）
   * @param {object} [opts] { stepUp=1.35, minY=-Infinity }
   */
  function sampleWalkableY(x, z, refY = null, opts = null) {
    const underpass = sampleWenchangUnderpass(x, z, mapCtx, refY);
    if (underpass) return underpass;
    const stepUp = opts && Number.isFinite(opts.stepUp) ? opts.stepUp : 1.35;
    const hasRef = Number.isFinite(refY);
    const res = sampleWalkablePoint(x, z, refY, hasRef, stepUp);

    let baseRes = res;

    // 全城板块微拼缝桥接保护：当中心点骤降 > 0.8m（或误落水）时，探测 4 组对向邻点（±0.16m / 对角 ±0.12m）；
    // 仅当某组对向两点均位于 refY 齐平的可行走面上（说明跨在 1~28cm 板块拼缝上而非真正悬崖/平台边缘）才平滑桥接，
    // 彻底消除风情港斜向拼缝等地标/桥面微缝掉穿与 ledgeGuard 空气墙，同时严格保留真实边缘防坠落
    if (hasRef && (res.inWaterBlocked || res.y < refY - 0.8)) {
      const minSeamY = refY - 0.8;
      let bestBridgeY = -Infinity;
      let bestBridgeType = null;
      let bestBridgeName = null;

      for (let i = 0; i < MICRO_SEAM_PAIRS.length; i++) {
        const dx = MICRO_SEAM_PAIRS[i][0];
        const dz = MICRO_SEAM_PAIRS[i][1];
        const rA = sampleWalkablePoint(x - dx, z - dz, refY, true, stepUp);
        if (rA.inWaterBlocked || rA.y < minSeamY) continue;
        const rB = sampleWalkablePoint(x + dx, z + dz, refY, true, stepUp);
        if (rB.inWaterBlocked || rB.y < minSeamY) continue;
        if (Math.abs(rA.y - rB.y) > 0.6) continue;

        const avgY = (rA.y + rB.y) * 0.5;
        if (avgY > bestBridgeY) {
          bestBridgeY = avgY;
          bestBridgeType = rA.surfaceType !== 'terrain' ? rA.surfaceType : rB.surfaceType;
          bestBridgeName = rA.hitMeshName || rB.hitMeshName;
        }
      }

      if (bestBridgeY > -Infinity) {
        baseRes = {
          y: bestBridgeY,
          surfaceType: bestBridgeType || 'landmark',
          hitMeshName: bestBridgeName || null,
          inWaterBlocked: false,
          terrainY: res.terrainY,
        };
      }
    }

    // 自定义动态地表提供者（水上动态浮台、弹跳垫、盘山赛道桥面等）
    if (customSurfaceProviders.size > 0) {
      const minAllowedY = opts && Number.isFinite(opts.minY) ? opts.minY : -Infinity;
      let bestCustom = null;

      for (const [providerId, provider] of customSurfaceProviders) {
        if (!provider || typeof provider.sampleSurface !== 'function') continue;
        const hit = provider.sampleSurface(x, z, refY, opts);
        if (!hit || !Number.isFinite(hit.y)) continue;
        if (hit.y < minAllowedY) continue;
        if (hasRef && hit.y > refY + stepUp && !hit.ignoreStepUp) continue;

        const hitBlocked = Boolean(hit.inWaterBlocked);
        if (hitBlocked) continue;

        const canOverrideWater = baseRes.inWaterBlocked && hit.overrideWater !== false;
        const isHigherOrEqual = !baseRes.inWaterBlocked && (hit.y >= baseRes.y - 0.05 || hit.forceOverride === true);
        if (!canOverrideWater && !isHigherOrEqual) continue;

        if (!bestCustom || hit.y > bestCustom.y) {
          bestCustom = {
            y: hit.y,
            surfaceType: hit.surfaceType || 'custom',
            hitMeshName: hit.surfaceName || hit.hitMeshName || null,
            surfaceName: hit.surfaceName || hit.hitMeshName || null,
            overrideWater: hit.overrideWater !== false,
            inWaterBlocked: false,
            isWaterVoid: Boolean(hit.isWaterVoid),
            terrainY: baseRes.terrainY,
            carryX: Number.isFinite(hit.carryX) ? hit.carryX : 0,
            carryZ: Number.isFinite(hit.carryZ) ? hit.carryZ : 0,
            bounceVy: Number.isFinite(hit.bounceVy) ? hit.bounceVy : 0,
            bounceMode: typeof hit.bounceMode === 'string' ? hit.bounceMode : null,
            pushX: Number.isFinite(hit.pushX) ? hit.pushX : 0,
            pushZ: Number.isFinite(hit.pushZ) ? hit.pushZ : 0,
            angularVel: Number.isFinite(hit.angularVel) ? hit.angularVel : 0,
            pivotX: Number.isFinite(hit.pivotX) ? hit.pivotX : 0,
            pivotZ: Number.isFinite(hit.pivotZ) ? hit.pivotZ : 0,
            friction: Number.isFinite(hit.friction) ? hit.friction : null,
            slopeSlideX: Number.isFinite(hit.slopeSlideX) ? hit.slopeSlideX : 0,
            slopeSlideZ: Number.isFinite(hit.slopeSlideZ) ? hit.slopeSlideZ : 0,
            tiltAngle: Number.isFinite(hit.tiltAngle) ? hit.tiltAngle : 0,
            ignoreStepUp: Boolean(hit.ignoreStepUp),
            forceOverride: Boolean(hit.forceOverride),
            customProviderId: providerId,
          };
        }
      }

      if (bestCustom) {
        return bestCustom;
      }
    }

    return baseRes;
  }

  /* --------------------------------------------------------------------------
   * C. 互动小区大门查询与 3D 抬杆道闸实时更新（updateGates）
   * -------------------------------------------------------------------------- */
  const barrierPool = createAnimatedBarrierPool(GATE_POOL_SIZE);
  let lastNearbyGate = null;

  function findNearbyGates(px, pz, maxDist = GATE_ACTIVE_RANGE) {
    const rCells = Math.ceil(maxDist / GATE_CELL);
    const gx0 = Math.floor(px / GATE_CELL) - rCells;
    const gx1 = Math.floor(px / GATE_CELL) + rCells;
    const gz0 = Math.floor(pz / GATE_CELL) - rCells;
    const gz1 = Math.floor(pz / GATE_CELL) + rCells;
    const maxSq = maxDist * maxDist;
    const found = [];

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = gateGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const g = gates[list[i]];
          const dx = px - g.x;
          const dz = pz - g.z;
          const dSq = dx * dx + dz * dz;
          if (dSq <= maxSq) {
            found.push({ gate: g, dist: Math.sqrt(dSq) });
          }
        }
      }
    }
    if (found.length > 1) {
      found.sort((a, b) => a.dist - b.dist);
    }
    return found;
  }

  function formatGateInfo(gate, dist) {
    return {
      id: gate.id,
      districtId: gate.districtId,
      districtName: gate.districtName,
      gateName: gate.gateName,
      fullName: gate.fullName,
      cat: gate.cat,
      x: gate.x,
      y: gate.y,
      z: gate.z,
      dist: Number(dist.toFixed(2)),
      isOpen: dist <= GATE_OPEN_RANGE || !gate.hasBarrier,
      openRatio: Number(gate.openRatio.toFixed(3)),
      hasBarrier: gate.hasBarrier,
    };
  }

  function updateGates(playerPos, dt = 0.016) {
    if (!playerPos) return null;
    const px = Array.isArray(playerPos) ? playerPos[0] : playerPos.x;
    const pz = Array.isArray(playerPos) ? (playerPos.length >= 3 ? playerPos[2] : playerPos[1]) : playerPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return null;

    const safeDt = Math.max(0.001, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
    const lerpAlpha = 1 - Math.exp(-safeDt * 8.5);
    const nearby = findNearbyGates(px, pz, GATE_ACTIVE_RANGE);

    // 选出最近的最多 4 个带道闸大门绑定至 3D 动画池
    const vehicular = [];
    for (let i = 0; i < nearby.length && vehicular.length < barrierPool.slots.length; i++) {
      if (nearby[i].gate.hasBarrier) vehicular.push(nearby[i]);
    }

    const assignedGateIds = new Set(vehicular.map((v) => v.gate.id));
    // 先释放不再处于 18m 范围内的旧槽位
    for (let s = 0; s < barrierPool.slots.length; s++) {
      const slot = barrierPool.slots[s];
      if (slot.assignedGateId !== null && !assignedGateIds.has(slot.assignedGateId)) {
        const oldGate = gates[slot.assignedGateId];
        if (oldGate) oldGate.openRatio = 0;
        slot.assignedGateId = null;
        slot.angle = 0;
        slot.unit.visible = false;
      }
    }

    // 绑定并平滑动画所有活跃道闸
    for (let i = 0; i < vehicular.length; i++) {
      const { gate, dist } = vehicular[i];
      let slot = barrierPool.slots.find((sl) => sl.assignedGateId === gate.id);
      if (!slot) {
        slot = barrierPool.slots.find((sl) => sl.assignedGateId === null);
        if (!slot) continue;
        slot.assignedGateId = gate.id;
        slot.angle = gate.openRatio * GATE_OPEN_ANGLE;
      }

      const targetOpen = dist <= GATE_OPEN_RANGE ? 1 : 0;
      gate.openRatio += (targetOpen - gate.openRatio) * lerpAlpha;
      if (Math.abs(targetOpen - gate.openRatio) < 0.003) gate.openRatio = targetOpen;
      slot.angle = gate.openRatio * GATE_OPEN_ANGLE;

      slot.unit.visible = true;
      slot.unit.position.set(gate.x, gate.y, gate.z);
      slot.unit.rotation.set(0, gate.rotY, 0);
      if (slot.cabinetAnchor) {
        slot.cabinetAnchor.position.set(gate.cabinetX ?? -2.96, 0, gate.cabinetZ ?? 0.85);
      }
      slot.armPivot.scale.set(gate.armScale ?? 0.77, 1, 1);
      slot.armPivot.rotation.z = slot.angle;
      slot.led.material = targetOpen > 0.5 ? barrierPool.ledOpenMat : barrierPool.ledClosedMat;
    }

    if (nearby.length > 0) {
      lastNearbyGate = formatGateInfo(nearby[0].gate, nearby[0].dist);
      return lastNearbyGate;
    }
    lastNearbyGate = null;
    return null;
  }

  /* --------------------------------------------------------------------------
   * D. 全城地标 / 跨江大桥 / 709 功能区位置查询（getLocationInfo）
   * -------------------------------------------------------------------------- */
  function findBridgeName(x, z) {
    for (let i = 0; i < BRIDGE_CORRIDORS.length; i++) {
      const b = BRIDGE_CORRIDORS[i];
      const dSq = distSqPointToSeg2D(x, z, b.ax, b.az, b.bx, b.bz, null);
      if (dSq <= b.halfW * b.halfW) return b.name;
    }
    return null;
  }

  function getLocationInfo(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      return { areaName: '柳州', category: 'city', nearbyGate: null };
    }

    const site = liudongPlace(x,z);
    if (site) return { areaName:site, category:'landmark', landmarkId:'liudong', nearbyGate:null };

    // 附近大门（复用 60m 空间网格）
    const nearbyList = findNearbyGates(x, z, GATE_ACTIVE_RANGE);
    const nearbyGate = nearbyList.length > 0 ? formatGateInfo(nearbyList[0].gate, nearbyList[0].dist) : null;

    // 1. 优先匹配阶段 4 精雕核心地标区
    const lmZone = getLandmarkExclusionZone(x, z, null);
    if (lmZone) {
      return {
        areaName: LANDMARK_DISPLAY_NAMES[lmZone.id] || lmZone.name || cityAreaAt(x, z),
        category: 'landmark',
        landmarkId: lmZone.id,
        nearbyGate,
      };
    }

    if (onLuobozhou(x, z)) {
      return { areaName: '萝卜洲', category: 'landmark', landmarkId: 'luobozhou-island', nearbyGate };
    }

    // 2. 检查是否位于 9 座跨江大桥桥面走廊
    if (mapCtx && typeof mapCtx.isInRiver === 'function' && mapCtx.isInRiver(x, z)) {
      const bridgeName = findBridgeName(x, z);
      if (bridgeName) {
        return { areaName: bridgeName, category: 'bridge', nearbyGate };
      }
      return { areaName: '百里柳江', category: 'river', nearbyGate };
    }

    // 3. 检查 urbanData.districts（优先公共地标/公园/车站/学校/医院/商超，同级取面积更精细者）
    const dList = districtGrid.get(cellKey(Math.floor(x / DISTRICT_CELL), Math.floor(z / DISTRICT_CELL)));
    if (dList && dList.length > 0) {
      let best = null;
      let bestPriority = -1;
      for (let i = 0; i < dList.length; i++) {
        const d = districts[dList[i]];
        if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
        if (!pointInRing(x, z, d.ring)) continue;
        const prio = d.cat === 'residential' ? 1 : 2;
        if (prio > bestPriority || (prio === bestPriority && best && d.area < best.area)) {
          best = d;
          bestPriority = prio;
        }
      }
      if (best && best.name) {
        return {
          areaName: best.name,
          category: best.cat,
          districtId: best.id,
          nearbyGate,
        };
      }
    }

    // 4. 桥头引道匹配
    const nearBridge = findBridgeName(x, z);
    if (nearBridge) {
      return { areaName: nearBridge, category: 'bridge', nearbyGate };
    }

    return {
      areaName: cityAreaAt(x, z),
      category: 'city',
      nearbyGate,
    };
  }

  /* --------------------------------------------------------------------------
   * D2. 动态障碍碰撞体（16m 空间哈希：停放/行驶车辆 OBB、轻轨列车 OBB、街头放置物/摊位圆与 OBB）
   * -------------------------------------------------------------------------- */
  const dynamicOBBs = new Map();
  const dynamicCircles = new Map();
  const dynOBBGrid = new Map();
  const dynCircleGrid = new Map();
  let dynOBBStamp = 1;
  let dynCircleStamp = 1;

  function insertIntoDynGrid(grid, entry, gx0, gx1, gz0, gz1) {
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = cellKey(gx, gz);
        let list = grid.get(k);
        if (!list) {
          list = [];
          grid.set(k, list);
        }
        list.push(entry);
      }
    }
    entry.gx0 = gx0;
    entry.gx1 = gx1;
    entry.gz0 = gz0;
    entry.gz1 = gz1;
  }

  function removeFromDynGrid(grid, entry) {
    if (entry.gx0 > entry.gx1) return;
    for (let gx = entry.gx0; gx <= entry.gx1; gx++) {
      for (let gz = entry.gz0; gz <= entry.gz1; gz++) {
        const k = cellKey(gx, gz);
        const list = grid.get(k);
        if (!list) continue;
        const idx = list.indexOf(entry);
        if (idx >= 0) {
          const last = list.length - 1;
          if (idx !== last) list[idx] = list[last];
          list.pop();
          if (list.length === 0) grid.delete(k);
        }
      }
    }
    entry.gx0 = 1;
    entry.gx1 = 0;
  }

  function nextDynOBBStamp() {
    dynOBBStamp++;
    if (dynOBBStamp >= 0x7fffffff) {
      for (const e of dynamicOBBs.values()) e._qStamp = 0;
      dynOBBStamp = 1;
    }
    return dynOBBStamp;
  }

  function nextDynCircleStamp() {
    dynCircleStamp++;
    if (dynCircleStamp >= 0x7fffffff) {
      for (const e of dynamicCircles.values()) e._qStamp = 0;
      dynCircleStamp = 1;
    }
    return dynCircleStamp;
  }

  function setDynamicOBB(id, cfg) {
    if (!id || !cfg) return;
    const cx = Number(cfg.cx);
    const cz = Number(cfg.cz);
    const halfW = Number(cfg.halfW);
    const halfL = Number(cfg.halfL);
    if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(halfW) || !Number.isFinite(halfL) || halfW <= 0 || halfL <= 0) {
      removeDynamicOBB(id);
      return;
    }
    const yaw = Number.isFinite(cfg.yaw) ? cfg.yaw : 0;
    const yMin = Number.isFinite(cfg.yMin) ? cfg.yMin : -Infinity;
    const yMax = Number.isFinite(cfg.yMax) ? cfg.yMax : Infinity;
    const tag = cfg.tag || '';
    const vehicleOnly = Boolean(cfg.vehicleOnly);
    const existing = dynamicOBBs.get(id);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const boundR = Math.hypot(halfW, halfL);
    const ngx0 = Math.floor((cx - boundR - DYN_CELL_EPS) / DYN_CELL);
    const ngx1 = Math.floor((cx + boundR + DYN_CELL_EPS) / DYN_CELL);
    const ngz0 = Math.floor((cz - boundR - DYN_CELL_EPS) / DYN_CELL);
    const ngz1 = Math.floor((cz + boundR + DYN_CELL_EPS) / DYN_CELL);
    if (existing) {
      const cellsChanged =
        existing.gx0 !== ngx0 || existing.gx1 !== ngx1 || existing.gz0 !== ngz0 || existing.gz1 !== ngz1;
      if (cellsChanged) removeFromDynGrid(dynOBBGrid, existing);
      existing.cx = cx;
      existing.cz = cz;
      existing.halfW = halfW;
      existing.halfL = halfL;
      existing.yaw = yaw;
      existing.cos = cos;
      existing.sin = sin;
      existing.boundR = boundR;
      existing.yMin = yMin;
      existing.yMax = yMax;
      existing.tag = tag;
      existing.vehicleOnly = vehicleOnly;
      if (cellsChanged) insertIntoDynGrid(dynOBBGrid, existing, ngx0, ngx1, ngz0, ngz1);
    } else {
      const entry = {
        id, cx, cz, halfW, halfL, yaw, cos, sin, boundR, yMin, yMax, tag, vehicleOnly,
        gx0: 1, gx1: 0, gz0: 1, gz1: 0, _qStamp: 0,
      };
      dynamicOBBs.set(id, entry);
      insertIntoDynGrid(dynOBBGrid, entry, ngx0, ngx1, ngz0, ngz1);
    }
  }

  function removeDynamicOBB(id) {
    if (!id) return;
    const existing = dynamicOBBs.get(id);
    if (!existing) return;
    removeFromDynGrid(dynOBBGrid, existing);
    dynamicOBBs.delete(id);
  }

  function setDynamicCircle(id, cfg) {
    if (!id || !cfg) return;
    const cx = Number(cfg.cx);
    const cz = Number(cfg.cz);
    const r = Number(cfg.r);
    if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(r) || r <= 0) {
      removeDynamicCircle(id);
      return;
    }
    const yMin = Number.isFinite(cfg.yMin) ? cfg.yMin : -Infinity;
    const yMax = Number.isFinite(cfg.yMax) ? cfg.yMax : Infinity;
    const tag = cfg.tag || '';
    const vehicleOnly = Boolean(cfg.vehicleOnly);
    const existing = dynamicCircles.get(id);
    const ngx0 = Math.floor((cx - r - DYN_CELL_EPS) / DYN_CELL);
    const ngx1 = Math.floor((cx + r + DYN_CELL_EPS) / DYN_CELL);
    const ngz0 = Math.floor((cz - r - DYN_CELL_EPS) / DYN_CELL);
    const ngz1 = Math.floor((cz + r + DYN_CELL_EPS) / DYN_CELL);
    if (existing) {
      const cellsChanged =
        existing.gx0 !== ngx0 || existing.gx1 !== ngx1 || existing.gz0 !== ngz0 || existing.gz1 !== ngz1;
      if (cellsChanged) removeFromDynGrid(dynCircleGrid, existing);
      existing.cx = cx;
      existing.cz = cz;
      existing.r = r;
      existing.yMin = yMin;
      existing.yMax = yMax;
      existing.tag = tag;
      existing.vehicleOnly = vehicleOnly;
      if (cellsChanged) insertIntoDynGrid(dynCircleGrid, existing, ngx0, ngx1, ngz0, ngz1);
    } else {
      const entry = {
        id, cx, cz, r, yMin, yMax, tag, vehicleOnly,
        gx0: 1, gx1: 0, gz0: 1, gz1: 0, _qStamp: 0,
      };
      dynamicCircles.set(id, entry);
      insertIntoDynGrid(dynCircleGrid, entry, ngx0, ngx1, ngz0, ngz1);
    }
  }

  function removeDynamicCircle(id) {
    if (!id) return;
    const existing = dynamicCircles.get(id);
    if (!existing) return;
    removeFromDynGrid(dynCircleGrid, existing);
    dynamicCircles.delete(id);
  }

  function isDynamicIgnored(entry, opts) {
    if (entry.vehicleOnly) {
      if (!opts || !opts.isVehicle || opts.ignoreVehicleOnly) return true;
    }
    if (!opts) return false;
    if (opts.ignoreDynamicAll) return true;
    if (opts.ignoreDynamicId && entry.id === opts.ignoreDynamicId) return true;
    if (opts.ignoreDynamicTag && entry.tag && entry.tag === opts.ignoreDynamicTag) return true;
    const ids = opts.ignoreDynamicIds;
    if (ids) {
      if (ids instanceof Set) {
        if (ids.has(entry.id)) return true;
      } else if (Array.isArray(ids)) {
        for (let i = 0; i < ids.length; i++) {
          if (ids[i] === entry.id) return true;
        }
      }
    }
    return false;
  }

  function isDynamicBlocked(x, z, radius = 0.35, y0 = -Infinity, y1 = Infinity, opts = null) {
    if (opts && opts.ignoreDynamicAll) return false;
    if (dynamicOBBs.size === 0 && dynamicCircles.size === 0) return false;
    const r = Number.isFinite(radius) && radius > 0 ? radius : 0.35;
    const rSq = r * r;
    const checkY = Number.isFinite(y0) || Number.isFinite(y1);
    const qY0 = Number.isFinite(y0) ? y0 : -Infinity;
    const qY1 = Number.isFinite(y1) ? y1 : Infinity;
    const qgx0 = Math.floor((x - r - DYN_CELL_EPS) / DYN_CELL);
    const qgx1 = Math.floor((x + r + DYN_CELL_EPS) / DYN_CELL);
    const qgz0 = Math.floor((z - r - DYN_CELL_EPS) / DYN_CELL);
    const qgz1 = Math.floor((z + r + DYN_CELL_EPS) / DYN_CELL);

    if (dynamicOBBs.size > 0) {
      const stamp = nextDynOBBStamp();
      for (let gx = qgx0; gx <= qgx1; gx++) {
        for (let gz = qgz0; gz <= qgz1; gz++) {
          const list = dynOBBGrid.get(cellKey(gx, gz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const obb = list[i];
            if (obb._qStamp === stamp) continue;
            obb._qStamp = stamp;
            if (isDynamicIgnored(obb, opts)) continue;
            if (checkY && (qY1 <= obb.yMin + 0.05 || qY0 >= obb.yMax - 0.05)) continue;
            const dx = x - obb.cx;
            const dz = z - obb.cz;
            const maxR = obb.boundR + r;
            if (dx * dx + dz * dz > maxR * maxR) continue;
            const lx = dx * obb.cos - dz * obb.sin;
            const lz = dx * obb.sin + dz * obb.cos;
            const clx = clamp(lx, -obb.halfW, obb.halfW);
            const clz = clamp(lz, -obb.halfL, obb.halfL);
            const ex = lx - clx;
            const ez = lz - clz;
            if (ex * ex + ez * ez < rSq) return true;
          }
        }
      }
    }

    if (dynamicCircles.size > 0) {
      const stamp = nextDynCircleStamp();
      for (let gx = qgx0; gx <= qgx1; gx++) {
        for (let gz = qgz0; gz <= qgz1; gz++) {
          const list = dynCircleGrid.get(cellKey(gx, gz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (c._qStamp === stamp) continue;
            c._qStamp = stamp;
            if (isDynamicIgnored(c, opts)) continue;
            if (checkY && (qY1 <= c.yMin + 0.05 || qY0 >= c.yMax - 0.05)) continue;
            const dx = x - c.cx;
            const dz = z - c.cz;
            const sumR = c.r + r;
            if (dx * dx + dz * dz < sumR * sumR) return true;
          }
        }
      }
    }

    return false;
  }

  function isPointBlockedByWallSegs(x, z, radius = 0.35, refY = null) {
    if (Number.isFinite(refY) && refY > sampleTerrainY(x, z) + 2.05) return false;
    const maxPad = radius + Math.max(WALL_HALF_THICK, 0.5);
    const wgx0 = Math.floor((x - maxPad) / WALL_CELL);
    const wgx1 = Math.floor((x + maxPad) / WALL_CELL);
    const wgz0 = Math.floor((z - maxPad) / WALL_CELL);
    const wgz1 = Math.floor((z + maxPad) / WALL_CELL);
    wallStamp++;
    if (wallStamp === 0xffffffff) {
      wallVisited.fill(0);
      wallStamp = 1;
    }
    for (let gx = wgx0; gx <= wgx1; gx++) {
      for (let gz = wgz0; gz <= wgz1; gz++) {
        const list = wallGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const id = list[i];
          if (wallVisited[id] === wallStamp) continue;
          wallVisited[id] = wallStamp;
          const s = wallSegs[id];
          const segPad = radius + (s.halfThick || WALL_HALF_THICK);
          if (x < s.minX - segPad || x > s.maxX + segPad || z < s.minZ - segPad || z > s.maxZ + segPad) continue;
          const dSq = distSqPointToSeg2D(x, z, s.ax, s.az, s.bx, s.bz, _closest);
          if (dSq < segPad * segPad) return true;
        }
      }
    }
    return false;
  }

  /* --------------------------------------------------------------------------
   * E. 核心 2D 障碍光滑推离与移动求解器（resolveMove / getSafeSpawnPoint）
   * -------------------------------------------------------------------------- */
  const _closest = { x: 0, z: 0 };
  const _pushOut = { x: 0, z: 0, blocked: false };

  function resolveObstacles2D(inX, inZ, radius, refY = null, opts = null, bounds = boundsAt(inX,inZ)) {
    const {minBoundX,minBoundZ,maxBoundX,maxBoundZ}=bounds;
    let x = clamp(inX, minBoundX, maxBoundX);
    let z = clamp(inZ, minBoundZ, maxBoundZ);
    let blocked = x !== inX || z !== inZ;
    const hasRefY = Number.isFinite(refY);

    // 懒检查动态新增 O2O 门店
    if (
      sponsorLayer &&
      sponsorLayer.userData &&
      sponsorLayer.userData.stats &&
      sponsorLayer.userData.stats.sponsorCount !== lastSponsorCount
    ) {
      syncSponsorFootprints();
    }

    const rSq = radius * radius;
    const iterations = 3;

    for (let iter = 0; iter < iterations; iter++) {
      let moved = false;

      // 1) 建筑多边形推离（40m 空间哈希；玩家位于高架/桥面高出建筑顶面 > 0.5m 时跳过下方矮建筑）
      bldgStamp++;
      if (bldgStamp === 0xffffffff) {
        bldgVisited.fill(0);
        bldgStamp = 1;
      }
      const bgx0 = Math.floor((x - radius) / BLDG_CELL);
      const bgx1 = Math.floor((x + radius) / BLDG_CELL);
      const bgz0 = Math.floor((z - radius) / BLDG_CELL);
      const bgz1 = Math.floor((z + radius) / BLDG_CELL);

      for (let gx = bgx0; gx <= bgx1; gx++) {
        for (let gz = bgz0; gz <= bgz1; gz++) {
          const list = bldgGrid.get(cellKey(gx, gz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const id = list[i];
            if (bldgVisited[id] === bldgStamp) continue;
            bldgVisited[id] = bldgStamp;

            const b = bldgs[id];
            if (hasRefY && refY > b.topY + 0.5) continue;
            if (x < b.minX - radius || x > b.maxX + radius || z < b.minZ - radius || z > b.maxZ + radius) {
              continue;
            }

            const inside = pointInRing(x, z, b.ring);
            let minDistSq = Infinity;
            let bestCx = x;
            let bestCz = z;
            const c = b.coords;
            const n = b.n;

            for (let k = 0; k < n; k++) {
              const nk = k + 1 < n ? k + 1 : 0;
              const dSq = distSqPointToSeg2D(
                x,
                z,
                c[k * 2],
                c[k * 2 + 1],
                c[nk * 2],
                c[nk * 2 + 1],
                _closest
              );
              if (dSq < minDistSq) {
                minDistSq = dSq;
                bestCx = _closest.x;
                bestCz = _closest.z;
              }
            }

            if (inside) {
              const dist = Math.sqrt(minDistSq);
              let dirX = bestCx - x;
              let dirZ = bestCz - z;
              if (dist > 1e-5) {
                dirX /= dist;
                dirZ /= dist;
              } else {
                const odx = x - b.cx;
                const odz = z - b.cz;
                const olen = Math.hypot(odx, odz) || 1;
                dirX = odx / olen;
                dirZ = odz / olen;
              }
              x = bestCx + dirX * (radius + 0.02);
              z = bestCz + dirZ * (radius + 0.02);
              blocked = true;
              moved = true;
            } else if (minDistSq < rSq) {
              const dist = Math.sqrt(minDistSq);
              let dirX = x - bestCx;
              let dirZ = z - bestCz;
              if (dist > 1e-5) {
                dirX /= dist;
                dirZ /= dist;
              } else {
                const odx = x - b.cx;
                const odz = z - b.cz;
                const olen = Math.hypot(odx, odz) || 1;
                dirX = odx / olen;
                dirZ = odz / olen;
              }
              const push = radius - dist + 0.002;
              x += dirX * push;
              z += dirZ * push;
              blocked = true;
              moved = true;
            }
          }
        }
      }

      // 2) 小区/学校/医院/政府实心围墙线段推离（40m 空间哈希；玩家处于高架/桥面或翻墙爬高 > 2.05m / opts.ignoreWalls 时跳过地面围墙）
      const skipGroundWalls =
        Boolean(opts && opts.ignoreWalls) ||
        (hasRefY && refY > sampleTerrainY(x, z) + 2.05);
      if (!skipGroundWalls) {
        wallStamp++;
        if (wallStamp === 0xffffffff) {
          wallVisited.fill(0);
          wallStamp = 1;
        }
        const queryPad = radius + Math.max(WALL_HALF_THICK, 0.5);
        const wgx0 = Math.floor((x - queryPad) / WALL_CELL);
        const wgx1 = Math.floor((x + queryPad) / WALL_CELL);
        const wgz0 = Math.floor((z - queryPad) / WALL_CELL);
        const wgz1 = Math.floor((z + queryPad) / WALL_CELL);

        for (let gx = wgx0; gx <= wgx1; gx++) {
          for (let gz = wgz0; gz <= wgz1; gz++) {
            const list = wallGrid.get(cellKey(gx, gz));
            if (!list) continue;
            for (let i = 0; i < list.length; i++) {
              const id = list[i];
              if (wallVisited[id] === wallStamp) continue;
              wallVisited[id] = wallStamp;

              const s = wallSegs[id];
              const segPad = radius + (s.halfThick || WALL_HALF_THICK);
              if (x < s.minX - segPad || x > s.maxX + segPad || z < s.minZ - segPad || z > s.maxZ + segPad) {
                continue;
              }
              const dSq = distSqPointToSeg2D(x, z, s.ax, s.az, s.bx, s.bz, _closest);
              if (dSq < segPad * segPad) {
                const dist = Math.sqrt(dSq);
                let dirX = x - _closest.x;
                let dirZ = z - _closest.z;
                if (dist > 1e-5) {
                  dirX /= dist;
                  dirZ /= dist;
                } else {
                  const sx = s.bx - s.ax;
                  const sz = s.bz - s.az;
                  const sl = Math.hypot(sx, sz) || 1;
                  dirX = -sz / sl;
                  dirZ = sx / sl;
                }
                const push = segPad - dist + 0.002;
                x += dirX * push;
                z += dirZ * push;
                blocked = true;
                moved = true;
              }
            }
          }
        }
      }

      // 3) O2O 透明玻璃门店定向矩形推离（16m 空间哈希；玩家处于高出门店顶 > 4.8m 的高架/桥面时跳过）
      if (sponsorBoxes.length > 0) {
        sponsorStamp++;
        if (sponsorStamp === 0xffffffff) {
          sponsorVisited.fill(0);
          sponsorStamp = 1;
        }
        const sgx0 = Math.floor((x - radius - DYN_CELL_EPS) / DYN_CELL);
        const sgx1 = Math.floor((x + radius + DYN_CELL_EPS) / DYN_CELL);
        const sgz0 = Math.floor((z - radius - DYN_CELL_EPS) / DYN_CELL);
        const sgz1 = Math.floor((z + radius + DYN_CELL_EPS) / DYN_CELL);

        for (let gx = sgx0; gx <= sgx1; gx++) {
          for (let gz = sgz0; gz <= sgz1; gz++) {
            const list = sponsorGrid.get(cellKey(gx, gz));
            if (!list) continue;
            for (let i = 0; i < list.length; i++) {
              const id = list[i];
              if (sponsorVisited[id] === sponsorStamp) continue;
              sponsorVisited[id] = sponsorStamp;
              const sb = sponsorBoxes[id];
              const dx = x - sb.cx;
              const dz = z - sb.cz;
              const maxR = sb.boundR + radius;
              if (dx * dx + dz * dz > maxR * maxR) continue;
              if (hasRefY && refY > sampleTerrainY(sb.cx, sb.cz) + 4.8) continue;

              // 世界 -> 局部（与 Three.js rotation.y = yaw 对应逆变换）
              const lx = dx * sb.cos - dz * sb.sin;
              const lz = dx * sb.sin + dz * sb.cos;
              const clx = clamp(lx, -sb.hw, sb.hw);
              const clz = clamp(lz, -sb.hd, sb.hd);
              const ex = lx - clx;
              const ez = lz - clz;
              const dSq = ex * ex + ez * ez;

              if (dSq === 0) {
                // 位于门店核心内部，沿最近边推出
                const penX = sb.hw - Math.abs(lx);
                const penZ = sb.hd - Math.abs(lz);
                let nlx = lx;
                let nlz = lz;
                if (penX < penZ) {
                  nlx = (lx >= 0 ? 1 : -1) * (sb.hw + radius + 0.02);
                } else {
                  nlz = (lz >= 0 ? 1 : -1) * (sb.hd + radius + 0.02);
                }
                x = sb.cx + nlx * sb.cos + nlz * sb.sin;
                z = sb.cz - nlx * sb.sin + nlz * sb.cos;
                blocked = true;
                moved = true;
              } else if (dSq < rSq) {
                const dist = Math.sqrt(dSq);
                const push = radius - dist + 0.002;
                const plx = (ex / dist) * push;
                const plz = (ez / dist) * push;
                x += plx * sb.cos + plz * sb.sin;
                z += -plx * sb.sin + plz * sb.cos;
                blocked = true;
                moved = true;
              }
            }
          }
        }
      }

      // 4) 动态碰撞体（16m 空间哈希：停放车辆 OBB、列车 OBB、街头放置物/摊位圆与 OBB）
      if (!(opts && opts.ignoreDynamicAll) && (dynamicOBBs.size > 0 || dynamicCircles.size > 0)) {
        const bodyH = opts && Number.isFinite(opts.bodyH) ? opts.bodyH : 1.72;
        const qY0 = hasRefY ? refY : -Infinity;
        const qY1 = hasRefY ? refY + bodyH : Infinity;
        const dgx0 = Math.floor((x - radius - DYN_CELL_EPS) / DYN_CELL);
        const dgx1 = Math.floor((x + radius + DYN_CELL_EPS) / DYN_CELL);
        const dgz0 = Math.floor((z - radius - DYN_CELL_EPS) / DYN_CELL);
        const dgz1 = Math.floor((z + radius + DYN_CELL_EPS) / DYN_CELL);

        if (dynamicOBBs.size > 0) {
          const stamp = nextDynOBBStamp();
          for (let gx = dgx0; gx <= dgx1; gx++) {
            for (let gz = dgz0; gz <= dgz1; gz++) {
              const list = dynOBBGrid.get(cellKey(gx, gz));
              if (!list) continue;
              for (let i = 0; i < list.length; i++) {
                const obb = list[i];
                if (obb._qStamp === stamp) continue;
                obb._qStamp = stamp;
                if (isDynamicIgnored(obb, opts)) continue;
                if (hasRefY && (qY1 <= obb.yMin + 0.05 || qY0 >= obb.yMax - 0.05)) continue;
                const dx = x - obb.cx;
                const dz = z - obb.cz;
                const maxR = obb.boundR + radius;
                if (dx * dx + dz * dz > maxR * maxR) continue;

                const lx = dx * obb.cos - dz * obb.sin;
                const lz = dx * obb.sin + dz * obb.cos;
                const clx = clamp(lx, -obb.halfW, obb.halfW);
                const clz = clamp(lz, -obb.halfL, obb.halfL);
                const ex = lx - clx;
                const ez = lz - clz;
                const dSq = ex * ex + ez * ez;

                if (dSq === 0) {
                  const penX = obb.halfW - Math.abs(lx);
                  const penZ = obb.halfL - Math.abs(lz);
                  let nlx = lx;
                  let nlz = lz;
                  if (penX < penZ) {
                    nlx = (lx >= 0 ? 1 : -1) * (obb.halfW + radius + 0.02);
                  } else {
                    nlz = (lz >= 0 ? 1 : -1) * (obb.halfL + radius + 0.02);
                  }
                  x = obb.cx + nlx * obb.cos + nlz * obb.sin;
                  z = obb.cz - nlx * obb.sin + nlz * obb.cos;
                  blocked = true;
                  moved = true;
                } else if (dSq < rSq) {
                  const dist = Math.sqrt(dSq);
                  const push = radius - dist + 0.002;
                  const plx = (ex / dist) * push;
                  const plz = (ez / dist) * push;
                  x += plx * obb.cos + plz * obb.sin;
                  z += -plx * obb.sin + plz * obb.cos;
                  blocked = true;
                  moved = true;
                }
              }
            }
          }
        }

        if (dynamicCircles.size > 0) {
          const stamp = nextDynCircleStamp();
          const cgx0 = Math.floor((x - radius - DYN_CELL_EPS) / DYN_CELL);
          const cgx1 = Math.floor((x + radius + DYN_CELL_EPS) / DYN_CELL);
          const cgz0 = Math.floor((z - radius - DYN_CELL_EPS) / DYN_CELL);
          const cgz1 = Math.floor((z + radius + DYN_CELL_EPS) / DYN_CELL);
          for (let gx = cgx0; gx <= cgx1; gx++) {
            for (let gz = cgz0; gz <= cgz1; gz++) {
              const list = dynCircleGrid.get(cellKey(gx, gz));
              if (!list) continue;
              for (let i = 0; i < list.length; i++) {
                const dc = list[i];
                if (dc._qStamp === stamp) continue;
                dc._qStamp = stamp;
                if (isDynamicIgnored(dc, opts)) continue;
                if (hasRefY && (qY1 <= dc.yMin + 0.05 || qY0 >= dc.yMax - 0.05)) continue;
                const dx = x - dc.cx;
                const dz = z - dc.cz;
                const sumR = dc.r + radius;
                const dSq = dx * dx + dz * dz;
                if (dSq < sumR * sumR) {
                  const dist = Math.sqrt(dSq);
                  let dirX = 1;
                  let dirZ = 0;
                  if (dist > 1e-5) {
                    dirX = dx / dist;
                    dirZ = dz / dist;
                  }
                  const push = sumR - dist + 0.002;
                  x += dirX * push;
                  z += dirZ * push;
                  blocked = true;
                  moved = true;
                }
              }
            }
          }
        }
      }

      const cx = clamp(x, minBoundX, maxBoundX);
      const cz = clamp(z, minBoundZ, maxBoundZ);
      if (cx !== x || cz !== z) {
        x = cx;
        z = cz;
        blocked = true;
      }

      if (!moved) break;
    }

    _pushOut.x = x;
    _pushOut.z = z;
    _pushOut.blocked = blocked;
    return _pushOut;
  }

  const _customHorizOut = { x: 0, z: 0, blocked: false, hitGuardrail: false, normalX: 0, normalZ: 0 };
  const _moveStepOpts = { stepUp: 0.95 };
  const _waterSlideCands = [0, 0, 0, 0, 0, 0];

  function applyCustomHorizontal(inX, refY, inZ, radius, isVehicle) {
    const {minBoundX,minBoundZ,maxBoundX,maxBoundZ}=boundsAt(inX,inZ);
    let x = inX;
    let z = inZ;
    let blocked = false;
    let hitGuardrail = false;
    let normalX = 0;
    let normalZ = 0;
    if (customSurfaceProviders.size > 0) {
      for (const provider of customSurfaceProviders.values()) {
        if (!provider || typeof provider.resolveHorizontal !== 'function') continue;
        const hRes = provider.resolveHorizontal(x, refY, z, radius, isVehicle);
        if (!hRes) continue;
        if (Number.isFinite(hRes.x)) x = clamp(hRes.x, minBoundX, maxBoundX);
        if (Number.isFinite(hRes.z)) z = clamp(hRes.z, minBoundZ, maxBoundZ);
        if (hRes.blocked) blocked = true;
        const nx = Number.isFinite(hRes.normalX) ? hRes.normalX : hRes.guardrailNormalX;
        const nz = Number.isFinite(hRes.normalZ) ? hRes.normalZ : hRes.guardrailNormalZ;
        if (hRes.hitGuardrail) {
          hitGuardrail = true;
          if (Number.isFinite(nx)) normalX = nx;
          if (Number.isFinite(nz)) normalZ = nz;
        } else if (hRes.blocked && !hitGuardrail) {
          if (Number.isFinite(nx)) normalX = nx;
          if (Number.isFinite(nz)) normalZ = nz;
        }
      }
    }
    _customHorizOut.x = x;
    _customHorizOut.z = z;
    _customHorizOut.blocked = blocked;
    _customHorizOut.hitGuardrail = hitGuardrail;
    _customHorizOut.normalX = normalX;
    _customHorizOut.normalZ = normalZ;
    return _customHorizOut;
  }

  function isWaterPerimeterBlocked(cx, cz, refYVal, waterProbeR, dirs, stepOpts) {
    if (waterProbeR < 0.18) return false;
    for (let i = 0; i < dirs.length; i++) {
      const px = cx + dirs[i][0] * waterProbeR;
      const pz = cz + dirs[i][1] * waterProbeR;
      if (!isInWater(px, pz)) continue;
      const ps = sampleWalkableY(px, pz, refYVal, stepOpts);
      if (ps.inWaterBlocked) return true;
    }
    return false;
  }

  function resolveMove(prevX, prevY, prevZ, targetX, targetZ, radius = 0.42, stepUp = 0.95, opts = null) {
    // 以出发点选边界，急速移动和碰撞回弹都不会跨到另一块地面。
    const bounds=boundsAt(prevX,prevZ);
    const {minBoundX,minBoundZ,maxBoundX,maxBoundZ}=bounds;
    const safePrevX = Number.isFinite(prevX) ? clamp(prevX, minBoundX, maxBoundX) : 0;
    const safePrevZ = Number.isFinite(prevZ) ? clamp(prevZ, minBoundZ, maxBoundZ) : 0;
    const safePrevY = Number.isFinite(prevY) ? prevY : sampleTerrainY(safePrevX, safePrevZ);
    const safeTargetX = Number.isFinite(targetX) ? targetX : safePrevX;
    const safeTargetZ = Number.isFinite(targetZ) ? targetZ : safePrevZ;
    const r = Number.isFinite(radius) && radius > 0.05 ? radius : 0.42;
    const sUp = Number.isFinite(stepUp) && stepUp > 0.05 ? stepUp : 0.95;
    const isVehicle = Boolean(opts && opts.isVehicle) || r > 0.75;
    _moveStepOpts.stepUp = sUp;

    const res2D = resolveObstacles2D(safeTargetX, safeTargetZ, r, safePrevY, opts, bounds);
    let finalX = res2D.x;
    let finalZ = res2D.z;
    let blocked = res2D.blocked;
    let hitGuardrail = false;
    let guardrailNormalX = 0;
    let guardrailNormalZ = 0;

    if (customSurfaceProviders.size > 0) {
      const ch = applyCustomHorizontal(finalX, safePrevY, finalZ, r, isVehicle);
      finalX = ch.x;
      finalZ = ch.z;
      if (ch.blocked) blocked = true;
      if (ch.hitGuardrail) {
        hitGuardrail = true;
        guardrailNormalX = ch.normalX;
        guardrailNormalZ = ch.normalZ;
      } else if (ch.blocked) {
        guardrailNormalX = ch.normalX;
        guardrailNormalZ = ch.normalZ;
      }
    }

    let inWaterBlocked = false;

    const waterDirs = isVehicle ? WATER_PERIM_DIRS_8 : WATER_PERIM_DIRS_4;
    const waterProbeR = Math.min(r * 0.65, 0.75);

    let surf = sampleWalkableY(finalX, finalZ, safePrevY, _moveStepOpts);
    // 轮廓周界防悬水：若中心点未入水但轮廓边缘伸出无桥面水面（且上一帧未已悬水），阻止越岸悬空
    const prevPerimWet = !surf.inWaterBlocked && isWaterPerimeterBlocked(safePrevX, safePrevZ, safePrevY, waterProbeR, waterDirs, _moveStepOpts);
    const targetWaterBlocked = surf.inWaterBlocked || (!prevPerimWet && isWaterPerimeterBlocked(finalX, finalZ, safePrevY, waterProbeR, waterDirs, _moveStepOpts));

    // 水岸平滑滑动防落水：若目标点落入未架桥水面，自动尝试沿 X / Z 岸线切向滑移或半步贴岸
    if (targetWaterBlocked) {
      inWaterBlocked = true;
      blocked = true;

      let bestSlideX = 0;
      let bestSlideZ = 0;
      let bestSlideSurf = null;
      let bestDistSq = Infinity;

      _waterSlideCands[0] = finalX;
      _waterSlideCands[1] = safePrevZ;
      _waterSlideCands[2] = safePrevX;
      _waterSlideCands[3] = finalZ;
      _waterSlideCands[4] = (safePrevX + finalX) * 0.5;
      _waterSlideCands[5] = (safePrevZ + finalZ) * 0.5;

      for (let i = 0; i < 6; i += 2) {
        const cx = _waterSlideCands[i];
        const cz = _waterSlideCands[i + 1];
        const c2d = resolveObstacles2D(cx, cz, r, safePrevY, opts, bounds);
        let sx = c2d.x;
        let sz = c2d.z;
        if (customSurfaceProviders.size > 0) {
          const ch = applyCustomHorizontal(sx, safePrevY, sz, r, isVehicle);
          sx = ch.x;
          sz = ch.z;
        }
        const cSurf = sampleWalkableY(sx, sz, safePrevY, _moveStepOpts);
        if (!cSurf.inWaterBlocked && (prevPerimWet || !isWaterPerimeterBlocked(sx, sz, safePrevY, waterProbeR, waterDirs, _moveStepOpts))) {
          const dSq = (sx - safeTargetX) * (sx - safeTargetX) + (sz - safeTargetZ) * (sz - safeTargetZ);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSlideX = sx;
            bestSlideZ = sz;
            bestSlideSurf = cSurf;
          }
        }
      }

      if (bestSlideSurf) {
        finalX = bestSlideX;
        finalZ = bestSlideZ;
        surf = bestSlideSurf;
      } else {
        finalX = safePrevX;
        finalZ = safePrevZ;
        surf = sampleWalkableY(safePrevX, safePrevZ, safePrevY, _moveStepOpts);
        if (surf.inWaterBlocked) {
          surf = {
            y: safePrevY,
            surfaceType: 'terrain',
            hitMeshName: null,
            inWaterBlocked: true,
          };
        }
      }
    }

    const finalY = Number.isFinite(surf.y) ? surf.y : safePrevY;
    const areaInfo = opts && opts.includeLocationInfo === true ? getLocationInfo(finalX, finalZ) : null;

    return {
      x: finalX,
      y: finalY,
      z: finalZ,
      blocked,
      inWaterBlocked,
      isWaterVoid: Boolean(surf.isWaterVoid),
      hitGuardrail,
      guardrailNormalX,
      guardrailNormalZ,
      normalX: guardrailNormalX,
      normalZ: guardrailNormalZ,
      surfaceType: surf.surfaceType,
      hitMeshName: surf.hitMeshName || null,
      carryX: Number.isFinite(surf.carryX) ? surf.carryX : 0,
      carryZ: Number.isFinite(surf.carryZ) ? surf.carryZ : 0,
      bounceVy: Number.isFinite(surf.bounceVy) ? surf.bounceVy : 0,
      bounceMode: typeof surf.bounceMode === 'string' ? surf.bounceMode : null,
      pushX: Number.isFinite(surf.pushX) ? surf.pushX : 0,
      pushZ: Number.isFinite(surf.pushZ) ? surf.pushZ : 0,
      angularVel: Number.isFinite(surf.angularVel) ? surf.angularVel : 0,
      pivotX: Number.isFinite(surf.pivotX) ? surf.pivotX : 0,
      pivotZ: Number.isFinite(surf.pivotZ) ? surf.pivotZ : 0,
      friction: Number.isFinite(surf.friction) ? surf.friction : null,
      slopeSlideX: Number.isFinite(surf.slopeSlideX) ? surf.slopeSlideX : 0,
      slopeSlideZ: Number.isFinite(surf.slopeSlideZ) ? surf.slopeSlideZ : 0,
      tiltAngle: Number.isFinite(surf.tiltAngle) ? surf.tiltAngle : 0,
      areaInfo,
      nearbyGate: (areaInfo && areaInfo.nearbyGate) || lastNearbyGate,
    };
  }

  function isPositionClearForSpawn(x, z, radius = 0.65, refY = null) {
    const {minBoundX,minBoundZ,maxBoundX,maxBoundZ}=boundsAt(x,z);
    if (x < minBoundX || x > maxBoundX || z < minBoundZ || z > maxBoundZ) return false;
    const check = resolveObstacles2D(x, z, radius, refY);
    return !check.blocked;
  }

  function getSafeSpawnPoint(x, z, preferredY = null) {
    const {minBoundX,minBoundZ,maxBoundX,maxBoundZ}=boundsAt(x,z);
    const startX = clamp(Number.isFinite(x) ? x : -479, minBoundX, maxBoundX);
    const startZ = clamp(Number.isFinite(z) ? z : 450, minBoundZ, maxBoundZ);
    const hasPrefY = Number.isFinite(preferredY);

    function tryPoint(px, pz) {
      const surf = sampleWalkableY(px, pz, hasPrefY ? preferredY : null, {
        stepUp: hasPrefY ? 2.5 : 1.35,
      });
      if (surf.inWaterBlocked) return null;
      const checkY = Number.isFinite(surf.y) ? surf.y : (hasPrefY ? preferredY : sampleTerrainY(px, pz));
      if (!isPositionClearForSpawn(px, pz, 0.55, checkY)) return null;
      return {
        x: px,
        y: checkY,
        z: pz,
        surfaceType: surf.surfaceType,
        hitMeshName: surf.hitMeshName || null,
      };
    }

    const direct = tryPoint(startX, startZ);
    if (direct) {
      return {
        ...direct,
        nudged: false,
        areaInfo: getLocationInfo(direct.x, direct.z),
      };
    }

    // 螺旋外扩搜索最近安全地面/桥面/广场
    const rings = [2, 4, 6, 9, 13, 18, 25, 34, 46, 62, 85, 115];
    const dirs = 16;
    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
      const rad = rings[rIdx];
      for (let d = 0; d < dirs; d++) {
        const ang = (d / dirs) * Math.PI * 2;
        const cx = clamp(startX + Math.cos(ang) * rad, minBoundX, maxBoundX);
        const cz = clamp(startZ + Math.sin(ang) * rad, minBoundZ, maxBoundZ);
        const hit = tryPoint(cx, cz);
        if (hit) {
          return {
            ...hit,
            nudged: true,
            areaInfo: getLocationInfo(hit.x, hit.z),
          };
        }
      }
    }

    // 极端兜底：直接返回风情港安全坐标
    const fallbackY = sampleTerrainY(-479, 450);
    return {
      x: -479,
      y: hasPrefY ? preferredY : fallbackY,
      z: 450,
      surfaceType: 'terrain',
      hitMeshName: null,
      nudged: true,
      areaInfo: getLocationInfo(-479, 450),
    };
  }

  const stats = {
    buildingCount: bldgs.length,
    skippedGhostBuildings,
    syncedWithRenderedBuildings: renderedBuildingIndices !== null,
    wallSegmentCount: wallSegs.length,
    gateCount: gates.length,
    walkableCellCount: walkableGrid.size,
    walkableMeshCount: walkableMeshes.length,
    sponsorCount: sponsorBoxes.length,
    pondCount: ponds.length,
    districtCount: districts.length,
  };

  function getStats() {
    return {
      ...stats,
      sponsorCount: sponsorBoxes.length,
      customProviderCount: customSurfaceProviders.size,
      dynamicOBBCount: dynamicOBBs.size,
      dynamicCircleCount: dynamicCircles.size,
    };
  }

  /**
   * 仅供开发者调试可视化与快照使用的只读查询：返回 (cx, cz) 半径内的动态碰撞体、2D 围墙、闸门与建筑轮廓。
   * 未调用时 0 内存/0 CPU 消耗。
   */
  function getDebugSnapshot(cx, cz, radius = 48) {
    const r = Math.max(4, Math.min(140, Number(radius) || 48));
    const minX = cx - r;
    const maxX = cx + r;
    const minZ = cz - r;
    const maxZ = cz + r;

    const obbs = [];
    for (const e of dynamicOBBs.values()) {
      if (e.cx + e.boundR < minX || e.cx - e.boundR > maxX || e.cz + e.boundR < minZ || e.cz - e.boundR > maxZ) {
        continue;
      }
      obbs.push({
        id: e.id,
        cx: e.cx,
        cz: e.cz,
        halfW: e.halfW,
        halfL: e.halfL,
        yaw: e.yaw,
        yMin: e.yMin,
        yMax: e.yMax,
        tag: e.tag,
        vehicleOnly: Boolean(e.vehicleOnly),
      });
    }

    const circles = [];
    for (const e of dynamicCircles.values()) {
      if (e.cx + e.r < minX || e.cx - e.r > maxX || e.cz + e.r < minZ || e.cz - e.r > maxZ) continue;
      circles.push({
        id: e.id,
        cx: e.cx,
        cz: e.cz,
        r: e.r,
        yMin: e.yMin,
        yMax: e.yMax,
        tag: e.tag,
        vehicleOnly: Boolean(e.vehicleOnly),
      });
    }

    const walls = [];
    const seenWall = new Set();
    const wgx0 = Math.floor(minX / WALL_CELL);
    const wgx1 = Math.floor(maxX / WALL_CELL);
    const wgz0 = Math.floor(minZ / WALL_CELL);
    const wgz1 = Math.floor(maxZ / WALL_CELL);
    for (let gx = wgx0; gx <= wgx1 && walls.length < 420; gx++) {
      for (let gz = wgz0; gz <= wgz1 && walls.length < 420; gz++) {
        const list = wallGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length && walls.length < 420; i++) {
          const idx = list[i];
          if (seenWall.has(idx)) continue;
          seenWall.add(idx);
          const s = wallSegs[idx];
          if (!s || s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          walls.push({
            ax: s.ax,
            az: s.az,
            bx: s.bx,
            bz: s.bz,
            halfThick: s.halfThick,
            wallHeight: s.wallHeight,
            cat: s.cat,
          });
        }
      }
    }

    const nearGates = [];
    const seenGate = new Set();
    const ggx0 = Math.floor(minX / GATE_CELL);
    const ggx1 = Math.floor(maxX / GATE_CELL);
    const ggz0 = Math.floor(minZ / GATE_CELL);
    const ggz1 = Math.floor(maxZ / GATE_CELL);
    for (let gx = ggx0; gx <= ggx1; gx++) {
      for (let gz = ggz0; gz <= ggz1; gz++) {
        const list = gateGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (seenGate.has(idx)) continue;
          seenGate.add(idx);
          const g = gates[idx];
          if (!g || g.x < minX || g.x > maxX || g.z < minZ || g.z > maxZ) continue;
          nearGates.push({
            id: g.id,
            x: g.x,
            z: g.z,
            nx: g.nx,
            nz: g.nz,
            openRatio: g.openRatio,
          });
        }
      }
    }

    const buildings = [];
    const seenBldg = new Set();
    const bgx0 = Math.floor(minX / BLDG_CELL);
    const bgx1 = Math.floor(maxX / BLDG_CELL);
    const bgz0 = Math.floor(minZ / BLDG_CELL);
    const bgz1 = Math.floor(maxZ / BLDG_CELL);
    for (let gx = bgx0; gx <= bgx1 && buildings.length < 70; gx++) {
      for (let gz = bgz0; gz <= bgz1 && buildings.length < 70; gz++) {
        const list = bldgGrid.get(cellKey(gx, gz));
        if (!list) continue;
        for (let i = 0; i < list.length && buildings.length < 70; i++) {
          const idx = list[i];
          if (seenBldg.has(idx)) continue;
          seenBldg.add(idx);
          const b = bldgs[idx];
          if (!b || b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
          buildings.push({
            cx: b.cx,
            cz: b.cz,
            topY: b.topY,
            n: b.n,
            coords: b.coords,
          });
        }
      }
    }

    return {
      dynamicOBBs: obbs,
      dynamicCircles: circles,
      walls,
      gates: nearGates,
      buildings,
      customProviders: Array.from(customSurfaceProviders.keys()),
    };
  }

  return {
    gateOverlayGroup: barrierPool.group,
    stats,
    getStats,
    getDebugSnapshot,
    sampleTerrainY,
    sampleWalkableY,
    resolveMove,
    getSafeSpawnPoint,
    updateGates,
    getLocationInfo,
    getDistrictEntrances: () => districtEntrances(districts),
    isInWater,
    isPointInsideAnyBuilding,
    isPointBlockedByWallSegs,
    probeWallAhead,
    registerWalkableLayer,
    registerCustomSurfaceProvider,
    unregisterCustomSurfaceProvider,
    limitCameraDistance,
    syncSponsorFootprints,
    setDynamicOBB,
    removeDynamicOBB,
    setDynamicCircle,
    removeDynamicCircle,
    isDynamicBlocked,
    dispose() {
      barrierPool.dispose();
    },
  };
}
