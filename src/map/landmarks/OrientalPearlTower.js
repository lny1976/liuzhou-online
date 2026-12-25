import * as THREE from 'three';
import { createAnimeToonMaterial } from '../../engine/ClayToonMaterials.js';
import {
  getOrCreateCached,
  mergeWithVertexColors,
  safeDisposeInstance,
  measureAsset,
} from '../../player/ProceduralAssetUtils.js';

/**
 * 东方明珠塔（OrientalPearlTower.js）— 柳州南岸滨江观景地标
 *
 * 落点经 geometry.json 实测空地筛选：(X = 2000.0, Z = 0.0)，地面标高约 +0.3m。
 * 与周边物体的实测净距（塔底三足外缘半径 24m / 观景台半径 28m）：
 *   - 最近建筑：104m ；柳江水面：543m ；最近道路中心线：74m
 *   - 最近既有精雕地标排斥区：712m ；距风情港核心约 2.48km
 * 高度 360m（地王主塔 303m 的 1.19 倍），与全城天际线层级协调；
 * 从风情港 / 湾景公寓 / 文惠桥主视角与文惠桥、地王、马鞍山、文庙均有 25° 以上方位分离，零遮挡主构图。
 *
 * 工程约束：0 动态光源、静态件 mergeWithVertexColors 合批、三渲二赛璐璐材质、夜景仅靠 emissive 自发光。
 * 碰撞：仅基座与三足落地墩显式标记 obstacle，高空结构不生成整塔空气墙。
 */

export const ORIENTAL_PEARL_X = 2000.0;
export const ORIENTAL_PEARL_Z = 0.0;
export const ORIENTAL_PEARL_ROT_Y = -1.398; // 局部 +Z 朝西北，面向柳江与风情港主视角
export const ORIENTAL_PEARL_TOTAL_H = 360.0;

// 半径 34m 的圆形排斥区：抑制程序化建筑、行道树、夜灯与车流进入塔基，且距道路/建筑均留 40m 以上余量
const EXCLUSION_R = 34;
const EXCLUSION_POLYGON = Array.from({ length: 16 }, (_, i) => {
  const a = (i / 16) * Math.PI * 2;
  return [
    +(ORIENTAL_PEARL_X + Math.sin(a) * EXCLUSION_R).toFixed(2),
    +(ORIENTAL_PEARL_Z + Math.cos(a) * EXCLUSION_R).toFixed(2),
  ];
});

export const ORIENTAL_PEARL_EXCLUSION = Object.freeze({
  id: 'oriental-pearl-tower',
  name: '东方明珠塔 · 滨江观景广场',
  stage4Dir: 'src/map/landmarks/OrientalPearlTower.js',
  minX: ORIENTAL_PEARL_X - EXCLUSION_R,
  maxX: ORIENTAL_PEARL_X + EXCLUSION_R,
  minZ: ORIENTAL_PEARL_Z - EXCLUSION_R,
  maxZ: ORIENTAL_PEARL_Z + EXCLUSION_R,
  polygon: EXCLUSION_POLYGON,
});

const CACHE = new Map();
const UP = new THREE.Vector3(0, 1, 0);
const IDENTITY_Q = new THREE.Quaternion();

// 与项目「二次元轻潮 × 建筑白膜」三渲二色板协调的珍珠粉 / 银白 / 深蓝玻璃配色
const PEARL_PINK = 0xe86a9e;
const PEARL_PINK_LIGHT = 0xf49bc0;
const PEARL_WHITE = 0xf3efe9;
const SILVER = 0xd9d7d2;
const SILVER_DARK = 0xaeb4bb;
const GLASS_DARK = 0x455261;
const GLASS_BLUE = 0x5d7890;
const GOLD = 0xd9b56b;
const PLAZA_LIGHT = 0xe9e5dd;
const PLAZA_DARK = 0xd4cec3;
const BEACON_RED = 0xff4d5a;

function sampleGroundY(mapCtx, x, z, fallback = 0.3) {
  if (mapCtx) {
    if (typeof mapCtx.sampleHeight === 'function') {
      const h = mapCtx.sampleHeight(x, z);
      if (Number.isFinite(h)) return h;
    }
    if (typeof mapCtx.getTerrainHeight === 'function') {
      const h = mapCtx.getTerrainHeight(x, z);
      if (Number.isFinite(h)) return h;
    }
  }
  return fallback;
}

