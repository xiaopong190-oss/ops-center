# 站外服务商订单：手动登记与每周监测

本页不自动把领星全部订单加入计算。仅手工登记的「店铺 SID + 亚马逊订单号 + 服务商」进入服务端 `service-orders.json`；整单服务费和币种一起登记。提供服务商成本、费用、利润及周/月汇总，不包括正常订单。

登记后立即按订单号读取领星详情，并读取售后订单接口。未匹配、接口失败或币种不一致会返回错误；错误记录保留，可手动重试。费用字段不完整显示待核，不作为零费用或有效利润。扫描失败保留上次成功快照，但错误状态订单暂停参与当前金额汇总，避免把过期值当作最新值。

从登记时刻起每7天扫描一次，自登记日起满3个自然月停止（月底按目标月份最后一天收口）。如11月29日登记，则次年2月最后一天同一UTC时刻停止。停扫保留历史明细、最近20次检查结果与最后成功时间。退款和退货累计快照替换，不重复累加；领星商品利润已经包含的退款不再次扣除。售后成本仅展示核对，未另行二次扣减。

`shared/server.mjs` 运行期间每分钟检查哪些订单到达扫描时间。服务关闭时不扫描；重启后对已到期且未满3个月的记录补扫一次，已经满3个月的订单直接停止。未安装开机自启或云端常驻服务，因此不能承诺关机期间仍执行。领星真实 API 仍需配置应用授权、出口 IP 白名单及订单详情/售后权限。

新版独立本机演示入口：`node ai-data-analysis/start-order-monitor.mjs`，访问 `http://127.0.0.1:4193/system/Main.dc.html`。数据存入工作区 `order-monitor-runtime`，与原4187演示服务隔离。正常生产启动仍是 `shared/server.mjs`，使用原真实数据目录和配置。MCP如使用售后接口，另需 `LINGXING_MCP_AFTER_SALES_TOOL`。

真实字段：
- https://apidoc.lingxing.com/new/api-docs/Sale/OrderDetail/
- https://apidoc.lingxing.com/new/api-docs/Sale/afterSaleList/

## 已配置的领星业务 MCP

`node ai-data-analysis/start-order-mcp.mjs` 在4194端口提供真实通道，保存在独立的 `order-monitor-live`（Git忽略）目录，不复制演示订单或模拟服务商。

启动时从本机 `~/.codex/config.toml` 的 `mcp_servers.LingXing-MCP` 读取已有 HTTPS 连接和认证头，仅在进程内使用，不写入浏览器。需要 Python 3.11+ 的标准库 tomllib；不打印密钥或带认证信息的端点。

实际协议为 help → search → action：店铺用 `customer_review_country_sellers`；精确订单用 `amazon_sales_order_list`；实际财务用 `finance_order_transcation_list`；售后用 `amazon_after_sales_order_list`。这些工具是只读的，均先获取 Schema。启动只读店铺；逐单财务和售后只在登记/扫描时查询，不全量导入正常订单。

成本取利润交易的 `purchaseCostsTotal` 和 `logisticsCostsTotal`，不用当前单位采购价 `cgPrice` 回算旧订单；金额保留源正负符号。毛利取 `settlementGrossProfit` 的已去重交易合计，含退款/冲回，不再另扣退款。没有匹配到财务交易时保留待核，不编造金额。若领星毛利已含自定义订单费用，暂停计算，需先核实是否与手工服务费重复。采用的是实际利润交易口径，可能与未结算订单预估利润不同。

## 统一账本、时间与新版大盘

首页与所有详情 Tab 使用同一服务端订单投影。金额仅统计 `syncStatus=synced` 的登记订单；失败/不完整保留历史快照，但从当前金额汇总排除。服务费和服务商保存在登记记录，费用版本冲突返回409；旧同币种费用账本在第一次读取时迁移一次。

`lastAttemptAt` 是请求开始时间，`lastCompletedAt` 是本次请求结束时间；`lastSuccessAt` 仅在核算必需金额齐全时更新为完成时间。`financialFetchedAt`、`afterSalesFetchedAt` 随同成功数据版本保存，不能当作领星源数据最终更新时间或最终结算时间。未知退货类型继续显示未知。费用/服务商编辑只更新其自身 `updatedAt`，不伪造领星同步成功时间。

监测以同一订单的原下单日期持续查询，避免订单变旧后退出滚动查询窗口。7天周期从请求结束计算，3个自然月截止仍从登记时刻起算。失败或缺字段不会替换上次完整数据和成功时间。

API 订单详情字段与实际财务交易字段不能因为名称相同就互相替代。本版真实核算要求 `financial_source=领星订单维度利润交易明细`；尚未适配到该口径的 API 通道明确报错，不静默降级金额。MCP/产品汇率查询使用当月 `my_rate`，保留原人民币服务费和已锁定的折算结果。

页面每60秒请求轻量 `/api/service-orders/workspace`，后台扫描/手动重试完成后会展示同一账本新版本。请求世代隔离旧轮询，成功保存后统一读取最新账本；保存期间新输入的草稿会保留。测试清单、命令和浏览器复现见 [ORDER-REGRESSION.md](ORDER-REGRESSION.md)。
