import * as THREE from 'three';
import { parseQualityTier } from './QualityTier.js';
import { splitInstancedIntoTiles } from './DetailTiler.js';

/**
 * 双平台（PC + 移动端 / 微信 H5）自适应性能管家与 800m 瓦片空间/视锥裁剪系统
 * - 自动识别桌面端 / 低核笔记本 / 手机及微信 H5（支持 ?quality=mobile|balanced|high 覆盖）
 * - 三档画质配置（high / balanced / mobile），动态调节 DPR、阴影分辨率与柔和半径、雾效距离及洋紫荆飘瓣密度
 * - 精准扫描 ProceduralBuildingsLayer（BuildingTile_tx_tz）与 UrbanDistrictsLayer（8 类分区 *_Tile_tx_tz），
 *   保留全部 InstancedMesh 树群（单次 Draw Call 全局可见）与 9 大核心地标、9 座跨江大桥常驻天际线
 * - 支持高空鸟瞰自适应扩距（camY > 350m 平滑放宽，camY >= 600m 全城展开）与零 GC 节流更新
 */

export const QUALITY_PROFILES = Object.freeze({
  high: Object.freeze({
    id: 'high',
    label: '极致画质 (PC)',
    maxDpr: 1.5,
    buildingCullRadius: 2800,
    urbanCullRadius: 920,
    roadUpgradeDetailRadius: 900,
    buildingFarLodRadius: 720,
    buildingFarLodAerialRadius: 1150,
    shadowRadius: 1.15,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    fogNear: 5800,
    fogFar: 14500,
    petalScale: 1.0,
    bloomEnabled: true,
    animeOutlineEnabled: true,
    waterReflectionEnabled: true,
    anisotropy: 8,
    composerMaxWidth: 2560,
    composerMaxHeight: 1440,
    composerMsaaSamples: null, // WebGL2 桌面默认按 DPR 选择 2/4× MSAA，100% 保留 PC 原画质
    shaderQuality: 'high',
    rainScale: 1.0,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: '均衡模式',
    maxDpr: 1.25,
    buildingCullRadius: 2000,
    urbanCullRadius: 720,
    roadUpgradeDetailRadius: 700,
    buildingFarLodRadius: 620,
    buildingFarLodAerialRadius: 1050,
    shadowRadius: 1.15,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    fogNear: 4200,
    fogFar: 11500,
    petalScale: 0.65,
    bloomEnabled: true,
    animeOutlineEnabled: true,
    waterReflectionEnabled: false,
    anisotropy: 4,
    composerMaxWidth: 1920,
    composerMaxHeight: 1080,
    composerMsaaSamples: 0,
    shaderQuality: 'balanced',
    rainScale: 0.72,
  }),
  mobile: Object.freeze({
    id: 'mobile',
    label: '移动流畅 (H5)',
    // 平板/WebView 上的实际瓶颈是内存与首帧填充率，1.0 让 2560×1600 屏幕按 1280×800 渲染
    maxDpr: 1.0,
    buildingCullRadius: 1150,
    urbanCullRadius: 340,
    roadUpgradeDetailRadius: 280,
    buildingFarLodRadius: 500,
    buildingFarLodAerialRadius: 1050,
    shadowRadius: 1.25,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    fogNear: 3800,
    fogFar: 11000,
    petalScale: 0.65,
    bloomEnabled: false,
    animeOutlineEnabled: false,
    waterReflectionEnabled: false,
    anisotropy: 8,
    composerMaxWidth: 1280,
    composerMaxHeight: 1280,
    composerMsaaSamples: 0,
    shaderQuality: 'mobile',
    rainScale: 0.65,
  }),
});

const TIER_RANK = Object.freeze({ mobile: 0, balanced: 1, high: 2 });
const VALID_TIERS = new Set(Object.keys(QUALITY_PROFILES));
export const RENDER_PREFS_STORAGE_KEY = 'lz_render_prefs_v1';
const PHONE_UA_RE = /MicroMessenger|iPhone|iPod|Mobile/i;
const ANDROID_UA_RE = /Android/i;
const IPAD_UA_RE = /iPad/i;
const MACINTOSH_UA_RE = /Macintosh/i;

const AUTO_DOWNGRADE_FPS_THRESHOLD = 24;
const AUTO_DOWNGRADE_RECOVER_FPS = 27;
const AUTO_DOWNGRADE_DURATION_SEC = 5.0;
const AUTO_DOWNGRADE_WARMUP_SEC = 8.0;
const AUTO_DOWNGRADE_COOLDOWN_SEC = 15.0;

const CULL_THROTTLE_SEC = 0.12;
const FOCUS_MOVE_THRESHOLD_SQ = 20 * 20;
const CAM_MOVE_THRESHOLD_SQ = 20 * 20;
const CAM_ROT_THRESHOLD_RAD = 0.035;
const CAM_ALT_THRESHOLD = 15;
// 地面阴影视锥 halfSpan 仅 ±95m；180m 保底环提供近 2× 阴影余量，同时允许 180m–650m 镜头后方瓦片正常视锥裁剪
const NEAR_SHADOW_KEEP_RADIUS = 180;
const FRUSTUM_SPHERE_MARGIN = 140;
const AERIAL_RAMP_START_Y = 350;
const AERIAL_FULL_CITY_Y = 600;
const FULL_CITY_RADIUS = 7800;
const HILLTOP_BUILDING_RADIUS = 3200;

const ROAD_UPGRADE_GROUP_NAMES = Object.freeze([
  'CoreAxisRoadUpgradeGroup',
  'HedongAxisRoadUpgradeGroup',
  'LiunanRoadUpgradeGroup',
  'LiubeiRoadUpgradeGroup',
  'YufengRoadUpgradeGroup',
]);
const ROAD_UPGRADE_DETAIL_RE = /(Foliage|ThinBarriers|WalkableCap)/i;
const ROAD_UPGRADE_TRUNK_RE = /BoulevardTrees_Trunks/i;
const ROAD_UPGRADE_CROWN_RE = /BoulevardTrees_Crown/i;
const ROAD_UPGRADE_STRUCT_RE = /(Overheads|OverheadVisual|GantrySign|SolidObstacles)/i;
const MICRO_STREET_DETAIL_RE = /(StormGrates|Manholes|TactileStrips)/i;
const ROAD_UPGRADE_AERIAL_RELAX_START_Y = 240;
const ROAD_UPGRADE_AERIAL_FULL_Y = 520;
const MICRO_STREET_AERIAL_HIDE_Y = 120;
const BUILDING_FAR_LOD_HYSTERESIS = 30;
const BUILDING_FAR_LOD_RE = /_FarLOD(?:$|_)/i;
const BUILDING_OUTLINE_RE = /_Outlines(?:$|_)/i;
const SHADOW_CULL_STREET_DIST = 155;
const SHADOW_CULL_HILLTOP_DIST = 230;
const SHADOW_CULL_GROUND_ALT_Y = 260;
const MOBILE_SHADOW_CULL_DIST = 68;
const MOBILE_SHADOW_TINY_PROP_DIST = 45;
const MOBILE_LANDMARK_FOLIAGE_RE =
  /(?:Canopy|Crown|Foliage|Blossom|Forest|ShadeTree|Leaf|Leaves|Tree|Trunk|Bush|Hedge|Shrub)/i;
const MOBILE_LANDMARK_FINE_RE =
  /(?:detail|prop|rail|railing|bench|lamp|trim|sign|stall|lantern|chair|table|pot|planter|bollard|curb|fence|step|stair|plaque|awning|umbrella|kiosk|booth|rock|boulder|hiking|trail|path)/i;
const MOBILE_LANDMARK_SKYLINE_HERO_RE =
  /(?:KarstHull|Tower|Spire|Pagoda|Mountain|Peak|MainGate|GateTower|Sail|Stadium|CityHall)/i;

// 远距小细节裁剪豁免正则：严禁隐藏主天际线轮廓、夜灯发光体、水面、天空、桥拱主梁、摩天塔楼与山体主壳
const DETAIL_CULL_KEEP_SKYLINE_RE =
  /(?:light|lamp|glow|neon|halo|lantern|firework|beacon|screen|billboard|sky|cloud|water|river|pond|terrain|whale|otherworld|fountain|star|aurora|cable|bridgeDeck|arch|tower|spire|pagoda|mountain|hill|cliff|peak|hull|mainHall|stadium|statue|emissive|window|lit)/i;
const LANDMARK_WATERFRONT_KEEP_RE = /(?:Waterfront|Quay|Pagoda|Tower|Mountain|Hill|Peak|Gate|Hall|Pavilion|Temple|Bridge|Statue)/i;
const MOBILE_CORE_LANDMARK_RE =
  /(?:DiwangWuxing|MaanshanYufeng|YaobuAncientTown|FengqingPort|PlayerApartment|DongmenGate)/i;
const MOBILE_SKIP_GROUP_CULL_LANDMARK_RE =
  /(?:PlayerApartmentBuildingLayer|FengqingPortLandmark|LiuzhouStreetRealismProps)/i;
const FOREST_TRUNK_NAME_RE = /(?:Maanshan|Panlong|Yufeng)ForestTrunks/i;
const MAJOR_ROAD_TILE_RE = /^MajorRoadCarriageway_Tile_/;
const URBAN_DETAIL_CULL_RE = /(?:Fence|Bollard|Bench|Stall|Sign|Curb|Wall|Gate|Track|Court|Playground|Hedge|Planter)/i;
const SCHOOL_DETAIL_CULL_RE = /(?:Fence|Bench|Goal|Hoop|Sign|Prop|Tree|Trunk|Bollard|Lamp|Bleacher|Track|Net)/i;
const LATE_PROP_GROUP_SPECS = Object.freeze([
  { name: 'LiujiangFishingSites', childMode: true, maxDist: 480, aerialMaxDist: 1100, mobileMaxDist: 135 },
  { name: 'NightMarketRingToss', childMode: true, maxDist: 340, aerialMaxDist: 800, mobileMaxDist: 120 },
  { name: 'StreetBoardGamesSystem', childMode: true, maxDist: 320, aerialMaxDist: 750, mobileMaxDist: 120 },
  { name: 'GoldenAxisMicroLandmarks', childMode: true, maxDist: 420, aerialMaxDist: 1000, mobileMaxDist: 160 },
  { name: 'RiverRushCourse', childMode: true, maxDist: 680, aerialMaxDist: 1400, mobileMaxDist: 155 },
  { name: 'StreetSpeedTraps', childMode: true, maxDist: Infinity, aerialMaxDist: Infinity, mobileMaxDist: 160 },
]);
// 跨江大桥次级细部（栏杆/立柱/铭牌/灯杆/桥底小梁）：先于 BRIDGE_KEEP_SILHOUETTE_RE 匹配，避免 DeckRailingBars 因含 "Deck" 被误豁免！
const BRIDGE_DETAIL_CULL_RE =
  /(?:railing|bar|post|curb|medallion|crown|underDeck|pierWeb|bolt|sign|plaque|lampPole|trafficBarrier|balconies|rib)/i;
const BRIDGE_KEEP_SILHOUETTE_RE =
  /(?:arch|tower|deck|cable|pylon|truss|girder|span|main|road|light|glow|neon|lamp|beacon|portal)/i;
const TIER_DETAIL_SCALE = Object.freeze({ high: 1.0, balanced: 0.82, mobile: 0.65 });

function readEnv(envOverride) {
  const win = envOverride?.window ?? (typeof window !== 'undefined' ? window : null);
  const nav = envOverride?.navigator ?? (typeof navigator !== 'undefined' ? navigator : null);
  const loc = envOverride?.location ?? win?.location ?? (typeof location !== 'undefined' ? location : null);

  const search = typeof envOverride?.search === 'string'
    ? envOverride.search
    : (loc && typeof loc.search === 'string' ? loc.search : '');
  const userAgent = typeof envOverride?.userAgent === 'string'
    ? envOverride.userAgent
    : (nav && typeof nav.userAgent === 'string' ? nav.userAgent : '');
  const innerWidth = Number.isFinite(envOverride?.innerWidth)
    ? envOverride.innerWidth
    : (win && Number.isFinite(win.innerWidth) ? win.innerWidth : 1280);
  const innerHeight = Number.isFinite(envOverride?.innerHeight)
    ? envOverride.innerHeight
    : (win && Number.isFinite(win.innerHeight) ? win.innerHeight : 720);
  const maxTouchPoints = Number.isFinite(envOverride?.maxTouchPoints)
    ? envOverride.maxTouchPoints
    : (nav && Number.isFinite(nav.maxTouchPoints) ? nav.maxTouchPoints : 0);
  const hardwareConcurrency = Number.isFinite(envOverride?.hardwareConcurrency)
    ? envOverride.hardwareConcurrency
    : (nav && Number.isFinite(nav.hardwareConcurrency) ? nav.hardwareConcurrency : 8);
  let isCoarsePointer = false;
  if (typeof envOverride?.isCoarsePointer === 'boolean') {
    isCoarsePointer = envOverride.isCoarsePointer;
  } else if (win && typeof win.matchMedia === 'function') {
    try {
      isCoarsePointer = Boolean(win.matchMedia('(pointer: coarse)').matches);
    } catch {
      isCoarsePointer = false;
    }
  }

  return {
    search,
    userAgent,
    innerWidth,
    innerHeight,
    maxTouchPoints,
    hardwareConcurrency,
    isCoarsePointer,
  };
}

export function detectClientPlatform(envOverride) {
  const env = readEnv(envOverride);
  const ua = env.userAgent || '';
  const minSide = Math.min(env.innerWidth, env.innerHeight);
  const isIPad = IPAD_UA_RE.test(ua) || (env.maxTouchPoints > 1 && MACINTOSH_UA_RE.test(ua));
  const isAndroidTablet = !isIPad && ANDROID_UA_RE.test(ua) && !/Mobile/i.test(ua) && minSide >= 600;
  const isTablet = isIPad || isAndroidTablet;
  const isPhone =
    !isTablet &&
    (PHONE_UA_RE.test(ua) ||
      ANDROID_UA_RE.test(ua) ||
      minSide <= 520 ||
      (env.maxTouchPoints > 0 && env.innerWidth <= 900));
  const isCoarseTouch = Boolean(env.isCoarsePointer && env.maxTouchPoints > 0);
  const isMobile = isPhone || isTablet || isCoarseTouch;
  return {
    isIPad,
    isAndroidTablet,
    isTablet,
    isPhone,
    isCoarseTouch,
    isMobile,
  };
}

function resolveStorage(storageOverride) {
  if (storageOverride && typeof storageOverride.getItem === 'function') {
    return storageOverride;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage;
    }
  } catch {
    // ignore SecurityError in private mode / sandboxed iframes
  }
  return null;
}

export function loadRenderPrefs(storageOverride = null) {
  const defaults = {
    qualityChosen: false,
    shadowsChosen: false,
    shadows: false,
    postFxChosen: false,
    postFx: false,
  };
  const store = resolveStorage(storageOverride);
  if (!store) return defaults;
  try {
    const raw = store.getItem(RENDER_PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      qualityChosen: Boolean(parsed.qualityChosen),
      shadowsChosen: parsed.shadowsChosen === true,
      shadows: Boolean(parsed.shadows),
      postFxChosen: parsed.postFxChosen === true,
      postFx: Boolean(parsed.postFx),
    };
  } catch {
    return defaults;
  }
}

export function saveRenderPrefs(patch = {}, storageOverride = null) {
  const cur = loadRenderPrefs(storageOverride);
  const next = {
    qualityChosen: typeof patch.qualityChosen === 'boolean' ? patch.qualityChosen : cur.qualityChosen,
    shadowsChosen: typeof patch.shadowsChosen === 'boolean' ? patch.shadowsChosen : cur.shadowsChosen,
    shadows: typeof patch.shadows === 'boolean' ? patch.shadows : cur.shadows,
    postFxChosen: typeof patch.postFxChosen === 'boolean' ? patch.postFxChosen : cur.postFxChosen,
    postFx: typeof patch.postFx === 'boolean' ? patch.postFx : cur.postFx,
  };
  const store = resolveStorage(storageOverride);
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(RENDER_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore QuotaExceededError / private mode write errors
    }
  }
  return next;
}

function resolveHardwareCores(hardwareConcurrency) {
  if (Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0) {
    return hardwareConcurrency;
  }
  if (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency) && navigator.hardwareConcurrency > 0) {
    return navigator.hardwareConcurrency;
  }
  return 8;
}

function readEffectiveSearch(searchOverride) {
  if (typeof searchOverride === 'string') return searchOverride;
  try {
    if (typeof window !== 'undefined' && window.location && typeof window.location.search === 'string') {
      return window.location.search;
    }
    if (typeof location !== 'undefined' && typeof location.search === 'string') {
      return location.search;
    }
  } catch {
    // ignore location access errors
  }
  return '';
}

