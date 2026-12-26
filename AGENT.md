# AGENT.md — 《网上柳州 / LIUZHOU ONLINE》开发规范（2026-12-15 同步版）

## 一、当前真实状态（截至 2026-12-15）

项目已全面完成 **阶段 0 / 阶段 0.6 / 阶段 1 / 阶段 2** 及 **12/01 美术、载具矩阵与实景地标大扩容**，形成可完整试玩的「柳州城中半岛 3D 开放世界 × 第二人生 × 本地生活 O2O 雏形」：

### 1. 地图与实景地标（`9.6km × 9.6km` 柳州城中半岛、河东文昌与南北东扩片区，`X ∈ [-4800, 4800], Z ∈ [-4800, 4800]`；2026-12 先南扩至 `Z = 4800`，再四向扩至 `geometry.json` 实测全量上限，完整保留原核心区与全部既有地标、标注）
- **实测地理与基础设施**：`public/data/geometry.json`（实测地形、百里柳江水系、立体路网与高架、**17,502 栋建筑轮廓**——在保留原 14,946 栋基础上，由 `scripts/backfill-gaode-buildings.mjs` 瓦片拼接零破坏补全 **+2,556 栋高德 18 级实测建筑**，东扩区 `X ∈ [3200, 4200]` 建筑密度提升 60%，0 路/河/云轨/地标冲突）与 `public/data/urban-districts.json`（由 `scripts/extract-urban-districts.mjs` 基于原始 GIS 数据生成 **751 处城市功能区**：447 座住宅小区 + 1,021 道真实东/南/西/北门、76 所真实学校 + 146 道校门，当前仍覆盖原 `Z ∈ [-4000, 2000]` 核心区；南扩区建筑/道路/公园直接读取 `geometry.json`，真实小区与学校 POI 待补齐 `gis-data/` 原始高德与 OSM 数据后重跑该脚本扩展）；**管理员可维护的地名标注**：`public/data/map-annotations.json`（由 `scripts/generate-map-annotations.mjs` 生成，246 条实测小学/中学/小区/地标，GCJ-02→WGS84→世界米制投影并做河道与重名校验）首次启动幂等导入 SQLite `map_annotations` 表，`/api/map/annotations` 供游戏 M 大地图实时读取，管理员后台 `/admin#/map-annotations` 支持点选落点与增删改；新增**文昌路下穿东环大道**（`WenchangUnderpass.js`）敞口下穿通道与分层通行；底座由 `X ∈ [-3200, 4200], Z ∈ [-4000, 4800]` 四向扩至 `X ∈ [-4800, 4800], Z ∈ [-4800, 4800]`（`MapBounds.js`，92.16 km²），完整覆盖河东文昌与南扩片区；
- **9 座跨江大桥**：柳江大桥、文惠桥（双红拱）、文昌大桥（含两侧非机动车道）、红光大桥、柳江铁桥、广雅大桥、壶西大桥、壶东大桥、白沙大桥（`src/map/bridges/`）；
- **全城核心与航拍实景地标群**（`src/map/landmarks/`，精确坐标索引见 [`LAYOUT.md`](LAYOUT.md)）：
  - 风情港、地王大厦/步步高/人民广场/五星街（商厦与美食街）、窑埠古镇、东门城楼、马鞍山/鱼峰山、金沙角、西来古寺、市委东门、白沙白帆广场；
  - 实景扩建：**柳州文庙**（`LiuzhouWenmiao.js`）、**柳州工业博物馆**（`LiuzhouIndustrialMuseum.js`）、**青云路街巷**（`QingyunMarketBlock.js`）、**沿江双馆/东堤码头/壶东连廊/文昌桥北棋盘挑台等航拍设施**（`LiujiangAerialSites.js`）、**柳州华润万象城**（`LiuzhouMixC.js`，9 可见 Mesh / 0 动态光源，文昌路南侧正对广西科大南大门，严格实拍方位：西北青绿彩釉玻璃主入口 `the mixc 萬象城` + 东侧 `金逸影城 IMAX` + 西侧 `极致万象` 巨屏 + 东翼砖红女儿墙与蓝顶 BRT 候车廊 + 屋顶单条曲线有机采光天窗 + 西北香槟青铜波浪水景喷泉 + 东侧深青玻璃红字 `华润大厦` 与白色竖肋双塔，已接入 `LandmarkExclusions.js` `liuzhou-mixc`、`M` 大地图快传及 `window.__MAP_STUDIO__.mixc`）、**30m 柳宗元雕像（静兰路）**（`LiuZongyuanStatue.js`，7 可见 Mesh / 0 动态光源，按实测 GPS 坐落西江路×静兰路真实山坡 `(3930.4, +107.9)`，浅暖灰干挂花岗岩唐代立像持书卷与圆弧幞头 + 绿坡浮雕墙 + 观景广场，已接入 `LandmarkExclusions.js` `liu-zongyuan-statue`、`M` 大地图快传及 `window.__MAP_STUDIO__.liuZongyuanStatue`）；
  - 玩家居所：**柳江湾景公寓 1802 室**（`PlayerApartmentBuilding.js`，位于 `(-56, 348)`，18 层高区地坪高出地面 `55.94m`，落地江景窗正对柳江与文惠桥）；
