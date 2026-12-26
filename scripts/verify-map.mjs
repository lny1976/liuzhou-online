#!/usr/bin/env node
// 使用本地生产包、临时数据库和真实浏览器。地图选点不调用角色传送或改写位置。
import { markPlazaAccess } from '../src/map/street/StreetClearance.js';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as THREE from 'three';
import { createSqliteStore } from '../server/SqliteStore.mjs';
import { fitCityOverview, cityFogRange } from '../src/engine/CityView.js';
import { createProjectedDetailCuller } from '../src/engine/ProjectedDetailCuller.js';
import { PLINTH_BOUNDS, isInsidePlinth } from '../src/map/MapBounds.js';
import { cityAreaAt, onLuobozhou, districtEntrances, mapDestinations, schoolApproach } from '../src/map/CityOrientation.js';
import { buildSchoolPreview } from '../src/map/schools/index.js';
import { createRoadNavSystem } from '../src/map/navigation/RoadNavSystem.js';
import { getMasterPlannedVenue } from '../src/map/CityVenueMasterPlan.js';
import { DEFAULT_LIUJIANG_BRIDGES } from '../src/ui/CityMapRenderer.js';
import { buildRoadNameIndex, placeStreetNames } from '../src/ui/AtlasRoads.js';
import { bridgePlaces, entranceWalkMeters, hasAtlasRoute, waypointCaption, filterAtlasItems, wholeCityView, zoomAtlasAt, layoutAtlasPins, nearbyMapPins } from '../src/ui/CityAtlas.js';
import { withLocalServer } from './lib/localFixture.mjs';
import { checkAtlasBrowser } from './lib/checkAtlasBrowser.mjs';
import { checkArrivalArt } from './lib/checkPromenade.mjs';

let checks = 0;
function check(name, condition, detail = '') {
  assert.ok(condition, name + (detail === '' ? '' : ' ' + JSON.stringify(detail)));
  console.log('[通过]', name, detail);
  checks++;
}

function projections() {
  const b = PLINTH_BOUNDS;
  const sizes = [[1920, 1080], [1034, 800], [570, 390], [390, 488], [304, 320], [390, 844], [2560, 900]];
  for (const [width, height] of sizes) {
    const view = wholeCityView(width, height);
    for (const x of [b.minX, b.maxX]) for (const z of [b.minZ, b.maxZ]) {
      assert.ok(Math.abs((x - view.cx) * view.scale) < width / 2);
      assert.ok(Math.abs((z - view.cz) * view.scale) < height / 2);
    }
    // 缩放保留指下坐标仅在允许平移范围内成立；超宽视口靠近边缘时 boundAtlasView 会钳制中心，避免地图被拖出屏幕。
    const zoomScale = view.scale * 5;
    const xRange = Math.max(0, (b.maxX - b.minX) / 2 - width * 0.35 / zoomScale);
    const zRange = Math.max(0, (b.maxZ - b.minZ) / 2 - height * 0.32 / zoomScale);
    const offX = Math.min(width * 0.13, xRange * view.scale * 0.8);
    const offZ = Math.min(height * 0.1, zRange * view.scale * 0.8);
    const zoom = zoomAtlasAt(view, width, height, width / 2 + offX, height / 2 - offZ, zoomScale);
    assert.ok(Math.abs(zoom.cx + offX / zoom.scale - (view.cx + offX / view.scale)) < 0.001);
    assert.ok(Math.abs(zoom.cz - offZ / zoom.scale - (view.cz - offZ / view.scale)) < 0.001);
    assert.deepEqual(zoomAtlasAt(zoom, width, height, 0, 0, 0), view);
    for (const fov of [42, 62]) {
      const c = new THREE.PerspectiveCamera(fov, width / height, 1, 100000);
      const pose = fitCityOverview(c);
      c.position.fromArray(pose.position);
      c.lookAt(...pose.target);
      c.updateMatrixWorld(true);
      for (const x of [b.minX, b.maxX]) for (const z of [b.minZ, b.maxZ]) for (const y of [b.bottomY, 320]) {
        const p = new THREE.Vector3(x, y, z).project(c);
        assert.ok(Math.abs(p.x) < 0.941 && Math.abs(p.y) < 0.941 && Math.abs(p.z) < 1);
      }
    }
  }
  check('7 种宽高比下全城边界与塔顶均在视锥内，缩放保留指下坐标', true);
  const fog = (h) => cityFogRange({ fogNear: 400, fogFar: 3000 }, h, 200, 900);
  const close = fog(0);
  check('街面保留设备雾距上限，原 420 米分界两侧平滑过渡',
    close.near === 200 && close.far === 900 && Math.abs(fog(420.1).far - fog(419.9).far) < 2);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6));
  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 10000);
  const filter = createProjectedDetailCuller([mesh], { hideAt: 650 });
  const mask = [700, 600, 548, 620, 660].map((dist, i) => {
    mesh.position.z = -dist;
    mesh.updateMatrixWorld(true);
    filter.apply(camera, 800, 'high', i * 130);
    const value = mesh.layers.mask;
    filter.restore();
    assert.equal(mesh.layers.mask, 1);
    return value;
  });
  camera.zoom = 4;
  camera.updateProjectionMatrix();
  filter.apply(camera, 800, 'high', 530);
  check('桥上滤去远处小装饰，近看与变焦恢复，不改物理可见性',
    mask.join('') === '00110' && mesh.layers.mask === 1 && mesh.visible);
  filter.restore();
  mesh.geometry.dispose();
  mesh.material.dispose();

  const view = { cx: 0, cz: 0, scale: 2 };
  const spots = ['a', 'b', 'c', 'd'].map((key) => ({ x: 0, z: 0, key, name: key, isPlaySpot: true }));
  const pins = layoutAtlasPins(spots, view, 360, 280, {
    playerPos: { x: 0, z: 0 }, reserved: [{ x: 0, y: 0, w: 210, h: 120 }],
  });
  check('同址地点用引线展开，避开玩家与按钮', pins.length === spots.length && pins.every((p) =>
    (p.sx > 220 || p.sy > 130) && Math.hypot(p.sx - 180, p.sy - 140) >= 29.99 &&
    pins.every((q) => p === q || Math.hypot(p.sx - q.sx, p.sy - q.sy) >= 21.99)));
  const nearby = nearbyMapPins([0, 80, 88, 140, 260].map((x) => ({ x, z: 0, isPlaySpot: true })),
    { x: 140, z: 0 }, { x: 0, z: 0 }, { occupied: [{ x: 90, z: 0 }], gap: 38, radius: 175 });
  check('雷达避开玩家、站点和同址图标', nearby.length === 1 && nearby[0].kind === 'home');
}

