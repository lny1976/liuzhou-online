import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { acceptsGzip, encodeStaticFile } from './server/StaticEncoding.mjs';
import { createAuthService } from './server/AuthService.mjs';
import { createAdminService } from './server/AdminService.mjs';
import { createMultiplayerServer } from './server/MultiplayerServer.mjs';
import { createBarLoungeManager } from './server/BarLoungeManager.mjs';
import {
  getPropertyDef,
} from './src/game/EconomyCatalog.js';
import { PLINTH_BOUNDS } from './src/map/MapBounds.js';

const gunzipAsync = promisify(zlib.gunzip);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const DIST_ASSETS_PREFIX = path.join(DIST_DIR, 'assets') + path.sep;
const PUBLIC_BAKED_DIR = path.join(__dirname, 'public', 'baked') + path.sep;
const DIST_ADMIN_DIR = path.join(DIST_DIR, 'admin');
const DIST_ADMIN_ASSETS_PREFIX = path.join(DIST_ADMIN_DIR, 'assets') + path.sep;
const DIST_ADMIN_INDEX_PATH = path.join(DIST_ADMIN_DIR, 'index.html');
const SRC_ADMIN_DIR = path.join(__dirname, 'src', 'admin');
const SRC_ADMIN_INDEX_PATH = path.join(SRC_ADMIN_DIR, 'index.html');
const DIST_INDEX_PATH = path.join(DIST_DIR, 'index.html');
const BUILD_META_PATH = path.join(DIST_DIR, 'build-meta.json');

function isProdServing() {
  return process.env.NODE_ENV === 'production' && existsSync(DIST_INDEX_PATH);
}
const PORT = Number(process.env.PORT || 4200);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'server', 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

function loadBuildVersion() {
  try {
    if (!existsSync(BUILD_META_PATH)) return 'dev';
    const parsed = JSON.parse(readFileSync(BUILD_META_PATH, 'utf8'));
    if (parsed && typeof parsed.buildVersion === 'string' && parsed.buildVersion.trim()) {
      return parsed.buildVersion.trim();
    }
  } catch {}
  return 'dev';
}

const BUILD_VERSION = loadBuildVersion();

// 全进程共享唯一一个 SqliteStore 实例（由 AuthService 持有）
const authService = createAuthService({ dataDir: DATA_DIR, buildVersion: BUILD_VERSION });
let multiplayer = null;
const adminService = createAdminService({
  store: authService.getStore(),
  authService,
  moderator: authService.getModerator(),
  getMultiplayer: () => multiplayer,
  getRedPacketApi: () => ({
    list: listLiveRedPacketDrops,
    spawn: spawnLiveRedPacketDrop,
    remove: removeLiveRedPacketDrop,
  }),
  dataDir: DATA_DIR,
  projectRoot: __dirname,
  buildVersion: BUILD_VERSION,
});
const barLounge = createBarLoungeManager({
  store: authService.getStore(),
  getMultiplayer: () => multiplayer,
  moderator: authService.getModerator(),
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.lzg': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

const COMPRESSIBLE_EXTS = new Set(['.json', '.js', '.mjs', '.html', '.css', '.svg']);
const CODE_ASSET_EXTS = new Set(['.js', '.mjs', '.css']);
const LONG_CACHE_ASSET_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.woff2',
  '.mp3', '.ogg', '.wav',
  '.mp4', '.webm', '.glb', '.gltf', '.bin', '.lzg', '.json', '.wasm',
]);
const HEALTH_CACHE_TTL_MS = 3000;

let healthCache = { ts: 0, db: null };

function isResponseWritable(res) {
  return Boolean(res && !res.headersSent && !res.writableEnded && !res.destroyed);
}

function safeWriteText(res, statusCode, text, extraHeaders = null) {
  if (!isResponseWritable(res)) {
    try {
      if (res && !res.writableEnded && !res.destroyed) res.destroy();
    } catch {}
    return;
  }
  try {
    res.writeHead(statusCode, {
      'Content-Type': 'text/plain; charset=utf-8',
      ...(extraHeaders || {}),
    });
    res.end(text);
  } catch {
    try {
      res.destroy();
    } catch {}
  }
}

function computeCacheControl(ext, targetPath = '') {
  if (targetPath && (targetPath.startsWith(DIST_ASSETS_PREFIX) || targetPath.startsWith(DIST_ADMIN_ASSETS_PREFIX))) {
    return 'public, max-age=31536000, immutable';
  }
  if (targetPath && targetPath.startsWith(PUBLIC_BAKED_DIR)) {
    if (targetPath.toLowerCase().endsWith('.lzg.gz') || ext === '.lzg') {
      return 'public, max-age=86400';
    }
    if (!isProdServing() && path.basename(targetPath) === 'manifest.json') {
      return 'no-cache';
    }
  }
  if (!isProdServing() && (ext === '.html' || CODE_ASSET_EXTS.has(ext))) {
    return 'no-store, must-revalidate';
  }
  if (ext === '.html') return 'no-cache';
  if (CODE_ASSET_EXTS.has(ext)) return 'public, max-age=300, must-revalidate';
  if (LONG_CACHE_ASSET_EXTS.has(ext)) return 'public, max-age=86400';
  return 'no-cache';
}

function computeEtag(stat) {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(req, etag) {
  const header = req.headers && req.headers['if-none-match'];
  if (!header || typeof header !== 'string') return false;
  if (header.trim() === '*') return true;
  const normalize = (tag) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return header.split(',').some((candidate) => normalize(candidate) === target);
}

function pipeFileStream(res, targetPath, opts = undefined) {
  const stream = createReadStream(targetPath, opts);
  const cleanup = () => {
    if (!stream.destroyed) stream.destroy();
  };
  res.once('close', cleanup);
  stream.once('error', (err) => {
    res.off('close', cleanup);
    if (isResponseWritable(res)) {
      safeWriteText(
        res,
        err && err.code === 'ENOENT' ? 404 : 500,
        err && err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error'
      );
    } else {
      try {
        res.destroy(err);
      } catch {}
    }
  });
  stream.pipe(res);
}

export function resolveSafePath(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname.split('?')[0]);
  } catch {
    return null;
  }

  // 根路径与 /index.html：生产环境存在 dist/index.html 时自动切换打包入口，本地开发继续直出根目录 index.html
  if (decoded === '/' || decoded === '/index.html') {
    if (process.env.NODE_ENV === 'production' && existsSync(DIST_INDEX_PATH)) {
      return DIST_INDEX_PATH;
    }
    return path.join(__dirname, 'index.html');
  }

  const relPath = decoded.replace(/^\/+/, '');
  const fullPath = path.resolve(__dirname, relPath);
  if (!fullPath.startsWith(__dirname + path.sep)) {
    return null;
  }

  const normalizedRel = path.relative(__dirname, fullPath);
  if (!normalizedRel) return null;

  const segments = normalizedRel.split(path.sep);
  for (const seg of segments) {
    if (!seg || seg.startsWith('.')) return null;
  }

  // 显式静态资源白名单：生产环境仅放行 dist/ 与 public/（拦截源码 /src/ 与 /node_modules/）；开发态放行 dist/、src/、public/、node_modules/three/
  const top = segments[0];
  const isProd = process.env.NODE_ENV === 'production';
  let allowed = false;
  if (top === 'dist' || top === 'public') {
    allowed = true;
  } else if (!isProd && (top === 'src' || (top === 'node_modules' && segments[1] === 'three'))) {
    allowed = true;
  }
  if (!allowed) return null;

  // 若目标路径已存在，额外校验 realpath 防符号链接越界
  try {
    const realRoot = realpathSync(__dirname);
    const realTarget = realpathSync(fullPath);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return null;
    }
  } catch {
    // 文件不存在时交给后续 ENOENT 404 处理
  }
  return fullPath;
}