- **街区生活**。`LivingDistricts.js` 按街区和观察距离更新街景，`CityRhythm.js` 统一六个时段的商铺、通勤与街坊活动。街坊有 194 份路线和作息，含固定岗位。`NpcSystem.js` 统一控制可见人数，街坊上限为 17 人，紧凑模式 9 人，随总预算缩减。`StreetAmbience.js` 管理环境声和街头演奏。新增固定物沿用静态碰撞，收摊与换时段保持通行边界稳定。
- **柳州手记**。九个街区各有两段见闻、一封纸船来信。好友会合和柳东合奏单列。`CityNotes.js` 与 `ResidentProfile.mjs` 处理档案，`MeetingPlaces.js` 提供双方共用的会合坐标，家庭展示读取房主进度。具体路线见[第一次逛柳州](docs/CITY_LIFE.md)。柳东新区是独立缩景，走风情港西天井上层的接驳点。
- **城景与氛围**：全城分片区建筑配色（`LiuzhouDistrictPalettes.js`）、沿江冠层植被与洋紫荆花树（`LiujiangRiversidePlanting.js` / `BauhiniaBlossomLayer.js`）、夜景灯光与 160m 流式街景（`StreetChunkStreamer.js`，全城 1,400+ 小区/学校/医院/机关/公园大门与 29 所公办校主门统一 14m–16m 防遮挡前坪清障）、`UrbanDistrictKit.js` / `ResidentialCompoundsBuilder.js`（全城 1,100+ 社区大门保安亭退居左侧门墩后方 + 围墙无缝接拢门柱 0 浮空）与 `WorldCollision.js`（单根红白自动抬杆道闸对齐净空车道，55m 激活 / 11m 平滑抬升 72°）+ `MeshObstacleGrid.js` 物理碰撞与可行走面；`ClayToonMaterials.js` 支持单材质 `shadowLift` / `indirectShadowTint` 传参，消除背阳冷灰影。
- **「龙城云轨」1号空中观光环线**（`src/map/transit/`）：8.8km 零建筑/零大桥/零喷泉穿模闭合跨座式单轨环线（`SkyMonorailRoute.js`，外弧绕行风情港音乐喷泉与水上冲关赛道）、16 Draw Call 3D 箱梁+检修步廊+223 根 Y 型墩/水中承台+赛博双色导光条（`SkyMonorailTrack.js`）、8 座高架弧顶观光站+联动半高屏蔽门+街面玻璃观光电梯+1Hz LED 到站屏（`SkyMonorailStations.js`）、5 列 3 编组全景观光列车（`SkyMonorailTrain.js`，暖木复古内饰+落地巨窗+0 动态光源）与无缝三态乘车状态机（`index.js`：玻璃电梯上下 / 站台 `G` 快进候车 / 步行穿门或 `F` 登车 / 车内 3 节自由漫步 / `F` 无遮挡切换车头与侧窗观景位 / `V` 车外电影视角 / `R` 治愈电钢 / `M` 大地图 8 站快传 / Neo-Anime 双拼报站胶囊与自动淡出景观字幕）。
- **全市 29 所公办名校全覆盖实景系统**（`src/map/schools/`，遵循「市长城市规划与建筑总准则」与「1:1 实拍旗舰 + 实测实景校园」架构，**29/29 全部建成可玩、`M` 地图 0 `规划中`、0 动态光源**）：
  - **`isCraftedSchool: true` 全城市长总规自动防护**：`LandmarkExclusions.js` 登记全部 **29 所**公办学校独占排斥区（`isCraftedSchool: true`，剔除 331 栋粗糙程序化白膜），自动联动 `TerrainAndRiverLayer.js`（跳过公园地皮穿深）、`RoadNetworkLayer.js`（裁除校内无名/支路车道与马路牙子，含 `社湾路` 穿柳职大校内段，保留全部外围主干道）、`StreetChunkStreamer.js`（禁刷杂树凉亭 + 29 校主门 16m 前坪净空）与 `SchoolsAndCivicBuilder.js`（跳过重复通用围墙/门楼/球场）；
  - **公共建筑精雕组件库与全校互动闭环**：`SchoolBuildingKit.js` 提供 3 大广西校园立体低面原型（`emitGalleryTeachingBlock` 外廊教学楼、`emitDormitoryBlock` 阳台+屋顶太阳能宿舍楼、`emitCampusHallOrLab` 礼堂/食堂/实验楼，单栋 ~400–1,200 三角面）；全部 29 校均内置 `<= 700m` 距离裁剪与 `SchoolPlayableInteriorBuilder.js` 完整闭环（`F` 进入专属多媒体教室 + 5 色粉笔黑板涂鸦持久化 + 全校 FM 广播喊话 + 电铃 + 推开天台铁门登上真实露天教学楼观景天台）；
  - **6 所 `1:1实景` 实拍精雕旗舰校园**（`FLAGSHIP_SCHOOL_IDS`，各配备 ArcGIS z=18 正射 + `verified/` 实拍档案与 `SURVEY.md`，`M` 地图置顶高亮 `1:1实景`）：
    1. **广西科技大学（文昌校区） (`gxust-wenchang`)**：`src/map/schools/gxust/`（文昌路南大门正对万象城、宗元广场双水池/白石桥/白玉升旗台、266m 科教中心+40m 观景天台、第四教学楼青蓝鼓楼、东环大道西大门纯白波浪柱+平顺石板坡道、鹿鸣湖、图书馆、体育馆及全校 54 栋 `SchoolBuildingKit` 教学/宿舍群）；
    2. **柳州铁一中学（城站校区） (`liutie-yizhong`)**：`src/map/schools/liutie/`（城站路 391 号暖米白双峰三拱镜面地球仪北大门、无缝围墙与大榕树前坪、#3390 主楼+高三(1)班+18.2m 观景天台、50 年代红砖平房精神园、#3405 U 型教学楼、#3387 办公楼、天蓝体育馆、400m 跑道与全部精雕教学/宿舍楼）；
    3. **柳州市龙城中学（本部 · 东台路 44 号） (`longcheng-ms`)**：`src/map/schools/longcheng/`（三根倾斜米黄紫座圆柱与三只金色飞鸽 + 朱红「龙城中学」斜墙正大门、方格升旗广场、5F 白砖朱红栏杆「主教学楼」+ 东斜柱顶层玻璃阁楼 + 16.3m 露天观景天台、白顶体育馆 `#6759`、250m 红跑道）；
    4. **柳州市第三中学（三中路 86 号） (`liuzhou-3z`)**：`src/map/schools/liuzhou3z/`（三阶文化石圆塔 + 白石狮 + 弧角浅石悬挑金字「柳 州 三 中」西大门、三中路紫荆花道、`#5640` 可玩主楼+19.2m 天台、天蓝大屋顶体育馆 `#5645`、400m 跑道与 15 栋实景校舍）；
    5. **柳州市第八中学（本部 · 屏山大道 385 号） (`liuzhou-8z`)**：`src/map/schools/liuzhou8z/`（不对称分翼流线灰白悬挑大门 + 深绿玻璃斜角门卫室、`#11951` 玫瑰粉带屋顶红字「柳 州 八 中」第一教学楼+17.1m 天台、`#11862` 白色圆形镂空屋顶冠环办公综合楼、`#11949` 金黄百叶第二教学楼、白顶体育馆 `#11728` 与 400m 跑道）；
    6. **柳州职业技术大学（社湾校区 · 社湾路 28 号） (`lzpu-a`)**：`src/map/schools/lzpu/`（100% 社湾实景，0 官塘混用——白色大理石「柳州职业技术大学」校名墙 + 浅黄砖柱黑铁艺紫荆围墙、喀斯特山谷深基座 `#12334` A 区行政教学楼+露天观景天台、石砌护坡 400m 山谷跑道、天蓝顶 `#14652` 体育馆、7F 纯白方格 `#14691` 图书馆及全部 43 栋纯白天蓝饰山谷校舍）；
  - **其余 23 所 `实景校园` 实测公办中小学及职业院校**（含新增东扩区 `柳州市马鹿山中学` `malushan-ms`，`SurveyedPublicSchoolBuilder.js`）：基于 `urban-districts.json` 真实边界/操场与 `geometry.json` 实测楼栋自动拼装封闭 3D 围墙、无缝校门、平整前坪、`SchoolBuildingKit.js` 外廊教学楼/阳台太阳能宿舍、升旗台校训石、标准跑道球场与完整可玩教室/天台（单校仅 7 可见 Mesh）。

