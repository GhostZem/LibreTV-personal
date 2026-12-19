# 个人版维护说明

基于 LibreSpark/LibreTV v2.24.0（9948bf1c047c68926fb2c51a76cbb57c86c34392），遵循原 AGPL-3.0-or-later 许可。

## 行为

- 首次使用及旧浏览器首次升级均关闭额外视频预取；之后保留手动开关。
- 手动开启后默认只预取前方 60 秒；暂停、切后台、卸载停止预取，不预热下一集。
- 关闭额外预取不等于播放器完全停止正常播放缓冲。直连流量与服务器代理流量需要分别看待。
- 推荐主来源最多尝试两次，每次上限 10 秒；热门影视和榜单可再请求一次备用来源，并明确显示实际来源。
- 两条线路均失败后使用该分类本机最近 7 天保存的推荐；不会伪装成实时更新。最多保存 24 类，总 JSON 不超过 256000 字符，不保存视频文件。
- Bangumi 只恢复自身历史内容，不混入无关影视榜单。认证、配置错误和用户取消不触发换源。
- 服务整体返回 502 时应用代码尚未运行，上述推荐恢复不能修复托管平台故障。

## 验证

开发机 Node 24：TypeScript、ESLint、生产构建和完整回归测试通过；同步与收藏含真实 IndexedDB 模拟的多设备交接、离线队列、删除屏障和并发测试。镜像构建仍使用上游 Dockerfile 的 Node 22，并在 GitHub Actions 重新验证。

## 跨设备观看进度与收藏

- 个人站点共用现有 PASSWORD，不新增公开注册。使用同一站点密码的设备共享一份历史和收藏。
- 播放位置每 5 秒本机落盘；前台播放约每 30 秒尝试同步，暂停/离开时尽快上传小批次。强制关闭、断网或平台停机时可能保留少量尚未上传进度，重新打开原设备后继续补传。
- 登录、页面回到前台、打开历史/收藏、开始续播前拉取云端记录。云端失败时继续使用本机进度，不影响播放。
- 最近观看与收藏分开存储。清空历史保留收藏；取消收藏保留观看进度。
- 支持 100 条近期观看、100 部收藏；删除墓碑和淘汰屏障阻止离线旧数据复活。
- 影片身份按采集站 API 地址与 vodId 区分，不把不同来源的同名影片强行当成同一部。
- 服务器只同步定位元数据，不保存视频片段。数据库令牌不会下发到浏览器、写入公开源码或放入配置导出。
- Render 免费服务的本地磁盘非持久存储，因此使用 Upstash Free 的持久化 Redis；不可用 Render 本地 JSON 或 SQLite 冒充持久同步。
- 数据库故障、没配置数据库、正在同步与最近同步成功有不同界面提示。

### 服务器配置

在 Render 原服务的 Environment 保留所有现有变量，新增：

- UPSTASH_REDIS_REST_URL：对应 Upstash 数据库的 HTTPS REST 地址。
- UPSTASH_REDIS_REST_TOKEN：数据库的写入 REST 令牌，由管理员在服务器后台设置。
- WATCH_SYNC_NAMESPACE=my-libretv：同一数据库内隔离站点数据。

不要将这些运行时令牌复制到 GitHub Actions secrets 或 Docker 镜像中。免费方案不启用自动升级。

### 验收

1. 未登录访问 /api/watch-sync 必须是 401；缺少 PASSWORD 是 503。
2. 登录后 GET /api/watch-sync 应返回 enabled=true；令牌不出现在响应里。
3. A 设备播放一集到某位置并暂停，B 设备打开观看历史后续播到相同集数和位置。
4. B 收藏影片，A 打开“我的收藏”可见；取消后另一设备消失。
5. 清空历史不取消收藏；旧设备联网补传不能复活已删除的旧记录。
6. 短暂断网仍能本机保存；恢复后不丢弃待上传队列。
7. 后台重新部署后再次检查云端历史仍存在。

## 发布

1. 在 GitHub 建立公开 fork GhostZem/LibreTV-personal；从上述 v2.24.0 commit 创建 personal-stable 分支并提交本次变更。
2. 启用该 fork 的 Actions；personal-image 工作流只构建 linux/amd64，发布 ghcr.io/ghostzem/libretv-personal:2.24.0-personal.3。
3. 首次发布后核对 GHCR 包可公开拉取，确认没有运行时环境变量被打进镜像。
4. Render 原服务 Settings → Image → Source 改为经验证的镜像，最好使用构建输出的完整 sha256 digest。
5. 保留现有 PASSWORD、DEFAULT_SOURCES、PORT、HOSTNAME；费用方案保持 Free。
6. 同时配置以上三项云同步变量，PASSWORD 保持现有值。
7. 等部署成功后检查 /api/status：version 应为 2.24.0-personal.3，passwordRequired 应为 true；再验证四源、推荐和播放。

## 回退

Render 镜像恢复 ghcr.io/librespark/libretv:2.24.0 并重新部署；环境变量保持原样。浏览器的观看历史、视频缓存均不在服务器镜像中。

## 当前边界

Render 使用平台注入的 RENDER_EXTERNAL_URL 校验同步请求来源，避免用容器内网地址误判。绑定自定义域名时需要同步调整可信来源。上线后需确认实际的云端读写和设备续播。
