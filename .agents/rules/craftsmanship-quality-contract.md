# 精工质量与场馆规划永久契约（Craftsmanship & Quality Contract）

> 本文件是《网上柳州》的**永久精工铁律**，与 `.agents/rules/art-style-contract.md` 并行生效。
> 门禁：`npm run verify:style` 的 ST8/ST9 条款会检查本文件是否常驻、是否覆盖下列关键接口。
> 任何"看起来差不多"的简化实现都视为违约。

## 一、零第二渲染器原则

- 所有 3D 预览（车库改装台、钓鱼展台、酒吧骰桌、无人机商店、宠物与鱼获展台）
  必须复用主引擎同一个 `WebGLRenderer`，通过 `LiveStudioViewport` 挂载独立相机与场景。
- 禁止在任何弹窗里 `new THREE.WebGLRenderer()`——第二渲染器会造成显存翻倍与上下文抢占。
- 展台缩略图统一走 `captureStudioThumbnail`，保证各处预览的构图、色彩与光照一致。

接口基线：

- `createLiveStudioViewport` — 唯一合法的 3D 预览挂载入口。
- `captureStudioThumbnail` — 唯一合法的展台缩略图生成入口。

## 二、城市场馆总控律法

- 所有新增场馆（台球、电玩城、钓台、登船码头、夜市、酒吧、游泳馆等）必须纳入
  `CityVenueMasterPlan.js` 统一规划，包含体量、朝向、入口、绿化与材质配额。
- 场馆外围必须调用 `buildVenueMicroPlazaSurround` 生成手工微广场环境：
  倒角花岗岩地台 + 拼花地砖 + 两侧石砌倒角花坛 + 雪松木条长椅 + 暖光草坪灯柱。
- 禁止在场馆外围直接摆长方体基座冒充广场。

## 三、植被与绿化

- 所有绿化必须复用 `RealisticFoliageHelper.js` 提供的镂空叶卡灌木 / 紫荆 / 树束。
- 严禁球体棒棒糖树、严禁雪人花坛球、严禁纯色半球代替叶簇。
- 暖光来自草坪灯柱的烘焙自发光，不允许为此新增动态光源。

## 四、UI 唯一权威规范

- `docs/UI_DESIGN_SPEC.md` 是 UI 的唯一权威来源。
- 3D 预览相关 UI 必须遵循其中的 `LiveStudioViewport.js` 规范与 `captureStudioThumbnail`
  出图标准，与本契约保持一致。

## 五、地图与标注精度

- 地名标注坐标必须落在 `PLINTH_BOUNDS` 内，并经 `mapCtx.isInRiver` 河道校验。
- 标注名称不得重复；住宅类标注在核心区按最小间距预布局，避免标签互相压盖。
- 标注写入后台必须留下审计日志（`admin_audit_logs`，模块 `map_annotations`）。

## 六、合入前自检清单

1. `npm run verify:style` 全绿，ST8/ST9 通过。
2. 新增场馆已在 `CityVenueMasterPlan.js` 登记并接入 `buildVenueMicroPlazaSurround`。
3. 新增 3D 预览复用 `createLiveStudioViewport`，缩略图走 `captureStudioThumbnail`。
4. 植被走 `RealisticFoliageHelper.js`，无球体树。
5. 截图确认场馆与既有建筑、桥梁、道路、水域零穿插。
