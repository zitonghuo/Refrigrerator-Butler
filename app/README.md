# 小满冰箱 · 微信云开发版

当前摄像功能采用免费本地预览模式（2026-10-21）：支持拍照、录像、照片放大和视频播放，不上传、不共享，退出页面后不保留预览。`mediaCloudEnabled` 与云端 `MEDIA_READY` 均未开启。首发识别走 A2：照片在客户端压缩后经 `vision.recognize` 云函数发送智谱 GLM-4.6V-Flash，只返回候选，不保存照片；需要配置 `GLM_VISION_READY`、`ZHIPU_API_KEY`，并完成真机与隐私验收。操作见 [使用手册](docs/小满冰箱使用手册.md)。

已从本机 Python 接口切换为微信云开发：小程序调用 `fridgeApi` 云函数，数据存放云数据库。运行这版小程序不需要启动本地后端。

**当前状态：云开发代码已实现并部署到 `cloud1-d1guygnthc98774ff`；开发者工具已用真实微信身份完成登录、创建家庭、添加食材和回读。尚未完成手机真机、双微信账号隔离、隐私保护指引、备案和审核。**

## 本次更新（2.2.0）

首页和个人中心增加今日待办、菜谱、周报/月报、微信到期提醒入口；拍摄页支持主动保存到手机相册。提醒需要公众平台模板与用户一次性授权，目前未开通真实发送，见 [微信订阅提醒部署](docs/微信订阅提醒部署.md)。

## 页面

底部四个入口：我的冰箱、采购清单、我的家庭、个人中心。
另外有独立的微信登录、创建/加入家庭、添加食材、食材详情、操作记录、照片与视频、隐私说明、今日待办、菜谱、周报、微信提醒、盘点对账（`reconcile`）和别名管理（`aliases`）页面，共 17 页。

## 下一步

1. 在开发者工具确认已开通云开发，环境 ID 与 `miniprogram/config.js` 的 `cloudEnv` 一致。
2. 创建四个数据库集合（`fridge_users`、`fridge_homes`、`fridge_invites`、`fridge_media`），全部设为禁止客户端直接读写。
3. 部署 `cloudfunctions/fridgeApi`（云端安装依赖）。如需照片/视频附件，再配置存储规则、生命周期和 `fridgeMediaCleanup` 定时任务，最后才把 `MEDIA_READY` 设为 `true`。
4. 编译后用微信登录，创建或加入家庭。
5. 完成真机与双账号验收后再提审。

完整步骤：[云开发部署说明](docs/云开发部署.md)；部署与接口自检：[P0 部署与联调清单](docs/P0部署与联调清单.md)；接口与错误码：[接口说明](docs/接口说明.md)；摄像与识别：[摄像与识别部署](docs/摄像与识别部署.md)；提审与验收：[发布与真机验收](docs/发布与真机验收.md)；限额与归档：[限额与归档](docs/限额与归档.md)；备份与恢复：[备份与恢复](docs/备份与恢复.md)；前端任务：[前端待办](docs/前端待办.md)。

## 账号与数据

- 通过云函数的服务端微信身份识别账号；不接收客户端自报的 OpenID、用户 ID 或家庭 ID 作为权限依据。
- 用户可创建或加入一个家庭；邀请码有效期 7 天，创建者可更换、移除成员、转让管理权。
- 成员可管理食材和采购项；不同家庭隔离，所有变更通过事务提交。
- 请求包含幂等编号，网络失败后在个人中心恢复提交；同一编号不会重复入库。
- 支持注销账号、退出家庭；离开成员的操作记录匿名化，最后一位成员退出时删除整个家庭数据。
- 初版配额：每个家庭 20 位成员、300 批在库食材、100 项采购、最近 200 条操作记录。
- 可选附件：图片最多 4 MB，视频最多 30 秒、12 MB；附件保留 30 天，每个家庭最多 100 个。需先完成存储规则与清理任务配置再开启。
- 可选识别（都需要独立部署的 HTTPS 服务，令牌只放云函数环境变量）：
  - 包装 OCR：`OCR_URL` + `OCR_TOKEN`，只读取包装文字，不从生产日期推算到期日。
  - 食材检测：`VISION_URL` + `VISION_TOKEN`，返回候选清单供用户核对，不会自动入库。
