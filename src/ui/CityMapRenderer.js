import { placeStreetNames } from './AtlasRoads.js';
import { atlasCaption, drawEntranceLink, hasAtlasRoute, layoutAtlasPins } from './CityAtlas.js';
import { PLINTH_BOUNDS } from '../map/MapBounds.js';
import { assetUrl, originAssetUrl } from '../engine/AssetUrl.js';
import { AIRSHIP_ROUTE_A } from '../map/transit/AirshipRouteA.js';

/**
 * 网上柳州 · 全城大地图制图与实时交互渲染引擎 (Scheme A)
 * 视觉体系：「高净潮流 · Apple Maps × Anime Open-World Illustrated Atlas」
 *  - 明亮云白纸感底图 (#f5f7f3) + 淡雾天蓝画布背景 (#e6edf2)
 *  - 喀斯特群山地形等高线渲染 (马鞍山/鱼峰山/蟠龙山) + 柔绿公园内轮廓
 *  - 清澈天蓝柳江 (#89d3f4) + 浅滩内高光 (#aee5fc) + 江面倾斜水印
 *  - 建筑柔和 2.5D 东南投影 + 浅石屋顶 + 细发丝描边
 *  - 零重叠屏幕空间 AABB 碰撞避让标签引擎 (4 槽位自适应 + 缩放 LOD 折叠)
 */

export const SCHEME_A_MINI_PALETTE = Object.freeze({
  oceanVoid: '#e6edf2',
  ground: '#f5f7f3',
  gridLine: 'rgba(148, 168, 184, 0.09)',
  parkBase: '#d2ecc4',
  parkInner: '#bee2ac',
  parkStroke: 'rgba(144, 194, 128, 0.56)',
  parkContour: 'rgba(255, 255, 255, 0.55)',
  hillTint1: '#e1f2d2',
  hillTint2: '#cde9bc',
  hillTint3: '#b8dfa6',
  hillTint4: '#a4d492',
  hillContourLight: 'rgba(255, 255, 255, 0.52)',
  hillContourSage: 'rgba(104, 152, 92, 0.24)',
  waterFill: '#89d3f4',
  waterHighlight: '#aee5fc',
  waterFoam: 'rgba(222, 246, 255, 0.55)',
  waterStroke: '#56afd8',
  waterMark: 'rgba(255, 255, 255, 0.34)',
  buildingShadow: '#dde3ea',
  buildingTallShadow: '#cfd8e2',
  buildingFill: '#ebeff2',
  buildingTallFill: '#f3f6f9',
  buildingStroke: '#d4dce4',
  ink: '#14181f',
  subInk: '#475569',
  lime: '#ccf73a',
  teal: '#00b894',
  cyan: '#24e8d8',
  coral: '#ff4d5a',
  gold: '#f59e0b',
  landmarkBlue: '#2563eb',
  parkGreen: '#16a34a',
  skyBlue: '#0ea5e9',
  roads: Object.freeze({
    motorway: Object.freeze({ fill: '#ffbd69', casing: '#df963e', min: 2.8 }),
    primary: Object.freeze({ fill: '#ffe396', casing: '#dcc06e', min: 2.2 }),
    secondary: Object.freeze({ fill: '#ffffff', casing: '#d7dfe7', min: 1.7 }),
    residential: Object.freeze({ fill: '#ffffff', casing: '#dce3eb', min: 1.15 }),
    service: Object.freeze({ fill: '#fafbfc', casing: '#e1e7ee', min: 0.9 }),
    footway: Object.freeze({ fill: '#ece6d8', casing: null, min: 0.85, dash: true }),
  }),
});

const ROAD_ORDER = ['footway', 'service', 'residential', 'secondary', 'primary', 'motorway'];
const UI_FONT = '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';

// 柳州百里柳江核心跨江大桥（与 src/map/bridges/index.js 实测坐标对齐）
export const DEFAULT_LIUJIANG_BRIDGES = Object.freeze([
  {
    id: 'wenhui',
    name: '文惠桥',
    ax: 114.58,
    az: 294.07,
    bx: 218.65,
    bz: 740.4,
    width: 23.4,
    kind: 'secondary',
  },
  {
    id: 'liujiang',
    name: '柳江大桥',
    ax: -590.38,
    az: 529.24,
    bx: -601.91,
    bz: 785.62,
    width: 18.0,
    kind: 'secondary',
  },
  {
    id: 'hongguang',
    name: '红光大桥',
    ax: -1241.77,
    az: 87.44,
    bx: -1531.22,
    bz: 429.62,
    width: 16.5,
    kind: 'primary',
  },
  {
    id: 'wenchang',
    name: '文昌大桥',
    ax: 365.28,
    az: -908.2,
    bx: 946.13,
    bz: -958.94,
    width: 23.5,
    kind: 'primary',
  },
  {
    id: 'hudong',
    name: '壶东大桥',
    ax: 150.1,
    az: -2395.72,
    bx: 632.33,
    bz: -2407.01,
    width: 21.3,
    kind: 'primary',
  },
  {
    id: 'huxi',
    name: '壶西大桥',
    ax: -1784.86,
    az: -2476.87,
    bx: -1441.58,
    bz: -2476.21,
    width: 20.7,
    kind: 'primary',
  },
  {
    id: 'guangya',
    name: '广雅大桥',
    ax: -2001.1,
    az: -1050.15,
    bx: -1457.8,
    bz: -1052.96,
    width: 24.0,
    kind: 'primary',
  },
  {
    id: 'baisha',
    name: '白沙大桥',
    ax: 281.98,
    az: -3851.63,
    bx: 727.57,
    bz: -3855.19,
    width: 23.5,
    kind: 'primary',
  },
  {
    id: 'rail',
    name: '柳江铁桥',
    ax: -1974.7,
    az: -463.75,
    bx: -1362.6,
    bz: -573.73,
    width: 10.0,
    kind: 'rail',
  },
]);

// 柳江主河道外环开阔江面水印点（与动态河道标注严格错开 >1200m，任何缩放下零叠字）
const RIVER_WATERMARKS = Object.freeze([
  { x: 500, z: -1650, angle: -1.44, text: '柳 江  ·  LIUJIANG' },
  { x: 400, z: -3120, angle: -1.5, text: '柳 江  ·  LIUJIANG' },
  { x: -1715, z: -1560, angle: 1.5, text: '柳 江  ·  LIUJIANG' },
]);

// 动态高清河道地理标注（与底图水印完全分区，低于 POI 优先级且自动避让）
const RIVER_GEO_LABELS = Object.freeze([
  { id: 'river-south', x: -240, z: 648, angle: 0.02, text: '柳  江' },
  { id: 'river-east-south', x: 610, z: -240, angle: -1.25, text: '柳  江' },
  { id: 'river-west-south', x: -1660, z: -170, angle: 1.28, text: '柳  江' },
  { id: 'river-nw', x: -1980, z: -3350, angle: 0.88, text: '柳  江' },
]);

// 喀斯特山体 / 景区地标识别（给予自然绿点缀）
const SCENIC_HILL_RE = /马鞍山|鱼峰山|蟠龙山|瀑布|公园|山$/;
const ANNOTATION_PIN_STYLE = Object.freeze({
  primary_school: { color: '#f59e0b', tag: '小学' },
  middle_school: { color: '#ea580c', tag: '中学' },
  residential: { color: '#2563eb', tag: '小区' },
  landmark: { color: '#00b894', tag: '地标' },
  park: { color: '#16a34a', tag: '公园' },
  mall: { color: '#8b5cf6', tag: '商圈' },
  hospital: { color: '#ef4444', tag: '医院' },
  other: { color: '#64748b', tag: '地名' },
});

const VEHICLE_SHORT_MAP = Object.freeze({
  ninebot: '九号',
  scooter: '电驴',
  supercub: '幼兽',
  vespa: '维斯帕',
  cb400: 'CB400',
  fatboy: '哈雷',
  ninjah2: 'Ninja',
  kaneda: '赤影',
  miniev: 'MiniEV',
  wuling_miniev: 'MiniEV',
  nightvan: '夜宵车',
  flowertruck: '花铺卡',
  e100: 'E100',
  yepcamp: '悦也',
  rx7: 'RX-7',
  r34: 'GT-R',
  countach: '康塔什',
  nvision74: 'NV74',
  citymoto: 'City',
  silvershuttle: '银梭',
  ae86: 'AE86',
  suv: 'SUV',
});

const ONLINE_PLAYER_COLORS = Object.freeze(['#ff4d5a', '#0ea5e9', '#8b5cf6', '#f97316', '#ec4899', '#06b6d4']);

