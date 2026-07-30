# Learnings (appended during execution)

## 代码结构（来自 explore）
- `src/extension.ts` (153 行)：入口，命令注册/定时器/配置监听。activate(context) 在 line 117，context.globalStorageUri 在此获取
- `src/api/client.ts` (186 行)：HTTP 客户端。httpGet line 42-67，fetchUsageData line 107-186，套餐识别 line 139-158（unit===6→周限额）
- `src/api/types.ts` (116 行)：类型定义。type 字段 line 7（string→改联合），modelUsageList 重复 line 33-37/93-97
- `src/api/plans.ts` (70 行)：套餐知识库，最干净的文件
- `src/ui/statusBar.ts` (245 行)：状态栏。makeProgressBar 55-59，buildTooltip 76-180（过长），颜色阈值 200-212，状态图标重复 83/130
- `src/ui/webview.ts` (703 行)：最大风险文件。getHtml 191-697（503 行单函数），前端 JS 465-693，事件委托 475-492，Key CRUD 84-114，maskKey 183-187

## 重复代码（抽取目标）
- 阈值 60/85 在 statusBar 2 处 + webview 前端 1 处硬编码 → T4 统一 THRESHOLDS
- 格式化：statusBar.fmtNum + 前端 fmt + formatNumber 三套 → T4 统一 formatters
- 倒计时：statusBar.getResetCountdown + 前端 resetTxt → T4 统一 formatCountdown
- 颜色判断：前端 getColorInfo + statusBar 颜色逻辑 → T4 统一 getStatusLevel
- 配置读取：extension.ts + webview.ts 各自 getConfiguration('zhipu') 6+ 次 → T6 ConfigManager

## 智谱 API 约定（client.ts 是事实来源）
- Base URL: https://open.bigmodel.cn
- 认证头：Authorization: <apiKey>（**没有 Bearer 前缀**）
- API Key 格式：id.secret
- 三个端点：/api/monitor/usage/quota/limit、/model-usage、/tool-usage（后两者带 startTime/endTime，格式 yyyy-MM-dd HH:00:00 URL-encoded）
- 套餐识别：TOKENS_LIMIT+unit===6→周限额；TOKENS_LIMIT+其他→5h；TIME_LIMIT→MCP
- DEFAULT_TOKEN_LIMIT = 40_000_000（兜底）
- 三个端点 Promise.all 并行，单个失败吞掉返回 null，三者全失败才抛错

## 执行记录
（随任务完成追加）

## T1 执行记录（历史存储层 + UsageSnapshot）— 2026-07-31
- 新增 `src/storage/historyStore.ts`（~230 行）：HistoryStore 类 + FsImpl 注入接口 + sanitizeKey + parseJsonl + downsampleHourly。JSDoc 顶部固化 3 段架构决策（globalStorageUri 理由/混合采样/降采样策略）。
- `src/api/types.ts` 末尾追加 `UsageSnapshot` 接口（ts/pct5h/pctWeekly?/pctMcp?/used5h/total5h），未动现有类型。
- 构造设计：`{ baseDir: string, fsImpl?: FsImpl }`——baseDir 用字符串（非 vscode.Uri），扩展侧传 `context.globalStorageUri.fsPath`；fsImpl 可注入 mock，故 node REPL 无 vscode 环境也可测试。
- 并发保护：`appendChains: Map<key, Promise>`，chain 设为 `.then(undefined, () => undefined)` 永不断裂；单次 appendUnchecked 内部 try-catch 吞错（仅 console.warn，不阻断刷新）。
- 降采样：read 的 span(to-from) ≤24h 逐点；>24h 按 floor(ts/3600000) 分桶，每桶取 ts 最大点。
- prune：cutoff = Date.now() - 7天；单文件 >5000 行裁剪到最近 5000（slice 末尾）。
- sanitizeKey 有损（多非法字符合并 _），getAllKeysWithHistory 返回 sanitized 标识，调用方需自维护映射（T8 注意）。

