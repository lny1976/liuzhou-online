import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { useGroundScene } from './verificationTrace.mjs';
import { readPromenade } from './checkPromenade.mjs';
import { ARCADE_MAP } from '../../src/game/arcade/ArcadePlan.js';
import { FISHING_SPOTS } from '../../src/game/fishing/FishingPlan.js';
import { POOL_HALLS } from '../../src/map/CityVenueMasterPlan.js';
import { bridgePlaces } from '../../src/ui/CityAtlas.js';
import { DEFAULT_LIUJIANG_BRIDGES } from '../../src/ui/CityMapRenderer.js';

const executablePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  chromium.executablePath(),
].find((p) => p && existsSync(p));
const artifacts = process.env.VERIFY_ARTIFACTS;
const stage = '.wmap-stage canvas';
const search = '[data-wmap-q]';
const button = (act) => `[data-map-act="${act}"]`;
const tab = (cat) => `[data-wmap-cat="${cat}"]`;
const readAtlas = () => window.__MAP_STUDIO__.hud.getAtlasState();
const readTarget = () => window.__MAP_STUDIO__.hud.waypoint;
const readCatalog = () => {
  const m = window.__MAP_STUDIO__;
  return {
    enabled: m.opsManager.isFeatureEnabled('o2o_coupons'),
    ads: m.cityAdScreens.getActiveCampaigns().length,
    spots: m.o2oMerchants.getMerchants().length,
    zones: m.venueProtection.getZones().filter((v) => v.kind === 'o2o-merchant').length,
    menu: !document.querySelector('[data-m="o2oCoupons"]').hidden,
    tab: !document.querySelector('[data-wmap-cat="o2o"]').hidden,
    wallet: !!document.querySelector('#lz-o2o-coupons-modal'),
    modal: m.o2oModal.isOpen,
  };
};

async function pinch(page) {
  const box = await page.locator(stage).boundingBox();
  const session = await page.context().newCDPSession(page);
  const x = box.x + box.width * 0.48, y = box.y + box.height / 2;
  const touch = (type, d) => session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: d ? [{ x: x - d, y, id: 0 }, { x: x + d, y, id: 1 }] : [],
  });
  try {
    await touch('touchStart', 30);
    for (const dx of [45, 60, 85, 110]) await touch('touchMove', dx);
    await touch('touchEnd', 0);
  } finally {
    await session.detach();
  }
}

