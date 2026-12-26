#!/usr/bin/env node
/**
 * 网上柳州（3D柳州O2O）· 游戏运营运维后台全链路自动化验证脚本 (scripts/verify-admin.mjs)
 *
 * 覆盖范围：
 *   1. 全 7 大后台模块 HTTP + WebSocket 端到端断言（含服务器重启持久化验证）
 *      - RBAC 6 级角色 / 首次改密 / 高危二次确认 400 confirm_required / 全量审计日志前后对比
 *      - 停服维护倒计时自动踢人 (4005) / 白名单放行 / 503 登录门禁 / 公告 CRUD + WS 跑马灯 / 系统邮件领取防重 / 版本推送 / 15 项玩法熔断开关 (chat/rush/sg)
 *      - 玩家 GM 检索（不扫描 progress_json）/ 结构化改档 + 自动快照 + 409 stale_revision + gm_save_sync + 回档 / 踢人·禁言·封禁·强改名 / 注册策略与邀请码批量管理
 *      - 实时聊天监控与总锁 / 动态敏感词 block & mask (***) 热重载 / 举报工单联动处罚 + 反馈邮件
 *      - 监控大盘指标与留存 / 全量无上限地图玩家接口 / 异步数据库备份 / 客户端 JS 报错去重聚合与解决
 *      - 世界导演台跨重启持久化 / 经济倍率推送 / 限时寻宝宝箱 CRUD + 推送 / 排行榜防复活（跨存档与跨重启）/ 赛季结算自动发奖邮件
 *      - 二进制流式媒体上传 + Range: bytes=0-15 206 流播 + 路径穿越 403 / 16 块 3D 广告屏位与优先级推送 / O2O 商户与优惠券 CRUD / LZCP 领券·查询·核销·漏斗报表
 *   2. 生产构建产物与 COS 隔离静态校验
 *   3. 无头 Playwright (1440x900) 全链路实机 E2E：
 *      - `/admin` 登录 + 遍历全部 8 大模块与所有子 Tab（0 console error / 0 pageerror / 0 API >=400）
 *      - `/` 游戏主菜单维护锁屏卡片显隐验证
 *      - 进入 3D 游戏校验公告弹窗 / 实时跑马灯 `#lz-ops-marquee` / 邮箱按钮与收件箱 / 举报弹窗 / 大地图「福利商户」Tab（0 console/page errors）
 *
 * 隔离保证：使用独立临时 DATA_DIR 与随机空闲端口，绝不读写项目真实 `server/data/liuzhou.db`。
 *
 * 用法：
 *   node scripts/verify-admin.mjs
 *   node scripts/verify-admin.mjs --screenshots-dir /path/to/dir
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');
const require = createRequire(path.join(PROJECT_DIR, 'package.json'));

const args = process.argv.slice(2);
const shotIdx = args.indexOf('--screenshots-dir');
const SCREENSHOTS_DIR = shotIdx >= 0 ? path.resolve(args[shotIdx + 1]) : null;

const results = [];
let currentSection = 'general';

function section(title) {
  currentSection = title;
  console.log(`\n=== ${title} ===`);
}

function check(label, cond, detail = '') {
  const passed = Boolean(cond);
  results.push({ section: currentSection, label, passed, detail });
  console.log(`  [${passed ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`);
  if (!passed) {
    process.exitCode = 1;
    throw new Error(`[${currentSection}] Assertion failed: ${label}${detail ? ` (${detail})` : ''}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

async function startIsolatedServer({ dataDir, port }) {
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
  };
  delete env.ADMIN_INIT_PASSWORD;
  delete env.NODE_ENV; // Serve local fresh /src/main.js for game client AND dist/admin/index.html for Admin SPA

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: PROJECT_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  let stdoutBuf = '';
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGTERM'); } catch {}
        reject(new Error(`Server start timeout on port ${port}\nSTDOUT:\n${stdoutBuf}\nSTDERR:\n${stderrBuf}`));
      }
    }, 15000);

    proc.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      stdoutBuf += s;
      if (!settled && stdoutBuf.includes(`http://127.0.0.1:${port}`)) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });
    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code})\nSTDOUT:\n${stdoutBuf}\nSTDERR:\n${stderrBuf}`));
      }
    });
  });

  return {
    proc,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    async stop() {
      if (proc.exitCode !== null) return;
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch {}
          resolve();
        }, 4000);
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
        try { proc.kill('SIGTERM'); } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    },
  };
}

async function apiReq(baseUrl, pathname, { method = 'GET', token = '', body = undefined, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  let payload = body;
  if (body !== undefined && !(body instanceof Uint8Array) && !Buffer.isBuffer(body) && typeof body !== 'string') {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    payload = JSON.stringify(body);
  }
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await resp.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: resp.status, headers: resp.headers, data, rawText: text };
}

function connectWs(wsUrl, helloMsg) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    const waiters = [];
    let closedInfo = null;
    const closeWaiters = [];

    function dispatch(msg) {
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      messages.push(msg);
    }

    function waitFor(pred, timeoutMs = 6000) {
      for (let i = 0; i < messages.length; i++) {
        if (pred(messages[i])) {
          return Promise.resolve(messages.splice(i, 1)[0]);
        }
      }
      return new Promise((res, rej) => {
        const entry = {
          pred,
          resolve: res,
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error(`WS waitFor timeout (${timeoutMs}ms)`));
          }, timeoutMs),
        };
        waiters.push(entry);
      });
    }

    function waitClose(timeoutMs = 6000) {
      if (closedInfo) return Promise.resolve(closedInfo);
      return new Promise((res, rej) => {
        const entry = {
          resolve: res,
          timer: setTimeout(() => {
            const idx = closeWaiters.indexOf(entry);
            if (idx >= 0) closeWaiters.splice(idx, 1);
            rej(new Error(`WS waitClose timeout (${timeoutMs}ms)`));
          }, timeoutMs),
        };
        closeWaiters.push(entry);
      });
    }

    ws.on('open', () => {
      if (helloMsg) ws.send(JSON.stringify(helloMsg));
    });
    ws.on('message', (raw) => {
      try {
        dispatch(JSON.parse(raw.toString('utf8')));
      } catch {}
    });
    ws.on('close', (code, reasonBuf) => {
      closedInfo = { code, reason: reasonBuf ? reasonBuf.toString('utf8') : '' };
      while (closeWaiters.length) {
        const w = closeWaiters.shift();
        clearTimeout(w.timer);
        w.resolve(closedInfo);
      }
    });
    ws.on('error', (err) => {
      if (!closedInfo) reject(err);
    });

    waitFor((m) => m.t === 'welcome', 6000)
      .then((welcome) =>
        resolve({
          ws,
          welcome,
          waitFor,
          waitClose,
          isOpen: () => ws.readyState === WebSocket.OPEN,
          send: (o) => ws.send(JSON.stringify(o)),
          close: () => {
            try { ws.close(); } catch {}
          },
        })
      )
      .catch(reject);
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
      await fsp.access(p);
      return p;
    } catch {}
  }
  return undefined;
}

// Valid 1x1 PNG + extra comment chunk so size >= 96 bytes for Range: bytes=0-15 testing
function makeTestPngBuffer() {
  const basePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  // Pad after IEND? Better: keep a clean PNG (> 67 bytes already: basePng.length === 70 bytes!)
  return basePng;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lz-verify-admin-'));
  let srv = null;
  let browser = null;
  const openSockets = new Set();
  const trackWs = (client) => {
    openSockets.add(client);
    return client;
  };
  const closeAllSockets = () => {
    for (const c of openSockets) {
      try { c.close(); } catch {}
    }
    openSockets.clear();
  };

  try {
    // =========================================================================
    // 0. Static Build & Isolation Checks
    // =========================================================================
    section('0. Build Meta & Admin Origin Isolation Checks');
    const buildMetaPath = path.join(PROJECT_DIR, 'dist', 'build-meta.json');
    const distIndexPath = path.join(PROJECT_DIR, 'dist', 'index.html');
    const distAdminIndexPath = path.join(PROJECT_DIR, 'dist', 'admin', 'index.html');
    check('dist/build-meta.json exists', fs.existsSync(buildMetaPath));
    const buildMeta = JSON.parse(fs.readFileSync(buildMetaPath, 'utf8'));
    check('dist/build-meta.json has buildVersion', typeof buildMeta.buildVersion === 'string' && buildMeta.buildVersion.startsWith('v'), buildMeta.buildVersion);
    const distIndexHtml = fs.readFileSync(distIndexPath, 'utf8');
    check('dist/index.html embeds window.__LZ_BUILD_VERSION__', distIndexHtml.includes(`window.__LZ_BUILD_VERSION__ = "${buildMeta.buildVersion}"`));
    const distAdminHtml = fs.readFileSync(distAdminIndexPath, 'utf8');
    check('dist/admin/index.html references origin /dist/admin/assets/* with no COS CDN',
      distAdminHtml.includes('/dist/admin/assets/') && !distAdminHtml.includes('assets.liuzhou545000.com') && distAdminHtml.includes('noindex'));

    const sqliteSrc = fs.readFileSync(path.join(PROJECT_DIR, 'server', 'SqliteStore.mjs'), 'utf8');
    const searchFnStart = sqliteSrc.indexOf('function adminSearchPlayers(');
    const searchFnEnd = sqliteSrc.indexOf('function adminGetPlayerDetail(', searchFnStart);
    const searchFnBody = sqliteSrc.slice(searchFnStart, searchFnEnd);
    check('adminSearchPlayers does not SELECT raw ps.progress_json blob or raw LIKE scan',
      !/(?<!json_extract\()ps\.progress_json\b/i.test(searchFnBody.replace(/\/\/[^\n]*/g, '')));

    // =========================================================================
    // Start Isolated Server #1
    // =========================================================================
    let port = await findFreePort();
    srv = await startIsolatedServer({ dataDir: tmpDir, port });
    let baseUrl = srv.baseUrl;
    let wsUrl = srv.wsUrl;

    // Verify /admin SPA headers & /api/phone/moments 410
    const adminPageRes = await fetch(`${baseUrl}/admin`);
    check('GET /admin returns 200 with X-Robots-Tag noindex & no-cache',
      adminPageRes.status === 200 &&
      String(adminPageRes.headers.get('x-robots-tag') || '').includes('noindex') &&
      String(adminPageRes.headers.get('cache-control') || '').includes('no-cache'));
    const momentsGone = await apiReq(baseUrl, '/api/phone/moments');
    check('Moments/Forum API remains retired (410 Gone)', momentsGone.status === 410);

    // =========================================================================
    // 1. RBAC, Bootstrap xiexiong, Password Change, 5 Roles, 403, High-Risk, Audit
    // =========================================================================
    section('1. RBAC (6 Roles), Password Change, High-Risk Confirm & Audit Logs');
    const superLogin0 = await apiReq(baseUrl, '/api/admin/auth/login', {
      method: 'POST',
      body: { username: 'xiexiong', password: 'LiuzhouAdmin2026!' },
    });
    check('Bootstrap super_admin xiexiong logs in with default password & mustChangePassword=true',
      superLogin0.status === 200 && superLogin0.data.ok && superLogin0.data.admin.role === 'super_admin' && superLogin0.data.admin.mustChangePassword === true);
    const superToken = superLogin0.data.token;
    const NEW_SUPER_PW = 'StrongAdmin#2026!';

    const chpwRes = await apiReq(baseUrl, '/api/admin/auth/change-password', {
      method: 'POST',
      token: superToken,
      body: { currentPassword: 'LiuzhouAdmin2026!', newPassword: NEW_SUPER_PW },
    });
    check('change-password succeeds & clears mustChangePassword',
      chpwRes.status === 200 && chpwRes.data.ok && chpwRes.data.admin.mustChangePassword === false);

    const meStillValid = await apiReq(baseUrl, '/api/admin/auth/me', { token: superToken });
    check('change-password preserves current session token & lists 6 roles',
      meStillValid.status === 200 && Array.isArray(meStillValid.data.roles) && meStillValid.data.roles.length === 6);

    const oldPwFail = await apiReq(baseUrl, '/api/admin/auth/login', {
      method: 'POST',
      body: { username: 'xiexiong', password: 'LiuzhouAdmin2026!' },
    });
    check('Old default password rejected (401)', oldPwFail.status === 401);

    // Create 4 other role sub-admins
    const roleSpecs = [
      { username: 'role_ops', role: 'ops', password: 'RolePass#2026' },
      { username: 'role_gm', role: 'gm_support', password: 'RolePass#2026' },
      { username: 'role_mod', role: 'moderator', password: 'RolePass#2026' },
      { username: 'role_o2o', role: 'o2o_ops', password: 'RolePass#2026' },
      { username: 'role_map', role: 'map_editor', password: 'RolePass#2026' },
    ];
    const roleTokens = {};
    const roleIds = {};
    for (const rs of roleSpecs) {
      const cr = await apiReq(baseUrl, '/api/admin/users', {
        method: 'POST',
        token: superToken,
        body: { ...rs, displayName: `测试_${rs.role}`, mustChangePassword: false },
      });
      check(`Create sub-admin (${rs.role})`, cr.status === 200 && cr.data.admin?.role === rs.role);
      roleIds[rs.role] = cr.data.admin.id;
      const lg = await apiReq(baseUrl, '/api/admin/auth/login', {
        method: 'POST',
        body: { username: rs.username, password: rs.password },
      });
      check(`Login sub-admin (${rs.role})`, lg.status === 200 && Boolean(lg.data.token));
      roleTokens[rs.role] = lg.data.token;
    }

    // 403 unauthorized boundary checks across all 4 non-super roles
    const opsUsers403 = await apiReq(baseUrl, '/api/admin/users', { token: roleTokens.ops });
    check('RBAC 403: ops cannot list admin users', opsUsers403.status === 403);
    const opsMerchant403 = await apiReq(baseUrl, '/api/admin/o2o/merchants', { method: 'POST', token: roleTokens.ops, body: { name: 'x' } });
    check('RBAC 403: ops cannot create O2O merchant', opsMerchant403.status === 403);
    const gmMaint403 = await apiReq(baseUrl, '/api/admin/ops/maintenance', { method: 'PUT', token: roleTokens.gm_support, body: { enabled: false } });
    check('RBAC 403: gm_support cannot toggle maintenance', gmMaint403.status === 403);
    const gmWords403 = await apiReq(baseUrl, '/api/admin/moderation/words', { method: 'POST', token: roleTokens.gm_support, body: { term: 'abc', mode: 'block' } });
    check('RBAC 403: gm_support cannot modify moderation words', gmWords403.status === 403);
    const modMail403 = await apiReq(baseUrl, '/api/admin/mails', { method: 'POST', token: roleTokens.moderator, body: { scope: 'all', title: 't', confirmPhrase: 'CONFIRM' } });
    check('RBAC 403: moderator cannot send system mail', modMail403.status === 403);
    const modEcon403 = await apiReq(baseUrl, '/api/admin/world/economy', { method: 'PUT', token: roleTokens.moderator, body: { globalCoinMult: 2 } });
    check('RBAC 403: moderator cannot alter economy', modEcon403.status === 403);
    const o2oPlayers403 = await apiReq(baseUrl, '/api/admin/players', { token: roleTokens.o2o_ops });
    check('RBAC 403: o2o_ops cannot search players', o2oPlayers403.status === 403);
    const o2oFlags403 = await apiReq(baseUrl, '/api/admin/ops/feature-flags', { method: 'PUT', token: roleTokens.o2o_ops, body: { fishing: false } });
    check('RBAC 403: o2o_ops cannot toggle feature flags', o2oFlags403.status === 403);

    // High-risk confirm on PATCH /api/admin/users/:id
    const hrAdminNoConfirm = await apiReq(baseUrl, `/api/admin/users/${roleIds.o2o_ops}`, {
      method: 'PATCH',
      token: superToken,
      body: { disabled: true },
    });
    check('High-Risk 400 confirm_required on admin security edit', hrAdminNoConfirm.status === 400 && hrAdminNoConfirm.data.code === 'confirm_required');
    const hrAdminDisable = await apiReq(baseUrl, `/api/admin/users/${roleIds.o2o_ops}`, {
      method: 'PATCH',
      token: superToken,
      body: { disabled: true, confirmPhrase: 'CONFIRM' },
    });
    check('High-Risk admin disable succeeds with CONFIRM', hrAdminDisable.status === 200 && hrAdminDisable.data.admin.disabled === true);
    const hrAdminEnable = await apiReq(baseUrl, `/api/admin/users/${roleIds.o2o_ops}`, {
      method: 'PATCH',
      token: superToken,
      body: { disabled: false, confirmPassword: NEW_SUPER_PW },
    });
    check('High-Risk admin re-enable succeeds with confirmPassword', hrAdminEnable.status === 200 && hrAdminEnable.data.admin.disabled === false);
    // Re-login o2o_ops because disabling revoked its session
    const o2oRelogin = await apiReq(baseUrl, '/api/admin/auth/login', {
      method: 'POST',
      body: { username: 'role_o2o', password: 'RolePass#2026' },
    });
    roleTokens.o2o_ops = o2oRelogin.data.token;

    const auditRes1 = await apiReq(baseUrl, '/api/admin/audit-logs?module=security&limit=10', { token: superToken });
    const updateAudit = (auditRes1.data.items || []).find((a) => a.action === 'admin_user_update' && a.beforeJson && a.afterJson);
    const auditBefore = updateAudit ? JSON.parse(updateAudit.beforeJson) : null;
    const auditAfter = updateAudit ? JSON.parse(updateAudit.afterJson) : null;
    check('Audit log captures before/after JSON diff', Boolean(auditBefore && auditAfter && auditBefore.disabled !== auditAfter.disabled));

    // =========================================================================
    // Register Game Players & Connect WS Clients
    // =========================================================================
    const regAuthor = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'xiexiong', password: 'password123', inviteCode: 'LZ2026' },
    });
    const regA = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_player_a', password: 'password123', inviteCode: 'LZ2026' },
    });
    const regB = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_player_b', password: 'password123', inviteCode: 'LZ2026' },
    });
    const regWl = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_whitelist', password: 'password123', inviteCode: 'LZ2026' },
    });
    check('Register 4 test game players (author, A, B, whitelist)',
      regAuthor.status === 200 && regA.status === 200 && regB.status === 200 && regWl.status === 200);

    const playerA = { id: regA.data.user.id, token: regA.data.token };
    const playerB = { id: regB.data.user.id, token: regB.data.token };
    const playerWl = { id: regWl.data.user.id, token: regWl.data.token };
    const playerAuthor = { id: regAuthor.data.user.id, token: regAuthor.data.token };

    // Initialize playerA & playerB profiles cleanly
    const initSaveA = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: regA.data.saveRevision, profile: { initialized: true, name: '柳江测试甲', coins: 600, xp: 100, idCard: { photoDataUrl: 'data:image/png;base64,' + 'A'.repeat(2048) } } },
    });
    const initSaveB = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerB.token,
      body: { baseRevision: regB.data.saveRevision, profile: { initialized: true, name: '柳江测试乙', coins: 400, xp: 80 } },
    });
    check('Initialize playerA & playerB saves', initSaveA.status === 200 && initSaveB.status === 200);

    let wsA = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerA.token, x: -450, y: 8.2, z: 435, yaw: 0 }));
    let wsB = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerB.token, x: -448, y: 8.2, z: 435, yaw: 0 }));
    let wsWl = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerWl.token, x: 1120, y: 8.0, z: -560, yaw: 0 }));
    let wsAuthor = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerAuthor.token, x: 48, y: 8.0, z: 220, yaw: 0 }));
    check('4 WS game clients connected with opsState in welcome',
      Boolean(wsA.welcome.opsState && wsB.welcome.opsState && wsWl.welcome.opsState));

    // =========================================================================
    // 2. Maintenance Mode, Announcements, System Mail, Version, Feature Flags
    // =========================================================================
    section('2. Maintenance, Announcements, System Mail, Version & Feature Flags');

    // High-risk confirm on immediate maintenance enable & kick-all
    const maintHrFail = await apiReq(baseUrl, '/api/admin/ops/maintenance', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { enabled: true },
    });
    check('Maintenance enable without CONFIRM returns 400 confirm_required',
      maintHrFail.status === 400 && maintHrFail.data.code === 'confirm_required');

    const kickAllHrFail = await apiReq(baseUrl, '/api/admin/ops/maintenance/kick-all', {
      method: 'POST',
      token: roleTokens.ops,
      body: {},
    });
    check('Maintenance kick-all without CONFIRM returns 400 confirm_required',
      kickAllHrFail.status === 400 && kickAllHrFail.data.code === 'confirm_required');

    // Countdown auto-kick (2.5s countdown, whitelistIps cleared so localhost non-whitelisted players get kicked!)
    const wsMaintNotifyP = wsA.waitFor((m) => m.t === 'ops_maintenance' && m.countdownEndsAtMs > 0);
    const wsAKickP = wsA.waitFor((m) => m.t === 'ops_kick' && m.code === 'maintenance', 8000);
    const wsACloseP = wsA.waitClose(8000);

    const cdRes = await apiReq(baseUrl, '/api/admin/ops/maintenance', {
      method: 'PUT',
      token: roleTokens.ops,
      body: {
        enabled: false,
        title: '全城自动化维护演练',
        message: '系统正在升级，请稍候。',
        etaText: '约 10 分钟',
        whitelistIps: [],
        whitelistUsernames: ['e2e_whitelist', 'xiexiong'],
        countdownEndsAtMs: Date.now() + 2600,
      },
    });
    check('Schedule 2.6s maintenance countdown succeeds', cdRes.status === 200 && cdRes.data.maintenance.countdownEndsAtMs > 0);
    await wsMaintNotifyP;
    check('WS receives ops_maintenance countdown packet', true);

    const kickMsg = await wsAKickP;
    const closeInfo = await wsACloseP;
    check('Maintenance countdown auto-kicks non-whitelisted player with ops_kick + WS close 4005',
      kickMsg.code === 'maintenance' && closeInfo.code === 4005, `closeCode=${closeInfo.code}`);
    check('Whitelisted player & author remain connected during maintenance', wsWl.isOpen() && wsAuthor.isOpen());

    // 503 login gate & whitelist bypass
    const login503 = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e_player_a', password: 'password123' },
    });
    check('Non-whitelisted login returns 503 code=maintenance',
      login503.status === 503 && login503.data.code === 'maintenance');

    const loginWl200 = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e_whitelist', password: 'password123' },
    });
    check('Whitelisted login bypasses maintenance (200)', loginWl200.status === 200 && loginWl200.data.ok);

    const bootBlocked = await apiReq(baseUrl, '/api/client/bootstrap', { token: playerA.token });
    const bootWl = await apiReq(baseUrl, '/api/client/bootstrap', { token: playerWl.token });
    check('Bootstrap reports maintenance.enabled=true & correct whitelisted flags',
      bootBlocked.data.maintenance?.enabled === true && bootBlocked.data.whitelisted === false && bootWl.data.whitelisted === true);

    // Disable maintenance & reconnect wsA, wsB
    const maintOff = await apiReq(baseUrl, '/api/admin/ops/maintenance', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { enabled: false, countdownEndsAtMs: 0 },
    });
    check('Disable maintenance succeeds', maintOff.status === 200 && maintOff.data.maintenance.enabled === false);

    wsA = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerA.token, x: -450, y: 8.2, z: 435, yaw: 0 }));
    wsB = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerB.token, x: -448, y: 8.2, z: 435, yaw: 0 }));

    // Announcements CRUD + WS Marquee
    const annCreate = await apiReq(baseUrl, '/api/admin/announcements', {
      method: 'POST',
      token: roleTokens.ops,
      body: { type: 'popup', title: '柳州春日活动公告', content: '欢迎体验全新 O2O 福利与全城寻宝！', badge: '官方公告', active: true },
    });
    check('Announcement CREATE succeeds', annCreate.status === 200 && Boolean(annCreate.data.announcement?.id));
    const annId = annCreate.data.announcement.id;

    const annUpdate = await apiReq(baseUrl, `/api/admin/announcements/${annId}`, {
      method: 'PUT',
      token: roleTokens.ops,
      body: { title: '柳州春日活动公告（已更新）' },
    });
    check('Announcement UPDATE succeeds', annUpdate.status === 200 && annUpdate.data.announcement.title.includes('已更新'));

    const bootWithAnn = await apiReq(baseUrl, '/api/client/bootstrap');
    check('Bootstrap includes active announcement', (bootWithAnn.data.announcements || []).some((a) => a.id === annId));

    const wsMarqueeP = wsA.waitFor((m) => m.t === 'ops_marquee' && m.title === '实时跑马灯测试');
    const mqRes = await apiReq(baseUrl, '/api/admin/announcements/broadcast-marquee', {
      method: 'POST',
      token: roleTokens.ops,
      body: { title: '实时跑马灯测试', content: '风情港烟花秀即将开启！', badge: '紧急播报', durationSec: 12 },
    });
    check('Broadcast marquee API succeeds', mqRes.status === 200 && mqRes.data.delivered >= 2);
    await wsMarqueeP;
    check('WS client receives ops_marquee push', true);

    const annDel = await apiReq(baseUrl, `/api/admin/announcements/${annId}`, { method: 'DELETE', token: roleTokens.ops });
    check('Announcement DELETE succeeds', annDel.status === 200 && annDel.data.deleted === true);

    // System Mail (global confirm + targeted + claim + duplicate protection)
    const mailGlobalNoConfirm = await apiReq(baseUrl, '/api/admin/mails', {
      method: 'POST',
      token: roleTokens.ops,
      body: { scope: 'all', title: '全服补偿', body: '补偿礼包', attachments: { coins: 120 } },
    });
    check('Global system mail without CONFIRM returns 400 confirm_required',
      mailGlobalNoConfirm.status === 400 && mailGlobalNoConfirm.data.code === 'confirm_required');

    const wsMailNewP = wsA.waitFor((m) => m.t === 'ops_mail_new' && m.title === '全服维护补偿');
    const mailGlobalRes = await apiReq(baseUrl, '/api/admin/mails', {
      method: 'POST',
      token: roleTokens.ops,
      body: { scope: 'all', title: '全服维护补偿', body: '感谢耐心等待，送上柳币与经验！', attachments: { coins: 150, xp: 50 }, confirmPhrase: 'CONFIRM' },
    });
    check('Global system mail sends with CONFIRM', mailGlobalRes.status === 200 && Boolean(mailGlobalRes.data.mail?.id));
    await wsMailNewP;
    check('Online player receives ops_mail_new push', true);

    const mailTargetedRes = await apiReq(baseUrl, '/api/admin/mails', {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { scope: 'targeted', targetUserIds: [playerA.id], title: '定向专属补发', body: '仅甲玩家可见', attachments: { coins: 88, vehicles: ['vespa'] } },
    });
    check('Targeted system mail sends without global confirm', mailTargetedRes.status === 200 && Boolean(mailTargetedRes.data.mail?.id));
    const targetMailId = mailTargetedRes.data.mail.id;

    const mailsA = await apiReq(baseUrl, '/api/client/mails', { token: playerA.token });
    const mailsB = await apiReq(baseUrl, '/api/client/mails', { token: playerB.token });
    check('Targeted mail visible only to target player',
      (mailsA.data.items || []).some((m) => m.id === targetMailId) &&
      !(mailsB.data.items || []).some((m) => m.id === targetMailId));

    const readMailRes = await apiReq(baseUrl, `/api/client/mails/${targetMailId}/read`, { method: 'POST', token: playerA.token });
    check('Client marks mail read', readMailRes.status === 200 && readMailRes.data.ok);

    const claimMail1 = await apiReq(baseUrl, `/api/client/mails/${targetMailId}/claim`, { method: 'POST', token: playerA.token });
    check('Client claims mail attachments & credits coins/vehicle',
      claimMail1.status === 200 && claimMail1.data.ok && Number(claimMail1.data.profile?.coins) >= 688 &&
      (claimMail1.data.profile?.unlockedVehicles || []).includes('vespa'));

    const claimMailDup = await apiReq(baseUrl, `/api/client/mails/${targetMailId}/claim`, { method: 'POST', token: playerA.token });
    check('Duplicate mail claim rejected (idempotency)', claimMailDup.status >= 400 && !claimMailDup.data.ok);

    // Version push
    const wsVerP = wsA.waitFor((m) => m.t === 'ops_version' && m.latestVersion === 'v20991231-test');
    const verRes = await apiReq(baseUrl, '/api/admin/ops/version', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { latestVersion: 'v20991231-test', minVersion: 'v20260101-00000000', message: '发现新版本请刷新', forceRefresh: false },
    });
    check('Version push API succeeds', verRes.status === 200 && verRes.data.version.latestVersion === 'v20991231-test');
    await wsVerP;
    check('WS receives ops_version push', true);
    // Reset version back so game client banner does not clutter screenshot
    await apiReq(baseUrl, '/api/admin/ops/version', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { latestVersion: '', minVersion: '', forceRefresh: false },
    });

    // Feature Flags push + WS chat/rush/sg enforcement
    const wsFlagsOffP = wsA.waitFor((m) => m.t === 'ops_flags' && m.flags?.chat_world === false && m.flags?.river_rush === false && m.flags?.street_games === false);
    const flagsOffRes = await apiReq(baseUrl, '/api/admin/ops/feature-flags', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { flags: { chat_world: false, river_rush: false, street_games: false, o2o_coupons: false } },
    });
    check('Feature flags disable API succeeds', flagsOffRes.status === 200 && flagsOffRes.data.flags.river_rush === false);
    await wsFlagsOffP;
    check('WS receives ops_flags push', true);

    const chatDisErrP = wsA.waitFor((m) => m.t === 'err' && m.code === 'feature_disabled');
    wsA.send({ t: 'c', scope: 'world', text: '关停期间发世界聊天' });
    await chatDisErrP;
    check('Feature flag chat_world=false blocks WS world chat (feature_disabled)', true);

    const rushDisErrP = wsA.waitFor((m) => m.t === 'err' && m.code === 'feature_disabled');
    wsA.send({ t: 'rush', action: 'join_rally', mode: 'party' });
    await rushDisErrP;
    check('Feature flag river_rush=false blocks WS rush join_rally (feature_disabled)', true);

    const sgDisErrP = wsA.waitFor((m) => m.t === 'err' && m.code === 'feature_disabled');
    wsA.send({ t: 'sg', op: 'busk', active: true });
    await sgDisErrP;
    check('Feature flag street_games=false blocks WS sg busk (feature_disabled)', true);

    const wsFlagsOnP = wsA.waitFor((m) => m.t === 'ops_flags' && m.flags?.chat_world === true && m.flags?.river_rush === true);
    await apiReq(baseUrl, '/api/admin/ops/feature-flags', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { flags: { chat_world: true, river_rush: true, street_games: true, o2o_coupons: true } },
    });
    await wsFlagsOnP;
    check('Feature flags re-enabled cleanly', true);

    // =========================================================================
    // 3. Player GM, Snapshots, 409 stale_revision, gm_save_sync, Rollback, Punishments, Reg/Invites
    // =========================================================================
    section('3. Player GM, Save Edit / 409 Stale Revision / Rollback, Punishments & Invites');

    const searchA = await apiReq(baseUrl, '/api/admin/players?q=e2e_player_a', { token: roleTokens.gm_support });
    const foundA = (searchA.data.items || []).find((u) => u.id === playerA.id);
    check('Player GM search finds playerA without exposing progress_json / photoDataUrl',
      searchA.status === 200 && Boolean(foundA) && !('progress_json' in foundA) && !JSON.stringify(foundA).includes('AAAA'));

    const detailNoPhoto = await apiReq(baseUrl, `/api/admin/players/${playerA.id}`, { token: roleTokens.gm_support });
    const revBeforeGm = Number(detailNoPhoto.data.save?.saveRevision || 0);
    const coinsBeforeGm = Number(detailNoPhoto.data.save?.progress?.coins || 0);
    check('Player detail omits large photo by default & includes citizenMeta',
      detailNoPhoto.status === 200 &&
      !detailNoPhoto.data.save?.progress?.idCard?.photoDataUrl &&
      detailNoPhoto.data.citizenMeta?.userId === playerA.id &&
      typeof detailNoPhoto.data.citizenMeta?.title === 'string');

    const saveNoConfirm = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/save`, {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { patch: { coins: 8888 } },
    });
    check('GM save edit without CONFIRM returns 400 confirm_required',
      saveNoConfirm.status === 400 && saveNoConfirm.data.code === 'confirm_required');

    const wsGmSyncP = wsA.waitFor((m) => m.t === 'gm_save_sync' && m.saveRevision > revBeforeGm);
    const gmSaveRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/save`, {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { patch: { coins: 8888, level: 8, unlockedVehicles: ['ninebot', 'ae86'] }, reason: 'e2e_gm_adjust', confirmPhrase: 'CONFIRM' },
    });
    check('GM save edit succeeds, bumps saveRevision & creates auto snapshot',
      gmSaveRes.status === 200 && gmSaveRes.data.ok && gmSaveRes.data.saveRevision > revBeforeGm && Boolean(gmSaveRes.data.snapshotId));
    const snapId = gmSaveRes.data.snapshotId;
    await wsGmSyncP;
    check('Online player receives live gm_save_sync packet', true);

    // 409 stale_revision on both /api/profile/save and /api/save
    const staleProfileSave = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: revBeforeGm, profile: { initialized: true, name: '柳江测试甲', coins: 1 } },
    });
    check('/api/profile/save rejects stale baseRevision with 409 stale_revision & returns authoritative profile',
      staleProfileSave.status === 409 && staleProfileSave.data.code === 'stale_revision' && staleProfileSave.data.profile?.coins === 8888);

    const staleBeaconSave = await apiReq(baseUrl, '/api/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: revBeforeGm, profile: { coins: 2 } },
    });
    check('/api/save rejects stale baseRevision with 409 stale_revision',
      staleBeaconSave.status === 409 && staleBeaconSave.data.code === 'stale_revision');

    // Rollback (400 without confirm, then 200 with CONFIRM + gm_save_sync)
    const rbNoConfirm = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/rollback`, {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { snapshotId: snapId },
    });
    check('GM rollback without CONFIRM returns 400 confirm_required',
      rbNoConfirm.status === 400 && rbNoConfirm.data.code === 'confirm_required');

    const wsRbSyncP = wsA.waitFor((m) => m.t === 'gm_save_sync' && String(m.reason || '').includes('gm_rollback'));
    const rbRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/rollback`, {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { snapshotId: snapId, confirmPhrase: 'CONFIRM' },
    });
    check('GM rollback restores previous coins & creates safety snapshot',
      rbRes.status === 200 && rbRes.data.ok && Number(rbRes.data.profile?.coins) === coinsBeforeGm && Boolean(rbRes.data.safetySnapshotId));
    await wsRbSyncP;
    check('Online player receives gm_save_sync after rollback', true);

    // Mute / Unmute / Force-Rename / Kick / Ban / Unban
    const muteRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/mute`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { minutes: 15, reason: 'e2e_mute' },
    });
    check('Admin mutes playerA', muteRes.status === 200 && muteRes.data.mutedUntil > Date.now());
    const mutedChatErrP = wsA.waitFor((m) => m.t === 'err' && m.code === 'muted');
    wsA.send({ t: 'c', scope: 'world', text: '禁言期间发话' });
    await mutedChatErrP;
    check('Muted player blocked on WS chat', true);
    await apiReq(baseUrl, `/api/admin/players/${playerA.id}/mute`, { method: 'POST', token: roleTokens.moderator, body: { minutes: 0 } });

    const frSelfP = wsA.waitFor((m) => m.t === 'self_profile' && m.forceRenameNotice === true);
    const frRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/force-rename`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { reason: '测试强制改名' },
    });
    check('Admin force-rename resets name & grants rename chance',
      frRes.status === 200 && frRes.data.safeName.startsWith('柳州市民_') && frRes.data.renameChances >= 1);
    await frSelfP;
    check('WS receives self_profile forceRenameNotice', true);

    const kickEvtP = wsA.waitFor((m) => m.t === 'ops_kick' && m.code === 'gm_kick');
    const kickCloseP = wsA.waitClose(4000);
    const kickRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/kick`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { reason: 'e2e_kick' },
    });
    check('Admin kick succeeds', kickRes.status === 200 && kickRes.data.kicked === true);
    await kickEvtP;
    const kickClosed = await kickCloseP;
    check('Kicked player receives ops_kick & closes cleanly', kickClosed.code === 4003);

    // Reconnect wsA for Ban test
    wsA = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerA.token, x: -450, y: 8.2, z: 435, yaw: 0 }));
    const longBanNoConfirm = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/ban`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { permanent: true, reason: '长期封禁测试' },
    });
    check('Permanent/long ban without CONFIRM returns 400 confirm_required',
      longBanNoConfirm.status === 400 && longBanNoConfirm.data.code === 'confirm_required');

    const banKickP = wsA.waitFor((m) => m.t === 'ops_kick' && m.code === 'banned');
    const banCloseP = wsA.waitClose(4000);
    const banRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/ban`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { permanent: true, reason: '外挂测试封禁', confirmPhrase: 'CONFIRM' },
    });
    check('Admin permanent ban succeeds with CONFIRM', banRes.status === 200 && banRes.data.bannedUntil > Date.now());
    await banKickP;
    const banClosed = await banCloseP;
    check('Banned player receives ops_kick(banned) & WS close 4004', banClosed.code === 4004);

    const loginBanned403 = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e_player_a', password: 'password123' },
    });
    check('Banned player login blocked with 403 code=banned', loginBanned403.status === 403 && loginBanned403.data.code === 'banned');

    const unbanRes = await apiReq(baseUrl, `/api/admin/players/${playerA.id}/ban`, {
      method: 'POST',
      token: roleTokens.moderator,
      body: { hours: 0, permanent: false },
    });
    check('Admin unbans playerA', unbanRes.status === 200 && unbanRes.data.bannedUntil === 0);
    const loginAfterUnban = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e_player_a', password: 'password123' },
    });
    check('Unbanned playerA logs in again (200)', loginAfterUnban.status === 200 && Boolean(loginAfterUnban.data.token));
    playerA.token = loginAfterUnban.data.token;
    wsA = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerA.token, x: -450, y: 8.2, z: 435, yaw: 0 }));

    // Registration open / closed / invite + invite batch & disable
    await apiReq(baseUrl, '/api/admin/ops/registration', {
      method: 'PUT',
      token: roleTokens.gm_support,
      body: { mode: 'open', closed: false },
    });
    const regOpenUser = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_open_user', password: 'password123' },
    });
    check('Open registration allows signup without invite code', regOpenUser.status === 200 && regOpenUser.data.ok);

    await apiReq(baseUrl, '/api/admin/ops/registration', {
      method: 'PUT',
      token: roleTokens.gm_support,
      body: { mode: 'invite', closed: true, notice: '测试暂停注册' },
    });
    const regClosedUser = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_closed_user', password: 'password123', inviteCode: 'LZ2026' },
    });
    check('Closed registration rejects signup with 403 registration_closed',
      regClosedUser.status === 403 && regClosedUser.data.code === 'registration_closed');

    await apiReq(baseUrl, '/api/admin/ops/registration', {
      method: 'PUT',
      token: roleTokens.gm_support,
      body: { mode: 'invite', closed: false, notice: '' },
    });
    const invBatch = await apiReq(baseUrl, '/api/admin/invites/batch', {
      method: 'POST',
      token: roleTokens.gm_support,
      body: { count: 2, prefix: 'E2E', maxUses: 1, label: '自动化测试批次' },
    });
    check('Invite batch creates 2 single-use codes', invBatch.status === 200 && invBatch.data.codes?.length === 2);
    const [invCode0, invCode1] = invBatch.data.codes.map((c) => c.code);

    const regWithInv0 = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_inv_u1', password: 'password123', inviteCode: invCode0 },
    });
    check('Generated invite code registers cleanly', regWithInv0.status === 200);
    const regWithInv0Again = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_inv_u2', password: 'password123', inviteCode: invCode0 },
    });
    check('Exhausted maxUses=1 invite code rejected', regWithInv0Again.status >= 400);

    const invDisable = await apiReq(baseUrl, `/api/admin/invites/${encodeURIComponent(invCode1)}`, {
      method: 'PATCH',
      token: roleTokens.gm_support,
      body: { disabled: true },
    });
    check('Admin disables invite code', invDisable.status === 200 && invDisable.data.invite?.disabled === true);
    const regWithDisabledInv = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'e2e_inv_u3', password: 'password123', inviteCode: invCode1 },
    });
    check('Disabled invite code rejected on registration', regWithDisabledInv.status >= 400);

    // =========================================================================
    // 4. Live Chat Buffer, Chat Lock, Dynamic Words (block & mask), Reports -> Linked Penalty + Reply Mail
    // =========================================================================
    section('4. Live Chat, Chat Lock, Dynamic Words (block/mask) & Report Tickets');

    const cleanBroadcastP = wsA.waitFor((m) => m.t === 'c' && m.text === '柳州螺蛳粉真香');
    wsB.send({ t: 'c', scope: 'world', text: '柳州螺蛳粉真香' });
    await cleanBroadcastP;

    const chatLive = await apiReq(baseUrl, '/api/admin/moderation/chat-live?limit=50', { token: roleTokens.moderator });
    check('Live chat buffer records world chat message',
      chatLive.status === 200 && (chatLive.data.items || []).some((m) => m.text === '柳州螺蛳粉真香'));

    const lockOn = await apiReq(baseUrl, '/api/admin/moderation/chat-lock', {
      method: 'POST',
      token: roleTokens.moderator,
      body: { locked: true },
    });
    check('Chat lock enabled', lockOn.status === 200 && lockOn.data.locked === true);

    await sleep(1100);
    const lockedErrP = wsB.waitFor((m) => m.t === 'err' && m.code === 'world_chat_locked');
    wsB.send({ t: 'c', scope: 'world', text: '锁聊期间消息' });
    await lockedErrP;
    check('Locked world chat rejects normal player with world_chat_locked', true);

    await apiReq(baseUrl, '/api/admin/moderation/chat-lock', {
      method: 'POST',
      token: roleTokens.moderator,
      body: { locked: false },
    });

    // Dynamic word: block
    const addBlockWord = await apiReq(baseUrl, '/api/admin/moderation/words', {
      method: 'POST',
      token: roleTokens.moderator,
      body: { term: '特供测试拦截词', mode: 'block', category: 'spam' },
    });
    check('Dynamic block word created & hot-reloaded', addBlockWord.status === 200 && Boolean(addBlockWord.data.word?.id));

    await sleep(1100);
    const dynBlockErrP = wsB.waitFor((m) => m.t === 'err' && m.code === 'moderation_blocked');
    wsB.send({ t: 'c', scope: 'world', text: '发一句特供测试拦截词试试' });
    await dynBlockErrP;
    check('Hot-reloaded dynamic block word intercepts WS chat immediately', true);

    // Dynamic word: mask (***)
    const addMaskWord = await apiReq(baseUrl, '/api/admin/moderation/words', {
      method: 'POST',
      token: roleTokens.moderator,
      body: { term: '隐藏测试词', mode: 'mask', category: 'ad' },
    });
    check('Dynamic mask word created & hot-reloaded', addMaskWord.status === 200 && Boolean(addMaskWord.data.word?.id));

    await sleep(1100);
    const maskedMsgP = wsA.waitFor((m) => m.t === 'c' && String(m.text || '').includes('***'));
    wsB.send({ t: 'c', scope: 'world', text: '前面隐藏测试词后面' });
    const maskedMsg = await maskedMsgP;
    check('Hot-reloaded dynamic mask word replaces term with *** in broadcast',
      maskedMsg.text.includes('***') && !maskedMsg.text.includes('隐藏测试词'), maskedMsg.text);

    const modLogsRes = await apiReq(baseUrl, '/api/admin/moderation/logs?limit=30', { token: roleTokens.moderator });
    check('Moderation logs record block & mask hits',
      modLogsRes.status === 200 && (modLogsRes.data.items || []).length >= 1);

    // Report ticket -> resolve with linked mute penalty + reply mail
    const submitRep = await apiReq(baseUrl, '/api/client/report', {
      method: 'POST',
      token: playerA.token,
      body: {
        category: 'chat',
        targetUserId: playerB.id,
        targetNick: '柳江测试乙',
        reason: '自动化举报测试：刷屏广告',
        evidence: { snippet: '刷屏广告示例' },
      },
    });
    check('Player submits report ticket', submitRep.status === 200 && Boolean(submitRep.data.report?.id));
    const reportId = submitRep.data.report.id;

    const openReps = await apiReq(baseUrl, '/api/admin/reports?status=open', { token: roleTokens.moderator });
    check('Admin lists open report ticket', (openReps.data.items || []).some((r) => r.id === reportId));

    const wsReplyMailP = wsA.waitFor((m) => m.t === 'ops_mail_new' && m.title === '举报核实反馈');
    const resolveRep = await apiReq(baseUrl, `/api/admin/reports/${reportId}`, {
      method: 'PATCH',
      token: roleTokens.moderator,
      body: {
        status: 'resolved',
        resolutionNote: '核实违规，已禁言 10 分钟并回信',
        penalty: { type: 'mute', minutes: 10, reason: '举报核实禁言' },
        replyMail: { title: '举报核实反馈', body: '感谢维护柳州社区秩序！', attachments: { coins: 30 } },
      },
    });
    check('Admin resolves report with linked mute penalty & reply mail',
      resolveRep.status === 200 && resolveRep.data.report?.status === 'resolved' &&
      resolveRep.data.penaltyResult?.type === 'mute' && Boolean(resolveRep.data.replyMailResult?.mailId));
    await wsReplyMailP;
    check('Reporter receives reply mail notification', true);

    await sleep(1100);
    const bMutedByRepP = wsB.waitFor((m) => m.t === 'err' && m.code === 'muted');
    wsB.send({ t: 'c', scope: 'world', text: '被举报联动禁言后发言' });
    await bMutedByRepP;
    check('Reported target player is immediately muted on WS', true);
    // Unmute B
    await apiReq(baseUrl, `/api/admin/players/${playerB.id}/mute`, { method: 'POST', token: roleTokens.moderator, body: { minutes: 0 } });

    // =========================================================================
    // 5. Dashboard Metrics, Uncapped Map Players, Async DB Backup, Client JS Error Dedupe & Resolve
    // =========================================================================
    section('5. Dashboard Metrics, Uncapped Map Players, Async Backup & Client Errors');

    const errPayload = {
      message: 'TypeError: Cannot read properties of undefined (reading e2eTestProp)',
      stack: 'TypeError: e2eTestProp\n    at testFn (/src/main.js:123:45)',
      buildVersion: buildMeta.buildVersion,
      context: { district: '风情港', quality: 'balanced', mode: 'foot' },
    };
    const errLog1 = await apiReq(baseUrl, '/api/telemetry/client-error', { method: 'POST', token: playerA.token, body: errPayload });
    const errLog2 = await apiReq(baseUrl, '/api/telemetry/client-error', { method: 'POST', token: playerB.token, body: errPayload });
    check('Client JS error telemetry logs duplicate occurrences', errLog1.status === 200 && errLog2.status === 200);

    const errList = await apiReq(baseUrl, '/api/admin/errors?resolved=false', { token: roleTokens.ops });
    const dedupErr = (errList.data.items || []).find((e) => String(e.message || '').includes('e2eTestProp'));
    check('Client JS errors deduplicated by signature with count >= 2',
      Boolean(dedupErr && Number(dedupErr.occurrences || dedupErr.count || 0) >= 2), JSON.stringify(dedupErr || {}));

    const errResolve = await apiReq(baseUrl, `/api/admin/errors/${encodeURIComponent(dedupErr.signature)}`, {
      method: 'PATCH',
      token: roleTokens.ops,
      body: { resolved: true },
    });
    check('Admin resolves client JS error signature', errResolve.status === 200 && errResolve.data.ok);

    // Log a second unresolved error so dashboard screenshot has something visible
    await apiReq(baseUrl, '/api/telemetry/client-error', {
      method: 'POST',
      token: playerA.token,
      body: { message: 'DemoWarning: WebGL context hint test', stack: 'at Demo (/src/engine/SceneEngine.js:10:1)', buildVersion: buildMeta.buildVersion },
    });

    const mapPlayers = await apiReq(baseUrl, '/api/admin/map/players', { token: roleTokens.ops });
    check('Uncapped /api/admin/map/players returns all 4 online WS players with coords',
      mapPlayers.status === 200 && mapPlayers.data.count === 4 && mapPlayers.data.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z)));

    const backupRes = await apiReq(baseUrl, '/api/admin/system/backup', { method: 'POST', token: roleTokens.ops, body: {} });
    check('Async DB backup creates non-empty backup file in temp DATA_DIR',
      backupRes.status === 200 && backupRes.data.ok && backupRes.data.sizeBytes > 0 &&
      backupRes.data.path.startsWith(tmpDir) && fs.existsSync(backupRes.data.path));

    const dashRes = await apiReq(baseUrl, '/api/admin/dashboard?days=14', { token: roleTokens.ops });
    check('Dashboard returns metrics, retention, 14-day series, live health, dbStats & backups',
      dashRes.status === 200 && dashRes.data.ok &&
      dashRes.data.live?.onlineTotal === 4 &&
      Array.isArray(dashRes.data.metrics?.dailySeries || dashRes.data.metrics?.series) &&
      dashRes.data.metrics?.retention !== undefined &&
      (dashRes.data.backups || []).length >= 1);

    // =========================================================================
    // 6. World Director Persistence, Economy, Treasures, LB Anti-Resurrection & Season Settle
    // =========================================================================
    section('6. World Director, Economy, Treasures, Leaderboard Anti-Resurrection & Season Settle');

    const wsWorldP = wsA.waitFor((m) => m.t === 'world_env' && m.weatherId === 'heavy_rain' && m.weatherLocked === true);
    const worldRes = await apiReq(baseUrl, '/api/admin/world/env', {
      method: 'PUT',
      token: roleTokens.ops,
      body: {
        weatherId: 'heavy_rain',
        weatherLocked: true,
        timeHours: 20.5,
        timePaused: true,
        cycleDurationSec: 1200,
        otherworldMode: 'force_off',
        pulseOverride: { id: 'e2e_fest', title: '柳江电音夜', bonusMult: 2, bonusCategories: ['*'], durationMin: 30 },
      },
    });
    check('World director env update succeeds', worldRes.status === 200 && worldRes.data.config.weatherId === 'heavy_rain');
    await wsWorldP;
    check('WS receives world_env admin override', true);

    const wsEconP = wsA.waitFor((m) => m.t === 'ops_economy' && m.economy?.globalCoinMult === 2.5);
    const econRes = await apiReq(baseUrl, '/api/admin/world/economy', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { globalCoinMult: 2.5, globalXpMult: 1.8, fishingRareBonusPct: 45, byCategory: { fishing: 2, stall: 1.5 } },
    });
    check('Economy multipliers update succeeds', econRes.status === 200 && econRes.data.economy.globalCoinMult === 2.5);
    await wsEconP;
    check('WS receives ops_economy push', true);

    // Dynamic Treasures CRUD + WS push
    const wsTrAddP = wsA.waitFor((m) => m.t === 'ops_treasures' && Array.isArray(m.treasures) && m.treasures.some((t) => t.title === '风情港限定宝箱'));
    const trCreate = await apiReq(baseUrl, '/api/admin/world/treasures', {
      method: 'POST',
      token: roleTokens.ops,
      body: { title: '风情港限定宝箱', district: '风情港', x: -452, y: 8, z: 438, coins: 388, active: true },
    });
    check('Dynamic treasure CREATE succeeds', trCreate.status === 200 && Boolean(trCreate.data.treasure?.id));
    const trId = trCreate.data.treasure.id;
    await wsTrAddP;
    check('WS receives ops_treasures on create', true);

    const trUpdate = await apiReq(baseUrl, `/api/admin/world/treasures/${trId}`, {
      method: 'PUT',
      token: roleTokens.ops,
      body: { coins: 588 },
    });
    check('Dynamic treasure UPDATE succeeds', trUpdate.status === 200 && trUpdate.data.treasure.coins === 588);

    const trList = await apiReq(baseUrl, '/api/admin/world/treasures', { token: roleTokens.ops });
    check('Dynamic treasure LIST contains created treasure', (trList.data.items || []).some((t) => t.id === trId));

    const wsTrDelP = wsA.waitFor((m) => m.t === 'ops_treasures' && !(m.treasures || []).some((t) => t.id === trId));
    const trDel = await apiReq(baseUrl, `/api/admin/world/treasures/${trId}`, { method: 'DELETE', token: roleTokens.ops });
    check('Dynamic treasure DELETE succeeds', trDel.status === 200 && trDel.data.deleted === true);
    await wsTrDelP;
    check('WS receives ops_treasures on delete', true);

    // Leaderboard anti-resurrection (net_worth & river_rush) + Season settlement -> reward mail
    const currentRevisionA = async () => (await apiReq(baseUrl, '/api/auth/me', { token: playerA.token })).data.saveRevision;
    const saveHighCoinsA = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: await currentRevisionA(), profile: { initialized: true, coins: 66000 } },
    });
    check('PlayerA high coins save populates net_worth leaderboard', saveHighCoinsA.status === 200);

    const lbSubA = await apiReq(baseUrl, '/api/leaderboard/submit', {
      method: 'POST',
      token: playerA.token,
      body: { board: 'river_rush', score: 38.5, meta: { mode: 'party', falls: 0 } },
    });
    const lbSubB = await apiReq(baseUrl, '/api/leaderboard/submit', {
      method: 'POST',
      token: playerB.token,
      body: { board: 'river_rush', score: 49.2, meta: { mode: 'party', falls: 1 } },
    });
    check('Players A & B submit river_rush scores', lbSubA.status === 200 && lbSubB.status === 200);

    const nwBefore = await apiReq(baseUrl, '/api/admin/leaderboards?boardId=net_worth&periodKey=all', { token: roleTokens.ops });
    check('PlayerA appears on net_worth all leaderboard before deletion',
      (nwBefore.data.items || []).some((e) => e.userId === playerA.id));

    // Delete playerA from net_worth (all) -> writes anti-resurrection exclusion
    const wsLbInvP = wsA.waitFor((m) => m.t === 'leaderboard_invalidated' && m.boardId === 'net_worth');
    const delNwA = await apiReq(baseUrl, '/api/admin/leaderboards/entry', {
      method: 'DELETE',
      token: roleTokens.ops,
      body: { boardId: 'net_worth', periodKey: 'all', userId: playerA.id, reason: 'e2e_anti_resurrect' },
    });
    check('Admin deletes playerA net_worth entry', delNwA.status === 200 && delNwA.data.ok);
    await wsLbInvP;
    check('WS receives leaderboard_invalidated push', true);

    // PlayerA saves even higher coins -> MUST NOT resurrect on net_worth all!
    const postRemovalSave = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: await currentRevisionA(), profile: { initialized: true, coins: 88000 } },
    });
    if (postRemovalSave.status !== 200) throw Error('Leaderboard test save failed (88000)');
    const nwAfterSave = await apiReq(baseUrl, '/api/admin/leaderboards?boardId=net_worth&periodKey=all', { token: roleTokens.ops });
    check('Leaderboard anti-resurrection blocks playerA re-entry after /api/profile/save',
      !(nwAfterSave.data.items || []).some((e) => e.userId === playerA.id));

    const exclList = await apiReq(baseUrl, '/api/admin/leaderboards/exclusions?boardId=net_worth', { token: roleTokens.ops });
    check('Leaderboard exclusions list records playerA exclusion',
      (exclList.data.items || []).some((e) => e.userId === playerA.id && e.boardId === 'net_worth'));

    // Season settlement: 400 without confirm, then 200 with CONFIRM -> sends reward mail to playerA & playerB
    const settleNoConfirm = await apiReq(baseUrl, '/api/admin/leaderboards/settle', {
      method: 'POST',
      token: roleTokens.ops,
      body: { boardId: 'river_rush', periodKey: 'weekly', title: '冲关S1赛季', rewardRules: [{ rankFrom: 1, rankTo: 3, coins: 500 }], resetBoard: true },
    });
    check('Season settlement without CONFIRM returns 400 confirm_required',
      settleNoConfirm.status === 400 && settleNoConfirm.data.code === 'confirm_required');

    const settleOk = await apiReq(baseUrl, '/api/admin/leaderboards/settle', {
      method: 'POST',
      token: roleTokens.ops,
      body: {
        boardId: 'river_rush',
        periodKey: 'weekly',
        title: '冲关S1赛季',
        rewardRules: [{ rankFrom: 1, rankTo: 3, label: 'S1 冲关王者奖', attachments: { coins: 500 } }],
        resetBoard: true,
        confirmPhrase: 'CONFIRM',
      },
    });
    check('Season settlement archives season, resets weekly board & sends reward mail',
      settleOk.status === 200 && settleOk.data.ok && settleOk.data.mailsSentCount >= 1 && settleOk.data.rewardedUsersCount >= 2 && settleOk.data.resetCount >= 2);

    const mailsBAfterSettle = await apiReq(baseUrl, '/api/client/mails', { token: playerB.token });
    check('Season settlement reward mail delivered to playerB inbox',
      (mailsBAfterSettle.data.items || []).some((m) => String(m.title || '').includes('S1 冲关王者奖')));

    const seasonsList = await apiReq(baseUrl, '/api/admin/leaderboards/seasons?boardId=river_rush', { token: roleTokens.ops });
    check('Season archive recorded in /api/admin/leaderboards/seasons',
      (seasonsList.data.items || []).some((s) => s.title === '冲关S1赛季'));

    // =========================================================================
    // SERVER RESTART PERSISTENCE VERIFICATION (World Director + Anti-Resurrection)
    // =========================================================================
    section('6b. Server Restart Persistence (World Director & LB Anti-Resurrection)');
    closeAllSockets();
    await srv.stop();

    port = await findFreePort();
    srv = await startIsolatedServer({ dataDir: tmpDir, port });
    baseUrl = srv.baseUrl;
    wsUrl = srv.wsUrl;

    const bootAfterRestart = await apiReq(baseUrl, '/api/client/bootstrap');
    check('World Director env persists across server restart (weatherId=heavy_rain, locked, paused, force_off)',
      bootAfterRestart.status === 200 &&
      bootAfterRestart.data.worldDirector?.weatherId === 'heavy_rain' &&
      bootAfterRestart.data.worldDirector?.weatherLocked === true &&
      bootAfterRestart.data.worldDirector?.timePaused === true &&
      bootAfterRestart.data.worldDirector?.otherworldMode === 'force_off' &&
      bootAfterRestart.data.worldEnv?.weatherId === 'heavy_rain');

    // Trigger another save after restart and verify playerA STILL does NOT resurrect on net_worth!
    const postRestartSave = await apiReq(baseUrl, '/api/profile/save', {
      method: 'POST',
      token: playerA.token,
      body: { baseRevision: await currentRevisionA(), profile: { initialized: true, coins: 99000 } },
    });
    if (postRestartSave.status !== 200) throw Error('Leaderboard test save failed (99000)');
    const nwAfterRestart = await apiReq(baseUrl, '/api/admin/leaderboards?boardId=net_worth&periodKey=all', { token: roleTokens.ops });
    check('Leaderboard anti-resurrection holds across server restart & post-restart save',
      !(nwAfterRestart.data.items || []).some((e) => e.userId === playerA.id));

    // Reconnect WS clients for Module 7 & Live Heatmap screenshots
    wsA = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerA.token, x: -450, y: 8.2, z: 435, yaw: 0 }));
    wsB = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerB.token, x: 1120, y: 8.0, z: -560, yaw: 1.2 }));
    wsWl = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerWl.token, x: 2560, y: 8.0, z: -1040, yaw: 0.4 }));
    wsAuthor = trackWs(await connectWs(wsUrl, { t: 'hello', token: playerAuthor.token, x: -490, y: 8.0, z: -320, yaw: 2.1 }));

    // =========================================================================
    // 7. Binary Media Upload, Range 206, Path Traversal 403, 16 Ad Slots, O2O Merchant/Coupon/Redeem/Analytics
    // =========================================================================
    section('7. Media Upload (206/403), 16 Ad Slots, O2O Merchants, Coupons & Analytics');

    const pngBuf = makeTestPngBuffer();
    const upRes = await apiReq(baseUrl, '/api/admin/media/upload', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      headers: { 'Content-Type': 'image/png', 'X-File-Name': 'e2e-banner.png' },
      body: pngBuf,
    });
    check('Binary media upload (image/png) succeeds',
      upRes.status === 200 && upRes.data.ok && String(upRes.data.url || '').startsWith('/media/uploads/') && upRes.data.size === pngBuf.byteLength);

    const rangeResp = await fetch(`${baseUrl}${upRes.data.url}`, { headers: { Range: 'bytes=0-15' } });
    const rangeBytes = Buffer.from(await rangeResp.arrayBuffer());
    check('Uploaded media supports Range: bytes=0-15 HTTP 206 streaming',
      rangeResp.status === 206 &&
      rangeResp.headers.get('content-range') === `bytes 0-15/${pngBuf.byteLength}` &&
      rangeBytes.byteLength === 16 &&
      rangeBytes.equals(pngBuf.subarray(0, 16)));

    const trav1 = await fetch(`${baseUrl}/media/uploads/..%2Fliuzhou.db`);
    const trav2 = await fetch(`${baseUrl}/media/uploads/.secret.png`);
    const trav3 = await fetch(`${baseUrl}/media/uploads/sub%2Ffile.png`);
    check('Media upload route blocks path traversal with 403',
      trav1.status === 403 && trav2.status === 403 && trav3.status === 403,
      `statuses=${trav1.status},${trav2.status},${trav3.status}`);

    // 16 Ad Slots & Campaign Priority + WS push
    const slotsRes = await apiReq(baseUrl, '/api/admin/ads/slots', { token: roleTokens.o2o_ops });
    check('16 3D ad slots seeded & returned', slotsRes.status === 200 && (slotsRes.data.items || []).length === 16);

    const campLow = await apiReq(baseUrl, '/api/admin/ads/campaigns', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: { slotId: 'mixc_west_led', title: '低优先级排期', mediaType: 'image', mediaUrl: upRes.data.url, headline: 'LOW', priority: 10, active: true },
    });
    const wsAdPushP = wsA.waitFor((m) => m.t === 'ops_ads' && Array.isArray(m.campaigns) && m.campaigns.some((c) => c.title === '高优先级万象城主屏'));
    const campHigh = await apiReq(baseUrl, '/api/admin/ads/campaigns', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: { slotId: 'mixc_west_led', title: '高优先级万象城主屏', mediaType: 'image', mediaUrl: upRes.data.url, headline: '万象城夏日潮玩节', priority: 50, active: true },
    });
    check('Ad campaigns created with priority', campLow.status === 200 && campHigh.status === 200);
    await wsAdPushP;
    check('WS receives ops_ads push on campaign create', true);

    const bootAds = await apiReq(baseUrl, '/api/client/bootstrap');
    const mixcWinner = (bootAds.data.ads || []).find((a) => a.slotId === 'mixc_west_led');
    check('Higher-priority campaign (50 > 10) wins active slot in bootstrap',
      mixcWinner && mixcWinner.id === campHigh.data.campaign.id);

    // O2O Merchant & Coupon CRUD + WS push
    const wsMerchP = wsA.waitFor((m) => m.t === 'ops_merchants' && Array.isArray(m.merchants) && m.merchants.some((x) => x.name === '窑埠老字号酸嘢'));
    const merchCreate = await apiReq(baseUrl, '/api/admin/o2o/merchants', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: {
        name: '窑埠老字号酸嘢',
        category: '柳州美食',
        district: '窑埠古镇',
        address: '窑埠古镇江畔步行街 18 号',
        description: '现切青芒木瓜配秘制辣椒盐',
        x: 1118,
        y: 0,
        z: -555,
        radius: 16,
        accentColor: '#FF5C35',
        active: true,
      },
    });
    check('O2O merchant CREATE succeeds', merchCreate.status === 200 && Boolean(merchCreate.data.merchant?.id));
    const merchantId = merchCreate.data.merchant.id;
    await wsMerchP;
    check('WS receives ops_merchants push', true);

    const cpCreate = await apiReq(baseUrl, '/api/admin/o2o/coupons', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: {
        merchantId,
        title: '酸嘢拼盘满15减5元券',
        subtitle: '全场鲜果酸嘢通用',
        discountText: '满15减5元',
        minSpendText: '满 ¥15 可用',
        totalStock: 20,
        perUserLimit: 1,
        active: true,
      },
    });
    check('O2O coupon CREATE succeeds', cpCreate.status === 200 && Boolean(cpCreate.data.coupon?.id));
    const couponId = cpCreate.data.coupon.id;

    // Claim LZCP-XXXX-XXXX -> Lookup -> Redeem -> Analytics Funnel
    const cpClaim = await apiReq(baseUrl, `/api/o2o/coupons/${couponId}/claim`, {
      method: 'POST',
      token: playerA.token,
      body: {},
    });
    const voucherCode = cpClaim.data.claim?.code || '';
    check('Player claims O2O coupon & receives LZCP-XXXX-XXXX code',
      cpClaim.status === 200 && /^LZCP-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(voucherCode), voucherCode);

    const cpClaimDup = await apiReq(baseUrl, `/api/o2o/coupons/${couponId}/claim`, {
      method: 'POST',
      token: playerA.token,
      body: {},
    });
    check('Per-user coupon limit enforced on duplicate claim', cpClaimDup.status >= 400 && !cpClaimDup.data.ok);

    const myCoupons = await apiReq(baseUrl, '/api/o2o/coupons/mine', { token: playerA.token });
    check('/api/o2o/coupons/mine includes claimed voucher',
      myCoupons.status === 200 && (myCoupons.data.items || []).some((c) => c.code === voucherCode));

    const lookupRes = await apiReq(baseUrl, `/api/admin/o2o/coupons/lookup?code=${encodeURIComponent(voucherCode)}`, { token: roleTokens.o2o_ops });
    check('Admin lookup finds claimed voucher code',
      lookupRes.status === 200 && lookupRes.data.claim?.code === voucherCode && lookupRes.data.claim?.status === 'claimed');

    const wsRedeemSyncP = wsA.waitFor((m) => m.t === 'gm_save_sync' && m.reason === 'coupon_redeemed');
    const redeemRes = await apiReq(baseUrl, '/api/admin/o2o/coupons/redeem', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: { code: voucherCode },
    });
    check('Admin redeems voucher code & marks redeemed',
      redeemRes.status === 200 && redeemRes.data.ok && redeemRes.data.claim?.status === 'redeemed');
    await wsRedeemSyncP;
    check('Player receives gm_save_sync(coupon_redeemed)', true);

    const redeemAgain = await apiReq(baseUrl, '/api/admin/o2o/coupons/redeem', {
      method: 'POST',
      token: roleTokens.o2o_ops,
      body: { code: voucherCode },
    });
    check('Second redeem of same code rejected', redeemAgain.status >= 400 && !redeemAgain.data.ok);

    const onlyLedger = await apiReq(baseUrl, '/api/admin/o2o/analytics?days=7', { token: roleTokens.o2o_ops });
    const ledgerRow = onlyLedger.data.summary?.byMerchant?.find((m) => m.targetId === merchantId);
    check('O2O coupon ledger reconciles even without UI events',
      ledgerRow?.couponClaims === 1 && ledgerRow.couponRedemptions === 1 && ledgerRow.redeemedFromClaims === 1 && !ledgerRow.visits);
    for (const [kind, id] of [['coupons', couponId], ['merchants', merchantId]]) {
      const deletion = await apiReq(baseUrl, `/api/admin/o2o/${kind}/${encodeURIComponent(id)}`, {
        method: 'DELETE', token: roleTokens.o2o_ops,
      });
      check(`O2O protects ${kind} referenced by issued vouchers`, deletion.status === 409 && !deletion.data.ok);
    }
    const rejectedAnalytics = await apiReq(baseUrl, '/api/o2o/analytics', {
      method: 'POST', token: 'expired_test_session', body: { events: [{ eventType: 'coupon_view', targetId: merchantId }] },
    });
    check('Expired analytics sessions cannot silently post as guests', rejectedAnalytics.status === 401);

    const analyticsPost = await apiReq(baseUrl, '/api/o2o/analytics', {
      method: 'POST',
      token: playerA.token,
      body: {
        events: [
          { eventType: 'ad_impression', targetId: 'mixc_west_led', district: '河东万象城', dwellMs: 4200 },
          { eventType: 'merchant_dwell', targetId: merchantId, district: '窑埠古镇', dwellMs: 9500 },
          { eventType: 'coupon_view', targetId: merchantId, district: '窑埠古镇', dwellMs: 1200 },
          { eventType: 'coupon_claim', targetId: merchantId, district: '窑埠古镇', dwellMs: 0 },
        ],
      },
    });
    check('O2O analytics batch ingested', analyticsPost.status === 200 && analyticsPost.data.inserted === 4);

    const analyticsSummary = await apiReq(baseUrl, '/api/admin/o2o/analytics?days=7', { token: roleTokens.o2o_ops });
    const merchStat = (analyticsSummary.data.summary?.byMerchant || []).find((m) => m.targetId === merchantId);
    check('O2O analytics summary computes impressions, visits, views, claims & redemptions funnel',
      analyticsSummary.status === 200 &&
      (analyticsSummary.data.summary?.totalsByEventType?.ad_impression?.count || 0) >= 1 &&
      Boolean(merchStat && merchStat.visits >= 1 && merchStat.couponViews >= 1 && merchStat.couponClaims >= 1 && merchStat.couponRedemptions >= 1));

    const heartbeat = {
      eventType: 'merchant_dwell', targetId: merchantId, merchantId, eventId: 'first-visit', visitId: 'visit-a',
      dwellMs: 30_000, userId: 'someone-else', ts: 1,
    };
    const repeated = await apiReq(baseUrl, '/api/o2o/analytics', {
      method: 'POST', token: playerA.token,
      body: { events: [heartbeat, heartbeat, { ...heartbeat, eventId: 'last-part', dwellMs: 10_000 },
        { eventType: 'coupon_claim', targetId: couponId, couponId, merchantId },
        { eventType: 'coupon_redeem', targetId: merchantId, couponId, merchantId }] },
    });
    const reconciliation = await apiReq(baseUrl, '/api/admin/o2o/analytics?days=7', { token: roleTokens.o2o_ops });
    const reconciled = reconciliation.data.summary.byMerchant.find((m) => m.targetId === merchantId);
    check('Heartbeats, retries, fake timestamps and duplicate coupon telemetry reconcile under the authenticated merchant',
      repeated.data.inserted === 4 && reconciled.visits === 2 && reconciled.uniqueUsers === 1 &&
      reconciled.totalDwellMs === 49500 && reconciled.conversionPct === 100 && reconciled.couponClaims === 1 &&
      reconciled.couponRedemptions === 1 && !reconciliation.data.summary.byMerchant.some((r) => r.targetId === couponId));

    // =========================================================================
    // 7b. Map Place-Name Annotations CRUD, RBAC, Bounds & Public Sync
    // =========================================================================
    section('7b. Map Place-Name Annotations (CRUD / RBAC / Bounds / Public Sync)');
    const mapAnnList = await apiReq(baseUrl, '/api/admin/map/annotations?limit=2000', { token: superToken });
    check('Seeded place-name annotations loaded with ±4800 bounds',
      mapAnnList.status === 200 && mapAnnList.data.items.length >= 200 &&
      mapAnnList.data.bounds.minX === -4800 && mapAnnList.data.bounds.maxX === 4800 &&
      mapAnnList.data.bounds.minZ === -4800 && mapAnnList.data.bounds.maxZ === 4800,
      { total: mapAnnList.data.total, bounds: mapAnnList.data.bounds });

    const mapAnnCreate = await apiReq(baseUrl, '/api/admin/map/annotations', {
      method: 'POST', token: superToken,
      body: { name: '验收测试小学', category: 'primary_school', x: -4700, z: -4700, district: '柳北区', note: '边界落点验收', priority: 610 },
    });
    const mapAnnId = mapAnnCreate.data.annotation?.id;
    check('Create annotation inside expanded ±4800 boundary', mapAnnCreate.status === 200 && Boolean(mapAnnId));

    const mapAnnOob = await apiReq(baseUrl, '/api/admin/map/annotations', {
      method: 'POST', token: superToken,
      body: { name: '越界测试点', category: 'residential', x: 9999, z: 0 },
    });
    check('Out-of-bounds annotation rejected with 400', mapAnnOob.status === 400);

    const mapAnnUpdate = await apiReq(baseUrl, `/api/admin/map/annotations/${mapAnnId}`, {
      method: 'PATCH', token: superToken, body: { name: '验收测试小学（已改名）', x: 4700, z: 4700 },
    });
    check('Update annotation name and coordinates', mapAnnUpdate.status === 200 &&
      mapAnnUpdate.data.annotation?.name === '验收测试小学（已改名）' && mapAnnUpdate.data.annotation?.x === 4700);

    const mapAnnPublic = await apiReq(baseUrl, '/api/map/annotations');
    check('Public /api/map/annotations immediately reflects admin edits',
      mapAnnPublic.status === 200 && mapAnnPublic.data.items.some((a) => a.id === mapAnnId && a.name === '验收测试小学（已改名）'));

    const mapAnnAudit = await apiReq(baseUrl, '/api/admin/audit-logs?module=map_annotations&limit=10', { token: superToken });
    check('Annotation create/update recorded in audit logs',
      mapAnnAudit.status === 200 && ['annotation_create', 'annotation_update'].every((act) =>
        mapAnnAudit.data.items.some((log) => log.action === act)));

    const mapAnnDelete = await apiReq(baseUrl, `/api/admin/map/annotations/${mapAnnId}`, {
      method: 'DELETE', token: superToken,
    });
    check('Delete annotation removes it from public feed', mapAnnDelete.status === 200 &&
      !(await apiReq(baseUrl, '/api/map/annotations')).data.items.some((a) => a.id === mapAnnId));

    // 地图标注 RBAC：只读角色可看不可写，map_editor 可读可写
    const modAnnRead = await apiReq(baseUrl, '/api/admin/map/annotations?limit=5', { token: roleTokens.moderator });
    const modAnnWrite = await apiReq(baseUrl, '/api/admin/map/annotations', {
      method: 'POST', token: roleTokens.moderator,
      body: { name: '审核员越权标注', category: 'residential', x: 0, z: 0 },
    });
    check('RBAC: moderator can read but cannot write map annotations',
      modAnnRead.status === 200 && modAnnWrite.status === 403,
      { read: modAnnRead.status, write: modAnnWrite.status });

    const mapEditorRead = await apiReq(baseUrl, '/api/admin/map/annotations?limit=5', { token: roleTokens.map_editor });
    const mapEditorWrite = await apiReq(baseUrl, '/api/admin/map/annotations', {
      method: 'POST', token: roleTokens.map_editor,
      body: { name: '标注员测试点', category: 'primary_school', x: 1200, z: 800, district: '城中区' },
    });
    const mapEditorId = mapEditorWrite.data.annotation?.id;
    check('RBAC: map_editor can read and write map annotations',
      mapEditorRead.status === 200 && mapEditorWrite.status === 200 && Boolean(mapEditorId),
      { read: mapEditorRead.status, write: mapEditorWrite.status });
    if (mapEditorId) {
      const mapEditorDel = await apiReq(baseUrl, `/api/admin/map/annotations/${mapEditorId}`, {
        method: 'DELETE', token: roleTokens.map_editor,
      });
      check('RBAC: map_editor can delete its own annotation', mapEditorDel.status === 200);
    }
    // map_editor 没有 audit_read 权限（审计日志含其他管理员的操作），这里用超级管理员核对操作者。
    const mapEditorAudit = await apiReq(baseUrl, '/api/admin/audit-logs?module=map_annotations&limit=10', { token: superToken });
    check('map_editor write actions are recorded in audit logs',
      mapEditorAudit.status === 200 && mapEditorAudit.data.items.some((log) =>
        log.action === 'annotation_create' && log.adminUsername === 'role_map'));

    // =========================================================================
    // 8. Live Headless Playwright E2E (1440x900): Admin SPA (All 10 Modules + Sub-tabs)
    // =========================================================================
    section('8. Playwright E2E: /admin SPA (1440x900, All 10 Modules & Sub-tabs)');
    if (SCREENSHOTS_DIR) {
      await fsp.mkdir(SCREENSHOTS_DIR, { recursive: true });
    }

    const { chromium } = require('playwright-core');
    const executablePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });

    const adminPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const adminConsoleErrors = [];
    const adminPageErrors = [];
    const adminFailedApis = [];

    adminPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        const t = msg.text();
        if (!/^Failed to load resource:.*404/i.test(t)) adminConsoleErrors.push(t);
      }
    });
    adminPage.on('pageerror', (err) => adminPageErrors.push(String(err)));
    adminPage.on('response', (res) => {
      if (res.status() >= 400 && res.url().includes('/api/')) {
        adminFailedApis.push(`${res.status()} ${res.url()}`);
      }
    });

    await adminPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await adminPage.waitForSelector('[data-login-form]', { timeout: 15000 });
    await adminPage.fill('[data-login-form] input[name="username"]', 'xiexiong');
    await adminPage.fill('[data-login-form] input[name="password"]', NEW_SUPER_PW);
    await adminPage.click('[data-login-btn]');
    await adminPage.waitForSelector('[data-sidebar-nav]', { timeout: 15000 });

    const navIds = await adminPage.$$eval('[data-sidebar-nav] [data-nav]', (els) => els.map((e) => e.dataset.nav));
    check('Admin sidebar renders exact 10 modules (NO moments/forum)',
      navIds.length === 10 &&
      ['dashboard', 'heatmap', 'ops', 'players', 'moderation', 'world', 'fireworks', 'map-annotations', 'o2o', 'security'].every((id) => navIds.includes(id)) &&
      !navIds.includes('moments') &&
      !navIds.includes('forum'),
      navIds.join(','));

    const waitAdminIdle = async () => {
      await adminPage.waitForFunction(() => !document.querySelector('[data-view-host] .loading-line'), undefined, { timeout: 15000 }).catch(() => {});
      await adminPage.waitForTimeout(350);
    };

    // Wait for Dashboard to load & capture Screenshot 1
    await waitAdminIdle();
    if (SCREENSHOTS_DIR) {
      await adminPage.evaluate(() => document.querySelectorAll('.toast, .toast-item').forEach((el) => el.remove()));
      await adminPage.waitForTimeout(150);
      const p1 = path.join(SCREENSHOTS_DIR, 'admin-dashboard.png');
      await adminPage.screenshot({ path: p1 });
      console.log(`  [SHOT] ${p1}`);
    }

    let totalSubTabsVisited = 0;
    for (const navId of navIds) {
      await adminPage.click(`[data-nav="${navId}"]`);
      await waitAdminIdle();

      if (navId === 'heatmap' && SCREENSHOTS_DIR) {
        await adminPage.waitForTimeout(450);
        const p2 = path.join(SCREENSHOTS_DIR, 'admin-heatmap.png');
        await adminPage.screenshot({ path: p2 });
        console.log(`  [SHOT] ${p2}`);
      }

      if (navId === 'map-annotations') {
        await adminPage.waitForSelector('[data-ann-canvas]', { timeout: 15000 });
        await adminPage.waitForFunction(() => /^\d+ 处标注$/.test(document.querySelector('[data-ann-count]')?.textContent || ''), undefined, { timeout: 15000 });
        const annCountText = await adminPage.locator('[data-ann-count]').textContent();
        check('Map annotation studio renders live seeded annotations on ±4800 Scheme A base map',
          Number(annCountText.replace(/\D/g, '')) >= 200, annCountText);
        if (SCREENSHOTS_DIR) await adminPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'admin-map-annotations.png') });
      }

      const subTabs = await adminPage.$$eval('[data-view-host] [data-tab]', (els) => els.map((e) => e.dataset.tab));
      for (const tabId of subTabs) {
        await adminPage.click(`[data-view-host] [data-tab="${tabId}"]`);
        await waitAdminIdle();
        if (navId === 'o2o' && tabId === 'analytics') {
          const shopRow = adminPage.locator(`[data-report-merchant="${merchantId}"]`);
          const cells = await shopRow.locator('td').allTextContents();
          check('Admin report displays game visits, actual claims, redemptions and cohort',
            cells.length === 7 && cells[1].startsWith('2 次') && cells.slice(2, 6).join(',') === '1,1,1,1' &&
            cells[6].includes('100.0%'), JSON.stringify(cells));
          if (SCREENSHOTS_DIR) await adminPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'admin-o2o.png') });
          await adminPage.click('[data-an-days="14"]');
          await waitAdminIdle();
          check('14 Shanghai calendar days and merchant rows survive a date switch',
            await adminPage.locator('[data-o2o-body] details tbody tr').count() === 14 && await shopRow.count() === 1);
          // 一笔真实的未核销券，故意让先前已核销券的查验响应最后才抵达。
          const secondClaim = await apiReq(baseUrl, `/api/o2o/coupons/${couponId}/claim`, {
            method: 'POST', token: playerB.token, body: {},
          });
          const secondCode = secondClaim.data.claim?.code;
          check('Second visitor can claim independently', secondCode && secondCode !== voucherCode);
          await adminPage.click('[data-o2o-tabs] [data-tab="redeem"]');
          const input = adminPage.locator('[data-rd-code]');
          const lookup = adminPage.locator('[data-rd-lookup]');
          const confirm = adminPage.locator('[data-rd-confirm]');
          let release;
          const blocked = new Promise((done) => { release = done; });
          const pathLookup = '**/api/admin/o2o/coupons/lookup?*';
          const first = (r) => r.url().includes('/coupons/lookup?') && new URL(r.url()).searchParams.get('code') === voucherCode;
          await adminPage.route(pathLookup, async route => {
            if (!first(route.request())) return route.continue();
            const response = await route.fetch();
            await blocked;
            await route.fulfill({ response });
          });
          await input.fill(voucherCode);
          const started = adminPage.waitForRequest(first);
          await lookup.click();
          await started;
          try {
            await input.fill(secondCode);
            await lookup.click();
            await confirm.waitFor({ state:'visible',timeout:5000 });
          } finally {
            const delivered = adminPage.waitForResponse(first);
            release();
            await delivered;
            await adminPage.unroute(pathLookup);
          }
          await adminPage.waitForTimeout(150);
          check('Slow lookup cannot replace the coupon currently being checked',
            await confirm.isVisible() && (await adminPage.innerText('[data-rd-result]')).includes(secondCode));
          await input.fill(voucherCode);
          check('Changing the code immediately clears the previous confirmation', await confirm.count() === 0);
          await input.fill(secondCode);
          await lookup.click();
          await confirm.waitFor({state:'visible',timeout:5000});
          if (SCREENSHOTS_DIR) await adminPage.screenshot({path:path.join(SCREENSHOTS_DIR,'admin-counter.png')});
          let attempts = 0;
          const countPosts = r => {if (r.url().endsWith('/coupons/redeem') && r.method()==='POST') attempts++};
          adminPage.on('request',countPosts);
          await confirm.evaluate(btn=>{btn.click();btn.click()});
          await adminPage.locator('[data-o2o-body] td').filter({hasText:secondCode}).first().waitFor({state:'visible',timeout:5000});
          adminPage.off('request',countPosts);
          const finalReport = await apiReq(baseUrl,'/api/admin/o2o/analytics?days=7',{token:roleTokens.o2o_ops});
          const finalShop = finalReport.data.summary.byMerchant.find(m=>m.targetId===merchantId);
          check('Double-click redemption posts once and the merchant ledger reconciles both visitors',
            attempts===1 && finalShop.couponClaims===2 && finalShop.couponRedemptions===2 && finalShop.redeemedFromClaims===2);
        }
        totalSubTabsVisited++;
      }
    }

    check(`Admin SPA clicked all 8 modules & ${totalSubTabsVisited} sub-tabs cleanly`, totalSubTabsVisited >= 16);
    check('Admin SPA has 0 console errors, 0 page errors & 0 failed API calls',
      adminConsoleErrors.length === 0 && adminPageErrors.length === 0 && adminFailedApis.length === 0,
      `console=${JSON.stringify(adminConsoleErrors)} page=${JSON.stringify(adminPageErrors)} api=${JSON.stringify(adminFailedApis)}`);
    await adminPage.close();

    // =========================================================================
    // 9. Live Headless Playwright E2E (1440x900): Game Client Maintenance Card + In-Game Ops UI
    // =========================================================================
    section('9. Playwright E2E: Game Client (1440x900, Maintenance Lock + In-Game Ops UI)');

    // 9a. StartMenu Maintenance Lock Card on /
    await apiReq(baseUrl, '/api/admin/ops/maintenance', {
      method: 'PUT',
      token: roleTokens.ops,
      body: {
        enabled: true,
        title: '系统停服升级维护中',
        message: '正在发布柳州新城区优化补丁，请耐心等候。',
        etaText: '15 分钟后恢复',
        whitelistIps: [],
        whitelistUsernames: ['xiexiong'],
        confirmPhrase: 'CONFIRM',
      },
    });

    const gamePage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const gameConsoleErrors = [];
    const gamePageErrors = [];
    gamePage.on('console', (msg) => {
      if (msg.type() === 'error') {
        const t = msg.text();
        if (!/^Failed to load resource:.*404/i.test(t)) gameConsoleErrors.push(t);
      }
    });
    gamePage.on('pageerror', (err) => gamePageErrors.push(String(err)));

    await gamePage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await gamePage.waitForFunction(() => {
      const card = document.querySelector('[data-ts-maint-card]');
      const btn = document.querySelector('[data-action="enter"]');
      return Boolean(card && !card.hidden && btn && btn.disabled);
    }, undefined, { timeout: 25000 });
    const maintCardInfo = await gamePage.evaluate(() => ({
      visible: !document.querySelector('[data-ts-maint-card]')?.hidden,
      title: document.querySelector('[data-ts-maint-title]')?.textContent?.trim() || '',
      enterDisabled: Boolean(document.querySelector('[data-action="enter"]')?.disabled),
      enterLabel: document.querySelector('[data-ts-enter-lbl]')?.textContent?.trim() || '',
    }));
    check('StartMenu displays maintenance lock card & disables Enter when maintenance enabled',
      maintCardInfo.visible && maintCardInfo.enterDisabled && maintCardInfo.title.includes('系统停服升级维护中'),
      JSON.stringify(maintCardInfo));

    // Disable maintenance & reload / -> card clears & Enter unlocks
    await apiReq(baseUrl, '/api/admin/ops/maintenance', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { enabled: false, countdownEndsAtMs: 0 },
    });
    await gamePage.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await gamePage.waitForFunction(() => {
      const card = document.querySelector('[data-ts-maint-card]');
      const btn = document.querySelector('[data-action="enter"]');
      return Boolean(card && card.hidden && btn && !btn.disabled);
    }, undefined, { timeout: 25000 });
    check('StartMenu clears maintenance card & re-enables Enter when maintenance disabled', true);

    // 9b. Prepare crisp daytime clear scene + active popup announcement + unread mail for playerB, then enter game via REAL StartMenu click
    await apiReq(baseUrl, '/api/admin/world/env', {
      method: 'PUT',
      token: roleTokens.ops,
      body: { weatherId: 'clear', weatherLocked: true, timeHours: 11.5, timePaused: true, otherworldMode: 'force_off', pulseOverride: null },
    });
    const liveAnnRes = await apiReq(baseUrl, '/api/admin/announcements', {
      method: 'POST',
      token: roleTokens.ops,
      body: {
        type: 'popup',
        title: '网上柳州 · O2O 福利季开启',
        content: '全城 16 块 3D 巨幕与本地合作商户福利券现已上线，快去大地图「福利商户」打卡领券吧！',
        badge: '运营公告',
        active: true,
      },
    });
    check('Seed popup announcement for game client E2E', liveAnnRes.status === 200);

    // Save fresh outdoor position for playerB & close headless wsB so browser session resumes cleanly outdoors at Fengqinggang
    wsB.close();
    await sleep(300);
    await apiReq(baseUrl, '/api/save', {
      method: 'POST',
      token: playerB.token,
      body: { state: { mode: 'foot', x: -450, y: 8.2, z: 435, yaw: 0.4, vehicleId: null } },
    });

    // Set playerB auth token in localStorage, reload StartMenu, and click real「进入柳州」button
    await gamePage.evaluate((tok) => {
      localStorage.setItem('lz_auth_token_v1', tok);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && /ann|ops/i.test(k)) localStorage.removeItem(k);
      }
    }, playerB.token);

    await gamePage.goto(`${baseUrl}/?quality=balanced`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await gamePage.waitForFunction(() => {
      const btn = document.querySelector('[data-action="enter"]');
      return Boolean(btn && !btn.disabled);
    }, undefined, { timeout: 25000 });
    await gamePage.waitForTimeout(400);
    await gamePage.click('[data-action="enter"]');

    await gamePage.waitForFunction(() => Boolean(window.__MAP_STUDIO__ && window.__MAP_STUDIO__.ready), undefined, { timeout: 120000 });

    // Ensure Announcement popup appears automatically via real enterGame -> finishEnter -> opsManager.showPendingAnnouncements()
    const annVisible = await gamePage.waitForFunction(() => {
      const el = document.getElementById('lz-ops-ann-modal');
      return Boolean(el && !el.hidden && (el.textContent || '').includes('O2O 福利季开启'));
    }, undefined, { timeout: 20000 }).then(() => true).catch(() => false);
    check('Game client automatically renders Announcement popup (#lz-ops-ann-modal) on enter', annVisible);

    // Dismiss Announcement popup
    await gamePage.click('#lz-ops-ann-modal [data-ops-ann-ack]');
    await gamePage.waitForFunction(() => Boolean(document.getElementById('lz-ops-ann-modal')?.hidden), undefined, { timeout: 5000 });

    // Broadcast live WS marquee -> verify #lz-ops-marquee renders live!
    const liveMq = await apiReq(baseUrl, '/api/admin/announcements/broadcast-marquee', {
      method: 'POST',
      token: roleTokens.ops,
      body: {
        badge: '全城播报',
        title: '柳江夜游福利放送',
        content: '窑埠古镇与滨江糖水铺限时满减券已上架，打开大地图「福利商户」即可导航领券！',
        durationSec: 45,
      },
    });
    check('Trigger live WS marquee to active browser client', liveMq.status === 200);

    await gamePage.waitForFunction(() => {
      const el = document.getElementById('lz-ops-marquee');
      return Boolean(el && !el.hidden && (el.textContent || '').includes('柳江夜游福利放送'));
    }, undefined, { timeout: 10000 });
    check('Live #lz-ops-marquee renders broadcast text on top of game HUD', true);

    // Verify Mail button + unread badge & open Mail Inbox modal
    const mailBtnVisible = await gamePage.evaluate(() => {
      const btn = document.querySelector('[data-act="mail"]');
      const badge = document.querySelector('[data-mail-badge]');
      return {
        hasBtn: Boolean(btn),
        badgeVisible: Boolean(badge && !badge.hidden),
        badgeText: badge?.textContent?.trim() || '',
      };
    });
    check('HUD Mail button renders with unread badge', mailBtnVisible.hasBtn && mailBtnVisible.badgeVisible, JSON.stringify(mailBtnVisible));

    await gamePage.click('[data-act="mail"]');
    await gamePage.waitForFunction(() => {
      const modal = document.getElementById('lz-ops-mail-modal');
      const items = modal?.querySelectorAll('[data-ops-mail-pick]');
      return Boolean(modal && !modal.hidden && items && items.length >= 1);
    }, undefined, { timeout: 10000 });
    check('System Mail inbox (#lz-ops-mail-modal) opens & displays server mails', true);

    // Capture Screenshot 3 showing live #lz-ops-marquee + #lz-ops-mail-modal over live 3D Liuzhou!
    await gamePage.waitForTimeout(350);
    if (SCREENSHOTS_DIR) {
      const p3 = path.join(SCREENSHOTS_DIR, 'game-ops-ui.png');
      await gamePage.screenshot({ path: p3 });
      console.log(`  [SHOT] ${p3}`);
    }

    // Close Mail modal
    await gamePage.click('#lz-ops-mail-modal button[data-ops-mail-close]');
    await gamePage.waitForFunction(() => Boolean(document.getElementById('lz-ops-mail-modal')?.hidden), undefined, { timeout: 5000 });

    // Open Report modal via opsManager & verify #lz-ops-report-modal renders cleanly
    await gamePage.evaluate(() => window.__MAP_STUDIO__?.opsManager?.openReportModal?.({ category: 'bug', snippet: 'E2E 联调测试' }));
    await gamePage.waitForFunction(() => {
      const el = document.getElementById('lz-ops-report-modal');
      return Boolean(el && !el.hidden);
    }, undefined, { timeout: 5000 });
    check('Report modal (#lz-ops-report-modal) opens cleanly', true);
    await gamePage.click('#lz-ops-report-modal button[data-ops-rep-close]');
    await gamePage.waitForFunction(() => Boolean(document.getElementById('lz-ops-report-modal')?.hidden), undefined, { timeout: 5000 });

    // Open Big Map & switch to O2O 福利商户 tab -> verify merchant POIs render
    await gamePage.click('[data-act="map"]');
    await gamePage.waitForSelector('[data-wmap-cat="o2o"]', { timeout: 8000 });
    await gamePage.click('[data-wmap-cat="o2o"]');
    const o2oMapCount = await gamePage.waitForFunction(() => {
      const rows = document.querySelectorAll('[data-wmap-list] .wmap-item');
      return rows.length >= 1 ? rows.length : 0;
    }, undefined, { timeout: 8000 }).then((h) => h.jsonValue());
    check('Big Map 「福利商户」 tab renders active O2O merchants', Number(o2oMapCount) >= 1, `merchants=${o2oMapCount}`);

    check('Game client E2E has 0 console errors & 0 page errors',
      gameConsoleErrors.length === 0 && gamePageErrors.length === 0,
      `console=${JSON.stringify(gameConsoleErrors)} page=${JSON.stringify(gamePageErrors)}`);

    await gamePage.close();

    const passed = results.filter((r) => r.passed).length;
    const failed = results.filter((r) => !r.passed).length;
    console.log(`\n✅ ALL ${passed}/${results.length} ADMIN E2E CHECKS PASSED (${failed} failed)!`);
  } finally {
    closeAllSockets();
    if (browser) {
      try { await browser.close(); } catch {}
    }
    if (srv) {
      try { await srv.stop(); } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('\n❌ verify-admin failed:', err?.stack || err);
  process.exit(1);
});
