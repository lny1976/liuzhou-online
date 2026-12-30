import { ARCADE_MAP } from '../game/arcade/ArcadePlan.js';
import { GAME_HUD_CSS } from './GameHUDStyles.js';
import { createCouponWallet } from './CouponWallet.js';
import * as THREE from 'three';
import { drawIslandInset, islandSpot } from './IslandWayfinding.js';
import { ISLAND_FRAME } from '../map/landmarks/luobozhou-sunset-bar/IslandFrame.js';
import { cityAreaAt, onLuobozhou, mapDestinations, schoolApproach, TERMINAL_APPROACH } from '../map/CityOrientation.js';
import { createExcursionGuide, excursionMap } from './LiudongGuide.js';
import { outingAt } from '../game/OutingLabels.js';
import { GALLERY_ANCHOR } from '../map/landmarks/diwang-wuxing/BridgePavilions.js';
import { placeHotspot } from './HotspotLayout.js';
import { observeActions } from './ActionStack.js';
import { nextLeg, levelChanged, nextLevel, nextStop } from './RouteLegs.js';
import { inLiudong, liudongPlace, EXCURSION_ANCHOR, PORT_LANDING, byStop } from '../map/landmarks/liudong/LiudongPlan.js';
import { PLINTH_BOUNDS, isInsidePlinth } from '../map/MapBounds.js';
import {
  MAX_ATLAS_SCALE, atlasCaption, boundAtlasView, bridgePlaces, drawEntranceLink, entranceWalkMeters, hasAtlasRoute, waypointCaption,
  filterAtlasItems, fitAtlasItems, nearbyMapPins, wholeCityView,
} from './CityAtlas.js';
import { buildRoadNameIndex } from './AtlasRoads.js';
import { bindAtlasControls } from './CityAtlasControls.js';
import { getVehicleDef } from '../player/VehicleRegistry.js';
import { FISHING_SPOTS } from '../game/LiujiangFishingSystem.js';
import { STARTING_COINS, NET_WORTH_TIERS_V2, computeNetWorthBreakdown } from '../game/EconomyCatalog.js';
import { POOL_HALLS, getMasterPlannedVenue } from '../map/CityVenueMasterPlan.js';
import {
  buildCityBaseMapAsync,
  DEFAULT_LIUJIANG_BRIDGES,
  createMinimapRedrawThrottle,
  disposeCityBaseMap,
  drawCityFullMap,
  getCachedCityBaseMap,
  hitTestCityMap,
  preloadCityBaseMap,
  resolveSafeCityMapScale,
  SCHEME_A_MINI_PALETTE,
} from './CityMapRenderer.js';

function mountInlineLeaderboardLazy(opts) {
  let inner = null;
  let destroyed = false;
  let pendingRefresh = null;
  import('./LeaderboardModal.js')
    .then((mod) => {
      if (destroyed || typeof mod?.mountInlineLeaderboard !== 'function') return;
      inner = mod.mountInlineLeaderboard(opts);
      if (pendingRefresh && inner) {
        inner.refresh?.(pendingRefresh);
        pendingRefresh = null;
      }
    })
    .catch((err) => {
      console.warn('[GameHUD] lazy mountInlineLeaderboard failed:', err?.message || err);
    });
  return {
    refresh(arg) {
      if (destroyed) return;
      if (inner) inner.refresh?.(arg);
      else pendingRefresh = arg || { force: true };
    },
    destroy() {
      destroyed = true;
      pendingRefresh = null;
      if (inner) {
        inner.destroy?.();
        inner = null;
      }
    },
  };
}

/**
 * 网上柳州 · 游戏内界面（GameHUD）
 * Neo-Anime Editorial × 无框极简开放世界 HUD：
 *  · 云白/纯白面板 (#f4f6f9/#ffffff) + 炭黑描边 (#14181f) + 电光青柠 (#ccf73a) + 柳江翠绿 (#00b894) + 珊瑚红 (#ff4d5a)
 * - 顶部正中：区域牌 (.lz-region) + 状态脉冲条 (.lz-loc-tag) + Toast (#toast)
 * - 右上角：HUD 一键隐藏开关 (#hud-toggle)
 * - 左侧中部：3D 斜角竖排工具条 (.game-tools)：表情/地图/视角/召唤电车/拍照/时段/脱困/菜单 + FPS + 画质
 * - 左下角：无框轻文字里程与骑手状态 (.walk-info)
 * - 右下角：3D 斜角圆形罗盘小地图面板 (.mm-panel)：当前地标坐标条 + 柳州电子/指针双时钟 + 360° 刻度圆盘与青柠 N 标 + 导航条
 * - 底部正中：3D 倾角快捷键条 (.controls) + 上方骑行速度表 (#speedometer) + 动态交互提示胶囊 (#interact-tip)
 * - Esc 全屏三栏毛玻璃暂停菜单 (#game-menu，含琥珀色「返回主界面」按钮)
 * - M 全屏扫描线大地图 (.wmap，含 316px 柳州地标搜索/快速传送侧栏)
 */

const ICON = {
  target: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="5.2"/><path d="M10 2.2v2.4M10 15.4v2.4M2.2 10h2.4M15.4 10h2.4"/><circle cx="10" cy="10" r="1.4" fill="currentColor"/></svg>`,
  eye: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 10s2.9-4.8 7.8-4.8S17.8 10 17.8 10s-2.9 4.8-7.8 4.8S2.2 10 2.2 10z"/><circle cx="10" cy="10" r="2.3"/></svg>`,
  eyeOff: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l14 14"/><path d="M8.4 8.4a2.3 2.3 0 0 0 3.2 3.2"/><path d="M5.4 6.2A8.8 8.8 0 0 0 2.2 10s2.9 4.8 7.8 4.8c1.4 0 2.7-.4 3.8-1M8.2 5.3A7.8 7.8 0 0 1 10 5.2c4.9 0 7.8 4.8 7.8 4.8a10 10 0 0 1-2.1 2.5"/></svg>`,
  emote: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><path d="M7.3 11.7a3.3 3.3 0 0 0 5.4 0"/><circle cx="7.6" cy="8.4" r="0.8" fill="currentColor"/><circle cx="12.4" cy="8.4" r="0.8" fill="currentColor"/></svg>`,
  map: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.2l4.7-1.7 4.6 1.7L17 3.5v11.3l-4.7 1.7-4.6-1.7L3 16.5V5.2z"/><path d="M7.7 3.5v11.3M12.3 5.2v11.3"/></svg>`,
  bike: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.2" cy="14.2" r="2.6"/><circle cx="14.8" cy="14.2" r="2.6"/><path d="M7.8 14.2h3.4l2.1-5.4h1.7M11.6 5.6h2.2l1 3.2M6.8 9.2h3.6"/></svg>`,
  car: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.6" cy="14.2" r="2.1"/><circle cx="14.6" cy="14.2" r="2.1"/><path d="M7.7 14.2h4.8M16.7 14.2H18v-2.4l-2.1-1.3-2.5-3.1H7.4l-2.6 2.8-2.4.8v3.2h1.1"/><path d="M7.8 10.4h5.6M3.2 11.4h1.6"/></svg>`,
  garage: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.4L10 3.2l7.5 5.2v8.2h-2.1v-5.6H4.6v5.6H2.5V8.4z"/><path d="M6.4 13.6h7.2l-.7-1.9H7.1l-.7 1.9zM6.4 13.6v2.2M13.6 13.6v2.2M6.4 15h7.2"/></svg>`,
  lamp: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M9.6 5.4a4.6 4.6 0 0 0 0 9.2h1.2V5.4H9.6z"/><path d="M13.6 6.8l3.2-1.1M13.8 10h3.6M13.6 13.2l3.2 1.1"/></svg>`,
  hazard: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2L2.8 16h14.4L10 3.2z"/><path d="M10 7.7L6.5 13.8h7L10 7.7z"/></svg>`,
  seat: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 4.4l1.2 8.2h6.8l1.2 3.2"/><path d="M7.6 12.6H5.8M9.2 15.8h4.8"/><circle cx="10.8" cy="6.2" r="1.6"/></svg>`,
  photo: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 7.2A1.8 1.8 0 0 1 5 5.4h1.7l1.1-1.6h4.4l1.1 1.6H15a1.8 1.8 0 0 1 1.8 1.8v7.4A1.8 1.8 0 0 1 15 16.4H5a1.8 1.8 0 0 1-1.8-1.8V7.2z"/><circle cx="10" cy="10.8" r="2.8"/></svg>`,
  sun: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="3.4"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4"/></svg>`,
  sunset: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6.2 12.6a3.8 3.8 0 0 1 7.6 0"/><path d="M2.6 13h14.8M4.8 15.8h10.4M10 4.2v2.2M4.8 7.2l1.4 1.4M15.2 7.2l-1.4 1.4"/></svg>`,
  moon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 11.7A5.8 5.8 0 0 1 8.3 4.5a6 6 0 1 0 7.2 7.2z"/></svg>`,
  unstuck: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M16.2 10a6.2 6.2 0 1 1-1.8-4.4"/><path d="M16.4 3.8v3.1h-3.1"/></svg>`,
  menu: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.8 6h12.4M3.8 10h12.4M3.8 14h8.6"/></svg>`,
  close: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/></svg>`,
  plus: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M10 4.5v11M4.5 10h11"/></svg>`,
  minus: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4.5 10h11"/></svg>`,
  locate: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="3.2"/><path d="M10 2.8v2.6M10 14.6v2.6M2.8 10h2.6M14.6 10h2.6"/></svg>`,
  search: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="9" cy="9" r="5.6"/><path d="M13.2 13.2L17 17"/></svg>`,
  volOn: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8h3l4.2-3.5v11L6.5 12h-3a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><path d="M13.6 7.4a3.8 3.8 0 0 1 0 5.2M15.8 5.2a6.8 6.8 0 0 1 0 9.6"/></svg>`,
  volMute: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8h3l4.2-3.5v11L6.5 12h-3a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><path d="M13.4 7.6l4.2 4.8M17.6 7.6l-4.2 4.8"/></svg>`,
  sliders: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 6h12M4 10h12M4 14h12"/><circle cx="7.5" cy="6" r="1.4" fill="currentColor"/><circle cx="13" cy="10" r="1.4" fill="currentColor"/><circle cx="9" cy="14" r="1.4" fill="currentColor"/></svg>`,
  cloud: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 14.8h8.2a3.2 3.2 0 0 0 .4-6.38A4.8 4.8 0 0 0 5.4 7.6a3.6 3.6 0 0 0 .8 7.2z"/></svg>`,
  mission: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 2.8L4.8 11h4.6L8.8 17.2 15.2 9h-4.6L11 2.8z"/></svg>`,
  shop: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 7.2h11.6l-.9 9.2a1.4 1.4 0 0 1-1.4 1.2H6.5a1.4 1.4 0 0 1-1.4-1.2l-.9-9.2z"/><path d="M7.2 7.2V5.6a2.8 2.8 0 0 1 5.6 0v1.6"/></svg>`,
  monorail: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 12.6h13.6v-3a3.6 3.6 0 0 0-3.6-3.6H6.8a3.6 3.6 0 0 0-3.6 3.6v3z"/><path d="M5.6 9.6h8.8M2.2 15.2h15.6M6.8 12.6v2.6M13.2 12.6v2.6"/></svg>`,
  airship: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M2.4 9.1c0-2.5 3.2-4.4 7.6-4.4s7.6 1.9 7.6 4.4c0 2.3-2.6 4-6.1 4.3l-1.3 2.5H7l-.6-2.8C4.1 12.9 2.4 11.2 2.4 9.1z"/><path d="M5.2 9.1h9.6M7.6 14.2h4.8"/></svg>`,
  megaphone: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.2h2.8l7.6-3.8v11.2L6 11.8H3.2a1 1 0 0 1-1-1V9.2a1 1 0 0 1 1-1z"/><path d="M5.4 11.8l1.2 4.1a.9.9 0 0 0 .86.65h1.1"/><path d="M16 7.5a3.6 3.6 0 0 1 0 5"/></svg>`,
  school: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.2L10 4.2l7.8 4-7.8 4-7.8-4z"/><path d="M5.4 9.8v4.3c0 1.2 2.1 2.2 4.6 2.2s4.6-1 4.6-2.2V9.8"/><path d="M17.2 8.5v4.5"/></svg>`,
  bell: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2a4.6 4.6 0 0 0-4.6 4.6v2.8L3.8 13v1h12.4v-1l-1.6-2.4V7.8A4.6 4.6 0 0 0 10 3.2z"/><path d="M8.3 15.8a1.9 1.9 0 0 0 3.4 0"/></svg>`,
  chalk: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.6" y="4" width="14.8" height="10.2" rx="1.6"/><path d="M2.6 14.2h14.8M5.8 8.2h5.2M5.8 10.8h8.2M13.6 14.2l1.6 2.4M6.4 14.2l-1.6 2.4"/></svg>`,
  otherworld: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M14.4 12.2a5.5 5.5 0 0 1-6.6-6.6 5.8 5.8 0 1 0 6.6 6.6z"/><path d="M14.5 3.2l.65 1.85 1.85.65-1.85.65-.65 1.85-.65-1.85-1.85-.65 1.85-.65.65-1.85z" fill="currentColor" stroke="none"/></svg>`,
  stamp: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><path d="M6.8 10.2l2.2 2.2 4.4-4.6"/></svg>`,
  navArrow: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 9.4l13.6-5.8-5.8 13.6-1.9-5.9-5.9-1.9z"/></svg>`,
  tpBolt: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.6L4.6 11h4.8l-1 6.4L15.4 9h-4.8l.6-6.4z"/></svg>`,
  pulse: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 2.5L4.6 10.6h4.7L8.6 17.5 15.4 9.4h-4.7L11 2.5z"/></svg>`,
  stall: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5L4.4 4h11.2L17 8.5"/><path d="M3 8.5a2.3 2.3 0 0 0 4.6 0 2.3 2.3 0 0 0 4.8 0 2.3 2.3 0 0 0 4.6 0"/><path d="M4.5 10.6V16.5h11v-5.9M8 16.5v-3.8h4v3.8"/></svg>`,
  wealth: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6l6.4 4.2-6.4 10.6L3.6 6.8 10 2.6z"/><path d="M3.6 6.8h12.8M7.4 6.8L10 17.4l2.6-10.6"/></svg>`,
  compass: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><polygon points="12.9,7.1 11.1,11.1 7.1,12.9 8.9,8.9" fill="currentColor" stroke="none"/></svg>`,
  trophy: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 3.2h7.6v4.6a3.8 3.8 0 0 1-7.6 0V3.2z"/><path d="M6.2 4.8H3.8v1.5a2.4 2.4 0 0 0 2.4 2.4"/><path d="M13.8 4.8h2.4v1.5a2.4 2.4 0 0 1-2.4 2.4"/><path d="M10 11.6v2.8M7 16.8h6l-.9-2.4H7.9L7 16.8z"/></svg>`,
  mail: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2.6" y="4.5" width="14.8" height="11" rx="2"/><path d="M3.2 5.4l6.8 5.2 6.8-5.2"/></svg>`,
  friends: `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.6" cy="7.2" r="2.8"/><path d="M2.6 15.8a5 5 0 0 1 10 0"/><circle cx="14.2" cy="8.2" r="2.1"/><path d="M13.6 12.2a3.8 3.6 0 0 1 3.8 3.6"/></svg>`,
  flag: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3.4v13.2"/><path d="M4.5 4.2h10.2l-1.9 3.6 1.9 3.6H4.5"/></svg>`,
  spectacle: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.5v3.2M10 14.3v3.2M2.5 10h3.2M14.3 10h3.2M4.8 4.8l2.2 2.2M13 13l2.2 2.2M15.2 4.8L13 7M7 13l-2.2 2.2"/><circle cx="10" cy="10" r="2.1" fill="currentColor" stroke="none"/></svg>`,
  fashion: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.8 3.6L10 5.4l3.2-1.8 3.4 2.4-1.8 3.2-1.8-.9v8.1H7V8.3l-1.8.9L3.4 6l3.4-2.4z"/></svg>`,
  estate: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 16.8V7.2l6.8-4 6.8 4v9.6"/><path d="M2 16.8h16M7.2 10h1.8M11 10h1.8M7.2 13h1.8M11 13h1.8"/></svg>`,
  boat: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12.2l1.8 3h10.4l1.8-3-7-2.2-7 2.2z"/><path d="M6.2 10.9V6.8h5.6l2 2.9"/><path d="M2.5 16.8c1.5.9 3 .9 4.5 0 1.5.9 3 .9 4.5 0 1.5.9 3 .9 4.5 0 1.5.9 3 .9 4.5 0"/></svg>`,
  shopfront: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.2L4.5 4h11L17 8.2"/><path d="M3 8.2a2.3 2.3 0 0 0 4.6 0 2.3 2.3 0 0 0 4.8 0 2.3 2.3 0 0 0 4.6 0"/><path d="M4.6 10.4v6.2h10.8v-6.2M8.2 16.6v-3.8h3.6v3.8"/></svg>`,
  drone: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="7.5" y="7.8" width="5" height="4.4" rx="1.2"/><path d="M7.5 8.5L4.5 5.8M12.5 8.5l3-2.7M7.5 11.5l-3 2.7M12.5 11.5l3 2.7"/><circle cx="4.2" cy="5.5" r="1.8"/><circle cx="15.8" cy="5.5" r="1.8"/><circle cx="4.2" cy="14.5" r="1.8"/><circle cx="15.8" cy="14.5" r="1.8"/></svg>`,
  fullscreen: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5V3.5h4M16.5 7.5V3.5h-4M3.5 12.5v4h4M16.5 12.5v4h-4"/></svg>`,
  fullscreenExit: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 3.5v4h-4M12.5 3.5v4h4M7.5 16.5v-4h-4M12.5 16.5v-4h4"/></svg>`,
};

const ROAD_STYLE = SCHEME_A_MINI_PALETTE.roads;
const ROAD_ORDER = ['footway', 'service', 'residential', 'secondary', 'primary', 'motorway'];

function buildMapCanvas(geo, S) {
  const B = PLINTH_BOUNDS;
  const safeS = resolveSafeCityMapScale(B, S);
  S = safeS;
  const W = Math.max(1, Math.min(4096, Math.ceil((B.maxX - B.minX) * S)));
  const H = Math.max(1, Math.min(4096, Math.ceil((B.maxZ - B.minZ) * S)));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const X = (x) => (x - B.minX) * S;
  const Z = (z) => (z - B.minZ) * S;
  const ringPath = (ring) => {
    for (let i = 0; i < ring.length; i++) {
      const [x, z] = ring[i];
      if (i === 0) g.moveTo(X(x), Z(z));
      else g.lineTo(X(x), Z(z));
    }
    g.closePath();
  };
  g.fillStyle = SCHEME_A_MINI_PALETTE.ground;
  g.fillRect(0, 0, W, H);
  g.fillStyle = SCHEME_A_MINI_PALETTE.parkBase;
  for (const p of geo.parks || []) {
    g.beginPath();
    for (const r of p.rings || []) ringPath(r);
    g.fill('evenodd');
  }
  g.fillStyle = SCHEME_A_MINI_PALETTE.waterFill;
  for (const w of geo.waters || []) {
    g.beginPath();
    for (const r of w.rings || []) ringPath(r);
    g.fill('evenodd');
  }
  g.fillStyle = SCHEME_A_MINI_PALETTE.buildingFill;
  const bldgs = geo.buildings || [];
  const MINI_BLDG_CHUNK = 350;
  for (let start = 0; start < bldgs.length; start += MINI_BLDG_CHUNK) {
    const end = Math.min(bldgs.length, start + MINI_BLDG_CHUNK);
    g.beginPath();
    for (let i = start; i < end; i++) {
      const b = bldgs[i];
      if (b && b.ring) ringPath(b.ring);
    }
    g.fill();
  }
  const roads = geo.roads || [];
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const pass of ['casing', 'fill']) {
    for (const kind of ROAD_ORDER) {
      const st = ROAD_STYLE[kind];
      if (pass === 'casing' && !st.casing) continue;
      g.strokeStyle = pass === 'casing' ? st.casing : st.fill;
      g.setLineDash(pass === 'fill' && st.dash ? [3, 3] : []);
      for (const r of roads) {
        if ((r.kind || 'residential') !== kind || !r.path || r.path.length < 2) continue;
        const w = Math.max(st.min, (r.width || 6) * S);
        g.lineWidth = pass === 'casing' ? w + 1.6 : w;
        g.beginPath();
        r.path.forEach(([x, z], i) => (i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z))));
        g.stroke();
      }
    }
  }
  g.setLineDash([]);
  return { canvas: c, S, X, Z };
}

function buildCompassRingSVG() {
  let ticks = '';
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const major = i % 9 === 0;
    const r0 = major ? 91.5 : 94;
    const r1 = 98.5;
    const x1 = (100 + Math.sin(a) * r0).toFixed(1);
    const y1 = (100 - Math.cos(a) * r0).toFixed(1);
    const x2 = (100 + Math.sin(a) * r1).toFixed(1);
    const y2 = (100 - Math.cos(a) * r1).toFixed(1);
    ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${major ? 'rgba(217,239,151,0.82)' : 'rgba(255,255,255,0.24)'}" stroke-width="${major ? 1.5 : 1}"/>`;
  }
  return `<svg class="mm-ring-svg" viewBox="0 0 200 200">
    <circle cx="100" cy="100" r="98.5" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>
    <circle cx="100" cy="100" r="91" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>
    ${ticks}
  </svg>`;
}

const TOD_START = { day: 10 * 60, sunset: 18 * 60 + 20, night: 21 * 60 + 40 };
const TOD_LABEL = { day: '晴昼', sunset: '日落', night: '夜景' };
const TOD_ICON = { day: ICON.sun, sunset: ICON.sunset, night: ICON.moon };
const WEATHER_LABEL_MAP = {
  clear: '晴朗',
  cloudy: '多云',
  morning_mist: '柳江晨雾',
  light_rain: '小雨',
  heavy_rain: '阵雨',
  rainbow: '雨后彩虹',
  light_snow: '小雪',
  heavy_snow: '大雪',
  snowstorm: '风雪',
};
const QUALITY_LABEL = { mobile: '流畅', balanced: '均衡', high: '极致' };
const QUALITY_ORDER = ['mobile', 'balanced', 'high'];

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function normalizePromptItems(data) {
  if (!data) return [];
  if (Array.isArray(data)) {
    return data
      .map((item) => {
        if (!item) return null;
        if (typeof item === 'string') return { key: '', label: item, accent: false };
        return {
          key: item.key ? String(item.key) : '',
          label: item.label ? String(item.label) : '',
          accent: Boolean(item.accent),
        };
      })
      .filter((x) => x && (x.key || x.label));
  }
  if (typeof data === 'string') {
    return data
      .split(/\s*[·•|]\s*/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const m = part.match(/^(?:按住?|骑行中按住?)?\s*([A-Za-z0-9]+)\s*(.+)$/);
        if (m) return { key: m[1], label: m[2].trim() };
        return { key: '', label: part };
      });
  }
  return [];
}

export function createGameHUD({
  engine,
  player,
  collision,
  geometryData,
  setTimeOfDay,
  getTimeOfDay,
  spawn,
  emoteWheel,
  perfManager = null,
  getShadowsEnabled = null,
  setShadowsEnabled = null,
  getPostFxEnabled = null,
  setPostFxEnabled = null,
  onReturnToTitle = null,
  onOpenGarage = null,
  onOpenFishingCodex = null,
  onToggleLifeGuide = null,
  onEscape = null,
  sound = null,
  progressStore = null,
  worldClock = null,
  indoorManager = null,
  onViewIdCard = null,
  onGoHome = null,
  onCycleWeather = null,
  onSetWeather = null,
  canControlWorldEnv = null,
  authClient = null,
  onLogout = null,
  onOpenRename = null,
  npcSystem = null,
  onTalkToNpc = null,
  missionManager = null,
  roadNav = null,
  onStartMission = null,
  onSummonEbike = null,
  streetProps = null,
  getExtraInteractPrompt = null,
  onExtraInteract = null,
  getStallServePrompt = null,
  onStallServeInteract = null,
  getSecondaryPetPrompt = null,
  onSecondaryPetInteract = null,
  riverRush = null,
  maanshanScenic = null,
  fishing = null,
  streetGames = null,
  isAquariumViewing = null,
  isBasketballActive = null,
  isTelescopeActive = null,
  monorail = null,
  airship = null,
  watercraft = null,
  schools = null,
  mixc = null,
  liuZongyuanStatue = null,
  orientalPearlTower = null,
  multiplayer = null,
  remotePlayers = null,
  day1Director = null,
  cityPulse = null,
  stallBusiness = null,
  leaderboardClient = null,
  onOpenLeaderboard = null,
  onOpenFriends = null,
  onOpenMail = null,
  onOpenReport = null,
  onOpenAnnouncements = null,
  onOpenLifestyleHub = null,
  onDispatch = null,
  isDispatchOpen = null,
  onOpenDronePhoto = null,
  onOpenSpectacle = null,
  onStallShout = null,
  onStallRestock = null,
  onOpenStallUpgrade = null,
  onEnterOwnedProperty = null,
  isExtraModalOpen = null,
  onHudOverlayOpen = null,
  onToggleOtherworld = null,
  getOtherworldState = null,
}) {
  let monorailRef = monorail;
  let airshipRef = airship;
  let watercraftRef = watercraft;
  let schoolsRef = schools;
  let touchControlsRef = null;
  let mixcRef = mixc;
  let statueRef = liuZongyuanStatue;
  let multiplayerRef = multiplayer;
  let remotePlayersRef = remotePlayers;
  let openFriendsHandler = typeof onOpenFriends === 'function' ? onOpenFriends : null;
  let openMailHandler = typeof onOpenMail === 'function' ? onOpenMail : null;
  let openReportHandler = typeof onOpenReport === 'function' ? onOpenReport : null;
  let openAnnouncementsHandler = typeof onOpenAnnouncements === 'function' ? onOpenAnnouncements : null;
  let openLifestyleHubHandler = typeof onOpenLifestyleHub === 'function' ? onOpenLifestyleHub : null;
  let openDronePhotoHandler = typeof onOpenDronePhoto === 'function' ? onOpenDronePhoto : null;
  let openSpectacleHandler = typeof onOpenSpectacle === 'function' ? onOpenSpectacle : null;
  let stallShoutHandler = typeof onStallShout === 'function' ? onStallShout : null;
  let stallRestockHandler = typeof onStallRestock === 'function' ? onStallRestock : null;
  let openStallUpgradeHandler = typeof onOpenStallUpgrade === 'function' ? onOpenStallUpgrade : null;
  let enterOwnedPropertyHandler = typeof onEnterOwnedProperty === 'function' ? onEnterOwnedProperty : null;
  let extraModalChecker = typeof isExtraModalOpen === 'function' ? isExtraModalOpen : null;
  let o2oMerchantAnchors = [];
  let boatDockAnchors = [];
  let propertyAnchors = [];
  let cachedRawPropertyPois = [];
  let ownedPropertyIdSet = new Set(['apt_1802']);
  let primaryPropertyId = 'apt_1802';
  let primaryHomeOverrideName = '';
  let primaryHomeDef = {
    id: 'apt_1802',
    name: '柳江湾景公寓 1802 室',
    shortLabel: '1802 江景公寓',
    district: '东门滨江',
    portal: { x: -56, y: -2.18, z: 348 },
  };
  let speedTrapAnchors = [];
  let extraBuffsProvider = null;
  const sfx = () => sound || (typeof window !== 'undefined' ? window.__LZ_SOUND__ : null);
  function allowWorldEnvCtrl(userArg = null) {
    if (typeof canControlWorldEnv === 'function') {
      return Boolean(canControlWorldEnv(userArg));
    }
    const u = userArg || (authClient?.isLoggedIn?.() ? authClient?.getUser?.() : null);
    if (!u) return false;
    const uname = typeof u.username === 'string' ? u.username.trim().toLowerCase() : '';
    return u.role === 'author' && uname === 'xiexiong';
  }
  let style = document.getElementById('lz-hud-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'lz-hud-style';
    style.textContent = GAME_HUD_CSS;
    document.head.appendChild(style);
  }

  const hudAbortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const hudListenerOpts = hudAbortCtrl ? { signal: hudAbortCtrl.signal } : undefined;
  const hudCaptureOpts = hudAbortCtrl ? { capture: true, signal: hudAbortCtrl.signal } : { capture: true };
  let disposed = false;

  const RUSH_ACTIVE_PHASES = new Set([
    'flyover',
    'countdown',
    'running',
    'wipeout',
    'celebration',
    'spectating',
    'podium_wait',
  ]);
  function getRiverRushPhase() {
    if (!riverRush) return 'idle';
    if (typeof riverRush.getPhase === 'function') return riverRush.getPhase() || 'idle';
    return riverRush.getState?.()?.phase || 'idle';
  }
  function isRiverRushActivePhase(ph = getRiverRushPhase()) {
    return RUSH_ACTIVE_PHASES.has(ph);
  }

  const activeMapQuality = perfManager?.getQuality?.() || undefined;
  let fallbackMiniMap = null;
  let cityBaseMap =
    (typeof getCachedCityBaseMap === 'function'
      ? getCachedCityBaseMap({ quality: activeMapQuality }) || getCachedCityBaseMap()
      : null) || null;
  let cityBaseMapJob = null;
  let cityBaseMapWarmed = false;
  let miniDirty = true;

  function getFallbackMiniMap() {
    if (!fallbackMiniMap) {
      const m = buildMapCanvas(geometryData, 0.42);
      fallbackMiniMap = {
        canvas: m.canvas,
        width: m.canvas.width,
        height: m.canvas.height,
        S: m.S,
        X: m.X,
        Z: m.Z,
        bounds: PLINTH_BOUNDS,
      };
    }
    return fallbackMiniMap;
  }

  function warmCityBaseMapGpu(bm) {
    const src = bm?.drawable || bm?.bitmap || bm?.image || bm?.canvas;
    const bw = bm?.width || src?.naturalWidth || src?.width || 0;
    const bh = bm?.height || src?.naturalHeight || src?.height || 0;
    if (cityBaseMapWarmed || !src || bw <= 0 || bh <= 0) return;
    cityBaseMapWarmed = true;
    const runWarm = () => {
      try {
        if (!bg || !bigCanvas || !mapOv || !mapOv.hidden) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const estW = Math.max(400, Math.round((window.innerWidth - 332) * dpr));
        const estH = Math.max(360, Math.round(window.innerHeight * dpr));
        if (bigCanvas.width !== estW || bigCanvas.height !== estH) {
          bigCanvas.width = estW;
          bigCanvas.height = estH;
        }
        const cw = Math.min(bw, 1024);
        const ch = Math.min(bh, 1024);
        const sx = Math.max(0, Math.floor((bw - cw) * 0.5));
        const sy = Math.max(0, Math.floor((bh - ch) * 0.5));
        bg.drawImage(
          src,
          sx,
          sy,
          cw,
          ch,
          0,
          0,
          Math.min(bigCanvas.width, 256),
          Math.min(bigCanvas.height, 256)
        );
      } catch {
        // 忽略离屏预热异常
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(runWarm, { timeout: 240 });
    } else {
      setTimeout(runWarm, 32);
    }
  }

  if (cityBaseMap) {
    warmCityBaseMapGpu(cityBaseMap);
  } else if (typeof preloadCityBaseMap === 'function') {
    preloadCityBaseMap({ quality: activeMapQuality })
      .then((bm) => {
        if (disposed) return;
        if (bm) {
          cityBaseMap = bm;
          miniDirty = true;
          warmCityBaseMapGpu(bm);
          if (mapOv && !mapOv.hidden) {
            drawBigMap();
          }
        } else if (!cityBaseMap) {
          // 离线烘焙底图不可用时才惰性降级构建运行时小地图底图
          getFallbackMiniMap();
          miniDirty = true;
          if (mapOv && !mapOv.hidden) {
            drawBigMap();
          }
        }
      })
      .catch(() => {
        if (disposed || cityBaseMap) return;
        getFallbackMiniMap();
        miniDirty = true;
      });
  } else {
    getFallbackMiniMap();
  }

  function startCityBaseMapPrebake({ immediate = false } = {}) {
    if (cityBaseMap) return cityBaseMap;
    if (!cityBaseMapJob) {
      cityBaseMapJob = buildCityBaseMapAsync(geometryData, {
        scale: 0.68,
        quality: activeMapQuality,
        bounds: PLINTH_BOUNDS,
        sliceBudgetMs: 5,
        priority: immediate ? 'raf' : 'idle',
        onReady: (bm) => {
          if (disposed) return;
          cityBaseMap = bm;
          cityBaseMapJob = null;
          miniDirty = true;
          warmCityBaseMapGpu(bm);
          if (mapOv && !mapOv.hidden) {
            drawBigMap();
          }
        },
      });
    } else if (immediate) {
      cityBaseMapJob.prioritize();
    }
    return null;
  }

  function ensureCityBaseMap() {
    if (cityBaseMap) return cityBaseMap;
    const cached =
      typeof getCachedCityBaseMap === 'function'
        ? getCachedCityBaseMap({ quality: activeMapQuality }) || getCachedCityBaseMap()
        : null;
    if (cached) {
      cityBaseMap = cached;
      miniDirty = true;
      warmCityBaseMapGpu(cached);
      return cached;
    }
    // 优先复用离线烘焙底图（若仍在加载中则异步提速，避免主线程同步绘制 1.7 万栋建筑阻塞进城）
    startCityBaseMapPrebake({ immediate: true });
    return fallbackMiniMap || null;
  }
  let roadNames = null;
  const roadIndex = () => (roadNames ??= buildRoadNameIndex(geometryData));
  const rawAnchors = geometryData.anchors || [];
  const hasHomeAnchor = rawAnchors.some((a) => a && typeof a.name === 'string' && a.name.includes('柳江湾景公寓'));
  const hasMixcAnchor = rawAnchors.some((a) => a && typeof a.name === 'string' && a.name.includes('万象城'));
  const hasStatueAnchor = rawAnchors.some((a) => a && typeof a.name === 'string' && a.name.includes('柳宗元雕像'));
  const hasFishingClubAnchor = rawAnchors.some(
    (a) => a && typeof a.name === 'string' && (a.name.includes('龙城大钓场') || a.name.includes('钓鱼俱乐部'))
  );
  function getFishingClubPos(spotId = null) {
    const raw =
      (spotId && fishing?.getSpotEntrancePos?.(spotId)) ||
      fishing?.getClubEntrancePos?.() ||
      fishing?.clubInfo?.entrancePos ||
      null;
    if (!raw) return null;
    const x = Array.isArray(raw) ? Number(raw[0]) : Number(raw.x);
    const y = Array.isArray(raw) ? Number(raw[1]) : Number(raw.y);
    const z = Array.isArray(raw) ? Number(raw[2]) : Number(raw.z);
    const yaw = Number.isFinite(Number(raw.yaw)) ? Number(raw.yaw) : undefined;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return { x, y: Number.isFinite(y) ? y : undefined, z, yaw };
  }
  const fishingSpotList = Array.isArray(fishing?.getSpots?.()) && fishing.getSpots().length
    ? fishing.getSpots()
    : Array.isArray(FISHING_SPOTS)
      ? FISHING_SPOTS
      : [];
  const fishingSpotAnchors = fishingSpotList
    .filter((sp) => sp && Number.isFinite(Number(sp.entrancePos?.x ?? sp.x)) && Number.isFinite(Number(sp.entrancePos?.z ?? sp.z)))
    .map((sp) => {
      const ep = sp.entrancePos || sp;
      const isFree = Boolean(sp.free);
      const bayCount = Number(sp.bayCount) || (Array.isArray(sp.bays) ? sp.bays.length : 6);
      const displayName = sp.fullName || sp.name || '柳江钓场';
      return {
        id: `fishing-spot-${sp.id}`,
        fishingSpotId: sp.id,
        name: displayName,
        x: Number(ep.x ?? sp.x),
        y: Number.isFinite(Number(ep.y)) ? Number(ep.y) : undefined,
        z: Number(ep.z ?? sp.z),
        yaw: Number.isFinite(Number(ep.yaw ?? sp.yaw)) ? Number(ep.yaw ?? sp.yaw) : undefined,
        isFishingClub: true,
        isFishingSpot: true,
        isFreeFishingSpot: isFree,
        isPlaySpot: true,
        isCraftedLandmark: true,
        subLabel: `${sp.district || '百里柳江'} · ${isFree ? '免费野钓台' : '龙城大钓场'} · ${bayCount}席${sp.bonusText ? ` · ${sp.bonusText}` : ''}`,
        searchText: `${displayName} ${sp.shortName || ''} ${sp.district || ''} 百里柳江 钓鱼 钓场 钓台 亲水 控竿 单尾榜 放鱼 ${isFree ? '免费 野钓' : '俱乐部 VIP 购票'}`.toLowerCase(),
      };
    });
  const mixcTp = mixcRef?.meta?.teleportPos || { x: 3370.0, z: -1124.0 };
  const mixcYaw = Number.isFinite(mixcRef?.meta?.teleportYaw) ? mixcRef.meta.teleportYaw : 0.23;
  const statueTp = statueRef?.meta?.teleportPos || { x: 3892.0, z: 108.0 };
  const statueYaw = Number.isFinite(statueRef?.meta?.teleportYaw) ? statueRef.meta.teleportYaw : Math.PI * 0.5;
  const pearlTp = orientalPearlTower?.meta?.teleportPos || { x: 1960.0, z: 0.0 };
  const pearlYaw = Number.isFinite(orientalPearlTower?.meta?.teleportYaw)
    ? orientalPearlTower.meta.teleportYaw
    : Math.PI * 0.5;
  const extraPlayAnchors = [
    ...POOL_HALLS.map(({ id, name, road, district, x, y, z, yaw }) => ({
      id, name, shortLabel: name, x, y, z, yaw, isPlaySpot: true, isCraftedLandmark: true,
      playBadge: '台球', subLabel: `${road} · 20 张球桌 · 进店观战免费`,
      searchText: `${name} ${district} ${road} 台球室 台球厅 桌球 黑八 八球 球房 通票 对战`,
    })),
    {
      id: 'play-river-rush',
      name: '风情港 · 水上冲冲冲赛道',
      shortLabel: '水上冲冲冲',
      x: -422.0,
      y: -1.56,
      z: 496.0,
      yaw: 0,
      isPlaySpot: true,
      isCraftedLandmark: true,
      playBadge: '冲冲冲',
      subLabel: '百里柳江霓虹水上竞速闯关 · 破纪录赢高额柳币',
      searchText: '风情港 水上冲冲冲 水上赛道 闯关 跑酷 游玩 游乐 游戏'.toLowerCase(),
    },
    ARCADE_MAP,
  ];
  // Map-v2 1:1 实景精雕旗舰地标（全缩放金星 ★ 标，精确校准前场广场/码头入口与最佳观景朝向）
  const luobozhouVenue = getMasterPlannedVenue('luobozhou_sunset_bar');
  const craftedMapV2Landmarks = [
    {
      id: 'crafted-luobozhou-sunset-bar',
      navLabel: '萝卜洲 · 登船码头',
      walkVia: TERMINAL_APPROACH,
      name: luobozhouVenue?.name || '萝卜洲巴厘落日俱乐部 · VIP 航站楼码头',
      shortLabel: luobozhouVenue?.shortLabel || '巴厘落日俱乐部码头',
      x: luobozhouVenue?.x ?? 283.84,
      y: luobozhouVenue?.refY ?? -1.94,
      z: luobozhouVenue?.z ?? -1261.3,
      tpX: luobozhouVenue?.teleportPos?.x ?? 283.84,
      tpY: luobozhouVenue?.teleportPos?.y ?? -1.94,
      tpZ: luobozhouVenue?.teleportPos?.z ?? -1261.3,
      tpYaw: luobozhouVenue?.teleportPos?.yaw ?? 1.8086,
      yaw: luobozhouVenue?.teleportPos?.yaw ?? 1.8086,
      isCraftedLandmark: true,
      subLabel: '滨江东路 VIP 水上航站楼 · 乘 22m 奢华双层落日游艇实景渡江直达萝卜洲巴厘海岛',
      searchText:
        '萝卜洲 登船码头 巴厘落日俱乐部 紫荆海岛落日酒吧 海岛落日酒吧 落日酒吧 酒吧 航站楼 码头 游艇 落日星海号 紫荆星海号 泳池 游泳 海岛 沙滩 水上别墅 篝火 秋千 灯塔 摆渡船 滨江东路 江心岛 百里柳江 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-liuzhou-museum',
      name: '柳州博物馆',
      shortLabel: '柳州博物馆',
      x: -366.0,
      y: -0.15,
      z: -607.0,
      yaw: -1.573,
      isCraftedLandmark: true,
      subLabel: '解放北路东广场 · 正门前合影，找温老师聊聊桥上小展',
      searchText: '柳州博物馆 博物馆 人民广场东 解放北路 城中核心 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-peoples-square',
      name: '人民广场',
      shortLabel: '人民广场',
      x: -549.0,
      y: -2.0,
      z: -536.0,
      yaw: -3.118,
      isCraftedLandmark: true,
      subLabel: '城中区 · 广场路 · 向北穿过林荫道，登上天桥看小展',
      searchText: '人民广场 柳州人民广场 广场路 城中核心 喷泉 草坪 地标 实景精雕'.toLowerCase(),
    },
    GALLERY_ANCHOR,
    {
      id: 'crafted-bubugao-plaza',
      name: '步步高广场',
      shortLabel: '步步高广场',
      x: -638.0,
      y: -2.04,
      z: -762.0,
      yaw: -3.1,
      isCraftedLandmark: true,
      subLabel: '城中区 · 广场路10号 · 商业广场与天桥 · 实景精雕',
      searchText: '步步高广场 步步高 地王新天地 广场路 商圈 购物中心 城中核心 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-liuzhou-city-hall',
      name: '柳州市政府 · 市民广场',
      shortLabel: '市政府·市民广场',
      x: 1214.0,
      y: -1.26,
      z: -1245.0,
      yaw: 3.119,
      isCraftedLandmark: true,
      subLabel: '河东新区 · 文昌路 · 市民广场中轴 · 实景精雕',
      searchText: '柳州市政府 柳州市人民政府 市政府 市民广场 河东新区 文昌路 中轴 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-chengzhong-wanda',
      name: '城中万达广场',
      shortLabel: '城中万达',
      x: 2689.5,
      y: -2.04,
      z: -1862.0,
      yaw: 0,
      isCraftedLandmark: true,
      subLabel: '河东新区 · 东环大道256号 · 主入口广场 · 实景精雕',
      searchText: '城中万达广场 城中万达 万达广场 万达 wanda 东环大道 河东 商圈 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-liuzhou-railway-station',
      name: '柳州火车站 · 东广场',
      shortLabel: '柳州火车站',
      x: -2729.9,
      y: -1.3,
      z: 714.0,
      yaw: -2.144,
      isCraftedLandmark: true,
      subLabel: '柳南区 · 南站路 · 东广场开阔进站前场 · 实景精雕',
      searchText: '柳州火车站 柳州站 火车站 东广场 高铁站 动车站 南站路 柳南门户 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-gubujie-mall',
      name: '谷埠街国际商城',
      shortLabel: '谷埠街商城',
      x: -910.0,
      y: 0.04,
      z: 1138.0,
      yaw: 3.126,
      isCraftedLandmark: true,
      subLabel: '柳南区 · 飞鹅二路 · 红砖拱门主入口 · 实景精雕',
      searchText: '谷埠街国际商城 谷埠街 国际商城 飞鹅二路 柳南 商圈 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-xinshidai-port',
      name: '新时代商业港',
      shortLabel: '新时代商业港',
      x: -1320.5,
      y: -1.27,
      z: 1051.7,
      yaw: 0.081,
      isCraftedLandmark: true,
      subLabel: '柳南区 · 飞鹅路 · 北广场开阔前场入口 · 实景精雕',
      searchText: '新时代商业港 商业港 家居建材城 飞鹅路 柳南 商圈 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-poly-plaza',
      name: '保利商业广场 · 保利国际中心',
      shortLabel: '保利广场',
      x: -176.0,
      y: -2.04,
      z: -2520.0,
      yaw: 1.357,
      isCraftedLandmark: true,
      subLabel: '柳北区 · 白沙路 · 184m 钻石主塔与滨江广场 · 实景精雕',
      searchText: '保利商业广场 保利国际中心 保利广场 保利 poly 白沙路 柳北 商圈 摩天大楼 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-liuzhou-library',
      name: '柳州图书馆',
      shortLabel: '柳州图书馆',
      x: -215.5,
      y: -2.2,
      z: -1560.0,
      yaw: 3.142,
      isCraftedLandmark: true,
      subLabel: '柳北区 · 跃进路 · 琉璃檐角与八角亭前广场 · 实景精雕',
      searchText: '柳州图书馆 图书馆 跃进路 柳北 文化地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-yufeng-rtmart',
      name: '鱼峰大润发 · 小桃源广场',
      shortLabel: '鱼峰大润发',
      x: 396.0,
      y: 0.47,
      z: 1115.0,
      yaw: -3.0,
      isCraftedLandmark: true,
      subLabel: '鱼峰区 · 屏山大道 · 小桃源商业前广场 · 实景精雕',
      searchText: '鱼峰大润发 小桃源广场 大润发 rt-mart rtmart 屏山大道 鱼峰 商圈 超市 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-huaniao-market',
      name: '南方花鸟市场',
      shortLabel: '南方花鸟市场',
      x: 770.0,
      y: -2.06,
      z: 1867.0,
      yaw: 1.571,
      isCraftedLandmark: true,
      subLabel: '鱼峰区 · 荣军路×银桐路 · 牌坊入口与六角宝塔 · 实景精雕',
      searchText: '南方花鸟市场 花鸟市场 荣军路 银桐路 鱼峰 宝塔 牌坊 集市 地标 实景精雕'.toLowerCase(),
    },
    {
      id: 'crafted-liuzhou-sports-center',
      name: '柳州体育中心',
      shortLabel: '柳州体育中心',
      x: 1820.0,
      y: -1.8,
      z: -3494.0,
      yaw: 1.571,
      isCraftedLandmark: true,
      subLabel: '城中东北 · 环江滨水大道 · 主体育场西广场 · 实景精雕',
      searchText: '柳州体育中心 体育中心 体育场 主体育场 李宁馆 游泳馆 环江 地标 实景精雕'.toLowerCase(),
    },
  ];
  // 既有 GIS 地标传送校准表：保留原 2D 地图坐标，但传送精准落至开阔前广场地面入口与最佳观景朝向（0 屋顶、0 穿墙、0 落水）
  const LEGACY_ANCHOR_TELEPORT_OVERRIDES = Object.freeze({
    diwang: Object.freeze({ tpX: -501.0, tpY: -2.04, tpZ: -774.0, tpYaw: 3.142 }),
    fengqing: Object.freeze({ tpX: -454.0, tpY: -1.29, tpZ: 472.0, tpYaw: 2.786 }),
    dongmen: Object.freeze({ tpX: 43.1, tpY: -1.8, tpZ: 228.0, tpYaw: 3.142 }),
    longchengge: Object.freeze({ tpX: 1094.0, tpY: -2.2, tpZ: -336.7, tpYaw: 1.571 }),
    yaobu: Object.freeze({ tpX: 1046.0, tpY: -2.0, tpZ: -530.0, tpYaw: 1.571 }),
    wenmiao: Object.freeze({ tpX: 536.3, tpY: -1.9, tpZ: 633.6, tpYaw: 2.626 }),
    panlongta: Object.freeze({ tpX: 860.0, tpY: 38.31, tpZ: 63.0, tpYaw: 2.498 }),
    wenguangta: Object.freeze({ tpX: 1037.4, tpY: 68.82, tpZ: 201.0, tpYaw: 2.361 }),
    panlongshan: Object.freeze({ tpX: 1054.0, tpY: 79.32, tpZ: 174.0, tpYaw: 2.099 }),
    yufengshan: Object.freeze({ tpX: -750.0, tpY: 1.95, tpZ: 1410.0, tpYaw: -0.62 }),
    maanshan: Object.freeze({ tpX: -280.0, tpY: 178.6, tpZ: 1440.0, tpYaw: 3.142 }),
    qingyun: Object.freeze({ tpX: -772.7, tpY: -0.76, tpZ: 184.5, tpYaw: 0 }),
    panlongfalls: Object.freeze({ tpX: 724.8, tpY: -2.2, tpZ: 103.4, tpYaw: 1.727 }),
    museum: Object.freeze({ tpX: 1294.5, tpY: -2.2, tpZ: -810.6, tpYaw: 3.142 }),
  });
  const anchors = [
    EXCURSION_ANCHOR,
    ...(hasHomeAnchor ? [] : [{ name: '柳江湾景公寓（家）', x: -56, y: -2.18, z: 360, yaw: 3.142, isHome: true }]),
    ...(hasFishingClubAnchor ? [] : fishingSpotAnchors),
    ...extraPlayAnchors,
    ...craftedMapV2Landmarks,
    ...mapDestinations(collision?.getDistrictEntrances?.() || [], luobozhouVenue),
    ...(hasMixcAnchor
      ? []
      : [
          {
            name: '柳州万象城',
            shortLabel: '柳州万象城',
            x: mixcTp.x,
            y: Number.isFinite(mixcTp.y) ? mixcTp.y : -2.0,
            z: mixcTp.z,
            yaw: mixcYaw,
            isMixc: true,
            isCraftedLandmark: true,
            subLabel: '鱼峰区 · 文昌路17号 · 实景精雕',
            searchText: '柳州万象城 柳州华润万象城 万象城 mixc 华润 文昌路 广西科大对面 地标 商圈'.toLowerCase(),
          },
        ]),
    ...(hasStatueAnchor
      ? []
      : [
          {
            name: '柳宗元雕像（静兰路）',
            shortLabel: '柳宗元雕像',
            x: statueTp.x,
            y: Number.isFinite(statueTp.y) ? statueTp.y : -2.0,
            z: statueTp.z,
            yaw: statueYaw,
            isLiuZongyuanStatue: true,
            isCraftedLandmark: true,
            subLabel: '鱼峰区 · 西江路×静兰路 · 30m 实景精雕',
            searchText: '柳宗元雕像 柳宗元 静兰路 西江路 河东先生 唐柳州刺史 地标 实景精雕'.toLowerCase(),
          },
        ]),
    {
      name: '东方明珠塔（滨江观景）',
      shortLabel: '东方明珠塔',
      x: pearlTp.x,
      y: Number.isFinite(pearlTp.y) ? pearlTp.y : 1.28,
      z: pearlTp.z,
      yaw: pearlYaw,
      isOrientalPearlTower: true,
      isCraftedLandmark: true,
      subLabel: '河东东翼 · 城市绿地 · 360m 观光塔',
      searchText: '东方明珠塔 东方明珠 明珠塔 观光塔 地标'.toLowerCase(),
    },
    ...rawAnchors.map((a) => {
      if (!a) return a;
      const ov = a.id && LEGACY_ANCHOR_TELEPORT_OVERRIDES[a.id] ? LEGACY_ANCHOR_TELEPORT_OVERRIDES[a.id] : null;
      const isApt = Boolean(a.isHome || (typeof a.name === 'string' && a.name.includes('湾景公寓')));
      return {
        ...a,
        ...(ov || {}),
        ...(isApt ? { _isApt1802Base: true, propertyId: 'apt_1802', tpX: -56, tpY: -2.18, tpZ: 360, tpYaw: 3.142 } : {}),
      };
    }),
  ];
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    if (a && (a._isApt1802Base || a.isHome || (typeof a.name === 'string' && a.name.includes('湾景公寓')))) {
      a._isApt1802Base = true;
      a.propertyId = 'apt_1802';
    }
  }
  function syncPrimaryHomeMapMeta() {
    const isAptPrimary = !primaryPropertyId || primaryPropertyId === 'apt_1802';
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (!a || !a._isApt1802Base) continue;
      a.propertyId = 'apt_1802';
      a.isPropertyPortal = true;
      a.isOwnedProperty = true;
      a.isPrimaryHome = isAptPrimary;
      a.isHome = isAptPrimary;
      if (isAptPrimary) {
        a.name = '柳江湾景公寓 1802 室';
        a.shortLabel = '1802 江景公寓';
        a.badgeText = '主宅';
        a.badgeClass = 'home';
        a.subLabel = '东门滨江 · 82㎡ · 当前主宅 · 一键直达室内';
        a.searchText = '家 主宅 回家 柳江湾景公寓 1802 东门滨江 公寓 房产'.toLowerCase();
      } else {
        a.name = '1802 公寓（已购）';
        a.shortLabel = '1802 公寓（已购）';
        a.badgeText = '已购';
        a.badgeClass = 'owned';
        a.subLabel = '柳江湾景公寓 1802 室 · 已购房产 · 点击直达室内';
        a.searchText = '1802 公寓 已购 柳江湾景公寓 东门滨江 房产'.toLowerCase();
      }
    }
  }
  syncPrimaryHomeMapMeta();
  const initTod = getTimeOfDay() || 'day';
  const initWeatherId = worldClock?.getWeather?.()?.id || 'clear';
  const getCurQuality = () => (perfManager && perfManager.getQuality ? perfManager.getQuality() : 'high');

  const root = document.createElement('div');
  root.id = 'lz-hud';
  root.innerHTML = `
    <div class="neo-tl hud-item">
      <div class="mm-dial-wrap">
        <div class="mm-dial"><canvas width="404" height="404"></canvas></div>
        <div class="mm-north" data-north>N</div>
        <button type="button" class="mm-map-key" data-act="map" title="展开全城大地图 (M)">M</button>
      </div>
      <div class="neo-loc">
        <div class="neo-loc-main">
          <span class="neo-slash">/</span>
          <b class="neo-loc-name" data-loc>滨江东路</b>
        </div>
        <div class="neo-loc-sub">
          <span class="neo-loc-dot" data-loc-dot></span>
          <span data-region>柳江东岸</span>
          <span>·</span>
          <span data-clock>10:00</span>
          <span>·</span>
          <span data-clock-l>${WEATHER_LABEL_MAP[initWeatherId] || '晴'}</span>
        </div>
        <div class="lz-wp" data-wp hidden>
          <span class="lz-wp-dot"></span>
          <span class="lz-wp-text" data-wp-text></span>
          <button type="button" class="lz-wp-clear" data-clear-wp title="清除目标点">${ICON.close}</button>
        </div>
      </div>
    </div>

    <button type="button" id="lz-hotspot-pill" class="hud-item" data-hotspot-pill title="点击设置全城热点 GPS 导航与 3D 光柱指引" hidden>
      <span class="hs-live-tag"><span class="hs-live-dot"></span><span>热点</span></span>
      <span class="hs-area" data-hs-area>风情港</span>
      <span class="hs-bonus" data-hs-bonus>摆摊/冲关 ×1.6</span>
      <span class="hs-time" data-hs-time>15:00</span>
      <span class="hs-go">${ICON.navArrow}</span>
    </button>

    <div id="lz-monorail-bar" class="hud-item" data-monorail-bar hidden>
      <div class="mr-capsule">
        <div class="mr-left">
          <span class="mr-diamond"></span>
          ${ICON.monorail.replace('<svg', '<svg data-mr-ico="rail"')}
          ${ICON.airship.replace('<svg', '<svg data-mr-ico="air" style="display:none"')}
          <span data-mr-brand>龙城云轨 · 1号</span>
        </div>
        <div class="mr-right">
          <span class="mr-station" data-mr-station>下一站 · 风情港·水上站</span>
          <span class="mr-sep"></span>
          <span class="mr-eta" data-mr-eta>86 km/h · 12s</span>
          <span class="mr-pill" data-mr-pill>自由漫步</span>
          <button type="button" class="mr-act-btn" data-mr-act="view" data-mr-view-btn hidden>视角</button>
          <button type="button" class="mr-act-btn" data-mr-act="music" data-mr-music-btn hidden>音乐</button>
        </div>
      </div>
      <div class="mr-scenic" data-mr-scenic hidden></div>
    </div>

    <div id="lz-ops-marquee" class="hud-item" data-ops-marquee hidden aria-live="polite">
      <div class="om-left">
        <span class="om-dot"></span>
        ${ICON.megaphone}
        <span data-om-badge>全城广播</span>
      </div>
      <div class="om-track" data-om-track>
        <div class="om-inner" data-om-inner>
          <span class="om-title" data-om-title hidden></span>
          <span class="om-content" data-om-content></span>
        </div>
      </div>
    </div>

    <div id="lz-pa-banner" class="hud-item" data-pa-banner hidden aria-live="polite">
      <div class="pa-left">
        <span class="pa-dot"></span>
        ${ICON.megaphone}
        <span>全校广播</span>
      </div>
      <div class="pa-right">
        <span class="pa-school" data-pa-school>柳州高中</span>
        <span class="pa-sep"></span>
        <span class="pa-msg" data-pa-msg>同学们请注意，今天全体放假去嗦粉！</span>
      </div>
    </div>

    <button type="button" id="hud-toggle" data-act="hide" title="显示界面">
      <span data-eye-ico>${ICON.eye}</span>
      <span>显示 HUD<span class="oc-kbd-hint"> (H)</span></span>
    </button>

    <div class="neo-tr hud-item">
      <div class="neo-tr-row">
        <div class="neo-coin-chip" data-coin-chip title="柳州币余额与市民身价等级">
          <span class="neo-coin-ico">¥</span>
          <span class="neo-coin-val" data-money>¥${STARTING_COINS}</span>
          <span class="neo-coin-lv" data-lv>LV.1</span>
          <span class="neo-coin-tier" data-tier>柳州新市民</span>
        </div>
        <button type="button" class="neo-ico-btn" data-act="garage" title="柳州车库与潮改 (U)">${ICON.garage}<span class="neo-ico-lbl">车库</span><kbd>U</kbd></button>
        <button type="button" class="neo-ico-btn accent" data-act="lifestyle" title="柳州手记 · 逛街、读信、约朋友、定心愿 (B)">${ICON.spectacle}<span class="neo-ico-lbl">生活中心</span><kbd>B</kbd></button>
        <button type="button" class="neo-ico-btn" data-act="photo" title="航拍无人机与明信片摄影 (P)">${ICON.drone}<span class="neo-ico-lbl">航拍</span><kbd>P</kbd></button>
        <button type="button" class="neo-ico-btn" data-act="leaderboard" title="全城排行榜 (K)">${ICON.trophy}<span class="neo-ico-lbl">排行</span><kbd>K</kbd></button>
        <button type="button" class="neo-ico-btn neo-mail-btn" data-act="mail" title="系统邮件与奖励 (N)">${ICON.mail}<span class="neo-ico-lbl">邮件</span><span class="neo-mail-badge" data-mail-badge hidden>0</span><kbd>N</kbd></button>
        <button type="button" class="neo-ico-btn neo-weather-btn" data-act="weather" data-author-env-ctrl hidden title="作者专属 · 切换全城天气 (Alt+Y)">${ICON.cloud}<span class="neo-ico-lbl" data-tool-weather-lbl>晴朗</span><kbd>Alt+Y</kbd></button>
        <button type="button" class="neo-ico-btn neo-fs-btn" data-act="fullscreen" data-fs-btn title="切换全屏显示" aria-pressed="false"><span data-fs-ico>${ICON.fullscreen}</span><span class="neo-ico-lbl" data-fs-lbl>全屏</span></button>
        <button type="button" class="neo-ico-btn" data-act="menu" title="暂停与系统设置 (Esc)">${ICON.menu}<span class="neo-ico-lbl">菜单</span><kbd>Esc</kbd></button>
      </div>

      <div class="neo-tr-below">
        <div id="lz-stall-badge" data-stall-badge hidden>
          <div class="stb-row">
            <span class="stb-dot" data-stb-dot></span>
            <span class="stb-ico">${ICON.stall}</span>
            <span class="stb-name" data-stb-name>谷埠街夜宵摊</span>
            <span class="stb-lv" data-stb-lv>Lv.1</span>
            <span class="stb-tag" data-stb-tag>摆摊营业中</span>
            <span class="stb-mult" data-stb-mult>×1.0</span>
            <span class="stb-rate" data-stb-rate>¥75/分</span>
          </div>
          <div class="stb-sub">
            <span class="stb-stock" data-stb-stock>备货 100%</span>
            <button type="button" class="stb-btn hot" data-stb-act="serve" data-stb-serve hidden>现做出餐</button>
            <button type="button" class="stb-btn hot" data-stb-act="shout" data-stb-shout>吆喝爆单</button>
            <button type="button" class="stb-btn restock" data-stb-act="restock" data-stb-restock hidden>一键补货</button>
            <button type="button" class="stb-btn" data-stb-act="upgrade" data-stb-upgrade>升级摊位</button>
            <button type="button" class="stb-btn" data-stb-act="closeStall" data-stb-close>收摊</button>
          </div>
        </div>

        <div class="neo-buff-row" data-buff-row hidden></div>

        <aside id="lz-mission-card" data-mission-card hidden>
          <div class="mc-head">
            <div class="mc-head-l">
              <span class="mc-diamond"></span>
              <span class="mc-phase" data-mc-phase>滨江漂移挑战</span>
            </div>
            <div class="mc-head-r">
              <span data-mc-dist></span>
              <span data-mc-timer>01:00</span>
              <button type="button" class="mc-cancel" data-mc-cancel title="放弃当前挑战">×</button>
            </div>
          </div>
          <div class="mc-body">
            <div class="mc-dest" data-mc-dest>百里柳江滨江大道</div>
            <div class="mc-subrow">
              <span class="mc-trait" data-mc-trait hidden></span>
              <span class="mc-meter-rating" data-mc-meter-rating hidden></span>
            </div>
            <div class="mc-meter" data-mc-meter hidden>
              <div class="mc-meter-fare" data-mc-meter-fare></div>
              <div class="mc-meter-km" data-mc-meter-km></div>
              <span class="mc-fine-tag" data-mc-fine hidden></span>
            </div>
            <div class="mc-metric" data-mc-bar-wrap hidden>
              <div class="mc-metric-hd">
                <span data-mc-bar-lbl>漂移积分</span>
                <span data-mc-bar-val>0 / 1200</span>
              </div>
              <div class="mc-bar"><div class="mc-bar-fill" data-mc-bar-fill></div></div>
            </div>
            <div class="mc-temp-row" data-mc-temp-row hidden>
              <span><b class="mc-temp-val" data-mc-temp-val></b></span>
              <span class="mc-fine-tag" data-mc-deliv-fine hidden></span>
            </div>
          </div>
        </aside>
      </div>
    </div>

    <div class="lz-toasts"></div>
    <div class="lz-cross" hidden></div>

    <div id="speedometer" class="hud-item" data-speedo>
      <div class="spd-top">
        <span class="spd-status-pill" data-spd-status>骑行中</span>
        <span class="spd-brand" data-veh-name>九号猎户座</span>
      </div>
      <div class="spd-main">
        <span id="speed-value" data-speed>0</span>
        <span class="spd-unit">KM/H</span>
      </div>
      <div class="spd-bar-track"><div class="spd-bar-fill" data-spd-bar></div></div>
      <div class="spd-nos-row" data-spd-nos-row title="漂移 / 翘头 / 擦身充能氮气，按住 Shift 爆发冲刺">
        <span class="spd-nos-lbl">NOS</span>
        <div class="spd-nos-track"><div class="spd-nos-fill" data-spd-nos-bar></div></div>
        <span class="spd-nos-val" data-spd-nos-val>100%</span>
      </div>
      <div class="spd-chips">
        <button type="button" class="spd-chip drift-cta" data-act="driftChallenge" data-drift-chip hidden title="一键开启 60 秒滨江漂移积分挑战"><span>漂移赛</span></button>
        <button type="button" class="spd-chip" data-act="headlights" data-lamp-chip title="开关车灯 (L)"><span data-lamp-lbl>L 车灯</span></button>
        <button type="button" class="spd-chip hazard" data-act="hazards" data-hazard-chip title="开关双闪警示灯 (X)"><span data-hazard-lbl>X 双闪</span></button>
        <button type="button" class="spd-chip" data-act="view" title="切换第一/第三人称 (V)"><span>V 视角</span></button>
        <button type="button" class="spd-chip" data-act="dismount" title="按 E 下车"><span>E 下车</span></button>
      </div>
    </div>

    <div class="lz-antigrav-hint hud-item" data-antigrav-hint hidden>
      <span class="lz-antigrav-dot"></span>
      <span data-antigrav-lbl>反重力水柱升空中 · WASD 空中滑翔 · Space 攀升 · C 缓降</span>
    </div>

    <div id="hud-keys" class="controls hud-item" data-controls></div>
    <button type="button" id="lz-guide-reopen-pill" class="hud-item" data-guide-reopen hidden title="重新打开 4 阶段柳州生活指南">${ICON.compass}<span>生活指南</span></button>
  `;
  document.body.appendChild(root);

  const $ = (s) => root.querySelector(s);
  const guideReopenPillEl = $('[data-guide-reopen]');
  guideReopenPillEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    sfx()?.playUiClick?.();
    if (typeof onToggleLifeGuide === 'function') onToggleLifeGuide();
    else if (day1Director?.reopenCard) day1Director.reopenCard();
  });
  const miniDialWrapEl = $('.mm-dial-wrap');
  const miniCanvas = $('.mm-dial canvas');
  const mg = miniCanvas.getContext('2d');
  let cachedMiniDialW = 108;
  let miniDialResizeObserver = null;
  if (miniDialWrapEl && typeof ResizeObserver !== 'undefined') {
    miniDialResizeObserver = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i++) {
        const w = Math.round(entries[i].contentRect?.width || 0);
        if (w > 0 && w !== cachedMiniDialW) {
          cachedMiniDialW = w;
          miniDirty = true;
        }
      }
    });
    miniDialResizeObserver.observe(miniDialWrapEl);
  }
  const toasts = $('.lz-toasts');

  const hotspot=placeHotspot(root);
  const scheduleTopPillLayout=hotspot.schedule;
  const cross = $('.lz-cross');
  const northBadge = $('[data-north]');
  const speedoEl = $('[data-speedo]');
  const speedValEl = $('[data-speed]');
  const speedBarEl = $('[data-spd-bar]');
  const vehNameEl = $('[data-veh-name]');
  const boostTagEl = $('[data-boost-tag]');
  const lampChipEl = $('[data-lamp-chip]');
  const lampLblEl = $('[data-lamp-lbl]');
  const hazardChipEl = $('[data-hazard-chip]');
  const hazardLblEl = $('[data-hazard-lbl]');
  const seatLblEl = $('[data-seat-lbl]');
  const rpmTagEl = $('[data-rpm-tag]');
  const controlsEl = $('[data-controls]');
  const handH = $('[data-hand-h]');
  const handM = $('[data-hand-m]');
  const monorailBarEl = $('[data-monorail-bar]');
  const mrPillEl = $('[data-mr-pill]');
  const mrBrandEl = $('[data-mr-brand]');
  const mrRailIcoEl = $('[data-mr-ico="rail"]');
  const mrAirIcoEl = $('[data-mr-ico="air"]');
  const mrStationEl = $('[data-mr-station]');
  const mrEtaEl = $('[data-mr-eta]');
  const mrScenicEl = $('[data-mr-scenic]');
  const mrViewBtnEl = $('[data-mr-view-btn]');
  const mrMusicBtnEl = $('[data-mr-music-btn]');
  let mrLastScenicKey = '';
  let mrScenicTimer = 0;

  // 底部快捷键条内容（步行 / 乘龙城云轨 / 骑电车 / 开车 自动切换；马鞍山观景互动模式独立由 #lz-scenic-bar 接管，绝不显示云轨键位）
  let lastCtrlMode = '';
  let cachedMrMusicBtns = [];
  let cachedCtrlViewBtns = [];
  let cachedAllViewBtns = [];
  let cachedAllCrouchBtns = [];
  let cachedCtrlHeadlightBtns = [];
  let cachedCtrlHazardBtns = [];
  let cachedCtrlBoostBtns = [];
  function refreshCachedControlBtns() {
    cachedAllViewBtns = Array.from(root.querySelectorAll('[data-act="view"]'));
    cachedAllCrouchBtns = Array.from(root.querySelectorAll('[data-act="crouch"]'));
    cachedCtrlHeadlightBtns = Array.from(controlsEl.querySelectorAll('[data-act="headlights"]'));
    cachedCtrlHazardBtns = Array.from(controlsEl.querySelectorAll('[data-act="hazards"]'));
    cachedCtrlBoostBtns = Array.from(controlsEl.querySelectorAll('[data-act="boost"]'));
  }
  function renderControlsBar(mode) {
    const scenicActive = Boolean(maanshanScenic?.isActive?.());
    const fishingActive = Boolean(
      fishing?.isActive?.() || fishing?.isTicketModalOpen?.() || fishing?.isCodexOpen?.()
    );
    const streetGameActive = Boolean(streetGames?.isActive?.() || isBasketballActive?.());
    const aquariumActive = Boolean(isAquariumViewing?.() || isTelescopeActive?.());
    const watercraftActive = Boolean(watercraftRef?.isPiloting?.() || watercraftRef?.isRiding?.());
    const hideControls = scenicActive || fishingActive || streetGameActive || aquariumActive || watercraftActive;
    const mrHud = !hideControls ? monorailRef?.getHudState?.() || null : null;
    const airHud = !hideControls ? airshipRef?.getHudState?.() || null : null;
    const isAirshipRiding = Boolean(!hideControls && player.isExternalRiding && airHud?.visible);
    const isMonorailRiding = Boolean(
      !hideControls &&
      !isAirshipRiding &&
      player.isExternalRiding &&
      mrHud &&
      mrHud.visible &&
      mrHud.mode !== 'platform'
    );
    const m = hideControls
      ? 'hidden'
      : isAirshipRiding
        ? 'airship'
        : isMonorailRiding
          ? 'monorail'
          : mode === 'drive'
            ? 'drive'
            : mode === 'ride'
              ? 'ride'
              : 'foot';
    if (m === lastCtrlMode) return;
    lastCtrlMode = m;
    document.body.dataset.vehicleKeys = m==='drive'||m==='ride' ? '1' : '0';
    if (m === 'hidden') {
      controlsEl.hidden = true;
      controlsEl.innerHTML = '';
      cachedMrMusicBtns = [];
      cachedCtrlViewBtns = [];
      refreshCachedControlBtns();
      return;
    }
    controlsEl.hidden = false;
    const cursorKey = getCursorUnlockKeyLabel();
    const groups =
      m === 'airship'
        ? [
            ['V', '第一视角', 'view'],
            ['F', '下艇', 'mr-interact'],
            ['P', '航拍', 'photo'],
            [cursorKey, '鼠标', 'cursor-unlock'],
          ]
        : m === 'monorail'
        ? [
            ['WASD', '车内漫步', ''],
            ['F', '靠站下车', 'mr-interact'],
            ['V', '第一视角', 'view'],
            ['R', '云轨音乐', 'mr-music'],
            ['P', '航拍', 'photo'],
            [cursorKey, '鼠标', 'cursor-unlock'],
          ]
        : m === 'drive'
        ? [
            ['W/S', '油门刹车', ''],
            ['A/D', '转向', ''],
            ['Shift', '加速冲刺', 'boost'],
            ['Space', '手刹漂移', ''],
            ['Q/H', '喇叭', ''],
            ['R', '脱困', 'unstuck'],
            [cursorKey, '鼠标', 'cursor-unlock'],
          ]
        : m === 'ride'
          ? [
              ['W/S', '油门', ''],
              ['A/D', '转向', ''],
              ['Shift', '加速冲刺', 'boost'],
              ['Space', '翘头', ''],
              ['Q/H', '喇叭', ''],
              ['R', '脱困', 'unstuck'],
              [cursorKey, '鼠标', 'cursor-unlock'],
            ]
          : [
              ['WASD', '移动', ''],
              ['U', '车库', 'garage'],
              ['B', '生活中心', 'lifestyle'],
              ['P', '航拍', 'photo'],
              ['K', '排行', 'leaderboard'],
              ['Tab', '表情', 'emote'],
              ['V', '视角', 'view'],
              [cursorKey, '鼠标', 'cursor-unlock'],
            ];
    controlsEl.innerHTML = groups
      .map(
        ([k, lbl, act]) =>
          `<button type="button" class="ctrl-item"${act ? ` data-act="${act}"` : ''}><kbd>${k}</kbd><span>${lbl}</span></button>`
      )
      .join('<span class="ctrl-sep"></span>');
    cachedMrMusicBtns = Array.from(controlsEl.querySelectorAll('[data-act="mr-music"]'));
    cachedCtrlViewBtns = Array.from(controlsEl.querySelectorAll('[data-act="view"]'));
    refreshCachedControlBtns();
  }
  renderControlsBar('foot');

  // 底部动态交互提示胶囊 (#interact-tip)
  const promptEl = document.createElement('div');
  promptEl.id = 'interact-tip';
  promptEl.className = 'hidden';
  promptEl.setAttribute('aria-live', 'polite');
  document.body.appendChild(promptEl);
  const releaseActionRows=observeActions({keys:controlsEl,tip:promptEl});
  let promptHasContent = false;
  let receiptOpen = false;
  let rushSetupOpen = false;
  let rushResultOpen = false;
  let schoolModalOpen = false;
  let couponWallet = null;
  let o2oEnabled = false;

  function isAnyModalOpen() {
    return Boolean(
      (menu && !menu.hidden) ||
        (mapOv && !mapOv.hidden) ||
        receiptOpen ||
        rushSetupOpen ||
        rushResultOpen ||
        schoolModalOpen ||
        couponWallet?.isOpen()
    );
  }

  function syncBodyTipFlag(active) {
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.hudTip = active ? '1' : '0';
    }
  }

  function isTouchHudActive() {
    return Boolean(typeof document !== 'undefined' && document.body?.classList?.contains('lz-touch-active'));
  }

  function resolveInteractTipAction(it) {
    if (!it || !it.key) return '';
    const k = String(it.key).trim().toUpperCase();
    const lbl = String(it.label || '');
    if (k === 'L') return 'headlights';
    if (k === 'X') return 'hazards';
    if (k === 'V') return 'view';
    if (k === '1-4' || k === '1-2') return 'seat';
    if (k === 'SPACE' || k === 'W / SPACE') return 'jump';
    if (k === 'C') return 'crouch';
    if (k === 'G / E' || k === 'G') {
      if (/换座/.test(lbl)) return 'seat';
      return 'accessory';
    }
    if (k === 'E') {
      if (/扶起|扶车/.test(lbl)) return 'pickup';
      if (/出摊|收摊|尾板|天幕|尾厢|Motocompo|展开|收起|收回/i.test(lbl)) return 'accessory';
      return 'mount';
    }
    return '';
  }

  promptEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-it-act]');
    if (!btn) return;
    e.stopPropagation();
    sfx()?.playUiClick?.();
    const act = btn.dataset.itAct;
    if (act === 'mount') {
      if (typeof player?.triggerTouchVehicleAction === 'function') player.triggerTouchVehicleAction();
      else dispatchHudKey('KeyE');
    } else if (act === 'accessory') {
      if (typeof player?.triggerParkedAccessory === 'function') player.triggerParkedAccessory();
      else dispatchHudKey('KeyG');
    } else if (act === 'pickup') {
      if (typeof player?.triggerPickupTippedBike === 'function') player.triggerPickupTippedBike();
      else if (typeof player?.triggerTouchVehicleAction === 'function') player.triggerTouchVehicleAction();
      else dispatchHudKey('KeyE');
    } else if (act === 'headlights') {
      player?.toggleHeadlights?.();
    } else if (act === 'hazards') {
      player?.toggleHazards?.();
    } else if (act === 'seat') {
      if (typeof player?.cycleCarSeat === 'function') player.cycleCarSeat();
      else player?.switchSeat?.();
    } else if (act === 'view') {
      doAct('view');
    } else if (act === 'jump') {
      if (typeof player?.setTouchKey === 'function') {
        player.setTouchKey('Space', true);
        setTimeout(() => player.setTouchKey?.('Space', false), 60);
      } else dispatchHudKey('Space');
    } else if (act === 'crouch') {
      if (typeof player?.setTouchKey === 'function') {
        player.setTouchKey('KeyC', true);
        setTimeout(() => player.setTouchKey?.('KeyC', false), 60);
      } else dispatchHudKey('KeyC');
    }
  });

  function renderPrompt(data) {
    const items = normalizePromptItems(data);
    if (!items.length) {
      promptHasContent = false;
      promptEl.classList.remove('show');
      promptEl.classList.add('hidden');
      syncBodyTipFlag(false);
      return;
    }
    promptHasContent = true;
    const touchOn = isTouchHudActive();
    promptEl.innerHTML = items
      .map((it) => {
        const act = resolveInteractTipAction(it);
        let lblTxt = it.label || '';
        if (touchOn && lblTxt) {
          lblTxt = lblTxt.replace(/按\s*[A-Za-z]\s*/g, '点击');
        }
        const inner = `${it.key ? `<span class="it-key">${escapeHtml(it.key)}</span>` : ''}${lblTxt ? `<span>${escapeHtml(lblTxt)}</span>` : ''}`;
        if (act) {
          return `<button type="button" class="it-item it-btn${it.accent ? ' accent' : ''}" data-it-act="${act}">${inner}</button>`;
        }
        return `<span class="it-item${it.accent ? ' accent' : ''}">${inner}</span>`;
      })
      .join('<span class="it-sep"></span>');
    const hideNow = hidden || !visible || player.photo || isAnyModalOpen();
    promptEl.classList.toggle('hidden', hideNow);
    syncBodyTipFlag(!hideNow);
    if (hideNow) {
      promptEl.classList.remove('show');
      return;
    }
    requestAnimationFrame(() => {
      if (promptHasContent && !hidden && visible && !player.photo && !isAnyModalOpen()) {
        promptEl.classList.add('show');
        syncBodyTipFlag(true);
      }
    });
  }

  // 室内外统一防重叠交互胶囊栈 (#lz-prompt-stack：独立 [Q] 摆摊上餐 + 主 [F] + 副 [J] 伴行萌宠，Flex 列排 10px 间距零遮挡)
  const promptStackEl = document.createElement('div');
  promptStackEl.id = 'lz-prompt-stack';
  document.body.appendChild(promptStackEl);

  const stallPromptEl = document.createElement('button');
  stallPromptEl.type = 'button';
  stallPromptEl.id = 'lz-stall-prompt';
  stallPromptEl.hidden = true;
  stallPromptEl.setAttribute('aria-live', 'polite');
  promptStackEl.appendChild(stallPromptEl);

  const interactPromptEl = document.createElement('button');
  interactPromptEl.type = 'button';
  interactPromptEl.id = 'lz-interact-prompt';
  interactPromptEl.hidden = true;
  interactPromptEl.setAttribute('aria-live', 'polite');
  promptStackEl.appendChild(interactPromptEl);

  const petPromptEl = document.createElement('button');
  petPromptEl.type = 'button';
  petPromptEl.id = 'lz-pet-prompt';
  petPromptEl.hidden = true;
  petPromptEl.setAttribute('aria-live', 'polite');
  promptStackEl.appendChild(petPromptEl);

  let activePromptNpc = null;
  stallPromptEl.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    onStallServeInteract?.();
  });
  interactPromptEl.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    const handled = onExtraInteract ? onExtraInteract() : indoorManager?.triggerNearby?.(player.position);
    if (!handled && activePromptNpc) {
      onTalkToNpc?.(activePromptNpc);
    }
  });
  petPromptEl.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    onSecondaryPetInteract?.();
  });

  // 官方全城跑马灯广播控制器 (#lz-ops-marquee，高于校园 PA 视觉优先级)
  const opsMarqueeEl = root.querySelector('[data-ops-marquee]');
  const opsMarqueeBadgeEl = root.querySelector('[data-om-badge]');
  const opsMarqueeTrackEl = root.querySelector('[data-om-track]');
  const opsMarqueeInnerEl = root.querySelector('[data-om-inner]');
  const opsMarqueeTitleEl = root.querySelector('[data-om-title]');
  const opsMarqueeContentEl = root.querySelector('[data-om-content]');
  let opsMarqueeFadeTimer = 0;
  let opsMarqueeHideTimer = 0;
  let opsMarqueeActive = false;

  function clearOpsMarquee() {
    if (opsMarqueeFadeTimer) clearTimeout(opsMarqueeFadeTimer);
    if (opsMarqueeHideTimer) clearTimeout(opsMarqueeHideTimer);
    opsMarqueeFadeTimer = 0;
    opsMarqueeHideTimer = 0;
    opsMarqueeActive = false;
    if (opsMarqueeEl) {
      opsMarqueeEl.hidden = true;
      opsMarqueeEl.classList.remove('fading');
    }
    if (opsMarqueeInnerEl) {
      opsMarqueeInnerEl.classList.remove('scrolling');
      opsMarqueeInnerEl.style.removeProperty('--om-scroll-dist');
      opsMarqueeInnerEl.style.removeProperty('--om-scroll-dur');
    }
  }

  function showOpsMarquee({ badge = '全城广播', title = '', content = '', durationSec = 12 } = {}) {
    const cleanContent = String(content || '').trim();
    const cleanTitle = String(title || '').trim();
    if (!opsMarqueeEl || (!cleanContent && !cleanTitle)) return;
    clearOpsMarquee();
    // 官方跑马灯优先级高于校园 PA，展示时立刻让路避免重叠
    clearCampusBroadcast();
    opsMarqueeActive = true;
    if (opsMarqueeBadgeEl) opsMarqueeBadgeEl.textContent = String(badge || '全城广播').trim() || '全城广播';
    if (opsMarqueeTitleEl) {
      opsMarqueeTitleEl.textContent = cleanTitle;
      opsMarqueeTitleEl.hidden = !cleanTitle;
    }
    if (opsMarqueeContentEl) {
      opsMarqueeContentEl.textContent = cleanContent || cleanTitle;
    }
    opsMarqueeEl.classList.remove('fading');
    opsMarqueeEl.hidden = false;
    const ms = Math.max(4000, Math.min(120000, Math.round((Number(durationSec) || 12) * 1000)));
    requestAnimationFrame(() => {
      if (!opsMarqueeActive || !opsMarqueeTrackEl || !opsMarqueeInnerEl) return;
      const trackW = opsMarqueeTrackEl.clientWidth || 0;
      const innerW = opsMarqueeInnerEl.scrollWidth || 0;
      const overflow = innerW - trackW;
      if (overflow > 16) {
        const scrollDurSec = Math.max(6, Math.min(24, overflow / 55 + 3));
        opsMarqueeInnerEl.style.setProperty('--om-scroll-dist', `${-Math.ceil(overflow + 18)}px`);
        opsMarqueeInnerEl.style.setProperty('--om-scroll-dur', `${scrollDurSec.toFixed(1)}s`);
        opsMarqueeInnerEl.classList.add('scrolling');
      }
    });
    opsMarqueeFadeTimer = setTimeout(() => {
      opsMarqueeEl.classList.add('fading');
    }, Math.max(800, ms - 380));
    opsMarqueeHideTimer = setTimeout(() => {
      clearOpsMarquee();
    }, ms);
  }

  // 全校广播横幅控制器 (#lz-pa-banner)
  const paBannerEl = root.querySelector('[data-pa-banner]');
  const paSchoolEl = root.querySelector('[data-pa-school]');
  const paMsgEl = root.querySelector('[data-pa-msg]');
  let paBannerFadeTimer = 0;
  let paBannerHideTimer = 0;

  function clearCampusBroadcast() {
    if (paBannerFadeTimer) clearTimeout(paBannerFadeTimer);
    if (paBannerHideTimer) clearTimeout(paBannerHideTimer);
    paBannerFadeTimer = 0;
    paBannerHideTimer = 0;
    if (paBannerEl) {
      paBannerEl.hidden = true;
      paBannerEl.classList.remove('fading');
    }
  }

  function showCampusBroadcast({ schoolName = '柳州校园广播站', message = '', durationMs = 6800 } = {}) {
    if (!paBannerEl || !message || opsMarqueeActive) return;
    clearCampusBroadcast();
    if (paSchoolEl) paSchoolEl.textContent = String(schoolName || '校园广播');
    if (paMsgEl) paMsgEl.textContent = String(message);
    paBannerEl.classList.remove('fading');
    paBannerEl.hidden = false;
    const ms = Math.max(2400, Number(durationMs) || 6800);
    paBannerFadeTimer = setTimeout(() => {
      paBannerEl.classList.add('fading');
    }, ms - 400);
    paBannerHideTimer = setTimeout(() => {
      paBannerEl.hidden = true;
      paBannerEl.classList.remove('fading');
    }, ms);
  }

  // 校园互动弹窗 (#lz-school-modal：黑板自由写字涂鸦 + 校园全校广播喊话)
  const CHALK_SWATCHES = [
    { id: 'white', label: '粉笔白', color: '#f5f6ee' },
    { id: 'yellow', label: '奶黄粉笔', color: '#ffe680' },
    { id: 'pink', label: '樱花粉笔', color: '#ffadc6' },
    { id: 'cyan', label: '天青粉笔', color: '#8be4ff' },
    { id: 'lime', label: '电光青柠', color: '#ccf73a' },
  ];
  const BLACKBOARD_PRESETS = [
    '距离高考还有 100 天 · 柳州学子加油！',
    '下课冲食堂！老牌螺蛳粉加鸭脚加炸蛋！',
    '青春不散场 · 我们在柳江边等你',
    '值日生：全班同学 · 记得擦黑板哦',
    '班主任在后门窗户看着你呢！',
  ];
  const BROADCAST_PRESETS = [
    '同学们请注意，今天全体放假去嗦粉！',
    '请高三（1）班班长立即到教务处领取螺蛳粉加蛋券！',
    '全体同学请做好眼保健操，第一节揉天应穴……',
    '校园广播站点歌时间：一首《晴天》送给天台吹风的你！',
    '放学铃声即将响起，请有序离校，骑车记得戴头盔！',
  ];

  const schoolModalEl = document.createElement('div');
  schoolModalEl.id = 'lz-school-modal';
  schoolModalEl.hidden = true;
  schoolModalEl.innerHTML = `
    <div class="sm-card" role="dialog" aria-modal="true">
      <div class="sm-head">
        <div class="sm-head-l">
          <span class="sm-badge" data-sm-badge>${ICON.chalk}<span>黑板写字</span></span>
          <span class="sm-title" data-sm-title>柳州高中 · 高三（1）班黑板</span>
        </div>
        <button type="button" class="sm-close" data-sm-close title="关闭 (Esc)">${ICON.close}</button>
      </div>
      <div class="sm-body">
        <div class="sm-board-preview" data-sm-preview></div>
        <div class="sm-pa-strip" data-sm-pa-strip hidden>
          <span>全校高音喇叭已就绪 · 广播声将传遍操场与教学楼</span>
          <span class="sm-pa-onair">ON AIR</span>
        </div>
        <textarea class="sm-textarea" data-sm-input maxlength="120" placeholder="输入你想写的话…"></textarea>
        <div class="sm-row" data-sm-chalk-row>
          <span class="sm-lbl">粉笔颜色</span>
          <div class="sm-swatches" data-sm-swatches>
            ${CHALK_SWATCHES.map(
              (c, idx) =>
                `<button type="button" class="sm-swatch${idx === 0 ? ' active' : ''}" data-sm-color="${c.color}" title="${c.label}" style="background:${c.color}"></button>`
            ).join('')}
          </div>
        </div>
        <div class="sm-lbl" data-sm-preset-lbl>快捷灵感模板</div>
        <div class="sm-presets" data-sm-presets></div>
      </div>
      <div class="sm-foot">
        <button type="button" class="sm-btn" data-sm-reset hidden>恢复校训</button>
        <button type="button" class="sm-btn accent" data-sm-bell hidden>${ICON.bell}<span>拉响下课铃</span></button>
        <button type="button" class="sm-btn" data-sm-cancel>取消</button>
        <button type="button" class="sm-btn primary" data-sm-submit>写上黑板</button>
      </div>
    </div>`;
  document.body.appendChild(schoolModalEl);

  const smBadgeEl = schoolModalEl.querySelector('[data-sm-badge]');
  const smTitleEl = schoolModalEl.querySelector('[data-sm-title]');
  const smPreviewEl = schoolModalEl.querySelector('[data-sm-preview]');
  const smPaStripEl = schoolModalEl.querySelector('[data-sm-pa-strip]');
  const smInputEl = schoolModalEl.querySelector('[data-sm-input]');
  const smChalkRowEl = schoolModalEl.querySelector('[data-sm-chalk-row]');
  const smSwatchesEl = schoolModalEl.querySelector('[data-sm-swatches]');
  const smPresetsEl = schoolModalEl.querySelector('[data-sm-presets]');
  const smResetBtn = schoolModalEl.querySelector('[data-sm-reset]');
  const smBellBtn = schoolModalEl.querySelector('[data-sm-bell]');
  const smSubmitBtn = schoolModalEl.querySelector('[data-sm-submit]');

  let schoolModalCtx = null;
  let schoolModalColor = CHALK_SWATCHES[0].color;

  function syncSchoolModalPreview() {
    if (!smPreviewEl || !smInputEl) return;
    const val = smInputEl.value.trim();
    smPreviewEl.textContent = val || '（在此预览黑板粉笔字效果）';
    smPreviewEl.style.color = schoolModalColor;
  }

  function setSchoolModalColor(hex) {
    schoolModalColor = hex || CHALK_SWATCHES[0].color;
    smSwatchesEl?.querySelectorAll('[data-sm-color]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.smColor === schoolModalColor);
    });
    syncSchoolModalPreview();
  }

  function closeSchoolModal({ unlockInput = true } = {}) {
    if (!schoolModalOpen && schoolModalEl.hidden) return;
    schoolModalOpen = false;
    schoolModalEl.hidden = true;
    schoolModalCtx = null;
    if (unlockInput) player.setInputLocked(false);
    refreshVisibility();
  }

  function openSchoolModal({
    mode = 'blackboard',
    school = null,
    currentText = '',
    currentColor = '#f5f6ee',
    onSubmit = null,
    onClear = null,
    onRingBell = null,
  } = {}) {
    const isBoard = mode !== 'broadcast';
    const schoolName = school?.name || '柳州公办校园';
    schoolModalCtx = { mode: isBoard ? 'blackboard' : 'broadcast', school, onSubmit, onClear, onRingBell };
    schoolModalOpen = true;
    schoolModalEl.hidden = false;
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch {}
    }
    player.setInputLocked(true);

    if (smBadgeEl) {
      smBadgeEl.innerHTML = isBoard ? `${ICON.chalk}<span>黑板写字</span>` : `${ICON.megaphone}<span>校园广播站</span>`;
    }
    if (smTitleEl) {
      smTitleEl.textContent = isBoard ? `${schoolName} · 教室黑板涂鸦` : `${schoolName} · 全校广播喊话`;
    }
    if (smPreviewEl) smPreviewEl.hidden = !isBoard;
    if (smPaStripEl) smPaStripEl.hidden = isBoard;
    if (smChalkRowEl) smChalkRowEl.hidden = !isBoard;
    if (smResetBtn) smResetBtn.hidden = !isBoard;
    if (smBellBtn) smBellBtn.hidden = isBoard;
    if (smSubmitBtn) smSubmitBtn.textContent = isBoard ? '写上黑板' : '全校喊话广播';
    if (smInputEl) {
      smInputEl.maxLength = isBoard ? 120 : 90;
      smInputEl.placeholder = isBoard
        ? '在黑板上写下青春留言、值日表或高考倒计时…'
        : '输入广播台词，按下发送即可响彻全校操场…';
      smInputEl.value = currentText || (isBoard ? '' : BROADCAST_PRESETS[0]);
    }
    setSchoolModalColor(currentColor || CHALK_SWATCHES[0].color);
    const presets = isBoard ? BLACKBOARD_PRESETS : BROADCAST_PRESETS;
    if (smPresetsEl) {
      smPresetsEl.innerHTML = presets
        .map((txt, idx) => `<button type="button" class="sm-preset" data-sm-preset="${idx}">${escapeHtml(txt)}</button>`)
        .join('');
    }
    syncSchoolModalPreview();
    refreshVisibility();
    requestAnimationFrame(() => {
      try {
        smInputEl?.focus();
        smInputEl?.setSelectionRange(smInputEl.value.length, smInputEl.value.length);
      } catch {}
    });
  }

  smInputEl?.addEventListener('input', syncSchoolModalPreview);
  smInputEl?.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') return;
    if ((e.metaKey || e.ctrlKey) && e.code === 'Enter') {
      e.preventDefault();
      smSubmitBtn?.click();
      return;
    }
    e.stopPropagation();
  });
  smSwatchesEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sm-color]');
    if (!btn) return;
    sfx()?.playUiClick?.();
    setSchoolModalColor(btn.dataset.smColor);
  });
  smPresetsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sm-preset]');
    if (!btn || !schoolModalCtx || !smInputEl) return;
    sfx()?.playUiClick?.();
    const list = schoolModalCtx.mode === 'blackboard' ? BLACKBOARD_PRESETS : BROADCAST_PRESETS;
    const picked = list[Number(btn.dataset.smPreset)];
    if (picked) {
      smInputEl.value = picked;
      syncSchoolModalPreview();
    }
  });
  schoolModalEl.querySelector('[data-sm-close]')?.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    closeSchoolModal({ unlockInput: true });
  });
  schoolModalEl.querySelector('[data-sm-cancel]')?.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    closeSchoolModal({ unlockInput: true });
  });
  schoolModalEl.addEventListener('click', (e) => {
    if (e.target === schoolModalEl) closeSchoolModal({ unlockInput: true });
  });
  smResetBtn?.addEventListener('click', () => {
    if (!schoolModalCtx) return;
    sfx()?.playUiClick?.();
    const cb = schoolModalCtx.onClear;
    closeSchoolModal({ unlockInput: true });
    cb?.();
  });
  smBellBtn?.addEventListener('click', () => {
    if (!schoolModalCtx) return;
    schoolModalCtx.onRingBell?.();
  });
  smSubmitBtn?.addEventListener('click', () => {
    if (!schoolModalCtx) return;
    const text = (smInputEl?.value || '').trim();
    if (!text) {
      toast(schoolModalCtx.mode === 'blackboard' ? '请先输入要写在黑板上的内容' : '请先输入要广播的喊话内容');
      return;
    }
    sfx()?.playUiClick?.();
    const cb = schoolModalCtx.onSubmit;
    const color = schoolModalColor;
    closeSchoolModal({ unlockInput: true });
    cb?.({ text, color });
  });

  function mountCouponWallet() {
    return createCouponWallet({
      authClient, progressStore, icon: ICON.shop, sfx, toast,
      onOpen() {
        if (!menu.hidden) openMenu(false);
        if (!mapOv.hidden) openMap(false);
        player.setInputLocked?.(true);
      },
      onClose() {
        player.setInputLocked?.(isAnyModalOpen() || Boolean(extraModalChecker?.()));
      },
    });
  }
  const openO2OCouponsModal = () => couponWallet?.open();
  const closeO2OCouponsModal = () => couponWallet?.close();
  const syncO2OCouponsFromServer = (options) => couponWallet?.refresh(options);

  // 拍照取景框与底栏
  const photoFrame = document.createElement('div');
  photoFrame.className = 'lz-photo-frame';
  photoFrame.hidden = true;
  photoFrame.innerHTML = `<i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i>`;
  document.body.appendChild(photoFrame);

  const photoBar = document.createElement('div');
  photoBar.className = 'lz-photobar';
  photoBar.hidden = true;
  photoBar.innerHTML = `
    <span class="pb-tag">${ICON.photo}拍照模式</span>
    <span class="pb-hint">拖动旋转 · 滚轮远近 · <kbd>Tab</kbd> 动作 · <kbd>Enter</kbd> 快门 · <kbd>Esc</kbd> 退出</span>
    <button type="button" class="pb-btn" data-pb-act="emote" title="切换动作 (Tab)">动作</button>
    <button type="button" class="pb-btn" data-pb-act="zoom-in" title="拉近镜头">拉近</button>
    <button type="button" class="pb-btn" data-pb-act="zoom-out" title="拉远镜头">拉远</button>
    <button type="button" class="lz-shutter" data-pb-act="shutter" title="拍照 (Enter)" aria-label="拍照快门"></button>
    <button type="button" class="pb-btn exit" data-pb-act="exit" title="退出拍照 (Esc)">退出</button>`;
  document.body.appendChild(photoBar);

  // 拍照预览与高清原图保存弹窗 (#lz-photo-preview)
  let photoPreviewOpen = false;
  let lastCapturedJpeg = '';
  let lastCapturedPng = '';
  const photoPreview = document.createElement('div');
  photoPreview.id = 'lz-photo-preview';
  photoPreview.hidden = true;
  photoPreview.innerHTML = `
    <div class="pp-backdrop" data-pp-retake></div>
    <div class="pp-shell" role="dialog" aria-modal="true" aria-label="拍照预览">
      <div class="pp-head">
        <span class="pp-kicker">LIUZHOU SNAP · 实景成片</span>
        <button type="button" class="pp-close" data-pp-retake>重拍<span class="pp-kbd-hint"> (Esc)</span></button>
      </div>
      <div class="pp-stage">
        <img data-pp-img alt="柳州实景快照" />
        <span class="pp-meta" data-pp-meta>960 × 540 · 实景大片</span>
      </div>
      <div class="pp-actions">
        <button type="button" class="pp-btn pp-btn-lime" data-pp-download>
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3v10"/><path d="m6 9 4 4 4-4"/><path d="M4 16h12"/></svg>
          <span>下载高清原图 (PNG)</span>
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(photoPreview);
  const ppImgEl = photoPreview.querySelector('[data-pp-img]');
  const ppMetaEl = photoPreview.querySelector('[data-pp-meta]');

  function captureScenePngUrl() {
    if (typeof engine?.captureCanvasDataUrl === 'function') {
      return engine.captureCanvasDataUrl('image/png');
    }
    engine?.renderOnce?.();
    const dom = engine?.renderer?.domElement;
    return dom ? dom.toDataURL('image/png') : '';
  }

  function closePhotoPreview() {
    const wasOpen = photoPreviewOpen;
    photoPreviewOpen = false;
    photoPreview.hidden = true;
    lastCapturedPng = '';
    lastCapturedJpeg = '';
    if (ppImgEl) ppImgEl.removeAttribute('src');
    if (!wasOpen) return;
    photoBar.hidden = !player.photo;
    photoFrame.hidden = !player.photo;
  }

  function openPhotoPreview() {
    sfx()?.playCameraShutter?.();
    const dom = engine?.renderer?.domElement;
    try {
      lastCapturedPng = captureScenePngUrl();
      lastCapturedJpeg = lastCapturedPng;
    } catch {
      lastCapturedPng = '';
      lastCapturedJpeg = '';
    }
    if (!lastCapturedPng) {
      toast('截图失败，请重试');
      return;
    }
    if (ppImgEl) ppImgEl.src = lastCapturedPng;
    if (ppMetaEl) {
      const w = dom?.width || window.innerWidth;
      const h = dom?.height || window.innerHeight;
      ppMetaEl.textContent = `${w} × ${h} · 高清原图 PNG`;
    }
    photoPreviewOpen = true;
    photoPreview.hidden = false;
    photoBar.hidden = true;
    photoFrame.hidden = true;
  }

  photoPreview.addEventListener('click', (e) => {
    if (e.target.closest('[data-pp-retake]')) {
      sfx()?.playUiClick?.();
      closePhotoPreview();
      return;
    }
    if (e.target.closest('[data-pp-download]')) {
      sfx()?.playUiClick?.();
      const a = document.createElement('a');
      const d = new Date();
      a.download = `网上柳州_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.png`;
      a.href = lastCapturedPng || lastCapturedJpeg;
      a.click();
      toast('照片已保存');
      return;
    }
  });

  window.addEventListener(
    'keydown',
    (e) => {
      if (photoPreviewOpen) {
        if (e.code === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          closePhotoPreview();
          return;
        }
        if (e.code === 'Enter' && !e.repeat) {
          e.preventDefault();
          e.stopImmediatePropagation();
          photoPreview.querySelector('[data-pp-download]')?.click();
          return;
        }
        return;
      }
      if (player.photo && e.code === 'Enter' && !e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openPhotoPreview();
      }
    },
    hudCaptureOpts
  );

  photoBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pb-act]');
    if (!btn) return;
    e.stopPropagation();
    const act = btn.dataset.pbAct;
    if (act === 'shutter') {
      openPhotoPreview();
    } else if (act === 'exit') {
      sfx()?.playUiClick?.();
      player?.setPhoto?.(false);
    } else if (act === 'emote') {
      sfx()?.playUiClick?.();
      doAct('emote');
    } else if (act === 'zoom-in') {
      sfx()?.playUiClick?.();
      player?.adjustPhotoZoom?.(0.84);
    } else if (act === 'zoom-out') {
      sfx()?.playUiClick?.();
      player?.adjustPhotoZoom?.(1.18);
    }
  });

  // Esc 全屏三栏暂停菜单 (#game-menu)
  const menu = document.createElement('div');
  menu.id = 'game-menu';
  menu.className = 'lz-overlay';
  menu.hidden = true;
  const keyHints = [
    ['W A S D', '移动 / 骑行与驾车'],
    ['Shift', '冲刺 / 加速档'],
    ['Shift + C', '奔跑冲刺滑铲（可钻过障碍与旋转横杆）'],
    ['Space', '跳跃 / 翻越矮墙 / 攀爬围墙 / 漂移 / 翘头'],
    ['E', '上车 / 下车（车旁按 G 或尾门区按 E 展开天幕 / 出摊营业）'],
    ['F', '场景互动（对话 / 钓鱼 / 电玩城 / 观景望远镜 / 进门）'],
    ['U', '打开柳州车库（浏览、购买与召唤全部座驾）'],
    ['L', '开关车灯 / AE86 跳灯'],
    ['X', '开关双闪警示灯（车内/下车临时停靠可用）'],
    ['G', '车辆车外功能（展开天幕 / 出摊 / 开尾厢）/ 车内换座'],
    ['Y', '申请上车 / 搭车（收到上车申请时优先同意）'],
    ['O', '打赏街头卖艺艺人（¥10 柳币）'],
    ['J', '步行抚摸伴行萌宠'],
    ['B', '生活中心 · 柳州手记、潮牌、安居、萌宠与船坞'],
    ['K', '打开全城真实排行榜（含龙城豪气榜 / 百万身价榜）'],
    ['I', '打开我的好友（好友列表 / 私聊 / 邀请串门 / 登船游江）'],
    ['N', '打开系统邮件箱与奖励附件（有上车申请时优先拒绝）'],
    ['Q', '摆摊现做上餐（步行专属，不与 F 抢键）/ 载具喇叭（驾车时）'],
    ['C', '蹲下 / 起身'],
    ['Tab', '表情动作轮盘'],
    ['V', '第一 / 第三人称'],
    ['P', '高空航拍无人机（未拥有时打开 3D 无人机展厅；已拥有按 P 随时起飞航拍）'],
    ['M', '全城扫描大地图（含龙城云轨 8 站快传）'],
    ['R', '安全脱困 / 云轨乘车时开关治愈电钢音乐'],
    ['H', '隐藏 / 显示界面'],
    [getCursorUnlockKeyLabel(), '唤出鼠标指针（全屏下不退出全屏）'],
    ['Alt + T / Y / O', '作者专属 · 切换全城时段 / 天气 / 午夜里世界', true],
  ];
  menu.innerHTML = `
    <div class="gm-top-wrap">
      <header class="gm-header">
        <div>
          <div class="gm-kicker">LIUZHOU ONLINE / OPTIONS</div>
          <div class="gm-title">暂停与系统设置</div>
        </div>
        <button type="button" class="gm-close" data-m="resume"><kbd>Esc</kbd>返回游戏</button>
      </header>
      <div class="gm-rush-exit-banner" data-gm-rush-banner hidden>
        <div class="gm-rush-exit-info">
          <span class="gm-rush-exit-tag" data-gm-rush-tag>LIVE · 冲关进行中</span>
          <b data-gm-rush-title>正在参与《男生女生向前冲》水上闯关</b>
          <small data-gm-rush-sub>可退出本轮回到起跑平台（北侧木栈桥直通岸边），或直接一键返回风情港岸边</small>
        </div>
        <div class="gm-rush-exit-actions">
          <button type="button" class="gm-rush-exit-btn" data-m="abortRiverRush" data-gm-rush-abort>退出《男生女生向前冲》</button>
          <button type="button" class="gm-rush-exit-btn shore" data-m="exitRiverRushShore" data-gm-rush-shore>直接返回岸边</button>
        </div>
      </div>
    </div>

    <div class="gm-body">
      <nav class="gm-tabs">
        <button type="button" class="gm-tab active" data-gm-tab="overview"><span>01</span>漫游操作</button>
        <button type="button" class="gm-tab" data-gm-tab="graphics"><span>02</span>画面与音频</button>
        <button type="button" class="gm-tab" data-gm-tab="keys"><span>03</span>按键说明</button>
      </nav>

      <section class="gm-panel">
        <div class="gm-pane" data-gm-pane="overview">
          <div class="gm-asset-card" data-gm-asset-card>
            <div class="gm-asset-head">
              <span class="gm-asset-kicker">${ICON.wealth}<span>龙城市民身价资产</span></span>
              <div class="gm-asset-badges">
                <span class="gm-asset-lv" data-gm-nw-lv>Lv.1 · 全玩法收益 +0%</span>
                <span class="gm-asset-tier" data-gm-nw-tier>柳州新市民</span>
              </div>
            </div>
            <div class="gm-asset-body">
              <div class="gm-asset-main">
                <div class="gm-asset-total-box">
                  <small>总身价 2.0（8 档市民阶层 · 最高 ¥1,000,000）</small>
                  <b class="gm-asset-total" data-gm-nw-total>¥${STARTING_COINS}</b>
                </div>
                <div class="gm-asset-parts">
                  <div class="gm-asset-part"><span>现金柳币</span><b data-gm-nw-coins>¥${STARTING_COINS}</b></div>
                  <div class="gm-asset-part"><span>车库与潮改</span><b data-gm-nw-garage>¥0</b></div>
                  <div class="gm-asset-part"><span>房产与摆件</span><b data-gm-nw-decor>¥0</b></div>
                  <div class="gm-asset-part"><span>潮牌与萌宠</span><b data-gm-nw-wardrobe>¥0</b></div>
                  <div class="gm-asset-part"><span>船坞与装备</span><b data-gm-nw-watercraft>¥0</b></div>
                </div>
              </div>
              <div class="gm-asset-prog">
                <div class="gm-asset-prog-row">
                  <span data-gm-nw-next>下一阶层 · 街头主理人</span>
                  <b data-gm-nw-prog-txt>¥${STARTING_COINS} / ¥5,000 (12%)</b>
                </div>
                <div class="gm-asset-track"><div class="gm-asset-fill" data-gm-nw-fill style="width:12%"></div></div>
              </div>
            </div>
          </div>

          <div class="gm-sec-title">QUICK ACTIONS · 快捷操作</div>
          <div class="gm-act-grid">
            <button type="button" class="gm-act-btn" data-m="home"><b>回到主宅</b><small>柳江湾景公寓 1802 室 · 一键直达</small></button>
            <button type="button" class="gm-act-btn" data-m="unstuck"><b>安全脱困</b><small>移至附近开阔可行走地面</small></button>
            ${onDispatch ? `<button type="button" class="gm-act-btn" data-m="trades"><b>${ICON.stall}龙城百业 (5)</b><small>跑外卖、开网约车、摆摊和赶场</small></button>` : ''}
            <button type="button" class="gm-act-btn" data-m="friends"><b>${ICON.friends}<span>我的好友</span><span class="gm-mail-pill" data-gm-friends-badge hidden>0</span></b><small>查看在线好友、1v1 私聊与一键串门/登船 (I)</small></button>
            <button type="button" class="gm-act-btn" data-m="o2oCoupons" hidden><b>${ICON.shop}<span>我的 O2O 优惠券</span><span class="gm-mail-pill" data-gm-coupons-badge hidden>0</span></b><small>查看并复制已领合作门店核销码（LZCP-…）</small></button>
            <button type="button" class="gm-act-btn" data-m="mail"><b>系统邮件 <span class="gm-mail-pill" data-gm-mail-badge hidden>0</span></b><small>查收靓号成交凭证与系统奖励</small></button>
            <button type="button" class="gm-act-btn" data-m="announcements"><b>更新公告</b><small>查看最新大版本更新速报与官方公告</small></button>
            <button type="button" class="gm-act-btn" data-m="report"><b>举报 / 反馈</b><small>举报违规玩家或提交异常反馈</small></button>
          </div>
          <div class="gm-account-card" data-gm-account hidden>
            <div class="gm-sec-title" style="margin-bottom:0">RESIDENT ACCOUNT · 居民账号与好友邀请</div>
            <div class="gm-acc-row">
              <div class="gm-acc-user">当前账号：<span data-gm-acc-user>@resident</span><em class="gm-author-badge" data-gm-author-badge hidden>作者 · 无限柳币</em></div>
              <div class="gm-acc-id" data-gm-acc-id>居民编号 45020220260001</div>
            </div>
            <div class="gm-rename-bar" data-gm-rename-bar hidden>
              <div class="gm-rename-txt">免费改名机会：<b data-gm-rename-cnt>1</b> 次<small>原昵称已被合规治理重置，可免费重设一次文明昵称</small></div>
              <button type="button" class="gm-rename-btn" data-gm-open-rename>立即改名</button>
            </div>
            <div class="gm-secq-bar" data-gm-secq-bar>
              <div class="gm-secq-head">
                <div class="gm-secq-txt">账号密保：<b class="unset" data-gm-secq-status>未设置</b><small data-gm-secq-desc>设置后忘记密码可自助找回（免手机验证）</small></div>
                <button type="button" class="gm-secq-btn" data-gm-secq-toggle>立即设置</button>
              </div>
              <div class="gm-secq-form" data-gm-secq-form hidden>
                <select class="gm-secq-sel" data-gm-secq-sel>
                  <option value="你最喜欢的柳州螺蛳粉店或美食？">你最喜欢的柳州螺蛳粉店或美食？</option>
                  <option value="你的母校或小学名字？">你的母校或小学名字？</option>
                  <option value="你最喜欢的车或宠物名字？">你最喜欢的车或宠物名字？</option>
                  <option value="你出生或最难忘的街道/城市？">你出生或最难忘的街道/城市？</option>
                  <option value="__custom__">自定义密保问题…</option>
                </select>
                <input type="text" class="gm-secq-inp" maxlength="60" placeholder="输入自定义密保问题（2–60字）" data-gm-secq-custom hidden />
                <input type="text" class="gm-secq-inp" maxlength="64" autocomplete="off" placeholder="输入密保答案（不区分大小写）" data-gm-secq-ans />
                <input type="password" class="gm-secq-inp" maxlength="64" autocomplete="current-password" placeholder="修改已有密保请输入当前登录密码" data-gm-secq-pwd hidden />
                <div class="gm-secq-err" data-gm-secq-err hidden></div>
                <div class="gm-secq-actions">
                  <button type="button" class="gm-rename-btn" data-gm-secq-save>保存密保</button>
                  <button type="button" class="gm-secq-btn" data-gm-secq-cancel>取消</button>
                </div>
              </div>
            </div>
            <div class="gm-invite-bar" data-gm-invite-bar>
              <div class="gm-invite-txt">好友邀请码：<b data-gm-invite-code>LZ-00000</b><small data-gm-invite-rem>（剩余 3/3 次）</small></div>
              <button type="button" class="gm-copy-btn" data-gm-copy-invite>复制邀请码</button>
            </div>
            <button type="button" class="gm-logout-btn" data-m="logout">退出登录 / 切换账号</button>
          </div>
        </div>

        <div class="gm-pane" data-gm-pane="graphics" hidden>
          <div class="gm-sec-title">DISPLAY &amp; CAMERA · 画面与视野</div>
          <div class="gm-setting-row" data-author-env-ctrl hidden>
            <span>城市时段氛围</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-tod="day">晴昼</button>
              <button type="button" data-gm-tod="sunset">日落</button>
              <button type="button" data-gm-tod="night">蓝调夜景</button>
            </div>
          </div>
          <div class="gm-setting-row" data-author-env-ctrl hidden>
            <span>实时天气状态</span>
            <div class="gm-seg-row gm-weather-row">
              <button type="button" data-gm-weather="clear">晴朗</button>
              <button type="button" data-gm-weather="cloudy">多云</button>
              <button type="button" data-gm-weather="morning_mist">柳江晨雾</button>
              <button type="button" data-gm-weather="light_rain">小雨</button>
              <button type="button" data-gm-weather="heavy_rain">阵雨</button>
              <button type="button" data-gm-weather="rainbow">雨后彩虹</button>
              <button type="button" data-gm-weather="light_snow">小雪</button>
              <button type="button" data-gm-weather="heavy_snow">大雪</button>
              <button type="button" data-gm-weather="snowstorm">风雪</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>渲染画质档位</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-q="mobile">流畅</button>
              <button type="button" data-gm-q="balanced">均衡</button>
              <button type="button" data-gm-q="high">极致</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>日光阴影</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-shadow="1">开启</button>
              <button type="button" data-gm-shadow="0">关闭</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>描边与泛光</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-postfx="1">开启</button>
              <button type="button" data-gm-postfx="0">关闭</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>镜头视野（FOV）</span>
            <div class="gm-fov-ctrl"><input type="range" min="50" max="90" step="1" data-fov><b data-fovv>62°</b></div>
          </div>
          <div class="gm-setting-row">
            <span>触控虚拟按键</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-touch="auto">自动</button>
              <button type="button" data-gm-touch="on">开启</button>
              <button type="button" data-gm-touch="off">关闭</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>全屏沉浸显示</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-fs="1">全屏显示</button>
              <button type="button" data-gm-fs="0">窗口模式</button>
            </div>
          </div>

          <div class="gm-sec-title" style="margin-top:6px">AUDIO · 声音与音量</div>
          <div class="gm-setting-row">
            <span>全局音效开关</span>
            <div class="gm-seg-row">
              <button type="button" data-gm-mute="0">开启音效</button>
              <button type="button" data-gm-mute="1">全部静音</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>柳江电台（BGM）</span>
            <div class="gm-seg-row" data-gm-radio-row>
              <button type="button" data-gm-radio="auto">智能随昼夜</button>
              <button type="button" data-gm-radio="day">晴空轻爵士</button>
              <button type="button" data-gm-radio="chill">日落 Lo-Fi</button>
              <button type="button" data-gm-radio="night">深夜轻音</button>
              <button type="button" data-gm-radio="nature">纯自然无音乐</button>
            </div>
          </div>
          <div class="gm-setting-row">
            <span>主音量（Master）</span>
            <div class="gm-fov-ctrl"><input type="range" min="0" max="100" step="1" data-gm-vol="master"><b data-gm-vol-v="master">80%</b></div>
          </div>
          <div class="gm-setting-row">
            <span>背景音乐（BGM）</span>
            <div class="gm-fov-ctrl"><input type="range" min="0" max="100" step="1" data-gm-vol="bgm"><b data-gm-vol-v="bgm">46%</b></div>
          </div>
          <div class="gm-setting-row">
            <span>载具引擎（Vehicle）</span>
            <div class="gm-fov-ctrl"><input type="range" min="0" max="100" step="1" data-gm-vol="vehicle"><b data-gm-vol-v="vehicle">80%</b></div>
          </div>
          <div class="gm-setting-row">
            <span>环境氛围（Ambient）</span>
            <div class="gm-fov-ctrl"><input type="range" min="0" max="100" step="1" data-gm-vol="ambient"><b data-gm-vol-v="ambient">70%</b></div>
          </div>
          <div class="gm-setting-row">
            <span>动作与玩法音效（SFX）</span>
            <div class="gm-fov-ctrl"><input type="range" min="0" max="100" step="1" data-gm-vol="ui"><b data-gm-vol-v="ui">75%</b></div>
          </div>
        </div>

        <div class="gm-pane" data-gm-pane="keys" hidden>
          <div class="gm-sec-title">CONTROLS · 键鼠操作说明</div>
          <div class="gm-keys-grid">
            ${keyHints.map(([k, desc, authorOnly]) => `<div class="gm-key-row"${authorOnly ? ' data-author-env-ctrl hidden' : ''}><kbd>${k}</kbd><span>${desc}</span></div>`).join('')}
          </div>
        </div>
      </section>

      <aside class="gm-aside">
        <div class="gm-sec-title">SESSION · 漫游状态</div>
        <div class="gm-stat-card"><small>CURRENT LOCATION</small><b data-gm-loc>柳州 · 风情港</b></div>
        <div class="gm-stat-card"><small>CITIZEN PROFILE</small><b data-gm-rider><em>Lv.1</em> · 柳州新市民 · ¥${STARTING_COINS}</b></div>
        <div class="gm-stat-card"><small>EXPLORED DISTANCE</small><b data-gm-dist><em>0.00</em> km</b></div>
        <div class="gm-stat-card"><small>PERFORMANCE</small><b data-fps>60 FPS</b></div>
        <div class="gm-stat-card"><small>GEO COORDINATES</small><b>24.32° N / 109.41° E</b></div>
      </aside>
    </div>

    <footer class="gm-footer">
      <button type="button" class="gm-resume" data-m="resume">继续探索</button>
      <button type="button" class="gm-exit" data-m="title">返回主界面</button>
    </footer>`;
  document.body.appendChild(menu);

  // M 全城高净潮流大地图 (.wmap，Scheme A Apple Maps × 开放世界图册)
  const mapOv = document.createElement('div');
  mapOv.className = 'wmap lz-overlay';
  mapOv.hidden = true;
  mapOv.innerHTML = `
    <div class="wmap-sweep" data-wmap-sweep></div>
    <aside class="wmap-side">
      <div class="wmap-head">
        <div class="wmap-head-top">
          <div class="wmap-kicker">LIUZHOU ATLAS</div>
          <span class="wmap-online-pill" data-wmap-online-pill><i></i><span data-wmap-online-txt>离线漫游</span></span>
        </div>
        <div class="wmap-title">柳州探索地图</div>
        <div class="wmap-cur" data-wmap-cur>当前位置：风情港</div>
      </div>
      <div class="wmap-legend">
        <span class="wmap-leg-item"><i class="wmap-leg-dot group">3</i>点击数字放大</span>
        <span class="wmap-leg-item"><i class="wmap-leg-dot play"></i>游玩</span>
        <span class="wmap-leg-item"><i class="wmap-leg-dot monorail"></i>云轨</span>
        <span class="wmap-leg-item"><i class="wmap-leg-dot wp"></i>目标</span>
      </div>
      <div class="wmap-tabs" data-wmap-tabs>
        <button type="button" class="wmap-tab active" data-wmap-cat="all">全部</button>
        <button type="button" class="wmap-tab" data-wmap-cat="landmark">地标</button>
        <button type="button" class="wmap-tab" data-wmap-cat="play">游玩</button>
        <button type="button" class="wmap-tab" data-wmap-cat="monorail">云轨</button>
        <button type="button" class="wmap-tab" data-wmap-cat="school">名校</button>
        <button type="button" class="wmap-tab" data-wmap-cat="annotation">地名</button>
        <button type="button" class="wmap-tab" data-wmap-cat="bridge">桥梁</button>
        <button type="button" class="wmap-tab" data-wmap-cat="o2o" hidden>福利商户</button>
      </div>
      <div class="wmap-search">
        ${ICON.search}
        <input type="text" aria-label="搜索地图" placeholder="搜地点、桥梁、学校或游玩项目" maxlength="80" data-wmap-q />
        <button type="button" class="wmap-search-clr" data-wmap-q-clr title="清空搜索" hidden>${ICON.close}</button>
      </div>
      <div class="wmap-results" data-wmap-results role="status"></div>
      <div class="wmap-list" data-wmap-list></div>
    </aside>
    <div class="wmap-stage">
      <canvas aria-label="柳州地图，可拖动并缩放"></canvas>
      <button type="button" class="wmap-side-toggle" data-map-act="toggleSide">收起列表</button>
      <button type="button" class="wmap-close" data-map-act="close"><kbd>Esc</kbd>关闭地图</button>
      <div class="wmap-tip">拖动平移 · 滚轮缩放 · 点击查详情 · 右键清目标</div>
      <div class="wmap-ctrls">
        <button type="button" data-map-act="city" title="查看全城">全城</button>
        <button type="button" data-map-act="zoomin" title="放大">${ICON.plus}</button>
        <button type="button" data-map-act="zoomout" title="缩小">${ICON.minus}</button>
        <button type="button" data-map-act="center" title="回到当前位置">${ICON.locate}</button>
        <button type="button" data-map-act="clearwp" class="is-idle" title="清除目标点">${ICON.close}</button>
      </div>
      <div class="wmap-hover-tip" data-wmap-hover hidden></div>
      <div class="wmap-popover" data-wmap-popover hidden></div>
    </div>`;
  document.body.appendChild(mapOv);

  const bigCanvas = mapOv.querySelector('canvas');
  const bg = bigCanvas.getContext('2d');
  const wmapStageEl = mapOv.querySelector('.wmap-stage');
  const listToggle = wmapStageEl.querySelector('[data-map-act="toggleSide"]');
  const atlasControls = wmapStageEl.querySelectorAll('.wmap-side-toggle,.wmap-close,.wmap-tip,.wmap-ctrls');
  let controlBoxes = [];
  const mapClearWpBtn = mapOv.querySelector('[data-map-act="clearwp"]');
  const wmapListEl = mapOv.querySelector('[data-wmap-list]');
  const wmapSearchEl = mapOv.querySelector('[data-wmap-q]');
  const wmapSearchClrEl = mapOv.querySelector('[data-wmap-q-clr]');
  const wmapTabsEl = mapOv.querySelector('[data-wmap-tabs]');
  const wmapPlayerCountEl = mapOv.querySelector('[data-wmap-pcnt]');
  const wmapOnlinePillEl = mapOv.querySelector('[data-wmap-online-pill]');
  const wmapOnlineTxtEl = mapOv.querySelector('[data-wmap-online-txt]');
  const wmapHoverEl = mapOv.querySelector('[data-wmap-hover]');
  const wmapPopoverEl = mapOv.querySelector('[data-wmap-popover]');
  const wmapResultsEl = mapOv.querySelector('[data-wmap-results]');
  const cityBtn = mapOv.querySelector('[data-map-act="city"]');
  let placesRevision = 0;
  let minAtlasScale = 0.05;
  let wmapCategory = 'all';
  let mapAnnotations = [];
  const view = { cx: 0, cz: 0, scale: 0.36 };
  let panAnim = null;
  let lastHitTargets = [];
  let hoveredKey = null;
  let selectedKey = null;
  let selectedItem = null;
  let apiMapPlayers = [];
  let mapPlayersPollTimer = null;
  let mapPlayersFetching = false;
  let mapPlayersAbortCtrl = null;
  let lastOnlineSig = '';
  let bigMapRedrawTimer = 0;
  let bigMapListSyncTimer = 0;
  let bigMapDirty = true;
  let lastBigMapPlayerX = NaN;
  let lastBigMapPlayerZ = NaN;
  let lastBigMapPlayerYaw = NaN;
  let waypoint = null;
  let excursion=null;
  function excursionGuide(){
    return excursion ||= createExcursionGuide(mapOv,{
      close:()=>openMap(false),
      mark:wp=>{
        waypoint=wp;
        syncWaypointToRoadNav(wp);
        locTimer=0;
        miniDirty=true;
        toast('小地图上已标出'+wp.name);
      },
      returnTrip:dest=>{
        if(player.mode!=='foot'){
          toast('请先下车，再搭乘返程专线');
          return;
        }
        teleportOutdoorSafe(dest.x,dest.z,dest.y,{yaw:dest.yaw});
        sfx()?.playTeleport?.();
        toast('已回到风情港西天井');
      },
    });
  }
  let miniPpm = 0.86;

  function routeHexToRgba(hex, alpha = 1) {
    const n = Number.isFinite(hex) ? hex >>> 0 : 0x5ff7d0;
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function syncWaypointToRoadNav(wp) {
    if (!roadNav) return;
    if (missionManager?.getActiveMission?.()) return;
    if (wp && (wp.onSummit || inLiudong(wp.x,wp.z) || inLiudong(player.position.x,player.position.z))) {
      roadNav.clearDestination?.();
      return;
    }
    if (wp && Number.isFinite(wp.x) && Number.isFinite(wp.z)) {
      return roadNav.setDestination?.({
        x: wp.x,
        z: wp.z,
        name: wp.name || '目标点',
        colorHex: 0x62e6ff,
        mode: 'waypoint',
      });
    } else {
      roadNav.clearDestination?.();
    }
  }

  // 已移除无用的 30Hz --hx/--hy 根节点 CSS 变量写入，避免整棵 HUD 子树无效样式重算

  // 动漫径向速度风线层 (#lz-speed-fx；边缘径向动态模糊由 3D WebGL SpeedBlurPass 提供，避免全屏 CSS backdrop-filter 合成重绘)
  // 独立挂载于 body（z-index: 4），H 隐藏 HUD 录屏时仍保持生效，仅在拍照模式或非游玩态隐藏
  const speedFxEl = document.createElement('div');
  speedFxEl.id = 'lz-speed-fx';
  speedFxEl.innerHTML = `<canvas class="lz-sfx-lines"></canvas>`;
  document.body.appendChild(speedFxEl);
  const sfxCanvas = speedFxEl.querySelector('.lz-sfx-lines');
  const sfxCtx = sfxCanvas.getContext('2d');
  const SFX_POOL_SIZE = 36;
  const SFX_LIME_COLOR = '#d9ef97';
  const SFX_WHITE_COLOR = '#f4f8ee';
  const sfxStreaks = Array.from({ length: SFX_POOL_SIZE }, (_, i) => {
    // 均匀环绕 360° 并加入确定性有机抖动，避开底部正中仪表区域过密
    const baseA = (i / SFX_POOL_SIZE) * Math.PI * 2;
    const jitter = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.14;
    return {
      angle: baseA + jitter,
      cosA: Math.cos(baseA + jitter),
      sinA: Math.sin(baseA + jitter),
      life: (i * 0.173) % 1,
      speed: 1.55 + ((i * 37) % 11) * 0.11,
      rInner: 0.40 + ((i * 23) % 9) * 0.014,
      lenBase: 0.13 + ((i * 19) % 7) * 0.018,
      width: 0.85 + ((i * 13) % 5) * 0.24,
      limeSlot: i % 4 === 1,
    };
  });
  let sfxLinesCleared = true;
  let sfxHiddenCached = null;
  let sfxOpacityCached = '';
  let sfxCanvasW = 0;
  let sfxCanvasH = 0;

  function syncSpeedFxSize() {
    const w = Math.max(320, Math.round(window.innerWidth * 0.5));
    const h = Math.max(180, Math.round(window.innerHeight * 0.5));
    if (w !== sfxCanvasW || h !== sfxCanvasH) {
      sfxCanvasW = w;
      sfxCanvasH = h;
      sfxCanvas.width = w;
      sfxCanvas.height = h;
    }
  }

  function resetSpeedFx() {
    if (!sfxLinesCleared) {
      sfxCtx.clearRect(0, 0, sfxCanvas.width, sfxCanvas.height);
      if (sfxOpacityCached !== '0') {
        sfxOpacityCached = '0';
        sfxCanvas.style.opacity = '0';
      }
      sfxLinesCleared = true;
    }
  }

  function updateSpeedFx(dt, sb, boosting, active) {
    const hideFx = !visible || player.photo;
    if (sfxHiddenCached !== hideFx) {
      sfxHiddenCached = hideFx;
      speedFxEl.classList.toggle('hidden', hideFx);
    }
    if (hideFx || !active || sb <= 0.06) {
      resetSpeedFx();
      return;
    }

    syncSpeedFxSize();
    const W = sfxCanvasW;
    const H = sfxCanvasH;
    const cx = W * 0.5;
    const cy = H * 0.48;
    const maxR = Math.hypot(cx, cy);
    sfxCtx.clearRect(0, 0, W, H);
    if (sfxOpacityCached !== '1') {
      sfxOpacityCached = '1';
      sfxCanvas.style.opacity = '1';
    }
    sfxLinesCleared = false;

    const strength = Math.min(1, (sb - 0.06) / 0.94);
    const activeCount = Math.min(SFX_POOL_SIZE, Math.round(10 + strength * (boosting ? 26 : 20)));
    const speedScale = 1.0 + strength * 1.45 + (boosting ? 0.55 : 0);
    const stepDt = Math.min(dt, 0.05);

    sfxCtx.lineCap = 'round';
    for (let i = 0; i < activeCount; i++) {
      const st = sfxStreaks[i];
      st.life += stepDt * st.speed * speedScale;
      if (st.life >= 1) st.life -= Math.floor(st.life);

      const env = Math.sin(st.life * Math.PI);
      if (env <= 0.02) continue;

      const cosA = st.cosA;
      const sinA = st.sinA;
      // 严格保持外圈（半径 > 38%），中心视野完全清爽
      const travel = st.life * 0.24;
      const r0 = Math.max(0.39, st.rInner + travel * 0.65) * maxR;
      const len = (st.lenBase * (0.65 + strength * 0.85 + (boosting ? 0.28 : 0)) * (0.7 + 0.3 * env)) * maxR;
      const rMid = r0 + len * 0.48;
      const r1 = r0 + len;

      const x0 = cx + cosA * r0;
      const y0 = cy + sinA * r0;
      const xm = cx + cosA * rMid;
      const ym = cy + sinA * rMid;
      const x1 = cx + cosA * r1;
      const y1 = cy + sinA * r1;

      const useLime = boosting && st.limeSlot;
      const alpha = env * (0.09 + strength * (useLime ? 0.34 : 0.24));
      sfxCtx.strokeStyle = useLime ? SFX_LIME_COLOR : SFX_WHITE_COLOR;
      sfxCtx.lineWidth = st.width * (0.8 + strength * 0.55);

      // 两段复用固定色值 + globalAlpha 模拟柔和头尾渐变，零 createLinearGradient/字符串分配
      sfxCtx.globalAlpha = alpha * 0.42;
      sfxCtx.beginPath();
      sfxCtx.moveTo(x0, y0);
      sfxCtx.lineTo(xm, ym);
      sfxCtx.stroke();

      sfxCtx.globalAlpha = alpha;
      sfxCtx.beginPath();
      sfxCtx.moveTo(xm, ym);
      sfxCtx.lineTo(x1, y1);
      sfxCtx.stroke();
    }
    sfxCtx.globalAlpha = 1;
  }

  // ---------- 状态 ----------
  let hidden = false;
  let visible = true;
  let lastUnlock = 0;
  let lastPhotoOff = 0;
  document.addEventListener(
    'pointerlockchange',
    () => {
      if (document.pointerLockElement !== engine.renderer.domElement) lastUnlock = performance.now();
    },
    hudListenerOpts
  );
  let gameMin = TOD_START[initTod] ?? TOD_START.day;
  let locTimer = 0;
  let miniPulse = 0;
  let exploredMeters = 0;
  let lastPosX = player.position.x;
  let lastPosZ = player.position.z;
  const stats = { level: 1, money: STARTING_COINS, name: '', apartmentRoom: '柳江湾景公寓 1802 室' };

  const HUD_NET_WORTH_TIERS = NET_WORTH_TIERS_V2;

  function getHudNetWorthSummary(profileArg = null) {
    const summary = progressStore?.getNetWorthSummary?.();
    if (summary && typeof summary === 'object') {
      const coins = Math.max(0, Math.round(Number(summary.coins ?? stats.money) || 0));
      const garageValue = Math.max(0, Math.round(Number(summary.garageValue) || 0));
      const vehicleModsAndPlatesValue = Math.max(0, Math.round(Number(summary.vehicleModsAndPlatesValue) || 0));
      const decorValue = Math.max(0, Math.round(Number(summary.decorValue) || 0));
      const realEstateAndDecorValue = Math.max(0, Math.round(Number(summary.realEstateAndDecorValue ?? decorValue) || 0));
      const wardrobeAndPetValue = Math.max(0, Math.round(Number(summary.wardrobeAndPetValue) || 0));
      const watercraftAndGearValue = Math.max(0, Math.round(Number(summary.watercraftAndGearValue) || 0));
      const totalNetWorth = Math.max(
        0,
        Math.round(
          Number(
            summary.totalNetWorth ??
              (coins +
                garageValue +
                vehicleModsAndPlatesValue +
                realEstateAndDecorValue +
                wardrobeAndPetValue +
                watercraftAndGearValue)
          ) || 0
        )
      );
      const level = Math.max(1, Math.round(Number(summary.level ?? stats.level) || 1));
      const earningsMult = Number.isFinite(Number(summary.earningsMult))
        ? Number(summary.earningsMult)
        : Number((1 + Math.min(0.45, Math.max(0, (level - 1) * 0.03))).toFixed(2));
      const nextTierName = summary.nextTierName ? String(summary.nextTierName) : null;
      const nextTierTarget = Math.max(0, Math.round(Number(summary.nextTierTarget) || 0));
      const nextTierPct = Math.max(0, Math.min(100, Math.round(Number(summary.nextTierPct ?? (nextTierName ? 0 : 100)))));
      return {
        coins,
        garageValue,
        vehicleModsAndPlatesValue,
        decorValue,
        realEstateAndDecorValue,
        wardrobeAndPetValue,
        watercraftAndGearValue,
        totalNetWorth,
        level,
        earningsMult,
        tier: Number(summary.tier) || 1,
        tierBadge: String(summary.tierBadge || 'T1'),
        tierTitle: String(summary.tierTitle || '柳州新市民'),
        nextTierName,
        nextTierTarget,
        nextTierPct,
      };
    }
    const p = profileArg || progressStore?.getProfile?.() || {};
    const breakdown = computeNetWorthBreakdown(p, {
      overrideCoins: Number(p.coins ?? stats.money) || 0,
      resolveVehiclePrice: (vid) => Number(getVehicleDef(vid)?.price) || 0,
    });
    const level = Math.max(1, Math.round(Number(p.level ?? stats.level) || 1));
    const earningsMult = Number((1 + Math.min(0.45, Math.max(0, (level - 1) * 0.03))).toFixed(2));
    return {
      ...breakdown,
      level,
      earningsMult,
    };
  }

  function syncProgressUI(profileArg = null) {
    const p = profileArg || progressStore?.getProfile?.() || null;
    if (p) {
      if (Number.isFinite(p.level)) stats.level = p.level;
      if (Number.isFinite(p.coins)) stats.money = p.coins;
      stats.name = typeof p.name === 'string' ? p.name.trim() : '';
      stats.apartmentRoom = primaryHomeOverrideName || p.idCard?.apartmentRoom || primaryHomeDef?.name || '柳江湾景公寓 1802 室';
    }
    const nw = getHudNetWorthSummary(p);
    const bonusPct = Math.max(0, Math.round((nw.earningsMult - 1) * 100));
    const lvStr = `LV.${nw.level}`;
    const isInf = Boolean(progressStore?.isInfiniteCoins?.());
    const moneyStr = isInf ? '¥∞' : `¥${stats.money}`;
    const lvDom = $('[data-lv]');
    const moneyDom = $('[data-money]');
    const tierDom = $('[data-tier]');
    const coinChipDom = $('[data-coin-chip]');
    if (lvDom) lvDom.textContent = lvStr;
    if (moneyDom) moneyDom.textContent = moneyStr;
    if (tierDom) tierDom.textContent = `${nw.tierBadge || 'T1'} ${nw.tierTitle}`;
    if (coinChipDom) {
      coinChipDom.title = `${nw.tierBadge || 'T1'} ${nw.tierTitle} · 总身价 ¥${nw.totalNetWorth.toLocaleString()} · 全玩法收益 +${bonusPct}%`;
    }

    const gmNwTier = menu.querySelector('[data-gm-nw-tier]');
    const gmNwLv = menu.querySelector('[data-gm-nw-lv]');
    const gmNwTotal = menu.querySelector('[data-gm-nw-total]');
    const gmNwCoins = menu.querySelector('[data-gm-nw-coins]');
    const gmNwGarage = menu.querySelector('[data-gm-nw-garage]');
    const gmNwDecor = menu.querySelector('[data-gm-nw-decor]');
    const gmNwWardrobe = menu.querySelector('[data-gm-nw-wardrobe]');
    const gmNwWatercraft = menu.querySelector('[data-gm-nw-watercraft]');
    const gmCouponsBadge = menu.querySelector('[data-gm-coupons-badge]');
    const gmNwNext = menu.querySelector('[data-gm-nw-next]');
    const gmNwProgTxt = menu.querySelector('[data-gm-nw-prog-txt]');
    const gmNwFill = menu.querySelector('[data-gm-nw-fill]');
    if (gmNwTier) gmNwTier.textContent = `${nw.tierBadge || 'T1'} · ${nw.tierTitle}`;
    if (gmNwLv) gmNwLv.textContent = `Lv.${nw.level} · 全玩法收益 +${bonusPct}%`;
    if (gmNwTotal) gmNwTotal.textContent = `¥${nw.totalNetWorth.toLocaleString()}`;
    if (gmNwCoins) gmNwCoins.textContent = isInf ? '¥∞' : `¥${nw.coins.toLocaleString()}`;
    if (gmNwGarage) gmNwGarage.textContent = `¥${(nw.garageValue + nw.vehicleModsAndPlatesValue).toLocaleString()}`;
    if (gmNwDecor) gmNwDecor.textContent = `¥${nw.realEstateAndDecorValue.toLocaleString()}`;
    if (gmNwWardrobe) gmNwWardrobe.textContent = `¥${nw.wardrobeAndPetValue.toLocaleString()}`;
    if (gmNwWatercraft) gmNwWatercraft.textContent = `¥${nw.watercraftAndGearValue.toLocaleString()}`;
    if (gmCouponsBadge) {
      const cCnt = couponWallet?.activeCount() ?? 0;
      gmCouponsBadge.hidden = cCnt <= 0;
      gmCouponsBadge.textContent = cCnt > 99 ? '99+' : String(cCnt);
    }
    if (gmNwNext && gmNwProgTxt && gmNwFill) {
      if (nw.nextTierName) {
        const rem = Math.max(0, nw.nextTierTarget - nw.totalNetWorth);
        gmNwNext.textContent = `下一阶层 · ${nw.nextTierName}（还差 ¥${rem.toLocaleString()}）`;
        gmNwProgTxt.textContent = `¥${nw.totalNetWorth.toLocaleString()} / ¥${nw.nextTierTarget.toLocaleString()} (${nw.nextTierPct}%)`;
        gmNwFill.style.width = `${nw.nextTierPct}%`;
      } else {
        gmNwNext.textContent = '已登顶龙城首席传奇（MAX 阶层）';
        gmNwProgTxt.textContent = 'MAX · 100%';
        gmNwFill.style.width = '100%';
      }
    }

    const gmRider = menu.querySelector('[data-gm-rider]');
    if (gmRider) {
      const namePrefix = stats.name ? `${escapeHtml(stats.name)} · ` : '';
      gmRider.innerHTML = `${namePrefix}<em>Lv.${nw.level}</em> · ${escapeHtml(nw.tierBadge || 'T1')} ${escapeHtml(nw.tierTitle)} · 总身价 ¥${nw.totalNetWorth.toLocaleString()}<div style="font-size:11px;font-weight:600;color:#5b6675;margin-top:3px">${escapeHtml(stats.apartmentRoom)}</div>`;
    }
    scheduleTopPillLayout();
  }
  const unsubProgressStore =
    progressStore && typeof progressStore.onChange === 'function'
      ? progressStore.onChange((p) => syncProgressUI(p))
      : null;
  syncProgressUI();

  function syncAuthorEnvControls(userArg = null) {
    const allowed = allowWorldEnvCtrl(userArg);
    root.querySelectorAll('[data-author-env-ctrl]').forEach((el) => {
      el.hidden = !allowed;
    });
    menu.querySelectorAll('[data-author-env-ctrl]').forEach((el) => {
      el.hidden = !allowed;
    });
    scheduleTopPillLayout();
  }

  function syncAuthUI(userArg = null) {
    const loggedIn = Boolean(authClient?.isLoggedIn?.());
    const user = userArg || (loggedIn ? authClient?.getUser?.() : null);
    syncAuthorEnvControls(loggedIn ? user : null);
    const card = menu.querySelector('[data-gm-account]');
    if (!card) return;
    if (!loggedIn || !user) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const uEl = card.querySelector('[data-gm-acc-user]');
    const authorBadgeEl = card.querySelector('[data-gm-author-badge]');
    const idEl = card.querySelector('[data-gm-acc-id]');
    const invBar = card.querySelector('[data-gm-invite-bar]');
    const codeEl = card.querySelector('[data-gm-invite-code]');
    const remEl = card.querySelector('[data-gm-invite-rem]');
    const renameBar = card.querySelector('[data-gm-rename-bar]');
    const renameCntEl = card.querySelector('[data-gm-rename-cnt]');
    const secqStatusEl = card.querySelector('[data-gm-secq-status]');
    const secqDescEl = card.querySelector('[data-gm-secq-desc]');
    const secqToggleBtn = card.querySelector('[data-gm-secq-toggle]');
    const secqPwdInp = card.querySelector('[data-gm-secq-pwd]');
    if (uEl) uEl.textContent = `@${user.username || 'resident'}`;
    if (authorBadgeEl) authorBadgeEl.hidden = user.role !== 'author';
    if (idEl) idEl.textContent = `居民编号 ${user.residentNo || '待签发'}`;
    const renameChances = Number.isFinite(Number(user.renameChances)) ? Math.max(0, Math.floor(Number(user.renameChances))) : 0;
    if (renameBar) renameBar.hidden = renameChances <= 0;
    if (renameCntEl) renameCntEl.textContent = String(renameChances);
    const hasSecQ = Boolean(user.hasSecurityQuestion);
    if (secqStatusEl) {
      secqStatusEl.textContent = hasSecQ ? '已设置' : '未设置';
      secqStatusEl.classList.toggle('unset', !hasSecQ);
    }
    if (secqDescEl) {
      secqDescEl.textContent = hasSecQ
        ? `当前问题：${user.securityQuestion || '已加密保护'}`
        : '建议立即设置，忘记密码时可自助找回（免手机验证）';
    }
    if (secqToggleBtn) secqToggleBtn.textContent = hasSecQ ? '修改密保' : '立即设置';
    if (secqPwdInp) secqPwdInp.hidden = !hasSecQ;
    const code = user.personalInviteCode || '';
    if (invBar) invBar.hidden = !code;
    if (codeEl) codeEl.textContent = code;
    const maxUses = Number.isFinite(Number(user.personalInviteMax)) ? Number(user.personalInviteMax) : 3;
    const remUses = Number.isFinite(Number(user.personalInviteRemaining)) ? Number(user.personalInviteRemaining) : maxUses;
    if (remEl) remEl.textContent = `（剩余 ${remUses}/${maxUses} 次）`;
  }
  if (authClient && typeof authClient.onAuthChange === 'function') {
    authClient.onAuthChange((u) => {
      syncAuthUI(u);
      syncProgressUI();
    });
  }
  syncAuthUI();

  function syncWeatherUI(weatherArg = null) {
    const w = weatherArg || worldClock?.getWeather?.() || { id: 'clear', label: '晴' };
    const id = WEATHER_LABEL_MAP[w.id] ? w.id : 'clear';
    const lbl = WEATHER_LABEL_MAP[id] || w.label || '晴朗';
    const toolW = $('[data-tool-weather-lbl]');
    if (toolW) toolW.textContent = lbl;
    const menuW = menu.querySelector('[data-menu-weather]');
    if (menuW) menuW.textContent = lbl;
    menu.querySelectorAll('[data-gm-weather]').forEach((b) => {
      b.classList.toggle('active', b.dataset.gmWeather === id);
    });
  }
  if (worldClock && typeof worldClock.onWeatherChange === 'function') {
    worldClock.onWeatherChange((w) => syncWeatherUI(w));
  }
  syncWeatherUI();

  function syncTodUI(tod) {
    const key = TOD_LABEL[tod] ? tod : 'day';
    const lbl = TOD_LABEL[key];
    const ico = TOD_ICON[key] || ICON.sun;
    const tIco = $('[data-tool-tod-ico]');
    const tLbl = $('[data-tool-tod-lbl]');
    const cLbl = $('[data-clock-l]');
    if (tIco) tIco.innerHTML = ico;
    if (tLbl) tLbl.textContent = lbl;
    if (cLbl && !worldClock) cLbl.textContent = lbl;
    const menuTod = menu.querySelector('[data-menu-tod]');
    if (menuTod) menuTod.textContent = lbl;
    menu.querySelectorAll('[data-gm-tod]').forEach((b) => b.classList.toggle('active', b.dataset.gmTod === key));
  }

  function readShadowsEnabled() {
    if (typeof getShadowsEnabled === 'function') return Boolean(getShadowsEnabled());
    if (typeof engine?.getShadowsEnabled === 'function') return Boolean(engine.getShadowsEnabled());
    if (typeof perfManager?.getShadowsEnabled === 'function') return Boolean(perfManager.getShadowsEnabled());
    return Boolean(engine?.renderer?.shadowMap?.enabled);
  }

  function readPostFxEnabled() {
    if (typeof getPostFxEnabled === 'function') return Boolean(getPostFxEnabled());
    if (typeof engine?.getPostFxEnabled === 'function') return Boolean(engine.getPostFxEnabled());
    if (typeof perfManager?.getPostFxEnabled === 'function') return Boolean(perfManager.getPostFxEnabled());
    const rs = engine?.getRenderStats?.();
    return Boolean(rs?.animeOutlineEnabled || rs?.bloomEnabled);
  }

  function syncVisualEffectsUI() {
    const shadowsOn = readShadowsEnabled();
    const postFxOn = readPostFxEnabled();
    menu.querySelectorAll('[data-gm-shadow]').forEach((b) => {
      const on = (b.dataset.gmShadow === '1') === shadowsOn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    menu.querySelectorAll('[data-gm-postfx]').forEach((b) => {
      const on = (b.dataset.gmPostfx === '1') === postFxOn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncQualityUI() {
    const q = getCurQuality();
    const lbl = QUALITY_LABEL[q] || '极致';
    const qEl = $('[data-q-lbl]');
    if (qEl) qEl.textContent = lbl;
    menu.querySelectorAll('[data-gm-q]').forEach((b) => b.classList.toggle('active', b.dataset.gmQ === q));
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('lz-no-blur', q === 'mobile');
    }
    syncVisualEffectsUI();
  }
  function syncTouchControlsUI() {
    const pref = touchControlsRef?.getPreference?.() || 'auto';
    menu.querySelectorAll('[data-gm-touch]').forEach((b) => b.classList.toggle('active', b.dataset.gmTouch === pref));
  }

  const IOS_FULLSCREEN_FALLBACK_MSG =
    'iPhone 请点浏览器「分享 → 添加到主屏幕」实现真全屏（夸克可在底部菜单切全屏）';
  const fsBtnEl = $('[data-fs-btn]');
  const fsIcoEl = $('[data-fs-ico]');
  const fsLblEl = $('[data-fs-lbl]');
  let lastFsState = null;
  let wasFullscreen = false;
  let keyboardLockActive = false;
  let fsTransitionSeq = 0;

  function isFullscreenNow() {
    if (typeof document === 'undefined') return false;
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function isMacPlatform() {
    if (typeof navigator === 'undefined') return false;
    return (
      navigator.userAgentData?.platform === 'macOS' ||
      /Mac|iPhone|iPad|iPod/i.test(String(navigator.platform || navigator.userAgent || ''))
    );
  }

  function getCursorUnlockKeyLabel() {
    return isMacPlatform() ? '⌥ Option' : 'Alt';
  }

  function isIOSBrowser() {
    if (typeof navigator === 'undefined') return false;
    const ua = String(navigator.userAgent || '');
    const pts = Number(navigator.maxTouchPoints || 0);
    return /iPhone|iPod|iPad/i.test(ua) || (/Macintosh/i.test(ua) && pts > 1);
  }

  function releaseKeyboardLock() {
    fsTransitionSeq += 1;
    keyboardLockActive = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.keyboard && typeof navigator.keyboard.unlock === 'function') {
        navigator.keyboard.unlock();
      }
    } catch {
      /* ignore */
    }
  }

  function showFullscreenEnterToast(kbLocked) {
    if (touchControlsRef?.isActive?.()) return;
    const keyName = getCursorUnlockKeyLabel();
    const msg = kbLocked
      ? `已进入全屏 · 单击 ${keyName} 唤出鼠标，长按 Esc 或点右上角退出全屏`
      : `已进入全屏 · 单击 ${keyName} 唤出鼠标（不退全屏），按 Esc 退出全屏`;
    toast(msg, 4500);
  }

  function syncFullscreenUI(force = false) {
    const on = isFullscreenNow();
    if (!force && lastFsState === on) return on;
    lastFsState = on;
    if (fsBtnEl) {
      fsBtnEl.classList.toggle('is-fs', on);
      fsBtnEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      fsBtnEl.title = on ? '退出全屏显示' : '切换全屏显示';
    }
    if (fsIcoEl) fsIcoEl.innerHTML = on ? ICON.fullscreenExit : ICON.fullscreen;
    if (fsLblEl) fsLblEl.textContent = on ? '退出全屏' : '全屏';
    menu.querySelectorAll('[data-gm-fs]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.gmFs === '1') === on);
    });
    return on;
  }

  function handleFullscreenChange() {
    const nowOn = syncFullscreenUI(true);
    if (!wasFullscreen && nowOn) {
      wasFullscreen = true;
      const seq = ++fsTransitionSeq;
      const kb = typeof navigator !== 'undefined' ? navigator.keyboard : null;
      if (kb && typeof kb.lock === 'function') {
        try {
          const lockRes = kb.lock(['Escape']);
          if (lockRes && typeof lockRes.then === 'function') {
            lockRes.then(
              () => {
                if (disposed || seq !== fsTransitionSeq || !isFullscreenNow()) return;
                keyboardLockActive = true;
                showFullscreenEnterToast(true);
              },
              () => {
                if (disposed || seq !== fsTransitionSeq || !isFullscreenNow()) return;
                keyboardLockActive = false;
                showFullscreenEnterToast(false);
              }
            );
          } else {
            keyboardLockActive = true;
            showFullscreenEnterToast(true);
          }
        } catch {
          keyboardLockActive = false;
          showFullscreenEnterToast(false);
        }
      } else {
        keyboardLockActive = false;
        showFullscreenEnterToast(false);
      }
    } else if (wasFullscreen && !nowOn) {
      wasFullscreen = false;
      fsTransitionSeq += 1;
      releaseKeyboardLock();
    }
    return nowOn;
  }

  function showFullscreenFallbackToast() {
    const msg =
      isIOSBrowser() || Boolean(touchControlsRef?.isActive?.())
        ? IOS_FULLSCREEN_FALLBACK_MSG
        : '当前浏览器不支持网页全屏，请使用浏览器全屏快捷键';
    toast(msg, 4200);
  }

  function setFullscreen(wantOn) {
    if (typeof document === 'undefined') return false;
    const currentlyOn = isFullscreenNow();
    const targetOn = wantOn === undefined ? !currentlyOn : Boolean(wantOn);
    if (!targetOn) {
      releaseKeyboardLock();
      if (!currentlyOn) {
        wasFullscreen = false;
        syncFullscreenUI(true);
        return true;
      }
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (typeof exitFn !== 'function') return false;
      try {
        const p = exitFn.call(document);
        if (p && typeof p.then === 'function') {
          p.then(() => handleFullscreenChange(), () => {});
        }
      } catch {
        /* ignore */
      }
      handleFullscreenChange();
      return true;
    }
    if (currentlyOn) {
      handleFullscreenChange();
      return true;
    }
    const docEl = document.documentElement;
    const reqFn = docEl && (docEl.requestFullscreen || docEl.webkitRequestFullscreen);
    if (document.fullscreenEnabled === false || typeof reqFn !== 'function') {
      showFullscreenFallbackToast();
      return false;
    }
    try {
      const res = reqFn.call(docEl);
      if (res && typeof res.then === 'function') {
        res
          .then(() => {
            handleFullscreenChange();
          })
          .catch(() => {
            showFullscreenFallbackToast();
          });
      } else {
        setTimeout(() => {
          handleFullscreenChange();
          if (!isFullscreenNow() && isIOSBrowser()) {
            showFullscreenFallbackToast();
          }
        }, 180);
      }
      return true;
    } catch {
      showFullscreenFallbackToast();
      return false;
    }
  }

  function toggleFullscreen() {
    return setFullscreen(!isFullscreenNow());
  }

  wasFullscreen = isFullscreenNow();
  document.addEventListener('fullscreenchange', handleFullscreenChange, hudListenerOpts);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange, hudListenerOpts);
  syncFullscreenUI(true);
  const unsubPerfQuality =
    perfManager && typeof perfManager.onQualityChange === 'function'
      ? perfManager.onQualityChange(() => syncQualityUI())
      : null;

  let toastSeq = 0;
  function toast(text, ms = 2200) {
    if (text && typeof text === 'object') {
      ms = Number(text.duration || text.ms) || ms;
      text = text.text || text.message || '';
    }
    if (!text || typeof text !== 'string') return;
    toastSeq += 1;
    const el = document.createElement('div');
    el.className = 'lz-toast';
    el.textContent = text;
    toasts.appendChild(el);
    setTimeout(() => el.classList.add('out'), ms);
    setTimeout(() => el.remove(), ms + 360);
    while (toasts.children.length > 3) toasts.firstChild.remove();
  }

  function notifyWaypointCleared() {
    // 快速改道时只保留最新的清除提示，给窄屏的车灯、换座键留出空间。
    const message = '已清除目标点';
    const previous = Array.from(toasts.children).find((el) => el.textContent === message);
    previous?.remove();
    toast(message);
  }

  player.on((type, data) => {
    if (type === 'toast') toast(data);
    else if (type === 'cursorUnlockByKey') toast('已唤出鼠标 · 点击画面空白处恢复视角', 2200);
    else if (type === 'viewLocked') toast(typeof data === 'string' && data ? data : '室内锁定第一人称');
    else if (type === 'vehicleLocked') toast(typeof data === 'string' && data ? data : '室内不可召唤载具');
    else if (type === 'prompt') renderPrompt(data);
    else if (type === 'vehicle') miniTimer = 0;
    else if (type === 'photo') {
      if (!data) {
        lastPhotoOff = performance.now();
        closePhotoPreview();
      }
      photoBar.hidden = !data || photoPreviewOpen;
      photoFrame.hidden = !data || photoPreviewOpen;
      refreshVisibility();
    }
  });
  engine.onTimeOfDayChange((tod) => {
    gameMin = TOD_START[tod] ?? gameMin;
    syncTodUI(tod);
    if (visible) toast(`时段：${TOD_LABEL[tod] || tod}`);
  });

  function refreshVisibility() {
    const off = !visible || player.photo;
    root.hidden = off;
    root.dataset.hidden = off ? '1' : '0';
    root.classList.toggle('hud-off', off);
    root.classList.toggle('hidden', off);
    root.classList.toggle('hud-collapsed', hidden);
    speedFxEl.classList.toggle('hidden', off);
    if (off) resetSpeedFx();
    const eyeEl = $('[data-eye-ico]');
    if (eyeEl) eyeEl.innerHTML = hidden ? ICON.eyeOff : ICON.eye;
    const hidePrompt = off || hidden || isAnyModalOpen();
    promptEl.classList.toggle('hidden', hidePrompt || !promptHasContent);
    syncBodyTipFlag(!hidePrompt && promptHasContent);
    if (hidePrompt) promptEl.classList.remove('show');
    else if (promptHasContent) promptEl.classList.add('show');
    if (hidePrompt) {
      stallPromptEl.hidden = true;
      interactPromptEl.hidden = true;
      petPromptEl.hidden = true;
    }
    syncAntiGravityHintVisibility();
  }

  const otherworldBtnEl = $('[data-act="otherworld"]');
  const menuOtherworldEl = menu.querySelector('[data-menu-ow]');
  const antiGravHintEl = $('[data-antigrav-hint]');
  const antiGravLblEl = $('[data-antigrav-lbl]');
  let lastOtherworldEnabled = null;
  let antiGravHintWanted = false;
  let lastAntiGravHintVisible = false;

  function syncAntiGravityHintVisibility() {
    if (!antiGravHintEl) return;
    const show = Boolean(antiGravHintWanted && visible && !hidden && !player.photo && !isAnyModalOpen());
    if (show && antiGravLblEl) {
      const wantTxt = isTouchHudActive()
        ? '反重力水柱升空中 · 摇杆滑翔 · 跳跃攀升 · 蹲伏缓降'
        : '反重力水柱升空中 · WASD 空中滑翔 · Space 攀升 · C 缓降';
      if (antiGravLblEl.textContent !== wantTxt) antiGravLblEl.textContent = wantTxt;
    }
    if (show === lastAntiGravHintVisible) return;
    lastAntiGravHintVisible = show;
    antiGravHintEl.hidden = !show;
  }

  function setOtherworldState(st) {
    const enabledNow = Boolean(st && typeof st === 'object' ? (st.enabled ?? st.active) : st);
    if (enabledNow === lastOtherworldEnabled) return;
    lastOtherworldEnabled = enabledNow;
    if (otherworldBtnEl) {
      otherworldBtnEl.dataset.owActive = enabledNow ? '1' : '0';
      otherworldBtnEl.setAttribute('aria-pressed', enabledNow ? 'true' : 'false');
    }
    if (menuOtherworldEl) {
      menuOtherworldEl.textContent = enabledNow ? '午夜里世界' : '表世界';
    }
  }

  function setAntiGravityHint(active) {
    const next = Boolean(active);
    if (next === antiGravHintWanted) return;
    antiGravHintWanted = next;
    syncAntiGravityHintVisibility();
  }

  if (typeof getOtherworldState === 'function') {
    setOtherworldState(getOtherworldState());
  }

  const fovInput = menu.querySelector('[data-fov]');
  const fovVal = menu.querySelector('[data-fovv]');
  const syncFov = () => {
    fovInput.value = String(player.fovBase);
    fovVal.textContent = `${player.fovBase}°`;
  };
  fovInput.addEventListener('input', () => {
    player.setFovBase(Number(fovInput.value));
    fovVal.textContent = `${player.fovBase}°`;
  });
  fovInput.addEventListener('keydown', (e) => e.stopPropagation());

  function setMenuTab(tabId) {
    menu.querySelectorAll('[data-gm-tab]').forEach((b) => b.classList.toggle('active', b.dataset.gmTab === tabId));
    menu.querySelectorAll('[data-gm-pane]').forEach((p) => {
      p.hidden = p.dataset.gmPane !== tabId;
    });
  }

  const audioPopEl = $('[data-audio-pop]');
  const audioMuteBtn = $('[data-audio-mute]');
  const audioToggleBtn = $('[data-audio-toggle]');
  const audioMuteLblBtn = $('[data-audio-mute-lbl]');
  const AUDIO_CHANNELS = ['master', 'bgm', 'vehicle', 'ambient', 'ui'];
  let audioSubscribed = false;

  function syncAudioUI(prefsArg = null) {
    const se = sfx();
    if (se && !audioSubscribed && typeof se.onChange === 'function') {
      audioSubscribed = true;
      se.onChange((p) => syncAudioUI(p));
    }
    const prefs = prefsArg || se?.getPrefs?.() || { muted: false, master: 0.8, bgm: 0.46, vehicle: 0.8, ambient: 0.7, ui: 0.75 };
    const muted = Boolean(prefs.muted);
    if (audioMuteBtn) {
      audioMuteBtn.classList.toggle('muted', muted);
      audioMuteBtn.innerHTML = muted ? ICON.volMute : ICON.volOn;
      audioMuteBtn.title = muted ? '取消静音' : '一键静音';
    }
    if (audioMuteLblBtn) {
      audioMuteLblBtn.classList.toggle('muted', muted);
      audioMuteLblBtn.textContent = muted ? '已静音' : '已开启';
    }
    menu.querySelectorAll('[data-gm-mute]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.gmMute === '1') === muted);
    });
    const activeRadio = se?.getRadioStation?.() || prefs.radioStation || 'auto';
    menu.querySelectorAll('[data-gm-radio]').forEach((b) => {
      b.classList.toggle('active', b.dataset.gmRadio === activeRadio);
    });
    for (const ch of AUDIO_CHANNELS) {
      const defVal = ch === 'bgm' ? 0.46 : 0.8;
      const pct = Math.round(Math.max(0, Math.min(1, Number(prefs[ch] ?? defVal))) * 100);
      const hudInp = root.querySelector(`[data-vol="${ch}"]`);
      const hudVal = root.querySelector(`[data-vol-v="${ch}"]`);
      if (hudInp && hudInp.value !== String(pct)) hudInp.value = String(pct);
      if (hudVal) hudVal.textContent = `${pct}%`;
      const gmInp = menu.querySelector(`[data-gm-vol="${ch}"]`);
      const gmVal = menu.querySelector(`[data-gm-vol-v="${ch}"]`);
      if (gmInp && gmInp.value !== String(pct)) gmInp.value = String(pct);
      if (gmVal) gmVal.textContent = `${pct}%`;
    }
  }
  syncAudioUI();

  function bindVolumeSlider(input, channel) {
    if (!input) return;
    input.addEventListener('input', () => {
      const v01 = Math.max(0, Math.min(1, Number(input.value) / 100));
      const se = sfx();
      if (se && typeof se.setVolume === 'function') {
        se.unlock?.();
        se.setVolume(channel, v01);
        syncAudioUI(se.getPrefs?.());
      } else {
        const pct = Math.round(v01 * 100);
        const hv = root.querySelector(`[data-vol-v="${channel}"]`);
        const gv = menu.querySelector(`[data-gm-vol-v="${channel}"]`);
        if (hv) hv.textContent = `${pct}%`;
        if (gv) gv.textContent = `${pct}%`;
      }
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
  }
  for (const ch of AUDIO_CHANNELS) {
    bindVolumeSlider(root.querySelector(`[data-vol="${ch}"]`), ch);
    bindVolumeSlider(menu.querySelector(`[data-gm-vol="${ch}"]`), ch);
  }

  function closeAudioPop() {
    if (audioPopEl && !audioPopEl.hidden) {
      audioPopEl.hidden = true;
      audioToggleBtn?.classList.remove('on');
    }
  }
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (audioPopEl && !audioPopEl.hidden && !e.target.closest('#hud-audio-pop') && !e.target.closest('#hud-audio-pill')) {
        closeAudioPop();
      }
    },
    hudListenerOpts
  );

  function syncLifeGuideMenuUI() {
    const el = menu.querySelector('[data-menu-guide-status]');
    if (!el) return;
    const st = day1Director?.getState?.() || null;
    const dismissed = Boolean(day1Director?.isDismissed?.() ?? st?.dismissed);
    if (st) {
      const stageLabel = `阶段 ${st.stageIndex || st.stage || 1}/${st.totalStages || 4} · ${st.stageTitle || '初来乍到'}`;
      el.textContent = dismissed
        ? `${stageLabel}（已收起 · 点击重新打开）`
        : `${stageLabel}（显示中 · 点击收起）`;
    } else {
      el.textContent = dismissed ? '已收起 · 点击重新打开左上生活指南' : '显示中 · 点击收起左上生活指南';
    }
  }

  const gmRushBannerEl = menu.querySelector('[data-gm-rush-banner]');

  function openMenu(on) {
    if (on) {
      try {
        if (document.pointerLockElement) document.exitPointerLock?.();
      } catch {
        // ignore pointer lock exit error
      }
      if (typeof onHudOverlayOpen === 'function') onHudOverlayOpen('menu');
      closeAudioPop();
      syncFov();
      syncTodUI(getTimeOfDay());
      syncWeatherUI();
      syncQualityUI();
      syncVisualEffectsUI();
      syncTouchControlsUI();
      syncFullscreenUI(true);
      syncAudioUI();
      syncProgressUI();
      syncAuthUI();
      syncLifeGuideMenuUI();
      if (gmRushBannerEl) {
        const rushActive = isRiverRushActivePhase(getRiverRushPhase());
        const onVenue = !rushActive && Boolean(riverRush?.isOnVenue?.());
        gmRushBannerEl.hidden = !(rushActive || onVenue);
        const tagEl = gmRushBannerEl.querySelector('[data-gm-rush-tag]');
        const titleEl = gmRushBannerEl.querySelector('[data-gm-rush-title]');
        const subEl = gmRushBannerEl.querySelector('[data-gm-rush-sub]');
        const abortBtn = gmRushBannerEl.querySelector('[data-gm-rush-abort]');
        if (rushActive) {
          if (tagEl) tagEl.textContent = 'LIVE · 冲关进行中';
          if (titleEl) titleEl.textContent = '正在参与《男生女生向前冲》水上闯关';
          if (subEl) subEl.textContent = '可退出本轮回到起跑平台（北侧木栈桥直通岸边），或直接一键返回风情港岸边';
          if (abortBtn) abortBtn.hidden = false;
        } else if (onVenue) {
          if (tagEl) tagEl.textContent = '水上冲关场馆';
          if (titleEl) titleEl.textContent = '当前位于《男生女生向前冲》水上舞台';
          if (subEl) subEl.textContent = '可沿北侧「出口」木栈桥步行离开，或点右侧按钮一键返回风情港岸边';
          if (abortBtn) abortBtn.hidden = true;
        }
      }
      setMenuTab('overview');
      const gmLoc = menu.querySelector('[data-gm-loc]');
      const gmDist = menu.querySelector('[data-gm-dist]');
      if (gmLoc) gmLoc.textContent = $('[data-region]')?.textContent || '';
      if (gmDist) gmDist.innerHTML = `<em>${(exploredMeters / 1000).toFixed(2)}</em> km`;
    } else if (gmRushBannerEl) {
      gmRushBannerEl.hidden = true;
    }
    menu.hidden = !on;
    player.setInputLocked(on);
    refreshVisibility();
  }

  const WMAP_SUB_STREET_RE = /北口|南口|西口|东口|牌坊|巷口|路口/;
  const WMAP_SCENIC_RE = /马鞍山|鱼峰山|蟠龙山|江滨公园|龙潭公园|雀儿山|风情港|窑埠古镇/;

  function formatMapDist(meters) {
    if (!Number.isFinite(meters) || meters < 0) return '';
    if (meters < 1000) return `${Math.round(meters)}m`;
    return `${(meters / 1000).toFixed(1)}km`;
  }

  function getVehicleDisplayName(vehId) {
    if (!vehId) return '';
    if (vehId === 'motocompo') return '本田 Motocompo 折叠车';
    const def = getVehicleDef(vehId);
    if (def?.name) return def.name;
    return String(vehId);
  }

  function getDeployedVehicleInfo() {
    let bikeId = player.activeBikeId || 'ninebot';
    let carId = null;
    const parked = typeof player.getDeployedParkedVehicles === 'function' ? player.getDeployedParkedVehicles() : null;
    if (Array.isArray(parked)) {
      for (let i = 0; i < parked.length; i++) {
        const pv = parked[i];
        if (!pv?.id) continue;
        const def = getVehicleDef(pv.id);
        const isTwo =
          pv.id === 'motocompo' ||
          pv.id === 'ninebot' ||
          def?.category === 'ebike' ||
          def?.category === 'moto';
        if (isTwo) bikeId = pv.id;
        else carId = pv.id;
      }
    }
    if (!carId) {
      if (player.mode === 'drive' && player.activeVehicle) {
        carId = player.activeVehicle;
      } else if (typeof progressStore?.getActiveCarId === 'function') {
        carId = progressStore.getActiveCarId();
      } else if (typeof progressStore?.getProfile === 'function') {
        carId = progressStore.getProfile()?.garage?.activeCarId || null;
      }
    }
    if (player.mode === 'ride' && player.activeVehicle) {
      bikeId = player.activeVehicle;
    }
    const bikeLabel = getVehicleDisplayName(bikeId) || '电动车';
    const carLabel = carId ? getVehicleDisplayName(carId) : '我的座驾';
    const miniBikeGlyph =
      bikeId === 'ninebot'
        ? '九'
        : bikeId === 'motocompo'
          ? '折'
          : '摩';
    const miniCarGlyph =
      carId === 'ae86'
        ? '86'
        : carId === 'miniev' || carId === 'e100'
          ? 'EV'
          : carId === 'nightvan'
            ? '摊'
            : carId === 'flowertruck'
              ? '花'
              : carId === 'yepcamp'
                ? '露'
                : '车';
    return { bikeId, carId, bikeLabel, carLabel, miniBikeGlyph, miniCarGlyph };
  }

  function getMergedOnlinePlayers() {
    const selfId = multiplayerRef?.getSelfId?.() || null;
    const byId = new Map();
    for (let i = 0; i < apiMapPlayers.length; i++) {
      const p = apiMapPlayers[i];
      if (!p || !p.id || (selfId && String(p.id) === String(selfId))) continue;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      const pid = String(p.id);
      byId.set(pid, {
        id: pid,
        nick: String(p.nick || (p.residentNo ? `市民#${p.residentNo}` : '在线市民')).trim(),
        residentNo: p.residentNo ? String(p.residentNo) : '',
        x: p.x,
        z: p.z,
        veh: p.veh || null,
      });
    }
    const livePeers = !remotePlayersRef?.isIndoorsHidden?.() ? remotePlayersRef?.getPeers?.() : null;
    if (Array.isArray(livePeers)) {
      for (let i = 0; i < livePeers.length; i++) {
        const p = livePeers[i];
        if (!p || !p.id || (selfId && String(p.id) === String(selfId))) continue;
        if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
        const pid = String(p.id);
        const prev = byId.get(pid);
        byId.set(pid, {
          id: pid,
          nick: String(p.nick || prev?.nick || (p.residentNo ? `市民#${p.residentNo}` : '在线市民')).trim(),
          residentNo: p.residentNo ? String(p.residentNo) : prev?.residentNo || '',
          x: p.x,
          z: p.z,
          veh: p.veh ?? prev?.veh ?? null,
        });
      }
    }
    return Array.from(byId.values());
  }

  function updateOnlineBadges(playersList = null) {
    const list = playersList || getMergedOnlinePlayers();
    const count = list.length;
    if (wmapPlayerCountEl) {
      wmapPlayerCountEl.textContent = String(count);
      wmapPlayerCountEl.classList.toggle('has-online', count > 0);
    }
    if (wmapOnlinePillEl && wmapOnlineTxtEl) {
      const connected = Boolean(multiplayerRef?.getStatus?.()?.connected);
      const isLive = count > 0 || connected;
      wmapOnlinePillEl.classList.toggle('live', isLive);
      wmapOnlineTxtEl.textContent =
        count > 0 ? `室外在线 ${count} 人` : connected ? '联机已连通' : '离线漫游';
    }
  }

  function syncOnlinePlayersUI({ forceList = false } = {}) {
    if (mapOv.hidden) return;
    const list = getMergedOnlinePlayers();
    updateOnlineBadges(list);
    const sig = list.map((p) => `${p.id}:${Math.round(p.x / 4)},${Math.round(p.z / 4)}:${p.veh || ''}`).join('|');
    if (selectedItem && selectedItem.type === 'player') {
      const fresh = list.find((p) => p.id === selectedItem.playerId);
      if (fresh) {
        selectedItem.x = fresh.x;
        selectedItem.z = fresh.z;
        selectedItem.veh = fresh.veh;
        selectedItem.name = fresh.nick;
        selectedItem.sub = fresh.veh
          ? `正在驾乘 ${getVehicleDisplayName(fresh.veh)} · 室外在线`
          : fresh.residentNo
            ? `柳州居民 #${fresh.residentNo} · 室外自由漫游`
            : '室外自由漫游中';
        renderMapPopover(selectedItem);
      }
    }
    if (forceList || sig !== lastOnlineSig) {
      lastOnlineSig = sig;
      drawBigMap();
    }
  }

  async function fetchOnlineMapPlayers() {
    if (disposed || mapOv.hidden || mapPlayersFetching) return;
    mapPlayersFetching = true;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    mapPlayersAbortCtrl = ctrl;
    const timeoutId = ctrl ? window.setTimeout(() => ctrl.abort(), 10000) : null;
    try {
      const res = await fetch('/api/map/players', {
        cache: 'no-store',
        signal: ctrl?.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.players)) {
          apiMapPlayers = data.players;
        }
      }
    } catch {
      // 静态/离线模式或超时/临时网络波动时静默降级，绝不锁死 mapPlayersFetching
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (mapPlayersAbortCtrl === ctrl) mapPlayersAbortCtrl = null;
      mapPlayersFetching = false;
      if (!disposed && !mapOv.hidden) syncOnlinePlayersUI();
    }
  }

  function startOnlineMapPolling() {
    stopOnlineMapPolling();
    fetchOnlineMapPlayers();
    mapPlayersPollTimer = window.setInterval(fetchOnlineMapPlayers, 2500);
  }

  function stopOnlineMapPolling() {
    if (mapPlayersPollTimer) {
      clearInterval(mapPlayersPollTimer);
      mapPlayersPollTimer = null;
    }
    if (mapPlayersAbortCtrl) {
      try {
        mapPlayersAbortCtrl.abort();
      } catch {
        // ignore abort error
      }
      mapPlayersAbortCtrl = null;
    }
  }

  function startPanTo(cx, cz, targetScale = null, duration = 0.3) {
    const dest = boundAtlasView({ cx, cz, scale: targetScale ?? view.scale }, cachedStageW, cachedStageH);
    panAnim = {
      fromCx: view.cx,
      fromCz: view.cz,
      fromScale: view.scale,
      toCx: dest.cx,
      toCz: dest.cz,
      toScale: dest.scale,
      elapsed: 0,
      duration: Math.max(0.08, duration),
    };
  }

  function mainCityOrigin() {
    const p=getEffectiveMapPos();
    return inLiudong(p.x,p.z)?PORT_LANDING:p;
  }

  function tripWaypoint(target) {
    return nextLeg(target,player.position,maanshanScenic);
  }

  function getMapAnchors() {
    const mp = mainCityOrigin();
    const out = [];

    // 1) 柳州建筑地标、已购/主宅房产 & 游玩项目（不再在侧栏混入在线玩家名字，保持导览清爽）
    const combinedLandmarkAnchors = [...anchors, ...propertyAnchors];
    for (let i = 0; i < combinedLandmarkAnchors.length; i++) {
      const a = combinedLandmarkAnchors[i];
      if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.z)) continue;
      const rawName = String(a.name || '');
      const isPrimaryHome = Boolean(a.isPrimaryHome || (a.isHome && a.isPrimaryHome !== false));
      const isOwnedProperty = Boolean(a.isOwnedProperty || isPrimaryHome);
      const isPropertyPortal = Boolean(a.isPropertyPortal || isOwnedProperty);
      const isHome = isPrimaryHome || (!isPropertyPortal && rawName.includes('湾景公寓'));
      const isPlaySpot = Boolean(a.isPlaySpot || a.isFishingSpot || a.isFishingClub);
      const isCrafted = Boolean(a.isCraftedLandmark || isPlaySpot || a.isMixc || a.isLiuZongyuanStatue);
      const isScenic = a.type === 'scenic' || WMAP_SCENIC_RE.test(rawName);
      const onIsland = a.id === 'luobozhou-island' && onLuobozhou(mp.x, mp.z);
      const navPoint = onIsland ? null : a.navPoint;
      const destination = navPoint || a;
      const isSubStreet = !isHome && !isPropertyPortal && !isCrafted && WMAP_SUB_STREET_RE.test(rawName);
      out.push({
        ...a,
        navPoint,
        key: `landmark:${a.id || rawName}`,
        type: a.type || 'landmark',
        category: a.category || (isPlaySpot ? 'play' : 'landmark'),
        isHome,
        isPrimaryHome,
        isOwnedProperty,
        isPropertyPortal,
        propertyId: a.propertyId || (a._isApt1802Base ? 'apt_1802' : ''),
        isPlaySpot,
        isFishingClub: Boolean(a.isFishingClub),
        isFishingSpot: Boolean(a.isFishingSpot),
        isFreeFishingSpot: Boolean(a.isFreeFishingSpot),
        fishingSpotId: a.fishingSpotId || null,
        isCraftedLandmark: isCrafted,
        badgeText:
          a.badgeText ||
          (isPrimaryHome || isHome
            ? '主宅'
            : isOwnedProperty
              ? '已购'
              : isPropertyPortal
                ? '豪宅'
                : a.playBadge
                  ? a.playBadge
                  : a.isFishingSpot
                    ? (a.isFreeFishingSpot ? '野钓' : '精钓')
                    : a.isFishingClub
                      ? '精钓'
                      : isScenic ? '景区' : '地标'),
        badgeClass:
          a.badgeClass ||
          (isPrimaryHome || isHome
            ? 'home'
            : isOwnedProperty
              ? 'owned'
              : isPropertyPortal
                ? 'property'
                : isPlaySpot
                  ? 'play'
                  : isCrafted
                    ? 'crafted'
                    : isScenic
                      ? 'scenic'
                      : 'landmark'),
        subLabel:
          (onIsland ? '已在岛上 · 可从南侧码头乘船返程' : a.subLabel) ||
          (isPrimaryHome || isHome
            ? '我的主宅 · 快速回家'
            : isOwnedProperty
              ? '已购房产 · 点击直达室内'
              : isPropertyPortal
                ? '柳州地标房产'
                : isScenic ? '柳州风貌名胜' : isSubStreet ? '五星商圈街口' : '柳州城市地标'),
        dist: Math.hypot(destination.x - mp.x, destination.z - mp.z),
      });
    }

    // 3) 龙城云轨 1 号环线站点
    const mrStations = monorailRef?.getStations?.();
    if (Array.isArray(mrStations) && mrStations.length) {
      for (let i = 0; i < mrStations.length; i++) {
        const st = mrStations[i];
        const ge = st.groundEntry || st.pos || { x: 0, y: 0, z: 0 };
        out.push({
          key: `monorail:${st.id ?? st.index ?? st.name}`,
          type: 'monorail',
          name: `${st.name}`,
          searchText: `龙城云轨 云轨 轻轨 站点 ${st.name} ${st.subtitle || ''}`.toLowerCase(),
          x: ge.x,
          y: ge.y,
          z: ge.z,
          dist: Math.hypot(ge.x - mp.x, ge.z - mp.z),
          category: 'monorail',
          isMonorailStation: true,
          stationIndex: st.index,
          badgeText: '云轨',
          badgeClass: 'monorail',
          subLabel: st.subtitle || '龙城云轨 1 号环线 · 观光电梯口',
        });
      }
    }

    // 4) 柳州公办高校与中学
    const schoolList = schoolsRef?.getSchools?.();
    if (Array.isArray(schoolList) && schoolList.length) {
      for (const sc of schoolList) {
        const tp = sc.teleportPos || sc.gatePos || sc.pos;
        if (!tp) continue;
        const approach = schoolApproach(sc.id);
        const isUniv = sc.tier === 'university' || sc.tier === 'vocational' || /大学|学院|职业|技师/.test(sc.name || '');
        const isFlagship = Boolean(sc.isFlagship);
        const isCrafted = Boolean(sc.crafted);
        const badgeText = isFlagship ? '1:1名校' : isUniv ? '高校' : '名校';
        const badgeClass = isFlagship ? 'crafted' : isUniv ? 'univ' : 'school';
        const visited = Boolean(sc.visited || progressStore?.isSchoolVisited?.(sc.id));
        out.push({
          key: `school:${sc.id ?? sc.name}`,
          type: 'school',
          name: sc.name,
          shortName: sc.shortName || sc.name,
          searchText: `学校 校园 公办名校 ${isUniv ? '高校' : '中学'} ${isFlagship ? '1:1实景 1:1名校 实景精雕 旗舰' : '实景校园'} ${sc.name} ${sc.shortName || ''} ${sc.district || ''} ${sc.tierLabel || ''} ${sc.motto || ''}`.toLowerCase(),
          x: tp.x,
          y: Number.isFinite(tp.y) ? tp.y : undefined,
          z: tp.z,
          yaw: Number.isFinite(sc.teleportYaw) ? sc.teleportYaw : undefined,
          dist: Math.hypot(tp.x - mp.x, tp.z - mp.z),
          category: 'school',
          isSchool: true,
          isCraftedSchool: isCrafted,
          isFlagshipSchool: isFlagship,
          isUniv,
          badgeText,
          badgeClass,
          visited,
          schoolId: sc.id,
          district: sc.district || '',
          walkVia: approach?.walkVia,
          subLabel: [sc.district, sc.tierLabel, approach?.hint].filter(Boolean).join(' · ') || '柳州公办校园',
        });
      }
    }
    // 5) 柳州 O2O 合作福利商户
    if (o2oMerchantAnchors.length > 0) {
      for (let i = 0; i < o2oMerchantAnchors.length; i++) {
        const m = o2oMerchantAnchors[i];
        out.push({
          ...m,
          key: `landmark:${m.id}`,
          type: 'o2o',
          category: 'o2o',
          isO2OMerchant: true,
          badgeText: m.couponCount > 0 ? `领券(${m.couponCount})` : 'O2O商户',
          badgeClass: 'o2o',
          dist: Math.hypot(m.x - mp.x, m.z - mp.z),
        });
      }
    }
    // 6) Phase 3-4 + 竞速测速门: 游艇码头 / 6大测速龙门（地标房产已前置合并至地标主宅分组）
    for (const groupList of [boatDockAnchors, speedTrapAnchors]) {
      for (let i = 0; i < groupList.length; i++) {
        const item = groupList[i];
        out.push({
          ...item,
          key: `landmark:${item.id}`,
          dist: Math.hypot(item.x - mp.x, item.z - mp.z),
        });
      }
    }
    out.push(...bridgePlaces(DEFAULT_LIUJIANG_BRIDGES, mp));
    // 7) 管理员后台维护的全城地名标注（小学/小区/地标等，纯名称标注，不覆盖既有导航与传送）
    const ANN_BADGE = {
      primary_school: '小学', middle_school: '中学', residential: '小区',
      landmark: '地标', park: '公园', mall: '商圈', hospital: '医院', other: '地名',
    };
    for (let i = 0; i < mapAnnotations.length; i++) {
      const a = mapAnnotations[i];
      const badge = ANN_BADGE[a.annotationCategory] || '地名';
      out.push({
        key: `annotation:${a.id}`,
        id: `annotation-${a.id}`,
        name: a.name,
        x: a.x,
        y: 0,
        z: a.z,
        type: 'annotation',
        category: 'annotation',
        isMapAnnotation: true,
        annotationCategory: a.annotationCategory,
        canTeleport: false,
        navPoint: null,
        badgeText: badge,
        badgeClass: 'annotation',
        subLabel: [badge, a.district, a.note].filter(Boolean).join(' · ') || '柳州地名标注',
        searchText: `地名 标注 小学 小区 ${a.name} ${a.district || ''} ${a.note || ''}`.toLowerCase(),
        dist: Math.hypot(a.x - mp.x, a.z - mp.z),
      });
    }
    return out;
  }

  function setMapAnnotations(items) {
    const raw = Array.isArray(items) ? items : [];
    const next = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i];
      if (!a || a.visible === false || a.visible === 0) continue;
      const x = Number(a.x), z = Number(a.z);
      const name = String(a.name || '').trim();
      const id = String(a.id || '').trim();
      if (!name || !id || seen.has(id) || !Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (x < PLINTH_BOUNDS.minX || x > PLINTH_BOUNDS.maxX || z < PLINTH_BOUNDS.minZ || z > PLINTH_BOUNDS.maxZ) continue;
      seen.add(id);
      next.push({
        id,
        name,
        x,
        z,
        annotationCategory: String(a.category || 'other'),
        district: String(a.district || ''),
        note: String(a.note || '')
          .replace(/实测住宅区\s*residential_\d+/gi, '柳州实测住宅区')
          .replace(/实测功能区\s*school_\d+/gi, '柳州实测公办学校')
          .replace(/\b(?:residential|school)_\d+\b/gi, '')
          .trim(),
      });
    }
    mapAnnotations = next;
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  function setSpeedTrapPois(sites) {
    const raw = Array.isArray(sites) ? sites : [];
    speedTrapAnchors = raw
      .filter((s) => s && Number.isFinite(Number(s.x)) && Number.isFinite(Number(s.z)))
      .map((s, i) => {
        const stars = Array.isArray(s.starTargets) ? s.starTargets : null;
        const targetTxt = stars
          ? `1★ ${stars[0]} / 2★ ${stars[1]} / 3★ ${stars[2]} km/h`
          : `推荐 ${s.targetKmh || 90} km/h`;
        const trapY = Number.isFinite(Number(s.refY))
          ? Number(s.refY)
          : Number.isFinite(Number(s.y))
            ? Number(s.y)
            : undefined;
        const trapYaw =
          Number.isFinite(Number(s.dirX)) && Number.isFinite(Number(s.dirZ))
            ? Math.atan2(Number(s.dirX), Number(s.dirZ))
            : Number.isFinite(Number(s.yaw))
              ? Number(s.yaw)
              : undefined;
        return {
          id: `speedtrap-${s.id || i}`,
          speedTrapId: s.id || `trap_${i}`,
          name: `测速 · ${s.name || '龙城测速门'}`,
          x: Number(s.x),
          y: trapY,
          refY: trapY,
          z: Number(s.z),
          yaw: trapYaw,
          isBridge: Boolean(s.isBridge),
          type: 'play',
          category: 'play',
          isPlaySpot: true,
          isSpeedTrap: true,
          badgeText: s.tierLabel || '测速',
          badgeClass: 'play',
          subLabel: `${s.district || '柳州主干道'} · ${targetTxt}`,
          searchText: `测速 龙门 极速 飙车 抓拍 漂移 ${s.name || ''} ${s.district || ''}`.toLowerCase(),
        };
      });
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  function setBoatDockPois(docks) {
    const raw = Array.isArray(docks) ? docks : [];
    boatDockAnchors = raw
      .filter((d) => d && Number.isFinite(Number(d.x)) && Number.isFinite(Number(d.z)))
      .map((d, i) => ({
        id: `dock-${d.id || i}`,
        dockId: d.id,
        name: d.name || '百里柳江私家船坞',
        x: Number(d.x),
        y: Number.isFinite(Number(d.y)) ? Number(d.y) : undefined,
        z: Number(d.z),
        yaw: Number.isFinite(Number(d.yaw)) ? Number(d.yaw) : undefined,
        type: 'play',
        category: 'play',
        isPlaySpot: true,
        isBoatDock: true,
        badgeText: '船坞',
        badgeClass: 'play',
        subLabel: `${d.district || '百里柳江'} · 游艇 / 摩托艇 / 画舫登船码头`,
        searchText: `船坞 码头 游艇 摩托艇 画舫 冲浪板 水上载具 ${d.name || ''} ${d.district || ''}`.toLowerCase(),
      }));
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  function rebuildPropertyAnchors() {
    const raw = Array.isArray(cachedRawPropertyPois) ? cachedRawPropertyPois : [];
    const ownedSet = new Set(['apt_1802']);
    for (const id of ownedPropertyIdSet) {
      if (id) ownedSet.add(String(id));
    }
    const unlockAll = Boolean(progressStore?.isUnlockAll?.());
    const curPrimaryId = String(primaryPropertyId || 'apt_1802');
    propertyAnchors = raw
      .filter((p) => {
        if (!p || p.id === 'apt_1802') return false;
        const px = Number(p.portal?.x ?? p.x);
        const pz = Number(p.portal?.z ?? p.z);
        return Number.isFinite(px) && Number.isFinite(pz);
      })
      .map((p) => {
        const px = Number(p.portal?.x ?? p.x);
        const py = Number(p.portal?.y ?? p.y);
        const pz = Number(p.portal?.z ?? p.z);
        const isPrimary = p.id === curPrimaryId;
        const isOwned = Boolean(isPrimary || ownedSet.has(p.id) || Number(p.price) <= 0 || unlockAll);
        const areaStr = p.areaSqm ? `${p.areaSqm}㎡` : '';
        const districtStr = p.district || '柳州';
        const subLabel = isPrimary
          ? `${districtStr}${areaStr ? ` · ${areaStr}` : ''} · 当前主宅 · 一键直达室内`
          : isOwned
            ? `${districtStr}${areaStr ? ` · ${areaStr}` : ''} · 已购房产 · 点击直达室内`
            : `${districtStr}${areaStr ? ` · ${areaStr}` : ''} · ¥${Number(p.price || 0).toLocaleString()}`;
        return {
          id: `prop-${p.id}`,
          propertyId: p.id,
          name: p.name || p.shortLabel || '柳州地标房产',
          shortLabel: p.shortLabel || p.name || '柳州地标房产',
          x: px,
          y: Number.isFinite(py) ? py : undefined,
          z: pz,
          yaw: Number.isFinite(Number(p.portal?.yaw ?? p.yaw))
            ? Number(p.portal?.yaw ?? p.yaw)
            : p.id === 'diwang_72f'
              ? 3.142
              : undefined,
          type: 'landmark',
          category: 'landmark',
          isPropertyPortal: true,
          isPrimaryHome: isPrimary,
          isOwnedProperty: isOwned,
          isHome: isPrimary,
          badgeText: isPrimary ? '主宅' : isOwned ? '已购' : '豪宅',
          badgeClass: isPrimary ? 'home' : isOwned ? 'owned' : 'property',
          subLabel,
          searchText: `房产 豪宅 置业 ${isPrimary ? '主宅 当前主宅 家 回家' : isOwned ? '已购 已购置' : '豪宅 可置业'} ${p.name || ''} ${p.shortLabel || ''} ${p.district || ''}`.toLowerCase(),
        };
      });
  }

  function setPrimaryHome(propDef) {
    const def = propDef && typeof propDef === 'object' ? propDef : null;
    const pid = String(def?.id || 'apt_1802').trim() || 'apt_1802';
    const fullName = String(def?.name || '柳江湾景公寓 1802 室').trim() || '柳江湾景公寓 1802 室';
    const shortLabel = String(def?.shortLabel || def?.name || '柳江湾景公寓 1802 室').trim() || '柳江湾景公寓 1802 室';
    const portalRaw = def?.portal || (Number.isFinite(Number(def?.x)) && Number.isFinite(Number(def?.z)) ? { x: Number(def.x), y: Number(def.y), z: Number(def.z) } : null);
    primaryHomeDef = {
      id: pid,
      name: fullName,
      shortLabel,
      district: String(def?.district || '东门滨江'),
      portal: portalRaw || { x: -56, y: -2.18, z: 360 },
    };
    primaryHomeOverrideName = def?.name ? fullName : '';
    miniDirty = true;
    stats.apartmentRoom = fullName;
    primaryPropertyId = pid;
    ownedPropertyIdSet.add(pid);

    const homeBtn = menu.querySelector('[data-m="home"]');
    if (homeBtn) {
      homeBtn.innerHTML = `<b>回到主宅</b><small>${escapeHtml(def?.shortLabel || def?.name || '柳江湾景公寓 1802 室')} · 一键直达</small>`;
    }
    syncProgressUI();
    syncPrimaryHomeMapMeta();
    rebuildPropertyAnchors();
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  function setPropertyPois(props, opts = {}) {
    cachedRawPropertyPois = Array.isArray(props) ? props : [];
    const storeProps = progressStore?.getPropertiesState?.() || null;
    if (Array.isArray(opts?.ownedIds)) {
      ownedPropertyIdSet = new Set(['apt_1802', ...opts.ownedIds.filter(Boolean).map(String)]);
    } else if (Array.isArray(storeProps?.owned)) {
      ownedPropertyIdSet = new Set(['apt_1802', ...storeProps.owned.filter(Boolean).map(String)]);
    }
    if (typeof opts?.primaryId === 'string' && opts.primaryId.trim()) {
      primaryPropertyId = opts.primaryId.trim();
      ownedPropertyIdSet.add(primaryPropertyId);
    } else if (!primaryPropertyId && storeProps?.primaryId) {
      primaryPropertyId = String(storeProps.primaryId);
      ownedPropertyIdSet.add(primaryPropertyId);
    }
    syncPrimaryHomeMapMeta();
    rebuildPropertyAnchors();
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  const O2O_MERCHANT_YAW_DEFAULTS = Object.freeze({
    merchant_binjiang_tongshui: 0,
    merchant_qingyun_luosifen: 0,
    merchant_mixc_coffee: -3.142,
  });

  function setO2OEnabled(enabled) {
    const next = enabled === true;
    if (o2oEnabled === next) return;
    o2oEnabled = next;
    menu.querySelector('[data-m="o2oCoupons"]').hidden = !next;
    wmapTabsEl.querySelector('[data-wmap-cat="o2o"]').hidden = !next;
    if (next) {
      couponWallet = mountCouponWallet();
      return;
    }
    couponWallet?.close();
    couponWallet?.dispose();
    couponWallet = null;
    if (waypoint?.isO2OMerchant) {
      waypoint = null;
      syncWaypointToRoadNav(null);
      locTimer = 0;
      miniDirty = true;
    }
    const inCatalog = wmapCategory === 'o2o';
    if (selectedItem?.isO2OMerchant) closeMapPopover();
    hideHoverTooltip();
    if (inCatalog) {
      wmapCategory = 'all';
      wmapSearchEl.value = '';
      syncWmapTabs();
    }
    setO2OMerchantPois([]);
    if (inCatalog && !mapOv.hidden) focusAtlasPlaces();
  }

  function setO2OMerchantPois(merchants) {
    const raw = o2oEnabled && Array.isArray(merchants) ? merchants : [];
    const next = [];
    for (let i = 0; i < raw.length; i++) {
      const m = raw[i];
      if (!m || m.active === false) continue;
      const mx = Number(m.x);
      const mz = Number(m.z);
      if (!Number.isFinite(mx) || !Number.isFinite(mz)) continue;
      const my = Number(m.y);
      const merchantId = String(m.id || '').trim();
      const id = `o2o-${merchantId || i}`;
      const yawRaw = Number(m.yaw);
      const defaultYaw = Number.isFinite(yawRaw)
        ? yawRaw
        : Number.isFinite(O2O_MERCHANT_YAW_DEFAULTS[merchantId])
          ? O2O_MERCHANT_YAW_DEFAULTS[merchantId]
          : 0;
      const couponCount = Number.isFinite(Number(m.couponCount))
        ? Math.max(0, Math.floor(Number(m.couponCount)))
        : Array.isArray(m.coupons)
          ? m.coupons.filter((c) => c && c.active !== false).length
          : 0;
      const subParts = [m.category, m.district, m.address].filter((s) => typeof s === 'string' && s.trim());
      next.push({
        id,
        merchantId,
        name: String(m.name || '合作商户').trim() || '合作商户',
        x: mx,
        // 商户传送始终以实测地表高程为基准（禁止受高屋顶或默认 y=0 污染）
        y: undefined,
        z: mz,
        yaw: defaultYaw,
        isO2OMerchant: true,
        isPlaySpot: true,
        playBadge: couponCount > 0 ? '领券' : '商户',
        couponCount,
        subLabel: subParts.join(' · ') || '柳州 O2O 合作门店 · 导航到店领券',
        searchText: `o2o 商户 商家 门店 优惠券 领券 福利 ${m.name || ''} ${m.category || ''} ${m.district || ''} ${m.address || ''} ${m.description || ''}`.toLowerCase(),
      });
    }
    o2oMerchantAnchors = next;
    if (mapOv.hidden && !o2oEnabled) {
      wmapListEl._items = [];
      wmapListEl.replaceChildren();
      lastHitTargets = [];
    }
    if (mapOv && !mapOv.hidden) {
      renderLandmarkList(wmapSearchEl?.value || '');
      drawBigMap();
    }
  }

  function resolveTeleportPreferredY(tx, tz, item = null) {
    if (item) {
      if (Number.isFinite(item.tpY)) return item.tpY;
      if (Number.isFinite(item.y)) return item.y;
      if (Number.isFinite(item.refY)) return item.refY;
    }
    if (typeof collision?.sampleTerrainY === 'function') {
      const ty = collision.sampleTerrainY(tx, tz);
      if (Number.isFinite(ty)) return ty;
    }
    if (typeof collision?.sampleWalkableY === 'function') {
      const s = collision.sampleWalkableY(tx, tz, null);
      if (s && Number.isFinite(s.terrainY)) return s.terrainY;
    }
    return null;
  }

  function teleportOutdoorSafe(x, z, y = null, opts = null) {
    if (indoorManager?.isIndoors?.()) {
      indoorManager.exitZone({ skipTeleport: true });
    }
    // 禁止对普通地面坐标盲传 null（会触发 sampleWalkableY 最高屋顶/云轨梁坠落 Bug）；默认回落至地形基准高程
    const safePrefY = Number.isFinite(y) ? y : resolveTeleportPreferredY(x, z, null);
    player.teleport(x, z, Number.isFinite(safePrefY) ? safePrefY : null, { ...(opts || {}), exitIndoor: true });
  }

  function setNavToMapItem(item) {
    if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.z)) return;
    if (item.canTeleport === false && item.navPoint === null) return;
    const dest = item.navPoint || item;
    const wpName = item.type === 'player' ? `玩家 · ${item.name}` : item.navLabel || item.name;
    const shuttleDock = item.id === 'luobozhou-island' || item.id === 'crafted-luobozhou-sunset-bar';
    waypoint = tripWaypoint({ x: dest.x, z: dest.z, name: wpName, isO2OMerchant: Boolean(item.isO2OMerchant), shuttleDock });
    const route = syncWaypointToRoadNav(waypoint);
    if (!waypoint.afterTrip && (item.walkVia || (item.canTeleport === false && item.type !== 'bridge'))) {
      waypoint.walkVia = item.walkVia;
      waypoint.walkMeters = entranceWalkMeters(waypoint, route);
      waypoint.waitingForRoad = Boolean(route?.markerOnly);
    }
    if (selectedItem === item && (waypoint.walkMeters || route?.markerOnly)) renderMapPopover(item);
    locTimer = 0;
    miniDirty = true;
    sfx()?.playUiClick?.();
    const walk = waypoint.walkMeters ? ` · 最后步行约 ${waypoint.walkMeters} 米` : '';
    if (waypoint.afterTrip) toast('已标出接驳站，下车后继续导航');
    else if (route?.markerOnly) toast('附近道路未连通，已标记目标位置');
    else toast(item.type === 'player' ? `已设导航去找 ${item.name}` : `导航目标：${wpName}${walk}`);
    drawBigMap();
  }

  function teleportToMapItem(item) {
    if (!item || item.type === 'player' || item.type === 'vehicle' || item.canTeleport === false) return;
    if (isRiverRushActivePhase(getRiverRushPhase())) {
      riverRush?.abortRun?.({ mode: 'stage' });
    }
    sfx()?.playTeleport?.();
    openMap(false);
    const tx = Number.isFinite(item.tpX) ? item.tpX : item.x;
    const tz = Number.isFinite(item.tpZ) ? item.tpZ : item.z;
    const ty = resolveTeleportPreferredY(tx, tz, item);
    const tyaw = Number.isFinite(item.tpYaw) ? item.tpYaw : item.yaw;
    const yawOpts = Number.isFinite(tyaw)
      ? { yaw: tyaw, ...(Number.isFinite(item.pitch) ? { pitch: item.pitch } : {}) }
      : Number.isFinite(item.pitch)
        ? { pitch: item.pitch }
        : null;

    if ((item.isOwnedProperty || item.isPrimaryHome) && item.propertyId && typeof enterOwnedPropertyHandler === 'function') {
      enterOwnedPropertyHandler(item.propertyId);
    } else if (item.isHome && typeof onGoHome === 'function') {
      onGoHome();
    } else if (item.isMonorailStation || item.type === 'monorail') {
      teleportOutdoorSafe(tx, tz, ty, { ...(yawOpts || {}), exact: Number.isFinite(item.y) });
      toast(`已传送至 龙城云轨 · ${item.name}（地面观光电梯口）`);
    } else if (item.isFishingClub || item.isFishingSpot) {
      const spotId = item.fishingSpotId || 'fengqing-fishing-club';
      const cp = getFishingClubPos(spotId);
      const fx = cp ? cp.x : tx;
      const fz = cp ? cp.z : tz;
      const fy = Number.isFinite(cp?.y) ? cp.y : ty;
      const fyaw = Number.isFinite(cp?.yaw) ? cp.yaw : tyaw;
      fishing?.close?.();
      teleportOutdoorSafe(fx, fz, fy, Number.isFinite(fyaw) ? { yaw: fyaw, exact: !player.mode || player.mode === 'foot' } : null);
      const spInfo = fishing?.getSpotById?.(spotId);
      if (spInfo) {
        toast(`已传送至「${spInfo.fullName || spInfo.name}」（${spInfo.free ? '免费野钓台' : '龙城大钓场'} · ${spInfo.bayCount || 6} 席钓位）`);
      } else {
        toast(`已传送至 ${item.name || '龙城大钓场'}`);
      }
    } else if (item.id === ARCADE_MAP.id) {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      toast('前方龙城电玩城 · 左侧投篮、右侧套圈、直走对弈');
    } else if (item.isMixc) {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      toast('已传送至 柳州万象城 广场（北望文昌路对面即广西科技大学南大门）');
    } else if (item.isLiuZongyuanStatue) {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      toast('已传送至 柳宗元雕像（西江路×静兰路 30m 实景花岗岩雕像）');
    } else if (item.isOrientalPearlTower) {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      toast('已传送至 东方明珠塔观景点（河东东翼 · 360m 观光塔）');
    } else if (item.isSchool || item.type === 'school') {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      const scToast =
        item.schoolId === 'gxust-wenchang'
          ? `已传送至 ${item.name} 1:1 实景南大门（正对万象城，入内可看宗元广场 / 科教中心 / 写黑板 / 广播 / 登天台）`
          : item.schoolId === 'liutie-yizhong'
            ? `已传送至 ${item.name} 1:1 实景北大门（入内可参观红砖老校舍 / 400m 操场 / 进高三(1)班写黑板 / 广播 / 登天台）`
            : item.isFlagshipSchool
              ? `已传送至 ${item.name} 1:1 实景主校门（进教学楼可写黑板 / 校园广播 / 登露天观景天台）`
              : `已传送至 ${item.name} 实景校园正门（入校进教学楼可写黑板 / 校园广播 / 登露天观景天台）`;
      toast(scToast);
    } else {
      teleportOutdoorSafe(tx, tz, ty, yawOpts);
      toast(item.id===EXCURSION_ANCHOR.id ? '风情港西天井 · 靠近站牌免费乘车' : `已传送至 ${item.name}`);
    }
  }

  function normalizeMapItemFromHit(hit) {
    if (!hit) return null;
    const d = hit.data || {};
    if (hit.type === 'player') {
      const vehName = d.veh ? getVehicleDisplayName(d.veh) : '';
      return {
        key: hit.key,
        type: 'player',
        playerId: String(d.id ?? hit.id),
        name: d.nick || hit.name,
        residentNo: d.residentNo ? String(d.residentNo) : '',
        veh: d.veh || null,
        badgeText: '在线玩家',
        badgeClass: 'player',
        sub: vehName
          ? `正在驾乘 ${vehName} · 室外在线`
          : d.residentNo
            ? `柳州居民 #${d.residentNo} · 室外自由漫游`
            : hit.sub || '室外自由漫游中',
        x: hit.x,
        z: hit.z,
        isOnlinePlayer: true,
      };
    }
    if (hit.type === 'vehicle') {
      return {
        key: hit.key,
        type: 'vehicle',
        name: hit.name,
        badgeText: '我的载具',
        badgeClass: 'vehicle',
        sub: hit.sub || '当前已停放 · 可设为导航快速找回',
        x: hit.x,
        z: hit.z,
      };
    }
    return d;
  }

  function renderMapPopover(item) {
    if (!wmapPopoverEl) return;
    if (!item) {
      wmapPopoverEl.hidden = true;
      return;
    }
    const mp = mainCityOrigin();
    const dest = item.navPoint || item;
    const distStr = formatMapDist(Math.hypot(dest.x - mp.x, dest.z - mp.z));
    const visitedTag = item.isSchool && item.visited ? '<span class="wmap-item-badge visited">已打卡</span>' : '';
    const walk = waypoint?.walkMeters && waypoint.x === dest.x && waypoint.z === dest.z
      ? `最后步行约 ${waypoint.walkMeters} 米` : '';
    const hint = roadNav?.isMarkerOnly?.(dest) ? '道路未连通，仅标记位置' : walk;
    const subText = [hint, item.sub || item.subLabel].filter(Boolean).join(' · ');
    const tpBtnText = item.isPrimaryHome ? '一键回家' : item.isOwnedProperty ? '直达室内' : '立即传送';
    const navText = item.type === 'bridge' ? '导航到桥头' : item.navPoint ? '前往码头' : '设为导航';
    const actionsHtml = item.canTeleport === false
      ? `${item.navPoint !== null ? '<button type="button" class="wmap-pop-btn nav" data-pop-act="nav">' + navText + '</button>' : ''}
         <button type="button" class="wmap-pop-btn focus" data-pop-act="focus">${ICON.locate}<span>${item.type === 'bridge' ? '查看桥位' : '定位视野'}</span></button>`
      : item.type === 'player'
        ? `<button type="button" class="wmap-pop-btn nav" data-pop-act="nav">${ICON.navArrow}<span>导航去找 TA</span></button>
           <button type="button" class="wmap-pop-btn focus" data-pop-act="focus">${ICON.locate}<span>定位视野</span></button>`
        : item.type === 'vehicle'
          ? `<button type="button" class="wmap-pop-btn nav" data-pop-act="nav">${ICON.navArrow}<span>设为导航</span></button>
             <button type="button" class="wmap-pop-btn focus" data-pop-act="focus">${ICON.locate}<span>定位视野</span></button>`
          : `<button type="button" class="wmap-pop-btn nav" data-pop-act="nav">${ICON.navArrow}<span>设为导航</span></button>
             <button type="button" class="wmap-pop-btn primary" data-pop-act="tp">${ICON.tpBolt}<span>${tpBtnText}</span></button>`;

    wmapPopoverEl.innerHTML = `
      <div class="wmap-pop-top">
        <div class="wmap-pop-head">
          <div class="wmap-pop-tags">
            <span class="wmap-item-badge ${escapeHtml(item.badgeClass || 'landmark')}">${escapeHtml(item.badgeText || '地标')}</span>
            ${visitedTag}
            ${distStr ? `<span class="wmap-pop-dist">距你 ${escapeHtml(distStr)}</span>` : ''}
          </div>
          <div class="wmap-pop-title">${escapeHtml(item.name)}</div>
          ${subText ? `<div class="wmap-pop-sub">${escapeHtml(subText)}</div>` : ''}
        </div>
        <button type="button" class="wmap-pop-close" data-pop-close title="关闭详情">${ICON.close}</button>
      </div>
      <div class="wmap-pop-acts">${actionsHtml}</div>`;
    wmapPopoverEl.hidden = false;
  }

  function closeMapPopover() {
    selectedKey = null;
    selectedItem = null;
    if (wmapPopoverEl) {
      wmapPopoverEl.hidden = true;
      wmapPopoverEl.replaceChildren();
    }
    wmapListEl?.querySelectorAll('.wmap-item.selected').forEach((el) => el.classList.remove('selected'));
  }

  function syncSidebarSelected() {
    if (!wmapListEl) return;
    wmapListEl.querySelectorAll('.wmap-item').forEach((el) => {
      el.classList.toggle('selected', Boolean(selectedKey && el.dataset.wmapKey === selectedKey));
    });
  }

  function selectMapItem(item, { pan = false, zoom = null } = {}) {
    if (!item) {
      closeMapPopover();
      drawBigMap();
      return;
    }
    selectedKey = item.key || null;
    selectedItem = item;
    renderMapPopover(item);
    syncSidebarSelected();
    if (pan && Number.isFinite(item.x) && Number.isFinite(item.z)) {
      const isSub = WMAP_SUB_STREET_RE.test(item.name || '');
      const desiredScale = zoom != null ? zoom : isSub ? Math.max(view.scale, 0.86) : Math.max(view.scale, 0.62);
      // 横屏手机详情卡位于底部，给选中的点预留上方空间。
      const offset = cachedStageH < 520 ? Math.min(68, cachedStageH * 0.15) : 0;
      startPanTo(item.x, item.z + offset / desiredScale, desiredScale, 0.32);
    }
    drawBigMap();
  }

  let lastHoverHtml = '';
  let lastHoverTransform = '';
  let lastHoverActive = false;
  let cachedHoverW = 160;
  let cachedHoverH = 30;
  let cachedStageW = 800;
  let cachedStageH = 600;

  function hideHoverTooltip() {
    if (wmapHoverEl && !wmapHoverEl.hidden) {
      wmapHoverEl.hidden = true;
      wmapHoverEl.replaceChildren();
    }
    lastHoverHtml = '';
    lastHoverTransform = '';
    if (lastHoverActive) {
      lastHoverActive = false;
      bigCanvas.classList.remove('is-hover');
    }
  }

  function updateHoverTooltip(hit, cssX, cssY) {
    if (!wmapHoverEl || !wmapStageEl) return;
    if (!hit) {
      hideHoverTooltip();
      return;
    }
    const mp = mainCityOrigin();
    const distStr = formatMapDist(Math.hypot(hit.x - mp.x, hit.z - mp.z));
    const badgeClass = hit.type === 'cluster' ? 'crafted' :
      hit.type === 'player' || hit.type === 'vehicle' ? hit.type : hit.data?.badgeClass || 'landmark';
    const nextHtml = `<span class="wmap-item-badge ${escapeHtml(badgeClass)}">${escapeHtml(hit.badge || '地标')}</span><span class="wmap-hover-name">${escapeHtml(hit.name)}</span>${distStr ? `<span class="wmap-hover-dist">${escapeHtml(distStr)}</span>` : ''}`;
    if (nextHtml !== lastHoverHtml || wmapHoverEl.hidden) {
      lastHoverHtml = nextHtml;
      wmapHoverEl.innerHTML = nextHtml;
      wmapHoverEl.hidden = false;
      if (!lastHoverActive) {
        lastHoverActive = true;
        bigCanvas.classList.add('is-hover');
      }
      cachedHoverW = wmapHoverEl.offsetWidth || 160;
      cachedHoverH = wmapHoverEl.offsetHeight || 30;
    }
    const stageW = cachedStageW || wmapStageEl.clientWidth || 800;
    const stageH = cachedStageH || wmapStageEl.clientHeight || 600;
    let tx = cssX + 14;
    let ty = cssY - cachedHoverH - 12;
    if (tx + cachedHoverW > stageW - 12) tx = Math.max(10, cssX - cachedHoverW - 14);
    if (ty < 12) ty = Math.min(stageH - cachedHoverH - 12, cssY + 16);
    const nextTransform = `translate3d(${Math.round(tx)}px, ${Math.round(ty)}px, 0)`;
    if (lastHoverTransform !== nextTransform) {
      lastHoverTransform = nextTransform;
      wmapHoverEl.style.transform = nextTransform;
    }
  }

  function renderLandmarkList(filter = '') {
    const q = filter.trim().toLowerCase();
    if (wmapSearchClrEl) wmapSearchClrEl.hidden = !q;
    const list = filterAtlasItems(getMapAnchors(), wmapCategory, q);
    updateOnlineBadges();
    placesRevision++;
    wmapResultsEl.textContent = (mainCityOrigin()===PORT_LANDING ? '从风情港出发' : q ? '搜索结果' : '由近到远') + ' · ' + list.length + ' 处';
    if (!list.length) {
      wmapListEl.innerHTML =
        '<div class="wmap-empty"><b>未找到匹配地点</b><span>试试切换到“全部”，或搜索“风情港”“马鞍山”“白沙大桥”</span></div>';
      wmapListEl._items = [];
      return;
    }
    wmapListEl.innerHTML = list
      .map((a, i) => {
        const isSel = Boolean(selectedKey && a.key === selectedKey);
        const caption = atlasCaption(a);
        const distStr = formatMapDist(a.dist);
        const visitedTag = a.isSchool && a.visited ? '<span class="wmap-item-badge visited">已打卡</span>' : '';
        const tpShortText = a.isPrimaryHome ? '回家' : a.isOwnedProperty ? '进屋' : '传送';
        const navText = a.type === 'bridge' ? '桥头' : a.navPoint ? '码头' : '导航';
        const actsHtml = a.canTeleport === false
          ? `${a.navPoint !== null ? '<button type="button" class="wmap-mini-btn" data-wmap-pin="' + i + '">' + navText + '</button>' : ''}
             <button type="button" class="wmap-mini-btn loc" data-wmap-focus-btn="${i}">定位</button>`
          : a.isOnlinePlayer
          ? `<button type="button" class="wmap-mini-btn" data-wmap-pin="${i}">导航</button>
             <button type="button" class="wmap-mini-btn loc" data-wmap-focus-btn="${i}">定位</button>`
          : `<button type="button" class="wmap-mini-btn" data-wmap-pin="${i}">导航</button>
             <button type="button" class="wmap-mini-btn tp" data-wmap-tp="${i}">${tpShortText}</button>`;
        return `<div class="wmap-item${isSel ? ' selected' : ''}" data-wmap-row="${i}" data-wmap-key="${escapeHtml(a.key || '')}">
          <div class="wmap-item-info" data-wmap-focus="${i}">
            <div class="wmap-item-head">
              <span class="wmap-item-badge ${escapeHtml(a.badgeClass || 'landmark')}">${escapeHtml(a.badgeText || '地标')}</span>
              <span class="wmap-item-name" title="${escapeHtml(a.name)}">${escapeHtml(caption.title)}</span>
              ${visitedTag}
            </div>
            <div class="wmap-item-meta">
              <span class="wmap-item-dist">${escapeHtml(distStr)}</span>
              ${caption.sub ? `<span class="wmap-item-sep">·</span><span class="wmap-item-sub">${escapeHtml(caption.sub)}</span>` : ''}
            </div>
          </div>
          <div class="wmap-item-acts">${actsHtml}</div>
        </div>`;
      })
      .join('');
    wmapListEl._items = list;
  }

  function syncWmapTabs() {
    wmapTabsEl?.querySelectorAll('[data-wmap-cat]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.wmapCat === wmapCategory);
      btn.setAttribute('aria-pressed', String(btn.dataset.wmapCat === wmapCategory));
    });
  }

  wmapTabsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wmap-cat]');
    if (!btn || btn.hidden) return;
    sfx()?.playUiClick?.();
    wmapCategory = btn.dataset.wmapCat || 'all';
    syncWmapTabs();
    refreshAtlasFilter();
  });

  function getEffectiveMapPos() {
    const scSt = schoolsRef?.getState?.();
    if (scSt?.inSchoolInterior && scSt.activeSchoolDoorPos) {
      return scSt.activeSchoolDoorPos;
    }
    return player.position;
  }

  function focusAtlasPlaces(items = [], maxScale = 1.12) {
    const dest = fitAtlasItems(items, cachedStageW, cachedStageH, maxScale);
    hoveredKey = null;
    hideHoverTooltip();
    startPanTo(dest.cx, dest.cz, dest.scale, 0.24);
    drawBigMap();
  }

  function refreshAtlasFilter() {
    const query = wmapSearchEl.value.trim();
    closeMapPopover();
    renderLandmarkList(query);
    wmapListEl.scrollTop = 0;
    focusAtlasPlaces(query || wmapCategory !== 'all' ? wmapListEl._items : []);
  }

  function setAtlasListCollapsed(collapsed) {
    mapOv.classList.toggle('is-side-collapsed', collapsed);
    listToggle.textContent = collapsed ? '地点列表' : '收起列表';
    listToggle.setAttribute('aria-expanded', String(!collapsed));
  }

  function resizeBigMapCanvas() {
    const isNarrow = window.innerWidth <= 768;
    const fallbackW = isNarrow ? window.innerWidth : Math.max(240, window.innerWidth - 332);
    const w = Math.max(240, wmapStageEl?.clientWidth || fallbackW);
    const h = Math.max(220, wmapStageEl?.clientHeight || window.innerHeight);
    const full = Math.abs((panAnim?.toScale ?? view.scale) - minAtlasScale) < 1e-6;
    const city = wholeCityView(w, h);
    minAtlasScale = city.scale;
    cachedStageW = w;
    cachedStageH = h;
    // 仅在尺寸变化或打开时读取控件布局，避免每帧触发回流。
    controlBoxes = [];
    for (const el of atlasControls) {
      if (!el.offsetWidth || !el.offsetHeight) continue;
      controlBoxes.push({ x: el.offsetLeft - 4, y: el.offsetTop - 4, w: el.offsetWidth + 10, h: el.offsetHeight + 10 });
    }
    panAnim = null;
    resetAtlasControls();
    Object.assign(view, full ? city : boundAtlasView(view, w, h));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const nextW = Math.round(w * dpr);
    const nextH = Math.round(h * dpr);
    if (bigCanvas.width !== nextW || bigCanvas.height !== nextH) {
      bigCanvas.width = nextW;
      bigCanvas.height = nextH;
      bigMapDirty = true;
    }
  }

  window.addEventListener(
    'resize',
    () => {
      scheduleTopPillLayout();
      if (miniDialWrapEl && !miniDialResizeObserver) {
        const w = miniDialWrapEl.offsetWidth;
        if (w > 0) cachedMiniDialW = w;
      }
      miniDirty = true;
      miniTimer = 0;
      if (visible && !hidden && !document.body.classList.contains('lz-rush-cinema')) drawMini();
      if (!mapOv.hidden) {
        resizeBigMapCanvas();
        drawBigMap();
      }
    },
    hudListenerOpts
  );

  function openMap(on) {
    if (on && typeof onHudOverlayOpen === 'function') {
      onHudOverlayOpen('map');
    }
    excursion?.hide();
    mapOv.hidden = !on;
    player.setInputLocked(on);
    if (on) {
      ensureCityBaseMap();
      setAtlasListCollapsed(window.innerWidth <= 660 && window.innerWidth > window.innerHeight);
      panAnim = null;
      resetAtlasControls();
      hoveredKey = null;
      hideHoverTooltip();
      closeMapPopover();
      wmapSearchEl.value = '';
      wmapCategory = 'all';
      wmapListEl.scrollTop = 0;
      if (wmapSearchClrEl) wmapSearchClrEl.hidden = true;
      syncWmapTabs();
      updateOnlineBadges();
      renderLandmarkList('');
      const curEl = mapOv.querySelector('[data-wmap-cur]');
      if (curEl) {
        const loc = locEl.textContent;
        const area = regionEl?.textContent || '';
        const prefix = area && area !== '柳州' && !loc.includes(area) ? area + ' · ' : '';
        curEl.textContent = '当前位置：' + prefix + loc;
      }
      const tipEl = mapOv.querySelector('.wmap-tip');
      if (tipEl) {
        const isTouchUi =
          document.body.classList.contains('lz-touch-active') ||
          (window.matchMedia?.('(pointer: coarse)')?.matches && (navigator.maxTouchPoints || 0) > 0);
        tipEl.textContent = isTouchUi
          ? '双指缩放 · 点数字看附近地点'
          : '拖动平移 · 滚轮缩放 · 点数字展开 · 右键清除目标';
      }
      resizeBigMapCanvas();
      Object.assign(view, wholeCityView(cachedStageW, cachedStageH));
      drawBigMap();
      startOnlineMapPolling();
      if(inLiudong(player.position.x,player.position.z))excursionGuide().show(player.position);
    } else {
      panAnim = null;
      resetAtlasControls();
      hoveredKey = null;
      hideHoverTooltip();
      stopOnlineMapPolling();
    }
    refreshVisibility();
  }

  wmapSearchEl.addEventListener('input', refreshAtlasFilter);
  wmapSearchEl.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter' && wmapListEl._items?.length) {
      e.preventDefault();
      wmapSearchEl.blur();
      selectMapItem(wmapListEl._items[0], { pan: true });
    } else if (e.key === 'Escape') {
      wmapSearchEl.value = '';
      wmapSearchEl.blur();
      refreshAtlasFilter();
    }
  });
  wmapSearchClrEl?.addEventListener('click', () => {
    wmapSearchEl.value = '';
    refreshAtlasFilter();
    wmapSearchEl.focus();
  });
  wmapListEl.addEventListener('click', (e) => {
    const list = wmapListEl._items || [];
    const pinEl = e.target.closest('[data-wmap-pin]');
    if (pinEl) {
      const a = list[Number(pinEl.dataset.wmapPin)];
      if (a) {
        selectMapItem(a, { pan: true });
        setNavToMapItem(a);
      }
      return;
    }
    const tpEl = e.target.closest('[data-wmap-tp]');
    if (tpEl) {
      const a = list[Number(tpEl.dataset.wmapTp)];
      if (a) teleportToMapItem(a);
      return;
    }
    const focusBtn = e.target.closest('[data-wmap-focus-btn]');
    if (focusBtn) {
      const a = list[Number(focusBtn.dataset.wmapFocusBtn)];
      if (a) {
        sfx()?.playUiClick?.();
        selectMapItem(a, { pan: true, zoom: Math.max(view.scale, 0.78) });
      }
      return;
    }
    const rowEl = e.target.closest('[data-wmap-row]');
    if (rowEl) {
      const a = list[Number(rowEl.dataset.wmapRow)];
      if (a) {
        sfx()?.playUiClick?.();
        selectMapItem(a, { pan: true });
      }
    }
  });

  function cycleTime() {
    if (!allowWorldEnvCtrl()) return;
    const cur = getTimeOfDay();
    const nextTod = cur === 'day' ? 'sunset' : cur === 'sunset' ? 'night' : 'day';
    const res = setTimeOfDay(nextTod);
    syncTodUI(nextTod);
    const lbl = res?.label || TOD_LABEL[nextTod] || nextTod;
    toast(res?.syncedOnline ? `时段：${lbl}（全城已同步）` : `时段：${lbl}`);
  }
  function cycleQuality() {
    if (!perfManager || typeof perfManager.setQuality !== 'function') return;
    const cur = getCurQuality();
    const next = QUALITY_ORDER[(QUALITY_ORDER.indexOf(cur) + 1) % QUALITY_ORDER.length];
    perfManager.setQuality(next);
    syncQualityUI();
    toast(`画质已切换：${QUALITY_LABEL[next]}`);
  }

  function dispatchHudKey(code) {
    window.dispatchEvent(new KeyboardEvent('keydown', { code }));
    setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code })), 60);
  }

  const doAct = (a) => {
    if (a === 'emote') emoteWheel && emoteWheel.toggle();
    else if (a === 'view') {
      sfx()?.playUiClick?.();
      dispatchHudKey('KeyV');
    } else if (a === 'crouch') {
      sfx()?.playUiClick?.();
      dispatchHudKey('KeyC');
    } else if (a === 'photo') {
      sfx()?.playUiClick?.();
      if (typeof openDronePhotoHandler === 'function') openDronePhotoHandler();
      else toast('航拍无人机暂未就绪');
    } else if (a === 'mr-music') {
      dispatchHudKey('KeyR');
    } else if (a === 'mr-interact') {
      if (airshipRef?.isRiding?.()) airshipRef?.triggerInteract?.(player.position);
      else monorailRef?.triggerInteract?.(player.position);
    } else if (a === 'lifestyle') {
      sfx()?.playUiClick?.();
      if (typeof openLifestyleHubHandler === 'function') openLifestyleHubHandler();
    } else if (a === 'leaderboard') {
      sfx()?.playUiClick?.();
      if (typeof onOpenLeaderboard === 'function') onOpenLeaderboard();
    } else if (a === 'mail') {
      sfx()?.playUiClick?.();
      if (typeof openMailHandler === 'function') openMailHandler();
      else toast('系统邮箱暂未就绪');
    } else if (a === 'garage') {
      if (typeof onOpenGarage === 'function') onOpenGarage();
      else window.dispatchEvent(new CustomEvent('lz:open-garage'));
    } else if (a === 'summon') {
      if (player.mode === 'foot') {
        const before = toastSeq;
        player.summonBike?.();
        if (toastSeq === before) toast(isTouchHudActive() ? '电动车已到身边 · 点击上车' : '电动车已到身边 · 按 E 上车');
      } else toast('已经在车上了');
    } else if (a === 'summonCar') {
      if (player.mode === 'drive') {
        toast('已经在 AE86 车内了');
      } else if (typeof player.summonCar === 'function') {
        const before = toastSeq;
        player.summonCar();
        if (toastSeq === before) toast(isTouchHudActive() ? 'AE86 拓海号已开到身边 · 点击上车' : 'AE86 拓海号已开到身边 · 按 E 上车');
      } else {
        toast('AE86 载具尚未就绪');
      }
    } else if (a === 'driftChallenge') {
      sfx()?.playUiClick?.();
      if (missionManager && typeof missionManager.startDriftChallenge === 'function') {
        const ok = missionManager.startDriftChallenge();
        if (!ok) toast('请先驾驶四轮车在室外空旷路段开启漂移挑战', 2400);
      } else {
        toast('漂移挑战系统尚未就绪');
      }
    } else if (a === 'headlights') {
      sfx()?.playUiClick?.();
      player.toggleHeadlights?.();
    } else if (a === 'hazards') {
      sfx()?.playUiClick?.();
      player.toggleHazards?.();
    } else if (a === 'switchSeat') {
      sfx()?.playUiClick?.();
      player.switchSeat?.();
    } else if (a === 'dismount') {
      sfx()?.playUiClick?.();
      dispatchHudKey('KeyE');
    } else if (a === 'unstuck') {
      sfx()?.playUiClick?.();
      player.unstuck();
    } else if (a === 'map') {
      sfx()?.playUiClick?.();
      openMap(mapOv.hidden);
    } else if (a === 'time') {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      cycleTime();
    } else if (a === 'weather') {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      const res = typeof onCycleWeather === 'function' ? onCycleWeather() : worldClock?.cycleWeather?.();
      syncWeatherUI();
      const w = res || worldClock?.getWeather?.();
      if (w) {
        const lbl = WEATHER_LABEL_MAP[w.id] || w.label;
        toast(w.syncedOnline ? `天气：${lbl}（全城已同步）` : `天气：${lbl}`);
      }
    } else if (a === 'quality') {
      sfx()?.playUiClick?.();
      cycleQuality();
    } else if (a === 'hide') {
      sfx()?.playUiClick?.();
      hidden = !hidden;
      if (hidden) closeAudioPop();
      refreshVisibility();
    } else if (a === 'otherworld') {
      if (!allowWorldEnvCtrl()) return;
      if (typeof onToggleOtherworld === 'function') {
        onToggleOtherworld();
      }
      if (typeof getOtherworldState === 'function') {
        setOtherworldState(getOtherworldState());
      }
    } else if (a === 'fullscreen') {
      sfx()?.playUiClick?.();
      toggleFullscreen();
    } else if (a === 'cursor-unlock') {
      sfx()?.playUiClick?.();
      if (document.pointerLockElement === engine.renderer.domElement && typeof document.exitPointerLock === 'function') {
        try {
          document.exitPointerLock();
        } catch {
          /* ignore */
        }
      }
      toast(`单击 ${getCursorUnlockKeyLabel()} 唤出鼠标（全屏下不退全屏）· 点击画面空白处恢复视角`, 2600);
    } else if (a === 'menu') {
      sfx()?.playUiClick?.();
      openMenu(menu.hidden);
    }
  };

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-audio-mute]') || e.target.closest('[data-audio-mute-lbl]')) {
      const se = sfx();
      if (se && typeof se.toggleMuted === 'function') {
        se.unlock?.();
        const muted = se.toggleMuted();
        syncAudioUI(se.getPrefs?.());
        if (!muted) se.playUiClick?.();
      }
      return;
    }
    if (e.target.closest('[data-audio-toggle]')) {
      sfx()?.playUiClick?.();
      syncAudioUI();
      if (!audioPopEl) return;
      const willOpen = audioPopEl.hidden;
      audioPopEl.hidden = !willOpen;
      audioToggleBtn?.classList.toggle('on', willOpen);
      return;
    }
    const zoomBtn = e.target.closest('[data-mm-zoom]');
    if (zoomBtn) {
      miniPpm = zoomBtn.dataset.mmZoom === 'in' ? Math.min(1.6, miniPpm * 1.25) : Math.max(0.45, miniPpm * 0.8);
      miniTimer = 0;
      return;
    }
    if (e.target.closest('[data-hotspot-pill]')) {
      const p = cityPulse?.getCurrentPulse?.();
      if (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z))) {
        sfx()?.playUiClick?.();
        const wpName = p.area || p.name || '此刻全城热点';
        waypoint = tripWaypoint({ x: Number(p.x), z: Number(p.z), name: wpName });
        syncWaypointToRoadNav(waypoint);
        const targetY = Number.isFinite(Number(p.y)) ? Number(p.y) : -2.0;
        day1Director?.setNavigationBeacon?.(Number(p.x), targetY, Number(p.z), wpName);
        hotspotBeaconActive = true;
        locTimer = 0;
        miniDirty = true;
        miniTimer = 0;
        if (mapOv && !mapOv.hidden) drawBigMap();
        toast(`已导航至全城热点「${wpName}」${p.bonusLabel ? `（${p.bonusLabel}）` : ''}`, 2800);
      }
      return;
    }
    if (e.target.closest('[data-clear-wp]')) {
      waypoint = null;
      syncWaypointToRoadNav(null);
      if (hotspotBeaconActive) {
        hotspotBeaconActive = false;
        day1Director?.clearNavigationBeacon?.();
      }
      locTimer = 0;
      notifyWaypointCleared();
      return;
    }
    const mrActBtn = e.target.closest('[data-mr-act]');
    if (mrActBtn) {
      e.stopPropagation();
      sfx()?.playUiClick?.();
      const ma = mrActBtn.dataset.mrAct;
      if (ma === 'view') {
        if (player?.isExternalRiding && typeof player?.setTouchKey === 'function') {
          player.setTouchKey('KeyV', true);
          player.setTouchKey('KeyV', false);
        } else {
          doAct('view');
        }
      } else if (ma === 'music') {
        doAct('mr-music');
      }
      return;
    }
    const stbBtn = e.target.closest('[data-stb-act]');
    if (stbBtn) {
      e.stopPropagation();
      sfx()?.playUiClick?.();
      const sa = stbBtn.dataset.stbAct;
      if (sa === 'serve') {
        const res = stallBusiness?.serveOrder?.();
        if (!res?.ok && res?.error !== '距离摊位过远') {
          toast(res?.error || '当前暂无待出餐的街坊急单', 1800);
        }
      } else if (sa === 'shout') {
        if (typeof stallShoutHandler === 'function') stallShoutHandler();
        else stallBusiness?.triggerShoutBoost?.();
      } else if (sa === 'restock') {
        if (typeof stallRestockHandler === 'function') stallRestockHandler();
        else stallBusiness?.restock?.();
      } else if (sa === 'upgrade') {
        if (typeof openStallUpgradeHandler === 'function') openStallUpgradeHandler();
        else doAct('garage');
      } else if (sa === 'closeStall') {
        player?.triggerParkedAccessory?.();
      }
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) doAct(actBtn.dataset.act);
  });

  // 密保设置表单交互
  const secqSelEl = menu.querySelector('[data-gm-secq-sel]');
  const secqCustomEl = menu.querySelector('[data-gm-secq-custom]');
  const secqAnsEl = menu.querySelector('[data-gm-secq-ans]');
  const secqPwdEl = menu.querySelector('[data-gm-secq-pwd]');
  const secqErrEl = menu.querySelector('[data-gm-secq-err]');
  const secqFormEl = menu.querySelector('[data-gm-secq-form]');
  secqSelEl?.addEventListener('change', () => {
    if (secqCustomEl) secqCustomEl.hidden = secqSelEl.value !== '__custom__';
  });
  [secqCustomEl, secqAnsEl, secqPwdEl].forEach((inp) => {
    inp?.addEventListener('keydown', (ev) => ev.stopPropagation());
  });

  menu.addEventListener('click', (e) => {
    if (e.target.closest('[data-gm-secq-toggle]')) {
      sfx()?.playUiClick?.();
      if (secqFormEl) {
        const opening = secqFormEl.hidden;
        secqFormEl.hidden = !opening;
        if (opening) {
          if (secqErrEl) { secqErrEl.hidden = true; secqErrEl.textContent = ''; }
          if (secqAnsEl) secqAnsEl.value = '';
          if (secqPwdEl) secqPwdEl.value = '';
          if (secqCustomEl) secqCustomEl.hidden = secqSelEl?.value !== '__custom__';
          if (typeof secqFormEl.scrollIntoView === 'function') {
            try {
              secqFormEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            } catch {
              /* ignore */
            }
          }
        }
      }
      return;
    }
    if (e.target.closest('[data-gm-secq-cancel]')) {
      sfx()?.playUiClick?.();
      if (secqFormEl) secqFormEl.hidden = true;
      return;
    }
    if (e.target.closest('[data-gm-secq-save]')) {
      const saveBtn = e.target.closest('[data-gm-secq-save]');
      if (!authClient || saveBtn.disabled) return;
      const selVal = secqSelEl?.value || '';
      const question = selVal === '__custom__' ? (secqCustomEl?.value || '').trim() : selVal;
      const answer = (secqAnsEl?.value || '').trim();
      const currentPassword = secqPwdEl?.value || '';
      const hasSecQ = Boolean(authClient.getUser?.()?.hasSecurityQuestion);
      const showSecErr = (m) => {
        if (!secqErrEl) return;
        secqErrEl.textContent = m;
        secqErrEl.hidden = !m;
      };
      showSecErr('');
      if (question.length < 2 || question.length > 60) {
        showSecErr('请填写 2–60 字的密保问题');
        return;
      }
      if (!answer) {
        showSecErr('请填写密保答案');
        return;
      }
      if (hasSecQ && !currentPassword) {
        showSecErr('修改已有密保需要输入当前登录密码');
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      void authClient.setSecurityQuestion({ question, answer, currentPassword }).then((res) => {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存密保';
        if (!res?.ok) {
          showSecErr(res?.error || '保存密保失败，请重试');
          return;
        }
        if (secqFormEl) secqFormEl.hidden = true;
        if (secqAnsEl) secqAnsEl.value = '';
        if (secqPwdEl) secqPwdEl.value = '';
        syncAuthUI();
        toast('账号密保已保存！忘记密码时可凭密保自助找回', 3200);
      }).catch((err) => {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存密保';
        showSecErr(err?.message || '网络异常，请重试');
      });
      return;
    }
    if (e.target.closest('[data-gm-open-rename]')) {
      sfx()?.playUiClick?.();
      openMenu(false);
      onOpenRename?.();
      return;
    }
    if (e.target.closest('[data-gm-copy-invite]')) {
      const code = authClient?.getUser?.()?.personalInviteCode || '';
      if (!code) return;
      sfx()?.playUiClick?.();
      const fallbackCopy = () => {
        try {
          const ta = document.createElement('textarea');
          ta.value = code;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        } catch {
          /* ignore */
        }
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(code).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      toast('已复制邀请码');
      return;
    }
    const tab = e.target.closest('[data-gm-tab]');
    if (tab) {
      sfx()?.playUiClick?.();
      setMenuTab(tab.dataset.gmTab);
      return;
    }
    const todBtn = e.target.closest('[data-gm-tod]');
    if (todBtn) {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      const nextTod = todBtn.dataset.gmTod;
      const res = setTimeOfDay(nextTod);
      syncTodUI(nextTod);
      const lbl = res?.label || TOD_LABEL[nextTod] || nextTod;
      toast(res?.syncedOnline ? `时段已切换：${lbl}（全城已同步）` : `时段已切换：${lbl}`);
      return;
    }
    const weatherBtn = e.target.closest('[data-gm-weather]');
    if (weatherBtn) {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      const wid = weatherBtn.dataset.gmWeather;
      const res = typeof onSetWeather === 'function' ? onSetWeather(wid) : worldClock?.setWeather?.(wid, { lock: true });
      if (!res) { toast('此天气当前不可用'); return; }
      syncWeatherUI({ id: wid, label: WEATHER_LABEL_MAP[wid] || wid });
      const lbl = WEATHER_LABEL_MAP[wid] || wid;
      toast(res?.syncedOnline ? `天气已切换：${lbl}（全城已同步）` : `天气已切换：${lbl}`);
      return;
    }
    const qBtn = e.target.closest('[data-gm-q]');
    if (qBtn && perfManager && typeof perfManager.setQuality === 'function') {
      sfx()?.playUiClick?.();
      perfManager.setQuality(qBtn.dataset.gmQ);
      syncQualityUI();
      return;
    }
    const shadowBtn = e.target.closest('[data-gm-shadow]');
    if (shadowBtn) {
      sfx()?.playUiClick?.();
      const wantOn = shadowBtn.dataset.gmShadow === '1';
      if (typeof setShadowsEnabled === 'function') setShadowsEnabled(wantOn, { source: 'user' });
      else if (typeof engine?.setShadowsEnabled === 'function') engine.setShadowsEnabled(wantOn, { source: 'user' });
      else if (typeof perfManager?.setShadowsEnabled === 'function') perfManager.setShadowsEnabled(wantOn, { source: 'user' });
      syncVisualEffectsUI();
      toast(readShadowsEnabled() ? '日光阴影已开启' : '日光阴影已关闭');
      return;
    }
    const postFxBtn = e.target.closest('[data-gm-postfx]');
    if (postFxBtn) {
      sfx()?.playUiClick?.();
      const wantOn = postFxBtn.dataset.gmPostfx === '1';
      if (typeof setPostFxEnabled === 'function') setPostFxEnabled(wantOn, { source: 'user' });
      else if (typeof engine?.setPostFxEnabled === 'function') engine.setPostFxEnabled(wantOn, { source: 'user' });
      else if (typeof perfManager?.setPostFxEnabled === 'function') perfManager.setPostFxEnabled(wantOn, { source: 'user' });
      syncVisualEffectsUI();
      toast(readPostFxEnabled() ? '描边与泛光已开启' : '描边与泛光已关闭');
      return;
    }
    const touchBtn = e.target.closest('[data-gm-touch]');
    if (touchBtn && touchControlsRef && typeof touchControlsRef.setPreference === 'function') {
      sfx()?.playUiClick?.();
      const nextPref = touchControlsRef.setPreference(touchBtn.dataset.gmTouch);
      syncTouchControlsUI();
      const lbl = nextPref === 'on' ? '始终开启' : nextPref === 'off' ? '已关闭' : '自动识别触控设备';
      toast(`触控虚拟按键：${lbl}`);
      return;
    }
    const fsBtn = e.target.closest('[data-gm-fs]');
    if (fsBtn) {
      sfx()?.playUiClick?.();
      setFullscreen(fsBtn.dataset.gmFs === '1');
      return;
    }
    const muteBtn = e.target.closest('[data-gm-mute]');
    if (muteBtn) {
      const wantMuted = muteBtn.dataset.gmMute === '1';
      const se = sfx();
      se?.unlock?.();
      se?.setMuted?.(wantMuted);
      syncAudioUI(se?.getPrefs?.());
      if (!wantMuted) se?.playUiClick?.();
      return;
    }
    const radioBtn = e.target.closest('[data-gm-radio]');
    if (radioBtn) {
      const rid = radioBtn.dataset.gmRadio || 'auto';
      const se = sfx();
      se?.unlock?.();
      se?.setRadioStation?.(rid);
      syncAudioUI(se?.getPrefs?.());
      se?.playUiClick?.();
      const label = radioBtn.textContent?.trim() || rid;
      toast(`柳江电台 · ${label}`);
      return;
    }
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const m = b.dataset.m;
    if (m === 'resume') {
      sfx()?.playUiClick?.();
      openMenu(false);
    } else if (m === 'abortRiverRush') {
      sfx()?.playUiClick?.();
      openMenu(false);
      riverRush?.abortRun?.({ mode: 'stage' });
    } else if (m === 'exitRiverRushShore') {
      sfx()?.playTeleport?.();
      openMenu(false);
      riverRush?.abortRun?.({ mode: 'shore' });
    } else if (m === 'home') {
      if (isRiverRushActivePhase(getRiverRushPhase())) {
        riverRush?.abortRun?.({ mode: 'stage' });
      }
      sfx()?.playTeleport?.();
      openMenu(false);
      if (typeof onGoHome === 'function') onGoHome();
      else {
        player.teleport(-56, 358);
        toast(`已回到${primaryHomeDef?.name || '柳江湾景公寓 1802 室'}`);
      }
    } else if (m === 'idcard') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onViewIdCard === 'function') onViewIdCard();
      else toast('居民身份证模块尚未就绪');
    } else if (m === 'spawn') {
      if (isRiverRushActivePhase(getRiverRushPhase())) {
        riverRush?.abortRun?.({ mode: 'stage' });
      }
      sfx()?.playTeleport?.();
      player.teleport(spawn.x, spawn.z, spawn.y);
      openMenu(false);
      toast('已回到风情港');
    } else if (m === 'time') {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      cycleTime();
    } else if (m === 'weather') {
      if (!allowWorldEnvCtrl()) return;
      doAct('weather');
    } else if (m === 'otherworld') {
      if (!allowWorldEnvCtrl()) return;
      openMenu(false);
      doAct('otherworld');
    } else if (m === 'worldChatLock') {
      if (!allowWorldEnvCtrl()) return;
      sfx()?.playUiClick?.();
      const lblEl = menu.querySelector('[data-menu-chat-lock]');
      const currentlyLocked = lblEl?.dataset.locked === '1';
      const nextLocked = !currentlyLocked;
      if (typeof authClient?.adminModerationAction === 'function') {
        void authClient.adminModerationAction({ action: 'world_chat_lock', locked: nextLocked }).then((res) => {
          if (res?.ok) {
            if (lblEl) {
              lblEl.dataset.locked = nextLocked ? '1' : '0';
              lblEl.textContent = nextLocked ? '已熔断关闭' : '正常开放';
            }
            toast(nextLocked ? '已关闭全城聊天频道（附近聊天不受影响）' : '已重新开放全城聊天频道');
          } else {
            toast(res?.error || '切换失败');
          }
        });
      }
    } else if (m === 'garage') {
      openMenu(false);
      doAct('garage');
    } else if (m === 'leaderboard') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onOpenLeaderboard === 'function') onOpenLeaderboard();
    } else if (m === 'toggleLifeGuide') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onToggleLifeGuide === 'function') onToggleLifeGuide();
      else if (day1Director?.toggleCard) day1Director.toggleCard();
      else if (day1Director?.reopenCard) day1Director.reopenCard();
    } else if (m === 'fishingSpots') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof fishing?.openCodex === 'function') {
        fishing.openCodex('spots');
      } else if (typeof onOpenFishingCodex === 'function') {
        onOpenFishingCodex();
      }
    } else if (m === 'fishingClub') {
      sfx()?.playTeleport?.();
      openMenu(false);
      const cp = getFishingClubPos('fengqing-fishing-club');
      if (cp) {
        fishing?.close?.();
        teleportOutdoorSafe(cp.x, cp.z, Number.isFinite(cp.y) ? cp.y : null, Number.isFinite(cp.yaw) ? { yaw: cp.yaw, exact: !player.mode || player.mode === 'foot' } : null);
        toast(
          isTouchHudActive()
            ? '已传送至 龙城大钓场（服务台点击购票 · 01–24 号钓位）'
            : '已传送至 龙城大钓场（服务台按 F 购票 · 01–24 号钓位）'
        );
      } else {
        toast('龙城大钓场尚未就绪');
      }
    } else if (m === 'fishingCodex') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onOpenFishingCodex === 'function') onOpenFishingCodex();
    } else if (m === 'streetBusking') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (indoorManager?.isIndoors?.()) {
        toast('请先出门到室外街头，再展开吉他卖艺！');
      } else if (typeof streetGames?.openBusking === 'function') {
        streetGames.openBusking();
      } else {
        toast('街头卖艺模块尚未就绪');
      }
    } else if (m === 'summon') {
      openMenu(false);
      doAct('summon');
    } else if (m === 'summonCar') {
      openMenu(false);
      doAct('summonCar');
    } else if (m === 'unstuck') {
      sfx()?.playUiClick?.();
      openMenu(false);
      player.unstuck();
    } else if (m === 'o2oCoupons' && o2oEnabled) {
      sfx()?.playUiClick?.();
      openO2OCouponsModal();
    } else if (m === 'friends') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof openFriendsHandler === 'function') openFriendsHandler();
      else toast('好友系统暂未就绪');
    } else if (m === 'trades') {
      openMenu(false);
      openDispatchModal();
    } else if (m === 'mail') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof openMailHandler === 'function') openMailHandler();
      else toast('系统邮箱暂未就绪');
    } else if (m === 'announcements') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof openAnnouncementsHandler === 'function') openAnnouncementsHandler();
      else toast('当前暂无更新公告');
    } else if (m === 'report') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof openReportHandler === 'function') openReportHandler({ category: 'bug' });
      else toast('反馈举报模块暂未就绪');
    } else if (m === 'logout') {
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onLogout === 'function') onLogout();
      else toast('已退出当前账号');
    } else if (m === 'title') {
      if (isRiverRushActivePhase(getRiverRushPhase())) {
        riverRush?.abortRun?.({ mode: 'stage' });
      }
      sfx()?.playUiClick?.();
      openMenu(false);
      if (typeof onReturnToTitle === 'function') onReturnToTitle();
      else toast('已回到主界面');
    }
  });

  function clearMapTarget() {
    const hadAnything = Boolean(waypoint || selectedItem);
    waypoint = null;
    syncWaypointToRoadNav(null);
    closeMapPopover();
    locTimer = 0;
    miniDirty = true;
    if (hadAnything) {
      sfx()?.playUiClick?.();
      notifyWaypointCleared();
    }
    drawBigMap();
  }

  mapOv.addEventListener('click', (e) => {
    const popClose = e.target.closest('[data-pop-close]');
    if (popClose) {
      sfx()?.playUiClick?.();
      closeMapPopover();
      drawBigMap();
      return;
    }
    const popBtn = e.target.closest('[data-pop-act]');
    if (popBtn && selectedItem) {
      const pAct = popBtn.dataset.popAct;
      if (pAct === 'nav') {
        setNavToMapItem(selectedItem);
      } else if (pAct === 'tp') {
        teleportToMapItem(selectedItem);
      } else if (pAct === 'focus') {
        sfx()?.playUiClick?.();
        startPanTo(selectedItem.x, selectedItem.z, Math.max(view.scale, 0.82), 0.28);
      }
      return;
    }
    const b = e.target.closest('[data-map-act]');
    if (!b) return;
    const act = b.dataset.mapAct;
    if (act === 'close') {
      sfx()?.playUiClick?.();
      openMap(false);
    } else if (act === 'toggleSide') {
      sfx()?.playUiClick?.();
      setAtlasListCollapsed(!mapOv.classList.contains('is-side-collapsed'));
      resizeBigMapCanvas();
      drawBigMap();
    } else if (act === 'city') {
      sfx()?.playUiClick?.();
      closeMapPopover();
      focusAtlasPlaces();
    } else if (act === 'zoomin' || act === 'zoomout') {
      sfx()?.playUiClick?.();
      const factor = act === 'zoomin' ? 1.46 : 1 / 1.46;
      startPanTo(view.cx, view.cz, (panAnim?.toScale ?? view.scale) * factor, 0.16);
    } else if (act === 'center') {
      sfx()?.playUiClick?.();
      closeMapPopover();
      const mp = getEffectiveMapPos();
      if(inLiudong(mp.x,mp.z))excursionGuide().show(mp);
      else startPanTo(mp.x, mp.z, Math.max(view.scale, 1.7), 0.28);
    } else if (act === 'clearwp') {
      clearMapTarget();
    }
  });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.repeat || !visible) return;
      if (e.target && /input|textarea/i.test(e.target.tagName)) return;
      if (emoteWheel && emoteWheel.isOpen) return;
      if (e.code === 'Escape') {
        if (e.defaultPrevented) return;
        const lockedFsEsc = keyboardLockActive && isFullscreenNow();
        if (lockedFsEsc) e.preventDefault();
        if (typeof onEscape === 'function' && onEscape()) return;
        if (!mapOv.hidden) openMap(false);
        else if (!menu.hidden) openMenu(false);
        else if (
          lockedFsEsc &&
          !player.photo &&
          document.pointerLockElement === engine.renderer.domElement
        ) {
          lastUnlock = performance.now();
          try {
            if (typeof document.exitPointerLock === 'function') document.exitPointerLock();
          } catch {
            /* ignore */
          }
          toast('已唤出鼠标 · 点击画面空白处恢复视角', 2200);
        } else if (
          !player.photo &&
          document.pointerLockElement !== engine.renderer.domElement &&
          performance.now() - lastUnlock > 250 &&
          performance.now() - lastPhotoOff > 250
        )
          openMenu(true);
      } else if (!menu.hidden) {
        return;
      } else if (e.code === 'Backspace') {
        const rrPh = getRiverRushPhase();
        if (isRiverRushActivePhase(rrPh)) {
          e.preventDefault();
          riverRush?.abortRun?.({ mode: 'stage' });
        }
      } else if (e.code === 'Space') {
        const rrPh = getRiverRushPhase();
        if (rrPh === 'flyover' && typeof riverRush?.skipFlyover === 'function') {
          e.preventDefault();
          riverRush.skipFlyover();
        }
      } else if (e.code === 'KeyM') {
        if (
          !player.photo &&
          !schoolModalOpen &&
          !isAquariumViewing?.() &&
          !fishing?.isActive?.() &&
          !fishing?.isTicketModalOpen?.() &&
          !fishing?.isCodexOpen?.() &&
          !streetGames?.isActive?.() &&
          !isBasketballActive?.() &&
          !isTelescopeActive?.()
        ) {
          openMap(mapOv.hidden);
        }
      } else if (
        e.code === 'KeyH' &&
        mapOv.hidden &&
        !schoolModalOpen &&
        !streetGames?.isActive?.() &&
        !isBasketballActive?.() &&
        !isTelescopeActive?.()
      ) {
        if (player.mode === 'drive' || player.mode === 'ride') {
          player.horn?.();
        } else {
          hidden = !hidden;
          refreshVisibility();
        }
      }
    },
    hudListenerOpts
  );

  // ---------- 大地图画布交互（平移 · 指针中心缩放 · 悬停浮窗 · 点击详情卡片） ----------
  function mapHit(pos) {
    if (!pos) return null;
    return hitTestCityMap(lastHitTargets, pos.x * bigCanvas.width / pos.width, pos.y * bigCanvas.height / pos.height);
  }

  const resetAtlasControls = bindAtlasControls(bigCanvas, {
    view, signal: hudListenerOpts?.signal,
    stopAnimation() { panAnim = null; },
    onChange(next) {
      Object.assign(view, next);
      drawBigMap();
    },
    onHover(pos) {
      const hit = mapHit(pos);
      updateHoverTooltip(hit, pos?.x, pos?.y);
      if (hoveredKey !== (hit?.key ?? null)) {
        hoveredKey = hit?.key ?? null;
        drawBigMap();
      }
    },
    onTap(pos, button) {
      if (button === 2) {
        clearMapTarget();
        return;
      }
      const hit = mapHit(pos);
      if (hit?.type === 'cluster') {
        sfx()?.playUiClick?.();
        closeMapPopover();
        focusAtlasPlaces(hit.members, MAX_ATLAS_SCALE);
        return;
      }
      if (hit) {
        sfx()?.playUiClick?.();
        // 详情卡从下方出现。落点太靠下时将目标移到卡片上方。
        const cardHeight = Math.min(cachedStageH * 0.44, 205);
        selectMapItem(normalizeMapItemFromHit(hit), { pan: pos.y > cachedStageH - cardHeight });
        return;
      }
      const wx = view.cx + (pos.x - pos.width / 2) / view.scale;
      const wz = view.cz + (pos.y - pos.height / 2) / view.scale;
      closeMapPopover();
      if (isInsidePlinth(wx, wz)) {
        setNavToMapItem({ x: wx, z: wz, name: roadIndex().at(wx, wz) || '目标点' });
      } else {
        drawBigMap();
      }
    },
  });

  function drawArrow(g, x, y, rot, size, color = '#d9ef97') {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    g.shadowColor = 'rgba(0,0,0,0.42)';
    g.shadowBlur = size * 0.45;
    g.beginPath();
    g.moveTo(0, -size);
    g.lineTo(size * 0.72, size * 0.76);
    g.lineTo(0, size * 0.36);
    g.lineTo(-size * 0.72, size * 0.76);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = size * 0.18;
    g.strokeStyle = '#0d1b1a';
    g.stroke();
    g.restore();
  }
  function pin(g, x, y, s, color) {
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.32)';
    g.shadowBlur = s * 0.55;
    g.beginPath();
    g.arc(x, y, s, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = Math.max(1.8, s * 0.32);
    g.strokeStyle = '#fffdf8';
    g.stroke();
    g.restore();
  }
  const _dir = new THREE.Vector3();
  const camYaw = () => {
    const d = engine.camera.getWorldDirection(_dir);
    return Math.atan2(d.x, d.z);
  };
  const faceYaw = () => {
    if (player.mode === 'drive' && player.carState) return player.carState.heading;
    if (player.mode === 'ride' && player.bikeState) return player.bikeState.heading;
    return player.avatar.rotation.y;
  };

  function drawVehicleBadge(g, x, y, r, bgColor, borderColor, textColor, label, fontSize) {
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.36)';
    g.shadowBlur = r * 0.6;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = bgColor;
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = Math.max(1.8, r * 0.22);
    g.strokeStyle = borderColor;
    g.stroke();
    g.font = `800 ${fontSize}px -apple-system,"PingFang SC",sans-serif`;
    g.fillStyle = textColor;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, x, y + 0.5);
    g.restore();
  }

  function drawBigMap() {
    if (mapOv.hidden) return;
    bigMapDirty = false;
    const W = bigCanvas.width;
    const H = bigCanvas.height;
    if (!W || !H) return;
    const hasWp = Boolean(waypoint);
    if (mapClearWpBtn) {
      mapClearWpBtn.hidden = false;
      mapClearWpBtn.classList.toggle('has-wp', hasWp);
      mapClearWpBtn.classList.toggle('is-idle', !hasWp);
    }
    const baseMap = ensureCityBaseMap();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const mp = getEffectiveMapPos();
    const curYaw = faceYaw();
    lastBigMapPlayerX = mp.x;
    lastBigMapPlayerZ = mp.z;
    lastBigMapPlayerYaw = curYaw;
    const vehInfo = getDeployedVehicleInfo();
    const searching = Boolean(wmapSearchEl.value.trim());
    const showLive = wmapCategory === 'all' && !searching;
    const showRail = showLive || wmapCategory === 'monorail';
    cityBtn.setAttribute('aria-pressed', String(view.scale <= minAtlasScale + 1e-6));
    const res = drawCityFullMap(bg, {
      width: W,
      height: H,
      dpr,
      view: { ...view, scale: view.scale * dpr },
      baseMap,
      places: wmapListEl._items || [],
      placesRevision,
      roadSpans: view.scale >= 0.36 ? roadIndex().spans : null,
      controlBoxes,
      searching,
      monorailPoly: showRail ? monorailRef?.getMapPolyline?.() : null,
      monorailTrains: showRail && !searching && (wmapCategory === 'monorail' || view.scale >= 0.19)
        ? monorailRef?.getTrainMapPositions?.() : null,
      onlinePlayers: showLive ? getMergedOnlinePlayers() : null,
      playerPos: mp,
      playerYaw: curYaw,
      bikeState: showLive ? player.bikeState : null,
      carState: showLive ? player.carState : null,
      activeBikeLabel: vehInfo.bikeLabel,
      activeCarLabel: vehInfo.carLabel,
      playerMode: player.mode,
      activeRoute: roadNav?.getActiveRoute?.() || null,
      waypoint,
      category: wmapCategory,
      hoveredKey,
      selectedKey,
      pulsePhase: miniPulse,
    });
    lastHitTargets = Array.isArray(res?.hitTargets) ? res.hitTargets : [];
  }

  // ---------- 圆形罗盘小地图 ----------
  const minimapThrottle = createMinimapRedrawThrottle();
  let lastMiniX = NaN;
  let lastMiniZ = NaN;
  let lastMiniYaw = NaN;
  let lastMiniFaceYaw = NaN;
  let lastMiniPpm = NaN;
  let lastMiniDialW = NaN;
  let lastMiniStateKey = '';

  let railPath = null, railPolyline = null;
  function drawMini(pulseDue = true) {
    const W = miniCanvas.width;
    const R = W / 2;
    const p = getEffectiveMapPos();
    const yaw = camYaw();
    const fYaw = faceYaw();
    const island = onLuobozhou(p.x,p.z) && p.z > ISLAND_FRAME.ORIGIN.z - 150;
    const upperIsland = island && p.y > ISLAND_FRAME.TERRAIN_Y + 2.7;
    const ppm = island ? (miniPpm / .86) * W / 111 : miniPpm;
    const dialW = cachedMiniDialW || 108;
    const activeRoute = roadNav?.getActiveRoute?.() || null;
    const hasRoutePts = hasAtlasRoute(activeRoute, waypoint);
    const hasPulseAnim = (hasRoutePts || Boolean(waypoint)) && pulseDue;
    const bikeOn = Boolean(player.bikeState?.deployed && player.mode !== 'ride');
    const carOn = Boolean(player.carState?.deployed && player.mode !== 'drive');
    const stateKey =
      `${bikeOn ? `${Math.round(player.bikeState.x)},${Math.round(player.bikeState.z)}` : ''}|` +
      `${carOn ? `${Math.round(player.carState.x)},${Math.round(player.carState.z)}` : ''}|` +
      `${hasRoutePts ? 1 : 0}|${waypoint ? `${Math.round(waypoint.x)},${Math.round(waypoint.z)}` : ''}`;
    const markerSig = `${stateKey}|${ppm.toFixed(3)}|${dialW}|${W}|${upperIsland ? 1 : 0}`;
    const faceYawChanged = !Number.isFinite(lastMiniFaceYaw) || Math.abs(fYaw - lastMiniFaceYaw) >= 0.025;
    const activeMiniBase = inLiudong(p.x,p.z) ? excursionMap() : cityBaseMap || fallbackMiniMap;
    const miniBaseSrc =
      activeMiniBase?.drawable || activeMiniBase?.bitmap || activeMiniBase?.image || activeMiniBase?.canvas || null;
    const miniState = {
      px: p.x,
      pz: p.z,
      yaw,
      markerSig,
      baseRef: miniBaseSrc,
      hasPulseAnim,
      force: miniDirty || faceYawChanged,
    };

    if (minimapThrottle.shouldSkip(miniState)) {
      return;
    }
    const tMiniStart = performance.now();
    miniDirty = false;
    lastMiniX = p.x;
    lastMiniZ = p.z;
    lastMiniYaw = yaw;
    lastMiniFaceYaw = fYaw;
    lastMiniPpm = ppm;
    lastMiniDialW = dialW;
    lastMiniStateKey = stateKey;

    mg.save();
    mg.clearRect(0, 0, W, W);
    mg.beginPath();
    mg.arc(R, R, R, 0, Math.PI * 2);
    mg.clip();
    mg.fillStyle = SCHEME_A_MINI_PALETTE.oceanVoid;
    mg.fillRect(0, 0, W, W);
    const rot = Math.PI + yaw;
    mg.translate(R, R);
    mg.rotate(rot);
    const miniImgReady =
      Boolean(miniBaseSrc) &&
      (typeof HTMLImageElement === 'undefined' ||
        !(miniBaseSrc instanceof HTMLImageElement) ||
        (miniBaseSrc.complete && miniBaseSrc.naturalWidth > 0));
    const srcW = activeMiniBase?.width || miniBaseSrc?.naturalWidth || miniBaseSrc?.width || 0;
    const srcH = activeMiniBase?.height || miniBaseSrc?.naturalHeight || miniBaseSrc?.height || 0;
    if (activeMiniBase && miniImgReady && srcW > 0 && srcH > 0) {
      const k = ppm / activeMiniBase.S;
      mg.scale(k, k);
      const cx = activeMiniBase.X(p.x);
      const cz = activeMiniBase.Z(p.z);
      mg.translate(-cx, -cz);
      const halfSpan = Math.ceil((R * 1.48) / Math.max(0.05, k)) + 4;
      const sx = Math.max(0, Math.floor(cx - halfSpan));
      const sy = Math.max(0, Math.floor(cz - halfSpan));
      const ex = Math.min(srcW, Math.ceil(cx + halfSpan));
      const ey = Math.min(srcH, Math.ceil(cz + halfSpan));
      const sw = ex - sx;
      const sh = ey - sy;
      if (sw > 0 && sh > 0) {
        mg.drawImage(miniBaseSrc, sx, sy, sw, sh, sx, sy, sw, sh);
      }
    }
    mg.restore();
    if (island) drawIslandInset(mg,p,ppm,R,rot,upperIsland);

    const c = Math.cos(rot), s = Math.sin(rot);
    const toMini = (x, z) => {
      const dx = (x - p.x) * ppm;
      const dz = (z - p.z) * ppm;
      return [R + dx * c - dz * s, R + dx * s + dz * c];
    };
    const clampEdge = (x, y, m = 22) => {
      const dx = x - R;
      const dy = y - R;
      const d = Math.hypot(dx, dy);
      if (d <= R - m) return [x, y, false];
      return [R + (dx / d) * (R - m), R + (dy / d) * (R - m), true];
    };

    mg.save();
    mg.beginPath();
    mg.arc(R, R, R, 0, Math.PI * 2);
    mg.clip();

    // 玩家前方青柠柔光视野扇形锥
    const coneR = 94;
    const coneSpread = 0.44;
    const grad = mg.createRadialGradient(R, R, 8, R, R, coneR);
    grad.addColorStop(0, 'rgba(217, 239, 151, 0.38)');
    grad.addColorStop(0.55, 'rgba(217, 239, 151, 0.14)');
    grad.addColorStop(1, 'rgba(217, 239, 151, 0)');
    mg.fillStyle = grad;
    mg.beginPath();
    mg.moveTo(R, R);
    mg.arc(R, R, coneR, -Math.PI / 2 - coneSpread, -Math.PI / 2 + coneSpread);
    mg.closePath();
    mg.fill();

    // 缓存不随相机旋转改变的轨道路径，导航线始终画在云轨和站点上层。
    const mrPolyMini = monorailRef?.getMapPolyline?.();
    if (Array.isArray(mrPolyMini) && mrPolyMini.length >= 3) {
      if (railPolyline !== mrPolyMini) {
        railPolyline = mrPolyMini;
        railPath = new Path2D();
        railPath.moveTo(railPolyline[0].x, railPolyline[0].z);
        for (let i = 1; i < railPolyline.length; i++) railPath.lineTo(railPolyline[i].x, railPolyline[i].z);
        railPath.closePath();
      }
      mg.save();
      mg.translate(R, R);
      mg.rotate(rot);
      mg.scale(ppm, ppm);
      mg.translate(-p.x, -p.z);
      mg.strokeStyle = 'rgba(10, 28, 34, 0.65)';
      mg.lineWidth = 5.5 / ppm;
      mg.stroke(railPath);
      mg.strokeStyle = 'rgba(36, 232, 216, 0.88)';
      mg.lineWidth = 2.4 / ppm;
      mg.stroke(railPath);
      mg.restore();
    }
    const occupied = [];
    if (bikeOn) occupied.push(player.bikeState);
    if (carOn) occupied.push(player.carState);
    const mrStationsMini = monorailRef?.getStations?.();
    if (Array.isArray(mrStationsMini)) {
      for (let i = 0; i < mrStationsMini.length; i++) {
        const ge = mrStationsMini[i].groundEntry || mrStationsMini[i].pos;
        if (!ge) continue;
        const [sx, sy] = toMini(ge.x, ge.z);
        if (sx < -16 || sy < -16 || sx > W + 16 || sy > W + 16) continue;
        occupied.push(ge);
        mg.save();
        mg.translate(sx, sy);
        mg.rotate(Math.PI / 4);
        mg.fillStyle = '#0c1f24';
        mg.strokeStyle = '#24e8d8';
        mg.lineWidth = 2.2;
        mg.fillRect(-5.5, -5.5, 11, 11);
        mg.strokeRect(-5.5, -5.5, 11, 11);
        mg.restore();
      }
    }

    if (!activeRoute && !waypoint) {
      const pins = nearbyMapPins(anchors, primaryHomeDef?.portal, p, {
        radius: (R - 34) / ppm, gap: 40 / ppm, occupied,
      });
      for (const pt of pins) {
        const [x, y] = toMini(pt.x, pt.z);
        const home = pt.kind === 'home';
        const r = home ? 12 : 9.5;
        mg.beginPath();
        mg.arc(x, y, r, 0, Math.PI * 2);
        mg.strokeStyle = '#fff';
        mg.lineWidth = 7;
        mg.stroke();
        mg.fillStyle = home ? '#ff4d5a' : pt.kind === 'play' ? '#00b894' : '#2563eb';
        mg.fill();
        mg.lineWidth = 3.6;
        mg.strokeStyle = '#14181f';
        mg.stroke();
      }
    }

    // 沿路导航高亮折线（道路层之上、玩家箭头之下）
    if (hasRoutePts) {
      const pts = activeRoute.points;
      const rawHex = activeRoute.colorHex ?? 0x5ff7d0;
      const rHex = rawHex === 0xddecaf ? 0x4ce8b4 : rawHex;
      mg.save();
      mg.lineCap = 'round';
      mg.lineJoin = 'round';
      mg.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [rx, ry] = toMini(pts[i].x, pts[i].z);
        if (i === 0) mg.moveTo(rx, ry);
        else mg.lineTo(rx, ry);
      }
      mg.strokeStyle = 'rgba(12, 34, 38, 0.78)';
      mg.lineWidth = 9.2;
      mg.stroke();
      mg.strokeStyle = routeHexToRgba(rHex, 0.98);
      mg.lineWidth = 5.0;
      mg.stroke();
      mg.restore();

      drawEntranceLink(mg, toMini, waypoint, activeRoute);
      const destPt = activeRoute.target || pts[pts.length - 1];
      if (destPt && Number.isFinite(destPt.x) && Number.isFinite(destPt.z)) {
        const [tx, ty] = clampEdge(...toMini(destPt.x, destPt.z), 20);
        const pulseR = 13 + Math.sin(miniPulse * 4.2) * 3.8;
        mg.beginPath();
        mg.arc(tx, ty, pulseR, 0, Math.PI * 2);
        mg.fillStyle = routeHexToRgba(rHex, 0.28);
        mg.fill();
        mg.lineWidth = 2.2;
        mg.strokeStyle = 'rgba(12, 34, 38, 0.78)';
        mg.stroke();
        pin(mg, tx, ty, 9.5, routeHexToRgba(rHex, 1));
      }
    } else if (waypoint) {
      const [wx, wy] = clampEdge(...toMini(waypoint.x, waypoint.z), 20);
      if (!activeRoute?.markerOnly) {
        mg.save();
        mg.strokeStyle = 'rgba(232, 98, 44, 0.72)';
        mg.lineWidth = 3;
        mg.setLineDash([8, 7]);
        mg.beginPath();
        mg.moveTo(R, R);
        mg.lineTo(wx, wy);
        mg.stroke();
        mg.restore();
      }

      const pulseR = 13 + Math.sin(miniPulse * 4.2) * 4;
      mg.beginPath();
      mg.arc(wx, wy, pulseR, 0, Math.PI * 2);
      mg.fillStyle = 'rgba(232, 98, 44, 0.28)';
      mg.fill();
      pin(mg, wx, wy, 10, '#e8622c');
    }

    const miniVeh = getDeployedVehicleInfo();
    if (player.bikeState?.deployed && player.mode !== 'ride') {
      const [bx, by] = clampEdge(...toMini(player.bikeState.x, player.bikeState.z), 22);
      drawVehicleBadge(mg, bx, by, 11.5, '#ccf73a', '#14181f', '#14181f', miniVeh.miniBikeGlyph, 12);
    }
    if (player.carState?.deployed && player.mode !== 'drive') {
      const [cx, cy] = clampEdge(...toMini(player.carState.x, player.carState.z), 22);
      drawVehicleBadge(mg, cx, cy, 12.5, '#ffffff', '#14181f', '#14181f', miniVeh.miniCarGlyph, 11);
    }
    mg.restore();

    drawArrow(mg, R, R, yaw - fYaw, 16, '#ccf73a');

    // 外圈精准旋转的炭黑青柠 N 标（随响应式圆图尺寸自适应半径，防窄屏越界；缓存 transform 避免冗余 DOM 写入）
    const nx = s;
    const ny = -c;
    const orbit = dialW * 0.5;
    if (northBadge) {
      const nextNorthTf = `translate(${(nx * orbit).toFixed(1)}px, ${(ny * orbit).toFixed(1)}px)`;
      if (domCache.northTransform !== nextNorthTf) {
        domCache.northTransform = nextNorthTf;
        northBadge.style.transform = nextNorthTf;
      }
    }
    const miniRedrawMs = performance.now() - tMiniStart;
    minimapThrottle.markDrawn(miniState, miniRedrawMs);
    engine?.reportMinimapMs?.(miniRedrawMs);
  }

  function fmtClock(min) {
    const m = ((Math.floor(min) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  function updateAnalogClock(min) {
    if (!handH || !handM) return;
    const m = ((min % 1440) + 1440) % 1440;
    const hAngle = ((m / 60) % 12) * 30 * (Math.PI / 180);
    const mAngle = (m % 60) * 6 * (Math.PI / 180);
    handH.setAttribute('x2', (18 + Math.sin(hAngle) * 7.2).toFixed(1));
    handH.setAttribute('y2', (18 - Math.cos(hAngle) * 7.2).toFixed(1));
    handM.setAttribute('x2', (18 + Math.sin(mAngle) * 10.2).toFixed(1));
    handM.setAttribute('y2', (18 - Math.cos(mAngle) * 10.2).toFixed(1));
  }

  // 缓存高频 DOM 引用与脏检查状态，避免每帧重复 querySelector 与无效 DOM 重排
  const clockEl = $('[data-clock]');
  const clockLblEl = $('[data-clock-l]');
  const toolViewBtn = $('.game-tools [data-act="view"]');
  const statusTagEl = $('[data-status-tag]');
  const regionEl = $('[data-region]');
  const locEl = $('[data-loc]');
  const xyEl = $('[data-xy]');
  const distEl = $('[data-dist]');
  const lvEl = $('[data-lv]');
  const moneyEl = $('[data-money]');
  const fpsEl = menu.querySelector('[data-fps]') || $('[data-fps]');
  const wpEl = $('[data-wp]');
  const wpTextEl = $('[data-wp-text]');
  const locDotEl = $('[data-loc-dot]');
  const spdStatusEl = $('[data-spd-status]');
  const hotspotPillEl = $('[data-hotspot-pill]');
  const hsAreaEl = $('[data-hs-area]');
  const hsBonusEl = $('[data-hs-bonus]');
  const hsTimeEl = $('[data-hs-time]');
  const stallBadgeEl = $('[data-stall-badge]');
  const stbDotEl = $('[data-stb-dot]');
  const stbNameEl = $('[data-stb-name]');
  const stbLvEl = $('[data-stb-lv]');
  const stbTagEl = $('[data-stb-tag]');
  const stbMultEl = $('[data-stb-mult]');
  const stbRateEl = $('[data-stb-rate]');
  const stbStockEl = $('[data-stb-stock]');
  const stbServeBtn = $('[data-stb-serve]');
  const stbShoutBtn = $('[data-stb-shout]');
  const stbRestockBtn = $('[data-stb-restock]');
  const stbUpgradeBtn = $('[data-stb-upgrade]');
  const spdNosBarEl = $('[data-spd-nos-bar]');
  const spdNosValEl = $('[data-spd-nos-val]');
  const driftChipEl = $('[data-drift-chip]');
  let hotspotBeaconActive = false;

  let miniTimer = 0;
  const MINI_INTERVAL = 0.06; // 小地图 2D Canvas 降频至 ~16.7 FPS
  let interactCheckTimer = 0;
  const INTERACT_CHECK_INTERVAL = 0.1; // 附近交互/NPC/增益检测节流至 10Hz
  let lastCanShowInteract = null;
  let lastIndoorsForInteract = null;
  const domCache = {
    crossHidden: null,
    clockText: '',
    clockLabel: '',
    interactKey: '',
    stallPromptKey: '',
    petPromptKey: '',
    indoorKey: '',
    inVehicle: null,
    driving: null,
    boosting: null,
    boost: null,
    kmh: '',
    barWidth: '',
    vehName: '',
    boostTag: '',
    rpmHidden: null,
    lightsOn: null,
    hazardsOn: null,
    seatText: '',
    statusHtml: '',
    viewFirst: null,
    crouching: null,
    ctrlLights: null,
    ctrlHazards: null,
    ctrlBoost: null,
    ctrlModeKey: '',
    region: '',
    loc: '',
    xy: '',
    dist: '',
    lv: '',
    money: '',
    fps: '',
    wpHidden: null,
    wpText: '',
    hotspotSig: '',
    stallSig: '',
    northTransform: '',
    spdStatusTxt: '',
    spdStatusDrift: null,
    spdStatusRide: null,
    mrActive: false,
    mrScenicOn: false,
  };

  // ---------- 每帧 ----------
  const buffRowEl = $('[data-buff-row]');
  const missionCardEl = $('[data-mission-card]');
  const mcTitleEl = $('[data-mc-title]');
  const mcPhaseEl = $('[data-mc-phase]');
  const mcDestEl = $('[data-mc-dest]');
  const mcDistEl = $('[data-mc-dist]');
  const mcTimerEl = $('[data-mc-timer]');
  const mcBarWrapEl = $('[data-mc-bar-wrap]');
  const mcBarLblEl = $('[data-mc-bar-lbl]');
  const mcBarValEl = $('[data-mc-bar-val]');
  const mcBarFillEl = $('[data-mc-bar-fill]');
  const mcTraitEl = $('[data-mc-trait]');
  const mcMeterEl = $('[data-mc-meter]');
  const mcMeterFareEl = $('[data-mc-meter-fare]');
  const mcMeterKmEl = $('[data-mc-meter-km]');
  const mcMeterRatingEl = $('[data-mc-meter-rating]');
  const mcFineEl = $('[data-mc-fine]');
  const mcTempRowEl = $('[data-mc-temp-row]');
  const mcTempValEl = $('[data-mc-temp-val]');
  const mcDelivFineEl = $('[data-mc-deliv-fine]');

  function openDispatchModal() { return onDispatch?.(true); }
  function closeDispatchModal() { onDispatch?.(false); }

  // ---------- 挑战结算小票弹窗 (#lz-receipt-modal) ----------
  const receiptModal = document.createElement('div');
  receiptModal.id = 'lz-receipt-modal';
  receiptModal.hidden = true;
  receiptModal.innerHTML = `
    <div class="rc-backdrop" data-rc-close></div>
    <div class="rc-card" role="dialog" aria-modal="true" aria-label="挑战结算小票">
      <div class="rc-head">
        <div class="rc-kicker">LIUZHOU RECEIPT · 结算电子小票</div>
        <div class="rc-title" data-rc-title>挑战完成</div>
        <div class="rc-route" data-rc-route>百里柳江滨江大道</div>
        <div class="rc-rating" data-rc-rating>★★★★★ 5.0</div>
      </div>
      <div class="rc-items" data-rc-items></div>
      <div class="rc-total">
        <span>实收柳州币</span>
        <b data-rc-total>+¥350</b>
      </div>
      <div class="rc-meta">
        <span data-rc-dist>里程 0.00 km</span>
        <span data-rc-dur>耗时 01:00</span>
      </div>
      <div class="rc-btns">
        <button type="button" class="rc-btn" data-rc-close>收下继续逛</button>
        <button type="button" class="rc-btn primary" data-rc-again>再飙一局</button>
      </div>
    </div>
  `;
  document.body.appendChild(receiptModal);

  function showReceiptModal(receipt) {
    if (!receipt || receipt.type === 'taxi' || receipt.type === 'delivery') return;
    receiptOpen = true;
    const tEl = receiptModal.querySelector('[data-rc-title]');
    const rEl = receiptModal.querySelector('[data-rc-route]');
    const starEl = receiptModal.querySelector('[data-rc-rating]');
    const itemsEl = receiptModal.querySelector('[data-rc-items]');
    const totalEl = receiptModal.querySelector('[data-rc-total]');
    const distEl2 = receiptModal.querySelector('[data-rc-dist]');
    const durEl = receiptModal.querySelector('[data-rc-dur]');
    const againBtn = receiptModal.querySelector('[data-rc-again]');

    if (tEl) tEl.textContent = receipt.title || '滨江漂移挑战结算';
    if (rEl) rEl.textContent = receipt.routeText || '百里柳江滨江大道';
    const ratingVal = Number.isFinite(Number(receipt.rating)) ? Math.max(1, Math.min(5, Number(receipt.rating))) : 5;
    const fullStars = Math.round(ratingVal);
    if (starEl) {
      starEl.textContent = `${'★'.repeat(fullStars)}${'☆'.repeat(5 - fullStars)} ${ratingVal.toFixed(1)}`;
    }
    const items = Array.isArray(receipt.items) ? receipt.items : [];
    if (itemsEl) {
      itemsEl.innerHTML = items
        .map((it) => {
          const amt = Number(it.amount) || 0;
          const neg = amt < 0;
          return `<div class="rc-row${neg ? ' neg' : ''}"><span>${escapeHtml(it.label)}</span><b>${neg ? `-¥${Math.abs(Math.round(amt))}` : `+¥${Math.round(amt)}`}</b></div>`;
        })
        .join('');
    }
    if (totalEl) totalEl.textContent = `+¥${Math.max(0, Math.round(Number(receipt.totalEarned) || 0))}`;
    if (distEl2) distEl2.textContent = `行程 ${(Number(receipt.distanceKm) || 0).toFixed(2)} km`;
    if (durEl) durEl.textContent = `耗时 ${formatMMSS(receipt.durationSec || 0)}`;
    if (againBtn) againBtn.hidden = player.mode !== 'drive';

    receiptModal.hidden = false;
    refreshVisibility();
  }

  function closeReceiptModal() {
    if (!receiptOpen) return;
    receiptOpen = false;
    receiptModal.hidden = true;
    refreshVisibility();
    missionManager?.clearLastReceipt?.();
  }

  receiptModal.addEventListener('click', (e) => {
    if (e.target.closest('[data-rc-close]')) {
      sfx()?.playUiClick?.();
      closeReceiptModal();
      return;
    }
    if (e.target.closest('[data-rc-again]')) {
      sfx()?.playUiClick?.();
      closeReceiptModal();
      if (player.mode === 'drive') {
        missionManager?.startDriftChallenge?.();
      }
    }
  });

  // ---------- 男生女生向前冲 × 百里柳江水上超级冲关：单一超级赛道检录 / 极简影院广播 HUD / 导播观战整活 / 定格海报 ----------
  const RUSH_SLOGAN_PRESETS = [
    '今天必须把双门大冰箱搬回1802！',
    '落水算我的，冰箱归柳州！',
    '螺蛳粉旋转大碗我来了！',
    '叫上好友一起拍响 22m 黄金大钟！',
  ];
  const RUSH_DEFAULT_STAGES = Object.freeze([
    { id: 1, shortName: '紫荆飞坡', icon: '🌺' },
    { id: 2, shortName: '螺蛳魔碗', icon: '🍜' },
    { id: 3, shortName: '风车滚筒', icon: '🌀' },
    { id: 4, shortName: '冲天滑梯', icon: '🎢' },
    { id: 5, shortName: '英雄拍钟', icon: '🔔' },
  ]);
  const RUSH_AWARD_CATALOG = Object.freeze({
    decor_champion_fridge: {
      cls: 'fridge',
      icon: '🧊',
      kicker: 'GRAND PRIZE · 电视一命赛终极大奖',
      name: '1802室双开门大冰箱',
      desc: '已免费送货入驻柳江湾景公寓 1802 室，靠近可开门畅领冰镇豆奶与螺蛳粉！',
    },
    trophy_river_bell: {
      cls: 'bell',
      icon: '🔔',
      kicker: 'MILESTONE · 累计通关里程碑',
      name: '柳江黄金铜钟',
      desc: '已陈列至 1802 室荣耀展示架，记录你在柳江水上大冲关的高光时刻！',
    },
    decor_rush_wuling_trophy: {
      cls: 'wuling',
      icon: '🏎️',
      kicker: 'MASTER AWARD · 双金牌大师限定',
      name: '五菱定制车模',
      desc: '柳州硬核联名限定藏品，已同步陈列至 1802 室客厅展架！',
    },
  });

  let rushSelMode = 'party';
  let rushSelSlogan = RUSH_SLOGAN_PRESETS[0];
  let rushGhostEnabled = true;

  const rushSetupModal = document.createElement('div');
  rushSetupModal.id = 'lz-rush-setup';
  rushSetupModal.hidden = true;
  rushSetupModal.innerHTML = `
    <div class="rr-backdrop" data-rs-close></div>
    <div class="rs-shell" role="dialog" aria-modal="true" aria-label="男生女生向前冲 · 选手检录台">
      <div class="rs-head">
        <div>
          <div class="rs-kicker">LIVE · 百里柳江水上超级冲关</div>
          <div class="rs-title">男生女生向前冲</div>
          <div class="rs-sub">统一超级奇观赛道 · 单人极速冲榜 · 好友踩圈同步开冲</div>
        </div>
        <div class="rs-head-actions">
          <button type="button" class="rs-help-btn" data-rs-tutorial title="玩法图示">?</button>
          <button type="button" class="dp-icon-btn" data-rs-close>关闭</button>
        </div>
      </div>
      <div class="rs-grid-2">
        <button type="button" class="rs-choice active" data-rs-mode="party">
          <div class="rs-choice-top"><b>欢乐派对冲关</b><span class="rs-choice-tag practice">落水 1.5s 秒回</span></div>
          <small>单人畅玩刷纪录 · 好友同场互坑冲榜超上头</small>
        </button>
        <button type="button" class="rs-choice" data-rs-mode="tv">
          <div class="rs-choice-top"><b>电视一命搬冰箱</b><span class="rs-choice-tag tv">0落水搬大冰箱</span></div>
          <small>一命拍响 22m 巨钟直搬大冰箱 · 淘汰秒切导播整活</small>
        </button>
      </div>
      <details class="rs-adv">
        <summary>口号与幽灵设置</summary>
        <div class="rs-adv-body">
          <div class="rs-ghost-row">
            <div class="rs-ghost-info">
              <b>PB 幽灵分身</b>
              <small>全息分身实时陪跑刷纪录</small>
            </div>
            <button type="button" class="rs-toggle-btn on" data-rs-ghost-toggle aria-pressed="true">
              <i></i><span data-rs-ghost-txt>已开启</span>
            </button>
          </div>
          <div>
            <div class="rs-slogans" data-rs-slogans>
              ${RUSH_SLOGAN_PRESETS.map(
                (txt, i) => `<button type="button" class="rs-slogan-chip${i === 0 ? ' active' : ''}" data-rs-slogan="${escapeHtml(txt)}">${escapeHtml(txt)}</button>`
              ).join('')}
            </div>
            <input type="text" class="rs-input" maxlength="28" data-rs-slogan-input value="${escapeHtml(RUSH_SLOGAN_PRESETS[0])}" placeholder="赛前口号…" />
          </div>
        </div>
      </details>
      <div class="rs-foot">
        <button type="button" class="rs-cancel" data-rs-close>先自由试玩</button>
        <button type="button" class="rs-go" data-rs-start>立刻上台开冲！</button>
      </div>
    </div>
  `;
  document.body.appendChild(rushSetupModal);

  const rsSloganInput = rushSetupModal.querySelector('[data-rs-slogan-input]');
  const rsGhostToggleBtn = rushSetupModal.querySelector('[data-rs-ghost-toggle]');
  const rsGhostTxtEl = rushSetupModal.querySelector('[data-rs-ghost-txt]');

  function syncRushSetupModalUI() {
    rushSetupModal.querySelectorAll('[data-rs-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.rsMode === rushSelMode);
    });
    rushSetupModal.querySelectorAll('[data-rs-slogan]').forEach((b) => {
      b.classList.toggle('active', b.dataset.rsSlogan === rushSelSlogan);
    });
    if (rsGhostToggleBtn) {
      rsGhostToggleBtn.classList.toggle('on', rushGhostEnabled);
      rsGhostToggleBtn.setAttribute('aria-pressed', rushGhostEnabled ? 'true' : 'false');
    }
    if (rsGhostTxtEl) {
      rsGhostTxtEl.textContent = rushGhostEnabled ? '已开启' : '已关闭';
    }
    if (rsSloganInput && rsSloganInput.value !== rushSelSlogan) {
      rsSloganInput.value = rushSelSlogan;
    }
  }

  function openRushSetupModal() {
    if (!riverRush || typeof riverRush.startRun !== 'function') {
      toast('柳江冲冲冲赛道暂未就绪，请稍候再试');
      return;
    }
    if (typeof onHudOverlayOpen === 'function') onHudOverlayOpen('rush_setup');
    closeDispatchModal();
    closeRushResultModal({ unlockInput: false });
    syncRushSetupModalUI();
    rushSetupOpen = true;
    rushSetupModal.hidden = false;
    player.setInputLocked?.(true);
    refreshVisibility();
    sfx()?.playGarageOpen?.();
  }

  function closeRushSetupModal({ unlockInput = true } = {}) {
    if (!rushSetupOpen) return;
    rushSetupOpen = false;
    rushSetupModal.hidden = true;
    if (unlockInput) player.setInputLocked?.(false);
    refreshVisibility();
  }

  rsSloganInput?.addEventListener('input', () => {
    rushSelSlogan = rsSloganInput.value;
    rushSetupModal.querySelectorAll('[data-rs-slogan]').forEach((b) => {
      b.classList.toggle('active', b.dataset.rsSlogan === rushSelSlogan.trim());
    });
  });
  rsSloganInput?.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') return;
    if (e.code === 'Enter') {
      e.preventDefault();
      rushSetupModal.querySelector('[data-rs-start]')?.click();
      return;
    }
    e.stopPropagation();
  });

  rushSetupModal.addEventListener('click', (e) => {
    if (e.target.closest('[data-rs-tutorial]')) {
      sfx()?.playUiClick?.();
      riverRush?.showTutorial?.();
      return;
    }
    if (e.target.closest('[data-rs-close]')) {
      sfx()?.playUiClick?.();
      closeRushSetupModal({ unlockInput: true });
      return;
    }
    const modeBtn = e.target.closest('[data-rs-mode]');
    if (modeBtn) {
      sfx()?.playUiClick?.();
      rushSelMode = modeBtn.dataset.rsMode === 'tv' ? 'tv' : 'party';
      syncRushSetupModalUI();
      return;
    }
    if (e.target.closest('[data-rs-ghost-toggle]')) {
      sfx()?.playUiClick?.();
      rushGhostEnabled = !rushGhostEnabled;
      syncRushSetupModalUI();
      return;
    }
    const sloganBtn = e.target.closest('[data-rs-slogan]');
    if (sloganBtn) {
      sfx()?.playUiClick?.();
      rushSelSlogan = sloganBtn.dataset.rsSlogan || RUSH_SLOGAN_PRESETS[0];
      syncRushSetupModalUI();
      return;
    }
    if (e.target.closest('[data-rs-start]')) {
      const finalSlogan = (rsSloganInput?.value || rushSelSlogan || RUSH_SLOGAN_PRESETS[0]).trim() || RUSH_SLOGAN_PRESETS[0];
      rushSelSlogan = finalSlogan;
      sfx()?.playTeleport?.();
      closeRushSetupModal({ unlockInput: true });
      riverRush?.startRun?.({ mode: rushSelMode, slogan: finalSlogan, ghostEnabled: rushGhostEnabled });
    }
  });

  // 极简影院广播级顶部 HUD (#lz-rush-hud)
  const rushHudEl = document.createElement('div');
  rushHudEl.id = 'lz-rush-hud';
  rushHudEl.hidden = true;
  rushHudEl.innerHTML = `
    <div class="rh-top-row">
      <div class="rh-live-group">
        <span class="rh-live-bug"><i class="rh-live-dot"></i><span>LIVE</span></span>
        <div class="rh-time-box">
          <b class="rh-time" data-rh-time>00:00.00</b>
        </div>
        <span class="rh-rank-pill" data-rh-rank>第 1/7 名</span>
        <span class="rh-combo-pill" data-rh-combo hidden>COMBO ×1</span>
        <span class="rh-stage-chip" data-rh-stage>紫荆飞坡</span>
      </div>
      <div class="rh-right">
        <span class="rh-falls" data-rh-falls>派对赛</span>
        <span class="rh-medal-pill" data-rh-medal>金牌 ≤38s</span>
        <button type="button" class="rh-abort" data-rh-abort title="退出当前水上闯关 (Backspace)"><kbd>Backspace</kbd><span>退出</span></button>
      </div>
    </div>
    <div class="rh-prog-wrap">
      <div class="rh-track-bar">
        <div class="rh-track-fill" data-rh-fill></div>
        <span class="rh-track-dot ghost" data-rh-dot-ghost hidden title="PB 幽灵分身"></span>
        <span class="rh-track-dot rival" data-rh-dot-rival title="当前领跑"></span>
        <span class="rh-track-dot player" data-rh-dot-player title="我的位置"></span>
      </div>
      <div class="rh-segs" data-rh-segs></div>
    </div>
  `;
  document.body.appendChild(rushHudEl);

  // 起点发光集结圈浮条 (#lz-rush-rally-pill)
  const rushRallyPillEl = document.createElement('div');
  rushRallyPillEl.id = 'lz-rush-rally-pill';
  rushRallyPillEl.hidden = true;
  rushRallyPillEl.innerHTML = `<span data-rrp-text>已进入起跑集结圈</span><button type="button" data-rrp-go>立刻开冲</button>`;
  document.body.appendChild(rushRallyPillEl);
  const rrpTextEl = rushRallyPillEl.querySelector('[data-rrp-text]');
  rushRallyPillEl.querySelector('[data-rrp-go]')?.addEventListener('click', () => {
    sfx()?.playTeleport?.();
    riverRush?.startFromRally?.(rushSelMode);
  });

  // 淘汰导播观战整活栏 (#lz-rush-spectate-bar)
  const rushSpectateEl = document.createElement('div');
  rushSpectateEl.id = 'lz-rush-spectate-bar';
  rushSpectateEl.hidden = true;
  rushSpectateEl.innerHTML = `
    <span class="rsp-target" data-rsp-target>导播跟拍中</span>
    <button type="button" class="rsp-btn" data-rsp-prev><kbd>Q</kbd>上一位</button>
    <button type="button" class="rsp-btn" data-rsp-next><kbd>E</kbd>下一位</button>
    <button type="button" class="rsp-btn" data-rsp-fx="cheer"><kbd>1</kbd>礼炮</button>
    <button type="button" class="rsp-btn" data-rsp-fx="water"><kbd>2</kbd>水幕</button>
    <button type="button" class="rsp-btn" data-rsp-fx="taunt"><kbd>3</kbd>吐槽</button>
    <button type="button" class="rsp-btn exit" data-rsp-finish><kbd>Space</kbd>看战报</button>
  `;
  document.body.appendChild(rushSpectateEl);
  const rspTargetEl = rushSpectateEl.querySelector('[data-rsp-target]');
  rushSpectateEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-rsp-prev]')) { riverRush?.cycleSpectateTarget?.(-1); return; }
    if (e.target.closest('[data-rsp-next]')) { riverRush?.cycleSpectateTarget?.(1); return; }
    const fxBtn = e.target.closest('[data-rsp-fx]');
    if (fxBtn) { riverRush?.triggerSpectateAction?.(fxBtn.dataset.rspFx); return; }
    if (e.target.closest('[data-rsp-finish]')) {
      const ph = getRiverRushPhase();
      if (ph === 'podium_wait') riverRush?.finishWaitNow?.();
      else if (typeof riverRush?.completeElimination === 'function') riverRush.completeElimination();
      else riverRush?.abortRun?.({ mode: 'stage' });
    }
  });

  const rushTimeEl = rushHudEl.querySelector('[data-rh-time]');
  const rushRankEl = rushHudEl.querySelector('[data-rh-rank]');
  const rushComboEl = rushHudEl.querySelector('[data-rh-combo]');
  const rushStageEl = rushHudEl.querySelector('[data-rh-stage]');
  const rushFillEl = rushHudEl.querySelector('[data-rh-fill]');
  const rushDotPlayerEl = rushHudEl.querySelector('[data-rh-dot-player]');
  const rushDotRivalEl = rushHudEl.querySelector('[data-rh-dot-rival]');
  const rushDotGhostEl = rushHudEl.querySelector('[data-rh-dot-ghost]');
  const rushSegsWrap = rushHudEl.querySelector('[data-rh-segs]');
  let rushSegEls = [];
  const rushFallsEl = rushHudEl.querySelector('[data-rh-falls]');
  const rushMedalEl = rushHudEl.querySelector('[data-rh-medal]');
  rushHudEl.querySelector('[data-rh-abort]')?.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    riverRush?.abortRun?.({ mode: 'stage' });
  });

  // 双主持人直播解说条 (#lz-rush-commentary)
  const rushCommentaryEl = document.createElement('div');
  rushCommentaryEl.id = 'lz-rush-commentary';
  rushCommentaryEl.hidden = true;
  rushCommentaryEl.innerHTML = `
    <span class="rcm-speaker" data-rcm-speaker-badge><span data-rcm-speaker>阿飞</span><span class="rcm-role" data-rcm-role>LIVE</span></span>
    <span class="rcm-text" data-rcm-text>欢迎来到《男生女生向前冲 · 柳江水上大冲关》！</span>
  `;
  document.body.appendChild(rushCommentaryEl);
  const rcmSpeakerBadgeEl = rushCommentaryEl.querySelector('[data-rcm-speaker-badge]');
  const rcmSpeakerEl = rushCommentaryEl.querySelector('[data-rcm-speaker]');
  const rcmRoleEl = rushCommentaryEl.querySelector('[data-rcm-role]');
  const rcmTextEl = rushCommentaryEl.querySelector('[data-rcm-text]');
  let lastCommentarySeq = -1;
  let lastCommentaryText = '';
  let commentaryHideTimer = null;

  function resolveHostStyle(speakerRaw, hostIdRaw = '') {
    const raw = String(speakerRaw || '').trim();
    const hid = String(hostIdRaw || '').toLowerCase();
    if (hid === 'luojie' || raw.includes('螺姐')) {
      return { name: raw || '螺姐', role: '柳州搭档', cls: 'host-luojie' };
    }
    if (hid === 'afei' || raw.includes('阿飞')) {
      return { name: raw || '阿飞', role: '现场主持', cls: 'host-afei' };
    }
    return { name: raw || '阿飞', role: '现场播报', cls: '' };
  }

  function showRushCommentary(speaker, text, hostId = '') {
    if (!text) return;
    if (commentaryHideTimer) {
      clearTimeout(commentaryHideTimer);
      commentaryHideTimer = null;
    }
    const host = resolveHostStyle(speaker, hostId);
    if (rcmSpeakerEl) rcmSpeakerEl.textContent = host.name;
    if (rcmRoleEl) rcmRoleEl.textContent = host.role;
    if (rcmSpeakerBadgeEl) rcmSpeakerBadgeEl.className = `rcm-speaker${host.cls ? ` ${host.cls}` : ''}`;
    rushCommentaryEl.classList.remove('host-afei', 'host-luojie');
    if (host.cls) rushCommentaryEl.classList.add(host.cls);
    if (rcmTextEl) rcmTextEl.textContent = text;
    rushCommentaryEl.hidden = false;
    rushCommentaryEl.classList.remove('show');
    void rushCommentaryEl.offsetWidth;
    rushCommentaryEl.classList.add('show');
    commentaryHideTimer = setTimeout(() => {
      rushCommentaryEl.classList.remove('show');
      commentaryHideTimer = setTimeout(() => {
        if (!rushCommentaryEl.classList.contains('show')) rushCommentaryEl.hidden = true;
      }, 240);
    }, 4500);
  }

  function clearRushCommentary() {
    if (commentaryHideTimer) {
      clearTimeout(commentaryHideTimer);
      commentaryHideTimer = null;
    }
    rushCommentaryEl.classList.remove('show', 'host-afei', 'host-luojie');
    rushCommentaryEl.hidden = true;
  }

  // 单键情境动作胶囊 (#lz-rush-context-hint)
  const rushContextEl = document.createElement('button');
  rushContextEl.id = 'lz-rush-context-hint';
  rushContextEl.type = 'button';
  rushContextEl.hidden = true;
  rushContextEl.innerHTML = `<kbd class="rch-key" data-rch-key>C</kbd><span class="rch-label" data-rch-label>低头滑铲</span>`;
  document.body.appendChild(rushContextEl);
  const rchKeyEl = rushContextEl.querySelector('[data-rch-key]');
  const rchLabelEl = rushContextEl.querySelector('[data-rch-label]');
  let lastContextHintSig = '';
  let contextHintHideTimer = null;

  rushContextEl.addEventListener('click', () => {
    const ph = riverRush?.getState?.()?.phase;
    if (ph === 'flyover' && typeof riverRush?.skipFlyover === 'function') {
      sfx()?.playUiClick?.();
      riverRush.skipFlyover();
    } else if (ph === 'podium_wait' && typeof riverRush?.finishWaitNow === 'function') {
      sfx()?.playUiClick?.();
      riverRush.finishWaitNow();
    } else if (ph === 'running') {
      sfx()?.playUiClick?.();
      if (typeof player?.setTouchKey === 'function') {
        player.setTouchKey('KeyC', true);
        setTimeout(() => player.setTouchKey?.('KeyC', false), 60);
      } else {
        dispatchHudKey('KeyC');
      }
    }
  });

  function syncRushContextHint(hint) {
    const hasHint = Boolean(hint && (hint.key || hint.label));
    const sig = hasHint ? `${String(hint.key || '').trim()}|${String(hint.label || '').trim()}` : '';
    if (sig === lastContextHintSig) return;
    lastContextHintSig = sig;
    if (contextHintHideTimer) {
      clearTimeout(contextHintHideTimer);
      contextHintHideTimer = null;
    }
    if (!hasHint) {
      rushContextEl.classList.remove('show');
      contextHintHideTimer = setTimeout(() => {
        if (!lastContextHintSig) rushContextEl.hidden = true;
      }, 180);
      return;
    }
    if (rchKeyEl) rchKeyEl.textContent = String(hint.key || 'Space').trim();
    if (rchLabelEl) rchLabelEl.textContent = String(hint.label || '').trim();
    rushContextEl.hidden = false;
    void rushContextEl.offsetWidth;
    rushContextEl.classList.add('show');
  }

  function clearRushContextHint() {
    lastContextHintSig = '';
    if (contextHintHideTimer) {
      clearTimeout(contextHintHideTimer);
      contextHintHideTimer = null;
    }
    rushContextEl.classList.remove('show');
    rushContextEl.hidden = true;
  }

  // 综艺漫画浮字 (#lz-rush-callout)
  const rushCalloutEl = document.createElement('div');
  rushCalloutEl.id = 'lz-rush-callout';
  rushCalloutEl.hidden = true;
  rushCalloutEl.innerHTML = `<span class="rco-text" data-rco-text>极限扒边!</span>`;
  document.body.appendChild(rushCalloutEl);
  const rcoTextEl = rushCalloutEl.querySelector('[data-rco-text]');
  let lastCalloutId = null;
  let calloutHideTimer = null;

  function showRushCallout(callout) {
    if (!callout || !callout.text) return;
    const cid = callout.id ?? `${callout.text}`;
    if (cid === lastCalloutId) return;
    lastCalloutId = cid;
    if (calloutHideTimer) {
      clearTimeout(calloutHideTimer);
      calloutHideTimer = null;
    }
    if (rcoTextEl) {
      const acc = String(callout.accent || 'lime').trim();
      const namedAccent = ['gold', 'cyan', 'pink', 'red'].includes(acc.toLowerCase()) ? ` accent-${acc.toLowerCase()}` : '';
      rcoTextEl.className = `rco-text${namedAccent}`;
      rcoTextEl.style.color = !namedAccent && /^#[0-9a-f]{3,8}$/i.test(acc) ? acc : '';
      rcoTextEl.textContent = String(callout.text);
      rcoTextEl.style.animation = 'none';
      void rcoTextEl.offsetWidth;
      rcoTextEl.style.animation = '';
    }
    rushCalloutEl.hidden = false;
    calloutHideTimer = setTimeout(() => {
      rushCalloutEl.hidden = true;
    }, 1700);
  }

  function clearRushCallout() {
    if (calloutHideTimer) {
      clearTimeout(calloutHideTimer);
      calloutHideTimer = null;
    }
    rushCalloutEl.hidden = true;
  }

  // 彩色滚动观众弹幕层 (#lz-rush-danmaku)
  const rushDanmakuEl = document.createElement('div');
  rushDanmakuEl.id = 'lz-rush-danmaku';
  rushDanmakuEl.hidden = true;
  document.body.appendChild(rushDanmakuEl);
  const seenDanmakuIds = new Set();
  const DANMAKU_PALETTE = ['#14181f', '#008c6f', '#e11d48', '#2563eb', '#b45309', '#7c3aed'];
  let danmakuLaneCursor = 0;

  function spawnDanmakuItem(item) {
    if (!item || !item.text) return;
    const id = item.id ?? `${item.text}:${Date.now()}`;
    if (seenDanmakuIds.has(id)) return;
    seenDanmakuIds.add(id);
    if (seenDanmakuIds.size > 220) {
      const first = seenDanmakuIds.values().next().value;
      seenDanmakuIds.delete(first);
    }
    while (rushDanmakuEl.children.length >= 10) {
      rushDanmakuEl.firstChild.remove();
    }
    const el = document.createElement('span');
    el.className = 'rdm-item';
    el.textContent = String(item.text);
    const laneIdx = danmakuLaneCursor++ % 5;
    el.style.top = `${6 + laneIdx * 19}%`;
    const dur = 7.6 + (laneIdx % 3) * 1.15 + Math.random() * 1.2;
    el.style.setProperty('--dm-dur', `${dur.toFixed(2)}s`);
    const rawColor = typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '';
    const accentBg = rawColor && /^#ccf73a$/i.test(rawColor);
    if (accentBg) {
      el.style.background = '#ccf73a';
      el.style.color = '#14181f';
    } else if (rawColor && !/^#fff/i.test(rawColor)) {
      el.style.color = rawColor;
    } else {
      el.style.color = DANMAKU_PALETTE[laneIdx % DANMAKU_PALETTE.length];
    }
    const cleanup = () => {
      if (el.parentNode) el.remove();
    };
    el.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, Math.ceil((dur + 0.5) * 1000));
    rushDanmakuEl.appendChild(el);
  }

  function clearRushDanmaku() {
    rushDanmakuEl.hidden = true;
    rushDanmakuEl.innerHTML = '';
  }

  const rushCountdownEl = document.createElement('div');
  rushCountdownEl.id = 'lz-rush-countdown';
  rushCountdownEl.hidden = true;
  rushCountdownEl.innerHTML = `
    <div class="rh-cd-inner">
      <div class="rh-cd-num" data-rh-cd-num>3</div>
      <div class="rh-cd-sub" data-rh-cd-sub>男生女生向前冲 · 准备起跑</div>
    </div>
  `;
  document.body.appendChild(rushCountdownEl);
  const rushCdNumEl = rushCountdownEl.querySelector('[data-rh-cd-num]');
  const rushCdSubEl = rushCountdownEl.querySelector('[data-rh-cd-sub]');

  // 完赛 / 淘汰电视定格海报 (#lz-rush-result)
  const rushResultModal = document.createElement('div');
  rushResultModal.id = 'lz-rush-result';
  rushResultModal.hidden = true;
  rushResultModal.innerHTML = `
    <div class="rr-backdrop" data-rr-back></div>
    <div class="rr-card poster" data-rr-card role="dialog" aria-modal="true" aria-label="男生女生向前冲电视定格战报">
      <div class="rr-tv-strip">
        <span class="rr-tv-rec"><i></i><span data-rr-tv-tag>TV FREEZE FRAME · 冲关定格战报</span></span>
        <span data-rr-tv-ch>柳州水上大冲关 CH.01</span>
      </div>
      <div class="rr-scroll-body">
        <div class="rr-head">
          <div>
            <div class="rr-kicker" data-rr-kicker>LIUJIANG RUSH · 闯关成绩单</div>
            <div class="rr-title" data-rr-title>凌空拍钟 · 冲关成功！</div>
            <div class="rr-slogan-quote" data-rr-slogan hidden></div>
          </div>
          <div class="rr-badges">
            <span class="rr-medal-badge" data-rr-medal>金牌冲关王</span>
            <span class="rr-title-pill" data-rr-title-pill hidden>柳江浪里白条</span>
            <span class="rr-new-best" data-rr-newbest hidden>NEW BEST!</span>
          </div>
        </div>
        <div class="rr-awards-box" data-rr-awards hidden></div>
        <div class="rr-stats" data-rr-stats>
          <div class="rr-stat"><small data-rr-stat1-lbl>总用时</small><b data-rr-time>00:00.00</b><em data-rr-time-sub hidden></em></div>
          <div class="rr-stat"><small data-rr-stat2-lbl>落水次数</small><b data-rr-falls>0 次</b><em data-rr-falls-sub hidden></em></div>
          <div class="rr-stat reward"><small data-rr-stat3-lbl>获得奖励</small><b data-rr-reward>+¥550</b><em data-rr-reward-sub hidden></em></div>
        </div>
        <div class="rr-splits-box" data-rr-splits-box hidden>
          <div class="rr-lb-hd"><span>5 关分段用时</span><span data-rr-splits-hint>全赛道 258m</span></div>
          <div class="rr-splits-grid" data-rr-splits></div>
        </div>
        <div class="rr-meta-strip" data-rr-meta></div>
        <div class="rr-lb-host" data-rr-lb-box>
          <div data-rr-lb></div>
        </div>
      </div>
      <div class="rr-btns cols-3">
        <button type="button" class="rr-btn primary" data-rr-again>一命再冲</button>
        <button type="button" class="rr-btn apt" data-rr-apt>回1802室验收冰箱</button>
        <button type="button" class="rr-btn" data-rr-back>退出返岸</button>
      </div>
    </div>
  `;
  document.body.appendChild(rushResultModal);

  function formatRaceTime(sec) {
    const t = Math.max(0, Number(sec) || 0);
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = String(Math.floor(t % 60)).padStart(2, '0');
    const cc = String(Math.floor((t - Math.floor(t)) * 100)).padStart(2, '0');
    return `${mm}:${ss}.${cc}`;
  }

  function resolveRushMedalThresholds(lane, snap = null) {
    const goldSec = Number.isFinite(Number(snap?.goldSec)) && Number(snap.goldSec) > 0 ? Number(snap.goldSec) : 38;
    const silverSec = Number.isFinite(Number(snap?.silverSec)) && Number(snap.silverSec) > 0 ? Number(snap.silverSec) : 52;
    return { goldSec, silverSec };
  }

  function resolveRushMedalInfo(elapsedSec, res = null, lane = 'male') {
    const { goldSec, silverSec } = resolveRushMedalThresholds(lane, res);
    const rawTier = String(res?.medalTier || res?.medalId || res?.tier || '').toLowerCase();
    const rawLabel = String(res?.medalLabel || res?.medalName || res?.medal || '');
    if (rawTier === 'gold' || rawLabel.includes('金') || (!rawTier && !rawLabel && elapsedSec <= goldSec)) {
      return { cls: 'gold', label: rawLabel || '金牌冲关王' };
    }
    if (rawTier === 'silver' || rawLabel.includes('银') || (!rawTier && !rawLabel && elapsedSec <= silverSec)) {
      return { cls: 'silver', label: rawLabel || '银牌飞毛腿' };
    }
    return { cls: 'bronze', label: rawLabel || '铜牌完赛' };
  }

  function collectUnlockedRushAwards(res, state, eliminated) {
    const out = [];
    const seen = new Set();
    const pushById = (idOrObj) => {
      if (!idOrObj) return;
      if (typeof idOrObj === 'string') {
        if (seen.has(idOrObj)) return;
        const cat = RUSH_AWARD_CATALOG[idOrObj];
        if (cat) {
          seen.add(idOrObj);
          out.push(cat);
        }
        return;
      }
      if (typeof idOrObj === 'object') {
        const key = String(idOrObj.id || idOrObj.name || '');
        if (!key || seen.has(key)) return;
        seen.add(key);
        const cat = RUSH_AWARD_CATALOG[key];
        out.push({
          cls: idOrObj.cls || cat?.cls || 'fridge',
          icon: idOrObj.icon || cat?.icon || '🏆',
          kicker: idOrObj.kicker || cat?.kicker || 'ENTITY AWARD · 实体收藏解锁',
          name: idOrObj.name || cat?.name || key,
          desc: idOrObj.desc || cat?.desc || '已自动送达 1802 室展示！',
        });
      }
    };
    if (!eliminated && (res?.fridgeUnlocked || state?.fridgeUnlocked)) pushById('decor_champion_fridge');
    if (res?.bellTrophyUnlocked || state?.bellTrophyUnlocked) pushById('trophy_river_bell');
    if (res?.wulingTrophyUnlocked || state?.wulingTrophyUnlocked) pushById('decor_rush_wuling_trophy');
    const rawList = Array.isArray(res?.unlockedAwards)
      ? res.unlockedAwards
      : Array.isArray(res?.unlockedDecors)
        ? res.unlockedDecors
        : Array.isArray(state?.unlockedAwards)
          ? state.unlockedAwards
          : [];
    for (const entry of rawList) pushById(entry);
    return out;
  }

  let rushInlineLb = null;
  let rushLbRefreshTimer = null;
  let rushLbServerPushed = false;

  function clearRushLbRefreshTimer() {
    if (rushLbRefreshTimer) {
      clearTimeout(rushLbRefreshTimer);
      rushLbRefreshTimer = null;
    }
  }

  function refreshRushLeaderboard(data = null, { force = false } = {}) {
    if (!rushResultOpen || !rushInlineLb) return;
    if (data && typeof data === 'object') {
      rushLbServerPushed = true;
      clearRushLbRefreshTimer();
      rushInlineLb.refresh?.({ initialData: data, force: false });
    } else {
      rushInlineLb.refresh?.({ force });
    }
  }

  function showRushResultModal(state) {
    const res = state?.lastResult || state || {};
    const eliminated = Boolean(state?.phase === 'eliminated' || res.eliminated);
    const elapsed = Number.isFinite(Number(res.elapsedSec ?? res.timeSec))
      ? Number(res.elapsedSec ?? res.timeSec)
      : Number(state?.elapsedSec) || 0;
    const penaltySec = Math.max(0, Number(res.penaltySec ?? state?.penaltySec) || 0);
    const falls = Number.isFinite(Number(res.falls)) ? Number(res.falls) : Number(state?.falls) || 0;
    const mode = (res.mode || state?.mode) === 'tv' ? 'tv' : 'party';
    const laneText = '百里柳江超级奇观赛道';
    const modeText = mode === 'tv' ? '电视一命搬冰箱赛' : '欢乐派对冲关赛';
    const slogan = String(res.slogan || state?.slogan || rushSelSlogan || '').trim();
    const fridgeUnlocked = Boolean(!eliminated && (res.fridgeUnlocked || state?.fridgeUnlocked));
    const awards = collectUnlockedRushAwards(res, state, eliminated);
    const luosifenCount = Math.max(0, Math.round(Number(res.luosifenCount ?? res.luosifen ?? 0) || 0));
    const titleStr = String(res.title || res.titleUnlocked || '').trim();

    const rawRank = Number(res.rank ?? state?.rank);
    const totalRacers = Number(res.totalRacers ?? state?.totalRacers) || 1;
    const lane = 'unified';
    const cardEl = rushResultModal.querySelector('[data-rr-card]');
    const tvTagEl = rushResultModal.querySelector('[data-rr-tv-tag]');
    const kickerEl = rushResultModal.querySelector('[data-rr-kicker]');
    const titleEl = rushResultModal.querySelector('[data-rr-title]');
    const sloganEl = rushResultModal.querySelector('[data-rr-slogan]');
    const medalEl = rushResultModal.querySelector('[data-rr-medal]');
    const titlePillEl = rushResultModal.querySelector('[data-rr-title-pill]');
    const newBestEl = rushResultModal.querySelector('[data-rr-newbest]');
    const awardsEl = rushResultModal.querySelector('[data-rr-awards]');
    const stat1Lbl = rushResultModal.querySelector('[data-rr-stat1-lbl]');
    const stat2Lbl = rushResultModal.querySelector('[data-rr-stat2-lbl]');
    const stat3Lbl = rushResultModal.querySelector('[data-rr-stat3-lbl]');
    const timeEl = rushResultModal.querySelector('[data-rr-time]');
    const timeSubEl = rushResultModal.querySelector('[data-rr-time-sub]');
    const fallsEl = rushResultModal.querySelector('[data-rr-falls]');
    const fallsSubEl = rushResultModal.querySelector('[data-rr-falls-sub]');
    const rewardEl = rushResultModal.querySelector('[data-rr-reward]');
    const rewardSubEl = rushResultModal.querySelector('[data-rr-reward-sub]');
    const splitsBoxEl = rushResultModal.querySelector('[data-rr-splits-box]');
    const splitsEl = rushResultModal.querySelector('[data-rr-splits]');
    const metaEl = rushResultModal.querySelector('[data-rr-meta]');
    const lbBoxEl = rushResultModal.querySelector('[data-rr-lb-box]');
    const lbEl = rushResultModal.querySelector('[data-rr-lb]');
    const againBtn = rushResultModal.querySelector('[data-rr-again]');
    const aptBtn = rushResultModal.querySelector('[data-rr-apt]');

    if (cardEl) cardEl.classList.toggle('elim', eliminated);
    if (sloganEl) {
      sloganEl.hidden = !slogan;
      sloganEl.textContent = slogan ? `赛前口号：「${slogan}」` : '';
    }
    if (titlePillEl) {
      titlePillEl.hidden = !titleStr || eliminated;
      titlePillEl.textContent = titleStr ? `称号 · ${titleStr}` : '';
    }

    if (awardsEl) {
      if (awards.length > 0) {
        awardsEl.hidden = false;
        awardsEl.innerHTML = awards
          .map(
            (a) => `<div class="rr-award-card ${escapeHtml(a.cls)}">
              <div class="rr-award-ico">${escapeHtml(a.icon)}</div>
              <div class="rr-award-body">
                <span class="rr-award-kicker">${escapeHtml(a.kicker)}</span>
                <div class="rr-award-name">${escapeHtml(a.name)}</div>
                <div class="rr-award-desc">${escapeHtml(a.desc)}</div>
              </div>
            </div>`
          )
          .join('');
      } else {
        awardsEl.hidden = true;
        awardsEl.innerHTML = '';
      }
    }

    // 5关分段成绩拆解（容错：支持对象数组或数字数组，缺省时优雅隐藏）
    const rawSplits = Array.isArray(res.stageSplits)
      ? res.stageSplits
      : Array.isArray(state?.stageSplits)
        ? state.stageSplits
        : [];
    if (splitsBoxEl && splitsEl) {
      if (rawSplits.length > 0) {
        splitsBoxEl.hidden = false;
        const stageDefs = Array.isArray(state?.stages) && state.stages.length ? state.stages : RUSH_DEFAULT_STAGES;
        const maxStageReached = Number(res.stageIndex ?? state?.stageIndex) || rawSplits.length;
        splitsEl.innerHTML = rawSplits
          .slice(0, 8)
          .map((sp, i) => {
            const def = stageDefs[i] || RUSH_DEFAULT_STAGES[i] || { shortName: `第${i + 1}关`, icon: '🚩' };
            const isObj = sp && typeof sp === 'object';
            const secVal = isObj ? Number(sp.durationSec ?? sp.splitSec ?? sp.sec) : Number(sp);
            const hasSec = Number.isFinite(secVal) && secVal > 0;
            const deltaVal = isObj && Number.isFinite(Number(sp.deltaPbSec)) ? Number(sp.deltaPbSec) : null;
            const ico = (isObj && sp.icon) || def.icon || '🚩';
            const nm = (isObj && (sp.shortName || sp.name)) || def.shortName || `第${i + 1}关`;
            const isStop = eliminated && i + 1 === maxStageReached;
            const cellCls = isStop ? 'stop' : hasSec ? 'done' : '';
            const deltaHtml =
              deltaVal !== null
                ? `<span class="rr-split-delta ${deltaVal <= 0 ? 'fast' : 'slow'}">${deltaVal <= 0 ? '' : '+'}${deltaVal.toFixed(1)}s</span>`
                : '';
            return `<div class="rr-split-cell ${cellCls}">
              <span class="rr-split-ico">${escapeHtml(ico)}</span>
              <span class="rr-split-name">${escapeHtml(nm)}</span>
              <span class="rr-split-sec">${hasSec ? `${secVal.toFixed(1)}s` : isStop ? '落水' : '--'}</span>
              ${deltaHtml}
            </div>`;
          })
          .join('');
      } else {
        splitsBoxEl.hidden = true;
        splitsEl.innerHTML = '';
      }
    }

    if (aptBtn) {
      aptBtn.classList.toggle('highlight', fridgeUnlocked || awards.length > 0);
      aptBtn.textContent = fridgeUnlocked || state?.fridgeUnlocked ? '回1802室验收冰箱' : '回1802室看展架';
    }

    if (eliminated) {
      const stageName = String(res.stageName || state?.stageName || '水上关卡');
      if (tvTagEl) tvTagEl.textContent = 'TV FREEZE FRAME · 落水定格淘汰画面';
      if (kickerEl) kickerEl.textContent = `${laneText} · ${modeText}`;
      if (titleEl) titleEl.textContent = '扑通落水！离 1802 大冰箱只差一步';
      if (medalEl) {
        medalEl.textContent = '电视一命淘汰';
        medalEl.className = 'rr-medal-badge elim';
      }
      if (newBestEl) newBestEl.hidden = true;
      if (stat1Lbl) stat1Lbl.textContent = '坚持用时';
      if (stat2Lbl) stat2Lbl.textContent = '止步关卡';
      if (stat3Lbl) stat3Lbl.textContent = '保底参与奖';
      if (timeEl) timeEl.textContent = formatRaceTime(elapsed);
      if (timeSubEl) timeSubEl.hidden = true;
      if (fallsEl) fallsEl.textContent = stageName;
      if (fallsSubEl) fallsSubEl.hidden = true;
      const consolation = Number.isFinite(Number(res.reward ?? res.coins)) ? Math.max(0, Math.round(Number(res.reward ?? res.coins))) : 0;
      if (rewardEl) rewardEl.textContent = consolation > 0 ? `+¥${consolation}` : '再接再厉';
      if (rewardSubEl) {
        rewardSubEl.hidden = luosifenCount <= 0;
        rewardSubEl.textContent = luosifenCount > 0 ? `🍜 螺蛳粉 ×${luosifenCount}` : '';
      }
      if (metaEl) {
        metaEl.innerHTML = `
          <div class="rr-flag-row"><small>止步记录</small><span>第 ${Number(res.stageIndex ?? state?.stageIndex) || 1} 关 · ${escapeHtml(stageName)}</span></div>
        `;
      }
      if (lbBoxEl) lbBoxEl.hidden = true;
      clearRushLbRefreshTimer();
      if (againBtn) againBtn.textContent = '一命再冲';
    } else {
      const { goldSec, silverSec } = resolveRushMedalThresholds(lane, res);
      const reward = Number.isFinite(Number(res.reward ?? res.coins))
        ? Number(res.reward ?? res.coins)
        : elapsed <= goldSec
          ? 550
          : elapsed <= silverSec
            ? 320
            : 180;
      const isNewBest = Boolean(res.isNewBest ?? res.newBest ?? res.recordBroken);
      const medal = resolveRushMedalInfo(elapsed, res, lane);
      const prevBest = Number(res.prevBestSec ?? res.pbSec);
      const ghostDelta = Number.isFinite(Number(res.ghostDeltaSec))
        ? Number(res.ghostDeltaSec)
        : Number.isFinite(prevBest) && prevBest > 0
          ? elapsed - prevBest
          : null;

      if (tvTagEl) tvTagEl.textContent = fridgeUnlocked ? 'CHAMPION FREEZE FRAME · 搬冰箱总冠军定格' : 'TV FREEZE FRAME · 凌空拍钟完赛定格';
      if (kickerEl) kickerEl.textContent = `${laneText} · ${modeText}`;
      if (titleEl) titleEl.textContent = fridgeUnlocked ? '凌空拍钟 · 抱走 1802 双门大冰箱！' : '凌空拍钟 · 柳江冲关完赛！';
      if (medalEl) {
        medalEl.textContent = medal.label;
        medalEl.className = `rr-medal-badge${medal.cls !== 'gold' ? ` ${medal.cls}` : ''}`;
      }
      if (newBestEl) newBestEl.hidden = !isNewBest;
      if (stat1Lbl) stat1Lbl.textContent = '总用时';
      if (stat2Lbl) stat2Lbl.textContent = '落水次数';
      if (stat3Lbl) stat3Lbl.textContent = '奖金与赠礼';
      if (timeEl) timeEl.textContent = formatRaceTime(elapsed);
      if (timeSubEl) {
        timeSubEl.hidden = penaltySec <= 0;
        timeSubEl.textContent = penaltySec > 0 ? `含罚时 +${penaltySec.toFixed(1)}s` : '';
      }
      if (fallsEl) fallsEl.textContent = `${falls} 次`;
      if (fallsSubEl) {
        fallsSubEl.hidden = !(mode === 'tv' && falls === 0);
        fallsSubEl.textContent = '0 落水完美通关';
      }
      if (rewardEl) rewardEl.textContent = `+¥${Math.round(reward)}`;
      if (rewardSubEl) {
        rewardSubEl.hidden = luosifenCount <= 0;
        rewardSubEl.textContent = luosifenCount > 0 ? `🍜 螺蛳粉 ×${luosifenCount}` : '';
      }

      if (metaEl) {
        const standingsArr = Array.isArray(res.standings) ? res.standings.slice(0, 5) : [];
        const standingHtml =
          totalRacers >= 2 && standingsArr.length >= 2
            ? `<div class="rr-rival-row"><small>本场好友实时排位</small><span class="${rawRank === 1 ? 'rr-rival-win' : 'rr-ghost-pill'}">第 ${rawRank || 1}/${totalRacers} 名</span></div>`
            : '';
        const ghostHtml =
          ghostDelta !== null
            ? `<div class="rr-rival-row">
                <small>PB 幽灵分身对比${Number.isFinite(prevBest) && prevBest > 0 ? `（原纪录 ${formatRaceTime(prevBest)}）` : ''}</small>
                <span class="rr-ghost-pill${ghostDelta > 0 ? ' slower' : ''}">${ghostDelta <= 0 ? `刷新纪录 ${ghostDelta.toFixed(2)}s` : `距纪录 +${ghostDelta.toFixed(2)}s`}</span>
              </div>`
            : isNewBest
              ? `<div class="rr-rival-row"><small>PB 幽灵分身</small><span class="rr-ghost-pill">已录制个人首条全息纪录</span></div>`
              : '';
        metaEl.innerHTML = `${standingHtml}${ghostHtml}`;
      }
      if (lbBoxEl) lbBoxEl.hidden = false;
      if (againBtn) againBtn.textContent = '一命再冲';

      if (lbEl) {
        clearRushLbRefreshTimer();
        const metaSrc =
          (state?.leaderboardMeta && state.leaderboardMeta.loaded && state.leaderboardMeta) ||
          (res?.leaderboardMeta && res.leaderboardMeta.loaded && res.leaderboardMeta) ||
          (riverRush?.getLeaderboardMeta?.()?.loaded ? riverRush.getLeaderboardMeta() : null);
        rushLbServerPushed = Boolean(metaSrc);
        if (rushInlineLb) {
          rushInlineLb.destroy?.();
          rushInlineLb = null;
        }
        rushInlineLb = mountInlineLeaderboardLazy({
          container: lbEl,
          leaderboardClient,
          board: 'river_rush',
          title: '柳江水上大冲关 · 实时 TOP 5',
          limit: 5,
          initialPeriod: 'all',
          initialData: metaSrc || null,
          onOpenFull: ({ board, period }) => {
            closeRushResultModal({ unlockInput: true });
            onOpenLeaderboard?.({ board: board || 'river_rush', period: period || 'all' });
          },
        });
        if (leaderboardClient) {
          rushLbRefreshTimer = setTimeout(() => {
            rushLbRefreshTimer = null;
            if (rushResultOpen && !rushLbServerPushed && rushInlineLb) {
              rushInlineLb.refresh?.({ force: true });
            }
          }, 750);
        }
      }
    }

    rushResultOpen = true;
    rushResultModal.hidden = false;
    player.setInputLocked?.(true);
    refreshVisibility();
  }

  function closeRushResultModal({ unlockInput = true } = {}) {
    clearRushLbRefreshTimer();
    if (!rushResultOpen) return;
    rushResultOpen = false;
    rushResultModal.hidden = true;
    if (unlockInput) player.setInputLocked?.(false);
    refreshVisibility();
  }

  rushResultModal.addEventListener('click', (e) => {
    if (e.target.closest('[data-rr-again]')) {
      sfx()?.playUiClick?.();
      closeRushResultModal({ unlockInput: false });
      openRushSetupModal();
      return;
    }
    if (e.target.closest('[data-rr-apt]')) {
      sfx()?.playTeleport?.();
      closeRushResultModal({ unlockInput: true });
      riverRush?.abortRun?.();
      if (typeof riverRush?.teleportToApartment === 'function') {
        riverRush.teleportToApartment();
      } else if (typeof onGoHome === 'function') {
        onGoHome();
      } else {
        player.teleport(-56, 358);
        toast(`已回到${primaryHomeDef?.name || '柳江湾景公寓 1802 室'}`);
      }
      return;
    }
    if (e.target.closest('[data-rr-back]')) {
      sfx()?.playUiClick?.();
      closeRushResultModal({ unlockInput: true });
      riverRush?.abortRun?.({ mode: 'shore' });
    }
  });

  let lastRushPhase = 'idle';
  let lastRushCdKey = '';
  let lastRushTimeStr = '';
  let lastRushRankStr = '';
  let lastRushRankHidden = true;
  let lastRushComboStr = '';
  let lastRushComboHidden = true;
  let lastRushFillPct = '';
  let lastRushPlayerPct = '';
  let lastRushRivalHidden = true;
  let lastRushRivalPct = '';
  let lastRushGhostHidden = true;
  let lastRushGhostPct = '';
  let lastRushRallyText = '';
  let lastRushSpecText = '';
  let lastRushIdleSyncTimer = 0;
  let lastRushLaneModeKey = '';
  let lastRushStageKey = '';
  let lastRushStagesSig = '';
  let lastRushFallsKey = '';
  let lastRushMedalKey = '';
  let lastRushDeltaKey = '';
  let lastRushResultToken = null;
  let lastRushCinema = false;

  function syncRiverRushUI(snapshot = null) {
    const s = snapshot && typeof snapshot === 'object' ? snapshot : riverRush?.getState?.();
    if (!s) return;
    const phase = s.phase || 'idle';
    const isActiveHudPhase = isRiverRushActivePhase(phase);
    // 冲关期间即使意外处于拍照态也不隐藏顶部退出栏，确保玩家始终拥有可见可点的退出按钮
    const hideAll = !visible || (Boolean(player.photo) && !isActiveHudPhase);

    // 影院纯净视野开关：开冲自动隐藏小地图/右上按钮/社交等杂项 UI！（缓存态，0 冗余 DOM 写入）
    const wantRushCinema = Boolean(visible && isActiveHudPhase);
    if (lastRushCinema !== wantRushCinema) {
      lastRushCinema = wantRushCinema;
      document.body.classList.toggle('lz-rush-cinema', wantRushCinema);
    }
    if (gmRushBannerEl && !menu.hidden) {
      gmRushBannerEl.hidden = !(isActiveHudPhase || Boolean(riverRush?.isOnVenue?.()));
    }

    // 起点集结圈提示浮条（仅 idle 且踩进发光集结圈时显示）
    if (rushRallyPillEl) {
      const showRally = !hideAll && phase === 'idle' && Boolean(s.localInRallyCircle) && !isAnyModalOpen();
      if (rushRallyPillEl.hidden !== !showRally) rushRallyPillEl.hidden = !showRally;
      if (showRally && rrpTextEl) {
        const cnt = Math.max(1, Array.isArray(s.rallyPlayers) ? s.rallyPlayers.length : 1);
        const cd = Number(s.rallyCountdownSec) || 0;
        const nextRallyTxt =
          cnt >= 2
            ? `好友同场集结 (${cnt} 人) · ${cd > 0 ? `${cd.toFixed(0)}s 后同步发枪` : '全员就绪!'}`
            : '已进起跑集结圈 · 单人即开或等好友进圈同步冲!';
        if (nextRallyTxt !== lastRushRallyText) {
          lastRushRallyText = nextRallyTxt;
          rrpTextEl.textContent = nextRallyTxt;
        }
      }
    }

    // 导播观战整活 / 终点围观栏
    if (rushSpectateEl) {
      const showSpec = !hideAll && (phase === 'spectating' || phase === 'podium_wait');
      if (rushSpectateEl.hidden !== !showSpec) rushSpectateEl.hidden = !showSpec;
      if (showSpec && rspTargetEl) {
        const nextSpecTxt =
          phase === 'podium_wait'
            ? `已登顶大冰箱台 · 好友冲线倒计时 ${s.podiumRemainSec || 0}s`
            : `导播跟拍：${s.spectateTargetName || '场上选手'}${s.spectateTargetIsFriend ? ' (好友)' : ''}`;
        if (nextSpecTxt !== lastRushSpecText) {
          lastRushSpecText = nextSpecTxt;
          rspTargetEl.textContent = nextSpecTxt;
        }
      }
    }

    if (hideAll || !isActiveHudPhase) {
      if (!rushHudEl.hidden) rushHudEl.hidden = true;
      clearRushContextHint();
      if (hideAll || phase === 'idle') {
        clearRushCallout();
        clearRushCommentary();
        clearRushDanmaku();
        lastCalloutId = null;
      }
      if (hideAll || !lastRushCdKey.startsWith('tg:')) {
        if (!rushCountdownEl.hidden) rushCountdownEl.hidden = true;
        lastRushCdKey = '';
      }
    } else {
      if (rushHudEl.hidden) rushHudEl.hidden = false;
      if (rushDanmakuEl.hidden) rushDanmakuEl.hidden = false;

      const mode = s.mode === 'tv' ? 'tv' : 'party';
      const elapsed = Math.max(0, Number(s.elapsedSec) || 0);
      const timeStr = formatRaceTime(elapsed);
      if (lastRushTimeStr !== timeStr) {
        lastRushTimeStr = timeStr;
        if (rushTimeEl) rushTimeEl.textContent = timeStr;
      }

      if (rushRankEl) {
        const tot = Number(s.totalRacers) || 1;
        const nextHidden = tot < 2;
        if (lastRushRankHidden !== nextHidden) {
          lastRushRankHidden = nextHidden;
          rushRankEl.hidden = nextHidden;
        }
        if (!nextHidden) {
          const rk = Number(s.rank) || 1;
          const nextRankStr = `第 ${rk}/${tot} 名`;
          if (lastRushRankStr !== nextRankStr) {
            lastRushRankStr = nextRankStr;
            rushRankEl.textContent = nextRankStr;
          }
        }
      }
      if (rushComboEl) {
        const cb = Number(s.flowCombo) || 0;
        const nextComboHidden = cb <= 0;
        if (lastRushComboHidden !== nextComboHidden) {
          lastRushComboHidden = nextComboHidden;
          rushComboEl.hidden = nextComboHidden;
        }
        if (!nextComboHidden) {
          const nextComboStr = `COMBO ×${cb}`;
          if (lastRushComboStr !== nextComboStr) {
            lastRushComboStr = nextComboStr;
            rushComboEl.textContent = nextComboStr;
          }
        }
      }

      const stageList =
        Array.isArray(s.stages) && s.stages.length > 0
          ? s.stages.slice(0, 5)
          : RUSH_DEFAULT_STAGES;
      const stageTotal = stageList.length || 5;
      const stagesSig = `${stageTotal}|${stageList.map((st, idx) => `${st?.id ?? idx + 1}:${st?.icon || ''}:${st?.shortName || ''}`).join(',')}`;
      if (lastRushStagesSig !== stagesSig && rushSegsWrap) {
        lastRushStagesSig = stagesSig;
        rushSegsWrap.style.gridTemplateColumns = `repeat(${stageTotal}, minmax(0, 1fr))`;
        rushSegsWrap.innerHTML = Array.from({ length: stageTotal }, (_, idx) => {
          const item = stageList[idx] || RUSH_DEFAULT_STAGES[idx] || { shortName: `第${idx + 1}关`, icon: '🚩' };
          const ico = item.icon ? `<span class="rh-seg-ico">${escapeHtml(item.icon)}</span>` : '';
          const lbl = `<span class="rh-seg-lbl">${escapeHtml(item.shortName || item.name || `G${idx + 1}`)}</span>`;
          return `<span class="rh-seg">${ico}${lbl}</span>`;
        }).join('');
        rushSegEls = Array.from(rushSegsWrap.querySelectorAll('.rh-seg'));
        lastRushStageKey = '';
      }

      const stageIdx = Math.max(1, Math.min(stageTotal, Number(s.stageIndex) || 1));
      const shortStage = stageList[stageIdx - 1]?.shortName || '水上冲关';
      const stageDisplay = phase === 'flyover' ? '航拍全览' : phase === 'spectating' ? '导播观战' : shortStage;
      const stageKey = `${phase}:${stageIdx}:${stageDisplay}`;
      if (lastRushStageKey !== stageKey) {
        lastRushStageKey = stageKey;
        if (rushStageEl) rushStageEl.textContent = stageDisplay;
        rushSegEls.forEach((seg, i) => {
          seg.classList.toggle('done', phase !== 'flyover' && i + 1 < stageIdx);
          seg.classList.toggle('cur', phase !== 'flyover' && i + 1 === stageIdx);
        });
      }

      const playerProg = Number.isFinite(Number(s.playerProgress)) ? Math.max(0, Math.min(1, Number(s.playerProgress))) : 0;
      const leaderProg = Number.isFinite(Number(s.leaderProgress)) ? Math.max(0, Math.min(1, Number(s.leaderProgress))) : playerProg;
      const hasGhost = s.ghostProgress != null && Number.isFinite(Number(s.ghostProgress));
      const ghostProg = hasGhost ? Math.max(0, Math.min(1, Number(s.ghostProgress))) : 0;

      const playerPctStr = `${(playerProg * 100).toFixed(1)}%`;
      if (rushFillEl && lastRushFillPct !== playerPctStr) {
        lastRushFillPct = playerPctStr;
        rushFillEl.style.width = playerPctStr;
      }
      if (rushDotPlayerEl && lastRushPlayerPct !== playerPctStr) {
        lastRushPlayerPct = playerPctStr;
        rushDotPlayerEl.style.left = playerPctStr;
      }
      if (rushDotRivalEl) {
        const hasPeers = (Number(s.totalRacers) || 1) >= 2;
        if (lastRushRivalHidden !== !hasPeers) {
          lastRushRivalHidden = !hasPeers;
          rushDotRivalEl.hidden = !hasPeers;
        }
        if (hasPeers) {
          const rivalPctStr = `${(leaderProg * 100).toFixed(1)}%`;
          if (lastRushRivalPct !== rivalPctStr) {
            lastRushRivalPct = rivalPctStr;
            rushDotRivalEl.style.left = rivalPctStr;
          }
        }
      }
      if (rushDotGhostEl) {
        if (lastRushGhostHidden !== !hasGhost) {
          lastRushGhostHidden = !hasGhost;
          rushDotGhostEl.hidden = !hasGhost;
        }
        if (hasGhost) {
          const ghostPctStr = `${(ghostProg * 100).toFixed(1)}%`;
          if (lastRushGhostPct !== ghostPctStr) {
            lastRushGhostPct = ghostPctStr;
            rushDotGhostEl.style.left = ghostPctStr;
          }
        }
      }

      const falls = Math.max(0, Number(s.falls) || 0);
      const penaltySec = Math.max(0, Number(s.penaltySec) || 0);
      const fallsKey = `${mode}:${falls}:${penaltySec.toFixed(1)}`;
      if (lastRushFallsKey !== fallsKey) {
        lastRushFallsKey = fallsKey;
        if (rushFallsEl) {
          rushFallsEl.textContent = mode === 'tv' ? '一命搬冰箱' : falls > 0 ? `落水 ${falls}` : '派对冲关';
        }
      }

      const { goldSec, silverSec } = resolveRushMedalThresholds('unified', s);
      const medalTier = elapsed <= goldSec ? 'gold' : elapsed <= silverSec ? 'silver' : 'bronze';
      const medalKey = `${medalTier}:${goldSec}:${silverSec}`;
      if (lastRushMedalKey !== medalKey) {
        lastRushMedalKey = medalKey;
        if (rushMedalEl) {
          rushMedalEl.className = `rh-medal-pill${medalTier !== 'gold' ? ` ${medalTier}` : ''}`;
          rushMedalEl.textContent = medalTier === 'gold' ? `金牌 ≤${goldSec}s` : medalTier === 'silver' ? `银牌 ≤${silverSec}s` : '铜牌完赛';
        }
      }

      const effHint =
        s.contextHint && (s.contextHint.key || s.contextHint.label)
          ? s.contextHint
          : phase === 'flyover'
            ? { key: 'Space', label: '跳过航拍' }
            : null;
      syncRushContextHint(effHint);

      if (s.callout && s.callout.text) showRushCallout(s.callout);
      if (s.commentary && s.commentary.text) {
        const hasSeq = s.commentary.seq !== undefined && s.commentary.seq !== null;
        const seq = hasSeq ? Number(s.commentary.seq) : lastCommentarySeq;
        if ((hasSeq && seq !== lastCommentarySeq) || (!hasSeq && s.commentary.text !== lastCommentaryText)) {
          lastCommentarySeq = seq;
          lastCommentaryText = s.commentary.text;
          showRushCommentary(s.commentary.speaker, s.commentary.text, s.commentary.hostId || '');
        }
      }
      if (Array.isArray(s.danmaku) && s.danmaku.length) {
        for (const dm of s.danmaku) spawnDanmakuItem(dm);
      }

      if (phase === 'countdown') {
        const n = Math.max(1, Math.ceil(Number(s.countdown) || 0));
        const cdKey = `cd:${n}`;
        if (rushCountdownEl.hidden) rushCountdownEl.hidden = false;
        if (lastRushCdKey !== cdKey) {
          lastRushCdKey = cdKey;
          if (rushCdNumEl) {
            rushCdNumEl.textContent = String(n);
            rushCdNumEl.className = 'rh-cd-num';
            rushCdNumEl.style.animation = 'none';
            void rushCdNumEl.offsetWidth;
            rushCdNumEl.style.animation = '';
          }
          if (rushCdSubEl) {
            rushCdSubEl.textContent = s.slogan ? `「${s.slogan}」` : '百里柳江水上超级冲关 · 准备起跑';
          }
        }
      } else if (phase === 'running' && elapsed < 0.75) {
        const cdKey = 'go';
        if (rushCountdownEl.hidden) rushCountdownEl.hidden = false;
        if (lastRushCdKey !== cdKey) {
          lastRushCdKey = cdKey;
          if (rushCdNumEl) {
            rushCdNumEl.textContent = 'GO!';
            rushCdNumEl.className = 'rh-cd-num go';
            rushCdNumEl.style.animation = 'none';
            void rushCdNumEl.offsetWidth;
            rushCdNumEl.style.animation = '';
          }
          if (rushCdSubEl) rushCdSubEl.textContent = '全员冲锋 · 拍响 22m 黄金大钟！';
        }
      } else if (!rushCountdownEl.hidden && !lastRushCdKey.startsWith('tg:')) {
        rushCountdownEl.hidden = true;
        lastRushCdKey = '';
      }
    }

    const isEndPhase = phase === 'finished' || phase === 'eliminated';
    if (isEndPhase && !hideAll) {
      const token = s.lastResult || `${phase}:${s.elapsedSec}:${s.falls}`;
      if (!rushResultOpen && token !== lastRushResultToken) {
        lastRushResultToken = token;
        showRushResultModal(s);
      }
    } else if (!isEndPhase && rushResultOpen) {
      closeRushResultModal({ unlockInput: true });
    }
    lastRushPhase = phase;
  }

  if (riverRush && typeof riverRush.onStateChange === 'function') {
    riverRush.onStateChange((snap) => syncRiverRushUI(snap));
  }
  if (riverRush && typeof riverRush.onLeaderboardChange === 'function') {
    riverRush.onLeaderboardChange((meta, rawRes) => {
      refreshRushLeaderboard(rawRes || meta);
    });
  }

  // ---------- 马鞍山云端风景轻透交互条 (#lz-scenic-bar) & 19:30 亮灯仪式浮层 ----------
  const scenicScopeEl = document.createElement('div');
  scenicScopeEl.id = 'lz-scenic-scope';
  scenicScopeEl.hidden = true;
  document.body.appendChild(scenicScopeEl);

  const scenicCeremonyEl = document.createElement('div');
  scenicCeremonyEl.id = 'lz-scenic-ceremony';
  scenicCeremonyEl.hidden = true;
  document.body.appendChild(scenicCeremonyEl);

  const scenicBarEl = document.createElement('div');
  scenicBarEl.id = 'lz-scenic-bar';
  scenicBarEl.hidden = true;
  document.body.appendChild(scenicBarEl);

  scenicBarEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sc-act]');
    if (!btn || !maanshanScenic) return;
    const act = btn.dataset.scAct;
    if (act === 'cable-view') {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    } else if (act === 'exit') {
      maanshanScenic.exitMode?.({ silent: false });
    } else if (act === 'photo-prev') {
      maanshanScenic.cyclePhotoPreset?.(-1);
    } else if (act === 'photo-next') {
      maanshanScenic.cyclePhotoPreset?.(1);
    } else if (act === 'photo-shot') {
      maanshanScenic.capturePostcard?.();
    } else if (act === 'scope-prev') {
      maanshanScenic.focusTelescopeTarget?.(-1, true);
    } else if (act === 'scope-next') {
      maanshanScenic.focusTelescopeTarget?.(1, true);
    } else if (act === 'scope-zoom-in') {
      maanshanScenic.adjustTelescopeZoom?.(1);
    } else if (act === 'scope-zoom-out') {
      maanshanScenic.adjustTelescopeZoom?.(-1);
    }
  });

  let lastScenicBarSig = '';
  let lastScenicCerSig = '';
  let lastScenicCinema = false;
  let lastScenicActive = false;

  function syncScenicUI(skipControlsBar = false) {
    if (!maanshanScenic || typeof maanshanScenic.getHudState !== 'function') {
      if (lastScenicCinema || lastScenicActive) {
        lastScenicCinema = false;
        lastScenicActive = false;
        document.body.classList.remove('lz-scenic-cinema', 'lz-scenic-active');
      }
      if (!scenicBarEl.hidden) scenicBarEl.hidden = true;
      if (!scenicCeremonyEl.hidden) scenicCeremonyEl.hidden = true;
      if (!scenicScopeEl.hidden) scenicScopeEl.hidden = true;
      return;
    }

    const s = maanshanScenic.getHudState();
    const hideAll = !visible || Boolean(player.photo) || isAnyModalOpen();
    const wantCinema = Boolean(!hideAll && s.cinemaMode);
    const wantActive = Boolean(!hideAll && s.mode !== 'none');
    if (lastScenicCinema !== wantCinema) {
      lastScenicCinema = wantCinema;
      document.body.classList.toggle('lz-scenic-cinema', wantCinema);
    }
    if (lastScenicActive !== wantActive) {
      lastScenicActive = wantActive;
      document.body.classList.toggle('lz-scenic-active', wantActive);
    }
    if (!skipControlsBar) renderControlsBar(player.mode);

    // 望远镜取景器暗角
    const wantScope = Boolean(!hideAll && s.mode === 'telescope');
    if (scenicScopeEl.hidden === wantScope) {
      scenicScopeEl.hidden = !wantScope;
    }

    // 19:30 三波段亮灯仪式顶栏
    const lt = s.lighting || {};
    const wantCer = Boolean(!hideAll && lt.active);
    if (!wantCer) {
      if (!scenicCeremonyEl.hidden) {
        scenicCeremonyEl.hidden = true;
        lastScenicCerSig = '';
      }
    } else {
      const wp = Math.round((Number(lt.waveProgress) || 0) * 100);
      const cerSig = `${lt.phase}|${lt.countdownNum}|${wp}|${lt.caption}`;
      if (scenicCeremonyEl.hidden || lastScenicCerSig !== cerSig) {
        lastScenicCerSig = cerSig;
        scenicCeremonyEl.hidden = false;
        if (lt.phase === 'countdown') {
          scenicCeremonyEl.innerHTML = `
            <div class="sc-cer-kicker">BAILI LIUJIANG · 19:30 LIGHTING</div>
            <div class="sc-cer-num">${escapeHtml(String(lt.countdownNum))}</div>
            <div class="sc-cer-caption">${escapeHtml(lt.caption || '百里柳江全城亮灯 · 倒计时')}</div>
          `;
        } else if (lt.phase === 'waves') {
          const p = Number(lt.waveProgress) || 0;
          const w1 = Math.max(0, Math.min(100, Math.round((p / 0.36) * 100)));
          const w2 = Math.max(0, Math.min(100, Math.round(((p - 0.36) / 0.32) * 100)));
          const w3 = Math.max(0, Math.min(100, Math.round(((p - 0.68) / 0.32) * 100)));
          scenicCeremonyEl.innerHTML = `
            <div class="sc-cer-kicker">19:30 百里柳江三波段全城亮灯仪式</div>
            <div class="sc-cer-caption">${escapeHtml(lt.caption || '')}</div>
            <div class="sc-cer-waves">
              <div class="sc-cer-seg${lt.waveStage >= 1 ? ' active' : ''}"><span>九桥金链</span><div class="sc-cer-seg-bar"><div class="sc-cer-seg-fill" style="width:${w1}%"></div></div></div>
              <div class="sc-cer-seg${lt.waveStage >= 2 ? ' active' : ''}"><span>星海泛光</span><div class="sc-cer-seg-bar"><div class="sc-cer-seg-fill" style="width:${w2}%"></div></div></div>
              <div class="sc-cer-seg${lt.waveStage >= 3 ? ' active' : ''}"><span>天际璀璨</span><div class="sc-cer-seg-bar"><div class="sc-cer-seg-fill" style="width:${w3}%"></div></div></div>
            </div>
          `;
        } else {
          scenicCeremonyEl.innerHTML = `
            <div class="sc-cer-kicker">BAILI LIUJIANG · 19:30</div>
            <div class="sc-cer-caption">${escapeHtml(lt.caption || '百里柳江夜色已至')}</div>
          `;
        }
      }
    }

    // 底部 Neo-Brutalist 风景交互条
    // 步行时地名和海拔并入左上角地图信息，快捷键与内容不在屏幕底部叠放。
    const showBar = Boolean(!hideAll && s.mode !== 'none');
    if (!showBar) {
      if (!scenicBarEl.hidden) {
        scenicBarEl.hidden = true;
        lastScenicBarSig = '';
      }
      return;
    }

    let barSig = '';
    let html = '';
    if (s.mode === 'cableway' && s.cableway) {
      const c = s.cableway;
      const viewTxt = c.viewMode === 'drone' ? '轿厢第一人称' : '第三人称全景';
      barSig = `cw|${c.lineId}|${c.pct}|${c.viewMode}|${lt.active ? 1 : 0}`;
      html = `
        <span class="sc-badge">${escapeHtml(c.name)}</span>
        <div class="sc-prog-wrap">
          <div class="sc-prog-bar"><div class="sc-prog-fill" style="width:${c.pct}%"></div></div>
          <span class="sc-pct">${c.pct}%</span>
        </div>
        <div class="sc-actions">
          <button type="button" class="sc-btn" data-sc-act="cable-view"><kbd>V</kbd><span>${viewTxt}</span></button>
        </div>
      `;
    } else if (s.mode === 'elevator' && s.elevator) {
      const el = s.elevator;
      const dirTxt = el.dir === 'up' ? '临崖升空 → 178.6m 云端观景台' : '临崖缓降 → 马鞍山北门广场';
      barSig = `el|${el.dir}|${el.pct}`;
      html = `
        <span class="sc-badge">透明绝壁观光电梯</span>
        <span class="sc-title">${dirTxt}</span>
        <div class="sc-prog-wrap">
          <div class="sc-prog-bar"><div class="sc-prog-fill" style="width:${el.pct}%"></div></div>
          <span class="sc-pct">${el.pct}%</span>
        </div>
      `;
    } else if (s.mode === 'sit' && s.sit) {
      barSig = `sit|${s.sit.label}|${s.tea?.label || ''}|${lt.active ? 1 : 0}`;
      html = `
        <span class="sc-badge">云端赏景</span>
        <span class="sc-title">${escapeHtml(s.sit.label)}</span>
        ${s.tea ? `<span class="sc-badge tea">${escapeHtml(s.tea.label)}</span>` : ''}
        <div class="sc-actions">
          <button type="button" class="sc-btn" data-sc-act="exit"><kbd>W/F</kbd><span>起身</span></button>
        </div>
      `;
    } else if (s.mode === 'photo' && s.photo) {
      const ph = s.photo;
      const name = ph.preset?.name || '爱在柳州';
      barSig = `ph|${ph.index}|${ph.total}|${lt.active ? 1 : 0}`;
      html = `
        <span class="sc-badge">爱在柳州 · 明信片</span>
        <span class="sc-title">${ph.index + 1}/${ph.total} · ${escapeHtml(name)}</span>
        <div class="sc-actions">
          <button type="button" class="sc-btn" data-sc-act="photo-prev"><kbd>Q</kbd><span>上一构图</span></button>
          <button type="button" class="sc-btn" data-sc-act="photo-next"><kbd>E</kbd><span>下一构图</span></button>
          <button type="button" class="sc-btn lime" data-sc-act="photo-shot"><kbd>Enter</kbd><span>定格留影</span></button>
          <button type="button" class="sc-btn" data-sc-act="exit"><kbd>F/Esc</kbd><span>退出</span></button>
        </div>
      `;
    } else if (s.mode === 'telescope' && s.telescope) {
      const ts = s.telescope;
      barSig = `ts|${ts.targetIdx}|${Math.round(ts.fov)}|${lt.active ? 1 : 0}`;
      html = `
        <span class="sc-badge">云端望远镜 · ${Math.round(54 / Math.max(10, ts.fov) * 10) / 10}x</span>
        <span class="sc-title">${ts.targetIdx + 1}/${ts.total} · ${escapeHtml(ts.targetName)}</span>
        <div class="sc-actions">
          <button type="button" class="sc-btn" data-sc-act="scope-prev"><kbd>Q</kbd><span>上一地标</span></button>
          <button type="button" class="sc-btn" data-sc-act="scope-next"><kbd>E</kbd><span>下一地标</span></button>
          <button type="button" class="sc-btn" data-sc-act="scope-zoom-in"><span>放大 +</span></button>
          <button type="button" class="sc-btn" data-sc-act="scope-zoom-out"><span>缩小 -</span></button>
          <button type="button" class="sc-btn" data-sc-act="exit"><kbd>F/Esc</kbd><span>退出</span></button>
        </div>
      `;
    }

    if (scenicBarEl.hidden || lastScenicBarSig !== barSig) {
      lastScenicBarSig = barSig;
      scenicBarEl.hidden = false;
      scenicBarEl.innerHTML = html;
    }
  }

  const unsubMaanshanScenic =
    maanshanScenic && typeof maanshanScenic.onStateChange === 'function'
      ? maanshanScenic.onStateChange(() => syncScenicUI())
      : null;

  window.addEventListener(
    'keydown',
    (e) => {
      if (
        e.code === 'KeyP' &&
        !e.repeat &&
        visible &&
        (!e.target || !/input|textarea|select/i.test(e.target.tagName)) &&
        !player.photo &&
        isRiverRushActivePhase(getRiverRushPhase())
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toast('冲关进行中暂不支持拍照，按 Backspace 或 Esc 菜单可退出');
        return;
      }
      if (e.code === 'Escape') {
        if (schoolModalOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeSchoolModal({ unlockInput: true });
        } else if (rushSetupOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeRushSetupModal({ unlockInput: true });
        } else if (rushResultOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeRushResultModal({ unlockInput: true });
          riverRush?.abortRun?.({ mode: 'stage' });
        } else if (receiptOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeReceiptModal();
        } else if (maanshanScenic?.isActive?.() && ['sit', 'photo', 'telescope'].includes(maanshanScenic.getState?.()?.mode)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          maanshanScenic.exitMode?.({ silent: false });
        } else if (getRiverRushPhase() === 'flyover' && typeof riverRush?.skipFlyover === 'function') {
          e.preventDefault();
          e.stopImmediatePropagation();
          riverRush.skipFlyover();
        }
      }
    },
    hudCaptureOpts
  );

  const unsubMissionReceipt =
    missionManager && typeof missionManager.onReceipt === 'function'
      ? missionManager.onReceipt((r) => showReceiptModal(r))
      : null;

  missionCardEl?.querySelector('[data-mc-cancel]')?.addEventListener('click', () => {
    sfx()?.playUiClick?.();
    missionManager?.cancelMission?.();
  });

  function formatMMSS(sec) {
    const s = Math.max(0, Math.ceil(Number(sec) || 0));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  let lastMissionSig = '';
  let lastMissionHidden = true;
  function syncMissionUI() {
    if (!missionCardEl) return;
    const m = missionManager?.getActiveMission?.() || null;
    if (!m || m.type === 'taxi' || m.type === 'delivery') {
      if (lastMissionSig !== 'none') {
        lastMissionSig = 'none';
        lastMissionHidden = true;
        missionCardEl.hidden = true;
        if (locDotEl) locDotEl.classList.toggle('busy', false);
      }
      return;
    }
    if (lastMissionHidden) {
      lastMissionHidden = false;
      missionCardEl.hidden = false;
    }
    const title = m.title || '滨江漂移挑战';
    const phase = m.phaseLabel || m.phase || '进行中';
    const dest = m.targetName || m.destinationName || '百里柳江滨江大道';
    const dist = Number.isFinite(m.distance) ? Math.round(m.distance) : null;
    const distStr = dist != null
      ? `距终点 ${dist >= 1000 ? `${(dist / 1000).toFixed(1)}km` : `${dist}m`}`
      : '';
    const timerStr = formatMMSS(m.remainingSec ?? m.timeLeft ?? 0);
    const isSurge = Boolean(m.surgeMultiplier > 1.05 || m.surge > 1.05);
    const trait = m.traitLabel || '';

    let barMode = '';
    let barLbl = '';
    let barVal = '';
    let barPct = 0;
    if (m.type === 'drift' || Number.isFinite(m.driftScore)) {
      const score = Math.max(0, Math.round(m.driftScore ?? 0));
      const goal = Math.max(1, Math.round(m.targetScore ?? m.driftTarget ?? 1200));
      barMode = 'drift';
      barLbl = '漂移积分';
      barVal = `${score} / ${goal}`;
      barPct = Math.min(100, Math.round((score / goal) * 100));
    }

    const sig = `${title}|${phase}|${dest}|${distStr}|${timerStr}|${barMode}|${barVal}|${trait}`;
    if (sig === lastMissionSig) return;
    lastMissionSig = sig;

    if (mcTitleEl) mcTitleEl.textContent = title;
    if (mcPhaseEl) {
      mcPhaseEl.textContent = phase;
      mcPhaseEl.classList.toggle('surge', isSurge);
    }
    if (mcDestEl) mcDestEl.textContent = dest;
    if (mcDistEl) mcDistEl.textContent = distStr;
    if (mcTimerEl) mcTimerEl.textContent = timerStr;
    if (mcMeterEl) mcMeterEl.hidden = true;
    if (mcMeterRatingEl) mcMeterRatingEl.hidden = true;
    if (mcTempRowEl) mcTempRowEl.hidden = true;
    if (locDotEl) locDotEl.classList.toggle('busy', true);
    if (mcBarWrapEl) {
      mcBarWrapEl.hidden = !barMode;
      if (barMode) {
        if (mcBarLblEl) mcBarLblEl.textContent = barLbl;
        if (mcBarValEl) mcBarValEl.textContent = barVal;
        if (mcBarFillEl) {
          mcBarFillEl.style.width = `${barPct}%`;
          mcBarFillEl.classList.remove('warn');
        }
      }
    }
    if (mcTraitEl) {
      mcTraitEl.hidden = !trait;
      if (trait) mcTraitEl.textContent = trait;
    }
  }
  if (missionManager && typeof missionManager.onChange === 'function') {
    missionManager.onChange(() => {
      syncMissionUI();
      syncProgressUI();
    });
  }
  syncMissionUI();

  function update(dt) {
    syncMissionUI();
    if (!visible) return;
    gameMin += dt;
    miniPulse += dt;

    const wantCrossHidden =
      player.view !== 'first' ||
      player.photo ||
      Boolean(fishing?.isActive?.()) ||
      Boolean(streetGames?.isActive?.()) ||
      Boolean(isBasketballActive?.()) ||
      Boolean(isTelescopeActive?.()) ||
      Boolean(isAquariumViewing?.());
    if (domCache.crossHidden !== wantCrossHidden) {
      domCache.crossHidden = wantCrossHidden;
      cross.hidden = wantCrossHidden;
    }

    // 累计漫游里程
    const dx = player.position.x - lastPosX;
    const dz = player.position.z - lastPosZ;
    const stepD = Math.hypot(dx, dz);
    if (stepD < 15) exploredMeters += stepD;
    lastPosX = player.position.x;
    lastPosZ = player.position.z;

    // 24h 实时时钟 & 天气联动（优先读取 worldClock）
    if (worldClock && typeof worldClock.getFormattedTime === 'function') {
      const nextClock = worldClock.getFormattedTime();
      const phaseLbl = worldClock.getPhaseLabel ? worldClock.getPhaseLabel() : TOD_LABEL[getTimeOfDay()] || '晴昼';
      const weatherObj = worldClock.getWeather ? worldClock.getWeather() : null;
      const weatherShort = weatherObj?.label || '晴';
      const nextClockLabel = weatherShort || phaseLbl || '晴';
      if (domCache.clockText !== nextClock) {
        domCache.clockText = nextClock;
        if (clockEl) clockEl.textContent = nextClock;
        const hrs = typeof worldClock.getTimeHours === 'function' ? worldClock.getTimeHours() : 10;
        updateAnalogClock(hrs * 60);
      }
      if (clockLblEl && domCache.clockLabel !== nextClockLabel) {
        domCache.clockLabel = nextClockLabel;
        clockLblEl.textContent = nextClockLabel;
      }
    } else {
      const nextClock = fmtClock(gameMin);
      if (domCache.clockText !== nextClock) {
        domCache.clockText = nextClock;
        if (clockEl) clockEl.textContent = nextClock;
        updateAnalogClock(gameMin);
      }
    }

    // 室内外 F 键互动悬浮胶囊 + 增益微胶囊（节流至 10Hz，交互权限或室内外状态跳变时立即刷新）
    const canShowInteract =
      !hidden &&
      visible &&
      !player.isInputLocked &&
      !player.photo &&
      !isAnyModalOpen() &&
      !fishing?.isActive?.() &&
      !fishing?.isTicketModalOpen?.() &&
      !fishing?.isCodexOpen?.() &&
      !streetGames?.isActive?.() &&
      !isBasketballActive?.() &&
      !isTelescopeActive?.() &&
      !isAquariumViewing?.();
    const isIndoorsNow = Boolean(indoorManager?.isIndoors?.());
    interactCheckTimer -= dt;
    if (
      interactCheckTimer <= 0 ||
      canShowInteract !== lastCanShowInteract ||
      isIndoorsNow !== lastIndoorsForInteract
    ) {
      interactCheckTimer = INTERACT_CHECK_INTERVAL;
      lastCanShowInteract = canShowInteract;
      lastIndoorsForInteract = isIndoorsNow;

      // Reuse the F/touch decision. Looking down at a chair in front of
      // an indoor interaction must change the visible prompt and click together.
      const resolved = canShowInteract ? getExtraInteractPrompt?.() || null : null;
      const nearby = !getExtraInteractPrompt && canShowInteract
        ? indoorManager?.getNearbyPrompt?.(player.position) || null
        : resolved?.handledByIndoor ? resolved : null;
      const extraPrompt = nearby ? null : resolved;
      const nearbyNpc =
        !nearby && !extraPrompt && canShowInteract && !isIndoorsNow && player.mode === 'foot'
          ? npcSystem?.getNearbyNpc?.(player.position, 4.2) || null
          : null;
      activePromptNpc = nearbyNpc;
      const nextInteractKey = nearby
        ? `indoor|${nearby.key || 'F'}|${nearby.label || ''}`
        : extraPrompt
          ? `extra|${extraPrompt.key || 'F'}|${extraPrompt.label || ''}|${extraPrompt.ready === false ? 'wait' : 'ok'}`
          : nearbyNpc
            ? `npc|${nearbyNpc.id}|${nearbyNpc.name}|${nearbyNpc.isSnackVendor ? 1 : 0}|${nearbyNpc.interactHint || ''}`
            : '';
      if (domCache.interactKey !== nextInteractKey) {
        domCache.interactKey = nextInteractKey;
        // 首次从公寓出来时，窄窗口会把九号放在人物右侧。回家按钮靠边，完整门牌保留在提示里。
        const atLobby = nearby?.id === 'apt-lobby-enter';
        promptStackEl.classList.toggle('apartment-entry', atLobby);
        promptStackEl.classList.toggle('ferry-terminal', extraPrompt?.id === 'luobozhou-ferry');
        interactPromptEl.title = atLobby ? nearby.label : '';
        interactPromptEl.classList.toggle('merchant', Boolean(extraPrompt?.merchantId));
        interactPromptEl.classList.toggle('stall-action', extraPrompt?.id === 'stall');
        interactPromptEl.classList.toggle('touch-button-only', Boolean(
          extraPrompt?.touchButtonOnly || nearby?.id === 'apt-door-exit' || atLobby
        ));
        if (nearby) {
          interactPromptEl.classList.remove('waiting');
          const label = atLobby ? '回家' : nearby.label || '互动';
          interactPromptEl.innerHTML = `<kbd>${escapeHtml(nearby.key || 'F')}</kbd><span>${escapeHtml(label)}</span>`;
          interactPromptEl.hidden = false;
        } else if (extraPrompt) {
          interactPromptEl.classList.toggle('waiting', extraPrompt.ready === false);
          interactPromptEl.innerHTML = `<kbd>${escapeHtml(extraPrompt.key || 'F')}</kbd><span>${escapeHtml(extraPrompt.label || '互动')}</span>`;
          interactPromptEl.hidden = false;
        } else if (nearbyNpc) {
          interactPromptEl.classList.remove('waiting');
          let labelHtml = `${escapeHtml(nearbyNpc.interactHint || '打招呼')} · ${escapeHtml(nearbyNpc.name)}`;
          if (nearbyNpc.isSnackVendor) {
            labelHtml = `顺手嗦口热粉 · ${escapeHtml(nearbyNpc.name)}`;
          }
          interactPromptEl.innerHTML = `<kbd>F</kbd><span>${labelHtml}</span>`;
          interactPromptEl.hidden = false;
        } else {
          interactPromptEl.classList.remove('waiting');
          interactPromptEl.hidden = true;
        }
      }

      // 独立 [Q] 键摆摊手动上餐胶囊（自动排在 [F] 胶囊上方，与钓鱼/申请上车/NPC 对话 100% 物理隔离）
      const stallServePrompt = canShowInteract ? getStallServePrompt?.() || null : null;
      const nextStallPromptKey = stallServePrompt
        ? `${stallServePrompt.key || 'Q'}|${stallServePrompt.label || ''}|${stallServePrompt.ready === false ? 'wait' : 'ok'}`
        : '';
      if (domCache.stallPromptKey !== nextStallPromptKey) {
        domCache.stallPromptKey = nextStallPromptKey;
        if (stallServePrompt) {
          stallPromptEl.classList.toggle('waiting', stallServePrompt.ready === false);
          stallPromptEl.innerHTML = `<kbd>${escapeHtml(stallServePrompt.key || 'Q')}</kbd><span>${escapeHtml(stallServePrompt.label || '现做上餐')}</span>`;
          stallPromptEl.hidden = false;
        } else {
          stallPromptEl.classList.remove('waiting');
          stallPromptEl.hidden = true;
        }
      }

      // 独立 [J] 键伴行萌宠互动胶囊（自动排在 [F] 胶囊下方 10px，绝不与 [F] 抢键或重叠！）
      const petPrompt = canShowInteract ? getSecondaryPetPrompt?.() || null : null;
      const nextPetKey = petPrompt ? `${petPrompt.key || 'J'}|${petPrompt.label || ''}` : '';
      if (domCache.petPromptKey !== nextPetKey) {
        domCache.petPromptKey = nextPetKey;
        if (petPrompt) {
          petPromptEl.innerHTML = `<kbd>${escapeHtml(petPrompt.key || 'J')}</kbd><span>${escapeHtml(petPrompt.label || '抚摸萌宠')}</span>`;
          petPromptEl.hidden = false;
        } else {
          petPromptEl.hidden = true;
        }
      }

      // 右上角「摆摊营业中」实时创收与备货/吆喝/升级控制状态徽标
      if (stallBadgeEl) {
        const st = stallBusiness?.getState?.() || null;
        const showStall = Boolean(st && st.open && !isIndoorsNow);
        const stallMult = showStall ? Number(st.mult || 1) : 1;
        const stallRate = showStall ? Math.max(0, Math.round(Number(st.ratePerMin) || 0)) : 0;
        const stallLabel = showStall ? String(st.stallLabel || '街头创业摊') : '';
        const stallDist = showStall ? String(st.districtName || '柳州街头') : '';
        const stallEarned = showStall ? Math.max(0, Math.round(Number(st.roundEarned ?? st.totalEarnedSession) || 0)) : 0;
        const stallLv = showStall ? Math.max(1, Math.min(5, Math.floor(Number(st.stallLevel ?? st.level) || 1))) : 1;
        const stockPct = showStall
          ? Number.isFinite(Number(st.stockPct))
            ? Math.max(0, Math.min(100, Math.round(Number(st.stockPct))))
            : Number.isFinite(Number(st.stockRemaining)) && Number(st.stockCapacity) > 0
              ? Math.max(0, Math.min(100, Math.round((Number(st.stockRemaining) / Number(st.stockCapacity)) * 100)))
              : 100
          : 100;
        const soldOut = Boolean(showStall && (st.soldOut || stockPct <= 0));
        const boomSec = showStall
          ? Math.max(0, Math.ceil(Number(st.rushBoostSec ?? st.shoutBoostSec ?? st.boomSec) || 0))
          : 0;
        const shoutCd = showStall ? Math.max(0, Math.ceil(Number(st.shoutCooldownSec) || 0)) : 0;
        const restockCost = showStall
          ? Math.max(0, Math.round(Number(st.restockFee ?? st.restockCost) || 0))
          : 0;
        const activeOrder = showStall && st.activeOrder ? st.activeOrder : null;
        const orderSig = activeOrder
          ? `${activeOrder.dishName || ''}|${Math.round(Number(activeOrder.tipCoins) || 0)}|${Math.ceil(Number(activeOrder.expiresInSec) || 0)}`
          : '';
        const nextStallSig = showStall
          ? `1|${stallLabel}|${st.borrowed ? 1 : 0}|${stallLv}|${stallMult.toFixed(1)}|${stallRate}|${stallDist}|${stallEarned}|${stockPct}|${soldOut ? 1 : 0}|${boomSec}|${shoutCd}|${restockCost}|${orderSig}`
          : '0';
        if (domCache.stallSig !== nextStallSig) {
          domCache.stallSig = nextStallSig;
          stallBadgeEl.hidden = !showStall;
          if (showStall) {
            if (stbNameEl) stbNameEl.textContent = stallLabel;
            if (stbLvEl) stbLvEl.textContent = st.borrowed ? '帮摊' : `Lv.${stallLv}`;
            if (stbDotEl) stbDotEl.classList.toggle('soldout', soldOut);
            if (stbTagEl) {
              stbTagEl.classList.toggle('soldout', soldOut);
              stbTagEl.classList.toggle('boom', !soldOut && boomSec > 0);
              stbTagEl.textContent = soldOut ? '已售罄待补货' : boomSec > 0 ? `爆单×2 ${boomSec}s` : '摆摊营业中';
            }
            if (stbMultEl) {
              stbMultEl.textContent = `×${stallMult.toFixed(1)}`;
              stbMultEl.classList.toggle('hot', stallMult >= 1.9 || boomSec > 0);
            }
            if (stbRateEl) stbRateEl.textContent = soldOut ? '暂停' : `¥${stallRate}/分`;
            if (stbStockEl) {
              stbStockEl.classList.toggle('empty', soldOut || stockPct <= 20);
              stbStockEl.textContent = soldOut ? '库存 0%' : `备货 ${stockPct}%`;
            }
            if (stbServeBtn) {
              stbServeBtn.hidden = !activeOrder || soldOut;
              if (activeOrder && !soldOut) {
                const rem = Math.max(1, Math.ceil(Number(activeOrder.expiresInSec) || 0));
                const tip = Math.max(0, Math.round(Number(activeOrder.tipCoins) || 0));
                stbServeBtn.textContent = `出餐 [Q] +¥${tip} (${rem}s)`;
                stbServeBtn.title = `${activeOrder.customerName || '顾客'}点了「${activeOrder.dishName || '招牌菜'}」· 点击或按 Q 立即出餐`;
              }
            }
            if (stbShoutBtn) {
              stbShoutBtn.hidden = soldOut;
              stbShoutBtn.textContent = boomSec > 0 ? `爆单 ${boomSec}s` : shoutCd > 0 ? `吆喝 ${shoutCd}s` : '吆喝爆单';
            }
            if (stbRestockBtn) {
              stbRestockBtn.hidden = !soldOut && stockPct > 35;
              stbRestockBtn.textContent = restockCost > 0 ? `补货 ¥${restockCost}` : '一键补货';
            }
            if (stbUpgradeBtn) {
              stbUpgradeBtn.hidden = Boolean(st.borrowed) || stallLv >= 5;
              stbUpgradeBtn.textContent = `升级 Lv.${stallLv + 1}`;
            }
            stallBadgeEl.title = `${stallLabel} Lv.${stallLv} · ${stallDist}（本轮已赚 ¥${stallEarned} · 备货 ${stockPct}%）`;
          }
        }
      }

      // 左上角「柳州生活指南」收起时的极简复开微胶囊
      if (guideReopenPillEl) {
        const showGuidePill = Boolean(
          canShowInteract &&
            day1Director &&
            day1Director.isDismissed?.() &&
            !maanshanScenic?.isActive?.() &&
            (riverRush?.getState?.()?.phase || 'idle') === 'idle'
        );
        if (domCache.guideReopenShow !== showGuidePill) {
          domCache.guideReopenShow = showGuidePill;
          guideReopenPillEl.hidden = !showGuidePill;
        }
      }

      // 右上角极简增益微胶囊（有激活增益才展示）
      if (buffRowEl) {
        const b = streetProps?.getActiveBuffs?.() || null;
        const spdS = b && b.speedBoostSec > 0 ? Math.ceil(b.speedBoostSec) : 0;
        const luckS = b && b.luckBoostSec > 0 ? Math.ceil(b.luckBoostSec) : 0;
        const teaS = b && b.teaBuffSec > 0 ? Math.ceil(b.teaBuffSec) : 0;
        const shN = b && b.repairShields > 0 ? Math.floor(b.repairShields) : 0;
        const spkS = b && b.sparklerSec > 0 ? Math.ceil(b.sparklerSec) : 0;
        const extra = typeof extraBuffsProvider === 'function' ? extraBuffsProvider() || [] : [];
        const extraKey = Array.isArray(extra) ? extra.map((it) => `${it.label}:${it.sec || 0}`).join(',') : '';
        const nextBuffKey = `${spdS}|${luckS}|${teaS}|${shN}|${spkS}|${extraKey}`;
        if (domCache.buffKey !== nextBuffKey) {
          domCache.buffKey = nextBuffKey;
          const pills = [];
          if (spdS > 0) pills.push(`<span class="neo-buff-pill boost"><i class="neo-buff-dot"></i>元气加速 ${spdS}s</span>`);
          if (luckS > 0) pills.push(`<span class="neo-buff-pill shield"><i class="neo-buff-dot"></i>幸运护符 ${luckS}s</span>`);
          else if (shN > 0) pills.push(`<span class="neo-buff-pill shield"><i class="neo-buff-dot"></i>幸运护符 ×${shN}</span>`);
          if (teaS > 0) pills.push(`<span class="neo-buff-pill shield"><i class="neo-buff-dot"></i>江畔露营茶 ${teaS}s</span>`);
          if (spkS > 0) pills.push(`<span class="neo-buff-pill sparkler"><i class="neo-buff-dot"></i>仙女棒 ${spkS}s</span>`);
          if (Array.isArray(extra)) {
            for (let ei = 0; ei < extra.length; ei++) {
              const ex = extra[ei];
              if (!ex || !ex.label) continue;
              const cls = ex.cls || 'boost';
              const secTxt = Number(ex.sec) > 0 ? ` ${Math.ceil(Number(ex.sec))}s` : '';
              pills.push(`<span class="neo-buff-pill ${cls}"><i class="neo-buff-dot"></i>${escapeHtml(ex.label)}${secTxt}</span>`);
            }
          }
          if (pills.length) {
            buffRowEl.innerHTML = pills.join('');
            buffRowEl.hidden = false;
          } else {
            buffRowEl.hidden = true;
          }
        }
      }
    }

    const curIndoorZone = isIndoorsNow ? indoorManager?.getCurrentZone?.() || null : null;
    const isIndoors = isIndoorsNow;
    const showIndoorBadgeFlag = Boolean(isIndoors && curIndoorZone?.showIndoorBadge !== false);
    const isFpvLockedZone = Boolean(isIndoors && curIndoorZone?.forceFirstPerson !== false);
    const hideIndoorBadge = !showIndoorBadgeFlag || Boolean(isAquariumViewing?.());
    const indoorZoneName = isIndoors ? curIndoorZone?.name || primaryHomeDef?.name || '柳江湾景公寓 1802 室' : '';
    const nextIndoorKey = isIndoors
      ? `1|${hideIndoorBadge ? 1 : 0}|${isFpvLockedZone ? 1 : 0}|${indoorZoneName}`
      : '0';
    if (domCache.indoorKey !== nextIndoorKey) {
      domCache.indoorKey = nextIndoorKey;
      locTimer = 0;
      scheduleTopPillLayout();
      if (toolViewBtn) {
        toolViewBtn.classList.toggle('locked', isFpvLockedZone);
        toolViewBtn.title = isFpvLockedZone ? '室内已锁定第一人称视角' : '切换第一/第三人称视角 (V)';
      }
    }

    const riding = player.mode === 'ride';
    const driving = player.mode === 'drive';
    const inVehicle = riding || driving;
    const vi = player.vehicleInfo || null;
    const rawSb = Number(player.speedBlur ?? vi?.speedBlur ?? 0);
    const sb = Number.isFinite(rawSb) ? Math.max(0, Math.min(1, rawSb)) : 0;
    const isBoosting = Boolean(player.isBoosting);

    updateSpeedFx(dt, sb, isBoosting, inVehicle);

    const prevCtrlMode = lastCtrlMode;
    renderControlsBar(player.mode);
    const ctrlRebuilt = prevCtrlMode !== lastCtrlMode;

    if (domCache.inVehicle !== inVehicle) {
      domCache.inVehicle = inVehicle;
      promptEl.classList.toggle('riding', inVehicle);
      speedoEl.classList.toggle('show', inVehicle);
    }
    if (domCache.driving !== driving) {
      domCache.driving = driving;
      speedoEl.classList.toggle('mode-drive', driving);
    }
    const wantBoosting = inVehicle && (isBoosting || sb >= 0.55);
    if (domCache.boosting !== wantBoosting) {
      domCache.boosting = wantBoosting;
      speedoEl.classList.toggle('boosting', wantBoosting);
    }

    let lightsOn = false;
    let hazardsOn = false;
    if (inVehicle) {
      const kmh = Number.isFinite(vi?.speedKmh) ? Math.round(vi.speedKmh) : Math.round(player.speed * 3.6);
      const kmhStr = String(kmh);
      if (domCache.kmh !== kmhStr) {
        domCache.kmh = kmhStr;
        speedValEl.textContent = kmhStr;
      }

      let nextBarW;
      let nextBoost;
      let nextVehName;
      let nextBoostTag;
      let nextRpmHidden;
      if (driving) {
        const rpm = Number.isFinite(vi?.rpmRatio) ? Math.max(0, Math.min(1, vi.rpmRatio)) : Math.min(1, kmh / 140);
        nextBarW = `${Math.round(rpm * 100)}%`;
        nextBoost = rpm >= 0.82 || kmh >= 95;
        nextVehName = (vi && vi.name ? vi.name : 'TRUENO AE86').toUpperCase();
        nextBoostTag = 'REDLINE';
        nextRpmHidden = false;
      } else {
        nextBarW = `${Math.min(100, Math.round((kmh / 50) * 100))}%`;
        nextBoost = kmh >= 39;
        nextVehName = (vi?.name || '骑行').toUpperCase();
        nextBoostTag = 'BOOST';
        nextRpmHidden = true;
      }
      if (domCache.barWidth !== nextBarW) {
        domCache.barWidth = nextBarW;
        speedBarEl.style.width = nextBarW;
      }
      const nosPct = Number.isFinite(vi?.nitrous) ? Math.max(0, Math.min(100, Math.round(vi.nitrous))) : 100;
      const nosActive = Boolean(vi?.nitrousActive);
      const nosKey = `${nosPct}|${nosActive ? 1 : 0}`;
      if (domCache.nosKey !== nosKey) {
        domCache.nosKey = nosKey;
        if (spdNosBarEl) spdNosBarEl.style.width = `${nosPct}%`;
        if (spdNosValEl) spdNosValEl.textContent = `${nosPct}%`;
        speedoEl.classList.toggle('nos-active', nosActive);
      }
      if (driftChipEl) {
        const amNow = missionManager?.getActiveMission?.();
        const showDriftCta = Boolean(driving && !amNow && !isIndoorsNow);
        if (domCache.showDriftCta !== showDriftCta) {
          domCache.showDriftCta = showDriftCta;
          driftChipEl.hidden = !showDriftCta;
        }
      }
      const wantSpdBoost = nextBoost || isBoosting;
      if (domCache.boost !== wantSpdBoost) {
        domCache.boost = wantSpdBoost;
        speedoEl.classList.toggle('boost', wantSpdBoost);
      }
      if (domCache.vehName !== nextVehName) {
        domCache.vehName = nextVehName;
        if (vehNameEl) vehNameEl.textContent = nextVehName;
      }
      if (domCache.boostTag !== nextBoostTag) {
        domCache.boostTag = nextBoostTag;
        if (boostTagEl) boostTagEl.textContent = nextBoostTag;
      }
      if (domCache.rpmHidden !== nextRpmHidden) {
        domCache.rpmHidden = nextRpmHidden;
        if (rpmTagEl) rpmTagEl.hidden = nextRpmHidden;
      }
      if (spdStatusEl) {
        const am = missionManager?.getActiveMission?.();
        const isDrift = Boolean(driving && am && am.type === 'drift');
        const nextStTxt = !driving ? '骑行中' : isDrift ? '漂移赛' : '驾驶中';
        if (domCache.spdStatusTxt !== nextStTxt) {
          domCache.spdStatusTxt = nextStTxt;
          spdStatusEl.textContent = nextStTxt;
        }
        if (domCache.spdStatusDrift !== isDrift) {
          domCache.spdStatusDrift = isDrift;
          spdStatusEl.classList.toggle('occupied', isDrift);
        }
        const isRideMode = !driving;
        if (domCache.spdStatusRide !== isRideMode) {
          domCache.spdStatusRide = isRideMode;
          spdStatusEl.classList.toggle('ride', isRideMode);
        }
      }

      lightsOn = Boolean(vi?.headlightsOn ?? (driving ? player.carState?.headlightsOn : player.bikeState?.headlightsOn));
      if (domCache.lightsOn !== lightsOn) {
        domCache.lightsOn = lightsOn;
        if (lampChipEl) lampChipEl.classList.toggle('on', lightsOn);
        if (lampLblEl) lampLblEl.textContent = lightsOn ? 'L 车灯 ON' : 'L 车灯';
      }

      hazardsOn = Boolean(vi?.hazardsOn ?? (driving ? player.carState?.hazardsOn : player.bikeState?.hazardsOn));
      if (domCache.hazardsOn !== hazardsOn) {
        domCache.hazardsOn = hazardsOn;
        if (hazardChipEl) hazardChipEl.classList.toggle('on', hazardsOn);
        if (hazardLblEl) hazardLblEl.textContent = hazardsOn ? 'X 双闪 ON' : 'X 双闪';
      }

      const maxSeats = vi?.maxSeats ?? (driving ? 4 : 2);
      const occ = vi?.occupantCount ?? 1;
      const seatName = vi?.seatName || (driving ? '驾驶位' : '骑手');
      const seatStr = `${occ}/${maxSeats} 座 · ${seatName}`;
      if (domCache.seatText !== seatStr) {
        domCache.seatText = seatStr;
        if (seatLblEl) seatLblEl.textContent = seatStr;
      }
    }

    const isPassenger = Boolean(vi && vi.seatIndex > 0);
    let nextStatusHtml;
    if (driving) {
      const vehTitle = vi && vi.name ? vi.name : 'TRUENO AE86';
      nextStatusHtml = `FREE EXPLORATION / <em>${escapeHtml(vehTitle)} · ${isPassenger ? '乘车中' : '驾驶中'}</em>`;
    } else if (riding) {
      nextStatusHtml = `FREE EXPLORATION / <em>${escapeHtml(vi?.name || '骑行')} · ${isPassenger ? '乘车中' : '骑行中'}</em>`;
    } else if (player.crouching) {
      nextStatusHtml = 'STEALTH MODE / <em>蹲伏潜行</em>';
    } else if (player.emote) {
      nextStatusHtml = `EMOTE / <em>${escapeHtml(player.emote.def.name)}</em>`;
    } else {
      nextStatusHtml = 'FREE EXPLORATION / <em>自由漫游</em>';
    }
    if (domCache.statusHtml !== nextStatusHtml) {
      domCache.statusHtml = nextStatusHtml;
      if (statusTagEl) statusTagEl.innerHTML = nextStatusHtml;
    }

    const isFirstView = player.view === 'first';
    if (ctrlRebuilt || domCache.viewFirst !== isFirstView) {
      domCache.viewFirst = isFirstView;
      for (let i = 0; i < cachedAllViewBtns.length; i++) cachedAllViewBtns[i].classList.toggle('on', isFirstView);
    }
    const isCrouching = Boolean(player.crouching);
    if (ctrlRebuilt || domCache.crouching !== isCrouching) {
      domCache.crouching = isCrouching;
      for (let i = 0; i < cachedAllCrouchBtns.length; i++) cachedAllCrouchBtns[i].classList.toggle('on', isCrouching);
    }
    const wantCtrlLights = inVehicle && lightsOn;
    if (ctrlRebuilt || domCache.ctrlLights !== wantCtrlLights) {
      domCache.ctrlLights = wantCtrlLights;
      for (let i = 0; i < cachedCtrlHeadlightBtns.length; i++) cachedCtrlHeadlightBtns[i].classList.toggle('on', wantCtrlLights);
    }
    const wantCtrlHazards = inVehicle && hazardsOn;
    if (ctrlRebuilt || domCache.ctrlHazards !== wantCtrlHazards) {
      domCache.ctrlHazards = wantCtrlHazards;
      for (let i = 0; i < cachedCtrlHazardBtns.length; i++) cachedCtrlHazardBtns[i].classList.toggle('hazard-on', wantCtrlHazards);
    }
    const wantCtrlBoost = inVehicle && isBoosting;
    if (ctrlRebuilt || domCache.ctrlBoost !== wantCtrlBoost) {
      domCache.ctrlBoost = wantCtrlBoost;
      for (let i = 0; i < cachedCtrlBoostBtns.length; i++) cachedCtrlBoostBtns[i].classList.toggle('on', wantCtrlBoost);
    }

    locTimer -= dt;
    if (locTimer <= 0) {
      locTimer = 0.35;
      const p = getEffectiveMapPos();
      const schoolSt = schoolsRef?.getState?.() || null;
      let areaName = '风情港';
      let primaryLoc = '柳州';
      let road = '';
      if (isIndoors && !hideIndoorBadge) {
        const tight = isTouchHudActive() && window.innerWidth <= 626;
        primaryLoc = tight ? indoorZoneName.replace(/^柳江湾景公寓\s*1802\s*室/, '湾景 1802 室') : indoorZoneName;
        areaName = isFpvLockedZone && !tight ? '室内 · 第一人称' : '室内';
      } else if (schoolSt?.inSchoolInterior && schoolSt.activeSchoolName) {
        primaryLoc = schoolSt.activeSchoolName;
        areaName = `${schoolSt.activeSchoolDistrict || '柳州校园'} · 教学楼室内`;
      } else if (inLiudong(p.x,p.z)){
        primaryLoc=liudongPlace(p.x,p.z);
        areaName='柳东新区 · 缩景';
      } else if (maanshanScenic?.isOnMaanshanSummit?.(p)) {
        primaryLoc = p.z>1451 && p.x>-259 ? '凌云阁' : p.x>-266 && p.x<-249 && p.z<1438 ? '云顶茶寮' : '马鞍山顶';
        areaName = p.y.toFixed(1)+' m';
      } else if (schoolSt?.onRooftopSchoolId && schoolSt.onRooftopSchoolName) {
        primaryLoc = schoolSt.onRooftopSchoolName;
        areaName = `${schoolSt.onRooftopSchoolDistrict || '柳州校园'} · 教学楼天台`;
      } else {
        road = roadIndex().at(p.x, p.z);
        let area = null;
        try {
          area = collision && collision.getLocationInfo ? collision.getLocationInfo(p.x, p.z) : null;
        } catch (err) {
          area = null;
        }
        const place=isIndoors?null:outingAt(p.x,p.z,p.y);
        areaName = place?.name || area?.areaName || cityAreaAt(p.x, p.z);
        primaryLoc = place?.spot || (onLuobozhou(p.x,p.z) ? islandSpot(p) : road) || areaName || '柳州';
      }
      // 区域和道路同名时，第二行给出城市，不重复展示公寓全称。
      const region = primaryLoc === areaName ? '柳州' : areaName;
      primaryLoc = primaryLoc.replace(/（玩家专属[^）]*）$/, '');
      const nextRegion = `柳州 · ${region}`;
      const nextXy = `${road && areaName ? areaName + ' · ' : ''}X ${Math.round(p.x)} · Z ${Math.round(p.z)}`;
      const nextDist = (exploredMeters / 1000).toFixed(2);
      const nextLv = `LV.${stats.level}`;
      const isInf = Boolean(progressStore?.isInfiniteCoins?.());
      const nextMoney = isInf ? '¥∞' : `¥${stats.money}`;

      if (domCache.region !== nextRegion) {
        domCache.region = nextRegion;
        if (regionEl) regionEl.textContent = region;
      }
      if (domCache.loc !== primaryLoc) {
        domCache.loc = primaryLoc;
        if (locEl) locEl.textContent = primaryLoc;
      }
      if (domCache.xy !== nextXy) {
        domCache.xy = nextXy;
        if (xyEl) xyEl.textContent = nextXy;
      }
      if (domCache.dist !== nextDist) {
        domCache.dist = nextDist;
        if (distEl) distEl.textContent = nextDist;
      }
      if (domCache.lv !== nextLv) {
        domCache.lv = nextLv;
        if (lvEl) lvEl.textContent = nextLv;
      }
      if (domCache.money !== nextMoney) {
        domCache.money = nextMoney;
        if (moneyEl) moneyEl.textContent = nextMoney;
      }

      // 顶部「此刻全城热点」胶囊条（室内/云轨/全校广播/赛事/模态弹窗时自动隐藏，绝不重叠）
      if (hotspotPillEl) {
        const pulse = cityPulse?.getCurrentPulse?.() || null;
        const rushRunning = Boolean(riverRush?.getState?.()?.phase && riverRush.getState().phase !== 'idle');
        const scenicOn = Boolean(maanshanScenic?.isActive?.());
        const mrVisible = Boolean(monorailBarEl && !monorailBarEl.hidden);
        const paVisible = Boolean(paBannerEl && !paBannerEl.hidden);
        const showHs = Boolean(
          pulse &&
          !isIndoors &&
          !rushRunning &&
          !scenicOn &&
          !mrVisible &&
          !paVisible &&
          !hidden &&
          visible &&
          !player.photo &&
          !isAnyModalOpen()
        );
        const hsArea = showHs ? String(pulse.area || pulse.name || '风情港') : '';
        const hsBonus = showHs ? String(pulse.bonusLabel || pulse.badge || '人气飙升') : '';
        const hsTime = showHs ? String(pulse.countdownText || '15:00') : '';
        const nextHsSig = showHs ? `1|${pulse.id || ''}|${hsArea}|${hsBonus}|${hsTime}` : '0';
        if (domCache.hotspotSig !== nextHsSig) {
          domCache.hotspotSig = nextHsSig;
          hotspotPillEl.hidden = !showHs;
          if (showHs) {
            if (hsAreaEl) hsAreaEl.textContent = hsArea;
            if (hsBonusEl) hsBonusEl.textContent = hsBonus;
            if (hsTimeEl) hsTimeEl.textContent = hsTime;
            hotspotPillEl.title = `此刻全城热点：${pulse.name || hsArea} · ${hsBonus} · 点击一键 GPS + 3D 光柱导航`;
          }
          scheduleTopPillLayout();
        }
      }

      if (perfManager && typeof perfManager.getTelemetry === 'function') {
        const tele = perfManager.getTelemetry();
        if (fpsEl && tele && Number.isFinite(tele.fps)) {
          const nextFps = `${Math.round(tele.fps)} FPS`;
          if (domCache.fps !== nextFps) {
            domCache.fps = nextFps;
            fpsEl.textContent = nextFps;
          }
        }
      }

      if (waypoint) {
        if (levelChanged(waypoint, player.position, maanshanScenic)) {
          waypoint = nextLevel(waypoint, player.position, maanshanScenic);
          syncWaypointToRoadNav(waypoint);
          miniDirty = true;
        }
        if (domCache.wpHidden !== false) {
          domCache.wpHidden = false;
          wpEl.hidden = false;
        }
        const markerOnly = Boolean(roadNav?.isMarkerOnly?.(waypoint));
        if (waypoint.waitingForRoad && !markerOnly) {
          waypoint.walkMeters = entranceWalkMeters(waypoint, roadNav?.getActiveRoute?.());
          waypoint.waitingForRoad = false;
        }
        const nextWpText = waypointCaption(waypoint, p, markerOnly);
        if (domCache.wpText !== nextWpText) {
          domCache.wpText = nextWpText;
          wpTextEl.textContent = nextWpText;
        }
      } else if (domCache.wpHidden !== true) {
        domCache.wpHidden = true;
        wpEl.hidden = true;
      }
    }

    const curRushPhase = getRiverRushPhase();
    if (isRiverRushActivePhase(curRushPhase) || curRushPhase !== lastRushPhase) {
      lastRushIdleSyncTimer = 0;
      syncRiverRushUI();
    } else {
      lastRushIdleSyncTimer -= dt;
      if (lastRushIdleSyncTimer <= 0) {
        lastRushIdleSyncTimer = 0.12;
        syncRiverRushUI();
      }
    }
    syncScenicUI(true);
    syncMonorailUI(dt);

    if (!mapOv.hidden) {
      if (panAnim) {
        panAnim.elapsed += Math.min(dt, 0.05);
        const t = Math.min(1, panAnim.elapsed / panAnim.duration);
        const ease = 1 - (1 - t) * (1 - t) * (1 - t);
        view.cx = panAnim.fromCx + (panAnim.toCx - panAnim.fromCx) * ease;
        view.cz = panAnim.fromCz + (panAnim.toCz - panAnim.fromCz) * ease;
        view.scale = panAnim.fromScale + (panAnim.toScale - panAnim.fromScale) * ease;
        if (t >= 1) panAnim = null;
        drawBigMap();
      } else {
        const mpNow = getEffectiveMapPos();
        const yawNow = faceYaw();
        const movedOnMap =
          Math.abs(mpNow.x - lastBigMapPlayerX) > 0.25 ||
          Math.abs(mpNow.z - lastBigMapPlayerZ) > 0.25 ||
          Math.abs(yawNow - lastBigMapPlayerYaw) > 0.03;
        const hasLiveMapAnim = Boolean(waypoint || roadNav?.getActiveRoute?.() || monorailRef?.getTrainMapPositions?.()?.length);
        if (bigMapDirty || movedOnMap) {
          bigMapRedrawTimer = 0.25;
          drawBigMap();
        } else if (hasLiveMapAnim) {
          bigMapRedrawTimer -= dt;
          if (bigMapRedrawTimer <= 0) {
            bigMapRedrawTimer = 0.25;
            drawBigMap();
          }
        }
      }
      bigMapListSyncTimer -= dt;
      if (bigMapListSyncTimer <= 0) {
        bigMapListSyncTimer = 1.1;
        syncOnlinePlayersUI();
      }
    }

    if (
      !hidden &&
      visible &&
      mapOv.hidden &&
      menu.hidden &&
      !lastRushCinema
    ) {
      miniTimer -= dt;
      const pulseDue = miniTimer <= 0;
      if (pulseDue) {
        miniTimer = MINI_INTERVAL;
      }
      drawMini(pulseDue);
    }
  }

  function syncMonorailUI(dt = 0) {
    if (!monorailBarEl) return;
    const scenicActive = Boolean(maanshanScenic?.isActive?.());
    const mrHud =
      !scenicActive && !hidden && visible && !player.photo && !isAnyModalOpen() && !indoorManager?.isIndoors?.()
        ? airshipRef?.getHudState?.()?.visible
          ? airshipRef.getHudState()
          : monorailRef?.getHudState?.() || null
        : null;
    const showMr = Boolean(mrHud && mrHud.visible);
    if (!showMr) {
      if (!monorailBarEl.hidden) {
        monorailBarEl.hidden = true;
        domCache.mrSig = '';
      }
      if (mrScenicEl && !mrScenicEl.hidden) {
        mrScenicEl.hidden = true;
        mrScenicEl.classList.remove('fading');
      }
      mrLastScenicKey = '';
      mrScenicTimer = 0;
      if (domCache.mrActive || domCache.mrScenicOn) {
        domCache.mrActive = false;
        domCache.mrScenicOn = false;
        root.classList.remove('monorail-active', 'monorail-scenic-on');
      }
      return;
    }
    if (!domCache.mrActive) {
      domCache.mrActive = true;
      root.classList.add('monorail-active');
    }

    const brandText = mrHud.brand || '龙城云轨 · 1号';
    const sig = `${brandText}|${mrHud.badge}|${mrHud.docked ? 1 : 0}|${mrHud.stationText}|${mrHud.etaText}`;
    if (monorailBarEl.hidden || domCache.mrSig !== sig) {
      domCache.mrSig = sig;
      monorailBarEl.hidden = false;
      if (mrBrandEl) mrBrandEl.textContent = brandText;
      const isAirshipHud = mrHud.kind === 'airship';
      if (mrRailIcoEl) mrRailIcoEl.style.display = isAirshipHud ? 'none' : '';
      if (mrAirIcoEl) mrAirIcoEl.style.display = isAirshipHud ? '' : 'none';
      if (mrPillEl) {
        mrPillEl.textContent = mrHud.badge || '自由漫步';
        mrPillEl.classList.toggle('docked', Boolean(mrHud.docked));
      }
      if (mrStationEl) mrStationEl.textContent = mrHud.stationText || '';
      if (mrEtaEl) mrEtaEl.textContent = mrHud.etaText || '';
    }

    // 沿线景观点短暂字幕胶囊（切换区间/进站时淡入展示 ~3.8s 后自动隐去，保持顶部天际线开阔通透）
    if (mrScenicEl) {
      const nextKey = mrHud.scenicText ? String(mrHud.scenicKey || mrHud.scenicText) : '';
      if (nextKey && nextKey !== mrLastScenicKey) {
        mrLastScenicKey = nextKey;
        mrScenicTimer = 3.8;
        mrScenicEl.textContent = mrHud.scenicText;
        mrScenicEl.classList.remove('fading');
        mrScenicEl.hidden = false;
      } else if (!nextKey) {
        mrLastScenicKey = '';
        mrScenicTimer = 0;
      }

      if (mrScenicTimer > 0) {
        mrScenicTimer = Math.max(0, mrScenicTimer - Math.max(0, Number(dt) || 0));
        if (mrScenicTimer <= 0.35) {
          mrScenicEl.classList.add('fading');
        }
        if (mrScenicTimer <= 0) {
          mrScenicEl.hidden = true;
          mrScenicEl.classList.remove('fading');
        }
      }
      const scenicVisible = !mrScenicEl.hidden;
      if (domCache.mrScenicOn !== scenicVisible) {
        domCache.mrScenicOn = scenicVisible;
        root.classList.toggle('monorail-scenic-on', scenicVisible);
      }
    }

    // 底部快捷键栏与顶部云轨条同步：云轨音乐激活高亮 + 第一/电影视角标签（复用缓存节点，零每帧 querySelectorAll）
    const isRidingMr = mrHud.mode !== 'platform';
    if (mrViewBtnEl && mrViewBtnEl.hidden === isRidingMr) mrViewBtnEl.hidden = !isRidingMr;
    const wantMusicBtn = isRidingMr && mrHud.kind !== 'airship';
    if (mrMusicBtnEl && mrMusicBtnEl.hidden === wantMusicBtn) mrMusicBtnEl.hidden = !wantMusicBtn;
    const wantMusicOn = Boolean(mrHud.musicPlaying);
    if (domCache.mrMusicOn !== wantMusicOn) {
      domCache.mrMusicOn = wantMusicOn;
      for (let i = 0; i < cachedMrMusicBtns.length; i++) {
        cachedMrMusicBtns[i].classList.toggle('on', wantMusicOn);
      }
      if (mrMusicBtnEl) mrMusicBtnEl.classList.toggle('on', wantMusicOn);
    }
    if (isRidingMr) {
      const wantViewLabel = mrHud.chaseCamera ? '第一视角' : '电影视角';
      if (domCache.mrViewLabel !== wantViewLabel) {
        domCache.mrViewLabel = wantViewLabel;
        for (let i = 0; i < cachedCtrlViewBtns.length; i++) {
          const el = cachedCtrlViewBtns[i];
          if (el.querySelector('kbd')) {
            el.innerHTML = `<kbd>V</kbd>${wantViewLabel}`;
          }
        }
        if (mrViewBtnEl) mrViewBtnEl.textContent = wantViewLabel;
      }
    } else {
      domCache.mrViewLabel = '';
    }
  }

  function setVisible(v) {
    visible = !!v;
    if (visible) miniDirty = true;
    refreshVisibility();
    syncRiverRushUI();
    syncScenicUI();
    syncMonorailUI(0);
    if (!visible) {
      closeAudioPop();
      closePhotoPreview();
      closeO2OCouponsModal();
      openMenu(false);
      openMap(false);
      closeRushSetupModal({ unlockInput: false });
      closeRushResultModal({ unlockInput: false });
      closeSchoolModal({ unlockInput: false });
      clearOpsMarquee();
      clearCampusBroadcast();
      clearRushCommentary();
      clearRushContextHint();
      clearRushCallout();
      clearRushDanmaku();
      rushHudEl.hidden = true;
      scenicBarEl.hidden = true;
      scenicCeremonyEl.hidden = true;
      scenicScopeEl.hidden = true;
      document.body.classList.remove('lz-scenic-cinema', 'lz-scenic-active', 'lz-rush-cinema');
      lastScenicCinema = false;
      lastScenicActive = false;
      lastRushCinema = false;
      rushCountdownEl.hidden = true;
      if (monorailBarEl) monorailBarEl.hidden = true;
      if (mrScenicEl) mrScenicEl.hidden = true;
      mrLastScenicKey = '';
      mrScenicTimer = 0;
      domCache.mrActive = false;
      domCache.mrScenicOn = false;
      root.classList.remove('monorail-active', 'monorail-scenic-on');
      setAntiGravityHint(false);
    } else {
      lastPosX = player.position.x;
      lastPosZ = player.position.z;
      miniTimer = 0;
      locTimer = 0;
      syncTodUI(getTimeOfDay());
      syncQualityUI();
      syncAudioUI();
      if (typeof getOtherworldState === 'function') {
        setOtherworldState(getOtherworldState());
      }
      syncAntiGravityHintVisibility();
    }
  }

  const topMailBadgeEl = root.querySelector('[data-mail-badge]');
  const menuMailBadgeEl = menu.querySelector('[data-gm-mail-badge]');
  const menuFriendsBadgeEl = menu.querySelector('[data-gm-friends-badge]');

  function setMailUnreadCount(count) {
    const n = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
    const label = n > 99 ? '99+' : String(n);
    if (topMailBadgeEl) {
      topMailBadgeEl.hidden = n <= 0;
      topMailBadgeEl.textContent = label;
    }
    if (menuMailBadgeEl) {
      menuMailBadgeEl.hidden = n <= 0;
      menuMailBadgeEl.textContent = label;
    }
    scheduleTopPillLayout();
  }

  function setFriendsUnreadCount(count) {
    const n = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
    const label = n > 99 ? '99+' : String(n);
    if (menuFriendsBadgeEl) {
      menuFriendsBadgeEl.hidden = n <= 0;
      menuFriendsBadgeEl.textContent = label;
    }
  }

  function setOpsCallbacks({ onOpenMail: mailCb, onOpenReport: reportCb, onOpenFriends: friendsCb, onOpenAnnouncements: annCb } = {}) {
    if (typeof mailCb === 'function') openMailHandler = mailCb;
    if (typeof reportCb === 'function') openReportHandler = reportCb;
    if (typeof friendsCb === 'function') openFriendsHandler = friendsCb;
    if (typeof annCb === 'function') openAnnouncementsHandler = annCb;
  }

  function setEconomyCallbacks({
    onOpenLifestyleHub: hubCb,
    onOpenDronePhoto: dronePhotoCb,
    onOpenSpectacle: specCb,
    onStallShout: shoutCb,
    onStallRestock: restockCb,
    onOpenStallUpgrade: upgCb,
    onEnterOwnedProperty: enterPropCb,
    isExtraModalOpen: extraModalCb,
    getExtraBuffs: extraBuffsCb,
  } = {}) {
    if (typeof hubCb === 'function') openLifestyleHubHandler = hubCb;
    if (typeof dronePhotoCb === 'function') openDronePhotoHandler = dronePhotoCb;
    if (typeof specCb === 'function') openSpectacleHandler = specCb;
    if (typeof shoutCb === 'function') stallShoutHandler = shoutCb;
    if (typeof restockCb === 'function') stallRestockHandler = restockCb;
    if (typeof upgCb === 'function') openStallUpgradeHandler = upgCb;
    if (typeof enterPropCb === 'function') enterOwnedPropertyHandler = enterPropCb;
    if (typeof extraModalCb === 'function') extraModalChecker = extraModalCb;
    if (typeof extraBuffsCb === 'function') extraBuffsProvider = extraBuffsCb;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    releaseKeyboardLock();
    try {
      hudAbortCtrl?.abort();
    } catch {
      // ignore
    }
    try {
      if (typeof unsubProgressStore === 'function') unsubProgressStore();
      if (typeof unsubPerfQuality === 'function') unsubPerfQuality();
      if (typeof unsubMaanshanScenic === 'function') unsubMaanshanScenic();
      if (typeof unsubMissionReceipt === 'function') unsubMissionReceipt();
    } catch {
      // ignore
    }
    clearRushLbRefreshTimer();
    if (rushInlineLb) {
      rushInlineLb.destroy?.();
      rushInlineLb = null;
    }
    try {
      miniDialResizeObserver?.disconnect();
    } catch {
      // ignore
    }
    miniDialResizeObserver = null;
    hotspot.dispose();
    clearTimeout(commentaryHideTimer);
    stopOnlineMapPolling();
    closePhotoPreview();
    couponWallet?.dispose();
    if (cityBaseMapJob) {
      try {
        cityBaseMapJob.cancel?.();
      } catch {
        // ignore
      }
      cityBaseMapJob = null;
    }
    if (cityBaseMap) {
      disposeCityBaseMap(cityBaseMap);
      cityBaseMap = null;
    }
    if (fallbackMiniMap?.canvas) {
      fallbackMiniMap.canvas.width = 0;
      fallbackMiniMap.canvas.height = 0;
      fallbackMiniMap = null;
    }
    if (bigCanvas) {
      bigCanvas.width = 0;
      bigCanvas.height = 0;
    }
    if (miniCanvas) {
      miniCanvas.width = 0;
      miniCanvas.height = 0;
    }
    if (sfxCanvas) {
      sfxCanvas.width = 0;
      sfxCanvas.height = 0;
    }
    document.body.classList.remove('lz-scenic-cinema', 'lz-scenic-active', 'lz-rush-cinema');
    releaseActionRows();
    delete document.body.dataset.vehicleKeys;
    delete document.body.dataset.hudTip;
    const mountedEls = [
      root,
      promptEl,
      promptStackEl,
      stallPromptEl,
      interactPromptEl,
      petPromptEl,
      schoolModalEl,
      photoFrame,
      photoBar,
      photoPreview,
      menu,
      mapOv,
      speedFxEl,
      receiptModal,
      rushSetupModal,
      rushHudEl,
      rushRallyPillEl,
      rushSpectateEl,
      rushCommentaryEl,
      rushContextEl,
      rushCalloutEl,
      rushDanmakuEl,
      rushCountdownEl,
      rushResultModal,
      scenicScopeEl,
      scenicCeremonyEl,
      scenicBarEl,
    ];
    for (let i = 0; i < mountedEls.length; i++) {
      try {
        mountedEls[i]?.remove?.();
      } catch {
        // ignore
      }
    }
  }

  window.addEventListener(
    'lz:stale-revision-sync',
    (ev) => {
      const msg = ev?.detail?.message || '检测到云端存档已在其他终端更新，已自动同步最新进度';
      toast(msg, 3600);
    },
    hudListenerOpts
  );

  return {
    update,
    dispose,
    toast,
    setVisible,
    setStats(s) {
      Object.assign(stats, s);
      locTimer = 0;
    },
    get waypoint() {
      return waypoint;
    },
    onMapTransfer(from,to) {
      if(from===to)return;
      waypoint=nextStop(waypoint,player.position,maanshanScenic,to,byStop(player.position,PORT_LANDING));
      syncWaypointToRoadNav(waypoint);
      miniDirty=true;
      miniTimer=locTimer=0;
    },
    setWaypoint(wp) {
      waypoint = tripWaypoint(wp);
      syncWaypointToRoadNav(waypoint);
      locTimer = 0;
      miniDirty = true;
      miniTimer = 0;
      if (mapOv && !mapOv.hidden) drawBigMap();
    },
    openDispatchModal,
    closeDispatchModal,
    openRushSetupModal,
    closeRushResultModal,
    refreshRushLeaderboard,
    syncRiverRushUI,
    showReceiptModal,
    closeReceiptModal,
    setMonorail(mr) {
      monorailRef = mr || null;
      if (mapOv && !mapOv.hidden) {
        renderLandmarkList(wmapSearchEl?.value || '');
        drawBigMap();
      }
    },
    setWatercraft(wc) {
      watercraftRef = wc || null;
      renderControlsBar(player.mode);
    },
    setSchools(sc) {
      schoolsRef = sc || null;
      if (mapOv && !mapOv.hidden) {
        renderLandmarkList(wmapSearchEl?.value || '');
        drawBigMap();
      }
    },
    setTouchControls(tc) {
      touchControlsRef = tc || null;
      syncTouchControlsUI();
    },
    toggleFullscreen,
    setFullscreen,
    isFullscreen: isFullscreenNow,
    isKeyboardLockActive: () => keyboardLockActive,
    setMultiplayer({ multiplayer: mpRef = null, remotePlayers: rpRef = null } = {}) {
      multiplayerRef = mpRef || null;
      remotePlayersRef = rpRef || null;
      if (mapOv && !mapOv.hidden) {
        syncOnlinePlayersUI({ forceList: true });
      }
    },
    attachMultiplayer({ multiplayer: mpRef = null, remotePlayers: rpRef = null } = {}) {
      multiplayerRef = mpRef || null;
      remotePlayersRef = rpRef || null;
      if (mapOv && !mapOv.hidden) {
        syncOnlinePlayersUI({ forceList: true });
      }
    },
    openSchoolModal,
    closeSchoolModal,
    openWorldMap: (on = true) => openMap(Boolean(on)),
    closeMenu: () => openMenu(false),
    closeMap: () => openMap(false),
    isPhotoPreviewOpen: () => photoPreviewOpen,
    isO2OCouponsOpen: () => couponWallet?.isOpen(),
    openO2OCouponsModal,
    closeO2OCouponsModal,
    syncO2OCouponsFromServer,
    isSchoolModalOpen: () => schoolModalOpen,
    isRushSetupOpen: () => rushSetupOpen,
    isRushResultOpen: () => rushResultOpen,
    isDispatchOpen: () => Boolean(isDispatchOpen?.()),
    isMenuOpen: () => !menu.hidden,
    isMapOpen: () => !mapOv.hidden,
    getAtlasState: () => ({
      ...view, width: cachedStageW, height: cachedStageH, category: wmapCategory, selectedKey,
      moving: Boolean(panAnim), total: wmapListEl._items?.length || 0,
      markers: lastHitTargets.map(({ key, sx, sy, labelBox, members }) => ({
        key, x: sx * cachedStageW / bigCanvas.width, y: sy * cachedStageH / bigCanvas.height,
        keys: members?.map((a) => a.key) || [key], labeled: Boolean(labelBox),
      })),
    }),
    isHidden: () => hidden || !visible,
    isModalOpen: () =>
      !menu.hidden ||
      !mapOv.hidden ||
      schoolModalOpen ||
      rushSetupOpen ||
      rushResultOpen ||
      photoPreviewOpen ||
      couponWallet?.isOpen() ||
      Boolean(extraModalChecker?.()),
    setOtherworldState,
    setAntiGravityHint,
    showCampusBroadcast,
    clearCampusBroadcast,
    showOpsMarquee,
    clearOpsMarquee,
    setMailUnreadCount,
    setFriendsUnreadCount,
    setO2OEnabled,
    setO2OMerchantPois,
    setMapAnnotations,
    setBoatDockPois,
    setPrimaryHome,
    setPropertyPois,
    setSpeedTrapPois,
    setOpsCallbacks,
    setEconomyCallbacks,
    getMapAnchors,
    teleportToMapItem,
  };
}
