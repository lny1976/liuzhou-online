import { assetUrl, originAssetUrl } from '../engine/AssetUrl.js';
import { escapeHtml, sanitizeUrl } from './SafeDom.js';

/**
 * 网上柳州 · 3D 航拍启动主菜单界面（StartMenu）
 * - 极简通透左侧构图：左上斜体大牌 + 左下荧光青柠主菜单（进入柳州 / 按键指南 / 画质与设置 / 关于）
 * - 右上与右下完全留白，将 3D 实时百里柳江航拍风景完整呈现给玩家
 * - 时段与画质档位统一收纳于「画质与设置」抽屉内
 */

const TITLE_VIDEO_PATH = '/public/video/title-aerial-loop.mp4?v=midnight-ow-2';
const TITLE_POSTER_PATH = '/public/video/title-aerial-poster.webp?v=midnight-ow-2';

function shouldUseStaticTitleCover() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return true;
  } catch {
    // ignore matchMedia error
  }
  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|HarmonyOS|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  if ((navigator.maxTouchPoints || 0) > 1 && /Macintosh/i.test(ua)) {
    return true;
  }
  const shortEdge = Math.min(window.innerWidth || 0, window.innerHeight || 0);
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  if (shortEdge > 0 && shortEdge <= 820 && ((navigator.maxTouchPoints || 0) > 0 || coarse)) {
    return true;
  }
  return false;
}

const TOD_OPTIONS = [
  { id: 'day', label: '晴昼', en: 'DAY' },
  { id: 'sunset', label: '日落', en: 'SUNSET' },
  { id: 'night', label: '蓝调夜景', en: 'NIGHT' },
];

const QUALITY_OPTIONS = [
  { id: 'mobile', label: '流畅' },
  { id: 'balanced', label: '均衡' },
  { id: 'high', label: '极致' },
];

const CONTROL_ITEMS = [
  ['W A S D', '移动 / 骑电车与开四轮车'],
  ['Shift', '冲刺 / 载具加速档'],
  ['Space', '跳跃 / 翻越障碍 / 翘头 / 手刹漂移'],
  ['E', '上车 / 下车（停稳车旁按 G 或尾门区按 E 展开天幕 / 出摊）'],
  ['F', '场景互动（对话 / 钓鱼 / 电玩城 / 望远镜 / 进门）'],
  ['G', '车辆车外功能（展开天幕 / 出摊 / 开尾厢）/ 车内换座'],
  ['Y', '申请上车 / 搭车（收到上车申请时优先同意）'],
  ['O', '打赏街头卖艺艺人（¥10 柳币）'],
  ['Q', '摆摊现做上餐（步行专属）/ 载具喇叭（驾车时）'],
  ['J', '步行抚摸伴行萌宠'],
  ['U', '打开柳州车库（浏览、购买与召唤全部座驾）'],
  ['B', '打开柳州生活中心（高定潮牌 / 安居 / 萌宠 / 私家船坞）'],
  ['K', '打开全城排行榜'],
  ['I', '打开我的好友'],
  ['N', '打开系统邮件箱（收到上车申请时优先拒绝）'],
  ['L', '开关车灯 / AE86 跳灯'],
  ['X', '开关双闪警示灯（车内/下车停靠可用）'],
  ['Tab', '打开表情与动作轮盘'],
  ['V', '第一 / 第三人称切换'],
  ['C', '蹲下 / 奔跑滑铲'],
  ['M', '打开全城导航大地图'],
  ['P', '高空航拍无人机'],
  ['R', '安全脱困 / 云轨乘车音乐'],
  ['H', '一键隐藏 / 显示界面'],
  ['Esc', '打开暂停菜单 / 返回主界面'],
  ['Alt + T / Y / O', '作者专属 · 切换全城时段 / 天气 / 午夜里世界', true],
];

