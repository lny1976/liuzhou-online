import { ARCADE, atStation, stationById } from '../src/game/arcade/ArcadePlan.js';
import { replayHoops } from '../src/game/arcade/HoopRound.js';
import { selectOwnedGear } from '../src/game/fishing/FishingShop.js';
import { readCollection } from '../src/game/fishing/FishCollection.js';
import { createFishingService } from './FishingService.mjs';
import { CATALOG_BY_ID as FISHING_CATALOG_META } from '../src/game/fishing/FishCatalog.js';
import { getAquariumMaxSlots } from '../src/game/EconomyCatalog.js';
import { venueStreetSave } from '../src/game/VenueReturn.js';
import { hasLetterKeepsake, journeyTitle } from '../src/game/CityNotes.js';
import {
  AUTHOR_INFINITE_COINS,
  REMOVED_PLAYER_VEHICLE_IDS,
  sanitizeProfileVehicles,
  sanitizeSavedMode,
  sanitizeSavedVehicleId,
  createDefaultProfile,
  normalizeProfile,
  mergeProfile,
} from './ResidentProfile.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { probeDatabase } from './DatabaseHealth.mjs';
import { createWalletLedger } from './WalletLedger.mjs';
import { createTableLedger } from './TableLedger.mjs';
import { createCouponLedger } from './CouponLedger.mjs';
import { createO2OCatalogStore } from './O2OCatalogStore.mjs';
import { createO2OAnalyticsStore } from './O2OAnalyticsStore.mjs';
import { makeSafeResidentName } from './ContentModeration.mjs';
import {
  DEFAULT_FIREWORK_RUNTIME,
  STARTER_FIREWORK_SHOWS,
  computeScriptDurationSec,
  resolveEffectiveStartAtMs,
  sanitizeDailyTime,
  sanitizeFireworkRuntime,
  sanitizeFireworkScript,
  sanitizeWeekdays,
} from './FireworkShowPresets.mjs';
import {
  STARTING_COINS,
  NET_WORTH_TIERS_V2,
  LEVEL_MILESTONES,
  VEHICLE_BASE_PRICES,
  NON_CONSUMABLE_SHOP_PRICES as CATALOG_NON_CONSUMABLE_PRICES,
  NON_CONSUMABLE_PREFIXES as CATALOG_NON_CONSUMABLE_PREFIXES,
  UNIQUE_PLATE_SEEDS,
  LICENSE_PLATE_PLANS,
  CITY_SCREEN_THEMES,
  computeNetWorthBreakdown,
  getFireworkPackage,
  getCityScreenPackage,
  getPropertyDef,
} from '../src/game/EconomyCatalog.js';

// 旧调用方仍通过存档模块导入这些纯函数。
export { AUTHOR_INFINITE_COINS, REMOVED_PLAYER_VEHICLE_IDS, createDefaultProfile, normalizeProfile, mergeProfile };
const REMOVED_PLAYER_VEHICLE_SET = new Set(REMOVED_PLAYER_VEHICLE_IDS);

const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const scryptAsync = promisify(crypto.scrypt);
const SAVES_SCALAR_PHOTO_MIGRATION_VERSION = '1';
const LEADERBOARD_BACKFILL_VERSION = '2';
const LOG_RETENTION_DAYS = 90;
const LOG_RETENTION_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * 网上柳州 · SQLite WAL 高并发持久化存储层（SqliteStore）
 *
 * - 使用 Node.js 内置 `node:sqlite`（DatabaseSync），零 C++ 原生编译依赖
 * - 开启 WAL 模式 + synchronous=NORMAL + busy_timeout=5000 + foreign_keys=ON
 * - 首次启动若 users 表为空且存在旧 JSON 文件，自动在单事务内无损迁移
 * - 全热点操作均使用预编译语句（prepared statements）与批量事务，支撑 200+ 并发实时存档
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.join(__dirname, 'data');

function buildAuthorUsernamesSet() {
  const raw = typeof process.env.AUTHOR_USERNAMES === 'string' ? process.env.AUTHOR_USERNAMES.trim() : '';
  if (raw) {
    return new Set(
      raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
  }
  return process.env.NODE_ENV === 'production' ? new Set() : new Set(['xiexiong']);
}
export const AUTHOR_USERNAMES = buildAuthorUsernamesSet();
export const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天
export const DEFAULT_ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时
export const ADMIN_ROLES = Object.freeze(['super_admin', 'ops', 'gm_support', 'moderator', 'o2o_ops', 'map_editor']);
export const ADMIN_ROLE_SET = new Set(ADMIN_ROLES);
export const OPS_CONFIG_DEFAULTS = Object.freeze({
  maintenance: Object.freeze({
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
  }),
  version: Object.freeze({
    latestVersion: '',
    minVersion: '',
    message: '发现新版本，建议保存进度后刷新页面获取最新内容。',
    forceRefresh: false,
  }),
  sponsor: Object.freeze({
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
  }),
  feature_flags: Object.freeze({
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
  }),
  registration: Object.freeze({
    mode: 'invite',
    closed: false,
    notice: '',
  }),
  world_director: Object.freeze({
    weatherId: null,
    weatherLocked: false,
    timeHours: null,
    timePaused: false,
    cycleDurationSec: null,
    otherworldMode: 'auto',
    pulseOverride: null,
    holidayPreset: null,
  }),
  economy: Object.freeze({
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
  }),
  firework_show: DEFAULT_FIREWORK_RUNTIME,
});

export const DEFAULT_AD_SLOTS = Object.freeze([
  Object.freeze({ id: 'mixc_west_led', name: '万象城西侧主LED', district: '河东万象城', locationDesc: '华润万象城西立面主大屏', slotType: 'atlas_rect', widthM: 26.2, heightM: 7.4, defaultTitle: '柳州万象城潮流季', meta: { atlas: 'MixCSignageAtlas', rect: [0, 0, 1408, 400] } }),
  Object.freeze({ id: 'mixc_ne_led', name: '万象城东北LED', district: '河东万象城', locationDesc: '华润万象城东北角立面LED', slotType: 'atlas_rect', widthM: 21.2, heightM: 8.8, defaultTitle: '龙城好物市集', meta: { atlas: 'MixCSignageAtlas', rect: [0, 400, 1408, 600] } }),
  Object.freeze({ id: 'mixc_east_posters', name: '万象城东侧巨幅海报', district: '河东万象城', locationDesc: '华润万象城东侧巨幅外墙灯箱', slotType: 'atlas_rect', widthM: 31.8, heightM: 10.0, defaultTitle: '网上柳州城市品牌联名', meta: { atlas: 'MixCSignageAtlas', rect: [1408, 256, 640, 384] } }),
  Object.freeze({ id: 'bus_shelter_global', name: '全城公交候车亭灯箱', district: '全城道路', locationDesc: '全城共享公交候车亭双面灯箱', slotType: 'shared_material', widthM: 1.36, heightM: 1.98, defaultTitle: '百里柳江文明出行', meta: { material: 'mat_anime_bus_lightbox_v1' } }),
  Object.freeze({ id: 'monorail_station_0', name: '云轨1号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 1 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 1 号站欢迎您', meta: { stationIndex: 0 } }),
  Object.freeze({ id: 'monorail_station_1', name: '云轨2号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 2 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 2 号站欢迎您', meta: { stationIndex: 1 } }),
  Object.freeze({ id: 'monorail_station_2', name: '云轨3号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 3 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 3 号站欢迎您', meta: { stationIndex: 2 } }),
  Object.freeze({ id: 'monorail_station_3', name: '云轨4号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 4 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 4 号站欢迎您', meta: { stationIndex: 3 } }),
  Object.freeze({ id: 'monorail_station_4', name: '云轨5号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 5 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 5 号站欢迎您', meta: { stationIndex: 4 } }),
  Object.freeze({ id: 'monorail_station_5', name: '云轨6号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 6 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 6 号站欢迎您', meta: { stationIndex: 5 } }),
  Object.freeze({ id: 'monorail_station_6', name: '云轨7号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 7 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 7 号站欢迎您', meta: { stationIndex: 6 } }),
  Object.freeze({ id: 'monorail_station_7', name: '云轨8号站台屏', district: '龙城云轨', locationDesc: '龙城云轨 8 号站台动态信息屏', slotType: 'monorail_station', widthM: 8.0, heightM: 4.0, defaultTitle: '龙城云轨 8 号站欢迎您', meta: { stationIndex: 7 } }),
  Object.freeze({ id: 'river_rush_led', name: '柳江竞速场馆主LED', district: '风情港水上赛道', locationDesc: '男生女生向前冲水上场馆主大屏', slotType: 'venue_led', widthM: 16.0, heightM: 4.0, defaultTitle: '柳江水上竞速嘉年华', meta: { venue: 'river_rush' } }),
  Object.freeze({ id: 'bubugao_south_led', name: '步步高广场南侧大屏', district: '五星/步步高商圈', locationDesc: '步步高广场南侧巨幅裸眼LED屏', slotType: 'overlay_plane', widthM: 24.0, heightM: 11.4, defaultTitle: '步步高商圈潮流发布', meta: { x: -622, y: 24, z: -774.7 } }),
  Object.freeze({ id: 'bubugao_east_led', name: '步步高广场东侧大屏', district: '五星/步步高商圈', locationDesc: '步步高广场东侧立面LED屏', slotType: 'overlay_plane', widthM: 14.5, heightM: 9.8, defaultTitle: '龙城夜生活指南', meta: { landmark: 'bubugao_east' } }),
  Object.freeze({ id: 'wuxing_main_led', name: '五星步行街中心屏', district: '五星步行街', locationDesc: '五星步行街核心商业中心大屏', slotType: 'overlay_plane', widthM: 12.0, heightM: 6.0, defaultTitle: '五星步行街逛吃热榜', meta: { landmark: 'wuxing_main' } }),
]);

export const STARTER_O2O_MERCHANTS = Object.freeze([
  Object.freeze({
    id: 'merchant_binjiang_tongshui',
    name: '滨江糖水铺',
    category: '甜品饮品',
    district: '滨江/东门',
    address: '城中区滨江东路亲水广场旁',
    description: '现熬柳州特色冰渣豆花、木薯羹、玉米糖水，江风夜逛解暑必备。',
    posterUrl: '',
    x: -199,
    y: 0,
    z: 462,
    radius: 14,
    accentColor: '#FF8A3D',
    coupon: Object.freeze({
      id: 'coupon_binjiang_tongshui_01',
      title: '滨江糖水铺满20减5元券',
      subtitle: '适用于冰渣豆花、木薯糖水及全品类甜品',
      discountText: '满20减5元',
      minSpendText: '满 ¥20 可用',
      totalStock: 500,
      perUserLimit: 1,
    }),
  }),
  Object.freeze({
    id: 'merchant_qingyun_luosifen',
    name: '青云老牌螺蛳粉',
    category: '柳州美食',
    district: '青云早市',
    address: '城中区青云民生市场早市主街',
    description: '石螺筒骨熬制红油头汤，脆酸笋配现炸腐竹与脱骨卤鸭脚。',
    posterUrl: '',
    x: -460,
    y: 0,
    z: -320,
    radius: 14,
    accentColor: '#FF5C35',
    coupon: Object.freeze({
      id: 'coupon_qingyun_luosifen_01',
      title: '青云螺蛳粉加料立减6元券',
      subtitle: '堂食加炸蛋/鸭脚/腊肠套餐立减',
      discountText: '立减6元',
      minSpendText: '满 ¥18 可用',
      totalStock: 500,
      perUserLimit: 1,
    }),
  }),
  Object.freeze({
    id: 'merchant_mixc_coffee',
    name: '万象城潮玩咖啡馆',
    category: '咖啡潮玩',
    district: '河东万象城',
    address: '城中区河东万象城西门潮流广场',
    description: '特调洋紫荆冰美式与柳州限定联名盲盒咖啡，打卡即享会员礼遇。',
    posterUrl: '',
    x: 1180,
    y: 0,
    z: -520,
    radius: 16,
    accentColor: '#00B8D9',
    coupon: Object.freeze({
      id: 'coupon_mixc_coffee_01',
      title: '潮玩咖啡第二杯半价券',
      subtitle: '适用于美式、拿铁及洋紫荆季节限定特调',
      discountText: '第二杯半价',
      minSpendText: '任意两杯可用',
      totalStock: 500,
      perUserLimit: 1,
    }),
  }),
]);

export async function hashAdminPassword(password) {
  const pw = typeof password === 'string' ? password : '';
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(pw, salt, 64);
  return { salt, hash: derived.toString('hex') };
}

export async function verifyAdminPassword(password, salt, expectedHashHex) {
  if (typeof password !== 'string' || !salt || !expectedHashHex) return false;
  try {
    const derived = await scryptAsync(password, salt, 64);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getShanghaiDayKey(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const cst = new Date(safeNow + 8 * 60 * 60 * 1000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// =========================================================================
// 全城真实排行榜配置：6 大玩法（7 个内部 board_id）、车辆/摆件身价估值、图鉴目录、东八区 ISO 周历
// =========================================================================
export const LEADERBOARD_BOARD_IDS = Object.freeze([
  'river_rush',
  'speed_trap',
  'fishing_weight',
  'fishing_count',
  'basketball',
  'busking',
  'net_worth',
  'social_generosity',
]);

export const LEADERBOARD_BOARD_CONFIGS = Object.freeze({
  river_rush: Object.freeze({ id: 'river_rush', sortOrder: 'asc', excludeAuthor: false, supportsSubKey: false }),
  speed_trap: Object.freeze({ id: 'speed_trap', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: true }),
  fishing_weight: Object.freeze({ id: 'fishing_weight', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: false }),
  fishing_count: Object.freeze({ id: 'fishing_count', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: false }),
  basketball: Object.freeze({ id: 'basketball', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: false }),
  busking: Object.freeze({ id: 'busking', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: false }),
  net_worth: Object.freeze({ id: 'net_worth', sortOrder: 'desc', excludeAuthor: true, supportsSubKey: false }),
  social_generosity: Object.freeze({ id: 'social_generosity', sortOrder: 'desc', excludeAuthor: false, supportsSubKey: false }),
});

export const SPEED_TRAP_SUBKEY_NAMES = Object.freeze({
  'dongmen-riverside': '东门滨江起点测速门',
  'wenhui-bridge': '文惠双红拱大桥测速门',
  'fengqing-ave': '风情港滨江大道测速门',
  'wenchang-bridge': '文昌大桥测速门',
  'hongguang-bridge': '红光大桥测速门',
  'yaobu-embankment': '窑埠古镇江堤测速门',
});
export const VALID_SPEED_TRAP_SUBKEYS = new Set(Object.keys(SPEED_TRAP_SUBKEY_NAMES));

// 与 src/game/EconomyCatalog.js 1:1 共享的载具售价、非消耗品与总身价 2.0 8 档表
const VEHICLE_PRICES = VEHICLE_BASE_PRICES;
const NON_CONSUMABLE_SHOP_PRICES = CATALOG_NON_CONSUMABLE_PRICES;
const NON_CONSUMABLE_PREFIXES = CATALOG_NON_CONSUMABLE_PREFIXES;
const NET_WORTH_TIERS = NET_WORTH_TIERS_V2;
const MAX_REGULAR_COINS_SANITY = 50000000;

const FISHING_RARITY_TIE = Object.freeze({ boss: 4, rare: 3, curio: 2, common: 1 });

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/**
 * 计算 Asia/Shanghai (UTC+8) 对应的 ISO 周键（周一 00:00 重置）
 * 返回 { weekKey: 'YYYY-Www', weekStartAt: utcMs, weekResetAt: utcMs }
 */
export function getShanghaiWeekInfo(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const cst = new Date(safeNow + SHANGHAI_OFFSET_MS);
  const dow = cst.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const isoDow = dow === 0 ? 7 : dow;
  const mondayCstMs = Date.UTC(
    cst.getUTCFullYear(),
    cst.getUTCMonth(),
    cst.getUTCDate() - (isoDow - 1),
    0,
    0,
    0,
    0
  );
  const thursdayCst = new Date(mondayCstMs + 3 * DAY_MS);
  const isoYear = thursdayCst.getUTCFullYear();
  const jan1CstMs = Date.UTC(isoYear, 0, 1);
  const dayOfYear = Math.floor((thursdayCst.getTime() - jan1CstMs) / DAY_MS) + 1;
  const isoWeek = Math.ceil(dayOfYear / 7);
  const weekKey = `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
  const weekStartAt = mondayCstMs - SHANGHAI_OFFSET_MS;
  const weekResetAt = weekStartAt + WEEK_MS;
  return { weekKey, weekStartAt, weekResetAt };
}

/**
 * 服务端独立核算玩家总身价 2.0（与 src/game/PlayerProgressStore.js + EconomyCatalog.js 1:1 共享公式）
 */
export function computeNetWorthFromProfile(rawProfile) {
  const profile = rawProfile && typeof rawProfile === 'object' ? rawProfile : {};
  const rawCoins = Number(profile.coins);
  const coins = Number.isFinite(rawCoins)
    ? Math.max(0, Math.min(MAX_REGULAR_COINS_SANITY, Math.round(rawCoins)))
    : STARTING_COINS;

  const seenVeh = new Set();
  const unlocked = Array.isArray(profile.unlockedVehicles) && profile.unlockedVehicles.length > 0
    ? profile.unlockedVehicles
    : ['ninebot'];
  for (let i = 0; i < unlocked.length; i++) {
    const rawId = unlocked[i];
    if (typeof rawId !== 'string') continue;
    const vid = rawId.trim();
    if (!vid || REMOVED_PLAYER_VEHICLE_SET.has(vid) || seenVeh.has(vid)) continue;
    seenVeh.add(vid);
  }
  const vehicleCount = seenVeh.size + (seenVeh.has('ninebot') ? 0 : 1);

  const breakdown = computeNetWorthBreakdown(profile, {
    overrideCoins: coins,
    removedVehicleSet: REMOVED_PLAYER_VEHICLE_SET,
    resolveVehiclePrice: (vid) => (Object.hasOwn(VEHICLE_PRICES, vid) ? VEHICLE_PRICES[vid] : 0),
  });
  const { shopEquityValue: _deprecatedShopEquity, ...cleanBreakdown } = breakdown;

  const xp = Number.isFinite(Number(profile.xp)) ? Math.max(0, Math.floor(Number(profile.xp))) : 0;
  const rawLevel = Number.isFinite(Number(profile.level)) ? Math.max(1, Math.floor(Number(profile.level))) : 1;
  const level = Math.max(1 + Math.floor(xp / 200), rawLevel);

  return {
    ...cleanBreakdown,
    level,
    xp,
    vehicleCount,
  };
}

function sanitizeLbMetaText(raw, maxLen = 40) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, maxLen);
}

export function isAuthorAccount(u) {
  if (!u || typeof u !== 'object') return false;
  const key = typeof u.usernameKey === 'string'
    ? u.usernameKey.toLowerCase()
    : (typeof u.username_key === 'string' ? u.username_key.toLowerCase() : '');
  return Boolean(
    u.role === 'author'
    || u.infiniteCoins === true
    || u.infinite_coins === 1
    || AUTHOR_USERNAMES.has(key)
  );
}

export function createDefaultInvites(now = Date.now()) {
  return [
    {
      code: 'LZ2026',
      type: 'group',
      label: '首批内测群通用码',
      maxUses: 500,
      usedCount: 0,
      owner: 'system',
      createdAt: now,
    },
    {
      code: 'LIUZHOU001',
      type: 'vip',
      label: 'VIP 专属码',
      maxUses: 1,
      usedCount: 0,
      owner: 'system',
      createdAt: now,
    },
  ];
}

function parseJsonSafe(raw, fallback = {}) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readLegacyJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    console.warn('[SqliteStore] 读取旧 JSON 文件失败，已跳过:', filePath, err.message);
    return null;
  }
}

function toFiniteNumberOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function mapUserRow(row) {
  if (!row) return null;
  const author = isAuthorAccount(row);
  return {
    id: row.id,
    username: row.username,
    usernameKey: row.username_key,
    role: author ? 'author' : 'resident',
    infiniteCoins: author,
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    residentNo: row.resident_no,
    invitedBy: row.invited_by || '',
    personalInviteCode: row.personal_invite_code || '',
    renameChances: Math.max(0, Number(row.rename_chances) || 0),
    nameModeratedAt: Number(row.name_moderated_at) || 0,
    nameModerationReason: typeof row.name_moderation_reason === 'string' ? row.name_moderation_reason : '',
    mutedUntil: Number(row.muted_until) || 0,
    bannedUntil: Number(row.banned_until) || 0,
    banReason: typeof row.ban_reason === 'string' ? row.ban_reason : '',
    lastLoginAt: Number(row.last_login_at) || 0,
    lastIp: typeof row.last_ip === 'string' ? row.last_ip : '',
    leaderboardBanned: Number(row.leaderboard_banned) === 1,
    usernameFlagged: Number(row.username_flagged) === 1,
    securityQuestion: typeof row.security_question === 'string' ? row.security_question : '',
    securityAnswerSalt: typeof row.security_answer_salt === 'string' ? row.security_answer_salt : '',
    securityAnswerHash: typeof row.security_answer_hash === 'string' ? row.security_answer_hash : '',
    securityUpdatedAt: Number(row.security_updated_at) || 0,
    hasSecurityQuestion: Boolean(
      typeof row.security_question === 'string' && row.security_question.trim()
      && typeof row.security_answer_hash === 'string' && row.security_answer_hash.trim()
    ),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function mapInviteRow(row) {
  if (!row) return null;
  return {
    code: row.code,
    type: row.type,
    label: row.label,
    maxUses: Number(row.max_uses) || 0,
    usedCount: Number(row.used_count) || 0,
    owner: row.owner,
    disabled: Number(row.disabled) === 1,
    expiresAt: Number(row.expires_at) || 0,
    createdAt: Number(row.created_at) || 0,
  };
}

// 兼容旧版保存的原始机台与球桌坐标。读档不修改时间戳、档案版本或实际在线位置。
function savedPosition(row) {
  return venueStreetSave({
    x: toFiniteNumberOrNull(row.x),
    y: toFiniteNumberOrNull(row.y),
    z: toFiniteNumberOrNull(row.z),
    yaw: toFiniteNumberOrNull(row.yaw),
    vehicleId: sanitizeSavedVehicleId(row.vehicle_id),
    mode: sanitizeSavedMode(row.mode, row.vehicle_id),
  });
}

function mapSaveRow(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    ...savedPosition(row),
    state: parseJsonSafe(row.state_json, {}),
    progress: parseJsonSafe(row.progress_json, {}),
    saveRevision: Math.max(1, Number(row.save_revision) || 1),
    updatedAt: Number(row.updated_at) || 0,
  };
}

// 只有最近一次普通保存之后全是钱包变更时，才可用它的实收余额接续未确认的本地写入。
export function getSaveReceipt(save) {
  const revision = save?.saveRevision;
  const write = save?.state?._profileWrite;
  const wallet = save?.state?._walletRevisions;
  const walletFrom = wallet && wallet.to === revision ? wallet.from : null;
  const valid = write && write.revision === (walletFrom ?? revision) && Number.isSafeInteger(write.coins);
  return {
    revision, walletFrom,
    writeId: valid ? write.id : '',
    writeRevision: valid ? write.revision : null,
    writtenCoins: valid ? write.coins : null,
  };
}

function extractRealtimeFromSaveRow(saveRow) {
  if (!saveRow) return null;
  const pose = savedPosition(saveRow);
  if (pose.x === null || pose.z === null) return null;
  return {
    ...pose,
    y: pose.y ?? 0,
    yaw: pose.yaw ?? 0,
    state: parseJsonSafe(saveRow.state_json, {}),
    updatedAt: Number(saveRow.updated_at) || 0,
  };
}

export function createSqliteStore({ dataDir = DEFAULT_DATA_DIR } = {}) {
  const dir = path.resolve(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'liuzhou.db');

  const db = new DatabaseSync(dbPath);
  let closed = false;
  let txDepth = 0;

  // 核心并发与耐久 PRAGMA
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA wal_autocheckpoint = 2000;
    PRAGMA journal_size_limit = 67108864;
  `);

  const journalRow = db.prepare('PRAGMA journal_mode').get();
  const journalMode = journalRow && typeof journalRow.journal_mode === 'string'
    ? journalRow.journal_mode.toLowerCase()
    : 'wal';

  // 表结构初始化
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'resident',
      infinite_coins INTEGER NOT NULL DEFAULT 0,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      resident_no TEXT NOT NULL UNIQUE,
      invited_by TEXT NOT NULL DEFAULT '',
      personal_invite_code TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_resident_no ON users(resident_no);
    CREATE INDEX IF NOT EXISTS idx_users_updated_at ON users(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at);
    CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by);

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      username_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'referral',
      label TEXT NOT NULL DEFAULT '',
      max_uses INTEGER NOT NULL DEFAULT 3,
      used_count INTEGER NOT NULL DEFAULT 0,
      owner TEXT NOT NULL DEFAULT 'system',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invites_owner ON invites(owner);

    CREATE TABLE IF NOT EXISTS player_saves (
      user_id TEXT PRIMARY KEY,
      x REAL,
      y REAL,
      z REAL,
      yaw REAL,
      vehicle_id TEXT,
      mode TEXT NOT NULL DEFAULT 'foot',
      state_json TEXT NOT NULL DEFAULT '{}',
      progress_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS player_id_photos (
      user_id TEXT PRIMARY KEY,
      photo_data_url TEXT NOT NULL DEFAULT '',
      photo_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS friendships (
      user_a TEXT NOT NULL,
      user_b TEXT NOT NULL,
      status TEXT NOT NULL,
      requester_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_a, user_b)
    );
    CREATE INDEX IF NOT EXISTS idx_friendships_user_a ON friendships(user_a, status);
    CREATE INDEX IF NOT EXISTS idx_friendships_user_b ON friendships(user_b, status);

    CREATE TABLE IF NOT EXISTS direct_messages (
      id TEXT PRIMARY KEY,
      from_id TEXT NOT NULL,
      from_nick TEXT NOT NULL,
      to_id TEXT NOT NULL,
      text TEXT NOT NULL,
      read_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dm_pair_created ON direct_messages(from_id, to_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dm_to_unread ON direct_messages(to_id, read_at);

    CREATE TABLE IF NOT EXISTS citizen_meta (
      user_id TEXT PRIMARY KEY,
      bio TEXT NOT NULL DEFAULT '',
      home_school TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '柳州新市民',
      lease_signed INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leaderboard_entries (
      board_id TEXT NOT NULL,
      sub_key TEXT NOT NULL DEFAULT '',
      period_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      score REAL NOT NULL,
      tie_breaker REAL NOT NULL DEFAULT 0,
      meta_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (board_id, sub_key, period_key, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_lb_desc
      ON leaderboard_entries(board_id, sub_key, period_key, score DESC, tie_breaker DESC, updated_at ASC, user_id ASC);
    CREATE INDEX IF NOT EXISTS idx_lb_asc
      ON leaderboard_entries(board_id, sub_key, period_key, score ASC, tie_breaker DESC, updated_at ASC, user_id ASC);
    CREATE INDEX IF NOT EXISTS idx_lb_user
      ON leaderboard_entries(user_id, board_id, period_key);

    CREATE TABLE IF NOT EXISTS leaderboard_weekly_baselines (
      board_id TEXT NOT NULL,
      period_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      baseline_value REAL NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (board_id, period_key, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // 无损升级旧版 users / player_saves / invites 表：补充治理、封禁、存档版本、邀请码控制字段
  function migrateUserModerationColumns() {
    const ensureColumns = (tableName, specs) => {
      const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
      const existing = new Set(cols.map((c) => String(c.name || '').toLowerCase()));
      for (const [colName, colDef] of specs) {
        if (!existing.has(colName)) {
          db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef}`);
        }
      }
    };

    ensureColumns('users', [
      ['rename_chances', 'INTEGER NOT NULL DEFAULT 0'],
      ['name_moderated_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['name_moderation_reason', "TEXT NOT NULL DEFAULT ''"],
      ['muted_until', 'INTEGER NOT NULL DEFAULT 0'],
      ['username_flagged', 'INTEGER NOT NULL DEFAULT 0'],
      ['banned_until', 'INTEGER NOT NULL DEFAULT 0'],
      ['ban_reason', "TEXT NOT NULL DEFAULT ''"],
      ['last_login_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['last_ip', "TEXT NOT NULL DEFAULT ''"],
      ['leaderboard_banned', 'INTEGER NOT NULL DEFAULT 0'],
      ['security_question', "TEXT NOT NULL DEFAULT ''"],
      ['security_answer_salt', "TEXT NOT NULL DEFAULT ''"],
      ['security_answer_hash', "TEXT NOT NULL DEFAULT ''"],
      ['security_updated_at', 'INTEGER NOT NULL DEFAULT 0'],
    ]);

    ensureColumns('player_saves', [
      ['save_revision', 'INTEGER NOT NULL DEFAULT 1'],
      ['nickname', "TEXT NOT NULL DEFAULT ''"],
      ['gender', "TEXT NOT NULL DEFAULT 'male'"],
      ['title', "TEXT NOT NULL DEFAULT ''"],
      ['bio', "TEXT NOT NULL DEFAULT ''"],
      ['home_school', "TEXT NOT NULL DEFAULT ''"],
      ['lease_signed', 'INTEGER NOT NULL DEFAULT 0'],
      ['coins', `INTEGER NOT NULL DEFAULT ${STARTING_COINS}`],
      ['level', 'INTEGER NOT NULL DEFAULT 1'],
      ['xp', 'INTEGER NOT NULL DEFAULT 0'],
      ['avatar_look_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['has_id_photo', 'INTEGER NOT NULL DEFAULT 0'],
    ]);

    ensureColumns('player_id_photos', [
      ['photo_bytes', 'INTEGER NOT NULL DEFAULT 0'],
    ]);

    ensureColumns('invites', [
      ['disabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['expires_at', 'INTEGER NOT NULL DEFAULT 0'],
    ]);
  }
  migrateUserModerationColumns();

  // =========================================================================
  // 运营与 GM 运维后台全套表结构（幂等建表，零外部依赖）
  // =========================================================================
  db.exec(`
    -- 1. Admin RBAC & Audit
    CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'gm_support',
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0,
      last_ip TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_admin_users_role ON admin_users(role);

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin_id ON admin_sessions(admin_id);
    CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id TEXT NOT NULL DEFAULT '',
      admin_username TEXT NOT NULL DEFAULT '',
      admin_role TEXT NOT NULL DEFAULT '',
      module TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT '',
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      before_json TEXT NOT NULL DEFAULT '',
      after_json TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_created_at ON admin_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_admin_audit_module ON admin_audit_logs(module, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_admin_audit_username ON admin_audit_logs(admin_username, created_at DESC);

    -- 1b. 地图地名标注（管理员新增/编辑/删除，游戏内 M 大地图实时同步）
    CREATE TABLE IF NOT EXISTS map_annotations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'residential',
      x REAL NOT NULL,
      z REAL NOT NULL,
      district TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 580,
      visible INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'admin',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_map_annotations_category ON map_annotations(category, visible);
    CREATE INDEX IF NOT EXISTS idx_map_annotations_name ON map_annotations(name);

    -- 2. Ops Config, Announcements & System Mail
    CREATE TABLE IF NOT EXISTS ops_config (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'popup',
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      badge TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0,
      show_mode TEXT NOT NULL DEFAULT 'once',
      active INTEGER NOT NULL DEFAULT 1,
      starts_at INTEGER NOT NULL DEFAULT 0,
      ends_at INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_active_type
      ON announcements(type, active, pinned DESC, priority DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS system_mails (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'all',
      target_user_ids_json TEXT NOT NULL DEFAULT '[]',
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL DEFAULT '{}',
      sender_name TEXT NOT NULL DEFAULT '网上柳州运营团队',
      expires_at INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_system_mails_created_at ON system_mails(created_at DESC);

    CREATE TABLE IF NOT EXISTS mail_claims (
      mail_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at INTEGER NOT NULL DEFAULT 0,
      claimed_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (mail_id, user_id),
      FOREIGN KEY (mail_id) REFERENCES system_mails(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_mail_claims_user ON mail_claims(user_id);

    -- 3. Player Save Snapshots
    CREATE TABLE IF NOT EXISTS player_save_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      save_revision INTEGER NOT NULL DEFAULT 1,
      reason TEXT NOT NULL DEFAULT '',
      operator TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL DEFAULT '{}',
      progress_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_save_snapshots_user_created
      ON player_save_snapshots(user_id, created_at DESC);

    -- 4. Moderation Words, Logs & Reports
    CREATE TABLE IF NOT EXISTS moderation_words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL DEFAULT 'block',
      category TEXT NOT NULL DEFAULT 'general',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_moderation_words_enabled ON moderation_words(enabled, mode);

    CREATE TABLE IF NOT EXISTS moderation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene TEXT NOT NULL DEFAULT 'chat',
      user_id TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      nick TEXT NOT NULL DEFAULT '',
      original_text TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'block',
      reason TEXT NOT NULL DEFAULT '',
      matched_terms TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'local',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_moderation_logs_created ON moderation_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_moderation_logs_user ON moderation_logs(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS moderation_cache (
      cache_key TEXT PRIMARY KEY,
      verdict_json TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_moderation_cache_expires ON moderation_cache(expires_at);

    CREATE TABLE IF NOT EXISTS player_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_user_id TEXT NOT NULL DEFAULT '',
      reporter_nick TEXT NOT NULL DEFAULT '',
      target_user_id TEXT NOT NULL DEFAULT '',
      target_nick TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'chat',
      reason TEXT NOT NULL DEFAULT '',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'open',
      resolution_note TEXT NOT NULL DEFAULT '',
      handled_by TEXT NOT NULL DEFAULT '',
      handled_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_player_reports_status_created
      ON player_reports(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_player_reports_target
      ON player_reports(target_user_id, created_at DESC);

    -- 5. Metrics, Retention & Client Error Telemetry
    CREATE TABLE IF NOT EXISTS daily_metrics_snapshots (
      day_key TEXT PRIMARY KEY,
      pcu INTEGER NOT NULL DEFAULT 0,
      new_users INTEGER NOT NULL DEFAULT 0,
      dau INTEGER NOT NULL DEFAULT 0,
      total_users INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_daily_activity (
      day_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (day_key, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_daily_activity_user ON user_daily_activity(user_id, day_key);

    CREATE TABLE IF NOT EXISTS client_error_logs (
      signature TEXT PRIMARY KEY,
      message TEXT NOT NULL DEFAULT '',
      stack TEXT NOT NULL DEFAULT '',
      build_version TEXT NOT NULL DEFAULT '',
      sample_context_json TEXT NOT NULL DEFAULT '{}',
      count INTEGER NOT NULL DEFAULT 1,
      affected_users_json TEXT NOT NULL DEFAULT '[]',
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_client_errors_resolved_last
      ON client_error_logs(resolved, last_seen_at DESC);

    -- 6. Dynamic Treasures & Leaderboard Governance
    CREATE TABLE IF NOT EXISTS dynamic_treasures (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      district TEXT NOT NULL DEFAULT '',
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      z REAL NOT NULL DEFAULT 0,
      coins INTEGER NOT NULL DEFAULT 100,
      active INTEGER NOT NULL DEFAULT 1,
      starts_at INTEGER NOT NULL DEFAULT 0,
      ends_at INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dynamic_treasures_active ON dynamic_treasures(active, starts_at, ends_at);

    CREATE TABLE IF NOT EXISTS leaderboard_exclusions (
      board_id TEXT NOT NULL,
      sub_key TEXT NOT NULL DEFAULT '',
      period_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      excluded_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (board_id, sub_key, period_key, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_lb_exclusions_user ON leaderboard_exclusions(user_id, board_id);

    CREATE TABLE IF NOT EXISTS leaderboard_seasons (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      sub_key TEXT NOT NULL DEFAULT '',
      period_key TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      top_entries_json TEXT NOT NULL DEFAULT '[]',
      reward_rules_json TEXT NOT NULL DEFAULT '[]',
      settled_by TEXT NOT NULL DEFAULT '',
      settled_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lb_seasons_settled ON leaderboard_seasons(settled_at DESC);

    -- 游戏进程中断后可从未结算记录退回每位真人实际交付的锅底。
    CREATE TABLE IF NOT EXISTS bar_dice_rounds (
      id TEXT PRIMARY KEY,
      table_id TEXT NOT NULL,
      wager INTEGER NOT NULL CHECK (wager IN (100, 500)),
      players_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'settled', 'refunded')),
      winner_id TEXT,
      created_at INTEGER NOT NULL,
      closed_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bar_dice_open ON bar_dice_rounds(table_id) WHERE status = 'open';

    -- 7. O2O Ad Slots, Campaigns, Merchants, Coupons & Analytics
    CREATE TABLE IF NOT EXISTS ad_slots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      district TEXT NOT NULL DEFAULT '',
      location_desc TEXT NOT NULL DEFAULT '',
      slot_type TEXT NOT NULL DEFAULT 'overlay_plane',
      width_m REAL NOT NULL DEFAULT 8,
      height_m REAL NOT NULL DEFAULT 4,
      default_title TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      meta_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS ad_campaigns (
      id TEXT PRIMARY KEY,
      slot_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      media_type TEXT NOT NULL DEFAULT 'image',
      media_url TEXT NOT NULL DEFAULT '',
      poster_url TEXT NOT NULL DEFAULT '',
      headline TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      accent_color TEXT NOT NULL DEFAULT '#FF5C35',
      merchant_id TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      starts_at INTEGER NOT NULL DEFAULT 0,
      ends_at INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (slot_id) REFERENCES ad_slots(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ad_campaigns_slot_active
      ON ad_campaigns(slot_id, active, priority DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS o2o_merchants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      district TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      poster_url TEXT NOT NULL DEFAULT '',
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      z REAL NOT NULL DEFAULT 0,
      radius REAL NOT NULL DEFAULT 14,
      accent_color TEXT NOT NULL DEFAULT '#FF5C35',
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_o2o_merchants_active ON o2o_merchants(active, district);

    CREATE TABLE IF NOT EXISTS o2o_coupons (
      id TEXT PRIMARY KEY,
      merchant_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      discount_text TEXT NOT NULL DEFAULT '',
      min_spend_text TEXT NOT NULL DEFAULT '',
      coin_cost INTEGER NOT NULL DEFAULT 0,
      min_active_min INTEGER NOT NULL DEFAULT 0,
      total_stock INTEGER NOT NULL DEFAULT 100,
      claimed_count INTEGER NOT NULL DEFAULT 0,
      redeemed_count INTEGER NOT NULL DEFAULT 0,
      per_user_limit INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (merchant_id) REFERENCES o2o_merchants(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_o2o_coupons_merchant ON o2o_coupons(merchant_id, active);

    CREATE TABLE IF NOT EXISTS player_firework_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_nick TEXT NOT NULL DEFAULT '',
      package_id TEXT NOT NULL,
      text_content TEXT NOT NULL DEFAULT '',
      totem TEXT NOT NULL DEFAULT '',
      anchor_id TEXT NOT NULL DEFAULT 'fengqing_river',
      color TEXT NOT NULL DEFAULT '#ccf73a',
      accent_color TEXT NOT NULL DEFAULT '#ff3698',
      cost INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued',
      scheduled_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      stopped_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_player_fw_orders_created ON player_firework_orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_player_fw_orders_status ON player_firework_orders(status, scheduled_at);

    CREATE TABLE IF NOT EXISTS player_screen_bookings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_nick TEXT NOT NULL DEFAULT '',
      package_id TEXT NOT NULL,
      slot_ids_json TEXT NOT NULL DEFAULT '[]',
      headline TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      theme_id TEXT NOT NULL DEFAULT 'lime_pop',
      accent_color TEXT NOT NULL DEFAULT '#ccf73a',
      cost INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      stopped_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_player_screen_bookings_active ON player_screen_bookings(status, starts_at, ends_at);

    CREATE TABLE IF NOT EXISTS unique_plates (
      id TEXT PRIMARY KEY,
      plate_text TEXT NOT NULL UNIQUE,
      style TEXT NOT NULL DEFAULT 'gold',
      tier TEXT NOT NULL DEFAULT '顶级靓号',
      start_price INTEGER NOT NULL DEFAULT 8888,
      min_increment INTEGER NOT NULL DEFAULT 500,
      current_bid INTEGER NOT NULL DEFAULT 0,
      highest_bidder_id TEXT NOT NULL DEFAULT '',
      highest_bidder_nick TEXT NOT NULL DEFAULT '',
      owner_user_id TEXT NOT NULL DEFAULT '',
      owner_nick TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      ends_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_unique_plates_status ON unique_plates(status, ends_at);

    CREATE TABLE IF NOT EXISTS plate_bids (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_nick TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL,
      refunded INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (plate_id) REFERENCES unique_plates(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_plate_bids_plate ON plate_bids(plate_id, amount DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS property_guestbooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_user_id TEXT NOT NULL,
      property_id TEXT NOT NULL,
      visitor_user_id TEXT NOT NULL,
      visitor_nick TEXT NOT NULL DEFAULT '',
      liked INTEGER NOT NULL DEFAULT 1,
      message TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prop_guestbooks_owner ON property_guestbooks(owner_user_id, property_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS economy_anomaly_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      resident_no TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'net_worth_spike',
      prev_net_worth INTEGER NOT NULL DEFAULT 0,
      incoming_net_worth INTEGER NOT NULL DEFAULT 0,
      delta_net_worth INTEGER NOT NULL DEFAULT 0,
      max_allowed INTEGER NOT NULL DEFAULT 0,
      elapsed_sec REAL NOT NULL DEFAULT 0,
      details_json TEXT NOT NULL DEFAULT '{}',
      ip TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_econ_anomaly_user ON economy_anomaly_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_econ_anomaly_created ON economy_anomaly_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS o2o_coupon_claims (
      code TEXT PRIMARY KEY,
      coupon_id TEXT NOT NULL,
      merchant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'claimed',
      claimed_at INTEGER NOT NULL,
      redeemed_at INTEGER NOT NULL DEFAULT 0,
      redeemed_by TEXT NOT NULL DEFAULT '',
      request_id TEXT,
      FOREIGN KEY (coupon_id) REFERENCES o2o_coupons(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_o2o_claims_user ON o2o_coupon_claims(user_id, claimed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_o2o_claims_coupon_user ON o2o_coupon_claims(coupon_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_o2o_coupon_claims_claimed_at ON o2o_coupon_claims(claimed_at);

    CREATE TABLE IF NOT EXISTS o2o_analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      district TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      dwell_ms INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_o2o_analytics_type_target_created
      ON o2o_analytics_events(event_type, target_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_o2o_analytics_created
      ON o2o_analytics_events(created_at DESC);

    CREATE TABLE IF NOT EXISTS firework_shows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      schedule_mode TEXT NOT NULL DEFAULT 'once',
      start_at INTEGER NOT NULL DEFAULT 0,
      daily_time TEXT NOT NULL DEFAULT '21:00',
      weekdays_json TEXT NOT NULL DEFAULT '[]',
      duration_sec INTEGER NOT NULL DEFAULT 600,
      script_json TEXT NOT NULL,
      is_active_slot INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_firework_shows_active
      ON firework_shows(is_active_slot DESC, updated_at DESC);
  `);

  function migrateEconomyV2Columns() {
    const cols = db.prepare('PRAGMA table_info(o2o_coupons)').all();
    const existing = new Set(cols.map((c) => String(c.name || '').toLowerCase()));
    if (!existing.has('coin_cost')) {
      db.exec('ALTER TABLE o2o_coupons ADD COLUMN coin_cost INTEGER NOT NULL DEFAULT 0');
    }
    if (!existing.has('min_active_min')) {
      db.exec('ALTER TABLE o2o_coupons ADD COLUMN min_active_min INTEGER NOT NULL DEFAULT 0');
    }
    const claims = db.prepare('PRAGMA table_info(o2o_coupon_claims)').all();
    if (!claims.some((column) => column.name === 'request_id')) {
      db.exec('ALTER TABLE o2o_coupon_claims ADD COLUMN request_id TEXT');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_o2o_claim_request ON o2o_coupon_claims(user_id, request_id) WHERE request_id IS NOT NULL');
  }
  migrateEconomyV2Columns();

  function assertOpen() {
    if (closed) {
      throw new Error('SqliteStore is already closed');
    }
  }

  function runInTransaction(fn) {
    assertOpen();
    const isOuter = txDepth === 0;
    if (isOuter) {
      db.exec('BEGIN IMMEDIATE');
    } else {
      db.exec(`SAVEPOINT sp_${txDepth}`);
    }
    txDepth++;
    try {
      const result = fn();
      txDepth--;
      if (isOuter) {
        db.exec('COMMIT');
      } else {
        db.exec(`RELEASE SAVEPOINT sp_${txDepth}`);
      }
      return result;
    } catch (err) {
      txDepth--;
      try {
        if (isOuter) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO SAVEPOINT sp_${txDepth}`);
          db.exec(`RELEASE SAVEPOINT sp_${txDepth}`);
        }
      } catch {
        // ignore rollback cleanup errors
      }
      throw err;
    }
  }

  // 预编译语句
  const stmtGetMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const stmtSetMeta = db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const stmtCountUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users');
  const stmtCountInvites = db.prepare('SELECT COUNT(*) AS cnt FROM invites');
  const stmtCountActiveSessions = db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at > ?');
  const stmtCountSaves = db.prepare('SELECT COUNT(*) AS cnt FROM player_saves');

  const stmtGetUserById = db.prepare('SELECT * FROM users WHERE id = ?');
  const stmtGetUserByUsernameKey = db.prepare('SELECT * FROM users WHERE username_key = ?');
  const stmtGetUserByResidentNo = db.prepare('SELECT * FROM users WHERE resident_no = ?');
  const stmtInsertUser = db.prepare(`
    INSERT INTO users (
      id, username, username_key, role, infinite_coins,
      password_salt, password_hash, resident_no, invited_by,
      personal_invite_code, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateUserMeta = db.prepare(`
    UPDATE users SET role = ?, infinite_coins = ?, updated_at = ? WHERE id = ?
  `);
  const stmtConsumeRenameChance = db.prepare(`
    UPDATE users
    SET rename_chances = CASE WHEN rename_chances > 0 THEN rename_chances - 1 ELSE 0 END,
        name_moderation_reason = '',
        updated_at = ?
    WHERE id = ? AND rename_chances > 0
  `);
  const stmtMarkNameModerated = db.prepare(`
    UPDATE users
    SET rename_chances = CASE WHEN ? > rename_chances THEN ? ELSE rename_chances END,
        name_moderated_at = ?,
        name_moderation_reason = ?,
        username_flagged = CASE WHEN ? = 1 THEN 1 ELSE username_flagged END,
        updated_at = ?
    WHERE id = ?
  `);
  const stmtSetUserMute = db.prepare(`
    UPDATE users SET muted_until = ?, updated_at = ? WHERE id = ?
  `);
  const stmtSetUserPassword = db.prepare(`
    UPDATE users SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?
  `);
  const stmtSetUserSecurityQuestion = db.prepare(`
    UPDATE users
    SET security_question = ?, security_answer_salt = ?, security_answer_hash = ?, security_updated_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtGetModerationCache = db.prepare(`
    SELECT verdict_json, expires_at FROM moderation_cache WHERE cache_key = ?
  `);
  const stmtUpsertModerationCache = db.prepare(`
    INSERT INTO moderation_cache (cache_key, verdict_json, expires_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      verdict_json = excluded.verdict_json,
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
  `);
  const stmtDeleteModerationCacheKey = db.prepare(`
    DELETE FROM moderation_cache WHERE cache_key = ?
  `);
  const stmtPruneExpiredModerationCache = db.prepare(`
    DELETE FROM moderation_cache WHERE expires_at <= ?
  `);
  const stmtCountModerationCache = db.prepare(`
    SELECT COUNT(*) AS cnt FROM moderation_cache
  `);
  const stmtPruneOldestModerationCache = db.prepare(`
    DELETE FROM moderation_cache
    WHERE cache_key IN (
      SELECT cache_key FROM moderation_cache ORDER BY updated_at ASC LIMIT ?
    )
  `);
  const stmtListAllUsersForModeration = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.username_key,
      u.resident_no,
      u.role,
      u.rename_chances,
      u.name_moderated_at,
      u.username_flagged,
      u.muted_until,
      COALESCE(NULLIF(p.nickname, ''), json_extract(p.progress_json, '$.name'), '') AS p_nickname,
      COALESCE(NULLIF(p.bio, ''), json_extract(p.progress_json, '$.life.bio'), '') AS p_bio,
      COALESCE(NULLIF(p.home_school, ''), json_extract(p.progress_json, '$.life.homeSchool'), '') AS p_home_school,
      COALESCE(NULLIF(p.title, ''), json_extract(p.progress_json, '$.life.title'), '') AS p_title,
      cm.bio,
      cm.home_school,
      cm.title
    FROM users u
    LEFT JOIN player_saves p ON p.user_id = u.id
    LEFT JOIN citizen_meta cm ON cm.user_id = u.id
    ORDER BY u.created_at ASC
  `);

  const stmtGetInvite = db.prepare('SELECT * FROM invites WHERE code = ?');
  const stmtInsertInvite = db.prepare(`
    INSERT OR IGNORE INTO invites (code, type, label, max_uses, used_count, owner, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtIncrementInviteUsed = db.prepare(`
    UPDATE invites SET used_count = used_count + 1
    WHERE code = ?
      AND disabled = 0
      AND (expires_at = 0 OR expires_at > ?)
      AND used_count < max_uses
  `);

  const stmtInsertSession = db.prepare(`
    INSERT OR REPLACE INTO sessions (token, user_id, username_key, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const stmtDeleteSession = db.prepare('DELETE FROM sessions WHERE token = ?');
  const stmtDeleteSessionsByUser = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const stmtPruneExpiredSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const stmtPruneExpiredAdminSessions = db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?');
  const stmtGetSessionAuthLight = db.prepare(`
    SELECT
      s.token AS s_token,
      s.user_id AS s_user_id,
      s.username_key AS s_username_key,
      s.created_at AS s_created_at,
      s.expires_at AS s_expires_at,
      u.id AS u_id,
      u.username AS u_username,
      u.username_key AS u_username_key,
      u.role AS u_role,
      u.infinite_coins AS u_infinite_coins,
      u.resident_no AS u_resident_no,
      u.invited_by AS u_invited_by,
      u.personal_invite_code AS u_personal_invite_code,
      u.rename_chances AS u_rename_chances,
      u.name_moderated_at AS u_name_moderated_at,
      u.name_moderation_reason AS u_name_moderation_reason,
      u.muted_until AS u_muted_until,
      u.banned_until AS u_banned_until,
      u.ban_reason AS u_ban_reason,
      u.last_login_at AS u_last_login_at,
      u.last_ip AS u_last_ip,
      u.leaderboard_banned AS u_leaderboard_banned,
      u.username_flagged AS u_username_flagged,
      u.security_question AS u_security_question,
      u.security_answer_hash AS u_security_answer_hash,
      u.security_updated_at AS u_security_updated_at,
      u.created_at AS u_created_at,
      u.updated_at AS u_updated_at,
      p.save_revision AS p_save_revision,
      p.nickname AS p_name,
      p.title AS p_walk_title,
      p.gender AS p_gender,
      p.avatar_look_json AS p_avatar_look_json
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN player_saves p ON p.user_id = u.id
    WHERE s.token = ?
  `);

  const stmtGetSessionJoined = db.prepare(`
    SELECT
      s.token AS s_token,
      s.user_id AS s_user_id,
      s.username_key AS s_username_key,
      s.created_at AS s_created_at,
      s.expires_at AS s_expires_at,
      u.id AS u_id,
      u.username AS u_username,
      u.username_key AS u_username_key,
      u.role AS u_role,
      u.infinite_coins AS u_infinite_coins,
      u.password_salt AS u_password_salt,
      u.password_hash AS u_password_hash,
      u.resident_no AS u_resident_no,
      u.invited_by AS u_invited_by,
      u.personal_invite_code AS u_personal_invite_code,
      u.rename_chances AS u_rename_chances,
      u.name_moderated_at AS u_name_moderated_at,
      u.name_moderation_reason AS u_name_moderation_reason,
      u.muted_until AS u_muted_until,
      u.banned_until AS u_banned_until,
      u.ban_reason AS u_ban_reason,
      u.last_login_at AS u_last_login_at,
      u.last_ip AS u_last_ip,
      u.leaderboard_banned AS u_leaderboard_banned,
      u.username_flagged AS u_username_flagged,
      u.security_question AS u_security_question,
      u.security_answer_hash AS u_security_answer_hash,
      u.security_updated_at AS u_security_updated_at,
      u.created_at AS u_created_at,
      u.updated_at AS u_updated_at,
      p.x AS p_x,
      p.y AS p_y,
      p.z AS p_z,
      p.yaw AS p_yaw,
      p.vehicle_id AS p_vehicle_id,
      p.mode AS p_mode,
      p.state_json AS p_state_json,
      p.progress_json AS p_progress_json,
      p.save_revision AS p_save_revision,
      p.updated_at AS p_updated_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN player_saves p ON p.user_id = u.id
    WHERE s.token = ?
  `);

  const stmtGetSave = db.prepare('SELECT * FROM player_saves WHERE user_id = ?');
  const stmtGetWallet = db.prepare('SELECT nickname, coins, save_revision AS saveRevision FROM player_saves WHERE user_id = ?');
  const stmtGetRealtimeState = db.prepare(`
    SELECT user_id, x, y, z, yaw, vehicle_id, mode, state_json, updated_at
    FROM player_saves
    WHERE user_id = ?
  `);
  const stmtGetPlayerPhoto = db.prepare(`
    SELECT photo_data_url, photo_bytes, updated_at
    FROM player_id_photos
    WHERE user_id = ?
  `);
  const stmtGetPlayerPhotoMeta = db.prepare(`
    SELECT photo_bytes, updated_at
    FROM player_id_photos
    WHERE user_id = ?
  `);
  const stmtUpsertPlayerPhoto = db.prepare(`
    INSERT INTO player_id_photos (user_id, photo_data_url, photo_bytes, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      photo_data_url = excluded.photo_data_url,
      photo_bytes = excluded.photo_bytes,
      updated_at = excluded.updated_at
  `);
  const stmtUpsertSaveFull = db.prepare(`
    INSERT INTO player_saves (
      user_id, x, y, z, yaw, vehicle_id, mode, state_json, progress_json,
      nickname, gender, title, bio, home_school, lease_signed, coins, level, xp, avatar_look_json, has_id_photo,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      x = excluded.x,
      y = excluded.y,
      z = excluded.z,
      yaw = excluded.yaw,
      vehicle_id = excluded.vehicle_id,
      mode = excluded.mode,
      state_json = excluded.state_json,
      progress_json = excluded.progress_json,
      nickname = excluded.nickname,
      gender = excluded.gender,
      title = excluded.title,
      bio = excluded.bio,
      home_school = excluded.home_school,
      lease_signed = excluded.lease_signed,
      coins = excluded.coins,
      level = excluded.level,
      xp = excluded.xp,
      avatar_look_json = excluded.avatar_look_json,
      has_id_photo = excluded.has_id_photo,
      updated_at = excluded.updated_at
  `);
  const stmtUpsertSaveWithRevision = db.prepare(`
    INSERT INTO player_saves (
      user_id, x, y, z, yaw, vehicle_id, mode, state_json, progress_json,
      nickname, gender, title, bio, home_school, lease_signed, coins, level, xp, avatar_look_json, has_id_photo,
      save_revision, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      x = excluded.x,
      y = excluded.y,
      z = excluded.z,
      yaw = excluded.yaw,
      vehicle_id = excluded.vehicle_id,
      mode = excluded.mode,
      state_json = excluded.state_json,
      progress_json = excluded.progress_json,
      nickname = excluded.nickname,
      gender = excluded.gender,
      title = excluded.title,
      bio = excluded.bio,
      home_school = excluded.home_school,
      lease_signed = excluded.lease_signed,
      coins = excluded.coins,
      level = excluded.level,
      xp = excluded.xp,
      avatar_look_json = excluded.avatar_look_json,
      has_id_photo = excluded.has_id_photo,
      save_revision = excluded.save_revision,
      updated_at = excluded.updated_at
  `);

  function extractProfileScalarsAndStripPhoto(profile, { hasExistingPhoto = false } = {}) {
    const src = profile && typeof profile === 'object' ? profile : {};
    const rawPhoto = typeof src?.idCard?.photoDataUrl === 'string' ? src.idCard.photoDataUrl : '';
    const hasPhoto = rawPhoto.length > 0 || Boolean(hasExistingPhoto);
    const stripped = { ...src };
    if (src.idCard && typeof src.idCard === 'object') {
      const nextIdCard = { ...src.idCard, photoDataUrl: '' };
      if (hasPhoto) {
        nextIdCard.photoStored = true;
      } else {
        delete nextIdCard.photoStored;
      }
      stripped.idCard = nextIdCard;
    }
    const nickname = typeof src.name === 'string' ? src.name.trim().slice(0, 32) : '';
    const gender = src.gender === 'female' ? 'female' : 'male';
    const life = src.life && typeof src.life === 'object' ? src.life : {};
    const title = typeof life.title === 'string' ? life.title.trim().slice(0, 32) : '';
    const bio = typeof life.bio === 'string' ? life.bio.trim().slice(0, 120) : '';
    const homeSchool = typeof life.homeSchool === 'string' ? life.homeSchool.trim().slice(0, 40) : '';
    const leaseSigned = life.lease1802Signed ? 1 : 0;
    const coins = Number.isFinite(Number(src.coins)) ? Math.round(Number(src.coins)) : STARTING_COINS;
    const level = Number.isFinite(Number(src.level)) ? Math.max(1, Math.floor(Number(src.level))) : 1;
    const xp = Number.isFinite(Number(src.xp)) ? Math.max(0, Math.floor(Number(src.xp))) : 0;
    const avatarLookJson = JSON.stringify(src.avatarLook && typeof src.avatarLook === 'object' ? src.avatarLook : {});
    return {
      photoDataUrl: rawPhoto,
      hasPhoto,
      strippedJson: JSON.stringify(stripped),
      nickname,
      gender,
      title,
      bio,
      homeSchool,
      leaseSigned,
      coins,
      level,
      xp,
      avatarLookJson,
      hasIdPhoto: hasPhoto ? 1 : 0,
    };
  }

  function persistSaveRow({
    userId,
    x,
    y,
    z,
    yaw,
    vehicleId,
    mode,
    stateJson,
    profile,
    saveRevision = null,
    updatedAt,
  }) {
    const incomingPhoto = typeof profile?.idCard?.photoDataUrl === 'string' ? profile.idCard.photoDataUrl : '';
    let hasExistingPhoto = false;
    if (incomingPhoto) {
      stmtUpsertPlayerPhoto.run(userId, incomingPhoto, Buffer.byteLength(incomingPhoto, 'utf8'), updatedAt);
    } else {
      const meta = stmtGetPlayerPhotoMeta.get(userId);
      hasExistingPhoto = Number(meta?.photo_bytes || 0) > 0;
    }
    const ext = extractProfileScalarsAndStripPhoto(profile, { hasExistingPhoto });
    if (saveRevision !== null && saveRevision !== undefined) {
      stmtUpsertSaveWithRevision.run(
        userId,
        x,
        y,
        z,
        yaw,
        vehicleId,
        mode,
        stateJson,
        ext.strippedJson,
        ext.nickname,
        ext.gender,
        ext.title,
        ext.bio,
        ext.homeSchool,
        ext.leaseSigned,
        ext.coins,
        ext.level,
        ext.xp,
        ext.avatarLookJson,
        ext.hasIdPhoto,
        saveRevision,
        updatedAt
      );
    } else {
      stmtUpsertSaveFull.run(
        userId,
        x,
        y,
        z,
        yaw,
        vehicleId,
        mode,
        stateJson,
        ext.strippedJson,
        ext.nickname,
        ext.gender,
        ext.title,
        ext.bio,
        ext.homeSchool,
        ext.leaseSigned,
        ext.coins,
        ext.level,
        ext.xp,
        ext.avatarLookJson,
        ext.hasIdPhoto,
        updatedAt
      );
    }
    return ext;
  }

  function readWallet(uid) {
    const row = stmtGetUserById.get(uid);
    if (!row) return null;
    const user = mapUserRow(row);
    const existingSave = mapSaveRow(stmtGetSave.get(uid));
    const profile = normalizeProfile(existingSave?.progress, user.residentNo, user.infiniteCoins);
    const isAuthor = isAuthorAccount(user);
    const currentCoins = isAuthor ? AUTHOR_INFINITE_COINS : Math.max(0, Math.round(Number(profile.coins) || 0));
    return { user, isAuthor, existingSave, profile, currentCoins };
  }

  const { writeWallet, adjustUserProfileAtomic, openBarDiceRound, closeBarDiceRound, recoverBarDiceRounds } =
    createWalletLedger({ db, assertOpen, runInTransaction, readWallet, persistSaveRow, syncNetWorthLeaderboard });

  const fishingService = createFishingService({
    db, readWallet, writeWallet, getOpsConfig, runInTransaction,
    submitScore: (id, payload, now) => submitLeaderboardScore(id, payload, { now, verifiedCatch: true }),
  });
  const tables = createTableLedger({ db, runInTransaction, readWallet, writeWallet, areFriends });

  const stmtGetMerchant = db.prepare('SELECT * FROM o2o_merchants WHERE id = ?');
  const stmtGetCoupon = db.prepare('SELECT * FROM o2o_coupons WHERE id = ?');
  const { claimO2OCoupon, redeemO2OCoupon, listUserCoupons, lookupCouponClaim } = createCouponLedger({
    db, assertOpen, runInTransaction, readWallet, writeWallet, getPlayerSave, restoreAccountCoupons,
    stmtGetMerchant, stmtGetCoupon, codeAlphabet: INVITE_CODE_ALPHABET,
  });

  // 旧客户端曾经把上一个账号的券码写入档案。只信任领取记录，保留非商户的邮件/活动券。
  function restoreAccountCoupons(userId, profile) {
    const stored = Array.isArray(profile.coupons) ? profile.coupons : [];
    const otherCoupons = stored.filter((entry) => {
      const code = typeof entry === 'string' ? entry : entry?.code;
      return !/^LZCP-/i.test(String(code || '').trim());
    });
    profile.coupons = [...listUserCoupons(userId, -1), ...otherCoupons];
  }

  function rehydrateAccountProfile(userId, profile, { includePhoto = true } = {}) {
    if (!profile || typeof profile !== 'object' || !userId) return profile;
    restoreAccountCoupons(userId, profile);
    if (!includePhoto) return stripPhotoMarkerInMemory(profile);
    if (profile.idCard && typeof profile.idCard === 'object') {
      const nextIdCard = { ...profile.idCard };
      delete nextIdCard.photoStored;
      if (!nextIdCard.photoDataUrl) {
        const photoRow = stmtGetPlayerPhoto.get(userId);
        if (photoRow && typeof photoRow.photo_data_url === 'string' && photoRow.photo_data_url) {
          nextIdCard.photoDataUrl = photoRow.photo_data_url;
        }
      }
      profile.idCard = nextIdCard;
    }
    return profile;
  }

  function stripPhotoMarkerInMemory(profile) {
    if (!profile || typeof profile !== 'object') return profile;
    if (profile.idCard && typeof profile.idCard === 'object' && Object.prototype.hasOwnProperty.call(profile.idCard, 'photoStored')) {
      const nextIdCard = { ...profile.idCard };
      delete nextIdCard.photoStored;
      profile.idCard = nextIdCard;
    }
    return profile;
  }
  const stmtGetSaveStateJson = db.prepare('SELECT state_json FROM player_saves WHERE user_id = ?');
  const stmtUpsertRealtimeOnly = db.prepare(`
    INSERT INTO player_saves (
      user_id, x, y, z, yaw, vehicle_id, mode, state_json, progress_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 'foot'), COALESCE(?, '{}'), '{}', ?)
    ON CONFLICT(user_id) DO UPDATE SET
      x = COALESCE(excluded.x, player_saves.x),
      y = COALESCE(excluded.y, player_saves.y),
      z = COALESCE(excluded.z, player_saves.z),
      yaw = COALESCE(excluded.yaw, player_saves.yaw),
      vehicle_id = excluded.vehicle_id,
      mode = COALESCE(?, player_saves.mode),
      state_json = COALESCE(?, player_saves.state_json),
      updated_at = excluded.updated_at
  `);

  function getMeta(key) {
    assertOpen();
    const row = stmtGetMeta.get(key);
    return row ? row.value : null;
  }

  function setMeta(key, value) {
    assertOpen();
    stmtSetMeta.run(String(key), String(value));
  }

  function allocateResidentSeq() {
    const raw = getMeta('resident_seq');
    let current = Number.parseInt(raw || '1', 10);
    if (!Number.isInteger(current) || current < 1) {
      const cnt = Number(stmtCountUsers.get()?.cnt || 0);
      current = cnt + 1;
    }
    setMeta('resident_seq', String(current + 1));
    return current;
  }

  // 一次性旧 JSON 数据迁移与默认种子初始化
  function migrateLegacyDataIfNeeded() {
    const userCount = Number(stmtCountUsers.get()?.cnt || 0);
    const alreadyMigrated = getMeta('legacy_migrated_at');
    const now = Date.now();

    if (userCount === 0 && !alreadyMigrated) {
      const legacyInvitesPath = path.join(dir, 'invites.json');
      const legacyUsersPath = path.join(dir, 'users.json');
      const legacySessionsPath = path.join(dir, 'sessions.json');
      const legacyMetaPath = path.join(dir, 'meta.json');
      const legacySavesDir = path.join(dir, 'saves');

      const legacyInvites = readLegacyJsonFile(legacyInvitesPath);
      const legacyUsers = readLegacyJsonFile(legacyUsersPath);
      const legacySessions = readLegacyJsonFile(legacySessionsPath);
      const legacyMeta = readLegacyJsonFile(legacyMetaPath);

      const hasAnyLegacy = Boolean(
        legacyInvites || legacyUsers || legacySessions || legacyMeta || fs.existsSync(legacySavesDir)
      );

      // 读取 saves/*.json（若存在）
      const legacySavesMap = new Map();
      if (fs.existsSync(legacySavesDir)) {
        try {
          const files = fs.readdirSync(legacySavesDir);
          for (const fname of files) {
            if (!fname.endsWith('.json')) continue;
            const saveKey = fname.slice(0, -5).toLowerCase();
            const parsed = readLegacyJsonFile(path.join(legacySavesDir, fname));
            if (parsed) {
              legacySavesMap.set(saveKey, parsed);
            }
          }
        } catch (err) {
          console.warn('[SqliteStore] 扫描旧 saves 目录失败:', err.message);
        }
      }

      runInTransaction(() => {
        // 1. 迁移邀请码
        if (legacyInvites) {
          for (const [rawCode, inv] of Object.entries(legacyInvites)) {
            if (!inv || typeof inv !== 'object') continue;
            const code = String(rawCode).trim().toUpperCase();
            if (!code) continue;
            stmtInsertInvite.run(
              code,
              typeof inv.type === 'string' ? inv.type : 'referral',
              typeof inv.label === 'string' ? inv.label : '',
              Number.isFinite(Number(inv.maxUses)) ? Math.max(0, Math.floor(Number(inv.maxUses))) : 3,
              Number.isFinite(Number(inv.usedCount)) ? Math.max(0, Math.floor(Number(inv.usedCount))) : 0,
              typeof inv.owner === 'string' ? inv.owner : 'system',
              Number.isFinite(Number(inv.createdAt)) ? Math.floor(Number(inv.createdAt)) : now
            );
          }
        }

        // 若 invites 表为空则写入默认系统邀请码
        if (Number(stmtCountInvites.get()?.cnt || 0) === 0) {
          for (const inv of createDefaultInvites(now)) {
            stmtInsertInvite.run(
              inv.code,
              inv.type,
              inv.label,
              inv.maxUses,
              inv.usedCount,
              inv.owner,
              inv.createdAt
            );
          }
        }

        // 2. 迁移用户与档案
        let importedUsers = 0;
        let maxSeq = 0;
        const usersSource = legacyUsers && legacyUsers.users && typeof legacyUsers.users === 'object'
          ? legacyUsers.users
          : {};

        for (const [entryKey, rawUser] of Object.entries(usersSource)) {
          if (!rawUser || typeof rawUser !== 'object') continue;
          const usernameKey = String(rawUser.usernameKey || entryKey || rawUser.username || '').trim().toLowerCase();
          if (!usernameKey) continue;
          const userId = String(rawUser.id || usernameKey);
          const username = String(rawUser.username || usernameKey);
          const author = isAuthorAccount({ ...rawUser, usernameKey });
          const role = author ? 'author' : 'resident';
          const residentNo = typeof rawUser.residentNo === 'string' && rawUser.residentNo
            ? rawUser.residentNo
            : `4502022026${String(importedUsers + 1).padStart(4, '0')}`;

          const seqMatch = residentNo.match(/^4502022026(\d+)$/);
          if (seqMatch) {
            const parsedSeq = Number.parseInt(seqMatch[1], 10);
            if (Number.isInteger(parsedSeq) && parsedSeq > maxSeq) {
              maxSeq = parsedSeq;
            }
          }

          const createdAt = Number.isFinite(Number(rawUser.createdAt)) ? Math.floor(Number(rawUser.createdAt)) : now;
          const updatedAt = Number.isFinite(Number(rawUser.updatedAt)) ? Math.floor(Number(rawUser.updatedAt)) : createdAt;

          stmtInsertUser.run(
            userId,
            username,
            usernameKey,
            role,
            author ? 1 : 0,
            String(rawUser.passwordSalt || ''),
            String(rawUser.passwordHash || ''),
            residentNo,
            String(rawUser.invitedBy || ''),
            String(rawUser.personalInviteCode || ''),
            createdAt,
            updatedAt
          );

          // 合并来自 users.json.profile 与 saves/<id>.json 的存档
          const legacySaveFile = legacySavesMap.get(userId.toLowerCase()) || legacySavesMap.get(usernameKey) || null;
          const rawProfile = rawUser.profile && typeof rawUser.profile === 'object'
            ? rawUser.profile
            : (legacySaveFile && legacySaveFile.profile && typeof legacySaveFile.profile === 'object'
              ? legacySaveFile.profile
              : (legacySaveFile && legacySaveFile.progress && typeof legacySaveFile.progress === 'object'
                ? legacySaveFile.progress
                : null));
          const normalizedProfile = normalizeProfile(rawProfile, residentNo, author);

          const rtSrc = (legacySaveFile && legacySaveFile.realtimeState && typeof legacySaveFile.realtimeState === 'object')
            ? legacySaveFile.realtimeState
            : (legacySaveFile || rawUser.realtimeState || null);

          const rx = rtSrc ? toFiniteNumberOrNull(rtSrc.x) : null;
          const rz = rtSrc ? toFiniteNumberOrNull(rtSrc.z) : null;
          const ry = rx !== null && rz !== null ? (toFiniteNumberOrNull(rtSrc.y) ?? 0) : null;
          const ryaw = rx !== null && rz !== null ? (toFiniteNumberOrNull(rtSrc.yaw) ?? 0) : null;
          const rawRVeh = rtSrc && typeof rtSrc.vehicleId === 'string' && rtSrc.vehicleId ? rtSrc.vehicleId : null;
          const rVeh = sanitizeSavedVehicleId(rawRVeh);
          const rMode = sanitizeSavedMode(rtSrc && typeof rtSrc.mode === 'string' && rtSrc.mode ? rtSrc.mode : 'foot', rawRVeh);
          const rState = rtSrc && rtSrc.state && typeof rtSrc.state === 'object' ? rtSrc.state : {};

          persistSaveRow({
            userId,
            x: rx,
            y: ry,
            z: rz,
            yaw: ryaw,
            vehicleId: rVeh,
            mode: rMode,
            stateJson: JSON.stringify(rState),
            profile: normalizedProfile,
            updatedAt,
          });
          importedUsers++;
        }

        // 3. 写入原子递增 resident_seq
        const seqFromUsersJson = legacyUsers && Number.isInteger(legacyUsers.nextResidentSeq)
          ? legacyUsers.nextResidentSeq
          : 0;
        const seqFromMetaJson = legacyMeta
          ? Number.parseInt(String(legacyMeta.nextResidentSeq ?? legacyMeta.resident_seq ?? 0), 10) || 0
          : 0;
        const nextSeq = Math.max(1, seqFromUsersJson, seqFromMetaJson, maxSeq + 1, importedUsers + 1);
        setMeta('resident_seq', String(nextSeq));

        // 4. 迁移有效会话
        if (legacySessions) {
          for (const [token, sess] of Object.entries(legacySessions)) {
            if (!token || !sess || typeof sess !== 'object') continue;
            const expiresAt = Number(sess.expiresAt);
            if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;
            const uKey = String(sess.usernameKey || '').trim().toLowerCase();
            const userRow = (sess.userId && stmtGetUserById.get(String(sess.userId)))
              || (uKey && stmtGetUserByUsernameKey.get(uKey))
              || null;
            if (!userRow) continue;
            const createdAt = Number.isFinite(Number(sess.createdAt)) ? Math.floor(Number(sess.createdAt)) : now;
            stmtInsertSession.run(token, userRow.id, userRow.username_key, createdAt, Math.floor(expiresAt));
          }
        }

        if (hasAnyLegacy) {
          setMeta('legacy_migrated_at', String(now));
          console.log(`[SqliteStore] 已自动从旧 JSON 迁移 ${importedUsers} 名居民数据至 ${dbPath}`);
        }
      });
    } else {
      // 确保默认邀请码与 resident_seq 存在
      runInTransaction(() => {
        if (Number(stmtCountInvites.get()?.cnt || 0) === 0) {
          for (const inv of createDefaultInvites(now)) {
            stmtInsertInvite.run(
              inv.code,
              inv.type,
              inv.label,
              inv.maxUses,
              inv.usedCount,
              inv.owner,
              inv.createdAt
            );
          }
        }
        if (!getMeta('resident_seq')) {
          setMeta('resident_seq', String(userCount + 1));
        }
      });
    }

    // 启动时清理过期会话（玩家 + 管理员）
    stmtPruneExpiredSessions.run(now);
    stmtPruneExpiredAdminSessions.run(now);
  }

  migrateLegacyDataIfNeeded();

  // 一次性幂等分批迁移：抽离 player_saves.progress_json 中的 2MB 证件照至 player_id_photos，
  // 并回填 player_saves 标量摘要列与规范化 users.invited_by 大写，严禁全表 .all() 载入内存
  function migrateSavesPhotosAndScalarsIfNeeded() {
    if (getMeta('saves_scalar_photo_migrated_v') === SAVES_SCALAR_PHOTO_MIGRATION_VERSION) {
      return;
    }
    const stmtSelectSaveBatch = db.prepare(`
      SELECT user_id, progress_json, updated_at
      FROM player_saves
      WHERE user_id > ?
      ORDER BY user_id ASC
      LIMIT 100
    `);
    const stmtUpdateSaveMigrated = db.prepare(`
      UPDATE player_saves
      SET progress_json = ?,
          nickname = ?,
          gender = ?,
          title = ?,
          bio = ?,
          home_school = ?,
          lease_signed = ?,
          coins = ?,
          level = ?,
          xp = ?,
          avatar_look_json = ?,
          has_id_photo = ?
      WHERE user_id = ?
    `);

    runInTransaction(() => {
      db.exec("UPDATE users SET invited_by = UPPER(invited_by) WHERE invited_by != UPPER(invited_by)");
    });

    let lastUserId = '';
    let migratedRows = 0;
    let extractedPhotos = 0;
    while (true) {
      const batch = stmtSelectSaveBatch.all(lastUserId);
      if (!batch || batch.length === 0) break;
      runInTransaction(() => {
        for (const r of batch) {
          const prog = parseJsonSafe(r.progress_json, {});
          const incomingPhoto = typeof prog?.idCard?.photoDataUrl === 'string' ? prog.idCard.photoDataUrl : '';
          let hasExistingPhoto = false;
          if (incomingPhoto) {
            stmtUpsertPlayerPhoto.run(
              r.user_id,
              incomingPhoto,
              Buffer.byteLength(incomingPhoto, 'utf8'),
              Number(r.updated_at) || Date.now()
            );
            extractedPhotos++;
          } else {
            const meta = stmtGetPlayerPhotoMeta.get(r.user_id);
            hasExistingPhoto = Number(meta?.photo_bytes || 0) > 0;
          }
          const ext = extractProfileScalarsAndStripPhoto(prog, { hasExistingPhoto });
          stmtUpdateSaveMigrated.run(
            ext.strippedJson,
            ext.nickname,
            ext.gender,
            ext.title,
            ext.bio,
            ext.homeSchool,
            ext.leaseSigned,
            ext.coins,
            ext.level,
            ext.xp,
            ext.avatarLookJson,
            ext.hasIdPhoto,
            r.user_id
          );
          migratedRows++;
        }
      });
      lastUserId = batch[batch.length - 1].user_id;
      if (batch.length < 100) break;
    }

    setMeta('saves_scalar_photo_migrated_v', SAVES_SCALAR_PHOTO_MIGRATION_VERSION);
    if (migratedRows > 0) {
      console.log(`[SqliteStore] 已完成存档标量列与证件照拆表迁移（${migratedRows} 行，抽离证件照 ${extractedPhotos} 张）`);
    }
  }
  migrateSavesPhotosAndScalarsIfNeeded();

  const stmtPruneOldO2OAnalytics = db.prepare('DELETE FROM o2o_analytics_events WHERE created_at < ?');
  const stmtPruneOldAdminAudit = db.prepare('DELETE FROM admin_audit_logs WHERE created_at < ?');
  const stmtPruneOldModerationLogs = db.prepare('DELETE FROM moderation_logs WHERE created_at < ?');
  const stmtPruneOldResolvedErrors = db.prepare('DELETE FROM client_error_logs WHERE resolved = 1 AND last_seen_at < ?');

  function pruneOldTelemetryAndLogs(retentionDays = LOG_RETENTION_DAYS, now = Date.now()) {
    assertOpen();
    const safeDays = Math.max(7, Math.min(365, Math.floor(Number(retentionDays) || LOG_RETENTION_DAYS)));
    const cutoffMs = now - safeDays * DAY_MS;
    return runInTransaction(() => {
      const o2oDeleted = Number(stmtPruneOldO2OAnalytics.run(cutoffMs)?.changes || 0);
      const auditDeleted = Number(stmtPruneOldAdminAudit.run(cutoffMs)?.changes || 0);
      const modDeleted = Number(stmtPruneOldModerationLogs.run(cutoffMs)?.changes || 0);
      const errDeleted = Number(stmtPruneOldResolvedErrors.run(cutoffMs)?.changes || 0);
      return { o2oDeleted, auditDeleted, modDeleted, errDeleted, cutoffMs };
    });
  }

  let lastLogPruneAt = 0;

  // 每小时定时清理过期会话 + 低峰非阻塞 PASSIVE checkpoint + 每 6 小时清理超 90 天旧埋点与审计日志
  const pruneSessionsTimer = setInterval(() => {
    if (closed) return;
    try {
      const nowMs = Date.now();
      stmtPruneExpiredSessions.run(nowMs);
      stmtPruneExpiredAdminSessions.run(nowMs);
      if (nowMs - lastLogPruneAt >= LOG_RETENTION_PRUNE_INTERVAL_MS) {
        lastLogPruneAt = nowMs;
        pruneOldTelemetryAndLogs(LOG_RETENTION_DAYS, nowMs);
      }
      db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch (err) {
      console.warn('[SqliteStore] hourly maintenance failed:', err?.message || err);
    }
  }, 60 * 60 * 1000);
  pruneSessionsTimer.unref?.();

  function getUserById(userId) {
    assertOpen();
    if (!userId || typeof userId !== 'string') return null;
    return mapUserRow(stmtGetUserById.get(userId));
  }

  function getUserByUsernameKey(usernameKey) {
    assertOpen();
    if (!usernameKey || typeof usernameKey !== 'string') return null;
    return mapUserRow(stmtGetUserByUsernameKey.get(usernameKey.toLowerCase()));
  }

  function getUserByResidentNo(residentNo) {
    assertOpen();
    if (!residentNo || typeof residentNo !== 'string') return null;
    return mapUserRow(stmtGetUserByResidentNo.get(residentNo.trim()));
  }

  function consumeRenameChanceAndSetName(userId, newName) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const cleanName = typeof newName === 'string' ? newName.trim().slice(0, 12) : '';
    if (!uid || !cleanName) {
      return { ok: false, status: 400, error: '请输入有效的新昵称' };
    }
    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '账号不存在' };
      const user = mapUserRow(userRow);
      if (user.renameChances <= 0) {
        return { ok: false, status: 403, error: '当前没有可用的免费改名机会' };
      }

      const now = Date.now();
      const dec = stmtConsumeRenameChance.run(now, uid);
      if (Number(dec?.changes || 0) === 0) {
        return { ok: false, status: 403, error: '当前没有可用的免费改名机会' };
      }

      const existing = mapSaveRow(stmtGetSave.get(uid));
      const mergedProfile = mergeProfile(
        existing?.progress,
        { name: cleanName },
        user.residentNo,
        user.infiniteCoins
      );

      persistSaveRow({
        userId: uid,
        x: existing ? existing.x : null,
        y: existing ? existing.y : null,
        z: existing ? existing.z : null,
        yaw: existing ? existing.yaw : null,
        vehicleId: existing ? existing.vehicleId : null,
        mode: existing ? existing.mode : 'foot',
        stateJson: JSON.stringify(existing?.state || {}),
        profile: mergedProfile,
        updatedAt: now,
      });

      const returnedProfile = rehydrateAccountProfile(uid, mergedProfile);
      const updatedUser = mapUserRow(stmtGetUserById.get(uid));
      return {
        ok: true,
        name: cleanName,
        renameChances: updatedUser ? updatedUser.renameChances : 0,
        user: updatedUser,
        profile: returnedProfile,
        updatedAt: now,
      };
    });
  }

  function forceModeratePlayerName(
    userId,
    {
      safeName = '',
      reason = '原昵称触发内容合规治理，已重置为默认市民昵称，系统已赠送 1 次免费改名机会',
      grantRenameChance = 1,
      flagUsername = false,
      cleanCitizenMeta = false,
      cleanBio = false,
      cleanHomeSchool = false,
      cleanTitle = false,
    } = {}
  ) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标用户不存在' };
      const user = mapUserRow(userRow);
      const now = Date.now();
      const finalSafeName = (typeof safeName === 'string' && safeName.trim())
        ? safeName.trim().slice(0, 16)
        : makeSafeResidentName(user.residentNo, user.id);
      const chanceTarget = Math.max(0, Math.floor(Number(grantRenameChance) || 0));

      stmtMarkNameModerated.run(
        chanceTarget,
        chanceTarget,
        now,
        String(reason || '').slice(0, 200),
        flagUsername ? 1 : 0,
        now,
        uid
      );

      const existing = mapSaveRow(stmtGetSave.get(uid));
      const patch = { name: finalSafeName };
      const existingLife = existing?.progress?.life && typeof existing.progress.life === 'object'
        ? { ...existing.progress.life }
        : null;
      if (existingLife && (cleanCitizenMeta || cleanBio || cleanHomeSchool || cleanTitle)) {
        if (cleanCitizenMeta || cleanBio) existingLife.bio = '';
        if (cleanCitizenMeta || cleanHomeSchool) existingLife.homeSchool = '';
        if (cleanCitizenMeta || cleanTitle) existingLife.title = '柳州新市民';
        patch.life = existingLife;
      }

      const mergedProfile = mergeProfile(
        existing?.progress,
        patch,
        user.residentNo,
        user.infiniteCoins
      );

      persistSaveRow({
        userId: uid,
        x: existing ? existing.x : null,
        y: existing ? existing.y : null,
        z: existing ? existing.z : null,
        yaw: existing ? existing.yaw : null,
        vehicleId: existing ? existing.vehicleId : null,
        mode: existing ? existing.mode : 'foot',
        stateJson: JSON.stringify(existing?.state || {}),
        profile: mergedProfile,
        updatedAt: now,
      });

      if (cleanCitizenMeta || cleanBio || cleanHomeSchool || cleanTitle) {
        const cm = getCitizenMeta(uid);
        stmtUpsertCitizenMeta.run(
          uid,
          (cleanCitizenMeta || cleanBio) ? '' : cm.bio,
          (cleanCitizenMeta || cleanHomeSchool) ? '' : cm.homeSchool,
          (cleanCitizenMeta || cleanTitle) ? '柳州新市民' : cm.title,
          cm.leaseSigned ? 1 : 0,
          now
        );
      }

      const returnedProfile = rehydrateAccountProfile(uid, mergedProfile);
      const updatedUser = mapUserRow(stmtGetUserById.get(uid));
      return {
        ok: true,
        userId: uid,
        residentNo: user.residentNo,
        safeName: finalSafeName,
        renameChances: updatedUser ? updatedUser.renameChances : chanceTarget,
        user: updatedUser,
        profile: returnedProfile,
        updatedAt: now,
      };
    });
  }

  function setUserMute(userId, mutedUntilMs) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };
    const userRow = stmtGetUserById.get(uid);
    if (!userRow) return { ok: false, status: 404, error: '目标用户不存在' };
    const until = Math.max(0, Math.floor(Number(mutedUntilMs) || 0));
    stmtSetUserMute.run(until, Date.now(), uid);
    return { ok: true, userId: uid, mutedUntil: until };
  }

  function resetUserPassword(userId, { passwordSalt, passwordHash, revokeSessions = true, now = Date.now() } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };
    if (!passwordSalt || !passwordHash) {
      return { ok: false, status: 400, error: '缺少有效的密码哈希' };
    }
    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标用户不存在' };
      stmtSetUserPassword.run(String(passwordSalt), String(passwordHash), now, uid);
      let revokedSessions = 0;
      if (revokeSessions) {
        const delRes = stmtDeleteSessionsByUser.run(uid);
        revokedSessions = Number(delRes?.changes || 0);
      }
      const updatedUser = mapUserRow(stmtGetUserById.get(uid));
      return {
        ok: true,
        userId: uid,
        username: updatedUser?.username || userRow.username,
        revokedSessions,
        user: updatedUser,
        updatedAt: now,
      };
    });
  }

  function setUserSecurityQuestion(userId, { question, answerSalt, answerHash, now = Date.now() } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };
    const cleanQ = typeof question === 'string' ? question.trim().slice(0, 60) : '';
    if (!cleanQ || !answerSalt || !answerHash) {
      return { ok: false, status: 400, error: '请填写完整的密保问题与答案' };
    }
    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标用户不存在' };
      stmtSetUserSecurityQuestion.run(cleanQ, String(answerSalt), String(answerHash), now, now, uid);
      const updatedUser = mapUserRow(stmtGetUserById.get(uid));
      return {
        ok: true,
        userId: uid,
        securityQuestion: cleanQ,
        hasSecurityQuestion: true,
        user: updatedUser,
        updatedAt: now,
      };
    });
  }

  let modCacheWritesSincePrune = 0;
  const MOD_CACHE_MAX_ROWS = 100000;

  function getModerationCacheEntry(cacheKey, now = Date.now()) {
    assertOpen();
    if (!cacheKey || typeof cacheKey !== 'string') return null;
    try {
      const row = stmtGetModerationCache.get(cacheKey);
      if (!row) return null;
      const expiresAt = Number(row.expires_at) || 0;
      if (expiresAt <= now) {
        try {
          stmtDeleteModerationCacheKey.run(cacheKey);
        } catch {}
        return null;
      }
      const result = JSON.parse(row.verdict_json);
      if (!result || typeof result !== 'object') return null;
      return { result, expiresAt };
    } catch {
      return null;
    }
  }

  function setModerationCacheEntry(cacheKey, result, expiresAt, now = Date.now()) {
    assertOpen();
    if (!cacheKey || typeof cacheKey !== 'string' || !result || typeof result !== 'object') return false;
    try {
      const exp = Math.max(now + 1000, Math.floor(Number(expiresAt) || now + 60000));
      stmtUpsertModerationCache.run(cacheKey, JSON.stringify(result), exp, now);
      modCacheWritesSincePrune++;
      if (modCacheWritesSincePrune >= 500) {
        modCacheWritesSincePrune = 0;
        stmtPruneExpiredModerationCache.run(now);
        const total = Number(stmtCountModerationCache.get()?.cnt || 0);
        if (total > MOD_CACHE_MAX_ROWS) {
          stmtPruneOldestModerationCache.run(total - Math.floor(MOD_CACHE_MAX_ROWS * 0.85));
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function pruneExpiredModerationCache(now = Date.now()) {
    assertOpen();
    try {
      const res = stmtPruneExpiredModerationCache.run(now);
      return Number(res?.changes || 0);
    } catch {
      return 0;
    }
  }

  function listAllUsersForModeration() {
    assertOpen();
    const rows = stmtListAllUsersForModeration.all();
    return rows.map((r) => ({
      id: r.id,
      username: r.username || '',
      usernameKey: r.username_key || '',
      residentNo: r.resident_no || '',
      role: r.role || 'resident',
      renameChances: Math.max(0, Number(r.rename_chances) || 0),
      nameModeratedAt: Number(r.name_moderated_at) || 0,
      usernameFlagged: Number(r.username_flagged) === 1,
      mutedUntil: Number(r.muted_until) || 0,
      profileName: typeof r.p_nickname === 'string' ? r.p_nickname.trim() : '',
      bio: r.bio || r.p_bio || '',
      homeSchool: r.home_school || r.p_home_school || '',
      title: r.title || r.p_title || '',
    }));
  }

  function getInvite(code) {
    assertOpen();
    if (!code || typeof code !== 'string') return null;
    return mapInviteRow(stmtGetInvite.get(code.trim().toUpperCase()));
  }

  function createSession(userId, usernameKey, ttlMs = DEFAULT_SESSION_TTL_MS) {
    assertOpen();
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const expiresAt = now + ttlMs;
    stmtInsertSession.run(token, userId, usernameKey, now, expiresAt);
    return { token, createdAt: now, expiresAt };
  }

  function getSessionAuthLight(token) {
    assertOpen();
    if (!token || typeof token !== 'string') return null;
    const row = stmtGetSessionAuthLight.get(token);
    if (!row) return null;
    const expiresAt = Number(row.s_expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      stmtDeleteSession.run(token);
      return null;
    }

    const author = isAuthorAccount({
      username_key: row.u_username_key,
      role: row.u_role,
      infinite_coins: row.u_infinite_coins,
    });
    const user = {
      id: row.u_id,
      username: row.u_username,
      usernameKey: row.u_username_key,
      role: author ? 'author' : 'resident',
      infiniteCoins: author,
      residentNo: row.u_resident_no,
      invitedBy: row.u_invited_by || '',
      personalInviteCode: row.u_personal_invite_code || '',
      renameChances: Math.max(0, Number(row.u_rename_chances) || 0),
      nameModeratedAt: Number(row.u_name_moderated_at) || 0,
      nameModerationReason: typeof row.u_name_moderation_reason === 'string' ? row.u_name_moderation_reason : '',
      mutedUntil: Number(row.u_muted_until) || 0,
      bannedUntil: Number(row.u_banned_until) || 0,
      banReason: typeof row.u_ban_reason === 'string' ? row.u_ban_reason : '',
      lastLoginAt: Number(row.u_last_login_at) || 0,
      lastIp: typeof row.u_last_ip === 'string' ? row.u_last_ip : '',
      leaderboardBanned: Number(row.u_leaderboard_banned) === 1,
      usernameFlagged: Number(row.u_username_flagged) === 1,
      securityQuestion: typeof row.u_security_question === 'string' ? row.u_security_question : '',
      hasSecurityQuestion: Boolean(
        typeof row.u_security_question === 'string' && row.u_security_question.trim()
        && typeof row.u_security_answer_hash === 'string' && row.u_security_answer_hash.trim()
      ),
      securityUpdatedAt: Number(row.u_security_updated_at) || 0,
      createdAt: Number(row.u_created_at) || 0,
      updatedAt: Number(row.u_updated_at) || 0,
    };

    const fallbackName = (user.usernameFlagged || /^\d{6,20}$/.test(String(user.username || '').trim()))
      ? makeSafeResidentName(user.residentNo, user.id)
      : user.username;
    const savedNick = typeof row.p_name === 'string' ? row.p_name.trim() : '';
    const nickname = savedNick || fallbackName;
    const gender = row.p_gender === 'female' ? 'female' : 'male';
    const avatar = typeof row.p_avatar_look_json === 'string' && row.p_avatar_look_json
      ? parseJsonSafe(row.p_avatar_look_json, {})
      : {};
    const saveRevision = Math.max(1, Number(row.p_save_revision) || 1);

    return {
      session: {
        token: row.s_token,
        userId: row.s_user_id,
        usernameKey: row.s_username_key,
        createdAt: Number(row.s_created_at) || 0,
        expiresAt,
      },
      user,
      nickname,
      journeyTitle: journeyTitle(row.p_walk_title),
      gender,
      avatar,
      saveRevision,
    };
  }

  function getSessionWithUser(token) {
    assertOpen();
    if (!token || typeof token !== 'string') return null;
    const row = stmtGetSessionJoined.get(token);
    if (!row) return null;
    const expiresAt = Number(row.s_expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      stmtDeleteSession.run(token);
      return null;
    }

    const user = mapUserRow({
      id: row.u_id,
      username: row.u_username,
      username_key: row.u_username_key,
      role: row.u_role,
      infinite_coins: row.u_infinite_coins,
      password_salt: row.u_password_salt,
      password_hash: row.u_password_hash,
      resident_no: row.u_resident_no,
      invited_by: row.u_invited_by,
      personal_invite_code: row.u_personal_invite_code,
      rename_chances: row.u_rename_chances,
      name_moderated_at: row.u_name_moderated_at,
      name_moderation_reason: row.u_name_moderation_reason,
      muted_until: row.u_muted_until,
      banned_until: row.u_banned_until,
      ban_reason: row.u_ban_reason,
      last_login_at: row.u_last_login_at,
      last_ip: row.u_last_ip,
      leaderboard_banned: row.u_leaderboard_banned,
      username_flagged: row.u_username_flagged,
      security_question: row.u_security_question,
      security_answer_hash: row.u_security_answer_hash,
      security_updated_at: row.u_security_updated_at,
      created_at: row.u_created_at,
      updated_at: row.u_updated_at,
    });

    const save = row.p_updated_at !== null && row.p_updated_at !== undefined
      ? mapSaveRow({
          user_id: user.id,
          x: row.p_x,
          y: row.p_y,
          z: row.p_z,
          yaw: row.p_yaw,
          vehicle_id: row.p_vehicle_id,
          mode: row.p_mode,
          state_json: row.p_state_json,
          progress_json: row.p_progress_json,
          save_revision: row.p_save_revision,
          updated_at: row.p_updated_at,
        })
      : null;

    if (save && save.progress) {
      rehydrateAccountProfile(user.id, save.progress);
    }

    const profile = normalizeProfile(save?.progress, user.residentNo, user.infiniteCoins);
    if (!save?.progress) rehydrateAccountProfile(user.id, profile);
    return {
      session: {
        token: row.s_token,
        userId: row.s_user_id,
        usernameKey: row.s_username_key,
        createdAt: Number(row.s_created_at) || 0,
        expiresAt,
      },
      user,
      save,
      profile,
      saveRevision: save ? save.saveRevision : 1,
    };
  }

  function deleteSession(token) {
    assertOpen();
    if (!token || typeof token !== 'string') return false;
    const res = stmtDeleteSession.run(token);
    return Number(res?.changes || 0) > 0;
  }

  function pruneExpiredSessions(now = Date.now()) {
    assertOpen();
    const res = stmtPruneExpiredSessions.run(now);
    stmtPruneExpiredAdminSessions.run(now);
    return Number(res?.changes || 0);
  }

  function registerUserAtomic({
    username,
    usernameKey,
    inviteCode,
    passwordSalt,
    passwordHash,
    securityQuestion = '',
    securityAnswerSalt = '',
    securityAnswerHash = '',
    referralCodeGenerator,
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    skipInviteCheck = false,
  }) {
    assertOpen();
    return runInTransaction(() => {
      if (stmtGetUserByUsernameKey.get(usernameKey)) {
        return { ok: false, status: 409, error: '该账号名已被注册，请换一个或直接登录' };
      }

      const now = Date.now();
      const normalizedInvite = typeof inviteCode === 'string' ? inviteCode.trim().toUpperCase() : '';
      let invRow = null;
      if (!skipInviteCheck || normalizedInvite) {
        invRow = stmtGetInvite.get(normalizedInvite);
        if (!invRow) {
          return { ok: false, status: 400, error: '邀请码无效，请核对后重试' };
        }
        if (Number(invRow.disabled) === 1) {
          return { ok: false, status: 400, error: '该邀请码已停用' };
        }
        const invExpiresAt = Number(invRow.expires_at) || 0;
        if (invExpiresAt > 0 && invExpiresAt <= now) {
          return { ok: false, status: 400, error: '该邀请码已过期' };
        }
        if (Number(invRow.used_count) >= Number(invRow.max_uses)) {
          return { ok: false, status: 400, error: '该邀请码已达使用上限' };
        }

        const redeemRes = stmtIncrementInviteUsed.run(normalizedInvite, now);
        if (Number(redeemRes?.changes || 0) === 0) {
          return { ok: false, status: 400, error: '该邀请码已不可用或已达使用上限' };
        }
      }

      const seq = allocateResidentSeq();
      const residentNo = `4502022026${String(seq).padStart(4, '0')}`;
      const personalInviteCode = referralCodeGenerator((candidate) => Boolean(stmtGetInvite.get(candidate)));

      stmtInsertInvite.run(
        personalInviteCode,
        'referral',
        `${username} 的好友邀请码`,
        3,
        0,
        usernameKey,
        now
      );

      const author = AUTHOR_USERNAMES.has(usernameKey);
      const role = author ? 'author' : 'resident';
      const userId = usernameKey;
      const profile = normalizeProfile(createDefaultProfile(residentNo), residentNo, author);

      stmtInsertUser.run(
        userId,
        username,
        usernameKey,
        role,
        author ? 1 : 0,
        passwordSalt,
        passwordHash,
        residentNo,
        normalizedInvite,
        personalInviteCode,
        now,
        now
      );

      const cleanSecQ = typeof securityQuestion === 'string' ? securityQuestion.trim().slice(0, 60) : '';
      if (cleanSecQ && securityAnswerSalt && securityAnswerHash) {
        stmtSetUserSecurityQuestion.run(
          cleanSecQ,
          String(securityAnswerSalt),
          String(securityAnswerHash),
          now,
          now,
          userId
        );
      }

      persistSaveRow({
        userId,
        x: null,
        y: null,
        z: null,
        yaw: null,
        vehicleId: null,
        mode: 'foot',
        stateJson: '{}',
        profile,
        updatedAt: now,
      });

      let autoFriendedUserId = '';
      if (
        invRow
        && invRow.type === 'referral'
        && typeof invRow.owner === 'string'
        && invRow.owner.trim()
      ) {
        const inviterId = invRow.owner.trim();
        if (inviterId !== userId && stmtGetUserById.get(inviterId)) {
          const [a, b] = canonicalPair(inviterId, userId);
          stmtUpsertFriendship.run(a, b, 'accepted', inviterId, now, now);
          autoFriendedUserId = inviterId;
        }
      }

      const session = createSession(userId, usernameKey, sessionTtlMs);
      const user = mapUserRow(stmtGetUserById.get(userId));
      if (!author) {
        syncNetWorthLeaderboard(userId, profile, { now, user });
      }
      recordUserDailyActivity(userId, now);
      return {
        ok: true,
        token: session.token,
        user,
        profile,
        saveRevision: 1,
        autoFriendedUserId,
      };
    });
  }

  function syncAuthorRoleIfNeeded(user) {
    assertOpen();
    if (!user) return;
    if (user.infiniteCoins && (user.role !== 'author')) {
      stmtUpdateUserMeta.run('author', 1, Date.now(), user.id);
    }
    if (isAuthorAccount(user)) {
      stmtDeleteLbUserBoard.run('net_worth', user.id);
      stmtDeleteLbBaselineUserBoard.run('net_worth', user.id);
    }
  }

  // 骰桌高频快照只读取本人的账户标量，不解析整份存档或携带券包和照片。
  function getPlayerWallet(userId) {
    assertOpen();
    return userId ? stmtGetWallet.get(userId) || null : null;
  }

  function getPlayerSave(userId, { includePhoto = true } = {}) {
    assertOpen();
    if (!userId || typeof userId !== 'string') return null;
    const row = stmtGetSave.get(userId);
    const save = mapSaveRow(row);
    if (save && save.progress) {
      rehydrateAccountProfile(userId, save.progress, { includePhoto });
    }
    return save;
  }

  function getRealtimeState(userId) {
    assertOpen();
    if (!userId || typeof userId !== 'string') return null;
    const row = stmtGetRealtimeState.get(userId);
    return extractRealtimeFromSaveRow(row);
  }

  function upsertPlayerSave(userId, payload = {}) {
    assertOpen();
    if (!userId || typeof userId !== 'string') {
      throw new Error('upsertPlayerSave requires a valid userId');
    }

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(userId);
      if (!userRow) return null;
      const user = mapUserRow(userRow);
      const existing = mapSaveRow(stmtGetSave.get(userId));
      const currentRev = existing ? existing.saveRevision : 1;
      const now = Number.isFinite(Number(payload.updatedAt)) ? Math.floor(Number(payload.updatedAt)) : Date.now();

      const incomingProfile = payload.profile && typeof payload.profile === 'object'
        ? payload.profile
        : (payload.progress && typeof payload.progress === 'object'
          ? payload.progress
          : (payload.progressPatch && typeof payload.progressPatch === 'object' ? payload.progressPatch : null));

      const resident = incomingProfile?.idCard?.residentNo;
      const wrongResident = Boolean(resident && resident !== user.residentNo);
      const baseRevision = payload.baseRevision;
      // 仅位置或旧版文字补丁兼容无版本请求。涉及钱包和居民身份的客户端写入必须精确匹配。
      const writesWallet = incomingProfile && Object.prototype.hasOwnProperty.call(incomingProfile, 'coins');
      const revisionRequired = baseRevision !== undefined ||
        (!payload.trustedServerMutation && (Boolean(resident) || writesWallet));
      if (!payload.force && (wrongResident || (revisionRequired && baseRevision !== currentRev))) {
        const receipt = getSaveReceipt(existing);
        const ownsWrite = !wrongResident && Boolean(payload.writeId) && receipt.writeId === payload.writeId &&
          Number.isSafeInteger(baseRevision) && baseRevision + 1 === receipt.writeRevision;
        const currentProfile = normalizeProfile(existing?.progress, user.residentNo, user.infiniteCoins);
        rehydrateAccountProfile(userId, currentProfile);
        return {
          ok: false,
          staleRevision: true,
          writtenCoins: ownsWrite ? receipt.writtenCoins : null,
          walletOnly: !wrongResident && Number.isSafeInteger(baseRevision) && baseRevision < currentRev &&
            Number.isSafeInteger(receipt.walletFrom) && baseRevision >= receipt.walletFrom,
          saveRevision: currentRev,
          profile: currentProfile,
          progress: currentProfile,
          updatedAt: existing ? existing.updatedAt : now,
        };
      }

      const prevProfile = normalizeProfile(existing?.progress, user.residentNo, user.infiniteCoins);
      let mergedProfile = incomingProfile
        ? mergeProfile(existing?.progress, incomingProfile, user.residentNo, user.infiniteCoins)
        : prevProfile;

      // 普通同步永远不接收客户端券包，邮件券由邮件系统发放，商户券以本人领取流水为准。
      if (incomingProfile && !payload.trustedServerMutation) {
        // 图鉴、成绩、入场票及装备库存由购买和称重事务更新。普通同步只可切换已拥有的装备。
        if (incomingProfile.fishing !== undefined) mergedProfile.fishing = prevProfile.fishing;
        if (incomingProfile.fishingGear !== undefined) {
          mergedProfile.fishingGear = selectOwnedGear(prevProfile.fishingGear, incomingProfile.fishingGear, prevProfile.fishing);
        }
        // 移动、交换和放流由逐尾接口确认。旧页面上报的整缸快照不能覆盖最新收藏。
        if (incomingProfile.aquariumFish !== undefined || incomingProfile.fishCreel !== undefined ||
            incomingProfile.properties?.aquariumTier !== prevProfile.properties?.aquariumTier) {
          const inventory = readCollection(prevProfile);
          if (getAquariumMaxSlots(mergedProfile.properties?.aquariumTier) < inventory.aquariumFish.length) {
            mergedProfile.properties = { ...mergedProfile.properties, aquariumTier: prevProfile.properties?.aquariumTier };
          }
          Object.assign(mergedProfile, inventory);
        }
        mergedProfile.coupons = prevProfile.coupons;
        if (prevProfile.coupons?.length) restoreAccountCoupons(userId, mergedProfile);
      }

      const rt = venueStreetSave(payload.state && typeof payload.state === 'object' ? payload.state : payload);
      const inX = toFiniteNumberOrNull(rt.x);
      const inZ = toFiniteNumberOrNull(rt.z);
      const hasCoords = inX !== null && inZ !== null;

      const nextX = hasCoords ? inX : (existing ? existing.x : null);
      const nextY = hasCoords ? (toFiniteNumberOrNull(rt.y) ?? existing?.y ?? 0) : (existing ? existing.y : null);
      const nextZ = hasCoords ? inZ : (existing ? existing.z : null);
      const nextYaw = hasCoords
        ? (toFiniteNumberOrNull(rt.yaw) ?? existing?.yaw ?? 0)
        : (toFiniteNumberOrNull(rt.yaw) ?? (existing ? existing.yaw : null));

      let rawNextVehicleId = existing ? existing.vehicleId : null;
      if (Object.prototype.hasOwnProperty.call(rt, 'vehicleId')) {
        rawNextVehicleId = typeof rt.vehicleId === 'string' && rt.vehicleId.length > 0 ? rt.vehicleId : null;
      } else if (Object.prototype.hasOwnProperty.call(payload, 'vehicleId')) {
        rawNextVehicleId = typeof payload.vehicleId === 'string' && payload.vehicleId.length > 0 ? payload.vehicleId : null;
      }
      const nextVehicleId = sanitizeSavedVehicleId(rawNextVehicleId);

      let nextMode = existing ? existing.mode : 'foot';
      if (typeof rt.mode === 'string' && rt.mode.length > 0) {
        nextMode = rt.mode.slice(0, 32);
      } else if (typeof payload.mode === 'string' && payload.mode.length > 0) {
        nextMode = payload.mode.slice(0, 32);
      }
      nextMode = sanitizeSavedMode(nextMode, rawNextVehicleId);

      const serverPrevState = existing?.state && typeof existing.state === 'object' ? existing.state : {};
      const incomingStateObj = payload.extraState && typeof payload.extraState === 'object'
        ? payload.extraState
        : (payload.stateJson && typeof payload.stateJson === 'object' ? payload.stateJson : null);
      const extraState = incomingStateObj
        ? { ...serverPrevState, ...incomingStateObj }
        : { ...serverPrevState };
      if (!incomingProfile && serverPrevState._profileWrite) extraState._profileWrite = serverPrevState._profileWrite;
      else delete extraState._profileWrite;
      if (!incomingProfile && serverPrevState._walletRevisions) {
        extraState._walletRevisions = serverPrevState._walletRevisions;
      } else {
        delete extraState._walletRevisions;
      }
      // 严禁客户端伪造或清空服务端反刷币滚动桶 _econBucket
      if (serverPrevState._econBucket && typeof serverPrevState._econBucket === 'object') {
        extraState._econBucket = serverPrevState._econBucket;
      } else {
        delete extraState._econBucket;
      }

      // =====================================================================
      // 服务端反刷币 / 资产 / 经验增量防火墙（仅对作者无限币号与 trustedServerMutation 豁免）
      // =====================================================================
      let clamped = false;
      let anomalyKind = '';
      // 每份进度快照只可成功写一次，纯坐标落盘不推进进度版本。
      const nextSaveRev = incomingProfile ? currentRev + 1 : currentRev;

      const skipFirewall = !incomingProfile || isAuthorAccount(user) || user.infiniteCoins || payload.trustedServerMutation === true;
      if (!skipFirewall) {
        // 历史商业旺铺字段已废弃，统一归零避免旧存档污染
        mergedProfile.ownedShops = [];

        const econCfg = getOpsConfig('economy');
        const econMult = Math.max(1, Math.min(5, Number(econCfg?.globalCoinMult) || 1));
        const prevTs = Number(existing?.updatedAt) || Number(user.createdAt) || 0;
        const elapsedSec = prevTs > 0 ? Math.max(1, (now - prevTs) / 1000) : 60;
        const accountAgeMs = Number(user.createdAt) > 0 ? Math.max(0, now - Number(user.createdAt)) : Infinity;

        const prevXp = Math.max(0, Math.floor(Number(prevProfile.xp) || 0));
        const incomingXp = Math.max(0, Math.floor(Number(mergedProfile.xp) || 0));
        const deltaXp = incomingXp - prevXp;
        const maxAllowedXp = Math.min(6000, 1200 + Math.ceil((elapsedSec / 60) * 250));
        const prevLevel = Math.max(1, Math.floor(Number(prevProfile.level) || 1));
        const incomingLevel = Math.max(1, Math.floor(Number(mergedProfile.level) || 1));
        const expectedLevelFromXp = 1 + Math.floor(incomingXp / 200);

        // 单调保护 levelMilestones.claimedLevels：防止客户端撤回已领状态重复刷取里程碑奖金，同时允许老号首次升级 v2.0 与当次合法升级领奖
        const legitNextXpForMs = prevXp + Math.min(Math.max(0, deltaXp), maxAllowedXp);
        const maxLegitLevelForMs = Math.max(prevLevel, 1 + Math.floor(legitNextXpForMs / 200));
        const prevClaimedMs = new Set(
          Array.isArray(prevProfile.levelMilestones?.claimedLevels)
            ? prevProfile.levelMilestones.claimedLevels.map((n) => Math.floor(Number(n) || 0)).filter((n) => n > 0)
            : []
        );
        const incomingClaimedMs = Array.isArray(mergedProfile.levelMilestones?.claimedLevels)
          ? mergedProfile.levelMilestones.claimedLevels.map((n) => Math.floor(Number(n) || 0)).filter((n) => n > 0)
          : [];
        let legitMilestoneBonus = 0;
        const unionClaimedMs = new Set(prevClaimedMs);
        for (const lv of incomingClaimedMs) {
          if (unionClaimedMs.has(lv)) continue;
          const mDef = LEVEL_MILESTONES.find((m) => m.level === lv);
          if (mDef && lv <= maxLegitLevelForMs) {
            unionClaimedMs.add(lv);
            legitMilestoneBonus += Math.max(0, Number(mDef.rewardCoins) || 0);
          }
        }
        if (unionClaimedMs.size > 0 || (mergedProfile.levelMilestones && typeof mergedProfile.levelMilestones === 'object')) {
          mergedProfile.levelMilestones = {
            ...(mergedProfile.levelMilestones && typeof mergedProfile.levelMilestones === 'object'
              ? mergedProfile.levelMilestones
              : {}),
            claimedLevels: Array.from(unionClaimedMs).sort((a, b) => a - b),
          };
        }

        const prevBreakdown = computeNetWorthBreakdown(prevProfile, {
          removedVehicleSet: REMOVED_PLAYER_VEHICLE_SET,
          resolveVehiclePrice: (vid) => (Object.hasOwn(VEHICLE_PRICES, vid) ? VEHICLE_PRICES[vid] : 0),
        });
        const nextBreakdown = computeNetWorthBreakdown(mergedProfile, {
          removedVehicleSet: REMOVED_PLAYER_VEHICLE_SET,
          resolveVehiclePrice: (vid) => (Object.hasOwn(VEHICLE_PRICES, vid) ? VEHICLE_PRICES[vid] : 0),
        });

        // 仅真正的新手引导期给予宽限（不再误用 save_revision <= 4，避免老号永久享受放宽）
        // 按实测满改 Lv.5 摆摊 + 热点 + 爆单 + 现做急单 + 垂钓/任务并发收益校准（合法最高约 ¥50k–¥85k/时，外挂改币/刷车通常单次 +¥20k–¥1M）
        const isStarterGrace =
          !existing?.progress?.initialized ||
          (prevBreakdown.totalNetWorth < 10000 && accountAgeMs <= 45 * 60 * 1000);
        const rollingCap = Math.round(Math.min(120000, 8000 + Math.ceil((elapsedSec / 60) * 1400)) * econMult);
        const baseMaxAllowedGain = isStarterGrace ? Math.max(Math.round(12000 * econMult), rollingCap) : rollingCap;
        const maxAllowedGain = baseMaxAllowedGain + legitMilestoneBonus;
        const deltaNetWorth = nextBreakdown.totalNetWorth - prevBreakdown.totalNetWorth;
        const countableNwGain = Math.max(0, deltaNetWorth - legitMilestoneBonus);

        // 1 小时累计滚动桶（严格读取服务端权威 _econBucket，按全服倍率自适应，避免误杀满级摆摊与肝帝玩家）
        const rawBucket = serverPrevState._econBucket && typeof serverPrevState._econBucket === 'object'
          ? serverPrevState._econBucket
          : null;
        const bucketExpired = !rawBucket || !Number.isFinite(Number(rawBucket.startAt)) || (now - Number(rawBucket.startAt) >= 3600_000);
        const bucket = bucketExpired
          ? { startAt: now, gainedNw: 0, gainedXp: 0 }
          : {
              startAt: Number(rawBucket.startAt),
              gainedNw: Math.max(0, Number(rawBucket.gainedNw) || 0),
              gainedXp: Math.max(0, Number(rawBucket.gainedXp) || 0),
            };
        const hourlyNwCap = Math.round(120000 * econMult);
        const hourlyXpCap = 15000;

        const nwSpikeSingle = deltaNetWorth > maxAllowedGain;
        const nwSpikeHourly = countableNwGain > 0 && (bucket.gainedNw + countableNwGain) > hourlyNwCap;
        const nwSpike = nwSpikeSingle || nwSpikeHourly;

        const xpSpikeSingle = deltaXp > maxAllowedXp;
        const xpSpikeHourly = deltaXp > 0 && (bucket.gainedXp + deltaXp) > hourlyXpCap;
        const levelTamper = incomingLevel > Math.max(prevLevel, expectedLevelFromXp);
        const xpSpike = xpSpikeSingle || xpSpikeHourly || levelTamper;

        if (nwSpike || xpSpike) {
          clamped = true;
          anomalyKind = nwSpike && xpSpike
            ? 'net_worth_and_xp_spike'
            : (nwSpike ? 'net_worth_spike' : 'xp_spike');

          const prevVehSet = new Set(Array.isArray(prevProfile.unlockedVehicles) ? prevProfile.unlockedVehicles : []);
          const addedVehicles = (Array.isArray(mergedProfile.unlockedVehicles) ? mergedProfile.unlockedVehicles : [])
            .filter((v) => v && !prevVehSet.has(v));

          if (nwSpike) {
            // 回正全部核心经济字段至服务端权威状态，同时保留无害的外观/教学/学校打卡/位置字段
            const cloneField = (val) => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));
            mergedProfile.coins = prevProfile.coins;
            mergedProfile.unlockedVehicles = cloneField(prevProfile.unlockedVehicles);
            mergedProfile.rentals = cloneField(prevProfile.rentals);
            mergedProfile.ninebotMods = cloneField(prevProfile.ninebotMods);
            mergedProfile.vehicleMods = cloneField(prevProfile.vehicleMods);
            mergedProfile.ownedPlates = cloneField(prevProfile.ownedPlates);
            mergedProfile.activePlates = cloneField(prevProfile.activePlates);
            mergedProfile.wardrobeOwned = cloneField(prevProfile.wardrobeOwned);
            mergedProfile.equippedCosmetics = cloneField(prevProfile.equippedCosmetics);
            mergedProfile.pets = cloneField(prevProfile.pets);
            mergedProfile.drone = cloneField(prevProfile.drone);
            mergedProfile.properties = cloneField(prevProfile.properties);
            mergedProfile.watercraft = cloneField(prevProfile.watercraft);
            mergedProfile.fishingGear = cloneField(prevProfile.fishingGear);
            mergedProfile.buskingGear = cloneField(prevProfile.buskingGear);
            mergedProfile.levelMilestones = cloneField(prevProfile.levelMilestones);
            mergedProfile.scenicStamps = cloneField(prevProfile.scenicStamps);
            mergedProfile.ownedShops = [];
            mergedProfile.inventory = cloneField(prevProfile.inventory);
            mergedProfile.coupons = cloneField(prevProfile.coupons);
          } else if (countableNwGain > 0) {
            bucket.gainedNw += countableNwGain;
          }

          if (xpSpike) {
            mergedProfile.xp = prevXp;
            mergedProfile.level = Math.max(1 + Math.floor(prevXp / 200), prevLevel);
          } else if (deltaXp > 0) {
            bucket.gainedXp += deltaXp;
          }

          extraState._econBucket = bucket;

          const details = {
            source: String(payload.source || 'profile_save').slice(0, 32),
            prevCoins: prevBreakdown.coins,
            incomingCoins: nextBreakdown.coins,
            prevGarageValue: prevBreakdown.garageValue,
            incomingGarageValue: nextBreakdown.garageValue,
            addedVehicles,
            legitMilestoneBonus,
            prevXp,
            incomingXp,
            deltaXp,
            maxAllowedXp,
            levelTamper,
            nwSpikeSingle,
            nwSpikeHourly,
            bucketGainedNw: bucket.gainedNw,
            hourlyNwCap,
          };

          try {
            db.prepare(`
              INSERT INTO economy_anomaly_logs (
                user_id, resident_no, username, kind,
                prev_net_worth, incoming_net_worth, delta_net_worth, max_allowed,
                elapsed_sec, details_json, ip, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              userId,
              user.residentNo || '',
              user.username || '',
              anomalyKind,
              prevBreakdown.totalNetWorth,
              nextBreakdown.totalNetWorth,
              deltaNetWorth,
              nwSpikeHourly && !nwSpikeSingle ? hourlyNwCap : maxAllowedGain,
              Math.round(elapsedSec * 10) / 10,
              JSON.stringify(details),
              String(payload.ip || '').slice(0, 64),
              now
            );
          } catch (logErr) {
            console.warn('[SqliteStore] Failed to log economy anomaly:', logErr?.message || logErr);
          }
        } else {
          if (countableNwGain > 0) bucket.gainedNw += countableNwGain;
          if (deltaXp > 0) bucket.gainedXp += deltaXp;
          extraState._econBucket = bucket;
        }
      }

      if (!clamped && incomingProfile && typeof payload.writeId === 'string' && /^[a-f0-9]{32}$/.test(payload.writeId)) {
        extraState._profileWrite = { id: payload.writeId, revision: nextSaveRev, coins: mergedProfile.coins };
      }
      persistSaveRow({
        userId,
        x: nextX,
        y: nextY,
        z: nextZ,
        yaw: nextYaw,
        vehicleId: nextVehicleId,
        mode: nextMode,
        stateJson: JSON.stringify(extraState),
        profile: mergedProfile,
        saveRevision: incomingProfile ? nextSaveRev : null,
        updatedAt: now,
      });

      stripPhotoMarkerInMemory(mergedProfile);
      stmtUpdateUserMeta.run(user.role, user.infiniteCoins ? 1 : 0, now, userId);

      if (incomingProfile && !user.leaderboardBanned) {
        syncNetWorthLeaderboard(userId, mergedProfile, {
          now,
          user,
          prevProfile: existing?.progress || null,
        });
        syncProgressGameplayAllBests(userId, mergedProfile, {
          now,
          user,
          prevProfile: existing?.progress || null,
        });
      }

      const returnedProfile = clamped ? rehydrateAccountProfile(userId, { ...mergedProfile }) : mergedProfile;

      return {
        ok: true,
        clamped,
        anomalyKind: clamped ? anomalyKind : '',
        userId,
        x: nextX,
        y: nextY,
        z: nextZ,
        yaw: nextYaw,
        vehicleId: nextVehicleId,
        mode: nextMode,
        state: extraState,
        profile: returnedProfile,
        progress: mergedProfile,
        saveRevision: nextSaveRev,
        updatedAt: now,
      };
    });
  }

  function batchUpsertRealtimeStates(entries) {
    assertOpen();
    if (!Array.isArray(entries) || entries.length === 0) {
      return { ok: true, count: 0, savedAt: Date.now() };
    }

    const savedAt = Date.now();
    let count = 0;
    const clampedUsers = [];

    runInTransaction(() => {
      for (const rawEntry of entries) {
        const entry = venueStreetSave(rawEntry);
        if (!entry || typeof entry !== 'object') continue;
        const userId = typeof entry.userId === 'string' ? entry.userId.trim() : '';
        if (!userId) continue;

        const userRow = stmtGetUserById.get(userId);
        if (!userRow) continue;

        const now = Number.isFinite(Number(entry.updatedAt)) ? Math.floor(Number(entry.updatedAt)) : savedAt;
        const hasProgressPatch = entry.progressPatch && typeof entry.progressPatch === 'object';

        if (hasProgressPatch) {
          // 含进度变更时复用完整合并逻辑与反刷币防火墙，保证 residentNo 与经济边界不被破坏
          const res = upsertPlayerSave(userId, {
            x: entry.x,
            y: entry.y,
            z: entry.z,
            yaw: entry.yaw,
            vehicleId: entry.vehicleId,
            mode: entry.mode,
            extraState: entry.state && typeof entry.state === 'object' ? entry.state : undefined,
            progressPatch: entry.progressPatch,
            baseRevision: entry.baseRevision,
            ip: entry.ip || '',
            source: entry.source || 'ws_save',
            updatedAt: now,
          });
          if (res?.clamped) {
            clampedUsers.push({ userId, saveRevision: res.saveRevision, anomalyKind: res.anomalyKind });
          }
          count++;
          continue;
        }

        const x = toFiniteNumberOrNull(entry.x);
        const z = toFiniteNumberOrNull(entry.z);
        const hasCoords = x !== null && z !== null;
        const y = hasCoords ? (toFiniteNumberOrNull(entry.y) ?? 0) : null;
        const yaw = hasCoords ? (toFiniteNumberOrNull(entry.yaw) ?? 0) : toFiniteNumberOrNull(entry.yaw);
        const rawVehicleId = typeof entry.vehicleId === 'string' && entry.vehicleId.length > 0 ? entry.vehicleId : null;
        const vehicleId = sanitizeSavedVehicleId(rawVehicleId);
        const rawMode = typeof entry.mode === 'string' && entry.mode.length > 0 ? entry.mode.slice(0, 32) : null;
        const mode =
          rawVehicleId && REMOVED_PLAYER_VEHICLE_SET.has(rawVehicleId.trim())
            ? 'foot'
            : rawMode;
        let stateJson = null;
        if (entry.state && typeof entry.state === 'object') {
          // 合并并保留服务端原有 _econBucket，杜绝 WS 每 10 秒坐标落盘把 1 小时反刷币桶清零！
          const prevRow = stmtGetSaveStateJson.get(userId);
          const prevSt = prevRow ? parseJsonSafe(prevRow.state_json, {}) : {};
          const mergedSt = { ...prevSt, ...entry.state };
          if (prevSt._profileWrite) mergedSt._profileWrite = prevSt._profileWrite;
          else delete mergedSt._profileWrite;
          if (prevSt._walletRevisions) mergedSt._walletRevisions = prevSt._walletRevisions;
          else delete mergedSt._walletRevisions;
          if (prevSt && typeof prevSt._econBucket === 'object' && prevSt._econBucket) {
            mergedSt._econBucket = prevSt._econBucket;
          } else {
            delete mergedSt._econBucket;
          }
          stateJson = JSON.stringify(mergedSt);
        }

        stmtUpsertRealtimeOnly.run(
          userId,
          hasCoords ? x : null,
          y,
          hasCoords ? z : null,
          yaw,
          vehicleId,
          mode,
          stateJson,
          now,
          mode,
          stateJson
        );
        count++;
      }
    });

    return { ok: true, count, savedAt, clampedUsers };
  }

  // =========================================================================
  // 网上柳州好友社交系统：好友关系、1v1 私聊、市民档案（citizen_meta）
  // =========================================================================
  const stmtGetFriendship = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?');
  const stmtUpsertFriendship = db.prepare(`
    INSERT INTO friendships (user_a, user_b, status, requester_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_a, user_b) DO UPDATE SET
      status = excluded.status,
      requester_id = excluded.requester_id,
      updated_at = excluded.updated_at
  `);
  const stmtDeleteFriendship = db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?');
  const stmtListFriendshipsForUser = db.prepare(`
    SELECT * FROM friendships
    WHERE user_a = ? OR user_b = ?
    ORDER BY updated_at DESC
  `);
  const stmtCountIncomingRequests = db.prepare(`
    SELECT COUNT(*) AS cnt FROM friendships
    WHERE (user_a = ? OR user_b = ?) AND status = 'pending' AND requester_id != ?
  `);

  const stmtInsertDm = db.prepare(`
    INSERT INTO direct_messages (id, from_id, from_nick, to_id, text, read_at, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  const stmtListDmsPair = db.prepare(`
    SELECT id, from_id, from_nick, to_id, text, read_at, created_at
    FROM direct_messages
    WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
    ORDER BY created_at DESC
    LIMIT ?
  `);
  const stmtMarkDmsRead = db.prepare(`
    UPDATE direct_messages
    SET read_at = ?
    WHERE from_id = ? AND to_id = ? AND read_at = 0
  `);
  const stmtCountUnreadDms = db.prepare(`
    SELECT COUNT(*) AS cnt FROM direct_messages
    WHERE to_id = ? AND read_at = 0
  `);
  const stmtCountUnreadDmsBySender = db.prepare(`
    SELECT from_id, COUNT(*) AS cnt FROM direct_messages
    WHERE to_id = ? AND read_at = 0
    GROUP BY from_id
  `);
  const stmtLastDmForPair = db.prepare(`
    SELECT text, created_at, from_id FROM direct_messages
    WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
    ORDER BY created_at DESC
    LIMIT 1
  `);

  const stmtGetCitizenMeta = db.prepare('SELECT * FROM citizen_meta WHERE user_id = ?');
  const stmtUpsertCitizenMeta = db.prepare(`
    INSERT INTO citizen_meta (user_id, bio, home_school, title, lease_signed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      bio = excluded.bio,
      home_school = excluded.home_school,
      title = excluded.title,
      lease_signed = excluded.lease_signed,
      updated_at = excluded.updated_at
  `);
  const USER_SUMMARY_SCALAR_SELECT = `
    SELECT
      u.id,
      u.username,
      u.username_flagged,
      u.resident_no,
      u.role,
      p.nickname AS p_nickname,
      p.bio AS p_bio,
      p.home_school AS p_home_school,
      p.title AS p_title,
      p.lease_signed AS p_lease_signed,
      p.x,
      p.y,
      p.z,
      p.vehicle_id,
      COALESCE(json_extract(p.progress_json, '$.equippedCosmetics.friendCard'), '') AS p_friend_card,
      COALESCE(json_extract(p.progress_json, '$.equippedCosmetics.titleFrame'), '') AS p_title_frame,
      COALESCE(json_extract(p.progress_json, '$.properties.openForVisit'), 0) AS p_open_visit,
      COALESCE(json_extract(p.progress_json, '$.properties.primaryId'), 'apt_1802') AS p_primary_prop,
      cm.bio,
      cm.home_school,
      cm.title,
      cm.lease_signed
    FROM users u
    LEFT JOIN player_saves p ON p.user_id = u.id
    LEFT JOIN citizen_meta cm ON cm.user_id = u.id
  `;
  const stmtGetUserSummaryLight = db.prepare(`
    ${USER_SUMMARY_SCALAR_SELECT}
    WHERE u.id = ?
  `);
  const stmtListDirectoryUsers = db.prepare(`
    ${USER_SUMMARY_SCALAR_SELECT}
    WHERE u.id != ?
    ORDER BY u.last_login_at DESC, u.updated_at DESC
    LIMIT 120
  `);
  const stmtSearchDirectoryUsers = db.prepare(`
    ${USER_SUMMARY_SCALAR_SELECT}
    WHERE u.id != ?
      AND (
        LOWER(COALESCE(p.nickname, '')) LIKE ?
        OR LOWER(COALESCE(u.resident_no, '')) LIKE ?
        OR LOWER(COALESCE(u.username, '')) LIKE ?
      )
    ORDER BY u.last_login_at DESC, u.updated_at DESC
    LIMIT 120
  `);
  const stmtBatchLastDmForUser = db.prepare(`
    SELECT peer_id, text, created_at
    FROM (
      SELECT
        CASE WHEN from_id = ? THEN to_id ELSE from_id END AS peer_id,
        text,
        created_at,
        ROW_NUMBER() OVER (
          PARTITION BY CASE WHEN from_id = ? THEN to_id ELSE from_id END
          ORDER BY created_at DESC
        ) AS rn
      FROM direct_messages
      WHERE from_id = ? OR to_id = ?
    )
    WHERE rn = 1
  `);

  function canonicalPair(id1, id2) {
    const a = String(id1 || '').trim();
    const b = String(id2 || '').trim();
    return a < b ? [a, b] : [b, a];
  }

  function getAcceptedFriendIds(userId) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return [];
    const rows = stmtListFriendshipsForUser.all(uid, uid);
    const ids = [];
    for (const r of rows) {
      if (r.status !== 'accepted') continue;
      ids.push(r.user_a === uid ? r.user_b : r.user_a);
    }
    return ids;
  }

  function areFriends(userA, userB) {
    assertOpen();
    if (!userA || !userB || userA === userB) return false;
    const [a, b] = canonicalPair(userA, userB);
    const row = stmtGetFriendship.get(a, b);
    return Boolean(row && row.status === 'accepted');
  }

  function getCitizenMeta(userId) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) {
      return { userId: '', bio: '', homeSchool: '', title: '柳州新市民', leaseSigned: true, updatedAt: 0 };
    }
    const row = stmtGetCitizenMeta.get(uid);
    if (!row) {
      return { userId: uid, bio: '', homeSchool: '', title: '柳州新市民', leaseSigned: true, updatedAt: 0 };
    }
    return {
      userId: row.user_id,
      bio: row.bio || '',
      homeSchool: row.home_school || '',
      title: row.title || '柳州新市民',
      leaseSigned: true,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function mapScalarUserSummaryRow(r, onlineMap = null) {
    if (!r) return null;
    const live = onlineMap && typeof onlineMap.get === 'function' ? onlineMap.get(r.id) : null;
    const flagged = Number(r.username_flagged) === 1 || /^1[3-9]\d{9}$/.test(String(r.username || ''));
    const safeFallback = flagged ? makeSafeResidentName(r.resident_no, r.id) : r.username;
    const nick = (live?.nick) || (typeof r.p_nickname === 'string' && r.p_nickname.trim()) || safeFallback;
    return {
      userId: r.id,
      username: flagged ? nick : r.username,
      nick,
      residentNo: r.resident_no || '',
      bio: r.bio || r.p_bio || '',
      homeSchool: r.home_school || r.p_home_school || '',
      title: r.title || r.p_title || '柳州新市民',
      leaseSigned: Number(r.lease_signed) === 1 || Number(r.p_lease_signed) === 1,
      online: Boolean(live?.online),
      peerId: live?.peerId || '',
      x: live ? live.x : toFiniteNumberOrNull(r.x),
      y: live ? live.y : toFiniteNumberOrNull(r.y),
      z: live ? live.z : toFiniteNumberOrNull(r.z),
      vehicle: live ? sanitizeSavedVehicleId(live.vehicle) : sanitizeSavedVehicleId(r.vehicle_id),
      watercraftId: live?.watercraftId || '',
      activeYacht: Boolean(live?.activeYacht),
      homeKey: live?.homeKey || '',
      openHomePropertyId:
        live?.openHomePropertyId ||
        (Number(r.p_open_visit) === 1 && typeof r.p_primary_prop === 'string' && r.p_primary_prop.trim()
          ? r.p_primary_prop.trim()
          : ''),
      friendCard: live?.friendCard || (typeof r.p_friend_card === 'string' ? r.p_friend_card.trim() : ''),
      titleFrame: live?.titleFrame || (typeof r.p_title_frame === 'string' ? r.p_title_frame.trim() : ''),
    };
  }

  function resolveUserSummary(userId, onlineMap = null) {
    if (!userId || typeof userId !== 'string') return null;
    const row = stmtGetUserSummaryLight.get(userId);
    return mapScalarUserSummaryRow(row, onlineMap);
  }

  function batchResolveUserSummaries(userIds, onlineMap = null) {
    const map = new Map();
    if (!Array.isArray(userIds) || userIds.length === 0) return map;
    const uniqueIds = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0)));
    const CHUNK_SIZE = 200;
    for (let offset = 0; offset < uniqueIds.length; offset += CHUNK_SIZE) {
      const slice = uniqueIds.slice(offset, offset + CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = db.prepare(`
        ${USER_SUMMARY_SCALAR_SELECT}
        WHERE u.id IN (${placeholders})
      `).all(...slice);
      for (const r of rows) {
        const summary = mapScalarUserSummaryRow(r, onlineMap);
        if (summary) map.set(r.id, summary);
      }
    }
    return map;
  }

  function getFriendsData(userId, onlineMap = null, { query = '' } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) {
      return { friends: [], incomingRequests: [], outgoingRequests: [], directory: [] };
    }
    const cleanQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const rows = stmtListFriendshipsForUser.all(uid, uid);
    const unreadRows = stmtCountUnreadDmsBySender.all(uid);
    const unreadBySender = new Map(unreadRows.map((r) => [r.from_id, Number(r.cnt) || 0]));

    // 单次批量标量查询所有好友/申请方摘要 + 单次窗口函数查询全部会话最新私信，彻底消除 N+1 与大 JSON 解析
    const peerIds = rows.map((r) => (r.user_a === uid ? r.user_b : r.user_a));
    const summaryMap = batchResolveUserSummaries(peerIds, onlineMap);
    const lastDmByPeer = new Map();
    if (rows.some((r) => r.status === 'accepted')) {
      const lastDmRows = stmtBatchLastDmForUser.all(uid, uid, uid, uid);
      for (const dm of lastDmRows) {
        lastDmByPeer.set(dm.peer_id, dm);
      }
    }

    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];
    const relationByUser = new Map();

    for (const r of rows) {
      const peerId = r.user_a === uid ? r.user_b : r.user_a;
      const summary = summaryMap.get(peerId);
      if (!summary) continue;

      if (r.status === 'accepted') {
        relationByUser.set(peerId, 'friend');
        const lastDm = lastDmByPeer.get(peerId) || null;
        const unreadCnt = unreadBySender.get(peerId) || 0;
        friends.push({
          ...summary,
          id: summary.userId,
          nickname: summary.nick,
          unreadCount: unreadCnt,
          unreadDmCount: unreadCnt,
          lastMessage: lastDm?.text || '',
          lastMessageAt: Number(lastDm?.created_at) || 0,
          relation: 'friend',
          sinceAt: Number(r.updated_at) || Number(r.created_at) || 0,
        });
      } else if (r.status === 'pending') {
        if (r.requester_id === uid) {
          relationByUser.set(peerId, 'pending_out');
          outgoingRequests.push({
            ...summary,
            relation: 'pending_out',
            requestedAt: Number(r.created_at) || 0,
          });
        } else {
          relationByUser.set(peerId, 'pending_in');
          incomingRequests.push({
            ...summary,
            relation: 'pending_in',
            requestedAt: Number(r.created_at) || 0,
          });
        }
      }
    }

    friends.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || b.lastMessageAt - a.lastMessageAt);

    const likePattern = cleanQuery ? `%${cleanQuery}%` : '';
    const dirRows = cleanQuery
      ? stmtSearchDirectoryUsers.all(uid, likePattern, likePattern, likePattern)
      : stmtListDirectoryUsers.all(uid);
    const directory = [];
    for (const r of dirRows) {
      if (relationByUser.get(r.id) === 'friend') continue;
      const summary = mapScalarUserSummaryRow(r, onlineMap);
      if (!summary) continue;
      const flagged = Number(r.username_flagged) === 1 || /^1[3-9]\d{9}$/.test(String(r.username || ''));

      if (cleanQuery) {
        const nickHit = String(summary.nick || '').toLowerCase().includes(cleanQuery);
        const resHit = String(r.resident_no || '').toLowerCase().includes(cleanQuery);
        const userHit = !flagged && String(r.username || '').toLowerCase().includes(cleanQuery);
        if (!nickHit && !resHit && !userHit) continue;
      }

      directory.push({
        ...summary,
        relation: relationByUser.get(r.id) || 'none',
      });
    }
    directory.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));

    return {
      friends,
      incomingRequests,
      outgoingRequests,
      directory: directory.length > 40 ? directory.slice(0, 40) : directory,
    };
  }

  function requestFriend(fromId, targetId) {
    assertOpen();
    const from = typeof fromId === 'string' ? fromId.trim() : '';
    const rawTarget = typeof targetId === 'string' ? targetId.trim() : '';
    if (!from || !rawTarget) return { ok: false, status: 400, error: '无效好友目标' };
    const targetRow = stmtGetUserById.get(rawTarget) || stmtGetUserByResidentNo.get(rawTarget);
    if (!targetRow) return { ok: false, status: 404, error: '未找到该柳州市民' };
    const target = targetRow.id;
    if (from === target) return { ok: false, status: 400, error: '不能添加自己为好友' };

    const [a, b] = canonicalPair(from, target);
    const existing = stmtGetFriendship.get(a, b);
    const now = Date.now();
    if (existing && existing.status === 'accepted') {
      return { ok: true, status: 'accepted', alreadyFriends: true, fromId: from, targetId: target, targetUserId: target };
    }
    if (existing && existing.status === 'pending' && existing.requester_id === target) {
      stmtUpsertFriendship.run(a, b, 'accepted', target, existing.created_at, now);
      return { ok: true, status: 'accepted', alreadyFriends: false, fromId: from, targetId: target, targetUserId: target };
    }
    const alreadyPending = Boolean(existing && existing.status === 'pending' && existing.requester_id === from);
    stmtUpsertFriendship.run(a, b, 'pending', from, existing?.created_at || now, now);
    return {
      ok: true,
      status: 'pending',
      alreadyFriends: false,
      alreadyPending,
      fromId: from,
      targetId: target,
      targetUserId: target,
    };
  }

  function respondFriend(userId, requesterId, accept) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const reqId = typeof requesterId === 'string' ? requesterId.trim() : '';
    if (!uid || !reqId || uid === reqId) return { ok: false, status: 400, error: '无效好友申请' };

    const [a, b] = canonicalPair(uid, reqId);
    const existing = stmtGetFriendship.get(a, b);
    if (!existing) return { ok: false, status: 404, error: '好友申请不存在' };
    if (existing.status === 'accepted') {
      return { ok: true, status: 'accepted', requesterId: reqId, userId: uid };
    }
    if (existing.requester_id !== reqId) {
      return { ok: false, status: 400, error: '无法处理自己发出的申请' };
    }
    const now = Date.now();
    if (accept) {
      stmtUpsertFriendship.run(a, b, 'accepted', reqId, existing.created_at, now);
      return { ok: true, status: 'accepted', requesterId: reqId, userId: uid };
    }
    stmtDeleteFriendship.run(a, b);
    return { ok: true, status: 'declined', requesterId: reqId, userId: uid };
  }

  function removeFriend(userId, targetId) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const target = typeof targetId === 'string' ? targetId.trim() : '';
    if (!uid || !target || uid === target) {
      return { ok: false, status: 400, error: '无效好友目标' };
    }
    const [a, b] = canonicalPair(uid, target);
    const existing = stmtGetFriendship.get(a, b);
    if (!existing) {
      return { ok: false, status: 404, error: '好友关系不存在' };
    }
    stmtDeleteFriendship.run(a, b);
    return { ok: true, removed: true, userId: uid, targetId: target };
  }

  function listDirectMessages(userId, peerId, limit = 60) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const pid = typeof peerId === 'string' ? peerId.trim() : '';
    if (!uid || !pid) return [];
    const safeLimit = Math.max(1, Math.min(120, Math.floor(Number(limit) || 60)));
    const now = Date.now();
    stmtMarkDmsRead.run(now, pid, uid);
    const rows = stmtListDmsPair.all(uid, pid, pid, uid, safeLimit);
    return rows
      .reverse()
      .map((r) => ({
        id: r.id,
        fromId: r.from_id,
        fromNick: r.from_nick,
        toId: r.to_id,
        text: r.text,
        readAt: Number(r.read_at) || 0,
        createdAt: Number(r.created_at) || 0,
      }));
  }

  function sendDirectMessage(fromId, fromNick, toId, text) {
    assertOpen();
    const from = typeof fromId === 'string' ? fromId.trim() : '';
    const to = typeof toId === 'string' ? toId.trim() : '';
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 300) : '';
    if (!from || !to || from === to) return { ok: false, status: 400, error: '无效私聊对象' };
    if (!cleanText) return { ok: false, status: 400, error: '消息内容不能为空' };
    if (!stmtGetUserById.get(to)) return { ok: false, status: 404, error: '接收方市民不存在' };

    const id = `dm_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const nick = String(fromNick || from).slice(0, 24);
    stmtInsertDm.run(id, from, nick, to, cleanText, now);
    return {
      ok: true,
      message: {
        id,
        fromId: from,
        fromNick: nick,
        toId: to,
        text: cleanText,
        readAt: 0,
        createdAt: now,
      },
    };
  }

  function getUnreadCounts(userId) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { dm: 0, dmUnread: 0, friends: 0, friendRequests: 0, byPeer: {}, total: 0 };
    const dmUnread = Number(stmtCountUnreadDms.get(uid)?.cnt || 0);
    const friendRequests = Number(stmtCountIncomingRequests.get(uid, uid, uid)?.cnt || 0);
    const byPeerRows = stmtCountUnreadDmsBySender.all(uid);
    const byPeer = {};
    for (const r of byPeerRows) {
      if (r.from_id) byPeer[r.from_id] = Number(r.cnt) || 0;
    }
    return {
      dm: dmUnread,
      dmUnread,
      friends: friendRequests,
      friendRequests,
      byPeer,
      total: dmUnread + friendRequests,
    };
  }

  // =========================================================================
  // 全城真实排行榜（SQLite 持久化 · 6 大玩法 / 7 内部榜单 · 总榜/本周榜 · 全服/好友）
  // =========================================================================
  const stmtGetLbEntry = db.prepare(`
    SELECT board_id, sub_key, period_key, user_id, score, tie_breaker, meta_json, updated_at
    FROM leaderboard_entries
    WHERE board_id = ? AND sub_key = ? AND period_key = ? AND user_id = ?
  `);
  const stmtUpsertLbEntry = db.prepare(`
    INSERT INTO leaderboard_entries (
      board_id, sub_key, period_key, user_id, score, tie_breaker, meta_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(board_id, sub_key, period_key, user_id) DO UPDATE SET
      score = excluded.score,
      tie_breaker = excluded.tie_breaker,
      meta_json = excluded.meta_json,
      updated_at = excluded.updated_at
  `);
  const stmtUpdateLbMetaOnly = db.prepare(`
    UPDATE leaderboard_entries
    SET meta_json = ?
    WHERE board_id = ? AND sub_key = ? AND period_key = ? AND user_id = ?
  `);
  const stmtDeleteLbEntry = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE board_id = ? AND sub_key = ? AND period_key = ? AND user_id = ?
  `);
  const stmtDeleteLbUserBoard = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE board_id = ? AND user_id = ?
  `);
  const stmtGetLbBaseline = db.prepare(`
    SELECT baseline_value, created_at
    FROM leaderboard_weekly_baselines
    WHERE board_id = ? AND period_key = ? AND user_id = ?
  `);
  const stmtInsertLbBaseline = db.prepare(`
    INSERT OR IGNORE INTO leaderboard_weekly_baselines (
      board_id, period_key, user_id, baseline_value, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `);
  const stmtDeleteLbBaselineUserBoard = db.prepare(`
    DELETE FROM leaderboard_weekly_baselines
    WHERE board_id = ? AND user_id = ?
  `);
  const stmtDeleteAllAuthorNetWorthEntries = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE board_id = 'net_worth'
      AND user_id IN (
        SELECT id FROM users
        WHERE role = 'author' OR infinite_coins = 1 OR LOWER(username_key) = 'xiexiong'
      )
  `);
  const stmtDeleteAllAuthorNetWorthBaselines = db.prepare(`
    DELETE FROM leaderboard_weekly_baselines
    WHERE board_id = 'net_worth'
      AND user_id IN (
        SELECT id FROM users
        WHERE role = 'author' OR infinite_coins = 1 OR LOWER(username_key) = 'xiexiong'
      )
  `);
  const stmtDeleteAllBannedLbEntries = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE user_id IN (SELECT id FROM users WHERE leaderboard_banned = 1)
  `);
  const stmtDeleteAllBannedLbBaselines = db.prepare(`
    DELETE FROM leaderboard_weekly_baselines
    WHERE user_id IN (SELECT id FROM users WHERE leaderboard_banned = 1)
  `);
  const stmtDeleteExcludedLbEntries = db.prepare(`
    DELETE FROM leaderboard_entries
    WHERE EXISTS (
      SELECT 1 FROM leaderboard_exclusions ex
      WHERE ex.board_id = leaderboard_entries.board_id
        AND ex.sub_key = leaderboard_entries.sub_key
        AND (ex.period_key = leaderboard_entries.period_key OR ex.period_key = '*')
        AND ex.user_id = leaderboard_entries.user_id
    )
  `);
  const stmtCheckLbExcluded = db.prepare(`
    SELECT 1 AS hit FROM leaderboard_exclusions
    WHERE board_id = ? AND sub_key = ? AND (period_key = ? OR period_key = '*') AND user_id = ?
    LIMIT 1
  `);
  const stmtCheckUserLbBanned = db.prepare(`
    SELECT leaderboard_banned FROM users WHERE id = ?
  `);

  function isLeaderboardExcluded(boardId, subKey, periodKey, userId) {
    if (!boardId || !userId) return false;
    return Boolean(stmtCheckLbExcluded.get(boardId, subKey || '', periodKey || 'all', userId));
  }

  function isUserLeaderboardBanned(userId, userObj = null) {
    if (userObj && typeof userObj === 'object' && 'leaderboardBanned' in userObj) {
      return Boolean(userObj.leaderboardBanned);
    }
    if (!userId) return false;
    const row = stmtCheckUserLbBanned.get(userId);
    return Number(row?.leaderboard_banned) === 1;
  }

  const stmtListUsersWithSavesForLbBatch = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.username_key,
      u.role,
      u.infinite_coins,
      u.leaderboard_banned,
      u.resident_no,
      u.created_at,
      u.updated_at,
      p.progress_json,
      p.updated_at AS save_updated_at
    FROM users u
    LEFT JOIN player_saves p ON p.user_id = u.id
    WHERE u.id > ?
    ORDER BY u.id ASC
    LIMIT 200
  `);

  const LB_JOIN_SELECT = `
    SELECT
      e.board_id,
      e.sub_key,
      e.period_key,
      e.user_id,
      e.score,
      e.tie_breaker,
      e.meta_json,
      e.updated_at,
      u.username AS u_username,
      u.username_key AS u_username_key,
      u.username_flagged AS u_username_flagged,
      u.resident_no AS u_resident_no,
      u.role AS u_role,
      u.infinite_coins AS u_infinite_coins,
      p.nickname AS p_name,
      p.title AS p_life_title,
      cm.title AS cm_title
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN player_saves p ON p.user_id = e.user_id
    LEFT JOIN citizen_meta cm ON cm.user_id = e.user_id
  `;
  const NON_AUTHOR_SQL_CLAUSE = "AND u.role != 'author' AND u.infinite_coins = 0 AND LOWER(u.username_key) != 'xiexiong'";
  const NOT_LB_BANNED_SQL_CLAUSE = 'AND u.leaderboard_banned = 0';

  const stmtGetLbEnrichedUserRow = db.prepare(`
    ${LB_JOIN_SELECT}
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ? AND e.user_id = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
  `);
  const stmtQueryLbGlobalDesc = db.prepare(`
    ${LB_JOIN_SELECT}
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
    ORDER BY e.score DESC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC
    LIMIT ?
  `);
  const stmtQueryLbGlobalDescNoAuthor = db.prepare(`
    ${LB_JOIN_SELECT}
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
      ${NON_AUTHOR_SQL_CLAUSE}
    ORDER BY e.score DESC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC
    LIMIT ?
  `);
  const stmtQueryLbGlobalAsc = db.prepare(`
    ${LB_JOIN_SELECT}
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
    ORDER BY e.score ASC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC
    LIMIT ?
  `);
  const stmtCountLbGlobal = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
  `);
  const stmtCountLbGlobalNoAuthor = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
      ${NON_AUTHOR_SQL_CLAUSE}
  `);
  const stmtCountAheadGlobalDesc = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
      AND (
        e.score > ?
        OR (e.score = ? AND e.tie_breaker > ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at < ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at = ? AND e.user_id < ?)
      )
  `);
  const stmtCountAheadGlobalDescNoAuthor = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
      ${NON_AUTHOR_SQL_CLAUSE}
      AND (
        e.score > ?
        OR (e.score = ? AND e.tie_breaker > ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at < ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at = ? AND e.user_id < ?)
      )
  `);
  const stmtCountAheadGlobalAsc = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM leaderboard_entries e
    JOIN users u ON u.id = e.user_id
    WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
      ${NOT_LB_BANNED_SQL_CLAUSE}
      AND (
        e.score < ?
        OR (e.score = ? AND e.tie_breaker > ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at < ?)
        OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at = ? AND e.user_id < ?)
      )
  `);

  function resolveOnlineStatus(userId, onlineSource) {
    if (!onlineSource) return { online: false, liveNick: '' };
    if (typeof onlineSource.get === 'function') {
      const live = onlineSource.get(userId);
      if (!live) return { online: false, liveNick: '' };
      if (typeof live === 'object') {
        return {
          online: Boolean(live.online !== false),
          liveNick: typeof live.nick === 'string' ? live.nick.trim() : '',
        };
      }
      return { online: Boolean(live), liveNick: '' };
    }
    if (typeof onlineSource.has === 'function') {
      return { online: Boolean(onlineSource.has(userId)), liveNick: '' };
    }
    if (typeof onlineSource === 'function') {
      return { online: Boolean(onlineSource(userId)), liveNick: '' };
    }
    return { online: false, liveNick: '' };
  }

  function formatLeaderboardRow(row, rank, { viewerId = '', friendIdSet = null, onlineSource = null } = {}) {
    if (!row) return null;
    const author = isAuthorAccount({
      username_key: row.u_username_key,
      role: row.u_role,
      infinite_coins: row.u_infinite_coins,
    });
    const flagged = Number(row.u_username_flagged) === 1 || /^1[3-9]\d{9}$/.test(String(row.u_username || ''));
    const safeFallback = flagged ? makeSafeResidentName(row.u_resident_no, row.user_id) : (row.u_username || row.user_id);
    const { online, liveNick } = resolveOnlineStatus(row.user_id, onlineSource);
    const nick = liveNick
      || (typeof row.p_name === 'string' && row.p_name.trim())
      || safeFallback;
    const title = (typeof row.cm_title === 'string' && row.cm_title.trim())
      || (typeof row.p_life_title === 'string' && row.p_life_title.trim())
      || '柳州新市民';
    return {
      rank,
      userId: row.user_id,
      nick,
      residentNo: row.u_resident_no || '',
      title,
      score: Number(row.score),
      tieBreaker: Number(row.tie_breaker) || 0,
      meta: parseJsonSafe(row.meta_json, {}),
      updatedAt: Number(row.updated_at) || 0,
      isAuthor: author,
      isMe: Boolean(viewerId && row.user_id === viewerId),
      isFriend: Boolean(viewerId && friendIdSet && friendIdSet.has(row.user_id)),
      online,
    };
  }

  function upsertBestMaxEntry(boardId, subKey, periodKey, userId, score, tieBreaker, metaObj, now) {
    if (isLeaderboardExcluded(boardId, subKey, periodKey, userId)) {
      return { isNewBest: false, excluded: true, score: 0, tieBreaker: 0, updatedAt: now };
    }
    const existing = stmtGetLbEntry.get(boardId, subKey, periodKey, userId);
    const isBetter = !existing
      || score > Number(existing.score)
      || (score === Number(existing.score) && tieBreaker > Number(existing.tie_breaker));
    if (isBetter) {
      stmtUpsertLbEntry.run(
        boardId,
        subKey,
        periodKey,
        userId,
        score,
        tieBreaker,
        JSON.stringify(metaObj || {}),
        now
      );
      return { isNewBest: true, score, tieBreaker, updatedAt: now };
    }
    return {
      isNewBest: false,
      score: Number(existing.score),
      tieBreaker: Number(existing.tie_breaker) || 0,
      updatedAt: Number(existing.updated_at) || now,
    };
  }

  function upsertBestMinRiverRushEntry(periodKey, userId, score, tieBreaker, mode, falls, now) {
    if (isLeaderboardExcluded('river_rush', '', periodKey, userId)) {
      return { isNewBest: false, excluded: true, score: 0, tieBreaker: 0, meta: {}, updatedAt: now };
    }
    const existing = stmtGetLbEntry.get('river_rush', '', periodKey, userId);
    if (!existing) {
      const meta = { mode, falls, clears: 1, zeroFall: falls === 0 };
      stmtUpsertLbEntry.run('river_rush', '', periodKey, userId, score, tieBreaker, JSON.stringify(meta), now);
      return { isNewBest: true, score, tieBreaker, meta, updatedAt: now };
    }
    const prevMeta = parseJsonSafe(existing.meta_json, {});
    const prevClears = Math.max(1, Math.floor(Number(prevMeta.clears) || 1));
    const nextClears = prevClears + 1;
    const isBetter = score < Number(existing.score)
      || (score === Number(existing.score) && tieBreaker > Number(existing.tie_breaker));
    if (isBetter) {
      const nextMeta = { ...prevMeta, mode, falls, clears: nextClears, zeroFall: falls === 0 };
      stmtUpsertLbEntry.run('river_rush', '', periodKey, userId, score, tieBreaker, JSON.stringify(nextMeta), now);
      return { isNewBest: true, score, tieBreaker, meta: nextMeta, updatedAt: now };
    }
    const nextMeta = { ...prevMeta, clears: nextClears };
    stmtUpdateLbMetaOnly.run(JSON.stringify(nextMeta), 'river_rush', '', periodKey, userId);
    return {
      isNewBest: false,
      score: Number(existing.score),
      tieBreaker: Number(existing.tie_breaker) || 0,
      meta: nextMeta,
      updatedAt: Number(existing.updated_at) || now,
    };
  }

  function syncNetWorthLeaderboard(
    userId,
    profile,
    { now = Date.now(), entryTimestamp = null, user = null, prevProfile = null } = {}
  ) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return null;
    const resolvedUser = user || getUserById(uid);
    if (!resolvedUser) return null;

    if (isAuthorAccount(resolvedUser)) {
      stmtDeleteLbUserBoard.run('net_worth', uid);
      stmtDeleteLbBaselineUserBoard.run('net_worth', uid);
      return { excluded: true, reason: 'author_infinite_coins' };
    }
    if (isUserLeaderboardBanned(uid, resolvedUser)) {
      stmtDeleteLbUserBoard.run('net_worth', uid);
      stmtDeleteLbBaselineUserBoard.run('net_worth', uid);
      return { excluded: true, reason: 'leaderboard_banned' };
    }

    const nw = computeNetWorthFromProfile(profile);
    const { weekKey, weekStartAt } = getShanghaiWeekInfo(now);
    const ts = Number.isFinite(Number(entryTimestamp)) && Number(entryTimestamp) > 0
      ? Math.floor(Number(entryTimestamp))
      : now;

    let baselineRow = stmtGetLbBaseline.get('net_worth', weekKey, uid);
    let baselineValue;
    if (!baselineRow) {
      if (Number(resolvedUser.createdAt) >= weekStartAt) {
        baselineValue = STARTING_COINS;
      } else if (prevProfile && typeof prevProfile === 'object') {
        baselineValue = computeNetWorthFromProfile(prevProfile).totalNetWorth;
      } else {
        baselineValue = nw.totalNetWorth;
      }
      stmtInsertLbBaseline.run('net_worth', weekKey, uid, baselineValue, now);
    } else {
      baselineValue = Number(baselineRow.baseline_value) || 0;
    }

    const weeklyGain = Math.max(0, Math.round(nw.totalNetWorth - baselineValue));
    const meta = {
      totalNetWorth: nw.totalNetWorth,
      coins: nw.coins,
      garageValue: nw.garageValue,
      decorValue: nw.decorValue,
      realEstateValue: nw.realEstateValue || 0,
      vehicleModsAndPlatesValue: nw.vehicleModsAndPlatesValue || 0,
      realEstateAndDecorValue: nw.realEstateAndDecorValue || nw.decorValue,
      wardrobeAndPetValue: nw.wardrobeAndPetValue || 0,
      watercraftAndGearValue: nw.watercraftAndGearValue || 0,
      level: nw.level,
      xp: nw.xp,
      tier: nw.tier || 1,
      tierTitle: nw.tierTitle,
      tierBadge: nw.tierBadge,
      vehicleCount: nw.vehicleCount,
      weeklyGain,
    };
    const metaJson = JSON.stringify(meta);

    if (!isLeaderboardExcluded('net_worth', '', 'all', uid)) {
      const existingAll = stmtGetLbEntry.get('net_worth', '', 'all', uid);
      const allUpdatedAt = existingAll
        && Number(existingAll.score) === nw.totalNetWorth
        && Number(existingAll.tie_breaker) === nw.level
        ? Number(existingAll.updated_at) || ts
        : ts;
      stmtUpsertLbEntry.run('net_worth', '', 'all', uid, nw.totalNetWorth, nw.level, metaJson, allUpdatedAt);
    }

    if (weeklyGain > 0 && !isLeaderboardExcluded('net_worth', '', weekKey, uid)) {
      const existingWeekly = stmtGetLbEntry.get('net_worth', '', weekKey, uid);
      const weeklyUpdatedAt = existingWeekly
        && Number(existingWeekly.score) === weeklyGain
        && Number(existingWeekly.tie_breaker) === nw.level
        ? Number(existingWeekly.updated_at) || now
        : now;
      stmtUpsertLbEntry.run('net_worth', '', weekKey, uid, weeklyGain, nw.level, metaJson, weeklyUpdatedAt);
    } else {
      stmtDeleteLbEntry.run('net_worth', '', weekKey, uid);
    }

    return {
      excluded: false,
      totalNetWorth: nw.totalNetWorth,
      weeklyGain,
      weekKey,
      meta,
    };
  }

  function syncProgressGameplayAllBests(userId, profile, { now = Date.now(), user = null, prevProfile = null } = {}) {
    if (!userId || !profile || typeof profile !== 'object') return;
    if (isUserLeaderboardBanned(userId, user)) return;

    // 1. 同步 speedTrapBests -> speed_trap ('all', subKey & '')（无变化时跳过避免高频存档重复扫库）
    const traps = profile.speedTrapBests;
    const prevTraps = prevProfile && typeof prevProfile === 'object' ? prevProfile.speedTrapBests : undefined;
    const trapsChanged = !prevProfile || JSON.stringify(traps || null) !== JSON.stringify(prevTraps || null);
    if (trapsChanged && traps && typeof traps === 'object' && !Array.isArray(traps)) {
      for (const [rawTrapId, rec] of Object.entries(traps)) {
        const trapId = typeof rawTrapId === 'string' ? rawTrapId.trim() : '';
        if (!VALID_SPEED_TRAP_SUBKEYS.has(trapId)) continue;
        const rawSpeed = rec && typeof rec === 'object' ? Number(rec.speedKmh) : Number(rec);
        if (!Number.isFinite(rawSpeed) || rawSpeed < 22 || rawSpeed > 260) continue;
        const speedKmh = Math.round(rawSpeed * 10) / 10;
        const rawStars = rec && typeof rec === 'object' && Number.isFinite(Number(rec.stars))
          ? Math.floor(Number(rec.stars))
          : (speedKmh >= 65 ? 3 : speedKmh >= 48 ? 2 : speedKmh >= 35 ? 1 : 0);
        const stars = Math.max(0, Math.min(3, rawStars));
        const meta = {
          trapId,
          trapName: SPEED_TRAP_SUBKEY_NAMES[trapId],
          stars,
          vehicleId: typeof rec?.vehicleId === 'string' ? sanitizeLbMetaText(rec.vehicleId, 32) : '',
        };
        upsertBestMaxEntry('speed_trap', trapId, 'all', userId, speedKmh, stars, meta, now);
        upsertBestMaxEntry('speed_trap', '', 'all', userId, speedKmh, stars, meta, now);
      }
    }

    // 2. 同步 fishing.bestWeightById -> fishing_weight ('all')（无变化时跳过）
    const fishing = profile.fishing;
    const prevFishing = prevProfile && typeof prevProfile === 'object' ? prevProfile.fishing : null;
    const fishingChanged = !prevProfile ||
      Number(fishing?.totalCaught || 0) !== Number(prevFishing?.totalCaught || 0) ||
      Object.keys(fishing?.catalog || {}).length !== Object.keys(prevFishing?.catalog || {}).length ||
      JSON.stringify(fishing?.bestWeightById || null) !== JSON.stringify(prevFishing?.bestWeightById || null);
    if (fishingChanged && fishing && typeof fishing === 'object') {
      let bestWeight = 0;
      let bestTie = 0;
      let bestMeta = null;
      const weightsMap = fishing.bestWeightById;
      if (weightsMap && typeof weightsMap === 'object' && !Array.isArray(weightsMap)) {
        for (const [rawFishId, rawW] of Object.entries(weightsMap)) {
          const fishId = typeof rawFishId === 'string' ? rawFishId.trim() : '';
          if (!fishId || fishId.startsWith('curio_')) continue;
          const def = FISHING_CATALOG_META.get(fishId) || null;
          if (def?.rarity === 'curio') continue;
          const w = Number(rawW);
          if (!Number.isFinite(w) || w < 0.05 || w > 150.0) continue;
          const weightKg = Math.round(w * 100) / 100;
          const rarity = def?.rarity || 'common';
          const tie = FISHING_RARITY_TIE[rarity] || 1;
          if (weightKg > bestWeight || (weightKg === bestWeight && tie > bestTie)) {
            bestWeight = weightKg;
            bestTie = tie;
            bestMeta = {
              fishId,
              fishName: def?.name || fishId,
              rarity,
              spotName: '百里柳江',
            };
          }
        }
      }
      if (bestWeight >= 0.05 && bestMeta) {
        upsertBestMaxEntry('fishing_weight', '', 'all', userId, bestWeight, bestTie, bestMeta, now);
      }

      // 3. 同步 fishing.totalCaught -> fishing_count ('all')
      const totalCaught = Math.floor(Number(fishing.totalCaught) || 0);
      if (Number.isFinite(totalCaught) && totalCaught >= 1 && totalCaught <= 50000) {
        const catalogObj = fishing.catalog && typeof fishing.catalog === 'object' && !Array.isArray(fishing.catalog)
          ? fishing.catalog
          : {};
        const speciesCount = Math.min(30, Object.keys(catalogObj).length);
        const existingWeight = stmtGetLbEntry.get('fishing_weight', '', 'all', userId);
        const bestWeightKg = Math.max(bestWeight, Number(existingWeight?.score) || 0);
        const countMeta = {
          speciesCount,
          bestWeightKg: Math.round(bestWeightKg * 100) / 100,
        };
        upsertBestMaxEntry('fishing_count', '', 'all', userId, totalCaught, speciesCount, countMeta, now);
      }
    }
  }

  function backfillLeaderboardsOnStartup() {
    const now = Date.now();
    // 轻量防复活/作者号清理（均走主键/索引）
    runInTransaction(() => {
      stmtDeleteAllAuthorNetWorthEntries.run();
      stmtDeleteAllAuthorNetWorthBaselines.run();
      stmtDeleteAllBannedLbEntries.run();
      stmtDeleteAllBannedLbBaselines.run();
      stmtDeleteExcludedLbEntries.run();
    });

    // 版本标记门控：已回填过同版本直接跳过全表扫描，防止重启超时与 OOM
    if (getMeta('lb_backfill_version') === LEADERBOARD_BACKFILL_VERSION) {
      return;
    }

    let lastId = '';
    while (true) {
      const rows = stmtListUsersWithSavesForLbBatch.all(lastId);
      if (!rows || rows.length === 0) break;
      runInTransaction(() => {
        for (const r of rows) {
          const user = {
            id: r.id,
            username: r.username,
            usernameKey: r.username_key,
            role: r.role,
            infiniteCoins: Number(r.infinite_coins) === 1,
            leaderboardBanned: Number(r.leaderboard_banned) === 1,
            residentNo: r.resident_no || '',
            createdAt: Number(r.created_at) || 0,
            updatedAt: Number(r.updated_at) || 0,
          };
          if (user.leaderboardBanned) continue;
          const author = isAuthorAccount(user);
          const prog = parseJsonSafe(r.progress_json, {});
          const entryTs = Number(r.save_updated_at) || Number(r.updated_at) || Number(r.created_at) || now;
          if (!author) {
            syncNetWorthLeaderboard(user.id, prog, { now, entryTimestamp: entryTs, user });
          }
          syncProgressGameplayAllBests(user.id, prog, { now: entryTs, user });
        }
      });
      lastId = rows[rows.length - 1].id;
      if (rows.length < 200) break;
    }

    setMeta('lb_backfill_version', LEADERBOARD_BACKFILL_VERSION);
  }

  backfillLeaderboardsOnStartup();

  function computeUserRankInScope({
    boardId,
    subKey,
    periodKey,
    sortOrder,
    excludeAuthor,
    scope,
    allowedIds,
    userRow,
  }) {
    if (!userRow) return null;
    const score = Number(userRow.score);
    const tb = Number(userRow.tie_breaker) || 0;
    const ts = Number(userRow.updated_at) || 0;
    const uid = userRow.user_id;

    if (scope === 'friends') {
      if (!Array.isArray(allowedIds) || allowedIds.length === 0) return null;
      const placeholders = allowedIds.map(() => '?').join(', ');
      const cmpClause = sortOrder === 'asc'
        ? `(
            e.score < ?
            OR (e.score = ? AND e.tie_breaker > ?)
            OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at < ?)
            OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at = ? AND e.user_id < ?)
          )`
        : `(
            e.score > ?
            OR (e.score = ? AND e.tie_breaker > ?)
            OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at < ?)
            OR (e.score = ? AND e.tie_breaker = ? AND e.updated_at = ? AND e.user_id < ?)
          )`;
      const authorFilter = excludeAuthor ? NON_AUTHOR_SQL_CLAUSE : '';
      const stmt = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM leaderboard_entries e
        JOIN users u ON u.id = e.user_id
        WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
          ${NOT_LB_BANNED_SQL_CLAUSE}
          AND e.user_id IN (${placeholders})
          ${authorFilter}
          AND ${cmpClause}
      `);
      const ahead = Number(
        stmt.get(boardId, subKey, periodKey, ...allowedIds, score, score, tb, score, tb, ts, score, tb, ts, uid)?.cnt || 0
      );
      return ahead + 1;
    }

    let aheadRow;
    if (sortOrder === 'asc') {
      aheadRow = stmtCountAheadGlobalAsc.get(
        boardId, subKey, periodKey, score, score, tb, score, tb, ts, score, tb, ts, uid
      );
    } else if (excludeAuthor) {
      aheadRow = stmtCountAheadGlobalDescNoAuthor.get(
        boardId, subKey, periodKey, score, score, tb, score, tb, ts, score, tb, ts, uid
      );
    } else {
      aheadRow = stmtCountAheadGlobalDesc.get(
        boardId, subKey, periodKey, score, score, tb, score, tb, ts, score, tb, ts, uid
      );
    }
    return Number(aheadRow?.cnt || 0) + 1;
  }

  function getLeaderboard({
    board,
    period = 'all',
    scope = 'global',
    subKey = '',
    limit = 50,
    viewerId = '',
    onlineMap = null,
    now = Date.now(),
  } = {}) {
    assertOpen();
    const rawBoard = typeof board === 'string' ? board.trim().toLowerCase() : '';
    const resolvedBoard = rawBoard === 'fishing' ? 'fishing_weight' : rawBoard;
    const cfg = LEADERBOARD_BOARD_CONFIGS[resolvedBoard];
    if (!cfg) {
      return { ok: false, status: 400, error: '无效的排行榜标识' };
    }

    const cleanPeriod = typeof period === 'string' ? period.trim().toLowerCase() : 'all';
    if (cleanPeriod !== 'all' && cleanPeriod !== 'weekly') {
      return { ok: false, status: 400, error: '无效的榜单周期（仅支持 all 或 weekly）' };
    }

    const cleanScope = typeof scope === 'string' ? scope.trim().toLowerCase() : 'global';
    if (cleanScope !== 'global' && cleanScope !== 'friends') {
      return { ok: false, status: 400, error: '无效的榜单范围（仅支持 global 或 friends）' };
    }

    let cleanSubKey = typeof subKey === 'string' ? subKey.trim() : '';
    if (cfg.supportsSubKey) {
      if (cleanSubKey && !VALID_SPEED_TRAP_SUBKEYS.has(cleanSubKey)) {
        return { ok: false, status: 400, error: '无效的测速门子榜标识' };
      }
    } else {
      cleanSubKey = '';
    }

    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const { weekKey, weekResetAt } = getShanghaiWeekInfo(now);
    const periodKey = cleanPeriod === 'weekly' ? weekKey : 'all';
    const uid = typeof viewerId === 'string' ? viewerId.trim() : '';

    if (cleanScope === 'friends' && !uid) {
      return {
        ok: true,
        board: resolvedBoard,
        subKey: cleanSubKey,
        period: cleanPeriod,
        periodKey,
        weekKey,
        weekResetAt,
        scope: 'friends',
        sortOrder: cfg.sortOrder,
        totalPlayers: 0,
        entries: [],
        myEntry: null,
        myExcludedReason: null,
        requiresAuth: true,
      };
    }

    const viewerUser = uid ? getUserById(uid) : null;
    const viewerIsAuthor = viewerUser ? isAuthorAccount(viewerUser) : false;
    const myExcludedReason = viewerUser?.leaderboardBanned
      ? 'leaderboard_banned'
      : (cfg.excludeAuthor && viewerIsAuthor ? 'author_infinite_coins' : null);

    const friendIds = uid ? getAcceptedFriendIds(uid) : [];
    const friendIdSet = new Set(friendIds);

    let rows = [];
    let totalPlayers = 0;
    let allowedIds = null;

    if (cleanScope === 'friends') {
      allowedIds = Array.from(new Set([uid, ...friendIds])).slice(0, 500);
      const placeholders = allowedIds.map(() => '?').join(', ');
      const authorFilter = cfg.excludeAuthor ? NON_AUTHOR_SQL_CLAUSE : '';
      const orderSql = cfg.sortOrder === 'asc'
        ? 'ORDER BY e.score ASC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC'
        : 'ORDER BY e.score DESC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC';
      const stmtRows = db.prepare(`
        ${LB_JOIN_SELECT}
        WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
          ${NOT_LB_BANNED_SQL_CLAUSE}
          AND e.user_id IN (${placeholders})
          ${authorFilter}
        ${orderSql}
        LIMIT ?
      `);
      const stmtCnt = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM leaderboard_entries e
        JOIN users u ON u.id = e.user_id
        WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
          ${NOT_LB_BANNED_SQL_CLAUSE}
          AND e.user_id IN (${placeholders})
          ${authorFilter}
      `);
      rows = stmtRows.all(resolvedBoard, cleanSubKey, periodKey, ...allowedIds, safeLimit);
      totalPlayers = Number(stmtCnt.get(resolvedBoard, cleanSubKey, periodKey, ...allowedIds)?.cnt || 0);
    } else {
      if (cfg.sortOrder === 'asc') {
        rows = stmtQueryLbGlobalAsc.all(resolvedBoard, cleanSubKey, periodKey, safeLimit);
        totalPlayers = Number(stmtCountLbGlobal.get(resolvedBoard, cleanSubKey, periodKey)?.cnt || 0);
      } else if (cfg.excludeAuthor) {
        rows = stmtQueryLbGlobalDescNoAuthor.all(resolvedBoard, cleanSubKey, periodKey, safeLimit);
        totalPlayers = Number(stmtCountLbGlobalNoAuthor.get(resolvedBoard, cleanSubKey, periodKey)?.cnt || 0);
      } else {
        rows = stmtQueryLbGlobalDesc.all(resolvedBoard, cleanSubKey, periodKey, safeLimit);
        totalPlayers = Number(stmtCountLbGlobal.get(resolvedBoard, cleanSubKey, periodKey)?.cnt || 0);
      }
    }

    const fmtOpts = { viewerId: uid, friendIdSet, onlineSource: onlineMap };
    const entries = rows.map((r, idx) => formatLeaderboardRow(r, idx + 1, fmtOpts));

    let myEntry = null;
    if (uid && !myExcludedReason) {
      const inPage = entries.find((e) => e.userId === uid);
      if (inPage) {
        myEntry = inPage;
      } else {
        const myRow = stmtGetLbEnrichedUserRow.get(resolvedBoard, cleanSubKey, periodKey, uid);
        if (myRow) {
          const exactRank = computeUserRankInScope({
            boardId: resolvedBoard,
            subKey: cleanSubKey,
            periodKey,
            sortOrder: cfg.sortOrder,
            excludeAuthor: cfg.excludeAuthor,
            scope: cleanScope,
            allowedIds,
            userRow: myRow,
          });
          myEntry = formatLeaderboardRow(myRow, exactRank, fmtOpts);
        }
      }
    }

    return {
      ok: true,
      board: resolvedBoard,
      subKey: cleanSubKey,
      period: cleanPeriod,
      periodKey,
      weekKey,
      weekResetAt,
      scope: cleanScope,
      sortOrder: cfg.sortOrder,
      totalPlayers,
      entries,
      myEntry,
      myExcludedReason,
      requiresAuth: false,
    };
  }

  function getLeaderboardSummary({ period = 'all', viewerId = '', onlineMap = null, now = Date.now() } = {}) {
    assertOpen();
    const cleanPeriod = typeof period === 'string' ? period.trim().toLowerCase() : 'all';
    if (cleanPeriod !== 'all' && cleanPeriod !== 'weekly') {
      return { ok: false, status: 400, error: '无效的榜单周期（仅支持 all 或 weekly）' };
    }
    const { weekKey, weekResetAt } = getShanghaiWeekInfo(now);
    const periodKey = cleanPeriod === 'weekly' ? weekKey : 'all';
    const boards = {};

    for (const boardId of LEADERBOARD_BOARD_IDS) {
      const res = getLeaderboard({
        board: boardId,
        period: cleanPeriod,
        scope: 'global',
        subKey: '',
        limit: 1,
        viewerId,
        onlineMap,
        now,
      });
      boards[boardId] = {
        totalPlayers: res.totalPlayers || 0,
        top1: res.entries && res.entries.length > 0 ? res.entries[0] : null,
        myEntry: res.myEntry || null,
        myExcludedReason: res.myExcludedReason || null,
      };
    }

    return {
      ok: true,
      period: cleanPeriod,
      periodKey,
      weekKey,
      weekResetAt,
      boards,
    };
  }

  function submitLeaderboardScore(userId, payload = {}, { onlineMap = null, now = Date.now(), verifiedCatch = false } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) {
      return { ok: false, status: 401, error: '请先登录后再提交排行榜成绩' };
    }
    const userRow = stmtGetUserById.get(uid);
    if (!userRow) {
      return { ok: false, status: 404, error: '账号不存在' };
    }
    if (Number(userRow.leaderboard_banned) === 1) {
      return { ok: false, status: 403, error: '该账号已被限制参与排行榜' };
    }

    const rawBoard = typeof payload?.board === 'string' ? payload.board.trim().toLowerCase() : '';
    if (rawBoard === 'net_worth') {
      return { ok: false, status: 400, error: '身价榜仅由服务端自动核算，不支持客户端手动提交' };
    }
    if (!['river_rush', 'speed_trap', 'fishing', 'basketball', 'busking'].includes(rawBoard)) {
      return { ok: false, status: 400, error: '不支持的排行榜提交类型' };
    }

    const metaIn = payload?.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
      ? payload.meta
      : {};
    const { weekKey, weekResetAt } = getShanghaiWeekInfo(now);

    if (rawBoard === 'river_rush') {
      const rawScore = payload.score;
      if (typeof rawScore !== 'number' || !Number.isFinite(rawScore) || rawScore < 12.0 || rawScore > 600.0) {
        return { ok: false, status: 400, error: '冲关成绩超出合理区间（12.0–600.0 秒）' };
      }
      const mode = typeof metaIn.mode === 'string' ? metaIn.mode.trim().toLowerCase() : '';
      if (mode !== 'tv' && mode !== 'party') {
        return { ok: false, status: 400, error: '无效的冲关模式（仅支持 tv 或 party）' };
      }
      const rawFalls = metaIn.falls;
      if (typeof rawFalls !== 'number' || !Number.isInteger(rawFalls) || rawFalls < 0 || rawFalls > 99) {
        return { ok: false, status: 400, error: '落水次数须为 0–99 的整数' };
      }
      const score = Math.round(rawScore * 100) / 100;
      const falls = rawFalls;
      const tieBreaker = falls === 0 ? 1 : 0;

      const writeRes = runInTransaction(() => {
        const allRes = upsertBestMinRiverRushEntry('all', uid, score, tieBreaker, mode, falls, now);
        const weeklyRes = upsertBestMinRiverRushEntry(weekKey, uid, score, tieBreaker, mode, falls, now);
        return { allRes, weeklyRes };
      });

      const allBoard = getLeaderboard({ board: 'river_rush', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const weeklyBoard = getLeaderboard({ board: 'river_rush', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      return {
        ok: true,
        board: 'river_rush',
        weekKey,
        weekResetAt,
        isNewAllBest: writeRes.allRes.isNewBest,
        isNewWeeklyBest: writeRes.weeklyRes.isNewBest,
        allRank: allBoard.myEntry?.rank ?? null,
        weeklyRank: weeklyBoard.myEntry?.rank ?? null,
        top5All: allBoard.entries,
        top5Weekly: weeklyBoard.entries,
        entry: allBoard.myEntry,
        weeklyEntry: weeklyBoard.myEntry,
      };
    }

    if (rawBoard === 'speed_trap') {
      const trapId = typeof payload.subKey === 'string' && payload.subKey.trim()
        ? payload.subKey.trim()
        : (typeof metaIn.trapId === 'string' ? metaIn.trapId.trim() : '');
      if (!VALID_SPEED_TRAP_SUBKEYS.has(trapId)) {
        return { ok: false, status: 400, error: '无效的测速门标识' };
      }
      const rawScore = payload.score;
      if (typeof rawScore !== 'number' || !Number.isFinite(rawScore) || rawScore < 22 || rawScore > 260) {
        return { ok: false, status: 400, error: '测速成绩超出合理区间（22–260 km/h）' };
      }
      const score = Math.round(rawScore * 10) / 10;
      const rawStars = metaIn.stars !== undefined ? metaIn.stars : payload.tieBreaker;
      let stars;
      if (rawStars !== undefined) {
        if (typeof rawStars !== 'number' || !Number.isInteger(rawStars) || rawStars < 0 || rawStars > 3) {
          return { ok: false, status: 400, error: '测速星级须为 0–3 的整数' };
        }
        stars = rawStars;
      } else {
        stars = score >= 65 ? 3 : score >= 48 ? 2 : score >= 35 ? 1 : 0;
      }
      const vehicleId = sanitizeLbMetaText(metaIn.vehicleId || '', 32);
      const trapName = SPEED_TRAP_SUBKEY_NAMES[trapId];
      const meta = { trapId, trapName, stars, vehicleId };

      const writeRes = runInTransaction(() => {
        const subAll = upsertBestMaxEntry('speed_trap', trapId, 'all', uid, score, stars, meta, now);
        const subWeekly = upsertBestMaxEntry('speed_trap', trapId, weekKey, uid, score, stars, meta, now);
        const cityAll = upsertBestMaxEntry('speed_trap', '', 'all', uid, score, stars, meta, now);
        const cityWeekly = upsertBestMaxEntry('speed_trap', '', weekKey, uid, score, stars, meta, now);
        return { subAll, subWeekly, cityAll, cityWeekly };
      });

      const subAllBoard = getLeaderboard({ board: 'speed_trap', subKey: trapId, period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const subWeeklyBoard = getLeaderboard({ board: 'speed_trap', subKey: trapId, period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const cityAllBoard = getLeaderboard({ board: 'speed_trap', subKey: '', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const cityWeeklyBoard = getLeaderboard({ board: 'speed_trap', subKey: '', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });

      return {
        ok: true,
        board: 'speed_trap',
        subKey: trapId,
        weekKey,
        weekResetAt,
        isNewAllBest: writeRes.subAll.isNewBest,
        isNewWeeklyBest: writeRes.subWeekly.isNewBest,
        isNewCityAllBest: writeRes.cityAll.isNewBest,
        isNewCityWeeklyBest: writeRes.cityWeekly.isNewBest,
        allRank: subAllBoard.myEntry?.rank ?? null,
        weeklyRank: subWeeklyBoard.myEntry?.rank ?? null,
        cityAllRank: cityAllBoard.myEntry?.rank ?? null,
        cityWeeklyRank: cityWeeklyBoard.myEntry?.rank ?? null,
        top5All: subAllBoard.entries,
        top5Weekly: subWeeklyBoard.entries,
        entry: subAllBoard.myEntry,
        weeklyEntry: subWeeklyBoard.myEntry,
      };
    }

    if (rawBoard === 'fishing') {
      if (!verifiedCatch) return { ok: false, status: 403, error: '请在钓场完成控竿并称重' };
      const fishId = sanitizeLbMetaText(metaIn.fishId || '', 64);
      const catalogDef = fishId ? FISHING_CATALOG_META.get(fishId) || null : null;
      const rawRarity = typeof metaIn.rarity === 'string' ? metaIn.rarity.trim().toLowerCase() : '';
      const isCurio = metaIn.isCurio === true
        || rawRarity === 'curio'
        || catalogDef?.rarity === 'curio'
        || fishId.startsWith('curio_');

      const rawWeight = metaIn.weightKg !== undefined ? metaIn.weightKg : payload.score;
      let weightKg = 0;
      if (!isCurio) {
        if (typeof rawWeight !== 'number' || !Number.isFinite(rawWeight) || rawWeight < 0.05 || rawWeight > 150.0) {
          return { ok: false, status: 400, error: '鱼获重量超出合理区间（0.05–150.0 kg）' };
        }
        weightKg = Math.round(rawWeight * 100) / 100;
      } else if (rawWeight !== undefined && rawWeight !== null) {
        if (typeof rawWeight !== 'number' || !Number.isFinite(rawWeight) || rawWeight < 0 || rawWeight > 150.0) {
          return { ok: false, status: 400, error: '奇趣盲盒重量参数无效' };
        }
      }

      if (metaIn.totalCaught !== undefined) {
        if (typeof metaIn.totalCaught !== 'number' || !Number.isInteger(metaIn.totalCaught) || metaIn.totalCaught < 0 || metaIn.totalCaught > 100000) {
          return { ok: false, status: 400, error: '总钓获尾数参数无效' };
        }
      }
      if (metaIn.speciesCount !== undefined) {
        if (typeof metaIn.speciesCount !== 'number' || !Number.isInteger(metaIn.speciesCount) || metaIn.speciesCount < 0 || metaIn.speciesCount > 30) {
          return { ok: false, status: 400, error: '图鉴解锁种类数参数无效（0–30）' };
        }
      }

      const rarity = ['common', 'rare', 'curio', 'boss'].includes(rawRarity)
        ? rawRarity
        : (catalogDef?.rarity || (isCurio ? 'curio' : 'common'));
      const fishName = sanitizeLbMetaText(metaIn.fishName || '', 40) || catalogDef?.name || fishId || '柳江河鲜';
      const spotName = sanitizeLbMetaText(metaIn.spotName || '', 40) || '百里柳江';

      const writeRes = runInTransaction(() => {
        let weightAllRes = { isNewBest: false };
        let weightWeeklyRes = { isNewBest: false };

        if (!isCurio) {
          const rarityTie = FISHING_RARITY_TIE[rarity] || 1;
          const weightMeta = { fishId, fishName, rarity, spotName };
          weightAllRes = upsertBestMaxEntry('fishing_weight', '', 'all', uid, weightKg, rarityTie, weightMeta, now);
          weightWeeklyRes = upsertBestMaxEntry('fishing_weight', '', weekKey, uid, weightKg, rarityTie, weightMeta, now);
        }

        const saveRow = stmtGetSave.get(uid);
        const savedProg = parseJsonSafe(saveRow?.progress_json, {});
        const savedFishing = savedProg?.fishing && typeof savedProg.fishing === 'object' ? savedProg.fishing : {};
        const saveTotalCaught = Math.max(0, Math.min(50000, Math.floor(Number(savedFishing.totalCaught) || 0)));
        const saveSpeciesCount = savedFishing.catalog && typeof savedFishing.catalog === 'object' && !Array.isArray(savedFishing.catalog)
          ? Math.min(30, Object.keys(savedFishing.catalog).length)
          : 0;

        const existingCountAll = stmtGetLbEntry.get('fishing_count', '', 'all', uid);
        const existingCountWeekly = stmtGetLbEntry.get('fishing_count', '', weekKey, uid);
        const prevAllCount = existingCountAll ? Math.max(0, Math.floor(Number(existingCountAll.score) || 0)) : 0;
        const prevWeeklyCount = existingCountWeekly ? Math.max(0, Math.floor(Number(existingCountWeekly.score) || 0)) : 0;

        const maxAllowedClientTotal = Math.min(50000, Math.max(prevAllCount, saveTotalCaught) + 200);
        const safeClientTotal = typeof metaIn.totalCaught === 'number'
          ? Math.min(metaIn.totalCaught, maxAllowedClientTotal)
          : 0;
        const nextAllCount = Math.max(prevAllCount + 1, saveTotalCaught, safeClientTotal);
        const nextWeeklyCount = prevWeeklyCount + 1;

        const prevAllMeta = parseJsonSafe(existingCountAll?.meta_json, {});
        const prevWeeklyMeta = parseJsonSafe(existingCountWeekly?.meta_json, {});
        const speciesCount = Math.min(
          30,
          Math.max(
            0,
            typeof metaIn.speciesCount === 'number' ? metaIn.speciesCount : 0,
            saveSpeciesCount,
            Math.floor(Number(prevAllMeta.speciesCount) || 0)
          )
        );

        const curWeightAll = stmtGetLbEntry.get('fishing_weight', '', 'all', uid);
        const curWeightWeekly = stmtGetLbEntry.get('fishing_weight', '', weekKey, uid);
        const allBestWeight = Math.round(
          Math.max(Number(curWeightAll?.score) || 0, Number(prevAllMeta.bestWeightKg) || 0, weightKg) * 100
        ) / 100;
        const weeklyBestWeight = Math.round(
          Math.max(Number(curWeightWeekly?.score) || 0, Number(prevWeeklyMeta.bestWeightKg) || 0, weightKg) * 100
        ) / 100;

        if (!isLeaderboardExcluded('fishing_count', '', 'all', uid)) {
          stmtUpsertLbEntry.run(
            'fishing_count',
            '',
            'all',
            uid,
            nextAllCount,
            speciesCount,
            JSON.stringify({ speciesCount, bestWeightKg: allBestWeight }),
            now
          );
        }
        if (!isLeaderboardExcluded('fishing_count', '', weekKey, uid)) {
          stmtUpsertLbEntry.run(
            'fishing_count',
            '',
            weekKey,
            uid,
            nextWeeklyCount,
            speciesCount,
            JSON.stringify({ speciesCount, bestWeightKg: weeklyBestWeight }),
            now
          );
        }

        return { weightAllRes, weightWeeklyRes };
      });

      const weightAllBoard = getLeaderboard({ board: 'fishing_weight', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const weightWeeklyBoard = getLeaderboard({ board: 'fishing_weight', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const countAllBoard = getLeaderboard({ board: 'fishing_count', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const countWeeklyBoard = getLeaderboard({ board: 'fishing_count', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });

      return {
        ok: true,
        board: 'fishing',
        weekKey,
        weekResetAt,
        weightResult: {
          board: 'fishing_weight',
          skipped: isCurio,
          isNewAllBest: writeRes.weightAllRes.isNewBest,
          isNewWeeklyBest: writeRes.weightWeeklyRes.isNewBest,
          allRank: weightAllBoard.myEntry?.rank ?? null,
          weeklyRank: weightWeeklyBoard.myEntry?.rank ?? null,
          entry: weightAllBoard.myEntry,
          weeklyEntry: weightWeeklyBoard.myEntry,
        },
        countResult: {
          board: 'fishing_count',
          isNewAllBest: true,
          isNewWeeklyBest: true,
          allRank: countAllBoard.myEntry?.rank ?? null,
          weeklyRank: countWeeklyBoard.myEntry?.rank ?? null,
          entry: countAllBoard.myEntry,
          weeklyEntry: countWeeklyBoard.myEntry,
        },
        top5WeightAll: weightAllBoard.entries,
        top5WeightWeekly: weightWeeklyBoard.entries,
        top5CountAll: countAllBoard.entries,
        top5CountWeekly: countWeeklyBoard.entries,
      };
    }

    if (rawBoard === 'basketball') {
      const station = stationById(metaIn.venueId);
      const player = onlineMap?.get?.(uid);
      if (station?.kind !== 'hoops' || player?.homeKey !== ARCADE.key || !atStation(station, player, .4)) {
        return { ok: false, status: 403, error: '请在电玩城投篮机前完成本局' };
      }
      const played = replayHoops(station, payload.shots);
      if (!played || played.score < 1 || played.score !== payload.score || played.maxStreak !== payload.tieBreaker) {
        return { ok: false, status: 422, error: '出手记录与成绩不符，本局未上榜' };
      }
      const { score: rawScore, maxStreak: rawStreak } = played;
      const meta = { maxStreak: rawStreak, venueId: station.id, swishes: played.swishCount,
        bankShots: played.bankCount, bonusHits: played.bonusHits, attempts: played.shots.length };
      const writeRes = runInTransaction(() => {
        const allRes = upsertBestMaxEntry('basketball', '', 'all', uid, rawScore, rawStreak, meta, now);
        const weeklyRes = upsertBestMaxEntry('basketball', '', weekKey, uid, rawScore, rawStreak, meta, now);
        return { allRes, weeklyRes };
      });
      const allBoard = getLeaderboard({ board: 'basketball', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const weeklyBoard = getLeaderboard({ board: 'basketball', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      return {
        ok: true,
        board: 'basketball',
        weekKey,
        weekResetAt,
        isNewAllBest: writeRes.allRes.isNewBest,
        isNewWeeklyBest: writeRes.weeklyRes.isNewBest,
        allRank: allBoard.myEntry?.rank ?? null,
        weeklyRank: weeklyBoard.myEntry?.rank ?? null,
        top5All: allBoard.entries,
        top5Weekly: weeklyBoard.entries,
        entry: allBoard.myEntry,
        weeklyEntry: weeklyBoard.myEntry,
      };
    }

    if (rawBoard === 'busking') {
      const rawScore = payload.score;
      if (typeof rawScore !== 'number' || !Number.isInteger(rawScore) || rawScore < 1 || rawScore > 50000) {
        return { ok: false, status: 400, error: '弹唱卖艺得分须为 1–50000 的整数' };
      }
      const rawCombo = metaIn.maxCombo !== undefined
        ? metaIn.maxCombo
        : (payload.tieBreaker !== undefined ? payload.tieBreaker : 0);
      if (typeof rawCombo !== 'number' || !Number.isInteger(rawCombo) || rawCombo < 0 || rawCombo > 500) {
        return { ok: false, status: 400, error: '最高连击须为 0–500 的整数' };
      }
      const rawCrowd = metaIn.crowdCount !== undefined ? metaIn.crowdCount : 0;
      if (typeof rawCrowd !== 'number' || !Number.isInteger(rawCrowd) || rawCrowd < 0 || rawCrowd > 500) {
        return { ok: false, status: 400, error: '围观听众数须为 0–500 的整数' };
      }
      const grade = sanitizeLbMetaText(metaIn.grade || '', 16);
      const meta = { maxCombo: rawCombo, grade, crowdCount: rawCrowd };

      const writeRes = runInTransaction(() => {
        const allRes = upsertBestMaxEntry('busking', '', 'all', uid, rawScore, rawCombo, meta, now);
        const weeklyRes = upsertBestMaxEntry('busking', '', weekKey, uid, rawScore, rawCombo, meta, now);
        return { allRes, weeklyRes };
      });
      const allBoard = getLeaderboard({ board: 'busking', period: 'all', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      const weeklyBoard = getLeaderboard({ board: 'busking', period: 'weekly', scope: 'global', limit: 5, viewerId: uid, onlineMap, now });
      return {
        ok: true,
        board: 'busking',
        weekKey,
        weekResetAt,
        isNewAllBest: writeRes.allRes.isNewBest,
        isNewWeeklyBest: writeRes.weeklyRes.isNewBest,
        allRank: allBoard.myEntry?.rank ?? null,
        weeklyRank: weeklyBoard.myEntry?.rank ?? null,
        top5All: allBoard.entries,
        top5Weekly: weeklyBoard.entries,
        entry: allBoard.myEntry,
        weeklyEntry: weeklyBoard.myEntry,
      };
    }

    return { ok: false, status: 400, error: '不支持的排行榜提交类型' };
  }

  // =========================================================================
  // 运营后台 Module 1: Admin RBAC & Audit Logs
  // =========================================================================
  const stmtGetAdminByUsernameKey = db.prepare('SELECT * FROM admin_users WHERE username_key = ?');
  const stmtGetAdminById = db.prepare('SELECT * FROM admin_users WHERE id = ?');
  const stmtListAdmins = db.prepare('SELECT * FROM admin_users ORDER BY created_at ASC');
  const stmtCountActiveSuperAdmins = db.prepare(
    "SELECT COUNT(*) AS cnt FROM admin_users WHERE role = 'super_admin' AND disabled = 0"
  );
  const stmtInsertAdmin = db.prepare(`
    INSERT INTO admin_users (
      id, username, username_key, display_name, role,
      password_salt, password_hash, disabled, must_change_password,
      created_at, updated_at, last_login_at, last_ip
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '')
  `);
  const stmtUpdateAdmin = db.prepare(`
    UPDATE admin_users
    SET display_name = ?,
        role = ?,
        password_salt = ?,
        password_hash = ?,
        disabled = ?,
        must_change_password = ?,
        updated_at = ?,
        last_login_at = ?,
        last_ip = ?
    WHERE id = ?
  `);
  const stmtUpdateAdminLogin = db.prepare(`
    UPDATE admin_users SET last_login_at = ?, last_ip = ?, updated_at = ? WHERE id = ?
  `);
  const stmtInsertAdminSession = db.prepare(`
    INSERT OR REPLACE INTO admin_sessions (token, admin_id, created_at, expires_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const stmtGetAdminSessionJoined = db.prepare(`
    SELECT
      s.token AS s_token,
      s.admin_id AS s_admin_id,
      s.created_at AS s_created_at,
      s.expires_at AS s_expires_at,
      s.ip AS s_ip,
      s.user_agent AS s_user_agent,
      a.id AS a_id,
      a.username AS a_username,
      a.username_key AS a_username_key,
      a.display_name AS a_display_name,
      a.role AS a_role,
      a.disabled AS a_disabled,
      a.must_change_password AS a_must_change_password,
      a.created_at AS a_created_at,
      a.updated_at AS a_updated_at,
      a.last_login_at AS a_last_login_at,
      a.last_ip AS a_last_ip
    FROM admin_sessions s
    JOIN admin_users a ON a.id = s.admin_id
    WHERE s.token = ?
  `);
  const stmtDeleteAdminSession = db.prepare('DELETE FROM admin_sessions WHERE token = ?');
  const stmtDeleteAdminSessionsByAdmin = db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?');
  const stmtInsertAuditLog = db.prepare(`
    INSERT INTO admin_audit_logs (
      admin_id, admin_username, admin_role, module, action,
      target_type, target_id, summary, before_json, after_json, ip, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtCountAdminUsers = db.prepare('SELECT COUNT(*) AS cnt FROM admin_users');

  function mapAdminRow(row, { includeSecret = false } = {}) {
    if (!row) return null;
    const base = {
      id: row.id,
      username: row.username,
      usernameKey: row.username_key,
      displayName: row.display_name || row.username,
      role: ADMIN_ROLE_SET.has(row.role) ? row.role : 'gm_support',
      disabled: Number(row.disabled) === 1,
      mustChangePassword: Number(row.must_change_password) === 1,
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
      lastLoginAt: Number(row.last_login_at) || 0,
      lastIp: row.last_ip || '',
    };
    if (includeSecret) {
      base.passwordSalt = row.password_salt;
      base.passwordHash = row.password_hash;
    }
    return base;
  }

  async function bootstrapAdminSuperUser() {
    if (closed) return;
    const existing = stmtGetAdminByUsernameKey.get('xiexiong');
    if (existing) return;
    const now = Date.now();
    const envPw = typeof process.env.ADMIN_INIT_PASSWORD === 'string' ? process.env.ADMIN_INIT_PASSWORD.trim() : '';
    if (!envPw && process.env.NODE_ENV === 'production') {
      console.error('[SqliteStore] ADMIN_INIT_PASSWORD is required in production to bootstrap the initial super_admin account.');
      return;
    }
    const initPw = envPw || 'LiuzhouAdmin2026!';
    const mustChange = envPw ? 0 : 1;
    const { salt, hash } = await hashAdminPassword(initPw);
    if (closed) return;
    if (stmtGetAdminByUsernameKey.get('xiexiong')) return;
    try {
      stmtInsertAdmin.run(
        'admin_xiexiong',
        'xiexiong',
        'xiexiong',
        '柳州城主',
        'super_admin',
        salt,
        hash,
        0,
        mustChange,
        now,
        now
      );
    } catch {
      // 并发初始化已存在时忽略
    }
  }
  const adminBootstrapPromise = bootstrapAdminSuperUser().catch((err) => {
    console.error('[SqliteStore] bootstrapAdminSuperUser failed:', err);
  });

  async function ensureAdminBootstrapped() {
    await adminBootstrapPromise;
  }

  function getAdminByUsername(username) {
    assertOpen();
    if (!username || typeof username !== 'string') return null;
    const key = username.trim().toLowerCase();
    if (!key) return null;
    return mapAdminRow(stmtGetAdminByUsernameKey.get(key), { includeSecret: true });
  }

  function getAdminById(adminId) {
    assertOpen();
    if (!adminId || typeof adminId !== 'string') return null;
    return mapAdminRow(stmtGetAdminById.get(adminId.trim()), { includeSecret: true });
  }

  function listAdminUsers() {
    assertOpen();
    return stmtListAdmins.all().map((r) => mapAdminRow(r, { includeSecret: false }));
  }

  async function createAdminUser({
    username,
    displayName = '',
    role = 'gm_support',
    password,
    mustChangePassword = false,
  } = {}) {
    assertOpen();
    const cleanUser = typeof username === 'string' ? username.trim() : '';
    const key = cleanUser.toLowerCase();
    if (!cleanUser || cleanUser.length < 3 || cleanUser.length > 32 || !/^[\u4e00-\u9fa5A-Za-z0-9_.-]+$/.test(cleanUser)) {
      return { ok: false, status: 400, error: '管理员账号需为 3-32 位中英文、数字或 _.-' };
    }
    if (!ADMIN_ROLE_SET.has(role)) {
      return { ok: false, status: 400, error: '无效的管理员角色' };
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      return { ok: false, status: 400, error: '管理员密码长度需在 6-128 位之间' };
    }
    if (stmtGetAdminByUsernameKey.get(key)) {
      return { ok: false, status: 409, error: '该管理员账号已存在' };
    }
    const { salt, hash } = await hashAdminPassword(password);
    assertOpen();
    if (stmtGetAdminByUsernameKey.get(key)) {
      return { ok: false, status: 409, error: '该管理员账号已存在' };
    }
    const now = Date.now();
    const id = `adm_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const cleanDisplay = typeof displayName === 'string' && displayName.trim()
      ? displayName.trim().slice(0, 32)
      : cleanUser;
    stmtInsertAdmin.run(
      id,
      cleanUser,
      key,
      cleanDisplay,
      role,
      salt,
      hash,
      0,
      mustChangePassword ? 1 : 0,
      now,
      now
    );
    return {
      ok: true,
      admin: mapAdminRow(stmtGetAdminById.get(id), { includeSecret: false }),
    };
  }

  async function updateAdminUser(adminId, patch = {}) {
    assertOpen();
    const id = typeof adminId === 'string' ? adminId.trim() : '';
    if (!id) return { ok: false, status: 400, error: '缺少管理员 ID' };
    const existing = stmtGetAdminById.get(id);
    if (!existing) return { ok: false, status: 404, error: '管理员账号不存在' };

    const nextDisplay = typeof patch.displayName === 'string' && patch.displayName.trim()
      ? patch.displayName.trim().slice(0, 32)
      : existing.display_name;
    let nextRole = existing.role;
    if (patch.role !== undefined) {
      if (!ADMIN_ROLE_SET.has(patch.role)) {
        return { ok: false, status: 400, error: '无效的管理员角色' };
      }
      nextRole = patch.role;
    }
    const nextDisabled = patch.disabled !== undefined ? (patch.disabled ? 1 : 0) : Number(existing.disabled);
    const wasActiveSuper = existing.role === 'super_admin' && Number(existing.disabled) === 0;
    const staysActiveSuper = nextRole === 'super_admin' && nextDisabled === 0;
    if (wasActiveSuper && !staysActiveSuper) {
      const cnt = Number(stmtCountActiveSuperAdmins.get()?.cnt || 0);
      if (cnt <= 1) {
        return { ok: false, status: 400, error: '至少需要保留 1 个启用状态的超级管理员账号' };
      }
    }

    let nextSalt = existing.password_salt;
    let nextHash = existing.password_hash;
    let passwordChanged = false;
    if (typeof patch.password === 'string' && patch.password.length > 0) {
      if (patch.password.length < 6 || patch.password.length > 128) {
        return { ok: false, status: 400, error: '新密码长度需在 6-128 位之间' };
      }
      const hashed = await hashAdminPassword(patch.password);
      assertOpen();
      nextSalt = hashed.salt;
      nextHash = hashed.hash;
      passwordChanged = true;
    }

    const nextMustChange = patch.mustChangePassword !== undefined
      ? (patch.mustChangePassword ? 1 : 0)
      : (passwordChanged ? 0 : Number(existing.must_change_password));
    const nextLastLogin = patch.lastLoginAt !== undefined && Number.isFinite(Number(patch.lastLoginAt))
      ? Math.floor(Number(patch.lastLoginAt))
      : Number(existing.last_login_at);
    const nextLastIp = typeof patch.lastIp === 'string' ? patch.lastIp.slice(0, 64) : (existing.last_ip || '');
    const now = Date.now();

    stmtUpdateAdmin.run(
      nextDisplay,
      nextRole,
      nextSalt,
      nextHash,
      nextDisabled,
      nextMustChange,
      now,
      nextLastLogin,
      nextLastIp,
      id
    );

    if (nextDisabled === 1 || (passwordChanged && patch.revokeSessions !== false)) {
      stmtDeleteAdminSessionsByAdmin.run(id);
    }

    return {
      ok: true,
      admin: mapAdminRow(stmtGetAdminById.get(id), { includeSecret: false }),
    };
  }

  function createAdminSession(adminId, { ip = '', userAgent = '', ttlMs = DEFAULT_ADMIN_SESSION_TTL_MS } = {}) {
    assertOpen();
    const id = typeof adminId === 'string' ? adminId.trim() : '';
    if (!id) return null;
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const safeTtl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? Math.floor(Number(ttlMs))
      : DEFAULT_ADMIN_SESSION_TTL_MS;
    const expiresAt = now + safeTtl;
    const cleanIp = typeof ip === 'string' ? ip.trim().slice(0, 64) : '';
    const cleanUa = typeof userAgent === 'string' ? userAgent.trim().slice(0, 240) : '';
    stmtInsertAdminSession.run(token, id, now, expiresAt, cleanIp, cleanUa);
    stmtUpdateAdminLogin.run(now, cleanIp, now, id);
    return { token, adminId: id, createdAt: now, expiresAt };
  }

  function getAdminSession(token) {
    assertOpen();
    if (!token || typeof token !== 'string') return null;
    const row = stmtGetAdminSessionJoined.get(token);
    if (!row) return null;
    const expiresAt = Number(row.s_expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      stmtDeleteAdminSession.run(token);
      return null;
    }
    if (Number(row.a_disabled) === 1) {
      stmtDeleteAdminSession.run(token);
      return null;
    }
    return {
      session: {
        token: row.s_token,
        adminId: row.s_admin_id,
        createdAt: Number(row.s_created_at) || 0,
        expiresAt,
        ip: row.s_ip || '',
        userAgent: row.s_user_agent || '',
      },
      admin: mapAdminRow({
        id: row.a_id,
        username: row.a_username,
        username_key: row.a_username_key,
        display_name: row.a_display_name,
        role: row.a_role,
        disabled: row.a_disabled,
        must_change_password: row.a_must_change_password,
        created_at: row.a_created_at,
        updated_at: row.a_updated_at,
        last_login_at: row.a_last_login_at,
        last_ip: row.a_last_ip,
      }, { includeSecret: false }),
    };
  }

  function deleteAdminSession(token) {
    assertOpen();
    if (!token || typeof token !== 'string') return false;
    const res = stmtDeleteAdminSession.run(token);
    return Number(res?.changes || 0) > 0;
  }

  function deleteAdminSessionsByAdminId(adminId) {
    assertOpen();
    if (!adminId || typeof adminId !== 'string') return 0;
    const res = stmtDeleteAdminSessionsByAdmin.run(adminId.trim());
    return Number(res?.changes || 0);
  }

  function stringifyAuditPayload(val, rawStr = '') {
    if (typeof rawStr === 'string' && rawStr) return rawStr.slice(0, 16384);
    if (val === undefined || val === null) return '';
    if (typeof val === 'string') return val.slice(0, 16384);
    try {
      return JSON.stringify(val).slice(0, 16384);
    } catch {
      return '';
    }
  }

  function writeAuditLog({
    adminId = '',
    adminUsername = '',
    adminRole = '',
    module = '',
    action = '',
    targetType = '',
    targetId = '',
    summary = '',
    before = null,
    after = null,
    beforeJson = '',
    afterJson = '',
    ip = '',
    createdAt = Date.now(),
  } = {}) {
    assertOpen();
    const ts = Number.isFinite(Number(createdAt)) ? Math.floor(Number(createdAt)) : Date.now();
    const res = stmtInsertAuditLog.run(
      String(adminId || '').slice(0, 64),
      String(adminUsername || '').slice(0, 64),
      String(adminRole || '').slice(0, 32),
      String(module || '').slice(0, 64),
      String(action || '').slice(0, 64),
      String(targetType || '').slice(0, 64),
      String(targetId || '').slice(0, 128),
      String(summary || '').slice(0, 500),
      stringifyAuditPayload(before, beforeJson),
      stringifyAuditPayload(after, afterJson),
      String(ip || '').slice(0, 64),
      ts
    );
    return { id: Number(res?.lastInsertRowid || 0), createdAt: ts };
  }

  function listAuditLogs({
    module = '',
    action = '',
    adminUsername = '',
    search = '',
    limit = 50,
    offset = 0,
  } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof module === 'string' && module.trim()) {
      where.push('module = ?');
      params.push(module.trim());
    }
    if (typeof action === 'string' && action.trim()) {
      where.push('action = ?');
      params.push(action.trim());
    }
    if (typeof adminUsername === 'string' && adminUsername.trim()) {
      where.push('LOWER(admin_username) = ?');
      params.push(adminUsername.trim().toLowerCase());
    }
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(summary LIKE ? OR target_id LIKE ? OR admin_username LIKE ? OR action LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM admin_audit_logs ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM admin_audit_logs
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        adminId: r.admin_id,
        adminUsername: r.admin_username,
        adminRole: r.admin_role,
        module: r.module,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        summary: r.summary,
        beforeJson: r.before_json,
        afterJson: r.after_json,
        ip: r.ip,
        createdAt: Number(r.created_at) || 0,
      })),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  // =========================================================================
  // 运营后台 Module 2: Ops Config, Announcements & System Mail
  // =========================================================================
  const stmtGetOpsConfig = db.prepare('SELECT key, value_json, updated_at, updated_by FROM ops_config WHERE key = ?');
  const stmtListOpsConfig = db.prepare('SELECT key, value_json, updated_at, updated_by FROM ops_config');
  const stmtUpsertOpsConfig = db.prepare(`
    INSERT INTO ops_config (key, value_json, updated_at, updated_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `);

  function cloneOpsDefault(key) {
    const def = OPS_CONFIG_DEFAULTS[key];
    if (!def) return null;
    return JSON.parse(JSON.stringify(def));
  }

  function mergeOpsConfigWithDefault(key, rawObj) {
    const def = cloneOpsDefault(key);
    const src = rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj) ? rawObj : {};
    if (!def) return src;
    const merged = { ...def, ...src };
    if (key === 'economy') {
      merged.byCategory = {
        ...def.byCategory,
        ...(src.byCategory && typeof src.byCategory === 'object' ? src.byCategory : {}),
      };
    } else if (key === 'maintenance') {
      merged.whitelistUserIds = Array.isArray(src.whitelistUserIds) ? [...src.whitelistUserIds] : [...def.whitelistUserIds];
      merged.whitelistUsernames = Array.isArray(src.whitelistUsernames) ? [...src.whitelistUsernames] : [...def.whitelistUsernames];
      merged.whitelistIps = Array.isArray(src.whitelistIps) ? [...src.whitelistIps] : [...def.whitelistIps];
    }
    return merged;
  }

  function readOpsRow(key, json) {
    const raw = parseJsonSafe(json, {});
    const config = mergeOpsConfigWithDefault(key, raw);
    if (key === 'feature_flags') {
      // 旧后台把默认开启值和其他开关整表保存。仅接受本版起主动开启的商户展示。
      config.o2o_coupons = raw?.o2oVisibilityVersion === 1 && raw.o2o_coupons === true;
      delete config.o2oVisibilityVersion;
    }
    return config;
  }

  function getOpsConfig(key) {
    assertOpen();
    const k = typeof key === 'string' ? key.trim() : '';
    if (!k) return null;
    const row = stmtGetOpsConfig.get(k);
    if (!row) {
      return cloneOpsDefault(k);
    }
    return readOpsRow(k, row.value_json);
  }

  function setOpsConfig(key, value, updatedBy = 'admin') {
    assertOpen();
    const k = typeof key === 'string' ? key.trim().slice(0, 64) : '';
    if (!k) throw new Error('setOpsConfig requires a non-empty key');
    const existing = getOpsConfig(k) || {};
    const incoming = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const merged = mergeOpsConfigWithDefault(k, { ...existing, ...incoming });
    if (k === 'economy' && incoming.byCategory && typeof incoming.byCategory === 'object') {
      merged.byCategory = {
        ...(existing.byCategory || {}),
        ...incoming.byCategory,
      };
    }
    const now = Date.now();
    const actor = String(updatedBy || 'admin').slice(0, 64);
    if (k === 'feature_flags') {
      merged.o2o_coupons = merged.o2o_coupons === true;
      delete merged.o2oVisibilityVersion;
    }
    const stored = k === 'feature_flags' ? { ...merged, o2oVisibilityVersion: 1 } : merged;
    stmtUpsertOpsConfig.run(k, JSON.stringify(stored), now, actor);
    return { key: k, value: merged, updatedAt: now, updatedBy: actor };
  }

  function getAllOpsConfig() {
    assertOpen();
    const out = {};
    for (const key of Object.keys(OPS_CONFIG_DEFAULTS)) {
      out[key] = cloneOpsDefault(key);
    }
    const rows = stmtListOpsConfig.all();
    for (const r of rows) {
      out[r.key] = readOpsRow(r.key, r.value_json);
    }
    return out;
  }

  // --- Announcements ---
  const stmtGetAnnouncement = db.prepare('SELECT * FROM announcements WHERE id = ?');
  const stmtInsertAnnouncement = db.prepare(`
    INSERT INTO announcements (
      id, type, title, content, badge, pinned, priority, show_mode,
      active, starts_at, ends_at, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateAnnouncement = db.prepare(`
    UPDATE announcements
    SET type = ?, title = ?, content = ?, badge = ?, pinned = ?, priority = ?,
        show_mode = ?, active = ?, starts_at = ?, ends_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtDeleteAnnouncement = db.prepare('DELETE FROM announcements WHERE id = ?');
  const stmtGetActiveAnnouncements = db.prepare(`
    SELECT * FROM announcements
    WHERE active = 1
      AND (starts_at = 0 OR starts_at <= ?)
      AND (ends_at = 0 OR ends_at >= ?)
    ORDER BY pinned DESC, priority DESC, created_at DESC
  `);

  function mapAnnouncementRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      type: r.type === 'marquee' ? 'marquee' : 'popup',
      title: r.title || '',
      content: r.content || '',
      badge: r.badge || '',
      pinned: Number(r.pinned) === 1,
      priority: Number(r.priority) || 0,
      showMode: r.show_mode || 'once',
      active: Number(r.active) === 1,
      startsAt: Number(r.starts_at) || 0,
      endsAt: Number(r.ends_at) || 0,
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function listAnnouncements({ type = '', activeOnly = false, limit = 100, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (type === 'popup' || type === 'marquee') {
      where.push('type = ?');
      params.push(type);
    }
    if (activeOnly) {
      where.push('active = 1');
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM announcements ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM announcements
      ${whereSql}
      ORDER BY pinned DESC, priority DESC, created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapAnnouncementRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function getActiveAnnouncements(now = Date.now(), { type = '' } = {}) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const rows = stmtGetActiveAnnouncements.all(ts, ts).map(mapAnnouncementRow);
    if (type === 'popup' || type === 'marquee') {
      return rows.filter((a) => a.type === type);
    }
    return rows;
  }

  function createAnnouncement({
    id = '',
    type = 'popup',
    title = '',
    content = '',
    badge = '',
    pinned = false,
    priority = 0,
    showMode = 'once',
    active = true,
    startsAt = 0,
    endsAt = 0,
    createdBy = 'admin',
  } = {}) {
    assertOpen();
    const now = Date.now();
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim().slice(0, 64)
      : `ann_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const cleanType = type === 'marquee' ? 'marquee' : 'popup';
    stmtInsertAnnouncement.run(
      cleanId,
      cleanType,
      String(title || '').trim().slice(0, 120),
      String(content || '').trim().slice(0, 4000),
      String(badge || '').trim().slice(0, 24),
      pinned ? 1 : 0,
      Number.isFinite(Number(priority)) ? Math.floor(Number(priority)) : 0,
      String(showMode || 'once').trim().slice(0, 24),
      active ? 1 : 0,
      Number.isFinite(Number(startsAt)) ? Math.max(0, Math.floor(Number(startsAt))) : 0,
      Number.isFinite(Number(endsAt)) ? Math.max(0, Math.floor(Number(endsAt))) : 0,
      String(createdBy || 'admin').slice(0, 64),
      now,
      now
    );
    return mapAnnouncementRow(stmtGetAnnouncement.get(cleanId));
  }

  function updateAnnouncement(id, patch = {}) {
    assertOpen();
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return null;
    const existing = stmtGetAnnouncement.get(cleanId);
    if (!existing) return null;
    const now = Date.now();
    const nextType = patch.type !== undefined ? (patch.type === 'marquee' ? 'marquee' : 'popup') : existing.type;
    const nextTitle = patch.title !== undefined ? String(patch.title || '').trim().slice(0, 120) : existing.title;
    const nextContent = patch.content !== undefined ? String(patch.content || '').trim().slice(0, 4000) : existing.content;
    const nextBadge = patch.badge !== undefined ? String(patch.badge || '').trim().slice(0, 24) : existing.badge;
    const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(existing.pinned);
    const nextPriority = patch.priority !== undefined && Number.isFinite(Number(patch.priority))
      ? Math.floor(Number(patch.priority))
      : Number(existing.priority);
    const nextShowMode = patch.showMode !== undefined ? String(patch.showMode || 'once').trim().slice(0, 24) : existing.show_mode;
    const nextActive = patch.active !== undefined ? (patch.active ? 1 : 0) : Number(existing.active);
    const nextStarts = patch.startsAt !== undefined && Number.isFinite(Number(patch.startsAt))
      ? Math.max(0, Math.floor(Number(patch.startsAt)))
      : Number(existing.starts_at);
    const nextEnds = patch.endsAt !== undefined && Number.isFinite(Number(patch.endsAt))
      ? Math.max(0, Math.floor(Number(patch.endsAt)))
      : Number(existing.ends_at);
    stmtUpdateAnnouncement.run(
      nextType, nextTitle, nextContent, nextBadge, nextPinned, nextPriority,
      nextShowMode, nextActive, nextStarts, nextEnds, now, cleanId
    );
    return mapAnnouncementRow(stmtGetAnnouncement.get(cleanId));
  }

  function deleteAnnouncement(id) {
    assertOpen();
    if (!id || typeof id !== 'string') return false;
    const res = stmtDeleteAnnouncement.run(id.trim());
    return Number(res?.changes || 0) > 0;
  }

  // --- System Mails & Claims ---
  const stmtGetSystemMail = db.prepare('SELECT * FROM system_mails WHERE id = ?');
  const stmtInsertSystemMail = db.prepare(`
    INSERT INTO system_mails (
      id, scope, target_user_ids_json, title, body, attachments_json,
      sender_name, expires_at, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtDeleteSystemMail = db.prepare('DELETE FROM system_mails WHERE id = ?');
  const stmtGetMailClaim = db.prepare('SELECT * FROM mail_claims WHERE mail_id = ? AND user_id = ?');
  const stmtUpsertMailRead = db.prepare(`
    INSERT INTO mail_claims (mail_id, user_id, read_at, claimed_at)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(mail_id, user_id) DO UPDATE SET
      read_at = CASE WHEN mail_claims.read_at > 0 THEN mail_claims.read_at ELSE excluded.read_at END
  `);
  const stmtUpsertMailClaim = db.prepare(`
    INSERT INTO mail_claims (mail_id, user_id, read_at, claimed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(mail_id, user_id) DO UPDATE SET
      read_at = CASE WHEN mail_claims.read_at > 0 THEN mail_claims.read_at ELSE excluded.read_at END,
      claimed_at = excluded.claimed_at
  `);
  const stmtCountMailStats = db.prepare(`
    SELECT
      SUM(CASE WHEN read_at > 0 THEN 1 ELSE 0 END) AS read_cnt,
      SUM(CASE WHEN claimed_at > 0 THEN 1 ELSE 0 END) AS claimed_cnt
    FROM mail_claims
    WHERE mail_id = ?
  `);

  function normalizeMailAttachments(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const coins = Number.isFinite(Number(src.coins)) ? Math.max(0, Math.min(MAX_REGULAR_COINS_SANITY, Math.floor(Number(src.coins)))) : 0;
    const xp = Number.isFinite(Number(src.xp)) ? Math.max(0, Math.min(1000000, Math.floor(Number(src.xp)))) : 0;
    const items = {};
    if (Array.isArray(src.items)) {
      for (const it of src.items) {
        if (!it || typeof it !== 'object') continue;
        const k = typeof it.id === 'string' ? it.id.trim() : (typeof it.itemId === 'string' ? it.itemId.trim() : '');
        const qty = Math.floor(Number(it.qty ?? it.count ?? 1));
        if (k && Number.isFinite(qty) && qty > 0) {
          items[k] = (items[k] || 0) + qty;
        }
      }
    } else if (src.items && typeof src.items === 'object') {
      for (const [k, v] of Object.entries(src.items)) {
        const cleanK = typeof k === 'string' ? k.trim() : '';
        const qty = Math.floor(Number(v));
        if (cleanK && Number.isFinite(qty) && qty > 0) {
          items[cleanK] = qty;
        }
      }
    }
    const vehicles = [];
    const seenVeh = new Set();
    if (Array.isArray(src.vehicles)) {
      for (const v of src.vehicles) {
        const cleanV = typeof v === 'string' ? v.trim() : '';
        if (cleanV && !REMOVED_PLAYER_VEHICLE_SET.has(cleanV) && !seenVeh.has(cleanV)) {
          seenVeh.add(cleanV);
          vehicles.push(cleanV);
        }
      }
    }
    const coupons = Array.isArray(src.coupons) ? src.coupons.filter((c) => c && (typeof c === 'object' || typeof c === 'string')).slice(0, 20) : [];
    return { coins, xp, items, vehicles, coupons };
  }

  function mailHasAttachments(att) {
    if (!att || typeof att !== 'object') return false;
    return (
      (Number(att.coins) || 0) > 0
      || (Number(att.xp) || 0) > 0
      || (att.items && Object.keys(att.items).length > 0)
      || (Array.isArray(att.vehicles) && att.vehicles.length > 0)
      || (Array.isArray(att.coupons) && att.coupons.length > 0)
    );
  }

  function mapSystemMailRow(r, { withStats = false } = {}) {
    if (!r) return null;
    const targetUserIds = Array.isArray(parseJsonSafe(r.target_user_ids_json, []))
      ? parseJsonSafe(r.target_user_ids_json, [])
      : [];
    const attachments = normalizeMailAttachments(parseJsonSafe(r.attachments_json, {}));
    const obj = {
      id: r.id,
      scope: r.scope === 'targeted' ? 'targeted' : 'all',
      targetUserIds,
      title: r.title || '',
      body: r.body || '',
      attachments,
      hasAttachments: mailHasAttachments(attachments),
      senderName: r.sender_name || '网上柳州运营团队',
      expiresAt: Number(r.expires_at) || 0,
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
    };
    if (withStats) {
      const st = stmtCountMailStats.get(r.id);
      obj.readCount = Number(st?.read_cnt || 0);
      obj.claimedCount = Number(st?.claimed_cnt || 0);
    }
    return obj;
  }

  function createSystemMail({
    id = '',
    scope = 'all',
    targetUserIds = [],
    title = '',
    body = '',
    attachments = {},
    senderName = '网上柳州运营团队',
    expiresAt = 0,
    createdBy = 'admin',
  } = {}) {
    assertOpen();
    const now = Date.now();
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim().slice(0, 64)
      : `mail_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const cleanScope = scope === 'targeted' ? 'targeted' : 'all';
    const cleanTargets = cleanScope === 'targeted' && Array.isArray(targetUserIds)
      ? Array.from(new Set(targetUserIds.map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    const normAtt = normalizeMailAttachments(attachments);
    stmtInsertSystemMail.run(
      cleanId,
      cleanScope,
      JSON.stringify(cleanTargets),
      String(title || '').trim().slice(0, 120),
      String(body || '').trim().slice(0, 4000),
      JSON.stringify(normAtt),
      String(senderName || '网上柳州运营团队').trim().slice(0, 48),
      Number.isFinite(Number(expiresAt)) ? Math.max(0, Math.floor(Number(expiresAt))) : 0,
      String(createdBy || 'admin').slice(0, 64),
      now
    );
    return mapSystemMailRow(stmtGetSystemMail.get(cleanId), { withStats: true });
  }

  function listSystemMails({ limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const total = Number(db.prepare('SELECT COUNT(*) AS cnt FROM system_mails').get()?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM system_mails
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `).all(safeLimit, safeOffset);
    return {
      items: rows.map((r) => mapSystemMailRow(r, { withStats: true })),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function deleteSystemMail(mailId) {
    assertOpen();
    if (!mailId || typeof mailId !== 'string') return false;
    const res = stmtDeleteSystemMail.run(mailId.trim());
    return Number(res?.changes || 0) > 0;
  }

  function isUserEligibleForMail(mail, userId) {
    if (!mail || !userId) return false;
    if (mail.scope === 'all') return true;
    return Array.isArray(mail.targetUserIds) && mail.targetUserIds.includes(userId);
  }

  const stmtListUserMails = db.prepare(`
    SELECT
      m.*,
      c.read_at AS c_read_at,
      c.claimed_at AS c_claimed_at
    FROM system_mails m
    LEFT JOIN mail_claims c ON c.mail_id = m.id AND c.user_id = ?
    WHERE (m.expires_at = 0 OR m.expires_at > ?)
    ORDER BY m.created_at DESC
    LIMIT 150
  `);

  function listUserMails(userId, now = Date.now()) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return [];
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const rows = stmtListUserMails.all(uid, ts);

    const out = [];
    for (const r of rows) {
      const mail = mapSystemMailRow(r);
      if (!isUserEligibleForMail(mail, uid)) continue;
      const readAt = Number(r.c_read_at) || 0;
      const claimedAt = Number(r.c_claimed_at) || 0;
      out.push({
        ...mail,
        readAt,
        claimedAt,
        isRead: readAt > 0,
        isClaimed: claimedAt > 0,
        claimable: mail.hasAttachments && claimedAt === 0,
      });
      if (out.length >= 100) break;
    }
    return out;
  }

  function markMailRead(mailId, userId) {
    assertOpen();
    const mid = typeof mailId === 'string' ? mailId.trim() : '';
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!mid || !uid) return { ok: false, status: 400, error: '无效邮件参数' };
    const mailRow = stmtGetSystemMail.get(mid);
    if (!mailRow) return { ok: false, status: 404, error: '邮件不存在' };
    const mail = mapSystemMailRow(mailRow);
    if (!isUserEligibleForMail(mail, uid)) {
      return { ok: false, status: 403, error: '无权查看此邮件' };
    }
    const now = Date.now();
    stmtUpsertMailRead.run(mid, uid, now);
    return { ok: true, mailId: mid, readAt: now };
  }

  function claimUserMail(mailId, userId) {
    assertOpen();
    const mid = typeof mailId === 'string' ? mailId.trim() : '';
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!mid || !uid) return { ok: false, status: 400, error: '无效邮件参数' };

    return runInTransaction(() => {
      const now = Date.now();
      const mailRow = stmtGetSystemMail.get(mid);
      if (!mailRow) return { ok: false, status: 404, error: '邮件不存在' };
      const mail = mapSystemMailRow(mailRow);
      if (!isUserEligibleForMail(mail, uid)) {
        return { ok: false, status: 403, error: '无权领取此邮件附件' };
      }
      if (mail.expiresAt > 0 && mail.expiresAt <= now) {
        return { ok: false, status: 410, error: '该邮件已过期' };
      }
      if (!mail.hasAttachments) {
        return { ok: false, status: 400, error: '该邮件没有可领取的附件' };
      }

      const existingClaim = stmtGetMailClaim.get(mid, uid);
      if (existingClaim && Number(existingClaim.claimed_at) > 0) {
        return { ok: false, status: 409, error: '该邮件附件已领取过' };
      }

      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '账号不存在' };
      const user = mapUserRow(userRow);
      const existingSave = mapSaveRow(stmtGetSave.get(uid));
      const profile = normalizeProfile(existingSave?.progress, user.residentNo, user.infiniteCoins);
      const att = mail.attachments;

      const granted = { coins: 0, xp: 0, items: {}, vehicles: [], coupons: [] };

      if (att.coins > 0) {
        if (!user.infiniteCoins) {
          const curCoins = Number.isFinite(Number(profile.coins)) ? Math.max(0, Math.round(Number(profile.coins))) : 0;
          profile.coins = Math.min(MAX_REGULAR_COINS_SANITY, curCoins + att.coins);
        }
        granted.coins = att.coins;
      }

      if (att.xp > 0) {
        const curXp = Number.isFinite(Number(profile.xp)) ? Math.max(0, Math.floor(Number(profile.xp))) : 0;
        profile.xp = curXp + att.xp;
        profile.level = Math.max(Number(profile.level) || 1, 1 + Math.floor(profile.xp / 200));
        granted.xp = att.xp;
      }

      if (att.items && Object.keys(att.items).length > 0) {
        const inv = profile.inventory && typeof profile.inventory === 'object' && !Array.isArray(profile.inventory)
          ? { ...profile.inventory }
          : {};
        for (const [itemId, qty] of Object.entries(att.items)) {
          const curQty = Number.isFinite(Number(inv[itemId])) ? Math.max(0, Math.floor(Number(inv[itemId]))) : 0;
          inv[itemId] = curQty + qty;
          granted.items[itemId] = qty;
        }
        profile.inventory = inv;
      }

      if (Array.isArray(att.vehicles) && att.vehicles.length > 0) {
        const unlocked = new Set(Array.isArray(profile.unlockedVehicles) ? profile.unlockedVehicles : ['ninebot']);
        for (const vid of att.vehicles) {
          if (!REMOVED_PLAYER_VEHICLE_SET.has(vid)) {
            if (!unlocked.has(vid)) granted.vehicles.push(vid);
            unlocked.add(vid);
          }
        }
        profile.unlockedVehicles = Array.from(unlocked);
      }

      if (Array.isArray(att.coupons) && att.coupons.length > 0) {
        const curCoupons = Array.isArray(profile.coupons) ? [...profile.coupons] : [];
        const existingCodes = new Set(curCoupons.map((c) => (c && typeof c === 'object' ? c.code : c)).filter(Boolean));
        for (const cp of att.coupons) {
          const cpCode = cp && typeof cp === 'object' ? cp.code : cp;
          if (cpCode && existingCodes.has(cpCode)) continue;
          if (cpCode) existingCodes.add(cpCode);
          curCoupons.push(cp);
          granted.coupons.push(cp);
        }
        profile.coupons = curCoupons;
      }

      const nextRev = (existingSave ? existingSave.saveRevision : 1) + 1;
      persistSaveRow({
        userId: uid,
        x: existingSave ? existingSave.x : null,
        y: existingSave ? existingSave.y : null,
        z: existingSave ? existingSave.z : null,
        yaw: existingSave ? existingSave.yaw : null,
        vehicleId: existingSave ? existingSave.vehicleId : null,
        mode: existingSave ? existingSave.mode : 'foot',
        stateJson: JSON.stringify(existingSave?.state || {}),
        profile,
        saveRevision: nextRev,
        updatedAt: now,
      });

      stmtUpsertMailClaim.run(mid, uid, now, now);

      if (!user.leaderboardBanned) {
        syncNetWorthLeaderboard(uid, profile, { now, user, prevProfile: existingSave?.progress || null });
      }

      const returnedProfile = rehydrateAccountProfile(uid, profile);
      return {
        ok: true,
        mailId: mid,
        profile: returnedProfile,
        saveRevision: nextRev,
        granted,
        claimedAt: now,
      };
    });
  }

  // =========================================================================
  // 运营后台 Module 3: Player GM, Save Snapshots, Ban/Mute & Invites
  // =========================================================================
  const stmtInsertSaveSnapshot = db.prepare(`
    INSERT INTO player_save_snapshots (
      user_id, save_revision, reason, operator, state_json, progress_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtGetSaveSnapshot = db.prepare('SELECT * FROM player_save_snapshots WHERE id = ? AND user_id = ?');
  const stmtListSaveSnapshotsMeta = db.prepare(`
    SELECT
      id,
      user_id,
      save_revision,
      reason,
      operator,
      created_at,
      json_extract(progress_json, '$.name') AS p_name,
      json_extract(progress_json, '$.coins') AS p_coins,
      json_extract(progress_json, '$.level') AS p_level
    FROM player_save_snapshots
    WHERE user_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `);
  const stmtSetUserBan = db.prepare(`
    UPDATE users SET banned_until = ?, ban_reason = ?, updated_at = ? WHERE id = ?
  `);
  const stmtRecordUserLogin = db.prepare(`
    UPDATE users SET last_login_at = ?, last_ip = ?, updated_at = ? WHERE id = ?
  `);
  const stmtSetUserLbBanned = db.prepare(`
    UPDATE users SET leaderboard_banned = ?, updated_at = ? WHERE id = ?
  `);
  const stmtDeleteAllLbEntriesForUser = db.prepare('DELETE FROM leaderboard_entries WHERE user_id = ?');
  const stmtDeleteAllLbBaselinesForUser = db.prepare('DELETE FROM leaderboard_weekly_baselines WHERE user_id = ?');
  const stmtInsertInviteAdmin = db.prepare(`
    INSERT INTO invites (code, type, label, max_uses, used_count, owner, disabled, expires_at, created_at)
    VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)
  `);
  const stmtUpdateInviteAdmin = db.prepare(`
    UPDATE invites SET disabled = ?, max_uses = ?, expires_at = ?, label = ? WHERE code = ?
  `);

  function adminSearchPlayers({ q = '', status = 'all', limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const now = Date.now();
    const where = [];
    const params = [];

    if (typeof q === 'string' && q.trim()) {
      const like = `%${q.trim()}%`;
      where.push(`(
        u.id LIKE ?
        OR u.username LIKE ?
        OR u.username_key LIKE ?
        OR u.resident_no LIKE ?
        OR ps.nickname LIKE ?
      )`);
      params.push(like, like, like, like, like);
    }

    if (status === 'muted') {
      where.push('u.muted_until > ?');
      params.push(now);
    } else if (status === 'banned') {
      where.push('u.banned_until > ?');
      params.push(now);
    } else if (status === 'flagged') {
      where.push('u.username_flagged = 1');
    } else if (status === 'leaderboard_banned') {
      where.push('u.leaderboard_banned = 1');
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM users u
      LEFT JOIN player_saves ps ON ps.user_id = u.id
      ${whereSql}
    `).get(...params)?.cnt || 0);

    // 严禁 SELECT ps.progress_json 整包（含大图 idCard.photoDataUrl），仅提取标量字段
    const rows = db.prepare(`
      SELECT
        u.id,
        u.username,
        u.username_key,
        u.resident_no,
        u.role,
        u.infinite_coins,
        u.invited_by,
        u.personal_invite_code,
        u.rename_chances,
        u.muted_until,
        u.banned_until,
        u.ban_reason,
        u.username_flagged,
        u.leaderboard_banned,
        u.created_at,
        u.updated_at,
        u.last_login_at,
        u.last_ip,
        ps.nickname AS p_name,
        ps.coins AS p_coins,
        ps.level AS p_level,
        ps.xp AS p_xp,
        ps.title AS p_title,
        ps.x,
        ps.y,
        ps.z,
        ps.vehicle_id,
        ps.mode,
        ps.save_revision,
        ps.updated_at AS save_updated_at,
        cm.title AS cm_title,
        cm.bio AS cm_bio,
        cm.home_school AS cm_home_school
      FROM users u
      LEFT JOIN player_saves ps ON ps.user_id = u.id
      LEFT JOIN citizen_meta cm ON cm.user_id = u.id
      ${whereSql}
      ORDER BY u.updated_at DESC, u.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => {
        const author = isAuthorAccount(r);
        return {
          id: r.id,
          username: r.username,
          usernameKey: r.username_key,
          residentNo: r.resident_no || '',
          role: author ? 'author' : 'resident',
          infiniteCoins: author,
          nick: (typeof r.p_name === 'string' && r.p_name.trim()) ? r.p_name.trim() : r.username,
          coins: author ? AUTHOR_INFINITE_COINS : (Number.isFinite(Number(r.p_coins)) ? Math.round(Number(r.p_coins)) : STARTING_COINS),
          level: Number.isFinite(Number(r.p_level)) ? Math.max(1, Math.floor(Number(r.p_level))) : 1,
          xp: Number.isFinite(Number(r.p_xp)) ? Math.max(0, Math.floor(Number(r.p_xp))) : 0,
          title: r.cm_title || r.p_title || '柳州新市民',
          bio: r.cm_bio || '',
          homeSchool: r.cm_home_school || '',
          x: toFiniteNumberOrNull(r.x),
          y: toFiniteNumberOrNull(r.y),
          z: toFiniteNumberOrNull(r.z),
          vehicleId: sanitizeSavedVehicleId(r.vehicle_id),
          mode: sanitizeSavedMode(r.mode, r.vehicle_id),
          saveRevision: Math.max(1, Number(r.save_revision) || 1),
          saveUpdatedAt: Number(r.save_updated_at) || 0,
          invitedBy: r.invited_by || '',
          personalInviteCode: r.personal_invite_code || '',
          renameChances: Math.max(0, Number(r.rename_chances) || 0),
          mutedUntil: Number(r.muted_until) || 0,
          bannedUntil: Number(r.banned_until) || 0,
          banReason: r.ban_reason || '',
          usernameFlagged: Number(r.username_flagged) === 1,
          leaderboardBanned: Number(r.leaderboard_banned) === 1,
          createdAt: Number(r.created_at) || 0,
          updatedAt: Number(r.updated_at) || 0,
          lastLoginAt: Number(r.last_login_at) || 0,
          lastIp: r.last_ip || '',
        };
      }),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function createSaveSnapshot(userId, { reason = 'manual', operator = 'admin' } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return null;
    const rawSave = stmtGetSave.get(uid);
    if (!rawSave) return null;
    const now = Date.now();
    const rev = Math.max(1, Number(rawSave.save_revision) || 1);
    const res = stmtInsertSaveSnapshot.run(
      uid,
      rev,
      String(reason || 'manual').slice(0, 120),
      String(operator || 'admin').slice(0, 64),
      rawSave.state_json || '{}',
      rawSave.progress_json || '{}',
      now
    );
    return {
      id: Number(res?.lastInsertRowid || 0),
      userId: uid,
      saveRevision: rev,
      reason: String(reason || 'manual').slice(0, 120),
      operator: String(operator || 'admin').slice(0, 64),
      createdAt: now,
    };
  }

  function listSaveSnapshots(userId, limit = 20) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return [];
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 20)));
    return stmtListSaveSnapshotsMeta.all(uid, safeLimit).map((r) => ({
      id: Number(r.id),
      userId: r.user_id,
      saveRevision: Math.max(1, Number(r.save_revision) || 1),
      reason: r.reason || '',
      operator: r.operator || '',
      name: r.p_name || '',
      coins: Number.isFinite(Number(r.p_coins)) ? Math.round(Number(r.p_coins)) : null,
      level: Number.isFinite(Number(r.p_level)) ? Math.floor(Number(r.p_level)) : null,
      createdAt: Number(r.created_at) || 0,
    }));
  }

  function adminGetPlayerDetail(userId, { includePhoto = false } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return null;
    const uRow = stmtGetUserById.get(uid) || stmtGetUserByResidentNo.get(uid) || stmtGetUserByUsernameKey.get(uid.toLowerCase());
    if (!uRow) return null;
    const user = mapUserRow(uRow);
    const { passwordSalt, passwordHash, securityAnswerSalt, securityAnswerHash, ...publicUser } = user;
    const save = mapSaveRow(stmtGetSave.get(user.id));
    const progress = normalizeProfile(save?.progress, user.residentNo, user.infiniteCoins);
    let photoBytes = 0;
    if (includePhoto) {
      rehydrateAccountProfile(user.id, progress);
      const photoStr = typeof progress?.idCard?.photoDataUrl === 'string' ? progress.idCard.photoDataUrl : '';
      photoBytes = Buffer.byteLength(photoStr, 'utf8');
    } else {
      const photoMeta = stmtGetPlayerPhotoMeta.get(user.id);
      const inlineStr = typeof progress?.idCard?.photoDataUrl === 'string' ? progress.idCard.photoDataUrl : '';
      photoBytes = Math.max(Number(photoMeta?.photo_bytes) || 0, Buffer.byteLength(inlineStr, 'utf8'));
      stripPhotoMarkerInMemory(progress);
      if (progress.idCard) {
        progress.idCard = { ...progress.idCard, photoDataUrl: '' };
      }
    }
    const citizenMeta = getCitizenMeta(user.id);
    const netWorth = computeNetWorthFromProfile(progress);
    const snapshots = listSaveSnapshots(user.id, 20);
    const activeSessionCount = Number(
      db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ? AND expires_at > ?').get(user.id, Date.now())?.cnt || 0
    );
    const personalInvite = user.personalInviteCode ? getInvite(user.personalInviteCode) : null;
    const recentCoupons = listUserCoupons(user.id).slice(0, 30);

    return {
      user: publicUser,
      citizenMeta,
      personalInvite,
      activeSessionCount,
      netWorth,
      save: {
        userId: user.id,
        x: save ? save.x : null,
        y: save ? save.y : null,
        z: save ? save.z : null,
        yaw: save ? save.yaw : null,
        vehicleId: save ? save.vehicleId : null,
        mode: save ? save.mode : 'foot',
        state: save ? save.state : {},
        progress,
        saveRevision: save ? save.saveRevision : 1,
        updatedAt: save ? save.updatedAt : 0,
        photoBytes,
      },
      snapshots,
      recentCoupons,
    };
  }

  function adminUpdatePlayerSave(userId, patch = {}, { operator = 'admin', reason = 'gm_edit' } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标玩家 ID' };

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标玩家不存在' };
      const user = mapUserRow(userRow);
      const existing = mapSaveRow(stmtGetSave.get(uid));
      const now = Date.now();

      const snap = existing
        ? createSaveSnapshot(uid, { reason: `pre_edit:${String(reason || 'gm_edit').slice(0, 80)}`, operator })
        : null;

      let nextProfile = patch.fullProgress && typeof patch.fullProgress === 'object'
        ? mergeProfile(existing?.progress, patch.fullProgress, user.residentNo, user.infiniteCoins)
        : normalizeProfile(existing?.progress, user.residentNo, user.infiniteCoins);

      if (patch.coins !== undefined && Number.isFinite(Number(patch.coins))) {
        nextProfile.coins = Math.max(0, Math.min(MAX_REGULAR_COINS_SANITY, Math.round(Number(patch.coins))));
      }
      if (patch.coinsDelta !== undefined && Number.isFinite(Number(patch.coinsDelta))) {
        const cur = Number.isFinite(Number(nextProfile.coins)) ? Math.round(Number(nextProfile.coins)) : 0;
        nextProfile.coins = Math.max(0, Math.min(MAX_REGULAR_COINS_SANITY, cur + Math.round(Number(patch.coinsDelta))));
      }
      if (patch.xp !== undefined && Number.isFinite(Number(patch.xp))) {
        nextProfile.xp = Math.max(0, Math.floor(Number(patch.xp)));
        nextProfile.level = Math.max(1, 1 + Math.floor(nextProfile.xp / 200));
      }
      if (patch.xpDelta !== undefined && Number.isFinite(Number(patch.xpDelta))) {
        const curXp = Number.isFinite(Number(nextProfile.xp)) ? Math.floor(Number(nextProfile.xp)) : 0;
        nextProfile.xp = Math.max(0, curXp + Math.floor(Number(patch.xpDelta)));
        nextProfile.level = Math.max(Number(nextProfile.level) || 1, 1 + Math.floor(nextProfile.xp / 200));
      }
      if (patch.level !== undefined && Number.isFinite(Number(patch.level))) {
        nextProfile.level = Math.max(1, Math.min(999, Math.floor(Number(patch.level))));
      }

      if (Array.isArray(patch.unlockedVehicles)) {
        const cleaned = sanitizeProfileVehicles(patch.unlockedVehicles, nextProfile.rentals);
        nextProfile.unlockedVehicles = cleaned.unlockedVehicles;
      }
      if (Array.isArray(patch.addVehicles) && patch.addVehicles.length > 0) {
        const cleaned = sanitizeProfileVehicles([...(nextProfile.unlockedVehicles || []), ...patch.addVehicles], nextProfile.rentals);
        nextProfile.unlockedVehicles = cleaned.unlockedVehicles;
      }
      if (Array.isArray(patch.removeVehicles) && patch.removeVehicles.length > 0) {
        const remSet = new Set(patch.removeVehicles.map((v) => String(v || '').trim()));
        remSet.delete('ninebot');
        nextProfile.unlockedVehicles = (nextProfile.unlockedVehicles || ['ninebot']).filter((v) => !remSet.has(v));
        if (!nextProfile.unlockedVehicles.includes('ninebot')) nextProfile.unlockedVehicles.unshift('ninebot');
      }

      if (patch.inventory && typeof patch.inventory === 'object' && !Array.isArray(patch.inventory)) {
        const nextInv = {};
        for (const [k, v] of Object.entries(patch.inventory)) {
          const qty = Math.floor(Number(v));
          if (k && Number.isFinite(qty) && qty > 0) nextInv[k] = qty;
        }
        nextProfile.inventory = nextInv;
      }
      if (patch.inventoryDelta && typeof patch.inventoryDelta === 'object' && !Array.isArray(patch.inventoryDelta)) {
        const nextInv = { ...(nextProfile.inventory || {}) };
        for (const [k, v] of Object.entries(patch.inventoryDelta)) {
          const delta = Math.floor(Number(v));
          if (!k || !Number.isFinite(delta)) continue;
          const nextQty = Math.max(0, (Math.floor(Number(nextInv[k]) || 0)) + delta);
          if (nextQty > 0) nextInv[k] = nextQty;
          else delete nextInv[k];
        }
        nextProfile.inventory = nextInv;
      }

      if (patch.day1 && typeof patch.day1 === 'object') {
        nextProfile.day1 = { ...(nextProfile.day1 || {}), ...patch.day1 };
      }
      if (Array.isArray(patch.completedSideQuests)) {
        nextProfile.completedSideQuests = Array.from(new Set(patch.completedSideQuests.map((x) => String(x || '').trim()).filter(Boolean)));
      }
      if (Array.isArray(patch.coupons)) {
        nextProfile.coupons = [...patch.coupons];
      }
      if (typeof patch.name === 'string' && patch.name.trim()) {
        nextProfile.name = patch.name.trim().slice(0, 16);
      }
      if (patch.life && typeof patch.life === 'object') {
        nextProfile.life = { ...(nextProfile.life || {}), ...patch.life };
      }
      if (patch.fishing && typeof patch.fishing === 'object') {
        nextProfile.fishing = { ...(nextProfile.fishing || {}), ...patch.fishing };
      }
      if (patch.ringToss && typeof patch.ringToss === 'object') {
        nextProfile.ringToss = { ...(nextProfile.ringToss || {}), ...patch.ringToss };
      }
      if (Array.isArray(patch.radarFound)) {
        nextProfile.radarFound = Array.from(new Set(patch.radarFound.map((x) => String(x || '').trim()).filter(Boolean)));
      }
      if (Array.isArray(patch.stampedLandmarks)) {
        nextProfile.stampedLandmarks = Array.from(new Set(patch.stampedLandmarks.map((x) => String(x || '').trim()).filter(Boolean)));
      }

      // 始终锁定 residentNo 与 author 无限币规则，保留原 photoDataUrl
      nextProfile = mergeProfile(existing?.progress, nextProfile, user.residentNo, user.infiniteCoins);

      const pos = patch.position && typeof patch.position === 'object' ? patch.position : patch;
      const nextX = pos.x !== undefined ? toFiniteNumberOrNull(pos.x) : (existing ? existing.x : null);
      const nextY = pos.y !== undefined ? toFiniteNumberOrNull(pos.y) : (existing ? existing.y : null);
      const nextZ = pos.z !== undefined ? toFiniteNumberOrNull(pos.z) : (existing ? existing.z : null);
      const nextYaw = pos.yaw !== undefined ? toFiniteNumberOrNull(pos.yaw) : (existing ? existing.yaw : null);
      const nextVehicleId = patch.vehicleId !== undefined
        ? sanitizeSavedVehicleId(patch.vehicleId)
        : (existing ? existing.vehicleId : null);
      const nextMode = typeof patch.mode === 'string' && patch.mode.trim()
        ? sanitizeSavedMode(patch.mode.trim(), nextVehicleId)
        : (existing ? existing.mode : 'foot');
      const nextState = patch.state && typeof patch.state === 'object'
        ? { ...(existing?.state || {}), ...patch.state }
        : (existing?.state || {});
      const nextRev = (existing ? existing.saveRevision : 1) + 1;

      persistSaveRow({
        userId: uid,
        x: nextX,
        y: nextY,
        z: nextZ,
        yaw: nextYaw,
        vehicleId: nextVehicleId,
        mode: nextMode,
        stateJson: JSON.stringify(nextState),
        profile: nextProfile,
        saveRevision: nextRev,
        updatedAt: now,
      });

      if (!user.leaderboardBanned) {
        syncNetWorthLeaderboard(uid, nextProfile, { now, user, prevProfile: existing?.progress || null });
        syncProgressGameplayAllBests(uid, nextProfile, { now, user });
      }

      const returnedProfile = rehydrateAccountProfile(uid, nextProfile);
      return {
        ok: true,
        userId: uid,
        profile: returnedProfile,
        saveRevision: nextRev,
        snapshotId: snap ? snap.id : null,
        updatedAt: now,
      };
    });
  }

  function adminRollbackSaveSnapshot(userId, snapshotId, { operator = 'admin', reason = 'gm_rollback' } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const sid = Number(snapshotId);
    if (!uid || !Number.isInteger(sid) || sid <= 0) {
      return { ok: false, status: 400, error: '无效的快照参数' };
    }

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标玩家不存在' };
      const user = mapUserRow(userRow);
      const snapRow = stmtGetSaveSnapshot.get(sid, uid);
      if (!snapRow) return { ok: false, status: 404, error: '未找到指定存档快照' };

      const existing = mapSaveRow(stmtGetSave.get(uid));
      const safetySnap = existing
        ? createSaveSnapshot(uid, { reason: `pre_rollback:#${sid}:${String(reason || '').slice(0, 60)}`, operator })
        : null;

      const restoredState = parseJsonSafe(snapRow.state_json, {});
      const restoredProgRaw = parseJsonSafe(snapRow.progress_json, {});
      const restoredProfile = normalizeProfile(restoredProgRaw, user.residentNo, user.infiniteCoins);
      const nextRev = (existing ? existing.saveRevision : 1) + 1;
      const now = Date.now();

      persistSaveRow({
        userId: uid,
        x: existing ? existing.x : null,
        y: existing ? existing.y : null,
        z: existing ? existing.z : null,
        yaw: existing ? existing.yaw : null,
        vehicleId: existing ? existing.vehicleId : null,
        mode: existing ? existing.mode : 'foot',
        stateJson: JSON.stringify(restoredState),
        profile: restoredProfile,
        saveRevision: nextRev,
        updatedAt: now,
      });

      if (!user.leaderboardBanned) {
        syncNetWorthLeaderboard(uid, restoredProfile, { now, user, prevProfile: existing?.progress || null });
        syncProgressGameplayAllBests(uid, restoredProfile, { now, user });
      }
      rehydrateAccountProfile(uid, restoredProfile);

      return {
        ok: true,
        userId: uid,
        restoredSnapshotId: sid,
        safetySnapshotId: safetySnap ? safetySnap.id : null,
        profile: restoredProfile,
        saveRevision: nextRev,
        updatedAt: now,
      };
    });
  }

  function setUserBan(userId, { bannedUntil = 0, reason = '' } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };
    const uRow = stmtGetUserById.get(uid);
    if (!uRow) return { ok: false, status: 404, error: '目标用户不存在' };
    const until = Number.isFinite(Number(bannedUntil)) ? Math.max(0, Math.floor(Number(bannedUntil))) : 0;
    const cleanReason = until > 0 ? String(reason || '违反社区或游戏规则').trim().slice(0, 200) : '';
    const now = Date.now();
    stmtSetUserBan.run(until, cleanReason, now, uid);
    if (until > now) {
      stmtDeleteSessionsByUser.run(uid);
    }
    return { ok: true, userId: uid, bannedUntil: until, banReason: cleanReason };
  }

  function recordUserLogin(userId, ip = '') {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return false;
    const now = Date.now();
    stmtRecordUserLogin.run(now, String(ip || '').trim().slice(0, 64), now, uid);
    recordUserDailyActivity(uid, now);
    return true;
  }

  function setUserLeaderboardBanned(userId, banned) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标用户 ID' };
    const uRow = stmtGetUserById.get(uid);
    if (!uRow) return { ok: false, status: 404, error: '目标用户不存在' };
    const flag = banned ? 1 : 0;
    runInTransaction(() => {
      stmtSetUserLbBanned.run(flag, Date.now(), uid);
      if (flag === 1) {
        stmtDeleteAllLbEntriesForUser.run(uid);
        stmtDeleteAllLbBaselinesForUser.run(uid);
      }
    });
    return { ok: true, userId: uid, leaderboardBanned: flag === 1 };
  }

  // --- Invite Management ---

  function generateRandomInviteCode(prefix = 'LZ') {
    const cleanPrefix = String(prefix || 'LZ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'LZ';
    for (let attempt = 0; attempt < 64; attempt++) {
      const bytes = crypto.randomBytes(6);
      let suffix = '';
      for (let i = 0; i < 6; i++) {
        suffix += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
      }
      const code = `${cleanPrefix}-${suffix}`;
      if (!stmtGetInvite.get(code)) return code;
    }
    return `${cleanPrefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  function adminListInvites({ search = '', type = '', limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(code LIKE ? OR label LIKE ? OR owner LIKE ?)');
      params.push(like, like, like);
    }
    if (typeof type === 'string' && type.trim()) {
      where.push('type = ?');
      params.push(type.trim());
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM invites ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM invites
      ${whereSql}
      ORDER BY created_at DESC, code ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapInviteRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function adminCreateInviteBatch({
    count = 1,
    prefix = 'LZ',
    maxUses = 1,
    label = '',
    expiresAt = 0,
    type = 'admin',
    owner = 'admin',
    customCode = '',
  } = {}) {
    assertOpen();
    const safeMaxUses = Math.max(1, Math.min(100000, Math.floor(Number(maxUses) || 1)));
    const safeExpires = Number.isFinite(Number(expiresAt)) ? Math.max(0, Math.floor(Number(expiresAt))) : 0;
    const cleanLabel = String(label || '').trim().slice(0, 80);
    const cleanType = String(type || 'admin').trim().slice(0, 24) || 'admin';
    const cleanOwner = String(owner || 'admin').trim().slice(0, 64) || 'admin';
    const now = Date.now();

    return runInTransaction(() => {
      const created = [];
      const custom = typeof customCode === 'string' ? customCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) : '';
      if (custom) {
        if (stmtGetInvite.get(custom)) {
          return { ok: false, status: 409, error: `邀请码 ${custom} 已存在` };
        }
        stmtInsertInviteAdmin.run(custom, cleanType, cleanLabel || '运营定制码', safeMaxUses, cleanOwner, safeExpires, now);
        created.push(mapInviteRow(stmtGetInvite.get(custom)));
      } else {
        const safeCount = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
        for (let i = 0; i < safeCount; i++) {
          const code = generateRandomInviteCode(prefix);
          stmtInsertInviteAdmin.run(code, cleanType, cleanLabel || '后台批量生成', safeMaxUses, cleanOwner, safeExpires, now);
          created.push(mapInviteRow(stmtGetInvite.get(code)));
        }
      }
      return { ok: true, codes: created };
    });
  }

  function adminUpdateInvite(code, { disabled, maxUses, expiresAt, label } = {}) {
    assertOpen();
    const cleanCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (!cleanCode) return { ok: false, status: 400, error: '缺少邀请码' };
    const existing = stmtGetInvite.get(cleanCode);
    if (!existing) return { ok: false, status: 404, error: '邀请码不存在' };

    const nextDisabled = disabled !== undefined ? (disabled ? 1 : 0) : Number(existing.disabled);
    const nextMaxUses = maxUses !== undefined && Number.isFinite(Number(maxUses))
      ? Math.max(0, Math.min(1000000, Math.floor(Number(maxUses))))
      : Number(existing.max_uses);
    const nextExpires = expiresAt !== undefined && Number.isFinite(Number(expiresAt))
      ? Math.max(0, Math.floor(Number(expiresAt)))
      : Number(existing.expires_at);
    const nextLabel = label !== undefined ? String(label || '').trim().slice(0, 80) : existing.label;

    stmtUpdateInviteAdmin.run(nextDisabled, nextMaxUses, nextExpires, nextLabel, cleanCode);
    return { ok: true, invite: mapInviteRow(stmtGetInvite.get(cleanCode)) };
  }

  function getInviteReferralRanking(limit = 20) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 20)));
    const rows = db.prepare(`
      SELECT
        i.code,
        i.type,
        i.label,
        i.owner,
        i.max_uses,
        i.used_count,
        COUNT(u.id) AS invited_users_count
      FROM invites i
      LEFT JOIN users u ON u.invited_by = i.code
      GROUP BY i.code
      HAVING i.used_count > 0 OR COUNT(u.id) > 0
      ORDER BY invited_users_count DESC, i.used_count DESC
      LIMIT ?
    `).all(safeLimit);
    return rows.map((r) => ({
      code: r.code,
      type: r.type,
      label: r.label,
      owner: r.owner,
      maxUses: Number(r.max_uses) || 0,
      usedCount: Number(r.used_count) || 0,
      invitedUsersCount: Number(r.invited_users_count) || 0,
    }));
  }

  // =========================================================================
  // 运营后台 Module 4: Moderation Words, Logs & Reports (NO moments/forum)
  // =========================================================================
  const VALID_MOD_WORD_MODES = new Set(['block', 'mask', 'allow', 'regex', 'strict']);
  const VALID_REPORT_STATUSES = new Set(['open', 'resolved', 'dismissed']);

  const stmtGetModWordById = db.prepare('SELECT * FROM moderation_words WHERE id = ?');
  const stmtGetModWordByTerm = db.prepare('SELECT * FROM moderation_words WHERE term = ?');
  const stmtInsertModWord = db.prepare(`
    INSERT INTO moderation_words (term, mode, category, enabled, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateModWordById = db.prepare(`
    UPDATE moderation_words
    SET term = ?, mode = ?, category = ?, enabled = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtDeleteModWordById = db.prepare('DELETE FROM moderation_words WHERE id = ?');
  const stmtDeleteModWordByTerm = db.prepare('DELETE FROM moderation_words WHERE term = ?');
  const stmtGetEnabledModWords = db.prepare(`
    SELECT id, term, mode, category, enabled, created_by, created_at, updated_at
    FROM moderation_words
    WHERE enabled = 1
    ORDER BY id ASC
  `);
  const stmtInsertModLog = db.prepare(`
    INSERT INTO moderation_logs (
      scene, user_id, username, nick, original_text, action, reason, matched_terms, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtInsertReport = db.prepare(`
    INSERT INTO player_reports (
      reporter_user_id, reporter_nick, target_user_id, target_nick,
      category, reason, evidence_json, status, resolution_note, handled_by, handled_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', '', '', 0, ?)
  `);
  const stmtGetReport = db.prepare('SELECT * FROM player_reports WHERE id = ?');
  const stmtResolveReport = db.prepare(`
    UPDATE player_reports
    SET status = ?, resolution_note = ?, handled_by = ?, handled_at = ?
    WHERE id = ?
  `);

  function mapModWordRow(r) {
    if (!r) return null;
    return {
      id: Number(r.id),
      term: r.term,
      mode: VALID_MOD_WORD_MODES.has(r.mode) ? r.mode : 'block',
      category: r.category || 'general',
      enabled: Number(r.enabled) === 1,
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function getModerationWordById(id) {
    assertOpen();
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    return mapModWordRow(stmtGetModWordById.get(numId));
  }

  function listModerationWords({ search = '', mode = '', category = '', enabled = null, limit = 100, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(term LIKE ? OR category LIKE ?)');
      params.push(like, like);
    }
    if (VALID_MOD_WORD_MODES.has(mode)) {
      where.push('mode = ?');
      params.push(mode);
    }
    if (typeof category === 'string' && category.trim()) {
      where.push('category = ?');
      params.push(category.trim());
    }
    if (enabled === true || enabled === false) {
      where.push('enabled = ?');
      params.push(enabled ? 1 : 0);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM moderation_words ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM moderation_words
      ${whereSql}
      ORDER BY updated_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapModWordRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function upsertModerationWord({
    id = null,
    term = '',
    mode = 'block',
    category = 'general',
    enabled = true,
    createdBy = 'admin',
  } = {}) {
    assertOpen();
    const cleanTerm = typeof term === 'string' ? term.trim().slice(0, 200) : '';
    if (!cleanTerm) return { ok: false, status: 400, error: '敏感词或规则不能为空' };
    const cleanMode = VALID_MOD_WORD_MODES.has(mode) ? mode : 'block';
    const cleanCategory = String(category || 'general').trim().slice(0, 32) || 'general';
    const cleanEnabled = enabled ? 1 : 0;
    const now = Date.now();

    if (id !== null && id !== undefined && Number.isInteger(Number(id)) && Number(id) > 0) {
      const numId = Number(id);
      const existing = stmtGetModWordById.get(numId);
      if (!existing) return { ok: false, status: 404, error: '词条不存在' };
      const conflict = stmtGetModWordByTerm.get(cleanTerm);
      if (conflict && Number(conflict.id) !== numId) {
        return { ok: false, status: 409, error: '该词条已存在' };
      }
      stmtUpdateModWordById.run(cleanTerm, cleanMode, cleanCategory, cleanEnabled, now, numId);
      return { ok: true, word: mapModWordRow(stmtGetModWordById.get(numId)) };
    }

    const byTerm = stmtGetModWordByTerm.get(cleanTerm);
    if (byTerm) {
      stmtUpdateModWordById.run(cleanTerm, cleanMode, cleanCategory, cleanEnabled, now, Number(byTerm.id));
      return { ok: true, word: mapModWordRow(stmtGetModWordById.get(Number(byTerm.id))) };
    }

    const res = stmtInsertModWord.run(
      cleanTerm,
      cleanMode,
      cleanCategory,
      cleanEnabled,
      String(createdBy || 'admin').slice(0, 64),
      now,
      now
    );
    return { ok: true, word: mapModWordRow(stmtGetModWordById.get(Number(res.lastInsertRowid))) };
  }

  function deleteModerationWord(idOrTerm) {
    assertOpen();
    if (typeof idOrTerm === 'number' || (typeof idOrTerm === 'string' && /^\d+$/.test(idOrTerm.trim()))) {
      const res = stmtDeleteModWordById.run(Number(idOrTerm));
      return Number(res?.changes || 0) > 0;
    }
    if (typeof idOrTerm === 'string' && idOrTerm.trim()) {
      const res = stmtDeleteModWordByTerm.run(idOrTerm.trim());
      return Number(res?.changes || 0) > 0;
    }
    return false;
  }

  function getEnabledModerationWords() {
    assertOpen();
    return stmtGetEnabledModWords.all().map(mapModWordRow);
  }

  function logModerationEvent({
    scene = 'chat',
    userId = '',
    username = '',
    nick = '',
    originalText = '',
    action = 'block',
    reason = '',
    matchedTerms = '',
    source = 'local',
    createdAt = Date.now(),
  } = {}) {
    assertOpen();
    const ts = Number.isFinite(Number(createdAt)) ? Math.floor(Number(createdAt)) : Date.now();
    const matchedStr = Array.isArray(matchedTerms)
      ? matchedTerms.map((x) => String(x || '').trim()).filter(Boolean).join(',').slice(0, 300)
      : String(matchedTerms || '').slice(0, 300);
    const res = stmtInsertModLog.run(
      String(scene || 'chat').slice(0, 32),
      String(userId || '').slice(0, 64),
      String(username || '').slice(0, 64),
      String(nick || '').slice(0, 64),
      String(originalText || '').slice(0, 500),
      String(action || 'block').slice(0, 32),
      String(reason || '').slice(0, 200),
      matchedStr,
      String(source || 'local').slice(0, 32),
      ts
    );
    return { id: Number(res?.lastInsertRowid || 0), createdAt: ts };
  }

  function listModerationLogs({ scene = '', action = '', userId = '', search = '', limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof scene === 'string' && scene.trim()) {
      where.push('scene = ?');
      params.push(scene.trim());
    }
    if (typeof action === 'string' && action.trim()) {
      where.push('action = ?');
      params.push(action.trim());
    }
    if (typeof userId === 'string' && userId.trim()) {
      where.push('user_id = ?');
      params.push(userId.trim());
    }
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(original_text LIKE ? OR nick LIKE ? OR username LIKE ? OR matched_terms LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM moderation_logs ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM moderation_logs
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        scene: r.scene,
        userId: r.user_id,
        username: r.username,
        nick: r.nick,
        originalText: r.original_text,
        action: r.action,
        reason: r.reason,
        matchedTerms: r.matched_terms ? r.matched_terms.split(',').filter(Boolean) : [],
        source: r.source,
        createdAt: Number(r.created_at) || 0,
      })),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function mapReportRow(r) {
    if (!r) return null;
    return {
      id: Number(r.id),
      reporterUserId: r.reporter_user_id,
      reporterNick: r.reporter_nick,
      targetUserId: r.target_user_id,
      targetNick: r.target_nick,
      category: r.category,
      reason: r.reason,
      evidence: parseJsonSafe(r.evidence_json, {}),
      status: r.status || 'open',
      resolutionNote: r.resolution_note || '',
      handledBy: r.handled_by || '',
      handledAt: Number(r.handled_at) || 0,
      createdAt: Number(r.created_at) || 0,
    };
  }

  function createPlayerReport({
    reporterUserId = '',
    reporterNick = '',
    targetUserId = '',
    targetNick = '',
    category = 'chat',
    reason = '',
    evidence = {},
  } = {}) {
    assertOpen();
    const now = Date.now();
    const evidenceStr = typeof evidence === 'string'
      ? evidence.slice(0, 4096)
      : JSON.stringify(evidence && typeof evidence === 'object' ? evidence : {}).slice(0, 4096);
    const res = stmtInsertReport.run(
      String(reporterUserId || '').slice(0, 64),
      String(reporterNick || '').slice(0, 48),
      String(targetUserId || '').slice(0, 64),
      String(targetNick || '').slice(0, 48),
      String(category || 'chat').trim().slice(0, 32) || 'chat',
      String(reason || '').trim().slice(0, 500),
      evidenceStr,
      now
    );
    return mapReportRow(stmtGetReport.get(Number(res.lastInsertRowid)));
  }

  function listPlayerReports({ status = '', category = '', search = '', limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (VALID_REPORT_STATUSES.has(status)) {
      where.push('status = ?');
      params.push(status);
    }
    if (typeof category === 'string' && category.trim()) {
      where.push('category = ?');
      params.push(category.trim());
    }
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(target_nick LIKE ? OR target_user_id LIKE ? OR reporter_nick LIKE ? OR reason LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM player_reports ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM player_reports
      ${whereSql}
      ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapReportRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function resolvePlayerReport(reportId, { status = 'resolved', resolutionNote = '', handledBy = 'admin' } = {}) {
    assertOpen();
    const rid = Number(reportId);
    if (!Number.isInteger(rid) || rid <= 0) return { ok: false, status: 400, error: '无效举报工单 ID' };
    const existing = stmtGetReport.get(rid);
    if (!existing) return { ok: false, status: 404, error: '举报工单不存在' };
    const cleanStatus = VALID_REPORT_STATUSES.has(status) ? status : 'resolved';
    const now = Date.now();
    stmtResolveReport.run(
      cleanStatus,
      String(resolutionNote || '').trim().slice(0, 500),
      String(handledBy || 'admin').slice(0, 64),
      cleanStatus === 'open' ? 0 : now,
      rid
    );
    return { ok: true, report: mapReportRow(stmtGetReport.get(rid)) };
  }

  // =========================================================================
  // 运营后台 Module 5: Metrics, Retention & Client Error Telemetry
  // =========================================================================
  const stmtInsertDailyActivity = db.prepare(`
    INSERT OR IGNORE INTO user_daily_activity (day_key, user_id) VALUES (?, ?)
  `);
  const stmtCountDailyActivity = db.prepare(`
    SELECT COUNT(*) AS cnt FROM user_daily_activity WHERE day_key = ?
  `);
  const stmtUpsertDailySnapshotActivity = db.prepare(`
    INSERT INTO daily_metrics_snapshots (day_key, pcu, new_users, dau, total_users, updated_at)
    VALUES (?, 0, ?, ?, ?, ?)
    ON CONFLICT(day_key) DO UPDATE SET
      new_users = excluded.new_users,
      dau = CASE WHEN excluded.dau > daily_metrics_snapshots.dau THEN excluded.dau ELSE daily_metrics_snapshots.dau END,
      total_users = excluded.total_users,
      updated_at = excluded.updated_at
  `);
  const stmtUpsertDailySnapshotPeak = db.prepare(`
    INSERT INTO daily_metrics_snapshots (day_key, pcu, new_users, dau, total_users, updated_at)
    VALUES (?, ?, 0, 0, ?, ?)
    ON CONFLICT(day_key) DO UPDATE SET
      pcu = CASE WHEN excluded.pcu > daily_metrics_snapshots.pcu THEN excluded.pcu ELSE daily_metrics_snapshots.pcu END,
      total_users = excluded.total_users,
      updated_at = excluded.updated_at
  `);
  const stmtGetClientError = db.prepare('SELECT * FROM client_error_logs WHERE signature = ?');
  const stmtInsertClientError = db.prepare(`
    INSERT INTO client_error_logs (
      signature, message, stack, build_version, sample_context_json,
      count, affected_users_json, first_seen_at, last_seen_at, resolved
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0)
  `);
  const stmtUpdateClientError = db.prepare(`
    UPDATE client_error_logs
    SET message = ?,
        stack = ?,
        build_version = ?,
        sample_context_json = ?,
        count = count + 1,
        affected_users_json = ?,
        last_seen_at = ?,
        resolved = 0
    WHERE signature = ?
  `);
  const stmtSetClientErrorResolved = db.prepare(`
    UPDATE client_error_logs SET resolved = ? WHERE signature = ?
  `);
  const stmtCountUsersCreatedRange = db.prepare(`
    SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ? AND created_at < ?
  `);
  const stmtCountUsersCreatedBefore = db.prepare(`
    SELECT COUNT(*) AS cnt FROM users WHERE created_at < ?
  `);
  const stmtCountCohortRetained = db.prepare(`
    SELECT COUNT(DISTINCT u.id) AS cnt
    FROM users u
    JOIN user_daily_activity a ON a.user_id = u.id
    WHERE u.created_at >= ? AND u.created_at < ?
      AND a.day_key = ?
  `);
  const stmtGetDailySnapshotsRange = db.prepare(`
    SELECT day_key, pcu, new_users, dau, total_users, updated_at
    FROM daily_metrics_snapshots
    WHERE day_key >= ? AND day_key <= ?
  `);
  const stmtGetDauByDayRange = db.prepare(`
    SELECT day_key, COUNT(*) AS cnt
    FROM user_daily_activity
    WHERE day_key >= ? AND day_key <= ?
    GROUP BY day_key
  `);
  const stmtGetNewUsersByShanghaiDayRange = db.prepare(`
    SELECT
      strftime('%Y-%m-%d', (created_at + 28800000) / 1000, 'unixepoch') AS day_key,
      COUNT(*) AS cnt
    FROM users
    WHERE created_at >= ? AND created_at < ?
    GROUP BY day_key
  `);

  function getShanghaiDayBoundsMs(dayKey) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
    if (!m) return { startMs: 0, endMs: 0 };
    const startCst = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
    const startMs = startCst - SHANGHAI_OFFSET_MS;
    return { startMs, endMs: startMs + DAY_MS };
  }

  function recordUserDailyActivity(userId, now = Date.now()) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return false;
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const dayKey = getShanghaiDayKey(ts);
    const ins = stmtInsertDailyActivity.run(dayKey, uid);
    if (Number(ins?.changes || 0) > 0) {
      const dau = Number(stmtCountDailyActivity.get(dayKey)?.cnt || 0);
      const { startMs, endMs } = getShanghaiDayBoundsMs(dayKey);
      const newUsers = Number(stmtCountUsersCreatedRange.get(startMs, endMs)?.cnt || 0);
      const totalUsers = Number(stmtCountUsers.get()?.cnt || 0);
      stmtUpsertDailySnapshotActivity.run(dayKey, newUsers, dau, totalUsers, ts);
      return true;
    }
    return false;
  }

  function recordOnlinePeak(ccu, now = Date.now()) {
    assertOpen();
    const count = Number.isFinite(Number(ccu)) ? Math.max(0, Math.floor(Number(ccu))) : 0;
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const dayKey = getShanghaiDayKey(ts);
    const totalUsers = Number(stmtCountUsers.get()?.cnt || 0);
    stmtUpsertDailySnapshotPeak.run(dayKey, count, totalUsers, ts);
    return { dayKey, pcu: count };
  }

  function computeCohortRetention(regDayKey, activeDayKey) {
    const { startMs, endMs } = getShanghaiDayBoundsMs(regDayKey);
    const cohort = Number(stmtCountUsersCreatedRange.get(startMs, endMs)?.cnt || 0);
    if (cohort === 0) {
      return { pct: 0, cohort: 0, retained: 0 };
    }
    const retained = Number(stmtCountCohortRetained.get(startMs, endMs, activeDayKey)?.cnt || 0);
    const pct = Math.round((retained / cohort) * 1000) / 10;
    return { pct, cohort, retained };
  }

  function getDashboardMetrics(days = 14, now = Date.now()) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const safeDays = Math.max(1, Math.min(90, Math.floor(Number(days) || 14)));
    const dayKeys = [];
    for (let i = safeDays - 1; i >= 0; i--) {
      dayKeys.push(getShanghaiDayKey(ts - i * DAY_MS));
    }
    const firstKey = dayKeys[0];
    const lastKey = dayKeys[dayKeys.length - 1];

    const snapRows = stmtGetDailySnapshotsRange.all(firstKey, lastKey);
    const snapMap = new Map(snapRows.map((r) => [r.day_key, r]));

    const dauRows = stmtGetDauByDayRange.all(firstKey, lastKey);
    const dauMap = new Map(dauRows.map((r) => [r.day_key, Number(r.cnt) || 0]));

    const { startMs: rangeStartMs } = getShanghaiDayBoundsMs(firstKey);
    const { endMs: rangeEndMs } = getShanghaiDayBoundsMs(lastKey);
    let runningTotalUsers = Number(stmtCountUsersCreatedBefore.get(rangeStartMs)?.cnt || 0);
    const newUsersRows = stmtGetNewUsersByShanghaiDayRange.all(rangeStartMs, rangeEndMs);
    const newUsersMap = new Map(newUsersRows.map((r) => [r.day_key, Number(r.cnt) || 0]));

    const totalUsersNow = Number(stmtCountUsers.get()?.cnt || 0);
    const activeSessionsNow = Number(stmtCountActiveSessions.get(ts)?.cnt || 0);
    const series = [];

    for (const dk of dayKeys) {
      const snap = snapMap.get(dk);
      const newUsersReal = newUsersMap.get(dk) || 0;
      runningTotalUsers += newUsersReal;
      const dauVal = Math.max(dauMap.get(dk) || 0, Number(snap?.dau) || 0);
      const pcuVal = Number(snap?.pcu) || 0;
      series.push({
        dayKey: dk,
        pcu: pcuVal,
        dau: dauVal,
        newUsers: Math.max(newUsersReal, Number(snap?.new_users) || 0),
        totalUsers: Math.max(runningTotalUsers, Number(snap?.total_users) || 0),
      });
    }

    const todayEntry = series[series.length - 1] || {
      dayKey: lastKey,
      pcu: 0,
      dau: 0,
      newUsers: 0,
      totalUsers: totalUsersNow,
    };
    const yesterdayKey = getShanghaiDayKey(ts - DAY_MS);
    const dayMinus7Key = getShanghaiDayKey(ts - 7 * DAY_MS);
    const d1 = computeCohortRetention(yesterdayKey, lastKey);
    const d7 = computeCohortRetention(dayMinus7Key, lastKey);

    return {
      today: {
        dayKey: todayEntry.dayKey,
        pcu: todayEntry.pcu,
        dau: todayEntry.dau,
        newUsers: todayEntry.newUsers,
        totalUsers: totalUsersNow,
        activeSessions: activeSessionsNow,
      },
      retention: {
        d1Pct: d1.pct,
        d1Cohort: d1.cohort,
        d1Retained: d1.retained,
        d7Pct: d7.pct,
        d7Cohort: d7.cohort,
        d7Retained: d7.retained,
      },
      series,
    };
  }

  function logClientError({
    signature = '',
    message = '',
    stack = '',
    buildVersion = '',
    context = {},
    userId = '',
  } = {}) {
    assertOpen();
    const cleanMsg = String(message || 'Unknown client error').trim().slice(0, 600);
    const cleanStack = String(stack || '').trim().slice(0, 4000);
    const cleanBuild = String(buildVersion || '').trim().slice(0, 64);
    const cleanUid = String(userId || '').trim().slice(0, 64);
    const ctxStr = typeof context === 'string'
      ? context.slice(0, 2048)
      : JSON.stringify(context && typeof context === 'object' ? context : {}).slice(0, 2048);

    const firstStackLine = cleanStack.split(/\r?\n/)[0] || '';
    const sig = typeof signature === 'string' && signature.trim()
      ? signature.trim().slice(0, 64)
      : crypto.createHash('sha256').update(`${cleanMsg.slice(0, 160)}|${firstStackLine.slice(0, 160)}`).digest('hex').slice(0, 20);

    const now = Date.now();
    const existing = stmtGetClientError.get(sig);
    if (existing) {
      const prevUsers = Array.isArray(parseJsonSafe(existing.affected_users_json, []))
        ? parseJsonSafe(existing.affected_users_json, [])
        : [];
      const userSet = new Set(prevUsers);
      if (cleanUid && userSet.size < 50) userSet.add(cleanUid);
      const nextUsers = Array.from(userSet);
      stmtUpdateClientError.run(
        cleanMsg || existing.message,
        cleanStack || existing.stack,
        cleanBuild || existing.build_version,
        ctxStr || existing.sample_context_json,
        JSON.stringify(nextUsers),
        now,
        sig
      );
      return {
        signature: sig,
        count: (Number(existing.count) || 0) + 1,
        affectedUsersCount: nextUsers.length,
      };
    }

    const usersArr = cleanUid ? [cleanUid] : [];
    stmtInsertClientError.run(
      sig,
      cleanMsg,
      cleanStack,
      cleanBuild,
      ctxStr,
      JSON.stringify(usersArr),
      now,
      now
    );

    // 防止日志表无限膨胀（最多保留 2000 个错误指纹）
    const total = Number(db.prepare('SELECT COUNT(*) AS cnt FROM client_error_logs').get()?.cnt || 0);
    if (total > 2000) {
      db.exec(`
        DELETE FROM client_error_logs
        WHERE signature IN (
          SELECT signature FROM client_error_logs
          ORDER BY resolved DESC, last_seen_at ASC
          LIMIT 200
        )
      `);
    }

    return {
      signature: sig,
      count: 1,
      affectedUsersCount: usersArr.length,
    };
  }

  function logClientErrorsBatch(items = []) {
    assertOpen();
    if (!Array.isArray(items) || items.length === 0) return [];
    return runInTransaction(() => {
      const results = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || typeof item !== 'object') continue;
        results.push(logClientError(item));
      }
      return results;
    });
  }

  function listClientErrors({ resolved = null, search = '', limit = 50, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (resolved === true || resolved === false) {
      where.push('resolved = ?');
      params.push(resolved ? 1 : 0);
    }
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim()}%`;
      where.push('(message LIKE ? OR stack LIKE ? OR build_version LIKE ? OR signature LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM client_error_logs ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM client_error_logs
      ${whereSql}
      ORDER BY resolved ASC, last_seen_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => {
        const affected = Array.isArray(parseJsonSafe(r.affected_users_json, []))
          ? parseJsonSafe(r.affected_users_json, [])
          : [];
        return {
          signature: r.signature,
          message: r.message,
          stack: r.stack,
          buildVersion: r.build_version,
          sampleContext: parseJsonSafe(r.sample_context_json, {}),
          count: Number(r.count) || 1,
          affectedUsers: affected,
          affectedUsersCount: affected.length,
          firstSeenAt: Number(r.first_seen_at) || 0,
          lastSeenAt: Number(r.last_seen_at) || 0,
          resolved: Number(r.resolved) === 1,
        };
      }),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function setClientErrorResolved(signature, resolved = true) {
    assertOpen();
    const sig = typeof signature === 'string' ? signature.trim() : '';
    if (!sig) return { ok: false, status: 400, error: '缺少错误指纹 signature' };
    const res = stmtSetClientErrorResolved.run(resolved ? 1 : 0, sig);
    if (Number(res?.changes || 0) === 0) {
      return { ok: false, status: 404, error: '未找到该错误记录' };
    }
    return { ok: true, signature: sig, resolved: Boolean(resolved) };
  }

  // =========================================================================
  // 运营后台 Module 6: Dynamic Treasures & Leaderboard Governance
  // =========================================================================
  const stmtGetTreasure = db.prepare('SELECT * FROM dynamic_treasures WHERE id = ?');
  const stmtInsertTreasure = db.prepare(`
    INSERT INTO dynamic_treasures (
      id, title, district, x, y, z, coins, active, starts_at, ends_at, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateTreasure = db.prepare(`
    UPDATE dynamic_treasures
    SET title = ?, district = ?, x = ?, y = ?, z = ?, coins = ?,
        active = ?, starts_at = ?, ends_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtDeleteTreasure = db.prepare('DELETE FROM dynamic_treasures WHERE id = ?');
  const stmtGetActiveTreasures = db.prepare(`
    SELECT * FROM dynamic_treasures
    WHERE active = 1
      AND (starts_at = 0 OR starts_at <= ?)
      AND (ends_at = 0 OR ends_at >= ?)
    ORDER BY created_at DESC
  `);
  const stmtInsertLbExclusion = db.prepare(`
    INSERT OR REPLACE INTO leaderboard_exclusions (
      board_id, sub_key, period_key, user_id, reason, excluded_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtDeleteLbExclusion = db.prepare(`
    DELETE FROM leaderboard_exclusions
    WHERE board_id = ? AND sub_key = ? AND period_key = ? AND user_id = ?
  `);
  const stmtInsertLbSeason = db.prepare(`
    INSERT INTO leaderboard_seasons (
      id, board_id, sub_key, period_key, title, top_entries_json, reward_rules_json, settled_by, settled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtGetLbSeason = db.prepare('SELECT * FROM leaderboard_seasons WHERE id = ?');

  function mapTreasureRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      title: r.title || '',
      district: r.district || '',
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      z: Number(r.z) || 0,
      coins: Math.max(1, Math.floor(Number(r.coins) || 100)),
      active: Number(r.active) === 1,
      startsAt: Number(r.starts_at) || 0,
      endsAt: Number(r.ends_at) || 0,
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function listDynamicTreasures({ activeOnly = false } = {}) {
    assertOpen();
    const rows = activeOnly
      ? db.prepare('SELECT * FROM dynamic_treasures WHERE active = 1 ORDER BY created_at DESC').all()
      : db.prepare('SELECT * FROM dynamic_treasures ORDER BY active DESC, created_at DESC').all();
    return rows.map(mapTreasureRow);
  }

  function getActiveDynamicTreasures(now = Date.now()) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    return stmtGetActiveTreasures.all(ts, ts).map(mapTreasureRow);
  }

  function createDynamicTreasure({
    id = '',
    title = '限时城市宝藏',
    district = '柳州城中',
    x = 0,
    y = 0,
    z = 0,
    coins = 200,
    active = true,
    startsAt = 0,
    endsAt = 0,
    createdBy = 'admin',
  } = {}) {
    assertOpen();
    const now = Date.now();
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim().slice(0, 64)
      : `tr_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    stmtInsertTreasure.run(
      cleanId,
      String(title || '限时城市宝藏').trim().slice(0, 64),
      String(district || '柳州城中').trim().slice(0, 48),
      Number.isFinite(Number(x)) ? Number(x) : 0,
      Number.isFinite(Number(y)) ? Number(y) : 0,
      Number.isFinite(Number(z)) ? Number(z) : 0,
      Math.max(1, Math.min(1000000, Math.floor(Number(coins) || 200))),
      active ? 1 : 0,
      Number.isFinite(Number(startsAt)) ? Math.max(0, Math.floor(Number(startsAt))) : 0,
      Number.isFinite(Number(endsAt)) ? Math.max(0, Math.floor(Number(endsAt))) : 0,
      String(createdBy || 'admin').slice(0, 64),
      now,
      now
    );
    return mapTreasureRow(stmtGetTreasure.get(cleanId));
  }

  function updateDynamicTreasure(id, patch = {}) {
    assertOpen();
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return null;
    const existing = stmtGetTreasure.get(cleanId);
    if (!existing) return null;
    const now = Date.now();
    stmtUpdateTreasure.run(
      patch.title !== undefined ? String(patch.title || '').trim().slice(0, 64) : existing.title,
      patch.district !== undefined ? String(patch.district || '').trim().slice(0, 48) : existing.district,
      patch.x !== undefined && Number.isFinite(Number(patch.x)) ? Number(patch.x) : Number(existing.x),
      patch.y !== undefined && Number.isFinite(Number(patch.y)) ? Number(patch.y) : Number(existing.y),
      patch.z !== undefined && Number.isFinite(Number(patch.z)) ? Number(patch.z) : Number(existing.z),
      patch.coins !== undefined && Number.isFinite(Number(patch.coins)) ? Math.max(1, Math.min(1000000, Math.floor(Number(patch.coins)))) : Number(existing.coins),
      patch.active !== undefined ? (patch.active ? 1 : 0) : Number(existing.active),
      patch.startsAt !== undefined && Number.isFinite(Number(patch.startsAt)) ? Math.max(0, Math.floor(Number(patch.startsAt))) : Number(existing.starts_at),
      patch.endsAt !== undefined && Number.isFinite(Number(patch.endsAt)) ? Math.max(0, Math.floor(Number(patch.endsAt))) : Number(existing.ends_at),
      now,
      cleanId
    );
    return mapTreasureRow(stmtGetTreasure.get(cleanId));
  }

  function deleteDynamicTreasure(id) {
    assertOpen();
    if (!id || typeof id !== 'string') return false;
    const res = stmtDeleteTreasure.run(id.trim());
    return Number(res?.changes || 0) > 0;
  }

  // --- Leaderboard Governance ---
  function adminDeleteLeaderboardEntry({
    boardId,
    subKey = '',
    periodKey = 'all',
    userId,
    reason = 'admin_removed',
    operator = 'admin',
    banUser = false,
  } = {}) {
    assertOpen();
    const bid = typeof boardId === 'string' ? boardId.trim().toLowerCase() : '';
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!LEADERBOARD_BOARD_CONFIGS[bid]) {
      return { ok: false, status: 400, error: '无效的排行榜标识' };
    }
    if (!uid) {
      return { ok: false, status: 400, error: '缺少目标用户 ID' };
    }
    const cleanSub = typeof subKey === 'string' ? subKey.trim() : '';
    const cleanPeriod = typeof periodKey === 'string' && periodKey.trim() ? periodKey.trim() : 'all';
    const cleanReason = String(reason || 'admin_removed').trim().slice(0, 200);
    const cleanOp = String(operator || 'admin').trim().slice(0, 64);
    const now = Date.now();

    return runInTransaction(() => {
      let deleted = 0;
      if (cleanPeriod === '*') {
        const res = db.prepare(
          'DELETE FROM leaderboard_entries WHERE board_id = ? AND sub_key = ? AND user_id = ?'
        ).run(bid, cleanSub, uid);
        deleted = Number(res?.changes || 0);
      } else {
        const res = stmtDeleteLbEntry.run(bid, cleanSub, cleanPeriod, uid);
        deleted = Number(res?.changes || 0);
      }
      stmtInsertLbExclusion.run(bid, cleanSub, cleanPeriod, uid, cleanReason, cleanOp, now);

      if (banUser) {
        stmtSetUserLbBanned.run(1, now, uid);
        stmtDeleteAllLbEntriesForUser.run(uid);
        stmtDeleteAllLbBaselinesForUser.run(uid);
      }

      return {
        ok: true,
        boardId: bid,
        subKey: cleanSub,
        periodKey: cleanPeriod,
        userId: uid,
        deleted,
        excluded: true,
        banUser: Boolean(banUser),
      };
    });
  }

  function adminListLeaderboardExclusions({ boardId = '', userId = '', limit = 100, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof boardId === 'string' && boardId.trim()) {
      where.push('ex.board_id = ?');
      params.push(boardId.trim().toLowerCase());
    }
    if (typeof userId === 'string' && userId.trim()) {
      where.push('ex.user_id = ?');
      params.push(userId.trim());
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM leaderboard_exclusions ex ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT
        ex.*,
        u.username,
        u.resident_no,
        u.leaderboard_banned,
        p.nickname AS p_name
      FROM leaderboard_exclusions ex
      LEFT JOIN users u ON u.id = ex.user_id
      LEFT JOIN player_saves p ON p.user_id = ex.user_id
      ${whereSql}
      ORDER BY ex.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => ({
        boardId: r.board_id,
        subKey: r.sub_key,
        periodKey: r.period_key,
        userId: r.user_id,
        username: r.username || '',
        nick: (typeof r.p_name === 'string' && r.p_name.trim()) ? r.p_name.trim() : (r.username || r.user_id),
        residentNo: r.resident_no || '',
        leaderboardBanned: Number(r.leaderboard_banned) === 1,
        reason: r.reason || '',
        excludedBy: r.excluded_by || '',
        createdAt: Number(r.created_at) || 0,
      })),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function adminRemoveLeaderboardExclusion({ boardId, subKey = '', periodKey = 'all', userId } = {}) {
    assertOpen();
    const bid = typeof boardId === 'string' ? boardId.trim().toLowerCase() : '';
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!bid || !uid) return { ok: false, status: 400, error: '缺少 boardId 或 userId' };
    const cleanSub = typeof subKey === 'string' ? subKey.trim() : '';
    const cleanPeriod = typeof periodKey === 'string' && periodKey.trim() ? periodKey.trim() : 'all';
    const res = stmtDeleteLbExclusion.run(bid, cleanSub, cleanPeriod, uid);
    return { ok: true, removed: Number(res?.changes || 0) > 0 };
  }

  function adminSettleLeaderboardSeason({
    boardId,
    subKey = '',
    periodKey = '',
    title = '',
    rewardRules = [],
    resetBoard = false,
    operator = 'admin',
  } = {}) {
    assertOpen();
    const bid = typeof boardId === 'string' ? boardId.trim().toLowerCase() : '';
    const cfg = LEADERBOARD_BOARD_CONFIGS[bid];
    if (!cfg) return { ok: false, status: 400, error: '无效的排行榜标识' };
    const cleanSub = cfg.supportsSubKey && typeof subKey === 'string' ? subKey.trim() : '';
    const now = Date.now();
    const { weekKey } = getShanghaiWeekInfo(now);
    const resolvedPeriodKey = !periodKey || periodKey === 'weekly'
      ? weekKey
      : (periodKey === 'all' ? 'all' : String(periodKey).trim().slice(0, 32));
    const cleanTitle = String(title || `${bid} (${resolvedPeriodKey}) 赛季结算`).trim().slice(0, 120);
    const cleanOp = String(operator || 'admin').trim().slice(0, 64);

    return runInTransaction(() => {
      const orderSql = cfg.sortOrder === 'asc'
        ? 'ORDER BY e.score ASC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC'
        : 'ORDER BY e.score DESC, e.tie_breaker DESC, e.updated_at ASC, e.user_id ASC';
      const authorFilter = cfg.excludeAuthor ? NON_AUTHOR_SQL_CLAUSE : '';
      const rawRows = db.prepare(`
        ${LB_JOIN_SELECT}
        WHERE e.board_id = ? AND e.sub_key = ? AND e.period_key = ?
          ${NOT_LB_BANNED_SQL_CLAUSE}
          ${authorFilter}
        ${orderSql}
        LIMIT 100
      `).all(bid, cleanSub, resolvedPeriodKey);

      const topEntries = rawRows.map((r, idx) => formatLeaderboardRow(r, idx + 1));
      const cleanRules = Array.isArray(rewardRules)
        ? rewardRules
            .filter((rule) => rule && typeof rule === 'object')
            .map((rule) => ({
              rankFrom: Math.max(1, Math.floor(Number(rule.rankFrom ?? rule.minRank ?? 1) || 1)),
              rankTo: Math.max(1, Math.floor(Number(rule.rankTo ?? rule.maxRank ?? rule.rankFrom ?? 1) || 1)),
              label: String(rule.label || rule.title || '').trim().slice(0, 64),
              attachments: normalizeMailAttachments(rule.attachments || {
                coins: rule.coins || 0,
                xp: rule.xp || 0,
                items: rule.items || {},
                vehicles: rule.vehicles || [],
                coupons: rule.coupons || [],
              }),
            }))
        : [];

      let mailsSentCount = 0;
      const rewardedUsers = new Set();

      for (const rule of cleanRules) {
        if (!mailHasAttachments(rule.attachments)) continue;
        const matched = topEntries.filter((e) => e.rank >= rule.rankFrom && e.rank <= rule.rankTo);
        if (matched.length === 0) continue;
        const targetIds = matched.map((e) => e.userId);
        for (const uid of targetIds) rewardedUsers.add(uid);
        const rankRangeText = rule.rankFrom === rule.rankTo ? `第 ${rule.rankFrom} 名` : `第 ${rule.rankFrom}-${rule.rankTo} 名`;
        createSystemMail({
          scope: 'targeted',
          targetUserIds: targetIds,
          title: rule.label || `${cleanTitle} · ${rankRangeText}奖励`,
          body: `恭喜你在「${cleanTitle}」中取得 ${rankRangeText}！请点击领取你的赛季结算奖励。`,
          attachments: rule.attachments,
          senderName: '网上柳州赛事组委会',
          expiresAt: now + 30 * DAY_MS,
          createdBy: cleanOp,
        });
        mailsSentCount++;
      }

      const seasonId = `season_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      stmtInsertLbSeason.run(
        seasonId,
        bid,
        cleanSub,
        resolvedPeriodKey,
        cleanTitle,
        JSON.stringify(topEntries),
        JSON.stringify(cleanRules),
        cleanOp,
        now
      );

      let resetCount = 0;
      if (resetBoard) {
        const delRes = db.prepare(`
          DELETE FROM leaderboard_entries WHERE board_id = ? AND sub_key = ? AND period_key = ?
        `).run(bid, cleanSub, resolvedPeriodKey);
        resetCount = Number(delRes?.changes || 0);
        if (bid === 'net_worth' && resolvedPeriodKey !== 'all') {
          db.prepare('DELETE FROM leaderboard_weekly_baselines WHERE board_id = ? AND period_key = ?').run(bid, resolvedPeriodKey);
        }
      }

      const row = stmtGetLbSeason.get(seasonId);
      return {
        ok: true,
        season: {
          id: row.id,
          boardId: row.board_id,
          subKey: row.sub_key,
          periodKey: row.period_key,
          title: row.title,
          topEntries,
          rewardRules: cleanRules,
          settledBy: row.settled_by,
          settledAt: Number(row.settled_at) || now,
        },
        mailsSentCount,
        rewardedUsersCount: rewardedUsers.size,
        resetCount,
      };
    });
  }

  function listLeaderboardSeasons({ boardId = '', limit = 30, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof boardId === 'string' && boardId.trim()) {
      where.push('board_id = ?');
      params.push(boardId.trim().toLowerCase());
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM leaderboard_seasons ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM leaderboard_seasons
      ${whereSql}
      ORDER BY settled_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => ({
        id: r.id,
        boardId: r.board_id,
        subKey: r.sub_key,
        periodKey: r.period_key,
        title: r.title,
        topEntries: parseJsonSafe(r.top_entries_json, []),
        rewardRules: parseJsonSafe(r.reward_rules_json, []),
        settledBy: r.settled_by,
        settledAt: Number(r.settled_at) || 0,
      })),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  // =========================================================================
  // 运营后台 Module 7: O2O Ad Slots, Campaigns, Merchants, Coupons & Analytics
  // =========================================================================
  const stmtInsertAdSlotIgnore = db.prepare(`
    INSERT OR IGNORE INTO ad_slots (
      id, name, district, location_desc, slot_type, width_m, height_m, default_title, enabled, meta_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const stmtGetAdSlot = db.prepare('SELECT * FROM ad_slots WHERE id = ?');
  const stmtUpdateAdSlot = db.prepare(`
    UPDATE ad_slots
    SET name = ?, district = ?, location_desc = ?, default_title = ?, enabled = ?, meta_json = ?
    WHERE id = ?
  `);
  const stmtGetAdCampaign = db.prepare('SELECT * FROM ad_campaigns WHERE id = ?');
  const stmtInsertAdCampaign = db.prepare(`
    INSERT INTO ad_campaigns (
      id, slot_id, title, media_type, media_url, poster_url, headline, subtitle,
      accent_color, merchant_id, priority, active, starts_at, ends_at, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateAdCampaign = db.prepare(`
    UPDATE ad_campaigns
    SET slot_id = ?, title = ?, media_type = ?, media_url = ?, poster_url = ?, headline = ?, subtitle = ?,
        accent_color = ?, merchant_id = ?, priority = ?, active = ?, starts_at = ?, ends_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtDeleteAdCampaign = db.prepare('DELETE FROM ad_campaigns WHERE id = ?');

  function seedDefaultAdSlots() {
    runInTransaction(() => {
      for (const s of DEFAULT_AD_SLOTS) {
        stmtInsertAdSlotIgnore.run(
          s.id,
          s.name,
          s.district,
          s.locationDesc,
          s.slotType,
          s.widthM,
          s.heightM,
          s.defaultTitle,
          JSON.stringify(s.meta || {})
        );
      }
    });
  }
  seedDefaultAdSlots();

  // 永久停用系统内置 3 家演示 O2O 商户自动填充（避免管理员删除后每次重启/发版又复活假券），
  // 并在首次升级时一次性清理历史由 system 自动生成的 3 家演示商户（级联清理其假券，绝不影响管理员手动录入的真实合作商户）。
  function purgeSystemStarterO2OMerchantsOnce() {
    if (getMeta('o2o_starter_merchants_purged_v1') === '1') return;
    const starterIds = STARTER_O2O_MERCHANTS.map((m) => m.id);
    const stmtPurgeStarter = db.prepare(
      `DELETE FROM o2o_merchants WHERE id = ? AND created_by = 'system'`
    );
    runInTransaction(() => {
      for (const id of starterIds) {
        stmtPurgeStarter.run(id);
      }
      setMeta('o2o_starter_merchants_purged_v1', '1');
      setMeta('o2o_coin_coupons_seeded_v1', '1');
    });
  }
  purgeSystemStarterO2OMerchantsOnce();

  function mapAdSlotRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      district: r.district,
      locationDesc: r.location_desc,
      slotType: r.slot_type,
      widthM: Number(r.width_m) || 0,
      heightM: Number(r.height_m) || 0,
      defaultTitle: r.default_title || '',
      enabled: Number(r.enabled) === 1,
      meta: parseJsonSafe(r.meta_json, {}),
    };
  }

  function mapAdCampaignRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      slotId: r.slot_id,
      title: r.title || '',
      mediaType: r.media_type || 'image',
      mediaUrl: r.media_url || '',
      posterUrl: r.poster_url || '',
      headline: r.headline || '',
      subtitle: r.subtitle || '',
      accentColor: r.accent_color || '#FF5C35',
      merchantId: r.merchant_id || '',
      priority: Number(r.priority) || 0,
      active: Number(r.active) === 1,
      startsAt: Number(r.starts_at) || 0,
      endsAt: Number(r.ends_at) || 0,
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function listAdSlots() {
    assertOpen();
    const rows = db.prepare(`
      SELECT
        s.*,
        (SELECT COUNT(*) FROM ad_campaigns c WHERE c.slot_id = s.id AND c.active = 1) AS active_campaign_count
      FROM ad_slots s
      ORDER BY s.slot_type ASC, s.id ASC
    `).all();
    return rows.map((r) => ({
      ...mapAdSlotRow(r),
      activeCampaignCount: Number(r.active_campaign_count) || 0,
    }));
  }

  function updateAdSlot(slotId, patch = {}) {
    assertOpen();
    const sid = typeof slotId === 'string' ? slotId.trim() : '';
    if (!sid) return null;
    const existing = stmtGetAdSlot.get(sid);
    if (!existing) return null;
    stmtUpdateAdSlot.run(
      patch.name !== undefined ? String(patch.name || '').trim().slice(0, 64) : existing.name,
      patch.district !== undefined ? String(patch.district || '').trim().slice(0, 48) : existing.district,
      patch.locationDesc !== undefined ? String(patch.locationDesc || '').trim().slice(0, 120) : existing.location_desc,
      patch.defaultTitle !== undefined ? String(patch.defaultTitle || '').trim().slice(0, 80) : existing.default_title,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : Number(existing.enabled),
      patch.meta !== undefined && typeof patch.meta === 'object' ? JSON.stringify(patch.meta) : existing.meta_json,
      sid
    );
    return mapAdSlotRow(stmtGetAdSlot.get(sid));
  }

  function listAdCampaigns({ slotId = '', activeOnly = false, limit = 100, offset = 0 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (typeof slotId === 'string' && slotId.trim()) {
      where.push('slot_id = ?');
      params.push(slotId.trim());
    }
    if (activeOnly) {
      where.push('active = 1');
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ad_campaigns ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM ad_campaigns
      ${whereSql}
      ORDER BY active DESC, priority DESC, updated_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapAdCampaignRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function createAdCampaign({
    id = '',
    slotId = '',
    title = '',
    mediaType = 'image',
    mediaUrl = '',
    posterUrl = '',
    headline = '',
    subtitle = '',
    accentColor = '#FF5C35',
    merchantId = '',
    priority = 0,
    active = true,
    startsAt = 0,
    endsAt = 0,
    createdBy = 'admin',
  } = {}) {
    assertOpen();
    const sid = typeof slotId === 'string' ? slotId.trim() : '';
    if (!sid || !stmtGetAdSlot.get(sid)) {
      return { ok: false, status: 400, error: '无效的广告屏位 slotId' };
    }
    const now = Date.now();
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim().slice(0, 64)
      : `ad_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const cleanMediaType = ['image', 'video', 'text', 'canvas'].includes(mediaType) ? mediaType : 'image';
    stmtInsertAdCampaign.run(
      cleanId,
      sid,
      String(title || '').trim().slice(0, 80),
      cleanMediaType,
      String(mediaUrl || '').trim().slice(0, 500),
      String(posterUrl || '').trim().slice(0, 500),
      String(headline || '').trim().slice(0, 80),
      String(subtitle || '').trim().slice(0, 140),
      String(accentColor || '#FF5C35').trim().slice(0, 24),
      String(merchantId || '').trim().slice(0, 64),
      Number.isFinite(Number(priority)) ? Math.floor(Number(priority)) : 0,
      active ? 1 : 0,
      Number.isFinite(Number(startsAt)) ? Math.max(0, Math.floor(Number(startsAt))) : 0,
      Number.isFinite(Number(endsAt)) ? Math.max(0, Math.floor(Number(endsAt))) : 0,
      String(createdBy || 'admin').slice(0, 64),
      now,
      now
    );
    return { ok: true, campaign: mapAdCampaignRow(stmtGetAdCampaign.get(cleanId)) };
  }

  function updateAdCampaign(id, patch = {}) {
    assertOpen();
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return null;
    const existing = stmtGetAdCampaign.get(cleanId);
    if (!existing) return null;
    const nextSlotId = patch.slotId !== undefined ? String(patch.slotId || '').trim() : existing.slot_id;
    if (!stmtGetAdSlot.get(nextSlotId)) return null;
    const now = Date.now();
    stmtUpdateAdCampaign.run(
      nextSlotId,
      patch.title !== undefined ? String(patch.title || '').trim().slice(0, 80) : existing.title,
      patch.mediaType !== undefined && ['image', 'video', 'text', 'canvas'].includes(patch.mediaType) ? patch.mediaType : existing.media_type,
      patch.mediaUrl !== undefined ? String(patch.mediaUrl || '').trim().slice(0, 500) : existing.media_url,
      patch.posterUrl !== undefined ? String(patch.posterUrl || '').trim().slice(0, 500) : existing.poster_url,
      patch.headline !== undefined ? String(patch.headline || '').trim().slice(0, 80) : existing.headline,
      patch.subtitle !== undefined ? String(patch.subtitle || '').trim().slice(0, 140) : existing.subtitle,
      patch.accentColor !== undefined ? String(patch.accentColor || '#FF5C35').trim().slice(0, 24) : existing.accent_color,
      patch.merchantId !== undefined ? String(patch.merchantId || '').trim().slice(0, 64) : existing.merchant_id,
      patch.priority !== undefined && Number.isFinite(Number(patch.priority)) ? Math.floor(Number(patch.priority)) : Number(existing.priority),
      patch.active !== undefined ? (patch.active ? 1 : 0) : Number(existing.active),
      patch.startsAt !== undefined && Number.isFinite(Number(patch.startsAt)) ? Math.max(0, Math.floor(Number(patch.startsAt))) : Number(existing.starts_at),
      patch.endsAt !== undefined && Number.isFinite(Number(patch.endsAt)) ? Math.max(0, Math.floor(Number(patch.endsAt))) : Number(existing.ends_at),
      now,
      cleanId
    );
    return mapAdCampaignRow(stmtGetAdCampaign.get(cleanId));
  }

  function deleteAdCampaign(id) {
    assertOpen();
    if (!id || typeof id !== 'string') return false;
    const res = stmtDeleteAdCampaign.run(id.trim());
    return Number(res?.changes || 0) > 0;
  }

  function getActiveAdCampaigns(now = Date.now()) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    // 登录快照、活动轮询、WS 和后台推送共用这份上屏清单。先剔除商业排期，
    // 再按屏位挑选，避免临时隐藏的广告抢占市民贺词。后台仍能查询全部原始排期。
    const showCommercial = getOpsConfig('feature_flags').o2o_coupons === true;
    const rows = showCommercial ? db.prepare(`
      SELECT
        c.*,
        s.name AS slot_name,
        s.district AS slot_district,
        s.slot_type AS slot_type,
        s.width_m AS slot_width_m,
        s.height_m AS slot_height_m,
        s.meta_json AS slot_meta_json
      FROM ad_campaigns c
      JOIN ad_slots s ON s.id = c.slot_id
      WHERE s.enabled = 1
        AND c.active = 1
        AND (c.starts_at = 0 OR c.starts_at <= ?)
        AND (c.ends_at = 0 OR c.ends_at >= ?)
      ORDER BY c.slot_id ASC, c.priority DESC, c.updated_at DESC
    `).all(ts, ts) : [];

    const pickedBySlot = new Map();
    for (const r of rows) {
      if (pickedBySlot.has(r.slot_id)) continue;
      pickedBySlot.set(r.slot_id, {
        ...mapAdCampaignRow(r),
        slotName: r.slot_name || '',
        slotDistrict: r.slot_district || '',
        slotType: r.slot_type || 'overlay_plane',
        widthM: Number(r.slot_width_m) || 0,
        heightM: Number(r.slot_height_m) || 0,
        slotMeta: parseJsonSafe(r.slot_meta_json, {}),
        isPlayerBooking: false,
      });
    }

    // 商业广告拥有最高优先级；仅在商业空档屏位上叠加活跃的市民包屏排期
    const bookingRows = db.prepare(`
      SELECT * FROM player_screen_bookings
      WHERE status = 'active' AND starts_at <= ? AND ends_at >= ?
      ORDER BY created_at ASC
    `).all(ts, ts);
    if (bookingRows.length > 0) {
      const enabledSlots = new Map();
      const slotRows = db.prepare('SELECT * FROM ad_slots WHERE enabled = 1').all();
      for (const s of slotRows) enabledSlots.set(s.id, s);

      for (const b of bookingRows) {
        const slotIds = parseJsonSafe(b.slot_ids_json, []);
        if (!Array.isArray(slotIds)) continue;
        for (const sid of slotIds) {
          if (pickedBySlot.has(sid)) continue;
          const sRow = enabledSlots.get(sid);
          if (!sRow) continue;
          pickedBySlot.set(sid, {
            id: `pb_${b.id}_${sid}`,
            bookingId: b.id,
            slotId: sid,
            title: b.headline || '市民霸屏贺电',
            mediaType: 'text',
            mediaUrl: '',
            posterUrl: '',
            headline: b.headline || '市民霸屏贺电',
            subtitle: b.subtitle ? `${b.subtitle} · 市民 ${b.user_nick}` : `市民 ${b.user_nick} 包屏放送`,
            accentColor: b.accent_color || '#ccf73a',
            merchantId: '',
            priority: -10,
            active: true,
            startsAt: Number(b.starts_at) || 0,
            endsAt: Number(b.ends_at) || 0,
            slotName: sRow.name || '',
            slotDistrict: sRow.district || '',
            slotType: sRow.slot_type || 'overlay_plane',
            widthM: Number(sRow.width_m) || 0,
            heightM: Number(sRow.height_m) || 0,
            slotMeta: parseJsonSafe(sRow.meta_json, {}),
            isPlayerBooking: true,
            sponsorName: b.user_nick || '柳州市民',
            themeId: b.theme_id || 'lime_pop',
          });
        }
      }
    }

    return Array.from(pickedBySlot.values());
  }

  const {
    listO2OMerchants, getActiveO2OMerchants, createO2OMerchant, updateO2OMerchant, deleteO2OMerchant,
    listO2OCoupons, createO2OCoupon, updateO2OCoupon, deleteO2OCoupon,
  } = createO2OCatalogStore({ db, assertOpen, stmtGetMerchant, stmtGetCoupon });

  const { recordO2OAnalyticsBatch, getO2OAnalyticsSummary } = createO2OAnalyticsStore({
    db, assertOpen, runInTransaction, getShanghaiDayKey,
  });

  function getStats() {
    assertOpen();
    const now = Date.now();
    let dbSizeBytes = 0;
    let walSizeBytes = 0;
    try {
      if (fs.existsSync(dbPath)) dbSizeBytes = fs.statSync(dbPath).size;
      const walPath = `${dbPath}-wal`;
      if (fs.existsSync(walPath)) walSizeBytes = fs.statSync(walPath).size;
    } catch {
      // ignore stat errors
    }
    return {
      users: Number(stmtCountUsers.get()?.cnt || 0),
      activeSessions: Number(stmtCountActiveSessions.get(now)?.cnt || 0),
      saves: Number(stmtCountSaves.get()?.cnt || 0),
      adminUsers: Number(stmtCountAdminUsers.get()?.cnt || 0),
      dbSizeBytes,
      walSizeBytes,
      dbPath,
      journalMode,
    };
  }

  function backupDatabaseToFile(targetPath) {
    assertOpen();
    if (!targetPath || typeof targetPath !== 'string') {
      throw new Error('backupDatabaseToFile requires a valid targetPath');
    }
    const resolved = path.resolve(targetPath);
    const escaped = resolved.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    return resolved;
  }

  // =========================================================================
  // Module 8: Firework Shows CMS & Live Runtime
  // =========================================================================
  const stmtCountFireworkShows = db.prepare('SELECT COUNT(*) AS cnt FROM firework_shows');
  const stmtListFireworkShows = db.prepare(
    'SELECT * FROM firework_shows ORDER BY is_active_slot DESC, updated_at DESC, created_at DESC'
  );
  const stmtGetFireworkShow = db.prepare('SELECT * FROM firework_shows WHERE id = ?');
  const stmtGetActiveFireworkShow = db.prepare(
    'SELECT * FROM firework_shows WHERE is_active_slot = 1 ORDER BY updated_at DESC LIMIT 1'
  );
  const stmtInsertFireworkShow = db.prepare(`
    INSERT INTO firework_shows (
      id, name, subtitle, enabled, schedule_mode, start_at, daily_time, weekdays_json,
      duration_sec, script_json, is_active_slot, created_by, created_at, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateFireworkShow = db.prepare(`
    UPDATE firework_shows
    SET name = ?, subtitle = ?, enabled = ?, schedule_mode = ?, start_at = ?, daily_time = ?,
        weekdays_json = ?, duration_sec = ?, script_json = ?, updated_by = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtClearActiveFireworkSlot = db.prepare('UPDATE firework_shows SET is_active_slot = 0 WHERE is_active_slot = 1');
  const stmtSetActiveFireworkSlot = db.prepare('UPDATE firework_shows SET is_active_slot = 1, updated_by = ?, updated_at = ? WHERE id = ?');
  const stmtDeleteFireworkShow = db.prepare('DELETE FROM firework_shows WHERE id = ?');

  function mapFireworkShowRow(r) {
    if (!r) return null;
    let parsedScript = null;
    try {
      parsedScript = JSON.parse(r.script_json || '{}');
    } catch {
      parsedScript = {};
    }
    let parsedWeekdays = [];
    try {
      parsedWeekdays = JSON.parse(r.weekdays_json || '[]');
    } catch {
      parsedWeekdays = [];
    }
    const script = sanitizeFireworkScript(parsedScript);
    const durationSec = computeScriptDurationSec(script);
    return {
      id: r.id,
      name: r.name || '未命名烟花剧本',
      subtitle: r.subtitle || '',
      enabled: Number(r.enabled) === 1,
      scheduleMode: ['once', 'daily', 'weekly', 'manual'].includes(r.schedule_mode) ? r.schedule_mode : 'once',
      startAt: Number(r.start_at) || 0,
      dailyTime: sanitizeDailyTime(r.daily_time, '21:00'),
      weekdays: sanitizeWeekdays(parsedWeekdays),
      durationSec,
      script,
      isActiveSlot: Number(r.is_active_slot) === 1,
      createdBy: r.created_by || 'system',
      createdAt: Number(r.created_at) || 0,
      updatedBy: r.updated_by || 'system',
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function seedStarterFireworkShowsIfEmpty() {
    if (getMeta('firework_shows_seeded_v1') === '1') return;
    const cnt = Number(stmtCountFireworkShows.get()?.cnt || 0);
    if (cnt > 0) {
      setMeta('firework_shows_seeded_v1', '1');
      return;
    }
    const now = Date.now();
    runInTransaction(() => {
      for (const s of STARTER_FIREWORK_SHOWS) {
        const script = sanitizeFireworkScript(s.script);
        const durationSec = computeScriptDurationSec(script);
        stmtInsertFireworkShow.run(
          s.id,
          s.name,
          s.subtitle || '',
          s.enabled ? 1 : 0,
          s.scheduleMode || 'once',
          Number(s.startAt) || 0,
          sanitizeDailyTime(s.dailyTime, '21:00'),
          JSON.stringify(sanitizeWeekdays(s.weekdays)),
          durationSec,
          JSON.stringify(script),
          s.isActiveSlot ? 1 : 0,
          'system',
          now,
          'system',
          now
        );
      }
      setMeta('firework_shows_seeded_v1', '1');
    });
  }
  seedStarterFireworkShowsIfEmpty();

  function listFireworkShows() {
    assertOpen();
    return stmtListFireworkShows.all().map(mapFireworkShowRow);
  }

  function getFireworkShow(id) {
    assertOpen();
    if (!id || typeof id !== 'string') return null;
    return mapFireworkShowRow(stmtGetFireworkShow.get(id.trim()));
  }

  function createFireworkShow(payload = {}, actor = 'admin') {
    assertOpen();
    const now = Date.now();
    const cleanId =
      typeof payload.id === 'string' && /^[a-zA-Z0-9_-]{3,48}$/.test(payload.id.trim())
        ? payload.id.trim()
        : `fw_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const name = String(payload.name || '自定义柳江烟花剧本').trim().slice(0, 64) || '自定义柳江烟花剧本';
    const subtitle = String(payload.subtitle || '').trim().slice(0, 120);
    const enabled = payload.enabled !== false;
    const scheduleMode = ['once', 'daily', 'weekly', 'manual'].includes(payload.scheduleMode)
      ? payload.scheduleMode
      : 'manual';
    const startAt = Number.isFinite(Number(payload.startAt)) ? Math.max(0, Math.floor(Number(payload.startAt))) : 0;
    const dailyTime = sanitizeDailyTime(payload.dailyTime, '21:00');
    const weekdays = sanitizeWeekdays(payload.weekdays);
    const script = sanitizeFireworkScript(payload.script);
    const durationSec = computeScriptDurationSec(script);
    const activate = Boolean(payload.isActiveSlot);

    runInTransaction(() => {
      if (activate) stmtClearActiveFireworkSlot.run();
      stmtInsertFireworkShow.run(
        cleanId,
        name,
        subtitle,
        enabled ? 1 : 0,
        scheduleMode,
        startAt,
        dailyTime,
        JSON.stringify(weekdays),
        durationSec,
        JSON.stringify(script),
        activate ? 1 : 0,
        String(actor || 'admin').slice(0, 64),
        now,
        String(actor || 'admin').slice(0, 64),
        now
      );
      if (activate) {
        const prevRt = getFireworkShowRuntime();
        setOpsConfig('firework_show', { ...prevRt, activeShowId: cleanId, updatedAt: now, updatedBy: actor }, actor);
      }
    });
    return getFireworkShow(cleanId);
  }

  function updateFireworkShow(id, patch = {}, actor = 'admin') {
    assertOpen();
    const existing = getFireworkShow(id);
    if (!existing) return null;
    const now = Date.now();
    const name =
      patch.name !== undefined
        ? String(patch.name || existing.name).trim().slice(0, 64) || existing.name
        : existing.name;
    const subtitle =
      patch.subtitle !== undefined ? String(patch.subtitle || '').trim().slice(0, 120) : existing.subtitle;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const scheduleMode =
      patch.scheduleMode !== undefined && ['once', 'daily', 'weekly', 'manual'].includes(patch.scheduleMode)
        ? patch.scheduleMode
        : existing.scheduleMode;
    const startAt =
      patch.startAt !== undefined
        ? (Number.isFinite(Number(patch.startAt)) ? Math.max(0, Math.floor(Number(patch.startAt))) : 0)
        : existing.startAt;
    const dailyTime = patch.dailyTime !== undefined ? sanitizeDailyTime(patch.dailyTime, existing.dailyTime) : existing.dailyTime;
    const weekdays = patch.weekdays !== undefined ? sanitizeWeekdays(patch.weekdays) : existing.weekdays;
    const script = patch.script !== undefined ? sanitizeFireworkScript(patch.script, existing.script) : existing.script;
    const durationSec = computeScriptDurationSec(script);

    stmtUpdateFireworkShow.run(
      name,
      subtitle,
      enabled ? 1 : 0,
      scheduleMode,
      startAt,
      dailyTime,
      JSON.stringify(weekdays),
      durationSec,
      JSON.stringify(script),
      String(actor || 'admin').slice(0, 64),
      now,
      existing.id
    );
    return getFireworkShow(existing.id);
  }

  function activateFireworkShow(id, actor = 'admin') {
    assertOpen();
    const target = getFireworkShow(id);
    if (!target) return null;
    const now = Date.now();
    runInTransaction(() => {
      stmtClearActiveFireworkSlot.run();
      stmtSetActiveFireworkSlot.run(String(actor || 'admin').slice(0, 64), now, target.id);
      const prevRt = getFireworkShowRuntime();
      setOpsConfig(
        'firework_show',
        {
          ...prevRt,
          activeShowId: target.id,
          updatedAt: now,
          updatedBy: String(actor || 'admin').slice(0, 64),
        },
        actor
      );
    });
    return getFireworkShow(target.id);
  }

  function deleteFireworkShow(id, actor = 'admin') {
    assertOpen();
    const existing = getFireworkShow(id);
    if (!existing) return { ok: false, error: '烟花剧本不存在' };
    const total = Number(stmtCountFireworkShows.get()?.cnt || 0);
    if (total <= 1) {
      return { ok: false, error: '至少保留 1 套烟花剧本，无法删除最后一个剧本' };
    }
    runInTransaction(() => {
      stmtDeleteFireworkShow.run(existing.id);
      if (existing.isActiveSlot) {
        const nextRow = db.prepare('SELECT id FROM firework_shows ORDER BY updated_at DESC LIMIT 1').get();
        if (nextRow?.id) {
          const now = Date.now();
          stmtSetActiveFireworkSlot.run(String(actor || 'admin').slice(0, 64), now, nextRow.id);
          const prevRt = getFireworkShowRuntime();
          setOpsConfig(
            'firework_show',
            {
              ...prevRt,
              activeShowId: nextRow.id,
              mode: prevRt.mode === 'force_play' ? 'scheduled' : prevRt.mode,
              playbackStartMs: 0,
              updatedAt: now,
              updatedBy: String(actor || 'admin').slice(0, 64),
            },
            actor
          );
        }
      }
    });
    return { ok: true, deletedId: existing.id };
  }

  function getFireworkShowRuntime() {
    assertOpen();
    const raw = getOpsConfig('firework_show');
    return sanitizeFireworkRuntime(raw, DEFAULT_FIREWORK_RUNTIME);
  }

  function setFireworkShowRuntime(patch = {}, actor = 'admin') {
    assertOpen();
    const prev = getFireworkShowRuntime();
    const now = Date.now();
    const next = sanitizeFireworkRuntime(
      {
        ...prev,
        ...patch,
        updatedAt: now,
        updatedBy: String(actor || 'admin').slice(0, 64),
      },
      prev
    );
    setOpsConfig('firework_show', next, actor);
    if (next.activeShowId) {
      const target = getFireworkShow(next.activeShowId);
      if (target && !target.isActiveSlot) {
        runInTransaction(() => {
          stmtClearActiveFireworkSlot.run();
          stmtSetActiveFireworkSlot.run(String(actor || 'admin').slice(0, 64), now, target.id);
        });
      }
    }
    return getActiveFireworkShowPayload(now);
  }

  function getActiveFireworkShowPayload(nowMs = Date.now()) {
    assertOpen();
    const runtime = getFireworkShowRuntime();
    let show = runtime.activeShowId ? getFireworkShow(runtime.activeShowId) : null;
    if (!show) {
      show = mapFireworkShowRow(stmtGetActiveFireworkShow.get());
    }
    if (!show) {
      const all = listFireworkShows();
      show = all[0] || null;
    }
    const effectiveStartAtMs = show ? resolveEffectiveStartAtMs(show, nowMs) : 0;
    return {
      runtime: show ? { ...runtime, activeShowId: show.id } : runtime,
      show,
      effectiveStartAtMs,
      serverNowMs: nowMs,
    };
  }

  // =========================================================================
  // Module 9: 全周期消费生态 2.0（Phase 1-4 原子扣款 / 烟花 / 16屏 / 豪气榜 / 桂B周拍 / 房产 / 旺铺）
  // =========================================================================

  function getNextSunday20CstMs(nowMs = Date.now()) {
    const offset = 8 * 60 * 60 * 1000;
    const cst = new Date(nowMs + offset);
    const dow = cst.getUTCDay(); // 0 = Sun
    let daysAhead = (7 - dow) % 7;
    if (daysAhead === 0 && cst.getUTCHours() >= 20) daysAhead = 7;
    const targetUtcMs = Date.UTC(
      cst.getUTCFullYear(),
      cst.getUTCMonth(),
      cst.getUTCDate() + daysAhead,
      20,
      0,
      0,
      0
    );
    return targetUtcMs - offset;
  }

  function recordSocialGenerosity(userId, amount, { kind = 'spectacle', now = Date.now() } = {}) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const amt = Math.max(0, Math.round(Number(amount) || 0));
    if (!uid || amt <= 0) return { ok: false, total: 0 };
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const { weekKey } = getShanghaiWeekInfo(ts);

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, total: 0 };
      const user = mapUserRow(userRow);
      if (isUserLeaderboardBanned(uid, user)) return { ok: false, total: 0 };

      const addPeriod = (periodKey) => {
        if (isLeaderboardExcluded('social_generosity', '', periodKey, uid)) return 0;
        const prev = stmtGetLbEntry.get('social_generosity', '', periodKey, uid);
        const prevScore = prev ? Math.max(0, Math.round(Number(prev.score) || 0)) : 0;
        const prevMeta = prev ? parseJsonSafe(prev.meta_json, {}) : {};
        const nextScore = prevScore + amt;
        const nextMeta = {
          fireworks: (Number(prevMeta.fireworks) || 0) + (kind === 'firework' ? amt : 0),
          screens: (Number(prevMeta.screens) || 0) + (kind === 'screen' ? amt : 0),
          redPackets: (Number(prevMeta.redPackets) || 0) + (kind === 'red_packet' ? amt : 0),
          otherworld: (Number(prevMeta.otherworld) || 0) + (kind === 'otherworld' ? amt : 0),
          count: (Number(prevMeta.count) || 0) + 1,
        };
        stmtUpsertLbEntry.run(
          'social_generosity',
          '',
          periodKey,
          uid,
          nextScore,
          nextMeta.count,
          JSON.stringify(nextMeta),
          ts
        );
        return nextScore;
      };

      const totalAll = addPeriod('all');
      const totalWeekly = addPeriod(weekKey);
      return { ok: true, total: totalAll, weekly: totalWeekly };
    });
  }

  // --- Player Firework Orders ---
  function mapPlayerFireworkOrderRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      userId: r.user_id,
      userNick: r.user_nick || '柳州市民',
      packageId: r.package_id,
      textContent: r.text_content || '',
      totem: r.totem || '',
      anchorId: r.anchor_id || 'fengqing_river',
      color: r.color || '#ccf73a',
      accentColor: r.accent_color || '#ff3698',
      cost: Number(r.cost) || 0,
      status: r.status || 'queued',
      scheduledAt: Number(r.scheduled_at) || 0,
      createdAt: Number(r.created_at) || 0,
      stoppedBy: r.stopped_by || '',
    };
  }

  function listPlayerFireworkOrders({ limit = 50, status = '' } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const rows = status
      ? db.prepare('SELECT * FROM player_firework_orders WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(String(status), safeLimit)
      : db.prepare('SELECT * FROM player_firework_orders ORDER BY created_at DESC LIMIT ?').all(safeLimit);
    return rows.map(mapPlayerFireworkOrderRow);
  }

  function getFireworkOrderCooldowns(userId = '', now = Date.now()) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const lastByPkg = {};
    for (const pkgId of ['fw_sky_text', 'fw_single_show', 'fw_wenhui_gala']) {
      const row = db.prepare(`
        SELECT MAX(created_at) AS last_at FROM player_firework_orders
        WHERE package_id = ? AND status != 'stopped'
      `).get(pkgId);
      const pkg = getFireworkPackage(pkgId);
      const lastAt = Number(row?.last_at) || 0;
      const cdMs = (pkg?.globalCooldownSec || 0) * 1000;
      lastByPkg[pkgId] = Math.max(0, lastAt + cdMs - ts);
    }
    let personalTotemRemainingMs = 0;
    if (userId) {
      const row = db.prepare(`
        SELECT MAX(created_at) AS last_at FROM player_firework_orders
        WHERE user_id = ? AND package_id = 'fw_totem' AND status != 'stopped'
      `).get(userId);
      const lastAt = Number(row?.last_at) || 0;
      personalTotemRemainingMs = Math.max(0, lastAt + 30000 - ts);
    }
    return {
      fw_totem: personalTotemRemainingMs,
      fw_sky_text: lastByPkg.fw_sky_text || 0,
      fw_single_show: lastByPkg.fw_single_show || 0,
      fw_wenhui_gala: lastByPkg.fw_wenhui_gala || 0,
    };
  }

  function stopPlayerFireworkOrder(orderId, actor = 'admin') {
    assertOpen();
    const id = typeof orderId === 'string' ? orderId.trim() : '';
    if (!id) return null;
    db.prepare(`UPDATE player_firework_orders SET status = 'stopped', stopped_by = ? WHERE id = ?`).run(
      String(actor || 'admin').slice(0, 64),
      id
    );
    const row = db.prepare('SELECT * FROM player_firework_orders WHERE id = ?').get(id);
    return mapPlayerFireworkOrderRow(row);
  }

  // --- Player 16-Screen LED Bookings ---
  function mapScreenBookingRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      userId: r.user_id,
      userNick: r.user_nick || '柳州市民',
      packageId: r.package_id,
      slotIds: parseJsonSafe(r.slot_ids_json, []),
      headline: r.headline || '',
      subtitle: r.subtitle || '',
      themeId: r.theme_id || 'lime_pop',
      accentColor: r.accent_color || '#ccf73a',
      cost: Number(r.cost) || 0,
      status: r.status || 'active',
      startsAt: Number(r.starts_at) || 0,
      endsAt: Number(r.ends_at) || 0,
      createdAt: Number(r.created_at) || 0,
      stoppedBy: r.stopped_by || '',
    };
  }

  function listPlayerScreenBookings({ activeOnly = false, limit = 60, now = Date.now() } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const rows = activeOnly
      ? db.prepare(`SELECT * FROM player_screen_bookings WHERE status = 'active' AND ends_at >= ? ORDER BY starts_at ASC LIMIT ?`).all(ts, safeLimit)
      : db.prepare(`SELECT * FROM player_screen_bookings ORDER BY created_at DESC LIMIT ?`).all(safeLimit);
    return rows.map(mapScreenBookingRow);
  }

  function stopPlayerScreenBooking(bookingId, actor = 'admin') {
    assertOpen();
    const id = typeof bookingId === 'string' ? bookingId.trim() : '';
    if (!id) return null;
    db.prepare(`UPDATE player_screen_bookings SET status = 'stopped', stopped_by = ? WHERE id = ?`).run(
      String(actor || 'admin').slice(0, 64),
      id
    );
    const row = db.prepare('SELECT * FROM player_screen_bookings WHERE id = ?').get(id);
    return mapScreenBookingRow(row);
  }

  // --- Unique 桂B License Plates & Weekly Auctions ---
  function mapUniquePlateRow(r) {
    if (!r) return null;
    const currentBid = Number(r.current_bid) || 0;
    const startPrice = Number(r.start_price) || 8888;
    const minInc = Math.max(100, Number(r.min_increment) || 500);
    return {
      id: r.id,
      plateText: r.plate_text,
      style: r.style || 'gold',
      tier: r.tier || '顶级靓号',
      startPrice,
      minIncrement: minInc,
      currentBid,
      nextMinBid: currentBid > 0 ? currentBid + minInc : startPrice,
      highestBidderId: r.highest_bidder_id || '',
      highestBidderNick: r.highest_bidder_nick || '',
      ownerUserId: r.owner_user_id || '',
      ownerNick: r.owner_nick || '',
      status: r.status || 'active',
      endsAt: Number(r.ends_at) || 0,
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function seedUniquePlatesIfEmpty() {
    const cnt = Number(db.prepare('SELECT COUNT(*) AS cnt FROM unique_plates').get()?.cnt || 0);
    if (cnt > 0) return;
    const now = Date.now();
    const endsAt = getNextSunday20CstMs(now);
    runInTransaction(() => {
      const ins = db.prepare(`
        INSERT OR IGNORE INTO unique_plates (
          id, plate_text, style, tier, start_price, min_increment,
          current_bid, highest_bidder_id, highest_bidder_nick,
          owner_user_id, owner_nick, status, ends_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, '', '', '', '', 'active', ?, ?, ?)
      `);
      for (let i = 0; i < UNIQUE_PLATE_SEEDS.length; i++) {
        const s = UNIQUE_PLATE_SEEDS[i];
        ins.run(
          `uplate_${i + 1}`,
          s.plateText,
          s.style || 'gold',
          s.tier || '顶级靓号',
          s.startPrice,
          s.minIncrement,
          endsAt,
          now,
          now
        );
      }
    });
  }
  seedUniquePlatesIfEmpty();

  const UNIQUE_PLATE_RENEWAL_POOL = Object.freeze([
    { plateText: '桂B·55555', startPrice: 20888, minIncrement: 800, style: 'gold', tier: '神话连号' },
    { plateText: '桂B·33333', startPrice: 18888, minIncrement: 800, style: 'gold', tier: '神话连号' },
    { plateText: '桂B·0772A', startPrice: 16888, minIncrement: 600, style: 'lime', tier: '柳州区号' },
    { plateText: '桂B·LZ888', startPrice: 15888, minIncrement: 600, style: 'gold', tier: '龙城尊享' },
    { plateText: '桂B·66886', startPrice: 13888, minIncrement: 500, style: 'gold', tier: '顺发靓号' },
    { plateText: '桂B·88668', startPrice: 13888, minIncrement: 500, style: 'gold', tier: '顺发靓号' },
    { plateText: '桂B·0772V', startPrice: 12888, minIncrement: 500, style: 'lime', tier: '柳州区号' },
    { plateText: '桂B·LZ666', startPrice: 12888, minIncrement: 500, style: 'bauhinia', tier: '龙城尊享' },
    { plateText: '桂B·16888', startPrice: 14888, minIncrement: 600, style: 'gold', tier: '一路发发' },
    { plateText: '桂B·99888', startPrice: 15888, minIncrement: 600, style: 'gold', tier: '长久发发' },
    { plateText: '桂B·GTR88', startPrice: 11888, minIncrement: 500, style: 'panda', tier: '赛道传说' },
    { plateText: '桂B·911LZ', startPrice: 11888, minIncrement: 500, style: 'panda', tier: '赛道传说' },
    { plateText: '桂B·1314Z', startPrice: 9888, minIncrement: 500, style: 'bauhinia', tier: '浪漫纪念' },
    { plateText: '桂B·52077', startPrice: 9888, minIncrement: 500, style: 'bauhinia', tier: '浪漫纪念' },
    { plateText: '桂B·00772', startPrice: 10888, minIncrement: 500, style: 'lime', tier: '龙城坐标' },
    { plateText: '桂B·2026V', startPrice: 8888, minIncrement: 500, style: 'lime', tier: '年度限定' },
    { plateText: '桂B·22222', startPrice: 16888, minIncrement: 800, style: 'gold', tier: '神话连号' },
    { plateText: '桂B·11111', startPrice: 17888, minIncrement: 800, style: 'gold', tier: '神话连号' },
  ]);

  function ensureActivePlateAuctionBatch(now = Date.now(), targetCount = 6) {
    assertOpen();
    const activeCnt = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM unique_plates WHERE status = 'active'`).get()?.cnt || 0);
    if (activeCnt > 0) return [];
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const endsAt = getNextSunday20CstMs(ts + 60000);
    const existingRows = db.prepare('SELECT UPPER(plate_text) AS p FROM unique_plates').all();
    const used = new Set(existingRows.map((r) => String(r.p || '').toUpperCase()));
    const candidates = [];
    for (const item of UNIQUE_PLATE_RENEWAL_POOL) {
      if (candidates.length >= targetCount) break;
      const key = item.plateText.toUpperCase();
      if (!used.has(key)) {
        used.add(key);
        candidates.push(item);
      }
    }
    // 若精选池全部被拍走，按季度序自动生成新的唯一幸运号牌
    const luckySuffixes = ['888', '666', '999', '777', '520', '168', '772', '001'];
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let attempt = 0;
    while (candidates.length < targetCount && attempt < 200) {
      const a = letters[(attempt + Math.floor(ts / 86400000)) % letters.length];
      const b = letters[(attempt * 7 + 3) % letters.length];
      const suf = luckySuffixes[attempt % luckySuffixes.length];
      const plateText = `桂B·${a}${b}${suf}`;
      attempt++;
      if (used.has(plateText.toUpperCase())) continue;
      used.add(plateText.toUpperCase());
      candidates.push({
        plateText,
        startPrice: 9888 + (attempt % 4) * 1500,
        minIncrement: 500,
        style: attempt % 2 === 0 ? 'gold' : 'lime',
        tier: '新一期靓号',
      });
    }
    if (candidates.length === 0) return [];
    const inserted = [];
    runInTransaction(() => {
      const ins = db.prepare(`
        INSERT OR IGNORE INTO unique_plates (
          id, plate_text, style, tier, start_price, min_increment,
          current_bid, highest_bidder_id, highest_bidder_nick,
          owner_user_id, owner_nick, status, ends_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, '', '', '', '', 'active', ?, ?, ?)
      `);
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const id = `uplate_${ts.toString(36)}_${i + 1}_${crypto.randomBytes(2).toString('hex')}`;
        const res = ins.run(
          id,
          c.plateText,
          c.style || 'gold',
          c.tier || '新一期靓号',
          c.startPrice,
          c.minIncrement,
          endsAt,
          ts,
          ts
        );
        if (res.changes > 0) {
          inserted.push(mapUniquePlateRow(db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(id)));
        }
      }
    });
    return inserted;
  }

  function listUniquePlateAuctions({ now = Date.now() } = {}) {
    assertOpen();
    settleExpiredPlateAuctions(now);
    ensureActivePlateAuctionBatch(now);
    const rows = db.prepare(`
      SELECT * FROM unique_plates
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'settled' THEN 1 ELSE 2 END, start_price DESC
    `).all();
    return rows.map(mapUniquePlateRow);
  }

  function purchaseCustomPlate(userId, { planId = 'standard', plateText = '', style = 'blue', now = Date.now() } = {}) {
    assertOpen();
    const plan = LICENSE_PLATE_PLANS[planId] || LICENSE_PLATE_PLANS.standard;
    const cleanText = String(plateText || '').trim().toUpperCase().slice(0, 14);
    if (!cleanText.startsWith('桂B·') || cleanText.length < 6) {
      return { ok: false, status: 400, error: '车牌格式必须为 桂B·XXXXX' };
    }
    const existingUnique = db.prepare('SELECT id FROM unique_plates WHERE UPPER(plate_text) = ?').get(cleanText);
    if (existingUnique) {
      return { ok: false, status: 409, error: '该号牌为全服唯一拍卖靓号，请前往每周竞拍获取' };
    }
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const cleanStyle = plan.id === 'vanity' ? (style || 'emerald_gold') : 'blue';
    const plateRec = {
      plateText: cleanText,
      style: cleanStyle,
      planId: plan.id,
      unique: false,
      purchasePrice: plan.price,
      acquiredAt: ts,
    };
    const adj = adjustUserProfileAtomic(userId, {
      debit: plan.price,
      now: ts,
      mutate: (profile) => {
        if (!Array.isArray(profile.ownedPlates)) profile.ownedPlates = [];
        if (profile.ownedPlates.some((p) => p && p.plateText === cleanText)) {
          return { ok: false, status: 409, error: '你已拥有该车牌号' };
        }
        profile.ownedPlates.unshift(plateRec);
      },
    });
    if (!adj.ok) return adj;
    return {
      ok: true,
      plate: plateRec,
      ownedPlates: adj.profile.ownedPlates,
      coins: adj.coins,
      saveRevision: adj.saveRevision,
    };
  }

  function placeUniquePlateBid(userId, plateId, amount, now = Date.now()) {
    assertOpen();
    const pid = typeof plateId === 'string' ? plateId.trim() : '';
    const bidAmt = Math.floor(Number(amount) || 0);
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    if (!pid || bidAmt <= 0) return { ok: false, status: 400, error: '请输入有效出价金额' };

    return runInTransaction(() => {
      const row = db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid);
      if (!row) return { ok: false, status: 404, error: '未找到该竞拍靓号' };
      if (row.status !== 'active') return { ok: false, status: 409, error: '该靓号竞拍已结束' };
      if (Number(row.ends_at) > 0 && Number(row.ends_at) <= ts) {
        return { ok: false, status: 409, error: '该靓号已截拍，正在结算中' };
      }
      const curBid = Number(row.current_bid) || 0;
      const minNext = curBid > 0 ? curBid + Math.max(100, Number(row.min_increment) || 500) : (Number(row.start_price) || 8888);
      if (bidAmt < minNext) {
        return { ok: false, status: 400, error: `出价不得低于 ¥${minNext.toLocaleString('zh-CN')}` };
      }
      if (row.highest_bidder_id === userId) {
        return { ok: false, status: 409, error: '你当前已是最高出价者' };
      }

      const adj = adjustUserProfileAtomic(userId, { debit: bidAmt, now: ts });
      if (!adj.ok) return adj;
      const bidderNick = adj.profile.name || adj.user.username || '柳州市民';

      // 若之前存在最高出价者，自动通过系统邮箱全额退还其竞拍保证金
      let refundMail = null;
      if (row.highest_bidder_id && curBid > 0) {
        db.prepare(`UPDATE plate_bids SET refunded = 1 WHERE plate_id = ? AND user_id = ? AND refunded = 0`).run(
          pid,
          row.highest_bidder_id
        );
        refundMail = createSystemMail({
          scope: 'targeted',
          targetUserIds: [row.highest_bidder_id],
          title: `靓号竞拍出价被超越 · 退款 ¥${curBid.toLocaleString('zh-CN')}`,
          body: `你在全服唯一车牌【${row.plate_text}】的出价 ¥${curBid.toLocaleString('zh-CN')} 已被市民 ${bidderNick} 超越，竞拍资金已全额退还至本邮件附件，请查收！`,
          attachments: { coins: curBid },
          senderName: '柳州车管靓号拍卖行',
          createdBy: 'system',
        });
      }

      db.prepare(`
        INSERT INTO plate_bids (plate_id, user_id, user_nick, amount, refunded, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(pid, userId, String(bidderNick).slice(0, 24), bidAmt, ts);

      // 尾盘最后 2 分钟出价自动延长 2 分钟防狙击
      let nextEndsAt = Number(row.ends_at) || getNextSunday20CstMs(ts);
      if (nextEndsAt - ts < 120000) {
        nextEndsAt = ts + 120000;
      }
      db.prepare(`
        UPDATE unique_plates
        SET current_bid = ?, highest_bidder_id = ?, highest_bidder_nick = ?, ends_at = ?, updated_at = ?
        WHERE id = ?
      `).run(bidAmt, userId, String(bidderNick).slice(0, 24), nextEndsAt, ts, pid);

      const updated = mapUniquePlateRow(db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid));
      return {
        ok: true,
        plate: updated,
        coins: adj.coins,
        saveRevision: adj.saveRevision,
        refundMail,
        prevBidderId: row.highest_bidder_id || '',
      };
    });
  }

  function settleExpiredPlateAuctions(now = Date.now()) {
    assertOpen();
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const expired = db.prepare(`
      SELECT * FROM unique_plates WHERE status = 'active' AND ends_at > 0 AND ends_at <= ?
    `).all(ts);
    if (expired.length === 0) return [];
    const settled = [];
    runInTransaction(() => {
      for (const row of expired) {
        if (row.highest_bidder_id && Number(row.current_bid) > 0) {
          const winnerId = row.highest_bidder_id;
          const winnerNick = row.highest_bidder_nick || '柳州市民';
          const price = Number(row.current_bid);
          db.prepare(`
            UPDATE unique_plates
            SET status = 'settled', owner_user_id = ?, owner_nick = ?, updated_at = ?
            WHERE id = ?
          `).run(winnerId, winnerNick, ts, row.id);

          // 写入胜拍者车牌库并发送系统成交凭证邮件
          adjustUserProfileAtomic(winnerId, {
            now: ts,
            mutate: (profile) => {
              if (!Array.isArray(profile.ownedPlates)) profile.ownedPlates = [];
              if (!profile.ownedPlates.some((p) => p && p.plateText === row.plate_text)) {
                profile.ownedPlates.unshift({
                  plateText: row.plate_text,
                  style: row.style || 'gold',
                  planId: 'auction',
                  unique: true,
                  purchasePrice: price,
                  acquiredAt: ts,
                });
              }
            },
          });
          createSystemMail({
            scope: 'targeted',
            targetUserIds: [winnerId],
            title: `恭喜拍得全服唯一靓号【${row.plate_text}】！`,
            body: `恭喜你以 ¥${price.toLocaleString('zh-CN')} 成功竞得全服唯一顶级车牌【${row.plate_text}】！该车牌已自动发放至你的车库车牌库，前往车库即可挂牌上路。`,
            attachments: {},
            senderName: '柳州车管靓号拍卖行',
            createdBy: 'system',
          });
          settled.push({ plateId: row.id, plateText: row.plate_text, winnerId, winnerNick, price });
        } else {
          // 流拍自动顺延至下周日晚 20:00
          const nextEnds = getNextSunday20CstMs(ts + 60000);
          db.prepare(`UPDATE unique_plates SET ends_at = ?, updated_at = ? WHERE id = ?`).run(nextEnds, ts, row.id);
        }
      }
    });
    // 本期全部成交后自动续期下一批 6 块未拥有桂B唯一靓号
    ensureActivePlateAuctionBatch(ts);
    return settled;
  }

  function adminCreateUniquePlateAuction({ plateText = '', startPrice = 8888, minIncrement = 500, style = 'gold', tier = '特邀靓号', endsAt = 0 } = {}) {
    assertOpen();
    const clean = String(plateText || '').trim().toUpperCase().slice(0, 14);
    if (!clean.startsWith('桂B·') || clean.length < 5) {
      return { ok: false, status: 400, error: '靓号格式须为 桂B·XXXXX' };
    }
    const now = Date.now();
    const id = `uplate_${now.toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    const finalEnds = Number.isFinite(Number(endsAt)) && Number(endsAt) > now ? Math.floor(Number(endsAt)) : getNextSunday20CstMs(now);
    try {
      db.prepare(`
        INSERT INTO unique_plates (
          id, plate_text, style, tier, start_price, min_increment,
          current_bid, highest_bidder_id, highest_bidder_nick,
          owner_user_id, owner_nick, status, ends_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, '', '', '', '', 'active', ?, ?, ?)
      `).run(
        id,
        clean,
        String(style || 'gold').slice(0, 24),
        String(tier || '特邀靓号').slice(0, 24),
        Math.max(1000, Math.floor(Number(startPrice) || 8888)),
        Math.max(100, Math.floor(Number(minIncrement) || 500)),
        finalEnds,
        now,
        now
      );
      return { ok: true, plate: mapUniquePlateRow(db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(id)) };
    } catch {
      return { ok: false, status: 409, error: '该靓号已存在' };
    }
  }

  function adminSettleOrCancelUniquePlate(plateId, action = 'settle', actor = 'admin') {
    assertOpen();
    const pid = typeof plateId === 'string' ? plateId.trim() : '';
    const now = Date.now();
    const row = db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid);
    if (!row) return { ok: false, status: 404, error: '靓号不存在' };
    if (action === 'cancel') {
      return runInTransaction(() => {
        const fresh = db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid);
        if (!fresh) return { ok: false, status: 404, error: '靓号不存在' };
        if (fresh.status !== 'active') {
          return { ok: false, status: 409, error: '该靓号拍卖已结束或已取消，无法重复撤拍' };
        }
        const upd = db.prepare(`UPDATE unique_plates SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'active'`).run(now, pid);
        if (!upd || upd.changes === 0) {
          return { ok: false, status: 409, error: '该靓号拍卖状态已变更，无法重复撤拍' };
        }
        if (fresh.highest_bidder_id && Number(fresh.current_bid) > 0) {
          createSystemMail({
            scope: 'targeted',
            targetUserIds: [fresh.highest_bidder_id],
            title: `靓号拍卖撤拍退款 · ¥${Number(fresh.current_bid).toLocaleString('zh-CN')}`,
            body: `运营取消了靓号【${fresh.plate_text}】本期竞拍，您的出价已全额退还至本邮件附件。`,
            attachments: { coins: Number(fresh.current_bid) },
            senderName: '柳州车管靓号拍卖行',
            createdBy: actor,
          });
        }
        return { ok: true, plate: mapUniquePlateRow(db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid)) };
      });
    }
    // 立即落槌结算
    db.prepare(`UPDATE unique_plates SET ends_at = ? WHERE id = ? AND status = 'active'`).run(now - 1000, pid);
    const settled = settleExpiredPlateAuctions(now);
    return {
      ok: true,
      settled,
      plate: mapUniquePlateRow(db.prepare('SELECT * FROM unique_plates WHERE id = ?').get(pid)),
    };
  }

  // --- Phase 3 Real Estate Atomic Buy & Guestbook ---
  function purchasePropertyAtomic(userId, propertyId, now = Date.now()) {
    assertOpen();
    const def = getPropertyDef(propertyId);
    if (!def) return { ok: false, status: 404, error: '未找到该房产' };
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const adj = adjustUserProfileAtomic(userId, {
      debit: def.price,
      now: ts,
      mutate: (profile) => {
        if (!profile.properties || typeof profile.properties !== 'object') {
          profile.properties = {
            owned: ['apt_1802'],
            primaryId: 'apt_1802',
            themeByProperty: { apt_1802: 'native_oak' },
            ownedThemes: ['native_oak'],
            aquariumTier: 'tank_8',
            ownedAquariums: ['tank_8'],
            ownedFurniture: [],
            openForVisit: false,
            luxuryLikes: 0,
          };
        }
        if (!Array.isArray(profile.properties.owned)) profile.properties.owned = ['apt_1802'];
        if (profile.properties.owned.includes(def.id)) {
          return { ok: false, status: 409, error: '你已拥有该房产' };
        }
        profile.properties.owned.push(def.id);
        if (!profile.properties.themeByProperty) profile.properties.themeByProperty = {};
        profile.properties.themeByProperty[def.id] = 'native_oak';
      },
    });
    if (!adj.ok) return adj;
    return {
      ok: true,
      property: def,
      properties: adj.profile.properties,
      coins: adj.coins,
      saveRevision: adj.saveRevision,
    };
  }

  function getPropertyGuestbook(ownerUserId, propertyId = 'apt_1802', limit = 30) {
    assertOpen();
    const oid = typeof ownerUserId === 'string' ? ownerUserId.trim() : '';
    const pid = typeof propertyId === 'string' && propertyId.trim() ? propertyId.trim() : 'apt_1802';
    const likes = Number(
      db.prepare('SELECT COUNT(DISTINCT visitor_user_id) AS cnt FROM property_guestbooks WHERE owner_user_id = ? AND property_id = ? AND liked = 1')
        .get(oid, pid)?.cnt || 0
    );
    const rows = db.prepare(`
      SELECT * FROM property_guestbooks
      WHERE owner_user_id = ? AND property_id = ?
      ORDER BY created_at DESC LIMIT ?
    `).all(oid, pid, Math.max(1, Math.min(100, Math.floor(Number(limit) || 30))));
    return {
      likes,
      entries: rows.map((r) => ({
        id: Number(r.id),
        visitorUserId: r.visitor_user_id,
        visitorNick: r.visitor_nick || '柳州市民',
        liked: Number(r.liked) === 1,
        message: r.message || '',
        createdAt: Number(r.created_at) || 0,
      })),
    };
  }

  function addPropertyLikeOrGuestbook({ ownerUserId, propertyId = 'apt_1802', visitorUserId, visitorNick = '柳州市民', message = '', now = Date.now() }) {
    assertOpen();
    const oid = typeof ownerUserId === 'string' ? ownerUserId.trim() : '';
    const pid = typeof propertyId === 'string' && propertyId.trim() ? propertyId.trim() : 'apt_1802';
    const vid = typeof visitorUserId === 'string' ? visitorUserId.trim() : '';
    if (!oid || !vid) return { ok: false, status: 400, error: '无效访客参数' };
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const cleanMsg = String(message || '').trim().slice(0, 80);
    db.prepare(`
      INSERT INTO property_guestbooks (owner_user_id, property_id, visitor_user_id, visitor_nick, liked, message, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `).run(oid, pid, vid, String(visitorNick || '柳州市民').slice(0, 24), cleanMsg, ts);
    const gb = getPropertyGuestbook(oid, pid);
    return { ok: true, ...gb };
  }

  function getPropertyPublicSnapshot(ownerUserId, propertyId = 'apt_1802') {
    assertOpen();
    const oid = typeof ownerUserId === 'string' ? ownerUserId.trim() : '';
    const pid = typeof propertyId === 'string' && propertyId.trim() ? propertyId.trim().slice(0, 40) : 'apt_1802';
    if (!oid) return { ok: false, status: 400, error: '无效房主编号' };
    const userRow = stmtGetUserById.get(oid);
    if (!userRow) return { ok: false, status: 404, error: '未找到该市民房产' };
    const user = mapUserRow(userRow);
    const save = mapSaveRow(stmtGetSave.get(oid));
    const profile = normalizeProfile(save?.progress, user.residentNo, false);
    const props = profile.properties && typeof profile.properties === 'object' ? profile.properties : {};
    const ownedProps = Array.isArray(props.owned) ? props.owned : ['apt_1802'];
    const themeByProperty = props.themeByProperty && typeof props.themeByProperty === 'object' ? props.themeByProperty : {};
    const theme = typeof themeByProperty[pid] === 'string' && themeByProperty[pid].trim()
      ? themeByProperty[pid].trim()
      : (typeof themeByProperty.apt_1802 === 'string' && themeByProperty.apt_1802.trim() ? themeByProperty.apt_1802.trim() : 'native_oak');
    const aquariumTier = typeof props.aquariumTier === 'string' && props.aquariumTier.trim() ? props.aquariumTier.trim() : 'tank_8';
    const ownedFurniture = Array.isArray(props.ownedFurniture)
      ? Array.from(new Set(props.ownedFurniture.filter((x) => typeof x === 'string' && x.trim())))
      : [];
    const inv = profile.inventory && typeof profile.inventory === 'object' ? profile.inventory : {};
    const ownedDecor = [];
    for (const [itemId, qty] of Object.entries(inv)) {
      if (
        Number(qty) > 0 &&
        (itemId.startsWith('decor_') ||
          itemId.startsWith('home_') ||
          itemId.startsWith('furn_') ||
          CATALOG_NON_CONSUMABLE_PREFIXES.some((p) => itemId.startsWith(p)) ||
          Object.hasOwn(CATALOG_NON_CONSUMABLE_PRICES, itemId))
      ) {
        ownedDecor.push(itemId);
      }
    }
    const ownedVehicles = Array.isArray(profile.unlockedVehicles)
      ? Array.from(new Set(profile.unlockedVehicles.filter((x) => typeof x === 'string' && x.trim())))
      : ['ninebot'];
    const { aquariumFish } = readCollection(profile);
    const savedPhotos = Array.isArray(profile.savedPhotos)
      ? profile.savedPhotos.slice(0, 8).map((ph) => ({
          id: String(ph?.id || ''),
          title: String(ph?.title || '柳州实景明信片'),
          district: String(ph?.district || '百里柳江'),
          dataUrl: typeof ph?.dataUrl === 'string' && ph.dataUrl.startsWith('data:image/') ? ph.dataUrl : '',
          takenAt: Number(ph?.takenAt) || 0,
        })).filter((ph) => ph.id && ph.dataUrl)
      : [];
    const guestbook = getPropertyGuestbook(oid, pid, 30);
    const nwSummary = computeNetWorthFromProfile(profile);
    const trophyStats = {
      netWorthTier: Number(nwSummary?.tier?.level ?? nwSummary?.tier) || 1,
      fishCount: Number(profile.stats?.fishCaught || profile.fishing?.totalCaught || aquariumFish.length || 0),
      rushWins: Number(profile.stats?.rushWins || profile.riverRush?.wins || 0),
      driftBest: Number(profile.stats?.bestDriftScore || 0),
      generosityTotal: Number(profile.socialStats?.generosityTotal || 0),
      letterBoat: hasLetterKeepsake(profile.cityNotes),
    };
    const snapshot = {
      ownerId: oid,
      ownerNick: String(profile.name || user.username || '柳州市民').slice(0, 24),
      ownerResidentNo: String(user.residentNo || '').trim(),
      propertyId: pid,
      owned: ownedProps.includes(pid),
      openForVisit: Boolean(props.openForVisit),
      theme,
      aquariumTier,
      ownedFurniture,
      ownedDecor,
      ownedVehicles,
      aquariumFish,
      savedPhotos,
      trophyStats,
      luxuryLikes: guestbook.likes,
      guestbook,
    };
    return {
      ok: true,
      ...snapshot,
      property: snapshot,
    };
  }

  // =========================================================================
  // Module 10: 反刷币异常日志、富豪异常核查与一键清洗（Admin Security）
  // =========================================================================

  function mapEconomyAnomalyRow(r) {
    if (!r) return null;
    return {
      id: Number(r.id),
      userId: r.user_id,
      residentNo: r.resident_no || '',
      username: r.username || '',
      kind: r.kind || 'net_worth_spike',
      prevNetWorth: Number(r.prev_net_worth) || 0,
      incomingNetWorth: Number(r.incoming_net_worth) || 0,
      deltaNetWorth: Number(r.delta_net_worth) || 0,
      maxAllowed: Number(r.max_allowed) || 0,
      elapsedSec: Number(r.elapsed_sec) || 0,
      details: parseJsonSafe(r.details_json, {}),
      ip: r.ip || '',
      createdAt: Number(r.created_at) || 0,
    };
  }

  function listEconomyAnomalyLogs({ userId = '', limit = 100 } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(300, Math.floor(Number(limit) || 100)));
    const uid = typeof userId === 'string' ? userId.trim() : '';
    const rows = uid
      ? db.prepare('SELECT * FROM economy_anomaly_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(uid, safeLimit)
      : db.prepare('SELECT * FROM economy_anomaly_logs ORDER BY created_at DESC LIMIT ?').all(safeLimit);
    return rows.map(mapEconomyAnomalyRow);
  }

  function getWealthAnomalyReport({ limit = 60, logLimit = 80, now = Date.now() } = {}) {
    assertOpen();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
    const safeLogLimit = Math.max(1, Math.min(200, Math.floor(Number(logLimit) || 80)));
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const cutoff24h = ts - 24 * 60 * 60 * 1000;

    const totalAnomalyLogs = Number(db.prepare('SELECT COUNT(*) AS cnt FROM economy_anomaly_logs').get()?.cnt || 0);
    const last24hLogs = Number(db.prepare('SELECT COUNT(*) AS cnt FROM economy_anomaly_logs WHERE created_at >= ?').get(cutoff24h)?.cnt || 0);
    const recentLogs = listEconomyAnomalyLogs({ limit: safeLogLimit });

    // 按 user_id 聚合异常拦截次数与最近记录
    const hitRows = db.prepare(`
      SELECT user_id, COUNT(*) AS hit_count, MAX(created_at) AS last_hit_at, MAX(delta_net_worth) AS max_delta
      FROM economy_anomaly_logs
      GROUP BY user_id
    `).all();
    const hitMap = new Map();
    for (const hr of hitRows) {
      hitMap.set(hr.user_id, {
        hitCount: Number(hr.hit_count) || 0,
        lastHitAt: Number(hr.last_hit_at) || 0,
        maxDelta: Number(hr.max_delta) || 0,
      });
    }

    // 扫描全部非作者有存档玩家，识别高身价/低等级比值异常或命中过防火墙的账号
    const saveRows = db.prepare(`
      SELECT u.id, u.username, u.resident_no, u.role, u.infinite_coins, u.created_at, u.leaderboard_banned,
             s.progress_json, s.coins, s.level, s.xp, s.save_revision, s.updated_at
      FROM users u
      JOIN player_saves s ON s.user_id = u.id
      WHERE u.infinite_coins = 0 AND u.role != 'author'
    `).all();

    const exclRows = db.prepare(`
      SELECT DISTINCT user_id FROM leaderboard_exclusions WHERE board_id = 'net_worth'
    `).all();
    const excludedSet = new Set(exclRows.map((r) => r.user_id));

    const suspiciousPlayers = [];
    for (const r of saveRows) {
      const progress = parseJsonSafe(r.progress_json, {});
      const nw = computeNetWorthFromProfile(progress);
      const level = Math.max(1, Number(nw.level) || 1);
      const nwPerLevel = Math.round(nw.totalNetWorth / level);
      const hitInfo = hitMap.get(r.id) || { hitCount: 0, lastHitAt: 0, maxDelta: 0 };
      const accountAgeHours = Math.max(0.1, (ts - (Number(r.created_at) || ts)) / 3600_000);
      const nwPerHour = Math.round(nw.totalNetWorth / Math.max(1, accountAgeHours));

      const reasons = [];
      if (hitInfo.hitCount > 0) reasons.push(`防火墙拦截 ${hitInfo.hitCount} 次`);
      if (nw.totalNetWorth >= 300000 && nwPerLevel >= 15000) reasons.push(`身价/等级比异常 (¥${nwPerLevel}/级)`);
      if (nw.totalNetWorth >= 350000 && accountAgeHours <= 24 && nwPerHour >= 80000) reasons.push(`新号增速异常 (¥${nwPerHour}/时)`);
      else if (nw.totalNetWorth >= 1000000 && nwPerHour >= 100000) reasons.push(`长期时均增速异常 (¥${nwPerHour}/时)`);

      if (reasons.length === 0) continue;

      const anomalyScore =
        hitInfo.hitCount * 120 +
        (nw.totalNetWorth >= 80000 && nwPerLevel >= 2400 ? Math.min(400, Math.round((nwPerLevel - 2000) / 25)) : 0) +
        Math.round(nw.totalNetWorth / 15000);

      suspiciousPlayers.push({
        userId: r.id,
        username: r.username || '',
        nick: progress.name || r.username || '柳州市民',
        residentNo: r.resident_no || '',
        coins: nw.coins,
        garageValue: nw.garageValue,
        totalNetWorth: nw.totalNetWorth,
        tierBadge: nw.tierBadge,
        tierTitle: nw.tierTitle,
        level,
        xp: nw.xp,
        nwPerLevel,
        vehicleCount: nw.vehicleCount,
        unlockedVehicles: Array.isArray(progress.unlockedVehicles) ? progress.unlockedVehicles : ['ninebot'],
        anomalyHits: hitInfo.hitCount,
        lastHitAt: hitInfo.lastHitAt,
        maxDelta: hitInfo.maxDelta,
        anomalyScore,
        reasons,
        leaderboardExcluded: excludedSet.has(r.id) || Number(r.leaderboard_banned) === 1,
        saveRevision: Number(r.save_revision) || 1,
        createdAt: Number(r.created_at) || 0,
        updatedAt: Number(r.updated_at) || 0,
      });
    }

    suspiciousPlayers.sort((a, b) => (b.anomalyScore - a.anomalyScore) || (b.totalNetWorth - a.totalNetWorth));

    return {
      suspiciousPlayers: suspiciousPlayers.slice(0, safeLimit),
      recentLogs,
      summary: {
        suspiciousCount: suspiciousPlayers.length,
        totalAnomalyLogs,
        last24hLogs,
      },
      serverNowMs: ts,
    };
  }

  function adminSanitizePlayerWealth(
    userId,
    {
      coins = null,
      resetVehicles = false,
      unlockedVehicles = null,
      resetXp = null,
      excludeNetWorth = false,
      note = '异常财富核查清洗',
      actor = 'admin',
      now = Date.now(),
    } = {}
  ) {
    assertOpen();
    const uid = typeof userId === 'string' ? userId.trim() : '';
    if (!uid) return { ok: false, status: 400, error: '缺少目标玩家 ID' };
    const ts = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const cleanActor = String(actor || 'admin').trim().slice(0, 64);
    const cleanNote = String(note || '异常财富核查清洗').trim().slice(0, 200);

    return runInTransaction(() => {
      const userRow = stmtGetUserById.get(uid);
      if (!userRow) return { ok: false, status: 404, error: '目标账号不存在' };
      const user = mapUserRow(userRow);
      if (isAuthorAccount(user)) {
        return { ok: false, status: 403, error: '作者无限币账号不支持财富清洗' };
      }

      const existingSave = mapSaveRow(stmtGetSave.get(uid));
      const prevProfile = normalizeProfile(existingSave?.progress, user.residentNo, false);
      const prevNw = computeNetWorthFromProfile(prevProfile);

      // 写入可回滚快照
      try {
        createSaveSnapshot(uid, {
          reason: `pre_sanitize:${cleanNote}`,
          operator: cleanActor,
          now: ts,
        });
      } catch {
        // ignore snapshot failure if user had no prior save row
      }

      const nextProfile = JSON.parse(JSON.stringify(prevProfile));
      if (coins !== null && coins !== undefined && Number.isFinite(Number(coins))) {
        nextProfile.coins = Math.max(0, Math.min(MAX_REGULAR_COINS_SANITY, Math.round(Number(coins))));
      }
      if (resetVehicles) {
        nextProfile.unlockedVehicles = ['ninebot'];
        nextProfile.vehicleMods = {};
      } else if (Array.isArray(unlockedVehicles)) {
        const cleanVeh = Array.from(
          new Set([
            'ninebot',
            ...unlockedVehicles
              .filter((v) => typeof v === 'string' && v.trim() && !REMOVED_PLAYER_VEHICLE_SET.has(v.trim()))
              .map((v) => v.trim()),
          ])
        );
        nextProfile.unlockedVehicles = cleanVeh;
      }
      if (resetXp !== null && resetXp !== undefined && Number.isFinite(Number(resetXp))) {
        const nextXp = Math.max(0, Math.floor(Number(resetXp)));
        nextProfile.xp = nextXp;
        nextProfile.level = 1 + Math.floor(nextXp / 200);
      }

      const nextRev = (existingSave ? existingSave.saveRevision : 1) + 1;
      const nextState = { ...(existingSave?.state || {}) };
      nextState._econBucket = { startAt: ts, gainedNw: 0, gainedXp: 0 };

      persistSaveRow({
        userId: uid,
        x: existingSave ? existingSave.x : null,
        y: existingSave ? existingSave.y : null,
        z: existingSave ? existingSave.z : null,
        yaw: existingSave ? existingSave.yaw : null,
        vehicleId: existingSave ? existingSave.vehicleId : null,
        mode: existingSave ? existingSave.mode : 'foot',
        stateJson: JSON.stringify(nextState),
        profile: nextProfile,
        saveRevision: nextRev,
        updatedAt: ts,
      });

      if (excludeNetWorth) {
        const { weekKey } = getShanghaiWeekInfo(ts);
        for (const pk of ['all', weekKey]) {
          db.prepare(`
            INSERT OR REPLACE INTO leaderboard_exclusions (board_id, sub_key, period_key, user_id, reason, excluded_by, created_at)
            VALUES ('net_worth', '', ?, ?, ?, ?, ?)
          `).run(pk, uid, cleanNote, cleanActor, ts);
        }
        stmtDeleteLbUserBoard.run('net_worth', uid);
      } else {
        syncNetWorthLeaderboard(uid, nextProfile, { now: ts, user });
      }

      const nextNw = computeNetWorthFromProfile(nextProfile);
      const returnedProfile = rehydrateAccountProfile(uid, nextProfile);
      return {
        ok: true,
        userId: uid,
        username: user.username,
        residentNo: user.residentNo,
        prevNetWorth: prevNw.totalNetWorth,
        nextNetWorth: nextNw.totalNetWorth,
        prevCoins: prevNw.coins,
        nextCoins: nextNw.coins,
        unlockedVehicles: nextProfile.unlockedVehicles,
        leaderboardExcluded: Boolean(excludeNetWorth),
        saveRevision: nextRev,
        profile: returnedProfile,
      };
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(pruneSessionsTimer);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore checkpoint failures during shutdown
    }
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }

  // =========================================================================
  // 地图地名标注（管理员 CRUD + 游戏内大地图实时同步）
  // =========================================================================
  const MAP_ANNOTATION_CATEGORIES = new Set([
    'primary_school', 'middle_school', 'residential', 'landmark', 'park', 'mall', 'hospital', 'other',
  ]);
  const MAP_ANNOTATION_SEED_VERSION = 'map_annotations_seed_v2';
  const MAP_ANNOTATION_SEED_PATH = path.resolve(__dirname, '../public/data/map-annotations.json');
  const MAP_ANNOTATION_REV_META = 'map_annotations_rev';

  // 单调递增的标注修订号。任何写入（新增/编辑/删除）都会 +1，
  // 游戏端据此判断是否需要重新拉取 /api/map/annotations，避免漏同步非首行标注的改动。
  function getMapAnnotationRevision() {
    return String(Number(getMeta(MAP_ANNOTATION_REV_META) || 0));
  }

  function bumpMapAnnotationRevision() {
    const next = String(Number(getMeta(MAP_ANNOTATION_REV_META) || 0) + 1);
    setMeta(MAP_ANNOTATION_REV_META, next);
    return next;
  }

  function normalizeMapAnnotationInput(raw, existing = null) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const name = src.name !== undefined
      ? String(src.name || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 60)
      : String(existing?.name || '').trim();
    const categoryRaw = src.category !== undefined ? String(src.category || '').trim() : String(existing?.category || 'residential');
    const category = MAP_ANNOTATION_CATEGORIES.has(categoryRaw) ? categoryRaw : 'residential';
    const xRaw = src.x !== undefined ? Number(src.x) : Number(existing?.x);
    const zRaw = src.z !== undefined ? Number(src.z) : Number(existing?.z);
    const x = Number.isFinite(xRaw) ? Math.round(xRaw * 10) / 10 : NaN;
    const z = Number.isFinite(zRaw) ? Math.round(zRaw * 10) / 10 : NaN;
    const district = src.district !== undefined
      ? String(src.district || '').trim().slice(0, 40)
      : String(existing?.district || '');
    const note = src.note !== undefined
      ? String(src.note || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 200)
      : String(existing?.note || '');
    const priorityRaw = src.priority !== undefined ? Number(src.priority) : Number(existing?.priority ?? 580);
    const priority = Number.isFinite(priorityRaw) ? Math.max(400, Math.min(760, Math.round(priorityRaw))) : 580;
    const visible = src.visible !== undefined
      ? (src.visible ? 1 : 0)
      : Number(existing?.visible ?? 1) ? 1 : 0;
    return { name, category, x, z, district, note, priority, visible };
  }

  function mapAnnotationRow(r) {
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      x: Number(r.x),
      z: Number(r.z),
      district: r.district || '',
      note: r.note || '',
      priority: Number(r.priority) || 580,
      visible: Boolean(r.visible),
      source: r.source || 'admin',
      createdBy: r.created_by || '',
      createdAt: Number(r.created_at) || 0,
      updatedBy: r.updated_by || '',
      updatedAt: Number(r.updated_at) || 0,
    };
  }

  function ensureMapAnnotationsSeeded() {
    assertOpen();
    if (getMeta(MAP_ANNOTATION_SEED_VERSION) === MAP_ANNOTATION_SEED_VERSION) return 0;
    let seedRaw = '';
    try {
      seedRaw = fs.readFileSync(MAP_ANNOTATION_SEED_PATH, 'utf8');
    } catch {
      setMeta(MAP_ANNOTATION_SEED_VERSION, MAP_ANNOTATION_SEED_VERSION);
      return 0;
    }
    let seed;
    try {
      seed = JSON.parse(seedRaw);
    } catch {
      setMeta(MAP_ANNOTATION_SEED_VERSION, MAP_ANNOTATION_SEED_VERSION);
      return 0;
    }
    if (!Array.isArray(seed.items)) {
      setMeta(MAP_ANNOTATION_SEED_VERSION, MAP_ANNOTATION_SEED_VERSION);
      return 0;
    }
    const now = Date.now();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO map_annotations
        (id, name, category, x, z, district, note, priority, visible, source, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    runInTransaction(() => {
      for (const item of seed.items) {
        if (!item || !item.name || !Number.isFinite(Number(item.x)) || !Number.isFinite(Number(item.z))) continue;
        const norm = normalizeMapAnnotationInput(item);
        const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `ann_seed_${crypto.randomBytes(6).toString('hex')}`;
        const info = insert.run(
          id, norm.name, norm.category, norm.x, norm.z, norm.district, norm.note,
          norm.priority, norm.visible, 'seed', 'system', now, '', now
        );
        inserted += Number(info.changes) || 0;
      }
      setMeta(MAP_ANNOTATION_SEED_VERSION, MAP_ANNOTATION_SEED_VERSION);
      bumpMapAnnotationRevision();
    });
    return inserted;
  }

  function listMapAnnotations({
    search = '', category = '', visible = null, limit = 500, offset = 0,
  } = {}) {
    assertOpen();
    ensureMapAnnotationsSeeded();
    const safeLimit = Math.max(1, Math.min(2000, Math.floor(Number(limit) || 500)));
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const where = [];
    const params = [];
    if (category && MAP_ANNOTATION_CATEGORIES.has(category)) {
      where.push('category = ?');
      params.push(category);
    }
    if (visible === true || visible === '1') where.push('visible = 1');
    else if (visible === false || visible === '0') where.push('visible = 0');
    const q = String(search || '').trim().slice(0, 60);
    if (q) {
      where.push('(name LIKE ? OR district LIKE ? OR note LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM map_annotations ${whereSql}`).get(...params)?.cnt || 0);
    const rows = db.prepare(`
      SELECT * FROM map_annotations ${whereSql}
      ORDER BY priority DESC, name ASC, id ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      items: rows.map(mapAnnotationRow),
      total,
      limit: safeLimit,
      offset: safeOffset,
      revision: getMapAnnotationRevision(),
    };
  }

  function getMapAnnotation(id) {
    assertOpen();
    const row = db.prepare('SELECT * FROM map_annotations WHERE id = ?').get(String(id || ''));
    return mapAnnotationRow(row);
  }

  function createMapAnnotation(input = {}, { createdBy = 'admin' } = {}) {
    assertOpen();
    ensureMapAnnotationsSeeded();
    const norm = normalizeMapAnnotationInput(input);
    if (!norm.name) return { ok: false, status: 400, error: '地点名称不能为空' };
    if (!Number.isFinite(norm.x) || !Number.isFinite(norm.z)) {
      return { ok: false, status: 400, error: '坐标必须为有效数字' };
    }
    const now = Date.now();
    const id = `ann_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const exists = db.prepare('SELECT 1 FROM map_annotations WHERE name = ? LIMIT 1').get(norm.name);
    if (exists) return { ok: false, status: 409, error: `地名「${norm.name}」已存在，请直接编辑原标注` };
    db.prepare(`
      INSERT INTO map_annotations
        (id, name, category, x, z, district, note, priority, visible, source, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?, ?, ?)
    `).run(
      id, norm.name, norm.category, norm.x, norm.z, norm.district, norm.note,
      norm.priority, norm.visible, String(createdBy || 'admin').slice(0, 64), now, String(createdBy || 'admin').slice(0, 64), now
    );
    bumpMapAnnotationRevision();
    return { ok: true, annotation: getMapAnnotation(id) };
  }

  function updateMapAnnotation(id, input = {}, { updatedBy = 'admin' } = {}) {
    assertOpen();
    const cleanId = String(id || '').trim();
    const existing = getMapAnnotation(cleanId);
    if (!existing) return { ok: false, status: 404, error: '地名标注不存在' };
    const norm = normalizeMapAnnotationInput(input, existing);
    if (!norm.name) return { ok: false, status: 400, error: '地点名称不能为空' };
    if (!Number.isFinite(norm.x) || !Number.isFinite(norm.z)) {
      return { ok: false, status: 400, error: '坐标必须为有效数字' };
    }
    const dup = db.prepare('SELECT id FROM map_annotations WHERE name = ? AND id != ? LIMIT 1').get(norm.name, cleanId);
    if (dup) return { ok: false, status: 409, error: `地名「${norm.name}」已被其他标注占用` };
    const now = Date.now();
    db.prepare(`
      UPDATE map_annotations
      SET name = ?, category = ?, x = ?, z = ?, district = ?, note = ?, priority = ?, visible = ?,
          source = 'admin', updated_by = ?, updated_at = ?
      WHERE id = ?
    `).run(
      norm.name, norm.category, norm.x, norm.z, norm.district, norm.note,
      norm.priority, norm.visible, String(updatedBy || 'admin').slice(0, 64), now, cleanId
    );
    bumpMapAnnotationRevision();
    return { ok: true, annotation: getMapAnnotation(cleanId), before: existing };
  }

  function deleteMapAnnotation(id) {
    assertOpen();
    const cleanId = String(id || '').trim();
    const existing = getMapAnnotation(cleanId);
    if (!existing) return { ok: false, status: 404, error: '地名标注不存在' };
    db.prepare('DELETE FROM map_annotations WHERE id = ?').run(cleanId);
    bumpMapAnnotationRevision();
    return { ok: true, deleted: true, annotation: existing };
  }

  return {
    dbPath,
    journalMode,
    fishingService,
    runInTransaction,
    getMeta,
    setMeta,
    getUserById,
    getUserByUsernameKey,
    getUserByResidentNo,
    consumeRenameChanceAndSetName,
    forceModeratePlayerName,
    setUserMute,
    resetUserPassword,
    setUserSecurityQuestion,
    getModerationCacheEntry,
    setModerationCacheEntry,
    pruneExpiredModerationCache,
    setUserBan,
    recordUserLogin,
    setUserLeaderboardBanned,
    listAllUsersForModeration,
    getInvite,
    createSession,
    getSessionAuthLight,
    getSessionWithUser,
    deleteSession,
    pruneExpiredSessions,
    registerUserAtomic,
    syncAuthorRoleIfNeeded,
    getPlayerSave,
    getPlayerWallet,
    getRealtimeState,
    upsertPlayerSave,
    batchUpsertRealtimeStates,
    getAcceptedFriendIds,
    areFriends,
    getFriendsData,
    requestFriend,
    respondFriend,
    removeFriend,
    listDirectMessages,
    sendDirectMessage,
    getUnreadCounts,
    getCitizenMeta,
    syncNetWorthLeaderboard,
    getLeaderboard,
    getLeaderboardSummary,
    submitLeaderboardScore,
    // Module 1: Admin RBAC & Audit
    ensureAdminBootstrapped,
    getAdminByUsername,
    getAdminById,
    listAdminUsers,
    createAdminUser,
    updateAdminUser,
    createAdminSession,
    getAdminSession,
    deleteAdminSession,
    deleteAdminSessionsByAdminId,
    writeAuditLog,
    listAuditLogs,
    // Module 2: Ops Config, Announcements & System Mail
    ensureMapAnnotationsSeeded,
    getMapAnnotationRevision,
    listMapAnnotations,
    getMapAnnotation,
    createMapAnnotation,
    updateMapAnnotation,
    deleteMapAnnotation,
    getOpsConfig,
    setOpsConfig,
    getAllOpsConfig,
    listAnnouncements,
    getActiveAnnouncements,
    createAnnouncement,
    updateAnnouncement,
    deleteAnnouncement,
    createSystemMail,
    listSystemMails,
    deleteSystemMail,
    listUserMails,
    markMailRead,
    claimUserMail,
    // Module 3: Player GM, Save Snapshots & Invites
    adminSearchPlayers,
    adminGetPlayerDetail,
    createSaveSnapshot,
    listSaveSnapshots,
    adminUpdatePlayerSave,
    adminRollbackSaveSnapshot,
    adminListInvites,
    adminCreateInviteBatch,
    adminUpdateInvite,
    getInviteReferralRanking,
    // Module 4: Moderation Words, Logs & Reports
    getModerationWordById,
    listModerationWords,
    upsertModerationWord,
    deleteModerationWord,
    getEnabledModerationWords,
    logModerationEvent,
    listModerationLogs,
    createPlayerReport,
    listPlayerReports,
    resolvePlayerReport,
    // Module 5: Metrics, Retention & Client Error Telemetry
    recordUserDailyActivity,
    recordOnlinePeak,
    getDashboardMetrics,
    logClientError,
    logClientErrorsBatch,
    pruneOldTelemetryAndLogs,
    backupDatabaseToFile,
    listClientErrors,
    setClientErrorResolved,
    // Module 6: Dynamic Treasures & Leaderboard Governance
    listDynamicTreasures,
    getActiveDynamicTreasures,
    createDynamicTreasure,
    updateDynamicTreasure,
    deleteDynamicTreasure,
    adminDeleteLeaderboardEntry,
    adminListLeaderboardExclusions,
    adminRemoveLeaderboardExclusion,
    adminSettleLeaderboardSeason,
    listLeaderboardSeasons,
    // Module 7: O2O Ad Slots, Campaigns, Merchants, Coupons & Analytics
    listAdSlots,
    updateAdSlot,
    listAdCampaigns,
    createAdCampaign,
    updateAdCampaign,
    deleteAdCampaign,
    getActiveAdCampaigns,
    listO2OMerchants,
    getActiveO2OMerchants,
    createO2OMerchant,
    updateO2OMerchant,
    deleteO2OMerchant,
    listO2OCoupons,
    createO2OCoupon,
    updateO2OCoupon,
    deleteO2OCoupon,
    claimO2OCoupon,
    redeemO2OCoupon,
    listUserCoupons,
    lookupCouponClaim,
    recordO2OAnalyticsBatch,
    getO2OAnalyticsSummary,
    // Module 8: Firework Shows CMS & Live Runtime
    listFireworkShows,
    getFireworkShow,
    createFireworkShow,
    updateFireworkShow,
    activateFireworkShow,
    deleteFireworkShow,
    getFireworkShowRuntime,
    setFireworkShowRuntime,
    getActiveFireworkShowPayload,
    // Module 9: Economy 2.0 (Phase 1-4)
    adjustUserProfileAtomic,
    tables,
    openBarDiceRound,
    closeBarDiceRound,
    recoverBarDiceRounds,
    recordSocialGenerosity,
    listPlayerFireworkOrders,
    getFireworkOrderCooldowns,
    stopPlayerFireworkOrder,
    listPlayerScreenBookings,
    stopPlayerScreenBooking,
    listUniquePlateAuctions,
    ensureActivePlateAuctionBatch,
    purchaseCustomPlate,
    placeUniquePlateBid,
    settleExpiredPlateAuctions,
    adminCreateUniquePlateAuction,
    adminSettleOrCancelUniquePlate,
    purchasePropertyAtomic,
    getPropertyPublicSnapshot,
    getPropertyGuestbook,
    addPropertyLikeOrGuestbook,
    // Module 10: Anti-Cheat Economy Firewall & Admin Wealth Sanitizer
    listEconomyAnomalyLogs,
    getWealthAnomalyReport,
    adminSanitizePlayerWealth,
    getDatabase: () => db,
    getStats,
    getHealth: () => probeDatabase(db),
    close,
  };
}
