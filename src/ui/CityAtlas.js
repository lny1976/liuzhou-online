import { PLINTH_BOUNDS } from '../map/MapBounds.js';

// 视野、手势和标记布局一律用 CSS 像素。只有在实际绘图和命中测试时才换算设备像素。
export const MAX_ATLAS_SCALE = 2.4;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const B = PLINTH_BOUNDS;
const cityWidth = B.maxX - B.minX;
const cityHeight = B.maxZ - B.minZ;

export function wholeCityView(width, height) {
  const padding = Math.min(30, Math.min(width, height) * 0.05);
  return {
    cx: (B.maxX + B.minX) / 2,
    cz: (B.maxZ + B.minZ) / 2,
    scale: Math.min((width - 2 * padding) / cityWidth, (height - 2 * padding) / cityHeight),
  };
}

export function boundAtlasView(view, width, height) {
  const city = wholeCityView(width, height);
  const scale = clamp(view.scale, city.scale, MAX_ATLAS_SCALE);
  if (scale <= city.scale + 1e-7) return city;
  // 缩放时留出边缘地点名称和控件的空间，禁止整张地图被拖出屏幕。
  const xRange = Math.max(0, cityWidth / 2 - width * 0.35 / scale);
  const zRange = Math.max(0, cityHeight / 2 - height * 0.32 / scale);
  return {
    cx: clamp(view.cx, city.cx - xRange, city.cx + xRange),
    cz: clamp(view.cz, city.cz - zRange, city.cz + zRange),
    scale,
  };
}

export function fitAtlasItems(items, width, height, maxScale = 1.12) {
  if (!items.length) return wholeCityView(width, height);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const { x, z } of items) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const scale = Math.min(
    maxScale,
    (width - Math.min(164, width * 0.42)) / Math.max(1, maxX - minX),
    (height - Math.min(138, height * 0.41)) / Math.max(1, maxZ - minZ)
  );
  return boundAtlasView({ cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, scale }, width, height);
}

export function zoomAtlasAt(view, width, height, x, y, newScale, startX = x, startY = y) {
  const scale = clamp(newScale, wholeCityView(width, height).scale, MAX_ATLAS_SCALE);
  return boundAtlasView({
    cx: view.cx + (startX - width / 2) / view.scale - (x - width / 2) / scale,
    cz: view.cz + (startY - height / 2) / view.scale - (y - height / 2) / scale,
    scale,
  }, width, height);
}

// 列表先显示要找的项目，片区放在距离旁。详情和导航仍以原始地点全称为准。
export function atlasCaption(item) {
  // 小屏会把本部和分校截成同一段文字。列表与图钉用校方简称，详情与导航保留全称。
  if (item.isSchool && item.shortName) return { title: item.shortName, sub: item.subLabel };
  if (item.id === 'crafted-luobozhou-sunset-bar') {
    return { title: '萝卜洲登船码头', sub: '滨江东路 · 市区航站楼', label: '登船码头' };
  }
  if (item.isSpeedTrap) {
    const title = item.name.replace(/^测速\s*·\s*/, '');
    return { title, label: title, sub: item.subLabel };
  }
  if (item.isPlaySpot && !item.isO2OMerchant) {
    const [area, project] = item.name.split(/\s*·\s*/);
    if (project) {
      const title = item.shortLabel || project;
      return { title, sub: area, label: title };
    }
  }
  return { title: item.name, sub: item.subLabel };
}

const normalize = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s·•()、/]/g, '');

export function filterAtlasItems(items, category, query) {
  const words = String(query || '').trim().split(/\s+/).map(normalize).filter(Boolean);
  const exact = words.join('');
  const scores = exact ? new Map() : null;
  const result = items.filter((a) => {
    if (category !== 'all' && category !== a.category) return false;
    if (!words.length) return true;
    // 可见标题也参与匹配。「萝卜洲登船码头」比说明中提到登船码头的游艇点优先。
    const names = [normalize(a.name), normalize(atlasCaption(a).title)];
    const terms = [...names, ...[a.shortName, a.shortLabel, a.badgeText, a.subLabel, a.searchText].map(normalize)];
    if (!words.every((word) => terms.some((s) => s.includes(word)))) return false;
    scores.set(a, names.includes(exact) ? 2 : names.some((s) => s.includes(exact)) ? 1 : 0);
    return true;
  });
  return result.sort((a, b) => {
    if (exact) {
      const byName = scores.get(b) - scores.get(a);
      if (byName) return byName;
    }
    return a.dist - b.dist;
  });
}

