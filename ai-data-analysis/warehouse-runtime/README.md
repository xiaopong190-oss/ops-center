# 仓库运行与验收

仓库入口默认使用 V2 大屏。顶部版本入口可随时切到 V1 经典版，或通过 `?ui=v1` 打开。页面链接可带上当前筛选和快照。V2 把自动复盘和手动诊断放在「AI 复盘」Tab。两个界面版本共用现有的库存、费用、订单和复盘数据。

主系统的 `shared/server.mjs` 在设置 `WAREHOUSE_DATA_DIR` 后启用仓库明细、同步和原生复盘。目录位于本机，用于保存已校验快照、失败重试状态和复盘观察。已有 `annual-details.json` 可直接复用。需要同步时安装 `ai-data-analysis` 的依赖，使用全局领星 MCP 连接配置 `LINGXING_MCP_URL` 及按需设置的 `LINGXING_MCP_TOKEN`。运行目录、连接值和经营快照在部署时单独提供。

模型使用全局 `OPENAI_API_KEY`、`OPENAI_MODEL` 配置。未配置时，后台发布可追溯的规则报告。已配置时，模型仅收到当前报告范围内的匿名信号，返回的编号必须能够回查到本次输入。定时报告在仓库服务运行期间产出。

仓储压力 P0 采用结算复盘月的商品级数据。同店铺、同 MSKU、同币种的常规仓储费与长期库存费净额合计为正且严格高于净销售额时触发。净销售额采用有效订单扣除分摊退款后的金额。完整订单覆盖下的零销售可以触发，输入缺项或币种不匹配时标记待核。点击提醒可查当期费用与销售额。

断货与仓容清货分别生成分析，每组引用各自的预警证据。模型接入后只能引用当前组编号并选择证据允许的动作。同款有缺货风险时提示保留安全库存。仓储压力明细可按报价测算清货和直接弃置，并计入未售库存的弃置费和两种方案的新增仓储费。

## 合并验收

- **业务口径**。总览、图表和明细按快照代次统一读取。库龄与可售库存区分实际零、缺失和部分已知。仓储费按店铺、原币、费用类型由结算流水汇总。跨币种趋势按同一基币折算。验证自然月跨年、站点月底无时区时间、同单多 SKU 退款、半年范围、退货未知与刷新后的订单覆盖。
- **数据同步**。覆盖站点和夏令时、领星计划点后半小时、真正成功的完成时间、十分钟失败重试、重启恢复、重复与缺失分页、坏字段、空响应、撤销流水以及不同来源并行更新。结算分钟和 MSKU 完成时间使用页面所列计划基准。生产验收需要账号端的真实更新时间，才能核实从实际完成到本系统拉取的差值。
- **交互**。验证六个月筛选、图例、色段与明细、仓库和 SKU 切换后 Tab 继承、币种筛选、表头与多列排序、红色 P0 / 橙色 P1、预警跳转筛选、历史链接过期后的重新载入。
- **复盘**。验证日周月边界和时区、来源迟到后同周期补齐、模型失败重试只更新同周期摘要、月报模型引用范围、无模型情况下的规则结果、过期数据避免误发 P0、训练验证隔离以及两次独立退化后的排序回退。真实模型响应和覆盖多个周期的真实策略观察在配置完成后验收。

GitHub 的 Linux 检查还会用 Chromium 启动临时服务，验证正式大屏和明细 Tab。已安装 Playwright 和 Chromium 的环境可运行 `node ai-data-analysis/warehouse-runtime/browser-regression.mjs`。脚本只使用临时目录中的测试快照。

本地执行与 GitHub 检查使用相同的 Node 24 命令。

```text
node --test --test-timeout=30000 ai-data-analysis/warehouse.test.mjs ai-data-analysis/warehouse-refresh.test.mjs ai-data-analysis/warehouse-native-review.test.mjs ai-data-analysis/warehouse-runtime/regression.test.mjs ai-data-analysis/shared/warehouse-projection.test.mjs ai-data-analysis/shared/regression.test.mjs
```
