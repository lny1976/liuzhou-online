# 上线发布永久契约（Deploy Online Contract）

> 本文件是《网上柳州》线上发布的**唯一准入门禁清单**。任何一次上线都必须按本文件顺序执行，
> 全部通过才允许切流量。门禁命令：`npm run verify:parity`（联机一致性）、
> `npm run verify:style`（美术风格）、`npm run verify:collision`（碰撞）、
> `npm run verify:map`（地图）、`npm run verify:admin`（后台）。

## 一、环境基线

- 服务器：Ubuntu 24.04 LTS，Node 24 LTS，Caddy 自动 HTTPS，systemd 托管。
- 只放行 22 / 80 / 443；**不得**对公网放行 4200 业务端口。
- 服务单元限制 `MemoryMax=2G`，避免异常客户端把整机拖垮。
- 运行期数据与密钥全部落在 `server/data/`，该目录受 HTTP 静态访问 403 保护。

## 二、发布前门禁（全部必须为绿）

1. `npm run verify:parity` —— 双端联机所见一致。
2. `npm run verify:style` —— 美术风格铁律。
3. `npm run verify:collision` —— 全城碰撞静态门禁 + 实机回归。
4. `npm run verify:world` —— 世界导演与联机环境广播。
5. `npm run verify:map` —— 全城取景、街道导览、商户显隐与桌面/触屏地图操作。
6. `npm run verify:admin` —— 后台 6 级 RBAC、改密、高危二次确认与审计日志。
7. `npm run build` —— 生产包构建，ES2020 兼容检查必须 PASSED。
8. `npm test` —— 干净目录安装、构建并串行执行全部验证。

## 三、地图与数据边界

- 地图坐标基准为 `PLINTH_BOUNDS`（当前 `X ∈ [-4800, 4800]`、`Z ∈ [-4800, 4800]`，
  9.6km × 9.6km = 92.16 km²），服务端坐标钳制与客户端必须一致。
- 地名标注只允许通过后台 `/admin#/map-annotations` 维护；新增标注须落在边界内、
  通过河道校验、不与既有地名重复，写操作必须留审计日志。
- 底图烘焙产物（`liuzhou-city-map-base*.webp` 与同名元数据）必须在边界变更后重新烘焙，
  并与 `public/data/geometry.json` 保持同一基准。

## 四、发布与回切

- 使用 `deploy/deploy.sh` 与 `deploy/liuzhou-online.service` 走标准发布流程。
- 发布前必须完成数据库备份（后台「系统安全 → 备份」或 `deploy/README.md` 记录的命令）。
- 回切必须保留上一版本产物与数据库快照，不得就地覆盖。
- 发布后 15 分钟内抽查：首页加载、`/admin` 登录、`M` 大地图标注显示、联机 WS 连接、
  O2O 领券核销。

## 五、事故处置

- 发现不一致立即回切上一版本，并在 `admin_audit_logs` 中记录处置人、时间与动作。
- 涉及玩家资产（房、券、存档）的修复必须走服务端补偿脚本，禁止直接改库。