const SCALE_BAR_STEPS = [25, 50, 100, 200, 500, 1000, 2000, 3000];

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rr);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hashString(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function truncateLabel(str, maxChars) {
  const s = String(str || '').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars - 1)}…`;
}

function formatVehShort(veh) {
  if (!veh) return '';
  if (typeof veh === 'string') {
    const raw = veh.trim();
    const k = raw.toLowerCase();
    if (VEHICLE_SHORT_MAP[k]) return VEHICLE_SHORT_MAP[k];
    if (k.includes('miniev') || raw.includes('宏光')) return 'MiniEV';
    if (k.includes('ae86') || k.includes('trueno')) return 'AE86';
    if (k.includes('ninebot') || raw.includes('九号')) return '九号';
    if (raw.includes('外卖') || raw.includes('电驴')) return '电驴';
    if (k.includes('super cub') || raw.includes('幼兽')) return '幼兽';
    if (k.includes('vespa') || raw.includes('维斯帕')) return '维斯帕';
    if (k.includes('cb400')) return 'CB400';
    if (raw.includes('哈雷') || k.includes('fat boy')) return '哈雷';
    if (k.includes('ninja')) return 'Ninja';
    if (raw.includes('赤影')) return '赤影';
    if (raw.includes('夜宵')) return '夜宵车';
    if (raw.includes('花铺')) return '花铺卡';
    if (k.includes('e100')) return 'E100';
    if (raw.includes('悦也')) return '悦也';
    if (raw.includes('乘龙')) return '乘龙T7';
    if (raw.includes('公交') || raw.includes('末班车')) return '公交';
    if (k.includes('rx-7') || k.includes('rx7')) return 'RX-7';
    if (k.includes('gt-r') || k.includes('r34')) return 'GT-R';
    if (k.includes('countach')) return '康塔什';
    if (k.includes('n vision')) return 'NV74';
    if (raw.includes('银梭')) return '银梭';
    return truncateLabel(raw.split('·')[0].trim(), 6);
  }
  if (typeof veh === 'object') {
    return formatVehShort(veh.shortName || veh.label || veh.name || veh.id || veh.type || '');
  }
  return '';
}

function routeHexToRgba(hex, alpha = 1) {
  const v = typeof hex === 'number' && Number.isFinite(hex) ? hex : 0x00c896;
  const r = (v >> 16) & 255;
  const g = (v >> 8) & 255;
  const b = v & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function isInsideBounds(x, z, B, pad = 0) {
  return x >= B.minX - pad && x <= B.maxX + pad && z >= B.minZ - pad && z <= B.maxZ + pad;
}

function ringBBox(ring) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0];
    const z = ring[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function boxesIntersect(a, b) {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

/**
 * 利用 geometry.json 实测 terrain 高程栅格绘制柔和的喀斯特山体高程底色浮雕（位于公园底层）
 */
function paintKarstElevationTint(g, terrain, B, S) {
  if (!terrain || !Array.isArray(terrain.heights) || !terrain.nx || !terrain.nz) return;
  const { minX, minZ, step, nx, nz, heights } = terrain;
  const ix0 = Math.max(0, Math.floor((B.minX - minX) / step));
  const ix1 = Math.min(nx - 2, Math.ceil((B.maxX - minX) / step));
  const iz0 = Math.max(0, Math.floor((B.minZ - minZ) / step));
  const iz1 = Math.min(nz - 2, Math.ceil((B.maxZ - minZ) / step));
  if (ix1 <= ix0 || iz1 <= iz0) return;

  // 低分辨率柔和山体色阶缓冲（双线性平滑放大，避免锯齿方块，呈现手绘绘本般的青绿起伏）
  const rw = ix1 - ix0 + 1;
  const rh = iz1 - iz0 + 1;
  const reliefCanvas = document.createElement('canvas');
  reliefCanvas.width = rw;
  reliefCanvas.height = rh;
  const rg = reliefCanvas.getContext('2d');
  if (!rg) return;

  const img = rg.createImageData(rw, rh);
  const data = img.data;
  for (let iz = iz0; iz <= iz1; iz++) {
    const rowOff = iz * nx;
    const py = iz - iz0;
    for (let ix = ix0; ix <= ix1; ix++) {
      const h = heights[rowOff + ix];
      if (h < 18) continue;
      const px = ix - ix0;
      const idx = (py * rw + px) * 4;
      // 轻微西北光照浮雕阴影
      const hxPrev = ix > 0 ? heights[rowOff + ix - 1] : h;
      const hzPrev = iz > 0 ? heights[(iz - 1) * nx + ix] : h;
      const slope = (h - hxPrev + (h - hzPrev)) * 0.5;
      const shade = Math.max(-14, Math.min(14, slope * 0.65));
      let r = 212;
      let gr = 237;
      let b = 197;
      let a = 110;
      if (h >= 120) {
        r = 166;
        gr = 213;
        b = 148;
        a = 215;
      } else if (h >= 75) {
        r = 183;
        gr = 223;
        b = 166;
        a = 195;
      } else if (h >= 40) {
        r = 199;
        gr = 232;
        b = 183;
        a = 170;
      } else {
        const t = (h - 18) / 22;
        a = Math.round(45 + t * 110);
      }
      data[idx] = Math.max(0, Math.min(255, Math.round(r + shade)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(gr + shade * 0.9)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b + shade * 0.8)));
      data[idx + 3] = a;
    }
  }
  rg.putImageData(img, 0, 0);
  const dx = (minX + ix0 * step - B.minX) * S;
  const dz = (minZ + iz0 * step - B.minZ) * S;
  const dw = rw * step * S;
  const dh = rh * step * S;
  g.save();
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(reliefCanvas, dx, dz, dw, dh);
  g.restore();
}

/**
 * 利用 Marching Squares 在公园绿地之上、水体之前绘制细腻的喀斯特山峰等高线（马鞍山/鱼峰山/蟠龙山）
 * 分批提交 stroke（每 400 段一刷），避免 Skia 单次大路径光栅化耗时尖峰，像素效果 100% 一致
 */
function paintKarstContourLines(g, terrain, B, S) {
  if (!terrain || !Array.isArray(terrain.heights) || !terrain.nx || !terrain.nz) return;
  const { minX, minZ, step, nx, nz, heights } = terrain;
  const ix0 = Math.max(0, Math.floor((B.minX - minX) / step));
  const ix1 = Math.min(nx - 2, Math.ceil((B.maxX - minX) / step));
  const iz0 = Math.max(0, Math.floor((B.minZ - minZ) / step));
  const iz1 = Math.min(nz - 2, Math.ceil((B.maxZ - minZ) / step));
  if (ix1 <= ix0 || iz1 <= iz0) return;

  const levels = [28, 54, 84, 120, 160];
  const X = (x) => (x - B.minX) * S;
  const Z = (z) => (z - B.minZ) * S;
  const lightW = Math.max(1.2, 2.1 * S);
  const sageW = Math.max(0.75, 1.05 * S);
  const CHUNK_SEGS = 400;

  const interpEdge = (v0, v1, level, x0, z0, x1, z1) => {
    const d = v1 - v0;
    const t = Math.abs(d) < 1e-6 ? 0.5 : (level - v0) / d;
    return [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
  };

  const flushContourBatch = () => {
    g.strokeStyle = SCHEME_A_MINI_PALETTE.hillContourLight;
    g.lineWidth = lightW;
    g.stroke();
    g.strokeStyle = SCHEME_A_MINI_PALETTE.hillContourSage;
    g.lineWidth = sageW;
    g.stroke();
  };

  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';

  for (let li = 0; li < levels.length; li++) {
    const level = levels[li];
    let segCount = 0;
    g.beginPath();
    for (let iz = iz0; iz < iz1; iz++) {
      const z0 = minZ + iz * step;
      const z1 = z0 + step;
      const r0 = iz * nx;
      const r1 = (iz + 1) * nx;
      for (let ix = ix0; ix < ix1; ix++) {
        const h00 = heights[r0 + ix];
        const h10 = heights[r0 + ix + 1];
        const h11 = heights[r1 + ix + 1];
        const h01 = heights[r1 + ix];
        const code =
          (h00 >= level ? 1 : 0) |
          (h10 >= level ? 2 : 0) |
          (h11 >= level ? 4 : 0) |
          (h01 >= level ? 8 : 0);
        if (code === 0 || code === 15) continue;

        const x0 = minX + ix * step;
        const x1 = x0 + step;
        const pts = [];
        if ((h00 >= level) !== (h10 >= level)) pts.push(interpEdge(h00, h10, level, x0, z0, x1, z0));
        if ((h10 >= level) !== (h11 >= level)) pts.push(interpEdge(h10, h11, level, x1, z0, x1, z1));
        if ((h11 >= level) !== (h01 >= level)) pts.push(interpEdge(h11, h01, level, x1, z1, x0, z1));
        if ((h01 >= level) !== (h00 >= level)) pts.push(interpEdge(h01, h00, level, x0, z1, x0, z0));

        if (pts.length >= 2) {
          g.moveTo(X(pts[0][0]), Z(pts[0][1]));
          g.lineTo(X(pts[1][0]), Z(pts[1][1]));
          segCount++;
        }
        if (pts.length === 4) {
          g.moveTo(X(pts[2][0]), Z(pts[2][1]));
          g.lineTo(X(pts[3][0]), Z(pts[3][1]));
          segCount++;
        }
        if (segCount >= CHUNK_SEGS) {
          flushContourBatch();
          g.beginPath();
          segCount = 0;
        }
      }
    }
    if (segCount > 0) {
      flushContourBatch();
    }
  }
  g.restore();
}

/**
 * 创建可分片执行的 Scheme A 全城手绘风格底图构建任务（同步与异步后台预烘共用同一份渲染管线）
 * - 建筑群按每批 350 栋分块提交 fill/stroke，避开 Skia 万级子路径单次光栅化 O(N^2) 尖峰（1679ms -> ~70ms）
 * - 路网按线宽 0.5px 分桶合并 stroke，减少数千次冗余绘制调用
 */
const MAX_CITY_MAP_PIXELS = 16000000; // 严格低于 iOS Safari / 微信 WKWebView 单 Canvas 16.77M px (4096×4096) 硬上限
const MOBILE_MINIMAP_MIN_INTERVAL_MS = 50;
const MOBILE_MINIMAP_POS_EPS_M = 0.35;
const MOBILE_MINIMAP_YAW_EPS_RAD = 0.025;
const DESKTOP_MINIMAP_POS_EPS_M = 0.06;
const DESKTOP_MINIMAP_YAW_EPS_RAD = 0.004;

const _fullMapDrawCache = new WeakMap();
const _minimapDrawCache = new WeakMap();
const _mapRenderStats = {
  lastRedrawMs: 0,
  lastFullMapRedrawMs: 0,
  lastMinimapRedrawMs: 0,
  totalRedraws: 0,
  skippedRedraws: 0,
  lastSkipped: false,
  lastDrawAtMs: 0,
  lastDrawSeq: 0,
};

function nowPerfMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function shortestAngleDelta(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function computeMapDirtySignature(opts, W, H, dpr, scale, cx, cz) {
  const wp = opts.waypoint;
  const route = opts.activeRoute;
  const routeLen = Array.isArray(route?.points) ? route.points.length : 0;
  const bike = opts.bikeState;
  const car = opts.carState;
  const placesRevision = opts.placesRevision || 0;
  const trainsLen = Array.isArray(opts.monorailTrains) ? opts.monorailTrains.length : 0;
  const playersLen = Array.isArray(opts.onlinePlayers) ? opts.onlinePlayers.length : 0;
  const wpSig = wp && Number.isFinite(wp.x) && Number.isFinite(wp.z) ? `${Math.round(wp.x)},${Math.round(wp.z)}` : '';
  const bikeSig = bike?.deployed ? `${Math.round(bike.x || 0)},${Math.round(bike.z || 0)}` : '';
  const carSig = car?.deployed ? `${Math.round(car.x || 0)},${Math.round(car.z || 0)}` : '';
  return (
    `${W}x${H}@${dpr.toFixed(2)}|` +
    `${Math.round(cx * 10)},${Math.round(cz * 10)},${scale.toFixed(4)}|` +
    `${opts.category || 'all'}|${opts.hoveredKey || ''}|${opts.selectedKey || ''}|${opts.playerMode || ''}|` +
    `${placesRevision},${trainsLen},${playersLen},${routeLen}|` +
    `${wpSig}|${bikeSig}|${carSig}`
  );
}

export function getCityMapRenderStats() {
  return {
    lastRedrawMs: Number((_mapRenderStats.lastRedrawMs || 0).toFixed(3)),
    lastFullMapRedrawMs: Number((_mapRenderStats.lastFullMapRedrawMs || 0).toFixed(3)),
    lastMinimapRedrawMs: Number((_mapRenderStats.lastMinimapRedrawMs || 0).toFixed(3)),
    totalRedraws: _mapRenderStats.totalRedraws,
    skippedRedraws: _mapRenderStats.skippedRedraws,
    lastSkipped: Boolean(_mapRenderStats.lastSkipped),
    lastDrawAtMs: _mapRenderStats.lastDrawAtMs,
    lastDrawSeq: _mapRenderStats.lastDrawSeq,
    isMobile: isMobileOrTouchMapClient(),
  };
}

export function recordMinimapRedrawMs(ms, { skipped = false } = {}) {
  if (skipped) {
    _mapRenderStats.skippedRedraws += 1;
    _mapRenderStats.lastSkipped = true;
    return;
  }
  const safeMs = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  _mapRenderStats.lastRedrawMs = safeMs;
  _mapRenderStats.lastMinimapRedrawMs = safeMs;
  _mapRenderStats.totalRedraws += 1;
  _mapRenderStats.lastSkipped = false;
  _mapRenderStats.lastDrawAtMs = nowPerfMs();
  _mapRenderStats.lastDrawSeq += 1;
}

export function shouldSkipMinimapRedraw(
  prev,
  next,
  {
    isMobile = isMobileOrTouchMapClient(),
    nowMs = nowPerfMs(),
    minIntervalMs = MOBILE_MINIMAP_MIN_INTERVAL_MS,
    posEps = MOBILE_MINIMAP_POS_EPS_M,
    yawEps = MOBILE_MINIMAP_YAW_EPS_RAD,
  } = {}
) {
  if (!prev || !prev.hasDrawn || !next || next.force === true) return false;
  if (prev.markerSig !== next.markerSig) return false;
  if (prev.baseRef !== next.baseRef) return false;

  const px = Number.isFinite(next.px) ? next.px : 0;
  const pz = Number.isFinite(next.pz) ? next.pz : 0;
  const dist = Math.hypot(px - prev.px, pz - prev.pz);
  const yawDelta = shortestAngleDelta(next.yaw, prev.yaw);
  const elapsedMs = nowMs - prev.lastDrawAtMs;

  if (isMobile) {
    return elapsedMs < minIntervalMs && dist < posEps && yawDelta < yawEps;
  }
  if (next.hasPulseAnim) return false;
  return dist < DESKTOP_MINIMAP_POS_EPS_M && yawDelta < DESKTOP_MINIMAP_YAW_EPS_RAD;
}

export function createMinimapRedrawThrottle({
  isMobile = null,
  minIntervalMs = MOBILE_MINIMAP_MIN_INTERVAL_MS,
  posEps = MOBILE_MINIMAP_POS_EPS_M,
  yawEps = MOBILE_MINIMAP_YAW_EPS_RAD,
} = {}) {
  let lastState = null;
  let lastRedrawMs = 0;
  let redrawCount = 0;
  let skippedCount = 0;

  return {
    shouldSkip(nextState, nowMs = nowPerfMs()) {
      const mobileFlag = typeof isMobile === 'boolean' ? isMobile : isMobileOrTouchMapClient();
      const skip = shouldSkipMinimapRedraw(lastState, nextState, {
        isMobile: mobileFlag,
        nowMs,
        minIntervalMs,
        posEps,
        yawEps,
      });
      if (skip) {
        skippedCount += 1;
        recordMinimapRedrawMs(0, { skipped: true });
      }
      return skip;
    },
    markDrawn(state, redrawMs = 0, nowMs = nowPerfMs()) {
      lastState = {
        hasDrawn: true,
        px: Number.isFinite(state?.px) ? state.px : 0,
        pz: Number.isFinite(state?.pz) ? state.pz : 0,
        yaw: Number.isFinite(state?.yaw) ? state.yaw : 0,
        markerSig: String(state?.markerSig ?? ''),
        baseRef: state?.baseRef ?? null,
        lastDrawAtMs: nowMs,
      };
      lastRedrawMs = Number.isFinite(redrawMs) && redrawMs >= 0 ? redrawMs : 0;
      redrawCount += 1;
      recordMinimapRedrawMs(lastRedrawMs, { skipped: false });
    },
    invalidate() {
      lastState = null;
    },
    getStats() {
      return {
        lastRedrawMs: Number(lastRedrawMs.toFixed(3)),
        redrawCount,
        skippedCount,
      };
    },
  };
}

function isMobileOrTouchMapClient() {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|HarmonyOS|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  if ((navigator.maxTouchPoints || 0) > 1 && /Macintosh/i.test(ua)) {
    return true;
  }
  const shortEdge = Math.min(window.innerWidth || 0, window.innerHeight || 0);
  if (shortEdge > 0 && shortEdge <= 820 && (navigator.maxTouchPoints || 0) > 0) {
    return true;
  }
  return false;
}

export function resolveSafeCityMapScale(bounds, requestedScale = 0.68, { maxDim = null } = {}) {
  const B = bounds || PLINTH_BOUNDS;
  const worldW = Math.max(1, (B.maxX || 0) - (B.minX || 0));
  const worldH = Math.max(1, (B.maxZ || 0) - (B.minZ || 0));
  const rawS = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 0.68;
  const defaultMaxDim = isMobileOrTouchMapClient() ? 2048 : 4096;
  const dimCap = Number.isFinite(maxDim) && maxDim > 0 ? Math.min(4096, maxDim) : defaultMaxDim;
  const scaleByDim = dimCap / Math.max(worldW, worldH);
  const scaleByArea = Math.sqrt(MAX_CITY_MAP_PIXELS / (worldW * worldH));
  return Math.min(rawS, scaleByDim, scaleByArea);
}

export function disposeCityBaseMap(bm) {
  if (!bm || typeof bm !== 'object') return;
  if (bm.shared && bm.variant && _prebakedMapCache.get(bm.variant) === bm) {
    _prebakedMapCache.delete(bm.variant);
  }
  if (bm.bitmap) {
    try {
      bm.bitmap.close?.();
    } catch {
      // ignore bitmap close errors
    }
    bm.bitmap = null;
  }
  if (bm.image) {
    bm.image = null;
  }
  if (bm.drawable) {
    bm.drawable = null;
  }
  if (bm.canvas) {
    try {
      bm.canvas.width = 0;
      bm.canvas.height = 0;
    } catch {
      // ignore canvas release errors
    }
  }
}

const PREBAKED_CITY_MAP_SPEC = Object.freeze({
  version: 1,
  metaUrl: '/public/textures/ui/liuzhou-city-map-base.json',
  bounds: PLINTH_BOUNDS,
  variants: Object.freeze({
    mobile: Object.freeze({
      id: 'mobile',
      url: '/public/textures/ui/liuzhou-city-map-base-2048.webp',
      width: 1723,
      height: 2048,
      S: 2048 / (PLINTH_BOUNDS.maxZ - PLINTH_BOUNDS.minZ),
    }),
    desktop: Object.freeze({
      id: 'desktop',
      url: '/public/textures/ui/liuzhou-city-map-base-4096.webp',
      width: 3445,
      height: 4096,
      S: 4096 / (PLINTH_BOUNDS.maxZ - PLINTH_BOUNDS.minZ),
    }),
  }),
});

const _prebakedMapCache = new Map();
const _prebakedMapInflight = new Map();

function isDefaultPlinthBounds(bounds) {
  if (!bounds || bounds === PLINTH_BOUNDS) return true;
  return (
    Math.abs((bounds.minX ?? NaN) - PLINTH_BOUNDS.minX) < 1e-3 &&
    Math.abs((bounds.maxX ?? NaN) - PLINTH_BOUNDS.maxX) < 1e-3 &&
    Math.abs((bounds.minZ ?? NaN) - PLINTH_BOUNDS.minZ) < 1e-3 &&
    Math.abs((bounds.maxZ ?? NaN) - PLINTH_BOUNDS.maxZ) < 1e-3
  );
}

function resolvePrebakedVariant({ variant = null, quality = null, maxDim = null } = {}) {
  if (variant === 'mobile' || variant === 'desktop') return variant;
  if (quality === 'mobile') return 'mobile';
  if (Number.isFinite(maxDim) && maxDim > 0) {
    return maxDim <= 2048 ? 'mobile' : 'desktop';
  }
  return isMobileOrTouchMapClient() ? 'mobile' : 'desktop';
}

export function getPrebakedCityBaseMapSpec({ quality = null, variant = null, maxDim = null } = {}) {
  const varKey = resolvePrebakedVariant({ variant, quality, maxDim });
  const v = PREBAKED_CITY_MAP_SPEC.variants[varKey] || PREBAKED_CITY_MAP_SPEC.variants.mobile;
  return {
    variant: v.id,
    url: assetUrl(v.url),
    originUrl: originAssetUrl(v.url),
    metaUrl: assetUrl(PREBAKED_CITY_MAP_SPEC.metaUrl),
    originMetaUrl: originAssetUrl(PREBAKED_CITY_MAP_SPEC.metaUrl),
    width: v.width,
    height: v.height,
    S: v.S,
    bounds: PLINTH_BOUNDS,
  };
}

export function getCachedCityBaseMap({ quality = null, variant = null, maxDim = null } = {}) {
  const varKey = resolvePrebakedVariant({ variant, quality, maxDim });
  const cached = _prebakedMapCache.get(varKey);
  if (cached && (cached.bitmap || cached.image || cached.canvas)) {
    return cached;
  }
  if (cached) _prebakedMapCache.delete(varKey);
  return null;
}

async function decodeWebpBlobToDrawable(blob, fallbackUrl) {
  if (blob && typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      if (bmp && bmp.width > 0 && bmp.height > 0) {
        return { bitmap: bmp, image: null, width: bmp.width, height: bmp.height };
      }
      try {
        bmp?.close?.();
      } catch {
        // ignore
      }
    } catch {
      // Safari / older iOS fallback to HTMLImageElement below
    }
  }

  if (typeof Image !== 'function') {
    throw new Error('No image decoder available');
  }

  const objUrl =
    blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : null;

  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      if (!objUrl) el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = objUrl || fallbackUrl;
    });
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => {});
    }
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w <= 0 || h <= 0) {
      throw new Error('Decoded image has empty dimensions');
    }
    // 将 HTMLImageElement 同时挂到 bitmap/image，兼容仅读 bm.bitmap || bm.canvas 的旧调用方（close?.() 安全空操作）
    return { bitmap: img, image: img, width: w, height: h };
  } finally {
    if (objUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 预加载离线烘焙的 2D 全城底图（WebP + ImageBitmap / Safari Image 降级，零主线程绘制开销）。
 * 单飞去重、永不抛异常（缺失/网络异常时静默返回 null，交由调用方无缝回退运行时 Canvas 渲染）。
 */
export function preloadCityBaseMap({
  quality = null,
  variant = null,
  maxDim = null,
  bounds = PLINTH_BOUNDS,
  timeoutMs = 8000,
} = {}) {
  if (typeof fetch !== 'function' || !isDefaultPlinthBounds(bounds)) {
    return Promise.resolve(null);
  }
  const spec = getPrebakedCityBaseMapSpec({ quality, variant, maxDim });
  const varKey = spec.variant;

  const cached = getCachedCityBaseMap({ variant: varKey });
  if (cached) return Promise.resolve(cached);

  const inflight = _prebakedMapInflight.get(varKey);
  if (inflight) return inflight;

  const task = (async () => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer =
      controller && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            try {
              controller.abort();
            } catch {
              // ignore
            }
          }, timeoutMs)
        : null;
    try {
      const fetchOpts = controller
        ? { signal: controller.signal, credentials: 'same-origin' }
        : { credentials: 'same-origin' };
      const urls =
        spec.originUrl && spec.originUrl !== spec.url
          ? [spec.url, spec.originUrl]
          : [spec.url];
      let blob = null;
      let resolvedUrl = spec.url;
      for (let i = 0; i < urls.length; i++) {
        const targetUrl = urls[i];
        try {
          const res = await fetch(targetUrl, fetchOpts);
          if (!res || !res.ok) continue;
          const candidate = await res.blob();
          if (candidate && candidate.size >= 1024) {
            blob = candidate;
            resolvedUrl = targetUrl;
            break;
          }
        } catch (err) {
          if (controller?.signal?.aborted) throw err;
        }
      }
      if (!blob) return null;

      const decoded = await decodeWebpBlobToDrawable(blob, resolvedUrl);
      const B = PLINTH_BOUNDS;
      const width = decoded.width;
      const height = decoded.height;
      const S = width / (B.maxX - B.minX);
      const X = (x) => (x - B.minX) * S;
      const Z = (z) => (z - B.minZ) * S;

      const result = {
        canvas: null,
        bitmap: decoded.bitmap,
        image: decoded.image,
        drawable: decoded.bitmap || decoded.image,
        width,
        height,
        S,
        X,
        Z,
        bounds: B,
        variant: varKey,
        source: 'prebaked',
        url: resolvedUrl,
        shared: true,
        dispose() {
          disposeCityBaseMap(result);
        },
      };
      _prebakedMapCache.set(varKey, result);
      return result;
    } catch {
      return null;
    } finally {
      if (timer != null) clearTimeout(timer);
      _prebakedMapInflight.delete(varKey);
    }
  })();

  _prebakedMapInflight.set(varKey, task);
  return task;
}

function createCityBaseMapJob(geo, { scale = 0.68, bounds, maxDim = null } = {}) {
  let geoRef = geo;
  geo = null;
  const B = bounds || PLINTH_BOUNDS;
  const S = resolveSafeCityMapScale(B, scale, { maxDim });
  const W = Math.max(1, Math.min(4096, Math.ceil((B.maxX - B.minX) * S)));
  const H = Math.max(1, Math.min(4096, Math.ceil((B.maxZ - B.minZ) * S)));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');

  const X = (x) => (x - B.minX) * S;
  const Z = (z) => (z - B.minZ) * S;

  const traceRing = (ring, ox = 0, oz = 0) => {
    if (!ring || ring.length < 3) return;
    g.moveTo(X(ring[0][0]) + ox, Z(ring[0][1]) + oz);
    for (let i = 1; i < ring.length; i++) {
      g.lineTo(X(ring[i][0]) + ox, Z(ring[i][1]) + oz);
    }
    g.closePath();
  };

  const result = {
    canvas,
    bitmap: null,
    width: W,
    height: H,
    S,
    X,
    Z,
    bounds: B,
    dispose() {
      disposeCityBaseMap(result);
    },
  };
  const tasks = [];
  const largeParks = [];
  const visibleStd = [];
  const visibleTall = [];
  const strokedBldgs = [];
  const BLDG_CHUNK = 350;

  // Step 1: 纸白底色 + 500m 测绘网格 + 喀斯特地形高程色阶
  tasks.push(() => {
    g.fillStyle = SCHEME_A_MINI_PALETTE.ground;
    g.fillRect(0, 0, W, H);

    g.save();
    g.strokeStyle = SCHEME_A_MINI_PALETTE.gridLine;
    g.lineWidth = 1;
    g.beginPath();
    const gridStep = 500;
    const gxStart = Math.ceil(B.minX / gridStep) * gridStep;
    for (let x = gxStart; x <= B.maxX; x += gridStep) {
      const px = Math.round(X(x)) + 0.5;
      g.moveTo(px, 0);
      g.lineTo(px, H);
    }
    const gzStart = Math.ceil(B.minZ / gridStep) * gridStep;
    for (let z = gzStart; z <= B.maxZ; z += gridStep) {
      const pz = Math.round(Z(z)) + 0.5;
      g.moveTo(0, pz);
      g.lineTo(W, pz);
    }
    g.stroke();
    g.restore();

    if (geoRef?.terrain) {
      paintKarstElevationTint(g, geoRef.terrain, B, S);
    }
  });

  // Step 2: 公园与绿地底色 + 大中型绿地内描边等高感
  tasks.push(() => {
    const parks = geoRef?.parks || [];
    g.fillStyle = SCHEME_A_MINI_PALETTE.parkBase;
    for (let i = 0; i < parks.length; i++) {
      const p = parks[i];
      const rings = p?.rings;
      if (!rings || !rings.length) continue;
      const bb = ringBBox(rings[0]);
      if (bb.maxX < B.minX - 60 || bb.minX > B.maxX + 60 || bb.maxZ < B.minZ - 60 || bb.minZ > B.maxZ + 60) {
        continue;
      }
      g.beginPath();
      for (let r = 0; r < rings.length; r++) traceRing(rings[r]);
      g.fill('evenodd');
      if (bb.maxX - bb.minX >= 65 || bb.maxZ - bb.minZ >= 65) {
        largeParks.push(rings);
      }
    }

    if (largeParks.length) {
      g.save();
      g.lineJoin = 'round';
      for (let i = 0; i < largeParks.length; i++) {
        const rings = largeParks[i];
        g.save();
        g.beginPath();
        for (let r = 0; r < rings.length; r++) traceRing(rings[r]);
        g.clip('evenodd');
        g.strokeStyle = SCHEME_A_MINI_PALETTE.parkInner;
        g.lineWidth = Math.max(5.5, 13 * S);
        g.stroke();
        g.strokeStyle = SCHEME_A_MINI_PALETTE.parkContour;
        g.lineWidth = Math.max(1.0, 1.9 * S);
        g.stroke();
        g.restore();
      }
      g.restore();
    }
  });

  // Step 3: 喀斯特山体等高线
  tasks.push(() => {
    if (geoRef?.terrain) {
      paintKarstContourLines(g, geoRef.terrain, B, S);
    }
  });

  // Step 4: 柳江主河道与湖泊池塘（浅滩高光 + 江面水印 + 岸线描边）
  tasks.push(() => {
    const waters = geoRef?.waters || [];
    g.save();
    g.lineJoin = 'round';
    for (let i = 0; i < waters.length; i++) {
      const w = waters[i];
      const rings = w?.rings;
      if (!rings || !rings.length) continue;
      const bb = ringBBox(rings[0]);
      if (bb.maxX < B.minX - 100 || bb.minX > B.maxX + 100 || bb.maxZ < B.minZ - 100 || bb.minZ > B.maxZ + 100) {
        continue;
      }
      g.save();
      g.beginPath();
      for (let r = 0; r < rings.length; r++) traceRing(rings[r]);
      g.fillStyle = SCHEME_A_MINI_PALETTE.waterFill;
      g.fill('evenodd');

      g.clip('evenodd');
      g.strokeStyle = SCHEME_A_MINI_PALETTE.waterHighlight;
      g.lineWidth = Math.max(7, 19 * S);
      g.stroke();
      g.strokeStyle = SCHEME_A_MINI_PALETTE.waterFoam;
      g.lineWidth = Math.max(2.2, 5.2 * S);
      g.stroke();

      if (i === 0) {
        const fontSize = Math.max(11, Math.round(24 * S));
        g.font = `italic 700 ${fontSize}px ${UI_FONT}`;
        g.fillStyle = SCHEME_A_MINI_PALETTE.waterMark;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        for (let m = 0; m < RIVER_WATERMARKS.length; m++) {
          const wm = RIVER_WATERMARKS[m];
          if (!isInsideBounds(wm.x, wm.z, B, 200)) continue;
          g.save();
          g.translate(X(wm.x), Z(wm.z));
          g.rotate(wm.angle);
          g.fillText(wm.text, 0, 0);
          g.restore();
        }
      }
      g.restore();

      g.beginPath();
      for (let r = 0; r < rings.length; r++) traceRing(rings[r]);
      g.strokeStyle = SCHEME_A_MINI_PALETTE.waterStroke;
      g.lineWidth = Math.max(1.15, 2.0 * S);
      g.stroke();
    }
    g.restore();
  });

  // Step 5: 建筑群分桶筛选（随后动态压入分块绘制任务，单块约 0.8~1.5ms）
  const stdShift = Math.max(1.3, 1.6 * (S / 0.68));
  const tallShift = Math.max(2.2, 2.8 * (S / 0.68));
  const bldgTasks = [];
  const pushFillChunks = (rings, fillStyle, ox = 0, oz = 0) => {
    for (let start = 0; start < rings.length; start += BLDG_CHUNK) {
      const end = Math.min(rings.length, start + BLDG_CHUNK);
      bldgTasks.push(() => {
        g.beginPath();
        for (let i = start; i < end; i++) traceRing(rings[i], ox, oz);
        g.fillStyle = fillStyle;
        g.fill();
      });
    }
  };
  const pushStrokeChunks = (rings) => {
    for (let start = 0; start < rings.length; start += BLDG_CHUNK) {
      const end = Math.min(rings.length, start + BLDG_CHUNK);
      bldgTasks.push(() => {
        g.beginPath();
        for (let i = start; i < end; i++) traceRing(rings[i]);
        g.strokeStyle = SCHEME_A_MINI_PALETTE.buildingStroke;
        g.lineWidth = 0.85;
        g.lineJoin = 'round';
        g.stroke();
      });
    }
  };

  tasks.push(() => {
    const buildings = geoRef?.buildings || [];
    const minStrokeSpanWorld = 7.0 / S;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const ring = b?.ring;
      if (!ring || ring.length < 3) continue;
      const bb = ringBBox(ring);
      if (bb.maxX < B.minX - 20 || bb.minX > B.maxX + 20 || bb.maxZ < B.minZ - 20 || bb.minZ > B.maxZ + 20) {
        continue;
      }
      const isTall = (b.height || 0) >= 34;
      if (isTall) visibleTall.push(ring);
      else visibleStd.push(ring);
      if (bb.maxX - bb.minX >= minStrokeSpanWorld || bb.maxZ - bb.minZ >= minStrokeSpanWorld) {
        strokedBldgs.push(ring);
      }
    }
    // Pass A: 2.5D 东南投影 -> Pass B: 浅灰石顶面 -> Pass C: 中大型建筑发丝描边
    pushFillChunks(visibleStd, SCHEME_A_MINI_PALETTE.buildingShadow, stdShift, stdShift);
    pushFillChunks(visibleTall, SCHEME_A_MINI_PALETTE.buildingTallShadow, tallShift, tallShift);
    pushFillChunks(visibleStd, SCHEME_A_MINI_PALETTE.buildingFill);
    pushFillChunks(visibleTall, SCHEME_A_MINI_PALETTE.buildingTallFill);
    pushStrokeChunks(strokedBldgs);
    if (bldgTasks.length) {
      tasks.splice(taskIndex + 1, 0, ...bldgTasks);
    }
  });

  // Step 6: 分级路网（按线宽 0.5px 量化合批 stroke）
  tasks.push(() => {
    const roads = geoRef?.roads || [];
    const normalByKind = Object.create(null);
    const bridgeByKind = Object.create(null);
    for (const k of ROAD_ORDER) {
      normalByKind[k] = [];
      bridgeByKind[k] = [];
    }
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (!r?.path || r.path.length < 2) continue;
      const k = SCHEME_A_MINI_PALETTE.roads[r.kind] ? r.kind : 'residential';
      if (r.bridge) bridgeByKind[k].push(r);
      else normalByKind[k].push(r);
    }

    const drawRoadBuckets = (buckets, isBridgePass) => {
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const pass of ['casing', 'fill']) {
        for (let ki = 0; ki < ROAD_ORDER.length; ki++) {
          const kind = ROAD_ORDER[ki];
          const list = buckets[kind];
          if (!list.length) continue;
          const st = SCHEME_A_MINI_PALETTE.roads[kind];
          if (pass === 'casing' && !st.casing && !isBridgePass) continue;

          g.strokeStyle =
            pass === 'casing'
              ? isBridgePass
                ? '#9eb2c4'
                : st.casing
              : st.fill;
          g.setLineDash(pass === 'fill' && st.dash ? [3.5, 3] : []);

          const byWidth = new Map();
          for (let i = 0; i < list.length; i++) {
            const r = list[i];
            const w = Math.max(st.min, (r.width || 6) * S);
            const rawLw = pass === 'casing' ? w + (isBridgePass ? 2.4 : 1.7) : w;
            const lw = Math.round(rawLw * 2) / 2;
            let bucket = byWidth.get(lw);
            if (!bucket) {
              bucket = [];
              byWidth.set(lw, bucket);
            }
            bucket.push(r.path);
          }

          for (const [lw, paths] of byWidth) {
            g.lineWidth = lw;
            for (let start = 0; start < paths.length; start += 280) {
              const end = Math.min(paths.length, start + 280);
              g.beginPath();
              for (let i = start; i < end; i++) {
                const p = paths[i];
                g.moveTo(X(p[0][0]), Z(p[0][1]));
                for (let j = 1; j < p.length; j++) {
                  g.lineTo(X(p[j][0]), Z(p[j][1]));
                }
              }
              g.stroke();
            }
          }
        }
      }
      g.setLineDash([]);
      g.restore();
    };

    drawRoadBuckets(normalByKind, false);
    drawRoadBuckets(bridgeByKind, true);
  });

  // Step 7: 百里柳江 9 座跨江大桥洁净桥面加强
  tasks.push(() => {
    g.save();
    g.lineCap = 'butt';
    g.lineJoin = 'round';
    for (let i = 0; i < DEFAULT_LIUJIANG_BRIDGES.length; i++) {
      const br = DEFAULT_LIUJIANG_BRIDGES[i];
      if (!isInsideBounds((br.ax + br.bx) * 0.5, (br.az + br.bz) * 0.5, B, 200)) continue;
      const x0 = X(br.ax);
      const z0 = Z(br.az);
      const x1 = X(br.bx);
      const z1 = Z(br.bz);
      const deckW = Math.max(br.kind === 'rail' ? 3.2 : 5.2, br.width * 0.44 * S);

      g.strokeStyle = 'rgba(38, 102, 138, 0.24)';
      g.lineWidth = deckW + 2.4;
      g.beginPath();
      g.moveTo(x0 + 2.0, z0 + 2.2);
      g.lineTo(x1 + 2.0, z1 + 2.2);
      g.stroke();

      if (br.kind === 'rail') {
        g.strokeStyle = '#6c7e90';
        g.lineWidth = deckW + 1.8;
        g.beginPath();
        g.moveTo(x0, z0);
        g.lineTo(x1, z1);
        g.stroke();

        g.strokeStyle = '#eef3f7';
        g.lineWidth = Math.max(1.4, deckW * 0.58);
        g.setLineDash([4.5, 4.5]);
        g.beginPath();
        g.moveTo(x0, z0);
        g.lineTo(x1, z1);
        g.stroke();
        g.setLineDash([]);
      } else {
        g.strokeStyle = br.kind === 'primary' ? '#c9ad62' : '#9eb0c0';
        g.lineWidth = deckW + 2.2;
        g.beginPath();
        g.moveTo(x0, z0);
        g.lineTo(x1, z1);
        g.stroke();

        g.strokeStyle = br.kind === 'primary' ? '#ffebad' : '#ffffff';
        g.lineWidth = deckW;
        g.beginPath();
        g.moveTo(x0, z0);
        g.lineTo(x1, z1);
        g.stroke();

        g.strokeStyle = 'rgba(205, 174, 104, 0.55)';
        g.lineWidth = 0.85;
        g.setLineDash([4, 4]);
        g.beginPath();
        g.moveTo(x0, z0);
        g.lineTo(x1, z1);
        g.stroke();
        g.setLineDash([]);
      }
    }
    g.restore();
  });

// ---------------------------------------------------------------------------
// 飞艇 A 线 · 城中·柳江画廊环线（2D 底图航线绘制）
// 曲线采样与 three.CatmullRomCurve3(centripetal) 数学一致，保证 2D 航线与 3D 飞行轨迹重合。
// ---------------------------------------------------------------------------
function evalCentripetalCR(a, b, ta, tb, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * ta + (-2 * t3 + 3 * t2) * b + (t3 - t2) * tb;
}

function sampleClosedCentripetalCR(points, perSeg = 18) {
  const n = points.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    let dt0 = Math.pow((p0.x - p1.x) ** 2 + (p0.z - p1.z) ** 2, 0.25);
    let dt1 = Math.pow((p1.x - p2.x) ** 2 + (p1.z - p2.z) ** 2, 0.25);
    let dt2 = Math.pow((p2.x - p3.x) ** 2 + (p2.z - p3.z) ** 2, 0.25);
    if (dt1 < 1e-4) dt1 = 1;
    if (dt0 < 1e-4) dt0 = dt1;
    if (dt2 < 1e-4) dt2 = dt1;
    const tx1 = ((p1.x - p0.x) / dt0 - (p2.x - p0.x) / (dt0 + dt1) + (p2.x - p1.x) / dt1) * dt1;
    const tz1 = ((p1.z - p0.z) / dt0 - (p2.z - p0.z) / (dt0 + dt1) + (p2.z - p1.z) / dt1) * dt1;
    const tx2 = ((p2.x - p1.x) / dt1 - (p3.x - p1.x) / (dt1 + dt2) + (p3.x - p2.x) / dt2) * dt1;
    const tz2 = ((p2.z - p1.z) / dt1 - (p3.z - p1.z) / (dt1 + dt2) + (p3.z - p2.z) / dt2) * dt1;
    for (let k = 0; k < perSeg; k++) {
      const t = k / perSeg;
      out.push({
        x: evalCentripetalCR(p1.x, p2.x, tx1, tx2, t),
        z: evalCentripetalCR(p1.z, p2.z, tz1, tz2, t),
      });
    }
  }
  return out;
}

function paintAirshipRouteA2D(g, B, S, X, Z) {
  const route = AIRSHIP_ROUTE_A;
  if (!route || !Array.isArray(route.waypoints) || route.waypoints.length < 4) return;
  const visible = route.waypoints.some(([x, z]) => x > B.minX - 300 && x < B.maxX + 300 && z > B.minZ - 300 && z < B.maxZ + 300);
  if (!visible) return;

  const lineW = Math.max(1.3, 26 * S);
  const dash = Math.max(4.5, 52 * S);
  const gap = Math.max(3.2, 34 * S);
  const samp = sampleClosedCentripetalCR(route.waypoints.map(([x, z]) => ({ x, z })), 18);

  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';

  const trace = () => {
    g.beginPath();
    for (let i = 0; i < samp.length; i++) {
      const px = X(samp[i].x);
      const pz = Z(samp[i].z);
      if (i === 0) g.moveTo(px, pz);
      else g.lineTo(px, pz);
    }
    g.closePath();
  };

  // 1) 纸白护边（压在建筑/路网上仍保持清晰）
  trace();
  g.setLineDash([]);
  g.strokeStyle = 'rgba(247, 249, 246, 0.9)';
  g.lineWidth = lineW + 2.6;
  g.stroke();

  // 2) 朱红虚线航线（与飞艇涂装同色 #e0603f）
  trace();
  g.setLineDash([dash, gap]);
  g.strokeStyle = '#e0603f';
  g.lineWidth = lineW;
  g.stroke();
  g.setLineDash([]);

  // 3) 四座系留塔浮台站点（白底朱红环 + 实心点 + 站名）
  const fs = Math.max(12, Math.round(235 * S));
  for (const st of route.stations) {
    if (st.x < B.minX - 200 || st.x > B.maxX + 200 || st.z < B.minZ - 200 || st.z > B.maxZ + 200) continue;
    const px = X(st.x);
    const pz = Z(st.z);
    const r = Math.max(4.6, 104 * S);
    // 外圈白晕
    g.beginPath();
    g.arc(px, pz, r + Math.max(1.5, r * 0.42), 0, Math.PI * 2);
    g.fillStyle = 'rgba(247, 249, 246, 0.94)';
    g.fill();
    // 白底朱红环
    g.beginPath();
    g.arc(px, pz, r, 0, Math.PI * 2);
    g.fillStyle = '#ffffff';
    g.fill();
    g.strokeStyle = '#b9482f';
    g.lineWidth = Math.max(1.7, r * 0.42);
    g.stroke();
    // 中心点
    g.beginPath();
    g.arc(px, pz, r * 0.44, 0, Math.PI * 2);
    g.fillStyle = '#e0603f';
    g.fill();
    // 站名（浮台上方）
    const label = st.name || '';
    if (label) paintAirshipHaloText(g, label, px, pz - (r + fs * 0.86), fs, '#9c3a24');
  }

  // 4) 航线图例（环线北缘上方：小飞艇图标 + 航线名）
  {
    const lx = X(-1180);
    const lz = Z(-3010);
    const text = '飞艇 A 线 · 柳江画廊环线';
    const fsL = Math.max(12, Math.round(225 * S));
    g.font = `800 ${fsL}px ${UI_FONT}`;
    const tw = g.measureText(text).width;
    const iconW = fsL * 2.0;
    const totalW = iconW + fsL * 0.55 + tw;
    const startX = lx - totalW / 2;
    // 图标：小飞艇（米白椭圆 + 朱红描边 + 吊舱）
    const cx = startX + iconW * 0.5;
    const cy = lz;
    g.beginPath();
    g.ellipse(cx, cy, iconW * 0.5, iconW * 0.22, 0, 0, Math.PI * 2);
    g.fillStyle = '#f6f0e4';
    g.fill();
    g.strokeStyle = '#b9482f';
    g.lineWidth = Math.max(1.4, 1.5 + fsL * 0.06);
    g.stroke();
    g.beginPath();
    g.moveTo(cx + iconW * 0.42, cy);
    g.lineTo(cx + iconW * 0.6, cy);
    g.strokeStyle = '#b9482f';
    g.stroke();
    g.beginPath();
    g.rect(cx - iconW * 0.2, cy + iconW * 0.22, iconW * 0.4, iconW * 0.12);
    g.fillStyle = '#e0603f';
    g.fill();
    // 文本
    paintAirshipHaloText(g, text, startX + iconW + fsL * 0.55 + tw * 0.5, lz, fsL, '#a8402a');
  }

  g.restore();
}

function paintAirshipHaloText(g, text, x, y, fs, color = '#39424e', rot = 0) {
  g.save();
  g.translate(x, y);
  if (rot) g.rotate(rot);
  g.font = `800 ${fs}px ${UI_FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(2.6, fs * 0.3);
  g.strokeStyle = 'rgba(247,249,246,0.94)';
  g.strokeText(text, 0, 0);
  g.fillStyle = color;
  g.fillText(text, 0, 0);
  g.restore();
}

  // Step 8: 2026-12 飞艇 A 线「城中·柳江画廊环线」观光航线（朱红虚线 + 4 座系留塔浮台站点 + 航线名，绘于路网/建筑之上）
  tasks.push(() => {
    paintAirshipRouteA2D(g, B, S, X, Z);
  });

  let taskIndex = 0;
  let completed = false;
  const releaseInputs = () => {
    geoRef = null;
    tasks.length = 0;
    bldgTasks.length = 0;
    largeParks.length = 0;
    visibleStd.length = 0;
    visibleTall.length = 0;
    strokedBldgs.length = 0;
  };

  return {
    step(budgetMs = 5) {
      if (completed) return true;
      const start = performance.now();
      while (taskIndex < tasks.length) {
        const fn = tasks[taskIndex];
        tasks[taskIndex] = null;
        if (fn) fn();
        taskIndex++;
        if (performance.now() - start >= budgetMs) break;
      }
      if (taskIndex >= tasks.length) {
        completed = true;
        releaseInputs();
      }
      return completed;
    },
    finish() {
      if (!completed) {
        while (taskIndex < tasks.length) {
          const fn = tasks[taskIndex];
          tasks[taskIndex] = null;
          if (fn) fn();
          taskIndex++;
        }
        completed = true;
        releaseInputs();
      }
      return result;
    },
    isDone() {
      return completed;
    },
    releaseInputs,
    getResult() {
      return result;
    },
  };
}

