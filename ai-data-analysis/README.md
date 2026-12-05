# AI 数据分析系统

从本机 4187 端口的 /system/ 进入演示。先启动原 sp-review 的 API（3001）及前端（4173），再运行 node ai-data-analysis/demo.mjs。广告入口通过系统同源网关加载原版总览。账户和广告演练接口从已发布的共享版本读取；复盘、审核等业务操作转交原生服务。真实源没有广告账户映射时，广告账户列表为空。全局服务只读原生复盘账户和广告演练数据，发布 /api/workspace；订单和新品继续使用原有的订单核对和利润计算逻辑。

模型以广告 profile、原生商品 ID 和店铺 SID 关联数据。广告演练的美国、英国、日本样本有订单投影；复盘总览的合成账户保留独立身份及活动。每个商品按原生归因订单数合成单件订单，在币种最小单位分摊销售额，余数逐单补齐。订单日期取归因期间末日。采购、头程、佣金与物流单号均为演示假设。该模型只覆盖广告归因订单，不估算自然单。

原生服务、店铺或商品读取失败时，全局同步保留上一次发布的数据。从左上角四宫格打开全局菜单后可同步共享数据。历史演示的浏览器记录、服务费和快照保存在原命名空间。

## 共享 SQLite 数据层

真实服务运行目录使用 `shared-data.sqlite` 保存当前共享快照、可按店铺与商品查询的明细、上游报表缓存及调用计数。演示目录使用独立的 `shared-data-demo.sqlite`。已有 `workspace.json` 与广告汇总会在首次读取时导入。模块仍使用原接口和计算口径。SQLite 文件与真实经营数据一起备份，禁止提交到 Git。

首页和广告页可复用同账户、同周期的商品广告报表请求。广告页完整读完报表后，新品跟踪才可以用本库按 ASIN 或 SKU 取其切片，缺少完整报表时继续按原范围查询领星。缓存按来源、工具及完整业务参数隔离，西柚按需结果缓存 24 小时，新品指定“刷新”仍可请求上游。领星优先 MCP，受限时对已验证有同口径的报表切换 API；缺少同口径接口时保留原有范围与错误状态。西柚和领星分析输入使用同一数据版本时仍由各模块独立计算。

## 真实领星接入

使用 Node.js 22+，运行 node --env-file=/path/to/order-system/.env ai-data-analysis/shared/server.mjs，在 4188 端口访问 /system/。LINGXING_TRANSPORT 选 api 或 mcp。API 使用 LINGXING_APP_ID、LINGXING_APP_SECRET 和领星已授权的出口 IP。

MCP 先运行 npm ci --prefix ai-data-analysis。配置 LINGXING_MCP_URL 和三个只读工具名 LINGXING_MCP_SHOPS_TOOL、LINGXING_MCP_ORDERS_TOOL、LINGXING_MCP_DETAILS_TOOL，认证可使用 LINGXING_MCP_TOKEN。服务端复用 Streamable HTTP 会话。工具参数分别为 {}、领星订单列表分页参数、{order_id}，返回结构化对象或 JSON 文本，含 data 数组，列表另需 total。实际服务的工具契约需与上述适配器匹配。真实领星源目前覆盖店铺和订单，演示模型的拆单及成本假设仅用于 4187。

回归命令为 node --test ai-data-analysis/demo.test.mjs ai-data-analysis/model.test.mjs ai-data-analysis/shared/regression.test.mjs。

## 全局接入

在任一模块打开左下角全局菜单，选择“API 与模型接入”。领星 API 和 MCP 可分别配置、分别验证，真实业务同步通过 LINGXING_TRANSPORT 选择一个通道。模型服务使用 OpenAI Responses API，所有模块可通过同源 POST /api/llm/responses 发送 {"input":"你的问题"}，读取返回的 text 和 model。此接口仅发送调用方提供的文本。

将 connections.env.example 复制到仓库外的私有配置文件，填写需启用的服务。OPENAI_MODEL 填写当前账号具备调用权限的模型 ID。保存后用同一文件启动所需服务，例如 node --env-file=/path/to/private.env ai-data-analysis/demo.mjs 或 node --env-file=/path/to/private.env ai-data-analysis/shared/server.mjs。GET /api/connections 仅返回配置状态；POST /api/connections/check 接收 {"id":"api"}、{"id":"mcp"} 或 {"id":"llm"}。模型访问验证只读取模型信息，模型调用表单才会发起推理。

Windows 的 4194 服务也可在本机窗口配置模型。在仓库根目录运行 `powershell.exe -NoProfile -STA -File ai-data-analysis/shared/openai-vault.ps1`，填写模型 ID 和 API 密钥并保存。配置由 Windows DPAPI 加密，保存在当前用户的 `%LOCALAPPDATA%\AIDataAnalysis\openai-model.dpapi`，保留在本机。服务读取的完整环境变量配置优先于本机加密配置。保存后到「API 与模型接入」验证模型访问。

广告智控台的 AI 复盘使用所选店铺、周期、报表口径和投放层级。复盘页会列出已选活动、广告组、关键词及 ID，并展示当前范围的指标；点击「生成复盘」后，才把这些分析依据发送到全局模型。

### 服务商订单核算与监测

`Main.dc.html` 提供经营大盘与订单、退款、监测、周月汇总、服务商 Tab。仅手动登记服务商订单参与核算，普通订单不自动加入。

真实 MCP 启动：`node ai-data-analysis/start-order-mcp.mjs`（默认4194端口，需要本机已有领星连接）。可以用 `LINGXING_ORDER_PORT` 和 `LINGXING_ORDER_DATA_DIR` 指定端口与独立账本目录。

合成验收：`node ai-data-analysis/order-review/preview.mjs`（4195端口，不访问真实数据）。实现口径见 [ORDER-MONITOR.md](ORDER-MONITOR.md)，测试与运行限制见 [ORDER-REGRESSION.md](ORDER-REGRESSION.md)。
