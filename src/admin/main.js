/**
 * 《网上柳州 · 城主运营指挥台》SPA Entry (`src/admin/main.js`)
 * Anime Neo-Pop Command Shell · Pure vanilla ESM · 8 RBAC-aware LiveOps modules.
 */
import {
  api,
  clearAdminToken,
  getAdminToken,
  setAdminToken,
  setConfirmPromptHandler,
  setUnauthorizedHandler,
} from './api.js';
import {
  BRAND_EMBLEM_SVG,
  esc,
  fmtNum,
  hasPermission,
  icon,
  openModal,
  roleBadge,
  showHighRiskConfirmModal,
  toast,
} from './ui.js';
import { mountDashboardView } from './views/dashboard.js';
import { mountHeatmapView } from './views/heatmap.js';
import { mountOpsView } from './views/ops.js';
import { mountPlayersView } from './views/players.js';
import { mountModerationView } from './views/moderation.js';
import { mountWorldView } from './views/world.js';
import { mountMapAnnotationsView } from './views/mapAnnotations.js';
import { mountFireworksView } from './views/fireworks.js';
import { mountO2OView } from './views/o2o.js';
import { mountSecurityView } from './views/security.js';

const THEME_KEY = 'lz_admin_theme';

const NAV_ITEMS = [
  { id: 'dashboard', group: '实时监控', label: '实时监控大盘', sub: 'CCU · 留存 · 健康与报错', icon: 'dashboard', perms: ['dashboard'], mount: mountDashboardView },
  { id: 'heatmap', group: '实时监控', label: '柳州全城热力图', sub: '百里柳江实时坐标探针', icon: 'map', perms: ['dashboard'], mount: mountHeatmapView },
  { id: 'ops', group: '游戏运营', label: '运维与发布控制', sub: '维护门禁 · 15 熔断开关 · 公告邮件', icon: 'ops', perms: ['ops', 'announcements', 'mails'], mount: mountOpsView },
  { id: 'players', group: '游戏运营', label: '玩家与邀请码 GM', sub: '桂B 市民档案 · 存档快照 · 裂变', icon: 'players', perms: ['players', 'players_mod', 'invites'], mount: mountPlayersView },
  { id: 'moderation', group: '游戏运营', label: '聊天安全与举报', sub: '世界频道巡检 · 热更新词库 · 工单', icon: 'shield', perms: ['moderation', 'moderation_read', 'chat', 'reports'], mount: mountModerationView },
  { id: 'world', group: '世界调控', label: '世界导演与排行榜', sub: '天时气象 · 经济倍率 · 寻宝与赛季', icon: 'globe', perms: ['world', 'economy', 'treasures', 'leaderboards'], mount: mountWorldView },
  { id: 'fireworks', group: '世界调控', label: '烟花导演台', sub: '多剧本排期 · 全参数编排 · 实时点放', icon: 'spark', perms: ['world'], mount: mountFireworksView },
  { id: 'map-annotations', group: '世界调控', label: '地图地名标注', sub: '小学/小区/地标 CRUD · 点选落点', icon: 'map', perms: ['map_annotations'], mount: mountMapAnnotationsView },
  { id: 'o2o', group: 'O2O 商业', label: '3D 广告与 O2O 商业', sub: '16 巨幕屏位 · 商户核销券 · 漏斗', icon: 'store', perms: ['o2o', 'ads', 'coupons', 'analytics'], mount: mountO2OView },
  { id: 'security', group: '系统安全', label: '管理员与审计日志', sub: '6 级 RBAC 权限 · 操作快照对比', icon: 'lock', perms: ['*', 'audit_read'], mount: mountSecurityView },
];