function getTowerMaterials() {
  return getOrCreateCached(CACHE, 'orientalPearlMats', () => {
    const pearlMat = createAnimeToonMaterial(0xffffff, {
      gradient: 'brightSakura',
      emissive: 0x6b2446,
      emissiveIntensity: 0.08,
      specStrength: 0.22,
      specThreshold: 0.86,
      rimStrength: 0.34,
      clayColor: 0xe6d7de,
    });
    pearlMat.vertexColors = true;
    pearlMat.name = 'OrientalPearlPearlVC';

    const structureMat = createAnimeToonMaterial(0xffffff, {
      emissive: 0x222a36,
      emissiveIntensity: 0.06,
      specStrength: 0.14,
      specThreshold: 0.88,
      rimStrength: 0.24,
      clayColor: 0xdfe2e6,
    });
    structureMat.vertexColors = true;
    structureMat.name = 'OrientalPearlStructureVC';

    const glassMat = createAnimeToonMaterial(0xffffff, {
      emissive: 0x2b4a63,
      emissiveIntensity: 0.12,
      specStrength: 0.30,
      specThreshold: 0.92,
      rimStrength: 0.26,
      clayColor: 0x9aa9b6,
    });
    glassMat.vertexColors = true;
    glassMat.name = 'OrientalPearlGlassVC';

    const plazaMat = createAnimeToonMaterial(0xffffff, {
      specStrength: 0.04,
      rimStrength: 0.10,
      clayColor: 0xe6e2d9,
    });
    plazaMat.vertexColors = true;
    plazaMat.name = 'OrientalPearlPlazaVC';

    const beaconMat = createAnimeToonMaterial(BEACON_RED, {
      emissive: 0xff4d5a,
      emissiveIntensity: 0.45,
      specStrength: 0.10,
      rimStrength: 0.20,
      clayColor: 0xf4a0a6,
    });
    beaconMat.name = 'OrientalPearlBeacon';

    return { pearlMat, structureMat, glassMat, plazaMat, beaconMat };
  });
}

function createCollector(ox, oy, oz, rotY) {
  const entries = [];
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const qParent = new THREE.Quaternion().setFromAxisAngle(UP, rotY);
  const qLocal = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  function addQ(geo, colorHex, lx, ly, lz, sx, sy, sz, q) {
    const wx = ox + lx * c + lz * s;
    const wz = oz - lx * s + lz * c;
    const wy = oy + ly;
    pos.set(wx, wy, wz);
    const qw = qParent.clone().multiply(q || IDENTITY_Q);
    const matrix = new THREE.Matrix4().compose(pos, qw, scl.set(sx, sy, sz));
    entries.push({ geo, matrix, color: colorHex });
  }

  function add(geo, colorHex, lx, ly, lz, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) {
    euler.set(rx, ry, rz, 'XYZ');
    qLocal.setFromEuler(euler);
    addQ(geo, colorHex, lx, ly, lz, sx, sy, sz, qLocal);
  }

  function addBetween(geo, colorHex, ax, ay, az, bx, by, bz, radius) {
    const a = new THREE.Vector3(ax, ay, az);
    const b = new THREE.Vector3(bx, by, bz);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len <= 1e-4) return;
    qLocal.setFromUnitVectors(UP, dir.clone().divideScalar(len));
    const mid = a.clone().add(b).multiplyScalar(0.5);
    addQ(geo, colorHex, mid.x, mid.y, mid.z, radius, len, radius, qLocal);
  }

  return { entries, add, addBetween };
}

function disposeTempEntries(entries) {
  for (const e of entries) {
    if (e._disposeGeo && e.geo) e.geo.dispose();
  }
}

