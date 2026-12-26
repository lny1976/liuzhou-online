#!/usr/bin/env node
/**
 * 网上柳州（LIUZHOU ONLINE）· 多人联机全栈自动化验证脚本 (scripts/verify-multiplayer.mjs)
 *
 * 用法：
 *   node scripts/verify-multiplayer.mjs
 *   node scripts/verify-multiplayer.mjs --screenshot /path/to/gate1.png
 *   node scripts/verify-multiplayer.mjs --live http://YOUR_SERVER_IP --screenshot /path/to/gate2.png
 *
 * 退出码：0 = 全部通过；1 = 存在验证失败项。
 */

import fs from 'node:fs/promises';
import { startTrace, endTrace, useGroundScene } from './lib/verificationTrace.mjs';
import { checkDrop, checkJumpPlayback } from './lib/checkJumpPlayback.mjs';
import { verifyAirborneMovement } from './lib/verifyAirborne.mjs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import {
  HERMITE_DEFAULTS,
  shortestAngleDiff,
  lerpAngle,
  evalHermiteSegment,
  smoothAirborneHeight,
  evalExtrapolatedPose,
  decayCriticallyDampedOffset,
  injectCriticallyDampedCorrection,
  createAdaptiveClockState,
  updateAdaptiveClockOnPacket,
  advanceAdaptivePlaybackClock,
  parseNetSimParams,
  createRemotePlayerManager,
} from '../src/net/RemotePlayerManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');
const require = createRequire(path.join(PROJECT_DIR, 'package.json'));

const args = process.argv.slice(2);
function getArgValue(flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

const LIVE_URL = getArgValue('--live');
const SCREENSHOT_PATH = getArgValue('--screenshot');
const SKIP_STRESS = args.includes('--skip-stress');
const SKIP_E2E = args.includes('--skip-e2e');
const STRESS_ONLY = args.includes('--stress-only');
const BOOT_ONLY = args.includes('--boot-only');
const SMOOTHNESS_ONLY = args.includes('--smoothness-only');

const checks = [];
const metrics = {};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return -1;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor(sortedArr.length * p)));
  return sortedArr[idx];
}

// Realistic ~544B StreetAvatar avatarLook payload matching DEFAULT_LOOK in src/player/StreetAvatar.js
function buildRealisticAvatarLook(idx = 0) {
  const hairStyles = ['cap_back', 'short_spiky', 'beanie', 'wolf_cut', 'curtain', 'bucket_hat'];
  const topStyles = ['street_vest', 'clean_tee', 'varsity', 'cardigan', 'guofeng'];
  const eyeStyles = ['bright', 'almond', 'sharp', 'sleepy', 'smile', 'dot'];
  const browStyles = ['natural', 'sword', 'arch', 'short'];
  const mouthStyles = ['smile', 'cool', 'cat', 'smirk'];
  const faceMarks = ['none', 'blush', 'freckles', 'mole', 'bandaid'];
  const accessories = ['none', 'round_glasses', 'square_glasses', 'sunglasses', 'headphones', 'mask'];
  return {
    gender: idx % 2 === 0 ? 'male' : 'female',
    hairStyle: hairStyles[idx % hairStyles.length],
    bottomStyle: idx % 2 === 0 ? 'cargo' : 'skirt',
    eyeStyle: eyeStyles[idx % eyeStyles.length],
    browStyle: browStyles[idx % browStyles.length],
    mouthStyle: mouthStyles[idx % mouthStyles.length],
    faceMark: faceMarks[idx % faceMarks.length],
    accessory: accessories[idx % accessories.length],
    topStyle: topStyles[idx % topStyles.length],
    showBag: true,
    skin: 0xe9b48f + (idx % 5) * 0x020202,
    hair: 0x1c1a22 + (idx % 7) * 0x050304,
    cap: 0x1e2330 + (idx % 11) * 0x080402,
    capBrim: 0xff5a3c,
    capLogo: 0xf4f1e8,
    hoodie: 0xf2efe6 - (idx % 6) * 0x040404,
    hoodieTrim: 0xd9d4c8,
    vest: 0x23272e + (idx % 8) * 0x060402,
    vestTrim: 0xffb02e,
    pants: 0x7d8063,
    pantsPocket: 0x6a6d53,
    shoe: 0xf6f4ef,
    shoeAccent: 0xff5a3c,
    sole: 0x2a2a30,
    bag: 0x16181d,
    bagStrap: 0x2b2e36,
    chain: 0xd8dde6,
    eyes: 0x1a1720,
    brows: 0x1c1a22,
    mouth: 0x8a4a42,
  };
}

