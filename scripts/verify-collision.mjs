#!/usr/bin/env node
/**
 * 网上柳州 · 全城碰撞体系自动化回归与静态门禁脚本 (scripts/verify-collision.mjs)
 *
 * 用法：
 *   npm run verify:collision
 *   node scripts/verify-collision.mjs
 *   node scripts/verify-collision.mjs --static-only
 *   node scripts/verify-collision.mjs --port 4298
 *   node scripts/verify-collision.mjs --url http://127.0.0.1:4200
 *
 * 退出码：0 = 全部通过；1 = 存在静态门禁或实机碰撞回归失败。
 */

import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { startTrace, endTrace, useGroundScene } from './lib/verificationTrace.mjs';
import { checkBikeParking, checkBikeApproach } from './lib/checkBikeClearance.mjs';
import { descendFengqingStairs } from './lib/checkStairCamera.mjs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isWebglErrorMessage } from './lib/webglLog.mjs';
import { settleCameraOnPlayer } from './lib/settleCamera.mjs';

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
const shotArgIdx = args.indexOf('--screenshots-dir');
const SCREENSHOTS_DIR = shotArgIdx >= 0 ? args[shotArgIdx + 1] : null;

const checks = [];
function record(category, name, passed, detail = '') {
  checks.push({ category, name, passed: Boolean(passed), detail });
  const icon = passed ? 'PASS' : 'FAIL';
  console.log(`  [${icon}] (${category}) ${name}${detail ? ` — ${detail}` : ''}`);
}

async function listJsFiles(dir) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await listJsFiles(full)));
    } else if (e.isFile() && (e.name.endsWith('.js') || e.name.endsWith('.mjs'))) {
      out.push(full);
    }
  }
  return out;
}

/* ============================================================================
 * Part A: Fast Static Collision Contract Lint
 * ============================================================================ */