function makeBasePrimitives() {
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    cyl16: new THREE.CylinderGeometry(1, 1, 1, 16, 1, false),
    cyl24: new THREE.CylinderGeometry(1, 1, 1, 24, 1, false),
    cyl32: new THREE.CylinderGeometry(1, 1, 1, 32, 1, false),
    cyl48: new THREE.CylinderGeometry(1, 1, 1, 48, 1, false),
    cylTaper: new THREE.CylinderGeometry(0.34, 1, 1, 20, 1, false),
    sphere: new THREE.SphereGeometry(0.5, 32, 22),
    sphereSmall: new THREE.SphereGeometry(0.5, 20, 14),
    // 球面经线肋（XY 平面单位环，绕 Y 旋转形成 12/8 瓣分格）
    meridianBig: new THREE.TorusGeometry(1.0, 0.018, 6, 40),
    meridianSmall: new THREE.TorusGeometry(1.0, 0.028, 5, 24),
    handrail: new THREE.TorusGeometry(1.0, 0.016, 5, 32),
    // 十二瓣分色玻璃幕墙片（覆盖在主体球外 0.06m，与经线肋拼出经典「大珠小珠」分瓣）
    petal12: new THREE.SphereGeometry(0.5, 4, 10, 0, Math.PI / 6),
    petal8: new THREE.SphereGeometry(0.5, 4, 10, 0, Math.PI / 4),
  };
}

/**
 * 给球体增加东方明珠标志性的「经纬分格 + 分色瓣」细节：
 * - 沿球面纬度的细薄银白/深蓝环带（薄圆盘外露 0.18~0.28m，不会穿模）
 * - 沿球面经度的凸起金属肋条（竖立圆环，贴球面外缘）
 * - 赤道玻璃观景带外侧均匀窗棂，近景不再是一整块光滑色面
 */
function addPearlRibs(col, p, cx, cy, cz, radius, { meridians, latitudes, glassBand = false, petals = 0 }) {
  const R = radius * 0.5;
  const ringGeo = R > 9 ? p.cyl48 : p.cyl32;
  const merGeo = R > 9 ? p.meridianBig : p.meridianSmall;
  // 分色珍珠瓣（明暗交替，远看有「大珠小珠」的玻璃分瓣质感）
  if (petals > 0) {
    const petalGeo = petals === 12 ? p.petal12 : p.petal8;
    for (let i = 0; i < petals; i++) {
      const color = i % 2 === 0 ? PEARL_PINK_LIGHT : PEARL_PINK;
      col.add(petalGeo, color, cx, cy, cz, radius + 0.12, radius + 0.12, radius + 0.12, 0, (i / petals) * Math.PI * 2, 0);
    }
  }
  // 经线凸肋
  for (let i = 0; i < meridians; i++) {
    const a = (i / meridians) * Math.PI;
    col.add(merGeo, SILVER, cx, cy, cz, R + 0.14, R + 0.14, R + 0.14, 0, a, 0);
  }
  // 纬线分格环带（避开赤道玻璃带中心，避免共面）
  for (const lat of latitudes) {
    const rad = Math.sqrt(Math.max(0, R * R - lat * lat)) + 0.22;
    const color = Math.abs(lat) < R * 0.35 ? PEARL_WHITE : SILVER_DARK;
    col.add(ringGeo, color, cx, cy + lat, cz, rad, 0.34, rad);
  }
  if (glassBand) {
    // 赤道观光层外圈竖向窗棂（36 根，强化幕墙分格尺度）
    const count = 36;
    const gr = Math.sqrt(Math.max(0, R * R - 1.7 * 1.7)) + 0.16;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      col.add(p.box, SILVER, cx + Math.sin(a) * gr, cy, cz + Math.cos(a) * gr, 0.16, 3.6, 0.16, 0, a, 0);
    }
  }
}

/** 环形观光步道：上下扶手环 + 等距栏杆立柱（真环形细节，非实心圆盘） */
function addBalustrade(col, p, radius, y, { posts = 36, height = 1.45 } = {}) {
  const r = radius + 0.22;
  col.add(p.handrail, SILVER, 0, y + height, 0, r, r, r, Math.PI / 2, 0, 0);
  col.add(p.handrail, SILVER_DARK, 0, y + height * 0.48, 0, r, r, r, Math.PI / 2, 0, 0);
  for (let i = 0; i < posts; i++) {
    const a = (i / posts) * Math.PI * 2;
    col.add(p.box, PEARL_WHITE, Math.sin(a) * r, y + height * 0.5, Math.cos(a) * r, 0.16, height, 0.16, 0, a, 0);
  }
}