/**
 * 同步构建高分辨率 Scheme A 全城手绘风格底图画布
 * @param {object} geo geometry.json 数据
 * @param {{ scale?: number, bounds?: { minX:number, maxX:number, minZ:number, maxZ:number } }} [options]
 * @returns {{ canvas: HTMLCanvasElement, S: number, X: (x:number)=>number, Z: (z:number)=>number, bounds: object }}
 */
export function buildCityBaseMap(geo, { scale = 0.68, bounds, maxDim = null } = {}) {
  return createCityBaseMapJob(geo, { scale, bounds, maxDim }).finish();
}

/**
 * 时间切片后台异步构建高分辨率 Scheme A 全城底图（按需烘焙，支持打开地图时一键提速）
 * @param {object} geo geometry.json 数据
 * @param {{ scale?: number, bounds?: object, maxDim?: number, sliceBudgetMs?: number, priority?: 'idle'|'raf', onReady?: (res:object)=>void }} [options]
 */
export function buildCityBaseMapAsync(
  geo,
  {
    scale = 0.68,
    bounds,
    maxDim = null,
    sliceBudgetMs = 5,
    priority = 'idle',
    onReady = null,
    preferPrebaked = true,
    forceRuntime = false,
    quality = null,
    variant = null,
  } = {}
) {
  let geoRef = geo;
  geo = null;
  let readyCallback = typeof onReady === 'function' ? onReady : null;
  onReady = null;
  let job = null;
  let resolvedResult = null;
  let mode = priority === 'raf' ? 'raf' : 'idle';
  let cancelled = false;
  let ready = false;
  let timerId = null;
  let timerKind = '';
  let resolvePromise = null;

  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });

  const deliverReady = (res) => {
    if (cancelled || ready) return;
    resolvedResult = res;
    ready = true;
    geoRef = null;
    if (job) {
      job.releaseInputs?.();
      job = null;
    }
    const cb = readyCallback;
    readyCallback = null;
    if (typeof cb === 'function') {
      try {
        cb(res);
      } catch {
        // ignore callback errors
      }
    }
    resolvePromise(res);
  };

  const clearScheduled = () => {
    if (timerId == null) return;
    if (timerKind === 'idle' && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(timerId);
    } else if (timerKind === 'raf' && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(timerId);
    } else {
      clearTimeout(timerId);
    }
    timerId = null;
    timerKind = '';
  };

  const scheduleNext = () => {
    if (cancelled || ready || !job || timerId != null) return;
    if (mode === 'raf' && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      timerKind = 'raf';
      timerId = window.requestAnimationFrame(runSlice);
    } else if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      timerKind = 'idle';
      timerId = window.requestIdleCallback(runSlice, { timeout: 120 });
    } else {
      timerKind = 'timeout';
      timerId = setTimeout(runSlice, 16);
    }
  };

  const runSlice = (deadline) => {
    timerId = null;
    timerKind = '';
    if (cancelled || ready || !job) return;
    let budget = mode === 'raf' ? Math.max(sliceBudgetMs, 10) : sliceBudgetMs;
    if (deadline && typeof deadline.timeRemaining === 'function' && mode === 'idle') {
      budget = Math.max(2, Math.min(budget, deadline.timeRemaining() - 1));
    }
    const done = job.step(budget);
    if (done) {
      const res = job.getResult();
      job = null;
      res.source = 'runtime';
      const finalize = (bmp) => {
        if (cancelled) {
          try {
            bmp?.close?.();
          } catch {
            // ignore
          }
          disposeCityBaseMap(res);
          return;
        }
        if (bmp) {
          res.bitmap = bmp;
          res.drawable = bmp;
          // 释放已烘培完成的原始可变画布缓冲，仅保留一份常驻 GPU 的只读 ImageBitmap
          res.canvas.width = 0;
          res.canvas.height = 0;
        }
        deliverReady(res);
      };
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(res.canvas)
          .then((bmp) => finalize(bmp))
          .catch(() => finalize(null));
      } else {
        finalize(null);
      }
    } else {
      scheduleNext();
    }
  };

  const startRuntimeFallback = () => {
    if (cancelled || ready || job) return;
    const fallbackMaxDim = maxDim ?? (variant === 'mobile' || quality === 'mobile' ? 2048 : null);
    const srcGeo = geoRef;
    geoRef = null;
    job = createCityBaseMapJob(srcGeo, { scale, bounds, maxDim: fallbackMaxDim });
    scheduleNext();
  };

  const canUsePrebaked =
    preferPrebaked &&
    !forceRuntime &&
    typeof fetch === 'function' &&
    isDefaultPlinthBounds(bounds);

  if (canUsePrebaked) {
    const cached = getCachedCityBaseMap({ quality, variant, maxDim });
    if (cached) {
      // 微任务投递，避免调用方 `cityBaseMapJob = buildCityBaseMapAsync(...)` 赋值前同步触发 onReady
      Promise.resolve().then(() => deliverReady(cached));
    } else {
      preloadCityBaseMap({ quality, variant, maxDim, bounds: bounds || PLINTH_BOUNDS }).then((prebaked) => {
        if (cancelled || ready) return;
        if (prebaked) {
          deliverReady(prebaked);
        } else {
          startRuntimeFallback();
        }
      });
    }
  } else {
    startRuntimeFallback();
  }

  return {
    promise,
    isReady: () => ready,
    getResult: () => (ready ? resolvedResult : null),
    prioritize() {
      if (cancelled || ready || mode === 'raf') return;
      mode = 'raf';
      if (job) {
        clearScheduled();
        scheduleNext();
      }
    },
    cancel() {
      cancelled = true;
      clearScheduled();
      geoRef = null;
      readyCallback = null;
      if (job) {
        job.releaseInputs?.();
        disposeCityBaseMap(job.getResult());
        job = null;
      }
    },
    dispose() {
      cancelled = true;
      clearScheduled();
      geoRef = null;
      readyCallback = null;
      if (job) {
        job.releaseInputs?.();
        disposeCityBaseMap(job.getResult());
        job = null;
      }
    },
  };
}