const LOGIN_RIVER_SVG = `
  <svg class="login-river-svg" viewBox="0 0 760 520" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M48 48 C155 155, 118 330, 260 398 C402 466, 560 402, 588 265 C616 128, 550 54, 712 22" stroke="#14181f" stroke-width="74" stroke-linecap="round" opacity="0.10"/>
    <path d="M48 48 C155 155, 118 330, 260 398 C402 466, 560 402, 588 265 C616 128, 550 54, 712 22" stroke="#14181f" stroke-width="64" stroke-linecap="round"/>
    <path d="M48 48 C155 155, 118 330, 260 398 C402 466, 560 402, 588 265 C616 128, 550 54, 712 22" stroke="#bfe9f7" stroke-width="56" stroke-linecap="round"/>
    <path d="M48 48 C155 155, 118 330, 260 398 C402 466, 560 402, 588 265 C616 128, 550 54, 712 22" stroke="#7cd4f0" stroke-width="40" stroke-linecap="round"/>
    <line x1="210" y1="330" x2="294" y2="438" stroke="#14181f" stroke-width="14" stroke-linecap="round"/>
    <line x1="210" y1="330" x2="294" y2="438" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/>
    <line x1="528" y1="240" x2="646" y2="270" stroke="#14181f" stroke-width="14" stroke-linecap="round"/>
    <line x1="528" y1="240" x2="646" y2="270" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/>
    <circle cx="380" cy="240" r="14" fill="#ccf73a" stroke="#14181f" stroke-width="4"/>
    <circle cx="515" cy="145" r="10" fill="#ff4d5a" stroke="#14181f" stroke-width="3.5"/>
    <circle cx="290" cy="272" r="9" fill="#00b894" stroke="#14181f" stroke-width="3.5"/>
  </svg>
`;

const root = document.getElementById('admin-root');
let currentAdmin = null;
let currentRouteId = 'dashboard';
let currentParams = {};
let activeViewHandle = null;
let liveSummary = { onlineTotal: null, maintenanceEnabled: false, openReportsCount: 0, buildVersion: '' };

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem(THEME_KEY, next); } catch {}
}

function initTheme() {
  let saved = 'light';
  try { saved = localStorage.getItem(THEME_KEY) || 'light'; } catch {}
  applyTheme(saved);
}

function parseHash() {
  const raw = (window.location.hash || '').replace(/^#\/?/, '');
  if (!raw) return { id: 'dashboard', params: {} };
  const [pathPart, qsPart] = raw.split('?');
  const id = (pathPart || 'dashboard').trim().toLowerCase();
  const params = {};
  if (qsPart) {
    const usp = new URLSearchParams(qsPart);
    for (const [k, v] of usp.entries()) params[k] = v;
  }
  return { id, params };
}

function setHash(id, params = {}) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') usp.set(k, String(v));
  }
  const qs = usp.toString();
  const target = `#/${id}${qs ? `?${qs}` : ''}`;
  if (window.location.hash !== target) {
    window.location.hash = target;
  }
}

function getAllowedNavItems(admin) {
  return NAV_ITEMS.filter((item) => {
    if (!admin) return false;
    if (item.id === 'security') {
      return admin.role === 'super_admin' || hasPermission(admin, 'audit_read');
    }
    return hasPermission(admin, item.perms);
  });
}

function cleanupActiveView() {
  if (activeViewHandle?.destroy) {
    try { activeViewHandle.destroy(); } catch {}
  }
  activeViewHandle = null;
}