function disposePrimitives(p) {
  for (const k of Object.keys(p)) p[k].dispose();
}

/** 圆形多层花岗岩观景广场（walkable，不设障碍） */
function buildPlazaGeo(ox, oy, oz, rotY, p) {
  const col = createCollector(ox, oy, oz, rotY);
  col.add(p.cyl48, PLAZA_DARK, 0, 0.10, 0, 28.0, 0.22, 28.0);
  col.add(p.cyl48, PLAZA_LIGHT, 0, 0.28, 0, 25.4, 0.14, 25.4);
  // 三层同心台阶，把塔基与广场自然衔接
  col.add(p.cyl48, PLAZA_DARK, 0, 0.38, 0, 12.4, 0.12, 12.4);
  col.add(p.cyl48, PLAZA_LIGHT, 0, 0.50, 0, 11.0, 0.12, 11.0);
  col.add(p.cyl48, PLAZA_DARK, 0, 0.62, 0, 9.7, 0.12, 9.7);
  // 24 道浅色放射铺装线 + 两道同心嵌线，保证近景铺装尺度清晰
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    col.add(p.box, SILVER, Math.sin(a) * 18.8, 0.357, Math.cos(a) * 18.8, 0.14, 0.02, 12.6, 0, a, 0);
  }
  for (const r of [15.8, 23.6]) {
    col.add(p.handrail, SILVER_DARK, 0, 0.36, 0, r, r, r, Math.PI / 2, 0, 0);
  }
  // 24 根景观矮柱（静态无光源，仅金属反光与顶端小球）
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2 + Math.PI / 24;
    const x = Math.sin(a) * 26.6;
    const z = Math.cos(a) * 26.6;
    col.add(p.cyl16, SILVER_DARK, x, 0.82, z, 0.24, 0.95, 0.24);
    col.add(p.sphereSmall, PEARL_WHITE, x, 1.34, z, 0.52, 0.52, 0.52);
  }
  const geo = mergeWithVertexColors(col.entries, { name: 'OrientalPearl_Plaza_Geo' });
  disposeTempEntries(col.entries);
  return geo;
}

/** 地面碰撞体：中央基座 + 三足落地墩（仅此处注册 obstacle，避免高空结构形成空气墙） */
function buildBaseObstaclesGeo(ox, oy, oz, rotY, p, legAngles) {
  const col = createCollector(ox, oy, oz, rotY);
  col.add(p.cyl32, SILVER_DARK, 0, 14.9, 0, 8.6, 29.8, 8.6);
  col.add(p.cyl32, PEARL_WHITE, 0, 30.4, 0, 9.3, 1.2, 9.3);
  col.add(p.cyl32, PLAZA_DARK, 0, 0.80, 0, 9.4, 0.36, 9.4);
  // 基座分段箍环与 12 根竖向装饰肋
  for (const y of [6.2, 14.0, 22.0, 28.6]) {
    col.add(p.cyl32, y === 14.0 ? GOLD : PEARL_WHITE, 0, y, 0, 8.92, 0.55, 8.92);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    col.add(p.box, SILVER, Math.sin(a) * 8.68, 15.2, Math.cos(a) * 8.68, 0.34, 27.6, 0.34, 0, a, 0);
  }
  for (const a of legAngles) {
    const fx = Math.sin(a) * 21.4;
    const fz = Math.cos(a) * 21.4;
    col.add(p.cyl24, PLAZA_DARK, fx, 0.78, fz, 4.9, 0.40, 4.9);
    col.add(p.cyl24, SILVER_DARK, fx, 2.4, fz, 4.4, 4.8, 4.4);
    col.add(p.cyl24, PEARL_WHITE, fx, 5.1, fz, 4.7, 0.6, 4.7);
    col.add(p.cyl24, GOLD, fx, 3.9, fz, 4.58, 0.42, 4.58);
  }
  const geo = mergeWithVertexColors(col.entries, { name: 'OrientalPearl_BaseObstacles_Geo' });
  disposeTempEntries(col.entries);
  return geo;
}