## 环境告警
- **D 盘（npm 缓存盘 D:\SoftWare\nodejs\node_cache）已满（FreeGB=0）**，导致 `npm run compile` / `npm run lint` 报 ENOSPC。临时绕过：`node node_modules/typescript/bin/tsc -p ./`（等价 compile 脚本，输出到 F 盘 out/，exit 0）。**根因需用户清理 D 盘**，否则后续 npm 命令全挂。验证编译走此路径。

## TypeScript/Node 技术细节（踩坑）
- **@types/node 20.x 的 `fs.promises.readdir(path)` 默认返回 `Promise<string[]>`**（非 Dirent、非 string|Buffer 联合）。FsImpl.readdir 直接 `fs.readdir(p)` 即可，无需 map 包装（包装反而触发 `never` 错误，因为 TS 把 e 推断为 string，else 分支变 never）。
- strict 下 JSON.parse 返回 unknown，用 `in` 操作符 + 类型谓词函数 narrow（非 as）：`'ts' in obj && typeof obj.ts === 'number'`。最终 push 时用 `as UsageSnapshot`（配合运行时校验，非 as any，合规）。
- **测试陷阱**（写测试时注意）：
  1. `JSON.stringify(Map)` 永远返回 `"{}"`——验证 Map 内容必须遍历 entries()。
  2. 闭包返回对象暴露基本类型字段是值快照：`{ stats, impl }` 里 stats.appendFile++ 改的是闭包内变量，外部访问到的 stats 是初始快照。应返回 getter 或对象引用。
  3. prune 内部用 `Date.now()`，测试桩若用固定 ts（如 1.7e12=2023）会被全判超期。测试 now 必须基于 `Date.now()`。
  4. 降采样按 `floor(ts/h)` 分桶，测试用非整点 now 时 now+30min 可能跨小时边界产生意外桶数。测试 now 用 `Math.floor(Date.now()/h)*h` 整点对齐。

## 19 项验证全通过
sanitize/常量/ctor校验/append+逐点read/降采样(2桶)/getAllKeys/read-missing/并发串行(10行)/deleteKey/prune-7天/prune-5000裁剪/空目录容错。测试脚本：C:\Users\20519\AppData\Local\Temp\opencode\test_history.js（内存 mock fs，无磁盘依赖）。

## T7 执行记录（types.ts 类型收紧）— 2026-07-31
- QuotaLimitItem.type: string → 'TOKENS_LIMIT' | 'TIME_LIMIT'（联合类型）
- 抽取 ModelUsageEntry 独立接口，ModelUsageResponse.data.modelUsageList 与 UsageData.modelUsageList 两处复用
- QuotaLimitItem.unit 加 JSDoc（已知值 3=小时, 6=周）
- ToolUsageResponse.totalZreadMcpCount 加 @deprecated（client.ts 从未读取，保守标注不删）
- 审慎保留所有 ?（未把可选改必返，避免连锁改动）
- 验证：tsc --noEmit exit 0、LSP 无 error、npm run lint exit 0
- client.ts:140-153 套餐识别逻辑（limit.type === 'TOKENS_LIMIT' / 'TIME_LIMIT'）天然适配联合类型，无需改动
- client.ts:178 modelUsageList 赋值天然适配（两边都引用 ModelUsageEntry[]）

## T6 执行记录（ConfigManager 共享配置层）— 2026-07-31
- 新增 `src/config/configManager.ts`（~140 行）：ConfigManager 类 + AlertThresholds 接口。
  方法：getApiKeys/setApiKeys/getActiveKeyName/setActiveKeyName/getRefreshInterval/getAlertThresholds/getAlertNotify/onDidChange。
- 每个 getter 内部 refresh() 重取 config 快照（避免缓存过期）；写方法 Global 目标 + 写后 refresh。
- getRefreshInterval clamp 精确实现：raw===undefined/null/NaN→5；否则 `Math.min(60, Math.max(1, raw))`。
  ⚠️ **不能用 `raw || 5`**（raw=0 会变 5 而非 clamp 到 1，违反 EXPECTED raw=0→1）。