// ---------- Branded Anime Neo-Pop Login Screen ----------
function renderLoginScreen(bannerMsg = '') {
  cleanupActiveView();
  currentAdmin = null;
  root.innerHTML = `
    <div class="login-shell">
      <div class="login-river-art">${LOGIN_RIVER_SVG}</div>
      <div class="login-corner-dots">
        <span class="lz-kbd lime">桂B</span>
        <span class="lz-kbd">LIUZHOU ONLINE</span>
        <span class="lz-kbd light">ANIME NEO-POP CONSOLE</span>
      </div>

      <div class="lz-shell login-card">
        <div class="login-card-ribbon">
          <div class="login-stamp"><span>桂B · 城主指挥台</span></div>
          <span class="lz-kbd">LIVEOPS v2</span>
        </div>

        <div class="login-card-inner">
          <div class="login-brand">
            <div class="login-brand-mark">${BRAND_EMBLEM_SVG}</div>
            <div>
              <h1>网上柳州 · <em>LIUZHOU ONLINE</em></h1>
              <p>城主运营指挥台 · 实景世界导演与 O2O 商业中枢</p>
            </div>
          </div>

          ${bannerMsg ? `<div class="danger-callout">${esc(bannerMsg)}</div>` : ''}

          <form class="stack-sm" data-login-form>
            <div class="field">
              <label class="field-label">管理员账号</label>
              <input type="text" class="input" name="username" required autocomplete="username" placeholder="请输入管理员用户名" />
            </div>
            <div class="field">
              <label class="field-label">登录密码</label>
              <input type="password" class="input" name="password" required autocomplete="current-password" placeholder="请输入登录密码" />
            </div>
            <div data-login-err style="color:var(--lz-coral-ink);font-size:12.5px;font-weight:800;display:none;"></div>
            <button type="submit" class="btn btn-primary btn-lg" style="width:100%;margin-top:6px;" data-login-btn>
              ${icon('shield', 'icon-sm')} 进入城主运营指挥台
            </button>
          </form>

          <div class="login-hint">
            <div style="color:var(--adm-text-muted);">请使用已授权的管理员账号与强口令登录；所有高危操作将自动记入审计日志。</div>
          </div>
        </div>
      </div>
    </div>
  `;

  const form = root.querySelector('[data-login-form]');
  const errEl = root.querySelector('[data-login-err]');
  const btn = root.querySelector('[data-login-btn]');
  const pwInput = form.querySelector('[name="password"]');
  setTimeout(() => pwInput.focus(), 40);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.style.display = 'none';
    btn.disabled = true;
    btn.textContent = '验证城主身份中...';
    const fd = new FormData(form);
    try {
      const res = await api.post('/api/admin/auth/login', {
        username: String(fd.get('username') || '').trim(),
        password: String(fd.get('password') || ''),
      }, { skipAuth: true });
      setAdminToken(res.token);
      currentAdmin = res.admin;
      toast(`欢迎回到指挥台，${currentAdmin.displayName || currentAdmin.username}`, 'success');
      renderAppShell();
      if (currentAdmin.mustChangePassword) {
        openChangePasswordModal({ forced: true });
      }
    } catch (err) {
      errEl.textContent = err.message || '账号或密码错误';
      errEl.style.display = 'block';
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('shield', 'icon-sm')} 进入城主运营指挥台`;
    }
  });
}

// ---------- Change Password Modal ----------
function openChangePasswordModal({ forced = false } = {}) {
  openModal({
    title: forced ? '首次登录必须修改初始密码' : '修改管理员登录密码',
    hazard: forced,
    closeOnBackdrop: !forced,
    bodyHtml: `
      ${forced ? `<div class="danger-callout">检测到当前账号正在使用默认初始密码，请立即设置强密码（至少 8 位）以保障线上运维安全。</div>` : ''}
      <form class="stack-sm" data-pw-form>
        <div class="field">
          <label class="field-label">当前密码</label>
          <input type="password" class="input" name="currentPassword" required autocomplete="current-password" />
        </div>
        <div class="field">
          <label class="field-label">新密码（至少 8 位）</label>
          <input type="password" class="input" name="newPassword" required minlength="8" autocomplete="new-password" />
        </div>
        <div class="field">
          <label class="field-label">确认新密码</label>
          <input type="password" class="input" name="confirmNewPassword" required minlength="8" autocomplete="new-password" />
        </div>
        <div data-pw-err style="color:var(--lz-coral-ink);font-size:12.5px;font-weight:800;display:none;"></div>
      </form>
    `,
    footerHtml: `
      ${forced ? '' : `<button type="button" class="btn btn-ghost" data-modal-close>取消</button>`}
      <button type="button" class="btn btn-primary" data-pw-save>确认修改密码</button>
    `,
    onMount: ({ el, close }) => {
      if (forced) {
        el.querySelector('[data-modal-close]')?.remove();
      }
      const form = el.querySelector('[data-pw-form]');
      const errEl = el.querySelector('[data-pw-err]');
      el.querySelector('[data-pw-save]').addEventListener('click', async () => {
        errEl.style.display = 'none';
        if (!form.reportValidity()) return;
        const fd = new FormData(form);
        const cur = String(fd.get('currentPassword') || '');
        const next = String(fd.get('newPassword') || '');
        const next2 = String(fd.get('confirmNewPassword') || '');
        if (next.length < 8) {
          errEl.textContent = '新密码长度不能少于 8 位';
          errEl.style.display = 'block';
          return;
        }
        if (next !== next2) {
          errEl.textContent = '两次输入的新密码不一致';
          errEl.style.display = 'block';
          return;
        }
        try {
          await api.post('/api/admin/auth/change-password', { currentPassword: cur, newPassword: next });
          if (currentAdmin) currentAdmin.mustChangePassword = false;
          root.querySelector('[data-must-change-banner]')?.remove();
          toast('密码已更新，请牢记新密码', 'success');
          close();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
        }
      });
    },
  });
}

// ---------- Authenticated Command Shell ----------
function renderAppShell() {
  const allowed = getAllowedNavItems(currentAdmin);
  const parsed = parseHash();
  const initialNav = allowed.find((n) => n.id === parsed.id) || allowed[0];
  currentRouteId = initialNav ? initialNav.id : 'dashboard';
  currentParams = parsed.params || {};

  const groups = [];
  for (const item of allowed) {
    let g = groups.find((x) => x.name === item.group);
    if (!g) {
      g = { name: item.group, items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }

  const displayName = currentAdmin.displayName || currentAdmin.username || '柳州城主';
  const initials = String(displayName).slice(0, 2).toUpperCase();
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

  root.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-backdrop" data-sb-backdrop></div>
      <aside class="sidebar" data-sidebar>
        <div class="sidebar-head">
          <div class="sidebar-logo">${BRAND_EMBLEM_SVG}</div>
          <div class="sidebar-brand-copy">
            <div class="sidebar-title-row">
              <span class="sidebar-title">网上柳州 指挥台</span>
              <span class="lz-kbd">LIVEOPS</span>
            </div>
            <div class="sidebar-sub">桂B · 城主运营中枢</div>
          </div>
        </div>

        <nav class="sidebar-nav" data-sidebar-nav>
          ${groups.map((g) => `
            <div class="nav-group-label">${esc(g.name)}</div>
            ${g.items.map((item) => `
              <button type="button" class="nav-item ${item.id === currentRouteId ? 'active' : ''}" data-nav="${item.id}">
                ${icon(item.icon)}
                <span>${esc(item.label)}</span>
                ${item.id === 'moderation' ? `<span class="nav-badge" data-nav-reports-badge style="display:none;">0</span>` : ''}
              </button>
            `).join('')}
          `).join('')}
        </nav>

        <div class="sidebar-foot">
          <div class="admin-profile-card">
            <div class="admin-profile-row">
              <div class="admin-avatar">${esc(initials)}</div>
              <div class="admin-profile-meta">
                <div class="admin-profile-name">${esc(displayName)}</div>
                <div style="margin-top:3px;">${roleBadge(currentAdmin.role)}</div>
              </div>
            </div>
            <div class="admin-profile-actions">
              <button type="button" class="sidebar-foot-btn" data-btn-chpw>${icon('key', 'icon-sm')} 改密</button>
              <button type="button" class="sidebar-foot-btn danger" data-btn-logout>${icon('logout', 'icon-sm')} 退出</button>
            </div>
          </div>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <button type="button" class="menu-toggle" data-menu-toggle aria-label="展开菜单">${icon('menu')}</button>
            <div class="page-title-wrap">
              <h2 class="page-title" data-page-title>${esc(initialNav?.label || '实时监控大盘')}</h2>
              <span class="page-subtitle-pill" data-page-sub>${esc(initialNav?.sub || 'LIUZHOU ONLINE')}</span>
            </div>
          </div>
          <div class="topbar-right">
            <span class="maint-chip" data-top-maint style="display:none;">${icon('lock', 'icon-sm')} 维护锁屏中</span>
            <span class="live-chip" data-top-ccu style="display:none;"><i class="live-dot"></i> <span data-top-ccu-val>在线 0</span></span>
            <span class="lz-kbd" data-top-build title="当前服务端构建版本">LIVE</span>
            <button type="button" class="btn btn-sm btn-ghost" data-top-refresh>${icon('refresh', 'icon-sm')} 刷新</button>
            <button type="button" class="btn btn-sm btn-ghost" data-top-theme title="切换晴空潮玩 / 暗墨漫格主题">
              ${icon(isDark ? 'sun' : 'moon', 'icon-sm')}
              <span data-theme-label>${isDark ? '晴空潮玩' : '暗墨漫格'}</span>
            </button>
          </div>
        </header>

        <main class="workspace">
          ${currentAdmin.mustChangePassword ? `
            <div class="must-change-banner" data-must-change-banner>
              <div class="row" style="gap:8px;">
                <span class="pill pill-danger">安全提醒</span>
                <strong>当前管理员账号仍在使用默认初始密码，请尽快修改为强密码。</strong>
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-banner-chpw>立即修改密码</button>
            </div>
          ` : ''}
          <div data-view-host></div>
        </main>
      </div>
    </div>
  `;

  const sidebar = root.querySelector('[data-sidebar]');
  const backdrop = root.querySelector('[data-sb-backdrop]');
  const closeMobileSidebar = () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('open');
  };

  root.querySelector('[data-menu-toggle]').addEventListener('click', () => {
    sidebar.classList.toggle('open');
    backdrop.classList.toggle('open');
  });
  backdrop.addEventListener('click', closeMobileSidebar);

  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeMobileSidebar();
      navigate(btn.dataset.nav, {});
    });
  });

  root.querySelector('[data-top-refresh]').addEventListener('click', () => {
    activeViewHandle?.refresh?.();
  });

  const themeBtn = root.querySelector('[data-top-theme]');
  themeBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    themeBtn.innerHTML = `${icon(next === 'dark' ? 'sun' : 'moon', 'icon-sm')}<span data-theme-label>${next === 'dark' ? '晴空潮玩' : '暗墨漫格'}</span>`;
    activeViewHandle?.refresh?.();
  });

  root.querySelector('[data-btn-chpw]').addEventListener('click', () => openChangePasswordModal({ forced: false }));
  root.querySelector('[data-banner-chpw]')?.addEventListener('click', () => openChangePasswordModal({ forced: false }));

  root.querySelector('[data-btn-logout]').addEventListener('click', async () => {
    try { await api.post('/api/admin/auth/logout', {}); } catch {}
    clearAdminToken();
    toast('已安全退出指挥台', 'info');
    renderLoginScreen();
  });

  mountRoute(currentRouteId, currentParams);
  refreshHeaderLiveChip();
}

