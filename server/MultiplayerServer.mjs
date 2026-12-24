import { createArcadeRooms, inShootingLane } from './ArcadeRooms.mjs';
import { venueStreetSave } from '../src/game/VenueReturn.js';
import { getAquariumMaxSlots } from '../src/game/EconomyCatalog.js';
import { WebSocketServer, WebSocket } from 'ws';
import { NET_FLAG_FISHING, REST_RAIL, REST_TABLE, restFromFlags } from '../src/net/NetSyncFlags.js';
import { journeyTitle } from '../src/game/CityNotes.js';
import { DRAGON_CITY_TRADES_ENABLED } from '../src/game/trades/TradeAvailability.js';
import { createTradeService } from './TradeService.mjs';
import { createPoolManager } from './PoolManager.mjs';
import { createCityMeetups } from './CityMeetups.mjs';
import { AoiGrid } from './AoiGrid.mjs';
import { createWeatherDirector, parseWeatherRequest, WEATHER_STORE_KEY } from './WeatherDirector.mjs';
import { getClientIp, isLoopbackRateExempt } from './AuthService.mjs';
import { makeSafeResidentName } from './ContentModeration.mjs';
import {
  CORE_VENUE_PROTECTION_ZONES,
  findZoneBlockingVehicle,
} from '../src/game/VenueProtectionZones.js';

/**
 * 网上柳州（LIUZHOU ONLINE）· 200-CCU AOI WebSocket 多人联机服务器（MultiplayerServer）
 *
 * - 挂载到现有 HTTP Server 的 `/ws` 路径（无需额外端口，兼容反向代理与 WSS）
 * - 支持 Token 实名居民登录（对接 AuthService）与匿名游客无缝混排联机
 * - 150m 空间网格 AOI（3×3 邻域最多 40 人 + 迟滞防抖 + 1802 私人室内隔离）
 * - 10Hz/自适应人群降频增量同步 + 元组预序列化缓存（200 人同广场稳定控在 8–12 Mbps 内）
 * - 每 IP 并发 WS 限流（默认 8 连接/IP，本机压力测试环回豁免）+ 慢连接 1MB 自动熔断
 * - 实时位置脏表：每 10 秒批量事务落盘 + 顶号/优雅停服立即落盘（防掉线风暴写放大）
 */

const ALLOWED_ACTS = new Set(['idle', 'walk', 'run', 'jump', 'drive', 'emote']);
const ALLOWED_INTERACTS = new Set(['wave', 'like', 'noodle', 'honk']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_OUTBOUND_PACKET_BYTES = 64 * 1024;
const MAX_CRITICAL_OUTBOUND_BYTES = 256 * 1024;
const MAX_STATE_BUFFERED_BYTES = 256 * 1024;
const MAX_STALLED_BUFFERED_BYTES = 1024 * 1024; // 1MB 慢客户端熔断阈值
const DEFAULT_MAX_CONNECTIONS = 500;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 32;
const DEFAULT_MAX_GUEST_CONNECTIONS_PER_IP = 12;
const AOI_MAX_JOINS_PER_TICK = 8;
const AOI_EXTREME_MAX_JOINS_PER_TICK = 4;
const DEFAULT_CLIENT_MAX_NEARBY = 28;
const DEVICE_TIER_NEARBY_LIMITS = Object.freeze({
  mobile: 16,
  balanced: 24,
  high: 40,
});
const GUEST_AUTO_WELCOME_MS = 120;
const AUTH_HELLO_TIMEOUT_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 20000;
const WORLD_ENV_HEARTBEAT_MS = 30000;
const RESUME_SAVED_STATE_WINDOW_MS = 5 * 60 * 1000; // 5 分钟内短时刷新留原地，超时或主动登出回 1802 室醒来
const DEFAULT_WORLD_CYCLE_SEC = 2880;
const DEFAULT_WORLD_INITIAL_HOURS = 15.6;

const CROWD_MEDIUM_DENSITY = 60;
const CROWD_HIGH_DENSITY = 120;
const CROWD_EXTREME_DENSITY = 160;
const CROWD_ULTRA_DENSITY = 260;
const CROWD_TIER_HYSTERESIS = 15;
const CROWD_FULL_RATE_COUNT = 16;
const CROWD_EXTREME_FULL_RATE_COUNT = 12;
const CROWD_EXTREME_NEARBY_CAPS = Object.freeze({
  mobile: 16,
  balanced: 22,
  high: 26,
  default: 26,
});
const CROWD_ULTRA_NEARBY_CAPS = Object.freeze({
  mobile: 14,
  balanced: 20,
  high: 24,
  default: 24,
});
const MAX_NEARBY_EVENT_RECIPIENTS = 48;
const MAX_NEARBY_EVENT_RECIPIENTS_CROWD = 32;
const RECENT_INTERACT_TTL_MS = 30000;
const RECENT_INTERACT_MAX_PEERS = 6;
const RED_PACKET_CLAIM_COALESCE_MS = 350;
const LEADERBOARD_INVALIDATE_COALESCE_MS = 1500;
const FLUSH_CHUNK_SIZE = 45;

const MAP_PLAYERS_MAX = 80;
const MAP_PLAYERS_CACHE_TTL_MS = 1500;
const EMPTY_MAP_PLAYERS_JSON = '{"ok":true,"count":0,"players":[]}';
const EMPTY_MAP_PLAYERS_BUF = Buffer.from(EMPTY_MAP_PLAYERS_JSON, 'utf8');

const RUSH_MAX_PLAYERS = 24;
const RUSH_ACTION_COOLDOWN_MS = 1000;
const RUSH_VENUE_X = -300;
const RUSH_VENUE_Z = 600;
const RUSH_BROADCAST_RADIUS_SQ = 350 * 350;

const SG_ALLOWED_TIPS = new Set([10, 50]);
const SG_TIP_COOLDOWN_MS = 10000;
const SG_TIP_PAIR_COOLDOWN_MS = 30000;
const SG_TIP_DAILY_SENDER_CAP = 500;
const SG_TIP_DAILY_PAIR_CAP = 200;
const SG_TIP_DAILY_RECEIVER_CAP = 1500;
const SG_RECORD_COOLDOWN_MS = 5000;
const SG_REGION_BROADCAST_RADIUS = 500;
const SG_LOBBY_SUB_TTL_MS = 120 * 1000;

const OTHERWORLD_MODES = new Set(['auto', 'force_on', 'force_off']);
const MAX_CHAT_LOG_ENTRIES = 300;
const OPS_DYNAMIC_CACHE_TTL_MS = 2000;
const METRICS_INTERVAL_MS = 2000;
const ONLINE_PEAK_INTERVAL_MS = 60000;
const MAINTENANCE_KICK_GRACE_MS = 600;

const DEFAULT_OPS_MAINTENANCE = Object.freeze({
  enabled: false,
  title: '系统停服维护中',
  message: '正在进行版本更新与优化，请稍后再试。',
  etaText: '',
  scheduledAtMs: 0,
  countdownEndsAtMs: 0,
  whitelistUserIds: Object.freeze([]),
  whitelistUsernames: Object.freeze(['xiexiong']),
  whitelistIps: Object.freeze(['127.0.0.1', '::1']),
  kickTriggeredAtMs: 0,
});

const DEFAULT_OPS_FEATURE_FLAGS = Object.freeze({
  stall: true,
  fishing: true,
  ring_toss: true,
  street_games: true,
  river_rush: true,
  treasure_radar: true,
  otherworld: true,
  chat_world: true,
  chat_nearby: true,
  shop: true,
  leaderboard: true,
  monorail: true,
  schools: true,
  speed_traps: true,
  o2o_coupons: false,
});

const DEFAULT_OPS_ECONOMY = Object.freeze({
  globalCoinMult: 1,
  globalXpMult: 1,
  fishingRareBonusPct: 0,
  byCategory: Object.freeze({
    stall: 1,
    fishing: 1,
    ringtoss: 1,
    riverrush: 1,
    speedtrap: 1,
    drift: 1,
    explore: 1,
    boardgames: 1,
  }),
});

const DEFAULT_OPS_VERSION = Object.freeze({
  latestVersion: '',
  minVersion: '',
  message: '发现新版本，建议保存进度后刷新页面获取最新内容。',
  forceRefresh: false,
});

const DEFAULT_OPS_SPONSOR = Object.freeze({
  enabled: true,
  badge: '为爱发电 · 完全自愿',
  ctaLabel: '请作者嗦碗粉',
  ctaOpenLabel: '收起赞助码',
  message: '《网上柳州》全程免费无内购，靠作者个人自费租服务器维持运行。如果你在这里逛得开心，欢迎随缘帮服务器续续命——完全不强制，直接点下面开心进城玩就好！',
  promiseText: '不设门槛 · 一份心意也是莫大鼓励 · 全部玩法永久免费开放',
  footnote: '所有赞助仅用于续费香港服务器、带宽扩容与更多柳州地标开发，感谢每一份善意。',
  wechatQrUrl: '',
  wechatHint: '微信扫码 · 随缘请嗦碗粉',
  alipayQrUrl: '',
  alipayHint: '支付宝扫码 · 帮服务器续一天',
});

function normalizeIpSimple(raw) {
  if (typeof raw !== 'string') return '';
  let ip = raw.trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function sanitizeStringList(raw, { lower = false, normalizeIp = false, maxItems = 256, maxLen = 128 } = {}) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length && out.length < maxItems; i++) {
    let val = typeof raw[i] === 'string' ? raw[i].trim() : String(raw[i] ?? '').trim();
    if (!val) continue;
    if (normalizeIp) val = normalizeIpSimple(val);
    if (lower) val = val.toLowerCase();
    val = val.slice(0, maxLen);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function normalizeMaintenanceConfig(raw, base = DEFAULT_OPS_MAINTENANCE) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fallback = base && typeof base === 'object' ? base : DEFAULT_OPS_MAINTENANCE;
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(fallback.enabled),
    title: typeof src.title === 'string' ? src.title.trim().slice(0, 120) : String(fallback.title || ''),
    message: typeof src.message === 'string' ? src.message.trim().slice(0, 500) : String(fallback.message || ''),
    etaText: typeof src.etaText === 'string' ? src.etaText.trim().slice(0, 120) : String(fallback.etaText || ''),
    scheduledAtMs: src.scheduledAtMs !== undefined
      ? Math.max(0, Math.floor(Number(src.scheduledAtMs) || 0))
      : Math.max(0, Math.floor(Number(fallback.scheduledAtMs) || 0)),
    countdownEndsAtMs: src.countdownEndsAtMs !== undefined
      ? Math.max(0, Math.floor(Number(src.countdownEndsAtMs) || 0))
      : Math.max(0, Math.floor(Number(fallback.countdownEndsAtMs) || 0)),
    whitelistUserIds: src.whitelistUserIds !== undefined
      ? sanitizeStringList(src.whitelistUserIds)
      : sanitizeStringList(fallback.whitelistUserIds),
    whitelistUsernames: src.whitelistUsernames !== undefined
      ? sanitizeStringList(src.whitelistUsernames, { lower: true })
      : sanitizeStringList(fallback.whitelistUsernames, { lower: true }),
    whitelistIps: src.whitelistIps !== undefined
      ? sanitizeStringList(src.whitelistIps, { normalizeIp: true })
      : sanitizeStringList(fallback.whitelistIps, { normalizeIp: true }),
    kickTriggeredAtMs: src.kickTriggeredAtMs !== undefined
      ? Math.max(0, Math.floor(Number(src.kickTriggeredAtMs) || 0))
      : Math.max(0, Math.floor(Number(fallback.kickTriggeredAtMs) || 0)),
  };
}

function serializePublicMaintenance(m) {
  const src = m && typeof m === 'object' ? m : DEFAULT_OPS_MAINTENANCE;
  return {
    enabled: Boolean(src.enabled),
    title: String(src.title || ''),
    message: String(src.message || ''),
    etaText: String(src.etaText || ''),
    scheduledAtMs: Number(src.scheduledAtMs) || 0,
    countdownEndsAtMs: Number(src.countdownEndsAtMs) || 0,
    kickTriggeredAtMs: Number(src.kickTriggeredAtMs) || 0,
  };
}

function normalizeFeatureFlags(raw, base = DEFAULT_OPS_FEATURE_FLAGS) {
  const out = { ...(base && typeof base === 'object' ? base : DEFAULT_OPS_FEATURE_FLAGS) };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof k !== 'string' || !k || k.length > 64 || FORBIDDEN_KEYS.has(k)) continue;
      out[k] = Boolean(v);
    }
  }
  return out;
}

function normalizeEconomyConfig(raw, base = DEFAULT_OPS_ECONOMY) {
  const fallback = base && typeof base === 'object' ? base : DEFAULT_OPS_ECONOMY;
  const src = raw && typeof raw === 'object' ? raw : {};
  const clampMult = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(20, Math.round(n * 100) / 100) : def;
  };
  const byCategory = { ...(fallback.byCategory || DEFAULT_OPS_ECONOMY.byCategory) };
  if (src.byCategory && typeof src.byCategory === 'object' && !Array.isArray(src.byCategory)) {
    for (const [k, v] of Object.entries(src.byCategory)) {
      if (typeof k !== 'string' || !k || k.length > 48 || FORBIDDEN_KEYS.has(k)) continue;
      byCategory[k] = clampMult(v, byCategory[k] ?? 1);
    }
  }
  const rawRare = Number(src.fishingRareBonusPct);
  const fishingRareBonusPct = src.fishingRareBonusPct !== undefined && Number.isFinite(rawRare)
    ? Math.max(-50, Math.min(500, Math.round(rawRare * 10) / 10))
    : (Number(fallback.fishingRareBonusPct) || 0);
  return {
    globalCoinMult: src.globalCoinMult !== undefined ? clampMult(src.globalCoinMult, 1) : clampMult(fallback.globalCoinMult, 1),
    globalXpMult: src.globalXpMult !== undefined ? clampMult(src.globalXpMult, 1) : clampMult(fallback.globalXpMult, 1),
    fishingRareBonusPct,
    byCategory,
  };
}

function normalizeVersionConfig(raw, base = DEFAULT_OPS_VERSION) {
  const fallback = base && typeof base === 'object' ? base : DEFAULT_OPS_VERSION;
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    latestVersion: typeof src.latestVersion === 'string' ? src.latestVersion.trim().slice(0, 64) : String(fallback.latestVersion || ''),
    minVersion: typeof src.minVersion === 'string' ? src.minVersion.trim().slice(0, 64) : String(fallback.minVersion || ''),
    message: typeof src.message === 'string' ? src.message.trim().slice(0, 300) : String(fallback.message || ''),
    forceRefresh: src.forceRefresh !== undefined ? Boolean(src.forceRefresh) : Boolean(fallback.forceRefresh),
  };
}

function normalizeSponsorConfig(raw, base = DEFAULT_OPS_SPONSOR) {
  const fallback = base && typeof base === 'object' ? base : DEFAULT_OPS_SPONSOR;
  const src = raw && typeof raw === 'object' ? raw : {};
  const cleanUrl = (v, fb) => {
    const s = typeof v === 'string' ? v.trim().slice(0, 512) : (v === undefined ? String(fb || '') : '');
    if (!s) return '';
    return s.startsWith('/media/uploads/') || s.startsWith('/public/') || /^https?:\/\//i.test(s) ? s : '';
  };
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(fallback.enabled),
    badge: typeof src.badge === 'string' ? src.badge.trim().slice(0, 40) : String(fallback.badge || ''),
    ctaLabel: typeof src.ctaLabel === 'string' ? src.ctaLabel.trim().slice(0, 24) : String(fallback.ctaLabel || ''),
    ctaOpenLabel: typeof src.ctaOpenLabel === 'string' ? src.ctaOpenLabel.trim().slice(0, 24) : String(fallback.ctaOpenLabel || ''),
    message: typeof src.message === 'string' ? src.message.trim().slice(0, 360) : String(fallback.message || ''),
    promiseText: typeof src.promiseText === 'string' ? src.promiseText.trim().slice(0, 120) : String(fallback.promiseText || ''),
    footnote: typeof src.footnote === 'string' ? src.footnote.trim().slice(0, 200) : String(fallback.footnote || ''),
    wechatQrUrl: cleanUrl(src.wechatQrUrl, fallback.wechatQrUrl),
    wechatHint: typeof src.wechatHint === 'string' ? src.wechatHint.trim().slice(0, 60) : String(fallback.wechatHint || ''),
    alipayQrUrl: cleanUrl(src.alipayQrUrl, fallback.alipayQrUrl),
    alipayHint: typeof src.alipayHint === 'string' ? src.alipayHint.trim().slice(0, 60) : String(fallback.alipayHint || ''),
  };
}

function getShanghaiDayKey(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function isOtherworldWindow(nowMs = Date.now()) {
  const m = new Date(nowMs).getMinutes();
  return m >= 0 && m < 8;
}

const COORD_LIMIT_XZ = 4800;
const COORD_MIN_Y = -50;
const COORD_MAX_Y = 600;

function r1(n) {
  return Math.round(n * 10) / 10;
}

function r2(n) {
  return Math.round(n * 100) / 100;
}

function r3(n) {
  return Math.round(n * 1000) / 1000;
}

function clamp(n, min, max) {
  return n < min ? min : n > max ? max : n;
}

function stripUnsafeText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeNick(raw, fallback) {
  const cleaned = stripUnsafeText(raw, 24);
  return cleaned || fallback;
}

function sanitizeGender(raw, fallback = 'male') {
  return raw === 'female' ? 'female' : raw === 'male' ? 'male' : fallback;
}

function sanitizeAvatar(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 44) break;
    if (typeof k !== 'string' || k.length === 0 || k.length > 32 || FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      count++;
    } else if (typeof v === 'boolean') {
      out[k] = v;
      count++;
    } else if (typeof v === 'string') {
      out[k] = stripUnsafeText(v, 32);
      count++;
    }
  }
  return out;
}

function sanitizeVehicle(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return null;
  const cleaned = stripUnsafeText(raw, 32);
  return cleaned || null;
}

const VEHICLE_MAX_SEATS = Object.freeze({
  ninebot: 2,
  motocompo: 1,
  supercub: 2,
  vespa: 2,
  cb400: 2,
  fatboy: 2,
  ninjah2: 1,
  kaneda: 1,
  miniev: 4,
  nightvan: 2,
  flowertruck: 2,
  e100: 2,
  yepcamp: 4,
  rx7: 2,
  r34: 4,
  countach: 2,
  nvision74: 2,
  citymoto: 4,
  silvershuttle: 2,
  ae86: 4,
});

function getVehicleMaxSeats(vehId) {
  if (!vehId) return 0;
  return Object.hasOwn(VEHICLE_MAX_SEATS, vehId) ? VEHICLE_MAX_SEATS[vehId] : 2;
}

function sanitizeFlags(raw, maxMask = 0x3fffffff) {
  if (raw === null || raw === undefined) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return (Math.floor(n) >>> 0) & maxMask;
}

function sanitizeNinebotMods(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break;
    if (typeof k !== 'string' || k.length === 0 || k.length > 32 || FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      count++;
    } else if (typeof v === 'boolean') {
      out[k] = v;
      count++;
    } else if (typeof v === 'string') {
      out[k] = stripUnsafeText(v, 32);
      count++;
    }
  }
  return count > 0 ? out : null;
}