- getAlertThresholds 字段级回退（warning/error 各自 ?? THRESHOLDS.WARNING/ERROR），全对象缺失也安全。
- getAlertNotify 默认 false（?? false）。
- onDidChange 封装 onDidChangeConfiguration，`e.affectsConfiguration('zhipu')` 过滤 + 触发前 refresh。
- package.json configuration 追加 2 项（order 4/5）：
  - `zhipu.alertThresholds`（object，default {warning:60,error:85}，子属性 0-100）
  - `zhipu.alertNotify`（boolean，default false）
- `src/api/types.ts` ApiKeyItem 加可选 `group?: string`（JSDoc 标注 T14 用，向后兼容）。
- ⚠️ **未迁移** extension.ts/webview.ts 现有配置读取（T11 职责，本任务只产模块+schema）。
- 验证：tsc -p ./ exit 0、tsc --noEmit exit 0、npm run lint exit 0、LSP configManager.ts 无 error。
- import 路径：ConfigManager 在 src/config/，THRESHOLDS 从 `../shared/constants`，ApiKeyItem 从 `../api/types`。

## T9 执行记录（client.ts 健壮性增强）— 2026-07-31
- 新增 UsageApiError 类（extends Error，含 kind: 'network'|'auth'|'rateLimit'|'server'|'unknown' + statusCode?），导出供 T8 UsageService 用
- 新增 classifyNetworkError(code)：把 req.on('error') 的 errno 全归为 network 类（不论 code，因为该回调触发即网络层异常）
- httpGet 改造：
  - **移除 Content-Type 头**（GET 无 body，仅保留 Authorization + Accept-Language）
  - **429 重试**：读 Retry-After 头（秒数*1000），缺失默认 2000ms；用 etryCount 参数防无限递归（最多 1 次）。仅 429 重试，其他状态码不重试
  - **响应大小上限 1MB**（MAX_RESPONSE_BYTES=1_048_576）：累积 data 时超限即 eq.destroy() + reject UsageApiError('server')
  - **错误分类**：401→auth、429(重试后仍)→rateLimit、5xx/其他非200→server、JSON 解析失败→unknown、req error→network、timeout→network
  - 用 Buffer[] 收集 chunks，避免字符串拼接的 utf8 边界问题
- fetchUsageData 改造：
  - .catch(() => null) → handleEndpointError(endpoint)：捕获错误 + console.warn 记录分类日志 + 返回 null（保持 Promise.all 解构语义）
  - 收集 capturedErrors，全失败时聚合 kind（三错同类型则用该类型，否则 unknown）+ 详情拼进 message
- mcpTotal gate：加 TODO(api-verify) 注释（不改逻辑，等真实 TIME_LIMIT 响应样本）
- getTimeWindowParams：加窗口语义注释（24h59m 跨度是有意为之）
- 验证：tsc --noEmit / compile / lint 全 exit 0；LSP clean；node REPL 5/5 类构造 + 11/11 源码不变量全 PASS
- 注意：classifyNetworkError 当前对所有 code 都返回 network（switch default 仍 network）——因为 req.on('error') 上下文已确定是网络层，无需细分。若后续要区分 DNS/SSL/超时可扩展
- T8 注意：UsageApiError 已 export，可 import { UsageApiError } from './client'，按 err.kind 分支处理

## T10 KeyManager 完成
- 文件：src/services/keyManager.ts（174 行）
- 依赖注入模式：KeyManagerDeps { configManager, historyStore:{deleteKey}, cacheInvalidator:(key?)=>void }
- addKey 在 webview.ts 原校验基础上**加严**：除 name 非空+唯一外，显式校验 id.secret 格式（含且仅含一个 '.'，两段非空）——原 webview.ts 仅 !name||!key，未校验格式
- removeKey 级联顺序：setApiKeys → setActive 回退 → cacheInvalidator(name) → historyStore.deleteKey(name)
- renameKey MVP：不迁移历史，直接删旧 + 失效旧缓存；文档需注明「重命名后历史不迁移」
- maskKey 与 webview.ts:183-187 完全一致（前4...后4，非 id.secret 返回 ********）
- listKeys 只返回 {name,maskedKey,isActive,group?}，明文 key 永不出方法（安全不变量）
- setGroup/removeGroup 为 T14 预留；空串 → undefined（避免配置残留空串）
- 验证：tsc --noEmit / compile / eslint 三项均 exit 0（eslint 需删除未使用的 ApiKeyItem import）
- ⚠️ T11 接线注意：webview.ts handleAddKey/handleRemoveKey/handleSetActive 将替换为 KeyManager 调用；handleAddKey 的 toast 错误消息需从 AddKeyResult.error 映射

