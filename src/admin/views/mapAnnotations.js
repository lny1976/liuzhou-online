/**
 * Module 9: 地图地名标注管理 (Map Place-Name Annotation Studio)
 * 与《网上柳州》M 大地图共用同一套 Scheme A 底图与坐标基准：
 *  - 管理员登录 / RBAC 权限（map_annotations 只读、map_annotations_edit 写入）
 *  - 点选底图拾取坐标，新增 / 编辑 / 删除小学、小区、地标等名称标注
 *  - 全量操作审计、坐标范围校验、零重叠预览
 */

import { api } from '../api.js';
import { esc, hasPermission, icon, openModal, toast } from '../ui.js';

const CATEGORY_META = Object.freeze({
  primary_school: { label: '小学', color: '#f59e0b', badge: 'pill-warning' },
  middle_school: { label: '中学', color: '#ea580c', badge: 'pill-warning' },
  residential: { label: '小区', color: '#2563eb', badge: 'pill-info' },
  landmark: { label: '地标', color: '#00b894', badge: 'pill-success' },
  park: { label: '公园', color: '#16a34a', badge: 'pill-success' },
  mall: { label: '商圈', color: '#8b5cf6', badge: 'pill-info' },
  hospital: { label: '医院', color: '#ef4444', badge: 'pill-danger' },
  other: { label: '其他', color: '#64748b', badge: 'pill-neutral' },
});

const DEFAULT_BOUNDS = Object.freeze({ minX: -4800, maxX: 4800, minZ: -4800, maxZ: 4800 });

function mapCategory(cat) {
  return CATEGORY_META[cat] || CATEGORY_META.other;
}

