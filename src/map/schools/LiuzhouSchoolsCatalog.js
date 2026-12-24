/**
 * 《网上柳州》全市 29 所公办中学与公办高校/技工院校实景目录（LiuzhouSchoolsCatalog）
 *
 * 覆盖范围：7.4km × 8.8km（X ∈ [-3200, 4200], Z ∈ [-4000, 4800]）柳州实测地图；当前 29 所公办大中院校均位于原核心区，南扩区学校待 GIS 数据扩展：
 *   - 5 所公办高校与公办高职/技师院校（广西科技大学文昌校区、柳州职业技术大学社湾校区、广西机电技师学院等）
 *   - 24 所公办高中与公办初级中学（含新增河东马鹿山中学，剔除企业培训机构「柳银学院」）
 *   - 其中 6 所为 1:1 实拍精雕旗舰校（FLAGSHIP_SCHOOL_IDS），其余 23 所全部由 SurveyedPublicSchoolBuilder 按实测轮廓精雕落地，
 *     29/29 全部可进校门、可进教室互动、可登教学楼露天观景天台（零「规划中」占位）。
 *
 * 坐标与朝向约定（与 Three.js 右手系 +Y 朝上、geometry.json 100% 一致）：
 *   - mainGate: { x, z, rotY, nx, nz, width }
 *       (nx, nz) 为校门朝向外部街道的单位外法线；rotY = Math.atan2(nx, nz)，
 *       当门楼 THREE.Group.rotation.y = rotY 时：
 *         局部 +Z = 面向街道外侧，局部 -Z = 深入校园内部，局部 +X = 沿门宽横跨。
 *   - plazaAnchor: { x, z, rotY, nx, nz }
 *       实测校验位于校园围墙内部空地、距建筑 >= 6.5m 且避开运动场/道路，
 *       用于布置升旗台、校训石、校园宣传栏与校园大广播塔。
 *   - teachingBuildingAnchor: { x, z, rotY, nx, nz, doorX, doorZ, roofY, roofSlabY, roofX, roofZ, roofW, roofD, roofRotY, buildingHeight, buildingBaseY, buildingIdx }
 *       绑定校园内真实渲染教学楼实体，(doorX, doorZ) 面向校园空地无遮挡，roofY/roofSlabY 精准坐落屋顶主板。
 */

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const val of Object.values(obj)) deepFreeze(val);
  }
  return obj;
}

/**
 * 6 所按 ArcGIS z=18 正射卫片 + 实拍照片 1:1 专属手雕的旗舰名校 ID 集合
 * @type {Set<string>}
 */
export const FLAGSHIP_SCHOOL_IDS = new Set([
  "gxust-wenchang",
  "liutie-yizhong",
  "longcheng-ms",
  "liuzhou-3z",
  "liuzhou-8z",
  "lzpu-a",
]);