- 小程序中的临期提醒是页内状态，已接入一次性微信订阅提醒代码，待模板与定时器配置和真实送达验收。
- 临期标签以到期日当天 23:59:59 判定：已过期、今天到期、3 天内、7 天内、7 天以上、日期待补。
- 周报/月报（`report.summary`）：按天聚合入库/消耗/丢弃/盘点，保留 60 天；数量按单位分别统计；没有价格字段，金额返回 `null`。
- 菜谱（`recipe.list`）：142 道真实菜谱（HowToCook，Unlicense），按库存匹配并分 `ready / almost / inspiration` 三组，支持忌口 `exclude`；不生成新菜名，见 [菜谱数据](docs/菜谱数据.md)。
- 每日待办（`todo.list`）：临期批次 + 未完成采购；应用内查看，不推送手机通知。
- 盘点比对（`inventory.reconcile`）：把实际盘点结果与当前批次比对，返回差异与疑似新增；只读，不自动改库存。
- 数据导出（`account.export`）：导出当前家庭的食材、采购、操作记录与统计 JSON，不含邀请码和 OpenID。
- 家庭别名（`alias.list/set/remove`）：用户自行设置"错误名 → 标准名"，入库时自动替换并保留 `aliasOf`；无内置词典、不自动学习，每家庭上限 50 条。
- 日期估算：`source=estimate` 且日期为空时按品类参考天数补日期，写入 `estimateBasis`；用户填写的日期永远优先。
- 结构化日志：每次调用输出一行 JSON（`action / ok / code / ms / ts`），不含 OpenID、食材名和邀请码；设置 `FRIDGE_LOG=off` 可关闭。

## 本机模型识别（开发调试）

云媒体未开启时，可以用“本地预览 + 本机模型直连”在开发者工具里验证识别：

0. 先从 [GitHub Releases](https://github.com/zitonghuo/Refrigrerator-Butler/releases/latest) 下载当前默认权重，放到 `vision/weights/fruits_vegetables_yolov8m_seg_aicook_v1.pt`；文件不在 Git 仓库里，缺失时服务无法识别。
1. 启动识别服务（在仓库根目录）：
   ```powershell
   cd vision
   .\.venv\Scripts\python.exe -m food_recognition.server --host 127.0.0.1 --port 8770 --device auto
   ```
2. `miniprogram/config.js` 的 `visionUrl` 默认留空；仅在专门开发调试时填写本机识别地址。
3. 开发者工具 → 详情 → 本地设置 → 勾选“不校验合法域名、TLS 版本以及 HTTPS 证书”（正式默认 `urlCheck` 为 `true`，仅在本机调试副本中暂时关闭，发布前要改回 `true`）。
4. 首页 → 添加食材 → 拍照 / 选照片 → **用本机模型识别** → 核对候选 → 带入入库表单。

真机联调：把 `visionUrl` 换成电脑局域网 IP（如 `http://192.168.1.10:8770/recognize`），服务用 `--host 0.0.0.0` 启动，并允许 Windows 防火墙放行 8770；手机与电脑需在同一 Wi-Fi。发布前清空 `visionUrl` 并把 `urlCheck` 改回 `true`。

## 开发与检查

```powershell
npm ci
npm test
npm run check:release
```

`npm test` 运行云业务、客户端、媒体、统计/菜谱/待办、本机识别、微信订阅提醒、导出、别名、日期估算、日志、菜谱与盘点比对测试（当前 82 项），并静态检查页面、路由、权限规则和小程序调用的动作是否都有后端实现。
`npm run coverage` 用 20 组典型库存测量菜谱覆盖率；`npm run check:client` 单独检查客户端动作；依赖审计结论见 [`docs/依赖审计.md`](docs/依赖审计.md)。
`check:release` 在缺少云环境、登记主体或尚未完成人工验收时会失败。这是发布门槛，不表示代码单元测试失败。
模拟器图形测试使用明确标注的示例数据，不替代真实云环境和真机联调。

## 目录

```text
miniprogram/                      微信小程序页面、配置、公共请求层
cloudfunctions/fridgeApi/         云函数、事务业务、媒体与识别调用
cloudfunctions/fridgeMediaCleanup/ 附件过期清理（定时触发）
miniprogram/config.js             AppID、云环境 ID、名称、联系信息
project.config.json               完整工程导入配置
release.json                      真实发布验证清单
scripts/                          配置、部署、检查和模拟器脚本
database/                         集合说明与禁止客户端直连的规则
ocr-service/                      独立部署的 PaddleOCR 服务（容器）
tests/                            云业务、客户端和媒体测试
docs/                             部署、隐私与发布材料
品牌素材/                          小程序头像等品牌图片
```

旧版本地 Python 后端、浏览器演示端和恢复码登录保留在仓库的 `local-demo/`，与本云开发版相互独立；旧数据不会自动迁移为微信账号。

## 品牌与联系

名称：小满冰箱。开发团队：冷鲜栈。邮箱：lzy19718010985@outlook.com。
公众平台登记主体需由账号持有人核实，不能直接以小组名替代。