// 与底图共用实测桥轴。公路桥导航只指向较近的桥头，铁路桥仅可查看。
export function bridgePlaces(bridges, player) {
  return bridges.map(({ id, name, ax, az, bx, bz, kind }) => {
    const a = Math.hypot(ax - player.x, az - player.z);
    const b = Math.hypot(bx - player.x, bz - player.z);
    const rail = kind === 'rail';
    const x = (ax + bx) / 2, z = (az + bz) / 2;
    // 轴线在壶东大桥等处是中央分隔带。8 座公路桥两端均在沿进桥方向右侧 5 米处接上车道。
    const length = Math.hypot(bx - ax, bz - az);
    const right = (a < b ? 5 : -5) / (length || 1);
    const navPoint = rail ? null : {
      x: (a < b ? ax : bx) - (bz - az) * right,
      z: (a < b ? az : bz) + (bx - ax) * right,
    };
    return {
      key: 'bridge:' + id, name, x, z, type: 'bridge', category: 'bridge', canTeleport: false,
      navLabel: name + ' · 桥头',
      dist: Math.hypot((navPoint?.x ?? x) - player.x, (navPoint?.z ?? z) - player.z),
      navPoint,
      badgeText: rail ? '铁路' : '桥梁', badgeClass: 'bridge',
      subLabel: '跨江 ' + Math.round(length) + ' m · ' + (rail ? '铁路桥，仅供定位' : '导航至较近桥头'),
      searchText: '过江 跨江 大桥 桥梁 ' + (rail ? '铁路' : '公路') + (id === 'wenhui' ? ' 文惠大桥 双红拱' : ''),
    };
  });
}

// 码头距车道直线仅 11 米，实际绕行 16 米。手选步行入口要走近才报到，普通路标沿用原阈值。
const ENTRANCE_RADIUS = 2.5;
export function waypointCaption(waypoint, position, markerOnly = false) {
  const d = Math.hypot(waypoint.x - position.x, waypoint.z - position.z);
  if (waypoint.lift) {
    if (d <= (waypoint.lift==='up' ? 14.6 : 4.1)) return waypoint.lift==='up'?'从北门乘电梯上山':'在这里乘电梯下山';
  } else if (waypoint.note || waypoint.meet) {
    const dy = (position.y ?? waypoint.y) - waypoint.y;
    if (d < 10 && Math.abs(dy) > 3) return (dy>0?'在下层 · ':'在上层 · ')+waypoint.name;
    if (d < (waypoint.meet?5:2.4)) return '已到达 · '+waypoint.name;
  }
  if (waypoint.localTrip || waypoint.onSummit) return d<3?'已到达 · '+waypoint.name:waypoint.name+' · '+Math.round(d)+' m';
  if (waypoint.lift || waypoint.note || waypoint.meet || waypoint.afterTrip) {
    if (waypoint.afterTrip && d < 3) return '在这里乘免费专线';
    return waypoint.name+' · '+(d>=1000?(d/1000).toFixed(1)+' km':Math.ceil(d)+' m');
  }
  if (d < (waypoint.walkMeters || markerOnly ? ENTRANCE_RADIUS : 15)) return `已到达 · ${waypoint.name}`;
  if (markerOnly) return `仅定位 · ${waypoint.name}`;
  if (waypoint.walkMeters && d <= waypoint.walkMeters + 8) return `步行前往 · ${waypoint.name}`;
  return `${waypoint.name} · ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m'}`;
}

// 路网止于路边。仅提示手动选择的入口，步程包含避开障碍的转折，其他任务仍用自己的导航。
export function entranceWalkMeters(waypoint, route) {
  if (!waypoint || route?.mode !== 'waypoint' || route.target?.x !== waypoint.x || route.target?.z !== waypoint.z) return 0;
  const end = route.points?.[route.points.length - 1];
  if (!end) return 0;
  let { x, z } = end;
  let length = 0;
  for (const [tx, tz] of waypoint.walkVia || []) {
    length += Math.hypot(tx - x, tz - z);
    x = tx;
    z = tz;
  }
  const gap = length + Math.hypot(x - waypoint.x, z - waypoint.z);
  return gap >= ENTRANCE_RADIUS ? Math.round(gap) : 0;
}