/**
 * 归一化锚点短显示名（保证标签胶囊简洁不臃肿，同时 hitTarget.name 保留官方全称）
 */
function resolveAnchorDisplayName(anchor, scale) {
  const raw = String(anchor?.name || '').trim();
  if (!raw) return '';
  if (anchor?.isPrimaryHome) {
    return anchor.shortLabel || (raw.includes('湾景公寓') ? '1802 江景公寓' : raw);
  }
  if (anchor?.isOwnedProperty || anchor?.isPropertyPortal) {
    return anchor.shortLabel || raw;
  }
  if (anchor?.isHome || raw.includes('湾景公寓')) {
    return anchor?.shortLabel || raw;
  }
  if (anchor?.isCraftedLandmark && anchor?.shortLabel && scale < 0.72) {
    return anchor.shortLabel;
  }
  if (raw === '柳州风情港' && scale < 0.5) return '风情港';
  if (raw === '五星街·五角星雕塑') {
    return scale < 0.65 ? '五星步行街' : '五星街·五角星雕塑';
  }
  if (raw.includes('柳宗元雕像')) {
    return scale < 0.65 ? '柳宗元雕像' : raw;
  }
  if (raw.includes('五星商业步行街（五一路北口）')) return '五星街·五一路北口';
  if (raw.includes('五星商业步行街（曙光中路南口）')) return '五星街·曙光南口';
  if (raw.includes('五星美食街（解放南路西口）')) return '美食街·解放南西口';
  if (raw.includes('五星美食街（中山东路牌坊）')) return '美食街·中山东牌坊';
  if (raw.includes('五星商厦（中山中路口）')) return '五星商厦';
  return raw;
}