function sendJson(res, statusCode, payload) {
  if (!isResponseWritable(res)) {
    try {
      if (res && !res.writableEnded && !res.destroyed) res.destroy();
    } catch {}
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  try {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(body.byteLength),
    });
    res.end(body);
  } catch {
    try {
      res.destroy();
    } catch {}
  }
}

// =========================================================================
// 全周期消费生态 2.0 实时 REST 控制器（Phase 1-4 原子服务端接口）
// =========================================================================
const activeRedPackets = new Map();
const RED_PACKET_TTL_MS = 10 * 60 * 1000;
let otherworldSummonActiveUntilMs = 0;
let otherworldSummonCooldownEndsAtMs = 0;

const partyInviteWindowByUser = new Map();
const PARTY_INVITE_MAX_PER_MIN = 6;
const PARTY_INVITE_WINDOW_MS = 60_000;

function createHttpJsonError(statusCode, payload) {
  const err = new Error(payload?.error || `HTTP ${statusCode}`);
  err.isHttpJsonError = true;
  err.statusCode = statusCode;
  err.payload = payload;
  return err;
}

function readJsonBodySafe(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks = [];
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      chunks.length = 0;
    };
    const onData = (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        cleanup();
        req.resume();
        reject(createHttpJsonError(413, { ok: false, code: 'payload_too_large', error: '请求体过大' }));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      const raw = total === 0 ? '' : Buffer.concat(chunks).toString('utf8').trim();
      cleanup();
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({});
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function resolveBearerUser(req) {
  const auth = String(req.headers.authorization || '').trim();
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  let user = null;
  try {
    const res = authService.verifySessionToken?.(token);
    if (res && res.user) user = res.user;
    else if (res && res.id) user = res;
  } catch {}
  if (!user) return null;
  if (Number(user.bannedUntil) > Date.now()) {
    throw createHttpJsonError(403, {
      ok: false,
      code: 'banned',
      bannedUntil: Number(user.bannedUntil),
      error: user.banReason ? `账号已被封禁：${user.banReason}` : '账号已被封禁，暂不可操作',
    });
  }
  return user;
}

function pruneExpiredRedPackets(now = Date.now()) {
  for (const [id, drop] of activeRedPackets.entries()) {
    if (!drop || drop.expiresAt <= now || drop.amounts.length === 0) {
      activeRedPackets.delete(id);
    }
  }
}

function buildRandomizedRedPacketPool(totalAmount, count, minAmt, maxAmt) {
  const n = Math.max(1, Math.min(40, Math.floor(Number(count) || 8)));
  const lo = Math.max(5, Math.floor(Number(minAmt) || 15));
  const hi = Math.max(lo + 5, Math.floor(Number(maxAmt) || 100));
  const target = Math.max(lo * n, Math.floor(Number(totalAmount) || lo * n));
  const arr = [];
  let remaining = target;
  for (let i = 0; i < n; i++) {
    const slotsLeft = n - i;
    if (slotsLeft === 1) {
      arr.push(Math.max(lo, Math.min(hi, remaining)));
    } else {
      const avg = remaining / slotsLeft;
      const maxHere = Math.min(hi, remaining - lo * (slotsLeft - 1));
      const minHere = Math.max(lo, remaining - hi * (slotsLeft - 1));
      const spread = Math.max(1, Math.min(maxHere, Math.round(avg * 1.6)) - minHere);
      const val = Math.max(minHere, Math.min(maxHere, Math.round(minHere + Math.random() * spread)));
      arr.push(val);
      remaining -= val;
    }
  }
  return arr;
}

function serializeRedPacketPublic(drop) {
  return {
    id: drop.id,
    tierId: drop.tierId,
    sponsorId: drop.sponsorId,
    sponsorNick: drop.sponsorNick,
    x: drop.x,
    y: drop.y,
    z: drop.z,
    district: drop.district,
    message: drop.message,
    totalCount: drop.totalCount,
    remainingCount: drop.amounts.length,
    claimedCount: drop.claimedBy.size,
    totalAmount: drop.totalAmount,
    remainingAmount: drop.amounts.reduce((acc, v) => acc + v, 0),
    buffSec: drop.buffSec,
    buffLabel: drop.buffLabel,
    createdAt: drop.createdAt,
    expiresAt: drop.expiresAt,
  };
}

function listLiveRedPacketDrops(now = Date.now()) {
  pruneExpiredRedPackets(now);
  return Array.from(activeRedPackets.values())
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map(serializeRedPacketPublic);
}

function removeLiveRedPacketDrop(dropId) {
  const id = String(dropId || '').trim();
  if (!id || !activeRedPackets.has(id)) return false;
  activeRedPackets.delete(id);
  multiplayer?.broadcastRedPacketClaimed?.({
    dropId: id,
    claimerNick: '官方运营组',
    amount: 0,
    remaining: 0,
  });
  return true;
}

function spawnLiveRedPacketDrop({
  tierId = 'admin_rain',
  sponsorId = 'official',
  sponsorNick = '官方运营组',
  x = -446,
  y = -2.18,
  z = 488,
  district = '风情港',
  message = '官方全城福利红包雨，速来抢柳币！',
  totalAmount = 1500,
  count = 15,
  minPer = 20,
  maxPer = 220,
  buffSec = 240,
  buffLabel = '官方鸿运 · 收益 +25%',
  ttlSec = 600,
  now = Date.now(),
}) {
  pruneExpiredRedPackets(now);
  const id = `rp_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const safeCount = Math.max(1, Math.min(40, Math.floor(Number(count) || 10)));
  const safeTotal = Math.max(safeCount, Math.min(500000, Math.floor(Number(totalAmount) || safeCount * 50)));
  const safeMin = Math.max(1, Math.min(Math.floor(safeTotal / safeCount), Math.floor(Number(minPer) || Math.max(1, Math.floor((safeTotal / safeCount) * 0.4)))));
  const safeMax = Math.max(safeMin, Math.min(safeTotal, Math.floor(Number(maxPer) || Math.max(safeMin, Math.ceil((safeTotal / safeCount) * 2.2)))));
  const safeTtlMs = Math.max(60, Math.min(3600, Math.floor(Number(ttlSec) || RED_PACKET_TTL_MS / 1000))) * 1000;
  const amounts = buildRandomizedRedPacketPool(safeTotal, safeCount, safeMin, safeMax);
  const actualTotal = amounts.reduce((acc, v) => acc + v, 0);
  const drop = {
    id,
    tierId: String(tierId || 'admin_rain').slice(0, 32),
    sponsorId: String(sponsorId || 'official').slice(0, 64),
    sponsorNick: String(sponsorNick || '官方运营组').slice(0, 24),
    x: Math.max(-4200, Math.min(4200, Number.isFinite(Number(x)) ? Number(x) : -446)),
    y: Math.max(-20, Math.min(400, Number.isFinite(Number(y)) ? Number(y) : -2.18)),
    z: Math.max(-4200, Math.min(4800, Number.isFinite(Number(z)) ? Number(z) : 488)),
    district: String(district || '百里柳江').slice(0, 24),
    message: String(message || '官方全城福利红包雨，速来抢柳币！').slice(0, 32),
    totalCount: safeCount,
    totalAmount: actualTotal,
    amounts,
    claimedBy: new Set(),
    buffSec: Math.max(0, Math.min(600, Math.floor(Number(buffSec) || 0))),
    buffLabel: String(buffLabel || '官方鸿运 · 收益 +25%').slice(0, 28),
    createdAt: now,
    expiresAt: now + safeTtlMs,
  };
  activeRedPackets.set(id, drop);
  const pub = serializeRedPacketPublic(drop);
  multiplayer?.broadcastRedPacketSpawn?.(pub);
  return pub;
}

async function handleEconomyV2Request(req, res, rawPathname) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, OPTIONS' });
    res.end();
    return true;
  }

  const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, '') : rawPathname;
  const store = authService.getStore();
  const moderator = authService.getModerator();
  const now = Date.now();

  // ---- Phase 1: City Spectacle ----
  if (pathname === '/api/spectacle/status' && method === 'GET') {
    const viewer = resolveBearerUser(req);
    pruneExpiredRedPackets(now);
    const activeDrops = Array.from(activeRedPackets.values()).map(serializeRedPacketPublic);
    sendJson(res, 200, {
      ok: true,
      serverNowMs: now,
      fireworks: {
        orders: store.listPlayerFireworkOrders({ limit: 15 }),
        cooldowns: store.getFireworkOrderCooldowns(viewer?.id || '', now),
      },
      screens: {
        activeBookings: store.listPlayerScreenBookings({ activeOnly: true, limit: 30, now }),
        activeCampaigns: store.getActiveAdCampaigns(now),
      },
      redPackets: activeDrops,
      otherworld: {
        activeUntilMs: otherworldSummonActiveUntilMs > now ? otherworldSummonActiveUntilMs : 0,
        cooldownEndsAtMs: otherworldSummonCooldownEndsAtMs > now ? otherworldSummonCooldownEndsAtMs : 0,
      },
    });
    return true;
  }

  // 全城排面（高空烟花秀 / 地标大屏 / 红包雨 / 星海加场）统一收口至官方运营后台 `/admin/` 投放，禁止市民端用柳币直发
  if (
    (pathname === '/api/spectacle/firework' ||
      pathname === '/api/spectacle/screen' ||
      pathname === '/api/spectacle/red-packet' ||
      pathname === '/api/spectacle/otherworld') &&
    method === 'POST'
  ) {
    sendJson(res, 403, {
      ok: false,
      code: 'admin_only',
      error: '全城排面（高空烟花秀 / 地标大屏 / 红包雨 / 星海加场）统一由官方运营后台开启与商业定制，暂不向市民端开放自行发起',
    });
    return true;
  }

  const rpClaimMatch = /^\/api\/spectacle\/red-packet\/([^/]+)\/claim$/.exec(pathname);
  if (rpClaimMatch && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再抢红包' });
      return true;
    }
    pruneExpiredRedPackets(now);
    const dropId = decodeURIComponent(rpClaimMatch[1]);
    const drop = activeRedPackets.get(dropId);
    if (!drop || drop.amounts.length === 0) {
      sendJson(res, 410, { ok: false, error: '手慢啦，这波红包已被抢光' });
      return true;
    }
    if (drop.claimedBy.has(viewer.id)) {
      sendJson(res, 409, { ok: false, error: '你已经抢过这波红包啦' });
      return true;
    }
    const amount = drop.amounts.pop();
    drop.claimedBy.add(viewer.id);
    const remaining = drop.amounts.length;
    if (remaining === 0) activeRedPackets.delete(dropId);

    const adj = store.adjustUserProfileAtomic(viewer.id, {
      credit: amount,
      now,
      mutate: (profile) => {
        if (!profile.socialStats || typeof profile.socialStats !== 'object') {
          profile.socialStats = { generosityTotal: 0, fireworksSpent: 0, screensSpent: 0, redPacketsSent: 0, redPacketsClaimed: 0, otherworldSummons: 0, homePartyVisits: 0 };
        }
        profile.socialStats.redPacketsClaimed = (Number(profile.socialStats.redPacketsClaimed) || 0) + 1;
      },
    });
    if (!adj.ok) {
      sendJson(res, adj.status || 400, adj);
      return true;
    }
    const claimerNick = adj.profile.name || adj.user.username || '柳州市民';
    multiplayer?.broadcastRedPacketClaimed?.({
      dropId,
      claimerNick,
      amount,
      remaining,
    });
    sendJson(res, 200, {
      ok: true,
      dropId,
      amount,
      remaining,
      buffSec: drop.buffSec,
      buffLabel: drop.buffLabel,
      coins: adj.coins,
      saveRevision: adj.saveRevision,
    });
    return true;
  }

  // ---- Phase 2: 桂B Custom Plates & Unique Plate Auctions ----
  if (pathname === '/api/plates/auctions' && method === 'GET') {
    const plates = store.listUniquePlateAuctions({ now });
    sendJson(res, 200, { ok: true, plates, serverNowMs: now });
    return true;
  }

  if (pathname === '/api/plates/custom' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再定制桂B车牌' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const rawCode = String(body.code || '').replace(/^桂B[·.\-\s]*/i, '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,6}$/.test(rawCode)) {
      sendJson(res, 400, { ok: false, error: '车牌后段需为 4~6 位大写字母或数字' });
      return true;
    }
    const plateText = `桂B·${rawCode}`;
    const modPlate = await moderator.moderateText(rawCode, {
      scene: 'license_plate',
      userId: viewer.id,
      username: viewer.username,
      nick: viewer.username,
    });
    if (modPlate?.blocked || modPlate?.ok === false) {
      sendJson(res, 400, { ok: false, moderated: true, error: modPlate?.error || '该车牌组合未通过合规校验，请更换' });
      return true;
    }
    const result = store.purchaseCustomPlate(viewer.id, {
      planId: body.planId === 'vanity' ? 'vanity' : 'standard',
      plateText,
      style: String(body.style || 'blue').trim(),
      now,
    });
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  const plateBidMatch = /^\/api\/plates\/auctions\/([^/]+)\/bid$/.exec(pathname);
  if (plateBidMatch && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再参与靓号竞拍' });
      return true;
    }
    const plateId = decodeURIComponent(plateBidMatch[1]);
    const body = await readJsonBodySafe(req);
    const result = store.placeUniquePlateBid(viewer.id, plateId, Number(body.amount), now);
    if (!result.ok) {
      sendJson(res, result.status || 400, result);
      return true;
    }
    multiplayer?.broadcastPlateAuctionUpdate?.(result.plate);
    if (result.refundMail && result.prevBidderId) {
      multiplayer?.notifyNewMail?.({
        scope: 'targeted',
        targetUserIds: [result.prevBidderId],
        mailId: result.refundMail.id,
        title: result.refundMail.title,
      });
    }
    sendJson(res, 200, {
      ok: true,
      plate: result.plate,
      coins: result.coins,
      saveRevision: result.saveRevision,
    });
    return true;
  }

  // ---- Phase 3: Properties Atomic Purchase, Guestbook & Party Invite ----
  if ((pathname === '/api/properties/buy' || pathname === '/api/estate/buy') && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再购置柳州地标房产' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const propertyId = String(body.propertyId || body.estateId || body.id || '').trim();
    const result = store.purchasePropertyAtomic(viewer.id, propertyId, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/properties/party-invite' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再发送派对邀请' });
      return true;
    }
    const prevHits = (partyInviteWindowByUser.get(viewer.id) || []).filter((ts) => now - ts < PARTY_INVITE_WINDOW_MS);
    if (prevHits.length >= PARTY_INVITE_MAX_PER_MIN) {
      sendJson(res, 429, { ok: false, error: '派对邀请发送过于频繁，请 1 分钟后再试' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const propId = String(body.propertyId || 'apt_1802').trim();
    const propDef = getPropertyDef(propId);
    const mode = body.mode === 'yacht' ? 'yacht' : 'home';
    const save = store.getPlayerSave(viewer.id);
    if (mode === 'home' && propId !== 'apt_1802') {
      const ownedProps = Array.isArray(save?.progress?.properties?.owned) ? save.progress.properties.owned : ['apt_1802'];
      if (!ownedProps.includes(propId)) {
        sendJson(res, 403, { ok: false, error: '你尚未拥有该房产，无法发起该房产派对邀请' });
        return true;
      }
    }
    prevHits.push(now);
    partyInviteWindowByUser.set(viewer.id, prevHits);
    if (partyInviteWindowByUser.size > 2000) {
      for (const [uid, arr] of partyInviteWindowByUser.entries()) {
        if (!arr.some((ts) => now - ts < PARTY_INVITE_WINDOW_MS)) partyInviteWindowByUser.delete(uid);
      }
    }
    const hostNick = save?.progress?.name || viewer.username || '柳州市民';
    const invite = {
      id: `inv_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      fromUserId: viewer.id,
      fromNick: hostNick,
      propertyId: propId,
      propertyName: mode === 'yacht' ? '百里柳江双层派对游艇' : (propDef?.name || '柳江湾景公寓 1802 室'),
      mode,
      x: Number.isFinite(Number(body.x)) ? Number(body.x) : (propDef?.portal?.x ?? -56),
      y: Number.isFinite(Number(body.y)) ? Number(body.y) : (propDef?.portal?.y ?? -2.18),
      z: Number.isFinite(Number(body.z)) ? Number(body.z) : (propDef?.portal?.z ?? 348),
      createdAt: now,
    };
    const targetUserId = String(body.targetUserId || '').trim();
    let delivered = 0;
    if (targetUserId) {
      delivered = multiplayer?.sendPartyInviteToUser?.(targetUserId, invite) || 0;
    } else {
      const friendIds = store.getAcceptedFriendIds?.(viewer.id) || [];
      for (const fid of friendIds) {
        delivered += multiplayer?.sendPartyInviteToUser?.(fid, invite) || 0;
      }
    }
    sendJson(res, 200, { ok: true, invite, delivered });
    return true;
  }

  const propGbMatch = /^\/api\/properties\/([^/]+)\/([^/]+)\/(guestbook|like)$/.exec(pathname);
  if (propGbMatch) {
    const ownerId = decodeURIComponent(propGbMatch[1]);
    const propertyId = decodeURIComponent(propGbMatch[2]);
    const action = propGbMatch[3];
    if (action === 'guestbook' && method === 'GET') {
      sendJson(res, 200, { ok: true, ...store.getPropertyGuestbook(ownerId, propertyId) });
      return true;
    }
    if (action === 'like' && method === 'POST') {
      const viewer = resolveBearerUser(req);
      if (!viewer) {
        sendJson(res, 401, { ok: false, error: '请先登录账号后再点赞留言' });
        return true;
      }
      const body = await readJsonBodySafe(req);
      const message = String(body.message || '').trim().slice(0, 80);
      if (message) {
        const modRes = await moderator.moderateText(message, {
          scene: 'property_guestbook',
          userId: viewer.id,
          username: viewer.username,
          nick: viewer.username,
        });
        if (modRes?.blocked || modRes?.ok === false) {
          sendJson(res, 400, { ok: false, moderated: true, error: modRes?.error || '留言内容未通过安全审核' });
          return true;
        }
      }
      const save = store.getPlayerSave(viewer.id);
      const visitorNick = save?.progress?.name || viewer.username || '柳州市民';
      const result = store.addPropertyLikeOrGuestbook({
        ownerUserId: ownerId,
        propertyId,
        visitorUserId: viewer.id,
        visitorNick,
        message,
        now,
      });
      sendJson(res, result.ok ? 200 : (result.status || 400), result);
      return true;
    }
  }

  const propSnapMatch = /^\/api\/properties\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (propSnapMatch && method === 'GET') {
    let ownerId = decodeURIComponent(propSnapMatch[1]).trim();
    const propertyId = decodeURIComponent(propSnapMatch[2]).trim();
    if (ownerId === 'self') {
      const viewer = resolveBearerUser(req);
      if (!viewer) {
        sendJson(res, 401, { ok: false, error: '请先登录账号查看本人房产详情' });
        return true;
      }
      ownerId = viewer.id;
    }
    const snap = store.getPropertyPublicSnapshot(ownerId, propertyId);
    sendJson(res, snap.ok ? 200 : (snap.status || 404), snap);
    return true;
  }

  return false;
}