function updateLiveHeader(patch = {}) {
  liveSummary = { ...liveSummary, ...patch };
  const ccuEl = root.querySelector('[data-top-ccu]');
  const ccuVal = root.querySelector('[data-top-ccu-val]');
  const maintEl = root.querySelector('[data-top-maint]');
  const repBadge = root.querySelector('[data-nav-reports-badge]');
  const buildEl = root.querySelector('[data-top-build]');

  if (ccuEl && ccuVal && liveSummary.onlineTotal !== null && liveSummary.onlineTotal !== undefined) {
    ccuEl.style.display = 'inline-flex';
    ccuVal.textContent = `在线 ${fmtNum(liveSummary.onlineTotal)}`;
  }
  if (maintEl) {
    maintEl.style.display = liveSummary.maintenanceEnabled ? 'inline-flex' : 'none';
  }
  if (buildEl && liveSummary.buildVersion) {
    buildEl.textContent = String(liveSummary.buildVersion);
  }
  if (repBadge) {
    const cnt = Number(liveSummary.openReportsCount) || 0;
    repBadge.style.display = cnt > 0 ? 'inline-block' : 'none';
    repBadge.textContent = cnt > 99 ? '99+' : String(cnt);
  }
}

async function refreshHeaderLiveChip() {
  if (!currentAdmin) return;
  try {
    const res = await api.get('/api/admin/dashboard');
    updateLiveHeader({
      onlineTotal: Number(res.live?.onlineTotal) || 0,
      maintenanceEnabled: Boolean(res.live?.maintenanceEnabled),
      openReportsCount: Number(res.openReportsCount) || 0,
      buildVersion: res.buildVersion || 'dev',
    });
  } catch {
    // non-fatal
  }
}