const RAW_PUBLIC_SCHOOLS = [
  {
    "id": "gxust-wenchang",
    "districtId": "crafted_gxust_wenchang",
    "crafted": true,
    "name": "广西科技大学(文昌校区)",
    "shortName": "广西科大",
    "englishName": "GUANGXI UNIVERSITY OF SCIENCE AND TECHNOLOGY",
    "tier": "university",
    "district": "城中区",
    "motto": "求真近道，明德致新",
    "founded": "1958年",
    "landmarkTag": "西大门 · 鹿鸣湖 · 图书馆 · 宗元广场",
    "trivia": "前身为1958年筹建的广西工学院，2013年更名广西科技大学；文昌校区（原东环校区）东环大道西大门标志性白色波浪浮雕双墩直通升旗广场、鹿鸣湖宗元桥与白塔图书馆，南接文昌路宗元广场与科教中心大楼。",
    "gateStyle": "university-arch",
    "palette": {
      "primary": "#eef1f5",
      "secondary": "#1f4f82",
      "accent": "#f2cf78",
      "trim": "#b89b7a",
      "plaqueBg": "#5e3b24",
      "plaqueText": "#f2cf78"
    },
    "center": {
      "x": 2980,
      "z": -1840
    },
    "area": 645000,
    "mainGate": {
      "x": 3270,
      "z": -1180,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "width": 28
    },
    "southGate": {
      "x": 3270,
      "z": -1180,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "width": 28
    },
    "westGate": {
      "x": 2384.2,
      "z": -2280,
      "rotY": -1.4827,
      "nx": -0.9961,
      "nz": -0.088,
      "width": 22
    },
    "plazaAnchor": {
      "x": 3270,
      "z": -1252,
      "rotY": 0,
      "nx": 0,
      "nz": 1
    },
    "statueAnchor": {
      "x": 3270,
      "z": -1302,
      "rotY": 0,
      "nx": 0,
      "nz": 1
    },
    "teachingBuildingAnchor": {
      "x": 3270,
      "z": -1452,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "doorX": 3270,
      "doorZ": -1412,
      "roofY": 38.1,
      "roofSlabY": 37.8,
      "roofX": 3270,
      "roofZ": -1452,
      "roofW": 36,
      "roofD": 18,
      "roofRotY": 0,
      "buildingHeight": 40,
      "buildingBaseY": -2.2,
      "buildingIdx": 14054
    },
    "flagship": true
  },
  {
    "id": "lzpu-a",
    "districtId": "school_001",
    "name": "柳州职业技术大学",
    "shortName": "柳州职大",
    "englishName": "LIUZHOU POLYTECHNIC UNIVERSITY",
    "tier": "university",
    "district": "鱼峰区",
    "motto": "志当高，学当勤，能必强，技必精",
    "founded": "1972年",
    "landmarkTag": "社湾路28号 · 白大理石校名墙 · 喀斯特谷体育馆与图书馆",
    "trivia": "2024年5月经教育部批准升格为公办本科层次职业大学；社湾校区坐落于鱼峰区社湾路28号喀斯特青峰山谷间，校门口白色大理石校名墙与紫荆花相映，校内纯白蓝饰宿舍群、400m山谷操场、天蓝顶体育馆与7层纯白图书馆层叠错落。",
    "gateStyle": "university-arch",
    "palette": {
      "primary": "#f0f3f7",
      "secondary": "#4c8fd6",
      "accent": "#c82b2b",
      "trim": "#cbb896",
      "plaqueBg": "#e8eaed",
      "plaqueText": "#c82b2b"
    },
    "center": {
      "x": 3096,
      "z": 1604
    },
    "area": 200172,
    "mainGate": {
      "x": 2857,
      "z": 1345.3,
      "rotY": -2.507,
      "nx": -0.592,
      "nz": -0.806,
      "width": 18
    },
    "plazaAnchor": {
      "x": 2912,
      "z": 1418,
      "rotY": -2.507,
      "nx": -0.592,
      "nz": -0.806
    },
    "teachingBuildingAnchor": {
      "x": 2978.3,
      "z": 1365.1,
      "rotY": -0.6529,
      "nx": -0.608,
      "nz": 0.794,
      "doorX": 2964,
      "doorZ": 1385.5,
      "roofY": 19.4,
      "roofSlabY": 19.1,
      "roofX": 2978.3,
      "roofZ": 1365.1,
      "roofW": 28,
      "roofD": 14,
      "roofRotY": -0.6102,
      "buildingHeight": 21,
      "buildingBaseY": -1.9,
      "buildingIdx": 12334
    },
    "crafted": true,
    "flagship": true,
    "southeastGate": {
      "x": 3566.3,
      "z": 1938.8,
      "rotY": 2.642,
      "nx": 0.479,
      "nz": -0.878,
      "width": 12
    }
  },
  {
    "id": "gx-jidian-tech",
    "districtId": "school_003",
    "name": "广西机电技师学院",
    "shortName": "广西机电技师学院",
    "englishName": "GUANGXI MECHANICAL & ELECTRICAL TECHNICIAN COLLEGE",
    "tier": "vocational",
    "district": "鱼峰区",
    "motto": "自强弘毅，知行合一",
    "founded": "1956年",
    "landmarkTag": "屏山实训基地 · 技能报国",
    "trivia": "创建于1956年的广西首批技师学院，深耕智能制造与精密机电实训，实训车间昼夜机床轰鸣，走出大批全国技术能手与八桂工匠。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#dde3e7",
      "secondary": "#27527a",
      "accent": "#d97b29",
      "trim": "#3c4b59",
      "plaqueBg": "#1e4266",
      "plaqueText": "#f7f3e8"
    },
    "center": {
      "x": 688.1,
      "z": 1292
    },
    "area": 59230,
    "mainGate": {
      "x": 618.76,
      "z": 1162.67,
      "rotY": -3.1219,
      "nx": -0.0197,
      "nz": -0.9998,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 645.42,
      "z": 1196.15,
      "rotY": -3.1219,
      "nx": -0.0197,
      "nz": -0.9998
    },
    "teachingBuildingAnchor": {
      "x": 770.67,
      "z": 1228.71,
      "rotY": -1.5342,
      "nx": -0.9993,
      "nz": 0.0366,
      "doorX": 749.45,
      "doorZ": 1230.11,
      "roofY": 16.76,
      "roofSlabY": 13.13,
      "roofX": 773.51,
      "roofZ": 1228.97,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -1.5342,
      "buildingHeight": 12,
      "buildingBaseY": 1.13,
      "buildingIdx": 11035
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "gxust-med-jianpan",
    "districtId": "school_020",
    "name": "广西科技大学第二临床医学院(箭盘校区)",
    "shortName": "科大二附医箭盘校区",
    "englishName": "GXUST SECOND CLINICAL MEDICAL COLLEGE",
    "tier": "university",
    "district": "鱼峰区",
    "motto": "求真近道，明德致新",
    "founded": "2015年",
    "landmarkTag": "箭盘山畔 · 医教协同校园",
    "trivia": "位于鱼峰区箭盘路17号，依托广西科技大学第二附属医院设立，白袍身影与绿荫香樟相映，是柳州医学人才培养的重要临床基地。",
    "gateStyle": "university-arch",
    "palette": {
      "primary": "#edf1f4",
      "secondary": "#24647a",
      "accent": "#c79a44",
      "trim": "#465966",
      "plaqueBg": "#1b4e61",
      "plaqueText": "#f6efe0"
    },
    "center": {
      "x": 1952.9,
      "z": 829.4
    },
    "area": 21462,
    "mainGate": {
      "x": 1872.74,
      "z": 818.64,
      "rotY": -1.6911,
      "nx": -0.9928,
      "nz": -0.12,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 1889.34,
      "z": 814.6,
      "rotY": -1.6911,
      "nx": -0.9928,
      "nz": -0.12
    },
    "teachingBuildingAnchor": {
      "x": 1909.64,
      "z": 770.14,
      "rotY": 0.0104,
      "nx": 0.0104,
      "nz": 0.9999,
      "doorX": 1900.25,
      "doorZ": 781.1,
      "roofY": 23.46,
      "roofSlabY": 19.82,
      "roofX": 1910.21,
      "roofZ": 770.98,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": 3.0828,
      "buildingHeight": 20,
      "buildingBaseY": -0.18,
      "buildingIdx": 11696
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "gx-keshang-tech",
    "districtId": "school_041",
    "name": "广西科技商贸高级技工学校(柳州校区)",
    "shortName": "广西科商技校",
    "englishName": "GUANGXI SCI-TECH & COMMERCE SENIOR TECHNICAL SCHOOL",
    "tier": "vocational",
    "district": "城中区",
    "motto": "立德树人，精益求精",
    "founded": "1979年",
    "landmarkTag": "河东技工校园 · 德技双修",
    "trivia": "创办于1979年，秉承“一丝不松、精益求精”的工匠传统，商贸物流与机电信息专业并行，校园小巧整洁、书声与实训声交织。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#e9e4da",
      "secondary": "#2f5d6b",
      "accent": "#cf8e3b",
      "trim": "#44515c",
      "plaqueBg": "#254a57",
      "plaqueText": "#f7ebd2"
    },
    "center": {
      "x": 1342,
      "z": -2075.6
    },
    "area": 10357,
    "mainGate": {
      "x": 1343,
      "z": -2151.2,
      "rotY": 3.1236,
      "nx": 0.018,
      "nz": -0.9998,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 1324.79,
      "z": -2139.53,
      "rotY": 3.1236,
      "nx": 0.018,
      "nz": -0.9998
    },
    "teachingBuildingAnchor": {
      "x": 1313.15,
      "z": -2104.68,
      "rotY": -3.1324,
      "nx": -0.0092,
      "nz": -1,
      "doorX": 1313.15,
      "doorZ": -2123.7,
      "roofY": 28.56,
      "roofSlabY": 27.81,
      "roofX": 1313.15,
      "roofZ": -2104.7,
      "roofW": 24,
      "roofD": 9.3,
      "roofRotY": -1.5708,
      "buildingHeight": 29.5,
      "buildingBaseY": -1.69,
      "buildingIdx": 10387
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liutie-yizhong",
    "districtId": "crafted_liutie_yizhong",
    "crafted": true,
    "name": "柳州铁一中学(城站校区)",
    "shortName": "柳州铁一中",
    "englishName": "LIUZHOU RAILWAY NO.1 HIGH SCHOOL",
    "tier": "high_school",
    "district": "柳南区",
    "motto": "立德、启智、明道、笃行",
    "founded": "1946年",
    "landmarkTag": "地球仪三拱校门 · 50年代红砖平房 · 红色精神园",
    "trivia": "始建于1946年（原交通部宜山扶轮中学，1950年迁柳），广西首批示范性高中；城站路391号竹鹅溪畔矗立着标志性的米白双峰地球仪三拱正门，校园内完好保留着上世纪50年代三排红砖红瓦平房（「铁一红色精神园」）、蓝饰白砖教学楼与南侧通高白柱长廊综合楼。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#e6dfd3",
      "secondary": "#2e8bc0",
      "accent": "#e2b94b",
      "trim": "#9e4435",
      "plaqueBg": "#2a3542",
      "plaqueText": "#e2b94b"
    },
    "center": {
      "x": -2584.2,
      "z": 1616.9
    },
    "area": 81594,
    "mainGate": {
      "x": -2620,
      "z": 1444.7,
      "rotY": -2.589,
      "nx": -0.525,
      "nz": -0.851,
      "width": 17.6
    },
    "eastGate": {
      "x": -2447.3,
      "z": 1520.1,
      "rotY": 1.7886,
      "nx": 0.9764,
      "nz": -0.2161,
      "width": 8.5
    },
    "plazaAnchor": {
      "x": -2645,
      "z": 1650,
      "rotY": 2.884,
      "nx": 0.255,
      "nz": -0.967
    },
    "teachingBuildingAnchor": {
      "x": -2580.3,
      "z": 1733.8,
      "rotY": -2.8837,
      "nx": -0.255,
      "nz": -0.9669,
      "doorX": -2584.3,
      "doorZ": 1717.8,
      "roofY": 18.1,
      "roofSlabY": 17.8,
      "roofX": -2580.3,
      "roofZ": 1733.8,
      "roofW": 32,
      "roofD": 18,
      "roofRotY": -2.8837,
      "buildingHeight": 19.5,
      "buildingBaseY": -1.7,
      "buildingIdx": 3390
    },
    "flagship": true
  },
  {
    "id": "liuzhou-8z",
    "districtId": "school_002",
    "name": "柳州市第八中学",
    "shortName": "柳州八中",
    "englishName": "LIUZHOU NO.8 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "求真笃学，知行合一",
    "founded": "1963年",
    "landmarkTag": "双翼悬挑南大门 · 屋顶红字教学楼 · 圆形冠环办公楼",
    "trivia": "坐落于鱼峰区屏山大道385号毗邻箭盘山公园；屏山大道南大门为标志性不对称流线悬挑双翼造型，门内直望屋顶高悬红字「柳州八中」的第一教学楼、北侧白色圆形镂空冠环办公综合楼与金黄百叶框第二教学楼。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#f0f2f4",
      "secondary": "#c86c5c",
      "accent": "#e5a624",
      "trim": "#5c6b7a",
      "plaqueBg": "#dfe2e6",
      "plaqueText": "#c42b2b"
    },
    "center": {
      "x": 2040,
      "z": 1079
    },
    "area": 64818,
    "mainGate": {
      "x": 2068,
      "z": 1214.6,
      "rotY": -0.025,
      "nx": -0.025,
      "nz": 1,
      "width": 19
    },
    "plazaAnchor": {
      "x": 2042,
      "z": 1112,
      "rotY": 0,
      "nx": 0,
      "nz": 1
    },
    "teachingBuildingAnchor": {
      "x": 2039,
      "z": 1080.9,
      "rotY": 0.054,
      "nx": 0.054,
      "nz": 0.999,
      "doorX": 2039.2,
      "doorZ": 1088.3,
      "roofY": 17.1,
      "roofSlabY": 16.8,
      "roofX": 2039,
      "roofZ": 1080.9,
      "roofW": 26,
      "roofD": 9.5,
      "roofRotY": 0.054,
      "buildingHeight": 18.5,
      "buildingBaseY": -1.7,
      "buildingIdx": 11951
    },
    "crafted": true,
    "flagship": true,
    "eastGate": {
      "x": 2235.1,
      "z": 1056.5,
      "rotY": 1.533,
      "nx": 0.999,
      "nz": 0.038,
      "width": 8
    }
  },
  {
    "id": "liuzhou-3z",
    "districtId": "school_004",
    "name": "柳州市第三中学",
    "shortName": "柳州三中",
    "englishName": "LIUZHOU NO.3 HIGH SCHOOL",
    "tier": "high_school",
    "district": "城中区",
    "motto": "崇德、尚美、自信、立学",
    "founded": "1955年",
    "landmarkTag": "三阶文化石堡校门 · 天蓝体育馆 · 紫荆花校园",
    "trivia": "始建于1955年的广西首批示范性普通高中，门前大路因校得名「三中路」；三中路86号西大门由三阶毛面文化石圆塔、白石狮与弧角流线石梁金字「柳州三中」组成，春日校园与三中路洋紫荆如云似霞。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#eceae4",
      "secondary": "#4888d4",
      "accent": "#d8b04c",
      "trim": "#b8b0a2",
      "plaqueBg": "#d8d2c7",
      "plaqueText": "#d4a63a"
    },
    "center": {
      "x": -7,
      "z": -1783
    },
    "area": 58681,
    "mainGate": {
      "x": -147.8,
      "z": -1778.6,
      "rotY": -1.4455,
      "nx": -0.992,
      "nz": 0.125,
      "width": 16.5
    },
    "plazaAnchor": {
      "x": -124,
      "z": -1820,
      "rotY": -1.4455,
      "nx": -0.992,
      "nz": 0.125
    },
    "teachingBuildingAnchor": {
      "x": -120,
      "z": -1870.9,
      "rotY": -0.0033,
      "nx": -0.003,
      "nz": 1,
      "doorX": -120,
      "doorZ": -1859.9,
      "roofY": 19.5,
      "roofSlabY": 19.2,
      "roofX": -120,
      "roofZ": -1870.9,
      "roofW": 30,
      "roofD": 13,
      "roofRotY": -0.0033,
      "buildingHeight": 20,
      "buildingBaseY": -0.8,
      "buildingIdx": 5640
    },
    "crafted": true,
    "flagship": true,
    "eastGate": {
      "x": 101.3,
      "z": -1784.8,
      "rotY": 1.304,
      "nx": 0.965,
      "nz": 0.263,
      "width": 8
    }
  },
  {
    "id": "huxi-shiyan",
    "districtId": "school_005",
    "name": "柳州市壶西实验中学",
    "shortName": "壶西实验中学",
    "englishName": "LIUZHOU HUXI EXPERIMENTAL MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "行胜于言",
    "founded": "2013年",
    "landmarkTag": "河西新城 · 现代园林校园",
    "trivia": "2013年8月创办的河西片区高起点公办初中，以“行胜于言”为校训，现代简约悬挑校门配大尺度绿茵球场，活力十足。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#eef1f4",
      "secondary": "#2b6b7a",
      "accent": "#d99b32",
      "trim": "#344652",
      "plaqueBg": "#1f5361",
      "plaqueText": "#f9f6ee"
    },
    "center": {
      "x": -2344.3,
      "z": -2776.1
    },
    "area": 55255,
    "mainGate": {
      "x": -2270.31,
      "z": -2662.71,
      "rotY": 1.5678,
      "nx": 1,
      "nz": 0.003,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": -2282.36,
      "z": -2644.75,
      "rotY": 1.5678,
      "nx": 1,
      "nz": 0.003
    },
    "teachingBuildingAnchor": {
      "x": -2292.42,
      "z": -2708.88,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "doorX": -2281.7,
      "doorZ": -2678.65,
      "roofY": 21.34,
      "roofSlabY": 17.3,
      "roofX": -2297.15,
      "roofZ": -2714.77,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": 0,
      "buildingHeight": 19.5,
      "buildingBaseY": -2.2,
      "buildingIdx": 1538
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "derun-ms",
    "districtId": "school_006",
    "name": "柳州市德润中学",
    "shortName": "德润中学",
    "englishName": "LIUZHOU DERUN MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "厚德励学，润己泽人",
    "founded": "2016年",
    "landmarkTag": "河东新区 · 连廊书院教学楼",
    "trivia": "2016年8月正式揭牌开学，坐落鱼峰区东环文昌片区，拥有极具辨识度的一体化现代合院教学楼与开阔礼仪广场。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#eceee9",
      "secondary": "#2e5f58",
      "accent": "#d49c42",
      "trim": "#374644",
      "plaqueBg": "#214a44",
      "plaqueText": "#f8efd6"
    },
    "center": {
      "x": 2874,
      "z": -58.8
    },
    "area": 53241,
    "mainGate": {
      "x": 2878.9,
      "z": 52.9,
      "rotY": 0.019,
      "nx": 0.019,
      "nz": 0.9998,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 2860.68,
      "z": 41.24,
      "rotY": 0.019,
      "nx": 0.019,
      "nz": 0.9998
    },
    "teachingBuildingAnchor": {
      "x": 2807.72,
      "z": -42.38,
      "rotY": -0.0043,
      "nx": -0.0043,
      "nz": 1,
      "doorX": 2831.75,
      "doorZ": 21.95,
      "roofY": 20.93,
      "roofSlabY": 17.3,
      "roofX": 2809.55,
      "roofZ": -101.11,
      "roofW": 24,
      "roofD": 8.8,
      "roofRotY": 3.1249,
      "buildingHeight": 19.5,
      "buildingBaseY": -2.2,
      "buildingIdx": 10837
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "wenhua-ms",
    "districtId": "school_007",
    "name": "柳州市文华中学",
    "shortName": "文华中学",
    "englishName": "LIUZHOU WENHUA MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "守正创新，自强不息",
    "founded": "2014年",
    "landmarkTag": "河东文华 · 育人先锋校园",
    "trivia": "2014年正式开校的河东优质公办初中，秉承“为学生幸福成长奠基”理念，校园建筑明朗舒展，晨读声随清风飘过河东大道。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#eff0ec",
      "secondary": "#31537c",
      "accent": "#d18f3b",
      "trim": "#384554",
      "plaqueBg": "#233f63",
      "plaqueText": "#f9f4e8"
    },
    "center": {
      "x": 1662.7,
      "z": -2038.6
    },
    "area": 42840,
    "mainGate": {
      "x": 1658.29,
      "z": -1929.9,
      "rotY": 0.008,
      "nx": 0.008,
      "nz": 1,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 1676.19,
      "z": -1942.04,
      "rotY": 0.008,
      "nx": 0.008,
      "nz": 1
    },
    "teachingBuildingAnchor": {
      "x": 1716.42,
      "z": -2131.35,
      "rotY": 0.0275,
      "nx": 0.0275,
      "nz": 0.9996,
      "doorX": 1716.86,
      "doorZ": -2113.9,
      "roofY": 23.1,
      "roofSlabY": 19.47,
      "roofX": 1716.45,
      "roofZ": -2131.35,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -3.1142,
      "buildingHeight": 21.5,
      "buildingBaseY": -2.03,
      "buildingIdx": 10276
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-12z-wenchang",
    "districtId": "school_009",
    "name": "柳州市第十二中学教育集团(文昌校区)",
    "shortName": "柳州十二中(文昌)",
    "englishName": "LIUZHOU NO.12 MIDDLE SCHOOL · WENCHANG",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "勤奋好学、刻苦钻研、一丝不苟、持之以恒",
    "founded": "1973年",
    "landmarkTag": "十二中集团 · 文昌书香门第",
    "trivia": "十二中本部始建于1973年（原址文惠路），文昌校区承接原十六中底蕴并入十二中教育集团，是柳州家长口中赫赫有名的学霸摇篮。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#edf0f3",
      "secondary": "#264e78",
      "accent": "#d49a3c",
      "trim": "#364352",
      "plaqueBg": "#1d3c5e",
      "plaqueText": "#f8ecc8"
    },
    "center": {
      "x": 2711.2,
      "z": -1271.6
    },
    "area": 39491,
    "mainGate": {
      "x": 2728.1,
      "z": -1140.3,
      "rotY": 0.1062,
      "nx": 0.106,
      "nz": 0.9944,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 2744.73,
      "z": -1154.14,
      "rotY": 0.1062,
      "nx": 0.106,
      "nz": 0.9944
    },
    "teachingBuildingAnchor": {
      "x": 2667.85,
      "z": -1173.3,
      "rotY": 1.5708,
      "nx": 1,
      "nz": 0,
      "doorX": 2692.15,
      "doorZ": -1173.35,
      "roofY": 17.91,
      "roofSlabY": 13.87,
      "roofX": 2667.85,
      "roofZ": -1173.3,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -3.1395,
      "buildingHeight": 16,
      "buildingBaseY": -2.13,
      "buildingIdx": 10079
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-6z",
    "districtId": "school_010",
    "name": "柳州市第六中学新校区",
    "shortName": "柳州六中",
    "englishName": "LIUZHOU NO.6 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "严谨自律，勤奋上进",
    "founded": "1960年",
    "landmarkTag": "柳邕片区 · 桐油山新校区",
    "trivia": "始建于1960年的柳南老牌优质初中，新校区空间开阔、设施焕新，延续了六中六十余年严谨扎实的优良学风。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#ecefe9",
      "secondary": "#2f6458",
      "accent": "#cf933e",
      "trim": "#3c4b47",
      "plaqueBg": "#224c43",
      "plaqueText": "#f7f1e1"
    },
    "center": {
      "x": -481.9,
      "z": 1886.9
    },
    "area": 35928,
    "mainGate": {
      "x": -363.2,
      "z": 1946.3,
      "rotY": 0.3736,
      "nx": 0.365,
      "nz": 0.931,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": -378.75,
      "z": 1939.51,
      "rotY": 0.3736,
      "nx": 0.365,
      "nz": 0.931
    },
    "teachingBuildingAnchor": {
      "x": -545.56,
      "z": 1914.69,
      "rotY": 2.0471,
      "nx": 0.8887,
      "nz": -0.4585,
      "doorX": -528.89,
      "doorZ": 1906.19,
      "roofY": 23.05,
      "roofSlabY": 19.42,
      "roofX": -545.56,
      "roofZ": 1914.79,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": 2.0471,
      "buildingHeight": 20,
      "buildingBaseY": -0.58,
      "buildingIdx": 8637
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "longcheng-ms",
    "districtId": "school_011",
    "name": "柳州市龙城中学",
    "shortName": "龙城中学",
    "englishName": "LIUZHOU LONGCHENG MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "团结、诚实、勤奋、求实",
    "founded": "1935年",
    "landmarkTag": "三斜柱飞鸽校门 · 朱红栏杆主教学楼 · 方格国旗广场",
    "trivia": "始建于1935年的城中老牌名校，坐落于东台路44号毗邻柳侯公园与东门城楼；正大门三根倾斜米黄圆柱配金色飞鸽与朱红「龙城中学」斜墙极具辨识度，校内5层白砖朱红栏杆主教学楼与斜柱玻璃阁楼合围方格升旗广场。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#f2f4f7",
      "secondary": "#b82c2c",
      "accent": "#e2b94b",
      "trim": "#b58fa6",
      "plaqueBg": "#c42828",
      "plaqueText": "#f5d46b"
    },
    "center": {
      "x": 155,
      "z": -185
    },
    "area": 34930,
    "mainGate": {
      "x": 259.6,
      "z": -201.1,
      "rotY": 0.8328,
      "nx": 0.74,
      "nz": 0.673,
      "width": 15
    },
    "plazaAnchor": {
      "x": 155,
      "z": -172,
      "rotY": 0.618,
      "nx": 0.58,
      "nz": 0.815
    },
    "teachingBuildingAnchor": {
      "x": 148,
      "z": -203,
      "rotY": 0.618,
      "nx": 0.58,
      "nz": 0.815,
      "doorX": 152.6,
      "doorZ": -196.5,
      "roofY": 16.6,
      "roofSlabY": 16.3,
      "roofX": 148,
      "roofZ": -203,
      "roofW": 26,
      "roofD": 11,
      "roofRotY": 0.618,
      "buildingHeight": 18.5,
      "buildingBaseY": -2.2,
      "buildingIdx": 6900
    },
    "crafted": true,
    "flagship": true
  },
  {
    "id": "liuzhou-8z-east",
    "districtId": "school_013",
    "name": "柳州市第八中学东校区",
    "shortName": "柳州八中东校区",
    "englishName": "LIUZHOU NO.8 MIDDLE SCHOOL · EAST CAMPUS",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "求真笃学，知行合一",
    "founded": "2018年",
    "landmarkTag": "东环水南 · 现代新锐校区",
    "trivia": "柳州八中教育集团东环水南片区现代校区，延续本部“求真笃学”文脉，教学楼采光通透，运动场地规整亮眼。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#ebf0f4",
      "secondary": "#285885",
      "accent": "#dd9b3a",
      "trim": "#354454",
      "plaqueBg": "#1e4469",
      "plaqueText": "#ffffff"
    },
    "center": {
      "x": 2630.3,
      "z": 604.8
    },
    "area": 34263,
    "mainGate": {
      "x": 2733.66,
      "z": 635.73,
      "rotY": 1.5568,
      "nx": 0.9999,
      "nz": 0.014,
      "width": 14.5
    },
    "plazaAnchor": {
      "x": 2722.03,
      "z": 609.56,
      "rotY": 1.5568,
      "nx": 0.9999,
      "nz": 0.014
    },
    "teachingBuildingAnchor": {
      "x": 2708.3,
      "z": 662.55,
      "rotY": 3.122,
      "nx": 0.0196,
      "nz": -0.9998,
      "doorX": 2708.71,
      "doorZ": 645.55,
      "roofY": 41.24,
      "roofSlabY": 35.3,
      "roofX": 2708.3,
      "roofZ": 662.5,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -0.0236,
      "buildingHeight": 37.5,
      "buildingBaseY": -2.2,
      "buildingIdx": 11591
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-14z",
    "districtId": "school_015",
    "name": "柳州市第十四中学",
    "shortName": "柳州十四中",
    "englishName": "LIUZHOU NO.14 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "让每一个生命都精彩",
    "founded": "1974年",
    "landmarkTag": "鱼峰南麓 · 活力成长校园",
    "trivia": "创办于1974年的鱼峰区公办初中，以“让每一个生命都精彩”为校训，校园绿荫环绕，课间操与篮球赛氛围格外热烈。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#eae6dd",
      "secondary": "#326259",
      "accent": "#d4963f",
      "trim": "#424e4b",
      "plaqueBg": "#244b44",
      "plaqueText": "#f8f0dc"
    },
    "center": {
      "x": 320,
      "z": 1701.5
    },
    "area": 31998,
    "mainGate": {
      "x": 230.09,
      "z": 1596.8,
      "rotY": -1.1206,
      "nx": -0.9003,
      "nz": 0.4352,
      "width": 14
    },
    "plazaAnchor": {
      "x": 248.73,
      "z": 1607.78,
      "rotY": -1.1206,
      "nx": -0.9003,
      "nz": 0.4352
    },
    "teachingBuildingAnchor": {
      "x": 395.35,
      "z": 1787.15,
      "rotY": -2.0497,
      "nx": -0.8875,
      "nz": -0.4608,
      "doorX": 381.04,
      "doorZ": 1779.79,
      "roofY": 46.47,
      "roofSlabY": 40.53,
      "roofX": 395.35,
      "roofZ": 1787.15,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -2.0497,
      "buildingHeight": 36,
      "buildingBaseY": 4.53,
      "buildingIdx": 8309
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-46z",
    "districtId": "school_016",
    "name": "柳州市第四十六中学",
    "shortName": "柳州四十六中",
    "englishName": "LIUZHOU NO.46 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "爱国荣校，崇尚科学",
    "founded": "2002年",
    "landmarkTag": "原铁实中学 · 科创特色名校",
    "trivia": "前身为2002年创办的柳州铁路实验学校，2005年更名为四十六中；以“爱国荣校、崇尚科学”著称，科技社团与学科竞赛屡获佳绩。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#eceff3",
      "secondary": "#2b4f7c",
      "accent": "#d88a34",
      "trim": "#394654",
      "plaqueBg": "#203d61",
      "plaqueText": "#f9f1df"
    },
    "center": {
      "x": -3097.5,
      "z": 1869.8
    },
    "area": 28884,
    "mainGate": {
      "x": -3054.97,
      "z": 1787.16,
      "rotY": 1.7627,
      "nx": 0.9816,
      "nz": -0.1907,
      "width": 14
    },
    "plazaAnchor": {
      "x": -3063.32,
      "z": 1807.12,
      "rotY": 1.7627,
      "nx": 0.9816,
      "nz": -0.1907
    },
    "teachingBuildingAnchor": {
      "x": -3113.38,
      "z": 1948.4,
      "rotY": 2.8515,
      "nx": 0.286,
      "nz": -0.9582,
      "doorX": -3097.8,
      "doorZ": 1937.16,
      "roofY": 24.43,
      "roofSlabY": 20.8,
      "roofX": -3129.7,
      "roofZ": 1951.34,
      "roofW": 24,
      "roofD": 6.7,
      "roofRotY": -0.2826,
      "buildingHeight": 23,
      "buildingBaseY": -2.2,
      "buildingIdx": 3492
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-21z",
    "districtId": "school_017",
    "name": "柳州市第二十一中学",
    "shortName": "柳州二十一中",
    "englishName": "LIUZHOU NO.21 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "勤学善思，笃行致远",
    "founded": "1992年",
    "landmarkTag": "飞鹅片区 · 温馨社区初中",
    "trivia": "始建于1992年，位于柳南区飞鹅路菜园屯片区，闹中取静，放学走出校门就能闻到飞鹅谷埠商圈飘来的阵阵螺蛳粉香气。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#ece7dc",
      "secondary": "#395c73",
      "accent": "#cf933e",
      "trim": "#444d56",
      "plaqueBg": "#294659",
      "plaqueText": "#f8f1e0"
    },
    "center": {
      "x": -2720.2,
      "z": 1190.1
    },
    "area": 23688,
    "mainGate": {
      "x": -2633.5,
      "z": 1252.5,
      "rotY": 1.3161,
      "nx": 0.9677,
      "nz": 0.2519,
      "width": 14
    },
    "plazaAnchor": {
      "x": -2649.83,
      "z": 1235.85,
      "rotY": 1.3161,
      "nx": 0.9677,
      "nz": 0.2519
    },
    "teachingBuildingAnchor": {
      "x": -2649.2,
      "z": 1212.6,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "doorX": -2649.2,
      "doorZ": 1219.75,
      "roofY": 41.24,
      "roofSlabY": 35.3,
      "roofX": -2649.2,
      "roofZ": 1212.6,
      "roofW": 24,
      "roofD": 12,
      "roofRotY": -3.1416,
      "buildingHeight": 37.5,
      "buildingBaseY": -2.2,
      "buildingIdx": 2595
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-15z",
    "districtId": "school_022",
    "name": "柳州市第十五中学",
    "shortName": "柳州十五中",
    "englishName": "LIUZHOU NO.15 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳北区",
    "motto": "明德致远，求真至善",
    "founded": "1975年",
    "landmarkTag": "柳北核心 · 至善文化名校",
    "trivia": "创建于1975年的柳北区名牌初中，以“至善文化”引领校园风尚，操场上的晚霞与教学楼整齐的晚读声令人难忘。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#a84a3b",
      "secondary": "#ede4d6",
      "accent": "#d19d44",
      "trim": "#4a3b36",
      "plaqueBg": "#7b291f",
      "plaqueText": "#f9e9c2"
    },
    "center": {
      "x": -1279.3,
      "z": -821.1
    },
    "area": 19622,
    "mainGate": {
      "x": -1212.55,
      "z": -837.29,
      "rotY": 1.953,
      "nx": 0.9279,
      "nz": -0.3729,
      "width": 14
    },
    "plazaAnchor": {
      "x": -1230.4,
      "z": -849.52,
      "rotY": 1.953,
      "nx": 0.9279,
      "nz": -0.3729
    },
    "teachingBuildingAnchor": {
      "x": -1241.12,
      "z": -783.29,
      "rotY": -2.9426,
      "nx": -0.1976,
      "nz": -0.9803,
      "doorX": -1246.37,
      "doorZ": -808.59,
      "roofY": 23.58,
      "roofSlabY": 19.94,
      "roofX": -1239.06,
      "roofZ": -773.37,
      "roofW": 11.2,
      "roofD": 16,
      "roofRotY": 0.2051,
      "buildingHeight": 22,
      "buildingBaseY": -2.06,
      "buildingIdx": 7257
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-tie5z",
    "districtId": "school_023",
    "name": "柳州市铁五中学",
    "shortName": "柳州铁五中",
    "englishName": "LIUZHOU RAILWAY NO.5 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "务实进取，砺志笃行",
    "founded": "1986年",
    "landmarkTag": "原柳铁五中 · 铁路子弟情怀",
    "trivia": "始建于1986年，原名柳铁五中，2004年曾更名四十五中，2017年应广大师生校友心愿正式恢复“柳州市铁五中学”老校名！",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#9c4438",
      "secondary": "#eae1d2",
      "accent": "#cf9b42",
      "trim": "#473a35",
      "plaqueBg": "#73261d",
      "plaqueText": "#f9e8be"
    },
    "center": {
      "x": -2771.9,
      "z": -117.5
    },
    "area": 19006,
    "mainGate": {
      "x": -2755.7,
      "z": -14.6,
      "rotY": 0.2147,
      "nx": 0.213,
      "nz": 0.977,
      "width": 14
    },
    "plazaAnchor": {
      "x": -2754.1,
      "z": -35.42,
      "rotY": 0.2147,
      "nx": 0.213,
      "nz": 0.977
    },
    "teachingBuildingAnchor": {
      "x": -2805.78,
      "z": -153.26,
      "rotY": 0.5234,
      "nx": 0.4999,
      "nz": 0.8661,
      "doorX": -2802.98,
      "doorZ": -147.55,
      "roofY": 25.84,
      "roofSlabY": 21.8,
      "roofX": -2816.41,
      "roofZ": -147.12,
      "roofW": 24,
      "roofD": 10.4,
      "roofRotY": -2.6196,
      "buildingHeight": 24,
      "buildingBaseY": -2.2,
      "buildingIdx": 2194
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "longcheng-yingshan",
    "districtId": "school_028",
    "name": "柳州市龙城中学教育集团(映山校区)",
    "shortName": "龙城中学(映山)",
    "englishName": "LONGCHENG MIDDLE SCHOOL · YINGSHAN",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "团结、诚实、勤奋、求实",
    "founded": "1935年",
    "landmarkTag": "映山街老城 · 城中书院记忆",
    "trivia": "坐落城中老城核心映山街，紧邻五星商圈与柳江畔，一脉相承龙城中学优良传统，是许多城中娃步行上学的童年主场。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#a24338",
      "secondary": "#eee5d7",
      "accent": "#cfa046",
      "trim": "#4a3834",
      "plaqueBg": "#78231b",
      "plaqueText": "#f9e9c0"
    },
    "center": {
      "x": -766.7,
      "z": -85
    },
    "area": 14221,
    "mainGate": {
      "x": -698.54,
      "z": -97.41,
      "rotY": 1.7925,
      "nx": 0.9755,
      "nz": -0.2199,
      "width": 14
    },
    "plazaAnchor": {
      "x": -714.2,
      "z": -112.33,
      "rotY": 1.7925,
      "nx": 0.9755,
      "nz": -0.2199
    },
    "teachingBuildingAnchor": {
      "x": -732.89,
      "z": -61.68,
      "rotY": -2.9155,
      "nx": -0.2242,
      "nz": -0.9746,
      "doorX": -731.73,
      "doorZ": -71.44,
      "roofY": 32.85,
      "roofSlabY": 32.1,
      "roofX": -747.26,
      "roofZ": -58.53,
      "roofW": 24,
      "roofD": 13.6,
      "roofRotY": 0.2761,
      "buildingHeight": 32.5,
      "buildingBaseY": -0.4,
      "buildingIdx": 6951
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-35z",
    "districtId": "school_030",
    "name": "柳州市第三十五中学",
    "shortName": "柳州三十五中",
    "englishName": "LIUZHOU NO.35 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳北区",
    "motto": "宽厚立校，品正育人",
    "founded": "1958年",
    "landmarkTag": "跃进路片区 · 宽厚育人校园",
    "trivia": "始建于1958年（前身柳州市锌品厂子弟学校），秉持“让每一个生命博大厚重”理念，见证了柳北老工业区的岁月变迁。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#e8e4db",
      "secondary": "#2f5978",
      "accent": "#cf933c",
      "trim": "#404b56",
      "plaqueBg": "#22435c",
      "plaqueText": "#f8efd9"
    },
    "center": {
      "x": -466.3,
      "z": -2748.2
    },
    "area": 14077,
    "mainGate": {
      "x": -400.8,
      "z": -2732.3,
      "rotY": 1.6088,
      "nx": 0.9993,
      "nz": -0.038,
      "width": 14
    },
    "plazaAnchor": {
      "x": -413.48,
      "z": -2749.83,
      "rotY": 1.6088,
      "nx": 0.9993,
      "nz": -0.038
    },
    "teachingBuildingAnchor": {
      "x": -425.97,
      "z": -2681.71,
      "rotY": -3.0882,
      "nx": -0.0534,
      "nz": -0.9986,
      "doorX": -409.17,
      "doorZ": -2701.25,
      "roofY": 35.02,
      "roofSlabY": 31.12,
      "roofX": -405.35,
      "roofZ": -2686.53,
      "roofW": 24,
      "roofD": 8.8,
      "roofRotY": 1.6223,
      "buildingHeight": 32,
      "buildingBaseY": -0.88,
      "buildingIdx": 5591
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-18z",
    "districtId": "school_038",
    "name": "柳州市第十八中学",
    "shortName": "柳州十八中",
    "englishName": "LIUZHOU NO.18 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "崇德尚学，和谐发展",
    "founded": "1958年",
    "landmarkTag": "1958老牌初中 · 素质教育示范校",
    "trivia": "创办于1958年，柳州市首批素质教育示范初中与自治区文明单位，扎根老城区六十余载，桃李满龙城。",
    "gateStyle": "classic-brick-portal",
    "palette": {
      "primary": "#a94e3f",
      "secondary": "#ede5d8",
      "accent": "#cf9b44",
      "trim": "#4a3c37",
      "plaqueBg": "#7c2a20",
      "plaqueText": "#faeac4"
    },
    "center": {
      "x": -980.4,
      "z": 1916.4
    },
    "area": 10701,
    "mainGate": {
      "x": -1034.97,
      "z": 1906.67,
      "rotY": -1.1318,
      "nx": -0.9052,
      "nz": 0.4251,
      "width": 14
    },
    "plazaAnchor": {
      "x": -1016.46,
      "z": 1917.86,
      "rotY": -1.1318,
      "nx": -0.9052,
      "nz": 0.4251
    },
    "teachingBuildingAnchor": {
      "x": -934.62,
      "z": 1869.15,
      "rotY": -1.5708,
      "nx": -1,
      "nz": 0,
      "doorX": -947.05,
      "doorZ": 1869.1,
      "roofY": 31.25,
      "roofSlabY": 27.45,
      "roofX": -934.62,
      "roofZ": 1869.15,
      "roofW": 19.2,
      "roofD": 9,
      "roofRotY": 3.1375,
      "buildingHeight": 28,
      "buildingBaseY": -0.55,
      "buildingIdx": 8701
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-35z-beizhan",
    "districtId": "school_039",
    "name": "柳州市第三十五中学北站校区(南校区)",
    "shortName": "三十五中北站校区",
    "englishName": "LIUZHOU NO.35 MIDDLE SCHOOL · BEIZHAN",
    "tier": "middle_school",
    "district": "柳北区",
    "motto": "宽厚立校，品正育人",
    "founded": "1958年",
    "landmarkTag": "原柳州五中 · 北站片区校区",
    "trivia": "由原柳州市第五中学于2020年并入三十五中教育集团而成，地处北站路成熟老街区，校门外梧桐浓荫、烟火气十足。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#e7e4dc",
      "secondary": "#325b78",
      "accent": "#d1963e",
      "trim": "#404c56",
      "plaqueBg": "#24465e",
      "plaqueText": "#f7eed8"
    },
    "center": {
      "x": -596.6,
      "z": -1749.6
    },
    "area": 10663,
    "mainGate": {
      "x": -578.4,
      "z": -1798.89,
      "rotY": -3.1406,
      "nx": -0.001,
      "nz": -1,
      "width": 14
    },
    "plazaAnchor": {
      "x": -596.39,
      "z": -1786.87,
      "rotY": -3.1406,
      "nx": -0.001,
      "nz": -1
    },
    "teachingBuildingAnchor": {
      "x": -630.15,
      "z": -1791.45,
      "rotY": 1.5802,
      "nx": 1,
      "nz": -0.0094,
      "doorX": -613.5,
      "doorZ": -1791.5,
      "roofY": 20.49,
      "roofSlabY": 16.45,
      "roofX": -630.15,
      "roofZ": -1791.45,
      "roofW": 24,
      "roofD": 9,
      "roofRotY": 0.0031,
      "buildingHeight": 16,
      "buildingBaseY": 0.45,
      "buildingIdx": 6463
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-25z",
    "districtId": "school_042",
    "name": "柳州市第二十五中学",
    "shortName": "柳州二十五中",
    "englishName": "LIUZHOU NO.25 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "鱼峰区",
    "motto": "明礼修身，勤学向上",
    "founded": "鱼峰老牌",
    "landmarkTag": "屏山大道旁 · 依山书声校园",
    "trivia": "坐落鱼峰区屏山大道片区，背靠青翠山峦，阶梯式校园高低错落，登高教学楼天台可远眺鱼峰与箭盘山色。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#ebe6dc",
      "secondary": "#336154",
      "accent": "#d1933c",
      "trim": "#414e4a",
      "plaqueBg": "#25493f",
      "plaqueText": "#f8f0dc"
    },
    "center": {
      "x": 1380.8,
      "z": 947.4
    },
    "area": 10146,
    "mainGate": {
      "x": 1362.3,
      "z": 996.6,
      "rotY": -0.044,
      "nx": -0.044,
      "nz": 0.999,
      "width": 14
    },
    "plazaAnchor": {
      "x": 1369.79,
      "z": 962.9,
      "rotY": -0.044,
      "nx": -0.044,
      "nz": 0.999
    },
    "teachingBuildingAnchor": {
      "x": 1360.25,
      "z": 938.55,
      "rotY": 0.3477,
      "nx": 0.3407,
      "nz": 0.9402,
      "doorX": 1361.87,
      "doorZ": 943.03,
      "roofY": 22.18,
      "roofSlabY": 18.14,
      "roofX": 1360.25,
      "roofZ": 938.55,
      "roofW": 24,
      "roofD": 7.2,
      "roofRotY": -2.7939,
      "buildingHeight": 12,
      "buildingBaseY": 6.14,
      "buildingIdx": 11304
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-17z",
    "districtId": "school_050",
    "name": "柳州市第十七中学",
    "shortName": "柳州十七中",
    "englishName": "LIUZHOU NO.17 MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "柳南区",
    "motto": "厚德博学，自强乐群",
    "founded": "柳南老牌",
    "landmarkTag": "飞鹅路片区 · 精巧老城校园",
    "trivia": "地处柳南区飞鹅路繁华地段，校园紧凑精巧而充满朝气，下课铃一响，满操场都是追风打球的少年身影。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#ece7de",
      "secondary": "#365773",
      "accent": "#d4943e",
      "trim": "#444e58",
      "plaqueBg": "#274157",
      "plaqueText": "#f8f1df"
    },
    "center": {
      "x": -1165,
      "z": 1150.5
    },
    "area": 7944,
    "mainGate": {
      "x": -1219,
      "z": 1151.6,
      "rotY": -1.4957,
      "nx": -0.9972,
      "nz": 0.075,
      "width": 14
    },
    "plazaAnchor": {
      "x": -1191.08,
      "z": 1149.5,
      "rotY": -1.4957,
      "nx": -0.9972,
      "nz": 0.075
    },
    "teachingBuildingAnchor": {
      "x": -1167.6,
      "z": 1182.15,
      "rotY": -3.1137,
      "nx": -0.0279,
      "nz": -0.9996,
      "doorX": -1167.76,
      "doorZ": 1176.55,
      "roofY": 41.41,
      "roofSlabY": 37.77,
      "roofX": -1167.6,
      "roofZ": 1182.15,
      "roofW": 24,
      "roofD": 8.9,
      "roofRotY": 0.0279,
      "buildingHeight": 37.5,
      "buildingBaseY": 0.27,
      "buildingIdx": 8276
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "zhongshan-ms",
    "districtId": "school_063",
    "name": "柳州市中山中学",
    "shortName": "中山中学",
    "englishName": "LIUZHOU ZHONGSHAN MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "基础扎实，素质全面",
    "founded": "1993年",
    "landmarkTag": "河东学院路旁 · 精致书香中学",
    "trivia": "1993年创办，毗邻广西科大文昌校区，以“基础扎实，素质全面”为办学方向，与相邻大学城共享浓厚书卷气息。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#eae6dd",
      "secondary": "#2c5b6e",
      "accent": "#d49a40",
      "trim": "#3e4c54",
      "plaqueBg": "#214656",
      "plaqueText": "#f8efd9"
    },
    "center": {
      "x": 2279.4,
      "z": -2117.9
    },
    "area": 5051,
    "mainGate": {
      "x": 2322.7,
      "z": -2109.3,
      "rotY": 1.6418,
      "nx": 0.9975,
      "nz": -0.071,
      "width": 14
    },
    "plazaAnchor": {
      "x": 2303.18,
      "z": -2101.89,
      "rotY": 1.6418,
      "nx": 0.9975,
      "nz": -0.071
    },
    "teachingBuildingAnchor": {
      "x": 2270.48,
      "z": -2134.47,
      "rotY": -0.0219,
      "nx": -0.0219,
      "nz": 0.9998,
      "doorX": 2270.19,
      "doorZ": -2124.9,
      "roofY": 22.99,
      "roofSlabY": 20.01,
      "roofX": 2270.45,
      "roofZ": -2134.5,
      "roofW": 24,
      "roofD": 16,
      "roofRotY": -0.0219,
      "buildingHeight": 22,
      "buildingBaseY": -1.99,
      "buildingIdx": 10195
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "liuzhou-26z",
    "districtId": "school_035",
    "name": "柳州市二十六中及附小",
    "shortName": "柳州二十六中",
    "englishName": "LIUZHOU NO.26 MIDDLE & PRIMARY SCHOOL",
    "tier": "middle_school",
    "district": "柳北区",
    "motto": "立德启智，阳光成长",
    "founded": "柳北老牌",
    "landmarkTag": "北雀路片区 · 九年一贯记忆",
    "trivia": "位于柳北区北雀路片区，初中与附小同园相伴，从一年级红领巾到九年级毕业照，九年青春都在同一片操场度过。",
    "gateStyle": "academic-twin-wing",
    "palette": {
      "primary": "#ebe6dd",
      "secondary": "#34605c",
      "accent": "#d6943c",
      "trim": "#424e4d",
      "plaqueBg": "#264845",
      "plaqueText": "#f8f1df"
    },
    "center": {
      "x": -1107.6,
      "z": -3839.3
    },
    "area": 11247,
    "mainGate": {
      "x": -1151.17,
      "z": -3903.91,
      "rotY": -2.7828,
      "nx": -0.3511,
      "nz": -0.9363,
      "width": 14
    },
    "plazaAnchor": {
      "x": -1138.53,
      "z": -3887.29,
      "rotY": -2.7828,
      "nx": -0.3511,
      "nz": -0.9363
    },
    "teachingBuildingAnchor": {
      "x": -1118.45,
      "z": -3792.1,
      "rotY": -3.1195,
      "nx": -0.0221,
      "nz": -0.9998,
      "doorX": -1118.61,
      "doorZ": -3799,
      "roofY": 17.34,
      "roofSlabY": 13.3,
      "roofX": -1118.45,
      "roofZ": -3792.1,
      "roofW": 24,
      "roofD": 11.5,
      "roofRotY": -3.1195,
      "buildingHeight": 12,
      "buildingBaseY": 1.3,
      "buildingIdx": 4789
    },
    "crafted": true,
    "flagship": false
  },
  {
    "id": "malushan-ms",
    "districtId": "school_019",
    "crafted": true,
    "flagship": false,
    "name": "柳州市马鹿山中学",
    "shortName": "马鹿山中学",
    "englishName": "LIUZHOU MALUSHAN MIDDLE SCHOOL",
    "tier": "middle_school",
    "district": "城中区",
    "motto": "团结、诚实、勤奋、求实",
    "founded": "2018年",
    "landmarkTag": "河东马鹿山畔 · 龙城中学教育集团校区",
    "trivia": "位于城中区马鹿山路中段北侧（观山福邸北邻），属柳州市龙城中学教育集团马鹿山校区，毗邻马鹿山奇石博览园与河东新区，校园开阔现代。",
    "gateStyle": "modern-cantilever",
    "palette": {
      "primary": "#eef2f5",
      "secondary": "#2d5c8a",
      "accent": "#d49a3a",
      "trim": "#4a5d6e",
      "plaqueBg": "#234a70",
      "plaqueText": "#f7f1e1"
    },
    "center": {
      "x": 3364.2,
      "z": -3907.5
    },
    "area": 21720,
    "mainGate": {
      "x": 3428.9,
      "z": -3872.5,
      "rotY": -0.006,
      "nx": -0.006,
      "nz": 1,
      "width": 15
    },
    "plazaAnchor": {
      "x": 3425,
      "z": -3895,
      "rotY": -0.006,
      "nx": -0.006,
      "nz": 1
    },
    "teachingBuildingAnchor": {
      "x": 3415,
      "z": -3922,
      "rotY": 0,
      "nx": 0,
      "nz": 1,
      "doorX": 3415,
      "doorZ": -3913.5,
      "roofY": 42.44,
      "roofSlabY": 42.14,
      "roofX": 3415,
      "roofZ": -3922,
      "roofW": 28,
      "roofD": 12,
      "roofRotY": 0,
      "buildingHeight": 18,
      "buildingBaseY": 24.14,
      "buildingIdx": -1
    }
  }
];

