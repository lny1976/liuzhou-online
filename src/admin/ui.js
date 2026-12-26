/**
 * Shared Anime Neo-Pop UI utilities, 20x20 linear SVG icon library, toasts, modals, drawers,
 * RBAC metadata & Liuzhou domain constants.
 * Zero external runtime dependencies, zero system emojis.
 */

export const BRAND_EMBLEM_SVG = `<svg width="100%" height="100%" viewBox="96 92 486 456" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path fill="#ccf73a" stroke="#14181f" stroke-width="22" stroke-linejoin="round" d="M116 174 L177 113 L216 113 L281 197 L260 348 L290 418 L334 456 L391 456 L464 405 L491 341 L451 227 L451 113 L506 113 L563 170 L563 420 L455 528 L171 528 L116 473 Z"/>
  <path fill="#ffffff" stroke="#14181f" stroke-width="18" stroke-linejoin="round" d="M264 113 L415 113 L415 219 L428 255 L536 255 L536 276 L512 299 L444 299 L459 339 L436 384 L383 420 L347 420 L315 394 L292 344 L315 195 Z"/>
</svg>`;

export const ROLE_META = Object.freeze({
  super_admin: { label: '超级城主', badge: 'pill-danger', perms: ['*'] },
  ops: {
    label: '运维官',
    badge: 'pill-lime',
    perms: ['dashboard', 'ops', 'announcements', 'mails', 'world', 'treasures', 'economy', 'leaderboards', 'metrics', 'errors', 'audit_read', 'system_backup', 'map_annotations', 'map_annotations_edit'],
  },
  gm_support: {
    label: 'GM 客服',
    badge: 'pill-info',
    perms: ['dashboard', 'players', 'mails', 'invites', 'reports', 'moderation_read', 'audit_read', 'map_annotations'],
  },
  moderator: {
    label: '审核官',
    badge: 'pill-warning',
    perms: ['dashboard', 'moderation', 'chat', 'reports', 'players_mod', 'map_annotations'],
  },
  o2o_ops: {
    label: 'O2O 运营',
    badge: 'pill-success',
    perms: ['dashboard', 'o2o', 'ads', 'coupons', 'analytics', 'media_upload', 'map_annotations'],
  },
  map_editor: {
    label: '地图标注员',
    badge: 'pill-info',
    perms: ['dashboard', 'map_annotations', 'map_annotations_edit'],
  },
});

export const FEATURE_FLAG_DEFS = Object.freeze([
  { key: 'stall', label: '街头摆摊经营', group: '核心玩法', icon: 'store' },
  { key: 'fishing', label: '柳江垂钓', group: '核心玩法', icon: 'fish' },
  { key: 'ring_toss', label: '电玩城套圈', group: '核心玩法', icon: 'target' },
  { key: 'street_games', label: '街头桌游互动', group: '核心玩法', icon: 'dice' },
  { key: 'river_rush', label: '柳江冲冲冲竞速', group: '核心玩法', icon: 'waves' },
  { key: 'treasure_radar', label: '全城寻宝雷达', group: '探索活动', icon: 'compass' },
  { key: 'otherworld', label: '里世界异变事件', group: '探索活动', icon: 'spark' },
  { key: 'chat_world', label: '全服世界聊天', group: '社交频道', icon: 'chat' },
  { key: 'chat_nearby', label: '附近频道聊天', group: '社交频道', icon: 'broadcast' },
  { key: 'shop', label: '商店与载具购买', group: '经济系统', icon: 'bag' },
  { key: 'leaderboard', label: '全城排行榜', group: '榜单竞技', icon: 'trophy' },
  { key: 'monorail', label: '龙城云轨观光', group: '城市场景', icon: 'train' },
  { key: 'schools', label: '柳州校园场景', group: '城市场景', icon: 'book' },
  { key: 'speed_traps', label: '滨江测速门', group: '榜单竞技', icon: 'gauge' },
  { key: 'o2o_coupons', label: '商户展示、领券与广告', group: 'O2O 商业', icon: 'ticket' },
]);