- **萝卜洲夜场地图试玩**。入口在 [IslandPreview.js](src/map/landmarks/luobozhou-sunset-bar/IslandPreview.js)。[ClubPlan.js](src/map/landmarks/luobozhou-sunset-bar/ClubPlan.js) 统一舞池、架空环廊和水上路线的标高，[RiverPlan.js](src/map/landmarks/luobozhou-sunset-bar/RiverPlan.js) 统一六栋水屋与栈桥。改动地表时同时核对岛面与全城地形切口、走面、碰撞、游泳水位、舞者脚底和 [岛内小地图](src/ui/IslandWayfinding.js)。[环廊与阶梯](src/map/landmarks/luobozhou-sunset-bar/ClubDeck.js) 和 [水屋栈道](src/map/landmarks/luobozhou-sunset-bar/JettyDeck.js) 各段共用边线，铺面只保留一层。走面灯带写入材质，勿再叠同高装饰面。[沿江后台](src/map/landmarks/luobozhou-sunset-bar/StageQuay.js) 两端各有九级踏面和一块接岸平台，复查挡板、梁顶和坡道的相对高度。灯架复用旧种植穴的碰撞范围，对岸接驳区保留原有绿化。[北岬灯塔](src/map/landmarks/luobozhou-sunset-bar/NorthBeacon.js) 和[紫荆热气球](src/map/landmarks/luobozhou-sunset-bar/BauhiniaBalloon.js) 共用护栏坐标及夜场时钟，两根缆绳在护栏上的端点固定。用 `npm run verify:island -- --play` 复查合批后的水平面和九条通路。详见 [地图基准](LAYOUT.md) 和 [本机试玩与验证](deploy/README.md)。十人竞技仍未开放。
- **萝卜洲桌游**。[ClubTables.js](src/map/landmarks/luobozhou-sunset-bar/ClubTables.js) 为八张骰桌和两张球桌提供坐标、桌号与台面尺寸。实景桌面共用主相机，离桌还原视角。掀盅前仅向本人下发暗骰。台球由服务端校验座次、距离和轮次，客户端重放击球，球停后按服务端结果校准。开局、离桌、观战、超时及免费规则用 `npm run verify:club` 复查。登岛范围沿用 `onLuobozhou`，保留接驳，禁召车、取船和垂钓。船靠岛时由酒吧的空间音量控制电台淡出。
- **五店球房**。[PoolPlan.js](src/map/billiards/PoolPlan.js) 定义五家店的门口、分房键、存档落点与各 20 桌。地图入口、室内碰撞、桌面相机与服务端距离校验都共用这份数据。门店在 [CityVenueMasterPlan.js](src/map/CityVenueMasterPlan.js) 注册，`IndoorZoneManager` 统一处理出入和视角。实景入口走路到门前按 F，观战免费。用 `npm run verify:tables` 复查骰规、100 桌准入、超时与结算。
- **竞技钓场**。风情港 24 个钓位、四座免费钓台和对应的服务器范围共用 [FishingPlan.js](src/game/fishing/FishingPlan.js)。[Fishery.js](src/game/fishing/Fishery.js) 负责北京时间换鱼、分区和回收额度，[FishFight.js](src/game/fishing/FishFight.js) 让服务端复算控竿输入。[FishingService.mjs](server/FishingService.mjs) 在 SQLite 中保存逐尾称重、单尾日榜和回收流水。鱼种 `id` 与活鱼 `catchId` 分开，住宅与鱼护按同一编号交换，访客只看房主的在缸清单。静态距离裁剪只对 `LiujiangFishingSites` 生效。
- **龙城电玩城**。万象城北门通往同一间室内大厅。入口、机台与碰撞定义在 [ArcadePlan.js](src/game/arcade/ArcadePlan.js)，服务器按室内分组和距离校验投篮与对弈。正在玩的玩家独享操作视野，旁观者保留同场可见性。街头固定游乐设施、临时约棋与猜码均已退役，保留自带乐器的演奏。规则和实走验证分别用 `npm run verify:arcade` 和 `npm run verify:fishing`，详见[本地说明](deploy/README.md)。
- **坐卧交互**。家具在建模时用 [RestSpots.js](src/map/RestSpots.js) 登记局部坐垫高度和朝向。流式街区销毁时同步移除点位。`RestSystem.js` 只查附近网格，`StreetAvatar.js` 根据 `NetSyncFlags.js` 里的坐卧标记驱动同一套骨架。室内朝向名片或电脑时优先使用眼前物件，低头对准椅垫能坐下。屏幕提示、触屏动作与键盘共用 `resolvePrimaryFAction`。断线只记起身落点，不保存占座。云轨 36 个车厢侧座由 `TRAIN_BENCHES` 跟随各节车厢的坐垫和朝向，靠门时优先下车。落座和到站时单独传站台恢复点，不改变其他乘客看到的姿态。

