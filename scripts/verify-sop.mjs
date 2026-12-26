#!/usr/bin/env node
/**
 * 网上柳州 · 全流程真实新玩家 SOP 自动化回归与性能遥测门禁脚本 (scripts/verify-sop.mjs)
 *
 * 100% 真实新玩家全流程（严禁 ?autostart=1 旁路），在隔离临时 DATA_DIR 与随机空闲端口上运行：
 *   - S1: 冷启动航拍标题界面 StartMenu（无 autostart 旁路）
 *   - S2: AuthModal 新居民注册（LZ2026） -> 3D 办证台 RegistrationDesk -> CharacterCreator
 *   - S3: CharacterCreator 确认 -> IdCardCutscene 拍照领证 -> 乘梯进入 1802 公寓
 *   - S4: 真实室内出生点断言（1802 公寓，绝非风情港） + 室内三项互动 + DevMode 内存基线采集
 *   - S5: 乘梯下楼 + 自动投放新手九号电驴 + FirstPlayTutorialModal 弹出并强拦截背面弹窗/热键（U / M / 车库 / 生活中心 / 房产 / 潮牌 / 船坞）+ 关闭后实操 KeyW 骑行获 Day1 +¥90
 *   - S6: 东门站进站路径、车道净空、按键上下电梯 + AE86 滨江大道 KeyW 实驾（零 NaN）
 *   - S7: 引导关闭后 5 大核心经济/生活弹窗 + 世界大地图正常开关循环
 *   - S8: 滨江和室内玩法检查（钓鱼 / 向前冲 / 电玩城 / 弹唱 / O2O / 摆摊 / 游艇 / 航拍无人机）
 *   - S9: 马鞍山夜景登顶 + 烟花秀预览 + 午夜异世界
 *   - S10: goHome() 返回 1802 公寓 + DevMode 性能与 GPU 内存 Diff 遥测 + page.reload() 真实会话自动恢复直达 1802
 *   - GLOBAL: 零 pageerror / 零 console.error / 零 WebGL 错误 / 零非预期 HTTP>=400
 *
 * 用法：
 *   npm run verify:sop
 *   node scripts/verify-sop.mjs
 *   node scripts/verify-sop.mjs --port 4310
 *   node scripts/verify-sop.mjs --url http://127.0.0.1:4200
 *   node scripts/verify-sop.mjs --json
 *   node scripts/verify-sop.mjs --screenshots-dir /tmp/sop-shots
 *
 * 退出码：0 = 全部通过；1 = 存在断言失败或运行时错误。
 */

import fs from 'node:fs/promises';
import { inspectApartmentArrival, sampleApartmentArrival } from './lib/checkApartmentArrival.mjs';
import { inspectBayviewStation, inspectDoorCycle, inspectTrainCamera, rideBayviewElevator } from './lib/checkBayviewStation.mjs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isWebglErrorMessage } from './lib/webglLog.mjs';
import { settleCameraOnPlayer } from './lib/settleCamera.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');
const require = createRequire(path.join(PROJECT_DIR, 'package.json'));

function parseArgs(argv) {
  const opts = {
    help: false,
    json: false,
    port: 0,
    url: null,
    screenshotsDir: null,
    reportPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      opts.help = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--port' && i + 1 < argv.length) {
      opts.port = Number(argv[++i]) || 0;
    } else if (a.startsWith('--port=')) {
      opts.port = Number(a.slice('--port='.length)) || 0;
    } else if (a === '--url' && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (a.startsWith('--url=')) {
      opts.url = a.slice('--url='.length);
    } else if (a === '--screenshots-dir' && i + 1 < argv.length) {
      opts.screenshotsDir = argv[++i];
    } else if (a.startsWith('--screenshots-dir=')) {
      opts.screenshotsDir = a.slice('--screenshots-dir='.length);
    } else if (a === '--report' && i + 1 < argv.length) {
      opts.reportPath = argv[++i];
    } else if (a.startsWith('--report=')) {
      opts.reportPath = a.slice('--report='.length);
    }
  }
  return opts;
}

const OPTS = parseArgs(process.argv.slice(2));

if (OPTS.help) {
  console.log([
    'Usage: node scripts/verify-sop.mjs [options]',
    '',
    'Options:',
    '  --port <N>                 Bind isolated local server to specific port (default: ephemeral free port)',
    '  --url <http://...>         Run against an already-running server URL (skips spawning local server)',
    '  --json                     Print machine-readable JSON report to stdout',
    '  --screenshots-dir <dir>    Save stage screenshots (and sop-report.json) into directory',
    '  --report <file>            Write JSON report to specified file path',
    '  -h, --help                 Show this help message',
  ].join('\n'));
  process.exit(0);
}

const JSON_OUTPUT = OPTS.json;
const SCREENSHOTS_DIR = OPTS.screenshotsDir ? path.resolve(OPTS.screenshotsDir) : null;
const REPORT_PATH = OPTS.reportPath
  ? path.resolve(OPTS.reportPath)
  : SCREENSHOTS_DIR
    ? path.join(SCREENSHOTS_DIR, 'sop-report.json')
    : null;