/**
 * 读取仅用于当次会话诊断 A/B 调试的 URL 查询参数（严禁写入 localStorage 覆盖用户持久化偏好）：
 * - `?noshadow=1`（或 `true`）：当次强制关闭太阳阴影；
 * - `?dpr=<num>`：覆盖当前档位 maxDpr（安全钳制至 0.75..2.0）。
 */
export function readUrlRenderOverrides(searchOverride) {
  const search = readEffectiveSearch(searchOverride);
  if (!search) return { noShadow: false, dpr: null };
  try {
    const params = new URLSearchParams(search);
    const rawNoShadow = (params.get('noshadow') || '').trim().toLowerCase();
    const noShadow = rawNoShadow === '1' || rawNoShadow === 'true' || rawNoShadow === 'yes';
    let dpr = null;
    const rawDpr = params.get('dpr');
    if (rawDpr !== null && rawDpr.trim() !== '') {
      const parsed = Number.parseFloat(rawDpr);
      if (Number.isFinite(parsed) && parsed > 0) {
        dpr = Number(Math.max(0.75, Math.min(2.0, parsed)).toFixed(2));
      }
    }
    return { noShadow, dpr };
  } catch {
    return { noShadow: false, dpr: null };
  }
}

/**
 * 结合设备类型、CPU 核数与当次诊断 URL 参数计算有效画质配置（PC 桌面端 100% 透传原档位；
 * 手机端切 balanced/high 时施加安全 Composer RT 封顶 <=1440px / MSAA=0 / 关平面水面倒影防 OOM；
 * 超低核 <=2 核设备自动收紧 mobile DPR 至 1.25 并默认关闭太阳阴影）。
 */
export function resolveEffectiveQualityProfile(
  baseProfile,
  {
    isPhone = false,
    isTablet = false,
    hardwareConcurrency = null,
    mobileAdaptiveLevel = 0,
    search,
  } = {}
) {
  const p = baseProfile || QUALITY_PROFILES.high;
  const hwCores = resolveHardwareCores(hardwareConcurrency);
  const isLowCore = hwCores > 0 && hwCores <= 2;
  const urlOverrides = readUrlRenderOverrides(search);

  let resolved = p;
  if (p.id === 'mobile') {
    let maxDpr = Number.isFinite(p.maxDpr) ? p.maxDpr : 1.0;
    let shadowsEnabled = p.shadowsEnabled !== false;
    if (isLowCore) {
      maxDpr = Math.min(maxDpr, 0.9);
      shadowsEnabled = false;
    }
    // 4 级保护性自适应 DPR（1.25 -> 1.15 -> 1.05 -> 1.0），仅在连续 5s < 24 FPS 时平滑步降；第 3 级才关闭非用户显式开启的阴影
    if (mobileAdaptiveLevel === 1) {
      maxDpr = Math.min(maxDpr, 0.9);
    } else if (mobileAdaptiveLevel === 2) {
      maxDpr = Math.min(maxDpr, 0.82);
    } else if (mobileAdaptiveLevel >= 3) {
      maxDpr = Math.min(maxDpr, 0.75);
      shadowsEnabled = false;
    }
    if (
      maxDpr !== p.maxDpr ||
      shadowsEnabled !== (p.shadowsEnabled !== false) ||
      isPhone
    ) {
      resolved = {
        ...p,
        maxDpr,
        shadowsEnabled,
        composerMaxWidth: Math.min(p.composerMaxWidth || 1280, 1280),
        composerMaxHeight: Math.min(p.composerMaxHeight || 1280, 1280),
        composerMsaaSamples: 0,
        waterReflectionEnabled: false,
      };
    }
  } else if (isPhone) {
    resolved = {
      ...p,
      maxDpr: isLowCore ? Math.min(p.maxDpr, 1.25) : p.maxDpr,
      composerMaxWidth: Math.min(p.composerMaxWidth || 1440, 1440),
      composerMaxHeight: Math.min(p.composerMaxHeight || 1440, 1440),
      composerMsaaSamples: 0,
      waterReflectionEnabled: false,
      shadowMapSize: Math.min(p.shadowMapSize || 1024, 1024),
    };
  } else if (isTablet && p.id === 'balanced') {
    resolved = {
      ...p,
      maxDpr: Math.min(p.maxDpr, 1.2),
      composerMaxWidth: Math.min(p.composerMaxWidth || 1920, 1600),
      composerMaxHeight: Math.min(p.composerMaxHeight || 1080, 1080),
      shadowMapSize: Math.min(p.shadowMapSize || 1024, 1024),
    };
  }

  if (urlOverrides.dpr !== null || urlOverrides.noShadow) {
    return {
      ...resolved,
      ...(urlOverrides.dpr !== null ? { maxDpr: urlOverrides.dpr } : {}),
      ...(urlOverrides.noShadow ? { shadowsEnabled: false } : {}),
    };
  }

  return resolved;
}

export function resolveEffectiveShadowsEnabled({
  tier = 'high',
  profile = null,
  isMobileDevice = false,
  hardwareConcurrency = null,
  prefs = null,
  search,
} = {}) {
  // 诊断参数 ?noshadow=1 优先关闭当次阴影（绝不覆写 localStorage 持久化偏好）
  if (readUrlRenderOverrides(search).noShadow) {
    return false;
  }
  // 用户显式开关过日光阴影时，始终严格尊重用户选择，切换画质档位绝不静默改回
  if (prefs && prefs.shadowsChosen === true) {
    return Boolean(prefs.shadows);
  }
  const hwCores = resolveHardwareCores(hardwareConcurrency);
  if (isMobileDevice && hwCores > 0 && hwCores <= 2) {
    return false;
  }
  if (profile && typeof profile.shadowsEnabled === 'boolean') {
    return profile.shadowsEnabled;
  }
  const base = QUALITY_PROFILES[tier] || QUALITY_PROFILES.high;
  return base.shadowsEnabled !== false;
}

export function isIPadEnvironment(envOverride) {
  return detectClientPlatform(envOverride).isIPad;
}

export function isTabletEnvironment(envOverride) {
  return detectClientPlatform(envOverride).isTablet;
}

export function isMobileEnvironment(envOverride) {
  return detectClientPlatform(envOverride).isMobile;
}

function readUrlQualityOverride(env) {
  if (!env || !env.search) return null;
  try {
    const params = new URLSearchParams(env.search);
    const override = parseQualityTier(params.get('quality'));
    if (VALID_TIERS.has(override)) {
      return override;
    }
  } catch {
    // ignore malformed query string
  }
  return null;
}

export function detectQualityTier(envOverride) {
  const env = readEnv(envOverride);

  // 1. URL query ?quality=mobile|balanced|high 优先覆盖（便于调试与验收）
  const urlOverride = readUrlQualityOverride(env);
  if (urlOverride) {
    return urlOverride;
  }

  // 2. 平板 / iPadOS（含桌面 UA 伪装的 maxTouchPoints > 1 && Macintosh）默认 balanced 档，防 Jetsam OOM 且兼顾清晰度
  const platform = detectClientPlatform(env);
  if (platform.isTablet) {
    return 'balanced';
  }

  // 3. 手机 / 微信 H5 / 小屏触控设备默认 mobile 档
  if (platform.isPhone || platform.isMobile) {
    return 'mobile';
  }

  // 4. 低核心桌面/轻薄本
  if (env.hardwareConcurrency > 0 && env.hardwareConcurrency <= 4) {
    return 'balanced';
  }

  // 5. PC 桌面默认 high 档，100% 保留原有极致画质
  return 'high';
}

/* ============================================================================
 * 瓦片扫描：精准发现 BuildingTile_tx_tz 与 Urban *_Tile_tx_tz（跳过 InstancedMesh 树桶）
 * ============================================================================ */

function isInstancedNode(obj) {
  if (!obj) return false;
  if (obj.isInstancedMesh) return true;
  if (typeof obj.name === 'string' && (obj.name.endsWith('_Instanced') || obj.name.includes('_Inst_'))) {
    return true;
  }
  return false;
}

function hasDirectNonInstancedRenderables(obj) {
  if (!obj || !Array.isArray(obj.children)) return false;
  for (let i = 0; i < obj.children.length; i++) {
    const ch = obj.children[i];
    if (!ch || ch.isInstancedMesh) continue;
    if ((ch.isMesh || ch.isLineSegments || ch.isLine) && ch.geometry) {
      return true;
    }
  }
  return false;
}

const _tmpBox = new THREE.Box3();
const _tmpCenter = new THREE.Vector3();
const _tmpSize = new THREE.Vector3();
const _tmpSphere = new THREE.Sphere();

function hasEmissiveGlowMaterial(obj) {
  if (!obj || !obj.isMesh || !obj.material) return false;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  for (let i = 0; i < mats.length; i++) {
    const m = mats[i];
    if (!m) continue;
    if (m.isShaderMaterial || m.blending === THREE.AdditiveBlending) return true;
    if (m.emissive && m.emissiveIntensity > 0.12) {
      if (m.emissive.r + m.emissive.g + m.emissive.b > 0.08) return true;
    }
  }
  return false;
}

function getMeshTriCount(obj) {
  const geo = obj && obj.geometry;
  if (!geo) return 0;
  let tris = 0;
  if (geo.index) tris = geo.index.count / 3;
  else if (geo.attributes && geo.attributes.position) tris = geo.attributes.position.count / 3;
  if (obj.isInstancedMesh) tris *= obj.count || 0;
  return tris;
}

function computeObjectWorldSphere(obj) {
  if (!obj) return null;
  const packBox = (box) => {
    if (!box || box.isEmpty()) return null;
    box.getBoundingSphere(_tmpSphere);
    box.getSize(_tmpSize);
    if (!Number.isFinite(_tmpSphere.radius) || _tmpSphere.radius <= 0) return null;
    return {
      cx: _tmpSphere.center.x,
      cy: _tmpSphere.center.y,
      cz: _tmpSphere.center.z,
      r: _tmpSphere.radius,
      minX: box.min.x,
      minY: box.min.y,
      minZ: box.min.z,
      maxX: box.max.x,
      maxY: box.max.y,
      maxZ: box.max.z,
      sizeY: _tmpSize.y,
      topY: box.max.y,
      maxDim: Math.max(_tmpSize.x, _tmpSize.y, _tmpSize.z),
    };
  };
  const wb = obj.userData && obj.userData.worldBox;
  if (wb && !wb.isEmpty()) {
    return packBox(wb);
  }
  if (obj.isInstancedMesh && obj.geometry) {
    if (!obj.boundingBox) obj.computeBoundingBox();
    if (obj.boundingBox && !obj.boundingBox.isEmpty()) {
      _tmpBox.copy(obj.boundingBox);
      if (!obj.matrixWorld.equals(IDENTITY_MATRIX)) {
        _tmpBox.applyMatrix4(obj.matrixWorld);
      }
      return packBox(_tmpBox);
    }
    return null;
  }
  if ((obj.isMesh || obj.isLineSegments || obj.isLine) && obj.geometry) {
    const geo = obj.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (!geo.boundingBox || geo.boundingBox.isEmpty()) return null;
    _tmpBox.copy(geo.boundingBox);
    if (!obj.matrixWorld.equals(IDENTITY_MATRIX)) {
      _tmpBox.applyMatrix4(obj.matrixWorld);
    }
    return packBox(_tmpBox);
  }
  // Group / container fallback
  _tmpBox.setFromObject(obj);
  return packBox(_tmpBox);
}

function createWorldCullRegistrars(
  outItems,
  outShadowItems,
  seenSet,
  shadowSeenSet,
  outMobileItems = null,
  mobileSeenSet = null,
  outMobileShadowItems = null,
  mobileShadowSeenSet = null
) {
  const pushMobileItem = (obj, sp, mobileMaxDist, aerialMaxDist = Infinity, daytimeOnlyMobile = false) => {
    if (!outMobileItems || !mobileSeenSet || !obj || !sp || mobileSeenSet.has(obj)) return;
    if (!Number.isFinite(mobileMaxDist) && !Number.isFinite(aerialMaxDist)) return;
    mobileSeenSet.add(obj);
    outMobileItems.push({
      obj,
      minX: sp.minX,
      minY: sp.minY,
      minZ: sp.minZ,
      maxX: sp.maxX,
      maxY: sp.maxY,
      maxZ: sp.maxZ,
      mobileMaxDist,
      aerialMaxDist,
      daytimeOnlyMobile,
      wantHide: false,
      hiddenByMobile: false,
    });
  };

  const pushMobileShadowItem = (obj, sp) => {
    if (!outMobileShadowItems || !mobileShadowSeenSet || !obj || !obj.isMesh || !obj.castShadow || !sp) return;
    if (mobileShadowSeenSet.has(obj)) return;
    mobileShadowSeenSet.add(obj);
    const sName = typeof obj.name === 'string' ? obj.name : '';
    const isTinyProp = sp.maxDim < 8 && sp.sizeY < 6;
    const isFlatOrHugeTrunkShadow =
      /^(?:RaisedSidewalks3D|RoadCurbs3D|RoadMarkings|RoadEmbankment|PedestrianFootways)/i.test(sName) ||
      (/trunk/i.test(sName) && obj.isInstancedMesh && sp.maxDim > 180) ||
      (obj.isInstancedMesh && /_Inst_canopy/i.test(sName) && sp.maxDim > 260);
    outMobileShadowItems.push({
      obj,
      minX: sp.minX,
      minY: sp.minY,
      minZ: sp.minZ,
      maxX: sp.maxX,
      maxY: sp.maxY,
      maxZ: sp.maxZ,
      maxShadowDist: isFlatOrHugeTrunkShadow
        ? -1
        : isTinyProp
          ? MOBILE_SHADOW_TINY_PROP_DIST
          : MOBILE_SHADOW_CULL_DIST,
      origCastShadow: true,
      wantHideShadow: false,
      shadowHiddenByMobile: false,
    });
  };

  const pushItem = (
    obj,
    sp,
    maxDist,
    hilltopMaxDist,
    aerialMaxDist,
    scaleByTier = true,
    elevatedMaxDist = null,
    hideOnMobile = false,
    mobileMaxDist = null
  ) => {
    if (!obj || !sp || seenSet.has(obj)) return;
    seenSet.add(obj);
    outItems.push({
      obj,
      cx: sp.cx,
      cy: sp.cy,
      cz: sp.cz,
      r: sp.r,
      minX: sp.minX,
      minY: sp.minY,
      minZ: sp.minZ,
      maxX: sp.maxX,
      maxY: sp.maxY,
      maxZ: sp.maxZ,
      maxDist,
      elevatedMaxDist: elevatedMaxDist !== null ? elevatedMaxDist : maxDist,
      hilltopMaxDist,
      aerialMaxDist,
      scaleByTier,
      hideOnMobile,
      mobileMaxDist: Number.isFinite(mobileMaxDist) ? mobileMaxDist : null,
      culledByPerf: false,
    });
  };

  const pushShadowItem = (obj, sp) => {
    if (!obj || !obj.isMesh || !obj.castShadow || !sp || shadowSeenSet.has(obj)) return;
    if (obj.userData && obj.userData._detailTilerVisManaged) return;
    shadowSeenSet.add(obj);
    outShadowItems.push({
      obj,
      minX: sp.minX,
      minY: sp.minY,
      minZ: sp.minZ,
      maxX: sp.maxX,
      maxY: sp.maxY,
      maxZ: sp.maxZ,
      origCastShadow: true,
      culledByPerf: false,
    });
  };

  return {
    pushMobileItem,
    pushMobileShadowItem,
    pushItem,
    pushShadowItem,
    hasMobile: Boolean(outMobileItems),
  };
}