/**
 * 绘制 Scheme A 轻潮白底漫画描边标签胶囊
 */
function drawSchemeAPill(ctx, x, y, w, h, dpr, {
  text,
  tagText = '',
  tagBg = '',
  tagFg = '#14181f',
  dotColor = '#2563eb',
  selected = false,
  hovered = false,
  fontPx,
  padX,
  tagW,
  dotR,
}) {
  const radius = Math.min(h * 0.5, 7 * dpr);
  const shadowOff = (selected || hovered ? 2.6 : 2.0) * dpr;

  // 硬质轻漫画偏移投影（比 shadowBlur 清晰且 60fps 零性能开销）
  ctx.fillStyle = selected ? 'rgba(20, 24, 31, 0.24)' : 'rgba(20, 24, 31, 0.14)';
  roundRectPath(ctx, x + shadowOff, y + shadowOff, w, h, radius);
  ctx.fill();

  // 主体胶囊底色（选中态点亮电光青柠，常态高净纯白）
  ctx.fillStyle = selected ? '#ccf73a' : hovered ? '#f7ffe0' : 'rgba(255, 255, 255, 0.95)';
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.fill();

  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = (selected || hovered ? 1.9 : 1.45) * dpr;
  ctx.stroke();

  const cy = y + h * 0.5;
  let cursorX = x + padX;

  if (tagText) {
    const th = h - 5.2 * dpr;
    const ty = cy - th * 0.5;
    ctx.fillStyle = selected && tagBg === '#ccf73a' ? '#14181f' : tagBg || '#00b894';
    roundRectPath(ctx, cursorX, ty, tagW, th, 4 * dpr);
    ctx.fill();
    ctx.font = `800 ${Math.round(fontPx * 0.8)}px ${UI_FONT}`;
    ctx.fillStyle = selected && tagBg === '#ccf73a' ? '#ccf73a' : tagFg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagText, cursorX + tagW * 0.5, cy + 0.4 * dpr);
    cursorX += tagW + 4.5 * dpr;
  } else if (dotColor) {
    ctx.beginPath();
    ctx.arc(cursorX + dotR, cy, dotR, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    ctx.strokeStyle = '#14181f';
    ctx.lineWidth = 1.0 * dpr;
    ctx.stroke();
    cursorX += dotR * 2 + 4.5 * dpr;
  }

  ctx.font = `800 ${fontPx}px ${UI_FONT}`;
  ctx.fillStyle = '#14181f';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cursorX, cy + 0.5 * dpr);
}

