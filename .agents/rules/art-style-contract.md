# 美术风格永久契约（Art-Style Contract）

> 本文件是《网上柳州》的**永久美术铁律**。任何一次改动都必须同时满足本契约与自动门禁
> `npm run verify:style`、`npm run verify:collision`。门禁不通过 = 改动不可合入。
>
> 契约对应 `scripts/verify-style.mjs` 的 ST1–ST9 条款。每条铁律后面都标注了门禁条目编号，
> 便于在评审时逐条对照。

## ST1 · 禁止裸用写实标准材质

- 载具、船只、街头道具**一律不得**出现 `new THREE.MeshStandardMaterial` / `new MeshStandardMaterial`。
- 统一走项目自有的卡通材质通道（见 ST2）。
- 门禁扫描：`src/game/Vehicle*`、`src/map/Fleet*`、`src/game/Street*` 等 5 类文件必须 0 命中。

## ST2 · 强制卡通渲染管线

- 必须使用 `MeshToonMaterial` + `getAnimeToonGradient`（或项目封装的 `createAnimeToonMaterial`），
  禁止退化为写实 PBR 金属反射。
- 复用共享渐变贴图，禁止每个实例各自烘焙一份。
- 门禁要求被检文件 5/5 合规。

## ST3 · 零仿制交通载具

- 全城交通车流（`CityLivingTraffic`）必须**复用** `src/player/*` 的真实载具资产。
- 游船必须复用 `BailiLiujiangFleet`，禁止另造外形近似但不共用资产的"影子车型"。
- 门禁核对：4 台玩家载具 + `BailiLiujiangFleet` 全部被真实导入。

## ST4 · 零黏土球树

- 禁止用 `IcosahedronGeometry` 球体拼装树木、花坛灌木。
- 植被必须走 `RealisticFoliageHelper` 的镂空叶卡方案（见 craftsmanship 契约）。
- 门禁扫描 4 类植被文件必须 0 命中。

## ST5 · 地标载具完整性

- `waterBus`、`feifanYacht`、`jinlongBoat` 三条柳州实船必须存在且外形可辨。
- 玻璃透明度 ≤ 0.35，保证船体内部结构可见。
- 船身文字使用 Canvas 2D 贴图，禁止系统 Emoji。
- 尾流使用项目统一 GLSL，禁止假贴图。

## ST6 · 零系统 Emoji 与零动态光源

- 全部 UI 与 3D 场景禁止出现系统 Emoji 图标。
- 禁止新增 `PointLight` / `SpotLight` 动态光源；照明一律走烘焙材质、顶点色或受控的
  `DirectionalLight` + `HemisphereLight` 组合。
- 门禁扫描 11 个文件必须 0 命中。

## ST7 · 本契约必须常驻

- `.agents/rules/art-style-contract.md` 必须随仓库常驻，并显式引用
  `npm run verify:style` 与 `npm run verify:collision`。
- 修改美术风格时必须同步更新本文件与 `scripts/verify-style.mjs` 的对应条款。

## ST8 · 精工契约与 UI 规范必须常驻

- `.agents/rules/craftsmanship-quality-contract.md` 必须随仓库常驻，
  覆盖车库 3D 工作室与城市场馆总控律法（见该文件）。
- `docs/UI_DESIGN_SPEC.md` 为 UI 唯一权威规范，必须随仓库常驻。

## ST9 · 工作室与场馆

- 车库 3D 工作室弹窗必须使用 `LiveStudioViewport`，零第二 `WebGLRenderer`。
- 城市场馆必须由 `CityVenueMasterPlan` 统一规划（45+ 场馆模块）。
- 风情港日落酒吧保留既有形态，不得改写。

## 合入前自检清单

1. `npm run verify:style` 全绿（9/9）。
2. `npm run verify:collision` 全绿（静态 10/10 + 实机回归）。
3. 改动没有引入新的动态光源、裸标准材质或 Emoji。
4. 涉及场景构图时，截图确认与既有地标不穿插、不遮挡主体。