/** 三根斜撑 + 三根直筒 + 中心筒 + 观光环廊 + 塔尖（高空结构，不参与地面碰撞） */
function buildStructureGeo(ox, oy, oz, rotY, p, legAngles) {
  const col = createCollector(ox, oy, oz, rotY);
  const legPoint = (a, y) => {
    const t = Math.max(0, Math.min(1, (y - 4.8) / (98.0 - 4.8)));
    return [Math.sin(a) * (21.4 * (1 - t) + 5.6 * t), Math.cos(a) * (21.4 * (1 - t) + 5.6 * t)];
  };

  for (const a of legAngles) {
    const sx = Math.sin(a) * 21.4;
    const sz = Math.cos(a) * 21.4;
    const ex = Math.sin(a) * 5.6;
    const ez = Math.cos(a) * 5.6;
    // 三根巨型钢筒斜撑：从落地墩直抵下球体底部（y = 4.8 .. 98）
    col.addBetween(p.cyl32, PEARL_WHITE, sx, 4.8, sz, ex, 98.0, ez, 3.05);
    // 沿斜撑等距分布 9 道法兰箍环（银白/金色交替，形成清晰的钢结构分节）
    for (let i = 1; i <= 9; i++) {
      const y = 4.8 + (98.0 - 4.8) * (i / 10);
      const [px, pz] = legPoint(a, y);
      const color = i === 5 ? GOLD : i % 2 === 0 ? SILVER_DARK : PEARL_WHITE;
      col.add(p.cyl24, color, px, y, pz, 3.36, i === 5 ? 1.15 : 0.65, 3.36);
    }
    // 三根垂直主筒：下球体 -> 上球体（y = 98 .. 248）
    const vx = Math.sin(a) * 6.2;
    const vz = Math.cos(a) * 6.2;
    col.add(p.cyl24, PEARL_WHITE, vx, 173.0, vz, 2.45, 150.0, 2.45);
    // 主筒分段环带 + 朝外竖向玻璃窗带
    for (let y = 108; y <= 240; y += 12) {
      col.add(p.cyl24, y % 24 === 0 ? GOLD : SILVER_DARK, vx, y, vz, 2.60, 0.42, 2.60);
    }
    col.add(p.box, GLASS_DARK, Math.sin(a) * 8.68, 178.0, Math.cos(a) * 8.68, 0.55, 132.0, 0.28, 0, a, 0);
    const ra = a + 0.58;
    col.add(p.box, PEARL_PINK, vx + Math.sin(ra) * 2.48, 178.0, vz + Math.cos(ra) * 2.48, 0.32, 134.0, 0.32, 0, ra, 0);
  }

  // 斜撑之间的四层水平钢联系梁（真实桁架层次，避免三根斜撑像孤立圆柱）
  for (const y of [22.0, 41.0, 60.0, 79.0]) {
    for (let i = 0; i < 3; i++) {
      const [x1, z1] = legPoint(legAngles[i], y);
      const [x2, z2] = legPoint(legAngles[(i + 1) % 3], y);
      col.addBetween(p.box, SILVER_DARK, x1, y, z1, x2, y, z2, 0.72);
    }
  }
  // 中心核心筒（分段环带）
  col.add(p.cyl32, PEARL_WHITE, 0, 174.0, 0, 3.2, 152.0, 3.2);
  for (let y = 106; y <= 242; y += 17) {
    col.add(p.cyl32, SILVER_DARK, 0, y, 0, 3.35, 0.48, 3.35);
  }

  // 下球体观光环廊（半径 24m，楼板 + 48 根栏杆立柱 + 双层扶手）
  col.add(p.cyl48, SILVER, 0, 104.2, 0, 24.0, 1.8, 24.0);
  col.add(p.cyl48, PEARL_WHITE, 0, 105.8, 0, 24.4, 0.55, 24.4);
  addBalustrade(col, p, 24.4, 106.05, { posts: 48, height: 1.45 });
  // 上球体上下两层观光平台 / 旋转餐厅托环
  col.add(p.cyl48, SILVER, 0, 234.6, 0, 21.0, 1.7, 21.0);
  col.add(p.cyl48, PEARL_WHITE, 0, 236.0, 0, 21.4, 0.50, 21.4);
  addBalustrade(col, p, 21.4, 236.25, { posts: 42, height: 1.35 });
  col.add(p.cyl48, SILVER, 0, 261.0, 0, 19.8, 1.5, 19.8);
  col.add(p.cyl48, PEARL_WHITE, 0, 262.2, 0, 20.2, 0.45, 20.2);
  addBalustrade(col, p, 20.2, 262.42, { posts: 36, height: 1.25 });

  // 上球体至太空舱的承接桁架柱 + 多段天线塔尖（y = 266 .. 360）
  col.add(p.cyl32, PEARL_WHITE, 0, 292.0, 0, 2.9, 52.0, 2.9);
  for (let y = 272; y <= 312; y += 8) {
    col.add(p.cyl24, SILVER_DARK, 0, y, 0, 3.05, 0.40, 3.05);
  }
  col.add(p.cylTaper, PEARL_WHITE, 0, 340.5, 0, 2.8, 39.0, 2.8);
  for (const [y, r] of [[331, 2.4], [343, 1.8], [352, 1.3]]) {
    col.add(p.cyl24, PEARL_PINK, 0, y, 0, r, 1.1, r);
    col.add(p.cyl24, SILVER, 0, y + 0.75, 0, r * 1.18, 0.28, r * 1.18);
  }
  // 天线底部十字稳定翼片
  for (let i = 0; i < 4; i++) {
    col.add(p.box, SILVER_DARK, 0, 334.0, 0, 0.24, 7.2, 4.8, 0, (i / 4) * Math.PI, 0);
  }

  const geo = mergeWithVertexColors(col.entries, { name: 'OrientalPearl_Structure_Geo' });
  disposeTempEntries(col.entries);
  return geo;
}