async function assertEventually(ready, message) {
  const until = Date.now() + 8000;
  while (!ready() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(ready(), message);
}

async function toggleCatalog({ page, fixture, check, press, wait }) {
  const sync = async (enabled) => {
    await fixture.setO2O(enabled);
    assert.ok(await page.evaluate(async () => (await window.__MAP_STUDIO__.opsManager.fetchBootstrap()).ok));
    await wait();
  };
  await sync(true);
  const restored = await page.evaluate(readCatalog);
  check('主动恢复时门店、区域和广告与开关一致',
    restored.enabled && restored.spots && restored.zones && restored.ads && restored.menu && restored.tab && restored.wallet, restored);
  await press(tab('o2o'));
  await wait();
  await press('[data-wmap-pin="0"]');
  await wait();
  check('已开启门店的导航有来源标记', (await page.evaluate(readTarget))?.isO2OMerchant);
  // 先扣留一份旧开关快照，关闭后再释放，模拟慢网络乱序。
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const url = '**/api/client/bootstrap*';
  let captured = false;
  const hold = async (route) => {
    if (captured) return route.fallback();
    const response = await route.fetch();
    captured = (await response.json()).featureFlags?.o2o_coupons === true;
    await held;
    await route.fulfill({ response });
  };
  await page.route(url, hold);
  const old = page.evaluate(() => window.__MAP_STUDIO__.opsManager.fetchBootstrap().then((res) => res.ok));
  try {
    await assertEventually(() => captured, '扣留已启用的旧配置响应');
    await sync(false);
  } finally {
    release();
    await old;
    await page.unroute(url, hold);
  }
  const after = await page.evaluate(readCatalog);
  const view = await page.evaluate(readAtlas);
  const target = await page.evaluate(readTarget);
  const remnants = await page.getByText(fixture.merchant.name, { exact: true }).evaluateAll((els) => els.map((el) => el.className));
  check('关闭后迟到快照不会恢复券包、地图入口、广告、保护区或导航',
    !Object.values(after).some(Boolean) && !target && view.category === 'all' && !view.selectedKey && !remnants.length,
    { ...after, target, category: view.category, selected: view.selectedKey, remnants });
  await press(button('close'));

  // 模块加载较慢时关停，商店不得回弹，也不能一直锁住移动。
  await sync(true);
  let resume;
  const blocked = new Promise((resolve) => { resume = resolve; });
  const dir = new URL('../../dist/assets/', import.meta.url);
  const asset = readdirSync(dir).find((file) => file.endsWith('.js') &&
    readFileSync(new URL(file, dir), 'utf8').includes('lz-o2o-merchant-modal-style'));
  assert.ok(asset, '找到商户弹窗的分包');
  const chunk = '**/' + asset + '*';
  let loading = false;
  const delayModal = async (route) => { loading = true; await blocked; await route.fallback(); };
  await page.route(chunk, delayModal);
  try {
    await page.evaluate(() => {
      const m = window.__MAP_STUDIO__;
      m.player.setInputLocked(true);
      m.o2oModal.open(m.o2oMerchants.getMerchantById('lobby'));
    });
    await assertEventually(() => loading, '弹窗模块已在加载');
    await sync(false);
  } finally {
    resume();
    await page.unroute(chunk, delayModal);
  }
  await page.waitForFunction(() => !window.__MAP_STUDIO__.player.isInputLocked);
  await page.waitForTimeout(350);
  check('加载中临时关停不回弹、不锁住玩家', !Object.values(await page.evaluate(readCatalog)).some(Boolean));

  // 模拟登录快照没有门店、随后由门店接口补齐的情况，开着券包关停。
  const empty = async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), merchants: [] } });
  };
  await page.route(url, empty);
  try { await sync(true); }
  finally { await page.unroute(url, empty); }
  const filled = await page.evaluate(async () => {
    const m = window.__MAP_STUDIO__;
    const merchants = await m.o2oMerchants.fetchMerchants();
    m.hud.openO2OCouponsModal();
    return !m.opsManager.getState().merchants.length && merchants.length > 0 &&
      !document.querySelector('#lz-o2o-coupons-modal').hidden;
  });
  assert.ok(filled);
  await sync(false);
  await page.waitForFunction(() => !window.__MAP_STUDIO__.player.isInputLocked);
  check('关停清理独立加载的门店和已打开的券包', !Object.values(await page.evaluate(readCatalog)).some(Boolean));
}