## T8 执行记录（UsageService 用量服务）— 2026-07-31
- 新增 `src/services/usageService.ts`（~190 行）：UsageService 类 + UsageServiceDeps/HistorySink/Fetcher/FetchSource 接口 + CacheEntry。
- 依赖全注入（fetcher/historyStore/getActiveKeyName），不持 vscode 依赖，可在 node REPL/单测构造。
- **缓存键用 name**（与 webview queryCache webview.ts:139 一致），明文 apiKey 永不入 cache。getCached 过期惰性清除（delete）。invalidate(key?) 支持单清/全清。
- **混合采样**（shouldSample）：'query'→始终写；'refresh'→仅 key===激活Key 写。toSnapshot 条件赋值（weeklyPercentage/mcpPercentage undefined 时省略，保持快照精简）。
- **fetchAndRecord 吞错返回 null**：fetcher 抛错时 console.warn + null，单 Key 失败不阻断。命中缓存直接返回（不发请求/不写历史）。
- **fetchMulti 用 Promise.allSettled**：每个 fetchAndRecord(source='query')；rejected 在 Map 记 null。防御性兜底（fetchAndRecord 当前不抛，但防未来回归）。
- ⚠️ Fetcher 类型用实际签名 `Promise<UsageData>`（client.ts 抛 UsageApiError，非规范写的 `UsageData|null`）；fetchAndRecord 内部 try-catch 兜底。
- ⚠️ HistoryStore.append 内部已 try-catch 吞错（historyStore.ts:119-128），fetchAndRecord 仍 await 保证串行顺序，但不需要二次 try-catch。
- ⚠️ **未接线** extension.ts/webview.ts（T11 职责）。本任务仅产模块。
- 验证：LSP clean / tsc --noEmit exit 0 / compile exit 0 / eslint exit 0。
- T11 接线注意：实例化 `new UsageService({ fetcher: fetchUsageData, historyStore, getActiveKeyName: () => configManager.getActiveKeyName() })`；refresh 命令调 fetchAndRecord(activeName, key, 'refresh')；webview 查询消息调 fetchAndRecord(name, key, 'query')。


## T11 执行记录（webview.ts 拆分 + 服务接线）— 2026-07-31
- **webview.ts（703 行）已删除**，逻辑全迁移到两个新文件：
  - src/ui/htmlTemplateBuilder.ts（486 行）：buildHtml + buildStyles(CSS) + buildBody + buildScript(前端 JS)。纯函数模块，无 vscode 依赖。
  - src/ui/webviewManager.ts（198 行）：WebviewManager 类 + WebviewMessage/ExtensionToWebviewMessage 联合类型 + WebviewManagerDeps。
