import crypto from 'node:crypto';
import { parseWeatherRequest } from './WeatherDirector.mjs';
import fs from 'node:fs/promises';
import { createWriteStream, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ADMIN_ROLES,
  getShanghaiWeekInfo,
  verifyAdminPassword,
} from './SqliteStore.mjs';
import { sanitizeLiveCue } from './FireworkShowPresets.mjs';
import { getClientIp, hashPassword, isLoopbackRateExempt } from './AuthService.mjs';
import { PLINTH_BOUNDS } from '../src/map/MapBounds.js';

const execFileAsync = promisify(execFile);

/**
 * 网上柳州（3D柳州O2O）· 游戏运营运维后台 API 服务（AdminService）
 *
 * - 零额外第三方依赖（仅使用 Node 24 内置模块）
 * - 5 级角色 RBAC（super_admin / ops / gm_support / moderator / o2o_ops）
 * - 全量写操作自动审计日志（admin_audit_logs）
 * - 8 类高危操作二次确认（confirmPhrase === 'CONFIRM' 或当前管理员密码）
 * - 维护倒计时自动触发器（到期自动开启维护 + 全员存档优雅踢人）
 * - 流式 25MB 媒体上传（支持 PNG/JPEG/WebP/GIF/MP4/WebM）与异步数据库备份
 */

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ADMIN_TOKEN_RE = /^[A-Za-z0-9_-]{16,256}$/;
const PERMANENT_BAN_UNTIL_MS = Date.UTC(2099, 11, 31, 23, 59, 59);
const LONG_BAN_HOURS_THRESHOLD = 7 * 24; // >= 7 天触发高危二次确认
const SYSTEM_BACKUP_DIR = '/var/backups/liuzhou';

const ADMIN_LOGIN_RATE_CAPACITY = 20;
const ADMIN_LOGIN_ACCOUNT_RATE_CAPACITY = 10;
const ADMIN_LOGIN_RATE_WINDOW_MS = 60 * 1000;
const MAX_CONCURRENT_ADMIN_AUTH_OPS = 12;
const MAX_RATE_BUCKETS = 2048;

export const ROLE_PERMISSIONS = Object.freeze({
  super_admin: Object.freeze(['*']),
  ops: Object.freeze([
    'dashboard',
    'ops',
    'announcements',
    'mails',
    'world',
    'treasures',
    'economy',
    'leaderboards',
    'metrics',
    'errors',
    'audit_read',
    'system_backup',
    'map_annotations',
    'map_annotations_edit',
  ]),
  gm_support: Object.freeze([
    'dashboard',
    'players',
    'mails',
    'invites',
    'reports',
    'moderation_read',
    'audit_read',
    'map_annotations',
  ]),
  moderator: Object.freeze([
    'dashboard',
    'moderation',
    'moderation_read',
    'chat',
    'reports',
    'players_mod',
    'map_annotations',
  ]),
  o2o_ops: Object.freeze([
    'dashboard',
    'o2o',
    'ads',
    'coupons',
    'analytics',
    'media_upload',
    'map_annotations',
  ]),
  map_editor: Object.freeze([
    'dashboard',
    'map_annotations',
    'map_annotations_edit',
  ]),
});

const UPLOAD_MIME_TO_EXT = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
});

export function getPermissionsForRole(role) {
  const perms = ROLE_PERMISSIONS[role];
  return perms ? [...perms] : [];
}

function hasAnyPermission(role, required) {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  if (perms.includes('*')) return true;
  if (!required || (Array.isArray(required) && required.length === 0)) return true;
  const list = Array.isArray(required) ? required : [required];
  for (let i = 0; i < list.length; i++) {
    if (perms.includes(list[i])) return true;
  }
  return false;
}

function formatPublicAdmin(admin) {
  if (!admin) return null;
  return {
    id: admin.id,
    username: admin.username,
    displayName: admin.displayName || admin.username,
    role: admin.role,
    disabled: Boolean(admin.disabled),
    mustChangePassword: Boolean(admin.mustChangePassword),
    permissions: getPermissionsForRole(admin.role),
    createdAt: Number(admin.createdAt) || 0,
    updatedAt: Number(admin.updatedAt) || 0,
    lastLoginAt: Number(admin.lastLoginAt) || 0,
    lastIp: admin.lastIp || '',
  };
}

function sendJson(res, statusCode, payload, extraHeaders = null) {
  if (!res || res.headersSent || res.writableEnded || res.destroyed) {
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
      ...(extraHeaders || {}),
    });
    res.end(body);
  } catch {
    try {
      res.destroy();
    } catch {}
  }
}

function parseQueryParams(rawUrl) {
  const qIndex = typeof rawUrl === 'string' ? rawUrl.indexOf('?') : -1;
  if (qIndex === -1) return new URLSearchParams();
  try {
    return new URLSearchParams(rawUrl.slice(qIndex + 1));
  } catch {
    return new URLSearchParams();
  }
}

function parseOptionalBoolParam(val) {
  if (val === null || val === undefined || val === '') return null;
  const s = String(val).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes') return true;
  if (s === '0' || s === 'false' || s === 'no') return false;
  return null;
}

function extractAdminToken(req) {
  const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+([A-Za-z0-9_-]{16,256})$/i);
    if (m) return m[1];
  }
  const params = parseQueryParams(req.url || '');
  const qToken = (params.get('token') || '').trim();
  if (qToken && ADMIN_TOKEN_RE.test(qToken)) return qToken;
  return '';
}

function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
      chunks.length = 0;
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('请求体过大');
        err.statusCode = 413;
        fail(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      const raw = total === 0 ? '' : Buffer.concat(chunks).toString('utf8');
      cleanup();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        const err = new Error('无效的 JSON 请求体');
        err.statusCode = 400;
        reject(err);
      }
    };

    const onError = (err) => fail(err);

    const onAborted = () => {
      const err = new Error('客户端中断请求');
      err.statusCode = 400;
      err.code = 'ECONNRESET';
      fail(err);
    };

    const onClose = () => {
      if (!settled && !req.complete) {
        const err = new Error('客户端连接提前关闭');
        err.statusCode = 400;
        err.code = 'ECONNRESET';
        fail(err);
      }
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

function stripCleanText(raw, maxLen = 200) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLen);
}

function createIpRateLimiter({ capacity, windowMs }) {
  const buckets = new Map();
  const refillPerMs = capacity / windowMs;

  return function consume(ip, now = Date.now()) {
    if (isLoopbackRateExempt(ip)) {
      return { allowed: true, retryAfterSec: 0 };
    }
    let entry = buckets.get(ip);
    if (!entry) {
      if (buckets.size >= MAX_RATE_BUCKETS) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      entry = { tokens: capacity - 1, lastMs: now };
      buckets.set(ip, entry);
      return { allowed: true, retryAfterSec: 0 };
    }
    const elapsed = Math.max(0, now - entry.lastMs);
    entry.tokens = Math.min(capacity, entry.tokens + elapsed * refillPerMs);
    entry.lastMs = now;
    if (entry.tokens < 1) {
      const neededMs = Math.ceil((1 - entry.tokens) / refillPerMs);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(neededMs / 1000)) };
    }
    entry.tokens -= 1;
    return { allowed: true, retryAfterSec: 0 };
  };
}

