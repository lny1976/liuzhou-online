import { createBikeMove } from './BikeClearance.js';
import { readVehiclePlate } from './VehiclePlates.js';
import { syncVehicleGroundContact } from './VehicleGroundContact.js';
import { createCameraGroundSweep } from './CameraGroundSweep.js';
import { collectorFactories } from './GarageCollectorCars.js';
import { createMotocompo } from './Motocompo.js';
import { classicMotoFactories } from './MotorcyclesClassic.js';
import { performanceMotoFactories } from './MotorcyclesPerformance.js';
import * as THREE from 'three';
import { createPlayerUmbrella } from './PlayerUmbrella.js';
import { createOverheadIndex } from './OverheadIndex.js';
import { bindPlayerInput, hasVisibleBlockingDialog } from './PlayerInput.js';
import { AVATAR_HEIGHT, createStreetAvatar, PASSENGER_LOOKS } from './StreetAvatar.js';
import { createNinebotScooter, NINEBOT_DIMS } from './NinebotScooter.js';
import { createAE86, AE86_DIMS } from './AE86Car.js';
import { createWulingMiniEV } from './WulingMiniEV.js';
import { createYepCamper } from './YepCamper.js';
import { createBaojunE100 } from './BaojunE100.js';
import { createFlowerTruck } from './LiujiangFlowerTruck.js';
import { createGubuNightVan } from './GubuNightVan.js';
import { safeDisposeInstance } from './ProceduralAssetUtils.js';
import {
  PV_FLAG_HEADLIGHTS,
  PV_FLAG_HAZARDS,
  PV_FLAG_ACCESSORY_OPEN,
  PV_FLAG_MOTO_OUT,
  PV_FLAG_TIPPED,
  PV_FLAG_TIP_NEG,
} from '../net/NetSyncFlags.js';
import {
  getVehicleDef,
  getVehicleHandling,
  getNinebotHandlingWithMods,
  isTwoWheelerVehicle,
  REMOVED_PLAYER_VEHICLE_IDS,
} from './VehicleRegistry.js';
import { createDriftSmokeSystem } from './DriftSmokeSystem.js';
import {
  applyVehicleMods as applyVehicleMods3D,
  updateVehicleMods as updateVehicleMods3D,
  getStallExpandedDims,
  getModifiedVehicleHandling,
  getVehicleHornId,
  getVehicleSmokeId,
  isStallVehicle,
} from './VehicleModSystem.js';
import { getSummonVfxDef } from './WardrobeCatalog.js';
import { createCrashLaunchFX } from './CrashLaunchFX.js';
import { EMOTE_BY_ID } from './Emotes.js';
import { createFirstPersonArms, FP_GESTURES } from './FirstPersonArms.js';
import { onLuobozhou } from '../map/CityOrientation.js';
import {
  computeExitSpotOutsideZone,
  isSegmentIntersectingOBB3D,
} from '../game/VenueProtectionZones.js';
import { VIEWMODEL_LAYER } from '../engine/ViewmodelPass.js';

/**
 * 玩家控制（PlayerController）：第三/第一人称步行 + 九号潮改电驴/两轮摩托 + 中国标准左舵（LHD，+X 为左侧主驾）四轮座驾与摆摊露营车 + 跟随镜头
 *
 * - 步行：WASD 相对镜头方向移动；默认慢跑，Shift 冲刺，Ctrl 慢走；Space 跳；C 蹲伏；Tab 表情轮盘。
 * - 双载具：靠近电动车（<2.6m）或 AE86（<3.3m）按 E 上/下车（下车保留启动怠速与灯光状态，方便车外短视频/合影）；
 *   U 召唤电动车，K 召唤 AE86；L 开关车灯 / AE86 上翻跳灯、X 开关双闪警示灯（车内或车外 <8.0m 遥控均可用）；
 *   Q 鸣笛；Space 翘头（电车）/ 手刹漂移（AE86）；1-4 或 G 切换车内座位（仅 0 号左舵驾驶位可驾驶，副驾/后排自然滑行）；
 *   1-4 / G 换座；V 切换第一/第三人称。
 * - 碰撞与地面高度交给 WorldCollision.resolveMove 与 MeshObstacleGrid（贴墙滑动、台阶、桥面、风情港上下层、不落水）。
 */

const REMOVED_VEHICLE_SET = new Set(
  Array.isArray(REMOVED_PLAYER_VEHICLE_IDS)
    ? REMOVED_PLAYER_VEHICLE_IDS
    : ['ebike', 'taxi', 'liujiangbus', 'chenglongt7']
);

const WALK = 1.9;
const JOG = 4.6;
const SPRINT = 7.4;
const GRAVITY = 22;
const JUMP_V = 6.3;
const RADIUS = 0.32;
const STEP_UP = 0.55;
const COYOTE_TIME = 0.11;
const JUMP_BUFFER_TIME = 0.12;
const PLATFORM_LAUNCH_INHERIT = 0.65;
const AIR_DIVE_BURST = 3.6;
const AIR_DIVE_SPEED_CAP = 9.2;
const AIR_DIVE_MIN_VY = 2.2;
const AIR_DIVE_DUR = 0.38;
const AIR_DIVE_BODY_H = 0.65;
const AIR_DIVE_BELLY_SLIDE_DUR = 0.28;

const BIKE_MAX = 10.5; // 约 38 km/h
const BIKE_BOOST = 13.5; // 约 49 km/h
const BIKE_ACCEL = 4.6;
const BIKE_BRAKE = 9.5;
const MOUNT_RANGE_BIKE = 2.6;

const CAR_MAX = 18.5; // 约 67 km/h
const CAR_BOOST = 29.0; // 约 104 km/h
const CAR_ACCEL = 8.2;
const CAR_BRAKE = 16.0;
const CAR_REV = -6.0;
const MOUNT_RANGE_CAR = 3.3;
const LIGHT_TOGGLE_RANGE = 8.0;

const CROUCH_SPEED = 1.6;
const FOV_DEFAULT = 62; // 第三人称默认视野（垂直，度）；第一人称 +14°；骑行/驾车提速再放大
const FOV_FREE = 42; // 自由镜头（开发）原始视野
const WHEELIE_MAX = 0.46;

// 帧率无关指数阻尼（彻底消除 16ms↔28ms 帧时波动引起的线性插值拉扯抖动）
const damp = (k, dt) => 1 - Math.exp(-k * Math.max(0, dt));

// 零每帧 GC 模块级复用缓冲（8 点 OBB 车体包络点 + 第一人称眼位向量）
const _carHullPts = new Float64Array(16);
const _carHullWalkOpts = Object.freeze({ stepUp: 0.65 });
const _fpEye = new THREE.Vector3();

export function createPlayer({ engine, collision, mapCtx, spawn, obstacleGrid = null, sound = null, progressStore = null, sampleBelt = null, sampleUpdraft = null }) {
  let disposed = false;
  // 单一顶层动态根节点：收纳主角、第一人称手臂、胎烟、撞飞特效与全部载具，
  // 保证召车/换车/LRU卸载绝不修改 engine.scene.children，便于 AnimeOutlinePass 识别为动态根
  const playerDynamicRoot = new THREE.Group();
  playerDynamicRoot.name = 'PlayerDynamicRoot';
  engine.scene.add(playerDynamicRoot);

  let currentAvatarLook = progressStore?.getProfile?.()?.avatarLook || null;
  let currentAvatarCosmetics = (() => {
    const eq = progressStore?.getEquippedCosmetics?.() || {};
    const homeSchool = progressStore?.getProfile?.()?.homeSchool || '';
    return {
      outfit: eq.outfit || '',
      backpack: eq.backpack || '',
      handheld: eq.handheld || '',
      homeSchool,
    };
  })();
  let avatar = createStreetAvatar(engine.materials, currentAvatarLook || undefined, {
    cosmetics: currentAvatarCosmetics,
  });
  const group = new THREE.Group();
  group.name = 'Player';
  group.add(avatar);
  playerDynamicRoot.add(group);

  // 手持晴空蓝半透明雨伞（挂接右手手骨，雨天步行自动撑伞，进车/进室内/进遮蔽处自动收伞，U 键手动切换）
  const playerUmbrella = createPlayerUmbrella(engine.materials);
  playerUmbrella.attachToAvatar(avatar);
  let weatherRainIntensity = 0;
  let weatherWetness = 0;
  let weatherIsIndoors = false;
  let umbrellaManualOverride = null; // null = 自动；true/false = 玩家按 U 手动开关
  let umbrellaOpenAmt = 0;
  let shelteredNow = false;
  let shelterProbeTimer = 0;
  let shelterHeight = null;
  let shelterName = '';
  const SHELTER_PROBE_INTERVAL = 0.5;
  const SHELTER_MOVE_TRIGGER_SQ = 0.6 * 0.6;
  const overheadIndex = createOverheadIndex({
    engine, playerDynamicRoot, group, playerUmbrella, getArmsGroup: () => fpArms?.group,
  });
  let _lastProbeX = Infinity;
  let _lastProbeZ = Infinity;
  let _updateFrameSeq = 0;

  function runShelterProbeNow() {
    if (weatherRainIntensity <= 0.05) {
      shelteredNow = false;
      shelterHeight = null;
      shelterName = '';
      return false;
    }
    if (indoorLocked || weatherIsIndoors) {
      shelteredNow = true;
      shelterHeight = 2.4;
      shelterName = 'indoor';
      return true;
    }
    if (mode !== 'foot') {
      shelteredNow = false;
      shelterHeight = null;
      shelterName = '';
      return false;
    }
    const px = pos.x;
    const py = pos.y;
    const pz = pos.z;
    _lastProbeX = px;
    _lastProbeZ = pz;
    const originY = py + 1.65;
    const q = overheadIndex.query(px, originY, originY + 26.0, pz);
    if (q.hadPendingBuild) {
      shelterProbeTimer = Math.min(shelterProbeTimer, 0.05);
    }
    const found = Number.isFinite(q.hitY) && q.hitY >= originY && q.hitY <= originY + 26.0;
    shelteredNow = found;
    shelterHeight = found ? Number((q.hitY - originY).toFixed(2)) : null;
    shelterName = found && q.mesh ? q.mesh.name || '' : '';
    if (shelteredNow && umbrellaManualOverride === true) {
      // 步入桥下/雨棚/连廊时自动收伞，恢复自然遮蔽体感
      umbrellaManualOverride = null;
    }
    return shelteredNow;
  }

  function updateShelterProbe(dt) {
    if (weatherRainIntensity <= 0.05 || mode !== 'foot' || externalRide) {
      shelteredNow = false;
      shelterHeight = null;
      shelterName = '';
      shelterProbeTimer = 0;
      return;
    }
    shelterProbeTimer -= dt;
    const dx = pos.x - _lastProbeX;
    const dz = pos.z - _lastProbeZ;
    if (shelterProbeTimer <= 0 || dx * dx + dz * dz > SHELTER_MOVE_TRIGGER_SQ) {
      shelterProbeTimer = SHELTER_PROBE_INTERVAL;
      runShelterProbeNow();
    }
  }

  function setWeatherState({ rainIntensity = 0, wetness = 0, isIndoors = false } = {}) {
    const nextRain = THREE.MathUtils.clamp(Number(rainIntensity) || 0, 0, 1);
    const wasRaining = weatherRainIntensity >= 0.25;
    const nowRaining = nextRain >= 0.25;
    weatherRainIntensity = nextRain;
    weatherWetness = THREE.MathUtils.clamp(Number(wetness) || 0, 0, 1);
    weatherIsIndoors = Boolean(isIndoors);
    if (wasRaining !== nowRaining) {
      // 雨停或刚下雨时重置手动覆盖，让自动撑伞/收伞自然响应天气切换
      umbrellaManualOverride = null;
    }
    if (weatherIsIndoors || indoorLocked) {
      umbrellaManualOverride = null;
    }
    if (!nowRaining && weatherRainIntensity <= 0.05) {
      shelteredNow = false;
      shelterHeight = null;
      shelterName = '';
    }
  }

  function toggleUmbrella() {
    if (mode !== 'foot' || indoorLocked || weatherIsIndoors) return false;
    if (crashLaunch || pickupBike || parkour || waterSplashActive) return false;
    const nextOpen = !(umbrellaOpenAmt > 0.5);
    umbrellaManualOverride = nextOpen;
    if (nextOpen && emote) stopEmote();
    emit('toast', nextOpen ? '已撑开透明雨伞（U 收伞）' : '已收起雨伞（U 撑伞）');
    emit('vehicle', { umbrella: nextOpen });
    return nextOpen;
  }

  function updateUmbrellaVisuals(dt, { allowArmPose = true, hideInFirstPerson = false } = {}) {
    const canHold =
      mode === 'foot' &&
      !indoorLocked &&
      !weatherIsIndoors &&
      !crashLaunch &&
      !pickupBike &&
      !parkour &&
      !waterSplashActive &&
      !emote;
    if (!canHold && mode !== 'foot') {
      umbrellaManualOverride = null;
    }
    const autoWant = weatherRainIntensity >= 0.25 && !shelteredNow;
    const wantOpen = canHold && (umbrellaManualOverride !== null ? umbrellaManualOverride : autoWant);
    const targetAmt = wantOpen ? 1 : 0;
    umbrellaOpenAmt += (targetAmt - umbrellaOpenAmt) * damp(10.5, dt);
    if (Math.abs(umbrellaOpenAmt - targetAmt) < 0.004) umbrellaOpenAmt = targetAmt;

    const showMesh = umbrellaOpenAmt > 0.02 && !hideInFirstPerson;
    playerUmbrella.group.visible = showMesh;
    if (showMesh) {
      const openScale = 0.22 + 0.78 * (umbrellaOpenAmt * umbrellaOpenAmt * (3 - 2 * umbrellaOpenAmt));
      playerUmbrella.group.scale.set(openScale, 0.65 + 0.35 * umbrellaOpenAmt, openScale);
    }

    if (allowArmPose && umbrellaOpenAmt > 0.01) {
      const rig = avatar?.userData?.rig;
      if (rig?.armR?.shoulder && rig?.armR?.elbow) {
        const w = umbrellaOpenAmt * umbrellaOpenAmt * (3 - 2 * umbrellaOpenAmt);
        const walkSway = Math.sin(stepPhase * Math.PI) * Math.min(1, measuredSpeed / 4.2) * 0.035;
        rig.armR.shoulder.rotation.x = THREE.MathUtils.lerp(rig.armR.shoulder.rotation.x, -0.50 + walkSway, w);
        rig.armR.shoulder.rotation.y = THREE.MathUtils.lerp(rig.armR.shoulder.rotation.y, 0.08, w);
        rig.armR.shoulder.rotation.z = THREE.MathUtils.lerp(rig.armR.shoulder.rotation.z, -0.14, w);
        rig.armR.elbow.rotation.x = THREE.MathUtils.lerp(rig.armR.elbow.rotation.x, -1.08 - walkSway * 0.5, w);
        rig.armR.elbow.rotation.y = THREE.MathUtils.lerp(rig.armR.elbow.rotation.y, 0.0, w);
        rig.armR.elbow.rotation.z = THREE.MathUtils.lerp(rig.armR.elbow.rotation.z, 0.06, w);
        if (rig.armR.hand) {
          rig.armR.hand.rotation.x = THREE.MathUtils.lerp(rig.armR.hand.rotation.x, 0.0, w);
          rig.armR.hand.rotation.z = THREE.MathUtils.lerp(rig.armR.hand.rotation.z, 0.0, w);
        }
      }
    }
  }

  // 第一人称视角手臂（挂在镜头前）
  let fpArms = createFirstPersonArms(engine.materials, avatar.userData.look);
  fpArms.group.visible = false;
  fpArms.group.traverse((o) => o.layers.set(VIEWMODEL_LAYER)); // 视角手臂永远在视角模型层
  playerDynamicRoot.add(fpArms.group);

  // 全场唯一常驻本机车头聚光灯（开局即加入 engine.scene 且 visible 恒为 true，熄灯/未召车时 intensity = 0）：
  // 保证整局场景 NUM_SPOT_LIGHTS 恒定为 1（开场预编译阶段即完成全城着色器编译），
  // 彻底杜绝首次召车、换车、收回或开关大灯时触发全城 100+ WebGL 着色器同步重编译卡顿。
  const sharedHeadSpot = new THREE.SpotLight(0xfff1cf, 0, 38, 0.62, 0.68, 1.45);
  sharedHeadSpot.name = 'PlayerSharedHeadSpotLight';
  sharedHeadSpot.castShadow = false;
  sharedHeadSpot.visible = true;
  sharedHeadSpot.layers.set(0);
  sharedHeadSpot.layers.enable(VIEWMODEL_LAYER);
  sharedHeadSpot.userData.keepWorldLayer = true;
  const sharedHeadSpotTarget = new THREE.Object3D();
  sharedHeadSpotTarget.name = 'PlayerSharedHeadSpotTarget';
  sharedHeadSpotTarget.userData.keepWorldLayer = true;
  sharedHeadSpotTarget.position.set(0, 0, 10);
  sharedHeadSpot.target = sharedHeadSpotTarget;
  engine.scene.add(sharedHeadSpot, sharedHeadSpotTarget);
  const _spotWorldPos = new THREE.Vector3();
  const _spotTargetWorldPos = new THREE.Vector3();

  // 将任意载具内部自带的 THREE.SpotLight 从场景图中剥离为轻量参数代理（保留同级位置锚点与 target），
  // 载具内部仍照常写入 spot.intensity/visible/color 等参数，由 syncSharedHeadSpot() 1:1 同步至全局常驻聚光灯
  const proxyVehicleSpotLights = (veh) => {
    if (!veh?.group || veh._spotProxies) return;
    const proxies = [];
    const found = [];
    veh.group.traverse((o) => {
      if (o && o.isSpotLight) found.push(o);
    });
    for (let i = 0; i < found.length; i++) {
      const spot = found[i];
      const parent = spot.parent;
      if (!parent) continue;
      const anchor = new THREE.Object3D();
      anchor.name = `${spot.name || 'VehicleHeadSpot'}_Anchor`;
      anchor.position.copy(spot.position);
      anchor.quaternion.copy(spot.quaternion);
      anchor.scale.copy(spot.scale);
      anchor.userData.keepWorldLayer = true;
      parent.add(anchor);
      parent.remove(spot);
      const target = spot.target || null;
      if (target) {
        if (!target.parent) parent.add(target);
        target.userData.keepWorldLayer = true;
      }
      proxies.push({ spot, anchor, target });
    }
    veh._spotProxies = proxies;
  };

  // 载具 1：双座两轮槽（九号潮改电驴 + 6 款经典/性能/赛博摩托车懒加载实例 + Honda City 折叠小摩托 Motocompo）
  const setupTwoWheelerLayers = (veh, name) => {
    if (!veh?.group) return veh;
    veh.group.name = name;
    if (veh.parts?.headBeam) veh.parts.headBeam.userData.keepWorldLayer = true;
    if (veh.parts?.groundBeam) veh.parts.groundBeam.userData.keepWorldLayer = true;
    if (veh.parts?.headSpot?.target) veh.parts.headSpot.target.userData.keepWorldLayer = true;
    if (Array.isArray(veh.parts?.hazardGlows)) {
      for (const g of veh.parts.hazardGlows) if (g?.userData) g.userData.keepWorldLayer = true;
    }
    proxyVehicleSpotLights(veh);
    playerDynamicRoot.add(veh.group);
    return veh;
  };
  let currentNinebotMods = progressStore?.getNinebotMods?.() || null;
  const getSavedNinebotMods = () => currentNinebotMods || progressStore?.getNinebotMods?.() || null;
  const getSavedVehicleMods = (id) => (id ? progressStore?.getVehicleMods?.(id) || null : null);
  const getSavedStallLevel = (id) => (id && isStallVehicle(id) ? Number(progressStore?.getStallLevel?.(id)) || 1 : 1);
  const getTwoWheelerHandling = (id) =>
    getModifiedVehicleHandling(id, getSavedVehicleMods(id), id === 'ninebot' ? getSavedNinebotMods() : null);
  const getFourWheelerHandling = (id) =>
    getModifiedVehicleHandling(id, getSavedVehicleMods(id), null);

  function applyVehicleModsToInst(id, inst, overrideMods = null, overrideStallLevel = null, overridePlate = null) {
    if (!id || !inst) return;
    const mods = overrideMods && typeof overrideMods === 'object' ? overrideMods : getSavedVehicleMods(id);
    const savedPlate = readVehiclePlate(progressStore, id);
    const plateText = overridePlate?.plateText ?? savedPlate.plateText;
    const plateStyle = overridePlate?.plateStyle ?? savedPlate.plateStyle;
    const stallLevel =
      overrideStallLevel != null && Number.isFinite(Number(overrideStallLevel))
        ? Number(overrideStallLevel)
        : getSavedStallLevel(id);
    const stallOpen = Boolean(
      isStallVehicle(id) &&
        (inst.getStallOpen?.() || inst.getAwningOpen?.() || (id === activeCarId && C.popupProgress > 0.25))
    );
    try {
      applyVehicleMods3D(inst, id, mods, {
        plateText,
        plateStyle,
        stallOpen,
        stallLevel,
        ninebotMods: id === 'ninebot' ? getSavedNinebotMods() : null,
      });
    } catch (err) {
      console.warn('[PlayerController] applyVehicleMods failed:', id, err);
    }
  }

  // 将当前激活载具的车头聚光灯参数（世界坐标/朝向/光色/光强/光锥参数）无损同步至全局唯一常驻 SpotLight
  const syncSharedHeadSpot = () => {
    const curCar = C.deployed ? getActiveCar() : null;
    const curBike = B.deployed ? bike : null;
    let firstVeh = curCar;
    let secondVeh = curBike;
    if (mode === 'ride') {
      firstVeh = curBike;
      secondVeh = curCar;
    }
    let activeVeh = null;
    let activeProxy = null;
    for (let c = 0; c < 2; c++) {
      const v = c === 0 ? firstVeh : secondVeh;
      if (!v || !v.group || !v.group.visible || !Array.isArray(v._spotProxies)) continue;
      for (let j = 0; j < v._spotProxies.length; j++) {
        const p = v._spotProxies[j];
        if (p.spot && p.spot.visible && p.spot.intensity > 0.001) {
          activeVeh = v;
          activeProxy = p;
          break;
        }
      }
      if (activeProxy) break;
    }
    sharedHeadSpot.visible = true;
    if (!activeProxy) {
      sharedHeadSpot.intensity = 0;
      return;
    }
    const { spot, anchor, target } = activeProxy;
    activeVeh.group.updateMatrixWorld(true);
    anchor.getWorldPosition(_spotWorldPos);
    sharedHeadSpot.position.copy(_spotWorldPos);
    sharedHeadSpot.updateMatrixWorld(true);
    if (target) {
      target.getWorldPosition(_spotTargetWorldPos);
      sharedHeadSpotTarget.position.copy(_spotTargetWorldPos);
      sharedHeadSpotTarget.updateMatrixWorld(true);
    }
    sharedHeadSpot.color.copy(spot.color);
    sharedHeadSpot.intensity = spot.intensity;
    sharedHeadSpot.distance = spot.distance;
    sharedHeadSpot.angle = spot.angle;
    sharedHeadSpot.penumbra = spot.penumbra;
    sharedHeadSpot.decay = spot.decay;
  };

  const motoFactories = {
    ninebot: (mats) => createNinebotScooter(mats, { isRemote: false, mods: getSavedNinebotMods() }),
    ...classicMotoFactories,
    ...performanceMotoFactories,
  };
  // 全部两轮车按需懒加载构造（开局 0 辆预创建，消除多余几何/贴图/SpotLight 启动开销）
  const twoWheelers = {};
  let activeBikeId = 'ninebot';
  let bike = null;
  let motocompo = null;
  let savedDeliveryState = null;
  const isMotocompoActive = () => Boolean(motocompo && bike === motocompo);
  const isTwoWheeler = (id) =>
    !REMOVED_VEHICLE_SET.has(id) &&
    (id === 'ninebot' || Object.hasOwn(motoFactories, id) || isTwoWheelerVehicle(id));
  const MOTOCOMPO_DIMS = Object.freeze({
    width: 0.48,
    length: 1.18,
    height: 0.92,
    halfW: 0.24,
    halfL: 0.59,
    wheelBase: 0.84,
    wheelR: 0.158,
    seatY: 0.62,
    radius: 0.36,
  });
  // 闲置载具池 LRU 回收（最多保留当前激活 + 最近 2 台未召唤载具，彻底防止车库试驾 19 车常驻 VRAM OOM）
  const fourWheelers = {};
  let activeCarId = 'ae86';
  const prewarmedVehicles = new Set();
  const MAX_IDLE_VEHICLES = 2;
  const vehicleLruOrder = []; // { kind: 'car' | 'bike', id: string }

  function touchVehicleLRU(kind, id) {
    for (let i = vehicleLruOrder.length - 1; i >= 0; i--) {
      if (vehicleLruOrder[i].kind === kind && vehicleLruOrder[i].id === id) {
        vehicleLruOrder.splice(i, 1);
      }
    }
    vehicleLruOrder.push({ kind, id });
  }

  function disposeCachedVehicle(veh) {
    if (!veh) return;
    if (veh.group?.parent) veh.group.parent.remove(veh.group);
    if (typeof veh.dispose === 'function') {
      try { veh.dispose(); } catch {}
    } else if (veh.group) {
      safeDisposeInstance(veh.group, { removeFromParent: true });
    }
  }

  function evictIdleVehiclesLRU() {
    const idleEntries = [];
    for (let i = 0; i < vehicleLruOrder.length; i++) {
      const entry = vehicleLruOrder[i];
      if (entry.kind === 'car') {
        const inst = fourWheelers[entry.id];
        if (!inst) continue;
        if (entry.id === activeCarId || (inst.group && inst.group.visible)) continue;
        idleEntries.push(entry);
      } else {
        const inst = twoWheelers[entry.id];
        if (!inst) continue;
        if (entry.id === activeBikeId || inst === bike || (inst.group && inst.group.visible)) continue;
        idleEntries.push(entry);
      }
    }
    let excess = idleEntries.length - MAX_IDLE_VEHICLES;
    for (let i = 0; i < idleEntries.length && excess > 0; i++) {
      const target = idleEntries[i];
      if (target.kind === 'car') {
        const inst = fourWheelers[target.id];
        delete fourWheelers[target.id];
        disposeCachedVehicle(inst);
      } else {
        const inst = twoWheelers[target.id];
        delete twoWheelers[target.id];
        disposeCachedVehicle(inst);
      }
      prewarmedVehicles.delete(target.id);
      const idx = vehicleLruOrder.indexOf(target);
      if (idx >= 0) vehicleLruOrder.splice(idx, 1);
      excess--;
    }
  }

  function ensureTwoWheeler(id) {
    const key = isTwoWheeler(id) ? id : 'ninebot';
    if (!twoWheelers[key]) {
      const factory = motoFactories[key] || motoFactories.ninebot;
      const inst = factory(engine.materials);
      const nodeName = key === 'ninebot' ? 'PlayerNinebot' : `PlayerMoto_${key}`;
      setupTwoWheelerLayers(inst, nodeName);
      if (key === 'ninebot') {
        const mods = getSavedNinebotMods();
        if (mods) inst.applyMods?.(mods);
      }
      applyVehicleModsToInst(key, inst);
      if (inst.group) inst.group.visible = false;
      inst.setHeadlights?.(false);
      inst.setHazards?.(false);
      twoWheelers[key] = inst;
      touchVehicleLRU('bike', key);
      evictIdleVehiclesLRU();
    } else {
      touchVehicleLRU('bike', key);
    }
    return twoWheelers[key];
  }
  function getActiveBikeDims() {
    if (isMotocompoActive()) return MOTOCOMPO_DIMS;
    const d = bike?.dims || bike?.DIMS;
    if (d) {
      const width = Number(d.width) || 0.78;
      const length = Number(d.length) || 2.0;
      const height = Number(d.height) || 1.16;
      return {
        width,
        length,
        height,
        halfW: Number(d.halfW) || width * 0.5,
        halfL: Number(d.halfL) || length * 0.5,
        wheelBase: Number(d.wheelBase) || 1.38,
        wheelR: Number(d.wheelR) || 0.30,
        seatY: Number(d.seatY) || 0.76,
        radius: Number(d.radius) || Math.max(0.42, width * 0.52),
      };
    }
    return {
      width: Number(NINEBOT_DIMS.width) || 0.72,
      length: Number(NINEBOT_DIMS.length) || 1.88,
      height: Number(NINEBOT_DIMS.height) || 1.08,
      halfW: Number(NINEBOT_DIMS.halfW) || 0.36,
      halfL: Number(NINEBOT_DIMS.halfL) || 0.94,
      wheelBase: NINEBOT_DIMS.wheelBase,
      wheelR: NINEBOT_DIMS.wheelR,
      seatY: NINEBOT_DIMS.seatY,
      radius: NINEBOT_DIMS.radius,
    };
  }
  const motoHudNames = {
    ninebot: '九号猎户座',
    supercub: 'SUPER CUB 110',
    vespa: 'VESPA 150',
    cb400: 'HONDA CB400 SF',
    fatboy: 'HARLEY FAT BOY',
    ninjah2: 'KAWASAKI NINJA H2',
    kaneda: '龙城赤影 CYBER',
  };
  const getActiveBikeLabel = () => {
    if (isMotocompoActive()) return 'Motocompo';
    if (activeBikeId === 'ninebot') return '九号电驴';
    return getVehicleDef(activeBikeId)?.name || '摩托车';
  };
  const getActiveBikeHudName = () => {
    if (isMotocompoActive()) return 'Motocompo';
    return motoHudNames[activeBikeId] || getActiveBikeLabel();
  };

  const setupFourWheelerLayers = (veh, name) => {
    veh.group.name = name;
    veh.group.rotation.order = 'YXZ';
    if (veh.parts.beamL) veh.parts.beamL.userData.keepWorldLayer = true;
    if (veh.parts.beamR) veh.parts.beamR.userData.keepWorldLayer = true;
    if (veh.parts.headSpotLight?.target) veh.parts.headSpotLight.target.userData.keepWorldLayer = true;
    if (Array.isArray(veh.parts.hazardGlows)) {
      for (const g of veh.parts.hazardGlows) if (g?.userData) g.userData.keepWorldLayer = true;
    }
    proxyVehicleSpotLights(veh);
    playerDynamicRoot.add(veh.group);
  };

  // 全部四轮车按需懒加载构造（匹配 ensureTwoWheeler 模式，省去启动时闲置车建模与显存占用）
  const fourWheelerFactories = {
    ...collectorFactories,
    ae86: (mats) => createAE86(mats),
    miniev: (mats) => createWulingMiniEV(mats),
    nightvan: (mats) => createGubuNightVan(mats),
    flowertruck: (mats) => createFlowerTruck(mats),
    e100: (mats) => createBaojunE100(mats),
    yepcamp: (mats) => createYepCamper(mats),
  };
  const fourWheelerNames = {
    ae86: 'PlayerAE86',
    miniev: 'PlayerWulingMiniEV',
    nightvan: 'PlayerGubuNightVan',
    flowertruck: 'PlayerLiujiangFlowerTruck',
    e100: 'PlayerBaojunE100',
    yepcamp: 'PlayerYepCamper',
  };

  function ensureFourWheeler(id) {
    const key = Object.hasOwn(fourWheelerFactories, id) ? id : 'ae86';
    if (!fourWheelers[key]) {
      const inst = fourWheelerFactories[key](engine.materials);
      setupFourWheelerLayers(inst, fourWheelerNames[key] || inst.group.name || `PlayerCar_${key}`);
      applyVehicleModsToInst(key, inst);
      if (inst.group) inst.group.visible = false;
      inst.setHeadlights?.(false);
      inst.setHazards?.(false);
      fourWheelers[key] = inst;
      touchVehicleLRU('car', key);
      evictIdleVehiclesLRU();
    } else {
      touchVehicleLRU('car', key);
    }
    return fourWheelers[key];
  }

  const getActiveCar = () => fourWheelers[activeCarId] || null;
  const ensureActiveCar = () => ensureFourWheeler(activeCarId);
  const getActiveCarDims = () => getActiveCar()?.DIMS ?? AE86_DIMS;
  const getActiveCarLabel = () => (activeCarId === 'ae86' ? 'AE86' : getVehicleDef(activeCarId)?.name || activeCarId);
  const hudNames = {
    yepcamp: '悦也 · 窑埠露营',
    e100: '宝骏 E100',
    ae86: 'TRUENO AE86',
    miniev: '五菱 MINIEV',
    nightvan: '谷埠街夜宵车',
    flowertruck: '柳江花铺',
    r34: 'R34 GT-R',
    rx7: 'RX-7 FD3S',
    countach: 'Countach LP 400',
    citymoto: 'City ＋ Motocompo',
    nvision74: 'N Vision 74',
    silvershuttle: '柳江银梭',
  };
  const getActiveCarHudName = () => hudNames[activeCarId] ?? getActiveCarLabel();
  const isFourWheeler = (id) => !REMOVED_VEHICLE_SET.has(id) && Object.hasOwn(fourWheelerFactories, id);
  const normalizeVehicleId = (id) =>
    id === 'car' ? 'ae86' : id === 'bike' ? 'ninebot' : isFourWheeler(id) ? id : isTwoWheeler(id) ? id : 'ninebot';

  // 非阻塞载具后台预热（分帧构建几何 + 异步并行预编译材质着色器；完全隐形零闪屏，不改变场景光源数）
  const prewarmTimers = new Set();
  const prewarmIdleHandles = new Set();
  let idlePrewarmScheduled = false;
  function prewarmVehicle(id, { splitCompile = false } = {}) {
    if (disposed || !id || REMOVED_VEHICLE_SET.has(id)) return false;
    const vType = normalizeVehicleId(id);
    if (prewarmedVehicles.has(vType)) return false;
    prewarmedVehicles.add(vType);
    let inst = null;
    try {
      inst = isFourWheeler(vType) ? ensureFourWheeler(vType) : ensureTwoWheeler(vType);
    } catch (_err) {
      prewarmedVehicles.delete(vType);
      return false;
    }
    const runCompile = () => {
      if (disposed) return;
      if (inst?.group && typeof engine.compileForScene === 'function') {
        try {
          engine.compileForScene(inst.group)?.catch?.(() => {});
        } catch (_err) {
          /* ignore */
        }
      }
    };
    if (splitCompile) {
      if (typeof requestIdleCallback === 'function') {
        const handle = requestIdleCallback(() => {
          prewarmIdleHandles.delete(handle);
          runCompile();
        }, { timeout: 1500 });
        prewarmIdleHandles.add(handle);
      } else {
        const tid = setTimeout(() => {
          prewarmTimers.delete(tid);
          runCompile();
        }, 120);
        prewarmTimers.add(tid);
      }
    } else {
      runCompile();
    }
    return true;
  }
  function scheduleIdleStarterPrewarm() {
    if (disposed || idlePrewarmScheduled) return;
    idlePrewarmScheduled = true;
    const queue = ['ninebot', 'ae86'];
    const scheduleStep = () => {
      if (disposed || !queue.length) return;
      const runNext = () => {
        if (disposed || !queue.length) return;
        prewarmVehicle(queue.shift(), { splitCompile: true });
        if (queue.length) {
          const tid = setTimeout(() => {
            prewarmTimers.delete(tid);
            scheduleStep();
          }, 2200);
          prewarmTimers.add(tid);
        }
      };
      if (typeof requestIdleCallback === 'function') {
        const handle = requestIdleCallback(() => {
          prewarmIdleHandles.delete(handle);
          runNext();
        }, { timeout: 2000 });
        prewarmIdleHandles.add(handle);
      } else {
        runNext();
      }
    };
    const tid = setTimeout(() => {
      prewarmTimers.delete(tid);
      scheduleStep();
    }, 4500);
    prewarmTimers.add(tid);
  }

  // 数据驱动底盘手感配置表（一套物理引擎 + 每车独立参数）
  const baseScooterHandling = getVehicleHandling('ninebot');
  const miniHandling = { ...baseScooterHandling, maxSpeed: 6.2, boostSpeed: 7.8, accel: 3.8, canWheelie: false, wheelieMax: 0 };
  let bikeHandling = getTwoWheelerHandling(activeBikeId);
  let carHandling = getFourWheelerHandling(activeCarId);
  let weatherGrip = 1.0;

  // 九号潮改实时同步（漆面/底盘灯/风挡/尾翼/极速解锁）
  function applyNinebotMods(mods) {
    const nextMods = mods && typeof mods === 'object' ? { ...mods } : progressStore?.getNinebotMods?.() || null;
    currentNinebotMods = nextMods;
    if (nextMods && twoWheelers.ninebot) {
      twoWheelers.ninebot.applyMods?.(nextMods);
      applyVehicleModsToInst('ninebot', twoWheelers.ninebot);
    }
    if (activeBikeId === 'ninebot' && !isMotocompoActive()) {
      bikeHandling = getTwoWheelerHandling('ninebot');
    }
    return nextMods;
  }

  // 全 18 车通用潮改（车漆/拉花/底盘灯/车牌/彩烟/喇叭/性能套件/摆摊 Lv.1-5）实时同步
  function applyVehicleMods(vehicleId, mods = null, stallLevel = null, plateInfo = null) {
    const vid = normalizeVehicleId(vehicleId || activeCarId);
    if (isFourWheeler(vid)) {
      const inst = fourWheelers[vid] || null;
      if (inst) applyVehicleModsToInst(vid, inst, mods, stallLevel, plateInfo);
      if (vid === activeCarId) {
        carHandling = getModifiedVehicleHandling(vid, mods || getSavedVehicleMods(vid), null);
        driftSmoke.setSmokeColor?.(getVehicleSmokeId(mods || getSavedVehicleMods(vid)));
        syncVehicleColliders();
      }
    } else if (isTwoWheeler(vid)) {
      const inst = twoWheelers[vid] || null;
      if (inst) applyVehicleModsToInst(vid, inst, mods, stallLevel, plateInfo);
      if (vid === activeBikeId && !isMotocompoActive()) {
        bikeHandling = getModifiedVehicleHandling(
          vid,
          mods || getSavedVehicleMods(vid),
          vid === 'ninebot' ? getSavedNinebotMods() : null
        );
      }
    }
    return true;
  }

  // 轻量 0 动态光源载具召唤光环 VFX（支持 Phase 2 召唤特效装扮）
  let summonVfxRing = null;
  let summonVfxMat = null;
  let summonVfxTimer = 0;
  let summonVfxBaseRadius = 1.6;
  function playSummonVfxAt(x, y, z, radius = 1.6) {
    const vfxId = progressStore?.getEquippedCosmetics?.()?.summonVfx || '';
    if (!vfxId) return;
    const def = getSummonVfxDef(vfxId);
    if (!def || !def.colorHex) return;
    if (!summonVfxRing) {
      const geo = new THREE.RingGeometry(0.62, 1.0, 28);
      geo.rotateX(-Math.PI * 0.5);
      summonVfxMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(def.colorHex),
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      summonVfxRing = new THREE.Mesh(geo, summonVfxMat);
      summonVfxRing.name = 'PlayerSummonVfxRing';
      summonVfxRing.visible = false;
      summonVfxRing.userData.obstacle = false; // collision-allow-passthrough: vehicle summon vfx
      summonVfxRing.userData.walkable = false;
      summonVfxRing.userData.skipAnimeOutline = true;
      playerDynamicRoot.add(summonVfxRing);
    }
    summonVfxMat.color.set(def.colorHex);
    summonVfxRing.position.set(x, y + 0.08, z);
    summonVfxBaseRadius = Math.max(1.0, Number(radius) || 1.6);
    summonVfxRing.scale.setScalar(summonVfxBaseRadius * 0.5);
    summonVfxRing.visible = true;
    summonVfxTimer = 0.85;
  }
  function updateSummonVfx(dt) {
    if (!summonVfxRing || summonVfxTimer <= 0) return;
    summonVfxTimer = Math.max(0, summonVfxTimer - dt);
    const p = 1 - summonVfxTimer / 0.85;
    summonVfxRing.scale.setScalar(summonVfxBaseRadius * (0.45 + p * 1.45));
    summonVfxRing.rotation.y += dt * 3.8;
    if (summonVfxMat) summonVfxMat.opacity = Math.max(0, (1 - p) * 0.88);
    if (summonVfxTimer <= 0) summonVfxRing.visible = false;
  }

  // 外部无人机/过场相机覆盖开关（开启时跳过 PlayerController 自身相机与第一人称视角手部写入并保持第三人称人物完整可见）
  let cameraOverride = false;
  function setCameraOverride(on) {
    const next = Boolean(on);
    if (cameraOverride === next) return cameraOverride;
    cameraOverride = next;
    vmState = '';
    if (cameraOverride) {
      clearAllKeys();
      input?.cancelDrag();
      try {
        if (document.pointerLockElement === canvas && document.exitPointerLock) {
          document.exitPointerLock();
        }
      } catch {
        /* ignore */
      }
      syncFirstPersonVisibility(false, false);
    } else {
      const tempThirdExit = view === 'first' && !indoorLocked && emote && !FP_GESTURES.has(emote.def.id);
      const wantFp = view === 'first' && !photo && !tempThirdExit;
      const wantFpArms = wantFp && mode === 'foot' && !externalRide;
      syncFirstPersonVisibility(wantFp, wantFpArms);
      if (wantFp && mode === 'foot' && !externalRide) {
        _fpEye.set(
          pos.x + Math.sin(facing) * 0.03,
          pos.y + avatar.userData.standingEyeHeight - crouchW * 0.32,
          pos.z + Math.cos(facing) * 0.03
        );
        updateFirstPerson(0.016, _fpEye, facing);
        if (wantFpArms) {
          fpArms.update(
            0.016,
            {
              speed: 0,
              grounded,
              crouch: crouchW,
              gesture: emote ? emote.def.id : null,
              gestureT: emote ? emote.t : 0,
              gestureW: emote ? emote.w : 0,
              parkour: null,
            },
            engine.camera
          );
        }
      } else if (!wantFp && !photo && mode === 'foot' && !externalRide && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
        updateCamera(0.016, pos.x, pos.y, pos.z, camDist, 1.55 - crouchW * 0.3, 0.35);
      }
    }
    return cameraOverride;
  }

  // 九号蓝牙感应自动解锁（步行靠近 4.5m 触发 1.1s 日行灯+双闪迎宾与专属提示音，12s 冷却防刷屏）
  let ninebotUnlockCooldown = 0;
  let wasNearParkedNinebot = false;

  // 全局强制室内第一人称锁定状态（露天甲板/停泊游艇支持 forceFirstPerson: false，允许第三人称与 V 键自由切换）
  let indoorLocked = false;
  let indoorForceFirstPerson = true;
  let savedOutdoorView = 'third';
  let indoorFov = 70;
  let indoorMaxWalkSpeed = 2.35;
  let indoorBounds = null;
  let indoorFloorY = null;
  let lastIndoorCeilingY = null;
  let beforeTeleportHandler = null;
  let beforeExternalRideHandler = null;

  // 多层室内（复式楼梯/二层阁楼/挑高甲板）高度分层碰撞与楼层采样（严格限定于室内 roomBounds，100% 兼容 1802 等单层室内）
  const INDOOR_JUMP_V = 4.3;
  const _indoorSurfaceOut = { floorY: 0, ceilingY: null, onStair: false, onUpperFloor: false };

  function isIndoorObstacleActiveAtY(b, refY) {
    if (!b) return false;
    const hasMin = Number.isFinite(b.yMin);
    const hasMax = Number.isFinite(b.yMax);
    if (!hasMin && !hasMax) return true;
    const oMin = hasMin ? b.yMin : -Infinity;
    const oMax = hasMax ? b.yMax : Infinity;
    return refY + 1.62 > oMin && refY + 0.10 < oMax;
  }

  function sampleIndoorSurface(x, z, refY, bounds, fallbackFloorY) {
    const baseY = Number.isFinite(bounds?.minY)
      ? bounds.minY
      : Number.isFinite(fallbackFloorY)
        ? fallbackFloorY
        : refY;
    const roomCeilY = Number.isFinite(bounds?.ceilingY)
      ? bounds.ceilingY
      : Number.isFinite(bounds?.maxY)
        ? bounds.maxY
        : null;
    const maxReachY = refY + 0.65;
    let bestY = baseY;
    let onStair = false;
    let onUpperFloor = false;
    let ceilY = roomCeilY;

    const stairLists = [bounds?.stairs, bounds?.ramps];
    for (let li = 0; li < stairLists.length; li++) {
      const list = stairLists[li];
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!s) continue;
        const axisX = s.axis === 'x';
        const padX = axisX ? 0.06 : 0;
        const padZ = axisX ? 0 : 0.06;
        if (x < s.minX - padX || x > s.maxX + padX || z < s.minZ - padZ || z > s.maxZ + padZ) continue;
        const denom = s.endCoord - s.startCoord;
        const coord = axisX ? x : z;
        const t = Math.abs(denom) > 1e-4 ? THREE.MathUtils.clamp((coord - s.startCoord) / denom, 0, 1) : 0;
        const sy = s.startY + (s.endY - s.startY) * t;
        if (sy <= maxReachY && sy >= bestY - 1e-4) {
          bestY = sy;
          onStair = true;
          onUpperFloor = false;
        }
      }
    }

    const deckLists = [bounds?.upperFloors, bounds?.decks];
    for (let li = 0; li < deckLists.length; li++) {
      const list = deckLists[li];
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const d = list[i];
        if (!d || !Number.isFinite(d.y)) continue;
        if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
        if (d.y <= maxReachY) {
          if (d.y >= bestY - 1e-4) {
            bestY = d.y;
            onUpperFloor = true;
            onStair = false;
          }
        } else {
          const slabThick = Number.isFinite(d.thickness) ? Math.max(0.06, d.thickness) : 0.16;
          const underY = d.y - slabThick;
          if (ceilY === null || underY < ceilY) ceilY = underY;
        }
      }
    }

    _indoorSurfaceOut.floorY = bestY;
    _indoorSurfaceOut.ceilingY = ceilY;
    _indoorSurfaceOut.onStair = onStair;
    _indoorSurfaceOut.onUpperFloor = onUpperFloor;
    return _indoorSurfaceOut;
  }
  // 外部载具/轨交接管控制器（例如龙城云轨：无缝步行/落座观景/车外电影视角）
  let externalRide = null;
  let externalWatercraftPose = null;
  let externalAvatarHidden = false;
  let externalUnstuckHandler = null;
  const _externalAnimScratch = {};

  // AE86 后轮轻量白色胎烟对象池（1 Draw Call，静止零开销）
  const driftSmoke = createDriftSmokeSystem({ poolSize: 44 });
  playerDynamicRoot.add(driftSmoke.mesh);

  // 两轮高速撞飞喜剧特效对象池（火花 + 落地粉尘 + 头顶旋转金星；静止 0 Draw Call）
  const crashFX = createCrashLaunchFX(playerDynamicRoot);
  const crashHeadPos = new THREE.Vector3();
  let crashLaunch = null; // null | { phase: 'air'|'slide'|'getup', timer, phaseTimer, vx, vz, vy, yaw, pitch, roll, pitchRate, rollRate, bouncedWall, restoreFirstPerson, lastSafeLand, slideDur, getupDur, landedY }
  let pickupBike = null; // null | { t, dur, startLean, startX, startZ, standX, standY, standZ, faceYaw, soundPlayed, dustPlayed, kickstandDown }
  let crashCooldown = 0;
  let bikeImpactCarrySpeed = 0;
  let bikeImpactCarryTimer = 0;
  let crashLaunchCount = 0;
  let lastCrashLaunchSpeed = 0;
  let crashShakeT = 0;

  const pos = new THREE.Vector3(spawn.x, spawn.y, spawn.z);
  const vel = new THREE.Vector2(0, 0);
  let velY = 0;
  let grounded = true;
  let footFallPeakY = spawn.y;
  let updraftSampler = typeof sampleUpdraft === 'function' ? sampleUpdraft : null;
  let antiGravActive = false;
  let antiGravSafeFallTimer = 0;
  let antiGravLastCenter = null;
  function setUpdraftSampler(fn) {
    updraftSampler = typeof fn === 'function' ? fn : null;
  }
  const HIGH_FALL_KO_DROP = 5.5;
  let facing = Number.isFinite(spawn.yaw) ? spawn.yaw : 0;
  let camYaw = facing;
  avatar.rotation.y = facing;
  let camPitch = Number.isFinite(spawn.pitch) ? THREE.MathUtils.clamp(spawn.pitch, -0.82, 1.1) : 0.22;
  let camDist = 4.4;
  let curDist = camDist;
  let compressedWalkView = false;
  let measuredSpeed = 0;
  let enabled = true;
  let jumpQueued = false;
  let coyoteTimer = 0; // 离地后仍可起跳的土狼时间窗口（0.11s）
  let jumpBufferTimer = 0; // Space 按下后跳跃预输入缓冲窗口（0.12s）
  let airDiveUsed = false; // 单次滞空限 1 次空中扑跃
  let diveLandingGrace = 0; // 扑跃刚结束且即将着地时仍衔接腹滑
  let diveDirX = 0;
  let diveDirZ = 1;
  let stumbleTimer = 0; // 受击失衡剩余时长
  let stumbleDur = 0.55;
  let stumbleT = 0;
  let stumbleSide = 1;
  let stumbleFreeFlight = false; // 喜剧高抛击飞态（低水平阻尼，真实抛物线飞进柳江！）
  let coursePhysics = null; // 水上冲关专属街机流体物理配置（离开赛场后自动置 null，零污染大世界步行）
  let waterSplashActive = false; // 落水喜剧扑腾态
  let waterSplashT = 0;
  // 泳池畅游系统状态（巴厘岛蓝宝石无边泳池：走下入水台阶或跃入池边即平滑入水，支持蛙泳/自由泳/靠边 Space 上岸与全员联机同步）
  let poolSwimSampler = null;
  let poolSwimRippleHandler = null;
  let swimming = false;
  let swimSprint = false;
  let swimWaterY = 0;
  let swimFloorY = 0;
  let swimDeckY = 0;
  let swimNearEdge = false;
  let swimExitWorld = null;
  let swimBasinId = null;
  let swimCanDive = false;
  let swimBobT = 0;
  let slideYaw = null;
  let swimDive = 0; // metres below the normal swimming pose, provided only by a deep basin
  let swimHopCooldown = 0;
  let swimStrokeAudioT = 0;
  const SWIM_EYE_SUBMERGE = 1.14;
  const SWIM_SPEED_NORMAL = 3.1;
  const SWIM_SPEED_SPRINT = 5.0;
  let activePlatformSurf = null; // 当前脚下动态平台地表缓存
  let platformVelX = 0; // 当前平台瞬时水平速度 X（carryX + 切向速度）
  let platformVelZ = 0; // 当前平台瞬时水平速度 Z（carryZ + 切向速度）
  const externalCamFx = {
    fovOffset: 0,
    rollRad: 0,
    speedBlur: 0,
    shake: 0,
    curRoll: 0,
  };
  // 萝卜洲 Club 2.0 醉酒物理态（>=55% 时步行轻度可操控 S 形醉步晃摆 + ±3.8° 温柔微醺镜头倾斜，清醒/上车/骑行自动回正 0°）
  let drunkLevel = 0;
  let drunkPhase = 0;
  let drunkRollCur = 0;
  let landed = false;
  let lastFacing = facing;
  // 全城通用跑酷与攀爬状态机（仅室外步行态生效）
  let parkour = null; // null | { state: 'vault'|'hang'|'mantle'|'slide'|'roll'|'wallkick'|'dive', t, dur, side, ... }
  let wallKickUsed = false;
  let canParkourHint = null;
  let parkourProbeTimer = 0;
  let parkourSideFlip = 1;
  let lastMouseT = 0;
  // 驾驶/骑行氮气冲刺槽 + 车流擦身连击 + 两轮翘头平衡连击
  let trafficNearMissSampler = null;
  let nearMissCombo = 0;
  let nearMissComboTimer = 0;
  let nearMissCheckCooldown = 0;
  let wheelieStreakSec = 0;
  let wheelieStreakTier = 0;
  let wheelieNextRewardSec = 1.8;
  let mode = 'foot'; // 'foot' | 'ride' | 'drive'
  let activeSeatIndex = 0;
  let fovBase = FOV_DEFAULT;
  try {
    const saved = Number(localStorage.getItem('lz-fov'));
    if (saved >= 40 && saved <= 100) fovBase = saved;
  } catch (err) {
    /* 无本地存储 */
  }
  let view = 'third'; // third | first
  let photo = false;
  let crouch = false;
  let crouchW = 0;
  let emote = null; // { def, t, w, stopping }
  let inputLocked = false; // 轮盘等界面打开时屏蔽移动
  let movementLocked = false; // 钓鱼收线 / 电玩城套圈等小游戏期间锁定移动与驾驶，不阻断画面渲染
  const isControlLocked = () => inputLocked || movementLocked || cameraOverride;
  let speedBlur = 0; // 0..1 速度模糊强度（对接引擎 GPU SpeedBlurPass & HUD 边缘动态模糊/速度线）
  let accelSurge = 0; // 0..1 真实加速度爆发与冲刺推背项
  let isBoosting = false; // Shift 加速冲刺态
  let accelCamPull = 0; // 加速时镜头平滑后拉距离（米）
  let prevVehicleSpeed = 0;
  let allowMultiVehicle = false; // 默认严格单活跃载具；仅作者导演模式可开启多车同框
  let autoRecallCheckT = 0;
  const AUTO_RECALL_DIST = 200;
  const listeners = new Set();
  const emit = (type, data) => {
    for (const fn of listeners) fn(type, data);
  };
  // 拍照模式镜头
  const photoCam = { yaw: 0, pitch: 0.25, dist: 3.2, h: 1.1 };

  // ---------- 懒加载同乘伙伴池（最多 3 人，0 启动开销） ----------
  const passengerPool = []; // StreetAvatar[]
  const bikeSeats = [null, null]; // 'player' | poolIdx | null
  const carSeats = [null, null, null, null]; // 'player' | poolIdx | null

  function getOrCreatePassenger(poolIdx) {
    if (!passengerPool[poolIdx]) {
      const look = PASSENGER_LOOKS[poolIdx % PASSENGER_LOOKS.length];
      const av = createStreetAvatar(engine.materials, look);
      av.name = `PassengerAvatar_${poolIdx}`;
      passengerPool[poolIdx] = av;
    }
    return passengerPool[poolIdx];
  }

  function countOccupants(occ) {
    let n = 0;
    for (let i = 0; i < occ.length; i++) if (occ[i] !== null) n++;
    return n;
  }

  function getActiveOccupancy() {
    if (mode === 'drive') return carSeats;
    if (mode === 'ride') return bikeSeats;
    return null;
  }

  function getActiveVehicleObj() {
    if (mode === 'drive') return ensureActiveCar();
    if (mode === 'ride') return bike || ensureTwoWheeler(activeBikeId);
    return null;
  }

  function attachAvatarToSeat(av, seatObj, vType) {
    seatObj.mount.add(av);
    const defaultY = isTwoWheeler(vType) ? (bike?.riderPose ? (Number(bike.riderPose.seatY) || 0.78) - 0.78 : 0.01) : 0;
    av.position.set(0, seatObj.occupantOffsetY ?? defaultY, seatObj.occupantOffsetZ ?? 0);
    av.rotation.set(seatObj.occupantPitch ?? 0, 0, 0);
    av.visible = true;
  }

  function clearVehiclePassengers(vType) {
    const occ = isFourWheeler(vType) ? carSeats : bikeSeats;
    for (let i = 0; i < occ.length; i++) {
      const slot = occ[i];
      if (typeof slot === 'number') {
        const av = passengerPool[slot];
        if (av && av.parent) av.parent.remove(av);
        occ[i] = null;
      }
    }
  }

  const groundAt = (x, z) => {
    if (mapCtx && typeof mapCtx.sampleHeight === 'function') {
      const h = mapCtx.sampleHeight(x, z);
      if (Number.isFinite(h)) return h;
    }
    return 0;
  };
  const baseMove = (px, py, pz, tx, tz, r, step, opt = null) => {
    if (collision && typeof collision.resolveMove === 'function') return collision.resolveMove(px, py, pz, tx, tz, r, step, opt);
    return { x: tx, z: tz, y: groundAt(tx, tz), blocked: false, hitGuardrail: false };
  };
  // 单步移动：楼 / 墙 / 水 / 动态碰撞体（WorldCollision）→ 模型障碍（身体高度内）→ 防坠落（落差 > 1.2m 拦住）；挡住时沿切线/多角滑动
  const LEDGE_DROP = 1.2;
  const ESCAPE_DIRS_8 = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
  ];
  function stepMove(px, py, pz, tx, tz, r, stepUp, opt = {}) {
    if (!opt) opt = {};
    const bodyH = opt.bodyH || AVATAR_HEIGHT;
    const obsR = r * 0.85;
    // 步行障碍起算高度降至 0.24m（放行 15~22cm 常规台阶踢面，彻底消灭 0.24~0.38m 矮台/石缘穿脚盲区）；车辆保持 0.36m 避免刮停路缘接缝
    const obsFloor = opt.isVehicle ? 0.36 : 0.24;
    const startObsBlocked = obstacleGrid && obstacleGrid.blockedAt(px, pz, obsR, py + obsFloor, py + bodyH);
    const startCoreBlocked = startObsBlocked && obstacleGrid.blockedAt(px, pz, r * 0.35, py + obsFloor, py + bodyH);
    // 若起点确实卡在障碍内部，预先探测 8 方向自由脱困向量，严禁直接关闭全部障碍碰撞导致穿墙！
    let escapeDirX = 0;
    let escapeDirZ = 0;
    let hasEscapeDir = false;
    if (startObsBlocked) {
      const probeD = Math.max(0.35, obsR + 0.18);
      for (let i = 0; i < ESCAPE_DIRS_8.length; i++) {
        const ex = ESCAPE_DIRS_8[i][0];
        const ez = ESCAPE_DIRS_8[i][1];
        if (!obstacleGrid.blockedAt(px + ex * probeD, pz + ez * probeD, obsR * 0.85, py + obsFloor, py + bodyH)) {
          escapeDirX += ex;
          escapeDirZ += ez;
        }
      }
      const elen = Math.hypot(escapeDirX, escapeDirZ);
      if (elen > 1e-4) {
        escapeDirX /= elen;
        escapeDirZ /= elen;
        hasEscapeDir = true;
      }
    }
    const ok = (res) => {
      const x = res.x;
      const z = res.z;
      let gy = res.y;
      if (opt.guard && !res.isWaterVoid && gy < py - LEDGE_DROP) {
        // 区分真实高台边缘与微小网格接缝：向前多探 0.22m，若前方马上恢复平台高度则视为接缝
        const dx = x - px;
        const dz = z - pz;
        const d = Math.hypot(dx, dz);
        let seamBridged = false;
        if (d > 1e-4 && collision && typeof collision.sampleWalkableY === 'function') {
          const probe = collision.sampleWalkableY(x + (dx / d) * 0.22, z + (dz / d) * 0.22, py, { stepUp });
          if (probe && !probe.inWaterBlocked && Number.isFinite(probe.y) && probe.y >= py - LEDGE_DROP) {
            gy = probe.y;
            res.y = gy;
            seamBridged = true;
          }
        }
        if (!seamBridged) return false;
      }
      if (obstacleGrid) {
        // 使用当前与目标可行走高度中的较高者作为脚底基准，确保实心楼梯踢面完全位于 y0 之下，而真实墙体/栏杆/矮台稳稳拦住
        const footY = Math.max(py, gy);
        const y0 = footY + obsFloor;
        const y1 = footY + bodyH;
        if (obstacleGrid.blockedAt(x, z, obsR, y0, y1)) {
          // 若起点已擦碰/嵌入障碍，仅允许明显朝脱困方向退出（远离墙体），绝不允许继续向墙内穿行
          if (startObsBlocked) {
            const mdx = x - px;
            const mdz = z - pz;
            const mlen = Math.hypot(mdx, mdz);
            if (mlen > 1e-4) {
              const targetCoreBlocked = obstacleGrid.blockedAt(x, z, r * 0.35, y0, y1);
              if (startCoreBlocked && !targetCoreBlocked) return true;
              if (hasEscapeDir && (mdx * escapeDirX + mdz * escapeDirZ) / mlen > 0.35 && !targetCoreBlocked) {
                return true;
              }
            }
          }
          // 仅对步行真实高踢面实心楼梯做放行（严格禁止对车辆及普通斜坡/引桥触发，避免绕过 0.68~0.95m 护栏/矮墙）
          let onSteepStair = false;
          if (!opt.isVehicle && collision && typeof collision.sampleWalkableY === 'function') {
            let maxStairY = -Infinity;
            const dx = x - px;
            const dz = z - pz;
            const d = Math.hypot(dx, dz);
            if (d > 1e-4) {
              const ux = dx / d;
              const uz = dz / d;
              const maxClimb = stepUp + 0.1;
              for (const off of [0.42, -0.42, 0.68, -0.68]) {
                const probe = collision.sampleWalkableY(x + ux * off, z + uz * off, gy, { stepUp: maxClimb });
                if (probe && !probe.inWaterBlocked && Number.isFinite(probe.y)) {
                  const diff = probe.y - footY;
                  if (diff > 0.10 && diff <= maxClimb && probe.y > maxStairY) {
                    maxStairY = probe.y;
                  }
                }
              }
            }
            if (maxStairY > footY + 0.10) {
              const stairClearY = Math.min(footY + 0.72, Math.max(footY + 0.52, maxStairY + 0.24));
              if (!obstacleGrid.blockedAt(x, z, obsR, stairClearY, y1)) {
                onSteepStair = true;
              }
            }
          }
          if (!onSteepStair) return false;
        }
      }
      return true;
    };
    const res = baseMove(px, py, pz, tx, tz, r, stepUp, opt);
    if (ok(res)) return res;
    let hitGuardrail = !!res.hitGuardrail;
    const dx = tx - px;
    const dz = tz - pz;
    const dLen = Math.hypot(dx, dz);
    // 多方向滑动候选：世界 X/Z 轴 + ±45° / ±60° 斜墙切向投影，确保 45° 斜墙与弯道护栏丝滑滑行
    const candidates = [
      [tx, pz],
      [px, tz],
    ];
    if (dLen > 1e-4) {
      const ux = dx / dLen;
      const uz = dz / dLen;
      for (const ang of [Math.PI / 4, -Math.PI / 4, Math.PI / 3, -Math.PI / 3]) {
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = ux * ca - uz * sa;
        const rz = ux * sa + uz * ca;
        const proj = dLen * ca; // 沿候选方向的切向投影长度
        candidates.push([px + rx * proj, pz + rz * proj]);
      }
    }
    let bestRes = null;
    let bestProgress = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const [ax, az] = candidates[i];
      const r2 = baseMove(px, py, pz, ax, az, r, stepUp, opt);
      hitGuardrail = hitGuardrail || !!r2.hitGuardrail;
      const mx = r2.x - px;
      const mz = r2.z - pz;
      if (Math.abs(mx) + Math.abs(mz) > 1e-4 && ok(r2)) {
        const progress = dLen > 1e-4 ? (mx * dx + mz * dz) / dLen : Math.hypot(mx, mz);
        if (progress > bestProgress) {
          bestProgress = progress;
          bestRes = r2;
        }
      }
    }
    if (bestRes) {
      bestRes.blocked = true;
      bestRes.hitGuardrail = hitGuardrail;
      return bestRes;
    }
    return { x: px, z: pz, y: py, blocked: true, hitGuardrail };
  }
  // 分段移动：步行 <=0.2m、高速载具按半径自适应 <=0.38m（仍严格小于半宽，杜绝穿薄墙/栏杆且削减高速擦墙子步尖刺）
  const move = (px, py, pz, tx, tz, r, step, opt = {}) => {
    const dist = Math.hypot(tx - px, tz - pz);
    const segLen = opt.isVehicle && dist > 0.6 ? Math.min(0.38, Math.max(0.20, r * 0.45)) : 0.2;
    const n = Math.max(1, Math.ceil(dist / segLen));
    let x = px;
    let z = pz;
    let y = py;
    let blocked = false;
    let hitGuardrail = false;
    let last = null;
    for (let i = 1; i <= n; i++) {
      const sx = px + ((tx - px) * i) / n;
      const sz = pz + ((tz - pz) * i) / n;
      last = stepMove(x, y, z, sx, sz, r, step, opt);
      blocked = blocked || !!last.blocked;
      hitGuardrail = hitGuardrail || !!last.hitGuardrail;
      const moved = Math.abs(last.x - x) + Math.abs(last.z - z);
      x = last.x;
      z = last.z;
      if (last.y > y - 0.6) y = last.y; // 正常地形起伏跟随；更大的落差交给下落逻辑
      if (moved < 1e-5 && last.blocked) break;
    }
    return { x, z, y: last ? last.y : py, blocked, hitGuardrail };
  };

  // 安全停放辅助：校验可行走面、不落水、不嵌墙、不与玩家或另一载具重叠（严禁退回玩家原地导致自车 OBB 困人）
  function findSafeVehicleSpot(refX, refY, refZ, candidates, radius, avoidX, avoidZ, minAvoidDist = 2.4, opts = null) {
    const bodyH = Math.max(1.2, Number(opts?.bodyH) || 1.4);
    const halfW = Number.isFinite(Number(opts?.halfW)) ? Number(opts.halfW) : radius * 0.72;
    const halfL = Number.isFinite(Number(opts?.halfL)) ? Number(opts.halfL) : radius;
    const heading = Number.isFinite(Number(opts?.heading)) ? Number(opts.heading) : null;
    const ignoreDynamicIds = opts?.ignoreDynamicIds || null;
    const minPlayerDist = Math.max(1.3, Math.min(halfW, radius) + RADIUS + 0.28);

    const validateSpot = (sx, sz) => {
      if (!Number.isFinite(sx) || !Number.isFinite(sz)) return null;
      const pdx = refX - sx;
      const pdz = refZ - sz;
      if (Math.hypot(pdx, pdz) < minPlayerDist) return null;
      if (heading !== null) {
        const c = Math.cos(heading);
        const s = Math.sin(heading);
        const lx = pdx * c - pdz * s;
        const lz = pdx * s + pdz * c;
        if (Math.abs(lx) < halfW + RADIUS + 0.26 && Math.abs(lz) < halfL + RADIUS + 0.26) {
          return null;
        }
      }
      if (Number.isFinite(avoidX) && Math.hypot(sx - avoidX, sz - avoidZ) < minAvoidDist) return null;

      let sy = refY;
      if (collision && typeof collision.sampleWalkableY === 'function') {
        const surf = collision.sampleWalkableY(sx, sz, refY, { stepUp: 1.2 });
        if (!surf || surf.inWaterBlocked || !Number.isFinite(surf.y) || Math.abs(surf.y - refY) > 1.25) return null;
        sy = surf.y;
      }
      if (obstacleGrid && obstacleGrid.blockedAt(sx, sz, radius * 0.9, sy + 0.36, sy + bodyH)) {
        return null;
      }
      if (sy <= groundAt(sx, sz) + 2.6 && collision?.isPointInsideAnyBuilding?.(sx, sz, Math.max(0.55, halfW))) {
        return null;
      }
      if (collision?.isPointBlockedByWallSegs?.(sx, sz, Math.max(0.55, halfW), sy)) {
        return null;
      }
      if (
        collision?.isDynamicBlocked?.(sx, sz, Math.max(0.5, halfW), sy, sy + bodyH, {
          isVehicle: true,
          ignoreDynamicIds,
          ignoreDynamicTag: 'npc',
        })
      ) {
        return null;
      }
      if (
        venueProtectionRegistry?.findBlockingZoneForOBB?.(
          sx,
          sz,
          halfW + 0.14,
          halfL + 0.14,
          heading ?? 0,
          sy
        )
      ) {
        return null;
      }
      if (heading !== null && halfL > 0.95) {
        const sh = Math.sin(heading);
        const ch = Math.cos(heading);
        const endOff = Math.max(0.45, halfL - 0.32);
        const endR = Math.max(0.45, halfW * 0.82);
        for (const sign of [1, -1]) {
          const ex = sx + sh * endOff * sign;
          const ez = sz + ch * endOff * sign;
          if (obstacleGrid && obstacleGrid.blockedAt(ex, ez, endR, sy + 0.36, sy + bodyH)) {
            return null;
          }
          if (
            collision?.isDynamicBlocked?.(ex, ez, endR, sy, sy + bodyH, {
              isVehicle: true,
              ignoreDynamicIds,
              ignoreDynamicTag: 'npc',
            })
          ) {
            return null;
          }
          if (collision && typeof collision.sampleWalkableY === 'function') {
            const endSurf = collision.sampleWalkableY(ex, ez, sy, { stepUp: 0.75 });
            if (!endSurf || endSurf.inWaterBlocked || !Number.isFinite(endSurf.y) || Math.abs(endSurf.y - sy) > 0.65) {
              return null;
            }
          }
        }
      }
      return { x: sx, y: sy, z: sz };
    };

    for (let i = 0; i < candidates.length; i++) {
      const [cx, cz] = candidates[i];
      if (Number.isFinite(avoidX) && Math.hypot(cx - avoidX, cz - avoidZ) < minAvoidDist) continue;
      const res = move(refX, refY, refZ, cx, cz, radius, 0.6, {
        bodyH,
        guard: true,
        isVehicle: true,
        ignoreDynamicIds,
      });
      const valid = validateSpot(res.x, res.z);
      if (valid) return valid;
    }

    // 若玩家正站在游戏摊位/小游戏净空区内，优先尝试在保护区外缘寻找最近安全停放点
    const standingZone = venueProtectionRegistry?.findBlockingZoneForPoint?.(refX, refZ, Math.max(halfW, halfL) + 1.2, refY);
    if (standingZone) {
      const exitClearance = Math.max(halfW, halfL) + 1.5;
      const exitPt = computeExitSpotOutsideZone(refX, refZ, exitClearance, standingZone);
      if (exitPt) {
        const directValid = validateSpot(exitPt.x, exitPt.z);
        if (directValid) return directValid;
        for (const spread of [2.2, 4.2]) {
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2;
            const v = validateSpot(exitPt.x + Math.sin(ang) * spread, exitPt.z + Math.cos(ang) * spread);
            if (v) return v;
          }
        }
      }
    }

    // 扩展环状候选（仅接受满足玩家净距与 3D 障碍校验的安全点）
    const ringDists = [Math.max(radius + 1.8, 3.4), Math.max(radius + 3.2, 5.0)];
    for (let rIdx = 0; rIdx < ringDists.length; rIdx++) {
      const dist = ringDists[rIdx];
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2;
        const valid = validateSpot(refX + Math.sin(ang) * dist, refZ + Math.cos(ang) * dist);
        if (valid) return valid;
      }
    }

    // 兜底校验：仅当 WorldCollision.getSafeSpawnPoint 也满足玩家净距、障碍网格与高差约束时才接受
    const [fx, fz] = candidates[0] || [refX + 3.5, refZ];
    if (collision && typeof collision.getSafeSpawnPoint === 'function') {
      const sp = collision.getSafeSpawnPoint(fx, fz, refY);
      if (sp) {
        const valid = validateSpot(sp.x, sp.z);
        if (valid) return valid;
      }
    }
    return null;
  }

  // 电动车状态：停在出生点右侧
  const B = {
    x: pos.x + Math.cos(facing) * 1.6,
    y: pos.y,
    z: pos.z - Math.sin(facing) * 1.6,
    heading: facing,
    speed: 0,
    steer: 0,
    steerHold: 0,
    lean: 0,
    velY: 0,
    grounded: true,
    wheelRot: 0,
    wheelie: 0,
    wheelieV: 0,
    headlightsOn: false,
    hazardsOn: false,
    braking: false,
    deployed: false,
    tippedOver: false,
    tipDir: 1,
    tipAngle: 0,
    tipVel: 0,
    nitrous: 100,
    nitrousActive: false,
  };

  {
    const r0 = move(pos.x, pos.y, pos.z, B.x, B.z, NINEBOT_DIMS.radius, 0.6);
    B.x = r0.x;
    B.y = r0.y;
    B.z = r0.z;
  }

  // AE86 状态（默认入库未部署，召唤后安全停靠在主角前方）
  const C = {
    x: pos.x,
    y: pos.y,
    z: pos.z,
    heading: facing + Math.PI * 0.35,
    speed: 0,
    steer: 0,
    steerHold: 0,
    pitch: 0,
    terrainRoll: 0,
    bodyRoll: 0,
    roll: 0,
    driftSlip: 0,
    driftDir: 0,
    driftTime: 0,
    driftOppHold: 0,
    driftBoostTimer: 0,
    drifting: false,
    velY: 0,
    grounded: true,
    headlightsOn: false,
    hazardsOn: false,
    engineRunning: false,
    popupProgress: 0,
    braking: false,
    reversing: false,
    rpmRatio: 0.11,
    deployed: false,
    nitrous: 100,
    nitrousActive: false,
  };

  const CAR_DYN_IGNORE = ['player-car', 'player-car-stall'];
  const CAR_HULL_DYN_OPTS = Object.freeze({ ignoreDynamicIds: CAR_DYN_IGNORE, ignoreDynamicTag: 'npc', isVehicle: true });
  const getCarBodyHeight = (dims) => Math.max(1.35, Number(dims?.height) || 1.45);

  function syncVehicleColliders() {
    if (!collision || typeof collision.setDynamicOBB !== 'function') return;
    if (C.deployed) {
      const dims = getActiveCarDims();
      const halfW = (Number(dims.width) || 1.72) * 0.5;
      const halfL = (Number(dims.length) || 4.15) * 0.5;
      const h = getCarBodyHeight(dims);
      const yaw = C.heading + (mode === 'drive' ? C.driftSlip : 0);
      collision.setDynamicOBB('player-car', {
        cx: C.x,
        cz: C.z,
        halfW,
        halfL,
        yaw,
        yMin: C.y - 0.15,
        yMax: C.y + h,
        tag: 'player-vehicle',
      });
      const curCarInst = getActiveCar();
      const stallOpenNow = Boolean(
        isStallVehicle(activeCarId) &&
          (C.popupProgress > 0.25 || curCarInst?.getStallOpen?.() || curCarInst?.getAwningOpen?.())
      );
      if (stallOpenNow) {
        const stallLv = getSavedStallLevel(activeCarId);
        const exp = getStallExpandedDims(activeCarId, stallLv, true);
        const sinY = Math.sin(yaw);
        const cosY = Math.cos(yaw);
        const cxOff = cosY * (exp.offsetX || 0) + sinY * (exp.offsetZ || 0);
        const czOff = -sinY * (exp.offsetX || 0) + cosY * (exp.offsetZ || 0);
        collision.setDynamicOBB('player-car-stall', {
          cx: C.x + cxOff,
          cz: C.z + czOff,
          halfW: Math.max(halfW, Number(exp.halfW) || halfW),
          halfL: Math.max(halfL, Number(exp.halfL) || halfL),
          yaw,
          yMin: C.y - 0.1,
          yMax: C.y + Math.max(1.3, Number(exp.height) || 1.6),
          tag: 'player-vehicle',
        });
      } else {
        collision.removeDynamicOBB('player-car-stall');
      }
    } else {
      collision.removeDynamicOBB('player-car');
      collision.removeDynamicOBB('player-car-stall');
    }

    if (B.deployed) {
      const bd = getActiveBikeDims();
      const tipped = Boolean(B.tippedOver && mode !== 'ride');
      collision.setDynamicOBB('player-bike', {
        cx: B.x,
        cz: B.z,
        halfW: tipped ? Math.max(bd.halfW, bd.height * 0.42) : bd.halfW,
        halfL: bd.halfL,
        yaw: B.heading,
        yMin: B.y - 0.15,
        yMax: B.y + (tipped ? Math.max(0.68, bd.width * 0.85) : bd.height),
        tag: 'player-vehicle',
      });
    } else {
      collision.removeDynamicOBB('player-bike');
    }
  }

  // A tractor's high sleeper and low rear deck need different overhead clearances.
  function truckEnvelopeBlocked(dims, x, y, z, heading, { checkLedges = false, checkWater = true } = {}) {
    if (
      venueProtectionRegistry?.findBlockingZoneForOBB?.(
        x,
        z,
        (Number(dims.width) || 2.5) * 0.5 + 0.12,
        (Number(dims.length) || 7.6) * 0.5 + 0.12,
        heading,
        y
      )
    ) {
      return true;
    }
    const sin = Math.sin(heading), cos = Math.cos(heading);
    for (const [offset, radius, height] of dims.clearanceSections) {
      const px = x + sin * offset, pz = z + cos * offset;
      if (obstacleGrid?.blockedAt(px, pz, radius, y + 0.40, y + height)) return true;
      if (y < groundAt(px, pz) + 2.6 && collision?.isPointInsideAnyBuilding?.(px, pz, radius)) return true;
      if (collision?.isPointBlockedByWallSegs?.(px, pz, radius, y)) return true;
      if (collision?.isDynamicBlocked?.(px, pz, radius, y, y + height, { ignoreDynamicIds: CAR_DYN_IGNORE, ignoreDynamicTag: 'npc', isVehicle: true })) return true;
      if (checkWater || checkLedges) {
        const s = collision?.sampleWalkableY?.(px, pz, y, { stepUp: 0.75 });
        if (checkWater && (!s || s.inWaterBlocked)) return true;
        if (checkLedges && s && Number.isFinite(s.y) && s.y < y - LEDGE_DROP) return true;
      }
    }
    return false;
  }

  function findTruckParking(dims) {
    obstacleGrid?.warmAround?.(pos.x, pos.z, 60);
    for (const distance of [5.6, 8, 11]) {
      for (const turn of [0, 0.72, -0.72, Math.PI / 2, -Math.PI / 2, Math.PI]) {
        const x = pos.x + distance * Math.sin(facing + turn);
        const z = pos.z + distance * Math.cos(facing + turn);
        const surf = collision?.sampleWalkableY?.(x, z, pos.y, { stepUp: 0.65 });
        const y = surf?.y ?? groundAt(x, z);
        if (surf?.inWaterBlocked || Math.abs(y - pos.y) > 1.15) continue;
        if (allowMultiVehicle && B.deployed && Math.hypot(B.x-x, B.z-z) < dims.length / 2 + 1) continue;
        for (const heading of [facing + Math.PI * 0.42, facing]) {
          if (truckEnvelopeBlocked(dims, x, y, z, heading)) continue;
          const supported = dims.clearanceSections.every(([offset]) => {
            const wx = x + Math.sin(heading) * offset, wz = z + Math.cos(heading) * offset;
            const floor = collision?.sampleWalkableY?.(wx, wz, y, { stepUp: 0.8 });
            return !floor?.inWaterBlocked && Math.abs((floor?.y ?? groundAt(wx, wz)) - y) < 0.8;
          });
          if (supported) return { x, y, z, heading };
        }
      }
    }
    emit('toast', '附近空间不足，请到宽路或空地提车');
    return null;
  }

  function placeCarNearPlayer({ onlyIfFar = false, preferFront = false, truckSpot = null, parkingHeading, parkingCandidates } = {}) {
    if (mode === 'drive' || getVehicleBlockReason()) return false;
    ensureActiveCar();
    if (onlyIfFar) {
      const dHero = Math.hypot(C.x - pos.x, C.z - pos.z);
      const dBike = B.deployed ? Math.hypot(C.x - B.x, C.z - B.z) : Infinity;
      if (dHero >= 2.6 && dHero < 16 && dBike >= 2.4 && Math.abs(C.y - pos.y) < 3) {
        return false;
      }
    }
    obstacleGrid?.warmAround?.(pos.x, pos.z, 60);
    // 调用方可在路边交接时指定车头方向，仍用同一套场地净空检查。
    const forward = Number.isFinite(parkingHeading) ? parkingHeading : facing;
    const fx = Math.sin(forward);
    const fz = Math.cos(forward);
    // 右手系前向 (fx, fz)，右向 (-fz, fx)，左向 (fz, -fx)
    const lx = fz;
    const lz = -fx;
    const cands = preferFront
      ? [
          [pos.x + fx * 3.8, pos.z + fz * 3.8],
          [pos.x + fx * 3.6 + lx * 1.8, pos.z + fz * 3.6 + lz * 1.8],
          [pos.x + fx * 3.6 - lx * 1.8, pos.z + fz * 3.6 - lz * 1.8],
          [pos.x + lx * 3.6, pos.z + lz * 3.6],
          [pos.x - lx * 3.6, pos.z - lz * 3.6],
          [pos.x - fx * 4.2, pos.z - fz * 4.2],
        ]
      : [
          [pos.x + fx * 3.2 + lx * 3.1, pos.z + fz * 3.2 + lz * 3.1],
          [pos.x + fx * 4.2 + lx * 1.8, pos.z + fz * 4.2 + lz * 1.8],
          [pos.x + lx * 4.2, pos.z + lz * 4.2],
          [pos.x - fx * 3.0 + lx * 3.2, pos.z - fz * 3.0 + lz * 3.2],
          [pos.x + fx * 4.2 - lx * 2.5, pos.z + fz * 4.2 - lz * 2.5],
          [pos.x - lx * 4.2, pos.z - lz * 4.2],
        ];
    if (parkingCandidates?.length) cands.unshift(...parkingCandidates);
    const dims = getActiveCarDims();
    const desiredHeading = Number.isFinite(parkingHeading) ? parkingHeading :
      preferFront ? facing + Math.PI * 0.42 : facing + Math.PI * 0.32;
    const spot = dims.clearanceSections ? (truckSpot ?? findTruckParking(dims)) : findSafeVehicleSpot(
      pos.x,
      pos.y,
      pos.z,
      cands,
      dims.radius,
      B.deployed ? B.x : NaN,
      B.deployed ? B.z : NaN,
      2.5,
      {
        halfW: (Number(dims.width) || 1.72) * 0.5,
        halfL: (Number(dims.length) || 4.15) * 0.5,
        heading: desiredHeading,
        bodyH: getCarBodyHeight(dims),
        ignoreDynamicIds: CAR_DYN_IGNORE,
      }
    );
    if (!spot) return false;
    C.x = spot.x;
    C.y = spot.y;
    C.z = spot.z;
    // 略微斜停，使右侧门「藤原豆腐店（自家用）」朝向主角一侧展示
    C.heading = spot.heading ?? desiredHeading;
    C.speed = 0;
    C.steer = 0;
    C.steerHold = 0;
    C.driftSlip = 0;
    C.driftDir = 0;
    C.driftTime = 0;
    C.bodyRoll = 0;
    C.drifting = false;
    C.velY = 0;
    C.grounded = true;
    C.braking = false;
    C.reversing = false;
    driftSmoke.clear();
    updateCarSlope(1, true);
    syncCar(0);
    return true;
  }

  // 四轮地面高程采样与坡度贴地求解（保证上下大桥引桥/斜坡/草坪四轮紧贴地面）
  function sampleWheelY(wx, wz, refY) {
    if (collision && typeof collision.sampleWalkableY === 'function') {
      const s = collision.sampleWalkableY(wx, wz, refY, { stepUp: 0.9 });
      if (s && !s.inWaterBlocked && Number.isFinite(s.y) && Math.abs(s.y - refY) <= 1.05) {
        return s.y;
      }
    }
    const gh = groundAt(wx, wz);
    if (Number.isFinite(gh) && Math.abs(gh - refY) <= 1.05) return gh;
    return refY;
  }

  function updateCarSlope(dt, snap = false) {
    const dims = getActiveCarDims();
    const hx = Math.sin(C.heading);
    const hz = Math.cos(C.heading);
    // 车体局部 +X（左侧）在世界水平面为 (cos(h), -sin(h))
    const lx = hz;
    const lz = -hx;
    const halfTrack = dims.track * 0.5;
    const fZ = dims.frontAxleZ ?? dims.wheelBase * 0.51;
    const rZ = dims.frontAxleZ !== undefined ? fZ - dims.wheelBase : -dims.wheelBase * 0.49;

    const yFL = sampleWheelY(C.x + hx * fZ + lx * halfTrack, C.z + hz * fZ + lz * halfTrack, C.y);
    const yFR = sampleWheelY(C.x + hx * fZ - lx * halfTrack, C.z + hz * fZ - lz * halfTrack, C.y);
    const yRL = sampleWheelY(C.x + hx * rZ + lx * halfTrack, C.z + hz * rZ + lz * halfTrack, C.y);
    const yRR = sampleWheelY(C.x + hx * rZ - lx * halfTrack, C.z + hz * rZ - lz * halfTrack, C.y);

    const frontY = (yFL + yFR) * 0.5;
    const rearY = (yRL + yRR) * 0.5;
    const leftY = (yFL + yRL) * 0.5;
    const rightY = (yFR + yRR) * 0.5;
    const avgY = (frontY + rearY) * 0.5;

    // Three.js YXZ 欧拉：+rotation.x 使 +Z 车头下压，+rotation.z 使 +X 左侧抬高
    const targetPitch = THREE.MathUtils.clamp(-Math.atan2(frontY - rearY, dims.wheelBase), -0.36, 0.36);
    const targetRoll = THREE.MathUtils.clamp(Math.atan2(leftY - rightY, dims.track), -0.28, 0.28);

    if (snap) {
      C.pitch = targetPitch;
      C.terrainRoll = targetRoll;
      C.roll = C.terrainRoll + C.bodyRoll;
      if (C.grounded && Math.abs(avgY - C.y) < 0.6) C.y = avgY;
    } else {
      const k = damp(12, dt);
      C.pitch += (targetPitch - C.pitch) * k;
      C.terrainRoll += (targetRoll - C.terrainRoll) * k;
      C.roll = C.terrainRoll + C.bodyRoll;
      if (C.grounded && Math.abs(avgY - C.y) < 0.55) {
        C.y += (avgY - C.y) * damp(14, dt);
      }
    }
  }

  let input = null;
  const keys = new Set();
  const physicalKeys = new Set();
  const touchKeys = new Set();
  const touchMove = { x: 0, y: 0, sprint: false, active: false };
  const touchSteer = { value: 0, active: false };

  function syncTouchKey(code, pressed) {
    if (!code) return;
    if (pressed) {
      touchKeys.add(code);
      keys.add(code);
    } else {
      touchKeys.delete(code);
      if (!physicalKeys.has(code)) keys.delete(code);
    }
  }

  function resetTouchInputs() {
    touchMove.x = 0;
    touchMove.y = 0;
    touchMove.sprint = false;
    touchMove.active = false;
    touchSteer.value = 0;
    touchSteer.active = false;
    if (touchKeys.size > 0) {
      for (const code of touchKeys) {
        if (!physicalKeys.has(code)) keys.delete(code);
      }
      touchKeys.clear();
    }
  }

  function clearAllKeys() {
    physicalKeys.clear();
    touchKeys.clear();
    keys.clear();
    touchMove.x = 0;
    touchMove.y = 0;
    touchMove.sprint = false;
    touchMove.active = false;
    touchSteer.value = 0;
    touchSteer.active = false;
  }

  function setTouchMove(x, y, sprint = false) {
    let nx = Number.isFinite(Number(x)) ? THREE.MathUtils.clamp(Number(x), -1, 1) : 0;
    let ny = Number.isFinite(Number(y)) ? THREE.MathUtils.clamp(Number(y), -1, 1) : 0;
    const mag = Math.hypot(nx, ny);
    if (mag > 1) {
      nx /= mag;
      ny /= mag;
    }
    const active = mag > 0.02;
    touchMove.x = active ? nx : 0;
    touchMove.y = active ? ny : 0;
    touchMove.sprint = Boolean(active && sprint);
    touchMove.active = active;
  }

  function setTouchSteer(steerVal) {
    const v = Number.isFinite(Number(steerVal)) ? THREE.MathUtils.clamp(Number(steerVal), -1, 1) : 0;
    const active = Math.abs(v) > 0.02;
    touchSteer.value = active ? v : 0;
    touchSteer.active = active;
  }

  function setTouchKey(code, pressed) {
    if (!code || typeof code !== 'string') return false;
    const want = Boolean(pressed);
    if (!want) {
      syncTouchKey(code, false);
      return true;
    }
    if (!enabled || cameraOverride || isControlLocked()) return false;
    const wasHeld = touchKeys.has(code);
    syncTouchKey(code, true);
    if (!wasHeld) {
      if (externalRide && typeof externalRide.onKeyDown === 'function') {
        externalRide.onKeyDown({
          code,
          repeat: false,
          preventDefault() {},
          stopImmediatePropagation() {},
        });
      }
      if (code === 'Space' && mode === 'foot' && !externalRide && !crashLaunch && !pickupBike) {
        if (emote) stopEmote();
        jumpQueued = true;
        jumpBufferTimer = coursePhysics?.jumpBufferTime ?? JUMP_BUFFER_TIME;
      } else if (code === 'KeyC' && mode === 'foot' && !swimming && !externalRide && !crashLaunch && !pickupBike) {
        if (parkour?.state === 'hang') {
          parkour = null;
          velY = -0.5;
          grounded = false;
        } else if (
          !indoorLocked &&
          grounded &&
          !parkour &&
          stumbleTimer <= 0 &&
          !waterSplashActive &&
          Math.hypot(vel.x, vel.y) > 3.5
        ) {
          const hs = Math.hypot(vel.x, vel.y);
          startSlide(vel.x / hs, vel.y / hs, hs);
        } else if (
          !indoorLocked &&
          !grounded &&
          !parkour &&
          !airDiveUsed &&
          stumbleTimer <= 0 &&
          !waterSplashActive
        ) {
          startAirDive();
        } else {
          crouch = !crouch;
          if (crouch) stopEmote();
        }
      }
    }
    return true;
  }

  function applyTouchLookDelta(dx, dy) {
    if (!enabled || cameraOverride || isControlLocked()) return false;
    const ddx = Number.isFinite(Number(dx)) ? Number(dx) : 0;
    const ddy = Number.isFinite(Number(dy)) ? Number(dy) : 0;
    if (Math.abs(ddx) < 1e-4 && Math.abs(ddy) < 1e-4) return false;
    if (photo) {
      photoCam.yaw -= ddx * 0.0062;
      photoCam.pitch = THREE.MathUtils.clamp(photoCam.pitch + ddy * 0.0052, -0.35, 1.35);
      return true;
    }
    camYaw -= ddx * 0.0044;
    const minPitch = externalRide ? (view === 'first' ? -0.72 : -0.78) : view === 'first' ? -0.85 : -0.82;
    const maxPitch = externalRide ? (view === 'first' ? 0.88 : 1.05) : 1.25;
    camPitch = THREE.MathUtils.clamp(camPitch + ddy * 0.0052, minPitch, maxPitch);
    if (Math.abs(ddx) + Math.abs(ddy) > 0.5) lastMouseT = performance.now();
    return true;
  }

  function getTouchVehicleContext() {
    if (mode === 'drive') {
      const spd = Math.abs(C.speed);
      return { inVehicle: true, vehicleMode: 'drive', canDismount: spd < 3.5, speed: spd, action: 'dismount', label: '下车' };
    }
    if (mode === 'ride') {
      const spd = Math.abs(B.speed);
      return { inVehicle: true, vehicleMode: 'ride', canDismount: spd < 3.0, speed: spd, action: 'dismount', label: '下车' };
    }
    if (mode === 'foot' && !indoorLocked && !externalRide && !crashLaunch && !pickupBike) {
      const acc = getParkedAccessoryInfo();
      if (acc?.atZone) {
        return { inVehicle: false, vehicleMode: null, canDismount: false, speed: 0, action: 'accessory', label: acc.open ? '收起' : '展开' };
      }
      const nearest = findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR);
      if (nearest) {
        if (B.deployed && B.tippedOver && (nearest === 'motocompo' || isTwoWheeler(nearest))) {
          return { inVehicle: false, vehicleMode: null, canDismount: false, speed: 0, action: 'pickup', vehicleId: nearest, label: '扶车' };
        }
        const isTwo = nearest === 'motocompo' || isTwoWheeler(nearest);
        return {
          inVehicle: false,
          vehicleMode: null,
          canDismount: false,
          speed: 0,
          action: 'mount',
          vehicleId: nearest,
          label: isTwo ? '骑行' : '上车',
        };
      }
    }
    return { inVehicle: false, vehicleMode: null, canDismount: false, speed: 0, action: null, label: '' };
  }

  function triggerTouchVehicleAction() {
    if (!enabled || cameraOverride || isControlLocked() || photo || externalRide) return false;
    if (mode === 'drive') {
      if (Math.abs(C.speed) < 3.5) {
        dismount();
        return true;
      }
      emit('toast', '请先减速停车再下车');
      return false;
    }
    if (mode === 'ride') {
      if (Math.abs(B.speed) < 3.0) {
        dismount();
        return true;
      }
      emit('toast', '请先减速停车再下车');
      return false;
    }
    if (mode === 'foot' && !indoorLocked && !crashLaunch && !pickupBike) {
      if (getParkedAccessoryInfo()?.atZone) {
        triggerParkedAccessory();
        return true;
      }
      const nearest = findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR);
      if (nearest && B.deployed && B.tippedOver && (nearest === 'motocompo' || isTwoWheeler(nearest))) {
        startBikePickup();
        return true;
      }
      if (nearest) {
        mountVehicle(nearest, 0);
        return true;
      }
    }
    return false;
  }

  const pivotS = new THREE.Vector3().copy(pos).add(new THREE.Vector3(0, 1.55, 0));
  const canvas = engine.renderer.domElement;

  // ---------- 底部提示事件（交给 GameHUD 统一展示） ----------
  const PROMPT_RIDE = Object.freeze([
    Object.freeze({ key: 'E', label: '下车' }),
    Object.freeze({ key: 'L', label: '车灯' }),
    Object.freeze({ key: 'X', label: '双闪' }),
    Object.freeze({ key: '1-2', label: '换座' }),
  ]);
  const PROMPT_DRIVE = Object.freeze([
    Object.freeze({ key: 'E', label: '下车' }),
    Object.freeze({ key: 'L', label: '跳灯' }),
    Object.freeze({ key: 'X', label: '双闪' }),
    Object.freeze({ key: '1-4', label: '换座' }),
    Object.freeze({ key: 'V', label: '第一人称' }),
  ]);
  const PROMPT_DRIVE_FIXED_LIGHTS = Object.freeze([
    Object.freeze({ key: 'E', label: '下车' }),
    Object.freeze({ key: 'L', label: '车灯' }),
    Object.freeze({ key: 'X', label: '双闪' }),
    Object.freeze({ key: '1-4', label: '换座' }),
    Object.freeze({ key: 'V', label: '第一人称' }),
  ]);
  const PROMPT_MOUNT_BIKE = Object.freeze([
    Object.freeze({ key: 'E', label: '骑上九号电驴' }),
    Object.freeze({ key: 'L', label: '车灯' }),
    Object.freeze({ key: 'X', label: '双闪' }),
  ]);
  const PROMPT_MOUNT_CAR = Object.freeze([
    Object.freeze({ key: 'E', label: '驾驶 AE86' }),
    Object.freeze({ key: 'L', label: '跳灯' }),
    Object.freeze({ key: 'X', label: '双闪' }),
  ]);
  const vanMountPrompt = [{ key: 'E', label: '驾驶夜宵车' }, { label: '走到车尾可出摊' }];
  const e100MountPrompt = [
    { key: 'E', label: '驾驶宝骏 E100' },
    { key: 'L', label: '车灯' },
    { key: 'X', label: '双闪' },
  ];
  const twoSeatDrivePrompt = PROMPT_DRIVE_FIXED_LIGHTS.map(item => item.key === '1-4' ? { key: '1-2', label: '换座' } : item);
  const openStallPrompt = [{ key: 'E', label: '掀尾门出摊' }];
  const closeStallPrompt = [{ key: 'E', label: '收摊关尾门' }];

  const flowerMountPrompt = [{ key: 'E', label: '驾驶花铺小卡' }, { label: '走到车尾可放下栏板' }];
  const lowerGatePrompt = [{ key: 'E', label: '放下花铺尾板' }];
  const raiseGatePrompt = [{ key: 'E', label: '扣好花铺尾板' }];

  const campMountPrompt = [{ key: 'E', label: '驾驶窑埠露营车' }, { label: '副驾侧后轮旁可展开天幕' }];
  const extendAwningPrompt = [{ key: 'E', label: '展开露营天幕' }];
  const retractAwningPrompt = [{ key: 'E', label: '收起露营天幕' }];
  function stowParkedEquipment(car) {
    car.setStallOpen?.(false, true);
    car.setAwningOpen?.(false, true);
    car.setBootOpen?.(false, true);
  }
  function cityBootAction() {
    if (isMotocompoActive()) return '收回 Motocompo';
    return getActiveCar()?.getBootOpen?.() ? '取出并骑上 Motocompo' : '打开 City 尾厢';
  }
  function stowMotocompo() {
    if (!isMotocompoActive()) return;
    if (mode === 'ride') dismount({ silent: true });
    motocompo.group.visible = false;
    bike = ensureTwoWheeler(activeBikeId);
    bikeHandling = getTwoWheelerHandling(activeBikeId);
    if (savedDeliveryState) Object.assign(B, savedDeliveryState);
    savedDeliveryState = null;
    bike.group.visible = B.deployed;
    fourWheelers.citymoto?.setMotoStowed?.(true);
    fourWheelers.citymoto?.setBootOpen?.(false, true);
    vmState = '';
    syncVehicleColliders();
    emit('vehicle', { accessory: true });
  }
  function interactCityBoot() {
    const city = ensureFourWheeler('citymoto');
    if (isMotocompoActive()) {
      if (Math.hypot(B.x - pos.x, B.z - pos.z) > 4) {
        emit('toast', '请把 Motocompo 骑回车尾再收起');
        return;
      }
      stowMotocompo();
      emit('toast', 'Motocompo 已折好放回尾厢');
      return;
    }
    if (!city.getBootOpen()) {
      city.setBootOpen(true);
      getSound()?.playCarDoor?.(true);
      return;
    }
    const rear = city.DIMS.length / 2 + 1.15;
    const x = C.x - Math.sin(C.heading) * rear, z = C.z - Math.cos(C.heading) * rear;
    const spot = move(pos.x, pos.y, pos.z, x, z, 0.35, STEP_UP);
    if (Math.hypot(spot.x - x, spot.z - z) > 0.40 || Math.abs(spot.y - pos.y) > 0.55) {
      emit('toast', '车尾空间不足，请换个位置取小摩托');
      return;
    }
    if (!motocompo) { motocompo = createMotocompo(); proxyVehicleSpotLights(motocompo); playerDynamicRoot.add(motocompo.group); }
    savedDeliveryState = { ...B };
    if (bike?.group) bike.group.visible = false;
    bike = motocompo;
    bikeHandling = miniHandling;
    Object.assign(B, { x: spot.x, y: spot.y, z: spot.z, heading: C.heading + Math.PI / 2, speed: 0,
      wheelRot: 0, steer: 0, lean: 0, wheelie: 0, wheelieV: 0, velY: 0, grounded: true, headlightsOn: false, hazardsOn: false, deployed: true, tippedOver: false, tipAngle: 0, tipVel: 0 });
    city.setMotoStowed(false);
    city.setBootOpen(false);
    bike.group.visible = true;
    syncBike(0);
    mountVehicle('ninebot', 0, { silent: true });
    emit('toast', '已骑上 Motocompo · E 下车，回到 City 车尾可收起');
  }
  function getParkedAccessoryInfo() {
    if (!C.deployed || mode !== 'foot' || indoorLocked || Math.abs(pos.y - C.y) > 1.4) return null;
    const car = getActiveCar();
    if (!car || (!car.setStallOpen && !car.setAwningOpen && !car.setBootOpen)) return null;
    const dx = pos.x - C.x;
    const dz = pos.z - C.z;
    const dist = Math.hypot(dx, dz);
    const longitudinal = dx * Math.sin(C.heading) + dz * Math.cos(C.heading);
    const lateral = dx * Math.cos(C.heading) - dz * Math.sin(C.heading);
    const behindTail = -longitudinal - getActiveCarDims().length / 2;
    const nearCar =
      findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR + 0.8) === activeCarId ||
      dist <= MOUNT_RANGE_CAR + 1.0;
    const atZone = car.setAwningOpen
      ? lateral < -0.5 && lateral > -3.4 && longitudinal > -2.35 && longitudinal < 0.75
      : behindTail > -0.75 && behindTail < 2.35 && Math.abs(lateral) < 1.55;
    let action = '';
    let open = false;
    if (car.setBootOpen) {
      action = cityBootAction();
      open = Boolean(car.getBootOpen?.()) || isMotocompoActive();
    } else if (car.setAwningOpen) {
      open = Boolean(car.getAwningOpen?.());
      action = open ? '收起露营天幕' : '展开露营天幕';
    } else if (activeCarId === 'flowertruck') {
      open = Boolean(car.getStallOpen?.());
      action = open ? '扣好花铺尾板' : '放下花铺尾板';
    } else {
      open = Boolean(car.getStallOpen?.());
      action = open ? '收摊关尾门' : '掀尾门出摊';
    }
    return { car, activeCarId, longitudinal, lateral, behindTail, dist, nearCar, atZone, action, open };
  }
  function triggerParkedAccessory() {
    if (
      mode === 'ride' &&
      isMotocompoActive() &&
      C.deployed &&
      activeCarId === 'citymoto' &&
      Math.hypot(B.x - C.x, B.z - C.z) < 4.8
    ) {
      stowMotocompo();
      emit('toast', 'Motocompo 已折好放回尾厢');
      emit('vehicle', { accessory: true });
      return true;
    }
    const acc = getParkedAccessoryInfo();
    if (!acc || !acc.nearCar) {
      if (mode === 'foot' && !indoorLocked && C.deployed) {
        const car = getActiveCar();
        if (car?.setStallOpen && car.getStallOpen?.()) {
          car.setStallOpen(false);
          getSound()?.playCarDoor?.(false);
          emit('vehicle', { accessory: true });
          return true;
        }
        if (car?.setAwningOpen && car.getAwningOpen?.()) {
          car.setAwningOpen(false);
          getSound()?.playUiClick?.();
          emit('vehicle', { accessory: true });
          return true;
        }
      }
      return false;
    }
    const car = acc.car;
    if (car.setBootOpen) {
      interactCityBoot();
    } else if (car.setAwningOpen) {
      car.setAwningOpen(!car.getAwningOpen());
      getSound()?.playUiClick?.();
    } else {
      car.setStallOpen(!car.getStallOpen());
      getSound()?.playCarDoor?.(car.getStallOpen());
    }
    emit('vehicle', { accessory: true });
    return true;
  }
  function triggerPickupTippedBike() {
    if (!enabled || cameraOverride || isControlLocked() || photo || externalRide) return false;
    if (mode !== 'foot' || indoorLocked || crashLaunch || pickupBike) return false;
    const nearest = findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR);
    if (nearest && B.deployed && B.tippedOver && (nearest === 'motocompo' || isTwoWheeler(nearest))) {
      startBikePickup();
      return true;
    }
    return false;
  }
  function cycleCarSeat(idx = null) {
    return switchSeat(idx);
  }
  function adjustPhotoZoom(factor) {
    if (!photo) return false;
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return false;
    photoCam.dist = THREE.MathUtils.clamp(photoCam.dist * f, 0.8, 14);
    return true;
  }
  function atParkedAccessory() {
    return Boolean(getParkedAccessoryInfo()?.atZone);
  }
  let lastPromptKey = 'none';
  function syncPrompt(key, items) {
    if (key === lastPromptKey) return;
    lastPromptKey = key;
    emit('prompt', items);
  }

  // ---------- 统一音效接入（优先使用构造注入的 SoundEngine，兜底 window.__LZ_SOUND__） ----------
  const getSound = () => sound || (typeof window !== 'undefined' ? window.__LZ_SOUND__ : null);

  let curSurface = 'stone';
  let surfaceCheckT = 0;
  let stepPhase = 0;
  let hazardTickClock = 0;
  let lastHazardLitState = false;
  let lastCarLatG = 0;

  function detectSurfaceAt(x, z, y) {
    if (collision && typeof collision.sampleWalkableY === 'function') {
      const s = collision.sampleWalkableY(x, z, y, { stepUp: 0.9 });
      if (s) {
        const t = String(s.surfaceType || s.type || '').toLowerCase();
        const n = String(s.surfaceName || s.name || '').toLowerCase();
        if (t === 'bridge' || t === 'viaduct' || /bridge|viaduct|deck|approach/.test(n)) return 'bridge';
        if (/grass|lawn|park|turf|garden|hill|mountain/.test(n) || t === 'terrain') return 'grass';
        if (t === 'road' || /asphalt|carriageway|road/.test(n)) return 'asphalt';
        return 'stone';
      }
    }
    return 'stone';
  }

  function tickSurface(dt, x, z, y) {
    surfaceCheckT -= dt;
    if (surfaceCheckT <= 0) {
      surfaceCheckT = 0.25;
      curSurface = detectSurfaceAt(x, z, y);
    }
  }

  function tickHazardAudio(dt) {
    const carActive = C.deployed && C.hazardsOn && (mode === 'drive' || Math.hypot(C.x - pos.x, C.z - pos.z) < 9.5);
    const bikeActive = B.deployed && B.hazardsOn && (mode === 'ride' || Math.hypot(B.x - pos.x, B.z - pos.z) < 8.0);
    if (!carActive && !bikeActive) {
      hazardTickClock = 0;
      lastHazardLitState = false;
      return;
    }
    hazardTickClock = (hazardTickClock + dt) % 0.74;
    const lit = hazardTickClock < 0.38;
    if (lit !== lastHazardLitState) {
      lastHazardLitState = lit;
      getSound()?.playHazardTick?.(lit);
    }
  }

  function pushSoundUpdate(dt) {
    const snd = getSound();
    if (!snd || typeof snd.update !== 'function') return;
    const refX = mode === 'drive' ? C.x : mode === 'ride' ? B.x : pos.x;
    const refY = mode === 'drive' ? C.y : mode === 'ride' ? B.y : pos.y;
    const refZ = mode === 'drive' ? C.z : mode === 'ride' ? B.z : pos.z;
    tickSurface(dt, refX, refZ, refY);
    const canDrive = activeSeatIndex === 0;
    const throttle = (mode === 'drive' || mode === 'ride') && canDrive && (keys.has('KeyW') || keys.has('ArrowUp'));
    const boost = throttle && (keys.has('ShiftLeft') || keys.has('ShiftRight'));
    const carDist = C.deployed ? Math.hypot(C.x - refX, C.z - refZ) : Infinity;
    const activeBikeDef = isMotocompoActive() ? null : getVehicleDef(activeBikeId);
    const activeMotoSound =
      mode === 'ride' && !isMotocompoActive() && activeBikeId !== 'ninebot' && !activeBikeDef?.electricMotor
        ? activeBikeDef?.engineSound || 'street'
        : null;
    snd.update(dt, {
      mode,
      dieselTruck: false,
      electricCar: Boolean(getVehicleDef(activeCarId)?.electricMotor),
      vehicleType: mode === 'drive' ? activeCarId : mode === 'ride' ? (isMotocompoActive() ? 'motocompo' : activeBikeId) : null,
      motoEngineSound: activeMotoSound,
      speed: mode === 'drive' ? Math.abs(C.speed) : mode === 'ride' ? Math.abs(B.speed) : measuredSpeed,
      throttle,
      boost,
      braking: mode === 'drive' ? C.braking : mode === 'ride' ? B.braking : false,
      drifting: mode === 'drive' ? C.drifting : false,
      lateralG: mode === 'drive' ? lastCarLatG : 0,
      carEngineRunning: C.deployed && C.engineRunning,
      carDistance: carDist,
      pos: { x: refX, y: refY, z: refZ },
      surface: curSurface,
      onBridge: curSurface === 'bridge',
    });
  }

  function horn() {
    const isCar = mode === 'drive';
    const vehId = isCar ? activeCarId : activeBikeId;
    const hornId = getVehicleHornId(getSavedVehicleMods(vehId));
    if (isCar) getSound()?.playCarHorn?.(hornId === 'stock' ? false : hornId);
    else getSound()?.playEBikeHorn?.(hornId);
    emit('toast', isCar ? '叭——！' : '嘀嘀！');
    const h = mode === 'drive' ? C.heading : mode === 'ride' ? B.heading : facing;
    emit('horn', { pos: { x: pos.x, y: pos.y, z: pos.z }, heading: h, hornId });
  }

  // ---------- 表情动作 ----------
  function playEmote(id) {
    const def = EMOTE_BY_ID.get(id);
    if (!def || mode !== 'foot') return false;
    if (externalRide) {
      if (typeof externalRide.allowEmotes !== 'function' || !externalRide.allowEmotes()) return false;
    } else if (!grounded) {
      return false;
    }
    crouch = false;
    emote = { def, t: 0, w: 0, stopping: false };
    emit('emote', def);
    return true;
  }
  function stopEmote() {
    if (emote) emote.stopping = true;
  }

  // ---------- 车灯开关与时段光照 ----------
  function getNightState() {
    const tod = engine && typeof engine.getTimeOfDay === 'function' ? engine.getTimeOfDay() : 'day';
    return {
      isNight: tod === 'night' || tod === 'sunset',
      nightFactor: tod === 'night' ? 1.0 : tod === 'sunset' ? 0.55 : 0.0,
    };
  }

  function findNearestVehicleInRange(rangeBike, rangeCar) {
    const dBike = B.deployed && Math.abs(B.y - pos.y) < 1.8 ? Math.hypot(B.x - pos.x, B.z - pos.z) : Infinity;
    let dCar = Infinity;
    if (C.deployed && Math.abs(C.y - pos.y) < 2.0) {
      const doors = getActiveCarDims().boardingDoors;
      const dx = pos.x - C.x, dz = pos.z - C.z;
      if (doors) {
        const side = dx * Math.cos(C.heading) - dz * Math.sin(C.heading);
        const along = dx * Math.sin(C.heading) + dz * Math.cos(C.heading);
        const doorDistance = Math.min(...doors.map(z => Math.hypot(side + getActiveCarDims().width / 2, along - z)));
        if (side < -0.75 && doorDistance < Math.min(1.65, rangeCar)) dCar = doorDistance;
      } else dCar = Math.hypot(dx, dz);
    }
    const okBike = dBike < rangeBike;
    const okCar = dCar < rangeCar;
    const nearestBikeId = isMotocompoActive() ? 'motocompo' : activeBikeId;
    if (okBike && okCar) return dCar <= dBike ? activeCarId : nearestBikeId;
    if (okCar) return activeCarId;
    if (okBike) return nearestBikeId;
    return null;
  }

  function toggleHeadlights(targetType = null) {
    let target = targetType ? normalizeVehicleId(targetType) : null;
    if (!target) {
      if (mode === 'drive') target = activeCarId;
      else if (mode === 'ride') target = activeBikeId;
      else {
        const near = findNearestVehicleInRange(LIGHT_TOGGLE_RANGE, LIGHT_TOGGLE_RANGE);
        target = near ? normalizeVehicleId(near) : null;
      }
    }
    if (isFourWheeler(target)) {
      if (!C.deployed) return false;
      const curCar = getActiveCar();
      if (!curCar) return false;
      if (tunnelAutoHeadlights && tunnelAutoHeadlightsVehicle === 'car') {
        tunnelAutoHeadlights = false;
        tunnelAutoHeadlightsVehicle = null;
        tunnelAutoManualOverridden = true;
      }
      C.headlightsOn = !C.headlightsOn;
      curCar.setHeadlights(C.headlightsOn);
      syncCar(0);
      emit('vehicle', { headlights: C.headlightsOn });
      if (activeCarId === 'ae86') {
        getSound()?.playPopupServo?.(C.headlightsOn);
        emit('toast', C.headlightsOn ? 'AE86 跳灯已升起' : 'AE86 跳灯已收起');
      } else {
        getSound()?.playUiClick?.();
        emit('toast', getActiveCarHudName() + (C.headlightsOn ? '大灯已开启' : '大灯已关闭'));
      }
      return C.headlightsOn;
    }
    if (isTwoWheeler(target)) {
      if (!B.deployed || !bike) return false;
      if (tunnelAutoHeadlights && tunnelAutoHeadlightsVehicle === 'bike') {
        tunnelAutoHeadlights = false;
        tunnelAutoHeadlightsVehicle = null;
        tunnelAutoManualOverridden = true;
      }
      B.headlightsOn = !B.headlightsOn;
      bike.setHeadlights(B.headlightsOn);
      syncBike(0);
      getSound()?.playUiClick?.();
      emit('toast', getActiveBikeLabel() + (B.headlightsOn ? '大灯已开启' : '大灯已关闭'));
      emit('vehicle', { headlights: B.headlightsOn });
      return B.headlightsOn;
    }
    return false;
  }

  function toggleHazards(targetType = null) {
    let target = targetType ? normalizeVehicleId(targetType) : null;
    if (!target) {
      if (mode === 'drive') target = activeCarId;
      else if (mode === 'ride') target = activeBikeId;
      else {
        const near = findNearestVehicleInRange(LIGHT_TOGGLE_RANGE, LIGHT_TOGGLE_RANGE);
        target = near ? normalizeVehicleId(near) : null;
      }
    }
    if (isFourWheeler(target)) {
      if (!C.deployed) return false;
      const curCar = getActiveCar();
      if (!curCar) return false;
      C.hazardsOn = !C.hazardsOn;
      curCar.setHazards?.(C.hazardsOn);
      syncSharedHeadSpot();
      hazardTickClock = 0;
      lastHazardLitState = C.hazardsOn;
      getSound()?.playHazardTick?.(C.hazardsOn);
      const label = getActiveCarLabel();
      emit('toast', C.hazardsOn ? `${label}双闪已开启（临时停靠）` : `${label}双闪已关闭`);
      emit('vehicle', { hazards: C.hazardsOn });
      return C.hazardsOn;
    }
    if (isTwoWheeler(target)) {
      if (!B.deployed || !bike || isMotocompoActive()) return false;
      B.hazardsOn = !B.hazardsOn;
      bike.setHazards?.(B.hazardsOn);
      syncSharedHeadSpot();
      hazardTickClock = 0;
      lastHazardLitState = B.hazardsOn;
      getSound()?.playHazardTick?.(B.hazardsOn);
      const label = getActiveBikeLabel();
      emit('toast', B.hazardsOn ? `${label}双闪已开启（临时停靠）` : `${label}双闪已关闭`);
      emit('vehicle', { hazards: B.hazardsOn });
      return B.hazardsOn;
    }
    return false;
  }

  // ---------- 上车 / 下车 / 换座 / 伙伴 / 召唤 ----------
  function mountVehicle(type, seatIdx = 0, { silent = false } = {}) {
    if (REMOVED_VEHICLE_SET.has(type)) return false;
    if (crashLaunch) abortCrashLaunch();
    if (pickupBike) abortBikePickup();
    const vType = normalizeVehicleId(type);
    emote = null;
    crouch = false;
    resetFootActionStates();
    vel.set(0, 0);
    if (isFourWheeler(vType)) {
      if (mode === 'ride') dismount({ silent: true });
      const curCar = ensureActiveCar();
      if (isMotocompoActive()) stowMotocompo();
      stowParkedEquipment(curCar);
      mode = 'drive';
      const idx = THREE.MathUtils.clamp(seatIdx, 0, curCar.seats.length - 1);
      activeSeatIndex = idx;
      for (let i = 0; i < carSeats.length; i++) if (carSeats[i] === 'player') carSeats[i] = null;
      if (typeof carSeats[idx] === 'number') {
        const av = passengerPool[carSeats[idx]];
        if (av && av.parent) av.parent.remove(av);
      }
      carSeats[idx] = 'player';
      attachAvatarToSeat(avatar, curCar.seats[idx], activeCarId);
      C.speed = 0;
      C.steer = 0;
      C.steerHold = 0;
      C.driftSlip = 0;
      C.driftDir = 0;
      C.driftTime = 0;
      C.bodyRoll = 0;
      C.drifting = false;
      driftSmoke.clear();
      pos.set(C.x, C.y, C.z);
      // 启动车辆（保持怠速状态），若未开灯则自动开灯 / AE86 跳灯上翻
      const wasRunning = C.engineRunning;
      const wasLit = C.headlightsOn;
      C.engineRunning = true;
      curCar.setEngineRunning?.(true);
      if (!wasLit) {
        C.headlightsOn = true;
        curCar.setHeadlights(true);
      }
      syncSharedHeadSpot();
      if (!silent) {
        getSound()?.playCarDoor?.(true);
        const label = getActiveCarLabel();
        if (!wasRunning || !wasLit) {
          if (getVehicleDef(activeCarId)?.electricMotor) getSound()?.playUiClick?.();
          else getSound()?.playIgnition?.();
          if (activeCarId === 'ae86') {
            if (!wasLit) getSound()?.playPopupServo?.(true);
            emit('toast', 'AE86 已启动 · 跳灯升起（L 开关灯 · X 双闪）');
          } else {
            emit('toast', getActiveCarHudName() + '已启动（L 开关灯 · X 双闪）');
          }
        } else {
          emit('toast', `已进入 ${label} · ${curCar.seats[idx].name}`);
        }
      }
      vmState = '';
      return true;
    }
    if (isTwoWheeler(vType)) {
      if (mode === 'drive') dismount({ silent: true });
      if (!bike) bike = ensureTwoWheeler(activeBikeId);
      mode = 'ride';
      const idx = THREE.MathUtils.clamp(seatIdx, 0, bike.seats.length - 1);
      activeSeatIndex = idx;
      for (let i = 0; i < bikeSeats.length; i++) if (bikeSeats[i] === 'player') bikeSeats[i] = null;
      if (typeof bikeSeats[idx] === 'number') {
        const av = passengerPool[bikeSeats[idx]];
        if (av && av.parent) av.parent.remove(av);
      }
      bikeSeats[idx] = 'player';
      attachAvatarToSeat(avatar, bike.seats[idx], activeBikeId);
      B.speed = 0;
      B.steerHold = 0;
      bikeImpactCarrySpeed = 0;
      bikeImpactCarryTimer = 0;
      B.tippedOver = false;
      B.tipAngle = 0;
      B.tipVel = 0;
      B.lean = 0;
      pos.set(B.x, B.y, B.z);
      if (!silent) getSound()?.playKickstand?.(false);
      vmState = '';
      return true;
    }
    return false;
  }

  function dismount({ silent = false } = {}) {
    if (mode === 'foot') return false;
    clearTunnelAutoHeadlights({ restore: true });
    tunnelAutoManualOverridden = false;
    const wasDrive = mode === 'drive';
    if (wasDrive) {
      const curCar = getActiveCar();
      const seat = curCar?.seats?.[activeSeatIndex] || curCar?.seats?.[0] || { exitSide: 1, exitZ: 0 };
      // 中国标准左舵（LHD）：+1 左侧主驾门，-1 右侧副驾门；车体局部 +X 在世界水平面为 (cos(h), -sin(h))
      const exitSide = seat.exitSide || 1;
      const lx = Math.cos(C.heading);
      const lz = -Math.sin(C.heading);
      const truck = curCar?.DIMS?.clearanceSections;
      const sideDistance = Math.max(
        truck ? curCar.DIMS.width / 2 + 0.64 : 1.45,
        (Number(curCar?.DIMS?.width) || 1.75) * 0.5 + RADIUS + 0.22
      );
      const doorZ = seat.exitZ ?? (truck ? seat.mount?.position?.z ?? 0 : 0);
      const doors = curCar?.DIMS?.boardingDoors;
      const exits = doors
        ? [doorZ, ...doors.filter(z => z !== doorZ)].map(z => [exitSide, z])
        : [[exitSide, doorZ], [-exitSide, doorZ]];
      let exitRes = null;
      for (const [sd, exitZ] of exits) {
        const tx = C.x + lx * sd * sideDistance + Math.sin(C.heading) * exitZ;
        const tz = C.z + lz * sd * sideDistance + Math.cos(C.heading) * exitZ;
        const r = move(C.x, C.y, C.z, tx, tz, RADIUS, STEP_UP, { ignoreDynamicIds: CAR_DYN_IGNORE });
        if (truck ? Math.hypot(r.x - tx, r.z - tz) < 0.28 : Math.hypot(r.x - C.x, r.z - C.z) > 0.75) {
          exitRes = r;
          break;
        }
      }
      if (!exitRes && doors && !silent) {
        emit('toast', '前后门外没有落脚处，请把公交开到空地');
        return false;
      }
      if (!exitRes) {
        const hx = Math.sin(C.heading);
        const hz = Math.cos(C.heading);
        const back = truck ? curCar.DIMS.length / 2 + 0.7 : 2.5;
        exitRes = move(C.x, C.y, C.z, C.x - hx * back, C.z - hz * back, RADIUS, STEP_UP, { ignoreDynamicIds: CAR_DYN_IGNORE });
      }
      pos.set(exitRes.x, exitRes.y, exitRes.z);
      facing = C.heading;
      C.speed = 0;
      C.driftSlip = 0;
      C.driftDir = 0;
      C.driftTime = 0;
      C.bodyRoll = 0;
      C.drifting = false;
      C.braking = false;
      C.reversing = false;
      driftSmoke.clear();
      // 下车保留当前启动怠速（engineRunning）、灯光（headlightsOn）与双闪（hazardsOn），方便临时停靠与车外合影/拍短视频！
      clearVehiclePassengers(activeCarId);
      for (let i = 0; i < carSeats.length; i++) carSeats[i] = null;
      if (!silent) {
        getSound()?.playCarDoor?.(false);
        emit('toast', `已下车 · ${getActiveCarLabel()}保持启动与灯光（车旁 L 开关灯 · X 双闪）`);
      }
    } else {
      const bd = getActiveBikeDims();
      const sideDist = Math.max(0.95, bd.halfW + RADIUS + 0.28);
      const lx = Math.cos(B.heading);
      const lz = -Math.sin(B.heading);
      let res = move(B.x, B.y, B.z, B.x + lx * sideDist, B.z + lz * sideDist, RADIUS, STEP_UP, { ignoreDynamicId: 'player-bike' });
      if (Math.hypot(res.x - B.x, res.z - B.z) < bd.halfW + 0.25) {
        res = move(B.x, B.y, B.z, B.x - lx * sideDist, B.z - lz * sideDist, RADIUS, STEP_UP, { ignoreDynamicId: 'player-bike' });
      }
      pos.set(res.x, res.y, res.z);
      facing = B.heading;
      B.speed = 0;
      B.wheelie = 0;
      B.braking = false;
      bikeImpactCarrySpeed = 0;
      bikeImpactCarryTimer = 0;
      // 两轮载具下车同样保留大灯与双闪状态
      clearVehiclePassengers(activeBikeId);
      for (let i = 0; i < bikeSeats.length; i++) bikeSeats[i] = null;
      if (!silent) getSound()?.playKickstand?.(true);
    }

    group.add(avatar);
    avatar.position.set(0, 0, 0);
    avatar.rotation.set(0, facing, 0);
    lastFacing = facing;
    mode = 'foot';
    activeSeatIndex = 0;
    grounded = true;
    velY = 0;
    vmState = '';
    evictLocalVehiclesFromKeepClearZones({ silent, recallOnFail: true });
    return true;
  }

  function setMultiVehicleAllowed(on) {
    allowMultiVehicle = Boolean(on);
    emit('vehicle', { action: 'multiMode', allowMultiVehicle });
    return allowMultiVehicle;
  }

  function isMultiVehicleAllowed() {
    return allowMultiVehicle;
  }

  function recallVehicle(id, { silent = false, reason = '' } = {}) {
    if (REMOVED_VEHICLE_SET.has(id)) return false;
    if (pickupBike) abortBikePickup();
    const vType = normalizeVehicleId(id);
    if (isFourWheeler(vType)) {
      if (id !== 'car' && C.deployed && activeCarId !== vType) return false;
      if (isMotocompoActive()) stowMotocompo();
      if (mode === 'drive') dismount({ silent: true });
      clearVehiclePassengers(activeCarId);
      const wasDeployed = C.deployed;
      const recalledId = activeCarId;
      const label = getActiveCarLabel();
      for (let i = 0; i < carSeats.length; i++) carSeats[i] = null;
      C.deployed = false;
      C.speed = 0;
      C.steer = 0;
      C.steerHold = 0;
      C.velY = 0;
      C.driftSlip = 0;
      C.driftDir = 0;
      C.driftTime = 0;
      C.bodyRoll = 0;
      C.drifting = false;
      driftSmoke.clear();
      C.braking = false;
      C.reversing = false;
      C.headlightsOn = false;
      if (tunnelAutoHeadlightsVehicle === 'car') clearTunnelAutoHeadlights({ restore: false });
      C.hazardsOn = false;
      C.engineRunning = false;
      C.popupProgress = 0;
      for (const veh of Object.values(fourWheelers)) {
        stowParkedEquipment(veh);
        veh.setHeadlights(false);
        veh.setHazards?.(false);
        veh.update?.(0, {
          headlightsOn: false,
          hazardsOn: false,
          braking: false,
          reversing: false,
          speed: 0,
          steer: 0,
          isNight: false,
          nightFactor: 0,
          engineRunning: false,
        });
        if (veh.group) veh.group.visible = false;
      }
      syncSharedHeadSpot();
      if (!silent && wasDeployed) {
        getSound()?.playVehicleRecall?.();
        if (reason === 'distance') emit('toast', `${label}离车超过 200m，已自动收回柳州车库`);
        else if (reason === 'teleport') emit('toast', `传送距离较远，${label}已自动收回柳州车库`);
        else emit('toast', `${label}已收回柳州车库`);
      }
      syncVehicleColliders();
      emit('vehicle', { action: 'recall', id: recalledId, reason });
      return wasDeployed;
    }

    if (id !== 'bike' && B.deployed && !isMotocompoActive() && activeBikeId !== vType) return false;
    if (isMotocompoActive()) stowMotocompo();
    if (mode === 'ride') dismount({ silent: true });
    clearVehiclePassengers(activeBikeId);
    const wasDeployed = B.deployed;
    const recalledId = activeBikeId;
    const label = getActiveBikeLabel();
    for (let i = 0; i < bikeSeats.length; i++) bikeSeats[i] = null;
    B.deployed = false;
    B.tippedOver = false;
    B.tipAngle = 0;
    B.tipVel = 0;
    B.speed = 0;
    B.steer = 0;
    B.steerHold = 0;
    bikeImpactCarrySpeed = 0;
    bikeImpactCarryTimer = 0;
    B.lean = 0;
    B.wheelie = 0;
    B.wheelieV = 0;
    B.velY = 0;
    B.braking = false;
    B.headlightsOn = false;
    if (tunnelAutoHeadlightsVehicle === 'bike') clearTunnelAutoHeadlights({ restore: false });
    B.hazardsOn = false;
    for (const veh of Object.values(twoWheelers)) {
      veh.setHeadlights?.(false);
      veh.setHazards?.(false);
      veh.updateLights?.(0, {
        headlightsOn: false,
        braking: false,
        hazardsOn: false,
        isNight: false,
      });
      if (veh.group) veh.group.visible = false;
    }
    syncSharedHeadSpot();
    if (!silent && wasDeployed) {
      getSound()?.playVehicleRecall?.();
      if (reason === 'distance') emit('toast', `${label}离车超过 200m，已自动收回柳州车库`);
      else if (reason === 'teleport') emit('toast', `传送距离较远，${label}已自动收回柳州车库`);
      else emit('toast', `${label}已收回柳州车库`);
    }
    syncVehicleColliders();
    emit('vehicle', { action: 'recall', id: recalledId, reason });
    return wasDeployed;
  }

  function recallAllVehicles({ silent = false } = {}) {
    let count = 0;
    if (recallVehicle('car', { silent: true, reason: 'recallAll' })) count++;
    if (recallVehicle('bike', { silent: true, reason: 'recallAll' })) count++;
    if (count > 0 && !silent) {
      emit('toast', '已将全部载具收回柳州车库');
    }
    return count;
  }

  function recallOtherVehiclesIfSingle(targetType) {
    if (allowMultiVehicle) return;
    if (isFourWheeler(targetType) && B.deployed) {
      recallVehicle('bike', { silent: true, reason: 'switch' });
    } else if (isTwoWheeler(targetType) && C.deployed) {
      recallVehicle('car', { silent: true, reason: 'switch' });
    }
  }

  function checkAutoRecall(reason = 'distance') {
    if (mode !== 'foot' || allowMultiVehicle) return;
    if (B.deployed && Math.hypot(B.x - pos.x, B.z - pos.z) > AUTO_RECALL_DIST) {
      recallVehicle(activeBikeId, { reason });
    }
    if (C.deployed && Math.hypot(C.x - pos.x, C.z - pos.z) > AUTO_RECALL_DIST) {
      recallVehicle(activeCarId, { reason });
    }
  }

  function placeBikeNearPlayer({ preferFront = true, parkingHeading, parkingCandidates } = {}) {
    const bd = getActiveBikeDims();
    const fwdDist = bd.halfL > 1.0 ? 2.55 : 2.2;
    const forward = Number.isFinite(parkingHeading) ? parkingHeading : facing;
    const fx = Math.sin(forward);
    const fz = Math.cos(forward);
    const lx = fz;
    const lz = -fx;
    const cands = preferFront
      ? [
          [pos.x + fx * fwdDist, pos.z + fz * fwdDist],
          [pos.x + fx * (fwdDist - 0.1) + lx * 1.35, pos.z + fz * (fwdDist - 0.1) + lz * 1.35],
          [pos.x + fx * (fwdDist - 0.1) - lx * 1.35, pos.z + fz * (fwdDist - 0.1) - lz * 1.35],
          [pos.x + lx * fwdDist, pos.z + lz * fwdDist],
        ]
      : [[pos.x + fx * fwdDist, pos.z + fz * fwdDist]];
    if (parkingCandidates?.length) cands.unshift(...parkingCandidates);
    const desiredHeading = Number.isFinite(parkingHeading) ? parkingHeading : facing + Math.PI / 2;
    const spot = findSafeVehicleSpot(
      pos.x,
      pos.y,
      pos.z,
      cands,
      bd.radius,
      C.deployed ? C.x : NaN,
      C.deployed ? C.z : NaN,
      2.2,
      {
        halfW: bd.halfW,
        halfL: bd.halfL,
        heading: desiredHeading,
        bodyH: bd.height || 1.35,
        ignoreDynamicIds: ['player-bike'],
      }
    );
    if (!spot) return false;
    B.x = spot.x;
    B.y = spot.y;
    B.z = spot.z;
    B.heading = desiredHeading;
    B.speed = 0;
    B.steer = 0;
    B.steerHold = 0;
    bikeImpactCarrySpeed = 0;
    bikeImpactCarryTimer = 0;
    B.lean = 0;
    B.tippedOver = false;
    B.tipAngle = 0;
    B.tipVel = 0;
    B.velY = 0;
    B.grounded = true;
    syncBike(0);
    return true;
  }

  function getVehicleBlockReason() {
    if (onLuobozhou(pos.x, pos.z)) return '萝卜洲步行区，请搭接驳船回岸后取车';
    return externalRide?.id === 'furniture' ? '请先起身，再取车' : '';
  }

  function checkVehicleAccessOrEmit(vType, bypassUnlock = false, { allowIndoorAutoExit = false } = {}) {
    const blocked = (allowIndoorAutoExit || externalRide) && getVehicleBlockReason();
    if (blocked) {
      emit('toast', blocked);
      return false;
    }
    if (externalRide) {
      emit('toast', '请在行程结束后再取车');
      return false;
    }
    if (indoorLocked && (!allowIndoorAutoExit || !beforeExternalRideHandler)) {
      emit('toast', '室内空间无法召唤载具');
      return false;
    }
    if (!bypassUnlock && progressStore && typeof progressStore.isVehicleUnlocked === 'function' && !progressStore.isVehicleUnlocked(vType)) {
      emit('vehicleLocked', { id: vType });
      const def = getVehicleDef(vType);
      const lockMsg =
        def?.name && vType !== 'ninebot'
          ? `${def.name}尚未解锁，请前往车库购买`
          : '该载具尚未解锁，请前往车库查看';
      emit('toast', lockMsg);
      return false;
    }
    return true;
  }

  function switchActiveTwoWheeler(nextBikeId) {
    const targetId = isTwoWheeler(nextBikeId) ? nextBikeId : 'ninebot';
    if (isMotocompoActive()) stowMotocompo();
    const nextVeh = ensureTwoWheeler(targetId);
    if (activeBikeId === targetId && bike === nextVeh) {
      bikeHandling = getTwoWheelerHandling(activeBikeId);
      return nextVeh;
    }
    if (B.deployed) {
      recallVehicle(activeBikeId, { silent: true, reason: 'switch' });
    }
    activeBikeId = targetId;
    bike = nextVeh;
    bikeHandling = getTwoWheelerHandling(activeBikeId);
    for (const veh of Object.values(twoWheelers)) {
      if (veh?.group) veh.group.visible = false;
    }
    touchVehicleLRU('bike', activeBikeId);
    evictIdleVehiclesLRU();
    vmState = '';
    return nextVeh;
  }

  function isNinebotSpotClear(cx, cz, refY, heading, dims) {
    const halfL = Number(dims?.halfL) || NINEBOT_DIMS.halfL;
    const halfW = Number(dims?.halfW) || NINEBOT_DIMS.halfW;
    const bodyH = Number(dims?.height) || NINEBOT_DIMS.height;
    const probeR = Math.max(0.32, halfW + 0.04);
    const surf =
      collision && typeof collision.sampleWalkableY === 'function'
        ? collision.sampleWalkableY(cx, cz, refY, { stepUp: 1.35 })
        : { y: groundAt(cx, cz), inWaterBlocked: false };
    if (!surf || surf.inWaterBlocked || !Number.isFinite(surf.y)) return null;
    if (Number.isFinite(refY) && Math.abs(surf.y - refY) > 1.85) return null;
    const gy = surf.y;
    const s = Math.sin(heading);
    const c = Math.cos(heading);
    const endOff = Math.max(0.35, halfL - 0.24);
    const checkPts = [
      [cx, cz],
      [cx + s * endOff, cz + c * endOff],
      [cx - s * endOff, cz - c * endOff],
    ];
    for (let i = 0; i < checkPts.length; i++) {
      const px = checkPts[i][0];
      const pz = checkPts[i][1];
      if (obstacleGrid?.blockedAt(px, pz, probeR, gy + 0.26, gy + bodyH + 0.28)) return null;
      if (gy <= groundAt(px, pz) + 2.6 && collision?.isPointInsideAnyBuilding?.(px, pz, probeR)) return null;
      if (collision?.isPointBlockedByWallSegs?.(px, pz, probeR, gy)) return null;
      if (
        collision?.isDynamicBlocked?.(px, pz, probeR, gy, gy + bodyH, {
          isVehicle: true,
          ignoreDynamicId: 'player-bike',
          ignoreDynamicTag: 'npc',
        })
      ) {
        return null;
      }
      if (venueProtectionRegistry?.findBlockingZoneForPoint?.(px, pz, probeR, gy)) {
        return null;
      }
      if (i > 0 && collision && typeof collision.sampleWalkableY === 'function') {
        const endSurf = collision.sampleWalkableY(px, pz, gy, { stepUp: 0.75 });
        if (!endSurf || endSurf.inWaterBlocked || !Number.isFinite(endSurf.y) || Math.abs(endSurf.y - gy) > 0.45) {
          return null;
        }
      }
    }
    return { x: cx, y: gy, z: cz };
  }

  function deployStarterNinebotAt(targetPos, yaw = null, opts = {}) {
    let tx = pos.x;
    let ty = pos.y;
    let tz = pos.z;
    if (Array.isArray(targetPos)) {
      if (Number.isFinite(Number(targetPos[0]))) tx = Number(targetPos[0]);
      if (Number.isFinite(Number(targetPos[1]))) ty = Number(targetPos[1]);
      if (Number.isFinite(Number(targetPos[2]))) tz = Number(targetPos[2]);
    } else if (targetPos && typeof targetPos === 'object') {
      if (Number.isFinite(Number(targetPos.x))) tx = Number(targetPos.x);
      if (Number.isFinite(Number(targetPos.y))) ty = Number(targetPos.y);
      if (Number.isFinite(Number(targetPos.z))) tz = Number(targetPos.z);
    }
    if (getVehicleBlockReason() || onLuobozhou(tx, tz)) return false;
    if (pickupBike) abortBikePickup();
    if (isMotocompoActive()) stowMotocompo();
    if (mode === 'ride') dismount({ silent: true });
    recallOtherVehiclesIfSingle('ninebot');
    const resolvedYaw = Number.isFinite(Number(yaw)) ? Number(yaw) : facing + Math.PI * 0.35;

    obstacleGrid?.warmAround?.(tx, tz, 48);
    switchActiveTwoWheeler('ninebot');
    applyNinebotMods(getSavedNinebotMods());

    const dims = getActiveBikeDims();
    const searchOffsets = [
      [0, 0],
      [1.2, 0.4],
      [-1.2, 0.4],
      [0, 1.4],
      [2.2, 0.8],
      [-2.2, 0.8],
      [0, 2.6],
      [1.6, 2.2],
      [-1.6, 2.2],
      [3.2, 1.6],
      [-3.2, 1.6],
      [0, -1.2],
    ];
    let spot = null;
    for (let i = 0; i < searchOffsets.length; i++) {
      const cx = tx + searchOffsets[i][0];
      const cz = tz + searchOffsets[i][1];
      const ok = isNinebotSpotClear(cx, cz, ty, resolvedYaw, dims);
      if (ok) {
        spot = ok;
        break;
      }
    }
    if (!spot && collision && typeof collision.getSafeSpawnPoint === 'function') {
      const safe = collision.getSafeSpawnPoint(tx, tz, ty);
      if (safe && Number.isFinite(safe.x) && Number.isFinite(safe.z)) {
        const sy = Number.isFinite(safe.y) ? safe.y : groundAt(safe.x, safe.z);
        spot = { x: safe.x, y: sy, z: safe.z };
      }
    }
    if (!spot) {
      const surf = collision?.sampleWalkableY?.(tx, tz, ty, { stepUp: 1.2 });
      const sy = surf && !surf.inWaterBlocked && Number.isFinite(surf.y) ? surf.y : groundAt(tx, tz);
      spot = { x: tx, y: sy, z: tz };
    }

    B.x = spot.x;
    B.y = spot.y;
    B.z = spot.z;
    B.heading = resolvedYaw;
    B.speed = 0;
    B.steer = 0;
    B.steerHold = 0;
    bikeImpactCarrySpeed = 0;
    bikeImpactCarryTimer = 0;
    B.lean = 0;
    B.wheelie = 0;
    B.wheelieV = 0;
    B.velY = 0;
    B.grounded = true;
    B.braking = false;
    B.tippedOver = false;
    B.tipAngle = 0;
    B.tipVel = 0;
    B.deployed = true;
    if (bike?.group) bike.group.visible = true;

    // 同步模型姿态并立刻通过 WorldCollision.setDynamicOBB 注册停放碰撞体
    syncBike(0);

    if (opts?.pulse !== false) {
      bike.pulseUnlock?.();
    }
    if (!opts?.silent && opts?.playSound !== false) {
      getSound()?.playNinebotUnlock?.();
    }
    ninebotUnlockCooldown = 12.0;
    wasNearParkedNinebot = Math.hypot(B.x - pos.x, B.z - pos.z) <= 5.8;
    emit('vehicle', { action: 'summon', id: 'ninebot', starter: true });
    return { x: B.x, y: B.y, z: B.z, heading: B.heading, id: 'ninebot' };
  }

  function selectTwoWheeler(id, opts = {}) {
    if (REMOVED_VEHICLE_SET.has(id)) return false;
    const vType = normalizeVehicleId(id);
    if (!isTwoWheeler(vType)) return false;
    if (!checkVehicleAccessOrEmit(vType, Boolean(opts?.bypassUnlock), { allowIndoorAutoExit: Boolean(opts?.summon) })) return false;
    switchActiveTwoWheeler(vType);
    if (opts?.summon) return summonVehicle(vType, opts);
    return true;
  }

  function switchActiveFourWheeler(nextCarId) {
    ensureFourWheeler(nextCarId);
    if (activeCarId === nextCarId) {
      carHandling = getFourWheelerHandling(activeCarId);
      applyVehicleModsToInst(activeCarId, fourWheelers[activeCarId]);
      driftSmoke.setSmokeColor?.(getVehicleSmokeId(getSavedVehicleMods(activeCarId)));
      return;
    }
    if (C.deployed) {
      recallVehicle('car', { silent: true, reason: 'switch' });
    }
    activeCarId = nextCarId;
    carHandling = getFourWheelerHandling(activeCarId);
    applyVehicleModsToInst(activeCarId, fourWheelers[activeCarId]);
    driftSmoke.setSmokeColor?.(getVehicleSmokeId(getSavedVehicleMods(activeCarId)));
    for (const veh of Object.values(fourWheelers)) if (veh?.group) veh.group.visible = false;
    touchVehicleLRU('car', activeCarId);
    evictIdleVehiclesLRU();
    vmState = '';
  }

  function summonVehicle(id, opts = null) {
    if (REMOVED_VEHICLE_SET.has(id)) return false;
    if (pickupBike) abortBikePickup();
    const vType = normalizeVehicleId(id);
    const bypassUnlock = Boolean(opts?.bypassUnlock);
    const silent = Boolean(opts?.silent);
    const autoMount = Boolean(opts?.autoMount);
    if (!checkVehicleAccessOrEmit(vType, bypassUnlock, { allowIndoorAutoExit: true })) return false;
    if (indoorLocked) {
      beforeExternalRideHandler?.({ reason: 'summonVehicle', id: vType });
      if (indoorLocked) setIndoorLock(false);
    }
    if (isMotocompoActive() && (isTwoWheeler(vType) || vType === 'citymoto')) stowMotocompo();
    if (
      (isFourWheeler(vType) && mode === 'drive' && activeCarId === vType) ||
      (isTwoWheeler(vType) && mode === 'ride' && !isMotocompoActive() && activeBikeId === vType)
    ) {
      if (!silent) emit('toast', isTwoWheeler(vType) ? `你已在${getActiveBikeLabel()}上` : `你已在${getActiveCarLabel()}车内`);
      return true;
    }
    const targetCar = isFourWheeler(vType) ? ensureFourWheeler(vType) : null;
    const dims = targetCar?.DIMS;
    const truckSpot = dims?.clearanceSections ? findTruckParking(dims) : null;
    if (dims?.clearanceSections && !truckSpot) return false;
    if (mode !== 'foot') {
      dismount({ silent: true });
    }
    recallOtherVehiclesIfSingle(vType);
    if (isFourWheeler(vType)) {
      switchActiveFourWheeler(vType);
      const curCar = ensureActiveCar();
      stowParkedEquipment(curCar);
      const placed = placeCarNearPlayer({ onlyIfFar: false, preferFront: true, truckSpot });
      if (!placed) {
        C.deployed = false;
        if (curCar.group) curCar.group.visible = false;
        syncVehicleColliders();
        if (!silent && !dims?.clearanceSections) {
          const nearZone = venueProtectionRegistry?.findBlockingZoneForPoint?.(pos.x, pos.z, 3.2, pos.y);
          emit(
            'toast',
            nearZone
              ? `${nearZone.label}净空区内禁止停放车辆，请移步外侧广场再召唤`
              : '当前地形狭窄，无法安全停放载具，请移步宽敞平地再召唤'
          );
        }
        return false;
      }
      C.deployed = true;
      curCar.group.visible = true;
      applyVehicleModsToInst(vType, curCar);
      playSummonVfxAt(C.x, C.y, C.z, Math.max(1.8, (Number(curCar?.DIMS?.length) || 4.0) * 0.55));
      if (autoMount) {
        mountVehicle(vType, 0, { silent });
      } else {
        getSound()?.playVehicleSummon?.();
        if (!silent) emit('toast', getActiveCarLabel() + '已停靠在前方');
      }
      syncVehicleColliders();
      emit('vehicle', { action: 'summon', id: vType });
      return true;
    }
    switchActiveTwoWheeler(vType);
    const placedBike = placeBikeNearPlayer({ preferFront: true });
    if (!placedBike) {
      B.deployed = false;
      if (bike?.group) bike.group.visible = false;
      syncVehicleColliders();
      if (!silent) {
        const nearZone = venueProtectionRegistry?.findBlockingZoneForPoint?.(pos.x, pos.z, 2.5, pos.y);
        emit(
          'toast',
          nearZone
            ? `${nearZone.label}净空区内禁止停放车辆，请移步外侧广场再召唤`
            : '当前地形狭窄，无法安全停放载具，请移步宽敞平地再召唤'
        );
      }
      return false;
    }
    B.deployed = true;
    bike.group.visible = true;
    applyVehicleModsToInst(vType, bike);
    playSummonVfxAt(B.x, B.y, B.z, 1.35);
    if (autoMount) {
      mountVehicle(vType, 0, { silent });
    } else {
      getSound()?.playVehicleSummon?.();
      if (!silent) emit('toast', `${getActiveBikeLabel()}已停靠在前方`);
    }
    syncVehicleColliders();
    emit('vehicle', { action: 'summon', id: vType });
    return true;
  }

  function enterVehicle(type, opts = {}) {
    if (REMOVED_VEHICLE_SET.has(type)) return false;
    const vType = normalizeVehicleId(type);
    if (!checkVehicleAccessOrEmit(vType, Boolean(opts?.bypassUnlock), { allowIndoorAutoExit: true })) return false;
    if (indoorLocked) {
      beforeExternalRideHandler?.({ reason: 'summonVehicle', id: vType });
      if (indoorLocked) setIndoorLock(false);
    }
    if (isMotocompoActive() && (isTwoWheeler(vType) || vType === 'citymoto')) stowMotocompo();
    const seatIndex = Number.isInteger(opts.seatIndex) ? opts.seatIndex : 0;
    const silent = Boolean(opts.silent);
    if (
      (isFourWheeler(vType) && mode === 'drive' && activeCarId === vType) ||
      (isTwoWheeler(vType) && mode === 'ride' && !isMotocompoActive() && activeBikeId === vType)
    ) {
      if (Number.isInteger(opts.seatIndex) && opts.seatIndex !== activeSeatIndex) {
        switchSeat(opts.seatIndex);
      }
      return true;
    }
    const needPlace = activeCarId !== vType || !C.deployed || Math.hypot(C.x - pos.x, C.z - pos.z) > 12 || Math.abs(C.y - pos.y) > 3;
    const targetCar = isFourWheeler(vType) ? ensureFourWheeler(vType) : null;
    const needsTruckSpace = needPlace && targetCar?.DIMS?.clearanceSections;
    const truckSpot = needsTruckSpace ? findTruckParking(targetCar.DIMS) : null;
    if (needsTruckSpace && !truckSpot) return false;
    if (mode !== 'foot') {
      dismount({ silent: true });
    }
    recallOtherVehiclesIfSingle(vType);
    if (isFourWheeler(vType)) {
      switchActiveFourWheeler(vType);
      const curCar = ensureActiveCar();
      if (needPlace) {
        const placed = placeCarNearPlayer({ onlyIfFar: false, preferFront: true, truckSpot,
          parkingHeading: opts.parkingHeading, parkingCandidates: opts.parkingCandidates });
        if (!placed) {
          C.deployed = false;
          if (curCar.group) curCar.group.visible = false;
          syncVehicleColliders();
          if (!silent && !needsTruckSpace) {
            emit('toast', '当前地形狭窄，无法安全停放载具，请移步宽敞平地再上车');
          }
          return false;
        }
      }
      C.deployed = true;
      if (curCar.group) curCar.group.visible = true;
    } else {
      const needPlaceBike =
        activeBikeId !== vType || !B.deployed || Math.hypot(B.x - pos.x, B.z - pos.z) > 12 || Math.abs(B.y - pos.y) > 3;
      switchActiveTwoWheeler(vType);
      if (needPlaceBike) {
        const placedBike = placeBikeNearPlayer({ preferFront: true,
          parkingHeading: opts.parkingHeading, parkingCandidates: opts.parkingCandidates });
        if (!placedBike) {
          B.deployed = false;
          if (bike?.group) bike.group.visible = false;
          syncVehicleColliders();
          if (!silent) {
            emit('toast', '当前地形狭窄，无法安全停放载具，请移步宽敞平地再上车');
          }
          return false;
        }
      }
      B.deployed = true;
      if (bike.group) bike.group.visible = true;
    }
    const ok = mountVehicle(vType, seatIndex, { silent });
    if (ok) emit('vehicle', { action: 'enter', id: vType });
    return ok;
  }

  function getVehicleStatus(id) {
    if (REMOVED_VEHICLE_SET.has(id)) {
      return {
        id,
        deployed: false,
        driving: false,
        distance: null,
        headlightsOn: false,
        hazardsOn: false,
        occupantCount: 0,
      };
    }
    const vType = normalizeVehicleId(id);
    if (isFourWheeler(vType)) {
      const isThisDeployed = Boolean(C.deployed && activeCarId === vType);
      const isThisDriving = mode === 'drive' && activeCarId === vType;
      return {
        id: vType,
        deployed: isThisDeployed,
        driving: isThisDriving,
        distance: isThisDeployed ? Math.round(Math.hypot(C.x - pos.x, C.z - pos.z)) : null,
        headlightsOn: isThisDeployed ? C.headlightsOn : false,
        hazardsOn: isThisDeployed ? C.hazardsOn : false,
        occupantCount: isThisDriving ? countOccupants(carSeats) : 0,
      };
    }
    const delivery = savedDeliveryState ?? B;
    const isThisActive = activeBikeId === vType;
    const isThisDeployed = Boolean(delivery.deployed && isThisActive);
    const isThisDriving = mode === 'ride' && !isMotocompoActive() && isThisActive;
    return {
      id: vType,
      deployed: isThisDeployed,
      driving: isThisDriving,
      distance: isThisDeployed ? Math.round(Math.hypot(delivery.x - pos.x, delivery.z - pos.z)) : null,
      headlightsOn: isThisDeployed ? delivery.headlightsOn : false,
      hazardsOn: isThisDeployed ? delivery.hazardsOn : false,
      occupantCount: isThisDriving ? countOccupants(bikeSeats) : 0,
    };
  }

  function getVehiclePreviewSource(id) {
    if (REMOVED_VEHICLE_SET.has(id)) return null;
    const vType = normalizeVehicleId(id);
    const makeVehicle = {
      ...collectorFactories,
      yepcamp: createYepCamper,
      e100: createBaojunE100,
      miniev: createWulingMiniEV,
      nightvan: createGubuNightVan,
      flowertruck: createFlowerTruck,
    }[vType];
    if (makeVehicle) {
      return () => {
        const m = makeVehicle(engine.materials);
        if (vType === 'nightvan') m.setStallOpen(true, true);
        m.setHeadlights(true);
        m.update(0.5, { headlightsOn: true, isNight: false, nightFactor: 0, speed: 0, steer: 0.14 });
        return m.group;
      };
    }
    if (vType === 'ae86') {
      return () => {
        const m = createAE86(engine.materials);
        // 棚拍定妆照：经典跳灯升起 + 轻微前轮打角，零干扰场景实车
        m.setHeadlights(true);
        m.update(1.0, { headlightsOn: true, isNight: false, nightFactor: 0, speed: 0, steer: 0.14 });
        return m.group;
      };
    }
    if (vType === 'ninebot') {
      return () => {
        const m = createNinebotScooter(engine.materials, { isRemote: false, mods: getSavedNinebotMods() });
        if (m.parts?.kickstand) m.parts.kickstand.visible = true;
        if (m.parts?.lean) m.parts.lean.rotation.z = 0.06;
        if (m.parts?.frontFork) m.parts.frontFork.rotation.y = 0.16;
        m.setHeadlights?.(true);
        m.update?.(0.1, { parked: true, headlightsOn: true, isNight: false, speed: 0, steer: 0.16, lean: 0.06 });
        return m.group;
      };
    }
    if (Object.hasOwn(motoFactories, vType)) {
      return () => {
        const m = motoFactories[vType](engine.materials);
        if (m.parts?.kickstand) m.parts.kickstand.visible = true;
        if (m.parts?.lean) m.parts.lean.rotation.z = 0.06;
        if (m.parts?.frontFork) m.parts.frontFork.rotation.y = 0.16;
        m.setHeadlights?.(true);
        m.update?.(0.1, { parked: true, headlightsOn: true, isNight: false, speed: 0, steer: 0.16, lean: 0.06 });
        return m.group;
      };
    }
    return () => {
      const m = createNinebotScooter(engine.materials, { isRemote: false, mods: getSavedNinebotMods() });
      if (m.parts?.kickstand) m.parts.kickstand.visible = true;
      if (m.parts?.lean) m.parts.lean.rotation.z = 0.06;
      if (m.parts?.frontFork) m.parts.frontFork.rotation.y = 0.16;
      m.setHeadlights?.(true);
      m.update?.(0.1, { parked: true, headlightsOn: true, isNight: false, speed: 0, steer: 0.16, lean: 0.06 });
      return m.group;
    };
  }

  function switchSeat(idx = null) {
    if (mode !== 'drive' && mode !== 'ride') return false;
    const veh = getActiveVehicleObj();
    if (!veh || !Array.isArray(veh.seats) || veh.seats.length === 0) return false;
    const occ = getActiveOccupancy();
    const maxSeats = veh.seats.length;
    const targetIdx =
      idx === null || idx === undefined
        ? (activeSeatIndex + 1) % maxSeats
        : THREE.MathUtils.clamp(Math.floor(idx), 0, maxSeats - 1);
    if (targetIdx === activeSeatIndex) return false;

    const prevIdx = activeSeatIndex;
    const occupantAtTarget = occ[targetIdx];
    const vType = mode === 'drive' ? activeCarId : activeBikeId;

    // 若目标座位已有同乘伙伴，自动与伙伴互换座位绝不重叠
    if (typeof occupantAtTarget === 'number') {
      occ[prevIdx] = occupantAtTarget;
      const compAv = passengerPool[occupantAtTarget];
      if (compAv) attachAvatarToSeat(compAv, veh.seats[prevIdx], vType);
    } else {
      occ[prevIdx] = null;
    }

    occ[targetIdx] = 'player';
    activeSeatIndex = targetIdx;
    attachAvatarToSeat(avatar, veh.seats[targetIdx], vType);
    vmState = '';
    emit('toast', `已切换至 ${veh.seats[targetIdx].name}`);
    return true;
  }

  function unstuck() {
    if (crashLaunch) abortCrashLaunch();
    if (pickupBike) abortBikePickup();
    if (externalRide) {
      if (typeof externalRide.onUnstuck === 'function' && externalRide.onUnstuck()) {
        return;
      }
      if (typeof externalUnstuckHandler === 'function' && externalUnstuckHandler()) {
        return;
      }
      externalRide.onTeleport?.();
      if (externalRide) setExternalRide(null);
    }
    resetFootActionStates();
    wallKickUsed = false;
    crouch = false;
    if (indoorLocked && indoorBounds) {
      let rx = pos.x;
      let rz = pos.z;
      if (Number.isFinite(indoorBounds.minX) && Number.isFinite(indoorBounds.maxX)) {
        rx = THREE.MathUtils.clamp(rx, indoorBounds.minX, indoorBounds.maxX);
      }
      if (Number.isFinite(indoorBounds.minZ) && Number.isFinite(indoorBounds.maxZ)) {
        rz = THREE.MathUtils.clamp(rz, indoorBounds.minZ, indoorBounds.maxZ);
      }
      const blockers = indoorBounds.obstacles;
      if (Array.isArray(blockers)) {
        for (let iter = 0; iter < 2; iter++) {
          for (let i = 0; i < blockers.length; i++) {
            const b = blockers[i];
            if (!isIndoorObstacleActiveAtY(b, pos.y)) continue;
            const loX = b.minX - RADIUS;
            const hiX = b.maxX + RADIUS;
            const loZ = b.minZ - RADIUS;
            const hiZ = b.maxZ + RADIUS;
            if (rx > loX && rx < hiX && rz > loZ && rz < hiZ) {
              const pL = rx - loX;
              const pR = hiX - rx;
              const pB = rz - loZ;
              const pF = hiZ - rz;
              const m = Math.min(pL, pR, pB, pF);
              if (m === pL) rx = loX;
              else if (m === pR) rx = hiX;
              else if (m === pB) rz = loZ;
              else rz = hiZ;
            }
          }
        }
      }
      if (Number.isFinite(indoorBounds.minX) && Number.isFinite(indoorBounds.maxX)) {
        rx = THREE.MathUtils.clamp(rx, indoorBounds.minX, indoorBounds.maxX);
      }
      if (Number.isFinite(indoorBounds.minZ) && Number.isFinite(indoorBounds.maxZ)) {
        rz = THREE.MathUtils.clamp(rz, indoorBounds.minZ, indoorBounds.maxZ);
      }
      const surf = sampleIndoorSurface(rx, rz, pos.y, indoorBounds, indoorFloorY);
      pos.set(rx, surf.floorY, rz);
      lastIndoorCeilingY = surf.ceilingY;
      vel.set(0, 0);
      velY = 0;
      grounded = true;
      group.position.copy(pos);
      emit('toast', '已重置到室内安全位置');
      return;
    }
    const base = mode === 'drive' ? C : mode === 'ride' ? B : pos;
    const prefY = Number.isFinite(base.y) ? base.y : null;
    let p = null;
    if (collision && typeof collision.getSafeSpawnPoint === 'function') {
      const offsets = [
        [1.5, 1.5],
        [-1.5, 1.5],
        [1.5, -1.5],
        [-1.5, -1.5],
        [0, 0],
      ];
      let fallback = null;
      for (let i = 0; i < offsets.length; i++) {
        const cand = collision.getSafeSpawnPoint(base.x + offsets[i][0], base.z + offsets[i][1], prefY);
        if (!cand) continue;
        if (!fallback) fallback = cand;
        const sameDeck = prefY === null || Math.abs(cand.y - prefY) <= 4.0;
        const obsClear =
          !obstacleGrid ||
          !obstacleGrid.blockedAt(cand.x, cand.z, RADIUS * 0.85, cand.y + 0.24, cand.y + AVATAR_HEIGHT);
        if (sameDeck && obsClear) {
          p = cand;
          break;
        }
      }
      if (!p) p = fallback;
    }
    if (!p) return;
    obstacleGrid?.warmAround?.(p.x, p.z);
    if (mode === 'drive') {
      C.x = p.x;
      C.y = p.y;
      C.z = p.z;
      C.speed = 0;
      C.velY = 0;
      C.grounded = true;
      C.driftSlip = 0;
      C.driftDir = 0;
      C.driftTime = 0;
      C.bodyRoll = 0;
      C.drifting = false;
      driftSmoke.clear();
      updateCarSlope(1, true);
      syncCar(0);
    } else if (mode === 'ride') {
      B.x = p.x;
      B.y = p.y;
      B.z = p.z;
      B.speed = 0;
      B.velY = 0;
      B.grounded = true;
      syncBike(0);
    }
    pos.set(p.x, p.y, p.z);
    vel.set(0, 0);
    velY = 0;
    grounded = true;
    pivotS.set(pos.x, pos.y + 1.55, pos.z);
    _overheadState.lastRayX = Infinity;
    _overheadState.lastRayY = Infinity;
    _overheadState.lastRayZ = Infinity;
    _overheadState.rayTimer = 0;
    _overheadState.lastFrameSeq = -1;
    syncVehicleColliders();
    emit('toast', '已脱困，移到附近安全地面');
  }

  function setView(v, { notify = true } = {}) {
    const next = v === 'first' ? 'first' : 'third';
    if (indoorLocked && indoorForceFirstPerson && next !== 'first') {
      emit('viewLocked', { reason: 'indoor' });
      return;
    }
    view = next;
    if (view === 'third' && camPitch < -0.82) camPitch = -0.82;
    if (view === 'first' && (mode === 'drive' || mode === 'ride')) {
      camYaw = mode === 'drive' ? C.heading : B.heading;
      camPitch = 0.06;
    } else if (view === 'first' && externalRide) {
      camYaw = facing;
      camPitch = 0.16;
    } else if (view === 'third' && externalRide) {
      externalAvatarHidden = false;
      avatar.visible = true;
    }
    vmState = '';
    emit('view', view);
    if (notify) emit('toast', view === 'first' ? '第一人称视角 · V 切回' : '第三人称视角');
  }

  function setIndoorLock(on, opts = {}) {
    const next = Boolean(on);
    if (next) {
      if (crashLaunch) abortCrashLaunch({ restoreView: false });
      if (pickupBike) abortBikePickup();
      if (!indoorLocked) savedOutdoorView = view;
      indoorLocked = true;
      indoorForceFirstPerson = opts.forceFirstPerson !== false;
      indoorFov = Number.isFinite(Number(opts.fov)) ? Number(opts.fov) : 70;
      indoorMaxWalkSpeed = Number.isFinite(Number(opts.maxWalkSpeed)) ? Number(opts.maxWalkSpeed) : 2.35;
      indoorBounds = opts.bounds && typeof opts.bounds === 'object' ? { ...opts.bounds } : null;
      indoorFloorY = Number.isFinite(Number(opts.floorY)) ? Number(opts.floorY) : null;
      lastIndoorCeilingY = null;
      if (mode !== 'foot') dismount({ silent: true });
      crouch = false;
      resetFootActionStates();
      vel.set(0, 0);
      velY = 0;
      grounded = true;
      if (indoorBounds) {
        if (Number.isFinite(indoorBounds.minX) && Number.isFinite(indoorBounds.maxX)) {
          pos.x = THREE.MathUtils.clamp(pos.x, indoorBounds.minX, indoorBounds.maxX);
        }
        if (Number.isFinite(indoorBounds.minZ) && Number.isFinite(indoorBounds.maxZ)) {
          pos.z = THREE.MathUtils.clamp(pos.z, indoorBounds.minZ, indoorBounds.maxZ);
        }
      }
      if (indoorFloorY !== null) pos.y = indoorFloorY;
      group.position.copy(pos);
      view =
        opts.defaultView === 'third' || opts.defaultView === 'first'
          ? opts.defaultView
          : indoorForceFirstPerson
            ? 'first'
            : 'third';
      vmState = '';
      syncFirstPersonVisibility(
        view === 'first' && !photo && !cameraOverride,
        view === 'first' && !photo && !cameraOverride
      );
      emit('view', view);
      return true;
    }
    if (!indoorLocked) return false;
    indoorLocked = false;
    indoorForceFirstPerson = true;
    indoorBounds = null;
    indoorFloorY = null;
    lastIndoorCeilingY = null;
    setView(savedOutdoorView, { notify: false });
    return false;
  }

  function setAvatarLook(look, cosmeticsOverride = null) {
    if (!look || typeof look !== 'object') return avatar;
    currentAvatarLook = { ...look };
    if (cosmeticsOverride && typeof cosmeticsOverride === 'object') {
      currentAvatarCosmetics = { ...currentAvatarCosmetics, ...cosmeticsOverride };
    }
    const prevAvatar = avatar;
    const prevFpArms = fpArms;
    const parent = prevAvatar.parent || group;
    const prevPos = prevAvatar.position.clone();
    const prevRot = prevAvatar.rotation.clone();
    const prevVis = prevAvatar.visible;
    const prevArmsVis = prevFpArms?.group?.visible ?? false;

    const nextAvatar = createStreetAvatar(engine.materials, currentAvatarLook, {
      cosmetics: currentAvatarCosmetics,
    });
    nextAvatar.position.copy(prevPos);
    nextAvatar.rotation.copy(prevRot);
    nextAvatar.visible = prevVis;
    parent.add(nextAvatar);

    const nextFpArms = createFirstPersonArms(engine.materials, nextAvatar.userData.look);
    nextFpArms.group.visible = prevArmsVis;
    nextFpArms.group.traverse((o) => o.layers.set(VIEWMODEL_LAYER));
    playerDynamicRoot.add(nextFpArms.group);

    avatar = nextAvatar;
    fpArms = nextFpArms;
    // 在销毁旧人物模型前先将雨伞迁移到新人物右手手骨，避免共享几何体被误释放
    playerUmbrella.attachToAvatar(nextAvatar);
    safeDisposeInstance(prevAvatar, { removeFromParent: true });
    if (prevFpArms?.dispose) prevFpArms.dispose();
    else if (prevFpArms?.group) safeDisposeInstance(prevFpArms.group, { removeFromParent: true });
    vmState = '';
    return avatar;
  }

  function setAvatarCosmetics(cosmetics = null) {
    const eq = cosmetics && typeof cosmetics === 'object' ? cosmetics : progressStore?.getEquippedCosmetics?.() || {};
    const homeSchool = String(eq.homeSchool ?? progressStore?.getProfile?.()?.homeSchool ?? '');
    const next = {
      outfit: String(eq.outfit || ''),
      backpack: String(eq.backpack || ''),
      handheld: String(eq.handheld || ''),
      homeSchool,
    };
    const needRebuild =
      next.outfit !== currentAvatarCosmetics.outfit ||
      next.homeSchool !== currentAvatarCosmetics.homeSchool;
    currentAvatarCosmetics = next;
    if (needRebuild) {
      const baseLook = currentAvatarLook || avatar?.userData?.look || progressStore?.getProfile?.()?.avatarLook || {};
      return setAvatarLook(baseLook, next);
    }
    if (typeof avatar?.userData?.setCosmetics === 'function') {
      avatar.userData.setCosmetics({ backpack: next.backpack, handheld: next.handheld });
    }
    return avatar;
  }

  function setWeatherGrip(mul = 1.0) {
    const v = Number(mul);
    weatherGrip = THREE.MathUtils.clamp(Number.isFinite(v) ? v : 1.0, 0.75, 1.05);
    return weatherGrip;
  }

  let walkSpeedMul = 1.0;
  function setSpeedMultiplier(mult = 1.0) {
    const v = Number(mult);
    walkSpeedMul = THREE.MathUtils.clamp(Number.isFinite(v) ? v : 1.0, 0.6, 1.45);
    return walkSpeedMul;
  }

  let lastBumpEmitT = 0;
  let lastGuardrailEmitT = 0;
  function emitVehicleBump(intensity, modeName) {
    const now = performance.now();
    if (now - lastBumpEmitT < 320) return;
    lastBumpEmitT = now;
    emit('bump', { intensity: THREE.MathUtils.clamp(Number(intensity) || 0, 0, 1), mode: modeName });
  }

  // 查询当前摆摊/露营经营状态（nightvan / flowertruck 掀尾门或尾板，yepcamp 展开天幕）
  function getActiveStallStatus() {
    if (!C.deployed) {
      return { active: false, vehicleId: null, x: 0, y: 0, z: 0 };
    }
    const car = getActiveCar();
    if (!car) {
      return { active: false, vehicleId: null, x: 0, y: 0, z: 0 };
    }
    if (activeCarId !== 'nightvan' && activeCarId !== 'flowertruck' && activeCarId !== 'yepcamp') {
      return { active: false, vehicleId: null, x: 0, y: 0, z: 0 };
    }
    const isOpen =
      activeCarId === 'yepcamp'
        ? Boolean(car.getAwningOpen?.())
        : Boolean(car.getStallOpen?.());
    if (!isOpen) {
      return { active: false, vehicleId: null, x: 0, y: 0, z: 0 };
    }
    return {
      active: true,
      vehicleId: activeCarId,
      x: C.x,
      y: C.y,
      z: C.z,
    };
  }

  function setPhoto(on) {
    photo = !!on;
    if (photo) {
      if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
      const base = mode === 'drive' ? C : mode === 'ride' ? B : pos;
      const d = engine.camera.position.clone().sub(new THREE.Vector3(base.x, base.y + 1.1, base.z));
      photoCam.yaw = Math.atan2(d.x, d.z);
      photoCam.dist = THREE.MathUtils.clamp(d.length(), 1.2, 12);
      photoCam.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(d.y / Math.max(0.01, d.length()), -1, 1)), -0.3, 1.3);
      avatar.userData.setHeadVisible(true);
    } else {
      avatar.userData.setHeadVisible(view !== 'first');
    }
    clearAllKeys();
    emit('photo', photo);
  }

  function capturePhoto() {
    getSound()?.playCameraShutter?.();
    engine.renderOnce && engine.renderOnce();
    const url = engine.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    const d = new Date();
    a.download = `网上柳州_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.png`;
    a.href = url;
    a.click();
    emit('toast', '照片已保存');
  }

  function summonBike() {
    return summonVehicle(activeBikeId || 'ninebot');
  }

  function summonCar() {
    return summonVehicle('ae86');
  }

  function resetFootActionStates() {
    parkour = null;
    canParkourHint = null;
    coyoteTimer = 0;
    jumpBufferTimer = 0;
    jumpQueued = false;
    airDiveUsed = false;
    diveLandingGrace = 0;
    stumbleTimer = 0;
    stumbleT = 0;
    waterSplashActive = false;
    waterSplashT = 0;
    swimming = false;
    swimSprint = false;
    swimNearEdge = false;
    swimExitWorld = null;
    swimBasinId = null;
    swimCanDive = false;
    swimDive = 0;
    slideYaw = null;
    swimHopCooldown = 0;
    activePlatformSurf = null;
    platformVelX = 0;
    platformVelZ = 0;
    footFallPeakY = pos.y;
  }

  function setExternalImpulse(vx = 0, vy = 0, vz = 0) {
    if (mode !== 'foot' || indoorLocked) return;
    if (parkour && parkour.state !== 'wallkick') parkour = null;
    vel.x += Number(vx) || 0;
    vel.y += Number(vz) || 0;
    const ny = Number(vy) || 0;
    if (ny > 0) {
      velY = Math.max(velY, ny);
      grounded = false;
      coyoteTimer = 0;
    }
  }

  function triggerStumble(vx = 0, vy = 0, vz = 0, duration = 0.55) {
    if (mode !== 'foot' || indoorLocked || waterSplashActive) return;
    const dur = Number.isFinite(duration) && duration > 0 ? duration : 0.55;
    parkour = null;
    crouch = false;
    diveLandingGrace = 0;
    if (emote) stopEmote();
    const ix = Number(vx) || 0;
    const iz = Number(vz) || 0;
    const iy = Number(vy) || 0;
    vel.x += ix;
    vel.y += iz;
    if (iy > 0) {
      velY = Math.max(velY, iy);
      grounded = false;
      coyoteTimer = 0;
    }
    stumbleDur = Math.max(dur, 0.18);
    stumbleTimer = Math.max(stumbleTimer, stumbleDur);
    stumbleT = 0;
    stumbleFreeFlight = false;
    const lat = ix * Math.cos(facing) - iz * Math.sin(facing);
    stumbleSide = Math.abs(lat) > 0.1 ? Math.sign(lat) : (parkourSideFlip = -parkourSideFlip);
  }

  function triggerKnockoutLaunch(vx = 0, vy = 7.0, vz = 0, duration = 0.45) {
    if (mode !== 'foot' || indoorLocked || waterSplashActive) return;
    const rawDur = Number.isFinite(duration) && duration > 0 ? duration : 0.45;
    const dur = Math.min(0.45, Math.max(0.28, rawDur));
    parkour = null;
    crouch = false;
    diveLandingGrace = 0;
    if (emote) stopEmote();
    const ix = Number(vx) || 0;
    const iz = Number(vz) || 0;
    const iy = Number(vy) || 7.0;
    vel.set(ix, iz);
    velY = Math.max(velY, iy);
    grounded = false;
    coyoteTimer = 0;
    stumbleDur = dur;
    stumbleTimer = Math.min(0.45, Math.max(stumbleTimer, stumbleDur));
    stumbleT = 0;
    stumbleFreeFlight = true;
    const lat = ix * Math.cos(facing) - iz * Math.sin(facing);
    stumbleSide = Math.abs(lat) > 0.1 ? Math.sign(lat) : (parkourSideFlip = -parkourSideFlip);
  }

  function setCoursePhysics(profile = null) {
    coursePhysics = profile && typeof profile === 'object' ? { ...profile } : null;
  }

  function getVelocity() {
    return { vx: vel.x, vy: velY, vz: vel.y };
  }

  function setWaterSplashState(active) {
    const next = Boolean(active);
    if (next === waterSplashActive) return;
    waterSplashActive = next;
    if (waterSplashActive) {
      waterSplashT = 0;
      parkour = null;
      crouch = false;
      stumbleTimer = 0;
      diveLandingGrace = 0;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
      jumpQueued = false;
      if (emote) stopEmote();
    }
  }

  function getParkourState() {
    if (waterSplashActive) return 'water_flail';
    if (stumbleTimer > 0) return 'stumble';
    if (parkour && parkour.state) return parkour.state;
    if (slideYaw !== null && !swimming) return 'slide';
    return 'none';
  }

  function buildAvatarParkourPayload() {
    if (waterSplashActive) {
      return { state: 'water_flail', t: waterSplashT, dur: 1.0, side: 1 };
    }
    if (stumbleTimer > 0) {
      return { state: 'stumble', t: stumbleT, dur: stumbleDur, side: stumbleSide };
    }
    if (parkour) {
      return {
        state: parkour.state,
        t: parkour.t,
        dur: parkour.dur,
        side: parkour.side || 1,
        belly: Boolean(parkour.belly),
      };
    }
    if (slideYaw !== null && !swimming) return {state:'slide',t:.45,dur:1,side:1};
    return null;
  }

  function setCameraEffects({ fovOffset = 0, rollRad = 0, speedBlur: fxBlur = 0, shake = 0 } = {}) {
    externalCamFx.fovOffset = Number.isFinite(fovOffset) ? THREE.MathUtils.clamp(fovOffset, -20, 30) : 0;
    externalCamFx.rollRad = Number.isFinite(rollRad) ? THREE.MathUtils.clamp(rollRad, -0.35, 0.35) : 0;
    externalCamFx.speedBlur = Number.isFinite(fxBlur) ? THREE.MathUtils.clamp(fxBlur, 0, 1) : 0;
    externalCamFx.shake = Number.isFinite(shake) ? THREE.MathUtils.clamp(shake, 0, 1.5) : 0;
  }

  function probeParkourAhead(dirX, dirZ) {
    if (mode !== 'foot' || indoorLocked) return null;
    const len = Math.hypot(dirX, dirZ);
    const ux = len > 1e-4 ? dirX / len : Math.sin(facing);
    const uz = len > 1e-4 ? dirZ / len : Math.cos(facing);

    // 1. 小区/学校/医院实心围墙
    if (collision && typeof collision.probeWallAhead === 'function') {
      const hit = collision.probeWallAhead(pos.x, pos.y, pos.z, ux, uz, 1.25);
      if (hit && Number.isFinite(hit.topY)) {
        const dh = hit.topY - pos.y;
        if (dh >= 0.45 && dh <= 2.75) {
          const hitX = Number.isFinite(hit.hitX) ? hit.hitX : pos.x + ux * 0.7;
          const hitZ = Number.isFinite(hit.hitZ) ? hit.hitZ : pos.z + uz * 0.7;
          const landX = Number.isFinite(hit.landX) ? hit.landX : hitX + ux * 0.95;
          const landZ = Number.isFinite(hit.landZ) ? hit.landZ : hitZ + uz * 0.95;
          const landY = Number.isFinite(hit.landY) ? hit.landY : groundAt(landX, landZ);
          return {
            type: dh <= 1.38 ? 'vault' : 'climb',
            kind: 'compound_wall',
            hitX,
            hitZ,
            normalX: Number.isFinite(hit.normalX) ? hit.normalX : -ux,
            normalZ: Number.isFinite(hit.normalZ) ? hit.normalZ : -uz,
            topY: hit.topY,
            landX,
            landZ,
            landY,
            dirX: ux,
            dirZ: uz,
          };
        }
      }
    }

    // 2. 优先检测高处可行走平台/墩台顶面（如桥墩承台、石台、台阶），有可行走顶面时直接攀上顶面，绝不错误翻进空心内部！
    if (collision && typeof collision.sampleWalkableY === 'function') {
      const plx = pos.x + ux * 0.95;
      const plz = pos.z + uz * 0.95;
      const ps = collision.sampleWalkableY(plx, plz, pos.y + 2.5, { stepUp: 2.7 });
      if (ps && !ps.inWaterBlocked && Number.isFinite(ps.y)) {
        const dh = ps.y - pos.y;
        if (dh >= 0.45 && dh <= 2.65) {
          const inBldg = collision.isPointInsideAnyBuilding?.(plx, plz, RADIUS) && ps.y <= groundAt(plx, plz) + 2.6;
          const inWall = collision.isPointBlockedByWallSegs?.(plx, plz, RADIUS * 0.8, ps.y);
          const inDyn = collision.isDynamicBlocked?.(plx, plz, RADIUS, ps.y, ps.y + AVATAR_HEIGHT);
          const clearTop =
            !inBldg &&
            !inWall &&
            !inDyn &&
            (!obstacleGrid || !obstacleGrid.blockedAt(plx, plz, 0.28, ps.y + 0.24, ps.y + 1.45));
          if (clearTop) {
            return {
              type: dh <= 1.38 ? 'vault' : 'climb',
              kind: 'platform',
              hitX: pos.x + ux * 0.55,
              hitZ: pos.z + uz * 0.55,
              normalX: -ux,
              normalZ: -uz,
              topY: ps.y,
              landX: plx,
              landZ: plz,
              landY: ps.y,
              dirX: ux,
              dirZ: uz,
            };
          }
        }
      }
    }

    // 3. 3D 实体薄障碍（obstacleGrid 护栏、矮墙、水上充气墙；严禁翻进无顶面的宽大空心台座/墩基/花池内部）
    if (obstacleGrid && typeof obstacleGrid.blockedAt === 'function') {
      const tx = pos.x + ux * 0.65;
      const tz = pos.z + uz * 0.65;
      if (obstacleGrid.blockedAt(tx, tz, 0.28, pos.y + 0.24, pos.y + 1.55)) {
        let topY = null;
        for (let y = pos.y + 0.35; y <= pos.y + 2.70 + 1e-4; y += 0.15) {
          if (!obstacleGrid.blockedAt(tx, tz, 0.28, y + 0.08, y + 1.45)) {
            topY = y;
            break;
          }
        }
        if (topY !== null) {
          const dh = topY - pos.y;
          const lx = pos.x + ux * 1.25;
          const lz = pos.z + uz * 1.25;
          const s =
            collision && typeof collision.sampleWalkableY === 'function'
              ? collision.sampleWalkableY(lx, lz, topY + 0.35, { stepUp: 2.8 })
              : { y: groundAt(lx, lz), inWaterBlocked: false };
          let landBlockedByCustom = false;
          if (s && Number.isFinite(s.y) && collision && typeof collision.resolveMove === 'function') {
            const chk = collision.resolveMove(lx, s.y, lz, lx, lz, RADIUS, 0.25);
            if (chk && (chk.blocked || Math.hypot(chk.x - lx, chk.z - lz) > 0.06)) {
              landBlockedByCustom = true;
            }
          }
          // 空心围合箱体检测：若落点回到地面（明显低于障碍顶面）且落点前方+侧向被同高围壁闭合，则属于宽大空心台座内部，禁止翻入！
          let insideHollowBox = false;
          if (s && Number.isFinite(s.y) && s.y < topY - 0.25) {
            const probeRayHit = (dxR, dzR) => {
              for (const dist of [0.45, 0.90, 1.35, 1.85, 2.40, 3.00]) {
                if (obstacleGrid.blockedAt(lx + dxR * dist, lz + dzR * dist, 0.22, s.y + 0.24, topY + 0.12)) {
                  return true;
                }
              }
              return false;
            };
            const hitFwd = probeRayHit(ux, uz);
            if (hitFwd) {
              const hitLeft = probeRayHit(-uz, ux);
              const hitRight = probeRayHit(uz, -ux);
              if (hitLeft || hitRight) insideHollowBox = true;
            }
          }
          const landSafe =
            s &&
            !s.inWaterBlocked &&
            Number.isFinite(s.y) &&
            !landBlockedByCustom &&
            !insideHollowBox &&
            !(collision?.isPointInsideAnyBuilding?.(lx, lz, RADIUS) && s.y <= groundAt(lx, lz) + 2.6) &&
            !collision?.isPointBlockedByWallSegs?.(lx, lz, RADIUS * 0.8, s.y) &&
            !collision?.isDynamicBlocked?.(lx, lz, RADIUS, s.y, s.y + AVATAR_HEIGHT) &&
            !obstacleGrid.blockedAt(lx, lz, 0.28, s.y + 0.24, s.y + 1.45) &&
            !obstacleGrid.blockedAt((pos.x + lx) * 0.5, (pos.z + lz) * 0.5, 0.24, topY + 0.25, topY + 1.45);
          if (landSafe) {
            if (dh <= 1.38) {
              return {
                type: 'vault',
                kind: 'obstacle',
                hitX: tx,
                hitZ: tz,
                normalX: -ux,
                normalZ: -uz,
                topY,
                landX: lx,
                landZ: lz,
                landY: s.y,
                dirX: ux,
                dirZ: uz,
              };
            }
            if (dh <= 2.70) {
              return {
                type: 'climb',
                kind: 'obstacle',
                hitX: tx,
                hitZ: tz,
                normalX: -ux,
                normalZ: -uz,
                topY,
                landX: lx,
                landZ: lz,
                landY: s.y,
                dirX: ux,
                dirZ: uz,
              };
            }
          }
        }
      }
    }

    return null;
  }

  function probeHighWallForKick(dirX, dirZ) {
    const len = Math.hypot(dirX, dirZ);
    const ux = len > 1e-4 ? dirX / len : Math.sin(facing);
    const uz = len > 1e-4 ? dirZ / len : Math.cos(facing);
    if (collision && typeof collision.probeWallAhead === 'function') {
      const hit = collision.probeWallAhead(pos.x, pos.y, pos.z, ux, uz, 0.85);
      if (hit) {
        return {
          normalX: Number.isFinite(hit.normalX) ? hit.normalX : -ux,
          normalZ: Number.isFinite(hit.normalZ) ? hit.normalZ : -uz,
        };
      }
    }
    const tx = pos.x + ux * 0.75;
    const tz = pos.z + uz * 0.75;
    if (obstacleGrid && obstacleGrid.blockedAt(tx, tz, 0.30, pos.y + 0.35, pos.y + 1.65)) {
      return { normalX: -ux, normalZ: -uz };
    }
    const r = baseMove(pos.x, pos.y, pos.z, tx, tz, RADIUS, 0.25);
    if (r.blocked) {
      return { normalX: -ux, normalZ: -uz };
    }
    return null;
  }

  function startVault(probe) {
    parkourSideFlip = -parkourSideFlip;
    crouch = false;
    if (emote) stopEmote();
    grounded = false;
    velY = 0;
    facing = Math.atan2(probe.dirX, probe.dirZ);
    const carrySpeed = Math.max(4.6, Math.hypot(vel.x, vel.y));
    const isDropOff = Number.isFinite(probe.landY) && probe.landY < pos.y - 1.8;
    const vaultEndY = isDropOff ? Math.max(pos.y + 0.12, probe.topY - 0.15) : probe.landY;
    const apexY = Math.max(probe.topY + 0.12, pos.y + 0.52);
    footFallPeakY = Math.max(footFallPeakY, pos.y, apexY);
    parkour = {
      state: 'vault',
      t: 0,
      dur: isDropOff ? 0.34 : 0.36,
      side: parkourSideFlip,
      startX: pos.x,
      startY: pos.y,
      startZ: pos.z,
      endX: probe.landX,
      endY: vaultEndY,
      endZ: probe.landZ,
      apexY,
      dropOff: isDropOff,
      dirX: probe.dirX,
      dirZ: probe.dirZ,
      carrySpeed,
    };
    getSound()?.playJump?.();
  }

  function startHang(probe) {
    crouch = false;
    if (emote) stopEmote();
    grounded = false;
    velY = 0;
    vel.set(0, 0);
    facing = Math.atan2(probe.dirX, probe.dirZ);
    pos.x = probe.hitX - probe.dirX * 0.34;
    pos.z = probe.hitZ - probe.dirZ * 0.34;
    pos.y = probe.topY - 1.52;
    parkour = {
      state: 'hang',
      t: 0,
      dur: 99,
      side: 1,
      probe,
      dirX: probe.dirX,
      dirZ: probe.dirZ,
      wantMantle: Boolean(keys.has('KeyW') || keys.has('ArrowUp')),
    };
    getSound()?.playLand?.(3.2, curSurface);
  }

  function startMantle(hangState) {
    const p = hangState.probe;
    crouch = false;
    grounded = false;
    velY = 0;
    vel.set(0, 0);
    facing = Math.atan2(p.dirX, p.dirZ);
    parkour = {
      state: 'mantle',
      t: 0,
      dur: 0.44,
      side: 1,
      startX: pos.x,
      startY: pos.y,
      startZ: pos.z,
      topY: p.topY + 0.08,
      endX: p.landX,
      endY: p.landY,
      endZ: p.landZ,
      dirX: p.dirX,
      dirZ: p.dirZ,
    };
    getSound()?.playJump?.();
  }

  function startSlide(dirX, dirZ, initSpeed, opts = null) {
    const len = Math.hypot(dirX, dirZ);
    const ux = len > 1e-4 ? dirX / len : Math.sin(facing);
    const uz = len > 1e-4 ? dirZ / len : Math.cos(facing);
    const belly = Boolean(opts && opts.belly);
    const dur = opts && Number.isFinite(opts.dur) ? opts.dur : 0.56;
    const minSpeed = belly ? 4.2 : 7.6;
    crouch = false;
    diveLandingGrace = 0;
    if (emote) stopEmote();
    grounded = true;
    velY = 0;
    facing = Math.atan2(ux, uz);
    parkour = {
      state: 'slide',
      t: 0,
      dur,
      side: 1,
      dirX: ux,
      dirZ: uz,
      speed: Math.max(initSpeed, minSpeed),
      belly,
    };
    getSound()?.playFootstep?.(curSurface, true);
  }

  function startAirDive() {
    let ux = 0;
    let uz = 0;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = -fz;
    const rz = fx;
    if (keys.has('KeyW') || keys.has('ArrowUp')) {
      ux += fx;
      uz += fz;
    }
    if (keys.has('KeyS') || keys.has('ArrowDown')) {
      ux -= fx;
      uz -= fz;
    }
    if (keys.has('KeyD') || keys.has('ArrowRight')) {
      ux += rx;
      uz += rz;
    }
    if (keys.has('KeyA') || keys.has('ArrowLeft')) {
      ux -= rx;
      uz -= rz;
    }
    if (touchMove.active) {
      ux += fx * touchMove.y + rx * touchMove.x;
      uz += fz * touchMove.y + rz * touchMove.x;
    }
    const il = Math.hypot(ux, uz);
    if (il > 1e-4) {
      ux /= il;
      uz /= il;
    } else {
      const hs = Math.hypot(vel.x, vel.y);
      if (hs > 0.6) {
        ux = vel.x / hs;
        uz = vel.y / hs;
      } else {
        ux = Math.sin(facing);
        uz = Math.cos(facing);
      }
    }
    airDiveUsed = true;
    crouch = false;
    coyoteTimer = 0;
    diveLandingGrace = 0;
    diveDirX = ux;
    diveDirZ = uz;
    if (emote) stopEmote();
    grounded = false;
    const effDiveBurst = coursePhysics?.airDiveBurst ?? AIR_DIVE_BURST;
    const effDiveCap = coursePhysics?.airDiveSpeedCap ?? AIR_DIVE_SPEED_CAP;
    const effDiveMinVy = coursePhysics?.airDiveMinVy ?? AIR_DIVE_MIN_VY;
    vel.x += ux * effDiveBurst;
    vel.y += uz * effDiveBurst;
    const spd = Math.hypot(vel.x, vel.y);
    if (spd > effDiveCap) {
      const sc = effDiveCap / spd;
      vel.x *= sc;
      vel.y *= sc;
    }
    velY = Math.max(velY, effDiveMinVy);
    facing = Math.atan2(ux, uz);
    parkour = {
      state: 'dive',
      t: 0,
      dur: AIR_DIVE_DUR,
      side: 1,
      dirX: ux,
      dirZ: uz,
    };
    const snd = getSound();
    if (typeof snd?.playAirDiveWhoosh === 'function') {
      snd.playAirDiveWhoosh();
    } else {
      snd?.playJump?.();
    }
  }

  function performGroundJump() {
    const baseJumpV = coursePhysics?.jumpV ?? JUMP_V;
    const boostVy =
      activePlatformSurf &&
      activePlatformSurf.bounceMode === 'jumpBoost' &&
      Number(activePlatformSurf.bounceVy) > 0
        ? Math.max(baseJumpV, Number(activePlatformSurf.bounceVy))
        : baseJumpV;
    if (Math.abs(platformVelX) > 1e-4 || Math.abs(platformVelZ) > 1e-4) {
      vel.x += platformVelX * PLATFORM_LAUNCH_INHERIT;
      vel.y += platformVelZ * PLATFORM_LAUNCH_INHERIT;
    }
    velY = boostVy;
    grounded = false;
    coyoteTimer = 0;
    jumpBufferTimer = 0;
    jumpQueued = false;
    diveLandingGrace = 0;
    getSound()?.playJump?.();
  }

  function startRoll(dirX, dirZ, initSpeed) {
    const len = Math.hypot(dirX, dirZ);
    const ux = len > 1e-4 ? dirX / len : Math.sin(facing);
    const uz = len > 1e-4 ? dirZ / len : Math.cos(facing);
    crouch = false;
    if (emote) stopEmote();
    grounded = true;
    velY = 0;
    facing = Math.atan2(ux, uz);
    parkour = {
      state: 'roll',
      t: 0,
      dur: 0.46,
      side: 1,
      dirX: ux,
      dirZ: uz,
      speed: Math.max(initSpeed, 5.4),
    };
    getSound()?.playLand?.(5.0, curSurface);
  }

  function startWallKick(nx, nz) {
    const len = Math.hypot(nx, nz) || 1;
    const kx = nx / len;
    const kz = nz / len;
    wallKickUsed = true;
    crouch = false;
    if (emote) stopEmote();
    grounded = false;
    velY = 6.6;
    vel.set(kx * 5.2, kz * 5.2);
    facing = Math.atan2(kx, kz);
    parkour = {
      state: 'wallkick',
      t: 0,
      dur: 0.28,
      side: 1,
      dirX: kx,
      dirZ: kz,
    };
    getSound()?.playJump?.();
  }

  function applyDynamicPlatformSupport(dt, bodyH) {
    if (!collision || typeof collision.sampleWalkableY !== 'function') return;
    const surf = collision.sampleWalkableY(pos.x, pos.z, pos.y + 0.25, { stepUp: 0.45 });
    if (!surf || surf.inWaterBlocked || surf.isWaterVoid) {
      if (grounded) {
        activePlatformSurf = null;
        platformVelX = 0;
        platformVelZ = 0;
      }
      return;
    }
    const onSurf = grounded && Math.abs(surf.y - pos.y) <= 0.65;
    if (onSurf) {
      activePlatformSurf = surf;
    }
    const cx = Number(surf.carryX) || 0;
    const cz = Number(surf.carryZ) || 0;
    const angVel = Number(surf.angularVel) || 0;
    const pivX = Number(surf.pivotX) || 0;
    const pivZ = Number(surf.pivotZ) || 0;

    if (onSurf) {
      let tanVx = 0;
      let tanVz = 0;
      let targetX = pos.x + cx * dt;
      let targetZ = pos.z + cz * dt;

      if (Math.abs(angVel) > 1e-4) {
        const dx = pos.x - pivX;
        const dz = pos.z - pivZ;
        const dTheta = angVel * dt;
        const cosT = Math.cos(dTheta);
        const sinT = Math.sin(dTheta);
        const rotX = pivX + dx * cosT - dz * sinT;
        const rotZ = pivZ + dx * sinT + dz * cosT;
        targetX = rotX + cx * dt;
        targetZ = rotZ + cz * dt;
        tanVx = -angVel * dz;
        tanVz = angVel * dx;
      }

      platformVelX = cx + tanVx;
      platformVelZ = cz + tanVz;

      if (Math.abs(targetX - pos.x) > 1e-5 || Math.abs(targetZ - pos.z) > 1e-5) {
        const cr = move(pos.x, pos.y, pos.z, targetX, targetZ, RADIUS, STEP_UP, {
          bodyH,
          guard: false,
        });
        pos.x = cr.x;
        pos.z = cr.z;
        if (Number.isFinite(cr.y) && Math.abs(cr.y - pos.y) <= STEP_UP) pos.y = cr.y;
      }
    } else if (grounded) {
      platformVelX = 0;
      platformVelZ = 0;
    }

    const bounceVy = Number(surf.bounceVy) || 0;
    const bounceMode = typeof surf.bounceMode === 'string' ? surf.bounceMode : bounceVy > 0 ? 'auto' : null;
    const pushX = Number(surf.pushX) || 0;
    const pushZ = Number(surf.pushZ) || 0;
    let launchedByAutoBounce = false;
    if (onSurf && bounceVy > 0 && bounceMode === 'auto') {
      launchedByAutoBounce = true;
      parkour = null;
      diveLandingGrace = 0;
      if (Math.abs(platformVelX) > 1e-4 || Math.abs(platformVelZ) > 1e-4) {
        vel.x += platformVelX * PLATFORM_LAUNCH_INHERIT;
        vel.y += platformVelZ * PLATFORM_LAUNCH_INHERIT;
      }
      // 自动弹射垫（五菱涡轮坡/超级弹簧）的水平推进作为单次起跳冲量施加，60Hz/120Hz 严格 1:1 等价
      if (Math.abs(pushX) > 1e-4 || Math.abs(pushZ) > 1e-4) {
        vel.x += pushX;
        vel.y += pushZ;
      }
      velY = bounceVy;
      grounded = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
      jumpQueued = false;
      getSound()?.playJump?.();
    } else if (onSurf && (Math.abs(pushX) > 1e-4 || Math.abs(pushZ) > 1e-4)) {
      // 持续推力地表仅在双脚踩实（onSurf）时按 dt 积分，杜绝滞空叠加与帧率倍率漂移
      if (parkour && parkour.state !== 'wallkick') parkour = null;
      vel.x += pushX * dt;
      vel.y += pushZ * dt;
    }
    void launchedByAutoBounce;
  }

  // ---------- 输入 ----------
  const onKeyDown = (e) => {
    if (!enabled) return;
    if (e.target && (/input|textarea|select/i.test(e.target.tagName) || e.target.isContentEditable)) return;
    if (cameraOverride) return;
    if (photo) {
      if (e.code === 'Escape' || e.code === 'KeyP') setPhoto(false);
      else if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        capturePhoto();
      }
      return;
    }
    if (isControlLocked()) return;
    if (e.code === 'AltLeft' || e.code === 'AltRight') {
      if (e.ctrlKey || e.metaKey || e.shiftKey || hasVisibleBlockingDialog()) return;
      const lockedToCanvas = document.pointerLockElement === canvas;
      const canvasFocused =
        lockedToCanvas ||
        !document.activeElement ||
        document.activeElement === canvas ||
        document.activeElement === document.body;
      if (canvasFocused) e.preventDefault();
      if (!e.repeat && lockedToCanvas) {
        try {
          if (typeof document.exitPointerLock === 'function') document.exitPointerLock();
        } catch {
          /* ignore */
        }
        emit('cursorUnlockByKey');
      }
      return;
    }
    physicalKeys.add(e.code);
    keys.add(e.code);
    if (externalRide && typeof externalRide.onKeyDown === 'function' && externalRide.onKeyDown(e)) {
      return;
    }
    if (crashLaunch || pickupBike) {
      if (e.code === 'KeyR' && !e.repeat) unstuck();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (mode === 'foot' && !e.repeat) {
        if (emote) stopEmote();
        jumpQueued = true;
        jumpBufferTimer = coursePhysics?.jumpBufferTime ?? JUMP_BUFFER_TIME;
      }
    } else if (e.code === 'KeyC' && !e.repeat && mode === 'foot' && !swimming) {
      if (parkour?.state === 'hang') {
        parkour = null;
        velY = -0.5;
        grounded = false;
      } else if (
        !indoorLocked &&
        grounded &&
        !parkour &&
        stumbleTimer <= 0 &&
        !waterSplashActive &&
        Math.hypot(vel.x, vel.y) > 3.5
      ) {
        const hs = Math.hypot(vel.x, vel.y);
        startSlide(vel.x / hs, vel.y / hs, hs);
      } else if (
        !indoorLocked &&
        !grounded &&
        !parkour &&
        !airDiveUsed &&
        stumbleTimer <= 0 &&
        !waterSplashActive
      ) {
        startAirDive();
      } else {
        crouch = !crouch;
        if (crouch) stopEmote();
      }
    } else if (e.code === 'KeyV' && !e.repeat) {
      setView(view === 'first' ? 'third' : 'first');
    } else if (e.code === 'KeyR' && !e.repeat) {
      unstuck();
    } else if (e.code === 'KeyQ' && !e.repeat && (mode === 'ride' || mode === 'drive')) {
      horn();
    } else if (e.code === 'KeyL' && !e.repeat) {
      toggleHeadlights();
    } else if (e.code === 'KeyX' && !e.repeat) {
      toggleHazards();
    } else if (e.code === 'KeyU' && !e.repeat && mode === 'foot' && !indoorLocked) {
      toggleUmbrella();
    } else if (e.code === 'KeyG' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (
        mode === 'ride' &&
        isMotocompoActive() &&
        C.deployed &&
        activeCarId === 'citymoto' &&
        Math.hypot(B.x - C.x, B.z - C.z) < 4.8
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stowMotocompo();
        emit('toast', 'Motocompo 已折好放回尾厢');
      } else if (mode === 'ride' || mode === 'drive') {
        e.preventDefault();
        e.stopImmediatePropagation();
        switchSeat();
      } else if (mode === 'foot') {
        if (getParkedAccessoryInfo()?.nearCar) {
          e.preventDefault();
          e.stopImmediatePropagation();
          triggerParkedAccessory();
        }
      }
    } else if (!e.repeat && (mode === 'ride' || mode === 'drive') && /^Digit[1-4]$/.test(e.code)) {
      const idx = Number(e.code.charAt(5)) - 1;
      const veh = getActiveVehicleObj();
      if (veh && idx < veh.seats.length) switchSeat(idx);
    } else if (e.code === 'KeyE' && !e.repeat) {
      if (mode === 'drive') {
        if (Math.abs(C.speed) < 3.5) dismount();
      } else if (mode === 'ride') {
        if (Math.abs(B.speed) < 3) dismount();
      } else if (getParkedAccessoryInfo()?.atZone) {
        triggerParkedAccessory();
      } else {
        const nearest = findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR);
        if (nearest && B.deployed && B.tippedOver && (nearest === 'motocompo' || isTwoWheeler(nearest))) {
          startBikePickup();
        } else if (nearest) {
          mountVehicle(nearest, 0);
        }
      }
    }
  };
  const onKeyUp = (e) => {
    physicalKeys.delete(e.code);
    if (!touchKeys.has(e.code)) keys.delete(e.code);
  };
  const onBlur = () => {
    clearAllKeys();
    B.steerHold = 0;
    C.steerHold = 0;
  };

  input = bindPlayerInput({
    canvas, onKeyDown, onKeyUp, onBlur,
    isEnabled: () => enabled,
    isPhotoMode: () => photo,
    isControlLocked, photoCam, adjustPhotoZoom,
    turnCamera(dx, dy) {
      camYaw -= dx * 0.0026;
      const minPitch = externalRide ? (view === 'first' ? -0.72 : -0.78) : view === 'first' ? -0.85 : -0.82;
      const maxPitch = externalRide ? (view === 'first' ? 0.88 : 1.05) : 1.25;
      camPitch = THREE.MathUtils.clamp(camPitch + dy * 0.0022, minPitch, maxPitch);
      if (Math.abs(dx) + Math.abs(dy) > 1) lastMouseT = performance.now();
    },
    zoomCamera(factor) {
      camDist = THREE.MathUtils.clamp(camDist * factor, 2.0, 10);
    },
  });

  const _camWalkOpts = Object.freeze({ stepUp: 1.5 });
  const _overheadState = {
    inTunnel: false,
    isCoveredTunnel: false,
    ceilingY: null,
    clearance: null,
    rayCeilingY: null,
    lastRayX: Infinity,
    lastRayY: Infinity,
    lastRayZ: Infinity,
    rayTimer: 0,
    lastFrameSeq: -1,
    lastQueryX: Infinity,
    lastQueryY: Infinity,
    lastQueryZ: Infinity,
  };
  let tunnelAutoHeadlights = false;
  let tunnelAutoHeadlightsVehicle = null;
  let tunnelAutoHeadlightsSavedManual = false;
  let tunnelAutoManualOverridden = false;
  let tunnelAutoExitGrace = 0;
  let tunnelCamPitchBlend = 0;

  function clearTunnelAutoHeadlights({ restore = true } = {}) {
    if (!tunnelAutoHeadlights) {
      tunnelAutoHeadlightsVehicle = null;
      return;
    }
    const vehKind = tunnelAutoHeadlightsVehicle;
    const savedManual = tunnelAutoHeadlightsSavedManual;
    tunnelAutoHeadlights = false;
    tunnelAutoHeadlightsVehicle = null;
    tunnelAutoExitGrace = 0;
    if (!restore || tunnelAutoManualOverridden) return;
    if (vehKind === 'car' && C.deployed) {
      if (C.headlightsOn !== savedManual) {
        C.headlightsOn = savedManual;
        getActiveCar()?.setHeadlights?.(C.headlightsOn);
        syncSharedHeadSpot();
        emit('vehicle', { headlights: C.headlightsOn, tunnelAutoHeadlights: false });
      }
    } else if (vehKind === 'bike' && B.deployed && bike) {
      if (B.headlightsOn !== savedManual) {
        B.headlightsOn = savedManual;
        bike.setHeadlights?.(B.headlightsOn);
        syncSharedHeadSpot();
        emit('vehicle', { headlights: B.headlightsOn, tunnelAutoHeadlights: false });
      }
    }
  }

  function probeCameraOverheadCeiling(px, py, pz, dt = 0.016) {
    if (indoorLocked || !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      _overheadState.inTunnel = false;
      _overheadState.isCoveredTunnel = false;
      _overheadState.ceilingY = null;
      _overheadState.clearance = null;
      _overheadState.lastFrameSeq = -1;
      return _overheadState;
    }
    // 同帧同坐标直接复用（消除 updateTunnelAutoHeadlights 与 updateCamera 的双倍重复探测）
    if (
      _overheadState.lastFrameSeq === _updateFrameSeq &&
      Math.abs(px - _overheadState.lastQueryX) < 0.05 &&
      Math.abs(py - _overheadState.lastQueryY) < 0.05 &&
      Math.abs(pz - _overheadState.lastQueryZ) < 0.05
    ) {
      return _overheadState;
    }
    _overheadState.lastFrameSeq = _updateFrameSeq;
    _overheadState.lastQueryX = px;
    _overheadState.lastQueryY = py;
    _overheadState.lastQueryZ = pz;

    const surf =
      collision && typeof collision.sampleWalkableY === 'function'
        ? collision.sampleWalkableY(px, pz, py, _camWalkOpts)
        : null;
    const baseGround = groundAt(px, pz);
    const isTunnelSurf = Boolean(surf && surf.isTunnel);
    const isOpenRamp = Boolean(isTunnelSurf && surf.isCoveredTunnel === false);
    const isCoveredTunnel = Boolean(
      surf && (surf.isCoveredTunnel === true || (surf.isTunnel && Number.isFinite(surf.ceilingY)))
    );
    let ceilingY = null;
    if (surf && Number.isFinite(surf.ceilingY)) {
      ceilingY = surf.ceilingY;
    } else if (isCoveredTunnel && Number.isFinite(surf.terrainY)) {
      ceilingY = surf.terrainY - 0.55;
    }

    // 复用 2D 空间索引向上射线（晴/雨及步行/骑行/驾车全模式通用），探测 [py+1.65 .. py+7.5] 顶棚/连廊/高架/隧道顶盖
    _overheadState.rayTimer = Math.max(0, _overheadState.rayTimer - dt);
    const dxRay = px - _overheadState.lastRayX;
    const dzRay = pz - _overheadState.lastRayZ;
    const movedSq = dxRay * dxRay + dzRay * dzRay;
    const movedY = Math.abs(py - _overheadState.lastRayY);
    if (_overheadState.rayTimer <= 0 || movedSq > 1.0 || movedY > 0.35) {
      _overheadState.lastRayX = px;
      _overheadState.lastRayY = py;
      _overheadState.lastRayZ = pz;
      const originY = py + 1.65;
      const maxCeilY = py + 7.5;
      const q = overheadIndex.query(px, originY, maxCeilY + 0.1, pz);
      if (Number.isFinite(q.hitY) && q.hitY >= originY && q.hitY <= maxCeilY) {
        _overheadState.rayCeilingY = q.hitY;
      } else if (!q.hadPendingBuild) {
        _overheadState.rayCeilingY = null;
      }
      _overheadState.rayTimer = q.hadPendingBuild ? 0.016 : 0.12;
    }

    if (Number.isFinite(_overheadState.rayCeilingY)) {
      const ry = _overheadState.rayCeilingY;
      if (ry >= py + 1.65 && ry <= py + 7.5) {
        ceilingY = Number.isFinite(ceilingY) ? Math.min(ceilingY, ry) : ry;
      }
    }

    const overWater = Boolean((typeof mapCtx?.isInRiver === 'function' && mapCtx.isInRiver(px, pz)) || surf?.overrideWater);
    if (!overWater && !isOpenRamp && !Number.isFinite(ceilingY) && Number.isFinite(baseGround) && py < baseGround - 0.8) {
      const terrainCap = baseGround - 0.45;
      if (terrainCap >= py + 1.65 && terrainCap <= py + 7.5) {
        ceilingY = terrainCap;
      }
    }

    _overheadState.inTunnel = isTunnelSurf || isCoveredTunnel;
    _overheadState.isCoveredTunnel = isCoveredTunnel;
    _overheadState.ceilingY = ceilingY;
    _overheadState.clearance = Number.isFinite(ceilingY) ? ceilingY - py : null;
    return _overheadState;
  }

  function updateTunnelAutoHeadlights(dt) {
    const inCar = mode === 'drive' && C.deployed;
    const inBike = mode === 'ride' && B.deployed && bike && !isMotocompoActive();
    if (!inCar && !inBike) {
      if (tunnelAutoHeadlights) clearTunnelAutoHeadlights({ restore: true });
      tunnelAutoManualOverridden = false;
      return;
    }
    const px = inCar ? C.x : B.x;
    const py = inCar ? C.y : B.y;
    const pz = inCar ? C.z : B.z;
    const vehSpeed = inCar ? Math.abs(C.speed) : Math.abs(B.speed);
    const overhead = probeCameraOverheadCeiling(px, py, pz, dt);
    const wantTunnelLights = Boolean(
      overhead.isCoveredTunnel ||
      (overhead.inTunnel && Number.isFinite(overhead.ceilingY)) ||
      (Number.isFinite(overhead.clearance) && overhead.clearance < 5.8 && vehSpeed > 0.6)
    );
    if (wantTunnelLights) {
      tunnelAutoExitGrace = 0.65;
      if (!tunnelAutoHeadlights && !tunnelAutoManualOverridden) {
        const kind = inCar ? 'car' : 'bike';
        const curOn = inCar ? C.headlightsOn : B.headlightsOn;
        if (!curOn) {
          tunnelAutoHeadlightsSavedManual = false;
          tunnelAutoHeadlights = true;
          tunnelAutoHeadlightsVehicle = kind;
          if (inCar) {
            C.headlightsOn = true;
            getActiveCar()?.setHeadlights?.(true);
          } else {
            B.headlightsOn = true;
            bike.setHeadlights?.(true);
          }
          syncSharedHeadSpot();
          emit('vehicle', { headlights: true, tunnelAutoHeadlights: true });
        }
      }
    } else {
      if (tunnelAutoExitGrace > 0) {
        tunnelAutoExitGrace = Math.max(0, tunnelAutoExitGrace - dt);
      }
      if (tunnelAutoExitGrace <= 0) {
        if (tunnelAutoHeadlights) {
          const { isNight } = getNightState();
          clearTunnelAutoHeadlights({ restore: !isNight });
        }
        tunnelAutoManualOverridden = false;
      }
    }
  }

  const surfaceHeightForCamera = (x, z, refY, options = _camWalkOpts) => {
    const baseH = groundAt(x, z);
    const waterFloor = Number.isFinite(mapCtx?.waterY) ? mapCtx.waterY : -5.0;
    const surf =
      collision && typeof collision.sampleWalkableY === 'function'
        ? collision.sampleWalkableY(x, z, refY, options)
        : null;
    if (surf && !surf.inWaterBlocked && Number.isFinite(surf.y)) {
      const hasRef = Number.isFinite(refY);
      if (
        surf.forceOverride ||
        surf.isTunnel ||
        (hasRef && (Math.abs(surf.y - refY) <= 2.6 || refY < baseH - 0.65))
      ) {
        return surf.y;
      }
    }
    let h = baseH;
    if ((surf && (surf.inWaterBlocked || surf.overrideWater)) || (Number.isFinite(refY) && refY < -2.0)) {
      h = Math.min(h, waterFloor);
    }
    if (surf && !surf.inWaterBlocked && Number.isFinite(surf.y)) {
      h = Math.max(h, surf.y);
    }
    return h;
  };

  const cameraClearance = (x, y, z, refY, options) => {
    const baseGround = groundAt(x, z);
    if (collision && typeof collision.isPointInsideAnyBuilding === 'function' && collision.isPointInsideAnyBuilding(x, z, 0.25)) {
      if (!(Number.isFinite(refY) && refY > baseGround + 2.6)) return -Infinity;
    }
    return y - surfaceHeightForCamera(x, z, refY, options);
  };
  const cameraSweep = createCameraGroundSweep(cameraClearance, _camWalkOpts);

  // ---------- 游戏摊位净空保护与本地载具视线防遮挡 ----------
  let venueProtectionRegistry = null;
  let lastKeepClearToastT = 0;
  let sightlineClearZone = null;
  let sightlineTargetOverride = null;
  const sightlineHiddenObjs = new Map();

  function setVenueProtectionRegistry(registry) {
    venueProtectionRegistry = registry || null;
  }

  function maybeEmitKeepClearToast(zone) {
    const now = performance.now();
    if (now - lastKeepClearToastT < 2600) return;
    lastKeepClearToastT = now;
    const label = zone?.label || '游戏摊位';
    emit('toast', `${label}前禁止车辆驶入，请停在外侧广场步行游玩`);
  }

  function evictLocalVehiclesFromKeepClearZones({ silent = false, recallOnFail = true } = {}) {
    if (!venueProtectionRegistry) return false;
    let movedAny = false;

    // 1) 检查已停放的四轮车是否侵入任意保护区
    if (C.deployed && mode !== 'drive') {
      const dims = getActiveCarDims();
      const halfW = (Number(dims.width) || 1.72) * 0.5;
      const halfL = (Number(dims.length) || 4.15) * 0.5;
      const bodyH = getCarBodyHeight(dims);
      const zone = venueProtectionRegistry.findBlockingZoneForOBB(
        C.x,
        C.z,
        halfW + 0.08,
        halfL + 0.08,
        C.heading + C.driftSlip,
        C.y
      );
      if (zone) {
        const exitPt = computeExitSpotOutsideZone(C.x, C.z, Math.max(halfW, halfL) + 1.6, zone);
        let relocated = false;
        if (exitPt) {
          const candList = [
            [exitPt.x, exitPt.z],
            [exitPt.x + 2.4, exitPt.z],
            [exitPt.x - 2.4, exitPt.z],
            [exitPt.x, exitPt.z + 2.4],
            [exitPt.x, exitPt.z - 2.4],
          ];
          const spot = findSafeVehicleSpot(
            exitPt.x,
            C.y,
            exitPt.z,
            candList,
            dims.radius || Math.max(halfW, halfL),
            B.deployed ? B.x : NaN,
            B.deployed ? B.z : NaN,
            2.4,
            {
              halfW,
              halfL,
              heading: C.heading,
              bodyH,
              ignoreDynamicIds: CAR_DYN_IGNORE,
            }
          );
          if (spot) {
            C.x = spot.x;
            C.y = spot.y;
            C.z = spot.z;
            C.speed = 0;
            C.driftSlip = 0;
            syncCar(0);
            syncVehicleColliders();
            relocated = true;
            movedAny = true;
            if (!silent) emit('toast', `为避免遮挡${zone.label}，你的车辆已自动移至净空区外`);
          }
        }
        if (!relocated && recallOnFail) {
          recallVehicle(activeCarId, { silent: true, reason: 'venue_keep_clear' });
          movedAny = true;
          if (!silent) emit('toast', `为避免遮挡${zone.label}，你的车辆已自动收回入库`);
        }
      }
    }

    // 2) 检查已停放的两轮车 / Motocompo 是否侵入任意保护区
    if (B.deployed && mode !== 'ride') {
      const bd = getActiveBikeDims();
      const halfW = bd.halfW || 0.45;
      const halfL = bd.halfL || 1.08;
      const zone = venueProtectionRegistry.findBlockingZoneForOBB(
        B.x,
        B.z,
        halfW + 0.08,
        halfL + 0.08,
        B.heading,
        B.y
      );
      if (zone) {
        const exitPt = computeExitSpotOutsideZone(B.x, B.z, Math.max(halfW, halfL) + 1.4, zone);
        let relocated = false;
        if (exitPt) {
          const candList = [
            [exitPt.x, exitPt.z],
            [exitPt.x + 1.8, exitPt.z],
            [exitPt.x - 1.8, exitPt.z],
            [exitPt.x, exitPt.z + 1.8],
            [exitPt.x, exitPt.z - 1.8],
          ];
          const spot = findSafeVehicleSpot(
            exitPt.x,
            B.y,
            exitPt.z,
            candList,
            bd.radius || 0.65,
            C.deployed ? C.x : NaN,
            C.deployed ? C.z : NaN,
            2.0,
            {
              halfW,
              halfL,
              heading: B.heading,
              bodyH: bd.height || 1.35,
              ignoreDynamicIds: ['player-bike'],
            }
          );
          if (spot) {
            B.x = spot.x;
            B.y = spot.y;
            B.z = spot.z;
            B.speed = 0;
            syncBike(0);
            syncVehicleColliders();
            relocated = true;
            movedAny = true;
            if (!silent) emit('toast', `为避免遮挡${zone.label}，你的两轮车已自动移至净空区外`);
          }
        }
        if (!relocated && recallOnFail) {
          if (isMotocompoActive()) {
            stowMotocompo();
          } else {
            recallVehicle(activeBikeId, { silent: true, reason: 'venue_keep_clear' });
          }
          movedAny = true;
          if (!silent) emit('toast', `为避免遮挡${zone.label}，你的两轮车已自动收回入库`);
        }
      }
    }

    return movedAny;
  }

  function restoreSightlineHiddenVehicles() {
    if (sightlineHiddenObjs.size === 0) return;
    const activeCarGroup = C.deployed ? getActiveCar()?.group || null : null;
    const activeBikeGroup = B.deployed ? (isMotocompoActive() ? motocompo?.group : bike?.group) || null : null;
    for (const [obj, kind] of sightlineHiddenObjs) {
      if (!obj) continue;
      if (kind === 'car') {
        if (C.deployed && obj === activeCarGroup) obj.visible = true;
      } else if (kind === 'bike') {
        if (B.deployed && obj === activeBikeGroup) obj.visible = true;
      } else if (obj.parent) {
        obj.visible = true;
      }
    }
    sightlineHiddenObjs.clear();
  }

  function syncSightlineVehicleVisibility() {
    restoreSightlineHiddenVehicles();
    const cz = sightlineClearZone;
    const cam = engine.camera?.position;
    const checkRay = Boolean(
      cam &&
      mode === 'foot' &&
      (view !== 'first' || cameraOverride || cz) &&
      Number.isFinite(cam.x) &&
      Number.isFinite(cam.y) &&
      Number.isFinite(cam.z)
    );
    const hasStaticZones = Boolean(venueProtectionRegistry && venueProtectionRegistry.getZones().length > 0);
    if (!cz && !checkRay && !hasStaticZones) return;

    const tgtX = sightlineTargetOverride && Number.isFinite(sightlineTargetOverride.x) ? sightlineTargetOverride.x : pos.x;
    const tgtY = sightlineTargetOverride && Number.isFinite(sightlineTargetOverride.y) ? sightlineTargetOverride.y : pos.y + 1.35;
    const tgtZ = sightlineTargetOverride && Number.isFinite(sightlineTargetOverride.z) ? sightlineTargetOverride.z : pos.z;

    // 摊位特写保留原有的宽保护区。普通跟拍只给车身留 10 cm 镜头余量。
    // 否则刚下车时角色本身就在膨胀后的包围盒内，面前的车会消失却仍然挡路。
    const followPlayer = !cz && !sightlineTargetOverride && !cameraOverride;

    // 1) 玩家自身已停放的四轮车（仅隐藏视觉，保持 Dynamic OBB 物理碰撞 100% 完整）
    if (C.deployed && mode !== 'drive') {
      const curCar = getActiveCar();
      const g = curCar?.group;
      if (g && g.visible) {
        const dims = getActiveCarDims();
        const halfW = (Number(dims.width) || 1.72) * 0.5;
        const halfL = (Number(dims.length) || 4.15) * 0.5;
        const halfH = getCarBodyHeight(dims) * 0.5;
        const yaw = C.heading + C.driftSlip;
        const inZone = Boolean(
          (cz && Math.hypot(C.x - cz.x, C.z - cz.z) <= cz.radius + Math.hypot(halfW, halfL)) ||
          (hasStaticZones && venueProtectionRegistry.findBlockingZoneForOBB(C.x, C.z, halfW, halfL, yaw, C.y))
        );
        const blocksRay =
          !inZone &&
          checkRay &&
          isSegmentIntersectingOBB3D(
            cam.x,
            cam.y,
            cam.z,
            tgtX,
            tgtY,
            tgtZ,
            C.x,
            C.y + halfH,
            C.z,
            yaw,
            halfW,
            halfL,
            halfH,
            followPlayer ? .10 : .95,
            followPlayer ? .10 : .75
          );
        if (inZone || blocksRay) {
          g.visible = false;
          sightlineHiddenObjs.set(g, 'car');
        }
      }
    }

    // 2) 玩家自身已停放的两轮车 / Motocompo（联机车辆与人物已收口进 RemotePlayerManager 内部，不再跨 tick 冲突）
    if (B.deployed && mode !== 'ride') {
      const g = isMotocompoActive() ? motocompo?.group : bike?.group;
      if (g && g.visible) {
        const bd = getActiveBikeDims();
        const halfW = bd.halfW || 0.42;
        const halfL = bd.halfL || 1.08;
        const halfH = (bd.height || 1.15) * 0.5;
        const inZone = Boolean(
          (cz && Math.hypot(B.x - cz.x, B.z - cz.z) <= cz.radius + Math.hypot(halfW, halfL)) ||
          (hasStaticZones && venueProtectionRegistry.findBlockingZoneForOBB(B.x, B.z, halfW, halfL, B.heading, B.y))
        );
        const blocksRay =
          !inZone &&
          checkRay &&
          isSegmentIntersectingOBB3D(
            cam.x,
            cam.y,
            cam.z,
            tgtX,
            tgtY,
            tgtZ,
            B.x,
            B.y + halfH,
            B.z,
            B.heading,
            halfW,
            halfL,
            halfH,
            followPlayer ? .10 : .85,
            followPlayer ? .10 : .65
          );
        if (inZone || blocksRay) {
          g.visible = false;
          sightlineHiddenObjs.set(g, 'bike');
        }
      }
    }
  }

  function setSightlineClearZone(clearZone = null, targetOverride = null) {
    if (
      clearZone &&
      typeof clearZone === 'object' &&
      Number.isFinite(clearZone.x) &&
      Number.isFinite(clearZone.z) &&
      Number.isFinite(clearZone.radius) &&
      clearZone.radius > 0
    ) {
      sightlineClearZone = {
        x: clearZone.x,
        z: clearZone.z,
        radius: clearZone.radius,
      };
    } else {
      sightlineClearZone = null;
    }
    if (
      targetOverride &&
      typeof targetOverride === 'object' &&
      Number.isFinite(targetOverride.x) &&
      Number.isFinite(targetOverride.y) &&
      Number.isFinite(targetOverride.z)
    ) {
      sightlineTargetOverride = targetOverride;
    } else {
      sightlineTargetOverride = null;
    }
    syncSightlineVehicleVisibility();
  }

  // ---------- 镜头 ----------
  let focusProp = null;
  let overShoulder = 0;
  function propFraming(dt, enabled) {
    if (!enabled) return (overShoulder=0);
    let weight=0;
    if (focusProp) {
      const dx=focusProp.x-pos.x, dz=focusProp.z-pos.z;
      const front=Math.sin(camYaw)*dx + Math.cos(camYaw)*dz;
      const across=Math.abs(Math.cos(camYaw)*dx - Math.sin(camYaw)*dz);
      const unit=v=>Math.max(0,Math.min(1,v));
      // 距离和视线的软边让路过时不抢镜。玩家原本的朝向、相机俯仰、缩放设置不变。
      weight=unit((front-.28)*1.18)*unit((5.65-front)*.469)*unit((1.56-across)*1.08);
    }
    overShoulder+=(weight-overShoulder)*damp(6.8,dt);
    if (overShoulder<.001) overShoulder=0;
    return overShoulder;
  }

  function updateCamera(dt, px, py, pz, dist, pivotH, shoulderOffset = 0.35, lockHoriz = false, frame = 0) {
    if (cameraOverride) return;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      px = lastSafeFoot.x;
      py = lastSafeFoot.y;
      pz = lastSafeFoot.z;
    }
    if (!Number.isFinite(dist) || dist <= 0.2) dist = 4.5;
    if (!Number.isFinite(pivotH)) pivotH = 1.45;
    if (lockHoriz) {
      // 驾车/骑行水平焦点零滞后锁定车身，彻底消灭帧时波动导致的车-镜前后拉扯抽动
      pivotS.x = px;
      pivotS.z = pz;
      pivotS.y += (py + pivotH - pivotS.y) * damp(16, dt);
    } else {
      const kh = damp(14, dt);
      pivotS.x += (px - pivotS.x) * kh;
      pivotS.z += (pz - pivotS.z) * kh;
      pivotS.y += (py + pivotH - pivotS.y) * damp(10, dt);
    }

    // 隧道 / 下穿立交 / 连廊顶棚防穿顶与视角平顺压低
    const overhead = probeCameraOverheadCeiling(px, py, pz, dt);
    let activeCeilingY = Number.isFinite(overhead.ceilingY) ? overhead.ceilingY : null;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    // 轻微越肩偏移（驾车时居中 0，步行/骑电车偏右 0.35m）
    const sx = pivotS.x - fz * shoulderOffset;
    const sz = pivotS.z + fx * shoulderOffset;
    const totalDist = dist + (lockHoriz ? accelCamPull : 0);

    if (collision && typeof collision.sampleWalkableY === 'function') {
      const probeBackD = Math.min(totalDist, 4.5);
      const backSurf = collision.sampleWalkableY(sx - fx * probeBackD, sz - fz * probeBackD, py, _camWalkOpts);
      if (backSurf && Number.isFinite(backSurf.ceilingY)) {
        activeCeilingY = Number.isFinite(activeCeilingY)
          ? Math.min(activeCeilingY, backSurf.ceilingY)
          : backSurf.ceilingY;
      }
    }

    const hasLowCeiling = Boolean(
      Number.isFinite(activeCeilingY) && activeCeilingY >= py + 1.65 && activeCeilingY <= py + 7.5
    );
    const ceilingCamCap = hasLowCeiling ? Math.max(py + 1.25, activeCeilingY - 0.38) : null;
    const levelTunnelPitch = lockHoriz ? 0.10 : 0.12;
    const userControllingPitch = input.isDragging() || performance.now() - lastMouseT <= 350;

    if (hasLowCeiling) {
      tunnelCamPitchBlend += (1 - tunnelCamPitchBlend) * damp(6.5, dt);
      if (camPitch > 0.14 && !userControllingPitch) {
        camPitch += (levelTunnelPitch - camPitch) * damp(5.2, dt);
      }
    } else {
      tunnelCamPitchBlend += (0 - tunnelCamPitchBlend) * damp(4.5, dt);
    }

    // 第三人称支持自然仰望夜空（camPitch < -0.14 时轨道保持贴地安全高度，镜头视线平滑上扬至 ~58° 看满天烟花与高楼）
    let pitch = Math.max(-0.14, camPitch);
    if (hasLowCeiling) {
      const desiredPitch = userControllingPitch
        ? pitch
        : Math.min(pitch, levelTunnelPitch + (1 - tunnelCamPitchBlend) * Math.max(0, pitch - levelTunnelPitch));
      const availRise = Math.max(0.08, ceilingCamCap - pivotS.y);
      const maxPitchForCap = Math.asin(THREE.MathUtils.clamp(availRise / Math.max(1.2, totalDist), -0.14, 0.92));
      pitch = Math.min(desiredPitch, Math.max(-0.14, maxPitchForCap));
    }

    const cp = Math.cos(pitch);
    const dirX = -fx * cp;
    const dirY = Math.sin(pitch);
    const dirZ = -fz * cp;
    let allowed = totalDist;
    if (hasLowCeiling && dirY > 0.02) {
      const availRise = Math.max(0.12, ceilingCamCap - pivotS.y);
      const maxDistForCeiling = availRise / dirY;
      if (maxDistForCeiling < allowed) {
        allowed = Math.max(Math.min(allowed, 2.2), maxDistForCeiling);
      }
    }
    const followSteps = mode === 'foot' && !lockHoriz && !indoorLocked && !overhead.inTunnel;
    curDist = cameraSweep.distance(sx, pivotS.y, sz, dirX, dirY, dirZ, allowed, py, followSteps, curDist, dt);
    // 出电梯的第一帧就停在井壁前，离开后沿用地面探针的平滑恢复。
    if (mode === 'foot' && !indoorLocked && collision?.limitCameraDistance) {
      curDist = collision.limitCameraDistance(sx, pivotS.y, sz, dirX, dirY, dirZ, curDist);
    }
    const camX = sx + dirX * curDist;
    const camZ = sz + dirZ * curDist;
    const lensY = pivotS.y + dirY * curDist;
    const lensOptions = cameraSweep.optionsAt(py, lensY, followSteps);
    let minCamY = surfaceHeightForCamera(camX, camZ, py, lensOptions) + 0.35;
    if (Number.isFinite(ceilingCamCap)) {
      minCamY = Math.min(minCamY, ceilingCamCap - 0.15);
    }
    let camY = Math.max(lensY, minCamY);
    if (Number.isFinite(ceilingCamCap)) {
      camY = Math.min(camY, ceilingCamCap);
    }
    const cam = engine.camera;
    cam.position.set(camX, camY, camZ);
    const extShake = externalCamFx.shake;
    if (crashShakeT > 0 || extShake > 1e-3) {
      let amp = 0;
      if (crashShakeT > 0) {
        crashShakeT = Math.max(0, crashShakeT - dt);
        amp = Math.max(amp, Math.min(1, crashShakeT / 0.24) * 0.11);
      }
      if (extShake > 1e-3) {
        amp = Math.max(amp, extShake * 0.14);
      }
      const ph = performance.now() * 0.055;
      cam.position.x += Math.sin(ph) * amp;
      cam.position.y += Math.cos(ph * 1.37) * amp * 0.72;
      cam.position.z += Math.sin(ph * 0.83) * amp;
    }
    const lookBaseY = pivotS.y - 0.1;
    if (camPitch < -0.14) {
      const horizD = Math.max(0.5, Math.hypot(sx - camX, sz - camZ));
      const baseElev = Math.atan2(lookBaseY - camY, horizD);
      const skyElev = Math.min(1.04, baseElev + (-0.14 - camPitch));
      const lookDist = Math.max(curDist, 18.0);
      const cSky = Math.cos(skyElev);
      cam.lookAt(
        camX + fx * cSky * lookDist,
        camY + Math.sin(skyElev) * lookDist,
        camZ + fz * cSky * lookDist
      );
    } else {
      const shift=.59*frame;
      cam.lookAt(sx+fz*shift, lookBaseY-.07*frame, sz-fx*shift);
    }
    externalCamFx.curRoll += (externalCamFx.rollRad - externalCamFx.curRoll) * damp(10, dt);
    const totalRoll = externalCamFx.curRoll + drunkRollCur;
    if (Math.abs(totalRoll) > 1e-4) {
      cam.rotateZ(totalRoll);
    }
    cam.updateMatrixWorld();
    engine.controls.target.set(px, py + 1.0, pz);
  }

  function updateFirstPerson(dt, eye, bodyYaw, extraPitch = 0) {
    if (cameraOverride) return;
    if (!eye || !Number.isFinite(eye.x) || !Number.isFinite(eye.y) || !Number.isFinite(eye.z)) return;
    const cam = engine.camera;
    const p = THREE.MathUtils.clamp(camPitch - 0.2 + extraPitch, -1.38, 1.38);
    const cp = Math.cos(p);
    cam.position.copy(eye);
    if (externalCamFx.shake > 1e-3) {
      const amp = externalCamFx.shake * 0.07;
      const ph = performance.now() * 0.055;
      cam.position.x += Math.sin(ph) * amp;
      cam.position.y += Math.cos(ph * 1.37) * amp * 0.72;
      cam.position.z += Math.sin(ph * 0.83) * amp;
    }
    cam.lookAt(eye.x + Math.sin(camYaw) * cp, eye.y - Math.sin(p), eye.z + Math.cos(camYaw) * cp);
    externalCamFx.curRoll += (externalCamFx.rollRad - externalCamFx.curRoll) * damp(10, dt);
    const totalRoll = externalCamFx.curRoll + drunkRollCur;
    if (Math.abs(totalRoll) > 1e-4) {
      cam.rotateZ(totalRoll);
    }
    cam.updateMatrixWorld();
    engine.controls.target.set(eye.x, eye.y - 0.6, eye.z);
    pivotS.set(eye.x, eye.y, eye.z);
  }

  function updatePhotoCamera() {
    if (cameraOverride) return;
    const base = mode === 'drive' ? C : mode === 'ride' ? B : pos;
    const cx = base.x;
    const cy = base.y + photoCam.h;
    const cz = base.z;
    const cp = Math.cos(photoCam.pitch);
    const camX = cx + Math.sin(photoCam.yaw) * cp * photoCam.dist;
    const camZ = cz + Math.cos(photoCam.yaw) * cp * photoCam.dist;
    const overhead = probeCameraOverheadCeiling(cx, base.y, cz, 0.016);
    const ceilingCamCap =
      Number.isFinite(overhead.ceilingY) && overhead.ceilingY >= base.y + 1.65 && overhead.ceilingY <= base.y + 7.5
        ? Math.max(base.y + 1.25, overhead.ceilingY - 0.38)
        : null;
    let minCamY = surfaceHeightForCamera(camX, camZ, base.y) + 0.25;
    if (Number.isFinite(ceilingCamCap)) minCamY = Math.min(minCamY, ceilingCamCap - 0.15);
    let camY = Math.max(cy + Math.sin(photoCam.pitch) * photoCam.dist, minCamY);
    if (Number.isFinite(ceilingCamCap)) camY = Math.min(camY, ceilingCamCap);
    const cam = engine.camera;
    cam.position.set(camX, camY, camZ);
    cam.lookAt(cx, cy, cz);
    cam.updateMatrixWorld();
    engine.controls.target.set(cx, base.y + 1.0, cz);
  }

  // 头 / 真实手臂 / 视角手臂的显隐与 VIEWMODEL_LAYER 分层：
  // - 第一人称车内时：当前载具可视网格与同乘伙伴进入 VIEWMODEL_LAYER 防止近裁面裁切或穿墙，
  //   但 SpotLight（及其 target）与外部大灯光锥保留在 Layer 0，确保聚光灯仍照亮世界地面与建筑！
  let vmState = '';
  function setLayerSafe(obj, toViewmodel) {
    const layer = toViewmodel ? VIEWMODEL_LAYER : 0;
    obj.traverse((o) => {
      if (o.isLight) {
        o.layers.set(0);
        o.layers.enable(VIEWMODEL_LAYER);
        return;
      }
      if (o.userData && o.userData.keepWorldLayer) {
        o.layers.set(0);
        return;
      }
      o.layers.set(layer);
    });
  }

  function syncFirstPersonVisibility(fpCam, armsOn) {
    if (cameraOverride) {
      fpCam = false;
      armsOn = false;
    }
    const hideWholeAvatar = Boolean(!cameraOverride && externalRide && externalAvatarHidden && !photo);
    avatar.visible = !hideWholeAvatar;
    if (hideWholeAvatar) {
      fpArms.group.visible = false;
      if (engine.viewmodelPass) engine.viewmodelPass.enabled = false;
      return;
    }
    avatar.userData.setHeadVisible(!fpCam);
    // 步行第一人称隐藏本体手臂避免挡视野；驾驶/骑行第一人称保留本体手臂握方向盘/车把
    avatar.userData.setArmsVisible(mode === 'foot' ? !fpCam : !armsOn);
    fpArms.group.visible = armsOn;
    const occ = getActiveOccupancy();
    const occSig = occ ? occ.map((x) => (x === null ? '_' : x)).join(',') : '';
    const key = `${fpCam ? 1 : 0}|${mode}|${activeCarId}|${activeBikeId}|${isMotocompoActive() ? 1 : 0}|${activeSeatIndex}|${occSig}`;
    if (key !== vmState) {
      vmState = key;
      for (const veh of Object.values(twoWheelers)) {
        if (veh?.group) setLayerSafe(veh.group, fpCam && mode === 'ride' && veh === bike);
      }
      if (motocompo?.group) setLayerSafe(motocompo.group, fpCam && mode === 'ride' && bike === motocompo);
      for (const [id, car] of Object.entries(fourWheelers)) {
        if (car?.group) setLayerSafe(car.group, fpCam && mode === 'drive' && activeCarId === id);
      }
      setLayerSafe(avatar, fpCam);
      avatar.userData.setTorsoVisible(!fpCam);
      avatar.userData.setUpperArmsVisible(!fpCam);
      // 车内同乘伙伴始终保持全身可见
      for (let i = 0; i < passengerPool.length; i++) {
        const comp = passengerPool[i];
        if (!comp) continue;
        comp.userData.setHeadVisible(true);
        comp.userData.setArmsVisible(true);
        comp.userData.setTorsoVisible(true);
        comp.userData.setUpperArmsVisible(true);
      }
    }
    if (engine.viewmodelPass) engine.viewmodelPass.enabled = fpCam;
  }

  // ---------- 全载具 3D 精准握把 / 方向盘 IK 求解辅助（零每帧 GC） ----------
  const _gripL = new THREE.Vector3();
  const _gripR = new THREE.Vector3();
  const _swCenter = new THREE.Vector3();
  const _swAxis = new THREE.Vector3();
  const _swCarLeft = new THREE.Vector3();
  const _swCarUp = new THREE.Vector3();
  const _swCarFwd = new THREE.Vector3();
  const _swWheelLeft = new THREE.Vector3();
  const _swWheelUp = new THREE.Vector3();
  const _swQuat = new THREE.Quaternion();
  const _carQuat = new THREE.Quaternion();
  const _swBox = new THREE.Box3();
  const _swSize = new THREE.Vector3();

  function resolveSteeringWheelInfo(car) {
    if (!car?.group) return null;
    if (car.__lzSwInfo !== undefined) return car.__lzSwInfo;
    const sw =
      car.parts?.steeringWheel ||
      car.group.getObjectByName('SteeringWheel') ||
      car.group.getObjectByName('Steering') ||
      null;
    if (!sw) {
      car.__lzSwInfo = null;
      return null;
    }
    _swBox.makeEmpty();
    sw.traverse((o) => {
      if (o.isMesh && o.geometry) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        if (o.geometry.boundingBox) _swBox.union(o.geometry.boundingBox);
      }
    });
    const localCenter = new THREE.Vector3();
    let rimR = 0.16;
    if (!_swBox.isEmpty()) {
      _swBox.getCenter(localCenter);
      _swBox.getSize(_swSize);
      rimR = THREE.MathUtils.clamp(Math.max(_swSize.x, _swSize.y) * 0.5 - 0.015, 0.12, 0.22);
    }
    car.__lzSwInfo = { node: sw, localCenter, rimR };
    return car.__lzSwInfo;
  }

  function applyCarDriverGrips(av, car, steer) {
    if (!av?.userData?.solveArmGrips || !car?.group) return;
    const info = resolveSteeringWheelInfo(car);
    if (!info?.node) return;
    car.group.updateMatrixWorld(true);
    const { node: sw, localCenter, rimR } = info;
    _swCenter.copy(localCenter);
    sw.localToWorld(_swCenter);

    sw.getWorldQuaternion(_swQuat);
    car.group.getWorldQuaternion(_carQuat);
    _swCarLeft.set(1, 0, 0).applyQuaternion(_carQuat).normalize();
    _swCarUp.set(0, 1, 0).applyQuaternion(_carQuat).normalize();
    _swCarFwd.set(0, 0, 1).applyQuaternion(_carQuat).normalize();

    // 方向盘柱轴朝前（+Z 方向）；兼容 SteeringColumn rotation.y = PI（AE86/Taxi）与 rotation.y = 0（MiniEV/ShopTruck）
    _swAxis.set(0, 0, 1).applyQuaternion(_swQuat).normalize();
    if (_swAxis.dot(_swCarFwd) < 0) _swAxis.negate();

    // 构建方向盘所在平面内的正交基（左向 _swWheelLeft、上向 _swWheelUp）
    _swWheelLeft.copy(_swCarLeft).addScaledVector(_swAxis, -_swCarLeft.dot(_swAxis));
    if (_swWheelLeft.lengthSq() < 1e-6) _swWheelLeft.set(1, 0, 0);
    _swWheelLeft.normalize();
    _swWheelUp.crossVectors(_swAxis, _swWheelLeft).normalize();
    if (_swWheelUp.dot(_swCarUp) < 0) _swWheelUp.negate();

    // 贴合面向驾驶者的轮缘表面
    _swCenter.addScaledVector(_swAxis, -0.01);

    // 9:30 & 2:30 握点随转向自然联动（限幅防双臂交叉穿模）
    const spin = THREE.MathUtils.clamp((steer || 0) * 0.95, -0.78, 0.78);
    const aL = 0.14 - spin;
    const aR = 0.14 + spin;
    _gripL
      .copy(_swCenter)
      .addScaledVector(_swWheelLeft, rimR * Math.cos(aL))
      .addScaledVector(_swWheelUp, rimR * Math.sin(aL));
    _gripR
      .copy(_swCenter)
      .addScaledVector(_swWheelLeft, -rimR * Math.cos(aR))
      .addScaledVector(_swWheelUp, rimR * Math.sin(aR));

    av.userData.solveArmGrips(_gripL, _gripR, {
      poleOut: 0.42,
      poleBack: 0.34,
      allowTorsoReach: true,
      maxSpineX: 0.58,
      maxHipShiftZ: 0.3,
    });
  }

  // ---------- 摩托车分级骑姿叠层（精确 3D 解析二连杆 IK：双掌稳握车把 + 脚踏脚蹬 + 仿赛深趴油箱） ----------
  function applyMotoRiderPose(av, moto, seatIdx, speed, steer, wheelieRatio) {
    const rp = moto?.riderPose;
    if (!rp || !av?.userData?.rig) return;
    const seatY = Number(rp.seatY) || 0.78;
    const seatZ = Number(rp.seatZ) || -0.20;
    const seatObj = moto.seats?.[seatIdx];
    const seatDy =
      moto.group?.name === 'Motocompo' && Number.isFinite(seatObj?.occupantOffsetY)
        ? seatObj.occupantOffsetY
        : seatY - 0.78;
    av.position.y = seatDy;
    if (seatIdx !== 0) return;
    const { hips, spine, chest, neck, legL, legR, armL, armR } = av.userData.rig;
    if (!hips || !spine || !chest || !neck || !legL || !legR || !armL || !armR) return;

    const v = Math.min(1, Math.abs(speed || 0) / 14);
    const wk = wheelieRatio || 0;
    const st = steer || 0;
    const style = rp.style || 'upright';

    // 1. 按车型风格设定骨盆/腰椎/胸椎俯仰与抬头补偿（Ninja H2 仿赛深趴油箱 ~66°–75°，头抬起直视风挡前方）
    let hipsX = 0;
    let spineX = (Number.isFinite(rp.torsoPitch) ? rp.torsoPitch : 0.12) + v * 0.06;
    let chestX = 0.02;
    let neckX = -0.14;
    let poleOut = 0.42;
    let maxSpineX = 0.68;
    let anklePitch = 0.04;

    if (style === 'sport') {
      hipsX = 0.12;
      spineX = 0.86 + v * 0.10 - 0.32 * wk;
      chestX = 0.22 + v * 0.05 - 0.06 * wk;
      neckX = THREE.MathUtils.clamp(-(hipsX + spineX + chestX) * 0.76 + 0.16 * wk, -0.96, -0.45);
      poleOut = 0.62;
      maxSpineX = 1.05;
      anklePitch = -0.38;
    } else if (style === 'street') {
      hipsX = 0.04;
      spineX = 0.34 + v * 0.10 - 0.32 * wk;
      chestX = 0.10;
      neckX = THREE.MathUtils.clamp(-(hipsX + spineX + chestX) * 0.68 + 0.16 * wk, -0.55, 0.15);
      poleOut = 0.48;
      maxSpineX = 0.62;
      anklePitch = -0.14;
    } else if (style === 'cruiser') {
      hipsX = -0.05;
      spineX = -0.08 + v * 0.03;
      chestX = -0.02;
      neckX = 0.12;
      poleOut = 0.54;
      maxSpineX = 0.44;
      anklePitch = 0.28;
    } else if (style === 'cyber') {
      hipsX = -0.08;
      spineX = -0.22 + v * 0.04;
      chestX = -0.04;
      neckX = 0.24;
      poleOut = 0.5;
      maxSpineX = 0.4;
      anklePitch = 0.32;
    } else {
      // upright (Super Cub) / scooter (Ninebot / EBike / Vespa / Motocompo)
      hipsX = 0;
      spineX = (Number.isFinite(rp.torsoPitch) ? rp.torsoPitch : 0.06) + v * 0.06 - 0.28 * wk;
      chestX = 0.02;
      neckX = THREE.MathUtils.clamp(-spineX * 0.65 + 0.15 * wk, -0.35, 0.2);
      poleOut = 0.4;
      maxSpineX = 0.58;
      anklePitch = 0.02;
    }

    hips.rotation.set(hipsX, 0, 0);
    spine.rotation.set(spineX, 0, 0);
    chest.rotation.set(chestX, 0, 0);
    neck.rotation.set(neckX, st * 0.45, 0);

    // 2. 精确 3D 世界空间车把握把求解（自动随转向 frontFork / 翘头 pitch / 压弯 lean 实时联动）
    moto.group.updateMatrixWorld(true);
    const fork = moto.parts?.frontFork;
    const grips = moto.handlebarGrips;
    if (fork && grips?.left && grips?.right) {
      _gripL.set(grips.left[0], grips.left[1], grips.left[2]);
      _gripR.set(grips.right[0], grips.right[1], grips.right[2]);
      fork.localToWorld(_gripL);
      fork.localToWorld(_gripR);
    } else if (fork) {
      const targetHandY = Number.isFinite(rp.handY) ? rp.handY : seatY + 0.22;
      const targetHandZ = Number.isFinite(rp.handZ) ? rp.handZ : 0.44;
      const handSpread = Number.isFinite(rp.handSpread) ? rp.handSpread : 0.28;
      const localZ = targetHandZ - fork.position.z;
      _gripL.set(handSpread, targetHandY, localZ);
      _gripR.set(-handSpread, targetHandY, localZ);
      fork.localToWorld(_gripL);
      fork.localToWorld(_gripR);
    } else {
      const targetHandY = Number.isFinite(rp.handY) ? rp.handY : seatY + 0.22;
      const targetHandZ = Number.isFinite(rp.handZ) ? rp.handZ : 0.44;
      const handSpread = Number.isFinite(rp.handSpread) ? rp.handSpread : 0.28;
      const refNode = moto.parts?.lean || moto.group;
      _gripL.set(handSpread, targetHandY, targetHandZ);
      _gripR.set(-handSpread, targetHandY, targetHandZ);
      refNode.localToWorld(_gripL);
      refNode.localToWorld(_gripR);
    }

    if (typeof av.userData.solveArmGrips === 'function') {
      av.userData.solveArmGrips(_gripL, _gripR, {
        poleOut,
        poleBack: style === 'sport' ? 0.22 : 0.36,
        allowTorsoReach: true,
        maxSpineX,
        maxHipShiftZ: 0.28,
      });
    }

    // 3. 二连杆解析 IK：双腿精准落点到脚踏/脚踏板 (footY, footZ, footSpread)
    const hipY = seatY + 0.16;
    const T1 = 0.40;
    const T2 = 0.38;
    const legHipY = hipY - 0.02;
    const targetFootY = (Number.isFinite(rp.footY) ? rp.footY : 0.28) + 0.07;
    const targetFootZ = Number.isFinite(rp.footZ) ? rp.footZ : 0.08;
    const footSpread = Number.isFinite(rp.footSpread) ? rp.footSpread : 0.22;
    const legSplay = THREE.MathUtils.clamp((footSpread - 0.09) * 0.95, 0.08, 0.32);

    const fdz = targetFootZ - seatZ;
    const fdy = targetFootY - legHipY;
    const fd = THREE.MathUtils.clamp(Math.hypot(fdz, fdy), 0.20, T1 + T2 - 0.008);
    const fBaseAng = Math.atan2(fdz, -fdy);
    const fCosA = THREE.MathUtils.clamp((T1 * T1 + fd * fd - T2 * T2) / (2 * T1 * fd), -1, 1);
    const fCosG = THREE.MathUtils.clamp((T1 * T1 + T2 * T2 - fd * fd) / (2 * T1 * T2), -1, 1);
    const thighWorldAng = fBaseAng + Math.acos(fCosA);
    const hipLocalX = -thighWorldAng - hipsX;
    const kneeLocalX = THREE.MathUtils.clamp(Math.PI - Math.acos(fCosG), 0.22, 2.25);

    for (const [leg, side] of [[legL, 1], [legR, -1]]) {
      leg.hip.rotation.set(hipLocalX, 0, side * legSplay);
      leg.knee.rotation.set(kneeLocalX, 0, 0);
      leg.ankle.rotation.set(anklePitch, 0, 0);
    }
  }

  // ---------- 驱动车内所有乘员（主角 + 伙伴）动画 ----------
  function animateVehicleOccupants(dt, vType) {
    const isCar = isFourWheeler(vType);
    const occ = isCar ? carSeats : bikeSeats;
    const curCar = isCar ? getActiveCar() : null;
    for (let i = 0; i < occ.length; i++) {
      const slot = occ[i];
      if (slot === null) continue;
      const av = slot === 'player' ? avatar : passengerPool[slot];
      if (!av || !av.userData?.animate) continue;
      if (!isCar) {
        const wheelieCap = bikeHandling.canWheelie ? bikeHandling.wheelieMax || WHEELIE_MAX : WHEELIE_MAX;
        const wk = wheelieCap > 0 ? B.wheelie / wheelieCap : 0;
        if (i === 0) av.userData.animate(dt, { ride: true, speed: B.speed, steer: B.steer, wheelie: wk });
        else av.userData.animate(dt, { pillion: true, speed: B.speed, steer: B.steer, wheelie: wk });
        if (bike?.riderPose) applyMotoRiderPose(av, bike, i, B.speed, B.steer, wk);
      } else {
        if (i === 0) {
          av.userData.animate(dt, { carDriver: true, speed: C.speed, steer: C.steer, drift: C.drifting, gripYaw: curCar?.seats?.[0]?.gripYaw });
          if (curCar) applyCarDriverGrips(av, curCar, C.steer);
        } else {
          av.userData.animate(dt, { carPassenger: true, speed: C.speed, steer: C.steer });
        }
      }
    }
  }

  // ---------- 转向手感核心（参数化配置表驱动：干脆跟手、轻点不发疯、高速稳健） ----------
  function advanceSteerHold(curHold, steerIn, subDt, speed, h) {
    if (steerIn !== 0) {
      const isCounter = Math.abs(curHold) > 0.005 && Math.sign(curHold) !== Math.sign(steerIn);
      const baseRate = THREE.MathUtils.lerp(
        h.steerHoldLow,
        h.steerHoldHigh,
        THREE.MathUtils.smoothstep(speed, h.steerHoldSpeedLo, h.steerHoldSpeedHi)
      );
      const rate = baseRate * (isCounter ? h.steerCounterMul : 1.0);
      return THREE.MathUtils.clamp(curHold + steerIn * rate * subDt, -1, 1);
    }
    const ret = h.steerReturnRate * subDt;
    return Math.abs(curHold) <= ret ? 0 : curHold - Math.sign(curHold) * ret;
  }

  function shapeSteerInput(hold, h) {
    const mag = Math.abs(hold);
    const lin = h.steerLinearMix;
    return Math.sign(hold) * (lin * mag + (1 - lin) * mag * mag);
  }

  // ---------- 两轮高速撞飞状态机（轻喜剧弹飞 → 翻滚滑行 → 头顶转星起身，100% 防穿墙/防落水/零扣血） ----------
  function abortCrashLaunch({ restoreView = true } = {}) {
    if (!crashLaunch) return;
    const wantFirst = restoreView && crashLaunch.restoreFirstPerson && !indoorLocked;
    crashLaunch = null;
    crashShakeT = 0;
    avatar.position.set(0, 0, 0);
    avatar.rotation.order = 'XYZ';
    avatar.rotation.set(0, facing, 0);
    if (wantFirst) {
      view = 'first';
      vmState = '';
      emit('view', 'first');
    }
    crashFX.update(0.016, { dizzyActive: false });
  }

  function isSafeCrashLandPoint(x, z, refY) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const surf =
      collision && typeof collision.sampleWalkableY === 'function'
        ? collision.sampleWalkableY(x, z, refY, { stepUp: 1.5 })
        : { y: groundAt(x, z), inWaterBlocked: false };
    if (!surf || surf.inWaterBlocked || !Number.isFinite(surf.y)) return null;
    const gy = surf.y;
    if (gy <= groundAt(x, z) + 2.6 && collision?.isPointInsideAnyBuilding?.(x, z, RADIUS + 0.08)) return null;
    if (collision?.isPointBlockedByWallSegs?.(x, z, RADIUS, gy)) return null;
    if (obstacleGrid?.blockedAt(x, z, RADIUS * 0.85, gy + 0.24, gy + 1.45)) return null;
    return { x, y: gy, z };
  }

  function triggerBikeCrashLaunch(preSpeed, impactHeading) {
    const dirX = Math.sin(impactHeading);
    const dirZ = Math.cos(impactHeading);
    const bikeX = B.x;
    const bikeY = B.y;
    const bikeZ = B.z;

    // 1. 退出骑行并接管角色到世界根节点（不扣血、不扣钱）
    clearVehiclePassengers(activeBikeId);
    for (let i = 0; i < bikeSeats.length; i++) bikeSeats[i] = null;
    group.add(avatar);
    avatar.position.set(0, 0.55, 0);
    avatar.rotation.order = 'YXZ';
    avatar.rotation.set(0.25, impactHeading, 0);
    avatar.visible = true;

    const wasFirst = view === 'first';
    if (wasFirst) {
      view = 'third';
      vmState = '';
      emit('view', 'third');
    }

    mode = 'foot';
    activeSeatIndex = 0;
    facing = impactHeading;
    lastFacing = impactHeading;
    crouch = false;
    crouchW = 0;
    emote = null;
    resetFootActionStates();
    grounded = false;
    vel.set(0, 0);

    // 2. 两轮车安全停稳并向一侧倒地（保持在障碍物外，Dynamic OBB 持续有效）
    B.speed = 0;
    B.wheelie = 0;
    B.wheelieV = 0;
    B.braking = false;
    B.tippedOver = true;
    B.tipDir = Math.abs(B.lean) > 0.05 ? Math.sign(B.lean) : crashLaunchCount % 2 === 0 ? 1 : -1;
    B.tipAngle = B.lean;
    B.tipVel = B.tipDir * 4.8;
    syncBike(0);

    // 3. 按撞击前车速计算轻喜剧抛物线初速
    const speedFactor = THREE.MathUtils.clamp((preSpeed - 6.0) / 22.0, 0, 1);
    const horizSpeed = THREE.MathUtils.clamp(5.5 + speedFactor * 6.0, 5.5, 11.5);
    const popVy = THREE.MathUtils.clamp(4.6 + speedFactor * 2.8, 4.6, 7.4);

    pos.set(bikeX, bikeY + 0.55, bikeZ);
    velY = popVy;
    crashLaunchCount += 1;
    lastCrashLaunchSpeed = preSpeed;
    crashShakeT = 0.24;

    const safeOrigin = isSafeCrashLandPoint(bikeX, bikeZ, bikeY) || { x: bikeX, y: bikeY, z: bikeZ };
    crashLaunch = {
      phase: 'air',
      timer: 0,
      phaseTimer: 0,
      vx: dirX * horizSpeed,
      vz: dirZ * horizSpeed,
      vy: popVy,
      yaw: impactHeading,
      pitch: 0.25,
      roll: 0,
      pitchRate: 4.8 + speedFactor * 2.8,
      rollRate: B.tipDir * (2.6 + speedFactor * 2.2),
      bouncedWall: false,
      restoreFirstPerson: wasFirst,
      lastSafeLand: safeOrigin,
      slideDur: 0.55,
      getupDur: 0.68,
      landedY: bikeY,
    };

    crashFX.triggerImpact(bikeX + dirX * 0.55, bikeY + 0.72, bikeZ + dirZ * 0.55, dirX, dirZ);
    getSound()?.playCrashLaunch?.(0.65 + speedFactor * 0.35);
    emitVehicleBump(0.9, 'ride');
    emit('crashLaunch', {
      speed: preSpeed,
      vehicle: isMotocompoActive() ? 'motocompo' : activeBikeId,
      count: crashLaunchCount,
    });
  }

  function triggerHighFallCrashKO(fallDrop) {
    if (crashLaunch || indoorLocked || waterSplashActive || mode !== 'foot') return false;
    const wasFirst = view === 'first';
    if (wasFirst) {
      view = 'third';
      vmState = '';
      emit('view', 'third');
    }
    resetFootActionStates();
    crouch = false;
    crouchW = 0;
    if (emote) stopEmote();
    const hLen = Math.hypot(vel.x, vel.y);
    const slideSpd = Math.min(2.2, hLen * 0.45);
    const dirX = hLen > 0.15 ? vel.x / hLen : Math.sin(facing);
    const dirZ = hLen > 0.15 ? vel.y / hLen : Math.cos(facing);
    vel.set(0, 0);
    velY = 0;
    grounded = true;
    footFallPeakY = pos.y;
    antiGravActive = false;
    antiGravSafeFallTimer = 0;
    crashLaunchCount += 1;
    crashShakeT = Math.max(crashShakeT, 0.28);
    const safeOrigin = isSafeCrashLandPoint(pos.x, pos.z, pos.y + 0.25) || { x: pos.x, y: pos.y, z: pos.z };
    crashLaunch = {
      phase: 'slide',
      timer: 0,
      phaseTimer: 0,
      vx: dirX * slideSpd,
      vz: dirZ * slideSpd,
      vy: 0,
      yaw: facing,
      pitch: Math.PI * 0.46,
      roll: 0.1,
      pitchRate: 0,
      rollRate: 0,
      bouncedWall: false,
      restoreFirstPerson: wasFirst,
      lastSafeLand: safeOrigin,
      slideDur: 1.25,
      getupDur: 0.75,
      landedY: pos.y,
    };
    group.position.copy(pos);
    avatar.position.set(0, 0.16, 0);
    avatar.rotation.order = 'YXZ';
    avatar.rotation.set(Math.PI * 0.46, facing, 0.1);
    crashFX.triggerLanding(pos.x, pos.y, pos.z);
    getSound()?.playCrashLand?.(0.95);
    emit('toast', '高空跳下摔懵了！还好皮厚');
    emit('crashLaunch', {
      speed: 0,
      fallDrop: Number(fallDrop.toFixed(2)),
      reason: 'high_fall',
      count: crashLaunchCount,
    });
    return true;
  }

  function applyCrashAvatarPose(av, crash, dt) {
    if (!av || !av.userData?.animate) return;
    const faceExpr = crash.phase === 'air' ? 'surprise' : 'speechless';
    av.userData.animate(dt, { speed: 0, grounded: true, velY: 0, turnRate: 0, crouch: 0, face: faceExpr });
    const rig = av.userData.rig;
    if (!rig) return;
    const { spine, neck, legL, legR, armL, armR } = rig;
    if (crash.phase === 'air') {
      const flail = Math.sin(crash.timer * 17.5);
      const flail2 = Math.cos(crash.timer * 15.0);
      spine.rotation.set(-0.22 + flail2 * 0.14, 0, flail * 0.12);
      neck.rotation.set(-0.25, flail * 0.28, 0);
      for (const [arm, side] of [[armL, 1], [armR, -1]]) {
        arm.shoulder.rotation.set(-2.35 + side * flail * 0.42, 0, side * (0.72 + flail2 * 0.18));
        arm.elbow.rotation.set(-0.35 + flail * 0.25, 0, 0);
      }
      for (const [leg, side] of [[legL, 1], [legR, -1]]) {
        leg.hip.rotation.set(-0.62 + side * flail * 0.55, 0, side * 0.28);
        leg.knee.rotation.set(0.78 - side * flail2 * 0.35, 0, 0);
        leg.ankle.rotation.set(0.25, 0, 0);
      }
    } else if (crash.phase === 'slide') {
      const wob = Math.sin(crash.phaseTimer * 12.0);
      spine.rotation.set(0.08, 0, wob * 0.06);
      neck.rotation.set(0.18, wob * 0.35, 0);
      for (const [arm, side] of [[armL, 1], [armR, -1]]) {
        arm.shoulder.rotation.set(-1.75, 0, side * 0.85);
        arm.elbow.rotation.set(-0.28, 0, 0);
      }
      for (const [leg, side] of [[legL, 1], [legR, -1]]) {
        leg.hip.rotation.set(-0.18, 0, side * 0.34);
        leg.knee.rotation.set(0.24, 0, 0);
        leg.ankle.rotation.set(0.2, 0, 0);
      }
    } else if (crash.phase === 'getup') {
      const u = THREE.MathUtils.clamp(crash.phaseTimer / Math.max(0.1, crash.getupDur), 0, 1);
      const stand = u * u * (3 - 2 * u);
      const inv = 1 - stand;
      const brush = THREE.MathUtils.smoothstep(u, 0.45, 0.92) * (1 - THREE.MathUtils.smoothstep(u, 0.85, 1.0));
      const brushOsc = Math.sin(crash.phaseTimer * 20.0) * 0.28 * brush;
      spine.rotation.set(0.22 * inv, 0, 0);
      neck.rotation.set(0.12 * inv, Math.sin(crash.phaseTimer * 8.0) * 0.22 * inv, 0);
      armL.shoulder.rotation.set(-1.1 * inv - 0.55 * brush, 0, 0.45 * inv + 0.12 * brush);
      armL.elbow.rotation.set(-0.4 * inv - 0.85 * brush + brushOsc, 0, 0);
      armR.shoulder.rotation.set(-1.1 * inv - 0.25 * brush, 0, -0.45 * inv);
      armR.elbow.rotation.set(-0.4 * inv - 0.25 * brush, 0, 0);
      for (const [leg, side] of [[legL, 1], [legR, -1]]) {
        leg.hip.rotation.set(-0.65 * inv, 0, side * 0.2 * inv);
        leg.knee.rotation.set(1.05 * inv, 0, 0);
      }
    }
  }

  function updateCrashLaunch(dt) {
    const cr = crashLaunch;
    if (!cr) return;
    cr.timer += dt;
    cr.phaseTimer += dt;

    if (cr.phase === 'air') {
      cr.vy -= GRAVITY * dt;
      const stepDist = Math.hypot(cr.vx * dt, cr.vz * dt);
      const subN = Math.max(1, Math.ceil(stepDist / 0.22));
      const subDt = dt / subN;

      for (let i = 0; i < subN; i++) {
        const sx = pos.x + cr.vx * subDt;
        const sz = pos.z + cr.vz * subDt;
        const ny = pos.y + cr.vy * subDt;

        // 1. WorldCollision 严格限制建筑轮廓、世界边界、桥面护栏与水域边界
        const r = baseMove(pos.x, pos.y, pos.z, sx, sz, RADIUS, 0.25, {
          ignoreDynamicId: 'player-bike',
        });
        const baseBlocked = Boolean(r.blocked) || Math.hypot(r.x - sx, r.z - sz) > 0.04;
        const inBldg =
          ny <= groundAt(r.x, r.z) + 2.6 && Boolean(collision?.isPointInsideAnyBuilding?.(r.x, r.z, RADIUS + 0.06));
        // 2. 按当前滞空高度 y 判定 3D 障碍：可越过低矮护栏/停放车辆，但撞到高墙/立柱/建筑立面必须干净弹回！
        const yCheck = Math.max(pos.y, ny);
        const obsBlocked = Boolean(obstacleGrid?.blockedAt(r.x, r.z, RADIUS * 0.8, yCheck + 0.12, yCheck + 0.92));

        if (baseBlocked || inBldg || obsBlocked) {
          if (!inBldg && !obsBlocked) {
            pos.x = r.x;
            pos.z = r.z;
          }
          // 撞上高墙/建筑立面：0.35x 阻尼反弹 + 喜剧旋转，绝不穿墙进入空心建筑！
          cr.vx = -cr.vx * 0.35;
          cr.vz = -cr.vz * 0.35;
          cr.rollRate = -cr.rollRate * 1.3;
          cr.pitchRate *= 0.82;
          if (!cr.bouncedWall) {
            cr.bouncedWall = true;
            getSound()?.playVehicleBump?.(0.5);
          }
          break;
        }

        pos.x = r.x;
        pos.z = r.z;
        if (cr.vy > 0 && obstacleGrid?.blockedAt(pos.x, pos.z, RADIUS * 0.72, pos.y + 0.85, ny + 1.05)) {
          cr.vy = Math.min(0, cr.vy);
        } else {
          pos.y = ny;
        }

        const safeCheck = isSafeCrashLandPoint(pos.x, pos.z, pos.y + 0.4);
        if (safeCheck) cr.lastSafeLand = safeCheck;
      }

      cr.pitch += cr.pitchRate * dt;
      cr.roll += cr.rollRate * dt;

      // 落地检测（含 1.35s 防悬空兜底）
      const surf =
        collision && typeof collision.sampleWalkableY === 'function'
          ? collision.sampleWalkableY(pos.x, pos.z, pos.y + 0.45, { stepUp: 1.5 })
          : { y: groundAt(pos.x, pos.z), inWaterBlocked: false };
      const groundY = surf && Number.isFinite(surf.y) ? surf.y : groundAt(pos.x, pos.z);
      if ((cr.vy <= 0 && pos.y <= groundY + 0.06) || cr.phaseTimer >= 1.35) {
        const landSafe = isSafeCrashLandPoint(pos.x, pos.z, groundY + 0.25);
        if (landSafe) {
          pos.set(landSafe.x, landSafe.y, landSafe.z);
          cr.landedY = landSafe.y;
        } else {
          // 落点位于河面/池塘或墙内：安全拉回最后有效陆地落点
          pos.set(cr.lastSafeLand.x, cr.lastSafeLand.y, cr.lastSafeLand.z);
          cr.landedY = cr.lastSafeLand.y;
        }
        cr.phase = 'slide';
        cr.phaseTimer = 0;
        const slideSpeed = Math.min(3.8, Math.hypot(cr.vx, cr.vz) * 0.42);
        const hLen = Math.hypot(cr.vx, cr.vz);
        if (hLen > 1e-4) {
          cr.vx = (cr.vx / hLen) * slideSpeed;
          cr.vz = (cr.vz / hLen) * slideSpeed;
        } else {
          cr.vx = 0;
          cr.vz = 0;
        }
        cr.vy = 0;
        velY = 0;
        grounded = true;
        crashShakeT = Math.max(crashShakeT, 0.14);
        crashFX.triggerLanding(pos.x, pos.y, pos.z);
        getSound()?.playCrashLand?.(0.75);
      }

      group.position.copy(pos);
      avatar.position.set(0, 0.52, 0);
      avatar.rotation.order = 'YXZ';
      avatar.rotation.set(cr.pitch, cr.yaw, cr.roll);
    } else if (cr.phase === 'slide') {
      const decay = Math.exp(-5.8 * dt);
      cr.vx *= decay;
      cr.vz *= decay;
      const nx = pos.x + cr.vx * dt;
      const nz = pos.z + cr.vz * dt;
      const nearBike = B.deployed && Math.hypot(pos.x - B.x, pos.z - B.z) < 1.1;
      const res = move(pos.x, pos.y, pos.z, nx, nz, RADIUS, STEP_UP, {
        bodyH: 0.78,
        guard: true,
        ignoreDynamicId: nearBike ? 'player-bike' : null,
      });
      pos.x = res.x;
      pos.z = res.z;
      if (Number.isFinite(res.y) && Math.abs(res.y - pos.y) <= 0.65) pos.y = res.y;
      if (res.blocked) {
        cr.vx *= 0.3;
        cr.vz *= 0.3;
      }
      group.position.copy(pos);
      avatar.position.set(0, 0.16, 0);
      avatar.rotation.order = 'YXZ';
      avatar.rotation.set(Math.PI * 0.46, cr.yaw, 0.1);

      if (cr.phaseTimer >= cr.slideDur) {
        cr.phase = 'getup';
        cr.phaseTimer = 0;
        cr.vx = 0;
        cr.vz = 0;
      }
    } else if (cr.phase === 'getup') {
      const u = THREE.MathUtils.clamp(cr.phaseTimer / Math.max(0.1, cr.getupDur), 0, 1);
      const ease = u * u * (3 - 2 * u);
      group.position.copy(pos);
      avatar.position.set(0, THREE.MathUtils.lerp(0.16, 0, ease), 0);
      avatar.rotation.order = 'YXZ';
      avatar.rotation.set(THREE.MathUtils.lerp(Math.PI * 0.46, 0, ease), cr.yaw, THREE.MathUtils.lerp(0.1, 0, ease));

      if (cr.phaseTimer >= cr.getupDur) {
        const finalSafe = isSafeCrashLandPoint(pos.x, pos.z, pos.y + 0.2);
        if (!finalSafe) {
          pos.set(cr.lastSafeLand.x, cr.lastSafeLand.y, cr.lastSafeLand.z);
        }
        if (B.deployed && collision?.isDynamicBlocked?.(pos.x, pos.z, RADIUS, pos.y, pos.y + AVATAR_HEIGHT)) {
          const bd = getActiveBikeDims();
          const sep = Math.max(1.05, Math.max(bd.halfW, bd.height * 0.42) + RADIUS + 0.32);
          const lx = Math.cos(B.heading);
          const lz = -Math.sin(B.heading);
          const outRes = move(B.x, B.y, B.z, B.x + lx * sep, B.z + lz * sep, RADIUS, STEP_UP, { ignoreDynamicId: 'player-bike' });
          pos.set(outRes.x, outRes.y, outRes.z);
        }
        const wantFirst = cr.restoreFirstPerson && !indoorLocked;
        facing = cr.yaw;
        lastFacing = facing;
        vel.set(0, 0);
        velY = 0;
        grounded = true;
        group.position.copy(pos);
        avatar.position.set(0, 0, 0);
        avatar.rotation.order = 'XYZ';
        avatar.rotation.set(0, facing, 0);
        crashLaunch = null;
        crashCooldown = 2.5;
        if (wantFirst) {
          view = 'first';
          vmState = '';
          emit('view', 'first');
        }
        return;
      }
    }

    if (crashLaunch) {
      applyCrashAvatarPose(avatar, crashLaunch, dt);
    }
  }

  function tickCrashFX(dt) {
    const dizzyActive = Boolean(
      crashLaunch &&
        (crashLaunch.phase === 'slide' || (crashLaunch.phase === 'getup' && crashLaunch.phaseTimer < crashLaunch.getupDur * 0.72))
    );
    if (dizzyActive) {
      group.updateMatrixWorld(true);
      if (avatar.userData?.getEyePosition) {
        avatar.userData.getEyePosition(crashHeadPos);
      } else {
        crashHeadPos.set(pos.x, pos.y + 1.45, pos.z);
      }
      crashFX.update(dt, {
        dizzyActive: true,
        headX: crashHeadPos.x,
        headY: crashHeadPos.y,
        headZ: crashHeadPos.z,
      });
    } else {
      crashFX.update(dt, { dizzyActive: false });
    }
  }

  // ---------- 翻车后“扶起爱车”两步交互（0–0.28s 弯腰抓车把 → 0.28–0.78s 发力扶正+支边撑 → 0.78–0.95s 站稳归还步行） ----------
  function abortBikePickup() {
    if (!pickupBike) return;
    pickupBike = null;
    avatar.position.set(0, 0, 0);
    avatar.rotation.order = 'XYZ';
    avatar.rotation.set(0, facing, 0);
  }

  function startBikePickup() {
    if (!B.deployed || !B.tippedOver || mode !== 'foot' || crashLaunch || pickupBike || indoorLocked) return false;
    crouch = false;
    crouchW = 0;
    emote = null;
    parkour = null;
    canParkourHint = null;
    vel.set(0, 0);
    velY = 0;
    grounded = true;

    const bd = getActiveBikeDims();
    const sep = Math.max(0.92, Math.max(bd.halfW, bd.height * 0.42) + RADIUS + 0.24);
    const lx = Math.cos(B.heading);
    const lz = -Math.sin(B.heading);
    // 优先站在车身倒地一侧（+rotation.z 使车顶倒向局部 -X），弯腰从侧面抓握车把与车架顺势抬起
    const preferSide = B.tipDir >= 0 ? -1 : 1;
    let standX = pos.x;
    let standY = pos.y;
    let standZ = pos.z;
    for (const side of [preferSide, -preferSide]) {
      const tx = B.x + lx * side * sep;
      const tz = B.z + lz * side * sep;
      const r = move(B.x, B.y, B.z, tx, tz, RADIUS, STEP_UP, { ignoreDynamicId: 'player-bike' });
      if (Math.hypot(r.x - B.x, r.z - B.z) >= Math.max(0.65, bd.halfW + 0.22)) {
        standX = r.x;
        standY = Number.isFinite(r.y) ? r.y : B.y;
        standZ = r.z;
        break;
      }
    }
    const faceYaw = Math.atan2(B.x - standX, B.z - standZ);
    const startLean = Math.abs(B.tipAngle) > 0.15 ? B.tipAngle : (B.tipDir >= 0 ? 1 : -1) * 1.18;
    pickupBike = {
      t: 0,
      dur: 0.95,
      startLean,
      startX: pos.x,
      startY: pos.y,
      startZ: pos.z,
      standX,
      standY,
      standZ,
      faceYaw,
      soundPlayed: false,
      dustPlayed: false,
      kickstandDown: false,
    };
    return true;
  }

  function applyPickupAvatarPose(av, pk, dt) {
    if (!av || !av.userData?.animate) return;
    av.userData.animate(dt, { speed: 0, grounded: true, velY: 0, turnRate: 0, crouch: 0 });
    const rig = av.userData.rig;
    if (!rig) return;
    const { hips, spine, chest, neck, legL, legR, armL, armR } = rig;
    const t = pk.t;
    let bend = 0;
    let reach = 0;
    if (t < 0.28) {
      const u = THREE.MathUtils.smoothstep(t, 0, 0.28);
      bend = u;
      reach = u;
    } else if (t < 0.78) {
      const u = THREE.MathUtils.smoothstep(t, 0.28, 0.78);
      bend = 1.0 - u * 0.82;
      reach = 1.0 - u * 0.55;
    } else {
      const u = THREE.MathUtils.smoothstep(t, 0.78, pk.dur);
      bend = 0.18 * (1 - u);
      reach = 0.45 * (1 - u);
    }

    hips.position.y -= 0.22 * bend;
    hips.rotation.set(0.10 * bend, 0, 0);
    spine.rotation.set(0.78 * bend, 0, 0);
    chest.rotation.set(0.16 * bend, 0, 0);
    neck.rotation.set(-0.42 * bend, 0, 0);

    for (const [leg, side] of [[legL, 1], [legR, -1]]) {
      leg.hip.rotation.set(-0.68 * bend, 0, side * 0.16 * bend);
      leg.knee.rotation.set(1.18 * bend, 0, 0);
      leg.ankle.rotation.set(-0.44 * bend, 0, 0);
    }
    for (const [arm, side] of [[armL, 1], [armR, -1]]) {
      arm.shoulder.rotation.set(-1.12 * reach, -side * 0.08 * reach, side * 0.24 * reach);
      arm.elbow.rotation.set(-0.34 * reach, 0, 0);
      arm.hand.rotation.set(0.2 * reach, 0, 0);
    }
  }

  function updateBikePickup(dt) {
    const pk = pickupBike;
    if (!pk) return;
    if (!B.deployed || !B.tippedOver) {
      abortBikePickup();
      return;
    }
    pk.t += dt;

    // 0.00–0.28s：平滑站位到车身侧面并转向面向爱车
    const posU = THREE.MathUtils.smoothstep(pk.t, 0, 0.24);
    pos.x = THREE.MathUtils.lerp(pk.startX, pk.standX, posU);
    pos.y = THREE.MathUtils.lerp(pk.startY, pk.standY, posU);
    pos.z = THREE.MathUtils.lerp(pk.startZ, pk.standZ, posU);
    let dyaw = pk.faceYaw - facing;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    facing += dyaw * damp(16, dt);
    lastFacing = facing;

    // 0.28–0.78s：发力将两轮车从倒地角扶正并带避震轻弹 + 边撑支地
    if (pk.t >= 0.28 && !pk.soundPlayed) {
      pk.soundPlayed = true;
      getSound()?.playBikePickup?.();
    }
    if (pk.t < 0.28) {
      B.tipAngle = pk.startLean;
    } else if (pk.t < 0.78) {
      const liftU = THREE.MathUtils.clamp((pk.t - 0.28) / 0.50, 0, 1);
      const heave = liftU * liftU * (3 - 2 * liftU);
      const settle = Math.sin(liftU * Math.PI * 2) * 0.035 * (1 - liftU);
      B.tipAngle = THREE.MathUtils.lerp(pk.startLean, 0.07, heave) + settle;
      if (liftU >= 0.72) {
        pk.kickstandDown = true;
        if (!pk.dustPlayed) {
          pk.dustPlayed = true;
          crashFX.triggerLanding(B.x, B.y, B.z);
        }
      }
    } else {
      pk.kickstandDown = true;
      const finU = THREE.MathUtils.clamp((pk.t - 0.78) / 0.17, 0, 1);
      B.tipAngle = THREE.MathUtils.lerp(B.tipAngle, 0.07, finU);
    }

    group.position.copy(pos);
    avatar.position.set(0, 0, 0);
    avatar.rotation.order = 'XYZ';
    avatar.rotation.set(0, facing, 0);
    applyPickupAvatarPose(avatar, pk, dt);

    if (pk.t >= pk.dur) {
      B.tippedOver = false;
      B.tipAngle = 0;
      B.tipVel = 0;
      B.lean = 0;
      pickupBike = null;
      syncBike(0);
      // 确认站立位置干净位于扶正后的两轮车 OBB 之外，保持步行态（下一次按 E 再骑上车）
      if (collision?.isDynamicBlocked?.(pos.x, pos.z, RADIUS, pos.y, pos.y + AVATAR_HEIGHT)) {
        const bd = getActiveBikeDims();
        const sep = Math.max(0.95, bd.halfW + RADIUS + 0.28);
        const dx = pos.x - B.x;
        const dz = pos.z - B.z;
        const dl = Math.hypot(dx, dz) || 1;
        const out = move(B.x, B.y, B.z, B.x + (dx / dl) * sep, B.z + (dz / dl) * sep, RADIUS, STEP_UP, {
          ignoreDynamicId: 'player-bike',
        });
        pos.set(out.x, out.y, out.z);
        group.position.copy(pos);
      }
      vel.set(0, 0);
      velY = 0;
      grounded = true;
      emit('toast', `${getActiveBikeLabel()}已扶正 · 按 E 骑行`);
    }
  }

  // ---------- 骑车（双座两轮载具，读取 bikeHandling 配置表，固定微步长 <=1/60s 平滑积分） ----------
  const moveBike = createBikeMove({ move, collision, obstacleGrid, groundAt });
  function stepRide(subDt, canDrive, throttle, brake, boost, steerIn, maxV) {
    const h = bikeHandling;
    const preSpeed = B.speed;
    if (bikeImpactCarryTimer > 0) {
      bikeImpactCarryTimer = Math.max(0, bikeImpactCarryTimer - subDt);
      if (bikeImpactCarryTimer <= 0) bikeImpactCarrySpeed = 0;
    }
    B.braking = false;
    if (throttle && B.speed >= -0.1) {
      const accelMul = boost ? h.boostAccelMul : 1.0;
      B.speed = Math.min(maxV, B.speed + h.accel * accelMul * subDt * (1 - Math.max(0, B.speed) / (maxV * 1.25)));
    } else if (brake) {
      B.braking = true;
      if (B.speed > 0.3) B.speed = Math.max(0, B.speed - h.brake * subDt);
      else B.speed = Math.max(h.reverseSpeed, B.speed - h.reverseAccel * subDt);
    } else {
      const drag = (h.coastDrag + Math.abs(B.speed) * h.speedDrag) * subDt;
      B.speed = Math.abs(B.speed) <= drag ? 0 : B.speed - Math.sign(B.speed) * drag;
    }
    if (B.speed > maxV) B.speed = Math.max(maxV, B.speed - h.brake * 0.4 * subDt);

    const v = Math.abs(B.speed);
    // 翘头：驾驶位骑行中按住 Space，前轮抬起
    const wheelieCap = h.canWheelie ? h.wheelieMax || WHEELIE_MAX : 0;
    const wantWheelie =
      wheelieCap > 0 && canDrive && keys.has('Space') && B.speed > 2.2 && B.grounded
        ? wheelieCap * (0.85 + 0.15 * Math.sin(performance.now() / 260))
        : 0;
    const kSpring = wantWheelie > 0 ? 18 : 30;
    B.wheelieV += ((wantWheelie - B.wheelie) * kSpring - B.wheelieV * 7) * subDt;
    B.wheelie = Math.max(0, B.wheelie + B.wheelieV * subDt);
    if (B.wheelie <= 0 && B.wheelieV < 0) B.wheelieV = 0;
    const wk = wheelieCap > 0 ? B.wheelie / wheelieCap : 0;
    if (wk > 0.3) B.speed = Math.min(B.speed, maxV * 0.95);
    // 两轮翘头平衡连击与氮气充能
    if (canDrive && B.grounded && wk >= 0.48 && B.speed >= 4.2) {
      wheelieStreakSec += subDt;
      B.nitrous = Math.min(100, (B.nitrous ?? 100) + 18 * subDt);
      if (wheelieStreakSec >= wheelieNextRewardSec) {
        wheelieStreakTier += 1;
        wheelieNextRewardSec = wheelieStreakTier === 1 ? 3.6 : wheelieStreakTier === 2 ? 6.0 : wheelieNextRewardSec + 3.0;
        B.nitrous = Math.min(100, (B.nitrous ?? 100) + 15);
        const bonusCoins = Math.min(60, 12 + wheelieStreakTier * 8);
        emit('wheelieStreak', {
          tier: wheelieStreakTier,
          durationSec: Number(wheelieStreakSec.toFixed(1)),
          bonusCoins,
          speedKmh: Math.round(Math.abs(B.speed) * 3.6),
        });
      }
    } else if (wk < 0.25 || !B.grounded || B.speed < 2.2) {
      wheelieStreakSec = 0;
      wheelieStreakTier = 0;
      wheelieNextRewardSec = 1.8;
    }

    // 速度-最大舵角曲线 + 跟手微调曲线 + 干脆阻尼 + 侧向抓地力限幅
    B.steerHold = advanceSteerHold(B.steerHold, steerIn, subDt, v, h);
    const shaped = shapeSteerInput(B.steerHold, h);
    const uSpd = THREE.MathUtils.clamp(v / h.steerSpeedRef, 0, 1);
    const steerMax =
      (h.steerMaxHigh + (h.steerMaxLow - h.steerMaxHigh) * Math.pow(1 - uSpd, h.steerSpeedExp)) *
      (1 - 0.72 * Math.min(1, wk));
    const targetSteer = shaped * steerMax;
    const isCounter = steerIn !== 0 && Math.abs(B.steer) > 0.005 && Math.sign(steerIn) !== Math.sign(B.steer);
    const kSteer = steerIn === 0 ? h.kSteerReturn : isCounter ? h.kSteerCounter : h.kSteerNormal;
    B.steer += (targetSteer - B.steer) * damp(kSteer, subDt);

    const bd = getActiveBikeDims();
    const rideUpdraft = !indoorLocked && !crashLaunch && updraftSampler ? updraftSampler(B.x, B.y, B.z) : null;
    const rideInVortex = Boolean(rideUpdraft && rideUpdraft.active);
    const maxYaw = h.maxLatAccel / Math.max(v, h.minYawSpeed);
    const rawYaw =
      rideInVortex && v < 2.0
        ? steerIn * 1.45
        : (B.speed / Math.max(0.75, bd.wheelBase)) * Math.tan(B.steer);
    const yawRate = THREE.MathUtils.clamp(rawYaw, -maxYaw, maxYaw);
    const prevHeading = B.heading;
    B.heading += yawRate * subDt;

    let tx = B.x + Math.sin(B.heading) * B.speed * subDt;
    let tz = B.z + Math.cos(B.heading) * B.speed * subDt;
    if (rideInVortex && !throttle && !brake && v < 1.2) {
      tx += (Number(rideUpdraft.radialPullX) || 0) * subDt;
      tz += (Number(rideUpdraft.radialPullZ) || 0) * subDt;
    }
    const want = Math.hypot(tx - B.x, tz - B.z);
    const { x: nx, y: groundY, z: nz, blocked } = moveBike(B, bd, prevHeading, tx, tz);
    const got = Math.hypot(nx - B.x, nz - B.z);
    if (blocked && want > 1e-4) {
      const fxH = Math.sin(B.heading);
      const fzH = Math.cos(B.heading);
      const fwdProgress = (nx - B.x) * fxH + (nz - B.z) * fzH;
      const latSlide = Math.abs((nx - B.x) * fzH - (nz - B.z) * fxH);
      const launchThreshold = Math.max(4.4, h.maxSpeed * 0.72);
      const isCurbStepUp = Math.abs(groundY - B.y) > 0.12 && fwdProgress >= 0.15 * want;
      const impactSpeed = Math.max(preSpeed, bikeImpactCarryTimer > 0 ? bikeImpactCarrySpeed : 0);
      const hitKeepClearZone = venueProtectionRegistry?.findBlockingZoneForOBB?.(
        tx,
        tz,
        bd.halfW + 0.16,
        bd.halfL + 0.16,
        B.heading,
        B.y
      );
      if (hitKeepClearZone) {
        maybeEmitKeepClearToast(hitKeepClearZone);
      }
      const hardHeadOn =
        !hitKeepClearZone &&
        B.grounded &&
        !crashLaunch &&
        crashCooldown <= 0 &&
        preSpeed > 0 &&
        impactSpeed >= launchThreshold &&
        fwdProgress < 0.28 * want &&
        latSlide < 0.55 * want &&
        !isCurbStepUp;

      if (hardHeadOn) {
        // 确保车体留在碰撞前/安全外侧，绝不嵌进墙内
        B.x = nx;
        B.z = nz;
        if (Number.isFinite(groundY) && Math.abs(groundY - B.y) <= 0.55) B.y = groundY;
        bikeImpactCarrySpeed = 0;
        bikeImpactCarryTimer = 0;
        triggerBikeCrashLaunch(impactSpeed, B.heading);
        return 'crashed';
      }

      // 短轴距两轮车首帧贴墙缓冲：若本微步已触墙减速（非爬坡、非擦墙滑行），将撞前速度暂留 0.09s，
      // 防止首步 fwdProgress 恰在 0.28..0.95*want 被扣速至阈值以下导致下一步贴死墙面不触发撞飞
      if (
        B.grounded &&
        !crashLaunch &&
        crashCooldown <= 0 &&
        preSpeed >= launchThreshold &&
        fwdProgress < 0.96 * want &&
        latSlide < 0.55 * want &&
        !isCurbStepUp
      ) {
        bikeImpactCarrySpeed = Math.max(bikeImpactCarrySpeed, preSpeed);
        bikeImpactCarryTimer = 0.09;
      } else if (latSlide >= 0.55 * want || isCurbStepUp) {
        bikeImpactCarrySpeed = 0;
        bikeImpactCarryTimer = 0;
      }

      const ratio = got / want;
      if (ratio < 0.5 && Math.abs(B.speed) > 2.2) {
        const bumpInt = Math.min(1, Math.abs(B.speed) / 14);
        getSound()?.playVehicleBump?.(bumpInt);
        emitVehicleBump(bumpInt, 'ride');
      }
      B.speed *= THREE.MathUtils.clamp(ratio, 0.25, 0.94);
    } else if (!blocked) {
      bikeImpactCarrySpeed = 0;
      bikeImpactCarryTimer = 0;
    }
    B.x = nx;
    B.z = nz;
    if (rideInVortex) {
      B.grounded = false;
      antiGravActive = true;
      antiGravSafeFallTimer = 14.0;
      antiGravLastCenter = { x: rideUpdraft.centerX, z: rideUpdraft.centerZ };
      const targetY =
        canDrive && keys.has('Space')
          ? rideUpdraft.maxY
          : canDrive && keys.has('KeyC')
            ? Math.max(rideUpdraft.baseY + 4, B.y - 16)
            : rideUpdraft.targetCruiseY + Math.sin(performance.now() * 0.0022) * 2.2;
      const desiredVelY = THREE.MathUtils.clamp((targetY - B.y) * 0.65, -8.5, 19.5);
      B.velY += (desiredVelY - B.velY) * Math.min(1, subDt * 4.5);
      B.y += B.velY * subDt;
      if (B.y < groundY) {
        B.y = groundY;
        if (B.velY < 0) B.velY = 0;
      }
    } else {
      antiGravActive = false;
      if (B.grounded) {
        antiGravSafeFallTimer = 0;
        if (groundY < B.y - 0.6) {
          B.grounded = false;
          B.velY = 0;
        } else if (Math.abs(groundY - B.y) < 0.35) {
          // 上下坡微起伏对称柔和阻尼，彻底消除路面三角接缝垂直抖动
          B.y += (groundY - B.y) * damp(24, subDt);
        } else {
          B.y += (groundY - B.y) * damp(22, subDt);
        }
      }
      if (!B.grounded) {
        if (antiGravSafeFallTimer > 0) {
          antiGravSafeFallTimer = Math.max(0, antiGravSafeFallTimer - subDt);
          B.velY -= GRAVITY * 0.34 * subDt;
          if (B.velY < -8.0) B.velY = -8.0;
        } else {
          B.velY -= GRAVITY * subDt;
        }
        B.y += B.velY * subDt;
        if (B.y <= groundY && B.velY <= 0) {
          B.y = groundY;
          B.velY = 0;
          B.grounded = true;
          antiGravSafeFallTimer = 0;
        }
      }
    }

    const leanGain = Number.isFinite(h.leanGain) ? h.leanGain : 1.25;
    const leanMax = Number.isFinite(h.leanMax) ? h.leanMax : 0.45;
    const leanT = THREE.MathUtils.clamp(-B.steer * Math.min(1, v / 5.5) * leanGain, -leanMax, leanMax);
    B.lean += (leanT - B.lean) * damp(6.0, subDt);
    B.wheelRot += (B.speed * subDt) / Math.max(0.14, bd.wheelR);
  }

  function updateRide(dt) {
    const h = bikeHandling;
    const canDrive = activeSeatIndex === 0;
    const throttle = canDrive && (keys.has('KeyW') || keys.has('ArrowUp'));
    const brake = canDrive && (keys.has('KeyS') || keys.has('ArrowDown'));
    const shiftHeld = canDrive && (keys.has('ShiftLeft') || keys.has('ShiftRight'));
    const canNitro = shiftHeld && throttle && B.speed > 1.5 && ((B.nitrousActive && B.nitrous > 0.2) || B.nitrous >= 8);
    B.nitrousActive = Boolean(canNitro);
    if (B.nitrousActive) {
      B.nitrous = Math.max(0, B.nitrous - 22 * dt);
      if (B.nitrous <= 0.1) B.nitrousActive = false;
    } else if (Math.abs(B.speed) > 2.5) {
      B.nitrous = Math.min(100, B.nitrous + 4.5 * dt);
    }
    const boost = shiftHeld;
    const kbSteer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
    const steerIn = canDrive
      ? THREE.MathUtils.clamp(kbSteer !== 0 ? kbSteer : touchSteer.active ? touchSteer.value : 0, -1, 1)
      : 0;
    const maxV = (boost ? h.boostSpeed : h.maxSpeed) + (B.nitrousActive ? 2.6 : 0);

    const steps = Math.min(3, Math.max(1, Math.ceil(dt / (1 / 60))));
    const subDt = dt / steps;
    for (let s = 0; s < steps; s++) {
      if (stepRide(subDt, canDrive, throttle, brake, boost, steerIn, maxV) === 'crashed') {
        B.nitrousActive = false;
        wheelieStreakSec = 0;
        wheelieStreakTier = 0;
        wheelieNextRewardSec = 1.8;
        return true;
      }
    }

    // 城市车流极限擦身连击（两轮高速穿行自动充氮气并触发连击奖励）
    sampleVehicleNearMiss(dt, B.x, B.z, Math.abs(B.speed), B.heading, B);

    const v = Math.abs(B.speed);
    if (v > 1.5 && performance.now() - lastMouseT > 550) {
      let d = B.heading - camYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const followK = view === 'first' ? h.camFirstPersonFollowRate : h.camFollowRate;
      camYaw += d * damp(followK, dt);
      if (view !== 'first') camPitch += (0.18 - camPitch) * damp(1.8, dt);
    }

    pos.set(B.x, B.y, B.z);
    return false;
  }

  function syncBike(dt = 0) {
    if (!bike) return;
    for (const veh of Object.values(twoWheelers)) {
      if (veh !== bike && veh?.group) veh.group.visible = false;
    }
    bike.group.position.set(B.x, B.y, B.z);
    bike.group.rotation.y = B.heading;
    const dims = isMotocompoActive() ? MOTOCOMPO_DIMS : bike.dims || bike.DIMS || NINEBOT_DIMS;
    syncVehicleGroundContact(bike, dims, B, true);
    const parked = mode !== 'ride';
    let targetLean = parked ? 0.07 : B.lean;
    const targetWheelie = parked ? 0 : B.wheelie;
    if (parked) {
      B.braking = false;
      if (B.tippedOver) {
        if (!pickupBike) {
          const stepDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.05);
          const goalTip = (B.tipDir >= 0 ? 1 : -1) * 1.18;
          if (stepDt > 0) {
            B.tipVel += ((goalTip - B.tipAngle) * 28 - B.tipVel * 6.5) * stepDt;
            B.tipAngle = THREE.MathUtils.clamp(B.tipAngle + B.tipVel * stepDt, -1.32, 1.32);
          }
        }
        targetLean = B.tipAngle;
      }
    }
    const kickstandVisible = parked && (!B.tippedOver || Boolean(pickupBike?.kickstandDown));
    if (bike.parts?.lean) bike.parts.lean.rotation.z = targetLean;
    if (bike.parts?.pitch) bike.parts.pitch.rotation.x = -targetWheelie;
    if (bike.parts?.frontFork) bike.parts.frontFork.rotation.y = B.steer;
    if (bike.parts?.frontWheel) bike.parts.frontWheel.rotation.x = B.wheelRot;
    if (bike.parts?.rearWheel) bike.parts.rearWheel.rotation.x = B.wheelRot;
    if (bike.parts?.kickstand) bike.parts.kickstand.visible = kickstandVisible;
    const { isNight, nightFactor } = getNightState();
    if (typeof bike.update === 'function') {
      bike.update(dt, {
        parked: kickstandVisible,
        speed: parked ? 0 : B.speed,
        steer: B.steer,
        lean: targetLean,
        wheelie: targetWheelie,
        wheelRot: B.wheelRot,
        headlightsOn: B.headlightsOn,
        braking: B.braking,
        hazardsOn: B.hazardsOn,
        isNight,
      });
    } else {
      bike.updateLights?.(dt, {
        headlightsOn: B.headlightsOn,
        braking: B.braking,
        hazardsOn: B.hazardsOn,
        isNight,
      });
    }
    syncSharedHeadSpot();
    updateVehicleMods3D(bike, dt, {
      isNight,
      nightFactor,
      speed: parked ? 0 : Math.abs(B.speed),
    });
    syncVehicleColliders();
  }

  // ---------- 驾驶物理 + 漂移 + 真实 OBB 多点车体包络碰撞 + 四轮贴地 ----------
  let driveFrameSlideBudget = 0;

  function countCarHullBlocks(dims, cx, cy, cz, yaw, { checkLedges = true } = {}) {
    const halfW = (Number(dims.width) || 1.72) * 0.48;
    const halfL = (Number(dims.length) || 4.15) * 0.48;
    const bodyH = getCarBodyHeight(dims);
    const pR = Math.min(0.42, Math.max(0.24, halfW * 0.45));
    const iw = Math.max(0.15, halfW - pR);
    const il = Math.max(0.25, halfL - pR);

    // 数学严格等价的外接圆粗筛：所有 6/8 车体采样点+半径均严格位于 (cx, cz, outerR) 圆内；
    // 开阔路段外接圆无碰撞体时 1 次查询跳过 24~32 次冗余 OBB 探测，贴墙/进建筑/近水则执行 100% 精确多点 OBB 校验！
    const outerR = Math.hypot(iw, il) + pR + 0.06;
    const needObs = Boolean(obstacleGrid && obstacleGrid.blockedAt(cx, cz, outerR, cy + 0.38, cy + bodyH));
    const needBldg = Boolean(
      collision &&
      typeof collision.isPointInsideAnyBuilding === 'function' &&
      cy <= groundAt(cx, cz) + 2.6 &&
      collision.isPointInsideAnyBuilding(cx, cz, outerR)
    );
    const needWall = Boolean(
      collision &&
      typeof collision.isPointBlockedByWallSegs === 'function' &&
      collision.isPointBlockedByWallSegs(cx, cz, outerR, cy)
    );
    const needDyn = Boolean(
      collision &&
      typeof collision.isDynamicBlocked === 'function' &&
      collision.isDynamicBlocked(cx, cz, outerR, cy, cy + bodyH, CAR_HULL_DYN_OPTS)
    );
    if (!needObs && !needBldg && !needWall && !needDyn) {
      if (!collision || typeof collision.sampleWalkableY !== 'function') return 0;
      const centerSurf = collision.sampleWalkableY(cx, cz, cy, _carHullWalkOpts);
      const waterFloor = Number.isFinite(mapCtx?.waterY) ? mapCtx.waterY : -5.0;
      if (
        centerSurf &&
        !centerSurf.inWaterBlocked &&
        centerSurf.surfaceType === 'terrain' &&
        Math.abs(centerSurf.y - cy) < 0.25 &&
        centerSurf.y > waterFloor + 2.6 &&
        !(typeof mapCtx?.isInRiver === 'function' && mapCtx.isInRiver(cx, cz))
      ) {
        return 0;
      }
    }

    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // 复用模块级平铺点缓冲（零数组 GC 分配，完整保留全部 6/8 点 OBB 车体包络检测）
    _carHullPts[0] = 0;   _carHullPts[1] = il;
    _carHullPts[2] = iw;  _carHullPts[3] = il;
    _carHullPts[4] = -iw; _carHullPts[5] = il;
    _carHullPts[6] = 0;   _carHullPts[7] = -il;
    _carHullPts[8] = iw;  _carHullPts[9] = -il;
    _carHullPts[10] = -iw; _carHullPts[11] = -il;
    let ptCount = 6;
    if (halfL > 1.8) {
      _carHullPts[12] = iw;  _carHullPts[13] = 0;
      _carHullPts[14] = -iw; _carHullPts[15] = 0;
      ptCount = 8;
    }
    let blockedCount = 0;
    for (let i = 0; i < ptCount; i++) {
      const lx = _carHullPts[i * 2];
      const lz = _carHullPts[i * 2 + 1];
      const px = cx + lx * cos + lz * sin;
      const pz = cz - lx * sin + lz * cos;
      let hit = false;
      if (needObs && obstacleGrid.blockedAt(px, pz, pR, cy + 0.38, cy + bodyH)) {
        hit = true;
      } else if (collision) {
        if (needBldg && cy <= groundAt(px, pz) + 2.6) {
          if (collision.isPointInsideAnyBuilding(px, pz, pR)) hit = true;
        }
        if (!hit && needWall) {
          if (collision.isPointBlockedByWallSegs(px, pz, pR, cy)) hit = true;
        }
        if (!hit && needDyn) {
          if (collision.isDynamicBlocked(px, pz, pR, cy, cy + bodyH, CAR_HULL_DYN_OPTS)) hit = true;
        }
        if (!hit && typeof collision.sampleWalkableY === 'function') {
          const s = collision.sampleWalkableY(px, pz, cy, _carHullWalkOpts);
          if (!s || s.inWaterBlocked || (checkLedges && C.grounded && s.y < cy - LEDGE_DROP)) hit = true;
        }
      }
      if (hit) blockedCount++;
    }
    return blockedCount;
  }

  function isCarBumperBlocked(cx, cy, cz, heading, dirSign) {
    const dims = getActiveCarDims();
    const yaw = heading + (mode === 'drive' ? C.driftSlip : 0);
    return countCarHullBlocks(dims, cx, cy, cz, yaw, { checkLedges: true }) > 0;
  }

  function stepDrive(subDt, canDrive, throttle, brake, boost, handbrake, steerIn, maxV) {
    const h = carHandling;
    C.braking = false;
    C.reversing = false;

    if (C.driftBoostTimer > 0) C.driftBoostTimer = Math.max(0, C.driftBoostTimer - subDt);
    const nitrousBonusV = C.nitrousActive ? 4.2 : 0;
    const effMaxV = maxV + (C.driftBoostTimer > 0 ? 2.4 : 0) + nitrousBonusV;

    // 1. 纵向动力（解耦 W 油门与 Space 手刹；深漂入发卡弯自动温和控速到最佳贴弯甜区，出弯小喷/氮气冲刺强力弹射！）
    if (throttle && C.speed >= -0.25) {
      const accelMul = (boost ? h.boostAccelMul : 1.0) * (C.driftBoostTimer > 0 ? 1.28 : 1.0) * (C.nitrousActive ? 1.32 : 1.0);
      C.speed = Math.min(effMaxV, C.speed + h.accel * accelMul * subDt * (1 - Math.max(0, C.speed) / (effMaxV * 1.18)));
      if (handbrake && h.canDrift && C.speed > 4.0) {
        // 深角发卡弯（> 26° 且超 56 km/h）柔和减速进甜区，避免高速硬推头撞外墙
        const deepHairpinScrub =
          Math.abs(C.driftSlip) > 0.45 && C.speed > 15.5 ? (C.speed - 15.5) * 0.48 : 0;
        C.speed = Math.max(4.0, C.speed - (h.driftHandbrakeThrottleDrag + deepHairpinScrub) * subDt);
      } else if (C.drifting && C.speed > 5.0) {
        C.speed = Math.max(5.0, C.speed - Math.abs(C.driftSlip) * 0.55 * subDt);
      }
    } else if (brake) {
      if (C.speed > 0.35) {
        C.braking = true;
        C.speed = Math.max(0, C.speed - h.brake * subDt);
      } else {
        C.reversing = true;
        C.speed = Math.max(h.reverseSpeed, C.speed - h.reverseAccel * subDt);
      }
    } else if (handbrake) {
      C.braking = Math.abs(C.speed) > 0.3;
      const hbDecel = h.brake * (C.drifting ? 0.55 : h.driftHandbrakeBrakeMul) * subDt;
      C.speed = Math.abs(C.speed) <= hbDecel ? 0 : C.speed - Math.sign(C.speed) * hbDecel;
    } else {
      const drag = (h.coastDrag + Math.abs(C.speed) * h.speedDrag) * subDt;
      C.speed = Math.abs(C.speed) <= drag ? 0 : C.speed - Math.sign(C.speed) * drag;
    }
    if (C.speed > effMaxV) C.speed = Math.max(effMaxV, C.speed - h.brake * 0.35 * subDt);
    if (C.speed < -0.15) C.reversing = true;

    const v = Math.abs(C.speed);
    const wasDrifting = C.drifting;

    const dims = getActiveCarDims();
    const grip = weatherGrip;
    const effDriftInitSpeed = h.driftInitSpeed * (0.85 + 0.15 * grip);

    // 2. 终极调教·QQ飞车×头文字D 黄金漂移模型：
    //    - 按住 Space + A/D：按时长线性建角（点漂 10° / 中弯 30° / 发卡弯 54°），按住 Space 换方向丝滑过零连漂 S 弯！
    //    - 松开 Space 按同向：稳住并微调当前贴弯角；
    //    - 松开 Space 按反向（拉车头）：干脆回正归零并「锁停出漂 + 触发小喷」，绝不误甩去反方向撞墙！
    const rateBuild = h.driftRateBuild ?? 1.18;
    const rateSustain = h.driftRateSustain ?? 0.38;
    const rateCounter = h.driftRateCounter ?? 2.55;
    const rateReturn = h.driftRateReturn ?? 0.52;
    const speedScale = THREE.MathUtils.clamp(v / 7.0, 0.42, 1.0);
    let snappedExitByCounter = false;

    if (!h.canDrift || !canDrive || !C.grounded || C.speed < 0) {
      C.drifting = false;
      C.driftDir = 0;
      C.driftTime = 0;
      C.driftOppHold = 0;
      const decay = Math.min(Math.abs(C.driftSlip), 3.6 * subDt);
      C.driftSlip -= Math.sign(C.driftSlip) * decay;
      if (Math.abs(C.driftSlip) < 0.004) C.driftSlip = 0;
    } else {
      // 起漂：按下 Space + A/D 且车速达标时零延迟起漂（从 0° 线性增长）
      if (!C.drifting && handbrake && C.speed > effDriftInitSpeed && Math.abs(steerIn) > 0.05) {
        C.drifting = true;
        C.driftDir = Math.sign(steerIn);
        C.driftTime = 0;
        C.driftOppHold = 0;
      }

      if (C.drifting) {
        C.driftTime += subDt;
        const slipSign = Math.abs(C.driftSlip) > 0.015 ? Math.sign(C.driftSlip) : C.driftDir;
        const relSteer = steerIn * slipSign;

        if (Math.abs(steerIn) > 0.05) {
          if (handbrake) {
            // 按住 Space + A/D：同向线性加深至 54°，反向（S弯主动换边）以流畅速率过零切入另一侧漂移！
            const rate = relSteer < 0 ? rateCounter * 1.15 : rateBuild;
            const prevSign = Math.sign(C.driftSlip);
            C.driftSlip += steerIn * rate * speedScale * subDt;
            if (prevSign !== 0 && Math.sign(C.driftSlip) === Math.sign(steerIn) && Math.abs(C.driftSlip) > 0.02) {
              C.driftDir = Math.sign(steerIn);
            }
          } else if (throttle && C.speed > h.driftMinSpeed) {
            if (relSteer > 0) {
              // 松开 Space 按住同向：稳稳锁住并微调贴弯角（角度尚浅时略快，深角时细腻可控）
              const curRate = Math.abs(C.driftSlip) < 0.48 ? rateBuild * 0.62 : rateSustain;
              C.driftSlip += steerIn * curRate * speedScale * subDt;
            } else {
              // 松开 Space 按反向（经典「拉车头」出弯）：干脆拉向 0° 并在归零瞬间锁停出漂触发小喷，绝不误甩到另一边！
              const prevSign = Math.sign(C.driftSlip);
              const nextSlip = C.driftSlip + steerIn * rateCounter * speedScale * subDt;
              if (prevSign === 0 || Math.sign(nextSlip) !== prevSign || Math.abs(nextSlip) <= h.driftExitSlip) {
                C.driftSlip = 0;
                snappedExitByCounter = true;
              } else {
                C.driftSlip = nextSlip;
              }
            }
          } else {
            const decay = Math.min(Math.abs(C.driftSlip), rateReturn * 2.4 * subDt);
            C.driftSlip -= Math.sign(C.driftSlip) * decay;
          }
        } else {
          // 双方向键都松开：自然滑行并柔顺回正（给足手部衔接节奏）
          const decayRate = handbrake ? rateReturn * 0.42 : throttle ? rateReturn : rateReturn * 2.1;
          const decay = Math.min(Math.abs(C.driftSlip), decayRate * subDt);
          C.driftSlip -= Math.sign(C.driftSlip) * decay;
        }

        C.driftSlip = THREE.MathUtils.clamp(C.driftSlip, -h.driftMaxSlip, h.driftMaxSlip);
        if (Math.abs(C.driftSlip) >= 0.02) {
          C.driftDir = Math.sign(C.driftSlip);
        }

        // 出漂条件：
        // 1) 拉车头归零（snappedExitByCounter）立即干脆出漂并触发小喷！
        // 2) 松开手刹 +（车速过低 或 自然回正至 <= driftExitSlip 且未同向续漂）
        const holdingSameWithThrottle = throttle && relSteer > 0.05 && C.speed > h.driftMinSpeed;
        if (
          snappedExitByCounter ||
          (!handbrake &&
            (C.speed <= h.driftMinSpeed || (!holdingSameWithThrottle && Math.abs(C.driftSlip) <= h.driftExitSlip)))
        ) {
          C.drifting = false;
          C.driftDir = 0;
          C.driftOppHold = 0;
          if (Math.abs(C.driftSlip) <= h.driftExitSlip || snappedExitByCounter) C.driftSlip = 0;
        }
      } else {
        const decay = Math.min(Math.abs(C.driftSlip), 3.4 * subDt);
        C.driftSlip -= Math.sign(C.driftSlip) * decay;
        if (Math.abs(C.driftSlip) < 0.004) C.driftSlip = 0;
      }
    }

    // 3. 消除三层延迟的跟手转向 + 贴弯发卡弯无阉割角速度（R ≈ 7.5~11m 丝滑咬内弯！）
    C.steerHold = advanceSteerHold(C.steerHold, steerIn, subDt, v, h);
    const shaped = shapeSteerInput(C.steerHold, h);
    const uSpd = THREE.MathUtils.clamp(v / h.steerSpeedRef, 0, 1);
    const steerMax =
      (h.steerMaxHigh + (h.steerMaxLow - h.steerMaxHigh) * Math.pow(1 - uSpd, h.steerSpeedExp)) *
      (C.drifting ? h.driftSteerMul : 1.0);
    const targetSteer = shaped * steerMax;
    const isCounter = steerIn !== 0 && Math.abs(C.steer) > 0.005 && Math.sign(steerIn) !== Math.sign(C.steer);
    const kSteer =
      steerIn === 0 ? h.kSteerReturn : isCounter ? h.kSteerCounter : C.drifting ? h.kSteerDrift : h.kSteerNormal;
    C.steer += (targetSteer - C.steer) * damp(kSteer, subDt);

    const maxLatAccel = (C.drifting ? h.driftMaxLatAccel : h.maxLatAccel) * grip;
    const maxYaw = maxLatAccel / Math.max(v, h.minYawSpeed);
    let rawYaw = (C.speed / dims.wheelBase) * Math.tan(C.steer);
    if (C.drifting) {
      // 核心黄金过弯公式：
      // - 漂移角 slipNorm 驱动主体弯道弧线（最大 2.25 rad/s，发卡弯一把紧贴内侧排水沟！）
      // - 手指实时按 A/D 精细微调弯道半径：同向紧贴内弯、松键稳定滑弧、反向柔和外扩拉直出弯
      const slipNorm = C.driftSlip / Math.max(0.15, h.driftMaxSlip); // [-1, +1]
      const spdK = Math.min(1, v / 6.5);
      const slipArcYaw = slipNorm * (handbrake ? 2.25 : 1.85) * spdK;
      const steerAddYaw = shaped * (handbrake ? 0.72 : 0.58) * spdK;
      rawYaw = slipArcYaw + steerAddYaw;
    }
    const yawRate = THREE.MathUtils.clamp(rawYaw, -maxYaw, maxYaw);
    const signedLatAccel = yawRate * C.speed;
    lastCarLatG = Math.abs(signedLatAccel) + Math.abs(C.driftSlip) * v * 0.45;
    const previousHeading = C.heading;
    C.heading += yawRate * subDt;

    // 4. 过弯/漂移车身外倾（Body Roll：外侧压低 3°–5.5°）
    const targetBodyRoll = THREE.MathUtils.clamp(
      signedLatAccel * h.bodyRollLatGain + C.driftSlip * h.bodyRollSlipGain,
      -h.bodyRollMax,
      h.bodyRollMax
    );
    C.bodyRoll += (targetBodyRoll - C.bodyRoll) * damp(10, subDt);
    C.roll = C.terrainRoll + C.bodyRoll;

    // C.heading 为车辆真实行驶轨迹角；C.driftSlip 仅叠加于车身视觉朝向（visualHeading = C.heading + C.driftSlip），
    // 彻底杜绝起漂/出漂瞬间“车子往反方向横拉”的错位感：按 A+Space 轨迹立刻左切，同时车尾顺势向右甩出拉胎烟！
    const moveHeading = C.heading;

    const tx = C.x + Math.sin(moveHeading) * C.speed * subDt;
    const tz = C.z + Math.cos(moveHeading) * C.speed * subDt;
    const want = Math.hypot(tx - C.x, tz - C.z);
    const carBodyH = getCarBodyHeight(dims);
    const driveMoveOpt = {
      bodyH: carBodyH,
      guard: C.grounded,
      isVehicle: true,
      ignoreDynamicIds: CAR_DYN_IGNORE,
      ignoreDynamicTag: 'npc',
    };
    const stepH = C.grounded ? 0.5 : 0.25;
    const res = move(C.x, C.y, C.z, tx, tz, dims.radius, stepH, driveMoveOpt);

    let nx = res.x;
    let nz = res.z;
    let groundY = res.y;
    let blocked = res.blocked;
    let hitGuardrail = Boolean(res.hitGuardrail);
    const visualYaw = C.heading + C.driftSlip;
    // 真实多点 OBB 车体包络校验（覆盖四角+中侧+前后，含漂移视觉偏航角，无重叠放行漏洞）
    if (want > 1e-4 && dims.clearanceSections) {
      const nextBlocked = truckEnvelopeBlocked(dims, nx, groundY, nz, C.heading, { checkLedges: C.grounded, checkWater: true });
      if (nextBlocked) {
        const prevBlocked = truckEnvelopeBlocked(dims, C.x, C.y, C.z, previousHeading, { checkLedges: false, checkWater: true });
        // 尝试沿切向滑行，避免一帧骤停
        let slid = null;
        for (const [sx, sz] of [[tx, C.z], [C.x, tz]]) {
          const sr = move(C.x, C.y, C.z, sx, sz, dims.radius, stepH, driveMoveOpt);
          if (Math.hypot(sr.x - C.x, sr.z - C.z) > 1e-4 && !truckEnvelopeBlocked(dims, sr.x, sr.y, sr.z, C.heading, { checkLedges: C.grounded, checkWater: true })) {
            slid = sr;
            break;
          }
        }
        if (slid) {
          nx = slid.x;
          nz = slid.z;
          groundY = slid.y;
          blocked = true;
        } else {
          if (!prevBlocked) C.heading = previousHeading;
          nx = C.x;
          nz = C.z;
          groundY = C.y;
          blocked = true;
        }
      }
    } else if (want > 1e-4) {
      const nextBlocks = countCarHullBlocks(dims, nx, groundY, nz, visualYaw, { checkLedges: C.grounded });
      if (nextBlocks > 0) {
        const prevBlocks = countCarHullBlocks(dims, C.x, C.y, C.z, previousHeading + C.driftSlip, { checkLedges: C.grounded });
        // 仅当目标比起点更少碰撞（明确退出贴墙状态）时放行，绝不因起点擦边而关闭碰撞穿墙
        if (!(prevBlocks > 0 && nextBlocks < prevBlocks)) {
          let bestSlide = null;
          let bestProg = -Infinity;
          if (driveFrameSlideBudget > 0) {
            driveFrameSlideBudget--;
            const slideCands = [
              [tx, C.z],
              [C.x, tz],
            ];
            const dxM = tx - C.x;
            const dzM = tz - C.z;
            const dM = Math.hypot(dxM, dzM);
            if (dM > 1e-4) {
              const ux = dxM / dM;
              const uz = dzM / dM;
              for (const ang of [Math.PI / 4, -Math.PI / 4]) {
                const ca = Math.cos(ang);
                const sa = Math.sin(ang);
                const rx = ux * ca - uz * sa;
                const rz = ux * sa + uz * ca;
                slideCands.push([C.x + rx * dM * ca, C.z + rz * dM * ca]);
              }
            }
            for (let i = 0; i < slideCands.length; i++) {
              const sr = move(C.x, C.y, C.z, slideCands[i][0], slideCands[i][1], dims.radius, stepH, driveMoveOpt);
              hitGuardrail = hitGuardrail || Boolean(sr.hitGuardrail);
              const mx = sr.x - C.x;
              const mz = sr.z - C.z;
              if (Math.hypot(mx, mz) <= 1e-4) continue;
              const sBlocks = countCarHullBlocks(dims, sr.x, sr.y, sr.z, visualYaw, { checkLedges: C.grounded });
              if (sBlocks === 0 || (prevBlocks > 0 && sBlocks < prevBlocks)) {
                const prog = dM > 1e-4 ? (mx * dxM + mz * dzM) / dM : Math.hypot(mx, mz);
                if (prog > bestProg) {
                  bestProg = prog;
                  bestSlide = sr;
                  // 命中顺畅切向滑移（>45% 期望位移且 0 阻塞）立即止步，削减高速擦墙最坏耗时
                  if (sBlocks === 0 && dM > 1e-4 && prog > dM * 0.45) break;
                }
              }
            }
          }
          if (bestSlide) {
            nx = bestSlide.x;
            nz = bestSlide.z;
            groundY = bestSlide.y;
            blocked = true;
          } else {
            if (prevBlocks === 0) C.heading = previousHeading;
            nx = C.x;
            nz = C.z;
            groundY = C.y;
            blocked = true;
          }
        }
      }
    }

    const got = Math.hypot(nx - C.x, nz - C.z);
    if (hitGuardrail && Math.abs(C.speed) > 1.2) {
      C.speed *= 0.90;
      const now = performance.now();
      if (now - lastGuardrailEmitT > 280) {
        lastGuardrailEmitT = now;
        emit('guardrailHit', { speed: Math.abs(C.speed) });
      }
    }
    if (blocked && want > 1e-4) {
      const hitKeepClearZone = venueProtectionRegistry?.findBlockingZoneForOBB?.(
        tx,
        tz,
        (Number(dims.width) || 1.72) * 0.5 + 0.16,
        (Number(dims.length) || 4.15) * 0.5 + 0.16,
        visualYaw,
        C.y
      );
      if (hitKeepClearZone) {
        maybeEmitKeepClearToast(hitKeepClearZone);
      }
      const ratio = got / want;
      if (ratio < 0.52 && Math.abs(C.speed) > 2.6) {
        const bumpInt = Math.min(1, Math.abs(C.speed) / 16);
        getSound()?.playVehicleBump?.(bumpInt);
        emitVehicleBump(bumpInt, 'drive');
      }
      // 擦边滑行平缓掉速，仅真正正面顶死墙体时较快减速
      const decelRate = ratio < 0.12 ? 9.5 : 3.0;
      const keep = Math.exp(-decelRate * subDt) * THREE.MathUtils.clamp(0.55 + ratio * 0.45, 0.55, 0.98);
      C.speed *= keep;
    }

    // 漂移持续充能氮气槽（横滑角越大充能越快）
    if (C.drifting && Math.abs(C.speed) > 4.5 && !blocked) {
      const slipRatio = Math.min(1, Math.abs(C.driftSlip) / Math.max(0.18, h.driftMaxSlip || 0.72));
      C.nitrous = Math.min(100, (C.nitrous ?? 100) + (20 + 18 * slipRatio) * subDt);
    }

    // 顺滑出弯回正触发「小喷」强劲弹射（配视野脉冲 + 速度线 + 瞬充氮气，爽感拉满！）
    if (wasDrifting && !C.drifting) {
      if (!blocked && C.driftTime >= 0.30 && throttle && C.speed > h.driftMinSpeed && h.driftExitBoost > 0) {
        C.driftBoostTimer = 0.65;
        C.speed = Math.min(maxV + 2.4 + (C.nitrousActive ? 4.2 : 0), C.speed + h.driftExitBoost);
        C.nitrous = Math.min(100, (C.nitrous ?? 100) + 10);
        accelSurge = Math.max(accelSurge, 0.95);
      }
      C.driftTime = 0;
    }

    C.x = nx;
    C.z = nz;

    if (C.grounded) {
      if (groundY < C.y - 0.65) {
        C.grounded = false;
        C.velY = 0;
      } else if (Math.abs(groundY - C.y) < 0.35) {
        // 对称柔和指数阻尼，消除下坡微起伏与路面三角接缝垂直抖动
        C.y += (groundY - C.y) * damp(24, subDt);
      } else {
        C.y += (groundY - C.y) * damp(22, subDt);
      }
    }
    if (!C.grounded) {
      C.velY -= GRAVITY * subDt;
      C.y += C.velY * subDt;
      if (C.y <= groundY && C.velY <= 0) {
        C.y = groundY;
        C.velY = 0;
        C.grounded = true;
      }
    }
  }

  function sampleVehicleNearMiss(dt, vx, vz, speedMps, heading, vehState) {
    if (nearMissComboTimer > 0) {
      nearMissComboTimer = Math.max(0, nearMissComboTimer - dt);
      if (nearMissComboTimer <= 0) nearMissCombo = 0;
    }
    if (nearMissCheckCooldown > 0) {
      nearMissCheckCooldown = Math.max(0, nearMissCheckCooldown - dt);
      return;
    }
    if (typeof trafficNearMissSampler !== 'function' || speedMps < 9.5 || indoorLocked) return;
    const res = trafficNearMissSampler(vx, vz, speedMps, heading);
    if (!res || !res.hit) return;
    nearMissCheckCooldown = 0.72;
    nearMissCombo = nearMissComboTimer > 0 ? Math.min(12, nearMissCombo + 1) : 1;
    nearMissComboTimer = 5.5;
    if (vehState) {
      vehState.nitrous = Math.min(100, (vehState.nitrous ?? 100) + 22);
    }
    accelSurge = Math.max(accelSurge, 0.72);
    const baseCoins = Number.isFinite(Number(res.bonusCoins)) && Number(res.bonusCoins) > 0 ? Number(res.bonusCoins) : 12;
    const bonusCoins = Math.round(baseCoins * (1 + Math.min(4, nearMissCombo - 1) * 0.25));
    emit('nearMiss', {
      combo: nearMissCombo,
      bonusCoins,
      nitrous: Math.round(vehState?.nitrous ?? 100),
      label: String(res.label || '极限擦身'),
      kind: String(res.kind || 'traffic'),
      dist: Number(res.dist) || 0,
      speedKmh: Math.round(speedMps * 3.6),
    });
  }

  function updateDrive(dt) {
    const h = carHandling;
    const canDrive = activeSeatIndex === 0 && !(getActiveCar()?.getDoorOpening?.() > 0);
    const throttle = canDrive && (keys.has('KeyW') || keys.has('ArrowUp'));
    const brake = canDrive && (keys.has('KeyS') || keys.has('ArrowDown'));
    const shiftHeld = canDrive && (keys.has('ShiftLeft') || keys.has('ShiftRight'));
    const canNitro = shiftHeld && throttle && C.speed > 2.0 && ((C.nitrousActive && C.nitrous > 0.2) || C.nitrous >= 8);
    C.nitrousActive = Boolean(canNitro);
    if (C.nitrousActive) {
      C.nitrous = Math.max(0, C.nitrous - 26 * dt);
      if (C.nitrous <= 0.1) C.nitrousActive = false;
    } else if (!C.drifting && Math.abs(C.speed) > 3.0) {
      C.nitrous = Math.min(100, C.nitrous + 4.5 * dt);
    }
    const boost = shiftHeld;
    const handbrake = canDrive && keys.has('Space');
    const kbSteer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
    const steerIn = canDrive
      ? THREE.MathUtils.clamp(kbSteer !== 0 ? kbSteer : touchSteer.active ? touchSteer.value : 0, -1, 1)
      : 0;
    const maxV = boost ? h.boostSpeed : h.maxSpeed;

    // 固定微步长（<=1/60s，最多 3 子步）积分，单帧最多执行 2 次滑墙回退以防高速擦墙 CPU 尖刺
    const steps = Math.min(3, Math.max(1, Math.ceil(dt / (1 / 60))));
    const subDt = dt / steps;
    driveFrameSlideBudget = 2;
    for (let s = 0; s < steps; s++) {
      stepDrive(subDt, canDrive, throttle, brake, boost, handbrake, steerIn, maxV);
    }

    // 城市车流极限擦身连击（四轮高速超车充氮气 + 连击加币）
    sampleVehicleNearMiss(dt, C.x, C.z, Math.abs(C.speed), C.heading, C);

    updateCarSlope(dt, false);

    // 4A-GE 高转 5 挡模拟转速比（供 HUD 转速条与车内发光表盘同步）
    const speedKmh = Math.abs(C.speed) * 3.6;
    if (speedKmh < 1) {
      C.rpmRatio = 0.12;
    } else {
      const norm = Math.min(1, speedKmh / 108);
      const gearWave = (norm * 4.2) % 1;
      C.rpmRatio = THREE.MathUtils.clamp(
        0.26 + gearWave * 0.56 + norm * 0.16 + (boost ? 0.08 : 0) + (C.nitrousActive ? 0.12 : 0) + (C.drifting ? 0.1 : 0),
        0.12,
        1
      );
    }

    // 懂漂移的驾车自动回正镜头：轨迹角为主 + 轻微偏向车头甩尾角，既看清出弯路线又能完整欣赏侧滑姿态
    const v = Math.abs(C.speed);
    if (v > 1.5 && performance.now() - lastMouseT > 550) {
      const visualHeading = C.heading + C.driftSlip;
      const targetYaw =
        view === 'first'
          ? visualHeading
          : Math.abs(C.driftSlip) > 0.02
            ? C.heading + C.driftSlip * h.camDriftSlipWeight
            : C.heading;
      let d = targetYaw - camYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const followK = view === 'first' ? h.camFirstPersonFollowRate : h.camFollowRate;
      camYaw += d * damp(followK, dt);
      if (view !== 'first') camPitch += (0.16 - camPitch) * damp(1.8, dt);
    }

    pos.set(C.x, C.y, C.z);
  }

  function updateWetTyres(dt, vehicle, motion, singleTrack) {
    const speed = motion.speed;
    if (
      weatherRainIntensity < 0.25 ||
      !motion.grounded ||
      speed < 6 ||
      engine.materials?.mode === 'clay' ||
      !vehicle?.group?.visible
    ) {
      driftSmoke.update(dt, engine.camera, { active: false });
      return;
    }
    const wheel = (singleTrack ? vehicle.parts?.rearWheel : vehicle.parts?.rearLeftWheel)?.position;
    const axle = wheel?.z ?? (singleTrack ? -0.405 : -1.17);
    driftSmoke.update(dt, engine.camera, {
      active: true,
      spray: true,
      speed,
      x: motion.x,
      y: motion.y,
      z: motion.z,
      heading: motion.heading,
      rearAxleZ: axle,
      halfTrack: singleTrack ? 0 : Math.abs(wheel?.x ?? 0.7),
      nightFactor: getNightState().nightFactor,
      intensity: Math.min(1, (speed - 4) / 17) * weatherRainIntensity,
    });
  }

  function updateDriftSmoke(dt) {
    const h = carHandling;
    const isCarActive = h.tireSmoke && C.deployed && mode === 'drive' && C.grounded;
    const spd = Math.abs(C.speed);
    const highLatOrBrake = spd > 8.5 && (lastCarLatG > 11.5 || (C.braking && spd > 10.5));
    const emit = isCarActive && ((C.drifting && spd > 4.5) || Math.abs(C.driftSlip) > 0.16 || highLatOrBrake);
    if (!emit) {
      updateWetTyres(dt, getActiveCar(), C, false);
      return;
    }
    const { nightFactor } = getNightState();
    const slipInt = Math.min(1, Math.abs(C.driftSlip) / Math.max(0.1, h.driftMaxSlip));
    const latInt = Math.min(1, Math.max(0, (lastCarLatG - 10) / 11));
    const intensity = Math.max(0.32, Math.min(1, Math.max(slipInt, latInt * 0.75)));
    driftSmoke.update(dt, engine.camera, {
      active: true,
      x: C.x,
      y: C.y,
      z: C.z,
      heading: C.heading + C.driftSlip,
      moveHeading: C.heading,
      speed: C.speed,
      intensity,
      rearAxleZ: getActiveCar()?.parts?.rearLeftWheel?.position.z ?? -1.17,
      halfTrack: getActiveCarDims().track * 0.5,
      nightFactor,
      smokeId: getVehicleSmokeId(getSavedVehicleMods(activeCarId)),
    });
  }

  function syncCar(dt = 0) {
    const curCar = getActiveCar();
    if (!curCar) return;
    for (const veh of Object.values(fourWheelers)) {
      if (veh !== curCar && veh.group) veh.group.visible = false;
    }
    curCar.group.position.set(C.x, C.y, C.z);
    curCar.group.rotation.order = 'YXZ';
    C.roll = C.terrainRoll + C.bodyRoll;
    const visualHeading = C.heading + C.driftSlip;
    const suspended = !!curCar.parts?.bodyPivot;
    curCar.group.rotation.set(C.pitch, visualHeading, suspended ? C.terrainRoll : C.roll);
    syncVehicleGroundContact(curCar, getActiveCarDims(), C, false);
    const parked = mode !== 'drive';
    if (parked) {
      C.braking = false;
      C.reversing = false;
      C.drifting = false;
      C.bodyRoll = 0;
      C.roll = C.terrainRoll;
      C.rpmRatio = C.engineRunning ? 0.11 : 0.0;
    }
    const { isNight, nightFactor } = getNightState();
    // 漂移时前轮自然呈现真实反打方向（指向行驶轨迹），视觉极具头文字 D 甩尾张力
    const visualSteer =
      !parked && Math.abs(C.driftSlip) > 0.05
        ? THREE.MathUtils.clamp(C.steer - C.driftSlip * 0.72, -0.52, 0.52)
        : C.steer;
    curCar.update(dt, {
      parked,
      speed: parked ? 0 : C.speed,
      steer: visualSteer,
      bodyRoll: C.bodyRoll,
      roll: suspended ? C.bodyRoll : undefined,
      braking: C.braking,
      reversing: C.reversing,
      headlightsOn: C.headlightsOn,
      hazardsOn: C.hazardsOn,
      engineRunning: C.engineRunning,
      isNight,
      nightFactor,
      rpmRatio: C.rpmRatio,
      drifting: C.drifting,
    });
    syncSharedHeadSpot();
    C.popupProgress = curCar.getPopupProgress();
    updateVehicleMods3D(curCar, dt, {
      isNight,
      nightFactor,
      speed: parked ? 0 : Math.abs(C.speed),
      stallOpen: Boolean(
        isStallVehicle(activeCarId) &&
          (C.popupProgress > 0.25 || curCar?.getStallOpen?.() || curCar?.getAwningOpen?.())
      ),
    });
    syncVehicleColliders();
  }

  // ---------- 速度模糊 / 加速推背信号（驱动引擎 SpeedBlurPass & HUD 速度特效） ----------
  function resetSpeedFeedback() {
    speedBlur = 0;
    accelSurge = 0;
    isBoosting = false;
    accelCamPull = 0;
    prevVehicleSpeed = 0;
    engine.setSpeedBlur?.(0, 0, 0);
    engine.setDrivingHint?.(0);
  }

  function updateSpeedFeedback(dt) {
    if (!enabled || photo || (mode !== 'drive' && mode !== 'ride')) {
      const k = damp(5.5, dt);
      speedBlur = speedBlur < 0.003 ? 0 : speedBlur * (1 - k);
      accelSurge = accelSurge < 0.003 ? 0 : accelSurge * (1 - k);
      accelCamPull = accelCamPull < 0.003 ? 0 : accelCamPull * (1 - k);
      isBoosting = false;
      prevVehicleSpeed = 0;
      const outBlur = photo || !enabled ? 0 : Math.min(1, Math.max(speedBlur, externalCamFx.speedBlur));
      const outBoost = photo || !enabled ? 0 : externalCamFx.speedBlur;
      engine.setSpeedBlur?.(outBlur, 0, outBoost);
      engine.setDrivingHint?.(0);
      return;
    }

    const isCar = mode === 'drive';
    const curSpeed = isCar ? Math.abs(C.speed) : Math.abs(B.speed);
    const curSpeedKmh = curSpeed * 3.6;
    const canDrive = activeSeatIndex === 0;
    const throttle = canDrive && (keys.has('KeyW') || keys.has('ArrowUp'));
    const nitrousOn = isCar ? Boolean(C.nitrousActive) : Boolean(B.nitrousActive);
    const boostHeld = canDrive && throttle && (keys.has('ShiftLeft') || keys.has('ShiftRight')) && curSpeed > 1.2;
    isBoosting = boostHeld || nitrousOn;

    const dvdt = dt > 1e-4 ? (curSpeed - prevVehicleSpeed) / dt : 0;
    prevVehicleSpeed = curSpeed;

    // 速度基础项：四轮车 22→105 km/h，两轮车按当前车型极速动态缩放（电车 49 km/h / 忍者 H2 145 km/h）
    const bikeTopKmh = Math.max(49, (bikeHandling.boostSpeed || BIKE_BOOST) * 3.6);
    const speedNorm = isCar
      ? THREE.MathUtils.smoothstep(curSpeedKmh, 22, 105)
      : THREE.MathUtils.smoothstep(curSpeedKmh, 18, bikeTopKmh);

    // 真实加速度爆发项：监控正加速度 dv/dt > 1.2 m/s² 与 Shift/氮气冲刺，一踩油门丝滑涌起、松油门柔和衰减
    const rawAccel = dvdt > 1.2 ? THREE.MathUtils.clamp((dvdt - 1.2) / (isCar ? 6.2 : 3.4), 0, 1) : 0;
    const boostAdd = nitrousOn ? (isCar ? 0.72 : 0.58) : boostHeld ? (isCar ? 0.48 : 0.38) : 0;
    const targetSurge = Math.min(1, rawAccel * 0.85 + boostAdd);
    accelSurge += (targetSurge - accelSurge) * damp(targetSurge > accelSurge ? 8.0 : 4.0, dt);

    // 综合速度模糊（快速上升 k=7.5，柔和回落 k=4.2）
    const surgeWeight = curSpeedKmh > 8 ? 0.56 : 0.16;
    const targetBlur = THREE.MathUtils.clamp(speedNorm * 0.72 + accelSurge * surgeWeight, 0, 1);
    speedBlur += (targetBlur - speedBlur) * damp(targetBlur > speedBlur ? 7.5 : 4.2, dt);
    if (speedBlur < 0.002) speedBlur = 0;

    // 加速动态后拉镜距（0 → +0.95m 丝滑推背感，绝无帧时拉扯抖动）
    const targetPull = isCar
      ? Math.min(0.95, accelSurge * 0.72 + (boostHeld ? 0.26 : 0))
      : Math.min(0.5, accelSurge * 0.4 + (boostHeld ? 0.14 : 0));
    accelCamPull += (targetPull - accelCamPull) * damp(targetPull > accelCamPull ? 6.0 : 3.5, dt);

    const steerVal = isCar ? C.steer : B.steer;
    const steerShift = THREE.MathUtils.clamp(-steerVal * 0.09, -0.06, 0.06);
    const boostFactor = THREE.MathUtils.clamp((boostHeld ? 0.85 : 0) + accelSurge * 0.45, 0, 1);
    const outBlur = Math.min(1, Math.max(speedBlur, externalCamFx.speedBlur));
    const outBoost = Math.min(1, Math.max(boostFactor, externalCamFx.speedBlur));
    engine.setSpeedBlur?.(outBlur, steerShift, outBoost);
    engine.setDrivingHint?.(curSpeed);
  }

  // ---------- 视野 ----------
  function targetFov() {
    if (photo) return 50;
    if (indoorLocked && indoorForceFirstPerson) return indoorFov;
    const firstPerson = view === 'first' && !(emote && !FP_GESTURES.has(emote.def.id) && mode === 'foot');
    let f = fovBase + (firstPerson ? (mode === 'drive' ? 10 : 14) : 0);
    if (mode === 'ride') {
      const bikeRef = Math.max(BIKE_BOOST, bikeHandling.boostSpeed || BIKE_BOOST);
      f += Math.min(1, Math.abs(B.speed) / bikeRef) * (bikeRef > 22 ? 10 : 7) + accelSurge * 3.5;
    } else if (mode === 'drive') f += Math.min(1, Math.abs(C.speed) / CAR_BOOST) * 10 + accelSurge * 5.0;
    f += externalCamFx.fovOffset;
    return THREE.MathUtils.clamp(f, 38, 108);
  }
  function applyFov(dt) {
    if (cameraOverride) return;
    const cam = engine.camera;
    const t = targetFov();
    if (Math.abs(cam.fov - t) < 0.02) return;
    cam.fov += (t - cam.fov) * damp(7, dt);
    cam.updateProjectionMatrix();
  }

  // ---------- 车内精准第一人称眼位 ----------
  const vehicleEye = new THREE.Vector3();

  // ---------- 外部轨交/乘车接管辅助 ----------
  function setExternalRide(ctrl) {
    if (ctrl) {
      if (externalRide && externalRide !== ctrl && externalRide.restPose) externalRide.onReplaced?.();
      if (!ctrl.keepIndoorZone && indoorLocked) {
        beforeExternalRideHandler?.(ctrl);
        if (indoorLocked) setIndoorLock(false);
      }
      if (crashLaunch) abortCrashLaunch();
      if (pickupBike) abortBikePickup();
      if (mode !== 'foot') dismount({ silent: true });
      resetFootActionStates();
      crouch = false;
      crouchW = 0;
      emote = null;
      vel.set(0, 0);
      velY = 0;
      grounded = true;
      externalRide = ctrl;
      externalWatercraftPose = null;
      externalAvatarHidden = false;
      avatar.visible = true;
      vmState = '';
      return externalRide;
    }
    if (!externalRide) return null;
    externalRide = null;
    externalWatercraftPose = null;
    externalAvatarHidden = false;
    if (avatar.parent !== group) {
      group.add(avatar);
      avatar.position.set(0, 0, 0);
    }
    avatar.rotation.order = 'XYZ';
    avatar.rotation.set(0, facing, 0);
    avatar.visible = true;
    vmState = '';
    syncFirstPersonVisibility(view === 'first', false);
    return null;
  }

  function applyExternalFov(dt, target) {
    if (cameraOverride) return;
    const cam = engine.camera;
    const t = Number.isFinite(target) ? target : targetFov();
    if (Math.abs(cam.fov - t) < 0.02) return;
    cam.fov += (t - cam.fov) * damp(7, dt);
    cam.updateProjectionMatrix();
  }

  const externalRideApi = {
    leaveRest() {
      if (externalRide?.restPose) externalRide.onReplaced?.();
    },
    get keys() { return keys; },
    get movingStick() {
      // TouchControls sends virtual direction keys while an external camera or seat owns movement.
      return (touchMove.active && touchMove.x ** 2 + touchMove.y ** 2 > 0.065) ||
        touchKeys.has('KeyW') || touchKeys.has('KeyS') || touchKeys.has('KeyA') || touchKeys.has('KeyD');
    },
    get camYaw() { return camYaw; },
    get camPitch() { return camPitch; },
    get camDist() { return camDist; },
    get photo() { return photo; },
    get view() { return view; },
    get emote() { return emote; },
    get pos() { return pos; },
    get avatar() { return avatar; },
    get group() { return group; },
    get engine() { return engine; },
    get standingEyeHeight() { return avatar?.userData?.standingEyeHeight || 1.56; },
    playEmote(id) {
      return playEmote(id);
    },
    stopEmote() {
      stopEmote();
    },
    setLookAngles(yaw, pitch) {
      if (Number.isFinite(yaw)) camYaw = yaw;
      if (Number.isFinite(pitch)) camPitch = THREE.MathUtils.clamp(pitch, -0.78, 1.05);
    },
    addLookYawDelta(dyaw) {
      if (Number.isFinite(dyaw)) camYaw += dyaw;
    },
    setWatercraftPose(poseState) {
      externalWatercraftPose = poseState || null;
      if (externalWatercraftPose && emote) emote = null;
    },
    setAvatarHidden(hidden) {
      const next = Boolean(hidden);
      if (next !== externalAvatarHidden) {
        externalAvatarHidden = next;
        vmState = '';
        // The walking hands live in a separate render pass. Clear that pass
        // on a table-camera cut as well, even when entering from first person.
        syncFirstPersonVisibility(view === 'first', false);
      }
      avatar.visible = !(!cameraOverride && externalRide && externalAvatarHidden && !photo);
    },
    setPose(x, y, z, bodyYaw, animState = null, dt = 0.016, bodyPitch = 0, bodyRoll = 0) {
      pos.set(x, y, z);
      facing = Number.isFinite(bodyYaw) ? bodyYaw : facing;
      lastFacing = facing;
      group.position.copy(pos);
      avatar.position.set(0, 0, 0);
      avatar.rotation.order = 'YXZ';
      avatar.rotation.set(
        Number.isFinite(bodyPitch) ? bodyPitch : 0,
        facing,
        Number.isFinite(bodyRoll) ? bodyRoll : 0
      );
      measuredSpeed = animState && Number.isFinite(animState.speed) ? animState.speed : 0;
      if (measuredSpeed > 0.35 && emote && !emote.stopping) stopEmote();
      if (avatar.userData?.animate && (animState || externalWatercraftPose || emote)) {
        const needWp = Boolean(externalWatercraftPose && !(animState && animState.watercraftPose));
        const needEmote = Boolean(
          !externalWatercraftPose &&
          emote &&
          !(animState && Object.prototype.hasOwnProperty.call(animState, 'emote'))
        );
        if (animState && !needWp && !needEmote) {
          avatar.userData.animate(dt, animState);
        } else {
          for (const k in _externalAnimScratch) delete _externalAnimScratch[k];
          if (animState) Object.assign(_externalAnimScratch, animState);
          if (needWp) _externalAnimScratch.watercraftPose = externalWatercraftPose;
          if (needEmote) _externalAnimScratch.emote = emote;
          avatar.userData.animate(dt, _externalAnimScratch);
        }
      }
      avatar.visible = !(!cameraOverride && externalRide && externalAvatarHidden && !photo);
      group.updateMatrixWorld(true);
    },
    applyFirstPersonCamera(dt, eye, fovOverride = null, extraPitch = 0) {
      if (cameraOverride) {
        syncFirstPersonVisibility(false, false);
        return;
      }
      if (Number.isFinite(fovOverride)) applyExternalFov(dt, fovOverride);
      else applyFov(dt);
      updateFirstPerson(dt, eye, facing, extraPitch);
      syncFirstPersonVisibility(true, false);
    },
    applyThirdPersonCamera(dt, x, y, z, lockHoriz = true, distOverride = null, pivotH = 1.55) {
      if (cameraOverride) {
        syncFirstPersonVisibility(false, false);
        return;
      }
      applyFov(dt);
      const useDist = Number.isFinite(distOverride) ? distOverride : camDist;
      const usePivotH = Number.isFinite(pivotH) ? pivotH : 1.55;
      updateCamera(dt, x, y, z, useDist, usePivotH, 0, Boolean(lockHoriz));
      syncFirstPersonVisibility(false, false);
    },
    setViewMode(nextView) {
      const target = nextView === 'first' ? 'first' : 'third';
      if (view !== target) {
        view = target;
        if (view === 'first') {
          camYaw = facing;
          camPitch = 0.16;
        } else {
          externalAvatarHidden = false;
          avatar.visible = true;
        }
        vmState = '';
        emit('view', view);
      }
      return view;
    },
    applyChaseCamera(dt, camPos, lookAtPos, fovOverride = 56) {
      if (cameraOverride) {
        syncFirstPersonVisibility(false, false);
        return;
      }
      applyExternalFov(dt, fovOverride);
      const cam = engine.camera;
      cam.position.copy(camPos);
      cam.lookAt(lookAtPos);
      cam.updateMatrixWorld();
      engine.controls.target.copy(lookAtPos);
      pivotS.copy(lookAtPos);
      syncFirstPersonVisibility(false, false);
    },
    setDrivingHint(speedMps) {
      engine.setDrivingHint?.(speedMps);
    },
    emitToast(msg) {
      emit('toast', msg);
    },
    clearKeys() {
      clearAllKeys();
    },
  };

  // ---------- NaN 熔断保护：任意物理/外部异常值立即回退至上一安全坐标，彻底杜绝虚空永久黑屏 ----------
  const lastSafeFoot = { x: pos.x, y: pos.y, z: pos.z };
  const lastSafeCar = { x: C.x, y: C.y, z: C.z, heading: C.heading };
  const lastSafeBike = { x: B.x, y: B.y, z: B.z, heading: B.heading };
  const lastSafeCam = { yaw: camYaw, pitch: camPitch, dist: camDist };

  function sanitizePhysicsAndCamera() {
    if (Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
      lastSafeFoot.x = pos.x;
      lastSafeFoot.y = pos.y;
      lastSafeFoot.z = pos.z;
    } else {
      pos.set(lastSafeFoot.x, lastSafeFoot.y, lastSafeFoot.z);
      vel.set(0, 0);
      velY = 0;
    }
    if (!Number.isFinite(vel.x)) vel.x = 0;
    if (!Number.isFinite(vel.y)) vel.y = 0;
    if (!Number.isFinite(velY)) velY = 0;
    if (!Number.isFinite(facing)) facing = 0;

    if (Number.isFinite(C.x) && Number.isFinite(C.y) && Number.isFinite(C.z) && Number.isFinite(C.heading)) {
      lastSafeCar.x = C.x;
      lastSafeCar.y = C.y;
      lastSafeCar.z = C.z;
      lastSafeCar.heading = C.heading;
    } else {
      C.x = lastSafeCar.x;
      C.y = lastSafeCar.y;
      C.z = lastSafeCar.z;
      C.heading = lastSafeCar.heading;
      C.speed = 0;
      C.velY = 0;
      C.driftSlip = 0;
    }
    if (!Number.isFinite(C.speed)) C.speed = 0;
    if (!Number.isFinite(C.velY)) C.velY = 0;
    if (!Number.isFinite(C.driftSlip)) C.driftSlip = 0;
    if (!Number.isFinite(C.steer)) C.steer = 0;

    if (Number.isFinite(B.x) && Number.isFinite(B.y) && Number.isFinite(B.z) && Number.isFinite(B.heading)) {
      lastSafeBike.x = B.x;
      lastSafeBike.y = B.y;
      lastSafeBike.z = B.z;
      lastSafeBike.heading = B.heading;
    } else {
      B.x = lastSafeBike.x;
      B.y = lastSafeBike.y;
      B.z = lastSafeBike.z;
      B.heading = lastSafeBike.heading;
      B.speed = 0;
      B.velY = 0;
    }
    if (!Number.isFinite(B.speed)) B.speed = 0;
    if (!Number.isFinite(B.velY)) B.velY = 0;
    if (!Number.isFinite(B.steer)) B.steer = 0;

    if (Number.isFinite(camYaw)) lastSafeCam.yaw = camYaw;
    else camYaw = lastSafeCam.yaw;
    if (Number.isFinite(camPitch)) lastSafeCam.pitch = camPitch;
    else camPitch = lastSafeCam.pitch;
    if (Number.isFinite(camDist) && camDist > 0.5) lastSafeCam.dist = camDist;
    else camDist = lastSafeCam.dist;
    if (!Number.isFinite(curDist) || curDist <= 0.2) curDist = camDist;
    if (!Number.isFinite(pivotS.x) || !Number.isFinite(pivotS.y) || !Number.isFinite(pivotS.z)) {
      pivotS.set(lastSafeFoot.x, lastSafeFoot.y + 1.4, lastSafeFoot.z);
    }
  }

  function getYaw() {
    if (mode === 'drive') return C.heading + C.driftSlip;
    if (mode === 'ride') return B.heading;
    return crashLaunch ? crashLaunch.yaw : facing;
  }

  // ---------- 每帧 ----------
  function update(dt) {
    if (disposed || !enabled) return;
    _updateFrameSeq = (_updateFrameSeq + 1) & 0x3fffffff;
    if (!Number.isFinite(dt) || dt < 0) dt = 0.016;
    dt = Math.min(dt, 0.05);
    updateSummonVfx(dt);
    drunkPhase += dt;
    const wantDrunkRoll =
      mode === 'foot' && !swimming && !externalRide && !crashLaunch && !coursePhysics && drunkLevel >= 55
        ? Math.sin(drunkPhase * 1.35) * (3.8 * Math.PI / 180) * THREE.MathUtils.clamp((drunkLevel - 50) / 50, 0, 1)
        : 0;
    drunkRollCur += (wantDrunkRoll - drunkRollCur) * Math.min(1, dt * 4.5);
    sanitizePhysicsAndCamera();
    if (!crashLaunch && crashCooldown > 0) crashCooldown = Math.max(0, crashCooldown - dt);
    if (ninebotUnlockCooldown > 0) ninebotUnlockCooldown = Math.max(0, ninebotUnlockCooldown - dt);
    if (mode !== 'foot' || indoorLocked || !B.deployed || isMotocompoActive() || activeBikeId !== 'ninebot') {
      wasNearParkedNinebot = false;
    }
    updateShelterProbe(dt);

    if (externalRide) {
      resetSpeedFeedback();
      driftSmoke.update(dt, engine.camera, { active: false });
      tickCrashFX(dt);
      if (B.deployed) syncBike(dt);
      if (C.deployed) syncCar(dt);
      tickHazardAudio(dt);
      syncPrompt('none', null);
      if (emote) {
        if (typeof externalRide.allowEmotes === 'function' && !externalRide.allowEmotes()) {
          emote = null;
        } else {
          tickEmote(dt);
        }
      }
      externalRide.update(dt, externalRideApi);
      if (photo && !cameraOverride) {
        applyFov(dt);
        syncFirstPersonVisibility(false, false);
        updatePhotoCamera();
      }
      pushSoundUpdate(dt);
      return;
    }

    if (photo) {
      resetSpeedFeedback();
      applyFov(dt);
      if (emote) tickEmote(dt);
      if (B.deployed) syncBike(dt);
      if (C.deployed) syncCar(dt);
      if (mode === 'ride') {
        animateVehicleOccupants(dt, 'ninebot');
        updateUmbrellaVisuals(dt, { allowArmPose: false, hideInFirstPerson: true });
      } else if (mode === 'drive') {
        animateVehicleOccupants(dt, 'ae86');
        updateUmbrellaVisuals(dt, { allowArmPose: false, hideInFirstPerson: true });
      } else if (crashLaunch) {
        applyCrashAvatarPose(avatar, crashLaunch, dt);
      } else if (pickupBike) {
        applyPickupAvatarPose(avatar, pickupBike, dt);
      } else {
        avatar.userData.animate(dt, { speed: 0, grounded: true, velY: 0, turnRate: 0, crouch: crouchW, emote });
        updateUmbrellaVisuals(dt, { allowArmPose: true, hideInFirstPerson: false });
      }
      tickCrashFX(dt);
      syncPrompt('none', null);
      syncFirstPersonVisibility(false, false);
      updatePhotoCamera();
      driftSmoke.update(dt, engine.camera, { active: false });
      pushSoundUpdate(dt);
      return;
    }

    if (mode === 'drive') {
      updateDrive(dt);
      sanitizePhysicsAndCamera();
      updateTunnelAutoHeadlights(dt);
      updateSpeedFeedback(dt);
      applyFov(dt);
      syncCar(dt);
      if (B.deployed) syncBike(dt);
      animateVehicleOccupants(dt, 'ae86');
      updateUmbrellaVisuals(dt, { allowArmPose: false, hideInFirstPerson: true });
      tickCrashFX(dt);
      tickHazardAudio(dt);
      pushSoundUpdate(dt);
      const curCarSeatCount = getActiveCar()?.seats?.length ?? 0;
      if (Math.abs(C.speed) < 0.8 && curCarSeatCount === 2) syncPrompt('drive-two-seat', twoSeatDrivePrompt);
      else if (Math.abs(C.speed) < 0.8) syncPrompt(activeCarId === 'ae86' ? 'drive' : 'drive-fixed-lights', activeCarId === 'ae86' ? PROMPT_DRIVE : PROMPT_DRIVE_FIXED_LIGHTS);
      else syncPrompt('none', null);
      if (!cameraOverride && view === 'first') {
        const eye = avatar.userData.getEyePosition(vehicleEye);
        const closeDash = activeCarId === 'yepcamp' || activeCarId === 'miniev' || curCarSeatCount === 2;
        const pitch = activeSeatIndex === 0 ? (getActiveCarDims().driverPitch ?? (closeDash ? 0.34 : 0.16)) : 0.16;
        updateFirstPerson(dt, eye, C.heading + C.driftSlip, pitch);
        syncFirstPersonVisibility(true, false);
      } else {
        const dims = getActiveCarDims();
        updateCamera(dt, C.x, C.y, C.z, camDist + (dims.chaseDistance ?? 2.4), dims.chaseHeight ?? 1.55, 0, true);
        syncFirstPersonVisibility(false, false);
      }
      updateDriftSmoke(dt);
      syncSightlineVehicleVisibility();
      return;
    }

    if (mode === 'ride') {
      const crashed = updateRide(dt);
      sanitizePhysicsAndCamera();
      if (!crashed && !crashLaunch) {
        updateTunnelAutoHeadlights(dt);
        updateSpeedFeedback(dt);
        applyFov(dt);
        syncBike(dt);
        if (C.deployed) syncCar(dt);
        animateVehicleOccupants(dt, 'ninebot');
        updateUmbrellaVisuals(dt, { allowArmPose: false, hideInFirstPerson: true });
        tickCrashFX(dt);
        tickHazardAudio(dt);
        pushSoundUpdate(dt);
        if (
          isMotocompoActive() &&
          C.deployed &&
          activeCarId === 'citymoto' &&
          Math.hypot(B.x - C.x, B.z - C.z) < 4.8 &&
          Math.abs(B.speed) < 1.5
        ) {
          syncPrompt('ride-moto-stow', [
            { key: 'G', label: '收回 Motocompo 到尾厢', accent: true },
            { key: 'E', label: '下小摩托' },
          ]);
        } else if (Math.abs(B.speed) < 0.8 && isMotocompoActive()) {
          syncPrompt('ride-motocompo', [{ key: 'E', label: '下小摩托' }, { key: 'L', label: '车灯' }]);
        } else if (Math.abs(B.speed) < 0.8) syncPrompt('ride', PROMPT_RIDE);
        else syncPrompt('none', null);
        if (!cameraOverride && view === 'first') {
          const eye = avatar.userData.getEyePosition(vehicleEye);
          const fpStyle = bike?.riderPose?.style;
          const fpPitch = fpStyle === 'sport' ? 0.14 : fpStyle === 'cyber' ? 0.12 : 0.22;
          updateFirstPerson(dt, eye, B.heading, fpPitch);
          syncFirstPersonVisibility(true, false);
        } else {
          updateCamera(dt, B.x, B.y, B.z, camDist + 1.5, 1.7, 0.35, true);
          syncFirstPersonVisibility(false, false);
        }
        updateWetTyres(dt, bike, B, true);
        syncSightlineVehicleVisibility();
        return;
      }
    }

    if (crashLaunch) {
      driftSmoke.update(dt, engine.camera, { active: false });
      updateSpeedFeedback(dt);
      applyFov(dt);
      updateCrashLaunch(dt);
      if (B.deployed) syncBike(dt);
      if (C.deployed) syncCar(dt);
      tickCrashFX(dt);
      tickHazardAudio(dt);
      pushSoundUpdate(dt);
      syncPrompt('none', null);
      syncFirstPersonVisibility(false, false);
      updateCamera(dt, pos.x, pos.y, pos.z, camDist + 1.15, 1.35, 0.2, false);
      return;
    }

    if (pickupBike) {
      driftSmoke.update(dt, engine.camera, { active: false });
      updateSpeedFeedback(dt);
      applyFov(dt);
      updateBikePickup(dt);
      if (B.deployed) syncBike(dt);
      if (C.deployed) syncCar(dt);
      tickCrashFX(dt);
      tickHazardAudio(dt);
      pushSoundUpdate(dt);
      syncPrompt(pickupBike ? 'picking-up-bike' : 'none', pickupBike ? [{ label: '正在扶起爱车…', accent: true }] : null);
      syncFirstPersonVisibility(false, false);
      updateCamera(dt, pos.x, pos.y, pos.z, camDist, 1.45, 0.3, false);
      return;
    }

    driftSmoke.update(dt, engine.camera, { active: false });
    tickCrashFX(dt);

    updateSpeedFeedback(dt);
    applyFov(dt);

    // 0) 平台状态、土狼时间、受击失衡与落水扑腾计时更新
    if (grounded) {
      coyoteTimer = COYOTE_TIME;
      airDiveUsed = false;
      if (!indoorLocked && collision && typeof collision.sampleWalkableY === 'function') {
        const preSurf = collision.sampleWalkableY(pos.x, pos.z, pos.y + 0.25, { stepUp: 0.45 });
        if (preSurf && !preSurf.inWaterBlocked && !preSurf.isWaterVoid && Math.abs(preSurf.y - pos.y) <= 0.65) {
          activePlatformSurf = preSurf;
        } else {
          activePlatformSurf = null;
          platformVelX = 0;
          platformVelZ = 0;
        }
      } else {
        activePlatformSurf = null;
        platformVelX = 0;
        platformVelZ = 0;
      }
    } else {
      coyoteTimer = Math.max(0, coyoteTimer - dt);
      if (coyoteTimer <= 0) {
        activePlatformSurf = null;
        platformVelX = 0;
        platformVelZ = 0;
      }
    }
    if (diveLandingGrace > 0) diveLandingGrace = Math.max(0, diveLandingGrace - dt);
    if (stumbleTimer > 0) {
      stumbleTimer = Math.max(0, stumbleTimer - dt);
      stumbleT += dt;
    }
    if (waterSplashActive) {
      waterSplashT += dt;
    }
    if (swimHopCooldown > 0) {
      swimHopCooldown = Math.max(0, swimHopCooldown - dt);
    }

    // 1) 步行输入 → 期望水平速度（相对镜头方向）
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = -fz;
    const rz = fx;
    let ix = 0;
    let iz = 0;
    let hasKbMove = false;
    if (!waterSplashActive) {
      if (keys.has('KeyW') || keys.has('ArrowUp')) {
        ix += fx;
        iz += fz;
        hasKbMove = true;
      }
      if (keys.has('KeyS') || keys.has('ArrowDown')) {
        ix -= fx;
        iz -= fz;
        hasKbMove = true;
      }
      if (keys.has('KeyD') || keys.has('ArrowRight')) {
        ix += rx;
        iz += rz;
        hasKbMove = true;
      }
      if (keys.has('KeyA') || keys.has('ArrowLeft')) {
        ix -= rx;
        iz -= rz;
        hasKbMove = true;
      }
      if (touchMove.active) {
        ix += fx * touchMove.y + rx * touchMove.x;
        iz += fz * touchMove.y + rz * touchMove.x;
      }
    }
    const il = Math.hypot(ix, iz);
    let target = 0;
    if (il > 1e-4) {
      ix /= il;
      iz /= il;
      const walk = keys.has('ControlLeft') || keys.has('ControlRight');
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchMove.sprint;
      const effJog = coursePhysics?.jogSpeed ?? JOG;
      const effSprint = coursePhysics?.sprintSpeed ?? SPRINT;
      let baseTarget = crouch ? CROUCH_SPEED : walk ? WALK : sprint ? effSprint : effJog;
      if (!hasKbMove && touchMove.active && !sprint && !crouch && !walk) {
        const analogMag = Math.min(1, Math.hypot(touchMove.x, touchMove.y));
        const speedScale = analogMag < 0.5 ? THREE.MathUtils.lerp(WALK / effJog, 1, analogMag / 0.5) : 1;
        baseTarget = effJog * speedScale;
      }
      target = baseTarget * walkSpeedMul;
      if (indoorLocked) target = Math.min(target, indoorMaxWalkSpeed);
      if (emote && !emote.stopping) stopEmote(); // 一动就打断表情动作
    }

    if (!grounded || activePlatformSurf?.surfaceType !== 'water_slide' || parkour) slideYaw = null;
    // 1b) 巴厘岛蓝宝石无边泳池畅游状态机（平滑入水 / 浮力蛙泳与自由泳 / 台阶自然走上岸 / Space 靠边跃上岸）
    const curPoolSample =
      !indoorLocked && !parkour && !waterSplashActive && typeof poolSwimSampler === 'function'
        ? poolSwimSampler(pos.x, pos.z, pos.y)
        : null;
    if (!swimming && curPoolSample && curPoolSample.inPool && swimHopCooldown <= 0) {
      const deepWalkIn = pos.y <= curPoolSample.waterY - 0.52;
      const diveJumpIn = !grounded && pos.y <= curPoolSample.waterY - 0.12 && velY <= 1.2;
      const edgeDropIn = pos.y <= curPoolSample.waterY - 0.28 && curPoolSample.floorY < curPoolSample.waterY - 0.55;
      if (deepWalkIn || diveJumpIn || edgeDropIn) {
        const splashPower = !grounded ? Math.min(1.0, 0.72 + Math.abs(velY) * 0.08) : 0.5;
        swimming = true;
        swimDive = 0;
        swimSprint = false;
        grounded = false;
        crouch = false;
        crouchW = 0;
        emote = null;
        parkour = null;
        velY = 0;
        swimWaterY = curPoolSample.waterY;
        swimFloorY = curPoolSample.floorY;
        swimDeckY = curPoolSample.deckY;
        swimNearEdge = Boolean(curPoolSample.nearEdge);
        swimExitWorld = curPoolSample.exitWorld || null;
        swimBasinId = curPoolSample.basinId || 'pool';
        swimBobT = 0;
        swimStrokeAudioT = 0.25;
        footFallPeakY = pos.y;
        getSound()?.playSplash?.(splashPower);
        poolSwimRippleHandler?.(pos, swimWaterY, Math.max(1.2, measuredSpeed), false, true, dt);
      }
    }

    if (swimming) {
      if (curPoolSample && curPoolSample.inPool) {
        swimWaterY = curPoolSample.waterY;
        swimFloorY = curPoolSample.floorY;
        swimDeckY = curPoolSample.deckY;
        swimNearEdge = Boolean(curPoolSample.nearEdge);
        swimExitWorld = curPoolSample.exitWorld || null;
        swimBasinId = curPoolSample.basinId || swimBasinId;
      }
      const wantSwimSprint = Boolean(
        il > 1e-4 && (keys.has('ShiftLeft') || keys.has('ShiftRight') || touchMove.sprint)
      );
      swimSprint = wantSwimSprint;
      const swimTargetSpd = il > 1e-4 ? (wantSwimSprint ? SWIM_SPEED_SPRINT : SWIM_SPEED_NORMAL) * Math.min(1.25, walkSpeedMul) : 0;
      const swimK = Math.min(1, dt * (il > 1e-4 ? 6.8 : 4.2));
      vel.x += (ix * swimTargetSpd - vel.x) * swimK;
      vel.y += (iz * swimTargetSpd - vel.y) * swimK;

      const hsSwim = Math.hypot(vel.x, vel.y);
      if (view === 'first') {
        facing = camYaw;
      } else if (hsSwim > 0.2 && il > 1e-4) {
        const wantYaw = Math.atan2(vel.x, vel.y);
        let dYaw = wantYaw - facing;
        dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
        facing += dYaw * Math.min(1, dt * 9.0);
      }
      let swimTurnRate = Math.atan2(Math.sin(facing - lastFacing), Math.cos(facing - lastFacing)) / Math.max(dt, 1e-4);
      lastFacing = facing;
      swimTurnRate = THREE.MathUtils.clamp(swimTurnRate, -5, 5);

      const spx = pos.x;
      const spz = pos.z;
      swimCanDive = Boolean(curPoolSample?.canDive);
      const diveIntent = swimCanDive
        ? Math.max(curPoolSample.autoDive || 0, keys.has('KeyC') ? 1 : 0) : 0;
      const diveDepth = Math.min(1.62 * diveIntent,
        Math.max(0, swimWaterY - SWIM_EYE_SUBMERGE - swimFloorY - .12));
      swimDive += (diveDepth - swimDive) * damp(12,dt);
      // While diving, move the player's collision capsule through the flooded
      // opening. The water level of the original infinity pools stays unchanged.
      const swimRefY = curPoolSample?.canDive
        ? Math.max(swimFloorY+.04, swimWaterY - .62 - swimDive, pos.y)
        : Math.max(pos.y,swimWaterY-.62);
      const sMove = stepMove(spx, swimRefY, spz, spx + vel.x * dt, spz + vel.y * dt, RADIUS, 0.66, {
        guard: false,
        bodyH: 0.78,
      });
      pos.x = sMove.x;
      pos.z = sMove.z;
      if (sMove.blocked) {
        vel.x *= 0.45;
        vel.y *= 0.45;
      }

      const postSample = typeof poolSwimSampler === 'function' ? poolSwimSampler(pos.x, pos.z, pos.y) : null;
      const walkSurf =
        collision && typeof collision.sampleWalkableY === 'function'
          ? collision.sampleWalkableY(pos.x, pos.z, swimRefY, { stepUp: 0.72 })
          : null;
      if (postSample && postSample.inPool) {
        swimWaterY = postSample.waterY;
        swimFloorY = postSample.floorY;
        swimDeckY = postSample.deckY;
        swimNearEdge = Boolean(postSample.nearEdge);
        swimExitWorld = postSample.exitWorld || null;
      }

      // 沿水下缓坡台阶自然游出上岸
      const walkedUpStairsOut = Boolean(
        (!postSample || !postSample.inPool) ||
        (walkSurf && !walkSurf.inWaterBlocked && walkSurf.y >= swimWaterY - 0.42 && il > 1e-4)
      );
      if (walkedUpStairsOut) {
        swimming = false;
        swimSprint = false;
        swimNearEdge = false;
        swimExitWorld = null;
        swimHopCooldown = 0.36;
        grounded = true;
        velY = 0;
        if (walkSurf && !walkSurf.inWaterBlocked && Number.isFinite(walkSurf.y)) {
          pos.y = walkSurf.y;
          curSurface = walkSurf.surfaceType || 'stone_terrace';
        }
        footFallPeakY = pos.y;
        getSound()?.playWaterPlop?.();
      } else if (swimDive > .18 || diveIntent > .08) {
        jumpQueued = false;
        jumpBufferTimer = 0;
      } else if (jumpQueued || jumpBufferTimer > 0) {
        // Space 靠边优雅跃上池岸/沉降圆卡座；池中央则触发戏水波纹
        jumpQueued = false;
        jumpBufferTimer = 0;
        let climbTarget = null;
        const probeFwdX = il > 1e-4 ? ix : Math.sin(facing);
        const probeFwdZ = il > 1e-4 ? iz : Math.cos(facing);
        if (collision && typeof collision.sampleWalkableY === 'function') {
          for (const dist of [1.05, 1.45, 1.85]) {
            const tx = pos.x + probeFwdX * dist;
            const tz = pos.z + probeFwdZ * dist;
            const candSurf = collision.sampleWalkableY(tx, tz, swimWaterY + 0.35, { stepUp: 0.75 });
            const candPool = typeof poolSwimSampler === 'function' ? poolSwimSampler(tx, tz, candSurf?.y ?? swimWaterY) : null;
            if (
              candSurf &&
              !candSurf.inWaterBlocked &&
              (!candPool || !candPool.inPool) &&
              candSurf.y >= swimWaterY - 0.35 &&
              candSurf.y <= swimWaterY + 0.85 &&
              (!obstacleGrid || !obstacleGrid.blockedAt(tx, tz, RADIUS, candSurf.y + 0.25, candSurf.y + 1.6))
            ) {
              climbTarget = { x: tx, y: candSurf.y, z: tz };
              break;
            }
          }
        }
        if (!climbTarget && swimExitWorld && Number.isFinite(swimExitWorld.x) && Number.isFinite(swimExitWorld.z)) {
          const ex = swimExitWorld.x;
          const ez = swimExitWorld.z;
          const ey = Number.isFinite(swimExitWorld.y) ? swimExitWorld.y : swimDeckY;
          if (!obstacleGrid || !obstacleGrid.blockedAt(ex, ez, RADIUS, ey + 0.25, ey + 1.6)) {
            climbTarget = { x: ex, y: ey, z: ez };
          }
        }
        if (climbTarget) {
          poolSwimRippleHandler?.(pos, swimWaterY, 2.2, false, true, dt);
          pos.set(climbTarget.x, climbTarget.y + 0.08, climbTarget.z);
          vel.x = probeFwdX * 1.8;
          vel.y = probeFwdZ * 1.8;
          velY = 2.6;
          grounded = false;
          swimming = false;
          swimSprint = false;
          swimNearEdge = false;
          swimExitWorld = null;
          swimHopCooldown = 0.55;
          footFallPeakY = pos.y;
          getSound()?.playSplash?.(0.68);
        } else {
          swimBobT = 0;
          getSound()?.playSplash?.(0.42);
          poolSwimRippleHandler?.(pos, swimWaterY, 2.4, true, true, dt);
        }
      }

      if (swimming) {
        swimBobT += dt;
        const bob = Math.sin(swimBobT * 2.8) * 0.032;
        const targetSwimY = Math.max(swimFloorY + 0.04, swimWaterY - SWIM_EYE_SUBMERGE - swimDive) + bob;
        pos.y += (targetSwimY - pos.y) * Math.min(1, dt * 8.0);
        velY = 0;
        grounded = false;
        footFallPeakY = pos.y;

        const swimMoved = Math.hypot(pos.x - spx, pos.z - spz) / Math.max(dt, 1e-4);
        measuredSpeed += (swimMoved - measuredSpeed) * Math.min(1, dt * 10);

        if (measuredSpeed > 0.45) {
          swimStrokeAudioT -= dt;
          if (swimStrokeAudioT <= 0) {
            swimStrokeAudioT = swimSprint ? 0.38 : 0.58;
            getSound()?.playWaterPlop?.();
          }
        } else {
          swimStrokeAudioT = Math.min(swimStrokeAudioT, 0.18);
        }

        if(swimDive<.4)poolSwimRippleHandler?.(pos, swimWaterY, measuredSpeed, swimSprint, false, dt);
        tickHazardAudio(dt);
        pushSoundUpdate(dt);

        group.position.copy(pos);
        avatar.rotation.y = facing;
        avatar.userData.animate(dt, {
          speed: measuredSpeed,
          grounded: false,
          velY: 0,
          turnRate: swimTurnRate,
          landed: false,
          crouch: 0,
          emote: null,
          parkour: null,
          swim: true,
          swimSpeed: measuredSpeed,
          swimSprint,
        });
        updateUmbrellaVisuals(dt, { allowArmPose: false, hideInFirstPerson: true });
        if (B.deployed) syncBike(dt);
        if (C.deployed) syncCar(dt);

        if (postSample?.canDive) {
          const underArch = postSample.autoDive > .1;
          syncPrompt(underArch ? 'pool-tunnel' : 'pool-dive' + (swimNearEdge ? '-edge' : ''),[
            { key: 'WASD', label: underArch ? '穿过水帘' : '游泳' },
            { key: 'Shift', label: '加速' },
            ...(underArch ? [] : [
              { key: 'C', label: '按住下潜' },
              ...(swimNearEdge ? [{key:'Space',label:'上岸',accent:true}] : []),
            ]),
          ]);
        } else syncPrompt(
          swimNearEdge ? 'pool-swim-edge' : 'pool-swim',
          swimNearEdge
            ? [
                { key: 'WASD', label: '游泳' },
                { key: 'Shift', label: '自由泳加速' },
                { key: 'Space', label: '靠边上岸', accent: true },
              ]
            : [
                { key: 'WASD', label: '游泳' },
                { key: 'Shift', label: '自由泳加速' },
                { key: 'Space', label: '戏水' },
              ]
        );

        sanitizePhysicsAndCamera();
        // In the submerged arch, keep the lens between floor and lintel.
        // No view preference is changed, so open-water third person resumes.
        const underWater = swimDive > .08 || diveIntent > .06;
        if (!cameraOverride && (view === 'first' || underWater)) {
          const swimEyeY = Math.max(pos.y + avatar.userData.standingEyeHeight, swimWaterY + .42 - swimDive);
          _fpEye.set(pos.x + Math.sin(facing) * 0.04, swimEyeY, pos.z + Math.cos(facing) * 0.04);
          updateFirstPerson(dt, _fpEye, facing);
          syncFirstPersonVisibility(true, false);
        } else {
          updateCamera(dt, pos.x, Math.max(pos.y + 0.25, swimWaterY - 0.72), pos.z, camDist, 1.38, 0.35);
          syncFirstPersonVisibility(false, false);
        }
        syncSightlineVehicleVisibility();
        return;
      }
    }

    const footUpdraft =
      !indoorLocked && !crashLaunch && !waterSplashActive && updraftSampler
        ? updraftSampler(pos.x, pos.y, pos.z)
        : null;
    const footInVortex = Boolean(footUpdraft && footUpdraft.active);
    if (footInVortex) {
      grounded = false;
      antiGravActive = true;
      antiGravSafeFallTimer = 14.0;
      antiGravLastCenter = { x: footUpdraft.centerX, z: footUpdraft.centerZ };
      footFallPeakY = pos.y;
      if (parkour) parkour = null;
    } else {
      antiGravActive = false;
    }

    crouchW += ((crouch ? 1 : 0) - crouchW) * Math.min(1, dt * 10);
    if (waterSplashActive) {
      const wd = Math.exp(-5.0 * dt);
      vel.x *= wd;
      vel.y *= wd;
    } else if (parkour?.state !== 'dive') {
      const surfFriction =
        grounded &&
        activePlatformSurf &&
        Number.isFinite(activePlatformSurf.friction) &&
        activePlatformSurf.friction > 0
          ? activePlatformSurf.friction
          : null;
      const baseAccel = grounded
        ? surfFriction !== null
          ? surfFriction
          : 11
        : footInVortex || antiGravSafeFallTimer > 0
          ? 6.5
          : coursePhysics?.airAccel ?? 2.5;
      if (stumbleTimer > 0) {
        const sk = stumbleFreeFlight ? Math.min(1, dt * 2.4) : Math.min(1, dt * baseAccel * 0.45);
        vel.x += (ix * target * (stumbleFreeFlight ? 0.45 : 0.35) - vel.x) * sk;
        vel.y += (iz * target * (stumbleFreeFlight ? 0.45 : 0.35) - vel.y) * sk;
      } else {
        const k = Math.min(1, dt * baseAccel);
        let desiredVx = ix * target;
        let desiredVz = iz * target;
        if (drunkLevel >= 55 && il > 0.05 && grounded && !coursePhysics) {
          const drunkK = THREE.MathUtils.clamp((drunkLevel - 50) / 50, 0, 1);
          const weave = Math.sin(drunkPhase * 2.4) * 0.36 * drunkK * target;
          desiredVx += -iz * weave;
          desiredVz += ix * weave;
        }
        vel.x += (desiredVx - vel.x) * k;
        vel.y += (desiredVz - vel.y) * k;
      }
      if (footInVortex && il <= 1e-4) {
        vel.x += ((Number(footUpdraft.radialPullX) || 0) - vel.x) * Math.min(1, dt * 3.5);
        vel.y += ((Number(footUpdraft.radialPullZ) || 0) - vel.y) * Math.min(1, dt * 3.5);
      }
      if (grounded && activePlatformSurf?.surfaceType==='water_slide' && !parkour) {
        // A flume supplies a velocity field along the channel. Use the same
        // swept player movement as normal walking, including the side walls.
        vel.x = activePlatformSurf.slopeSlideX;
        vel.y = activePlatformSurf.slopeSlideZ;
        // Follow the bend without cancelling the player's own mouse or touch look.
        const tangent = Math.atan2(vel.x, vel.y);
        if (slideYaw !== null && !cameraOverride) {
          const delta = tangent - slideYaw;
          camYaw += THREE.MathUtils.clamp(Math.atan2(Math.sin(delta), Math.cos(delta)), -dt*2.4, dt*2.4);
        }
        slideYaw = tangent;
      } else if (grounded && activePlatformSurf && !parkour) {
        const ssX = Number(activePlatformSurf.slopeSlideX) || 0;
        const ssZ = Number(activePlatformSurf.slopeSlideZ) || 0;
        if (Math.abs(ssX) > 1e-4 || Math.abs(ssZ) > 1e-4) {
          vel.x += ssX * dt;
          vel.y += ssZ * dt;
        }
      }
    }

    // 2) 朝向：转向移动方向（第一人称时身体始终朝视线方向）
    const hs = Math.hypot(vel.x, vel.y);
    if (view === 'first') {
      facing = camYaw;
    } else if (hs > 0.25 && (il > 1e-4 || slideYaw !== null) && stumbleTimer <= 0 && !waterSplashActive && parkour?.state !== 'dive') {
      const want = Math.atan2(vel.x, vel.y);
      let d = want - facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      facing += d * Math.min(1, dt * 12);
    }
    let turnRate = Math.atan2(Math.sin(facing - lastFacing), Math.cos(facing - lastFacing)) / Math.max(dt, 1e-4);
    lastFacing = facing;
    turnRate = THREE.MathUtils.clamp(turnRate, -6, 6);

    // 3) 跳跃与跑酷动作触发（土狼时间 / 跳跃预输入 / 翻越 / 扒边攀爬 / 蹬墙反跳 / 滑铲取消）
    const fwdX = il > 1e-4 ? ix : Math.sin(facing);
    const fwdZ = il > 1e-4 ? iz : Math.cos(facing);
    const wantJump = jumpQueued || jumpBufferTimer > 0;
    const canGroundJump = grounded || coyoteTimer > 0;
    if (wantJump && !waterSplashActive && !footInVortex) {
      if (parkour?.state === 'hang') {
        parkour.wantMantle = true;
        if (parkour.t >= 0.08) startMantle(parkour);
        jumpQueued = false;
        jumpBufferTimer = 0;
        coyoteTimer = 0;
      } else if (parkour?.state === 'slide') {
        parkour = null;
        performGroundJump();
      } else if (!parkour && !indoorLocked && stumbleTimer <= 0) {
        const probe = probeParkourAhead(fwdX, fwdZ);
        if (probe?.type === 'vault') {
          startVault(probe);
          jumpQueued = false;
          jumpBufferTimer = 0;
          coyoteTimer = 0;
        } else if (probe?.type === 'climb') {
          startHang(probe);
          jumpQueued = false;
          jumpBufferTimer = 0;
          coyoteTimer = 0;
        } else if (canGroundJump) {
          performGroundJump();
        } else if (!grounded && !wallKickUsed) {
          const wall = probeHighWallForKick(fwdX, fwdZ);
          if (wall) {
            startWallKick(wall.normalX, wall.normalZ);
            jumpQueued = false;
            jumpBufferTimer = 0;
            coyoteTimer = 0;
          }
        }
      } else if (canGroundJump && !parkour && stumbleTimer <= 0) {
        performGroundJump();
        if (indoorLocked) velY = Math.min(velY, INDOOR_JUMP_V);
      }
      // 仅清零单帧触发标记；jumpBufferTimer 保留至 0.12s 窗口结束，保证提前按键落地瞬跳
      jumpQueued = false;
    } else if (waterSplashActive || footInVortex) {
      jumpQueued = false;
      jumpBufferTimer = 0;
    }
    if (jumpBufferTimer > 0) {
      jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    }

    // 空中按住 W 贴近高台/墙沿时自动扒边抓取（冲关街机模式下禁止强制扒边打断心流）
    if (!coursePhysics?.noForcedHang && !footInVortex && !parkour && !grounded && !indoorLocked && stumbleTimer <= 0 && !waterSplashActive && velY < 3.5 && (keys.has('KeyW') || keys.has('ArrowUp'))) {
      const autoProbe = probeParkourAhead(Math.sin(facing), Math.cos(facing));
      if (autoProbe?.type === 'climb') {
        const dh = autoProbe.topY - pos.y;
        if (dh >= 1.0 && dh <= 2.35) {
          airDiveUsed = false;
          diveLandingGrace = 0;
          startHang(autoProbe);
        }
      }
    }

    // 4) 水平移动 + 碰撞 + 地面 + 跑酷物理步进
    const px = pos.x;
    const pz = pos.z;
    if (indoorLocked) {
      parkour = null;
      canParkourHint = null;
    }
    if (indoorLocked && indoorBounds) {
      let nx = px + vel.x * dt;
      let nz = pz + vel.y * dt;
      if (Number.isFinite(indoorBounds.minX) && Number.isFinite(indoorBounds.maxX)) {
        nx = THREE.MathUtils.clamp(nx, indoorBounds.minX, indoorBounds.maxX);
      }
      if (Number.isFinite(indoorBounds.minZ) && Number.isFinite(indoorBounds.maxZ)) {
        nz = THREE.MathUtils.clamp(nz, indoorBounds.minZ, indoorBounds.maxZ);
      }
      // Sweep each axis from the previous position so a diagonal input slides along the wall.
      // 高度分层障碍：仅当玩家当前垂向跨度 [pos.y + 0.10, pos.y + 1.62] 与障碍 [yMin, yMax] 重叠时阻挡
      const refY = pos.y;
      const blockers = indoorBounds.obstacles;
      if (blockers) {
        for (const b of blockers) {
          if (!isIndoorObstacleActiveAtY(b, refY)) continue;
          if (pz <= b.minZ - RADIUS || pz >= b.maxZ + RADIUS) continue;
          if (px <= b.minX - RADIUS) nx = Math.min(nx, b.minX - RADIUS);
          if (px >= b.maxX + RADIUS) nx = Math.max(nx, b.maxX + RADIUS);
        }
        for (const b of blockers) {
          if (!isIndoorObstacleActiveAtY(b, refY)) continue;
          if (nx <= b.minX - RADIUS || nx >= b.maxX + RADIUS) continue;
          if (pz <= b.minZ - RADIUS) nz = Math.min(nz, b.minZ - RADIUS);
          if (pz >= b.maxZ + RADIUS) nz = Math.max(nz, b.maxZ + RADIUS);
        }
        // 若起点已因传送/进门处于室内家具 AABB 内部，沿最小穿透轴推出，避免绕过碰撞
        for (const b of blockers) {
          if (!isIndoorObstacleActiveAtY(b, refY)) continue;
          const loX = b.minX - RADIUS;
          const hiX = b.maxX + RADIUS;
          const loZ = b.minZ - RADIUS;
          const hiZ = b.maxZ + RADIUS;
          if (nx > loX && nx < hiX && nz > loZ && nz < hiZ) {
            const pL = nx - loX;
            const pR = hiX - nx;
            const pB = nz - loZ;
            const pF = hiZ - nz;
            const m = Math.min(pL, pR, pB, pF);
            if (m === pL) nx = loX;
            else if (m === pR) nx = hiX;
            else if (m === pB) nz = loZ;
            else nz = hiZ;
          }
        }
        if (Number.isFinite(indoorBounds.minX) && Number.isFinite(indoorBounds.maxX)) {
          nx = THREE.MathUtils.clamp(nx, indoorBounds.minX, indoorBounds.maxX);
        }
        if (Number.isFinite(indoorBounds.minZ) && Number.isFinite(indoorBounds.maxZ)) {
          nz = THREE.MathUtils.clamp(nz, indoorBounds.minZ, indoorBounds.maxZ);
        }
      }
      pos.x = nx;
      pos.z = nz;
      const surf = sampleIndoorSurface(nx, nz, refY, indoorBounds, indoorFloorY);
      const targetY = surf.floorY;
      const ceilY = surf.ceilingY;
      lastIndoorCeilingY = ceilY;
      const prevGrounded = grounded;
      if (grounded && velY <= 0) {
        if (targetY >= refY - 0.42) {
          pos.y = targetY;
          grounded = true;
          velY = 0;
          landed = false;
        } else {
          // 从无护栏高台迈出时平滑重力下落，绝不瞬移
          grounded = false;
          velY -= GRAVITY * dt;
          pos.y = refY + velY * dt;
          if (pos.y <= targetY) {
            pos.y = targetY;
            velY = 0;
            grounded = true;
            landed = true;
          } else {
            landed = false;
          }
        }
      } else {
        velY -= GRAVITY * dt;
        pos.y = refY + velY * dt;
        if (ceilY !== null && pos.y + AVATAR_HEIGHT > ceilY) {
          pos.y = Math.max(targetY, ceilY - AVATAR_HEIGHT);
          if (velY > 0) velY = 0;
        }
        if (pos.y <= targetY) {
          pos.y = targetY;
          velY = 0;
          grounded = true;
          landed = !prevGrounded;
        } else {
          grounded = false;
          landed = false;
        }
      }
      wallKickUsed = false;
    } else if (parkour && parkour.state === 'vault') {
      parkour.t += dt;
      const u = Math.min(1, parkour.t / parkour.dur);
      const ease = u * u * (3 - 2 * u);
      const vx = THREE.MathUtils.lerp(parkour.startX, parkour.endX, ease);
      const vz = THREE.MathUtils.lerp(parkour.startZ, parkour.endZ, ease);
      const baseY = THREE.MathUtils.lerp(parkour.startY, parkour.endY, ease);
      const arcBoost = Math.max(0, parkour.apexY - baseY);
      const vy = baseY + 4 * u * (1 - u) * arcBoost;
      if (
        collision?.isPointInsideAnyBuilding?.(vx, vz, RADIUS * 0.8) &&
        vy <= groundAt(vx, vz) + 2.6
      ) {
        parkour = null;
        vel.set(0, 0);
        velY = 0;
      } else {
        pos.set(vx, vy, vz);
        facing = Math.atan2(parkour.dirX, parkour.dirZ);
        landed = false;
        if (u >= 1) {
          pos.set(parkour.endX, parkour.endY, parkour.endZ);
          if (parkour.dropOff) {
            const dropSpd = Math.min(parkour.carrySpeed, 4.4);
            vel.set(parkour.dirX * dropSpd, parkour.dirZ * dropSpd);
            grounded = false;
            velY = -1.2;
            coyoteTimer = 0;
            footFallPeakY = Math.max(footFallPeakY, parkour.apexY, parkour.startY);
            parkour = null;
          } else {
            vel.set(parkour.dirX * parkour.carrySpeed, parkour.dirZ * parkour.carrySpeed);
            grounded = true;
            wallKickUsed = false;
            airDiveUsed = false;
            coyoteTimer = COYOTE_TIME;
            velY = 0;
            footFallPeakY = pos.y;
            getSound()?.playLand?.(2.6, curSurface);
            parkour = null;
          }
        }
      }
    } else if (parkour && parkour.state === 'hang') {
      parkour.t += dt;
      vel.set(0, 0);
      velY = 0;
      grounded = false;
      footFallPeakY = pos.y;
      landed = false;
      facing = Math.atan2(parkour.dirX, parkour.dirZ);
      if (keys.has('KeyS') || keys.has('ArrowDown')) {
        parkour = null;
        velY = -0.5;
      } else if ((keys.has('KeyW') || keys.has('ArrowUp') || parkour.wantMantle) && parkour.t >= 0.12) {
        startMantle(parkour);
      }
    } else if (parkour && parkour.state === 'mantle') {
      parkour.t += dt;
      const u = Math.min(1, parkour.t / parkour.dur);
      facing = Math.atan2(parkour.dirX, parkour.dirZ);
      landed = false;
      let mx = pos.x;
      let my = pos.y;
      let mz = pos.z;
      if (u < 0.55) {
        const k = u / 0.55;
        const ek = k * k * (3 - 2 * k);
        mx = THREE.MathUtils.lerp(parkour.startX, (parkour.startX + parkour.endX) * 0.5, ek * 0.45);
        mz = THREE.MathUtils.lerp(parkour.startZ, (parkour.startZ + parkour.endZ) * 0.5, ek * 0.45);
        my = THREE.MathUtils.lerp(parkour.startY, parkour.topY, ek);
      } else {
        const k = (u - 0.55) / 0.45;
        const ek = k * k * (3 - 2 * k);
        const midX = THREE.MathUtils.lerp(parkour.startX, (parkour.startX + parkour.endX) * 0.5, 0.45);
        const midZ = THREE.MathUtils.lerp(parkour.startZ, (parkour.startZ + parkour.endZ) * 0.5, 0.45);
        mx = THREE.MathUtils.lerp(midX, parkour.endX, ek);
        mz = THREE.MathUtils.lerp(midZ, parkour.endZ, ek);
        my = THREE.MathUtils.lerp(parkour.topY, parkour.endY, ek);
      }
      if (
        collision?.isPointInsideAnyBuilding?.(mx, mz, RADIUS * 0.8) &&
        my <= groundAt(mx, mz) + 2.6
      ) {
        parkour = null;
        vel.set(0, 0);
        velY = 0;
      } else {
        pos.set(mx, my, mz);
        if (u >= 1) {
          pos.set(parkour.endX, parkour.endY, parkour.endZ);
          vel.set(parkour.dirX * 3.2, parkour.dirZ * 3.2);
          grounded = true;
          footFallPeakY = pos.y;
          wallKickUsed = false;
          airDiveUsed = false;
          stumbleFreeFlight = false;
          coyoteTimer = coursePhysics?.coyoteTime ?? COYOTE_TIME;
          velY = 0;
          getSound()?.playLand?.(2.4, curSurface);
          parkour = null;
        }
      }
    } else if (parkour && parkour.state === 'dive') {
      parkour.t += dt;
      const bodyH = AIR_DIVE_BODY_H;
      let caughtLedge = false;
      if (!indoorLocked && velY < 3.5) {
        const diveProbe = probeParkourAhead(parkour.dirX, parkour.dirZ);
        if (diveProbe?.type === 'climb') {
          const dh = diveProbe.topY - pos.y;
          if (dh >= 0.7 && dh <= 2.35) {
            airDiveUsed = false;
            diveLandingGrace = 0;
            startHang(diveProbe);
            caughtLedge = true;
          }
        }
      }
      if (!caughtLedge) {
        const nextX = px + vel.x * dt;
        const nextZ = pz + vel.y * dt;
        const res = move(px, pos.y, pz, nextX, nextZ, RADIUS, 0.25, {
          bodyH,
          guard: false,
        });
        pos.x = res.x;
        pos.z = res.z;
        const groundY = res.y;
        landed = false;
        velY -= GRAVITY * dt;
        const nextY = pos.y + velY * dt;
        if (
          velY > 0 &&
          obstacleGrid &&
          obstacleGrid.blockedAt(pos.x, pos.z, RADIUS * 0.72, pos.y + bodyH - 0.04, nextY + bodyH + 0.06)
        ) {
          velY = 0;
        } else {
          pos.y = nextY;
        }
        facing = Math.atan2(parkour.dirX, parkour.dirZ);
        if (pos.y <= groundY && velY <= 0) {
          const landSpd = Math.hypot(vel.x, vel.y);
          pos.y = groundY;
          velY = 0;
          grounded = true;
          wallKickUsed = false;
          airDiveUsed = false;
          stumbleFreeFlight = false;
          coyoteTimer = coursePhysics?.coyoteTime ?? COYOTE_TIME;
          getSound()?.playLand?.(3.2, curSurface);
          startSlide(parkour.dirX, parkour.dirZ, Math.max(landSpd * 0.85, 4.2), {
            dur: AIR_DIVE_BELLY_SLIDE_DUR,
            belly: true,
          });
        } else if (parkour.t >= parkour.dur) {
          diveLandingGrace = 0.35;
          parkour = null;
        }
        applyDynamicPlatformSupport(dt, bodyH);
      }
    } else if (parkour && (parkour.state === 'slide' || parkour.state === 'roll')) {
      parkour.t += dt;
      const isSlide = parkour.state === 'slide';
      const decay = isSlide ? (parkour.belly ? 3.2 : 2.5) : 1.8;
      parkour.speed *= Math.exp(-decay * dt);
      if (grounded && activePlatformSurf) {
        const ssX = Number(activePlatformSurf.slopeSlideX) || 0;
        const ssZ = Number(activePlatformSurf.slopeSlideZ) || 0;
        if (Math.abs(ssX) > 1e-4 || Math.abs(ssZ) > 1e-4) {
          parkour.speed = Math.max(0, parkour.speed + (ssX * parkour.dirX + ssZ * parkour.dirZ) * dt);
        }
      }
      const bodyH = isSlide ? (parkour.belly ? AIR_DIVE_BODY_H : 0.78) : 0.95;
      const nextX = px + parkour.dirX * parkour.speed * dt;
      const nextZ = pz + parkour.dirZ * parkour.speed * dt;
      const res = move(px, pos.y, pz, nextX, nextZ, RADIUS, STEP_UP, {
        bodyH,
        guard: grounded && velY <= 0,
      });
      pos.x = res.x;
      pos.z = res.z;
      const groundY = res.y;
      landed = false;
      if (grounded) {
        if (groundY < pos.y - 0.45) {
          grounded = false;
          velY = 0;
        } else {
          pos.y = groundY;
        }
      }
      if (!grounded) {
        velY -= GRAVITY * dt;
        const nextY = pos.y + velY * dt;
        if (
          velY > 0 &&
          obstacleGrid &&
          obstacleGrid.blockedAt(pos.x, pos.z, RADIUS * 0.72, pos.y + bodyH - 0.04, nextY + bodyH + 0.06)
        ) {
          velY = 0;
        } else {
          pos.y = nextY;
        }
        if (pos.y <= groundY && velY <= 0) {
          const fallDrop = footFallPeakY - groundY;
          pos.y = groundY;
          velY = 0;
          grounded = true;
          footFallPeakY = groundY;
          wallKickUsed = false;
          airDiveUsed = false;
          const isRiverRushPad = Boolean(
            activePlatformSurf &&
              typeof activePlatformSurf.surfaceName === 'string' &&
              activePlatformSurf.surfaceName.includes('RiverRush')
          );
          const exemptAntiGrav = antiGravSafeFallTimer > 0;
          antiGravSafeFallTimer = 0;
          if (fallDrop >= HIGH_FALL_KO_DROP && !exemptAntiGrav && !indoorLocked && !waterSplashActive && !res.inWaterBlocked && !isRiverRushPad) {
            triggerHighFallCrashKO(fallDrop);
            return;
          }
        }
      }
      applyDynamicPlatformSupport(dt, bodyH);
      if (parkour) {
        vel.set(parkour.dirX * parkour.speed, parkour.dirZ * parkour.speed);
        facing = Math.atan2(parkour.dirX, parkour.dirZ);
        if (parkour.t >= parkour.dur || (isSlide && parkour.speed < 1.3)) {
          parkour = null;
        }
      }
    } else {
      if (parkour?.state === 'wallkick') {
        parkour.t += dt;
        if (parkour.t >= parkour.dur) parkour = null;
      }
      const belt = grounded && sampleBelt ? sampleBelt(px,pos.y,pz,mapCtx) : null;
      const nextX = px + (vel.x + (belt?.x ?? 0)) * dt;
      const nextZ = pz + (vel.y + (belt?.z ?? 0)) * dt;
      const bodyH = crouch ? 1.2 : AVATAR_HEIGHT;
      const wetExit = activePlatformSurf?.surfaceType === 'water_slide' ||
        activePlatformSurf?.surfaceType === 'diving_board';
      const res = move(px, pos.y, pz, nextX, nextZ, RADIUS, grounded ? STEP_UP : 0.25, {
        bodyH,
        guard: grounded && velY <= 0 && !wetExit,
      });
      pos.x = res.x;
      pos.z = res.z;
      const groundY = res.y;
      landed = false;
      if (grounded) {
        wallKickUsed = false;
        airDiveUsed = false;
        footFallPeakY = pos.y;
        antiGravSafeFallTimer = 0;
        if (groundY < pos.y - 0.45) {
          grounded = false; // 走下台沿：开始下落
          velY = 0;
        } else if (groundY > pos.y) {
          pos.y += (groundY - pos.y) * Math.min(1, dt * 20); // 上台阶平滑抬升
        } else {
          pos.y = groundY;
        }
      }
      if (!grounded) {
        if (footInVortex) {
          footFallPeakY = pos.y;
          const targetY = keys.has('Space')
            ? footUpdraft.maxY
            : keys.has('KeyC')
              ? Math.max(footUpdraft.baseY + 4, pos.y - 16)
              : footUpdraft.targetCruiseY + Math.sin(performance.now() * 0.0022) * 2.2;
          const desiredVelY = THREE.MathUtils.clamp((targetY - pos.y) * 0.65, -8.5, 19.5);
          velY += (desiredVelY - velY) * Math.min(1, dt * 4.5);
        } else if (antiGravSafeFallTimer > 0) {
          antiGravSafeFallTimer = Math.max(0, antiGravSafeFallTimer - dt);
          velY -= GRAVITY * 0.34 * dt;
          if (velY < -7.2) velY = -7.2;
          footFallPeakY = pos.y;
        } else {
          if (pos.y > footFallPeakY) footFallPeakY = pos.y;
          velY -= (coursePhysics?.gravity ?? GRAVITY) * dt;
        }
        const nextY = pos.y + velY * dt;
        if (
          velY > 0 &&
          obstacleGrid &&
          obstacleGrid.blockedAt(pos.x, pos.z, RADIUS * 0.72, pos.y + bodyH - 0.04, nextY + bodyH + 0.06)
        ) {
          velY = 0;
        } else {
          pos.y = nextY;
          if (!footInVortex && antiGravSafeFallTimer <= 0 && pos.y > footFallPeakY) footFallPeakY = pos.y;
        }
        if (pos.y <= groundY && velY <= 0) {
          const impactV = Math.abs(velY);
          const fallDrop = footFallPeakY - groundY;
          const exemptAntiGrav = antiGravSafeFallTimer > 0 || footInVortex;
          pos.y = groundY;
          if (velY < -4 && !exemptAntiGrav) landed = true;
          velY = 0;
          grounded = !footInVortex;
          footFallPeakY = groundY;
          antiGravSafeFallTimer = 0;
          wallKickUsed = false;
          airDiveUsed = false;
          stumbleFreeFlight = false;
          coyoteTimer = coursePhysics?.coyoteTime ?? COYOTE_TIME;
          if (parkour?.state === 'wallkick') parkour = null;
          const isRiverRushPad = Boolean(
            activePlatformSurf &&
              typeof activePlatformSurf.surfaceName === 'string' &&
              activePlatformSurf.surfaceName.includes('RiverRush')
          );
          if (fallDrop >= HIGH_FALL_KO_DROP && !exemptAntiGrav && !indoorLocked && !waterSplashActive && !res.inWaterBlocked && !isRiverRushPad) {
            diveLandingGrace = 0;
            triggerHighFallCrashKO(fallDrop);
            return;
          }
          if (impactV > 1.8) getSound()?.playLand?.(impactV, curSurface);
          if (diveLandingGrace > 0 && !parkour && !indoorLocked && !waterSplashActive && stumbleTimer <= 0) {
            const landSpd = Math.hypot(vel.x, vel.y);
            startSlide(diveDirX, diveDirZ, Math.max(landSpd * 0.85, 4.2), {
              dur: AIR_DIVE_BELLY_SLIDE_DUR,
              belly: true,
            });
          }
          diveLandingGrace = 0;
        }
      }
      applyDynamicPlatformSupport(dt, bodyH);
    }

    // 低频 0.1s 探测前方是否有可翻越/可攀爬障碍供提示使用
    parkourProbeTimer -= dt;
    if (parkourProbeTimer <= 0) {
      parkourProbeTimer = 0.1;
      canParkourHint = !indoorLocked && !parkour ? probeParkourAhead(Math.sin(facing), Math.cos(facing)) : null;
    }
    const moved = Math.hypot(pos.x - px, pos.z - pz) / Math.max(dt, 1e-4);
    measuredSpeed += (moved - measuredSpeed) * Math.min(1, dt * 12);

    // 步行/跑步脚步声节拍（每半个步态周期踩实发声一次）
    if (grounded && measuredSpeed > 0.65 && slideYaw === null) {
      const runK = THREE.MathUtils.smoothstep(measuredSpeed, 2.6, 4.2);
      const sprintK = THREE.MathUtils.smoothstep(measuredSpeed, 5.6, 7.2);
      const stepRate = (THREE.MathUtils.lerp(1.65, 2.55, runK) + sprintK * 0.35) * 2.0;
      const prevBeat = Math.floor(stepPhase);
      stepPhase += dt * stepRate;
      if (Math.floor(stepPhase) > prevBeat) {
        getSound()?.playFootstep?.(curSurface, measuredSpeed > 3.2);
      }
    } else if (!grounded) {
      stepPhase = 0;
    }

    tickHazardAudio(dt);
    pushSoundUpdate(dt);

    group.position.copy(pos);
    avatar.rotation.y = facing;
    if (emote) tickEmote(dt);
    const parkourPayload = buildAvatarParkourPayload();
    avatar.userData.animate(dt, {
      speed: measuredSpeed, grounded, velY, turnRate, landed, crouch: crouchW, emote, parkour: parkourPayload,
      contactShadow: grounded && !indoorLocked && !waterSplashActive && !parkourPayload,
    });
    const tempThirdPre = view === 'first' && !(indoorLocked && indoorForceFirstPerson) && emote && !FP_GESTURES.has(emote.def.id);
    updateUmbrellaVisuals(dt, { allowArmPose: true, hideInFirstPerson: !cameraOverride && view === 'first' && !tempThirdPre });
    // 停车态仅更新已部署在场载具的灯效（未部署在库载具零计算开销）
    if (B.deployed) {
      // 九号蓝牙靠近自动感应解锁（步行靠近 4.5m 内自动闪灯迎宾 + 播专属双音提示，12s 冷却防刷屏）
      if (!indoorLocked && !isMotocompoActive() && activeBikeId === 'ninebot') {
        const dNinebot = Math.hypot(B.x - pos.x, B.z - pos.z);
        const sameLevel = Math.abs(B.y - pos.y) < 2.2;
        if (sameLevel && dNinebot <= 4.5) {
          if (!wasNearParkedNinebot && ninebotUnlockCooldown <= 0) {
            ninebotUnlockCooldown = 12.0;
            twoWheelers.ninebot?.pulseUnlock?.();
            getSound()?.playNinebotUnlock?.();
          }
          wasNearParkedNinebot = true;
        } else if (!sameLevel || dNinebot > 5.8) {
          wasNearParkedNinebot = false;
        }
      }
      syncBike(dt);
    }
    if (C.deployed) syncCar(dt);

    // 步行态超距（> 200m）自动收回入库（每 0.3s 节流检测；作者开启多车同框时暂停）
    if (!allowMultiVehicle && (B.deployed || C.deployed)) {
      autoRecallCheckT -= dt;
      if (autoRecallCheckT <= 0) {
        autoRecallCheckT = 0.3;
        checkAutoRecall('distance');
      }
    }

    // 车旁提示：靠近电动车 / 四轮车时优先分层展示特色功能键（G）与上车键（E），彻底防误触
    const nearest = indoorLocked ? null : findNearestVehicleInRange(MOUNT_RANGE_BIKE, MOUNT_RANGE_CAR);
    const acc = getParkedAccessoryInfo();
    const accDriveLabel =
      activeCarId === 'nightvan'
        ? '驾驶夜宵车'
        : activeCarId === 'flowertruck'
          ? '驾驶花铺小卡'
          : activeCarId === 'yepcamp'
            ? '驾驶窑埠露营车'
            : activeCarId === 'citymoto'
              ? '驾驶 Honda City'
              : '驾驶' + (getVehicleDef(activeCarId)?.name || getActiveCarLabel());
    if (parkour?.state === 'hang') {
      syncPrompt('parkour-hang', [
        { key: 'W / Space', label: '撑身上墙', accent: true },
        { key: 'C', label: '松手落下' },
      ]);
    } else if (acc?.atZone) {
      syncPrompt('acc-zone-' + activeCarId + '-' + acc.action, [
        { key: 'G / E', label: acc.action, accent: true },
        { label: '靠近车门按 E 上车' },
      ]);
    } else if (acc?.nearCar && (nearest === activeCarId || nearest === null)) {
      syncPrompt('acc-near-' + activeCarId + '-' + acc.action, [
        { key: 'E', label: accDriveLabel },
        { key: 'G', label: acc.action, accent: true },
      ]);
    } else if (nearest && collectorFactories[nearest]) {
      const items = [{ key: 'E', label: '驾驶' + getVehicleDef(nearest).name }];
      syncPrompt('mount-' + nearest, items);
    } else if (B.deployed && B.tippedOver && (nearest === 'motocompo' || (nearest && isTwoWheeler(nearest)))) {
      const pickupLabel = activeBikeId === 'ninebot' && !isMotocompoActive() ? '扶起电驴' : '扶起爱车';
      syncPrompt('pickup-bike-' + nearest, [{ key: 'E', label: pickupLabel, accent: true }]);
    } else if (nearest === 'motocompo') syncPrompt('mount-moto', [{ key: 'E', label: '骑 Motocompo' }]);
    else if (nearest === 'yepcamp') syncPrompt('mount-camp', campMountPrompt);
    else if (nearest === 'nightvan') syncPrompt('mount-nightvan', vanMountPrompt);
    else if (nearest === 'e100') syncPrompt('mount-e100', e100MountPrompt);
    else if (nearest === 'flowertruck') syncPrompt('mount-flowertruck', flowerMountPrompt);
    else if (nearest === 'ae86') syncPrompt('mount-car', PROMPT_MOUNT_CAR);
    else if (nearest === 'ninebot') syncPrompt('mount-bike', PROMPT_MOUNT_BIKE);
    else if (nearest && isTwoWheeler(nearest)) {
      syncPrompt('mount-' + nearest, [
        { key: 'E', label: '骑上 ' + getActiveBikeLabel() },
        { key: 'L', label: '车灯' },
        { key: 'X', label: '双闪' },
      ]);
    }
    else if (canParkourHint?.type === 'vault') syncPrompt('parkour-vault', [{ key: 'Space', label: '翻越障碍', accent: true }]);
    else if (canParkourHint?.type === 'climb') syncPrompt('parkour-climb', [{ key: 'Space', label: '攀爬翻墙', accent: true }]);
    else syncPrompt('none', null);

    // 第一人称下：常态显示清爽的 FirstPersonArms 视角双手（走路摆臂/手势全覆盖）；无人机等外部相机接管时强制隐藏视角双手防止跟随起飞
    const tempThird = view === 'first' && !(indoorLocked && indoorForceFirstPerson) && emote && !FP_GESTURES.has(emote.def.id);
    sanitizePhysicsAndCamera();
    if (!cameraOverride && view === 'first' && !tempThird) {
      let eyeY = pos.y + avatar.userData.standingEyeHeight - (slideYaw !== null ? .49 : crouchW * 0.32);
      if (indoorLocked && Number.isFinite(lastIndoorCeilingY)) {
        eyeY = Math.min(eyeY, lastIndoorCeilingY - 0.14);
      }
      _fpEye.set(pos.x + Math.sin(facing) * 0.03, eyeY, pos.z + Math.cos(facing) * 0.03);
      updateFirstPerson(dt, _fpEye, facing, slideYaw !== null ? .16 : 0);
      syncFirstPersonVisibility(true, true);
      fpArms.update(
        dt,
        {
          speed: measuredSpeed,
          relaxed: indoorBounds?.relaxedHands || onLuobozhou(pos.x, pos.z),
          grounded,
          crouch: crouchW,
          gesture: emote ? emote.def.id : null,
          gestureT: emote ? emote.t : 0,
          gestureW: emote ? emote.w : 0,
          parkour: parkourPayload,
        },
        engine.camera
      );
    } else {
      if (tempThird && pivotS.distanceTo(pos) < 1.0) pivotS.set(pos.x, pos.y + 1.55, pos.z);
      const frame=propFraming(dt,mode==='foot'&&!indoorLocked&&!cameraOverride&&!photo&&!externalRide&&!tempThird&&camPitch>=-.14);
      updateCamera(dt, pos.x, pos.y, pos.z, camDist*(1-.17*frame), 1.55 - crouchW*.3, .35+.921*frame, false, frame);
      syncFirstPersonVisibility(false, false);
      // 外街步行时贴近橱窗或檐柱，追尾镜头可能退到肩膀内侧。
      // 只隐藏本机镜头前的自己，越过转角自动恢复。保留原第一人称、驾驶、合照与室内规则。
      compressedWalkView = mode==='foot' && !indoorLocked && !cameraOverride && !photo &&
        !externalRide && !tempThird && curDist < (compressedWalkView ? 1.47 : 1.18);
      if(compressedWalkView)avatar.visible=false;
    }
    syncSightlineVehicleVisibility();
  }

  // 表情动作计时与淡入淡出
  function tickEmote(dt) {
    emote.t += dt;
    const d = emote.def.duration;
    if (emote.stopping) {
      emote.w -= dt / 0.2;
      if (emote.w <= 0) emote = null;
      return;
    }
    if (!emote.def.loop && d && emote.t >= d - 0.25) emote.stopping = true;
    emote.w = Math.min(1, emote.w + dt / 0.2);
  }

  function tickVisuals(dt) {
    const step = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.05);
    updateShelterProbe(step);
    if (B.deployed) syncBike(step);
    if (C.deployed) syncCar(step);
    if (mode === 'foot') {
      if (emote) tickEmote(step);
      if (waterSplashActive) waterSplashT += step;
      if (stumbleTimer > 0) {
        stumbleTimer = Math.max(0, stumbleTimer - step);
        stumbleT += step;
      }
      avatar.userData?.animate?.(step, {
        speed: 0,
        grounded: !waterSplashActive,
        velY: 0,
        turnRate: 0,
        landed: false,
        crouch: crouchW,
        emote,
        parkour: buildAvatarParkourPayload(),
      });
      updateUmbrellaVisuals(step, { allowArmPose: true, hideInFirstPerson: false });
    } else if (mode === 'ride') {
      animateVehicleOccupants(step, 'ninebot');
      updateUmbrellaVisuals(step, { allowArmPose: false, hideInFirstPerson: true });
    } else if (mode === 'drive') {
      animateVehicleOccupants(step, 'ae86');
      updateUmbrellaVisuals(step, { allowArmPose: false, hideInFirstPerson: true });
    }
    syncSightlineVehicleVisibility();
  }

  function setEnabled(on, opts = {}) {
    enabled = !!on;
    const keepAvatarVisible = Boolean(opts && opts.keepAvatarVisible);
    if (!enabled && !cameraOverride) {
      engine.camera.fov = FOV_FREE;
      engine.camera.updateProjectionMatrix();
    }
    group.visible = enabled || keepAvatarVisible || mode === 'ride' || mode === 'drive';
    keys.clear();
    if (!enabled) {
      resetSpeedFeedback();
      syncFirstPersonVisibility(false, false);
      if (keepAvatarVisible) {
        avatar.visible = true;
        avatar.userData?.setHeadVisible?.(true);
        avatar.userData?.setArmsVisible?.(true);
        avatar.userData?.setTorsoVisible?.(true);
        avatar.userData?.setUpperArmsVisible?.(true);
      }
      syncPrompt('none', null);
      if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
    } else {
      avatar.visible = true;
      const d = engine.camera.getWorldDirection(new THREE.Vector3());
      camYaw = Math.atan2(d.x, d.z);
      pivotS.set(pos.x, pos.y + 1.55, pos.z);
      _overheadState.lastRayX = Infinity;
      _overheadState.lastRayY = Infinity;
      _overheadState.lastRayZ = Infinity;
      _overheadState.rayTimer = 0;
      curDist = camDist;
      scheduleIdleStarterPrewarm();
    }
  }

  function setInputLocked(on) {
    inputLocked = !!on;
    if (inputLocked) {
      clearAllKeys();
      input?.cancelDrag();
      if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
    }
  }

  function setMovementLocked(locked) {
    movementLocked = !!locked;
    if (movementLocked) {
      clearAllKeys();
      input?.cancelDrag();
      vel.set(0, 0);
      if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
    }
  }

  function teleport(x, z, y = null, opts = null) {
    if (crashLaunch) abortCrashLaunch();
    if (pickupBike) abortBikePickup();
    if (externalRide && !(opts && opts.keepExternalRide)) {
      externalRide.onTeleport?.();
    }
    if (y && typeof y === 'object') {
      opts = y;
      y = Number.isFinite(opts.y) ? opts.y : null;
    }
    if (indoorLocked && !opts?.fromIndoorManager && !opts?.keepIndoorZone) {
      const inCurBounds = Boolean(
        indoorBounds &&
        Number.isFinite(y) &&
        (!Number.isFinite(indoorBounds.minX) || x >= indoorBounds.minX - 0.5) &&
        (!Number.isFinite(indoorBounds.maxX) || x <= indoorBounds.maxX + 0.5) &&
        (!Number.isFinite(indoorBounds.minZ) || z >= indoorBounds.minZ - 0.5) &&
        (!Number.isFinite(indoorBounds.maxZ) || z <= indoorBounds.maxZ + 0.5) &&
        (!Number.isFinite(indoorBounds.minY) || y >= indoorBounds.minY - 1.2) &&
        (!Number.isFinite(indoorBounds.maxY) || y <= indoorBounds.maxY + 1.5)
      );
      if (opts?.exitIndoor === true || !inCurBounds) {
        beforeTeleportHandler?.(x, z, y, opts);
        if (indoorLocked) setIndoorLock(false);
      }
    }
    resetFootActionStates();
    wallKickUsed = false;
    let p =
      (opts?.exact || indoorLocked) && Number.isFinite(y)
        ? { x, z, y }
        : indoorLocked
          ? { x, z, y: Number.isFinite(indoorFloorY) ? indoorFloorY : pos.y }
          : collision && collision.getSafeSpawnPoint
            ? collision.getSafeSpawnPoint(x, z, y)
            : { x, z, y: Number.isFinite(y) ? y : groundAt(x, z) };
    obstacleGrid?.warmAround?.(p.x, p.z);
    // 二次 3D 障碍网格避让兜底：若 getSafeSpawnPoint 落点恰卡在 3D 柱体/栏杆/地标墙体内，螺旋微调至完全净空的可行走地砖
    if (!opts?.exact && !indoorLocked && obstacleGrid && typeof obstacleGrid.blockedAt === 'function') {
      if (obstacleGrid.blockedAt(p.x, p.z, 0.44, p.y + 0.18, p.y + 1.65)) {
        const rings = [1.5, 3.0, 4.8, 7.0, 9.5];
        let foundClear = false;
        for (let ri = 0; ri < rings.length && !foundClear; ri++) {
          const rad = rings[ri];
          for (let di = 0; di < 12; di++) {
            const ang = (di / 12) * Math.PI * 2;
            const cx = p.x + Math.cos(ang) * rad;
            const cz = p.z + Math.sin(ang) * rad;
            const cand = collision?.getSafeSpawnPoint
              ? collision.getSafeSpawnPoint(cx, cz, p.y)
              : { x: cx, z: cz, y: groundAt(cx, cz) };
            if (!cand || Math.abs(cand.y - p.y) > 2.8) continue;
            obstacleGrid.warmAround?.(cand.x, cand.z, 12);
            if (!obstacleGrid.blockedAt(cand.x, cand.z, 0.44, cand.y + 0.18, cand.y + 1.65)) {
              p = cand;
              foundClear = true;
              break;
            }
          }
        }
      }
    }
    const hasYaw = Boolean(opts && Number.isFinite(opts.yaw));
    if (mode === 'drive') {
      C.x = p.x;
      C.y = p.y;
      C.z = p.z;
      if (hasYaw) C.heading = opts.yaw;
      C.speed = 0;
      C.velY = 0;
      C.grounded = true;
      C.driftSlip = 0;
      C.driftDir = 0;
      C.driftTime = 0;
      C.bodyRoll = 0;
      C.drifting = false;
      driftSmoke.clear();
      updateCarSlope(1, true);
      syncCar(0);
    } else if (mode === 'ride') {
      B.x = p.x;
      B.y = p.y;
      B.z = p.z;
      if (hasYaw) B.heading = opts.yaw;
      B.speed = 0;
      B.velY = 0;
      B.grounded = true;
      syncBike(0);
    }
    pos.set(p.x, p.y, p.z);
    if (hasYaw) {
      facing = opts.yaw;
      camYaw = opts.yaw;
    }
    if (opts && Number.isFinite(opts.pitch)) {
      camPitch = THREE.MathUtils.clamp(opts.pitch, -0.82, 1.1);
    }
    group.position.copy(pos);
    vel.set(0, 0);
    velY = 0;
    grounded = true;
    footFallPeakY = pos.y;
    antiGravActive = false;
    antiGravSafeFallTimer = 0;
    pivotS.set(pos.x, pos.y + 1.55, pos.z);
    _overheadState.lastRayX = Infinity;
    _overheadState.lastRayY = Infinity;
    _overheadState.lastRayZ = Infinity;
    _overheadState.rayTimer = 0;
    _overheadState.lastFrameSeq = -1;
    if (mode === 'foot' && !allowMultiVehicle && !indoorLocked) {
      checkAutoRecall('teleport');
    }
    if (enabled && !(opts && opts.silent)) {
      getSound()?.playTeleport?.();
    }
  }

  // 开局默认 0 辆车在场（全部两轮与四轮载具按需懒加载构造，按 U 从柳州车库召唤）
  B.deployed = false;
  C.deployed = false;
  B.headlightsOn = false;
  B.hazardsOn = false;
  C.headlightsOn = false;
  C.hazardsOn = false;
  C.engineRunning = false;
  C.popupProgress = 0;

  return {
    group,
    get avatar() {
      return avatar;
    },
    get bike() { return bike; },
    get car() {
      return getActiveCar();
    },
    get ae86() {
      return ensureFourWheeler('ae86');
    },
    getActiveStallStatus,
    setExternalImpulse,
    triggerStumble,
    triggerKnockoutLaunch,
    setCoursePhysics,
    getVelocity,
    setWaterSplashState,
    setPoolSwimSampler: (fn) => {
      poolSwimSampler = typeof fn === 'function' ? fn : null;
    },
    setPoolSwimRippleHandler: (fn) => {
      poolSwimRippleHandler = typeof fn === 'function' ? fn : null;
    },
    isSwimming: () => swimming,
    getSwimState: () => ({
      swimming,
      swimSprint,
      waterY: swimWaterY,
      floorY: swimFloorY,
      deckY: swimDeckY,
      nearEdge: swimNearEdge,
      basinId: swimBasinId,
      dive: swimming ? swimDive : 0,
      canDive: swimming && swimCanDive,
    }),
    getParkourState,
    setDrunkLevel: (lv) => {
      drunkLevel = THREE.MathUtils.clamp(Number(lv) || 0, 0, 100);
    },
    getDrunkLevel: () => drunkLevel,
    setCameraEffects,
    update,
    tickVisuals,
    setEnabled,
    setIndoorLock,
    setExternalRide,
    externalRideApi,
    setExternalUnstuckHandler: (fn) => {
      externalUnstuckHandler = typeof fn === 'function' ? fn : null;
    },
    setBeforeTeleportHandler: (fn) => {
      beforeTeleportHandler = typeof fn === 'function' ? fn : null;
    },
    setBeforeExternalRideHandler: (fn) => {
      beforeExternalRideHandler = typeof fn === 'function' ? fn : null;
    },
    get canRest() {
      return (
        !externalRide && mode === 'foot' && grounded && !swimming && !parkour && !crashLaunch && !pickupBike && !photo
      );
    },
    get restExit() {
      return externalRide?.restPose ? externalRide.restExit : null;
    },
    get restPose() {
      return externalRide?.restPose || 0;
    },
    get isExternalRiding() {
      return externalRide !== null;
    },
    getExternalRide() {
      return externalRide;
    },
    get canUseExternalEmotes() {
      return Boolean(externalRide && typeof externalRide.allowEmotes === 'function' && externalRide.allowEmotes());
    },
    get isFirstPersonArmsVisible() {
      return Boolean(fpArms?.group?.visible);
    },
    get isIndoorLocked() {
      return indoorLocked;
    },
    get isIndoorFirstPersonLocked() {
      return Boolean(indoorLocked && indoorForceFirstPerson);
    },
    setAvatarLook,
    setAvatarCosmetics,
    setCameraOverride,
    get isCameraOverride() {
      return cameraOverride;
    },
    setSightlineClearZone,
    setFocusProp(point) { focusProp=point; },
    syncSightlineVehicleVisibility,
    setVenueProtectionRegistry,
    evictLocalVehiclesFromKeepClearZones,
    getSightlineHiddenCount: () => sightlineHiddenObjs.size,
    getYaw,
    getPosition: () => pos,
    setWeatherGrip,
    setWeatherState,
    toggleUmbrella,
    isSheltered: () => shelteredNow,
    getShelterState: () => ({
      sheltered: shelteredNow,
      umbrellaOpen: umbrellaOpenAmt > 0.5,
      umbrellaOpenAmt: Number(umbrellaOpenAmt.toFixed(3)),
      rainIntensity: weatherRainIntensity,
      wetness: weatherWetness,
      shelterHeight,
      shelterName,
    }),
    setSpeedMultiplier,
    get speedMultiplier() {
      return walkSpeedMul;
    },
    teleport,
    summonBike,
    summonCar,
    summonVehicle,
    getVehicleBlockReason,
    prewarmVehicle,
    selectTwoWheeler,
    getActiveTwoWheelerId: () => activeBikeId,
    applyNinebotMods,
    applyVehicleMods,
    deployStarterNinebotAt,
    recallVehicle,
    recallAllVehicles,
    setMultiVehicleAllowed,
    isMultiVehicleAllowed,
    toggleHeadlights,
    toggleHazards,
    switchSeat,
    cycleCarSeat,
    triggerParkedAccessory,
    triggerPickupTippedBike,
    adjustPhotoZoom,
    enterVehicle,
    getVehicleStatus,
    getVehiclePreviewSource,
    dismount,
    placeCarNearPlayer,
    playEmote,
    stopEmote,
    setView,
    setPhoto,
    capturePhoto,
    unstuck,
    horn,
    setInputLocked,
    setMovementLocked,
    hasVisibleBlockingDialog,
    setTouchMove,
    setTouchSteer,
    setTouchKey,
    applyTouchLookDelta,
    resetTouchInputs,
    getTouchVehicleContext,
    triggerTouchVehicleAction,
    get isViewLocked() {
      return Boolean(indoorLocked && indoorForceFirstPerson);
    },
    get isMovementLocked() {
      return movementLocked;
    },
    setFovBase(v) {
      fovBase = Math.max(40, Math.min(100, Number(v) || FOV_DEFAULT));
      try {
        localStorage.setItem('lz-fov', String(fovBase));
      } catch (err) {
        /* ignore */
      }
    },
    get fovBase() {
      return fovBase;
    },
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get isInputLocked() {
      return inputLocked;
    },
    get lookYaw() {
      return camYaw;
    },
    get facingYaw() {
      return getYaw();
    },
    // 街坊避让时看车实际驶向。漂移有车身偏角，倒车时速度的符号会改变。
    get travelYaw() {
      const vehicle = mode === 'drive' ? C : mode === 'ride' ? B : null;
      return vehicle ? vehicle.heading + (vehicle.speed < 0 ? Math.PI : 0) : getYaw();
    },
    get view() {
      return view;
    },
    get photo() {
      return photo;
    },
    get crouching() {
      return crouch;
    },
    get parkourState() {
      return parkour ? { state: parkour.state, t: parkour.t, dur: parkour.dur, side: parkour.side || 1 } : null;
    },
    getCrashState() {
      const rig = avatar?.userData?.rig;
      const riderTorsoPitch =
        mode === 'ride' && rig
          ? (rig.hips?.rotation?.x || 0) + (rig.spine?.rotation?.x || 0) + (rig.chest?.rotation?.x || 0)
          : 0;
      return {
        phase: crashLaunch ? crashLaunch.phase : null,
        timer: crashLaunch ? crashLaunch.timer : 0,
        launchCount: crashLaunchCount,
        lastLaunchSpeed: lastCrashLaunchSpeed,
        bikeTippedOver: Boolean(B.deployed && B.tippedOver),
        pickingUp: Boolean(pickupBike),
        pickupProgress: pickupBike ? THREE.MathUtils.clamp(pickupBike.t / pickupBike.dur, 0, 1) : 0,
        riderTorsoPitch,
        riderSpinePitch: mode === 'ride' && rig ? rig.spine?.rotation?.x || 0 : 0,
      };
    },
    pickupTippedBike: startBikePickup,
    get emote() {
      return emote;
    },
    get mode() {
      return mode;
    },
    get activeBikeId() {
      return activeBikeId;
    },
    get activeVehicle() {
      return mode === 'drive' ? activeCarId : mode === 'ride' ? (isMotocompoActive() ? 'motocompo' : activeBikeId) : null;
    },
    getDeployedParkedVehicles() {
      const out = [];
      if (C.deployed && mode !== 'drive') {
        const curCar = getActiveCar();
        let pf = 0;
        if (C.headlightsOn) pf |= PV_FLAG_HEADLIGHTS;
        if (C.hazardsOn) pf |= PV_FLAG_HAZARDS;
        const accOpen = Boolean(
          curCar?.getStallOpen?.() || curCar?.getAwningOpen?.() || curCar?.getBootOpen?.()
        );
        if (accOpen) pf |= PV_FLAG_ACCESSORY_OPEN;
        if (activeCarId === 'citymoto' && isMotocompoActive()) pf |= PV_FLAG_MOTO_OUT;
        out.push({
          id: activeCarId,
          x: C.x,
          y: C.y,
          z: C.z,
          yaw: C.heading + C.driftSlip,
          pf,
        });
      }
      if (B.deployed && mode !== 'ride') {
        let pf = 0;
        if (B.headlightsOn) pf |= PV_FLAG_HEADLIGHTS;
        if (B.hazardsOn) pf |= PV_FLAG_HAZARDS;
        if (B.tippedOver) {
          pf |= PV_FLAG_TIPPED;
          if (B.tipDir < 0) pf |= PV_FLAG_TIP_NEG;
        }
        out.push({
          id: isMotocompoActive() ? 'motocompo' : activeBikeId,
          x: B.x,
          y: B.y,
          z: B.z,
          yaw: B.heading,
          pf,
        });
      }
      return out;
    },
    getNetSyncExtras() {
      const body = mode === 'ride' ? B : mode === 'drive' ? C : null;
      let vy = grounded ? 0 : velY;
      if (body) vy = body.grounded ? 0 : body.velY;
      if (crashLaunch) vy = crashLaunch.vy;
      return {
        vy: Number.isFinite(vy) ? vy : 0,
        headlightsOn: mode === 'drive' ? Boolean(C.headlightsOn) : mode === 'ride' ? Boolean(B.headlightsOn) : false,
        hazardsOn: mode === 'drive' ? Boolean(C.hazardsOn) : mode === 'ride' ? Boolean(B.hazardsOn) : false,
        braking: mode === 'drive' ? Boolean(C.braking) : mode === 'ride' ? Boolean(B.braking) : false,
        drifting: mode === 'drive' ? Boolean(C.drifting && Math.abs(C.speed) > 4.2) : false,
        reversing: mode === 'drive' ? Boolean(C.reversing) : false,
        wheelie: mode === 'ride' ? Boolean(B.wheelie > 0.1) : false,
        crouch: mode === 'foot' ? Boolean(crouch || crouchW > 0.4) : false,
        umbrellaOpen: mode === 'foot' ? Boolean(umbrellaOpenAmt > 0.35) : false,
        crashed: Boolean(crashLaunch),
        parkourState: parkour ? parkour.state : null,
        swimming: mode === 'foot' ? Boolean(swimming) : false,
        swimSprint: mode === 'foot' ? Boolean(swimming && swimSprint) : false,
      };
    },
    getLocalVehicleSeatWorldTransform(vehId, seatIndex = 1) {
      let veh = null;
      let isTwo = false;
      let yaw = 0;
      let speed = 0;
      let steer = 0;
      let carX = 0;
      let carY = 0;
      let carZ = 0;
      if (C.deployed && (!vehId || activeCarId === vehId)) {
        veh = getActiveCar();
        yaw = C.heading + C.driftSlip;
        speed = Math.abs(C.speed);
        steer = C.steer;
        carX = C.x;
        carY = C.y;
        carZ = C.z;
      } else if (B.deployed && (!vehId || (isMotocompoActive() ? 'motocompo' : activeBikeId) === vehId)) {
        veh = bike;
        isTwo = true;
        yaw = B.heading;
        speed = Math.abs(B.speed);
        steer = B.steer;
        carX = B.x;
        carY = B.y;
        carZ = B.z;
      }
      if (!veh?.group || !veh.group.visible) return null;
      const seatsArr = Array.isArray(veh.seats) ? veh.seats : [];
      const idx = Math.max(0, Math.min(seatsArr.length - 1, Number(seatIndex) || 1));
      const seat = seatsArr[idx] || seatsArr[0] || null;
      if (!seat?.mount) return null;
      veh.group.updateMatrixWorld(true);
      const defaultY = isTwo && veh.riderPose ? (Number(veh.riderPose.seatY) || 0.78) - 0.78 : 0;
      _spotWorldPos
        .set(0, seat.occupantOffsetY ?? defaultY, seat.occupantOffsetZ ?? 0)
        .applyMatrix4(seat.mount.matrixWorld);
      return {
        x: _spotWorldPos.x,
        y: _spotWorldPos.y,
        z: _spotWorldPos.z,
        yaw,
        seatPitch: Number(seat.occupantPitch) || 0,
        exitSide: Number(seat.exitSide) || -1,
        isTwoWheeler: isTwo,
        riderPose: veh.riderPose || null,
        speed,
        steer,
        carX,
        carY,
        carZ,
      };
    },
    get vehicleInfo() {
      if (mode === 'drive') {
        const curCar = getActiveCar();
        const seatsArr = Array.isArray(curCar?.seats) ? curCar.seats : [];
        const seat = seatsArr[activeSeatIndex] || seatsArr[0] || null;
        return {
          type: activeCarId,
          name: getActiveCarHudName(),
          maxSeats: seatsArr.length,
          seatIndex: activeSeatIndex,
          seatName: seat?.name || '主驾',
          occupantCount: countOccupants(carSeats),
          headlightsOn: C.headlightsOn,
          tunnelAutoHeadlights: Boolean(tunnelAutoHeadlights && tunnelAutoHeadlightsVehicle === 'car'),
          hazardsOn: C.hazardsOn,
          engineRunning: C.engineRunning,
          popupProgress: C.popupProgress,
          roofStatus: null,
          speedKmh: Math.round(Math.abs(C.speed) * 3.6),
          rpmRatio: C.rpmRatio,
          speedBlur,
          drifting: C.drifting,
          driftSlip: C.driftSlip,
          nitrous: Math.round(C.nitrous ?? 100),
          nitrousRatio: THREE.MathUtils.clamp((C.nitrous ?? 100) / 100, 0, 1),
          nitrousActive: Boolean(C.nitrousActive),
          nearMissCombo: nearMissComboTimer > 0 ? nearMissCombo : 0,
        };
      }
      if (mode === 'ride') {
        const seatsArr = Array.isArray(bike?.seats) ? bike.seats : [];
        const seat = seatsArr[activeSeatIndex] || seatsArr[0] || null;
        const bikeRef = Math.max(BIKE_BOOST, bikeHandling.boostSpeed || BIKE_BOOST);
        return {
          type: isMotocompoActive() ? 'motocompo' : activeBikeId,
          name: getActiveBikeHudName(),
          maxSeats: seatsArr.length,
          seatIndex: activeSeatIndex,
          seatName: seat?.name || '骑手',
          occupantCount: countOccupants(bikeSeats),
          headlightsOn: B.headlightsOn,
          tunnelAutoHeadlights: Boolean(tunnelAutoHeadlights && tunnelAutoHeadlightsVehicle === 'bike'),
          hazardsOn: B.hazardsOn,
          engineRunning: true,
          popupProgress: 0,
          speedKmh: Math.round(Math.abs(B.speed) * 3.6),
          rpmRatio: Math.min(1, Math.abs(B.speed) / bikeRef),
          speedBlur,
          nitrous: Math.round(B.nitrous ?? 100),
          nitrousRatio: THREE.MathUtils.clamp((B.nitrous ?? 100) / 100, 0, 1),
          nitrousActive: Boolean(B.nitrousActive),
          nearMissCombo: nearMissComboTimer > 0 ? nearMissCombo : 0,
          wheelieStreakSec: Number(wheelieStreakSec.toFixed(1)),
        };
      }
      return {
        type: null,
        name: '',
        maxSeats: 0,
        seatIndex: 0,
        seatName: '',
        occupantCount: 0,
        headlightsOn: false,
        hazardsOn: false,
        engineRunning: false,
        popupProgress: 0,
        speedKmh: 0,
        rpmRatio: 0,
        speedBlur: 0,
        nitrous: 100,
        nitrousRatio: 1,
        nitrousActive: false,
        nearMissCombo: 0,
        wheelieStreakSec: 0,
      };
    },
    get speedBlur() {
      return speedBlur;
    },
    get accelSurge() {
      return accelSurge;
    },
    get isBoosting() {
      return isBoosting;
    },
    get bikeState() {
      return B;
    },
    get carState() {
      return C;
    },
    getActiveVehicleOBB() {
      if (mode === 'drive' && C.deployed) {
        const dims = getActiveCarDims();
        return {
          id: 'player-car',
          cx: C.x,
          cy: C.y,
          cz: C.z,
          halfW: (Number(dims.width) || 1.72) * 0.5,
          halfL: (Number(dims.length) || 4.15) * 0.5,
          height: getCarBodyHeight(dims),
          yaw: C.heading + C.driftSlip,
          speed: Math.abs(C.speed),
        };
      }
      if (mode === 'ride' && B.deployed) {
        const bd = getActiveBikeDims();
        return {
          id: 'player-bike',
          cx: B.x,
          cy: B.y,
          cz: B.z,
          halfW: bd.halfW,
          halfL: bd.halfL,
          height: bd.height,
          yaw: B.heading,
          speed: Math.abs(B.speed),
        };
      }
      return null;
    },
    get driftSmoke() {
      return driftSmoke;
    },
    getHandling(id) {
      if (id === activeBikeId) return bikeHandling;
      if (id === 'ninebot') return getTwoWheelerHandling('ninebot');
      if (isTwoWheeler(id)) return getVehicleHandling(id);
      if (isFourWheeler(id)) return getVehicleHandling(id);
      return carHandling;
    },
    get enabled() {
      return enabled;
    },
    get position() {
      return pos;
    },
    get speed() {
      if (mode === 'drive') return Math.abs(C.speed);
      if (mode === 'ride') return Math.abs(B.speed);
      return measuredSpeed;
    },
    get grounded() {
      return grounded;
    },
    isInAntiGravity: () => antiGravActive,
    setUpdraftSampler,
    setTrafficNearMissSampler(fn) {
      trafficNearMissSampler = typeof fn === 'function' ? fn : null;
    },
    getNitrousState() {
      const st = mode === 'ride' ? B : C;
      return {
        nitrous: Math.round(st.nitrous ?? 100),
        ratio: THREE.MathUtils.clamp((st.nitrous ?? 100) / 100, 0, 1),
        active: Boolean(st.nitrousActive),
        nearMissCombo: nearMissComboTimer > 0 ? nearMissCombo : 0,
        wheelieStreakSec: mode === 'ride' ? Number(wheelieStreakSec.toFixed(1)) : 0,
      };
    },
    getDebugState() {
      const curY = mode === 'ride' ? B.y : mode === 'drive' ? C.y : pos.y;
      return {
        mode,
        grounded: mode === 'ride' ? B.grounded : grounded,
        position: {
          x: Number(pos.x.toFixed(2)),
          y: Number(pos.y.toFixed(2)),
          z: Number(pos.z.toFixed(2)),
        },
        antiGrav: {
          active: antiGravActive,
          safeFallTimer: Number(antiGravSafeFallTimer.toFixed(2)),
          y: Number(curY.toFixed(2)),
          lastCenter: antiGravLastCenter ? { ...antiGravLastCenter } : null,
        },
        tunnel: {
          inTunnel: _overheadState.inTunnel,
          isCoveredTunnel: _overheadState.isCoveredTunnel,
          ceilingY: Number.isFinite(_overheadState.ceilingY) ? Number(_overheadState.ceilingY.toFixed(2)) : null,
          tunnelAutoHeadlights,
        },
      };
    },
    getActiveBike() {
      return bike || twoWheelers[activeBikeId] || null;
    },
    get dynamicRoot() {
      return playerDynamicRoot;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      enabled = false;
      input.dispose();
      for (const tid of prewarmTimers) clearTimeout(tid);
      prewarmTimers.clear();
      if (typeof cancelIdleCallback === 'function') {
        for (const h of prewarmIdleHandles) {
          try { cancelIdleCallback(h); } catch {}
        }
      }
      prewarmIdleHandles.clear();
      clearAllKeys();
      overheadIndex.dispose();
      restoreSightlineHiddenVehicles();
      sightlineClearZone = null;
      collision?.removeDynamicOBB?.('player-car');
      collision?.removeDynamicOBB?.('player-car-stall');
      collision?.removeDynamicOBB?.('player-bike');
      playerUmbrella?.dispose?.();
      if (fpArms?.dispose) fpArms.dispose();
      else if (fpArms?.group) safeDisposeInstance(fpArms.group, { removeFromParent: true });
      driftSmoke?.dispose?.();
      crashFX?.dispose?.();
      if (avatar?.dispose) avatar.dispose();
      else if (avatar) safeDisposeInstance(avatar, { removeFromParent: true });
      for (let i = 0; i < passengerPool.length; i++) {
        const p = passengerPool[i];
        if (p?.dispose) p.dispose();
        else if (p) safeDisposeInstance(p, { removeFromParent: true });
      }
      passengerPool.length = 0;
      for (const key of Object.keys(twoWheelers)) {
        disposeCachedVehicle(twoWheelers[key]);
        delete twoWheelers[key];
      }
      for (const key of Object.keys(fourWheelers)) {
        disposeCachedVehicle(fourWheelers[key]);
        delete fourWheelers[key];
      }
      if (motocompo) {
        disposeCachedVehicle(motocompo);
        motocompo = null;
      }
      bike = null;
      vehicleLruOrder.length = 0;
      prewarmedVehicles.clear();
      if (sharedHeadSpot.parent) sharedHeadSpot.parent.remove(sharedHeadSpot);
      if (sharedHeadSpotTarget.parent) sharedHeadSpotTarget.parent.remove(sharedHeadSpotTarget);
      if (summonVfxRing) {
        if (summonVfxRing.parent) summonVfxRing.parent.remove(summonVfxRing);
        summonVfxRing.geometry?.dispose?.();
        summonVfxRing = null;
      }
      if (summonVfxMat) {
        summonVfxMat.dispose?.();
        summonVfxMat = null;
      }
      if (playerDynamicRoot.parent) playerDynamicRoot.parent.remove(playerDynamicRoot);
      listeners.clear();
    },
  };
}
