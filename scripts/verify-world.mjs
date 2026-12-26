#!/usr/bin/env node
/**
 * 网上柳州 · 全城水体航道、六态天气、性能与联机共享环境自动化门禁脚本 (scripts/verify-world.mjs)
 *
 * 永久第三道自动化验收门禁（与 verify:collision / verify:style 并列）：
 *   - W1: 百里柳江闭环航道全量 3D 净空审计（100% isInWater === true，0 obstacleGrid 碰撞 @ r=3.8m, y=[waterY+0.25..waterY+8.32]）
 *   - W2: 全部 9 态天气（含小雪、大雪和风雪）零错误切换 + 'clay' 白膜彻底归零 rainMesh.visible / uRainWetness / uRainIntensity
 *   - W3: 性能与车流护栏（roadTrafficGroup.userData.skipPlanarReflection === true、Draw Calls <= 1500、0 NaN 车船坐标、WebGL 着色器 LINK_STATUS 全通过且片元 Uniform <= 256 向量、MultiplayerServer 输出合法 worldEnv）
 *
 * 用法：
 *   npm run verify:world
 *   node scripts/verify-world.mjs
 *   node scripts/verify-world.mjs --static-only
 *   node scripts/verify-world.mjs --port 4299
 *   node scripts/verify-world.mjs --url http://127.0.0.1:4200
 *   node scripts/verify-world.mjs --json
 *
 * 退出码：0 = 全部通过；1 = 存在门禁失败。
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createMultiplayerServer } from '../server/MultiplayerServer.mjs';
import { isWebglErrorMessage } from './lib/webglLog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');
const require = createRequire(path.join(PROJECT_DIR, 'package.json'));

const args = process.argv.slice(2);
const STATIC_ONLY = args.includes('--static-only');
const JSON_OUTPUT = args.includes('--json');
const urlArgIdx = args.indexOf('--url');
const EXTERNAL_URL = urlArgIdx >= 0 ? args[urlArgIdx + 1] : null;
const portArgIdx = args.indexOf('--port');
const REQUESTED_PORT = portArgIdx >= 0 ? Number(args[portArgIdx + 1]) : 0;

const WEATHER_MODES = Object.freeze([
  'clear',
  'cloudy',
  'morning_mist',
  'light_rain',
  'heavy_rain',
  'rainbow',
  'light_snow',
  'heavy_snow',
  'snowstorm',
]);
const WEATHER_SET = new Set(WEATHER_MODES);
const MAX_DRAW_CALLS = 1500;
const RIVER_CLEARANCE_RADIUS = 3.8;
const RIVER_CLEARANCE_Y_MIN_OFF = 0.25;
const RIVER_CLEARANCE_Y_MAX_OFF = 8.32;

const checks = [];

function record(id, name, passed, detail = '') {
  checks.push({ id, name, passed: Boolean(passed), detail });
  if (!JSON_OUTPUT) {
    const icon = passed ? 'PASS' : 'FAIL';
    console.log(`  [${icon}] (${id}) ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function validateWorldEnvShape(env) {
  if (!env || typeof env !== 'object') {
    return { ok: false, reason: 'missing worldEnv object' };
  }
  const issues = [];
  if (typeof env.timeHours !== 'number' || !Number.isFinite(env.timeHours) || env.timeHours < 0 || env.timeHours >= 24) {
    issues.push(`invalid timeHours=${env.timeHours}`);
  }
  if (typeof env.weatherId !== 'string' || !WEATHER_SET.has(env.weatherId)) {
    issues.push(`invalid weatherId=${env.weatherId}`);
  }
  if (typeof env.otherworldActive !== 'boolean') {
    issues.push(`invalid otherworldActive=${typeof env.otherworldActive}`);
  }
  if (typeof env.cycleDurationSec !== 'number' || !Number.isFinite(env.cycleDurationSec) || env.cycleDurationSec < 10) {
    issues.push(`invalid cycleDurationSec=${env.cycleDurationSec}`);
  }
  if (typeof env.serverTimeMs !== 'number' || !Number.isFinite(env.serverTimeMs) || env.serverTimeMs <= 0) {
    issues.push(`invalid serverTimeMs=${env.serverTimeMs}`);
  }
  return { ok: issues.length === 0, reason: issues.join(', ') };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function startServer(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], {
      cwd: PROJECT_DIR,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    const timeout = setTimeout(() => {
      if (!started) {
        proc.kill('SIGTERM');
        reject(new Error(`Server start timeout on port ${port}`));
      }
    }, 15000);
    proc.stdout.on('data', (d) => {
      if (d.toString().includes(`http://127.0.0.1:${port}`)) {
        started = true;
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.stderr.on('data', (d) => {
      if (!started) process.stderr.write(d);
    });
    proc.on('exit', (code) => {
      if (!started) {
        clearTimeout(timeout);
        reject(new Error(`Server exited early with code ${code}`));
      }
    });
  });
}

async function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // continue
    }
  }
  return undefined;
}

/**
 * Direct WebSocket probe against a live `/ws` endpoint to verify `welcome.worldEnv`.
 */