- **行数说明**：htmlTemplateBuilder.ts 486 行（>400 目标），因 CSS 180 行 + 前端 JS 230 行不可删（MUST NOT + 安全不变量）。JSDoc 已精简。功能正确优先于行数软指标。
- **依赖注入**：WebviewManagerDeps = {configManager, usageService, keyManager, historyStore}。historyStore 当前 Webview 层未直接用，预留给 T16 多 Key 汇总。
- **缓存上提**：原 webview.ts 的 queryCache（30s TTL）已删除，复用 UsageService.fetchAndRecord 内置缓存。消除两层缓存冗余。
- **消息路由**：handleMessage switch 5 case → handleAddKey/handleRemoveKey/handleSetActive 委托 KeyManager；handleQueryKey 委托 UsageService.fetchAndRecord(name,key,'query')；requestKeyList → sendKeyList。
- **post() 类型安全**：签名 ExtensionToWebviewMessage 联合类型（5 变体），禁止裸 Record<string,unknown>。sendKeyList 只传 SafeKeyItem {name,maskedKey,isActive}。
- **错误处理回退**：原 handleQueryKey 捕获 err 显示 err.message；新版本 UsageService 吞错返回 null，映射为通用"查询失败，请稍后重试"。详细错误已 console.warn。轻微 UX 回退，符合架构决策。
- **extension.ts 接线**：activate 实例化 5 服务（ConfigManager/HistoryStore/UsageService/KeyManager/WebviewManager），注入 context.globalStorageUri.fsPath。refreshUsage 改用 fetchAndRecord(name,key,'refresh')。showPlanInfo 改用 fetchAndRecord(source='query') 复用缓存。historyStore.prune() fire-and-forget。
- **配置监听简化**：原 extension.ts 区分 apiKeys/activeKeyName/refreshInterval 三种变化；新版 configManager.onDidChange 统一触发 refreshUsage + startAutoRefresh（ConfigManager 内部已 refresh 快照，startAutoRefresh 读最新 interval）。行为等价，代码更简。
- **安全不变量全保留**（grep 验证）：
  1. onclick= 零命中 ✅
  2. <script src= 零命中（无外部 JS）✅
  3. data-action + 事件委托保留（前端 JS）✅
  4. dataset.name/dataset.owner/dataset.action 遍历定位 DOM 保留 ✅
  5. sendKeyList 只传 maskedKey ✅
  6. enableScripts:true，无 CSP nonce ✅
  7. esc() escapeHtml 保留在前端 JS ✅
- **清理**：删除 out/ui/webview.js + .map（编译残留，tsc 不自动清理源已删的产物）。
- **验证**：tsc --noEmit exit 0 / compile exit 0 / lint exit 0（无 warning）/ LSP clean。
- **import 路径**：webviewManager.ts 从 ./htmlTemplateBuilder 导入 buildHtml；extension.ts 从 ./ui/webviewManager 导入 WebviewManager（替代原 ./ui/webview）。
- **WebviewMessage 联合类型**：5 变体（addKey{name,key}/removeKey{name}/queryKey{name}/setActive{name}/requestKeyList）。前端 postMessage 载荷与之对应（addKey 仍发明文 key，首次绑定必需；其余只传 name）。
- ⚠️ **T16 注意**：WebviewManagerDeps 已预留 historyStore 注入位，多 Key 汇总查询可直接用 historyStore.read(name, range)。
- ⚠️ **T17 注意**：Chart.js 注入位置是 htmlTemplateBuilder.ts 的 buildScript()，在 <script> 顶部内联 chart.umd.min.js 内容（decisions.md 第28-32行）。

## T13+T14 执行记录（数据导出 CSV/JSON + Key 分组）— 2026-07-31
- 新增 src/services/exporter.ts（~175 行）：Exporter 类 + ExporterDeps/ExportResult 接口。
  - exportAll 流程：getApiKeys → showSaveDialog（CSV/JSON filters）→ fetchMulti（走 UsageService 30s 缓存，30s 内不重复请求）→ 按扩展名分支 buildCsv/buildJson → vscode.workspace.fs.writeFile（不用 node fs）
  - CSV 安全：UTF-8 BOM（\uFEFF）防 Excel 中文乱码 + csvEscape（RFC 4180 简化版：含逗号/引号/换行 → 双引号包裹，内部双引号变 ""）
  - JSON 结构：{ exportTime, keys:[{name,group,isActive,maskedKey,usage}] }，缩进 2 空格
  - 绝不导出明文 key，只用 maskedKey（kl.maskedKey ?? '********'）
  - 用户取消 SaveDialog 时 ExportResult.error=undefined（ok=false），handleExport 静默不弹 toast
- htmlTemplateBuilder.ts 改动：
  - buildStyles 加 .btn-secondary + .card-actions + .key-group/.group-header/.group-body/.collapsed 样式
  - buildBody 在 .glass-card 内 input-group 后加 .card-actions 含 btnExport（data-action 不需要，因不在 keyList 委托范围）
  - buildScript：btnExport 用 addEventListener 注册 click（与 btnAdd 一致模式，非内联 onclick）
  - buildScript：#keyList 事件委托加 toggleGroup 分支（前端自处理折叠 toggle .collapsed class，不发消息），必须放在 key-row closest 检查之前（因 group-header 不在 key-row 内）
  - renderKeyList 重写：单 Key（keys.length===1）直接渲染 key-row 无分组标题；多 Key 按 group 分组（无 group 归"默认"），每组渲染 group-header 可点击折叠
  - 抽取 renderKeyRow(k) 辅助函数（renderKeyList 单 Key 分支 + 多 Key 组内循环共用，消除重复）
