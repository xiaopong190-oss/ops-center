# 新品运营记录与本机保存

新增 ASIN 后，ASIN 360 可先展示同店铺、同 ASIN 的商品与订单缓存。不要求先重新读取完整报表。缺失金额仍为待核，历史缓存读取不产生新的领星成功时间。

运营记录（负责人、问题点、计划上架日、基础交付、推广方案及备注）独立于领星数据保存。编辑失焦时延迟页面重绘，第一次点击切换 Tab 可以正常完成。

## 私有线上入口

`tracker-worker-patch.mjs` 为现有发布 Worker 增加新品登记路由，保持现有管理员登录检查及其他模块资源。只对新品工作区设置 `trackerCloudOperations`，其他模块继续遵循各自的权限边界。

`tracker-cloud-operations.mjs` 的 `trackerCloudSchema` 必须先在现有私有 D1 中初始化。`ai_tracker_edits` 保存请求编号、顺序、运营修改及落盘结果；`ai_tracker_local_seed` 保存本机已确认的登记副本。

线上 POST 要求管理员登录、同源 Origin 与 JSON。写入字段白名单排除 `lingxingUpdate` 等领星来源数据；版本冲突返回 409，重复请求编号不会重复执行。商品缓存查询仅返回已经登记且匹配店铺和 ASIN 的数据。

## 本机同步

`trackerLocalSync({filename,query})` 通过已有的私有 D1 连接主动拉取修改，无需向公网开放本机端口。`filename` 指向本机共享 SQLite，`query` 由服务器端的私有凭据适配，不向浏览器提供令牌。

每条记录先写入本机，再确认云端接收状态。断线和本机保存失败保留待同步记录；重启后从已落盘序号恢复。确认丢失可以恢复，不重复累加动作。生产启动器应以单实例方式启动同步进程。

界面区别显示“云端已暂存，等待本机保存”和“本机已保存”。本机关机时，线上仍能提交到私有队列，待本机恢复后落盘。

## 验证

运行 `node --test ai-data-analysis/shared/tracker-cloud-operations.test.mjs ai-data-analysis/shared/tracker-cached-view.test.mjs`，并运行 AI 系统与新品模块的完整测试集。覆盖本机重启、确认恢复、写入失败、跨站拒绝、字段越权、重复登记、版本冲突及缓存范围隔离。发布后还需用现有管理员登录完成浏览器录入、落盘确认与重新打开验收；未完成授权时不得宣称这项线上验收通过。