### 2. 完整开端与账号云存档（阶段 0 & 阶段 0.6）
- **空中动作同步**。客户端在 WS hello 中声明 `measuredVy`，行人、两轮车和汽车以米/秒上报带符号的竖直速度。批量位置包原有十个字段的位置不变，只有竖直运动时才追加第十一项。旧包使用高度插值。`verify:multiplayer` 分开检查普通跳跃、两人实际升空与落地、地面弱网弧线和聊天气泡。
- **入城加载**在玩家选择进入且通过维护检查后开始。`CityGeometrySource.js` 复用同一次地形下载。桌面实时建图时，`ParallelRoads.js` 先交付道路布局，再移交路面缓冲。`ParallelBuildings.js` 等楼栋数据和布局都齐备后只提交一次。`WorkerProgress.js` 跟踪路网批次和建筑分块，空闲超时及总时限独立。地标、校园与桥梁复用等待时间，桌面首帧前完成装配。移动轻量模式分批装配校园与出生点附近的地标，较远地标仍按需加载。二维底图排在几何和街区数据之后，预烘焙模式先校验整图。可选分块格式第 4 版同时保留基础横道和片区另外绘制的过街带。静态建筑包围体与法线见 `StaticGeometry.js`，道路面按页写入 `RoadSurfaceMesh.js`，立鱼峰的山壳采样见 `PeakSurface.js`。
- **账号与存档**由 `AuthService.mjs`、`SqliteStore.mjs`、`ResidentSession.js` 和 `PlayerProgressStore.js` 协作。新的登录会话会清理旧回调，退出时等待正在保存的进度。未确认存档按账号保留，旧版冲突需要重新读档，禁止覆盖另一账号。
- **首次入城**从注册、取名和捏脸到户政办证、回到 1802 公寓。新账号入城礼包为 600 柳州币（`EconomyCatalog.js` 的 `STARTING_COINS`）。完成首次骑九号获得 90，生活指南展示下一项目标与差额。换号刷新引导、钱包与券包。
- **入城街景**。普通新账号办证后在 1802 醒来，快速启动 `?autostart=1` 才直接站在风情港。门厅玻璃取自公共文惠桥版画，不能引用玩家相框。两层飘花按公寓外墙范围淡出，不改变室外风场。交车光圈的高度由玩家距离控制。首次下楼在九号前分散落点，按视野和窗口选起始朝向，给任务卡、阿龙和车留出空间。公寓入口的桌面回家提示靠右，完整门牌保留在悬停提示里。交车操作和首骑奖励由阿龙用一条字幕说明，任务卡会将按键换成触屏操作。再次下楼沿用普通落点。泊位与交车站位由 `ApartmentArrival.js` 统一计算。沿柳江路下穿时，街景画廊和西天井门楣负责引导玩家走向上层步道。橱窗、餐车与摊主都是环境布景，不注册商户、付费入口或任务。地图测试覆盖近景显隐、通道和碰撞清理。普通跟拍时，视线在玩家处结束。车身在玩家面前时保留可见模型和实体碰撞，小游戏继续使用原镜头保护范围。
- **东门·湾景站**。`BayviewAccess.js` 记录街面电梯与斑马线的位置。调整滨江东路、站口和种植时，检查新手导航点、横道两端、候车亭和车道高程。`CrosswalkIndex.js` 与 `TrafficYield.js` 让车流按标线和行人位置减速。`verify:roads` 校验基础路网和片区新增标线的礼让范围，`verify:life` 回放公交车和小车占用横道的时序。`npm run verify:sop` 的 S6 会检查站前净空、按 F 上下站台后的镜头和报站条避让。首乘奖励以云轨实际乘车状态为准，候车提示和风景介绍只负责展示。站牌与报站条共用 `getTrainDoorPhase`，分别显示开门中、可上下车和停止上客，S6 按完整时刻表校验。`ElevatorCamera.js` 单独限制步行镜头，不依赖开门时暂时移除的车身碰撞。
- **全室内强制第一人称**：`IndoorZoneManager.js` 统一接管公寓、办证大厅及后续可进入 O2O 门店（自动锁第一人称、屏蔽 `V` 键、调整舒适 FOV 与步速、隔窗低通衰减室外雨风声）；
- **昼夜与动态天气**。游戏内一天为 48 分钟。常规六种天气沿用原有雨丝、湿润反光、雨声与远雷。世界导演台可设置小雪、大雪、风雪和积雪消融，冬季轮换默认关闭。服务端和客户端共用 `WeatherTimeline.js`，按服务器实际时间推进，昼夜暂停不影响天气。

### 3. 角色与 19 项载具（1 台电驴、6 台摩托、12 项四轮与组合载具）
- **角色系统**：`StreetAvatar.js`（无损合批 5 可见 Mesh，支持男女双体型、7 款 3D 发型、百褶裙/休闲裤/工装裤与全套表情动作 `Emotes.js`，行走第一人称支持 `FirstPersonArms.js`）；
- **全套中国左舵（`+X` 主驾）纯代码载具矩阵**（统一由 `VehicleRegistry.js` 手感预设表与 `GarageThumbnailStudio.js` 3D 棚拍缩略图驱动，`PlayerController.js` 统一驾乘与漂移物理 + `DriftSmokeSystem.js` 胎烟）：
  1. 九号猎户座 · 柳州潮改电驴（`NinebotScooter.js`）
  2. 幼兽、维斯帕、CB400、肥仔、Ninja H2、龙城赤影（`MotorcyclesClassic.js`、`MotorcyclesPerformance.js`）
  3. 五菱宏光 MINIEV 马卡龙紫荆花版（`WulingMiniEV.js`）
  4. 五菱之光 · 谷埠夜宵车（`GubuNightVan.js`）
  5. 五菱荣光 · 柳江花铺（`LiujiangFlowerTruck.js`）
  6. 宝骏 E100（`BaojunE100.js`）
  7. 宝骏悦也 · 窑埠露营版（`YepCamper.js`）
  8. 本田 City + Motocompo 折叠摩托（`Motocompo.js`）
  9. 柳江银梭 / 经典收藏车系（`AE86Car.js`、`GarageCollectorCars.js` & `CollectorCoachwork.js`：AE86、RX-7 FD3S、Skyline GT-R R34、兰博基尼 Countach LP 400、现代 N Vision 74）。

- 两轮车的车头和车尾按实际尺寸检查。`PlayerController.facingYaw` 给角色、街头道具和回放取朝向。`travelYaw` 给路人取行驶方向，倒车反向，漂移沿速度方向。碰撞回归见 `scripts/lib/checkBikeClearance.mjs`。

### 4. 活城 NPC、滨江漂移与街头玩法闭环
- **龙城百业暂时隐藏**。客户端和服务端共用 `src/game/trades/TradeAvailability.js` 中的 `DRAGON_CITY_TRADES_ENABLED`。关闭时保留职业账本，普通车旁摆摊仍由 `stall` 单独控制。启用后按 `5` 或点击 HUD 入口。`src/game/trades/` 共用派单、连续驾驶、备料、街坊记忆和按真实时间轮换的事件规则，`src/ui/trades/` 负责订单台和路上提示。`src/npc/TradeCustomers.js` 共用街坊对象池与人数上限，候客注册动态碰撞，乘客复用副驾挂点。`server/TradeService.mjs` 从同步流取驾驶样本，结算时原子更新账号账本和柳币。参见[玩法说明](docs/CITY_LIFE.md)与[验收](deploy/README.md)。
- **活城街头 NPC**：`NpcCatalog.js` + `NpcSystem.js`（28 人 GTA 式流式对象池、三级 LOD 与 12Hz 中景降频、轻量贴地、共享几何体雨天自动撑伞、鸣笛 `Q` 横移避让与 4 槽复用吆喝气泡、室内 0 开销隐藏、联机动态缩容）；
- **漂移挑战引擎**：`MissionManager.js`（60 秒滨江漂移挑战）；
- **生活中心与 2 Draw Call 街头特效**：`LifestyleHubModal.js`（`B` 键开关，收纳穿搭/宠物/房产/游艇/无人机/摆摊/社交玩法）+ `StreetPropsSystem.js`（严格 `<= 2` Draw Call `InstancedMesh` 烟花/音箱/露营特效池 + `SoundEngine.js` 音效）。