function normalizeStringArray(raw, { lower = false, maxItems = 256, maxLen = 128 } = {}) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    list = raw.split(/[\r\n,;，；\s]+/);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length && out.length < maxItems; i++) {
    let val = String(list[i] ?? '').trim();
    if (!val) continue;
    if (lower) val = val.toLowerCase();
    val = val.slice(0, maxLen);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function formatUtcStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function normalizeUploadMime(rawHeader) {
  if (typeof rawHeader !== 'string') return '';
  return rawHeader.split(';')[0].trim().toLowerCase();
}

export function createAdminService({
  store,
  authService = null,
  moderator = null,
  getMultiplayer = null,
  getRedPacketApi = null,
  dataDir,
  projectRoot = process.cwd(),
  buildVersion: initialBuildVersion = 'dev',
  getBuildVersion: getBuildVersionFn = null,
}) {
  if (!store) {
    throw new Error('createAdminService requires store');
  }

  const resolvedDataDir = path.resolve(dataDir);
  const resolvedProjectRoot = path.resolve(projectRoot);
  const uploadsDir = path.join(resolvedDataDir, 'uploads');
  const localBackupDir = path.join(resolvedDataDir, 'backups');
  const backupScriptPath = path.join(resolvedProjectRoot, 'deploy', 'backup-db.sh');

  const loginRateLimit = createIpRateLimiter({
    capacity: ADMIN_LOGIN_RATE_CAPACITY,
    windowMs: ADMIN_LOGIN_RATE_WINDOW_MS,
  });
  const loginAccountRateLimit = createIpRateLimiter({
    capacity: ADMIN_LOGIN_ACCOUNT_RATE_CAPACITY,
    windowMs: ADMIN_LOGIN_RATE_WINDOW_MS,
  });

  let closed = false;
  let backupInProgress = false;
  let activeAdminAuthOps = 0;

  function invalidatePublicCaches(scope = 'all') {
    try {
      authService?.invalidatePublicCaches?.(scope);
    } catch {}
  }

  function mp() {
    return typeof getMultiplayer === 'function' ? getMultiplayer() : null;
  }

  function rpApi() {
    return typeof getRedPacketApi === 'function' ? getRedPacketApi() : null;
  }

  function resolveBuildVersion() {
    if (typeof getBuildVersionFn === 'function') {
      try {
        const v = getBuildVersionFn();
        if (typeof v === 'string' && v.trim()) return v.trim();
      } catch {}
    }
    return typeof initialBuildVersion === 'string' && initialBuildVersion.trim()
      ? initialBuildVersion.trim()
      : 'dev';
  }

  function audit(admin, req, {
    module,
    action,
    targetType = '',
    targetId = '',
    summary = '',
    before = null,
    after = null,
  }) {
    try {
      store.writeAuditLog({
        adminId: admin?.id || 'system',
        adminUsername: admin?.username || 'system',
        adminRole: admin?.role || 'system',
        module,
        action,
        targetType,
        targetId: String(targetId || ''),
        summary,
        before,
        after,
        ip: req ? getClientIp(req) : '',
      });
    } catch (err) {
      console.warn('[AdminService] writeAuditLog error:', err?.message || err);
    }
  }

  function requireAdmin(req, res, requiredPerm = null) {
    const token = extractAdminToken(req);
    if (!token) {
      sendJson(res, 401, { ok: false, code: 'admin_auth_required', error: '请先登录运营后台' });
      return null;
    }
    const resolved = store.getAdminSession(token);
    if (!resolved || !resolved.admin) {
      sendJson(res, 401, { ok: false, code: 'admin_session_invalid', error: '管理员会话无效或已过期，请重新登录' });
      return null;
    }
    const { admin, session } = resolved;
    const reqPath = String(req?.url || '').split('?')[0].replace(/\/+$/, '');
    if (
      admin.mustChangePassword &&
      reqPath !== '/api/admin/auth/me' &&
      reqPath !== '/api/admin/auth/logout' &&
      reqPath !== '/api/admin/auth/change-password'
    ) {
      sendJson(res, 403, {
        ok: false,
        code: 'must_change_password',
        error: '首次登录必须先修改默认管理员密码后才能继续操作',
      });
      return null;
    }
    if (requiredPerm && !hasAnyPermission(admin.role, requiredPerm)) {
      sendJson(res, 403, {
        ok: false,
        code: 'forbidden',
        error: `当前角色（${admin.role}）无权执行该操作`,
      });
      return null;
    }
    return { admin, session, token };
  }

  async function requireHighRiskConfirm(admin, body, res) {
    const phrase = typeof body?.confirmPhrase === 'string' ? body.confirmPhrase.trim() : '';
    if (phrase === 'CONFIRM') {
      return true;
    }
    const pwd = typeof body?.confirmPassword === 'string' ? body.confirmPassword : '';
    if (pwd) {
      const fullAdmin = store.getAdminById(admin.id);
      if (fullAdmin && (await verifyAdminPassword(pwd, fullAdmin.passwordSalt, fullAdmin.passwordHash))) {
        return true;
      }
    }
    sendJson(res, 400, {
      ok: false,
      code: 'confirm_required',
      requiredPhrase: 'CONFIRM',
      error: '高危操作需要二次确认（请输入 CONFIRM 或当前管理员密码）',
    });
    return false;
  }

  function syncModerationWordsHot() {
    const enabledRows = store.getEnabledModerationWords();
    if (moderator) {
      try {
        moderator.setDynamicWords?.(enabledRows);
      } catch (err) {
        console.warn('[AdminService] moderator.setDynamicWords error:', err?.message || err);
      }
      try {
        moderator.syncWordsToFile?.(enabledRows);
      } catch (err) {
        console.warn('[AdminService] moderator.syncWordsToFile error:', err?.message || err);
      }
    }
    return moderator?.getRuleSummary?.() || null;
  }

  // =========================================================================
  // 维护倒计时定时调度器（到期自动开启停服维护 + 全员存档优雅踢人）
  // =========================================================================
  function tickMaintenanceCountdown() {
    if (closed) return;
    try {
      const maint = store.getOpsConfig('maintenance');
      if (!maint) return;
      const endsAt = Number(maint.countdownEndsAtMs) || 0;
      const kickedAt = Number(maint.kickTriggeredAtMs) || 0;
      const now = Date.now();
      if (endsAt > 0 && now >= endsAt && (kickedAt === 0 || kickedAt < endsAt)) {
        const nextMaint = {
          ...maint,
          enabled: true,
          countdownEndsAtMs: 0,
          kickTriggeredAtMs: now,
        };
        const saved = store.setOpsConfig('maintenance', nextMaint, 'system:countdown');
        invalidatePublicCaches('bootstrap');
        const multi = mp();
        multi?.setMaintenanceState?.(saved.value);
        const kickRes = multi?.kickAllForMaintenance?.({
          whitelistUserIds: saved.value.whitelistUserIds || [],
          whitelistUsernames: saved.value.whitelistUsernames || [],
          whitelistIps: saved.value.whitelistIps || [],
          title: saved.value.title,
          message: saved.value.message,
          etaText: saved.value.etaText,
        }) || { kickedCount: 0, sparedCount: 0 };

        store.writeAuditLog({
          adminId: 'system',
          adminUsername: 'system:countdown',
          adminRole: 'super_admin',
          module: 'ops',
          action: 'maintenance_countdown_triggered',
          targetType: 'ops_config',
          targetId: 'maintenance',
          summary: `维护倒计时到期，自动开启停服维护并优雅请离 ${kickRes.kickedCount} 名玩家（白名单保留 ${kickRes.sparedCount} 人）`,
          before: maint,
          after: { ...saved.value, ...kickRes },
          ip: '127.0.0.1',
        });
      }
    } catch (err) {
      if (!closed) {
        console.warn('[AdminService] maintenance countdown tick error:', err?.message || err);
      }
    }
  }

  const countdownTimer = setInterval(tickMaintenanceCountdown, 2000);
  countdownTimer.unref?.();

  // =========================================================================
  // 备份列表 & 异步备份执行器
  // =========================================================================
  async function scanBackupDir(dirPath, locationLabel) {
    try {
      const names = await fs.readdir(dirPath);
      const out = [];
      for (const name of names) {
        if (!/^liuzhou-.*\.db(?:\.gz)?$/i.test(name)) continue;
        const full = path.join(dirPath, name);
        try {
          const st = await fs.stat(full);
          if (!st.isFile()) continue;
          out.push({
            filename: name,
            file: name,
            path: full,
            sizeBytes: st.size,
            createdAt: Math.round(st.mtimeMs),
            location: locationLabel,
          });
        } catch {}
      }
      return out;
    } catch {
      return [];
    }
  }

  async function listBackupFiles() {
    const [sysFiles, localFiles] = await Promise.all([
      scanBackupDir(SYSTEM_BACKUP_DIR, 'system'),
      scanBackupDir(localBackupDir, 'local'),
    ]);
    return [...sysFiles, ...localFiles]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20);
  }

  async function runAsyncDatabaseBackup() {
    const dbPath = store.dbPath;
    if (!dbPath) {
      throw new Error('数据库路径未配置');
    }

    let canUseSystemScript = false;
    try {
      await fs.access(backupScriptPath, fsConstants.R_OK);
      await fs.access(SYSTEM_BACKUP_DIR, fsConstants.W_OK);
      canUseSystemScript = true;
    } catch {
      canUseSystemScript = false;
    }

    if (canUseSystemScript) {
      await execFileAsync('bash', [backupScriptPath], {
        env: {
          ...process.env,
          DB_PATH: dbPath,
          BACKUP_DIR: SYSTEM_BACKUP_DIR,
        },
        timeout: 60000,
      });
      const files = await scanBackupDir(SYSTEM_BACKUP_DIR, 'system');
      files.sort((a, b) => b.createdAt - a.createdAt);
      const newest = files[0];
      if (newest) {
        return newest;
      }
    }

    await fs.mkdir(localBackupDir, { recursive: true });
    const stamp = formatUtcStamp(new Date());
    const filename = `liuzhou-${stamp}.db`;
    const tmpPath = path.join(localBackupDir, `${filename}.tmp`);
    const outPath = path.join(localBackupDir, filename);

    let backupMethod = 'sqlite3_backup';
    try {
      const escapedTmp = tmpPath.replace(/'/g, "''");
      await execFileAsync('sqlite3', [dbPath, '.timeout 10000', `.backup '${escapedTmp}'`], {
        timeout: 60000,
      });
      await fs.rename(tmpPath, outPath);
    } catch (err) {
      try {
        await fs.unlink(tmpPath);
      } catch {}
      // 若系统未安装 sqlite3 CLI 或执行失败，改用 SQLite 在线事务级 VACUUM INTO，避免 WAL 模式下 fs.copyFile 产生损坏备份
      store.backupDatabaseToFile(tmpPath);
      await fs.rename(tmpPath, outPath);
      backupMethod = 'sqlite_vacuum_into';
    }

    const st = await fs.stat(outPath);
    return {
      filename,
      file: filename,
      path: outPath,
      sizeBytes: st.size,
      createdAt: Math.round(st.mtimeMs),
      location: 'local',
      method: backupMethod,
    };
  }

  // =========================================================================
  // 媒体上传处理（二进制流式 / JSON base64 回退，严格 25MB 上限）
  // =========================================================================
  async function handleMediaUpload(req, res, admin) {
    await fs.mkdir(uploadsDir, { recursive: true });
    const contentType = normalizeUploadMime(req.headers['content-type'] || '');
    const rawHeaderName = req.headers['x-file-name'] || req.headers['x-filename'] || '';
    let originalName = '';
    try {
      originalName = decodeURIComponent(String(rawHeaderName || '')).slice(0, 120);
    } catch {
      originalName = String(rawHeaderName || '').slice(0, 120);
    }

    // 分支 1：JSON Base64 回退
    if (contentType === 'application/json') {
      const body = await readJsonBody(req, Math.ceil(MAX_UPLOAD_BYTES * 1.4));
      let mime = normalizeUploadMime(body.mime || body.contentType || '');
      let b64 = typeof body.base64 === 'string' ? body.base64.trim() : '';
      if (!b64 && typeof body.dataUrl === 'string') {
        const m = /^data:([^;]+);base64,(.+)$/i.exec(body.dataUrl.trim());
        if (m) {
          mime = normalizeUploadMime(m[1]);
          b64 = m[2].trim();
        }
      }
      const ext = UPLOAD_MIME_TO_EXT[mime];
      if (!ext) {
        return sendJson(res, 400, {
          ok: false,
          error: '不支持的媒体类型（仅允许 PNG/JPEG/WebP/GIF 图片或 MP4/WebM 视频）',
        });
      }
      if (!b64) {
        return sendJson(res, 400, { ok: false, error: '缺少文件内容' });
      }
      const buf = Buffer.from(b64, 'base64');
      if (buf.byteLength === 0) {
        return sendJson(res, 400, { ok: false, error: '上传文件为空' });
      }
      if (buf.byteLength > MAX_UPLOAD_BYTES) {
        return sendJson(res, 413, { ok: false, error: '文件体积超出 25MB 上限' });
      }
      const filename = `${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}${ext}`;
      const finalPath = path.join(uploadsDir, filename);
      await fs.writeFile(finalPath, buf);
      const url = `/media/uploads/${filename}`;
      audit(admin, req, {
        module: 'o2o',
        action: 'media_upload',
        targetType: 'media',
        targetId: filename,
        summary: `上传媒体文件 ${filename} (${mime}, ${buf.byteLength}B)`,
        after: { url, filename, mime, size: buf.byteLength },
      });
      return sendJson(res, 200, {
        ok: true,
        url,
        filename,
        originalName: originalName || stripCleanText(body.filename || '', 120) || filename,
        mime,
        size: buf.byteLength,
      });
    }

    // 分支 2：原始二进制流式写入
    const ext = UPLOAD_MIME_TO_EXT[contentType];
    if (!ext) {
      return sendJson(res, 400, {
        ok: false,
        error: '不支持的 Content-Type（仅允许 image/png, image/jpeg, image/webp, image/gif, video/mp4, video/webm 或 application/json）',
      });
    }

    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
      return sendJson(res, 413, { ok: false, error: '文件体积超出 25MB 上限' });
    }

    const filename = `${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}${ext}`;
    const tmpPath = path.join(uploadsDir, `.tmp-${filename}`);
    const finalPath = path.join(uploadsDir, filename);

    let totalBytes = 0;
    try {
      await new Promise((resolve, reject) => {
        const ws = createWriteStream(tmpPath, { flags: 'wx' });
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          try {
            ws.destroy();
          } catch {}
          reject(err);
        };

        ws.on('error', fail);
        ws.on('finish', () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        req.on('data', (chunk) => {
          if (settled) return;
          totalBytes += chunk.length;
          if (totalBytes > MAX_UPLOAD_BYTES) {
            const err = new Error('文件体积超出 25MB 上限');
            err.statusCode = 413;
            req.pause();
            fail(err);
            req.resume();
            return;
          }
          if (!ws.write(chunk)) {
            req.pause();
            ws.once('drain', () => {
              if (!settled) req.resume();
            });
          }
        });

        req.on('end', () => {
          if (!settled) ws.end();
        });
        req.on('error', fail);
        req.on('aborted', () => {
          const err = new Error('客户端中断上传');
          err.statusCode = 400;
          fail(err);
        });
        req.on('close', () => {
          if (!settled && !req.complete) {
            const err = new Error('客户端连接提前关闭');
            err.statusCode = 400;
            fail(err);
          }
        });
      });

      if (totalBytes === 0) {
        await fs.unlink(tmpPath).catch(() => {});
        return sendJson(res, 400, { ok: false, error: '上传文件为空' });
      }

      await fs.rename(tmpPath, finalPath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }

    const url = `/media/uploads/${filename}`;
    audit(admin, req, {
      module: 'o2o',
      action: 'media_upload',
      targetType: 'media',
      targetId: filename,
      summary: `流式上传媒体文件 ${filename} (${contentType}, ${totalBytes}B)`,
      after: { url, filename, mime: contentType, size: totalBytes },
    });

    return sendJson(res, 200, {
      ok: true,
      url,
      filename,
      originalName: originalName || filename,
      mime: contentType,
      size: totalBytes,
    });
  }

  // =========================================================================
  // 主路由分发器
  // =========================================================================
  async function handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];
    const params = parseQueryParams(rawUrl);

    if (method === 'OPTIONS') {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        res.writeHead(204, {
          Allow: 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        });
        res.end();
      }
      return;
    }

    try {
      // =====================================================================
      // 1. Admin Auth & Users & Audit
      // =====================================================================
      if (pathname === '/api/admin/auth/login' && method === 'POST') {
        const ip = getClientIp(req);
        const rate = loginRateLimit(ip);
        if (!rate.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: '登录尝试过于频繁，请稍后再试' },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
        }
        const body = await readJsonBody(req, 64 * 1024);
        const username = typeof body.username === 'string' ? body.username.trim() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (!username || !password) {
          return sendJson(res, 401, { ok: false, error: '请输入管理员账号与密码' });
        }
        const acctRate = loginAccountRateLimit(`${ip}|${username.toLowerCase()}`);
        if (!acctRate.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: '该管理员账号登录尝试过于频繁，请稍后再试' },
            { 'Retry-After': String(acctRate.retryAfterSec) }
          );
        }
        if (activeAdminAuthOps >= MAX_CONCURRENT_ADMIN_AUTH_OPS) {
          return sendJson(res, 503, { ok: false, error: '登录服务繁忙，请稍后再试' });
        }
        activeAdminAuthOps++;
        let adminRow = null;
        let pwdValid = false;
        try {
          await store.ensureAdminBootstrapped?.();
          adminRow = store.getAdminByUsername(username);
          if (adminRow && !adminRow.disabled) {
            pwdValid = await verifyAdminPassword(password, adminRow.passwordSalt, adminRow.passwordHash);
          }
        } finally {
          activeAdminAuthOps = Math.max(0, activeAdminAuthOps - 1);
        }
        if (!adminRow || adminRow.disabled || !pwdValid) {
          return sendJson(res, 401, { ok: false, error: '管理员账号或密码错误，或账号已停用' });
        }
        const sess = store.createAdminSession(adminRow.id, {
          ip,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
        });
        const refreshed = store.getAdminById(adminRow.id) || adminRow;
        const pubAdmin = formatPublicAdmin(refreshed);
        audit(pubAdmin, req, {
          module: 'auth',
          action: 'admin_login',
          targetType: 'admin_user',
          targetId: pubAdmin.id,
          summary: `管理员 ${pubAdmin.username} 登录后台`,
        });
        return sendJson(res, 200, {
          ok: true,
          token: sess.token,
          expiresAt: sess.expiresAt,
          admin: pubAdmin,
        });
      }

      if (pathname === '/api/admin/auth/logout' && method === 'POST') {
        const token = extractAdminToken(req);
        if (token) {
          const resolved = store.getAdminSession(token);
          if (resolved?.admin) {
            audit(resolved.admin, req, {
              module: 'auth',
              action: 'admin_logout',
              targetType: 'admin_user',
              targetId: resolved.admin.id,
              summary: `管理员 ${resolved.admin.username} 退出后台`,
            });
          }
          store.deleteAdminSession(token);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/admin/auth/me' && method === 'GET') {
        const authCtx = requireAdmin(req, res);
        if (!authCtx) return;
        return sendJson(res, 200, {
          ok: true,
          admin: formatPublicAdmin(authCtx.admin),
          roles: ADMIN_ROLES,
        });
      }

      if (pathname === '/api/admin/auth/change-password' && method === 'POST') {
        const authCtx = requireAdmin(req, res);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
        if (!currentPassword || !newPassword) {
          return sendJson(res, 400, { ok: false, error: '请输入当前密码和新密码' });
        }
        if (newPassword.length < 6 || newPassword.length > 128) {
          return sendJson(res, 400, { ok: false, error: '新密码长度需在 6–128 位之间' });
        }
        const fullAdmin = store.getAdminById(authCtx.admin.id);
        if (!fullAdmin || !(await verifyAdminPassword(currentPassword, fullAdmin.passwordSalt, fullAdmin.passwordHash))) {
          return sendJson(res, 400, { ok: false, error: '当前密码验证失败' });
        }
        const updated = await store.updateAdminUser(authCtx.admin.id, {
          password: newPassword,
          mustChangePassword: false,
          revokeSessions: false,
        });
        if (!updated.ok) {
          return sendJson(res, updated.status || 400, { ok: false, error: updated.error || '修改密码失败' });
        }
        const pubAdmin = formatPublicAdmin(updated.admin);
        audit(pubAdmin, req, {
          module: 'auth',
          action: 'change_password',
          targetType: 'admin_user',
          targetId: pubAdmin.id,
          summary: `管理员 ${pubAdmin.username} 修改了自己的登录密码`,
        });
        return sendJson(res, 200, { ok: true, admin: pubAdmin });
      }

      if (pathname === '/api/admin/users' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'super_admin');
        if (!authCtx) return;
        await store.ensureAdminBootstrapped?.();
        const items = store.listAdminUsers().map(formatPublicAdmin);
        return sendJson(res, 200, { ok: true, items, roles: ADMIN_ROLES });
      }

      if (pathname === '/api/admin/users' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'super_admin');
        if (!authCtx) return;
        await store.ensureAdminBootstrapped?.();
        const body = await readJsonBody(req, 64 * 1024);
        const result = await store.createAdminUser({
          username: body.username,
          displayName: body.displayName,
          role: body.role,
          password: body.password,
          mustChangePassword: body.mustChangePassword !== undefined ? Boolean(body.mustChangePassword) : true,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '创建管理员失败' });
        }
        const pubAdmin = formatPublicAdmin(result.admin);
        audit(authCtx.admin, req, {
          module: 'security',
          action: 'admin_user_create',
          targetType: 'admin_user',
          targetId: pubAdmin.id,
          summary: `创建管理员账号 ${pubAdmin.username} (${pubAdmin.role})`,
          after: pubAdmin,
        });
        return sendJson(res, 200, { ok: true, admin: pubAdmin });
      }

      const adminUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
      if (adminUserMatch && (method === 'PATCH' || method === 'PUT')) {
        const authCtx = requireAdmin(req, res, 'super_admin');
        if (!authCtx) return;
        const targetId = decodeURIComponent(adminUserMatch[1]);
        const body = await readJsonBody(req, 64 * 1024);
        const isSecuritySensitive =
          body.role !== undefined ||
          body.disabled !== undefined ||
          (typeof body.password === 'string' && body.password.length > 0);
        if (isSecuritySensitive && !(await requireHighRiskConfirm(authCtx.admin, body, res))) {
          return;
        }
        const beforeRaw = store.getAdminById(targetId);
        const beforePub = formatPublicAdmin(beforeRaw);
        const result = await store.updateAdminUser(targetId, {
          displayName: body.displayName,
          role: body.role,
          disabled: body.disabled,
          password: body.password,
          mustChangePassword: body.mustChangePassword,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '更新管理员失败' });
        }
        const afterPub = formatPublicAdmin(result.admin);
        audit(authCtx.admin, req, {
          module: 'security',
          action: 'admin_user_update',
          targetType: 'admin_user',
          targetId,
          summary: `更新管理员 ${afterPub.username}（角色=${afterPub.role}, 停用=${afterPub.disabled}${body.password ? ', 已重置密码' : ''}）`,
          before: beforePub,
          after: afterPub,
        });
        return sendJson(res, 200, { ok: true, admin: afterPub });
      }

      if (pathname === '/api/admin/audit-logs' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'audit_read');
        if (!authCtx) return;
        const result = store.listAuditLogs({
          module: params.get('module') || '',
          action: params.get('action') || '',
          adminUsername: params.get('adminUsername') || '',
          search: params.get('search') || '',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // =====================================================================
      // 2. Dashboard, Live Map, Backups & Client Errors
      // =====================================================================
      if (pathname === '/api/admin/dashboard' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'dashboard');
        if (!authCtx) return;
        const days = Math.max(1, Math.min(90, Math.floor(Number(params.get('days') || 14))));
        const metrics = store.getDashboardMetrics(days);
        const multi = mp();
        const mem = process.memoryUsage();
        const live = multi?.getLiveMetrics?.() || {
          onlineTotal: 0,
          onlineAuth: 0,
          onlineGuests: 0,
          wsMessagesPerSec: 0,
          eventLoopLagMs: 0,
          heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
          rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
          uptimeSec: Math.round(process.uptime()),
          worldChatLocked: store.getMeta('world_chat_locked') === '1',
          rushPlayers: 0,
          streetGameTables: 0,
          maintenanceEnabled: Boolean(store.getOpsConfig('maintenance')?.enabled),
        };
        const dbStats = store.getStats();
        const openReportsCount = store.listPlayerReports({ status: 'open', limit: 1, offset: 0 }).total;
        const unresolvedErrorsCount = store.listClientErrors({ resolved: false, limit: 1, offset: 0 }).total;
        const ruleSummary = moderator?.getRuleSummary?.() || null;
        const backups = await listBackupFiles();
        return sendJson(res, 200, {
          ok: true,
          metrics,
          live,
          dbStats,
          openReportsCount,
          unresolvedErrorsCount,
          ruleSummary,
          buildVersion: resolveBuildVersion(),
          backups,
        });
      }

      if (pathname === '/api/admin/map/players' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['dashboard', 'players', 'moderation', 'ops', 'o2o']);
        if (!authCtx) return;
        const players = mp()?.getAdminMapPlayers?.() || [];
        return sendJson(res, 200, {
          ok: true,
          count: players.length,
          players,
        });
      }

      if (pathname === '/api/admin/system/backup' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'system_backup');
        if (!authCtx) return;
        if (backupInProgress) {
          return sendJson(res, 409, { ok: false, error: '当前已有备份任务正在执行，请稍后再试' });
        }
        backupInProgress = true;
        try {
          const result = await runAsyncDatabaseBackup();
          const backups = await listBackupFiles();
          audit(authCtx.admin, req, {
            module: 'system',
            action: 'database_backup',
            targetType: 'backup',
            targetId: result.file,
            summary: `手动触发数据库备份 ${result.file} (${result.sizeBytes}B)`,
            after: result,
          });
          return sendJson(res, 200, {
            ok: true,
            file: result.file,
            path: result.path,
            sizeBytes: result.sizeBytes,
            createdAt: result.createdAt,
            location: result.location,
            backups,
          });
        } finally {
          backupInProgress = false;
        }
      }

      if (pathname === '/api/admin/errors' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['errors', 'dashboard']);
        if (!authCtx) return;
        const resolvedParam = parseOptionalBoolParam(params.get('resolved'));
        const result = store.listClientErrors({
          resolved: resolvedParam,
          search: params.get('search') || '',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      const errorSigMatch = /^\/api\/admin\/errors\/([^/]+)$/.exec(pathname);
      if (errorSigMatch && (method === 'PATCH' || method === 'PUT')) {
        const authCtx = requireAdmin(req, res, 'errors');
        if (!authCtx) return;
        const signature = decodeURIComponent(errorSigMatch[1]);
        const body = await readJsonBody(req, 32 * 1024);
        const resolvedFlag = body.resolved !== undefined ? Boolean(body.resolved) : true;
        const result = store.setClientErrorResolved(signature, resolvedFlag);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '更新报错状态失败' });
        }
        audit(authCtx.admin, req, {
          module: 'errors',
          action: resolvedFlag ? 'error_resolve' : 'error_reopen',
          targetType: 'client_error',
          targetId: signature,
          summary: `${resolvedFlag ? '标记已解决' : '重新打开'}客户端错误 ${signature}`,
          after: result,
        });
        return sendJson(res, 200, result);
      }

      // =====================================================================
      // 3. Ops & Release Control (Maintenance, Version, Flags, Reg, Ann, Mail)
      // =====================================================================
      if (pathname === '/api/admin/ops/config' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['ops', 'players', 'invites', 'world', 'economy', 'dashboard']);
        if (!authCtx) return;
        const config = store.getAllOpsConfig();
        return sendJson(res, 200, {
          ok: true,
          config,
          worldEnv: mp()?.getWorldEnv?.() || null,
          buildVersion: resolveBuildVersion(),
        });
      }

      if (pathname === '/api/admin/ops/maintenance' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'ops');
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        const prev = store.getOpsConfig('maintenance') || {};
        const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(prev.enabled);

        if (nextEnabled && !prev.enabled && !(await requireHighRiskConfirm(authCtx.admin, body, res))) {
          return;
        }

        const now = Date.now();
        const patch = {
          enabled: nextEnabled,
        };
        if (body.title !== undefined) patch.title = stripCleanText(String(body.title), 120);
        if (body.message !== undefined) patch.message = stripCleanText(String(body.message), 500);
        if (body.etaText !== undefined) patch.etaText = stripCleanText(String(body.etaText), 120);
        if (body.whitelistUserIds !== undefined) {
          patch.whitelistUserIds = normalizeStringArray(body.whitelistUserIds);
        }
        if (body.whitelistUsernames !== undefined) {
          patch.whitelistUsernames = normalizeStringArray(body.whitelistUsernames, { lower: true });
        }
        if (body.whitelistIps !== undefined) {
          patch.whitelistIps = normalizeStringArray(body.whitelistIps);
        }

        if (body.countdownMinutes !== undefined && body.countdownMinutes !== null && body.countdownMinutes !== '') {
          const mins = Number(body.countdownMinutes);
          if (Number.isFinite(mins) && mins > 0) {
            patch.scheduledAtMs = now;
            patch.countdownEndsAtMs = now + Math.min(180, mins) * 60 * 1000;
            patch.kickTriggeredAtMs = 0;
          } else {
            patch.scheduledAtMs = 0;
            patch.countdownEndsAtMs = 0;
          }
        } else if (body.countdownEndsAtMs !== undefined) {
          const endsAt = Math.max(0, Math.floor(Number(body.countdownEndsAtMs) || 0));
          patch.countdownEndsAtMs = endsAt;
          if (endsAt > now) {
            patch.scheduledAtMs = now;
            patch.kickTriggeredAtMs = 0;
          } else if (endsAt === 0) {
            patch.scheduledAtMs = 0;
          }
        }
        if (!nextEnabled) {
          patch.kickTriggeredAtMs = 0;
        }

        const saved = store.setOpsConfig('maintenance', patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        mp()?.setMaintenanceState?.(saved.value);

        audit(authCtx.admin, req, {
          module: 'ops',
          action: nextEnabled ? 'maintenance_enable' : 'maintenance_update',
          targetType: 'ops_config',
          targetId: 'maintenance',
          summary: `更新停服维护配置（enabled=${saved.value.enabled}, countdownEndsAtMs=${saved.value.countdownEndsAtMs}）`,
          before: prev,
          after: saved.value,
        });

        return sendJson(res, 200, { ok: true, maintenance: saved.value });
      }

      if (pathname === '/api/admin/ops/maintenance/kick-all' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'ops');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        if (!(await requireHighRiskConfirm(authCtx.admin, body, res))) {
          return;
        }
        const prev = store.getOpsConfig('maintenance') || {};
        const now = Date.now();
        const saved = store.setOpsConfig('maintenance', {
          ...prev,
          enabled: true,
          countdownEndsAtMs: 0,
          kickTriggeredAtMs: now,
        }, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        const multi = mp();
        multi?.setMaintenanceState?.(saved.value);
        const kickRes = multi?.kickAllForMaintenance?.({
          whitelistUserIds: saved.value.whitelistUserIds || [],
          whitelistUsernames: saved.value.whitelistUsernames || [],
          whitelistIps: saved.value.whitelistIps || [],
          title: saved.value.title,
          message: saved.value.message,
          etaText: saved.value.etaText,
        }) || { kickedCount: 0, sparedCount: 0 };

        audit(authCtx.admin, req, {
          module: 'ops',
          action: 'maintenance_kick_all',
          targetType: 'ops_config',
          targetId: 'maintenance',
          summary: `执行全服优雅存档踢人（踢出 ${kickRes.kickedCount} 人，白名单保留 ${kickRes.sparedCount} 人）`,
          before: prev,
          after: { ...saved.value, ...kickRes },
        });

        return sendJson(res, 200, {
          ok: true,
          kickedCount: kickRes.kickedCount,
          sparedCount: kickRes.sparedCount,
          maintenance: saved.value,
        });
      }

      if (pathname === '/api/admin/ops/version' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'ops');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const prev = store.getOpsConfig('version') || {};
        const patch = {};
        if (body.latestVersion !== undefined) patch.latestVersion = stripCleanText(String(body.latestVersion), 64);
        if (body.minVersion !== undefined) patch.minVersion = stripCleanText(String(body.minVersion), 64);
        if (body.message !== undefined) patch.message = stripCleanText(String(body.message), 300);
        if (body.forceRefresh !== undefined) patch.forceRefresh = Boolean(body.forceRefresh);
        const saved = store.setOpsConfig('version', patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        mp()?.setVersionConfig?.(saved.value);
        audit(authCtx.admin, req, {
          module: 'ops',
          action: 'version_update',
          targetType: 'ops_config',
          targetId: 'version',
          summary: `更新版本提醒配置（latest=${saved.value.latestVersion || '-'}, force=${saved.value.forceRefresh}）`,
          before: prev,
          after: saved.value,
        });
        return sendJson(res, 200, { ok: true, version: saved.value });
      }

      if (pathname === '/api/admin/ops/sponsor' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'ops');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const prev = store.getOpsConfig('sponsor') || {};
        const sanitizeQrUrl = (raw) => {
          const s = typeof raw === 'string' ? raw.trim().slice(0, 512) : '';
          if (!s) return '';
          if (s.startsWith('/media/uploads/') || s.startsWith('/public/') || /^https?:\/\//i.test(s)) {
            return s;
          }
          return '';
        };
        const patch = {};
        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        if (body.badge !== undefined) patch.badge = stripCleanText(String(body.badge), 40);
        if (body.ctaLabel !== undefined) patch.ctaLabel = stripCleanText(String(body.ctaLabel), 24);
        if (body.ctaOpenLabel !== undefined) patch.ctaOpenLabel = stripCleanText(String(body.ctaOpenLabel), 24);
        if (body.message !== undefined) patch.message = stripCleanText(String(body.message), 360);
        if (body.promiseText !== undefined) patch.promiseText = stripCleanText(String(body.promiseText), 120);
        if (body.footnote !== undefined) patch.footnote = stripCleanText(String(body.footnote), 200);
        if (body.wechatQrUrl !== undefined) patch.wechatQrUrl = sanitizeQrUrl(body.wechatQrUrl);
        if (body.wechatHint !== undefined) patch.wechatHint = stripCleanText(String(body.wechatHint), 60);
        if (body.alipayQrUrl !== undefined) patch.alipayQrUrl = sanitizeQrUrl(body.alipayQrUrl);
        if (body.alipayHint !== undefined) patch.alipayHint = stripCleanText(String(body.alipayHint), 60);
        const saved = store.setOpsConfig('sponsor', patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        mp()?.setSponsorConfig?.(saved.value);
        audit(authCtx.admin, req, {
          module: 'ops',
          action: 'sponsor_update',
          targetType: 'ops_config',
          targetId: 'sponsor',
          summary: `更新自愿赞助配置（enabled=${saved.value.enabled}, wechat=${saved.value.wechatQrUrl ? '有' : '无'}, alipay=${saved.value.alipayQrUrl ? '有' : '无'}）`,
          before: prev,
          after: saved.value,
        });
        return sendJson(res, 200, { ok: true, sponsor: saved.value });
      }

      if (pathname === '/api/admin/ops/feature-flags' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'ops');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const incomingFlags = body.flags && typeof body.flags === 'object' ? body.flags : body;
        const prev = store.getOpsConfig('feature_flags') || {};
        const cleanPatch = {};
        for (const [k, v] of Object.entries(incomingFlags)) {
          if (k === 'confirmPhrase' || k === 'confirmPassword') continue;
          if (typeof k === 'string' && /^[a-z0-9_]{1,48}$/i.test(k)) {
            if (k === 'o2oVisibilityVersion') continue;
            if (k === 'o2o_coupons' && typeof v !== 'boolean') {
              return sendJson(res, 400, { ok: false, error: '商户展示开关必须为布尔值' });
            }
            cleanPatch[k] = Boolean(v);
          }
        }
        const saved = store.setOpsConfig('feature_flags', cleanPatch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        mp()?.setFeatureFlags?.(saved.value);
        audit(authCtx.admin, req, {
          module: 'ops',
          action: 'feature_flags_update',
          targetType: 'ops_config',
          targetId: 'feature_flags',
          summary: `更新玩法开关配置（变更 ${Object.keys(cleanPatch).length} 项）`,
          before: prev,
          after: saved.value,
        });
        return sendJson(res, 200, { ok: true, flags: saved.value, featureFlags: saved.value });
      }

      if (pathname === '/api/admin/ops/registration' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, ['ops', 'invites']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const prev = store.getOpsConfig('registration') || {};
        const patch = {};
        if (body.mode === 'invite' || body.mode === 'open') patch.mode = body.mode;
        if (body.closed !== undefined) patch.closed = Boolean(body.closed);
        if (body.notice !== undefined) patch.notice = stripCleanText(String(body.notice), 300);
        const saved = store.setOpsConfig('registration', patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        audit(authCtx.admin, req, {
          module: 'ops',
          action: 'registration_update',
          targetType: 'ops_config',
          targetId: 'registration',
          summary: `更新注册策略（mode=${saved.value.mode}, closed=${saved.value.closed}）`,
          before: prev,
          after: saved.value,
        });
        return sendJson(res, 200, { ok: true, registration: saved.value });
      }

      if (pathname === '/api/admin/announcements' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['announcements', 'ops', 'dashboard']);
        if (!authCtx) return;
        const result = store.listAnnouncements({
          type: params.get('type') || '',
          activeOnly: parseOptionalBoolParam(params.get('activeOnly')) === true,
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/announcements' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['announcements', 'ops']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        if (!body.title && !body.content) {
          return sendJson(res, 400, { ok: false, error: '公告标题或正文不能同时为空' });
        }
        const announcement = store.createAnnouncement({
          ...body,
          createdBy: authCtx.admin.username,
        });
        invalidatePublicCaches('bootstrap');
        audit(authCtx.admin, req, {
          module: 'announcements',
          action: 'announcement_create',
          targetType: 'announcement',
          targetId: announcement.id,
          summary: `新建${announcement.type === 'marquee' ? '跑马灯' : '弹窗'}公告：${announcement.title || announcement.content.slice(0, 30)}`,
          after: announcement,
        });
        return sendJson(res, 200, { ok: true, announcement });
      }

      if (pathname === '/api/admin/announcements/broadcast-marquee' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['announcements', 'ops']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const title = stripCleanText(body.title || '', 80);
        const content = stripCleanText(body.content || body.text || '', 300);
        const badge = stripCleanText(body.badge || '全服播报', 24);
        const durationSec = Math.max(4, Math.min(120, Math.floor(Number(body.durationSec) || 15)));
        if (!title && !content) {
          return sendJson(res, 400, { ok: false, error: '跑马灯标题或播报内容不能为空' });
        }
        let record = null;
        if (body.saveRecord) {
          const now = Date.now();
          record = store.createAnnouncement({
            type: 'marquee',
            title,
            content,
            badge,
            active: true,
            startsAt: now,
            endsAt: now + durationSec * 1000,
            createdBy: authCtx.admin.username,
          });
          invalidatePublicCaches('bootstrap');
        }
        const marquee = {
          id: record?.id || `mq_${Date.now().toString(36)}`,
          title,
          content,
          badge,
          durationSec,
        };
        const delivered = mp()?.broadcastMarquee?.(marquee) || 0;
        audit(authCtx.admin, req, {
          module: 'announcements',
          action: 'broadcast_marquee',
          targetType: 'marquee',
          targetId: marquee.id,
          summary: `全服实时推播跑马灯（触达 ${delivered} 人）：${title || content}`,
          after: { marquee, delivered, saved: Boolean(record) },
        });
        return sendJson(res, 200, { ok: true, delivered, marquee, record });
      }

      const annMatch = /^\/api\/admin\/announcements\/([^/]+)$/.exec(pathname);
      if (annMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, ['announcements', 'ops']);
        if (!authCtx) return;
        const annId = decodeURIComponent(annMatch[1]);
        const body = await readJsonBody(req, 128 * 1024);
        const updated = store.updateAnnouncement(annId, body);
        if (!updated) {
          return sendJson(res, 404, { ok: false, error: '公告不存在' });
        }
        invalidatePublicCaches('bootstrap');
        audit(authCtx.admin, req, {
          module: 'announcements',
          action: 'announcement_update',
          targetType: 'announcement',
          targetId: annId,
          summary: `编辑公告 ${updated.title || annId}`,
          after: updated,
        });
        return sendJson(res, 200, { ok: true, announcement: updated });
      }

      if (annMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, ['announcements', 'ops']);
        if (!authCtx) return;
        const annId = decodeURIComponent(annMatch[1]);
        const deleted = store.deleteAnnouncement(annId);
        if (!deleted) {
          return sendJson(res, 404, { ok: false, error: '公告不存在' });
        }
        invalidatePublicCaches('bootstrap');
        audit(authCtx.admin, req, {
          module: 'announcements',
          action: 'announcement_delete',
          targetType: 'announcement',
          targetId: annId,
          summary: `删除公告 ${annId}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id: annId });
      }

      if (pathname === '/api/admin/mails' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'mails');
        if (!authCtx) return;
        const result = store.listSystemMails({
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/mails' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'mails');
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        const scope = body.scope === 'targeted' ? 'targeted' : 'all';
        const title = stripCleanText(body.title || '', 120);
        const mailBody = stripCleanText(body.body || '', 4000);
        if (!title) {
          return sendJson(res, 400, { ok: false, error: '邮件标题不能为空' });
        }
        const targetUserIds = scope === 'targeted' ? normalizeStringArray(body.targetUserIds) : [];
        if (scope === 'targeted' && targetUserIds.length === 0) {
          return sendJson(res, 400, { ok: false, error: '定向邮件至少需要填写 1 个目标玩家 ID' });
        }
        if (scope === 'all' && !(await requireHighRiskConfirm(authCtx.admin, body, res))) {
          return;
        }
        const mail = store.createSystemMail({
          scope,
          targetUserIds,
          title,
          body: mailBody,
          attachments: body.attachments || {},
          senderName: body.senderName || '网上柳州运营团队',
          expiresAt: Number(body.expiresAt) || 0,
          createdBy: authCtx.admin.username,
        });
        const notified = mp()?.notifyNewMail?.({
          scope: mail.scope,
          targetUserIds: mail.targetUserIds,
          mailId: mail.id,
          title: mail.title,
        }) || 0;
        audit(authCtx.admin, req, {
          module: 'mails',
          action: scope === 'all' ? 'mail_send_global' : 'mail_send_targeted',
          targetType: 'system_mail',
          targetId: mail.id,
          summary: `发送${scope === 'all' ? '全服' : `定向(${targetUserIds.length}人)`}系统邮件：${mail.title}`,
          after: { mail, notified },
        });
        return sendJson(res, 200, { ok: true, mail, notified });
      }

      const mailMatch = /^\/api\/admin\/mails\/([^/]+)$/.exec(pathname);
      if (mailMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'mails');
        if (!authCtx) return;
        const mailId = decodeURIComponent(mailMatch[1]);
        const deleted = store.deleteSystemMail(mailId);
        if (!deleted) {
          return sendJson(res, 404, { ok: false, error: '系统邮件不存在' });
        }
        audit(authCtx.admin, req, {
          module: 'mails',
          action: 'mail_delete',
          targetType: 'system_mail',
          targetId: mailId,
          summary: `撤回/删除系统邮件 ${mailId}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id: mailId });
      }

      // =====================================================================
      // 4. Players GM, Save Snapshots, Punishments & Invites
      // =====================================================================
      if (pathname === '/api/admin/players' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['players', 'players_mod', 'reports']);
        if (!authCtx) return;
        const result = store.adminSearchPlayers({
          q: params.get('q') || '',
          status: params.get('status') || 'all',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        const onlineMap = mp()?.getOnlineUsersMap?.() || new Map();
        const items = result.items.map((item) => {
          const onlineInfo = onlineMap instanceof Map ? onlineMap.get(item.id) || null : null;
          return {
            ...item,
            online: Boolean(onlineInfo),
            onlineInfo,
          };
        });
        return sendJson(res, 200, {
          ok: true,
          items,
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        });
      }

      const playerDetailMatch = /^\/api\/admin\/players\/([^/]+)$/.exec(pathname);
      if (playerDetailMatch && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['players', 'players_mod', 'reports']);
        if (!authCtx) return;
        const playerId = decodeURIComponent(playerDetailMatch[1]);
        const includePhoto = parseOptionalBoolParam(params.get('includePhoto')) === true;
        const detail = store.adminGetPlayerDetail(playerId, { includePhoto });
        if (!detail) {
          return sendJson(res, 404, { ok: false, error: '未找到该玩家账号' });
        }
        const onlineMap = mp()?.getOnlineUsersMap?.() || new Map();
        const onlineInfo = onlineMap instanceof Map ? onlineMap.get(detail.user.id) || null : null;
        return sendJson(res, 200, {
          ok: true,
          ...detail,
          online: Boolean(onlineInfo),
          onlineInfo,
        });
      }

      const playerActionMatch = /^\/api\/admin\/players\/([^/]+)\/([a-z-]+)$/.exec(pathname);
      if (playerActionMatch && method === 'POST') {
        const targetId = decodeURIComponent(playerActionMatch[1]);
        const subAction = playerActionMatch[2];

        if (subAction === 'save') {
          const authCtx = requireAdmin(req, res, 'players');
          if (!authCtx) return;
          const body = await readJsonBody(req, 512 * 1024);
          if (!(await requireHighRiskConfirm(authCtx.admin, body, res))) return;
          const patch = body.patch && typeof body.patch === 'object' ? body.patch : body;
          const reason = stripCleanText(body.reason || 'gm_edit', 120) || 'gm_edit';
          const beforeDetail = store.adminGetPlayerDetail(targetId);
          const result = store.adminUpdatePlayerSave(targetId, patch, {
            operator: authCtx.admin.username,
            reason,
          });
          if (!result.ok) {
            return sendJson(res, result.status || 400, { ok: false, error: result.error || '修改存档失败' });
          }
          mp()?.pushProfileSync?.(result.userId, {
            reason: `gm_save:${reason}`,
            saveRevision: result.saveRevision,
          });
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_save_edit',
            targetType: 'player',
            targetId: result.userId,
            summary: `GM 修改玩家 ${result.userId} 存档（原因：${reason}，revision=${result.saveRevision}）`,
            before: beforeDetail ? {
              coins: beforeDetail.save?.progress?.coins,
              level: beforeDetail.save?.progress?.level,
              xp: beforeDetail.save?.progress?.xp,
              unlockedVehicles: beforeDetail.save?.progress?.unlockedVehicles,
              saveRevision: beforeDetail.save?.saveRevision,
            } : null,
            after: {
              coins: result.profile?.coins,
              level: result.profile?.level,
              xp: result.profile?.xp,
              unlockedVehicles: result.profile?.unlockedVehicles,
              saveRevision: result.saveRevision,
              snapshotId: result.snapshotId,
            },
          });
          return sendJson(res, 200, result);
        }

        if (subAction === 'snapshots') {
          const authCtx = requireAdmin(req, res, 'players');
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const reason = stripCleanText(body.reason || 'manual', 120) || 'manual';
          const snapshot = store.createSaveSnapshot(targetId, {
            reason,
            operator: authCtx.admin.username,
          });
          if (!snapshot) {
            return sendJson(res, 404, { ok: false, error: '未找到该玩家存档，无法创建快照' });
          }
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_snapshot_create',
            targetType: 'player',
            targetId,
            summary: `为玩家 ${targetId} 创建存档快照 #${snapshot.id}（${reason}）`,
            after: snapshot,
          });
          return sendJson(res, 200, { ok: true, snapshot });
        }

        if (subAction === 'rollback') {
          const authCtx = requireAdmin(req, res, 'players');
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          if (!(await requireHighRiskConfirm(authCtx.admin, body, res))) return;
          const reason = stripCleanText(body.reason || 'gm_rollback', 120) || 'gm_rollback';
          const result = store.adminRollbackSaveSnapshot(targetId, body.snapshotId, {
            operator: authCtx.admin.username,
            reason,
          });
          if (!result.ok) {
            return sendJson(res, result.status || 400, { ok: false, error: result.error || '回档失败' });
          }
          mp()?.pushProfileSync?.(result.userId, {
            reason: `gm_rollback:#${result.restoredSnapshotId}`,
            saveRevision: result.saveRevision,
          });
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_rollback',
            targetType: 'player',
            targetId: result.userId,
            summary: `将玩家 ${result.userId} 回档至快照 #${result.restoredSnapshotId}（安全备份 #${result.safetySnapshotId || '-'}）`,
            after: {
              restoredSnapshotId: result.restoredSnapshotId,
              safetySnapshotId: result.safetySnapshotId,
              saveRevision: result.saveRevision,
            },
          });
          return sendJson(res, 200, result);
        }

        if (subAction === 'kick') {
          const authCtx = requireAdmin(req, res, ['players', 'players_mod']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const reason = stripCleanText(body.reason || '已被管理员请离服务器', 160);
          const kickRes = mp()?.kickUser?.(targetId, { code: 'gm_kick', reason }) || { kicked: false };
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_kick',
            targetType: 'player',
            targetId,
            summary: `踢玩家 ${targetId} 下线（kicked=${kickRes.kicked}，原因：${reason}）`,
            after: { ...kickRes, reason },
          });
          return sendJson(res, 200, { ok: true, userId: targetId, kicked: Boolean(kickRes.kicked) });
        }

        if (subAction === 'mute') {
          const authCtx = requireAdmin(req, res, ['players', 'players_mod']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const user = store.getUserById(targetId);
          if (!user) return sendJson(res, 404, { ok: false, error: '目标玩家不存在' });
          const minutes = Number(body.minutes);
          const mutedUntil = Number.isFinite(minutes) && minutes > 0
            ? Date.now() + Math.min(30 * 24 * 60, minutes) * 60 * 1000
            : 0;
          const reason = stripCleanText(body.reason || '', 160);
          store.setUserMute(user.id, mutedUntil);
          mp()?.setOnlineUserMute?.(user.id, mutedUntil);
          audit(authCtx.admin, req, {
            module: 'players',
            action: mutedUntil > 0 ? 'player_mute' : 'player_unmute',
            targetType: 'player',
            targetId: user.id,
            summary: mutedUntil > 0
              ? `禁言玩家 ${user.username} ${minutes} 分钟（${reason || '违规发言'}）`
              : `解除玩家 ${user.username} 禁言`,
            before: { mutedUntil: user.mutedUntil },
            after: { mutedUntil, reason },
          });
          return sendJson(res, 200, { ok: true, userId: user.id, mutedUntil });
        }

        if (subAction === 'ban') {
          const authCtx = requireAdmin(req, res, ['players', 'players_mod']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const user = store.getUserById(targetId);
          if (!user) return sendJson(res, 404, { ok: false, error: '目标玩家不存在' });
          const permanent = Boolean(body.permanent);
          const hours = Number(body.hours) || 0;
          const isLongBan = permanent || hours >= LONG_BAN_HOURS_THRESHOLD;
          if (isLongBan && !(await requireHighRiskConfirm(authCtx.admin, body, res))) {
            return;
          }
          const bannedUntil = permanent
            ? PERMANENT_BAN_UNTIL_MS
            : (hours > 0 ? Date.now() + Math.min(3650 * 24, hours) * 3600 * 1000 : 0);
          const reason = stripCleanText(body.reason || (bannedUntil > 0 ? '违反社区或游戏规则' : ''), 200);
          const resBan = store.setUserBan(user.id, { bannedUntil, reason });
          if (!resBan.ok) {
            return sendJson(res, resBan.status || 400, { ok: false, error: resBan.error || '封禁操作失败' });
          }
          let kicked = false;
          if (bannedUntil > Date.now()) {
            kicked = Boolean(mp()?.kickUser?.(user.id, {
              code: 'banned',
              reason: resBan.banReason,
              message: `账号已被封禁：${resBan.banReason}`,
              bannedUntil: resBan.bannedUntil,
            })?.kicked);
          }
          audit(authCtx.admin, req, {
            module: 'players',
            action: bannedUntil > 0 ? (permanent ? 'player_ban_permanent' : 'player_ban') : 'player_unban',
            targetType: 'player',
            targetId: user.id,
            summary: bannedUntil > 0
              ? `封禁玩家 ${user.username}（${permanent ? '永久' : `${hours}小时`}，原因：${resBan.banReason}）`
              : `解封玩家 ${user.username}`,
            before: { bannedUntil: user.bannedUntil, banReason: user.banReason },
            after: { bannedUntil: resBan.bannedUntil, banReason: resBan.banReason, kicked },
          });
          return sendJson(res, 200, { ...resBan, kicked });
        }

        if (subAction === 'reset-password') {
          const authCtx = requireAdmin(req, res, ['players']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const user = store.getUserById(targetId);
          if (!user) return sendJson(res, 404, { ok: false, error: '目标玩家不存在' });
          if (user.role === 'author' && authCtx.admin.role !== 'super_admin') {
            return sendJson(res, 403, { ok: false, error: '仅超级管理员可重置作者账号密码' });
          }
          let newPassword = typeof body.password === 'string' ? body.password.trim() : '';
          let generated = false;
          if (!newPassword) {
            const alphabet = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
            const bytes = crypto.randomBytes(8);
            let suffix = '';
            for (let i = 0; i < 8; i++) suffix += alphabet[bytes[i] % alphabet.length];
            newPassword = `Lz${suffix}`;
            generated = true;
          } else if (newPassword.length < 6 || newPassword.length > 64) {
            return sendJson(res, 400, { ok: false, error: '重置密码长度需为 6–64 位' });
          }
          const reason = stripCleanText(body.reason || '管理员后台重置玩家登录密码', 160);
          const { salt, hash } = await hashPassword(newPassword);
          const resPwd = store.resetUserPassword(user.id, {
            passwordSalt: salt,
            passwordHash: hash,
            revokeSessions: true,
          });
          if (!resPwd.ok) {
            return sendJson(res, resPwd.status || 400, { ok: false, error: resPwd.error || '重置密码失败' });
          }
          const kickRes = mp()?.kickUser?.(user.id, {
            code: 'password_reset',
            reason: '管理员已为你重置登录密码，请使用新密码重新登录',
          });
          const kicked = Boolean(kickRes?.kicked);
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_reset_password',
            targetType: 'player',
            targetId: user.id,
            summary: `重置玩家 ${user.username} 登录密码（${generated ? '随机临时密码' : '指定密码'}，注销会话 ${resPwd.revokedSessions} 个，原因：${reason}）`,
            after: { generated, revokedSessions: resPwd.revokedSessions, kicked, reason },
          });
          return sendJson(res, 200, {
            ok: true,
            userId: user.id,
            username: user.username,
            tempPassword: newPassword,
            generated,
            revokedSessions: resPwd.revokedSessions,
            kicked,
          });
        }

        if (subAction === 'force-rename') {
          const authCtx = requireAdmin(req, res, ['players', 'players_mod']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const user = store.getUserById(targetId);
          if (!user) return sendJson(res, 404, { ok: false, error: '目标玩家不存在' });
          const grantRenameChance = body.grantRenameChance === undefined
            ? 1
            : Math.max(0, Math.floor(Number(body.grantRenameChance) || 0));
          const reason = stripCleanText(
            body.reason || '原昵称触发内容合规治理，已重置为默认市民昵称，系统已赠送 1 次免费改名机会',
            160
          );
          const result = store.forceModeratePlayerName(user.id, {
            reason,
            grantRenameChance,
            flagUsername: body.flagUsername !== undefined ? Boolean(body.flagUsername) : true,
            cleanCitizenMeta: Boolean(body.cleanCitizenMeta),
          });
          if (!result.ok) {
            return sendJson(res, result.status || 400, { ok: false, error: result.error || '强制改名失败' });
          }
          mp()?.applyUserNickChange?.(user.id, result.safeName, {
            forceRenameNotice: true,
            renameChances: result.renameChances,
            reason,
          });
          audit(authCtx.admin, req, {
            module: 'players',
            action: 'player_force_rename',
            targetType: 'player',
            targetId: user.id,
            summary: `强制重置玩家 ${user.username} 昵称为 ${result.safeName}（赠送改名次数=${result.renameChances}）`,
            after: { safeName: result.safeName, renameChances: result.renameChances, reason },
          });
          return sendJson(res, 200, {
            ok: true,
            userId: user.id,
            safeName: result.safeName,
            renameChances: result.renameChances,
          });
        }

        if (subAction === 'leaderboard-ban') {
          const authCtx = requireAdmin(req, res, ['players', 'leaderboards']);
          if (!authCtx) return;
          const body = await readJsonBody(req, 32 * 1024);
          const banned = Boolean(body.banned);
          const reason = stripCleanText(body.reason || '', 160);
          const result = store.setUserLeaderboardBanned(targetId, banned);
          if (!result.ok) {
            return sendJson(res, result.status || 400, { ok: false, error: result.error || '设置榜单拉黑失败' });
          }
          invalidatePublicCaches('leaderboard');
          mp()?.broadcastLeaderboardInvalidated?.('all');
          audit(authCtx.admin, req, {
            module: 'leaderboards',
            action: banned ? 'player_leaderboard_ban' : 'player_leaderboard_unban',
            targetType: 'player',
            targetId,
            summary: `${banned ? '拉黑' : '解除拉黑'}玩家 ${targetId} 排行榜资格${reason ? `（${reason}）` : ''}`,
            after: { ...result, reason },
          });
          return sendJson(res, 200, result);
        }
      }

      if (pathname === '/api/admin/invites' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['invites', 'ops']);
        if (!authCtx) return;
        const result = store.adminListInvites({
          search: params.get('search') || '',
          type: params.get('type') || '',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/invites/batch' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['invites', 'ops']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const result = store.adminCreateInviteBatch({
          count: body.count,
          prefix: body.prefix,
          maxUses: body.maxUses,
          label: body.label,
          expiresAt: body.expiresAt,
          type: body.type || 'admin',
          owner: authCtx.admin.username,
          customCode: body.customCode || '',
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '生成邀请码失败' });
        }
        audit(authCtx.admin, req, {
          module: 'invites',
          action: 'invite_batch_create',
          targetType: 'invite',
          targetId: result.codes.map((c) => c.code).slice(0, 5).join(','),
          summary: `批量生成 ${result.codes.length} 个邀请码（上限=${body.maxUses || 1}）`,
          after: { count: result.codes.length, sample: result.codes.slice(0, 5) },
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/invites/ranking' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['invites', 'ops']);
        if (!authCtx) return;
        const limit = Math.max(1, Math.min(100, Math.floor(Number(params.get('limit') || 20))));
        const items = store.getInviteReferralRanking(limit);
        return sendJson(res, 200, { ok: true, items });
      }

      const inviteMatch = /^\/api\/admin\/invites\/([^/]+)$/.exec(pathname);
      if (inviteMatch && (method === 'PATCH' || method === 'PUT')) {
        const authCtx = requireAdmin(req, res, ['invites', 'ops']);
        if (!authCtx) return;
        const code = decodeURIComponent(inviteMatch[1]);
        const body = await readJsonBody(req, 32 * 1024);
        const before = store.getInvite(code.toUpperCase());
        const result = store.adminUpdateInvite(code, {
          disabled: body.disabled,
          maxUses: body.maxUses,
          expiresAt: body.expiresAt,
          label: body.label,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '更新邀请码失败' });
        }
        audit(authCtx.admin, req, {
          module: 'invites',
          action: 'invite_update',
          targetType: 'invite',
          targetId: result.invite.code,
          summary: `更新邀请码 ${result.invite.code}（disabled=${result.invite.disabled}, maxUses=${result.invite.maxUses}）`,
          before,
          after: result.invite,
        });
        return sendJson(res, 200, result);
      }

      // =====================================================================
      // 5. Chat/Nickname Moderation & Reports (NO moments/forum)
      // =====================================================================
      if (pathname === '/api/admin/moderation/chat-live' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['chat', 'moderation', 'moderation_read']);
        if (!authCtx) return;
        const limit = Math.max(1, Math.min(300, Math.floor(Number(params.get('limit') || 150))));
        const multi = mp();
        const items = multi?.getRecentChatLog?.(limit) || [];
        const locked = Boolean(multi?.isWorldChatLocked?.() ?? (store.getMeta('world_chat_locked') === '1'));
        return sendJson(res, 200, { ok: true, locked, items });
      }

      if (pathname === '/api/admin/moderation/chat-lock' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['chat', 'moderation']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const locked = Boolean(body.locked);
        store.setMeta('world_chat_locked', locked ? '1' : '0');
        invalidatePublicCaches('all');
        mp()?.setWorldChatLocked?.(locked);
        audit(authCtx.admin, req, {
          module: 'moderation',
          action: 'world_chat_lock',
          targetType: 'meta',
          targetId: 'world_chat_locked',
          summary: `${locked ? '开启' : '解除'}全服世界聊天总锁`,
          after: { locked },
        });
        return sendJson(res, 200, { ok: true, locked });
      }

      if (pathname === '/api/admin/moderation/words' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['moderation', 'moderation_read']);
        if (!authCtx) return;
        const result = store.listModerationWords({
          search: params.get('search') || '',
          mode: params.get('mode') || '',
          category: params.get('category') || '',
          enabled: parseOptionalBoolParam(params.get('enabled')),
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        const ruleSummary = moderator?.getRuleSummary?.() || null;
        return sendJson(res, 200, { ok: true, ...result, ruleSummary });
      }

      if (pathname === '/api/admin/moderation/words' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'moderation');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const result = store.upsertModerationWord({
          term: body.term,
          mode: body.mode || 'block',
          category: body.category || 'general',
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
          createdBy: authCtx.admin.username,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '添加敏感词失败' });
        }
        const ruleSummary = syncModerationWordsHot();
        audit(authCtx.admin, req, {
          module: 'moderation',
          action: 'word_create',
          targetType: 'moderation_word',
          targetId: result.word.id,
          summary: `新增敏感词规则 [${result.word.mode}] ${result.word.term}`,
          after: result.word,
        });
        return sendJson(res, 200, { ok: true, word: result.word, ruleSummary });
      }

      if (pathname === '/api/admin/moderation/words/reload' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'moderation');
        if (!authCtx) return;
        const enabledRows = store.getEnabledModerationWords();
        moderator?.setDynamicWords?.(enabledRows);
        const reloaded = moderator?.reloadLocalWords?.() || null;
        const ruleSummary = moderator?.getRuleSummary?.() || reloaded;
        audit(authCtx.admin, req, {
          module: 'moderation',
          action: 'words_reload',
          targetType: 'moderation',
          targetId: 'local_words',
          summary: '手动热重载本地与数据库敏感词库',
          after: ruleSummary,
        });
        return sendJson(res, 200, { ok: true, ruleSummary });
      }

      const wordMatch = /^\/api\/admin\/moderation\/words\/([^/]+)$/.exec(pathname);
      if (wordMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'moderation');
        if (!authCtx) return;
        const wordId = Number(decodeURIComponent(wordMatch[1]));
        if (!Number.isInteger(wordId) || wordId <= 0) {
          return sendJson(res, 400, { ok: false, error: '无效的词条 ID' });
        }
        const body = await readJsonBody(req, 64 * 1024);
        const existing = store.getModerationWordById(wordId);
        if (!existing) {
          return sendJson(res, 404, { ok: false, error: '词条不存在' });
        }
        const result = store.upsertModerationWord({
          id: wordId,
          term: body.term !== undefined ? body.term : existing.term,
          mode: body.mode !== undefined ? body.mode : existing.mode,
          category: body.category !== undefined ? body.category : existing.category,
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
          createdBy: authCtx.admin.username,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '更新敏感词失败' });
        }
        const ruleSummary = syncModerationWordsHot();
        audit(authCtx.admin, req, {
          module: 'moderation',
          action: 'word_update',
          targetType: 'moderation_word',
          targetId: wordId,
          summary: `更新敏感词 #${wordId} [${result.word.mode}] ${result.word.term} (enabled=${result.word.enabled})`,
          before: existing,
          after: result.word,
        });
        return sendJson(res, 200, { ok: true, word: result.word, ruleSummary });
      }

      if (wordMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'moderation');
        if (!authCtx) return;
        const idOrTerm = decodeURIComponent(wordMatch[1]);
        const deleted = store.deleteModerationWord(idOrTerm);
        if (!deleted) {
          return sendJson(res, 404, { ok: false, error: '词条不存在' });
        }
        const ruleSummary = syncModerationWordsHot();
        audit(authCtx.admin, req, {
          module: 'moderation',
          action: 'word_delete',
          targetType: 'moderation_word',
          targetId: idOrTerm,
          summary: `删除敏感词规则 ${idOrTerm}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, ruleSummary });
      }

      if (pathname === '/api/admin/moderation/logs' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['moderation', 'moderation_read']);
        if (!authCtx) return;
        const result = store.listModerationLogs({
          scene: params.get('scene') || '',
          action: params.get('action') || '',
          userId: params.get('userId') || '',
          search: params.get('search') || '',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/reports' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'reports');
        if (!authCtx) return;
        const result = store.listPlayerReports({
          status: params.get('status') || '',
          category: params.get('category') || '',
          search: params.get('search') || '',
          limit: Number(params.get('limit') || 50),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      const reportMatch = /^\/api\/admin\/reports\/([^/]+)$/.exec(pathname);
      if (reportMatch && (method === 'PATCH' || method === 'PUT')) {
        const authCtx = requireAdmin(req, res, 'reports');
        if (!authCtx) return;
        const reportId = Number(decodeURIComponent(reportMatch[1]));
        const body = await readJsonBody(req, 64 * 1024);

        const penalty = body.penalty && typeof body.penalty === 'object' ? body.penalty : null;
        if (penalty && penalty.type === 'ban') {
          const isLong = Boolean(penalty.permanent) || (Number(penalty.hours) || 0) >= LONG_BAN_HOURS_THRESHOLD;
          if (isLong && !(await requireHighRiskConfirm(authCtx.admin, body, res))) {
            return;
          }
        }

        const resolved = store.resolvePlayerReport(reportId, {
          status: body.status || 'resolved',
          resolutionNote: body.resolutionNote || '',
          handledBy: authCtx.admin.username,
        });
        if (!resolved.ok) {
          return sendJson(res, resolved.status || 400, { ok: false, error: resolved.error || '处理工单失败' });
        }

        const report = resolved.report;
        let penaltyResult = null;
        if (penalty && report.targetUserId) {
          const targetUser = store.getUserById(report.targetUserId);
          if (targetUser) {
            const pReason = stripCleanText(penalty.reason || body.resolutionNote || '举报核实处罚', 160);
            if (penalty.type === 'mute') {
              const mins = Math.max(1, Math.min(30 * 24 * 60, Number(penalty.minutes) || 15));
              const mutedUntil = Date.now() + mins * 60 * 1000;
              store.setUserMute(targetUser.id, mutedUntil);
              mp()?.setOnlineUserMute?.(targetUser.id, mutedUntil);
              penaltyResult = { type: 'mute', userId: targetUser.id, mutedUntil };
            } else if (penalty.type === 'ban') {
              const permanent = Boolean(penalty.permanent);
              const hours = Number(penalty.hours) || 24;
              const bannedUntil = permanent
                ? PERMANENT_BAN_UNTIL_MS
                : Date.now() + Math.min(3650 * 24, Math.max(1, hours)) * 3600 * 1000;
              const banRes = store.setUserBan(targetUser.id, { bannedUntil, reason: pReason });
              mp()?.kickUser?.(targetUser.id, {
                code: 'banned',
                reason: banRes.banReason,
                message: `账号已被封禁：${banRes.banReason}`,
                bannedUntil: banRes.bannedUntil,
              });
              penaltyResult = { type: 'ban', userId: targetUser.id, bannedUntil: banRes.bannedUntil };
            } else if (penalty.type === 'force_rename') {
              const rnRes = store.forceModeratePlayerName(targetUser.id, {
                reason: pReason,
                grantRenameChance: 1,
                flagUsername: true,
              });
              if (rnRes.ok) {
                mp()?.applyUserNickChange?.(targetUser.id, rnRes.safeName, {
                  forceRenameNotice: true,
                  renameChances: rnRes.renameChances,
                  reason: pReason,
                });
                penaltyResult = { type: 'force_rename', userId: targetUser.id, safeName: rnRes.safeName };
              }
            }
          }
        }

        let replyMailResult = null;
        const replyMail = body.replyMail && typeof body.replyMail === 'object' ? body.replyMail : null;
        if (replyMail && report.reporterUserId && (replyMail.title || replyMail.body)) {
          const mail = store.createSystemMail({
            scope: 'targeted',
            targetUserIds: [report.reporterUserId],
            title: stripCleanText(replyMail.title || '举报与反馈处理通知', 120),
            body: stripCleanText(replyMail.body || body.resolutionNote || '您提交的反馈已处理，感谢支持！', 2000),
            attachments: replyMail.attachments || {},
            senderName: '网上柳州安全与客服中心',
            createdBy: authCtx.admin.username,
          });
          mp()?.notifyNewMail?.({
            scope: 'targeted',
            targetUserIds: [report.reporterUserId],
            mailId: mail.id,
            title: mail.title,
          });
          replyMailResult = { mailId: mail.id, title: mail.title };
        }

        audit(authCtx.admin, req, {
          module: 'reports',
          action: 'report_resolve',
          targetType: 'player_report',
          targetId: reportId,
          summary: `处理工单 #${reportId} -> ${report.status}${penaltyResult ? `（联动处罚：${penaltyResult.type}）` : ''}`,
          after: { report, penaltyResult, replyMailResult },
        });
        return sendJson(res, 200, { ok: true, report, penaltyResult, replyMailResult });
      }

      // =====================================================================
      // 6. World Director, Economy, Treasures & Leaderboards
      // =====================================================================
      if (pathname === '/api/admin/world/env' && method === 'GET') {
        if (!requireAdmin(req, res, 'world')) return;
        return sendJson(res, 200, { ok: true, worldEnv: mp()?.getWorldEnv?.() || null });
      }

      if (pathname === '/api/admin/world/env' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const prev = store.getOpsConfig('world_director') || {};
        const beforeEnv = mp()?.getWorldEnv?.() || prev;
        let weather;
        try {
          weather = parseWeatherRequest(body, beforeEnv);
        } catch (error) {
          return sendJson(res, 400, { ok: false, code: 'invalid_weather', error: error.message });
        }
        const patch = {};
        if (body.timeHours !== undefined) {
          patch.timeHours = body.timeHours === null || body.timeHours === '' ? null : Number(body.timeHours);
        }
        if (body.timePaused !== undefined) patch.timePaused = Boolean(body.timePaused);
        if (body.cycleDurationSec !== undefined) {
          patch.cycleDurationSec = body.cycleDurationSec === null || body.cycleDurationSec === ''
            ? null
            : Math.max(10, Math.min(86400, Number(body.cycleDurationSec)));
        }
        if (body.otherworldMode !== undefined) patch.otherworldMode = body.otherworldMode || 'auto';
        if (body.pulseOverride !== undefined) {
          if (body.pulseOverride && typeof body.pulseOverride === 'object') {
            const po = { ...body.pulseOverride };
            if (!po.endsAtMs && Number(po.durationMin) > 0) {
              po.endsAtMs = Date.now() + Math.round(Number(po.durationMin) * 60000);
            }
            patch.pulseOverride = po;
          } else {
            patch.pulseOverride = body.pulseOverride || null;
          }
        }
        if (body.holidayPreset !== undefined) patch.holidayPreset = body.holidayPreset || null;

        // Transient controls are consumed exactly once. Only apply submitted fields so
        // changing a clock, pulse or holiday cannot rewind the live weather or its timer.
        const command = { ...patch, ...weather };
        const worldEnv = mp()?.setAdminWorldEnv?.(command, { actor: authCtx.admin.username }) || { ...prev, ...command };
        const saved = store.setOpsConfig('world_director', {
          ...patch, weatherId: worldEnv.weatherId, weatherLocked: worldEnv.weatherLocked,
          winterRotation: worldEnv.winterRotation, snowEnabled: worldEnv.snowEnabled,
        }, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'world_env_update',
          targetType: 'ops_config',
          targetId: 'world_director',
          summary: `更新世界导演台环境（weather=${saved.value.weatherId || 'auto'}, locked=${saved.value.weatherLocked}, paused=${saved.value.timePaused}, otherworld=${saved.value.otherworldMode}）`,
          before: { ...prev, ...beforeEnv },
          after: { ...saved.value, ...worldEnv },
        });
        return sendJson(res, 200, { ok: true, config: saved.value, worldEnv });
      }

      if (pathname === '/api/admin/world/economy' && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'economy');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const prev = store.getOpsConfig('economy') || {};
        const clampMult = (v) => {
          const n = Number(v);
          return Number.isFinite(n) && n >= 0 ? Math.min(20, Math.round(n * 100) / 100) : 1;
        };
        const patch = {};
        if (body.globalCoinMult !== undefined) patch.globalCoinMult = clampMult(body.globalCoinMult);
        if (body.globalXpMult !== undefined) patch.globalXpMult = clampMult(body.globalXpMult);
        if (body.fishingRareBonusPct !== undefined && Number.isFinite(Number(body.fishingRareBonusPct))) {
          patch.fishingRareBonusPct = Math.max(-50, Math.min(500, Math.round(Number(body.fishingRareBonusPct) * 10) / 10));
        }
        if (body.byCategory && typeof body.byCategory === 'object' && !Array.isArray(body.byCategory)) {
          patch.byCategory = {};
          for (const [k, v] of Object.entries(body.byCategory)) {
            if (/^[a-z0-9_]{1,32}$/i.test(k)) {
              patch.byCategory[k] = clampMult(v);
            }
          }
        }
        const saved = store.setOpsConfig('economy', patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        mp()?.setEconomyConfig?.(saved.value);
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'economy_update',
          targetType: 'ops_config',
          targetId: 'economy',
          summary: `更新经济倍率（coin=${saved.value.globalCoinMult}x, xp=${saved.value.globalXpMult}x, rareFish=+${saved.value.fishingRareBonusPct}%）`,
          before: prev,
          after: saved.value,
        });
        return sendJson(res, 200, { ok: true, economy: saved.value });
      }

      if (pathname === '/api/admin/world/treasures' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const activeOnly = parseOptionalBoolParam(params.get('activeOnly')) === true;
        const items = store.listDynamicTreasures({ activeOnly });
        return sendJson(res, 200, { ok: true, items });
      }

      if (pathname === '/api/admin/world/treasures' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const treasure = store.createDynamicTreasure({
          ...body,
          createdBy: authCtx.admin.username,
        });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastDynamicTreasures?.(store.getActiveDynamicTreasures());
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'treasure_create',
          targetType: 'dynamic_treasure',
          targetId: treasure.id,
          summary: `新增限时宝箱「${treasure.title}」(${treasure.district}, ${treasure.coins}币)`,
          after: treasure,
        });
        return sendJson(res, 200, { ok: true, treasure });
      }

      const treasureMatch = /^\/api\/admin\/world\/treasures\/([^/]+)$/.exec(pathname);
      if (treasureMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const id = decodeURIComponent(treasureMatch[1]);
        const body = await readJsonBody(req, 64 * 1024);
        const treasure = store.updateDynamicTreasure(id, body);
        if (!treasure) return sendJson(res, 404, { ok: false, error: '限时宝箱不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastDynamicTreasures?.(store.getActiveDynamicTreasures());
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'treasure_update',
          targetType: 'dynamic_treasure',
          targetId: id,
          summary: `编辑限时宝箱「${treasure.title}」(active=${treasure.active})`,
          after: treasure,
        });
        return sendJson(res, 200, { ok: true, treasure });
      }

      if (treasureMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const id = decodeURIComponent(treasureMatch[1]);
        const deleted = store.deleteDynamicTreasure(id);
        if (!deleted) return sendJson(res, 404, { ok: false, error: '限时宝箱不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastDynamicTreasures?.(store.getActiveDynamicTreasures());
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'treasure_delete',
          targetType: 'dynamic_treasure',
          targetId: id,
          summary: `删除限时宝箱 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      // =====================================================================
      // 6A-2. 全城 3D 红包雨投放与管理（运营后台专属，实时 WS 广播全服）
      // =====================================================================
      if (pathname === '/api/admin/world/red-packets' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const api = rpApi();
        const items = api?.list ? api.list(Date.now()) : [];
        return sendJson(res, 200, { ok: true, items });
      }

      if (pathname === '/api/admin/world/red-packets' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const api = rpApi();
        if (!api?.spawn) {
          return sendJson(res, 503, { ok: false, error: '红包雨投放服务暂未就绪' });
        }
        const body = await readJsonBody(req, 64 * 1024);
        const now = Date.now();
        const sponsorNick = String(body.sponsorNick || authCtx.admin.displayName || '官方运营组').trim().slice(0, 24) || '官方运营组';
        const message = String(body.message || '官方全城福利红包雨，速来抢柳币！').trim().slice(0, 32) || '官方全城福利红包雨，速来抢柳币！';
        const count = Math.max(1, Math.min(40, Math.floor(Number(body.count) || 15)));
        const totalAmount = Math.max(count, Math.min(500000, Math.floor(Number(body.totalAmount) || 1500)));
        const minPer = Number.isFinite(Number(body.minPer)) && Number(body.minPer) > 0 ? Math.floor(Number(body.minPer)) : undefined;
        const maxPer = Number.isFinite(Number(body.maxPer)) && Number(body.maxPer) > 0 ? Math.floor(Number(body.maxPer)) : undefined;
        const ttlSec = Math.max(60, Math.min(3600, Math.floor(Number(body.ttlSec) || 600)));
        const buffSec = Math.max(0, Math.min(600, Math.floor(Number(body.buffSec ?? 240))));
        const buffLabel = String(body.buffLabel || '官方鸿运 · 收益 +25%').trim().slice(0, 28);
        const rawSpots = Array.isArray(body.spots) && body.spots.length > 0
          ? body.spots.slice(0, 8)
          : [{
              district: String(body.district || '风情港亲水广场').trim().slice(0, 24) || '风情港亲水广场',
              x: Number.isFinite(Number(body.x)) ? Number(body.x) : -446,
              y: Number.isFinite(Number(body.y)) ? Number(body.y) : -2.18,
              z: Number.isFinite(Number(body.z)) ? Number(body.z) : 488,
            }];

        const drops = [];
        for (let i = 0; i < rawSpots.length; i++) {
          const sp = rawSpots[i] || {};
          const drop = api.spawn({
            tierId: rawSpots.length > 1 ? 'admin_city_rain' : 'admin_rain',
            sponsorId: `admin:${authCtx.admin.id}`,
            sponsorNick,
            district: String(sp.district || body.district || '百里柳江').trim().slice(0, 24),
            x: Number.isFinite(Number(sp.x)) ? Number(sp.x) : -446,
            y: Number.isFinite(Number(sp.y)) ? Number(sp.y) : -2.18,
            z: Number.isFinite(Number(sp.z)) ? Number(sp.z) : 488,
            message,
            totalAmount,
            count,
            minPer,
            maxPer,
            buffSec,
            buffLabel,
            ttlSec,
            now: now + i,
          });
          if (drop) drops.push(drop);
        }

        if (body.marquee !== false && drops.length > 0) {
          const grandCoins = drops.reduce((acc, d) => acc + (Number(d.totalAmount) || 0), 0);
          const grandCount = drops.reduce((acc, d) => acc + (Number(d.totalCount) || 0), 0);
          const locLabel = drops.length > 1 ? `全城 ${drops.length} 大地标` : drops[0].district;
          const marqueeText = String(body.marqueeText || '').trim().slice(0, 96)
            || `全城红包雨空降！「${sponsorNick}」在${locLabel}投放 ${grandCount} 枚福利红包（总额 ¥${grandCoins.toLocaleString('zh-CN')}）：${message}`;
          mp()?.broadcastMarquee?.({
            id: `admin_rp_mq_${now}`,
            text: marqueeText,
            accentColor: '#ff4d5a',
            durationSec: 18,
          });
        }

        audit(authCtx.admin, req, {
          module: 'world',
          action: 'red_packet_spawn',
          targetType: 'red_packet_rain',
          targetId: drops[0]?.id || '',
          summary: `投放 3D 红包雨「${sponsorNick}」×${drops.length}点（单点 ${count} 份 / ¥${totalAmount}）`,
          after: { sponsorNick, message, spots: drops.length, count, totalAmount, ttlSec },
        });
        return sendJson(res, 200, { ok: true, drop: drops[0] || null, drops });
      }

      const rpDelMatch = /^\/api\/admin\/world\/red-packets\/([^/]+)$/.exec(pathname);
      if (rpDelMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, ['treasures', 'world']);
        if (!authCtx) return;
        const id = decodeURIComponent(rpDelMatch[1]);
        const api = rpApi();
        const removed = Boolean(api?.remove?.(id));
        if (!removed) return sendJson(res, 404, { ok: false, error: '该波红包雨已结束或不存在' });
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'red_packet_remove',
          targetType: 'red_packet_rain',
          targetId: id,
          summary: `提前收回 3D 红包雨 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      // =====================================================================
      // 6B. Fireworks Director CMS, Playback Transport & Live DJ Trigger Deck
      // =====================================================================
      if (pathname === '/api/admin/fireworks/shows' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const now = Date.now();
        const shows = store.listFireworkShows();
        const active = store.getActiveFireworkShowPayload(now);
        const onlineCount = mp()?.getOnlineUsersMap?.()?.size ?? 0;
        return sendJson(res, 200, { ok: true, shows, active, onlineCount, serverNowMs: now });
      }

      if (pathname === '/api/admin/fireworks/shows' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const body = await readJsonBody(req, 512 * 1024);
        let basePayload = { ...body };
        if (body.duplicateFromId) {
          const srcShow = store.getFireworkShow(String(body.duplicateFromId));
          if (srcShow) {
            basePayload = {
              name: body.name || `${srcShow.name}（副本）`,
              subtitle: body.subtitle ?? srcShow.subtitle,
              enabled: body.enabled ?? true,
              scheduleMode: body.scheduleMode || 'manual',
              startAt: body.startAt ?? 0,
              dailyTime: body.dailyTime || srcShow.dailyTime,
              weekdays: body.weekdays ?? srcShow.weekdays,
              script: body.script || srcShow.script,
              isActiveSlot: Boolean(body.isActiveSlot),
            };
          }
        }
        const show = store.createFireworkShow(basePayload, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        const active = store.getActiveFireworkShowPayload();
        if (show.isActiveSlot) {
          mp()?.broadcastFireworkShowState?.(active);
        }
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_show_create',
          targetType: 'firework_show',
          targetId: show.id,
          summary: `新建烟花剧本「${show.name}」(${show.durationSec}s, ${show.script.acts.length} 幕)`,
          after: show,
        });
        return sendJson(res, 200, { ok: true, show, active });
      }

      const fwActivateMatch = /^\/api\/admin\/fireworks\/shows\/([^/]+)\/activate$/.exec(pathname);
      if (fwActivateMatch && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const id = decodeURIComponent(fwActivateMatch[1]);
        const show = store.activateFireworkShow(id, authCtx.admin.username);
        if (!show) return sendJson(res, 404, { ok: false, error: '烟花剧本不存在' });
        invalidatePublicCaches('bootstrap');
        const active = store.getActiveFireworkShowPayload();
        mp()?.broadcastFireworkShowState?.(active);
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_show_activate',
          targetType: 'firework_show',
          targetId: show.id,
          summary: `切换主演出烟花剧本为「${show.name}」`,
          after: active,
        });
        return sendJson(res, 200, { ok: true, show, active });
      }

      const fwShowMatch = /^\/api\/admin\/fireworks\/shows\/([^/]+)$/.exec(pathname);
      if (fwShowMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const id = decodeURIComponent(fwShowMatch[1]);
        const prev = store.getFireworkShow(id);
        if (!prev) return sendJson(res, 404, { ok: false, error: '烟花剧本不存在' });
        const body = await readJsonBody(req, 512 * 1024);
        const show = store.updateFireworkShow(id, body, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        const active = store.getActiveFireworkShowPayload();
        if (show.isActiveSlot || active?.runtime?.activeShowId === show.id) {
          mp()?.broadcastFireworkShowState?.(active);
        }
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_show_update',
          targetType: 'firework_show',
          targetId: show.id,
          summary: `保存烟花剧本「${show.name}」(${show.scheduleMode}, ${show.durationSec}s, ${show.script.acts.length} 幕)`,
          before: { name: prev.name, scheduleMode: prev.scheduleMode, startAt: prev.startAt, durationSec: prev.durationSec },
          after: { name: show.name, scheduleMode: show.scheduleMode, startAt: show.startAt, durationSec: show.durationSec },
        });
        return sendJson(res, 200, { ok: true, show, active });
      }

      if (fwShowMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const id = decodeURIComponent(fwShowMatch[1]);
        const result = store.deleteFireworkShow(id, authCtx.admin.username);
        if (!result.ok) {
          return sendJson(res, 400, { ok: false, error: result.error || '删除剧本失败' });
        }
        invalidatePublicCaches('bootstrap');
        const active = store.getActiveFireworkShowPayload();
        mp()?.broadcastFireworkShowState?.(active);
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_show_delete',
          targetType: 'firework_show',
          targetId: id,
          summary: `删除烟花剧本 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id, active });
      }

      if (pathname === '/api/admin/fireworks/playback' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const action = String(body.action || '').trim().toLowerCase();
        const now = Date.now();
        const prevPayload = store.getActiveFireworkShowPayload(now);
        const prevRt = prevPayload.runtime;
        const targetShowId = body.showId ? String(body.showId).trim() : prevRt.activeShowId;
        const targetShow = store.getFireworkShow(targetShowId) || prevPayload.show;
        if (!targetShow) {
          return sendJson(res, 404, { ok: false, error: '未找到可用的烟花剧本' });
        }

        let patch = { activeShowId: targetShow.id };
        const countdownSec = Math.max(0, Number(targetShow.script?.countdownSec ?? 10));

        if (action === 'start_now') {
          const offsetSec = Number.isFinite(Number(body.offsetSec)) ? Number(body.offsetSec) : -countdownSec;
          patch = {
            activeShowId: targetShow.id,
            mode: 'force_play',
            playbackStartMs: now,
            playbackOffsetSec: offsetSec,
            pausedAtSec: 0,
          };
        } else if (action === 'jump' || action === 'rehearsal_jump') {
          const offsetSec = Number.isFinite(Number(body.offsetSec)) ? Number(body.offsetSec) : 0;
          patch = {
            activeShowId: targetShow.id,
            mode: 'force_play',
            playbackStartMs: now,
            playbackOffsetSec: offsetSec,
            pausedAtSec: 0,
          };
        } else if (action === 'pause') {
          let curSec = Number(body.pausedAtSec);
          if (!Number.isFinite(curSec)) {
            if (prevRt.mode === 'force_play' && prevRt.playbackStartMs > 0) {
              curSec = (now - prevRt.playbackStartMs) / 1000 + (Number(prevRt.playbackOffsetSec) || 0);
            } else if (prevPayload.effectiveStartAtMs > 0) {
              curSec = (now - prevPayload.effectiveStartAtMs) / 1000;
            } else {
              curSec = 0;
            }
          }
          patch = {
            activeShowId: targetShow.id,
            mode: 'paused',
            pausedAtSec: Math.max(-60, Math.min(targetShow.durationSec, Math.round(curSec * 10) / 10)),
          };
        } else if (action === 'resume') {
          patch = {
            activeShowId: targetShow.id,
            mode: 'force_play',
            playbackStartMs: now,
            playbackOffsetSec: Number(prevRt.pausedAtSec) || 0,
            pausedAtSec: 0,
          };
        } else if (action === 'schedule') {
          patch = {
            activeShowId: targetShow.id,
            mode: 'scheduled',
            playbackStartMs: 0,
            playbackOffsetSec: 0,
            pausedAtSec: 0,
          };
        } else if (action === 'stop') {
          patch = {
            activeShowId: targetShow.id,
            mode: 'force_off',
            playbackStartMs: 0,
            playbackOffsetSec: 0,
            pausedAtSec: 0,
          };
        } else {
          return sendJson(res, 400, { ok: false, error: '无效的播控指令 action' });
        }

        const active = store.setFireworkShowRuntime(patch, authCtx.admin.username);
        invalidatePublicCaches('bootstrap');
        const delivered = mp()?.broadcastFireworkShowState?.(active) || 0;
        audit(authCtx.admin, req, {
          module: 'world',
          action: `firework_playback_${action}`,
          targetType: 'ops_config',
          targetId: 'firework_show',
          summary: `烟花播控指令 ${action}（剧本「${targetShow.name}」, mode=${active.runtime.mode}, offset=${active.runtime.playbackOffsetSec}s）`,
          before: prevRt,
          after: active.runtime,
        });
        return sendJson(res, 200, { ok: true, active, delivered });
      }

      if (pathname === '/api/admin/fireworks/cue' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'world');
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const cue = sanitizeLiveCue(body);
        const delivered = mp()?.broadcastFireworkCue?.(cue) || 0;
        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_live_cue',
          targetType: 'firework_cue',
          targetId: cue.id,
          summary: `实时点放烟花 [${cue.kind}]${cue.text ? `「${cue.text}」` : ''}（触达 ${delivered} 人）`,
          after: cue,
        });
        return sendJson(res, 200, { ok: true, cue, delivered });
      }

      if (pathname === '/api/admin/fireworks/launch-campaign' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['world', 'ads', 'announcements']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const now = Date.now();
        const headline = String(body.headline || '开服破千 · 今晚 21:00 柳江烟花盛典').trim().slice(0, 64);
        const subtitle = String(body.subtitle || '马鞍山观景台 / 风情港亲水广场 / 文惠桥观瀑 全服同步绽放').trim().slice(0, 120);
        const accentColor = /^#[0-9a-fA-F]{6}$/.test(String(body.accentColor || '').trim())
          ? String(body.accentColor).trim()
          : '#ccf73a';
        const durationHours = Math.max(1, Math.min(72, Number(body.durationHours) || 12));
        const endsAt = now + Math.round(durationHours * 3600 * 1000);
        const marqueeContent = String(
          body.marqueeContent ||
          `${headline}！${subtitle}，届时将开启文惠桥金色瀑布与里世界巨鲸联动！`
        ).trim().slice(0, 220);

        const slots = store.listAdSlots();
        const existingAdsRes = store.listAdCampaigns({ activeOnly: false, limit: 200 });
        const existingAds = Array.isArray(existingAdsRes) ? existingAdsRes : (existingAdsRes?.items || []);
        const existingById = new Map(existingAds.map((c) => [c.id, c]));
        let updatedAds = 0;
        for (const slot of slots) {
          const cid = `ad_fw_promo_${slot.id}`;
          const adPayload = {
            id: cid,
            slotId: slot.id,
            title: `烟花盛典预热 · ${slot.name}`,
            mediaType: 'text',
            headline,
            subtitle,
            accentColor,
            priority: 95,
            active: true,
            startsAt: now,
            endsAt,
          };
          if (existingById.has(cid)) {
            const u = store.updateAdCampaign(cid, adPayload);
            if (u) updatedAds++;
          } else {
            const c = store.createAdCampaign({ ...adPayload, createdBy: authCtx.admin.username });
            if (c?.ok) updatedAds++;
          }
        }

        const marqueeRecord = store.createAnnouncement({
          type: 'marquee',
          title: headline,
          content: marqueeContent,
          badge: '烟花盛典',
          active: true,
          startsAt: now,
          endsAt: now + 30 * 60 * 1000,
          createdBy: authCtx.admin.username,
        });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns(now));
        const delivered = mp()?.broadcastMarquee?.({
          id: marqueeRecord?.id || `mq_fw_${now.toString(36)}`,
          title: headline,
          content: marqueeContent,
          badge: '烟花盛典',
          durationSec: 45,
          createdAt: now,
        }) || 0;

        audit(authCtx.admin, req, {
          module: 'world',
          action: 'firework_launch_campaign',
          targetType: 'firework_campaign',
          targetId: 'citywide_promo',
          summary: `一键投放全城 ${updatedAds} 块 3D 大屏烟花预热 + 全服跑马灯（触达 ${delivered} 人）`,
          after: { headline, subtitle, updatedAds, endsAt, delivered },
        });
        return sendJson(res, 200, { ok: true, updatedAds, delivered, marquee: marqueeRecord });
      }

      if (pathname === '/api/admin/leaderboards' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['leaderboards', 'players', 'dashboard']);
        if (!authCtx) return;
        const boardId = (params.get('boardId') || params.get('board') || 'river_rush').trim();
        const subKey = (params.get('subKey') || '').trim();
        const rawPeriod = (params.get('periodKey') || params.get('period') || 'all').trim();
        const period = rawPeriod === 'all' || !rawPeriod ? 'all' : 'weekly';
        const limit = Math.max(1, Math.min(100, Math.floor(Number(params.get('limit') || 50))));
        const onlineMap = mp()?.getOnlineUsersMap?.() || null;
        const result = store.getLeaderboard({
          board: boardId,
          subKey,
          period,
          scope: 'global',
          limit,
          onlineMap,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '查询排行榜失败' });
        }
        return sendJson(res, 200, {
          ok: true,
          boardId: result.board,
          subKey: result.subKey,
          period: result.period,
          periodKey: result.periodKey,
          weekKey: result.weekKey,
          weekResetAt: result.weekResetAt,
          totalPlayers: result.totalPlayers,
          items: result.entries,
          entries: result.entries,
        });
      }

      if (pathname === '/api/admin/leaderboards/entry' && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'leaderboards');
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const boardId = body.boardId || params.get('boardId') || '';
        const subKey = body.subKey ?? params.get('subKey') ?? '';
        const rawPeriodKey = body.periodKey || params.get('periodKey') || 'all';
        const periodKey = rawPeriodKey === 'weekly' ? getShanghaiWeekInfo().weekKey : rawPeriodKey;
        const userId = body.userId || params.get('userId') || '';
        const reason = stripCleanText(body.reason || params.get('reason') || 'admin_removed', 200);
        const banUser = Boolean(body.banUser ?? (params.get('banUser') === '1'));
        const result = store.adminDeleteLeaderboardEntry({
          boardId,
          subKey,
          periodKey,
          userId,
          reason,
          operator: authCtx.admin.username,
          banUser,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '清除榜单记录失败' });
        }
        invalidatePublicCaches('leaderboard');
        mp()?.broadcastLeaderboardInvalidated?.(result.boardId);
        audit(authCtx.admin, req, {
          module: 'leaderboards',
          action: 'leaderboard_entry_delete',
          targetType: 'leaderboard_entry',
          targetId: `${result.boardId}:${result.periodKey}:${result.userId}`,
          summary: `清除排行榜 ${result.boardId}(${result.periodKey}) 玩家 ${result.userId} 记录并写入防复活排除${banUser ? ' + 全榜拉黑' : ''}`,
          after: result,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/leaderboards/exclusions' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'leaderboards');
        if (!authCtx) return;
        const result = store.adminListLeaderboardExclusions({
          boardId: params.get('boardId') || '',
          userId: params.get('userId') || '',
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/leaderboards/exclusions' && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'leaderboards');
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const boardId = body.boardId || params.get('boardId') || '';
        const subKey = body.subKey ?? params.get('subKey') ?? '';
        const rawPeriodKey = body.periodKey || params.get('periodKey') || 'all';
        const periodKey = rawPeriodKey === 'weekly' ? getShanghaiWeekInfo().weekKey : rawPeriodKey;
        const userId = body.userId || params.get('userId') || '';
        const result = store.adminRemoveLeaderboardExclusion({
          boardId,
          subKey,
          periodKey,
          userId,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '移除排除项失败' });
        }
        invalidatePublicCaches('leaderboard');
        audit(authCtx.admin, req, {
          module: 'leaderboards',
          action: 'leaderboard_exclusion_remove',
          targetType: 'leaderboard_exclusion',
          targetId: `${boardId}:${periodKey}:${userId}`,
          summary: `移除排行榜防复活排除项 ${boardId}/${periodKey}/${userId}`,
          after: result,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/leaderboards/settle' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'leaderboards');
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        if (!(await requireHighRiskConfirm(authCtx.admin, body, res))) return;
        const result = store.adminSettleLeaderboardSeason({
          boardId: body.boardId,
          subKey: body.subKey || '',
          periodKey: body.periodKey || 'weekly',
          title: body.title || '',
          rewardRules: Array.isArray(body.rewardRules) ? body.rewardRules : [],
          resetBoard: Boolean(body.resetBoard),
          operator: authCtx.admin.username,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '赛季结算失败' });
        }

        // 通知在线的获奖玩家查收奖励邮件
        const rewardedIds = new Set();
        const topEntries = result.season?.topEntries || [];
        const rules = result.season?.rewardRules || [];
        for (const rule of rules) {
          for (const e of topEntries) {
            if (e.rank >= rule.rankFrom && e.rank <= rule.rankTo) {
              rewardedIds.add(e.userId);
            }
          }
        }
        if (rewardedIds.size > 0) {
          mp()?.notifyNewMail?.({
            scope: 'targeted',
            targetUserIds: Array.from(rewardedIds),
            mailId: result.season.id,
            title: `${result.season.title} 奖励已发放到邮箱`,
          });
        }
        invalidatePublicCaches('leaderboard');
        mp()?.broadcastLeaderboardInvalidated?.(result.season?.boardId || body.boardId || 'all');

        audit(authCtx.admin, req, {
          module: 'leaderboards',
          action: 'leaderboard_season_settle',
          targetType: 'leaderboard_season',
          targetId: result.season.id,
          summary: `结算赛季「${result.season.title}」（发放邮件 ${result.mailsSentCount} 批 / 获奖 ${result.rewardedUsersCount} 人 / 清榜 ${result.resetCount} 条）`,
          after: {
            seasonId: result.season.id,
            boardId: result.season.boardId,
            periodKey: result.season.periodKey,
            mailsSentCount: result.mailsSentCount,
            rewardedUsersCount: result.rewardedUsersCount,
            resetCount: result.resetCount,
          },
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/leaderboards/seasons' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['leaderboards', 'dashboard']);
        if (!authCtx) return;
        const result = store.listLeaderboardSeasons({
          boardId: params.get('boardId') || '',
          limit: Number(params.get('limit') || 30),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // =====================================================================
      // 7. O2O Ad Screens, Media Upload, Merchants, Coupons & Analytics
      // =====================================================================
      if (pathname === '/api/admin/media/upload' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['media_upload', 'ads', 'o2o', 'ops']);
        if (!authCtx) return;
        return await handleMediaUpload(req, res, authCtx.admin);
      }

      if (pathname === '/api/admin/ads/slots' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const items = store.listAdSlots();
        return sendJson(res, 200, { ok: true, items });
      }

      const adSlotMatch = /^\/api\/admin\/ads\/slots\/([^/]+)$/.exec(pathname);
      if (adSlotMatch && (method === 'PATCH' || method === 'PUT')) {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const slotId = decodeURIComponent(adSlotMatch[1]);
        const body = await readJsonBody(req, 64 * 1024);
        const slot = store.updateAdSlot(slotId, body);
        if (!slot) return sendJson(res, 404, { ok: false, error: '广告屏位不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'ad_slot_update',
          targetType: 'ad_slot',
          targetId: slotId,
          summary: `更新 3D 广告屏位 ${slot.name} (enabled=${slot.enabled})`,
          after: slot,
        });
        return sendJson(res, 200, { ok: true, slot });
      }

      if (pathname === '/api/admin/ads/campaigns' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const result = store.listAdCampaigns({
          slotId: params.get('slotId') || '',
          activeOnly: parseOptionalBoolParam(params.get('activeOnly')) === true,
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/ads/campaigns' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        const result = store.createAdCampaign({
          ...body,
          createdBy: authCtx.admin.username,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '创建广告排期失败' });
        }
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'ad_campaign_create',
          targetType: 'ad_campaign',
          targetId: result.campaign.id,
          summary: `新建广告排期「${result.campaign.title || result.campaign.headline || result.campaign.id}」-> 屏位 ${result.campaign.slotId}`,
          after: result.campaign,
        });
        return sendJson(res, 200, result);
      }

      const adCampMatch = /^\/api\/admin\/ads\/campaigns\/([^/]+)$/.exec(pathname);
      if (adCampMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const id = decodeURIComponent(adCampMatch[1]);
        const body = await readJsonBody(req, 128 * 1024);
        const campaign = store.updateAdCampaign(id, body);
        if (!campaign) return sendJson(res, 404, { ok: false, error: '广告排期不存在或屏位无效' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'ad_campaign_update',
          targetType: 'ad_campaign',
          targetId: id,
          summary: `编辑广告排期 ${id} -> 屏位 ${campaign.slotId} (active=${campaign.active})`,
          after: campaign,
        });
        return sendJson(res, 200, { ok: true, campaign });
      }

      if (adCampMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o']);
        if (!authCtx) return;
        const id = decodeURIComponent(adCampMatch[1]);
        const deleted = store.deleteAdCampaign(id);
        if (!deleted) return sendJson(res, 404, { ok: false, error: '广告排期不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'ad_campaign_delete',
          targetType: 'ad_campaign',
          targetId: id,
          summary: `删除广告排期 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      if (pathname === '/api/admin/o2o/merchants' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'o2o');
        if (!authCtx) return;
        const result = store.listO2OMerchants({
          activeOnly: parseOptionalBoolParam(params.get('activeOnly')) === true,
          district: params.get('district') || '',
          search: params.get('search') || '',
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/o2o/merchants' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'o2o');
        if (!authCtx) return;
        const body = await readJsonBody(req, 128 * 1024);
        const result = store.createO2OMerchant({
          ...body,
          createdBy: authCtx.admin.username,
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '新建合作商户失败' });
        }
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'merchant_create',
          targetType: 'o2o_merchant',
          targetId: result.merchant.id,
          summary: `新增 O2O 合作商户「${result.merchant.name}」(${result.merchant.district})`,
          after: result.merchant,
        });
        return sendJson(res, 200, result);
      }

      const merchantMatch = /^\/api\/admin\/o2o\/merchants\/([^/]+)$/.exec(pathname);
      if (merchantMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'o2o');
        if (!authCtx) return;
        const id = decodeURIComponent(merchantMatch[1]);
        const body = await readJsonBody(req, 128 * 1024);
        const merchant = store.updateO2OMerchant(id, body);
        if (!merchant) return sendJson(res, 404, { ok: false, error: '合作商户不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'merchant_update',
          targetType: 'o2o_merchant',
          targetId: id,
          summary: `编辑合作商户「${merchant.name}」(active=${merchant.active})`,
          after: merchant,
        });
        return sendJson(res, 200, { ok: true, merchant });
      }

      if (merchantMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'o2o');
        if (!authCtx) return;
        const id = decodeURIComponent(merchantMatch[1]);
        const deleted = store.deleteO2OMerchant(id);
        if (deleted === null) return sendJson(res, 409, { ok: false, error: '已有领券流水，请改为下架以保留核销和对账记录' });
        if (!deleted) return sendJson(res, 404, { ok: false, error: '合作商户不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'merchant_delete',
          targetType: 'o2o_merchant',
          targetId: id,
          summary: `删除合作商户 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      if (pathname === '/api/admin/o2o/coupons/lookup' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const code = (params.get('code') || '').trim();
        if (!code) {
          return sendJson(res, 400, { ok: false, error: '请提供核销码 code' });
        }
        const claim = store.lookupCouponClaim(code);
        if (!claim) {
          return sendJson(res, 404, { ok: false, error: '未找到该核销码' });
        }
        return sendJson(res, 200, { ok: true, claim });
      }

      if (pathname === '/api/admin/o2o/coupons/redeem' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const result = store.redeemO2OCoupon(body.code || '', authCtx.admin.username);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '核销失败' });
        }
        if (result.userId) {
          mp()?.pushProfileSync?.(result.userId, {
            reason: 'coupon_redeemed',
            saveRevision: result.saveRevision || 0,
          });
        }
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'coupon_redeem',
          targetType: 'o2o_coupon_claim',
          targetId: result.claim?.code || body.code,
          summary: `核销优惠券 ${result.claim?.code || body.code}（${result.claim?.merchantName || ''} / 玩家 ${result.userId}）`,
          after: result.claim,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/admin/o2o/coupons' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const result = store.listO2OCoupons({
          merchantId: params.get('merchantId') || '',
          activeOnly: parseOptionalBoolParam(params.get('activeOnly')) === true,
          limit: Number(params.get('limit') || 100),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/admin/o2o/coupons' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 64 * 1024);
        const result = store.createO2OCoupon(body);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '新建优惠券失败' });
        }
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'coupon_create',
          targetType: 'o2o_coupon',
          targetId: result.coupon.id,
          summary: `新建优惠券「${result.coupon.title}」（商户 ${result.coupon.merchantId}）`,
          after: result.coupon,
        });
        return sendJson(res, 200, result);
      }

      const couponMatch = /^\/api\/admin\/o2o\/coupons\/([^/]+)$/.exec(pathname);
      if (couponMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const id = decodeURIComponent(couponMatch[1]);
        const body = await readJsonBody(req, 64 * 1024);
        const coupon = store.updateO2OCoupon(id, body);
        if (!coupon) return sendJson(res, 404, { ok: false, error: '优惠券不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'coupon_update',
          targetType: 'o2o_coupon',
          targetId: id,
          summary: `编辑优惠券「${coupon.title}」(active=${coupon.active})`,
          after: coupon,
        });
        return sendJson(res, 200, { ok: true, coupon });
      }

      if (couponMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, ['coupons', 'o2o']);
        if (!authCtx) return;
        const id = decodeURIComponent(couponMatch[1]);
        const deleted = store.deleteO2OCoupon(id);
        if (deleted === null) return sendJson(res, 409, { ok: false, error: '已有领券流水，请改为下架以保留核销和对账记录' });
        if (!deleted) return sendJson(res, 404, { ok: false, error: '优惠券不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastMerchants?.(store.getActiveO2OMerchants());
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'coupon_delete',
          targetType: 'o2o_coupon',
          targetId: id,
          summary: `删除优惠券 ${id}`,
        });
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      if (pathname === '/api/admin/o2o/analytics' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['analytics', 'o2o']);
        if (!authCtx) return;
        const days = Math.max(1, Math.min(90, Math.floor(Number(params.get('days') || 7))));
        const summary = store.getO2OAnalyticsSummary(days);
        return sendJson(res, 200, { ok: true, summary });
      }

      // =====================================================================
      // 7B. 消费生态 2.0 治理：市民包屏急停 / 市民烟花队列 / 桂B唯一靓号周拍管理
      // =====================================================================
      if (pathname === '/api/admin/ads/player-bookings' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o', 'moderation']);
        if (!authCtx) return;
        const items = store.listPlayerScreenBookings({ limit: 100 });
        return sendJson(res, 200, { ok: true, items, serverNowMs: Date.now() });
      }

      const stopBookingMatch = /^\/api\/admin\/ads\/player-bookings\/([^/]+)\/stop$/.exec(pathname);
      if (stopBookingMatch && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['ads', 'o2o', 'moderation']);
        if (!authCtx) return;
        const id = decodeURIComponent(stopBookingMatch[1]);
        const booking = store.stopPlayerScreenBooking(id, authCtx.admin.username);
        if (!booking) return sendJson(res, 404, { ok: false, error: '市民包屏记录不存在' });
        invalidatePublicCaches('bootstrap');
        mp()?.broadcastAdCampaigns?.(store.getActiveAdCampaigns(Date.now()));
        audit(authCtx.admin, req, {
          module: 'o2o',
          action: 'player_screen_stop',
          targetType: 'player_screen_booking',
          targetId: id,
          summary: `急停市民包屏「${booking.headline}」（${booking.userNick}）`,
          after: booking,
        });
        return sendJson(res, 200, { ok: true, booking });
      }

      if (pathname === '/api/admin/fireworks/player-orders' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['world', 'moderation']);
        if (!authCtx) return;
        const items = store.listPlayerFireworkOrders({ limit: 100 });
        return sendJson(res, 200, { ok: true, items, serverNowMs: Date.now() });
      }

      const stopFwOrderMatch = /^\/api\/admin\/fireworks\/player-orders\/([^/]+)\/stop$/.exec(pathname);
      if (stopFwOrderMatch && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['world', 'moderation']);
        if (!authCtx) return;
        const id = decodeURIComponent(stopFwOrderMatch[1]);
        const order = store.stopPlayerFireworkOrder(id, authCtx.admin.username);
        if (!order) return sendJson(res, 404, { ok: false, error: '市民烟花订单不存在' });
        audit(authCtx.admin, req, {
          module: 'fireworks',
          action: 'player_firework_stop',
          targetType: 'player_firework_order',
          targetId: id,
          summary: `拦截/急停市民烟花「${order.textContent || order.totem || order.packageId}」（${order.userNick}）`,
          after: order,
        });
        return sendJson(res, 200, { ok: true, order });
      }

      if (pathname === '/api/admin/plates/auctions' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['world', 'o2o', 'economy']);
        if (!authCtx) return;
        const items = store.listUniquePlateAuctions({ now: Date.now() });
        return sendJson(res, 200, { ok: true, items, serverNowMs: Date.now() });
      }

      if (pathname === '/api/admin/plates/auctions' && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['world', 'o2o', 'economy']);
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const result = store.adminCreateUniquePlateAuction(body);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '上架靓号失败' });
        }
        mp()?.broadcastPlateAuctionUpdate?.(result.plate);
        audit(authCtx.admin, req, {
          module: 'economy',
          action: 'plate_auction_create',
          targetType: 'unique_plate',
          targetId: result.plate.id,
          summary: `上架全服唯一靓号拍卖 ${result.plate.plateText}（起拍 ¥${result.plate.startPrice}）`,
          after: result.plate,
        });
        return sendJson(res, 200, result);
      }

      const plateActionMatch = /^\/api\/admin\/plates\/auctions\/([^/]+)\/action$/.exec(pathname);
      if (plateActionMatch && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['world', 'o2o', 'economy']);
        if (!authCtx) return;
        const id = decodeURIComponent(plateActionMatch[1]);
        const body = await readJsonBody(req, 16 * 1024);
        const action = body.action === 'cancel' ? 'cancel' : 'settle';
        const result = store.adminSettleOrCancelUniquePlate(id, action, authCtx.admin.username);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '操作失败' });
        }
        if (result.plate) {
          mp()?.broadcastPlateAuctionUpdate?.(result.plate);
          if (result.plate.ownerUserId) {
            mp()?.notifyNewMail?.({
              scope: 'targeted',
              targetUserIds: [result.plate.ownerUserId],
              title: `恭喜拍得全服唯一靓号【${result.plate.plateText}】！`,
            });
          }
        }
        audit(authCtx.admin, req, {
          module: 'economy',
          action: action === 'cancel' ? 'plate_auction_cancel' : 'plate_auction_settle',
          targetType: 'unique_plate',
          targetId: id,
          summary: `${action === 'cancel' ? '取消靓号拍卖' : '立即落槌结算靓号'} ${result.plate?.plateText || id}`,
          after: result.plate,
        });
        return sendJson(res, 200, result);
      }

      // =====================================================================
      // 7C. 反刷币异常富豪核查与一键财富清洗（Wealth Anomaly Inspector & Sanitizer）
      // =====================================================================
      if (pathname === '/api/admin/security/wealth-anomalies' && method === 'GET') {
        const authCtx = requireAdmin(req, res, ['players', 'players_mod', 'moderation', 'audit_read']);
        if (!authCtx) return;
        const limit = Math.max(1, Math.min(200, Math.floor(Number(params.get('limit') || 60))));
        const logLimit = Math.max(1, Math.min(200, Math.floor(Number(params.get('logLimit') || 80))));
        const report = store.getWealthAnomalyReport({ limit, logLimit, now: Date.now() });
        return sendJson(res, 200, { ok: true, ...report });
      }

      const sanitizeWealthMatch = /^\/api\/admin\/players\/([^/]+)\/sanitize-wealth$/.exec(pathname);
      if (sanitizeWealthMatch && method === 'POST') {
        const authCtx = requireAdmin(req, res, ['players']);
        if (!authCtx) return;
        const id = decodeURIComponent(sanitizeWealthMatch[1]);
        const body = await readJsonBody(req, 64 * 1024);
        if (!(await requireHighRiskConfirm(authCtx.admin, body, res))) return;

        const beforeDetail = store.adminGetPlayerDetail(id);
        const result = store.adminSanitizePlayerWealth(id, {
          coins: body.coins !== undefined && body.coins !== '' ? Number(body.coins) : null,
          resetVehicles: Boolean(body.resetVehicles),
          unlockedVehicles: Array.isArray(body.unlockedVehicles) ? body.unlockedVehicles : null,
          resetXp: body.resetXp !== undefined && body.resetXp !== '' ? Number(body.resetXp) : null,
          excludeNetWorth: Boolean(body.excludeNetWorth || body.leaderboardExcluded),
          note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : '异常财富核查清洗',
          actor: authCtx.admin.username,
          now: Date.now(),
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '财富清洗失败' });
        }

        mp()?.pushProfileSync?.(id, {
          reason: 'wealth_sanitized',
          saveRevision: result.saveRevision || 0,
        });
        mp()?.broadcastLeaderboardInvalidated?.('net_worth');
        invalidatePublicCaches('leaderboard');

        audit(authCtx.admin, req, {
          module: 'players',
          action: 'player_sanitize_wealth',
          targetType: 'player',
          targetId: id,
          summary: `财富清洗「${result.username}」(${result.residentNo || id})：身价 ¥${result.prevNetWorth} -> ¥${result.nextNetWorth}${result.leaderboardExcluded ? ' · 已移除富豪榜' : ''}`,
          before: {
            coins: result.prevCoins,
            netWorth: result.prevNetWorth,
            unlockedVehicles: beforeDetail?.save?.progress?.unlockedVehicles || [],
          },
          after: {
            coins: result.nextCoins,
            netWorth: result.nextNetWorth,
            unlockedVehicles: result.unlockedVehicles,
            leaderboardExcluded: result.leaderboardExcluded,
            saveRevision: result.saveRevision,
          },
        });
        return sendJson(res, 200, result);
      }

      // =====================================================================
      // 8. 地图地名标注管理（新增 / 编辑 / 删除 + 权限与审计）
      // =====================================================================
      if (pathname === '/api/admin/map/annotations' && method === 'GET') {
        const authCtx = requireAdmin(req, res, 'map_annotations');
        if (!authCtx) return;
        const result = store.listMapAnnotations({
          search: params.get('search') || '',
          category: params.get('category') || '',
          visible: parseOptionalBoolParam(params.get('visible')),
          limit: Number(params.get('limit') || 500),
          offset: Number(params.get('offset') || 0),
        });
        return sendJson(res, 200, {
          ok: true,
          ...result,
          bounds: PLINTH_BOUNDS,
          permissions: getPermissionsForRole(authCtx.admin.role),
        });
      }

      if (pathname === '/api/admin/map/annotations' && method === 'POST') {
        const authCtx = requireAdmin(req, res, 'map_annotations_edit');
        if (!authCtx) return;
        const body = await readJsonBody(req, 32 * 1024);
        const x = Number(body.x);
        const z = Number(body.z);
        if (
          !Number.isFinite(x) || !Number.isFinite(z) ||
          x < PLINTH_BOUNDS.minX || x > PLINTH_BOUNDS.maxX ||
          z < PLINTH_BOUNDS.minZ || z > PLINTH_BOUNDS.maxZ
        ) {
          return sendJson(res, 400, {
            ok: false,
            error: `坐标须落在当前地图范围内 X[${PLINTH_BOUNDS.minX},${PLINTH_BOUNDS.maxX}] Z[${PLINTH_BOUNDS.minZ},${PLINTH_BOUNDS.maxZ}]`,
          });
        }
        const result = store.createMapAnnotation(body, { createdBy: authCtx.admin.username });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '新增地名标注失败' });
        }
        audit(authCtx.admin, req, {
          module: 'map_annotations',
          action: 'annotation_create',
          targetType: 'map_annotation',
          targetId: result.annotation.id,
          summary: `新增地图地名标注「${result.annotation.name}」(${result.annotation.category}, ${result.annotation.x}, ${result.annotation.z})`,
          after: result.annotation,
        });
        return sendJson(res, 200, result);
      }

      const mapAnnMatch = /^\/api\/admin\/map\/annotations\/([^/]+)$/.exec(pathname);
      if (mapAnnMatch && (method === 'PUT' || method === 'PATCH')) {
        const authCtx = requireAdmin(req, res, 'map_annotations_edit');
        if (!authCtx) return;
        const id = decodeURIComponent(mapAnnMatch[1]);
        const body = await readJsonBody(req, 32 * 1024);
        const before = store.getMapAnnotation(id);
        if (!before) return sendJson(res, 404, { ok: false, error: '地名标注不存在' });
        if (body.x !== undefined || body.z !== undefined) {
          const x = Number(body.x !== undefined ? body.x : before.x);
          const z = Number(body.z !== undefined ? body.z : before.z);
          if (
            !Number.isFinite(x) || !Number.isFinite(z) ||
            x < PLINTH_BOUNDS.minX || x > PLINTH_BOUNDS.maxX ||
            z < PLINTH_BOUNDS.minZ || z > PLINTH_BOUNDS.maxZ
          ) {
            return sendJson(res, 400, {
              ok: false,
              error: `坐标须落在当前地图范围内 X[${PLINTH_BOUNDS.minX},${PLINTH_BOUNDS.maxX}] Z[${PLINTH_BOUNDS.minZ},${PLINTH_BOUNDS.maxZ}]`,
            });
          }
        }
        const result = store.updateMapAnnotation(id, body, { updatedBy: authCtx.admin.username });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, error: result.error || '编辑地名标注失败' });
        }
        audit(authCtx.admin, req, {
          module: 'map_annotations',
          action: 'annotation_update',
          targetType: 'map_annotation',
          targetId: id,
          summary: `编辑地图地名标注「${result.annotation.name}」`,
          before,
          after: result.annotation,
        });
        return sendJson(res, 200, result);
      }

      if (mapAnnMatch && method === 'DELETE') {
        const authCtx = requireAdmin(req, res, 'map_annotations_edit');
        if (!authCtx) return;
        const id = decodeURIComponent(mapAnnMatch[1]);
        const result = store.deleteMapAnnotation(id);
        if (!result.ok) {
          return sendJson(res, result.status || 404, { ok: false, error: result.error || '地名标注不存在' });
        }
        audit(authCtx.admin, req, {
          module: 'map_annotations',
          action: 'annotation_delete',
          targetType: 'map_annotation',
          targetId: id,
          summary: `删除地图地名标注「${result.annotation.name}」`,
          before: result.annotation,
        });
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { ok: false, error: '后台 API 路径不存在' });
    } catch (err) {
      if (err instanceof URIError) {
        return sendJson(res, 400, { ok: false, error: '无效的 URL 编码' });
      }
      const code = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
      const message = code >= 500 ? '服务器内部错误' : err.message || '请求无效';
      if (code >= 500) console.error('[AdminService] Error:', method, pathname, err);
      return sendJson(res, code, { ok: false, error: message });
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(countdownTimer);
  }

  return {
    handleRequest,
    getBuildVersion: resolveBuildVersion,
    close,
  };
}

export default createAdminService;