- webviewManager.ts 改动：
  - WebviewMessage 加 exportRequest 变体
  - SafeKeyItem 加 group?: string（前端分组渲染用）
  - WebviewManagerDeps 加 exporter: Exporter
  - handleMessage 加 case 'exportRequest' → handleExport
  - 新增 handleExport：成功 toast 路径；取消（error===undefined）静默；失败 toast 错误信息
  - sendKeyList 改为传 group（map 时保留 k.group，前端按 group 分组）
- extension.ts 接线：import Exporter；实例化 new Exporter({ configManager, usageService, keyManager })；注入 WebviewManager deps
- 验证：tsc --noEmit / compile / eslint 三项均 exit 0；LSP clean；grep 确认 0 个 onclick=、0 个 script src=（安全不变量全保留）
- 注意：toggleGroup 折叠是前端自处理（CSS .collapsed → max-height:0 + rotate toggle 图标），MVP 不持久化折叠状态，刷新后重置为展开
- 注意：setGroup 消息变体未加入 WebviewMessage（MVP 未提供前端 UI 改 group，仅 listKeys 读取已有 group；T14 后续如需编辑 UI 可补 setGroup case → handleSetGroup）

## T15 Predictor 模块（src/services/predictor.ts）
- 新建 `src/services/` 目录（原项目无此目录）。Predictor 类 + Prediction 判别联合类型。
- **依赖注入用结构化接口**（`PredictorDeps.historyStore.read`）而非直接 import HistoryStore 类——解耦，可注入 mock 单测。
- HistoryStore.read 的 24h 内逐点精度与 SAMPLE_WINDOW_MS=24h 对齐；过滤 pct=0 的点（无效/未上报）避免污染回归。
- **判别联合 kind 字段**强制 UI 调用方 switch 处理 insufficient/noTrend/estimate 三分支，TS narrowing 保证 confidence 仅在 estimate 分支可访问。
- 最小二乘实现注意 `den===0` 兜底（所有 ts 相同，理论不会发生但 strict 下除零需显式处理）。
- 置信度阈值：n>=10 且 slopePerHour>1 才 medium——保守优先，符合"诚实标注不确定性"决策。
- 验证：npm run compile / tsc --noEmit / npm run lint 三项退出码 0，LSP 无 diagnostics。本任务未触碰 htmlTemplateBuilder.ts（UI 接入在后续批次）。