---

## 二、开发铁律（全阶段强约束）

1. **地图几何保护**：建筑、桥梁、地标、路网与地形是高投入资产，**改材质/着色不改几何**，除非明确要求。
2. **50–100 人联机纯代码建模硬红线**。所有新增人物、载具、精品地标与 O2O 可进室内商铺须遵守[美术规范](.agents/rules/art-style-contract.md)和[联机一致性规范](.agents/rules/multiplayer-parity-contract.md)。
   - 中国左舵 `+X` 主驾、`桂B` 柳州车牌、0 系统 Emoji、0 异地残留文案；
   - 静态部件 `mergeWithVertexColors` 合批 + 顶点色、分段节制、模块级共享原型缓存池；
   - 远端载具与所有建筑/地标 **0 实时动态光源**（夜景统一用自发光 + 地面假光斑）；
   - O2O 可进入商铺室内家具合批并注册 `45m` 懒显示裁剪；
   - 新资产合入前必须运行 `measureAsset()` 体检确认全部达标。
3. **双时钟解耦铁律**：
   - **视觉时钟**：`48 分钟 = 游戏 1 天`，昼夜与天气由服务器同步；
   - **商业时钟**使用服务端真实时间戳。券的有效期、每日任务与核销不随视觉时钟加速，O2O 日报和券面按北京时间展示。
4. **全室内强制第一人称铁律**：所有可进入室内空间（玩家公寓、办证大厅、未来 O2O 旗舰门店）统一注册至 `IndoorZoneManager.js`，入室自动切第一人称并锁定 `V` 键，离室瞬间恢复室外视角偏好。
5. **业务数据归属**。角色成长经 `PlayerProgressStore.js` 读写，业务模块禁止另写玩家本地存档。服务端钱包、骰桌收支与券流水由 SQLite 事务更新。卡券、到访、门店报表分别使用券流水、去重访问编号和门店编号，严禁把前端点击数当成交量。
6. **调试与拍片**。本地支持 `?autostart=1`、`?director=1`（含 `F2` 航拍）、`?unlockall=1` 和 `?quality=mobile|balanced|high`。旧链接 `low` 等同 `mobile`。
7. **文档与目录同步**。项目根目录不留一次性测试脚本或临时截图目录。结构变更同步更新 `AGENT.md`、`LAYOUT.md` 和[启动、测试与发布说明](deploy/README.md)。
8. **【硬门禁】零瞬移真按键通关验收（彻底杜绝空气墙）**：
   - 凡新增或修改赛道、闯关、道路、攀爬、可进室内，**Playwright 自动化验收严禁使用 `teleport` / `position.set` 跳过中间过程**；
   - 必须以真实键盘输入（`W/A/S/D/Shift/Space/C/E/F/G`）从起点物理走/跳/开过每一个接缝、浮台与弯道直到终点；一旦前方无可见障碍却停滞超过 `0.5s`（空气墙），测试直接 **FAIL**，未通过绝不汇报完工。
9. **【硬门禁】3D 建模品质下限红线（与性能上限同等强制，杜绝纸片与积木感）**：
   - **严禁零厚度纸片**：护栏、栏杆、墙体、招牌框架、挡板必须有真实 3D 厚度与立柱/骨架，严禁用两排顶点拉一片薄面当护栏；
   - **严禁原味方砖硬凑**：拱门/充气结构必须有饱满圆弧分段与围边气囊；大型路面/浮台必须具备表面材质层次（防滑纹、标线、路肩、箭头、灯具与配景），禁止单色大平板；
   - **严禁删旧换糙**：改造已有精雕地标（如马鞍山）时，必须保留或升级原有高精度结构（如原有 178m 玻璃观景台、钢梁基座与电梯站厅），严禁为图省事覆盖降级。
10. **【硬门禁】先结构清单 + 近景特写质检 + 单模块逐个闭环**：
    - 写 3D 建模代码前必须先明确几何结构清单（厚度、立柱间距、纹理贴图、配景件）与底层碰撞交互（如水上赛道豁免 `inWaterBlocked`）；
    - 交付前必须额外拍摄**近景细节特写图**（护栏立柱近景、拱门/浮台边缘近景、弯道近景、全局航拍），按「文庙 / 青云路 / 15 辆精雕车」同标准逐张自检过审；
    - 严禁一次并行赶工多个大型 3D 玩法模块，必须**一次专攻并闭环验收 1 个模块**，用户认可后再启动下一个。
11. **【核心设计观 · 市长城市规划与建筑总准则】游戏级无缝拼接与融合，严格优先于 1:1 原始 GIS 还原**：
    - 目标是打造**「一眼像柳州、走近全是精品游戏质感」**的开放世界，严禁为了迁就原始 OSM/GIS 线段而保留穿插引桥底部的断头残路、贴在白砖人行道上疯狂 Z-fighting 的冗余 `footway` 纸条、错台割裂的路口路缘石或尖刺锯齿三角；凡 GIS 原始数据与游戏级无缝拼接冲突时，一律先做拓扑清洗、低净空裁除、实心封底与圆角平滑倒角。
    - **(1) 四界分明、层层退界**：严格遵守「市政道路 → 人行道/行道树绿带 → 闭合围墙/大门 → 地块内部」四层空间秩序；校门/小区大门必须严丝合缝嵌在围墙正线，门前保留 `6–15m` 平整退界前坪，严禁悬空骑马路牙子或被无关商铺夹击；
    - **(2) 路归路、院归院，自动清障**：全城所有住宅小区、学校、医院、政府、公园大门前 `12–14m` 退界区（`StreetChunkStreamer.js` `createGateForecourtGuard`）严禁流式街景刷凉亭、杂树、桌椅或垃圾桶挡门；精雕校园与地标院内（`RoadNetworkLayer.js` `clipRunOutsideCraftedSchools`）自动裁除侵入院内的市政支路车道白线与马路牙子，同时完整保留外围市政主干道；
    - **(3) 实拍优先、零造假、无图则规整补齐**：有实拍照片的校园与地标必须 1:1 还原真实建筑外立面、招牌方位与色温，绝不凭空编造不存在的雕像/假门楼；无实拍区域按该校/该地块统一风貌规整建立，严禁混入违和商铺；
    - **(4) 一地标一片区**：每精雕一座地标或名校，同步统筹周边 `50–100m` 马路退界、邻近小区围墙衔接与绿化过渡，一律按 **地面 1.6m 人眼视角** 逐点验收；
    - **(5) 实拍并排对照 + 零瞬移真按键 + 0 动态光源硬门禁**：交付前必须完成实拍图并排对照、真实 `WASD/F` 零瞬移穿透验收与 `0` 动态光源体检。