function junctions() {
  function roadPair(a = {}, b = {}, mapCtx = null) {
    return createRoadNavSystem({ mapCtx, geometryData: { roads: [
      { kind: 'residential', path: [[-40, 0], [40, 0]], ...a },
      { kind: 'residential', path: [[0, -40], [0, 40]], ...b },
    ] } });
  }
  for (const kind of ['residential', 'service']) {
    const nav = roadPair({ kind }, { kind });
    try {
      assert.equal(nav.getStats().groundJunctions, 1);
      for (const x of [-8, 8]) for (const z of [-8, 8]) {
        for (const args of [[x, 0, 0, z], [0, z, x, 0]]) {
          const route = nav.computeRoute(...args);
          assert.ok(route.ok && !route.fallback && route.distance >= 11 && route.distance <= 16.01);
        }
      }
    } finally { nav.dispose(); }
  }
  check('同级地面支路中段相交时，两个方向的近距离转向都不绕到路段尽头', true);
  for (const pair of [
    [{ bridge: true }], [{}, { tunnel: true }], [{ layer: 1 }, { layer: 1 }], [{}, { layer: -1 }],
    [{ kind: 'service' }], [{ kind: 'primary' }, { kind: 'primary' }], [{}, {}, { isPointInWater: () => true }],
    [{ path: [[-40, -16], [40, 16]] }, { path: [[-40, 0], [40, 0]] }],
    [{ path: [[5600, 0], [6000, 0]] }, { path: [[5800, -40], [5800, 40]] }],
  ]) {
    const nav = roadPair(...pair);
    try { assert.equal(nav.getStats().groundJunctions, 0); }
    finally { nav.dispose(); }
  }
  check('支路补点排除桥隧、非地面层、异类道路、水面、浅角斜切和界外路段', true);
  const nav = roadPair({ bridge: true });
  const wp = { x: 0, z: 20, name: '对岸', mode: 'waypoint' };
  try {
    nav.update(0.1, { x: -20, z: 0 });
    const marker = nav.setDestination(wp);
    for (let i = 0; i < 20; i++) nav.update(0.1, { x: -20, z: 0 });
    check('手选不通的道路只保留目标，三维、地图和雷达不使用穿越障碍的直线',
      marker.markerOnly && nav.isMarkerOnly(wp) && !nav.isMarkerOnly({ x: 1, z: 20 }) &&
      !nav.mesh.visible && !nav.getActiveRoute().points.length && marker.distance === 0 &&
      waypointCaption(wp, { x: 0, z: 10 }, true) === '仅定位 · 对岸');
    nav.update(0.1, { x: 0, z: -20 });
    check('回到连通道路时自动恢复沿路引导', !nav.isMarkerOnly() && nav.mesh.visible && nav.getActiveRoute().points.length > 1);
    const mission = nav.setDestination({ ...wp, mode: 'mission', x: -20, z: 0 });
    assert.ok(!mission.markerOnly && mission.points.length > 1);
    nav.clearDestination();
    check('任务沿用原导航，清除后无残余路标', !nav.isMarkerOnly() && !nav.mesh.visible && !nav.getActiveRoute());
  } finally { nav.dispose(); }
}