## T22 执行记录（statusBar 精修）— 2026-07-31
- **重写 src/ui/statusBar.ts**（245→287 行，拆分换可读性）：删除 formatNumber/fmtNum/getResetCountdown 三处重复实现，全部改用 shared 模块。
- **import 策略**：只 import 实际用到的（THRESHOLDS/COLOR_LEVEL/getStatusLevel/formatTokens/formatTokensFull/formatCountdown）。**未 import getStatusIcon**——tooltip 已用更细的 getDetailedEmoji（5档）取代三档图标，import 了会 unused。这是对任务 a import 清单的有意偏离（getDetailedEmoji 覆盖且优于 getStatusIcon）。
- **buildTooltip 拆分为 5 子方法**（均 < 40 行）：buildPlanSection(25)/buildQuotaSection(24)/buildWeeklySection(19)/buildMcpSection(22)/build24hStatsSection(15)。buildTooltip(27 行) 仅组装。每个返回 string[]，用 lines.push(...section) 拼接。
- **getDetailedEmoji（5档 tooltip emoji）**：<60🟢 / 60-85🟡 / 85-95🔴 / ≥95🚨。注意任务 d 写"<30🟢/30-60🟢"两档都是绿，合并为 <60→🟢。内部用 THRESHOLDS.ERROR/WARNING（满足任务 e）。
- **backgroundColor**：用 getStatusLevel(maxPct) 判断 COLOR_LEVEL.ERROR/WARNING（满足任务 a 的"替换引用"+ 任务 e 的阈值统一，因 getStatusLevel 内部读 THRESHOLDS）。
- **showLoading** 改为 ` $(sync~spin) 智谱 `（原 $(loading~spin) GLM: 刷新中...）。注意用反引号模板字符串（codicon 转义）。
- **formatTokens vs formatTokensFull 分工**：formatTokens（紧凑 toFixed(0)，18M）用于状态栏 text；formatTokensFull（千分位）用于 tooltip 表格。状态栏格式 $(cloud) [name] GLM: 45% W:30% | 18M/40M 保持不变（M 从 18.0M→18M 是 T4 有意决策）。
- **⚠️ 类型坑**：UsageData 的 modelCallCount/modelTokensUsage/networkSearchCount/webReadCount 是 
umber | undefined，但 shared 的 formatTokensFull 签名是 (n: number)（T4 未处理 undefined）。加私有 mt(n?: number) 包装（undefined→'-'，保持原 fmtNum 语义）。**不改 shared 模块**（超出本任务范围，且 webview 侧已用 !== undefined 守卫）。MCP 区块的 mcpCurrentValue/mcpTotal 同样可选，但已有 if (data.mcp... !== undefined) 守卫，直接用 formatTokensFull 安全。
- **remainingMs 辅助**：formatCountdown 接收剩余毫秒（非时间戳），故加 emainingMs(resetTime) = esetTime - Date.now()，undefined→0（formatCountdown 对 ≤0 返回 '已重置'）。
- **不变量保留**：MarkdownString isTrusted=true/supportThemeIcons=true；命令注册（extension.ts 职责）未动；核心状态栏格式未动；无新依赖。
- **验证**：tsc --noEmit exit 0 / compile exit 0 / eslint exit 0（无 warning）/ LSP clean（all severity 无诊断）。

## T17 Chart.js 内联注入 + 多环嵌套（2026-07-31）
- Chart.js v4.4.1 UMD（205KB）下载到 `src/ui/vendor/chart.umd.min.js`
- **关键坑**：tsc 不拷贝非 .ts 文件，`out/ui/vendor/` 不会自动生成；且 `.vscodeignore` 排除 `src/**`，打包后 `src/ui/vendor/` 丢失
- **解决方案**：
  1. `package.json` compile script 加 `node -e` 拷贝步骤：tsc 后 `copyFileSync(src/ui/vendor → out/ui/vendor)`
  2. `loadChartJsInline()` 双候选路径：`__dirname/vendor/`（编译产物）+ `../../src/ui/vendor/`（开发 fallback）
  3. 模块级常量 `CHART_JS_CODE` 缓存（避免每次 buildHtml 读文件）
- Chart.js 源码含 58 个反引号 + 48 个 `${}` 占位符，**不能用模板字面量包裹**（会破坏字符串），必须用 `fs.readFileSync` 读取后注入
- `buildScript()` 内联方式：`${CHART_JS_CODE}` 直接插入，外层 `try/catch` 包裹保证 Chart 失败不影响其他功能
- **多环嵌套设计**：
  - viewBox 180×180，cx=cy=90（原 160×160/r=68 单环已移除）
  - 内环 5h: r=50；中环 周: r=62；外环 MCP: r=74
  - stroke-width 10→6（多环避免重叠）
  - 入场动画：每个 `.ring-fg` 存 `data-target-offset`，setTimeout 遍历设置 strokeDashoffset 触发 CSS transition
  - 老套餐无 weekly/mcp 时自动降级为单环（rings.push 条件判断）
  - 多环时显示图例（`.ring-legend`）标注各环含义
- 移除常量：`RING_RADIUS`、`RING_CIRCUMFERENCE`、前端 `CIRC`（多环每环独立计算周长 `2*PI*r`）
- 安全不变量全部保留：`data-action`、`esc()`、`dataset.name`、无 onclick
- 验证：HTML 输出 236079 字节，含 Chart.js UMD + 多环 viewBox + data-target-offset，无常量泄漏

