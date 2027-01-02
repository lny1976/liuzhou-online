import * as THREE from 'three';
import {
  getShopSignMaterial,
  getVerticalSignMaterial,
  getRooftopSignMaterial,
  setShopSignTimeOfDay,
  setShopSignAtmosphere,
  setShopSignPbrMix,
} from './ShopSignAtlas.js';
import {
  getShopWindowMaterial,
  setShopWindowTimeOfDay,
  setShopWindowAtmosphere,
  setShopWindowPbrMix,
} from './ShopWindowMaterial.js';
import {
  getUpperWindowInteriorMaterial,
  setUpperWindowTimeOfDay,
  setUpperWindowAtmosphere,
  setUpperWindowPbrMix,
} from './WindowInteriorMaterial.js';
const MESH_SPECS = Object.freeze([
  {
    key: 'primary',
    mat: 'buildingPrimaryVC',
    fallback: 'buildingPrimary',
    label: 'Primary',
    cast: true,
    receive: true,
    order: 0,
  },
  {
    key: 'secondary',
    mat: 'buildingSecondaryVC',
    fallback: 'buildingSecondary',
    label: 'Secondary',
    cast: true,
    receive: true,
    order: 0,
  },
  { key: 'roof', mat: 'buildingRoofVC', fallback: 'buildingRoof', label: 'Roof', cast: true, receive: true, order: 0 },
  { key: 'glass', mat: 'buildingGlassVC', fallback: 'glass', label: 'Glass', cast: false, receive: true, order: 1 },
  {
    key: 'signage',
    mat: 'buildingSignageVC',
    fallback: 'buildingAccent',
    label: 'Signage',
    cast: false,
    receive: true,
    order: 1,
  },
]);

// 将连续数组一次挂到属性上。使用 BufferAttribute 保留接收到的底层数组，
// 避免 Float32BufferAttribute 等便利构造函数对已打包数据的再次复制。
function geometry({ position, normal, color, uv, base, index, bounds }) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  if (normal) geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3, true));
  if (color) geo.setAttribute('color', new THREE.BufferAttribute(color, 3, true));
  if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (base) geo.setAttribute('aBase', new THREE.BufferAttribute(base, 1));
  if (index) geo.setIndex(new THREE.BufferAttribute(index, 1));
  if (bounds) {
    const a = new THREE.Vector3().fromArray(bounds);
    const b = new THREE.Vector3().fromArray(bounds, 3);
    geo.boundingBox = new THREE.Box3(a, b);
    geo.boundingSphere = new THREE.Sphere(geo.boundingBox.getCenter(new THREE.Vector3()), bounds[6]);
  } else {
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }
  return geo;
}