// 正好站在车道终点时路网只返回一个点，此时仍要按步行转折绘制，避免画出穿过座椅的直线。
export function hasAtlasRoute(route, waypoint) {
  if (route?.markerOnly || !route?.points?.length) return false;
  return route.points.length > 1 || Boolean(waypoint?.walkMeters && entranceWalkMeters(waypoint, route));
}

export function drawEntranceLink(ctx, project, waypoint, route, dpr = 1) {
  if (!waypoint?.walkMeters || !entranceWalkMeters(waypoint, route)) return;
  const end = route.points[route.points.length - 1];
  const [x, y] = project(end.x, end.z);
  const [u, v] = project(waypoint.x, waypoint.z);
  if (Math.hypot(x - u, y - v) < 10 * dpr) return;
  ctx.save();
  ctx.beginPath();
  let left = Math.min(x, u), top = Math.min(y, v), right = Math.max(x, u), bottom = Math.max(y, v);
  ctx.moveTo(x, y);
  for (const [tx, tz] of waypoint.walkVia || []) {
    const [px, py] = project(tx, tz);
    ctx.lineTo(px, py);
    left = Math.min(left, px);
    top = Math.min(top, py);
    right = Math.max(right, px);
    bottom = Math.max(bottom, py);
  }
  ctx.lineTo(u, v);
  ctx.lineCap = 'round';
  ctx.setLineDash([dpr, 7 * dpr]);
  ctx.strokeStyle = '#112941';
  ctx.lineWidth = 5 * dpr;
  ctx.stroke();
  ctx.strokeStyle = '#ccf73a';
  ctx.lineWidth = 2.6 * dpr;
  ctx.stroke();
  ctx.restore();
  // 防止入口图钉的名称盖住短距离步行提示。
  const pad = 3 * dpr;
  return {
    x: left - pad, y: top - pad,
    w: right - left + pad * 2, h: bottom - top + pad * 2,
  };
}

// 同一个数字下面可能有民宿、街口、商场与景区。优先使用玩家熟悉的片区名。
const destinations = /^(柳州风情港|马鞍山|鱼峰山|蟠龙山|五星街·五角星雕塑|窑埠古镇|白沙白帆广场|柳侯公园|萝卜洲)$/;
const cityLandmark = /^(东门城楼|人民广场|柳州文庙|柳州万象城|柳州体育中心|柳州火车站|地王国际|柳州博物馆|柳州市政府|青云民生市场|萝卜洲)/;
function priority(item) {
  // 管理员维护的地名标注：低于既有核心地标、名校与游玩点，放大或切到「地名」页时补齐显示。
  if (item.isMapAnnotation) {
    if (item.annotationCategory === 'primary_school' || item.annotationCategory === 'middle_school') return 452;
    if (item.annotationCategory === 'landmark' || item.annotationCategory === 'mall' || item.annotationCategory === 'hospital') return 442;
    return 398;
  }
  if (item.category === 'landmark' && destinations.test(item.name)) return 880;
  if (item.category === 'landmark' && cityLandmark.test(item.name)) return 855;
  if (item.isHome || item.isPrimaryHome) return 820;
  if (item.isOwnedProperty) return 795;
  if (item.isFlagshipSchool) return 755;
  if (item.isMonorailStation) return 715;
  if (item.category === 'bridge') return 695;
  if (item.category === 'play') return 645;
  if (item.isCraftedLandmark) return 745;
  if (item.isSchool) return 465;
  return 550;
}

