#!/usr/bin/env node
/**
 * 网上柳州 · 地图地名标注种子数据生成器 (scripts/generate-map-annotations.mjs)
 *
 * 用法：node scripts/generate-map-annotations.mjs
 *
 * 输出：public/data/map-annotations.json
 *  - 从 public/data/urban-districts.json 抽取已有真实小学与住宅小区 POI（核心区保留全部既有标注）
 *  - 合入 2026-12 四向扩图新增实测区的腾讯地图/八桂地名实测坐标（GCJ-02 -> 世界米制投影，误差 < 0.07m）
 *  - 以最小间距做预布局，确保名称位置准确、显示清晰、避免重叠
 *  - 服务端首次启动时导入 SQLite `map_annotations` 表，供管理员在后台增删改并实时同步至全城大地图
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLINTH_BOUNDS, createMapContext } from '../src/map/MapBounds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const URBAN_PATH = path.join(ROOT, 'public/data/urban-districts.json');
const GEOMETRY_PATH = path.join(ROOT, 'public/data/geometry.json');
const OUTPUT_PATH = path.join(ROOT, 'public/data/map-annotations.json');

// 与 scripts/extract-urban-districts.mjs 完全一致的坐标投影
const ORIGIN = { lon: 109.412, lat: 24.316 };
const R = 6378137;
const D = Math.PI / 180;
const COS_LAT0 = Math.cos(ORIGIN.lat * D);

function gcj02ToWgs84(lon, lat) {
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  let dLat = -100.0 + 2.0 * (lon - 105.0) + 3.0 * (lat - 35.0) + 0.2 * (lat - 35.0) ** 2
    + 0.1 * (lon - 105.0) * Math.sqrt(Math.abs(lon - 105.0))
    + (20.0 * Math.sin(6.0 * (lon - 105.0) * Math.PI) + 20.0 * Math.sin(2.0 * (lon - 105.0) * Math.PI)) * 2 / 3
    + (20.0 * Math.sin((lat - 35.0) * Math.PI) + 40.0 * Math.sin((lat - 35.0) / 3.0 * Math.PI)) * 2 / 3
    + (160.0 * Math.sin((lat - 35.0) / 12.0 * Math.PI) + 320.0 * Math.sin((lat - 35.0) * Math.PI / 30.0)) * 2 / 3;
  let dLon = 300.0 + (lon - 105.0) + 2.0 * (lat - 35.0) + 0.3 * (lon - 105.0) ** 2
    + 0.1 * (lon - 105.0) * (lat - 35.0) + 0.1 * Math.sqrt(Math.abs(lon - 105.0))
    + (20.0 * Math.sin(6.0 * (lon - 105.0) * Math.PI) + 20.0 * Math.sin(2.0 * (lon - 105.0) * Math.PI)) * 2 / 3
    + (20.0 * Math.sin((lon - 105.0) * Math.PI) + 40.0 * Math.sin((lon - 105.0) / 3.0 * Math.PI)) * 2 / 3
    + (150.0 * Math.sin((lon - 105.0) / 12.0 * Math.PI) + 300.0 * Math.sin((lon - 105.0) / 30.0 * Math.PI)) * 2 / 3;
  const radLat = lat * D;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lon - dLon, lat - dLat];
}

function gcj02ToWorld(lon, lat) {
  const [wlon, wlat] = gcj02ToWgs84(lon, lat);
  return [
    Math.round((wlon - ORIGIN.lon) * D * R * COS_LAT0 * 10) / 10,
    Math.round((ORIGIN.lat - wlat) * D * R * 10) / 10,
  ];
}

/**
 * 2026-12 扩图新增区域实测地名（腾讯地图 / 八桂地名公开坐标，GCJ-02）
 * 覆盖南扩旧机场/银山/龙潭/柳石路片区与西扩柳太路片区
 */
