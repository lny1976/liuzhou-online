<div align="center">

# 🌃 网上柳州 · LIUZHOU ONLINE

**3D 实景城市开放世界多人联机游戏 · 完整前后端源码（MIT 开源）**

*7.4 km × 6.0 km 柳州城中半岛与百里柳江实测地图 · 20,000+ 注册玩家实机验证 · 仅 2 个运行时依赖*

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![Three.js](https://img.shields.io/badge/Three.js-0.174-black.svg)](https://threejs.org/)
[![SQLite](https://img.shields.io/badge/Database-node%3Asqlite%20(Zero%20External%20DB)-003B57.svg)](https://nodejs.org/api/sqlite.html)

<img src="docs/screenshots/ae86-snow-bridge.jpg" alt="柳州Online AE86 雪夜文惠桥实机画面" width="92%" />

</div>

---

## 💬 写在开源之前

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

- **真实城市尺度的 3D 实景地图（`7.4 km × 6.0 km`）**
  - 收录 **17,502 栋** 实测 3D 建筑轮廓、**751 处** 城市功能区（447 座住宅小区 + 76 所学校）、**9 座跨江大桥**（文惠桥双红拱、柳江大桥、文昌大桥、红光大桥、柳江铁桥等）。
  - 手工精雕柳州标志性地标与校园：风情港、地王大厦、五星街、窑埠古镇、东门城楼、马鞍山/鱼峰山、柳州文庙、柳州工业博物馆、华润万象城、30m 柳宗元雕像、青云路早市以及 **29 所实景可进校园**。
- **54 万+ 行纯代码程序化 3D 美术（0 外部 `.glb` 模型依赖）**
  - 全仓库 **755 个 JS/MJS 模块、548,000+ 行源码**，采用纯代码程序化几何合批（`mergeWithVertexColors`）+ 自定义 `fwidth` 日式三渲二赛璐璐着色器 + 建筑师白膜双模式，兼顾端游质感与手机/集显高帧率。
- **19 款中国左舵精雕载具 + 陆海空多维玩法**
  - 包含 **AE86（可翻灯）**、五菱宏光 MINIEV 紫荆花版、五菱之光谷埠夜宵车、五菱荣光花铺车、宝骏 E100/悦也、九号潮改电驴、6 款摩托、RX-7 FD3S、Skyline GT-R R34、Countach LP 400、N Vision 74 等，全套漂移物理与胎烟系统。
  - 支持 **百里柳江游艇出海与派对**、**龙城高架云轨环线乘坐**、**全室内第一人称 18 层江景公寓**、**江边钓鱼与水族馆**、**街机/酒馆/泳池社交**、**无人机航拍**、**动态昼夜 + 雨雪极光烟花导演系统**。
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

### 管理员运营指挥台与地图地名标注

- 入口：`http://127.0.0.1:4200/admin`；首次启动自动创建超级管理员 `xiexiong`，初始密码见 `ADMIN_INIT_PASSWORD` 或 `server/AdminService.mjs` 默认配置，首次登录强制改密。
- RBAC 6 级角色：`super_admin / ops / gm_support / moderator / o2o_ops / map_editor`；新增 `map_annotations`（只读）与 `map_annotations_edit`（增删改）权限。
- **地图地名标注**：`#/map-annotations` 页面支持在 Scheme A 全城底图点选 `(X, Z)` 落点，新增 / 编辑 / 删除小学、中学、小区、地标等名称，筛选、隐藏与二次确认删除，全部写入审计日志。保存后通过 `GET /api/map/annotations` 立即同步到游戏 `M` 大地图的「地名」分类与全城零重叠标签布局。
- 首次启动幂等导入 `public/data/map-annotations.json`（246 条实测地名标注），后续以 SQLite `map_annotations` 表为准；需要重新生成初始种子时运行 `node scripts/generate-map-annotations.mjs`。

---

## 🎮 核心操作快捷键

| 按键 | 功能说明 |
| :--- | :--- |
| `W / A / S / D` | 步行 / 骑行 / 驾驶移动 |
| `Shift` / `Space` | 奔跑 / 氮气加速 · 跳跃 / 手刹漂移 |
| `F` | 全场景交互（进出公寓与校园教学楼、乘云轨、与街头 NPC 对话、游艇/道具互动） |
| `E` / `U` | 上下车 / 打开 3D 车库召唤与切换 19 款载具 |
| `L` / `X` / `Q` | 开关车灯（含 AE86 翻灯）/ 双闪 / 鸣笛 |
| `M` | 打开全城探索地图（搜索地标、大桥、名校、云轨站与快传） |
| `V` | 切换第一人称 / 第三人称视角（室内自动锁定第一人称） |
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
│   ├── map/                # 7.4km×6.0km 地形、柳江水系、路网、9 座大桥、精雕地标与 29 所校园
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

- **作者**：阿雄爱折腾（谢雄 / [@tiancaixiexiong1997](https://github.com/tiancaixiexiong1997)）
- **特别鸣谢**：每一位进入过《柳州Online》、在文惠桥漂移、在柳江边放烟花、给我提过建议的 20,000+ 位玩家！

如果这个开源项目帮到了你，欢迎 **Star ⭐ / Fork 🍴 / 提交 PR**，一起把更多城市的烟火气装进 3D 开放世界里！