function registerLandmarkSubtree(root, reg, topLmNameOverride = '', registerTopGroupCull = false) {
  if (!root) return;
  root.updateMatrixWorld(true);
  const { pushMobileItem, pushMobileShadowItem, pushItem, pushShadowItem, hasMobile } = reg;
  const walkLm = (node, insideWaterfrontKeep = false, topLmName = '') => {
    if (!node) return;
    const name = typeof node.name === 'string' ? node.name : '';
    if (name === 'PlayerApartmentBuildingLayer') return;
    const nextTopLm = topLmName || name;
    const nextKeep = insideWaterfrontKeep || LANDMARK_WATERFRONT_KEEP_RE.test(name);

    if (node.isLineSegments && node.geometry) {
      const sp = computeObjectWorldSphere(node);
      if (sp) {
        pushMobileItem(node, sp, 260, 750);
        if (!(node.userData && node.userData._detailTilerVisManaged)) {
          pushItem(node, sp, 520, 750, 950, true, 640, false);
        }
      }
      return;
    }

    if (node.isMesh && node.geometry) {
      const sp = computeObjectWorldSphere(node);
      if (!sp) return;
      if (node.castShadow) {
        pushShadowItem(node, sp);
        pushMobileShadowItem(node, sp);
      }

      if (hasMobile) {
        const tris = getMeshTriCount(node);
        const isCoreLm = MOBILE_CORE_LANDMARK_RE.test(nextTopLm);
        const isFengqing = nextTopLm === 'FengqingPortLandmark';
        const isHillLm = /Maanshan|Yaobu/i.test(nextTopLm);
        const isStaticMerged = /^StaticMerged/i.test(name);
        const isFoliage = MOBILE_LANDMARK_FOLIAGE_RE.test(name);
        const isFineByName =
          MOBILE_LANDMARK_FINE_RE.test(name) ||
          (isHillLm && /ScenicWall|RetainingWall|Wall|Gazebo|Pavilion/i.test(name));
        const isFineBySize = sp.maxDim < 8 || sp.sizeY < 5.5;
        const isUnderwaterLight = /UnderwaterLight/i.test(name) && sp.sizeY <= 1.5;
        const isTrueSkylineHero =
          !isFoliage &&
          !isFineByName &&
          ((sp.sizeY >= 120 && !isHillLm) ||
            (!isStaticMerged && MOBILE_LANDMARK_SKYLINE_HERO_RE.test(name) && sp.sizeY >= 24) ||
            (!isStaticMerged && /DiwangCompanion/i.test(name) && sp.sizeY >= 80));

        if (isUnderwaterLight) {
          pushMobileItem(node, sp, 45, 220);
        } else if (isFoliage) {
          if (/trunk|branch/i.test(name)) {
            pushMobileItem(node, sp, isFengqing ? 100 : 160, 650);
          } else if (tris >= 20000) {
            pushMobileItem(node, sp, 220, 1200);
          } else {
            pushMobileItem(node, sp, isFengqing ? 160 : 220, 1400);
          }
        } else if (isTrueSkylineHero) {
          pushMobileItem(node, sp, isCoreLm ? 2600 : 1800, Infinity);
        } else if (isFineByName || isFineBySize) {
          const fineDist = isFengqing
            ? (sp.maxDim < 4 && sp.sizeY < 2.5 ? 75 : 110)
            : (sp.maxDim >= 6 && sp.sizeY >= 3.5 ? 190 : 160);
          pushMobileItem(node, sp, fineDist, 950);
        } else if (isStaticMerged && !isFengqing) {
          const mergedDist = isHillLm ? 260 : (tris > 10000 ? 180 : 250);
          pushMobileItem(node, sp, mergedDist, 1600);
        } else {
          const midDist = isFengqing ? 220 : (tris > 8000 ? 220 : 280);
          pushMobileItem(node, sp, midDist, 1600);
        }
      }

      if (FOREST_TRUNK_NAME_RE.test(name)) {
        pushItem(node, sp, 380, 460, 900, true);
        return;
      }
      if (node.userData && node.userData._detailTilerVisManaged) return;

      if (
        sp.sizeY <= 2.2 &&
        sp.topY <= 6.5 &&
        !/beacon|fountain|tower|bridge|river|water|sky|whale|otherworld/i.test(name)
      ) {
        pushItem(node, sp, 680, 900, 1200, true, 820, false);
        return;
      }

      if (DETAIL_CULL_KEEP_SKYLINE_RE.test(name) || hasEmissiveGlowMaterial(node)) return;

      if (sp.r < 22 && sp.maxDim < 28) {
        const baseDist = Math.min(980, Math.max(240, sp.r * 48));
        pushItem(node, sp, baseDist, Math.min(1200, baseDist * 1.15), Math.max(1200, baseDist * 1.6), true);
      } else if (sp.sizeY < 11.5 && sp.topY < 11.0 && sp.r < 360 && !nextKeep) {
        pushItem(node, sp, 950, 1750, Infinity, true, 1450, false);
      } else if (sp.sizeY < 11.5 && sp.topY < 16.5 && sp.r < 180) {
        pushItem(node, sp, 900, 1350, Infinity, true, 1250, false);
      } else if (sp.sizeY < 16 && sp.topY < 22 && sp.r < 140) {
        pushItem(node, sp, 1250, 1750, Infinity, true, 1500, false);
      }
      return;
    }
    const ch = node.children;
    if (ch) {
      for (let i = 0; i < ch.length; i++) walkLm(ch[i], nextKeep, nextTopLm);
    }
  };
  walkLm(root, false, topLmNameOverride || (typeof root.name === 'string' ? root.name : ''));

  if (registerTopGroupCull && !root.isLight) {
    const lmName = typeof root.name === 'string' ? root.name : '';
    if (!MOBILE_SKIP_GROUP_CULL_LANDMARK_RE.test(lmName)) {
      const sp = computeObjectWorldSphere(root);
      if (sp) {
        const mobLimit = MOBILE_CORE_LANDMARK_RE.test(lmName) ? 2800 : 2400;
        pushItem(root, sp, Infinity, Infinity, Infinity, false, Infinity, false, mobLimit);
      }
    }
  }
}

function registerRoadUpgradeSubtree(node, reg, outRoadUpgradeZones = null) {
  if (!node) return;
  node.updateMatrixWorld(true);
  const { pushMobileItem, pushMobileShadowItem, pushItem, pushShadowItem, hasMobile } = reg;
  const detailMeshes = outRoadUpgradeZones ? [] : null;
  const zoneBox = outRoadUpgradeZones ? new THREE.Box3() : null;
  let hasComputedBox = false;
  const explicitBounds = node.userData && node.userData.zoneCullBounds;
  const hasExplicitBounds = Boolean(
    explicitBounds &&
      Number.isFinite(explicitBounds.minX) &&
      Number.isFinite(explicitBounds.maxX) &&
      Number.isFinite(explicitBounds.minZ) &&
      Number.isFinite(explicitBounds.maxZ)
  );

  node.traverse((sub) => {
    if (!sub || !sub.isMesh || !sub.geometry) return;
    const sName = typeof sub.name === 'string' ? sub.name : '';
    if (detailMeshes && (sub.userData?.cullDetail === true || ROAD_UPGRADE_DETAIL_RE.test(sName))) {
      detailMeshes.push(sub);
    }
    if (zoneBox && !hasExplicitBounds) {
      const geo = sub.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
        _tmpBox.copy(geo.boundingBox);
        if (!sub.matrixWorld.equals(IDENTITY_MATRIX)) {
          _tmpBox.applyMatrix4(sub.matrixWorld);
        }
        zoneBox.union(_tmpBox);
        hasComputedBox = true;
      }
    }
    const sp = computeObjectWorldSphere(sub);
    if (!sp) return;
    if (sub.castShadow) {
      pushShadowItem(sub, sp);
      pushMobileShadowItem(sub, sp);
    }
    if (hasMobile) {
      if (ROAD_UPGRADE_TRUNK_RE.test(sName) || sub.userData?.cullDetail === true || ROAD_UPGRADE_DETAIL_RE.test(sName)) {
        pushMobileItem(sub, sp, 300, 1000);
      } else if (ROAD_UPGRADE_STRUCT_RE.test(sName) || ROAD_UPGRADE_CROWN_RE.test(sName)) {
        pushMobileItem(sub, sp, 420, 1400);
      } else {
        pushMobileItem(sub, sp, 360, 1200);
      }
    }
    if (sub.userData && sub.userData._detailTilerVisManaged) return;
    if (hasEmissiveGlowMaterial(sub) || /LampGlow|Glow/i.test(sName)) return;
    if (ROAD_UPGRADE_TRUNK_RE.test(sName)) {
      pushItem(sub, sp, 580, 750, 1100, true, 650, false);
    } else if (ROAD_UPGRADE_CROWN_RE.test(sName)) {
      pushItem(sub, sp, 1350, 1750, Infinity, true, 1500, false);
    } else if (sub.userData?.cullDetail === true || ROAD_UPGRADE_DETAIL_RE.test(sName)) {
      pushItem(sub, sp, 900, 1200, 2200, true, 1100, false);
    } else if (ROAD_UPGRADE_STRUCT_RE.test(sName)) {
      pushItem(sub, sp, 1100, 1500, Infinity, true, 1350, false);
    }
  });

  if (outRoadUpgradeZones && detailMeshes && detailMeshes.length > 0 && (hasExplicitBounds || (hasComputedBox && !zoneBox.isEmpty()))) {
    const gName = node.name || 'RoadUpgradeGroup';
    let dup = false;
    for (let i = 0; i < outRoadUpgradeZones.length; i++) {
      if (outRoadUpgradeZones[i].group === node || outRoadUpgradeZones[i].name === gName) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      outRoadUpgradeZones.push({
        name: gName,
        group: node,
        minX: hasExplicitBounds ? explicitBounds.minX : zoneBox.min.x,
        maxX: hasExplicitBounds ? explicitBounds.maxX : zoneBox.max.x,
        minZ: hasExplicitBounds ? explicitBounds.minZ : zoneBox.min.z,
        maxZ: hasExplicitBounds ? explicitBounds.maxZ : zoneBox.max.z,
        detailMeshes,
        visible: true,
      });
    }
  }
}

function registerRoadSingleNode(node, reg) {
  if (!node) return;
  const { pushMobileItem, pushMobileShadowItem, pushItem, hasMobile } = reg;
  const name = typeof node.name === 'string' ? node.name : '';

  if (name === 'RoadCurbCreaseLines' || node.isLineSegments || node.userData?.isRoadCurbCreaseTile) {
    if (node.isLineSegments && node.geometry) {
      const sp = computeObjectWorldSphere(node);
      if (sp) {
        const isTile = Boolean(node.userData?.isRoadCurbCreaseTile || /_Tile_/.test(name));
        pushItem(node, sp, isTile ? 260 : 280, isTile ? 200 : 220, 0, true, isTile ? 220 : 240, !isTile);
      }
    } else if (Array.isArray(node.children)) {
      for (let k = 0; k < node.children.length; k++) {
        const tl = node.children[k];
        if (!tl || !tl.geometry) continue;
        const sp = computeObjectWorldSphere(tl);
        if (sp) pushItem(tl, sp, 260, 200, 0, true, 220, false);
      }
    }
    return;
  }

  if (!node.isMesh || !node.geometry) return;
  const sp = computeObjectWorldSphere(node);
  if (!sp) return;
  if (node.castShadow) {
    pushMobileShadowItem(node, sp);
  }
  if (hasMobile) {
    if (/^RoadMarkings/i.test(name)) {
      pushMobileItem(node, sp, 180, 700);
    } else if (/^(?:RoadCurbs3D|RoadEmbankmentWalls|DrainageGrates)/i.test(name)) {
      pushMobileItem(node, sp, 200, 700);
    } else if (/^(?:RaisedSidewalks3D|PedestrianFootways|Guardrail)/i.test(name)) {
      pushMobileItem(node, sp, 280, 1100);
    } else if (/^(?:MajorRoadCarriageway|MinorRoadCarriageway)/i.test(name)) {
      pushMobileItem(node, sp, 520, Infinity);
    } else if (/^BridgeHeadApproach/i.test(name)) {
      pushMobileItem(node, sp, 950, Infinity);
    }
  }
  if (node.userData && node.userData._detailTilerVisManaged) return;
  if (!MAJOR_ROAD_TILE_RE.test(name)) return;
  const tris = getMeshTriCount(node);
  if (sp.r < 45 && tris < 400) {
    const baseDist = Math.min(1500, Math.max(650, sp.r * 42));
    pushItem(node, sp, baseDist, Math.min(2000, baseDist * 1.3), Infinity, false);
  } else {
    pushItem(node, sp, 2000, 3000, Infinity, false);
  }
}

function registerSchoolsSubtree(schoolsRoot, reg) {
  if (!schoolsRoot) return;
  schoolsRoot.updateMatrixWorld(true);
  const { pushMobileShadowItem, pushItem, pushShadowItem } = reg;
  const sch = schoolsRoot.children;
  if (!sch || sch.length === 0) return;
  for (let i = 0; i < sch.length; i++) {
    const campus = sch[i];
    if (!campus || campus.isLight || /Interior|Classroom/i.test(campus.name || '')) continue;
    const sp = computeObjectWorldSphere(campus);
    if (sp) {
      if (sp.r < 320) {
        pushItem(campus, sp, 1150, 1700, Infinity, true, 1300, false, 1350);
      } else {
        pushItem(campus, sp, Infinity, Infinity, Infinity, false, Infinity, false, 1350);
      }
    }
    campus.traverse((sub) => {
      if (!sub || sub === campus || !sub.geometry) return;
      const sName = typeof sub.name === 'string' ? sub.name : '';
      if (sub.isLineSegments) {
        const ssp = computeObjectWorldSphere(sub);
        if (ssp) pushItem(sub, ssp, 420, 580, 900, true);
        return;
      }
      if (!sub.isMesh) return;
      const ssp = computeObjectWorldSphere(sub);
      if (!ssp) return;
      if (sub.castShadow) {
        pushShadowItem(sub, ssp);
        pushMobileShadowItem(sub, ssp);
      }
      if (hasEmissiveGlowMaterial(sub)) return;
      if (ssp.sizeY < 7.5 && SCHOOL_DETAIL_CULL_RE.test(sName)) {
        pushItem(sub, ssp, 460, 650, 1100, true);
      }
    });
  }
}

