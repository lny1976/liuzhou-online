import { createPaletteSampler } from './AtmospherePalette.js';
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * 屏幕空间清透水彩墨线 + 电影浪漫调色统一后处理通道 (AnimeOutlinePass) — 缓存扁平扫描提速版
 * - 1× 逻辑 CSS 分辨率法线/深度目标（不乘 devicePixelRatio，省下 56%–75% 填充像素）
 * - 自动距离剔除 >95m 中远景建筑瓦片（BuildingTile_* / *_Tile_*）与远景独立网格，大幅削减法线 Pass drawCalls 并杜绝远景杂线
 * - 扁平对象缓存（0.35s 间隔或场景顶层变化时重扫），常规帧线性距离平方判定，彻底消除每帧 scene.traverse 递归开销
 * - 近景柔和插画描边距离衰减：
 *   * 近景 0..24m：清透低强度轮廓勾边（融入 65% 表面原色，压低内部折痕线）
 *   * 中景 24..62m：平滑渐淡
 *   * 远景 62..92m：平滑归零，与 95m 远景剔除无缝衔接
 * - 全屏统一电影浪漫调色（含天空、江水与远景）：胶片 S-Curve、粉蓝/薰衣草暗部微提、暖奶油高光柔滚、柔和自然 Vibrance 与极轻宽柔暗角
 * - 支持 `setTimeOfDay('day' | 'sunset' | 'night')` 与 `setAtmosphere(atmo)` 平滑联动；纯白膜 ('clay') 与低配 Mobile 自动跳过
 */

const OUTLINE_CULL_DIST = 74.0;
const OUTLINE_RENDER_FAR = 88.0;
const OUTLINE_INDOOR_CULL_DIST = 30.0;
const OUTLINE_INDOOR_RENDER_FAR = 38.0;
const OUTLINE_AERIAL_SKIP_Y = 420.0;

// 高层封闭室内（如 1802 室 y=53.8m）描边法线 Pass 跳过的室外地面图层（窗外景色 >90m 描边本就归零，主画面完全不变）
const INDOOR_HIGH_SKIP_ROOTS = new Set([
  'StreetChunkStreamer',
  'RoadNetworkLayer',
  'UrbanDistrictsLayer',
  'ViaductAndCreekBridgeLayer',
  'CrossRiverBridgesLayer',
  'TerrainAndRiverLayer',
  'BauhiniaBlossomLayer',
  'SkyMonorailLayer',
  'ProceduralBuildingsLayer',
  'PublicSchoolsLayer',
  'LiuzhouMixCLayer',
  'LiuZongyuanStatueLayer',
  'OrientalPearlTowerLayer',
  'CityLivingTraffic',
  'RiverRushCourse',
  'LiujiangFishingSystem',
  'LiuzhouNpcSystem',
  'O2OMerchantMarkers',
  'StreetBoardGamesSystem',
  'NightMarketRingToss',
  'GoldenAxisMicroLandmarks',
  'StreetSpeedTraps',
]);

// 远山/林冠簇、细碎高空吊架、远景 FarLOD 与纯隐藏折痕线无需进入描边法线 Pass
const OUTLINE_SKIP_LEAF_NAME_RE =
  /(?:ForestCanopy|ForestDarkCanopy|ForestMidCanopy|ForestLightCanopy|ForestTrunks|RiverTreeCrowns|TreeCrownLeaves|BauhiniaCanopy|CanopyDark|CanopyMid|CanopyLight|CanopyBlossom|MonorailCatwalkBrackets|RoadCurbCreaseLines|_FarLOD(?:$|_))/i;

// 1) 子节点各自带世界坐标的多实体动态容器（每帧按子项 position 做 78m 距离剔除）
const WORLD_POS_CHILD_ROOTS = new Set([
  'RemotePlayersRoot',
  'LiuzhouNpcSystem',
  'PlayerVehiclesRoot',
  'PlayerDynamicRoot',
  'O2OMerchantMarkers',
  'StreetBoardGamesSystem',
]);

// 2) 自身节点移动、子节点为局部坐标的玩家/载具/特效顶层节点（绝不按局部子坐标误剔除！）
const SELF_POS_DYNAMIC_ROOTS = new Set([
  'Player',
  'FirstPersonArms',
  'Motocompo',
  'PlayerNinebot',
  'PlayerAE86',
  'PlayerWulingMiniEV',
  'PlayerGubuNightVan',
  'PlayerLiujiangFlowerTruck',
  'PlayerBaojunE100',
  'PlayerYepCamper',
  'RX7SpiritR',
  'SkylineR34',
  'CountachLP400',
  'NVision74',
  'HondaCity',
  'LiujiangSilver',
  'AE86DriftSmoke',
  'CrashLaunchFX',

]);

// 3) 含 InstancedMesh 或世界坐标复合子树的动态系统容器（车流/异世界/街头道具/冲关赛道等）
const HYBRID_DYNAMIC_ROOTS = new Set([
  'CityLivingTraffic',
  'MidnightOtherworldRoot',
  'StreetPropsSystem',
  'RiverRushCourse',
  'Day1SpatialGuide',
  'RoadNavLuminousRibbon',
  'LiuzhouWeatherParticles',
  'CityLightHalos',
  'CityAdScreenOverlays',
  'InteractiveGateBarriers',
  'LiujiangFishingSystem',
  'NightMarketRingToss',
  'StreetSpeedTraps',
  'LiujiangWatercraftSystem',
  'CompanionPetSystemRoot',
  'AerialDroneSystemRoot',
  'RealEstateSystemRoot',
  'Apt1802_LivingAquarium',
]);

// 高频增删/移动的动态顶层根节点全集：绝不纳入静态全城结构签名或触发全城缓存重建
const DYNAMIC_ROOT_NAMES = new Set([
  ...WORLD_POS_CHILD_ROOTS,
  ...SELF_POS_DYNAMIC_ROOTS,
  ...HYBRID_DYNAMIC_ROOTS,
]);

const DYNAMIC_ROOT_PREFIXES = ['PlayerMoto_', 'PlayerCar_', 'PlayerVehicle_'];

function isSelfPosDynamicRoot(obj) {
  if (!obj) return false;
  const name = typeof obj.name === 'string' ? obj.name : '';
  if (SELF_POS_DYNAMIC_ROOTS.has(name)) return true;
  for (let i = 0; i < DYNAMIC_ROOT_PREFIXES.length; i++) {
    if (name.startsWith(DYNAMIC_ROOT_PREFIXES[i])) return true;
  }
  return false;
}

function isDynamicRoot(obj) {
  if (!obj) return false;
  if (obj.userData && obj.userData.isDynamicOutlineRoot === true) return true;
  const name = typeof obj.name === 'string' ? obj.name : '';
  if (DYNAMIC_ROOT_NAMES.has(name)) return true;
  for (let i = 0; i < DYNAMIC_ROOT_PREFIXES.length; i++) {
    if (name.startsWith(DYNAMIC_ROOT_PREFIXES[i])) return true;
  }
  return false;
}

// 流式街区容器节点：按单个 StreetChunk_* 惰性缓存跳过表与包围球，块增删零全城重扫
const STREAMED_CHUNKS_ROOT_NAME = 'StreamedStreetChunks';