export const VEHICLE_CATALOG = Object.freeze([
  { id: 'ninebot', name: '九号猎户座 · 潮改电驴' },
  { id: 'supercub', name: '本田 Super Cub 110' },
  { id: 'vespa', name: 'Vespa Primavera 150' },
  { id: 'nightvan', name: '五菱之光 · 夜宵车' },
  { id: 'flowertruck', name: '五菱荣光小卡 · 花铺' },
  { id: 'e100', name: '宝骏 E100' },
  { id: 'miniev', name: '五菱宏光 MINIEV' },
  { id: 'yepcamp', name: '宝骏悦也 · 露营版' },
  { id: 'citymoto', name: '本田 City + Motocompo' },
  { id: 'cb400', name: '本田 CB400 Super Four' },
  { id: 'fatboy', name: '哈雷 Fat Boy 肥仔' },
  { id: 'silvershuttle', name: '柳江银梭 · 跑车' },
  { id: 'ae86', name: 'Sprinter Trueno AE86' },
  { id: 'rx7', name: '马自达 RX-7 FD3S' },
  { id: 'r34', name: '日产 GT-R R34' },
  { id: 'ninjah2', name: '川崎 Ninja H2' },
  { id: 'kaneda', name: '龙城赤影 · 赛博重机' },
  { id: 'nvision74', name: '现代 N Vision 74' },
  { id: 'countach', name: '兰博基尼 Countach' },
]);

export const WEATHER_OPTIONS = Object.freeze([
  { id: 'clear', label: '晴朗', desc: '暖金晴光', icon: 'weather_clear' },
  { id: 'cloudy', label: '多云', desc: '柔光漫射', icon: 'weather_cloudy' },
  { id: 'morning_mist', label: '柳江晨雾', desc: '江面轻岚', icon: 'weather_mist' },
  { id: 'light_rain', label: '小雨', desc: '细雨微澜', icon: 'weather_rain' },
  { id: 'heavy_rain', label: '阵雨', desc: '骤雨倾盆', icon: 'weather_storm' },
  { id: 'rainbow', label: '雨后彩虹', desc: '天晴霓虹', icon: 'weather_rainbow' },
  { id: 'light_snow', label: '小雪', desc: '轻雪漫江', icon: 'weather_flake' },
  { id: 'heavy_snow', label: '大雪', desc: '江岸积雪', icon: 'weather_snow' },
  { id: 'snowstorm', label: '风雪', desc: '阵风卷雪', icon: 'weather_squall' },
]);

export const PULSE_PRESETS = Object.freeze([
  { id: 'fengqing_night', name: '风情港音乐喷泉与夜市黄金时刻', area: '风情港', mult: 1.6, cats: ['stall', 'ringtoss', 'riverrush'], x: -460, y: -2.2, z: 444 },
  { id: 'wenhui_fish_tide', name: '文惠桥底柳江鱼王潮', area: '文惠桥北', mult: 1.5, cats: ['fishing'], x: 132, y: -2.2, z: 335 },
  { id: 'bridge_speed_run', name: '九桥车友夜跑测速集结', area: '文惠大桥', mult: 1.5, cats: ['speedtrap', 'drift'], x: 118, y: 2.0, z: 302 },
  { id: 'yaobu_photo_hour', name: '窑埠古镇实景大片黄金光', area: '窑埠古镇', mult: 1.6, cats: ['stall', 'explore'], x: 1062, y: -2.2, z: -326 },
]);

export const ECONOMY_CATEGORIES = Object.freeze([
  { key: 'stall', label: '摆摊经营' },
  { key: 'fishing', label: '柳江垂钓' },
  { key: 'ringtoss', label: '电玩城套圈' },
  { key: 'riverrush', label: '柳江冲冲冲' },
  { key: 'speedtrap', label: '测速门冲榜' },
  { key: 'drift', label: '漂移特技' },
  { key: 'explore', label: '城市探索' },
  { key: 'boardgames', label: '街头桌游' },
]);

export const LEADERBOARD_BOARDS = Object.freeze([
  { id: 'river_rush', label: '柳江冲冲冲 (最短用时)', unit: 's', asc: true },
  { id: 'speed_trap', label: '滨江测速门 (最高时速)', unit: 'km/h', hasSubKey: true },
  { id: 'fishing_weight', label: '垂钓巨物榜 (最重单鱼)', unit: 'kg' },
  { id: 'fishing_count', label: '垂钓达人榜 (总渔获)', unit: '条' },
  { id: 'basketball', label: '电玩城投篮榜 (最高分)', unit: '分' },
  { id: 'busking', label: '街头演艺榜 (最高打赏)', unit: '币' },
  { id: 'net_worth', label: '柳州身价榜 (总资产)', unit: '币' },
]);