function collectWorldDetailCullItems(
  scene,
  outItems,
  outShadowItems,
  seenSet,
  shadowSeenSet,
  outMobileItems = null,
  mobileSeenSet = null,
  outMobileShadowItems = null,
  mobileShadowSeenSet = null,
  allowMobileSplits = false
) {
  if (!scene || typeof scene.getObjectByName !== 'function') return;
  const reg = createWorldCullRegistrars(
    outItems,
    outShadowItems,
    seenSet,
    shadowSeenSet,
    outMobileItems,
    mobileSeenSet,
    outMobileShadowItems,
    mobileShadowSeenSet
  );
  const { pushMobileItem, pushMobileShadowItem, pushItem, pushShadowItem } = reg;

  // 1. LandmarksLayer：补齐高台/山顶微小道具、建筑描边线、远山树干与低矮隐蔽内街合批件（严禁触碰 1802 公寓与天际线主体）
  const landmarksLayer = scene.getObjectByName('LandmarksLayer');
  if (landmarksLayer && !seenSet.has(landmarksLayer)) {
    seenSet.add(landmarksLayer);
    landmarksLayer.updateMatrixWorld(true);
    const topLmChildren = landmarksLayer.children;
    if (Array.isArray(topLmChildren)) {
      for (let i = 0; i < topLmChildren.length; i++) {
        const lmChild = topLmChildren[i];
        if (!lmChild || lmChild.isLight) continue;
        registerLandmarkSubtree(lmChild, reg, typeof lmChild.name === 'string' ? lmChild.name : '', true);
      }
    }
  }

  // 2. CrossRiverBridgesLayer：9 座大桥主拱/主梁/桥塔/拉索/夜灯常驻天际线；精准裁剪 0.75–4.4km 外亚像素栏杆/立柱/灯杆/描边线
  const bridgesLayer = scene.getObjectByName('CrossRiverBridgesLayer');
  if (bridgesLayer && !seenSet.has(bridgesLayer)) {
    seenSet.add(bridgesLayer);
    bridgesLayer.updateMatrixWorld(true);
    bridgesLayer.traverse((node) => {
      if (!node || !node.geometry) return;
      const name = typeof node.name === 'string' ? node.name : '';

      if (node.isLineSegments) {
        const sp = computeObjectWorldSphere(node);
        if (sp) {
          pushMobileItem(node, sp, 280, 900);
          if (!(node.userData && node.userData._detailTilerVisManaged)) {
            pushItem(node, sp, 700, 950, 1500, true, 850, false);
          }
        }
        return;
      }
      if (!node.isMesh) return;
      const sp = computeObjectWorldSphere(node);
      if (!sp) return;
      if (node.castShadow) {
        pushShadowItem(node, sp);
        pushMobileShadowItem(node, sp);
      }

      // 移动端专属跨江大桥分层：仅高耸主拱/桥塔/拉索/主桁架保留 1800m（>20k 远距钢桁 1100m），次级桥面/引桥/桥墩 360m，栏杆/伸缩缝/饰件 240m
      if (outMobileItems) {
        const tris = getMeshTriCount(node);
        const isFineBridgeDetail =
          BRIDGE_DETAIL_CULL_RE.test(name) ||
          /(?:Sidewalk|Walkway|Lamp|Light|Glow|Stripe|Marking|Sign|Plaque|Medallion|ExpansionJoint|Hanger|Bracing|Median|Cap)/i.test(name);
        const isMainBridgeHero =
          !isFineBridgeDetail &&
          (sp.sizeY >= 14 ||
            (/(?:Arch|Tower|Pylon|Cable|MainDeck|BridgeDeck|Truss|SteelTruss)/i.test(name) &&
              !/(?:Pier|Footing|Approach|Stair|Ramp|Abutment|Plinth|BoxGirder|DeckAsphalt)/i.test(name)));
        if (isMainBridgeHero) {
          pushMobileItem(node, sp, tris > 20000 ? 950 : 1500, Infinity);
        } else if (isFineBridgeDetail || (sp.maxDim < 22 && sp.sizeY < 8)) {
          pushMobileItem(node, sp, 180, 1100);
        } else {
          pushMobileItem(node, sp, 260, 1800);
        }
      }

      if (node.userData && node.userData._detailTilerVisManaged) return;
      if (hasEmissiveGlowMaterial(node)) return;

      // 优先识别明确次级栏杆/立柱/装饰件（修复 DeckRailingBars/DeckRailingPosts 因含 "Deck" 被主桥面正则误豁免的历史 Bug！）
      if (BRIDGE_DETAIL_CULL_RE.test(name) && !/(?:light|glow|neon|beacon|arch|tower|cable|pylon|truss|girder)/i.test(name)) {
        pushItem(node, sp, 750, 1150, 1800, true, 950, false);
        return;
      }

      if (DETAIL_CULL_KEEP_SKYLINE_RE.test(name)) return;
      if (sp.r < 16 && sp.maxDim < 22) {
        const baseDist = Math.min(820, Math.max(260, sp.r * 50));
        pushItem(node, sp, baseDist, Math.min(950, baseDist * 1.1), 1600, true);
      } else if (sp.sizeY < 3.8 && !BRIDGE_KEEP_SILHOUETTE_RE.test(name)) {
        pushItem(node, sp, 950, 1300, 2200, true, 1100, false);
      }
    });
  }

  // 3. RoadNetworkLayer：主干道远距碎片 + 400m 分块路缘描边线（RoadCurbCreaseLines）+ 5 大片区道路升级逐网格 AABB 距离/阴影裁剪
  const roadLayer = scene.getObjectByName('RoadNetworkLayer');
  if (roadLayer && !seenSet.has(roadLayer)) {
    seenSet.add(roadLayer);
    roadLayer.updateMatrixWorld(true);
    const rch = roadLayer.children;
    if (rch) {
      for (let i = 0; i < rch.length; i++) {
        const node = rch[i];
        if (!node) continue;
        const name = typeof node.name === 'string' ? node.name : '';
        if (ROAD_UPGRADE_GROUP_NAMES.includes(name)) {
          registerRoadUpgradeSubtree(node, reg, null);
          continue;
        }
        registerRoadSingleNode(node, reg);
      }
    }
  }

  // 4. UrbanDistrictsLayer：极小围墙帽/门岗/雨棚件 + 远距低矮铁艺围栏/庭院微件 + 远距阴影关闭
  const urbanLayer = scene.getObjectByName('UrbanDistrictsLayer');
  if (urbanLayer && !seenSet.has(urbanLayer)) {
    seenSet.add(urbanLayer);
    urbanLayer.updateMatrixWorld(true);
    urbanLayer.traverse((node) => {
      if (!node || !node.isMesh || !node.geometry) return;
      const sp = computeObjectWorldSphere(node);
      if (!sp) return;
      if (node.castShadow) {
        pushShadowItem(node, sp);
        pushMobileShadowItem(node, sp);
      }
      const name = typeof node.name === 'string' ? node.name : '';
      if (outMobileItems) {
        if (node.isInstancedMesh || /_Inst_/i.test(name)) {
          if (/canopy|crown|blossom|foliage|leaf/i.test(name)) {
            pushMobileItem(node, sp, 340, 1400);
          } else if (/trunk/i.test(name)) {
            pushMobileItem(node, sp, 220, 900);
          } else {
            pushMobileItem(node, sp, 200, 800);
          }
        } else if (sp.sizeY < 7.5 || sp.maxDim < 18) {
          pushMobileItem(node, sp, 260, 1000);
        }
      }
      if (node.userData && node.userData._detailTilerVisManaged) return;
      if (DETAIL_CULL_KEEP_SKYLINE_RE.test(name) || hasEmissiveGlowMaterial(node)) return;
      if (sp.r < 15 && sp.maxDim < 20) {
        const baseDist = Math.min(520, Math.max(220, sp.r * 45));
        pushItem(node, sp, baseDist, Math.min(680, baseDist * 1.15), 1200, true);
      } else if (sp.sizeY < 7.5 && sp.topY < 10.5 && URBAN_DETAIL_CULL_RE.test(name)) {
        pushItem(node, sp, 450, 650, 1200, true, 540, false);
      }
    });
  }

  // 5. ViaductAndCreekBridgeLayer：裁剪 1.5–4.2km 外地平线后方高架标线/护栏/描边/立柱并关闭 160m+ 远距阴影（高空航拍全开）
  const viaductLayer = scene.getObjectByName('ViaductAndCreekBridgeLayer');
  if (viaductLayer && !seenSet.has(viaductLayer)) {
    seenSet.add(viaductLayer);
    viaductLayer.updateMatrixWorld(true);
    viaductLayer.traverse((node) => {
      if (!node || !node.geometry) return;
      const name = typeof node.name === 'string' ? node.name : '';
      if (node.isLineSegments) {
        const sp = computeObjectWorldSphere(node);
        if (sp) pushItem(node, sp, 450, 550, 0, true, 500, true);
        return;
      }
      if (!node.isMesh) return;
      const sp = computeObjectWorldSphere(node);
      if (!sp) return;
      if (node.castShadow) {
        pushShadowItem(node, sp);
        pushMobileShadowItem(node, sp);
      }
      if (outMobileItems) {
        if (/Markings/i.test(name)) {
          pushMobileItem(node, sp, 180, 900);
        } else if (/Parapet|OverheadVisual|PostsObstacle|Guardrail|Barrier/i.test(name)) {
          pushMobileItem(node, sp, 380, 1400);
        } else {
          pushMobileItem(node, sp, 680, Infinity);
        }
      }
      if (node.userData && node.userData._detailTilerVisManaged) return;
      if (hasEmissiveGlowMaterial(node)) return;
      if (/Markings/i.test(name)) {
        pushItem(node, sp, 650, 950, 1800, true, 780, false);
      } else if (/Parapet|OverheadVisual|PostsObstacle|Guardrail|Barrier/i.test(name)) {
        pushItem(node, sp, 1400, 1900, Infinity, true, 1600, false);
      } else if (/_Tile_/.test(name)) {
        pushItem(node, sp, 2200, 2800, Infinity, true, 2400, false);
      }
    });
  }

  // 6. 延迟挂载玩法与微场景系统（钓鱼台/套圈/随身演奏/金轴微地标/冲关赛道/测速门）
  for (let i = 0; i < LATE_PROP_GROUP_SPECS.length; i++) {
    const spec = LATE_PROP_GROUP_SPECS[i];
    const root = scene.getObjectByName(spec.name);
    if (!root || seenSet.has(root)) continue;
    seenSet.add(root);
    root.updateMatrixWorld(true);
    const mobDist = Number.isFinite(spec.mobileMaxDist) ? spec.mobileMaxDist : null;
    if (outMobileItems && mobDist !== null) {
      // 移动端逐叶子网格精确距离裁剪（穿透多层子 Group，确保 1.2km 冲关赛道/5 钓点/测速门仅绘制近身 180–260m）
      root.traverse((leaf) => {
        if (!leaf || (!leaf.isMesh && !leaf.isLineSegments) || !leaf.geometry) return;
        const lsp = computeObjectWorldSphere(leaf);
        if (!lsp) return;
        if (leaf.castShadow) pushMobileShadowItem(leaf, lsp);
        pushMobileItem(leaf, lsp, mobDist, spec.aerialMaxDist);
      });
    }
    if (!Number.isFinite(spec.maxDist)) continue;
    if (spec.childMode && root.children && root.children.length > 0) {
      for (let j = 0; j < root.children.length; j++) {
        const sub = root.children[j];
        if (!sub || sub.isLight) continue;
        const sp = computeObjectWorldSphere(sub);
        if (sp && sp.r < 260) {
          pushItem(sub, sp, spec.maxDist, spec.maxDist * 1.15, spec.aerialMaxDist, true);
        } else if (sub.children && sub.children.length > 0) {
          for (let k = 0; k < sub.children.length; k++) {
            const leaf = sub.children[k];
            if (!leaf || leaf.isLight) continue;
            const lsp = computeObjectWorldSphere(leaf);
            if (lsp && lsp.r < 260) {
              pushItem(leaf, lsp, spec.maxDist, spec.maxDist * 1.15, spec.aerialMaxDist, true);
            }
          }
        }
      }
    } else {
      const sp = computeObjectWorldSphere(root);
      if (sp) {
        pushItem(root, sp, spec.maxDist, spec.maxDist * 1.15, spec.aerialMaxDist, false);
      }
    }
  }

  // 7. SkyMonorailLayer：保留全城主轨道梁/霓虹灯带/桥墩/车站天际线；对非障碍装饰件 MonorailCatwalkBrackets 分块按距裁剪 + 远距阴影关闭
  const monorailLayer = scene.getObjectByName('SkyMonorailLayer');
  if (monorailLayer && !seenSet.has(monorailLayer)) {
    seenSet.add(monorailLayer);
    monorailLayer.updateMatrixWorld(true);
    const trackGroup = monorailLayer.getObjectByName('SkyMonorailTrack');
    if (trackGroup) {
      const bracketInst = trackGroup.getObjectByName('MonorailCatwalkBrackets');
      if (
        bracketInst &&
        bracketInst.isInstancedMesh &&
        bracketInst.userData?.obstacle !== true &&
        bracketInst.userData?.extraObstacle !== true
      ) {
        const bracketTiles = splitInstancedIntoTiles(bracketInst, 600, 64);
        for (let k = 0; k < bracketTiles.length; k++) {
          const bt = bracketTiles[k];
          bt.frustumCulled = true;
          const sp = computeObjectWorldSphere(bt);
          if (sp) {
            pushItem(bt, sp, 460, 620, 850, true, 520, false);
            pushMobileItem(bt, sp, 180, 850);
          }
        }
      }
      // 仅在移动端将非障碍物装饰桥墩帽（obstacle=false, 36.5k tris）空间切块按 260m 裁剪；PC 桌面 100% 保持单次 InstancedMesh
      if (allowMobileSplits) {
        const capitalInst = trackGroup.getObjectByName('MonorailPierCapitals');
        if (
          capitalInst &&
          capitalInst.isInstancedMesh &&
          capitalInst.userData?.obstacle !== true &&
          capitalInst.userData?.extraObstacle !== true
        ) {
          const capTiles = splitInstancedIntoTiles(capitalInst, 600, 64);
          for (let k = 0; k < capTiles.length; k++) {
            const ct = capTiles[k];
            ct.frustumCulled = true;
            const sp = computeObjectWorldSphere(ct);
            if (sp) {
              pushMobileItem(ct, sp, 260, 1200);
              if (ct.castShadow) pushMobileShadowItem(ct, sp);
            }
          }
        }
      }
      trackGroup.traverse((node) => {
        if (!node || !node.isMesh || !node.geometry) return;
        const nName = typeof node.name === 'string' ? node.name : '';
        const sp = computeObjectWorldSphere(node);
        if (!sp) return;
        if (node.castShadow) {
          pushShadowItem(node, sp);
          pushMobileShadowItem(node, sp);
        }
        if (outMobileItems) {
          if (/^MonorailTrack_Chunk_/i.test(nName)) {
            pushMobileItem(node, sp, 260, Infinity);
          } else if (/^MonorailNeon/i.test(nName)) {
            pushMobileItem(node, sp, 200, Infinity);
          } else if (/Catwalk|Bracket|Trim/i.test(nName)) {
            pushMobileItem(node, sp, 160, 850);
          }
        }
      });
    }
    const stationsGroup = monorailLayer.getObjectByName('SkyMonorailStations');
    if (stationsGroup) {
      stationsGroup.updateMatrixWorld(true);
      stationsGroup.traverse((node) => {
        if (!node || !node.isMesh || !node.geometry) return;
        const sp = computeObjectWorldSphere(node);
        if (!sp) return;
        if (node.castShadow) {
          pushShadowItem(node, sp);
          pushMobileShadowItem(node, sp);
        }
        const name = typeof node.name === 'string' ? node.name : '';
        if (outMobileItems) {
          const isMainStationPart =
            /Canopy|Platform|Deck|Hall|Main/i.test(name) || sp.sizeY >= 8 || sp.maxDim >= 20;
          pushMobileItem(node, sp, isMainStationPart ? 280 : 150, isMainStationPart ? Infinity : 950);
        }
        if (hasEmissiveGlowMaterial(node) || /Canopy|Platform|Deck/i.test(name)) return;
        if (/Guardrail|Sign|Bench|Furniture|Piers|Stair/i.test(name)) {
          if (sp.r < 32) {
            pushItem(node, sp, 620, 800, 1400, true);
          }
        }
      });
    }
  }

  // 7b. BauhiniaBlossomLayer（洋紫荆与滨江大树群：移动端收紧分块距离至 400m / 树干 300m，近处街景洋紫荆 100% 繁茂；PC 桌面零改动）
  const bauhiniaLayer = scene.getObjectByName('BauhiniaBlossomLayer');
  if (bauhiniaLayer && !seenSet.has(bauhiniaLayer)) {
    seenSet.add(bauhiniaLayer);
    bauhiniaLayer.updateMatrixWorld(true);
    bauhiniaLayer.traverse((node) => {
      if (!node || !node.isMesh || !node.geometry) return;
      const name = typeof node.name === 'string' ? node.name : '';
      if (name === 'BauhiniaFallingPetals') return;
      const sp = computeObjectWorldSphere(node);
      if (!sp) return;
      if (node.castShadow) pushMobileShadowItem(node, sp);
      if (outMobileItems) {
        if (/trunk/i.test(name)) {
          pushMobileItem(node, sp, 200, 900);
        } else {
          pushMobileItem(node, sp, 340, 1400);
        }
      }
    });
  }

  // 7c. ProceduralBuildingsLayer 移动端阴影投射者收紧（68m 外关闭 castShadow，桌面零改动）
  const bldgLayer = scene.getObjectByName('ProceduralBuildingsLayer');
  if (bldgLayer && outMobileShadowItems && !mobileShadowSeenSet.has(bldgLayer)) {
    mobileShadowSeenSet.add(bldgLayer);
    bldgLayer.updateMatrixWorld(true);
    bldgLayer.traverse((node) => {
      if (!node || !node.isMesh || !node.castShadow || !node.geometry) return;
      const sp = computeObjectWorldSphere(node);
      if (sp) pushMobileShadowItem(node, sp);
    });
  }

  // 7d. 移动端远郊独立地标（万象城 3.5km / 柳宗元雕像 2.5km）与日间夜灯层（白天 89k tris 零浪费，黄昏/夜晚自动 100% 恢复！）
  if (outMobileItems) {
    const mixcLayer = scene.getObjectByName('LiuzhouMixCLayer');
    if (mixcLayer && !mobileSeenSet.has(mixcLayer)) {
      mixcLayer.updateMatrixWorld(true);
      const msp = computeObjectWorldSphere(mixcLayer);
      if (msp) pushMobileItem(mixcLayer, msp, 1100, Infinity);
    }
    const lzyLayer = scene.getObjectByName('LiuZongyuanStatueLayer');
    if (lzyLayer && !mobileSeenSet.has(lzyLayer)) {
      lzyLayer.updateMatrixWorld(true);
      const lsp = computeObjectWorldSphere(lzyLayer);
      if (lsp) pushMobileItem(lzyLayer, lsp, 850, Infinity);
    }
    const pearlLayer = scene.getObjectByName('OrientalPearlTowerLayer');
    if (pearlLayer && !mobileSeenSet.has(pearlLayer)) {
      pearlLayer.updateMatrixWorld(true);
      const psp = computeObjectWorldSphere(pearlLayer);
      if (psp) pushMobileItem(pearlLayer, psp, 1200, Infinity);
    }
    const nightLightsLayer = scene.getObjectByName('LiuzhouNightLightsLayer');
    if (nightLightsLayer && !seenSet.has(nightLightsLayer)) {
      seenSet.add(nightLightsLayer);
      nightLightsLayer.updateMatrixWorld(true);
      nightLightsLayer.traverse((node) => {
        if (!node || (!node.isMesh && !node.isPoints && !node.isLineSegments) || !node.geometry) return;
        const nsp = computeObjectWorldSphere(node);
        if (nsp) pushMobileItem(node, nsp, -1, -1, true);
      });
    }
  }

  // 8. PublicSchoolsLayer（29 所中小学高校：主教学楼按 1150m 地面 / 1700m 山顶 / 航拍全开，围栏/小道具按 460m 裁剪）
  const schoolsLayer = scene.getObjectByName('PublicSchoolsLayer');
  if (schoolsLayer && !seenSet.has(schoolsLayer)) {
    seenSet.add(schoolsLayer);
    registerSchoolsSubtree(schoolsLayer, reg);
  }
}