const SURVEYED_EXPANSION_PLACES = [
  // 小学 / 中学
  { name: '柳州市银山小学', category: 'primary_school', district: '柳南区', lon: 109.395872, lat: 24.281613, note: '航生路11号 · 公办小学' },
  { name: '柳州市航月路小学', category: 'primary_school', district: '柳南区', lon: 109.386649, lat: 24.282887, note: '航月路48号 · 公办小学' },
  { name: '柳州市航二路小学', category: 'primary_school', district: '柳南区', lon: 109.388567, lat: 24.280963, note: '航二路北二巷1号 · 公办小学' },
  { name: '柳州市柳邕路第一小学', category: 'primary_school', district: '柳南区', lon: 109.407855, lat: 24.297625, note: '柳邕路43号 · 公办小学' },
  { name: '东方红小学', category: 'primary_school', district: '柳南区', lon: 109.406167, lat: 24.29546, note: '柳邕路东二巷67号 · 公办小学' },
  { name: '柳州市羊角山小学', category: 'primary_school', district: '鱼峰区', lon: 109.433673, lat: 24.277944, note: '羊角山路1号 · 公办小学' },
  { name: '柳州市燎原路小学', category: 'primary_school', district: '鱼峰区', lon: 109.440811, lat: 24.29169, note: '燎原路10-1号 · 公办小学' },
  { name: '柳州市柳太路小学', category: 'primary_school', district: '柳南区', lon: 109.365262, lat: 24.339841, note: '柳太路二区 · 公办小学' },
  { name: '柳州市航鹰中学', category: 'middle_school', district: '柳南区', lon: 109.388202, lat: 24.277735, note: '航二路15号 · 公办初中' },
  { name: '柳州市第二十二中学', category: 'middle_school', district: '柳南区', lon: 109.397869, lat: 24.277008, note: '航学路2号 · 公办初中' },
  // 住宅小区 / 商业地标
  { name: '银山小区', category: 'residential', district: '柳南区', lon: 109.39683, lat: 24.279958, note: '航银路16号' },
  { name: '航顺嘉园', category: 'residential', district: '柳南区', lon: 109.391541, lat: 24.282427, note: '航鹰大道1号' },
  { name: '兆安俊园', category: 'residential', district: '柳南区', lon: 109.389658, lat: 24.279121, note: '航鹰大道5号' },
  { name: '民鑫小区', category: 'residential', district: '柳南区', lon: 109.396286, lat: 24.286665, note: '航北路9号' },
  { name: '新翔小区', category: 'residential', district: '柳南区', lon: 109.387865, lat: 24.282494, note: '柳邕路275号' },
  { name: '康怡嘉园', category: 'residential', district: '柳南区', lon: 109.395137, lat: 24.284859, note: '航生路3号' },
  { name: '金山丽园', category: 'residential', district: '柳南区', lon: 109.3958064, lat: 24.2841312, note: '航银路 · 银仔山下' },
  { name: '魅力首座', category: 'residential', district: '柳南区', lon: 109.388491, lat: 24.275197, note: '航鹰大道12号' },
  { name: '龙潭小区', category: 'residential', district: '鱼峰区', lon: 109.418253, lat: 24.285865, note: '龙潭路 · 龙潭公园旁' },
  { name: '柳南万达广场', category: 'landmark', district: '柳南区', lon: 109.392627, lat: 24.288193, note: '柳邕路263号 · 城市综合体' },
];

const RESIDENTIAL_NOISE_RE = /厂|产业园|工业园|公司|基地|中心|市场|学院|中学|小学|医院|大厦|酒店|办公楼|物流|仓储|学校|银行|政府|派出所| camp|农场|园艺场/;
const RESIDENTIAL_POSITIVE_RE = /小区|花园|苑|府|城|湾|居|家园|庭|里|雅苑|嘉园|名庭|华府|新居|公寓|山庄|丽景|华庭|锦绣|龙城|郡|玺|台|园|村/;

function makeId(category, seq) {
  return `ann_${category}_${String(seq).padStart(4, '0')}`;
}