export const SPEED_TRAP_SUBKEYS = Object.freeze([
  { id: 'dongmen-riverside', label: '东门滨江起点测速门' },
  { id: 'wenhui-bridge', label: '文惠双红拱大桥测速门' },
  { id: 'fengqing-ave', label: '风情港滨江大道测速门' },
  { id: 'wenchang-bridge', label: '文昌大桥测速门' },
  { id: 'hongguang-bridge', label: '红光大桥测速门' },
  { id: 'yaobu-embankment', label: '窑埠古镇江堤测速门' },
]);

export const AUDIT_MODULE_LABELS = Object.freeze({
  auth: '认证与账号',
  admin_users: '管理员账号',
  security: '账号与安全',
  system: '系统备份',
  errors: '前端报错',
  ops: '运维发布',
  announcements: '公告与跑马灯',
  mails: '系统邮件',
  players: '玩家 GM',
  invites: '邀请码',
  moderation: '聊天风控',
  reports: '举报工单',
  world: '世界导演',
  economy: '经济倍率',
  treasures: '限时宝箱',
  leaderboards: '排行榜治理',
  ads: '3D 广告位',
  o2o: 'O2O 商户券',
  media: '素材上传',
  map_annotations: '地图地名标注',
});

export function hasPermission(admin, perm) {
  if (!admin) return false;
  if (admin.role === 'super_admin') return true;
  const perms = Array.isArray(admin.permissions)
    ? admin.permissions
    : (ROLE_META[admin.role]?.perms || []);
  if (perms.includes('*')) return true;
  if (Array.isArray(perm)) {
    return perm.some((p) => perms.includes(p));
  }
  return perms.includes(perm);
}