async function cityView(page, check, shot) {
  // 只移动观察相机，不改玩家坐标。
  const result = await page.evaluate(async () => {
    const m = window.__MAP_STUDIO__;
    m.setPlayMode(false);
    await m.ensureWorldHydrated({ all: true });
    const e = m.engine;
    let far = 0, primary = 0;
    e.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (o.userData.isBuildingFarLod && o.material === e.materials.materials.buildingFarVC) far++;
      if (o.material === e.materials.materials.buildingPrimaryVC) primary++;
    });
    return { far, primary, poses: m.presets.length, valid: m.goToPreset('overview-topdown') };
  });
  check('远景材质单独绑定，保留精细楼体与所有预设', result.far > 0 && result.primary > 0 && result.poses >= 67 && result.valid, result);
  const deckPoints = DEFAULT_LIUJIANG_BRIDGES.filter((b) => b.kind !== 'rail').flatMap((b) =>
    [{ x: b.ax, z: b.az }, { x: b.bx, z: b.bz }].map((pt) => ({
      ...bridgePlaces([b], pt)[0].navPoint, name: b.name, bridge: true,
    })));
  const walk = await page.evaluate((places) => {
    const m = window.__MAP_STUDIO__, col = m.collision;
    for (const a of m.hud.getMapAnchors()) {
      if (a.canTeleport === false && a.category !== 'bridge' && a.category !== 'annotation') {
        const { x, z } = a.navPoint || a;
        places.push({ x, z, name: a.name, via: a.walkVia });
      }
    }
    const blocked = [], interrupted = [], disconnected = [];
    let samples = 0;
    const start = m.player.position;
    for (const { x, z, name, bridge, via } of places) {
      // 桥面与堤岸垂直重叠。桥头要从上方采样，普通入口从所在街面采样。
      const surface = col.sampleWalkableY(x, z, bridge ? null : col.sampleTerrainY(x, z));
      const y = surface.y;
      const at = col.resolveMove(x, y, z, x, z, 0.42);
      if (!Number.isFinite(y) || surface.inWaterBlocked || at.inWaterBlocked || at.blocked ||
          (bridge && !/^Deck(Asphalt|ExpansionJoints)/.test(surface.hitMeshName)) ||
          m.obstacleGrid.blockedAt(x, z, 0.42, y + 0.35, y + 1.75)) blocked.push(name);
      // 从路网终点沿地图提示逐段采样。只查询碰撞和高度，绝不移动玩家。
      const schoolRoute = m.roadNav.computeRoute(-391.31, -2732.66, x, z);
      if (!schoolRoute.ok || schoolRoute.fallback || !schoolRoute.points.length) disconnected.push(name);
      const route = m.roadNav.computeRoute(start.x, start.z, x, z);
      const end = route.points[route.points.length - 1];
      if (!route.ok || route.fallback || !end) { interrupted.push(name); continue; }
      let px = end.x, pz = end.z;
      let py = col.sampleWalkableY(px, pz, bridge ? null : col.sampleTerrainY(px, pz)).y;
      for (const [tx, tz] of [...(via || []), [x, z]]) {
        const ax = px, az = pz;
        const steps = Math.ceil(Math.hypot(tx - ax, tz - az) / 0.16);
        for (let i = 1; i <= steps; i++) {
          const nx = ax + (tx - ax) * i / steps, nz = az + (tz - az) * i / steps;
          const step = col.resolveMove(px, py, pz, nx, nz, 0.32, 0.75);
          const foot = Math.max(py, step.y);
          samples++;
          if (!Number.isFinite(foot) || step.y < py - 1.2 || step.inWaterBlocked || step.blocked ||
              m.obstacleGrid.blockedAt(nx, nz, 0.32 * 0.85, foot + 0.24, foot + 1.7)) {
            if (!interrupted.includes(name)) interrupted.push(name);
          }
          px = nx;
          pz = nz;
          py = step.y;
        }
      }
    }
    const junctions = m.roadNav.getStats().groundJunctions;
    return { total: places.length, samples, blocked, interrupted, disconnected, junctions };
  }, deckPoints);
  check('三维场景加载水系和碰撞后支路仍接通，三十五中可到所有新增入口',
    walk.junctions >= 3 && walk.total >= 37 && !walk.disconnected.length, walk);
  check('16 个进桥点在桥面车道，新增目的地避开水面、墙体和静态障碍',
    walk.total >= 37 && !walk.blocked.length, walk);
  check('沿路边到入口的点线每段采样，避开坠落、墙体和路边设施',
    walk.samples > 1000 && !walk.interrupted.length, walk);
  const poseError = () => {
    const m = window.__MAP_STUDIO__, p = m.presets.find((v) => v.id === 'overview-topdown');
    return Math.hypot(...m.engine.camera.position.toArray().map((v, i) => v - p.position[i]));
  };
  await page.waitForTimeout(550);
  check('全城相机未被旧轨道上限截断', await page.evaluate(poseError) < 10);
  await shot('overview');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(900);
  const error = await page.evaluate(poseError);
  check('全城取景随窗口由横变竖自动重算', error < 10, Math.round(error));
  await page.evaluate(() => window.__MAP_STUDIO__.setMode('clay'));
  try {
    // 无头软件渲染下帧率极低，rAF 轮询会被饿死，改用定时轮询并放宽超时。
    await page.waitForFunction(() => {
      // 轮询回调里抛出的异常会被浏览器吞掉并直接超时，因此这里必须整体兜底。
      try {
        const m = window.__MAP_STUDIO__;
        if (!m) { window.__clayWhy = 'no-studio'; return false; }
        const e = m.engine;
        if (!e) { window.__clayWhy = 'no-engine'; return false; }
        if (!e.materials) { window.__clayWhy = 'no-materials'; return false; }
        if (!e.scene || !e.scene.fog) { window.__clayWhy = 'no-fog'; return false; }
        if (!e.camera || !e.camera.position) { window.__clayWhy = 'no-camera'; return false; }
        if (!e.controls || !e.controls.target) { window.__clayWhy = 'no-controls-target'; return false; }
        const dist = e.camera.position.distanceTo(e.controls.target);
        window.__clayWhy = JSON.stringify({ mode: e.materials.mode, near: Math.round(e.scene.fog.near), dist: Math.round(dist) });
        return e.materials.mode === 'clay' && e.scene.fog.near > dist;
      } catch (err) {
        window.__clayWhy = 'throw: ' + (err && err.message);
        return false;
      }
    }, null, { polling: 500, timeout: 60000 });
  } catch (err) {
    // 白模雾距断言失败时保留现场，便于区分渲染循环停摆与取景计算问题。
    const diag = await page.evaluate(async () => {
      const e = window.__MAP_STUDIO__?.engine;
      // 统计 2 秒内的 rAF 次数，判断是取景计算问题还是帧率过低导致轮询被饿死。
      let frames = 0;
      const t0 = performance.now();
      await new Promise((resolve) => {
        const tick = () => {
          frames++;
          if (performance.now() - t0 > 2000) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return {
        why: window.__clayWhy || '',
        framesIn2s: frames,
        mapOpen: Boolean(document.querySelector('.wmap') && !document.querySelector('.wmap').hidden),
        mode: e?.materials?.mode,
        fogNear: Math.round(e?.scene?.fog?.near || 0),
        camPos: e?.camera?.position?.toArray().map((v) => Math.round(v)),
        target: e?.controls?.target?.toArray().map((v) => Math.round(v)),
        running: Boolean(e?.isRunning),
        paused: Boolean(e?._paused),
        contextLost: Boolean(e?._contextLost),
      };
    });
    console.error('[clay-fog diag]', JSON.stringify(diag));
    throw err;
  }
  await shot('portrait-clay');
  const clay = await page.evaluate(() => {
    const e = window.__MAP_STUDIO__.engine;
    return { range: Math.round(e.camera.position.distanceTo(e.controls.target)), near: Math.round(e.scene.fog.near) };
  });
  check('竖屏全城白模不会被雾层完全遮住', clay.near > clay.range, clay);
  await page.evaluate(() => {
    const m = window.__MAP_STUDIO__;
    m.setMode('toon');
    m.goToPreset('s3-wenchang-bridge');
  });
  await page.waitForTimeout(500);
  check('文昌桥视角启用远处细节过滤', await page.evaluate(() => window.__MAP_STUDIO__.luobozhouSunsetBar.getLodState().hidden > 0));
}

async function checkReturnPier(page, check, shot) {
  // 接驳船真正的下客点在西侧泊位。测按钮中心的命中对象，防止酒吧面板盖住返程入口。
  await page.evaluate(() => {
    const m = window.__MAP_STUDIO__, f = m.luobozhouSunsetBar.frame;
    const p = f.localToWorld(-10.4, f.ZONES.pier.deckY, 129.8);
    m.player.teleport(p.x, p.z, p.y, { exitIndoor: true, silent: true, exact: true });
  });
  await page.waitForSelector('[data-club-pill] [data-act="menu"]', { timeout: 8000 });
  for (const [width, height] of [[568, 320], [844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(550);
    const result = await page.evaluate(() => {
      const action = document.querySelector('[data-touch-btn="interact"]');
      const panel = document.querySelector('[data-club-pill]').getBoundingClientRect();
      const controls = [action, document.querySelector('[data-touch-stick]')];
      const bar = ['mute', 'dance', 'menu'].map(a => document.querySelector('[data-club-pill] [data-act="' + a + '"]'));
      const hit = [...controls, ...bar].every(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      const clear = controls.every(el => {
        const r = el.getBoundingClientRect();
        return r.right <= panel.left || r.left >= panel.right || r.bottom <= panel.top || r.top >= panel.bottom;
      });
      return { hit, clear, label: action.textContent.trim(), place: document.querySelector('[data-loc]').textContent };
    });
    check(`触屏 ${width}×${height} 泊位能点返程、摇杆和夜场操作`,
      result.hit && result.clear && ['候船', '登船'].includes(result.label) && result.place === '登岛码头', result);
    await shot('return-pier-' + width);
  }
}

async function exercise(fixture, browser, mobile, check) {
  const { url } = fixture;
  const platform = mobile ? '触屏' : '桌面';
  const page = await browser.newPage(mobile ? {
    viewport: { width: 844, height: 390 },
    isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
  } : { viewport: { width: 1366, height: 800 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(12000);
  const errors = [], requests = [];
  const press = (selector) => mobile ? page.tap(selector) : page.click(selector);
  const touchAt = (x, y) => mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
  const wait = () => page.waitForFunction(() => !window.__MAP_STUDIO__.hud.getAtlasState().moving);
  const visiblePins = async (size) => {
    const blocked = await page.evaluate(() => {
      const { markers } = window.__MAP_STUDIO__.hud.getAtlasState();
      const canvas = document.querySelector('.wmap-stage canvas').getBoundingClientRect();
      const obstacles = [...document.querySelectorAll('.wmap-stage [data-map-act],.wmap-tip')]
        .map((el) => el.getBoundingClientRect()).filter((box) => box.width > 0);
      return markers.filter(({ x, y, keys }) => {
        const r = keys.length > 1 ? 12 : 6;
        const px = x + canvas.left, py = y + canvas.top;
        return obstacles.some((b) => px + r > b.left && px - r < b.right && py + r > b.top && py - r < b.bottom);
      }).map(({ key, x, y }) => [key, Math.round(x), Math.round(y)]);
    });
    check(size + '图钉和数字避开操作按钮', !blocked.length, blocked);
  };
  const shot = async (name) => {
    if (artifacts) await page.screenshot({
      path: join(artifacts, (mobile ? 'touch-' : 'desktop-') + name + '.png'), scale: 'css', timeout: 17000,
    });
  };
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 250)); });
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/o2o/')) requests.push(req.method());
  });
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin === url || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
    if (!/^\/(public|dist)\//.test(u.pathname)) return route.abort();
    const response = await page.request.get(url + u.pathname + u.search);
    return route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
  });
  try {
    await page.goto(url + '/?autostart=1&quality=' + (mobile ? 'mobile' : 'high'), { waitUntil: 'domcontentloaded' });
    // 无头软件渲染下全城首帧需要几十秒，桌面轮次的巨型 WebGL 上下文也会拖慢下一轮启动。
    await page.waitForFunction(() => window.__MAP_STUDIO__?.ready, null, { timeout: 240000 });
    // 风情港整点水柱会将静止玩家带离地面。只固定测试环境，原玩法另用碰撞回归覆盖。
    await page.evaluate(useGroundScene);
    await page.waitForFunction(() => window.__MAP_STUDIO__.player.grounded);
    await page.waitForTimeout(1800);
    const readSchools = () => window.__MAP_STUDIO__.hud.getMapAnchors().filter((a) => a.isSchool)
      .map(({ key, x, y, z, yaw, subLabel }) => ({ key, x, y, z, yaw, subLabel }));
    const port = await page.evaluate(readPromenade);
    check(platform + '风情港合批后两处柜台和摊主均有碰撞，近景显示水汽',
      port.actors === 2 && port.countertop === 2 && port.steam, port);
    check(platform + '摊位之间可通过，沿江主路的 125 个采样点通畅', port.closed.length === 0 && port.between, port);
    check(platform + '西天井从路边到楼梯口的 27 个采样点双向通畅', port.west.length === 0, port.west);
    const deferred = mobile ? await page.evaluate(readSchools) : [];
    const catalog = await page.evaluate(readCatalog);
    check(platform + '进入城市默认不展示商业内容', !Object.values(catalog).some(Boolean), catalog);
    const initial = await page.evaluate(() => window.__MAP_STUDIO__.player.position.toArray());
    const lift = await page.evaluate(() => window.__MAP_STUDIO__.otherworld.isEnabled());
    await press(mobile ? '[data-touch-btn="map"]' : '[data-act="map"]');
    await page.waitForSelector(stage);
    await wait();
    const state = await page.evaluate(readAtlas);
    const counts = await page.evaluate(() => {
      const items = document.querySelector('[data-wmap-list]')._items;
      const all = {};
      for (const a of items) all[a.category] = (all[a.category] || 0) + 1;
      return {
        all, unique: new Set(items.map((i) => i.key)).size,
        play:items.filter(i => i.category === 'play').map(i=>i.id),
        docks:items.filter(i=>i.isBoatDock).length, traps:items.filter(i=>i.isSpeedTrap).length,
        inside: items.every((a) => a.x >= -4800 && a.x <= 4800 && a.z >= -4800 && a.z <= 4800),
      };
    });
    const keys = new Set(state.markers.flatMap((p) => p.keys));
    const venues = [ARCADE_MAP.id,'play-river-rush','liudong-shuttle', ...POOL_HALLS.map(p=>p.id),
      ...FISHING_SPOTS.map(p=>'fishing-spot-'+p.id)];
    check(platform + '五店台球、五处钓台、赛道和电玩城齐全，街头机台退场',
      venues.every(id=>counts.play.includes(id)) && counts.docks===3 && counts.traps>=6 &&
      !counts.play.some(id=>id==='play-ring-toss' || id?.startsWith('sg-')),counts);
    check(platform + '地点唯一且全城首屏可见', counts.inside && counts.unique === state.total &&
      counts.all.landmark >= 64 && counts.all.play >= venues.length + counts.docks + counts.traps && counts.all.school >= 29 && counts.all.monorail === 8 &&
      counts.all.bridge === 9 && !counts.all.o2o && keys.size >= state.total, counts);
    await visiblePins(platform);
    await shot('map');
    const box = await page.locator(stage).boundingBox();
    const group = state.markers.filter((m) => m.keys.length > 1).sort((a, b) => b.keys.length - a.keys.length)[0];
    await touchAt(box.x + group.x, box.y + group.y);
    await wait();
    const local = await page.evaluate(readAtlas);
    check(platform + '点数字放大而不传送或设目的地', local.scale > state.scale * 1.5 &&
      !local.selectedKey && !await page.evaluate(readTarget));
    await press(button('city'));
    await wait();
    if (mobile) {
      await pinch(page);
    } else {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -200);
    }
    await page.waitForFunction((scale) => window.__MAP_STUDIO__.hud.getAtlasState().scale > scale * 1.05, state.scale);
    check(platform + '双指或滚轮缩放不会误设目标', !await page.evaluate(readTarget));
    await press(button('city'));
    await wait();
    if (!mobile) {
      await touchAt(box.x + 12, box.y + box.height * 0.5);
      check('点击底座外空白不导航', !await page.evaluate(readTarget));
    }
    await press(button('center'));
    await wait();
    check(platform + '回到玩家位置并展开周边', (await page.evaluate(readAtlas)).scale > 1.6);
    await shot('streets');
    await press(tab('bridge'));
    await wait();
    const bridges = await page.evaluate(readAtlas);
    check(platform + '切换分类同步地图、列表和命中区', bridges.total === 9 &&
      bridges.markers.every((p) => p.keys.every((k) => k.startsWith('bridge:'))));
    await shot('bridges');
    await page.fill(search, '柳江铁桥');
    await wait();
    check(platform + '铁路桥无公路或传送入口', await page.locator('[data-wmap-pin],[data-wmap-tp]').count() === 0);
    await page.fill(search, '文昌 大桥');
    await wait();
    const match = await page.evaluate(readAtlas);
    assert.equal(match.total, 1);
    const pin = match.markers.find((a) => a.key === 'bridge:wenchang');
    await touchAt(box.x + pin.x, box.y + pin.y);
    await page.waitForSelector('[data-pop-act="nav"]');
    await press('[data-pop-act="nav"]');
    const dest = await page.evaluate(readTarget);
    const wenchang = DEFAULT_LIUJIANG_BRIDGES.find((b) => b.id === 'wenchang');
    const stop = bridgePlaces([wenchang], { x: wenchang.ax, z: wenchang.az })[0].navPoint;
    check(platform + '选择文昌大桥导航到近侧进桥车道', dest?.name.includes('文昌大桥') && !dest.shuttleDock &&
      Math.hypot(dest.x - stop.x, dest.z - stop.z) < 0.01, dest);
    await press(button('clearwp'));
    await press(tab('all'));
    await page.fill(search, '萝卜洲');
    await wait();
    await page.press(search, 'Enter');
    await wait();
    const island = await page.evaluate(readAtlas);
    check(platform + '精确搜索优先岛名，保留码头换乘说明', island.selectedKey === 'landmark:luobozhou-island' &&
      !await page.locator('[data-pop-act="tp"]').count());
    await shot('island');
    await press('[data-pop-act="nav"]');
    const pier = await page.evaluate(readTarget);
    check(platform + '上岛路线指向市区码头，步行绕开路边设施',
      pier?.name.includes('登船码头') && pier.shuttleDock && pier.walkVia?.length === 3 && pier.walkMeters === 16, pier);
    await press(button('clearwp'));
    await page.fill(search, '登船码头');
    await wait();
    await page.press(search, 'Enter');
    await wait();
    await press('[data-pop-act="nav"]');
    const terminal = await page.evaluate(readTarget);
    check(platform + '直接搜登船码头与搜岛名的入口、步行转折和距离一致',
      terminal?.shuttleDock && terminal.x === pier.x && terminal.z === pier.z && terminal?.walkMeters === 16 &&
      JSON.stringify(terminal?.walkVia) === JSON.stringify(pier.walkVia));
    await press(button('clearwp'));
    await page.fill(search, '法治文化公园');
    await wait();
    await page.press(search, 'Enter');
    await wait();
    await press('[data-pop-act="nav"]');
    const entrance = await page.evaluate(readTarget);
    check(platform + '公园入口与道路终点之间有步行距离',
      entrance?.walkMeters === 31 && entrance.walkVia?.length === 2 &&
      (await page.locator('.wmap-pop-sub').innerText()).includes('最后步行约 31 米'), entrance);
    await shot('entrance');
    await press(button('clearwp'));
    await page.fill(search, '柳州市第三十五中学');
    await wait();
    const schools = await page.locator('[data-wmap-list] .wmap-item-name').allTextContents();
    check(platform + '三十五中和北站校区在列表前几字就能区分',
      schools[0] === '柳州三十五中' && schools[1] === '三十五中北站校区', schools);
    await page.press(search, 'Enter');
    await wait();
    await press('[data-pop-act="nav"]');
    const campus = await page.evaluate(readTarget);
    check(platform + '三十五中按校门定位，提示绕过长椅，保留传送',
      campus?.walkMeters === 55 && campus.walkVia?.length === 2 && await page.locator('[data-pop-act="tp"]').count() === 1 &&
      (await page.locator('.wmap-pop-sub').textContent()).includes('长椅北侧'), campus);
    await shot('campus');
    await press(button('clearwp'));
    for (const term of ['投篮','套圈','五子棋','翻翻暗棋','猜码','龙城大钓场']) {
      await page.fill(search, term);
      await wait();
      const found = await page.evaluate(() => document.querySelector('[data-wmap-list]')._items.map(a=>a.id));
      const expected = term === '猜码' ? [] : term === '龙城大钓场' ? ['fishing-spot-fengqing-fishing-club'] : [ARCADE_MAP.id];
      check(platform + '检索' + term + '只显示当前入口',found.length===expected.length && found[0]===expected[0],found);
    }
    await page.fill(search, '马鞍山');
    await wait();
    await shot('maanshan');
    await page.fill(search, '未设置的地点12345');
    await wait();
    const empty = await page.evaluate(readAtlas);
    check(platform + '无搜索结果不残留旧标记与点击区', !empty.total && !empty.markers.length && !empty.selectedKey);
    await press(button('center'));
    await wait();
    const localView = await page.evaluate(readAtlas);
    await touchAt(box.x + localView.width / 2 + (-595.4 - localView.cx) * localView.scale,
      box.y + localView.height / 2 + (464.1 - localView.cz) * localView.scale);
    const street = await page.evaluate(readTarget);
    check(platform + '直接点选路面以街名导航', street?.name === '滨江西路', street?.name);
    await press(button('clearwp'));
    await page.fill(search, '');
    await wait();
    const final = await page.evaluate(() => window.__MAP_STUDIO__.player.position.toArray());
    check(platform + '全程玩家坐标不变，无商户请求', Math.hypot(final[0] - initial[0], final[2] - initial[2]) < 0.1 && !requests.length,
      { requests: requests.length, initial, final, lift });

    if (mobile) {
      for (const [width, height] of [[390, 844], [568, 320]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(550);
        await press(button('city'));
        await wait();
        await visiblePins(width + ' 紧凑地图');
        await shot(width + '-full');
        await press(button('toggleSide'));
        await wait();
        const wide = await page.evaluate(readAtlas);
        const fit = await page.evaluate(() => {
          const el = document.querySelector('.wmap');
          const buttons = [...el.querySelectorAll('[data-map-act]')].map((b) => b.getBoundingClientRect());
          return buttons.every((b) => b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight);
        });
        check(`触屏 ${width}×${height} 支持展开全图，按钮在屏内`, fit && wide.width >= width - 1 && wide.height >= height - 1, [wide.width, wide.height]);
        await visiblePins(width + ' 全屏地图');
        await shot(width + '-expanded');
        await press(button('toggleSide'));
      }
      await press(button('close'));
      // 移动端进入时使用预览校门，靠近后换成三维模型。两次查询必须指向同一位置。
      await page.evaluate(() => window.__MAP_STUDIO__.ensureWorldHydrated({ all: true }));
      const loaded = await page.evaluate(readSchools);
      const moved = deferred.filter((item) => {
        const after = loaded.find((s) => s.key === item.key);
        return !after || item.subLabel !== after.subLabel ||
          !(Math.hypot(item.x - after.x, item.y - after.y, item.z - after.z, item.yaw - after.yaw) < 0.01);
      });
      check('触屏 29 所学校加载前后入口、朝向和说明保持一致',
        deferred.length === 29 && loaded.length === deferred.length && !moved.length, moved.map((a) => a.key));
      await checkReturnPier(page, check, shot);
    } else {
      await toggleCatalog({ page, fixture, check, press, wait });
      await cityView(page, check, shot);
    }
    check(platform + '没有渲染或脚本异常', !errors.length, errors.slice(0, 3));
  } catch (err) {
    await shot('failure').catch(() => {});
    if (errors.length) console.error(errors.slice(-4));
    throw err;
  } finally { await page.context().close(); }
}

export async function checkAtlasBrowser(fixture, check) {
  assert.ok(executablePath, '需要本地 Chrome 或 CHROME_PATH');
  if (artifacts) await mkdir(artifacts, { recursive: true });
  // 桌面与触屏各自使用独立浏览器实例。软件渲染下的全城 WebGL 上下文会常驻，
  // 复用同一个实例会让第二轮启动耗时成倍增长并偶发超时。
  for (const mobile of [false, true]) {
    const browser = await chromium.launch({ executablePath, headless: true, args: ['--ignore-gpu-blocklist'] });
    try {
      await exercise(fixture, browser, mobile, check);
    } finally {
      await browser.close();
    }
  }
}