// 画布、图集、材质和 Three 场景始终只在渲染线程创建。
// 同步、分帧、Worker 只改变数组到达时机，共用相同的远近景、光照、碰撞和射线设置。
export function attachBuildingTile(parent, lib, { info, layers }) {
  const tile = new THREE.Group();
  tile.name = `BuildingTile_${info.tx}_${info.tz}`;
  tile.userData = info;
  const mat = (key, fallback) => lib.get(key) || lib.get(fallback);
  function add(label, obj, flags, order = 0) {
    obj.name = tile.name + '_' + label;
    obj.renderOrder = order;
    obj.userData = { ...flags, isBuildingNearDetail: true, isBuildingFarLod: false, cpuReleaseMode: 'fullStatic' };
    if (flags?.obstacle === false) obj.raycast = () => {};
    tile.add(obj);
    return obj;
  }

  for (const spec of MESH_SPECS) {
    const buffer = layers[spec.key];
    if (!buffer) continue;
    const material = spec.key === 'glass' ? getUpperWindowInteriorMaterial(lib) : mat(spec.mat, spec.fallback);
    const mesh = add(spec.label, new THREE.Mesh(geometry(buffer), material), null, spec.order);
    mesh.castShadow = spec.cast;
    mesh.receiveShadow = spec.receive;
  }
  if (layers.lod) {
    const material = lib.materials?.buildingFarVC || mat('buildingPrimaryVC', 'buildingPrimary');
    const mesh = new THREE.Mesh(geometry(layers.lod), material);
    mesh.name = tile.name + '_FarLOD';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.visible = info.mobileFarLodOnly === true;
    mesh.userData = {
      farLod: true,
      isBuildingFarLod: true,
      isBuildingNearDetail: false,
      obstacle: false,
      cpuReleaseMode: 'fullStatic',
    };
    tile.add(mesh);
  }
  if (layers.shopGlass) add('ShopWindows', new THREE.Mesh(geometry(layers.shopGlass), getShopWindowMaterial()));
  if (layers.signText)
    add('SignText', new THREE.Mesh(geometry(layers.signText), getShopSignMaterial()), { obstacle: false }, 2);
  const raised = { obstacle: false, skipAnimeOutline: true };
  if (layers.verticalSign)
    add('VerticalSigns', new THREE.Mesh(geometry(layers.verticalSign), getVerticalSignMaterial()), raised, 2);
  if (layers.rooftopSign)
    add('RooftopSigns', new THREE.Mesh(geometry(layers.rooftopSign), getRooftopSignMaterial()), raised, 2);
  if (layers.outlines)
    add(
      'Outlines',
      new THREE.LineSegments(geometry(layers.outlines), lib.get('outlineSoft')),
      { isOutline: true, obstacle: false },
      2
    );
  parent.add(tile);
}

export function bindBuildingLights(group) {
  group.userData.setTimeOfDay = (tod) => {
    setShopSignTimeOfDay(tod);
    setShopWindowTimeOfDay(tod);
    setUpperWindowTimeOfDay(tod);
  };
  group.userData.setAtmosphere = (atmo) => {
    setShopSignAtmosphere(atmo);
    setShopWindowAtmosphere(atmo);
    setUpperWindowAtmosphere(atmo);
  };
  group.userData.setPbrMix = (mix) => {
    setShopSignPbrMix(mix);
    setShopWindowPbrMix(mix);
    setUpperWindowPbrMix(mix);
  };
  return group;
}

// 同一小块内的墙、屋顶、玻璃与远景体块共享切换边界。按单个网格切三角形时，
// 一栋楼横跨边界会被拆开，远景体块可能又属于另一块。整栋归组后没有这个问题。
const CITY_VIEW = { mobile: 480, balanced: 650, high: 850 };
const AERIAL_VIEW = { mobile: 900, balanced: 1100, high: 1100 };

export function registerBuildingView(group, culler) {
  if (group.userData.isBakedStreaming) return;
  for (const tile of group.children) {
    if (!tile.userData.isBuildingTile) continue;
    const bounds = new THREE.Box3().setFromObject(tile);
    for (const mesh of tile.children) {
      if (!mesh.isMesh) continue;
      if (mesh.userData.isBuildingFarLod) {
        culler.add(mesh, Infinity, CITY_VIEW, { aerialMinDist: AERIAL_VIEW, visibilityBox: bounds });
      } else if (/_(?:SignText|VerticalSigns)$/.test(mesh.name)) {
        mesh.userData.skipAnimeOutline = true;
        culler.add(mesh, mesh.name.endsWith('_SignText') ? 260 : 320);
      } else if (mesh.name.endsWith('_RooftopSigns')) {
        mesh.userData.skipAnimeOutline = true;
        culler.add(mesh, CITY_VIEW, 0, { aerialMaxDist: AERIAL_VIEW });
      } else {
        const trim = /_(?:Signage|ShopWindows)$/.test(mesh.name);
        culler.add(mesh, CITY_VIEW, 0, {
          aerialMaxDist: AERIAL_VIEW,
          shadowMaxDist: 220,
          visibilityBox: trim ? null : bounds,
        });
      }
    }
  }
}