function buildTileRecord(obj, kind) {
  obj.updateMatrixWorld(true);

  const box = new THREE.Box3();
  let foundGeometry = false;

  const accumulate = (node) => {
    if (!node || isInstancedNode(node)) return;
    if ((node.isMesh || node.isLineSegments || node.isLine) && node.geometry) {
      const geo = node.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
        _tmpBox.copy(geo.boundingBox);
        if (!node.matrixWorld.equals(IDENTITY_MATRIX)) {
          _tmpBox.applyMatrix4(node.matrixWorld);
        }
        box.union(_tmpBox);
        foundGeometry = true;
      }
      return;
    }
    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i++) {
        accumulate(node.children[i]);
      }
    }
  };

  accumulate(obj);
  if (!foundGeometry || box.isEmpty()) return null;

  box.getCenter(_tmpCenter);
  const halfW = (box.max.x - box.min.x) * 0.5;
  const halfD = (box.max.z - box.min.z) * 0.5;
  const radius2D = Math.hypot(halfW, halfD);

  const sphere = new THREE.Sphere();
  box.getBoundingSphere(sphere);
  const cullSphere = new THREE.Sphere(
    sphere.center.clone(),
    sphere.radius + FRUSTUM_SPHERE_MARGIN
  );

  const farLodMeshes = [];
  const nearDetailMeshes = [];
  const outlineLines = [];
  if (kind === 'building' && Array.isArray(obj.children)) {
    for (let i = 0; i < obj.children.length; i++) {
      const ch = obj.children[i];
      if (!ch || isInstancedNode(ch) || !ch.geometry) continue;
      const chName = typeof ch.name === 'string' ? ch.name : '';
      const ud = ch.userData || null;
      if (ch.isLineSegments && (ud?.isOutline === true || BUILDING_OUTLINE_RE.test(chName))) {
        if (ud?._detailTilerVisManaged !== true) {
          outlineLines.push(ch);
        }
        continue;
      }
      if (!ch.isMesh || ud?._detailTilerVisManaged === true) continue;
      const isFar =
        Boolean(ud && (ud.isBuildingFarLod === true || ud.farLod === true)) ||
        BUILDING_FAR_LOD_RE.test(chName);
      if (isFar) {
        farLodMeshes.push(ch);
      } else {
        nearDetailMeshes.push(ch);
      }
    }
  }

  return {
    obj,
    kind,
    name: obj.name || `${kind}_tile`,
    cx: _tmpCenter.x,
    cy: _tmpCenter.y,
    cz: _tmpCenter.z,
    minX: box.min.x,
    minY: box.min.y,
    minZ: box.min.z,
    maxX: box.max.x,
    maxY: box.max.y,
    maxZ: box.max.z,
    radius2D,
    sphere,
    cullSphere,
    box,
    visible: obj.visible !== false,
    farLodMeshes,
    nearDetailMeshes,
    outlineLines,
    hasUnmanagedFarLod: farLodMeshes.length > 0 && nearDetailMeshes.length > 0,
    usingFarLod: false,
    outlinesHiddenByPerf: false,
  };
}

const IDENTITY_MATRIX = new THREE.Matrix4();

function collectBuildingTiles(root, out) {
  if (!root || !Array.isArray(root.children)) return;
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i];
    if (!child || isInstancedNode(child)) continue;
    const isTileName =
      Boolean(child.userData && child.userData.isBuildingTile === true) ||
      (typeof child.name === 'string' && child.name.startsWith('BuildingTile_'));
    if (isTileName || hasDirectNonInstancedRenderables(child) || (child.isMesh && !child.isInstancedMesh)) {
      const rec = buildTileRecord(child, 'building');
      if (rec) out.push(rec);
    } else if (Array.isArray(child.children) && child.children.length > 0) {
      collectBuildingTiles(child, out);
    }
  }
}

function collectUrbanTiles(root, out) {
  if (!root || !Array.isArray(root.children)) return;
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i];
    if (!child || isInstancedNode(child)) continue;

    const name = typeof child.name === 'string' ? child.name : '';
    const isTileGroup = name.includes('_Tile_') || hasDirectNonInstancedRenderables(child);
    if (isTileGroup || (child.isMesh && !child.isInstancedMesh)) {
      const rec = buildTileRecord(child, 'urban');
      if (rec) out.push(rec);
      continue;
    }

    // 深入 8 大功能区子组（UrbanResidential / UrbanSchools / ...），跳过 *_Instanced 树桶
    if (Array.isArray(child.children) && child.children.length > 0) {
      collectUrbanTiles(child, out);
    }
  }
}

function collectRoadUpgradeZones(scene, outZones) {
  if (!scene || typeof scene.getObjectByName !== 'function') return;
  const zoneBox = new THREE.Box3();
  for (let i = 0; i < ROAD_UPGRADE_GROUP_NAMES.length; i++) {
    const groupName = ROAD_UPGRADE_GROUP_NAMES[i];
    const group = scene.getObjectByName(groupName);
    if (!group) continue;

    const detailMeshes = [];
    let hasComputedBox = false;
    zoneBox.makeEmpty();
    const explicitBounds = group.userData && group.userData.zoneCullBounds;
    const hasExplicitBounds = Boolean(
      explicitBounds &&
      Number.isFinite(explicitBounds.minX) &&
      Number.isFinite(explicitBounds.maxX) &&
      Number.isFinite(explicitBounds.minZ) &&
      Number.isFinite(explicitBounds.maxZ)
    );

    if (!hasExplicitBounds) {
      group.updateMatrixWorld(true);
    }

    group.traverse((node) => {
      if (!node || !node.isMesh || !node.geometry) return;
      const name = typeof node.name === 'string' ? node.name : '';
      if (node.userData?.cullDetail === true || ROAD_UPGRADE_DETAIL_RE.test(name)) {
        detailMeshes.push(node);
      }
      if (!hasExplicitBounds) {
        const geo = node.geometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
          _tmpBox.copy(geo.boundingBox);
          if (!node.matrixWorld.equals(IDENTITY_MATRIX)) {
            _tmpBox.applyMatrix4(node.matrixWorld);
          }
          zoneBox.union(_tmpBox);
          hasComputedBox = true;
        }
      }
    });

    if (detailMeshes.length === 0) continue;
    if (!hasExplicitBounds && (!hasComputedBox || zoneBox.isEmpty())) continue;

    outZones.push({
      name: groupName,
      group,
      minX: hasExplicitBounds ? explicitBounds.minX : zoneBox.min.x,
      maxX: hasExplicitBounds ? explicitBounds.maxX : zoneBox.max.x,
      minZ: hasExplicitBounds ? explicitBounds.minZ : zoneBox.min.z,
      maxZ: hasExplicitBounds ? explicitBounds.maxZ : zoneBox.max.z,
      detailMeshes,
      visible: true,
    });
  }
}

function collectMicroStreetDetails(scene, outMeshes) {
  if (!scene || typeof scene.getObjectByName !== 'function') return;
  const propsRoot = scene.getObjectByName('LiuzhouStreetRealismProps');
  if (!propsRoot) return;
  propsRoot.traverse((node) => {
    if (!node || !node.isMesh) return;
    const name = typeof node.name === 'string' ? node.name : '';
    if (node.userData?.microStreetDetail === true || MICRO_STREET_DETAIL_RE.test(name)) {
      outMeshes.push(node);
    }
  });
}

function findFallingPetalsMesh(bauhiniaLayer) {
  if (!bauhiniaLayer) return null;
  if (typeof bauhiniaLayer.getObjectByName === 'function') {
    const found = bauhiniaLayer.getObjectByName('BauhiniaFallingPetals');
    if (found && found.isInstancedMesh) return found;
  }
  if (Array.isArray(bauhiniaLayer.children)) {
    for (let i = 0; i < bauhiniaLayer.children.length; i++) {
      const ch = bauhiniaLayer.children[i];
      if (ch && ch.isInstancedMesh && ch.name === 'BauhiniaFallingPetals') return ch;
    }
  }
  return null;
}

function extractVec3(input, target) {
  if (!input) return false;
  if (Array.isArray(input) && input.length >= 3) {
    if (Number.isFinite(input[0]) && Number.isFinite(input[1]) && Number.isFinite(input[2])) {
      target.set(input[0], input[1], input[2]);
      return true;
    }
    return false;
  }
  if (
    typeof input === 'object' &&
    Number.isFinite(input.x) &&
    Number.isFinite(input.y) &&
    Number.isFinite(input.z)
  ) {
    target.set(input.x, input.y, input.z);
    return true;
  }
  return false;
}

/* ============================================================================
 * 主工厂函数：createPerformanceManager
 * ============================================================================ */