async function handleBarLoungeRequest(req, res, rawPathname) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, OPTIONS' });
    res.end();
    return true;
  }

  const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, '') : rawPathname;
  const now = Date.now();

  if (pathname === '/api/bar/state' && method === 'GET') {
    const viewer = resolveBearerUser(req);
    sendJson(res, 200, barLounge.getState(viewer, now));
    return true;
  }

  if (pathname === '/api/bar/order' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再点酒' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.orderDrink(
      viewer,
      {
        drinkId: String(body.drinkId || '').trim(),
        venueId: String(body.venueId || 'main_bar').trim(),
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/sip' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.sipDrink(
      viewer,
      {
        drinkId: String(body.drinkId || '').trim(),
        sipsLeft: body.sipsLeft !== undefined ? Number(body.sipsLeft) : undefined,
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/drop' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const result = barLounge.dropDrink(viewer, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/blackout-recover' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const result = barLounge.recoverBlackout(viewer, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/toast' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再干杯' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.toastDrink(
      viewer,
      {
        drinkId: String(body.drinkId || '').trim(),
        x: Number(body.x),
        y: Number(body.y),
        z: Number(body.z),
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/shenlong' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再开启神龙套' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.launchShenlong(
      viewer,
      {
        packageId: String(body.packageId || '').trim(),
        x: Number(body.x),
        z: Number(body.z),
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/shenlong/claim' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再领取免费香槟' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.claimShenlongFlute(
      viewer,
      { paradeId: String(body.paradeId || '').trim() },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dj' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号后再操作 DJ 台' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.handleDjAction(
      viewer,
      {
        action: String(body.action || 'claim').trim(),
        deck: String(body.deck || 'A').trim(),
        trackId: String(body.trackId || '').trim(),
        fxType: String(body.fxType || '').trim(),
        padId: String(body.padId || '').trim(),
        mixer: body.mixer && typeof body.mixer === 'object' ? body.mixer : null,
        velocity: body.velocity !== undefined ? Number(body.velocity) : 0,
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/banter' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.sendBanter(viewer, { text: String(body.text || '').trim() }, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  // ---- 3D 摇骰盅吹牛拼酒局路由（/api/bar/dice/*）----
  if (pathname === '/api/bar/dice/state' && method === 'GET') {
    const viewer = resolveBearerUser(req);
    let tableId = 'dice_table_1';
    try {
      const u = new URL(req.url || pathname, 'http://localhost');
      const q = u.searchParams.get('tableId');
      if (q) tableId = q.trim();
    } catch {}
    const result = barLounge.dice.getState(viewer, tableId);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/join' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号再入座骰桌' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.joinTable(viewer, { tableId: String(body.tableId || 'dice_table_1').trim() }, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/start' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号再开局' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.startRound(
      viewer,
      {
        tableId: String(body.tableId || 'dice_table_1').trim(),
        matchVersion: body.matchVersion,
        wager: body.wager === undefined ? 0 : body.wager,
        fillNpcs: body.fillNpcs !== false,
        proposalId: typeof body.proposalId === 'string' ? body.proposalId : '',
        cancel: body.cancel === true,
      },
      Date.now()
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/shake' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.shakeCup(viewer, { tableId: String(body.tableId || 'dice_table_1').trim() }, now);
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/bid' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.placeBid(
      viewer,
      {
        tableId: String(body.tableId || 'dice_table_1').trim(),
        turnId: body.turnId,
        count: body.count,
        face: body.face,
        zhai: body.zhai,
      },
      Date.now()
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/challenge' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.challengeBid(viewer, { tableId: String(body.tableId || 'dice_table_1').trim(), turnId: body.turnId }, Date.now());
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/taunt' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.sendTaunt(
      viewer,
      {
        tableId: String(body.tableId || 'dice_table_1').trim(),
        text: String(body.text || '').trim(),
      },
      now
    );
    sendJson(res, result.ok ? 200 : (result.status || 400), result);
    return true;
  }

  if (pathname === '/api/bar/dice/leave' && method === 'POST') {
    const viewer = resolveBearerUser(req);
    if (!viewer) {
      sendJson(res, 401, { ok: false, error: '请先登录账号' });
      return true;
    }
    const body = await readJsonBodySafe(req);
    const result = barLounge.dice.leaveTable(viewer, {
      tableId: String(body.tableId || '').trim(), round: body.round, after: body.after === true, cancelAfter: body.cancelAfter === true,
    });
    sendJson(res, result.ok ? 200 : result.status || 400, result);
    return true;
  }

  sendJson(res, 404, { ok: false, error: '未找到酒吧接口路由' });
  return true;
}

const UPLOAD_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

async function handleUploadedMedia(req, res, pathname) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, HEAD, OPTIONS' });
    res.end();
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD, OPTIONS' });
    res.end('Method Not Allowed');
    return;
  }

  const rawName = pathname.slice('/media/uploads/'.length);
  let filename;
  try {
    filename = decodeURIComponent(rawName);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (!filename || filename.startsWith('.') || filename.includes('..') || !UPLOAD_FILENAME_RE.test(filename)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const targetPath = path.resolve(UPLOADS_DIR, filename);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(targetPath);
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const etag = computeEtag(stat);
    const lastModified = stat.mtime.toUTCString();
    const cacheControl = 'public, max-age=86400';

    if (matchesIfNoneMatch(req, etag)) {
      res.writeHead(304, {
        'Cache-Control': cacheControl,
        ETag: etag,
        'Last-Modified': lastModified,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: etag,
      'Last-Modified': lastModified,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
    };

    if (req.headers.range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
      if (m) {
        const total = stat.size;
        let start = m[1] ? Number.parseInt(m[1], 10) : 0;
        let end = m[2] ? Number.parseInt(m[2], 10) : total - 1;
        if (!m[1] && m[2]) {
          start = Math.max(0, total - Number.parseInt(m[2], 10));
          end = total - 1;
        }
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < total) {
          headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
          headers['Content-Length'] = String(end - start + 1);
          res.writeHead(206, headers);
          if (method === 'HEAD') {
            res.end();
          } else {
            pipeFileStream(res, targetPath, { start, end });
          }
          return;
        }
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
    }

    headers['Content-Length'] = String(stat.size);
    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
    } else {
      pipeFileStream(res, targetPath);
    }
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      safeWriteText(res, 404, 'Not Found');
    } else {
      console.error('[server] Error serving upload', filename, err);
      safeWriteText(res, 500, 'Internal Server Error');
    }
  }
}

async function handleAdminSpa(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  const targetPath =
    process.env.NODE_ENV === 'production' && existsSync(DIST_ADMIN_INDEX_PATH)
      ? DIST_ADMIN_INDEX_PATH
      : SRC_ADMIN_INDEX_PATH;
  try {
    const html = await fs.readFile(targetPath);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Length': String(html.byteLength),
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(html);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      safeWriteText(res, 404, 'Admin UI Not Found', { 'X-Robots-Tag': 'noindex, nofollow' });
    } else {
      console.error('[server] Error serving admin SPA:', err);
      safeWriteText(res, 500, 'Internal Server Error');
    }
  }
}

function handleForumGone(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, OPTIONS' });
    res.end();
    return;
  }
  sendJson(res, 410, { ok: false, error: '论坛功能已下架' });
}

function handleMapPlayers(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Allow: 'GET, HEAD',
    });
    res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
    return;
  }

  const snap = multiplayer ? multiplayer.getPublicMapPlayers() : null;
  const payload =
    snap && Buffer.isBuffer(snap.buffer)
      ? snap.buffer
      : Buffer.from(
          snap && typeof snap.json === 'string'
            ? snap.json
            : JSON.stringify({ ok: true, count: 0, players: [] }),
          'utf8',
        );

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(payload.byteLength),
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(payload);
  }
}

function handleHealthCheck(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    return;
  }

  // 只缓存数据库探针。加入和离开场景时，连接数、积压和 AOI 要反映当前状态。
  const now = Date.now();
  if (!healthCache.db || now - healthCache.ts >= HEALTH_CACHE_TTL_MS || now < healthCache.ts) {
    healthCache = { ts: now, db: authService.getDbHealth() };
  }
  const db = healthCache.db;
  const mp = multiplayer?.getStats();
  const mod = authService.getModerationStats?.();
  const ok = Boolean(db.readable && db.writable && db.journalMode === 'wal' && mp);
  const payload = Buffer.from(JSON.stringify({
    ok,
    buildVersion: BUILD_VERSION,
    uptime: Math.round(process.uptime() * 100) / 100,
    onlineCount: mp?.onlineCount ?? 0,
    connectedSockets: mp?.connectedSockets ?? 0,
    bufferedBytes: mp?.bufferedBytes ?? 0,
    aoiCells: mp?.aoiCells ?? 0,
    dirtySavesPending: mp?.dirtySavesPending ?? 0,
    db,
    moderation: mod ? {
      tmsEnabled: Boolean(mod.tmsEnabled),
      region: mod.region || '',
      worldChatLocked: Boolean(multiplayer?.isWorldChatLocked?.()),
    } : null,
  }), 'utf8');

  if (!isResponseWritable(res)) {
    try {
      if (res && !res.writableEnded && !res.destroyed) res.destroy();
    } catch {}
    return;
  }
  res.writeHead(ok ? 200 : 503, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(payload.byteLength),
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(payload);
  }
}

const DEV_DIAG_MAX_BYTES = 2048;

function sanitizeDiagField(val, maxLen = 64) {
  if (val === undefined || val === null) return '-';
  const s = String(val).replace(/[\r\n\t]+/g, ' ').trim();
  if (!s) return '-';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function handleDevDiag(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    if (isResponseWritable(res)) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
    }
    return;
  }
  if (method !== 'POST') {
    safeWriteText(res, 405, 'Method Not Allowed');
    return;
  }

  const chunks = [];
  let totalBytes = 0;
  let overflowed = false;
  let responded = false;
  const finish = () => {
    if (responded) return;
    responded = true;
    try {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      let data = null;
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          data = null;
        }
      }
      const d = data && typeof data === 'object' ? data : {};
      const ts = new Date().toISOString();
      const ip = sanitizeDiagField(
        String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '-')
          .split(',')[0]
          .replace(/^::ffff:/, ''),
        45
      );
      const sid = sanitizeDiagField(d.sid, 24);
      const pct = Number.isFinite(Number(d.pct)) ? Math.round(Number(d.pct)) : sanitizeDiagField(d.pct, 16);
      const label = sanitizeDiagField(d.label || d.step, 48);
      const ms = Number.isFinite(Number(d.ms)) ? Math.round(Number(d.ms)) : '-';
      const tier = sanitizeDiagField(d.tier, 16);
      const geoms = Number.isFinite(Number(d.geoms)) ? Math.round(Number(d.geoms)) : '-';
      const texs = Number.isFinite(Number(d.texs)) ? Math.round(Number(d.texs)) : '-';
      const progs = Number.isFinite(Number(d.progs)) ? Math.round(Number(d.progs)) : '-';
      const releasedMB = Number.isFinite(Number(d.releasedMB)) ? Number(d.releasedMB).toFixed(1) : '-';
      const heapMB = Number.isFinite(Number(d.heapMB)) ? Number(d.heapMB).toFixed(1) : '-';
      const errPart = d.err ? ` err=${JSON.stringify(sanitizeDiagField(d.err, 120))}` : '';
      const truncPart = overflowed ? ' truncated=1' : '';
      console.log(
        `[ClientDiag] ${ts} ip=${ip} sid=${sid} pct=${pct} label=${JSON.stringify(label)} ms=${ms} tier=${tier} geoms=${geoms} texs=${texs} progs=${progs} releasedMB=${releasedMB} heapMB=${heapMB}${errPart}${truncPart}`
      );
    } catch {
      // ignore logging error
    }
    if (isResponseWritable(res)) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
    }
  };

  req.on('data', (chunk) => {
    if (!chunk || overflowed) return;
    const rem = DEV_DIAG_MAX_BYTES - totalBytes;
    if (rem <= 0) {
      overflowed = true;
      return;
    }
    if (chunk.length > rem) {
      chunks.push(chunk.subarray(0, rem));
      totalBytes += rem;
      overflowed = true;
    } else {
      chunks.push(chunk);
      totalBytes += chunk.length;
    }
  });
  req.on('end', finish);
  req.on('error', finish);
}