/** 11 颗标志性球体（下大球、上大球、太空舱、5 颗串珠、3 颗足珠）与经纬分格 */
function buildPearlsGeo(ox, oy, oz, rotY, p, legAngles) {
  const col = createCollector(ox, oy, oz, rotY);

  // 3 颗落地足珠
  for (const a of legAngles) {
    const fx = Math.sin(a) * 21.4;
    const fz = Math.cos(a) * 21.4;
    col.add(p.sphereSmall, PEARL_PINK_LIGHT, fx, 7.6, fz, 7.0, 7.0, 7.0);
    addPearlRibs(col, p, fx, 7.6, fz, 7.0, { meridians: 6, latitudes: [-1.9, 1.9] });
    col.add(p.cyl32, PEARL_WHITE, fx, 7.6, fz, 3.56, 0.55, 3.56);
    col.add(p.cyl32, SILVER_DARK, fx, 7.6, fz, 3.65, 0.22, 3.65);
  }

  // 下球体：中心 y=112，直径 42m（12 瓣分色 + 经纬肋 + 赤道幕墙窗棂）
  col.add(p.sphere, PEARL_PINK, 0, 112.0, 0, 42.0, 42.0, 42.0);
  addPearlRibs(col, p, 0, 112.0, 0, 42.0, {
    petals: 12,
    meridians: 12,
    latitudes: [-16.0, -11.0, -5.5, 5.5, 11.0, 16.0],
    glassBand: true,
  });
  col.add(p.cyl48, PEARL_WHITE, 0, 101.0, 0, 14.1, 1.15, 14.1);
  col.add(p.cyl48, PEARL_WHITE, 0, 123.0, 0, 14.1, 1.15, 14.1);
  col.add(p.cyl48, PEARL_PINK_LIGHT, 0, 112.0, 0, 21.15, 0.65, 21.15);

  // 上球体：中心 y=248，直径 36m
  col.add(p.sphere, PEARL_PINK, 0, 248.0, 0, 36.0, 36.0, 36.0);
  addPearlRibs(col, p, 0, 248.0, 0, 36.0, {
    petals: 12,
    meridians: 12,
    latitudes: [-13.5, -9.5, -4.8, 4.8, 9.5, 13.5],
    glassBand: true,
  });
  col.add(p.cyl48, PEARL_WHITE, 0, 238.8, 0, 12.1, 1.05, 12.1);
  col.add(p.cyl48, PEARL_WHITE, 0, 257.2, 0, 12.1, 1.05, 12.1);

  // 5 颗串珠：沿三根主筒错落排布（y = 152..216）
  const beadSpecs = [
    [152, 0, PEARL_PINK_LIGHT],
    [168, 1, PEARL_WHITE],
    [184, 2, PEARL_PINK_LIGHT],
    [200, 0, PEARL_WHITE],
    [216, 1, PEARL_PINK_LIGHT],
  ];
  for (const [y, idx, color] of beadSpecs) {
    const a = legAngles[idx];
    const bx = Math.sin(a) * 6.2;
    const bz = Math.cos(a) * 6.2;
    col.add(p.sphereSmall, color, bx, y, bz, 8.4, 8.4, 8.4);
    addPearlRibs(col, p, bx, y, bz, 8.4, { meridians: 6, latitudes: [-2.25, 2.25] });
    col.add(p.cyl32, PEARL_WHITE, bx, y, bz, 4.24, 0.42, 4.24);
  }

  // 太空舱：中心 y=318，直径 14m
  col.add(p.sphereSmall, PEARL_PINK, 0, 318.0, 0, 14.0, 14.0, 14.0);
  addPearlRibs(col, p, 0, 318.0, 0, 14.0, { petals: 8, meridians: 8, latitudes: [-4.4, 4.4] });
  col.add(p.cyl32, PEARL_WHITE, 0, 318.0, 0, 7.06, 0.85, 7.06);
  col.add(p.cyl32, GOLD, 0, 324.2, 0, 3.6, 0.75, 3.6);

  const geo = mergeWithVertexColors(col.entries, { name: 'OrientalPearl_Pearls_Geo' });
  disposeTempEntries(col.entries);
  return geo;
}