12. **【硬门禁】UI 设计系统唯一规范（严禁冒出多套割裂 UI）**：
    - 全项目所有 UI 必须严格遵守 [`docs/UI_DESIGN_SPEC.md`](docs/UI_DESIGN_SPEC.md) 并直接复用 [`src/ui/ui-tokens.css`](src/ui/ui-tokens.css) 的 `--lz-*` Token 与 `.lz-*` 基础原语类（现代二次元轻潮 × 硬轮廓漫画感：云白 `#f4f6f9` / 纯白 `#ffffff` + 炭黑描边 `#14181f` + 荧光青柠 `#ccf73a` 配炭黑字 + 柳江翠绿 `#00b894` + 珊瑚红 `#ff4d5a` + 硬偏移阴影）；
    - 严禁退回已废弃的深色毛玻璃风、紫蓝赛博渐变或引入系统 Emoji；所有新增弹窗必须严格按规范表的 `z-index` 注册并互斥管理，避免遮挡小地图与右上功能栏。
13. **【硬门禁】碰撞体系开发硬规则（Collision Contract，常驻规则见 `.agents/rules/collision-contract.md`）**：
    - **显式标记优先，禁止依赖命名正则碰运气**：所有实心竖向结构（墙体、桥墩、站台立柱、门柱、护栏、玻璃围栏、摊位、售货机、粗树干、防撞柱、石碑）必须显式标记 `mesh.userData.obstacle = true`（强制覆盖 `OBSTACLE_SKIP_ALWAYS_RE`、低透明度玻璃与大 `InstancedMesh` 阈值）；严禁把地面桥墩/雨棚立柱/防撞柱混入 `obstacle = false` 的顶棚或装饰网格；薄栏杆/护栏/桌椅/细栅栏（竖向跨度 `<= 0.38m`）同时标记 `mesh.userData.isThinBarrier = true`（由 `StaticMerge` 分桶透传保留）；确需穿行的结构变量必须附带 `// collision-allow-passthrough: <原因>` 注释；
    - **全图层接入与 `DetailTiler` 透传**：凡经 `engine.addLayer(...)` 挂载的新 3D 图层，必须接入 `obstacleGrid.addStaticLayer` / 内部自注册 / 或同时设置 `mesh.userData.extraObstacle = true` 与 `group.userData.extraObstacleMeshes`（确保经过 `DetailTiler` 切块销毁原网格后仍被注册）；流式区块与玩法场馆经 `obstacleGrid.addDynamicSource` 注册（同时支持普通 `THREE.Mesh` 与 `InstancedMesh`，并在 `blockedAt()` 同步刷入相交任务）；2D 围墙与 3D 围墙必须单一数据源（`builtCompoundWalls` / `builtCompoundGates`），严禁出现隐形空气墙；
    - **动态实体统一 OBB / 圆形碰撞**：所有停放/部署载具（含出摊尾门/天幕）、移动云轨列车、摆放街头道具与 NPC 必须接入 `WorldCollision` 动态碰撞 API（`setDynamicOBB` / `setDynamicCircle`，驾驶自身载具传 `ignoreDynamicId`），销毁/回收时必须 `removeDynamicOBB` / `removeDynamicCircle`；驾车使用真实尺寸多点 OBB 轮廓检测（禁止单圆或重叠跳过漏洞）；室内家具/大冰箱必须登记至 `roomBounds.obstacles`；自定义地表提供者必须实现 `sampleSurface` 返回 `{ y }` 与 `resolveHorizontal` 返回 `{ normalX, normalZ }`；
    - **提交前强制门禁**：凡涉及地图图层、地标、校园、室内、载具、NPC 或玩法物体的改动，完工前必须执行 **`npm run verify:collision`**（静态合约检查 + 真实键盘 Playwright 实机碰撞回归），退出码 `0` 方可交付。

---

## 三、项目目录树（2026-12-15）

