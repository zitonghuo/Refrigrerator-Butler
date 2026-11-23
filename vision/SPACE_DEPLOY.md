# 公网计数服务部署

状态：计数服务接入代码已准备；尚未创建 Space，也未验证远端构建和手机调用。需要项目成员的托管账号，不需要向聊天发送密码或 API Key。

1. 在 Hugging Face 创建 Docker Space，选择免费 CPU 硬件。
2. 将本目录的 `src/`、`configs/`、`pyproject.toml` 上传到 Space 根目录，将 `Dockerfile.space` 保存为根目录 `Dockerfile`。不要上传本机缓存、令牌或整个权重目录。
3. Space 根目录 README.md 使用以下元数据：

```yaml
---
title: Xiaoman Food Counter
sdk: docker
app_port: 7860
---
```

4. 在 Space Secrets 配置随机长令牌 `FRIDGE_VISION_TOKEN`。镜像构建会从 GitHub Release 下载指定权重并校验 SHA256；缺少令牌时服务拒绝启动。
5. 待构建完成，检查公开 HTTPS 地址 `/health`，确认返回 `status: ok`、`auth_required: true`。
6. 在微信 `fridgeApi` 云函数环境变量中配置 `COUNTING_URL=https://你的Space域名/count`、`COUNTING_TOKEN=同一令牌`、`COUNTING_READY=true`。令牌只保存在云端，不能写进小程序。
7. 部署新版云函数和小程序，登录家庭后点击“识别食材并计数”验证照片、修改候选、确认入库全流程。服务休眠后可能需要唤醒；现场演示前先预热，未完成真机测试不要标记验收成功。

手机只访问微信云函数，不需要和电脑同网，也不直接请求 Space。公网可访问不等于微信小程序已经发布：其他用户仍需要体验权限或已审核发布的版本。

智谱仅使用免费模型：默认 `glm-4.6v-flash`，早期返回 1305 时在总超时预算内尝试 `glm-4v-flash` 一次；账号限额和权限错误不会切换模型绕过限制。

计数流程：检测器生成去重框并编号 → 智谱按图为编号分配食材名称 → 云函数统计不冲突的有效编号。检测器不提供名称，智谱不提供数量。计数为可见目标的建议值，遮挡和漏检需人工核对。肉类、液体等需称重的食材不自动填写 g/mL 数量。小票仅走转录，不走计数。计数服务未开通或超时会保留智谱名称，数量留空。

免费容器默认 COUNT_ONLY=true，只开放计数 POST /count，关闭独立分类接口。云函数计数等待最多6秒，整条外部调用预算25秒；不能把冷启动超时解释成没有食材。
