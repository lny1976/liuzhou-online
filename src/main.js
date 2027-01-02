import { ARCADE } from './game/arcade/ArcadePlan.js';
import { venueStreetSave } from './game/VenueReturn.js';
import { createRestSystem } from './game/RestSystem.js';
import { REST_SHIFT, REST_RAIL } from './net/NetSyncFlags.js';
import { readCityGeometry, createCityDownload } from './engine/CityGeometrySource.js';
import { islandPreviewEntry } from './map/landmarks/luobozhou-sunset-bar/IslandPreview.js';
import { markPlazaAccess } from './map/street/StreetClearance.js';
import { createStartMenu } from './ui/StartMenu.js';
import { createAuthModal } from './ui/AuthModal.js';
import { createResidentSession } from './game/ResidentSession.js';
import { createAuthClient } from './game/AuthClient.js';
import { assetUrl } from './engine/AssetUrl.js';
import { DRAGON_CITY_TRADES_ENABLED } from './game/trades/TradeAvailability.js';
import { createSingleFlightLoader } from './engine/SingleFlightLoader.js';
import { loadBootPrefs, saveBootPrefs, versionedDataUrl, detectPreBootQualityTier } from './engine/BootSettings.js';
import {
  installViewportSyncGuard, setLoadingProgress, createBootProgress, showBootErrorRecovery, yieldToPaint,
} from './engine/BootProgress.js';
import { createFirstFrameUpload } from './engine/FirstFrameUpload.js';
import { uploadAndReleaseStaticCpuBuffers } from './engine/EarlyGpuRelease.js';
import { createResidentIdentity } from './ui/ResidentIdentity.js';
import { inLiudong, underLiudongRoof, byStop, PORT_LANDING, PORT_STOP, LD_STOP, LD_ARRIVAL } from './map/landmarks/liudong/LiudongPlan.js';
import { apartmentExitPose, starterBikePad } from './game/ApartmentArrival.js';
import { createResidenceEntry, removeOnboardingCurtainImmediate } from './ui/ResidenceEntry.js';
import { installClientErrorTelemetry, createClientOpsManager } from './game/ClientOpsManager.js';

/**
 * 网上柳州（LIUZHOU ONLINE）· 全城 3D 开放世界客户端总装配入口
 * - 统一编排地形水系、路网下穿、9 大跨江大桥、实景地标/28 校校园、萝卜洲落日俱乐部、
 *   流式建筑与街景、物理碰撞、载具驾驶/漂移、200-CCU 多人联机、O2O 商户与运营安全体系。
 */

const VIEW_PRESETS = ['peninsula-aerial', 'binjiang_boulevard_walk', 'city_avenue_details', 'maanshan_night_panorama', 'fountain_closeup'];

installViewportSyncGuard();

async function bootstrap() {
  let bootReady = false;
  const urlParams = new URLSearchParams(window.location.search);
  const hostnameNow = typeof window !== 'undefined' ? String(window.location?.hostname || '').toLowerCase() : '';
  const isLocalHost =
    hostnameNow === 'localhost' ||
    hostnameNow === '127.0.0.1' ||
    hostnameNow === '::1' ||
    hostnameNow === '[::1]';
  const isPrivateLanHost =
    isLocalHost ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostnameNow) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostnameNow) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostnameNow);
  const isDevBuild =
    typeof window === 'undefined' || !window.__LZ_BUILD_VERSION__ || window.__LZ_BUILD_VERSION__ === 'dev';
  const urlDiag = urlParams.get('diag') === '1' || urlParams.get('diag') === 'true';
  const devDiagEnabled = Boolean(isDevBuild && (isLocalHost || isPrivateLanHost || urlDiag));
  const bootProgress = createBootProgress({ devDiagEnabled, urlParams });
  const { resetBootClock, beginBootPhase, finishBootTimings, progressStep, yieldIfNeeded, reportBootDiag } = bootProgress;
  // 安全加固：?autostart=1 / ?director=1 / ?unlockall=1 仅限本机开发与自动化验收生效，生产域名一律禁用免登绕过
  const allowLocalTestBypass = Boolean(isLocalHost || isDevBuild);
  const autoStart =
    allowLocalTestBypass &&
    (urlParams.get('autostart') === '1' || urlParams.get('autostart') === 'true');
  const urlDirector =
    allowLocalTestBypass &&
    (urlParams.get('director') === '1' ||
      urlParams.get('director') === 'true' ||
      urlParams.get('creator') === '1' ||
      urlParams.get('creator') === 'true');
  const urlUnlockAll = allowLocalTestBypass && (urlParams.get('unlockall') === '1' || urlParams.get('unlockall') === 'true');
  const urlNoBake = urlParams.get('nobake') === '1' || urlParams.get('nobake') === 'true';
  const urlForceBaked = urlParams.get('baked') === '1' || urlParams.get('baked') === 'true';
  // 生产带宽保护与 dev/prod 一致性：默认关闭 257MB 离线预烘焙分块（显式 ?baked=1 按需启用），避免未烘焙目录产生 404 且保护 HK 30Mbps 源站
  const useBakedChunks = !urlNoBake && urlForceBaked;
  const urlDebug =
    allowLocalTestBypass &&
    (urlParams.get('debug') === '1' ||
      urlParams.get('debug') === 'true' ||
      urlParams.get('dev') === '1' ||
      urlParams.get('dev') === 'true');

  const bootPrefs = loadBootPrefs(urlParams);
  const cityDownload = createCityDownload(versionedDataUrl('/public/data/geometry.json'));
  const authClient = createAuthClient();
  const loadingEl = document.getElementById('loading');
  let preBootAuthRes = null;
  let preBootAuthChecked = false;
  let preBootLoggedInJustNow = false;

  // 运营控制与异常遥测共享引用（避免 pre-boot 阶段访问尚未构建的 3D/HUD 对象）
  let activeStartMenu = null;
  let activeAuthModal = null;
  let opsPlayerRef = null;
  let opsCityPulseRef = null;
  let opsPerfRef = null;
  let opsHudRef = null;
  let opsMpRef = null;
  let opsMpHudRef = null;

  installClientErrorTelemetry({
    authClient,
    getContext: () => ({
      userId: authClient.getUser()?.id || '',
      pos: opsPlayerRef?.position
        ? {
            x: Math.round(opsPlayerRef.position.x),
            y: Math.round(opsPlayerRef.position.y),
            z: Math.round(opsPlayerRef.position.z),
          }
        : null,
      district:
        opsCityPulseRef?.getDistrictNameAt?.(opsPlayerRef?.position?.x, opsPlayerRef?.position?.z) || '',
      quality: opsPerfRef?.getQuality?.() || bootPrefs.quality || '',
      mode: opsPlayerRef?.mode || '',
    }),
  });

  const opsManager = createClientOpsManager({
    authClient,
    getStartMenu: () => activeStartMenu,
    getAuthModal: () => activeAuthModal,
    getMultiplayer: () => opsMpRef,
    getHud: () => opsHudRef,
    getMultiplayerHud: () => opsMpHudRef,
    getPlayerContext: () => ({
      pos: opsPlayerRef?.position || null,
      district:
        opsCityPulseRef?.getDistrictNameAt?.(opsPlayerRef?.position?.x, opsPlayerRef?.position?.z) || '',
      quality: opsPerfRef?.getQuality?.() || bootPrefs.quality || '',
      mode: opsPlayerRef?.mode || '',
    }),
  });
  const initialOpsBootstrapPromise = opsManager.fetchBootstrap().catch(() => null);

  // 方案一极速启动：正常打开先秒出实机航拍循环视频主界面（0 显卡 3D 开销），
  // 待玩家点击「进入柳州」并完成登录后，再拉起极简加载页构建 3D 城邦。
  if (!autoStart) {
    if (loadingEl) loadingEl.classList.add('loaded');
    const preAuthModal = createAuthModal({ authClient });
    activeAuthModal = preAuthModal;
    const restorePromise = authClient
      .restoreSession()
      .then((restored) => {
        if (restored && restored.user) {
          preBootAuthRes = restored;
          void opsManager.fetchBootstrap().catch(() => null);
        }
        return restored;
      })
      .catch(() => null);

    await new Promise((resolve) => {
      let entering = false;
      let preMenu = null;

      preMenu = createStartMenu({
        getTimeOfDay: () => bootPrefs.timeOfDay,
        setTimeOfDay: (t) => {
          bootPrefs.timeOfDay = t;
          saveBootPrefs(bootPrefs);
        },
        getQuality: () => bootPrefs.quality || detectPreBootQualityTier(urlParams),
        setQuality: (q) => {
          bootPrefs.quality = q;
          saveBootPrefs(bootPrefs);
        },
        getFov: () => bootPrefs.fov,
        setFov: (v) => {
          bootPrefs.fov = v;
          saveBootPrefs(bootPrefs);
        },
        creatorMode: urlDirector,
        onOpenLogin: async () => {
          if (preAuthModal.isOpen) return;
          preMenu.setAuthOverlayMode(true);
          const authRes = await preAuthModal.open({ tab: 'login' });
          preMenu.setAuthOverlayMode(false);
          if (authRes && authRes.user) {
            preBootAuthRes = authRes;
            preBootLoggedInJustNow = true;
            await opsManager.fetchBootstrap().catch(() => null);
          }
        },
        onEnterGame: async () => {
          if (entering) return;
          entering = true;
          const restored = await restorePromise;
          preBootAuthChecked = true;
          if (restored && restored.user) {
            preBootAuthRes = restored;
          }
          await initialOpsBootstrapPromise;
          const opsSnap = opsManager.getState?.();
          if (opsSnap?.maintenance?.enabled && !opsSnap.whitelisted) {
            entering = false;
            return;
          }
          if (!urlDirector && !authClient.isLoggedIn()) {
            cityDownload.begin(navigator.connection);
            preMenu.setAuthOverlayMode(true);
            const authRes = await preAuthModal.open({ tab: 'login' });
            if (!authRes) {
              cityDownload.cancel();
              entering = false;
              preMenu.setAuthOverlayMode(false);
              return;
            }
            preBootAuthRes = authRes;
            preBootLoggedInJustNow = true;
            await opsManager.fetchBootstrap().catch(() => null);
            const afterSnap = opsManager.getState?.();
            if (afterSnap?.maintenance?.enabled && !afterSnap.whitelisted) {
              cityDownload.cancel();
              entering = false;
              preMenu.setAuthOverlayMode(false);
              return;
            }
          }
          activeStartMenu = null;
          activeAuthModal = null;
          preMenu.hide();
          resetBootClock();
          reportBootDiag('0%', {
            pct: 0,
            label: `boot-start v=ios8 ${typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : ''}`.trim(),
          });
          beginBootPhase(5, '正在进入柳州…');
          if (loadingEl) {
            setLoadingProgress(5, '正在进入柳州…', { allowReset: true });
            loadingEl.classList.remove('loaded');
          }
          setTimeout(() => preMenu.destroy(), 480);
          preAuthModal.dispose();
          resolve();
        },
      });
      activeStartMenu = preMenu;
      preMenu.show();
      opsManager.syncUiRefs();
    });
    await yieldToPaint();
  }

  const canvas = document.getElementById('viewport');
  if (autoStart) {
    resetBootClock();
    reportBootDiag('0%', {
            pct: 0,
            label: `boot-start v=ios8 ${typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : ''}`.trim(),
          });
  }
  beginBootPhase(8, '加载 3D 渲染核心…');
  setLoadingProgress(8, '加载 3D 渲染核心…');
  // 优先下载启动核心与地图几何，和 WebGL 初始化、登录会话恢复并行。
  const preBootQualityTier = bootPrefs.quality || detectPreBootQualityTier(urlParams);
  const earlyGeometryFetch = cityDownload.take();
  earlyGeometryFetch.catch(() => {});
  const earlyBakedBldgManifest = useBakedChunks
    ? fetch(assetUrl('/public/baked/buildings/manifest.json'))
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  const earlyBakedFarLod = useBakedChunks
    ? fetch(assetUrl('/public/baked/buildings/farlod.lzg.gz'))
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null)
    : Promise.resolve(null);
  const earlyBakedRoadManifest = useBakedChunks
    ? fetch(assetUrl('/public/baked/roads/manifest.json'))
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  const earlyBakedRoadShared = useBakedChunks
    ? fetch(assetUrl('/public/baked/roads/roads-shared.lzg.gz'))
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null)
    : Promise.resolve(null);
  const earlyBakedLoaders = useBakedChunks
    ? Promise.all([
        import('./map/BakedRoadLoader.js').catch(() => null),
        import('./map/BakedBuildingStreamer.js').catch(() => null),
      ])
    : Promise.resolve([null, null]);
  earlyBakedBldgManifest.catch(() => {});
  earlyBakedFarLod.catch(() => {});
  earlyBakedRoadManifest.catch(() => {});
  earlyBakedRoadShared.catch(() => {});
  earlyBakedLoaders.catch(() => {});
  const earlyAuthRestorePromise = preBootAuthRes
    ? Promise.resolve(preBootAuthRes)
    : preBootAuthChecked
      ? Promise.resolve(null)
      : authClient.restoreSession().catch(() => null);
  await yieldToPaint();

  // 按需加载 3D 渲染核心与性能管家（主界面首屏 0 Three.js 解析开销）
  /* @lz-batch-start:boot-roads */
  const loadBootRoads = () => Promise.all([
    import('./map/layers/TerrainAndRiverLayer.js'),
    import('./map/layers/RoadNetworkLayer.js'),
    import('./map/layers/ParallelBuildings.js'),
    import('./map/layers/ParallelRoads.js'),
  ]);
  /* @lz-batch-end:boot-roads */
  const roadModules = loadBootRoads();
  roadModules.catch(() => {});

  /* @lz-batch-start:boot-core */
  const loadBootCore = () => Promise.all([
    import('three'),
    import('./engine/MapStudioEngine.js'),
    import('./engine/PerformanceManager.js'),
    import('./map/MapTextureUtils.js'),
    import('./map/MapBounds.js'),
    import('./game/PlayerProgressStore.js'),
    import('./game/EconomyCatalog.js'),
    import('./engine/SoundEngine.js'),
    import('./game/LeaderboardClient.js'),
    import('./game/FriendsClient.js'),
    import('./engine/WorldClockAndWeather.js'),
    import('./engine/weather/SnowSystem.js'),
  ]);
  /* @lz-batch-end:boot-core */
  const [
    THREE,
    { MapStudioEngine },
    { createPerformanceManager, detectQualityTier, detectClientPlatform },
    { setMapTextureQualityTier },
    { createMapContext, isInsidePlinth },
    { createPlayerProgressStore },
    { PROPERTIES_CATALOG, getPropertyDef },
    { createSoundEngine },
    { createLeaderboardClient },
    { createFriendsClient, createWalkInvites, outdoorFriend, findFriendLanding },
    { createWorldClockAndWeather },
    { createSnowSystem },
  ] = await loadBootCore();

  // 在构造 MapStudioEngine 与任何地图图层之前确定初始画质档位并同步移动端纹理缩放
  const clientPlatform = detectClientPlatform();
  const initialQuality = bootPrefs.quality || detectQualityTier();
  setMapTextureQualityTier(initialQuality);
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('lz-no-blur', initialQuality === 'mobile');
  }

  beginBootPhase(12, '初始化渲染器…');
  setLoadingProgress(12, '初始化渲染器…');
  let engine;
  try {
    engine = new MapStudioEngine(canvas, { initialQuality });
  } catch (err) {
    reportBootDiag('webgl-init-fail', { pct: 'err', label: 'webgl-init-fail', err: err?.message || String(err) });
    showBootErrorRecovery(err);
    throw err;
  }
  const bootQualityTier = engine.getQualityTier?.() || initialQuality;
  const bootMobileLite = bootQualityTier === 'mobile';
  // 手机轻量档：重图层完成装配后立刻把静态几何上传 GPU 并释放 CPU TypedArray，避免 76% 阶段
  // 同时驻留地形/路网/建筑/地标/功能区的整套 CPU 缓冲导致 WebView 的 ArrayBuffer 分配失败。
  const earlyReleaseMobileLayer = (label, root, mode = 'attrsOnly', quantizeNormals = false) => {
    if (!bootMobileLite || !root) return null;
    try {
      if (quantizeNormals && typeof engine.quantizeStaticNormalsToInt8 === 'function') {
        engine.quantizeStaticNormalsToInt8(root);
      }
      return uploadAndReleaseStaticCpuBuffers(engine, root, { mode, label });
    } catch (err) {
      console.warn('[网上柳州] 移动端提前释放几何跳过:', label, err?.message || err);
      return null;
    }
  };
  // 桌面在交付控制权前装好会造成长帧的地标和校园，触屏轻量档仍按距离装配。
  const shouldDeferOuterWorld = bootMobileLite && !urlNoBake && !urlUnlockAll;
  bootProgress.setEngine(engine);
  bootProgress.setTier(bootQualityTier);
  if (devDiagEnabled && canvas) {
    canvas.addEventListener(
      'webglcontextlost',
      () => {
        reportBootDiag('webglcontextlost', {
          pct: 'webgl',
          label: 'webglcontextlost',
          err: 'webglcontextlost',
        });
      },
      { passive: true }
    );
  }
  await yieldToPaint();

  // 1. 并行拉取带内容哈希的地理数据 + 地图图层与玩法分包模块（网络与代码解析完全重叠）
  beginBootPhase(15, '读取地形与路网…');
  setLoadingProgress(15, '读取地形与路网…');
  /* @lz-batch-start:boot-world */
  const loadBootWorld = () => Promise.all([
    import('./map/layers/ViaductAndCreekBridgeLayer.js'),
    import('./map/layers/ProceduralBuildingsLayer.js'),
    import('./map/layers/ShopWindowMaterial.js'),
    import('./map/bridges/index.js'),
    import('./map/landmarks/fengqing-port/index.js'),
    import('./map/landmarks/diwang-wuxing/index.js'),
    import('./map/landmarks/diwang-wuxing/WuxingFoodEntrance.js'),
    import('./map/landmarks/yaobu-ancient-town/index.js'),
    import('./map/landmarks/dongmen-gate/index.js'),
    import('./map/landmarks/maanshan-yufeng/index.js'),
    import('./map/landmarks/jinshajiao/index.js'),
    import('./map/landmarks/xilai-temple/index.js'),
    import('./map/landmarks/shiwu-east-gate/index.js'),
    import('./map/landmarks/baisha-sail-plaza/index.js'),
    import('./map/landmarks/QingyunMarketBlock.js'),
    import('./map/landmarks/LiuzhouWenmiao.js'),
    import('./map/landmarks/LiuzhouIndustrialMuseum.js'),
    import('./map/landmarks/LiuzhouMuseum.js'),
    import('./map/landmarks/LiuzhouCityHall.js'),
    import('./map/landmarks/ChengzhongWanda.js'),
    import('./map/landmarks/LiuzhouRailwayStation.js'),
    import('./map/landmarks/GubuXinshidaiHub.js'),
    import('./map/landmarks/LiuzhouLibrary.js'),
    import('./map/landmarks/PolyPlazaComplex.js'),
    import('./map/landmarks/LiuzhouSportsCenter.js'),
    import('./map/landmarks/YufengMarketsHub.js'),
    import('./map/street/LiuzhouStreetRealismProps.js'),
    import('./map/landmarks/LiujiangAerialSites.js'),
    import('./map/landmarks/PlayerApartmentBuilding.js'),
    import('./map/urban/index.js'),
    import('./engine/GhibliSkyAndAtmosphere.js'),
    import('./map/atmosphere/BauhiniaBlossomLayer.js'),
    import('./map/atmosphere/LiuzhouNightLightsLayer.js'),
    import('./map/atmosphere/CityLightField.js'),
    import('./engine/StaticMerge.js'),
    import('./engine/DetailTiler.js'),
    import('./engine/OpenSpaceMapper.js'),
    import('./map/street/StreetChunkStreamer.js'),
    import('./map/street/GoldenAxisMicroLandmarks.js'),
    import('./map/street/AnimeCityFurniture.js'),
    import('./map/physics/WorldCollision.js'),
    import('./map/urban/LivingDistricts.js'),
    import('./map/physics/MeshObstacleGrid.js'),
    import('./map/schools/LiuzhouSchoolsCatalog.js'),
  ]);
  /* @lz-batch-end:boot-world */
  /* @lz-batch-start:boot-gameplay */
  const loadBootGameplay = async () => {
    // 手机轻量档下把 53 个玩法模块分批并行加载，每批之间让出主线程，
    // 避免在 92%「准备角色与出生点」处一次性同步求值全部模块造成安卓判定「应用无响应」。
    const batches = [
    [
      import('./player/PlayerController.js'),
      import('./player/StreetAvatar.js'),
      import('./player/VehicleRegistry.js'),
      import('./ui/EmoteWheel.js'),
      import('./ui/GameHUD.js'),
      import('./engine/TitleStage.js'),
      import('./npc/NpcSystem.js'),
      import('./map/navigation/RoadNavSystem.js'),
      import('./game/IndoorZoneManager.js'),
      import('./game/MissionManager.js'),
      import('./game/StreetPropsSystem.js'),
      import('./game/RiverRushCourse.js'),
      import('./game/MaanshanScenicExperience.js'),
      import('./game/LiujiangFishingSystem.js'),
    ],
    [
      import('./game/StreetSpeedTraps.js'),
      import('./game/NightMarketRingToss.js'),
      import('./game/StreetBoardGames.js'),
      import('./game/Basketball3DGame.js'),
      import('./game/arcade/ArcadeHall.js'),
      import('./game/Day1Director.js'),
      import('./game/otherworld/LiujiangSpiritWhale.js'),
      import('./game/otherworld/SkyStarRailLayer.js'),
      import('./game/otherworld/OtherworldSkyLanterns.js'),
      import('./game/otherworld/FengqingAntiGravityColumn.js'),
      import('./game/OtherworldDirector.js'),
      import('./game/CityLivingTraffic.js'),
      import('./game/CityPulseEngine.js'),
      import('./game/StreetStallBusiness.js'),
    ],
    [
      import('./map/transit/index.js'),
      import('./map/schools/index.js'),
      import('./map/landmarks/LiuzhouMixC.js'),
      import('./map/landmarks/LiuZongyuanStatue.js'),
      import('./map/landmarks/OrientalPearlTower.js'),
      import('./net/MultiplayerClient.js'),
      import('./net/RemotePlayerManager.js'),
      import('./net/NetSyncFlags.js'),
      import('./net/RemoteRideController.js'),
      import('./ui/MultiplayerHUD.js'),
      import('./game/CityAdScreenManager.js'),
      import('./game/O2OMerchantSystem.js'),
      import('./game/FireworkShowDirector.js'),
      import('./ui/FireworkShowHUD.js'),
    ],
    [
      import('./game/CitySpectacleService.js'),
      import('./game/RealEstateSystem.js'),
      import('./player/CompanionPetSystem.js'),
      import('./game/AerialDroneSystem.js'),
      import('./game/WatercraftSystem.js'),
      import('./game/VenueProtectionZones.js'),
      import('./game/VenueKeepClearMarkings.js'),
      import('./player/TouchControls.js'),
      import('./map/landmarks/luobozhou-sunset-bar/index.js'),
      import('./game/BarExperienceSystem.js'),
      import('./map/billiards/PoolClubs.js'),
    ],
    ];
    const out = [];
    for (const batch of batches) {
      out.push(...(await Promise.all(batch)));
      await yieldIfNeeded();
    }
    return out;
  };
  /* @lz-batch-end:boot-gameplay */
  const [res, roadMods] = await Promise.all([earlyGeometryFetch, roadModules]);
  if (!res.ok) {
    throw new Error(`Failed to fetch geometry.json: HTTP ${res.status}`);
  }
  const [
    { createTerrainAndRiverLayer },
    { createRoadNetworkLayerAsync, prepareBridgeQueries },
    { prepareBuildingWorker },
    { prepareRoadWorker },
  ] = roadMods;
  void clientPlatform;
  beginBootPhase(21, '解析地图数据…');
  setLoadingProgress(21, '解析地图数据…');
  const { data: geometryData, complete: geometryReady } = await readCityGeometry(res, useBakedChunks);
  // 地形、路网先开工。立交和地标在建路期间加载，避免与几何数据争抢带宽。
  // 玩法随后加载。二维底图与地标错峰，在释放几何数据前确认完成。
  const worldModules = Promise.all([loadBootWorld(), geometryReady]).then(([modules]) => modules);
  const batch3Promise = worldModules.then(loadBootGameplay);
  batch3Promise.catch(() => {});
  // 城区边界在地标装好后才使用。等建路所需资源到齐再下载，并让二维底图排在它之后。
  const urbanReady = worldModules.then(async () => {
    const response = await fetch(versionedDataUrl('/public/data/urban-districts.json'));
    if (!response.ok) throw new Error(`Failed to fetch urban-districts.json: HTTP ${response.status}`);
    return response.json();
  });
  const earlyCityMapPreload = urbanReady
    .then(() => import('./ui/CityMapRenderer.js'))
    .then((m) => m.preloadCityBaseMap?.({ quality: preBootQualityTier }))
    .catch(() => null);
  await progressStep(24, '构建空间索引…');
  markPlazaAccess(geometryData.roads);
  const mapCtx = createMapContext(geometryData);
  const buildingJob = useBakedChunks ? null : prepareBuildingWorker(geometryData, bootMobileLite, geometryReady);
  const roadJob = useBakedChunks || bootMobileLite ? null : prepareRoadWorker(geometryData, buildingJob);
  const progressStore = createPlayerProgressStore({ unlockAll: (urlDirector && isLocalHost) || urlUnlockAll, authClient });
  const residentSession = createResidentSession({
    authClient,
    progressStore,
    beforeLogout: () => o2oMerchants?.flushAnalytics?.({ includeOpen: true }),
    onExpired() {
      if (bootReady) resetResident({ expired: true });
    },
  });
  const isAuthorSession = () => Boolean(authClient?.getUser?.()?.infiniteCoins || progressStore?.isInfiniteCoins?.());
  const canExposeFullDebugHandles = () => Boolean(isLocalHost || isAuthorSession());
  let syncWindowDebugHandles = () => {};
  let unlockAllSandboxNotified = false;
  let lastClampedToastAt = 0;
  function notifyUnlockAllSandboxOnce() {
    if (!progressStore?.isCloudSaveBlockedByUnlockAll?.()) return;
    if (unlockAllSandboxNotified) return;
    unlockAllSandboxNotified = true;
    hud?.toast?.('试驾体验模式 · 不保存至云端存档', 3600);
  }
  authClient.setCloudSaveGuard?.(() => Boolean(progressStore?.isCloudSaveBlockedByUnlockAll?.()));
  window.addEventListener('online', () => void progressStore.flushPendingCloudSave());
  window.addEventListener('pagehide', progressStore.flushGuestProgress);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    progressStore.flushGuestProgress();
    void progressStore.flushPendingCloudSave();
  });
  // 回写与冲突合并统一由 PlayerProgressStore 在对应会话的保存队列中执行。
  authClient.onServerProfileSync?.((ev) => {
    if (!ev?.clamped || Date.now() - lastClampedToastAt <= 4000) return;
    lastClampedToastAt = Date.now();
    hud?.toast?.(ev.warning || '检测到异常资产或经验变动，已自动回正至服务端权威存档', 4200);
  });
  const sound = createSoundEngine({ mapCtx, startLocked: true });
  sound.prepareOutput();
  window.__LZ_SOUND__ = sound;
  const authModal = createAuthModal({ authClient, sound });
  activeAuthModal = authModal;
  opsManager.attachProgressStore(progressStore);
  opsManager.syncUiRefs();
  const leaderboardClient = createLeaderboardClient({ authClient });
  const friendsClient = createFriendsClient({ authClient });
  const worldClock = createWorldClockAndWeather();
  engine.scene.add(worldClock.rainMesh);
  worldClock.onThunder?.(({ intensity, delaySec }) => sound.playThunder?.(intensity, delaySec));
  let localWeatherClockOverride = false;
  let previewWeatherRevision = null;

  // 2. 基础地形与柳江水面、路网、立交、全城 6 型 8 色建筑群
  await progressStep(27, '生成柳江地形与水面…');
  const terrainAndRiver = createTerrainAndRiverLayer(geometryData, mapCtx, engine.materials);
  engine.addLayer('TerrainAndRiverLayer', terrainAndRiver);
  earlyReleaseMobileLayer('terrain', terrainAndRiver, 'attrsOnly', true);

  await progressStep(30, '生成全城路网…');
  const INITIAL_SPAWN_FOCUS = { x: -470, z: 452 };
  const [bakedRoadMod, bakedBldgMod] = await earlyBakedLoaders;
  const ROAD_PROGRESS_MAP = {
    classify: { base: 30, span: 0.8, label: '生成全城路网 · 道路分级…' },
    classify_done: { base: 30.8, span: 0, label: '生成全城路网 · 道路分级…' },
    terrain_sampler: { base: 31.0, span: 0, label: '生成全城路网 · 地形采样…' },
    coarse_footprint: { base: 31.2, span: 0, label: '生成全城路网 · 路面轮廓…' },
    resample: { base: 31.3, span: 0.7, label: '生成全城路网 · 贴地重采样…' },
    footprint: { base: 32.0, span: 0, label: '生成全城路网 · 路面边界…' },
    frames: { base: 32.0, span: 1.8, label: '生成全城路网 · 道路法线…' },
    harmonize_junctions: { base: 33.8, span: 0, label: '生成全城路网 · 路口高程衔接…' },
    harmonize_minor: { base: 34.4, span: 0, label: '生成全城路网 · 支路高程衔接…' },
    junctions: { base: 35.0, span: 0, label: '生成全城路网 · 交叉口拓宽…' },
    bridge_approaches: { base: 35.4, span: 0, label: '生成全城路网 · 跨江引桥…' },
    crosswalks: { base: 36.2, span: 0, label: '生成全城路网 · 人行横道…' },
    fillets_plan: { base: 37.0, span: 0, label: '生成全城路网 · 路口圆角规划…' },
    extrude: { base: 37.2, span: 7.0, label: '生成全城路网 · 路面建模…' },
    fillets_emit: { base: 44.4, span: 0, label: '生成全城路网 · 路口圆角建模…' },
    core_axis_upgrade: { base: 44.8, span: 0.5, label: '精雕城市主干道 · 城中核心轴…' },
    hedong_axis_upgrade: { base: 45.3, span: 0.5, label: '精雕城市主干道 · 河东片区…' },
    liunan_road_upgrade: { base: 45.8, span: 0.5, label: '精雕城市主干道 · 柳南片区…' },
    liubei_road_upgrade: { base: 46.3, span: 0.5, label: '精雕城市主干道 · 柳北片区…' },
    yufeng_road_upgrade: { base: 46.8, span: 0.5, label: '精雕城市主干道 · 鱼峰片区…' },
    crosswalk_approach_markings: { base: 47.4, span: 0, label: '生成全城路网 · 路口标线…' },
    meshes_asphalt: { base: 47.8, span: 0, label: '生成全城路网 · 路面网格…' },
    meshes_sidewalk: { base: 48.1, span: 0, label: '生成全城路网 · 人行道网格…' },
    meshes_markings: { base: 48.5, span: 0, label: '生成全城路网 · 交通标线…' },
    meshes_furniture: { base: 48.8, span: 0, label: '生成全城路网 · 护栏与路缘…' },
  };
  let roadNetwork = null;
  if (useBakedChunks && typeof bakedRoadMod?.loadBakedRoadNetworkLayer === 'function') {
    const [resolvedRoadManifest, resolvedRoadShared] = await Promise.all([
      earlyBakedRoadManifest,
      earlyBakedRoadShared,
    ]);
    roadNetwork = await bakedRoadMod
      .loadBakedRoadNetworkLayer({
        geometryData,
        mapCtx,
        materialLib: engine.materials,
        engine,
        qualityTier: bootQualityTier,
        mobileLite: bootMobileLite,
        baseUrl: '/public/baked/roads',
        preloadedManifest: resolvedRoadManifest,
        preloadedShared: resolvedRoadShared,
        initialFocus: INITIAL_SPAWN_FOCUS,
      })
      .catch((err) => {
        console.warn('[网上柳州] BakedRoadLoader 回退至实时路网构建:', err);
        return null;
      });
  }
  const assembleRoads = (plan, resumeLayout = null) => createRoadNetworkLayerAsync(geometryData, mapCtx, engine.materials, {
    plan,
    resumeLayout,
    onLayout: buildingJob?.submit,
    yieldIfNeeded: () => yieldIfNeeded(100),
    qualityTier: bootQualityTier,
    mobileLite: bootMobileLite,
    onProgress: (info) => {
      const spec = info?.phase ? ROAD_PROGRESS_MAP[info.phase] : null;
      if (spec) {
        const r = Number.isFinite(info.ratio) ? Math.max(0, Math.min(1, info.ratio)) : 0;
        setLoadingProgress(spec.base + r * spec.span, spec.label);
      }
    },
  });
  if (roadNetwork) {
    bootProgress.markBaked();
    setLoadingProgress(48.8, '已加载预烘焙路网…');
  } else if (!roadJob) {
    roadNetwork = await assembleRoads(null);
  }
  const [
    { createViaductAndCreekBridgeLayerAsync },
    { createProceduralBuildingsLayerAsync, registerBuildingView },
    { setShopWindowTimeOfDay },
    { createCrossRiverBridgesLayer },
    { createFengqingPortLayer },
    { createDiwangWuxingLayerAsync },
    { sampleWuxingBelt },
    { createYaobuAncientTownLayerAsync },
    { createDongmenGateLayer },
    { createMaanshanYufengLayerAsync },
    { createJinshajiaoLayer },
    { createXilaiTempleLayer },
    { createShiwuEastGateLayer },
    { createBaishaSailPlazaLayer },
    { createQingyunBlock },
    { createLiuzhouWenmiao },
    { createIndustrialMuseum },
    { createLiuzhouMuseum },
    { createLiuzhouCityHall },
    { createChengzhongWanda },
    { createLiuzhouRailwayStation },
    { createGubuXinshidaiHub },
    { createLiuzhouLibrary },
    { createPolyPlazaComplex },
    { createLiuzhouSportsCenter },
    { createYufengMarketsHub },
    { createLiuzhouStreetRealismProps },
    { createLiujiangAerialSites },
    { createPlayerApartmentLayer },
    { createUrbanDistrictsLayerAsync },
    { createGhibliSkyLayer },
    { createBauhiniaBlossomLayer },
    { createLiuzhouNightLightsLayer },
    { createCityLightField },
    { findDynamicObjects, mergeStaticMeshes },
    { splitMeshIntoTiles, splitInstancedIntoTiles, createDistanceCuller, createGroveDetail },
    { createOpenSpaceMapper },
    { createStreetChunkStreamerAsync },
    { createGoldenAxisMicroLandmarks },
    { updateAnimeFoliageWind },
    { createWorldCollision, classifyWalkableObject },
    { createLivingDistricts, prepareShophouses, updateStreetClock, createCityNotebook },
    { createMeshObstacleGrid, classifyObstacleObject },
    { LIUZHOU_PUBLIC_SCHOOLS },
  ] = await worldModules;
  const coreLandmarkBuilders = [
    ['fengqingPort', () => createFengqingPortLayer(geometryData, mapCtx, engine.materials)],
    ['diwangWuxing', () => createDiwangWuxingLayerAsync(geometryData, mapCtx, engine.materials, yieldIfNeeded)],
    ['yaobuAncientTown', () => createYaobuAncientTownLayerAsync(geometryData, mapCtx, engine.materials, yieldIfNeeded)],
    ['dongmenGate', () => createDongmenGateLayer(geometryData, mapCtx, engine.materials)],
    ['maanshanYufeng', () => createMaanshanYufengLayerAsync(geometryData, mapCtx, engine.materials, yieldIfNeeded)],
    ['liuzhouStreetRealismProps', () => createLiuzhouStreetRealismProps(mapCtx, engine.materials)],
    ['aerialSites', () => createLiujiangAerialSites(mapCtx, engine.materials)],
    ['playerApartment', () => createPlayerApartmentLayer(geometryData, mapCtx, engine.materials)],
  ];
  let shiwuGeoSnapshot =
    shouldDeferOuterWorld && geometryData?.waters?.[0] ? { waters: [geometryData.waters[0]] } : null;
  const outerLandmarkSpecs = [
    { key: 'qingyunBlock', cx: -858, cz: 229, radius: 1650, build: () => createQingyunBlock(mapCtx, engine.materials) },
    { key: 'gubuXinshidaiHub', cx: -840, cz: 1035, radius: 1650, build: () => createGubuXinshidaiHub(mapCtx, engine.materials) },
    { key: 'jinshajiao', cx: 348, cz: 30, radius: 1650, build: () => createJinshajiaoLayer(geometryData, mapCtx, engine.materials) },
    { key: 'wenmiao', cx: 596, cz: 533, radius: 1650, build: () => createLiuzhouWenmiao(mapCtx, engine.materials) },
    { key: 'liuzhouMuseum', cx: -394, cz: -623, radius: 1650, build: () => createLiuzhouMuseum(mapCtx, engine.materials) },
    { key: 'xilaiTemple', cx: -1352, cz: -182, radius: 1650, build: () => createXilaiTempleLayer(geometryData, mapCtx, engine.materials) },
    { key: 'yufengMarketsHub', cx: 638, cz: 1433, radius: 1850, build: () => createYufengMarketsHub(mapCtx, engine.materials) },
    {
      key: 'shiwuEastGate',
      cx: 243,
      cz: -1517,
      radius: 1650,
      build: () => {
        const lm = createShiwuEastGateLayer(shiwuGeoSnapshot || geometryData, mapCtx, engine.materials);
        shiwuGeoSnapshot = null;
        // 萝卜洲全岛已由 luobozhou-sunset-bar 实景接管，剥离旧版江心洲占位土包/树林避免穿模
        const oldIsland =
          lm?.userData?.subGroups?.JiangxinzhouEcologicalIsland ||
          lm?.getObjectByName?.('JiangxinzhouEcologicalIsland');
        if (oldIsland) {
          oldIsland.parent?.remove(oldIsland);
          oldIsland.traverse((obj) => {
            if (obj.isMesh && obj.geometry && !obj.geometry.userData?.shared) {
              obj.geometry.dispose();
            }
          });
          if (lm.userData?.subGroups) delete lm.userData.subGroups.JiangxinzhouEcologicalIsland;
        }
        return lm;
      },
    },
    { key: 'liuzhouLibrary', cx: -213, cz: -1611, radius: 1650, build: () => createLiuzhouLibrary(mapCtx, engine.materials) },
    { key: 'industrialMuseum', cx: 1316, cz: -780, radius: 1650, build: () => createIndustrialMuseum(mapCtx, engine.materials) },
    { key: 'liuzhouCityHall', cx: 1222, cz: -1364, radius: 1650, build: () => createLiuzhouCityHall(mapCtx, engine.materials) },
    { key: 'liuzhouRailwayStation', cx: -2770, cz: 612, radius: 1650, build: () => createLiuzhouRailwayStation(mapCtx, engine.materials) },
    { key: 'polyPlazaComplex', cx: -60, cz: -2525, radius: 1650, build: () => createPolyPlazaComplex(mapCtx, engine.materials) },
    { key: 'chengzhongWanda', cx: 2569, cz: -1822, radius: 1650, build: () => createChengzhongWanda(mapCtx, engine.materials) },
    { key: 'liuzhouSportsCenter', cx: 2001, cz: -3502, radius: 1650, build: () => createLiuzhouSportsCenter(mapCtx, engine.materials) },
    { key: 'baishaSailPlaza', cx: 748, cz: -3711, radius: 1650, build: () => createBaishaSailPlazaLayer(geometryData, mapCtx, engine.materials) },
  ];
  const syncLandmarkBuilders = [...coreLandmarkBuilders];
  if (!shouldDeferOuterWorld) {
    for (const spec of outerLandmarkSpecs) syncLandmarkBuilders.push([spec.key, spec.build]);
  }
  const builtLandmarks = {};
  async function buildLandmarks(builders, from, span) {
    for (let i = 0; i < builders.length; i++) {
      const [key, buildFn] = builders[i];
      builtLandmarks[key] = await buildFn();
      const pct = from + Math.round(((i + 1) / builders.length) * span);
      setLoadingProgress(pct, `装配核心地标 (${i + 1}/${builders.length})…`);
      await yieldIfNeeded(64);
    }
  }
  const buildViaducts = (shared) => createViaductAndCreekBridgeLayerAsync(
    geometryData,
    mapCtx,
    shared,
    engine.materials,
    () => yieldIfNeeded(100)
  );
  const buildBridges = (shared) => createCrossRiverBridgesLayer(geometryData, mapCtx, shared, engine.materials);
  let preparedExterior = null;
  let sunsetScenery = null;
  let viaductAndCreekBridges = null;
  let crossRiverBridges = null;
  if (roadJob) {
    // 地标和校园只读原始地图，不依赖路面网格。先建几何，仍按原顺序加入场景。
    await buildLandmarks(syncLandmarkBuilders, 30, 9);
    // 把无需路面采样的岛屿网格放在等待路面挤出的空档。游戏系统仍在常规阶段接入。
    const { prepareSunsetBarScenery } = await import('./map/landmarks/luobozhou-sunset-bar/index.js');
    sunsetScenery = prepareSunsetBarScenery(engine.materials);
  }
  const urbanData = await urbanReady;
  const schoolDistrictIds = new Set(LIUZHOU_PUBLIC_SCHOOLS.map((s) => s.districtId).filter(Boolean));
  const schoolDistrictNames = new Set(LIUZHOU_PUBLIC_SCHOOLS.map((s) => s.name).filter(Boolean));
  const schoolUrbanData = {
    districts: Array.isArray(urbanData?.districts)
      ? urbanData.districts.filter(
          (d) => d && (d.cat === 'school' || schoolDistrictIds.has(d.id) || schoolDistrictNames.has(d.name))
        )
      : [],
  };
  if (roadJob) {
    setLoadingProgress(40, '装配校园外景…');
    const { preparePublicSchoolsExterior } = await import('./map/schools/SchoolGateAndExteriorBuilder.js');
    preparedExterior = await preparePublicSchoolsExterior(
      { mapCtx, geometryData, urbanData: schoolUrbanData },
      () => yieldIfNeeded(64)
    );
    setLoadingProgress(42, '衔接路面与地标…');
    const layout = await roadJob.waitForLayout();
    const bridgeQueries = layout && prepareBridgeQueries(layout);
    if (bridgeQueries) {
      viaductAndCreekBridges = await buildViaducts(bridgeQueries);
      crossRiverBridges = buildBridges(bridgeQueries);
    }
    const plan = await roadJob.waitForPlan();
    if (plan) plan.bridgeQueries = bridgeQueries;
    const resumeLayout = !plan && bridgeQueries
      ? { ...layout, footprint: bridgeQueries.groundFootprint }
      : null;
    roadNetwork = await assembleRoads(plan, resumeLayout);
  }
  const roadStreamer = roadNetwork.userData?.roadStreamer || null;
  engine.addLayer('RoadNetworkLayer', roadNetwork);
  earlyReleaseMobileLayer('road', roadNetwork, 'attrsOnly', true);

  await progressStep(49, '生成高架与立交…');
  viaductAndCreekBridges ??= await buildViaducts(roadNetwork.userData.roadShared);
  engine.addLayer('ViaductAndCreekBridgeLayer', viaductAndCreekBridges);
  earlyReleaseMobileLayer('viaduct', viaductAndCreekBridges, 'attrsOnly', true);

  await progressStep(52, '生成全城建筑群…');
  let buildingStreamer = null;
  let proceduralBuildings = null;
  if (useBakedChunks && typeof bakedBldgMod?.createBakedBuildingStreamer === 'function') {
    const [resolvedBldgManifest, resolvedFarLod] = await Promise.all([
      earlyBakedBldgManifest,
      earlyBakedFarLod,
    ]);
    const bs = await bakedBldgMod
      .createBakedBuildingStreamer({
        geometryData,
        mapCtx,
        materialLib: engine.materials,
        engine,
        perfManager: null,
        qualityTier: bootQualityTier,
        mobileLite: bootMobileLite,
        baseUrl: '/public/baked/buildings',
        preloadedManifest: resolvedBldgManifest,
        preloadedFarLod: resolvedFarLod,
        initialFocus: INITIAL_SPAWN_FOCUS,
      })
      .catch((err) => {
        console.warn('[网上柳州] BakedBuildingStreamer 回退至实时建筑构建:', err);
        return null;
      });
    if (bs && bs.group) {
      buildingStreamer = bs;
      proceduralBuildings = bs.group;
      bootProgress.markBaked();
      setLoadingProgress(61, '已加载预烘焙建筑天际线…');
    }
  }
  if (!proceduralBuildings && buildingJob) proceduralBuildings = await buildingJob.assemble(mapCtx, engine.materials);
  if (!proceduralBuildings) {
    proceduralBuildings = await createProceduralBuildingsLayerAsync(
      geometryData,
      mapCtx,
      roadNetwork.userData.roadShared,
      engine.materials,
      {
        yieldIfNeeded,
        qualityTier: bootQualityTier,
        mobileLite: bootMobileLite,
        onProgress: (frac) => {
          if (Number.isFinite(frac)) {
            const clampedFrac = Math.max(0, Math.min(1, frac));
            const subLabel =
              clampedFrac < 0.35 ? '生成全城建筑群 · 解析建筑轮廓…' : '生成全城建筑群 · 构建楼宇瓦片…';
            setLoadingProgress(52 + Math.round(clampedFrac * 9), subLabel);
          }
        },
      }
    );
  }
  engine.addLayer('ProceduralBuildingsLayer', proceduralBuildings);
  if (!proceduralBuildings.userData?.isBakedStreaming) earlyReleaseMobileLayer('proceduralBuildings', proceduralBuildings, 'fullStatic', true);
  prepareShophouses(geometryData, mapCtx);

  // 3. 百里柳江 9 座跨江大桥 + 9 大核心精雕地标（含风情港 GPU 粒子音乐喷泉）
  await progressStep(62, '装配百里柳江跨江大桥…');
  crossRiverBridges ??= buildBridges(roadNetwork.userData.roadShared);
  engine.addLayer('CrossRiverBridgesLayer', crossRiverBridges);
  earlyReleaseMobileLayer('crossRiverBridges', crossRiverBridges, 'attrsOnly', true);

  await progressStep(64, '装配核心地标…');
  const landmarksLayer = new THREE.Group();
  landmarksLayer.name = 'LandmarksLayer';
  if (!roadJob) await buildLandmarks(syncLandmarkBuilders, 64, 12);
  const {
    fengqingPort,
    diwangWuxing,
    yaobuAncientTown,
    dongmenGate,
    maanshanYufeng,
    liuzhouStreetRealismProps,
    aerialSites,
    playerApartment,
  } = builtLandmarks;
  const apt = playerApartment.userData?.apartment || null;
  landmarksLayer.userData.landmarks = {};
  landmarksLayer.userData.stats = {
    count: 0,
    aerialSites: aerialSites.userData.stats,
  };
  for (const [key, lm] of Object.entries(builtLandmarks)) {
    if (!lm) continue;
    landmarksLayer.add(lm);
    landmarksLayer.userData.landmarks[key] = lm;
    if (key !== 'aerialSites') {
      landmarksLayer.userData.stats[key] = lm.userData?.stats || null;
    }
  }
  landmarksLayer.userData.stats.count = Object.keys(landmarksLayer.userData.landmarks).length;
  engine.addLayer('LandmarksLayer', landmarksLayer);

  // 4. 城市功能区 + 三渲二天空 + 洋紫荆花海 + 柳州深邃蓝调夜景 + 1,056 块 160m 流式街景
  await progressStep(76, '生成城市功能区…');
  let districtProgress = 76;
  const urbanDistricts = await createUrbanDistrictsLayerAsync(
    geometryData,
    urbanData,
    mapCtx,
    roadNetwork.userData.roadShared,
    engine.materials,
    (label) => {
      if (label) setLoadingProgress(districtProgress++, `生成城市功能区 · ${label}…`);
      return yieldIfNeeded(80);
    }
  );
  engine.addLayer('UrbanDistrictsLayer', urbanDistricts);

  await progressStep(80, '生成天空与洋紫荆花海…');
  const skyLayer = createGhibliSkyLayer(engine.materials);
  engine.addLayer('GhibliSkyAndAtmosphere', skyLayer);

  const outdoorPetalScale=(x,y,z)=>underLiudongRoof(x,y,z)?0:
    (apt?.outdoorPetalScale?.(x,y,z)??1)*worldClock.getConditions().petalScale;
  const bauhiniaLayer = createBauhiniaBlossomLayer(
    geometryData,
    urbanData,
    mapCtx,
    roadNetwork.userData.roadShared,
    engine.materials,
    outdoorPetalScale
  );
  engine.addLayer('BauhiniaBlossomLayer', bauhiniaLayer);

  await progressStep(81, '生成柳州夜景灯光…');
  const nightLightsLayer = createLiuzhouNightLightsLayer({
    geometryData,
    mapCtx,
    bridgesLayer: crossRiverBridges,
    landmarksLayer,
    materials: engine.materials,
  });
  engine.addLayer('LiuzhouNightLightsLayer', nightLightsLayer);

  // 4b. 合并静态零件前，先依据原始节点名与层级预打标 walkable / obstacle / isThinBarrier 属性，
  //     并在 StaticMerge 时按碰撞属性分桶，避免不同碰撞属性的网格被合批混入同一 StaticMerged_*
  await progressStep(82, '合批静态网格…');
  const PRE_MERGE_THIN_BARRIER_RE =
    /rail|guardrail|handrail|balustrade|fence|barrier|parapet|bench|bollard|slat/i;
  const preTagCollisionGroup = (group) => {
    if (!group) return;
    group.updateWorldMatrix(true, true);
    group.traverse((o) => {
      if (!o.isMesh) return;
      o.userData.walkable = classifyWalkableObject(o);
      o.userData.obstacle = classifyObstacleObject(o);
      if (typeof o.userData.isThinBarrier !== 'boolean') {
        if (o.userData.isBridgeApproachParapet || PRE_MERGE_THIN_BARRIER_RE.test(o.name || '')) {
          o.userData.isThinBarrier = true;
        }
      }
    });
  };
  for (const layer of [landmarksLayer, urbanDistricts]) {
    preTagCollisionGroup(layer);
    await yieldIfNeeded(100);
  }

  // 地标与城市功能区的静止零件按材质与碰撞属性合并（画面不变，绘制次数大幅下降）
  // 地标按子区域分别合并以保留视锥裁剪粒度；会动/会随时段切换显隐的零件自动识别并保持独立
  const staticMergeStats = { before: 0, after: 0 };
  const getCollisionBucketTag = (m) =>
    `${m.userData.walkable ? 1 : 0}_${m.userData.obstacle ? 1 : 0}_${m.userData.isThinBarrier ? 1 : 0}`;
  const inheritCollisionUserData = (mergedMesh, items) => {
    const first = items[0]?.mesh;
    if (!first) return;
    if (typeof first.userData?.walkable === 'boolean') {
      mergedMesh.userData.walkable = first.userData.walkable;
    }
    if (typeof first.userData?.obstacle === 'boolean') {
      mergedMesh.userData.obstacle = first.userData.obstacle;
    }
    if (typeof first.userData?.isThinBarrier === 'boolean') {
      mergedMesh.userData.isThinBarrier = first.userData.isThinBarrier;
    }
  };
  const mergeContainers = async (root, containers, probe) => {
    const dynamic = probe ? findDynamicObjects(root, probe) : new Set();
    for (const c of containers) {
      const r = mergeStaticMeshes(c, {
        dynamic,
        getBucketTag: getCollisionBucketTag,
        onMergedMesh: inheritCollisionUserData,
      });
      staticMergeStats.before += r.before;
      staticMergeStats.after += r.after;
      await yieldIfNeeded(110);
    }
  };
  const mergeContainersSync = (root, containers, probe) => {
    const dynamic = probe ? findDynamicObjects(root, probe) : new Set();
    for (const c of containers) {
      const r = mergeStaticMeshes(c, {
        dynamic,
        getBucketTag: getCollisionBucketTag,
        onMergedMesh: inheritCollisionUserData,
      });
      staticMergeStats.before += r.before;
      staticMergeStats.after += r.after;
    }
  };
  const mergeLandmarkGroupSync = (lmKey, lm) => {
    if (!lm || lmKey === 'playerApartment') return;
    const ud = lm.userData || {};
    const probe =
      typeof ud.update === 'function' || typeof ud.setTimeOfDay === 'function'
        ? () => {
            ud.setTimeOfDay?.('night');
            ud.update?.(0.05, 3.7, 'night');
          }
        : null;
    mergeContainersSync(lm, lm.children.filter((c) => !c.isMesh), probe);
    ud.setTimeOfDay?.(engine.getTimeOfDay());
    ud.update?.(0, 0, engine.getTimeOfDay());
  };
  const landmarkEntries = Object.entries(landmarksLayer.userData.landmarks);
  for (let i = 0; i < landmarkEntries.length; i++) {
    const [lmKey, lm] = landmarkEntries[i];
    // 玩家公寓已按材质合批，室内显隐、外窗和移门需要保留独立节点
    if (lmKey === 'playerApartment') continue;
    const ud = lm.userData || {};
    const probe =
      typeof ud.update === 'function' || typeof ud.setTimeOfDay === 'function'
        ? () => {
            ud.setTimeOfDay?.('night');
            ud.update?.(0.05, 3.7, 'night');
          }
        : null;
    await mergeContainers(lm, lm.children.filter((c) => !c.isMesh), probe);
    ud.setTimeOfDay?.(engine.getTimeOfDay());
    ud.update?.(0, 0, engine.getTimeOfDay());
    setLoadingProgress(82 + Math.round(((i + 1) / landmarkEntries.length) * 1), '合批静态地标…');
    await yieldIfNeeded(110);
  }
  {
    setLoadingProgress(83, '合批功能区瓦片…');
    const urbanTiles = [];
    urbanDistricts.traverse((o) => {
      if (!o.isMesh && /_Tile_/.test(o.name) && !/_Inst/.test(o.name)) urbanTiles.push(o);
    });
    await mergeContainers(urbanDistricts, urbanTiles, null);
  }

  // 这些图层的顶点变换和合批均已完成。分块前转换法线，避免在首次驾驶后
  // 同时回收整套浮点法线和 GPU 已上传的静态缓冲。碰撞读取的坐标及索引不变。
  if (!bootMobileLite) {
    for (const group of [landmarksLayer, viaductAndCreekBridges, crossRiverBridges, terrainAndRiver]) {
      engine.quantizeStaticNormalsToInt8(group);
    }
  } else {
    // 移动轻量档：合批完成后同样量化地标/功能区法线，并立刻上传释放视觉属性（position/index 留给碰撞与障碍网格）。
    engine.quantizeStaticNormalsToInt8(landmarksLayer);
    engine.quantizeStaticNormalsToInt8(urbanDistricts);
    earlyReleaseMobileLayer('landmarks', landmarksLayer, 'attrsOnly', false);
    earlyReleaseMobileLayer('urban', urbanDistricts, 'attrsOnly', false);
  }

  await progressStep(84, '构建流式街景系统…');
  const openSpaceMapper = createOpenSpaceMapper({
    engine,
    mapCtx,
    geometryData,
    roadShared: roadNetwork.userData.roadShared,
    roadLayers: ['RoadNetworkLayer'],
    coverLayers: [
      'ProceduralBuildingsLayer',
      'LandmarksLayer',
      'CrossRiverBridgesLayer',
      'ViaductAndCreekBridgeLayer',
      'UrbanDistrictsLayer',
      'BauhiniaBlossomLayer',
    ],
  });
  await yieldIfNeeded(100);

  let playerRef = null;
  let streetObstaclesDirty = true;
  let snowSystem = null;
  const streetStreamer = await createStreetChunkStreamerAsync({
    outdoorPetalScale,
    geometryData,
    urbanData,
    mapCtx,
    roadShared: roadNetwork.userData.roadShared,
    materials: engine.materials,
    qualityTier: bootQualityTier,
    mobileLite: bootMobileLite,
    // 区块显示前异步预编译它的着色器（KHR_parallel_shader_compile），避免进区块那一帧当场编译
    prepareChunk: (group) => {
      snowSystem?.prepareChunk(group);
      return engine.compileForScene(group);
    },
    // 露天空地探测：区块生成时从上方拍高度图，景观组团只落在真正露天的平地上（地标平地广场也可以）
    openSpace: (x0, z0, size, guard) => openSpaceMapper.sample(x0, z0, size, guard),
    onChunkChange: () => {
      streetObstaclesDirty = true;
      // 高速驾驶时不再因每加载一块街景同步强刷阴影，交由引擎的平滑节流阴影机制统一刷新
      if (typeof engine.invalidateShadows === 'function' && !(playerRef && playerRef.enabled && playerRef.speed > 8)) {
        engine.invalidateShadows();
      }
    },
  }, () => yieldIfNeeded(80));
  engine.addLayer('StreetChunkStreamer', streetStreamer);
  await progressStep(87, '分块优化视野裁剪…');

  // 5. 接入柳江江面实时平面倒影（Planar Reflection），精确对齐真实水面高程 waterY（-5.0m）
  if (
    typeof engine.registerWaterReflectionTarget === 'function' &&
    terrainAndRiver.userData &&
    terrainAndRiver.userData.waterMesh
  ) {
    const reflectionWaterY = Number.isFinite(terrainAndRiver.userData.waterY)
      ? terrainAndRiver.userData.waterY
      : (Number.isFinite(mapCtx.waterY) ? mapCtx.waterY : -5.0);
    engine.registerWaterReflectionTarget(
      terrainAndRiver.userData.waterMesh,
      (tex, reflectionMatrix, strength = 1.0) => {
        if (typeof terrainAndRiver.userData.setPlanarReflection === 'function') {
          terrainAndRiver.userData.setPlanarReflection(tex, reflectionMatrix, strength);
        }
      },
      { waterY: reflectionWaterY }
    );
  }

  // 5b. 全城大网格分块 + 按距离显示：路缘石、标线、护栏、排水箅、行道树干等细节过了几百米就看不清，
  //     原来整座城一个网格、不管看哪都整块绘制（主画面 / 描边 / 倒影 / 阴影各一遍）
  const detailCuller = createDistanceCuller();
  const ROAD_VIEW_DIST = {
    RoadCurbs3D: 320,
    RoadEmbankmentWalls: 320,
    RaisedSidewalks3D: 750,
    RoadMarkingsWhite: 320,
    RoadMarkingsYellow: 420,
    MajorRoadCarriageway: Infinity,
    BridgeHeadApproachesDeck: Infinity,
    BridgeHeadApproachesSidewalk: Infinity,
    BridgeHeadApproachParapets: Infinity,
    MinorRoadCarriageway: 1500,
    PedestrianFootways: 600,
    GuardrailBarsInstanced: 380,
    GuardrailPostsInstanced: 380,
    DrainageGratesInstanced: 160,
  };
  if (!roadNetwork.userData?.isPreTiled) {
    const tiledBridgeApproachMeshes = [];
    const tiledBridgeApproachParapetMeshes = [];
    const tiledRoadEmbankmentMeshes = [];
    for (const child of [...roadNetwork.children]) {
      if (!child.isMesh) continue;
      const isBridgeApproach =
        child.name === 'BridgeHeadApproachesDeck' || child.name === 'BridgeHeadApproachesSidewalk';
      const isBridgeApproachParapet = child.name === 'BridgeHeadApproachParapets';
      const isRoadEmbankment = child.name === 'RoadEmbankmentWalls';
      const maxDist = ROAD_VIEW_DIST[child.name] ?? 900;
      const isMarking = child.name.startsWith('RoadMarkings');
      const tiles = child.isInstancedMesh ? splitInstancedIntoTiles(child, 400) : splitMeshIntoTiles(child, 400);
      for (const t of tiles) {
        if (isMarking) t.userData.skipAnimeOutline = true;
        detailCuller.add(t, maxDist, 0, { shadowMaxDist: 220 });
        if (isBridgeApproach) tiledBridgeApproachMeshes.push(t);
        if (isBridgeApproachParapet) tiledBridgeApproachParapetMeshes.push(t);
        if (isRoadEmbankment) tiledRoadEmbankmentMeshes.push(t);
      }
      await yieldIfNeeded(110);
    }
    if (roadNetwork.userData.roadShared) {
      roadNetwork.userData.roadShared.bridgeApproachMeshes = tiledBridgeApproachMeshes;
      roadNetwork.userData.roadShared.bridgeApproachParapetMeshes = tiledBridgeApproachParapetMeshes;
      roadNetwork.userData.roadShared.roadEmbankmentMeshes = tiledRoadEmbankmentMeshes;
    }
  }

  // 第一刀：核心地标智能远近分层 + 240m 地面阴影裁剪（天际线主建筑/主塔/山体/屋顶常驻 Infinity，零外观退化）
  const LANDMARK_SKYLINE_RE =
    /tower|spire|pagoda|mountain|hill|cliff|peak|gate|hall|pavilion|sail|mall|podium|roof|facade|main|plaza|terrace|temple|wall|bridge|statue|fountain/i;
  const LANDMARK_CANOPY_DIST = { mobile: 950, balanced: 1350, high: 1900 };
  const registerLandmarkDetailCuller = (rootGroup) => {
    if (!rootGroup) return;
    const tmpBox = new THREE.Box3();
    const tmpSize = new THREE.Vector3();
    rootGroup.updateMatrixWorld(true);
    rootGroup.traverse((o) => {
      if (!o.isMesh || !o.visible || o.isPoints || o.isLine) return;
      const name = typeof o.name === 'string' ? o.name : '';
      tmpBox.setFromObject(o);
      if (tmpBox.isEmpty()) return;
      tmpBox.getSize(tmpSize);
      const sizeY = tmpSize.y;
      const maxSpan = Math.max(tmpSize.x, tmpSize.z);
      const topY = tmpBox.max.y;
      o.userData.worldBox = tmpBox.clone();

      let maxDist = 900;
      let aerialMaxDist = Infinity;

      if (/LeavesNear/i.test(name)) {
        maxDist = 260;
        aerialMaxDist = 450;
      } else if (/trunk/i.test(name)) {
        maxDist = 550;
        aerialMaxDist = 1100;
      } else if (/canopy|crown|foliage|blossom|forest/i.test(name)) {
        maxDist = LANDMARK_CANOPY_DIST;
        aerialMaxDist = Infinity;
      } else if (
        sizeY >= 14 ||
        maxSpan >= 38 ||
        topY >= 24 ||
        (LANDMARK_SKYLINE_RE.test(name) && (sizeY >= 7 || maxSpan >= 18))
      ) {
        maxDist = Infinity;
        aerialMaxDist = Infinity;
      } else if (sizeY < 4.5 && maxSpan < 14) {
        maxDist = 340;
        aerialMaxDist = Infinity;
      } else if (sizeY < 11 && maxSpan < 26) {
        maxDist = 520;
        aerialMaxDist = Infinity;
      }

      detailCuller.add(o, maxDist, 0, { aerialMaxDist, shadowMaxDist: 240 });
    });
  };
  registerLandmarkDetailCuller(landmarksLayer);

  // 第二刀：城市功能区与洋紫荆大树群粗粒度切片（900m / minCount=120）+ 按画质距离分级 + 全局 220m 地面阴影裁剪
  {
    const CANOPY_VIEW_DIST = { mobile: 950, balanced: 1450, high: 2100 };
    const URBAN_FACILITY_DIST = { mobile: 260, balanced: 360, high: 360 };
    const instancedRule = (name) => {
      if (/canopy|crown|blossom|leaf|foliage|petal/i.test(name)) {
        return { maxDist: CANOPY_VIEW_DIST, aerialMaxDist: Infinity };
      }
      if (/trunk/i.test(name)) {
        return { maxDist: 550, aerialMaxDist: 1100 };
      }
      return { maxDist: URBAN_FACILITY_DIST, aerialMaxDist: 900 };
    };
    for (const layer of [urbanDistricts, bauhiniaLayer]) {
      const instList = [];
      layer.traverse((o) => {
        if (o.isInstancedMesh && o.name !== 'BauhiniaFallingPetals') instList.push(o);
      });
      for (const im of instList) {
        const rule = instancedRule(im.name);
        for (const t of splitInstancedIntoTiles(im, 900, 120)) {
          detailCuller.add(t, rule.maxDist, 0, {
            aerialMaxDist: rule.aerialMaxDist,
            shadowMaxDist: 220,
          });
        }
        await yieldIfNeeded(110);
      }
    }
    // 功能区非 InstancedMesh 子件与跨江大桥仅挂 220m 地面阴影裁剪（maxDist=Infinity 绝不干扰原有显隐逻辑）
    urbanDistricts.traverse((o) => {
      if (o.isMesh && !o.isInstancedMesh && o.castShadow) {
        detailCuller.add(o, Infinity, 0, { shadowMaxDist: 220 });
      }
    });
    crossRiverBridges.traverse((o) => {
      if (o.isMesh && o.castShadow) {
        detailCuller.add(o, Infinity, 0, { shadowMaxDist: 220 });
      }
    });
  }

  registerBuildingView(proceduralBuildings, detailCuller);

  // 6. 双端自适应画质与建筑瓦片裁剪
  const perfManager = createPerformanceManager({
    engine,
    proceduralBuildings,
    urbanDistricts,
    bauhiniaLayer,
    skyLayer,
    streetStreamer,
    initialTier: initialQuality,
  });
  buildingStreamer?.attachPerfManager?.(perfManager);
  opsPerfRef = perfManager;
  const _initialAppliedQuality = perfManager.getQuality();
  setMapTextureQualityTier(_initialAppliedQuality);
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('lz-no-blur', _initialAppliedQuality === 'mobile');
  }
  detailCuller.setTier(_initialAppliedQuality);
  (streetStreamer?.setQualityTier || streetStreamer?.userData?.setQualityTier)?.(_initialAppliedQuality);
  if (typeof perfManager.onQualityChange === 'function') {
    perfManager.onQualityChange((tier, profile, meta) => {
      setMapTextureQualityTier(tier);
      detailCuller.setTier(tier);
      detailCuller.update(0, engine.camera, true);
      buildingStreamer?.setQualityTier?.(tier);
      remotePlayers?.setQualityTier?.(tier);
      livingTraffic?.setQualityTier?.(tier);
      (streetStreamer?.setQualityTier || streetStreamer?.userData?.setQualityTier)?.(tier);
      multiplayer?.setDeviceTier?.(tier);
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('lz-no-blur', tier === 'mobile');
      }
      startMenu?.sync?.({ quality: tier });
      if (meta?.autoDowngraded === true) {
        const tierLabel = profile?.label || (tier === 'mobile' ? '移动流畅' : tier === 'balanced' ? '均衡模式' : tier);
        hud?.toast?.(`检测到帧率偏低，已自动切换至「${tierLabel}」以保持流畅`, 3800);
      }
    });
  }

  let riverRush = null;
  let goldenAxis = null;
  let livingTraffic = null;
  let cityAdScreens = null;
  let o2oMerchants = null;
  let o2oModal = null;
  let fridgeBuffSec = 0;
  let fridgeCooldownUntilMs = 0;
  let noodleBuffSec = 0;
  function getGlobalLuckMult() {
    let m = 1.0;
    const specM = Number(citySpectacle?.getLuckBuffMult?.());
    if (Number.isFinite(specM) && specM > 1) m *= specM;
    const homeM = Number(realEstate?.getActiveHomeBuff?.()?.luckMult);
    if (Number.isFinite(homeM) && homeM > 1) m *= homeM;
    const petM = Number(
      companionPets?.getActiveSynergyBonus?.()?.luckMult ??
        progressStore?.getActivePetBonus?.()?.luckMult
    );
    if (Number.isFinite(petM) && petM > 1) m *= petM;
    const propBuffs = streetProps?.getActiveBuffs?.();
    if (propBuffs?.luckBoostSec > 0) m *= 1.15;
    if (Number.isFinite(Number(propBuffs?.teaLuckMult)) && Number(propBuffs.teaLuckMult) > 1) {
      m *= Number(propBuffs.teaLuckMult);
    }
    const teaM = Number(maanshanScenic?.getActiveTeaBuff?.()?.luckMult);
    if (Number.isFinite(teaM) && teaM > 1) m *= teaM;
    if (noodleBuffSec > 0) m *= 1.12;
    return Math.min(2.25, Math.max(1.0, Number(m.toFixed(3))));
  }

  // 城市局部灯光场：路灯与橱窗的光（夜景/日落的主要光源）
  const cityLights = createCityLightField({
    materials: engine.materials,
    getSources: (out) => {
      const list = streetStreamer.userData.getActiveLightSources(out) || out;
      riverRush?.getLightSources?.(list);
      return list;
    },
  });
  engine.scene.add(cityLights.halo);

  // 7. 时段与白膜切换（与 48 分钟连续昼夜时钟双向协同，去重避免同帧 3× 重复刷全城图层）
  let luobozhouSunsetBar = null;
  let barSystem = null;
  let poolClubs = null;
  const _tmpSunDir = new THREE.Vector3();
  let lastAppliedLayerTod = '';
  let lastAppliedLayerMode = '';
  function applyTimeOfDayToLayers(tod, { force = false } = {}) {
    const t = tod === 'night' ? 'night' : tod === 'sunset' ? 'sunset' : 'day';
    const matMode = engine?.materials?.mode || 'toon';
    if (!force && lastAppliedLayerTod === t && lastAppliedLayerMode === matMode) return;
    lastAppliedLayerTod = t;
    lastAppliedLayerMode = matMode;
    const nightGlow = t === 'night' ? 1.0 : t === 'sunset' ? 0.5 : 0.0;
    const sunDir = engine.getSunDirection(_tmpSunDir);
    terrainAndRiver.userData?.setWaterTimeOfDay?.(t, sunDir);
    fengqingPort.userData?.setTimeOfDay?.(t);
    maanshanYufeng.userData?.setTimeOfDay?.(t);
    apt?.setTimeOfDay?.(t);
    bauhiniaLayer.userData?.setTimeOfDay?.(t);
    nightLightsLayer.userData?.setTimeOfDay?.(t);
    proceduralBuildings.userData?.setTimeOfDay?.(t);
    (streetStreamer.setTimeOfDay || streetStreamer.userData?.setTimeOfDay)?.(t);
    livingTraffic?.setTimeOfDay?.(t);
    riverRush?.setTimeOfDay?.(t, nightGlow);
    luobozhouSunsetBar?.setTimeOfDay?.(t, nightGlow);
    cityLights.setTimeOfDay(t);
    setShopWindowTimeOfDay(t);
    sound.setTimeOfDay(t);
  }
  engine.onTimeOfDayChange((tod) => applyTimeOfDayToLayers(tod));
  worldClock.onDiscreteTodChange((tod) => applyTimeOfDayToLayers(tod));

  let startMenu = null;
  let directorStudio = null;
  function setTimeOfDay(tod) {
    localWeatherClockOverride = true;
    maanshanScenic?.cancelLightingCeremony?.();
    if (engine.materials.mode === 'clay') engine.materials.setMode('toon');
    const nextTod = engine.setTimeOfDay(tod);
    worldClock.setDiscreteTimeOfDay(nextTod);
    applyTimeOfDayToLayers(nextTod);
    startMenu?.sync?.({ timeOfDay: nextTod });
    directorStudio?.syncBarUI?.();
    engine.renderOnce();
  }

  function syncVisualStylePbrMix() {
    const pbrMix = engine.materials.mode === 'clay' ? 0 : 1;
    proceduralBuildings.userData?.setPbrMix?.(pbrMix);
    (streetStreamer.setPbrMix || streetStreamer.userData?.setPbrMix)?.(pbrMix);
    livingTraffic?.setPbrMix?.(pbrMix);
    goldenAxis?.setPbrMix?.(pbrMix);
  }
  syncVisualStylePbrMix();
  engine.materials.onModeChange(() => {
    syncVisualStylePbrMix();
    engine.invalidateShadows();
  });

  let worldHydrator = null;
  let presetIdx = 0;
  function goToPreset(id, immediate = false, opts = {}) {
    const preset = engine.resolvePreset(id);
    if (!preset) return false;
    if (bootReady && !opts.transient) {
      const [x, , z] = preset.target;
      // 全城远景已有常驻建筑轮廓，不在移动端把每块近景瓦片都拉入内存。
      if (preset.position[1] > 420) {
        worldHydrator?.hydrateAllSync?.();
        roadStreamer?.ensureAllLoaded?.()?.catch?.(() => {});
      } else {
        worldHydrator?.hydrateAroundSync?.(x, z, 2200);
        buildingStreamer?.ensureRegionLoaded?.(x, z, 1800)?.catch?.(() => {});
        roadStreamer?.ensureRegionLoaded?.(x, z, 1800)?.catch?.(() => {});
      }
    }
    const ok = engine.goToPreset(id, immediate, { skipRender: true });
    if (ok) {
      detailCuller.update(0, engine.camera, true);
      perfManager.forceCull(engine.controls.target, engine.camera);
      engine.invalidateShadows();
      if (immediate && !opts.skipRender) engine.renderOnce();
    }
    return ok;
  }

  let toggleDevModeStudio = () => Promise.resolve(false);
  let toggleReadOnlyDiagStrip = () => Promise.resolve(false);

  window.addEventListener('keydown', (e) => {
    if (!bootReady || e.repeat) return;
    if (e.code === 'KeyG' && e.ctrlKey && e.shiftKey && e.altKey) {
      if (!canExposeFullDebugHandles()) return;
      e.preventDefault();
      void toggleDevModeStudio();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (e.code === 'F9' && !e.altKey && !e.shiftKey) {
      if (!canExposeFullDebugHandles()) return;
      e.preventDefault();
      void toggleDevModeStudio();
      return;
    }
    if (e.code === 'F8' && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      void toggleReadOnlyDiagStrip();
      return;
    }
    if (e.code === 'F3' && !e.altKey) {
      if (!directorStudio?.isCreatorMode) return;
      e.preventDefault();
      engine.materials.toggleMode();
      engine.invalidateShadows();
    } else if (e.code === 'KeyT' && e.altKey) {
      const ae = document.activeElement;
      const inTextInput = Boolean(
        ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)
      );
      if (inTextInput || authModal?.isOpen) return;
      if (!canControlWorldEnv()) return;
      e.preventDefault();
      const cur = engine.getTimeOfDay();
      const nextTod = cur === 'day' ? 'sunset' : cur === 'sunset' ? 'night' : 'day';
      const res = handleSetTimeOfDay(nextTod);
      if (!res) return;
      sound.playUiClick?.();
      hud?.toast?.(res.syncedOnline ? `时段：${res.label}（全城已同步）` : `时段：${res.label}`);
    } else if (e.code === 'F4' && !e.altKey) {
      if (!directorStudio?.isCreatorMode) return;
      e.preventDefault();
      presetIdx = (presetIdx + 1) % VIEW_PRESETS.length;
      goToPreset(VIEW_PRESETS[presetIdx]);
    }
  });

  // 手机轻量档：萝卜洲落日俱乐部景观提前分段装配（每段主动让出主线程），
  // 原来在 92% 处一次性同步构建约 2~3 秒（平板上更长），会卡住进度并被安卓判为「应用无响应」。
  if (bootMobileLite && !sunsetScenery) {
    setLoadingProgress(89, '装配萝卜洲落日俱乐部…');
    await yieldIfNeeded(0);
    const { prepareSunsetBarSceneryAsync } = await import('./map/landmarks/luobozhou-sunset-bar/index.js');
    sunsetScenery = await prepareSunsetBarSceneryAsync(engine.materials, () => yieldIfNeeded(0));
    await yieldIfNeeded(0);
  }

  // 7b. 玩家：全城碰撞 + 第三人称街头角色（默认进入；V 切换自由镜头）
  await progressStep(90, '构建全城碰撞系统…');
  const collision = createWorldCollision({
    geometryData,
    urbanData,
    mapCtx,
    roadShared: roadNetwork.userData.roadShared,
    roadLayer: roadNetwork,
    terrainLayer: terrainAndRiver,
    bridgesLayer: crossRiverBridges,
    landmarksLayer,
    viaductLayer: viaductAndCreekBridges,
    urbanLayer: urbanDistricts,
  });
  const livingDistricts = await createLivingDistricts({
    parent:landmarksLayer, lib:engine.materials, collision, mapCtx, geometryData, yieldIfNeeded, water:terrainAndRiver.userData.waterMaterials,
    deferLandmarks:shouldDeferOuterWorld,
  });
  livingDistricts.update(engine.camera.position,bootMobileLite);
  earlyReleaseMobileLayer('livingDistricts', livingDistricts.city, 'attrsOnly', false);
  const groveDetail = createGroveDetail();
  for (const layer of [landmarksLayer, bauhiniaLayer, urbanDistricts]) groveDetail.add(layer);
  engine.registerDetailFilter(groveDetail);
  engine.staticMapMatrices.track(roadNetwork);
  engine.staticMapMatrices.track(viaductAndCreekBridges);
  engine.staticMapMatrices.track(crossRiverBridges);
  engine.staticMapMatrices.track(urbanDistricts);
  if (!proceduralBuildings.userData.isBakedStreaming) engine.staticMapMatrices.track(proceduralBuildings);
  if (collision.gateOverlayGroup) engine.scene.add(collision.gateOverlayGroup);
  await progressStep(91, '构建障碍网格…');
  // 模型障碍网格：地标、小区、桥、高架与引桥防撞护栏用实际模型生成碰撞（按玩家周边按需懒加载 + 远处淘汰）；街景分块的长椅 / 凉亭 / 树 / 路灯随加载增删
  const obstacleGrid = createMeshObstacleGrid({ mapCtx });
  for (const n of ['LandmarksLayer', 'UrbanDistrictsLayer', 'CrossRiverBridgesLayer', 'ViaductAndCreekBridgeLayer']) {
    obstacleGrid.addStaticLayer(engine.layers.get(n));
    await yieldIfNeeded(100);
  }
  const approachParapetMeshes = roadNetwork.userData.roadShared?.bridgeApproachParapetMeshes || [];
  for (const pm of approachParapetMeshes) {
    if (typeof obstacleGrid.addStaticMesh === 'function') {
      obstacleGrid.addStaticMesh(pm);
    } else {
      obstacleGrid.addStaticLayer(pm);
    }
  }
  const roadEmbankmentMeshes = roadNetwork.userData.roadShared?.roadEmbankmentMeshes || [];
  for (const em of roadEmbankmentMeshes) {
    if (typeof obstacleGrid.addStaticMesh === 'function') {
      obstacleGrid.addStaticMesh(em);
    } else {
      obstacleGrid.addStaticLayer(em);
    }
  }
  // 注册道路护栏、滨江石柱/护栏/池塘石缘、紫荆/滨江树干等由未全层注册图层导出的实体障碍
  const seenExtraObstacles = new Set();
  const registerExtraObstacles = (layer) => {
    if (!layer) return;
    const addOne = (m) => {
      if (!m || seenExtraObstacles.has(m)) return;
      if (m.isMesh && (!m.parent || !m.geometry || !m.geometry.attributes?.position)) return;
      seenExtraObstacles.add(m);
      if (typeof obstacleGrid.addStaticMesh === 'function') {
        obstacleGrid.addStaticMesh(m);
      } else {
        obstacleGrid.addStaticLayer(m);
      }
    };
    if (Array.isArray(layer.userData?.extraObstacleMeshes)) {
      for (const m of layer.userData.extraObstacleMeshes) addOne(m);
    }
    layer.traverse((o) => {
      if (o.isMesh && o.userData?.extraObstacle === true) addOne(o);
    });
  };
  registerExtraObstacles(roadNetwork);

  registerExtraObstacles(terrainAndRiver);
  registerExtraObstacles(bauhiniaLayer);
  roadStreamer?.attachSystems?.({
    detailCuller,
    perfManager,
    collision,
    obstacleGrid,
    engine,
  });
  if (urlUnlockAll && roadStreamer?.ensureAllLoaded) {
    await roadStreamer.ensureAllLoaded().catch(() => {});
  }
  openSpaceMapper.setCollision?.(collision, obstacleGrid);

  // 黄金滨江动线 4 处手工微地标（直接挂入 engine.scene 保留 S4 白名单并接入平面倒影；注册全部实体障碍与可行走木栈台）
  goldenAxis = createGoldenAxisMicroLandmarks({ mapCtx, collision, materials: engine.materials });
  engine.scene.add(goldenAxis.group);
  registerExtraObstacles(goldenAxis.group);
  if (goldenAxis.group.userData?.walkableMeshes?.length) {
    collision.registerWalkableLayer?.(goldenAxis.group, 'landmark', {
      filter: (o) => o.userData?.walkable === true,
      forceInclude: true,
    });
  }
  goldenAxis.setPbrMix?.(engine.materials.mode === 'clay' ? 0 : 1);

  await progressStep(92, '准备角色与出生点…');
  const [
    { createPlayer },
    { DEFAULT_LOOK },
    { getVehicleDef, REMOVED_PLAYER_VEHICLE_IDS },
    { createEmoteWheel },
    { createGameHUD },
    { createTitleStage },
    { createNpcSystem },
    { createRoadNavSystem },
    { createIndoorZoneManager },
    { createMissionManager },
    { createStreetPropsSystem },
    { createRiverRushCourse },
    { createMaanshanScenicExperience },
    { createLiujiangFishingSystem },
    { createStreetSpeedTraps, SPEED_TRAP_SITES },
    { createNightMarketRingToss },
    { createStreetGamesSystem },
    { createBasketball3DGame },
    { createArcadeHall },
    { createDay1Director },
    { createLiujiangSpiritWhale },
    { createSkyStarRailLayer },
    { createOtherworldSkyLanterns },
    { createFengqingAntiGravityColumn },
    { createOtherworldDirector },
    { createCityLivingTraffic },
    { createCityPulseEngine },
    { createStreetStallBusiness },
    { createSkyMonorailSystem, createAirshipSystem },
    { createPublicSchoolsSystem, buildSchoolPreview },
    { createLiuzhouMixCLayer },
    { createLiuZongyuanStatueLayer },
    { createOrientalPearlTowerLayer },
    { createMultiplayerClient },
    { createRemotePlayerManager },
    {
      NET_FLAG_HEADLIGHTS,
      NET_FLAG_HAZARDS,
      NET_FLAG_BRAKING,
      NET_FLAG_DRIFTING,
      NET_FLAG_REVERSING,
      NET_FLAG_WHEELIE,
      NET_FLAG_CROUCH,
      NET_FLAG_UMBRELLA_OPEN,
      NET_FLAG_UMBRELLA_EXPLICIT,
      NET_FLAG_LIGHTS_EXPLICIT,
      NET_FLAG_CRASHED,
      NET_FLAG_FISHING,
      NET_FLAG_FISHING_CAST,
      NET_FLAG_SWIMMING,
      NET_FLAG_SWIM_SPRINT,
      NET_PARKOUR_SHIFT,
      encodeParkourCode,
    },
    { createRemoteRideController },
    { createMultiplayerHUD },
    { createCityAdScreenManager },
    { createO2OMerchantSystem },
    { createFireworkShowDirector },
    { createFireworkShowHUD },
    { createCitySpectacleService },
    { createRealEstateSystem },
    { createCompanionPetSystem },
    { createAerialDroneSystem },
    { createWatercraftSystem },
    { createVenueProtectionRegistry },
    { createVenueKeepClearMarkings },
    { createTouchControls },
    { createLuobozhouSunsetBar },
    { createBarExperienceSystem },
    { createPoolClubs },
  ] = await batch3Promise;
  const venueProtection = createVenueProtectionRegistry({ collision, seedCoreZones: true });
  const venueMarkings = createVenueKeepClearMarkings({
    scene: engine.scene,
    collision,
    registry: venueProtection,
  });
  venueMarkings.setClayMode(engine.materials.mode === 'clay');
  // 本地试玩共用真实玩家、场景和碰撞，只调整初次出生点。线上保持游艇登岛。
  const islandPreview = autoStart && isDevBuild && isLocalHost && urlParams.get('island') === '1'
    ? islandPreviewEntry(urlParams) : null;
  // 本机匿名试玩从门外起步。正式包和已登录角色照常读档，入场仍要实际走到柜台或门口。
  const previewVenue = autoStart && isLocalHost && isDevBuild && !islandPreview && !authClient.isLoggedIn()
    ? urlParams.get('venue') : null;
  const venueStart = previewVenue === 'arcade' ? { ...ARCADE.street, yaw: ARCADE.yaw }
    : previewVenue === 'fishing' ? { ...(await import('./game/fishing/FishingPlan.js')).FISHING_CLUB_INFO.entrancePos }
    : null;
  const spawnPt = islandPreview?.spawn ?? venueStart ?? collision.getSafeSpawnPoint(-470, 452);
  if (bootMobileLite) await yieldIfNeeded();
  const player = createPlayer({
    sampleBelt: sampleWuxingBelt,
    engine,
    collision,
    mapCtx,
    obstacleGrid,
    sound,
    progressStore,
    spawn: { ...spawnPt, yaw: islandPreview?.yaw ?? venueStart?.yaw ?? Math.PI / 2 },
  });
  playerRef = player;
  opsPlayerRef = player;

  // 午夜里世界核心视觉样板（直接挂入 engine.scene：自动纳入百里柳江实时平面倒影且不触发 S4 静态图层白名单）
  const otherworldRoot = new THREE.Group();
  otherworldRoot.name = 'MidnightOtherworldRoot';
  otherworldRoot.visible = false;
  engine.scene.add(otherworldRoot);

  const otherworldWaterY = Number.isFinite(terrainAndRiver?.userData?.waterY)
    ? terrainAndRiver.userData.waterY
    : (Number.isFinite(mapCtx?.waterY) ? mapCtx.waterY : -5.0);

  // 全城活体车流（五菱宏光 Mini EV / 柳州青白出租车 / 电动公交 / 电驴骑手）+ 百里柳江水上公交与夜游画舫
  const initialTrafficTier = perfManager?.getQuality?.() || bootQualityTier;
  if (bootMobileLite) await yieldIfNeeded();
  livingTraffic = createCityLivingTraffic({
    crosswalkIndex: roadNetwork.userData.roadShared?.crosswalkIndex,
    geometryData,
    mapCtx,
    collision,
    waterY: otherworldWaterY,
    materials: engine.materials,
    qualityTier: initialTrafficTier,
    mobileLite: initialTrafficTier === 'mobile' || bootMobileLite,
  });
  engine.scene.add(livingTraffic.group);
  livingTraffic.setTimeOfDay?.(engine.getTimeOfDay());
  livingTraffic.setPbrMix?.(engine.materials.mode === 'clay' ? 0 : 1);
  player.setTrafficNearMissSampler?.((px, pz, speedMps, heading) =>
    livingTraffic?.sampleNearMiss?.(px, pz, speedMps, heading) || null
  );

  const otherworldWhale = createLiujiangSpiritWhale({ waterY: otherworldWaterY });
  const otherworldStarRail = createSkyStarRailLayer();
  const otherworldLanterns = createOtherworldSkyLanterns();
  const otherworldAntiGravity = createFengqingAntiGravityColumn({
    collision,
    mapCtx,
    waterY: otherworldWaterY,
  });
  otherworldRoot.add(
    otherworldWhale.group,
    otherworldStarRail.group,
    otherworldLanterns.group,
    otherworldAntiGravity.group
  );
  const otherworld = createOtherworldDirector({
    engine,
    skyLayer,
    otherworldRoot,
    whale: otherworldWhale,
    starRail: otherworldStarRail,
    lanterns: otherworldLanterns,
    antiGravity: otherworldAntiGravity,
    sound,
    hud: { toast: (...args) => hud?.toast?.(...args) },
  });
  if (!otherworld.getState?.()?.enabled && (otherworld.getMix?.() ?? 0) <= 0.001) {
    otherworldRoot.visible = false;
  }
  player.setUpdraftSampler?.((x, y, z) => otherworld.sampleUpdraftAt(x, y, z));

  let lastLocalAuthorWeatherAt = 0;
  let lastLocalAuthorOtherworldAt = 0;
  let lastLocalAuthorTimeAt = 0;
  const AUTHOR_TOD_HOURS = Object.freeze({ day: 10.5, sunset: 17.6, night: 20.8 });
  const AUTHOR_TOD_LABELS = Object.freeze({ day: '晴昼', sunset: '日落', night: '蓝调夜景' });

  function canControlWorldEnv(userArg = null) {
    const u = userArg || (authClient?.isLoggedIn?.() ? authClient?.getUser?.() : null);
    if (!u) return false;
    const uname = typeof u.username === 'string' ? u.username.trim().toLowerCase() : '';
    return u.role === 'author' && uname === 'xiexiong';
  }

  function handleSetTimeOfDay(tod) {
    if (!canControlWorldEnv()) return null;
    lastLocalAuthorTimeAt = performance.now();
    maanshanScenic?.cancelLightingCeremony?.();
    if (engine.materials.mode === 'clay') engine.materials.setMode('toon');
    const nextTod = engine.setTimeOfDay(tod);
    const targetHours = AUTHOR_TOD_HOURS[nextTod] ?? 10.5;
    worldClock.setDiscreteTimeOfDay(nextTod);
    applyTimeOfDayToLayers(nextTod);
    startMenu?.sync?.({ timeOfDay: nextTod });
    directorStudio?.syncBarUI?.();
    engine.renderOnce();
    const syncedOnline = Boolean(
      multiplayer?.isConnected?.() && multiplayer?.sendAdminEnv?.({ timeHours: targetHours })
    );
    if (!syncedOnline) localWeatherClockOverride = true;
    return {
      tod: nextTod,
      label: AUTHOR_TOD_LABELS[nextTod] || nextTod,
      syncedOnline,
    };
  }

  function handleToggleOtherworld() {
    if (!canControlWorldEnv()) return false;
    if (!opsManager.isFeatureEnabled('otherworld')) {
      hud?.toast?.('里世界奇观玩法临时维护中', 2600);
      return false;
    }
    lastLocalAuthorOtherworldAt = performance.now();
    const nextEnabled = otherworld.toggle({ silent: true });
    const syncedOnline = Boolean(
      multiplayer?.isConnected?.() && multiplayer?.sendAdminEnv?.({ otherworldActive: nextEnabled })
    );
    if (nextEnabled) {
      sound.playQuestStepDone?.();
      hud?.toast?.(
        syncedOnline
          ? '午夜里世界已降临 · 全城星海已同步（按 Alt+O 返回表世界）'
          : '午夜里世界已降临 · 百里柳江星海开启（按 Alt+O 返回表世界）',
        3600
      );
    } else {
      sound.playUiClick?.();
      hud?.toast?.(
        syncedOnline ? '已返回表世界 · 全城天色已同步' : '已返回表世界 · 柳州日常天色',
        2800
      );
    }
    hud?.setOtherworldState?.(otherworld.getState());
    return nextEnabled;
  }

  function handleCycleWeather() {
    if (!canControlWorldEnv()) return null;
    lastLocalAuthorWeatherAt = performance.now();
    const w = worldClock.cycleWeather();
    if (!w) return null;
    const syncedOnline = Boolean(
      multiplayer?.isConnected?.() && multiplayer?.sendAdminEnv?.({ weatherId: w.id })
    );
    if (!syncedOnline) localWeatherClockOverride = true;
    return { ...w, syncedOnline };
  }

  function handleSetWeather(id) {
    if (!canControlWorldEnv()) return null;
    lastLocalAuthorWeatherAt = performance.now();
    const w = worldClock.setWeather(id, { lock: true });
    if (!w) return null;
    const syncedOnline = Boolean(
      multiplayer?.isConnected?.() && multiplayer?.sendAdminEnv?.({ weatherId: w.id })
    );
    if (!syncedOnline) localWeatherClockOverride = true;
    return { ...w, syncedOnline };
  }
  // 街景分块同步（事件驱动：仅在 StreetChunkStreamer 触发 onChunkChange 时刷新，零每 0.25s 全量遍历）
  const chunkSig = new Map();
  const seenChunkNames = new Set();
  function syncStreetObstacles() {
    if (!streetObstaclesDirty) return;
    streetObstaclesDirty = false;
    seenChunkNames.clear();
    const holder = streetStreamer.getObjectByName('StreamedStreetChunks') || streetStreamer;
    for (const g of holder.children) {
      if (!g.name || !g.name.startsWith('StreetChunk_')) continue;
      let instCnt = 0;
      let meshCnt = 0;
      g.traverse((o) => {
        if (o.isInstancedMesh) instCnt += o.count;
        else if (o.isMesh) meshCnt++;
      });
      const sig = `${instCnt}_${meshCnt}`;
      seenChunkNames.add(g.name);
      if (chunkSig.get(g.name) !== sig) {
        chunkSig.set(g.name, sig);
        obstacleGrid.addDynamicSource(g.name, g);
      }
    }
    for (const k of chunkSig.keys()) {
      if (!seenChunkNames.has(k)) {
        chunkSig.delete(k);
        obstacleGrid.removeDynamicSource(k);
      }
    }
  }
  let npcSystem = null;
  const emoteWheel = createEmoteWheel({
    player,
    sound,
    toast: (t) => hud && hud.toast(t),
    canOpen: () =>
      Boolean(
        player.enabled &&
          !titleStage.isActive &&
          !directorStudio?.isDroneActive &&
          !riverRush?.isActive?.() &&
          !aquariumViewActive &&
          !fishing?.isActive?.() &&
          !ringToss?.isActive?.() &&
          !streetGames?.isActive?.() &&
          !basketball3D?.isActive?.() &&
          !realEstate?.isTelescopeActive?.() &&
          !hud?.isModalOpen?.() &&
          !garageMenu?.isOpen &&
          !isAnyEconomyModalOpen() &&
          !aerialDrone?.isActive?.() &&
          !o2oModal?.isOpen &&
          !opsManager.isAnyModalOpen() &&
          !isLeaderboardOpen() &&
          !isFriendsOpen() &&
          !characterCreator?.isOpen &&
          !idCardCutscene?.isPlaying &&
          !authModal?.isOpen &&
          !renameModal?.isOpen &&
          !firstPlayTutorial?.isOpen?.() &&
          !identity.cardOpen &&
          (!player.isExternalRiding || player.canUseExternalEmotes)
      ),
  });
  const titleStage = createTitleStage({
    engine,
    player,
    collision,
    mapCtx,
    onShotCut: (_shot, focusTarget) => {
      detailCuller.update(0, engine.camera, true);
      perfManager.forceCull(focusTarget || engine.controls.target, engine.camera);
    },
  });

  let playFov = 62;
  let hud = null;
  const notebook = createCityNotebook({
    lib:engine.materials, player, city:livingDistricts, progressStore, sound,
    toast:(text,ms)=>hud?.toast?.(text,ms), open:openLifestyleHubModal,
    blocked:()=>isFirstPlayTutorialBlocking() || otherworld.isEnabled(),
  });
  let monorail = null;
  let airship = null;
  let maanshanScenic = null;
  let fishing = null;
  let aquariumViewActive = false;
  let aquariumViewerUI = null;
  let exitAquariumView = () => false;
  let speedTraps = null;
  let arcadeHall = null;
  let ringToss = null;
  let streetGames = null;
  let basketball3D = null;
  let day1Director = null;
  let cityPulse = null;
  let stallBusiness = null;
  let trades = null;
  let citySpectacle = null;
  let fashionStoreModal = null;
  let realEstate = null;
  let realEstateModal = null;
  let companionPets = null;
  let aerialDrone = null;
  let watercraft = null;
  let boatDockModal = null;
  let lifestyleHubModal = null;
  let firstPlayTutorial = null;
  let minigameMovementLocked = false;
  // Esc 和方向键可能在同一帧到达。进出场回调同步交接移动控制，帧循环再兜底。
  function syncMinigameMovement() {
    const locked = Boolean(fishing?.isActive?.() || ringToss?.isActive?.() ||
      streetGames?.isActive?.() || basketball3D?.isActive?.());
    if (locked === minigameMovementLocked) return;
    minigameMovementLocked = locked;
    player.setMovementLocked?.(locked);
  }
  let garageMenu = null;
  let leaderboardModal = null;
  let friendsModal = null;
  let walkInvites = null;
  let indoorManager = null;
  let multiplayer = null;
  let remotePlayers = null;
  let multiplayerHud = null;
  let pendingSavedState = null;
  let restoredSavedForUserId = null;
  let worldEntryReady = false;
  const OUTDOOR_RESUME_WINDOW_MS = 5 * 60 * 1000;
  let explicitLoginSession = false;

  const identity = createResidentIdentity({
    authClient, authModal, autoStart, residentSession, progressStore, apt, engine, player, sound,
    titleStage, returnToTitle, enterApartmentWithCurtain: (opts) => enterApartmentWithCurtain(opts),
    getHud: () => hud, getIndoorManager: () => indoorManager, getRealEstate: () => realEstate,
    getDirector: () => directorStudio,
  });
  const {
    renameModal, characterCreator, idCardCutscene, refreshApartmentIdCardFrame,
    openIdCardModal, closeIdCardModal, openFreeRenameModal, maybePromptFreeRename,
  } = identity;
  const {
    getPrimaryHomeDefSafe, getPrimaryHomeLabel, syncPrimaryHomeAcrossUi, enterApartmentWithCurtain,
  } = createResidenceEntry({
    engine, player, detailCuller, perfManager, titleStage, apt, residentSession, progressStore,
    getPropertyDef, PROPERTIES_CATALOG, findSavedIndoorProperty, applySavedWorldState, goHome, setPlayMode,
    refreshApartmentIdCardFrame, getRealEstate: () => realEstate, getHud: () => hud,
    getSavedState: () => pendingSavedState, getStartMenu: () => startMenu, getPlayFov: () => playFov,
  });

  function cleanupLuobozhouModesForHome() {
    if (luobozhouSunsetBar?.isRidingShuttle?.()) luobozhouSunsetBar.disembarkShuttle?.({ silent: true });
    barSystem?.exitActiveRoles?.({ silent: true });
  }

  function goHome({ wakeUp = false, propertyId = '' } = {}) {
    if (!indoorManager) return false;
    if (riverRush?.isActive?.()) riverRush.abortRun?.({ mode: 'stage' });
    if (aerialDrone?.isActive?.()) aerialDrone.exitAerialMode?.({ silent: true });
    if (watercraft?.isRiding?.()) watercraft.disembark?.({ skipTeleport: true, recall: false });
    cleanupLuobozhouModesForHome();
    exitAquariumView({ silent: true });
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    firstPlayTutorial?.close?.();
    if (leaderboardModal?.isOpen?.()) leaderboardModal.close();
    if (friendsModal?.isOpen) friendsModal.close();
    closeAllEconomyModals();
    fishing?.close?.();
    ringToss?.cancel?.();
    streetGames?.closeActive?.();
    basketball3D?.cancel?.();
    if (minigameMovementLocked) {
      minigameMovementLocked = false;
      player.setMovementLocked?.(false);
    }
    if (player.mode !== 'foot') {
      player.dismount?.({ silent: true });
    }
    const targetPid =
      (typeof propertyId === 'string' && propertyId.trim()) ||
      realEstate?.getPrimaryPropertyId?.() ||
      progressStore?.getPropertiesState?.()?.primaryId ||
      'apt_1802';
    if (targetPid !== 'apt_1802' && realEstate?.teleportToHome) {
      const res = realEstate.teleportToHome(targetPid, { wakeUp, silent: true });
      if (res?.ok) return res;
    }
    if (realEstate?.getVisitingSession?.() && realEstate?.teleportToHome) {
      const res = realEstate.teleportToHome('apt_1802', { wakeUp, silent: true });
      if (res?.ok) return res;
    }
    if (!apt) return false;
    const spawnPos = wakeUp ? apt.bedSpawnPos : apt.entrySpawnPos;
    const spawnYaw = wakeUp ? apt.bedSpawnYaw : apt.entrySpawnYaw;
    const ok = Boolean(
      indoorManager.enterZone('player-apartment', {
        spawnPos,
        spawnYaw,
      })
    );
    if (!ok) return false;
    return {
      ok: true,
      propertyId: 'apt_1802',
      spawnPos,
      spawnYaw,
      def: getPropertyDef('apt_1802') || null,
    };
  }

  function setDevBarVisible(show) {
    const devBar = document.getElementById('dev-bar');
    if (!devBar) return;
    // 普通用户模式下 #dev-bar 始终隐藏；仅作者模式且非无人机/录制/离线截帧时按需显示
    const allow = Boolean(
      show &&
      directorStudio?.isCreatorMode &&
      !directorStudio?.isDroneActive &&
      !directorStudio?.isOfflineCapture
    );
    devBar.style.display = allow ? '' : 'none';
    if (allow && getComputedStyle(devBar).display === 'none') {
      devBar.style.display = 'block';
    }
  }
  setDevBarVisible(false);

  function setPlayMode(on, opts = {}) {
    if (directorStudio?.isDroneActive) directorStudio.exitDrone();
    if (titleStage.isActive) titleStage.exitTitle();
    if (startMenu?.isVisible) startMenu.hide();
    if (!opts?.deferEngineResume && !engine.isRunning) engine.resume();
    player.setEnabled(on);
    worldEntryReady = Boolean(on);
    engine.setStudioControls(!on);
    hud.setVisible(on);
    multiplayerHud?.setVisible?.(on);
    day1Director?.setVisible?.(Boolean(on));
    setDevBarVisible(!on);
    if (on) {
      notifyUnlockAllSandboxOnce();
    }
    if (!on) {
      if (riverRush?.isActive?.()) {
        riverRush.abortRun?.({ mode: 'stage' });
      }
      monorail?.exitRide?.({ teleporting: true, silent: true });
      airship?.exitRide?.({ teleporting: true, silent: true });
      maanshanScenic?.exitMode?.({ teleporting: true, silent: true });
      exitAquariumView({ silent: true });
      if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
      firstPlayTutorial?.close?.();
      fishing?.close?.();
      ringToss?.cancel?.();
      streetGames?.closeActive?.();
      basketball3D?.cancel?.();
      if (minigameMovementLocked) {
        minigameMovementLocked = false;
        player.setMovementLocked?.(false);
      }
      emoteWheel.close();
      garageMenu?.close?.();
      closeAllEconomyModals();
      if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
      if (aerialDrone?.isActive?.()) aerialDrone.exitAerialMode?.({ silent: true });
      if (leaderboardModal?.isOpen?.()) leaderboardModal.close();
      if (friendsModal?.isOpen) friendsModal.close();
      missionManager?.cancelMission?.('');
      roadNav?.clearDestination?.();
      closeIdCardModal();
      if (engine.camera && Number.isFinite(playFov) && Math.abs(engine.camera.fov - playFov) > 0.5) {
        engine.camera.fov = playFov;
        engine.camera.updateProjectionMatrix();
      }
      engine.controls.target.set(player.position.x, player.position.y + 1.0, player.position.z);
      engine.controls.update();
    }
  }

  let wakeOnNextEntry = false;
  function handleLogout() {
    return residentSession.logout(
      () => resetResident(),
      () => hud?.toast?.('进度尚未成功保存，已保留当前游戏。请检查网络后再次退出', 4200)
    );
  }

  function resetResident({ expired = false } = {}) {
    wakeOnNextEntry = false;
    explicitLoginSession = false;
    pendingSavedState = null;
    restoredSavedForUserId = null;
    identity.reset();
    multiplayer?.disconnect?.({ allowReconnect: false });
    remotePlayers?.clear?.();
    firstPlayTutorial?.close?.();
    opsManager.closeAllModals?.();
    returnToTitle(titleStage.currentSpotId);
    player.setInputLocked?.(false);
    player.recallAllVehicles?.({ silent: true });
    localWeatherClockOverride = false;
    progressStore.clearForLogout({ preservePending: expired });
    player.setAvatarLook?.(DEFAULT_LOOK);
    startMenu?.setAuthOverlayMode?.(false);
    startMenu?.sync?.();
    void opsManager.fetchBootstrap().catch(() => null);
    hud?.toast?.(expired ? '登录已过期，请重新登录原账号同步进度' : '已退出登录', 3600);
  }

  function applyResidentLogin(result, explicit) {
    if (!residentSession.applyLogin(result)) return false;
    explicitLoginSession = Boolean(explicit);
    wakeOnNextEntry = explicitLoginSession && progressStore.isInitialized();
    pendingSavedState = null;
    startMenu?.sync?.();
    multiplayerHud?.setMutedUntil?.(Number(result.user.mutedUntil) || 0);
    multiplayerHud?.setGuestMode?.(false);
    return true;
  }

  async function enterGame(immediate = false, { deferEngineResume = false } = {}) {
    const preMaint = opsManager.getState?.();
    if (!immediate && preMaint?.maintenance?.enabled && !preMaint.whitelisted) {
      startMenu?.setMaintenanceState?.({ ...preMaint.maintenance, whitelisted: false });
      hud?.toast?.('系统维护中，请稍后再试', 2600);
      return;
    }
    // 严格「必须登录才可领证进城」门禁（?autostart=1 与导演模式除外）
    if (!immediate && !autoStart && !directorStudio?.isCreatorMode && !authClient.isLoggedIn()) {
      if (authModal.isOpen) return;
      startMenu?.setAuthOverlayMode?.(true);
      const authRes = await authModal.open({ tab: 'login' });
      if (!applyResidentLogin(authRes, true)) {
        startMenu?.setAuthOverlayMode?.(false);
        return;
      }
      const isCurrent = residentSession.capture();
      multiplayer?.connect?.();
      await opsManager.fetchBootstrap().catch(() => null);
      if (!isCurrent()) return;
      const postMaint = opsManager.getState?.();
      if (postMaint?.maintenance?.enabled && !postMaint.whitelisted) {
        startMenu?.setAuthOverlayMode?.(false);
        return;
      }
    }

    startMenu?.hide();
    if (!deferEngineResume && !engine.isRunning) engine.resume();
    // 首次入住从玄关进屋，已建档居民主动登录后从床边醒来。
    if (!immediate && !progressStore.isInitialized() && characterCreator && idCardCutscene) {
      identity.startOnboarding();
      return;
    }

    const isCurrent = residentSession.capture();
    // 短时刷新自动恢复会话时，若首包 welcome 尚未抵达则最多等待 450ms，一次决定留在原地还是回 1802 室（零二次瞬移）
    if (!immediate && !explicitLoginSession && authClient.isLoggedIn()) {
      await residentSession.waitForWelcome(450);
      if (!isCurrent()) return;
    }

    const hasSavedWorld =
      !immediate &&
      !explicitLoginSession &&
      Boolean(
        pendingSavedState &&
        pendingSavedState.userId &&
        restoredSavedForUserId !== pendingSavedState.userId &&
        isFreshResumeState(pendingSavedState, pendingSavedState._serverNow || Date.now())
      );
    const savedIsIndoor = hasSavedWorld
      ? Boolean(
          findSavedIndoorProperty(
            Number(pendingSavedState.x),
            Number(pendingSavedState.y),
            Number(pendingSavedState.z)
          )
        )
      : false;
    const willGoIndoor = Boolean(
      !immediate && (savedIsIndoor || (!hasSavedWorld && progressStore.isInitialized() && (apt || realEstate)))
    );

    // 5 分钟内短时刷新恢复室外位置时先就位玩家，确保高空俯冲准确落到真实位置
    let resumedOutdoorFresh = false;
    if (hasSavedWorld && !savedIsIndoor) {
      resumedOutdoorFresh = Boolean(applySavedWorldState(pendingSavedState));
      wakeOnNextEntry = false;
    }

    // 落地后保证「更新公告」永远作为第一个弹窗弹出；玩家关闭公告后才触发改名等次级弹窗
    const presentEntryModals = () => {
      if (autoStart || directorStudio?.isCreatorMode) return;
      const launch = () => {
        if (!isCurrent() || titleStage.isActive) return;
        const afterAnnouncements = () => {
          if (isCurrent()) maybePromptFreeRename();
        };
        const opened = opsManager.showPendingAnnouncements({ onClose: afterAnnouncements });
        if (!opened) {
          afterAnnouncements();
        }
      };
      if (opsManager.getState?.()?.bootstrapped) {
        launch();
      } else {
        void Promise.race([
          initialOpsBootstrapPromise,
          new Promise((resolve) => setTimeout(resolve, 650)),
        ]).finally(launch);
      }
    };

    const finishEnter = () => {
      if (!isCurrent()) return;
      if (willGoIndoor) {
        const useSavedIndoor = Boolean(
          !immediate &&
          savedIsIndoor &&
          pendingSavedState &&
          pendingSavedState.userId &&
          restoredSavedForUserId !== pendingSavedState.userId
        );
        const wakeFlag = wakeOnNextEntry || (!useSavedIndoor && progressStore.isInitialized());
        wakeOnNextEntry = false;
        explicitLoginSession = false;
        enterApartmentWithCurtain({
          wakeUp: wakeFlag,
          applySaved: useSavedIndoor,
          onDone: (info) => {
            if (!useSavedIndoor) {
              const welcomeMsg = info?.meta?.welcomeToast || `欢迎回到 ${getPrimaryHomeLabel()}`;
              hud?.toast?.(welcomeMsg, 2400);
            }
            presentEntryModals();
          },
        });
        return;
      }
      setPlayMode(true, { deferEngineResume });
      if (engine.camera && Number.isFinite(playFov) && Math.abs(engine.camera.fov - playFov) > 0.5) {
        engine.camera.fov = playFov;
        engine.camera.updateProjectionMatrix();
      }
      if (resumedOutdoorFresh) {
        hud?.toast?.('已回到刚刚所在位置', 2000);
      } else if (
        !immediate &&
        !explicitLoginSession &&
        pendingSavedState &&
        pendingSavedState.userId &&
        restoredSavedForUserId !== pendingSavedState.userId &&
        isFreshResumeState(pendingSavedState, pendingSavedState._serverNow || Date.now()) &&
        applySavedWorldState(pendingSavedState)
      ) {
        wakeOnNextEntry = false;
        hud?.toast?.('已回到刚刚所在位置', 2000);
      }
      explicitLoginSession = false;
      presentEntryModals();
    };

    if (titleStage.isActive) {
      titleStage.transitionToPlay(finishEnter, {
        immediate: Boolean(immediate),
        isIndoorTarget: willGoIndoor,
      });
    } else {
      finishEnter();
    }
  }

  function returnToTitle(spotId = null) {
    worldEntryReady = false;
    trades?.leave();
    removeOnboardingCurtainImmediate();
    if (riverRush?.isActive?.()) {
      riverRush.abortRun?.({ mode: 'stage' });
    }
    apt?.setLandlordPresent?.(false);
    monorail?.exitRide?.({ teleporting: true, silent: true });
    airship?.exitRide?.({ teleporting: true, silent: true });
    maanshanScenic?.exitMode?.({ teleporting: true, silent: true });
    exitAquariumView({ silent: true });
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    fishing?.close?.();
    ringToss?.cancel?.();
    streetGames?.closeActive?.();
    basketball3D?.cancel?.();
    if (minigameMovementLocked) {
      minigameMovementLocked = false;
      player.setMovementLocked?.(false);
    }
    day1Director?.setVisible?.(false);
    if (indoorManager?.isIndoors?.() && apt) {
      indoorManager.exitZone({ spawnPos: apt.lobbySpawnPos, spawnYaw: apt.lobbySpawnYaw });
    }
    player.setEnabled(false);
    hud.setVisible(false);
    multiplayerHud?.setVisible?.(false);
    emoteWheel.close();
    garageMenu?.close?.();
    closeAllEconomyModals();
    if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
    if (aerialDrone?.isActive?.()) aerialDrone.exitAerialMode?.({ silent: true });
    o2oModal?.close?.();
    if (leaderboardModal?.isOpen?.()) leaderboardModal.close();
    if (friendsModal?.isOpen) friendsModal.close();
    missionManager?.cancelMission?.('');
    roadNav?.clearDestination?.();
    closeIdCardModal();
    engine.setStudioControls(false);
    setDevBarVisible(false);
    if (titleStage.isActive) titleStage.exitTitle();
    // 主界面使用硬件解码航拍视频背景，暂停 3D 渲染循环，低配电脑 0 显卡负载
    engine.pause();
    startMenu?.sync?.();
    startMenu?.show?.();
  }

  indoorManager = createIndoorZoneManager({ player, sound, hud: null });
  const resting = createRestSystem({
    scene: engine.scene,
    player,
    indoorManager,
    taken: (spot) => remotePlayers?.isSeatTaken(spot),
  });
  player.setBeforeTeleportHandler?.(() => {
    if (indoorManager?.isIndoors?.()) {
      indoorManager.exitZone({ skipTeleport: true });
    }
  });
  player.setBeforeExternalRideHandler?.((ctrl) => {
    if (indoorManager?.isIndoors?.()) {
      if (ctrl?.reason === 'summonVehicle') {
        const curZone = indoorManager.getCurrentZone?.();
        if (curZone?.id === 'player-apartment' && apt) {
          indoorManager.exitZone({
            spawnPos: getScatteredLobbySpawnPos() || apt.lobbySpawnPos,
            spawnYaw: apt.lobbySpawnYaw,
          });
        } else {
          indoorManager.exitZone();
          if (apt && player.position && player.position.y > 12) {
            const safeStreet = getScatteredLobbySpawnPos() || apt.lobbySpawnPos;
            if (safeStreet) {
              player.teleport(safeStreet[0], safeStreet[2], safeStreet[1], {
                silent: true,
                fromIndoorManager: true,
                yaw: apt.lobbySpawnYaw,
              });
            }
          }
        }
      } else {
        indoorManager.exitZone({ skipTeleport: true });
      }
    }
  });

  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  const roadNav = createRoadNavSystem({
    scene: engine.scene,
    geometryData,
    mapCtx,
    collision,
  });

  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  npcSystem = createNpcSystem({
    scene: engine.scene,
    materials: engine.materials,
    mapCtx,
    collision,
    obstacleGrid,
    geometryData,
    crosswalks: roadNetwork?.userData?.crosswalks || null,
    isOnAsphalt: roadNetwork?.userData?.isOnAsphalt || null,
    maxDynamic: 28,
  });
  await yieldIfNeeded(100);

  function talkToNpc(npc) {
    if (!npc || indoorManager?.isIndoors?.()) return false;
    const res = npcSystem?.interactWithNpc?.(npc.id, {
      playerPos: player.position,
      weatherId: worldClock.getWeather().id,
      timeOfDay: engine.getTimeOfDay(),
      progressStore,
      hud,
      sound,
    });
    if (!res || !res.ok) return false;
    if (player.mode === 'foot' && !res.openedGame) {
      player.playEmote?.(res.playerEmoteId || 'wave');
    }
    if (res.kind === 'neighbour') notebook.onGreet(res.npc);
    if (res.kind === 'snack') {
      sound.playEmotePop?.();
      if (player.mode === 'foot') {
        player.playEmote?.('slurp');
      }
      hud?.toast?.('热腾腾现煮螺蛳粉 · 嗦完元气满满！', 2800);
    } else {
      sound.playEmotePop?.();
    }
    return true;
  }

  player.on((type, data) => {
    if (type === 'horn' && data) {
      const activeVehId =
        player.activeVehicle ||
        (player.mode === 'ride' ? (player.getActiveTwoWheelerId?.() || player.activeBikeId || 'ninebot') : null);
      const px = Number.isFinite(Number(data.pos?.x)) ? Number(data.pos.x) : player.position.x;
      const pz = Number.isFinite(Number(data.pos?.z)) ? Number(data.pos.z) : player.position.z;
      if (typeof npcSystem?.notifyPlayerHorn === 'function') {
        npcSystem.notifyPlayerHorn(px, pz, activeVehId);
      } else {
        npcSystem?.notifyHorn?.(data.pos, data.heading, activeVehId);
      }
    } else if (type === 'emote' && data?.id) {
      npcSystem?.notifyPlayerEmote?.(data.id, player.position.x, player.position.z);
    }
  });

  const hudProxy = {
    toast: (...args) => hud?.toast?.(...args),
    setWaypoint: (...args) => hud?.setWaypoint?.(...args),
    onShuttleBoarded(pier) {
      if (pier === 'mainland' && hud?.waypoint?.shuttleDock) hud.setWaypoint(null);
    },
    openSchoolModal: (...args) => hud?.openSchoolModal?.(...args),
    closeSchoolModal: (...args) => hud?.closeSchoolModal?.(...args),
    showCampusBroadcast: (...args) => hud?.showCampusBroadcast?.(...args),
    clearCampusBroadcast: (...args) => hud?.clearCampusBroadcast?.(...args),
  };
  // 萝卜洲 · 巴厘落日俱乐部 + 市区滨江 VIP 航站楼码头 + 双船实时跨江游艇航线（直接挂入 engine.scene：自动纳入百里柳江平面倒影、零 StaticMerge 压扁动画、独立注册双域地表与 3D 障碍）
  luobozhouSunsetBar = createLuobozhouSunsetBar({
    scenery: sunsetScenery,
    engine,
    player,
    collision,
    obstacleGrid,
    mapCtx,
    materialLib: engine.materials,
    hud: hudProxy,
    sound,
  });
  sunsetScenery = null;
  engine.scene.add(luobozhouSunsetBar.group);
  luobozhouSunsetBar.setTimeOfDay(engine.getTimeOfDay());
  luobozhouSunsetBar.setClayMode(engine.materials.mode === 'clay');
  earlyReleaseMobileLayer('luobozhouSunsetBar', luobozhouSunsetBar.group, 'attrsOnly', true);
  player.setPoolSwimSampler?.((wx, wz, refY) => luobozhouSunsetBar?.samplePoolSwimWorld?.(wx, wz, refY) || null);
  player.setPoolSwimRippleHandler?.((pos, waterY, speed, isSprinting, splash, dt) =>
    luobozhouSunsetBar?.updateSwimRippleWorld?.('local', pos, waterY, speed, isSprinting, splash, dt)
  );
  let mpClientRef = null;
  let fireworkShow = null;
  let fireworkShowHud = null;
  let fwWantsNightPrev = false;
  let fwWantsOtherworldPrev = false;
  let fwHudTimer = 0;
  let fwLastHudKey = '';
  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  const streetProps = createStreetPropsSystem({
    scene: engine.scene,
    player,
    collision,
    obstacleGrid,
    npcSystem,
    sound,
    hud: hudProxy,
    onLocalPropFx: (ev) => {
      mpClientRef?.sendPropFx?.(ev);
    },
  });

  // 7h. 全城地名/同频热点轻量本地引擎（前置初始化，供全玩法收益倍率、摆摊与生活指南复用）
  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  cityPulse = createCityPulseEngine({
    progressStore,
    worldClock,
  });
  opsCityPulseRef = cityPulse;

  const missionManager = createMissionManager({
    scene: engine.scene,
    player,
    progressStore,
    worldClock,
    npcSystem,
    roadNav,
    collision,
    mapCtx,
    sound,
    hud: hudProxy,
    streetProps,
    cityPulse,
    leaderboardClient,
  });
  const shouldAutoShowTutorial = () =>
    !urlUnlockAll && !directorStudio?.isCreatorMode && !progressStore.isUnlockAll?.();

  const loadFirstPlayTutorialModule = createSingleFlightLoader(() => import('./ui/FirstPlayTutorialModal.js'));
  let realFirstPlayTutorial = null;
  let tutorialCancelled = false;
  function ensureFirstPlayTutorial() {
    if (realFirstPlayTutorial) return Promise.resolve(realFirstPlayTutorial);
    return loadFirstPlayTutorialModule().then(({ createFirstPlayTutorial }) => {
      if (!realFirstPlayTutorial) {
        realFirstPlayTutorial = createFirstPlayTutorial({
          progressStore,
          sound,
          onOpenChange: (open) => {
            if (open) {
              player.setInputLocked(true);
            } else {
              const keepLocked = Boolean(
                hud?.isRushSetupOpen?.() ||
                hud?.isModalOpen?.() ||
                garageMenu?.isOpen ||
                isAnyEconomyModalOpen() ||
                leaderboardModal?.isOpen?.() ||
                friendsModal?.isOpen ||
                characterCreator?.isOpen ||
                authModal?.isOpen ||
                identity.cardOpen
              );
              player.setInputLocked(keepLocked);
            }
          },
        });
      }
      return realFirstPlayTutorial;
    });
  }
  firstPlayTutorial = {
    isOpen: () => Boolean(realFirstPlayTutorial?.isOpen?.()),
    maybeShow: (...args) => {
      if (realFirstPlayTutorial) return realFirstPlayTutorial.maybeShow?.(...args);
      tutorialCancelled = false;
      void ensureFirstPlayTutorial().then((inst) => {
        if (!tutorialCancelled) inst.maybeShow?.(...args);
      }).catch((err) => console.warn('[网上柳州] 加载新手指南失败:', err));
      return false;
    },
    open: (...args) => {
      if (realFirstPlayTutorial) return realFirstPlayTutorial.open?.(...args);
      tutorialCancelled = false;
      void ensureFirstPlayTutorial().then((inst) => {
        if (!tutorialCancelled) inst.open?.(...args);
      }).catch((err) => console.warn('[网上柳州] 加载新手指南失败:', err));
    },
    close: () => {
      tutorialCancelled = true;
      realFirstPlayTutorial?.close?.();
    },
    dispose: () => {
      tutorialCancelled = true;
      realFirstPlayTutorial?.dispose?.();
    },
  };

  function isFirstPlayTutorialBlocking() {
    return Boolean(firstPlayTutorial?.isOpen?.());
  }

  riverRush = createRiverRushCourse({
    engine,
    player,
    collision,
    obstacleGrid,
    mapCtx,
    sound,
    progressStore,
    cityPulse,
    getLuckBuffMult: getGlobalLuckMult,
    hud: hudProxy,
    leaderboardClient,
    onLeaderboardUpdated: (meta, rawRes) => hud?.refreshRushLeaderboard?.(rawRes || meta),
    onShowTutorial: () => firstPlayTutorial?.maybeShow?.('riverrush', { force: true }),
    onGoHome: () => {
      const res = goHome();
      if (res) {
        const homeLabel = res?.def?.shortLabel || res?.def?.name || getPrimaryHomeLabel();
        hud?.toast?.(`已回到 ${homeLabel} 验收冠军大冰箱`, 2600);
      }
      return Boolean(res);
    },
    onDecorUnlocked: () => syncApartmentDecor(),
  });
  riverRush?.setLuckBuffProvider?.(getGlobalLuckMult);
  await yieldIfNeeded(100);
  maanshanScenic = createMaanshanScenicExperience({
    engine,
    player,
    collision,
    mapCtx,
    sound,
    worldClock,
    nightLightsLayer,
    maanshanYufeng,
    hud: hudProxy,
    progressStore,
    onLightingTimeJump: () => {
      localWeatherClockOverride = true;
    },
    onPostcardSaved: () => {
      realEstate?.syncFromStore?.();
    },
  });

  // 7b-2. 全服数据驱动大型柳江烟花大秀导演引擎 + 极简状态胶囊（0 动态光源、0 碰撞修改、无强制特殊视角按键）
  fireworkShow = createFireworkShowDirector({
    scene: engine.scene,
    camera: engine.camera,
    engine,
    sound,
    worldClock,
    otherworldDirector: otherworld,
    maanshanScenic,
    nightLightsLayer,
    player,
  });
  engine.scene.add(fireworkShow.group);
  if (typeof window !== 'undefined') {
    window.__lzFireworkShow = fireworkShow;
  }

  fireworkShowHud = createFireworkShowHUD({
    onClaimGift: () => {
      const res = progressStore.claimMilestone1000Gift?.();
      if (!res || res.alreadyClaimed) {
        hudProxy.toast?.('你已领取过千人庆典纪念礼！', 2200);
        return;
      }
      syncApartmentDecor();
      lifestyleHubModal?.refresh?.();
      sound?.playMissionSuccess?.();
      hudProxy.toast?.('领取成功！获得绝版称号「龙城千人见证官」、烟花水晶球（全房产陈列）、礼花×3、仙女棒×2、孔明灯×2 与 1000 柳币！', 5200);
    },
    isGiftClaimed: () => Boolean(progressStore.isMilestone1000Claimed?.()),
  });

  // 等角色的常驻车灯入场，避免为不同灯光数量重复编译。云轨与校园装配时让 GPU 先处理现有材质。
  // 保留最终全场景预热，确保后加载的动态材质和灯光变体也在交付首帧前可用。
  if (!bootMobileLite && engine.getQualityTier() !== 'mobile') {
    await engine.warmupSceneShaders(engine.scene, { submitOnly: true })
      .catch((err) => console.warn('[网上柳州] 地图预编译跳过:', err));
  }
  // 7c. 「龙城云轨」1号环线（8.5km 跨座式高架单轨 + 8 座观光站 + 5 列 3 编组全景列车 + 无缝乘车状态机）
  await progressStep(93, '装配龙城云轨与校园…');
  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  monorail = createSkyMonorailSystem({
    mapCtx,
    roadShared: roadNetwork.userData.roadShared,
    materials: engine.materials,
    worldCollision: collision,
    meshObstacles: obstacleGrid,
    player,
    hud: hudProxy,
    sound,
    worldClock,
    progressStore,
    isSeatTaken: (seat) => remotePlayers?.isSeatTaken(seat),
  });
  engine.addLayer('SkyMonorailLayer', monorail.group);
  earlyReleaseMobileLayer('monorail', monorail.group, 'attrsOnly', true);
  await yieldIfNeeded(100);

  // 7d-7f. 渐进式外围地标 / 29 所公办学校 / 万象城 / 柳宗元雕像水合器（WorldHydrator）
  // - 桌面正常游玩：利用路网后台计算时间先完成外围地标与校园外景。
  // - 移动轻量档：校园在加载期分批装配，外围地标在靠近或传送时按需加入。
  // - ?unlockall=1 / ?nobake=1：启动时加载全城，供碰撞和地图验收使用。
  let schoolGeoData = null;
  if (shouldDeferOuterWorld && Array.isArray(geometryData?.buildings)) {
    const rawB = geometryData.buildings;
    const boxes = [];
    const anchorIdxSet = new Set();
    for (const d of schoolUrbanData.districts) {
      if (!Array.isArray(d?.ring) || d.ring.length < 3) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const pt of d.ring) {
        if (!pt) continue;
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minZ) minZ = pt[1];
        if (pt[1] > maxZ) maxZ = pt[1];
      }
      if (Number.isFinite(minX)) {
        boxes.push([minX - 150, maxX + 150, minZ - 150, maxZ + 150]);
      }
    }
    for (const s of LIUZHOU_PUBLIC_SCHOOLS) {
      if (Number.isInteger(s?.teachingBuildingAnchor?.buildingIdx)) {
        anchorIdxSet.add(s.teachingBuildingAnchor.buildingIdx);
      }
      for (const pt of [s.mainGate, s.center, s.southGate, s.westGate]) {
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.z)) {
          boxes.push([pt.x - 260, pt.x + 260, pt.z - 260, pt.z + 260]);
        }
      }
    }
    const kept = new Array(rawB.length).fill(null);
    for (let i = 0; i < rawB.length; i++) {
      const b = rawB[i];
      if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
      if (anchorIdxSet.has(i)) {
        kept[i] = b;
        continue;
      }
      const p0 = b.ring[0];
      if (!p0) continue;
      const bx = p0[0];
      const bz = p0[1];
      for (let j = 0; j < boxes.length; j++) {
        const box = boxes[j];
        if (bx >= box[0] && bx <= box[1] && bz >= box[2] && bz <= box[3]) {
          kept[i] = b;
          break;
        }
      }
    }
    schoolGeoData = { buildings: kept };
  }
  if (shouldDeferOuterWorld) {
    // 校园共用同一个系统。传送或进入任一校区时才同步创建整层，会卡住第一段路。
    const { preparePublicSchoolsExterior } = await import('./map/schools/SchoolGateAndExteriorBuilder.js');
    preparedExterior = await preparePublicSchoolsExterior(
      { mapCtx, geometryData: schoolGeoData || geometryData, urbanData: schoolUrbanData },
      () => yieldIfNeeded(64)
    );
  }

  const LATE_DYNAMIC_RE = /Train|PSDDoor|ElevatorCab|PlayableInterior|Flag|Fan|Clock|PulseRing|Broadcast/i;
  const registerLateStaticShadows = (root, freezeMatrices = true) => {
    if (!root) return;
    root.updateMatrixWorld(true);
    const walk = (node) => {
      const name = typeof node.name === 'string' ? node.name : '';
      if (LATE_DYNAMIC_RE.test(name)) return;
      if (node.isMesh) {
        if (node.castShadow) {
          detailCuller.add(node, Infinity, 0, { shadowMaxDist: 220 });
        }
        if (freezeMatrices && node.matrixAutoUpdate) {
          node.updateMatrix();
          node.matrixAutoUpdate = false;
        }
      }
      const children = node.children;
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
      }
    };
    walk(root);
  };
  registerLateStaticShadows(monorail.group, true);

  // 7c-2. 飞艇 A 线「城中·柳江画廊环线」：观景飞艇 + 4 座系留塔环形浮台（窑埠·工博 / 文庙·马鞍山 / 青云·西来 / 东堤·壶东），按时刻表环线运行
  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  airship = createAirshipSystem({ mapCtx, materials: engine.materials, player, hud: hudProxy, sound });
  engine.addLayer('AirshipLayer', airship.group);
  registerLateStaticShadows(airship.group, true);
  obstacleGrid.addStaticLayer?.(airship.stations);

  const schoolsGroup = new THREE.Group();
  schoolsGroup.name = 'PublicSchoolsLayer';
  engine.addLayer('PublicSchoolsLayer', schoolsGroup);

  const mixcGroup = new THREE.Group();
  mixcGroup.name = 'LiuzhouMixCLayer';
  engine.addLayer('LiuzhouMixCLayer', mixcGroup);

  const statueGroup = new THREE.Group();
  statueGroup.name = 'LiuZongyuanStatueLayer';
  engine.addLayer('LiuZongyuanStatueLayer', statueGroup);

  const pearlGroup = new THREE.Group();
  pearlGroup.name = 'OrientalPearlTowerLayer';
  engine.addLayer('OrientalPearlTowerLayer', pearlGroup);

  let realSchools = null;
  let realMixc = null;
  let realStatue = null;
  let realPearl = null;

  // 移动端校园按需加载，先缓存不依赖三维模型的入口。打卡状态随账号实时读取。
  let schoolPreview = null;
  const buildStaticSchoolRecords = () => {
    schoolPreview ??= buildSchoolPreview(mapCtx, schoolGeoData || geometryData, schoolUrbanData);
    const visitedSet = new Set(progressStore?.getVisitedSchools?.() || []);
    return schoolPreview.map((s) => ({ ...s, visited: visitedSet.has(s.id) }));
  };

  const schools = {
    get group() {
      return realSchools?.group || schoolsGroup;
    },
    update(dt, nightGlow, camPos) {
      realSchools?.update?.(dt, nightGlow, camPos);
    },
    getInteractPrompt(pos) {
      return realSchools?.getInteractPrompt?.(pos) || null;
    },
    triggerInteract(pos) {
      return Boolean(realSchools?.triggerInteract?.(pos));
    },
    getSchools() {
      return realSchools ? realSchools.getSchools() : buildStaticSchoolRecords();
    },
    getCraftedSchools() {
      return realSchools
        ? realSchools.getCraftedSchools()
        : buildStaticSchoolRecords().filter((s) => s.crafted);
    },
    getState() {
      return realSchools?.getState?.() || null;
    },
    getStats() {
      return realSchools?.getStats?.() || { schoolCount: LIUZHOU_PUBLIC_SCHOOLS.length, hydrated: false };
    },
  };

  const mixc = {
    get group() {
      return realMixc?.group || mixcGroup;
    },
    get adCanvasApi() {
      return realMixc?.adCanvasApi || realMixc?.group?.userData?.adCanvasApi || null;
    },
    get meta() {
      return realMixc?.meta || { teleportPos: { x: 3370.0, z: -1124.0 }, teleportYaw: 0.23 };
    },
    get stats() {
      return realMixc?.stats || null;
    },
    update(dt, glow) {
      realMixc?.update?.(dt, glow);
    },
  };

  const liuZongyuanStatue = {
    get group() {
      return realStatue?.group || statueGroup;
    },
    get meta() {
      return realStatue?.meta || { teleportPos: { x: 3892.0, z: 108.0 }, teleportYaw: Math.PI * 0.5 };
    },
    get stats() {
      return realStatue?.stats || null;
    },
    update(dt, glow) {
      realStatue?.update?.(dt, glow);
    },
  };

  const orientalPearlTower = {
    get group() {
      return realPearl?.group || pearlGroup;
    },
    get meta() {
      return realPearl?.meta || { teleportPos: { x: 1960.0, z: 0.0 }, teleportYaw: Math.PI * 0.5 };
    },
    get stats() {
      return realPearl?.stats || null;
    },
    update(dt, glow) {
      realPearl?.update?.(dt, glow);
    },
  };

  const schoolAnchors = LIUZHOU_PUBLIC_SCHOOLS.map((s) => ({
    x: s.mainGate?.x ?? s.center?.x ?? 0,
    z: s.mainGate?.z ?? s.center?.z ?? 0,
    cx: s.center?.x ?? s.mainGate?.x ?? 0,
    cz: s.center?.z ?? s.mainGate?.z ?? 0,
  }));

  const hydrationTasks = [];
  if (shouldDeferOuterWorld) {
    for (const spec of outerLandmarkSpecs) {
      hydrationTasks.push({
        key: spec.key,
        kind: 'landmark',
        layerKind: 'landmark',
        cx: spec.cx,
        cz: spec.cz,
        radius: spec.radius || 1650,
        build: spec.build,
        done: false,
      });
    }
  }
  hydrationTasks.push(
    {
      key: 'LiuzhouMixCLayer',
      kind: 'mixc',
      layerKind: 'mixc',
      cx: 3456,
      cz: -1067,
      radius: 1650,
      done: false,
    },
    {
      key: 'LiuZongyuanStatueLayer',
      kind: 'statue',
      layerKind: 'statue',
      cx: 3892,
      cz: 108,
      radius: 1650,
      done: false,
    },
    {
      key: 'OrientalPearlTowerLayer',
      kind: 'pearl',
      layerKind: 'pearl',
      cx: 2000,
      cz: 0,
      radius: 3600,
      done: false,
    },
    {
      key: 'PublicSchoolsLayer',
      kind: 'schools',
      layerKind: 'school',
      cx: 0,
      cz: 0,
      radius: 520,
      done: false,
    }
  );

  let hydratedCount = 0;
  let hydrationCheckAcc = 0;
  let idleHydrationStarted = false;

  function isTaskNearPoint(task, x, z, radiusOverride = null) {
    const r = Number.isFinite(radiusOverride) ? radiusOverride : task.radius;
    if (task.kind === 'schools') {
      for (let i = 0; i < schoolAnchors.length; i++) {
        const a = schoolAnchors[i];
        if (Math.hypot(a.x - x, a.z - z) <= r || Math.hypot(a.cx - x, a.cz - z) <= r) {
          return true;
        }
      }
      return false;
    }
    return Math.hypot(task.cx - x, task.cz - z) <= r;
  }

  function runHydrationTask(task, { postBoot = true } = {}) {
    if (!task || task.done) return false;
    task.done = true;
    hydratedCount += 1;
    let targetGroup = null;
    if (task.kind === 'landmark') {
      const lm = task.build();
      if (!lm) return false;
      preTagCollisionGroup(lm);
      mergeLandmarkGroupSync(task.key, lm);
      landmarksLayer.add(lm);
      landmarksLayer.userData.landmarks[task.key] = lm;
      landmarksLayer.userData.stats[task.key] = lm.userData?.stats || null;
      landmarksLayer.userData.stats.count = Object.keys(landmarksLayer.userData.landmarks).length;
      registerLandmarkDetailCuller(lm);
      collision.registerWalkableLayer?.(lm, 'landmark');
      livingDistricts.mountForLandmark(task.key,lm);
      groveDetail.add(lm);
      obstacleGrid.addStaticLayer?.(lm);
      lm.userData?.setTimeOfDay?.(engine.getTimeOfDay());
      lm.userData?.update?.(0, 0, engine.getTimeOfDay());
      targetGroup = lm;
    } else if (task.kind === 'schools') {
      realSchools = createPublicSchoolsSystem({
        preparedExterior,
        mapCtx,
        geometryData: schoolGeoData || geometryData,
        urbanData: schoolUrbanData,
        materials: engine.materials,
        worldCollision: collision,
        meshObstacles: obstacleGrid,
        indoorManager,
        player,
        hud: hudProxy,
        sound,
        progressStore,
      });
      preparedExterior = null;
      schoolPreview = null;
      schoolGeoData = null;
      schoolUrbanData.districts = [];
      schoolsGroup.add(realSchools.group);
      registerLateStaticShadows(realSchools.group, true);
      realSchools.update?.(0, engine.getTimeOfDay() === 'night' ? 1 : 0, engine.camera.position);
      targetGroup = realSchools.group;
    } else if (task.kind === 'mixc') {
      realMixc = createLiuzhouMixCLayer({ mapCtx });
      mixcGroup.add(realMixc.group);
      mixcGroup.userData.adCanvasApi = realMixc.adCanvasApi || realMixc.group?.userData?.adCanvasApi || null;
      collision.registerWalkableLayer?.(realMixc.group, 'landmark');
      obstacleGrid.addStaticLayer?.(realMixc.group);
      registerLateStaticShadows(realMixc.group, true);
      realMixc.update?.(0, engine.getTimeOfDay() === 'night' ? 1 : 0);
      targetGroup = realMixc.group;
    } else if (task.kind === 'statue') {
      realStatue = createLiuZongyuanStatueLayer({ mapCtx });
      statueGroup.add(realStatue.group);
      collision.registerWalkableLayer?.(realStatue.group, 'landmark');
      obstacleGrid.addStaticLayer?.(realStatue.group);
      registerLateStaticShadows(realStatue.group, true);
      realStatue.update?.(0, engine.getTimeOfDay() === 'night' ? 1 : 0);
      targetGroup = realStatue.group;
    } else if (task.kind === 'pearl') {
      realPearl = createOrientalPearlTowerLayer({ mapCtx });
      pearlGroup.add(realPearl.group);
      collision.registerWalkableLayer?.(realPearl.group, 'landmark');
      obstacleGrid.addStaticLayer?.(realPearl.group);
      registerLateStaticShadows(realPearl.group, true);
      realPearl.update?.(0, engine.getTimeOfDay() === 'night' ? 1 : 0);
      targetGroup = realPearl.group;
    }

    if (targetGroup && postBoot) {
      engine.quantizeStaticNormalsToInt8?.(targetGroup);
      engine.armStaticCpuBufferRelease?.(targetGroup, { mode: 'attrsOnly' });
      perfManager?.registerHydratedGroup?.(targetGroup, task.layerKind);
      snowSystem?.register(targetGroup);
      detailCuller.update(0, engine.camera, true);
      perfManager?.forceCull?.(player?.enabled ? player.position : engine.controls.target, engine.camera);
      engine.invalidateShadows?.();
    }
    return true;
  }

  function hydrateAroundSync(x, z, radius = 1800) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    let count = 0;
    for (let i = 0; i < hydrationTasks.length; i++) {
      const task = hydrationTasks[i];
      if (!task.done && isTaskNearPoint(task, x, z, radius)) {
        if (runHydrationTask(task, { postBoot: bootReady })) count += 1;
      }
    }
    return count;
  }

  function hydrateAllSync({ postBoot = bootReady } = {}) {
    let count = 0;
    for (let i = 0; i < hydrationTasks.length; i++) {
      const task = hydrationTasks[i];
      if (!task.done) {
        if (runHydrationTask(task, { postBoot })) count += 1;
      }
    }
    return count;
  }

  function startBackgroundIdleHydration() {
    if (idleHydrationStarted) return;
    idleHydrationStarted = true;
    const scheduleNext = () => {
      const next = hydrationTasks.find((t) => !t.done);
      if (!next) return;
      const step = () => {
        if (!next.done) runHydrationTask(next, { postBoot: true });
        if (hydrationTasks.some((t) => !t.done)) scheduleNext();
      };
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(step, { timeout: 220 });
      } else {
        setTimeout(step, 32);
      }
    };
    scheduleNext();
  }

  worldHydrator = {
    hydrateAroundSync,
    hydrateAllSync,
    startBackgroundIdle: startBackgroundIdleHydration,
    update(focusPos, dt = 0.016) {
      if (!bootMobileLite || !focusPos) return;
      if (hydratedCount >= hydrationTasks.length) return;
      hydrationCheckAcc += Number.isFinite(dt) ? dt : 0.016;
      if (hydrationCheckAcc < 0.5) return;
      hydrationCheckAcc = 0;
      const fx = focusPos.x;
      const fz = focusPos.z;
      if (!Number.isFinite(fx) || !Number.isFinite(fz)) return;
      for (let i = 0; i < hydrationTasks.length; i++) {
        const task = hydrationTasks[i];
        if (!task.done && isTaskNearPoint(task, fx, fz)) {
          runHydrationTask(task, { postBoot: true });
          break;
        }
      }
    },
    getStats() {
      return {
        deferred: shouldDeferOuterWorld,
        total: hydrationTasks.length,
        hydrated: hydratedCount,
        pending: Math.max(0, hydrationTasks.length - hydratedCount),
        pendingKeys: hydrationTasks.filter((t) => !t.done).map((t) => t.key),
      };
    },
  };

  async function ensureWorldHydrated({ all = false, x = null, z = null, radius = 1800 } = {}) {
    if (all) {
      hydrateAllSync({ postBoot: bootReady });
      const fx = Number.isFinite(x) ? x : player?.position?.x ?? -470;
      const fz = Number.isFinite(z) ? z : player?.position?.z ?? 452;
      await Promise.all([
        typeof buildingStreamer?.ensureRegionLoaded === 'function'
          ? buildingStreamer.ensureRegionLoaded(fx, fz, Math.max(radius, 2200))
          : null,
        typeof roadStreamer?.ensureAllLoaded === 'function' ? roadStreamer.ensureAllLoaded() : null,
      ]);
    } else if (Number.isFinite(x) && Number.isFinite(z)) {
      hydrateAroundSync(x, z, radius);
      await Promise.all([
        typeof buildingStreamer?.ensureRegionLoaded === 'function'
          ? buildingStreamer.ensureRegionLoaded(x, z, Math.min(radius, 1800))
          : null,
        typeof roadStreamer?.ensureRegionLoaded === 'function'
          ? roadStreamer.ensureRegionLoaded(x, z, Math.min(radius, 1800))
          : null,
      ]);
    } else {
      const fx = player?.position?.x ?? -470;
      const fz = player?.position?.z ?? 452;
      hydrateAroundSync(fx, fz, radius);
      await Promise.all([
        typeof buildingStreamer?.ensureRegionLoaded === 'function'
          ? buildingStreamer.ensureRegionLoaded(fx, fz, Math.min(radius, 1800))
          : null,
        typeof roadStreamer?.ensureRegionLoaded === 'function'
          ? roadStreamer.ensureRegionLoaded(fx, fz, Math.min(radius, 1800))
          : null,
      ]);
    }
    return {
      hydrator: worldHydrator.getStats(),
      buildings: buildingStreamer?.getStats?.() || null,
      roads: roadStreamer?.getStats?.() || null,
    };
  }

  // 拦截全部传送入口（地图 M 快传 / 好友串门 / 弹窗传送 / 自动化验收 teleport），落地前同步完成周边地标/校园水合
  if (player && typeof player.teleport === 'function') {
    const rawPlayerTeleport = player.teleport.bind(player);
    player.teleport = (x, z, y = null, opts = null) => {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        livingDistricts.mountExcursion(x,z,obstacleGrid);
        hydrateAroundSync(x, z, 1800);
        buildingStreamer?.ensureRegionLoaded?.(x, z, 1350)?.catch?.(() => {});
        roadStreamer?.ensureRegionLoaded?.(x, z, 1350)?.catch?.(() => {});
      }
      const before=inLiudong(player.position.x,player.position.z);
      const result=rawPlayerTeleport(x,z,y,opts);
      hud?.onMapTransfer?.(before,inLiudong(player.position.x,player.position.z));
      return result;
    };
  }

  // 学校和出生点附近的地标在预热碰撞、静态矩阵和着色器之前接入。轻量档继续延后远处地标。
  if (shouldDeferOuterWorld) {
    for (const task of hydrationTasks) {
      if (task.kind !== 'schools' && !isTaskNearPoint(task, spawnPt.x, spawnPt.z)) continue;
      runHydrationTask(task, { postBoot: false });
      await yieldIfNeeded(64);
    }
  } else {
    hydrateAllSync({ postBoot: false });
  }
  await yieldIfNeeded(100);

  // 所有静态障碍层均已注册完成后再预热出生点周边障碍块，避免预热块被后注册图层驱逐
  obstacleGrid.warmAround?.(spawnPt.x, spawnPt.z, 150);
  fengqingPort.userData.attachVendors({ camera: engine.camera, collision, obstacleGrid });

  // 审慎释放确认零运行期读取的原始大数组（mobile 与非本机/非 autostart 一律不向 window 挂载全量原始 JSON，大幅削减 iOS 堆峰值）
  const exposeFullDebugData = Boolean((isLocalHost || autoStart) && bootQualityTier !== 'mobile');
  if (geometryData && typeof geometryData === 'object') {
    delete geometryData.horizonTerrain;
    delete geometryData.buildingExteriors;
  }
  if (urbanData && typeof urbanData === 'object') {
    delete urbanData.standalonePitches;
    if (!exposeFullDebugData) {
      delete urbanData.districts;
    }
  }

  // 7g. Phase 2-4 柳州本地游乐循环：百里柳江钓鱼、九桥测速门、电玩城套圈与第一天引流导演
  function syncApartmentAquarium() {
    if (realEstate?.getVisitingSession?.()) return;
    const fishList = progressStore.getAquariumFish?.() || [];
    apt?.setAquariumTier?.(progressStore.getPropertiesState?.()?.aquariumTier);
    apt?.syncAquariumFish?.(fishList);
    realEstate?.syncFromStore?.();
    if (aquariumViewActive) {
      aquariumViewerUI?.update?.(aquariumContents());
    }
  }
  syncApartmentAquarium();

  fishing = createLiujiangFishingSystem({
    onActivityChange:syncMinigameMovement,
    authClient,
    engine,
    scene: engine.scene,
    player,
    collision,
    obstacleGrid,
    mapCtx,
    worldClock,
    progressStore,
    cityPulse,
    getLuckBuffMult: getGlobalLuckMult,
    sound,
    hud: hudProxy,
    leaderboardClient,
    onShowTutorial: () => firstPlayTutorial?.maybeShow?.('fishing', { force: true }),
    onStartFishing: () => {
      if (!shouldAutoShowTutorial()) return;
      residentSession.schedule('fishingTutorial', 240, () => {
        if (shouldAutoShowTutorial() && fishing?.isActive?.() && !firstPlayTutorial?.isOpen?.()) {
          firstPlayTutorial?.maybeShow?.('fishing');
        }
      });
    },
  });
  fishing?.setLuckBuffProvider?.(getGlobalLuckMult);
  speedTraps = createStreetSpeedTraps({
    engine,
    scene: engine.scene,
    player,
    collision,
    obstacleGrid,
    mapCtx,
    progressStore,
    cityPulse,
    sound,
    hud: hudProxy,
    leaderboardClient,
  });
  ringToss = createNightMarketRingToss({
    onActivityChange:syncMinigameMovement,
    engine,
    player,
    progressStore,
    cityPulse,
    getLuckBuffMult: getGlobalLuckMult,
    sound,
    hud: hudProxy,
  });
  player.setVenueProtectionRegistry?.(venueProtection);
  ringToss?.setLuckBuffGetter?.(getGlobalLuckMult);
  stallBusiness = createStreetStallBusiness({
    player,
    progressStore,
    cityPulse,
    npcSystem,
    hud: hudProxy,
    sound,
    streetProps,
    getLuckBuffMult: getGlobalLuckMult,
    canShowOrderCard: () => Boolean(resolveStallServePrompt() && !hud?.isHidden?.()),
    onUpgrade: ({ vehicleId, stallLevel } = {}) => {
      if (vehicleId) {
        player.applyVehicleMods?.(vehicleId, progressStore?.getVehicleMods?.(vehicleId), stallLevel);
        syncLocalVehicleModsToNet(vehicleId);
      }
    },
    onModalOpenChange: (open) => {
      if (open) {
        try {
          if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
        } catch {
          /* ignore */
        }
        player.setInputLocked?.(true);
      } else {
        player.setInputLocked?.(isAnyBlockingModalOpen());
      }
    },
  });
  stallBusiness?.setNpcSystem?.(npcSystem);
  stallBusiness?.setLuckBuffProvider?.(getGlobalLuckMult);
  const mpClientProxy = {
    getSelf: () => multiplayer?.getSelf?.() || null,
    getSelfId: () => multiplayer?.getSelfId?.() || null,
    isConnected: () => Boolean(multiplayer?.isConnected?.()),
    sendStreetGame: (payload) => multiplayer?.sendStreetGame?.(payload) ?? false,
    onStreetGame: (cb) => multiplayer?.onStreetGame?.(cb) || (() => {}),
  };
  streetGames = createStreetGamesSystem({
    scene: engine.scene,
    materials: engine.materials,
    collision,
    obstacleGrid,
    progressStore,
    getLuckBuffMult: getGlobalLuckMult,
    sound,
    hud: hudProxy,
    player,
    mpClient: mpClientProxy,
    npcSystem,
    leaderboardClient,
    onOpenLeaderboard: (opts) => openLeaderboardModal(opts),
    onGameComplete: () => day1Director?.notifyMinigamePlayed?.(),
  });
  streetGames?.setLuckBuffGetter?.(getGlobalLuckMult);
  if (fishing?.clubInfo?.entrancePos) {
    const ent = fishing.clubInfo.entrancePos;
    const anc = fishing.clubInfo.anchor || ent;
    venueProtection.upsertZone({
      id: 'fishing-club-fq',
      kind: 'fishing',
      label: '龙城大钓场',
      cx: ent.x,
      cz: ent.z,
      y: ent.y,
      halfW: 6.4,
      halfL: 4.5,
      yaw: anc.yaw || 0.2413,
      visualMarking: true,
      markingLabel: '钓场入口 · 禁止停车',
    });
  }
  day1Director = createDay1Director({
    engine,
    scene: engine.scene,
    apt,
    indoorManager,
    collision,
    mapCtx,
    progressStore,
    player,
    roadNav,
    hud: hudProxy,
    sound,
    speedTraps,
    opsManager,
    monorail,
    riverRush,
    fishing,
    ringToss,
    streetGames,
    cityPulse,
    stallBusiness,
    onNinebotModsChange: (mods) => player.applyNinebotMods?.(mods),
    onOpenGarage: (vehId) => {
      closeAllEconomyModals();
      garageMenu?.open?.(vehId);
    },
  });
  day1Director?.setVisible?.(false);
  speedTraps?.onTrigger?.((ev) => day1Director?.notifySpeedTrapPassed?.(ev));
  fishing?.onCatch?.((ev) => {
    day1Director?.notifyFishingCatch?.(ev);
    syncApartmentAquarium();
  });
  ringToss?.onPlayComplete?.((res) => day1Director?.notifyRingTossPlayed?.(res));

  // 8b. 手机轻量档二次收割：角色/校园/云轨/云轨飞艇等全部装配完之后，再把这些层later加入的
  // 静态几何立刻上传 GPU 并释放 CPU 视觉属性，压低 96–99% 阶段的启动峰值（WebView 堆上限约 1GB）。
  if (bootMobileLite) {
    await yieldIfNeeded();
    earlyReleaseMobileLayer('landmarks2', landmarksLayer, 'attrsOnly', false);
    earlyReleaseMobileLayer('urban2', urbanDistricts, 'attrsOnly', false);
    earlyReleaseMobileLayer('road2', roadNetwork, 'attrsOnly', false);
    earlyReleaseMobileLayer('viaduct2', viaductAndCreekBridges, 'attrsOnly', false);
    earlyReleaseMobileLayer('bridges2', crossRiverBridges, 'attrsOnly', false);
    earlyReleaseMobileLayer('schools', schools?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('monorail2', monorail?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('airship', airship?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('goldenAxis', goldenAxis?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('mixc', mixc?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('statue', liuZongyuanStatue?.group, 'attrsOnly', false);
    earlyReleaseMobileLayer('pearl', orientalPearlTower?.group, 'attrsOnly', false);
  }


  await progressStep(96, '初始化界面与联机系统…');

  function syncApartmentDecor() {
    if (realEstate?.getVisitingSession?.()) return;
    const inv = progressStore.getProfile()?.inventory || {};
    const owned = Object.entries(inv)
      .filter(([id, cnt]) => (id.startsWith('decor_') || id.startsWith('trophy_')) && Number(cnt) > 0)
      .map(([id]) => id);
    playerApartment.userData?.setOwnedDecor?.(owned);
    realEstate?.syncFromStore?.();
  }
  syncApartmentDecor();
  progressStore.onChange(() => syncApartmentDecor());

  function toVec3Safe(src, target) {
    if (!src) return null;
    if (Array.isArray(src) && src.length >= 3) {
      const x = Number(src[0]);
      const y = Number(src[1]);
      const z = Number(src[2]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        return target.set(x, y, z);
      }
      return null;
    }
    const x = Number(src.x);
    const y = Number(src.y);
    const z = Number(src.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return target.set(x, y, z);
    }
    return null;
  }

  const _aquaInteractPos = new THREE.Vector3();
  const _aquaFocus = new THREE.Vector3();
  const _aquaCamTarget = new THREE.Vector3();
  const _aquaLookTarget = new THREE.Vector3();
  const _aquaCamCur = new THREE.Vector3();
  const _aquaLookCur = new THREE.Vector3();
  let aquariumCamInited = false;
  let aquariumCamFov = 46;

  function getActiveAquariumHandle() {
    return realEstate?.getActiveAquariumHandle?.() || null;
  }

  function getAquariumInteractPos() {
    const handle = getActiveAquariumHandle();
    const raw = handle
      ? handle.aquariumInteractPos || handle.aquariumPos || null
      : apt?.aquariumInteractPos ||
        playerApartment.userData?.aquariumInteractPos ||
        apt?.aquariumPos ||
        playerApartment.userData?.aquariumPos ||
        null;
    return toVec3Safe(raw, _aquaInteractPos);
  }
  const getAquariumInteractPoint = getAquariumInteractPos;

  function isNearAquarium() {
    if (!indoorManager?.isIndoors?.() || aquariumViewActive) return false;
    const ap = getAquariumInteractPos();
    if (!ap) return false;
    const dx = player.position.x - ap.x;
    const dy = player.position.y - ap.y;
    const dz = player.position.z - ap.z;
    return Math.hypot(dx, dz) < 2.4 && Math.abs(dy) < 2.2;
  }

  function getAquariumLightPresetNow() {
    const handle = getActiveAquariumHandle();
    if (handle?.getAquariumLightPreset) {
      const preset = handle.getAquariumLightPreset();
      if (preset) return preset;
    }
    return (
      apt?.getAquariumLightPreset?.() ||
      playerApartment.userData?.getAquariumLightPreset?.() || {
        id: 'daylight',
        label: '清澈水草光',
      }
    );
  }

  function aquariumContents() {
    const tank = getActiveAquariumHandle() || apt || playerApartment.userData;
    const visiting = Boolean(realEstate?.getVisitingSession?.());
    return {
      visiting,
      fish: tank?.getAquariumFish?.() ?? (visiting ? [] : progressStore.getAquariumFish()),
      capacity: tank?.getAquariumCapacity?.() ?? (visiting ? 8 : progressStore.getAquariumCapacity()),
    };
  }

  function getAquariumViewCameraNow() {
    const handle = getActiveAquariumHandle();
    const raw = handle
      ? handle.getAquariumViewCamera?.() || null
      : apt?.getAquariumViewCamera?.() ||
        playerApartment.userData?.getAquariumViewCamera?.() ||
        null;
    if (raw && toVec3Safe(raw.pos, _aquaCamTarget) && toVec3Safe(raw.lookAt, _aquaLookTarget)) {
      return {
        pos: _aquaCamTarget,
        lookAt: _aquaLookTarget,
        // 用玻璃的实际宽度适配横竖屏。镜头留在过道内，避免退入沙发或墙体。
        fov: Math.max(Number(raw.fov) || 46, 2 * THREE.MathUtils.RAD2DEG *
          Math.atan((raw.halfWidth || .85) / (Math.max(.3, engine.camera.aspect) * 1.21))),
      };
    }
    const base = toVec3Safe(
      handle
        ? handle.aquariumPos || handle.aquariumInteractPos
        : apt?.aquariumPos || playerApartment.userData?.aquariumPos,
      _aquaLookTarget
    );
    if (!base) return null;
    _aquaLookTarget.set(base.x, base.y + 1.18, base.z);
    _aquaCamTarget.set(base.x, base.y + 1.24, base.z + 1.95);
    return { pos: _aquaCamTarget, lookAt: _aquaLookTarget, fov: 46 };
  }
  const resolveAquariumViewCamera = getAquariumViewCameraNow;

  function feedAquariumNow() {
    if (!aquariumViewActive) return false;
    const handle = getActiveAquariumHandle();
    const fn = handle?.feedAquariumFish || apt?.feedAquariumFish || playerApartment.userData?.feedAquariumFish;
    if (typeof fn !== 'function' || !fn()?.fishCount) return false;
    if (typeof sound.playWaterPlop === 'function') sound.playWaterPlop();
    else sound.playUiClick?.();
    aquariumViewerUI?.pulseFeed?.();
    hud?.toast?.('已投喂浮水鱼食 · 鱼群欢快游来！', 1800);
    return true;
  }

  function cycleAquariumLightNow() {
    if (!aquariumViewActive) return null;
    const handle = getActiveAquariumHandle();
    const fn = handle?.cycleAquariumLight || apt?.cycleAquariumLight || playerApartment.userData?.cycleAquariumLight;
    const next = typeof fn === 'function' ? fn() : getAquariumLightPresetNow();
    sound.playUiClick?.();
    if (next) {
      aquariumViewerUI?.setLightPreset?.(next);
      hud?.toast?.(`水族箱灯光：${next.label || next.id}`, 1600);
    }
    return next;
  }

  const aquariumRideCtrl = {
    id: 'aquarium-1802-viewer',
    keepIndoorZone: true,
    update(dt, api) {
      if (!aquariumViewActive) return;
      const camDef = resolveAquariumViewCamera();
      if (!camDef) return;
      if (!aquariumCamInited) {
        _aquaCamCur.copy(engine.camera.position);
        _aquaLookCur.copy(engine.controls.target);
        aquariumCamInited = true;
      }
      const alpha = 1 - Math.exp(-Math.min(0.1, Math.max(0, dt)) * 14.0);
      _aquaCamCur.lerp(camDef.pos, alpha);
      _aquaLookCur.lerp(camDef.lookAt, alpha);
      aquariumCamFov = camDef.fov;
      if (api?.avatar) api.avatar.visible = false;
      api.applyChaseCamera(dt, _aquaCamCur, _aquaLookCur, aquariumCamFov);
      realAquariumViewerUI?.track(getActiveAquariumHandle() || apt, _aquaFocus, engine.camera);
    },
    onKeyDown(e) {
      if (!aquariumViewActive) return false;
      if (
        e.code === 'Space' ||
        e.code === 'KeyL' ||
        e.code === 'KeyV' ||
        e.code === 'KeyC' ||
        e.code === 'KeyE' ||
        e.code === 'KeyR' ||
        e.code === 'KeyW' ||
        e.code === 'KeyA' ||
        e.code === 'KeyS' ||
        e.code === 'KeyD'
      ) {
        return true;
      }
      return false;
    },
    onTeleport() {
      exitAquariumView({ silent: true, fromTeleport: true });
    },
  };

  const loadAquariumUIModule = createSingleFlightLoader(() => import('./ui/FishingUI.js'));
  let realAquariumViewerUI = null;
  let aquariumPendingOpenOpts = null;
  function ensureAquariumViewerUI() {
    if (realAquariumViewerUI) return Promise.resolve(realAquariumViewerUI);
    return loadAquariumUIModule().then(({ createAquariumViewerUI }) => {
      if (!realAquariumViewerUI) {
        realAquariumViewerUI = createAquariumViewerUI({
          sound,
          onManage: () => {
            if (realEstate?.getVisitingSession?.()) return;
            exitAquariumView({ silent: true });
            fishing?.openCodex?.('tank');
          },
          onFeed: () => feedAquariumNow(),
          onCycleLight: () => cycleAquariumLightNow(),
          onClose: () => exitAquariumView(),
        });
      }
      return realAquariumViewerUI;
    });
  }
  aquariumViewerUI = {
    open(opts) {
      if (realAquariumViewerUI) return realAquariumViewerUI.open?.(opts);
      aquariumPendingOpenOpts = opts || {};
      void ensureAquariumViewerUI().then((ui) => {
        const pending = aquariumPendingOpenOpts;
        aquariumPendingOpenOpts = null;
        if (pending && aquariumViewActive) ui.open?.(pending);
      }).catch((err) => {
        aquariumPendingOpenOpts = null;
        console.warn('[网上柳州] 加载水族箱界面失败:', err);
      });
    },
    close() {
      aquariumPendingOpenOpts = null;
      realAquariumViewerUI?.close?.();
    },
    update(opts) {
      if (realAquariumViewerUI) realAquariumViewerUI.update?.(opts);
      else if (aquariumPendingOpenOpts) aquariumPendingOpenOpts = { ...aquariumPendingOpenOpts, ...opts };
    },
    pulseFeed() {
      realAquariumViewerUI?.pulseFeed?.();
    },
    setLightPreset(p) {
      realAquariumViewerUI?.setLightPreset?.(p);
    },
    dispose() {
      aquariumPendingOpenOpts = null;
      realAquariumViewerUI?.dispose?.();
    },
  };

  function enterAquariumView() {
    if (!indoorManager?.isIndoors?.() || aquariumViewActive) return false;
    const camDef = getAquariumViewCameraNow();
    if (!camDef) return false;
    if (emoteWheel?.isOpen) emoteWheel.close();
    if (garageMenu?.isOpen) garageMenu.close();
    closeAllEconomyModals();
    if (leaderboardModal?.isOpen?.()) leaderboardModal.close();
    if (friendsModal?.isOpen) friendsModal.close();
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      /* ignore */
    }
    aquariumViewActive = true;
    aquariumCamInited = false;
    syncApartmentAquarium();
    player.setExternalRide?.(aquariumRideCtrl);
    aquariumViewerUI?.open?.({
      ...aquariumContents(),
      lightPreset: getAquariumLightPresetNow(),
    });
    sound.playUiClick?.();
    return true;
  }

  exitAquariumView = function exitAquariumViewImpl({ silent = false, fromTeleport = false } = {}) {
    if (!aquariumViewActive) return false;
    aquariumViewActive = false;
    aquariumCamInited = false;
    aquariumViewerUI?.close?.();
    if (!fromTeleport) {
      player.setExternalRide?.(null);
    }
    if (!silent) {
      sound.playUiClick?.();
    }
    return true;
  };

  function isNearVinylPlayer() {
    if (!indoorManager?.isIndoors?.()) return false;
    if ((progressStore.getInventoryCount?.('decor_vinyl_player') || 0) <= 0) return false;
    const vp = playerApartment.userData?.getVinylWorldPos?.();
    if (!vp) return false;
    const dx = player.position.x - vp.x;
    const dy = player.position.y + 0.9 - vp.y;
    const dz = player.position.z - vp.z;
    return Math.hypot(dx, dz) < 2.2 && Math.abs(dy) < 2.2;
  }

  function toggleApartmentVinyl() {
    const playing = Boolean(sound.toggleVinylLounge?.());
    hud?.toast?.(playing ? '正在播放：柳江夜色黑胶轻音乐' : '已暂停黑胶唱机', 2200);
    return true;
  }

  function isNearChampionFridge() {
    if (!indoorManager?.isIndoors?.()) return false;
    if ((progressStore.getInventoryCount?.('decor_champion_fridge') || 0) <= 0) return false;
    const fp =
      playerApartment.userData?.getFridgeWorldPos?.() ||
      playerApartment.userData?.apartment?.getFridgeWorldPos?.();
    if (!fp) return false;
    const dx = player.position.x - fp.x;
    const dy = player.position.y - fp.y;
    const dz = player.position.z - fp.z;
    return Math.hypot(dx, dz) < 1.95 && Math.abs(dy) < 2.2;
  }

  let fridgeInteractCount = 0;
  function interactChampionFridge() {
    const activePropId = realEstate?.getActivePropertyId?.() || '';
    if ((!activePropId || activePropId === 'apt_1802') && typeof apt?.claimFridgeSnack === 'function') {
      const res = apt.claimFridgeSnack();
      if (res && res.ok === false) {
        const rem = Math.max(1, Math.ceil(Number(res.remainSec) || 0));
        hud?.toast?.(res.message || `冰箱补给冷却中，还需等待 ${rem} 秒`, 2200);
        return true;
      }
    }
    const now = Date.now();
    if (now < fridgeCooldownUntilMs) {
      const rem = Math.max(1, Math.ceil((fridgeCooldownUntilMs - now) / 1000));
      hud?.toast?.(`大冰箱正在制冷补货，请 ${rem} 秒后再来领取`, 2200);
      return true;
    }
    fridgeCooldownUntilMs = now + 120000;
    fridgeInteractCount++;
    sound.playCheckpointChime?.() || sound.playUiClick?.() || sound.playCoin?.() || sound.playTeleport?.();
    if (fridgeInteractCount % 2 === 1) {
      fridgeBuffSec = 45;
      progressStore.buyItem?.('cassava_boost', 0, 1);
      hud?.toast?.('拉开冠军双门大冰箱！喝下冰镇柳州豆奶（45秒清爽加速 + 背包+1 冰饮，冷却 2 分钟）', 3200);
    } else {
      fridgeBuffSec = 45;
      progressStore.buyItem?.('luosifen_gift', 0, 1);
      hud?.toast?.('拉开冠军双门大冰箱！取出风情港秘制螺蛳粉礼盒（45秒元气加速 + 螺蛳粉入包，冷却 2 分钟）', 3200);
    }
    return true;
  }

  function openRiverRushEntry() {
    if (!opsManager.isFeatureEnabled('river_rush')) {
      hud?.toast?.('柳江冲冲冲玩法临时维护中', 2600);
      return false;
    }
    if (typeof hud?.openRushSetupModal === 'function') {
      hud.openRushSetupModal();
      if (shouldAutoShowTutorial()) {
        firstPlayTutorial?.maybeShow?.('riverrush');
      }
    } else {
      riverRush.startRun();
    }
    return true;
  }

  function isLeaderboardOpen() {
    return Boolean(leaderboardModal?.isOpen?.());
  }

  function closeLeaderboardIfOpen() {
    if (isLeaderboardOpen()) leaderboardModal.close();
  }

  function isFriendsOpen() {
    return Boolean(friendsModal?.isOpen);
  }

  function closeFriendsIfOpen() {
    if (isFriendsOpen()) friendsModal.close();
  }

  function isAnyEconomyModalOpen() {
    return Boolean(
      trades?.isOpen() || lifestyleHubModal?.isOpen ||
        fashionStoreModal?.isOpen ||
        realEstateModal?.isOpen ||
        boatDockModal?.isOpen?.() ||
        aerialDrone?.isShopOpen?.() ||
        barSystem?.isAnyModalOpen?.()
    );
  }

  function closeAllEconomyModals(except = '') {
    if (except !== 'trades') trades?.close();
    if (except !== 'lifestyleHub' && lifestyleHubModal?.isOpen) lifestyleHubModal.close();
    if (except !== 'fashion' && fashionStoreModal?.isOpen) fashionStoreModal.close();
    if (except !== 'realEstate' && realEstateModal?.isOpen) realEstateModal.close();
    if (except !== 'boatDock' && boatDockModal?.isOpen?.()) boatDockModal.close();
    if (except !== 'droneShop' && aerialDrone?.isShopOpen?.()) aerialDrone.closeDroneShopModal?.();
    if (except !== 'barMenu' && except !== 'barDice' && barSystem?.isAnyModalOpen?.()) barSystem.closeAllModals();
  }

  function isAnyBlockingModalOpen() {
    return Boolean(
      firstPlayTutorial?.isOpen?.() ||
        hud?.isModalOpen?.() ||
        garageMenu?.isOpen ||
        o2oModal?.isOpen ||
        isLeaderboardOpen() ||
        isFriendsOpen() ||
        isAnyEconomyModalOpen() ||
        opsManager.isAnyModalOpen() ||
        characterCreator?.isOpen ||
        authModal?.isOpen ||
        renameModal?.isOpen ||
        identity.cardOpen ||
        aerialDrone?.isActive?.() ||
        realEstate?.isTelescopeActive?.() ||
        arcadeHall?.inMenu ||
        ringToss?.isActive?.() ||
        basketball3D?.isActive?.()
    );
  }

  function syncLocalCosmeticsToNet() {
    if (!multiplayer?.isConnected?.()) return;
    const payload = progressStore?.getRemoteCosmeticsPayload?.();
    if (payload && typeof payload === 'object') {
      multiplayer.sendCosmeticsSync?.(payload);
    }
  }

  function syncLocalVehicleModsToNet(vehicleId = '') {
    if (!multiplayer?.isConnected?.()) return;
    const vid = String(vehicleId || player?.activeVehicle || '').trim();
    if (!vid) return;
    const payload = progressStore?.getRemoteVehicleModsPayload?.(vid);
    if (payload && typeof payload === 'object') {
      multiplayer.sendVehicleModsSync?.(vid, payload);
    }
  }

  function closeOtherModalsBeforeEconomy(except = '') {
    if (emoteWheel?.isOpen) emoteWheel.close();
    if (garageMenu?.isOpen) garageMenu.close();
    if (o2oModal?.isOpen) o2oModal.close();
    if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
    if (opsManager.isMailModalOpen?.()) opsManager.closeMailModal();
    closeLeaderboardIfOpen();
    closeFriendsIfOpen();
    closeAllEconomyModals(except);
    if (hud?.isMenuOpen?.()) hud.closeMenu();
    if (hud?.isMapOpen?.()) hud.closeMap();
    if (streetGames?.isActive?.()) streetGames.closeActive();
    if (basketball3D?.isActive?.()) basketball3D.cancel?.();
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      /* ignore */
    }
  }

  function openLifestyleHubModal(tabId = null, subOpts = null) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (!lifestyleHubModal) return false;
    closeOtherModalsBeforeEconomy('lifestyleHub');
    lifestyleHubModal.open(tabId || 'notes', subOpts);
    return true;
  }

  function toggleLifestyleHubModal(tabId = null, subOpts = null) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (!lifestyleHubModal) return false;
    if (lifestyleHubModal.isOpen && (!tabId || lifestyleHubModal.activeTab === tabId)) {
      lifestyleHubModal.close();
      return false;
    }
    return openLifestyleHubModal(tabId, subOpts);
  }

  function openFashionStoreModal(tabId = null) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (lifestyleHubModal) {
      return openLifestyleHubModal('fashion', tabId ? { tab: tabId } : null);
    }
    if (!fashionStoreModal) {
      hud?.toast?.('柳州潮牌衣橱正在加载中…', 1800);
      return false;
    }
    closeOtherModalsBeforeEconomy('fashion');
    fashionStoreModal.open(tabId);
    return true;
  }

  function openRealEstateModal(opts = {}) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (lifestyleHubModal) {
      const targetTab = opts?.tab === 'pets' ? 'pets' : 'estate';
      return openLifestyleHubModal(targetTab, opts);
    }
    if (!realEstateModal) return false;
    closeOtherModalsBeforeEconomy('realEstate');
    realEstateModal.open(opts);
    return true;
  }

  function openBoatDockModal(dockOrId = null) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (lifestyleHubModal) {
      return openLifestyleHubModal('boats', dockOrId ? { dock: dockOrId } : null);
    }
    if (!boatDockModal) return false;
    closeOtherModalsBeforeEconomy('boatDock');
    boatDockModal.open(dockOrId);
    return true;
  }

  function handleDronePhotoAction() {
    if (!aerialDrone) return false;
    if (aerialDrone.isActive?.()) {
      return aerialDrone.exitAerialMode?.();
    }
    if (aerialDrone.isShopOpen?.()) {
      aerialDrone.closeDroneShopModal?.();
      return false;
    }
    if (isFirstPlayTutorialBlocking()) return false;
    if (
      riverRush?.isActive?.() ||
      maanshanScenic?.isActive?.() ||
      fishing?.isActive?.() ||
      ringToss?.isActive?.() ||
      streetGames?.isActive?.() ||
      basketball3D?.isActive?.() ||
      realEstate?.isTelescopeActive?.() ||
      watercraft?.isRiding?.() ||
      luobozhouSunsetBar?.isRidingShuttle?.()
    ) {
      hud?.toast?.('请先结束当前活动再启动航拍无人机', 2400);
      return false;
    }
    closeOtherModalsBeforeEconomy('droneShop');
    if (typeof aerialDrone.handlePhotoButton === 'function') {
      return Boolean(aerialDrone.handlePhotoButton());
    }
    return Boolean(aerialDrone.toggleAerialMode?.());
  }

  function syncFriendsUnreadUi() {
    const total = (friendsClient?.getUnread?.()?.total || 0) + (walkInvites?.incoming() ? 1 : 0);
    hud?.setFriendsUnreadCount?.(total);
    multiplayerHud?.setFriendsUnreadCount?.(total);
  }

  function openFriendsModal(opts = {}) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (!friendsModal) return;
    if (emoteWheel.isOpen) emoteWheel.close();
    if (garageMenu?.isOpen) garageMenu.close();
    if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
    if (o2oModal?.isOpen) o2oModal.close();
    if (opsManager.isMailModalOpen?.()) opsManager.closeMailModal();
    closeLeaderboardIfOpen();
    closeAllEconomyModals();
    if (hud?.isMenuOpen?.()) hud.closeMenu();
    if (hud?.isMapOpen?.()) hud.closeMap();
    if (streetGames?.isActive?.()) streetGames.closeActive();
    if (basketball3D?.isActive?.()) basketball3D.cancel?.();
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    friendsModal.open(opts);
  }

  function toggleFriendsModal(opts = {}) {
    if (!friendsModal) return;
    if (isFriendsOpen()) friendsModal.close();
    else openFriendsModal(opts);
  }

  const FRIEND_TELEPORT_COOLDOWN_MS = 20_000;
  let lastFriendTeleportAt = 0;

  function navigateToFriend(friend) {
    if (!outdoorFriend(friend)) {
      hud?.toast?.('该好友暂不在线或位置暂不可用', 2200);
      return false;
    }
    const fx = Number(friend.x);
    const fz = Number(friend.z);
    const fy = Number.isFinite(Number(friend.y)) ? Number(friend.y) : -2.2;
    const nick = String(friend.nick || '柳州市民').trim() || '柳州市民';
    const label = `好友 · ${nick}`;
    if (typeof hud?.setWaypoint === 'function') {
      hud.setWaypoint({ x: fx, y: fy, z: fz, name: label, visit:true });
    } else {
      roadNav?.setDestination?.({ x: fx, y: fy, z: fz, name: label, mode: 'waypoint' });
    }
    hud?.toast?.(`已开启导航：前往好友「${nick}」所在位置`, 2800);
    return true;
  }

  function teleportToFriend(friend) {
    if (!outdoorFriend(friend)) {
      hud?.toast?.('该好友暂不在线或位置暂不可用', 2200);
      return { ok: false };
    }
    if (riverRush?.getState?.()?.phase !== 'idle') {
      hud?.toast?.('水上大冲关比赛期间暂不可传送找好友', 2400);
      return { ok: false };
    }
    if (maanshanScenic?.isActive?.()) {
      hud?.toast?.('马鞍山观景体验期间暂不可传送', 2400);
      return { ok: false };
    }
    if (
      aquariumViewActive ||
      fishing?.isActive?.() ||
      ringToss?.isActive?.() ||
      streetGames?.isActive?.() ||
      basketball3D?.isActive?.() ||
      realEstate?.isTelescopeActive?.()
    ) {
      hud?.toast?.('请先结束当前活动后再传送找好友', 2400);
      return { ok: false };
    }
    const mrState = monorail?.getState?.();
    if (player.isExternalRiding || (typeof mrState?.state === 'string' && mrState.state.startsWith('riding'))) {
      hud?.toast?.('乘车观光期间暂不可传送找好友', 2400);
      return { ok: false };
    }
    const now = Date.now();
    const remMs = lastFriendTeleportAt + FRIEND_TELEPORT_COOLDOWN_MS - now;
    if (remMs > 0) {
      const remSec = Math.ceil(remMs / 1000);
      hud?.toast?.(`好友传送冷却中，请 ${remSec} 秒后再试`, 2200);
      return { ok: false, cooldownRemainSec: remSec };
    }
    const fx = Number(friend.x);
    const fz = Number(friend.z);
    livingDistricts.mountExcursion(fx,fz,obstacleGrid);
    hydrateAroundSync(fx,fz,1800);
    const safePos = findFriendLanding(friend,collision,obstacleGrid);
    if (!safePos) {
      hud?.toast?.('附近没有合适的落脚点，请让好友先到开阔地再试',3000);
      return {ok:false};
    }
    remoteRide?.leavePassengerRide?.({ notifyServer: true, teleporting: true, silent: true });
    sound.playTeleport?.();
    teleportOutdoorSafeFromModal(safePos.x, safePos.z, safePos.y, { yaw: safePos.yaw });
    lastFriendTeleportAt = now;
    const nick = String(friend.nick || '柳州市民').trim() || '柳州市民';
    hud?.toast?.(`已传送至好友「${nick}」身边`, 2600);
    return { ok: true, cooldownMs: FRIEND_TELEPORT_COOLDOWN_MS };
  }

  function openLeaderboardModal(opts = {}) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (!leaderboardModal) return;
    if (!opsManager.isFeatureEnabled('leaderboard')) {
      hud?.toast?.('全城排行榜临时维护中', 2600);
      return;
    }
    if (emoteWheel.isOpen) emoteWheel.close();
    if (garageMenu?.isOpen) garageMenu.close();
    if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
    if (o2oModal?.isOpen) o2oModal.close();
    if (opsManager.isMailModalOpen?.()) opsManager.closeMailModal();
    closeFriendsIfOpen();
    closeAllEconomyModals();
    if (hud?.isMenuOpen?.()) hud.closeMenu();
    if (hud?.isMapOpen?.()) hud.closeMap();
    if (streetGames?.isActive?.()) streetGames.closeActive();
    if (basketball3D?.isActive?.()) basketball3D.cancel?.();
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    leaderboardModal.open(opts);
  }

  function toggleLeaderboardModal(opts = {}) {
    if (!leaderboardModal) return;
    if (isLeaderboardOpen()) leaderboardModal.close();
    else openLeaderboardModal(opts);
  }

  function teleportOutdoorSafeFromModal(x, z, y = null, opts = null) {
    if (indoorManager?.isIndoors?.()) {
      indoorManager.exitZone({ skipTeleport: true });
    }
    player.teleport(x, z, Number.isFinite(y) ? y : null, { ...(opts || {}), exitIndoor: true });
  }

  function closeOtherModalsForOps() {
    if (emoteWheel?.isOpen) emoteWheel.close();
    if (garageMenu?.isOpen) garageMenu.close();
    if (o2oModal?.isOpen) o2oModal.close();
    if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
    if (hud?.isMenuOpen?.()) hud.closeMenu();
    if (hud?.isMapOpen?.()) hud.closeMap();
    if (basketball3D?.isActive?.()) basketball3D.cancel?.();
    if (realEstate?.isTelescopeActive?.()) realEstate.exitTelescopeMode?.({ silent: true });
    closeLeaderboardIfOpen();
    closeFriendsIfOpen();
    closeAllEconomyModals();
  }

  function openO2OMerchantModal(merchant) {
    if (isFirstPlayTutorialBlocking()) return false;
    if (!o2oModal || !merchant) return false;
    if (!opsManager.isFeatureEnabled('o2o_coupons')) return false;
    closeOtherModalsForOps();
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      /* ignore */
    }
    player.setInputLocked?.(true);
    o2oModal.open(merchant);
    return true;
  }

  // 单一真源交互上下文守卫：保证界面提示、点击交互条与 KeyF/KeyQ/KeyJ 按键执行 100% 一致
  function isWorldInteractContextClear({ ignoreHudOverlay = false } = {}) {
    return Boolean(
      player.enabled &&
      !player.isInputLocked &&
      !aquariumViewActive &&
      !aerialDrone?.isActive?.() &&
      !watercraft?.isRiding?.() &&
      !watercraft?.isGuestBoarded?.() &&
      !luobozhouSunsetBar?.isRidingShuttle?.() &&
      !firstPlayTutorial?.isOpen?.() &&
      !isAnyEconomyModalOpen() &&
      !fishing?.isActive?.() &&
      !fishing?.isTicketModalOpen?.() &&
      !fishing?.isCodexOpen?.() &&
      !ringToss?.isActive?.() &&
      !streetGames?.isActive?.() &&
      !basketball3D?.isActive?.() &&
      !realEstate?.isTelescopeActive?.() &&
      !hud?.isO2OCouponsOpen?.() &&
      !o2oModal?.isOpen &&
      !opsManager.isAnyModalOpen() &&
      !garageMenu?.isOpen &&
      !isLeaderboardOpen() &&
      !isFriendsOpen() &&
      !emoteWheel?.isOpen &&
      !characterCreator?.isOpen &&
      !idCardCutscene?.isPlaying &&
      !authModal?.isOpen &&
      !identity.cardOpen &&
      (ignoreHudOverlay || !hud?.isModalOpen?.())
    );
  }

  // 单一有序 [F] 键优先级解析器：HUD 提示显示与 KeyF 实际执行严格共用同一优先级队列（彻底移除伴行萌宠抢占！）
  function resolvePrimaryFAction() {
    if (!isWorldInteractContextClear()) return null;
    if (resting.isResting()) return resting.prompt();
    const work = trades?.prompt();
    if (work && canRunTrades() && !indoorManager?.isIndoors?.()) return work;

    const cabinet = arcadeHall?.prompt?.();
    if (cabinet) return cabinet;
    const indoorPrompt = indoorManager?.getNearbyPrompt?.(player.position) || null;
    if (indoorManager?.isIndoors?.()) {
      const pool = poolClubs?.prompt();
      if (pool) return pool;
      const seat = resting.prompt(indoorPrompt);
      if (seat) return seat;
    }
    if (indoorPrompt) {
      return {
        id: indoorPrompt.id || 'indoor',
        key: indoorPrompt.key || 'F',
        label: indoorPrompt.label || '互动',
        ready: indoorPrompt.ready !== false,
        handledByIndoor: true,
        execute: () => Boolean(indoorManager?.triggerNearby?.(player.position)),
      };
    }

    if (isNearAquarium()) {
      return {
        id: 'aquarium',
        key: 'F',
        label: '沉浸赏鱼 · 柳江生态水族箱',
        execute: () => Boolean(enterAquariumView()),
      };
    }
    if (isNearChampionFridge()) {
      return {
        id: 'champion-fridge',
        key: 'F',
        label: '打开冠军大冰箱（领冰镇豆奶 / 螺蛳粉增益）',
        execute: () => Boolean(interactChampionFridge()),
      };
    }
    if (isNearVinylPlayer()) {
      return {
        id: 'vinyl-player',
        key: 'F',
        label: sound.isVinylPlaying?.() ? '暂停柳江黑胶轻音乐' : '播放柳江黑胶轻音乐',
        execute: () => Boolean(toggleApartmentVinyl()),
      };
    }

    const idleOutdoor =
      !indoorManager?.isIndoors?.() &&
      !maanshanScenic?.isActive?.() &&
      riverRush?.getState?.().phase === 'idle';

    if (idleOutdoor) {
      const airPrompt = airship?.getInteractPrompt?.(player.position);
      if (airPrompt) {
        return {
          id: 'airship',
          ...airPrompt,
          key: airPrompt.key || 'F',
          execute: () => Boolean(airship?.triggerInteract?.(player.position)),
        };
      }
      if (opsManager.isFeatureEnabled('monorail')) {
        const mrPrompt = monorail?.getInteractPrompt?.(player.position);
        if (mrPrompt) {
          return {
            id: 'monorail',
            ...mrPrompt,
            key: mrPrompt.key || 'F',
            execute: () => Boolean(monorail?.triggerInteract?.(player.position)),
          };
        }
      }
      if (opsManager.isFeatureEnabled('schools')) {
        const schoolPrompt = schools?.getInteractPrompt?.(player.position);
        if (schoolPrompt) {
          return {
            id: 'schools',
            ...schoolPrompt,
            key: schoolPrompt.key || 'F',
            execute: () => Boolean(schools?.triggerInteract?.(player.position)),
          };
        }
      }
      if (opsManager.isFeatureEnabled('river_rush') && riverRush?.isNearKiosk?.(player.position)) {
        return {
          id: 'river-rush-kiosk',
          key: 'F',
          label: '报名参加《真·柳江冲冲冲》（赢冠军大冰箱摆件）',
          execute: () => {
            const rrSt = riverRush.getState?.();
            if (rrSt?.localInRallyCircle && (rrSt.rallyPlayers?.length || 0) >= 2) {
              riverRush.startFromRally?.();
              return true;
            }
            return Boolean(openRiverRushEntry());
          },
        };
      }
    }

    if (idleOutdoor && player.mode === 'foot') {
      const board=byStop(player.position,PORT_STOP);
      if(board||byStop(player.position,LD_STOP)){
        return {
          id:'liudong-shuttle',key:'F',label:board?'免费去柳东新区 · 会展中心和图书馆':'免费回风情港 · 西天井',
          execute:()=>{
            const dest=board?LD_ARRIVAL:PORT_LANDING;
            teleportOutdoorSafeFromModal(dest.x,dest.z,dest.y,{yaw:dest.yaw});
            sound.playTeleport?.();
            hud?.toast?.(board?'柳东新区 · 沿前方琴键走走，打开地图可返程':'已回到风情港西天井',3610);
            return true;
          },
        };
      }
      const scenicPrompt = maanshanScenic?.getInteractPrompt?.(player.position);
      if (scenicPrompt) {
        return {
          id: 'maanshan-scenic',
          ...scenicPrompt,
          key: scenicPrompt.key || 'F',
          execute: () => Boolean(maanshanScenic?.triggerInteract?.(player.position)),
        };
      }
      const rpPrompt = citySpectacle?.getInteractPrompt?.();
      if (rpPrompt) {
        return {
          id: 'city-spectacle',
          ...rpPrompt,
          key: rpPrompt.key || 'F',
          execute: () => Boolean(citySpectacle?.handleInteract?.()),
        };
      }
      const dockPrompt = watercraft?.getInteractPrompt?.(player.position);
      if (dockPrompt) {
        return {
          id: 'watercraft-dock',
          ...dockPrompt,
          key: dockPrompt.key || 'F',
          execute: () => Boolean(watercraft?.triggerInteract?.(player.position)),
        };
      }
      const luobozhouFerryPrompt = luobozhouSunsetBar?.getInteractPrompt?.(player.position);
      if (luobozhouFerryPrompt) {
        return {
          id: 'luobozhou-ferry',
          ...luobozhouFerryPrompt,
          key: luobozhouFerryPrompt.key || 'F',
          execute: () => Boolean(luobozhouSunsetBar?.handleInteract?.(player.position)),
        };
      }
      const barPrompt = barSystem?.getInteractPrompt?.(player.position);
      const seat = resting.prompt();
      if (seat && (!barPrompt || barPrompt.kind === 'bar_menu' || seat.distance < 1.04)) return seat;
      if (barPrompt) {
        return {
          id: barPrompt.id || 'luobozhou-bar',
          ...barPrompt,
          key: barPrompt.key || 'F',
          execute: () => Boolean(barSystem?.handleInteract?.(player.position)),
        };
      }
      // 登上 Savaya DJ 台打碟或落座吧台高脚椅时，严格屏蔽沿岸野钓/路人等无关 [F] 提示，避免遮挡 DJ 控制台
      if (barSystem?.isDjActive?.() || barSystem?.isSeated?.()) {
        return null;
      }
      if (opsManager.isFeatureEnabled('stall')) {
        const stallPrompt = stallBusiness?.getInteractPrompt?.();
        if (stallPrompt) {
          return {
            id: 'stall',
            ...stallPrompt,
            key: stallPrompt.key || 'F',
            execute: () => Boolean(stallBusiness?.handleInteract?.()),
          };
        }
      }
      const campPrompt = streetProps?.getCampInteractPrompt?.() || streetProps?.getInteractPrompt?.(player.position);
      if (campPrompt) {
        return {
          id: 'street-props',
          ...campPrompt,
          key: campPrompt.key || 'F',
          execute: () => Boolean(streetProps?.handleCampInteract?.() || streetProps?.handleInteract?.()),
        };
      }
      if (opsManager.isFeatureEnabled('o2o_coupons')) {
        const o2oPrompt = o2oMerchants?.getNearestInteractable?.(player.position);
        if (o2oPrompt?.merchant) {
          return {
            id: 'o2o-merchant',
            ...o2oPrompt,
            key: o2oPrompt.key || 'F',
            execute: () => Boolean(openO2OMerchantModal(o2oPrompt.merchant)),
          };
        }
      }
      const fishPrompt = opsManager.isFeatureEnabled('fishing')
        ? fishing?.getInteractPrompt?.(player.position) || null
        : null;
      if (fishPrompt && !fishPrompt.isWild) {
        return {
          id: 'fishing-dock',
          ...fishPrompt,
          key: fishPrompt.key || 'F',
          execute: () => Boolean(fishing?.triggerInteract?.()),
        };
      }
      const letter = notebook.prompt();
      if (letter) return letter;
      const host = trades?.hostPrompt();
      if (host && canRunTrades()) return host;
      const nearNpc = npcSystem?.getNearbyNpc?.(player.position, 4.2, player.lookYaw) || null;
      if (nearNpc) {
        return {
          id: 'npc',
          key: 'F',
          isNpc: true,
          npc: nearNpc,
          label: `${nearNpc.interactHint || '打招呼'} · ${nearNpc.name || '市民'}`,
          execute: () => {
            talkToNpc(nearNpc);
            return true;
          },
        };
      }
      if (fishPrompt && fishPrompt.isWild) {
        return {
          id: 'fishing-wild',
          ...fishPrompt,
          key: fishPrompt.key || 'F',
          execute: () => Boolean(fishing?.triggerInteract?.()),
        };
      }
    }
    return null;
  }

  // 独立 [O] 键打赏街头卖艺艺人解析器与执行器（与 [G] 车外功能、[F] 世界交互 100% 物理隔离）
  function resolveNearbyBuskerTarget() {
    if (
      !isWorldInteractContextClear() ||
      indoorManager?.isIndoors?.() ||
      maanshanScenic?.isActive?.() ||
      riverRush?.getState?.().phase !== 'idle' ||
      player.mode !== 'foot' ||
      !opsManager.isFeatureEnabled('street_games')
    ) {
      return null;
    }
    return remotePlayers?.getNearestBusker?.(player.position.x, player.position.z, 7.0) || null;
  }

  function triggerNearbyBuskerTip() {
    const nearBusker = resolveNearbyBuskerTarget();
    if (!nearBusker) return false;
    const tipAmount = 10;
    const spendRes = progressStore?.spendCoins?.(tipAmount, 'busk_tip');
    if (spendRes && !spendRes.ok) {
      hud?.toast?.(spendRes.error || `柳币不足（打赏需要 ¥${tipAmount}）`, 2200);
      return true;
    }
    const myNick = progressStore?.getProfile?.()?.name || authClient?.getUser?.()?.nickname || '柳州市民';
    multiplayer?.sendStreetGame?.({ op: 'tip', targetId: nearBusker.id, amount: tipAmount });
    remotePlayers?.showPeerTipEffect?.(nearBusker.id, myNick, tipAmount);
    sound.playUiClick?.();
    hud?.toast?.(`已打赏 ${nearBusker.nick || nearBusker.name || '街头艺人'} ¥${tipAmount} 柳币！`, 2400);
    return true;
  }

  // 独立 [Q] 键摆摊手动上餐解析器（与 [F] 钓鱼/申请上车/NPC 对话 100% 隔离，避免人多误上车或江边误钓鱼）
  function resolveStallServePrompt() {
    if (!bootReady) return null;
    if (!opsManager.isFeatureEnabled('stall')) return null;
    if (!isWorldInteractContextClear()) return null;
    if (player.mode !== 'foot') return null;
    if (player.photo || directorStudio?.isDroneActive || renameModal?.isOpen) return null;
    if (indoorManager?.isIndoors?.()) return null;
    if (maanshanScenic?.isActive?.()) return null;
    if (riverRush?.getState?.().phase !== 'idle') return null;
    if (remoteRide?.isRidingAsPassenger?.()) return null;
    return stallBusiness?.getServePrompt?.() || null;
  }

  // 独立 [J] 键伴行萌宠互动解析器（绝不与 [F] 冲突，驾车/小游戏/弹窗/游艇/街头卖艺期间自动隐藏）
  function resolveCompanionPetPrompt() {
    if (!isWorldInteractContextClear()) return null;
    if (player.mode !== 'foot') return null;
    if (maanshanScenic?.isActive?.()) return null;
    if (riverRush?.getState?.().phase !== 'idle') return null;
    return (
      companionPets?.getNearbyPrompt?.(player.position, {
        isDriving: player.mode === 'drive',
        isRiding: player.mode === 'ride',
        inMiniGame: false,
        modalOpen: false,
      }) || null
    );
  }

  hud = createGameHUD({
    engine,
    player,
    collision,
    geometryData,
    setTimeOfDay: (t) => handleSetTimeOfDay(t),
    getTimeOfDay: () => engine.getTimeOfDay(),
    spawn: spawnPt,
    emoteWheel,
    perfManager,
    getShadowsEnabled: () =>
      typeof engine.getShadowsEnabled === 'function'
        ? Boolean(engine.getShadowsEnabled())
        : Boolean(engine.renderer?.shadowMap?.enabled),
    setShadowsEnabled: (on, opts = { source: 'user' }) =>
      typeof engine.setShadowsEnabled === 'function' ? engine.setShadowsEnabled(Boolean(on), opts) : false,
    getPostFxEnabled: () =>
      typeof engine.getPostFxEnabled === 'function' ? Boolean(engine.getPostFxEnabled()) : false,
    setPostFxEnabled: (on, opts = { source: 'user' }) =>
      typeof engine.setPostFxEnabled === 'function' ? engine.setPostFxEnabled(Boolean(on), opts) : false,
    sound,
    progressStore,
    authClient,
    worldClock,
    indoorManager,
    npcSystem,
    onTalkToNpc: (npc) => talkToNpc(npc),
    missionManager,
    roadNav,
    onOpenLifestyleHub: toggleLifestyleHubModal,
    onOpenDronePhoto: handleDronePhotoAction,
    leaderboardClient,
    onOpenLeaderboard: (opts) => openLeaderboardModal(opts),
    onOpenFriends: (opts) => openFriendsModal(opts),
    onHudOverlayOpen: (which) => {
      if (which === 'menu' || which === 'map' || which === 'rush_setup') {
        closeLeaderboardIfOpen();
        closeFriendsIfOpen();
        closeAllEconomyModals();
      }
    },
    streetProps,
    riverRush,
    maanshanScenic,
    fishing,
    streetGames,
    isAquariumViewing: () => aquariumViewActive,
    isBasketballActive: () => Boolean(arcadeHall?.focused),
    isTelescopeActive: () => Boolean(realEstate?.isTelescopeActive?.()),
    speedTraps,
    ringToss,
    day1Director,
    cityPulse,
    stallBusiness,
    firstPlayTutorial,
    monorail,
    airship,
    schools,
    mixc,
    liuZongyuanStatue,
    orientalPearlTower,
    getExtraInteractPrompt: () => {
      const primary = resolvePrimaryFAction();
      if (primary) {
        if (primary.isNpc || primary.handledByMpBar) return null;
        return primary;
      }
      // 无 [F] 交互时，显示独立 [O] 键街头卖艺打赏提示
      const busker = resolveNearbyBuskerTarget();
      if (busker) {
        return {
          id: 'busker-tip',
          key: 'O',
          label: `打赏街头艺人 ${busker.nick || busker.name || '市民'}（¥10 柳币）`,
        };
      }
      return null;
    },
    onExtraInteract: () => {
      const primary = resolvePrimaryFAction();
      if (primary && !primary.handledByMpBar && typeof primary.execute === 'function') {
        return Boolean(primary.execute());
      }
      return triggerNearbyBuskerTip();
    },
    getStallServePrompt: () => resolveStallServePrompt(),
    onStallServeInteract: () => {
      const servePrompt = resolveStallServePrompt();
      if (!servePrompt) return false;
      return Boolean(stallBusiness?.handleServeInteract?.());
    },
    getSecondaryPetPrompt: () => resolveCompanionPetPrompt(),
    onSecondaryPetInteract: () => {
      const petPrompt = resolveCompanionPetPrompt();
      if (!petPrompt) return false;
      return Boolean(companionPets?.interactPet?.());
    },
    onLogout: handleLogout,
    onOpenRename: () => openFreeRenameModal(),
    onViewIdCard: () => openIdCardModal(),
    onGoHome: () => {
      const res = goHome();
      if (res) {
        const targetDef = res?.def || getPrimaryHomeDefSafe();
        hud?.toast?.(`欢迎回到 ${targetDef?.name || '主宅'}`, 2200);
      }
    },
    onCycleWeather: () => handleCycleWeather(),
    onSetWeather: (id) => handleSetWeather(id),
    canControlWorldEnv,
    onOpenGarage: () => {
      if (isFirstPlayTutorialBlocking()) return false;
      if (emoteWheel.isOpen) emoteWheel.close();
      if (o2oModal?.isOpen) o2oModal.close();
      closeLeaderboardIfOpen();
      closeFriendsIfOpen();
      closeAllEconomyModals();
      return garageMenu?.toggle?.();
    },
    onOpenFishingCodex: () => {
      if (isFirstPlayTutorialBlocking()) return false;
      if (!opsManager.isFeatureEnabled('fishing')) {
        hud?.toast?.('柳江钓鱼玩法临时维护中', 2600);
        return;
      }
      if (emoteWheel.isOpen) emoteWheel.close();
      if (garageMenu?.isOpen) garageMenu.close();
      if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
      if (o2oModal?.isOpen) o2oModal.close();
      closeLeaderboardIfOpen();
      closeFriendsIfOpen();
      closeAllEconomyModals();
      fishing?.openCodex?.();
    },
    onToggleLifeGuide: () => {
      if (emoteWheel.isOpen) emoteWheel.close();
      day1Director?.toggleCard?.();
    },
    onDispatch: DRAGON_CITY_TRADES_ENABLED ? (open) => open ? trades?.open() : trades?.close() : null,
    isDispatchOpen: () => trades?.isOpen(),
    onEscape: () => {
      if (arcadeHall?.inMenu) return arcadeHall.escape();
      if (trades?.isOpen()) {
        trades.close();
        return true;
      }
      if (realEstate?.isTelescopeActive?.()) {
        realEstate.exitTelescopeMode?.();
        return true;
      }
      if (basketball3D?.isActive?.()) {
        basketball3D.cancel?.();
        return true;
      }
      if (aerialDrone?.isActive?.()) {
        aerialDrone.exitAerialMode?.();
        return true;
      }
      if (aerialDrone?.isShopOpen?.()) {
        aerialDrone.closeDroneShopModal?.();
        return true;
      }
      if (barSystem?.isAnyModalOpen?.()) {
        barSystem.closeAllModals();
        return true;
      }
      if (barSystem?.isDjActive?.()) {
        void barSystem.exitDjBooth();
        return true;
      }
      if (hud?.isO2OCouponsOpen?.()) {
        hud.closeO2OCouponsModal();
        return true;
      }
      if (opsManager.isAnyModalOpen()) {
        opsManager.closeAllModals();
        return true;
      }
      if (lifestyleHubModal?.isOpen) {
        lifestyleHubModal.close();
        return true;
      }
      if (fashionStoreModal?.isOpen) {
        fashionStoreModal.close();
        return true;
      }
      if (realEstateModal?.isOpen) {
        realEstateModal.close();
        return true;
      }
      if (boatDockModal?.isOpen?.()) {
        boatDockModal.close();
        return true;
      }
      if (o2oModal?.isOpen) {
        o2oModal.close();
        return true;
      }
      if (isLeaderboardOpen()) {
        leaderboardModal.close();
        return true;
      }
      if (isFriendsOpen()) {
        friendsModal.close();
        return true;
      }
      if (renameModal?.isOpen) {
        renameModal.close();
        return true;
      }
      if (firstPlayTutorial?.isOpen?.()) {
        firstPlayTutorial.close?.();
        return true;
      }
      if (aquariumViewActive) {
        exitAquariumView();
        return true;
      }
      const fishSt = fishing?.getState?.();
      if (fishSt?.ticketModalOpen || fishSt?.codexOpen) {
        fishing?.close?.();
        return true;
      }
      if (fishing?.isActive?.()) {
        fishing.cancel?.();
        return true;
      }
      if (ringToss?.isActive?.()) {
        ringToss.cancel?.();
        return true;
      }
      if (streetGames?.isActive?.()) {
        streetGames.closeActive?.();
        return true;
      }
      // 《男生女生向前冲》进行中：不吞死 Esc，确保释放 PointerLock 后交给 GameHUD 打开 #game-menu（顶部醒目红色退出主按钮）
      if (riverRush?.isActive?.()) {
        try {
          if (document.pointerLockElement && document.exitPointerLock) {
            document.exitPointerLock();
          }
        } catch {
          /* ignore */
        }
        return false;
      }
      return false;
    },
    onReturnToTitle: () => returnToTitle(),
    onToggleOtherworld: handleToggleOtherworld,
    getOtherworldState: () => otherworld.getState(),
  });
  // 管理员后台维护的地名标注：随玩家端启动加载，并在每次打开大地图时增量同步最新修订。
  let mapAnnotationsRevision = null;
  let mapAnnotationsLoading = false;
  async function loadMapAnnotations({ force = false } = {}) {
    if (mapAnnotationsLoading) return;
    mapAnnotationsLoading = true;
    try {
      const res = await fetch('/api/map/annotations', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.ok || !Array.isArray(data.items)) return;
      if (!force && mapAnnotationsRevision === data.version) return;
      mapAnnotationsRevision = data.version;
      hud?.setMapAnnotations?.(data.items);
    } catch {
      // 静态/离线试玩时无标注服务，保留既有地图体验。
    } finally {
      mapAnnotationsLoading = false;
    }
  }
  void loadMapAnnotations();
  if (hud && typeof hud.openWorldMap === 'function') {
    const rawOpenWorldMap = hud.openWorldMap.bind(hud);
    hud.openWorldMap = (on = true) => {
      if (on && isFirstPlayTutorialBlocking()) return false;
      if (on) void loadMapAnnotations();
      return rawOpenWorldMap(on);
    };
  }
  otherworld.onChange((st) => hud?.setOtherworldState?.(st));
  hud?.setOtherworldState?.(otherworld.getState());
  opsHudRef = hud;
  hud?.setOpsCallbacks?.({
    onOpenMail: () => {
      if (opsManager.isMailModalOpen?.()) {
        opsManager.closeMailModal();
        return;
      }
      closeOtherModalsForOps();
      opsManager.openMailInbox();
    },
    onOpenReport: (prefill) => {
      closeOtherModalsForOps();
      opsManager.openReportModal(prefill);
    },
    onOpenAnnouncements: () => {
      closeOtherModalsForOps();
      opsManager.openAnnouncements();
    },
  });
  hud?.setEconomyCallbacks?.({
    onOpenLifestyleHub: (tabId) => toggleLifestyleHubModal(tabId || null),
    onOpenDronePhoto: () => handleDronePhotoAction(),
    onEnterOwnedProperty: (pid) => {
      const r = goHome({ wakeUp: false, propertyId: pid });
      if (r?.ok || r === true) {
        hud?.toast?.(`已直达 ${getPropertyDef(pid)?.name || r?.def?.name || '主宅'}`, 2200);
      }
      return Boolean(r?.ok || r === true);
    },
    onStallShout: () => {
      stallBusiness?.triggerShoutBoost?.();
    },
    onStallRestock: () => {
      stallBusiness?.restock?.();
    },
    onOpenStallUpgrade: () => {
      const vid = stallBusiness?.getState?.()?.vehicleId || '';
      if (vid) {
        closeAllEconomyModals();
        garageMenu?.open?.(vid);
      } else {
        hud?.toast?.('请先召唤并展开摆摊车再升级设备', 2200);
      }
    },
    isExtraModalOpen: () =>
      isAnyEconomyModalOpen() || Boolean(aerialDrone?.isActive?.()),
    getExtraBuffs: () => {
      const list = [];
      const tea = maanshanScenic?.getActiveTeaBuff?.();
      if (tea?.active && tea.remainingSec > 0) {
        list.push({ label: tea.drinkName || '云顶茶香', sec: tea.remainingSec, cls: 'shield' });
      }
      if (noodleBuffSec > 0) {
        list.push({ label: '嗦粉好运', sec: Math.ceil(noodleBuffSec), cls: 'boost' });
      }
      const homeBuff = realEstate?.getActiveHomeBuff?.();
      if (homeBuff && homeBuff.remainingSec > 0) {
        list.push({ label: homeBuff.label || '安居咖啡增益', sec: Math.ceil(homeBuff.remainingSec), cls: 'boost' });
      }
      if (fridgeBuffSec > 0) {
        list.push({ label: '冰饮元气', sec: Math.ceil(fridgeBuffSec), cls: 'boost' });
      }
      return list;
    },
  });
  hud?.setSpeedTrapPois?.(SPEED_TRAP_SITES || []);

  // 按需懒加载车库（含 3D 棚拍工作台，单飞锁防竞态；保留 KeyU / lz:open-garage / M.garageMenu.open() 无缝触发）
  const loadGarageMenuModule = createSingleFlightLoader(() => import('./ui/GarageMenu.js'));
  let realGarageMenu = null;
  let garagePendingIntent = null;
  const isGarageBlockedByOverlay = () => {
    if (isFirstPlayTutorialBlocking()) return true;
    const wmap = document.querySelector('.wmap');
    if (wmap && !wmap.hidden) return true;
    const gm = document.getElementById('game-menu');
    if (gm && !gm.hidden) return true;
    return false;
  };
  const onTutorialHotkeyGuard = (e) => {
    if (e.repeat || !isFirstPlayTutorialBlocking()) return;
    const inInput = e.target && /input|textarea|select/i.test(e.target.tagName);
    if (inInput || e.target?.isContentEditable) return;
    // 新手引导弹窗开启期间阻止车库/大地图/生活中心等快捷键在背面叠窗（保留 Space/Enter/Esc 关闭引导）
    if (
      e.code === 'KeyU' ||
      e.code === 'KeyM' ||
      e.code === 'KeyB' ||
      e.code === 'KeyK' ||
      e.code === 'KeyI' ||
      e.code === 'KeyN' ||
      e.code === 'KeyZ' ||
      e.code === 'KeyP' ||
      e.code === 'KeyH'
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  const onGarageTutorialGuard = (e) => {
    if (isFirstPlayTutorialBlocking()) {
      e.stopImmediatePropagation();
    }
  };
  const onLazyGarageCustomOpen = () => garageMenu.toggle();
  const onLazyGarageKeyU = (e) => {
    if (e.code !== 'KeyU' || e.repeat) return;
    const inInput = e.target && /input|textarea|select/i.test(e.target.tagName);
    if (inInput || authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || aerialDrone?.isActive?.()) return;
    if (isFirstPlayTutorialBlocking()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (isLeaderboardOpen()) leaderboardModal.close();
    if (isFriendsOpen()) friendsModal.close();
    closeAllEconomyModals();
    if (realGarageMenu) return;
    if (!player?.enabled || player?.photo || isGarageBlockedByOverlay()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    garageMenu.open();
  };
  window.addEventListener('keydown', onTutorialHotkeyGuard, { capture: true });
  window.addEventListener('lz:open-garage', onGarageTutorialGuard);
  window.addEventListener('lz:open-garage', onLazyGarageCustomOpen);
  window.addEventListener('keydown', onLazyGarageKeyU, { capture: true });

  function ensureGarageMenu() {
    if (realGarageMenu) return Promise.resolve(realGarageMenu);
    return loadGarageMenuModule().then(({ createGarageMenu }) => {
      if (!realGarageMenu) {
        window.removeEventListener('lz:open-garage', onLazyGarageCustomOpen);
        realGarageMenu = createGarageMenu({
          engine,
          player,
          hud,
          emoteWheel,
          sound,
          progressStore,
          authClient,
          onNinebotModsChange: (mods) => {
            player.applyNinebotMods?.(mods);
            day1Director?.notifyNinebotModded?.();
            syncLocalVehicleModsToNet('ninebot');
          },
          onVehicleModsChange: (vid, mods, plateInfo) => {
            player.applyVehicleMods?.(vid, mods, progressStore?.getStallLevel?.(vid), plateInfo);
            syncLocalVehicleModsToNet(vid);
          },
          onPlateChange: (vid, plateText, plateStyle) => {
            player.applyVehicleMods?.(vid, progressStore?.getVehicleMods?.(vid), progressStore?.getStallLevel?.(vid), {
              plateText,
              plateStyle,
            });
            syncLocalVehicleModsToNet(vid);
          },
          onStallUpgrade: (vid, stallLevel, mods) => {
            player.applyVehicleMods?.(vid, mods || progressStore?.getVehicleMods?.(vid), stallLevel);
            syncLocalVehicleModsToNet(vid);
          },
        });
      }
      return realGarageMenu;
    });
  }
  garageMenu = {
    get isOpen() {
      return Boolean(realGarageMenu?.isOpen);
    },
    get selectedId() {
      return realGarageMenu?.selectedId ?? null;
    },
    open(...args) {
      if (isFirstPlayTutorialBlocking()) return false;
      if (realGarageMenu) return realGarageMenu.open(...args);
      garagePendingIntent = { action: 'open', args };
      void ensureGarageMenu().then((g) => {
        const intent = garagePendingIntent;
        garagePendingIntent = null;
        if (intent?.action === 'open' && !isFirstPlayTutorialBlocking()) g.open(...intent.args);
      }).catch((err) => {
        garagePendingIntent = null;
        console.warn('[网上柳州] 加载车库模块失败:', err);
        hud?.toast?.('车库加载失败，请重试', 2400);
      });
      return true;
    },
    toggle(...args) {
      if (isFirstPlayTutorialBlocking()) {
        garagePendingIntent = null;
        return false;
      }
      if (realGarageMenu) return realGarageMenu.toggle(...args);
      if (garagePendingIntent?.action === 'open') {
        garagePendingIntent = null;
        return false;
      }
      return garageMenu.open(...args);
    },
    close() {
      garagePendingIntent = null;
      realGarageMenu?.close?.();
    },
    refreshThumbnails(...args) {
      realGarageMenu?.refreshThumbnails?.(...args);
    },
    dispose() {
      garagePendingIntent = null;
      window.removeEventListener('keydown', onTutorialHotkeyGuard, { capture: true });
      window.removeEventListener('lz:open-garage', onGarageTutorialGuard);
      window.removeEventListener('lz:open-garage', onLazyGarageCustomOpen);
      window.removeEventListener('keydown', onLazyGarageKeyU, { capture: true });
      realGarageMenu?.dispose?.();
    },
  };

  // 7i. O2O 合作商户系统、线下核销券弹窗与 16 处 3D 城市广告屏热更新管理器
  o2oMerchants = createO2OMerchantSystem({
    scene: engine.scene,
    authClient,
    sampleGroundY: (x, z) => {
      const g = mapCtx?.sampleHeight?.(x, z);
      const refY = Number.isFinite(g) ? g : -2.2;
      const s = collision?.sampleWalkableY?.(x, z, refY, { stepUp: 1.8 });
      if (s && Number.isFinite(s.y)) return s.y;
      return refY;
    },
    getDistrictAt: (x, z) => cityPulse?.getDistrictNameAt?.(x, z) || '柳州城中',
    isFeatureEnabled: (flagKey) => opsManager.isFeatureEnabled(flagKey),
    onMerchantsChanged: (pois) => {
      hud?.setO2OMerchantPois?.(pois);
      const o2oZones = [];
      if (Array.isArray(pois)) {
        for (let i = 0; i < pois.length; i++) {
          const p = pois[i];
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
          o2oZones.push({
            id: `o2o-${p.id}`,
            kind: 'o2o-merchant',
            label: p.name || 'O2O 合作商户摊位',
            cx: p.x,
            cz: p.z,
            y: Number.isFinite(p.y) ? p.y : -1.8,
            halfW: 3.4,
            halfL: 3.4,
            yaw: 0,
            visualMarking: false,
          });
        }
      }
      venueProtection.replacePrefixedZones('o2o-', o2oZones);
      const curM = o2oModal?.getCurrentMerchant?.();
      if (curM) {
        const updated = o2oMerchants?.getMerchantById?.(curM.id);
        if (updated) o2oModal?.setMerchantData?.(updated);
      }
    },
  });

  // 按需懒加载 O2O 合作商户领券弹窗（单飞锁）
  const loadO2OModalModule = createSingleFlightLoader(() => import('./ui/O2OMerchantModal.js'));
  let realO2OModal = null;
  let o2oPendingMerchant = null;
  let wasO2OModalOpen = false;
  function ensureO2OModal() {
    if (realO2OModal) return Promise.resolve(realO2OModal);
    return loadO2OModalModule().then(({ createO2OMerchantModal }) => {
      if (!realO2OModal) {
        realO2OModal = createO2OMerchantModal({
          authClient,
          progressStore,
          hud,
          sound,
          isEnabled: () => opsManager.isFeatureEnabled('o2o_coupons'),
          onNavigate: (dest) => {
            if (dest && Number.isFinite(dest.x) && Number.isFinite(dest.z)) {
              hud?.setWaypoint?.({
                isO2OMerchant: true,
                x: dest.x,
                y: Number.isFinite(dest.y) ? dest.y : -2.2,
                z: dest.z,
                name: dest.name || '合作商户',
              });
            }
          },
          onOpenAuth: async () => {
            if (!authModal || authModal.isOpen) return;
            const authRes = await authModal.open({
              tab: 'login',
              reason: '登录网上柳州市民账号后即可一键领取合作商户优惠券',
            });
            if (!authRes) return;
            progressStore.hydrateFromServer(authRes.profile, authRes.user?.residentNo || '', authRes.saveRevision);
            progressStore.setInfiniteCoins?.(Boolean(authRes.user?.infiniteCoins));
            refreshApartmentIdCardFrame();
            startMenu?.sync?.();
            multiplayer?.connect?.();
            await opsManager.fetchBootstrap().catch(() => null);
          },
          onOpenBagCoupons: () => {
            o2oModal?.close?.();
            hud?.openO2OCouponsModal?.();
          },
          onAnalyticsEvent: (ev) => {
            o2oMerchants?.trackEvent?.(ev);
          },
          onCouponClaimed: () => {
            hud?.syncO2OCouponsFromServer?.();
          },
        });
      }
      return realO2OModal;
    });
  }
  o2oModal = {
    get isOpen() {
      return Boolean(o2oPendingMerchant || realO2OModal?.isOpen);
    },
    open(merchant) {
      if (!opsManager.isFeatureEnabled('o2o_coupons')) return false;
      // 网络较慢时即使弹窗模块到达前已关停，也在下一帧按其余弹窗状态归还输入。
      wasO2OModalOpen = true;
      if (realO2OModal) return realO2OModal.open(merchant);
      o2oPendingMerchant = merchant;
      void ensureO2OModal().then((inst) => {
        const pending = o2oPendingMerchant;
        o2oPendingMerchant = null;
        if (pending && opsManager.isFeatureEnabled('o2o_coupons')) inst.open(pending);
      }).catch((err) => {
        o2oPendingMerchant = null;
        if (!opsManager.isFeatureEnabled('o2o_coupons')) return;
        console.warn('[网上柳州] 加载商户领券弹窗失败:', err);
        hud?.toast?.('商户页面加载失败，请重试', 2400);
      });
    },
    close() {
      o2oPendingMerchant = null;
      realO2OModal?.close?.();
    },
    getCurrentMerchant() {
      return realO2OModal?.getCurrentMerchant?.() ?? o2oPendingMerchant;
    },
    setMerchantData(m) {
      if (realO2OModal) realO2OModal.setMerchantData?.(m);
      else if (o2oPendingMerchant && m && o2oPendingMerchant.id === m.id) o2oPendingMerchant = m;
    },
    dispose() {
      o2oPendingMerchant = null;
      realO2OModal?.dispose?.();
    },
  };

  cityAdScreens = createCityAdScreenManager({
    scene: engine.scene,
    isCommercialEnabled: () => opsManager.isFeatureEnabled('o2o_coupons'),
    mixcLayer: mixc,
    monorailSystem: monorail,
    riverRush,
    getCamera: () => engine.camera,
    getDistrictAt: (x, z) => cityPulse?.getDistrictNameAt?.(x, z) || '柳州城中',
    sampleGroundY: (x, z) => mapCtx?.sampleHeight?.(x, z),
    isStartMenuActive: () => Boolean(titleStage.isActive || startMenu?.isVisible),
    onAnalyticsEvent: (ev) => {
      o2oMerchants?.trackEvent?.(ev);
    },
  });

  // 按需懒加载全城排行榜弹窗（单飞锁）
  const loadLeaderboardModalModule = createSingleFlightLoader(() => import('./ui/LeaderboardModal.js'));
  let realLeaderboardModal = null;
  let leaderboardPendingOpts = null;
  function ensureLeaderboardModal() {
    if (realLeaderboardModal) return Promise.resolve(realLeaderboardModal);
    return loadLeaderboardModalModule().then(({ createLeaderboardModal }) => {
      if (!realLeaderboardModal) {
        realLeaderboardModal = createLeaderboardModal({
          leaderboardClient,
          authClient,
          progressStore,
          sound,
          onOpenFriends: (opts) => openFriendsModal(opts),
          onOpenChange: (open) => {
            if (open) {
              if (emoteWheel?.isOpen) emoteWheel.close();
              if (garageMenu?.isOpen) garageMenu.close();
              if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
              closeFriendsIfOpen();
              closeAllEconomyModals();
              if (hud?.isMenuOpen?.()) hud.closeMenu();
              if (hud?.isMapOpen?.()) hud.closeMap();
              if (hud?.isRushResultOpen?.()) hud.closeRushResultModal?.({ unlockInput: false });
              try {
                if (document.pointerLockElement && document.exitPointerLock) {
                  document.exitPointerLock();
                }
              } catch {
                /* ignore */
              }
              player.setInputLocked?.(true);
            } else {
              const keepLocked = Boolean(
                firstPlayTutorial?.isOpen?.() ||
                hud?.isModalOpen?.() ||
                garageMenu?.isOpen ||
                isAnyEconomyModalOpen() ||
                o2oModal?.isOpen ||
                isFriendsOpen() ||
                isAnyEconomyModalOpen() ||
                opsManager.isAnyModalOpen() ||
                characterCreator?.isOpen ||
                authModal?.isOpen ||
                renameModal?.isOpen ||
                identity.cardOpen
              );
              player.setInputLocked?.(keepLocked);
            }
          },
          onOpenAuth: async () => {
            if (!authModal || authModal.isOpen) return;
            const authRes = await authModal.open({
              tab: 'login',
              reason: '登录柳州居民账号后即可记录真实成绩并参与全城排行榜',
            });
            if (!authRes) return;
            progressStore.hydrateFromServer(authRes.profile, authRes.user?.residentNo || '', authRes.saveRevision);
            progressStore.setInfiniteCoins?.(Boolean(authRes.user?.infiniteCoins));
            const hydratedProf = progressStore.getProfile();
            if (hydratedProf?.initialized && hydratedProf.avatarLook) {
              player.setAvatarLook?.(hydratedProf.avatarLook);
            }
            refreshApartmentIdCardFrame();
            startMenu?.sync?.();
            leaderboardClient.clearCache?.();
            multiplayer?.connect?.();
            void opsManager.fetchBootstrap().catch(() => null);
            if (isLeaderboardOpen()) {
              leaderboardModal.refresh?.();
            }
            const nick = hydratedProf?.name || authRes.user?.nickname || authRes.user?.username || '柳州市民';
            hud?.toast?.(`欢迎回来，${nick}！已同步全城排行榜状态`, 2600);
          },
          onNavigateToBoard: (boardId, subKey) => {
            const b = String(boardId || '').trim().toLowerCase();
            if (b === 'river_rush') {
              sound.playTeleport?.();
              teleportOutdoorSafeFromModal(-422.0, 518.0, null, { yaw: 0.24 });
              hud?.toast?.('已抵达风情港 · 水上大冲关报名处', 2400);
              openRiverRushEntry();
            } else if (b === 'speed_trap') {
              const sites = Array.isArray(speedTraps?.sites) ? speedTraps.sites : [];
              const pick =
                sites.find((s) => s && s.id === subKey) ||
                sites.find((s) => s && s.id === 'dongmen-riverside') ||
                sites[0] ||
                null;
              if (pick) {
                sound.playTeleport?.();
                const yaw = Number.isFinite(pick.yaw) ? pick.yaw : 0;
                const runupX = pick.x - Math.sin(yaw) * 22;
                const runupZ = pick.z - Math.cos(yaw) * 22;
                const runupY = Number.isFinite(pick.y) ? pick.y + 0.15 : null;
                teleportOutdoorSafeFromModal(runupX, runupZ, runupY, { yaw });
                hud?.toast?.(`已传送至「${pick.name}」前段，召唤座驾加速冲过测速门吧！`, 3200);
              } else {
                hud?.toast?.('测速门设施尚未就绪', 2200);
              }
            } else if (b === 'fishing' || b === 'fishing_weight' || b === 'fishing_count') {
              sound.playUiClick?.();
              if (typeof fishing?.openCodex === 'function') {
                fishing.openCodex('spots');
              } else {
                teleportOutdoorSafeFromModal(-444.5, 529.12, null, { yaw: 0 });
                hud?.toast?.('已传送至龙城大钓场', 2600);
              }
            } else if (b === 'basketball') {
              sound.playTeleport?.();
              const { x, y, z } = ARCADE.street;
              teleportOutdoorSafeFromModal(x, z, y, { yaw: ARCADE.yaw });
              hud?.toast?.('已到万象城北门 · 进龙城电玩城后左侧投篮，右侧套圈', 3200);
            } else if (b === 'busking') {
              sound.playUiClick?.();
              if (indoorManager?.isIndoors?.()) {
                indoorManager.exitZone();
              }
              if (typeof streetGames?.openBusking === 'function') {
                streetGames.openBusking();
              } else {
                hud?.toast?.('街头卖艺模块尚未就绪', 2200);
              }
            } else if (b === 'net_worth') {
              sound.playUiClick?.();
              if (garageMenu && typeof garageMenu.open === 'function') {
                garageMenu.open();
              }
              hud?.toast?.('在生活中心看今日悬赏。摆摊、钓鱼和测速都能赚柳币。', 3400);
            }
          },
        });
      }
      return realLeaderboardModal;
    });
  }
  leaderboardModal = {
    isOpen: () => Boolean(realLeaderboardModal?.isOpen?.()),
    open(opts) {
      if (realLeaderboardModal) return realLeaderboardModal.open(opts);
      leaderboardPendingOpts = opts || {};
      void ensureLeaderboardModal().then((inst) => {
        const pending = leaderboardPendingOpts;
        leaderboardPendingOpts = null;
        if (pending) inst.open(pending);
      }).catch((err) => {
        leaderboardPendingOpts = null;
        console.warn('[网上柳州] 加载排行榜失败:', err);
        hud?.toast?.('排行榜加载失败，请重试', 2400);
      });
    },
    close() {
      leaderboardPendingOpts = null;
      realLeaderboardModal?.close?.();
    },
    refresh() {
      return realLeaderboardModal?.refresh?.();
    },
    dispose() {
      leaderboardPendingOpts = null;
      realLeaderboardModal?.dispose?.();
    },
  };

  // 按需懒加载好友与 1v1 私聊面板（单飞锁）
  const loadFriendsModalModule = createSingleFlightLoader(() => import('./ui/FriendsModal.js'));
  let realFriendsModal = null;
  let friendsPendingOpts = null;
  let friendsPendingInvites = [];
  function ensureFriendsModal() {
    if (realFriendsModal) return Promise.resolve(realFriendsModal);
    return loadFriendsModalModule().then(({ createFriendsModal }) => {
      if (!realFriendsModal) {
        realFriendsModal = createFriendsModal({
          friendsClient, walkInvites,
          authClient,
          progressStore,
          realEstate,
          cityPulse,
          sound,
          getFriendCosmetics: (uid) => {
            if (!uid) return null;
            const peers = remotePlayers?.getPeers?.() || [];
            const found = peers.find((p) => p && (p.userId === uid || p.id === uid));
            return found?.cosmetics || null;
          },
          getRemoteWatercraftPose: (id) => remotePlayers?.getRemoteWatercraftPose?.(id) || null,
          getSelfPartyInfo: () => {
            const props = progressStore?.getPropertiesState?.();
            const activePid = !realEstate?.getVisitingSession?.() ? realEstate?.getActivePropertyId?.() || '' : '';
            const ownedSet = new Set(Array.isArray(props?.owned) ? props.owned : ['apt_1802']);
            const pid =
              activePid && (ownedSet.has(activePid) || progressStore?.isUnlockAll?.())
                ? activePid
                : props?.primaryId || 'apt_1802';
            const propDef =
              realEstate?.getResidences?.()?.find?.((r) => r.id === pid) ||
              getPropertyDef(pid) ||
              null;
            const wcSync = watercraft?.getRemoteSyncState?.() || null;
            const wcState = watercraft?.getState?.();
            const ownedBoats = Array.isArray(wcState?.owned) ? wcState.owned : [];
            const boatId = wcSync?.id || wcState?.activeCraftId || (ownedBoats.includes('party_yacht') ? 'party_yacht' : ownedBoats[0] || '');
            const boatDef = watercraft?.catalog?.find?.((b) => b.id === boatId) || null;
            return {
              propertyId: pid,
              propertyName: propDef?.name || '柳江湾景公寓 1802 室',
              themeId: props?.themeByProperty?.[pid] || 'native_oak',
              aquariumTier: props?.aquariumTier || 'tank_8',
              boatId: boatId || 'party_yacht',
              boatName: boatDef?.name || '百里柳江双层派对游艇',
              hasYacht: Boolean(ownedBoats.length > 0 || props?.owned?.includes('fengqing_yacht_cabin')),
              isSailingYacht: Boolean(wcSync?.active && (wcSync.id === 'party_yacht' || wcSync.id === 'yaobu_huafang')),
            };
          },
          onInviteFriendToHome: (friend, info) => {
            const targetId = friend?.userId || friend?.id || '';
            return realEstate?.sendPartyInvite?.({
              targetUserId: targetId,
              propertyId: info?.propertyId,
              mode: 'home',
            });
          },
          onInviteFriendToYacht: (friend, info) => {
            const targetId = friend?.userId || friend?.id || '';
            const inv = watercraft?.inviteFriendsToYacht?.(targetId, { openFriendsPanel: false, silent: true });
            if (!inv) {
              hud?.toast?.('请先启航「百里柳江双层派对游艇」或「窑埠复古画舫船」，再邀请好友登船！', 2600);
              return { ok: false, error: '请先启航派对游艇或复古画舫后再邀请好友登船' };
            }
            return inv;
          },
          onVisitFriendHome: (payload) => {
            if (friendsModal?.isOpen) friendsModal.close();
            return realEstate?.visitFriendHome?.(payload) || { ok: false };
          },
          onBoardFriendYacht: (payload) => {
            if (riverRush?.getState?.()?.phase !== 'idle') {
              hud?.toast?.('水上大冲关比赛期间暂不可登船', 2400);
              return { ok: false };
            }
            if (maanshanScenic?.isActive?.()) {
              hud?.toast?.('马鞍山观景体验期间暂不可登船', 2400);
              return { ok: false };
            }
            if (
              aquariumViewActive ||
              fishing?.isActive?.() ||
              ringToss?.isActive?.() ||
              streetGames?.isActive?.() ||
              basketball3D?.isActive?.() ||
              realEstate?.isTelescopeActive?.()
            ) {
              hud?.toast?.('请先结束当前活动后再登船', 2400);
              return { ok: false };
            }
            if (friendsModal?.isOpen) friendsModal.close();
            const hostId = String(payload?.hostId || payload?.fromId || '').trim();
            const hostUserId = String(payload?.hostUserId || payload?.fromUserId || payload?.friend?.userId || '').trim();
            const boatId = String(payload?.boatId || payload?.watercraftId || '').trim();
            if (!hostId && !hostUserId) {
              hud?.toast?.('无法识别好友信息，请刷新好友列表后重试', 2400);
              return { ok: false };
            }
            if (!multiplayer?.isConnected?.()) {
              hud?.toast?.('联机连接尚未就绪，请稍候重连后再登船', 2400);
              return { ok: false };
            }
            return requestBoardFriendYacht({ hostId, hostUserId, watercraftId: boatId });
          },
          onOpenChange: (open) => {
            if (open) {
              if (emoteWheel?.isOpen) emoteWheel.close();
              if (garageMenu?.isOpen) garageMenu.close();
              if (hud?.isO2OCouponsOpen?.()) hud.closeO2OCouponsModal();
              if (o2oModal?.isOpen) o2oModal.close();
              closeLeaderboardIfOpen();
              closeAllEconomyModals();
              if (hud?.isMenuOpen?.()) hud.closeMenu();
              if (hud?.isMapOpen?.()) hud.closeMap();
              if (hud?.isRushResultOpen?.()) hud.closeRushResultModal?.({ unlockInput: false });
              try {
                if (document.pointerLockElement && document.exitPointerLock) {
                  document.exitPointerLock();
                }
              } catch {
                /* ignore */
              }
              player.setInputLocked?.(true);
            } else {
              const keepLocked = Boolean(
                firstPlayTutorial?.isOpen?.() ||
                hud?.isModalOpen?.() ||
                garageMenu?.isOpen ||
                isAnyEconomyModalOpen() ||
                o2oModal?.isOpen ||
                isLeaderboardOpen() ||
                isAnyEconomyModalOpen() ||
                opsManager.isAnyModalOpen() ||
                characterCreator?.isOpen ||
                authModal?.isOpen ||
                renameModal?.isOpen ||
                identity.cardOpen ||
                aerialDrone?.isActive?.()
              );
              player.setInputLocked?.(keepLocked);
            }
          },
          onOpenAuth: async () => {
            if (!authModal || authModal.isOpen) return;
            const authRes = await authModal.open({
              tab: 'login',
              reason: '登录柳州居民账号后即可添加同城好友、1v1 私聊与一键传送找 TA',
            });
            if (!authRes) return;
            progressStore.hydrateFromServer(authRes.profile, authRes.user?.residentNo || '', authRes.saveRevision);
            progressStore.setInfiniteCoins?.(Boolean(authRes.user?.infiniteCoins));
            const hydratedProf = progressStore.getProfile();
            if (hydratedProf?.initialized && hydratedProf.avatarLook) {
              player.setAvatarLook?.(hydratedProf.avatarLook);
            }
            refreshApartmentIdCardFrame();
            startMenu?.sync?.();
            leaderboardClient.clearCache?.();
            multiplayer?.connect?.();
            void opsManager.fetchBootstrap().catch(() => null);
            await friendsClient.refresh();
            if (isFriendsOpen()) {
              void friendsModal.refresh?.();
            }
            const nick = hydratedProf?.name || authRes.user?.nickname || authRes.user?.username || '柳州市民';
            hud?.toast?.(`欢迎回来，${nick}！已同步柳州好友列表`, 2600);
          },
          onNavigateToFriend: (friend) => navigateToFriend(friend),
          onTeleportToFriend: (friend) => teleportToFriend(friend),
          onToast: (msg, ms) => hud?.toast?.(msg, ms),
          onFriendsChanged: () => {
            leaderboardClient.clearCache?.();
            multiplayerHud?.refreshNearbyFriendState?.();
            syncFriendsUnreadUi();
          },
        });
        if (friendsPendingInvites.length > 0) {
          const queued = friendsPendingInvites.splice(0, friendsPendingInvites.length);
          for (const inv of queued) realFriendsModal.receivePartyInvite?.(inv);
        }
      }
      return realFriendsModal;
    });
  }
  friendsModal = {
    get isOpen() {
      return Boolean(realFriendsModal?.isOpen);
    },
    open(opts) {
      if (realFriendsModal) return realFriendsModal.open(opts);
      friendsPendingOpts = opts || {};
      void ensureFriendsModal().then((inst) => {
        const pending = friendsPendingOpts;
        friendsPendingOpts = null;
        if (pending) inst.open(pending);
      }).catch((err) => {
        friendsPendingOpts = null;
        console.warn('[网上柳州] 加载好友面板失败:', err);
        hud?.toast?.('好友面板加载失败，请重试', 2400);
      });
    },
    close() {
      friendsPendingOpts = null;
      realFriendsModal?.close?.();
    },
    refresh() {
      return realFriendsModal?.refresh?.();
    },
    getActivePeerId() {
      return realFriendsModal?.getActivePeerId?.() ?? null;
    },
    receivePartyInvite(payload) {
      if (!payload) return;
      if (realFriendsModal) {
        realFriendsModal.receivePartyInvite?.(payload);
      } else {
        friendsPendingInvites.push(payload);
        if (friendsPendingInvites.length > 20) friendsPendingInvites.shift();
      }
    },
    dispose() {
      friendsPendingOpts = null;
      friendsPendingInvites = [];
      realFriendsModal?.dispose?.();
    },
  };

  authClient.onAuthChange?.((_user, meta) => {
    leaderboardClient.clearCache?.();
    multiplayerHud?.setGuestMode?.(!meta?.loggedIn);
    if (meta?.loggedIn) {
      void friendsClient.refresh();
    } else {
      friendsClient.clear();
      syncFriendsUnreadUi();
      multiplayerHud?.refreshNearbyFriendState?.();
    }
    syncWindowDebugHandles();
    unlockAllSandboxNotified = false;
    if (player?.enabled) notifyUnlockAllSandboxOnce();
    void citySpectacle?.fetchStatus?.({ force: true });
  });

  function deployStarterNinebot(opts = {}) {
    const lobbyPos = Array.isArray(apt?.lobbySpawnPos)
      ? apt.lobbySpawnPos
      : [player.position.x, player.position.y, player.position.z];
    const pad = starterBikePad(lobbyPos, Number(apt?.lobbySpawnYaw) || 0);
    return player.deployStarterNinebotAt?.([pad.x, pad.y, pad.z], pad.yaw, opts) || null;
  }

  function getScatteredLobbySpawnPos() {
    return apartmentExitPose(apt, collision, obstacleGrid).spawnPos;
  }

  if (apt) {
    indoorManager.registerZone({
      id: 'player-apartment',
      name: apt.name || '柳江湾景公寓 1802 室',
      bounds: apt.roomBounds,
      floorY: apt.roomBounds.minY,
      exitSpawnPos: apt.lobbySpawnPos,
      exitSpawnYaw: apt.lobbySpawnYaw,
      onEnter: ({zone}) => {
        const frame = zone.interactions.find(item=>item.id==='apt-resident-card');
        if (frame) frame.label = realEstate?.getVisitingSession?.()?'查看房主名片':'查看居民证';
        apt.setInteriorVisible(true);
        worldClock.setIndoorView(true);
        const hk = realEstate?.getActiveHomeKey?.() || '';
        remotePlayers?.setIndoorsHidden?.(true, hk);
        if (hk) multiplayer?.setHomeKey?.(hk);
        refreshApartmentIdCardFrame();
        syncApartmentAquarium();
      },
      onExit: () => {
        exitAquariumView({ silent: true });
        apt.setLandlordPresent?.(false);
        apt.setInteriorVisible(false);
        worldClock.setIndoorView(false);
        remotePlayers?.setIndoorsHidden?.(false, '');
        multiplayer?.setHomeKey?.(null);
      },
      interactions: [
        {
          id: 'apt-window',
          label: '落地窗俯瞰百里柳江',
          key: 'F',
          pos: apt.windowInteractPos,
          radius: 2.2,
          onTrigger: () => {
            const look = apt.windowLookTarget;
            if (look && apt.windowViewPos) {
              const dx = look[0] - apt.windowViewPos[0];
              const dz = look[2] - apt.windowViewPos[2];
              const yaw = Math.atan2(dx, dz);
              player.teleport(apt.windowViewPos[0], apt.windowViewPos[2], apt.windowViewPos[1], {
                silent: true,
                keepIndoorZone: true,
                yaw,
              });
            }
            const w = worldClock.getWeather();
            const phase = worldClock.getPhaseLabel();
            const poem =
              w.rainIntensity > 0.25
                ? `烟雨柳江 · ${worldClock.getFormattedTime()}`
                : `百里柳江 · ${worldClock.getFormattedTime()}`;
            hud?.toast?.(poem, 2600);
            day1Director?.notifyWindowViewed?.();
          },
        },
        {
          id: 'apt-bedroom-door',
          label: '推拉卧室移门',
          key: 'F',
          pos: apt.bedroomDoorPos,
          radius: 1.48,
          onTrigger: () => {
            if (apt.toggleBedroomDoor(player.position)) sound.playDoorToggle?.();
            else hud?.toast?.('往旁边让一步，再关移门');
          },
        },
        {
          id: 'apt-resident-card',
          label: '查看居民证',
          key: 'F',
          pos: apt.cardInteractPos,
          facingTarget: apt.cardInteractPos,
          radius: 2.2,
          onTrigger: () => openIdCardModal(true),
        },
        {
          id: 'apt-wardrobe',
          label: '换装',
          key: 'F',
          pos: apt.wardrobeInteractPos,
          facingTarget: apt.wardrobeFacePos,
          radius: 1.25,
          onTrigger: () => {
            player.setInputLocked(true);
            characterCreator.open({
              mode: 'wardrobe',
              initialProfile: progressStore.getProfile(),
            });
          },
        },
        {
          id: 'apt-door-exit',
          label: '下楼',
          key: 'F',
          pos: apt.doorExitInteractPos,
          facingTarget: apt.doorFacePos,
          radius: 1.25,
          onTrigger: () => {
            const profile = progressStore.getProfile();
            const touch = document.body.classList.contains('lz-touch-active');
            const firstView = profile?.initialized && !profile.hasExitedApartment
              ? { width: window.innerWidth, height: window.innerHeight, touch, fov: player.fovBase }
              : null;
            const exited = indoorManager.exitZone(apartmentExitPose(apt, collision, obstacleGrid, firstView));
            if (!exited) return;
            sound.playDoorToggle?.();
            if (!sound.playDoorToggle) sound.playCarDoor?.(false);
            if (progressStore.recordFirstApartmentExit()) {
              deployStarterNinebot({ pulse: true, playSound: true });
            }
            day1Director?.notifyApartmentExited?.();
          },
        },
        ...(apt.coffeeBarInteractPos
          ? [
              {
                id: 'apt-coffee-bar',
                label: '手冲 E61 意式咖啡（元气增益）',
                key: 'F',
                pos: apt.coffeeBarInteractPos,
                radius: 1.55,
                onTrigger: () => {
                  const res = apt.brewCoffee?.();
                  sound?.playTeaClink?.() || sound?.playUiClick?.();
                  if (res?.message) hud?.toast?.(res.message, 2800);
                  else hud?.toast?.('现萃了一杯浓香意式拿铁，活力满满！', 2600);
                },
              },
            ]
          : []),
        ...(apt.sofaInteractPos
          ? [
              {
                id: 'apt-sofa-lounge',
                label: '沙发小憩赏江景',
                key: 'F',
                pos: apt.sofaInteractPos,
                radius: 1.65,
                onTrigger: () => {
                  const res = apt.sitOnSofa?.();
                  sound?.playUiClick?.();
                  hud?.toast?.(res?.message || '窝在 1802 观江沙发上吹江风放松片刻', 2600);
                },
              },
            ]
          : []),
        ...(apt.pcDeskInteractPos
          ? [
              {
                id: 'apt-creator-pc',
                label: '创作者主机 · 今日悬赏与排行',
                key: 'F',
                pos: apt.pcDeskInteractPos,
                facingTarget: apt.pcDeskFacePos,
                radius: 1.55,
                onTrigger: () => {
                  const res = apt.interactCreatorPc?.();
                  sound?.playUiClick?.();
                  // 复用当前玩家的悬赏和导航，做客时也不读取房主进度。
                  if (!openLifestyleHubModal('notes', { goals: true, fromDesk: true })) {
                    hud?.toast?.(res?.message || '请先完成入城引导', 2800);
                  }
                },
              },
            ]
          : []),
      ],
    });

    indoorManager.registerOutdoorPortal({
      id: 'apt-lobby-enter',
      label: '乘电梯回到柳江湾景公寓 1802 室',
      key: 'F',
      pos: apt.lobbyInteractPos,
      radius: 3.2,
      onTrigger: () => {
        if (goHome({ propertyId: 'apt_1802' })) {
          sound.playUiClick?.();
          hud?.toast?.('欢迎回到 柳江湾景公寓 1802 室');
        }
      },
    });
  }

  // 已建档老玩家启动即同步外观与墙面身份证贴图
  {
    const initProf = progressStore.getProfile();
    if (initProf?.initialized && initProf.avatarLook) {
      player.setAvatarLook?.(initProf.avatarLook);
    }
    refreshApartmentIdCardFrame();
  }

  // 惰性构建游戏内「返回主界面」StartMenu（首屏进城 0 隐藏 DOM 与 poster 预加载开销，首次返回标题页时按需实例化）
  let realStartMenu = null;
  let lazyStartSpotId = titleStage.currentSpotId;
  let lazyStartCreatorMode = false;
  let lazyStartAuthOverlay = false;
  let lazyStartMaintenance = null;
  let lazyStartOpenLogin = null;
  let lazyStartSyncOpts = null;
  function realizeStartMenu() {
    if (realStartMenu) return realStartMenu;
    realStartMenu = createStartMenu({
      spots: titleStage.SPOTS,
      initialSpotId: lazyStartSpotId,
      sound,
      getTimeOfDay: () => engine.getTimeOfDay(),
      setTimeOfDay: (t) => {
        if (!canControlWorldEnv()) return;
        bootPrefs.timeOfDay = t;
        saveBootPrefs(bootPrefs);
        handleSetTimeOfDay(t);
      },
      canControlWorldEnv,
      getQuality: () => perfManager.getQuality(),
      setQuality: (q) => {
        bootPrefs.quality = q;
        saveBootPrefs(bootPrefs);
        perfManager.setQuality(q);
      },
      getFov: () => playFov,
      setFov: (v) => {
        playFov = v;
        bootPrefs.fov = v;
        saveBootPrefs(bootPrefs);
        if (!titleStage.isActive && engine.camera) {
          engine.camera.fov = v;
          engine.camera.updateProjectionMatrix();
        }
      },
      onEnterGame: () => enterGame(false),
      onOpenLogin: async () => {
        if (!authModal || authModal.isOpen) return;
        startMenu?.setAuthOverlayMode?.(true);
        const authRes = await authModal.open({ tab: 'login' });
        startMenu?.setAuthOverlayMode?.(false);
        if (authRes && authRes.user) {
          progressStore.hydrateFromServer(authRes.profile, authRes.user?.residentNo || '', authRes.saveRevision);
          progressStore.setInfiniteCoins?.(Boolean(authRes.user?.infiniteCoins));
          refreshApartmentIdCardFrame();
          await opsManager.fetchBootstrap().catch(() => null);
        }
      },
      onToggleAerial: () => {
        if (!directorStudio?.isCreatorMode) return;
        if (!engine.isRunning) engine.resume();
        directorStudio.enterDrone();
      },
      onFocusMode: (m) => titleStage.setFocus(m),
      creatorMode: lazyStartCreatorMode,
    });
    realStartMenu.hide();
    if (lazyStartMaintenance) realStartMenu.setMaintenanceState?.(lazyStartMaintenance);
    if (lazyStartOpenLogin) realStartMenu.setOnOpenLogin?.(lazyStartOpenLogin);
    if (lazyStartAuthOverlay) realStartMenu.setAuthOverlayMode?.(true);
    if (lazyStartSyncOpts) realStartMenu.sync?.(lazyStartSyncOpts);
    return realStartMenu;
  }
  startMenu = {
    show() {
      return realizeStartMenu().show();
    },
    hide() {
      lazyStartAuthOverlay = false;
      realStartMenu?.hide?.();
    },
    setAuthOverlayMode(on) {
      lazyStartAuthOverlay = Boolean(on);
      realStartMenu?.setAuthOverlayMode?.(on);
    },
    setMaintenanceState(st) {
      lazyStartMaintenance = st || null;
      realStartMenu?.setMaintenanceState?.(st);
    },
    setOnOpenLogin(fn) {
      lazyStartOpenLogin = fn || null;
      realStartMenu?.setOnOpenLogin?.(fn);
    },
    setSpot(spotId) {
      if (spotId) lazyStartSpotId = spotId;
      realStartMenu?.setSpot?.(spotId);
    },
    setCreatorMode(on) {
      lazyStartCreatorMode = Boolean(on);
      realStartMenu?.setCreatorMode?.(on);
    },
    sync(opts) {
      if (opts && typeof opts === 'object') {
        lazyStartSyncOpts = { ...(lazyStartSyncOpts || {}), ...opts };
        if (opts.spotId) lazyStartSpotId = opts.spotId;
      }
      realStartMenu?.sync?.(opts);
    },
    get isVisible() {
      return Boolean(realStartMenu?.isVisible);
    },
    get currentSpot() {
      if (realStartMenu) return realStartMenu.currentSpot;
      const list = Array.isArray(titleStage.SPOTS) ? titleStage.SPOTS : [];
      return list.find((s) => s.id === lazyStartSpotId) || list[0] || null;
    },
    get element() {
      return realStartMenu?.element || null;
    },
    destroy() {
      realStartMenu?.destroy?.();
      realStartMenu = null;
    },
  };
  activeStartMenu = startMenu;

  // 按需懒加载作者导演/航拍工作台（普通玩家 0 下载，按 Ctrl+Shift+Alt+D / ?director=1 / enableDirectorMode 触发）
  const loadDirectorStudioModule = createSingleFlightLoader(() => import('./engine/DirectorStudio.js'));
  let realDirectorStudio = null;
  const onLazyDirectorShortcut = (e) => {
    if (!e.repeat && e.ctrlKey && e.shiftKey && e.altKey && e.code === 'KeyD') {
      e.preventDefault();
      e.stopImmediatePropagation();
      void ensureDirectorStudio().then((d) => {
        if (d.isCreatorMode) d.disableCreatorMode();
        else d.enableCreatorMode('', { bypassPasscode: true });
      }).catch((err) => console.warn('[网上柳州] 加载导演工作台失败:', err));
    }
  };
  window.addEventListener('keydown', onLazyDirectorShortcut, { capture: true });
  function ensureDirectorStudio() {
    if (realDirectorStudio) return Promise.resolve(realDirectorStudio);
    return loadDirectorStudioModule().then(({ createDirectorStudio }) => {
      if (!realDirectorStudio) {
        window.removeEventListener('keydown', onLazyDirectorShortcut, { capture: true });
        realDirectorStudio = createDirectorStudio({
          engine,
          player,
          hud,
          titleStage,
          startMenu,
          garageMenu,
          emoteWheel,
          detailCuller,
          perfManager,
          sound,
          setTimeOfDay: (t) => setTimeOfDay(t),
          onCreatorChange: (on) => {
            if (!on) setDevBarVisible(false);
            progressStore.setUnlockAll(Boolean(on || urlUnlockAll));
          },
          onExitDroneToPlay: () => {
            setPlayMode(true);
          },
          onExitDroneToTitle: () => {
            returnToTitle(titleStage.currentSpotId);
          },
        });
      }
      return realDirectorStudio;
    });
  }
  directorStudio = {
    get isCreatorMode() {
      return Boolean(realDirectorStudio?.isCreatorMode);
    },
    get isDroneActive() {
      return Boolean(realDirectorStudio?.isDroneActive);
    },
    get isOfflineCapture() {
      return Boolean(realDirectorStudio?.isOfflineCapture);
    },
    enableCreatorMode(code, opts) {
      if (realDirectorStudio) return realDirectorStudio.enableCreatorMode(code, opts);
      return ensureDirectorStudio().then((d) => d.enableCreatorMode(code, opts));
    },
    disableCreatorMode() {
      return realDirectorStudio ? realDirectorStudio.disableCreatorMode() : false;
    },
    toggleDrone() {
      return realDirectorStudio?.toggleDrone?.();
    },
    enterDrone() {
      return realDirectorStudio?.enterDrone?.();
    },
    exitDrone() {
      return realDirectorStudio?.exitDrone?.();
    },
    update(dt) {
      realDirectorStudio?.update?.(dt);
    },
    syncBarUI() {
      realDirectorStudio?.syncBarUI?.();
    },
    ensureLoaded: ensureDirectorStudio,
  };

  titleStage.onSpotChange((spot) => {
    startMenu.setSpot(spot.id);
  });

  // 7.5 实时多人联机（AOI WebSocket + 远程角色 3D 插值 + 联机社交 HUD）
  function isValidSavedWorldState(st) {
    if (!st || typeof st !== 'object') return false;
    const x = Number(st.x);
    const z = Number(st.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    if (!isInsidePlinth(x, z, -20) && !inLiudong(x,z)) return false;
    if (Math.abs(x) < 0.01 && Math.abs(z) < 0.01 && !st.updatedAt) return false;
    return true;
  }

  function isFreshResumeState(st, refNow = Date.now()) {
    if (!isValidSavedWorldState(st)) return false;
    if (st.state && typeof st.state === 'object' && st.state.explicitLogout === true) return false;
    const updatedAt = Number(st.updatedAt) || 0;
    if (updatedAt <= 0) return false;
    const ageMs = refNow - updatedAt;
    return ageMs >= -60000 && ageMs <= OUTDOOR_RESUME_WINDOW_MS;
  }

  function isInsideApartmentBounds(x, y, z) {
    const rb = apt?.roomBounds;
    if (!rb) return false;
    const yy = Number.isFinite(Number(y)) ? Number(y) : rb.minY;
    return (
      x >= rb.minX - 0.5 &&
      x <= rb.maxX + 0.5 &&
      z >= rb.minZ - 0.5 &&
      z <= rb.maxZ + 0.5 &&
      yy >= rb.minY - 1.5 &&
      yy <= rb.maxY + 1.5
    );
  }

  function findSavedIndoorProperty(x, y, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    if (isInsideApartmentBounds(x, y, z)) return 'apt_1802';
    const matched = realEstate?.findPropertyByPosition?.(x, y, z);
    return typeof matched === 'string' && matched.trim() ? matched.trim() : null;
  }

  const REMOVED_VEHICLE_SET = new Set(
    Array.isArray(REMOVED_PLAYER_VEHICLE_IDS)
      ? REMOVED_PLAYER_VEHICLE_IDS
      : ['ebike', 'taxi', 'liujiangbus', 'chenglongt7']
  );

  function sanitizeSavedVehicleId(rawId) {
    if (!rawId || typeof rawId !== 'string') return null;
    const id = rawId.trim();
    if (!id || REMOVED_VEHICLE_SET.has(id)) return null;
    return getVehicleDef(id) ? id : null;
  }

  function applySavedWorldState(st) {
    if (!isValidSavedWorldState(st)) return false;
    st = venueStreetSave(st);
    const x = Number(st.x);
    const z = Number(st.z);
    const rawY = Number(st.y);
    const yaw = Number.isFinite(Number(st.yaw)) ? Number(st.yaw) : undefined;
    const rawSavedVeh = st.vehicleId ?? st.veh ?? st.state?.vehicleId ?? null;
    const safeSavedVeh = sanitizeSavedVehicleId(rawSavedVeh);
    if (rawSavedVeh && !safeSavedVeh && player.mode !== 'foot') {
      player.dismount?.({ silent: true });
    }
    const savedPropId = findSavedIndoorProperty(x, rawY, z);
    if (savedPropId === 'apt_1802' && apt && indoorManager) {
      if (player.mode !== 'foot') player.dismount?.({ silent: true });
      indoorManager.enterZone('player-apartment', {
        spawnPos: [x, Number.isFinite(rawY) ? rawY : apt.roomBounds.minY, z],
        spawnYaw: yaw ?? apt.entrySpawnYaw,
      });
    } else if (savedPropId && savedPropId !== 'apt_1802' && realEstate?.teleportToHome) {
      if (player.mode !== 'foot') player.dismount?.({ silent: true });
      const res = realEstate.teleportToHome(savedPropId, {
        spawnPos: Number.isFinite(rawY) ? [x, rawY, z] : null,
        spawnYaw: yaw,
        silent: true,
      });
      if (!res?.ok) {
        const fallbackRes = goHome({ wakeUp: false });
        if (!fallbackRes) {
          if (indoorManager?.isIndoors?.()) indoorManager.exitZone({ skipTeleport: true });
          const safe = collision.getSafeSpawnPoint(x, z);
          player.teleport(safe?.x ?? -470, safe?.z ?? 452, safe?.y ?? null, { silent: true, exitIndoor: true, yaw });
        }
      }
    } else {
      if (indoorManager?.isIndoors?.()) {
        indoorManager.exitZone({ skipTeleport: true });
      }
      const safeY = Number.isFinite(rawY) && rawY > -20 && rawY < 320 ? rawY : null;
      player.teleport(x, z, safeY, { silent: true, exitIndoor: true, yaw });
    }
    if (st.userId) restoredSavedForUserId = st.userId;
    pendingSavedState = null;
    return true;
  }

  function getLocalPlayerNetState(purpose) {
    // The live transform is a cushion, sometimes inside a solid collider.
    // On disk and during the reconnect handshake use the last walkable point.
    const p = (purpose === 'persist' && player.restExit) || player.position;
    const mode = player.mode || 'foot';
    const rawVeh = player.activeVehicle || null;
    const veh = rawVeh && !REMOVED_VEHICLE_SET.has(rawVeh) ? rawVeh : null;
    let yaw = 0;
    if (mode === 'drive' && player.carState) {
      yaw = (Number(player.carState.heading) || 0) + (Number(player.carState.driftSlip) || 0);
    } else if (mode === 'ride' && player.bikeState) {
      yaw = Number(player.bikeState.heading) || 0;
    } else if (Number.isFinite(Number(player.facingYaw))) {
      yaw = Number(player.facingYaw);
    } else if (player.avatar) {
      yaw = Number(player.avatar.rotation.y) || 0;
    } else {
      yaw = Number(player.lookYaw) || 0;
    }
    const spd = Number(player.speed) || 0;
    let act = 'idle';
    if (veh) act = 'drive';
    else if (player.emote) act = 'emote';
    else if (!player.grounded) act = 'jump';
    else if (spd > 4.2) act = 'run';
    else if (spd > 0.25) act = 'walk';
    const seat = Number(player.vehicleInfo?.seatIndex) || 0;
    const ind = Boolean(indoorManager?.isIndoors?.());
    const ex = player.getNetSyncExtras?.() || null;
    const fishSt = fishing?.isActive?.() ? fishing.getState?.() : null;
    let f = NET_FLAG_UMBRELLA_EXPLICIT | NET_FLAG_LIGHTS_EXPLICIT;
    if (ex) {
      if (ex.headlightsOn) f |= NET_FLAG_HEADLIGHTS;
      if (ex.hazardsOn) f |= NET_FLAG_HAZARDS;
      if (ex.braking) f |= NET_FLAG_BRAKING;
      if (ex.drifting) f |= NET_FLAG_DRIFTING;
      if (ex.reversing) f |= NET_FLAG_REVERSING;
      if (ex.wheelie) f |= NET_FLAG_WHEELIE;
      if (ex.crouch) f |= NET_FLAG_CROUCH;
      if (ex.umbrellaOpen) f |= NET_FLAG_UMBRELLA_OPEN;
      if (ex.crashed) f |= NET_FLAG_CRASHED;
      if (ex.swimming) f |= NET_FLAG_SWIMMING;
      if (ex.swimSprint) f |= NET_FLAG_SWIM_SPRINT;
      const pkCode = encodeParkourCode(ex.parkourState);
      if (pkCode > 0) f |= pkCode << NET_PARKOUR_SHIFT;
    }
    if (fishSt && fishSt.active) {
      f |= NET_FLAG_FISHING;
      if (fishSt.phase === 'casting' || fishSt.phase === 'reeling' || fishSt.phase === 'hooked') {
        f |= NET_FLAG_FISHING_CAST;
      }
    }
    const barFlags = barSystem?.getNetFlags?.() || 0;
    if (barFlags) f |= barFlags;
    if (player.restPose) f |= player.restPose << REST_SHIFT;
    const wcSyncRaw = !ind ? watercraft?.getRemoteSyncState?.() : null;
    const wcSync =
      wcSyncRaw && wcSyncRaw.active && (wcSyncRaw.id || wcSyncRaw.watercraftId)
        ? {
            id: wcSyncRaw.id || wcSyncRaw.watercraftId,
            x: wcSyncRaw.x,
            y: wcSyncRaw.y,
            z: wcSyncRaw.z,
            yaw: wcSyncRaw.yaw,
            spd: wcSyncRaw.spd ?? wcSyncRaw.speed ?? 0,
            ap: wcSyncRaw.ap ?? (wcSyncRaw.autopilot ? 1 : 0),
          }
        : null;
    const activeHomeKey = ind ? (arcadeHall?.key || poolClubs?.active?.key || realEstate?.getActiveHomeKey?.() || null) : null;
    if (purpose === 'persist' && arcadeHall?.key) {
      return { ...ARCADE.street, yaw: ARCADE.yaw, act: 'idle', mode: 'foot', ind: false, veh: null, f: 0, spd: 0, homeKey: null };
    }
    return {
      x: p.x,
      y: p.y,
      z: p.z,
      yaw,
      vy: ex?.vy ?? 0,
      spd,
      act,
      veh,
      seat,
      f,
      mode,
      ind,
      homeKey: activeHomeKey,
      wc: wcSync,
      railStop: player.restPose === REST_RAIL ? player.restExit : null,
      pv: ind ? [] : (player.getDeployedParkedVehicles?.() || []),
    };
  }

  function getLocalProfileForNet() {
    const prof = progressStore.getProfile();
    const user = authClient.getUser();
    return {
      nick: (prof?.name || user?.nickname || user?.username || '').trim(),
      residentNo: (user?.residentNo || prof?.idCard?.residentNo || '').trim(),
      avatar: prof?.avatarLook || DEFAULT_LOOK,
      gender: prof?.gender === 'female' ? 'female' : 'male',
      ninebotMods: progressStore.getNinebotMods?.() || null,
      cosmetics: progressStore.getRemoteCosmeticsPayload?.() || null,
    };
  }

  let remoteRide = null;
  remotePlayers = createRemotePlayerManager({
    scene: engine.scene,
    materials: engine.materials,
    collision,
    getLocalHostSeatTransform: (vehId, seatIndex) => player.getLocalVehicleSeatWorldTransform?.(vehId, seatIndex) || null,
    getSelfId: () => multiplayer?.getSelfId?.() || null,
    initialQuality: perfManager.getQuality(),
  });
  remotePlayers?.setRemoteSwimRippleHandler?.((peerId, pos, speed, isSprinting, splash, dt) =>
    luobozhouSunsetBar?.updateSwimRippleWorld?.(String(peerId || 'remote'), pos, null, speed, isSprinting, splash, dt)
  );

  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  multiplayer = createMultiplayerClient({
    authClient,
    getLocalState: getLocalPlayerNetState,
    getLocalProfile: getLocalProfileForNet,
    getPendingProgressSave: () => progressStore.getPendingCloudSave(),
    deviceTier: perfManager.getQuality(),
    getDeviceTier: () => perfManager.getQuality(),
    autoConnect: false,
    requireAuth: !autoStart,
  });
  opsMpRef = multiplayer;
  function canRunTrades() {
    return player.enabled && !titleStage.isActive && !directorStudio?.isDroneActive && !monorail?.isRiding?.() && !airship?.isRiding?.() &&
      !remoteRide?.isRidingAsPassenger?.() && !maanshanScenic?.isActive?.() && !missionManager?.getActiveMission?.() &&
      !riverRush?.isActive?.() && !player.photo;
  }
  if (DRAGON_CITY_TRADES_ENABLED) {
    const { createDragonCityTrades } = await import('./game/trades/DragonCityTrades.js');
    trades = createDragonCityTrades({
      player, engine, obstacleGrid, hud, sound, multiplayer, authClient, progressStore, npcSystem, remotePlayers, stallBusiness,
      pose: getLocalPlayerNetState,
      weather: () => worldClock.getWeather().id,
      stallEnabled: () => opsManager.isFeatureEnabled('stall'),
      isIndoors: () => Boolean(indoorManager?.isIndoors?.()),
      canPlay: () => canRunTrades() && isWorldInteractContextClear(),
      canOpen: () => canRunTrades() && isWorldInteractContextClear(),
      lock: open => {
        if (open && document.pointerLockElement) document.exitPointerLock?.();
        player.setInputLocked?.(open || isAnyBlockingModalOpen());
      },
      openGarage: () => garageMenu?.open?.(),
    });
  }
  walkInvites = createWalkInvites({
    authClient, multiplayer, progressStore, notebook, hud, day1Director, missionManager, onBadge:syncFriendsUnreadUi,
  });

  function applyWorldDirectorConfig(
    wd,
    { silent = true, fromBootstrap = false, isVersionPoll = false, mpConnected = false } = {}
  ) {
    if (!wd || typeof wd !== 'object') return;
    if ('pulseOverride' in wd) {
      cityPulse?.setServerPulseOverride?.(wd.pulseOverride || null);
    }
    // WS 已连接并实时接收 world_env 心跳时，HTTP bootstrap / 版本轮询不再覆写运行中的时钟、天气与里世界
    if ((fromBootstrap || isVersionPoll) && (mpConnected || multiplayer?.isConnected?.())) {
      return;
    }
    const clockPatch = {};
    const hasValidTimeHours =
      wd.timeHours !== undefined &&
      wd.timeHours !== null &&
      wd.timeHours !== '' &&
      Number.isFinite(Number(wd.timeHours));
    if (hasValidTimeHours) clockPatch.timeHours = Number(wd.timeHours);
    if (typeof wd.weatherId === 'string' && wd.weatherId) clockPatch.weatherId = wd.weatherId;
    if (wd.weatherLocked !== undefined) clockPatch.weatherLocked = Boolean(wd.weatherLocked);
    if (wd.weatherLine) {
      clockPatch.weatherLine = wd.weatherLine;
      clockPatch.serverTimeMs = wd.serverTimeMs;
      clockPatch.snowEnabled = wd.snowEnabled;
      if (mpConnected) clockPatch.getServerNowMs = multiplayer?.getServerNowMs;
    }
    if (wd.timePaused !== undefined) clockPatch.timePaused = Boolean(wd.timePaused);
    if (wd.cycleDurationSec !== undefined) clockPatch.cycleDurationSec = wd.cycleDurationSec;
    if (!localWeatherClockOverride && Object.keys(clockPatch).length > 0) {
      const prevTod = engine.getTimeOfDay();
      worldClock.syncFromServer?.(clockPatch);
      const nextTod = worldClock.getDiscreteTimeOfDay?.() || engine.getTimeOfDay();
      if (hasValidTimeHours && engine.materials.mode !== 'clay' && prevTod !== nextTod) {
        engine.setTimeOfDay(nextTod);
        applyTimeOfDayToLayers(nextTod);
        const sampledAtmo = worldClock.sampleAtmosphere?.();
        if (sampledAtmo) engine.applyContinuousAtmosphere?.(sampledAtmo);
      }
      startMenu?.sync?.({ timeOfDay: nextTod });
    }
    if (typeof wd.otherworldMode === 'string' && wd.otherworldMode) {
      if (!opsManager.isFeatureEnabled('otherworld')) {
        otherworld.applyServerMode?.('force_off', { silent: true });
      } else if (wd.otherworldMode === 'force_on' || wd.otherworldMode === 'force_off') {
        otherworld.applyServerMode?.(wd.otherworldMode, { silent });
      } else if (wd.manualOtherworld && typeof wd.otherworldActive === 'boolean') {
        otherworld.setEnabled?.(wd.otherworldActive, { reason: 'server_author', silent });
      } else if (wd.otherworldMode === 'auto' && !fwWantsOtherworldPrev && otherworld.getState?.().serverMode !== 'auto') {
        otherworld.applyServerMode?.('auto', { silent });
      }
      hud?.setOtherworldState?.(otherworld.getState());
    }
  }

  // 仅本机和作者的开发面板可以锁定本地预览。普通玩家及全服导演指令不走预览入口。
  function previewLocalWeather(id, opts = { lock: true }) {
    const result = worldClock.setWeather(id, opts);
    if (!result) return result;
    localWeatherClockOverride = true;
    previewWeatherRevision = opts.lock && multiplayer.isConnected()
      ? multiplayer.getWorldEnv()?.weatherLine?.rev ?? null
      : null;
    return result;
  }

  function applyNetworkWeather(env) {
    previewWeatherRevision = null;
    worldClock.syncFromServer({
      weatherId: env.weatherId,
      weatherLocked: env.weatherLocked,
      weatherLine: env.weatherLine,
      serverTimeMs: env.serverTimeMs,
      snowEnabled: env.snowEnabled,
      getServerNowMs: multiplayer.getServerNowMs,
    });
  }

  multiplayer?.onWorldEnv?.((env) => {
    if (!env) return;
    const nowPerf = performance.now();
    const isAuthorPush = env.changedBy === 'author';
    const isAdminPush = env.changedBy === 'admin';
    const isPrivilegedPush = isAuthorPush || isAdminPush;
    const suppressWeatherEcho = isAuthorPush && canControlWorldEnv() && nowPerf - lastLocalAuthorWeatherAt < 1200;
    const suppressOwEcho = isAuthorPush && canControlWorldEnv() && nowPerf - lastLocalAuthorOtherworldAt < 1200;
    const suppressTimeEcho = isAuthorPush && canControlWorldEnv() && nowPerf - lastLocalAuthorTimeAt < 1200;

    const hasEnvTimeHours =
      env.timeHours !== undefined &&
      env.timeHours !== null &&
      env.timeHours !== '' &&
      Number.isFinite(Number(env.timeHours));
    if (isPrivilegedPush && (env.timeChanged || isAdminPush) && !suppressTimeEcho && hasEnvTimeHours) {
      localWeatherClockOverride = false;
      maanshanScenic?.cancelLightingCeremony?.();
      worldClock.syncFromServer?.({
        timeHours: env.timeHours,
        timePaused: env.timePaused,
        cycleDurationSec: env.cycleDurationSec,
      });
      const nextTod = worldClock.getDiscreteTimeOfDay?.() || engine.getTimeOfDay();
      if (engine.materials.mode !== 'clay') {
        engine.setTimeOfDay(nextTod);
        applyTimeOfDayToLayers(nextTod);
      }
      startMenu?.sync?.({ timeOfDay: nextTod });
    } else if (!localWeatherClockOverride && !suppressTimeEcho) {
      worldClock.syncFromServer?.({
        timeHours: env.timeHours,
        timePaused: env.timePaused,
        cycleDurationSec: env.cycleDurationSec,
      });
    }

    // 相同版本的定时心跳仅校时。管理员、作者指令和新的轮换仍立刻结束本地预览。
    const keepPreview =
      previewWeatherRevision !== null && env.weatherLine?.rev === previewWeatherRevision &&
      !env.changedBy && !env.weatherChanged && localWeatherClockOverride && worldClock.isWeatherLocked();
    const acceptWeather = env.weatherLine || (!suppressWeatherEcho && (!isAuthorPush || env.weatherChanged));
    if (acceptWeather && !keepPreview) applyNetworkWeather(env);

    if ('pulseOverride' in env) {
      cityPulse?.setServerPulseOverride?.(env.pulseOverride || null);
    }

    if (!opsManager.isFeatureEnabled('otherworld')) {
      otherworld.applyServerMode?.('force_off', { silent: true });
      hud?.setOtherworldState?.(otherworld.getState());
    } else if (typeof env.otherworldMode === 'string' && env.otherworldMode && !suppressOwEcho && (isAdminPush || env.otherworldMode !== 'auto')) {
      otherworld.applyServerMode?.(env.otherworldMode, { silent: !isPrivilegedPush });
      hud?.setOtherworldState?.(otherworld.getState());
    } else if (typeof env.otherworldActive === 'boolean' && !suppressOwEcho) {
      if (isPrivilegedPush) {
        if (env.otherworldChanged || isAdminPush) {
          const nextReason = env.manualOtherworld ? 'server_author' : 'hourly_schedule';
          otherworld.setEnabled(env.otherworldActive, { reason: nextReason, silent: false });
          hud?.setOtherworldState?.(otherworld.getState());
        }
      } else if (env.manualOtherworld) {
        otherworld.setEnabled(env.otherworldActive, { reason: 'server_author', silent: true });
        hud?.setOtherworldState?.(otherworld.getState());
      } else if (otherworld?.getState?.().manualOverride === null) {
        otherworld.setEnabled(env.otherworldActive, { reason: 'hourly_schedule', silent: true });
        hud?.setOtherworldState?.(otherworld.getState());
      }
    }
  });
  multiplayer.attachDebugProviders({
    getPeerCount: () => remotePlayers.getPeerCount(),
    getPeers: () => remotePlayers.getPeers(),
  });
  function syncPlanarReflectionPause() {
    const pauseReflect = Boolean(
      indoorManager?.isFirstPersonLocked?.() &&
        !aerialDrone?.isActive?.() &&
        !realEstate?.isTelescopeActive?.()
    );
    engine.setPlanarReflectionPaused?.(pauseReflect);
  }
  // 1802 室 / 室内私密隔离：进入/离开室内后立刻切换远程人群显隐（同屋好友可见！）、暂停/恢复水面倒影并强制同步 ind+homeKey
  if (indoorManager?.isFirstPersonLocked?.()) {
    remotePlayers?.setIndoorsHidden?.(true, realEstate?.getActiveHomeKey?.() || '');
  }
  syncPlanarReflectionPause();
  indoorManager?.onZoneChange?.(({ indoors, forceFirstPerson }) => {
    if (!indoors && aquariumViewActive) {
      exitAquariumView({ silent: true });
    }
    if (!indoors && realEstate?.isTelescopeActive?.()) {
      realEstate.exitTelescopeMode?.({ silent: true });
    }
    const activeHk = indoors ? (arcadeHall?.key || poolClubs?.active?.key || realEstate?.getActiveHomeKey?.() || '') : '';
    const enclosedIndoor = Boolean(indoors && (forceFirstPerson !== false || activeHk));
    remotePlayers?.setIndoorsHidden?.(enclosedIndoor, activeHk);
    multiplayer?.setHomeKey?.(indoors && activeHk ? activeHk : null, Boolean(indoors));
    syncPlanarReflectionPause();
    if (indoors) remoteRide?.leavePassengerRide?.({ notifyServer: true, teleporting: true, silent: true });
    multiplayer?.sendMoveState?.(getLocalPlayerNetState(), true);
  });
  riverRush?.attachMultiplayer?.({ multiplayer, remotePlayers });
  hud?.setMultiplayer?.({ multiplayer, remotePlayers });

  multiplayerHud = createMultiplayerHUD({
    sound,
    onOpenFriends: (opts) => openFriendsModal(opts),
    onOpenSponsor: () => {
      if (opsManager.isSponsorModalOpen?.()) {
        opsManager.closeSponsorModal();
        return;
      }
      closeOtherModalsForOps();
      opsManager.openSponsorModal();
    },
    getFriendRelation: (peer) => {
      if (!peer) return 'none';
      const selfUser = authClient.getUser?.();
      const selfUid = String(selfUser?.id || '').trim();
      const selfRes = String(selfUser?.residentNo || '').trim();
      if (
        (selfUid && peer.userId && peer.userId === selfUid) ||
        (selfRes && peer.residentNo && peer.residentNo === selfRes)
      ) {
        return 'self';
      }
      return friendsClient.getRelation(peer);
    },
    onAddNearbyFriend: async (peer) => {
      if (!peer) return;
      if (!authClient.isLoggedIn()) {
        hud?.toast?.('请先登录柳州居民账号后再添加好友', 2600);
        openFriendsModal();
        return;
      }
      const rel = friendsClient.getRelation(peer);
      if (rel === 'friend') {
        hud?.toast?.(`${peer.nick || '该市民'} 已经是你的柳州好友`, 2000);
        return;
      }
      if (rel === 'pending_out') {
        hud?.toast?.('已发送过好友申请，等待对方确认', 2000);
        return;
      }
      if (rel === 'pending_in' && peer.userId) {
        const res = await friendsClient.respondFriend(peer.userId, true);
        if (res?.ok) {
          leaderboardClient.clearCache?.();
          hud?.toast?.(`${peer.nick || '该市民'} 已成为你的柳州好友！`, 2600);
        } else {
          hud?.toast?.(res?.error || '同意好友申请失败', 2400);
        }
        multiplayerHud?.refreshNearbyFriendState?.();
        syncFriendsUnreadUi();
        return;
      }
      const res = await friendsClient.requestFriend({
        targetUserId: peer.userId || undefined,
        residentNo: peer.residentNo || undefined,
      });
      if (res?.ok) {
        if (res.status === 'accepted' || res.alreadyFriends) {
          leaderboardClient.clearCache?.();
          hud?.toast?.(`${peer.nick || '该市民'} 已成为你的柳州好友！`, 2600);
        } else {
          hud?.toast?.(`已向 ${peer.nick || '该市民'} 发送好友申请`, 2400);
        }
      } else {
        hud?.toast?.(res?.error || '发送好友申请失败', 2600);
      }
      multiplayerHud?.refreshNearbyFriendState?.();
      syncFriendsUnreadUi();
    },
    onSendChat: (text, scope) => {
      if (scope === 'world' && !authClient.isLoggedIn()) {
        hud?.toast?.('全城频道仅限已登录居民发言，请登录后再来喊话', 2600);
        return;
      }
      const flagKey = scope === 'world' ? 'chat_world' : 'chat_nearby';
      if (!opsManager.isFeatureEnabled(flagKey)) {
        hud?.toast?.('该聊天频道临时维护中', 2400);
        return;
      }
      multiplayer.sendChat(text, scope);
    },
    onSendInteract: (targetId, kind, peer) => {
      multiplayer.sendInteract(targetId, kind);
      if (kind === 'wave' && player.mode === 'foot' && player.grounded) {
        player.playEmote?.('wave');
      } else if (kind === 'noodle' || kind === 'luosifen') {
        noodleBuffSec = Math.max(noodleBuffSec, 120);
        if (player.mode === 'foot' && player.grounded) {
          player.playEmote?.('cheer') || player.playEmote?.('wave');
        }
        const targetUid = String(peer?.userId || targetId || '').trim();
        if (targetUid) progressStore?.addFriendIntimacy?.(targetUid, 12, 'noodle');
        hud?.toast?.(`你请 ${peer?.nick || '市民'} 嗦了一碗螺蛳粉！（双方获得 2 分钟移速+10% / 好运+12% 增益）`, 3200);
      } else if (kind === 'like') {
        const targetUid = String(peer?.userId || targetId || '').trim();
        if (targetUid) progressStore?.addFriendIntimacy?.(targetUid, 6, 'like');
      }
    },
    onRequestRide: (hostId, vehId) => {
      multiplayer.sendRideRequest(hostId, vehId);
    },
    onRespondRide: (reqId, accept) => {
      multiplayer.sendRideResponse(reqId, accept);
    },
    onLeaveRide: () => {
      remoteRide?.leavePassengerRide?.({ notifyServer: true, toast: '已下车' });
    },
    onCheerRide: () => {
      remoteRide?.triggerPassengerCheer?.();
    },
    onKickPassenger: (passengerId) => {
      multiplayer.sendRideKick(passengerId);
    },
    onToggleRideView: () => {
      const next = player.view === 'first' ? 'third' : 'first';
      player.setView?.(next);
      sound?.playUiClick?.();
    },
    onInputFocusChange: (focused) => {
      if (focused) {
        player.setInputLocked?.(true);
      } else {
        player.setInputLocked?.(isAnyBlockingModalOpen());
      }
    },
    canAcceptHotkeys: () =>
      Boolean(
        player.enabled &&
          !maanshanScenic?.getState?.()?.cinemaMode &&
          !player.photo &&
          !player.isInputLocked &&
          !titleStage.isActive &&
          !directorStudio?.isDroneActive &&
          !hud?.isSchoolModalOpen?.() &&
          !hud?.isO2OCouponsOpen?.() &&
          !o2oModal?.isOpen &&
          !opsManager.isAnyModalOpen() &&
          !garageMenu?.isOpen &&
          !isLeaderboardOpen() &&
          !isFriendsOpen() &&
          !isAnyEconomyModalOpen() &&
          !aerialDrone?.isActive?.() &&
          !realEstate?.isTelescopeActive?.() &&
          !basketball3D?.isActive?.() &&
          !emoteWheel?.isOpen &&
          !characterCreator?.isOpen &&
          !idCardCutscene?.isPlaying &&
          !authModal?.isOpen &&
          !renameModal?.isOpen &&
          !identity.cardOpen
      ),
  });
  opsMpHudRef = multiplayerHud;
  multiplayerHud?.setOnReportPlayer?.((prefill) => {
    closeOtherModalsForOps();
    opsManager.openReportModal(prefill);
  });

  friendsClient.onChange(() => {
    syncFriendsUnreadUi();
    multiplayerHud?.refreshNearbyFriendState?.();
  });
  friendsClient.bindMultiplayer(multiplayer, {
    onEvent: (ev) => {
      if (!ev || typeof ev !== 'object') return;
      const evName = String(ev.event || '').trim();
      if (evName === 'friend_request') {
        sound.playUiClick?.();
        hud?.toast?.(`收到来自 ${ev.fromNick || '柳州市民'} 的好友申请（按 I 查看）`, 3400);
      } else if (evName === 'friend_accepted') {
        sound.playUiClick?.();
        leaderboardClient.clearCache?.();
        const extra = ev.viaInvite ? '（通过你的邀请码注册）' : '';
        hud?.toast?.(`${ev.fromNick || '柳州市民'} 已成为你的柳州好友${extra}`, 3600);
      } else if (evName === 'friend_removed') {
        leaderboardClient.clearCache?.();
      } else if (evName === 'dm_new') {
        const senderId = String(ev.message?.fromId || ev.fromId || '').trim();
        const viewingSender = Boolean(isFriendsOpen() && senderId && friendsModal?.getActivePeerId?.() === senderId);
        if (!viewingSender) {
          sound.playUiClick?.();
          const senderNick = String(ev.message?.fromNick || ev.fromNick || '好友').trim() || '好友';
          hud?.toast?.(`收到 ${senderNick} 的私信（按 I 查看）`, 3200);
        }
      }
    },
  });

  // 绑定全量运营管理回调、WS 运营事件并水合初始 World Director / 宝箱 / 广告屏 / O2O 商户
  opsManager.setHandlers({
    onReturnToTitle: () => returnToTitle(),
    onAbortDisabledFeature: (key) => {
      if (key === 'fishing') {
        fishing?.close?.();
      } else if (key === 'ring_toss') {
        ringToss?.cancel?.();
      } else if (key === 'street_games') {
        streetGames?.closeActive?.();
        basketball3D?.cancel?.();
      } else if (key === 'river_rush') {
        if (riverRush?.isActive?.()) riverRush?.abortRun?.({ mode: 'stage' });
      } else if (key === 'stall') {
        if (stallBusiness?.getState?.()?.open) {
          player?.recallAllVehicles?.({ silent: true });
          npcSystem?.setAttractionPoint?.('player-stall', { active: false });
        }
      } else if (key === 'otherworld') {
        otherworld?.applyServerMode?.('force_off', { silent: false });
        hud?.setOtherworldState?.(otherworld.getState());
      } else if (key === 'shop') {
        hud?.closeO2OCouponsModal?.();
      } else if (key === 'leaderboard') {
        closeLeaderboardIfOpen();
      } else if (key === 'monorail') {
        monorail?.exitRide?.({ teleporting: false, silent: false });
      } else if (key === 'schools') {
        hud?.closeSchoolModal?.();
      } else if (key === 'o2o_coupons') {
        o2oModal?.close?.();
      }
    },
    onWorldDirectorUpdate: (wd, meta = null) =>
      applyWorldDirectorConfig(wd, {
        silent: true,
        fromBootstrap: Boolean(meta?.fromBootstrap),
        isVersionPoll: Boolean(meta?.isVersionPoll),
        mpConnected: Boolean(meta?.mpConnected),
      }),
    onFireworkShowChange: (fw, srvNow) => fireworkShow?.applyServerPayload?.(fw, srvNow),
    onFireworkCue: (cue) => fireworkShow?.triggerLiveCue?.(cue, player.enabled ? player.position : engine.camera.position),
    onAdsUpdate: (list) => cityAdScreens?.applyCampaigns?.(list),
    onMerchantsUpdate: (list) => o2oMerchants?.setMerchants?.(list),
    onLeaderboardInvalidated: (boardId) => {
      leaderboardClient?.invalidateBoard?.(boardId || 'all');
      if (isLeaderboardOpen()) leaderboardModal?.refresh?.();
    },
    onModalToggle: (open) => {
      if (open) {
        try {
          if (document.pointerLockElement && document.exitPointerLock) {
            document.exitPointerLock();
          }
        } catch {
          /* ignore */
        }
        player.setInputLocked?.(true);
      } else {
        const keepLocked = Boolean(
          firstPlayTutorial?.isOpen?.() ||
          hud?.isModalOpen?.() ||
          garageMenu?.isOpen ||
          o2oModal?.isOpen ||
          isLeaderboardOpen() ||
          isFriendsOpen() ||
          isAnyEconomyModalOpen() ||
          aerialDrone?.isActive?.() ||
          realEstate?.isTelescopeActive?.() ||
          basketball3D?.isActive?.() ||
          characterCreator?.isOpen ||
          authModal?.isOpen ||
          renameModal?.isOpen ||
          identity.cardOpen
        );
        player.setInputLocked?.(keepLocked);
      }
    },
  });
  mpClientRef = multiplayer;
  opsManager.bindMultiplayer(multiplayer);
  opsManager.syncUiRefs();
  {
    const bootOps = opsManager.getState?.();
    if (bootOps?.worldDirector) {
      applyWorldDirectorConfig(bootOps.worldDirector, { silent: true, fromBootstrap: true });
    }
    if (bootOps?.fireworkShow) fireworkShow?.applyServerPayload?.(bootOps.fireworkShow, bootOps.fireworkShow.serverNowMs);
    if (Array.isArray(bootOps?.ads) && bootOps.ads.length > 0) {
      cityAdScreens?.applyCampaigns?.(bootOps.ads);
    }
    if (Array.isArray(bootOps?.merchants) && bootOps.merchants.length > 0) {
      o2oMerchants?.setMerchants?.(bootOps.merchants);
    } else if (opsManager.isFeatureEnabled('o2o_coupons')) {
      void o2oMerchants?.fetchMerchants?.();
    }
  }

  remoteRide = createRemoteRideController({
    player,
    remotePlayers,
    multiplayer,
    collision,
    hud,
    multiplayerHud,
    sound,
    onCoopCruiseBonus: ({ hostId, bonusCoins = 25, bonusXp = 15 } = {}) => {
      progressStore?.addCoins?.(bonusCoins, 'coop_cruise');
      progressStore?.addXp?.(bonusXp, 'coop_cruise');
      const peer = hostId ? remotePlayers?.getPeer?.(hostId) : null;
      const uid = String(peer?.userId || hostId || '').trim();
      if (uid) progressStore?.addFriendIntimacy?.(uid, 6, 'coop_cruise');
    },
  });

  // 7j. Phase 1–4 深度消费与第二人生系统（统一 4 合 1 柳州生活中心：高定潮牌 / 柳州安居 / 萌宠伙伴 / 私家船坞 + 航拍无人机；全城排面统一由运营后台投放，前端仅保留全服接收渲染与抢红包）
  const onEconomyModalOpenChange = (open) => {
    if (open) {
      try {
        if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
      } catch {
        /* ignore */
      }
      player.setInputLocked?.(true);
    } else {
      player.setInputLocked?.(isAnyBlockingModalOpen());
    }
  };

  // Phase 1: 全城奇观与街头 3D 红包雨客户端接收渲染服务（后台投放后全服实时同步可见与可抢）
  citySpectacle = createCitySpectacleService({
    scene: engine.scene,
    player,
    camera: engine.camera,
    mapCtx,
    progressStore,
    authClient,
    multiplayer,
    fireworkShow,
    cityAdScreens,
    otherworld,
    cityPulse,
    hud,
    sound,
    leaderboardClient,
  });

  // Phase 2: 万象城 · 五星高定潮牌店（懒加载弹窗，复用主 WebGLRenderer）
  const loadFashionStoreModalModule = createSingleFlightLoader(() => import('./ui/FashionStoreModal.js'));
  let realFashionStoreModal = null;
  let fashionPendingTab = null;
  function ensureFashionStoreModal() {
    if (realFashionStoreModal) return Promise.resolve(realFashionStoreModal);
    return loadFashionStoreModalModule().then(({ createFashionStoreModal }) => {
      if (!realFashionStoreModal) {
        realFashionStoreModal = createFashionStoreModal({
          engine,
          player,
          hud,
          sound,
          progressStore,
          emoteWheel,
          onCosmeticsChange: (cosmetics) => {
            player.setAvatarCosmetics?.(cosmetics || progressStore?.getEquippedCosmetics?.());
            syncLocalCosmeticsToNet();
          },
          onPlayEmote: (emoteId) => {
            if (emoteId) player.playEmote?.(emoteId);
          },
          onOpenChange: onEconomyModalOpenChange,
        });
      }
      return realFashionStoreModal;
    });
  }
  fashionStoreModal = {
    get isOpen() {
      return Boolean(realFashionStoreModal?.isOpen);
    },
    open(initialTab = null) {
      if (isFirstPlayTutorialBlocking()) return false;
      if (realFashionStoreModal) return realFashionStoreModal.open(initialTab);
      fashionPendingTab = initialTab || 'outfits';
      void ensureFashionStoreModal().then((inst) => {
        const tab = fashionPendingTab;
        fashionPendingTab = null;
        if (tab !== null && !isFirstPlayTutorialBlocking()) inst.open(tab);
      }).catch((err) => {
        fashionPendingTab = null;
        console.warn('[网上柳州] 加载潮牌高定衣橱失败:', err);
        hud?.toast?.('潮牌店加载失败，请重试', 2400);
      });
      return true;
    },
    close() {
      fashionPendingTab = null;
      return realFashionStoreModal?.close?.() ?? false;
    },
    toggle(initialTab = null) {
      if (isFirstPlayTutorialBlocking()) {
        fashionPendingTab = null;
        return false;
      }
      if (realFashionStoreModal) return realFashionStoreModal.toggle(initialTab);
      if (fashionPendingTab !== null) {
        fashionPendingTab = null;
        return false;
      }
      return fashionStoreModal.open(initialTab);
    },
    refresh() {
      realFashionStoreModal?.refresh?.();
    },
    dispose() {
      fashionPendingTab = null;
      realFashionStoreModal?.dispose?.();
    },
  };

  // Phase 3: 柳州置业与全房产精装 + 3D 伴行萌宠 + 高空航拍无人机 + 懒加载安居弹窗
  realEstate = createRealEstateSystem({
    scene: engine.scene,
    engine,
    mapCtx,
    player,
    indoorManager,
    playerApartment,
    progressStore,
    authClient,
    multiplayer,
    worldClock,
    remotePlayers,
    sound,
    onToast: (msg, ms) => hud?.toast?.(msg, ms),
    onOpenRealEstateModal: (opts) => openRealEstateModal(opts),
    onOpenAquariumView: () => enterAquariumView(),
    onTriggerChampionFridge: () => interactChampionFridge(),
    onToggleVinyl: () => toggleApartmentVinyl(),
  });
  realEstate?.onChange?.((snap, reason) => {
    const evReason = typeof reason === 'string' ? reason : (typeof snap === 'string' ? snap : '');
    if (evReason === 'visit_enter' || evReason === 'visit_snapshot_synced' || evReason === 'visit_exit') {
      refreshApartmentIdCardFrame();
      if (evReason === 'visit_snapshot_synced' && aquariumViewActive) aquariumViewerUI?.update?.(aquariumContents());
      if (evReason === 'visit_exit') {
        syncApartmentDecor();
        syncApartmentAquarium();
      }
    }
    if (evReason === 'primary_property' || evReason === 'buy_property') {
      syncPrimaryHomeAcrossUi();
      if (evReason === 'primary_property') {
        multiplayer?.sendSaveNow?.();
      }
    }
    if (evReason === 'telescope_enter' || evReason === 'telescope_exit') {
      syncPlanarReflectionPause();
    }
  });
  syncPrimaryHomeAcrossUi();

  companionPets = createCompanionPetSystem({
    scene: engine.scene,
    engine,
    progressStore,
    collision,
    obstacleGrid,
    mapCtx,
    sound,
    onToast: (msg, ms) => hud?.toast?.(msg, ms),
  });
  companionPets?.setSniffTargetsProvider?.(() => {
    const out = [];
    const rpTargets = citySpectacle?.getActiveRedPacketTargets?.();
    if (Array.isArray(rpTargets)) {
      for (let i = 0; i < rpTargets.length; i++) out.push(rpTargets[i]);
    }
    return out;
  });

  aerialDrone = createAerialDroneSystem({
    scene: engine.scene,
    engine,
    player,
    indoorManager,
    progressStore,
    mapCtx,
    cityPulse,
    sound,
    onModeChange: (active) => {
      player.setCameraOverride?.(Boolean(active));
      player.setMovementLocked?.(Boolean(active));
      if (!active) {
        player.setInputLocked?.(isAnyBlockingModalOpen());
      }
      syncPlanarReflectionPause();
      const showPlayHud = !active && player.enabled && !titleStage.isActive;
      hud?.setVisible?.(showPlayHud);
      multiplayerHud?.setVisible?.(showPlayHud);
      day1Director?.setVisible?.(showPlayHud);
    },
    onShopOpenChange: onEconomyModalOpenChange,
    onPhotoSaved: () => {
      realEstate?.syncFromStore?.();
      day1Director?.notifyDronePhoto?.();
    },
    onToast: (msg, ms) => hud?.toast?.(msg, ms),
  });

  // 只在万象城室内注册可玩的篮筐，校园运动场保留原有建筑景观。
  basketball3D = createBasketball3DGame({
    engine,
    player,
    progressStore,
    multiplayer,
    leaderboardClient,
    sound,
    onOpenChange: (open) => {
      syncMinigameMovement();
      if (open) {
        try {
          if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
        } catch {
          /* ignore */
        }
        player.setInputLocked?.(true);
      } else {
        player.setInputLocked?.(isAnyBlockingModalOpen());
      }
    },
    onRoundComplete: () => day1Director?.notifyMinigamePlayed?.(),
  });
  arcadeHall = createArcadeHall({
    engine, player, multiplayer, indoorManager, hud, sound, worldClock, opsManager, progressStore,
    ringToss, basketball3D, obstacleGrid, collision, isAnyBlockingModalOpen,
    onBoardComplete: () => day1Director?.notifyMinigamePlayed?.(),
    syncPosition: () => multiplayer.sendMoveState(getLocalPlayerNetState(), true),
  });

  const loadRealEstateModalModule = createSingleFlightLoader(() => import('./ui/RealEstateModal.js'));
  let realRealEstateModal = null;
  let realEstatePendingOpts = null;
  function ensureRealEstateModal() {
    if (realRealEstateModal) return Promise.resolve(realRealEstateModal);
    return loadRealEstateModalModule().then(({ createRealEstateModal }) => {
      if (!realRealEstateModal) {
        realRealEstateModal = createRealEstateModal({
          engine,
          renderer: engine.renderer,
          progressStore,
          realEstateSystem: realEstate,
          companionPetSystem: companionPets,
          aerialDroneSystem: aerialDrone,
          sound,
          onOpenChange: onEconomyModalOpenChange,
          onOpenFriendsForInvite: () => openFriendsModal(),
          onOpenAerialDrone: () => handleDronePhotoAction(),
          onToast: (msg, ms) => hud?.toast?.(msg, ms),
        });
      }
      return realRealEstateModal;
    });
  }
  realEstateModal = {
    get isOpen() {
      return Boolean(realRealEstateModal?.isOpen);
    },
    open(opts = {}) {
      if (isFirstPlayTutorialBlocking()) return false;
      if (realRealEstateModal) return realRealEstateModal.open(opts);
      realEstatePendingOpts = opts || {};
      void ensureRealEstateModal().then((inst) => {
        const pending = realEstatePendingOpts;
        realEstatePendingOpts = null;
        if (pending && !isFirstPlayTutorialBlocking()) inst.open(pending);
      }).catch((err) => {
        realEstatePendingOpts = null;
        console.warn('[网上柳州] 加载安居与萌宠面板失败:', err);
        hud?.toast?.('安居中心加载失败，请重试', 2400);
      });
      return true;
    },
    close() {
      realEstatePendingOpts = null;
      return realRealEstateModal?.close?.() ?? false;
    },
    toggle(opts = {}) {
      if (isFirstPlayTutorialBlocking()) {
        realEstatePendingOpts = null;
        return false;
      }
      if (realRealEstateModal) return realRealEstateModal.toggle(opts);
      if (realEstatePendingOpts) {
        realEstatePendingOpts = null;
        return false;
      }
      return realEstateModal.open(opts);
    },
    render() {
      realRealEstateModal?.render?.();
    },
    dispose() {
      realEstatePendingOpts = null;
      realRealEstateModal?.dispose?.();
    },
  };

  // Phase 4: 百里柳江私家船坞 & 4 款水上载具 + 懒加载弹窗
  watercraft = createWatercraftSystem({
    scene: engine.scene,
    player,
    indoorManager,
    mapCtx,
    collision,
    obstacleGrid,
    progressStore,
    worldClock,
    fishingSystem: fishing,
    fireworkDirector: fireworkShow,
    mpClient: multiplayer,
    remotePlayers,
    leaderboardClient,
    getLuckBuffMult: getGlobalLuckMult,
    sound,
    hud,
    onOpenDockModal: (dock) => openBoatDockModal(dock),
    onInviteFriends: () => openFriendsModal(),
  });
  watercraft?.setRemotePlayers?.(remotePlayers);
  watercraft?.setLuckBuffProvider?.(getGlobalLuckMult);
  hud?.setWatercraft?.(watercraft);
  hud?.setBoatDockPois?.(watercraft.getMapPois?.() || []);

  // 原生移动端多点触控适配层（仅在主触控设备或 ?touch=1 时激活，桌面 0 监听 0 每帧 DOM 写入）
  // 手机轻量档：装配间隙让出主线程，避免安卓把长时间同步构建判为「无响应」
  if (bootMobileLite) await yieldIfNeeded();
  const touchControls = createTouchControls({
    player,
    sound,
    urlParams,
    onToast: (msg, ms) => hud?.toast?.(msg, ms),
    getInteractContext: () => {
      const primary = resolvePrimaryFAction();
      if (primary) {
        return {
          available: true,
          id: primary.id || '',
          key: primary.key || 'F',
          label: primary.label || '互动',
          execute: () => Boolean(primary.execute?.()),
        };
      }
      const busker = resolveNearbyBuskerTarget();
      if (busker) {
        return {
          available: true,
          id: 'busker-tip',
          key: 'O',
          label: `打赏 · ${busker.nick || busker.name || '艺人'}`,
          execute: () => Boolean(triggerNearbyBuskerTip()),
        };
      }
      return { available: false, id: '', key: 'F', label: '互动', execute: null };
    },
    onStartDriftChallenge: () => Boolean(missionManager?.startDriftChallenge?.()),
    getVehicleUtilityState: () => {
      const mode = player.mode;
      const vInfo = player.vehicleInfo || null;
      const curVid = player.activeVehicle || vInfo?.type || '';
      const handling = curVid ? player.getHandling?.(curVid) : null;
      const cs = player.carState;
      const bs = player.bikeState;
      const canStowMotocompo = Boolean(
        mode === 'ride' &&
          curVid === 'motocompo' &&
          cs?.deployed &&
          Math.hypot((bs?.x || 0) - (cs?.x || 0), (bs?.z || 0) - (cs?.z || 0)) < 4.8
      );
      return {
        canSwitchSeat: Boolean(mode === 'drive' && (vInfo?.maxSeats || 0) > 1),
        canDriftChallenge: Boolean(mode === 'drive' && handling?.canDrift),
        headlightsOn: Boolean(vInfo?.headlightsOn),
        hazardsOn: Boolean(vInfo?.hazardsOn),
        canStowMotocompo,
        isAE86: curVid === 'ae86',
        isAirborne: Boolean(mode === 'foot' && !player.grounded),
        isSprinting: Boolean(mode === 'foot' && player.grounded && (player.speed || 0) > 5.0),
        isCrouching: Boolean(player.crouching),
      };
    },
    onToggleMap: () => {
      if (isFirstPlayTutorialBlocking()) return false;
      const openNext = !hud?.isMapOpen?.();
      hud?.openWorldMap?.(openNext);
      return openNext;
    },
    onToggleView: () => {
      if (airship?.isRiding?.()) return Boolean(airship.toggleRideView?.());
      if (player.isViewLocked) return false;
      player.setView(player.view === 'first' ? 'third' : 'first');
      return true;
    },
    onToggleGarage: () => {
      if (isFirstPlayTutorialBlocking()) return false;
      if (emoteWheel?.isOpen) emoteWheel.close();
      if (o2oModal?.isOpen) o2oModal.close();
      closeLeaderboardIfOpen();
      closeFriendsIfOpen();
      closeAllEconomyModals();
      return garageMenu?.toggle?.();
    },
    onToggleEmote: () => {
      if (isFirstPlayTutorialBlocking()) return false;
      if (emoteWheel?.toggle) emoteWheel.toggle();
      return Boolean(emoteWheel?.isOpen);
    },
    getWatercraftState: () => {
      const st = watercraft?.getState?.() || null;
      return {
        piloting: Boolean(watercraft?.isPiloting?.()),
        riding: Boolean(watercraft?.isRiding?.()),
        walkableDeck: Boolean(st?.walkableDeck),
        autopilot: Boolean(st?.autopilot || watercraft?.isAutopilot?.()),
        guestBoarded: Boolean(st?.guestBoarded || watercraft?.isGuestBoarded?.()),
        disembark: () => watercraft?.disembark?.(),
      };
    },
    getAirshipState: () => airship?.getState?.() || null,
    getAirshipTimetable: () => airship?.getTimetable?.() || null,
    getAirshipRideState: () => airship?.getRideState?.() || null,
    getMonorailState: () => {
      if (airship?.isRiding?.()) {
        const arRide = airship.getRideState?.() || null;
        return {
          riding: true,
          docked: Boolean(arRide?.docked),
          airship: true,
          seatAction: '下艇',
          exit: () => Boolean(airship.triggerInteract?.(player.position)),
        };
      }
      const mrHud = monorail?.getHudState?.() || null;
      const mrSt = monorail?.getState?.() || null;
      const riding = Boolean(
        !maanshanScenic?.isActive?.() &&
          ((typeof mrHud?.mode === 'string' && mrHud.mode.startsWith('riding')) ||
            (typeof mrSt?.state === 'string' && mrSt.state.startsWith('riding')) ||
            mrHud?.riding ||
            (player.isExternalRiding && Boolean(mrHud?.visible && mrHud.mode !== 'platform')))
      );
      return {
        riding,
        docked: Boolean(mrHud?.docked),
        seatAction: mrSt?.seatId ? '起身' : riding && monorail?.getInteractPrompt?.(player.position)?.action === 'sit' ? '坐下' : '',
        exit: () => {
          if (monorail?.triggerInteract?.(player.position)) return true;
          return Boolean(monorail?.exitRide?.({ teleporting: false, silent: false }));
        },
      };
    },
    isBlocked: () =>
      Boolean(
        !bootReady ||
          !player.enabled ||
          player.isInputLocked ||
          player.photo ||
          titleStage?.isActive ||
          startMenu?.isVisible ||
          directorStudio?.isDroneActive ||
          aerialDrone?.isActive?.() ||
          hud?.isModalOpen?.() ||
          hud?.isHidden?.() ||
          garageMenu?.isOpen ||
          emoteWheel?.isOpen ||
          o2oModal?.isOpen ||
          characterCreator?.isOpen ||
          authModal?.isOpen ||
          renameModal?.isOpen ||
          firstPlayTutorial?.isOpen?.() ||
          idCardCutscene?.isPlaying ||
          Boolean(identity.cardOpen) ||
          isLeaderboardOpen() ||
          isFriendsOpen() ||
          isAnyEconomyModalOpen() ||
          opsManager.isAnyModalOpen() ||
          aquariumViewActive ||
          fishing?.isActive?.() ||
          fishing?.isTicketModalOpen?.() ||
          fishing?.isCodexOpen?.() ||
          ringToss?.isActive?.() ||
          streetGames?.isActive?.() ||
          basketball3D?.isActive?.() ||
          realEstate?.isTelescopeActive?.() ||
          maanshanScenic?.isActive?.() ||
          multiplayerHud?.isDrawerOpen?.() ||
          riverRush?.getState?.()?.phase === 'spectating' ||
          player.hasVisibleBlockingDialog?.()
      ),
  });
  hud?.setTouchControls?.(touchControls);
  player.setExternalUnstuckHandler?.(() => {
    if (watercraft?.isPiloting?.() || watercraft?.isRiding?.()) {
      return Boolean(watercraft.unstuckCurrentBoat?.());
    }
    return false;
  });

  const loadBoatDockModalModule = createSingleFlightLoader(() => import('./ui/BoatDockModal.js'));
  let realBoatDockModal = null;
  let boatDockPendingArg = undefined;
  function ensureBoatDockModal() {
    if (realBoatDockModal) return Promise.resolve(realBoatDockModal);
    return loadBoatDockModalModule().then(({ createBoatDockModal }) => {
      if (!realBoatDockModal) {
        realBoatDockModal = createBoatDockModal({
          engine,
          renderer: engine.renderer,
          watercraftSystem: watercraft,
          progressStore,
          sound,
          hud,
          onInviteFriends: () => openFriendsModal(),
          onClose: () => onEconomyModalOpenChange(false),
        });
      }
      return realBoatDockModal;
    });
  }
  boatDockModal = {
    isOpen() {
      return Boolean(realBoatDockModal?.isOpen?.());
    },
    open(dockOrId = null) {
      if (isFirstPlayTutorialBlocking()) return false;
      onEconomyModalOpenChange(true);
      if (realBoatDockModal) return realBoatDockModal.open(dockOrId);
      boatDockPendingArg = dockOrId;
      void ensureBoatDockModal().then((inst) => {
        const arg = boatDockPendingArg;
        boatDockPendingArg = undefined;
        if (arg !== undefined) {
          if (isFirstPlayTutorialBlocking()) {
            onEconomyModalOpenChange(false);
          } else {
            inst.open(arg);
          }
        }
      }).catch((err) => {
        boatDockPendingArg = undefined;
        onEconomyModalOpenChange(false);
        console.warn('[网上柳州] 加载百里柳江船坞面板失败:', err);
        hud?.toast?.('船坞面板加载失败，请重试', 2400);
      });
      return true;
    },
    close() {
      boatDockPendingArg = undefined;
      const r = realBoatDockModal?.close?.();
      onEconomyModalOpenChange(false);
      return r;
    },
    refresh() {
      realBoatDockModal?.refresh?.();
    },
    dispose() {
      boatDockPendingArg = undefined;
      realBoatDockModal?.dispose?.();
    },
  };

  // 统一 4 合 1「柳州生活中心 (B)」主弹窗（单飞锁）
  const loadLifestyleHubModalModule = createSingleFlightLoader(() => import('./ui/LifestyleHubModal.js'));
  const loadCityJournal = createSingleFlightLoader(async () => {
    const { journalHome } = await import('./ui/notebook/JournalHome.js');
    return journalHome({
      engine, player, hud, sound, progressStore, worldClock, missionManager, indoorManager,
      day1Director, speedTraps, ringToss, fishing, opsManager,
      garage:id=>garageMenu.open(id),
      invite:area=>openFriendsModal({walk:area}),
      openRanking: () => openLeaderboardModal(),
    });
  });
  let realLifestyleHubModal = null;
  let lifestyleHubPendingIntent = null;
  function ensureLifestyleHubModal() {
    if (realLifestyleHubModal) return Promise.resolve(realLifestyleHubModal);
    return loadLifestyleHubModalModule().then(({ createLifestyleHubModal }) => {
      if (!realLifestyleHubModal) {
        realLifestyleHubModal = createLifestyleHubModal({
          progressStore,
          sound,
          hud,
          loadNotes: loadCityJournal,
          loadFashionPanel: () => ensureFashionStoreModal(),
          loadRealEstatePanel: () => ensureRealEstateModal(),
          loadBoatDockPanel: () => ensureBoatDockModal(),
          onOpenChange: onEconomyModalOpenChange,
        });
      }
      return realLifestyleHubModal;
    });
  }
  lifestyleHubModal = {
    get isOpen() {
      return Boolean(realLifestyleHubModal?.isOpen);
    },
    get activeTab() {
      return realLifestyleHubModal?.activeTab ?? null;
    },
    open(tabId = null, subOpts = null) {
      if (isFirstPlayTutorialBlocking()) return false;
      if (realLifestyleHubModal) return realLifestyleHubModal.open(tabId, subOpts);
      lifestyleHubPendingIntent = { tabId, subOpts };
      void ensureLifestyleHubModal().then((inst) => {
        const pending = lifestyleHubPendingIntent;
        lifestyleHubPendingIntent = null;
        if (pending && !isFirstPlayTutorialBlocking()) inst.open(pending.tabId, pending.subOpts);
      }).catch((err) => {
        lifestyleHubPendingIntent = null;
        console.warn('[网上柳州] 加载柳州生活中心失败:', err);
        hud?.toast?.('柳州生活中心加载失败，请重试', 2400);
      });
      return true;
    },
    close() {
      lifestyleHubPendingIntent = null;
      return realLifestyleHubModal?.close?.() ?? false;
    },
    toggle(tabId = null, subOpts = null) {
      if (isFirstPlayTutorialBlocking()) {
        lifestyleHubPendingIntent = null;
        return false;
      }
      if (realLifestyleHubModal) return realLifestyleHubModal.toggle(tabId, subOpts);
      if (lifestyleHubPendingIntent) {
        lifestyleHubPendingIntent = null;
        return false;
      }
      return lifestyleHubModal.open(tabId, subOpts);
    },
    setTab(tabId, subOpts = null) {
      if (isFirstPlayTutorialBlocking()) return false;
      if (realLifestyleHubModal) return realLifestyleHubModal.setTab(tabId, subOpts);
      return lifestyleHubModal.open(tabId, subOpts);
    },
    refresh() {
      realLifestyleHubModal?.refresh?.();
    },
    dispose() {
      lifestyleHubPendingIntent = null;
      realLifestyleHubModal?.dispose?.();
    },
  };

  multiplayer.on('status', (st) => {
    if (!st.connected) previewWeatherRevision = null;
    multiplayerHud.setStatus(st);
  });
  multiplayer.on('welcome', (msg) => {
    remoteRide?.clearAll?.();
    remotePlayers.clear();
    yachtHostGuestCount = 0;
    watercraft?.setHostGuestCount?.(0);
    residentSession.cancel('yacht');
    multiplayerHud.setStatus(multiplayer.getStatus());
    multiplayerHud.setGuestMode?.(Boolean(msg?.self?.guest ?? !authClient.isLoggedIn()));
    multiplayer.sendStreetGame?.({ op: 'list' });
    syncLocalCosmeticsToNet();
    if (player.activeVehicle) syncLocalVehicleModsToNet(player.activeVehicle);
    void citySpectacle?.fetchStatus?.();
    void barSystem?.refreshFromServer?.();
    residentSession.welcome();
    const userId = msg?.self && !msg.self.guest ? msg.self.userId : null;
    const serverNow = Number(msg?.serverTime) || Date.now();
    if (
      userId &&
      !islandPreview &&
      !explicitLoginSession &&
      isFreshResumeState(msg.savedState, serverNow) &&
      restoredSavedForUserId !== userId
    ) {
      pendingSavedState = { userId, ...msg.savedState, _serverNow: serverNow };
      // 严禁把已经进入主宅床边醒来的玩家再强行瞬移回室外
      const alreadyInRoom = Boolean(indoorManager?.isIndoors?.());
      const savedIndoor = Boolean(
        findSavedIndoorProperty(
          Number(pendingSavedState.x),
          Number(pendingSavedState.y),
          Number(pendingSavedState.z)
        )
      );
      // 分段首帧期间控制器默认已启用。此时只暂存位置，交给 enterGame 恢复一次，
      // 以免在首帧先回到街上，又因存档已被消费而第二次被送回公寓。
      if ((autoStart || worldEntryReady) && player.enabled && !titleStage.isActive && (!alreadyInRoom || savedIndoor)) {
        applySavedWorldState(pendingSavedState);
      }
    }
  });
  multiplayer.on('join', (peersList) => {
    for (const p of peersList) {
      if (p && p.id && p.id !== multiplayer.getSelfId()) {
        remotePlayers.pushSnapshot(p.id, p);
      }
    }
  });
  multiplayer.on('state', (batch) => {
    if (!batch || !Array.isArray(batch.d)) return;
    const selfId = multiplayer.getSelfId();
    const { st, direct, d } = batch;
    for (const row of d) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const [id, x, y, z, yaw, spd, act, veh, f, wc, vy = 0] = row;
      if (!id || id === selfId) continue;
      const snap = { x, y, z, yaw, vy, spd, act, veh, f: f ?? 0, st, direct };
      if (row.length >= 10) snap.wc = wc || null;
      remotePlayers.pushSnapshot(id, snap);
    }
  });
  let yachtHostGuestCount = 0;
  function clearPendingYachtBoardTimer() {
    residentSession.cancel('yacht');
  }
  function requestBoardFriendYacht({ hostId = '', hostUserId = '', watercraftId = '' } = {}) {
    clearPendingYachtBoardTimer();
    const sent = multiplayer?.sendYachtBoard?.({ hostId, hostUserId, watercraftId });
    if (!sent) {
      hud?.toast?.('联机登船请求发送失败，请稍后重试', 2400);
      return { ok: false };
    }
    hud?.toast?.('正在连接好友游艇实时航位…', 1400);
    residentSession.schedule('yacht', 5500, () => {
      hud?.toast?.('登船响应超时，请稍后再试', 2400);
    });
    return { ok: true, pending: true };
  }

  multiplayer.on('peer_wc', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId()) {
      remotePlayers?.setPeerWatercraft?.(ev.id, ev.wc || null);
    }
  });
  multiplayer.on('peer_home', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId()) {
      remotePlayers?.setPeerHomeKey?.(ev.id, ev.homeKey || '');
    }
  });
  multiplayer.on('home_state_update', (ev) => {
    if (ev && ev.homeKey && ev.snapshot) {
      realEstate?.applyRemoteHomeStateUpdate?.(ev.homeKey, ev.snapshot);
    }
  });
  multiplayer.on('yacht_board_ok', (ev) => {
    clearPendingYachtBoardTimer();
    if (!ev || !ev.hostId || !ev.wc) return;
    if (remoteRide?.isRidingAsPassenger?.()) {
      remoteRide.leavePassengerRide({ notifyServer: true, teleporting: true, silent: true });
    }
    if (indoorManager?.isIndoors?.()) {
      indoorManager.exitZone({ skipTeleport: true });
      remotePlayers?.setIndoorsHidden?.(false);
    }
    if (ev.hostPeer && ev.hostId !== multiplayer.getSelfId()) {
      remotePlayers?.pushSnapshot?.(ev.hostId, ev.hostPeer);
    }
    if (ev.hostId !== multiplayer.getSelfId()) {
      remotePlayers?.setPeerWatercraft?.(ev.hostId, ev.wc);
    }
    const boarded = watercraft?.boardFriendYacht?.({
      hostId: ev.hostId,
      hostUserId: ev.hostUserId || '',
      hostNick: ev.hostNick || '柳州好友',
      wc: ev.wc,
      watercraftId: ev.wc?.id || 'party_yacht',
    });
    if (boarded) {
      sound.playTeleport?.();
      multiplayer?.sendMoveState?.(getLocalPlayerNetState(), true);
    }
  });
  multiplayer.on('yacht_board_denied', (ev) => {
    clearPendingYachtBoardTimer();
    hud?.toast?.(
      ev?.msg || '好友当前尚未在江面驾驶游艇（或已返坞停泊），请等好友启航后再登船！',
      2800
    );
  });
  multiplayer.on('yacht_ended', (ev) => {
    watercraft?.handleHostYachtEnded?.(ev?.hostId || '', ev?.reason || 'yacht_recalled');
  });
  multiplayer.on('yacht_guest_joined', (ev) => {
    yachtHostGuestCount = Math.max(0, Number(ev?.guestCount) || 0);
    watercraft?.setHostGuestCount?.(yachtHostGuestCount);
    const hasCarPassengers = (remoteRide?.getHostPassengers?.()?.length || 0) > 0;
    multiplayer?.setHighRateMove?.(yachtHostGuestCount > 0 || hasCarPassengers);
    sound.playUiClick?.();
    hud?.toast?.(`好友「${ev?.guestNick || '柳州好友'}」已登上你的游艇！当前同船 ${yachtHostGuestCount + 1} 人`, 2800);
  });
  multiplayer.on('yacht_guest_left', (ev) => {
    yachtHostGuestCount = Math.max(0, Number(ev?.guestCount) || 0);
    watercraft?.setHostGuestCount?.(yachtHostGuestCount);
    const hasCarPassengers = (remoteRide?.getHostPassengers?.()?.length || 0) > 0;
    multiplayer?.setHighRateMove?.(yachtHostGuestCount > 0 || hasCarPassengers);
    if (ev?.guestNick && ev?.reason !== 'yacht_recalled' && ev?.reason !== 'host_indoors') {
      hud?.toast?.(`好友「${ev.guestNick}」已离船上岸`, 2000);
    }
  });
  multiplayer.on('yacht_invite', (ev) => {
    const inv = ev?.invite || ev;
    if (!inv || typeof inv !== 'object') return;
    friendsModal?.receivePartyInvite?.({
      ...inv,
      mode: 'yacht',
      hostId: inv.hostId || '',
      fromUserId: inv.hostUserId || inv.hostId || '',
      fromNick: inv.hostNick || '柳州好友',
      boatId: inv.wcId || inv.boatId || 'party_yacht',
      targetName: inv.yachtName || '百里柳江派对游艇',
    });
    sound.playUiClick?.();
    hud?.toast?.(
      `好友「${inv.hostNick || '柳州好友'}」邀请你登上「${inv.yachtName || '派对游艇'}」（按 I 打开好友面板一键登船）`,
      4200
    );
  });
  multiplayer.on('leave', (ids) => {
    for (const id of ids) {
      remotePlayers.removePeer(id);
    }
  });
  multiplayer.on('profile', (p) => {
    if (p && p.id && p.id !== multiplayer.getSelfId()) {
      remotePlayers.updateProfile(p.id, p);
    }
  });
  multiplayer.on('emote', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId()) {
      remotePlayers.triggerEmote(ev.id, ev.emote);
    }
  });
  multiplayer.on('prop_fx', (ev) => {
    if (!ev || !ev.id || ev.id === multiplayer.getSelfId()) return;
    if (ev.kind === 'bball_shot') {
      if (arcadeHall?.key && !arcadeHall.focused) basketball3D?.handleRemoteShot?.(ev);
      return;
    }
    if (indoorManager?.isIndoors?.()) return;
    streetProps?.spawnRemotePropFx?.(ev);
    if (ev.kind === 'sparkler') {
      remotePlayers?.triggerRemoteSparkler?.(ev.id, 45);
    }
  });
  multiplayer.on('horn', (ev) => {
    if (!ev || !ev.id || ev.id === multiplayer.getSelfId() || indoorManager?.isIndoors?.()) return;
    const dist = Math.hypot((ev.x || 0) - player.position.x, (ev.z || 0) - player.position.z);
    if (dist <= 48) {
      const gainScale =
        typeof sound.computeDistanceAttenuation === 'function'
          ? sound.computeDistanceAttenuation(dist, 5, 48)
          : Math.max(0, 1 - dist / 48);
      sound.playRemoteHorn?.({
        isCar: Boolean(ev.isCar),
        gainScale,
        hornId: typeof ev.hornId === 'string' ? ev.hornId : 'stock',
      });
    }
  });
  multiplayer.on('player_cosmetics', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId() && ev.cosmetics !== undefined) {
      remotePlayers?.setPeerCosmetics?.(ev.id, ev.cosmetics || null);
    }
  });
  multiplayer.on('player_vehicle_mods', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId() && ev.vehicleMods !== undefined) {
      remotePlayers?.setPeerVehicleMods?.(ev.id, ev.vehicleId || '', ev.vehicleMods || {});
    }
  });
  // 萝卜洲 · 巴厘落日俱乐部 2.0（电音炸场 DJ 台 + 神龙套全岛排面 + 3D 摇骰盅吹牛局 + 火焰一口闷真实醉酒物理）
  barSystem = createBarExperienceSystem({
    engine,
    player,
    luobozhouSunsetBar,
    progressStore,
    authClient,
    multiplayer,
    remotePlayers,
    hud: hudProxy,
    sound,
    isGameplayBlocked: () =>
      Boolean(
        titleStage.isActive ||
        directorStudio?.isDroneActive ||
        indoorManager?.isIndoors?.() ||
        watercraft?.isRiding?.() ||
        monorail?.isRiding?.() ||
        airship?.isRiding?.() ||
        aerialDrone?.isActive?.() ||
        fishing?.isActive?.() ||
        ringToss?.isActive?.() ||
        streetGames?.isActive?.() ||
        basketball3D?.isActive?.() ||
        realEstate?.isTelescopeActive?.() ||
        hud?.isModalOpen?.() ||
        garageMenu?.isOpen ||
        o2oModal?.isOpen ||
        isLeaderboardOpen() ||
        isFriendsOpen() ||
        opsManager.isAnyModalOpen()
      ),
    onCloseOtherModals: (except) => closeOtherModalsBeforeEconomy(except),
    onModalOpenChange: (isOpen) => {
      player.setInputLocked?.(Boolean(isOpen) || isAnyBlockingModalOpen());
    },
  });
  poolClubs = createPoolClubs({ engine, collision, obstacleGrid, player, indoorManager, barSystem, hud: hudProxy });
  multiplayer.on('rest_taken', (event) => {
    const p = player.position;
    if (event.rail ? player.restPose !== REST_RAIL : !player.restPose || Math.hypot(p.x - event.x, p.z - event.z) > 0.34) return;
    player.externalRideApi?.leaveRest?.();
    hud?.toast?.('这里有人了，试试旁边的空位');
  });
  multiplayer.on('bar_drink', (ev) => barSystem?.handleWsBarDrink?.(ev));
  multiplayer.on('bar_toast', (ev) => barSystem?.handleWsBarToast?.(ev));
  multiplayer.on('bar_shenlong', (ev) => barSystem?.handleWsBarShenlong?.(ev));
  multiplayer.on('bar_shenlong_update', (ev) => barSystem?.handleWsBarShenlongUpdate?.(ev));
  multiplayer.on('bar_dj', (ev) => barSystem?.handleWsBarDj?.(ev));
  multiplayer.on('bar_banter', (ev) => barSystem?.handleWsBarBanter?.(ev));
  multiplayer.on('bar_dice_update', (ev) => barSystem?.handleWsBarDiceUpdate?.(ev));
  multiplayer.on('bar_dice_fx', (ev) => barSystem?.handleWsBarDiceFx?.(ev));
  void barSystem.refreshFromServer();
  multiplayer.on('party_invite', (ev) => {
    const inv = ev?.invite || ev;
    if (!inv || typeof inv !== 'object') return;
    friendsModal?.receivePartyInvite?.(inv);
    sound.playUiClick?.();
    const hostNick = String(inv.fromNick || inv.hostNick || '柳州好友').trim() || '柳州好友';
    const isYacht = inv.mode === 'yacht';
    hud?.toast?.(
      isYacht
        ? `好友「${hostNick}」邀请你登上百里柳江派对游艇（按 I 打开好友面板一键登船）`
        : `好友「${hostNick}」邀请你前往「${inv.propertyName || '私宅'}」做客开派对（按 I 赴约）`,
      4200
    );
  });
  multiplayer.on('plate_auction_update', (ev) => {
    if (ev?.plate) {
      realGarageMenu?.handleAuctionUpdate?.(ev.plate);
    }
  });
  multiplayer.on('parked_vehicles', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId()) {
      remotePlayers.setParkedVehicles(ev.id, ev.v);
    }
  });
  multiplayer.on('ride_req', (ev) => {
    if (!ev || !ev.reqId) return;
    const def = getVehicleDef(ev.vehId);
    multiplayerHud?.pushRideRequest?.({
      reqId: ev.reqId,
      fromId: ev.fromId,
      fromNick: ev.fromNick || '柳州市民',
      vehId: ev.vehId,
      vehName: def?.name || ev.vehId || '车辆',
      expiresInMs: ev.expiresInMs || 15000,
    });
  });
  multiplayer.on('ride_req_sent', (ev) => {
    const def = getVehicleDef(ev?.vehId);
    hud?.toast?.(`已向 ${ev?.hostNick || '车主'} 申请坐上${def?.name || '车辆'}，等待对方同意…`, 2800);
  });
  multiplayer.on('ride_denied', (ev) => {
    if (ev?.msg) hud?.toast?.(ev.msg, 2600);
  });
  multiplayer.on('ride_start', (ev) => {
    if (ev && ev.hostId && ev.vehId) {
      remoteRide?.startPassengerRide?.(ev);
    }
  });
  multiplayer.on('ride_end', (ev) => {
    const reasonText =
      ev?.reason === 'vehicle_recalled'
        ? '车主已收回车辆，你已安全下车'
        : ev?.reason === 'host_left' || ev?.reason === 'host_indoors'
          ? '车主已离开，你已安全下车'
          : ev?.reason === 'host_kicked'
            ? `${ev?.hostNick || '车主'} 请你下了车`
            : '已下车';
    remoteRide?.leavePassengerRide?.({ notifyServer: false, toast: reasonText });
  });
  multiplayer.on('ride_boarded', (ev) => {
    if (ev && ev.passengerId) {
      remoteRide?.onHostPassengerBoarded?.(ev);
    }
  });
  multiplayer.on('ride_unboarded', (ev) => {
    if (ev && ev.passengerId) {
      remoteRide?.onHostPassengerUnboarded?.(ev);
    }
  });
  multiplayer.on('ride_sync', (ev) => {
    if (ev && ev.id && ev.id !== multiplayer.getSelfId()) {
      remotePlayers.setPeerRiding(ev.id, ev.riding || null);
    }
  });
  multiplayer.on('chat', (msg) => {
    multiplayerHud.pushChat(msg);
    if (!msg.isSelf && msg.id) {
      remotePlayers.showChatBubble(msg.id, msg.text);
    }
  });
  multiplayer.on('interact', (ev) => {
    // 互动（打招呼 / 请嗦粉 / 点赞 / 鸣笛）仅保留 3D 头顶表情气泡与顶部轻提示，不进入文字聊天频道
    if (ev.fromId && ev.fromId !== multiplayer.getSelfId()) {
      remotePlayers.showInteractionBurst(ev.fromId, ev.kind);
    }
    if (ev.targetId && ev.targetId !== multiplayer.getSelfId()) {
      remotePlayers.showInteractionBurst(ev.targetId, ev.kind);
    }
    if (ev.isTargetSelf) {
      sound.playUiClick?.();
      if (ev.kind === 'noodle' || ev.kind === 'luosifen') {
        noodleBuffSec = Math.max(noodleBuffSec, 120);
        if (player.mode === 'foot' && player.grounded) {
          player.playEmote?.('happy') || player.playEmote?.('wave');
        }
        const fromPeer = ev.fromId ? remotePlayers?.getPeer?.(ev.fromId) : null;
        const fromUid = String(fromPeer?.userId || ev.fromId || '').trim();
        if (fromUid) progressStore?.addFriendIntimacy?.(fromUid, 12, 'noodle');
        hud?.toast?.(`${ev.fromNick} 请你嗦了一碗正宗螺蛳粉！获得 2 分钟元气加速 +10% 与好运 +12%`, 3600);
      } else {
        const label =
          ev.kind === 'like'
            ? `${ev.fromNick} 给你点了个赞`
            : ev.kind === 'honk'
              ? `${ev.fromNick} 向你鸣笛致意`
              : `${ev.fromNick} 向你挥手打招呼`;
        hud?.toast?.(label, 3000);
      }
    }
  });
  multiplayer.on('self_profile', (ev) => {
    if (!ev) return;
    if (ev.nick) {
      progressStore.setDisplayName(ev.nick, { cloudSync: false });
      refreshApartmentIdCardFrame();
    }
    if (ev.renameChances !== undefined || ev.reason) {
      authClient.applyServerUserPatch({
        renameChances: ev.renameChances,
        nameModerationReason: ev.reason,
      });
    }
    if (ev.forceRenameNotice) {
      hud?.toast?.('原昵称已被重置，系统赠送 1 次免费改名机会', 4200);
      if (Number(ev.renameChances || 0) > 0 && !titleStage.isActive && !renameModal?.isOpen) {
        openFreeRenameModal({ reason: ev.reason });
      }
    }
  });
  multiplayer.on('error', (err) => {
    if (err?.msg) hud?.toast?.(err.msg, 2800);
  });
  multiplayer.on('save_clamped', (ev) => {
    if (!ev || typeof ev !== 'object' || !ev.profile) return;
    const rev = Number.isFinite(Number(ev.saveRevision)) && Number(ev.saveRevision) > 0
      ? Math.floor(Number(ev.saveRevision))
      : null;
    if (typeof progressStore?.applyServerClampedProfile === 'function') {
      progressStore.applyServerClampedProfile(ev.profile, rev, ev.warning || '');
    } else {
      progressStore.hydrateFromServer(ev.profile, '', rev);
    }
    const nowMs = Date.now();
    if (nowMs - lastClampedToastAt > 4000) {
      lastClampedToastAt = nowMs;
      hud?.toast?.(ev.warning || '检测到异常资产或经验变动，已自动回正至服务端权威存档', 4200);
    }
  });
  multiplayer.onStreetGame?.((msg) => {
    if (!msg || msg.t !== 'sg') return;
    streetGames?.handleNetMessage?.(msg);
    const selfId = multiplayer.getSelfId();
    if (msg.op === 'buskers' && Array.isArray(msg.buskers)) {
      for (const b of msg.buskers) {
        if (b && b.id && b.id !== selfId) {
          remotePlayers?.setPeerBusking?.(b.id, true, b.style || 'folk');
        }
      }
    } else if (msg.op === 'busk_state' && msg.id && msg.id !== selfId) {
      remotePlayers?.setPeerBusking?.(msg.id, Boolean(msg.active), msg.style || 'folk');
    } else if (msg.op === 'tip' && msg.targetId && msg.targetId !== selfId && msg.fromId !== selfId) {
      remotePlayers?.showPeerTipEffect?.(msg.targetId, msg.fromName || '热心市民', msg.amount || 10);
    }
  });

  // 表情轮盘、载具召回/停放与车载鸣笛自动同步到多人联机
  player.on((ev, data) => {
    if (ev === 'emote' && data?.id) {
      multiplayer.sendEmote(data.id);
    } else if (ev === 'vehicle') {
      multiplayer.sendMoveState(getLocalPlayerNetState(), true);
      if (data?.id) syncLocalVehicleModsToNet(data.id);
    } else if (ev === 'horn') {
      const vehId = player.activeVehicle || '';
      const hornId = data?.hornId || (vehId ? progressStore?.getVehicleMods?.(vehId)?.horn : 'stock') || 'stock';
      multiplayer.sendHorn(player.mode === 'drive', hornId);
      livingTraffic?.onPlayerHorn?.(player.position.x, player.position.z, data?.heading);
      const near = remotePlayers.getNearestPeer(player.position.x, player.position.z, 14);
      if (near) multiplayer.sendInteract(near.id, 'honk');
    } else if (ev === 'nearMiss' && data) {
      const bonus = Math.max(5, Math.round(Number(data.bonusCoins) || 12));
      progressStore?.addCoins?.(bonus, 'traffic_near_miss');
      progressStore?.addXp?.(10, 'traffic_near_miss');
      sound?.playCoin?.() || sound?.playUiClick?.();
      hud?.toast?.(`${data.label || '极限擦身'} ×${data.combo || 1} · +¥${bonus} · 氮气 +22%`, 2100);
    } else if (ev === 'wheelieStreak' && data) {
      const bonus = Math.max(8, Math.round(Number(data.bonusCoins) || 16));
      progressStore?.addCoins?.(bonus, 'bike_wheelie_streak');
      progressStore?.addXp?.(12, 'bike_wheelie_streak');
      sound?.playCoin?.() || sound?.playUiClick?.();
      hud?.toast?.(`电驴翘头平衡 ${data.durationSec}s · +¥${bonus} · 氮气 +15%`, 2200);
    }
  });

  // 外观/成长进度变更实时推送给联机服务器与云端存盘
  progressStore.onChange((prof, meta) => {
    const reason = String(meta?.reason || '');
    const isServerHydrate =
      reason === 'hydrateFromServer' ||
      reason === 'staleRevisionSync' ||
      reason === 'serverClampedSync';
    if (isServerHydrate || reason === 'logout' || reason === 'infiniteCoins') {
      syncWindowDebugHandles();
    }
    if (isServerHydrate || reason === 'logout' || reason === 'ninebotMods') {
      player.applyNinebotMods?.(progressStore.getNinebotMods?.());
    }
    if (reason === 'serverClampedSync') {
      const curVeh = player.activeVehicle;
      if (curVeh && !progressStore.isUnlockAll?.() && !progressStore.isVehicleUnlocked?.(curVeh)) {
        player.recallAllVehicles?.({ silent: true });
      }
      realEstate?.syncFromStore?.();
      companionPets?.syncFromStore?.();
    }
    if (isServerHydrate || reason === 'logout' || reason === 'aquariumFish' || reason.startsWith('property:aquarium:') || reason === 'fishing') {
      syncApartmentAquarium();
    }
    if (isServerHydrate || reason === 'logout' || reason.startsWith('property:')) {
      syncPrimaryHomeAcrossUi();
    }
    if (isServerHydrate) {
      if (prof?.initialized && prof.avatarLook) {
        player.setAvatarLook?.(prof.avatarLook);
      }
      syncApartmentDecor();
      refreshApartmentIdCardFrame();
    }
    if (reason === 'identity' || reason === 'avatarLook' || reason === 'ninebotMods' || isServerHydrate) {
      multiplayer.sendProfile({
        nick: prof.name || authClient.getUser()?.username || '',
        avatar: prof.avatarLook,
        residentNo: authClient.getUser()?.residentNo || prof.idCard?.residentNo || '',
        gender: prof.gender,
        ninebotMods: progressStore.getNinebotMods?.() || null,
      });
    }
    if (
      isServerHydrate ||
      reason === 'cosmetics' ||
      reason === 'wardrobe' ||
      reason === 'pets' ||
      reason === 'drone' ||
      reason === 'watercraft' ||
      reason === 'identity'
    ) {
      if (isServerHydrate || reason === 'cosmetics' || reason === 'wardrobe' || reason === 'identity') {
        player.setAvatarCosmetics?.(progressStore?.getEquippedCosmetics?.());
      }
      syncLocalCosmeticsToNet();
    }
    if (
      isServerHydrate ||
      reason === 'vehicleMods' ||
      reason === 'plate' ||
      reason === 'stallUpgrade'
    ) {
      const vid = meta?.vehicleId || player.activeVehicle || '';
      if (vid) {
        player.applyVehicleMods?.(vid, progressStore?.getVehicleMods?.(vid), progressStore?.getStallLevel?.(vid));
        syncLocalVehicleModsToNet(vid);
      }
    }
    if (
      authClient.isLoggedIn() &&
      !progressStore?.isCloudSaveBlockedByUnlockAll?.() &&
      reason &&
      !isServerHydrate &&
      reason !== 'logout' &&
      reason !== 'unlockAll'
    ) {
      residentSession.schedule('position', 600, () => multiplayer.sendSaveNow());
    }
  });

  window.addEventListener('keydown', (e) => {
    if (!bootReady) return;
    const inTextInput = Boolean(e.target && (/input|textarea|select/i.test(e.target.tagName) || e.target.isContentEditable));
    if (aquariumViewActive && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        feedAquariumNow();
        return;
      }
      if (e.code === 'KeyL' && !e.repeat) {
        e.preventDefault();
        cycleAquariumLightNow();
        return;
      }
    }
    if (e.code === 'F2' && !e.repeat) {
      if (!directorStudio?.isCreatorMode) return;
      e.preventDefault();
      directorStudio.toggleDrone();
    } else if (trades && e.code === 'Digit5' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (trades.open()) e.preventDefault();
    } else if (trades && /^Digit[1-3]$/.test(e.code) && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey &&
        !e.altKey && player.mode === 'foot' && resolveStallServePrompt()?.ready) {
      e.preventDefault();
      stallBusiness?.serveOrder(Number(e.code.slice(-1)) - 1);
    } else if (e.code === 'KeyF' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const action = resolvePrimaryFAction();
      if (action && typeof action.execute === 'function') {
        e.preventDefault();
        action.execute();
      }
    } else if (
      e.code === 'KeyQ' &&
      !e.defaultPrevented &&
      !e.repeat &&
      !inTextInput &&
      !e.target?.isContentEditable &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      // 独立 [Q] 键摆摊手动上餐（步行专属，绝不与 [F] 钓鱼/申请上车/NPC 对话抢键）
      const servePrompt = resolveStallServePrompt();
      if (servePrompt) {
        e.preventDefault();
        stallBusiness?.handleServeInteract?.();
      }
    } else if (e.code === 'KeyJ' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // 独立 [J] 键抚摸伴行萌宠（仅步行且不在游艇/街头卖艺/小游戏/弹窗态时响应）
      const petPrompt = resolveCompanionPetPrompt();
      if (petPrompt && companionPets?.interactPet?.()) {
        e.preventDefault();
      }
    } else if (e.code === 'KeyP' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying || opsManager.isAnyModalOpen()) {
        // 认证/改名/捏脸/过场/运营弹窗期间忽略航拍无人机快捷键
      } else if (aerialDrone?.isActive?.()) {
        e.preventDefault();
        aerialDrone.exitAerialMode?.();
      } else if (aerialDrone?.isShopOpen?.()) {
        e.preventDefault();
        aerialDrone.closeDroneShopModal?.();
      } else if (
        player.enabled &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isModalOpen?.() &&
        !isAnyEconomyModalOpen() &&
        !o2oModal?.isOpen &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        handleDronePhotoAction();
      }
    } else if (e.code === 'KeyY' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // 独立 [Y] 键申请上车 / 申请搭车（顶部有同意邀请弹窗时由 MultiplayerHUD 优先拦截消费）
      if (
        !e.defaultPrevented &&
        !multiplayerHud?.hasPendingRideRequest?.() &&
        isWorldInteractContextClear() &&
        !indoorManager?.isIndoors?.() &&
        !maanshanScenic?.isActive?.() &&
        riverRush?.getState?.().phase === 'idle' &&
        !remoteRide?.isRidingAsPassenger?.() &&
        multiplayerHud?.hasNearbyRideTarget?.()
      ) {
        if (multiplayerHud.triggerRideRequest?.()) {
          e.preventDefault();
        }
      }
    } else if (e.code === 'KeyO' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // 独立 [O] 键打赏街头卖艺艺人（¥10 柳币，与 [G] 车外功能 100% 物理隔离）
      if (!e.defaultPrevented && triggerNearbyBuskerTip()) {
        e.preventDefault();
      }
    } else if (e.code === 'KeyB' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying || opsManager.hasNonMailModalOpen?.()) {
        // 认证/改名/捏脸/过场/强拦截运营弹窗期间忽略生活中心快捷键
      } else if (lifestyleHubModal?.isOpen) {
        e.preventDefault();
        lifestyleHubModal.close();
      } else if (
        player.enabled &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !o2oModal?.isOpen &&
        !barSystem?.isAnyModalOpen?.() &&
        !barSystem?.isDjActive?.() &&
        !aerialDrone?.isActive?.() &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        toggleLifestyleHubModal();
      }
    } else if (e.code === 'KeyK' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying || opsManager.hasNonMailModalOpen?.()) {
        // 认证/改名/捏脸/过场/强拦截运营弹窗期间忽略排行榜快捷键
      } else if (isLeaderboardOpen()) {
        e.preventDefault();
        leaderboardModal.close();
      } else if (
        player.enabled &&
        !player.photo &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aerialDrone?.isActive?.() &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !o2oModal?.isOpen &&
        !barSystem?.isAnyModalOpen?.() &&
        !barSystem?.isDjActive?.() &&
        !characterCreator?.isOpen &&
        !idCardCutscene?.isPlaying &&
        !authModal?.isOpen &&
        !renameModal?.isOpen &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        toggleLeaderboardModal();
      }
    } else if (e.code === 'KeyI' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying || opsManager.hasNonMailModalOpen?.()) {
        // 认证/改名/捏脸/过场/强拦截运营弹窗期间忽略好友快捷键
      } else if (isFriendsOpen()) {
        e.preventDefault();
        friendsModal.close();
      } else if (
        player.enabled &&
        !player.photo &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aerialDrone?.isActive?.() &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !o2oModal?.isOpen &&
        !barSystem?.isAnyModalOpen?.() &&
        !barSystem?.isDjActive?.() &&
        !characterCreator?.isOpen &&
        !idCardCutscene?.isPlaying &&
        !authModal?.isOpen &&
        !renameModal?.isOpen &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        toggleFriendsModal();
      }
    } else if (e.code === 'KeyN' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (multiplayerHud?.hasPendingRideRequest?.()) {
        // 存在好友上车申请弹窗时，KeyN 优先用于拒绝申请
      } else if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying || opsManager.hasNonMailModalOpen?.()) {
        // 认证/改名/捏脸/过场/强拦截运营弹窗期间忽略邮件快捷键
      } else if (opsManager.isMailModalOpen?.()) {
        e.preventDefault();
        opsManager.closeMailModal();
      } else if (
        player.enabled &&
        !player.photo &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aerialDrone?.isActive?.() &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !o2oModal?.isOpen &&
        !barSystem?.isAnyModalOpen?.() &&
        !barSystem?.isDjActive?.() &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        closeOtherModalsForOps();
        opsManager.openMailInbox();
      }
    } else if (e.code === 'KeyZ' && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const barSnap = barSystem?.getStateSnapshot?.();
      if (watercraft?.isActive?.()) {
        // 驾驶双层派对游艇时 KeyZ 留给游艇电台音乐
      } else if (barSystem?.isAnyModalOpen?.() || barSystem?.isDjActive?.() || barSnap?.onIsland || barSnap?.clubDanceActive) {
        // 萝卜洲落日俱乐部岛内/热舞/DJ台/骰盅弹窗期间，KeyZ 留给热舞与俱乐部交互，不冲突赞助弹窗
      } else if (authModal?.isOpen || renameModal?.isOpen || characterCreator?.isOpen || idCardCutscene?.isPlaying) {
        // 认证/改名/捏脸/过场期间忽略赞助快捷键
      } else if (opsManager.isSponsorModalOpen?.()) {
        e.preventDefault();
        opsManager.closeSponsorModal();
      } else if (
        player.enabled &&
        !player.photo &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !aerialDrone?.isActive?.() &&
        !aquariumViewActive &&
        !firstPlayTutorial?.isOpen?.() &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !ringToss?.isActive?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !o2oModal?.isOpen &&
        !identity.cardOpen
      ) {
        e.preventDefault();
        closeOtherModalsForOps();
        opsManager.openSponsorModal();
      }
    } else if (e.code === 'KeyO' && e.altKey && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey) {
      if (
        canControlWorldEnv() &&
        player.enabled &&
        !titleStage.isActive &&
        !directorStudio?.isDroneActive &&
        !idCardCutscene?.isPlaying &&
        !identity.cardOpen &&
        !o2oModal?.isOpen &&
        !opsManager.isAnyModalOpen() &&
        !hud?.isMenuOpen?.() &&
        !hud?.isMapOpen?.() &&
        !hud?.isPhotoPreviewOpen?.() &&
        !hud?.isSchoolModalOpen?.() &&
        !hud?.isRushSetupOpen?.() &&
        !hud?.isO2OCouponsOpen?.() &&
        !garageMenu?.isOpen &&
        !isLeaderboardOpen() &&
        !isFriendsOpen() &&
        !isAnyEconomyModalOpen() &&
        !aerialDrone?.isActive?.() &&
        !aquariumViewActive &&
        !fishing?.isActive?.() &&
        !fishing?.isTicketModalOpen?.() &&
        !fishing?.isCodexOpen?.() &&
        !streetGames?.isActive?.() &&
        !basketball3D?.isActive?.() &&
        !realEstate?.isTelescopeActive?.() &&
        !firstPlayTutorial?.isOpen?.() &&
        !authModal?.isOpen &&
        !characterCreator?.isOpen &&
        !emoteWheel?.isOpen
      ) {
        e.preventDefault();
        handleToggleOtherworld();
      }
    } else if (e.code === 'KeyY' && e.altKey && !e.repeat && !inTextInput && !e.ctrlKey && !e.metaKey) {
      if (authModal?.isOpen) return;
      if (multiplayerHud?.hasPendingRideRequest?.()) return;
      if (!canControlWorldEnv()) return;
      e.preventDefault();
      const w = handleCycleWeather();
      if (!w) return;
      sound.playUiClick?.();
      hud?.toast?.(w.syncedOnline ? `天气：${w.label}（全城已同步）` : `天气：${w.label}`);
    }
  });

  // 8. 逐帧更新：连续昼夜与天气、水面、喷泉、夜景、流式街景、天空、花瓣
  const statsEl = document.getElementById('dev-stats');
  let statsTimer = 0;
  let activeDevProfiler = null;
  let devSpeedMulOverride = 1.0;
  let mpNearbyTimer = 0;
  let wasIndoors = false;
  let lastBgmMood = null;
  let wasMonorailRiding = false;
  let wasNinebotMounted = false;
  let wasVehicleMounted = false;
  let lastEffectiveDiscreteTod = null;
  // 复用的逐帧 scratch 参数对象，避免 60Hz onTick 反复分配短命字面量
  const _otherworldOpts = { playerPos: null, cameraPos: null, isClayMode: false, gameplayActive: false };
  const _playerWeatherOpts = { rainIntensity: 0, wetness: 0, isIndoors: false };
  const _playerVehPos = { x: 0, z: 0 };
  const _trafficOpts = {
    onFoot: false,
    anchorPos: null,
    playerPos: null,
    playerVehiclePos: null,
    isClayMode: false,
    nightGlow: 0,
    rainIntensity: 0,
  };
  const _sightlineTargetPos = new THREE.Vector3();
  const _sightlineClearZone = { x: 0, z: 0, radius: 18, hidePeers: true };
  const _sightlineFilterOpts = {
    camPos: null,
    targetPos: _sightlineTargetPos,
    clearZone: null,
    staticZones: null,
  };
  const _remoteSightlineOpts = {
    camPos: null,
    targetPos: _sightlineTargetPos,
    clearZone: null,
    staticZones: null,
    hidePeersInZone: false,
  };

  let focusingGame = false;
  function resolveSightlineContext(focusFallback = null) {
    const focus = Boolean(arcadeHall?.focused || fishing?.isActive?.() || aquariumViewActive);
    if (focus !== focusingGame) {
      document.body.classList.toggle('lz-game-focus', focus);
      focusingGame = focus;
    }
    const isMinigameOrVenueActive = Boolean(
      aquariumViewActive || arcadeHall?.focused ||
      basketball3D?.isActive?.() ||
      ringToss?.isActive?.() ||
      fishing?.isActive?.() ||
      streetGames?.isActive?.() ||
      (riverRush?.isActive?.() && riverRush?.getState?.()?.phase !== 'idle') ||
      watercraft?.isBoarding?.() ||
      watercraft?.isGuestBoarded?.()
    );
    const hidePeersInZone = Boolean(
      aquariumViewActive || arcadeHall?.focused ||
      basketball3D?.isActive?.() ||
      ringToss?.isActive?.() ||
      fishing?.isActive?.() ||
      streetGames?.isActive?.()
    );

    let activeAnchor = null;
    if (arcadeHall?.focused) {
      activeAnchor = arcadeHall.sightline;
    } else if (ringToss?.isActive?.()) {
      activeAnchor = ringToss.getSightlineAnchor?.() || null;
    } else if (basketball3D?.isActive?.()) {
      activeAnchor = basketball3D.getSightlineAnchor?.() || null;
    } else if (fishing?.isActive?.()) {
      activeAnchor = fishing.getSightlineAnchor?.() || null;
    } else if (streetGames?.isActive?.()) {
      activeAnchor = streetGames.getSightlineAnchor?.() || null;
    }

    let activeMiniGameZone = null;
    if (isMinigameOrVenueActive) {
      if (activeAnchor && Number.isFinite(activeAnchor.x) && Number.isFinite(activeAnchor.z)) {
        _sightlineClearZone.x = activeAnchor.x;
        _sightlineClearZone.z = activeAnchor.z;
        _sightlineClearZone.radius = Number.isFinite(activeAnchor.radius) ? activeAnchor.radius : 18;
      } else if (player.position) {
        _sightlineClearZone.x = player.position.x;
        _sightlineClearZone.z = player.position.z;
        _sightlineClearZone.radius = 18;
      }
      _sightlineClearZone.hidePeers = hidePeersInZone;
      activeMiniGameZone = _sightlineClearZone;
    }

    let targetOverride = null;
    if (
      activeAnchor &&
      Number.isFinite(activeAnchor.targetX) &&
      Number.isFinite(activeAnchor.targetY) &&
      Number.isFinite(activeAnchor.targetZ)
    ) {
      _sightlineTargetPos.set(activeAnchor.targetX, activeAnchor.targetY, activeAnchor.targetZ);
      targetOverride = _sightlineTargetPos;
    } else if (player.enabled && player.position) {
      _sightlineTargetPos.set(player.position.x, player.position.y + 1.35, player.position.z);
    } else if (focusFallback) {
      _sightlineTargetPos.copy(focusFallback);
    } else {
      _sightlineTargetPos.copy(engine.controls.target);
    }

    const staticZones = venueProtection.getZones();
    _sightlineFilterOpts.camPos = engine.camera.position;
    _sightlineFilterOpts.targetPos = _sightlineTargetPos;
    _sightlineFilterOpts.clearZone = activeMiniGameZone;
    _sightlineFilterOpts.staticZones = staticZones;

    _remoteSightlineOpts.camPos = engine.camera.position;
    _remoteSightlineOpts.targetPos = _sightlineTargetPos;
    _remoteSightlineOpts.clearZone = activeMiniGameZone;
    _remoteSightlineOpts.staticZones = staticZones;
    _remoteSightlineOpts.hidePeersInZone = hidePeersInZone;

    return { activeMiniGameZone, targetOverride };
  }
  const _ambientSoundOpts = { mode: 'ambient', pos: null, speed: 0 };
  const _waterUpdateOpts = {
    sunDir: null,
    timeOfDay: 'day',
    atmosphere: null,
    fogColor: null,
    fogNear: undefined,
    fogFar: undefined,
  };
  const _roadNavOpts = { isIndoors: false };
  const _npcVehiclePos = { x: 0, z: 0 };
  let lastStallAttractionSig = '';
  const _npcUpdateOpts = {
    isIndoors: false,
    timeOfDay: 'day',
    weatherId: 'clear',
    hour: 12,
    isOtherworld: false,
    isPhotoMode: false,
    cameraPos: null,
    rainIntensity: 0,
    isDriving: false,
    playerMode: 'foot',
    vehicleId: null,
    playerVehicleId: null,
    isVehicleParked: false,
    vehiclePos: _npcVehiclePos,
    playerUmbrella: false,
    vehicleOBB: null,
    playerSpeed: 0,
    playerHeading: 0,
  };
  const _riverRushOpts = { timeOfDay: 'day', nightGlow: 0 };
  const _watercraftUpdateOpts = { timeOfDay: 'day', nightMix: 0, isNight: false };
  const _remoteWeatherOpts = { rainIntensity: 0, isNight: false, nightFactor: 0 };
  const _EMPTY_PARKED_LIST = Object.freeze([]);
  let _cachedParkedSig = '';
  let _cachedParkedList = _EMPTY_PARKED_LIST;
  function getCachedDeployedParkedVehicles() {
    const cs = player.carState;
    const bs = player.bikeState;
    const carDep = Boolean(cs?.deployed && player.mode !== 'drive');
    const bikeDep = Boolean(bs?.deployed && player.mode !== 'ride');
    if (!carDep && !bikeDep) {
      _cachedParkedSig = '';
      _cachedParkedList = _EMPTY_PARKED_LIST;
      return _EMPTY_PARKED_LIST;
    }
    const sig = `${carDep ? `${player.activeVehicle || ''}:${Math.round((cs.x || 0) * 10)}:${Math.round((cs.z || 0) * 10)}:${cs.headlightsOn ? 1 : 0}:${cs.hazardsOn ? 1 : 0}` : ''}|${bikeDep ? `${player.activeBikeId || ''}:${Math.round((bs.x || 0) * 10)}:${Math.round((bs.z || 0) * 10)}:${bs.headlightsOn ? 1 : 0}:${bs.hazardsOn ? 1 : 0}` : ''}`;
    if (sig === _cachedParkedSig) return _cachedParkedList;
    _cachedParkedSig = sig;
    _cachedParkedList = player.getDeployedParkedVehicles?.() || _EMPTY_PARKED_LIST;
    return _cachedParkedList;
  }

  snowSystem = createSnowSystem({
    engine, mapCtx, worldClock, indoorManager, cityLights, monorail, sound, perfManager,
  });

  // 跨 3 个故障隔离 onTick 回调共享的零分配帧状态
  const _tickFrame = {
    atmo: null,
    weather: null,
    isClayMode: false,
    effectiveAtmo: null,
    effectiveNightGlow: 0,
    effectiveCityGlow: 0,
    effectiveDiscreteTod: 'day',
    isIndoors: false,
    focusPos: null,
    remotePlayersUpdated: false,
    monorailUpdated: false,
    watercraftUpdated: false,
    luobozhouUpdated: false,
  };

  // onTick 1/3：核心玩家、输入锁、物理碰撞、昼夜天气基准与性能裁剪（与世界/小游戏故障隔离）
  engine.onTick((dt, elapsed) => {
    const o2oOpenNow = Boolean(o2oModal?.isOpen);
    if (o2oOpenNow !== wasO2OModalOpen) {
      wasO2OModalOpen = o2oOpenNow;
      if (!o2oOpenNow) {
        const keepLocked = Boolean(
          firstPlayTutorial?.isOpen?.() ||
          hud?.isModalOpen?.() ||
          garageMenu?.isOpen ||
          opsManager.isAnyModalOpen() ||
          isLeaderboardOpen() ||
          isFriendsOpen() ||
          isAnyEconomyModalOpen() ||
          aerialDrone?.isActive?.() ||
          realEstate?.isTelescopeActive?.() ||
          basketball3D?.isActive?.() ||
          characterCreator?.isOpen ||
          authModal?.isOpen ||
          renameModal?.isOpen ||
          identity.cardOpen
        );
        player.setInputLocked?.(keepLocked);
      }
    }
    const _prof = activeDevProfiler;
    let _pt = _prof ? performance.now() : 0;
    const atmo = worldClock.update(dt, engine.camera.position);
    const weather = worldClock.getWeather();
    if (_prof) { _prof.record('worldClock', performance.now() - _pt); _pt = performance.now(); }
    const isClayMode = engine.materials.mode === 'clay';
    _otherworldOpts.playerPos = player.enabled ? player.position : engine.camera.position;
    _otherworldOpts.cameraPos = engine.camera.position;
    _otherworldOpts.isClayMode = isClayMode;
    _otherworldOpts.gameplayActive = Boolean(
      opsManager.isFeatureEnabled('otherworld') &&
      player.enabled &&
      !titleStage.isActive &&
      !directorStudio?.isDroneActive
    );
    otherworld.update(dt, elapsed, _otherworldOpts);
    if (_prof) _prof.record('otherworld', performance.now() - _pt);
    const effectiveAtmo = isClayMode ? atmo : otherworld.blendAtmosphere(atmo);
    const effectiveNightGlow = Math.max(atmo.nightGlow || 0, isClayMode ? 0 : otherworld.getMix());
    const stormWarmGlow = isClayMode ? 0 : (effectiveAtmo.stormWarmGlow ?? atmo.stormWarmGlow ?? 0);
    const effectiveCityGlow = Math.max(effectiveNightGlow, stormWarmGlow);
    const effectiveDiscreteTod = effectiveAtmo.discreteTod || engine.getTimeOfDay();
    if (worldClock.rainMesh) {
      worldClock.rainMesh.visible = !isClayMode;
    }
    if (!isClayMode) {
      engine.applyContinuousAtmosphere(effectiveAtmo);
      skyLayer.userData.setAtmosphere(effectiveAtmo);
      proceduralBuildings.userData?.setAtmosphere?.(effectiveAtmo);
      apt?.setTimeOfDay?.(effectiveAtmo.nightGlow);
      realEstate?.setTimeOfDay?.(effectiveAtmo.nightGlow);
      engine.setRainWetness(effectiveAtmo.wetness);
      if (effectiveDiscreteTod !== lastEffectiveDiscreteTod) {
        lastEffectiveDiscreteTod = effectiveDiscreteTod;
        applyTimeOfDayToLayers(effectiveDiscreteTod);
      }
    }
    const isIndoors = Boolean(indoorManager?.isFirstPersonLocked?.());
    _playerWeatherOpts.rainIntensity = weather.rainIntensity;
    _playerWeatherOpts.wetness = weather.wetness;
    const pWeather=player.position;
    _playerWeatherOpts.isIndoors = isIndoors||underLiudongRoof(pWeather.x,pWeather.y,pWeather.z);
    player.setWeatherState?.(_playerWeatherOpts);
    const isSheltered = Boolean(player.isSheltered?.());
    worldClock.setSheltered?.(isSheltered);
    sound.setSheltered?.(isSheltered || isIndoors);
    sound.setWeather(weather.id, weather.rainIntensity);
    player.setWeatherGrip?.(weather.gripMultiplier);
    apt?.setRainIntensity?.(weather.rainIntensity);

    {
      const _tObs = _prof ? performance.now() : 0;
      const ridingRailOrShuttle = Boolean(monorail?.isRiding?.() || airship?.isRiding?.() || luobozhouSunsetBar?.isRidingShuttle?.());
      const ridingWatercraft = Boolean(watercraft?.isRiding?.());
      const highSpeedDriving =
        player.enabled && (player.mode === 'drive' || player.mode === 'ride') && player.speed > 6;
      if (ridingRailOrShuttle) {
        // 乘坐高架云轨或百里柳江游艇滑行时仅分配极轻预算，避免每帧 3ms 地面障碍栅格光栅化引发航行微卡顿
        const pp = player.enabled ? player.position : engine.camera.position;
        obstacleGrid.work(0.6, pp.x, pp.z);
      } else if (ridingWatercraft) {
        // 驾驶百里柳江快艇/派对游艇时沿航向前瞻 45m 预热并将栅格预算控在 1.0ms，杜绝江面高速行驶掉帧
        const pp = player.enabled ? player.position : engine.camera.position;
        const yaw = Number.isFinite(player.facingYaw) ? player.facingYaw : 0;
        obstacleGrid.work(1.0, pp.x + Math.sin(yaw) * 45, pp.z + Math.cos(yaw) * 45);
      } else if (highSpeedDriving) {
        const st = player.mode === 'drive' ? player.carState : player.bikeState;
        const lookAhead = Math.min(42, st.speed * 1.5);
        const wx = st.x + Math.sin(st.heading) * lookAhead;
        const wz = st.z + Math.cos(st.heading) * lookAhead;
        // 高速驾驶时沿速度方向前瞻 1.5s 预热，并将单帧障碍栅格预算降为 1.2ms 防主线程卡顿
        obstacleGrid.work(1.2, wx, wz);
      } else {
        const pp = player.enabled ? player.position : engine.camera.position;
        // 自由航拍时仍在玩家身边更新居民。保留他们脚下的碰撞块，避免镜头每动 32m 就淘汰、同步重建一次。
        obstacleGrid.work(3, pp.x, pp.z, player.enabled ? null : player.position);
      }
      if (_prof) _prof.record('obstacleGrid', performance.now() - _tObs);
    }
    syncStreetObstacles();

    if (fridgeBuffSec > 0) fridgeBuffSec = Math.max(0, fridgeBuffSec - dt);
    if (noodleBuffSec > 0) noodleBuffSec = Math.max(0, noodleBuffSec - dt);
    const activeBuffs = streetProps.getActiveBuffs?.();
    const propMul = activeBuffs && activeBuffs.speedBoostSec > 0 ? 1.25 : 1.0;
    const rushMul = riverRush?.getSpeedMultiplier?.() || 1.0;
    const fridgeMul = fridgeBuffSec > 0 ? 1.18 : 1.0;
    const teaMul = maanshanScenic?.getActiveTeaBuff?.()?.speedMult || 1.0;
    const homeMul = realEstate?.getActiveHomeBuff?.()?.speedMult || 1.0;
    const noodleMul = noodleBuffSec > 0 ? 1.1 : 1.0;
    const baseSpeedMul = Math.max(propMul, rushMul, fridgeMul, teaMul, homeMul, noodleMul);
    player.setSpeedMultiplier?.(devSpeedMulOverride > 1.001 ? baseSpeedMul * devSpeedMulOverride : baseSpeedMul);

    let remotePlayersUpdated = false;
    let monorailUpdated = false;
    let airshipUpdated = false;
    let watercraftUpdated = false;
    let luobozhouUpdated = false;
    if (directorStudio?.isDroneActive) {
      directorStudio.update(dt);
      _ambientSoundOpts.pos = engine.camera.position;
      sound.update(dt, _ambientSoundOpts);
    } else if (titleStage.isActive) {
      titleStage.update(dt, elapsed);
      _ambientSoundOpts.pos = engine.camera.position;
      sound.update(dt, _ambientSoundOpts);
    } else if (player.enabled) {
      if (titleStage.isVeilActive) titleStage.updateVeilRelease(dt);
      syncMinigameMovement();
      // 顺风车乘客同乘态 / 游艇同船态：先推进远端房主车辆与游艇位姿到当前帧，再更新本地玩家与相机，消除 1 帧车-人-镜撕裂
      if (remoteRide?.isRidingAsPassenger?.() || watercraft?.isGuestBoarded?.()) {
        remotePlayers?.update?.(dt, player.position, engine.camera);
        remotePlayersUpdated = true;
      }
      // 龙城云轨：先推进列车/车门/动态 OBB 到当前帧，再运行 player.update(dt)，彻底消除 1 帧车-人-镜撕裂与碰撞滞后
      const _tMr = _prof ? performance.now() : 0;
      monorail?.update?.(dt, elapsed, effectiveCityGlow, engine.camera.position);
      monorailUpdated = true;
      if (_prof) _prof.record('monorail', performance.now() - _tMr);
      const _tAs = _prof ? performance.now() : 0;
      airship?.update?.(dt, elapsed, effectiveCityGlow, engine.camera.position);
      airshipUpdated = true;
      if (_prof) _prof.record('airship', performance.now() - _tAs);
      // 百里柳江水上载具/派对游艇：先推进巡航船体位姿与动态 OBB 到当前帧，再运行 player.update(dt)，实现船长巡航甲板自由行走 0 帧延迟/0 抖动
      const _tWc = _prof ? performance.now() : 0;
      _watercraftUpdateOpts.timeOfDay = effectiveDiscreteTod || 'day';
      _watercraftUpdateOpts.nightMix = isClayMode ? 0 : (effectiveNightGlow || 0);
      _watercraftUpdateOpts.isNight = !isClayMode && (effectiveNightGlow || 0) > 0.32;
      watercraft?.update?.(dt, _watercraftUpdateOpts);
      watercraftUpdated = true;
      if (_prof) _prof.record('watercraft', performance.now() - _tWc);
      // 萝卜洲跨江双艘落日游艇：先推进游艇位姿与动态 OBB 到当前帧，再运行 player.update(dt)，彻底消除 1 帧船-人-镜撕裂与顿挫
      const _tLbz = _prof ? performance.now() : 0;
      luobozhouSunsetBar?.setClayMode?.(isClayMode);
      luobozhouSunsetBar?.update?.(dt, elapsed, effectiveNightGlow, engine.camera.position);
      luobozhouUpdated = true;
      if (_prof) _prof.record('luobozhou', performance.now() - _tLbz);
      const _tPl = _prof ? performance.now() : 0;
      player.update(dt);
      if (_prof) _prof.record('player', performance.now() - _tPl);
      aerialDrone?.update?.(dt, {
        position: player.position,
        yaw: player.facingYaw || 0,
        isIndoors: Boolean(indoorManager?.isIndoors?.()),
        isDriving: player.mode === 'drive',
      });
      collision.updateGates(player.position, dt);
    } else if (titleStage.isVeilActive) {
      titleStage.updateVeilRelease(dt);
    }

    const focusPos = directorStudio?.isDroneActive
      ? engine.controls.target
      : titleStage.isActive
        ? titleStage.focusTarget || engine.controls.target
        : engine.controls.target;
    const _tPm = _prof ? performance.now() : 0;
    engine.setShadowFocus(focusPos);
    perfManager.update(dt, focusPos, engine.camera);
    if (_prof) _prof.record('perfManager', performance.now() - _tPm);

    _tickFrame.atmo = atmo;
    _tickFrame.weather = weather;
    _tickFrame.isClayMode = isClayMode;
    _tickFrame.effectiveAtmo = effectiveAtmo;
    _tickFrame.effectiveNightGlow = effectiveNightGlow;
    _tickFrame.effectiveCityGlow = effectiveCityGlow;
    _tickFrame.effectiveDiscreteTod = effectiveDiscreteTod;
    _tickFrame.isIndoors = Boolean(indoorManager?.isIndoors?.());
    _tickFrame.focusPos = focusPos;
    _tickFrame.remotePlayersUpdated = remotePlayersUpdated;
    _tickFrame.monorailUpdated = monorailUpdated;
    _tickFrame.airshipUpdated = airshipUpdated;
    _tickFrame.watercraftUpdated = watercraftUpdated;
    _tickFrame.luobozhouUpdated = luobozhouUpdated;
  });

  // onTick 2/3：城市世界、云轨校园、活体车流、NPC、水面天空花海与灯光裁剪（独立故障隔离）
  engine.onTick((dt, elapsed) => {
    const atmo = _tickFrame.atmo;
    const weather = _tickFrame.weather || worldClock.getWeather();
    const isClayMode = _tickFrame.isClayMode;
    const effectiveAtmo = _tickFrame.effectiveAtmo || atmo;
    const effectiveNightGlow = _tickFrame.effectiveNightGlow;
    const effectiveCityGlow = _tickFrame.effectiveCityGlow;
    const timeOfDay = _tickFrame.effectiveDiscreteTod || engine.getTimeOfDay();
    const focusPos = _tickFrame.focusPos || engine.controls.target;
    const curIndoors = _tickFrame.isIndoors;

    updateAnimeFoliageWind?.(elapsed);
    goldenAxis?.update?.(dt, elapsed, effectiveCityGlow);
    let playerVehiclePos = null;
    if ((player.mode === 'drive' || player.carState?.deployed) && player.carState) {
      _playerVehPos.x = player.carState.x;
      _playerVehPos.z = player.carState.z;
      playerVehiclePos = _playerVehPos;
    } else if ((player.mode === 'ride' || player.bikeState?.deployed) && player.bikeState) {
      _playerVehPos.x = player.bikeState.x;
      _playerVehPos.z = player.bikeState.z;
      playerVehiclePos = _playerVehPos;
    }
    // 摊位净空保护 + 视线防遮挡：先为活体车流和本地车提供本帧基准上下文，onTick 3/3 小游戏相机更新完毕后还会最终终审一次
    const sl2 = resolveSightlineContext(focusPos);
    livingTraffic?.setSightlineFilter?.(_sightlineFilterOpts);
    player?.setSightlineClearZone?.(sl2.activeMiniGameZone, sl2.targetOverride);
    remotePlayers?.setSightlineFilter?.(_remoteSightlineOpts);
    venueMarkings?.setClayMode?.(isClayMode);

    const _prof2 = activeDevProfiler;
    let _p2t = _prof2 ? performance.now() : 0;
    _trafficOpts.anchorPos = player.enabled ? player.position : engine.camera.position;
    _trafficOpts.cameraPos = engine.camera.position;
    _trafficOpts.playerPos = player.enabled ? player.position : null;
    _trafficOpts.playerVehiclePos = playerVehiclePos;
    _trafficOpts.onFoot = player.enabled && player.mode === 'foot' && !curIndoors && !monorail?.isRiding?.() && !airship?.isRiding?.();
    _trafficOpts.isClayMode = isClayMode;
    livingDistricts.update(engine.camera.position,perfManager.getTier()==='mobile');
    _trafficOpts.hour = worldClock.getTimeHours();
    updateStreetClock(engine.materials, _trafficOpts.hour, elapsed, weather.rainIntensity);
    notebook.update(dt,elapsed,!curIndoors && !isClayMode && !otherworld.isEnabled() && !titleStage.isActive,remotePlayers);
    _trafficOpts.nightGlow = effectiveCityGlow;
    _trafficOpts.rainIntensity = isClayMode ? 0 : weather.rainIntensity;
    livingTraffic?.update?.(dt, elapsed, _trafficOpts);
    if (_prof2) { _prof2.record('livingTraffic', performance.now() - _p2t); _p2t = performance.now(); }

    if (!_tickFrame.monorailUpdated) {
      monorail?.update?.(dt, elapsed, effectiveCityGlow, engine.camera.position);
    }
    if (!_tickFrame.airshipUpdated) {
      airship?.update?.(dt, elapsed, effectiveCityGlow, engine.camera.position);
    }
    schools?.update?.(dt, effectiveCityGlow, engine.camera.position);
    mixc?.update?.(dt, effectiveCityGlow);
    liuZongyuanStatue?.update?.(dt, effectiveNightGlow);
    orientalPearlTower?.update?.(dt, effectiveNightGlow);
    if (!_tickFrame.luobozhouUpdated) {
      luobozhouSunsetBar?.setClayMode?.(isClayMode);
      luobozhouSunsetBar?.update?.(dt, elapsed, effectiveNightGlow, engine.camera.position);
    }
    poolClubs?.update(engine.camera.position, effectiveNightGlow, isClayMode);
    barSystem?.update?.(dt, elapsed);
    if (_prof2) { _prof2.record('landmarks+schools', performance.now() - _p2t); _p2t = performance.now(); }

    const sunDir = engine.getSunDirection(_tmpSunDir);
    _waterUpdateOpts.sunDir = sunDir;
    _waterUpdateOpts.timeOfDay = timeOfDay;
    _waterUpdateOpts.atmosphere = effectiveAtmo;
    _waterUpdateOpts.fogColor = engine.scene.fog ? engine.scene.fog.color : null;
    _waterUpdateOpts.fogNear = engine.scene.fog ? engine.scene.fog.near : undefined;
    _waterUpdateOpts.fogFar = engine.scene.fog ? engine.scene.fog.far : undefined;
    terrainAndRiver.userData?.updateWater?.(dt, elapsed, _waterUpdateOpts);
    fengqingPort.userData?.update?.(dt, elapsed, timeOfDay, effectiveAtmo);
    nightLightsLayer.userData?.update?.(dt, elapsed, effectiveNightGlow);
    if (_prof2) { _prof2.record('water+fountain', performance.now() - _p2t); _p2t = performance.now(); }
    streetStreamer.userData?.update?.(dt, elapsed, focusPos, engine.camera.position, timeOfDay, effectiveNightGlow);
    if (_prof2) { _prof2.record('streetStreamer', performance.now() - _p2t); _p2t = performance.now(); }
    buildingStreamer?.update?.(focusPos, dt);
    roadStreamer?.update?.(focusPos, dt);
    if (bootReady && !titleStage.isActive) {
      worldHydrator?.update?.(focusPos, dt);
    }
    skyLayer.userData?.update?.(dt, elapsed);
    const hidePetals = worldClock.getConditions().petalScale <= .001;
    streetStreamer.userData.snowing = hidePetals;
    bauhiniaLayer.userData.snowing = hidePetals;
    bauhiniaLayer.userData?.update?.(dt, elapsed, focusPos);

    if (wasIndoors && !curIndoors) {
      sound.stopVinylLounge?.();
    }
    wasIndoors = curIndoors;
    _roadNavOpts.isIndoors = curIndoors;
    roadNav.update(dt, player.position, _roadNavOpts);

    const activePlayerVehId =
      player.activeVehicle ||
      player.vehicleInfo?.type ||
      (player.mode === 'ride' ? (player.getActiveTwoWheelerId?.() || player.activeBikeId || 'ninebot') : null);
    let parkedNearbyVeh = null;
    if (!activePlayerVehId && !curIndoors) {
      const parkedList = getCachedDeployedParkedVehicles();
      let bestDistSq = 14 * 14;
      for (let i = 0; i < parkedList.length; i++) {
        const pv = parkedList[i];
        if (!pv || !pv.id || !Number.isFinite(pv.x) || !Number.isFinite(pv.z)) continue;
        const ddx = pv.x - player.position.x;
        const ddz = pv.z - player.position.z;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          parkedNearbyVeh = pv;
        }
      }
    }
    const npcVehId = activePlayerVehId || parkedNearbyVeh?.id || null;
    const playerSpeedNow = Number(player.speed) || 0;
    const isVehParkedNow = Boolean(
      (!activePlayerVehId && parkedNearbyVeh) ||
      (activePlayerVehId && Math.abs(playerSpeedNow) < 0.8)
    );
    if (!activePlayerVehId && parkedNearbyVeh) {
      _npcVehiclePos.x = parkedNearbyVeh.x;
      _npcVehiclePos.z = parkedNearbyVeh.z;
    } else {
      _npcVehiclePos.x = player.position.x;
      _npcVehiclePos.z = player.position.z;
    }
    const playerUmbrellaNow = Boolean(player.getNetSyncExtras?.()?.umbrellaOpen);
    _npcUpdateOpts.isIndoors = curIndoors || Boolean(titleStage.isActive);
    _npcUpdateOpts.timeOfDay = timeOfDay;
    _npcUpdateOpts.weatherId = weather.id;
    _npcUpdateOpts.remoteCount = remotePlayers?.getPeerCount?.() || 0;
    _npcUpdateOpts.compact = perfManager.getTier() === 'mobile';
    _npcUpdateOpts.hour = typeof worldClock.getTimeHours === 'function' ? worldClock.getTimeHours() : 12;
    _npcUpdateOpts.isOtherworld = Boolean(!isClayMode && (otherworld.isEnabled() || otherworld.getMix() > 0.05));
    _npcUpdateOpts.isPhotoMode = Boolean(player.photo || aerialDrone?.isActive?.());
    _npcUpdateOpts.cameraPos = engine.camera.position;
    _npcUpdateOpts.rainIntensity = atmo?.weather?.rainIntensity ?? weather.rainIntensity ?? 0;
    _npcUpdateOpts.isDriving = player.mode === 'drive';
    _npcUpdateOpts.playerMode = player.mode;
    _npcUpdateOpts.vehicleId = npcVehId;
    _npcUpdateOpts.playerVehicleId = npcVehId;
    _npcUpdateOpts.isVehicleParked = isVehParkedNow;
    _npcUpdateOpts.vehiclePos = _npcVehiclePos;
    _npcUpdateOpts.playerUmbrella = playerUmbrellaNow;
    _npcUpdateOpts.vehicleOBB = player.getActiveVehicleOBB?.() || null;
    _npcUpdateOpts.playerSpeed = playerSpeedNow;
    _npcUpdateOpts.playerHeading = player.travelYaw;
    const _tNpc = _prof2 ? performance.now() : 0;
    npcSystem.update(dt, player.position, _npcUpdateOpts);
    const canHearStreet = player.enabled && !curIndoors && !isClayMode && !_npcUpdateOpts.isOtherworld
      && !minigameMovementLocked && !directorStudio?.isDroneActive && !aerialDrone?.isActive?.()
      && !titleStage.isActive && !document.hidden && (player.mode === 'foot' || player.mode === 'ride');
    sound.updateStreetSound(canHearStreet ? player : null, livingTraffic?.getPassingVehicle(), npcSystem.getBusker(), _npcUpdateOpts.hour);
    if (_prof2) _prof2.record('npcSystem', performance.now() - _tNpc);

    apt?.update?.(dt);
    maanshanYufeng.userData?.update?.(dt);
    playerApartment.userData?.updateDecor?.(dt, Boolean(sound.isVinylPlaying?.()));
    const _tCull = _prof2 ? performance.now() : 0;
    cityLights.update(dt, engine.camera, effectiveCityGlow, effectiveNightGlow);
    snowSystem.update(dt, effectiveNightGlow, isClayMode);
    detailCuller.update(dt, engine.camera);
    if (_prof2) _prof2.record('lights+culler', performance.now() - _tCull);
  });

  // onTick 3/3：玩法小游戏、HUD、多人联机、运营广告与调试条（独立故障隔离）
  engine.onTick((dt) => {
    const weather = _tickFrame.weather || worldClock.getWeather();
    const isClayMode = _tickFrame.isClayMode;
    const effectiveNightGlow = _tickFrame.effectiveNightGlow;
    const timeOfDay = _tickFrame.effectiveDiscreteTod || engine.getTimeOfDay();
    const curIndoors = _tickFrame.isIndoors;

    _remoteWeatherOpts.rainIntensity = isClayMode ? 0 : weather.rainIntensity;
    _remoteWeatherOpts.isNight = !isClayMode && effectiveNightGlow > 0.32;
    _remoteWeatherOpts.nightFactor = isClayMode ? 0 : effectiveNightGlow;
    remotePlayers?.setWeatherState?.(_remoteWeatherOpts);

    const _prof3 = activeDevProfiler;
    const _tMp = _prof3 ? performance.now() : 0;
    if (!_tickFrame.remotePlayersUpdated) {
      remotePlayers?.update?.(dt, player.enabled ? player.position : engine.camera.position, engine.camera);
    }
    if (player.enabled && !titleStage.isActive && !directorStudio?.isDroneActive) {
      multiplayer?.tick?.(dt);
      mpNearbyTimer += dt;
      if (mpNearbyTimer >= 0.16) {
        mpNearbyTimer = 0;
        const allowNearPeer = !arcadeHall?.focused && (!curIndoors || Boolean(arcadeHall?.key || poolClubs?.active?.key || realEstate?.getActiveHomeKey?.()));
        const nearPeer =
          allowNearPeer && remotePlayers
            ? remotePlayers.getNearestPeer(player.position.x, player.position.z, 8.5)
            : null;
        multiplayerHud?.setNearbyPeer?.(nearPeer);
      }
    } else if (mpNearbyTimer >= 0) {
      mpNearbyTimer = -1;
      multiplayerHud?.setNearbyPeer?.(null);
    }

    if (_prof3) _prof3.record('multiplayer', performance.now() - _tMp);
    const _tHud = _prof3 ? performance.now() : 0;
    hud?.setAntiGravityHint?.(Boolean(player.enabled && player.isInAntiGravity?.()));
    if (player.enabled && !directorStudio?.isDroneActive && !titleStage.isActive) {
      hud.update(dt);
    }
    touchControls?.update?.(dt);
    if (_prof3) _prof3.record('hud', performance.now() - _tHud);

    const _tMini = _prof3 ? performance.now() : 0;
    missionManager.update(dt);
    streetProps.update(dt);
    if (fireworkShow) {
      fireworkShow.update(dt, {
        playerPos: player.enabled ? player.position : engine.camera.position,
        camera: engine.camera,
      });
      const fwState = fireworkShow.getState();
      // 自动晴朗夜空联动（不干扰非演出时段的自然昼夜）
      if (fwState.wantsNight && !fwWantsNightPrev) {
        fwWantsNightPrev = true;
        localWeatherClockOverride = true;
        worldClock.syncFromServer?.({ timeHours: 21.4, timePaused: true, weatherId: 'clear', weatherLocked: true });
        if (engine.materials.mode !== 'clay') {
          engine.setTimeOfDay('night');
          applyTimeOfDayToLayers('night');
        }
      } else if (!fwState.wantsNight && fwWantsNightPrev) {
        fwWantsNightPrev = false;
        localWeatherClockOverride = false;
        worldClock.syncFromServer?.({ timePaused: false, weatherLocked: false });
      }
      // 终幕自动联动午夜里世界巨鲸与 600 盏孔明灯
      if (fwState.wantsOtherworld && !fwWantsOtherworldPrev && opsManager.isFeatureEnabled('otherworld')) {
        fwWantsOtherworldPrev = true;
        otherworld?.setEnabled?.(true, { silent: false });
        hud?.setOtherworldState?.(otherworld.getState());
      } else if (!fwState.wantsOtherworld && fwWantsOtherworldPrev) {
        fwWantsOtherworldPrev = false;
        otherworld?.setEnabled?.(false, { silent: true });
        hud?.setOtherworldState?.(otherworld.getState());
      }

      if (fireworkShowHud) {
        fwHudTimer += dt;
        const hudVisible = Boolean(
          player.enabled &&
            !titleStage.isActive &&
            !directorStudio?.isDroneActive &&
            !aerialDrone?.isActive?.() &&
            !isAnyEconomyModalOpen() &&
            !garageMenu?.isOpen &&
            !o2oModal?.isOpen &&
            !hud?.isModalOpen?.()
        );
        const claimed = Boolean(progressStore.isMilestone1000Claimed?.());
        const hudKey = `${hudVisible}|${fwState.phase}|${fwState.countdownDisplay}|${fwState.actIndex}|${fwState.liveCueBanner}|${claimed}`;
        if (fwHudTimer >= 0.25 || hudKey !== fwLastHudKey) {
          fwHudTimer = 0;
          fwLastHudKey = hudKey;
          fireworkShowHud.update(
            hudVisible ? fwState : { ...fwState, phase: 'idle', inPreshow: false, liveCueBanner: '' },
            { giftClaimed: claimed }
          );
        }
      }
    }
    _riverRushOpts.timeOfDay = timeOfDay;
    _riverRushOpts.nightGlow = effectiveNightGlow;
    riverRush.update(dt, _riverRushOpts);
    maanshanScenic?.update?.(dt);
    fishing?.update?.(dt);
    if (opsManager.isFeatureEnabled('speed_traps')) {
      speedTraps?.update?.(dt);
    }
    arcadeHall?.update(dt);
    ringToss?.update?.(dt);
    streetGames?.update?.(dt);
    basketball3D?.update?.(dt);
    // 终审净空显隐：在所有小游戏（套圈/投篮/钓鱼/街头游戏）完成本帧相机定位与联机插值之后立刻执行，彻底消灭 1 帧闪烁与跨 tick 覆盖
    {
      const sl3 = resolveSightlineContext(_tickFrame.focusPos);
      livingTraffic?.setSightlineFilter?.(_sightlineFilterOpts);
      player?.setSightlineClearZone?.(sl3.activeMiniGameZone, sl3.targetOverride);
      remotePlayers?.setSightlineFilter?.(_remoteSightlineOpts);
      remotePlayers?.applySightlineVisibilityNow?.();
    }
    trades?.update(canRunTrades() && !hud?.isHidden?.() && !curIndoors && !firstPlayTutorial?.isOpen?.() &&
      !fishing?.isActive?.() && !ringToss?.isActive?.() && !streetGames?.isActive?.() && !isAnyBlockingModalOpen());
    cityAdScreens?.update?.(dt, engine.camera);
    o2oMerchants?.update?.(
      dt,
      player.enabled && !titleStage.isActive && !directorStudio?.isDroneActive && !curIndoors
        ? player.position
        : null
    );
    if (player.enabled && !titleStage.isActive && !directorStudio?.isDroneActive) {
      // 任务只跟随真实乘车状态。报站内容可在站台预览，不能据此发放首乘奖励。
      const mrRiding = !maanshanScenic?.isActive?.() && Boolean(monorail?.isRiding?.());
      if (mrRiding && !wasMonorailRiding) {
        day1Director?.notifyMonorailBoarded?.();
      }
      wasMonorailRiding = mrRiding;


      const curBikeId = player.getActiveTwoWheelerId?.() || player.activeBikeId;
      const ridingNinebot = player.mode === 'ride' && curBikeId === 'ninebot';
      if (ridingNinebot && !wasNinebotMounted) {
        day1Director?.notifyNinebotMounted?.();
      }
      wasNinebotMounted = ridingNinebot;

      const mountedAnyVehicle = player.mode === 'ride' || player.mode === 'drive';
      if (mountedAnyVehicle && !wasVehicleMounted) {
        if (shouldAutoShowTutorial()) {
          residentSession.schedule('drivingTutorial', 400, () => {
            const stillMounted = player.mode === 'ride' || player.mode === 'drive';
            const busy = Boolean(
              !shouldAutoShowTutorial() ||
              titleStage.isActive ||
              directorStudio?.isDroneActive ||
              firstPlayTutorial?.isOpen?.() ||
              hud?.isModalOpen?.() ||
              garageMenu?.isOpen ||
              isLeaderboardOpen() ||
              isFriendsOpen() ||
              maanshanScenic?.isActive?.() ||
              riverRush?.isActive?.()
            );
            if (stillMounted && !busy) {
              firstPlayTutorial?.maybeShow?.('driving');
            }
          });
        }
      } else if (!mountedAnyVehicle && wasVehicleMounted) {
        residentSession.cancel('drivingTutorial');
      }
      wasVehicleMounted = mountedAnyVehicle;

      const hideDay1Overlay = Boolean(
        firstPlayTutorial?.isOpen?.() ||
        aquariumViewActive ||
        fishing?.isActive?.() ||
        fishing?.isTicketModalOpen?.() ||
        fishing?.isCodexOpen?.() ||
        ringToss?.isActive?.() ||
        streetGames?.isActive?.() ||
        basketball3D?.isActive?.() ||
        realEstate?.isTelescopeActive?.() ||
        hud?.isModalOpen?.() ||
        garageMenu?.isOpen ||
        o2oModal?.isOpen ||
        barSystem?.isAnyModalOpen?.() ||
        barSystem?.isDjActive?.() ||
        opsManager.isAnyModalOpen() ||
        isLeaderboardOpen() ||
        isFriendsOpen() ||
        isAnyEconomyModalOpen() ||
        Boolean(aerialDrone?.isActive?.()) ||
        characterCreator?.isOpen ||
        authModal?.isOpen ||
        identity.cardOpen ||
        Boolean(maanshanScenic?.getState?.()?.cinemaMode)
      );
      day1Director?.setVisible?.(!hideDay1Overlay);
    } else {
      wasMonorailRiding = false;
      wasNinebotMounted = false;
      wasVehicleMounted = false;
      day1Director?.setVisible?.(false);
    }
    cityPulse?.update?.(dt);
    citySpectacle?.update?.(dt);
    realEstate?.update?.(dt);
    if (!_tickFrame.watercraftUpdated) {
      _watercraftUpdateOpts.timeOfDay = _tickFrame.effectiveDiscreteTod || 'day';
      _watercraftUpdateOpts.nightMix = _tickFrame.isClayMode ? 0 : (_tickFrame.effectiveNightGlow || 0);
      _watercraftUpdateOpts.isNight = !_tickFrame.isClayMode && (_tickFrame.effectiveNightGlow || 0) > 0.32;
      watercraft?.update?.(dt, _watercraftUpdateOpts);
    }
    if (companionPets && player.enabled && !titleStage.isActive) {
      const curCarInst = player.mode === 'drive' ? player.car : null;
      const wcState = watercraft?.getState?.() || null;
      const isWalkableWc = Boolean(wcState?.active && wcState?.walkableDeck);
      const curZone = curIndoors ? indoorManager?.getCurrentZone?.() : null;
      companionPets.update(dt, {
        position: player.position,
        yaw: player.facingYaw || 0,
        speed: player.speed || 0,
        isDriving: player.mode === 'drive',
        isRiding: player.mode === 'ride',
        isWatercraft: Boolean(watercraft?.isRiding?.()),
        isWalkableWatercraft: isWalkableWc,
        allowPetOnWatercraft: isWalkableWc,
        vehicleGroup: curCarInst?.group || null,
        hasPassengerSeat: Boolean(curCarInst && (curCarInst.seats?.length || 0) >= 2),
        isIndoors: Boolean(curIndoors),
        indoorBounds: curZone?.bounds || null,
      });
    }
    if (
      opsManager.isFeatureEnabled('stall') &&
      player.enabled &&
      !titleStage.isActive &&
      !directorStudio?.isDroneActive
    ) {
      stallBusiness?.update?.(dt);
      const stallSt = stallBusiness?.getState?.();
      if (stallSt?.open && !curIndoors) {
        let sx = player.position.x;
        let sz = player.position.z;
        const parkedStalls = getCachedDeployedParkedVehicles();
        let matchStall = null;
        for (let i = 0; i < parkedStalls.length; i++) {
          if (parkedStalls[i] && parkedStalls[i].id === stallSt.vehicleId) {
            matchStall = parkedStalls[i];
            break;
          }
        }
        if (matchStall && Number.isFinite(matchStall.x) && Number.isFinite(matchStall.z)) {
          sx = matchStall.x;
          sz = matchStall.z;
        }
        const sig = `1:${Math.round(sx)}:${Math.round(sz)}`;
        if (sig !== lastStallAttractionSig) {
          lastStallAttractionSig = sig;
          npcSystem?.setAttractionPoint?.('player-stall', { x: sx, z: sz, type: 'stall', active: true });
        }
      } else if (lastStallAttractionSig !== '0') {
        lastStallAttractionSig = '0';
        npcSystem?.setAttractionPoint?.('player-stall', { active: false });
      }
    } else if (lastStallAttractionSig && lastStallAttractionSig !== '0') {
      lastStallAttractionSig = '0';
      npcSystem?.setAttractionPoint?.('player-stall', { active: false });
    }
    day1Director?.update?.(dt);
    if (_prof3) _prof3.record('gameplay+minigames', performance.now() - _tMini);
    const desiredBgmMood = riverRush?.isActive?.()
      ? (riverRush.getBgmMode?.() || 'rush')
      : 'auto';
    if (sound.setBgmMood && lastBgmMood !== desiredBgmMood) {
      lastBgmMood = desiredBgmMood;
      sound.setBgmMood(desiredBgmMood);
    }

    statsTimer += dt;
    if (statsEl && statsTimer > 0.5) {
      statsTimer = 0;
      const tele = perfManager.getTelemetry();
      const st = streetStreamer.userData?.stats;
      statsEl.textContent = `${Math.round(tele?.fps ?? 0)} FPS · 街景区块 ${st?.activeChunkCount ?? 0}/${st?.registeredChunkCount ?? 0} · 灯 ${cityLights.stats.active}/${cityLights.stats.sources} · ${engine.materials.mode === 'clay' ? '白膜' : '上色'} · ${timeOfDay}`;
    }
  });

  // 9. 等贴图就绪后启动
  await progressStep(97, '加载贴图…');
  const whenTexturesReady = () =>
    typeof engine.materials.whenTexturesReady === 'function' ? engine.materials.whenTexturesReady() : Promise.resolve();
  await Promise.race([whenTexturesReady().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);

  applyTimeOfDayToLayers(engine.getTimeOfDay(), { force: true });

  // 场景灯光与贴图已就绪。GPU 编译期间 CPU 仍能量化法线并登记上传后的释放回调。
  // 法线属性仍为三分量，量化不改变着色器布局。移动端沿用分段首帧。
  await progressStep(98, '预编译着色器…');
  const activeWarmupTier = engine.getQualityTier?.() || perfManager?.getQuality?.() || bootQualityTier;
  bootProgress.setTier(activeWarmupTier);
  const isMobileWarmup = bootMobileLite || activeWarmupTier === 'mobile';
  const shaderReady = isMobileWarmup
    ? null
    : engine.warmupSceneShaders().catch((err) => console.warn('[网上柳州] 材质预热跳过:', err));

  // 9a-0. 全城静态网格法线无损压缩为 WebGL2 硬件归一化 Int8（12B -> 3B/顶，CPU+GPU 双端降 75%，零画质/碰撞改动）
  if (typeof engine.quantizeStaticNormalsToInt8 === 'function') {
    if (engine.mapRoot) engine.quantizeStaticNormalsToInt8(engine.mapRoot);
    if (goldenAxis?.group) engine.quantizeStaticNormalsToInt8(goldenAxis.group);
  }

  // 9a. 全部静态碰撞/障碍/合批/分块注册均已完毕：装配 GPU 上传后 CPU 几何缓冲自动释放（双端大幅削减 CPU/GPU 双份内存，碰撞/可行走网格保留 position+index）
  if (typeof engine.armStaticCpuBufferRelease === 'function') {
    const ROAD_WALKABLE_OR_COLLISION_RE =
      /^(?:MajorRoadCarriageway|MinorRoadCarriageway|RaisedSidewalks3D|PedestrianFootways|BridgeHeadApproaches|BridgeHeadApproachParapets|RoadEmbankmentWalls)(?:$|_)/i;
    roadNetwork.traverse((o) => {
      if (!o || !o.isMesh) return;
      const baseName = (o.userData && o.userData.tileOf) || o.name || '';
      if (
        ROAD_WALKABLE_OR_COLLISION_RE.test(baseName) ||
        seenExtraObstacles.has(o) ||
        o.userData?.obstacle === true ||
        o.userData?.walkable === true ||
        o.userData?.extraObstacle === true ||
        o.userData?.isBridgeApproach === true ||
        o.userData?.isBridgeApproachParapet === true
      ) {
        o.userData.cpuReleaseMode = 'attrsOnly';
      }
    });
    bauhiniaLayer.traverse((o) => {
      if (!o) return;
      if (o.name === 'BauhiniaFallingPetals') {
        o.userData.keepCpuGeometry = true;
      } else if (seenExtraObstacles.has(o) || o.userData?.obstacle === true || o.userData?.extraObstacle === true) {
        o.userData.cpuReleaseMode = 'attrsOnly';
      }
    });
    if (playerApartment) {
      playerApartment.traverse((o) => {
        if (o && o.isMesh) o.userData.keepCpuGeometry = true;
      });
    }

    // 纯视觉层：GPU 上传后释放全量 CPU 缓冲（含 position + index + normal/uv/color）
    engine.armStaticCpuBufferRelease(proceduralBuildings, { mode: 'fullStatic' });
    engine.armStaticCpuBufferRelease(roadNetwork, { mode: 'fullStatic' });
    engine.armStaticCpuBufferRelease(nightLightsLayer, { mode: 'fullStatic' });
    engine.armStaticCpuBufferRelease(bauhiniaLayer, { mode: 'fullStatic' });

    // 碰撞/可行走/遮雨射线层：仅释放 normal/uv/color/aBase 等视觉属性，100% 保留 position+index 供懒碰撞与遮雨查询
    for (const collisionLayer of [
      landmarksLayer,
      urbanDistricts,
      crossRiverBridges,
      viaductAndCreekBridges,
      terrainAndRiver,
      monorail?.group,
      airship?.group,
      schools?.group,
      mixc?.group,
      liuZongyuanStatue?.group,
      orientalPearlTower?.group,
      goldenAxis?.group,
    ]) {
      if (collisionLayer) {
        engine.armStaticCpuBufferRelease(collisionLayer, { mode: 'attrsOnly' });
      }
    }
  }

  // 9b. 回收启动期一次性构建缓存，削减非几何 JS 堆常驻内存（保留全部运行期空间索引与碰撞结构）
  {
    if (mapCtx) {
      delete mapCtx.renderedBuildingsForNightLights;
      delete mapCtx.renderedBuildingIndices;
    }
    if (proceduralBuildings?.userData) {
      delete proceduralBuildings.userData.renderedBuildingIndices;
    }
    if (urbanDistricts) {
      urbanDistricts.traverse((o) => {
        if (o?.userData) {
          delete o.userData.builtCompoundWalls;
          delete o.userData.builtCompoundGates;
          delete o.userData.builtCompoundDistrictIds;
        }
      });
    }
    const rs = roadNetwork?.userData?.roadShared;
    if (rs && typeof rs === 'object' && !roadStreamer) {
      rs.groundFootprint?.releaseBuildIndex?.();
      rs.footwayFootprint?.releaseBuildIndex?.();
      rs.viaductFootprint?.releaseBuildIndex?.();
      delete rs.surfaceRoads;
      delete rs.junctions;
      delete rs.crosswalkIndex;
      delete rs.groundEndGrid;
      delete rs.viaductCandidates;
      delete rs.creekBridges;
      delete rs.queryStage3Approach;
      delete rs.bridgeApproachMeshes;
      delete rs.bridgeApproachParapetMeshes;
      delete rs.roadEmbankmentMeshes;
      delete rs.elevatedRoads;
    }
    seenExtraObstacles.clear();
    coreLandmarkBuilders.length = 0;
    syncLandmarkBuilders.length = 0;
    if (!shouldDeferOuterWorld) {
      outerLandmarkSpecs.length = 0;
    }

    if (!exposeFullDebugData && geometryData && typeof geometryData === 'object') {
      const prebakedReady = Boolean(
        await Promise.race([earlyCityMapPreload, new Promise((r) => setTimeout(() => r(null), 400))])
      );
      if (prebakedReady) {
        // 离线烘焙 2D 地图已就绪：安全丢弃 1.7 万栋原始楼宇与公园/水体多边形数组（保留 roads 供路名索引与 anchors 供地图列表）
        delete geometryData.buildings;
        delete geometryData.parks;
        delete geometryData.waters;
      }
    }
  }

  await shaderReady;
  await yieldToPaint();

  // 应用主界面预选的画质 / FOV 设置（以 source: 'boot' 保留自动降级保护能力）
  playFov = bootPrefs.fov;
  if (bootPrefs.quality && perfManager.getQuality() !== bootPrefs.quality) {
    perfManager.setQuality(bootPrefs.quality, { source: 'boot' });
  }

  // 启动阶段同步预登录会话或静默恢复 30 天云端会话（复用开场并行拉取的会话 Promise，零重复网络往返）
  beginBootPhase(99, '恢复居民会话…');
  setLoadingProgress(99, '恢复居民会话…');
  try {
    const restored = preBootAuthRes || (await earlyAuthRestorePromise);
    if (!applyResidentLogin(restored, preBootLoggedInJustNow)) {
      multiplayerHud?.setGuestMode?.(true);
    }
  } catch (err) {
    console.warn('[网上柳州] 会话恢复跳过:', err);
  }
  await initialOpsBootstrapPromise;
  if (!opsManager.getState?.().bootstrapped || authClient.isLoggedIn()) {
    void opsManager.fetchBootstrap().catch(() => null);
  }
  if (authClient.isLoggedIn()) {
    void friendsClient.refresh();
  }
  opsManager.syncUiRefs();

  if (authClient.isLoggedIn() || autoStart) {
    multiplayer?.connect?.();
  }
  player.setAvatarCosmetics?.(progressStore?.getEquippedCosmetics?.());
  void citySpectacle?.fetchStatus?.();
  if (urlDirector && canExposeFullDebugHandles()) {
    await directorStudio.enableCreatorMode('lz86', { silent: true });
    progressStore.setUnlockAll(true);
  }
  // 登录后才能读取改装和车牌。九号是首次骑行用车，复用现有车库缓存，
  // 提前准备材质，不召唤、不改所有权。其余车辆保留延迟加载。
  if (!isMobileWarmup) player.prewarmVehicle('ninebot');
  bootReady = true;

  const isMobileStagedBoot = Boolean(
    bootMobileLite || activeWarmupTier === 'mobile' || perfManager?.getQuality?.() === 'mobile'
  );

  beginBootPhase(99, '绘制入城首帧…');
  const { runImmediatePreCull, runStagedMobileFirstFrameUpload } = createFirstFrameUpload({
    engine, player, detailCuller, perfManager, reportBootDiag, crossRiverBridges, viaductAndCreekBridges,
    monorail, urbanDistricts, schools, landmarksLayer, liuZongyuanStatue, mixc, orientalPearlTower,
    onProgress: (label) => setLoadingProgress(99, label),
  });

  function frameAutostart() {
    if (venueStart) {
      const { x, y, z, yaw } = venueStart;
      const dx = Math.sin(yaw), dz = Math.cos(yaw);
      engine.setCameraImmediate([x - 4*dx,y + 2.7,z - 4*dz], [x + 3*dx,y + 1.4,z + 3*dz], {skipRender:true});
      player.setView('third', {notify:false});
      return;
    }
    if (!islandPreview) {
      goToPreset(VIEW_PRESETS[0], true, { transient: true, skipRender: true });
      return;
    }
    localWeatherClockOverride = true;
    worldClock.setTimeHours(urlParams.get('islandTime') === 'day' ? 15 : 19.75);
    islandPreview.frameCamera(engine, player);
  }
  if (isMobileStagedBoot) {
    if (autoStart) {
      frameAutostart();
      setPlayMode(true, { deferEngineResume: true });
      engine.pause?.();
      await runStagedMobileFirstFrameUpload(player.position);
    } else {
      // 非 autostart 真机流程：先以出生点街景视角完成 4 波渐进上传与阴影烘焙，再无缝进入 1802 室或街道
      engine.setCameraImmediate?.(
        [spawnPt.x - 5.5, spawnPt.y + 3.0, spawnPt.z],
        [spawnPt.x, spawnPt.y + 1.4, spawnPt.z],
        { skipRender: true }
      );
      await runStagedMobileFirstFrameUpload(spawnPt);
      await enterGame(false);
      runImmediatePreCull(spawnPt);
    }
    touchControls?.update?.(0);
    engine.start();
    await yieldToPaint();
  } else {
    if (autoStart) {
      frameAutostart();
      setPlayMode(true, { deferEngineResume: true });
      runImmediatePreCull();
    } else {
      // 先按出生点位置预裁剪远处瓦片，再无缝入城，杜绝入城瞬间上传全城 4,000+ 几何体
      engine.camera.updateMatrixWorld(true);
      detailCuller.update(engine.camera, true);
      perfManager.update(engine.camera, 1.0, { force: true, focusPos: spawnPt });
      await enterGame(false, { deferEngineResume: true });
      runImmediatePreCull();
    }
    touchControls?.update?.(0);
    // start 会同步执行第一次完整渲染。先完成目标相机和可见区设置，避免旧相机多画一遍。
    if (engine.isRunning) engine.renderOnce();
    else engine.start();
    await yieldToPaint();
  }

  const bootTimings = finishBootTimings();
  if (typeof window !== 'undefined') {
    window.__LZ_BOOT_TIMINGS__ = bootTimings;
  }
  setLoadingProgress(100, '完成');
  if (devDiagEnabled) {
    let diagFramesLeft = 3;
    const scheduleFirstFrameDiag = () => {
      if (diagFramesLeft <= 0) {
        reportBootDiag('first-frame', { pct: 'first-frame', label: 'first-frame' });
        setTimeout(() => reportBootDiag('post-1s', { pct: 'post-1s', label: 'post-1s' }), 1000);
        setTimeout(() => reportBootDiag('post-3s', { pct: 'post-3s', label: 'post-3s' }), 3000);
        return;
      }
      diagFramesLeft -= 1;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(scheduleFirstFrameDiag);
      } else {
        setTimeout(scheduleFirstFrameDiag, 50);
      }
    };
    scheduleFirstFrameDiag();
  }
  if (loadingEl) {
    loadingEl.classList.add('loaded');
    setTimeout(() => {
      loadingEl.remove();
      sound.setLoadingLocked?.(false);
    }, 480);
  } else {
    sound.setLoadingLocked?.(false);
  }

  // 10. 调试/自动化截图钩子（生产环境绝不将巨型 geometryData/urbanData 挂到全局 window）
  const handle = {
    ready: true,
    bootTimings,
    engine,
    mapCtx,
    ...(exposeFullDebugData ? { geometryData, urbanData } : {}),
    perfManager,
    streetStreamer,
    cityLights,
    snowSystem,
    detailCuller,
    player,
    collision,
    obstacleGrid,
    venueProtection,
    venueMarkings,
    hud,
    touchControls,
    emoteWheel,
    garageMenu,
    sound,
    authClient,
    authModal,
    progressStore,
    multiplayer,
    remotePlayers,
    multiplayerHud,
    worldClock,
    indoorManager,
    npcSystem,
    talkToNpc,
    roadNav,
    missionManager,
    streetProps,
    riverRush,
    maanshanScenic,
    maanshanYufeng,
    getNoteWalk: notebook.walk,
    getWalkPiano: () => livingDistricts.piano?.read() || null,
    getFireworkStageMeta: () => maanshanScenic?.getFireworkStageMeta?.() || null,
    fishing,
    aquariumViewer: {
      isActive: () => aquariumViewActive,
      isNear: () => isNearAquarium(),
      enter: () => enterAquariumView(),
      exit: (opts) => exitAquariumView(opts),
      feed: () => feedAquariumNow(),
      cycleLight: () => cycleAquariumLightNow(),
      getLightPreset: () => getAquariumLightPresetNow(),
    },
    speedTraps,
    ringToss,
    streetGames,
    basketball3D,
    arcadeHall,
    day1Director,
    otherworld: {
      toggle: (opts) => otherworld.toggle(opts),
      setEnabled: (on, opts) => otherworld.setEnabled(on, opts),
      setAutoSchedule: (on) => otherworld.setAutoSchedule(on),
      isEnabled: () => otherworld.isEnabled(),
      getMix: () => otherworld.getMix(),
      getState: () => otherworld.getState(),
      setWhalePhase: (u) => otherworld.setWhalePhase(u),
      setTrainPhase: (u) => otherworld.setTrainPhase?.(u),
      getWhalePosition: (target) => otherworld.getWhalePosition(target),
      getAntiGravityCenter: () => otherworld.getAntiGravityCenter(),
      sampleUpdraftAt: (x, y, z) => otherworld.sampleUpdraftAt(x, y, z),
      getStats: () => otherworld.getStats(),
    },
    livingTraffic,
    goldenAxis,
    cityPulse,
    stallBusiness,
    trades,
    citySpectacle,
    fashionStoreModal,
    realEstate,
    realEstateModal,
    companionPets,
    aerialDrone,
    watercraft,
    boatDockModal,
    lifestyleHubModal,
    openLifestyleHubModal,
    toggleLifestyleHubModal,
    openFashionStoreModal,
    openRealEstateModal,
    openBoatDockModal,
    handleDronePhotoAction,
    firstPlayTutorial,
    monorail,
    airship,
    schools,
    mixc,
    liuZongyuanStatue,
    orientalPearlTower,
    opsManager,
    cityAdScreens,
    o2oMerchants,
    o2oModal,
    leaderboardClient,
    leaderboardModal,
    friendsClient,
    friendsModal,
    playerApartment: apt,
    deployStarterNinebot,
    characterCreator,
    idCardCutscene,
    goHome,
    openIdCardModal,
    setWeather: previewLocalWeather,
    setTimeHours: (h) => {
      localWeatherClockOverride = true;
      maanshanScenic?.cancelLightingCeremony?.();
      return worldClock.setTimeHours(h);
    },
    director: directorStudio,
    enableDirectorMode: (code) => directorStudio.enableCreatorMode(code),
    disableDirectorMode: () => directorStudio.disableCreatorMode(),
    titleStage,
    startMenu,
    enterGame,
    returnToTitle,
    setPlayMode,
    terrainAndRiver,
    fengqingPort,
    luobozhouSunsetBar,
    barSystem,
    poolClubs,
    resting,
    teleportToLuobozhouMainBar: () => {
      const v = luobozhouSunsetBar?.getBarVenues?.()?.main_bar_order_zone;
      if (!v) return false;
      teleportOutdoorSafeFromModal(v.x, v.z, v.y, {
        yaw: (luobozhouSunsetBar?.frame?.ISLAND_YAW || 0.245) + Math.PI,
        exact: true,
      });
      engine.invalidateShadows?.();
      return true;
    },
    teleportToLuobozhouDjBooth: () => {
      const v = luobozhouSunsetBar?.getBarVenues?.()?.dj_booth;
      if (!v) return false;
      teleportOutdoorSafeFromModal(v.x, v.z, v.y, {
        yaw: v.exitYaw ?? (luobozhouSunsetBar?.frame?.ISLAND_YAW || 0.245) + Math.PI * 0.5,
        exact: true,
      });
      engine.invalidateShadows?.();
      return true;
    },
    teleportToLuobozhouDiceTable: (idx = 0) => {
      const list = luobozhouSunsetBar?.getBarVenues?.()?.dice_tables || [];
      const tb = list[Math.max(0, Math.min(list.length - 1, Number(idx) || 0))];
      if (!tb) return false;
      teleportOutdoorSafeFromModal(tb.x + 1.8, tb.z, tb.y, {
        yaw: tb.yaw ?? 0,
        exact: true,
      });
      engine.invalidateShadows?.();
      return true;
    },
    teleportToMainlandTerminal: () => {
      const tp = luobozhouSunsetBar?.mainlandValetSpawn;
      if (!tp) return false;
      teleportOutdoorSafeFromModal(tp.x, tp.z, tp.y, { yaw: tp.yaw, exact: true });
      engine.invalidateShadows?.();
      return true;
    },
    teleportToLuobozhouPier: () => {
      const tp = luobozhouSunsetBar?.frame?.TELEPORT_WORLD;
      if (!tp) return false;
      teleportOutdoorSafeFromModal(tp.x, tp.z, tp.y, { yaw: tp.yaw, exact: true });
      engine.invalidateShadows?.();
      return true;
    },
    nightLightsLayer,
    landmarks: landmarksLayer.userData.landmarks,
    buildingStreamer,
    roadStreamer,
    worldHydrator,
    ensureWorldHydrated,
    get presets() { return engine.getPresets(); },
    whenTexturesReady,
    goToPreset: (id, immediate = true) => goToPreset(id, immediate),
    setCamera(pos, target) {
      engine.setCameraImmediate(pos, target);
      detailCuller.update(0, engine.camera, true);
      perfManager.forceCull(engine.controls.target, engine.camera);
      schools?.update?.(0, engine.getTimeOfDay() === 'night' ? 1 : 0, engine.camera.position);
    },
    setMode: (m) => engine.materials.setMode(m),
    setTimeOfDay,
    getRenderStats: () =>
      engine.getRenderStats?.() || {
        calls: engine.renderer?.info?.render?.calls ?? 0,
        triangles: engine.renderer?.info?.render?.triangles ?? 0,
      },
    getStats() {
      return {
        ...engine.getStats(),
        buildings: proceduralBuildings.userData.stats || null,
        bridges: crossRiverBridges.userData.stats || null,
        landmarks: landmarksLayer.userData.stats || null,
        urbanDistricts: urbanDistricts.userData.stats || null,
        streaming: streetStreamer.userData?.stats || null,
        monorail: monorail?.getStats?.() || null,
        airship: airship?.stats || null,
        schools: schools?.getStats?.() || null,
        mixc: mixc?.stats || null,
        liuZongyuanStatue: liuZongyuanStatue?.stats || null,
        orientalPearlTower: orientalPearlTower?.stats || null,
        luobozhouSunsetBar: luobozhouSunsetBar?.stats || null,
        perf: perfManager.getTelemetry(),
        staticMerge: staticMergeStats,
        buildingStreamer: buildingStreamer?.getStats?.() || null,
        roadStreamer: roadStreamer?.getStats?.() || null,
        worldHydrator: worldHydrator?.getStats?.() || null,
      };
    },
  };
  const loadBenchModule = createSingleFlightLoader(() => import('./dev/PlayerViewBenchmark.js'));
  let realBench = null;
  handle.bench = {
    get state() {
      return realBench ? realBench.state : { running: false, loaded: false };
    },
    async run(...args) {
      if (!realBench) {
        const { createPlayerViewBenchmark } = await loadBenchModule();
        realBench = createPlayerViewBenchmark({ engine, mapCtx });
      }
      return realBench.run(...args);
    },
    stop() {
      return realBench?.stop?.();
    },
  };
  // 懒加载：完整开发者调试工作台（DevModeStudio，仅 localhost / 作者号可用）与只读诊断条（F8 全玩家安全可用）
  const loadDevModeStudioModule = createSingleFlightLoader(() => import('./dev/DevModeStudio.js'));
  const loadDiagStripModule = createSingleFlightLoader(() => import('./ui/ReadOnlyDiagStrip.js'));
  let realDevModeStudio = null;
  let realDiagStrip = null;

  function ensureDevModeStudio() {
    if (!canExposeFullDebugHandles()) return Promise.resolve(null);
    if (realDevModeStudio) return Promise.resolve(realDevModeStudio);
    return loadDevModeStudioModule().then(({ createDevModeStudio }) => {
      if (!realDevModeStudio) {
        realDevModeStudio = createDevModeStudio({
          engine,
          player,
          collision,
          obstacleGrid,
          perfManager,
          streetStreamer,
          cityLights,
          detailCuller,
          worldClock,
          indoorManager,
          progressStore,
          multiplayer,
          remotePlayers,
          hud,
          otherworld,
          fireworkShow,
          maanshanScenic,
          directorStudio,
          opsManager,
          day1Director,
          landmarks: landmarksLayer.userData.landmarks,
          get presets() { return engine.getPresets(); },
          schools,
          goHome,
          goToPreset: (id, immediate = true) => goToPreset(id, immediate),
          setTimeOfDay,
          setWeather: previewLocalWeather,
          setTimeHours: (h) => {
            localWeatherClockOverride = true;
            maanshanScenic?.cancelLightingCeremony?.();
            return worldClock.setTimeHours(h);
          },
          resetLocalWeatherLock: () => {
            localWeatherClockOverride = false;
            previewWeatherRevision = null;
            const env = multiplayer.isConnected() ? multiplayer.getWorldEnv() : null;
            worldClock.syncFromServer({ timePaused: env?.timePaused ?? false, weatherLocked: false });
            if (env) applyNetworkWeather(env);
          },
          setDebugProfilerHook: (p) => {
            activeDevProfiler = p || null;
          },
          setDevSpeedOverride: (mul) => {
            devSpeedMulOverride = Number.isFinite(Number(mul)) ? Math.max(0.5, Math.min(8, Number(mul))) : 1.0;
          },
          runBenchmark: () => handle.bench.run(),
          isLocalHost,
          openModals: {
            garage: () => garageMenu?.open?.(),
            realestate: () => openRealEstateModal?.(),
            boatdock: () => openBoatDockModal?.(),
            fashion: () => openFashionStoreModal?.(),
            lifestyle: () => openLifestyleHubModal?.(),
          },
        });
      }
      return realDevModeStudio;
    });
  }

  function ensureReadOnlyDiagStrip() {
    if (realDiagStrip) return Promise.resolve(realDiagStrip);
    return loadDiagStripModule().then(({ createReadOnlyDiagStrip }) => {
      if (!realDiagStrip) {
        realDiagStrip = createReadOnlyDiagStrip({
          hud,
          getSnapshot: () => {
            const p = player?.position || engine.camera.position;
            return {
              version: (typeof window !== 'undefined' && window.__LZ_BUILD_VERSION__) || 'dev',
              fps: Math.round(perfManager?.getTelemetry?.()?.fps || 0),
              online: Boolean(multiplayer?.isConnected?.()),
              rttMs: Math.round(multiplayer?.getRttMs?.() || 0),
              pos: {
                x: Number((p?.x ?? 0).toFixed(1)),
                y: Number((p?.y ?? 0).toFixed(1)),
                z: Number((p?.z ?? 0).toFixed(1)),
              },
              mode: player?.mode || 'foot',
              indoors: Boolean(indoorManager?.isIndoors?.()),
              quality: perfManager?.getQuality?.() || 'high',
              timeOfDay: engine?.getTimeOfDay?.() || 'day',
              weatherId: worldClock?.getWeather?.()?.id || 'clear',
            };
          },
        });
      }
      return realDiagStrip;
    });
  }

  toggleDevModeStudio = (tab) => {
    if (!canExposeFullDebugHandles()) return Promise.resolve(false);
    return ensureDevModeStudio().then((studio) => (studio ? studio.toggle(tab) : false));
  };
  toggleReadOnlyDiagStrip = () => ensureReadOnlyDiagStrip().then((strip) => strip.toggle());

  handle.openDevMode = (tab) => ensureDevModeStudio().then((studio) => {
    if (!studio) return null;
    studio.open(tab);
    return studio;
  });
  handle.closeDevMode = () => {
    realDevModeStudio?.close?.();
  };
  handle.toggleDevMode = toggleDevModeStudio;
  handle.toggleDiagStrip = toggleReadOnlyDiagStrip;
  handle.getDevStudio = () => realDevModeStudio;

  // 自动化验收模式（?autostart=1）预热车库模块，保障 verify-collision.mjs 等同步调用 M.garageMenu.open() 零等待；
  // 常规玩家会话保持 100% 按需懒加载（首次按 U 或点击车库按钮才拉取 chunk）
  if (autoStart) {
    await ensureGarageMenu().catch(() => {});
  }
  if (urlDebug && canExposeFullDebugHandles()) {
    void handle.openDevMode().catch(() => {});
  }

  // 生产环境非作者账号仅暴露只读诊断遥测句柄（严禁暴露可写 progressStore / player / director 等外挂入口）；
  // localhost / 127.0.0.1 / 作者号会话保持完整调试句柄，确保本地 Playwright 验收脚本 100% 兼容。
  const prodDiagnosticHandle = Object.freeze({
    ready: true,
    locked: true,
    version: (typeof window !== 'undefined' && window.__LZ_BUILD_VERSION__) || 'prod',
    bootTimings,
    toggleDiagStrip: toggleReadOnlyDiagStrip,
    getRenderStats: () => handle.getRenderStats(),
    getStats: () => handle.getStats(),
    buildingStreamer,
    roadStreamer,
    ensureWorldHydrated,
    touchControls: {
      isActive: () => Boolean(touchControls?.isActive?.()),
      getMode: () => touchControls?.getMode?.() || 'off',
      setEnabled: (v) => touchControls?.setEnabled?.(v),
      getLayoutRects: () => touchControls?.getLayoutRects?.() || null,
      getState: () => touchControls?.getState?.() || null,
    },
    getPlayerTelemetry: () => ({
      enabled: Boolean(player?.enabled),
      mode: player?.mode || 'foot',
      x: Number((player?.position?.x ?? 0).toFixed(2)),
      y: Number((player?.position?.y ?? 0).toFixed(2)),
      z: Number((player?.position?.z ?? 0).toFixed(2)),
      speed: Number((player?.speed ?? 0).toFixed(2)),
      indoors: Boolean(indoorManager?.isIndoors?.()),
    }),
    getProgressSnapshot: () => {
      const p = progressStore?.getProfile?.() || {};
      const nw = progressStore?.getNetWorthSummary?.() || null;
      return {
        initialized: Boolean(p.initialized),
        level: Number(p.level) || 1,
        xp: Number(p.xp) || 0,
        coins: Number(p.coins) || 0,
        netWorth: Number(nw?.totalNetWorth) || 0,
        netWorthTier: nw?.tier?.code || 'T1',
        unlockedVehicleCount: Array.isArray(p.unlockedVehicles) ? p.unlockedVehicles.length : 1,
      };
    },
    getWorldState: () => ({
      timeOfDay: engine?.getTimeOfDay?.() || 'day',
      weatherId: worldClock?.getWeather?.()?.id || 'clear',
      otherworldActive: Boolean(otherworld?.isEnabled?.()),
      onlineCount: Number(multiplayer?.getOnlineCount?.() || 0),
    }),
  });

  syncWindowDebugHandles = () => {
    if (typeof window === 'undefined') return;
    const exposed = canExposeFullDebugHandles() ? handle : prodDiagnosticHandle;
    window.__MAP_STUDIO__ = exposed;
    window.__LZ_DEBUG__ = exposed;
  };
  syncWindowDebugHandles();
}

bootstrap().catch((err) => {
  console.error('[网上柳州] 地图加载失败:', err);
  showBootErrorRecovery(err);
});