```text
├── index.html / server.mjs / package.json
├── AGENT.md                              # 项目开发规范与真实状态总览（本文件）
├── LAYOUT.md                             # 9.6km × 9.6km 地标、九桥与航拍细部坐标基准
├── deploy/README.md                      # 本地启动、隔离验收、备份和发布回切说明
├── .agents/rules/                        # 美术、工艺、碰撞、联机一致性、部署规则
├── docs/
│   ├── CITY_LIFE.md                     # 街区路线、来信、联机和生活目标
│   └── UI_DESIGN_SPEC.md                 # 官方唯一 UI 设计系统规范（强制遵守，配合 src/ui/ui-tokens.css）
├── server/
│   ├── AuthService.mjs / SqliteStore.mjs / DatabaseHealth.mjs
│   ├── StaticEncoding.mjs                 # 静态编码协商与预压缩校验
│   ├── WalletLedger.mjs / CouponLedger.mjs / O2OCatalogStore.mjs / O2OAnalyticsStore.mjs
│   ├── ResidentProfile.mjs / CityMeetups.mjs  # 档案规范化与合并、好友相约
│   ├── MultiplayerServer.mjs / BarDiceManager.mjs / BarLoungeManager.mjs / PoolManager.mjs
│   ├── ArcadeRooms.mjs / FishingService.mjs
│   ├── WeatherDirector.mjs               # 全服天气校验、定时轮换与 SQLite 恢复
│   └── data/                             # 运行期用户/邀请码/会话数据（HTTP 静态访问 403 保护）
├── public/
│   ├── audio/id-booth-greeting.mp3       # 户政办证大厅语音问候
│   ├── data/                             # geometry.json / urban-districts.json 实测地图数据
│   │                                    # map-annotations.json 为管理员可维护的地名标注种子（246 条）
│   └── textures/
│       ├── notebook/                     # 游戏内取景图和步行指引，含桥上小展共用图
│       ├── pbr/                          # 建筑/地面 PBR 贴图
│       └── ui/                           # 实景加载背景与办事员头像（liuzhou-river.webp 等）
├── scripts/
│   ├── lib/                              # 临时库、构建文件清单、实机路径、逐帧记录
│   ├── extract-urban-districts.mjs       # 城市功能区数据提取工具
│   ├── generate-map-annotations.mjs      # 地名标注种子生成（GCJ-02→WGS84→世界米制，河道与重名校验）
│   ├── verify-release.mjs                # npm test 由干净目录安装、构建并串行执行全部验证
│   ├── verify-wallet.mjs / verify-o2o.mjs / verify-recovery.mjs
│   ├── verify-rendering.mjs / verify-performance.mjs / verify-endurance.mjs
│   ├── verify-snow*.mjs                  # 天气协议及可单独运行的降雪实景检查
│   ├── verify-tables.mjs                    # 两类对局、通票、双人开局与账本
│   ├── verify-arcade*.mjs / verify-fishing*.mjs / verify-aquarium-journey.mjs
│   ├── verify-club.mjs / verify-island.mjs  # 坐卧、骰桌、台球规则与岛上通路
│   ├── compose-liujiang.mjs               # 离线生成自动电台的三首柳江配乐
│   ├── verify-life.mjs                   # 手记、街道、马鞍山东梯、相约、合奏、做客与回家
│   ├── verify-map.mjs                    # 全城取景、街道导览、商户显隐与桌面和触屏地图操作
│   └── verify-collision.mjs              # 全城碰撞静态门禁 + Playwright 自动化回归脚本（npm run verify:collision）
└── src/
    ├── main.js                           # 全量总装配入口（地图/玩家/NPC/任务/道具/UI/鉴权）
    ├── dev/
    │   └── PlayerViewBenchmark.js        # 实机视角帧率与渲染基准测试工具
    ├── engine/                           # 渲染器、昼夜天气、音效、性能分档、静态合批与导演台
    │   ├── MapStudioEngine.js / ClayToonMaterials.js / AnimeOutlinePass.js
    │   ├── WorldClockAndWeather.js / AtmospherePalette.js / GhibliSkyAndAtmosphere.js
    │   ├── weather/                      # WeatherTimeline 与 SnowSystem，含雪花、积雪材质、遮挡
    │   ├── SoundEngine.js / PerformanceManager.js / DetailTiler.js / StaticMerge.js
    │   ├── CityGeometrySource.js / StaticGeometry.js
    │   ├── BootSettings.js / BootProgress.js / FirstFrameUpload.js / SingleFlightLoader.js
    │   ├── CreaseEdges.js / QualityTier.js / ProjectedDetailCuller.js
    │   ├── CityView.js / DistantFacade.js / GroveDetail.js / StaticMapMatrices.js
    │   ├── StreetAmbience.js
    │   ├── TitleStage.js / DirectorStudio.js / SpeedBlurPass.js / ViewmodelPass.js
    │   └── UrbanPBRTextures.js / OpenSpaceMapper.js
    ├── map/                              # 地形水系、路网下穿、9 大桥、实景地标、功能区、碰撞与街景
    │   ├── MapBounds.js / CityOrientation.js / LandmarkExclusions.js / BuildSteps.js / RestSpots.js
    │   ├── navigation/                   # RoadNavSystem.js 与 GroundIntersections.js 负责路网和地面支路接通
    │   ├── layers/                       # Terrain/Road/Viaduct/WenchangUnderpass/ProceduralBuildings/Palettes
    │   │   ├── YintaiTower.js / RiversideHomes.js          # 桥南商场与斜冠、沿江住宅
    │   │   ├── RoadSurfaceMesh.js / RoadFootprintIndex.js
    │   │   ├── WorkerProgress.js
    │   │   ├── ParallelRoads.js / RoadWorker.js / RoadPlanTransfer.js
    │   │   └── ParallelBuildings.js / BuildingWorker.js / BuildingTiles.js
    │   ├── bridges/                      # 9 座跨江大桥 + BridgeKit
    │   ├── landmarks/                    # 9 大传统地标 + 文庙/工博/青云路/沿江航拍/万象城/柳宗元雕像/玩家1802公寓
    │   │   ├── liudong/                  # 会展中心、图书馆、滨水步道、接驳与声光广场
    │   │   ├── ApartmentDaylight.js / ApartmentPorch.js   # 1802 窗光与门厅石材、玻璃
    │   │   └── fengqing-port/           # 步道与摊车、双钻玻璃、影城与住宅的共用楼廓
    │   ├── urban/                        # 商业/住宅/校园/公园城市功能区，共用 BlossomBorder 与 PromenadeMaterials
    │   │   ├── LivingDistricts.js / StreetKit.js / StreetGarden.js / StreetLight.js
    │   │   ├── ClockCourt.js / PortGarden.js / ShophouseBlocks.js
    │   │   ├── GubuStreetPlan.js / YufengBoulevard.js / YufengGarden.js
    │   │   └── MuseumCourt.js / SquareGallery.js / LongchengSquare.js
    │   ├── atmosphere/                   # 洋紫荆花树、沿江冠层植被、城市光场与夜景灯光
    │   ├── street/                       # 160m 流式街景与柳州微缩资产
    │   ├── transit/                      # 「龙城云轨」1号环线（Route/Track/Stations/Train/index）
    │   ├── schools/                      # 全市 29 校实景校园（Catalog/SchoolBuildingKit/SurveyedBuilder/6 旗舰校/PlayableInterior/index）
    │   └── physics/                      # WorldCollision.js / MeshObstacleGrid.js
    ├── player/                           # 角色骨架、第一人称手臂、19 项载具与漂移物理
    │   ├── PlayerController.js / VehicleRegistry.js / ProceduralAssetUtils.js
    │   ├── BikeClearance.js                # 两轮车前后碰撞、擦墙与退出车位
    │   ├── PlayerInput.js / PlayerUmbrella.js / OverheadIndex.js
    │   ├── StreetAvatar.js / FirstPersonArms.js / Emotes.js / DriftSmokeSystem.js
    │   ├── MotorcyclesClassic.js / MotorcyclesPerformance.js / WulingMiniEV.js / AE86Car.js
    │   ├── GubuNightVan.js / LiujiangFlowerTruck.js / BaojunE100.js / YepCamper.js
    │   ├── Motocompo.js / NinebotScooter.js
    │   └── GarageCollectorCars.js / CollectorCoachwork.js / ShopTruckModel.js
    ├── npc/                              # 活城街头 NPC 系统
    │   ├── NpcCatalog.js                 # 街头身份皮肤与活态互动台词库
    │   ├── StreetResidents.js / NeighbourhoodRoutes.js / StreetGestures.js
    │   └── NpcSystem.js                  # 流式池、三级 LOD、雨天撑伞、鸣笛避让与联机动态缩容
    ├── game/                             # 核心玩法、存档、室内管理与互动特效
    │   ├── AuthClient.js / PlayerProgressStore.js / IndoorZoneManager.js
    │   ├── RestSystem.js / IslandTableView.js / LiveDiceTable.js / DiceHand.js
    │   ├── arcade/ / fishing/ / LiujiangFishingSystem.js / Basketball3DGame.js / NightMarketRingToss.js
    │   ├── PoolSystem.js / PoolRules.js / PoolRoom.js / PoolProps.js
    │   ├── IdPhotoBooth.js / IdCardCutscene.js
    │   ├── ResidentSession.js / EconomyCatalog.js / Day1Director.js
    │   ├── O2OMerchantSystem.js / O2OAnalytics.js / CouponTerms.js
    │   ├── CityRhythm.js / CityNotebook.js / CityNotes.js / NotesWalk.js / NotesTitles.js
    │   ├── MeetingPlaces.js / WalkInvites.js / WalkPiano.js / FriendTravel.js / GuestEntry.js
    │   ├── PersonalPlans.js / EarningRoutes.js / ScenicStamps.js
    │   ├── MissionManager.js             # 滨江漂移挑战
    │   └── StreetPropsSystem.js          # <=2 Draw Call 烟花/孔明灯/音箱/露营特效池
    └── ui/                               # 现代二次元轻潮 × 硬轮廓漫画感统一 UI 体系（规范见 docs/UI_DESIGN_SPEC.md）
        ├── ui-tokens.css                 # 全局单一 CSS Token 与 .lz-* 基础原语（index.html 加载）
        ├── StartMenu.js / AuthModal.js / GameHUD.js
        ├── arcade/ / AnglingHud.js / FisheryBoard.js / FishCollectionPanel.js / AquariumViewer.js
        ├── LiveDiceHud.js / PoolHud.js / TableStyles.js
        ├── CityMapRenderer.js / CityAtlas.js / CityAtlasControls.js / AtlasRoads.js
        ├── CharacterCreator.js / DressingMirror.js / RegistrationDesk.js / ClerkDialogue.js
        ├── GameHUDStyles.js / CouponWallet.js / ResidentIdentity.js / ResidenceEntry.js
        ├── GarageMenu.js / GarageThumbnailStudio.js
        ├── LifestyleHubModal.js / O2OMerchantModal.js / FriendsModal.js / LeaderboardModal.js
        ├── MeetupPane.js / LiudongGuide.js / notebook/  # 约朋友、接驳指引与手记
        └── EmoteWheel.js / EmoteIcons.js
```