/** @type {ReadonlyArray<typeof RAW_PUBLIC_SCHOOLS[number]>} */
export const LIUZHOU_PUBLIC_SCHOOLS = deepFreeze(
  RAW_PUBLIC_SCHOOLS.map((s) => ({
    ...s,
    crafted: Boolean(s.crafted),
    flagship: FLAGSHIP_SCHOOL_IDS.has(s.id),
  }))
);

/**
 * 29 所公办中学与高校在 public/data/urban-districts.json 中的精确 name 集合
 * @type {Set<string>}
 */
export const PUBLIC_SCHOOL_NAMES = new Set([
  ...LIUZHOU_PUBLIC_SCHOOLS.map((s) => s.name),
  "柳州职业技术大学A区",
]);

/**
 * 全部 29 所已实景落地（6 所 1:1 旗舰 + 23 所实测精雕）的校区 ID 与精确校名集合
 * （供 SchoolsAndCivicBuilder.js / SchoolGateAndExteriorBuilder.js / schools/index.js 精准过滤）
 * @type {Set<string>}
 */
export const CRAFTED_SCHOOL_IDS = new Set(
  LIUZHOU_PUBLIC_SCHOOLS.filter((s) => s.crafted).map((s) => s.id)
);

/** @type {Set<string>} */
export const CRAFTED_PUBLIC_SCHOOL_NAMES = new Set([
  ...LIUZHOU_PUBLIC_SCHOOLS.filter((s) => s.crafted).map((s) => s.name),
  "柳州职业技术大学A区",
]);