function probeWsWelcomeWorldEnv(wsUrl, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      done({ ok: false, error: `timeout after ${timeoutMs}ms` });
    }, timeoutMs);

    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({ t: 'hello', guestName: 'verify-world' }));
      } catch (err) {
        done({ ok: false, error: String(err) });
      }
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
        if (msg && msg.t === 'welcome') {
          done({ ok: true, worldEnv: msg.worldEnv || null });
        }
      } catch {
        // ignore non-json
      }
    });

    ws.on('error', (err) => {
      done({ ok: false, error: err?.message || String(err) });
    });
  });
}

/**
 * Direct unit check on MultiplayerServer: verifies `welcome.worldEnv` AND `{ type: 'world_env', ... }` broadcast.
 */
async function runMultiplayerWorldEnvUnitCheck() {
  const httpServer = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });

  const { port } = httpServer.address();
  const mp = createMultiplayerServer({
    server: httpServer,
    wsPath: '/ws',
    worldCycleDurationSec: 2880,
  });

  try {
    const directEnv = mp.getWorldEnv();
    const directCheck = validateWorldEnvShape(directEnv);

    const wsResult = await new Promise((resolve) => {
      let welcomeEnv = null;
      let broadcastEnv = null;
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore
        }
        resolve(res);
      };

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const timer = setTimeout(() => {
        finish({ ok: false, error: 'timeout waiting for welcome/world_env', welcomeEnv, broadcastEnv });
      }, 4000);

      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'hello', guestName: 'verify-unit' }));
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
          if (msg.t === 'welcome') {
            welcomeEnv = msg.worldEnv || null;
            mp.broadcastWorldEnv(Date.now());
          } else if (msg.type === 'world_env' || msg.t === 'world_env') {
            broadcastEnv = msg;
            finish({ ok: true, welcomeEnv, broadcastEnv });
          }
        } catch {
          // ignore
        }
      });
      ws.on('error', (err) => finish({ ok: false, error: String(err) }));
    });

    const welcomeCheck = validateWorldEnvShape(wsResult.welcomeEnv);
    const broadcastCheck = validateWorldEnvShape(wsResult.broadcastEnv);
    const passed = directCheck.ok && wsResult.ok && welcomeCheck.ok && broadcastCheck.ok;
    const detail = passed
      ? `weather=${wsResult.welcomeEnv.weatherId}, timeHours=${wsResult.welcomeEnv.timeHours}, cycle=${wsResult.welcomeEnv.cycleDurationSec}s, otherworld=${wsResult.welcomeEnv.otherworldActive}, broadcast=ok`
      : `direct=${directCheck.ok ? 'ok' : directCheck.reason}; ws=${wsResult.ok ? 'ok' : wsResult.error}; welcome=${welcomeCheck.ok ? 'ok' : welcomeCheck.reason}; broadcast=${broadcastCheck.ok ? 'ok' : broadcastCheck.reason}`;
    record('W3-MP', 'MultiplayerServer emits valid worldEnv in welcome & world_env broadcast', passed, detail);
  } finally {
    mp.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
}