// 先合并靠得太近的地点。放大到街巷或搜索少量结果时改用引线展开，绝不改动世界坐标。
export function layoutAtlasPins(items, view, width, height, { selectedKey, searching, playerPos, reserved = [] } = {}) {
  const project = ({ x, z }) => ({
    px: width / 2 + (x - view.cx) * view.scale,
    py: height / 2 + (z - view.cz) * view.scale,
  });
  const spread = view.scale >= 1.65 || (searching && items.length <= 8);
  const threshold = view.scale < 0.2 ? (width < 420 ? 43 : 37) : view.scale < 0.48 ? 30 : 24;
  const candidates = [];
  for (const item of items) {
    const { px, py } = project(item);
    if (px < -18 || px > width + 18 || py < -18 || py > height + 18) continue;
    const selected = item.key === selectedKey;
    candidates.push({ item, px, py, selected, priority: selected ? 1000 : priority(item) });
  }
  candidates.sort((a, b) => b.priority - a.priority || a.item.key.localeCompare(b.item.key));
  const groups = [];
  for (const pin of candidates) {
    let nearest = null;
    let distance = threshold;
    if (!spread && !pin.selected) {
      for (const g of groups) {
        if (g.selected) continue;
        const d = Math.hypot(pin.px - g.px, pin.py - g.py);
        // 同一商圈内仍尽量分别标出滨水入口和街巷，例如风情港与五星步行街。
        if (pin.priority >= 880 && g.priority >= 880 && d > 18) continue;
        if (d < distance) {
          nearest = g;
          distance = d;
        }
      }
    }
    if (nearest) nearest.members.push(pin.item);
    else groups.push({ ...pin, members: [pin.item] });
  }
  const occupied = [];
  if (playerPos) occupied.push({ ...project(playerPos), radius: 18 });
  for (const pin of groups) {
    const radius = pin.members.length > 1 ? 13 : 10;
    let x = pin.px, y = pin.py;
    if (x >= 0 && x <= width && y >= 0 && y <= height) {
      const free = (cx, cy) => cx >= radius && cx <= width - radius && cy >= radius && cy <= height - radius &&
        reserved.every((b) => cx + radius < b.x || cx - radius > b.x + b.w ||
          cy + radius < b.y || cy - radius > b.y + b.h) &&
        occupied.every((p) => (p.px - cx) ** 2 + (p.py - cy) ** 2 >= (p.radius + radius + 2) ** 2);
      if (!free(x, y)) {
        // 先用最短引线，稳定排序保证鼠标划过时图钉不跳动。
        outer: for (const length of [14, 25, 36, 48, 62, 78, 96, 118, 142]) {
          for (let k = 0; k < 16; k++) {
            const angle = k * Math.PI / 8;
            const cx = pin.px + Math.sin(angle) * length, cy = pin.py - Math.cos(angle) * length;
            if (free(cx, cy)) {
              x = cx;
              y = cy;
              break outer;
            }
          }
        }
      }
    }
    occupied.push({ px: x, py: y, radius });
    pin.sx = x;
    pin.sy = y;
  }
  return groups;
}

// 小地图只保留步行范围内、互不叠压的少量方向提示。与玩家、车和站台共用世界坐标。
export function nearbyMapPins(anchors, home, player, { radius, gap, occupied = [] }) {
  const candidates = [];
  function add(place, kind, rank) {
    if (!place || !Number.isFinite(place.x) || !Number.isFinite(place.z)) return;
    const d2 = (place.x - player.x) ** 2 + (place.z - player.z) ** 2;
    if (d2 < (gap * 1.24) ** 2 || d2 > radius ** 2) return;
    candidates.push({ x: place.x, z: place.z, kind, rank, d2 });
  }
  add(home, 'home', 0);
  for (const a of anchors) {
    if (!a || a.isO2OMerchant || a.isHome || a.isPropertyPortal || a._isApt1802Base) continue;
    if (a.isPlaySpot || a.isFishingSpot || a.isFishingClub) add(a, 'play', 1);
    else if (a.isCraftedLandmark || destinations.test(a.name) || cityLandmark.test(a.name)) add(a, 'landmark', 2);
  }
  candidates.sort((a, b) => a.rank - b.rank || a.d2 - b.d2);
  const pins = [];
  for (const pt of candidates) {
    const near = (p) => (pt.x - p.x) ** 2 + (pt.z - p.z) ** 2 < gap ** 2;
    if (occupied.some(near) || pins.some(near)) continue;
    pins.push(pt);
    if (pins.length === 5) break;
  }
  return pins;
}