const BY_ID = new Map();
const BY_NAME = new Map();

for (const school of LIUZHOU_PUBLIC_SCHOOLS) {
  BY_ID.set(school.id, school);
  if (school.districtId) BY_ID.set(school.districtId, school);
  BY_NAME.set(school.name, school);
}
// 兼容旧版 urban-districts.json 中「柳州职业技术大学A区」名称查询
if (BY_ID.has("lzpu-a")) {
  BY_NAME.set("柳州职业技术大学A区", BY_ID.get("lzpu-a"));
}

export function isCraftedPublicSchool(idOrName) {
  if (!idOrName) return false;
  const key = String(idOrName);
  return CRAFTED_SCHOOL_IDS.has(key) || CRAFTED_PUBLIC_SCHOOL_NAMES.has(key);
}

export function isFlagshipPublicSchool(idOrName) {
  if (!idOrName) return false;
  const key = String(idOrName);
  if (FLAGSHIP_SCHOOL_IDS.has(key)) return true;
  const rec = BY_NAME.get(key) || BY_ID.get(key);
  return Boolean(rec && FLAGSHIP_SCHOOL_IDS.has(rec.id));
}

/**
 * 按 slug id（如 "gxust-wenchang"）或 urban-districts.json 的 districtId（如 "school_001"）查询学校
 */
export function getPublicSchoolById(id) {
  if (!id) return null;
  return BY_ID.get(String(id)) || null;
}

/**
 * 按 urban-districts.json 中的精确校名（如 "广西科技大学(文昌校区)"）查询学校
 */
export function getPublicSchoolByName(name) {
  if (!name) return null;
  return BY_NAME.get(String(name)) || null;
}