export function createPerformanceManager({
  engine = null,
  proceduralBuildings = null,
  urbanDistricts = null,
  bauhiniaLayer = null,
  skyLayer = null,
  streetStreamer = null,
  initialTier = null,
  autoDowngrade = true,
  env = null,
} = {}) {
  const resolvedEnv = readEnv(env);
  const platform = detectClientPlatform(resolvedEnv);
  const isMobile = platform.isMobile;
  const isPhone = platform.isPhone;
  const isTablet = platform.isTablet;
  const isIPad = platform.isIPad;
  const hwCores = resolvedEnv.hardwareConcurrency;
  const hasUrlQualityOverride = Boolean(readUrlQualityOverride(resolvedEnv));
  let currentTier = VALID_TIERS.has(initialTier) ? initialTier : detectQualityTier(resolvedEnv);
  let profile = QUALITY_PROFILES[currentTier];
  let cullEnabled = true;
  let _mobileAdaptiveLevel = 0;

  // 扫描 800m 空间瓦片 + 5 大片区道路升级微细节组 + 街景平面微细节 + 远距亚像素挂件（绝不触碰 9 大天际线地标主轮廓与跨江大桥主桥）
  let tiles = [];
  let buildingTileCount = 0;
  let urbanTileCount = 0;
  let visibleTiles = 0;
  let roadUpgradeZones = [];
  let visibleRoadUpgradeZones = 0;
  let culledRoadUpgradeDetailMeshes = 0;
  let microStreetMeshes = [];
  let microStreetDetailVisible = true;
  let detailCullItems = [];
  let detailCullSeen = new Set();
  let shadowCullItems = [];
  let shadowCullSeen = new Set();
  let mobileOverlayItems = [];
  let mobileOverlaySeen = new Set();
  let mobileShadowItems = [];
  let mobileShadowSeen = new Set();
  let culledDetailItems = 0;
  let culledShadowItems = 0;
  let culledMobileOverlayItems = 0;
  let culledMobileShadowItems = 0;
  let farLodSwappedTiles = 0;
  let culledBuildingOutlines = 0;
  let lastSceneLayerCount = -1;
  let lastSceneTopCount = -1;
  let lastIndoorHighRise = false;
  let indoorHiddenStreetStreamer = false;

  function restoreMobileOverlayItems() {
    for (let i = 0; i < mobileOverlayItems.length; i++) {
      const it = mobileOverlayItems[i];
      it.wantHide = false;
      if (it.hiddenByMobile) {
        it.obj.visible = true;
        it.hiddenByMobile = false;
      }
    }
    culledMobileOverlayItems = 0;
    for (let i = 0; i < mobileShadowItems.length; i++) {
      const it = mobileShadowItems[i];
      it.wantHideShadow = false;
      if (it.shadowHiddenByMobile) {
        it.obj.castShadow = it.origCastShadow;
        it.shadowHiddenByMobile = false;
      }
    }
    culledMobileShadowItems = 0;
  }

  function enforceMobileVisibility() {
    if (currentTier !== 'mobile' || !cullEnabled) return;
    for (let i = 0; i < mobileOverlayItems.length; i++) {
      const it = mobileOverlayItems[i];
      if (it.wantHide) {
        if (it.obj.visible) {
          it.obj.visible = false;
          it.hiddenByMobile = true;
        }
      } else if (it.hiddenByMobile) {
        it.obj.visible = true;
        it.hiddenByMobile = false;
      }
    }
    for (let i = 0; i < mobileShadowItems.length; i++) {
      const it = mobileShadowItems[i];
      if (it.wantHideShadow) {
        if (it.obj.castShadow) {
          it.obj.castShadow = false;
          it.shadowHiddenByMobile = true;
        }
      } else if (it.shadowHiddenByMobile) {
        it.obj.castShadow = it.origCastShadow;
        it.shadowHiddenByMobile = false;
      }
    }
  }

  if (engine && typeof engine.setPreRenderMobileEnforcer === 'function') {
    engine.setPreRenderMobileEnforcer(enforceMobileVisibility);
  }

  function restoreDetailCullItems() {
    restoreMobileOverlayItems();
    for (let i = 0; i < detailCullItems.length; i++) {
      const it = detailCullItems[i];
      if (it.culledByPerf) {
        it.obj.visible = true;
        it.culledByPerf = false;
      }
    }
    culledDetailItems = 0;
    for (let i = 0; i < shadowCullItems.length; i++) {
      const it = shadowCullItems[i];
      if (it.culledByPerf) {
        it.obj.castShadow = it.origCastShadow;
        it.culledByPerf = false;
      }
    }
    culledShadowItems = 0;
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      if (t.hasUnmanagedFarLod && t.usingFarLod) {
        for (let j = 0; j < t.nearDetailMeshes.length; j++) t.nearDetailMeshes[j].visible = true;
        for (let j = 0; j < t.farLodMeshes.length; j++) t.farLodMeshes[j].visible = false;
        t.usingFarLod = false;
      }
      if (t.outlinesHiddenByPerf && t.outlineLines.length > 0) {
        for (let j = 0; j < t.outlineLines.length; j++) t.outlineLines[j].visible = true;
        t.outlinesHiddenByPerf = false;
      }
    }
    farLodSwappedTiles = 0;
    culledBuildingOutlines = 0;
    if (indoorHiddenStreetStreamer) {
      const ss = streetStreamer || (engine && engine.layers ? engine.layers.get('StreetChunkStreamer') : null);
      if (ss) ss.visible = true;
      indoorHiddenStreetStreamer = false;
    }
  }

  function scanTiles() {
    restoreDetailCullItems();
    tiles = [];
    roadUpgradeZones = [];
    microStreetMeshes = [];
    detailCullItems = [];
    detailCullSeen = new Set();
    shadowCullItems = [];
    shadowCullSeen = new Set();
    mobileOverlayItems = [];
    mobileOverlaySeen = new Set();
    mobileShadowItems = [];
    mobileShadowSeen = new Set();
    if (proceduralBuildings) collectBuildingTiles(proceduralBuildings, tiles);
    if (urbanDistricts) collectUrbanTiles(urbanDistricts, tiles);
    if (engine && engine.scene) {
      collectRoadUpgradeZones(engine.scene, roadUpgradeZones);
      collectMicroStreetDetails(engine.scene, microStreetMeshes);
      collectWorldDetailCullItems(
        engine.scene,
        detailCullItems,
        shadowCullItems,
        detailCullSeen,
        shadowCullSeen,
        mobileOverlayItems,
        mobileOverlaySeen,
        mobileShadowItems,
        mobileShadowSeen,
        isMobile || currentTier === 'mobile'
      );
      lastSceneLayerCount = engine.layers ? engine.layers.size : 0;
      lastSceneTopCount = engine.scene.children ? engine.scene.children.length : 0;
    }
    buildingTileCount = 0;
    urbanTileCount = 0;
    visibleTiles = 0;
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      if (t.kind === 'building') buildingTileCount++;
      else urbanTileCount++;
      if (t.obj.visible !== false) visibleTiles++;
    }
    visibleRoadUpgradeZones = roadUpgradeZones.length;
    culledRoadUpgradeDetailMeshes = 0;
    microStreetDetailVisible = true;
    culledDetailItems = 0;
    culledShadowItems = 0;
    farLodSwappedTiles = 0;
    culledBuildingOutlines = 0;
  }
  scanTiles();

  // 记录洋紫荆落瓣 InstancedMesh 基准数量，便于在三档画质间无损切换
  const fallingPetalsMesh = findFallingPetalsMesh(bauhiniaLayer);
  const basePetalCount = fallingPetalsMesh ? fallingPetalsMesh.count : 0;

  // 零 GC 复用数学对象
  const _projScreenMatrix = new THREE.Matrix4();
  const _frustum = new THREE.Frustum();
  const _focusPos = new THREE.Vector3();
  const _lastFocusPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  const _lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  const _lastCamQuat = new THREE.Quaternion();
  let _hasLastCamState = false;
  let _timeSinceCull = Infinity;
  let _forceCull = true;

  // FPS 平滑统计与连续低帧自动降级状态
  let _fps = 60;
  let _smoothedDt = 1 / 60;
  let _frameAccCount = 0;
  let _frameAccTime = 0;
  let _autoDowngradeEnabled = Boolean(autoDowngrade) && !hasUrlQualityOverride;
  let _manualHighProtected = false;
  let _uptimeSec = 0;
  let _lowFpsAccumSec = 0;
  let _autoDowngradeCooldownSec = 0;
  let _autoDowngradeCount = 0;

  // 质量切换事件订阅
  const _qualityListeners = new Set();
  let _appliedDpr = 1;

  function resolveEffectiveProfile(baseProfile) {
    return resolveEffectiveQualityProfile(baseProfile, {
      isPhone,
      isTablet,
      hardwareConcurrency: hwCores,
      mobileAdaptiveLevel: _mobileAdaptiveLevel,
      search: resolvedEnv.search,
    });
  }

  function applyDpr(targetProfile) {
    const win = env?.window ?? (typeof window !== 'undefined' ? window : null);
    const rawDpr = win && Number.isFinite(win.devicePixelRatio) && win.devicePixelRatio > 0
      ? win.devicePixelRatio
      : 1;
    _appliedDpr = Number(Math.min(rawDpr, targetProfile.maxDpr).toFixed(2));
    if (engine && engine.renderer) {
      if (typeof engine.renderer.setPixelRatio === 'function') {
        engine.renderer.setPixelRatio(_appliedDpr);
      }
      if (win && typeof engine.renderer.setSize === 'function') {
        engine.renderer.setSize(win.innerWidth, Math.max(1, win.innerHeight), false);
      }
      if (typeof engine._syncComposerSize === 'function') {
        engine._syncComposerSize();
      }
    }
  }

  function applyShadowSettings(targetProfile) {
    const sun = engine && engine.sunLight;
    if (!sun || !sun.shadow) return;

    sun.shadow.radius = targetProfile.shadowRadius;

    let desiredSize = targetProfile.shadowMapSize;
    const maxTex = engine?.renderer?.capabilities?.maxTextureSize;
    if (Number.isFinite(maxTex) && maxTex > 0) {
      desiredSize = Math.min(desiredSize, maxTex);
    }

    const shadowsOn =
      typeof engine.getShadowsEnabled === 'function'
        ? engine.getShadowsEnabled()
        : Boolean(engine?.renderer?.shadowMap?.enabled && sun.castShadow);

    if (
      sun.shadow.mapSize &&
      (sun.shadow.mapSize.x !== desiredSize || sun.shadow.mapSize.y !== desiredSize)
    ) {
      sun.shadow.mapSize.set(desiredSize, desiredSize);
      // 安全重建阴影贴图 RenderTarget，防止修改 mapSize 后出现残影或黑块
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
      if (sun.shadow.mapPass) {
        sun.shadow.mapPass.dispose();
        sun.shadow.mapPass = null;
      }
      if (shadowsOn) {
        sun.shadow.needsUpdate = true;
        if (typeof engine.invalidateShadows === 'function') {
          engine.invalidateShadows();
        } else if (engine.renderer && engine.renderer.shadowMap) {
          engine.renderer.shadowMap.needsUpdate = true;
        }
      }
    }
  }

  function applyFogForAltitude(targetProfile, camY = 0) {
    const fog = engine && engine.scene && engine.scene.fog;
    if (!fog || !fog.isFog) return;

    // 统一交由引擎 _applyAtmosphericFog 托管雾距上限，彻底消除每帧互相覆写冲突
    if (engine && typeof engine.setFogCap === 'function') {
      if (targetProfile.id === 'mobile') {
        engine.setFogCap(targetProfile.fogNear, targetProfile.fogFar);
      } else {
        engine.setFogCap(null, null);
      }
      if (typeof engine._applyAtmosphericFog === 'function') {
        engine._applyAtmosphericFog(camY);
      }
      return;
    }

    if (engine && typeof engine._applyAtmosphericFog === 'function') {
      engine._applyAtmosphericFog(camY);
      if (targetProfile.id === 'mobile' && fog.far > targetProfile.fogFar) {
        fog.far = targetProfile.fogFar;
        fog.near = Math.min(fog.near, targetProfile.fogNear);
      }
      return;
    }

    if (Number.isFinite(camY) && camY > AERIAL_RAMP_START_Y) {
      // 高空鸟瞰时平滑拉远雾效，确保 4.2km 全城鸟瞰不泛白、清晰呈现 6.4km 城市全貌
      const aerialNear = Math.max(targetProfile.fogNear, camY * 1.15);
      const aerialFar = Math.max(targetProfile.fogFar, camY * 2.8);
      if (Math.abs(fog.near - aerialNear) > 10 || Math.abs(fog.far - aerialFar) > 20) {
        fog.near = aerialNear;
        fog.far = aerialFar;
      }
    } else if (fog.near !== targetProfile.fogNear || fog.far !== targetProfile.fogFar) {
      fog.near = targetProfile.fogNear;
      fog.far = targetProfile.fogFar;
    }
  }

  function applyAtmosphereScaling(targetProfile, { isAutoDowngrade = false } = {}) {
    if (fallingPetalsMesh && basePetalCount > 0) {
      const scaledCount = Math.max(1, Math.round(basePetalCount * targetProfile.petalScale));
      fallingPetalsMesh.count = Math.min(basePetalCount, scaledCount);
    }
    if (skyLayer && skyLayer.userData && typeof skyLayer.userData.setQualityTier === 'function') {
      skyLayer.userData.setQualityTier(targetProfile.id, { isAutoDowngrade });
    }
  }

  function applyEnginePipelineSettings(effProfile, { isAutoDowngrade = false, source = 'init' } = {}) {
    if (!engine) return;
    if (typeof engine.applyQualityProfile === 'function') {
      engine.applyQualityProfile(effProfile, {
        tier: effProfile.id,
        isMobile,
        isTablet,
        isIPad,
        isAutoDowngrade,
        source,
      });
      return;
    }
    // 兼容旧引擎或测试桩的逐项降级回退
    if (typeof engine.setBloomEnabled === 'function') {
      engine.setBloomEnabled(Boolean(effProfile.bloomEnabled));
    }
    if (typeof engine.setAnimeOutlineEnabled === 'function') {
      engine.setAnimeOutlineEnabled(Boolean(effProfile.animeOutlineEnabled));
    }
    if (typeof engine.setWaterReflectionEnabled === 'function') {
      engine.setWaterReflectionEnabled(Boolean(effProfile.waterReflectionEnabled));
    }
    if (!isAutoDowngrade && !effProfile.bloomEnabled && !effProfile.animeOutlineEnabled && typeof engine.disposePostProcessing === 'function') {
      engine.disposePostProcessing();
    }
    if (!isAutoDowngrade && engine.materials && typeof engine.materials.applyMaxAnisotropy === 'function' && Number.isFinite(effProfile.anisotropy)) {
      engine.materials.applyMaxAnisotropy(effProfile.anisotropy);
    }
    if (engine.materials && typeof engine.materials.setQualityTier === 'function') {
      engine.materials.setQualityTier(effProfile.id, null, { isAutoDowngrade });
    }
  }

  function applyProfile(nextTier, notify = true, meta = null) {
    if (!VALID_TIERS.has(nextTier)) return currentTier;
    const prevTier = currentTier;
    const isAutoDowngrade = Boolean(meta?.isAutoDowngrade || meta?.source === 'auto');
    currentTier = nextTier;
    profile = QUALITY_PROFILES[currentTier];
    const effProfile = resolveEffectiveProfile(profile);

    applyDpr(effProfile);
    applyEnginePipelineSettings(effProfile, { isAutoDowngrade, source: meta?.source || 'manual' });
    applyShadowSettings(effProfile);
    applyFogForAltitude(effProfile, engine?.camera?.position?.y ?? 0);
    applyAtmosphereScaling(effProfile, { isAutoDowngrade });

    _forceCull = true;

    // 若引擎已具备相机，立即同步一轮裁剪，保证切换当帧生效
    if (engine && engine.camera) {
      const target = engine.controls && engine.controls.target ? engine.controls.target : _focusPos;
      runTileCulling(target, engine.camera);
    }

    if (notify && nextTier !== prevTier) {
      for (const cb of _qualityListeners) {
        try {
          cb(currentTier, profile, meta || { source: 'manual', prevTier });
        } catch (err) {
          console.error('[PerformanceManager] onQualityChange listener error:', err);
        }
      }
    }

    return currentTier;
  }

  function computeEffectiveRadius(baseRadius, camY) {
    if (!Number.isFinite(camY) || camY <= AERIAL_RAMP_START_Y) {
      return baseRadius;
    }
    if (camY >= AERIAL_FULL_CITY_Y) {
      return Math.max(baseRadius, FULL_CITY_RADIUS);
    }
    const t = (camY - AERIAL_RAMP_START_Y) / (AERIAL_FULL_CITY_Y - AERIAL_RAMP_START_Y);
    const smooth = t * t * (3 - 2 * t);
    const target = Math.max(baseRadius, FULL_CITY_RADIUS);
    return baseRadius + (target - baseRadius) * smooth;
  }

  function computeRoadDetailRadius(baseRadius, camY) {
    if (!Number.isFinite(camY) || camY <= ROAD_UPGRADE_AERIAL_RELAX_START_Y) {
      return baseRadius;
    }
    if (camY >= ROAD_UPGRADE_AERIAL_FULL_Y) {
      return Math.max(baseRadius, FULL_CITY_RADIUS);
    }
    const t =
      (camY - ROAD_UPGRADE_AERIAL_RELAX_START_Y) /
      (ROAD_UPGRADE_AERIAL_FULL_Y - ROAD_UPGRADE_AERIAL_RELAX_START_Y);
    const smooth = t * t * (3 - 2 * t);
    const target = Math.max(baseRadius, FULL_CITY_RADIUS);
    return baseRadius + (target - baseRadius) * smooth;
  }

  function runTileCulling(focusVec, camera) {
    _forceCull = false;
    _timeSinceCull = 0;

    if (!cullEnabled) {
      let vis = 0;
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        t.obj.visible = true;
        t.visible = true;
        vis++;
      }
      visibleTiles = vis;
      for (let i = 0; i < roadUpgradeZones.length; i++) {
        const z = roadUpgradeZones[i];
        z.visible = true;
        for (let j = 0; j < z.detailMeshes.length; j++) {
          if (!z.detailMeshes[j].visible) z.detailMeshes[j].visible = true;
        }
      }
      visibleRoadUpgradeZones = roadUpgradeZones.length;
      culledRoadUpgradeDetailMeshes = 0;
      for (let i = 0; i < microStreetMeshes.length; i++) {
        if (!microStreetMeshes[i].visible) microStreetMeshes[i].visible = true;
      }
      microStreetDetailVisible = true;
      restoreDetailCullItems();
      return;
    }

    // 增量补扫启动后延迟挂载的图层与玩法系统（云轨/校园/钓鱼/套圈/棋盘/冲关）
    if (engine && engine.scene) {
      const curLayerCount = engine.layers ? engine.layers.size : 0;
      const curTopCount = engine.scene.children ? engine.scene.children.length : 0;
      if (curLayerCount !== lastSceneLayerCount || curTopCount !== lastSceneTopCount) {
        collectWorldDetailCullItems(
          engine.scene,
          detailCullItems,
          shadowCullItems,
          detailCullSeen,
          shadowCullSeen,
          mobileOverlayItems,
          mobileOverlaySeen,
          mobileShadowItems,
          mobileShadowSeen,
          isMobile || currentTier === 'mobile'
        );
        lastSceneLayerCount = curLayerCount;
        lastSceneTopCount = curTopCount;
      }
    }

    const cam = camera || (engine ? engine.camera : null);
    const camY = cam && cam.position ? cam.position.y : 0;
    const camX = cam && cam.position ? cam.position.x : focusVec.x;
    const camZ = cam && cam.position ? cam.position.z : focusVec.z;

    applyFogForAltitude(profile, camY);

    const indoorHighRise = Boolean(
      engine &&
        typeof engine.isPlanarReflectionPaused === 'function' &&
        engine.isPlanarReflectionPaused() &&
        Number.isFinite(camY) &&
        camY >= 28
    );
    lastIndoorHighRise = indoorHighRise;

    // 高层室内（如 1802 室 y=53.8m）隐藏楼下 55m 不可见街景微家具流式块，保留落地窗外江景/文惠桥/马鞍山/天际线 100% 完整
    const ssLayer = streetStreamer || (engine && engine.layers ? engine.layers.get('StreetChunkStreamer') : null);
    if (ssLayer) {
      if (indoorHighRise) {
        if (ssLayer.visible) {
          ssLayer.visible = false;
          indoorHiddenStreetStreamer = true;
        }
      } else if (indoorHiddenStreetStreamer) {
        ssLayer.visible = true;
        indoorHiddenStreetStreamer = false;
      }
    }

    const isHilltop = Number.isFinite(camY) && camY >= 120 && camY < AERIAL_RAMP_START_Y;
    const baseBldgRadius =
      isHilltop && currentTier !== 'mobile'
        ? Math.max(profile.buildingCullRadius, HILLTOP_BUILDING_RADIUS)
        : profile.buildingCullRadius;
    const baseUrbanRadius = indoorHighRise
      ? Math.min(profile.urbanCullRadius, 780)
      : profile.urbanCullRadius;
    const bldgRadius = computeEffectiveRadius(baseBldgRadius, camY);
    const urbanRadius = computeEffectiveRadius(baseUrbanRadius, camY);
    const isHighAerial = Number.isFinite(camY) && camY >= AERIAL_FULL_CITY_Y;

    // 构建相机视锥（防御未初始化投影矩阵的单元测试对象）
    let hasFrustum = false;
    if (cam && cam.projectionMatrix && cam.matrixWorldInverse) {
      if (typeof cam.updateMatrixWorld === 'function') {
        cam.updateMatrixWorld(true);
      }
      if (cam.matrixWorld && typeof cam.matrixWorldInverse.copy === 'function') {
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      }
      if (cam.projectionMatrix.elements && cam.projectionMatrix.elements[0] !== 0) {
        _projScreenMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        _frustum.setFromProjectionMatrix(_projScreenMatrix);
        hasFrustum = true;
      }
    }

    const fx = focusVec.x;
    const fz = focusVec.z;

    // 计算建筑 FarLOD 切换半径（随高空 camY > 240m 平滑外扩）与描边线裁剪阈值
    const baseFarLodR = Number.isFinite(profile.buildingFarLodRadius) ? profile.buildingFarLodRadius : 680;
    const aerialFarLodR = Number.isFinite(profile.buildingFarLodAerialRadius) ? profile.buildingFarLodAerialRadius : 1100;
    let effFarLodDist = baseFarLodR;
    if (Number.isFinite(camY) && camY > 240) {
      const tLod = Math.min(1, (camY - 240) / 280);
      const sLod = tLod * tLod * (3 - 2 * tLod);
      effFarLodDist = baseFarLodR + (aerialFarLodR - baseFarLodR) * sLod;
    }
    const outlineMaxDist =
      !profile.animeOutlineEnabled || currentTier === 'mobile'
        ? 0
        : isHighAerial
          ? 0
          : Math.min(effFarLodDist, currentTier === 'high' ? 680 : 540);
    const outlineMaxDistSq = outlineMaxDist * outlineMaxDist;

    let vis = 0;
    let farLodCount = 0;
    let hiddenOutlines = 0;
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      let shouldShow = true;

      if (isHighAerial) {
        // 高空 600m+ 鸟瞰：展示完整 6.4km 城市天际线，仅剔除完全在视锥之外的瓦片
        shouldShow = !hasFrustum || _frustum.intersectsSphere(tile.cullSphere);
      } else {
        const dxFocus = tile.cx - fx;
        const dzFocus = tile.cz - fz;
        const distFocus2D = Math.hypot(dxFocus, dzFocus) - tile.radius2D;

        const dxCam = tile.cx - camX;
        const dzCam = tile.cz - camZ;
        const distCam2D = Math.hypot(dxCam, dzCam) - tile.radius2D;

        // 焦点或相机周围保底环（桌面 180m、移动端紧凑 95m 匹配 58m 阴影视锥），允许环外镜头后方瓦片正常视锥裁剪
        const nearKeep = currentTier === 'mobile' ? 95 : NEAR_SHADOW_KEEP_RADIUS;
        if (distFocus2D <= nearKeep || distCam2D <= nearKeep) {
          shouldShow = true;
        } else {
          const maxRadius = tile.kind === 'building' ? bldgRadius : urbanRadius;
          if (distFocus2D > maxRadius) {
            shouldShow = false;
          } else if (hasFrustum) {
            shouldShow = _frustum.intersectsSphere(tile.cullSphere);
          } else {
            shouldShow = true;
          }
        }
      }

      if (tile.visible !== shouldShow || tile.obj.visible !== shouldShow) {
        tile.obj.visible = shouldShow;
        tile.visible = shouldShow;
      }
      if (shouldShow) {
        vis++;
        if (tile.kind === 'building' && (tile.hasUnmanagedFarLod || tile.outlineLines.length > 0)) {
          const bx = camX < tile.minX ? tile.minX - camX : camX > tile.maxX ? camX - tile.maxX : 0;
          const by = camY < tile.minY ? tile.minY - camY : camY > tile.maxY ? camY - tile.maxY : 0;
          const bz = camZ < tile.minZ ? tile.minZ - camZ : camZ > tile.maxZ ? camZ - tile.maxZ : 0;
          const boxDistSq = bx * bx + by * by + bz * bz;

          // 未交由 DetailTiler 托管的 BuildingTile：按平滑迟滞带宽执行 Near-Detail ↔ FarLOD 无缝互换
          if (tile.hasUnmanagedFarLod) {
            const thresh = tile.usingFarLod
              ? Math.max(0, effFarLodDist - BUILDING_FAR_LOD_HYSTERESIS)
              : effFarLodDist + BUILDING_FAR_LOD_HYSTERESIS;
            const wantFar = boxDistSq > thresh * thresh;
            if (wantFar !== tile.usingFarLod) {
              tile.usingFarLod = wantFar;
              for (let j = 0; j < tile.nearDetailMeshes.length; j++) {
                tile.nearDetailMeshes[j].visible = !wantFar;
              }
              for (let j = 0; j < tile.farLodMeshes.length; j++) {
                tile.farLodMeshes[j].visible = wantFar;
              }
            }
            if (tile.usingFarLod) farLodCount++;
          }

          // BuildingTile_*_Outlines（LineSegments 逃逸了 main.js 的 isMesh 分块）：远景与移动端安全隐藏，杜绝描边浮在 FarLOD 之上
          if (tile.outlineLines.length > 0) {
            const hideOutline = outlineMaxDist <= 0 || boxDistSq > outlineMaxDistSq;
            if (hideOutline) {
              for (let j = 0; j < tile.outlineLines.length; j++) {
                if (tile.outlineLines[j].visible) tile.outlineLines[j].visible = false;
              }
              tile.outlinesHiddenByPerf = true;
              hiddenOutlines += tile.outlineLines.length;
            } else if (tile.outlinesHiddenByPerf) {
              for (let j = 0; j < tile.outlineLines.length; j++) {
                tile.outlineLines[j].visible = true;
              }
              tile.outlinesHiddenByPerf = false;
            }
          }
        }
      }
    }

    visibleTiles = vis;
    farLodSwappedTiles = farLodCount;
    culledBuildingOutlines = hiddenOutlines;

    // 5 大片区 *RoadUpgradeGroup 整组微细节兜底裁剪（具体逐网格 AABB 裁剪已由 detailCullItems 精细负责，零冲突）
    if (roadUpgradeZones.length > 0) {
      const baseDetailRadius = Number.isFinite(profile.roadUpgradeDetailRadius)
        ? profile.roadUpgradeDetailRadius
        : 900;
      const effDetailRadius = computeRoadDetailRadius(baseDetailRadius, camY);
      const effDetailRadiusSq = effDetailRadius * effDetailRadius;
      let visZones = 0;
      let culledDetail = 0;
      for (let i = 0; i < roadUpgradeZones.length; i++) {
        const z = roadUpgradeZones[i];
        const dxF = fx < z.minX ? z.minX - fx : fx > z.maxX ? fx - z.maxX : 0;
        const dzF = fz < z.minZ ? z.minZ - fz : fz > z.maxZ ? fz - z.maxZ : 0;
        const distFocusSq = dxF * dxF + dzF * dzF;
        let shouldShow = distFocusSq <= effDetailRadiusSq;
        if (!shouldShow) {
          const dxC = camX < z.minX ? z.minX - camX : camX > z.maxX ? camX - z.maxX : 0;
          const dzC = camZ < z.minZ ? z.minZ - camZ : camZ > z.maxZ ? camZ - z.maxZ : 0;
          shouldShow = dxC * dxC + dzC * dzC <= effDetailRadiusSq;
        }
        z.visible = shouldShow;
        if (shouldShow) visZones++;
        const meshes = z.detailMeshes;
        for (let j = 0; j < meshes.length; j++) {
          const m = meshes[j];
          if (detailCullSeen.has(m)) continue;
          if (m.visible !== shouldShow) m.visible = shouldShow;
          if (!shouldShow) culledDetail++;
        }
      }
      visibleRoadUpgradeZones = visZones;
      culledRoadUpgradeDetailMeshes = culledDetail;
    }

    // LiuzhouStreetRealismProps 平面微细节（雨水箅子/井盖/盲道）在高空 camY > 120m、高层室内或 mobile 档隐藏；电动车与信号灯杆常驻！
    if (microStreetMeshes.length > 0) {
      const showMicro =
        currentTier !== 'mobile' &&
        !indoorHighRise &&
        !(Number.isFinite(camY) && camY > MICRO_STREET_AERIAL_HIDE_Y);
      microStreetDetailVisible = showMicro;
      for (let i = 0; i < microStreetMeshes.length; i++) {
        const m = microStreetMeshes[i];
        if (m.visible !== showMicro) m.visible = showMicro;
      }
    }

    // 远距亚像素挂件 / 路缘折痕瓦片 / 高架远景 / 大桥栏杆 / 云轨吊架 / 低矮内街安全 AABB 距离裁剪（零冲突状态机）
    if (detailCullItems.length > 0) {
      const isAerialDetail = Number.isFinite(camY) && camY >= AERIAL_RAMP_START_Y;
      const isElevatedView = Number.isFinite(camY) && camY >= 50 && camY < 120;
      const tierScale = TIER_DETAIL_SCALE[currentTier] || 1.0;
      const isMobileTier = currentTier === 'mobile';
      let detailHiddenCount = 0;
      for (let i = 0; i < detailCullItems.length; i++) {
        const it = detailCullItems[i];
        if (it.hideOnMobile && isMobileTier) {
          if (it.obj.visible) {
            it.obj.visible = false;
            it.culledByPerf = true;
          }
          if (it.culledByPerf) detailHiddenCount++;
          continue;
        }
        const baseLimit =
          isMobileTier && it.mobileMaxDist !== null && !isAerialDetail
            ? it.mobileMaxDist
            : isAerialDetail
              ? it.aerialMaxDist
              : isHilltop
                ? it.hilltopMaxDist
                : isElevatedView
                  ? it.elevatedMaxDist
                  : it.maxDist;
        if (!Number.isFinite(baseLimit)) {
          if (it.culledByPerf) {
            it.obj.visible = true;
            it.culledByPerf = false;
          }
          continue;
        }
        if (baseLimit <= 0) {
          if (it.obj.visible) {
            it.obj.visible = false;
            it.culledByPerf = true;
          }
          if (it.culledByPerf) detailHiddenCount++;
          continue;
        }
        const useMobileDirect = isMobileTier && it.mobileMaxDist !== null && !isAerialDetail;
        const effLimit = !useMobileDirect && it.scaleByTier ? baseLimit * tierScale : baseLimit;
        const dx = camX < it.minX ? it.minX - camX : camX > it.maxX ? camX - it.maxX : 0;
        const dy = camY < it.minY ? it.minY - camY : camY > it.maxY ? camY - it.maxY : 0;
        const dz = camZ < it.minZ ? it.minZ - camZ : camZ > it.maxZ ? camZ - it.maxZ : 0;
        const inRange = dx * dx + dy * dy + dz * dz <= effLimit * effLimit;
        if (inRange) {
          if (it.culledByPerf) {
            it.obj.visible = true;
            it.culledByPerf = false;
          }
        } else {
          if (it.obj.visible) {
            it.obj.visible = false;
            it.culledByPerf = true;
          }
          if (it.culledByPerf) detailHiddenCount++;
        }
      }
      culledDetailItems = detailHiddenCount;
    }

    // 远距太阳阴影投射裁剪（地面太阳阴影盒仅 ±95m；155m/230m 外关闭 castShadow 可大幅削减 PC 高画质阴影 Pass 开销，高空自动恢复）
    if (shadowCullItems.length > 0) {
      const isGroundShadow = !Number.isFinite(camY) || camY < SHADOW_CULL_GROUND_ALT_Y;
      const isStreetShadow = !Number.isFinite(camY) || camY < 85;
      const shadowMax = isStreetShadow ? SHADOW_CULL_STREET_DIST : SHADOW_CULL_HILLTOP_DIST;
      const shadowMaxSq = shadowMax * shadowMax;
      let shadowHiddenCount = 0;
      for (let i = 0; i < shadowCullItems.length; i++) {
        const it = shadowCullItems[i];
        if (!isGroundShadow) {
          if (it.culledByPerf) {
            it.obj.castShadow = it.origCastShadow;
            it.culledByPerf = false;
          }
          continue;
        }
        const dx = camX < it.minX ? it.minX - camX : camX > it.maxX ? camX - it.maxX : 0;
        const dy = camY < it.minY ? it.minY - camY : camY > it.maxY ? camY - it.maxY : 0;
        const dz = camZ < it.minZ ? it.minZ - camZ : camZ > it.maxZ ? camZ - it.maxZ : 0;
        const inShadowRange = dx * dx + dy * dy + dz * dz <= shadowMaxSq;
        if (inShadowRange) {
          if (it.culledByPerf) {
            it.obj.castShadow = it.origCastShadow;
            it.culledByPerf = false;
          }
        } else {
          if (it.obj.castShadow) {
            it.obj.castShadow = false;
            it.culledByPerf = true;
          }
          if (it.culledByPerf) shadowHiddenCount++;
        }
      }
      culledShadowItems = shadowHiddenCount;
    }

    // 移动端专属二次深度裁剪与 68m/45m 紧致阴影投射者裁剪（桌面 high/balanced 立即归零无干预！）
    if (currentTier === 'mobile') {
      const isAerialMobile = Number.isFinite(camY) && camY >= AERIAL_RAMP_START_Y;
      const isDaytimeMobile = (engine?.materials?.pbrUniforms?.uNightGlow?.value ?? 0) < 0.05;
      let mobHidden = 0;
      for (let i = 0; i < mobileOverlayItems.length; i++) {
        const it = mobileOverlayItems[i];
        if (it.daytimeOnlyMobile && !isDaytimeMobile) {
          it.wantHide = false;
          continue;
        }
        const limit = isAerialMobile ? it.aerialMaxDist : it.mobileMaxDist;
        if (limit < 0) {
          it.wantHide = true;
        } else if (!Number.isFinite(limit)) {
          it.wantHide = false;
        } else {
          const dx = camX < it.minX ? it.minX - camX : camX > it.maxX ? camX - it.maxX : 0;
          const dy = camY < it.minY ? it.minY - camY : camY > it.maxY ? camY - it.maxY : 0;
          const dz = camZ < it.minZ ? it.minZ - camZ : camZ > it.maxZ ? camZ - it.maxZ : 0;
          it.wantHide = dx * dx + dy * dy + dz * dz > limit * limit;
        }
        if (it.wantHide) mobHidden++;
      }
      culledMobileOverlayItems = mobHidden;

      const isGroundMobileShadow = !Number.isFinite(camY) || camY < SHADOW_CULL_GROUND_ALT_Y;
      let mobShadowHidden = 0;
      for (let i = 0; i < mobileShadowItems.length; i++) {
        const it = mobileShadowItems[i];
        if (!isGroundMobileShadow) {
          it.wantHideShadow = false;
        } else if (it.maxShadowDist < 0) {
          it.wantHideShadow = true;
        } else {
          const lim = it.maxShadowDist;
          const dxf = fx < it.minX ? it.minX - fx : fx > it.maxX ? fx - it.maxX : 0;
          const dzf = fz < it.minZ ? it.minZ - fz : fz > it.maxZ ? fz - it.maxZ : 0;
          const dxc = camX < it.minX ? it.minX - camX : camX > it.maxX ? camX - it.maxX : 0;
          const dzc = camZ < it.minZ ? it.minZ - camZ : camZ > it.maxZ ? camZ - it.maxZ : 0;
          const inFocus = dxf * dxf + dzf * dzf <= lim * lim;
          const inCam = dxc * dxc + dzc * dzc <= lim * lim;
          it.wantHideShadow = !(inFocus || inCam);
        }
        if (it.wantHideShadow) mobShadowHidden++;
      }
      culledMobileShadowItems = mobShadowHidden;
      enforceMobileVisibility();
    } else if (culledMobileOverlayItems > 0 || culledMobileShadowItems > 0) {
      restoreMobileOverlayItems();
    }

    _lastFocusPos.copy(focusVec);
    if (cam && cam.position && cam.quaternion) {
      _lastCamPos.copy(cam.position);
      _lastCamQuat.copy(cam.quaternion);
      _hasLastCamState = true;
    }
  }

  function update(arg0 = 0.016, arg1 = null, arg2 = null, arg3 = null) {
    // 兼容两种调用签名：
    // 1) update(dt, focusPos, camera, opts) — 原主循环签名
    // 2) update(camera, dt, opts) — 显式相机强制预裁剪签名（如首帧 renderOnce 前的 { force: true }）
    let dt = 0.016;
    let focusPos = null;
    let camera = null;
    let opts = null;
    if (
      arg0 &&
      typeof arg0 === 'object' &&
      (arg0.isCamera || (arg0.position && arg0.projectionMatrix))
    ) {
      camera = arg0;
      dt = typeof arg1 === 'number' ? arg1 : 0;
      opts = arg2 && typeof arg2 === 'object' ? arg2 : null;
      focusPos = opts && opts.focusPos ? opts.focusPos : null;
    } else {
      dt = typeof arg0 === 'number' ? arg0 : 0.016;
      focusPos = arg1;
      camera = arg2;
      opts = arg3 && typeof arg3 === 'object' ? arg3 : null;
    }
    const force = Boolean(opts && opts.force === true);
    if (force) {
      _forceCull = true;
    }

    // 1. 平滑帧率统计与连续 5s < 24 FPS 自动逐级降级（防抖 + 不覆盖用户手动切高档 + 弱机 mobile 自适应降 DPR/关阴影）
    const validFrameDt = !force && Number.isFinite(dt) && dt > 0.0005 && dt < 0.25;
    if (!force && Number.isFinite(dt) && dt > 0.0005 && dt < 0.5) {
      _smoothedDt = _smoothedDt * 0.9 + dt * 0.1;
      _frameAccCount++;
      _frameAccTime += dt;
      if (_frameAccTime >= 0.4) {
        _fps = Math.round(_frameAccCount / _frameAccTime);
        _frameAccCount = 0;
        _frameAccTime = 0;
      } else {
        _fps = Math.round(1 / Math.max(_smoothedDt, 1 / 240));
      }
      _timeSinceCull += dt;
    } else {
      _timeSinceCull += 0.016;
    }

    if (validFrameDt) {
      _uptimeSec += dt;
      if (_autoDowngradeCooldownSec > 0) {
        _autoDowngradeCooldownSec = Math.max(0, _autoDowngradeCooldownSec - dt);
      }
      const canTierDowngrade = currentTier !== 'mobile';
      const canMobileAdaptiveStep = currentTier === 'mobile' && _mobileAdaptiveLevel < 3;
      const canAutoStepDown =
        _autoDowngradeEnabled &&
        !_manualHighProtected &&
        _uptimeSec >= AUTO_DOWNGRADE_WARMUP_SEC &&
        _autoDowngradeCooldownSec <= 0 &&
        (canTierDowngrade || canMobileAdaptiveStep) &&
        !(engine && typeof engine.isContextLost === 'function' && engine.isContextLost());

      if (canAutoStepDown) {
        if (_fps < AUTO_DOWNGRADE_FPS_THRESHOLD) {
          _lowFpsAccumSec += dt;
          if (_lowFpsAccumSec >= AUTO_DOWNGRADE_DURATION_SEC) {
            _lowFpsAccumSec = 0;
            _autoDowngradeCooldownSec = AUTO_DOWNGRADE_COOLDOWN_SEC;
            _autoDowngradeCount += 1;
            if (canTierDowngrade) {
              const prevTier = currentTier;
              const nextTier = currentTier === 'high' ? 'balanced' : 'mobile';
              console.info(
                `[PerformanceManager] Sustained low FPS (<${AUTO_DOWNGRADE_FPS_THRESHOLD} for ${AUTO_DOWNGRADE_DURATION_SEC}s, fps=${_fps}), auto-downgrading ${prevTier} -> ${nextTier}`
              );
              applyProfile(nextTier, true, {
                source: 'auto',
                autoDowngraded: true,
                isAutoDowngrade: true,
                reason: 'low_fps',
                prevTier,
                fps: _fps,
              });
            } else {
              // mobile 档弱机 4 级保护：平滑步降 DPR (2.0 -> 1.65 -> 1.35 -> 1.0) 并在三级时关闭未由用户显式开启的阴影（不伤旗舰 60 FPS）
              _mobileAdaptiveLevel += 1;
              const effProfile = resolveEffectiveProfile(profile);
              applyDpr(effProfile);
              if (_mobileAdaptiveLevel >= 3) {
                const prefs = loadRenderPrefs();
                if (!prefs.shadowsChosen && engine && typeof engine.setShadowsEnabled === 'function') {
                  engine.setShadowsEnabled(false, { source: 'auto', userChosen: false });
                }
              }
              console.info(
                `[PerformanceManager] Mobile sustained low FPS (<${AUTO_DOWNGRADE_FPS_THRESHOLD} for ${AUTO_DOWNGRADE_DURATION_SEC}s, fps=${_fps}), adaptive step -> level ${_mobileAdaptiveLevel} (dpr=${_appliedDpr})`
              );
            }
          }
        } else if (_fps >= AUTO_DOWNGRADE_RECOVER_FPS && _lowFpsAccumSec > 0) {
          _lowFpsAccumSec = Math.max(0, _lowFpsAccumSec - dt * 2.0);
        }
      } else if (_lowFpsAccumSec > 0 && (!_autoDowngradeEnabled || _manualHighProtected)) {
        _lowFpsAccumSec = 0;
      }
    }

    // 2. 提取焦点与相机（force 预裁剪未显式给 focusPos 且 OrbitControls.target 滞后远离相机时，优先锚定相机位置防首帧误裁）
    const cam = camera || (engine ? engine.camera : null);
    let focusSource = focusPos || (engine && engine.controls ? engine.controls.target : null);
    if (!focusPos && force && cam && cam.position && focusSource && Number.isFinite(focusSource.x)) {
      const dx = focusSource.x - cam.position.x;
      const dz = focusSource.z - cam.position.z;
      if (cam.position.y < 120 && dx * dx + dz * dz > 120 * 120) {
        focusSource = cam.position;
      }
    }
    if (!extractVec3(focusSource, _focusPos)) {
      if (!extractVec3(cam && cam.position, _focusPos)) {
        _focusPos.set(0, 0, 0);
      }
    }

    // 3. 节流判定：每 120ms、进出高层室内切换当帧、或焦点移动 > 20m / 相机大幅位移或旋转 / 强制刷新时执行裁剪
    const curCamY = cam && cam.position ? cam.position.y : 0;
    const curIndoorHighRise = Boolean(
      engine &&
        typeof engine.isPlanarReflectionPaused === 'function' &&
        engine.isPlanarReflectionPaused() &&
        Number.isFinite(curCamY) &&
        curCamY >= 28
    );
    let needsCull =
      force ||
      _forceCull ||
      curIndoorHighRise !== lastIndoorHighRise ||
      _timeSinceCull >= CULL_THROTTLE_SEC;

    if (!needsCull && _focusPos.distanceToSquared(_lastFocusPos) > FOCUS_MOVE_THRESHOLD_SQ) {
      needsCull = true;
    }

    if (!needsCull && cam && cam.position && cam.quaternion) {
      if (!_hasLastCamState) {
        needsCull = true;
      } else if (cam.position.distanceToSquared(_lastCamPos) > CAM_MOVE_THRESHOLD_SQ) {
        needsCull = true;
      } else if (Math.abs(cam.position.y - _lastCamPos.y) > CAM_ALT_THRESHOLD) {
        needsCull = true;
      } else if (typeof cam.quaternion.angleTo === 'function' && cam.quaternion.angleTo(_lastCamQuat) > CAM_ROT_THRESHOLD_RAD) {
        needsCull = true;
      }
    }

    if (needsCull) {
      runTileCulling(_focusPos, cam);
    }
  }

  function setCullEnabled(enabled) {
    const next = Boolean(enabled);
    cullEnabled = next;
    _forceCull = true;
    if (!cullEnabled) {
      runTileCulling(_focusPos, engine ? engine.camera : null);
    } else if (engine && engine.camera && engine.controls && engine.controls.target) {
      runTileCulling(engine.controls.target, engine.camera);
    }
    return cullEnabled;
  }

  function setQuality(tier, opts = {}) {
    const normalized = typeof tier === 'string' ? tier.trim().toLowerCase() : '';
    if (!VALID_TIERS.has(normalized)) {
      return currentTier;
    }
    const source = typeof opts?.source === 'string' ? opts.source : 'manual';
    if (source === 'manual' || source === 'dev' || opts?.userChosen === true) {
      // 持久化质量档位用户选择标记，严格与 shadowsChosen 独立（绝不覆写 shadowsChosen / shadows）
      saveRenderPrefs({ qualityChosen: true });
    }
    if (source === 'manual') {
      _mobileAdaptiveLevel = 0;
      // 用户主动切换到更高档位（或手动指定高档）时锁定保护，避免自动降级反复覆盖用户意图
      if (TIER_RANK[normalized] > TIER_RANK[currentTier] || normalized === 'high') {
        _manualHighProtected = true;
      } else if (normalized === 'mobile') {
        _manualHighProtected = false;
      }
      _lowFpsAccumSec = 0;
      _autoDowngradeCooldownSec = AUTO_DOWNGRADE_COOLDOWN_SEC;
    }
    return applyProfile(normalized, true, { source, prevTier: currentTier, userChosen: opts?.userChosen === true });
  }

  function setAutoDowngradeEnabled(enabled) {
    _autoDowngradeEnabled = Boolean(enabled);
    if (!_autoDowngradeEnabled) _lowFpsAccumSec = 0;
    return _autoDowngradeEnabled;
  }

  function onQualityChange(cb) {
    if (typeof cb === 'function') {
      _qualityListeners.add(cb);
    }
    return () => {
      _qualityListeners.delete(cb);
    };
  }

  function getTelemetry() {
    const renderInfo = engine && engine.renderer && engine.renderer.info
      ? engine.renderer.info.render
      : null;
    const totalTiles = tiles.length;
    return {
      tier: currentTier,
      isMobile,
      isTablet,
      isIPad,
      fps: _fps,
      autoDowngradeEnabled: _autoDowngradeEnabled,
      manualHighProtected: _manualHighProtected,
      autoDowngradeCount: _autoDowngradeCount,
      mobileAdaptiveLevel: _mobileAdaptiveLevel,
      drawCalls: renderInfo ? renderInfo.calls : 0,
      triangles: renderInfo ? renderInfo.triangles : 0,
      visibleTiles,
      totalTiles,
      culledTiles: Math.max(0, totalTiles - visibleTiles),
      dpr: _appliedDpr,
      cullEnabled,
      buildingTiles: buildingTileCount,
      urbanTiles: urbanTileCount,
      roadUpgradeZones: roadUpgradeZones.length,
      visibleRoadUpgradeZones,
      culledRoadUpgradeDetailMeshes,
      microStreetDetailMeshes: microStreetMeshes.length,
      microStreetDetailVisible,
      detailCullItems: detailCullItems.length,
      culledDetailItems,
      shadowCullItems: shadowCullItems.length,
      culledShadowItems,
      mobileOverlayItems: mobileOverlayItems.length,
      culledMobileOverlayItems,
      mobileShadowItems: mobileShadowItems.length,
      culledMobileShadowItems,
      farLodSwappedTiles,
      culledBuildingOutlines,
      shadowsEnabled: Boolean(engine?.getShadowsEnabled?.()),
      postFxEnabled: Boolean(engine?.getPostFxEnabled?.()),
      renderPrefs: loadRenderPrefs(),
      streaming: streetStreamer && streetStreamer.userData ? streetStreamer.userData.stats || null : null,
    };
  }

  // 监听窗口缩放/多屏切换，保持 DPR 受当前档位 maxDpr 约束
  const win = env?.window ?? (typeof window !== 'undefined' ? window : null);
  const handleResize = () => applyDpr(resolveEffectiveProfile(profile));
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('resize', handleResize);
  }

  function getActiveRegistrars() {
    return createWorldCullRegistrars(
      detailCullItems,
      shadowCullItems,
      detailCullSeen,
      shadowCullSeen,
      mobileOverlayItems,
      mobileOverlaySeen,
      mobileShadowItems,
      mobileShadowSeen
    );
  }

  function purgeObjectsFromCullLists(objSet) {
    if (!objSet || objSet.size === 0) return;
    const filterInPlace = (arr, seen) => {
      let w = 0;
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (it && objSet.has(it.obj)) {
          seen.delete(it.obj);
          continue;
        }
        arr[w++] = it;
      }
      arr.length = w;
    };
    filterInPlace(detailCullItems, detailCullSeen);
    filterInPlace(shadowCullItems, shadowCullSeen);
    filterInPlace(mobileOverlayItems, mobileOverlaySeen);
    filterInPlace(mobileShadowItems, mobileShadowSeen);
  }

  /**
   * 增量注册动态流式挂载的 BuildingTile_tx_tz 精模网格，并与现有 FarLOD 无缝配对（零全场景重扫）
   */
  function registerBuildingTile(tileGroup) {
    if (!tileGroup) return false;
    const freshRec = buildTileRecord(tileGroup, 'building');
    if (!freshRec) return false;

    let idx = -1;
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i].kind === 'building' && tiles[i].obj === tileGroup) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) {
      freshRec.visible = tiles[idx].visible;
      tiles[idx] = freshRec;
    } else {
      tiles.push(freshRec);
      buildingTileCount++;
    }

    // 避免同一帧内 FarLOD 与刚加载的近景精模同时重叠渲染：先按当前视角决定初始态，下一帧立即精算
    if (freshRec.hasUnmanagedFarLod) {
      const cam = engine && engine.camera ? engine.camera : null;
      const baseFarLodR = Number.isFinite(profile.buildingFarLodRadius) ? profile.buildingFarLodRadius : 680;
      let wantFar = false;
      if (cam && cam.position) {
        const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
        const bx = cx < freshRec.minX ? freshRec.minX - cx : cx > freshRec.maxX ? cx - freshRec.maxX : 0;
        const by = cy < freshRec.minY ? freshRec.minY - cy : cy > freshRec.maxY ? cy - freshRec.maxY : 0;
        const bz = cz < freshRec.minZ ? freshRec.minZ - cz : cz > freshRec.maxZ ? cz - freshRec.maxZ : 0;
        wantFar = bx * bx + by * by + bz * bz > (baseFarLodR + BUILDING_FAR_LOD_HYSTERESIS) ** 2;
      }
      freshRec.usingFarLod = wantFar;
      for (let j = 0; j < freshRec.nearDetailMeshes.length; j++) {
        freshRec.nearDetailMeshes[j].visible = !wantFar;
      }
      for (let j = 0; j < freshRec.farLodMeshes.length; j++) {
        freshRec.farLodMeshes[j].visible = wantFar;
      }
    }

    const reg = getActiveRegistrars();
    tileGroup.traverse((node) => {
      if (!node || !node.isMesh || !node.castShadow || !node.geometry) return;
      const sp = computeObjectWorldSphere(node);
      if (sp) reg.pushMobileShadowItem(node, sp);
    });

    _forceCull = true;
    return true;
  }

  /**
   * 增量卸载移动端远距被回收的 BuildingTile 精模引用（防止泄漏已 dispose 的网格，同时保留 FarLOD 常驻可见）
   */
  function unregisterBuildingTileDetail(tileGroup) {
    if (!tileGroup) return false;
    let rec = null;
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i].kind === 'building' && tiles[i].obj === tileGroup) {
        rec = tiles[i];
        break;
      }
    }
    const purgeSet = new Set();
    if (rec) {
      for (let i = 0; i < rec.nearDetailMeshes.length; i++) purgeSet.add(rec.nearDetailMeshes[i]);
      for (let i = 0; i < rec.outlineLines.length; i++) purgeSet.add(rec.outlineLines[i]);
      for (let i = 0; i < rec.farLodMeshes.length; i++) {
        rec.farLodMeshes[i].visible = true;
      }
      rec.nearDetailMeshes = [];
      rec.outlineLines = [];
      rec.hasUnmanagedFarLod = false;
      rec.usingFarLod = false;
      rec.outlinesHiddenByPerf = false;
    } else if (Array.isArray(tileGroup.children)) {
      for (let i = 0; i < tileGroup.children.length; i++) {
        const ch = tileGroup.children[i];
        if (!ch) continue;
        const isFar =
          Boolean(ch.userData && (ch.userData.isBuildingFarLod === true || ch.userData.farLod === true)) ||
          BUILDING_FAR_LOD_RE.test(ch.name || '');
        if (isFar) {
          ch.visible = true;
        } else {
          purgeSet.add(ch);
        }
      }
    }
    purgeObjectsFromCullLists(purgeSet);
    _forceCull = true;
    return true;
  }

  /**
   * 增量注册动态流式加载的 RoadTile 网格与路缘折痕线（零全场景重扫）
   */
  function registerRoadTile(meshesOrGroup) {
    if (!meshesOrGroup) return 0;
    const reg = getActiveRegistrars();
    let count = 0;
    const handleOne = (node) => {
      if (!node) return;
      node.updateMatrixWorld(true);
      registerRoadSingleNode(node, reg);
      count++;
    };
    if (Array.isArray(meshesOrGroup)) {
      for (let i = 0; i < meshesOrGroup.length; i++) handleOne(meshesOrGroup[i]);
    } else if (meshesOrGroup.isMesh || meshesOrGroup.isLineSegments) {
      handleOne(meshesOrGroup);
    } else if (typeof meshesOrGroup.traverse === 'function') {
      meshesOrGroup.updateMatrixWorld(true);
      meshesOrGroup.traverse((n) => {
        if (n && (n.isMesh || n.isLineSegments)) handleOne(n);
      });
    }
    if (count > 0) _forceCull = true;
    return count;
  }

  function unregisterRoadMeshes(meshes) {
    if (!Array.isArray(meshes) || meshes.length === 0) return 0;
    const purgeSet = new Set(meshes);
    purgeObjectsFromCullLists(purgeSet);
    return purgeSet.size;
  }

  /**
   * 增量注册延迟/按需水合的外围地标、校园、万象城、柳宗元雕像或道路精雕升级片区（零全场景重扫）
   */
  function registerHydratedGroup(group, layerKind = 'landmark') {
    if (!group) return false;
    const reg = getActiveRegistrars();
    group.updateMatrixWorld(true);
    const kind = typeof layerKind === 'string' ? layerKind.trim().toLowerCase() : 'landmark';

    if (kind === 'landmark') {
      registerLandmarkSubtree(group, reg, typeof group.name === 'string' ? group.name : '', true);
    } else if (kind === 'school' || kind === 'schools') {
      registerSchoolsSubtree(group, reg);
    } else if (kind === 'mixc') {
      const msp = computeObjectWorldSphere(group);
      if (msp) reg.pushMobileItem(group, msp, 1100, Infinity);
      group.traverse((node) => {
        if (!node || !node.isMesh || !node.castShadow || !node.geometry) return;
        const sp = computeObjectWorldSphere(node);
        if (sp) {
          reg.pushShadowItem(node, sp);
          reg.pushMobileShadowItem(node, sp);
        }
      });
    } else if (kind === 'statue' || kind === 'liuzongyuan') {
      const lsp = computeObjectWorldSphere(group);
      if (lsp) reg.pushMobileItem(group, lsp, 850, Infinity);
      group.traverse((node) => {
        if (!node || !node.isMesh || !node.castShadow || !node.geometry) return;
        const sp = computeObjectWorldSphere(node);
        if (sp) {
          reg.pushShadowItem(node, sp);
          reg.pushMobileShadowItem(node, sp);
        }
      });
    } else if (kind === 'roadupgrade' || kind === 'road_upgrade') {
      registerRoadUpgradeSubtree(group, reg, roadUpgradeZones);
      visibleRoadUpgradeZones = roadUpgradeZones.length;
    } else {
      registerLandmarkSubtree(group, reg, typeof group.name === 'string' ? group.name : '', true);
    }

    _forceCull = true;
    return true;
  }

  // 初始化应用默认画质档位
  applyProfile(currentTier, false, { source: 'init' });

  return {
    detectQualityTier: (override) => detectQualityTier(override ?? env),
    getPlatform: () => ({ ...platform }),
    getQuality: () => currentTier,
    getTier: () => currentTier,
    getProfile: () => profile,
    getRenderPrefs: () => loadRenderPrefs(),
    setQuality,
    setAutoDowngradeEnabled,
    isAutoDowngradeEnabled: () => _autoDowngradeEnabled,
    onQualityChange,
    setCullEnabled,
    isCullEnabled: () => cullEnabled,
    update,
    forceCull: (focusPos, camera) => {
      _forceCull = true;
      update(0, focusPos, camera);
    },
    rescanTiles: () => {
      scanTiles();
      _forceCull = true;
    },
    registerBuildingTile,
    unregisterBuildingTileDetail,
    registerRoadTile,
    unregisterRoadMeshes,
    registerHydratedGroup,
    getTelemetry,
    dispose: () => {
      restoreMobileOverlayItems();
      if (engine && typeof engine.setPreRenderMobileEnforcer === 'function') {
        engine.setPreRenderMobileEnforcer(null);
      }
      _qualityListeners.clear();
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('resize', handleResize);
      }
    },
  };
}