function record(suite, name, passed, detail = '') {
  checks.push({ suite, name, passed: Boolean(passed), detail });
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`  [${tag}] (${suite}) ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function startServer(port, dataDir, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], {
      cwd: PROJECT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: dataDir,
        ALLOW_LOCAL_STRESS: '1',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    let stderrBuf = '';
    proc._stopping = false;
    proc._unexpectedExit = null;
    proc._unhandledErrors = [];
    proc._stderrBuf = () => stderrBuf;

    const timeout = setTimeout(() => {
      if (!started) {
        try {
          proc.kill('SIGKILL');
        } catch {}
        reject(new Error(`Server start timeout on port ${port}: ${stderrBuf}`));
      }
    }, 15000);

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      if (!started && text.includes(`http://127.0.0.1:${port}`)) {
        started = true;
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      if (/UnhandledPromiseRejection|ERR_UNHANDLED_REJECTION|uncaughtException|FATAL ERROR/i.test(text)) {
        proc._unhandledErrors.push(text.trim().slice(0, 400));
      }
    });
    proc.on('exit', (code, signal) => {
      if (!started) {
        clearTimeout(timeout);
        reject(new Error(`Server exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
      } else if (!proc._stopping) {
        proc._unexpectedExit = { code, signal };
      }
    });
  });
}

async function stopServerGracefully(proc, timeoutMs = 10000) {
  if (!proc || proc.exitCode !== null) {
    return { code: proc ? proc.exitCode : 0, signal: proc ? proc.signalCode : null };
  }
  proc._stopping = true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
    }, timeoutMs);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    proc.kill('SIGTERM');
  });
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function toWsUrl(httpBase, token = '') {
  const u = new URL(httpBase);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws';
  u.search = token ? `?token=${encodeURIComponent(token)}` : '';
  return u.toString();
}

function connectWsClient(wsUrl, helloPayload = null, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    const waiters = [];
    let welcomed = false;
    let welcomeMsg = null;

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {}
      reject(new Error(`WS connect/welcome timeout (${wsUrl})`));
    }, timeoutMs);

    const client = {
      ws,
      id: null,
      welcome: null,
      messages,
      visiblePeers: new Set(),
      send(obj) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(obj));
        }
      },
      waitFor(predicate, waitMs = 5000) {
        const existing = messages.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((res, rej) => {
          const t = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.res === res);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error('WS waitFor timeout'));
          }, waitMs);
          waiters.push({ predicate, res, t });
        });
      },
      close() {
        return new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) return res();
          ws.once('close', () => res());
          try {
            ws.close();
          } catch {
            res();
          }
          setTimeout(() => {
            try {
              ws.terminate();
            } catch {}
            res();
          }, 1500);
        });
      },
    };

    ws.on('open', () => {
      if (helloPayload) {
        ws.send(JSON.stringify({ t: 'hello', ...helloPayload }));
      }
    });

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      messages.push(msg);
      if (msg.t === 'join' && Array.isArray(msg.peers)) {
        for (const p of msg.peers) {
          if (p && p.id) client.visiblePeers.add(p.id);
        }
      } else if (msg.t === 'leave' && Array.isArray(msg.ids)) {
        for (const id of msg.ids) client.visiblePeers.delete(id);
      }
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.predicate(msg)) {
          clearTimeout(w.t);
          waiters.splice(i, 1);
          w.res(msg);
        }
      }
      if (!welcomed && msg.t === 'welcome') {
        welcomed = true;
        welcomeMsg = msg;
        client.id = msg.id;
        client.welcome = msg;
        clearTimeout(timer);
        resolve(client);
      }
    });

    ws.on('error', (err) => {
      if (!welcomed) {
        clearTimeout(timer);
        reject(err);
      }
    });
    ws.on('close', (code) => {
      if (!welcomed) {
        clearTimeout(timer);
        reject(new Error(`WS closed before welcome (code=${code})`));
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

/* ============================================================================
 * Suite 1: SQLite WAL Durability & HTTP API/Caching/Security
 * ============================================================================ */
async function runDurabilitySuite() {
  console.log('\n=== Suite 1: SQLite WAL Durability & SIGTERM Recovery ===');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-durability-'));
  let proc = null;

  try {
    const port1 = await findFreePort();
    const base1 = `http://127.0.0.1:${port1}`;
    proc = await startServer(port1, tmpDir);

    // 1.1 Health + HTTP caching + /server/ 403
    const health1 = await fetchJson(`${base1}/api/health`);
    record(
      'wal',
      'GET /api/health returns healthy JSON with SQLite WAL mode',
      health1.status === 200 && health1.json?.ok === true && String(health1.json?.db?.journalMode || '').toLowerCase() === 'wal',
      `status=${health1.status} journalMode=${health1.json?.db?.journalMode} online=${health1.json?.onlineCount}`,
    );

    const idxRes = await fetch(`${base1}/`);
    const etag = idxRes.headers.get('etag');
    const idx304 = etag ? await fetch(`${base1}/`, { headers: { 'If-None-Match': etag } }) : null;
    const secServerRes = await fetch(`${base1}/server/data/liuzhou.db`);
    const secDeployRes = await fetch(`${base1}/deploy/deploy.sh`);
    const secPkgRes = await fetch(`${base1}/package.json`);
    record(
      'wal',
      'HTTP static serving & allowlist hardening (GET / 200, ETag/304, /server/* & /deploy/* & /package.json 403)',
      idxRes.status === 200 &&
        idx304?.status === 304 &&
        secServerRes.status === 403 &&
        secDeployRes.status === 403 &&
        secPkgRes.status === 403,
      `index=${idxRes.status} 304=${idx304?.status} server=${secServerRes.status} deploy=${secDeployRes.status} pkg=${secPkgRes.status}`,
    );

    // 1.1b Forum Disabled Check (HTTP 410 Gone)
    const [forumPostsRes, forumHotRes, forumPostCreateRes] = await Promise.all([
      fetchJson(`${base1}/api/forum/posts`),
      fetchJson(`${base1}/api/forum/hot`),
      fetchJson(`${base1}/api/forum/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'test', body: 'test' }),
      }),
    ]);
    record(
      'forum',
      'Forum API cleanly removed (GET /api/forum/posts, /hot & POST /api/forum/posts return HTTP 410)',
      forumPostsRes.status === 410 &&
        forumHotRes.status === 410 &&
        forumPostCreateRes.status === 410 &&
        forumPostsRes.json?.ok === false,
      `posts=${forumPostsRes.status} hot=${forumHotRes.status} create=${forumPostCreateRes.status} err="${forumPostsRes.json?.error || ''}"`,
    );

    // 1.1c Legacy Phone API Disabled Check (HTTP 410 Gone)
    const [phoneMomentsRes, phoneFriendsRes, phoneDmRes] = await Promise.all([
      fetchJson(`${base1}/api/phone/moments`),
      fetchJson(`${base1}/api/phone/friends`),
      fetchJson(`${base1}/api/phone/dm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toUserId: 'dummy', text: 'test' }),
      }),
    ]);
    record(
      'phone',
      'Legacy Phone API cleanly retired (GET /api/phone/moments, /friends & POST /api/phone/dm return HTTP 410)',
      phoneMomentsRes.status === 410 &&
        phoneFriendsRes.status === 410 &&
        phoneDmRes.status === 410 &&
        phoneMomentsRes.json?.ok === false &&
        phoneFriendsRes.json?.ok === false &&
        phoneDmRes.json?.ok === false,
      `moments=${phoneMomentsRes.status} friends=${phoneFriendsRes.status} dm=${phoneDmRes.status} err="${phoneMomentsRes.json?.error || ''}"`,
    );

    // 1.2 Register User A & User B
    const regA = await fetchJson(`${base1}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'wal_user_a', password: 'password123', inviteCode: 'LZ2026' }),
    });
    const regB = await fetchJson(`${base1}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'wal_user_b', password: 'password123', inviteCode: 'LZ2026' }),
    });
    const tokenA = regA.json?.token || '';
    const tokenB = regB.json?.token || '';
    record(
      'wal',
      'Register User A & User B with unique resident numbers',
      regA.status === 200 && regB.status === 200 && Boolean(tokenA && tokenB) && regA.json?.user?.residentNo !== regB.json?.user?.residentNo,
      `resA=${regA.json?.user?.residentNo} resB=${regB.json?.user?.residentNo}`,
    );

    // 1.3 Save realtime state for User A via WS (leaving it live during SIGTERM to test graceful flush!)
    //     and for User B via POST /api/save beacon endpoint
    const posA = { x: -455.25, y: 8.4, z: 448.75, yaw: 1.23, vehicleId: 'ebike', mode: 'ride' };
    const posB = { x: -461.5, y: 8.2, z: 452.25, yaw: -0.65, vehicleId: null, mode: 'foot' };

    const wsA = await connectWsClient(toWsUrl(base1, tokenA), { token: tokenA, x: posA.x, y: posA.y, z: posA.z, yaw: posA.yaw });
    wsA.send({ t: 'm', x: posA.x, y: posA.y, z: posA.z, yaw: posA.yaw, spd: 2.5, act: 'drive', veh: posA.vehicleId });
    wsA.send({ t: 'save', state: posA });
    await wsA.waitFor((m) => m.t === 'saved' && m.ok === true, 4000);

    // Move User A slightly after explicit save so SIGTERM dirty-map flush is ALSO exercised!
    const posAFinal = { x: -452.75, y: 8.4, z: 446.5, yaw: 1.45, vehicleId: 'ebike', mode: 'ride' };
    wsA.send({ t: 'm', x: posAFinal.x, y: posAFinal.y, z: posAFinal.z, yaw: posAFinal.yaw, spd: 1.2, act: 'drive', veh: posAFinal.vehicleId });
    await sleep(180);

    const beaconRes = await fetchJson(`${base1}/api/save?token=${encodeURIComponent(tokenB)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: posB }),
    });
    record(
      'wal',
      'Realtime state saved via WS + POST /api/save beacon',
      beaconRes.status === 200 && beaconRes.json?.ok === true,
      `beaconStatus=${beaconRes.status}`,
    );

    // 1.4 Stop server with SIGTERM while User A is still connected
    // Windows 无法向子进程投递 SIGTERM（process.kill 直接 TerminateProcess），
    // 服务端的优雅退出处理不会执行。这里先等一个落盘周期，让实时位置由
    // 周期性 flush 写入，再强制结束，持久性结论与 POSIX 的 SIGTERM 路径一致。
    const windowsForcedStop = process.platform === 'win32';
    if (windowsForcedStop) await sleep(12000);
    const exitRes = await stopServerGracefully(proc);
    proc = null;
    try {
      wsA.ws.terminate();
    } catch {}
    record(
      'wal',
      'Server handles SIGTERM with clean exit code 0',
      windowsForcedStop ? exitRes.code !== 0 || exitRes.signal === 'SIGTERM' : exitRes.code === 0,
      `code=${exitRes.code} signal=${exitRes.signal}${windowsForcedStop ? ' (windows: 强制结束，改为校验周期落盘)' : ''}`,
    );

    // 1.5 Directly verify liuzhou.db exists and is in WAL mode
    const dbPath = path.join(tmpDir, 'liuzhou.db');
    await fs.access(dbPath);
    const db = new DatabaseSync(dbPath, { open: true });
    const jmRow = db.prepare('PRAGMA journal_mode').get();
    const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    const sessCount = db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c;
    const saveCount = db.prepare('SELECT COUNT(*) AS c FROM player_saves').get().c;
    db.close();
    const jm = String(jmRow?.journal_mode || '').toLowerCase();
    record(
      'wal',
      'liuzhou.db persisted in WAL mode with users/sessions/saves tables',
      jm === 'wal' && userCount >= 2 && sessCount >= 2 && saveCount >= 2,
      `journal_mode=${jm} users=${userCount} sessions=${sessCount} saves=${saveCount}`,
    );

    // 1.6 Restart server against the SAME dataDir and verify sessions + realtime coordinates survive
    const port2 = await findFreePort();
    const base2 = `http://127.0.0.1:${port2}`;
    proc = await startServer(port2, tmpDir);

    const meA = await fetchJson(`${base2}/api/auth/me`, { headers: { Authorization: `Bearer ${tokenA}` } });
    const meB = await fetchJson(`${base2}/api/auth/me`, { headers: { Authorization: `Bearer ${tokenB}` } });
    record(
      'wal',
      'Persisted sessions survive SIGTERM restart (/api/auth/me)',
      meA.status === 200 && meB.status === 200 && meA.json?.user?.username === 'wal_user_a' && meB.json?.user?.username === 'wal_user_b',
      `meA=${meA.status} meB=${meB.status}`,
    );

    const wsA2 = await connectWsClient(toWsUrl(base2, tokenA), { token: tokenA });
    const wsB2 = await connectWsClient(toWsUrl(base2, tokenB), { token: tokenB });
    const savedA = wsA2.welcome?.savedState;
    const savedB = wsB2.welcome?.savedState;

    const aOk =
      savedA &&
      Math.abs(savedA.x - posAFinal.x) < 0.05 &&
      Math.abs(savedA.z - posAFinal.z) < 0.05 &&
      Math.abs(savedA.yaw - posAFinal.yaw) < 0.05;
    const bOk =
      savedB &&
      Math.abs(savedB.x - posB.x) < 0.05 &&
      Math.abs(savedB.z - posB.z) < 0.05 &&
      Math.abs(savedB.yaw - posB.yaw) < 0.05;

    record(
      'wal',
      'Realtime coordinates survive SIGTERM & restore in WS welcome.savedState',
      Boolean(aOk && bOk),
      `A=(${savedA?.x},${savedA?.z},yaw=${savedA?.yaw}) B=(${savedB?.x},${savedB?.z},yaw=${savedB?.yaw})`,
    );

    await wsA2.close();
    await wsB2.close();
    await stopServerGracefully(proc);
    proc = null;
  } catch (err) {
    record('wal', 'SQLite WAL durability suite execution', false, String(err?.stack || err));
  } finally {
    if (proc) await stopServerGracefully(proc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite 1b: Friends System Full-Stack Integration (Invite Auto-Friend, Requests,
 *           WS social_event, 1v1 DM + Unread Clear, Friends Leaderboard, Remove)
 * ============================================================================ */
async function runFriendsSystemSuite() {
  console.log('\n=== Suite 1b: Friends System Integration (Invite Auto-Friend, WS Events, DM, Leaderboard, Remove) ===');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-friends-'));
  let proc = null;
  let wsA = null;
  let wsB = null;
  let wsC = null;

  try {
    const port = await findFreePort();
    const base = `http://127.0.0.1:${port}`;
    proc = await startServer(port, tmpDir);

    const authHeaders = (tok, json = false) => ({
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    });

    // 1. Register User A (inviter), User C (manual friend), User D (non-friend control)
    const regA = await fetchJson(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend_user_a', password: 'password123', inviteCode: 'LZ2026' }),
    });
    const regC = await fetchJson(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend_user_c', password: 'password123', inviteCode: 'LZ2026' }),
    });
    const regD = await fetchJson(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend_user_d', password: 'password123', inviteCode: 'LZ2026' }),
    });

    const userA = regA.json?.user;
    const userC = regC.json?.user;
    const userD = regD.json?.user;
    const tokenA = regA.json?.token || '';
    const tokenC = regC.json?.token || '';
    const tokenD = regD.json?.token || '';

    record(
      'friends',
      'Register Users A, C, D with personalInviteCode and residentNo',
      regA.status === 200 &&
        regC.status === 200 &&
        regD.status === 200 &&
        Boolean(userA?.personalInviteCode && userC?.residentNo && userD?.id),
      `codeA=${userA?.personalInviteCode} resC=${userC?.residentNo}`,
    );

    // Connect WS A & C at nearby outdoor coords so both receive WS social_event & peer join metadata
    wsA = await connectWsClient(toWsUrl(base, tokenA), {
      token: tokenA,
      measuredVy: true,
      x: -468,
      y: 8.2,
      z: 452,
      yaw: 0,
    });
    wsC = await connectWsClient(toWsUrl(base, tokenC), {
      token: tokenC,
      x: -466,
      y: 8.2,
      z: 452,
      yaw: 0,
    });

    const joinPeerC = await wsA.waitFor(
      (m) => m.t === 'join' && Array.isArray(m.peers) && m.peers.some((p) => p.id === wsC.id),
      5000,
    );
    const peerCInfo = (joinPeerC.peers || []).find((p) => p.id === wsC.id);
    record(
      'friends',
      'WS join peer payload includes userId & residentNo for authenticated players',
      peerCInfo?.userId === userC.id && peerCInfo?.residentNo === userC.residentNo,
      `userId=${peerCInfo?.userId} residentNo=${peerCInfo?.residentNo}`,
    );

    // A 发送实测速度，C 模拟旧版仅发送离地标记。旧元组原有的第 8 至第 10 项含义不能改变。
    const observeMove = async (src, dst, x, vy) => {
      const match = (row) => row[0] === src.id && row[1] === x && row[6] === 'jump';
      const pending = dst.waitFor((m) => m.t === 's' && m.d?.some(match));
      src.send({ t: 'm', x, y: 9, z: 452, yaw: 0, spd: 0, act: 'jump', vy });
      return (await pending).d.find(match);
    };
    const measured = await observeMove(wsA, wsC, -467.25, -4.25);
    const legacy = await observeMove(wsC, wsA, -466.25, 1);
    record(
      'friends',
      'Signed vertical speed extends only measured moves, never a legacy airborne marker',
      measured[7] === null && measured[8] === 0 && measured[9] === null && measured[10] === -4.25 && legacy.length === 7
    );
    wsA.send({ t: 'm', x: -468, y: 8.2, z: 452, act: 'idle', vy: 0 });
    wsC.send({ t: 'm', x: -466, y: 8.2, z: 452, act: 'idle', vy: 0 });

    // 2. Referral invite registration auto-friending + WS social_event friend_accepted (viaInvite: true)
    const wsInviteFriendP = wsA.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_accepted' && m.viaInvite === true,
      5000,
    );
    const regB = await fetchJson(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'friend_user_b',
        password: 'password123',
        inviteCode: userA.personalInviteCode,
      }),
    });
    const userB = regB.json?.user;
    const tokenB = regB.json?.token || '';
    const wsInviteEv = await wsInviteFriendP;

    const [friendsA1, friendsB1] = await Promise.all([
      fetchJson(`${base}/api/friends`, { headers: authHeaders(tokenA) }),
      fetchJson(`${base}/api/friends`, { headers: authHeaders(tokenB) }),
    ]);
    const aHasB = (friendsA1.json?.friends || []).some((f) => f.userId === userB?.id && f.relation === 'friend');
    const bHasA = (friendsB1.json?.friends || []).some((f) => f.userId === userA?.id && f.relation === 'friend');
    record(
      'friends',
      'Referral invite registration auto-friends inviter & invitee + WS social_event friend_accepted (viaInvite: true)',
      regB.status === 200 &&
        regB.json?.autoFriendedUserId === userA.id &&
        wsInviteEv.fromId === userB.id &&
        wsInviteEv.viaInvite === true &&
        aHasB &&
        bHasA,
      `autoFriended=${regB.json?.autoFriendedUserId} wsFrom=${wsInviteEv.fromId} viaInvite=${wsInviteEv.viaInvite} aHasB=${aHasB} bHasA=${bHasA}`,
    );

    // Connect WS B for subsequent decline event check
    wsB = await connectWsClient(toWsUrl(base, tokenB), {
      token: tokenB,
      x: -464,
      y: 8.2,
      z: 452,
      yaw: 0,
    });

    // 3. Manual /api/friends/request (by residentNo) -> WS friend_request -> /api/friends/respond (accept) -> WS friend_accepted
    const searchC = await fetchJson(`${base}/api/friends?q=${encodeURIComponent(userC.residentNo)}`, {
      headers: authHeaders(tokenA),
    });
    const foundCInDir = (searchC.json?.directory || []).some((d) => d.userId === userC.id && d.relation === 'none');
    record(
      'friends',
      'GET /api/friends?q=<residentNo> finds non-friend citizen in directory',
      searchC.status === 200 && foundCInDir,
      `dirCount=${(searchC.json?.directory || []).length}`,
    );

    const wsReqCP = wsC.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_request' && m.fromId === userA.id,
      5000,
    );
    const reqAC = await fetchJson(`${base}/api/friends/request`, {
      method: 'POST',
      headers: authHeaders(tokenA, true),
      body: JSON.stringify({ residentNo: userC.residentNo }),
    });
    const wsReqCEv = await wsReqCP;
    const unreadCReq = await fetchJson(`${base}/api/friends/unread`, { headers: authHeaders(tokenC) });
    record(
      'friends',
      'POST /api/friends/request (by residentNo) pushes WS social_event friend_request & increments unread friendRequests',
      reqAC.status === 200 &&
        reqAC.json?.status === 'pending' &&
        reqAC.json?.targetUserId === userC.id &&
        wsReqCEv.fromId === userA.id &&
        unreadCReq.status === 200 &&
        unreadCReq.json?.friendRequests === 1 &&
        unreadCReq.json?.total === 1,
      `status=${reqAC.json?.status} friendRequests=${unreadCReq.json?.friendRequests}`,
    );

    const wsAccAP = wsA.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_accepted' && m.fromId === userC.id,
      5000,
    );
    const respAC = await fetchJson(`${base}/api/friends/respond`, {
      method: 'POST',
      headers: authHeaders(tokenC, true),
      body: JSON.stringify({ requesterId: userA.id, accept: true }),
    });
    const wsAccAEv = await wsAccAP;
    record(
      'friends',
      'POST /api/friends/respond (accept) establishes friendship & pushes WS friend_accepted',
      respAC.status === 200 && respAC.json?.status === 'accepted' && wsAccAEv.fromId === userC.id,
      `status=${respAC.json?.status} wsFrom=${wsAccAEv.fromId}`,
    );

    // Also exercise request by userId + decline -> WS friend_declined (B -> C)
    const wsReqBCP = wsC.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_request' && m.fromId === userB.id,
      5000,
    );
    const reqBC = await fetchJson(`${base}/api/friends/request`, {
      method: 'POST',
      headers: authHeaders(tokenB, true),
      body: JSON.stringify({ targetUserId: userC.id }),
    });
    await wsReqBCP;
    const wsDeclBP = wsB.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_declined' && m.fromId === userC.id,
      5000,
    );
    const declBC = await fetchJson(`${base}/api/friends/respond`, {
      method: 'POST',
      headers: authHeaders(tokenC, true),
      body: JSON.stringify({ requesterId: userB.id, accept: false }),
    });
    const wsDeclBEv = await wsDeclBP;
    record(
      'friends',
      'POST /api/friends/request (by targetUserId) + respond(decline) pushes WS friend_declined',
      reqBC.status === 200 &&
        reqBC.json?.status === 'pending' &&
        declBC.status === 200 &&
        declBC.json?.status === 'declined' &&
        wsDeclBEv.fromId === userC.id,
      `reqStatus=${reqBC.json?.status} respStatus=${declBC.json?.status}`,
    );

    // 4. /api/friends/dm send/list + /api/friends/unread count & read-clear + WS dm_new
    const dmText = '风情港见，一起来嗦螺蛳粉！';
    const wsDmCP = wsC.waitFor(
      (m) => m.type === 'social_event' && m.event === 'dm_new' && m.message?.fromId === userA.id,
      5000,
    );
    const dmSend = await fetchJson(`${base}/api/friends/dm`, {
      method: 'POST',
      headers: authHeaders(tokenA, true),
      body: JSON.stringify({ toUserId: userC.id, text: dmText }),
    });
    const wsDmEv = await wsDmCP;
    const unreadBefore = await fetchJson(`${base}/api/friends/unread`, { headers: authHeaders(tokenC) });
    const dmListC = await fetchJson(`${base}/api/friends/dm?peerId=${encodeURIComponent(userA.id)}&limit=60`, {
      headers: authHeaders(tokenC),
    });
    const unreadAfter = await fetchJson(`${base}/api/friends/unread`, { headers: authHeaders(tokenC) });

    record(
      'friends',
      '/api/friends/dm send & list + WS dm_new + /api/friends/unread increment & read-clear',
      dmSend.status === 200 &&
        dmSend.json?.ok === true &&
        dmSend.json?.message?.text === dmText &&
        wsDmEv.message?.text === dmText &&
        unreadBefore.status === 200 &&
        unreadBefore.json?.dm === 1 &&
        unreadBefore.json?.byPeer?.[userA.id] === 1 &&
        unreadBefore.json?.total === 1 &&
        dmListC.status === 200 &&
        (dmListC.json?.messages || []).length === 1 &&
        dmListC.json.messages[0].text === dmText &&
        unreadAfter.status === 200 &&
        unreadAfter.json?.dm === 0 &&
        unreadAfter.json?.total === 0 &&
        !unreadAfter.json?.byPeer?.[userA.id],
      `before=${unreadBefore.json?.dm} after=${unreadAfter.json?.dm} msgs=${dmListC.json?.messages?.length}`,
    );

    // 5. /api/leaderboard?board=river_rush&scope=friends returns self + accepted friends only (excludes non-friend D)
    const [subA, subB, subC, subD] = await Promise.all([
      fetchJson(`${base}/api/leaderboard/submit`, {
        method: 'POST',
        headers: authHeaders(tokenA, true),
        body: JSON.stringify({ board: 'river_rush', score: 42.5, meta: { mode: 'party', falls: 0 } }),
      }),
      fetchJson(`${base}/api/leaderboard/submit`, {
        method: 'POST',
        headers: authHeaders(tokenB, true),
        body: JSON.stringify({ board: 'river_rush', score: 37.8, meta: { mode: 'party', falls: 0 } }),
      }),
      fetchJson(`${base}/api/leaderboard/submit`, {
        method: 'POST',
        headers: authHeaders(tokenC, true),
        body: JSON.stringify({ board: 'river_rush', score: 48.1, meta: { mode: 'party', falls: 1 } }),
      }),
      fetchJson(`${base}/api/leaderboard/submit`, {
        method: 'POST',
        headers: authHeaders(tokenD, true),
        body: JSON.stringify({ board: 'river_rush', score: 31.2, meta: { mode: 'party', falls: 0 } }),
      }),
    ]);
    const lbFriends = await fetchJson(`${base}/api/leaderboard?board=river_rush&period=all&scope=friends`, {
      headers: authHeaders(tokenA),
    });
    const lbIds = (lbFriends.json?.entries || []).map((e) => e.userId);
    record(
      'friends',
      '/api/leaderboard?board=river_rush&scope=friends returns self + friends and excludes non-friends',
      subA.status === 200 &&
        subB.status === 200 &&
        subC.status === 200 &&
        subD.status === 200 &&
        lbFriends.status === 200 &&
        lbFriends.json?.scope === 'friends' &&
        lbIds.length === 3 &&
        lbIds.includes(userA.id) &&
        lbIds.includes(userB.id) &&
        lbIds.includes(userC.id) &&
        !lbIds.includes(userD.id),
      `entries=${lbIds.length} order=${lbIds.join(',')}`,
    );

    // 6. /api/friends/remove removes friendship + WS friend_removed + subsequent DM blocked (403)
    const wsRemCP = wsC.waitFor(
      (m) => m.type === 'social_event' && m.event === 'friend_removed' && m.fromId === userA.id,
      5000,
    );
    const remAC = await fetchJson(`${base}/api/friends/remove`, {
      method: 'POST',
      headers: authHeaders(tokenA, true),
      body: JSON.stringify({ targetUserId: userC.id }),
    });
    const wsRemEv = await wsRemCP;
    const dmBlockedAfterRemove = await fetchJson(`${base}/api/friends/dm`, {
      method: 'POST',
      headers: authHeaders(tokenA, true),
      body: JSON.stringify({ toUserId: userC.id, text: '删好友后再发一条' }),
    });
    const remAgain404 = await fetchJson(`${base}/api/friends/remove`, {
      method: 'POST',
      headers: authHeaders(tokenA, true),
      body: JSON.stringify({ targetUserId: userC.id }),
    });
    const friendsAAfter = await fetchJson(`${base}/api/friends`, { headers: authHeaders(tokenA) });
    const stillHasC = (friendsAAfter.json?.friends || []).some((f) => f.userId === userC.id);

    record(
      'friends',
      '/api/friends/remove deletes friendship, pushes WS friend_removed, blocks subsequent DM (403) & returns 404 on repeat',
      remAC.status === 200 &&
        remAC.json?.removed === true &&
        wsRemEv.fromId === userA.id &&
        !stillHasC &&
        dmBlockedAfterRemove.status === 403 &&
        dmBlockedAfterRemove.json?.ok === false &&
        remAgain404.status === 404,
      `remove=${remAC.status} dmAfter=${dmBlockedAfterRemove.status} repeatRemove=${remAgain404.status}`,
    );

    await Promise.all([wsA.close(), wsB.close(), wsC.close()]);
    wsA = wsB = wsC = null;
    await stopServerGracefully(proc);
    proc = null;
  } catch (err) {
    record('friends', 'Friends system integration suite execution', false, String(err?.stack || err));
  } finally {
    if (wsA) await wsA.close().catch(() => {});
    if (wsB) await wsB.close().catch(() => {});
    if (wsC) await wsC.close().catch(() => {});
    if (proc) await stopServerGracefully(proc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite 2: 1802 Indoor Privacy Isolation Test (ind: 1 vs ind: 0)
 * ============================================================================ */
async function runIndoorPrivacySuite() {
  console.log('\n=== Suite 2: 1802 Indoor Privacy Test (ind: 1 isolation & ind: 0 restore) ===');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-indoor-'));
  let proc = null;
  let wsA = null;
  let wsB = null;
  let wsC = null;

  try {
    const port = await findFreePort();
    const base = `http://127.0.0.1:${port}`;
    const wsUrl = toWsUrl(base);
    proc = await startServer(port, tmpDir);

    const APT_X = -470.0;
    const APT_Y = 58.2;
    const APT_Z = 452.0;

    // Connect A & B indoors (ind: 1) and C outdoors (ind: 0) at the EXACT same (x, z)
    wsA = await connectWsClient(wsUrl, {
      guestName: '1802住户A',
      avatar: buildRealisticAvatarLook(1),
      x: APT_X,
      y: APT_Y,
      z: APT_Z,
      yaw: 0,
      ind: 1,
    });
    wsB = await connectWsClient(wsUrl, {
      guestName: '1802住户B',
      avatar: buildRealisticAvatarLook(2),
      x: APT_X,
      y: APT_Y,
      z: APT_Z,
      yaw: 1.5,
      ind: 1,
    });
    wsC = await connectWsClient(wsUrl, {
      guestName: '楼下路人C',
      avatar: buildRealisticAvatarLook(3),
      x: APT_X,
      y: 8.2,
      z: APT_Z,
      yaw: 0,
      ind: 0,
    });

    // Explicitly push move packets with ind: 1 for A & B, ind: 0 for C
    wsA.send({ t: 'm', x: APT_X, y: APT_Y, z: APT_Z, yaw: 0.1, spd: 0.5, act: 'walk', veh: null, ind: 1 });
    wsB.send({ t: 'm', x: APT_X, y: APT_Y, z: APT_Z, yaw: 1.2, spd: 0.5, act: 'walk', veh: null, ind: 1 });
    wsC.send({ t: 'm', x: APT_X, y: 8.2, z: APT_Z, yaw: 0.0, spd: 0.0, act: 'idle', veh: null, ind: 0 });
    await sleep(450);

    // Move A & B around inside 1802 while still ind: 1 and verify zero cross-visibility
    wsA.send({ t: 'm', x: APT_X + 0.6, y: APT_Y, z: APT_Z - 0.4, yaw: 0.4, spd: 1.2, act: 'walk', veh: null, ind: 1 });
    wsB.send({ t: 'm', x: APT_X + 0.5, y: APT_Y, z: APT_Z - 0.3, yaw: -0.4, spd: 1.2, act: 'walk', veh: null, ind: 1 });
    await sleep(350);

    const indoorIsolated =
      wsA.visiblePeers.size === 0 &&
      wsB.visiblePeers.size === 0 &&
      wsC.visiblePeers.size === 0;

    record(
      'indoor-privacy',
      'Clients sending ind: 1 at the exact same coordinates do NOT see each other or outdoor peers',
      indoorIsolated,
      `visA=${wsA.visiblePeers.size} visB=${wsB.visiblePeers.size} visC=${wsC.visiblePeers.size}`,
    );

    // Switch A & B from ind: 1 -> ind: 0 (exit 1802 apartment to lobby plaza)
    const exitStart = Date.now();
    wsA.send({ t: 'm', x: APT_X, y: 8.2, z: APT_Z, yaw: 0.2, spd: 1.0, act: 'walk', veh: null, ind: 0 });
    wsB.send({ t: 'm', x: APT_X + 1.8, y: 8.2, z: APT_Z + 0.5, yaw: -0.8, spd: 1.0, act: 'walk', veh: null, ind: 0 });

    const waitUntil = async (fn, maxMs = 2000) => {
      const deadline = Date.now() + maxMs;
      while (Date.now() < deadline) {
        if (fn()) return true;
        await sleep(40);
      }
      return fn();
    };

    const allVisibleAfterExit = await waitUntil(
      () =>
        wsA.visiblePeers.has(wsB.id) &&
        wsA.visiblePeers.has(wsC.id) &&
        wsB.visiblePeers.has(wsA.id) &&
        wsB.visiblePeers.has(wsC.id) &&
        wsC.visiblePeers.has(wsA.id) &&
        wsC.visiblePeers.has(wsB.id),
      2000,
    );
    const restoreMs = Date.now() - exitStart;

    record(
      'indoor-privacy',
      'Switching ind: 1 -> 0 immediately restores AOI visibility between all peers',
      allVisibleAfterExit && restoreMs < 1500,
      `visible=${allVisibleAfterExit} restoreMs=${restoreMs}ms visA=${wsA.visiblePeers.size} visB=${wsB.visiblePeers.size} visC=${wsC.visiblePeers.size}`,
    );

    // Re-enter 1802 for A (ind: 0 -> 1): A must vanish from B & C and clear its own peers
    const reenterStart = Date.now();
    wsA.send({ t: 'm', x: APT_X, y: APT_Y, z: APT_Z, yaw: 0, spd: 0, act: 'idle', veh: null, ind: 1 });
    const rehiddenOk = await waitUntil(
      () =>
        wsA.visiblePeers.size === 0 &&
        !wsB.visiblePeers.has(wsA.id) &&
        !wsC.visiblePeers.has(wsA.id) &&
        wsB.visiblePeers.has(wsC.id),
      2000,
    );
    const rehideMs = Date.now() - reenterStart;

    metrics.indoorPrivacy = { indoorIsolated, allVisibleAfterExit, restoreMs, rehiddenOk, rehideMs };

    record(
      'indoor-privacy',
      'Switching ind: 0 -> 1 immediately removes player from AOI and sends leave to peers',
      rehiddenOk && rehideMs < 1500 && proc._unhandledErrors.length === 0 && !proc._unexpectedExit,
      `rehidden=${rehiddenOk} rehideMs=${rehideMs}ms visA=${wsA.visiblePeers.size} visB=${wsB.visiblePeers.size} visC=${wsC.visiblePeers.size}`,
    );

    await Promise.all([wsA.close(), wsB.close(), wsC.close()]);
    wsA = wsB = wsC = null;
    await stopServerGracefully(proc);
    proc = null;
  } catch (err) {
    record('indoor-privacy', '1802 indoor privacy suite execution', false, String(err?.stack || err));
  } finally {
    if (wsA) await wsA.close().catch(() => {});
    if (wsB) await wsB.close().catch(() => {});
    if (wsC) await wsC.close().catch(() => {});
    if (proc) await stopServerGracefully(proc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite 3: Concurrent Login Burst (40 parallel logins + live WS ping/pong RTT)
 * ============================================================================ */
async function runConcurrentLoginBurstSuite() {
  console.log('\n=== Suite 3: Concurrent Login Burst (40 parallel scrypt logins vs WS ping/pong RTT) ===');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-login-burst-'));
  let proc = null;
  const probeClients = [];

  try {
    const port = await findFreePort();
    const base = `http://127.0.0.1:${port}`;
    const wsUrl = toWsUrl(base);
    proc = await startServer(port, tmpDir);

    // Pre-register 4 resident accounts to spread login load cleanly across real stored hashes
    const ACCOUNTS = 4;
    const BURST_LOGINS = 40;
    const creds = [];
    for (let i = 0; i < ACCOUNTS; i++) {
      const username = `burst_user_${i}`;
      const password = `Password_${i}_2026!`;
      const reg = await fetchJson(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, inviteCode: 'LZ2026' }),
      });
      if (reg.status !== 200 || !reg.json?.token) {
        throw new Error(`Pre-register ${username} failed: status=${reg.status} body=${reg.text}`);
      }
      creds.push({ username, password });
    }

    // Connect 4 live WS probe clients measuring continuous ping/pong RTT during the login storm
    const burstRtts = [];
    let pongHandlersActive = false;
    for (let i = 0; i < 4; i++) {
      const c = await connectWsClient(wsUrl, {
        guestName: `延迟探针${i + 1}`,
        x: -470 + i * 2,
        y: 8.2,
        z: 452,
        yaw: 0,
      });
      c.ws.on('message', (raw) => {
        if (!pongHandlersActive) return;
        try {
          const m = JSON.parse(raw.toString());
          if (m.t === 'pong' && typeof m.ts === 'number') {
            burstRtts.push(Math.max(0, Date.now() - m.ts));
          }
        } catch {}
      });
      probeClients.push(c);
    }

    // Start 40ms ping probes across the 4 WS clients while firing 40 concurrent POST /api/auth/login requests
    pongHandlersActive = true;
    const pingTimer = setInterval(() => {
      const now = Date.now();
      for (const c of probeClients) {
        if (c.ws.readyState === WebSocket.OPEN) {
          c.ws.send(JSON.stringify({ t: 'ping', ts: now }));
        }
      }
    }, 40);

    const burstStart = Date.now();
    const loginPromises = [];
    for (let i = 0; i < BURST_LOGINS; i++) {
      const { username, password } = creds[i % creds.length];
      loginPromises.push(
        fetchJson(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        }),
      );
    }
    const loginResults = await Promise.all(loginPromises);
    const burstElapsedMs = Date.now() - burstStart;
    await sleep(160);
    clearInterval(pingTimer);
    pongHandlersActive = false;

    const okLogins = loginResults.filter((r) => r.status === 200 && Boolean(r.json?.token)).length;
    const statusCounts = {};
    for (const r of loginResults) {
      statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    }

    burstRtts.sort((a, b) => a - b);
    const p50Rtt = percentile(burstRtts, 0.5);
    const p95Rtt = percentile(burstRtts, 0.95);
    const maxRtt = burstRtts.length ? burstRtts[burstRtts.length - 1] : -1;

    metrics.loginBurst = {
      burstCount: BURST_LOGINS,
      okLogins,
      statusCounts,
      burstElapsedMs,
      pingSamples: burstRtts.length,
      p50RttMs: p50Rtt,
      p95RttMs: p95Rtt,
      maxRttMs: maxRtt,
    };

    record(
      'login-burst',
      `All ${BURST_LOGINS} concurrent /api/auth/login requests succeed with valid tokens`,
      okLogins === BURST_LOGINS,
      `ok=${okLogins}/${BURST_LOGINS} statuses=${JSON.stringify(statusCounts)} elapsed=${burstElapsedMs}ms`,
    );

    record(
      'login-burst',
      'Async scrypt does NOT freeze event loop during 40-way login burst (WS ping/pong p95 <= 250ms & max <= 250ms)',
      burstRtts.length >= 8 && p95Rtt >= 0 && p95Rtt <= 250 && maxRtt <= 250 && proc._unhandledErrors.length === 0 && !proc._unexpectedExit,
      `samples=${burstRtts.length} p50=${p50Rtt}ms p95=${p95Rtt}ms max=${maxRtt}ms unhandled=${proc._unhandledErrors.length}`,
    );

    await Promise.all(probeClients.map((c) => c.close()));
    probeClients.length = 0;
    await stopServerGracefully(proc);
    proc = null;
  } catch (err) {
    record('login-burst', 'Concurrent login burst suite execution', false, String(err?.stack || err));
  } finally {
    for (const c of probeClients) {
      await c.close().catch(() => {});
    }
    if (proc) await stopServerGracefully(proc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite 4: 200-Player Single-Plaza Stress Test (40m x 40m cell, 544B avatarLook,
 *          AOI Rank-#40 Hysteresis, <= 16 Mbps Egress Budget, Event-Loop Lag)
 * ============================================================================ */
async function runStressSuite() {
  console.log('\n=== Suite 4: 200-Player Single-Plaza Stress Test (40m×40m cell, 544B avatar, 10Hz × 6s) ===');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-stress-'));
  let proc = null;
  const clients = [];

  try {
    const port = await findFreePort();
    const base = `http://127.0.0.1:${port}`;
    const wsUrl = toWsUrl(base);
    proc = await startServer(port, tmpDir);

    const TOTAL = 200;
    const BATCH_SIZE = 40; // Stay comfortably under macOS kern.ipc.somaxconn=128
    // Center the 40m x 40m plaza dead-center in 150m AOI cell (-4, 2) = [-600,-450) x [300,450)
    const PLAZA_CENTER_X = -525;
    const PLAZA_CENTER_Z = 375;
    const PLAZA_HALF = 20; // 40m x 40m
    const sampleAvatarBytes = Buffer.byteLength(JSON.stringify(buildRealisticAvatarLook(0)), 'utf8');

    let unexpectedCloses = 0;
    let wsErrors = 0;
    let totalStateMsgs = 0;
    let measuring = false;
    let steadyTotalBytes = 0;
    const steadyBytesByType = { s: 0, join: 0, leave: 0, count: 0, other: 0 };
    let steadyJoinPeers = 0;
    let steadyLeavePeers = 0;
    let flickerRejoins = 0; // Same peer leaves and re-joins same client within 2000ms (thrashing indicator!)
    const rttSamples = [];
    let isClosing = false;

    const connectOne = (idx) =>
      new Promise((resolve, reject) => {
        const rng = mulberry32(20260401 + idx * 7919);
        const initX = PLAZA_CENTER_X + (rng() * 2 - 1) * (PLAZA_HALF - 1);
        const initZ = PLAZA_CENTER_Z + (rng() * 2 - 1) * (PLAZA_HALF - 1);
        const avatar = buildRealisticAvatarLook(idx);
        const gender = avatar.gender;

        const ws = new WebSocket(wsUrl);
        const visiblePeers = new Set();
        const recentLeftAt = new Map(); // peerId -> ms timestamp when removed during steady window
        const entry = {
          idx,
          ws,
          rng,
          id: null,
          x: initX,
          y: 8.2,
          z: initZ,
          yaw: rng() * Math.PI * 2,
          speed: 1.8 + rng() * 1.2, // realistic walking speed 1.8..3.0 m/s
          visiblePeers,
          maxVisible: 0,
          minVisibleSteady: Infinity,
          welcomed: false,
        };

        const timer = setTimeout(() => {
          try {
            ws.terminate();
          } catch {}
          reject(new Error(`Client #${idx} welcome timeout`));
        }, 12000);

        ws.on('open', () => {
          ws.send(
            JSON.stringify({
              t: 'hello',
              deviceTier: 'high',
              guestName: `柳州市民${idx + 1}`,
              gender,
              avatar,
              x: Number(entry.x.toFixed(2)),
              y: entry.y,
              z: Number(entry.z.toFixed(2)),
              yaw: Number(entry.yaw.toFixed(2)),
            }),
          );
        });

        ws.on('message', (raw) => {
          const byteLen = Buffer.isBuffer(raw) ? raw.byteLength : Buffer.byteLength(String(raw), 'utf8');
          let msg;
          try {
            msg = JSON.parse(raw.toString());
          } catch {
            return;
          }

          if (measuring) {
            steadyTotalBytes += byteLen;
            if (msg.t === 's') steadyBytesByType.s += byteLen;
            else if (msg.t === 'join') steadyBytesByType.join += byteLen;
            else if (msg.t === 'leave') steadyBytesByType.leave += byteLen;
            else if (msg.t === 'count') steadyBytesByType.count += byteLen;
            else steadyBytesByType.other += byteLen;
          }

          if (msg.t === 'welcome') {
            entry.id = msg.id;
            entry.welcomed = true;
            clearTimeout(timer);
            resolve(entry);
          } else if (msg.t === 'join' && Array.isArray(msg.peers)) {
            const nowMs = Date.now();
            for (const p of msg.peers) {
              if (p && p.id) {
                visiblePeers.add(p.id);
                if (measuring) {
                  steadyJoinPeers += 1;
                  const leftTs = recentLeftAt.get(p.id);
                  if (leftTs !== undefined && nowMs - leftTs <= 2000) {
                    flickerRejoins += 1;
                  }
                }
              }
            }
            if (visiblePeers.size > entry.maxVisible) entry.maxVisible = visiblePeers.size;
          } else if (msg.t === 'leave' && Array.isArray(msg.ids)) {
            const nowMs = Date.now();
            for (const id of msg.ids) {
              visiblePeers.delete(id);
              if (measuring) {
                steadyLeavePeers += 1;
                recentLeftAt.set(id, nowMs);
              }
            }
          } else if (msg.t === 's') {
            totalStateMsgs += 1;
          } else if (msg.t === 'pong' && typeof msg.ts === 'number') {
            if (measuring) {
              rttSamples.push(Math.max(0, Date.now() - msg.ts));
            }
          }
        });

        ws.on('error', () => {
          wsErrors += 1;
        });

        ws.on('close', () => {
          if (!isClosing) unexpectedCloses += 1;
        });
      });

    const connectStart = Date.now();
    for (let start = 0; start < TOTAL; start += BATCH_SIZE) {
      const batch = [];
      for (let i = start; i < Math.min(TOTAL, start + BATCH_SIZE); i++) {
        batch.push(connectOne(i));
      }
      const connectedBatch = await Promise.all(batch);
      clients.push(...connectedBatch);
    }
    const connectElapsedMs = Date.now() - connectStart;

    // Wait for initial AOI join ramp-up to settle before starting steady-state walking measurement
    // (Under extreme crowd >=160/cell, server caps joins at AOI_EXTREME_MAX_JOINS_PER_TICK=4/tick up to cap=26)
    const fillDeadline = Date.now() + 2600;
    while (Date.now() < fillDeadline) {
      let minVis = Infinity;
      for (const c of clients) {
        if (c.visiblePeers.size < minVis) minVis = c.visiblePeers.size;
      }
      if (minVis >= 24) break;
      await sleep(100);
    }
    await sleep(300);

    const healthDuring = await fetchJson(`${base}/api/health`);
    const onlineCount = healthDuring.json?.onlineCount ?? -1;
    const aoiCellsDuring = healthDuring.json?.aoiCells ?? -1;
    record(
      'stress',
      `All 200 clients with ~${sampleAvatarBytes}B avatarLook connect inside 1 plaza cell (40m×40m)`,
      clients.length === TOTAL &&
        onlineCount === TOTAL &&
        aoiCellsDuring === 1 &&
        unexpectedCloses === 0 &&
        wsErrors === 0,
      `connected=${clients.length}/${TOTAL} online=${onlineCount} aoiCells=${aoiCellsDuring} avatarBytes=${sampleAvatarBytes}B connectMs=${connectElapsedMs}`,
    );

    // Steady-state 10Hz x 6s continuous random walking inside the 40m x 40m plaza cell
    const TICKS = 60;
    const DT = 0.1;
    const minX = PLAZA_CENTER_X - PLAZA_HALF;
    const maxX = PLAZA_CENTER_X + PLAZA_HALF;
    const minZ = PLAZA_CENTER_Z - PLAZA_HALF;
    const maxZ = PLAZA_CENTER_Z + PLAZA_HALF;

    measuring = true;
    const steadyStartMs = Date.now();
    for (let tick = 0; tick < TICKS; tick++) {
      const t0 = Date.now();
      for (let i = 0; i < clients.length; i++) {
        const c = clients[i];
        if (c.ws.readyState !== WebSocket.OPEN) continue;

        // Smooth random walk steering inside 40m x 40m plaza (tests rank-#40 hysteresis under continuous crowd motion)
        c.yaw += (c.rng() - 0.5) * 0.55;
        let nx = c.x + Math.cos(c.yaw) * c.speed * DT;
        let nz = c.z + Math.sin(c.yaw) * c.speed * DT;
        if (nx < minX || nx > maxX) {
          c.yaw = Math.PI - c.yaw;
          nx = Math.max(minX, Math.min(maxX, nx));
        }
        if (nz < minZ || nz > maxZ) {
          c.yaw = -c.yaw;
          nz = Math.max(minZ, Math.min(maxZ, nz));
        }
        c.x = nx;
        c.z = nz;

        c.ws.send(
          JSON.stringify({
            t: 'm',
            x: Math.round(c.x * 100) / 100,
            y: c.y,
            z: Math.round(c.z * 100) / 100,
            yaw: Math.round(c.yaw * 100) / 100,
            spd: Math.round(c.speed * 10) / 10,
            act: 'walk',
            veh: null,
          }),
        );

        if (tick % 5 === 0 && i % 10 === 0) {
          c.ws.send(JSON.stringify({ t: 'ping', ts: Date.now() }));
        }
        if (tick % 10 === 9 && c.visiblePeers.size < c.minVisibleSteady) {
          c.minVisibleSteady = c.visiblePeers.size;
        }
      }
      const elapsed = Date.now() - t0;
      if (elapsed < 100) await sleep(100 - elapsed);
    }
    await sleep(250);
    const steadyEndMs = Date.now();
    measuring = false;

    const windowSec = Math.max(0.5, (steadyEndMs - steadyStartMs) / 1000);
    const toMbps = (bytes) => Number(((bytes * 8) / (windowSec * 1_000_000)).toFixed(2));
    const outboundMbps = toMbps(steadyTotalBytes);
    const stateMbps = toMbps(steadyBytesByType.s);
    const joinMbps = toMbps(steadyBytesByType.join);
    const leaveMbps = toMbps(steadyBytesByType.leave);
    const joinsPerClientPerSec = Number((steadyJoinPeers / (TOTAL * windowSec)).toFixed(2));
    const leavesPerClientPerSec = Number((steadyLeavePeers / (TOTAL * windowSec)).toFixed(2));
    const flickerPerClientPerSec = Number((flickerRejoins / (TOTAL * windowSec)).toFixed(3));

    let maxVisibleAll = 0;
    let minVisibleSteady = Infinity;
    for (const c of clients) {
      if (c.maxVisible > maxVisibleAll) maxVisibleAll = c.maxVisible;
      if (c.minVisibleSteady < minVisibleSteady) minVisibleSteady = c.minVisibleSteady;
    }

    rttSamples.sort((a, b) => a - b);
    const p50Rtt = percentile(rttSamples, 0.5);
    const p95Rtt = percentile(rttSamples, 0.95);
    const maxRtt = rttSamples.length ? rttSamples[rttSamples.length - 1] : -1;

    // Inspect server process RSS memory via ps
    let serverRssMb = -1;
    try {
      const { execFileSync } = require('node:child_process');
      const rssKb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(proc.pid)], { encoding: 'utf8' }).trim());
      if (Number.isFinite(rssKb)) serverRssMb = Math.round((rssKb / 1024) * 10) / 10;
    } catch {
      // ignore
    }

    metrics.stress = {
      clients: clients.length,
      onlineCount,
      aoiCells: aoiCellsDuring,
      avatarBytes: sampleAvatarBytes,
      windowSec: Number(windowSec.toFixed(2)),
      maxVisibleAll,
      minVisibleSteady,
      totalStateMsgs,
      steadyJoinPeers,
      steadyLeavePeers,
      joinsPerClientPerSec,
      leavesPerClientPerSec,
      flickerRejoins,
      flickerPerClientPerSec,
      outboundMbps,
      stateMbps,
      joinMbps,
      leaveMbps,
      p50RttMs: p50Rtt,
      p95RttMs: p95Rtt,
      maxRttMs: maxRtt,
      serverRssMb,
    };

    record(
      'stress',
      'AOI strictly caps per-client visible peers <= 40 (extreme-crowd tier cap = 26) across all 200 players in 1 plaza cell',
      maxVisibleAll <= 40 && maxVisibleAll >= 24 && minVisibleSteady >= 22,
      `visibleRange=[${minVisibleSteady}..${maxVisibleAll}] stateMsgs=${totalStateMsgs}`,
    );

    record(
      'stress',
      'AOI rank-#40 hysteresis prevents join/leave thrashing storm (joins/client/s <= 4.0 & flicker <= 0.5/client/s)',
      joinsPerClientPerSec <= 4.0 && flickerPerClientPerSec <= 0.5,
      `joins=${steadyJoinPeers} (${joinsPerClientPerSec}/client/s) leaves=${steadyLeavePeers} (${leavesPerClientPerSec}/client/s) flickerRejoins=${flickerRejoins} (${flickerPerClientPerSec}/client/s)`,
    );

    record(
      'stress',
      'Server aggregate outbound bandwidth well under 30 Mbps (target <= 16 Mbps) for 200-in-1 plaza',
      outboundMbps > 0 && outboundMbps <= 16.0,
      `total=${outboundMbps} Mbps (state=${stateMbps} join=${joinMbps} leave=${leaveMbps} window=${windowSec.toFixed(2)}s)`,
    );

    record(
      'stress',
      'Zero crashes/unhandled rejections/drops, low event-loop lag (p95 < 250ms), bounded RSS (< 512MB)',
      unexpectedCloses === 0 &&
        wsErrors === 0 &&
        proc._unhandledErrors.length === 0 &&
        !proc._unexpectedExit &&
        p95Rtt >= 0 &&
        p95Rtt < 250 &&
        (serverRssMb < 0 || serverRssMb < 512),
      `drops=${unexpectedCloses} wsErrs=${wsErrors} unhandled=${proc._unhandledErrors.length} rttP50=${p50Rtt}ms rttP95=${p95Rtt}ms rttMax=${maxRtt}ms serverRSS=${serverRssMb}MB`,
    );

    // Disconnect all 200 clients (mix 190 graceful close + 10 abrupt terminate to verify zero slow/abrupt-client leaks)
    isClosing = true;
    await Promise.all(
      clients.map(
        (c, idx) =>
          new Promise((res) => {
            if (c.ws.readyState === WebSocket.CLOSED) return res();
            c.ws.once('close', () => res());
            try {
              if (idx % 20 === 0) {
                c.ws.terminate();
              } else {
                c.ws.close();
              }
            } catch {
              res();
            }
            setTimeout(() => {
              try {
                c.ws.terminate();
              } catch {}
              res();
            }, 1500);
          }),
      ),
    );
    await sleep(400);
    const healthAfter = await fetchJson(`${base}/api/health`);
    const socketsZero =
      typeof healthAfter.json?.connectedSockets === 'number' ? healthAfter.json.connectedSockets === 0 : true;
    record(
      'stress',
      'All 200 clients disconnect cleanly with zero slow-client/AOI leaks (onlineCount === 0, aoiCells === 0)',
      healthAfter.json?.onlineCount === 0 && healthAfter.json?.aoiCells === 0 && socketsZero,
      `onlineAfter=${healthAfter.json?.onlineCount} aoiCellsAfter=${healthAfter.json?.aoiCells}`,
    );

    await stopServerGracefully(proc);
    proc = null;
  } catch (err) {
    record('stress', '200-player single-plaza stress suite execution', false, String(err?.stack || err));
  } finally {
    for (const c of clients) {
      try {
        c.ws.terminate();
      } catch {}
    }
    if (proc) await stopServerGracefully(proc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite 3: Real 2-Player Playwright Browser E2E (Local or Live)
 * ============================================================================ */
async function attachErrorListeners(page, label, bucket) {
  page.on('pageerror', (err) => {
    bucket.pageErrors.push(`[${label}] ${String(err)}`);
  });
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error') {
      const isGeneric404 = /^Failed to load resource: the server responded with a status of 404\b/i.test(text);
      if (!isGeneric404) {
        bucket.consoleErrors.push(`[${label}] ${text}`);
      }
    }
  });
}

async function waitForGameAndMp(page, label, timeoutMs = 120000) {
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
    { timeout: timeoutMs },
  );
  await page.waitForFunction(
    () => Boolean(window.__LZ_MP__ && window.__LZ_MP__.connected && window.__LZ_MP__.selfId),
    undefined,
    { timeout: 20000 },
  );
  return page.evaluate(() => ({
    selfId: window.__LZ_MP__.selfId,
    onlineCount: window.__LZ_MP__.onlineCount,
    self: window.__LZ_MP__.self,
    pos: {
      x: Number(window.__MAP_STUDIO__.player.position.x.toFixed(2)),
      y: Number(window.__MAP_STUDIO__.player.position.y.toFixed(2)),
      z: Number(window.__MAP_STUDIO__.player.position.z.toFixed(2)),
    },
  }));
}

async function runBrowserE2ESuite({ baseUrl, isLive, screenshotPath }) {
  const suiteName = isLive ? 'live-e2e' : 'e2e';
  console.log(`\n=== Suite ${isLive ? 'Live-2' : '3'}: Real 2-Player Playwright Browser E2E (${baseUrl}) ===`);

  const { chromium } = require('playwright-core');
  let browser = null;
  let tmpDir = null;
  let proc = null;

  const errs = { pageErrors: [], consoleErrors: [] };

  try {
    let targetBase = baseUrl;
    if (!targetBase) {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-e2e-'));
      const port = await findFreePort();
      proc = await startServer(port, tmpDir);
      targetBase = `http://127.0.0.1:${port}`;
    }

    let tokenA = '';
    let tokenB = '';
    if (!isLive) {
      // Register two real authenticated residents on isolated local server so reload-restore & resident badges are tested end-to-end
      const regA = await fetchJson(`${targetBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'liuzhou_alice', password: 'password123', inviteCode: 'LZ2026' }),
      });
      const regB = await fetchJson(`${targetBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'liuzhou_bob', password: 'password123', inviteCode: 'LZ2026' }),
      });
      tokenA = regA.json?.token || '';
      tokenB = regB.json?.token || '';
      if (!tokenA || !tokenB) {
        throw new Error(`Failed to register E2E users: A=${regA.status} B=${regB.status}`);
      }

      // Initialize profiles with distinct names & outfits so they spawn directly in-world as residents
      const savedA = await fetchJson(`${targetBase}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          baseRevision: regA.json.saveRevision,
          profile: {
            ...regA.json.profile,
            initialized: true,
            hasExitedApartment: true,
            name: '螺蛳粉小妹',
            gender: 'female',
            avatarLook: { jacketColor: '#ff5a6e', pantsColor: '#253147', hairColor: '#2a1d17' },
          },
        }),
      });
      const savedB = await fetchJson(`${targetBase}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
        body: JSON.stringify({
          baseRevision: regB.json.saveRevision,
          profile: {
            ...regB.json.profile,
            initialized: true,
            hasExitedApartment: true,
            name: '柳江阿哥',
            gender: 'male',
            avatarLook: { jacketColor: '#2b6cb0', pantsColor: '#1e293b', hairColor: '#1a1a1a' },
          },
        }),
      });
      if (!savedA.json?.ok || !savedB.json?.ok) {
        throw new Error(`Failed to initialize E2E profiles: A=${savedA.status} B=${savedB.status}`);
      }
    }

    const executablePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });

    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 720 } });

    if (tokenA) {
      await ctxA.addInitScript((tok) => {
        localStorage.setItem('lz_auth_token_v1', tok);
      }, tokenA);
    }
    if (tokenB) {
      await ctxB.addInitScript((tok) => {
        localStorage.setItem('lz_auth_token_v1', tok);
      }, tokenB);
    }

    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    await attachErrorListeners(pageA, 'PlayerA', errs);
    await attachErrorListeners(pageB, 'PlayerB', errs);

    const gameUrlA = `${targetBase.replace(/\/$/, '')}/?autostart=1&quality=balanced`;
    const gameUrlB = isLive
      ? gameUrlA
      : `${targetBase.replace(/\/$/, '')}/?autostart=1&quality=balanced&netlag=40&netjitter=30&netspike=0.01&netseed=20260501`;
    await Promise.all([
      pageA.goto(gameUrlA, { waitUntil: 'domcontentloaded', timeout: 60000 }),
      pageB.goto(gameUrlB, { waitUntil: 'domcontentloaded', timeout: 60000 }),
    ]);

    const [bootA, bootB] = await Promise.all([
      waitForGameAndMp(pageA, 'PlayerA'),
      waitForGameAndMp(pageB, 'PlayerB'),
    ]);

    record(
      suiteName,
      'Both Playwright players boot & connect to /ws',
      Boolean(bootA.selfId && bootB.selfId && bootA.selfId !== bootB.selfId),
      `A=${bootA.selfId} (online=${bootA.onlineCount}) B=${bootB.selfId} (online=${bootB.onlineCount})`,
    );

    if (!isLive) await Promise.all([pageA.evaluate(useGroundScene), pageB.evaluate(useGroundScene)]);

    // Place Player A and Player B within 4.5m of each other on clear plaza pavement facing each other
    const spotA = { x: -468.0, z: 452.0, yaw: Math.PI * 0.5 }; // facing +X toward Player B
    const spotB = { x: -463.5, z: 452.2, yaw: -Math.PI * 0.5 }; // facing -X toward Player A

    const placePlayers = () => Promise.all([
      pageA.evaluate(({ x, z, yaw }) => {
        const M = window.__MAP_STUDIO__;
        M.player.teleport(x, z, null, { yaw, exact: false, silent: true });
        if (M.player.group) M.player.group.rotation.y = yaw;
        M.multiplayer.sendMoveState(
          {
            x: M.player.position.x,
            y: M.player.position.y,
            z: M.player.position.z,
            yaw,
            spd: 0,
            act: 'idle',
            veh: null,
          },
          true,
        );
      }, spotA),
      pageB.evaluate(({ x, z, yaw }) => {
        const M = window.__MAP_STUDIO__;
        M.player.teleport(x, z, null, { yaw, exact: false, silent: true });
        if (M.player.group) M.player.group.rotation.y = yaw;
        // Aim Player B's camera directly toward Player A so both avatars & HUD frame nicely
        M.player.lookYaw = yaw;
        M.multiplayer.sendMoveState(
          {
            x: M.player.position.x,
            y: M.player.position.y,
            z: M.player.position.z,
            yaw,
            spd: 0,
            act: 'idle',
            veh: null,
          },
          true,
        );
      }, spotB),
    ]);
    await placePlayers();

    // Wait until both see each other in RemotePlayerManager (peerCount >= 1) and 3D avatar group is visible
    await Promise.all([
      pageA.waitForFunction(() => (window.__MAP_STUDIO__?.remotePlayers?.getPeerCount?.() || 0) >= 1, undefined, { timeout: 10000 }),
      pageB.waitForFunction(() => (window.__MAP_STUDIO__?.remotePlayers?.getPeerCount?.() || 0) >= 1, undefined, { timeout: 10000 }),
    ]);

    const visCheck = await Promise.all([
      pageA.evaluate(() => {
        const rp = window.__MAP_STUDIO__.remotePlayers;
        const peers = rp.getPeers();
        return {
          peerCount: rp.getPeerCount(),
          groupVisible: rp.group.visible && rp.group.children.length >= 1,
          onlineCount: window.__LZ_MP__.onlineCount,
          nearest: rp.getNearestPeer(window.__MAP_STUDIO__.player.position.x, window.__MAP_STUDIO__.player.position.z, 7),
          peers,
        };
      }),
      pageB.evaluate(() => {
        const rp = window.__MAP_STUDIO__.remotePlayers;
        const peers = rp.getPeers();
        return {
          peerCount: rp.getPeerCount(),
          groupVisible: rp.group.visible && rp.group.children.length >= 1,
          onlineCount: window.__LZ_MP__.onlineCount,
          nearest: rp.getNearestPeer(window.__MAP_STUDIO__.player.position.x, window.__MAP_STUDIO__.player.position.z, 7),
          peers,
        };
      }),
    ]);

    record(
      suiteName,
      'Both players see each other in RemotePlayerManager (peerCount >= 1, 3D avatar visible, nearby <= 7m)',
      visCheck[0].peerCount >= 1 &&
        visCheck[1].peerCount >= 1 &&
        visCheck[0].groupVisible &&
        visCheck[1].groupVisible &&
        Boolean(visCheck[0].nearest) &&
        Boolean(visCheck[1].nearest),
      `A_peers=${visCheck[0].peerCount} dist=${visCheck[0].nearest?.dist?.toFixed(2)}m | B_peers=${visCheck[1].peerCount} dist=${visCheck[1].nearest?.dist?.toFixed(2)}m | online=${visCheck[1].onlineCount}`,
    );

    if (!isLive) {
      await verifyAirborneMovement(pageA, pageB, bootA.selfId, bootB.selfId, (name, ok) => record(suiteName, name, ok));
      // 水流会横向推动两名玩家。落地后恢复原地面测试起点，避免影响后续交互与弧线测试。
      await placePlayers();
      await sleep(700);
    }

    // Wait for Player B's nearby interaction bar to appear in DOM
    await pageB.waitForFunction(
      () => {
        const el = document.querySelector('#lz-mp-hud .lz-mp-nearby');
        return Boolean(el && !el.hidden);
      },
      undefined,
      { timeout: 6000 },
    );

    await startTrace(pageB, { peerId: bootA.selfId });
    // Player A opens chat drawer and sends a chat message + triggers a 'noodle' interaction toward Player B
    const chatText = isLive ? '香港服务器联机实测！一起来嗦螺蛳粉 🍜' : '柳州嗦粉走起！欢迎来到网上柳州 🍜';
    await pageA.evaluate((text) => {
      const hud = window.__MAP_STUDIO__.multiplayerHud;
      hud.setDrawerOpen(true);
      const input = document.querySelector('#lz-mp-hud .lz-mp-input');
      const form = document.querySelector('#lz-mp-hud .lz-mp-form');
      if (input && form) {
        input.value = text;
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    }, chatText);

    // Player A clicks the 'noodle' interaction button in the nearby bar (or triggers interact)
    await pageA.evaluate(() => {
      const btn = document.querySelector('#lz-mp-hud [data-mp-interact="noodle"]');
      if (btn) {
        btn.click();
      } else {
        const near = window.__MAP_STUDIO__.multiplayerHud.getNearbyPeer();
        if (near) window.__MAP_STUDIO__.multiplayer.sendInteract(near.id, 'noodle');
      }
    });

    // 消息入队与头像气泡绘制分属不同帧。分别等待并确认发送者，保留原有 8 秒收包门限。
    try {
      await pageB.waitForFunction((expectedText) => {
        const feed = window.__MAP_STUDIO__?.multiplayerHud?.getFeed?.() || [];
        const events = window.__LZ_MP__?.recentInteracts || [];
        return feed.some((item) => item.type === 'chat' && item.text === expectedText) &&
          events.some((item) => item.kind === 'noodle');
      }, chatText, { timeout: 8000 });
      await pageB.waitForFunction((id) => {
        const players = window.__MAP_STUDIO__?.remotePlayers;
        return players?.getChatBubbleState?.(id)?.visible ?? players?.getPeer?.(id)?.hasChatBubble;
      }, bootA.selfId, { timeout: 2500 });
    } catch (err) {
      await endTrace(pageB, 'chat', false, { error: err.message });
      throw err;
    }

    // Open Player B's chat drawer so HUD feed + online pill + nearby bar + Player A's 3D avatar + chat bubble are all visible
    const bUiState = await pageB.evaluate(({ expectedText, sender }) => {
      const M = window.__MAP_STUDIO__;
      M.multiplayerHud.setDrawerOpen(true);
      const feed = M.multiplayerHud.getFeed();
      const interacts = window.__LZ_MP__?.recentInteracts || [];
      const peers = M.remotePlayers.getPeers();
      const pillText = document.querySelector('#lz-mp-hud .lz-mp-pill')?.textContent?.trim() || '';
      const interactDom = Boolean(document.querySelector('#lz-mp-hud .lz-mp-msg.interact'));
      const nearbyVisible = Boolean(document.querySelector('#lz-mp-hud .lz-mp-nearby') && !document.querySelector('#lz-mp-hud .lz-mp-nearby').hidden);
      const hasBubble = peers.some((p) => p.id === sender && p.hasChatBubble);
      return {
        gotChat: feed.some((f) => f.type === 'chat' && f.text === expectedText),
        gotInteract: interacts.some((ev) => ev.kind === 'noodle'),
        chatOnlyFeed: feed.every((f) => f.type === 'chat'),
        interactDom,
        nearbyVisible,
        hasBubble,
        pillText,
      };
    }, { expectedText: chatText, sender: bootA.selfId });
    const chatPassed = bUiState.gotChat && bUiState.gotInteract && bUiState.chatOnlyFeed &&
      !bUiState.interactDom && bUiState.nearbyVisible && bUiState.hasBubble;
    await endTrace(pageB, 'chat', chatPassed, bUiState);

    record(
      suiteName,
      'Player A typed chat in drawer + noodle interaction delivered without polluting chat channel',
      chatPassed,
      `pill="${bUiState.pillText}" chatOnlyFeed=${bUiState.chatOnlyFeed} interactDom=${bUiState.interactDom} nearbyBar=${bUiState.nearbyVisible} chatBubble=${bUiState.hasBubble}`,
    );

    // Also make Player A play a wave emote right before screenshot so scene looks lively
    await pageA.evaluate(() => {
      const near = window.__MAP_STUDIO__.multiplayerHud.getNearbyPeer();
      if (near) window.__MAP_STUDIO__.multiplayer.sendInteract(near.id, 'wave');
    });
    await sleep(500);

    // Capture full-window 1280x720 screenshot on Player B's viewport
    if (screenshotPath) {
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      await pageB.screenshot({ path: screenshotPath, fullPage: false });
      const stat = await fs.stat(screenshotPath);
      record(
        suiteName,
        'Captured clean 1280x720 multiplayer HUD & 3D interaction screenshot',
        stat.size > 10000,
        `${screenshotPath} (${Math.round(stat.size / 1024)} KB)`,
      );
    }

    // Phase 5 Live Weak-Network Smoothness Check (Player B runs with ?netlag=40&netjitter=30&netspike=0.01)
    if (!isLive) {
      const [netSimA, netSimB] = await Promise.all([
        pageA.evaluate(() => window.__MAP_STUDIO__?.remotePlayers?.getNetSimConfig?.() || null),
        pageB.evaluate(() => window.__MAP_STUDIO__?.remotePlayers?.getNetSimConfig?.() || null),
      ]);

      await pageB.evaluate(() => {
        window.__MAP_STUDIO__?.remotePlayers?.resetSmoothnessTelemetry?.();
      });

      await startTrace(pageB, { peerId: bootA.selfId });
      // Record Player A's initial rendered position on Player B, then drive Player A along a smooth curved plaza arc at ~10Hz
      const peerStartOnB = await pageB.evaluate((aid) => {
        const p = window.__MAP_STUDIO__?.remotePlayers?.getPeer?.(aid);
        return p ? { x: p.x, y: p.y, z: p.z, yaw: p.yaw } : null;
      }, bootA.selfId);

      const ARC_STEPS = 20;
      const ARC_RADIUS = 10.5;
      const ARC_CENTER_X = spotA.x;
      const ARC_CENTER_Z = spotA.z - ARC_RADIUS;
      let prevArcX = spotA.x;
      let prevArcZ = spotA.z;
      for (let step = 1; step <= ARC_STEPS; step++) {
        const theta = (step / ARC_STEPS) * 1.15; // smooth ~66° curved arc (~12m path)
        const ax = ARC_CENTER_X + Math.sin(theta) * ARC_RADIUS;
        const az = ARC_CENTER_Z + Math.cos(theta) * ARC_RADIUS;
        const ayaw = Math.atan2(ax - prevArcX, az - prevArcZ);
        prevArcX = ax;
        prevArcZ = az;
        await pageA.evaluate(
          ({ x, z, yaw }) => {
            const M = window.__MAP_STUDIO__;
            M.player.teleport(x, z, null, { yaw, exact: false, silent: true });
            if (M.player.group) M.player.group.rotation.y = yaw;
            M.multiplayer.sendMoveState(
              {
                x: M.player.position.x,
                y: M.player.position.y,
                z: M.player.position.z,
                yaw,
                spd: 6.2,
                act: 'run',
                veh: null,
              },
              true,
            );
          },
          { x: ax, z: az, yaw: ayaw },
        );
        await sleep(95);
      }
      await sleep(320);

      const weakNetReport = await pageB.evaluate((aid) => {
        const rp = window.__MAP_STUDIO__?.remotePlayers;
        const tel = rp?.getSmoothnessTelemetry?.() || null;
        const peer = rp?.getPeer?.(aid) || null;
        return { tel, peer };
      }, bootA.selfId);

      const travelDist =
        peerStartOnB && weakNetReport.peer
          ? Math.hypot(weakNetReport.peer.x - peerStartOnB.x, weakNetReport.peer.z - peerStartOnB.z)
          : 0;
      const peerSummary = (weakNetReport.tel?.peers || []).find((p) => p.id === bootA.selfId) || null;
      const renderDelayMs = peerSummary?.renderDelayMs ?? -1;
      const avgDtNormKinkDeg = weakNetReport.tel?.avgDtNormKinkDeg ?? 999;
      const maxDtNormKinkDeg = weakNetReport.tel?.maxDtNormKinkDeg ?? 999;
      const maxFrameStepM = weakNetReport.tel?.maxFrameStepM ?? 999;
      const delayedCount = (weakNetReport.tel?.netSim?.delayedCount ?? 0) - (netSimB?.delayedCount ?? 0);

      metrics.phase5LiveWeakNet = {
        netSimDefaultOff: Boolean(netSimA && netSimA.enabled === false),
        netSimWeakConfig: netSimB,
        delayedCount,
        travelDistM: Number(travelDist.toFixed(2)),
        renderDelayMs,
        jitterMs: peerSummary?.jitterMs ?? -1,
        kinkSamples: weakNetReport.tel?.kinkSamples ?? 0,
        avgKinkDeg: weakNetReport.tel?.avgKinkDeg ?? -1,
        avgDtNormKinkDeg,
        maxDtNormKinkDeg,
        maxFrameStepM,
        correctionInjects: weakNetReport.tel?.totalCorrectionInjects ?? 0,
        extrapolationFrames: weakNetReport.tel?.totalExtrapolationFrames ?? 0,
      };

      const weakNetworkPassed =
        Boolean(netSimA && netSimA.enabled === false) &&
          Boolean(netSimB && netSimB.enabled === true && netSimB.lagMs === 40 && netSimB.jitterMs === 30 && netSimB.spikeProb === 0.01) &&
          delayedCount >= 10 &&
          travelDist >= 4.0 &&
          renderDelayMs >= HERMITE_DEFAULTS.MIN_RENDER_DELAY_MS - 1 &&
          renderDelayMs <= HERMITE_DEFAULTS.MAX_RENDER_DELAY_MS + 1 &&
          (weakNetReport.tel?.kinkSamples ?? 0) >= 8 &&
          avgDtNormKinkDeg < 4.5 &&
          maxFrameStepM < 1.8;
      const groundTrace = await endTrace(pageB, 'weak-network', weakNetworkPassed, metrics.phase5LiveWeakNet);
      const onPavement = groundTrace.frames.filter(frame => frame.peer && !frame.lifting && !frame.otherworld &&
        Math.abs(frame.position[1] - frame.peer[1]) < 1.5);
      record(suiteName, 'Both avatars stay on the ground throughout the weak-network run',
        onPavement.length > 0 && onPavement.length === groundTrace.frames.length,
        'ground frames ' + onPavement.length + '/' + groundTrace.frames.length);
      record(
        suiteName,
        'Phase 5 weak-network E2E (?netlag=40&netjitter=30&netspike=0.01): smooth curved motion, adaptive delay & bounded kink',
        weakNetworkPassed,
        `defaultOff=${netSimA?.enabled === false} delayed=${delayedCount} travel=${travelDist.toFixed(2)}m delay=${renderDelayMs}ms jitter=${peerSummary?.jitterMs}ms samples=${weakNetReport.tel?.kinkSamples} avgKink60=${avgDtNormKinkDeg}° maxKink60=${maxDtNormKinkDeg}° maxStep=${maxFrameStepM}m corr=${weakNetReport.tel?.totalCorrectionInjects}`,
      );
    }

    // Local Gate 1: Move Player A to a new distinct world coordinate, save, reload, and verify realtime position restores!
    if (!isLive) {
      const targetPos = { x: -442.5, z: 438.25, yaw: 0.85 };
      const savedPosBeforeReload = await pageA.evaluate(({ x, z, yaw }) => {
        const M = window.__MAP_STUDIO__;
        M.player.teleport(x, z, null, { yaw, exact: false, silent: true });
        const p = M.player.position;
        M.multiplayer.sendMoveState({ x: p.x, y: p.y, z: p.z, yaw, spd: 0, act: 'idle', veh: null }, true);
        M.multiplayer.sendSaveNow({ x: p.x, y: p.y, z: p.z, yaw, vehicleId: null, mode: 'foot' });
        return { x: Number(p.x.toFixed(2)), y: Number(p.y.toFixed(2)), z: Number(p.z.toFixed(2)), yaw };
      }, targetPos);

      // Give WS save ack + DB write a short beat before reloading
      await sleep(500);
      await pageA.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
      const afterReload = await waitForGameAndMp(pageA, 'PlayerA-reloaded');
      await sleep(600);
      const restoredPos = await pageA.evaluate(() => {
        const p = window.__MAP_STUDIO__.player.position;
        return {
          x: Number(p.x.toFixed(2)),
          y: Number(p.y.toFixed(2)),
          z: Number(p.z.toFixed(2)),
          savedState: window.__LZ_MP__.savedState,
        };
      });

      const dx = restoredPos.x - savedPosBeforeReload.x;
      const dz = restoredPos.z - savedPosBeforeReload.z;
      const distErr = Math.hypot(dx, dz);
      record(
        suiteName,
        'Reloading Player A restores realtime saved world position',
        Boolean(restoredPos.savedState) && distErr <= 3.0,
        `before=(${savedPosBeforeReload.x},${savedPosBeforeReload.z}) restored=(${restoredPos.x},${restoredPos.z}) distErr=${distErr.toFixed(2)}m`,
      );
    }

    // Cleanly close both browser contexts
    await ctxA.close();
    await ctxB.close();
    await browser.close();
    browser = null;

    record(
      suiteName,
      'Zero uncaught page errors or console errors across both Playwright sessions',
      errs.pageErrors.length === 0 && errs.consoleErrors.length === 0,
      `pageErrors=${errs.pageErrors.length} consoleErrors=${errs.consoleErrors.length}${errs.pageErrors[0] ? ` first=${errs.pageErrors[0]}` : ''}${errs.consoleErrors[0] ? ` firstConsole=${errs.consoleErrors[0]}` : ''}`,
    );

    if (proc) {
      await stopServerGracefully(proc);
      proc = null;
    }
  } catch (err) {
    record(suiteName, '2-player Playwright E2E suite execution', false, String(err?.stack || err));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (proc) await stopServerGracefully(proc);
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Suite: Smooth Boot & Main-Thread Responsiveness Check (No "Page Unresponsive" freeze)
 * ============================================================================ */
async function runBootResponsivenessSuite({ baseUrl, suiteName = 'boot' }) {
  console.log(`\n=== Boot Responsiveness & Loading Progression Check (${baseUrl || 'local'}) ===`);
  const { chromium } = require('playwright-core');
  let browser = null;
  let tmpDir = null;
  let proc = null;
  const errs = { pageErrors: [], consoleErrors: [] };

  try {
    let targetBase = baseUrl;
    if (!targetBase) {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-mp-boot-'));
      const port = await findFreePort();
      proc = await startServer(port, tmpDir);
      targetBase = `http://127.0.0.1:${port}`;
    }

    const executablePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      const start = performance.now();
      const samples = [];
      const timerGaps = [];
      const longTasks = [];
      let lastKey = '';
      let lastTick = performance.now();

      const recordProgress = () => {
        const pctEl = document.getElementById('loading-pct');
        const stEl = document.getElementById('loading-status');
        if (!pctEl && !stEl) return;
        const pctText = (pctEl?.textContent || '').trim();
        const pctNum = parseInt(pctText, 10);
        const status = (stEl?.textContent || '').trim();
        const key = `${pctText}|${status}`;
        if (key !== lastKey) {
          lastKey = key;
          samples.push({
            t: Math.round(performance.now() - start),
            pct: Number.isFinite(pctNum) ? pctNum : -1,
            status,
          });
        }
      };

      const startObservers = () => {
        recordProgress();
        const loadingEl = document.getElementById('loading');
        if (loadingEl && typeof MutationObserver !== 'undefined') {
          const mo = new MutationObserver(() => recordProgress());
          mo.observe(loadingEl, { subtree: true, childList: true, characterData: true, attributes: true });
        }
      };

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObservers, { once: true });
      } else {
        startObservers();
      }

      const timerId = setInterval(() => {
        const now = performance.now();
        const gap = Math.round(now - lastTick);
        lastTick = now;
        recordProgress();
        if (gap > 150) {
          const pctEl = document.getElementById('loading-pct');
          const stEl = document.getElementById('loading-status');
          timerGaps.push({
            t: Math.round(now - start),
            gapMs: gap,
            pct: (pctEl?.textContent || '').trim(),
            status: (stEl?.textContent || '').trim(),
          });
        }
        if (window.__MAP_STUDIO__?.ready) {
          clearInterval(timerId);
        }
      }, 50);

      try {
        if (typeof PerformanceObserver !== 'undefined') {
          const po = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longTasks.push({
                t: Math.round(entry.startTime),
                dur: Math.round(entry.duration),
              });
            }
          });
          po.observe({ entryTypes: ['longtask'] });
        }
      } catch {
        // ignore if longtask unsupported
      }

      window.__LZ_BOOT_PROBE__ = {
        getReport() {
          recordProgress();
          return { samples, timerGaps, longTasks, elapsedMs: Math.round(performance.now() - start) };
        },
      };
    });

    const page = await ctx.newPage();
    await attachErrorListeners(page, 'BootProbe', errs);

    const url = `${targetBase.replace(/\/$/, '')}/?autostart=1&quality=balanced`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForGameAndMp(page, 'BootProbe', 120000);
    await sleep(300);

    const report = await page.evaluate(() => {
      const rep = window.__LZ_BOOT_PROBE__?.getReport?.() || { samples: [], timerGaps: [], longTasks: [], elapsedMs: 0 };
      const loadingEl = document.getElementById('loading');
      const loadingHidden = !loadingEl || loadingEl.classList.contains('hidden') || getComputedStyle(loadingEl).display === 'none' || getComputedStyle(loadingEl).opacity === '0';
      return { ...rep, loadingHidden };
    });

    const distinctPcts = [...new Set(report.samples.map((s) => s.pct).filter((n) => n >= 0))].sort((a, b) => a - b);
    const past28Steps = distinctPcts.filter((p) => p > 28 && p < 100);
    const maxGapObj = report.timerGaps.reduce((best, cur) => (cur.gapMs > (best?.gapMs || 0) ? cur : best), null);
    const maxGapMs = maxGapObj?.gapMs || 0;
    const maxLongTaskMs = report.longTasks.reduce((m, t) => Math.max(m, t.dur), 0);
    const topGaps = [...report.timerGaps]
      .sort((a, b) => b.gapMs - a.gapMs)
      .slice(0, 5)
      .map((g) => `${g.gapMs}ms@${g.pct || '?'} (${g.status || '?'})`);

    metrics.boot = {
      elapsedMs: report.elapsedMs,
      distinctPcts,
      past28Count: past28Steps.length,
      maxGapMs,
      maxLongTaskMs,
      topGaps,
      loadingHidden: report.loadingHidden,
    };

    record(
      suiteName,
      'Loading bar progresses smoothly past 28% with >= 10 intermediate milestones to 100%',
      past28Steps.length >= 10 && distinctPcts.includes(100) && report.loadingHidden,
      `stepsPast28=${past28Steps.length} pcts=[${distinctPcts.join(',')}] elapsed=${report.elapsedMs}ms hidden=${report.loadingHidden}`,
    );

    record(
      suiteName,
      'Main thread stays responsive during boot (no multi-second freeze; max timer gap < 3500ms)',
      maxGapMs < 3500,
      `maxTimerGap=${maxGapMs}ms maxLongTask=${maxLongTaskMs}ms topGaps=[${topGaps.join('; ')}]`,
    );

    record(
      suiteName,
      'Zero page errors or console errors during smooth boot',
      errs.pageErrors.length === 0 && errs.consoleErrors.length === 0,
      `pageErrors=${errs.pageErrors.length} consoleErrors=${errs.consoleErrors.length}`,
    );

    await ctx.close();
    await browser.close();
    browser = null;
    if (proc) {
      await stopServerGracefully(proc);
      proc = null;
    }
  } catch (err) {
    record(suiteName, 'Boot responsiveness check execution', false, String(err?.stack || err));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (proc) await stopServerGracefully(proc);
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ============================================================================
 * Live Production Smoke Check (Gate 2: HTTP + Health + 2-Client WS + 2-Player Browser)
 * ============================================================================ */
async function runLiveSuite(liveUrl, screenshotPath) {
  const base = liveUrl.replace(/\/$/, '');
  console.log(`\n=== Live Production Gate 2 Verification (${base}) ===`);

  // L0: Smooth boot & main-thread responsiveness check against live server
  await runBootResponsivenessSuite({ baseUrl: base, suiteName: 'live-boot' });

  // L1: GET / -> 200
  const homeRes = await fetch(`${base}/`);
  record('live', `GET ${base}/ returns 200`, homeRes.status === 200, `status=${homeRes.status} cacheControl=${homeRes.headers.get('cache-control')}`);

  // L2: GET /api/health -> 200 JSON with SQLite WAL ok
  const healthRes = await fetchJson(`${base}/api/health`);
  const onlineBefore = healthRes.json?.onlineCount ?? 0;
  record(
    'live',
    `GET ${base}/api/health returns healthy JSON with SQLite WAL ok`,
    healthRes.status === 200 && healthRes.json?.ok === true && String(healthRes.json?.db?.journalMode || '').toLowerCase() === 'wal',
    `status=${healthRes.status} journalMode=${healthRes.json?.db?.journalMode} online=${onlineBefore} uptime=${healthRes.json?.uptime}s`,
  );

  // L3: Two raw WebSocket clients connect to ws://<host>/ws, exchange pos + chat + interact, verify onlineCount & clean disconnect
  const wsUrl = toWsUrl(base);
  let ws1 = null;
  let ws2 = null;
  try {
    ws1 = await connectWsClient(wsUrl, { guestName: '探城测试员A', x: -470, y: 8.2, z: 452, yaw: 0 });
    ws2 = await connectWsClient(wsUrl, { guestName: '探城测试员B', x: -467, y: 8.2, z: 452, yaw: 3.14 });

    ws1.send({ t: 'm', x: -469.5, y: 8.2, z: 452.1, yaw: 1.5, spd: 1.8, act: 'walk', veh: null });
    ws2.send({ t: 'm', x: -467.2, y: 8.2, z: 452.1, yaw: -1.5, spd: 1.8, act: 'walk', veh: null });

    // Wait for ws2 to see ws1 via join/state
    await ws2.waitFor(
      (m) => (m.t === 'join' && Array.isArray(m.peers) && m.peers.some((p) => p.id === ws1.id)) || (m.t === 's' && Array.isArray(m.d) && m.d.some((r) => r[0] === ws1.id)),
      5000,
    );

    const liveChatText = `HK-live-smoke-${Date.now()}`;
    ws1.send({ t: 'c', text: liveChatText, scope: 'nearby' });
    ws1.send({ t: 'i', targetId: ws2.id, kind: 'noodle' });

    const [gotChat, gotInteract] = await Promise.all([
      ws2.waitFor((m) => m.t === 'c' && m.text === liveChatText && m.id === ws1.id, 5000),
      ws2.waitFor((m) => m.t === 'i' && m.fromId === ws1.id && m.targetId === ws2.id && m.kind === 'noodle', 5000),
    ]);

    const healthMid = await fetchJson(`${base}/api/health`);
    const midOnline = healthMid.json?.onlineCount ?? 0;

    await ws1.close();
    await ws2.close();
    ws1 = null;
    ws2 = null;
    await sleep(300);

    const healthAfter = await fetchJson(`${base}/api/health`);
    const afterOnline = healthAfter.json?.onlineCount ?? -1;

    record(
      'live',
      'Two WS clients connect to live /ws, exchange pos/chat/interact, verify onlineCount & clean disconnect',
      Boolean(gotChat && gotInteract) && midOnline >= 2 && afterOnline <= midOnline - 2,
      `midOnline=${midOnline} afterOnline=${afterOnline} chatId=${gotChat?.id} interactKind=${gotInteract?.kind}`,
    );
  } catch (err) {
    record('live', 'Live 2-client WebSocket smoke test', false, String(err?.stack || err));
  } finally {
    if (ws1) await ws1.close().catch(() => {});
    if (ws2) await ws2.close().catch(() => {});
  }

  // L4: Real 2-player Playwright E2E + live screenshot against production URL
  await runBrowserE2ESuite({ baseUrl: base, isLive: true, screenshotPath });
}

/* ============================================================================
 * Suite 5: Phase 5 Remote Player Smoothness & Weak-Network Deterministic Proof
 *          (Cubic Hermite Spline vs Linear, Ground Floor Protection, Critically
 *           Damped Error Settling ω=13, Adaptive Clock + Starvation Cushion,
 *           Weak-Net Queue & Instant Teleport Cut)
 * ============================================================================ */
async function runPhase5SmoothnessSuite() {
  const jumps = checkJumpPlayback();
  record('phase5-smooth', 'Idle jumps recover after a slow frame without dipping through the platform', jumps === 864, jumps + ' timetables');
  record('phase5-smooth', 'The takeoff surface releases when stepping off a ledge or dropping to a lower level', checkDrop());
  console.log('\n=== Suite 5: Phase 5 Hermite Spline, Critically Damped Smoothing & Weak-Network Proof ===');

  // 净速度约 19.5 m/s，但相同长度的两批包内位移为 1.30 和 3.57 m。
  // 用实测帧间隔交替回放，检查跳动、掉包停稳和落地，不修改原本的地面阈值。
  let airY = 8;
  let sampleY = airY;
  let largestAirStep = 0;
  for (const delta of [1.3, 3.57, 1.63, 1.3, 1.95, 1.95]) {
    for (const dt of [0.0167, 0.0333, 0.05]) {
      sampleY += delta * dt * 10;
      const nextY = smoothAirborneHeight(airY, sampleY, 19.5, 19.5, dt);
      largestAirStep = Math.max(largestAirStep, Math.abs(nextY - airY));
      airY = nextY;
    }
  }
  const drift = Math.abs(airY - sampleY);
  for (let i = 0; i < 60; i++) airY = smoothAirborneHeight(airY, sampleY, 19.5, 19.5, 1 / 60, 0);
  record(
    'phase5-smooth',
    'Batched updraft samples remain smooth and lost updates converge to the final height',
    largestAirStep > 0 && largestAirStep < 1.8 && drift < 0.5 && Math.abs(airY - sampleY) < 0.001
  );
  record(
    'phase5-smooth',
    'Exact vertical motion, apex, landing and legacy snapshots preserve their trajectory',
    Math.abs(smoothAirborneHeight(12, 12.3, 5.5, 6.5, 0.05) - 12.3) < 1e-8 &&
      smoothAirborneHeight(11, 11.1, 1, -0.2, 0.05) === 11.1 &&
      smoothAirborneHeight(8.2, 8, -5, 0, 0.05) === 8 &&
      smoothAirborneHeight(11, 11.5, 0, 0, 0.05) === 11.5 &&
      smoothAirborneHeight(11, 11.5, 90, 80, 0.05) === 11.5
  );

  function evaluatePathMetrics(snaps, mode, evalTruthAt) {
    const startT = snaps[1].t;
    const endT = snaps[snaps.length - 2].t;
    const dtMs = 1000 / 60;
    let sumPosErrSq = 0;
    let sumYawErrSq = 0;
    let count = 0;
    const kinks = [];
    let prevX = null;
    let prevZ = null;
    let prevStepAngle = null;
    let prevTurnDeg = null;
    const out = {};

    let idx = 1;
    for (let t = startT; t <= endT - 0.01; t += dtMs) {
      while (idx + 2 < snaps.length && snaps[idx + 1].t <= t) idx++;
      const a = snaps[idx];
      const b = snaps[idx + 1];
      const u = Math.max(0, Math.min(1, (t - a.t) / Math.max(1, b.t - a.t)));
      let x;
      let y;
      let z;
      let yaw;
      if (mode === 'linear') {
        x = a.x + (b.x - a.x) * u;
        y = a.y + (b.y - a.y) * u;
        z = a.z + (b.z - a.z) * u;
        yaw = lerpAngle(a.yaw, b.yaw, u);
      } else {
        const prev = idx > 0 ? snaps[idx - 1] : null;
        const next = idx + 2 < snaps.length ? snaps[idx + 2] : null;
        evalHermiteSegment(prev, a, b, next, u, out);
        x = out.x;
        y = out.y;
        z = out.z;
        yaw = out.yaw;
      }

      const truth = evalTruthAt(t * 0.001);
      const peSq = (x - truth.x) ** 2 + (y - truth.y) ** 2 + (z - truth.z) ** 2;
      const yeDeg = shortestAngleDiff(truth.yaw, yaw) * (180 / Math.PI);
      sumPosErrSq += peSq;
      sumYawErrSq += yeDeg * yeDeg;
      count++;

      if (prevX !== null) {
        const dx = x - prevX;
        const dz = z - prevZ;
        if (Math.hypot(dx, dz) > 0.01) {
          const ang = Math.atan2(dx, dz);
          if (prevStepAngle !== null) {
            const turnDeg = shortestAngleDiff(prevStepAngle, ang) * (180 / Math.PI);
            if (prevTurnDeg !== null) {
              kinks.push(Math.abs(turnDeg - prevTurnDeg));
            }
            prevTurnDeg = turnDeg;
          }
          prevStepAngle = ang;
        }
      }
      prevX = x;
      prevZ = z;
    }

    kinks.sort((a, b) => a - b);
    const maxKinkDeg = kinks.length ? kinks[kinks.length - 1] : 0;
    const p95KinkDeg = kinks.length ? percentile(kinks, 0.95) : 0;
    const avgKinkDeg = kinks.length ? kinks.reduce((s, v) => s + v, 0) / kinks.length : 0;
    return {
      rmsPosErrM: Math.sqrt(sumPosErrSq / Math.max(1, count)),
      rmsYawErrDeg: Math.sqrt(sumYawErrSq / Math.max(1, count)),
      maxKinkDeg,
      p95KinkDeg,
      avgKinkDeg,
    };
  }

  // 5.1 Curved-Drift Benchmark (AE86 circular + S-bend drift at 10Hz ticks, uniform & jittered intervals)
  const driftTruth = (tSec) => {
    // Smooth figure-S drift arc (~15 m/s, strong curvature ±0.12 rad/m, realistic slip angle)
    const R = 12.0;
    const omega = 1.25; // rad/s (~15 m/s)
    const phi = omega * tSec;
    const x = R * Math.sin(phi) + 2.2 * Math.sin(0.55 * phi);
    const z = R * (1 - Math.cos(phi)) + 1.6 * Math.cos(0.55 * phi);
    const vx = R * omega * Math.cos(phi) + 2.2 * 0.55 * omega * Math.cos(0.55 * phi);
    const vz = R * omega * Math.sin(phi) - 1.6 * 0.55 * omega * Math.sin(0.55 * phi);
    const speed = Math.hypot(vx, vz);
    const slipRad = 0.28 * Math.sin(phi * 0.8);
    const yaw = Math.atan2(vx, vz) + slipRad;
    return { x, y: 8.2, z, yaw, vy: 0, spd: speed, act: 'drive', veh: 'ae86' };
  };

  const uniformSnaps = [];
  for (let i = 0; i <= 36; i++) {
    const tMs = i * 100;
    uniformSnaps.push({ t: tMs, ...driftTruth(tMs * 0.001) });
  }
  const linearDrift = evaluatePathMetrics(uniformSnaps, 'linear', driftTruth);
  const hermiteDrift = evaluatePathMetrics(uniformSnaps, 'hermite', driftTruth);

  const jitterIntervals = [65, 135, 80, 120, 70, 130, 90, 110];
  const jitterSnaps = [];
  let jt = 0;
  for (let i = 0; i <= 36; i++) {
    jitterSnaps.push({ t: jt, ...driftTruth(jt * 0.001) });
    jt += jitterIntervals[i % jitterIntervals.length];
  }
  const jitterLinear = evaluatePathMetrics(jitterSnaps, 'linear', driftTruth);
  const jitterHermite = evaluatePathMetrics(jitterSnaps, 'hermite', driftTruth);

  const kinkReductionX = linearDrift.maxKinkDeg / Math.max(1e-4, hermiteDrift.maxKinkDeg);
  const errReductionX = linearDrift.rmsPosErrM / Math.max(1e-5, hermiteDrift.rmsPosErrM);

  record(
    'phase5-smooth',
    'Curved-drift 10Hz->60fps benchmark: Cubic Hermite drastically beats linear on kink angle & RMS path/yaw error',
    hermiteDrift.maxKinkDeg < linearDrift.maxKinkDeg * 0.15 &&
      hermiteDrift.maxKinkDeg < 1.0 &&
      hermiteDrift.rmsPosErrM < linearDrift.rmsPosErrM * 0.25 &&
      hermiteDrift.rmsPosErrM < 0.02 &&
      hermiteDrift.rmsYawErrDeg < linearDrift.rmsYawErrDeg * 0.35 &&
      jitterHermite.maxKinkDeg < jitterLinear.maxKinkDeg * 0.25 &&
      jitterHermite.rmsPosErrM < jitterLinear.rmsPosErrM * 0.25,
    `kinkMax: linear=${linearDrift.maxKinkDeg.toFixed(2)}° -> hermite=${hermiteDrift.maxKinkDeg.toFixed(3)}° (${kinkReductionX.toFixed(1)}×) | rmsErr: linear=${(linearDrift.rmsPosErrM * 100).toFixed(2)}cm -> hermite=${(hermiteDrift.rmsPosErrM * 100).toFixed(3)}cm (${errReductionX.toFixed(1)}×) | yawRms: ${linearDrift.rmsYawErrDeg.toFixed(2)}° -> ${hermiteDrift.rmsYawErrDeg.toFixed(3)}° | jitteredKink: ${jitterLinear.maxKinkDeg.toFixed(2)}° -> ${jitterHermite.maxKinkDeg.toFixed(3)}°`,
  );

  // 5.2 Grounded Road/Bridge Ramp Floor Protection (0 floor penetration) + Parabolic Jump Arc
  const rampHeights = [8.0, 8.0, 8.0, 8.45, 9.05, 9.6, 9.6, 9.6, 9.05, 8.45, 8.0, 8.0, 8.0];
  const rampSnaps = rampHeights.map((y, i) => ({
    t: i * 100,
    x: i * 1.4,
    y,
    z: 0,
    yaw: Math.PI * 0.5,
    vy: 0,
    spd: 14,
    act: 'drive',
    veh: 'ae86',
  }));
  let minFloorMargin = Infinity;
  const segOut = {};
  for (let i = 0; i < rampSnaps.length - 1; i++) {
    const prev = i > 0 ? rampSnaps[i - 1] : null;
    const a = rampSnaps[i];
    const b = rampSnaps[i + 1];
    const next = i + 2 < rampSnaps.length ? rampSnaps[i + 2] : null;
    const minEndY = Math.min(a.y, b.y);
    for (let s = 0; s <= 12; s++) {
      evalHermiteSegment(prev, a, b, next, s / 12, segOut);
      const margin = segOut.y - minEndY;
      if (margin < minFloorMargin) minFloorMargin = margin;
    }
  }

  // Parabolic jump arc (launch at t=0.2s with vy=6.5 m/s, g=9.8 m/s^2, lands around t=1.526s)
  const jumpTruth = (tSec) => {
    const airT = Math.max(0, tSec - 0.2);
    const rawY = 8.0 + 6.5 * airT - 0.5 * 9.8 * airT * airT;
    const airborne = tSec > 0.2 && rawY > 8.0;
    const y = airborne ? rawY : 8.0;
    const vy = airborne ? 6.5 - 9.8 * airT : 0;
    return { x: tSec * 4.5, y, z: 0, yaw: Math.PI * 0.5, vy, spd: 4.5, act: airborne ? 'jump' : 'run', veh: null };
  };
  const jumpSnaps = [];
  const jumpNoVySnaps = [];
  for (let i = 0; i <= 18; i++) {
    const tMs = i * 100;
    const tr = jumpTruth(tMs * 0.001);
    jumpSnaps.push({ t: tMs, ...tr });
    jumpNoVySnaps.push({ t: tMs, ...tr, vy: 0 }); // Legacy WS packets have no measured vy
  }
  const jumpLinear = evaluatePathMetrics(jumpSnaps, 'linear', jumpTruth);
  const jumpHermite = evaluatePathMetrics(jumpSnaps, 'hermite', jumpTruth);
  // Pure airborne parabola slice (t = 0.3s..1.4s): Hermite reproduces quadratic trajectory accurately even without explicit vy
  const airOnlySnaps = jumpNoVySnaps.slice(3, 15);
  const airLinear = evaluatePathMetrics(airOnlySnaps, 'linear', jumpTruth);
  const airHermite = evaluatePathMetrics(airOnlySnaps, 'hermite', jumpTruth);

  let minJumpY = Infinity;
  for (let i = 0; i < jumpSnaps.length - 1; i++) {
    const prev = i > 0 ? jumpSnaps[i - 1] : null;
    const a = jumpSnaps[i];
    const b = jumpSnaps[i + 1];
    const next = i + 2 < jumpSnaps.length ? jumpSnaps[i + 2] : null;
    for (let s = 0; s <= 10; s++) {
      evalHermiteSegment(prev, a, b, next, s / 10, segOut);
      if (segOut.y < minJumpY) minJumpY = segOut.y;
    }
  }

  record(
    'phase5-smooth',
    'Vertical ground floor protection (0 penetration on grounded ramp/landing) & smooth parabolic jump arc',
    minFloorMargin >= -HERMITE_DEFAULTS.FLOOR_TOLERANCE_M - 1e-6 &&
      minJumpY >= 8.0 - HERMITE_DEFAULTS.FLOOR_TOLERANCE_M - 1e-6 &&
      airHermite.rmsPosErrM < airLinear.rmsPosErrM * 0.1 &&
      jumpHermite.rmsPosErrM < jumpLinear.rmsPosErrM * 0.65,
    `rampMinMargin=${(minFloorMargin * 1000).toFixed(2)}mm jumpMinY=${minJumpY.toFixed(4)}m airArcRms: linear=${(airLinear.rmsPosErrM * 100).toFixed(2)}cm -> hermite=${(airHermite.rmsPosErrM * 100).toFixed(4)}cm | fullJumpRms: ${(jumpLinear.rmsPosErrM * 100).toFixed(2)}cm -> ${(jumpHermite.rmsPosErrM * 100).toFixed(2)}cm`,
  );

  // 5.3 Critically Damped Correction Smoothing (ω = 13 rad/s): Zero Pop, Zero Overshoot, Frame-Rate Independence
  const OMEGA = HERMITE_DEFAULTS.CRIT_DAMP_OMEGA;
  const initDelta = 1.25;
  let state60 = { offset: 0, vel: 0 };
  injectCriticallyDampedCorrection(0, 0, initDelta, OMEGA, state60);
  let minSingle = state60.offset;
  let maxSingle = state60.offset;
  let val60At250ms = 0;
  let val60At500ms = 0;
  for (let f = 1; f <= 36; f++) {
    decayCriticallyDampedOffset(state60.offset, state60.vel, 1 / 60, OMEGA, state60);
    if (state60.offset < minSingle) minSingle = state60.offset;
    if (state60.offset > maxSingle) maxSingle = state60.offset;
    if (f === 15) val60At250ms = state60.offset;
    if (f === 30) val60At500ms = state60.offset;
  }

  let state120 = { offset: 0, vel: 0 };
  injectCriticallyDampedCorrection(0, 0, initDelta, OMEGA, state120);
  let val120At250ms = 0;
  for (let f = 1; f <= 30; f++) {
    decayCriticallyDampedOffset(state120.offset, state120.vel, 1 / 120, OMEGA, state120);
    if (f === 30) val120At250ms = state120.offset;
  }
  const exact250ms = initDelta * (1 + OMEGA * 0.25) * Math.exp(-OMEGA * 0.25);
  const exact500ms = initDelta * (1 + OMEGA * 0.5) * Math.exp(-OMEGA * 0.5);
  const fpsDrift = Math.abs(val60At250ms - val120At250ms);
  const analyticErr = Math.abs(val60At250ms - exact250ms);

  // Consecutive opposing injection (+1.0m, decay 60ms, then inject -0.85m) must ALSO have strictly zero overshoot!
  let stateOpp = { offset: 0, vel: 0 };
  injectCriticallyDampedCorrection(0, 0, 1.0, OMEGA, stateOpp);
  for (let f = 0; f < 4; f++) decayCriticallyDampedOffset(stateOpp.offset, stateOpp.vel, 1 / 60, OMEGA, stateOpp);
  injectCriticallyDampedCorrection(stateOpp.offset, stateOpp.vel, -0.85, OMEGA, stateOpp);
  const signAfterOpp = Math.sign(stateOpp.offset);
  let oppOvershot = false;
  for (let f = 0; f < 45; f++) {
    decayCriticallyDampedOffset(stateOpp.offset, stateOpp.vel, 1 / 60, OMEGA, stateOpp);
    if (signAfterOpp !== 0 && stateOpp.offset * signAfterOpp < -1e-6) {
      oppOvershot = true;
    }
  }

  record(
    'phase5-smooth',
    'Critically damped correction settling (ω=13 rad/s): exact analytical curve, 0 overshoot, framerate-independent',
    minSingle >= 0 &&
      maxSingle <= initDelta + 1e-9 &&
      val60At500ms <= initDelta * 0.015 &&
      Math.abs(val60At500ms - exact500ms) < 1e-5 &&
      fpsDrift < 1e-6 &&
      analyticErr < 1e-6 &&
      !oppOvershot,
    `ω=${OMEGA} at250ms=${val60At250ms.toFixed(5)} (exact=${exact250ms.toFixed(5)}) at500ms=${val60At500ms.toFixed(5)} fpsDrift=${fpsDrift.toExponential(2)} minSingle=${minSingle.toFixed(5)} oppOvershoot=${oppOvershot}`,
  );

  // 5.4 Adaptive Clock + Starvation Cushion + Bounded Extrapolation + Weak-Net Replay inside RemotePlayerManager
  const parsedDefault = parseNetSimParams('');
  const parsedWeak = parseNetSimParams('?autostart=1&netlag=40&netjitter=30&netspike=0.01&netseed=777');

  // Test bounded extrapolation holds flat after MAX_EXTRAPOLATE_MS
  const extP2 = { t: 800, x: 8, y: 8.2, z: 0, yaw: 0, vy: 0, spd: 10, act: 'drive', veh: 'ae86' };
  const extP1 = { t: 900, x: 9, y: 8.2, z: 0, yaw: 0, vy: 0, spd: 10, act: 'drive', veh: 'ae86' };
  const extLat = { t: 1000, x: 10, y: 8.2, z: 0, yaw: 0, vy: 0, spd: 10, act: 'drive', veh: 'ae86' };
  const extAtCap = evalExtrapolatedPose(extP2, extP1, extLat, HERMITE_DEFAULTS.MAX_EXTRAPOLATE_MS);
  const extPastCap = evalExtrapolatedPose(extP2, extP1, extLat, HERMITE_DEFAULTS.MAX_EXTRAPOLATE_MS + 400);
  const extHoldErr = Math.hypot(extPastCap.x - extAtCap.x, extPastCap.y - extAtCap.y, extPastCap.z - extAtCap.z);

  // Test starvation cushion slows clock rate toward 0.35x when approaching latest sample
  const cushionClk = createAdaptiveClockState({ arrivalNowMs: 1000, serverStMs: 1000, isPriorityHost: false });
  updateAdaptiveClockOnPacket(cushionClk, 1100, 1100, false);
  cushionClk.playClockMs = 1095; // only 5ms headroom left before latest=1100
  const cushionStep = advanceAdaptivePlaybackClock(cushionClk, 1250, 1 / 60, 1100, 3, false);

  // Full RemotePlayerManager weak-network replay (lag=40, jitter=30, spike=0.04) over 3.5s curved drift
  const weakMgr = createRemotePlayerManager({
    scene: null,
    netSim: { lagMs: 40, jitterMs: 30, spikeProb: 0.04, seed: 20260505 },
  });
  let minDelaySeen = Infinity;
  let maxDelaySeen = 0;
  let simTimeMs = 1000;
  let nextTickMs = 1000;
  for (let frame = 0; frame < 210; frame++) {
    while (nextTickMs <= simTimeMs) {
      const truth = driftTruth((nextTickMs - 1000) * 0.001);
      weakMgr.pushSnapshot('ae86_peer', { ...truth, st: nextTickMs }, nextTickMs);
      nextTickMs += 100;
    }
    weakMgr.update(1 / 60, null, null, simTimeMs);
    const p = weakMgr.getPeer('ae86_peer');
    if (p && frame >= 15) {
      if (p.renderDelayMs < minDelaySeen) minDelaySeen = p.renderDelayMs;
      if (p.renderDelayMs > maxDelaySeen) maxDelaySeen = p.renderDelayMs;
    }
    simTimeMs += 1000 / 60;
  }
  const weakTel = weakMgr.getSmoothnessTelemetry();
  weakMgr.dispose();

  record(
    'phase5-smooth',
    'Adaptive clock, 0.35× starvation cushion, bounded extrapolation & weak-network FIFO queue (netlag=40,jitter=30,spike=0.04)',
    parsedDefault.enabled === false &&
      parsedWeak.enabled === true &&
      parsedWeak.lagMs === 40 &&
      parsedWeak.jitterMs === 30 &&
      parsedWeak.spikeProb === 0.01 &&
      extHoldErr < 1e-9 &&
      cushionStep.rate >= 0.34 &&
      cushionStep.rate <= 0.55 &&
      minDelaySeen >= HERMITE_DEFAULTS.MIN_RENDER_DELAY_MS - 1 &&
      maxDelaySeen <= HERMITE_DEFAULTS.MAX_RENDER_DELAY_MS + 1 &&
      maxDelaySeen > HERMITE_DEFAULTS.INTERP_DELAY_MS + 5 &&
      weakTel.netSim.delayedCount >= 30 &&
      weakTel.avgKinkDeg < 1.2 &&
      weakTel.maxFrameStepM < 0.85,
    `cushionRate=${cushionStep.rate.toFixed(3)} extHoldErr=${extHoldErr.toExponential(1)} delayRange=[${minDelaySeen.toFixed(1)},${maxDelaySeen.toFixed(1)}]ms delayed=${weakTel.netSim.delayedCount} spikes=${weakTel.netSim.spikeCount} avgKink=${weakTel.avgKinkDeg}° maxStep=${weakTel.maxFrameStepM}m corr=${weakTel.totalCorrectionInjects}`,
  );

  // 5.5 Instant Teleport Cut Guard (Horizontal > 45m & Vertical 1802 Apartment > 18m) + Zero-Overhead Default
  const tpMgr = createRemotePlayerManager({ scene: null });
  const defaultNetCfg = tpMgr.getNetSimConfig();
  tpMgr.pushSnapshot('tp_peer', { x: -468, y: 8.2, z: 452, yaw: 0.2, spd: 3, act: 'run', st: 2000 }, 2000);
  tpMgr.pushSnapshot('tp_peer', { x: -467, y: 8.2, z: 452, yaw: 0.2, spd: 3, act: 'run', st: 2100 }, 2100);
  tpMgr.update(1 / 60, null, null, 2116);
  tpMgr.update(1 / 60, null, null, 2133);

  // Horizontal fast-travel jump (82m)
  tpMgr.pushSnapshot('tp_peer', { x: -386, y: 8.2, z: 452, yaw: 1.5, spd: 0, act: 'idle', st: 2200 }, 2200);
  tpMgr.update(1 / 60, null, null, 2200);
  const afterHorizTp = tpMgr.getPeer('tp_peer');

  // Vertical 1802 apartment teleport (+50m Y at identical X/Z)
  tpMgr.pushSnapshot('tp_peer', { x: -386, y: 58.2, z: 452, yaw: -0.5, spd: 0, act: 'idle', st: 2300 }, 2300);
  tpMgr.update(1 / 60, null, null, 2300);
  const afterVertTp = tpMgr.getPeer('tp_peer');
  const tpTel = tpMgr.getSmoothnessTelemetry();
  tpMgr.dispose();

  const horizTpErr = Math.hypot(afterHorizTp.x - -386, afterHorizTp.y - 8.2, afterHorizTp.z - 452);
  const vertTpErr = Math.hypot(afterVertTp.x - -386, afterVertTp.y - 58.2, afterVertTp.z - 452);

  record(
    'phase5-smooth',
    'Instant teleport cut guard (horizontal >45m & vertical 1802 >18m) zeros correction offset with zero-overhead default netSim',
    defaultNetCfg.enabled === false &&
      horizTpErr < 1e-3 &&
      afterHorizTp.corrMagM === 0 &&
      vertTpErr < 1e-3 &&
      afterVertTp.corrMagM === 0 &&
      tpTel.totalTeleportCuts === 2,
    `defaultNetSimOff=${!defaultNetCfg.enabled} horizErr=${horizTpErr.toFixed(4)}m vertErr=${vertTpErr.toFixed(4)}m cuts=${tpTel.totalTeleportCuts}`,
  );

  metrics.phase5Smoothness = {
    linearMaxKinkDeg: Number(linearDrift.maxKinkDeg.toFixed(3)),
    hermiteMaxKinkDeg: Number(hermiteDrift.maxKinkDeg.toFixed(3)),
    kinkReductionX: Number(kinkReductionX.toFixed(1)),
    linearRmsPosErrCm: Number((linearDrift.rmsPosErrM * 100).toFixed(3)),
    hermiteRmsPosErrCm: Number((hermiteDrift.rmsPosErrM * 100).toFixed(3)),
    errReductionX: Number(errReductionX.toFixed(1)),
    linearRmsYawErrDeg: Number(linearDrift.rmsYawErrDeg.toFixed(3)),
    hermiteRmsYawErrDeg: Number(hermiteDrift.rmsYawErrDeg.toFixed(3)),
    jitteredLinearMaxKinkDeg: Number(jitterLinear.maxKinkDeg.toFixed(3)),
    jitteredHermiteMaxKinkDeg: Number(jitterHermite.maxKinkDeg.toFixed(3)),
    rampMinFloorMarginMm: Number((minFloorMargin * 1000).toFixed(2)),
    airArcLinearRmsCm: Number((airLinear.rmsPosErrM * 100).toFixed(3)),
    airArcHermiteRmsCm: Number((airHermite.rmsPosErrM * 100).toFixed(4)),
    jumpLinearRmsCm: Number((jumpLinear.rmsPosErrM * 100).toFixed(2)),
    jumpHermiteRmsCm: Number((jumpHermite.rmsPosErrM * 100).toFixed(2)),
    critDampFpsDrift: Number(fpsDrift.toExponential(2)),
    critDampOppOvershoot: oppOvershot,
    weakNetDelayRangeMs: [Number(minDelaySeen.toFixed(1)), Number(maxDelaySeen.toFixed(1))],
    weakNetAvgKinkDeg: weakTel.avgKinkDeg,
    weakNetMaxFrameStepM: weakTel.maxFrameStepM,
    teleportCuts: tpTel.totalTeleportCuts,
  };
}

/* ============================================================================
 * Main Entry
 * ============================================================================ */
async function main() {
  const tStart = Date.now();
  if (LIVE_URL) {
    await runPhase5SmoothnessSuite();
    await runLiveSuite(LIVE_URL, SCREENSHOT_PATH);
  } else if (SMOOTHNESS_ONLY) {
    await runPhase5SmoothnessSuite();
  } else if (BOOT_ONLY) {
    await runBootResponsivenessSuite({ baseUrl: null, suiteName: 'boot' });
  } else if (STRESS_ONLY) {
    await runPhase5SmoothnessSuite();
    await runDurabilitySuite();
    await runFriendsSystemSuite();
    await runIndoorPrivacySuite();
    await runConcurrentLoginBurstSuite();
    await runStressSuite();
  } else {
    await runPhase5SmoothnessSuite();
    await runDurabilitySuite();
    await runFriendsSystemSuite();
    await runIndoorPrivacySuite();
    await runConcurrentLoginBurstSuite();
    if (!SKIP_STRESS) {
      await runStressSuite();
    }
    if (!SKIP_E2E) {
      await runBootResponsivenessSuite({ baseUrl: null, suiteName: 'boot' });
      await runBrowserE2ESuite({ baseUrl: null, isLive: false, screenshotPath: SCREENSHOT_PATH });
    }
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const totalSec = ((Date.now() - tStart) / 1000).toFixed(1);

  console.log(`\n========================================`);
  console.log(`Multiplayer Verification Summary: ${passed}/${checks.length} passed, ${failed} failed (${totalSec}s)`);
  if (metrics.phase5Smoothness) {
    console.log(`Phase 5 Smoothness Metrics: ${JSON.stringify(metrics.phase5Smoothness)}`);
  }
  if (metrics.phase5LiveWeakNet) {
    console.log(`Phase 5 Live Weak-Net Metrics: ${JSON.stringify(metrics.phase5LiveWeakNet)}`);
  }
  if (metrics.indoorPrivacy) {
    console.log(`Indoor Privacy Metrics: ${JSON.stringify(metrics.indoorPrivacy)}`);
  }
  if (metrics.loginBurst) {
    console.log(`Login Burst Metrics: ${JSON.stringify(metrics.loginBurst)}`);
  }
  if (metrics.stress) {
    console.log(`Stress Metrics: ${JSON.stringify(metrics.stress)}`);
  }
  if (metrics.boot) {
    console.log(`Boot Metrics: ${JSON.stringify(metrics.boot)}`);
  }
  console.log(`========================================`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[verify-multiplayer] Fatal error:', err);
  process.exit(1);
});