const CSS = `
#title-screen{
  position:fixed;inset:0;z-index:var(--lz-z-start,28);pointer-events:none;
  font-family:var(--font-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif);
  color:#14181f;user-select:none;
  opacity:1;visibility:visible;
  transition:opacity .42s cubic-bezier(.2,.8,.2,1),visibility .42s;
}
#title-screen[hidden],#title-screen.ts-hidden{
  display:block;opacity:0;visibility:hidden;pointer-events:none;
}
#title-screen [data-author-env-ctrl][hidden]{display:none!important}
#title-screen.ts-auth-open .ts-top,
#title-screen.ts-auth-open .ts-menu,
#title-screen.ts-auth-open .ts-foot{
  opacity:0;pointer-events:none;
}
#title-screen.ts-leaving .ts-top,
#title-screen.ts-leaving .ts-menu{
  opacity:0;transform:translateX(-28px);
}
#title-screen.ts-leaving .ts-foot{opacity:0;transform:translateY(10px)}

/* 标题页实机航拍循环视频背景（硬件解码，0 显卡 3D 渲染开销，低配机 60fps 丝滑） */
.ts-bg-media{
  position:absolute;inset:0;overflow:hidden;pointer-events:none;
  background:#08102b;
}
.ts-bg-video,
.ts-bg-poster{
  position:absolute;inset:0;width:100%;height:100%;
  object-fit:cover;object-position:center;
  display:block;pointer-events:none;
}

/* 轻透午夜边缘柔影：衬托左侧主菜单可读性，100% 透出百里柳江午夜里世界高清全景 */
.ts-shade{
  position:absolute;inset:0;pointer-events:none;
  background:
    linear-gradient(90deg,rgba(8,16,43,.46) 0%,rgba(8,16,43,.16) 24%,transparent 44%),
    linear-gradient(0deg,rgba(8,16,43,.34) 0%,transparent 16%);
}

/* 左上现代二次元无框品牌排版 */
.ts-top{
  position:absolute;
  left:clamp(22px,3.6vw,56px);
  top:clamp(20px,3.4vh,42px);
  transition:opacity .35s ease,transform .38s cubic-bezier(.2,.8,.2,1);
}
.ts-logo h1{
  margin:0;
  font:italic 900 clamp(36px,4.6vw,64px)/.92 var(--font-display,"Barlow Condensed","DIN Condensed","PingFang SC",sans-serif);
  letter-spacing:-.01em;
  transform:skew(-7deg);transform-origin:left bottom;
  color:#ffffff;
  text-shadow:0 3px 0 #14181f,0 6px 22px rgba(20,24,31,.42);
}
.ts-logo h1 em{font-style:italic;color:#ccf73a;font-weight:900}
.ts-logo p{
  display:inline-flex;align-items:center;gap:8px;
  margin-top:10px;padding:4px 12px;border-radius:4px;
  background:#14181f;color:#ccf73a;
  font-size:12px;font-weight:800;letter-spacing:.26em;
  transform:skew(-7deg);transform-origin:left center;
  box-shadow:3px 3px 0 rgba(204,247,58,.45);
}

/* 左下斜切荧光青柠主按钮 + 纯白炭黑副按钮 */
.ts-menu{
  position:absolute;
  left:clamp(22px,3.6vw,56px);
  bottom:clamp(74px,12.5vh,128px);
  display:flex;flex-direction:column;align-items:flex-start;gap:12px;
  pointer-events:auto;
  transition:opacity .28s ease,transform .3s cubic-bezier(.2,.8,.2,1);
}
#title-screen.ts-panel-open .ts-menu{
  opacity:0;transform:translateX(-22px);pointer-events:none;
}
.ts-big{
  all:unset;cursor:pointer;position:relative;
  display:inline-flex;align-items:center;gap:12px;
  min-width:252px;padding:12px 22px;border-radius:10px;
  background:#ffffff;color:#14181f;
  border:2.5px solid #14181f;
  box-shadow:5px 5px 0 rgba(20,24,31,.22);
  transform:skew(-6deg);transform-origin:left center;
  font-family:var(--font-display,"Barlow Condensed","PingFang SC",sans-serif);
  transition:background .15s ease,color .15s ease,transform .16s cubic-bezier(.2,.8,.2,1),box-shadow .16s ease;
}
.ts-big .ts-bar{
  width:6px;height:22px;border-radius:2px;background:#00b894;
  flex:none;transition:background .15s,transform .15s;
}
.ts-big span{
  font-size:clamp(20px,2.5vh,26px);
  font-style:italic;font-weight:900;line-height:1.1;
  letter-spacing:.03em;transform:skew(6deg);
}
.ts-big small{
  margin-left:auto;font-size:11px;font-style:italic;font-weight:800;letter-spacing:.14em;
  color:#5b6675;transform:skew(6deg);
  transition:color .15s ease;
}
.ts-big.primary{
  min-width:288px;padding:15px 26px;
  background:#ccf73a;color:#14181f;
  border:2.5px solid #14181f;
  box-shadow:6px 6px 0 #14181f;
}
.ts-big.primary .ts-bar{width:8px;height:28px;background:#14181f}
.ts-big.primary span{font-size:clamp(24px,3.1vh,32px)}
.ts-big.primary small{color:#14181f;opacity:.82}
.ts-big.primary:hover,.ts-big.primary:focus-visible{
  background:#d8ff52;color:#14181f;
  transform:skew(-6deg) translate(-2px,-2px);
  box-shadow:8px 8px 0 #14181f;
}
.ts-big:not(.primary):hover,.ts-big:not(.primary):focus-visible{
  background:#14181f;color:#ccf73a;
  transform:skew(-6deg) translate(4px,-1px);
  box-shadow:5px 5px 0 #ccf73a;
}
.ts-big:not(.primary):hover .ts-bar,.ts-big:not(.primary):focus-visible .ts-bar{background:#ccf73a}
.ts-big:not(.primary):hover small,.ts-big:not(.primary):focus-visible small{color:#ccf73a}
.ts-big.primary:disabled,.ts-big.primary.ts-disabled{
  cursor:not-allowed;opacity:.62;
  background:#e2e8f0;color:#475569;border-color:#14181f;
  box-shadow:3px 3px 0 rgba(20,24,31,.24);
  transform:skew(-6deg);
}
.ts-big.primary:disabled .ts-bar,.ts-big.primary.ts-disabled .ts-bar{background:#94a3b8}
.ts-big.primary:disabled small,.ts-big.primary.ts-disabled small{color:#64748b}

/* 停服维护公告卡片（Neo-Pop 亮白硬描边）与白名单验收胶囊 */
.ts-maint-card{
  width:min(368px,calc(100vw - 44px));
  padding:13px 15px;border-radius:14px;
  background:#ffffff;color:#14181f;
  border:2.5px solid #14181f;
  box-shadow:5px 5px 0 #14181f;
  display:flex;flex-direction:column;gap:8px;
  pointer-events:auto;
}
.ts-maint-card[hidden]{display:none!important}
.ts-maint-hd{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
}
.ts-maint-badge{
  display:inline-flex;align-items:center;gap:5px;
  padding:3px 9px;border-radius:6px;
  background:#ff4d5a;color:#ffffff;
  border:1.5px solid #14181f;
  font-size:11px;font-weight:900;letter-spacing:.04em;
}
.ts-maint-badge svg{width:13px;height:13px;flex:none}
.ts-maint-eta{
  padding:2px 8px;border-radius:6px;
  background:#fff8e6;color:#14181f;
  border:1.5px solid #f59e0b;
  font-size:11px;font-weight:800;font-variant-numeric:tabular-nums;
}
.ts-maint-eta[hidden]{display:none!important}
.ts-maint-title{
  font-size:15px;font-weight:900;color:#14181f;line-height:1.3;
}
.ts-maint-msg{
  font-size:12.5px;font-weight:600;color:#475569;line-height:1.55;
  white-space:pre-line;word-break:break-word;
}
.ts-maint-actions{
  display:flex;align-items:center;gap:8px;margin-top:2px;
}
.ts-maint-login-btn{
  all:unset;box-sizing:border-box;cursor:pointer;
  display:inline-flex;align-items:center;gap:6px;
  padding:7px 13px;border-radius:9px;
  background:#14181f;color:#ccf73a;
  border:2px solid #14181f;
  box-shadow:3px 3px 0 #ccf73a;
  font-size:12px;font-weight:900;letter-spacing:.03em;
  transition:transform .13s ease,background .13s ease,color .13s ease;
}
.ts-maint-login-btn svg{width:14px;height:14px;flex:none}
.ts-maint-login-btn:hover{
  background:#ccf73a;color:#14181f;
  transform:translateY(-1px);box-shadow:3px 3px 0 #14181f;
}
.ts-maint-whitelist{
  display:inline-flex;align-items:center;gap:7px;
  padding:6px 12px;border-radius:999px;
  background:#ccf73a;color:#14181f;
  border:2px solid #14181f;
  box-shadow:3px 3px 0 #14181f;
  font-size:12px;font-weight:900;letter-spacing:.03em;
}
.ts-maint-whitelist svg{width:14px;height:14px;flex:none}
.ts-maint-whitelist[hidden]{display:none!important}

.ts-small-row{
  display:flex;align-items:center;gap:10px;margin-top:4px;
}
.ts-small{
  all:unset;cursor:pointer;
  padding:6px 14px;border-radius:99px;
  background:rgba(255,255,255,.92);color:#14181f;
  border:1.5px solid #14181f;
  box-shadow:3px 3px 0 rgba(20,24,31,.16);
  font-size:12.5px;font-weight:800;letter-spacing:.04em;
  transition:background .14s ease,color .14s ease,transform .14s ease;
}
.ts-small:hover{background:#14181f;color:#ccf73a;transform:translateY(-1px)}
.ts-small[hidden]{display:none!important}

/* 左侧高净云白抽屉面板（按键指南 / 设置 / 关于） */
.ts-drawer{
  position:absolute;
  left:clamp(22px,3.6vw,56px);
  top:50%;transform:translateY(-50%);
  width:min(430px,44vw);max-height:74vh;
  display:flex;flex-direction:column;
  background:#f4f6f9;
  border:2.5px solid #14181f;
  border-radius:16px;
  box-shadow:8px 8px 0 rgba(20,24,31,.18);
  pointer-events:auto;
  animation:tsDrawerIn .22s cubic-bezier(.2,.8,.2,1);
}
.ts-drawer[hidden]{display:none}
@keyframes tsDrawerIn{from{opacity:0;transform:translate(-14px,-50%)}to{opacity:1;transform:translate(0,-50%)}}
.ts-drawer-hd{
  display:flex;align-items:center;justify-content:space-between;
  padding:16px 18px;border-bottom:2px solid #e2e8f0;
  background:#ffffff;border-radius:13px 13px 0 0;
}
.ts-drawer-hd h3{
  margin:0;font-family:var(--font-display);font-size:22px;font-style:italic;
  font-weight:900;letter-spacing:.04em;color:#14181f;
}
.ts-drawer-hd small{
  display:inline-block;margin-top:3px;padding:2px 8px;border-radius:4px;
  background:#14181f;color:#ccf73a;font-size:10px;font-weight:800;letter-spacing:.14em;
}
.ts-close{
  all:unset;cursor:pointer;width:32px;height:32px;border-radius:8px;
  display:grid;place-items:center;font-size:19px;font-weight:800;color:#14181f;
  background:#f4f6f9;border:2px solid #14181f;
  transition:background .14s,color .14s;
}
.ts-close:hover{background:#14181f;color:#ccf73a}
.ts-drawer-body{
  padding:14px 16px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;
}
.ts-drawer-body::-webkit-scrollbar{width:5px}
.ts-drawer-body::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:3px}
.ts-ctrl-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ts-ctrl-item{
  display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;
  background:#ffffff;border:1.5px solid #dbe2ea;
  font-size:11.5px;font-weight:600;color:#14181f;
}
.ts-ctrl-item kbd{
  flex:none;min-width:26px;padding:2px 6px;border-radius:5px;
  background:#14181f;border:1px solid #14181f;
  color:#ccf73a;font:800 10px/1.25 var(--font-ui);text-align:center;
}
.ts-set-row{
  display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:10px;
  background:#ffffff;border:1.5px solid #dbe2ea;
}
.ts-set-row label{
  display:flex;align-items:center;justify-content:space-between;
  font-size:13px;font-weight:800;color:#14181f;
}
.ts-set-row label em{
  font-style:normal;color:#00a383;font-weight:800;font-variant-numeric:tabular-nums;
}
.ts-set-btns{display:flex;gap:7px}
.ts-set-btns button{
  all:unset;cursor:pointer;flex:1;text-align:center;padding:8px 8px;border-radius:7px;
  font-size:12px;font-weight:800;color:#5b6675;
  background:#f4f6f9;border:1.5px solid #cbd5e1;
  transition:background .14s,color .14s,border-color .14s,box-shadow .14s;
}
.ts-set-btns button:hover{background:#e8edf3;color:#14181f;border-color:#14181f}
.ts-set-btns button.active{
  background:#14181f;color:#ccf73a;border-color:#14181f;
  box-shadow:0 3px 0 #ccf73a;
}
.ts-range{
  width:100%;-webkit-appearance:none;appearance:none;height:6px;border-radius:99px;
  background:#dce3ec;outline:none;cursor:pointer;
}
.ts-range::-webkit-slider-thumb{
  -webkit-appearance:none;appearance:none;width:18px;height:18px;border-radius:50%;
  background:#ccf73a;border:2.5px solid #14181f;
  box-shadow:0 2px 6px rgba(20,24,31,.25);
}
.ts-about-p{margin:0;font-size:13px;line-height:1.72;color:#374151;font-weight:500}
.ts-about-drawer .ts-drawer-body{flex:1 1 auto;min-height:0;gap:8px}
.ts-about-drawer .ts-drawer-body > *{flex:none}
.ts-about-drawer{max-height:78vh}
.ts-about-hero{
  position:relative;overflow:hidden;padding:11px 13px 10px;border-radius:12px;
  background:linear-gradient(135deg,#14181f 0%,#232a36 100%);
  border:2px solid #14181f;color:#f7f9f6;
  box-shadow:4px 4px 0 rgba(20,24,31,.16);
}
.ts-about-hero::after{
  content:"A";position:absolute;right:-4px;bottom:-30px;
  font:900 112px/1 var(--font-display);font-style:italic;color:rgba(204,247,58,.10);
  pointer-events:none;
}
.ts-about-kicker{
  display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:99px;
  background:#ccf73a;color:#14181f;font-size:10px;font-weight:900;letter-spacing:.08em;
}
.ts-about-kicker em{font-style:normal;letter-spacing:.12em}
.ts-about-creator-row{display:flex;align-items:center;gap:12px;margin-top:9px;position:relative;z-index:1}
.ts-about-avatar{
  flex:none;width:46px;height:46px;border-radius:12px;display:grid;place-items:center;
  background:#ccf73a;color:#14181f;border:2px solid #f7f9f6;
  font:900 25px/1 var(--font-display);font-style:italic;
  box-shadow:0 0 0 2px #14181f;
}
.ts-about-creator small{display:block;font-size:9.5px;font-weight:800;letter-spacing:.14em;color:#a7b1bf}
.ts-about-creator h4{margin:1px 0 3px;font:900 24px/1.05 var(--font-display);font-style:italic;letter-spacing:.02em;color:#fff}
.ts-about-links{display:flex;flex-wrap:wrap;gap:5px}
.ts-about-links a{
  display:inline-flex;align-items:center;padding:2px 7px;border-radius:6px;
  border:1px solid rgba(204,247,58,.42);color:#ccf73a;background:rgba(204,247,58,.06);
  font-size:9.5px;line-height:1.3;font-weight:800;text-decoration:none;word-break:break-all;
}
.ts-about-links a:hover{background:rgba(204,247,58,.16);text-decoration:none}
.ts-about-hero p{position:relative;z-index:1;margin:9px 0 0;font-size:12px;line-height:1.62;color:#d5dce6;font-weight:500}
.ts-about-block{padding:9px 12px;border-radius:10px;background:#ffffff;border:1.5px solid #dbe2ea}
.ts-about-block-hd{display:flex;align-items:baseline;gap:8px;margin-bottom:4px}
.ts-about-block-hd small{font-size:9.5px;font-weight:900;letter-spacing:.12em;color:#677384}
.ts-about-block-hd b{font-size:13.5px;font-weight:900;color:#14181f}
.ts-about-block p{margin:0;font-size:11.5px;line-height:1.62;color:#4b5563;font-weight:500}
.ts-about-block p+p{margin-top:3px}
.ts-about-block strong{color:#14181f;font-weight:900}
.ts-about-block a{color:#0f766e;font-weight:800;text-decoration:none}
.ts-about-block a:hover{text-decoration:underline}
.ts-about-meta{
  display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:0;
}
.ts-about-card{
  padding:8px 11px;border-radius:10px;background:#ffffff;
  border:1.5px solid #dbe2ea;
}
.ts-about-card small{display:block;font-size:10px;font-weight:800;color:#677384;letter-spacing:.1em}
.ts-about-card b{display:block;margin-top:2px;font-size:13px;font-weight:800;color:#14181f}
.ts-about-card span{display:block;margin-top:1px;font-size:10px;font-weight:600;color:#677384}
.ts-about-license{
  margin:0;padding:8px 11px;border-radius:10px;background:#f4f6f9;
  border:1.5px dashed #cbd5e1;font-size:11px;line-height:1.56;color:#4b5563;font-weight:500;
}
.ts-about-foot{padding-top:1px;text-align:center;font-size:9.5px;font-weight:700;letter-spacing:.04em;color:#8a94a3}

/* 底部清爽悬浮坐标栏 */
.ts-foot{
  position:absolute;
  left:clamp(22px,3.6vw,56px);
  right:clamp(22px,3.6vw,56px);
  bottom:16px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  font-size:12px;font-weight:700;letter-spacing:.06em;color:#ffffff;
  text-shadow:0 1px 6px rgba(20,24,31,.72);
  transition:opacity .3s ease,transform .3s ease;
}
.ts-foot em{font-style:normal;color:#ccf73a;font-weight:800}
.ts-foot-enter-touch{display:none}
@media (pointer:coarse){
  .ts-foot-enter-pc{display:none}
  .ts-foot-enter-touch{display:inline}
}
body.lz-touch-active .ts-foot-enter-pc{display:none}
body.lz-touch-active .ts-foot-enter-touch{display:inline}
@media (max-width:768px){
  .ts-drawer{
    left:16px;width:calc(100vw - 32px);max-height:calc(100dvh - 48px);
  }
  .ts-ctrl-grid{grid-template-columns:1fr}
  .ts-foot{flex-wrap:wrap;gap:4px 10px;font-size:11px;bottom:12px}
}
@media (max-height:500px) and (max-width:960px){
  .ts-top{top:12px}
  .ts-logo h1{font-size:32px}
  .ts-logo p{margin-top:5px;padding:3px 9px;font-size:10.5px}
  .ts-menu{bottom:38px;gap:7px}
  .ts-big{min-width:206px;padding:8px 16px}
  .ts-big span{font-size:17px}
  .ts-big.primary{min-width:236px;padding:10px 18px}
  .ts-big.primary span{font-size:21px}
  .ts-drawer{width:min(500px,calc(100vw - 32px));max-height:calc(100dvh - 24px)}
  .ts-foot{bottom:8px;font-size:11px}
}
`;