export function mountMapAnnotationsView(container, ctx) {
  let disposed = false;
  const canEdit = hasPermission(ctx.admin, 'map_annotations_edit');
  let allItems = [];
  let filtered = [];
  let bounds = DEFAULT_BOUNDS;
  let baseSpec = null;
  let baseImage = null;
  let selectedId = '';
  let pickTarget = null; // { x, z } 点击地图后待填入表单的坐标
  let filters = { q: '', category: '', visible: '' };
  let showAll = false;

  container.innerHTML = `
    <div class="stack-md">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">${icon('map')} 全城地名标注管理与点选落点</h3>
            <p class="card-subtitle">管理游戏 M 大地图上的小学、小区与地标名称；在左侧底图点击可精确拾取坐标，保存后实时同步给全部玩家${canEdit ? '' : '（当前角色为只读权限）'}</p>
          </div>
          <div class="row" style="gap:8px;">
            <span class="lz-kbd lime" data-ann-count>—</span>
            ${canEdit ? `<button type="button" class="btn btn-sm btn-primary" data-ann-new>${icon('plus', 'icon-sm')} 新增地名标注</button>` : ''}
          </div>
        </div>
        <div class="card-body">
          <div class="form-grid" style="grid-template-columns: 1.4fr 1fr 1fr auto; align-items: end; gap: 10px;">
            <div class="field">
              <label class="field-label">搜索地名 / 片区 / 备注</label>
              <input type="search" class="input" data-ann-q placeholder="如 银山小学、龙潭小区、航鹰大道" />
            </div>
            <div class="field">
              <label class="field-label">类别</label>
              <select class="select" data-ann-cat>
                <option value="">全部类别</option>
                ${Object.entries(CATEGORY_META).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field-label">显示状态</label>
              <select class="select" data-ann-vis>
                <option value="">全部状态</option>
                <option value="1">显示中</option>
                <option value="0">已隐藏</option>
              </select>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-ann-reset>${icon('refresh', 'icon-sm')} 重置</button>
          </div>
        </div>
      </div>

      <div class="ann-layout" style="display:grid;grid-template-columns:minmax(320px,0.95fr) minmax(380px,1.05fr);gap:14px;align-items:start;">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">${icon('compass')} 标注落点预览</h3>
              <p class="card-subtitle">点击底图可拾取 (X, Z) 坐标；圆点颜色对应类别，悬停查看名称</p>
            </div>
            <span class="lz-kbd" data-ann-coord>X — / Z —</span>
          </div>
          <div class="card-body" style="padding:10px;">
            <canvas data-ann-canvas style="width:100%;aspect-ratio:1/1;display:block;border-radius:10px;background:#e6edf2;cursor:${canEdit ? 'crosshair' : 'default'};"></canvas>
            <div class="row" style="gap:8px;justify-content:space-between;margin-top:8px;flex-wrap:wrap;">
              <span class="mono" style="font-size:11px;color:var(--adm-text-muted);" data-ann-bounds>—</span>
              <span class="mono" style="font-size:11px;color:var(--adm-text-muted);">Scheme A · 9.6km × 9.6km</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">${icon('database')} 地名标注清单</h3>
              <p class="card-subtitle" data-ann-summary>加载中...</p>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" data-ann-toggle-all>展开全部</button>
          </div>
          <div class="card-body" style="padding:0;">
            <div data-ann-list style="max-height:620px;overflow:auto;"><div class="loading-line">加载地名标注...</div></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const canvas = container.querySelector('[data-ann-canvas]');
  const listEl = container.querySelector('[data-ann-list]');
  const countEl = container.querySelector('[data-ann-count]');
  const coordEl = container.querySelector('[data-ann-coord]');
  const boundsEl = container.querySelector('[data-ann-bounds]');
  const summaryEl = container.querySelector('[data-ann-summary]');
  const qEl = container.querySelector('[data-ann-q]');
  const catEl = container.querySelector('[data-ann-cat]');
  const visEl = container.querySelector('[data-ann-vis]');
  const toggleAllBtn = container.querySelector('[data-ann-toggle-all]');

  function applyFilters() {
    const q = filters.q.trim().toLowerCase();
    filtered = allItems.filter((a) => {
      if (filters.category && a.category !== filters.category) return false;
      if (filters.visible === '1' && !a.visible) return false;
      if (filters.visible === '0' && a.visible) return false;
      if (!q) return true;
      return `${a.name} ${a.district || ''} ${a.note || ''}`.toLowerCase().includes(q);
    });
    renderList();
    drawMap();
  }

  function renderList() {
    const shown = showAll ? filtered : filtered.slice(0, 120);
    const catStats = {};
    for (const a of allItems) catStats[a.category] = (catStats[a.category] || 0) + 1;
    countEl.textContent = `${allItems.length} 处标注`;
    summaryEl.textContent = `显示 ${shown.length}/${filtered.length} 条 · 共 ${allItems.length} 条（小学 ${catStats.primary_school || 0} · 小区 ${catStats.residential || 0}）`;
    toggleAllBtn.textContent = showAll ? '仅显示前 120 条' : `展开全部 (${filtered.length})`;

    if (!shown.length) {
      listEl.innerHTML = `<div class="empty-state">没有匹配的地名标注，试试调整筛选条件或新增一条</div>`;
      return;
    }
    listEl.innerHTML = `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>地名 / 类别</th><th>坐标 (X, Z)</th><th>片区 / 备注</th><th>状态</th>${canEdit ? '<th style="text-align:right;">管理</th>' : ''}</tr></thead>
          <tbody>
            ${shown.map((a) => {
              const m = mapCategory(a.category);
              const isSel = selectedId === a.id;
              return `<tr data-row-id="${esc(a.id)}" style="${isSel ? 'background:var(--adm-accent-soft);' : ''}">
                <td>
                  <div class="row" style="gap:6px;">
                    <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${m.color};flex:none;"></span>
                    <strong>${esc(a.name)}</strong>
                  </div>
                  <div style="margin-top:3px;"><span class="pill ${m.badge}">${m.label}</span>${a.source && a.source !== 'admin' ? '<span class="lz-kbd light" style="margin-left:4px;">实测</span>' : ''}</div>
                </td>
                <td class="mono" style="font-size:11px;white-space:nowrap;">${Number(a.x).toFixed(1)}, ${Number(a.z).toFixed(1)}</td>
                <td style="font-size:11px;max-width:180px;color:var(--adm-text-muted);">${esc([a.district, a.note].filter(Boolean).join(' · ') || '—')}</td>
                <td>${a.visible ? '<span class="pill pill-success">显示</span>' : '<span class="pill pill-neutral">隐藏</span>'}</td>
                ${canEdit ? `<td style="text-align:right;white-space:nowrap;">
                  <button type="button" class="btn btn-xs btn-ghost" data-ann-edit="${esc(a.id)}">编辑</button>
                  <button type="button" class="btn btn-xs btn-danger" data-ann-del="${esc(a.id)}">删除</button>
                </td>` : ''}
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    listEl.querySelectorAll('[data-row-id]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        selectedId = tr.dataset.rowId;
        renderList();
        drawMap();
      });
    });
    listEl.querySelectorAll('[data-ann-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = allItems.find((x) => x.id === btn.dataset.annEdit);
        if (a) openAnnotationModal(a);
      });
    });
    listEl.querySelectorAll('[data-ann-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = allItems.find((x) => x.id === btn.dataset.annDel);
        if (a) confirmDelete(a);
      });
    });
  }

  function worldToCanvas(x, z, rect) {
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const pad = 8;
    const s = Math.min((rect.width - pad * 2) / spanX, (rect.height - pad * 2) / spanZ);
    const ox = (rect.width - spanX * s) / 2;
    const oy = (rect.height - spanZ * s) / 2;
    return {
      sx: ox + (x - bounds.minX) * s,
      sy: oy + (z - bounds.minZ) * s,
      ox, oy, s,
    };
  }

  function canvasToWorld(sx, sy, rect) {
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const pad = 8;
    const s = Math.min((rect.width - pad * 2) / spanX, (rect.height - pad * 2) / spanZ);
    const ox = (rect.width - spanX * s) / 2;
    const oy = (rect.height - spanZ * s) / 2;
    return {
      x: Math.round(((sx - ox) / s + bounds.minX) * 10) / 10,
      z: Math.round(((sy - oy) / s + bounds.minZ) * 10) / 10,
    };
  }

  function drawMap() {
    if (!canvas || disposed) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width;
    const H = rect.height;
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const s = Math.min((W - 16) / spanX, (H - 16) / spanZ);
    const ox = (W - spanX * s) / 2;
    const oy = (H - spanZ * s) / 2;
    const mapW = spanX * s;
    const mapH = spanZ * s;

    ctx.fillStyle = '#e6edf2';
    ctx.fillRect(0, 0, W, H);
    if (baseImage && baseImage.complete && baseImage.naturalWidth) {
      ctx.drawImage(baseImage, ox, oy, mapW, mapH);
    } else {
      ctx.fillStyle = '#f5f7f3';
      ctx.fillRect(ox, oy, mapW, mapH);
    }
    ctx.strokeStyle = 'rgba(20, 24, 31, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox, oy, mapW, mapH);

    // 1km 网格与坐标刻度
    ctx.strokeStyle = 'rgba(20, 24, 31, 0.08)';
    ctx.lineWidth = 1;
    ctx.font = '9px monospace';
    ctx.fillStyle = 'rgba(20, 24, 31, 0.45)';
    for (let gx = Math.ceil(bounds.minX / 1000) * 1000; gx <= bounds.maxX; gx += 1000) {
      const sx = ox + (gx - bounds.minX) * s;
      ctx.beginPath(); ctx.moveTo(sx, oy); ctx.lineTo(sx, oy + mapH); ctx.stroke();
      ctx.fillText(`${gx / 1000}km`, sx + 2, oy + mapH - 3);
    }
    for (let gz = Math.ceil(bounds.minZ / 1000) * 1000; gz <= bounds.maxZ; gz += 1000) {
      const sy = oy + (gz - bounds.minZ) * s;
      ctx.beginPath(); ctx.moveTo(ox, sy); ctx.lineTo(ox + mapW, sy); ctx.stroke();
      ctx.fillText(`${gz / 1000}km`, ox + 3, sy - 2);
    }

    // 标注点位
    for (const a of filtered) {
      const { sx, sy } = worldToCanvas(a.x, a.z, rect);
      if (sx < ox || sx > ox + mapW || sy < oy || sy > oy + mapH) continue;
      const cat = mapCategory(a.category);
      const isSel = selectedId === a.id;
      const r = isSel ? 6 : (a.category.endsWith('school') ? 4.5 : 3.5);
      ctx.beginPath();
      ctx.arc(sx, sy, r + 1.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = a.visible ? cat.color : '#94a3b8';
      ctx.fill();
      if (isSel) {
        ctx.strokeStyle = '#14181f';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      if (filtered.length <= 80 || isSel) {
        ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
        const label = a.name.slice(0, 10);
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillRect(sx + r + 3, sy - 7, tw + 6, 13);
        ctx.fillStyle = '#14181f';
        ctx.fillText(label, sx + r + 6, sy + 3);
      }
    }
    if (pickTarget) {
      const { sx, sy } = worldToCanvas(pickTarget.x, pickTarget.z, rect);
      ctx.strokeStyle = '#ff4d5a';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx, sy, 9, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(sx - 13, sy); ctx.lineTo(sx + 13, sy); ctx.moveTo(sx, sy - 13); ctx.lineTo(sx, sy + 13); ctx.stroke();
    }
  }

  function openAnnotationModal(existing = null) {
    const a = existing || { name: '', category: 'primary_school', x: 0, z: 0, district: '', note: '', priority: 580, visible: true };
    // 新增时若已在底图点选坐标，直接采用该落点；编辑既有标注时保留原坐标。
    const picked = !existing && pickTarget ? pickTarget : null;
    const initialX = picked ? picked.x : a.x;
    const initialZ = picked ? picked.z : a.z;
    openModal({
      title: existing ? `编辑地名标注 · ${a.name}` : '新增地图地名标注',
      bodyHtml: `
        <form class="stack-sm" data-ann-form>
          <div class="form-grid">
            <div class="field">
              <label class="field-label">地点名称（必填，地图上显示）</label>
              <input type="text" class="input" name="name" required maxlength="60" value="${esc(a.name)}" placeholder="如 柳州市银山小学 / 龙潭小区" />
            </div>
            <div class="field">
              <label class="field-label">类别</label>
              <select class="select" name="category">
                ${Object.entries(CATEGORY_META).map(([k, m]) => `<option value="${k}" ${a.category === k ? 'selected' : ''}>${m.label}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field-label">世界坐标 X（东+，${bounds.minX} ~ ${bounds.maxX}）</label>
              <input type="number" step="0.1" class="input mono" name="x" required value="${initialX}" />
            </div>
            <div class="field">
              <label class="field-label">世界坐标 Z（南+，${bounds.minZ} ~ ${bounds.maxZ}）</label>
              <input type="number" step="0.1" class="input mono" name="z" required value="${initialZ}" />
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field-label">所属片区（可选）</label>
              <input type="text" class="input" name="district" maxlength="40" value="${esc(a.district || '')}" placeholder="如 柳南区 / 鱼峰区" />
            </div>
            <div class="field">
              <label class="field-label">显示优先级（400~760）</label>
              <input type="number" step="10" class="input mono" name="priority" min="400" max="760" value="${a.priority || 580}" />
            </div>
          </div>
          <div class="field">
            <label class="field-label">备注 / 地址（可选）</label>
            <input type="text" class="input" name="note" maxlength="200" value="${esc(a.note || '')}" placeholder="如 航生路11号 · 公办小学" />
          </div>
          <label class="switch"><input type="checkbox" name="visible" ${a.visible ? 'checked' : ''} /><span class="switch-track"></span><span>在地图上显示此标注</span></label>
          <p class="card-subtitle">提示：可先关闭弹窗，在左侧底图点击拾取坐标后再点「新增地名标注」。</p>
        </form>
      `,
      footerHtml: `<button type="button" class="btn btn-ghost" data-modal-close>取消</button><button type="button" class="btn btn-primary" data-ann-save>${existing ? '保存修改' : '创建标注'}</button>`,
      onMount: ({ el, close }) => {
        const form = el.querySelector('[data-ann-form]');
        el.querySelector('[data-ann-save]').addEventListener('click', async () => {
          if (!form.reportValidity()) return;
          const fd = new FormData(form);
          const body = {
            name: String(fd.get('name') || '').trim(),
            category: String(fd.get('category') || 'residential'),
            x: Number(fd.get('x')),
            z: Number(fd.get('z')),
            district: String(fd.get('district') || '').trim(),
            note: String(fd.get('note') || '').trim(),
            priority: Number(fd.get('priority') || 580),
            visible: form.querySelector('[name="visible"]').checked,
          };
          if (!Number.isFinite(body.x) || !Number.isFinite(body.z)) {
            toast('请输入有效坐标', 'warning');
            return;
          }
          try {
            const res = existing
              ? await api.patch(`/api/admin/map/annotations/${encodeURIComponent(existing.id)}`, body)
              : await api.post('/api/admin/map/annotations', body);
            close();
            toast(existing ? '地名标注已更新并同步至地图' : '地名标注已创建并同步至地图', 'success');
            pickTarget = null;
            selectedId = res.annotation?.id || selectedId;
            await load();
          } catch (err) {
            toast(err.message || '保存失败', 'danger');
          }
        });
      },
    });
  }

  async function confirmDelete(a) {
    openModal({
      title: `删除地名标注 · ${a.name}`,
      bodyHtml: `<div class="danger-callout">确认从全城地图中删除「${esc(a.name)}」吗？此操作会写入审计日志，并立即同步给所有在线玩家。</div>`,
      footerHtml: `<button type="button" class="btn btn-ghost" data-modal-close>取消</button><button type="button" class="btn btn-danger" data-ann-confirm-del>确认删除</button>`,
      onMount: ({ el, close }) => {
        el.querySelector('[data-ann-confirm-del]').addEventListener('click', async () => {
          try {
            await api.del(`/api/admin/map/annotations/${encodeURIComponent(a.id)}`);
            close();
            toast(`已删除「${a.name}」`, 'success');
            if (selectedId === a.id) selectedId = '';
            await load();
          } catch (err) {
            toast(err.message || '删除失败', 'danger');
          }
        });
      },
    });
  }

  async function loadBaseSpec() {
    try {
      const res = await fetch('/public/textures/ui/liuzhou-city-map-base.json');
      if (res.ok) baseSpec = await res.json();
      if (baseSpec?.bounds) bounds = baseSpec.bounds;
      if (baseSpec?.variants?.mobile?.url) {
        baseImage = new Image();
        baseImage.onload = () => drawMap();
        baseImage.src = baseSpec.variants.mobile.url;
      }
    } catch {}
    boundsEl.textContent = `X[${bounds.minX}..${bounds.maxX}] Z[${bounds.minZ}..${bounds.maxZ}]`;
  }

  async function load() {
    try {
      const res = await api.get('/api/admin/map/annotations', { limit: 2000 });
      if (disposed) return;
      allItems = res.items || [];
      if (res.bounds) bounds = res.bounds;
      applyFilters();
    } catch (err) {
      if (disposed) return;
      listEl.innerHTML = `<div class="empty-state">加载地名标注失败：${esc(err.message)}</div>`;
    }
  }

  // 事件绑定
  let searchTimer = null;
  qEl.addEventListener('input', () => {
    filters.q = qEl.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyFilters, 120);
  });
  catEl.addEventListener('change', () => { filters.category = catEl.value; applyFilters(); });
  visEl.addEventListener('change', () => { filters.visible = visEl.value; applyFilters(); });
  container.querySelector('[data-ann-reset]').addEventListener('click', () => {
    filters = { q: '', category: '', visible: '' };
    qEl.value = ''; catEl.value = ''; visEl.value = '';
    applyFilters();
  });
  toggleAllBtn.addEventListener('click', () => { showAll = !showAll; renderList(); });
  container.querySelector('[data-ann-new]')?.addEventListener('click', () => openAnnotationModal(null));

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const pos = canvasToWorld(e.clientX - rect.left, e.clientY - rect.top, rect);
    if (pos.x >= bounds.minX && pos.x <= bounds.maxX && pos.z >= bounds.minZ && pos.z <= bounds.maxZ) {
      coordEl.textContent = `X ${pos.x.toFixed(1)} / Z ${pos.z.toFixed(1)}`;
    }
  });
  canvas.addEventListener('click', (e) => {
    if (!canEdit) return;
    const rect = canvas.getBoundingClientRect();
    const pos = canvasToWorld(e.clientX - rect.left, e.clientY - rect.top, rect);
    if (pos.x < bounds.minX || pos.x > bounds.maxX || pos.z < bounds.minZ || pos.z > bounds.maxZ) return;
    pickTarget = pos;
    coordEl.textContent = `X ${pos.x.toFixed(1)} / Z ${pos.z.toFixed(1)}`;
    drawMap();
    toast(`已拾取坐标 (${pos.x}, ${pos.z})，点击「新增地名标注」即可填入`, 'info');
  });

  const onResize = () => drawMap();
  window.addEventListener('resize', onResize);

  loadBaseSpec().then(() => load());

  return {
    destroy() {
      disposed = true;
      window.removeEventListener('resize', onResize);
    },
  };
}
