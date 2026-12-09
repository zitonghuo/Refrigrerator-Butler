# 小满冰箱 / 冰箱管家

家庭食材管理项目：拍照或手动录入食材，跟踪临期，家庭共享库存与采购清单。

最终交付形态是**微信小程序**，采用微信云开发（云函数 + 云数据库），不需要自己准备服务器和 HTTPS 域名。仓库里同时保留了一套早期本地演示版和一个可选的食材识别服务。

## 仓库结构

```text
app/            正式交付：微信云开发版（17 页小程序 + 云函数 + 本地演示模式 + 可选 OCR 容器）
vision/         食材识别服务（YOLOv8，可选，可部署成 HTTPS 供云函数调用）
local-demo/     早期本地演示版（Python 后端 + 浏览器页面 + 单页小程序，保留参考）
docs/           项目文档与需求参考图
```

## 快速开始

### 正式版（微信云开发）与内置本地演示模式

1. 用微信开发者工具导入 **`app/`** 目录（不要只导入 `app/miniprogram/`）
2. **零配置课堂/离线演示**：直接编译，在登录页点击 **「进入本地演示模式」**，即可离线体验完整 17 页功能（内置示例库存、家庭管理、采购清单、菜谱推荐与一键扣库存、盘点对账、4 种示例扫拍识别、商品条形码扫码与家庭条码记忆），数据隔离在本机存储中，随时可重置或退出。
3. **云开发联调**：开通/确认云开发环境并核对 `app/miniprogram/config.js` 的 `cloudEnv` → 创建 4 个数据库集合并设为禁止客户端读写 → 上传部署 `cloudfunctions/fridgeApi`（云端安装依赖） → 微信登录后创建或加入家庭。

详细步骤见 [`app/README.md`](app/README.md)、[`app/docs/云开发部署.md`](app/docs/云开发部署.md)。
附件、包装 OCR 与食材检测需要额外部署，见 [`app/docs/摄像与识别部署.md`](app/docs/摄像与识别部署.md)。

### 本地演示（旧版，可选）

```powershell
.\local-demo\start.bat
```

浏览器打开 http://127.0.0.1:8765。说明见 [`local-demo/README.md`](local-demo/README.md)。

### 识别服务（可选）

```powershell
cd vision
.\.venv\Scripts\python.exe -m food_recognition.server --host 127.0.0.1 --port 8770 --device auto
```

说明见 [`vision/README.md`](vision/README.md)；与小程序/云函数的接入方式见
[`app/docs/摄像与识别部署.md`](app/docs/摄像与识别部署.md) 和 [`docs/小程序接入识别服务.md`](docs/小程序接入识别服务.md)。

### 模型权重（GitHub Release）

模型权重不进 Git。clone 仓库后必须先从 Release 下载当前默认模型：

```text
fruits_vegetables_yolov8m_seg_aicook_v1.pt
```