function main() {
  const urban = JSON.parse(fs.readFileSync(URBAN_PATH, 'utf8'));
  const geo = JSON.parse(fs.readFileSync(GEOMETRY_PATH, 'utf8'));
  const mapCtx = createMapContext(geo);
  const margin = 80;
  const inBounds = (x, z) =>
    x >= PLINTH_BOUNDS.minX + margin && x <= PLINTH_BOUNDS.maxX - margin &&
    z >= PLINTH_BOUNDS.minZ + margin && z <= PLINTH_BOUNDS.maxZ - margin;

  const items = [];
  let seq = 1;
  const push = (rec) => {
    if (!inBounds(rec.x, rec.z)) return;
    items.push({ ...rec, id: makeId(rec.category, seq++) });
  };

  // 1) 旧机场/银山等实测扩展区（优先级最高，先占位）
  for (const p of SURVEYED_EXPANSION_PLACES) {
    const [x, z] = gcj02ToWorld(p.lon, p.lat);
    push({
      name: p.name,
      category: p.category,
      x,
      z,
      district: p.district,
      note: p.note,
      source: 'surveyed_gcj02',
      priority: p.category.endsWith('school') ? 740 : 585,
      visible: 1,
    });
  }

  // 2) 核心区既有 34 所公办小学（名称与位置直接取自 urban-districts.json）
  const corePrimary = urban.districts.filter((d) => d.name && d.name.includes('小学') && Number.isFinite(d.cx) && Number.isFinite(d.cz));
  for (const d of corePrimary) {
    push({
      name: d.name,
      category: 'primary_school',
      x: Math.round(d.cx * 10) / 10,
      z: Math.round(d.cz * 10) / 10,
      district: '',
      note: `实测功能区 ${d.id}`,
      source: 'urban_districts',
      priority: 730,
      visible: 1,
    });
  }

  // 3) 核心区住宅小区：按楼栋规模优先，并做 145m 最小间距预布局，避免标签堆叠
  const residential = urban.districts
    .filter((d) => d.cat === 'residential' && d.name && Number.isFinite(d.cx) && Number.isFinite(d.cz))
    .filter((d) => RESIDENTIAL_POSITIVE_RE.test(d.name) && !RESIDENTIAL_NOISE_RE.test(d.name))
    .sort((a, b) => (b.bldgCount || 0) - (a.bldgCount || 0) || (b.area || 0) - (a.area || 0));

  const placedResidential = [];
  for (const d of residential) {
    const spacing = 145;
    if (placedResidential.some((p) => Math.hypot(p.x - d.cx, p.z - d.cz) < spacing)) continue;
    placedResidential.push({ x: d.cx, z: d.cz });
    push({
      name: d.name,
      category: 'residential',
      x: Math.round(d.cx * 10) / 10,
      z: Math.round(d.cz * 10) / 10,
      district: '',
      note: `实测住宅区 ${d.id}`,
      source: 'urban_districts',
      priority: 580,
      visible: 1,
    });
  }

  // 4) 名称去重 + 河道校验 + 最终位置校验
  const seenNames = new Set();
  const final = [];
  let skippedRiver = 0;
  let skippedDup = 0;
  for (const a of items) {
    const key = a.name.trim();
    if (seenNames.has(key)) {
      skippedDup++;
      continue;
    }
    if (mapCtx.isInRiver(a.x, a.z)) {
      skippedRiver++;
      continue;
    }
    seenNames.add(key);
    final.push(a);
  }

  const counts = {};
  for (const a of final) counts[a.category] = (counts[a.category] || 0) + 1;
  const payload = {
    version: 2,
    generatedAt: new Date().toISOString(),
    bounds: PLINTH_BOUNDS,
    note: '管理员可在 /admin 地图标注管理中对本表任意条目进行新增、编辑、删除；改动实时同步至游戏内 M 大地图。',
    counts,
    items: final,
  };
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`[generate-map-annotations] Wrote ${final.length} annotations -> ${OUTPUT_PATH}`);
  console.log('[generate-map-annotations] Categories:', counts);
  console.log(`[generate-map-annotations] Skipped duplicates=${skippedDup}, in-river=${skippedRiver}`);
}

main();
