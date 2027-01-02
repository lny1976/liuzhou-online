import * as THREE from 'three';
import { BOWL, GALLERY, JUMP, LAGOON, bowlHeight, inLagoon, lagoonFloor, lagoonSwimAt, flumeSample } from './ClubPlan.js';
import { createSkyGallery } from './SkyGallery.js';
import { createTidePool } from './TidePool.js';
import { createNightStreet } from './NightStreet.js';
import { createStageQuay } from './StageQuay.js';
import { createRiverwalk } from './Riverwalk.js';
import { createDistantGlassFilter, createIslandView, reserveIslandSilhouette } from './DistantIsland.js';
import { createProjectedDetailCuller } from '../../../engine/ProjectedDetailCuller.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  ISLAND_FRAME,
  createLuobozhouBarMaterials,
} from './LuobozhouBarKit.js';
import { createIslandTerrainAndShoreline } from './IslandTerrainAndShoreline.js';
import { createInfinityPoolAndWaterVillas } from './InfinityPoolAndWaterVillas.js';
import { createMainSunsetBarPavilion } from './MainSunsetBarPavilion.js';
import { createBeachCabanasAndStage } from './BeachCabanasAndStage.js';
import { createClubStageEffects3D } from './ClubStageEffects3D.js';
import { createChampagneParade3D } from './ChampagneParade3D.js';
import {
  MAINLAND_TERMINAL_FRAME,
  createMainlandFerryTerminal,
} from './MainlandFerryTerminal.js';
import { createBaliShuttleFerrySystem } from './BaliShuttleFerry.js';

import { POOL_TABLES } from './ClubTables.js';
export { ISLAND_FRAME, MAINLAND_TERMINAL_FRAME };

/**
 * 萝卜洲 · 巴厘海岛落日俱乐部（LUOBOZHOU SUNSET ISLAND CLUB — ¥500M 奢华海岛度假俱乐部 + 市区 VIP 水上航站楼码头 + 双船实时跨江游艇航线）
 * 总装配、空间合批优化、市区航站楼与海岛双域物理地表、实时航班看板/液压登船舷梯联动系统
 *
 * 6 大实景子模块：
 *  1. IslandTerrainAndShoreline.js  — 3 级石材台地、西侧 VIP 接驳游艇专泊码头与实时返程航班屏、10m 迎宾门楼、双荷花倒影池大道与 133 株热带棕榈花林
 *  2. InfinityPoolAndWaterVillas.js — 34m 双层可畅游蓝宝石无边泳池 + 东岸 65m 马尔代夫 S 湾水上 VIP 别墅群
 *  3. MainSunsetBarPavilion.js      — 15.8m 三檐落日大殿酒吧、8m 顶天晶樽酒塔、西侧双层 VIP 副阁、空中花藤廊桥与东侧悬挑亲水玻璃露台
 *  4. BeachCabanasAndStage.js       — 东岸垂幔沙滩卡座、11m Savaya 竹穹 DJ 音乐殿堂、双下沉篝火、水上秋千、3.2m 北岬环廊、夜航灯塔、玻璃栈道与紫荆热气球
 *  5. MainlandFerryTerminal.js      — 滨江东路西岸实景级市区 VIP 水上航站楼码头（超跑代客广场 + Finns 竹浪候船厅 + 28m 临江栈桥 + 观景阳台 + T 型靠泊平台）
 *  6. BaliShuttleFerry.js           — 双艘 22m 纯白双层现代巴厘落日游艇「落日星海号」「紫荆星海号」全服确定性双轨无交叉跨江航线与 4 席位乘船系统
 */

const _COS_ISLAND = Math.cos(ISLAND_FRAME.ISLAND_YAW);
const _SIN_ISLAND = Math.sin(ISLAND_FRAME.ISLAND_YAW);

const _COS_TERM = Math.cos(MAINLAND_TERMINAL_FRAME.YAW);
const _SIN_TERM = Math.sin(MAINLAND_TERMINAL_FRAME.YAW);

const _DYNAMIC_NAME_RE = /DepartureBoard|Gangway|GateLeaf|Beacon/i;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 安全空间合批器：
 * 先探针运行一次动画/舷梯启闭/昼夜/白膜切换，自动识别所有动态变换、显隐切换、CanvasTexture 实时屏幕或 ShaderMaterial 节点并原样保留；
 * 仅将 100% 静态且同材质/同属性/同碰撞标签的 Mesh 按南/中/北三段视锥分带合批，消除 ~2000 个冗余 Draw Calls，
 * 同时 100% 保留阴影、碰撞标签、视锥裁剪与 setNightMix / setClayMode 联动！
 */
function batchStaticIslandMeshes(islandGroup, submodules, terrainMod, mats) {
  const tracked = new Map();
  islandGroup.updateMatrixWorld(true);
  islandGroup.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh || !obj.geometry) return;
    tracked.set(obj, {
      mat: obj.material,
      vis: obj.visible,
      el: obj.matrixWorld.elements.slice(),
    });
  });

  const dynamicSet = new Set();
  const markIfChanged = () => {
    islandGroup.updateMatrixWorld(true);
    for (const [obj, snap] of tracked) {
      if (dynamicSet.has(obj)) continue;
      if (obj.visible !== snap.vis || obj.material !== snap.mat) {
        dynamicSet.add(obj);
        continue;
      }
      const cur = obj.matrixWorld.elements;
      for (let i = 0; i < 16; i++) {
        if (Math.abs(cur[i] - snap.el[i]) > 1e-5) {
          dynamicSet.add(obj);
          break;
        }
      }
    }
  };

  // 多状态探针：检测一切位移动画、舷梯闸门启闭、夜灯显隐与白膜切换节点
  terrainMod?.setIslandGangwayOpen?.(true);
  for (const mod of submodules) mod?.update?.(0.5, 4.7, 0.52);
  markIfChanged();
  terrainMod?.setIslandGangwayOpen?.(false);
  for (const mod of submodules) mod?.update?.(0.5, 11.3, 1.0);
  markIfChanged();
  mats.setClayMode(true);
  for (const mod of submodules) mod?.setClayMode?.(true);
  markIfChanged();
  mats.setClayMode(false);
  for (const mod of submodules) mod?.setClayMode?.(false);
  mats.setNightMix(0);
  for (const mod of submodules) mod?.setNightMix?.(0);
  islandGroup.updateMatrixWorld(true);

  const invIsland = new THREE.Matrix4().copy(islandGroup.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  const centerVec = new THREE.Vector3();
  const buckets = new Map();

  for (const [obj] of tracked) {
    if (dynamicSet.has(obj)) continue;
    if (!obj.visible) continue;
    if (Array.isArray(obj.material) || !obj.material || obj.material.isShaderMaterial) continue;
    // 明确跳过动态 CanvasTexture 实时航班大屏、可动登船廊桥、闸门与信标，绝不压扁动态节点
    // 草木镂空卡片写入深度，近景照常保留每一片，远景按原来整组隐藏。
    const groundLeaves = obj.material.alphaTest > 0 && obj.material.depthWrite &&
      /^(PalmGroveCluster_|TropicalHedgeBand_)/.test(obj.parent?.name || '');
    if (obj.material.map?.isCanvasTexture) {
      // 只合批静态、无碰撞的实心装饰。保留底座、阻挡物、可走面及单独排序的节点。
      if ((!obj.material.map.userData?.staticIslandSurface && !groundLeaves) || obj.material.transparent ||
          obj.userData.obstacle !== false || obj.userData.walkable || obj.userData.isThinBarrier ||
          obj.children.length || obj.renderOrder || obj.layers.mask !== 1 || obj.matrixWorld.determinant() <= 0) continue;
    }
    if (_DYNAMIC_NAME_RE.test(obj.name || '') || _DYNAMIC_NAME_RE.test(obj.parent?.name || '')) continue;
    const srcGeo = obj.geometry;
    if (!srcGeo || !srcGeo.attributes || !srcGeo.attributes.position) continue;

    relMat.multiplyMatrices(invIsland, obj.matrixWorld);
    if (!srcGeo.boundingBox) srcGeo.computeBoundingBox();
    centerVec.set(0, 0, 0);
    if (srcGeo.boundingBox) srcGeo.boundingBox.getCenter(centerVec);
    centerVec.applyMatrix4(relMat);
    const band = centerVec.z >= 36 ? 'S' : centerVec.z >= -56 ? 'M' : 'N';

    const ud = obj.userData || {};
    const hasNorm = Boolean(srcGeo.attributes.normal);
    const hasUv = Boolean(srcGeo.attributes.uv);
    const hasCol = Boolean(srcGeo.attributes.color);
    const key = [
      band,
      obj.material.uuid,
      hasNorm ? 1 : 0,
      hasUv ? 1 : 0,
      hasCol ? 1 : 0,
      obj.castShadow ? 1 : 0,
      obj.receiveShadow ? 1 : 0,
      ud.obstacle === true ? 1 : ud.obstacle === false ? 0 : 2,
      ud.walkable === true ? 1 : 0,
      ud.isThinBarrier === true ? 1 : 0,
      ud.skipAnimeOutline === true ? 1 : 0,
      groundLeaves ? 1 : 0,
    ].join('|');

    let b = buckets.get(key);
    if (!b) {
      b = {
        band,
        material: obj.material,
        hasNorm,
        hasUv,
        hasCol,
        castShadow: Boolean(obj.castShadow),
        receiveShadow: Boolean(obj.receiveShadow),
        obstacle: ud.obstacle,
        walkable: ud.walkable === true,
        isThinBarrier: ud.isThinBarrier === true,
        skipAnimeOutline: ud.skipAnimeOutline === true,
        groundLeaves,
        items: [],
      };
      buckets.set(key, b);
    }
    b.items.push({ obj, matrix: relMat.clone() });
  }

  const mergedGroup = new THREE.Group();
  mergedGroup.name = 'LuobozhouStaticMergedBuckets';
  let mergedSourceCount = 0;
  let mergedBucketCount = 0;
  const mergedMeshes = [];
  const distantRanges = new Map();

  for (const b of buckets.values()) {
    if (b.items.length < 2) continue;
    const kept = b.groundLeaves ? 0 : reserveIslandSilhouette(b);
    let vertexCount = 0;
    const geos = [];
    let ok = true;
    for (let i = 0; i < b.items.length; i++) {
      const { obj, matrix } = b.items[i];
      const g = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'color') {
          g.deleteAttribute(attrName);
        }
      }
      if (b.hasNorm && !g.attributes.normal) g.computeVertexNormals();
      g.applyMatrix4(matrix);
      if (kept !== null && i < kept) vertexCount += g.attributes.position.count;
      geos.push(g);
    }
    let mergedGeo = null;
    try {
      mergedGeo = mergeGeometries(geos, false);
    } catch {
      ok = false;
    }
    for (let i = 0; i < geos.length; i++) geos[i].dispose();
    if (!ok || !mergedGeo) {
      if (mergedGeo) mergedGeo.dispose();
      continue;
    }
    mergedGeo.computeBoundingBox();
    mergedGeo.computeBoundingSphere();

    const mesh = new THREE.Mesh(mergedGeo, b.material);
    mesh.name = `LbzStatic_${b.band}_${mergedBucketCount}`;
    mesh.castShadow = b.castShadow;
    mesh.receiveShadow = b.receiveShadow;
    if (b.obstacle === true) mesh.userData.obstacle = true;
    else if (b.obstacle === false) {
      mesh.userData.obstacle = false; // collision-allow-passthrough: preserves source non-obstacle bucket tag
    }
    if (b.walkable) mesh.userData.walkable = true;
    if (b.isThinBarrier) mesh.userData.isThinBarrier = true;
    if (b.skipAnimeOutline) mesh.userData.skipAnimeOutline = true;
    mergedGroup.add(mesh);
    mergedMeshes.push(mesh);
    if (kept !== null) distantRanges.set(mesh,vertexCount);
    mergedBucketCount++;

    for (let i = 0; i < b.items.length; i++) {
      const src = b.items[i].obj;
      src.parent?.remove(src);
      if (src.geometry && !src.geometry.userData?.shared && !src.geometry.userData?.__lzShared) {
        src.geometry.dispose();
      }
      mergedSourceCount++;
    }
  }

  islandGroup.add(mergedGroup);
  return {
    mergedGroup,
    distantRanges,
    mergedMeshes,
    mergedSourceCount,
    mergedBucketCount,
    dynamicMeshCount: dynamicSet.size,
  };
}