const OUTLINE_TOD_PRESETS = Object.freeze({
  day: Object.freeze({
    inkColor: 0x3e466a,
    inkStrength: 0.24,
    saturationBoost: 1.03,
    gradeTint: 0xfefeff,
    shadowLiftColor: 0x7496e4,
    shadowLiftStrength: 0.012,
    highlightTint: 0xfff7ec,
  }),
  sunset: Object.freeze({
    inkColor: 0x563858,
    inkStrength: 0.20,
    saturationBoost: 1.08,
    gradeTint: 0xffead8,
    shadowLiftColor: 0x7660b8,
    shadowLiftStrength: 0.012,
    highlightTint: 0xffd8b2,
  }),
  night: Object.freeze({
    inkColor: 0x12203e,
    inkStrength: 0.11,
    saturationBoost: 1.05,
    gradeTint: 0xdde8ff,
    shadowLiftColor: 0x20408e,
    shadowLiftStrength: 0.005,
    highlightTint: 0xffe8c6,
  }),
});

const SKIP_OBJECT_NAMES = new Set([
  'GhibliSkyAndAtmosphere',
  'GhibliSkyDome',
  'SpringSkyDome',
  'BailiLiujiangSurface',
  'RiverBedPlate',
  'InlandPondsSurface',
  'MusicalFountain_WaterParticles',
  'MusicalFountain_MistParticles',
  'BauhiniaPetals',
  'BauhiniaFallingPetals',
  'StreetSakuraPetals',
  'SakuraParticles',
  'LiuzhouNightLightsLayer',
  'DebugInspectorHelpers',
  // 仅跳过极薄贴地标线贴片；所有实心道路、高架桥面与跨江桥面必须完整写入深度缓冲，严禁 X 光透视桥下桥墩与树木！
  'RoadMarkingsWhite',
  'RoadMarkingsYellow',
  'ViaductMarkingsWhite',
  'ViaductMarkingsYellow',
]);

const GROUP_CULL_PARENT_NAMES = new Set([
  'LandmarksLayer',
  'CrossRiverBridgesLayer',
  'SkyMonorailStations',
  'PublicSchoolsLayer',
]);

function isEffectivelyVisibleInScene(obj, scene) {
  let cur = obj;
  while (cur) {
    if (!cur.visible) return false;
    if (cur === scene) return true;
    cur = cur.parent;
  }
  return false;
}

function shouldSkipOutlineSubtree(obj) {
  if (!obj) return false;
  if (SKIP_OBJECT_NAMES.has(obj.name)) return true;
  if (obj.userData && (obj.userData.isOutline || obj.userData.skipAnimeOutline)) return true;
  return false;
}

function shouldSkipOutlineLeaf(obj) {
  if (!obj) return false;
  if (obj.isPoints || obj.isLine || obj.isSprite) return true;
  if (typeof obj.name === 'string' && obj.name && OUTLINE_SKIP_LEAF_NAME_RE.test(obj.name)) {
    return true;
  }
  if (obj.isMesh && obj.material) {
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    let allHidden = mats.length > 0;
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m) continue;
      if (m.visible !== false) allHidden = false;
      if (
        (m.userData && m.userData.isAnimeGlass) ||
        (m.transparent && m.opacity < 0.78) ||
        m.blending === THREE.AdditiveBlending ||
        m.depthWrite === false ||
        m.alphaTest > 0
      ) {
        return true;
      }
    }
    if (allHidden) return true;
  }
  return false;
}

function isTileGroupNode(obj) {
  if (!obj) return false;
  if (obj.parent && GROUP_CULL_PARENT_NAMES.has(obj.parent.name)) {
    return true;
  }
  const name = typeof obj.name === 'string' ? obj.name : '';
  if (!name) return false;
  return name.startsWith('BuildingTile_') || name.includes('_Tile_');
}