/** 深蓝玻璃观光带：下/上球体赤道环、太空舱窗带与环廊幕墙（含细窗框） */
function buildGlassGeo(ox, oy, oz, rotY, p) {
  const col = createCollector(ox, oy, oz, rotY);
  // 下球体赤道观光层：深色幕墙 + 蓝色高光带 + 上下金属窗框
  col.add(p.cyl48, GLASS_DARK, 0, 112.0, 0, 21.35, 3.4, 21.35);
  col.add(p.cyl48, GLASS_BLUE, 0, 112.0, 0, 21.48, 1.1, 21.48);
  col.add(p.cyl48, SILVER, 0, 110.25, 0, 21.50, 0.22, 21.50);
  col.add(p.cyl48, SILVER, 0, 113.75, 0, 21.50, 0.22, 21.50);
  // 上球体旋转餐厅幕墙
  col.add(p.cyl48, GLASS_DARK, 0, 248.0, 0, 18.35, 3.0, 18.35);
  col.add(p.cyl48, GLASS_BLUE, 0, 248.0, 0, 18.48, 1.0, 18.48);
  col.add(p.cyl48, SILVER, 0, 246.45, 0, 18.50, 0.20, 18.50);
  col.add(p.cyl48, SILVER, 0, 249.55, 0, 18.50, 0.20, 18.50);
  // 太空舱环形舷窗
  col.add(p.cyl32, GLASS_DARK, 0, 318.0, 0, 7.10, 1.8, 7.10);
  col.add(p.cyl32, GLASS_BLUE, 0, 318.0, 0, 7.20, 0.55, 7.20);
  // 观光环廊外圈玻璃幕墙（48 根细窗棂，与栏杆立柱呼应）
  for (const [y, r, h] of [[106.4, 24.46, 1.35], [236.7, 21.46, 1.20], [262.8, 20.26, 1.10]]) {
    col.add(p.cyl48, GLASS_BLUE, 0, y, 0, r, h, r);
    const posts = 48;
    for (let i = 0; i < posts; i++) {
      const a = (i / posts) * Math.PI * 2;
      col.add(p.box, SILVER_DARK, Math.sin(a) * (r + 0.05), y, Math.cos(a) * (r + 0.05), 0.12, h + 0.08, 0.12, 0, a, 0);
    }
  }
  const geo = mergeWithVertexColors(col.entries, { name: 'OrientalPearl_Glass_Geo' });
  disposeTempEntries(col.entries);
  return geo;
}