async function runLiveChecks() {
  if (!JSON_OUTPUT) {
    console.log('\n=== World Verification Gate (W1–W3 Live Playwright) ===');
  }

  const { chromium } = require('playwright-core');
  let server = null;
  let browser = null;

  try {
    let baseUrl = EXTERNAL_URL;
    if (!baseUrl) {
      const port = REQUESTED_PORT > 0 ? REQUESTED_PORT : await findFreePort();
      server = await startServer(port);
      baseUrl = `http://127.0.0.1:${port}`;
    }

    // Live server WS handshake check (verifies server.mjs wires MultiplayerServer worldEnv end-to-end)
    const wsUrl = `${baseUrl.replace(/^http/i, 'ws').replace(/\/$/, '')}/ws`;
    const liveWs = await probeWsWelcomeWorldEnv(wsUrl);
    const liveWsShape = liveWs.ok ? validateWorldEnvShape(liveWs.worldEnv) : { ok: false, reason: liveWs.error };
    record(
      'W3-WS',
      'Live server /ws welcome packet includes valid worldEnv',
      liveWs.ok && liveWsShape.ok,
      liveWs.ok && liveWsShape.ok
        ? `weather=${liveWs.worldEnv.weatherId}, timeHours=${liveWs.worldEnv.timeHours}, otherworld=${liveWs.worldEnv.otherworldActive}`
        : liveWsShape.reason || liveWs.error || 'failed'
    );

    const targetUrl = `${baseUrl.replace(/\/$/, '')}/?autostart=1&unlockall=1&quality=balanced`;
    const executablePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

    const pageErrors = [];
    const consoleErrors = [];
    const webglErrors = [];
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });
    page.on('console', (msg) => {
      const text = msg.text();
      if (isWebglErrorMessage(text)) {
        webglErrors.push(text);
      }
      if (msg.type() === 'error') {
        const isGeneric404 = /^Failed to load resource: the server responded with a status of 404\b/i.test(text);
        if (!isGeneric404) {
          consoleErrors.push(text);
        }
      }
    });

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => {
        if (window.__MAP_STUDIO__ && window.__MAP_STUDIO__.ready) return true;
        const st = document.getElementById('loading-status');
        if (st && /加载失败/.test(st.textContent || '')) {
          throw new Error(`App boot failed: ${st.textContent}`);
        }
        return false;
      },
      undefined,
      { timeout: 120000 }
    );
    await page.waitForTimeout(800);

    // -------------------------------------------------------------------------
    // W0: Balance tier must also be active in the renderer.
    const profile = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const { renderer } = M.engine;
      return {
        tier: M.perfManager.getTier(), rendererTier: M.engine.getQualityTier(), touch: M.touchControls.isActive(),
        width: renderer.domElement.width, height: renderer.domElement.height, dpr: renderer.getPixelRatio(),
      };
    });
    record('W0', 'Desktop balanced tier and drawing buffer',
      profile.tier === 'balanced' && profile.rendererTier === 'balanced' && !profile.touch &&
      profile.dpr > 0 && Math.abs(profile.width - 1280 * profile.dpr) < 2 &&
      Math.abs(profile.height - 720 * profile.dpr) < 2, JSON.stringify(profile));

    // W1: River closed-loop 3D clearance audit across ALL getRiverLoopSamples()
    // -------------------------------------------------------------------------
    const w1 = await page.evaluate(({ radius, yMinOff, yMaxOff }) => {
      const M = window.__MAP_STUDIO__;
      const trafficRoot = M.engine?.scene?.getObjectByName?.('CityLivingTraffic') || null;
      const getter =
        M.livingTraffic?.getRiverLoopSamples ||
        trafficRoot?.userData?.getRiverLoopSamples ||
        null;
      if (typeof getter !== 'function') {
        return { missingApi: true };
      }
      const rawSamples = getter() || [];
      const terrainLayer =
        M.terrainAndRiver ||
        M.engine?.scene?.getObjectByName?.('TerrainAndRiverLayer') ||
        null;
      const waterY = Number.isFinite(terrainLayer?.userData?.waterY)
        ? terrainLayer.userData.waterY
        : (Number.isFinite(M.mapCtx?.waterY) ? M.mapCtx.waterY : -5.0);
      const yMin = waterY + yMinOff;
      const yMax = waterY + yMaxOff;

      let outOfWater = 0;
      let obstacleHits = 0;
      let nonFinite = 0;
      const badWater = [];
      const badObs = [];

      for (let i = 0; i < rawSamples.length; i++) {
        const pt = rawSamples[i];
        const x = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.x);
        const z = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.z);
        if (!Number.isFinite(x) || !Number.isFinite(z)) {
          nonFinite++;
          continue;
        }
        const inWater = Boolean(M.collision?.isInWater?.(x, z));
        if (!inWater) {
          outOfWater++;
          if (badWater.length < 5) badWater.push(`[${i}](${x.toFixed(1)},${z.toFixed(1)})`);
        }
        const blocked = Boolean(M.obstacleGrid?.blockedAt?.(x, z, radius, yMin, yMax));
        if (blocked) {
          obstacleHits++;
          if (badObs.length < 5) badObs.push(`[${i}](${x.toFixed(1)},${z.toFixed(1)})`);
        }
      }

      return {
        missingApi: false,
        total: rawSamples.length,
        waterY,
        yMin,
        yMax,
        nonFinite,
        outOfWater,
        obstacleHits,
        badWater,
        badObs,
      };
    }, {
      radius: RIVER_CLEARANCE_RADIUS,
      yMinOff: RIVER_CLEARANCE_Y_MIN_OFF,
      yMaxOff: RIVER_CLEARANCE_Y_MAX_OFF,
    });

    if (w1.missingApi) {
      record('W1', 'River closed-loop 3D clearance audit (100% isInWater, 0 obstacleGrid hits)', false, 'livingTraffic.getRiverLoopSamples() not exposed on window.__MAP_STUDIO__');
    } else {
      const w1Pass = w1.total >= 20 && w1.nonFinite === 0 && w1.outOfWater === 0 && w1.obstacleHits === 0;
      record(
        'W1',
        'River closed-loop 3D clearance audit (100% isInWater, 0 obstacleGrid hits)',
        w1Pass,
        `samples=${w1.total}, waterY=${w1.waterY.toFixed(2)}, y=[${w1.yMin.toFixed(2)}..${w1.yMax.toFixed(2)}], outOfWater=${w1.outOfWater}${w1.badWater.length ? ` ${w1.badWater.join(',')}` : ''}, obstacleHits=${w1.obstacleHits}${w1.badObs.length ? ` ${w1.badObs.join(',')}` : ''}`
      );
    }

    // -------------------------------------------------------------------------
    // W2: All 9 weather modes apply cleanly (0 WebGL/console/page errors)
    //     + 'clay' mode zeroes rainMesh.visible, uRainWetness, uRainIntensity
    // -------------------------------------------------------------------------
    const errBase = {
      page: pageErrors.length,
      console: consoleErrors.length,
      webgl: webglErrors.length,
    };

    const w2 = await page.evaluate(async (modes) => {
      const M = window.__MAP_STUDIO__;
      const results = [];
      M.setMode?.('toon');
      M.setTimeHours?.(15.6);
      M.worldClock?.setIndoorView?.(false);
      M.worldClock?.setSheltered?.(false);

      for (const id of modes) {
        M.setWeather?.(id, { lock: true });
        // Step 7.0s (70 x 0.1s) to complete the 6s smooth weather transition
        for (let step = 0; step < 70; step++) {
          M.worldClock?.update?.(0.1, M.engine.camera.position);
        }
        M.engine.renderOnce();
        await new Promise((r) => requestAnimationFrame(r));
        const cur = M.worldClock?.getWeather?.();
        const atmo = M.worldClock?.sampleAtmosphere?.() || {};
        results.push({
          requested: id,
          activeId: cur?.id || null,
          rainIntensity: Number(atmo.rainIntensity ?? NaN),
          cloudCover: Number(atmo.cloudCover ?? NaN),
          wetness: Number(atmo.wetness ?? NaN),
          mistIntensity: Number(atmo.mistIntensity ?? NaN),
          rainbowIntensity: Number(atmo.rainbowIntensity ?? NaN),
          snowIntensity: Number(atmo.snowIntensity ?? NaN),
          grip: cur.gripMultiplier,
          fare: cur.taxiSurgeMultiplier,
          rainMeshVisible: Boolean(M.worldClock?.rainMesh?.visible),
        });
      }

      // Now switch to heavy_rain in 'toon', then toggle to 'clay' mode and verify zeroing
      M.setWeather?.('heavy_rain', { lock: true });
      for (let step = 0; step < 70; step++) {
        M.worldClock?.update?.(0.1, M.engine.camera.position);
      }
      M.engine.renderOnce();

      M.setMode?.('clay');
      M.worldClock?.update?.(0.1, M.engine.camera.position);
      M.engine.renderOnce();
      await new Promise((r) => requestAnimationFrame(r));

      const clayCheck = {
        mode: M.engine?.materials?.mode || null,
        rainMeshVisible: Boolean(M.worldClock?.rainMesh?.visible),
        uRainWetness: Number(M.engine?.materials?.pbrUniforms?.uRainWetness?.value ?? NaN),
        uRainIntensity: Number(M.engine?.materials?.pbrUniforms?.uRainIntensity?.value ?? NaN),
      };

      // Restore clean state for subsequent W3 draw-call check
      M.setMode?.('toon');
      M.setWeather?.('clear', { lock: true });
      for (let step = 0; step < 70; step++) {
        M.worldClock?.update?.(0.1, M.engine.camera.position);
      }
      M.engine.renderOnce();

      return { results, clayCheck };
    }, WEATHER_MODES);

    const newPageErrs = pageErrors.length - errBase.page;
    const newConsoleErrs = consoleErrors.length - errBase.console;
    const newWebglErrs = webglErrors.length - errBase.webgl;

    const weatherIssues = [];
    for (const r of w2.results) {
      if (r.activeId !== r.requested) {
        weatherIssues.push(`${r.requested}->got:${r.activeId}`);
      }
      if (!Number.isFinite(r.rainIntensity) || !Number.isFinite(r.cloudCover) || !Number.isFinite(r.wetness)) {
        weatherIssues.push(`${r.requested}:non-finite-atmo`);
      }
      if (r.requested === 'morning_mist' && !(r.mistIntensity >= 0.8)) {
        weatherIssues.push(`morning_mist:mistIntensity=${r.mistIntensity}`);
      }
      if (r.requested === 'rainbow' && !(r.rainbowIntensity >= 0.8)) {
        weatherIssues.push(`rainbow:rainbowIntensity=${r.rainbowIntensity}`);
      }
      const snow = ['light_snow','heavy_snow','snowstorm'].includes(r.requested);
      if (snow ? !(r.snowIntensity > 0 && r.rainIntensity === 0 && r.wetness === 0 && r.grip === 1 && r.fare === 1) :
        r.snowIntensity !== 0) weatherIssues.push(r.requested + ': unexpected precipitation or snow gameplay input');
      if (r.requested === 'heavy_rain' && !(r.rainIntensity >= 0.8)) {
        weatherIssues.push(`heavy_rain:rainIntensity=${r.rainIntensity}`);
      }
    }
    const w2ModesPass =
      weatherIssues.length === 0 && newPageErrs === 0 && newConsoleErrs === 0 && newWebglErrs === 0;
    const firstW2Err = pageErrors[errBase.page] || consoleErrors[errBase.console] || webglErrors[errBase.webgl] || '';
    record(
      'W2-Modes',
      'All 9 weather modes apply cleanly with 0 WebGL/console/page errors',
      w2ModesPass,
      w2ModesPass
        ? `9/9 modes (${WEATHER_MODES.join(', ')}), errors=(page:0, console:0, webgl:0)`
        : `issues=[${weatherIssues.join('; ')}], errors=(page:${newPageErrs}, console:${newConsoleErrs}, webgl:${newWebglErrs})${firstW2Err ? ` first=${firstW2Err.slice(0, 140)}` : ''}`
    );

    const clay = w2.clayCheck;
    const w2ClayPass =
      clay.mode === 'clay' &&
      clay.rainMeshVisible === false &&
      Number.isFinite(clay.uRainWetness) &&
      Math.abs(clay.uRainWetness) <= 1e-4 &&
      Number.isFinite(clay.uRainIntensity) &&
      Math.abs(clay.uRainIntensity) <= 1e-4;
    record(
      'W2-Clay',
      "'clay' mode zeroes rainMesh.visible, uRainWetness, and uRainIntensity",
      w2ClayPass,
      `mode=${clay.mode}, rainMesh.visible=${clay.rainMeshVisible}, uRainWetness=${clay.uRainWetness}, uRainIntensity=${clay.uRainIntensity}`
    );

    // -------------------------------------------------------------------------
    // W3: Performance & traffic guardrails
    // -------------------------------------------------------------------------
    const w3 = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      // Use the canonical Fengqing Baili Liujiang panorama view for reproducible Draw Call guardrails
      M.setPlayMode?.(false);
      M.setCamera?.([-248, 8.5, 428], [-110, 12.0, 565]);
      await new Promise((r) => requestAnimationFrame(r));

      let mainCalls = 0;
      let mainTriangles = 0;
      let maxSceneCalls = 0;
      let maxSceneTriangles = 0;
      const renderer = M.engine?.renderer;
      if (renderer && typeof renderer.render === 'function') {
        const origRender = renderer.render.bind(renderer);
        renderer.render = function wrappedVerifyWorldRender(sc, cam) {
          const res = origRender(sc, cam);
          if (sc === M.engine.scene) {
            const info = renderer.info?.render;
            const c = Number(info?.calls ?? 0);
            const t = Number(info?.triangles ?? 0);
            if (c > maxSceneCalls) {
              maxSceneCalls = c;
              maxSceneTriangles = t;
            }
            if (cam === M.engine.camera && c > mainCalls) {
              mainCalls = c;
              mainTriangles = t;
            }
          }
          return res;
        };
        try {
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          if (mainCalls === 0 && maxSceneCalls === 0) {
            M.engine.renderOnce();
          }
        } finally {
          renderer.render = origRender;
        }
      } else {
        M.engine.renderOnce();
      }
      const fallbackStats = M.getRenderStats?.() || {
        calls: renderer?.info?.render?.calls ?? -1,
        triangles: renderer?.info?.render?.triangles ?? -1,
      };
      const renderStats = mainCalls > 0
        ? { calls: mainCalls, triangles: mainTriangles }
        : maxSceneCalls > 0
          ? { calls: maxSceneCalls, triangles: maxSceneTriangles }
          : fallbackStats;

      const trafficRoot =
        M.livingTraffic?.group ||
        M.engine?.scene?.getObjectByName?.('CityLivingTraffic') ||
        null;

      let roadTrafficGroup =
        M.livingTraffic?.roadTrafficGroup ||
        trafficRoot?.userData?.roadTrafficGroup ||
        null;
      if (!roadTrafficGroup && trafficRoot) {
        trafficRoot.traverse((obj) => {
          if (roadTrafficGroup) return;
          if (obj !== trafficRoot && obj.userData?.skipPlanarReflection === true) {
            roadTrafficGroup = obj;
          }
        });
      }
      const skipPlanar = Boolean(roadTrafficGroup?.userData?.skipPlanarReflection === true);
      const roadGroupName = roadTrafficGroup?.name || null;

      // Scan every InstancedMesh inside CityLivingTraffic for NaN/Infinity matrices
      let instancedMeshCount = 0;
      let totalInstances = 0;
      let nanMatrices = 0;
      if (trafficRoot) {
        trafficRoot.traverse((obj) => {
          if (!obj.isInstancedMesh || !obj.instanceMatrix?.array) return;
          instancedMeshCount++;
          const arr = obj.instanceMatrix.array;
          const count = obj.count || 0;
          totalInstances += count;
          const len = Math.min(arr.length, count * 16);
          for (let i = 0; i < len; i++) {
            if (!Number.isFinite(arr[i])) {
              nanMatrices++;
              break;
            }
          }
        });
      }

      // Also check livingTraffic.getStats().samplePositions for any non-finite coordinates
      const trafficStats = M.livingTraffic?.getStats?.() || null;
      let sampleNanCount = 0;
      let sampleChecked = 0;
      if (trafficStats && trafficStats.samplePositions) {
        for (const v of Object.values(trafficStats.samplePositions)) {
          if (!v) continue;
          sampleChecked++;
          if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z) || !Number.isFinite(v.yaw)) {
            sampleNanCount++;
          }
        }
      }

      const clientWorldEnv =
        M.multiplayer?.getWorldEnv?.() ||
        window.__LZ_MP__?.getWorldEnv?.() ||
        null;

      const shaderAudit =
        typeof M.engine?.auditWebGLPrograms === 'function'
          ? M.engine.auditWebGLPrograms()
          : null;

      return {
        calls: Number(renderStats.calls),
        triangles: Number(renderStats.triangles),
        hasTrafficRoot: Boolean(trafficRoot),
        roadGroupName,
        skipPlanar,
        instancedMeshCount,
        totalInstances,
        nanMatrices,
        sampleChecked,
        sampleNanCount,
        clientWorldEnv,
        shaderAudit,
      };
    });

    record(
      'W3-Planar',
      'roadTrafficGroup.userData.skipPlanarReflection === true',
      w3.hasTrafficRoot && w3.skipPlanar === true,
      `trafficRoot=${w3.hasTrafficRoot}, roadGroup=${w3.roadGroupName}, skipPlanarReflection=${w3.skipPlanar}`
    );

    const callsPass = Number.isFinite(w3.calls) && w3.calls > 0 && w3.calls <= MAX_DRAW_CALLS;
    record(
      'W3-DrawCalls',
      `Draw Calls <= ${MAX_DRAW_CALLS}`,
      callsPass,
      `calls=${w3.calls}, triangles=${w3.triangles}`
    );

    const nanPass = w3.hasTrafficRoot && w3.instancedMeshCount > 0 && w3.nanMatrices === 0 && w3.sampleNanCount === 0;
    record(
      'W3-NoNaN',
      '0 NaN traffic/vessel coordinates across all CityLivingTraffic instances',
      nanPass,
      `meshes=${w3.instancedMeshCount}, instances=${w3.totalInstances}, nanMatrices=${w3.nanMatrices}, sampleChecked=${w3.sampleChecked}, sampleNaN=${w3.sampleNanCount}`
    );

    const shaderAudit = w3.shaderAudit;
    const shaderPass = Boolean(
      shaderAudit &&
      shaderAudit.totalPrograms > 0 &&
      shaderAudit.failedLinkCount === 0 &&
      Array.isArray(shaderAudit.highUniformPrograms) &&
      shaderAudit.highUniformPrograms.length === 0
    );
    const shaderDetail = shaderAudit
      ? `programs=${shaderAudit.totalPrograms}, failedLink=${shaderAudit.failedLinkCount}` +
        (shaderAudit.failedPrograms?.length
          ? ` [${shaderAudit.failedPrograms.slice(0, 3).map((p) => `${p.name}:${String(p.infoLog || '').slice(0, 80)}`).join('; ')}]`
          : '') +
        `, >256frag=${shaderAudit.highUniformPrograms?.length ?? 0}` +
        (shaderAudit.highUniformPrograms?.length
          ? ` [${shaderAudit.highUniformPrograms.slice(0, 3).map((p) => `${p.name}(${p.fragUniformVectors}v)`).join(', ')}]`
          : '') +
        `, maxObsFrag=${shaderAudit.maxObservedFragUniformVectors ?? 0}v, hwMax=(frag:${shaderAudit.maxFragUniformVectors}, vert:${shaderAudit.maxVertUniformVectors}), gpu=${shaderAudit.gpuRenderer}`
      : 'engine.auditWebGLPrograms() not exposed';
    record(
      'W3-Shaders',
      'WebGL shader LINK_STATUS (0 failures) & <=256 fragment uniform vector budget',
      shaderPass,
      shaderDetail
    );

    if (w3.clientWorldEnv) {
      const clientEnvShape = validateWorldEnvShape(w3.clientWorldEnv);
      record(
        'W3-ClientEnv',
        'MultiplayerClient caches valid worldEnv from server',
        clientEnvShape.ok,
        clientEnvShape.ok
          ? `weather=${w3.clientWorldEnv.weatherId}, timeHours=${w3.clientWorldEnv.timeHours}`
          : clientEnvShape.reason
      );
    }

    const totalErrorsPass = pageErrors.length === 0 && consoleErrors.length === 0 && webglErrors.length === 0;
    record(
      'W3-ZeroErr',
      'Zero runtime WebGL/console/page errors across full session',
      totalErrorsPass,
      `pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}, webglErrors=${webglErrors.length}`
    );
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

async function main() {
  if (!JSON_OUTPUT) {
    console.log('\n=== World Verification Gate: MultiplayerServer worldEnv Unit Check ===');
  }
  await runMultiplayerWorldEnvUnitCheck();

  if (!STATIC_ONLY) {
    await runLiveChecks();
  }

  const failed = checks.filter((c) => !c.passed);
  if (!JSON_OUTPUT) {
    console.log(`\n=== World Gate Summary: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed ===`);
  } else {
    console.log(
      JSON.stringify(
        {
          total: checks.length,
          passed: checks.length - failed.length,
          failed: failed.length,
          checks,
        },
        null,
        2
      )
    );
  }

  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[verify-world] Fatal error:', err);
  process.exit(1);
});