export function createStartMenu({
  spots = [],
  initialSpotId = null,
  getTimeOfDay = () => 'day',
  setTimeOfDay = () => {},
  canControlWorldEnv = null,
  getQuality = () => 'high',
  setQuality = () => {},
  getFov = () => 62,
  setFov = () => {},
  onEnterGame = () => {},
  onOpenLogin = null,
  onToggleAerial = null,
  onFocusMode = null,
  creatorMode = false,
  sound = null,
} = {}) {
  const sfx = () => sound || (typeof window !== 'undefined' ? window.__LZ_SOUND__ : null);
  const spotList = Array.isArray(spots) ? spots : [];
  let curSpotId = initialSpotId || spotList[0]?.id || null;
  let visible = false;
  let openPanel = null; // null | 'controls' | 'settings' | 'about'
  let leavingTimer = null;
  let openLoginHandler = typeof onOpenLogin === 'function' ? onOpenLogin : null;
  let maintenanceState = {
    enabled: false,
    title: '系统停服维护中',
    message: '正在进行版本更新与优化，请稍后再试。',
    etaText: '',
    whitelisted: false,
  };

  let styleEl = document.getElementById('lz-startmenu-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'lz-startmenu-style';
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
  }

  const posterUrl = sanitizeUrl(assetUrl(TITLE_POSTER_PATH), { allowDataImage: false, fallback: '' });
  const posterOriginUrl = originAssetUrl(TITLE_POSTER_PATH);
  const videoOriginUrl = originAssetUrl(TITLE_VIDEO_PATH);
  const useStaticCover = shouldUseStaticTitleCover();
  const safePosterAttr = escapeHtml(posterUrl);
  const root = document.createElement('div');
  root.id = 'title-screen';
  root.className = 'ts-hidden';
  root.hidden = true;
  root.innerHTML = `
    <div class="ts-bg-media" aria-hidden="true" style="background:#08102b${safePosterAttr ? ` url('${safePosterAttr}') center / cover no-repeat` : ''}">
      ${
        useStaticCover
          ? `<img class="ts-bg-poster" src="${safePosterAttr}" alt="" decoding="async" fetchpriority="high" />`
          : `<video class="ts-bg-video" muted loop playsinline preload="none" poster="${safePosterAttr}"></video>`
      }
    </div>
    <div class="ts-shade"></div>

    <header class="ts-top">
      <div class="ts-logo">
        <h1>LIUZHOU <em>ONLINE</em></h1>
        <p>网上柳州 · 3D 城市漫游</p>
      </div>
    </header>

    <nav class="ts-menu" aria-label="主菜单">
      <div class="ts-maint-card" data-ts-maint-card hidden role="status" aria-live="polite">
        <div class="ts-maint-hd">
          <span class="ts-maint-badge">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2L2.6 16.2h14.8L10 3.2z"/><path d="M10 8v3.6"/><circle cx="10" cy="14" r=".7" fill="currentColor"/></svg>
            <span>系统维护中</span>
          </span>
          <span class="ts-maint-eta" data-ts-maint-eta hidden></span>
        </div>
        <div class="ts-maint-title" data-ts-maint-title>系统停服维护中</div>
        <div class="ts-maint-msg" data-ts-maint-msg>正在进行版本更新与优化，请稍后再试。</div>
        <div class="ts-maint-actions">
          <button type="button" class="ts-maint-login-btn" data-action="login">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="6.8" r="3"/><path d="M4.5 16.2c.9-2.6 3-4 5.5-4s4.6 1.4 5.5 4"/></svg>
            <span>白名单 / 管理员登录</span>
          </button>
        </div>
      </div>
      <div class="ts-maint-whitelist" data-ts-maint-whitelist hidden>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6l6 2.5v4.7c0 3.8-2.5 6.8-6 7.8-3.5-1-6-4-6-7.8V5.1l6-2.5z"/><path d="M7.2 10.2l2 2 3.8-4"/></svg>
        <span>维护中 · 白名单验收模式</span>
      </div>
      <button type="button" class="ts-big primary" data-action="enter">
        <i class="ts-bar"></i><span data-ts-enter-lbl>进入柳州</span><small data-ts-enter-sub>ENTER LIUZHOU</small>
      </button>
      <button type="button" class="ts-big" data-action="controls">
        <i class="ts-bar"></i><span>按键指南</span><small>CONTROLS</small>
      </button>
      <button type="button" class="ts-big" data-action="settings">
        <i class="ts-bar"></i><span>画质与设置</span><small>SETTINGS</small>
      </button>
      <div class="ts-small-row">
        <button type="button" class="ts-small" data-action="about">关于网上柳州</button>
        <button type="button" class="ts-small" data-action="login" data-ts-login-small hidden>账号登录</button>
        <button type="button" class="ts-small" data-action="aerial"${creatorMode ? '' : ' hidden'}>自由航拍 F2</button>
      </div>
    </nav>

    <aside class="ts-drawer" data-drawer="controls" hidden>
      <div class="ts-drawer-hd">
        <div><h3>按键指南</h3><small>CONTROLS &amp; SHORTCUTS</small></div>
        <button type="button" class="ts-close" data-close-drawer title="关闭">×</button>
      </div>
      <div class="ts-drawer-body">
        <div class="ts-ctrl-grid">
          ${CONTROL_ITEMS.map(([k, desc, authorOnly]) => `<div class="ts-ctrl-item"${authorOnly ? ' data-author-env-ctrl hidden' : ''}><kbd>${k}</kbd><span>${desc}</span></div>`).join('')}
        </div>
      </div>
    </aside>

    <aside class="ts-drawer" data-drawer="settings" hidden>
      <div class="ts-drawer-hd">
        <div><h3>画质与设置</h3><small>GRAPHICS &amp; CAMERA</small></div>
        <button type="button" class="ts-close" data-close-drawer title="关闭">×</button>
      </div>
      <div class="ts-drawer-body">
        <div class="ts-set-row" data-author-env-ctrl hidden>
          <label><span>进城默认时段</span><em data-set-tod-lbl>晴昼</em></label>
          <div class="ts-set-btns">
            ${TOD_OPTIONS.map((t) => `<button type="button" data-tod="${t.id}">${t.label}</button>`).join('')}
          </div>
        </div>
        <div class="ts-set-row">
          <label><span>画质档位</span><em data-set-q-lbl>极致</em></label>
          <div class="ts-set-btns">
            ${QUALITY_OPTIONS.map((q) => `<button type="button" data-quality="${q.id}">${q.label}</button>`).join('')}
          </div>
        </div>
        <div class="ts-set-row">
          <label><span>游玩视野（FOV）</span><em data-set-fov-lbl>62°</em></label>
          <input type="range" class="ts-range" min="50" max="90" step="1" value="62" data-set-fov />
        </div>
      </div>
    </aside>

    <aside class="ts-drawer ts-about-drawer" data-drawer="about" hidden>
      <div class="ts-drawer-hd">
        <div><h3>关于网上柳州</h3><small>COPYRIGHT &amp; CREDITS</small></div>
        <button type="button" class="ts-close" data-close-drawer title="关闭">×</button>
      </div>
      <div class="ts-drawer-body">
        <div class="ts-about-hero">
          <span class="ts-about-kicker">二创版本 <em>· FAN REMAKE</em></span>
          <div class="ts-about-creator-row">
            <div class="ts-about-avatar" aria-hidden="true">A</div>
            <div class="ts-about-creator">
              <small>本作二创者 / REMAKE BY</small>
              <h4>Aixboke</h4>
              <div class="ts-about-links">
                <a href="https://github.com/lny1976/liuzhou-online" target="_blank" rel="noopener noreferrer">GitHub 仓库 ↗</a>
                <a href="https://lzol.go.altare.global/" target="_blank" rel="noopener noreferrer">在线主页 lzol.go.altare.global ↗</a>
              </div>
            </div>
          </div>
          <p>在原作者 MIT 开源版本基础上，新增东方明珠塔、地图南扩、飞艇 A 线与乘坐飞艇等玩法。</p>
        </div>
        <section class="ts-about-block" aria-label="原创作者与版权">
          <div class="ts-about-block-hd"><small>ORIGINAL WORK</small><b>原创作者与版权</b></div>
          <p>原创作者：<strong>阿雄爱折腾（谢雄）</strong> · <a href="https://github.com/tiancaixiexiong1997" target="_blank" rel="noopener noreferrer">@tiancaixiexiong1997</a></p>
          <p>原项目代码、玩法设计与美术版权归原作者所有。</p>
        </section>
        <div class="ts-about-meta">
          <div class="ts-about-card"><small>LICENSE</small><b>MIT License</b><span>须保留原作者版权声明</span></div>
          <div class="ts-about-card"><small>REMAKE BY</small><b>Aixboke</b><span>二创维护 · @lny1976</span></div>
        </div>
        <p class="ts-about-license">本作依据 MIT 协议开源：可自由使用、修改、二次开发与商用，但须保留原作者版权声明。原创版权归阿雄爱折腾（谢雄），二创由 Aixboke 维护。</p>
        <div class="ts-about-foot">© 2026 网上柳州 · Original by 阿雄爱折腾 · Remake by Aixboke</div>
      </div>
    </aside>

    <footer class="ts-foot">
      <span>网上柳州 · <em>24.32° N / 109.41° E</em> · 柳江实景 3D 沙盒</span>
      <span class="ts-foot-enter-pc">按 <em>Enter</em> 进入探索</span>
      <span class="ts-foot-enter-touch"><em>点击</em> 进入探索</span>
    </footer>
  `;
  document.body.appendChild(root);

  const $ = (s) => root.querySelector(s);
  const bgVideo = $('.ts-bg-video');
  let authOverlayOpen = false;
  let isCreator = Boolean(creatorMode);
  const aerialBtn = $('[data-action="aerial"]');
  function setCreatorMode(on) {
    isCreator = Boolean(on);
    if (aerialBtn) aerialBtn.hidden = !isCreator;
  }
  setCreatorMode(isCreator);
  const fovInput = $('[data-set-fov]');
  const fovLbl = $('[data-set-fov-lbl]');
  const enterBtn = $('[data-action="enter"]');
  const enterLblEl = $('[data-ts-enter-lbl]');
  const enterSubEl = $('[data-ts-enter-sub]');
  const maintCardEl = $('[data-ts-maint-card]');
  const maintTitleEl = $('[data-ts-maint-title]');
  const maintMsgEl = $('[data-ts-maint-msg]');
  const maintEtaEl = $('[data-ts-maint-eta]');
  const maintWhitelistEl = $('[data-ts-maint-whitelist]');
  const loginSmallBtn = $('[data-ts-login-small]');

  function isMaintenanceBlocked() {
    return Boolean(maintenanceState.enabled && !maintenanceState.whitelisted);
  }

  function renderMaintenanceState() {
    const blocked = isMaintenanceBlocked();
    const whitelistedNotice = Boolean(maintenanceState.enabled && maintenanceState.whitelisted);
    if (maintCardEl) maintCardEl.hidden = !blocked;
    if (maintWhitelistEl) maintWhitelistEl.hidden = !whitelistedNotice;
    if (maintTitleEl) maintTitleEl.textContent = maintenanceState.title || '系统停服维护中';
    if (maintMsgEl) maintMsgEl.textContent = maintenanceState.message || '正在进行版本更新与优化，请稍后再试。';
    if (maintEtaEl) {
      const eta = String(maintenanceState.etaText || '').trim();
      maintEtaEl.hidden = !eta;
      maintEtaEl.textContent = eta ? `预计恢复：${eta}` : '';
    }
    if (enterBtn) {
      enterBtn.disabled = blocked;
      enterBtn.classList.toggle('ts-disabled', blocked);
    }
    if (enterLblEl) enterLblEl.textContent = blocked ? '系统维护中' : '进入柳州';
    if (enterSubEl) enterSubEl.textContent = blocked ? 'MAINTENANCE' : 'ENTER LIUZHOU';
    if (loginSmallBtn) {
      loginSmallBtn.hidden = !openLoginHandler && !blocked;
    }
  }

  function setMaintenanceState({
    enabled = false,
    title = '',
    message = '',
    etaText = '',
    whitelisted = false,
  } = {}) {
    maintenanceState = {
      enabled: Boolean(enabled),
      title: typeof title === 'string' && title.trim() ? title.trim() : '系统停服维护中',
      message:
        typeof message === 'string' && message.trim()
          ? message.trim()
          : '正在进行版本更新与优化，请稍后再试。',
      etaText: typeof etaText === 'string' ? etaText.trim() : '',
      whitelisted: Boolean(whitelisted),
    };
    renderMaintenanceState();
  }

  function setOnOpenLogin(fn) {
    openLoginHandler = typeof fn === 'function' ? fn : null;
    renderMaintenanceState();
  }

  function allowEnvCtrl() {
    return typeof canControlWorldEnv === 'function' ? Boolean(canControlWorldEnv()) : false;
  }

  function sync(opts = {}) {
    const tod = opts.timeOfDay ?? getTimeOfDay();
    const quality = opts.quality ?? getQuality();
    const fov = opts.fov ?? getFov();
    if (opts.spotId) curSpotId = opts.spotId;
    const allowEnv = allowEnvCtrl();
    root.querySelectorAll('[data-author-env-ctrl]').forEach((el) => {
      el.hidden = !allowEnv;
    });
    root.querySelectorAll('[data-tod]').forEach((b) => b.classList.toggle('active', b.dataset.tod === tod));
    root.querySelectorAll('[data-quality]').forEach((b) => b.classList.toggle('active', b.dataset.quality === quality));
    const todMeta = TOD_OPTIONS.find((t) => t.id === tod);
    const qMeta = QUALITY_OPTIONS.find((q) => q.id === quality);
    const setTodLbl = $('[data-set-tod-lbl]');
    const setQLbl = $('[data-set-q-lbl]');
    if (setTodLbl && todMeta) setTodLbl.textContent = todMeta.label;
    if (setQLbl && qMeta) setQLbl.textContent = qMeta.label;
    if (fovInput && Number.isFinite(Number(fov))) {
      fovInput.value = String(Math.round(Number(fov)));
      fovLbl.textContent = `${Math.round(Number(fov))}°`;
    }
  }

  function setDrawer(name) {
    openPanel = openPanel === name ? null : name;
    root.classList.toggle('ts-panel-open', !!openPanel);
    root.querySelectorAll('[data-drawer]').forEach((el) => {
      el.hidden = el.dataset.drawer !== openPanel;
    });
    if (typeof onFocusMode === 'function') {
      onFocusMode(openPanel === 'settings' ? 'settings' : 'home');
    }
  }

  function triggerEnter() {
    if (!visible || isMaintenanceBlocked()) return;
    sfx()?.unlock?.();
    sfx()?.playTeleport?.();
    setDrawer(null);
    root.classList.add('ts-leaving');
    onEnterGame();
  }

  root.addEventListener('pointerover', (e) => {
    const big = e.target.closest('.ts-big');
    if (big && !big.contains(e.relatedTarget)) sfx()?.playUiHover?.();
  });

  root.addEventListener('click', (e) => {
    const actBtn = e.target.closest('[data-action]');
    if (actBtn) {
      const a = actBtn.dataset.action;
      if (a === 'enter') triggerEnter();
      else if (a === 'controls') {
        sfx()?.playUiClick?.();
        setDrawer('controls');
      } else if (a === 'settings') {
        sfx()?.playUiClick?.();
        sync();
        setDrawer('settings');
      } else if (a === 'about') {
        sfx()?.playUiClick?.();
        setDrawer('about');
      } else if (a === 'login') {
        sfx()?.playUiClick?.();
        setDrawer(null);
        if (typeof openLoginHandler === 'function') {
          openLoginHandler();
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('lz:startmenu-login'));
        }
      } else if (a === 'aerial') {
        if (!isCreator) return;
        sfx()?.playUiClick?.();
        setDrawer(null);
        onToggleAerial && onToggleAerial();
      }
      return;
    }

    if (e.target.closest('[data-close-drawer]')) {
      sfx()?.playUiClick?.();
      setDrawer(null);
      return;
    }

    const todBtn = e.target.closest('[data-tod]');
    if (todBtn) {
      if (!allowEnvCtrl()) return;
      sfx()?.playUiClick?.();
      setTimeOfDay(todBtn.dataset.tod);
      sync({ timeOfDay: todBtn.dataset.tod });
      return;
    }

    const qBtn = e.target.closest('[data-quality]');
    if (qBtn) {
      sfx()?.playUiClick?.();
      setQuality(qBtn.dataset.quality);
      sync({ quality: qBtn.dataset.quality });
      return;
    }
  });

  if (fovInput) {
    fovInput.addEventListener('input', () => {
      const v = Number(fovInput.value);
      fovLbl.textContent = `${v}°`;
      setFov(v);
    });
    fovInput.addEventListener('keydown', (e) => e.stopPropagation());
  }

  const onKeyDown = (e) => {
    if (!visible || authOverlayOpen || e.repeat) return;
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (e.code === 'Escape') {
      if (openPanel) {
        e.preventDefault();
        setDrawer(null);
      }
    } else if (e.code === 'Enter' && !openPanel) {
      e.preventDefault();
      triggerEnter();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  function setAuthOverlayMode(on) {
    authOverlayOpen = Boolean(on);
    root.classList.toggle('ts-auth-open', authOverlayOpen);
    if (authOverlayOpen) setDrawer(null);
  }

  const bgPosterImg = root.querySelector('.ts-bg-poster');
  if (bgPosterImg && posterUrl !== posterOriginUrl) {
    bgPosterImg.addEventListener('error', () => {
      if (bgPosterImg.dataset.originFb) return;
      bgPosterImg.dataset.originFb = '1';
      bgPosterImg.src = posterOriginUrl;
      const bgMediaEl = root.querySelector('.ts-bg-media');
      if (bgMediaEl) bgMediaEl.style.backgroundImage = `url('${posterOriginUrl}')`;
    });
  }

  function attachAndPlayVideo() {
    if (useStaticCover || !bgVideo) return;
    if (!bgVideo.dataset.originFbWired) {
      bgVideo.dataset.originFbWired = '1';
      bgVideo.addEventListener('error', () => {
        if (bgVideo.dataset.originFb) return;
        const curSrc = bgVideo.getAttribute('src') || '';
        if (!curSrc || curSrc === videoOriginUrl) return;
        bgVideo.dataset.originFb = '1';
        bgVideo.poster = posterOriginUrl;
        bgVideo.setAttribute('src', videoOriginUrl);
        bgVideo.load();
        bgVideo.muted = true;
        bgVideo.play().catch(() => {});
      });
    }
    const videoUrl = bgVideo.dataset.originFb ? videoOriginUrl : assetUrl(TITLE_VIDEO_PATH);
    if (bgVideo.getAttribute('src') !== videoUrl) {
      bgVideo.setAttribute('src', videoUrl);
      bgVideo.load();
    }
    bgVideo.muted = true;
    bgVideo.play().catch(() => {});
  }

  function stopAndUnloadVideo() {
    if (!bgVideo) return;
    bgVideo.pause();
    if (bgVideo.hasAttribute('src') || bgVideo.src) {
      bgVideo.removeAttribute('src');
      bgVideo.load();
    }
  }

  function show() {
    clearTimeout(leavingTimer);
    visible = true;
    authOverlayOpen = false;
    openPanel = null;
    root.classList.remove('ts-leaving', 'ts-panel-open', 'ts-auth-open');
    root.querySelectorAll('[data-drawer]').forEach((el) => {
      el.hidden = true;
    });
    sync();
    root.hidden = false;
    attachAndPlayVideo();
    requestAnimationFrame(() => {
      if (visible) root.classList.remove('ts-hidden');
    });
  }

  function hide() {
    visible = false;
    authOverlayOpen = false;
    openPanel = null;
    root.classList.add('ts-leaving', 'ts-hidden');
    root.classList.remove('ts-auth-open');
    stopAndUnloadVideo();
    clearTimeout(leavingTimer);
    leavingTimer = setTimeout(() => {
      if (!visible) {
        root.hidden = true;
        stopAndUnloadVideo();
      }
    }, 440);
  }

  function setSpot(spotId) {
    if (spotId) curSpotId = spotId;
  }

  sync();

  return {
    show,
    hide,
    setAuthOverlayMode,
    setMaintenanceState,
    setOnOpenLogin,
    setSpot,
    setCreatorMode,
    sync,
    get isVisible() {
      return visible;
    },
    get currentSpot() {
      return spotList.find((s) => s.id === curSpotId) || spotList[0] || null;
    },
    element: root,
    destroy() {
      clearTimeout(leavingTimer);
      stopAndUnloadVideo();
      window.removeEventListener('keydown', onKeyDown);
      root.remove();
    },
  };
}