async function runStaticChecks() {
  console.log('\n=== Part A: Static Collision Contract Checks ===');

  const readSrc = (rel) => fs.readFile(path.join(PROJECT_DIR, rel), 'utf8');
  const [meshGridSrc, worldColSrc, playerSrc, mainSrc, schoolsIdxSrc, scenicMountainSrc, outlineSrc, roadNetSrc, vehicleRegSrc, crashFxSrc] = await Promise.all([
    readSrc('src/map/physics/MeshObstacleGrid.js'),
    readSrc('src/map/physics/WorldCollision.js'),
    readSrc('src/player/PlayerController.js'),
    readSrc('src/main.js'),
    readSrc('src/map/schools/index.js'),
    readSrc('src/map/landmarks/maanshan-yufeng/MaanshanScenicMountain.js'),
    readSrc('src/engine/AnimeOutlinePass.js'),
    readSrc('src/map/layers/RoadNetworkLayer.js'),
    readSrc('src/player/VehicleRegistry.js'),
    readSrc('src/player/CrashLaunchFX.js'),
  ]);

  // S1: MeshObstacleGrid core contract
  const hasExplicitObsOverride = /userData\.obstacle\s*===\s*true/.test(meshGridSrc) || /typeof\s+obj\.userData\.obstacle\s*===\s*'boolean'/.test(meshGridSrc);
  const hasThinBarrierFlag = /isThinBarrier/.test(meshGridSrc);
  const dynamicAcceptsPlainMesh = !/if\s*\(\s*o\.isInstancedMesh\s*&&\s*classifyObstacleObject/.test(meshGridSrc);
  const spanDropIdx = meshGridSrc.indexOf('if (spanArea > 40000)');
  const alongEdgeIdx = meshGridSrc.indexOf('if (spanArea > 100)');
  const alongEdgeBeforeDrop = alongEdgeIdx > 0 && (spanDropIdx < 0 || alongEdgeIdx < spanDropIdx);
  record(
    'static',
    'MeshObstacleGrid contract (explicit obstacle/thinBarrier, plain dynamic meshes, along-edge before spanArea drop)',
    hasExplicitObsOverride && hasThinBarrierFlag && dynamicAcceptsPlainMesh && alongEdgeBeforeDrop,
    `obsOverride=${hasExplicitObsOverride} thinFlag=${hasThinBarrierFlag} plainDyn=${dynamicAcceptsPlainMesh} alongBeforeDrop=${alongEdgeBeforeDrop}`
  );

  // S2: WorldCollision dynamic OBB/circle API & custom normal fallback
  const hasDynOBB = /function\s+setDynamicOBB\b|setDynamicOBB\s*[:(]/.test(worldColSrc) && /removeDynamicOBB/.test(worldColSrc);
  const hasDynCircle = /function\s+setDynamicCircle\b|setDynamicCircle\s*[:(]/.test(worldColSrc) && /removeDynamicCircle/.test(worldColSrc);
  const hasGuardrailNormalFallback = /guardrailNormalX/.test(worldColSrc);
  record(
    'static',
    'WorldCollision dynamic collider API & custom guardrail normal support',
    hasDynOBB && hasDynCircle && hasGuardrailNormalFallback,
    `dynOBB=${hasDynOBB} dynCircle=${hasDynCircle} normalFallback=${hasGuardrailNormalFallback}`
  );

  // S3: PlayerController syncs dynamic vehicle OBBs & removes bypass loopholes
  const playerUsesDynOBB = /setDynamicOBB/.test(playerSrc);
  const playerHasIgnoreDyn = /ignoreDynamicId/.test(playerSrc);
  record(
    'static',
    'PlayerController syncs deployed vehicles to Dynamic OBB API',
    playerUsesDynOBB && playerHasIgnoreDyn,
    `setDynamicOBB=${playerUsesDynOBB} ignoreDynamicId=${playerHasIgnoreDyn}`
  );

  // S4: main.js layer registration coverage (catches any newly added map layer that forgot obstacleGrid)
  const addedLayers = [...mainSrc.matchAll(/engine\.addLayer\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const KNOWN_LAYER_HANDLING = new Set([
    // Directly registered in main.js obstacleGrid.addStaticLayer
    'LandmarksLayer',
    'UrbanDistrictsLayer',
    'CrossRiverBridgesLayer',
    'ViaductAndCreekBridgeLayer',
    'LiuzhouMixCLayer',
    'LiuZongyuanStatueLayer',
    'OrientalPearlTowerLayer',
    // Self-register internally via meshObstacles / obstacleGrid
    'SkyMonorailLayer',
    'PublicSchoolsLayer',
    // main.js: obstacleGrid.addStaticLayer(airship.stations)（系留塔基座/塔身下段碰撞障碍）
    'AirshipLayer',
    // Export extraObstacleMeshes registered in main.js
    'RoadNetworkLayer',
    'TerrainAndRiverLayer',
    'BauhiniaBlossomLayer',
    // 2D footprints in WorldCollision / dynamic chunks in StreetChunkStreamer
    'ProceduralBuildingsLayer',
    'StreetChunkStreamer',
    // Strictly visual-only non-collidable atmosphere layers
    'GhibliSkyAndAtmosphere',
    'LiuzhouNightLightsLayer',
  ]);
  const unregisteredLayers = addedLayers.filter((l) => !KNOWN_LAYER_HANDLING.has(l));
  const registersExtraMeshes = /extraObstacleMeshes/.test(mainSrc);
  const passesObstacleGridToNpc = /createNpcSystem\s*\(\s*\{[\s\S]*?obstacleGrid/.test(mainSrc);
  const preservesThinBarrierInMerge = /isThinBarrier/.test(mainSrc);
  record(
    'static',
    'main.js registers all layers, extraObstacleMeshes, StaticMerge thinBarrier, and NpcSystem obstacleGrid',
    unregisteredLayers.length === 0 && registersExtraMeshes && passesObstacleGridToNpc && preservesThinBarrierInMerge,
    `unregistered=[${unregisteredLayers.join(',')}] extra=${registersExtraMeshes} npcGrid=${passesObstacleGridToNpc} mergeThin=${preservesThinBarrierInMerge}`
  );

  // S5: School rooftop & Maanshan Scenic providers use sampleSurface + normalX/normalZ
  const schoolUsesSampleSurface = /sampleSurface\s*[:(]/.test(schoolsIdxSrc) && /\by\s*:\s*rb\.y\b/.test(schoolsIdxSrc);
  const scenicUsesSampleSurface = /sampleSurface\s*[:(]/.test(scenicMountainSrc);
  const scenicReturnsNormal = /normalX\s*:/.test(scenicMountainSrc) && /normalZ\s*:/.test(scenicMountainSrc);
  record(
    'static',
    'Custom surface provider contracts (schools sampleSurface & MaanshanScenic sampleSurface + normalX/Z)',
    schoolUsesSampleSurface && scenicUsesSampleSurface && scenicReturnsNormal,
    `schoolsSampleSurface=${schoolUsesSampleSurface} scenicSampleSurface=${scenicUsesSampleSurface} scenicNormalXZ=${scenicReturnsNormal}`
  );

  // S6: Scan src/map & src/game for dangerous obstacle=false anti-patterns on known solid structures
  const mapFiles = [
    ...(await listJsFiles(path.join(PROJECT_DIR, 'src/map'))),
    ...(await listJsFiles(path.join(PROJECT_DIR, 'src/game'))),
  ];
  const suspicious = [];
  const SOLID_VAR_RE = /(?:pier|trunk|wall|guardrail|railing|portal|stall|bollard|fridge|hull|retaining|parapet|column|pillar|totem)[a-zA-Z0-9_]*\.userData\.obstacle\s*=\s*false/i;
  for (const file of mapFiles) {
    const text = await fs.readFile(file, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (SOLID_VAR_RE.test(line) && !/collision-allow-passthrough/i.test(line)) {
        suspicious.push(`${path.relative(PROJECT_DIR, file)}:${i + 1}: ${line.trim()}`);
      }
    }
  }
  record(
    'static',
    'No unannotated obstacle=false on solid structural variables (pier/trunk/wall/guardrail/portal/etc.)',
    suspicious.length === 0,
    suspicious.length === 0 ? '0 violations' : `${suspicious.length} violations: ${suspicious.slice(0, 3).join(' | ')}`
  );

  // S7: Visual/outline & embankment contract (Images 3/4/5)
  const outlineSkipsRiverbed = /RiverBedPlate/.test(outlineSrc) && /InlandPondsSurface/.test(outlineSrc);
  const outlineHasPlanarGate = /planarDepthDiff|grazing/i.test(outlineSrc);
  const embankmentSkipsOutline = /roadEmbankmentMesh\.userData\.skipAnimeOutline\s*=\s*true/.test(roadNetSrc);
  record(
    'static',
    'Outline & road embankment contract (RiverBedPlate/InlandPonds skipped, planar depth gate, RoadEmbankmentWalls skipAnimeOutline)',
    outlineSkipsRiverbed && outlineHasPlanarGate && embankmentSkipsOutline,
    `riverbedSkip=${outlineSkipsRiverbed} planarGate=${outlineHasPlanarGate} embSkipOutline=${embankmentSkipsOutline}`
  );

  // S8: Stage A Motorcycle registry & PlayerController integration
  const MOTO_IDS = ['supercub', 'vespa', 'cb400', 'fatboy', 'ninjah2', 'kaneda'];
  const regHasMotoCat = /id\s*:\s*['"]moto['"]/.test(vehicleRegSrc);
  const regHasAll6Motos = MOTO_IDS.every((id) => new RegExp(`id\\s*:\\s*['"]${id}['"]`).test(vehicleRegSrc));
  const playerWiresMotos = /classicMotoFactories/.test(playerSrc) && /performanceMotoFactories/.test(playerSrc) && /player-bike/.test(playerSrc);
  record(
    'static',
    'Stage A Motorcycles contract (6 bikes in VehicleRegistry moto category & PlayerController dynamic OBB)',
    regHasMotoCat && regHasAll6Motos && playerWiresMotos,
    `motoCat=${regHasMotoCat} all6=${regHasAll6Motos} playerWires=${playerWiresMotos}`
  );

  // S9: Stage B Crash-Launch FX & PlayerController contract
  const fxHasApi = /export\s+function\s+createCrashLaunchFX/.test(crashFxSrc) && /triggerImpact/.test(crashFxSrc) && /triggerLanding/.test(crashFxSrc) && /dizzyActive/.test(crashFxSrc);
  const playerHasCrash = /createCrashLaunchFX/.test(playerSrc) && /getCrashState/.test(playerSrc) && /crashCooldown/.test(playerSrc) && /tippedOver/.test(playerSrc);
  record(
    'static',
    'Stage B Crash-Launch contract (CrashLaunchFX API & PlayerController crash state/cooldown/tip-over)',
    fxHasApi && playerHasCrash,
    `fxApi=${fxHasApi} playerCrash=${playerHasCrash}`
  );

  const parking = checkBikeParking();
  record('static', 'Bike ends block inward motion, allow glancing and release from parking',
    parking.failures.length === 0 && parking.cases > 0, JSON.stringify(parking));
}

/* ============================================================================
 * Part B: Live Headless Playwright Collision Regression Suite
 * ============================================================================ */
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

function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], {
      cwd: PROJECT_DIR,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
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

async function runLiveChecks() {
  console.log('\n=== Part B: Live Playwright Runtime & Physics Verification ===');
  const { chromium } = require('playwright-core');
  let server = null;
  let dataDir;
  let browser = null;

  try {
    let baseUrl = EXTERNAL_URL;
    if (!baseUrl) {
      const port = REQUESTED_PORT > 0 ? REQUESTED_PORT : await findFreePort();
      dataDir = await fs.mkdtemp(path.join(tmpdir(), 'lz-collision-'));
      server = await startServer(port, dataDir);
      baseUrl = `http://127.0.0.1:${port}`;
    }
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
    const badResponses = [];
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
      console.error('  [pageerror]', String(err));
    });
    page.on('console', (msg) => {
      const text = msg.text();
      if (isWebglErrorMessage(text)) {
        webglErrors.push(text);
        console.error('  [webgl]', text);
      }
      if (msg.type() === 'error') {
        // Ignore browser-emitted 404 resource noise for paths already explicitly ignored in badResponses (/favicon.ico, /api/)
        const isGeneric404 = /^Failed to load resource: the server responded with a status of 404\b/i.test(text);
        if (!isGeneric404) {
          consoleErrors.push(text);
          console.error('  [console.error]', text);
        }
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        const u = res.url();
        if (!u.endsWith('/favicon.ico') && !u.includes('/api/')) {
          badResponses.push(`${res.status()} ${u}`);
          console.error('  [http>=400]', res.status(), u);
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

    // R0: 同一点在里世界必须能升空，在表世界才适合检查人与停车碰撞。
    if (!EXTERNAL_URL) {
      const startY = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        M.otherworld.setAutoSchedule(false);
        M.otherworld.setEnabled(true, { instant: true, silent: true });
        M.player.teleport(-466.4, 449, 7.6, { yaw: 0, exact: true, silent: true });
        return M.player.position.y;
      });
      await settleCameraOnPlayer(page);
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(480);
      await page.keyboard.up('KeyW');
      const lift = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        return { active: M.player.isInAntiGravity(), y: M.player.position.y };
      });
      record('runtime', 'Otherworld updraft lifts a walking player at the plaza parking probe',
        lift.active && lift.y > startY + 0.5, JSON.stringify({ startY, ...lift }));
    }
    await page.evaluate(useGroundScene);

    if (!EXTERNAL_URL) {
      const stairs = await descendFengqingStairs(page);
      record('runtime', 'Third-person view stays above all three flights of the west Fengqing stairs',
        stairs.view === 'third' && stairs.frames > 30 && stairs.clipped === 0 && stairs.minGap > .05 &&
        stairs.z >= 449.46 && stairs.y < -.85 && Math.abs(stairs.x + 528) < .45, JSON.stringify(stairs));
    }

    // R1: Positive walkability at spawn (real KeyW movement)
    const spawnBefore = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      M.player.teleport(-470, 452, null, { yaw: Math.PI / 2, exact: false, silent: true });
      const p = M.player.position;
      return { x: p.x, y: p.y, z: p.z, stuck: M.obstacleGrid.blockedAt(p.x, p.z, 0.32, p.y + 0.38, p.y + 1.7) };
    });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(600);
    await page.keyboard.up('KeyW');
    const spawnAfter = await page.evaluate(() => {
      const p = window.__MAP_STUDIO__.player.position;
      return { x: p.x, y: p.y, z: p.z };
    });
    const spawnMoved = Math.hypot(spawnAfter.x - spawnBefore.x, spawnAfter.z - spawnBefore.z);
    record(
      'runtime',
      'Spawn walkability (real KeyW moves freely, not stuck)',
      !spawnBefore.stuck && spawnMoved > 1.0,
      `stuck=${spawnBefore.stuck}, moved=${spawnMoved.toFixed(2)}m`
    );

    // R2: Real KeyW walk test against parked AE86 car (MUST NOT walk through car!)
    const carSetup = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.player.teleport(-470, 452, null, { yaw: 0, exact: false, silent: true });
      M.player.enterVehicle('ae86');
      await new Promise((r) => setTimeout(r, 120));
      M.player.dismount({ silent: true });
      await new Promise((r) => setTimeout(r, 120));
      const c = { x: M.player.carState.x, y: M.player.carState.y, z: M.player.carState.z, heading: M.player.carState.heading };
      // Stand 3.0m behind car center on -Z facing +Z toward car center
      M.player.teleport(c.x, c.z - 3.0, c.y, { yaw: 0, exact: true, silent: true });
      const rmCenter = M.collision.resolveMove(c.x, c.y, c.z - 3.0, c.x, c.z, 0.32, 0.55);
      return {
        car: c,
        rmBlocked: rmCenter.blocked,
        rmDistToCenter: Math.hypot(rmCenter.x - c.x, rmCenter.z - c.z),
      };
    });
    await startTrace(page, { vehicle: 'car' });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    let minCarDist = Infinity;
    let maxZRel = -Infinity;
    for (let i = 0; i < 16; i++) {
      await page.waitForTimeout(100);
      const p = await page.evaluate(() => ({
        x: window.__MAP_STUDIO__.player.position.x,
        z: window.__MAP_STUDIO__.player.position.z,
      }));
      const d = Math.hypot(p.x - carSetup.car.x, p.z - carSetup.car.z);
      if (d < minCarDist) minCarDist = d;
      const zr = p.z - carSetup.car.z;
      if (zr > maxZRel) maxZRel = zr;
    }
    await page.keyboard.up('KeyW');
    const carInView = await page.evaluate(() => {
      const player = window.__MAP_STUDIO__.player;
      return player.car?.group?.visible === true && player.view === 'third';
    });
    record('runtime', 'Parked AE86 remains visible from the front edge of its collision body', carInView);
    const carTrace = await endTrace(page, 'parked-car', carSetup.rmBlocked && minCarDist >= 0.75, { carSetup, minCarDist, maxZRel });
    record(
      'runtime',
      'Parked AE86 car blocks real KeyW walking (zero walk-through)',
      carSetup.rmBlocked && minCarDist >= 0.75,
      `resolveMoveBlocked=${carSetup.rmBlocked}, minDistToCarCenter=${minCarDist.toFixed(2)}m, maxZRel=${maxZRel.toFixed(2)}m`
    );

    // R3: Longest remaining 4-wheeler (N Vision 74, 4.98m hull) parked OBB blocks at front & rear overhangs
    const truckTest = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.player.teleport(-470, 452, null, { yaw: 0, exact: false, silent: true });
      M.player.enterVehicle('nvision74');
      await new Promise((r) => setTimeout(r, 120));
      M.player.dismount({ silent: true });
      await new Promise((r) => setTimeout(r, 120));
      const c = M.player.carState;
      const hx = Math.sin(c.heading);
      const hz = Math.cos(c.heading);
      // Test points 2.15m ahead & 2.15m behind center (inside 4.98m hull, outside center circle)
      const fx = c.x + hx * 2.15, fz = c.z + hz * 2.15;
      const rx = c.x - hx * 2.15, rz = c.z - hz * 2.15;
      const rmFront = M.collision.resolveMove(fx + hz * 2.5, c.y, fz - hx * 2.5, fx, fz, 0.32, 0.55);
      const rmRear = M.collision.resolveMove(rx + hz * 2.5, c.y, rz - hx * 2.5, rx, rz, 0.32, 0.55);
      // Recall so it doesn't interfere with later tests
      M.player.recallAllVehicles?.({ silent: true });
      return {
        deployed: c.deployed,
        frontBlocked: rmFront.blocked,
        rearBlocked: rmRear.blocked,
      };
    });
    record(
      'runtime',
      'Parked N Vision 74 (4.98m) OBB blocks at both front & rear hull (+-2.15m)',
      truckTest.frontBlocked && truckTest.rearBlocked,
      `front=${truckTest.frontBlocked}, rear=${truckTest.rearBlocked}`
    );

    // R3b: Real KeyW driving test into Wenhui Bridge east barrier (MUST drive freely then stop solidly!)
    const driveWallSetup = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.obstacleGrid.warmAround(172.0, 517, 130);
      const deckY = M.collision.sampleWalkableY(172.0, 517, 5.7)?.y ?? 5.73;
      M.player.teleport(171.8, 517, deckY, { yaw: Math.PI / 2, exact: true, silent: true });
      M.player.enterVehicle('ae86');
      await new Promise((r) => setTimeout(r, 120));
      // Place car cleanly in open east carriageway (center median arch is at x≈167.5, east barrier at x≈176.6)
      M.player.carState.x = 171.5;
      M.player.carState.y = deckY;
      M.player.carState.z = 517;
      M.player.carState.heading = Math.PI / 2;
      M.player.carState.speed = 0;
      return { startX: 171.5, deckY };
    });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1600);
    await page.keyboard.up('KeyW');
    const driveWallAfter = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const c = { x: M.player.carState.x, y: M.player.carState.y, z: M.player.carState.z };
      M.player.dismount({ silent: true });
      M.player.recallAllVehicles?.({ silent: true });
      return c;
    });
    record(
      'runtime',
      'Driven AE86 drives cleanly then stops solidly at Wenhui Bridge barrier (no phase-through)',
      driveWallAfter.x > driveWallSetup.startX + 0.5 &&
        driveWallAfter.x < 176.8 &&
        Math.abs(driveWallAfter.y - driveWallSetup.deckY) < 1.5,
      `startX=${driveWallSetup.startX} -> endX=${driveWallAfter.x.toFixed(2)}, endY=${driveWallAfter.y.toFixed(2)} (deckY=${driveWallSetup.deckY.toFixed(2)})`
    );

    // R4: Comprehensive world probes in a single evaluate pass
    const probes = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const res = {};

      res.collisionStats = M.collision.getStats();
      res.obstacleStats = M.obstacleGrid.stats;

      // Helper: sample world center of a mesh or InstancedMesh instance
      const testInstancedBlocked = (re, layerName = null) => {
        const root = layerName ? M.engine.layers.get(layerName) : M.engine.scene;
        if (!root) return { found: false };
        let result = null;
        root.traverse((o) => {
          if (result || !o.isInstancedMesh || !re.test(o.name || '') || o.count <= 0) return;
          o.updateWorldMatrix(true, false);
          const geo = o.geometry;
          if (!geo.boundingBox) geo.computeBoundingBox();
          const im = o.matrixWorld.clone();
          const m = o.matrixWorld.clone();
          // Pick a valid non-zero-scale instance near middle
          for (let step = 0; step < Math.min(o.count, 50); step++) {
            const idx = (Math.floor(o.count / 2) + step) % o.count;
            o.getMatrixAt(idx, im);
            const e = im.elements;
            if (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] < 1e-8) continue;
            m.multiplyMatrices(o.matrixWorld, im);
            const bb = geo.boundingBox.clone().applyMatrix4(m);
            const px = (bb.min.x + bb.max.x) * 0.5;
            const pz = (bb.min.z + bb.max.z) * 0.5;
            const py0 = bb.min.y;
            const py1 = bb.max.y;
            M.obstacleGrid.warmAround(px, pz, 120);
            const gy = M.collision.sampleWalkableY(px, pz)?.y ?? M.mapCtx.sampleHeight(px, pz);
            const blocked = M.obstacleGrid.blockedAt(px, pz, 0.35, Math.max(gy + 0.38, py0), Math.max(gy + 1.7, py1));
            const blockedExact = M.obstacleGrid.blockedAt(px, pz, 0.35, py0 + 0.05, py1);
            result = { found: true, name: o.name, count: o.count, obstacle: o.userData?.obstacle, px: +px.toFixed(1), pz: +pz.toFixed(1), blocked, blockedExact };
            break;
          }
        });
        return result || { found: false };
      };

      // 4a. Unregistered city layers now solid
      res.roadGuardrailPosts = testInstancedBlocked(/^GuardrailPostsInstanced/i, 'RoadNetworkLayer');
      res.embankmentPosts = testInstancedBlocked(/^EmbankmentStonePosts/i, 'TerrainAndRiverLayer');
      res.riverTreeTrunks = testInstancedBlocked(/^RiverTreeTrunks/i, 'BauhiniaBlossomLayer');
      res.bauhiniaTrunks = testInstancedBlocked(/Trunk/i, 'BauhiniaBlossomLayer');

      // 4b. Streamed Hero Corner (-199, 462)
      M.player.teleport(-199, 456, null, { exact: false, silent: true });
      M.obstacleGrid.warmAround(-199, 462, 130);
      const focusVec = M.player.position.clone();
      M.streetStreamer.userData?.update?.(0.1, 10, focusVec, focusVec, 'day', 0);
      await new Promise((r) => setTimeout(r, 900));
      const holder = M.streetStreamer.getObjectByName('StreamedStreetChunks') || M.streetStreamer;
      let heroShopBlocked = false;
      let heroPlainCount = 0;
      let heroWallSamples = [];
      for (const g of holder.children) {
        if (g.name !== 'StreetChunk_-2_2') continue;
        g.traverse((o) => {
          if (!o.isMesh || o.isInstancedMesh) return;
          heroPlainCount++;
          if (/BackWall|WestWall|FrontLeftPier|Wall|Counter|Vending|Guardrail|BikeRack/i.test(o.name || '')) {
            o.updateWorldMatrix(true, false);
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            const bb = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
            if (bb.max.y - bb.min.y > 0.3) {
              const cx = (bb.min.x + bb.max.x) * 0.5;
              const cz = (bb.min.z + bb.max.z) * 0.5;
              const b = M.obstacleGrid.blockedAt(cx, cz, 0.35, bb.min.y + 0.1, bb.max.y);
              if (b) heroShopBlocked = true;
              if (heroWallSamples.length < 6) heroWallSamples.push({ name: o.name, blocked: b });
            }
          }
        });
      }
      // Fallback probe directly across shop footprint at (-199, 462) if merged into StaticMerged_*
      const shopGy = M.collision.sampleWalkableY(-199, 462)?.y ?? M.mapCtx.sampleHeight(-199, 462);
      let gridHitsInShop = 0;
      for (let dx = -4; dx <= 4; dx += 0.7) {
        for (let dz = -3; dz <= 4; dz += 0.7) {
          if (M.obstacleGrid.blockedAt(-199 + dx, 462 + dz, 0.32, shopGy + 0.38, shopGy + 1.7)) {
            gridHitsInShop++;
          }
        }
      }
      res.streamedHeroCorner = {
        plainMeshes: heroPlainCount,
        namedWallBlocked: heroShopBlocked,
        gridHitsInShop,
        samples: heroWallSamples,
      };

      // 4c. UrbanDistrictsLayer obstacle coverage
      const urbanLayer = M.engine.layers.get('UrbanDistrictsLayer');
      let uTotal = 0, uObsTrue = 0, uObsFalse = 0, uCanopyFalse = 0, uCanopyTrue = 0;
      if (urbanLayer) {
        urbanLayer.traverse((o) => {
          if (!o.isMesh) return;
          uTotal++;
          if (o.userData?.obstacle === true) uObsTrue++;
          else if (o.userData?.obstacle === false) uObsFalse++;
          if (/urbanCanopySteel|urbanCanopyWhite/i.test(o.name || '')) {
            if (o.userData?.obstacle === true) uCanopyTrue++;
            else uCanopyFalse++;
          }
        });
      }
      res.urbanLayerStats = { total: uTotal, obsTrue: uObsTrue, obsFalse: uObsFalse, canopyTrue: uCanopyTrue, canopyFalse: uCanopyFalse };

      // 4d. Residential compound wall alignment (wcOnlyAirWall must be minimal)
      const resDistricts = (M.urbanData.districts || []).filter((d) => d.cat === 'residential' && d.ring && d.ring.length >= 4);
      let wcOnly = 0, bothHit = 0, obsOnly = 0;
      for (const d of resDistricts.slice(0, 15)) {
        M.obstacleGrid.warmAround(d.cx, d.cz, 120);
        for (let i = 0; i < Math.min(d.ring.length, 6); i++) {
          const a = d.ring[i], b = d.ring[(i + 1) % d.ring.length];
          const mx = (a[0] + b[0]) * 0.5, mz = (a[1] + b[1]) * 0.5;
          const gy = M.mapCtx.sampleHeight(mx, mz);
          const rm = M.collision.resolveMove(mx + 0.1, gy, mz + 0.1, mx, mz, 0.32, 0.55);
          const obs = M.obstacleGrid.blockedAt(mx, mz, 0.35, gy + 0.38, gy + 1.7);
          const wcHit = rm.blocked && !rm.inWaterBlocked && !M.collision.isPointInsideAnyBuilding(mx, mz, 0.5);
          if (wcHit && obs) bothHit++;
          else if (wcHit && !obs) wcOnly++;
          else if (!wcHit && obs) obsOnly++;
        }
      }
      res.residentialDivergence = { bothHit, wcOnly, obsOnly };

      // 4e. Longcheng north diagonal wall (222.2, -346.5) -> (114.4, -287.9) inside chunk (1, -3)
      M.obstacleGrid.warmAround(168, -317, 150);
      let lcTotal = 0, lcBlocked = 0;
      for (let i = 3; i <= 14; i++) {
        const t = i / 16;
        const sx = 222.2 + (114.4 - 222.2) * t;
        const sz = -346.5 + (-287.9 - (-346.5)) * t;
        const gy = M.mapCtx.sampleHeight(sx, sz);
        lcTotal++;
        if (M.obstacleGrid.blockedAt(sx, sz, 0.35, gy + 0.38, gy + 1.7)) lcBlocked++;
      }
      res.longchengNorthWall = { total: lcTotal, obsBlocked: lcBlocked };

      // 4f. Sky Monorail station ground piers & moving trains
      const monoLayer = M.engine.layers.get('SkyMonorailLayer');
      let monoPierMeshesObsTrue = 0;
      let monoPierBlocked = false;
      if (monoLayer) {
        monoLayer.traverse((o) => {
          if (!o.isMesh) return;
          if (/MonorailStation.*(?:Pier|Pillar|Column|Structure|Support|Solid|Guardrail)/i.test(o.name || '') && o.userData?.obstacle === true) {
            if (!/Guardrail/i.test(o.name || '')) {
              monoPierMeshesObsTrue++;
              if (!monoPierBlocked) {
                o.updateWorldMatrix(true, false);
                if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
                const bb = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
                // Probe near bottom of pier bounding box
                const cx = (bb.min.x + bb.max.x) * 0.5;
                const cz = (bb.min.z + bb.max.z) * 0.5;
                M.obstacleGrid.warmAround(cx, cz, 120);
                // Scan a small grid inside bb at street level
                const gy = M.mapCtx.sampleHeight(cx, cz);
                for (let x = bb.min.x; x <= bb.max.x && !monoPierBlocked; x += 2.0) {
                  for (let z = bb.min.z; z <= bb.max.z && !monoPierBlocked; z += 2.0) {
                    if (M.obstacleGrid.blockedAt(x, z, 0.5, gy + 0.4, gy + 2.0)) {
                      monoPierBlocked = true;
                    }
                  }
                }
              }
            }
          }
        });
      }
      res.monorailPiers = { pierMeshesObsTrue: monoPierMeshesObsTrue, streetPierBlocked: monoPierBlocked };

      // 4g. Specific Landmark / School / Underpass / RiverRush mesh obstacle flags & blockedAt
      const checkMeshFlag = (re) => {
        const matches = [];
        M.engine.scene.traverse((o) => {
          if (o.isMesh && re.test(o.name || '')) {
            matches.push({ name: o.name, obstacle: o.userData?.obstacle, walkable: o.userData?.walkable, thin: o.userData?.isThinBarrier });
          }
        });
        return matches;
      };

      res.flags = {
        maanshanScenic: checkMeshFlag(/^Maanshan_(KarstHull|KarstRocks|HikingRailings|ScenicWalls)/i),
        wuxingRail: checkMeshFlag(/WuxingEntrance_(railSteel|railGuard|frame|timber|stoneLight)/i),
        xilaiGlassFence: checkMeshFlag(/XilaiDeck_(?:GlassFence|myGlassDeck)/i),
        qingyunStalls: checkMeshFlag(/Qingyun_(?:MarketStallCounters|MarketStallTabletops)/i),
      };

      // Direct blockedAt probes on fixed sites
      const probeAreaAnyBlocked = (x, z, halfR, step, yMinOffset = 0.38, yMaxOffset = 1.7, yOverride = null) => {
        M.obstacleGrid.warmAround(x, z, 130);
        const baseY = yOverride !== null ? yOverride : (M.collision.sampleWalkableY(x, z)?.y ?? M.mapCtx.sampleHeight(x, z));
        let hits = 0;
        for (let dx = -halfR; dx <= halfR; dx += step) {
          for (let dz = -halfR; dz <= halfR; dz += step) {
            if (M.obstacleGrid.blockedAt(x + dx, z + dz, 0.32, baseY + yMinOffset, baseY + yMaxOffset)) hits++;
          }
        }
        return { baseY: +baseY.toFixed(2), hits };
      };

      res.siteProbes = {
        maanshanPortal: probeAreaAnyBlocked(-252.5, 1244.5, 2.5, 0.8),
        qingyunStall: probeAreaAnyBlocked(-857, 228, 3.0, 0.8),
        xilaiGlassFence: probeAreaAnyBlocked(-1359.6, -180.4, 4.6, 0.7, 0.38, 1.7),
        // Silver Dome center=(733,-3436), rx=20, rz=28 -> east glass drum wall sits at x≈753.7
        silverDomeGlass: probeAreaAnyBlocked(753.5, -3436, 3.0, 0.7, 0.65, 2.2),
        wenchangUnderpassEdge: probeAreaAnyBlocked(2220, -1083, 12, 1.0, 0.38, 1.5),
        riverRushFridge: {
          ...probeAreaAnyBlocked(-175.0, 615.0, 1.2, 0.5, 0.1, 2.0, 1.27),
          dynBlocked: Boolean(M.collision.resolveMove(-176.8, 1.4, 615.0, -175.0, 615.0, 0.32, 0.55).blocked),
        },
      };

      // Positive walkable controls: Wenhui bridge open carriageway lane (x=172.0) & east traffic barrier (x=176.6)
      M.obstacleGrid.warmAround(172.0, 517, 120);
      const bridgeCenter = M.collision.sampleWalkableY(172.0, 517, 5.7);
      const laneY = bridgeCenter?.y ?? 5.73;
      const bridgeCenterBlocked = M.obstacleGrid.blockedAt(172.0, 517, 0.32, laneY + 0.38, laneY + 1.7);
      const railSurf = M.collision.sampleWalkableY(176.6, 517, laneY);
      const railY = railSurf?.y ?? laneY;
      const bridgeRailBlocked = M.obstacleGrid.blockedAt(176.6, 517, 0.35, railY + 0.38, railY + 1.7);

      const aptLayer = M.landmarks?.playerApartment;
      const aptObstaclesBefore = (M.playerApartment?.roomBounds?.obstacles || []).length;
      aptLayer?.userData?.setOwnedDecor?.(['decor_champion_fridge']);
      const aptObstacles = M.playerApartment?.roomBounds?.obstacles || [];
      const fridgePos = M.playerApartment?.getFridgeWorldPos?.() || null;
      let fridgeCovered = false;
      if (fridgePos) {
        for (const b of aptObstacles) {
          if (fridgePos.x >= b.minX - 0.5 && fridgePos.x <= b.maxX + 0.5 && fridgePos.z >= b.minZ - 0.5 && fridgePos.z <= b.maxZ + 0.5) {
            fridgeCovered = true;
            break;
          }
        }
      }

      // Verify school rooftop custom surface provider returns valid y
      const gxustRoof = M.collision.sampleWalkableY(1915, -1350, 42);

      // 4h. Image 1: EmbankmentCopingCap walkable step-up + EmbankmentHandrail still blocks river crossing
      let copingCheck = { found: false };
      if (res.embankmentPosts && res.embankmentPosts.found) {
        const px = res.embankmentPosts.px;
        const pz = res.embankmentPosts.pz;
        M.obstacleGrid.warmAround(px, pz, 120);
        // Probe 8 directions at r=0.8m from post to find landward coping slab
        for (let a = 0; a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          const cx = px + Math.cos(ang) * 0.85;
          const cz = pz + Math.sin(ang) * 0.85;
          const surf = M.collision.sampleWalkableY(cx, cz);
          if (surf && !surf.inWaterBlocked && /EmbankmentCopingCap/i.test(surf.hitMeshName || '')) {
            const terrainY = M.mapCtx.sampleHeight(cx, cz);
            copingCheck = {
              found: true,
              x: +cx.toFixed(1),
              z: +cz.toFixed(1),
              copingY: +surf.y.toFixed(2),
              terrainY: +terrainY.toFixed(2),
              stepUpDelta: +(surf.y - terrainY).toFixed(2),
              hitMeshName: surf.hitMeshName,
              railStillSolid: Boolean(res.embankmentPosts.blocked || res.embankmentPosts.blockedExact),
            };
            break;
          }
        }
      }
      res.embankmentCopingCheck = copingCheck;

      // 4i. Image 2: Monorail station land pier footing & track pier bases — side walk blocked AND top surface walkable
      let footingCheck = { found: false };
      const stList = M.monorail?.stations?.stationsMeta || [];
      for (const st of stList) {
        if (!st || !Array.isArray(st.landFootings)) continue;
        const f = st.landFootings.find((item) => item && item.halfX >= 2.0);
        if (!f || !st.platformCenter || !st.outward || !st.along) continue;
        const fx = st.platformCenter.x + st.outward.x * f.lx + st.along.x * f.lz;
        const fz = st.platformCenter.z + st.outward.z * f.lx + st.along.z * f.lz;
        const approachX = fx + st.along.x * (f.halfZ + 1.8);
        const approachZ = fz + st.along.z * (f.halfZ + 1.8);
        const groundY = f.topY - 0.65;
        M.obstacleGrid.warmAround(fx, fz, 120);
        const sideMove = M.collision.resolveMove(approachX, groundY, approachZ, fx, fz, 0.32, 0.55);
        const topSurf = M.collision.sampleWalkableY(fx, fz, f.topY + 0.35, { stepUp: 1.0 });
        footingCheck = {
          found: true,
          stationId: st.id || st.name || 'station',
          fx: +fx.toFixed(1),
          fz: +fz.toFixed(1),
          topY: +f.topY.toFixed(2),
          baseY: +f.baseY.toFixed(2),
          halfX: f.halfX,
          halfZ: f.halfZ,
          outX: st.outward.x,
          outZ: st.outward.z,
          alongX: st.along.x,
          alongZ: st.along.z,
          sideBlocked: Boolean(sideMove.blocked),
          sideEndedOutside: Math.hypot(sideMove.x - fx, sideMove.z - fz) >= Math.min(f.halfX, f.halfZ) - 0.1,
          topSurfaceY: topSurf ? +topSurf.y.toFixed(2) : null,
          topSurfaceName: topSurf?.hitMeshName || topSurf?.surfaceName || null,
          landsOnTop: Boolean(topSurf && !topSurf.inWaterBlocked && Math.abs(topSurf.y - f.topY) < 0.12),
        };
        break;
      }
      res.monorailFootingCheck = footingCheck;

      // 4i-b. Monorail track land pier bases (MonorailPierBases) — side walk blocked & top surface walkable
      let trackBaseCheck = { found: false, count: 0 };
      const pierBases = M.monorail?.track?.landPierBases || [];
      trackBaseCheck.count = pierBases.length;
      for (const b of pierBases) {
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.topY)) continue;
        const appX = b.x + b.cos * (b.halfW + 1.5);
        const appZ = b.z - b.sin * (b.halfW + 1.5);
        const gY = b.topY - 0.5;
        const sideMove = M.collision.resolveMove(appX, gY, appZ, b.x, b.z, 0.32, 0.55);
        const topSurf = M.collision.sampleWalkableY(b.x, b.z, b.topY + 0.3, { stepUp: 1.0 });
        trackBaseCheck = {
          found: true,
          count: pierBases.length,
          bx: +b.x.toFixed(1),
          bz: +b.z.toFixed(1),
          topY: +b.topY.toFixed(2),
          sideBlocked: Boolean(sideMove.blocked),
          landsOnTop: Boolean(topSurf && !topSurf.inWaterBlocked && Math.abs(topSurf.y - b.topY) < 0.12),
        };
        break;
      }
      res.monorailTrackBaseCheck = trackBaseCheck;

      // 4j. Images 3 & 4: RoadEmbankmentWalls tiles have skipAnimeOutline=true AND obstacle=true AND block in obstacleGrid
      let embTotal = 0, embSkipOutline = 0, embObstacle = 0, embGridBlocked = false;
      const roadLayer = M.engine.layers.get('RoadNetworkLayer');
      if (roadLayer) {
        roadLayer.traverse((o) => {
          if (!o.isMesh) return;
          if (/^RoadEmbankmentWalls/i.test(o.name || '') || o.userData?.isRoadEmbankment) {
            embTotal++;
            if (o.userData?.skipAnimeOutline === true) embSkipOutline++;
            if (o.userData?.obstacle === true) embObstacle++;
            if (!embGridBlocked && o.geometry?.attributes?.position?.count >= 3) {
              o.updateWorldMatrix(true, false);
              if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
              const bb = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
              if (bb.max.y - bb.min.y > 0.35) {
                const pos = o.geometry.attributes.position;
                const step = Math.max(1, Math.floor(pos.count / 24));
                for (let vi = 0; vi < pos.count && !embGridBlocked; vi += step) {
                  const vx = pos.getX(vi) + o.matrixWorld.elements[12];
                  const vy = pos.getY(vi) + o.matrixWorld.elements[13];
                  const vz = pos.getZ(vi) + o.matrixWorld.elements[14];
                  M.obstacleGrid.warmAround(vx, vz, 120);
                  if (M.obstacleGrid.blockedAt(vx, vz, 0.35, bb.min.y + 0.08, bb.max.y)) {
                    embGridBlocked = true;
                  }
                }
              }
            }
          }
        });
      }
      res.roadEmbankmentOutlineCheck = { total: embTotal, skipOutline: embSkipOutline, obstacle: embObstacle, gridBlocked: embGridBlocked };

      // 4k. Image 5: RiverBedPlate & InlandPondsSurface present in scene
      let hasRiverBedPlate = false, hasInlandPonds = false;
      M.engine.scene.traverse((o) => {
        if (o.name === 'RiverBedPlate') hasRiverBedPlate = true;
        if (o.name === 'InlandPondsSurface') hasInlandPonds = true;
      });
      res.outlineWaterMeshes = { hasRiverBedPlate, hasInlandPonds };

      res.controls = {
        bridgeCenterType: bridgeCenter?.surfaceType,
        bridgeCenterBlocked,
        bridgeRailBlocked,
        aptObstaclesBefore,
        aptObstacleCount: aptObstacles.length,
        fridgePos,
        fridgeCovered,
        gxustRoofType: gxustRoof?.surfaceType || null,
      };

      return res;
    });

    // R5: Image 1 live KeyW walk onto EmbankmentCopingCap toward EmbankmentHandrail (steps UP cleanly, never crosses into river)
    const copingWalkSetup = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const terrainLayer = M.engine.layers.get('TerrainAndRiverLayer');
      const posts = [];
      terrainLayer?.traverse((o) => {
        if (o.isInstancedMesh && /^EmbankmentStonePosts/i.test(o.name || '')) {
          o.updateWorldMatrix(true, false);
          const im = o.matrixWorld.clone();
          const m = o.matrixWorld.clone();
          for (let i = 0; i < o.count; i += 10) {
            o.getMatrixAt(i, im);
            m.multiplyMatrices(o.matrixWorld, im);
            posts.push([m.elements[12], m.elements[14]]);
          }
        }
      });
      for (const [px, pz] of posts) {
        for (let a = 0; a < 16; a++) {
          const ang = (a * Math.PI) / 8;
          const lx = Math.cos(ang), lz = Math.sin(ang);
          if (M.collision.isInWater(px + lx * 2.2, pz + lz * 2.2)) continue;
          if (!M.collision.isInWater(px - lx * 3.5, pz - lz * 3.5)) continue;
          const cx = px + lx * 0.9, cz = pz + lz * 0.9;
          const copingSurf = M.collision.sampleWalkableY(cx, cz);
          if (!copingSurf || copingSurf.inWaterBlocked || !/EmbankmentCopingCap/i.test(copingSurf.hitMeshName || '')) continue;
          const startX = px + lx * 2.4, startZ = pz + lz * 2.4;
          const startSurf = M.collision.sampleWalkableY(startX, startZ);
          if (!startSurf || startSurf.inWaterBlocked) continue;
          M.obstacleGrid.warmAround(px, pz, 120);
          if (M.obstacleGrid.blockedAt(startX, startZ, 0.35, startSurf.y + 0.35, startSurf.y + 1.7)) continue;
          // Face toward the handrail/river (-lx, -lz)
          const yaw = Math.atan2(-lx, -lz);
          M.setPlayMode?.(true);
          M.player.teleport(startX, startZ, startSurf.y, { yaw, exact: true, silent: true });
          return {
            found: true,
            startX, startZ, startY: +startSurf.y.toFixed(2),
            copingY: +copingSurf.y.toFixed(2),
            postX: px, postZ: pz, lx, lz,
          };
        }
      }
      return { found: false };
    });
    let copingWalkResult = { found: false };
    if (copingWalkSetup.found) {
      await settleCameraOnPlayer(page);
      await page.keyboard.down('KeyW');
      let maxY = -Infinity;
      let everInWater = false;
      let minDistToPost = Infinity;
      for (let i = 0; i < 16; i++) {
        await page.waitForTimeout(100);
        const st = await page.evaluate(({ postX, postZ }) => {
          const M = window.__MAP_STUDIO__;
          const p = M.player.position;
          return {
            x: p.x, y: p.y, z: p.z,
            inWater: M.collision.isInWater(p.x, p.z),
            dPost: Math.hypot(p.x - postX, p.z - postZ),
          };
        }, { postX: copingWalkSetup.postX, postZ: copingWalkSetup.postZ });
        if (st.y > maxY) maxY = st.y;
        if (st.inWater) everInWater = true;
        if (st.dPost < minDistToPost) minDistToPost = st.dPost;
      }
      await page.keyboard.up('KeyW');
      const endPos = await page.evaluate(({ postX, postZ, lx, lz }) => {
        const M = window.__MAP_STUDIO__;
        const p = M.player.position;
        const signedLandward = (p.x - postX) * lx + (p.z - postZ) * lz;
        return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), signedLandward: +signedLandward.toFixed(2), inWater: M.collision.isInWater(p.x, p.z) };
      }, { postX: copingWalkSetup.postX, postZ: copingWalkSetup.postZ, lx: copingWalkSetup.lx, lz: copingWalkSetup.lz });
      copingWalkResult = {
        found: true,
        startY: copingWalkSetup.startY,
        copingY: copingWalkSetup.copingY,
        maxY: +maxY.toFixed(2),
        endY: endPos.y,
        signedLandward: endPos.signedLandward,
        everInWater: everInWater || endPos.inWater,
        steppedUp: maxY >= copingWalkSetup.copingY - 0.08,
        stoppedLandward: endPos.signedLandward > -0.15 && !everInWater && !endPos.inWater,
      };
    }

    // R6: Image 2 live KeyW walk + Space jump/mantle against Monorail station land footing (blocked on side, lands ON TOP or stays outside, NEVER inside at ground Y)
    let footingLiveResult = { found: false };
    if (probes.monorailFootingCheck && probes.monorailFootingCheck.found) {
      const f = probes.monorailFootingCheck;
      const startSetup = await page.evaluate((fc) => {
        const M = window.__MAP_STUDIO__;
        // Place player 1.6m outside along +along axis facing -along directly into the footing (pass ground refY so we never hit the overhead station deck!)
        const sx = fc.fx + fc.alongX * (fc.halfZ + 1.6);
        const sz = fc.fz + fc.alongZ * (fc.halfZ + 1.6);
        const groundRefY = fc.topY - 0.65;
        const sampled = M.collision.sampleWalkableY(sx, sz, groundRefY);
        const sy = sampled && Math.abs(sampled.y - groundRefY) < 2.0 ? sampled.y : groundRefY;
        const yaw = Math.atan2(-fc.alongX, -fc.alongZ);
        M.setPlayMode?.(true);
        M.obstacleGrid.warmAround(fc.fx, fc.fz, 120);
        M.player.teleport(sx, sz, sy, { yaw, exact: true, silent: true });
        return { sx, sz, sy: +sy.toFixed(2) };
      }, f);
      // Phase 1: Walk straight into footing with KeyW (must NOT clip inside!)
      await settleCameraOnPlayer(page);
      await page.keyboard.down('KeyW');
      let walkClippedInside = false;
      for (let i = 0; i < 10; i++) {
        await page.waitForTimeout(90);
        const st = await page.evaluate((fc) => {
          const p = window.__MAP_STUDIO__.player.position;
          const dx = p.x - fc.fx, dz = p.z - fc.fz;
          const lx = dx * fc.outX + dz * fc.outZ;
          const lz = dx * fc.alongX + dz * fc.alongZ;
          const inside2D = Math.abs(lx) < fc.halfX - 0.15 && Math.abs(lz) < fc.halfZ - 0.15;
          return { y: p.y, lx, lz, insideAtGround: inside2D && p.y < fc.topY - 0.18 };
        }, f);
        if (st.insideAtGround) walkClippedInside = true;
      }
      // Phase 2: Press Space while holding KeyW to jump/mantle onto footing
      await page.keyboard.press('Space');
      let jumpClippedInside = false;
      let maxJumpY = -Infinity;
      for (let i = 0; i < 14; i++) {
        await page.waitForTimeout(100);
        const st = await page.evaluate((fc) => {
          const p = window.__MAP_STUDIO__.player.position;
          const dx = p.x - fc.fx, dz = p.z - fc.fz;
          const lx = dx * fc.outX + dz * fc.outZ;
          const lz = dx * fc.alongX + dz * fc.alongZ;
          const inside2D = Math.abs(lx) < fc.halfX - 0.15 && Math.abs(lz) < fc.halfZ - 0.15;
          return { y: p.y, insideAtGround: inside2D && p.y < fc.topY - 0.18 };
        }, f);
        if (st.y > maxJumpY) maxJumpY = st.y;
        if (st.insideAtGround) jumpClippedInside = true;
      }
      await page.keyboard.up('KeyW');
      await page.waitForTimeout(250);
      const afterJump = await page.evaluate((fc) => {
        const p = window.__MAP_STUDIO__.player.position;
        const dx = p.x - fc.fx, dz = p.z - fc.fz;
        const lx = dx * fc.outX + dz * fc.outZ;
        const lz = dx * fc.alongX + dz * fc.alongZ;
        const inside2D = Math.abs(lx) < fc.halfX - 0.15 && Math.abs(lz) < fc.halfZ - 0.15;
        return {
          y: +p.y.toFixed(2),
          lx: +lx.toFixed(2),
          lz: +lz.toFixed(2),
          inside2D,
          insideAtGround: inside2D && p.y < fc.topY - 0.18,
          onTop: inside2D && Math.abs(p.y - fc.topY) <= 0.18,
        };
      }, f);
      footingLiveResult = {
        found: true,
        startY: startSetup.sy,
        topY: f.topY,
        maxJumpY: +maxJumpY.toFixed(2),
        endY: afterJump.y,
        walkClippedInside,
        jumpClippedInside: jumpClippedInside || afterJump.insideAtGround,
        endedOnTop: afterJump.onTop,
        endedOutside: !afterJump.inside2D,
      };
    }

    // R7: Stage A — All 6 new motorcycles spawn/enter cleanly with valid dims, riderPose, and zero NaN
    const MOTO_IDS = ['supercub', 'vespa', 'cb400', 'fatboy', 'ninjah2', 'kaneda'];
    const motoCatalogCheck = await page.evaluate(async (ids) => {
      const M = window.__MAP_STUDIO__;
      M.setPlayMode?.(true);
      M.player.dismount?.({ silent: true });
      M.player.recallAllVehicles?.({ silent: true });
      M.player.teleport(-470, 452, null, { yaw: 0, exact: false, silent: true });
      const results = [];
      for (const id of ids) {
        const entered = M.player.enterVehicle(id);
        await new Promise((r) => setTimeout(r, 90));
        const activeId = M.player.getActiveTwoWheelerId?.() || M.player.activeBikeId;
        const bs = M.player.bikeState || {};
        const cs = M.player.getCrashState?.() || {};
        const src = M.player.getVehiclePreviewSource?.(id);
        const finitePos = Number.isFinite(bs.x) && Number.isFinite(bs.y) && Number.isFinite(bs.z) && Number.isFinite(bs.heading);
        results.push({
          id,
          entered: Boolean(entered),
          activeId,
          mode: M.player.mode,
          deployed: Boolean(bs.deployed),
          finitePos,
          hasSrc: Boolean(src),
          riderTorsoPitch: Number.isFinite(cs.riderTorsoPitch) ? +cs.riderTorsoPitch.toFixed(2) : null,
          riderSpinePitch: Number.isFinite(cs.riderSpinePitch) ? +cs.riderSpinePitch.toFixed(2) : null,
        });
      }
      M.player.dismount?.({ silent: true });
      M.player.recallAllVehicles?.({ silent: true });
      return results;
    }, MOTO_IDS);

    // R8: Stage A — Parked motorcycles (ninjah2 & kaneda) register Dynamic OBB and block real KeyW walking
    const motoParkSetup = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.setPlayMode?.(true);
      M.player.teleport(-470, 452, null, { yaw: 0, exact: false, silent: true });
      M.player.enterVehicle('ninjah2');
      await new Promise((r) => setTimeout(r, 120));
      M.player.dismount({ silent: true });
      await new Promise((r) => setTimeout(r, 120));
      const b = { x: M.player.bikeState.x, y: M.player.bikeState.y, z: M.player.bikeState.z, heading: M.player.bikeState.heading };
      // Stand 2.3m behind bike center facing +Z straight into ninjah2
      M.player.teleport(b.x, b.z - 2.3, b.y, { yaw: 0, exact: true, silent: true });
      const rmCenter = M.collision.resolveMove(b.x, b.y, b.z - 2.3, b.x, b.z, 0.32, 0.55);
      return { bike: b, rmBlocked: Boolean(rmCenter.blocked) };
    });
    await startTrace(page, { vehicle: 'bike' });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    let minMotoDist = Infinity;
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(90);
      const p = await page.evaluate(() => ({
        x: window.__MAP_STUDIO__.player.position.x,
        z: window.__MAP_STUDIO__.player.position.z,
      }));
      const d = Math.hypot(p.x - motoParkSetup.bike.x, p.z - motoParkSetup.bike.z);
      if (d < minMotoDist) minMotoDist = d;
    }
    await page.keyboard.up('KeyW');

    const bikeInView = await page.evaluate(() => {
      const player = window.__MAP_STUDIO__.player;
      return player.bike?.group?.visible === true && player.view === 'third';
    });
    record('runtime', 'Parked motorcycle remains visible from the front edge of its collision body', bikeInView);
    const motoTrace = await endTrace(page, 'parked-bike', motoParkSetup.rmBlocked && minMotoDist >= 0.45, { motoParkSetup, minMotoDist });
    const grounded = (trace) => Boolean(trace.frames.length) && trace.frames.every(frame =>
      frame.vehicle[4] && !frame.lifting && frame.mode === 'foot' && Math.abs(frame.position[1] - frame.vehicle[1]) < 1
    );
    record('runtime', 'Ground parking checks keep the vehicles deployed and the player at road height',
      grounded(carTrace) && grounded(motoTrace), 'carFrames=' + carTrace.frames.length + ' bikeFrames=' + motoTrace.frames.length);
    const kanedaObbCheck = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.player.teleport(-470, 452, null, { yaw: 0, exact: false, silent: true });
      M.player.enterVehicle('kaneda');
      await new Promise((r) => setTimeout(r, 120));
      M.player.dismount({ silent: true });
      await new Promise((r) => setTimeout(r, 120));
      const b = M.player.bikeState;
      const hx = Math.sin(b.heading), hz = Math.cos(b.heading);
      // Probe center, front (+0.95m), and rear (-0.95m) of 2.46m Kaneda hull
      const rmCenter = M.collision.resolveMove(b.x + hz * 1.8, b.y, b.z - hx * 1.8, b.x, b.z, 0.32, 0.55);
      const rmFront = M.collision.resolveMove(b.x + hx * 0.95 + hz * 1.8, b.y, b.z + hz * 0.95 - hx * 1.8, b.x + hx * 0.95, b.z + hz * 0.95, 0.32, 0.55);
      const rmRear = M.collision.resolveMove(b.x - hx * 0.95 + hz * 1.8, b.y, b.z - hz * 0.95 - hx * 1.8, b.x - hx * 0.95, b.z - hz * 0.95, 0.32, 0.55);
      M.player.recallAllVehicles?.({ silent: true });
      return { center: Boolean(rmCenter.blocked), front: Boolean(rmFront.blocked), rear: Boolean(rmRear.blocked) };
    });

    // R9: Stage A — Riding a motorcycle (ninjah2) moves smoothly, leans without NaN, and stops solidly at Wenhui Bridge barrier
    const motoRideSetup = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.obstacleGrid.warmAround(172.0, 517, 130);
      const deckY = M.collision.sampleWalkableY(172.0, 517, 5.7)?.y ?? 5.73;
      M.setPlayMode?.(true);
      M.player.teleport(171.5, 517, deckY, { yaw: Math.PI / 2, exact: true, silent: true });
      M.player.enterVehicle('ninjah2');
      await new Promise((r) => setTimeout(r, 120));
      M.player.bikeState.x = 171.5;
      M.player.bikeState.y = deckY;
      M.player.bikeState.z = 517;
      M.player.bikeState.heading = Math.PI / 2;
      M.player.bikeState.speed = 0;
      return { startX: 171.5, deckY };
    });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(350);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(250);
    await page.keyboard.up('KeyD');
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(250);
    await page.keyboard.up('KeyA');
    await page.waitForTimeout(750);
    await page.keyboard.up('KeyW');
    const motoRideAfter = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const b = M.player.bikeState;
      const out = {
        x: b.x,
        y: b.y,
        z: b.z,
        lean: b.lean,
        finite: Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z) && Number.isFinite(b.lean ?? 0),
      };
      M.player.dismount({ silent: true });
      M.player.recallAllVehicles?.({ silent: true });
      return out;
    });

    // R10: Stage A — Garage UI「两轮摩托」tab shows all 6 motorcycles & renders 3D studio thumbnails with 0 errors
    const garageMotoCheck = await page.evaluate(async (ids) => {
      const M = window.__MAP_STUDIO__;
      M.garageMenu?.open?.();
      await new Promise((r) => setTimeout(r, 200));
      const motoTab = document.querySelector('#lz-garage [data-gx-cat="moto"]');
      if (motoTab) motoTab.click();
      // Wait up to 2.5s for static .webp or offscreen 3D thumbnails to finish loading
      const isThumbLoaded = (img) => {
        if (!img) return false;
        const src = (img.getAttribute('src') || '').trim();
        if (!src) return false;
        const validSrc = src.startsWith('data:image/')
          ? src.length > 200
          : /\.(webp|png|jpe?g|avif)(\?|$)/i.test(src) || /^(\/|https?:\/\/|blob:)/i.test(src);
        return Boolean(validSrc && img.complete && img.naturalWidth > 0);
      };
      let allLoaded = false;
      for (let t = 0; t < 25; t++) {
        await new Promise((r) => setTimeout(r, 100));
        const loadedCount = ids.filter((id) => {
          const img = document.querySelector(`#lz-garage [data-gx-card="${id}"] img[src]`);
          return isThumbLoaded(img);
        }).length;
        if (loadedCount === ids.length) {
          allLoaded = true;
          break;
        }
      }
      const cards = ids.map((id) => {
        const card = document.querySelector(`#lz-garage [data-gx-card="${id}"]`);
        const img = card?.querySelector('img[src]');
        return {
          id,
          present: Boolean(card),
          hasThumb: isThumbLoaded(img),
          src: img?.getAttribute('src')?.slice(0, 64) || '',
          naturalWidth: img?.naturalWidth || 0,
        };
      });
      // 快速连续切车后，展台必须真的画出车型，且不能把异步像素缓冲留在共享上下文上。
      const canvas = document.querySelector('#lz-garage .lz-live-studio-canvas');
      const ctx = canvas?.getContext('2d');
      const gl = M.engine.renderer.getContext();
      let preview = false;
      if (ctx) {
        for (const id of ids.slice(0, 3)) {
          document.querySelector(`#lz-garage [data-gx-card="${id}"]`)?.click();
        }
        for (let attempt = 0; attempt < 20 && !preview; attempt++) {
          await new Promise(r => setTimeout(r, 100));
          if (!canvas.width || !canvas.height) continue;
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let min = 255, max = 0;
          for (let i = 0; i < pixels.length; i += 68) {
            min = Math.min(min, pixels[i]);
            max = Math.max(max, pixels[i]);
          }
          preview = max - min > 64;
        }
      }
      const packReleased = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) === null;
      return { hasMotoTab: Boolean(motoTab), allLoaded, cards, preview, packReleased };
    }, MOTO_IDS);

    if (SCREENSHOTS_DIR) {
      await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
      const garageShotPath = path.join(SCREENSHOTS_DIR, 'verify_moto_garage_ui.png');
      await page.screenshot({ path: garageShotPath });
      console.log(`  [SHOT] ${garageShotPath}`);
    }
    await page.evaluate(() => window.__MAP_STUDIO__.garageMenu?.close?.());

    const approach = await checkBikeApproach(page);
    record('runtime', 'Ninebot clears a tight parking space in reverse and hits the first wall at variable frame rates',
      approach.ok, JSON.stringify(approach));

    // R11: Stage B — Low-speed bump immunity (< 3.5 m/s into solid barrier MUST NOT trigger crash-launch)
    const runLowSpeedBump = async (bikeId) => {
      const before = await page.evaluate(async (id) => {
        const M = window.__MAP_STUDIO__;
        M.obstacleGrid.warmAround(172.0, 517, 130);
        const deckY = M.collision.sampleWalkableY(172.0, 517, 5.7)?.y ?? 5.73;
        M.setPlayMode?.(true);
        M.player.dismount?.({ silent: true });
        M.player.teleport(174.6, 517, deckY, { yaw: Math.PI / 2, exact: true, silent: true });
        M.player.enterVehicle(id);
        await new Promise((r) => setTimeout(r, 120));
        M.player.bikeState.x = 174.8;
        M.player.bikeState.y = deckY;
        M.player.bikeState.z = 517;
        M.player.bikeState.heading = Math.PI / 2;
        M.player.bikeState.speed = 1.8;
        return { launchCountBefore: M.player.getCrashState?.().launchCount ?? 0 };
      }, bikeId);
      await settleCameraOnPlayer(page);
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(320);
      await page.keyboard.up('KeyW');
      await page.waitForTimeout(180);
      const after = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        const cs = M.player.getCrashState?.() || {};
        const out = {
          mode: M.player.mode,
          phase: cs.phase ?? null,
          launchCountAfter: cs.launchCount ?? 0,
          bikeTippedOver: Boolean(cs.bikeTippedOver),
        };
        M.player.dismount?.({ silent: true });
        M.player.recallAllVehicles?.({ silent: true });
        return out;
      });
      return {
        id: bikeId,
        stayedRiding: after.mode === 'ride',
        noLaunch: after.phase === null && after.launchCountAfter === before.launchCountBefore && !after.bikeTippedOver,
        ...after,
      };
    };
    const lowBumpNinebot = await runLowSpeedBump('ninebot');
    const lowBumpNinja = await runLowSpeedBump('ninjah2');

    // R12 & R13: Stage B — High-speed head-on crash-launch for ninebot AND ninjah2 (with live action screenshots!)
    const runHighSpeedCrash = async (bikeId, captureShots = false) => {
      // Sunlit flat straightaway on Liujiang Rd / Fengqing Plaza (x=-265, z=433.5 heading north Math.PI straight into solid Fengqing terrace retaining wall at z≈400.3)
      const setup = await page.evaluate(async (id) => {
        const M = window.__MAP_STUDIO__;
        M.setWeather?.('clear', { lock: true });
        M.setTimeHours?.(11.85);
        M.setTimeOfDay?.('day');
        M.setPlayMode?.(true);
        M.obstacleGrid.warmAround(-265, 415, 140);
        const startX = -265.0;
        const startZ = id === 'ninebot' ? 419.5 : 433.5;
        const startY = M.collision.sampleWalkableY(startX, startZ, -2.0)?.y ?? M.mapCtx.sampleHeight(startX, startZ);
        M.player.dismount?.({ silent: true });
        M.player.recallAllVehicles?.({ silent: true });
        M.player.teleport(startX, startZ, startY, { yaw: Math.PI, exact: true, silent: true });
        M.player.enterVehicle(id);
        await new Promise((r) => setTimeout(r, 120));
        // 等真实动态行人和车辆让出跑道，超时仍执行原来的一次加速，保留干扰物诊断。
        const lane = () => {
          const s = M.collision.getDebugSnapshot(startX, 417, 24);
          return [...s.dynamicCircles, ...s.dynamicOBBs].filter(o =>
            o.id !== 'player-bike' && o.yMax > startY && o.yMin < startY + 1.55 &&
            Math.abs(o.cx - startX) < 1.6 + (o.r ?? o.halfW) &&
            o.cz >= 400 && o.cz <= startZ + 1
          ).map(o => o.id);
        };
        const limit = performance.now() + 3200;
        while (lane().length && performance.now() < limit) await new Promise(r => setTimeout(r, 80));
        M.player.bikeState.x = startX;
        M.player.bikeState.y = startY;
        M.player.bikeState.z = startZ;
        M.player.bikeState.heading = Math.PI; // Pure north (-Z) straight into solid terrace wall
        M.player.bikeState.speed = 0;
        return {
          startX, startY, startZ, lane: lane(),
          threshold: M.player.getHandling(id).maxSpeed * 0.72,
          launchCountBefore: M.player.getCrashState?.().launchCount ?? 0,
        };
      }, bikeId);

      // Accelerate hard with real KeyW + ShiftLeft until crash-launch triggers (up to 3.4s)
      await page.keyboard.down('ShiftLeft');
      await settleCameraOnPlayer(page);
      await page.keyboard.down('KeyW');
      const seenPhases = new Set();
      let triggered = false;
      let capturedAir = false;
      let capturedDizzy = false;
      let peakY = -Infinity;
      let maxLaunchSpeed = 0;
      let impact = null;
      let headingSeen = false;
      const nearby = new Set();

      for (let i = 0; i < 65; i++) {
        await page.waitForTimeout(55);
        const st = await page.evaluate(() => {
          const M = window.__MAP_STUDIO__;
          const cs = M.player.getCrashState?.() || {};
          const p = M.player.position;
          const b = M.player.bikeState || {};
          return {
            mode: M.player.mode,
            phase: cs.phase ?? null,
            launchCount: cs.launchCount ?? 0,
            speed: b.speed, npcHeading: M.npcSystem.getStats().playerHeading,
            nearby: M.collision.getDebugSnapshot(b.x, b.z, 4).dynamicCircles
              .filter(o => Math.hypot(b.x - o.cx, b.z - o.cz) < 1.8 && o.yMax > b.y && o.yMin < b.y + 1.55)
              .map(o => o.id),
            lastLaunchSpeed: cs.lastLaunchSpeed ?? 0,
            bikeTippedOver: Boolean(cs.bikeTippedOver),
            px: p.x, py: p.y, pz: p.z,
            bx: b.x, by: b.y, bz: b.z,
          };
        });
        if (st.phase) {
          seenPhases.add(st.phase);
          if (st.py > peakY) peakY = st.py;
        }
        for (const id of st.nearby) nearby.add(id);
        if (st.mode === 'ride' && st.speed > 2 && Math.cos(st.npcHeading) < -0.99) headingSeen = true;
        if (st.launchCount > setup.launchCountBefore) {
          impact = { x: st.bx, z: st.bz };
          triggered = true;
          maxLaunchSpeed = st.lastLaunchSpeed;
          await page.keyboard.up('KeyW');
          await page.keyboard.up('ShiftLeft');
          break;
        }
      }
      await page.keyboard.up('KeyW');
      await page.keyboard.up('ShiftLeft');

      // Watch recovery phases ('air' -> 'slide' -> 'getup' -> null) up to 3.5s
      let recovered = false;
      let tippedSeen = false;
      let airTicks = 0;
      for (let i = 0; i < 65; i++) {
        await page.waitForTimeout(55);
        const st = await page.evaluate(() => {
          const M = window.__MAP_STUDIO__;
          const cs = M.player.getCrashState?.() || {};
          const p = M.player.position;
          const b = M.player.bikeState || {};
          return {
            mode: M.player.mode,
            phase: cs.phase ?? null,
            bikeTippedOver: Boolean(cs.bikeTippedOver),
            px: p.x, py: p.y, pz: p.z,
            bx: b.x, by: b.y, bz: b.z,
          };
        });
        if (st.phase) {
          seenPhases.add(st.phase);
          if (st.py > peakY) peakY = st.py;
        }
        if (st.bikeTippedOver) tippedSeen = true;
        if (st.phase === 'air') {
          airTicks++;
          if (captureShots && SCREENSHOTS_DIR && !capturedAir && (airTicks >= 2 || st.py > setup.startY + 0.85)) {
            capturedAir = true;
            await page.evaluate(({ px, py, pz, bx, by, bz }) => {
              const M = window.__MAP_STUDIO__;
              M.setPlayMode?.(false);
              const pg = M.engine.scene.getObjectByName('Player');
              if (pg) pg.visible = true;
              const cx = (px + bx) * 0.5;
              const cz = (pz + bz) * 0.5;
              const span = Math.hypot(px - bx, pz - bz);
              const dist = Math.max(4.4, Math.min(8.5, span * 0.85 + 3.2));
              M.setCamera([cx + dist * 0.78, Math.max(py, by) + 1.5, cz + dist * 0.72], [cx, (py + by) * 0.5 + 0.45, cz]);
              M.engine.renderOnce();
            }, st);
            const airPath = path.join(SCREENSHOTS_DIR, 'verify_crash_midair.png');
            await page.screenshot({ path: airPath });
            console.log(`  [SHOT] ${airPath}`);
            await page.evaluate(() => window.__MAP_STUDIO__.setPlayMode?.(true));
          }
        }
        if (captureShots && SCREENSHOTS_DIR && st.phase === 'slide' && !capturedDizzy) {
          capturedDizzy = true;
          await page.evaluate(({ px, py, pz, bx, by, bz }) => {
            const M = window.__MAP_STUDIO__;
            M.setPlayMode?.(false);
            const pg = M.engine.scene.getObjectByName('Player');
            if (pg) pg.visible = true;
            const cx = (px + bx) * 0.5;
            const cz = (pz + bz) * 0.5;
            const span = Math.hypot(px - bx, pz - bz);
            const dist = Math.max(4.0, Math.min(8.5, span * 0.82 + 2.8));
            M.setCamera([cx + dist * 0.78, py + 2.0, cz + dist * 0.72], [cx, py + 0.55, cz]);
            M.engine.renderOnce();
          }, st);
          const dizzyPath = path.join(SCREENSHOTS_DIR, 'verify_crash_dizzy.png');
          await page.screenshot({ path: dizzyPath });
          console.log(`  [SHOT] ${dizzyPath}`);
          await page.evaluate(() => window.__MAP_STUDIO__.setPlayMode?.(true));
        }
        if (triggered && st.phase === null && st.mode === 'foot') {
          recovered = true;
          break;
        }
      }

      // Check post-crash safety: finite coords, not inside any building, not in water, tipped bike OBB still blocks
      const postSafety = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        const p = M.player.position;
        const b = M.player.bikeState;
        const csBefore = M.player.getCrashState?.() || {};
        const finite = Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z);
        const insideBuilding = M.collision.isPointInsideAnyBuilding(p.x, p.z, 0.25);
        const inWater = M.collision.isInWater(p.x, p.z);
        const stuckInWall = M.obstacleGrid.blockedAt(p.x, p.z, 0.28, p.y + 0.35, p.y + 1.65);
        const hx = Math.sin(b.heading), hz = Math.cos(b.heading);
        const rmTippedBike = M.collision.resolveMove(b.x + hz * 1.8, b.y, b.z - hx * 1.8, b.x, b.z, 0.32, 0.55);
        // Position player cleanly 1.35m beside the tipped bike (outside OBB) facing it so KeyE triggers 2-step pick-up
        const standX = b.x - hz * 1.35;
        const standZ = b.z + hx * 1.35;
        const standY = M.collision.sampleWalkableY(standX, standZ, b.y)?.y ?? b.y;
        M.setPlayMode?.(true);
        M.player.teleport(standX, standZ, standY, { yaw: Math.atan2(b.x - standX, b.z - standZ), exact: true, silent: true });
        return {
          finite,
          insideBuilding,
          inWater,
          stuckInWall,
          tippedBeforeRemount: Boolean(csBefore.bikeTippedOver),
          tippedObbBlocked: Boolean(rmTippedBike.blocked),
          bx: b.x, by: b.y, bz: b.z,
        };
      });

      // Step 1 of 2-step pick-up: First real KeyE MUST start pickupBike (staying in 'foot', NEVER skipping straight to 'ride'!)
      await page.waitForTimeout(160);
      await page.keyboard.press('KeyE');
      let pickupStarted = false;
      let skippedToRideDuringPickup = false;
      let pickupCompleted = false;
      let maxPickupProgress = 0;
      let capturedPickup = false;
      for (let i = 0; i < 36; i++) {
        await page.waitForTimeout(55);
        const pst = await page.evaluate(() => {
          const M = window.__MAP_STUDIO__;
          const cs = M.player.getCrashState?.() || {};
          const p = M.player.position;
          const b = M.player.bikeState || {};
          return {
            mode: M.player.mode,
            pickingUp: Boolean(cs.pickingUp),
            pickupProgress: cs.pickupProgress ?? 0,
            bikeTippedOver: Boolean(cs.bikeTippedOver),
            px: p.x, py: p.y, pz: p.z,
            bx: b.x, by: b.y, bz: b.z,
          };
        });
        if (pst.pickingUp) {
          pickupStarted = true;
          if (pst.pickupProgress > maxPickupProgress) maxPickupProgress = pst.pickupProgress;
          if (pst.mode !== 'foot') skippedToRideDuringPickup = true;
          if (captureShots && SCREENSHOTS_DIR && !capturedPickup && pst.pickupProgress >= 0.25 && pst.pickupProgress <= 0.72) {
            capturedPickup = true;
            await page.evaluate(({ px, py, pz, bx, by, bz }) => {
              const M = window.__MAP_STUDIO__;
              M.setPlayMode?.(false);
              const pg = M.engine.scene.getObjectByName('Player');
              if (pg) pg.visible = true;
              const cx = (px + bx) * 0.5;
              const cz = (pz + bz) * 0.5;
              M.setCamera([cx + 2.65, by + 1.35, cz + 2.55], [cx, by + 0.65, cz]);
              M.engine.renderOnce();
            }, pst);
            const pickPath = path.join(SCREENSHOTS_DIR, 'verify_crash_pickup.png');
            await page.screenshot({ path: pickPath });
            console.log(`  [SHOT] ${pickPath}`);
            await page.evaluate(() => window.__MAP_STUDIO__.setPlayMode?.(true));
          }
        }
        if (pickupStarted && !pst.pickingUp && !pst.bikeTippedOver && pst.mode === 'foot') {
          pickupCompleted = true;
          break;
        }
      }

      // Step 2 of 2-step pick-up: Second real KeyE mounts the now-upright bike into 'ride'
      await page.waitForTimeout(160);
      await page.keyboard.press('KeyE');
      await page.waitForTimeout(260);
      const afterSecondE = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        const cs = M.player.getCrashState?.() || {};
        const remounted = M.player.mode === 'ride' && !cs.bikeTippedOver;
        M.player.dismount?.({ silent: true });
        M.player.recallAllVehicles?.({ silent: true });
        return { remounted, modeAfterSecondE: M.player.mode, tippedAfterSecondE: Boolean(cs.bikeTippedOver) };
      });

      return {
        id: bikeId,
        triggered,
        impact, headingSeen, lane: setup.lane, nearby: [...nearby],
        firstWall: Boolean(impact && impact.z > 401 && impact.z < 402.1 &&
          Math.abs(impact.x - setup.startX) < 0.35 && maxLaunchSpeed >= setup.threshold),
        recovered,
        tippedSeen,
        phases: [...seenPhases],
        maxLaunchSpeed: +maxLaunchSpeed.toFixed(1),
        peakDeltaY: Number.isFinite(peakY) ? +(peakY - setup.startY).toFixed(2) : 0,
        capturedAir,
        capturedDizzy,
        capturedPickup,
        pickupStarted,
        pickupCompleted,
        skippedToRideDuringPickup,
        maxPickupProgress: +maxPickupProgress.toFixed(2),
        ...postSafety,
        ...afterSecondE,
      };
    };

    const crashNinebot = await runHighSpeedCrash('ninebot', false);
    // Let the 2.5s crash immunity cooldown expire cleanly before testing ninjah2
    await page.waitForTimeout(2650);
    const crashNinja = await runHighSpeedCrash('ninjah2', true);

    const ninjaCatalogEntry = motoCatalogCheck.find((m) => m.id === 'ninjah2');

    // Record live runtime assertions
    record('runtime', 'Zero uncaught JS pageerrors, console.error, WebGL shader errors & asset 404s', pageErrors.length === 0 && consoleErrors.length === 0 && webglErrors.length === 0 && badResponses.length === 0, `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length} webglErrors=${webglErrors.length} bad404=${badResponses.length} ${pageErrors[0] || consoleErrors[0] || webglErrors[0] || badResponses[0] || ''}`);
    record(
      'runtime',
      'Stage A: Ninja H2 rider deep MotoGP racing tuck (riderTorsoPitch >= 0.75 rad)',
      Boolean(ninjaCatalogEntry && ninjaCatalogEntry.riderTorsoPitch >= 0.75 && ninjaCatalogEntry.riderSpinePitch >= 0.75),
      JSON.stringify({ torsoPitch: ninjaCatalogEntry?.riderTorsoPitch, spinePitch: ninjaCatalogEntry?.riderSpinePitch })
    );
    record(
      'runtime',
      'Stage B: Low-speed bump immunity (ninebot & ninjah2 < 3.5 m/s stay seated, 0 false launches)',
      lowBumpNinebot.stayedRiding && lowBumpNinebot.noLaunch && lowBumpNinja.stayedRiding && lowBumpNinja.noLaunch,
      `ninebot=${JSON.stringify(lowBumpNinebot)} ninjah2=${JSON.stringify(lowBumpNinja)}`
    );
    record(
      'runtime',
      'Stage B: High-speed ninebot crash-launch, tipped OBB & 2-step KeyE pick-up then mount',
      crashNinebot.triggered && crashNinebot.headingSeen && crashNinebot.firstWall && crashNinebot.recovered && crashNinebot.finite && !crashNinebot.insideBuilding && !crashNinebot.inWater && !crashNinebot.stuckInWall && crashNinebot.tippedBeforeRemount && crashNinebot.tippedObbBlocked && crashNinebot.pickupStarted && crashNinebot.pickupCompleted && !crashNinebot.skippedToRideDuringPickup && crashNinebot.remounted,
      JSON.stringify(crashNinebot)
    );
    record(
      'runtime',
      'Stage B: High-speed ninjah2 crash-launch, tipped OBB & 2-step KeyE pick-up then mount',
      crashNinja.triggered && crashNinja.headingSeen && crashNinja.firstWall && crashNinja.recovered && crashNinja.finite && !crashNinja.insideBuilding && !crashNinja.inWater && !crashNinja.stuckInWall && crashNinja.tippedBeforeRemount && crashNinja.tippedObbBlocked && crashNinja.pickupStarted && crashNinja.pickupCompleted && !crashNinja.skippedToRideDuringPickup && crashNinja.remounted,
      JSON.stringify(crashNinja)
    );
    record(
      'runtime',
      'Stage A: All 6 motorcycles spawn/enter cleanly with valid state & 0 NaN',
      motoCatalogCheck.length === 6 && motoCatalogCheck.every((m) => m.entered && m.activeId === m.id && m.mode === 'ride' && m.deployed && m.finitePos && m.hasSrc),
      JSON.stringify(motoCatalogCheck.map((m) => `${m.id}:${m.activeId === m.id && m.finitePos ? 'ok' : 'FAIL'}`))
    );
    record(
      'runtime',
      'Stage A: Parked motorcycles (ninjah2 & kaneda) Dynamic OBB block real KeyW walking',
      motoParkSetup.rmBlocked && minMotoDist >= 0.45 && kanedaObbCheck.center && kanedaObbCheck.front && kanedaObbCheck.rear,
      `ninjah2(rm=${motoParkSetup.rmBlocked}, minDist=${minMotoDist.toFixed(2)}m) kaneda=${JSON.stringify(kanedaObbCheck)}`
    );
    record(
      'runtime',
      'Stage A: Riding ninjah2 moves/steers cleanly (0 NaN) & stops solidly at Wenhui Bridge barrier',
      motoRideAfter.finite && motoRideAfter.x > motoRideSetup.startX + 0.5 && motoRideAfter.x < 176.8 && Math.abs(motoRideAfter.y - motoRideSetup.deckY) < 1.5,
      `startX=${motoRideSetup.startX} -> endX=${motoRideAfter.x.toFixed(2)}, endY=${motoRideAfter.y.toFixed(2)}, finite=${motoRideAfter.finite}`
    );
    record(
      'runtime',
      'Stage A: Garage UI「两轮摩托」tab lists all 6 motorcycles with rendered 3D studio thumbnails',
      garageMotoCheck.hasMotoTab && garageMotoCheck.cards.every((c) => c.present && c.hasThumb),
      JSON.stringify(garageMotoCheck.cards.map((c) => `${c.id}:${c.present}/${c.hasThumb}`))
    );
    record(
      'runtime',
      'Garage live preview renders after rapid selection and restores the shared pixel pack buffer',
      garageMotoCheck.preview && garageMotoCheck.packReleased,
      JSON.stringify({ preview: garageMotoCheck.preview, packReleased: garageMotoCheck.packReleased })
    );
    record('runtime', 'RoadNetworkLayer guardrails solid', probes.roadGuardrailPosts.found && (probes.roadGuardrailPosts.blocked || probes.roadGuardrailPosts.blockedExact), JSON.stringify(probes.roadGuardrailPosts));
    record('runtime', 'TerrainAndRiverLayer embankment posts solid', probes.embankmentPosts.found && (probes.embankmentPosts.blocked || probes.embankmentPosts.blockedExact), JSON.stringify(probes.embankmentPosts));
    record('runtime', 'Image 1: EmbankmentCopingCap walkable step-up & handrail blocks river (probe + live KeyW)', probes.embankmentCopingCheck.found && probes.embankmentCopingCheck.railStillSolid && copingWalkResult.found && copingWalkResult.steppedUp && copingWalkResult.stoppedLandward, JSON.stringify({ probe: probes.embankmentCopingCheck, live: copingWalkResult, setup: copingWalkSetup }));
    record('runtime', 'Image 2: Monorail station pier footing & track pier bases block side walk & land cleanly on top (probe + live KeyW/Space)', probes.monorailFootingCheck.found && probes.monorailFootingCheck.sideBlocked && probes.monorailFootingCheck.landsOnTop && probes.monorailTrackBaseCheck.found && probes.monorailTrackBaseCheck.sideBlocked && probes.monorailTrackBaseCheck.landsOnTop && footingLiveResult.found && !footingLiveResult.walkClippedInside && !footingLiveResult.jumpClippedInside, JSON.stringify({ station: probes.monorailFootingCheck, trackBase: probes.monorailTrackBaseCheck, live: footingLiveResult }));
    record('runtime', 'Images 3/4: RoadEmbankmentWalls skipAnimeOutline=true while keeping obstacle=true & obstacleGrid solid', probes.roadEmbankmentOutlineCheck.total > 0 && probes.roadEmbankmentOutlineCheck.skipOutline === probes.roadEmbankmentOutlineCheck.total && probes.roadEmbankmentOutlineCheck.obstacle === probes.roadEmbankmentOutlineCheck.total && probes.roadEmbankmentOutlineCheck.gridBlocked, JSON.stringify(probes.roadEmbankmentOutlineCheck));
    record('runtime', 'Image 5: AnimeOutlinePass water beds present, skipped cleanly with 0 WebGL errors', probes.outlineWaterMeshes.hasRiverBedPlate && probes.outlineWaterMeshes.hasInlandPonds && webglErrors.length === 0, JSON.stringify(probes.outlineWaterMeshes));
    record('runtime', 'BauhiniaBlossomLayer / RiverTreeTrunks solid', (probes.riverTreeTrunks.found && (probes.riverTreeTrunks.blocked || probes.riverTreeTrunks.blockedExact)) || (probes.bauhiniaTrunks.found && probes.bauhiniaTrunks.blocked), `river=${probes.riverTreeTrunks.blocked}/${probes.riverTreeTrunks.blockedExact} bauhinia=${probes.bauhiniaTrunks.blocked}`);
    record('runtime', 'Streamed Hero Corner (-199, 462) plain meshes solid', probes.streamedHeroCorner.gridHitsInShop > 0 || probes.streamedHeroCorner.namedWallBlocked, `plainMeshes=${probes.streamedHeroCorner.plainMeshes} gridHits=${probes.streamedHeroCorner.gridHitsInShop}`);
    record('runtime', 'UrbanDistrictsLayer canopy/structural meshes fixed', probes.urbanLayerStats.canopyTrue > 0 || probes.urbanLayerStats.obsTrue > probes.urbanLayerStats.obsFalse, `obsTrue=${probes.urbanLayerStats.obsTrue}/${probes.urbanLayerStats.total} canopyTrue=${probes.urbanLayerStats.canopyTrue} canopyFalse=${probes.urbanLayerStats.canopyFalse}`);
    record('runtime', 'Residential compound walls aligned (minimal WorldCollision-only air walls)', probes.residentialDivergence.wcOnly <= 4, `both=${probes.residentialDivergence.bothHit} wcOnlyAirWalls=${probes.residentialDivergence.wcOnly} obsOnly=${probes.residentialDivergence.obsOnly}`);
    record('runtime', 'LongchengCampus 122.7m north diagonal wall solid inside chunk (1,-3)', probes.longchengNorthWall.obsBlocked >= probes.longchengNorthWall.total - 1, `${probes.longchengNorthWall.obsBlocked}/${probes.longchengNorthWall.total} blocked`);
    record('runtime', 'Sky Monorail station ground piers solid', probes.monorailPiers.pierMeshesObsTrue > 0 && probes.monorailPiers.streetPierBlocked, `pierMeshesObsTrue=${probes.monorailPiers.pierMeshesObsTrue} streetPierBlocked=${probes.monorailPiers.streetPierBlocked}`);
    record('runtime', 'Maanshan Scenic hull/rocks/railings/walls obstacle=true', probes.flags.maanshanScenic.length > 0 && probes.flags.maanshanScenic.every((m) => m.obstacle === true), JSON.stringify(probes.flags.maanshanScenic.map((m) => `${m.name}:${m.obstacle}`)));
    record('runtime', 'Wuxing Food Entrance railings solid', probes.flags.wuxingRail.some((m) => /railSteel|timber|frame/i.test(m.name) && m.obstacle === true), JSON.stringify(probes.flags.wuxingRail.map((m) => `${m.name}:${m.obstacle}`)));
    record('runtime', 'Xilai Release Platform glass fence solid', probes.siteProbes.xilaiGlassFence.hits > 0 && probes.flags.xilaiGlassFence.every((m) => m.obstacle === true), `hits=${probes.siteProbes.xilaiGlassFence.hits}`);
    record('runtime', 'Maanshan Ground Elevator Portal solid', probes.siteProbes.maanshanPortal.hits > 0, `hits=${probes.siteProbes.maanshanPortal.hits}`);
    record('runtime', 'Qingyun Market stalls solid', probes.siteProbes.qingyunStall.hits > 0, `hits=${probes.siteProbes.qingyunStall.hits}`);
    record('runtime', 'LiujiangAerialSites Silver Dome glass solid', probes.siteProbes.silverDomeGlass.hits > 0, `hits=${probes.siteProbes.silverDomeGlass.hits}`);
    record('runtime', 'Wenchang Underpass ramp coping/walls solid', probes.siteProbes.wenchangUnderpassEdge.hits > 0, `hits=${probes.siteProbes.wenchangUnderpassEdge.hits}`);
    record('runtime', 'RiverRush venue/champion fridge solid in idle', probes.siteProbes.riverRushFridge.hits > 0 || probes.siteProbes.riverRushFridge.dynBlocked, `hits=${probes.siteProbes.riverRushFridge.hits} dynBlocked=${probes.siteProbes.riverRushFridge.dynBlocked}`);
    record('runtime', 'Player Apartment 1802 ChampionFridge covered by indoorBounds.obstacles', probes.controls.fridgeCovered, `obstacles=${probes.controls.aptObstacleCount} covered=${probes.controls.fridgeCovered}`);
    record('runtime', 'Positive control: Wenhui Bridge center walkable & rail solid', probes.controls.bridgeCenterType === 'bridge' && !probes.controls.bridgeCenterBlocked && probes.controls.bridgeRailBlocked, JSON.stringify(probes.controls));

    // Optional visual verification screenshots (--screenshots-dir <dir>)
    if (SCREENSHOTS_DIR) {
      await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
      const shotSetup = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        M.setWeather?.('clear', { lock: true });
        M.setTimeHours?.(11.85);
        M.setTimeOfDay?.('day');
        // Find a nice riverfront EmbankmentCopingCap near Fengqing / East bank or fallback to probed coping
        let copingSpot = null;
        const terrainLayer = M.engine.layers.get('TerrainAndRiverLayer');
        const posts = [];
        terrainLayer?.traverse((o) => {
          if (o.isInstancedMesh && /^EmbankmentStonePosts/i.test(o.name || '')) {
            o.updateWorldMatrix(true, false);
            const im = o.matrixWorld.clone();
            const m = o.matrixWorld.clone();
            for (let i = 0; i < o.count; i += 8) {
              o.getMatrixAt(i, im);
              m.multiplyMatrices(o.matrixWorld, im);
              posts.push([m.elements[12], m.elements[14]]);
            }
          }
        });
        // Prefer a post near Binjiang/Wenhui (x in [-300, 120], z in [320, 500]) where river + monorail piers are visible
        const preferred = posts.find(([x, z]) => x > -300 && x < 120 && z > 320 && z < 500) || posts[Math.floor(posts.length / 2)];
        if (preferred) {
          const [px, pz] = preferred;
          for (let a = 0; a < 16; a++) {
            const ang = (a * Math.PI) / 8;
            const ux = Math.cos(ang), uz = Math.sin(ang);
            // Must be landward side of handrail (away from river, opposite side is river)
            if (M.collision.isInWater(px + ux * 1.4, pz + uz * 1.4)) continue;
            if (!M.collision.isInWater(px - ux * 3.0, pz - uz * 3.0)) continue;
            const cx = px + ux * 0.9;
            const cz = pz + uz * 0.9;
            const surf = M.collision.sampleWalkableY(cx, cz);
            if (surf && !surf.inWaterBlocked && /EmbankmentCopingCap/i.test(surf.hitMeshName || '')) {
              copingSpot = { x: cx, y: surf.y, z: cz, postX: px, postZ: pz, lx: ux, lz: uz };
              break;
            }
          }
        }
        // Find a Monorail station land main-bent pier footing
        let footingSpot = null;
        for (const st of M.monorail?.stations?.stationsMeta || []) {
          const f = (st.landFootings || []).find((it) => it && it.halfX >= 2.0);
          if (!f || !st.platformCenter || !st.outward || !st.along) continue;
          const fx = st.platformCenter.x + st.outward.x * f.lx + st.along.x * f.lz;
          const fz = st.platformCenter.z + st.outward.z * f.lx + st.along.z * f.lz;
          footingSpot = {
            x: fx,
            y: f.topY,
            z: fz,
            outX: st.outward.x,
            outZ: st.outward.z,
            fwdX: st.along.x,
            fwdZ: st.along.z,
          };
          break;
        }
        return { copingSpot, footingSpot };
      });

      const captureShot = async (filename, playerPos, playerYaw, camPos, camTarget) => {
        await page.evaluate(({ playerPos, playerYaw, camPos, camTarget }) => {
          const M = window.__MAP_STUDIO__;
          M.setPlayMode?.(false);
          M.player.teleport(playerPos[0], playerPos[2], playerPos[1], { yaw: playerYaw, exact: true, silent: true });
          const playerGroup = M.engine.scene.getObjectByName('Player');
          if (playerGroup) playerGroup.visible = true;
          M.setCamera(camPos, camTarget);
          M.engine.renderOnce();
        }, { playerPos, playerYaw, camPos, camTarget });
        await page.waitForTimeout(350);
        await page.evaluate(() => window.__MAP_STUDIO__.engine.renderOnce());
        const outPath = path.join(SCREENSHOTS_DIR, filename);
        await page.screenshot({ path: outPath });
        console.log(`  [SHOT] ${outPath}`);
      };

      // Shot 1: Image 1 — player standing cleanly ON TOP of landward EmbankmentCopingCap with handrail & smooth river behind
      if (shotSetup.copingSpot) {
        const c = shotSetup.copingSpot;
        const lx = c.lx, lz = c.lz;
        const tx = -lz, tz = lx;
        await captureShot(
          'verify_img1_coping.png',
          [c.x, c.y, c.z],
          Math.atan2(-lx, -lz),
          [c.x + lx * 3.2 + tx * 2.4, c.y + 2.0, c.z + lz * 3.2 + tz * 2.4],
          [c.x - lx * 0.4, c.y + 0.65, c.z - lz * 0.4]
        );
      }

      // Shot 2: Image 2 — player standing cleanly ON TOP of MonorailStationStructuralPiers twin-column beige footing
      if (shotSetup.footingSpot) {
        const f = shotSetup.footingSpot;
        await captureShot(
          'verify_img2_pier_footing.png',
          [f.x, f.y, f.z],
          Math.atan2(f.fwdX, f.fwdZ),
          [f.x + f.fwdX * 4.5 + f.outX * 2.4, f.y + 1.6, f.z + f.fwdZ * 4.5 + f.outZ * 2.4],
          [f.x, f.y + 0.5, f.z]
        );
      }

      // Shot 3: Image 3 — Shuguang Rd (-380, 368) road side looking south across the exact RoadEmbankmentWalls/RoadCurbs3D seam toward the brick plaza
      const shuguangInfo = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        const roadY = M.collision.sampleWalkableY(-380, 368, -2.0)?.y ?? M.mapCtx.sampleHeight(-380, 368);
        // Find open ground-level spot on the south brick plaza (y < 1.5, not on a building roof) facing the (-380, 368) embankment seam
        let plazaSpot = { x: -378, y: roadY - 0.5, z: 377.5 };
        for (const [px, pz] of [[-378, 377.5], [-380, 378.5], [-375, 376.5], [-382, 378.0], [-374, 378.0]]) {
          const s = M.collision.sampleWalkableY(px, pz, roadY - 0.4);
          if (s && !s.inWaterBlocked && s.y < roadY + 0.6 && !M.collision.isPointInsideAnyBuilding(px, pz, 0.4)) {
            plazaSpot = { x: px, y: s.y, z: pz };
            break;
          }
        }
        // Fengqing entrance road (Liujiang Rd east of FengqingReliefGatehouse at GATE_EAST_X = -291.4, Z ≈ 435)
        const gateRoadY = M.collision.sampleWalkableY(-252, 428.5, -2.0)?.y ?? M.mapCtx.sampleHeight(-252, 428.5);
        return { roadY, plazaSpot, gateRoadY };
      });
      await captureShot(
        'verify_img3_shuguang_roadside.png',
        [-379.0, shuguangInfo.roadY, 370.8],
        Math.atan2(0.5, 1.0),
        [-384.0, shuguangInfo.roadY + 2.2, 367.2],
        [-373.5, shuguangInfo.roadY - 0.2, 376.5]
      );

      // Shot 4: Image 4 — Brick plaza side looking back north at the Shuguang Rd (-380, 368) curb/embankment wall seam
      const p4 = shuguangInfo.plazaSpot;
      await captureShot(
        'verify_img4_shuguang_plazaside.png',
        [p4.x, p4.y, p4.z],
        Math.atan2(-0.2, -1.0),
        [p4.x + 3.2, p4.y + 1.9, p4.z + 2.8],
        [-382.5, shuguangInfo.roadY + 0.2, 373.0]
      );

      // Shot 5: Image 5 — Fengqing entrance road (Liujiang Rd) & tiled plaza looking west toward FengqingReliefGatehouse (zero moiré stripes)
      await captureShot(
        'verify_img5_fengqing_moire.png',
        [-252.0, shuguangInfo.gateRoadY, 428.5],
        Math.atan2(-40, 6),
        [-245.5, shuguangInfo.gateRoadY + 2.4, 427.5],
        [-295.0, shuguangInfo.gateRoadY + 2.8, 435.5]
      );

      // Stage A Motorcycle Hero Shots (3/4 front-side view with rider seated on open flat Fengqing plaza)
      const motoSpot = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        M.setWeather?.('clear', { lock: true });
        M.setTimeHours?.(11.85);
        M.setTimeOfDay?.('day');
        const x = -255.0, z = 419.0;
        const y = M.collision.sampleWalkableY(x, z, -2.0)?.y ?? M.mapCtx.sampleHeight(x, z);
        return { x, y, z };
      });
      for (const id of MOTO_IDS) {
        await page.evaluate(async ({ id, spot }) => {
          const M = window.__MAP_STUDIO__;
          M.setPlayMode?.(true);
          M.player.dismount?.({ silent: true });
          M.player.teleport(spot.x, spot.z, spot.y, { yaw: 0, exact: true, silent: true });
          M.player.enterVehicle(id);
          await new Promise((r) => setTimeout(r, 120));
          M.player.bikeState.x = spot.x;
          M.player.bikeState.y = spot.y;
          M.player.bikeState.z = spot.z;
          M.player.bikeState.heading = 0; // Bike faces +Z
          M.player.bikeState.speed = 0;
          M.player.bikeState.lean = 0;
          await new Promise((r) => setTimeout(r, 80));
          M.setPlayMode?.(false);
          // 3/4 front-right angle so front wheel (+Z), headlight, handlebars, rider posture & full side silhouette are unmistakably clear
          M.setCamera([spot.x + 2.55, spot.y + 1.38, spot.z + 2.25], [spot.x, spot.y + 0.72, spot.z + 0.08]);
          M.engine.renderOnce();
        }, { id, spot: motoSpot });
        await page.waitForTimeout(260);
        await page.evaluate(() => window.__MAP_STUDIO__.engine.renderOnce());
        const outPath = path.join(SCREENSHOTS_DIR, `verify_moto_${id}.png`);
        await page.screenshot({ path: outPath });
        console.log(`  [SHOT] ${outPath}`);
        // Also capture a crisp low side-profile view of Ninja H2 showing the sleek fairing & deep MotoGP racing tuck (趴在油箱上)
        if (id === 'ninjah2') {
          await page.evaluate(({ spot }) => {
            const M = window.__MAP_STUDIO__;
            M.setCamera([spot.x + 2.85, spot.y + 0.92, spot.z + 0.55], [spot.x, spot.y + 0.72, spot.z + 0.05]);
            M.engine.renderOnce();
          }, { spot: motoSpot });
          await page.waitForTimeout(180);
          await page.evaluate(() => window.__MAP_STUDIO__.engine.renderOnce());
          const tuckPath = path.join(SCREENSHOTS_DIR, 'verify_moto_ninjah2_tuck.png');
          await page.screenshot({ path: tuckPath });
          console.log(`  [SHOT] ${tuckPath}`);
        }
      }
      await page.evaluate(() => {
        window.__MAP_STUDIO__.player.dismount?.({ silent: true });
        window.__MAP_STUDIO__.player.recallAllVehicles?.({ silent: true });
      });
    }
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null && !server.signalCode) {
      const exited = new Promise((resolve) => server.once('exit', resolve));
      server.kill('SIGTERM');
      const timer = setTimeout(() => server.kill('SIGKILL'), 8000);
      await exited;
      clearTimeout(timer);
    }
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  await runStaticChecks();
  if (!STATIC_ONLY) {
    await runLiveChecks();
  }
  const failed = checks.filter((c) => !c.passed);
  console.log(`\n=== Summary: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed ===`);
  if (JSON_OUTPUT) {
    console.log(JSON.stringify({ total: checks.length, passed: checks.length - failed.length, failed: failed.length, checks }, null, 2));
  }
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[verify-collision] Fatal error:', err);
  process.exit(1);
});