下载页：[GitHub Releases](https://github.com/zitonghuo/Refrigrerator-Butler/releases/latest)

放置到：

```text
vision/weights/fruits_vegetables_yolov8m_seg_aicook_v1.pt
```

SHA256：

```text
E571ADB223D04C6717C12F04295527EF98B23B87C234971C18BF37AA6F9D7B55
```

校验：

```powershell
(Get-FileHash .\vision\weights\fruits_vegetables_yolov8m_seg_aicook_v1.pt -Algorithm SHA256).Hash
```

没有权重时，`vision` 服务无法启动识别；回滚模型和发布步骤见
[`vision/weights/README.md`](vision/weights/README.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [`app/README.md`](app/README.md) | 云开发版功能、账号与数据规则、目录 |
| [`app/docs/接口说明.md`](app/docs/接口说明.md) | 全部动作、参数、返回、错误码与限额 |
| [`app/docs/云开发部署.md`](app/docs/云开发部署.md) | 环境、集合、云函数、发布检查 |
| [`app/docs/摄像与识别部署.md`](app/docs/摄像与识别部署.md) | 附件存储、包装 OCR、食材检测 |
| [`app/docs/小满冰箱使用手册.md`](app/docs/小满冰箱使用手册.md) | 面向用户的操作说明 |
| [`app/docs/发布与真机验收.md`](app/docs/发布与真机验收.md) | 提审前检查项 |
| [`app/验证记录.md`](app/验证记录.md) | 云端联调与测试记录 |
| [`app/docs/依赖审计.md`](app/docs/依赖审计.md) | wx-server-sdk 传递依赖告警的复核结论 |
| [`app/docs/菜谱数据.md`](app/docs/菜谱数据.md) | HowToCook 来源、清洗规则、覆盖率与已知限制 |
| [`app/docs/限额与归档.md`](app/docs/限额与归档.md) | 家庭配额、单文档模型与扩展路径 |
| [`app/docs/备份与恢复.md`](app/docs/备份与恢复.md) | 云数据库备份、恢复顺序与检查清单 |
| [`app/docs/P0部署与联调清单.md`](app/docs/P0部署与联调清单.md) | 云函数部署、环境变量、接口自检 |
| [`app/docs/前端待办.md`](app/docs/前端待办.md) | 前端 P0/P1 任务与验收材料 |
| [`SECURITY.md`](SECURITY.md) | AppID 告警说明与密钥管理 |
| [`docs/小程序接入识别服务.md`](docs/小程序接入识别服务.md) | 为什么模型不放进小程序、如何接 |
| [`local-demo/验收记录.md`](local-demo/验收记录.md) | 本地演示版验收记录 |

`docs/01.png`、`docs/02.png` 是原始需求参考图。

## 当前状态

- **云开发版**：17 页 Apple HIG 风格小程序，支持并发保护（写冲突指数退避重试、3-way 字段合并、原子采购去重）、增量 `snapshot`、离线 SWR 缓存、8 秒跨页撤销条、本地演示模式、商品条形码扫码与家庭条码记忆、以及菜谱「做好了 · 一键扣减主料库存」闭环。尚未完成手机真机、双微信账号隔离、隐私保护指引、备案和审核。
- **识别能力**：小票识别支持本机 OCR 与可选 `ocr-service`（RapidOCR），采用**票面原名直入库**（不再强行归类或自动猜位置/未标明单位），在 20 张真实中文实拍图上 Python F1 达 93.8%（15 张标准超市小票 F1 100%）；拍照/单品/视频识别支持容器计数融合、家庭别名与包装日期安全推算。外部 `ZHIPU_API_KEY` / OCR 容器目前按需配置，未配 API 时可直接用本地演示模式或条码/手动录入。
- **本地演示版（旧版）**：`local-demo/` 保留作为早期参考，Python 后端集成测试 12 项（11 通过、1 项因缺少 FFmpeg 跳过）。
- **发布门槛**：`app/release.json` 中真机、双账号、隐私、备案等验证项仍为 `false`，`npm run check:release` 会失败，这是有意设置的门槛。

## 数据与文件

- 云开发版数据存在云数据库；本地演示版数据在 `local-demo/data/fridge.db`（不纳入 Git）。
- 模型权重（当前约 52 MB）、训练数据集和训练产物不在仓库内；数据集已移到 `E:\fridge-keeper-datasets\`，模型从 GitHub Releases 下载，恢复方式见 [`vision/weights/README.md`](vision/weights/README.md)。
- 仓库不包含任何密钥；OCR/识别的令牌只通过云函数或容器环境变量注入。

## 开发与检查

```powershell
# 云开发版：业务/并发/演示/识别规则/页面测试 + 页面与动作静态检查
cd app
npm ci
npm test

# 可选 OCR 容器解析测试
cd app/ocr-service
.\.venv\python.exe -m pytest -q

# 本地演示版（旧版）：后端集成测试
python local-demo/tests/test_api.py

# 识别服务
cd vision
.\.venv\Scripts\python.exe -m pytest -q
```