async function routes() {
  const load = async (name) => JSON.parse(await readFile(new URL('../public/data/' + name + '.json', import.meta.url)));
  const geometryData = await load('geometry');
  markPlazaAccess(geometryData.roads);
  const districts = await load('urban-districts');
  const entrances = districtEntrances(districts.districts);
  const preview = buildSchoolPreview(null, geometryData, districts);
  const gate = preview.find((s) => s.id === 'liuzhou-35z');
  check('模型加载前已提供全部学校的门外落脚点、朝向和学校类型',
    preview.length === 29 && preview.every((s) => s.tierLabel && Number.isFinite(s.teleportYaw) &&
      isInsidePlinth(s.teleportPos.x, s.teleportPos.z)) && gate.teleportPos.x === -391.31 && gate.teleportPos.z === -2732.66 &&
    preview.find((s) => s.id === 'gx-jidian-tech').tierLabel.includes('高职'));
  const scenic = mapDestinations(entrances, getMasterPlannedVenue('luobozhou_sunset_bar'));
  const nav = createRoadNavSystem({ geometryData });
  const origin = { x: -439, z: 433 };
  const index = buildRoadNameIndex(geometryData);
  const namesAt = (scale, dpr = 1, avoid = []) => placeStreetNames(index.spans,
    { cx: origin.x, cz: origin.z, scale: scale * dpr }, 920 * dpr, 720 * dpr, dpr, avoid).map((s) => s.name);
  const labels = namesAt(1.2);
  assert.deepEqual(labels, namesAt(1.2, 2));
  check('街名与路面位置共用路段，跨设备不重复，避开全城视图和控件',
    index.at(-595.4, 464.1) === '滨江西路' && labels.length >= 3 && labels.length === new Set(labels).size &&
    !namesAt(0.17).length && !namesAt(1.2, 1, [{ x: 0, y: 0, w: 920, h: 720 }]).length, labels.length);
  let fromSchool = 0;
  const route = ({ x, z }, maxWalk) => {
    assert.ok(isInsidePlinth(x, z));
    // 三十五中门前原本是孤立支路，不能让直线回退伪装成通路。
    const viaSchool = nav.computeRoute(-391.31, -2732.66, x, z);
    assert.ok(viaSchool.ok && !viaSchool.fallback && viaSchool.points.length > 1);
    fromSchool++;
    const r = nav.computeRoute(origin.x, origin.z, x, z);
    const end = r.points[r.points.length - 1];
    assert.ok(r.ok && !r.fallback && end && Math.hypot(end.x - x, end.z - z) <= maxWalk, '入口未接通道路 ' + [x, z]);
  };
  try {
    for (const a of scenic) route(a.navPoint || a, a.road ? 1 : 35);
    check('西岸新增路标和步道均有入口', entrances.filter((a) => a.searchText.includes('西岸')).length === 7);
    const clock = scenic.find((a) => a.name === '蓝色港湾钟楼');
    check('搜钟楼时指向可步行进红廊的东门', clock?.x === -602.5 && clock.z === 341 &&
      clock.type === 'landmark' && filterAtlasItems(scenic, 'all', '钟楼').includes(clock));
    check('公园、广场、滨江景点和登船码头接入路网', entrances.length >= 14 && scenic.length >= 21 &&
      scenic.every((a) => a.canTeleport === false), scenic.length);
    const bridges = bridgePlaces(DEFAULT_LIUJIANG_BRIDGES, origin);
    for (const b of DEFAULT_LIUJIANG_BRIDGES) {
      const p = bridges.find((item) => item.key === 'bridge:' + b.id);
      assert.equal(p.canTeleport, false);
      if (b.kind === 'rail') { assert.equal(p.navPoint, null); continue; }
      const a = { x: b.ax, z: b.az }, end = { x: b.bx, z: b.bz };
      for (const target of [a, end]) {
        const stop = bridgePlaces([b], target)[0].navPoint;
        const sign = target === a ? 1 : -1;
        const lateral = sign * ((end.x - a.x) * (stop.z - target.z) - (end.z - a.z) * (stop.x - target.x));
        assert.ok(lateral > 0 && Math.abs(Math.hypot(stop.x - target.x, stop.z - target.z) - 5) < 0.01);
        route(stop, 3.5);
      }
    }
    check('八座公路桥两端均可沿路导航，柳江铁桥只定位', bridges.length === 9 && bridges.filter((b) => b.navPoint).length === 8);
    check('从三十五中经新接通的路口到每个新增入口和公路桥两端均能沿路寻路',
      fromSchool === scenic.length + 16 && nav.getStats().groundJunctions >= 3, fromSchool);
    const walkRoute = { mode: 'waypoint', target: origin, points: [{ x: origin.x + 16, z: origin.z + 12 }] };
    check('步行提示只连接手动选择的入口，不改任务路线',
      entranceWalkMeters(origin, walkRoute) === 20 &&
      entranceWalkMeters({ ...origin, walkVia: [[origin.x + 16, origin.z]] }, walkRoute) === 28 &&
      !entranceWalkMeters(origin, { ...walkRoute, mode: 'mission' }) &&
      !entranceWalkMeters(origin, { ...walkRoute, target: { ...origin, x: origin.x + 1 } }) &&
      !entranceWalkMeters(origin, { ...walkRoute, points: [origin] }));
    const island = scenic.find((a) => a.id === 'luobozhou-island');
    const dock = { ...island.navPoint, walkVia: island.walkVia, name: '登船码头' };
    const stop = { x: 273.047, z: -1258.683 };
    dock.walkMeters = entranceWalkMeters(dock, { mode: 'waypoint', target: dock, points: [stop] });
    check('码头在道路旁也要走近入口才报到，普通路标仍沿用原有范围',
      dock.walkMeters === 16 && waypointCaption(dock, stop) === '步行前往 · 登船码头' &&
      waypointCaption(dock, { x: dock.x - 2.51, z: dock.z }).startsWith('步行前往') &&
      waypointCaption(dock, { x: dock.x - 2.49, z: dock.z }).startsWith('已到达') &&
      waypointCaption({ ...dock, walkMeters: 0 }, stop).startsWith('已到达'));
    check('短距离入口也会提示步行，路网已抵达时不提示',
      entranceWalkMeters(origin, { ...walkRoute, points: [{ ...origin, z: origin.z + 4 }] }) === 4 &&
      !entranceWalkMeters(origin, { ...walkRoute, points: [{ ...origin, z: origin.z + 1 }] }));
    const campus = { x: -391.31, z: -2732.66, ...schoolApproach('liuzhou-35z') };
    const curb = nav.computeRoute(origin.x, origin.z, campus.x, campus.z).points.at(-1);
    nav.update(0.1, curb);
    const lastLeg = nav.setDestination({ ...campus, mode: 'waypoint' });
    campus.walkMeters = entranceWalkMeters(campus, lastLeg);
    check('站在三十五中路边选校门，路网只剩一个点也保留绕椅步行指引',
      lastLeg.points.length === 1 && campus.walkMeters === 55 && hasAtlasRoute(lastLeg, campus) &&
      !hasAtlasRoute({ ...lastLeg, markerOnly: true }, campus) && !schoolApproach('liuzhou-35z-beizhan'));
    const terminal = { id: 'crafted-luobozhou-sunset-bar', name: '市区航站楼', dist: 900 };
    const yacht = { name: '游艇', subLabel: '画舫登船码头', dist: 80 };
    const found = filterAtlasItems([yacht, terminal], 'all', '登船码头');
    check('搜索优先匹配屏幕上的地点名称，同时保留说明里提及的附近码头',
      found.length === 2 && found[0] === terminal && found[1] === yacht &&
      filterAtlasItems([terminal, island], 'all', '萝卜洲')[0] === island);
    check('各岸地名与萝卜洲岛岸、登船廊和水面分开',
      cityAreaAt(-2729, 714).includes('火车站') && cityAreaAt(3383, -1115).includes('万象城') &&
      onLuobozhou(572, -1540) && onLuobozhou(598.2, -1418.73) && !onLuobozhou(390, -1470));
  } finally { nav.dispose(); }
}