function drawPinCircle(ctx, sx, sy, r, fill, dpr, { glyph = '', glyphColor = '#ffffff', stroke = '#14181f', halo = true } = {}) {
  if (halo) {
    ctx.beginPath();
    ctx.arc(sx, sy, r + 2.2 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(sx, sy, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = Math.max(1.4 * dpr, r * 0.22);
  ctx.strokeStyle = stroke;
  ctx.stroke();

  if (glyph) {
    ctx.font = `800 ${Math.round(r * 1.16)}px ${UI_FONT}`;
    ctx.fillStyle = glyphColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, sx, sy + 0.5 * dpr);
  } else {
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
}

function drawHomePin(ctx, sx, sy, r, dpr) {
  ctx.beginPath();
  ctx.arc(sx, sy, r + 2.4 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(sx, sy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ff4d5a';
  ctx.fill();
  ctx.lineWidth = 1.8 * dpr;
  ctx.strokeStyle = '#14181f';
  ctx.stroke();

  // 简约白屋图标
  const s = r * 0.52;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(sx, sy - s * 0.95);
  ctx.lineTo(sx + s, sy - s * 0.05);
  ctx.lineTo(sx + s * 0.68, sy - s * 0.05);
  ctx.lineTo(sx + s * 0.68, sy + s * 0.85);
  ctx.lineTo(sx - s * 0.68, sy + s * 0.85);
  ctx.lineTo(sx - s * 0.68, sy - s * 0.05);
  ctx.lineTo(sx - s, sy - s * 0.05);
  ctx.closePath();
  ctx.fill();
}

function drawMonorailPin(ctx, sx, sy, r, dpr) {
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(Math.PI / 4);
  // 白光描底
  roundRectPath(ctx, -(r + 2 * dpr), -(r + 2 * dpr), (r + 2 * dpr) * 2, (r + 2 * dpr) * 2, 3.2 * dpr);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.fill();

  roundRectPath(ctx, -r, -r, r * 2, r * 2, 2.5 * dpr);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 1.8 * dpr;
  ctx.stroke();

  const inner = r * 0.56;
  roundRectPath(ctx, -inner, -inner, inner * 2, inner * 2, 1.4 * dpr);
  ctx.fillStyle = '#00b894';
  ctx.fill();
  ctx.restore();
}

function drawOnlinePlayerPin(ctx, sx, sy, r, color, _nick, dpr, pulsePhase) {
  // 极简在线光点（地图上不显示玩家名字与首字，避免多人拥挤杂乱）
  const dotR = Math.max(3.6 * dpr, r * 0.62);
  const pulseR = dotR + (2.4 + Math.sin(pulsePhase * 3.0) * 1.1) * dpr;
  ctx.beginPath();
  ctx.arc(sx, sy, pulseR, 0, Math.PI * 2);
  ctx.fillStyle = `${color}26`;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(sx, sy, dotR + 1.8 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 1.4 * dpr;
  ctx.stroke();
}

function drawHighlightRing(ctx, sx, sy, r, dpr, { selected = false, hovered = false, pulsePhase = 0 } = {}) {
  if (!selected && !hovered) return;
  ctx.save();
  if (selected) {
    const pulse = r + (7.5 + Math.sin(pulsePhase * 4.5) * 2.5) * dpr;
    ctx.beginPath();
    ctx.arc(sx, sy, pulse, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(204, 247, 58, 0.34)';
    ctx.fill();
    ctx.strokeStyle = '#00b894';
    ctx.lineWidth = 2.0 * dpr;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sx, sy, r + 4.2 * dpr, 0, Math.PI * 2);
    ctx.strokeStyle = '#14181f';
    ctx.lineWidth = 2.0 * dpr;
    ctx.stroke();
  } else if (hovered) {
    ctx.beginPath();
    ctx.arc(sx, sy, r + 6.0 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(204, 247, 58, 0.32)';
    ctx.fill();
    ctx.strokeStyle = '#14181f';
    ctx.lineWidth = 1.6 * dpr;
    ctx.stroke();
  }
  ctx.restore();
}

function drawPlayerArrow(ctx, sx, sy, yaw, dpr, pulsePhase) {
  const rot = Math.PI - (Number.isFinite(yaw) ? yaw : 0);
  const size = 12.5 * dpr;

  ctx.save();
  ctx.translate(sx, sy);

  // 1) 柔和视线扇形锥（面向前方）
  ctx.save();
  ctx.rotate(rot);
  const coneR = 38 * dpr;
  const grad = ctx.createRadialGradient(0, 0, 3 * dpr, 0, 0, coneR);
  grad.addColorStop(0, 'rgba(0, 184, 148, 0.28)');
  grad.addColorStop(0.65, 'rgba(204, 247, 58, 0.14)');
  grad.addColorStop(1, 'rgba(204, 247, 58, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, coneR, -Math.PI * 0.5 - 0.52, -Math.PI * 0.5 + 0.52);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 2) 呼吸脉冲环
  const pulse = (14.5 + Math.sin(pulsePhase * 3.6) * 3.2) * dpr;
  ctx.beginPath();
  ctx.arc(0, 0, pulse, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(204, 247, 58, 0.26)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 184, 148, 0.72)';
  ctx.lineWidth = 1.6 * dpr;
  ctx.stroke();

  // 3) 玩家方向箭头（纯白外描边 + 电光青柠填色 + 炭黑漫画描边）
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.moveTo(0, -size * 1.05);
  ctx.lineTo(size * 0.76, size * 0.76);
  ctx.lineTo(0, size * 0.36);
  ctx.lineTo(-size * 0.76, size * 0.76);
  ctx.closePath();

  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5.4 * dpr;
  ctx.stroke();

  ctx.fillStyle = '#ccf73a';
  ctx.fill();

  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 2.2 * dpr;
  ctx.stroke();

  ctx.restore();
}

/**
 * 绘制画布左上角 Scheme A 指南针 + 动态比例尺卡片（与右上关闭、右下缩放、左下提示完全零冲突）
 */
function planCartographyWidget(ctx, viewScale, dpr, width, player, controls) {
  const compact = width < 650;
  const pad = (compact ? 12 : 16) * dpr;
  const h = 42 * dpr;

  // 计算最佳比例尺档位 (50m / 100m / 200m / 500m / 1km / 2km)
  const targetCssPx = compact ? 59 : 92;
  const safeScale = Math.max(0.001, Number.isFinite(viewScale) ? viewScale : 0.35);
  let bestMeters = 200;
  let bestDiff = Infinity;
  for (let i = 0; i < SCALE_BAR_STEPS.length; i++) {
    const m = SCALE_BAR_STEPS[i];
    const cssPx = (m * safeScale) / dpr;
    const diff = Math.abs(cssPx - targetCssPx);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestMeters = m;
    }
  }
  const barPx = bestMeters * safeScale;
  const label = bestMeters >= 1000 ? `${bestMeters / 1000}km` : `${bestMeters}m`;
  const subLabel = viewScale / dpr < 0.19 ? '全城' : viewScale / dpr < 0.8 ? '片区' : '街巷';

  ctx.save();
  ctx.font = `800 ${Math.round(11 * dpr)}px ${UI_FONT}`;
  const labelW = ctx.measureText(label).width;
  ctx.font = `700 ${Math.round(9.5 * dpr)}px ${UI_FONT}`;
  const subW = ctx.measureText(subLabel).width;
  const textColW = Math.max(barPx, Math.ceil(labelW + subW + 16 * dpr));

  const compassW = 34 * dpr;
  const gap = 10 * dpr;
  const rightPad = 14 * dpr;
  const leftPad = 10 * dpr;
  const totalW = leftPad + compassW + gap + textColW + rightPad;
  ctx.restore();
  const x = pad;
  let y = pad;
  if (player && player[0] >= -14 * dpr && player[0] < pad + totalW + 21 * dpr &&
      player[1] >= -14 * dpr && player[1] < pad + h + 21 * dpr) {
    // 玩家靠近左上角时把比例尺移到箭头下方。竖屏还有一个收起列表按钮。
    y = player[1] + 24 * dpr;
    for (const b of controls) {
      if (b.x * dpr < x + totalW && b.y * dpr < y + h && (b.y + b.h) * dpr > y) y = (b.y + b.h + 7) * dpr;
    }
  }
  const box = { x: x / dpr - 4, y: y / dpr - 4, w: totalW / dpr + 10, h: h / dpr + 10 };
  return { x, y, box, h, totalW, leftPad, gap, compassW, textColW, barPx, label, subLabel };
}

function drawCartographyWidget(ctx, widget, dpr) {
  const { x, y, h, totalW, leftPad, gap, compassW, textColW, barPx, label, subLabel } = widget;
  const r = 12 * dpr;
  ctx.save();

  // 硬质轻漫投影
  ctx.fillStyle = 'rgba(20, 24, 31, 0.14)';
  roundRectPath(ctx, x + 2.5 * dpr, y + 2.5 * dpr, totalW, h, r);
  ctx.fill();

  // 主卡片
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  roundRectPath(ctx, x, y, totalW, h, r);
  ctx.fill();
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 1.6 * dpr;
  ctx.stroke();

  // 左侧迷你指南针
  const cx = x + leftPad + compassW * 0.5;
  const cy = y + h * 0.5;
  const cr = 13.5 * dpr;
  ctx.beginPath();
  ctx.arc(cx, cy, cr, 0, Math.PI * 2);
  ctx.fillStyle = '#f4f6f9';
  ctx.fill();
  ctx.strokeStyle = 'rgba(20, 24, 31, 0.25)';
  ctx.lineWidth = 1.1 * dpr;
  ctx.stroke();

  // 北针（珊瑚红）
  ctx.beginPath();
  ctx.moveTo(cx, cy - cr * 0.72);
  ctx.lineTo(cx + 3.2 * dpr, cy + 0.5 * dpr);
  ctx.lineTo(cx - 3.2 * dpr, cy + 0.5 * dpr);
  ctx.closePath();
  ctx.fillStyle = '#ff4d5a';
  ctx.fill();

  // 南针（炭黑）
  ctx.beginPath();
  ctx.moveTo(cx, cy + cr * 0.72);
  ctx.lineTo(cx + 2.8 * dpr, cy + 0.5 * dpr);
  ctx.lineTo(cx - 2.8 * dpr, cy + 0.5 * dpr);
  ctx.closePath();
  ctx.fillStyle = '#14181f';
  ctx.fill();

  // 中心铆点
  ctx.beginPath();
  ctx.arc(cx, cy + 0.5 * dpr, 1.8 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 0.9 * dpr;
  ctx.stroke();

  // 顶部微型 N 字角标（纯白小底圆避免与外圈相切）
  ctx.beginPath();
  ctx.arc(cx, cy - cr + 0.6 * dpr, 4.4 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.font = `900 ${Math.round(7.6 * dpr)}px ${UI_FONT}`;
  ctx.fillStyle = '#ff4d5a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', cx, cy - cr + 0.9 * dpr);

  // 竖分隔线
  const divX = x + leftPad + compassW + gap * 0.45;
  ctx.beginPath();
  ctx.moveTo(divX, y + 9 * dpr);
  ctx.lineTo(divX, y + h - 9 * dpr);
  ctx.strokeStyle = 'rgba(20, 24, 31, 0.14)';
  ctx.lineWidth = 1.1 * dpr;
  ctx.stroke();

  // 右侧比例尺与文字
  const sx0 = x + leftPad + compassW + gap;
  const barY = y + h - 13 * dpr;
  const barH = 5 * dpr;

  ctx.font = `800 ${Math.round(11 * dpr)}px ${UI_FONT}`;
  ctx.fillStyle = '#14181f';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(label, sx0, barY - 4.5 * dpr);

  ctx.font = `700 ${Math.round(9.5 * dpr)}px ${UI_FONT}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'right';
  ctx.fillText(subLabel, sx0 + textColW, barY - 4.5 * dpr);

  // 交替黑白青柠比例尺槽
  const segW = barPx * 0.5;
  ctx.fillStyle = '#14181f';
  ctx.fillRect(sx0, barY, segW, barH);
  ctx.fillStyle = '#ccf73a';
  ctx.fillRect(sx0 + segW, barY, segW, barH);
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 1.2 * dpr;
  ctx.strokeRect(sx0, barY, barPx, barH);

  ctx.restore();
}

/**
 * 绘制全屏 M 大地图并返回所有可点击命中目标
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} opts
 * @returns {{ hitTargets: Array<object> }}
 */
export function drawCityFullMap(ctx, opts = {}) {
  const hitTargets = [];
  if (!ctx) return { hitTargets, skipped: false, lastRedrawMs: 0 };

  const W = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : ctx.canvas?.width || 1000;
  const H = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : ctx.canvas?.height || 700;
  const dpr = Number.isFinite(opts.dpr) && opts.dpr > 0 ? opts.dpr : 1;
  const view = opts.view || { cx: 0, cz: 0, scale: 0.35 };
  const scale = Math.max(0.001, Number.isFinite(view.scale) ? view.scale : 0.35);
  const baseMap = opts.baseMap || null;
  const baseSrcCheck = baseMap?.bitmap || baseMap?.image || baseMap?.canvas || null;
  const nowMs = nowPerfMs();
  const playerPosCheck = opts.playerPos || null;
  const pxCheck = Number.isFinite(playerPosCheck?.x) ? playerPosCheck.x : 0;
  const pzCheck = Number.isFinite(playerPosCheck?.z) ? playerPosCheck.z : 0;
  const yawCheck = Number.isFinite(opts.playerYaw) ? opts.playerYaw : 0;
  const isMobile = typeof opts.isMobile === 'boolean' ? opts.isMobile : isMobileOrTouchMapClient();
  const hasPulseAnim = Boolean(
    (opts.activeRoute && Array.isArray(opts.activeRoute.points) && opts.activeRoute.points.length >= 2) ||
    opts.waypoint ||
    (Array.isArray(opts.onlinePlayers) && opts.onlinePlayers.length > 0) ||
    (Array.isArray(opts.monorailTrains) && opts.monorailTrains.length > 0)
  );
  const markerSig = computeMapDirtySignature(opts, W, H, dpr, scale, view.cx || 0, view.cz || 0);
  const prevCache = _fullMapDrawCache.get(ctx);
  if (
    shouldSkipMinimapRedraw(
      prevCache,
      {
        px: pxCheck,
        pz: pzCheck,
        yaw: yawCheck,
        markerSig,
        baseRef: baseSrcCheck,
        hasPulseAnim,
        force: Boolean(opts.force),
      },
      { isMobile, nowMs }
    )
  ) {
    _mapRenderStats.skippedRedraws += 1;
    _mapRenderStats.lastSkipped = true;
    return {
      hitTargets: prevCache.hitTargets || hitTargets,
      skipped: true,
      lastRedrawMs: 0,
    };
  }
  const _tDrawStart = nowMs;
  const category = opts.category || 'all';
  const hoveredKey = opts.hoveredKey || null;
  const selectedKey = opts.selectedKey || null;
  const pulsePhase = Number.isFinite(opts.pulsePhase) ? opts.pulsePhase : 0;

  const toScreen = (x, z) => [W * 0.5 + (x - view.cx) * scale, H * 0.5 + (z - view.cz) * scale];
  const inView = (sx, sy, margin = 64 * dpr) =>
    sx >= -margin && sy >= -margin && sx <= W + margin && sy <= H + margin;

  // 1) 清透雾蓝背景 + 缩放平移绘制高分辨率手绘底图
  ctx.fillStyle = SCHEME_A_MINI_PALETTE.oceanVoid;
  ctx.fillRect(0, 0, W, H);

  const baseSrc = baseMap?.bitmap || baseMap?.image || baseMap?.canvas || null;
  const bw = baseMap?.width || baseSrc?.width || 0;
  const bh = baseMap?.height || baseSrc?.height || 0;
  if (baseMap && baseSrc && bw > 0 && bh > 0) {
    const k = scale / baseMap.S;
    const cxBase = baseMap.X(view.cx);
    const czBase = baseMap.Z(view.cz);
    const invK = 1 / Math.max(1e-4, k);

    // 仅裁切视口可见子矩形绘制，避免整张 5032x4081 超大底图每帧全量采样
    const sx0 = Math.max(0, Math.floor(cxBase - W * 0.5 * invK - 2));
    const sy0 = Math.max(0, Math.floor(czBase - H * 0.5 * invK - 2));
    const sx1 = Math.min(bw, Math.ceil(cxBase + W * 0.5 * invK + 2));
    const sy1 = Math.min(bh, Math.ceil(czBase + H * 0.5 * invK + 2));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (sx1 > sx0 && sy1 > sy0) {
      const dx0 = W * 0.5 + (sx0 - cxBase) * k;
      const dy0 = H * 0.5 + (sy0 - czBase) * k;
      const dw = (sx1 - sx0) * k;
      const dh = (sy1 - sy0) * k;
      ctx.drawImage(baseSrc, sx0, sy0, sx1 - sx0, sy1 - sy0, dx0, dy0, dw, dh);
    }

    // 底座边缘柔和边框，缩小俯瞰全城时呈现精装地图纸感
    ctx.strokeStyle = 'rgba(86, 130, 162, 0.28)';
    ctx.lineWidth = Math.max(1.5 * dpr, 2.2);
    ctx.strokeRect(W * 0.5 - cxBase * k, H * 0.5 - czBase * k, bw * k, bh * k);
    ctx.restore();
  }

  // 2) 龙城云轨 1 号环线轨道与实时运行列车
  const monorailActive = category === 'all' || category === 'monorail';
  const monorailPoly = opts.monorailPoly;
  if (Array.isArray(monorailPoly) && monorailPoly.length >= 3) {
    ctx.save();
    ctx.globalAlpha = monorailActive ? 1 : 0.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < monorailPoly.length; i++) {
      const [rx, ry] = toScreen(monorailPoly[i].x, monorailPoly[i].z);
      if (i === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.closePath();

    // 纯白外廓让亮青轨道在蓝江与浅街道上都极清晰
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 6.2 * dpr;
    ctx.stroke();

    ctx.strokeStyle = '#0f6b5c';
    ctx.lineWidth = 4.2 * dpr;
    ctx.stroke();

    ctx.strokeStyle = '#24e8d8';
    ctx.lineWidth = 2.2 * dpr;
    ctx.stroke();
    ctx.restore();
  }

  const monorailTrains = opts.monorailTrains;
  if (Array.isArray(monorailTrains) && monorailTrains.length) {
    ctx.save();
    ctx.globalAlpha = monorailActive ? 1 : 0.25;
    for (let i = 0; i < monorailTrains.length; i++) {
      const tr = monorailTrains[i];
      if (!tr || !Number.isFinite(tr.x) || !Number.isFinite(tr.z)) continue;
      const [tx, ty] = toScreen(tr.x, tr.z);
      if (!inView(tx, ty, 30 * dpr)) continue;
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(Math.atan2(tr.tx || 0, -(tr.tz || 1)));
      const tw = 7.4 * dpr;
      const th = 16 * dpr;
      // 白边护盾
      roundRectPath(ctx, -tw * 0.5 - 1.5 * dpr, -th * 0.5 - 1.5 * dpr, tw + 3 * dpr, th + 3 * dpr, 4 * dpr);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      // 车体胶囊
      roundRectPath(ctx, -tw * 0.5, -th * 0.5, tw, th, 3.2 * dpr);
      ctx.fillStyle = tr.isPlayerTrain ? '#ccf73a' : '#00c4a7';
      ctx.fill();
      ctx.strokeStyle = '#14181f';
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
      // 车头高光灯点
      ctx.beginPath();
      ctx.arc(0, -th * 0.28, 1.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // 3) 实时 GPS 导航路线 / 直线目标虚线
  const playerPos = opts.playerPos || null;
  const activeRoute = opts.activeRoute || null;
  const waypoint = opts.waypoint || null;
  const hasRoutePts = hasAtlasRoute(activeRoute, waypoint);
  let navDestScreen = null;
  let walkBox = null;

  if (hasRoutePts) {
    const pts = activeRoute.points;
    const rawHex = activeRoute.colorHex;
    // 在亮白底图上确保导航线有高对比翡翠翠绿质感
    const useEmerald = rawHex == null || rawHex === 0xddecaf || rawHex === 0x5ff7d0;
    const coreColor = useEmerald ? '#00c48c' : routeHexToRgba(rawHex, 1);
    const haloColor = useEmerald ? 'rgba(0, 196, 140, 0.22)' : routeHexToRgba(rawHex, 0.22);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [rx, ry] = toScreen(pts[i].x, pts[i].z);
      if (i === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    // 柔光外晕
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = 12 * dpr;
    ctx.stroke();
    // 深翠描边
    ctx.strokeStyle = '#0b4f3e';
    ctx.lineWidth = 7.0 * dpr;
    ctx.stroke();
    // 翡翠核心路径
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 4.2 * dpr;
    ctx.stroke();
    // 动态流光虚线
    ctx.strokeStyle = 'rgba(235, 255, 190, 0.94)';
    ctx.lineWidth = 2.0 * dpr;
    ctx.setLineDash([7 * dpr, 13 * dpr]);
    ctx.lineDashOffset = -pulsePhase * 28 * dpr;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    walkBox = drawEntranceLink(ctx, toScreen, waypoint, activeRoute, dpr);
    const destPt = activeRoute.target || pts[pts.length - 1];
    if (destPt && Number.isFinite(destPt.x) && Number.isFinite(destPt.z)) {
      const [dx, dy] = toScreen(destPt.x, destPt.z);
      navDestScreen = { x: destPt.x, z: destPt.z, sx: dx, sy: dy, name: waypoint?.name || activeRoute.label || '导航终点' };
      const pulse = (12.5 + Math.sin(pulsePhase * 4.4) * 3.5) * dpr;
      ctx.save();
      ctx.beginPath();
      ctx.arc(dx, dy, pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 196, 140, 0.22)';
      ctx.fill();
      ctx.strokeStyle = '#00b894';
      ctx.lineWidth = 2.0 * dpr;
      ctx.stroke();
      drawPinCircle(ctx, dx, dy, 6.8 * dpr, '#00c48c', dpr);
      ctx.restore();
    }
  } else if (waypoint && Number.isFinite(waypoint.x) && Number.isFinite(waypoint.z)) {
    const [wx, wy] = toScreen(waypoint.x, waypoint.z);
    navDestScreen = { x: waypoint.x, z: waypoint.z, sx: wx, sy: wy, name: waypoint.name || '目标点' };
    if (!activeRoute?.markerOnly && playerPos && Number.isFinite(playerPos.x) && Number.isFinite(playerPos.z)) {
      const [px, py] = toScreen(playerPos.x, playerPos.z);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 4.6 * dpr;
      ctx.setLineDash([8 * dpr, 7 * dpr]);
      ctx.lineDashOffset = -pulsePhase * 22 * dpr;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(wx, wy);
      ctx.stroke();

      ctx.strokeStyle = '#ff4d5a';
      ctx.lineWidth = 2.5 * dpr;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    const pulse = (12.5 + Math.sin(pulsePhase * 4.2) * 3.2) * dpr;
    ctx.save();
    ctx.beginPath();
    ctx.arc(wx, wy, pulse, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 77, 90, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#ff4d5a';
    ctx.lineWidth = 1.8 * dpr;
    ctx.stroke();
    drawPinCircle(ctx, wx, wy, 7.0 * dpr, '#ff4d5a', dpr);
    ctx.restore();
  }

  // 4) 收集全部交互标注、绘制图钉、同时生成碰撞避让标签候选队列
  const labelCandidates = [];
  const pinBoxes = [];
  const hitTargetByKey = new Map();

  const registerPinBox = (sx, sy, r) => {
    const pad = 2.5 * dpr;
    pinBoxes.push({ x: sx - r - pad, y: sy - r - pad, w: (r + pad) * 2, h: (r + pad) * 2 });
  };

  // 列表、画布与点击共用同一批地点。聚合数字只放大局部，永远不能触发传送。
  const cssScale = scale / dpr;
  const controls = opts.controlBoxes || [];
  const widget = planCartographyWidget(ctx, scale, dpr, W / dpr,
    playerPos ? toScreen(playerPos.x, playerPos.z) : null, controls);
  const reserved = [...controls, widget.box];
  const groups = layoutAtlasPins(opts.places || [], { ...view, scale: cssScale }, W / dpr, H / dpr, {
    selectedKey, playerPos, searching: opts.searching, reserved,
  });
  ctx.save();
  ctx.lineWidth = 1.3 * dpr;
  ctx.strokeStyle = 'rgba(24, 55, 75, 0.66)';
  ctx.beginPath();
  for (const { sx, sy, px, py } of groups) {
    if (sx === px && sy === py) continue;
    ctx.moveTo(px * dpr, py * dpr);
    ctx.lineTo(sx * dpr, sy * dpr);
  }
  ctx.stroke();
  ctx.restore();

  for (const pin of groups) {
    const a = pin.item;
    const count = pin.members.length;
    const cluster = count > 1;
    const sx = pin.sx * dpr, sy = pin.sy * dpr;
    const key = cluster ? 'cluster:' + a.key : a.key;
    const hovered = key === hoveredKey;
    const selected = pin.selected;
    const home = a.isPrimaryHome || a.isHome;
    const station = a.isMonorailStation;
    const school = a.isSchool;
    const isBridge = a.type === 'bridge';
    const isPlay = a.category === 'play' || a.isO2OMerchant;
    const scenic = a.type === 'scenic' || SCENIC_HILL_RE.test(a.name);
    const annStyle = a.isMapAnnotation ? (ANNOTATION_PIN_STYLE[a.annotationCategory] || ANNOTATION_PIN_STYLE.other) : null;
    const color = annStyle ? annStyle.color
      : home ? '#ff4d5a' : isPlay || station || a.isOwnedProperty ? '#00b894'
      : isBridge ? '#246790' : school ? (a.isFlagshipSchool ? '#ccf73a' : '#f59e0b')
      : scenic ? '#16a34a' : a.isPropertyPortal ? '#d97706' : '#2563eb';
    const zoomedOut = cssScale < 0.19 && !opts.searching;
    const pinR = (cluster ? 11.5 : home ? 8.2 : zoomedOut ? 5.3 : 7) * dpr;
    const strong = selected || hovered;
    ctx.save();
    drawHighlightRing(ctx, sx, sy, pinR, dpr, { selected, hovered, pulsePhase });
    if (cluster) {
      drawPinCircle(ctx, sx, sy, pinR, '#14181f', dpr, { glyph: String(count), glyphColor: '#ccf73a' });
    } else if (home) {
      drawHomePin(ctx, sx, sy, pinR, dpr);
    } else if (station) {
      drawMonorailPin(ctx, sx, sy, pinR, dpr);
    } else {
      const glyph = a.isFlagshipSchool ? '学' : a.isPropertyPortal ? '◆' : isBridge ? '桥' : '';
      drawPinCircle(ctx, sx, sy, pinR, color, dpr, {
        glyph: zoomedOut && !strong ? '' : glyph, glyphColor: a.isFlagshipSchool ? '#14181f' : '#fff',
      });
    }
    ctx.restore();
    const name = school ? a.shortName || a.name : atlasCaption(a).label || resolveAnchorDisplayName(a, cssScale);
    const label = cluster && isPlay && !a.isSpeedTrap ? a.name.split(/[·（(]/)[0].trim() : name;
    const priority = selected ? 1000 : hovered ? 990 : pin.priority + (cluster ? 40 : 0);
    const target = {
      key, type: cluster ? 'cluster' : a.type, name: cluster ? label + '附近' : a.name,
      badge: cluster ? count + ' 处 · 放大' : a.badgeText, x: a.x, z: a.z, sx, sy,
      r: Math.max(14 * dpr, pinR + 5 * dpr), priority, labelBox: null,
      members: cluster ? pin.members : null, data: a,
    };
    hitTargets.push(target);
    hitTargetByKey.set(key, target);
    registerPinBox(sx, sy, pinR);
    // 全城视野突出片区和主要地标，放大后再补足沿街地点。
    if (zoomedOut && category === 'all' && !strong && !cluster && pin.priority < 730) continue;
    const tag = cluster ? '' : annStyle ? annStyle.tag
      : station ? '轨' : school ? (a.isFlagshipSchool ? '1:1' : a.isUniv ? '高校' : '学')
      : home || a.isPropertyPortal || isPlay ? a.badgeText : '';
    labelCandidates.push({
      key, kind: 'pill', sx, sy, pinR, text: truncateLabel(label, zoomedOut ? 8 : 14),
      tagText: tag, tagBg: color, tagFg: a.isFlagshipSchool ? '#14181f' : '#ffffff',
      dotColor: tag || cluster ? '' : color, selected, hovered, priority,
      preferredSlots: station ? ['bottom', 'top', 'right', 'left'] : ['top', 'bottom', 'right', 'left'],
      fontPx: Math.round((cluster ? 11.7 : 11) * dpr),
    });
  }

  // --- 4D. 室外在线玩家极简光点（地图画布绝不绘制玩家昵称标签，避免满屏人名遮挡） ---
  const onlinePlayers = Array.isArray(opts.onlinePlayers) ? opts.onlinePlayers : [];
  const playersActive = category === 'all';

  for (let i = 0; i < onlinePlayers.length; i++) {
    const p = onlinePlayers[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    const [sx, sy] = toScreen(p.x, p.z);
    if (!inView(sx, sy)) continue;

    const pid = p.id ?? `p-${i}`;
    const key = `player:${pid}`;
    const isSelected = key === selectedKey;
    const isHovered = key === hoveredKey;
    const nick = String(p.nick || (p.residentNo ? `市民#${p.residentNo}` : '在线市民')).trim();
    const color = ONLINE_PLAYER_COLORS[hashString(pid) % ONLINE_PLAYER_COLORS.length];
    const pinR = 8.0 * dpr;
    const vehText = formatVehShort(p.veh);

    ctx.save();
    ctx.globalAlpha = playersActive || isSelected || isHovered ? 0.92 : 0.24;
    drawHighlightRing(ctx, sx, sy, pinR * 0.72, dpr, { selected: isSelected, hovered: isHovered, pulsePhase });
    drawOnlinePlayerPin(ctx, sx, sy, pinR, color, nick, dpr, pulsePhase + i * 0.7);
    ctx.restore();

    const sub = vehText
      ? `驾乘 ${vehText} · 室外在线`
      : p.residentNo
        ? `柳州居民 #${p.residentNo} · 室外漫游`
        : '在线玩家 · 室外漫游';

    const target = {
      key,
      type: 'player',
      id: pid,
      name: nick,
      sub,
      badge: '在线玩家',
      x: p.x,
      z: p.z,
      sx,
      sy,
      r: Math.max(12 * dpr, pinR * 0.85 + 5 * dpr),
      dimmed: !playersActive,
      priority: 520,
      labelBox: null,
      data: p,
    };
    hitTargets.push(target);
    hitTargetByKey.set(key, target);
  }

  // --- 4E. 已停放的个人载具动态徽章（真实载具短名接入统一零重叠标签引擎，绝不硬编码 86） ---
  const playerMode = opts.playerMode || 'walk';
  const bikeState = opts.bikeState;
  if (bikeState?.deployed && playerMode !== 'ride' && Number.isFinite(bikeState.x) && Number.isFinite(bikeState.z)) {
    const [bx, by] = toScreen(bikeState.x, bikeState.z);
    if (inView(bx, by)) {
      const key = 'vehicle:bike';
      const isSelected = key === selectedKey;
      const isHovered = key === hoveredKey;
      const bikeLbl = formatVehShort(opts.activeBikeLabel) || '电车';
      const pinR = 7.4 * dpr;

      ctx.save();
      ctx.globalAlpha = category === 'all' || isSelected || isHovered ? 1 : 0.35;
      drawHighlightRing(ctx, bx, by, pinR, dpr, { selected: isSelected, hovered: isHovered, pulsePhase });
      drawPinCircle(ctx, bx, by, pinR, '#ccf73a', dpr, { glyph: '电', glyphColor: '#14181f' });
      ctx.restore();

      const target = {
        key,
        type: 'vehicle',
        id: 'bike',
        name: opts.activeBikeLabel || '我的电动车',
        sub: '当前已停放 · 个人两轮载具',
        badge: '我的载具',
        x: bikeState.x,
        z: bikeState.z,
        sx: bx,
        sy: by,
        r: Math.max(14 * dpr, pinR + 6 * dpr),
        dimmed: false,
        priority: 730,
        labelBox: null,
        data: bikeState,
      };
      hitTargets.push(target);
      hitTargetByKey.set(key, target);

      if (category === 'all' || isSelected || isHovered) {
        registerPinBox(bx, by, pinR);
        labelCandidates.push({
          key,
          kind: 'pill',
          sx: bx,
          sy: by,
          pinR,
          text: bikeLbl,
          tagText: '电车',
          tagBg: '#ccf73a',
          tagFg: '#14181f',
          dotColor: '',
          selected: isSelected,
          hovered: isHovered,
          priority: isSelected ? 1000 : isHovered ? 990 : 730,
          preferredSlots: ['left', 'bottom', 'right', 'top'],
          fontPx: Math.round(10.5 * dpr),
        });
      }
    }
  }

  const carState = opts.carState;
  if (carState?.deployed && playerMode !== 'drive' && Number.isFinite(carState.x) && Number.isFinite(carState.z)) {
    const [cx, cy] = toScreen(carState.x, carState.z);
    if (inView(cx, cy)) {
      const key = 'vehicle:car';
      const isSelected = key === selectedKey;
      const isHovered = key === hoveredKey;
      const carLbl = formatVehShort(opts.activeCarLabel) || '汽车';
      const pinR = 7.8 * dpr;

      ctx.save();
      ctx.globalAlpha = category === 'all' || isSelected || isHovered ? 1 : 0.35;
      drawHighlightRing(ctx, cx, cy, pinR, dpr, { selected: isSelected, hovered: isHovered, pulsePhase });
      drawPinCircle(ctx, cx, cy, pinR, '#ffffff', dpr, { glyph: '车', glyphColor: '#14181f' });
      ctx.restore();

      const target = {
        key,
        type: 'vehicle',
        id: 'car',
        name: opts.activeCarLabel || '我的汽车',
        sub: '当前已停放 · 个人四轮载具',
        badge: '我的载具',
        x: carState.x,
        z: carState.z,
        sx: cx,
        sy: cy,
        r: Math.max(15 * dpr, pinR + 6 * dpr),
        dimmed: false,
        priority: 735,
        labelBox: null,
        data: carState,
      };
      hitTargets.push(target);
      hitTargetByKey.set(key, target);

      if (category === 'all' || isSelected || isHovered) {
        registerPinBox(cx, cy, pinR);
        labelCandidates.push({
          key,
          kind: 'pill',
          sx: cx,
          sy: cy,
          pinR,
          text: carLbl,
          tagText: '座驾',
          tagBg: '#14181f',
          tagFg: '#ccf73a',
          dotColor: '',
          selected: isSelected,
          hovered: isHovered,
          priority: isSelected ? 1000 : isHovered ? 990 : 735,
          preferredSlots: ['right', 'bottom', 'left', 'top'],
          fontPx: Math.round(10.5 * dpr),
        });
      }
    }
  }

  // 柳江水系文字始终作为底图信息，桥梁已使用可搜索的实测桥轴。
  const B = baseMap?.bounds || PLINTH_BOUNDS;
  for (let i = 0; i < RIVER_GEO_LABELS.length; i++) {
    const rl = RIVER_GEO_LABELS[i];
    if (!isInsideBounds(rl.x, rl.z, B, 0)) continue;
    const [sx, sy] = toScreen(rl.x, rl.z);
    if (!inView(sx, sy, 40 * dpr)) continue;
    labelCandidates.push({
      key: `geo-river:${rl.id}`,
      kind: 'geo-river',
      sx,
      sy,
      pinR: 0,
      text: rl.text,
      angle: rl.angle,
      priority: 180,
      fontPx: Math.round(12.0 * dpr),
    });
  }

  // 导航终点提示标签（若该终点未与已激活 POI 坐标重合，避免同点双标签叠压）
  if (navDestScreen && inView(navDestScreen.sx, navDestScreen.sy)) {
    let overlapsExistingPoi = false;
    for (let i = 0; i < labelCandidates.length; i++) {
      const c = labelCandidates[i];
      if (c.kind !== 'pill') continue;
      if (Math.hypot(c.sx - navDestScreen.sx, c.sy - navDestScreen.sy) <= 20 * dpr) {
        overlapsExistingPoi = true;
        break;
      }
    }
    if (!overlapsExistingPoi) {
      labelCandidates.push({
        key: 'nav:dest',
        kind: 'pill',
        sx: navDestScreen.sx,
        sy: navDestScreen.sy,
        pinR: 8 * dpr,
        text: truncateLabel(navDestScreen.name || '导航目标', 12),
        tagText: '目标',
        tagBg: '#ff4d5a',
        tagFg: '#ffffff',
        dotColor: '',
        selected: false,
        hovered: false,
        priority: 910,
        preferredSlots: ['top', 'bottom', 'right', 'left'],
        fontPx: Math.round(11 * dpr),
      });
    }
  }

  // 控件、图钉与标签共用同一组避让区域，CSS 坐标只在绘制时换算一次。
  drawCartographyWidget(ctx, widget, dpr);
  const placedBoxes = reserved.map(({ x, y, w, h }) => ({ x: x * dpr, y: y * dpr, w: w * dpr, h: h * dpr }));

  if (walkBox) placedBoxes.push(walkBox);

  // 将玩家当前位置箭头纳入 pinBoxes，避免标签盖住玩家自己
  if (playerPos && Number.isFinite(playerPos.x) && Number.isFinite(playerPos.z)) {
    const [px, py] = toScreen(playerPos.x, playerPos.z);
    if (inView(px, py)) registerPinBox(px, py, 14 * dpr);
  }

  // 按优先级从高到低排序（选中/悬停 > 导航终点 > 在线玩家 > 家/核心地标 > 云轨/1:1名校 > 桥梁 > 水系）
  labelCandidates.sort((a, b) => b.priority - a.priority);

  const edgeMargin = 10 * dpr;
  const labelPad = 4.5 * dpr;
  const deferredDraw = [];

  for (let i = 0; i < labelCandidates.length; i++) {
    const c = labelCandidates[i];
    if (c.kind === 'geo-river') {
      ctx.font = `italic 800 ${c.fontPx}px ${UI_FONT}`;
      const tw = ctx.measureText(c.text).width;
      const span = Math.max(tw, c.fontPx * 1.4) + 12 * dpr;
      const bx = c.sx - span * 0.5;
      const by = c.sy - span * 0.35;
      const bw = span;
      const bh = span * 0.7;
      const testBox = { x: bx, y: by, w: bw, h: bh };
      if (bx < edgeMargin || by < edgeMargin || bx + bw > W - edgeMargin || by + bh > H - edgeMargin) continue;
      let hit = false;
      for (let j = 0; j < placedBoxes.length; j++) {
        if (boxesIntersect(testBox, placedBoxes[j])) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        for (let j = 0; j < pinBoxes.length; j++) {
          if (boxesIntersect(testBox, pinBoxes[j])) {
            hit = true;
            break;
          }
        }
      }
      if (hit) continue;
      placedBoxes.push(testBox);
      deferredDraw.push({ kind: 'geo-river', c });
      continue;
    }

    // Pill 胶囊尺寸精确测量
    const fontPx = c.fontPx;
    ctx.font = `800 ${fontPx}px ${UI_FONT}`;
    const textW = ctx.measureText(c.text).width;
    const padX = 7.0 * dpr;
    const dotR = 3.2 * dpr;
    let tagW = 0;
    let prefixW = 0;
    if (c.tagText) {
      ctx.font = `800 ${Math.round(fontPx * 0.8)}px ${UI_FONT}`;
      tagW = ctx.measureText(c.tagText).width + 7.5 * dpr;
      prefixW = tagW + 4.5 * dpr;
    } else if (c.dotColor) {
      prefixW = dotR * 2 + 4.5 * dpr;
    }
    const bw = Math.ceil(padX * 2 + prefixW + textW);
    const bh = Math.ceil(fontPx + 10.5 * dpr);
    const gap = c.pinR + 6.5 * dpr;

    const directions = c.preferredSlots || ['top', 'bottom', 'right', 'left'];
    const slots = c.priority >= 850 ? [...directions, 'sw', 'se', 'nw', 'ne'] : directions;
    let chosen = null;

    for (let si = 0; si < slots.length; si++) {
      const slot = slots[si];
      let bx = c.sx - bw * 0.5;
      let by = c.sy - gap - bh;
      if (slot === 'bottom') {
        bx = c.sx - bw * 0.5;
        by = c.sy + gap;
      } else if (slot === 'right') {
        bx = c.sx + gap;
        by = c.sy - bh * 0.5;
      } else if (slot === 'left') {
        bx = c.sx - gap - bw;
        by = c.sy - bh * 0.5;
      } else if (slot.length === 2) {
        bx = slot[1] === 'e' ? c.sx + gap * 0.68 : c.sx - gap * 0.68 - bw;
        by = slot[0] === 's' ? c.sy + gap * 0.68 : c.sy - gap * 0.68 - bh;
      }

      if (bx < edgeMargin || by < edgeMargin || bx + bw > W - edgeMargin || by + bh > H - edgeMargin) {
        continue;
      }

      const testBox = {
        x: bx - labelPad,
        y: by - labelPad,
        w: bw + labelPad * 2,
        h: bh + labelPad * 2,
      };

      let collides = false;
      for (let j = 0; j < placedBoxes.length; j++) {
        if (boxesIntersect(testBox, placedBoxes[j])) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        const rawBox = { x: bx, y: by, w: bw, h: bh };
        for (let j = 0; j < pinBoxes.length; j++) {
          const pb = pinBoxes[j];
          // 跳过本点自身的图钉占位
          if (
            Math.abs(pb.x + pb.w * 0.5 - c.sx) < 1.5 * dpr &&
            Math.abs(pb.y + pb.h * 0.5 - c.sy) < 1.5 * dpr
          ) {
            continue;
          }
          if (boxesIntersect(rawBox, pb)) {
            collides = true;
            break;
          }
        }
      }
      if (!collides) {
        chosen = { bx, by, testBox };
        break;
      }
    }

    // 悬停或选中项即使贴边也强制在视口内优雅显示
    if (!chosen && (c.selected || c.hovered)) {
      const bx = Math.max(edgeMargin, Math.min(W - edgeMargin - bw, c.sx - bw * 0.5));
      const by = Math.max(edgeMargin, Math.min(H - edgeMargin - bh, c.sy - gap - bh));
      chosen = {
        bx,
        by,
        testBox: { x: bx - labelPad, y: by - labelPad, w: bw + labelPad * 2, h: bh + labelPad * 2 },
      };
    }

    if (!chosen) continue;
    placedBoxes.push(chosen.testBox);

    const ht = hitTargetByKey.get(c.key);
    if (ht) {
      ht.labelBox = { x: chosen.bx, y: chosen.by, w: bw, h: bh };
    }

    deferredDraw.push({
      kind: 'pill',
      c,
      bx: chosen.bx,
      by: chosen.by,
      bw,
      bh,
      padX,
      tagW,
      dotR,
    });
  }

  // 只在放大后补路名。沿道路中线标注，竖向街道的汉字保持正立。
  if (opts.roadSpans?.length && cssScale >= 0.36) {
    const labels = placeStreetNames(opts.roadSpans, view, W, H, dpr, [...placedBoxes, ...pinBoxes]);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 3.5 * dpr;
    for (const { name, sx, sy, angle, size, rank } of labels) {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.font = `700 ${size}px ${UI_FONT}`;
      ctx.fillStyle = rank === 2 ? '#765223' : '#566979';
      if (Math.abs(angle) > 1.06) {
        const dx = Math.cos(angle) * Math.sign(angle);
        const dy = Math.abs(Math.sin(angle));
        for (let i = 0; i < name.length; i++) {
          const t = (i - (name.length - 1) / 2) * size * 1.13;
          ctx.strokeText(name[i], t * dx, t * dy);
          ctx.fillText(name[i], t * dx, t * dy);
        }
      } else {
        ctx.rotate(angle);
        ctx.strokeText(name, 0, 0);
        ctx.fillText(name, 0, 0);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // 先绘地理底层标签（江名/桥名），再绘 POI 胶囊（普通胶囊 -> 悬停/选中胶囊置顶）
  for (let i = 0; i < deferredDraw.length; i++) {
    const item = deferredDraw[i];
    if (item.kind === 'geo-river') {
      const { c } = item;
      ctx.save();
      ctx.translate(c.sx, c.sy);
      ctx.rotate(c.angle || 0);
      ctx.font = `italic 800 ${c.fontPx}px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(242, 250, 255, 0.72)';
      ctx.lineWidth = 3.2 * dpr;
      ctx.strokeText(c.text, 0, 0);
      ctx.fillStyle = '#25769c';
      ctx.fillText(c.text, 0, 0);
      ctx.restore();
    }
  }

  // 普通 POI 标签胶囊
  for (let i = deferredDraw.length - 1; i >= 0; i--) {
    const item = deferredDraw[i];
    if (item.kind !== 'pill' || item.c.selected || item.c.hovered) continue;
    drawSchemeAPill(ctx, item.bx, item.by, item.bw, item.bh, dpr, {
      text: item.c.text,
      tagText: item.c.tagText,
      tagBg: item.c.tagBg,
      tagFg: item.c.tagFg,
      dotColor: item.c.dotColor,
      selected: false,
      hovered: false,
      fontPx: item.c.fontPx,
      padX: item.padX,
      tagW: item.tagW,
      dotR: item.dotR,
    });
  }

  // 玩家箭头置于常规标签之上，确保永远清晰可见
  if (playerPos && Number.isFinite(playerPos.x) && Number.isFinite(playerPos.z)) {
    const [px, py] = toScreen(playerPos.x, playerPos.z);
    if (inView(px, py, 60 * dpr)) {
      drawPlayerArrow(ctx, px, py, opts.playerYaw, dpr, pulsePhase);
    }
  }

  // 悬停与选中标签胶囊最顶层绘制
  for (let i = 0; i < deferredDraw.length; i++) {
    const item = deferredDraw[i];
    if (item.kind !== 'pill' || (!item.c.selected && !item.c.hovered)) continue;
    drawSchemeAPill(ctx, item.bx, item.by, item.bw, item.bh, dpr, {
      text: item.c.text,
      tagText: item.c.tagText,
      tagBg: item.c.tagBg,
      tagFg: item.c.tagFg,
      dotColor: item.c.dotColor,
      selected: item.c.selected,
      hovered: item.c.hovered,
      fontPx: item.c.fontPx,
      padX: item.padX,
      tagW: item.tagW,
      dotR: item.dotR,
    });
  }

  const _redrawMs = Math.max(0, nowPerfMs() - _tDrawStart);
  _mapRenderStats.lastRedrawMs = _redrawMs;
  _mapRenderStats.lastFullMapRedrawMs = _redrawMs;
  _mapRenderStats.totalRedraws += 1;
  _mapRenderStats.lastSkipped = false;
  _mapRenderStats.lastDrawAtMs = _tDrawStart + _redrawMs;
  _mapRenderStats.lastDrawSeq += 1;
  _fullMapDrawCache.set(ctx, {
    hasDrawn: true,
    px: pxCheck,
    pz: pzCheck,
    yaw: yawCheck,
    markerSig,
    baseRef: baseSrcCheck,
    lastDrawAtMs: _tDrawStart + _redrawMs,
    hitTargets,
  });

  return { hitTargets, skipped: false, lastRedrawMs: Number(_redrawMs.toFixed(3)) };
}

/**
 * 轻量级 2D 圆形罗盘小地图渲染与移动端节流脏检查入口：
 * - 移动端在 elapsed < 50ms、位移 < 0.35m、朝向变化 < 0.025 rad 且缩放/标记未变化时跳过冗余重绘
 * - 实时记录 lastRedrawMs 供 DevProfiler (`ui.minimap`) 采样，桌面端与移动端均保持零视觉滞后
 */
export function drawCityMinimap(ctx, opts = {}) {
  if (!ctx) return { skipped: false, lastRedrawMs: 0 };
  const W = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : ctx.canvas?.width || 220;
  const H = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : ctx.canvas?.height || W;
  const R = Math.min(W, H) * 0.5;
  const dpr = Number.isFinite(opts.dpr) && opts.dpr > 0 ? opts.dpr : 1;
  const ppm = Number.isFinite(opts.ppm) && opts.ppm > 0 ? opts.ppm : 0.45;
  const p = opts.playerPos || { x: 0, z: 0 };
  const px = Number.isFinite(p.x) ? p.x : 0;
  const pz = Number.isFinite(p.z) ? p.z : 0;
  const yaw = Number.isFinite(opts.camYaw) ? opts.camYaw : (Number.isFinite(opts.playerYaw) ? opts.playerYaw : 0);
  const fYaw = Number.isFinite(opts.faceYaw) ? opts.faceYaw : yaw;
  const baseMap = opts.baseMap || null;
  const baseSrc = baseMap?.bitmap || baseMap?.image || baseMap?.canvas || null;
  const isMobile = typeof opts.isMobile === 'boolean' ? opts.isMobile : isMobileOrTouchMapClient();
  const nowMs = nowPerfMs();
  const hasRoutePts = Boolean(opts.activeRoute && Array.isArray(opts.activeRoute.points) && opts.activeRoute.points.length >= 2);
  const hasPulseAnim = Boolean(hasRoutePts || opts.waypoint);
  const markerSig = `${computeMapDirtySignature(opts, W, H, dpr, ppm, 0, 0)}|fy:${Math.round(fYaw * 50)}`;

  const prev = _minimapDrawCache.get(ctx);
  if (
    shouldSkipMinimapRedraw(
      prev,
      {
        px,
        pz,
        yaw,
        markerSig,
        baseRef: baseSrc,
        hasPulseAnim,
        force: Boolean(opts.force),
      },
      { isMobile, nowMs }
    )
  ) {
    recordMinimapRedrawMs(0, { skipped: true });
    return { skipped: true, lastRedrawMs: 0 };
  }

  const t0 = nowMs;
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.beginPath();
  ctx.arc(R, R, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = SCHEME_A_MINI_PALETTE.oceanVoid;
  ctx.fillRect(0, 0, W, H);

  const rot = Math.PI + yaw;
  if (baseMap && baseSrc) {
    const srcW = baseMap.width || baseSrc.width || 0;
    const srcH = baseMap.height || baseSrc.height || 0;
    if (srcW > 0 && srcH > 0) {
      ctx.save();
      ctx.translate(R, R);
      ctx.rotate(rot);
      const k = ppm / Math.max(1e-4, baseMap.S || 1);
      ctx.scale(k, k);
      const cx = baseMap.X(px);
      const cz = baseMap.Z(pz);
      ctx.translate(-cx, -cz);
      const halfSpan = Math.ceil((R * 1.48) / Math.max(0.05, k)) + 4;
      const sx = Math.max(0, Math.floor(cx - halfSpan));
      const sy = Math.max(0, Math.floor(cz - halfSpan));
      const ex = Math.min(srcW, Math.ceil(cx + halfSpan));
      const ey = Math.min(srcH, Math.ceil(cz + halfSpan));
      const sw = ex - sx;
      const sh = ey - sy;
      if (sw > 0 && sh > 0) {
        ctx.drawImage(baseSrc, sx, sy, sw, sh, sx, sy, sw, sh);
      }
      ctx.restore();
    }
  }
  ctx.restore();

  drawPlayerArrow(ctx, R, R, yaw - fYaw, Math.max(0.75, dpr * 0.85), Number(opts.pulsePhase) || 0);

  const redrawMs = Math.max(0, nowPerfMs() - t0);
  recordMinimapRedrawMs(redrawMs, { skipped: false });
  _minimapDrawCache.set(ctx, {
    hasDrawn: true,
    px,
    pz,
    yaw,
    markerSig,
    baseRef: baseSrc,
    lastDrawAtMs: t0 + redrawMs,
  });

  return { skipped: false, lastRedrawMs: Number(redrawMs.toFixed(3)) };
}

/**
 * 屏幕画布像素坐标命中测试（优先直接命中图钉圆心，其次命中展开的标签胶囊）
 * @param {Array<object>} hitTargets drawCityFullMap 返回的 hitTargets
 * @param {number} sx 画布像素 X（clientX - rect.left 乘以 dpr）
 * @param {number} sy 画布像素 Y（clientY - rect.top 乘以 dpr）
 * @returns {object|null}
 */
export function hitTestCityMap(hitTargets, sx, sy) {
  if (!Array.isArray(hitTargets) || !hitTargets.length || !Number.isFinite(sx) || !Number.isFinite(sy)) {
    return null;
  }

  let bestPin = null;
  let bestPinScore = Infinity;

  let bestLabel = null;
  let bestLabelPriority = -Infinity;

  for (let i = 0; i < hitTargets.length; i++) {
    const t = hitTargets[i];
    if (!t) continue;

    // 1) 图钉圆形命中测试
    const dist = Math.hypot(sx - t.sx, sy - t.sy);
    if (dist <= t.r) {
      // 激活分类目标永远优于半透明弱化目标
      const dimPenalty = t.dimmed ? 1000 : 0;
      const score = dimPenalty + dist / Math.max(1, t.r) - (t.priority || 0) * 0.0002;
      if (score < bestPinScore) {
        bestPinScore = score;
        bestPin = t;
      }
    }

    // 2) 已渲染标签胶囊命中测试
    const lb = t.labelBox;
    if (lb && sx >= lb.x && sx <= lb.x + lb.w && sy >= lb.y && sy <= lb.y + lb.h) {
      const pScore = (t.dimmed ? -10000 : 0) + (t.priority || 0);
      if (pScore > bestLabelPriority) {
        bestLabelPriority = pScore;
        bestLabel = t;
      }
    }
  }

  if (bestPin && (!bestLabel || !bestPin.dimmed || bestLabel.dimmed)) {
    return bestPin;
  }
  return bestLabel || bestPin || null;
}