// ---------- Official 20x20 Linear SVG Icon Set (Zero System Emojis) ----------
const ICON_PATHS = {
  dashboard: '<rect x="2.8" y="2.8" width="5.8" height="7.4" rx="1.4"/><rect x="11.4" y="2.8" width="5.8" height="4.4" rx="1.4"/><rect x="11.4" y="9.8" width="5.8" height="7.4" rx="1.4"/><rect x="2.8" y="12.8" width="5.8" height="4.4" rx="1.4"/>',
  map: '<path d="M2.6 5.2L7.4 3l5.2 2.2L17.4 3v11.8L12.6 17l-5.2-2.2L2.6 17V5.2Z"/><path d="M7.4 3v11.8M12.6 5.2V17"/>',
  ops: '<circle cx="10" cy="10" r="2.8"/><path d="M10 2.5v2M10 15.5v2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M2.5 10h2M15.5 10h2M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
  players: '<circle cx="7.4" cy="7" r="2.6"/><circle cx="13.8" cy="7.6" r="2"/><path d="M2.6 16.4c.5-2.8 2.4-4.2 4.8-4.2s4.3 1.4 4.8 4.2"/><path d="M12.2 12.6c.5-.2 1.1-.3 1.7-.3 1.9 0 3.2 1.1 3.6 3.5"/>',
  shield: '<path d="M10 2.6l5.8 2.4v4.4c0 3.7-2.4 6.5-5.8 7.9-3.4-1.4-5.8-4.2-5.8-7.9V5L10 2.6Z"/><path d="M7.4 10.1l1.8 1.8 3.6-3.8"/>',
  globe: '<circle cx="10" cy="10" r="7.2"/><path d="M2.8 10h14.4M10 2.8c2.2 2 3.2 4.4 3.2 7.2s-1 5.2-3.2 7.2c-2.2-2-3.2-4.4-3.2-7.2s1-5.2 3.2-7.2Z"/>',
  store: '<path d="M3.2 7.5L4.5 3.6h11l1.3 3.9"/><path d="M3 7.5h14a2.2 2.2 0 0 1-2.2 2.2 2.2 2.2 0 0 1-2.2-2.2 2.2 2.2 0 0 1-2.6 2.2 2.2 2.2 0 0 1-2.6-2.2 2.2 2.2 0 0 1-2.2 2.2A2.2 2.2 0 0 1 3 7.5Z"/><path d="M4.6 9.8v6.8h10.8V9.8"/><path d="M8.4 16.6v-3.6h3.2v3.6"/>',
  lock: '<rect x="3.8" y="9" width="12.4" height="8.2" rx="2"/><path d="M6.6 9V6.4a3.4 3.4 0 0 1 6.8 0V9"/>',
  refresh: '<path d="M16.2 9.8a6.2 6.2 0 1 1-1.6-4.2"/><path d="M16.4 3.6v3.7h-3.7"/>',
  sun: '<circle cx="10" cy="10" r="3.4"/><path d="M10 2.4v1.8M10 15.8v1.8M2.4 10h1.8M15.8 10h1.8M4.6 4.6l1.3 1.3M14.1 14.1l1.3 1.3M15.4 4.6l-1.3 1.3M5.9 14.1l-1.3 1.3"/>',
  moon: '<path d="M16.4 11.4A6.6 6.6 0 1 1 8.6 3.6a5.2 5.2 0 0 0 7.8 7.8Z"/>',
  menu: '<path d="M3.2 5.5h13.6M3.2 10h13.6M3.2 14.5h13.6"/>',
  close: '<path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6"/>',
  logout: '<path d="M8 16.5H4.8A1.8 1.8 0 0 1 3 14.7V5.3a1.8 1.8 0 0 1 1.8-1.8H8"/><path d="M12.8 13.6L16.8 10l-4-3.6"/><path d="M16.6 10H7.8"/>',
  key: '<circle cx="7" cy="12.6" r="3.2"/><path d="M9.4 10.4L16.5 3.3M13.8 6l2.2 2.2M11.6 8.2l1.8 1.8"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  trash: '<path d="M3.6 5.6h12.8M7.6 5.6V3.8a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1v1.8"/><path d="M5.4 5.6l.8 10.2a1.4 1.4 0 0 0 1.4 1.3h4.8a1.4 1.4 0 0 0 1.4-1.3l.8-10.2"/>',
  edit: '<path d="M12.6 3.6l3.8 3.8L7.2 16.6H3.4v-3.8L12.6 3.6Z"/>',
  search: '<circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2L17 17"/>',
  alert: '<path d="M10 3.1L2.6 16a1.1 1.1 0 0 0 1 1.6h12.8a1.1 1.1 0 0 0 1-1.6L10 3.1Z"/><path d="M10 8.2v3.8"/><circle cx="10" cy="14.4" r="0.8" fill="currentColor"/>',
  check: '<path d="M4.2 10.4l3.8 3.8 7.8-8"/>',
  database: '<ellipse cx="10" cy="5.2" rx="6.4" ry="2.4"/><path d="M3.6 5.2v9.6c0 1.3 2.9 2.4 6.4 2.4s6.4-1.1 6.4-2.4V5.2"/><path d="M3.6 10c0 1.3 2.9 2.4 6.4 2.4s6.4-1.1 6.4-2.4"/>',
  upload: '<path d="M3.4 13.4v2a1.6 1.6 0 0 0 1.6 1.6h10a1.6 1.6 0 0 0 1.6-1.6v-2"/><path d="M13.4 7L10 3.4 6.6 7"/><path d="M10 3.6v9"/>',
  send: '<path d="M17 3.2L9.4 10.8"/><path d="M17 3.2l-4.5 13.6-3.1-5.8-5.8-3.1L17 3.2Z"/>',
  activity: '<path d="M2.4 10.2h3.4l2.2-5.4 3.6 10.4 2.2-5h3.8"/>',
  trophy: '<path d="M6 3.5h8v4.8a4 4 0 0 1-8 0V3.5Z"/><path d="M6 5.2H3.4a1.9 1.9 0 0 0 1.9 3.2H6M14 5.2h2.6a1.9 1.9 0 0 1-1.9 3.2H14"/><path d="M10 12.3v3.6M6.8 16.5h6.4"/>',
  crown: '<path d="M3 14.5L4.4 6.5l3.7 3.2L10 4.8l1.9 4.9 3.7-3.2 1.4 8H3Z"/><path d="M4.2 16.8h11.6"/>',
  ticket: '<path d="M3 6.2A1.7 1.7 0 0 1 4.7 4.5h10.6A1.7 1.7 0 0 1 17 6.2v2.1a1.7 1.7 0 0 0 0 3.4v2.1a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 13.8v-2.1a1.7 1.7 0 0 0 0-3.4V6.2z"/><path d="M12.2 5v10" stroke-dasharray="2 2"/>',
  broadcast: '<circle cx="10" cy="10" r="1.6" fill="currentColor"/><path d="M6.8 13.2a4.5 4.5 0 0 1 0-6.4M13.2 6.8a4.5 4.5 0 0 1 0 6.4"/><path d="M4.2 15.8a8.2 8.2 0 0 1 0-11.6M15.8 4.2a8.2 8.2 0 0 1 0 11.6"/>',
  coin: '<circle cx="10" cy="10" r="7"/><path d="M7.6 6.8L10 9.6l2.4-2.8M7.4 10.6h5.2M7.4 13h5.2M10 9.6v4.8"/>',
  spark: '<path d="M10 2.6l1.7 4.7 4.7 1.7-4.7 1.7L10 15.4l-1.7-4.7-4.7-1.7 4.7-1.7L10 2.6Z"/>',
  fish: '<path d="M4.4 10c2-3.2 5-4.4 8.2-4.1 1.9.2 3.5 1.5 4.4 4.1-.9 2.6-2.5 3.9-4.4 4.1-3.2.3-6.2-.9-8.2-4.1Z"/><path d="M4.4 10L2.2 7.3v5.4L4.4 10Z"/><circle cx="13.4" cy="9.2" r="0.8" fill="currentColor"/>',
  target: '<circle cx="10" cy="10" r="6.8"/><circle cx="10" cy="10" r="3.6"/><circle cx="10" cy="10" r="1.1" fill="currentColor"/>',
  dice: '<rect x="3.4" y="3.4" width="13.2" height="13.2" rx="2.6"/><circle cx="7.2" cy="7.2" r="0.9" fill="currentColor"/><circle cx="12.8" cy="7.2" r="0.9" fill="currentColor"/><circle cx="10" cy="10" r="0.9" fill="currentColor"/><circle cx="7.2" cy="12.8" r="0.9" fill="currentColor"/><circle cx="12.8" cy="12.8" r="0.9" fill="currentColor"/>',
  waves: '<path d="M2.6 7.4c1.6-1.4 3.2-1.4 4.9 0s3.2 1.4 4.9 0 3.2-1.4 5 0"/><path d="M2.6 11.4c1.6-1.4 3.2-1.4 4.9 0s3.2 1.4 4.9 0 3.2-1.4 5 0"/><path d="M2.6 15.2c1.6-1.3 3.2-1.3 4.9 0s3.2 1.3 4.9 0 3.2-1.3 5 0"/>',
  compass: '<circle cx="10" cy="10" r="7.2"/><polygon points="13.2 6.8 11.2 11.2 6.8 13.2 8.8 8.8 13.2 6.8"/>',
  chat: '<path d="M3.6 5.2A1.8 1.8 0 0 1 5.4 3.4h9.2a1.8 1.8 0 0 1 1.8 1.8v6.8a1.8 1.8 0 0 1-1.8 1.8H8.4L4.4 17v-3.2h-.8a1.8 1.8 0 0 1 0-3.6V5.2Z"/>',
  bag: '<path d="M4.2 7.2h11.6l-.9 9.4H5.1l-.9-9.4Z"/><path d="M7.2 7.2V5.8a2.8 2.8 0 0 1 5.6 0v1.4"/>',
  train: '<rect x="4.6" y="3.2" width="10.8" height="10.6" rx="2.4"/><path d="M4.6 9.6h10.8M7.6 13.8L6 16.8M12.4 13.8l1.6 3M7.4 11.6h.2M12.4 11.6h.2"/>',
  book: '<path d="M3.4 4.4h5a2.2 2.2 0 0 1 1.6.7 2.2 2.2 0 0 1 1.6-.7h5v11.4h-5a2.2 2.2 0 0 0-1.6.7 2.2 2.2 0 0 0-1.6-.7h-5V4.4Z"/><path d="M10 5.1v11.4"/>',
  gauge: '<path d="M3.4 14.4a7 7 0 1 1 13.2 0"/><path d="M10 12.8l3.5-4.3"/><circle cx="10" cy="13.2" r="1.2" fill="currentColor"/><path d="M5.4 16h9.2"/>',
  clock: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4.2l2.8 1.6"/>',
  mail: '<rect x="2.8" y="4.6" width="14.4" height="10.8" rx="1.8"/><path d="M3.4 5.4l6.6 5.2 6.6-5.2"/>',
  car: '<path d="M3.2 11.8l1.4-4.2A1.8 1.8 0 0 1 6.3 6.4h7.4a1.8 1.8 0 0 1 1.7 1.2l1.4 4.2"/><rect x="2.6" y="11.2" width="14.8" height="3.8" rx="1.2"/><circle cx="5.8" cy="15.2" r="1.4"/><circle cx="14.2" cy="15.2" r="1.4"/>',
  copy: '<rect x="7" y="7" width="9.5" height="9.5" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/>',
  // Weather icons
  weather_clear: '<circle cx="10" cy="10" r="3.6"/><path d="M10 2.4v1.8M10 15.8v1.8M2.4 10h1.8M15.8 10h1.8M4.6 4.6l1.3 1.3M14.1 14.1l1.3 1.3M15.4 4.6l-1.3 1.3M5.9 14.1l-1.3 1.3"/>',
  weather_cloudy: '<path d="M6.4 15h8.2a2.8 2.8 0 0 0 .4-5.5A4.2 4.2 0 0 0 7 8.4a3.4 3.4 0 0 0-.6 6.6Z"/>',
  weather_mist: '<path d="M3 7.2h12M4.8 10.4h12.2M3.2 13.6h10.8M6 16.4h8"/>',
  weather_rain: '<path d="M5.8 11.6h8.6a2.6 2.6 0 0 0 .4-5.1A4 4 0 0 0 7.2 5.6a3.1 3.1 0 0 0-1.4 6Z"/><path d="M6.8 14.2l-1 2.4M10.4 14.2l-1 2.4M14 14.2l-1 2.4"/>',
  weather_storm: '<path d="M5.4 11h9a2.5 2.5 0 0 0 .4-4.9A3.9 3.9 0 0 0 7.4 5.2a3 3 0 0 0-2 5.8Z"/><path d="M10.6 11l-2.2 3.2h2.4l-1.6 3.2"/><path d="M5.8 14.2l-.8 2.2M14.8 14.2l-.8 2.2"/>',
  weather_flake: '<path d="M10 2v16M3.1 6l13.8 8M3.1 14l13.8-8M7.6 4.1 10 6.4l2.4-2.3M7.6 15.9l2.4-2.3 2.4 2.3M3.4 9l3.2-.8L6 5m10.6 6-3.2.8.6 3.2M3.4 11l3.2.8L6 15m10.6-6-3.2-.8L14 5"/>',
  weather_snow: '<path d="M5.6 10.3h8.8a2.5 2.5 0 0 0 .4-5 4 4 0 0 0-7.6-.8 3.1 3.1 0 0 0-1.6 5.8ZM5.5 13v3.8M3.8 14l3.4 1.8m0-1.8-3.4 1.8M14.5 13v3.8m-1.7-2.8 3.4 1.8m0-1.8-3.4 1.8M10 17.4v.1M10 12.8v.1"/>',
  weather_squall: '<path d="M2 8h11a2.6 2.6 0 1 0-2.5-3.3M6.5 11h9a2.4 2.4 0 1 1-2.3 3.1M3.5 5h3M6.8 13v5M4.6 14.2l4.4 2.6m0-2.6-4.4 2.6"/>',
  weather_rainbow: '<path d="M3 14.4a7 7 0 0 1 14 0"/><path d="M5.6 14.4a4.4 4.4 0 0 1 8.8 0"/><path d="M8.2 14.4a1.8 1.8 0 0 1 3.6 0"/>',
};