async function legacyFlags() {
  const dataDir = await mkdtemp(join(tmpdir(), 'lz-map-flags-'));
  let store;
  try {
    store = createSqliteStore({ dataDir });
    assert.equal(store.getOpsConfig('feature_flags').o2o_coupons, false);
    store.close();
    store = null;
    const db = new DatabaseSync(join(dataDir, 'liuzhou.db'));
    try {
      db.prepare('INSERT OR REPLACE INTO ops_config (key,value_json,updated_at) VALUES (?,?,?)')
        .run('feature_flags', JSON.stringify({ o2o_coupons: true, fishing: false }), Date.now());
      db.prepare(`INSERT INTO player_screen_bookings
        (id,user_id,package_id,slot_ids_json,starts_at,ends_at,created_at) VALUES (?,?,?,?,?,?,?)`)
        .run('qa', 'qa', 'qa', JSON.stringify(['mixc_west_led']), 0, Date.now() + 60000, Date.now());
    } finally { db.close(); }
    store = createSqliteStore({ dataDir });
    const legacy = store.getAllOpsConfig().feature_flags;
    assert.ok(store.createAdCampaign({ slotId: 'mixc_west_led', title: '测试排期', mediaType: 'text' }).ok);
    check('隐藏商业排期不会占用同一块屏幕的市民贺词', store.getActiveAdCampaigns()[0]?.isPlayerBooking === true);
    store.setOpsConfig('feature_flags', { fishing: true });
    check('旧默认开启值不会重开商户，其他运营开关保持独立',
      !legacy.o2o_coupons && !legacy.fishing && !store.getOpsConfig('feature_flags').o2o_coupons);
    store.setOpsConfig('feature_flags', { o2o_coupons: true });
    store.close();
    store = createSqliteStore({ dataDir });
    const saved = store.getAllOpsConfig().feature_flags;
    assert.equal(store.getActiveAdCampaigns()[0]?.isPlayerBooking, false);
    check('主动重开后可持久保存，内部迁移标记不下发', saved.o2o_coupons && !('o2oVisibilityVersion' in saved));
  } finally {
    store?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function visibility(fixture) {
  const { api, admin, merchant, invite, credential, setO2O } = fixture;
  const actor = await api('/api/auth/register', null, { username: 'mapfixture', password: credential, inviteCode: invite });
  assert.ok(actor.token);
  const path = '/api/o2o/coupons/' + merchant.coupons[0].id + '/claim';
  const campaign = await api('/api/admin/ads/campaigns', admin, {
    slotId: 'mixc_west_led', title: '隔离排期', mediaType: 'text', headline: '隔离排期', active: true,
  });
  assert.ok(campaign.ok);
  const boot = await api('/api/client/bootstrap', actor);
  const list = await api('/api/o2o/merchants', actor);
  const spectacle = await api('/api/spectacle/status', actor);
  check('全城活动轮询不返回关停的商业排期', spectacle.ok && !spectacle.screens.activeCampaigns.length);
  check('默认不下发商户和商业屏幕，后台排期仍可保存',
    boot.ok && !boot.featureFlags.o2o_coupons && !boot.ads.length && !boot.merchants.length && list.ok && !list.items.length);
  const coins = async () => (await api('/api/auth/me', actor)).profile.coins;
  const total = await coins();
  const disabled = await api(path, actor, {});
  const events = await api('/api/o2o/analytics', actor, { events: [{ merchantId: merchant.id, event: 'view' }] });
  check('隐藏时不领券、不扣币、不写商户事件',
    disabled.status === 403 && disabled.code === 'feature_disabled' && events.inserted === 0 && await coins() === total);
  await setO2O(true);
  const enabled = await api('/api/client/bootstrap', actor);
  const claim = await api(path, actor, {});
  check('重开后恢复原排期与原门店，只扣一次券价', enabled.featureFlags.o2o_coupons &&
    enabled.ads.some((a) => a.id === campaign.campaign.id) && enabled.merchants.some((m) => m.id === merchant.id) &&
    claim.ok && await coins() === total - merchant.coupons[0].coinCost);
  await setO2O(false);
  const old = await api('/api/o2o/coupons/mine', actor);
  check('再次隐藏后历史券仍能对账', old.items.some((item) => item.code === claim.claim.code));
}

checkArrivalArt(check);
projections();
junctions();
await routes();
await legacyFlags();
await withLocalServer(async (fixture) => {
  await visibility(fixture);
  await checkAtlasBrowser(fixture, check);
}, { withOps: true });
console.log(`Map checks: ${checks}/${checks} passed`);