function normalizeRects(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (!r) continue;
    const yaw = Number.isFinite(r.yaw) ? r.yaw : 0;
    const radius = Number.isFinite(r.radius) && r.radius > 0 ? r.radius : 0;
    out.push({
      ...r,
      yaw,
      cos: Math.cos(yaw),
      sin: Math.sin(yaw),
      radius,
    });
  }
  return out;
}

function normalizeCircles(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c || !(Number(c.radius) > 0)) continue;
    out.push({
      ...c,
      radius: Number(c.radius),
    });
  }
  return out;
}

function normalizeRamps(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length; i++) {
    const rp = list[i];
    if (!rp) continue;
    const yaw = Number.isFinite(rp.yaw) ? rp.yaw : 0;
    const archRise = Number.isFinite(rp.archRise) ? rp.archRise : 0;
    out.push({
      ...rp,
      yaw,
      cos: Math.cos(yaw),
      sin: Math.sin(yaw),
      axis: rp.axis === 'x' ? 'x' : 'z',
      archRise,
    });
  }
  return out;
}

// 12 m cells keep the curved boardwalk's many short ramps out of unrelated
// movement and camera probes. Preserve original order for coincident floors.
function indexClubSurfaces(rects, circles, ramps) {
  const cells = new Map();
  const at = (x) => Math.floor(x / 12);
  const key = (x,z) => z * 128 + x;
  for (const [kind, shapes] of Object.entries({rects, circles, ramps})) {
    for (const shape of shapes) {
      const {lx, lz, halfW, halfL, radius, cos, sin} = shape;
      const dx = (radius || Math.abs(cos)*halfW + Math.abs(sin)*halfL) + .1;
      const dz = (radius || Math.abs(sin)*halfW + Math.abs(cos)*halfL) + .1;
      for (let z=at(lz-dz); z<=at(lz+dz); z++) {
        for (let x=at(lx-dx); x<=at(lx+dx); x++) {
          const k = key(x, z);
          let cell = cells.get(k);
          if (!cell) cells.set(k, cell = {rects:[], circles:[], ramps:[]});
          cell[kind].push(shape);
        }
      }
    }
  }
  return (x,z) => cells.get(key(at(x), at(z)));
}

// 静态景观先行构建。等到玩家、碰撞和音频就绪，才注册区域与游艇逻辑。
export function prepareSunsetBarScenery(materialLib) {
  const mats = createLuobozhouBarMaterials();

  const rootGroup = new THREE.Group();
  rootGroup.name = 'LuobozhouSunsetBarSystem';

  const islandGroup = new THREE.Group();
  islandGroup.name = 'LuobozhouSunsetIsland';
  islandGroup.position.set(
    ISLAND_FRAME.ORIGIN.x,
    ISLAND_FRAME.TERRAIN_Y,
    ISLAND_FRAME.ORIGIN.z
  );
  islandGroup.rotation.y = ISLAND_FRAME.ISLAND_YAW;
  rootGroup.add(islandGroup);

  // 1. 装配海岛 4 大 ¥500M 奢华巴厘海岛度假俱乐部实景子模块
  const terrainMod = createIslandTerrainAndShoreline({ mats, materialLib });
  const poolVillasMod = createInfinityPoolAndWaterVillas({ mats });
  const mainBarMod = createMainSunsetBarPavilion({ mats });
  const cabanasMod = createBeachCabanasAndStage({ mats });

  const submodules = [
    terrainMod, poolVillasMod, mainBarMod, cabanasMod,
    createSkyGallery({mats}), createTidePool({mats}), createNightStreet({mats}), createStageQuay({mats}),
    createRiverwalk({mats}),
  ];
  for (const mod of submodules) {
    if (mod?.group) islandGroup.add(mod.group);
  }

  // 1b. 海岛安全空间静态合批（消除 ~2000 静态 Draw Calls，100% 保留动态节点、返程航班屏与液压登船廊桥）
  const batchInfo = batchStaticIslandMeshes(islandGroup, submodules, terrainMod, mats);

  // 1c. Club 2.0 实景电音舞美（12 束扫场激光 + 6 处舞台喷火冷烟花 + 24 名节拍热舞 NPC + 4 张巴厘柚木骰盅桌）
  //     与「神龙套」3D 流金香槟巡游花车（严格置于静态合批之后，确保所有动态光束/火焰/舞者/花车 100% 流畅驱动！）
  const stageEffectsMod = createClubStageEffects3D({ mats });
  const champagneParadeMod = createChampagneParade3D({ mats, stageEffects: stageEffectsMod });
  if (stageEffectsMod?.group) islandGroup.add(stageEffectsMod.group);
  if (champagneParadeMod?.group) islandGroup.add(champagneParadeMod.group);

  // 2. 装配滨江东路西岸「市区 VIP 水上航站楼码头」（MainlandFerryTerminal）
  const mainlandTerminalMod = createMainlandFerryTerminal({ mats });
  const mainlandTerminalGroup = mainlandTerminalMod.group;
  mainlandTerminalGroup.position.set(
    MAINLAND_TERMINAL_FRAME.ORIGIN.x,
    MAINLAND_TERMINAL_FRAME.TERRAIN_Y,
    MAINLAND_TERMINAL_FRAME.ORIGIN.z
  );
  mainlandTerminalGroup.rotation.y = MAINLAND_TERMINAL_FRAME.YAW;
  rootGroup.add(mainlandTerminalGroup);

  return {
    mats, rootGroup, islandGroup, terrainMod, poolVillasMod, mainBarMod, cabanasMod,
    submodules, batchInfo, stageEffectsMod, champagneParadeMod, mainlandTerminalMod, mainlandTerminalGroup,
  };
}

/**
 * 手机轻量档：分段异步装配萝卜洲景观。
 * 与 prepareSunsetBarScenery 产出完全一致，但每完成一个子模块就主动让出主线程，
 * 避免在 92%「准备角色与出生点」处一次性同步跑完地形/合批/航站楼造成安卓「应用无响应」。
 */