function sanitizeParkedVehicles(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out = [];
  for (let i = 0; i < raw.length && out.length < 2; i++) {
    const item = raw[i];
    if (!Array.isArray(item) || item.length < 5) continue;
    const vid = sanitizeVehicle(item[0]);
    const x = parseFiniteCoord(item[1]);
    const y = parseFiniteCoord(item[2]);
    const z = parseFiniteCoord(item[3]);
    const yaw = parseFiniteCoord(item[4]);
    if (!vid || x === null || y === null || z === null || yaw === null) continue;
    const pf = item.length >= 6 ? sanitizeFlags(item[5], 0xff) : 0;
    const cx = r2(clamp(x, -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
    const cy = r2(clamp(y, COORD_MIN_Y, COORD_MAX_Y));
    const cz = r2(clamp(z, -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
    const cyaw = r2(yaw);
    // 服务端净空兜底：禁止任何停放车辆（含旧缓存客户端/改包）广播停放在钓场及场馆入口净空区内
    if (
      findZoneBlockingVehicle(CORE_VENUE_PROTECTION_ZONES, cx, cz, vid, cyaw, cy, {
        accessoryOpen: Boolean(pf & 0x04),
      })
    ) {
      continue;
    }
    const tuple = [vid, cx, cy, cz, cyaw];
    if (pf > 0) tuple.push(pf);
    out.push(tuple);
  }
  return out;
}

function sanitizeAct(raw) {
  return typeof raw === 'string' && ALLOWED_ACTS.has(raw) ? raw : 'idle';
}

function sanitizeSeat(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 8 ? n : null;
}

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function serializeSelf(client) {
  return {
    id: client.id,
    userId: client.userId,
    nick: client.nick,
    residentNo: client.residentNo,
    role: client.role,
    guest: client.guest,
    cityWalk: true,
    avatar: client.avatar,
    gender: client.gender,
  };
}

const COMPACT_DEFAULT_STRINGS = new Set(['', 'none', 'stock', 'default']);

function pickCompactString(raw, key, maxLen = 40, defaults = COMPACT_DEFAULT_STRINGS) {
  const v = raw[key];
  if (typeof v !== 'string') return '';
  const cleaned = v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, maxLen);
  if (!cleaned || defaults.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

// 头顶只显示存档里已佩戴的固定手记称号。普通装扮包不能覆盖服务器选定的这一个字段。
function visibleCosmetics(client) {
  return client.journeyTitle
    ? {...client.cosmetics, journeyTitle:client.journeyTitle}
    : client.cosmetics;
}

function sanitizeCompactCosmetics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  const setIf = (key, val) => {
    if (val) out[key] = val;
  };
  setIf('outfit', pickCompactString(raw, 'outfit', 40));
  setIf('backpack', pickCompactString(raw, 'backpack', 40));
  setIf('handheld', pickCompactString(raw, 'handheld', 40));
  setIf('summonVfx', pickCompactString(raw, 'summonVfx', 40));
  setIf('titleFrame', pickCompactString(raw, 'titleFrame', 40));
  setIf('chatBubble', pickCompactString(raw, 'chatBubble', 40));
  setIf('friendCard', pickCompactString(raw, 'friendCard', 40));
  setIf('homeSchool', pickCompactString(raw, 'homeSchool', 40));

  // 仅当装备宠物时下发 petId（及非默认 petAcc / 非空 petName），兼容客户端 pet/petId、petAccessory/petAcc
  const petId = pickCompactString(raw, 'petId', 32) || pickCompactString(raw, 'pet', 32);
  if (petId) {
    out.petId = petId;
    const petAcc = pickCompactString(raw, 'petAcc', 32) || pickCompactString(raw, 'petAccessory', 32);
    if (petAcc) out.petAcc = petAcc;
    const rawPetName = typeof raw.petName === 'string'
      ? raw.petName.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16)
      : '';
    if (rawPetName) out.petName = rawPetName;
  }

  setIf('droneId', pickCompactString(raw, 'droneId', 32));
  setIf('watercraftId', pickCompactString(raw, 'watercraftId', 32));

  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeCompactVehicleMods(raw, vehicleId = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  const setIf = (key, val) => {
    if (val) out[key] = val;
  };
  setIf('paint', pickCompactString(raw, 'paint', 32));
  setIf('decal', pickCompactString(raw, 'decal', 32));
  setIf('underglow', pickCompactString(raw, 'underglow', 32));
  setIf('smoke', pickCompactString(raw, 'smoke', 32));
  setIf('horn', pickCompactString(raw, 'horn', 32));
  setIf('perf', pickCompactString(raw, 'perf', 32));

  const stallLevel = Math.max(1, Math.min(5, Math.floor(Number(raw.stallLevel) || 1)));
  if (stallLevel > 1) out.stallLevel = stallLevel;

  const plate = typeof raw.plate === 'string'
    ? raw.plate.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16)
    : '';
  if (plate) {
    out.plate = plate;
    const plateStyle = pickCompactString(raw, 'plateStyle', 24);
    if (plateStyle && plateStyle.toLowerCase() !== 'blue') {
      out.plateStyle = plateStyle;
    }
  }

  if (Object.keys(out).length === 0) return null;
  const vid = pickCompactString(raw, 'vehicleId', 32) || (typeof vehicleId === 'string' ? vehicleId.trim().slice(0, 32) : '');
  if (vid) out.vehicleId = vid;
  return out;
}

const HOME_KEY_RE = /^[A-Za-z0-9_.:-]+$/;

function sanitizeHomeKey(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().slice(0, 96);
  if (!cleaned || !HOME_KEY_RE.test(cleaned)) return '';
  return cleaned;
}

function normalizeWatercraftId(rawId) {
  const clean = typeof rawId === 'string' ? rawId.trim().slice(0, 32) : '';
  if (!clean) return '';
  if (clean === 'yacht_party') return 'party_yacht';
  if (clean === 'huafang' || clean === 'painted_boat') return 'yaobu_huafang';
  if (clean === 'jetski') return 'jet_ski';
  if (clean === 'hydrofoil' || clean === 'surfboard') return 'efoil_board';
  return clean;
}

function getBoardableYachtGuestLimit(wcId) {
  const id = normalizeWatercraftId(wcId);
  if (id === 'party_yacht') return 7;
  if (id === 'yaobu_huafang') return 5;
  return 0;
}

function sanitizeWatercraftPose(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.active === false) return null;
  const rawId = pickCompactString(raw, 'id', 32) || pickCompactString(raw, 'watercraftId', 32);
  const id = normalizeWatercraftId(rawId);
  if (!id) return null;
  const nx = parseFiniteCoord(raw.x);
  const nz = parseFiniteCoord(raw.z);
  if (nx === null || nz === null) return null;
  const ny = parseFiniteCoord(raw.y);
  const nyaw = parseFiniteCoord(raw.yaw);
  const nspd = parseFiniteCoord(raw.spd !== undefined ? raw.spd : raw.speed);
  const ap = Boolean(raw.ap !== undefined ? raw.ap : raw.autopilot);
  return {
    id,
    x: r2(clamp(nx, -COORD_LIMIT_XZ, COORD_LIMIT_XZ)),
    y: r2(ny !== null ? clamp(ny, COORD_MIN_Y, COORD_MAX_Y) : 0),
    z: r2(clamp(nz, -COORD_LIMIT_XZ, COORD_LIMIT_XZ)),
    yaw: r3(nyaw !== null ? nyaw : 0),
    spd: r1(nspd !== null ? clamp(nspd, 0, 80) : 0),
    ap: ap ? 1 : 0,
  };
}

function isSameWatercraftPose(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.ap === b.ap &&
    Math.abs(a.x - b.x) <= 0.005 &&
    Math.abs(a.y - b.y) <= 0.005 &&
    Math.abs(a.z - b.z) <= 0.005 &&
    Math.abs(a.yaw - b.yaw) <= 0.003 &&
    Math.abs(a.spd - b.spd) <= 0.05
  );
}

function serializePeerFull(client, { trimParkedVehicles = false } = {}) {
  const out = {
    id: client.id,
    userId: client.userId || '',
    nick: client.nick,
    residentNo: client.residentNo,
    role: client.role,
    guest: client.guest,
    avatar: client.avatar,
    gender: client.gender,
    x: r2(client.x),
    y: r2(client.y),
    z: r2(client.z),
    yaw: r2(client.yaw),
    vy: r2(client.vy),
    spd: r2(client.spd),
    act: client.act,
    veh: client.veh,
    f: client.flags || 0,
    seat: client.seat,
    pv: trimParkedVehicles ? [] : client.pv,
    riding: client.riding,
  };
  if (client.ninebotMods && typeof client.ninebotMods === 'object') {
    out.ninebotMods = client.ninebotMods;
  }
  const worn = visibleCosmetics(client);
  if (worn) out.cosmetics = worn;
  if (client.tradeActor) out.tradeActor = client.tradeActor;
  if (client.vehicleMods && typeof client.vehicleMods === 'object' && Object.keys(client.vehicleMods).length > 0) {
    out.vehicleMods = client.vehicleMods;
  }
  if (client.wc && typeof client.wc === 'object') {
    out.wc = client.wc;
  }
  if (client.homeKey) {
    out.homeKey = client.homeKey;
  }
  return out;
}

function resolveClientDeviceTier(rawTier, serverMaxNearby) {
  const cap = Math.max(1, Math.floor(Number(serverMaxNearby) || 40));
  const clean = typeof rawTier === 'string' ? rawTier.trim().toLowerCase() : '';
  if (clean === 'mobile' || clean === 'low') {
    return { deviceTier: 'mobile', maxNearby: Math.min(cap, DEVICE_TIER_NEARBY_LIMITS.mobile) };
  }
  if (clean === 'balanced' || clean === 'medium' || clean === 'mid') {
    return { deviceTier: 'balanced', maxNearby: Math.min(cap, DEVICE_TIER_NEARBY_LIMITS.balanced) };
  }
  if (clean === 'high' || clean === 'ultra') {
    return { deviceTier: 'high', maxNearby: Math.min(cap, DEVICE_TIER_NEARBY_LIMITS.high) };
  }
  return { deviceTier: 'default', maxNearby: Math.min(cap, DEFAULT_CLIENT_MAX_NEARBY) };
}

export function createMultiplayerServer({
  server,
  authService,
  onUserPresence = null,
  buildVersion = 'dev',
  wsPath = '/ws',
  cellSize = 150,
  tickHz = 10,
  maxNearby = 40,
  flushIntervalMs = 10000,
  maxConnections = DEFAULT_MAX_CONNECTIONS,
  maxConnectionsPerIp = DEFAULT_MAX_CONNECTIONS_PER_IP,
  maxGuestConnectionsPerIp = DEFAULT_MAX_GUEST_CONNECTIONS_PER_IP,
  allowGuest = process.env.ALLOW_GUEST_WS === '1'
    ? true
    : process.env.ALLOW_GUEST_WS === '0'
      ? false
      : process.env.NODE_ENV !== 'production',
  worldCycleDurationSec = DEFAULT_WORLD_CYCLE_SEC,
  worldStartHours = DEFAULT_WORLD_INITIAL_HOURS,
  initialWeatherId = 'clear',
} = {}) {
  if (!server) {
    throw new Error('createMultiplayerServer requires an HTTP server instance');
  }
  const effectiveAllowGuest = Boolean(allowGuest);
  const serverBuildVersion =
    typeof buildVersion === 'string' && buildVersion.trim() ? buildVersion.trim().slice(0, 64) : 'dev';

  const aoi = new AoiGrid({ cellSize });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });

  const clients = new Map();          // peerId -> client
  const userConnections = new Map();  // userId -> client
  const boards = createArcadeRooms({
    send: sendJson, peers: () => clients.values(), enabled: () => opsState.featureFlags.street_games !== false,
  });
  const pool = createPoolManager({
    send: sendJson, enabled: () => opsState.featureFlags.street_games !== false, getStore,
    connection: id => userConnections.get(id),
  });
  const walks = createCityMeetups({
    connection:id => userConnections.get(id),
    areFriends:(a,b) => getStore()?.areFriends?.(a,b),
    muted:getEffectiveMuteUntil,
    send:sendJson,
    onMeet:recordRecentInteraction,
  });
  const dirtySaves = new Map();       // userId -> realtime state entry
  const pendingFlushMap = new Map();  // userId -> realtime state entry (chunked drain buffer)
  let chunkedFlushInProgress = false;
  let chunkedFlushImmediate = null;
  const redPacketClaimCoalesce = new Map(); // dropId -> { timer, latestPayload, claimedDelta }
  const leaderboardInvalidateTimers = new Map(); // boardId -> timer
  const ipConnections = new Map();    // ip -> active socket count
  const ipGuestConnections = new Map(); // ip -> active guest socket count
  const ipGuestChatBuckets = new Map(); // ip -> { startMs, count } (防单 IP 多开游客刷屏附近频道)
  const GUEST_CHAT_COOLDOWN_MS = 3000;
  const GUEST_IP_CHAT_WINDOW_MS = 60 * 1000;
  const GUEST_IP_CHAT_LIMIT = 6;
  const ALLOWED_WS_ORIGINS_EXTRA = new Set(
    String(process.env.ALLOWED_WS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const peerWatchers = new Map();     // watchedPeerId -> Set<watcherClient> (O(1) 反向可见索引)
  const homeRooms = new Map();        // homeKey ("ownerId:propId") -> Set<client> (同屋访客实时可见)
  const homeRoomStates = new Map();   // homeKey -> { hostUserId, snapshot, updatedAt } (房主实时装修/鱼缸/摆件快照)
  const HOME_ROOM_MAX_VISIBLE = 24;
  const pendingTimers = new Set();    // one-shot timers cleared on close()
  const recentChatLog = [];           // ring buffer (max 300)
  const effectiveMaxGuestPerIp = Math.max(1, Math.min(maxConnectionsPerIp, Number(maxGuestConnectionsPerIp) || DEFAULT_MAX_GUEST_CONNECTIONS_PER_IP));
  let chatLogSeq = 0;
  let lastOversizeLogMs = 0;
  let deferredBroadcastScheduled = false;
  let deferredRushBroadcast = false;
  const deferredSgUpdates = new Map(); // key -> () => void
  let disconnectFlushWindowStart = 0;
  let disconnectFlushCount = 0;
  let disconnectFlushTimer = null;
  const moderator = authService?.moderator || null;
  let worldChatLocked = false;
  const AUTO_MUTE_WINDOW_MS = 10 * 60 * 1000;
  const AUTO_MUTE_STRIKE_LIMIT = 3;
  const AUTO_MUTE_DURATION_MS = 15 * 60 * 1000;

  let eventLoopLagMs = 0;
  let lastLagCheckMs = performance.now();
  let wsMsgCounterWindow = 0;
  let wsMessagesPerSec = 0;
  let lastPeakDayKey = '';
  let lastPeakCount = -1;

  function getStore() {
    if (!authService) return null;
    if (typeof authService.getStore === 'function') {
      try {
        return authService.getStore() || null;
      } catch {
        return null;
      }
    }
    return authService.store || null;
  }

  const trades = DRAGON_CITY_TRADES_ENABLED ? createTradeService({
    store: getStore(), send: sendJson, world: () => weatherDirector.snapshot(), online: () => welcomedCount,
    stallEnabled: () => opsState.featureFlags.stall !== false,
    announce: (event, st) => broadcastSystem({ t: 'trade_city', st, event }, {
      filter: peer => peer.welcomed && peer.tradeReady,
    }),
    publish: (owner, actor) => {
      const watchers = peerWatchers.get(owner.id);
      if (!watchers?.size) return;
      const raw = JSON.stringify({ t: 'trade_actor', id: owner.id, actor });
      for (const peer of watchers) if (peer.tradeReady) safeSendRaw(peer, raw);
    },
  }) : null;

  function recordOnlinePeakSafe(count, now = Date.now(), { force = false } = {}) {
    const dayKey = getShanghaiDayKey(now);
    const dayChanged = dayKey !== lastPeakDayKey;
    if (dayChanged) {
      lastPeakDayKey = dayKey;
      lastPeakCount = -1;
    }
    if (!force && !dayChanged && count <= lastPeakCount) return;
    if (count > lastPeakCount) lastPeakCount = count;
    const store = getStore();
    if (store && typeof store.recordOnlinePeak === 'function') {
      try {
        store.recordOnlinePeak(count, now);
      } catch {}
    }
  }

  function recordChatLogEntry({ scope, client, text, blocked = false, masked = false, reason = '', ts = Date.now() }) {
    const entry = {
      id: `chat_${ts}_${++chatLogSeq}`,
      scope: scope === 'world' ? 'world' : 'nearby',
      userId: client?.userId || '',
      username: client?.username || '',
      nick: client?.nick || '',
      residentNo: client?.residentNo || '',
      text: typeof text === 'string' ? text : '',
      blocked: Boolean(blocked),
      masked: Boolean(masked),
      reason: typeof reason === 'string' ? reason : '',
      ts,
      ip: client?.clientIp || '',
    };
    recentChatLog.push(entry);
    if (recentChatLog.length > MAX_CHAT_LOG_ENTRIES) {
      recentChatLog.shift();
    }
    return entry;
  }

  function getRecentChatLog(limit = 100) {
    const safeLimit = Math.max(1, Math.min(MAX_CHAT_LOG_ENTRIES, Math.floor(Number(limit) || 100)));
    return recentChatLog.slice(-safeLimit).reverse().map((e) => ({ ...e }));
  }

  function consumeGuestChatIpQuota(ip, now = Date.now()) {
    if (!ip || isLoopbackRateExempt(ip)) return true;
    let bucket = ipGuestChatBuckets.get(ip);
    if (!bucket || now - bucket.startMs >= GUEST_IP_CHAT_WINDOW_MS) {
      if (ipGuestChatBuckets.size >= 4096) {
        const cutoff = now - GUEST_IP_CHAT_WINDOW_MS;
        for (const [k, v] of ipGuestChatBuckets) {
          if (now - v.startMs >= GUEST_IP_CHAT_WINDOW_MS || v.startMs < cutoff) {
            ipGuestChatBuckets.delete(k);
          }
        }
      }
      bucket = { startMs: now, count: 1 };
      ipGuestChatBuckets.set(ip, bucket);
      return true;
    }
    if (bucket.count >= GUEST_IP_CHAT_LIMIT) return false;
    bucket.count += 1;
    return true;
  }

  function applyModeratedNickChange(client, rawNick, { notifyOnReject = true } = {}) {
    if (!client || client.cleanedUp) return false;
    // 安全加固：匿名游客严禁自定义/修改昵称，强制固定为系统分配的 `柳州游客#xxxx`，防止冒充玩家或官方
    if (client.guest || client.nameModeratedLock) return false;
    const candidateNick = sanitizeNick(rawNick, '');
    if (!candidateNick || candidateNick === client.nick) return false;

    const localCheck = !moderator ? { ok: true } : moderator.checkLocalSync(candidateNick, { scene: 'nickname' });
    if (!localCheck.ok) {
      if (notifyOnReject) {
        sendJson(client, {
          t: 'err',
          code: 'moderation_blocked',
          msg: localCheck.label === 'LocalImpersonation'
            ? '禁止冒充官方、管理员、系统或公检法机构名称'
            : localCheck.label === 'LocalLink'
              ? '昵称中禁止包含网址或外部链接'
              : '昵称包含不合规内容，未生效',
        });
      }
      return false;
    }
    if (moderator?.tmsEnabled) {
      const reqVer = ++client.nickCheckSeq;
      void moderator
        .moderateText(candidateNick, {
          scene: 'nickname',
          userId: client.userId || client.id,
          username: client.username || '',
          nick: client.nick || '',
          ip: client.clientIp,
        })
        .then((res) => {
          if (client.cleanedUp || client.guest || client.nickCheckSeq !== reqVer || client.nameModeratedLock) return;
          if (res.ok) {
            client.nick = candidateNick;
            syncClientNameInStreetGames(client);
            client.stateVersion++;
            invalidateMapPlayersCache();
            broadcastProfileUpdate(client);
          } else if (notifyOnReject) {
            sendJson(client, {
              t: 'err',
              code: res.transientError ? 'moderation_busy' : 'moderation_blocked',
              msg: res.error || '昵称包含不合规内容，未生效',
            });
          }
        })
        .catch(() => {});
      return false;
    }
    client.nick = candidateNick;
    syncClientNameInStreetGames(client);
    client.stateVersion++;
    invalidateMapPlayersCache();
    broadcastProfileUpdate(client);
    return true;
  }

  function getEffectiveMuteUntil(client) {
    const memUntil = Number(client?.mutedUntil) || 0;
    const dbUntil = client?.userId ? (Number(authService?.getUserMuteUntil?.(client.userId)) || 0) : 0;
    const best = Math.max(memUntil, dbUntil);
    if (client && best > memUntil) client.mutedUntil = best;
    return best;
  }

  function recordModerationStrike(client, now = Date.now()) {
    if (!client) return false;
    if (!Array.isArray(client.modStrikes)) client.modStrikes = [];
    const cutoff = now - AUTO_MUTE_WINDOW_MS;
    client.modStrikes = client.modStrikes.filter((ts) => ts >= cutoff);
    client.modStrikes.push(now);
    if (client.modStrikes.length >= AUTO_MUTE_STRIKE_LIMIT) {
      const until = now + AUTO_MUTE_DURATION_MS;
      client.mutedUntil = Math.max(client.mutedUntil || 0, until);
      client.modStrikes = [];
      if (client.userId) {
        try {
          authService?.setUserMute?.(client.userId, client.mutedUntil);
        } catch {}
      }
      return true;
    }
    return false;
  }

  function setWorldChatLocked(locked) {
    worldChatLocked = Boolean(locked);
  }

  function isWorldChatLocked() {
    return worldChatLocked;
  }

  function setOnlineUserMute(userId, mutedUntilMs) {
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return false;
    const conn = userConnections.get(uid);
    if (!conn || conn.cleanedUp) return false;
    conn.mutedUntil = Math.max(0, Math.floor(Number(mutedUntilMs) || 0));
    if (conn.mutedUntil > Date.now()) {
      const remMin = Math.max(1, Math.ceil((conn.mutedUntil - Date.now()) / 60000));
      sendJson(conn, { t: 'err', code: 'muted', msg: `你已被管理员禁言（约 ${remMin} 分钟），暂无法发言` });
    } else {
      sendJson(conn, { t: 'err', code: 'unmuted', msg: '你的禁言已解除' });
    }
    return true;
  }

  function notifyCosmetics(client) {
    client.stateVersion++;
    const payload = JSON.stringify({
      t:'player_cosmetics', id:client.id, cosmetics:visibleCosmetics(client)||{},
    });
    for (const peer of collectNearbyRecipients(client,false)) {
      safeSendRaw(peer,payload,{nonCritical:true});
    }
  }

  function applyJourneyTitle(userId,title) {
    const conn = userConnections.get(userId);
    if (!conn || conn.cleanedUp || conn.userId!==userId) return;
    const earned = journeyTitle(title);
    if (conn.journeyTitle===earned) return;
    conn.journeyTitle=earned;
    notifyCosmetics(conn);
  }

  function applyUserNickChange(userId, newNick, { forceRenameNotice = false, renameChances = null, reason = '' } = {}) {
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return false;
    const conn = userConnections.get(uid);
    if (!conn || conn.cleanedUp) return false;
    const nextNick = sanitizeNick(newNick, conn.nick);
    conn.nick = nextNick;
    conn.nameModeratedLock = Boolean(forceRenameNotice);
    syncClientNameInStreetGames(conn);
    conn.stateVersion++;
    invalidateMapPlayersCache();
    broadcastProfileUpdate(conn);
    sendJson(conn, {
      t: 'self_profile',
      nick: nextNick,
      renameChances: renameChances !== null && renameChances !== undefined ? Number(renameChances) : undefined,
      forceRenameNotice: Boolean(forceRenameNotice),
      reason: typeof reason === 'string' ? reason : '',
    });
    return true;
  }

  let peerSeq = 0;
  let rideReqSeq = 0;
  let aoiTickSeq = 0;

  function hostHasVehicle(host, vehId) {
    if (!host || !vehId) return false;
    if (host.veh === vehId) return true;
    if (Array.isArray(host.pv)) {
      for (let i = 0; i < host.pv.length; i++) {
        if (host.pv[i]?.[0] === vehId) return true;
      }
    }
    return false;
  }

  function getHostVehicleAnchor(host, vehId) {
    if (!host || !vehId) return null;
    if (host.veh === vehId) {
      return { x: host.x, y: host.y, z: host.z };
    }
    if (Array.isArray(host.pv)) {
      for (let i = 0; i < host.pv.length; i++) {
        if (host.pv[i]?.[0] === vehId) {
          return { x: host.pv[i][1], y: host.pv[i][2], z: host.pv[i][3] };
        }
      }
    }
    return null;
  }

  function pickBoardableVehicle(host, preferredVehId = null) {
    if (!host || host.ind) return null;
    if (preferredVehId && hostHasVehicle(host, preferredVehId)) {
      return { vehId: preferredVehId, maxSeats: getVehicleMaxSeats(preferredVehId) };
    }
    if (host.veh) {
      return { vehId: host.veh, maxSeats: getVehicleMaxSeats(host.veh) };
    }
    if (Array.isArray(host.pv) && host.pv.length > 0) {
      for (let i = 0; i < host.pv.length; i++) {
        const vid = host.pv[i]?.[0];
        if (vid && getVehicleMaxSeats(vid) >= 2) {
          return { vehId: vid, maxSeats: getVehicleMaxSeats(vid) };
        }
      }
      const firstId = host.pv[0]?.[0];
      if (firstId) return { vehId: firstId, maxSeats: getVehicleMaxSeats(firstId) };
    }
    return null;
  }

  function findFreeSeatIndex(host, maxSeats) {
    for (let s = 1; s < maxSeats; s++) {
      if (!host.passengers.has(s) && !(s === 1 && host.tradeActor?.aboard)) return s;
    }
    return -1;
  }

  function broadcastRideSync(passenger) {
    if (!passenger || passenger.ind) return;
    const payload = JSON.stringify({
      t: 'ride_sync',
      id: passenger.id,
      riding: passenger.riding || null,
    });
    const recipients = collectNearbyRecipients(passenger, false);
    for (const peer of recipients) {
      safeSendRaw(peer, payload, { nonCritical: true });
    }
  }

  function detachPassenger(passenger, reason = 'left') {
    if (!passenger || !passenger.riding) return false;
    const prev = passenger.riding;
    passenger.riding = null;
    passenger.stateVersion++;
    const host = clients.get(prev.hostId);
    if (host && host.passengers) {
      if (host.passengers.get(prev.seatIndex) === passenger.id) {
        host.passengers.delete(prev.seatIndex);
      } else {
        for (const [sIdx, pid] of host.passengers) {
          if (pid === passenger.id) host.passengers.delete(sIdx);
        }
      }
      host.stateVersion++;
      if (!host.cleanedUp) {
        sendJson(host, {
          t: 'ride_unboarded',
          passengerId: passenger.id,
          passengerNick: passenger.nick,
          vehId: prev.vehId,
          seatIndex: prev.seatIndex,
          reason,
        });
      }
    }
    if (!passenger.cleanedUp) {
      sendJson(passenger, {
        t: 'ride_end',
        hostId: prev.hostId,
        hostNick: host ? host.nick : '车主',
        vehId: prev.vehId,
        seatIndex: prev.seatIndex,
        reason,
      });
    }
    broadcastRideSync(passenger);
    return true;
  }

  function detachAllPassengers(host, reason = 'host_left', onlyVehId = null) {
    if (!host || !host.passengers || host.passengers.size === 0) return;
    const toDetach = [];
    for (const pid of host.passengers.values()) {
      const p = clients.get(pid);
      if (!p || !p.riding) continue;
      if (onlyVehId && p.riding.vehId !== onlyVehId) continue;
      toDetach.push(p);
    }
    for (let i = 0; i < toDetach.length; i++) {
      detachPassenger(toDetach[i], reason);
    }
  }

  function validateHostPassengers(host) {
    if (!host || !host.passengers || host.passengers.size === 0) return;
    if (host.ind) {
      detachAllPassengers(host, 'host_indoors');
      return;
    }
    const stale = [];
    for (const pid of host.passengers.values()) {
      const p = clients.get(pid);
      if (!p || !p.riding || p.riding.hostId !== host.id) continue;
      if (!hostHasVehicle(host, p.riding.vehId)) {
        stale.push(p);
      }
    }
    for (let i = 0; i < stale.length; i++) {
      detachPassenger(stale[i], 'vehicle_recalled');
    }
  }

  function detachYachtGuest(guest, reason = 'guest_left', { notifyGuest = true, notifyHost = true } = {}) {
    if (!guest || !guest.yachtHostId) return false;
    const prevHostId = guest.yachtHostId;
    guest.yachtHostId = null;
    const host = clients.get(prevHostId);
    if (host && host.yachtGuests) {
      host.yachtGuests.delete(guest.id);
      if (notifyHost && !host.cleanedUp && host.ws && host.ws.readyState === WebSocket.OPEN) {
        sendJson(host, {
          t: 'yacht_guest_left',
          guestId: guest.id,
          guestUserId: guest.userId || '',
          guestNick: guest.nick || '柳州市民',
          guestCount: host.yachtGuests.size,
          reason,
        });
      }
    }
    if (notifyGuest && reason !== 'guest_left' && !guest.cleanedUp && guest.ws && guest.ws.readyState === WebSocket.OPEN) {
      sendJson(guest, {
        t: 'yacht_ended',
        hostId: prevHostId,
        hostNick: host?.nick || '好友',
        reason,
      });
    }
    return true;
  }

  function detachAllYachtGuests(host, reason = 'host_left') {
    if (!host || !host.yachtGuests || host.yachtGuests.size === 0) return;
    const guestIds = Array.from(host.yachtGuests.values());
    for (let i = 0; i < guestIds.length; i++) {
      const guest = clients.get(guestIds[i]);
      if (guest && guest.yachtHostId === host.id) {
        detachYachtGuest(guest, reason, { notifyGuest: true, notifyHost: false });
      } else {
        host.yachtGuests.delete(guestIds[i]);
      }
    }
    if (!host.cleanedUp && host.ws && host.ws.readyState === WebSocket.OPEN && reason !== 'host_left') {
      sendJson(host, {
        t: 'yacht_guest_left',
        guestId: '',
        guestNick: '',
        guestCount: host.yachtGuests.size,
        reason,
      });
    }
  }

  function validateHostYachtGuests(host) {
    if (!host || !host.yachtGuests || host.yachtGuests.size === 0) return;
    if (host.ind) {
      detachAllYachtGuests(host, 'host_indoors');
      return;
    }
    if (!host.wc || !host.wc.id || getBoardableYachtGuestLimit(host.wc.id) <= 0) {
      detachAllYachtGuests(host, 'yacht_recalled');
    }
  }

  function pushHostWatercraftToGuests(host, now) {
    if (!host || host.ind || !host.yachtGuests || host.yachtGuests.size === 0) return;
    const directPayload = `{"t":"s","st":${now},"direct":1,"d":[${getPeerTupleJson(host)}]}`;
    for (const guestId of host.yachtGuests.values()) {
      const guest = clients.get(guestId);
      if (
        !guest ||
        !guest.welcomed ||
        guest.cleanedUp ||
        guest.ind ||
        !guest.ws ||
        guest.ws.readyState !== WebSocket.OPEN ||
        guest.ws.bufferedAmount >= MAX_STATE_BUFFERED_BYTES
      ) {
        continue;
      }
      if (!guest.visiblePeers.has(host.id)) {
        safeSendRaw(guest, `{"t":"join","peers":[${getPeerJoinJson(host, guest.deviceTier === 'mobile')}]}`, { nonCritical: true });
      }
      if (safeSendRaw(guest, directPayload, { nonCritical: true })) {
        setVisiblePeer(guest, host.id, host.stateVersion);
      }
    }
  }

  function resolveOnlineHostForYacht({ hostId = '', hostUserId = '' } = {}) {
    const cleanHostId = typeof hostId === 'string' ? hostId.trim().slice(0, 64) : '';
    const cleanUserId = typeof hostUserId === 'string' ? hostUserId.trim().slice(0, 64) : '';
    if (cleanHostId) {
      const byPeer = clients.get(cleanHostId);
      if (byPeer && byPeer.welcomed && !byPeer.cleanedUp) return byPeer;
    }
    if (cleanUserId) {
      const byUid = userConnections.get(cleanUserId);
      if (byUid && byUid.welcomed && !byUid.cleanedUp) return byUid;
    }
    if (cleanHostId) {
      const byHostAsUid = userConnections.get(cleanHostId);
      if (byHostAsUid && byHostAsUid.welcomed && !byHostAsUid.cleanedUp) return byHostAsUid;
    }
    const targetUid = cleanUserId || cleanHostId;
    if (targetUid) {
      for (const c of clients.values()) {
        if (c && c.welcomed && !c.cleanedUp && c.userId && c.userId === targetUid) {
          return c;
        }
      }
    }
    return null;
  }
  let welcomedCount = 0;
  let onlineCountDirty = false;
  let lastCountBroadcastMs = 0;
  let closed = false;

  function makeMapPlayersResult(count, players, json, buffer) {
    const res = { ok: true, count, players };
    Object.defineProperties(res, {
      json: { value: json, enumerable: false },
      buffer: { value: buffer, enumerable: false },
    });
    return res;
  }

  let mapPlayersCache = {
    expiresAt: 0,
    count: 0,
    players: [],
    json: EMPTY_MAP_PLAYERS_JSON,
    buffer: EMPTY_MAP_PLAYERS_BUF,
    result: makeMapPlayersResult(0, [], EMPTY_MAP_PLAYERS_JSON, EMPTY_MAP_PLAYERS_BUF),
  };

  function invalidateMapPlayersCache() {
    mapPlayersCache.expiresAt = 0;
  }

  // 服务器权威共享世界环境（24h 连续时钟 + 6 态权重天气机 + 每小时 :00..:08 里世界窗口 + World Director 运营接管）
  const defaultCycleDurationSec =
    Number.isFinite(Number(worldCycleDurationSec)) && Number(worldCycleDurationSec) >= 10
      ? Number(worldCycleDurationSec)
      : DEFAULT_WORLD_CYCLE_SEC;
  let cycleDurationSec = defaultCycleDurationSec;
  let startHours = Number.isFinite(Number(worldStartHours))
    ? ((Number(worldStartHours) % 24) + 24) % 24
    : DEFAULT_WORLD_INITIAL_HOURS;
  let worldEpochMs = Date.now();
  let timePaused = false;
  let frozenTimeHours = startHours;
  const weatherDirector = createWeatherDirector({
    now: worldEpochMs,
    initial: initialWeatherId,
    isNight: at => {
      const h = computeWorldTimeHours(at);
      return h < 6 || h >= 19.5;
    },
    save: (state, actor) => getStore()?.setOpsConfig?.(WEATHER_STORE_KEY, { state }, actor),
  });
  let otherworldMode = 'auto'; // 'auto' | 'force_on' | 'force_off'
  let manualOtherworldOverride = null; // null | boolean（作者账号 xiexiong 手动切换时生效）
  let manualOtherworldExpiresAtMs = 0;
  let pulseOverride = null;
  let holidayPreset = null;
  let lastOtherworldActive = isOtherworldWindow(worldEpochMs);

  // 运营实时配置内存镜像（启动时从 SqliteStore ops_config 水合，管理后台调用 setter 立即热更新）
  const opsState = {
    maintenance: normalizeMaintenanceConfig(DEFAULT_OPS_MAINTENANCE),
    featureFlags: normalizeFeatureFlags(DEFAULT_OPS_FEATURE_FLAGS),
    economy: normalizeEconomyConfig(DEFAULT_OPS_ECONOMY),
    version: normalizeVersionConfig(DEFAULT_OPS_VERSION),
    sponsor: normalizeSponsorConfig(DEFAULT_OPS_SPONSOR),
    worldDirector: {
      weatherId: null,
      weatherLocked: false,
      timeHours: null,
      timePaused: false,
      cycleDurationSec: null,
      otherworldMode: 'auto',
      pulseOverride: null,
      holidayPreset: null,
    },
    activeMarquees: [],
    activeTreasures: [],
    activeAds: [],
    activeMerchants: [],
  };

  let opsDynamicCache = {
    expiresAt: 0,
    activeMarquees: [],
    activeTreasures: [],
    activeAds: [],
    activeMerchants: [],
  };

  function invalidateOpsDynamicCache() {
    opsDynamicCache.expiresAt = 0;
  }

  function applyWorldDirectorState(wd, nowMs = Date.now()) {
    if (!wd || typeof wd !== 'object') return;
    const currentHours = computeWorldTimeHours(nowMs);

    if (wd.cycleDurationSec !== undefined) {
      if (wd.cycleDurationSec === null || wd.cycleDurationSec === '') {
        startHours = currentHours;
        worldEpochMs = nowMs;
        cycleDurationSec = defaultCycleDurationSec;
      } else if (Number.isFinite(Number(wd.cycleDurationSec)) && Number(wd.cycleDurationSec) >= 10) {
        startHours = currentHours;
        worldEpochMs = nowMs;
        cycleDurationSec = Math.min(86400, Number(wd.cycleDurationSec));
      }
    }

    if (wd.timeHours !== undefined && wd.timeHours !== null && wd.timeHours !== '' && Number.isFinite(Number(wd.timeHours))) {
      const rawH = Number(wd.timeHours) % 24;
      const wrappedH = rawH < 0 ? rawH + 24 : rawH;
      startHours = Math.round(wrappedH * 10000) / 10000;
      frozenTimeHours = startHours;
      worldEpochMs = nowMs;
    }

    if (typeof wd.timePaused === 'boolean') {
      if (wd.timePaused && !timePaused) {
        frozenTimeHours = computeWorldTimeHours(nowMs);
        timePaused = true;
      } else if (!wd.timePaused && timePaused) {
        startHours = frozenTimeHours;
        worldEpochMs = nowMs;
        timePaused = false;
      }
    }

    if (typeof wd.otherworldMode === 'string' && OTHERWORLD_MODES.has(wd.otherworldMode)) {
      otherworldMode = wd.otherworldMode;
      manualOtherworldOverride = null;
      manualOtherworldExpiresAtMs = 0;
    } else if (typeof wd.otherworldActive === 'boolean') {
      otherworldMode = wd.otherworldActive ? 'force_on' : 'force_off';
      manualOtherworldOverride = null;
      manualOtherworldExpiresAtMs = 0;
    }

    if (wd.pulseOverride !== undefined) {
      if (wd.pulseOverride === null || wd.pulseOverride === '') {
        pulseOverride = null;
      } else if (typeof wd.pulseOverride === 'string') {
        pulseOverride = stripUnsafeText(wd.pulseOverride, 64) || null;
      } else if (typeof wd.pulseOverride === 'object') {
        pulseOverride = wd.pulseOverride;
      }
    }

    if (wd.holidayPreset !== undefined) {
      if (wd.holidayPreset === null || wd.holidayPreset === '') {
        holidayPreset = null;
      } else {
        holidayPreset = stripUnsafeText(String(wd.holidayPreset), 64) || null;
      }
    }

    opsState.worldDirector = {
      ...weatherDirector.snapshot(),
      timeHours: computeWorldTimeHours(nowMs),
      timePaused,
      cycleDurationSec,
      otherworldMode,
      pulseOverride,
      holidayPreset,
    };
    lastOtherworldActive = resolveOtherworldActive(nowMs);
  }

  function hydrateOpsStateFromStore() {
    const store = getStore();
    if (!store) return;
    let allCfg = null;
    if (typeof store.getAllOpsConfig === 'function') {
      try {
        allCfg = store.getAllOpsConfig();
      } catch {
        allCfg = null;
      }
    }
    const readCfg = (key) => {
      if (allCfg && typeof allCfg === 'object' && Object.hasOwn(allCfg, key)) {
        return allCfg[key];
      }
      if (typeof store.getOpsConfig === 'function') {
        try {
          return store.getOpsConfig(key);
        } catch {
          return undefined;
        }
      }
      return undefined;
    };

    const maint = readCfg('maintenance');
    if (maint && typeof maint === 'object') {
      opsState.maintenance = normalizeMaintenanceConfig(maint, opsState.maintenance);
    }

    const flags = readCfg('feature_flags');
    if (flags && typeof flags === 'object') {
      opsState.featureFlags = normalizeFeatureFlags(flags, opsState.featureFlags);
    }

    const econ = readCfg('economy');
    if (econ && typeof econ === 'object') {
      opsState.economy = normalizeEconomyConfig(econ, opsState.economy);
    }

    const ver = readCfg('version');
    if (ver && typeof ver === 'object') {
      opsState.version = normalizeVersionConfig(ver, opsState.version);
    }

    const sp = readCfg('sponsor');
    if (sp && typeof sp === 'object') {
      opsState.sponsor = normalizeSponsorConfig(sp, opsState.sponsor);
    }

    const wd = readCfg('world_director');
    if (wd && typeof wd === 'object') {
      applyWorldDirectorState(wd, Date.now());
    }

    weatherDirector.restore(readCfg(WEATHER_STORE_KEY)?.state, wd || {}, Date.now());

    const chatLockCfg = readCfg('world_chat_locked') ?? readCfg('worldChatLocked');
    if (typeof chatLockCfg === 'boolean') {
      worldChatLocked = chatLockCfg;
    } else if (chatLockCfg && typeof chatLockCfg === 'object' && chatLockCfg.locked !== undefined) {
      worldChatLocked = Boolean(chatLockCfg.locked);
    } else if (typeof store.getMeta === 'function') {
      try {
        const metaLock = store.getMeta('world_chat_locked');
        if (metaLock === '1' || metaLock === 'true') worldChatLocked = true;
      } catch {}
    }
  }

  function getDynamicOpsSnapshots(nowMs = Date.now()) {
    if (nowMs < opsDynamicCache.expiresAt) {
      return opsDynamicCache;
    }
    const store = getStore();
    let activeMarquees = opsState.activeMarquees;
    let activeTreasures = opsState.activeTreasures;
    const showO2O = opsState.featureFlags.o2o_coupons === true;
    let activeAds = opsState.activeAds;
    let activeMerchants = showO2O ? opsState.activeMerchants : [];

    if (store) {
      if (typeof store.getActiveAnnouncements === 'function') {
        try {
          const anns = store.getActiveAnnouncements(nowMs);
          if (Array.isArray(anns)) {
            activeMarquees = anns.filter((a) => a && a.type === 'marquee');
          }
        } catch {}
      }
      if (typeof store.getActiveDynamicTreasures === 'function') {
        try {
          const tr = store.getActiveDynamicTreasures(nowMs);
          if (Array.isArray(tr)) activeTreasures = tr;
        } catch {}
      }
      if (typeof store.getActiveAdCampaigns === 'function') {
        try {
          const ads = store.getActiveAdCampaigns(nowMs);
          if (Array.isArray(ads)) activeAds = ads;
        } catch {}
      }
      if (showO2O && typeof store.getActiveO2OMerchants === 'function') {
        try {
          const ms = store.getActiveO2OMerchants(nowMs);
          if (Array.isArray(ms)) activeMerchants = ms;
        } catch {}
      } else if (showO2O && typeof store.listO2OMerchants === 'function') {
        try {
          const ms = store.listO2OMerchants({ activeOnly: true });
          if (Array.isArray(ms)) activeMerchants = ms;
          else if (ms && Array.isArray(ms.merchants)) activeMerchants = ms.merchants;
          else if (ms && Array.isArray(ms.items)) activeMerchants = ms.items;
        } catch {}
      }
    }

    opsDynamicCache = {
      expiresAt: nowMs + OPS_DYNAMIC_CACHE_TTL_MS,
      activeMarquees,
      activeTreasures,
      activeAds: showO2O ? activeAds : activeAds.filter((c) => c.isPlayerBooking === true),
      activeMerchants,
    };
    return opsDynamicCache;
  }

  function resolveEffectiveVersionConfig(rawVer = opsState.version) {
    const base = normalizeVersionConfig(rawVer, DEFAULT_OPS_VERSION);
    // 管理员显式推送了 latestVersion 时优先使用；未显式配置时自动以当前运行中 BUILD_VERSION 兜底，
    // 让老页面重连 WS 后立即感知新版本并提示保存刷新，刚刷新的新页面 cur === BUILD_VERSION 永不误弹
    const effectiveLatest =
      base.latestVersion ||
      (serverBuildVersion && serverBuildVersion !== 'dev' ? serverBuildVersion : '');
    return {
      ...base,
      latestVersion: effectiveLatest,
      serverBuildVersion,
    };
  }

  function buildWelcomeOpsState(nowMs = Date.now()) {
    const dyn = getDynamicOpsSnapshots(nowMs);
    return {
      buildVersion: serverBuildVersion,
      maintenance: serializePublicMaintenance(opsState.maintenance),
      featureFlags: { ...opsState.featureFlags },
      economy: {
        ...opsState.economy,
        byCategory: { ...opsState.economy.byCategory },
      },
      version: resolveEffectiveVersionConfig(opsState.version),
      sponsor: { ...opsState.sponsor },
      worldDirector: {
        ...weatherDirector.snapshot(),
        timeHours: computeWorldTimeHours(nowMs),
        timePaused,
        cycleDurationSec,
        otherworldMode,
        otherworldActive: resolveOtherworldActive(nowMs),
        pulseOverride,
        holidayPreset,
      },
      activeMarquees: dyn.activeMarquees,
      activeTreasures: dyn.activeTreasures,
      activeAds: dyn.activeAds,
      activeMerchants: dyn.activeMerchants,
      fireworkShow:
        typeof getStore()?.getActiveFireworkShowPayload === 'function'
          ? getStore().getActiveFireworkShowPayload(nowMs)
          : null,
    };
  }

  function isWhitelistedForMaintenance(client, {
    whitelistUserIds = [],
    whitelistUsernames = [],
    whitelistIps = [],
    authUser = null,
    spareAuthors = true,
  } = {}) {
    const role = authUser?.role || client?.role || 'guest';
    if (spareAuthors && role === 'author') return true;

    const uid = String(authUser?.id || client?.userId || '').trim();
    if (uid && Array.isArray(whitelistUserIds) && whitelistUserIds.length > 0) {
      for (let i = 0; i < whitelistUserIds.length; i++) {
        if (String(whitelistUserIds[i]).trim() === uid) return true;
      }
    }

    const uname = String(authUser?.username || client?.username || '').trim().toLowerCase();
    if (uname && Array.isArray(whitelistUsernames) && whitelistUsernames.length > 0) {
      for (let i = 0; i < whitelistUsernames.length; i++) {
        if (String(whitelistUsernames[i]).trim().toLowerCase() === uname) return true;
      }
    }

    const cip = normalizeIpSimple(client?.clientIp || '');
    if (cip && Array.isArray(whitelistIps) && whitelistIps.length > 0) {
      for (let i = 0; i < whitelistIps.length; i++) {
        if (normalizeIpSimple(String(whitelistIps[i])) === cip) return true;
      }
    }

    return false;
  }

  function isAuthorWorldAdmin(client) {
    return Boolean(
      client &&
      !client.guest &&
      client.role === 'author'
    );
  }

  function resolveOtherworldActive(nowMs = Date.now()) {
    if (otherworldMode === 'force_on') return true;
    if (otherworldMode === 'force_off') return false;
    if (manualOtherworldOverride !== null) {
      if (manualOtherworldExpiresAtMs > 0 && nowMs >= manualOtherworldExpiresAtMs) {
        manualOtherworldOverride = null;
        manualOtherworldExpiresAtMs = 0;
      } else {
        return manualOtherworldOverride;
      }
    }
    return isOtherworldWindow(nowMs);
  }

  function computeWorldTimeHours(nowMs = Date.now()) {
    if (timePaused) {
      const wrappedFrozen = ((frozenTimeHours % 24) + 24) % 24;
      return Math.round(wrappedFrozen * 10000) / 10000;
    }
    const elapsedSec = Math.max(0, (nowMs - worldEpochMs) / 1000);
    const raw = (startHours + (elapsedSec / cycleDurationSec) * 24) % 24;
    const wrapped = raw < 0 ? raw + 24 : raw;
    return Math.round(wrapped * 10000) / 10000;
  }

  function getWorldEnv(nowMs = Date.now(), extra = null) {
    weatherDirector.advance(nowMs);
    const owActive = resolveOtherworldActive(nowMs);
    return {
      timeHours: computeWorldTimeHours(nowMs),
      ...weatherDirector.snapshot(),
      timePaused,
      otherworldActive: owActive,
      otherworldMode,
      manualOtherworld: otherworldMode !== 'auto' || manualOtherworldOverride !== null,
      cycleDurationSec,
      pulseOverride,
      holidayPreset,
      serverTimeMs: nowMs,
      ...(extra && typeof extra === 'object' ? extra : {}),
    };
  }

  function broadcastWorldEnv(nowMs = Date.now(), extra = null) {
    if (closed) return null;
    const env = getWorldEnv(nowMs, extra);
    weatherDirector.consumeChange();
    lastOtherworldActive = env.otherworldActive;
    const payload = JSON.stringify({
      type: 'world_env',
      t: 'world_env',
      ...env,
    });
    const nonCritical = !extra;
    for (const client of clients.values()) {
      if (client.welcomed && client.ws && client.ws.readyState === WebSocket.OPEN) {
        safeSendRaw(client, payload, { nonCritical });
      }
    }
    return env;
  }

  function setAdminWorldEnv(config, { actor = 'admin' } = {}) {
    const nowMs = Date.now();
    const weatherChanged = weatherDirector.apply(config, nowMs, actor);
    applyWorldDirectorState(config, nowMs);
    return broadcastWorldEnv(nowMs, { changedBy: 'admin', actor, weatherChanged });
  }

  hydrateOpsStateFromStore();

  function releaseGuestIpSlot(client) {
    if (!client || !client.guestIpCounted) return;
    client.guestIpCounted = false;
    const nextCnt = (ipGuestConnections.get(client.clientIp) || 1) - 1;
    if (nextCnt <= 0) ipGuestConnections.delete(client.clientIp);
    else ipGuestConnections.set(client.clientIp, nextCnt);
  }

  function acquireGuestIpSlot(client) {
    if (!client) return true;
    if (isLoopbackRateExempt(client.clientIp)) return true;
    if (client.guestIpCounted) return true;
    const current = ipGuestConnections.get(client.clientIp) || 0;
    if (current >= effectiveMaxGuestPerIp) return false;
    ipGuestConnections.set(client.clientIp, current + 1);
    client.guestIpCounted = true;
    return true;
  }

  function setVisiblePeer(watcher, peerId, ver) {
    if (!watcher || !peerId) return;
    const had = watcher.visiblePeers.has(peerId);
    watcher.visiblePeers.set(peerId, ver);
    if (!had) {
      let set = peerWatchers.get(peerId);
      if (!set) {
        set = new Set();
        peerWatchers.set(peerId, set);
      }
      set.add(watcher);
    }
  }

  function deleteVisiblePeer(watcher, peerId) {
    if (!watcher || !peerId) return;
    if (!watcher.visiblePeers.delete(peerId)) return;
    const set = peerWatchers.get(peerId);
    if (set) {
      set.delete(watcher);
      if (set.size === 0) peerWatchers.delete(peerId);
    }
  }

  function clearVisiblePeers(watcher) {
    if (!watcher || watcher.visiblePeers.size === 0) return;
    for (const peerId of watcher.visiblePeers.keys()) {
      const set = peerWatchers.get(peerId);
      if (set) {
        set.delete(watcher);
        if (set.size === 0) peerWatchers.delete(peerId);
      }
    }
    watcher.visiblePeers.clear();
  }

  function scheduleDeferredDisconnectBroadcasts() {
    if (deferredBroadcastScheduled || closed) return;
    deferredBroadcastScheduled = true;
    queueMicrotask(() => {
      deferredBroadcastScheduled = false;
      if (closed) {
        deferredRushBroadcast = false;
        deferredSgUpdates.clear();
        return;
      }
      const now = Date.now();
      if (deferredRushBroadcast) {
        deferredRushBroadcast = false;
        tickRushRoom(now);
        broadcastRushState(now);
      }
      if (deferredSgUpdates.size > 0) {
        const tasks = Array.from(deferredSgUpdates.values());
        deferredSgUpdates.clear();
        for (let i = 0; i < tasks.length; i++) {
          try {
            tasks[i](now);
          } catch (err) {
            console.warn('[MultiplayerServer] deferred sg broadcast error:', err?.message || err);
          }
        }
      }
    });
  }

  function safeSendRaw(client, rawText, { nonCritical = false, maxBytes = MAX_OUTBOUND_PACKET_BYTES } = {}) {
    if (!client || !client.ws || client.ws.readyState !== WebSocket.OPEN) return false;
    if (typeof rawText !== 'string') return false;
    if (rawText.length > maxBytes || (rawText.length * 3 > maxBytes && Buffer.byteLength(rawText, 'utf8') > maxBytes)) {
      const now = Date.now();
      if (now - lastOversizeLogMs > 5000) {
        lastOversizeLogMs = now;
        console.warn(`[MultiplayerServer] Dropped oversized outbound WS packet (${rawText.length} chars > ${maxBytes}B) for ${client.id}`);
      }
      return false;
    }
    if (client.ws.bufferedAmount > MAX_STALLED_BUFFERED_BYTES) {
      try {
        client.ws.terminate();
      } catch {}
      handleDisconnect(client);
      return false;
    }
    if (nonCritical && client.ws.bufferedAmount >= MAX_STATE_BUFFERED_BYTES) {
      return false;
    }
    try {
      client.ws.send(rawText);
      return true;
    } catch {
      return false;
    }
  }

  function sendJson(client, obj, opts = undefined) {
    return safeSendRaw(client, JSON.stringify(obj), opts);
  }

  function sendIndoorLeaveAll(client) {
    if (!client || client.visiblePeers.size === 0) return;
    const leftIds = Array.from(client.visiblePeers.keys());
    clearVisiblePeers(client);
    safeSendRaw(client, `{"t":"leave","ids":${JSON.stringify(leftIds)}}`);
  }

  function setClientHomeRoom(client, nextRawHomeKey) {
    if (!client) return false;
    const nextKey = client.ind ? sanitizeHomeKey(nextRawHomeKey) : '';
    const prevKey = client.homeKey || '';
    if (nextKey === prevKey) return false;
    if (prevKey) {
      const prevSet = homeRooms.get(prevKey);
      if (prevSet) {
        prevSet.delete(client);
        if (prevSet.size === 0) homeRooms.delete(prevKey);
      }
    }
    client.homeKey = nextKey;
    if (nextKey) {
      let nextSet = homeRooms.get(nextKey);
      if (!nextSet) {
        nextSet = new Set();
        homeRooms.set(nextKey, nextSet);
      }
      nextSet.add(client);
    }
    return true;
  }

  function sanitizeHomeStateSnapshot(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const strList = (arr, maxItems = 48, maxLen = 40) => {
      if (!Array.isArray(arr)) return undefined;
      const out = [];
      const seen = new Set();
      for (let i = 0; i < arr.length && out.length < maxItems; i++) {
        const s = typeof arr[i] === 'string' ? arr[i].trim().slice(0, maxLen) : '';
        if (s && !seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      }
      return out;
    };
    const out = {};
    const theme = typeof raw.theme === 'string' ? raw.theme.trim().slice(0, 32) : (typeof raw.themeId === 'string' ? raw.themeId.trim().slice(0, 32) : '');
    if (theme) out.theme = theme;
    const aqTier = typeof raw.aquariumTier === 'string' ? raw.aquariumTier.trim().slice(0, 24) : '';
    if (aqTier) out.aquariumTier = aqTier;
    const ownerNick = typeof raw.ownerNick === 'string' ? stripUnsafeText(raw.ownerNick, 24) : '';
    if (ownerNick) out.ownerNick = ownerNick;
    const ownerRes = typeof raw.ownerResidentNo === 'string' ? raw.ownerResidentNo.trim().slice(0, 32) : '';
    if (ownerRes) out.ownerResidentNo = ownerRes;
    const furn = strList(raw.ownedFurniture, 48, 40);
    if (furn) out.ownedFurniture = furn;
    const decor = strList(raw.ownedDecor, 64, 48);
    if (decor) out.ownedDecor = decor;
    const veh = strList(raw.ownedVehicles, 48, 32);
    if (veh) out.ownedVehicles = veh;
    if (Array.isArray(raw.aquariumFish)) {
      out.aquariumFish = raw.aquariumFish.slice(0, getAquariumMaxSlots(aqTier)).map((f) => ({
        catchId: typeof f?.catchId === 'string' ? f.catchId.slice(0, 80) : '',
        id: typeof f?.id === 'string' ? f.id.trim().slice(0, 32) : '',
        name: typeof f?.name === 'string' ? stripUnsafeText(f.name, 24) : '',
        rarity: typeof f?.rarity === 'string' ? f.rarity.trim().slice(0, 16) : 'common',
        weightKg: Number.isFinite(Number(f?.weightKg)) ? r2(clamp(Number(f.weightKg), 0, 500)) : 0,
        colorHex: typeof f?.colorHex === 'string' ? f.colorHex.trim().slice(0, 16) : '#f59e0b',
      })).filter((f) => f.id);
    }
    if (raw.trophyStats && typeof raw.trophyStats === 'object' && !Array.isArray(raw.trophyStats)) {
      out.trophyStats = {
        letterBoat: raw.trophyStats.letterBoat === true,
        netWorthTier: Math.max(0, Math.min(10, Math.floor(Number(raw.trophyStats.netWorthTier) || 0))),
        fishCount: Math.max(0, Math.floor(Number(raw.trophyStats.fishCount) || 0)),
        rushWins: Math.max(0, Math.floor(Number(raw.trophyStats.rushWins) || 0)),
        driftBest: Math.max(0, Math.floor(Number(raw.trophyStats.driftBest) || 0)),
        generosityTotal: Math.max(0, Math.floor(Number(raw.trophyStats.generosityTotal) || 0)),
      };
    }
    if (Array.isArray(raw.savedPhotos)) {
      out.savedPhotos = raw.savedPhotos.slice(0, 6).map((ph) => ({
        id: typeof ph?.id === 'string' ? ph.id.trim().slice(0, 40) : '',
        title: typeof ph?.title === 'string' ? stripUnsafeText(ph.title, 28) : '柳州实景明信片',
        district: typeof ph?.district === 'string' ? stripUnsafeText(ph.district, 24) : '百里柳江',
        dataUrl: typeof ph?.dataUrl === 'string' && ph.dataUrl.startsWith('data:image/') && ph.dataUrl.length <= 160000 ? ph.dataUrl : '',
        takenAt: Number.isFinite(Number(ph?.takenAt)) ? Math.floor(Number(ph.takenAt)) : 0,
      })).filter((ph) => ph.id && ph.dataUrl);
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  function pushHomeRoomSyncOnEnter(client, homeKey) {
    if (!client || !homeKey || !client.welcomed || client.cleanedUp || !client.ind) return;
    const room = homeRooms.get(homeKey);
    if (room && room.size > 1) {
      const trimForClient = client.deviceTier === 'mobile';
      const existingPeersJson = [];
      const existingPeerIds = [];
      const existingPeerVers = [];
      for (const peer of room) {
        if (!peer || peer === client || !peer.welcomed || peer.cleanedUp || !peer.ind || peer.homeKey !== homeKey) {
          continue;
        }
        // 无论室外 AOI 是否刚看过对方，进同屋一律直推完整 join（含最新室内坐标 + homeKey + cosmetics），彻底消除同门口先后进屋竞态
        existingPeersJson.push(getPeerJoinJson(peer, trimForClient));
        existingPeerIds.push(peer.id);
        existingPeerVers.push(peer.stateVersion);
        if (peer.ws && peer.ws.readyState === WebSocket.OPEN) {
          if (safeSendRaw(peer, `{"t":"join","peers":[${getPeerJoinJson(client, peer.deviceTier === 'mobile')}]}`)) {
            setVisiblePeer(peer, client.id, client.stateVersion);
          }
        }
      }
      if (existingPeersJson.length > 0 && client.ws && client.ws.readyState === WebSocket.OPEN) {
        if (safeSendRaw(client, `{"t":"join","peers":[${existingPeersJson.join(',')}]}`)) {
          for (let i = 0; i < existingPeerIds.length; i++) {
            setVisiblePeer(client, existingPeerIds[i], existingPeerVers[i]);
          }
        }
      }
    }
    const cachedState = homeRoomStates.get(homeKey);
    if (cachedState && cachedState.snapshot && client.ws && client.ws.readyState === WebSocket.OPEN) {
      sendJson(client, {
        t: 'home_state_update',
        homeKey,
        snapshot: cachedState.snapshot,
      });
    }
  }

  function leaveNonMatchingHomePeers(client, activeHomeKey) {
    if (!client || client.visiblePeers.size === 0) return;
    const room = activeHomeKey ? homeRooms.get(activeHomeKey) : null;
    const leftIds = [];
    for (const peerId of client.visiblePeers.keys()) {
      const peer = clients.get(peerId);
      if (!peer || !room || !room.has(peer)) {
        leftIds.push(peerId);
      }
    }
    if (leftIds.length === 0) return;
    for (let i = 0; i < leftIds.length; i++) {
      deleteVisiblePeer(client, leftIds[i]);
    }
    safeSendRaw(client, `{"t":"leave","ids":${JSON.stringify(leftIds)}}`);
  }

  function emitPeerWcToWatchers(client) {
    if (!client) return;
    const payload = JSON.stringify({
      t: 'peer_wc',
      id: client.id,
      wc: client.wc || null,
    });
    const delivered = new Set();
    const watchers = peerWatchers.get(client.id);
    if (watchers && watchers.size > 0) {
      for (const peer of watchers) {
        if (peer !== client && peer.welcomed && !peer.cleanedUp) {
          delivered.add(peer.id);
          safeSendRaw(peer, payload);
        }
      }
    }
    if (client.yachtGuests && client.yachtGuests.size > 0) {
      for (const guestId of client.yachtGuests.values()) {
        if (delivered.has(guestId)) continue;
        const guest = clients.get(guestId);
        if (guest && guest !== client && guest.welcomed && !guest.cleanedUp) {
          safeSendRaw(guest, payload);
        }
      }
    }
  }

  function emitPeerHomeToWatchers(client) {
    if (!client) return;
    const payload = JSON.stringify({
      t: 'peer_home',
      id: client.id,
      homeKey: client.homeKey || null,
    });
    const watchers = peerWatchers.get(client.id);
    if (watchers && watchers.size > 0) {
      for (const peer of watchers) {
        if (peer !== client && peer.welcomed && !peer.cleanedUp) {
          safeSendRaw(peer, payload, { nonCritical: true });
        }
      }
    }
  }

  function getPeerTupleJson(peer) {
    if (peer.cachedTupleVer === peer.stateVersion && peer.cachedTupleStr) {
      return peer.cachedTupleStr;
    }
    const f = peer.flags || 0;
    const hasVeh = peer.veh !== null && peer.veh !== undefined;
    const hasWc = Boolean(peer.wc && typeof peer.wc === 'object');
    // 保留旧包中车辆、标志与船只的位置。只有垂直运动才附加第 11 项，旧版接收端可忽略。
    const vy = r2(peer.vy);
    const tuple = [peer.id, r2(peer.x), r2(peer.y), r2(peer.z), r3(peer.yaw), r1(peer.spd), peer.act];
    if (hasVeh || f || hasWc || vy) tuple.push(hasVeh ? peer.veh : null);
    if (f || hasWc || vy) tuple.push(f);
    if (hasWc || vy) tuple.push(hasWc ? peer.wc : null);
    if (vy) tuple.push(vy);
    peer.cachedTupleStr = JSON.stringify(tuple);
    peer.cachedTupleVer = peer.stateVersion;
    return peer.cachedTupleStr;
  }

  function getPeerJoinJson(peer, trimParkedVehicles = false) {
    if (trimParkedVehicles) {
      if (peer.cachedMobileJoinVer === peer.stateVersion && peer.cachedMobileJoinStr) {
        return peer.cachedMobileJoinStr;
      }
      peer.cachedMobileJoinStr = JSON.stringify(serializePeerFull(peer, { trimParkedVehicles: true }));
      peer.cachedMobileJoinVer = peer.stateVersion;
      return peer.cachedMobileJoinStr;
    }
    if (peer.cachedJoinVer === peer.stateVersion && peer.cachedJoinStr) {
      return peer.cachedJoinStr;
    }
    peer.cachedJoinStr = JSON.stringify(serializePeerFull(peer));
    peer.cachedJoinVer = peer.stateVersion;
    return peer.cachedJoinStr;
  }

  function markDirty(client, extra = null) {
    if (!client || !client.userId) return null;
    const prev = dirtySaves.get(client.userId);
    const entry = {
      userId: client.userId,
      x: r2(client.x),
      y: r2(client.y),
      z: r2(client.z),
      yaw: r2(client.yaw),
      vehicleId: client.veh,
      mode: client.veh ? 'drive' : (client.act || 'walk'),
      state: { ...(prev && prev.state && typeof prev.state === 'object' ? prev.state : {}), explicitLogout: false },
      ip: client.clientIp || '',
      source: 'ws_save',
      updatedAt: Date.now(),
    };
    if (prev?.progressPatch) {
      entry.progressPatch = prev.progressPatch;
      entry.baseRevision = prev.baseRevision;
    }
    if (extra && typeof extra === 'object') {
      if (extra.x !== undefined && Number.isFinite(Number(extra.x))) {
        entry.x = r2(clamp(Number(extra.x), -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
      }
      if (extra.y !== undefined && Number.isFinite(Number(extra.y))) {
        entry.y = r2(clamp(Number(extra.y), COORD_MIN_Y, COORD_MAX_Y));
      }
      if (extra.z !== undefined && Number.isFinite(Number(extra.z))) {
        entry.z = r2(clamp(Number(extra.z), -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
      }
      if (extra.yaw !== undefined && Number.isFinite(Number(extra.yaw))) {
        entry.yaw = r2(Number(extra.yaw));
      }
      if (extra.vehicleId !== undefined) {
        entry.vehicleId = sanitizeVehicle(extra.vehicleId);
      }
      if (typeof extra.mode === 'string' && extra.mode.trim()) {
        entry.mode = stripUnsafeText(extra.mode, 24);
      }
      if (extra.state && typeof extra.state === 'object') {
        entry.state = { ...entry.state, ...extra.state, explicitLogout: false };
      }
      if (extra.progressPatch && typeof extra.progressPatch === 'object') {
        entry.progressPatch = extra.progressPatch;
        entry.baseRevision = extra.baseRevision;
      }
    }
    // The live transform is the top of a seat. Persist the walkable spot
    // the player stepped from, even if an explicit save came in mid-round.
    if (client.restExit) Object.assign(entry, client.restExit);
    Object.assign(entry, venueStreetSave(entry));
    dirtySaves.set(client.userId, entry);
    return entry;
  }

  function refreshClientFriendsCache(client) {
    if (!client || !client.userId) {
      if (client) client.friendUserIds = null;
      return;
    }
    const store = getStore();
    if (!store || typeof store.getAcceptedFriendIds !== 'function') {
      client.friendUserIds = null;
      return;
    }
    try {
      const ids = store.getAcceptedFriendIds(client.userId);
      client.friendUserIds = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
    } catch {
      client.friendUserIds = null;
    }
  }

  function recordRecentInteraction(clientA, clientB, now = Date.now()) {
    if (!clientA || !clientB || clientA === clientB) return;
    const expiry = now + RECENT_INTERACT_TTL_MS;
    const attach = (owner, otherId) => {
      if (!owner.recentInteractPeers) owner.recentInteractPeers = new Map();
      owner.recentInteractPeers.delete(otherId);
      owner.recentInteractPeers.set(otherId, expiry);
      while (owner.recentInteractPeers.size > RECENT_INTERACT_MAX_PEERS) {
        const oldest = owner.recentInteractPeers.keys().next().value;
        owner.recentInteractPeers.delete(oldest);
      }
    };
    attach(clientA, clientB.id);
    attach(clientB, clientA.id);
  }

  function computeNextCrowdTier(prevTier, density) {
    const t = Math.max(0, Math.min(3, prevTier | 0));
    if (density > CROWD_ULTRA_DENSITY) return 3;
    if (t === 3 && density >= CROWD_ULTRA_DENSITY - CROWD_TIER_HYSTERESIS) return 3;
    if (density > CROWD_EXTREME_DENSITY) return 2;
    if (t >= 2 && density >= CROWD_EXTREME_DENSITY - CROWD_TIER_HYSTERESIS) return 2;
    if (density > CROWD_HIGH_DENSITY) return 1;
    if (t >= 1 && density >= CROWD_HIGH_DENSITY - CROWD_TIER_HYSTERESIS) return 1;
    return 0;
  }

  function resolveEffectiveNearbyCap(client, crowdTier) {
    const baseCap = Math.min(maxNearby, Math.max(1, Number(client.maxNearby) || DEFAULT_CLIENT_MAX_NEARBY));
    if (crowdTier <= 1) return baseCap;
    const tierKey = client.deviceTier || 'default';
    const table = crowdTier >= 3 ? CROWD_ULTRA_NEARBY_CAPS : CROWD_EXTREME_NEARBY_CAPS;
    const crowdCap = table[tierKey] ?? table.default;
    return Math.min(baseCap, crowdCap);
  }

  function flushSingleUser(userId) {
    if (!userId || !authService || typeof authService.saveRealtimeStatesBatch !== 'function') {
      return { ok: true, count: 0 };
    }
    const dirtyEntry = dirtySaves.get(userId);
    const pendingEntry = pendingFlushMap.get(userId);
    const entry = dirtyEntry || pendingEntry;
    if (!entry) return { ok: true, count: 0 };
    dirtySaves.delete(userId);
    pendingFlushMap.delete(userId);
    try {
      const res = authService.saveRealtimeStatesBatch([entry]);
      if (res && Array.isArray(res.clampedUsers) && res.clampedUsers.length > 0) {
        for (const item of res.clampedUsers) {
          pushProfileSync(item.userId, { reason: 'anticheat_clamped', saveRevision: item.saveRevision || 0 });
        }
      }
      return res || { ok: true, count: 1 };
    } catch (err) {
      console.error('[MultiplayerServer] flushSingleUser failed:', userId, err);
      if (!dirtySaves.has(userId)) dirtySaves.set(userId, entry);
      return { ok: false, count: 0 };
    }
  }

  function writeRealtimeBatchSlice(slice) {
    if (!Array.isArray(slice) || slice.length === 0) return { ok: true, count: 0 };
    try {
      const res = authService.saveRealtimeStatesBatch(slice);
      if (res && Array.isArray(res.clampedUsers) && res.clampedUsers.length > 0) {
        for (const item of res.clampedUsers) {
          pushProfileSync(item.userId, { reason: 'anticheat_clamped', saveRevision: item.saveRevision || 0 });
        }
      }
      return res || { ok: true, count: slice.length };
    } catch (err) {
      console.error('[MultiplayerServer] flushDirtyStates slice failed:', err);
      for (let i = 0; i < slice.length; i++) {
        const entry = slice[i];
        if (entry && entry.userId && !dirtySaves.has(entry.userId)) {
          dirtySaves.set(entry.userId, entry);
        }
      }
      return { ok: false, count: 0 };
    }
  }

  function drainNextFlushChunk() {
    chunkedFlushImmediate = null;
    if (closed || !authService || typeof authService.saveRealtimeStatesBatch !== 'function') {
      chunkedFlushInProgress = false;
      return;
    }
    if (pendingFlushMap.size === 0) {
      chunkedFlushInProgress = false;
      return;
    }

    const slice = [];
    for (const [uid, queuedEntry] of pendingFlushMap) {
      pendingFlushMap.delete(uid);
      const newer = dirtySaves.get(uid);
      if (newer) {
        dirtySaves.delete(uid);
        slice.push(newer);
      } else {
        slice.push(queuedEntry);
      }
      if (slice.length >= FLUSH_CHUNK_SIZE) break;
    }

    if (slice.length > 0) {
      writeRealtimeBatchSlice(slice);
    }

    if (pendingFlushMap.size > 0 && !closed) {
      chunkedFlushImmediate = setImmediate(drainNextFlushChunk);
    } else {
      chunkedFlushInProgress = false;
    }
  }

  function flushDirtyStatesChunked() {
    if (closed || !authService || typeof authService.saveRealtimeStatesBatch !== 'function') {
      return { ok: true, count: 0, scheduled: false };
    }
    if (dirtySaves.size === 0 && pendingFlushMap.size === 0) {
      return { ok: true, count: 0, scheduled: false };
    }
    // 合并最新脏数据至分片待写队列，按 userId 去重并保留最新状态
    if (dirtySaves.size > 0) {
      for (const [uid, entry] of dirtySaves) {
        pendingFlushMap.set(uid, entry);
      }
      dirtySaves.clear();
    }
    if (chunkedFlushInProgress) {
      return { ok: true, scheduled: true, pending: pendingFlushMap.size };
    }
    chunkedFlushInProgress = true;
    // 若总待写量 <= 单片上限，仍走单片直接写完；否则用 setImmediate 分片让出事件循环，避免 300+ 人同步卡顿
    if (pendingFlushMap.size <= FLUSH_CHUNK_SIZE) {
      const slice = Array.from(pendingFlushMap.values());
      pendingFlushMap.clear();
      chunkedFlushInProgress = false;
      return writeRealtimeBatchSlice(slice);
    }
    drainNextFlushChunk();
    return { ok: true, scheduled: true, pending: pendingFlushMap.size };
  }

  function flushDirtyStates() {
    if (chunkedFlushImmediate) {
      clearImmediate(chunkedFlushImmediate);
      chunkedFlushImmediate = null;
    }
    chunkedFlushInProgress = false;
    if ((dirtySaves.size === 0 && pendingFlushMap.size === 0) || !authService || typeof authService.saveRealtimeStatesBatch !== 'function') {
      return { ok: true, count: 0 };
    }
    // 同步全量刷盘（停服 / 维护踢人 / 异常退出）：合并待写分片队列与最新脏表，绝不丢档
    const merged = new Map();
    for (const [uid, entry] of pendingFlushMap) merged.set(uid, entry);
    pendingFlushMap.clear();
    for (const [uid, entry] of dirtySaves) merged.set(uid, entry);
    dirtySaves.clear();
    const entries = Array.from(merged.values());
    return writeRealtimeBatchSlice(entries);
  }

  function resolveAuthUser(token) {
    if (!token || typeof token !== 'string' || !authService || typeof authService.verifySessionToken !== 'function') {
      return null;
    }
    try {
      return authService.verifySessionToken(token.trim()) || null;
    } catch (err) {
      console.warn('[MultiplayerServer] verifySessionToken error:', err?.message || err);
      return null;
    }
  }

  function isResumableSavedState(st, nowMs = Date.now()) {
    if (!st || typeof st !== 'object') return false;
    if (!Number.isFinite(Number(st.x)) || !Number.isFinite(Number(st.z))) return false;
    if (st.state && typeof st.state === 'object' && st.state.explicitLogout === true) return false;
    const updatedAt = Number(st.updatedAt) || 0;
    if (updatedAt <= 0) return false;
    const ageMs = nowMs - updatedAt;
    return ageMs >= -60000 && ageMs <= RESUME_SAVED_STATE_WINDOW_MS;
  }

  function markUserExplicitLogout(userId) {
    if (!userId || typeof userId !== 'string') return false;
    onUserPresence?.(userId, 'logout');
    dirtySaves.delete(userId);
    pendingFlushMap.delete(userId);
    const conn = userConnections.get(userId);
    if (conn) {
      boards.drop(conn);
      pool.drop(conn);
      walks.drop(conn);
      trades?.drop(conn);
      userConnections.delete(userId);
      conn.hasPosition = false;
      conn.authToken = '';
      conn.userId = null;
      conn.username = '';
      conn.guest = true;
      conn.role = 'guest';
      conn.residentNo = '';
      conn.friendUserIds = null;
      conn.stateVersion++;
      invalidateMapPlayersCache();
    }
    return true;
  }

  function loadSavedState(userId) {
    if (!userId || !authService || typeof authService.getRealtimeState !== 'function') {
      return null;
    }
    try {
      return authService.getRealtimeState(userId) || null;
    } catch (err) {
      console.warn('[MultiplayerServer] getRealtimeState error:', err?.message || err);
      return null;
    }
  }

  function collectNearbyRecipients(sender, includeSender = false, { maxRecipients = 0, mustInclude = null } = {}) {
    const recipients = new Set();
    if (includeSender) recipients.add(sender);
    if (mustInclude && mustInclude.welcomed && !mustInclude.cleanedUp) {
      recipients.add(mustInclude);
    }
    if (sender.ind) {
      if (sender.homeKey) {
        const room = homeRooms.get(sender.homeKey);
        if (room) {
          for (const peer of room) {
            if (peer && peer !== sender && peer.welcomed && !peer.cleanedUp && peer.ind && peer.homeKey === sender.homeKey) {
              recipients.add(peer);
            }
          }
        }
      }
      return recipients;
    }

    const defaultCap = sender.lastLocalDensity > CROWD_EXTREME_DENSITY
      ? MAX_NEARBY_EVENT_RECIPIENTS_CROWD
      : MAX_NEARBY_EVENT_RECIPIENTS;
    const cap = maxRecipients > 0 ? Math.max(1, Math.floor(maxRecipients)) : defaultCap;

    // 0. 同船游艇/画舫房主与全部同船访客始终必达（确保甲板烟花/鸣笛/热舞/换装 100% 互通）
    if (sender.yachtHostId) {
      const yHost = clients.get(sender.yachtHostId);
      if (yHost && yHost !== sender && yHost.welcomed && !yHost.ind && !yHost.cleanedUp) {
        recipients.add(yHost);
        if (yHost.yachtGuests && yHost.yachtGuests.size > 0) {
          for (const coId of yHost.yachtGuests.values()) {
            const co = clients.get(coId);
            if (co && co !== sender && co.welcomed && !co.ind && !co.cleanedUp) {
              recipients.add(co);
            }
          }
        }
      }
    }
    if (sender.yachtGuests && sender.yachtGuests.size > 0) {
      for (const guestId of sender.yachtGuests.values()) {
        const guest = clients.get(guestId);
        if (guest && guest !== sender && guest.welcomed && !guest.ind && !guest.cleanedUp) {
          recipients.add(guest);
        }
      }
    }

    // 1. 优先覆盖距离最近的 AOI 邻居
    const nearbyIds = aoi.queryNearby(sender.id, sender.x, sender.z, Math.min(maxNearby, cap));
    for (let i = 0; i < nearbyIds.length && recipients.size < cap; i++) {
      const peer = clients.get(nearbyIds[i]);
      if (peer && peer.welcomed && !peer.ind && !peer.cleanedUp) {
        recipients.add(peer);
      }
    }

    // 2. 通过反向 watchers 集合补齐非对称可见观察者，同时封顶防 250 人同点扇出风暴（优先在线好友）
    const watchers = peerWatchers.get(sender.id);
    if (watchers && recipients.size < cap) {
      const friendSet = sender.friendUserIds;
      if (friendSet && friendSet.size > 0) {
        for (const peer of watchers) {
          if (recipients.size >= cap) break;
          if (peer !== sender && peer.welcomed && !peer.ind && !peer.cleanedUp && peer.userId && friendSet.has(peer.userId)) {
            recipients.add(peer);
          }
        }
      }
      if (recipients.size < cap) {
        for (const peer of watchers) {
          if (recipients.size >= cap) break;
          if (
            peer !== sender &&
            peer.welcomed &&
            !peer.ind &&
            !peer.cleanedUp &&
            peer.ws &&
            peer.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
          ) {
            recipients.add(peer);
          }
        }
      }
    }

    return recipients;
  }

  function broadcastProfileUpdate(client) {
    const msg = {
      t: 'p',
      id: client.id,
      userId: client.userId || '',
      nick: client.nick,
      residentNo: client.residentNo,
      role: client.role,
      guest: client.guest,
      avatar: client.avatar,
      gender: client.gender,
    };
    if (client.ninebotMods && typeof client.ninebotMods === 'object') {
      msg.ninebotMods = client.ninebotMods;
    }
    const payload = JSON.stringify(msg);
    const recipients = collectNearbyRecipients(client, false);
    for (const peer of recipients) {
      safeSendRaw(peer, payload, { nonCritical: true });
    }
  }

  function applyAuthAndWelcome(client, { token = '', guestName = '', nick = '', avatar = null, gender = null, ninebotMods = null, cosmetics = null, deviceTier = null, x = null, y = null, z = null, yaw = null, ind = undefined, homeKey = undefined, wc = undefined } = {}) {
    if (client.welcomeTimer) {
      clearTimeout(client.welcomeTimer);
      client.welcomeTimer = null;
    }

    if (deviceTier !== null && deviceTier !== undefined && deviceTier !== '') {
      const resolvedTier = resolveClientDeviceTier(deviceTier, maxNearby);
      client.deviceTier = resolvedTier.deviceTier;
      client.maxNearby = resolvedTier.maxNearby;
    }

    const prevUserId = client.userId;
    const wasWelcomed = client.welcomed;
    const authUser = token ? resolveAuthUser(token) : null;
    const authNow = Date.now();
    if (prevUserId && prevUserId !== authUser?.id) {
      boards.drop(client, authNow);
      pool.drop(client, authNow);
      walks.drop(client, authNow);
      trades?.drop(client);
      client.walkPacketAt = 0;
    }
    const store = getStore();
    let savedState = null;

    if (authUser && authUser.id) {
      releaseGuestIpSlot(client);
      const newUserId = String(authUser.id);

      // 封禁校验（兼容 AuthService 已透传或尚未透传 bannedUntil 字段两种情况）
      let bannedUntil = Number(authUser.bannedUntil) || 0;
      let banReason = typeof authUser.banReason === 'string' ? authUser.banReason : '';
      if (authUser.bannedUntil === undefined && store && typeof store.getUserById === 'function') {
        try {
          const dbUser = store.getUserById(newUserId);
          if (dbUser) {
            bannedUntil = Number(dbUser.bannedUntil) || 0;
            banReason = typeof dbUser.banReason === 'string' ? dbUser.banReason : '';
          }
        } catch {}
      }
      if (bannedUntil > authNow) {
        client.kicked = true;
        const reason = banReason || '账号已被封禁';
        sendJson(client, {
          t: 'ops_kick',
          code: 'banned',
          reason,
          message: reason,
          bannedUntil,
        });
        try {
          client.ws.close(4004, 'banned');
        } catch {}
        return;
      }

      // 停服维护白名单门禁
      if (opsState.maintenance.enabled) {
        const m = opsState.maintenance;
        const allowed = isWhitelistedForMaintenance(client, {
          whitelistUserIds: m.whitelistUserIds,
          whitelistUsernames: m.whitelistUsernames,
          whitelistIps: m.whitelistIps,
          authUser,
          spareAuthors: true,
        });
        if (!allowed) {
          client.kicked = true;
          sendJson(client, {
            t: 'ops_kick',
            code: 'maintenance',
            reason: 'maintenance',
            title: m.title,
            message: m.message,
            etaText: m.etaText,
          });
          try {
            client.ws.close(4005, 'maintenance');
          } catch {}
          return;
        }
      }

      // If this client previously held a different userId, flush & detach old binding
      if (prevUserId && prevUserId !== newUserId) {
        if (client.hasPosition) markDirty(client);
        flushSingleUser(prevUserId);
        if (userConnections.get(prevUserId) === client) {
          userConnections.delete(prevUserId);
        }
      }

      // If another open socket is connected as this same userId, flush its latest state first and replace it cleanly
      const existingConn = userConnections.get(newUserId);
      if (existingConn && existingConn !== client) {
        if (existingConn.hasPosition) {
          markDirty(existingConn);
        }
        flushSingleUser(newUserId);
        boards.drop(existingConn);
        pool.drop(existingConn);
        walks.drop(existingConn);
        trades?.drop(existingConn);
        existingConn.replaced = true;
        try {
          existingConn.ws.close(4001, 'session_replaced');
        } catch {}
      } else {
        // Flush any pending dirty state from a recent disconnect before loading
        flushSingleUser(newUserId);
      }

      userConnections.set(newUserId, client);
      client.authToken = token;
      client.userId = newUserId;
      refreshClientFriendsCache(client);
      client.username = typeof authUser.username === 'string' ? authUser.username.trim().toLowerCase() : '';
      client.guest = false;
      client.role = authUser.role || 'resident';
      client.residentNo = typeof authUser.residentNo === 'string' ? authUser.residentNo : '';
      client.mutedUntil = Math.max(0, Number(authUser.mutedUntil) || 0);
      client.nameModeratedLock = Boolean(authUser.nameModeratedAt && Number(authUser.renameChances) > 0);
      const safeFallback = makeSafeResidentName(client.residentNo, newUserId);
      const dbNick = typeof authUser.nickname === 'string' ? authUser.nickname.trim() : '';
      // 若玩家尚未建档起名且账号名为纯数字（如手机号/QQ号），公开联机直接使用默认安全市民名，
      // 避免每次连接都把手机号以 nickname 场景反复送去 TMS 被拒又无法持久化的死循环扣费。
      const rawUsernameFallback = (!authUser.usernameFlagged && !/^\d{6,20}$/.test(String(authUser.username || '').trim()))
        ? authUser.username
        : safeFallback;
      const rawCandidate = dbNick || rawUsernameFallback || safeFallback;
      const cleanedAuthNick = sanitizeNick(rawCandidate, safeFallback);
      const localOk = !moderator || moderator.checkLocalSync(cleanedAuthNick, { scene: 'nickname' }).ok;
      client.nick = localOk ? cleanedAuthNick : safeFallback;
      // 已建档昵称（dbNick）在首次建档 /api/auth/check-name + /api/profile/save 及 /api/profile/rename 时
      // 均已通过双层强审核；重连仅跑 0ms 本地校验，不再每次 WS 重连重复调用计费 TMS API。
      // 仅对“尚无 dbNick、临时回落到非数字 username”的极少数未建档账号，借助 7 天持久化缓存做兜底复核。
      if (!dbNick && localOk && moderator?.tmsEnabled && client.nick !== safeFallback) {
        const expectedNick = client.nick;
        void moderator
          .moderateText(expectedNick, {
            scene: 'nickname',
            userId: newUserId,
            username: client.username || '',
            nick: expectedNick,
            ip: client.clientIp,
          })
          .then((res) => {
            if (client.cleanedUp || client.userId !== newUserId || client.nick !== expectedNick) return;
            if (!res.ok && !res.transientError) {
              client.nick = safeFallback;
              client.stateVersion++;
              invalidateMapPlayersCache();
              broadcastProfileUpdate(client);
            }
          })
          .catch(() => {});
      }
      client.gender = sanitizeGender(gender || authUser.gender, client.gender);
      const authAvatar = sanitizeAvatar(authUser.avatar);
      const incomingAvatar = avatar ? sanitizeAvatar(avatar) : null;
      client.avatar = incomingAvatar && Object.keys(incomingAvatar).length > 0
        ? { ...authAvatar, ...incomingAvatar }
        : (Object.keys(authAvatar).length > 0 ? authAvatar : client.avatar);

      if (store && typeof store.recordUserDailyActivity === 'function') {
        try {
          store.recordUserDailyActivity(newUserId, authNow);
        } catch {}
      }

      const rawSavedState = loadSavedState(newUserId);
      savedState = isResumableSavedState(rawSavedState, Date.now()) ? rawSavedState : null;
      if (savedState && Number.isFinite(Number(savedState.x)) && Number.isFinite(Number(savedState.z)) && !client.hasPosition) {
        client.x = clamp(Number(savedState.x), -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
        client.y = Number.isFinite(Number(savedState.y)) ? clamp(Number(savedState.y), COORD_MIN_Y, COORD_MAX_Y) : 0;
        client.z = clamp(Number(savedState.z), -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
        client.yaw = Number.isFinite(Number(savedState.yaw)) ? Number(savedState.yaw) : 0;
        if (savedState.vehicleId !== undefined) {
          client.veh = sanitizeVehicle(savedState.vehicleId);
        }
        client.hasPosition = true;
      }
    } else {
      // 安全加固：生产环境强制要求已注册登录居民账号才可接入联机服，彻底关闭未登录游客免登入口
      if (!effectiveAllowGuest) {
        if (prevUserId) {
          if (client.hasPosition) markDirty(client);
          flushSingleUser(prevUserId);
          if (userConnections.get(prevUserId) === client) {
            userConnections.delete(prevUserId);
          }
        }
        client.kicked = true;
        sendJson(client, {
          t: 'err',
          code: 'auth_required',
          msg: '请先注册或登录居民账号后再进入联机频道',
        });
        try {
          client.ws.close(4001, 'auth_required');
        } catch {}
        return;
      }

      // Guest mode (local dev / automated tests only): 匿名游客仍按单 IP 严控上限（默认 12）
      if (!acquireGuestIpSlot(client)) {
        client.kicked = true;
        sendJson(client, {
          t: 'err',
          code: 'guest_ip_limit',
          msg: '当前网络匿名游客连接数已达上限，请登录账号后继续游玩',
        });
        try {
          client.ws.close(4008, 'guest_ip_limit');
        } catch {}
        return;
      }
      if (opsState.maintenance.enabled) {
        const m = opsState.maintenance;
        const allowed = isWhitelistedForMaintenance(client, {
          whitelistUserIds: m.whitelistUserIds,
          whitelistUsernames: m.whitelistUsernames,
          whitelistIps: m.whitelistIps,
          authUser: null,
          spareAuthors: true,
        });
        if (!allowed) {
          client.kicked = true;
          sendJson(client, {
            t: 'ops_kick',
            code: 'maintenance',
            reason: 'maintenance',
            title: m.title,
            message: m.message,
            etaText: m.etaText,
          });
          try {
            client.ws.close(4005, 'maintenance');
          } catch {}
          return;
        }
      }

      if (prevUserId) {
        if (client.hasPosition) markDirty(client);
        flushSingleUser(prevUserId);
        if (userConnections.get(prevUserId) === client) {
          userConnections.delete(prevUserId);
        }
      }
      client.authToken = '';
      client.userId = null;
      client.username = '';
      client.guest = true;
      client.role = 'guest';
      client.residentNo = '';
      client.mutedUntil = 0;
      client.nameModeratedLock = false;
      // 安全加固：匿名游客强制锁定为系统分配的 `柳州游客#xxxx`，忽略客户端传入的任意 nick/guestName，杜绝冒充居民或官方
      client.nick = client.defaultGuestName;
      if (gender) client.gender = sanitizeGender(gender, client.gender);
      if (avatar && typeof avatar === 'object') {
        const cleanAvatar = sanitizeAvatar(avatar);
        if (Object.keys(cleanAvatar).length > 0) client.avatar = cleanAvatar;
      }
    }

    // Optional initial coordinates passed in hello (only if not yet positioned by savedState)
    const hx = parseFiniteCoord(x);
    const hz = parseFiniteCoord(z);
    if (hx !== null && hz !== null && !savedState) {
      client.x = clamp(hx, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      client.z = clamp(hz, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      const hy = parseFiniteCoord(y);
      if (hy !== null) client.y = clamp(hy, COORD_MIN_Y, COORD_MAX_Y);
      const hyaw = parseFiniteCoord(yaw);
      if (hyaw !== null) client.yaw = hyaw;
      client.hasPosition = true;
    }

    if (ind !== undefined) {
      client.ind = Boolean(ind);
    }
    if (homeKey !== undefined) {
      setClientHomeRoom(client, client.ind ? homeKey : '');
    } else if (!client.ind) {
      setClientHomeRoom(client, '');
    }
    if (wc !== undefined) {
      client.wc = client.ind ? null : sanitizeWatercraftPose(wc);
    } else if (client.ind) {
      client.wc = null;
    }
    if (ninebotMods && typeof ninebotMods === 'object') {
      const cleanMods = sanitizeNinebotMods(ninebotMods);
      if (cleanMods) client.ninebotMods = cleanMods;
    }
    client.journeyTitle = journeyTitle(authUser?.journeyTitle);
    if (cosmetics && typeof cosmetics === 'object' && !Array.isArray(cosmetics)) {
      const cleanCos = sanitizeCompactCosmetics(cosmetics);
      client.cosmetics = cleanCos;
      client.cosmeticsSig = cleanCos ? JSON.stringify(cleanCos) : '';
    }

    if (!wasWelcomed) {
      client.welcomed = true;
      welcomedCount++;
      onlineCountDirty = true;
    }

    client.stateVersion++;
    if (client.ind) {
      aoi.remove(client.id);
      if (client.homeKey) {
        leaveNonMatchingHomePeers(client, client.homeKey);
        pushHomeRoomSyncOnEnter(client, client.homeKey);
      } else {
        sendIndoorLeaveAll(client);
      }
    } else if (client.hasPosition) {
      aoi.upsert(client.id, client.x, client.z);
    }
    invalidateMapPlayersCache();

    const welcomeNow = Date.now();
    sendJson(client, {
      t: 'welcome',
      id: client.id,
      self: serializeSelf(client),
      savedState,
      resumeWindowMs: RESUME_SAVED_STATE_WINDOW_MS,
      onlineCount: welcomedCount,
      serverTime: welcomeNow,
      worldEnv: getWorldEnv(welcomeNow),
      rushState: serializeRushRoom(welcomeNow),
      opsState: buildWelcomeOpsState(welcomeNow),
    }, { maxBytes: MAX_CRITICAL_OUTBOUND_BYTES });

    if (client.userId) onUserPresence?.(client.userId, 'online');
    if (wasWelcomed) {
      broadcastProfileUpdate(client);
    }
  }

  function checkWindowRate(rateObj, windowKey, countKey, now, windowMs, maxCount) {
    if (now - rateObj[windowKey] >= windowMs) {
      rateObj[windowKey] = now;
      rateObj[countKey] = 1;
      return true;
    }
    rateObj[countKey]++;
    return rateObj[countKey] <= maxCount;
  }

  // ---------- 《男生女生向前冲》多人同步开赛室状态机 ----------
  const rushRoom = {
    raceId: 0,
    phase: 'idle', // 'idle' | 'rallying' | 'countdown' | 'racing'
    mode: 'party', // 'party' | 'tv'
    rallied: new Map(), // clientId -> { id, nick, mode, joinedAt }
    participants: new Map(), // clientId -> { id, nick, finished, finishTimeSec, rank, eliminated }
    rallyEndMs: 0,
    startMs: 0,
    finishDeadlineMs: 0,
    finishOrder: [],
  };

  function serializeRushRoom(now = Date.now()) {
    return {
      t: 'rush_state',
      st: now,
      raceId: rushRoom.raceId,
      phase: rushRoom.phase,
      mode: rushRoom.mode,
      rallyEndMs: rushRoom.rallyEndMs,
      startMs: rushRoom.startMs,
      finishDeadlineMs: rushRoom.finishDeadlineMs,
      rallied: Array.from(rushRoom.rallied.values()).map((r) => ({ id: r.id, nick: r.nick, mode: r.mode })),
      participants: Array.from(rushRoom.participants.values()),
      finishOrder: rushRoom.finishOrder,
    };
  }

  function broadcastRushState(now = Date.now(), extraClient = null) {
    if (closed) return;
    const raw = JSON.stringify(serializeRushRoom(now));
    for (const c of clients.values()) {
      if (!c.welcomed || c.cleanedUp || c.ws.readyState !== WebSocket.OPEN) continue;
      const isParticipant =
        c === extraClient ||
        rushRoom.participants.has(c.id) ||
        rushRoom.rallied.has(c.id);
      if (isParticipant || isNearRushVenue(c)) {
        safeSendRaw(c, raw, { nonCritical: !isParticipant });
      }
    }
  }

  function isNearRushVenue(c) {
    if (!c || !c.hasPosition || c.ind) return false;
    const dx = c.x - RUSH_VENUE_X;
    const dz = c.z - RUSH_VENUE_Z;
    return dx * dx + dz * dz <= RUSH_BROADCAST_RADIUS_SQ;
  }

  function broadcastRushEvent(payload, senderClient = null) {
    if (closed) return;
    const raw = JSON.stringify({ t: 'rush_event', st: Date.now(), ...payload });
    for (const c of clients.values()) {
      if (!c.welcomed || c.cleanedUp || c.ws.readyState !== WebSocket.OPEN) continue;
      const isParticipant =
        c === senderClient ||
        rushRoom.participants.has(c.id) ||
        rushRoom.rallied.has(c.id);
      if (isParticipant || isNearRushVenue(c)) {
        safeSendRaw(c, raw, { nonCritical: !isParticipant });
      }
    }
  }

  function launchRushCountdown(now, forcedMode = null) {
    if (rushRoom.rallied.size === 0) return;
    rushRoom.raceId++;
    rushRoom.phase = 'countdown';
    if (forcedMode === 'tv' || forcedMode === 'party') rushRoom.mode = forcedMode;
    rushRoom.rallyEndMs = 0;
    rushRoom.startMs = now + 3000;
    rushRoom.finishDeadlineMs = 0;
    rushRoom.finishOrder = [];
    rushRoom.participants.clear();
    for (const r of rushRoom.rallied.values()) {
      if (rushRoom.participants.size >= RUSH_MAX_PLAYERS) break;
      rushRoom.participants.set(r.id, {
        id: r.id,
        nick: r.nick,
        finished: false,
        finishTimeSec: null,
        rank: null,
        eliminated: false,
      });
    }
    rushRoom.rallied.clear();
    broadcastRushState(now);
  }

  function tickRushRoom(now) {
    let dirty = false;
    if (rushRoom.phase === 'rallying') {
      if (rushRoom.rallied.size === 0) {
        rushRoom.phase = 'idle';
        rushRoom.rallyEndMs = 0;
        dirty = true;
      } else if (rushRoom.rallyEndMs > 0 && now >= rushRoom.rallyEndMs) {
        launchRushCountdown(now);
        return;
      }
    } else if (rushRoom.phase === 'countdown') {
      if (now >= rushRoom.startMs) {
        rushRoom.phase = 'racing';
        dirty = true;
      }
    } else if (rushRoom.phase === 'racing') {
      let aliveUnfinished = 0;
      for (const p of rushRoom.participants.values()) {
        if (!p.finished && !p.eliminated) aliveUnfinished++;
      }
      const timedOut =
        (rushRoom.finishDeadlineMs > 0 && now >= rushRoom.finishDeadlineMs) ||
        now - rushRoom.startMs > 180000;
      if (rushRoom.participants.size === 0 || aliveUnfinished === 0 || timedOut) {
        rushRoom.phase = 'idle';
        rushRoom.finishDeadlineMs = 0;
        rushRoom.participants.clear();
        dirty = true;
      }
    }
    if (dirty) broadcastRushState(now);
  }

  // 街头艺人和打赏。固定街边设施下线后，只同步正在演出的玩家。
  const activeBuskers = new Map(); // playerId -> { id, name, x, z, style, startedAt }
  let sgTipDayKey = getShanghaiDayKey();
  const sgTipDailySender = new Map();
  const sgTipDailyPair = new Map();
  const sgTipDailyReceiver = new Map();
  const sgTipPairLastMs = new Map();

  function refreshSgTipDayIfNeeded(nowMs) {
    const dk = getShanghaiDayKey(nowMs);
    if (dk !== sgTipDayKey) {
      sgTipDayKey = dk;
      sgTipDailySender.clear();
      sgTipDailyPair.clear();
      sgTipDailyReceiver.clear();
      sgTipPairLastMs.clear();
    }
  }

  function collectSgRecipients({
    originClient = null,
    originX = null,
    originZ = null,
    includeLobbySubscribers = true,
    extraClients = null,
    now = Date.now(),
  } = {}) {
    const subscribers = new Set();
    const bystanders = new Set();

    const addSubscriber = (c) => {
      if (c && c.welcomed && !c.cleanedUp && c.ws && c.ws.readyState === WebSocket.OPEN) {
        subscribers.add(c);
        bystanders.delete(c);
      }
    };
    const addBystander = (c) => {
      if (c && !subscribers.has(c) && c.welcomed && !c.cleanedUp && c.ws && c.ws.readyState === WebSocket.OPEN) {
        bystanders.add(c);
      }
    };

    if (originClient) addSubscriber(originClient);
    if (Array.isArray(extraClients)) {
      for (let i = 0; i < extraClients.length; i++) {
        addSubscriber(extraClients[i]);
      }
    }

    let qx = originX;
    let qz = originZ;
    let hasPos = Number.isFinite(qx) && Number.isFinite(qz);
    if (!hasPos && originClient && originClient.hasPosition && !originClient.ind) {
      qx = originClient.x;
      qz = originClient.z;
      hasPos = true;
    }

    if (hasPos) {
      const nearbyIds = aoi.queryWithinRadius(qx, qz, SG_REGION_BROADCAST_RADIUS);
      for (let i = 0; i < nearbyIds.length; i++) {
        addBystander(clients.get(nearbyIds[i]));
      }
    }

    if (includeLobbySubscribers) {
      for (const c of clients.values()) {
        if (!c.welcomed || c.cleanedUp) continue;
        if (c.sgLobbySubAt > 0 && now - c.sgLobbySubAt <= SG_LOBBY_SUB_TTL_MS) {
          addBystander(c);
        } else if (!hasPos && !c.ind) {
          // 无坐标兜底时仍仅推向同城活跃客户端（受 nonCritical 背压保护）
          addBystander(c);
        }
      }
    }

    return { subscribers, bystanders };
  }

  function broadcastSg(obj, opts = undefined) {
    if (closed) return;
    const {
      originClient = null,
      originX = null,
      originZ = null,
      includeLobbySubscribers = true,
      extraClients = null,
      nonCritical = true,
      maxBytes = MAX_OUTBOUND_PACKET_BYTES,
    } = opts || {};
    const raw = JSON.stringify(obj);
    const { subscribers, bystanders } = collectSgRecipients({
      originClient,
      originX,
      originZ,
      includeLobbySubscribers,
      extraClients,
    });
    for (const c of subscribers) {
      safeSendRaw(c, raw, { nonCritical: false, maxBytes });
    }
    for (const c of bystanders) {
      safeSendRaw(c, raw, { nonCritical, maxBytes });
    }
  }

  function syncClientNameInStreetGames(client) {
    if (!client) return;
    const busker = activeBuskers.get(client.id);
    if (busker && busker.name !== client.nick) {
      busker.name = client.nick;
      broadcastSg({
        t: 'sg',
        op: 'busk_state',
        id: busker.id,
        name: busker.name,
        active: true,
        x: busker.x,
        z: busker.z,
        style: busker.style,
      }, { originClient: client, originX: busker.x, originZ: busker.z });
    }
  }

  function cleanupClientStreetGames(client, now = Date.now(), { deferBroadcast = false } = {}) {
    if (!client) return;
    const busker = activeBuskers.get(client.id);
    if (busker) {
      activeBuskers.delete(client.id);
      const buskOffPayload = {
        t: 'sg',
        op: 'busk_state',
        id: client.id,
        name: client.nick,
        active: false,
        x: busker.x,
        z: busker.z,
        style: busker.style,
      };
      const emitBuskOff = () => broadcastSg(buskOffPayload, { originX: busker.x, originZ: busker.z });
      if (deferBroadcast) {
        deferredSgUpdates.set(`busk:${client.id}`, emitBuskOff);
        scheduleDeferredDisconnectBroadcasts();
      } else {
        emitBuskOff();
      }
    }
  }

  function handleStreetGameMessage(client, msg, now) {
    if (!checkWindowRate(client.rate, 'sgWindowStart', 'sgCount', now, 1000, 20)) {
      sendJson(client, { t: 'sg', op: 'error', code: 'rate_limit', msg: '操作太频繁啦，请稍后再试' });
      return;
    }

    const op = typeof msg.op === 'string' ? msg.op.trim() : '';
    if (!op) return;

    if (op === 'list') {
      client.sgLobbySubAt = now;
      sendJson(client, { t: 'sg', op: 'buskers', buskers: [...activeBuskers.values()] }, { maxBytes: MAX_CRITICAL_OUTBOUND_BYTES });
      return;
    }
    if (!['busk', 'tip', 'record'].includes(op)) {
      sendJson(client, { t: 'sg', op: 'error', code: 'retired', msg: '街边游戏已下线，请前往龙城电玩城' });
      return;
    }

    if (op === 'busk') {
      const active = Boolean(msg.active);
      const rawX = parseFiniteCoord(msg.x);
      const rawZ = parseFiniteCoord(msg.z);
      const bx = r2(clamp(rawX !== null ? rawX : client.x, -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
      const bz = r2(clamp(rawZ !== null ? rawZ : client.z, -COORD_LIMIT_XZ, COORD_LIMIT_XZ));
      const style = stripUnsafeText(typeof msg.style === 'string' ? msg.style : 'folk', 24) || 'folk';
      if (active) {
        activeBuskers.set(client.id, {
          id: client.id,
          name: client.nick,
          x: bx,
          z: bz,
          style,
          startedAt: now,
        });
      } else {
        activeBuskers.delete(client.id);
      }
      broadcastSg({
        t: 'sg',
        op: 'busk_state',
        id: client.id,
        name: client.nick,
        active,
        x: bx,
        z: bz,
        style,
      }, { originClient: client, originX: bx, originZ: bz });
      return;
    }

    if (op === 'tip') {
      const amount = Number(msg.amount);
      if (!Number.isInteger(amount) || !SG_ALLOWED_TIPS.has(amount)) {
        sendJson(client, { t: 'sg', op: 'error', code: 'invalid_tip_amount', msg: '打赏金额仅支持 ¥10 或 ¥50' });
        return;
      }
      const targetId = typeof msg.targetId === 'string' ? stripUnsafeText(msg.targetId, 32) : '';
      if (!targetId || targetId === client.id) {
        sendJson(client, { t: 'sg', op: 'error', code: 'invalid_tip_target', msg: '不能给自己打赏哦' });
        return;
      }
      const target = clients.get(targetId);
      if (!target || !target.welcomed || target.cleanedUp) {
        sendJson(client, { t: 'sg', op: 'error', code: 'target_not_found', msg: '对方已离开附近' });
        return;
      }
      if (now - client.rate.sgTipLastMs < SG_TIP_COOLDOWN_MS) {
        sendJson(client, { t: 'sg', op: 'error', code: 'tip_rate_limit', msg: '打赏太快啦，请 10 秒后再试' });
        return;
      }
      refreshSgTipDayIfNeeded(now);
      const senderKey = client.userId || `g:${client.id}`;
      const targetKey = target.userId || `g:${target.id}`;
      if (client.userId && target.userId && client.userId === target.userId) {
        sendJson(client, { t: 'sg', op: 'error', code: 'invalid_tip_target', msg: '不能给自己打赏哦' });
        return;
      }
      const pairKey = `${senderKey}->${targetKey}`;
      const lastPairAt = sgTipPairLastMs.get(pairKey) || 0;
      if (now - lastPairAt < SG_TIP_PAIR_COOLDOWN_MS) {
        sendJson(client, { t: 'sg', op: 'error', code: 'tip_pair_cooldown', msg: '对同一位艺人打赏需间隔 30 秒' });
        return;
      }
      const senderDaily = sgTipDailySender.get(senderKey) || 0;
      if (senderDaily + amount > SG_TIP_DAILY_SENDER_CAP) {
        sendJson(client, { t: 'sg', op: 'error', code: 'tip_daily_sender_cap', msg: `今日累计街头打赏已达上限（¥${SG_TIP_DAILY_SENDER_CAP}）` });
        return;
      }
      const pairDaily = sgTipDailyPair.get(pairKey) || 0;
      if (pairDaily + amount > SG_TIP_DAILY_PAIR_CAP) {
        sendJson(client, { t: 'sg', op: 'error', code: 'tip_daily_pair_cap', msg: `今日对同一位艺人的打赏已达上限（¥${SG_TIP_DAILY_PAIR_CAP}）` });
        return;
      }
      const recvDaily = sgTipDailyReceiver.get(targetKey) || 0;
      if (recvDaily + amount > SG_TIP_DAILY_RECEIVER_CAP) {
        sendJson(client, { t: 'sg', op: 'error', code: 'tip_daily_receiver_cap', msg: '该艺人今日收到的街头打赏已满额' });
        return;
      }
      client.rate.sgTipLastMs = now;
      sgTipPairLastMs.set(pairKey, now);
      sgTipDailySender.set(senderKey, senderDaily + amount);
      sgTipDailyPair.set(pairKey, pairDaily + amount);
      sgTipDailyReceiver.set(targetKey, recvDaily + amount);
      broadcastSg({
        t: 'sg',
        op: 'tip',
        fromId: client.id,
        fromName: client.nick,
        targetId: target.id,
        targetName: target.nick,
        amount,
        ts: now,
      }, {
        originClient: client,
        extraClients: [target],
        originX: target.hasPosition ? target.x : (client.hasPosition ? client.x : null),
        originZ: target.hasPosition ? target.z : (client.hasPosition ? client.z : null),
        includeLobbySubscribers: false,
      });
      return;
    }

    if (op === 'record') {
      if (now - client.rate.sgRecordLastMs < SG_RECORD_COOLDOWN_MS) return;
      const score = Number(msg.score);
      if (!Number.isFinite(score) || score < 0 || score > 9999) return;
      const game = msg.game;
      if (game !== 'busking' && game !== 'basketball') return;
      client.rate.sgRecordLastMs = now;
      broadcastSg({
        t: 'sg',
        op: 'record',
        id: client.id,
        name: client.nick,
        game,
        score: Math.round(score),
        ts: now,
      }, { originClient: client, includeLobbySubscribers: false });
    }
  }

  function handleMessage(client, rawData) {
    wsMsgCounterWindow++;
    if (client.kicked || client.cleanedUp) return;
    const now = Date.now();

    // Global message flood protection
    if (!checkWindowRate(client.rate, 'msgWindowStart', 'msgCount', now, 1000, 80)) {
      if (client.rate.msgCount > 240) {
        try {
          client.ws.close(1008, 'rate_limit_exceeded');
        } catch {}
      }
      return;
    }

    let msg;
    try {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (client.kicked || client.cleanedUp) return;

    const type = msg.t;
    if (client.maintenanceKicking && type !== 'save' && type !== 'ping') {
      return;
    }

    if (type === 'ping') {
      sendJson(client, { t: 'pong', ts: Number.isFinite(Number(msg.ts)) ? Number(msg.ts) : now, st: now });
      return;
    }

    if (type === 'hello') {
      // 旧客户端把离地状态写成 vy=1，不能作为插值时的速度。能力声明仅对当前连接生效。
      if (msg.measuredVy === true) client.measuredVy = true;
      if (msg.cityWalk === true) client.cityWalkReady = true;
      const hasNewToken = typeof msg.token === 'string';
      const tokenStr = hasNewToken
        ? msg.token.trim()
        : (!client.welcomed && client.pendingQueryToken ? client.pendingQueryToken : '');
      const tokenChanged = hasNewToken && tokenStr !== (client.authToken || '');
      // If already welcomed and auth token did not change, update profile/avatar cleanly without sending a duplicate welcome
      if (client.welcomed && !tokenChanged) {
        let changed = false;
        if (typeof msg.deviceTier === 'string' && msg.deviceTier.trim()) {
          const resolvedTier = resolveClientDeviceTier(msg.deviceTier, maxNearby);
          client.deviceTier = resolvedTier.deviceTier;
          client.maxNearby = resolvedTier.maxNearby;
        }
        // 安全加固：联机昵称 100% 由服务端数据库权威下发（仅首次建档 /api/profile/save 或消耗改名卡 /api/profile/rename
        // 时通过 applyUserNickChange 广播），严禁客户端通过重复 hello 篡改头顶显示昵称或白嫖改名/刷 TMS 费用。
        if (msg.avatar && typeof msg.avatar === 'object') {
          const cleanAvatar = sanitizeAvatar(msg.avatar);
          if (Object.keys(cleanAvatar).length > 0) {
            client.avatar = { ...client.avatar, ...cleanAvatar };
            changed = true;
          }
        }
        if (msg.gender) {
          const nextGender = sanitizeGender(msg.gender, client.gender);
          if (nextGender !== client.gender) {
            client.gender = nextGender;
            changed = true;
          }
        }
        if (msg.ind !== undefined || msg.homeKey !== undefined) {
          const nextInd = msg.ind !== undefined ? Boolean(msg.ind) : client.ind;
          const nextHomeKey = msg.homeKey !== undefined ? sanitizeHomeKey(msg.homeKey) : client.homeKey;
          const indChanged = nextInd !== client.ind;
          client.ind = nextInd;
          const homeChanged = setClientHomeRoom(client, nextInd ? nextHomeKey : '');
          if (indChanged || homeChanged) {
            client.stateVersion++;
            invalidateMapPlayersCache();
            if (client.ind) {
              aoi.remove(client.id);
              if (client.homeKey) {
                leaveNonMatchingHomePeers(client, client.homeKey);
                pushHomeRoomSyncOnEnter(client, client.homeKey);
              } else {
                sendIndoorLeaveAll(client);
              }
            } else if (client.hasPosition) {
              aoi.upsert(client.id, client.x, client.z);
            }
            if (homeChanged) emitPeerHomeToWatchers(client);
          }
        }
        if (msg.wc !== undefined) {
          const nextWc = client.ind ? null : (msg.wc ? sanitizeWatercraftPose(msg.wc) : null);
          if (!isSameWatercraftPose(client.wc, nextWc)) {
            const wcStruct = (client.wc?.id || '') !== (nextWc?.id || '');
            client.wc = nextWc;
            changed = true;
            validateHostYachtGuests(client);
            if (wcStruct) emitPeerWcToWatchers(client);
          }
        }
        if (changed) {
          client.stateVersion++;
          invalidateMapPlayersCache();
          broadcastProfileUpdate(client);
        }
        return;
      }

      applyAuthAndWelcome(client, {
        token: tokenStr,
        guestName: typeof msg.guestName === 'string' ? msg.guestName : client.pendingGuestName || '',
        nick: typeof msg.nick === 'string' ? msg.nick : '',
        avatar: msg.avatar && typeof msg.avatar === 'object' ? msg.avatar : null,
        gender: msg.gender || null,
        ninebotMods: msg.ninebotMods && typeof msg.ninebotMods === 'object' ? msg.ninebotMods : null,
        cosmetics: msg.cosmetics && typeof msg.cosmetics === 'object' ? msg.cosmetics : null,
        deviceTier: typeof msg.deviceTier === 'string' ? msg.deviceTier : null,
        x: msg.x,
        y: msg.y,
        z: msg.z,
        yaw: msg.yaw,
        ind: msg.ind !== undefined ? Boolean(msg.ind) : undefined,
        homeKey: msg.homeKey !== undefined ? sanitizeHomeKey(msg.homeKey) : undefined,
        wc: msg.wc !== undefined ? msg.wc : undefined,
      });
      return;
    }

    // If client sends gameplay messages before welcomeTimer fires, complete handshake immediately
    if (!client.welcomed) {
      applyAuthAndWelcome(client, {
        token: client.pendingQueryToken || '',
        guestName: client.pendingGuestName || '',
      });
      if (!client.welcomed || client.kicked || client.cleanedUp) return;
    }

    if (type === 'arcade') {
      if (!client.replaced && checkWindowRate(client.rate, 'arcadeWindow', 'arcadeCount', now, 3000, 22)) {
        boards.receive(client, msg, now);
      }
      return;
    }

    if (type === 'trade') {
      if (!trades || client.replaced) return;
      if (checkWindowRate(client.rate, 'tradeWindowStart', 'tradeCount', now, 3000, 12)) {
        client.tradeReady = true;
        trades.receive(client, msg, now);
      }
      return;
    }

    if (type === 'pool') {
      if (
        !client.replaced &&
        (msg.op === 'leave' ||
          msg.op === 'unwatch' ||
          checkWindowRate(client.rate, 'poolWindowStart', 'poolCount', now, 3000, 16))
      )
        pool.receive(client, msg, now);
      return;
    }

    if (type === 'city_walk') {
      if (checkWindowRate(client.rate, 'walkWindowStart', 'walkCount', now, 3000, 6)) walks.receive(client,msg,now);
      return;
    }

    if (type === 'm') {
      const hasPassengers = Boolean(
        (client.passengers && client.passengers.size > 0) ||
        (client.yachtGuests && client.yachtGuests.size > 0)
      );
      if (!checkWindowRate(client.rate, 'moveWindowStart', 'moveCount', now, 1000, hasPassengers ? 40 : 30)) return;
      const nx = parseFiniteCoord(msg.x);
      const nz = parseFiniteCoord(msg.z);
      if (nx === null || nz === null) return;

      const cx = clamp(nx, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      const cz = clamp(nz, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      const ny = parseFiniteCoord(msg.y);
      const cy = ny !== null ? clamp(ny, COORD_MIN_Y, COORD_MAX_Y) : client.y;
      const nyaw = parseFiniteCoord(msg.yaw);
      const cyaw = nyaw !== null ? nyaw : client.yaw;
      const nvy = parseFiniteCoord(msg.vy);
      const cvy = client.measuredVy && nvy !== null ? clamp(nvy, -100, 100) : 0;
      const nspd = parseFiniteCoord(msg.spd);
      const cspd = nspd !== null ? clamp(nspd, 0, 120) : 0;
      const cact = sanitizeAct(msg.act);
      const cveh = msg.veh !== undefined ? sanitizeVehicle(msg.veh) : client.veh;
      const cseat = msg.seat !== undefined ? sanitizeSeat(msg.seat) : client.seat;
      const cflags = msg.f !== undefined ? sanitizeFlags(msg.f, 0x3fffffff) : client.flags;
      const cind = msg.ind !== undefined ? Boolean(msg.ind) : client.ind;
      const indChanged = cind !== client.ind;
      const rawNextHomeKey = msg.homeKey !== undefined ? sanitizeHomeKey(msg.homeKey) : client.homeKey;
      const nextWc = cind
        ? null
        : (msg.wc !== undefined ? (msg.wc === null ? null : sanitizeWatercraftPose(msg.wc)) : client.wc);
      const prevWc = client.wc;
      const wcChanged = !isSameWatercraftPose(prevWc, nextWc);
      const wcStructuralChanged = (prevWc?.id || '') !== (nextWc?.id || '');
      const hadPosition = client.hasPosition;

      const prevHomeKey = client.homeKey || '';
      const effNextHomeKey = cind ? rawNextHomeKey : '';
      const homeKeyChanged = effNextHomeKey !== prevHomeKey;

      // Claim only on a new seat. Serializing this with the motion packet keeps
      // release automatic on walk-away, room change or disconnect.
      const rest = restFromFlags(cflags);
      if (
        rest &&
        (restFromFlags(client.flags) !== rest ||
          homeKeyChanged ||
          indChanged ||
          // A passenger changes world coordinates continuously in the same seat.
          (rest !== REST_RAIL &&
            (Math.abs(cx - client.x) > 0.08 || Math.abs(cz - client.z) > 0.08 || Math.abs(cy - client.y) > 0.08)))
      ) {
        // Private interiors without a home key are independent copies.
        if (rest !== REST_TABLE && (!cind || effNextHomeKey)) {
          for (const other of clients.values()) {
            if (
              other === client ||
              other.cleanedUp ||
              !restFromFlags(other.flags) ||
              cind !== other.ind ||
              effNextHomeKey !== (other.homeKey || '')
            )
              continue;
            if (Math.abs(cy - other.y) < 0.38 && Math.hypot(cx - other.x, cz - other.z) < 0.41) {
              sendJson(client, { t: 'rest_taken', x: cx, z: cz, rail: rest === REST_RAIL });
              return;
            }
          }
        }
        if (homeKeyChanged || indChanged) client.restExit = null;
        if (
          hadPosition &&
          !homeKeyChanged &&
          !indChanged &&
          !restFromFlags(client.flags) &&
          Math.hypot(cx - client.x, cz - client.z) < 6
        ) {
          client.restExit = { x: r2(client.x), y: r2(client.y), z: r2(client.z), yaw: r2(client.yaw) };
        }
      } else if (!rest) client.restExit = null;
      // A carriage aisle is in mid-air after the train leaves. Use the
      // platform for recovery without moving the avatar seen by other riders.
      if (rest === REST_RAIL && !cind && Array.isArray(msg.railStop) && msg.railStop.length === 4 &&
          msg.railStop.every(Number.isFinite)) {
        const [x, y, z, yaw] = msg.railStop;
        if (Math.abs(x) <= COORD_LIMIT_XZ && Math.abs(z) <= COORD_LIMIT_XZ && y >= COORD_MIN_Y && y <= COORD_MAX_Y) {
          client.restExit = { x, y, z, yaw };
        }
      }
      const changed =
        !hadPosition ||
        indChanged ||
        homeKeyChanged ||
        wcChanged ||
        Math.abs(cx - client.x) > 0.005 ||
        Math.abs(cy - client.y) > 0.005 ||
        Math.abs(cz - client.z) > 0.005 ||
        Math.abs(cyaw - client.yaw) > 0.003 ||
        Math.abs(cvy - client.vy) > 0.005 ||
        Math.abs(cspd - client.spd) > 0.01 ||
        cact !== client.act ||
        cveh !== client.veh ||
        cseat !== client.seat ||
        cflags !== client.flags;

      client.walkPacketAt = now;
      client.x = cx;
      client.y = cy;
      client.z = cz;
      client.yaw = cyaw;
      client.vy = cvy;
      client.spd = cspd;
      client.act = cact;
      client.veh = cveh;
      client.seat = cseat;
      if (client.userId && ((client.flags | cflags) & NET_FLAG_FISHING)) {
        const fishery = getStore()?.fishingService;
        if ((cflags & NET_FLAG_FISHING) && !cind && !cveh) fishery?.updateSeat(client.userId, client.id, cx, cz, now);
        else fishery?.leaveSeat(client.userId, client.id);
      }
      client.flags = cflags;
      client.ind = cind;
      client.wc = nextWc;
      if (client.trades?.run) trades?.move(client, now);
      client.hasPosition = true;

      setClientHomeRoom(client, effNextHomeKey);

      if (indChanged || !hadPosition) {
        invalidateMapPlayersCache();
      }

      if (client.ind) {
        client.pv = [];
        if (client.riding) detachPassenger(client, 'passenger_indoors');
        if (client.yachtHostId) detachYachtGuest(client, 'guest_indoors', { notifyGuest: false });
        validateHostPassengers(client);
        validateHostYachtGuests(client);
        aoi.remove(client.id);
        if (client.homeKey) {
          if (indChanged || homeKeyChanged) {
            leaveNonMatchingHomePeers(client, client.homeKey);
            pushHomeRoomSyncOnEnter(client, client.homeKey);
          }
        } else {
          sendIndoorLeaveAll(client);
        }
      } else {
        aoi.upsert(client.id, cx, cz);
        validateHostPassengers(client);
        validateHostYachtGuests(client);
      }

      if (wcStructuralChanged) {
        emitPeerWcToWatchers(client);
      }
      if (homeKeyChanged) {
        emitPeerHomeToWatchers(client);
      }

      if (changed) {
        client.stateVersion++;
        if (client.userId) {
          markDirty(client);
        }
        // 车主载客时跳过 100ms AOI 节拍，将最新状态零延迟直推给每位在车乘客，并同步其 visiblePeers 版本避免 AOI 重复发旧包
        if (!client.ind && client.passengers && client.passengers.size > 0) {
          const directPayload = `{"t":"s","st":${now},"direct":1,"d":[${getPeerTupleJson(client)}]}`;
          for (const passengerId of client.passengers.values()) {
            const passenger = clients.get(passengerId);
            if (
              !passenger ||
              !passenger.welcomed ||
              passenger.cleanedUp ||
              passenger.ind ||
              !passenger.ws ||
              passenger.ws.readyState !== WebSocket.OPEN ||
              passenger.ws.bufferedAmount >= MAX_STATE_BUFFERED_BYTES
            ) {
              continue;
            }
            if (!passenger.visiblePeers.has(client.id)) {
              safeSendRaw(passenger, `{"t":"join","peers":[${getPeerJoinJson(client, passenger.deviceTier === 'mobile')}]}`, { nonCritical: true });
            }
            if (safeSendRaw(passenger, directPayload, { nonCritical: true })) {
              setVisiblePeer(passenger, client.id, client.stateVersion);
            }
          }
        }
        // 游艇/画舫房主有好友同船时同样零延迟直推最新船体位姿，消除 100ms AOI 抖动
        if (!client.ind && client.yachtGuests && client.yachtGuests.size > 0) {
          pushHostWatercraftToGuests(client, now);
        }
      }
      return;
    }

    if (type === 'p') {
      if (!checkWindowRate(client.rate, 'profileWindowStart', 'profileCount', now, 1000, 5)) return;
      let dirtyProfile = false;
      if (msg.avatar && typeof msg.avatar === 'object') {
        client.avatar = sanitizeAvatar(msg.avatar);
        dirtyProfile = true;
      }
      if (msg.gender) {
        client.gender = sanitizeGender(msg.gender, client.gender);
        dirtyProfile = true;
      }
      if (msg.ninebotMods && typeof msg.ninebotMods === 'object') {
        client.ninebotMods = sanitizeNinebotMods(msg.ninebotMods);
        dirtyProfile = true;
      }
      // 安全加固：禁止客户端通过 WS profile 包任意修改昵称（改名统一走 /api/profile/rename 消耗改名卡或首次建档）
      if (dirtyProfile) {
        client.stateVersion++;
        invalidateMapPlayersCache();
        // residentNo is authoritative from authService for logged-in users; guests stay ''
        broadcastProfileUpdate(client);
      }
      return;
    }

    if (type === 'e') {
      if (!checkWindowRate(client.rate, 'emoteWindowStart', 'emoteCount', now, 1000, 2)) return;
      const emote = stripUnsafeText(msg.emote, 32);
      if (!emote) return;
      const payload = JSON.stringify({
        t: 'e',
        id: client.id,
        emote,
        ts: now,
      });
      const recipients = collectNearbyRecipients(client, false);
      for (const peer of recipients) {
        safeSendRaw(peer, payload, { nonCritical: true });
      }
      return;
    }

    if (type === 'horn') {
      if (!checkWindowRate(client.rate, 'hornWindowStart', 'hornCount', now, 1000, 4)) return;
      if (client.ind) return;
      const hornId = stripUnsafeText(msg.hornId, 24) || client.vehicleMods?.horn || 'stock';
      const payload = JSON.stringify({
        t: 'horn',
        id: client.id,
        x: r2(client.x),
        y: r2(client.y),
        z: r2(client.z),
        isCar: Boolean(msg.isCar),
        hornId,
        ts: now,
      });
      const recipients = collectNearbyRecipients(client, false);
      for (const peer of recipients) {
        safeSendRaw(peer, payload, { nonCritical: true });
      }
      return;
    }

    if (type === 'cosmetics_sync') {
      if (!checkWindowRate(client.rate, 'profileWindowStart', 'profileCount', now, 2000, 8)) return;
      if (!msg.cosmetics || typeof msg.cosmetics !== 'object' || Array.isArray(msg.cosmetics)) return;
      const clean = sanitizeCompactCosmetics(msg.cosmetics);
      const nextSig = clean ? JSON.stringify(clean) : '';
      if (nextSig === (client.cosmeticsSig || '')) return;
      client.cosmetics = clean;
      client.cosmeticsSig = nextSig;
      notifyCosmetics(client);
      return;
    }

    if (type === 'vehicle_mods_sync') {
      if (!checkWindowRate(client.rate, 'profileWindowStart', 'profileCount', now, 2000, 8)) return;
      if (!msg.vehicleMods || typeof msg.vehicleMods !== 'object' || Array.isArray(msg.vehicleMods)) return;
      const vid = typeof msg.vehicleId === 'string' ? msg.vehicleId.trim().slice(0, 32) : (client.veh || '');
      const clean = sanitizeCompactVehicleMods(msg.vehicleMods, vid);
      const outVid = clean?.vehicleId || vid;
      const nextSig = clean ? JSON.stringify(clean) : (outVid ? `stock:${outVid}` : '');
      if (nextSig === (client.vehicleModsSig || '')) return;
      client.vehicleMods = clean;
      client.vehicleModsSig = nextSig;
      client.stateVersion++;
      const payload = JSON.stringify({
        t: 'player_vehicle_mods',
        id: client.id,
        vehicleId: outVid,
        vehicleMods: clean || {},
      });
      const recipients = collectNearbyRecipients(client, false);
      for (const peer of recipients) {
        safeSendRaw(peer, payload, { nonCritical: true });
      }
      return;
    }

    if (type === 'wc_sync') {
      if (!checkWindowRate(client.rate, 'moveWindowStart', 'moveCount', now, 1000, 30)) return;
      const nextWc = client.ind ? null : (msg.wc ? sanitizeWatercraftPose(msg.wc) : null);
      const prevWc = client.wc;
      if (isSameWatercraftPose(prevWc, nextWc)) return;
      const wcStructuralChanged = (prevWc?.id || '') !== (nextWc?.id || '');
      client.wc = nextWc;
      client.stateVersion++;
      validateHostYachtGuests(client);
      if (wcStructuralChanged) {
        emitPeerWcToWatchers(client);
      }
      if (!client.ind && client.yachtGuests && client.yachtGuests.size > 0) {
        pushHostWatercraftToGuests(client, now);
      }
      return;
    }

    if (type === 'home_sync') {
      if (!checkWindowRate(client.rate, 'profileWindowStart', 'profileCount', now, 2000, 10)) return;
      const nextInd = msg.ind !== undefined ? Boolean(msg.ind) : (msg.homeKey ? true : client.ind);
      const indChanged = nextInd !== client.ind;
      client.ind = nextInd;
      const homeChanged = setClientHomeRoom(client, nextInd ? msg.homeKey : '');
      if (indChanged || homeChanged) {
        client.stateVersion++;
        invalidateMapPlayersCache();
        if (client.ind) {
          client.wc = null;
          if (client.yachtHostId) detachYachtGuest(client, 'guest_indoors', { notifyGuest: false });
          validateHostYachtGuests(client);
          aoi.remove(client.id);
          if (client.homeKey) {
            leaveNonMatchingHomePeers(client, client.homeKey);
            pushHomeRoomSyncOnEnter(client, client.homeKey);
          } else {
            sendIndoorLeaveAll(client);
          }
        } else if (client.hasPosition) {
          aoi.upsert(client.id, client.x, client.z);
        }
        if (homeChanged) emitPeerHomeToWatchers(client);
      }
      return;
    }

    if (type === 'home_state_sync') {
      if (!checkWindowRate(client.rate, 'profileWindowStart', 'profileCount', now, 2000, 10)) return;
      const hk = sanitizeHomeKey(msg.homeKey || client.homeKey || '');
      if (!hk) return;
      const ownerPrefix = hk.split(':')[0] || '';
      if (client.userId && ownerPrefix && ownerPrefix !== client.userId && ownerPrefix !== 'self') {
        return;
      }
      const snapshot = sanitizeHomeStateSnapshot(msg.snapshot || msg.state || msg);
      if (!snapshot) return;
      if (!snapshot.ownerNick && client.nick) snapshot.ownerNick = client.nick;
      if (!snapshot.ownerResidentNo && client.residentNo) snapshot.ownerResidentNo = client.residentNo;
      homeRoomStates.set(hk, {
        hostUserId: client.userId || '',
        snapshot,
        updatedAt: now,
      });
      if (homeRoomStates.size > 500) {
        const oldestKey = homeRoomStates.keys().next().value;
        if (oldestKey) homeRoomStates.delete(oldestKey);
      }
      const room = homeRooms.get(hk);
      if (room && room.size > 0) {
        const payload = JSON.stringify({
          t: 'home_state_update',
          homeKey: hk,
          snapshot,
        });
        for (const peer of room) {
          if (peer && peer !== client && peer.welcomed && !peer.cleanedUp && peer.ind && peer.homeKey === hk) {
            safeSendRaw(peer, payload);
          }
        }
      }
      return;
    }

    if (type === 'yacht_invite') {
      if (!checkWindowRate(client.rate, 'interactWindowStart', 'interactCount', now, 3000, 6)) return;
      const targetUserId = typeof msg.targetUserId === 'string' ? msg.targetUserId.trim().slice(0, 64) : '';
      const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId.trim().slice(0, 32) : '';
      const rawWcId = pickCompactString(msg, 'wcId', 32) || client.wc?.id || 'party_yacht';
      const wcId = normalizeWatercraftId(rawWcId) || 'party_yacht';
      // 防止刚启航即点邀友时 wc_sync / m 尚未到达的竞态：若房主在室外且携带实时船体位姿，立即补齐 client.wc
      if (!client.ind && msg.wc && typeof msg.wc === 'object') {
        const syncedWc = sanitizeWatercraftPose(msg.wc);
        if (syncedWc) {
          const wcStruct = (client.wc?.id || '') !== syncedWc.id;
          client.wc = syncedWc;
          client.stateVersion++;
          if (wcStruct) emitPeerWcToWatchers(client);
        }
      } else if (!client.ind && !client.wc && Number.isFinite(Number(msg.x)) && Number.isFinite(Number(msg.z)) && msg.wcActive !== false) {
        const fallbackWc = sanitizeWatercraftPose({
          id: wcId,
          x: Number(msg.x),
          y: Number.isFinite(Number(msg.y)) ? Number(msg.y) : client.y,
          z: Number(msg.z),
          yaw: Number.isFinite(Number(msg.yaw)) ? Number(msg.yaw) : client.yaw,
          spd: Number.isFinite(Number(msg.spd)) ? Number(msg.spd) : 0,
          ap: msg.ap !== undefined ? Boolean(msg.ap) : true,
        });
        if (fallbackWc) {
          client.wc = fallbackWc;
          client.stateVersion++;
          emitPeerWcToWatchers(client);
        }
      }
      const yachtName = stripUnsafeText(msg.yachtName || msg.propertyName || '百里柳江双层派对游艇', 40) || '百里柳江双层派对游艇';
      const invite = {
        id: `yi_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        hostId: client.id,
        hostUserId: client.userId || '',
        hostNick: client.nick || '柳州市民',
        wcId: client.wc?.id || wcId,
        yachtName,
        x: Number.isFinite(Number(msg.x)) ? r2(Number(msg.x)) : r2(client.wc?.x ?? client.x),
        y: Number.isFinite(Number(msg.y)) ? r2(Number(msg.y)) : r2(client.wc?.y ?? client.y),
        z: Number.isFinite(Number(msg.z)) ? r2(Number(msg.z)) : r2(client.wc?.z ?? client.z),
        wc: client.wc || null,
        createdAt: now,
      };
      let delivered = 0;
      const payload = JSON.stringify({ t: 'yacht_invite', invite });
      if (targetUserId) {
        const targetConn = userConnections.get(targetUserId);
        if (targetConn && targetConn !== client && targetConn.welcomed && !targetConn.cleanedUp) {
          recordRecentInteraction(client, targetConn, now);
          if (safeSendRaw(targetConn, payload)) delivered = 1;
        }
      } else if (targetPeerId) {
        const targetConn = clients.get(targetPeerId);
        if (targetConn && targetConn !== client && targetConn.welcomed && !targetConn.cleanedUp) {
          recordRecentInteraction(client, targetConn, now);
          if (safeSendRaw(targetConn, payload)) delivered = 1;
        }
      } else {
        const store = getStore();
        const deliveredPeers = new Set();
        if (client.userId && store && typeof store.getAcceptedFriendIds === 'function') {
          try {
            const friendIds = store.getAcceptedFriendIds(client.userId) || [];
            for (const fid of friendIds) {
              const targetConn = userConnections.get(fid);
              if (targetConn && targetConn !== client && targetConn.welcomed && !targetConn.cleanedUp && !deliveredPeers.has(targetConn.id)) {
                recordRecentInteraction(client, targetConn, now);
                if (safeSendRaw(targetConn, payload)) {
                  deliveredPeers.add(targetConn.id);
                  delivered++;
                }
              }
            }
          } catch {}
        }
        if (delivered === 0 && msg.includeNearby) {
          const recipients = collectNearbyRecipients(client, false);
          for (const peer of recipients) {
            if (!deliveredPeers.has(peer.id) && safeSendRaw(peer, payload, { nonCritical: true })) {
              deliveredPeers.add(peer.id);
              delivered++;
            }
          }
        }
      }
      sendJson(client, { t: 'yacht_invite_ack', ok: true, delivered, invite });
      return;
    }

    if (type === 'yacht_board') {
      if (!checkWindowRate(client.rate, 'interactWindowStart', 'interactCount', now, 3000, 6)) {
        sendJson(client, { t: 'yacht_board_denied', reason: 'rate_limit', msg: '操作太频繁啦，请稍后再试' });
        return;
      }
      const reqHostId = typeof msg.hostId === 'string' ? msg.hostId.trim().slice(0, 64) : '';
      const reqHostUserId = typeof msg.hostUserId === 'string' ? msg.hostUserId.trim().slice(0, 64) : '';
      const host = resolveOnlineHostForYacht({ hostId: reqHostId, hostUserId: reqHostUserId });
      if (!host) {
        sendJson(client, { t: 'yacht_board_denied', hostId: reqHostId, hostUserId: reqHostUserId, reason: 'host_offline', msg: '好友当前已离线，暂时无法登船' });
        return;
      }
      if (host === client) {
        sendJson(client, { t: 'yacht_board_denied', hostId: host.id, reason: 'self', msg: '不能登上自己的游艇哦' });
        return;
      }
      if (host.ind) {
        sendJson(client, { t: 'yacht_board_denied', hostId: host.id, hostNick: host.nick, reason: 'host_indoors', msg: '好友当前在室内，尚未在江面驾驶游艇' });
        return;
      }
      if (!host.wc || !host.wc.id) {
        sendJson(client, { t: 'yacht_board_denied', hostId: host.id, hostNick: host.nick, reason: 'no_yacht', msg: '好友当前尚未在江面驾驶游艇（或已返坞停泊），请等好友启航后再登船！' });
        return;
      }
      const maxGuests = getBoardableYachtGuestLimit(host.wc.id);
      if (maxGuests <= 0) {
        sendJson(client, { t: 'yacht_board_denied', hostId: host.id, hostNick: host.nick, reason: 'not_boardable', msg: '好友当前驾驶单/双人水上载具，仅派对游艇与复古画舫支持好友同船漫步' });
        return;
      }
      const alreadyOnHost = host.yachtGuests.has(client.id);
      if (!alreadyOnHost && host.yachtGuests.size >= maxGuests) {
        sendJson(client, { t: 'yacht_board_denied', hostId: host.id, hostNick: host.nick, reason: 'full', msg: `好友「${host.nick}」的游艇甲板已满员，稍后再试！` });
        return;
      }

      // 清理访客原有乘车/旧游艇/室内状态，将访客瞬时拉入房主所在江面 AOI
      if (client.riding) detachPassenger(client, 'boarding_yacht');
      if (client.yachtHostId && client.yachtHostId !== host.id) {
        detachYachtGuest(client, 'switched_yacht', { notifyGuest: false, notifyHost: true });
      }
      if (client.wc) {
        client.wc = null;
        detachAllYachtGuests(client, 'host_boarded_other');
        emitPeerWcToWatchers(client);
      }
      if (client.ind) {
        client.ind = false;
        setClientHomeRoom(client, '');
      }
      client.veh = null;
      client.x = clamp(host.wc.x, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      client.y = clamp(Number(host.wc.y) + 1.2, COORD_MIN_Y, COORD_MAX_Y);
      client.z = clamp(host.wc.z, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
      client.yaw = Number(host.wc.yaw) || 0;
      client.hasPosition = true;
      client.yachtHostId = host.id;
      host.yachtGuests.add(client.id);
      aoi.upsert(client.id, client.x, client.z);
      recordRecentInteraction(client, host, now);
      client.stateVersion++;
      invalidateMapPlayersCache();

      // 跨 AOI 零延迟直推：先推房主完整 join/wc 给访客，再发 yacht_board_ok，确保客户端收到 ok 时房主船体已 100% 就绪
      const hostPeerObj = serializePeerFull(host, { trimParkedVehicles: client.deviceTier === 'mobile' });
      if (client.ws && client.ws.readyState === WebSocket.OPEN) {
        if (!client.visiblePeers.has(host.id)) {
          if (safeSendRaw(client, `{"t":"join","peers":[${JSON.stringify(hostPeerObj)}]}`)) {
            setVisiblePeer(client, host.id, host.stateVersion);
          }
        } else {
          if (safeSendRaw(client, `{"t":"s","st":${now},"direct":1,"d":[${getPeerTupleJson(host)}]}`)) {
            setVisiblePeer(client, host.id, host.stateVersion);
          }
        }
      }
      // 同步将新登船访客推入房主与同船其他访客视野
      if (host.ws && host.ws.readyState === WebSocket.OPEN && !host.visiblePeers.has(client.id)) {
        if (safeSendRaw(host, `{"t":"join","peers":[${getPeerJoinJson(client, host.deviceTier === 'mobile')}]}`)) {
          setVisiblePeer(host, client.id, client.stateVersion);
        }
      }
      for (const otherGuestId of host.yachtGuests.values()) {
        if (otherGuestId === client.id) continue;
        const otherGuest = clients.get(otherGuestId);
        if (!otherGuest || !otherGuest.welcomed || otherGuest.cleanedUp || otherGuest.ind) continue;
        if (client.ws && client.ws.readyState === WebSocket.OPEN && !client.visiblePeers.has(otherGuest.id)) {
          if (safeSendRaw(client, `{"t":"join","peers":[${getPeerJoinJson(otherGuest, client.deviceTier === 'mobile')}]}`)) {
            setVisiblePeer(client, otherGuest.id, otherGuest.stateVersion);
          }
        }
        if (otherGuest.ws && otherGuest.ws.readyState === WebSocket.OPEN && !otherGuest.visiblePeers.has(client.id)) {
          if (safeSendRaw(otherGuest, `{"t":"join","peers":[${getPeerJoinJson(client, otherGuest.deviceTier === 'mobile')}]}`)) {
            setVisiblePeer(otherGuest, client.id, client.stateVersion);
          }
        }
      }

      sendJson(client, {
        t: 'yacht_board_ok',
        hostId: host.id,
        hostUserId: host.userId || '',
        hostNick: host.nick || '柳州好友',
        wc: host.wc,
        hostPeer: hostPeerObj,
        guestCount: host.yachtGuests.size,
      });
      if (!alreadyOnHost) {
        sendJson(host, {
          t: 'yacht_guest_joined',
          guestId: client.id,
          guestUserId: client.userId || '',
          guestNick: client.nick || '柳州好友',
          guestCount: host.yachtGuests.size,
        });
      }
      return;
    }

    if (type === 'yacht_leave') {
      detachYachtGuest(client, 'guest_left', { notifyGuest: false, notifyHost: true });
      return;
    }

    if (type === 'party_invite') {
      if (!checkWindowRate(client.rate, 'interactWindowStart', 'interactCount', now, 3000, 4)) return;
      const targetUserId = typeof msg.targetUserId === 'string' ? msg.targetUserId.trim().slice(0, 64) : '';
      const propId = stripUnsafeText(msg.propertyId, 32) || 'apt_1802';
      const inviteHomeKey = client.userId ? `${client.userId}:${propId}` : (client.homeKey || '');
      if (msg.mode !== 'yacht' && inviteHomeKey && msg.snapshot && typeof msg.snapshot === 'object') {
        const cleanSnap = sanitizeHomeStateSnapshot(msg.snapshot);
        if (cleanSnap) {
          if (!cleanSnap.ownerNick && client.nick) cleanSnap.ownerNick = client.nick;
          if (!cleanSnap.ownerResidentNo && client.residentNo) cleanSnap.ownerResidentNo = client.residentNo;
          homeRoomStates.set(inviteHomeKey, {
            hostUserId: client.userId || '',
            snapshot: cleanSnap,
            updatedAt: now,
          });
        }
      }
      const invite = {
        fromId: client.id,
        fromUserId: client.userId || '',
        fromNick: client.nick || '柳州市民',
        propertyId: propId,
        propertyName: stripUnsafeText(msg.propertyName, 40) || '柳江湾景公寓 1802 室',
        themeId: stripUnsafeText(msg.themeId, 32) || 'native_oak',
        aquariumTier: stripUnsafeText(msg.aquariumTier, 24) || 'tank_8',
        homeKey: inviteHomeKey,
        mode: msg.mode === 'yacht' ? 'yacht' : 'home',
        x: Number.isFinite(Number(msg.x)) ? r2(Number(msg.x)) : r2(client.x),
        y: Number.isFinite(Number(msg.y)) ? r2(Number(msg.y)) : r2(client.y),
        z: Number.isFinite(Number(msg.z)) ? r2(Number(msg.z)) : r2(client.z),
        createdAt: now,
      };
      if (targetUserId) {
        const targetConn = userConnections.get(targetUserId);
        if (targetConn) recordRecentInteraction(client, targetConn, now);
        sendSystemToUser(targetUserId, { t: 'party_invite', invite });
      } else {
        const recipients = collectNearbyRecipients(client, false);
        const payload = JSON.stringify({ t: 'party_invite', invite });
        for (const peer of recipients) {
          safeSendRaw(peer, payload, { nonCritical: true });
        }
      }
      return;
    }

    if (type === 'prop_fx') {
      const kind = typeof msg.kind === 'string' ? msg.kind.trim() : '';
      const maxPerWindow = kind === 'bball_shot' ? 6 : 4;
      if (!checkWindowRate(client.rate, 'propFxWindowStart', 'propFxCount', now, 2000, maxPerWindow)) return;
      if (kind === 'bball_shot') {
        if (opsState.featureFlags.street_games === false || !inShootingLane(client, msg.hoopId)) return;
      } else if (client.ind) return;
      if (kind !== 'firework' && kind !== 'sky_lantern' && kind !== 'sparkler' && kind !== 'bball_shot') return;
      const rawX = Number(msg.x);
      const rawY = Number(msg.y);
      const rawZ = Number(msg.z);
      const cx = Number.isFinite(client.x) ? client.x : 0;
      const cy = Number.isFinite(client.y) ? client.y : 0;
      const cz = Number.isFinite(client.z) ? client.z : 0;
      const clampDelta = (v, base, maxD) => {
        if (!Number.isFinite(v)) return base;
        return Math.max(base - maxD, Math.min(base + maxD, v));
      };
      const px = clampDelta(rawX, cx, 18);
      const py = clampDelta(rawY, cy, 12);
      const pz = clampDelta(rawZ, cz, 18);
      const pyaw = Number.isFinite(Number(msg.yaw)) ? Number(msg.yaw) : (Number(client.yaw) || 0);
      const paletteIdx = Math.max(0, Math.min(11, Math.floor(Number(msg.paletteIdx) || 0)));
      const fxObj = {
        t: 'prop_fx',
        id: client.id,
        nick: client.nick,
        kind,
        x: r2(px),
        y: r2(py),
        z: r2(pz),
        yaw: r2(pyaw),
        paletteIdx,
        ts: now,
      };
      if (kind === 'bball_shot') {
        const clampVel = (v) => (Number.isFinite(Number(v)) ? r2(Math.max(-45, Math.min(45, Number(v)))) : 0);
        fxObj.vx = clampVel(msg.vx);
        fxObj.vy = clampVel(msg.vy);
        fxObj.vz = clampVel(msg.vz);
        fxObj.moneyball = Boolean(msg.moneyball);
        fxObj.swish = Boolean(msg.swish);
        fxObj.side = msg.side === 1 ? 1 : 0;
        if (typeof msg.hoopId === 'string' && msg.hoopId.trim()) {
          fxObj.hoopId = stripUnsafeText(msg.hoopId, 48);
        }
      }
      const payload = JSON.stringify(fxObj);
      const recipients = collectNearbyRecipients(client, false);
      for (const peer of recipients) {
        safeSendRaw(peer, payload, { nonCritical: true });
      }
      return;
    }

    if (type === 'pv') {
      if (!checkWindowRate(client.rate, 'pvWindowStart', 'pvCount', now, 1000, 6)) return;
      const nextPv = client.ind ? [] : sanitizeParkedVehicles(msg.v);
      const prevSig = JSON.stringify(client.pv);
      const nextSig = JSON.stringify(nextPv);
      if (prevSig === nextSig) return;
      client.pv = nextPv;
      client.stateVersion++;
      validateHostPassengers(client);
      if (!client.ind) {
        const payload = JSON.stringify({ t: 'pv', id: client.id, v: client.pv });
        const recipients = collectNearbyRecipients(client, false);
        for (const peer of recipients) {
          if (peer.deviceTier === 'mobile') continue;
          safeSendRaw(peer, payload, { nonCritical: true });
        }
      }
      return;
    }

    if (type === 'ride_req') {
      if (!checkWindowRate(client.rate, 'rideReqWindowStart', 'rideReqCount', now, 3000, 2)) {
        sendJson(client, { t: 'err', code: 'ride_rate', msg: '申请太频繁啦，请稍后再试' });
        return;
      }
      if (client.ind) {
        sendJson(client, { t: 'ride_denied', reason: 'passenger_indoors', msg: '室内无法申请搭车' });
        return;
      }
      if (client.riding) {
        sendJson(client, { t: 'ride_denied', reason: 'already_riding', msg: '你已经在车上了，先按 E 下车吧' });
        return;
      }
      if (client.veh) {
        sendJson(client, { t: 'ride_denied', reason: 'driving_own', msg: '请先下自己的车，再申请搭乘别人的车' });
        return;
      }
      const hostId = typeof msg.hostId === 'string' ? stripUnsafeText(msg.hostId, 32) : '';
      const host = hostId && hostId !== client.id ? clients.get(hostId) : null;
      if (!host || !host.welcomed || host.cleanedUp || host.ind) {
        sendJson(client, { t: 'ride_denied', hostId, reason: 'host_unavailable', msg: '对方暂时不在附近' });
        return;
      }
      const prefVehId = msg.vehId ? sanitizeVehicle(msg.vehId) : null;
      const picked = pickBoardableVehicle(host, prefVehId);
      if (!picked) {
        sendJson(client, { t: 'ride_denied', hostId: host.id, hostNick: host.nick, reason: 'no_vehicle', msg: `${host.nick} 当前没有停放或驾驶中的车辆` });
        return;
      }
      if (picked.maxSeats < 2) {
        sendJson(client, { t: 'ride_denied', hostId: host.id, hostNick: host.nick, vehId: picked.vehId, reason: 'single_seat', msg: '这辆车是单人座，坐不下第二个人哦' });
        return;
      }
      if (findFreeSeatIndex(host, picked.maxSeats) < 0) {
        sendJson(client, { t: 'ride_denied', hostId: host.id, hostNick: host.nick, vehId: picked.vehId, reason: 'full', msg: `${host.nick} 的车已经满座啦` });
        return;
      }
      const anchor = getHostVehicleAnchor(host, picked.vehId) || { x: host.x, y: host.y, z: host.z };
      const distHost = Math.hypot(client.x - host.x, client.z - host.z);
      const distCar = Math.hypot(client.x - anchor.x, client.z - anchor.z);
      if (Math.min(distHost, distCar) > 22) {
        sendJson(client, { t: 'ride_denied', hostId: host.id, hostNick: host.nick, reason: 'too_far', msg: '离对方车子太远了，走近一点再申请吧' });
        return;
      }
      // 清理宿主过期申请，并防同一乘客重复刷屏
      for (const [rid, entry] of host.pendingRideReqs) {
        if (now >= entry.expiresAt) host.pendingRideReqs.delete(rid);
        else if (entry.fromId === client.id) host.pendingRideReqs.delete(rid);
      }
      while (host.pendingRideReqs.size >= 5) {
        const oldestKey = host.pendingRideReqs.keys().next().value;
        host.pendingRideReqs.delete(oldestKey);
      }
      const reqId = `rr${++rideReqSeq}`;
      const expiresInMs = 15000;
      host.pendingRideReqs.set(reqId, {
        reqId,
        fromId: client.id,
        vehId: picked.vehId,
        expiresAt: now + expiresInMs,
      });
      recordRecentInteraction(client, host, now);
      sendJson(host, {
        t: 'ride_req',
        reqId,
        fromId: client.id,
        fromNick: client.nick,
        fromResidentNo: client.residentNo,
        vehId: picked.vehId,
        ts: now,
        expiresInMs,
      });
      sendJson(client, {
        t: 'ride_req_sent',
        reqId,
        hostId: host.id,
        hostNick: host.nick,
        vehId: picked.vehId,
      });
      return;
    }

    if (type === 'ride_resp') {
      const reqId = typeof msg.reqId === 'string' ? stripUnsafeText(msg.reqId, 32) : '';
      const accept = Boolean(msg.accept);
      const req = reqId ? client.pendingRideReqs.get(reqId) : null;
      if (!req) return;
      client.pendingRideReqs.delete(reqId);
      const passenger = clients.get(req.fromId);
      if (!passenger || !passenger.welcomed || passenger.cleanedUp) return;
      if (now >= req.expiresAt) {
        sendJson(passenger, { t: 'ride_denied', reqId, hostId: client.id, hostNick: client.nick, reason: 'expired', msg: '上车申请已超时' });
        return;
      }
      if (!accept) {
        sendJson(passenger, { t: 'ride_denied', reqId, hostId: client.id, hostNick: client.nick, reason: 'declined', msg: `${client.nick} 婉拒了你的上车申请` });
        return;
      }
      if (passenger.ind || passenger.riding || passenger.veh) {
        sendJson(client, { t: 'err', code: 'ride_busy', msg: `${passenger.nick} 当前暂时无法上车` });
        return;
      }
      if (client.ind || !hostHasVehicle(client, req.vehId)) {
        sendJson(passenger, { t: 'ride_denied', reqId, hostId: client.id, hostNick: client.nick, reason: 'no_vehicle', msg: '对方车辆已收回' });
        return;
      }
      const maxSeats = getVehicleMaxSeats(req.vehId);
      const seatIndex = findFreeSeatIndex(client, maxSeats);
      if (seatIndex < 0) {
        sendJson(passenger, { t: 'ride_denied', reqId, hostId: client.id, hostNick: client.nick, reason: 'full', msg: `${client.nick} 的车已满座` });
        return;
      }
      const anchor = getHostVehicleAnchor(client, req.vehId) || { x: client.x, y: client.y, z: client.z };
      const distHost = Math.hypot(passenger.x - client.x, passenger.z - client.z);
      const distCar = Math.hypot(passenger.x - anchor.x, passenger.z - anchor.z);
      if (Math.min(distHost, distCar) > 40) {
        sendJson(passenger, { t: 'ride_denied', reqId, hostId: client.id, hostNick: client.nick, reason: 'too_far', msg: '离对方车子太远，无法上车' });
        return;
      }
      client.passengers.set(seatIndex, passenger.id);
      passenger.riding = { hostId: client.id, vehId: req.vehId, seatIndex };
      passenger.veh = null;
      passenger.stateVersion++;
      client.stateVersion++;
      if (
        !passenger.visiblePeers.has(client.id) &&
        !client.ind &&
        passenger.ws &&
        passenger.ws.readyState === WebSocket.OPEN &&
        passenger.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
      ) {
        if (safeSendRaw(passenger, `{"t":"join","peers":[${getPeerJoinJson(client, passenger.deviceTier === 'mobile')}]}`)) {
          setVisiblePeer(passenger, client.id, client.stateVersion);
        }
      }
      sendJson(passenger, {
        t: 'ride_start',
        hostId: client.id,
        hostNick: client.nick,
        vehId: req.vehId,
        seatIndex,
      });
      sendJson(client, {
        t: 'ride_boarded',
        passengerId: passenger.id,
        passengerNick: passenger.nick,
        vehId: req.vehId,
        seatIndex,
      });
      broadcastRideSync(passenger);
      return;
    }

    if (type === 'ride_leave') {
      detachPassenger(client, 'passenger_left');
      return;
    }

    if (type === 'ride_kick') {
      const targetId = typeof msg.passengerId === 'string' ? stripUnsafeText(msg.passengerId, 32) : '';
      if (!targetId) {
        detachAllPassengers(client, 'host_kicked');
        return;
      }
      const p = clients.get(targetId);
      if (p && p.riding && p.riding.hostId === client.id) {
        detachPassenger(p, 'host_kicked');
      }
      return;
    }

    if (type === 'c') {
      const scope = msg.scope === 'world' ? 'world' : 'nearby';
      if (
        (scope === 'world' && opsState.featureFlags.chat_world === false) ||
        (scope !== 'world' && opsState.featureFlags.chat_nearby === false)
      ) {
        sendJson(client, {
          t: 'err',
          code: 'feature_disabled',
          msg: '聊天功能临时维护中',
          message: '聊天功能临时维护中',
        });
        return;
      }
      if (client.guest && scope === 'world') {
        sendJson(client, {
          t: 'err',
          code: 'guest_world_chat_denied',
          msg: '全城频道仅限已登录居民发言，请登录后再来喊话',
        });
        return;
      }
      if (worldChatLocked && scope === 'world' && !isAuthorWorldAdmin(client)) {
        sendJson(client, { t: 'err', code: 'world_chat_locked', msg: '全城聊天频道暂时维护中，请稍后再试或使用附近聊天' });
        return;
      }
      const muteUntil = getEffectiveMuteUntil(client);
      if (muteUntil > now) {
        const remMin = Math.max(1, Math.ceil((muteUntil - now) / 60000));
        sendJson(client, { t: 'err', code: 'muted', msg: `你当前处于禁言状态（约剩 ${remMin} 分钟），暂无法发言` });
        return;
      }
      const chatCooldownMs = client.guest && !isLoopbackRateExempt(client.clientIp) ? GUEST_CHAT_COOLDOWN_MS : 1000;
      if (client.chatModerating || now - client.rate.chatLastMs < chatCooldownMs) {
        sendJson(client, { t: 'err', code: 'rate_limit', msg: '发言太快啦，请稍后再试' });
        return;
      }
      if (client.guest && !consumeGuestChatIpQuota(client.clientIp, now)) {
        sendJson(client, { t: 'err', code: 'rate_limit', msg: '当前网络游客发言过于频繁，请登录居民账号后继续聊天' });
        return;
      }
      const text = stripUnsafeText(msg.text, 120);
      if (!text) return;
      client.rate.chatLastMs = now;

      const deliverChat = (outText = text, { masked = false, reason = '' } = {}) => {
        if (client.cleanedUp || !client.ws || client.ws.readyState !== WebSocket.OPEN) return;
        const deliverTs = Date.now();
        recordChatLogEntry({
          scope,
          client,
          text: outText,
          blocked: false,
          masked,
          reason,
          ts: deliverTs,
        });
        const payload = JSON.stringify({
          t: 'c',
          id: client.id,
          userId: client.userId || '',
          nick: client.nick,
          residentNo: client.residentNo,
          guest: Boolean(client.guest),
          scope,
          text: outText,
          ts: deliverTs,
        });

        if (scope === 'world') {
          for (const peer of clients.values()) {
            if (peer.welcomed) safeSendRaw(peer, payload, { nonCritical: peer !== client });
          }
        } else {
          const recipients = collectNearbyRecipients(client, true);
          for (const peer of recipients) {
            safeSendRaw(peer, payload, { nonCritical: peer !== client });
          }
        }
      };

      if (!moderator) {
        deliverChat(text);
        return;
      }

      client.chatModerating = true;
      void moderator
        .moderateText(text, {
          scene: scope === 'world' ? 'world_chat' : 'nearby_chat',
          userId: client.userId || client.id,
          username: client.username || '',
          nick: client.nick || '',
          ip: client.clientIp,
        })
        .then((modRes) => {
          if (client.cleanedUp) return;
          if (!modRes.ok) {
            recordChatLogEntry({
              scope,
              client,
              text,
              blocked: true,
              masked: false,
              reason: String(modRes.matched || modRes.label || modRes.source || modRes.error || 'blocked'),
              ts: Date.now(),
            });
            if (!modRes.transientError) {
              const autoMuted = recordModerationStrike(client, Date.now());
              sendJson(client, {
                t: 'err',
                code: autoMuted ? 'muted' : 'moderation_blocked',
                msg: autoMuted
                  ? '多次触发内容安全规范，已被自动禁言 15 分钟'
                  : (modRes.error || '消息包含不合规内容，未能发送'),
              });
            } else {
              sendJson(client, {
                t: 'err',
                code: 'moderation_busy',
                msg: modRes.error || '内容安全审核服务繁忙，请稍后再试',
              });
            }
            return;
          }
          if (modRes.masked && typeof modRes.text === 'string') {
            const maskedText = stripUnsafeText(modRes.text, 120) || '***';
            const maskReason = Array.isArray(modRes.matchedTerms) && modRes.matchedTerms.length > 0
              ? modRes.matchedTerms.join(',')
              : (modRes.source || 'local_mask');
            deliverChat(maskedText, { masked: true, reason: maskReason });
            return;
          }
          deliverChat(text);
        })
        .catch(() => {
          if (!client.cleanedUp && scope === 'world' && moderator.tmsEnabled) {
            sendJson(client, { t: 'err', code: 'moderation_busy', msg: '内容安全审核服务繁忙，请稍后再试' });
          } else {
            deliverChat(text);
          }
        })
        .finally(() => {
          client.chatModerating = false;
        });
      return;
    }

    if (type === 'i') {
      if (!checkWindowRate(client.rate, 'interactWindowStart', 'interactCount', now, 1000, 2)) return;
      const kind = typeof msg.kind === 'string' && ALLOWED_INTERACTS.has(msg.kind) ? msg.kind : '';
      if (!kind) return;
      const targetId = typeof msg.targetId === 'string' ? stripUnsafeText(msg.targetId, 32) : '';
      const target = targetId ? clients.get(targetId) : null;

      const payload = JSON.stringify({
        t: 'i',
        fromId: client.id,
        fromNick: client.nick,
        targetId: target ? target.id : targetId || null,
        targetNick: target ? target.nick : '',
        kind,
        ts: now,
      });

      if (target && target.welcomed) {
        recordRecentInteraction(client, target, now);
      }
      const recipients = collectNearbyRecipients(client, true, { mustInclude: target });
      for (const peer of recipients) {
        safeSendRaw(peer, payload, { nonCritical: peer !== client && peer !== target });
      }
      return;
    }

    if (type === 'save') {
      const stateObj = msg.state && typeof msg.state === 'object' ? msg.state : msg;
      const sx = parseFiniteCoord(stateObj.x);
      const sz = parseFiniteCoord(stateObj.z);
      // Saving from a chair records its exit, but must not move the live
      // avatar (or free its spot) while friends are still watching.
      if (sx !== null && sz !== null && !restFromFlags(client.flags)) {
        const hadPosition = client.hasPosition;
        client.x = clamp(sx, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
        client.z = clamp(sz, -COORD_LIMIT_XZ, COORD_LIMIT_XZ);
        const sy = parseFiniteCoord(stateObj.y);
        if (sy !== null) client.y = clamp(sy, COORD_MIN_Y, COORD_MAX_Y);
        const syaw = parseFiniteCoord(stateObj.yaw);
        if (syaw !== null) client.yaw = syaw;
        client.hasPosition = true;
        if (!hadPosition) {
          invalidateMapPlayersCache();
        }
        if (!client.ind) {
          aoi.upsert(client.id, client.x, client.z);
        }
        client.stateVersion++;
      }

      if (!client.userId) {
        sendJson(client, { t: 'saved', ok: false, ts: now });
        return;
      }

      markDirty(client, {
        x: sx !== null ? sx : undefined,
        y: parseFiniteCoord(stateObj.y) !== null ? Number(stateObj.y) : undefined,
        z: sz !== null ? sz : undefined,
        yaw: parseFiniteCoord(stateObj.yaw) !== null ? Number(stateObj.yaw) : undefined,
        vehicleId: stateObj.vehicleId !== undefined ? stateObj.vehicleId : undefined,
        mode: typeof stateObj.mode === 'string' ? stateObj.mode : undefined,
        state: stateObj.state && typeof stateObj.state === 'object' ? stateObj.state : undefined,
        baseRevision: stateObj.baseRevision,
        progressPatch: stateObj.progressPatch && typeof stateObj.progressPatch === 'object' ? stateObj.progressPatch : undefined,
      });

      // WS save 仅标脏由批量定时器统一落盘（维护踢人/断线/停服时立即刷盘防丢档）
      client.rate.saveLastMs = now;
      if (client.maintenanceKicking) {
        flushSingleUser(client.userId);
      }
      sendJson(client, { t: 'saved', ok: true, ts: now });
      return;
    }

    if (type === 'admin_env') {
      if (!isAuthorWorldAdmin(client)) {
        sendJson(client, { t: 'err', code: 'forbidden', msg: '仅作者账号 xiexiong 可切换时段、天气与午夜里世界' });
        return;
      }
      let weatherChanged = false;
      let otherworldChanged = false;
      let timeChanged = false;
      const before = weatherDirector.snapshot();
      try {
        const patch = parseWeatherRequest(msg, before);
        weatherChanged = weatherDirector.apply(patch, now, client.username || 'author');
      } catch (err) {
        const invalid = err instanceof RangeError;
        sendJson(client, { t: 'err', code: invalid ? 'invalid_weather' : 'weather_store_error',
          msg: invalid ? err.message : '天气状态暂时无法保存' });
        return;
      }
      if (weatherChanged) {
        try {
          getStore()?.writeAuditLog?.({
            adminId: client.userId, adminUsername: client.username, adminRole: 'author',
            module: 'world', action: 'world_weather_update', targetType: 'ops_config',
            targetId: WEATHER_STORE_KEY, summary: '作者切换全服天气',
            before, after: weatherDirector.snapshot(), ip: client.clientIp || '',
          });
        } catch (error) {
          console.warn('[weather] audit failed', error.message);
        }
      }
      if (typeof msg.otherworldActive === 'boolean') {
        otherworldMode = 'auto';
        if (msg.otherworldActive) {
          manualOtherworldOverride = true;
          manualOtherworldExpiresAtMs = now + 30 * 60 * 1000;
        } else if (isOtherworldWindow(now)) {
          manualOtherworldOverride = false;
          manualOtherworldExpiresAtMs = now + 10 * 60 * 1000;
        } else {
          manualOtherworldOverride = null;
          manualOtherworldExpiresAtMs = 0;
        }
        otherworldChanged = true;
      }
      if (msg.timeHours !== undefined && msg.timeHours !== null && Number.isFinite(Number(msg.timeHours))) {
        const rawH = Number(msg.timeHours) % 24;
        const wrappedH = rawH < 0 ? rawH + 24 : rawH;
        startHours = Math.round(wrappedH * 10000) / 10000;
        frozenTimeHours = startHours;
        worldEpochMs = now;
        timeChanged = true;
      }
      if (weatherChanged || otherworldChanged || timeChanged) {
        opsState.worldDirector = {
          ...weatherDirector.snapshot(),
          timeHours: computeWorldTimeHours(now),
          timePaused,
          cycleDurationSec,
          otherworldMode,
          pulseOverride,
          holidayPreset,
        };
        broadcastWorldEnv(now, { changedBy: 'author', weatherChanged, otherworldChanged, timeChanged });
      }
      return;
    }

    if (type === 'rush') {
      const action = typeof msg.action === 'string' ? msg.action.trim() : '';
      if (opsState.featureFlags.river_rush === false && action !== 'leave_rally' && action !== 'leave_race') {
        sendJson(client, {
          t: 'err',
          code: 'feature_disabled',
          msg: '柳江竞速玩法临时维护中',
          message: '柳江竞速玩法临时维护中',
        });
        return;
      }
      if (action === 'join_rally') {
        const reqMode = msg.mode === 'tv' ? 'tv' : 'party';
        if (rushRoom.phase === 'idle' || rushRoom.phase === 'rallying') {
          if (!rushRoom.rallied.has(client.id) && rushRoom.rallied.size >= RUSH_MAX_PLAYERS) {
            sendJson(client, { t: 'err', code: 'rush_full', msg: '本轮冲关参赛人数已满（上限 24 人）' });
            return;
          }
          rushRoom.rallied.set(client.id, { id: client.id, nick: client.nick, mode: reqMode, joinedAt: now });
          rushRoom.mode = reqMode;
          rushRoom.phase = 'rallying';
          if (rushRoom.rallied.size >= 2 && rushRoom.rallyEndMs <= 0) {
            rushRoom.rallyEndMs = now + 6000;
          }
          broadcastRushState(now);
        }
        return;
      }
      if (action === 'leave_rally') {
        if (rushRoom.rallied.delete(client.id)) {
          if (rushRoom.rallied.size < 2) rushRoom.rallyEndMs = 0;
          if (rushRoom.rallied.size === 0 && rushRoom.phase === 'rallying') rushRoom.phase = 'idle';
          broadcastRushState(now, client);
        }
        return;
      }
      if (action === 'start_now') {
        const reqMode = msg.mode === 'tv' ? 'tv' : 'party';
        if (rushRoom.phase === 'idle' || rushRoom.phase === 'rallying') {
          if (!rushRoom.rallied.has(client.id) && rushRoom.rallied.size >= RUSH_MAX_PLAYERS) {
            sendJson(client, { t: 'err', code: 'rush_full', msg: '本轮冲关参赛人数已满（上限 24 人）' });
            return;
          }
          rushRoom.rallied.set(client.id, { id: client.id, nick: client.nick, mode: reqMode, joinedAt: now });
          launchRushCountdown(now, reqMode);
        }
        return;
      }
      if (action === 'leave_race') {
        if (rushRoom.participants.delete(client.id)) {
          tickRushRoom(now);
          broadcastRushState(now, client);
        }
        return;
      }
      if (action === 'wipeout') {
        if (now - client.rate.rushWipeoutLastMs < RUSH_ACTION_COOLDOWN_MS) return;
        client.rate.rushWipeoutLastMs = now;
        const part = rushRoom.participants.get(client.id);
        if (part && rushRoom.mode === 'tv') {
          part.eliminated = true;
        }
        const rawReason = stripUnsafeText(msg.reason || '扑通下江', 32);
        const rawStage = stripUnsafeText(msg.stageName || '水上关卡', 24);
        const reason = (!moderator || moderator.checkLocalSync(rawReason).ok) ? rawReason : '扑通下江';
        const stageName = (!moderator || moderator.checkLocalSync(rawStage).ok) ? rawStage : '水上关卡';
        broadcastRushEvent({
          kind: 'wipeout',
          raceId: rushRoom.raceId,
          id: client.id,
          nick: client.nick,
          reason,
          stageName,
          eliminated: Boolean(part && part.eliminated),
        }, client);
        if (part && part.eliminated) tickRushRoom(now);
        return;
      }
      if (action === 'finish') {
        const part = rushRoom.participants.get(client.id);
        const rawSec = Number(msg.timeSec);
        const timeSec = Number.isFinite(rawSec) && rawSec > 0 ? Number(rawSec.toFixed(2)) : Number(((now - rushRoom.startMs) / 1000).toFixed(2));
        let rank = rushRoom.finishOrder.length + 1;
        if (part && !part.finished) {
          part.finished = true;
          part.finishTimeSec = timeSec;
          part.rank = rank;
          rushRoom.finishOrder.push({ id: client.id, nick: client.nick, timeSec, rank });
          if (rushRoom.finishOrder.length === 1 && rushRoom.finishDeadlineMs <= 0) {
            rushRoom.finishDeadlineMs = now + 15000;
          }
        } else if (part && part.finished) {
          rank = part.rank || rank;
        }
        broadcastRushEvent({
          kind: 'finish',
          raceId: rushRoom.raceId,
          id: client.id,
          nick: client.nick,
          timeSec,
          rank,
          finishDeadlineMs: rushRoom.finishDeadlineMs,
        }, client);
        broadcastRushState(now);
        return;
      }
      if (action === 'spectate_fx') {
        if (now - client.rate.rushSpectateFxLastMs < RUSH_ACTION_COOLDOWN_MS) return;
        client.rate.rushSpectateFxLastMs = now;
        const fx = ['cheer', 'water', 'taunt'].includes(msg.fx) ? msg.fx : 'cheer';
        const rawText = stripUnsafeText(msg.text || '', 48);
        const sendRushFx = (safeText) => {
          if (client.cleanedUp) return;
          broadcastRushEvent({
            kind: 'spectate_fx',
            raceId: rushRoom.raceId,
            id: client.id,
            nick: client.nick,
            fx,
            text: safeText,
          }, client);
        };
        if (!rawText || !moderator) {
          sendRushFx(rawText);
          return;
        }
        if (getEffectiveMuteUntil(client) > now) {
          sendRushFx('');
          return;
        }
        void moderator
          .moderateText(rawText, {
            scene: 'nearby_chat',
            userId: client.userId || client.id,
            username: client.username || '',
            nick: client.nick || '',
            ip: client.clientIp,
          })
          .then((res) => sendRushFx(res.ok ? (res.masked && typeof res.text === 'string' ? stripUnsafeText(res.text, 48) : rawText) : ''))
          .catch(() => sendRushFx(''));
        return;
      }
    }

    if (type === 'sg') {
      const sgOp = typeof msg.op === 'string' ? msg.op.trim() : '';
      if (opsState.featureFlags.street_games === false && !(sgOp === 'busk' && !msg.active)) {
        sendJson(client, {
          t: 'err',
          code: 'feature_disabled',
          msg: '街头玩法临时维护中',
          message: '街头玩法临时维护中',
        });
        return;
      }
      handleStreetGameMessage(client, msg, now);
      return;
    }
  }

  function handleDisconnect(client) {
    if (client.cleanedUp) return;
    client.cleanedUp = true;
    boards.drop(client);
    pool.drop(client);
    walks.drop(client);
    trades?.drop(client);

    if (client.welcomeTimer) {
      clearTimeout(client.welcomeTimer);
      client.welcomeTimer = null;
    }

    if (client.ipCounted) {
      client.ipCounted = false;
      const nextCnt = (ipConnections.get(client.clientIp) || 1) - 1;
      if (nextCnt <= 0) ipConnections.delete(client.clientIp);
      else ipConnections.set(client.clientIp, nextCnt);
    }
    releaseGuestIpSlot(client);
    clearVisiblePeers(client);
    peerWatchers.delete(client.id);
    setClientHomeRoom(client, '');

    if (client.riding) {
      detachPassenger(client, 'passenger_disconnected');
    }
    if (client.passengers && client.passengers.size > 0) {
      detachAllPassengers(client, 'host_left');
    }
    if (client.yachtHostId) {
      detachYachtGuest(client, 'guest_disconnected', { notifyGuest: false, notifyHost: true });
    }
    if (client.yachtGuests && client.yachtGuests.size > 0) {
      detachAllYachtGuests(client, 'host_left');
    }
    if (client.pendingRideReqs) {
      client.pendingRideReqs.clear();
    }
    client.friendUserIds = null;
    if (client.recentInteractPeers) {
      client.recentInteractPeers.clear();
      client.recentInteractPeers = null;
    }

    if (client.userId) getStore()?.fishingService?.leaveSeat(client.userId, client.id);
    clients.delete(client.id);
    aoi.remove(client.id);
    invalidateMapPlayersCache();

    if (client.welcomed) {
      welcomedCount = Math.max(0, welcomedCount - 1);
      onlineCountDirty = true;
    }

    const now = Date.now();
    const wasInRush = rushRoom.rallied.delete(client.id) || rushRoom.participants.delete(client.id);
    if (wasInRush) {
      if (rushRoom.rallied.size < 2 && rushRoom.phase === 'rallying') rushRoom.rallyEndMs = 0;
      // 将二次广播延后至微任务合并，杜绝在 safeSendRaw 遍历循环内同步递归触发广播雪崩踢人
      deferredRushBroadcast = true;
      scheduleDeferredDisconnectBroadcasts();
    }

    cleanupClientStreetGames(client, now, { deferBroadcast: true });

    // 断线保障不丢档：普通单人断线立即刷盘，遭遇大规模掉线潮时自动合并为短延迟单事务批量刷盘防写锁风暴
    if (client.userId && !client.replaced) {
      if (!closed) {
        if (client.hasPosition && !client.kicked) {
          markDirty(client);
        }
        if (dirtySaves.has(client.userId)) {
          if (now - disconnectFlushWindowStart >= 1000) {
            disconnectFlushWindowStart = now;
            disconnectFlushCount = 0;
          }
          disconnectFlushCount++;
          if (disconnectFlushCount <= 8) {
            flushSingleUser(client.userId);
          } else if (!disconnectFlushTimer) {
            disconnectFlushTimer = setTimeout(() => {
              disconnectFlushTimer = null;
              if (!closed) flushDirtyStatesChunked();
            }, 150);
            disconnectFlushTimer.unref?.();
          }
        }
      }
      if (userConnections.get(client.userId) === client) {
        userConnections.delete(client.userId);
        if (!closed) onUserPresence?.(client.userId, 'offline');
      }
    }
  }

  // Reusable per-tick scratch structures to avoid GC churn at 200-CCU
  const tickNextVisible = new Set();
  const tickJoinedStrs = [];
  const tickJoinedIds = [];
  const tickJoinedVers = [];
  const tickMovedStrs = [];
  const tickMovedIds = [];
  const tickMovedVers = [];
  const tickLeftIds = [];

  function runAoiTick() {
    const now = Date.now();
    boards.tick(now);
    pool.tick(now);
    walks.tick(now);
    trades?.tick(now);
    aoiTickSeq = (aoiTickSeq + 1) | 0;

    for (const client of clients.values()) {
      if (!client.welcomed || client.ws.readyState !== WebSocket.OPEN) continue;

      // 室内空间：无 homeKey 的私人空间不参与 AOI；携带相同 homeKey 的房主与访客彼此实时可见
      if (client.ind) {
        if (!client.homeKey) {
          if (client.visiblePeers.size > 0) {
            sendIndoorLeaveAll(client);
          }
          continue;
        }
        const room = homeRooms.get(client.homeKey);
        const trimPvForClient = client.deviceTier === 'mobile';
        tickNextVisible.clear();
        tickJoinedStrs.length = 0;
        tickJoinedIds.length = 0;
        tickJoinedVers.length = 0;
        tickMovedStrs.length = 0;
        tickMovedIds.length = 0;
        tickMovedVers.length = 0;
        tickLeftIds.length = 0;

        if (room) {
          for (const peer of room) {
            if (tickNextVisible.size >= HOME_ROOM_MAX_VISIBLE) break;
            if (!peer || peer === client || !peer.welcomed || !peer.ind || peer.cleanedUp || peer.homeKey !== client.homeKey) {
              continue;
            }
            tickNextVisible.add(peer.id);
            const lastVer = client.visiblePeers.get(peer.id);
            if (lastVer === undefined) {
              tickJoinedStrs.push(getPeerJoinJson(peer, trimPvForClient));
              tickJoinedIds.push(peer.id);
              tickJoinedVers.push(peer.stateVersion);
            } else if (lastVer !== peer.stateVersion) {
              tickMovedStrs.push(getPeerTupleJson(peer));
              tickMovedIds.push(peer.id);
              tickMovedVers.push(peer.stateVersion);
            }
          }
        }

        for (const prevPeerId of client.visiblePeers.keys()) {
          if (!tickNextVisible.has(prevPeerId)) {
            tickLeftIds.push(prevPeerId);
          }
        }
        if (tickLeftIds.length > 0) {
          for (let k = 0; k < tickLeftIds.length; k++) {
            deleteVisiblePeer(client, tickLeftIds[k]);
          }
          safeSendRaw(client, `{"t":"leave","ids":${JSON.stringify(tickLeftIds)}}`);
        }
        if (
          tickJoinedStrs.length > 0 &&
          client.ws.readyState === WebSocket.OPEN &&
          client.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
        ) {
          const sentJoin = safeSendRaw(client, `{"t":"join","peers":[${tickJoinedStrs.join(',')}]}`);
          if (sentJoin) {
            for (let k = 0; k < tickJoinedIds.length; k++) {
              setVisiblePeer(client, tickJoinedIds[k], tickJoinedVers[k]);
            }
          }
        }
        if (
          tickMovedStrs.length > 0 &&
          client.ws.readyState === WebSocket.OPEN &&
          client.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
        ) {
          const sentState = safeSendRaw(client, `{"t":"s","st":${now},"d":[${tickMovedStrs.join(',')}]}`, { nonCritical: true });
          if (sentState) {
            for (let k = 0; k < tickMovedIds.length; k++) {
              setVisiblePeer(client, tickMovedIds[k], tickMovedVers[k]);
            }
          }
        }
        continue;
      }

      if (!client.hasPosition) continue;

      // 按上一拍密度分级交错节拍（<120 人保持 10Hz 全速；121..160 降 5Hz；161..260 降 3.3Hz；>260 降 2.5Hz）
      const prevCrowdTier = client.crowdTier | 0;
      if (prevCrowdTier > 0 && client.visiblePeers.size > 0) {
        if (prevCrowdTier === 1) {
          if ((client.peerSeq & 1) !== (aoiTickSeq & 1)) continue;
        } else if (prevCrowdTier === 2) {
          if ((client.peerSeq % 3) !== (aoiTickSeq % 3)) continue;
        } else {
          if ((client.peerSeq & 3) !== (aoiTickSeq & 3)) continue;
        }
      }

      const prevEffectiveCap = resolveEffectiveNearbyCap(client, prevCrowdTier);
      const trimPvForClient = client.deviceTier === 'mobile';
      const nearbyIds = aoi.queryNearby(client.id, client.x, client.z, prevEffectiveCap, client.visiblePeers);
      const localDensity = aoi.lastCandidateCount;
      client.lastLocalDensity = localDensity;

      const crowdTier = computeNextCrowdTier(prevCrowdTier, localDensity);
      client.crowdTier = crowdTier;
      const effectiveMaxNearby = resolveEffectiveNearbyCap(client, crowdTier);
      const maxJoinsThisTick = crowdTier >= 2 ? AOI_EXTREME_MAX_JOINS_PER_TICK : AOI_MAX_JOINS_PER_TICK;
      const fullRateCount = crowdTier >= 2 ? CROWD_EXTREME_FULL_RATE_COUNT : CROWD_FULL_RATE_COUNT;
      const isMediumCrowd = crowdTier === 0 && localDensity > CROWD_MEDIUM_DENSITY;
      const isDenseCrowd = crowdTier >= 1;
      const altPhase =
        crowdTier >= 3
          ? ((aoiTickSeq >> 2) & 1)
          : crowdTier === 2
            ? (Math.floor(aoiTickSeq / 3) & 1)
            : crowdTier === 1
              ? ((aoiTickSeq >> 1) & 1)
              : (aoiTickSeq & 1);

      tickNextVisible.clear();
      tickJoinedStrs.length = 0;
      tickJoinedIds.length = 0;
      tickJoinedVers.length = 0;
      tickMovedStrs.length = 0;
      tickMovedIds.length = 0;
      tickMovedVers.length = 0;
      tickLeftIds.length = 0;

      const includePriorityPeer = (peer, forceFullRate = true) => {
        if (!peer || peer === client || !peer.welcomed || peer.ind || peer.cleanedUp) return false;
        if (tickNextVisible.has(peer.id)) return false;
        if (tickNextVisible.size >= effectiveMaxNearby) return false;
        tickNextVisible.add(peer.id);
        const lastVer = client.visiblePeers.get(peer.id);
        if (lastVer === undefined) {
          if (tickJoinedStrs.length < maxJoinsThisTick) {
            tickJoinedStrs.push(getPeerJoinJson(peer, trimPvForClient));
            tickJoinedIds.push(peer.id);
            tickJoinedVers.push(peer.stateVersion);
          }
        } else if (lastVer !== peer.stateVersion) {
          if (!forceFullRate && (isMediumCrowd || isDenseCrowd) && (peer.peerSeq & 1) !== altPhase) {
            return true;
          }
          tickMovedStrs.push(getPeerTupleJson(peer));
          tickMovedIds.push(peer.id);
          tickMovedVers.push(peer.stateVersion);
        }
        return true;
      };

      // 1. 优先保障同车车主与乘客、同船房主与访客始终可见，避免被单 tick join 限额延迟或高密裁剪
      if (client.riding && client.riding.hostId) {
        includePriorityPeer(clients.get(client.riding.hostId), true);
      }
      if (client.passengers && client.passengers.size > 0) {
        for (const passengerId of client.passengers.values()) {
          includePriorityPeer(clients.get(passengerId), true);
        }
      }
      if (client.yachtHostId) {
        const yHost = clients.get(client.yachtHostId);
        if (yHost) {
          includePriorityPeer(yHost, true);
          if (yHost.yachtGuests && yHost.yachtGuests.size > 0) {
            for (const coGuestId of yHost.yachtGuests.values()) {
              if (coGuestId !== client.id) includePriorityPeer(clients.get(coGuestId), true);
            }
          }
        }
      }
      if (client.yachtGuests && client.yachtGuests.size > 0) {
        for (const guestId of client.yachtGuests.values()) {
          includePriorityPeer(clients.get(guestId), true);
        }
      }

      // 2. 高密场景（如马鞍山顶烟花 200-350 人聚会）优先保活同区域在线好友与近期互动玩家，再按距离补满配额
      if (crowdTier >= 1) {
        const friendRange = aoi.cellSize * 1.5;
        if (client.friendUserIds && client.friendUserIds.size > 0 && tickNextVisible.size < effectiveMaxNearby) {
          for (const friendUid of client.friendUserIds) {
            if (tickNextVisible.size >= effectiveMaxNearby) break;
            const friendPeer = userConnections.get(friendUid);
            if (!friendPeer || friendPeer === client || !friendPeer.welcomed || friendPeer.ind || !friendPeer.hasPosition) {
              continue;
            }
            if (Math.abs(friendPeer.x - client.x) <= friendRange && Math.abs(friendPeer.z - client.z) <= friendRange) {
              includePriorityPeer(friendPeer, true);
            }
          }
        }
        if (client.recentInteractPeers && client.recentInteractPeers.size > 0 && tickNextVisible.size < effectiveMaxNearby) {
          for (const [peerId, expiresAt] of client.recentInteractPeers) {
            if (now >= expiresAt) {
              client.recentInteractPeers.delete(peerId);
              continue;
            }
            if (tickNextVisible.size >= effectiveMaxNearby) break;
            const interactPeer = clients.get(peerId);
            if (!interactPeer || interactPeer === client || !interactPeer.welcomed || interactPeer.ind || !interactPeer.hasPosition) {
              continue;
            }
            if (Math.abs(interactPeer.x - client.x) <= friendRange && Math.abs(interactPeer.z - client.z) <= friendRange) {
              includePriorityPeer(interactPeer, true);
            }
          }
        }
      }

      // 3. 按距离由近到远填满剩余 AOI 配额
      for (let i = 0; i < nearbyIds.length; i++) {
        if (tickNextVisible.size >= effectiveMaxNearby) break;
        const peerId = nearbyIds[i];
        if (tickNextVisible.has(peerId)) continue;
        const peer = clients.get(peerId);
        if (!peer || !peer.welcomed || peer.ind) {
          continue;
        }
        const rank = tickNextVisible.size;
        tickNextVisible.add(peerId);
        const lastVer = client.visiblePeers.get(peerId);
        if (lastVer === undefined) {
          if (tickJoinedStrs.length < maxJoinsThisTick) {
            tickJoinedStrs.push(getPeerJoinJson(peer, trimPvForClient));
            tickJoinedIds.push(peerId);
            tickJoinedVers.push(peer.stateVersion);
          }
        } else if (lastVer !== peer.stateVersion) {
          // 中高密度自适应降频：最近 fullRateCount 名保持全频，其余隔帧同步（客户端 100ms 缓冲无损插值）
          if ((isMediumCrowd || isDenseCrowd) && rank >= fullRateCount && (peer.peerSeq & 1) !== altPhase) {
            continue;
          }
          tickMovedStrs.push(getPeerTupleJson(peer));
          tickMovedIds.push(peerId);
          tickMovedVers.push(peer.stateVersion);
        }
      }

      for (const prevPeerId of client.visiblePeers.keys()) {
        if (!tickNextVisible.has(prevPeerId)) {
          tickLeftIds.push(prevPeerId);
        }
      }

      if (tickLeftIds.length > 0) {
        for (let k = 0; k < tickLeftIds.length; k++) {
          deleteVisiblePeer(client, tickLeftIds[k]);
        }
        safeSendRaw(client, `{"t":"leave","ids":${JSON.stringify(tickLeftIds)}}`);
      }

      // join 同样接入背压保护：拥塞时暂缓推送并顺延至下个 tick，防止单客户端堆积触 1MB 熔断
      if (
        tickJoinedStrs.length > 0 &&
        client.ws.readyState === WebSocket.OPEN &&
        client.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
      ) {
        const sentJoin = safeSendRaw(client, `{"t":"join","peers":[${tickJoinedStrs.join(',')}]}`);
        if (sentJoin) {
          for (let k = 0; k < tickJoinedIds.length; k++) {
            setVisiblePeer(client, tickJoinedIds[k], tickJoinedVers[k]);
          }
        }
      }

      // 仅在真正发送成功且未触发背压时推进 visiblePeers 版本号，彻底消除背压幽灵冻结 Bug
      if (
        tickMovedStrs.length > 0 &&
        client.ws.readyState === WebSocket.OPEN &&
        client.ws.bufferedAmount < MAX_STATE_BUFFERED_BYTES
      ) {
        const sentState = safeSendRaw(client, `{"t":"s","st":${now},"d":[${tickMovedStrs.join(',')}]}`, { nonCritical: true });
        if (sentState) {
          for (let k = 0; k < tickMovedIds.length; k++) {
            setVisiblePeer(client, tickMovedIds[k], tickMovedVers[k]);
          }
        }
      }
    }

    if (onlineCountDirty && now - lastCountBroadcastMs >= 1000) {
      onlineCountDirty = false;
      lastCountBroadcastMs = now;
      const countPayload = JSON.stringify({ t: 'count', n: welcomedCount });
      for (const client of clients.values()) {
        if (client.welcomed && client.ws.readyState === WebSocket.OPEN) {
          safeSendRaw(client, countPayload, { nonCritical: true });
        }
      }
    }

    weatherDirector.advance(now);
    const weatherChanged = weatherDirector.consumeChange();
    const otherworldNow = resolveOtherworldActive(now);
    if (weatherChanged || otherworldNow !== lastOtherworldActive) {
      broadcastWorldEnv(now);
    }
    tickRushRoom(now);
  }

  function runHeartbeat() {
    for (const client of clients.values()) {
      if (!client.isAlive) {
        try {
          client.ws.terminate();
        } catch {}
        handleDisconnect(client);
        continue;
      }
      client.isAlive = false;
      try {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      } catch {}
    }
  }

  wss.on('connection', (ws, req) => {
    peerSeq++;
    const id = `p${peerSeq}`;
    const guestTag = String((peerSeq % 9000) + 1000);
    const defaultGuestName = `柳州游客#${guestTag}`;

    let queryToken = '';
    let queryGuestName = '';
    try {
      const parsed = new URL(req.url || wsPath, 'http://localhost');
      queryToken = (parsed.searchParams.get('token') || '').trim();
      queryGuestName = (parsed.searchParams.get('guestName') || parsed.searchParams.get('nick') || '').trim();
    } catch {}

    const connectedAt = Date.now();
    const client = {
      id,
      peerSeq,
      ws,
      clientIp: req._lzClientIp || 'unknown',
      ipCounted: Boolean(req._lzIpCounted),
      guestIpCounted: false,
      deviceTier: 'default',
      maxNearby: Math.min(maxNearby, DEFAULT_CLIENT_MAX_NEARBY),
      sgLobbySubAt: 0,
      connectedAt,
      pendingQueryToken: queryToken,
      pendingGuestName: queryGuestName,
      welcomed: false,
      welcomeTimer: null,
      cleanedUp: false,
      replaced: false,
      kicked: false,
      maintenanceKicking: false,
      isAlive: true,
      defaultGuestName,
      authToken: '',
      userId: null,
      username: '',
      nick: defaultGuestName,
      residentNo: '',
      role: 'guest',
      guest: true,
      mutedUntil: 0,
      nameModeratedLock: false,
      chatModerating: false,
      nickCheckSeq: 0,
      modStrikes: [],
      avatar: {},
      gender: 'male',
      ninebotMods: null,
      cosmetics: null,
      cosmeticsSig: '',
      vehicleMods: null,
      vehicleModsSig: '',
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      vy: 0,
      measuredVy: false,
      spd: 0,
      act: 'idle',
      veh: null,
      seat: null,
      flags: 0,
      pv: [],
      riding: null,
      passengers: new Map(),
      pendingRideReqs: new Map(),
      yachtHostId: null,
      yachtGuests: new Set(),
      ind: false,
      homeKey: '',
      wc: null,
      hasPosition: false,
      cityWalkReady: false,
      walkPacketAt: 0,
      stateVersion: 1,
      lastLocalDensity: 0,
      crowdTier: 0,
      friendUserIds: null,
      recentInteractPeers: null,
      cachedTupleVer: -1,
      cachedTupleStr: '',
      cachedJoinVer: -1,
      cachedJoinStr: '',
      cachedMobileJoinVer: -1,
      cachedMobileJoinStr: '',
      visiblePeers: new Map(),
      rate: {
        msgWindowStart: 0,
        msgCount: 0,
        tradeWindowStart: 0,
        tradeCount: 0,
        walkWindowStart: 0,
        walkCount: 0,
        moveWindowStart: 0,
        moveCount: 0,
        chatLastMs: 0,
        emoteWindowStart: 0,
        emoteCount: 0,
        hornWindowStart: 0,
        hornCount: 0,
        propFxWindowStart: 0,
        propFxCount: 0,
        interactWindowStart: 0,
        interactCount: 0,
        profileWindowStart: 0,
        profileCount: 0,
        pvWindowStart: 0,
        pvCount: 0,
        rideReqWindowStart: 0,
        rideReqCount: 0,
        arcadeWindow: 0, arcadeCount: 0,
        poolWindowStart: 0,
        poolCount: 0,
        saveLastMs: 0,
        rushWipeoutLastMs: 0,
        rushSpectateFxLastMs: 0,
        sgWindowStart: 0,
        sgCount: 0,
        sgTipLastMs: 0,
        sgRecordLastMs: 0,
      },
    };

    clients.set(id, client);
    recordOnlinePeakSafe(clients.size, connectedAt);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      client.isAlive = true;
      handleMessage(client, data);
    });

    ws.on('close', () => {
      handleDisconnect(client);
    });

    ws.on('error', () => {
      handleDisconnect(client);
    });

    // 短暂等待首包 hello（生产强鉴权模式给予 5s 等待慢网首包 hello，超时或无有效 token 直接拒绝 4001）
    const handshakeTimeoutMs = effectiveAllowGuest ? GUEST_AUTO_WELCOME_MS : AUTH_HELLO_TIMEOUT_MS;
    client.welcomeTimer = setTimeout(() => {
      client.welcomeTimer = null;
      if (!client.welcomed && !client.cleanedUp && client.ws.readyState === WebSocket.OPEN) {
        applyAuthAndWelcome(client, { token: client.pendingQueryToken, guestName: client.pendingGuestName });
      }
    }, handshakeTimeoutMs);
  });

  function onUpgrade(req, socket, head) {
    if (closed) {
      socket.destroy();
      return;
    }
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== wsPath) {
      socket.destroy();
      return;
    }

    // 生产环境校验浏览器 WS Origin（防跨站 WebSocket 劫持 CSWSH；无 Origin 头的非浏览器合法客户端不受影响）
    const rawOrigin = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
    if (rawOrigin && process.env.NODE_ENV === 'production') {
      let originAllowed = false;
      try {
        const originUrl = new URL(rawOrigin);
        const originHost = originUrl.host.toLowerCase();
        const originHostname = originUrl.hostname.toLowerCase();
        const reqHost = String(req.headers?.host || '').trim().toLowerCase();
        if (
          (reqHost && originHost === reqHost) ||
          originHostname === 'liuzhou545000.com' ||
          originHostname === 'www.liuzhou545000.com' ||
          originHostname === 'localhost' ||
          originHostname === '127.0.0.1' ||
          originHostname === '::1' ||
          ALLOWED_WS_ORIGINS_EXTRA.has(originUrl.origin.toLowerCase()) ||
          ALLOWED_WS_ORIGINS_EXTRA.has(originHost)
        ) {
          originAllowed = true;
        }
      } catch {
        originAllowed = false;
      }
      if (!originAllowed) {
        try {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        } catch {}
        socket.destroy();
        return;
      }
    }

    if (clients.size >= maxConnections) {
      try {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      } catch {}
      socket.destroy();
      return;
    }

    const clientIp = getClientIp(req);
    const exempt = isLoopbackRateExempt(clientIp);
    if (!exempt) {
      const currentIpCount = ipConnections.get(clientIp) || 0;
      if (currentIpCount >= maxConnectionsPerIp) {
        try {
          socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        } catch {}
        socket.destroy();
        return;
      }
    }

    let ipCounted = false;
    let handedOff = false;
    if (!exempt) {
      ipConnections.set(clientIp, (ipConnections.get(clientIp) || 0) + 1);
      ipCounted = true;
      socket.once('close', () => {
        if (!handedOff && ipCounted) {
          ipCounted = false;
          const nextCnt = (ipConnections.get(clientIp) || 1) - 1;
          if (nextCnt <= 0) ipConnections.delete(clientIp);
          else ipConnections.set(clientIp, nextCnt);
        }
      });
    }

    req._lzClientIp = clientIp;
    req._lzIpCounted = ipCounted;

    wss.handleUpgrade(req, socket, head, (ws) => {
      handedOff = true;
      wss.emit('connection', ws, req);
    });
  }

  server.on('upgrade', onUpgrade);

  const tickIntervalMs = Math.max(20, Math.round(1000 / Math.max(1, Number(tickHz) || 10)));
  const tickTimer = setInterval(runAoiTick, tickIntervalMs);
  const flushTimer = setInterval(() => flushDirtyStatesChunked(), Math.max(1000, Number(flushIntervalMs) || 10000));
  const heartbeatTimer = setInterval(runHeartbeat, HEARTBEAT_INTERVAL_MS);
  const worldEnvTimer = setInterval(() => broadcastWorldEnv(Date.now()), WORLD_ENV_HEARTBEAT_MS);
  const metricsTimer = setInterval(() => {
    const nowPerf = performance.now();
    const elapsed = nowPerf - lastLagCheckMs;
    lastLagCheckMs = nowPerf;
    eventLoopLagMs = Math.round(Math.max(0, elapsed - METRICS_INTERVAL_MS) * 100) / 100;
    wsMessagesPerSec = elapsed > 0 ? Math.round((wsMsgCounterWindow / (elapsed / 1000)) * 10) / 10 : 0;
    wsMsgCounterWindow = 0;
  }, METRICS_INTERVAL_MS);
  const onlinePeakTimer = setInterval(() => {
    recordOnlinePeakSafe(clients.size, Date.now(), { force: true });
  }, ONLINE_PEAK_INTERVAL_MS);

  tickTimer.unref?.();
  flushTimer.unref?.();
  heartbeatTimer.unref?.();
  worldEnvTimer.unref?.();
  metricsTimer.unref?.();
  onlinePeakTimer.unref?.();

  function broadcastSystem(payload, opts = {}) {
    if (closed || !payload || typeof payload !== 'object') return 0;
    const t = payload.t || payload.type || 'ops_system';
    const raw = JSON.stringify({ ...payload, t });
    const filterFn = typeof opts?.filter === 'function' ? opts.filter : null;
    const exclude = opts?.excludeUserId ? String(opts.excludeUserId).trim() : '';
    const nonCritical = Boolean(opts?.nonCritical);
    let delivered = 0;
    for (const client of clients.values()) {
      if (client.cleanedUp || !client.ws || client.ws.readyState !== WebSocket.OPEN) continue;
      if (exclude && client.userId === exclude) continue;
      if (filterFn && !filterFn(client)) continue;
      if (safeSendRaw(client, raw, { nonCritical })) delivered++;
    }
    return delivered;
  }

  function sendSystemToUser(userId, payload) {
    if (closed || !userId || !payload || typeof payload !== 'object') return false;
    const uid = String(userId).trim();
    if (!uid) return false;
    const t = payload.t || payload.type || 'ops_system';
    const raw = JSON.stringify({ ...payload, t });
    let delivered = 0;
    const seen = new Set();
    const primary = userConnections.get(uid);
    if (primary && !primary.cleanedUp && primary.ws && primary.ws.readyState === WebSocket.OPEN) {
      seen.add(primary);
      if (safeSendRaw(primary, raw)) delivered++;
    }
    for (const client of clients.values()) {
      if (seen.has(client) || client.cleanedUp) continue;
      if (client.userId === uid && client.ws && client.ws.readyState === WebSocket.OPEN) {
        if (safeSendRaw(client, raw)) delivered++;
      }
    }
    return delivered > 0;
  }

  function kickUser(userId, { code = 'gm_kick', reason = '已被管理员请离', message = '', bannedUntil = 0 } = {}) {
    if (closed || !userId) return { kicked: false };
    const uid = String(userId).trim();
    if (!uid) return { kicked: false };
    const targets = [];
    const seen = new Set();
    const primary = userConnections.get(uid);
    if (primary && !primary.cleanedUp) {
      seen.add(primary);
      targets.push(primary);
    }
    for (const client of clients.values()) {
      if (seen.has(client) || client.cleanedUp) continue;
      if (client.userId === uid) {
        seen.add(client);
        targets.push(client);
      }
    }
    if (targets.length === 0) return { kicked: false };

    const closeCode = code === 'banned' ? 4004 : 4003;
    const closeReason = String(code || 'gm_kick').slice(0, 64);
    const payload = {
      t: 'ops_kick',
      code,
      reason,
      message: message || reason,
      bannedUntil: Math.max(0, Math.floor(Number(bannedUntil) || 0)),
    };

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (target.hasPosition) {
        markDirty(target);
      }
    }
    flushSingleUser(uid);

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      target.kicked = true;
      if (target.ws && target.ws.readyState === WebSocket.OPEN) {
        sendJson(target, payload);
        try {
          target.ws.close(closeCode, closeReason);
        } catch {}
      }
    }
    return { kicked: true };
  }

  function kickAllForMaintenance({
    whitelistUserIds = [],
    whitelistUsernames = [],
    whitelistIps = [],
    title = '',
    message = '',
    etaText = '',
  } = {}) {
    if (closed) return { kickedCount: 0, sparedCount: 0 };

    for (const client of clients.values()) {
      if (!client.cleanedUp && client.userId && client.hasPosition && !client.replaced) {
        markDirty(client);
      }
    }
    flushDirtyStates();

    const finalTitle = title || opsState.maintenance.title;
    const finalMessage = message || opsState.maintenance.message;
    const finalEtaText = etaText || opsState.maintenance.etaText;

    const toClose = [];
    let kickedCount = 0;
    let sparedCount = 0;

    for (const client of clients.values()) {
      if (client.cleanedUp || !client.ws || client.ws.readyState !== WebSocket.OPEN) continue;
      const whitelisted = isWhitelistedForMaintenance(client, {
        whitelistUserIds,
        whitelistUsernames,
        whitelistIps,
        authUser: null,
        spareAuthors: true,
      });
      if (whitelisted) {
        sparedCount++;
        continue;
      }
      kickedCount++;
      client.maintenanceKicking = true;
      sendJson(client, {
        t: 'ops_kick',
        code: 'maintenance',
        reason: 'maintenance',
        title: finalTitle,
        message: finalMessage,
        etaText: finalEtaText,
      });
      toClose.push(client);
    }

    if (toClose.length > 0) {
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        if (closed) return;
        for (let i = 0; i < toClose.length; i++) {
          const c = toClose[i];
          if (!c.cleanedUp && c.userId && c.hasPosition && !c.replaced) {
            markDirty(c);
          }
        }
        flushDirtyStates();
        for (let i = 0; i < toClose.length; i++) {
          const c = toClose[i];
          c.kicked = true;
          if (!c.cleanedUp && c.ws && c.ws.readyState === WebSocket.OPEN) {
            try {
              c.ws.close(4005, 'maintenance');
            } catch {}
          }
        }
      }, MAINTENANCE_KICK_GRACE_MS);
      timer.unref?.();
      pendingTimers.add(timer);
    }

    return { kickedCount, sparedCount };
  }

  function setMaintenanceState(config) {
    opsState.maintenance = normalizeMaintenanceConfig(config, opsState.maintenance);
    const pub = serializePublicMaintenance(opsState.maintenance);
    broadcastSystem({
      t: 'ops_maintenance',
      ...pub,
      serverTimeMs: Date.now(),
    });
    return { ...opsState.maintenance };
  }

  function setFeatureFlags(flags) {
    const wasO2O = opsState.featureFlags.o2o_coupons;
    opsState.featureFlags = normalizeFeatureFlags(flags, opsState.featureFlags);
    broadcastSystem({
      t: 'ops_flags',
      flags: { ...opsState.featureFlags },
    });
    if (wasO2O !== opsState.featureFlags.o2o_coupons) {
      invalidateOpsDynamicCache();
      const { activeAds, activeMerchants } = getDynamicOpsSnapshots();
      broadcastAdCampaigns(activeAds);
      broadcastMerchants(activeMerchants);
    }
    return { ...opsState.featureFlags };
  }

  function setEconomyConfig(economy) {
    opsState.economy = normalizeEconomyConfig(economy, opsState.economy);
    const snapshot = {
      ...opsState.economy,
      byCategory: { ...opsState.economy.byCategory },
    };
    broadcastSystem({
      t: 'ops_economy',
      economy: snapshot,
    });
    return snapshot;
  }

  function setVersionConfig(version) {
    opsState.version = normalizeVersionConfig(version, opsState.version);
    const snapshot = resolveEffectiveVersionConfig(opsState.version);
    broadcastSystem({
      t: 'ops_version',
      ...snapshot,
    });
    return snapshot;
  }

  function setSponsorConfig(sponsor) {
    opsState.sponsor = normalizeSponsorConfig(sponsor, opsState.sponsor);
    const snapshot = { ...opsState.sponsor };
    broadcastSystem({
      t: 'ops_sponsor',
      sponsor: snapshot,
    });
    return snapshot;
  }

  function broadcastMarquee(marquee) {
    invalidateOpsDynamicCache();
    const payloadObj = marquee && typeof marquee === 'object' ? marquee : {};
    if (payloadObj.id) {
      opsState.activeMarquees = [
        payloadObj,
        ...opsState.activeMarquees.filter((m) => m && m.id !== payloadObj.id),
      ].slice(0, 20);
    }
    return broadcastSystem(
      {
        t: 'ops_marquee',
        ...payloadObj,
        serverTimeMs: Date.now(),
      },
      { nonCritical: true }
    );
  }

  function broadcastDynamicTreasures(treasures) {
    const list = Array.isArray(treasures) ? treasures : [];
    opsState.activeTreasures = list;
    invalidateOpsDynamicCache();
    return broadcastSystem({
      t: 'ops_treasures',
      treasures: list,
    });
  }

  function broadcastAdCampaigns(campaigns) {
    const all = Array.isArray(campaigns) ? campaigns : [];
    const list = opsState.featureFlags.o2o_coupons ? all : all.filter((c) => c.isPlayerBooking === true);
    opsState.activeAds = list;
    invalidateOpsDynamicCache();
    return broadcastSystem({
      t: 'ops_ads',
      campaigns: list,
    });
  }

  function broadcastMerchants(merchants) {
    const list = opsState.featureFlags.o2o_coupons && Array.isArray(merchants) ? merchants : [];
    opsState.activeMerchants = list;
    invalidateOpsDynamicCache();
    return broadcastSystem({
      t: 'ops_merchants',
      merchants: list,
    });
  }

  function broadcastLeaderboardInvalidated(boardId = 'all') {
    if (closed) return 0;
    const key = typeof boardId === 'string' && boardId.trim() ? boardId.trim() : 'all';
    if (leaderboardInvalidateTimers.has(key)) {
      return 0;
    }
    const timer = setTimeout(() => {
      leaderboardInvalidateTimers.delete(key);
      if (closed) return;
      broadcastSystem(
        {
          t: 'leaderboard_invalidated',
          boardId: key,
        },
        { nonCritical: true }
      );
    }, LEADERBOARD_INVALIDATE_COALESCE_MS);
    timer.unref?.();
    leaderboardInvalidateTimers.set(key, timer);
    return 1;
  }

  function broadcastFireworkShowState(payload) {
    invalidateOpsDynamicCache();
    const now = Date.now();
    const fw = payload && typeof payload === 'object' ? { ...payload, serverNowMs: now } : null;
    return broadcastSystem({
      t: 'ops_fireworks',
      fireworkShow: fw,
      serverNowMs: now,
    });
  }

  function broadcastFireworkCue(cue) {
    if (!cue || typeof cue !== 'object') return 0;
    const now = Date.now();
    return broadcastSystem(
      {
        t: 'firework_cue',
        cue,
        serverNowMs: now,
      },
      { nonCritical: true }
    );
  }

  let otherworldSummonRestoreTimer = null;

  function broadcastPlayerFireworkShow(order, pkg) {
    if (!order || typeof order !== 'object') return 0;
    const now = Date.now();
    const cue = {
      id: order.id,
      orderId: order.id,
      packageId: order.packageId,
      sponsorName: order.userNick || '柳州市民',
      text: order.textContent || '',
      icon: order.totem || '',
      totem: order.totem || '',
      anchorId: order.anchorId || 'fengqing_river',
      color: order.color || '#ccf73a',
      accentColor: order.accentColor || '#ff3698',
      durationSec: Number(pkg?.durationSec) || 14,
      waterfall: Boolean(pkg?.waterfall),
      kind: pkg?.kind || 'totem',
      holdSec: pkg?.kind === 'totem' ? 11 : 15,
      scale: pkg?.kind === 'wenhui_gala' ? 1.25 : 1.15,
      playerOrdered: true,
    };
    return broadcastSystem({
      t: 'player_firework_show',
      order,
      cue,
      serverNowMs: now,
    });
  }

  function broadcastRedPacketSpawn(drop) {
    if (!drop || typeof drop !== 'object') return 0;
    return broadcastSystem({
      t: 'red_packet_spawn',
      drop,
      serverNowMs: Date.now(),
    });
  }

  function flushRedPacketClaimEntry(dropId) {
    const entry = redPacketClaimCoalesce.get(dropId);
    if (!entry) return 0;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    redPacketClaimCoalesce.delete(dropId);
    if (closed || !entry.latestPayload) return 0;
    return broadcastSystem(
      {
        t: 'red_packet_claimed',
        ...entry.latestPayload,
        coalescedClaims: entry.claimedDelta,
        serverNowMs: Date.now(),
      },
      { nonCritical: true }
    );
  }

  function broadcastRedPacketClaimed(payload) {
    if (closed || !payload || typeof payload !== 'object') return 0;
    const dropId = String(payload.dropId || payload.id || '').trim();
    const rem = Number(payload.remainingCount ?? payload.remaining);
    if (!dropId) {
      return broadcastSystem(
        {
          t: 'red_packet_claimed',
          ...payload,
          serverNowMs: Date.now(),
        },
        { nonCritical: true }
      );
    }

    let entry = redPacketClaimCoalesce.get(dropId);
    if (!entry) {
      entry = { timer: null, latestPayload: payload, claimedDelta: 1 };
      redPacketClaimCoalesce.set(dropId, entry);
    } else {
      entry.latestPayload = payload;
      entry.claimedDelta += 1;
    }

    // 红包抢空时立即合并下发最终态；抢购峰值期每 350ms 合并下发一次，消除全服广播风暴
    if (Number.isFinite(rem) && rem <= 0) {
      return flushRedPacketClaimEntry(dropId);
    }
    if (!entry.timer) {
      entry.timer = setTimeout(() => {
        flushRedPacketClaimEntry(dropId);
      }, RED_PACKET_CLAIM_COALESCE_MS);
      entry.timer.unref?.();
    }
    return 1;
  }

  function broadcastOtherworldSummon({ sponsorName = '柳州市民', activeUntilMs = 0, durationSec = 300, cooldownEndsAtMs = 0 } = {}) {
    const now = Date.now();
    const durMs = Math.max(30000, Math.min(600000, Math.floor(Number(durationSec) || 300) * 1000));
    if (otherworldSummonRestoreTimer) {
      clearTimeout(otherworldSummonRestoreTimer);
      otherworldSummonRestoreTimer = null;
    }
    try {
      applyWorldDirectorState({ otherworldMode: 'force_on' }, now);
      broadcastWorldEnv(now, { changedBy: 'player_summon', actor: sponsorName });
    } catch {}
    otherworldSummonRestoreTimer = setTimeout(() => {
      otherworldSummonRestoreTimer = null;
      try {
        const restoreNow = Date.now();
        applyWorldDirectorState({ otherworldMode: 'auto' }, restoreNow);
        broadcastWorldEnv(restoreNow, { changedBy: 'player_summon_end', actor: 'system' });
      } catch {}
    }, durMs);
    if (typeof otherworldSummonRestoreTimer.unref === 'function') otherworldSummonRestoreTimer.unref();
    return broadcastSystem({
      t: 'otherworld_summon',
      sponsorName,
      activeUntilMs: activeUntilMs || (now + durMs),
      durationSec: Math.round(durMs / 1000),
      cooldownEndsAtMs,
      serverNowMs: now,
    });
  }

  function broadcastPlateAuctionUpdate(plate) {
    if (!plate || typeof plate !== 'object') return 0;
    return broadcastSystem(
      {
        t: 'plate_auction_update',
        plate,
        serverNowMs: Date.now(),
      },
      { nonCritical: true }
    );
  }

  function sendPartyInviteToUser(targetUserId, invite) {
    if (!targetUserId || !invite) return 0;
    return sendSystemToUser(targetUserId, {
      t: 'party_invite',
      invite,
      serverNowMs: Date.now(),
    });
  }

  function pushProfileSync(userId, { reason = 'gm_update', saveRevision = 0, mailNotify = false } = {}) {
    return sendSystemToUser(userId, {
      t: 'gm_save_sync',
      reason: typeof reason === 'string' ? reason : 'gm_update',
      saveRevision: Math.max(0, Math.floor(Number(saveRevision) || 0)),
      mailNotify: Boolean(mailNotify),
    });
  }

  function notifyNewMail({ scope = 'targeted', targetUserIds = [], mailId = '', title = '' } = {}) {
    const payload = {
      t: 'ops_mail_new',
      mailId: typeof mailId === 'string' ? mailId : String(mailId || ''),
      title: typeof title === 'string' ? title : '',
    };
    if (scope === 'all' || scope === 'global') {
      return broadcastSystem(payload, { filter: (c) => Boolean(c.userId) });
    }
    if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) return 0;
    const seen = new Set();
    let delivered = 0;
    for (let i = 0; i < targetUserIds.length; i++) {
      const uid = String(targetUserIds[i] || '').trim();
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      if (sendSystemToUser(uid, payload)) delivered++;
    }
    return delivered;
  }

  function getAdminMapPlayers() {
    const out = [];
    if (closed) return out;
    for (const c of clients.values()) {
      if (c.cleanedUp || !c.ws || c.ws.readyState !== WebSocket.OPEN) continue;
      out.push({
        peerId: c.id,
        userId: c.userId || '',
        username: c.username || '',
        nick: c.nick || '',
        residentNo: c.residentNo || '',
        guest: Boolean(c.guest),
        x: r2(c.x),
        y: r2(c.y),
        z: r2(c.z),
        yaw: r2(c.yaw),
        veh: c.veh || null,
        act: c.act || 'idle',
        spd: r1(c.spd),
        ind: Boolean(c.ind),
        hasPosition: Boolean(c.hasPosition),
        mutedUntil: Number(c.mutedUntil) || 0,
        clientIp: c.clientIp || '',
        connectedAt: Number(c.connectedAt) || 0,
      });
    }
    return out;
  }

  function getLiveMetrics() {
    let onlineAuth = 0;
    let onlineGuests = 0;
    for (const c of clients.values()) {
      if (c.cleanedUp || !c.ws || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.userId) onlineAuth++;
      else onlineGuests++;
    }
    const mem = process.memoryUsage();
    return {
      onlineTotal: onlineAuth + onlineGuests,
      onlineAuth,
      onlineGuests,
      wsMessagesPerSec,
      eventLoopLagMs,
      heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      uptimeSec: Math.round(process.uptime()),
      worldChatLocked: Boolean(worldChatLocked),
      rushPlayers: rushRoom.participants.size + rushRoom.rallied.size,
      streetGameTables: boards.size,
      maintenanceEnabled: Boolean(opsState.maintenance.enabled),
    };
  }

  function sendToUser(userId, payload) {
    if (closed || !userId || !payload || typeof payload !== 'object') return 0;
    const uid = String(userId).trim();
    if (!uid) return 0;
    const raw = JSON.stringify({ type: 'social_event', ...payload });
    let delivered = 0;
    const seen = new Set();
    const primary = userConnections.get(uid);
    if (
      primary &&
      (payload.event === 'friend_accepted' || payload.event === 'friend_removed' || payload.type === 'friend_accepted' || payload.type === 'friend_removed')
    ) {
      refreshClientFriendsCache(primary);
    }
    if (primary && primary.ws && primary.ws.readyState === WebSocket.OPEN) {
      seen.add(primary);
      if (safeSendRaw(primary, raw)) delivered++;
    }
    for (const client of clients.values()) {
      if (seen.has(client)) continue;
      if (client.userId === uid && client.ws && client.ws.readyState === WebSocket.OPEN) {
        if (safeSendRaw(client, raw)) delivered++;
      }
    }
    return delivered;
  }

  function getOnlineUsersMap() {
    const out = new Map();
    for (const client of clients.values()) {
      if (!client.userId || !client.ws || client.ws.readyState !== WebSocket.OPEN) continue;
      const wcId = !client.ind && client.wc && client.wc.id ? client.wc.id : '';
      const activeHomeKey = client.ind && client.homeKey ? client.homeKey : '';
      const ownHomeProp =
        activeHomeKey && activeHomeKey.startsWith(`${client.userId}:`)
          ? activeHomeKey.slice(client.userId.length + 1)
          : '';
      out.set(client.userId, {
        userId: client.userId,
        peerId: client.id,
        nick: client.nick,
        residentNo: client.residentNo || '',
        x: r2(client.x),
        y: r2(client.y),
        z: r2(client.z),
        vehicle: client.veh || null,
        watercraftId: wcId,
        yachtHost: Boolean(client.yachtHostId),
        activeYacht: Boolean(wcId && getBoardableYachtGuestLimit(wcId) > 0),
        homeKey: activeHomeKey,
        openHomePropertyId: ownHomeProp,
        friendCard: client.cosmetics?.friendCard || '',
        titleFrame: client.cosmetics?.titleFrame || '',
        online: true,
      });
    }
    return out;
  }

  function getPublicMapPlayers() {
    const now = Date.now();
    if (now < mapPlayersCache.expiresAt && mapPlayersCache.result) {
      return mapPlayersCache.result;
    }

    const players = [];
    if (!closed) {
      for (const c of clients.values()) {
        if (
          !c.welcomed ||
          c.cleanedUp ||
          !c.hasPosition ||
          c.ind ||
          (c.ws && c.ws.readyState !== WebSocket.OPEN)
        ) {
          continue;
        }
        if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
        players.push({
          id: c.id,
          nick: c.nick,
          residentNo: c.residentNo || '',
          x: r1(c.x),
          z: r1(c.z),
          veh: c.veh || null,
        });
        if (players.length >= MAP_PLAYERS_MAX) break;
      }
    }

    const count = players.length;
    const json = count === 0 ? EMPTY_MAP_PLAYERS_JSON : JSON.stringify({ ok: true, count, players });
    const buffer = count === 0 ? EMPTY_MAP_PLAYERS_BUF : Buffer.from(json, 'utf8');
    const result = makeMapPlayersResult(count, players, json, buffer);
    mapPlayersCache = {
      expiresAt: now + MAP_PLAYERS_CACHE_TTL_MS,
      count,
      players,
      json,
      buffer,
      result,
    };
    return result;
  }

  function getStats() {
    let bufferedBytes = 0;
    for (const peer of clients.values()) bufferedBytes += peer.ws.bufferedAmount || 0;
    return {
      bufferedBytes,
      onlineCount: welcomedCount,
      connectedSockets: clients.size,
      aoiCells: aoi.cellCount,
      aoiEntities: aoi.entityCount,
      dirtySavesPending: dirtySaves.size + pendingFlushMap.size,
      chunkedFlushInProgress,
      streetTables: boards.size,
      activeBuskers: activeBuskers.size,
    };
  }

  function close() {
    if (closed) return;
    closed = true;

    boards.close();
    pool.close();
    walks.close();
    clearInterval(tickTimer);
    clearInterval(flushTimer);
    clearInterval(heartbeatTimer);
    clearInterval(worldEnvTimer);
    clearInterval(metricsTimer);
    clearInterval(onlinePeakTimer);
    if (disconnectFlushTimer) {
      clearTimeout(disconnectFlushTimer);
      disconnectFlushTimer = null;
    }
    if (chunkedFlushImmediate) {
      clearImmediate(chunkedFlushImmediate);
      chunkedFlushImmediate = null;
    }
    chunkedFlushInProgress = false;
    for (const entry of redPacketClaimCoalesce.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    redPacketClaimCoalesce.clear();
    for (const timer of leaderboardInvalidateTimers.values()) {
      clearTimeout(timer);
    }
    leaderboardInvalidateTimers.clear();
    if (otherworldSummonRestoreTimer) {
      clearTimeout(otherworldSummonRestoreTimer);
      otherworldSummonRestoreTimer = null;
    }
    deferredRushBroadcast = false;
    deferredSgUpdates.clear();
    for (const t of pendingTimers) {
      clearTimeout(t);
    }
    pendingTimers.clear();
    server.off('upgrade', onUpgrade);

    // Ensure every currently connected authenticated player's latest position is persisted
    for (const client of clients.values()) {
      if (client.welcomeTimer) {
        clearTimeout(client.welcomeTimer);
        client.welcomeTimer = null;
      }
      if (client.userId && client.hasPosition && !client.replaced) {
        markDirty(client);
      }
    }
    flushDirtyStates();

    for (const client of clients.values()) {
      try {
        client.ws.close(1001, 'server_shutdown');
      } catch {}
    }
    clients.clear();
    userConnections.clear();
    ipConnections.clear();
    ipGuestConnections.clear();
    peerWatchers.clear();
    homeRooms.clear();
    activeBuskers.clear();
    aoi.clear();
    welcomedCount = 0;
    invalidateMapPlayersCache();

    try {
      wss.close();
    } catch {}
  }

  return {
    wss,
    aoi,
    getStats,
    getWorldEnv,
    broadcastWorldEnv,
    setAdminWorldEnv,
    flushDirtyStates,
    flushDirtyStatesChunked,
    markUserExplicitLogout,
    sendToUser,
    broadcastSystem,
    sendSystemToUser,
    kickUser,
    kickAllForMaintenance,
    setMaintenanceState,
    setFeatureFlags,
    setEconomyConfig,
    setVersionConfig,
    setSponsorConfig,
    broadcastMarquee,
    broadcastDynamicTreasures,
    broadcastAdCampaigns,
    broadcastMerchants,
    broadcastLeaderboardInvalidated,
    broadcastFireworkShowState,
    broadcastFireworkCue,
    broadcastPlayerFireworkShow,
    broadcastRedPacketSpawn,
    broadcastRedPacketClaimed,
    broadcastOtherworldSummon,
    broadcastPlateAuctionUpdate,
    sendPartyInviteToUser,
    pushProfileSync,
    notifyNewMail,
    applyUserNickChange,
    applyJourneyTitle,
    setOnlineUserMute,
    setWorldChatLocked,
    isWorldChatLocked,
    getOnlineUsersMap,
    getPublicMapPlayers,
    getAdminMapPlayers,
    getRecentChatLog,
    getLiveMetrics,
    close,
  };
}

export default createMultiplayerServer;