export function createOrientalPearlTowerLayer({ mapCtx = null } = {}) {
  const group = new THREE.Group();
  group.name = 'OrientalPearlTowerLayer';

  const baseY = sampleGroundY(mapCtx, ORIENTAL_PEARL_X, ORIENTAL_PEARL_Z, 0.3);
  const mats = getTowerMaterials();
  const p = makeBasePrimitives();
  const legAngles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];

  const plazaGeo = buildPlazaGeo(ORIENTAL_PEARL_X, baseY, ORIENTAL_PEARL_Z, ORIENTAL_PEARL_ROT_Y, p);
  const baseGeo = buildBaseObstaclesGeo(ORIENTAL_PEARL_X, baseY, ORIENTAL_PEARL_Z, ORIENTAL_PEARL_ROT_Y, p, legAngles);
  const structureGeo = buildStructureGeo(ORIENTAL_PEARL_X, baseY, ORIENTAL_PEARL_Z, ORIENTAL_PEARL_ROT_Y, p, legAngles);
  const pearlsGeo = buildPearlsGeo(ORIENTAL_PEARL_X, baseY, ORIENTAL_PEARL_Z, ORIENTAL_PEARL_ROT_Y, p, legAngles);
  const glassGeo = buildGlassGeo(ORIENTAL_PEARL_X, baseY, ORIENTAL_PEARL_Z, ORIENTAL_PEARL_ROT_Y, p);
  const beaconGeo = new THREE.SphereGeometry(1.55, 12, 8);
  beaconGeo.translate(ORIENTAL_PEARL_X, baseY + ORIENTAL_PEARL_TOTAL_H - 0.3, ORIENTAL_PEARL_Z);
  disposePrimitives(p);

  function addMesh(geo, mat, name, { obstacle = false, walkable = false, castShadow = false } = {}) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData.walkable = walkable;
    mesh.userData.obstacle = obstacle;
    group.add(mesh);
    return mesh;
  }

  addMesh(plazaGeo, mats.plazaMat, 'OrientalPearl_Plaza', { walkable: true });
  addMesh(baseGeo, mats.structureMat, 'OrientalPearl_BaseObstacles', { obstacle: true, castShadow: true });
  addMesh(structureGeo, mats.structureMat, 'OrientalPearl_Structure', { castShadow: true });
  addMesh(pearlsGeo, mats.pearlMat, 'OrientalPearl_Pearls', { castShadow: true });
  addMesh(glassGeo, mats.glassMat, 'OrientalPearl_ObservationGlass');

  addMesh(beaconGeo, mats.beaconMat, 'OrientalPearl_Beacon');

  // 观景点：塔西 40m 平坦空地（避开道路与水体），正对塔身仰视
  const tpX = 1960.0;
  const tpZ = 0.0;
  const tpY = sampleGroundY(mapCtx, tpX, tpZ, 1.1) + 0.18;
  const teleportYaw = Math.atan2(ORIENTAL_PEARL_X - tpX, ORIENTAL_PEARL_Z - tpZ);

  let lastNight = -1;
  function update(_dt = 0.016, nightFactor = 0) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 0));
    if (Math.abs(nf - lastNight) > 0.02) {
      lastNight = nf;
      mats.pearlMat.emissiveIntensity = 0.08 + nf * 0.42;
      mats.structureMat.emissiveIntensity = 0.06 + nf * 0.16;
      mats.glassMat.emissiveIntensity = 0.12 + nf * 0.55;
      mats.beaconMat.emissiveIntensity = 0.45 + nf * 1.25;
    }
  }

  const metrics = measureAsset(group);
  const meta = {
    id: 'oriental-pearl-tower',
    name: '东方明珠塔（河东东翼）',
    shortName: '东方明珠塔',
    district: '河东片区',
    crafted: true,
    pos: { x: ORIENTAL_PEARL_X, y: baseY, z: ORIENTAL_PEARL_Z },
    teleportPos: { x: +tpX.toFixed(2), y: +tpY.toFixed(2), z: +tpZ.toFixed(2) },
    teleportYaw: +teleportYaw.toFixed(4),
  };

  const stats = {
    meshes: metrics.meshes,
    visibleMeshes: metrics.visMeshes,
    tris: metrics.tris,
    lights: metrics.lights,
    uniqueMats: metrics.uniqueMats,
    uniqueGeos: metrics.uniqueGeos,
  };

  return {
    group,
    meta,
    stats,
    update,
    dispose() {
      safeDisposeInstance(group, { removeFromParent: true });
    },
  };
}
