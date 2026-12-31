# 🌃 网上柳州 · LIUZHOU ONLINE

**3D 实景城市开放世界多人联机游戏 · 完整前后端源码（MIT 开源）**
(注：展示的图片中有“AI生成”水印为作者使用AI工具将图片调清晰后留下的水印，图片为真实游戏内容展示）

*7.4 km × 8.8 km 柳州城中半岛、百里柳江与南岸片区实测地图 · 20,000+ 注册玩家实机验证 · 仅 2 个运行时依赖*

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![Three.js](https://img.shields.io/badge/Three.js-0.174-black.svg)](https://threejs.org/)
[![SQLite](https://img.shields.io/badge/Database-node%3Asqlite%20(Zero%20External%20DB)-003B57.svg)](https://nodejs.org/api/sqlite.html)

<img src="docs/screenshots/ae86-snow-bridge.jpg" alt="柳州Online AE86 雪夜文惠桥实机画面" width="92%" />

</div>

---

## 🆕 本 Fork 更新（lny1976/liuzhou-online）

> 本仓库基于 [`tiancaixiexiong1997/liuzhou-online`](https://github.com/tiancaixiexiong1997/liuzhou-online) 分叉，在原作者完整开源版本的基础上新增了 **3 项内容**（东方明珠塔、地图南扩、飞艇 A 线与乘坐飞艇）。原项目代码、玩法与风格**保持原样未做任何删改**，MIT 协议与原作者署名完整保留。

### 1️⃣ 新增地标：东方明珠塔（河东东翼）· 360m

<img src="docs/screenshots/oriental-pearl-tower-day_aigc_label.png" alt="东方明珠塔 河东东翼 360m 滨江观景地标实机画面" width="92%" />

一座完全由 **纯代码程序化生成**的滨江电视塔，位于河东片区开阔绿地 `(2000, 0)`，总高 **360m**（地王主塔 303m 的 1.19 倍），是全城新的一处天际线焦点。

| 项目 | 数据 |
| :--- | :--- |
| 落点坐标 | `(X = 2000.0, Z = 0.0)`，地面标高 `+0.3m` |
| 朝向 | `-1.398 rad`（局部 +Z 朝西北，正对柳江与风情港主视角） |
| 总高 | **360m**（塔身 4.6–360.3m，塔顶信标 358.5–361.5m） |
| 塔基三足外缘半径 | 24m |
| 圆形观景广场半径 | 28m |
| 排斥区半径 | 34m（抑制程序化建筑、行道树、夜灯与车流进入塔基） |
| 周边净距 | 最近建筑 104m · 柳江水面 543m · 最近道路中心线 74m · 最近既有精雕地标排斥区 712m |
| 观景点（可传送） | `(1960, 0)`，正对塔身仰视 |
| 渲染开销 | **6 个合批 mesh · 79,296 三角面 · 5 种材质 · 0 动态光源** |
| 碰撞策略 | 仅基座与三足落地墩显式标记 `obstacle`，高空结构不生成整塔空气墙 |

**建模细节**（`src/map/landmarks/OrientalPearlTower.js`，579 行）：

- **12 瓣切面珍珠球体**：下球、中球各 12 瓣、上部太空舱 8 瓣，球面带 **经线肋骨 + 纬向环带**骨架，非光秃球体
- **多段收分塔身** + 桁架横梁 + 窗棂竖挺
- **环形观景平台与栏杆**（`OrientalPearl_ObservationGlass`，106–319m 高度段的独立玻璃部件）
- **基座广场台阶、铺装镶嵌、景观护柱**
- **三渲二赛璐璐材质**（珍珠粉 / 银白 / 深蓝玻璃），与全城「二次元轻潮 × 建筑白膜」色板统一
- **夜景仅靠 emissive 自发光**：4 种材质的 `emissiveIntensity` 随昼夜插值变化，**不增加任何动态光源**

**已完整接入游戏各系统**：排斥区（`LandmarkExclusions.js`）· 懒加载水合（`main.js`）· 碰撞（`WorldCollision.js`）· 三渲二描边（`AnimeOutlinePass.js`）· 积雪表面（`SnowSurfaces.js`）· 移动端性能分级（`PerformanceManager.js`）· 全城地图标记与快速传送（`CityMapRenderer.js` / `GameHUD.js`）

> 📍 **怎么去看**：打开游戏按 `M` 打开全城探索地图 → 搜索「东方明珠塔」→ 点传送，即会把你送到塔正前方的仰视观景点。

<img src="docs/screenshots/oriental-pearl-tower-map_aigc_label.png" alt="全城探索地图中的东方明珠塔条目与标记点" width="92%" />

### 2️⃣ 地图南扩：`maxZ` 2000 → 4800（7.4km × 6.0km → **7.4km × 8.8km**）

原项目的地图底座南边界裁在 `Z = 2000`，实测数据其实早已覆盖到 `Z = 4798`。本次把底座边界、联机坐标钳制与全城地图底图纹理一并对齐到实测数据的真实范围。

| 项目 | 变化 |
| :--- | :--- |
| 底座边界 `PLINTH_BOUNDS.maxZ` | `2000` → **`4800`** |
| 地图尺寸 | 7.4km × 6.0km → **7.4km × 8.8km**（面积 44.4 → 65.1 km²） |
| 新增区域 | `Z ∈ [2000, 4800]`（河东以南的开阔片区） |
| 新区域内容 | **3,274 栋建筑 · 428 条道路 · 19 片水域 · 133 片公园**（直接取自 `geometry.json` 既有实测数据，无需重新测绘） |
| 联机坐标钳制 | 服务端 `COORD_LIMIT_XZ` 4500 → **4800**，`server.mjs` 出生点 Z 上限同步放宽 |
| 全城地图底图 | 2048/4096 两档 webp 底图**重新烘焙**，比例尺改为按 `maxZ` 计算 |
| 碰撞网格覆盖 | 扩展至 7.4km × 8.8km，单次 `resolveMove` 仍 < 0.2ms（零热路径 GC 分配） |

> ⚠️ **已知限制**：南扩区的建筑 / 道路 / 水域 / 公园直接读取 `geometry.json`，但**真实小区与学校 POI 仍只覆盖原核心区** `Z ∈ [-4000, 2000]`（29 所公办院校全部位于核心区）。补齐南扩区 POI 需要补全 `gis-data/` 下的原始高德与 OSM 数据后重跑 `scripts/extract-urban-districts.mjs`。

### 3️⃣ 新增飞艇 A 线「城中·柳江画廊环线」与乘坐飞艇

沿柳江 U 形江湾环绕城中半岛的**低空观光飞艇航线**：四座系留塔车站与「龙城云轨 1 号环线」同名车站步行接驳，串起窑埠古镇、文庙、马鞍山、青云老街与东堤岸线。飞艇不仅会自动巡航，还可以**登艇乘坐**——走上艇顶露天观景甲板，随飞艇 360° 俯瞰百里柳江与 303m 地王天际线。

| 项目 | 数据 |
| :--- | :--- |
| 航线 | A 线 · 城中·柳江画廊环线（闭合环线，31 个航点） |
| 线路全长 / 一圈耗时 | 约 **12.1 km** / **1018s ≈ 17 分钟**（含四站各停靠 45s） |
| 高度 | 巡航绝对高程 **150m** · 系留塔顶浮台站台 **120m** |
| 速度 | 巡航 16 m/s（约 58 km/h）· 进出站缓行 5 m/s |
| 四座车站（顺行） | 窑埠·工博站 → 文庙·马鞍山站 → 青云·西来站 → 东堤·壶东站 |
| 登艇点 | 各站基座外金色落客环 / 朱红登艇站牌；东堤·壶东站系留塔位于江面，登艇点设在最近东岸的**岸边接驳点** |
| 乘坐操作 | 登艇点按 **F** 登艇 → 自动进站并沿环线巡航；按 **V** 切换「电影环绕视角 / 艇顶观景甲板第一视角」；按 **F** 下艇（停靠时回本站，飞行中送至就近站） |
| HUD | 顶部显示「飞艇 A 线 · 柳江画廊」、停靠站/下一站、发车倒计时或到站时间与当前视角 |
| 全城地图 | 按 **M** 可见朱红虚线航线、四座系留塔站点与「飞艇 A 线 · 柳江画廊环线」图例 |
| 规划校验 | `node scripts/verify-airship-route.mjs` 航线、站点与建筑/地面净空校验通过 |

**实现细节**：
- `src/map/transit/AirshipModel.js`：纯代码程序化飞艇模型，含艇顶露天观景甲板、暖金栏杆与朱红舱口
- `src/map/transit/AirshipRouteA.js`：A 线 31 个航点、四站与登艇点规划数据
- `src/map/transit/AirshipStations.js`：四座系留塔、环形浮台、登艇站牌与金色落客环
- `src/map/transit/AirshipSystem.js`：巡航/停靠、登艇/下艇、电影视角与甲板第一视角、HUD 状态
- `src/ui/CityMapRenderer.js`：全城地图飞艇 A 线航线与站点绘制

> 🧪 已通过 Chromium 实机全流程测试：登艇 → **V** 切换双视角 → 飞行中就近下艇 → 东堤·壶东站岸边接驳点登艇/下艇，控制台 0 报错。

### 📋 本 Fork 改动清单

在原有 2 项 Fork 更新（3 个提交、23 个文件）基础上，新增第 3 项飞艇 A 线与乘坐飞艇功能（相对 `dev` 净增 14 个文件、+1,689 / −20 行，含 2 张全城地图底图重烘焙）。全部为新增式改动，未触碰既有玩法逻辑：

```text
feat: add Oriental Pearl Tower landmark        # 新增东方明珠塔 + 全系统接入
feat: expand south map boundary to Z=4800       # 地图南扩 + 联机钳制 + 底图重烘焙
refine: detail Oriental Pearl Tower geometry    # 珍珠球分瓣、经纬肋骨、栏杆窗棂、台阶护柱
feat(airship): 在原始地图上添加飞艇 A 线「城中·柳江画廊环线」  # 飞艇模型、四站、航线与全城地图航线
feat(airship): 添加乘坐飞艇功能（F 登艇/下艇、电影视角与艇顶甲板第一视角）  # 登艇点、观景甲板、乘坐 HUD 与双视角
```

核心改动文件：

| 文件 | 改动 |
| :--- | :--- |
| `src/map/landmarks/OrientalPearlTower.js` | 🆕 新增，579 行程序化建塔 |
| `src/main.js` | 注册图层、懒加载水合与元信息；接入飞艇提示优先级、乘坐生命周期与触屏操作 |
| `src/map/LandmarkExclusions.js` | 新增塔基排斥区 |
| `src/map/MapBounds.js` | 南边界 `maxZ` 扩至 4800 |
| `src/ui/GameHUD.js` | 全城地图新增塔条目与传送；新增飞艇 HUD、视角/下艇按键提示与飞艇图标 |
| `src/ui/CityMapRenderer.js` | 底图比例尺与尺寸对齐新边界；绘制飞艇 A 线朱红虚线航线与四站标记 |
| `src/map/transit/Airship*.js` | 🆕 飞艇模型、A 线航线与四站、系留塔与登艇点、巡航/乘坐系统 |
| `scripts/verify-airship-route.mjs` | 🆕 飞艇航线净空与站点规划校验 |
| `src/map/physics/WorldCollision.js` | 碰撞覆盖范围扩展 |
| `src/engine/PerformanceManager.js` | 移动端常驻渲染分级 |
| `src/engine/AnimeOutlinePass.js` / `SnowSurfaces.js` | 描边与积雪白名单 |
| `server.mjs` / `server/MultiplayerServer.mjs` | 联机坐标钳制放宽 |
| `AGENT.md` / `LAYOUT.md` | 地图尺寸、地标坐标基准同步更新 |

---

## 💬 下面为原作者自述，照录保留。

大家好，我是 **阿雄（阿雄爱折腾）**，一名在广西柳州做本地新媒体代运营的普通从业者，并非传统游戏公司出身。

过去这段时间，我靠 AI 协同开发，把家乡柳州的城中半岛、百里柳江、跨江大桥、街头烟火气搬进了浏览器里的 3D 开放世界——没想到上线后陆续迎来了 **20,000+ 名真实玩家注册体验**。

随着人数越来越多，服务器运维、修 Bug、版本迭代，一个人实在扛不住了。在过完圣诞节后，官方体验服将正式停服；为了让这份大家一起逛过的柳州继续活下去，我决定将 **`《柳州Online》` 全部前后端源码以 MIT 协议完整开源**。

无论你是想：
- 直接在本地或自己的云服务器部署开服，接着做更新；
- 替换地图与地标数据，**改造成你自己的家乡城市 Online**；
- 还是学习 **AI 辅助构建 50 万+ 行超大型 Three.js + WebSocket 多人联机工程** 的架构与规范（仓库内完整保留了 [`AGENT.md`](AGENT.md) 与 [`LAYOUT.md`](LAYOUT.md) 开发圣经）——

全都欢迎免费拿去用！如果这个项目给了你一点灵感，点一颗 **Star ⭐** 就是对我最大的支持。

---

## 📸 实机画面一览

| ❄️ 雪夜文惠桥 · AE86 翻灯漂移 | 🐋 柳江上空 · 极光烟花与灵鲸巡游 | 🛥️ 百里柳江 · 多人游艇派对 |
| :---: | :---: | :---: |
| ![AE86 雪夜文惠桥](docs/screenshots/ae86-snow-bridge.jpg) | ![极光烟花灵鲸](docs/screenshots/spirit-whale-fireworks.jpg) | ![柳江游艇派对](docs/screenshots/liujiang-yacht-party.jpg) |

---

## ✨ 核心亮点与硬核规模

- **真实城市尺度的 3D 实景地图（`7.4 km × 8.8 km`）**
  - 收录 **17,502 栋** 实测 3D 建筑轮廓、**751 处** 城市功能区（447 座住宅小区 + 76 所学校）、**9 座跨江大桥**（文惠桥双红拱、柳江大桥、文昌大桥、红光大桥、柳江铁桥等）。
  - 手工精雕柳州标志性地标与校园：风情港、地王大厦、五星街、窑埠古镇、东门城楼、马鞍山/鱼峰山、柳州文庙、柳州工业博物馆、华润万象城、30m 柳宗元雕像、青云路早市、**东方明珠塔（360m 滨江观景塔）** 以及 **29 所实景可进校园**。
- **54 万+ 行纯代码程序化 3D 美术（0 外部 `.glb` 模型依赖）**
  - 全仓库 **755 个 JS/MJS 模块、548,000+ 行源码**，采用纯代码程序化几何合批（`mergeWithVertexColors`）+ 自定义 `fwidth` 日式三渲二赛璐璐着色器 + 建筑师白膜双模式，兼顾端游质感与手机/集显高帧率。
- **19 款中国左舵精雕载具 + 陆海空多维玩法**
  - 包含 **AE86（可翻灯）**、五菱宏光 MINIEV 紫荆花版、五菱之光谷埠夜宵车、五菱荣光花铺车、宝骏 E100/悦也、九号潮改电驴、6 款摩托、RX-7 FD3S、Skyline GT-R R34、Countach LP 400、N Vision 74 等，全套漂移物理与胎烟系统。
  - 支持 **百里柳江游艇出海与派对**、**龙城高架云轨环线乘坐**、**飞艇 A 线登艇空中观光**、**全室内第一人称 18 层江景公寓**、**江边钓鱼与水族馆**、**街机/酒馆/泳池社交**、**无人机航拍**、**动态昼夜 + 雨雪极光烟花导演系统**。
- **极简架构 · 仅 2 个运行时依赖 · 零外部数据库**
  - 前端原生 ES Modules + `three`；后端纯 Node.js 原生 HTTP/WebSocket（`ws`）+ 内置 `node:sqlite` + AOI 空间网格分片同步，**无需安装 MySQL / Redis / Nginx**，一台普通轻量云服务器即可支撑 50–100 人同服联机。

---

## 🚀 30 秒本地启动（Quick Start）

### 环境要求
- **Node.js 24+**（使用内置 `node:sqlite`；建议使用最新 Node 24 LTS）
- 现代桌面或移动端浏览器（支持 WebGL 2）

### 一键运行

```bash
# 1. 克隆仓库
git clone https://github.com/tiancaixiexiong1997/liuzhou-online.git
cd liuzhou-online

# 2. 安装依赖（仅 three / ws + 开发工具）
npm ci

# 3. 启动本地开发与多人联机服务
npm run dev
```

启动成功后，浏览器打开：

- **标准完整体验（含登录/注册/云存档）**：`http://127.0.0.1:4200/`
- **免登录直入城内试玩**：`http://127.0.0.1:4200/?autostart=1&quality=balanced`
- **导演拍片模式 + 全车解锁 + F2 自由航拍**：`http://127.0.0.1:4200/?autostart=1&director=1&unlockall=1`

> 💡 **提示**：若不想在项目内留下测试数据库，可用临时目录启动：
> ```bash
> DATA_DIR="$(mktemp -d)" npm run dev
> ```
> 默认首次运行会自动在 `server/data/` 下创建干净的本地 SQLite 数据库，不含任何线上玩家数据。

---

## 🎮 核心操作快捷键

| 按键 | 功能说明 |
| :--- | :--- |
| `W / A / S / D` | 步行 / 骑行 / 驾驶移动 |
| `Shift` / `Space` | 奔跑 / 氮气加速 · 跳跃 / 手刹漂移 |
| `F` | 全场景交互（进出公寓与校园教学楼、乘云轨、飞艇登艇/下艇、与街头 NPC 对话、游艇/道具互动） |
| `E` / `U` | 上下车 / 打开 3D 车库召唤与切换 19 款载具 |
| `L` / `X` / `Q` | 开关车灯（含 AE86 翻灯）/ 双闪 / 鸣笛 |
| `M` | 打开全城探索地图（搜索地标、大桥、名校、云轨站与快传；查看飞艇 A 线航线与四站） |
| `V` | 切换第一人称 / 第三人称视角（乘坐飞艇时切换「电影环绕视角 / 艇顶观景甲板第一视角」；室内自动锁定第一人称） |
| `B` / `I` / `K` | 打开生活中心（柳州手记/房产/游艇/萌宠）/ 好友面板 / 排行榜 |
| `P` / `Tab` | 无人机自由航拍与拍照 / 表情动作轮盘 |
| `R` / `Esc` | 位置安全脱困 / 暂停与关闭弹窗 |

---

## 🗂️ 项目目录概览

```text
liuzhou-online/
├── index.html              # 主入口页
├── server.mjs              # 主服务入口（静态资源 + API + WebSocket 联机）
├── server/                 # 多人联机核心（AOI 网格、SQLite 持久化、认证、烟花/钓鱼/游艇/审核/后台）
├── src/
│   ├── main.js             # 客户端主循环与子系统编排
│   ├── engine/             # 渲染管线、三渲二赛璐璐材质、动态昼夜天穹、雾效与光照
│   ├── map/                # 7.4km×8.8km 地形、柳江水系、路网、9 座大桥、精雕地标、29 所校园与飞艇 A 线
│   ├── player/             # 角色控制、19 款纯代码载具、物理碰撞、车库棚拍与漂移胎烟
│   ├── game/               # 房产公寓、游艇水运、高架云轨、钓鱼水族馆、街机/酒馆/泳池与小游戏
│   ├── npc/                # 街坊 NPC 流式对象池、日夜作息与雨天撑伞
│   ├── net/                # 客户端多人同步与远端角色插值插帧
│   ├── ui/                 # 统一二次元轻潮 HUD、大地图、车库、生活中心与交互弹窗
│   └── admin/              # 世界导演台与运维管理后台（可实时调雪/极光/烟花/天气）
├── public/                 # 实测地理 JSON、音频、贴图与片头航拍视频
├── scripts/                # 生产打包、地理数据清洗/补全、碰撞与实机自动化验收脚本
├── deploy/                 # systemd、Caddy 反代、热发布脚本与环境变量模板
├── docs/                   # 玩法说明、UI 设计规范与实机截图
├── AGENT.md                # 完整 AI 协同开发架构规范与工程铁律
└── LAYOUT.md               # 全城实景地标与坐标索引手册
```

更多深度技术细节请直接阅读：
- 📘 **工程架构与 AI 协同开发铁律**：[`AGENT.md`](AGENT.md)
- 🗺️ **全城地标坐标与空间布局表**：[`LAYOUT.md`](LAYOUT.md)
- 🌿 **城市生活与玩法动线设计**：[`docs/CITY_LIFE.md`](docs/CITY_LIFE.md)
- 🎨 **统一 UI 设计语言与 Token 规范**：[`docs/UI_DESIGN_SPEC.md`](docs/UI_DESIGN_SPEC.md)
- 🚢 **生产环境部署与运维指南**：[`deploy/README.md`](deploy/README.md)

---

## 🛠️ 改造成「你自己的城市 Online」

这套引擎的地图底座与玩法系统已经高度模块化，你可以按以下步骤把它变成任何一座城市：

1. **替换地理底座**：参考 `public/data/geometry.json` 结构，使用 `scripts/backfill-gaode-buildings.mjs` 与 `scripts/extract-urban-districts.mjs` 导入你所在城市的 OSM / 高德建筑、水系与路网数据。
2. **调整地图边界与出生点**：在 `src/map/MapBounds.js` 中修改城市坐标范围与核心坐标原点。
3. **定制城市地标与大桥**：参照 `src/map/landmarks/` 与 `src/map/bridges/` 的纯代码建模模式（借助 AI + [`AGENT.md`](AGENT.md) 中的开发铁律），逐座雕琢你家乡的地标建筑与地名路牌。
4. **本地验收**：运行 `npm run verify:collision`、`npm run verify:roads` 或 `npm test` 自动化验证碰撞与运行状态。

---

## ☁️ 生产环境构建与部署

```bash
# 1. 构建生产压缩产物（esbuild + Brotli / Gzip 预压缩）
npm run build

# 2. 复制环境变量模板并填写自己的管理员密码与域名（deploy/.secrets/ 已列入 .gitignore）
mkdir -p deploy/.secrets
cp deploy/server.env.example deploy/.secrets/server.env
```

仓库内已附带完整的 **Caddy HTTPS 反代配置**（`deploy/Caddyfile`）、**systemd 守护服务**（`deploy/liuzhou-online.service`）、**零停机发布脚本**（`deploy/deploy.sh`）以及 **SQLite 自动备份脚本**（`deploy/backup-db.sh`），详情参见 [`deploy/README.md`](deploy/README.md)。

> 如果你需要为大体积音视频配置独立对象存储/CDN，构建时可传入：
> ```bash
> node scripts/build-prod.mjs --media-base=https://cdn.your-domain.com
> ```

---

## 📄 开源协议与致谢

本项目采用 **[MIT License](LICENSE)** 开源——你可以自由使用、修改、学习、二次开发甚至商用，只需保留原始版权声明。

- **原作者**：阿雄爱折腾（谢雄 / [@tiancaixiexiong1997](https://github.com/tiancaixiexiong1997)）
- **本 Fork 维护者**：[@lny1976](https://github.com/lny1976) —— 新增东方明珠塔地标、地图南扩与飞艇 A 线（含乘坐飞艇），原作者代码与署名完整保留
- **特别鸣谢**：每一位进入过《柳州Online》、在文惠桥漂移、在柳江边放烟花、给我提过建议的 20,000+ 位玩家！

如果这个开源项目帮到了你，欢迎 **Star ⭐ / Fork 🍴 / 提交 PR**，一起把更多城市的烟火气装进 3D 开放世界里！