export async function prepareSunsetBarSceneryAsync(materialLib, yieldFn = null) {
  const pause = async () => {
    if (typeof yieldFn === 'function') await yieldFn();
    else await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const mats = createLuobozhouBarMaterials();

  const rootGroup = new THREE.Group();
  rootGroup.name = 'LuobozhouSunsetBarSystem';

  const islandGroup = new THREE.Group();
  islandGroup.name = 'LuobozhouSunsetIsland';
  islandGroup.position.set(
    ISLAND_FRAME.ORIGIN.x,
    ISLAND_FRAME.TERRAIN_Y,
    ISLAND_FRAME.ORIGIN.z
  );
  islandGroup.rotation.y = ISLAND_FRAME.ISLAND_YAW;
  rootGroup.add(islandGroup);

  const terrainMod = createIslandTerrainAndShoreline({ mats, materialLib });
  await pause();
  const poolVillasMod = createInfinityPoolAndWaterVillas({ mats });
  await pause();
  const mainBarMod = createMainSunsetBarPavilion({ mats });
  await pause();
  const cabanasMod = createBeachCabanasAndStage({ mats });
  await pause();

  const skyGallery = createSkyGallery({ mats });
  await pause();
  const tidePool = createTidePool({ mats });
  await pause();
  const nightStreet = createNightStreet({ mats });
  await pause();
  const stageQuay = createStageQuay({ mats });
  await pause();
  const riverwalk = createRiverwalk({ mats });
  await pause();

  const submodules = [
    terrainMod, poolVillasMod, mainBarMod, cabanasMod,
    skyGallery, tidePool, nightStreet, stageQuay, riverwalk,
  ];
  for (const mod of submodules) {
    if (mod?.group) islandGroup.add(mod.group);
  }
  await pause();

  const batchInfo = batchStaticIslandMeshes(islandGroup, submodules, terrainMod, mats);
  await pause();

  const stageEffectsMod = createClubStageEffects3D({ mats });
  await pause();
  const champagneParadeMod = createChampagneParade3D({ mats, stageEffects: stageEffectsMod });
  if (stageEffectsMod?.group) islandGroup.add(stageEffectsMod.group);
  if (champagneParadeMod?.group) islandGroup.add(champagneParadeMod.group);
  await pause();

  const mainlandTerminalMod = createMainlandFerryTerminal({ mats });
  const mainlandTerminalGroup = mainlandTerminalMod.group;
  mainlandTerminalGroup.position.set(
    MAINLAND_TERMINAL_FRAME.ORIGIN.x,
    MAINLAND_TERMINAL_FRAME.TERRAIN_Y,
    MAINLAND_TERMINAL_FRAME.ORIGIN.z
  );
  mainlandTerminalGroup.rotation.y = MAINLAND_TERMINAL_FRAME.YAW;
  rootGroup.add(mainlandTerminalGroup);

  return {
    mats, rootGroup, islandGroup, terrainMod, poolVillasMod, mainBarMod, cabanasMod,
    submodules, batchInfo, stageEffectsMod, champagneParadeMod, mainlandTerminalMod, mainlandTerminalGroup,
  };
}

/**
 * 构建萝卜洲巴厘海岛落日俱乐部 + 市区滨江 VIP 水上航站楼码头 + 双船跨江游艇航线完整系统
 */
export function createLuobozhouSunsetBar({
  engine = null,
  player = null,
  collision = null,
  obstacleGrid = null,
  mapCtx = null,
  materialLib = null,
  hud = null,
  sound = null,
  scenery = null,
} = {}) {
  const {
    mats, rootGroup, islandGroup, terrainMod, poolVillasMod, mainBarMod, cabanasMod,
    submodules, batchInfo, stageEffectsMod, champagneParadeMod, mainlandTerminalMod, mainlandTerminalGroup,
  } = scenery || prepareSunsetBarScenery(materialLib);

  const valetLocal = mainlandTerminalMod.valetSpawnLocal || { lx: 0, ly: MAINLAND_TERMINAL_FRAME.VALET_Y, lz: 5.5, yaw: 0 };
  const valetWorld = MAINLAND_TERMINAL_FRAME.localToWorld(valetLocal.lx, valetLocal.ly, valetLocal.lz);
  const mainlandValetSpawn = Object.freeze({
    x: valetWorld.x,
    y: valetWorld.y,
    z: valetWorld.z,
    yaw: MAINLAND_TERMINAL_FRAME.YAW + (Number(valetLocal.yaw) || 0),
  });

  // 计算两座实景码头的世界坐标登船触发区与安全下船落点（1:1 对齐栈桥甲板）
  const mlBz = mainlandTerminalMod.boardingZone || { lx: 0, ly: MAINLAND_TERMINAL_FRAME.PIER_Y, lz: 51.5, radius: 6.5 };
  const mlBzWorld = MAINLAND_TERMINAL_FRAME.localToWorld(mlBz.lx, mlBz.ly, mlBz.lz);
  const mlDisembarkWorld = MAINLAND_TERMINAL_FRAME.localToWorld(0, mlBz.ly, 50.0);
  const mainlandBoarding = Object.freeze({
    x: mlBzWorld.x,
    y: mlBzWorld.y,
    z: mlBzWorld.z,
    radius: Math.max(7.5, Number(mlBz.radius) || 6.5),
    disembarkX: mlDisembarkWorld.x,
    disembarkY: mlDisembarkWorld.y,
    disembarkZ: mlDisembarkWorld.z,
    disembarkYaw: MAINLAND_TERMINAL_FRAME.YAW - Math.PI, // 面朝航站楼候船大厅
  });

  const islBz = terrainMod.islandBoardingZone || { lx: -10.8, ly: -0.50, lz: 132.0, radius: 6.5 };
  const islBzWorld = ISLAND_FRAME.localToWorld(islBz.lx, islBz.ly, islBz.lz);
  const islDisembarkWorld = ISLAND_FRAME.localToWorld(-10.4, islBz.ly, 129.8);
  const islandBoarding = Object.freeze({
    x: islBzWorld.x,
    y: islBzWorld.y,
    z: islBzWorld.z,
    radius: Math.max(7.5, Number(islBz.radius) || 6.5),
    disembarkX: islDisembarkWorld.x,
    disembarkY: islDisembarkWorld.y,
    disembarkZ: islDisembarkWorld.z,
    disembarkYaw: ISLAND_FRAME.ISLAND_YAW + Math.PI, // 面朝萝卜洲 10m 迎宾门楼
  });

  // 3. 装配双船实时跨江落日游艇航线系统（「落日星海号」&「紫荆星海号」，24/7 全服确定性对开）
  const shuttleFerryMod = createBaliShuttleFerrySystem({
    mats,
    collision,
    player,
    hud,
    sound,
    mainlandBoarding,
    islandBoarding,
  });
  rootGroup.add(shuttleFerryMod.group);

  // 从文昌桥与江岸望向小岛时就可略去投影不足 1（移动）或 2（桌面）个 CSS 像素的独立装饰。
  const detailFilter = createProjectedDetailCuller([
    islandGroup, mainlandTerminalGroup, ...shuttleFerryMod.group.children,
  ], { hideAt: 650 });
  const removeDetailFilter = engine?.registerDetailFilter?.(detailFilter);
  const islandView = createIslandView(islandGroup, batchInfo.distantRanges);
  const removeIslandView = engine?.registerDetailFilter?.(islandView);
  // 码头与岛心相距数百米，分别测距，避免乘客靠岸时近处树冠仍走岛上的远景。
  const terminalView = createIslandView(mainlandTerminalGroup, new Map(), 'LuobozhouTerminalDistantCanopy');
  const removeTerminalView = engine?.registerDetailFilter?.(terminalView);
  const glassView = createDistantGlassFilter(mats.glassClear, islandView, terminalView);
  const removeGlassView = engine?.registerDetailFilter?.(glassView);

  // 远景动画本来就会暂停，矩阵也随同暂停。船队是独立的兄弟分组，仍逐帧更新。
  const matrices = engine?.staticMapMatrices;
  const refreshIsland = matrices?.track(islandGroup);
  const refreshTerminal = matrices?.track(mainlandTerminalGroup);

  // 4. 汇总海岛与市区航站楼双域可行走矩形、圆形平台、连续/拱形坡道与 3D 静态障碍包络
  const allRects = [];
  const allCircles = [];
  const allRamps = [];
  const allObstacleBoxes = [];
  for (const mod of submodules) {
    allRects.push(...normalizeRects(mod?.walkableRects));
    allCircles.push(...normalizeCircles(mod?.walkableCircles));
    allRamps.push(...normalizeRamps(mod?.walkableRamps));
    if (Array.isArray(mod?.obstacleBoxes)) {
      for (const ob of mod.obstacleBoxes) allObstacleBoxes.push(ob);
    }
  }
  if (Array.isArray(stageEffectsMod?.obstacleBoxes)) {
    for (const ob of stageEffectsMod.obstacleBoxes) allObstacleBoxes.push(ob);
  }

  const localSurfaces = indexClubSurfaces(allRects,allCircles,allRamps);
  const termRects = normalizeRects(mainlandTerminalMod.walkableRects);
  const termCircles = normalizeCircles(mainlandTerminalMod.walkableCircles);
  const termRamps = normalizeRamps(mainlandTerminalMod.walkableRamps);
  const termObstacleBoxes = Array.isArray(mainlandTerminalMod.obstacleBoxes)
    ? mainlandTerminalMod.obstacleBoxes
    : [];

  // 5. 注册统一 customSurfaceProvider（100% 遵循 collision-contract.md §3）
  //    双域 O(1) 快速局部坐标系覆盖：
  //    - Domain A：滨江东路西岸市区 VIP 航站楼码头（termLx ∈ [-16, +16], termLz ∈ [-2.5, +57.0]）
  //    - Domain B：萝卜洲巴厘海岛与东岸水上别墅（islLx ∈ [-58, +92], islLz ∈ [-405, +162]）
  const PROVIDER_ID = 'luobozhou-sunset-bar';
  const _sampleOut = {
    y: 0,
    surfaceType: 'wood_deck',
    inWaterBlocked: false,
    overrideWater: true,
    forceOverride: true,
  };
  const _horizOut = {
    x: 0,
    z: 0,
    blocked: false,
    hitGuardrail: false,
    normalX: 0,
    normalZ: 0,
  };

  function sampleSurfaceInFrame(lx, lz, terrainY, rects, circles, ramps, refY, opts, groundCutoffY) {
    const hasRef = Number.isFinite(refY);
    const stepUp = opts && Number.isFinite(opts.stepUp) ? opts.stepUp : 0.95;
    const maxAllowedY = hasRef ? refY + stepUp : Infinity;

    let bestY = -Infinity;
    let bestType = 'stone';
    let bestGroundY = -Infinity;
    let bestGroundType = 'stone';

    for (let i = 0; i < ramps.length; i++) {
      const rp = ramps[i];
      const rdx = lx - rp.lx;
      const rdz = lz - rp.lz;
      const rx = rp.yaw === 0 ? rdx : rdx * rp.cos - rdz * rp.sin;
      const rz = rp.yaw === 0 ? rdz : rdx * rp.sin + rdz * rp.cos;
      if (Math.abs(rx) > rp.halfW + 0.06 || Math.abs(rz) > rp.halfL + 0.06) continue;
      const t =
        rp.axis === 'x'
          ? clamp((rx + rp.halfW) / Math.max(1e-4, rp.halfW * 2), 0, 1)
          : clamp((rz + rp.halfL) / Math.max(1e-4, rp.halfL * 2), 0, 1);
      let localY = rp.yStart + (rp.yEnd - rp.yStart) * t;
      if (rp.archRise !== 0) {
        localY += rp.archRise * Math.sin(t * Math.PI);
      }
      const worldY = terrainY + localY;
      if (worldY <= maxAllowedY && worldY > bestY) {
        bestY = worldY;
        bestType = rp.surfaceType || 'wood_stairs';
      }
      if (!hasRef && localY < groundCutoffY && worldY > bestGroundY) {
        bestGroundY = worldY;
        bestGroundType = rp.surfaceType || 'wood_stairs';
      }
    }

    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const rdx = lx - c.lx;
      const rdz = lz - c.lz;
      const rr = c.radius + 0.04;
      if (rdx * rdx + rdz * rdz > rr * rr) continue;
      const worldY = terrainY + c.y;
      if (worldY <= maxAllowedY && worldY > bestY) {
        bestY = worldY;
        bestType = c.surfaceType || 'stone_plaza';
      }
      if (!hasRef && c.y < groundCutoffY && worldY > bestGroundY) {
        bestGroundY = worldY;
        bestGroundType = c.surfaceType || 'stone_plaza';
      }
    }

    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const rdx = lx - r.lx;
      const rdz = lz - r.lz;
      if (r.radius > 0) {
        const rr = r.radius + 0.04;
        if (rdx * rdx + rdz * rdz > rr * rr) continue;
      } else {
        const rx = r.yaw === 0 ? rdx : rdx * r.cos - rdz * r.sin;
        const rz = r.yaw === 0 ? rdz : rdx * r.sin + rdz * r.cos;
        if (Math.abs(rx) > r.halfW + 0.04 || Math.abs(rz) > r.halfL + 0.04) continue;
      }
      const worldY = terrainY + r.y;
      if (worldY <= maxAllowedY && worldY > bestY) {
        bestY = worldY;
        bestType = r.surfaceType || 'wood_deck';
      }
      if (!hasRef && r.y < groundCutoffY && worldY > bestGroundY) {
        bestGroundY = worldY;
        bestGroundType = r.surfaceType || 'wood_deck';
      }
    }

    if (!hasRef && bestGroundY > -Infinity) {
      bestY = bestGroundY;
      bestType = bestGroundType;
    }

    if (bestY === -Infinity) return null;

    _sampleOut.y = bestY;
    _sampleOut.surfaceType = bestType;
    _sampleOut.inWaterBlocked = false;
    _sampleOut.overrideWater = true;
    _sampleOut.forceOverride = true;
    return _sampleOut;
  }

  function islandSurface(y, type) {
    _sampleOut.y=ISLAND_FRAME.TERRAIN_Y+y;
    _sampleOut.surfaceType=type;
    return _sampleOut;
  }

  function sampleSurface(x, z, refY, opts) {
    // Domain A: 滨江东路西岸市区 VIP 航站楼码头
    const tdx = x - MAINLAND_TERMINAL_FRAME.ORIGIN.x;
    const tdz = z - MAINLAND_TERMINAL_FRAME.ORIGIN.z;
    const tlx = tdx * _COS_TERM - tdz * _SIN_TERM;
    if (tlx >= -16 && tlx <= 16) {
      const tlz = tdx * _SIN_TERM + tdz * _COS_TERM;
      if (tlz >= -2.5 && tlz <= 57.0) {
        const res = sampleSurfaceInFrame(
          tlx,
          tlz,
          MAINLAND_TERMINAL_FRAME.TERRAIN_Y,
          termRects,
          termCircles,
          termRamps,
          refY,
          opts,
          10.0
        );
        if (res) return res;
      }
    }

    // Domain B: 萝卜洲巴厘海岛与东岸水上别墅（groundCutoffY = 3.95：完整纳入 3.20m 悬崖与 3.55m 灯塔圆廊，仍自动排除 4.22m 主吧二层）
    const dx = x - ISLAND_FRAME.ORIGIN.x;
    const dz = z - ISLAND_FRAME.ORIGIN.z;
    const lx = dx * _COS_ISLAND - dz * _SIN_ISLAND;
    if (lx < -58 || lx > 92) return null;
    const lz = dx * _SIN_ISLAND + dz * _COS_ISLAND;
    if (lz < -405 || lz > 162) return null;

    if (lz>=LAGOON.cave && lz<=LAGOON.end && lx< -8 && lx>=LAGOON.left) {
      const maxLy=Number.isFinite(refY) ? refY-ISLAND_FRAME.TERRAIN_Y+(opts?.stepUp??.95) : 0;
      if (lz>=JUMP.base && lz<=JUMP.end && Math.abs(lx-JUMP.x)<=JUMP.width/2 && maxLy>=GALLERY.height)
        return islandSurface(GALLERY.height,'diving_board');
      const slide=flumeSample(lx,lz);
      if (slide && maxLy>=slide.height) {
        return {
          ...islandSurface(slide.height,'water_slide'),
          slopeSlideX:slide.vx*_COS_ISLAND+slide.vz*_SIN_ISLAND,
          slopeSlideZ:slide.vz*_COS_ISLAND-slide.vx*_SIN_ISLAND,
        };
      }
      if (inLagoon(lx,lz)) return islandSurface(lagoonFloor(lx,lz),'pool_floor');
    }
    if (lz>-52 && lz<-20 && lx>-11 && lx<17) {
      const r=Math.hypot(lx-BOWL.x,lz-BOWL.z);
      // An actual opening in the island. The normal sand provider would win
      // highest-surface selection on entry and cause a drop on the first step.
      if (r < BOWL.radius) return islandSurface(bowlHeight(r), 'stone_plaza');
      if (lx>=BOWL.x && r>=GALLERY.inner-.04 && r<=GALLERY.outer+.04 &&
          Number.isFinite(refY) && refY+(opts?.stepUp ?? .95)>=ISLAND_FRAME.TERRAIN_Y+GALLERY.height) {
        return islandSurface(GALLERY.height,'stone_terrace');
      }
    }

    const cell = localSurfaces(lx,lz);
    if (!cell) return null;
    return sampleSurfaceInFrame(
      lx,
      lz,
      ISLAND_FRAME.TERRAIN_Y,
      cell.rects,
      cell.circles,
      cell.ramps,
      refY,
      opts,
      3.95
    );
  }

  function resolveHorizontal(x, refY, z, radius, isVehicle) {
    _horizOut.x = x;
    _horizOut.z = z;
    _horizOut.blocked = false;
    _horizOut.hitGuardrail = false;
    _horizOut.normalX = 0;
    _horizOut.normalZ = 0;

    const r = Number.isFinite(radius) && radius > 0 ? radius : 0.35;

    // Domain A: 滨江东路西岸市区 VIP 航站楼码头水平边界与人车分流防坠护栏
    const tdx = x - MAINLAND_TERMINAL_FRAME.ORIGIN.x;
    const tdz = z - MAINLAND_TERMINAL_FRAME.ORIGIN.z;
    const tlx = tdx * _COS_TERM - tdz * _SIN_TERM;
    if (tlx >= -18 && tlx <= 18) {
      const tlz = tdx * _SIN_TERM + tdz * _COS_TERM;
      if (tlz >= -2.5 && tlz <= 57.5) {
        const refTly = Number.isFinite(refY) ? refY - MAINLAND_TERMINAL_FRAME.TERRAIN_Y : 0;
        let nx = tlx;
        let nz = tlz;
        let hit = false;
        let nlx = 0;
        let nlz = 0;

        if (isVehicle) {
          // 允许超跑与电驴自由驶入代客落客广场（lz <= 13.2，含 4 个 VIP 泊位），禁止冲入候船厅台阶与临江栈桥
          if (nz > 13.2 - r && Math.abs(nx) < 14.0 + r) {
            nz = 13.2 - r;
            nlz = -1;
            hit = true;
          }
        } else if (tlz >= 14.0 && tlz <= 25.15 && refTly >= 0.05) {
          // 候船大厅三面玻璃护栏防落水兜底（保留中央 8m 下行至栈桥的楼梯口 100% 畅通）
          if (nx < -10.65 + r) { nx = -10.65 + r; nlx = 1; hit = true; }
          if (nx > 10.65 - r) { nx = 10.65 - r; nlx = -1; hit = true; }
          if (Math.abs(nx) >= 3.85 && nz > 24.65 - r) {
            nz = 24.65 - r;
            nlz = -1;
            hit = true;
          }
        } else if (tlz > 29.3 && tlz < 48.05) {
          // 28m 临江白橡木栈桥 + 北侧全景打卡阳台（lx ∈ [+4, +12], lz ∈ [34, 44]）护栏防坠兜底
          if (nx > 3.65 - r && tlz >= 34.0 && tlz <= 44.0) {
            if (nx > 11.65 - r) { nx = 11.65 - r; nlx = -1; hit = true; }
            if (nz < 34.35 + r) { nz = 34.35 + r; nlz = 1; hit = true; }
            if (nz > 43.65 - r) { nz = 43.65 - r; nlz = -1; hit = true; }
          } else {
            if (nx < -3.65 + r) { nx = -3.65 + r; nlx = 1; hit = true; }
            const inBalconyDoorway = tlz >= 34.35 + r && tlz <= 43.65 - r;
            if (!inBalconyDoorway && nx > 3.65 - r) {
              nx = 3.65 - r;
              nlx = -1;
              hit = true;
            }
          }
        } else if (tlz >= 48.05) {
          // 24m × 6.5m T 型游艇靠泊平台外沿安全防落水兜底（完整保留登船门廊 [F] 触发范围）
          if (nx < -11.65 + r) { nx = -11.65 + r; nlx = 1; hit = true; }
          if (nx > 11.65 - r) { nx = 11.65 - r; nlx = -1; hit = true; }
          if (nz > 54.15 - r) { nz = 54.15 - r; nlz = -1; hit = true; }
          if (Math.abs(nx) >= 3.85 && nz < 48.35 + r) {
            nz = 48.35 + r;
            nlz = 1;
            hit = true;
          }
        }

        if (hit) {
          _horizOut.x = MAINLAND_TERMINAL_FRAME.ORIGIN.x + nx * _COS_TERM + nz * _SIN_TERM;
          _horizOut.z = MAINLAND_TERMINAL_FRAME.ORIGIN.z - nx * _SIN_TERM + nz * _COS_TERM;
          _horizOut.blocked = true;
          _horizOut.hitGuardrail = !isVehicle;
          const nLen = Math.hypot(nlx, nlz) || 1;
          const unx = nlx / nLen;
          const unz = nlz / nLen;
          _horizOut.normalX = unx * _COS_TERM + unz * _SIN_TERM;
          _horizOut.normalZ = -unx * _SIN_TERM + unz * _COS_TERM;
        }
        return _horizOut;
      }
    }

    // Domain B: 萝卜洲巴厘海岛与高台护栏
    const dx = x - ISLAND_FRAME.ORIGIN.x;
    const dz = z - ISLAND_FRAME.ORIGIN.z;
    const lx = dx * _COS_ISLAND - dz * _SIN_ISLAND;
    if (lx < -58 || lx > 92) return _horizOut;
    const lz = dx * _SIN_ISLAND + dz * _COS_ISLAND;
    if (lz < -405 || lz > 162) return _horizOut;

    const refLy = Number.isFinite(refY) ? refY - ISLAND_FRAME.TERRAIN_Y : 0;
    let nx = lx;
    let nz = lz;
    let hit = false;
    let nlx = 0;
    let nlz = 0;

    // 1) 禁止机动载具驶入巴厘无边泳池台地（保持人车分离与游泳安全）
    if (isVehicle) {
      const minX = -28.2 - r;
      const maxX = 28.2 + r;
      const minZ = 41.8 - r;
      const maxZ = 76.2 + r;
      if (nx > minX && nx < maxX && nz > minZ && nz < maxZ) {
        const dL = nx - minX;
        const dR = maxX - nx;
        const dN = nz - minZ;
        const dS = maxZ - nz;
        const m = Math.min(dL, dR, dN, dS);
        if (m === dL) { nx = minX; nlx = -1; }
        else if (m === dR) { nx = maxX; nlx = 1; }
        else if (m === dN) { nz = minZ; nlz = -1; }
        else { nz = maxZ; nlz = 1; }
        hit = true;
      }
    }

    // 2) 二层落日空中露台 + 西翼 2F VIP 阁 + 空中廊桥玻璃护栏防穿出兜底（保留廊桥互通口与双楼梯井 100% 畅通）
    if (!hit && refLy >= 3.7 && lx >= -31.8 && lx <= 12.8 && lz >= 9.2 && lz <= 40.8 && !flumeSample(lx,lz)) {
      const inBridgeMouth = lz >= 21.6 && lz <= 26.4;
      if (lx >= -12.3) {
        if (nx > 11.75 - r) { nx = 11.75 - r; nlx = -1; hit = true; }
        if (!inBridgeMouth && nx < -11.75 + r) { nx = -11.75 + r; nlx = 1; hit = true; }
        if (nz < 10.25 + r) { nz = 10.25 + r; nlz = 1; hit = true; }
        if (nz > 39.75 - r) { nz = 39.75 - r; nlz = -1; hit = true; }
      } else if (lx > -19.2) {
        if (nz < 21.65 + r && !(lx>-18.25+r && lx< -15.65-r)) { nz = 21.65 + r; nlz = 1; hit = true; }
        if (nz > 26.35 - r) { nz = 26.35 - r; nlz = -1; hit = true; }
      } else {
        if (nx < -30.75 + r) { nx = -30.75 + r; nlx = 1; hit = true; }
        if (!inBridgeMouth && nx > -19.25 - r) { nx = -19.25 - r; nlx = -1; hit = true; }
        if (nz < 13.25 + r && Math.abs(lx-GALLERY.west)>GALLERY.width/2-r) { nz = 13.25 + r; nlz = 1; hit = true; }
        if (nz > 34.75 - r && Math.abs(lx-JUMP.x)>JUMP.width/2-r) { nz = 34.75 - r; nlz = -1; hit = true; }
      }
    }

    // 3) 北端 11m 西悬崖玻璃天桥三面玻璃栏杆防坠兜底（东口对接灯塔圆亭 100% 开放）
    if (!hit && refLy >= 2.6 && lx >= -31.8 && lx <= -17.0 && lz >= -137.5 && lz <= -126.5) {
      if (nx < -30.65 + r) { nx = -30.65 + r; nlx = 1; hit = true; }
      if (nz < -135.45 + r) { nz = -135.45 + r; nlz = 1; hit = true; }
      if (nz > -128.55 - r) { nz = -128.55 - r; nlz = -1; hit = true; }
    }

    // 4) 东翼 Alila 悬挑亲水玻璃露台外沿护栏防落水兜底（西侧接主酒吧与南北台阶 100% 开放）
    if (!hit && Math.abs(refLy - 0.62) < 0.85 && lx >= 34.5 && lx <= 42.0 && lz >= 13.5 && lz <= 34.5) {
      if (nx > 40.55 - r) { nx = 40.55 - r; nlx = -1; hit = true; }
      if (nz < 14.45 + r) { nz = 14.45 + r; nlz = 1; hit = true; }
      if (nz > 33.55 - r) { nz = 33.55 - r; nlz = -1; hit = true; }
    }

    if (hit) {
      _horizOut.x = ISLAND_FRAME.ORIGIN.x + nx * _COS_ISLAND + nz * _SIN_ISLAND;
      _horizOut.z = ISLAND_FRAME.ORIGIN.z - nx * _SIN_ISLAND + nz * _COS_ISLAND;
      _horizOut.blocked = true;
      _horizOut.hitGuardrail = !isVehicle;
      const nLen = Math.hypot(nlx, nlz) || 1;
      const unx = nlx / nLen;
      const unz = nlz / nLen;
      _horizOut.normalX = unx * _COS_ISLAND + unz * _SIN_ISLAND;
      _horizOut.normalZ = -unx * _SIN_ISLAND + unz * _COS_ISLAND;
    }
    return _horizOut;
  }

  // 5b. 泳池畅游世界坐标采样与多人水波纹触发桥接（对接 PlayerController + RemotePlayerManager）
  const _swimWorldOut = {
    inPool: false,
    basinId: null,
    waterY: 0,
    floorY: 0,
    deckY: 0,
    onSwimStairs: false,
    nearEdge: false,
    exitWorld: null,
  };
  function samplePoolSwimWorld(wx, wz, refWorldY = null) {
    if (typeof poolVillasMod?.samplePoolSwimAt !== 'function') return null;
    const dx = wx - ISLAND_FRAME.ORIGIN.x;
    const dz = wz - ISLAND_FRAME.ORIGIN.z;
    const lx = dx * _COS_ISLAND - dz * _SIN_ISLAND;
    if (lx < LAGOON.left || lx > 26) return null;
    const lz = dx * _SIN_ISLAND + dz * _COS_ISLAND;
    if (lz < LAGOON.cave || lz > 73) return null;
    const refLy = Number.isFinite(refWorldY) ? refWorldY - ISLAND_FRAME.TERRAIN_Y : null;
    const localRes = (refLy <= LAGOON.lip + .5 && lagoonSwimAt(lx,lz)) || poolVillasMod.samplePoolSwimAt(lx, lz, refLy);
    if (!localRes || !localRes.inPool) return null;
    _swimWorldOut.inPool = true;
    _swimWorldOut.canDive = Boolean(localRes.canDive);
    _swimWorldOut.autoDive = localRes.autoDive || 0;
    _swimWorldOut.basinId = localRes.basinId || 'upper_main';
    _swimWorldOut.waterY = ISLAND_FRAME.TERRAIN_Y + localRes.waterLy;
    _swimWorldOut.floorY = ISLAND_FRAME.TERRAIN_Y + localRes.floorLy;
    _swimWorldOut.deckY = ISLAND_FRAME.TERRAIN_Y + localRes.deckLy;
    _swimWorldOut.onSwimStairs = Boolean(localRes.onSwimStairs);
    _swimWorldOut.nearEdge = Boolean(localRes.nearEdge);
    if (localRes.exitLocal) {
      _swimWorldOut.exitWorld = ISLAND_FRAME.localToWorld(
        localRes.exitLocal.lx,
        localRes.exitLocal.ly,
        localRes.exitLocal.lz
      );
    } else {
      _swimWorldOut.exitWorld = null;
    }
    return _swimWorldOut;
  }

  function updateSwimRippleWorld(actorId, worldPos, waterY, speed, isSprinting, triggerSplash, dt) {
    if (typeof poolVillasMod?.updateSwimRipple !== 'function' || !worldPos) return;
    const dx = worldPos.x - ISLAND_FRAME.ORIGIN.x;
    const dz = worldPos.z - ISLAND_FRAME.ORIGIN.z;
    const lx = dx * _COS_ISLAND - dz * _SIN_ISLAND;
    const lz = dx * _SIN_ISLAND + dz * _COS_ISLAND;
    if (lx < LAGOON.left || lx > 26 || lz < LAGOON.cave || lz > 73) return;
    let waterLy = Number.isFinite(waterY) ? waterY - ISLAND_FRAME.TERRAIN_Y : null;
    if (waterLy === null && typeof poolVillasMod.samplePoolSwimAt === 'function') {
      const s = lagoonSwimAt(lx,lz) || poolVillasMod.samplePoolSwimAt(lx, lz, null);
      if (s && s.inPool) waterLy = s.waterLy;
    }
    if (!Number.isFinite(waterLy)) waterLy = 1.72;
    refreshIsland?.();
    poolVillasMod.updateSwimRipple(
      actorId || 'local',
      lx,
      lz,
      waterLy,
      speed || 0,
      Boolean(isSprinting),
      Boolean(triggerSplash),
      dt || 0.016
    );
  }

  // 6. 注册 2D WorldCollision 动态 OBB + 自定义地表 + 3D MeshObstacleGrid（仅注册静态岛体与市区航站楼，绝不烘焙移动游艇！）
  const registeredObbIds = [];
  if (collision) {
    if (typeof collision.registerCustomSurfaceProvider === 'function') {
      collision.registerCustomSurfaceProvider(PROVIDER_ID, {
        sampleSurface,
        resolveHorizontal,
      });
    }
    if (typeof collision.setDynamicOBB === 'function') {
      for (let i = 0; i < allObstacleBoxes.length; i++) {
        const ob = allObstacleBoxes[i];
        if (!ob || !(ob.halfW > 0) || !(ob.halfL > 0)) continue;
        const wPos = ISLAND_FRAME.localToWorld(ob.lx, 0, ob.lz);
        const obbId = `lbz_obb_${ob.id || i}`;
        collision.setDynamicOBB(obbId, {
          cx: wPos.x,
          cz: wPos.z,
          halfW: ob.halfW,
          halfL: ob.halfL,
          yaw: ISLAND_FRAME.ISLAND_YAW + (Number.isFinite(ob.yaw) ? ob.yaw : 0),
          yMin: Number.isFinite(ob.yMin) ? ISLAND_FRAME.TERRAIN_Y + ob.yMin : ISLAND_FRAME.TERRAIN_Y - 1.5,
          yMax: Number.isFinite(ob.yMax) ? ISLAND_FRAME.TERRAIN_Y + ob.yMax : ISLAND_FRAME.TERRAIN_Y + 6.0,
          tag: ob.tag || 'luobozhou-sunset-bar',
        });
        registeredObbIds.push(obbId);
      }

      for (let i = 0; i < termObstacleBoxes.length; i++) {
        const ob = termObstacleBoxes[i];
        if (!ob || !(ob.halfW > 0) || !(ob.halfL > 0)) continue;
        const wPos = MAINLAND_TERMINAL_FRAME.localToWorld(ob.lx, 0, ob.lz);
        const obbId = `lbz_term_obb_${ob.id || i}`;
        collision.setDynamicOBB(obbId, {
          cx: wPos.x,
          cz: wPos.z,
          halfW: ob.halfW,
          halfL: ob.halfL,
          yaw: MAINLAND_TERMINAL_FRAME.YAW + (Number.isFinite(ob.yaw) ? ob.yaw : 0),
          yMin: Number.isFinite(ob.yMin)
            ? MAINLAND_TERMINAL_FRAME.TERRAIN_Y + ob.yMin
            : MAINLAND_TERMINAL_FRAME.TERRAIN_Y - 1.5,
          yMax: Number.isFinite(ob.yMax)
            ? MAINLAND_TERMINAL_FRAME.TERRAIN_Y + ob.yMax
            : MAINLAND_TERMINAL_FRAME.TERRAIN_Y + 6.0,
          tag: ob.tag || 'luobozhou-mainland-terminal',
        });
        registeredObbIds.push(obbId);
      }
    }
  }

  rootGroup.updateMatrixWorld(true);
  // 严格仅向 MeshObstacleGrid 静态分桶注册静态建筑组（islandGroup 与 mainlandTerminalGroup）；
  // 移动中的双艘 22m 游艇由 BaliShuttleFerry 每帧通过 collision.setDynamicOBB 同步动态船体碰撞！
  if (obstacleGrid && typeof obstacleGrid.addStaticLayer === 'function') {
    obstacleGrid.addStaticLayer(islandGroup);
    obstacleGrid.addStaticLayer(mainlandTerminalGroup);
  } else if (obstacleGrid && typeof obstacleGrid.addDynamicSource === 'function') {
    obstacleGrid.addDynamicSource(PROVIDER_ID, islandGroup);
    obstacleGrid.addDynamicSource(`${PROVIDER_ID}_terminal`, mainlandTerminalGroup);
  }

  // 7. 实景跨江游艇 [F] 登船交互（完全取代瞬间传送，真乘船横渡百里柳江！）
  function getInteractPrompt(playerPos) {
    return shuttleFerryMod.getInteractPrompt(playerPos);
  }

  function handleInteract(playerPos) {
    return shuttleFerryMod.handleInteract(playerPos);
  }

  function syncDepartureBoardsAndGangways(refreshMainlandBoard = false, refreshIslandBoard = false) {
    const mlInfo = shuttleFerryMod.getMainlandBoardInfo();
    const islInfo = shuttleFerryMod.getIslandBoardInfo();
    mainlandTerminalMod.setGangwayOpen(Boolean(mlInfo?.gangwayOpen));
    terrainMod.setIslandGangwayOpen?.(Boolean(islInfo?.gangwayOpen));
    if (refreshMainlandBoard) {
      mainlandTerminalMod.updateDepartureBoard(mlInfo);
    }
    if (refreshIslandBoard) {
      terrainMod.updateIslandDepartureBoard?.(islInfo);
    }
  }
  syncDepartureBoardsAndGangways(true, true);

  // 8. 昼夜光影联动 / 白膜模式 / 动画帧循环
  let currentNightMix = 0;
  let currentClayMode = false;

  function setNightMix(n) {
    const clamped = clamp(Number(n) || 0, 0, 1);
    if (Math.abs(clamped - currentNightMix) < 1e-4) return;
    currentNightMix = clamped;
    refreshIsland?.();
    refreshTerminal?.();
    mats.setNightMix(clamped);
    for (let i = 0; i < submodules.length; i++) {
      submodules[i]?.setNightMix?.(clamped);
    }
    stageEffectsMod?.setNightMix?.(clamped);
    champagneParadeMod?.setNightMix?.(clamped);
    mainlandTerminalMod.setNightMix?.(clamped);
    shuttleFerryMod.setNightMix?.(clamped);
  }

  function setTimeOfDay(tod, nightGlowOverride = null) {
    if (Number.isFinite(nightGlowOverride)) {
      setNightMix(nightGlowOverride);
      return;
    }
    const target = tod === 'night' ? 1.0 : tod === 'sunset' ? 0.52 : 0.0;
    setNightMix(target);
  }

  function setClayMode(isClay) {
    const next = Boolean(isClay);
    if (next === currentClayMode) return;
    currentClayMode = next;
    refreshIsland?.();
    refreshTerminal?.();
    mats.setClayMode(next);
    for (let i = 0; i < submodules.length; i++) {
      submodules[i]?.setClayMode?.(next);
    }
    stageEffectsMod?.setClayMode?.(next);
    champagneParadeMod?.setClayMode?.(next);
    mainlandTerminalMod.setClayMode?.(next);
    shuttleFerryMod.setClayMode?.(next);
  }

  let latestClubBeatState = null;
  function setClubBeatState(beatState) {
    latestClubBeatState = beatState || null;
  }

  let _hasWarmedIsland = false;
  let _hasWarmedTerminal = false;
  let _boardSyncAccum = 0;

  function update(dt, elapsed, nightMix = currentNightMix, cameraPos = null) {
    const safeDt = Math.max(0, Math.min(0.1, Number(dt) || 0.016));
    if (Number.isFinite(nightMix) && Math.abs(nightMix - currentNightMix) >= 0.005) {
      setNightMix(nightMix);
    }

    // 22m 双艘跨江游艇始终按全服世界时钟实时航行并同步动态船体 OBB（极低 CPU 开销）
    shuttleFerryMod.update(safeDt, elapsed, currentNightMix);

    const hasCam = Boolean(cameraPos && Number.isFinite(cameraPos.x) && Number.isFinite(cameraPos.z));
    let termDistSq = Infinity;
    let islDistSq = Infinity;
    let islPierDistSq = Infinity;
    if (hasCam) {
      const tdx = cameraPos.x - MAINLAND_TERMINAL_FRAME.ORIGIN.x;
      const tdz = cameraPos.z - MAINLAND_TERMINAL_FRAME.ORIGIN.z;
      termDistSq = tdx * tdx + tdz * tdz;
      const idx = cameraPos.x - ISLAND_FRAME.ORIGIN.x;
      const idz = cameraPos.z - ISLAND_FRAME.ORIGIN.z;
      islDistSq = idx * idx + idz * idz;
      const pdx = cameraPos.x - islandBoarding.x;
      const pdz = cameraPos.z - islandBoarding.z;
      islPierDistSq = pdx * pdx + pdz * pdz;
    }

    // 仅在镜头距对应码头 <= 140m 时每 0.25s 检查刷新 Canvas 2D 实时看板（航行江中零额外纹理上传）
    _boardSyncAccum += safeDt;
    const tickBoards = _boardSyncAccum >= 0.25;
    if (tickBoards) _boardSyncAccum = 0;
    const refreshMlBoard = tickBoards && (!hasCam || termDistSq <= 140 * 140);
    const refreshIslBoard = tickBoards && (!hasCam || islPierDistSq <= 140 * 140);
    syncDepartureBoardsAndGangways(refreshMlBoard, refreshIslBoard);

    // 市区 VIP 航站楼距离裁剪（<= 480m 更新叠水水墙、火盆、椰林与液压舷梯平滑动画）
    if (!_hasWarmedTerminal || !hasCam || termDistSq <= 480 * 480) {
      _hasWarmedTerminal = true;
      refreshTerminal?.();
      mainlandTerminalMod.update(safeDt, elapsed, currentNightMix);
    }

    // 萝卜洲海岛距离裁剪（<= 560m 更新无边泳池水波、棕榈摇曳、篝火、DJ 舞美激光、热舞 NPC、神龙套巡游与西码头液压廊桥）
    if (!_hasWarmedIsland || !hasCam || islDistSq <= 560 * 560) {
      _hasWarmedIsland = true;
      refreshIsland?.();
      for (let i = 0; i < submodules.length; i++) {
        submodules[i]?.update?.(safeDt, elapsed, currentNightMix, latestClubBeatState);
      }
      stageEffectsMod?.update?.(safeDt, elapsed, currentNightMix, latestClubBeatState);
      champagneParadeMod?.update?.(safeDt, elapsed, currentNightMix, latestClubBeatState);
    }
  }

  // 8b. 萝卜洲酒吧模拟人生交互点位导出（全部经 ISLAND_FRAME.localToWorld 严格变换，0 穿模！）
  //     主吧台保留的 8 张高脚椅中心在 F1_Y = +0.62（南 z=28.72 / 北 z=20.08 / 西 x=-5.92 / 东 x=+5.92）
  //     椅垫顶面 localY = F1_Y + 0.72 + 0.068 ≈ +1.41，落座脚部参考高度 F1_Y + 0.34（坐姿贴合高脚椅面），离座落于椅外侧 +0.82m 洁净通道
  let venues;
  function getBarVenues() {
    if (venues) return venues;
    const F1_Y = 0.62;
    const BAR_CZ = 24.4;
    const STOOL_SEAT_LY = F1_Y + 0.816; // cushion top, shared with the seated rig
    const mkStool = (id, lx, lz, exitLx, exitLz, faceLocalYaw) => {
      const seat = ISLAND_FRAME.localToWorld(lx, STOOL_SEAT_LY, lz);
      const stand = ISLAND_FRAME.localToWorld(exitLx, F1_Y, exitLz);
      return {
        id,
        x: seat.x,
        y: seat.y,
        z: seat.z,
        yaw: ISLAND_FRAME.ISLAND_YAW + faceLocalYaw,
        exitX: stand.x,
        exitY: stand.y,
        exitZ: stand.z,
        exitYaw: ISLAND_FRAME.ISLAND_YAW + faceLocalYaw + Math.PI,
        interactRadius: 2.35,
      };
    };

    const mainBarStools = [
      // 南侧正对 8m 水晶酒塔与调酒师的 4 个黄金前排吧位
      mkStool('stool_s1', -2.58, 28.72, -2.58, 29.75, Math.PI),
      mkStool('stool_s2', -0.86, 28.72, -0.86, 29.75, Math.PI),
      mkStool('stool_s3', 0.86, 28.72, 0.86, 29.75, Math.PI),
      mkStool('stool_s4', 2.58, 28.72, 2.58, 29.75, Math.PI),
      // 北侧观景 2 个静谧吧位
      mkStool('stool_n1', -2.58, 20.08, -2.58, 19.05, 0),
      mkStool('stool_n2', 2.58, 20.08, 2.58, 19.05, 0),
      // 东西两侧社交吧位
      mkStool('stool_w1', -5.92, BAR_CZ, -6.95, BAR_CZ, Math.PI * 0.5),
      mkStool('stool_e1', 5.92, BAR_CZ, 6.95, BAR_CZ, -Math.PI * 0.5),
      mkStool('stool_s5', -4.3, 28.72, -4.3, 29.75, Math.PI),
      mkStool('stool_s6', 4.3, 28.72, 4.3, 29.75, Math.PI),
      mkStool('stool_n3', -0.86, 20.08, -0.86, 19.05, 0),
      mkStool('stool_n4', 0.86, 20.08, 0.86, 19.05, 0),
      mkStool('stool_n5', -4.3, 20.08, -4.3, 19.05, 0),
      mkStool('stool_n6', 4.3, 20.08, 4.3, 19.05, 0),
      mkStool('stool_w2', -5.92, 22.3, -6.95, 22.3, Math.PI * 0.5),
      mkStool('stool_e2', 5.92, 26.5, 6.95, 26.5, -Math.PI * 0.5),
    ];

    const mainBarCenter = ISLAND_FRAME.localToWorld(0.0, F1_Y, BAR_CZ);
    const orderDeskFront = ISLAND_FRAME.localToWorld(0.0, F1_Y, 29.6);
    const djDeckY = ISLAND_FRAME.ZONES.westDjStage.deckY;
    const djStandSpot = ISLAND_FRAME.localToWorld(-21.4 - 2.18, djDeckY + 0.16, -36.0);
    const djTriggerSpot = ISLAND_FRAME.localToWorld(-21.4 + 0.55, djDeckY, -36.0);
    const djExitSpot = ISLAND_FRAME.localToWorld(-21.4 + 1.25, djDeckY, -36.0);
    const poolWaterBar = ISLAND_FRAME.localToWorld(0.0, 1.72, 48.9);
    const beachEastCabanas = ISLAND_FRAME.localToWorld(15.5, 0.26, -18.0);
    const beachSouthBonfire = ISLAND_FRAME.localToWorld(-14.5, 0.38, -18.0);
    // 粉色火烈鸟漂浮泳圈位于 (-8.8, 50.2)，在其西侧开阔泳道 (-10.4, 50.2) 醒来（避开 x=-5.8 拱桥，正对火烈鸟！）
    const flamingoWakeup = ISLAND_FRAME.localToWorld(-10.4, 1.72 - 0.6, 50.2);
    const diceTables = typeof stageEffectsMod?.getDiceTableAnchors === 'function' ? stageEffectsMod.getDiceTableAnchors() : [];

    return venues = {
      main_bar_center: mainBarCenter,
      main_bar_order_zone: {
        id: 'main_bar',
        name: '萝卜洲 · 360° 落日吧台',
        x: orderDeskFront.x,
        y: orderDeskFront.y,
        z: orderDeskFront.z,
        radius: 6.8,
      },
      main_bar_stools: mainBarStools,
      dj_booth: {
        id: 'savaya_dj_booth',
        name: 'Savaya 水晶玻璃立方 · 现场 DJ 台',
        x: djTriggerSpot.x,
        y: djTriggerSpot.y,
        z: djTriggerSpot.z,
        radius: 5.4,
        stationX: djStandSpot.x,
        stationY: djStandSpot.y,
        stationZ: djStandSpot.z,
        stationYaw: ISLAND_FRAME.ISLAND_YAW + Math.PI * 0.5,
        exitX: djExitSpot.x,
        exitY: djExitSpot.y,
        exitZ: djExitSpot.z,
        exitYaw: ISLAND_FRAME.ISLAND_YAW + Math.PI * 0.5,
      },
      pool_water_bar: {
        id: 'pool_water_bar',
        name: '无边泳池 · 水中游吧',
        x: poolWaterBar.x,
        y: poolWaterBar.y,
        z: poolWaterBar.z,
        radius: 5.4,
      },
      beach_lounge_bar: {
        id: 'beach_lounge_bar',
        name: '东岸白帆卡座 · 沙滩篝火吧',
        x: beachEastCabanas.x,
        y: beachEastCabanas.y,
        z: beachEastCabanas.z,
        radius: 7.2,
        altSpots: [
          {
            id: 'bonfire_lounge',
            name: '落日篝火卡座酒水服务',
            x: beachSouthBonfire.x,
            y: beachSouthBonfire.y,
            z: beachSouthBonfire.z,
            radius: 7.2,
          },
        ],
      },
      dice_tables: diceTables,
      pool_tables: POOL_TABLES,
      flamingo_wakeup: {
        x: flamingoWakeup.x,
        y: flamingoWakeup.y,
        z: flamingoWakeup.z,
        yaw: ISLAND_FRAME.ISLAND_YAW + Math.PI * 0.5,
      },
      get champagne_pickup() { return champagneParadeMod?.getActiveChampagnePickup?.() || null; },
    };
  }

  function getFlamingoWakeupSpot() {
    const spot = ISLAND_FRAME.localToWorld(-10.4, 1.72 - 0.6, 50.2);
    return {
      x: spot.x,
      y: spot.y,
      z: spot.z,
      yaw: ISLAND_FRAME.ISLAND_YAW + Math.PI * 0.5,
    };
  }

  // 9. 精选摄影与巡检机位（覆盖市区 VIP 航站楼码头 + 百里柳江游艇跨江航线 + 萝卜洲全岛 ¥500M 旗舰地标）
  function getViewpoints() {
    const pt = (lx, ly, lz) => ISLAND_FRAME.localToWorld(lx, ly, lz);
    const tpt = (lx, ly, lz) => MAINLAND_TERMINAL_FRAME.localToWorld(lx, ly, lz);
    return {
      mainlandValetPlaza: {
        pos: tpt(-8.0, 4.8, -10.5),
        target: tpt(0.0, 2.8, 18.0),
      },
      mainlandTerminalHall: {
        pos: tpt(5.5, 3.4, 15.2),
        target: tpt(-4.5, 2.2, 23.0),
      },
      mainlandBoardingPier: {
        pos: tpt(-7.5, 4.6, 36.0),
        target: tpt(1.5, 1.4, 54.0),
      },
      mainlandOverlookToIsland: {
        pos: tpt(7.2, 2.4, 36.2),
        target: pt(-4.0, 4.0, 110.0),
      },
      midRiverShuttleCruise: {
        pos: { x: 428.0, y: 16.0, z: -1362.0 },
        target: { x: 472.0, y: -1.5, z: -1332.0 },
      },
      islandShuttleReception: {
        pos: pt(-18.5, 3.8, 145.0),
        target: pt(-11.0, 1.8, 129.0),
      },
      aerialOverview: {
        pos: pt(-105.0, 68.0, 118.0),
        target: pt(10.0, 4.0, -18.0),
      },
      aerialEastMaldives: {
        pos: pt(125.0, 56.0, 46.0),
        target: pt(20.0, 2.0, -24.0),
      },
      arrivalPier: {
        pos: pt(-4.0, 2.6, 136.0),
        target: pt(-2.0, 5.2, 86.0),
      },
      gatehouseAndLotusBlvd: {
        pos: pt(0.0, 4.6, 108.0),
        target: pt(0.0, 3.8, 60.0),
      },
      infinityPoolHero: {
        pos: pt(-18.0, 6.4, 77.0),
        target: pt(2.0, 3.8, 36.0),
      },
      infinityPoolSwim: {
        pos: pt(-13.0, 3.4, 63.5),
        target: pt(0.0, 2.2, 51.0),
      },
      overwaterVillasNecklace: {
        pos: pt(88.0, 12.0, 18.0),
        target: pt(52.0, 1.5, -34.0),
      },
      mainBarHero: {
        pos: pt(-24.0, 7.2, 46.0),
        target: pt(-1.0, 6.4, 24.0),
      },
      craftBarClose: {
        pos: pt(0.0, 2.5, 34.0),
        target: pt(0.0, 3.6, 22.0),
      },
      skyTerrace2F: {
        pos: pt(-4.0, 6.2, 32.0),
        target: pt(-22.0, 5.2, 24.0),
      },
      eastOverwaterVeranda: {
        pos: pt(48.0, 5.5, 42.0),
        target: pt(24.0, 3.2, 24.0),
      },
      eastCabanas: {
        pos: pt(42.0, 5.2, 14.0),
        target: pt(24.0, 2.0, -28.0),
      },
      westBonfireAndDj: {
        pos: pt(14.0, 7.5, -10.0),
        target: pt(-18.0, 4.2, -36.0),
      },
      memoryWall: {
        pos: pt(0.0, 2.4, 10.0),
        target: pt(0.0, 2.0, 4.2),
      },
      overwaterSwing: {
        pos: pt(-23.0, 2.5, -79.0),
        target: pt(-35.5, 1.2, -91.0),
      },
      northLighthouse: {
        pos: pt(20.0, 10.5, -92.0),
        target: pt(-3.0, 11.5, -132.0),
      },
      karstSkywalkAndBalloon: {
        pos: pt(-42.0, 14.0, -104.0),
        target: pt(6.0, 12.0, -140.0),
      },
    };
  }

  function dispose() {
    matrices?.forget(islandGroup);
    matrices?.forget(mainlandTerminalGroup);
    removeDetailFilter?.();
    removeGlassView?.();
    glassView.dispose();
    removeTerminalView?.();
    terminalView.dispose();
    removeIslandView?.();
    islandView.dispose();
    if (collision) {
      collision.unregisterCustomSurfaceProvider?.(PROVIDER_ID);
      if (typeof collision.removeDynamicOBB === 'function') {
        for (let i = 0; i < registeredObbIds.length; i++) {
          collision.removeDynamicOBB(registeredObbIds[i]);
        }
      }
    }
    obstacleGrid?.removeDynamicSource?.(PROVIDER_ID);
    obstacleGrid?.removeDynamicSource?.(`${PROVIDER_ID}_terminal`);
    shuttleFerryMod.dispose();
    mainlandTerminalMod.dispose();
    champagneParadeMod?.dispose?.();
    stageEffectsMod?.dispose?.();
    for (let i = 0; i < submodules.length; i++) {
      submodules[i]?.dispose?.();
    }
    for (let i = 0; i < batchInfo.mergedMeshes.length; i++) {
      batchInfo.mergedMeshes[i].geometry?.dispose();
    }
    mats.dispose();
  }

  return {
    group: rootGroup,
    getLodState: () => ({
      ...detailFilter.getStats(),
      distantIsland: islandView.isDistant(),
      distantTerminal: terminalView.isDistant(),
    }),
    islandGroup,
    mainlandTerminalGroup,
    frame: ISLAND_FRAME,
    mainlandFrame: MAINLAND_TERMINAL_FRAME,
    mainlandValetSpawn,
    mainlandBoarding,
    islandBoarding,
    mainlandTerminal: mainlandTerminalMod,
    shuttleFerry: shuttleFerryMod,
    isRidingShuttle: () => Boolean(shuttleFerryMod?.isRiding?.()),
    getShuttleRideState: () => shuttleFerryMod?.getRideState?.() || { riding: false },
    disembarkShuttle: (opts) => shuttleFerryMod?.disembark?.(opts),
    stats: {
      walkableRects: allRects.length + termRects.length,
      walkableCircles: allCircles.length + termCircles.length,
      walkableRamps: allRamps.length + termRamps.length,
      obstacleBoxes: allObstacleBoxes.length + termObstacleBoxes.length,
      terminalWalkableRects: termRects.length,
      terminalWalkableRamps: termRamps.length,
      terminalObstacleBoxes: termObstacleBoxes.length,
      registeredObbs: registeredObbIds.length,
      shuttleVessels: 2,
      mergedSourceMeshes: batchInfo.mergedSourceCount,
      mergedStaticBuckets: batchInfo.mergedBucketCount,
      dynamicMeshes: batchInfo.dynamicMeshCount,
    },
    sampleSurface,
    resolveHorizontal,
    samplePoolSwimWorld,
    updateSwimRippleWorld,
    swimmableZones: poolVillasMod?.swimmableZones || [],
    getInteractPrompt,
    handleInteract,
    setNightMix,
    setTimeOfDay,
    setClayMode,
    update,
    getViewpoints,
    getBarVenues,
    getFlamingoWakeupSpot,
    stageEffects: stageEffectsMod,
    champagneParade: champagneParadeMod,
    setClubBeatState,
    launchShenlongParade: (opts) => champagneParadeMod?.launchParade?.(opts),
    updateShenlongFlutes: (id, rem) => champagneParadeMod?.updateFluteCount?.(id, rem),
    getActiveChampagnePickup: () => champagneParadeMod?.getActiveChampagnePickup?.() || null,
    triggerClubPyro: (sec) => stageEffectsMod?.triggerPyroBurst?.(sec),
    triggerClubLaserStrobe: (sec) => stageEffectsMod?.triggerLaserStrobe?.(sec),
    dispose,
  };
}