export class AnimeOutlinePass extends Pass {
  constructor(scene, camera, width, height, rtType = THREE.HalfFloatType) {
    super();
    this.scene = scene;
    this.camera = camera;
    this._timeOfDay = 'day';
    this._enforceLogicalSize = false;
    this._lastCulledCount = 0;
    this._indoorMode = false;

    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this._logicalWidth = w;
    this._logicalHeight = h;

    this.normalTarget = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: rtType || THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
    });

    this.normalOverrideMaterial = new THREE.MeshNormalMaterial({
      side: THREE.DoubleSide,
    });

    // 专用短远裁剪面描边相机（far 锁定 ~88m，无缝衔接 72m 淡出边界，24-bit 深度精度提升 200× 且硬件/视锥自动剔除全部远景网格）
    this._outlineCamera = new THREE.PerspectiveCamera();
    this._outlineCamState = { fov: -1, aspect: -1, near: -1, far: -1, zoom: -1 };
    this._outlineProjScreen = new THREE.Matrix4();
    this._outlineFrustum = new THREE.Frustum();

    // 零 GC 每帧复用临时对象
    this._prevClearColor = new THREE.Color();
    this._tmpRendererSize = new THREE.Vector2();
    this._camWorldPos = new THREE.Vector3();
    this._tmpBox = new THREE.Box3();
    this._tmpSubBox = new THREE.Box3();
    this._tmpSphere = new THREE.Sphere();
    this._tmpVec = new THREE.Vector3();
    this._hidden = [];

    // 扁平过滤缓存：静态全城只构建一次，仅在 invalidateCache() 或非动态图层结构变更时重建；
    // 动态节点（RemotePlayersRoot / LiuzhouNpcSystem）与流式街区（StreamedStreetChunks）独立轻量处理，彻底消除 350ms 全城递归重扫
    this._alwaysSkip = [];
    this._distCullable = [];
    this._indoorSkipTargets = [];
    this._nestedDynamicRoots = [];
    this._streetChunksRoot = null;
    this._cacheBuilt = false;
    this._cachedStructSig = -1;

    const initTod = OUTLINE_TOD_PRESETS.day;
    this.fsQuad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          tNormal: { value: this.normalTarget.texture },
          tDepth: { value: this.normalTarget.depthTexture },
          uResolution: { value: new THREE.Vector2(w, h) },
          uCameraNear: { value: camera.near },
          uCameraFar: { value: camera.far },
          uOutlineEnabled: { value: 1.0 },
          uViewUp: { value: new THREE.Vector3(0, 1, 0) },
          uInkColor: { value: new THREE.Color(initTod.inkColor) },
          uDepthThreshold: { value: 0.38 },
          uNormalThreshold: { value: 0.78 },
          uInkStrength: { value: initTod.inkStrength },
          uSaturationBoost: { value: initTod.saturationBoost },
          uGradeTint: { value: new THREE.Color(initTod.gradeTint) },
          uShadowLiftColor: { value: new THREE.Color(initTod.shadowLiftColor) },
          uShadowLiftStrength: { value: initTod.shadowLiftStrength },
          uHighlightTint: { value: new THREE.Color(initTod.highlightTint) },
          uCloudGrade: { value: 0.0 },
          uRainGrade: { value: 0.0 },
          uNightGrade: { value: 0.0 },
          uMistGrade: { value: 0.0 },
          uRainbowGrade: { value: 0.0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          #include <packing>

          uniform sampler2D tDiffuse;
          uniform sampler2D tNormal;
          uniform sampler2D tDepth;
          uniform vec2 uResolution;
          uniform float uCameraNear;
          uniform float uCameraFar;
          uniform float uOutlineEnabled;
          uniform vec3 uViewUp;
          uniform vec3 uInkColor;
          uniform float uDepthThreshold;
          uniform float uNormalThreshold;
          uniform float uInkStrength;
          uniform float uSaturationBoost;
          uniform vec3 uGradeTint;
          uniform vec3 uShadowLiftColor;
          uniform float uShadowLiftStrength;
          uniform vec3 uHighlightTint;
          uniform float uCloudGrade;
          uniform float uRainGrade;
          uniform float uNightGrade;
          uniform float uMistGrade;
          uniform float uRainbowGrade;

          varying vec2 vUv;

          float getLinearDepth(vec2 uv) {
            float fragCoordZ = texture2D(tDepth, uv).x;
            float viewZ = perspectiveDepthToViewZ(fragCoordZ, uCameraNear, uCameraFar);
            return -viewZ;
          }

          vec3 getNormal(vec2 uv) {
            return texture2D(tNormal, uv).rgb * 2.0 - 1.0;
          }

          void main() {
            vec4 baseColor = texture2D(tDiffuse, vUv);
            vec3 col = max(baseColor.rgb, vec3(0.0));

            float centerRawDepth = texture2D(tDepth, vUv).x;
            // 仅对近景实体（raw depth < 0.9999）执行柔和钢笔轮廓描边；天空、江面与 >88m 远景跳过描边但统一进入电影调色
            if (uOutlineEnabled > 0.5 && centerRawDepth < 0.9999) {
              vec2 texel = 1.0 / max(uResolution, vec2(1.0));
              float centerDepth = getLinearDepth(vUv);

              // 近景精致建筑钢笔勾边（0..24m 清晰凸显开窗/阳台/坡屋顶/红绿灯/龙门架/站台，24..72m 丝滑归零，远景天际线通透无黑团）
              float nearDetail = 1.0 - smoothstep(16.0, 24.0, centerDepth);
              float farFade = 1.0 - smoothstep(24.0, 72.0, centerDepth);
              float distStrength = farFade * farFade;
              // 锁定整数 1-texel 采样步长，彻底消除 NearestFilter 下分数像素偏移引起的水平扫描线拍频摩尔纹
              vec2 off = texel;

              // 4-tap Roberts Cross 深度与法线边缘检测
              float dTL = getLinearDepth(vUv + vec2(-off.x,  off.y));
              float dTR = getLinearDepth(vUv + vec2( off.x,  off.y));
              float dBL = getLinearDepth(vUv + vec2(-off.x, -off.y));
              float dBR = getLinearDepth(vUv + vec2( off.x, -off.y));

              float depthDiff = max(abs(dTL - dBR), abs(dTR - dBL));
              // 透视投影下任意纯平面（路面/人行道/广场/水面）的倒数深度 1/z 在屏幕空间严格线性：
              // 利用二阶差分剔除掠射角平面的连续斜坡梯度，仅保留真实物体轮廓深度跳变
              float invC = 1.0 / max(centerDepth, 0.01);
              float planarDevA = abs(1.0 / max(dTL, 0.01) + 1.0 / max(dBR, 0.01) - 2.0 * invC);
              float planarDevB = abs(1.0 / max(dTR, 0.01) + 1.0 / max(dBL, 0.01) - 2.0 * invC);
              float planarDepthDiff = max(planarDevA, planarDevB) * centerDepth * centerDepth;
              float effDepthDiff = min(depthDiff, planarDepthDiff);

              vec3 rawNC = getNormal(vUv);
              float nCLen = length(rawNC);
              vec3 nC = nCLen > 1e-4 ? rawNC / nCLen : vec3(0.0, 0.0, 1.0);
              vec3 nTL = getNormal(vUv + vec2(-off.x,  off.y));
              vec3 nTR = getNormal(vUv + vec2( off.x,  off.y));
              vec3 nBL = getNormal(vUv + vec2(-off.x, -off.y));
              vec3 nBR = getNormal(vUv + vec2( off.x, -off.y));

              float grazing = 1.0 - clamp(abs(nC.z), 0.0, 1.0);
              float relDepthThreshold = uDepthThreshold * (0.044 * centerDepth + 0.13) * (1.0 + 1.5 * grazing * grazing);
              float depthEdge = smoothstep(relDepthThreshold * 0.68, relDepthThreshold * 1.48, effDepthDiff);

              float nDiff = max(length(nTL - nBR), length(nTR - nBL));
              float normalEdge = smoothstep(uNormalThreshold, uNormalThreshold + 0.34, nDiff);

              // 柔和抑制水平朝上路面/高架桥面自身内部三角微折痕杂线，同时保留深度轮廓边与桥面实心遮挡
              float upAlign = abs(dot(nC, uViewUp));
              normalEdge *= mix(1.0, 0.20, smoothstep(0.86, 0.96, upAlign));

              // 近景 0..24m 清晰勾勒窗洞、挑出阳台、屋檐与市政设施结构线，中远景迅速退为纯粹外轮廓
              float normalWeight = mix(0.09, 0.24, nearDetail);
              float inkFactor = max(depthEdge * 0.85, normalEdge * normalWeight) * uInkStrength * distStrength;

              // 墨线融入 62% 表面原色，化作精致清透的新海诚建筑钢笔线（绝无生硬粗黑团）
              vec3 localInk = mix(uInkColor, col * 0.36, 0.62);
              col = mix(col, localInk, clamp(inkFactor, 0.0, 0.62));
            }

            // 统一零额外开销电影浪漫调色（覆盖全屏天空、江水与远景城市，无损透传 HDR > 1.0 能量供 Bloom 使用）
            float cloudG = clamp(uCloudGrade, 0.0, 1.0);
            float rainG = clamp(uRainGrade, 0.0, 1.0);
            float nightG = clamp(uNightGrade, 0.0, 1.0);
            float mistG = clamp(uMistGrade, 0.0, 1.0);
            float rainbowG = clamp(uRainbowGrade, 0.0, 1.0);
            float dayMask = 1.0 - smoothstep(0.30, 0.78, nightG);

            // 1. 电影级胶片 S-Curve 微对比（晴昼 0.17，晨雾柔润低反差 0.115，雨后彩虹清透利落 0.205，雨幕 0.24）
            vec3 sdr = clamp(col, 0.0, 1.0);
            vec3 sCurve = sdr * sdr * (3.0 - 2.0 * sdr);
            vec3 hdrExcess = max(col - 1.0, 0.0);
            float sCurveMix = clamp(0.17 + cloudG * 0.025 + rainG * 0.07 - mistG * 0.055 + rainbowG * 0.035, 0.08, 0.28);
            col = mix(sdr, sCurve, sCurveMix) + hdrExcess;

            // 2. 天气联动暗部微提与高光色调呵护（晨雾珠光柔纱 / 雨后彩虹清澈暗部 / 阴天冷银 / 雨天青靛）
            float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
            float sw = 1.0 - clamp(luma / 0.26, 0.0, 1.0);
            float shadowWeight = sw * sw;
            vec3 effShadowCol = mix(uShadowLiftColor, vec3(0.32, 0.45, 0.68), cloudG * 0.68);
            vec3 rainShadowCol = mix(vec3(0.22, 0.42, 0.66), vec3(0.10, 0.22, 0.50), nightG);
            effShadowCol = mix(effShadowCol, rainShadowCol, rainG * 0.84);
            vec3 mistShadowCol = mix(vec3(0.76, 0.86, 0.88), vec3(0.18, 0.28, 0.44), nightG);
            effShadowCol = mix(effShadowCol, mistShadowCol, mistG * 0.78);
            float effShadowStr = uShadowLiftStrength + cloudG * 0.006 * dayMask + rainG * mix(0.011, 0.005, nightG) + mistG * mix(0.024, 0.008, nightG);
            effShadowStr *= (1.0 - rainbowG * 0.35);
            col += effShadowCol * (shadowWeight * effShadowStr);

            // 柳江晨雾柔润珠光空气微纱（低反差梦幻散射，夜间自然收敛）
            if (mistG > 0.001) {
              vec3 mistVeilCol = mix(vec3(0.92, 0.96, 0.95), vec3(0.16, 0.24, 0.38), nightG);
              float veilWeight = mistG * mix(0.036, 0.012, nightG) * (1.0 - clamp(luma * 0.55, 0.0, 0.75));
              col = mix(col, max(col, mistVeilCol), veilWeight);
            }

            float hiMask = smoothstep(0.42, 1.32, luma);
            vec3 effHiTint = mix(uHighlightTint, vec3(0.93, 0.96, 1.00), cloudG * 0.65 * dayMask);
            vec3 rainHiTint = mix(vec3(0.90, 0.96, 1.00), vec3(1.00, 0.93, 0.84), nightG);
            effHiTint = mix(effHiTint, rainHiTint, rainG * 0.72);
            effHiTint = mix(effHiTint, mix(vec3(0.99, 0.99, 0.96), vec3(0.88, 0.93, 1.00), nightG), mistG * 0.68);
            effHiTint = mix(effHiTint, vec3(1.02, 0.99, 0.95), rainbowG * 0.55 * dayMask);
            col *= mix(vec3(1.0), effHiTint, hiMask * (0.22 + mistG * 0.06));

            // 3. 随 24h 时辰与 6 态天气平滑过渡的电影氛围主色偏
            vec3 rainGradeCol = mix(vec3(0.824, 0.894, 0.957), vec3(0.769, 0.847, 0.973), nightG);
            vec3 effGradeTint = mix(uGradeTint, vec3(0.91, 0.95, 1.00), cloudG * 0.55 * dayMask);
            effGradeTint = mix(effGradeTint, rainGradeCol, rainG * 0.85);
            vec3 mistGradeCol = mix(vec3(0.93, 0.97, 0.96), vec3(0.84, 0.90, 0.96), nightG);
            effGradeTint = mix(effGradeTint, mistGradeCol, mistG * 0.65);
            effGradeTint = mix(effGradeTint, vec3(1.01, 1.00, 0.99), rainbowG * 0.45 * dayMask);
            float gradeWeight = 0.24 + cloudG * 0.05 + rainG * 0.14 + mistG * 0.06;
            col *= mix(vec3(1.0), effGradeTint, gradeWeight);

            // 4. 天气感知自然鲜明度 Vibrance（晨雾柔化 ~0.91，阴天 ~0.94，白日雨 ~0.86，雨夜 ~1.04，雨后彩虹清澈透亮 +0.06）
            float maxC = max(col.r, max(col.g, col.b));
            float minC = min(col.r, min(col.g, col.b));
            float satEst = (maxC - minC) / (maxC + 0.001);
            float effSat = mix(uSaturationBoost, mix(0.94, 1.02, nightG), cloudG * 0.92);
            effSat = mix(effSat, mix(0.86, 1.04, nightG), rainG);
            effSat = mix(effSat, mix(0.91, 0.98, nightG), mistG * 0.88);
            effSat += rainbowG * 0.06;
            float satDelta = effSat - 1.0;
            float vibBoost = satDelta >= 0.0
              ? satDelta * (1.0 - clamp(satEst, 0.0, 1.0) * 0.65)
              : satDelta * mix(0.65, 1.25, clamp(satEst, 0.0, 1.0));
            float luma2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = max(mix(vec3(luma2), col, 1.0 + vibBoost), vec3(0.0));

            // 5. 湿润电影宽柔暗角（晴天 0.11，晨雾舒展 0.085，阴天 0.125，雨幕 0.16）
            vec2 vigUv = vUv - 0.5;
            float vigDist = dot(vigUv, vigUv);
            float vigStrength = clamp(0.11 + cloudG * 0.015 + rainG * 0.05 - mistG * 0.025 + rainbowG * 0.01, 0.06, 0.20);
            float vignette = 1.0 - smoothstep(0.14, 0.62, vigDist) * vigStrength;
            col *= vignette;

            gl_FragColor = vec4(col, baseColor.a);
          }
        `,
      })
    );
    this._samplePalette = createPaletteSampler(this.fsQuad.material.uniforms, OUTLINE_TOD_PRESETS, {
      uInkColor: 'inkColor',
      uInkStrength: 'inkStrength',
      uSaturationBoost: 'saturationBoost',
      uGradeTint: 'gradeTint',
      uShadowLiftColor: 'shadowLiftColor',
      uShadowLiftStrength: 'shadowLiftStrength',
      uHighlightTint: 'highlightTint',
    });
  }

  setAtmosphere(atmo) {
    if (!atmo) return;
    this._timeOfDay = atmo.discreteTod || this._timeOfDay;
    this._samplePalette(atmo.palettePosition);
    const u = this.fsQuad.material.uniforms;
    const cloud = Math.max(0, Math.min(1, Number(atmo.cloudCover) || 0));
    const rain = Math.max(0, Math.min(1, Number(atmo.rainIntensity) || 0));
    const night = Math.max(0, Math.min(1, Number(atmo.nightGlow) || 0));
    const mist = Math.max(0, Math.min(1, Number(atmo.mistIntensity) || 0));
    const rainbow = Math.max(0, Math.min(1, Number(atmo.rainbowIntensity) || 0));
    const rawCloud = Math.max(0, Math.min(1, (cloud - 0.16) / 0.46));
    const weatherOverride = Math.max(0, Math.min(1, Math.max(rain * 1.45, mist * 0.9, rainbow * 0.9)));
    u.uCloudGrade.value = rawCloud * (1.0 - weatherOverride);
    u.uRainGrade.value = rain;
    u.uNightGrade.value = night;
    u.uMistGrade.value = mist;
    u.uRainbowGrade.value = rainbow;
  }

  setTimeOfDay(tod) {
    const key = typeof tod === 'string' ? tod.trim().toLowerCase() : 'day';
    const preset = OUTLINE_TOD_PRESETS[key] || OUTLINE_TOD_PRESETS.day;
    this._timeOfDay = key in OUTLINE_TOD_PRESETS ? key : 'day';
    const u = this.fsQuad.material.uniforms;
    u.uInkColor.value.setHex(preset.inkColor);
    u.uInkStrength.value = preset.inkStrength;
    u.uSaturationBoost.value = preset.saturationBoost;
    u.uGradeTint.value.setHex(preset.gradeTint);
    u.uShadowLiftColor.value.setHex(preset.shadowLiftColor);
    u.uShadowLiftStrength.value = preset.shadowLiftStrength;
    u.uHighlightTint.value.setHex(preset.highlightTint);
    u.uCloudGrade.value = 0.0;
    u.uRainGrade.value = 0.0;
    u.uNightGrade.value = this._timeOfDay === 'night' ? 1.0 : this._timeOfDay === 'sunset' ? 0.35 : 0.0;
    u.uMistGrade.value = 0.0;
    u.uRainbowGrade.value = 0.0;
    return this._timeOfDay;
  }

  getTimeOfDay() {
    return this._timeOfDay;
  }

  /**
   * 显式按 1× 逻辑 CSS 分辨率设置法线/深度目标尺寸（避免 EffectComposer.setSize 按 pixelRatio 放大）
   */
  setLogicalSize(width, height) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this._enforceLogicalSize = true;
    this._logicalWidth = w;
    this._logicalHeight = h;
    if (this.normalTarget.width !== w || this.normalTarget.height !== h) {
      this.normalTarget.setSize(w, h);
    }
    this.fsQuad.material.uniforms.uResolution.value.set(w, h);
  }

  setSize(width, height) {
    // 若已启用逻辑分辨率锁定，忽略 EffectComposer 乘以 pixelRatio 后的过采样尺寸
    if (this._enforceLogicalSize) return;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this._logicalWidth = w;
    this._logicalHeight = h;
    if (this.normalTarget.width !== w || this.normalTarget.height !== h) {
      this.normalTarget.setSize(w, h);
    }
    this.fsQuad.material.uniforms.uResolution.value.set(w, h);
  }

  getNormalTargetSize() {
    return [this.normalTarget.width, this.normalTarget.height];
  }

  getLastCulledCount() {
    return this._lastCulledCount;
  }

  setIndoorMode(enabled) {
    this._indoorMode = Boolean(enabled);
    return this._indoorMode;
  }

  _sphereInOutlineFrustum(cx, cy, cz, r) {
    const planes = this._outlineFrustum.planes;
    for (let i = 0; i < 6; i++) {
      const p = planes[i];
      const n = p.normal;
      if (n.x * cx + n.y * cy + n.z * cz + p.constant < -r) {
        return false;
      }
    }
    return true;
  }

  _syncOutlineCamera(effFar) {
    const src = this.camera;
    const dst = this._outlineCamera;
    dst.position.copy(src.position);
    dst.quaternion.copy(src.quaternion);
    dst.scale.copy(src.scale);
    dst.matrixWorld.copy(src.matrixWorld);
    dst.matrixWorldInverse.copy(src.matrixWorldInverse);
    dst.layers.mask = src.layers.mask;

    const near = src.near;
    const far = Math.min(src.far, Math.max(near + 8.0, effFar));
    const st = this._outlineCamState;
    if (
      st.fov !== src.fov ||
      st.aspect !== src.aspect ||
      st.near !== near ||
      st.far !== far ||
      st.zoom !== src.zoom
    ) {
      dst.fov = src.fov;
      dst.aspect = src.aspect;
      dst.near = near;
      dst.far = far;
      dst.zoom = src.zoom;
      dst.updateProjectionMatrix();
      st.fov = src.fov;
      st.aspect = src.aspect;
      st.near = near;
      st.far = far;
      st.zoom = src.zoom;
    }
    this._outlineProjScreen.multiplyMatrices(dst.projectionMatrix, dst.matrixWorldInverse);
    this._outlineFrustum.setFromProjectionMatrix(this._outlineProjScreen);
    return dst;
  }

  _getTileCullSphere(tileGroup) {
    const ud = tileGroup.userData || (tileGroup.userData = {});
    if (ud._outlineTileSphere !== undefined) {
      return ud._outlineTileSphere;
    }

    const box = this._tmpBox;
    box.makeEmpty();
    let hasGeo = false;

    const visit = (node) => {
      if (!node) return;
      if (node.isInstancedMesh && node.geometry) {
        const count = node.count || 0;
        const arr = node.instanceMatrix && node.instanceMatrix.array;
        if (count > 0 && arr) {
          const geo = node.geometry;
          if (!geo.boundingSphere) geo.computeBoundingSphere();
          const pad = geo.boundingSphere && Number.isFinite(geo.boundingSphere.radius)
            ? geo.boundingSphere.radius
            : 2.0;
          const step = count > 256 ? Math.ceil(count / 128) : 1;
          for (let i = 0; i < count; i += step) {
            const o = i * 16;
            this._tmpVec.set(arr[o + 12], arr[o + 13], arr[o + 14]).applyMatrix4(node.matrixWorld);
            this._tmpSubBox.min.set(this._tmpVec.x - pad, this._tmpVec.y - pad, this._tmpVec.z - pad);
            this._tmpSubBox.max.set(this._tmpVec.x + pad, this._tmpVec.y + pad, this._tmpVec.z + pad);
            box.union(this._tmpSubBox);
            hasGeo = true;
          }
        }
        return;
      }
      if (node.isMesh && node.geometry) {
        const geo = node.geometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
          this._tmpSubBox.copy(geo.boundingBox).applyMatrix4(node.matrixWorld);
          box.union(this._tmpSubBox);
          hasGeo = true;
        }
        return;
      }
      const ch = node.children;
      if (ch && ch.length > 0) {
        for (let i = 0; i < ch.length; i++) visit(ch[i]);
      }
    };

    tileGroup.updateMatrixWorld(true);
    visit(tileGroup);

    if (!hasGeo || box.isEmpty()) {
      ud._outlineTileSphere = null;
      return null;
    }

    box.getBoundingSphere(this._tmpSphere);
    const cached = {
      cx: this._tmpSphere.center.x,
      cy: this._tmpSphere.center.y,
      cz: this._tmpSphere.center.z,
      r: this._tmpSphere.radius,
    };
    ud._outlineTileSphere = cached;
    return cached;
  }

  invalidateCache() {
    this._cacheBuilt = false;
  }

  _computeSceneStructSig() {
    const ch = this.scene.children;
    let sig = 17;
    let staticTopCount = 0;
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (!c) continue;
      // 跳过玩家/载具/NPC/车流/异世界/道具/冲关等高频动态根节点，避免召车/换装/道具增删触发全城缓存重建
      if (isDynamicRoot(c)) continue;
      staticTopCount += 1;
      sig = (sig * 31 + (c.id | 0)) | 0;
      if (c.name === 'LiuzhouMapRoot') {
        const layers = c.children;
        const len = layers ? layers.length : 0;
        sig = (sig * 31 + len) | 0;
        for (let j = 0; j < len; j++) {
          sig = (sig * 31 + (layers[j].id | 0)) | 0;
        }
      }
    }
    return (sig ^ (staticTopCount * 131)) | 0;
  }

  _getMeshCullSphere(mesh) {
    if (!mesh.geometry) return null;
    if (mesh.isInstancedMesh) {
      const wb = mesh.userData && mesh.userData.worldBox;
      if (wb && !wb.isEmpty()) {
        wb.getBoundingSphere(this._tmpSphere);
        const worldR = this._tmpSphere.radius;
        if (!Number.isFinite(worldR) || worldR > 1600) return null;
        return {
          obj: mesh,
          cx: this._tmpSphere.center.x,
          cy: this._tmpSphere.center.y,
          cz: this._tmpSphere.center.z,
          r: worldR,
        };
      }
      const sp = this._getTileCullSphere(mesh);
      if (!sp || !Number.isFinite(sp.r) || sp.r > 1600) return null;
      return {
        obj: mesh,
        cx: sp.cx,
        cy: sp.cy,
        cz: sp.cz,
        r: sp.r,
      };
    }
    const geo = mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const bs = geo.boundingSphere;
    if (!bs || !Number.isFinite(bs.radius)) return null;

    const m = mesh.matrixWorld.elements;
    const sx = Math.hypot(m[0], m[1], m[2]);
    const sy = Math.hypot(m[4], m[5], m[6]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    const maxScale = Math.max(sx, sy, sz);
    const worldR = bs.radius * maxScale;

    // 超大跨度地形/全城底板不做远距剔除
    if (worldR > 1600) return null;

    this._tmpVec.copy(bs.center).applyMatrix4(mesh.matrixWorld);
    return {
      obj: mesh,
      cx: this._tmpVec.x,
      cy: this._tmpVec.y,
      cz: this._tmpVec.z,
      r: worldR,
    };
  }

  _rebuildFilterCache(structSig) {
    const alwaysSkip = this._alwaysSkip;
    const distCullable = this._distCullable;
    const indoorSkipTargets = this._indoorSkipTargets;
    const nestedDynamicRoots = this._nestedDynamicRoots;
    alwaysSkip.length = 0;
    distCullable.length = 0;
    indoorSkipTargets.length = 0;
    nestedDynamicRoots.length = 0;
    this._streetChunksRoot = null;

    this.scene.updateMatrixWorld(false);

    const scan = (obj, inStaticMap) => {
      if (!obj) return;
      if (INDOOR_HIGH_SKIP_ROOTS.has(obj.name)) {
        indoorSkipTargets.push(obj);
      }
      if (isDynamicRoot(obj)) {
        // 顶层动态根节点由 render() 的 scene.children 循环直接处理；
        // 嵌套在静态图层/地标子树内的动态根节点（如 1802 鱼缸）登记进 _nestedDynamicRoots，避免懒加载子网格漏跳过描边
        if (obj.parent && obj.parent !== this.scene) {
          nestedDynamicRoots.push(obj);
        }
        return;
      }
      if (obj.name === STREAMED_CHUNKS_ROOT_NAME) {
        this._streetChunksRoot = obj;
        return;
      }
      if (shouldSkipOutlineSubtree(obj)) {
        alwaysSkip.push(obj);
        return;
      }
      const staticBranch = inStaticMap || obj.name === 'LiuzhouMapRoot';
      if (staticBranch && isTileGroupNode(obj)) {
        const sp = this._getTileCullSphere(obj);
        if (sp && sp.r <= 1600) {
          distCullable.push({
            obj,
            cx: sp.cx,
            cy: sp.cy,
            cz: sp.cz,
            r: sp.r,
          });
        }
      }
      if (shouldSkipOutlineLeaf(obj)) {
        alwaysSkip.push(obj);
        return;
      }
      // 仅对 LiuzhouMapRoot 内的静态城市网格（含静态 InstancedMesh）做世界坐标距离+视锥缓存，避免玩家/载具移动后被旧坐标误剔除
      if (staticBranch && obj.isMesh) {
        const entry = this._getMeshCullSphere(obj);
        if (entry) distCullable.push(entry);
      }
      const children = obj.children;
      if (children && children.length > 0) {
        for (let i = 0; i < children.length; i++) {
          scan(children[i], staticBranch);
        }
      }
    };

    scan(this.scene, false);
    this._cacheBuilt = true;
    this._cachedStructSig = structSig;
  }

  _getChunkCache(chunk) {
    const ud = chunk.userData || (chunk.userData = {});
    const childCount = chunk.children ? chunk.children.length : 0;
    let cache = ud._outlineChunkCache;
    if (cache && cache.childCount === childCount) {
      return cache;
    }
    const skip = [];
    const subCull = [];
    chunk.updateMatrixWorld(true);
    const scanChunk = (node) => {
      if (!node) return;
      if (shouldSkipOutlineSubtree(node) || shouldSkipOutlineLeaf(node)) {
        skip.push(node);
        return;
      }
      if (node !== chunk && node.isMesh && node.geometry) {
        const entry = this._getMeshCullSphere(node);
        if (entry) subCull.push(entry);
        return;
      }
      const ch = node.children;
      if (ch && ch.length > 0) {
        for (let i = 0; i < ch.length; i++) scanChunk(ch[i]);
      }
    };
    scanChunk(chunk);
    const sp = this._getTileCullSphere(chunk);
    let r = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (sp) {
      r = sp.r;
      cx = sp.cx;
      cy = sp.cy;
      cz = sp.cz;
    }
    cache = { childCount, skip, subCull, hasSphere: Boolean(sp), cx, cy, cz, r };
    ud._outlineChunkCache = cache;
    return cache;
  }

  _hideDynamicSubtreeLeaves(obj, hidden) {
    if (!obj || !obj.visible) return;
    if (shouldSkipOutlineSubtree(obj) || shouldSkipOutlineLeaf(obj)) {
      obj.visible = false;
      hidden.push(obj);
      return;
    }
    const ch = obj.children;
    if (ch && ch.length > 0) {
      for (let i = 0; i < ch.length; i++) {
        this._hideDynamicSubtreeLeaves(ch[i], hidden);
      }
    }
  }

  _processHybridDynamicNode(node, camX, camY, camZ, hidden) {
    if (!node || !node.visible) return 0;
    if (shouldSkipOutlineSubtree(node) || shouldSkipOutlineLeaf(node)) {
      node.visible = false;
      hidden.push(node);
      return 0;
    }

    // InstancedMesh（如 CityLivingTraffic 车流与江面船队、StreetPropsSystem 道具）：扫描实例世界位置，全员超出距离直接整批剔除
    if (node.isInstancedMesh) {
      const count = node.count || 0;
      if (count <= 0) {
        node.visible = false;
        hidden.push(node);
        return 1;
      }
      const arr = node.instanceMatrix && node.instanceMatrix.array;
      if (arr && count <= 512) {
        const wm = node.matrixWorld && node.matrixWorld.elements;
        const ox = wm ? wm[12] : 0;
        const oy = wm ? wm[13] : 0;
        const oz = wm ? wm[14] : 0;
        const limitSq = (OUTLINE_CULL_DIST + 18.0) * (OUTLINE_CULL_DIST + 18.0);
        let anyNear = false;
        for (let i = 0; i < count; i++) {
          const o = i * 16;
          // 跳过被缩放至 0 或隐藏到地底极深处的占位实例
          const sx = arr[o];
          const sy = arr[o + 5];
          const sz = arr[o + 10];
          if (sx === 0 && sy === 0 && sz === 0) continue;
          const dx = arr[o + 12] + ox - camX;
          const dy = arr[o + 13] + oy - camY;
          const dz = arr[o + 14] + oz - camZ;
          if (dx * dx + dy * dy + dz * dz <= limitSq) {
            anyNear = true;
            break;
          }
        }
        if (!anyNear) {
          node.visible = false;
          hidden.push(node);
          return 1;
        }
      }
      return 0;
    }

    // 独立动态网格：仅对尺寸明确（半径 < 200m）的网格按世界包围球做远距剔除
    if (node.isMesh && node.geometry) {
      const geo = node.geometry;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const bs = geo.boundingSphere;
      if (bs && Number.isFinite(bs.radius) && bs.radius > 0 && bs.radius < 200) {
        const wm = node.matrixWorld && node.matrixWorld.elements;
        if (wm) {
          const sx = Math.hypot(wm[0], wm[1], wm[2]);
          const sy = Math.hypot(wm[4], wm[5], wm[6]);
          const sz = Math.hypot(wm[8], wm[9], wm[10]);
          const worldR = bs.radius * Math.max(sx, sy, sz);
          if (worldR < 200) {
            this._tmpVec.copy(bs.center).applyMatrix4(node.matrixWorld);
            const dx = this._tmpVec.x - camX;
            const dy = this._tmpVec.y - camY;
            const dz = this._tmpVec.z - camZ;
            const limit = OUTLINE_CULL_DIST + worldR;
            if (dx * dx + dy * dy + dz * dz > limit * limit) {
              node.visible = false;
              hidden.push(node);
              return 1;
            }
          }
        }
      }
    }

    let culled = 0;
    const ch = node.children;
    if (ch && ch.length > 0) {
      for (let i = 0; i < ch.length; i++) {
        culled += this._processHybridDynamicNode(ch[i], camX, camY, camZ, hidden);
      }
    }
    return culled;
  }

  _processDynamicRoot(root, camX, camY, camZ, hidden) {
    // 描边使用不受灯光影响的法线材质。剔除灯光无助于减少绘制，
    // 反而会让主画面和描边的光源数量交替变化，使全城材质每帧重新选择程序。
    if (!root || !root.visible || root.isLight) return 0;
    if (shouldSkipOutlineSubtree(root) || shouldSkipOutlineLeaf(root)) {
      root.visible = false;
      hidden.push(root);
      return 0;
    }

    // 1) 单实体动态节点（玩家与玩家载具）：按自身世界坐标决定是否整车剔除，近景仅隐藏透明/灯锥等子叶
    if (isSelfPosDynamicRoot(root)) {
      if (root.name !== 'Player' && root.name !== 'FirstPersonArms' && root.position) {
        const dx = root.position.x - camX;
        const dy = root.position.y - camY;
        const dz = root.position.z - camZ;
        const selfMaxSq = (OUTLINE_CULL_DIST + 8.0) * (OUTLINE_CULL_DIST + 8.0);
        if (dx * dx + dy * dy + dz * dz > selfMaxSq) {
          root.visible = false;
          hidden.push(root);
          return 1;
        }
      }
      this._hideDynamicSubtreeLeaves(root, hidden);
      return 0;
    }

    // 2) 复合/实例化动态容器（车流、异世界、街头道具、冲关、游艇、萌宠、无人机等）：支持远景剔除与新增透明子网格过滤
    if (
      HYBRID_DYNAMIC_ROOTS.has(root.name) ||
      (root.userData?.isDynamicOutlineRoot === true && !WORLD_POS_CHILD_ROOTS.has(root.name))
    ) {
      return this._processHybridDynamicNode(root, camX, camY, camZ, hidden);
    }

    // 3) 世界坐标子项集合（RemotePlayersRoot / LiuzhouNpcSystem / PlayerVehiclesRoot 等）：O(k) 轻量逐项距离剔除
    const children = root.children;
    if (!children || children.length === 0) return 0;
    let culled = 0;
    const maxDistSq = (OUTLINE_CULL_DIST + 4.0) * (OUTLINE_CULL_DIST + 4.0);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child || !child.visible) continue;
      if (shouldSkipOutlineSubtree(child) || shouldSkipOutlineLeaf(child)) {
        child.visible = false;
        hidden.push(child);
        continue;
      }
      const pos = child.position;
      if (pos) {
        const dx = pos.x - camX;
        const dy = pos.y - camY;
        const dz = pos.z - camZ;
        if (dx * dx + dy * dy + dz * dz > maxDistSq) {
          child.visible = false;
          hidden.push(child);
          culled += 1;
          continue;
        }
      }
      this._hideDynamicSubtreeLeaves(child, hidden);
    }
    return culled;
  }

  _processStreamedStreetChunks(camX, camY, camZ, cullDist, hidden) {
    const root = this._streetChunksRoot;
    if (!root || !root.visible) return 0;
    const chunks = root.children;
    if (!chunks || chunks.length === 0) return 0;
    let culled = 0;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (!chunk || !chunk.visible) continue;
      const cache = this._getChunkCache(chunk);
      if (cache.hasSphere) {
        const dx = cache.cx - camX;
        const dy = cache.cy - camY;
        const dz = cache.cz - camZ;
        const lim = cullDist + cache.r;
        if (
          dx * dx + dy * dy + dz * dz > lim * lim ||
          !this._sphereInOutlineFrustum(cache.cx, cache.cy, cache.cz, cache.r)
        ) {
          chunk.visible = false;
          hidden.push(chunk);
          culled += 1;
          continue;
        }
      }
      const skip = cache.skip;
      for (let j = 0; j < skip.length; j++) {
        const obj = skip[j];
        if (obj.visible) {
          obj.visible = false;
          hidden.push(obj);
        }
      }
      const subCull = cache.subCull;
      for (let j = 0; j < subCull.length; j++) {
        const e = subCull[j];
        const obj = e.obj;
        if (!obj.visible) continue;
        const sdx = e.cx - camX;
        const sdy = e.cy - camY;
        const sdz = e.cz - camZ;
        const slim = cullDist + e.r;
        if (
          sdx * sdx + sdy * sdy + sdz * sdz > slim * slim ||
          !this._sphereInOutlineFrustum(e.cx, e.cy, e.cz, e.r)
        ) {
          obj.visible = false;
          hidden.push(obj);
          culled += 1;
        }
      }
    }
    return culled;
  }

  render(renderer, writeBuffer, readBuffer) {
    // 0. 强制同步法线/深度目标为 1× 逻辑 CSS 分辨率（杜绝 DPR 过采样浪费填充率）
    if (renderer && typeof renderer.getSize === 'function') {
      renderer.getSize(this._tmpRendererSize);
      const cssW = Math.max(1, Math.floor(this._tmpRendererSize.x));
      const cssH = Math.max(1, Math.floor(this._tmpRendererSize.y));
      if (this.normalTarget.width !== cssW || this.normalTarget.height !== cssH) {
        this.setLogicalSize(cssW, cssH);
      }
    }

    this.camera.updateMatrixWorld();
    this._camWorldPos.setFromMatrixPosition(this.camera.matrixWorld);
    const camX = this._camWorldPos.x;
    const camY = this._camWorldPos.y;
    const camZ = this._camWorldPos.z;

    const uniforms = this.fsQuad.material.uniforms;

    // 0b. 高空鸟瞰（>420m 或近平面 >= 74m）无任何实体在 72m 描边距离内：直接零绘制跳过法线 Pass，保留全屏电影调色！
    if (camY > OUTLINE_AERIAL_SKIP_Y || this.camera.near >= OUTLINE_CULL_DIST) {
      this._lastCulledCount = 0;
      uniforms.tDiffuse.value = readBuffer.texture;
      uniforms.uOutlineEnabled.value = 0.0;
      if (this.renderToScreen) {
        renderer.setRenderTarget(null);
      } else {
        renderer.setRenderTarget(writeBuffer);
        if (this.clear) renderer.clear();
      }
      this.fsQuad.render(renderer);
      return;
    }

    const indoorHighRise = this._indoorMode && camY >= 28.0;
    const effCullDist = indoorHighRise ? OUTLINE_INDOOR_CULL_DIST : OUTLINE_CULL_DIST;
    const effRenderFar = indoorHighRise ? OUTLINE_INDOOR_RENDER_FAR : OUTLINE_RENDER_FAR;
    const outlineCam = this._syncOutlineCamera(effRenderFar);

    // 1. 静态扁平过滤缓存仅在首次、显式 invalidateCache() 或非动态图层变更时构建（零 350ms 全城重扫）
    const structSig = this._computeSceneStructSig();
    if (!this._cacheBuilt || structSig !== this._cachedStructSig) {
      this._rebuildFilterCache(structSig);
    }

    const hidden = this._hidden;
    hidden.length = 0;
    let culled = 0;

    if (indoorHighRise) {
      const indoorSkip = this._indoorSkipTargets;
      for (let i = 0; i < indoorSkip.length; i++) {
        const obj = indoorSkip[i];
        if (obj.visible) {
          obj.visible = false;
          hidden.push(obj);
          culled += 1;
        }
      }
    }

    const alwaysSkip = this._alwaysSkip;
    for (let i = 0; i < alwaysSkip.length; i++) {
      const obj = alwaysSkip[i];
      if (obj.visible) {
        obj.visible = false;
        hidden.push(obj);
      }
    }

    const distCullable = this._distCullable;
    for (let i = 0; i < distCullable.length; i++) {
      const e = distCullable[i];
      const obj = e.obj;
      if (!obj.visible) continue;
      const dx = e.cx - camX;
      const dy = e.cy - camY;
      const dz = e.cz - camZ;
      const lim = effCullDist + e.r;
      if (
        dx * dx + dy * dy + dz * dz > lim * lim ||
        !this._sphereInOutlineFrustum(e.cx, e.cy, e.cz, e.r)
      ) {
        obj.visible = false;
        hidden.push(obj);
        culled += 1;
      }
    }

    // 1b. 流式街区按单块惰性缓存 + 视锥过滤
    if (!indoorHighRise) {
      culled += this._processStreamedStreetChunks(camX, camY, camZ, effCullDist, hidden);
    }

    // 1c. 动态顶层根节点（玩家/载具/NPC/联机/车流/异世界/道具/冲关/房产/游艇/萌宠/无人机等）每帧仅轻量过滤自身节点，绝不触发全城缓存重建
    const topChildren = this.scene.children;
    for (let i = 0; i < topChildren.length; i++) {
      const top = topChildren[i];
      if (!top || !top.visible) continue;
      if (indoorHighRise && INDOOR_HIGH_SKIP_ROOTS.has(top.name)) {
        top.visible = false;
        hidden.push(top);
        culled += 1;
        continue;
      }
      if (isDynamicRoot(top)) {
        culled += this._processDynamicRoot(top, camX, camY, camZ, hidden);
      }
    }

    // 1d. 嵌套在静态地标子树内的动态根节点（如 1802 生态鱼缸）：祖先隐藏时 O(深度) 直接跳过，可见时实时过滤懒加载透明/鱼群子叶
    const nestedDynamicRoots = this._nestedDynamicRoots;
    for (let i = 0; i < nestedDynamicRoots.length; i++) {
      const nested = nestedDynamicRoots[i];
      if (!nested || !isEffectivelyVisibleInScene(nested, this.scene)) continue;
      culled += this._processHybridDynamicNode(nested, camX, camY, camZ, hidden);
    }
    this._lastCulledCount = culled;

    // 2. 渲染纯净视角空间法线 + 深度缓冲（短 far 描边相机 + 跳过已由 RenderPass 刷新的 matrixWorld 冗余遍历 + 暂停阴影更新）
    const prevOverride = this.scene.overrideMaterial;
    const prevBg = this.scene.background;
    const prevAutoClear = renderer.autoClear;
    const prevMatrixAutoUpdate = this.scene.matrixWorldAutoUpdate;
    const prevShadowAutoUpdate = renderer.shadowMap ? renderer.shadowMap.autoUpdate : true;
    const prevShadowNeedsUpdate = renderer.shadowMap ? renderer.shadowMap.needsUpdate : false;
    renderer.getClearColor(this._prevClearColor);
    const prevClearAlpha = renderer.getClearAlpha();

    try {
      this.scene.overrideMaterial = this.normalOverrideMaterial;
      this.scene.background = null;
      this.scene.matrixWorldAutoUpdate = false;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = false;
        renderer.shadowMap.needsUpdate = false;
      }
      renderer.setRenderTarget(this.normalTarget);
      renderer.setClearColor(0x8080ff, 1.0);
      renderer.clear(true, true, false);
      renderer.render(this.scene, outlineCam);
    } finally {
      this.scene.overrideMaterial = prevOverride;
      this.scene.background = prevBg;
      this.scene.matrixWorldAutoUpdate = prevMatrixAutoUpdate;
      renderer.autoClear = prevAutoClear;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
        renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
      }
      renderer.setClearColor(this._prevClearColor, prevClearAlpha);
      for (let i = 0; i < hidden.length; i++) {
        hidden[i].visible = true;
      }
      hidden.length = 0;
    }

    // 3. 合成抗锯齿动漫钢笔描边到输出缓冲
    uniforms.tDiffuse.value = readBuffer.texture;
    uniforms.uOutlineEnabled.value = 1.0;
    uniforms.uCameraNear.value = outlineCam.near;
    uniforms.uCameraFar.value = outlineCam.far;
    const mv = outlineCam.matrixWorldInverse.elements;
    uniforms.uViewUp.value.set(mv[4], mv[5], mv[6]).normalize();

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear();
    }
    this.fsQuad.render(renderer);
  }

  dispose() {
    this.normalTarget.dispose();
    this.normalOverrideMaterial.dispose();
    this.fsQuad.material.dispose();
    this.fsQuad.dispose();
  }
}