function navigate(routeId, params = {}) {
  const allowed = getAllowedNavItems(currentAdmin);
  const target = allowed.find((n) => n.id === routeId) || allowed[0];
  if (!target) return;
  currentRouteId = target.id;
  currentParams = params || {};
  setHash(target.id, currentParams);
  mountRoute(target.id, currentParams);
}

function mountRoute(routeId, params = {}) {
  const allowed = getAllowedNavItems(currentAdmin);
  const item = allowed.find((n) => n.id === routeId) || allowed[0];
  if (!item) return;

  currentRouteId = item.id;
  currentParams = params || {};

  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === item.id);
  });
  const titleEl = root.querySelector('[data-page-title]');
  if (titleEl) titleEl.textContent = item.label;
  const subEl = root.querySelector('[data-page-sub]');
  if (subEl) subEl.textContent = item.sub || '';

  const host = root.querySelector('[data-view-host]');
  if (!host) return;
  cleanupActiveView();
  host.innerHTML = '';

  activeViewHandle = item.mount(host, {
    admin: currentAdmin,
    params: currentParams,
    navigate,
    updateLiveHeader,
  });
}

// ---------- Bootstrap ----------
async function bootstrap() {
  initTheme();
  setConfirmPromptHandler(showHighRiskConfirmModal);
  setUnauthorizedHandler(() => {
    if (currentAdmin) {
      renderLoginScreen('登录会话已失效或在其他端被撤销，请重新登录。');
    }
  });

  window.addEventListener('hashchange', () => {
    if (!currentAdmin) return;
    const { id, params } = parseHash();
    if (id !== currentRouteId || JSON.stringify(params) !== JSON.stringify(currentParams)) {
      mountRoute(id, params);
    }
  });

  const token = getAdminToken();
  if (!token) {
    renderLoginScreen();
    return;
  }

  root.innerHTML = `
    <div class="login-shell">
      <div class="lz-shell" style="padding:20px 28px;display:flex;align-items:center;gap:12px;">
        <span class="lz-kbd lime">LIVEOPS</span>
        <strong>正在校验城主指挥台会话...</strong>
      </div>
    </div>
  `;
  try {
    const res = await api.get('/api/admin/auth/me');
    currentAdmin = res.admin;
    renderAppShell();
    if (currentAdmin.mustChangePassword) {
      openChangePasswordModal({ forced: true });
    }
  } catch {
    clearAdminToken();
    renderLoginScreen();
  }
}

bootstrap();