---

## 四、运行方式与快捷键

- **本地开发**使用 Node 24 和锁文件。运行 `npm ci` 后用 `DATA_DIR="$(mktemp -d)" npm run dev` 启动临时库，访问 `http://127.0.0.1:4200`。省略 `DATA_DIR` 会使用项目数据目录。
- **商户展示默认关闭**。后台「运维与发布控制」可单独开启「商户展示、领券与广告」。街头摊位、城市活动与市民贺词独立运行。新手测试和地图测试均使用临时库，详见[本地验收说明](deploy/README.md)。
- **验收**运行 `npm test`。正式长测用 `npm run verify:release -- --extended`，包含 30 分钟混合负载。性能目标、截图位置与部署要求见[发布说明](deploy/README.md)。
- **桌上对战**。`TableRules.js` 共用 10 秒决策时钟和档位，服务端的 `TableLedger.mjs` 独立管理通票与单局预留。开发环境可用 `ENABLE_TABLE_STAKES=0` 关闭对战金额，正式环境默认关闭，显式 `ENABLE_TABLE_STAKES=1` 才开放。旧骰局开关不再启用转账。市区台费和对战金额分开，萝卜洲免台费。
- **常用 URL 参数**：
  - `http://127.0.0.1:4200/?autostart=1&quality=balanced`（免登录直入城内验收）
  - `http://127.0.0.1:4200/?director=1&unlockall=1`（导演拍片模式 + 全车解锁）
- **核心操作快捷键**：
  - `W / A / S / D`：步行 / 骑行 / 驾驶移动（`Shift` 奔跑或氮气加速、`Space` 跳跃或手刹漂移）
  - `F`：全场景互动（公寓/大厅进出、观景/衣柜、与街头/地标 NPC 对话集章、龙城云轨观光电梯/上下车/切换全景观景位、实景精雕校园进教学楼/黑板写字/校园广播/拉下课铃/登天台与返回）
  - `G`：云轨高架站台快进候车（ETA > 10s 时直跳进站前 6s）/ 车外特色功能 / 车内换座
  - `E`：上下车 / 骑乘
  - `U` 打开车库，召唤、改装或购买载具
  - `J` 步行时抚摸伴行萌宠
  - `B` 打开生活中心，在柳州手记中查看见闻、来信、称号和生活目标。`I` 打开好友面板，`K` 查看排行榜
  - `Tab`：表情动作轮盘
  - `M` 打开柳州探索地图。点数字看附近地点，滚轮或双指缩放，点「全城」复位，点定位按钮看身边。支持搜索地标、游玩、云轨、名校和桥梁。公路桥导航到桥头，铁路桥只定位，新增观景点不提供传送。
  - `V`：切换第一/第三人称视角（室内自动锁定第一人称；乘云轨时切换车厢全景/车外电影视角）
  - `R`：安全脱困（乘云轨时开关治愈电钢音乐）
  - `P` 无人机航拍与拍照
  - `Y` 申请搭车，`O` 向附近卖艺玩家打赏。已移除随地约棋和相关按键。
  - `Q` 驾驶时鸣笛，符合出摊条件时按现场提示操作
  - `L`：车灯开关 / `X`：双闪警示灯
  - `Esc`：暂停菜单 / 关闭当前弹窗
- **调试钩子**：`window.__MAP_STUDIO__`（暴露 `engine / player / monorail / schools / mixc / liuZongyuanStatue / npcSystem / missionManager / streetProps / progressStore / worldClock / indoorManager / hud / garageMenu / shopModal / setWeather / setTimeHours / goHome` 等）。