function log(msg) {
  if (!JSON_OUTPUT) console.log(msg);
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], {
      cwd: PROJECT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    let stderrBuf = '';
    const timer = setTimeout(() => {
      if (!started) {
        proc.kill('SIGTERM');
        reject(new Error(`Server start timeout on port ${port}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
      }
    }, 25000);
    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      if (!started && (text.includes('http://') || text.includes('Listening') || text.includes(String(port)))) {
        started = true;
        clearTimeout(timer);
        resolve(proc);
      }
    });
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      if (!started && !JSON_OUTPUT) process.stderr.write(text);
    });
    proc.on('exit', (code) => {
      if (!started) {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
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
  for (let i = 0; i < candidates.length; i++) {
    try {
      await fs.access(candidates[i]);
      return candidates[i];
    } catch {
      /* try next */
    }
  }
  return undefined;
}

function padRight(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str);
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

function fmtTriangles(n) {
  if (!Number.isFinite(n)) return '-';
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtSigned(n) {
  if (!Number.isFinite(n)) return '-';
  return n >= 0 ? `+${n}` : String(n);
}

function fmtScopeMs(scope) {
  if (!scope || !Number.isFinite(scope.avgMs)) return '-';
  const avg = scope.avgMs.toFixed(2);
  const pk = Number.isFinite(scope.peakMs) ? scope.peakMs.toFixed(1) : '-';
  return `${avg} / ${pk}`;
}

function printTelemetryTable(perfTimeline, finalMemoryDiff, finalTopCpu) {
  log('\n=== DevMode Performance & GPU Memory Telemetry ===');
  const cols = [
    { key: 'label', title: 'Stage', w: 23, align: 'left' },
    { key: 'fps', title: 'FPS', w: 5, align: 'right' },
    { key: 'drawCalls', title: 'DrawCalls', w: 10, align: 'right' },
    { key: 'triangles', title: 'Triangles', w: 10, align: 'right' },
    { key: 'webgl', title: 'webgl.render ms', w: 17, align: 'right' },
    { key: 'player', title: 'player ms', w: 14, align: 'right' },
    { key: 'geos', title: 'Geos (delta)', w: 16, align: 'right' },
    { key: 'texs', title: 'Texs (delta)', w: 14, align: 'right' },
  ];

  const renderRow = (cells) =>
    '| ' +
    cols
      .map((c, idx) => (c.align === 'right' ? padLeft(cells[idx], c.w) : padRight(cells[idx], c.w)))
      .join(' | ') +
    ' |';

  const sep = '+-' + cols.map((c) => '-'.repeat(c.w)).join('-+-') + '-+';
  log(sep);
  log(renderRow(cols.map((c) => c.title)));
  log(sep);

  for (let i = 0; i < perfTimeline.length; i++) {
    const s = perfTimeline[i];
    const dGeo = s.memDiff && Number.isFinite(s.memDiff.deltaGeometries) ? s.memDiff.deltaGeometries : 0;
    const dTex = s.memDiff && Number.isFinite(s.memDiff.deltaTextures) ? s.memDiff.deltaTextures : 0;
    log(
      renderRow([
        s.label,
        Number.isFinite(s.fps) ? String(Math.round(s.fps)) : '-',
        Number.isFinite(s.drawCalls) ? String(s.drawCalls) : '-',
        fmtTriangles(s.triangles),
        fmtScopeMs(s.scopes ? s.scopes.webglRender : null),
        fmtScopeMs(s.scopes ? s.scopes.player : null),
        `${Number.isFinite(s.geometries) ? s.geometries : '-'} (${fmtSigned(dGeo)})`,
        `${Number.isFinite(s.textures) ? s.textures : '-'} (${fmtSigned(dTex)})`,
      ])
    );
  }
  log(sep);
  log('  (ms columns formatted as avgMs / peakMs)');

  if (finalMemoryDiff && finalMemoryDiff.hasBaseline) {
    const cur = finalMemoryDiff.current || {};
    const base = finalMemoryDiff.baseline || {};
    log(
      `  Memory Diff (S4 baseline -> S10 return): ` +
        `deltaGeometries=${fmtSigned(finalMemoryDiff.deltaGeometries)} (${base.geometries} -> ${cur.geometries}), ` +
        `deltaTextures=${fmtSigned(finalMemoryDiff.deltaTextures)} (${base.textures} -> ${cur.textures}), ` +
        `deltaPrograms=${fmtSigned(finalMemoryDiff.deltaPrograms)}, ` +
        `jsHeap=${cur.jsHeapMB != null ? `${cur.jsHeapMB}MB (${fmtSigned(finalMemoryDiff.deltaJsHeapMB)}MB)` : 'n/a'}`
    );
  }

  if (Array.isArray(finalTopCpu) && finalTopCpu.length > 0) {
    const topStr = finalTopCpu
      .slice(0, 5)
      .map((r) => `${r.name}=${r.avgMs.toFixed(2)}ms(pk ${r.peakMs.toFixed(1)}ms)`)
      .join(', ');
    log(`  Final Top CPU Scopes: ${topStr}`);
  }
}

async function main() {
  const { chromium } = require('playwright-core');
  if (SCREENSHOTS_DIR) {
    await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
  }

  let dataDir = null;
  let server = null;
  let targetUrl = OPTS.url ? OPTS.url.replace(/\/+$/, '') : null;

  if (!targetUrl) {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-sop-db-'));
    const port = OPTS.port > 0 ? OPTS.port : await findFreePort();
    server = await startServer(port, dataDir);
    targetUrl = `http://127.0.0.1:${port}`;
  }

  let browser = null;
  const pageErrors = [];
  const consoleErrors = [];
  const webglErrors = [];
  const badResponses = [];
  const steps = [];
  const perfTimeline = [];
  let finalMemoryDiff = null;
  let finalTopCpu = [];

  function record(stage, name, passed, detail = '') {
    steps.push({ stage, name, passed: Boolean(passed), detail });
    log(`  [${passed ? 'PASS' : 'FAIL'}] (${stage}) ${name}${detail ? ` — ${detail}` : ''}`);
  }

  async function maybeShot(page, filename) {
    if (!SCREENSHOTS_DIR) return;
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, filename) });
  }

  async function captureSnap(page, label) {
    const snap = await page.evaluate(() => {
      const D = window.__LZ_DEV__;
      if (!D) return null;
      const s = D.getAiSnapshot();
      const fullCpu = typeof D.getProfilerReport === 'function' ? D.getProfilerReport(30) : (s.profilerTop || []);
      const findScope = (name) => fullCpu.find((r) => r && r.name === name) || null;
      return {
        pos: s.player ? s.player.pos : null,
        mode: s.player ? s.player.mode : null,
        indoors: s.player ? s.player.indoors : null,
        indoorZoneId: s.player ? s.player.indoorZoneId : null,
        fps: s.render ? s.render.fps : null,
        avgFrameMs: s.render ? s.render.avgFrameMs : null,
        drawCalls: s.render ? s.render.drawCalls : null,
        triangles: s.render ? s.render.triangles : null,
        geometries: s.render ? s.render.geometries : null,
        textures: s.render ? s.render.textures : null,
        memDiff: s.memoryDiff || null,
        scopes: {
          webglRender: findScope('webgl.render'),
          player: findScope('player'),
          streetStreamer: findScope('streetStreamer'),
          obstacleGrid: findScope('obstacleGrid'),
        },
        topCpu: fullCpu.slice(0, 6),
        mp: s.multiplayer || null,
      };
    });
    if (snap) perfTimeline.push({ label, ...snap });
    return snap;
  }

  const uniqueTag = Date.now().toString(36).slice(-6);
  const testUsername = OPTS.url ? `sop_lz_${uniqueTag}` : 'sop_liuzhou_01';

  try {
    const chromePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await context.newPage();

    page.on('pageerror', (err) => {
      const msg = String(err);
      pageErrors.push(msg);
      if (!JSON_OUTPUT) console.error('  [pageerror]', msg);
    });
    page.on('console', (msg) => {
      const text = msg.text();
      if (isWebglErrorMessage(text)) {
        webglErrors.push(text);
      }
      if (msg.type() === 'error' && !/^Failed to load resource:.*404\b/i.test(text)) {
        consoleErrors.push(text);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        const u = res.url();
        if (!u.endsWith('/favicon.ico') && !u.includes('/api/auth/me')) {
          badResponses.push(`${res.status()} ${u}`);
        }
      }
    });

    // =========================================================================
    // STAGE 1: Real Cold Boot (NO ?autostart=1) -> Title Aerial StartMenu
    // =========================================================================
    log(`\n=== STAGE 1: Real Cold Boot -> StartMenu (${targetUrl}/, NO autostart) ===`);
    const tBoot0 = Date.now();
    await page.goto(`${targetUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-action="enter"]', { state: 'visible', timeout: 30000 });
    const tMenuMs = Date.now() - tBoot0;
    await page.waitForTimeout(800);
    await maybeShot(page, '01-start-menu.png');

    const menuState = await page.evaluate(() => ({
      enterVisible: Boolean(document.querySelector('[data-action="enter"]')),
      hasTitleScreen: Boolean(document.getElementById('title-screen')),
      enterText: document.querySelector('[data-ts-enter-lbl]')?.textContent?.trim() || '',
    }));
    record(
      'S1',
      'Cold boot renders aerial StartMenu (no autostart bypass)',
      menuState.enterVisible && menuState.hasTitleScreen,
      `timeToMenu=${tMenuMs}ms, label="${menuState.enterText}"`
    );

    // =========================================================================
    // STAGE 2: AuthModal Register (LZ2026) -> RegistrationDesk -> CharacterCreator
    // =========================================================================
    log('\n=== STAGE 2: Auth Gate, RegistrationDesk & CharacterCreator ===');
    await page.click('[data-action="enter"]');
    await page.waitForSelector('[data-am-tab="register"]', { state: 'visible', timeout: 30000 });
    await page.click('[data-am-tab="register"]');
    await page.waitForSelector('[data-am-reg-user]', { state: 'visible', timeout: 5000 });
    await page.fill('[data-am-reg-user]', testUsername);
    await page.fill('[data-am-reg-pass]', 'liuzhou2026');
    await page.fill('[data-am-reg-pass2]', 'liuzhou2026');
    await page.fill('[data-am-reg-invite]', 'LZ2026');
    await maybeShot(page, '02-auth-register.png');
    await page.click('[data-am-submit]');

    await page.waitForFunction(() => Boolean(window.__MAP_STUDIO__ && window.__MAP_STUDIO__.ready), null, { timeout: 120000 });
    await page.waitForSelector('#reg-name', { state: 'visible', timeout: 45000 });
    await page.waitForTimeout(700);
    await maybeShot(page, '02b-registration-desk.png');
    await page.fill('#reg-name', '柳州体验官');
    await page.click('.reg-next');

    await page.waitForSelector('[data-cc-submit]', { state: 'visible', timeout: 30000 });
    await page.waitForTimeout(700);
    const authAfter = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      return {
        loggedIn: Boolean(M.authClient?.isLoggedIn?.()),
        residentNo: M.authClient?.getUser?.()?.residentNo || '',
        initialized: Boolean(M.progressStore?.isInitialized?.()),
        ccOpen: Boolean(M.characterCreator?.isOpen),
      };
    });
    record(
      'S2',
      'New resident registers via AuthModal (LZ2026) -> RegistrationDesk -> CharacterCreator',
      authAfter.loggedIn && authAfter.ccOpen && !authAfter.initialized,
      JSON.stringify(authAfter)
    );

    // =========================================================================
    // STAGE 3: CharacterCreator -> IdCardCutscene -> Elevator to 1802
    // =========================================================================
    log('\n=== STAGE 3: CharacterCreator -> IdCardCutscene -> 1802 Entry ===');
    await maybeShot(page, '03-character-creator.png');
    await page.click('[data-cc-submit]');

    await page.waitForSelector('[data-idc-shoot]', { state: 'visible', timeout: 30000 });
    await page.waitForTimeout(500);
    await page.click('[data-idc-shoot]');
    await page.waitForSelector('[data-idc-go]', { state: 'visible', timeout: 20000 });
    await page.waitForTimeout(500);
    await maybeShot(page, '04-idcard-review.png');
    await page.click('[data-idc-go]');

    await page.waitForFunction(() => {
      const M = window.__MAP_STUDIO__;
      const cur = document.getElementById('lz-onboarding-curtain');
      const curtainGone = !cur || cur.style.display === 'none' || cur.hidden;
      return Boolean(M?.indoorManager?.isIndoors?.() && M?.player?.enabled && curtainGone);
    }, null, { timeout: 35000 });
    await page.waitForTimeout(900);

    const onboardDone = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const cur = document.getElementById('lz-onboarding-curtain');
      const curtainGone = !cur || cur.style.display === 'none' || cur.hidden;
      return {
        initialized: Boolean(M.progressStore?.isInitialized?.()),
        playerEnabled: Boolean(M.player?.enabled),
        indoors: Boolean(M.indoorManager?.isIndoors?.()),
        curtainGone,
      };
    });
    record(
      'S3',
      'CharacterCreator -> IdCardCutscene completes & transitions cleanly into 1802',
      onboardDone.initialized && onboardDone.playerEnabled && onboardDone.indoors && onboardDone.curtainGone,
      JSON.stringify(onboardDone)
    );

    // Dismiss any ops announcement modal cleanly if shown before DevMode baseline
    await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      M.opsManager?.closeAllModals?.();
      M.firstPlayTutorial?.close?.();
    });
    await page.waitForTimeout(400);

    // Open DevMode quietly (collapsed) to collect live profiler & memory baseline throughout SOP
    await page.evaluate(async () => {
      const D = await window.__MAP_STUDIO__.openDevMode('perf');
      if (D) {
        D.setCollapsed(true);
        D.captureMemoryBaseline();
      }
    });
    await page.waitForTimeout(500);

    // =========================================================================
    // STAGE 4: Real Spawn = 1802 Apartment (NOT Fengqing Port!) + Indoor Interactions
    // =========================================================================
    log('\n=== STAGE 4: 1802 Apartment Real Spawn & Indoor Interactions ===');
    const aptSpawn = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const p = M.player.position;
      const z = M.indoorManager.getCurrentZone();
      return {
        indoors: M.indoorManager.isIndoors(),
        zoneId: z?.id || null,
        zoneName: z?.name || null,
        x: +p.x.toFixed(2),
        y: +p.y.toFixed(2),
        z: +p.z.toFixed(2),
        initialized: M.progressStore.isInitialized(),
        mpConnected: M.multiplayer?.isConnected?.(),
        notFengqing: Math.hypot(p.x - (-470), p.z - 452) > 100,
      };
    });
    await maybeShot(page, '05-apt-1802-indoor.png');
    await captureSnap(page, 'S4_1802_Indoor');
    record(
      'S4',
      'Real player spawns indoors at 1802 Apartment (NOT Fengqing Port)',
      aptSpawn.indoors && aptSpawn.zoneId === 'player-apartment' && aptSpawn.y > 40 && aptSpawn.notFengqing,
      JSON.stringify(aptSpawn)
    );

    const indoorActs = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const zone = M.indoorManager.getCurrentZone();
      const winAct = zone?.interactions?.find((i) => i.id === 'apt-window');
      winAct?.onTrigger?.();
      const aqEntered = M.aquariumViewer?.enter?.();
      await new Promise((r) => setTimeout(r, 150));
      M.aquariumViewer?.feed?.();
      M.aquariumViewer?.exit?.({ silent: true });
      const coffeeAct = zone?.interactions?.find((i) => i.id === 'apt-coffee-bar');
      coffeeAct?.onTrigger?.();
      return {
        hasWindowAct: Boolean(winAct),
        aqEntered: Boolean(aqEntered),
        hasCoffeeAct: Boolean(coffeeAct),
        stillIndoors: M.indoorManager.isIndoors(),
      };
    });
    record(
      'S4',
      '1802 Indoor interactions (window view, aquarium, coffee bar) work cleanly',
      indoorActs.hasWindowAct && indoorActs.aqEntered && indoorActs.hasCoffeeAct && indoorActs.stillIndoors,
      JSON.stringify(indoorActs)
    );

    // =========================================================================
    // STAGE 5: Elevator Downstairs + Starter Ninebot + FirstPlayTutorialModal Layering Guard + Ride
    // =========================================================================
    log('\n=== STAGE 5: Elevator Downstairs, Tutorial Guard & Starter Ninebot Ride ===');
    // 窄桌面取景会将车移到玩家右侧，覆盖回家提示与车轮重叠的回归场景。
    const priorViewport = page.viewportSize();
    await page.setViewportSize({ width: 1024, height: 768 });
    const exitRes = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const zone = M.indoorManager.getCurrentZone();
      const exitAct = zone?.interactions?.find((i) => i.id === 'apt-door-exit');
      exitAct?.onTrigger?.();
      await new Promise((r) => setTimeout(r, 400));
      const p = M.player.position;
      const bs = M.player.bikeState;
      return {
        indoorsAfter: M.indoorManager.isIndoors(),
        px: +p.x.toFixed(2),
        py: +p.y.toFixed(2),
        pz: +p.z.toFixed(2),
        bikeDeployed: Boolean(bs?.deployed),
        bikeDist: bs?.deployed ? +Math.hypot(bs.x - p.x, bs.z - p.z).toFixed(2) : null,
        near1802Lobby: Math.hypot(p.x - (-53), p.z - 361) < 35,
      };
    });
    record(
      'S5',
      'Elevator exits to 1802 ground lobby & auto-deploys starter Ninebot',
      !exitRes.indoorsAfter && exitRes.bikeDeployed && exitRes.near1802Lobby,
      JSON.stringify(exitRes)
    );

    const view = sampleApartmentArrival();
    record(
      'S5',
      '初次出门的分散落点避开车辆，再次出门保持原有位置范围和朝向',
      view.anchors === 25 && !view.invalid && view.returning && view.fallback,
      JSON.stringify(view)
    );
    record(
      'S5',
      '十四种窗口和三档视野下，交车人和两端车轮在画面内，阿龙避开任务卡和玩家',
      view.samples === 1050 && !view.outside && !view.obscured && !view.merged,
      JSON.stringify(view)
    );
    await page.waitForTimeout(550);
    const street = await page.evaluate(inspectApartmentArrival);
    record('S5', '实际下楼能看见阿龙和九号，任务卡和回家按钮都没有挡住交车',
      street.width === 1024 && street.height === 768 && street.visible, JSON.stringify(street));
    record('S5', '阿龙用一条字幕说明骑行按键、首骑奖励和下一条赚钱路线',
      /按\s*E\s*骑行/.test(street.cue) && street.cue.includes('首骑 +90') &&
      street.cue.includes('钓鱼') && street.extraCues === 0, JSON.stringify(street));
    if (priorViewport) await page.setViewportSize(priorViewport);

    const coinsBeforeMount = await page.evaluate(() => window.__MAP_STUDIO__.progressStore.getProfile().coins);
    await page.evaluate(() => {
      window.__MAP_STUDIO__.player.enterVehicle('ninebot');
    });
    const tutorialShown = await page
      .waitForSelector('.fpt-cta', { state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false);

    // Verify FirstPlayTutorialModal blocks garageMenu.open(), KeyU, KeyM, WorldMap, and all economy modals behind it!
    let guardCheck = {
      tutorialOpenBefore: false,
      garageOpenRet: null,
      lifestyleRet: null,
      realEstateRet: null,
      fashionRet: null,
      boatDockRet: null,
      worldMapRet: null,
      garageOpenAfter: true,
      mapOpenAfter: true,
      lifestyleOpenAfter: true,
      realEstateOpenAfter: true,
      fashionOpenAfter: true,
      boatDockOpenAfter: true,
      tutorialStillOpen: false,
    };
    if (tutorialShown) {
      const retChecks = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        return {
          tutorialOpenBefore: Boolean(M.firstPlayTutorial?.isOpen?.()),
          garageOpenRet: M.garageMenu?.open?.(),
          lifestyleRet: M.openLifestyleHubModal?.(),
          realEstateRet: M.openRealEstateModal?.(),
          fashionRet: M.openFashionStoreModal?.(),
          boatDockRet: M.openBoatDockModal?.(),
          worldMapRet: M.hud?.openWorldMap?.(true),
        };
      });
      await page.keyboard.press('KeyU');
      await page.keyboard.press('KeyM');
      await page.keyboard.press('KeyB');
      await page.waitForTimeout(300);
      const afterChecks = await page.evaluate(() => {
        const M = window.__MAP_STUDIO__;
        return {
          garageOpenAfter: Boolean(M.garageMenu?.isOpen),
          mapOpenAfter: Boolean(M.hud?.isMapOpen?.()),
          lifestyleOpenAfter: Boolean(M.lifestyleHubModal?.isOpen),
          realEstateOpenAfter: Boolean(M.realEstateModal?.isOpen),
          fashionOpenAfter: Boolean(M.fashionStoreModal?.isOpen),
          boatDockOpenAfter: Boolean(M.boatDockModal?.isOpen?.()),
          tutorialStillOpen: Boolean(M.firstPlayTutorial?.isOpen?.()),
        };
      });
      guardCheck = { ...retChecks, ...afterChecks };
      await maybeShot(page, '05b-tutorial-modal-guard.png');
    }

    const tutorialGuardPassed =
      tutorialShown &&
      guardCheck.tutorialOpenBefore &&
      guardCheck.tutorialStillOpen &&
      guardCheck.garageOpenRet === false &&
      guardCheck.lifestyleRet === false &&
      guardCheck.realEstateRet === false &&
      guardCheck.fashionRet === false &&
      guardCheck.boatDockRet === false &&
      guardCheck.worldMapRet === false &&
      !guardCheck.garageOpenAfter &&
      !guardCheck.mapOpenAfter &&
      !guardCheck.lifestyleOpenAfter &&
      !guardCheck.realEstateOpenAfter &&
      !guardCheck.fashionOpenAfter &&
      !guardCheck.boatDockOpenAfter;

    record(
      'S5',
      'FirstPlayTutorialModal pops & blocks garageMenu/KeyU/KeyM/WorldMap/economy modals behind it',
      tutorialGuardPassed,
      JSON.stringify(guardCheck)
    );

    if (tutorialShown) {
      await page.click('.fpt-cta');
      await page.waitForTimeout(250);
    }
    const tutorialDismissed = await page.evaluate(() => !window.__MAP_STUDIO__.firstPlayTutorial?.isOpen?.());

    const beforeRide = await page.evaluate(() => ({
      x: window.__MAP_STUDIO__.player.position.x,
      z: window.__MAP_STUDIO__.player.position.z,
    }));
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    // 固定时长在低帧率机器上只跑出几帧位移。这里改为按住方向键直到真的走出距离，
    // 让"骑行顺畅"的结论与帧率无关。
    let rideDist = 0;
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(200);
      rideDist = await page.evaluate((b) => {
        const p = window.__MAP_STUDIO__.player.position;
        return Math.hypot(p.x - b.x, p.z - b.z);
      }, beforeRide);
      if (rideDist > 3.5) break;
    }
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(250);
    const afterRide = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const p = M.player.position;
      return {
        mode: M.player.mode,
        x: +p.x.toFixed(2),
        z: +p.z.toFixed(2),
        coins: M.progressStore.getProfile().coins,
        day1: M.day1Director?.getState?.() || null,
      };
    });
    const rideDistFinal = Math.hypot(afterRide.x - beforeRide.x, afterRide.z - beforeRide.z);
    await maybeShot(page, '06-downstairs-ninebot.png');
    await captureSnap(page, 'S5_Ninebot_Ride');
    record(
      'S5',
      'Tutorial dismisses cleanly, Ninebot rides smoothly & awards Day1 +90 coins',
      tutorialDismissed && afterRide.mode === 'ride' && rideDistFinal > 2.5 && afterRide.coins >= coinsBeforeMount + 90,
      `dismissed=${tutorialDismissed}, moved=${rideDistFinal.toFixed(2)}m (采样 ${rideDist.toFixed(2)}m), coins ${coinsBeforeMount}->${afterRide.coins}`
    );

    // =========================================================================
    // STAGE 6: Monorail + AE86 Street Drive
    // =========================================================================
    log('\n=== STAGE 6: Monorail & AE86 Street Drive ===');
    const access = await inspectBayviewStation(page);
    record(
      'S6',
      '东门站生活指南目标、地图落点和电梯入口重合，礼让横道与标线一致且直通前坪',
      access.ready && access.indexed && access.offRoad && access.gap < 0.03 && access.path === 81 &&
        access.obstructed === 0 && access.maxStep < 0.46,
      JSON.stringify(access)
    );
    record(
      'S6',
      '东门站雨棚、站牌和电梯井不占用滨江东路车道',
      access.streetVertices > 0 && access.intrusions === 0 && access.samples > 950 && access.blocked === 0,
      JSON.stringify(access)
    );
    const lift = await rideBayviewElevator(page);
    record(
      'S6',
      '按 F 从前坪上东门站台，原路下楼回到前坪',
      Math.abs(lift.top[1] - 19.45) < 0.1 && lift.gap < 0.12,
      JSON.stringify(lift)
    );
    record(
      'S6',
      '进出电梯后，第三人称镜头位于玩家同侧的井壁外',
      lift.clearances.every(gap => gap > 0.09),
      JSON.stringify(lift.clearances)
    );
    record(
      'S6',
      '候车与乘车报站不挡工具栏，车库、视角和音乐按钮可点',
      lift.bar.station && lift.bar.passenger && lift.bar.canPress,
      JSON.stringify(lift.bar)
    );
    record(
      'S6',
      '只显示乘车提示且人物仍在站台时，首乘奖励不发放',
      lift.bar.onFoot && Number.isFinite(lift.bar.before) && lift.bar.before === lift.bar.after,
      JSON.stringify(lift.bar)
    );
    const trainCamera = await inspectTrainCamera(page);
    record(
      'S6',
      '步行镜头在车厢两侧都会停在车身前，远离列车时保持原距离',
      trainCamera.live > 0 && trainCamera.probes === trainCamera.expected && trainCamera.expected >= 30 &&
        trainCamera.min > 0 && trainCamera.max < 1.6 && trainCamera.clear === 5,
      JSON.stringify(trainCamera)
    );
    const cycle = inspectDoorCycle();
    record(
      'S6',
      '云轨每站依次开门、允许上下车、停止上客，报站与车门可通行时机一致',
      cycle.stations > 0 && cycle.valid === cycle.stations && cycle.wrong === 0,
      JSON.stringify(cycle)
    );
    const monoAndDrive = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const D = window.__LZ_DEV__;
      const monoStats = M.monorail?.getStats?.() || M.monorail?.getState?.();
      D.teleport(-150, 434.2);
      D.summonVehicle('ae86');
      await new Promise((r) => setTimeout(r, 250));
      M.player.enterVehicle('ae86');
      await new Promise((r) => setTimeout(r, 150));
      return {
        monorailOk: Boolean(monoStats),
        carMode: M.player.mode,
        activeCar: M.player.activeVehicle,
      };
    });
    await settleCameraOnPlayer(page);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1100);
    await page.keyboard.up('KeyW');
    const carAfter = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const p = M.player.position;
      const finite = Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
      return {
        x: +p.x.toFixed(1),
        y: +p.y.toFixed(1),
        z: +p.z.toFixed(1),
        speed: +(M.player.speed || 0).toFixed(1),
        finite,
      };
    });
    await maybeShot(page, '07-city-drive-ae86.png');
    await captureSnap(page, 'S6_City_Drive');
    record(
      'S6',
      'Monorail active & AE86 real KeyW street drive runs smoothly (0 NaN)',
      monoAndDrive.monorailOk && monoAndDrive.carMode === 'drive' && carAfter.finite,
      JSON.stringify({ ...monoAndDrive, ...carAfter })
    );

    // =========================================================================
    // STAGE 7: All 5 Core Economy/Lifestyle Modals + World Map Open/Close Cycle
    // =========================================================================
    log('\n=== STAGE 7: Core UI Modals Open/Close Cycle ===');
    const modalCheck = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.player.dismount({ silent: true });
      M.player.recallAllVehicles?.({ silent: true });
      const results = {};

      // 1. Garage
      await M.garageMenu.open();
      await new Promise((r) => setTimeout(r, 400));
      results.garageOpened = Boolean(M.garageMenu.isOpen);
      M.garageMenu.close();
      results.garageClosed = !M.garageMenu.isOpen;

      // 2. RealEstate
      await M.openRealEstateModal?.();
      await new Promise((r) => setTimeout(r, 300));
      results.realEstateOpened = Boolean(M.realEstateModal?.isOpen || M.lifestyleHubModal?.isOpen);
      M.lifestyleHubModal?.close?.();
      M.realEstateModal?.close?.();

      // 3. BoatDock
      await M.openBoatDockModal?.();
      await new Promise((r) => setTimeout(r, 300));
      results.boatDockOpened = Boolean(M.boatDockModal?.isOpen?.() || M.lifestyleHubModal?.isOpen);
      M.lifestyleHubModal?.close?.();
      M.boatDockModal?.close?.();

      // 4. Fashion
      await M.openFashionStoreModal?.();
      await new Promise((r) => setTimeout(r, 300));
      results.fashionOpened = Boolean(M.fashionStoreModal?.isOpen || M.lifestyleHubModal?.isOpen);
      M.lifestyleHubModal?.close?.();
      M.fashionStoreModal?.close?.();

      // 5. LifestyleHub
      await M.openLifestyleHubModal?.();
      await new Promise((r) => setTimeout(r, 300));
      results.lifestyleOpened = Boolean(M.lifestyleHubModal?.isOpen);
      M.lifestyleHubModal?.close?.();
      results.lifestyleClosed = !M.lifestyleHubModal?.isOpen;

      // 6. World Map
      M.hud?.openWorldMap?.(true);
      await new Promise((r) => setTimeout(r, 150));
      results.worldMapOpened = Boolean(M.hud?.isMapOpen?.());
      M.hud?.closeMap?.();
      results.worldMapClosed = !M.hud?.isMapOpen?.();

      return results;
    });

    if (SCREENSHOTS_DIR) {
      await page.evaluate(() => window.__MAP_STUDIO__.garageMenu.open());
      await page.waitForTimeout(450);
      await maybeShot(page, '08-garage-ui.png');
      await page.evaluate(() => window.__MAP_STUDIO__.garageMenu.close());
    }

    record(
      'S7',
      'All 5 core economy/lifestyle modals & World Map open and close cleanly',
      modalCheck.garageOpened &&
        modalCheck.garageClosed &&
        modalCheck.realEstateOpened &&
        modalCheck.boatDockOpened &&
        modalCheck.fashionOpened &&
        modalCheck.lifestyleOpened &&
        modalCheck.lifestyleClosed &&
        modalCheck.worldMapOpened &&
        modalCheck.worldMapClosed,
      JSON.stringify(modalCheck)
    );

    // =========================================================================
    // STAGE 8: Fengqing Waterfront Systems Health
    // =========================================================================
    log('\n=== STAGE 8: Fengqing Waterfront & Minigames Health ===');
    const waterfrontRes = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const D = window.__LZ_DEV__;
      D.teleport(-444.5, 518.0);
      await new Promise((r) => setTimeout(r, 450));
      return {
        fishingReady: Boolean(M.fishing && typeof M.fishing.getState === 'function'),
        riverRushReady: Boolean(M.riverRush && M.riverRush.getState?.()),
        arcadeReady: Boolean(M.arcadeHall && !M.arcadeHall.stats().inside),
        ringTossReady: Boolean(M.ringToss),
        basketballReady: Boolean(M.basketball3D),
        streetGamesReady: Boolean(M.streetGames),
        o2oReady: Boolean(M.o2oMerchants),
        stallReady: Boolean(M.stallBusiness),
        watercraftReady: Boolean(M.watercraft),
        aerialDroneReady: Boolean(M.aerialDrone),
      };
    });
    await maybeShot(page, '09-fengqing-waterfront.png');
    await captureSnap(page, 'S8_Fengqing_Waterfront');
    record(
      'S8',
      'Waterfront gameplay ready with the indoor arcade mounted only on entry',
      waterfrontRes.fishingReady &&
        waterfrontRes.riverRushReady &&
        waterfrontRes.arcadeReady &&
        waterfrontRes.ringTossReady &&
        waterfrontRes.basketballReady &&
        waterfrontRes.streetGamesReady &&
        waterfrontRes.o2oReady &&
        waterfrontRes.stallReady &&
        waterfrontRes.watercraftReady &&
        waterfrontRes.aerialDroneReady,
      JSON.stringify(waterfrontRes)
    );

    // =========================================================================
    // STAGE 9: Maanshan Night Summit + Fireworks + Midnight Otherworld
    // =========================================================================
    log('\n=== STAGE 9: Maanshan Summit + Night + Fireworks + Otherworld ===');
    const spectacleRes = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      M.maanshanScenic?.teleportToSummit?.();
      M.setTimeOfDay('night');
      M.setWeather('clear', { lock: true });
      M.otherworld?.setEnabled?.(true, { silent: true });
      M.otherworld?.setWhalePhase?.(0.35);
      window.__lzFireworkShow?.triggerLocalPreview?.();
      await new Promise((r) => setTimeout(r, 1200));
      const p = M.player.position;
      return {
        pos: { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) },
        tod: M.engine.getTimeOfDay(),
        otherworldOn: Boolean(M.otherworld?.isEnabled?.()),
        fwState: window.__lzFireworkShow?.getState?.()?.phase || 'unknown',
      };
    });
    await maybeShot(page, '10-maanshan-night-spectacle.png');
    await captureSnap(page, 'S9_Night_Spectacle');
    record(
      'S9',
      'Maanshan summit + night + Fireworks preview + Midnight Otherworld render cleanly',
      spectacleRes.pos.y > 100 && spectacleRes.tod === 'night' && spectacleRes.otherworldOn,
      JSON.stringify(spectacleRes)
    );

    // =========================================================================
    // STAGE 10: goHome() -> 1802 + DevMode Perf/Mem Telemetry + Reload Auto-Restore
    // =========================================================================
    log('\n=== STAGE 10: Return Home (1802), Telemetry Report & Reload Session Resume ===');
    const homeAndMem = await page.evaluate(async () => {
      const M = window.__MAP_STUDIO__;
      const D = window.__LZ_DEV__;
      M.otherworld?.setEnabled?.(false, { silent: true });
      M.progressStore?.setUnlockAll?.(false);
      M.goHome?.();
      await new Promise((r) => setTimeout(r, 1600));
      const md = D ? D.getMemoryDiff() : null;
      const topCpu = D ? D.getProfilerReport(12) : [];
      return {
        indoorsNow: Boolean(M.indoorManager?.isIndoors?.()),
        zoneId: M.indoorManager?.getCurrentZone?.()?.id || null,
        memDiff: md,
        topCpu,
      };
    });
    finalMemoryDiff = homeAndMem.memDiff;
    finalTopCpu = homeAndMem.topCpu;
    await captureSnap(page, 'S10_Return_1802');
    record(
      'S10',
      'goHome returns cleanly to 1802 Apartment & DevMode memory diff captured',
      homeAndMem.indoorsNow && homeAndMem.zoneId === 'player-apartment' && Boolean(finalMemoryDiff && finalMemoryDiff.hasBaseline),
      finalMemoryDiff
        ? `deltaGeo=${finalMemoryDiff.deltaGeometries}, deltaTex=${finalMemoryDiff.deltaTextures}, jsHeap=${finalMemoryDiff.current?.jsHeapMB ?? 'n/a'}MB`
        : 'no memoryDiff'
    );

    // Real reload (NO ?autostart=1) to verify returning-player session auto-restore back to 1802
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-action="enter"]', { state: 'visible', timeout: 30000 });
    await page.click('[data-action="enter"]');
    await page.waitForFunction(() => Boolean(window.__MAP_STUDIO__ && window.__MAP_STUDIO__.ready), null, { timeout: 120000 });
    await page.waitForFunction(() => {
      const M = window.__MAP_STUDIO__;
      const cur = document.getElementById('lz-onboarding-curtain');
      const curtainGone = !cur || cur.style.display === 'none' || cur.hidden;
      return Boolean(M?.player?.enabled && curtainGone && !M?.authModal?.isOpen && !M?.characterCreator?.isOpen);
    }, null, { timeout: 45000 });
    await page.waitForTimeout(800);
    await maybeShot(page, '11-reload-restore-1802.png');

    const reloadState = await page.evaluate(() => {
      const M = window.__MAP_STUDIO__;
      const p = M.player.position;
      return {
        loggedIn: Boolean(M.authClient?.isLoggedIn?.()),
        initialized: Boolean(M.progressStore?.isInitialized?.()),
        indoors: Boolean(M.indoorManager?.isIndoors?.()),
        zoneId: M.indoorManager?.getCurrentZone?.()?.id || null,
        pos: { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) },
        notFengqing: Math.hypot(p.x - (-470), p.z - 452) > 100,
      };
    });
    record(
      'S10',
      'Reload auto-restores session & enters 1802 Apartment directly (skips auth/onboarding, NOT Fengqing)',
      reloadState.loggedIn &&
        reloadState.initialized &&
        reloadState.indoors &&
        reloadState.zoneId === 'player-apartment' &&
        reloadState.notFengqing,
      JSON.stringify(reloadState)
    );

    // =========================================================================
    // GLOBAL: Zero Runtime / Console / WebGL / Unexpected HTTP>=400 Errors
    // =========================================================================
    record(
      'GLOBAL',
      'Zero uncaught JS pageerrors, console errors, WebGL errors & unexpected HTTP>=400',
      pageErrors.length === 0 && consoleErrors.length === 0 && webglErrors.length === 0 && badResponses.length === 0,
      `pageErr=${pageErrors.length}, consoleErr=${consoleErrors.length}, webglErr=${webglErrors.length}, httpErr=${badResponses.length}`
    );

    const passedCount = steps.filter((s) => s.passed).length;
    const failedCount = steps.length - passedCount;

    const report = {
      generatedAt: new Date().toISOString(),
      targetUrl,
      summary: {
        total: steps.length,
        passed: passedCount,
        failed: failedCount,
      },
      steps,
      perfTimeline,
      finalMemoryDiff,
      finalTopCpu,
      errors: { pageErrors, consoleErrors, webglErrors, badResponses },
    };

    if (REPORT_PATH) {
      await fs.mkdir(path.dirname(REPORT_PATH), { recursive: true });
      await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    }

    if (JSON_OUTPUT) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printTelemetryTable(perfTimeline, finalMemoryDiff, finalTopCpu);
      log(`\n=== VERIFY:SOP SUMMARY: ${passedCount}/${steps.length} passed, ${failedCount} failed ===`);
      if (REPORT_PATH) log(`  Report saved: ${REPORT_PATH}`);
    }

    if (failedCount > 0) process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (server) {
      server.kill('SIGTERM');
    }
    if (dataDir) {
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch((err) => {
  if (JSON_OUTPUT) {
    console.log(JSON.stringify({ ok: false, error: String(err && err.stack ? err.stack : err) }, null, 2));
  } else {
    console.error('[verify:sop] Fatal error:', err);
  }
  process.exit(1);
});