// 模块 Worker 不继承页面的 import map。开发时只打包这两个固定入口，
// 同时请求共用同一任务，下一次刷新重读源码。生产只提供 dist 中带散列的文件。
const devWorkerEntries = new Set(['/src/map/layers/BuildingWorker.js?bundle', '/src/map/layers/RoadWorker.js?bundle']);
const devWorkerBuilds = new Map();

async function serveDevWorker(req, res, filePath) {
  let pending = devWorkerBuilds.get(filePath);
  if (!pending) {
    pending = import('esbuild')
      .then(({ build }) => build({
        entryPoints: [filePath], bundle: true, format: 'esm', target: 'es2020', write: false,
      }))
      .finally(() => devWorkerBuilds.delete(filePath));
    devWorkerBuilds.set(filePath, pending);
  }
  const { outputFiles } = await pending;
  if (!isResponseWritable(res)) return;
  const { contents } = outputFiles[0];
  res.writeHead(200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Content-Length': contents.byteLength,
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : contents);
}

const server = http.createServer(async (req, res) => {
  try {
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];

    if (pathname === '/api/health') {
      handleHealthCheck(req, res);
      return;
    }

    if (pathname === '/api/dev-diag' && (!isProdServing() || process.env.ENABLE_DEV_DIAG === '1')) {
      handleDevDiag(req, res);
      return;
    }

    if (pathname === '/api/map/annotations' && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const annotationStore = authService.getStore();
        annotationStore.ensureMapAnnotationsSeeded?.();
        const result = annotationStore.listMapAnnotations({ visible: true, limit: 2000, offset: 0 });
        sendJson(res, 200, {
          ok: true,
          version: result.revision,
          bounds: PLINTH_BOUNDS,
          items: result.items,
        });
      } catch (err) {
        console.error('[server] /api/map/annotations error:', err);
        sendJson(res, 500, { ok: false, error: '读取地图地名标注失败' });
      }
      return;
    }

    if (pathname === '/api/map/players') {
      handleMapPlayers(req, res);
      return;
    }

    // 网上柳州社区论坛 API 已下架（410 Gone）
    if (pathname === '/api/forum' || pathname.startsWith('/api/forum/')) {
      handleForumGone(req, res);
      return;
    }

    // 4. 运营后台 /api/admin/*（保留 /api/admin/moderation/action 给既有作者玩家 token 100% 向后兼容）
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (pathname === '/api/admin/moderation/action') {
        await authService.handleRequest(req, res);
        return;
      }
      await adminService.handleRequest(req, res);
      return;
    }

    // 4.5. 消费生态 2.0 服务端原子业务路由（烟花/16屏/红包/星海/桂B拍卖/房产）
    if (
      pathname.startsWith('/api/spectacle/') ||
      pathname.startsWith('/api/plates/') ||
      pathname.startsWith('/api/properties/') ||
      pathname.startsWith('/api/estate/')
    ) {
      try {
        const handled = await handleEconomyV2Request(req, res, pathname);
        if (handled) return;
      } catch (err) {
        if (err?.isHttpJsonError) {
          sendJson(res, err.statusCode, err.payload);
          return;
        }
        throw err;
      }
    }

    // 4.6. 萝卜洲巴厘落日俱乐部真实酒吧模拟路由（/api/bar/*）
    if (pathname === '/api/bar' || pathname.startsWith('/api/bar/')) {
      try {
        const handled = await handleBarLoungeRequest(req, res, pathname);
        if (handled) return;
      } catch (err) {
        if (err?.isHttpJsonError) {
          sendJson(res, err.statusCode, err.payload);
          return;
        }
        throw err;
      }
    }

    // 5. 游戏业务 /api/* 交由 AuthService 处理（放行 GET/POST/OPTIONS）
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await authService.handleRequest(req, res);
      return;
    }

    // 6. 运营后台上传的 3D 广告与商户媒体文件（支持 Range 206 流式播放）
    if (pathname.startsWith('/media/uploads/')) {
      await handleUploadedMedia(req, res, pathname);
      return;
    }

    // 7. 运营后台管理 SPA 入口（noindex, no-cache）
    if (pathname === '/admin' || pathname.startsWith('/admin/')) {
      await handleAdminSpa(req, res);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      safeWriteText(res, 405, 'Method Not Allowed');
      return;
    }

    if (pathname === '/favicon.ico') {
      if (isResponseWritable(res)) {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
        res.end();
      }
      return;
    }

    const filePath = resolveSafePath(rawUrl);
    if (!filePath) {
      safeWriteText(res, 403, 'Forbidden');
      return;
    }

    try {
      if (process.env.NODE_ENV !== 'production' && devWorkerEntries.has(rawUrl)) {
        await serveDevWorker(req, res, filePath);
        return;
      }
      const stat = await fs.stat(filePath);
      const targetPath = stat.isDirectory() ? path.join(filePath, 'index.html') : filePath;
      const targetStat = stat.isDirectory() ? await fs.stat(targetPath) : stat;
      const ext = path.extname(targetPath).toLowerCase();
      const isPreCompressedLzg = targetPath.toLowerCase().endsWith('.lzg.gz');
      const contentType = isPreCompressedLzg
        ? 'application/octet-stream'
        : MIME_TYPES[ext] || 'application/octet-stream';
      const isCompressible = !isPreCompressedLzg && COMPRESSIBLE_EXTS.has(ext);
      const cacheControl = computeCacheControl(ext, targetPath);
      const etag = computeEtag(targetStat);
      const lastModified = targetStat.mtime.toUTCString();

      const headers = {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        ETag: etag,
        'Last-Modified': lastModified,
      };
      if (targetPath.startsWith(DIST_ADMIN_DIR + path.sep) || targetPath.startsWith(SRC_ADMIN_DIR + path.sep)) {
        headers['X-Robots-Tag'] = 'noindex, nofollow';
      }
      if (isCompressible || isPreCompressedLzg) {
        headers['Vary'] = 'Accept-Encoding';
      }

      if (matchesIfNoneMatch(req, etag)) {
        if (isResponseWritable(res)) {
          res.writeHead(304, {
            'Cache-Control': cacheControl,
            ETag: etag,
            'Last-Modified': lastModified,
            ...(isCompressible || isPreCompressedLzg ? { Vary: 'Accept-Encoding' } : {}),
          });
          res.end();
        }
        return;
      }

      // 预压缩二进制地图瓦片（.lzg.gz）：零二次压缩直通传输；若客户端不支持 gzip 则优雅解压回退
      if (isPreCompressedLzg) {
        if (acceptsGzip(req.headers['accept-encoding'])) {
          headers['Content-Encoding'] = 'gzip';
          headers['Content-Length'] = String(targetStat.size);
          if (!isResponseWritable(res)) return;
          res.writeHead(200, headers);
          if (req.method === 'HEAD') {
            res.end();
          } else {
            pipeFileStream(res, targetPath);
          }
          return;
        }
        const rawGz = await fs.readFile(targetPath);
        const unzipped = await gunzipAsync(rawGz);
        if (!isResponseWritable(res)) return;
        headers['Content-Length'] = String(unzipped.byteLength);
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(unzipped);
        }
        return;
      }

      // 支持视频/音频 HTTP Range 分片请求（确保 Chrome/Safari <video> 秒播与无缝循环；越界正确返回 416）
      if (!isCompressible && req.headers.range) {
        const rangeHeader = String(req.headers.range).trim();
        const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
        const total = targetStat.size;
        if (m) {
          let start = m[1] ? Number.parseInt(m[1], 10) : 0;
          let end = m[2] ? Number.parseInt(m[2], 10) : total - 1;
          if (!m[1] && !m[2]) {
            start = -1;
            end = -1;
          } else if (!m[1] && m[2]) {
            const suffix = Number.parseInt(m[2], 10);
            start = suffix > 0 ? Math.max(0, total - suffix) : total;
            end = total - 1;
          }
          if (total > 0 && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < total) {
            headers['Accept-Ranges'] = 'bytes';
            headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
            headers['Content-Length'] = String(end - start + 1);
            if (!isResponseWritable(res)) return;
            res.writeHead(206, headers);
            if (req.method === 'HEAD') {
              res.end();
            } else {
              pipeFileStream(res, targetPath, { start, end });
            }
            return;
          }
          if (isResponseWritable(res)) {
            res.writeHead(416, {
              'Content-Range': `bytes */${total}`,
              'Cache-Control': 'no-store',
            });
            res.end();
          }
          return;
        }
        if (/^bytes=/i.test(rangeHeader)) {
          if (isResponseWritable(res)) {
            res.writeHead(416, {
              'Content-Range': `bytes */${total}`,
              'Cache-Control': 'no-store',
            });
            res.end();
          }
          return;
        }
      }

      // 非压缩二进制资产统一流式传输，避免将大体积音视频/纹理整包读入 Node 堆内存
      if (!isCompressible) {
        headers['Accept-Ranges'] = 'bytes';
        headers['Content-Length'] = String(targetStat.size);
        if (!isResponseWritable(res)) return;
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
        } else {
          pipeFileStream(res, targetPath);
        }
        return;
      }

      const prepacked = CODE_ASSET_EXTS.has(ext) &&
        (targetPath.startsWith(DIST_ASSETS_PREFIX) || targetPath.startsWith(DIST_ADMIN_ASSETS_PREFIX)) &&
        isProdServing();
      const encoded = await encodeStaticFile(targetPath, targetStat, req.headers['accept-encoding'], prepacked);
      if (!encoded) {
        safeWriteText(res, 406, 'Not Acceptable', { Vary: 'Accept-Encoding' });
        return;
      }
      const { payload, encoding } = encoded;
      if (encoding) headers['Content-Encoding'] = encoding;
      if (!isResponseWritable(res)) return;
      headers['Content-Length'] = String(payload.byteLength);
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(payload);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        safeWriteText(res, 404, 'Not Found');
      } else {
        console.error('[server] Error serving', req.url, err);
        safeWriteText(res, 500, 'Internal Server Error');
      }
    }
  } catch (err) {
    console.error('[server] Unhandled HTTP handler error:', req?.method, req?.url, err);
    safeWriteText(res, 500, 'Internal Server Error');
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

multiplayer = createMultiplayerServer({
  server, authService, buildVersion: BUILD_VERSION,
  onUserPresence: barLounge.dice.onUserPresence,
});
authService.attachMultiplayer?.(multiplayer);

// 每 60s 自动巡检截拍的桂B唯一靓号并下发成交邮箱凭证，同时清理过期市民包屏广播
const economyCronTimer = setInterval(() => {
  try {
    const store = authService.getStore();
    const settled = store.settleExpiredPlateAuctions?.(Date.now()) || [];
    for (const s of settled) {
      multiplayer?.notifyNewMail?.({
        scope: 'targeted',
        targetUserIds: [s.winnerId],
        title: `恭喜拍得全服唯一靓号【${s.plateText}】！`,
      });
    }
    pruneExpiredRedPackets(Date.now());
  } catch (err) {
    console.warn('[economyCron] tick error:', err?.message || err);
  }
}, 60_000);
economyCronTimer.unref?.();

let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(economyCronTimer);
  console.log(`[3D柳州O2O] Received ${signal}, flushing multiplayer saves and shutting down...`);

  try {
    barLounge.dispose?.();
  } catch (err) {
    console.error('[3D柳州O2O] Error closing barLounge:', err);
  }

  try {
    adminService.close?.();
  } catch (err) {
    console.error('[3D柳州O2O] Error closing adminService:', err);
  }

  try {
    multiplayer.close();
  } catch (err) {
    console.error('[3D柳州O2O] Error closing multiplayer server:', err);
  }

  const forceTimer = setTimeout(() => {
    try {
      authService.close?.();
    } catch {}
    process.exit(0);
  }, 3000);
  forceTimer.unref?.();

  server.close(() => {
    clearTimeout(forceTimer);
    try {
      authService.close?.();
    } catch (err) {
      console.error('[3D柳州O2O] Error closing authService:', err);
    }
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  console.error('[3D柳州O2O] Unhandled Promise Rejection:', reason);
});

let fatalExceptionHandling = false;
process.on('uncaughtException', (err) => {
  console.error('[3D柳州O2O] Fatal uncaughtException, flushing dirty states before exit:', err);
  if (fatalExceptionHandling) return;
  fatalExceptionHandling = true;
  try {
    multiplayer?.flushDirtyStates?.();
  } catch (flushErr) {
    console.error('[3D柳州O2O] Emergency flushDirtyStates failed:', flushErr);
  }
  try {
    adminService?.close?.();
  } catch {}
  try {
    authService?.close?.();
  } catch {}
  process.exit(1);
});

server.listen(PORT, HOST, 1024, () => {
  // 只由取得监听端口的游戏进程恢复，后台工具单独打开 SQLite 不会干扰正在进行的局。
  const store = authService.getStore();
  const recovered = store.recoverBarDiceRounds() + store.tables.recover();
  if (recovered) console.log(`[Tables] 已退回 ${recovered} 局中断的对局金额`);
  const modStats = typeof authService.getModerationStats === 'function' ? authService.getModerationStats() : null;
  const modMode = modStats?.tmsEnabled ? `TMS(${modStats.region})+Local` : 'LocalOnly';
  console.log(`[3D柳州O2O] Architectural Clay Studio running at http://${HOST}:${PORT} (WS: /ws, DATA_DIR: ${DATA_DIR}, Moderation: ${modMode})`);
});