export function icon(name, cls = '') {
  const path = ICON_PATHS[name] || ICON_PATHS.activity;
  const size = cls.includes('icon-xl') ? 24 : cls.includes('icon-lg') ? 20 : cls.includes('icon-sm') ? 15 : 17;
  return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

// ---------- Escaping & Formatters ----------
export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtNum(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('zh-CN');
}

export function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function fmtTime(tsMs, { short = false } = {}) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, '0');
  const y = d.getFullYear();
  const m = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hh = pad(d.getHours());
  const mm = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  return short ? `${m}-${day} ${hh}:${mm}` : `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

export function fmtDurationSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${m}分 ${s % 60}秒`;
}

export function toDatetimeLocalValue(tsMs) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(val) {
  if (!val || typeof val !== 'string') return 0;
  const ts = Date.parse(val);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

export function roleBadge(role) {
  const meta = ROLE_META[role] || { label: role || '未知', badge: 'pill-neutral' };
  return `<span class="pill ${meta.badge}">${esc(meta.label)}</span>`;
}

export function citizenKbd(residentNo) {
  const txt = String(residentNo || '').trim();
  if (!txt) return `<span class="lz-kbd light">桂B·—</span>`;
  return `<span class="lz-kbd">${esc(txt)}</span>`;
}

export function coinPill(coins, infinite = false) {
  if (infinite) {
    return `<span class="coin-pill">¥∞</span>`;
  }
  return `<span class="coin-pill">¥${fmtNum(coins)}</span>`;
}

// ---------- Toast Manager ----------
let toastRoot = null;
function ensureToastRoot() {
  if (!toastRoot || !document.body.contains(toastRoot)) {
    toastRoot = document.createElement('div');
    toastRoot.className = 'toast-stack';
    document.body.appendChild(toastRoot);
  }
  return toastRoot;
}

export function toast(message, type = 'info', durationMs = 3400) {
  const root = ensureToastRoot();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ic = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'spark';
  el.innerHTML = `${icon(ic, 'icon-sm')}<span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.18s ease';
    setTimeout(() => el.remove(), 200);
  }, durationMs);
}

// ---------- Modal & Drawer ----------
export function openModal({ title, bodyHtml, footerHtml = '', wide = false, hazard = false, closeOnBackdrop = true, onMount = null }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box ${wide ? 'wide' : ''} ${hazard ? 'modal-hazard' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3 class="card-title">${hazard ? icon('alert') : ''}${esc(title)}</h3>
        <button type="button" class="lz-close" data-modal-close aria-label="关闭">${icon('close', 'icon-sm')}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
    </div>
  `;

  function close() {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  }
  function onKey(e) {
    if (e.key === 'Escape' && closeOnBackdrop) close();
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && closeOnBackdrop) close();
    if (e.target.closest('[data-modal-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);

  const apiObj = { el: overlay, close };
  if (typeof onMount === 'function') onMount(apiObj);
  return apiObj;
}

export function openDrawer({ title, subtitle = '', bodyHtml, footerHtml = '', onMount = null, onClose = null }) {
  document.querySelectorAll('.drawer-overlay').forEach((el) => el.remove());
  const overlay = document.createElement('div');
  overlay.className = 'drawer-overlay';
  overlay.innerHTML = `
    <div class="drawer-panel" role="dialog" aria-modal="true">
      <div class="drawer-head">
        <div>
          <h3 class="card-title">${esc(title)}</h3>
          ${subtitle ? `<p class="card-subtitle">${esc(subtitle)}</p>` : ''}
        </div>
        <button type="button" class="lz-close" data-drawer-close aria-label="关闭">${icon('close', 'icon-sm')}</button>
      </div>
      <div class="drawer-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="drawer-foot">${footerHtml}</div>` : ''}
    </div>
  `;

  function close() {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    onClose?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-drawer-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);

  const apiObj = { el: overlay, close };
  if (typeof onMount === 'function') onMount(apiObj);
  return apiObj;
}

export function confirmDialog({ title = '确认操作', message = '确定要执行此操作吗？', danger = false, confirmLabel = '确认' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const m = openModal({
      title,
      hazard: danger,
      bodyHtml: `<p style="margin:0;color:var(--adm-text-secondary);font-weight:700;">${esc(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn btn-ghost" data-cancel>取消</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(confirmLabel)}</button>
      `,
      onMount: ({ el, close }) => {
        el.querySelector('[data-cancel]')?.addEventListener('click', () => { close(); finish(false); });
        el.querySelector('[data-ok]')?.addEventListener('click', () => { close(); finish(true); });
        el.querySelector('[data-modal-close]')?.addEventListener('click', () => finish(false));
      },
    });
    m.el.addEventListener('click', (e) => { if (e.target === m.el) finish(false); });
  });
}

/**
 * High-Risk Confirmation Modal with Coral Comic Hazard Header.
 * Accepts either CONFIRM phrase OR current admin password.
 */
export function showHighRiskConfirmModal({
  title = '高危操作二次确认',
  description = '此操作将直接影响线上玩家或服务器状态，请务必核对参数。',
  dangerText = '',
  confirmLabel = '验证并执行',
  requiredPhrase = 'CONFIRM',
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const bodyHtml = `
      <div class="danger-callout">
        <strong>${icon('alert', 'icon-sm')} 高危操作拦截：</strong>${esc(description)}
        ${dangerText ? `<div style="margin-top:6px;font-weight:900;">${esc(dangerText)}</div>` : ''}
      </div>
      <div class="stack-sm">
        <div class="row">
          <button type="button" class="btn btn-sm btn-primary" data-mode="phrase">输入确认口令 (${esc(requiredPhrase)})</button>
          <button type="button" class="btn btn-sm btn-ghost" data-mode="password">输入当前管理员密码</button>
        </div>
        <div class="field" data-box="phrase">
          <label class="field-label">请输入 <span class="lz-kbd">${esc(requiredPhrase)}</span> 以确认</label>
          <input type="text" class="input mono" data-input="phrase" placeholder="输入 ${esc(requiredPhrase)}" autocomplete="off" />
        </div>
        <div class="field" data-box="password" style="display:none;">
          <label class="field-label">当前管理员登录密码</label>
          <input type="password" class="input" data-input="password" placeholder="输入当前管理员密码" autocomplete="current-password" />
        </div>
        <div data-err style="color:var(--lz-coral-ink);font-size:12px;font-weight:800;display:none;"></div>
      </div>
    `;

    const m = openModal({
      title,
      hazard: true,
      bodyHtml,
      footerHtml: `
        <button type="button" class="btn btn-ghost" data-cancel>取消</button>
        <button type="button" class="btn btn-danger" data-submit>${icon('shield', 'icon-sm')} ${esc(confirmLabel)}</button>
      `,
      onMount: ({ el, close }) => {
        let mode = 'phrase';
        const phraseBtn = el.querySelector('[data-mode="phrase"]');
        const pwBtn = el.querySelector('[data-mode="password"]');
        const phraseBox = el.querySelector('[data-box="phrase"]');
        const pwBox = el.querySelector('[data-box="password"]');
        const phraseInput = el.querySelector('[data-input="phrase"]');
        const pwInput = el.querySelector('[data-input="password"]');
        const errEl = el.querySelector('[data-err]');

        const setMode = (next) => {
          mode = next;
          phraseBtn.classList.toggle('btn-primary', mode === 'phrase');
          phraseBtn.classList.toggle('btn-ghost', mode !== 'phrase');
          pwBtn.classList.toggle('btn-primary', mode === 'password');
          pwBtn.classList.toggle('btn-ghost', mode !== 'password');
          phraseBox.style.display = mode === 'phrase' ? '' : 'none';
          pwBox.style.display = mode === 'password' ? '' : 'none';
          errEl.style.display = 'none';
          (mode === 'phrase' ? phraseInput : pwInput).focus();
        };

        phraseBtn.addEventListener('click', () => setMode('phrase'));
        pwBtn.addEventListener('click', () => setMode('password'));
        setTimeout(() => phraseInput.focus(), 30);

        const submit = () => {
          if (mode === 'phrase') {
            const val = phraseInput.value.trim();
            if (val !== requiredPhrase) {
              errEl.textContent = `请准确输入 ${requiredPhrase}（区分大小写）`;
              errEl.style.display = 'block';
              return;
            }
            close();
            finish({ confirmPhrase: val });
          } else {
            const pw = pwInput.value;
            if (!pw) {
              errEl.textContent = '请输入当前管理员密码';
              errEl.style.display = 'block';
              return;
            }
            close();
            finish({ confirmPassword: pw });
          }
        };

        el.querySelector('[data-submit]').addEventListener('click', submit);
        phraseInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        pwInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        el.querySelector('[data-cancel]').addEventListener('click', () => { close(); finish(null); });
        el.querySelector('[data-modal-close]').addEventListener('click', () => finish(null));
      },
    });
    m.el.addEventListener('click', (e) => { if (e.target === m.el) finish(null); });
  });
}

/**
 * Simple Neo-Pop pagination bar builder.
 */
export function renderPagination({ total, limit, offset }) {
  const page = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return `
    <div class="pagination">
      <span>共 <strong class="tabular">${fmtNum(total)}</strong> 条 · 第 <span class="lz-kbd light">${page} / ${totalPages}</span> 页</span>
      <div class="row" style="gap:7px;">
        <button type="button" class="btn btn-sm btn-ghost" data-page-prev ${offset <= 0 ? 'disabled' : ''}>上一页</button>
        <button type="button" class="btn btn-sm btn-ghost" data-page-next ${offset + limit >= total ? 'disabled' : ''}>下一页</button>
      </div>
    </div>
  `;
}
