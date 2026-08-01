# Webview 数据看板化重构

## TL;DR

> **Quick Summary**: 将智谱用量监控 VS Code 扩展的 Webview 看板重构为 5h/周/MCP 三种限额各有独立视觉语言的数据看板，补齐消耗速率、绝对值趋势、24h 指标趋势、MCP/周绝对值趋势、多 Key 对比、倒计时强化、usageDetails 明细等 7 项数据维度；先提取 buildDashboard 为可测模块并补 snapshot 测试锁定现有结构，再重构以控制回归风险。
>
> **Deliverables**:
> - `src/ui/dashboardRenderer.ts`（从内联字符串提取的可测纯函数模块）
> - 三限额独立卡片重构（5h 环形 / 周横向进度条 / MCP 仪表盘，独立配色+图标）
> - 扩展后的 `UsageSnapshot`/`UsageData` 类型 + toSnapshot/historyStore 新字段
> - 消耗速率、绝对值趋势、24h 指标趋势、MCP/周绝对值趋势、多 Key 对比、倒计时强化、usageDetails 明细
> - statusBar 纳入 MCP 独立 tag
> - dashboardRenderer snapshot 测试基线 + usageService/predictor/historyStore 单测加固
>
> **Estimated Effort**: Large
> **Parallel Execution**: YES - 4 waves
> **Critical Path**: T1(提取) → T5(snapshot锁定) → T10(重构) → T12/T13(新趋势) → T15(集成) → F1-F4

---

## Context

### Original Request
> 优化当前 visx 插件，每一个限额数据使用不同效果显示，需要能够清晰明了的看当前的用量，加更多的数据显示，这就相当于智谱官方的另一个数据看板，需要完整的数据显示，可以增加更多的功能进去

### Interview Summary
**Key Discussions**:
- 视觉方向：三种限额 = 独立卡片 + 各自视觉语言（专属图标/配色/图表类型），保留现有毛玻璃+弥散背景基调
- 无官方看板参考，按数据看板最佳实践设计
- 新增数据/功能：用户全选 7 项（消耗速率/绝对值趋势/24h指标趋势/MCP周绝对值趋势/多Key对比/倒计时强化/usageDetails明细）
- 测试策略：先补 snapshot 测试再重构（UI 层目前零测试，安全不变量密集）

**Research Findings**:
- Webview HTML 仅面板创建时生成一次，后续全靠 postMessage 增量更新；renderKeyList 保存/恢复 result-area（不能破坏）
- 三种限额当前共用一套 SVG 环（r=50/62/74）+ 共用 getColorInfo() 60/85 颜色，区分度低
- 安全不变量密集：sendKeyList 只传 SafeKeyItem、事件委托 data-action、esc() 转义、查询只传 name
- API 数据利用率已高，"低垂果实"是已采集未展示字段（slopePerHour/used5h/total5h）
- 24h 统计指标当前不入 HistoryStore，需改 toSnapshot
- usageDetails/number 字段 API 返回但 client.ts 未采集，需先验证真实返回
- UI 层（htmlTemplateBuilder 935行 + webviewManager 342行 + statusBar 287行）零测试

### Metis Review
**Identified Gaps** (addressed):
- buildDashboard 是模板字符串内联 JS（htmlTemplateBuilder.ts:736-825），TS/linter/单测看不到 → 决策：Wave1 提取为 dashboardRenderer.ts 可测模块
- snapshot buildHtml() 会被 201KB 内联 Chart.js 淹没 → 决策：vi.mock loadChartJsInline 返回空串
- renderKeyList 保存/恢复与重构冲突 → 决策：引入 data-layout-version，版本不一致丢弃旧快照
- slopePerHour 只在 estimate 分支 → 决策：三分支降级文案 + 预测合并单次请求返回3指标
- mcpTotal 语义未验证（client.ts:287-290 TODO）→ 决策：探针同时验证 MCP 字段名
- 状态栏 MCP 混入 max 会误导 → 决策：MCP 独立 tag（M:xx%），不纳入 maxPct 告警
- 多 Key 对比并发查询 429 风险 → 决策：MVP 只读已有 JSONL，空线+图例标注
- Chart 内存竞态 → 决策：每个渲染入口先 destroyCharts + renderKeyList 恢复前销毁

---

## Work Objectives

### Core Objective
在保留现有毛玻璃风格前提下，将 Webview 看板重构为 5h/周/MCP 三种限额各有独立视觉语言的数据看板，补齐 7 项数据维度，先补测试再重构控制回归。

### Concrete Deliverables
- `src/ui/dashboardRenderer.ts` 可测纯函数模块（导出 `buildDashboard(data): string`）
- 三限额独立卡片（5h 环形 / 周 横向进度条 / MCP 仪表盘），各自配色+图标+图表类型
- 扩展 `UsageSnapshot`（新增可选字段）+ `UsageData` + 消息类型
- toSnapshot 存 24h 统计/MCP 绝对值/周绝对值；historyStore 读新字段+undefined 兜底
- 消耗速率显示（三分支降级）+ 预测扩展到 3 指标
- 绝对值趋势线 + 24h 指标趋势 + MCP/周绝对值趋势
- 多 Key 横向对比视图（MVP 读 JSONL）
- 配额倒计时强化 + usageDetails 明细（探针失败则占位）
- statusBar MCP 独立 tag
- dashboardRenderer snapshot 测试 + usageService/predictor/historyStore 单测加固

### Definition of Done
- [ ] `npm run compile` → 0 error
- [ ] `npm run lint` → 0 error
- [ ] `npm test` → pass 数 ≥ 基线（当前 63 用例，新增只增不减）
- [ ] `npm run test:integration` → 4 命令注册 smoke 不变
- [ ] 安全不变量 grep 验证：`onclick=` 在 src/ui 为 0；新增消息类型无明文 key 字段
- [ ] 三限额卡片在 Webview 中视觉可区分（截图证据）
- [ ] 所有新增数据维度均有渲染证据

### Must Have
- buildDashboard 提取为可测模块（测试策略地基）
- snapshot 测试锁定现有结构（重构回归网）
- data-layout-version 机制（防增量更新冲突）
- 三限额独立卡片+各自视觉语言
- 7 项新增数据/功能全部落地
- 所有安全不变量保持（Key 隔离/禁内联 onclick/escapeHtml/查询只传 name）
- 每个新增图表渲染入口先 destroyCharts
- UsageSnapshot 新字段全部可选 + 老数据兼容

### Must NOT Have (Guardrails)
- ❌ 不对 `buildHtml()` 整体做 snapshot（201KB Chart.js 内联会淹没变更）
- ❌ 不得在未处理 data-layout-version 兼容的情况下修改 buildDashboard 结构
- ❌ 重构期不得顺手改 CSS 变量/间距/动画（留到卡片渲染任务统一做）
- ❌ 新增消息类型不得携带明文 key（除 addKey）
- ❌ 不得用"手动在 VS Code 肉眼看"作为唯一验收手段
- ❌ AlertManager 不得纳入 MCP 告警（超范围，仅改 statusBar 显示）
- ❌ usageDetails 探针失败时不得用 modelUsageList 反推配额维度明细
- ❌ 事件委托/postMessage 路由保持原样（提取 buildDashboard 时不动事件系统）
- ❌ 不引入新框架/依赖（继续原生 + Chart.js 内联）
- ❌ 不改 API 端点本身（client.ts 的三个端点 URL/认证头不变）

---

## Verification Strategy

> **ZERO HUMAN INTERVENTION** - ALL verification is agent-executed. No exceptions.

### Test Decision
- **Infrastructure exists**: YES（Vitest 单测 + @vscode/test-electron 集成 smoke）
- **Automated tests**: YES (TDD-ish) — snapshot 测试先行锁定，重构后 snapshot 应可预期地变化
- **Framework**: Vitest（单测）+ @vscode/test-electron（集成）
- **TDD 应用范围**：buildDashboard 提取后先写 snapshot 锁定现有输出 → 重构 → 更新 snapshot

### QA Policy
每个任务 MUST 包含 agent-executed QA scenarios。
Evidence 保存到 `.sisyphus/evidence/task-{N}-{scenario-slug}.{ext}`。

- **UI 渲染验证**：dashboardRenderer 提取后用 Vitest + 字符串断言/snapshot 验证 HTML 片段（mock Chart.js）。Webview 端到端用 @vscode/test-electron 扩展 smoke（打开面板+发消息）
- **数据管道验证**：Vitest mock fetcher/historyStore，断言 toSnapshot 字段、缓存命中、采样策略
- **安全不变量验证**：grep 命令机器验证（onclick=0、SafeKeyItem 无 key 字段）
- **编译/类型验证**：`npm run compile && npm run lint` 每 Wave 后必跑

---

## Execution Strategy

### Parallel Execution Waves

```
Wave 1 (基础层 - 4 并行，立即开始):
├── T1: 提取 buildDashboard → dashboardRenderer.ts + data-layout-version [deep]
├── T2: API 字段探针验证 (usageDetails/mcpTotal/number) [deep]
├── T3: 扩展 types.ts 类型定义 [quick]
└── T4: statusBar MCP 独立 tag + 倒计时强化 [quick]

Wave 2 (数据管道 + 测试基线 - 5 并行，依赖 Wave1):
├── T5: dashboardRenderer snapshot 测试基线 (mock Chart.js) [deep] (depends: T1)
├── T6: usageService toSnapshot 扩展 + 单测 [unspecified-high] (depends: T3)
├── T7: historyStore 新字段读取 + 单测 [unspecified-high] (depends: T3)
├── T8: predictor 扩展 (weekly/mcp + 合并预测) + 单测 [deep] (depends: T3)
└── T9: usageService mock 测试基线 (缓存/采样) [unspecified-high] (depends: T3)

Wave 3a (重构先行 - 1，依赖 Wave2):
└── T10: 重构 dashboardRenderer 三限额独立卡片 [visual-engineering] (depends: T5,T6,T7)

Wave 3b (新视图 - 4 并行，依赖 T10 完成):
├── T11: 消耗速率 + 预测3指标渲染 [visual-engineering] (depends: T8,T10)
├── T12: 趋势图扩展 (绝对值 + 24h指标) [visual-engineering] (depends: T6,T7,T10)
├── T13: MCP/周绝对值趋势 + usageDetails 明细 [visual-engineering] (depends: T2,T6,T7,T10)
└── T14: 多 Key 横向对比视图 [visual-engineering] (depends: T7,T10)

Wave 4 (集成收尾 - 1，依赖 Wave3):
└── T15: 集成验证 + 倒计时强化卡片 + 消息路由全连通 [deep] (depends: T10-T14)

Wave FINAL (4 并行验证，依赖 ALL):
├── F1: 计划合规审计 [oracle]
├── F2: 代码质量审查 [unspecified-high]
├── F3: 真实 QA [unspecified-high]
└── F4: 范围保真检查 [deep]
→ 呈现结果 → 用户明确 okay

Critical Path: T1 → T5 → T10 → T12/T13 → T15 → F1-F4
Max Concurrent: 5 (Wave 2 & 3)
```

### Dependency Matrix

| Task | Depends On | Blocks |
|------|-----------|--------|
| T1 | - | T5, T10 |
| T2 | - | T13 |
| T3 | - | T6, T7, T8, T9 |
| T4 | - | - |
| T5 | T1 | T10 |
| T6 | T3 | T10, T12, T13 |
| T7 | T3 | T10, T12, T13, T14 |
| T8 | T3 | T11 |
| T9 | T3 | - |
| T10 | T5, T6, T7 | T11, T12, T13, T14, T15 |
| T11 | T8, T10 | T15 |
| T12 | T6, T7, T10 | T15 |
| T13 | T2, T6, T7, T10 | T15 |
| T14 | T7, T10 | T15 |
| T15 | T10-T14 | F1-F4 |

### Agent Dispatch Summary

- **Wave 1**: T1 → `deep`, T2 → `deep`, T3 → `quick`, T4 → `quick`
- **Wave 2**: T5 → `deep`, T6 → `unspecified-high`, T7 → `unspecified-high`, T8 → `deep`, T9 → `unspecified-high`
- **Wave 3**: T10-T14 → `visual-engineering`
- **Wave 4**: T15 → `deep`
- **FINAL**: F1 → `oracle`, F2 → `unspecified-high`, F3 → `unspecified-high`, F4 → `deep`

---

## TODOs

- [x] 1. 提取 buildDashboard 为可测 TS 模块 + 引入 data-layout-version

  **What to do**:
  - 新建 `src/ui/dashboardRenderer.ts`，把 `htmlTemplateBuilder.ts:736-825` 的内联 JS `buildDashboard(data)` 函数及其直接依赖（`getColorInfo`、`formatTokens` 前端版、`esc` 等）提取为 TS 纯函数，签名 `export function buildDashboard(data: UsageData): string`，返回 HTML 片段字符串
  - 在 `htmlTemplateBuilder.ts` 仿照 `loadChartJsInline()` (L33-47) 新增 `loadDashboardRendererInline()`：构建期读取 `out/ui/dashboardRenderer.js` 编译产物并缓存为 `DASHBOARD_RENDERER_CODE`，注入到 `buildScript()` 的 `<script>` 中（使前端全局可用 `buildDashboard`，同时 Node 侧测试可 `import`）
  - 把 `htmlTemplateBuilder.ts` 原内联 `buildDashboard` 函数体替换为对注入代码的调用
  - 引入布局版本机制：result-area 容器加 `data-layout-version="v1"` 属性；修改 `renderKeyList()` (L670-713) 在恢复保存的 innerHTML 前，比对保存快照的 `data-layout-version` 与当前版本，不一致则丢弃该 owner 的快照（不恢复，标记需重查）
  - 确保 `tsconfig.json` 把 `dashboardRenderer.ts` 纳入编译（rootDir: src 已覆盖）
  - 验证：`npm run compile` 生成 `out/ui/dashboardRenderer.js`；前端 buildDashboard 行为与提取前一致

  **Must NOT do**:
  - 不动事件委托（`htmlTemplateBuilder.ts:464-513` 的 `data-action` 分支）
  - 不动 postMessage 路由（`webviewManager.ts` 的 `onDidReceiveMessage`）
  - 不改 CSS 样式（`buildStyles()` L82-373 保持原样，留到 T10）
  - 不改变 buildDashboard 的输出 HTML 结构（本任务纯提取，行为等价）

  **Recommended Agent Profile**:
  - **Category**: `deep` — 理由：架构性提取，需理解内联 JS 与 TS 模块边界、构建期注入机制，逻辑复杂度高
  - **Skills**: [] — 纯 TS 重构，无前端框架/设计需求

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 T2/T3/T4 并行）
  - **Parallel Group**: Wave 1
  - **Blocks**: T5（snapshot 测试依赖提取产物）, T10（重构依赖提取）
  - **Blocked By**: None

  **References**:
  - `src/ui/htmlTemplateBuilder.ts:736-825` — buildDashboard 内联 JS 函数体，提取源
  - `src/ui/htmlTemplateBuilder.ts:33-50` — loadChartJsInline + CHART_JS_CODE 模式，loadDashboardRendererInline 仿此实现
  - `src/ui/htmlTemplateBuilder.ts:431-435` — buildScript 注入 Chart.js 的位置，dashboardRenderer 注入点仿此
  - `src/ui/htmlTemplateBuilder.ts:670-713` — renderKeyList 保存/恢复 result-area 逻辑，加版本比对处
  - `src/api/types.ts:79-116` — UsageData 类型，buildDashboard 入参
  - `tsconfig.json` — rootDir/outDir 配置，确认编译产物路径

  **Acceptance Criteria**:
  - [ ] `src/ui/dashboardRenderer.ts` 存在，导出 `buildDashboard(data: UsageData): string`
  - [ ] `npm run compile` 生成 `out/ui/dashboardRenderer.js`
  - [ ] `npm run lint` 0 error
  - [ ] result-area 含 `data-layout-version` 属性

  **QA Scenarios**:
  ```
  Scenario: 提取后前端 buildDashboard 输出与提取前等价
    Tool: Bash (node)
    Preconditions: npm run compile 成功，out/ui/dashboardRenderer.js 存在
    Steps:
      1. node -e "const {buildDashboard}=require('./out/ui/dashboardRenderer'); const d=require('./out/api/types'); console.log(typeof buildDashboard)"
      2. 用 mock UsageData 调用 buildDashboard，断言输出包含 '.dashboard'、'ring-val'、'配额上限' 等关键 class/文本
    Expected Result: typeof === 'function'；输出 HTML 含原有结构标识
    Failure Indicators: require 失败；输出缺少关键 class
    Evidence: .sisyphus/evidence/task-1-extract-equivalence.txt

  Scenario: data-layout-version 生效——版本不一致丢弃旧快照
    Tool: Vitest
    Steps:
      1. 构造 result-area innerHTML 含 data-layout-version="v0"
      2. 调用 renderKeyList（当前版本 v1）
      3. 断言该 owner 的 result-area 未恢复旧内容（被清空/标记重查）
    Expected Result: 旧版本快照被丢弃
    Failure Indicators: 旧布局被恢复（重构后会显示错乱布局）
    Evidence: .sisyphus/evidence/task-1-layout-version.txt
  ```

  **Commit**: YES
  - Message: `refactor(ui): extract buildDashboard to testable module + add layout versioning`
  - Files: src/ui/dashboardRenderer.ts, src/ui/htmlTemplateBuilder.ts
  - Pre-commit: `npm run compile && npm run lint`

- [x] 2. API 字段探针验证（usageDetails/mcpTotal/number 真实返回）

  **What to do**:
  - 写一个临时探针脚本（可放 `scripts/probe-api.ts` 或临时 ts），用真实 API Key 调用 `https://open.bigmodel.cn/api/monitor/usage/quota/limit`（认证头 `Authorization: <apiKey>` 无 Bearer），打印完整原始 JSON 响应
  - 验证 4 项：(a) `QuotaLimitItem.usageDetails`（types.ts:18）是否返回、返回在哪个限额项下（5h/周/MCP）；(b) `mcpTotal`/`mcpCurrentValue` 真实字段名（client.ts:287-290 有 TODO 说 mcpTotal=limit.usage 是猜测）；(c) `QuotaLimitItem.number`（types.ts:13）语义；(d) 周限额是否返回绝对值（used/total）还是只有 percentage
  - 把探针结论写入决策文档 `.sisyphus/evidence/task-2-api-probe.md`：每项"返回/不返回 + 字段名 + 示例值 + 用途建议"
  - 若 usageDetails 不返回 → T13 对应区块显示"暂不支持"，不用 modelUsageList 反推
  - 若 mcpTotal 字段名不同 → 记录正确字段名供 T6/T13 使用
  - 探针脚本用完即删（不入仓库），只保留结论文档

  **Must NOT do**:
  - 不修改 client.ts 的正式采集逻辑（本任务仅验证，T6/T13 按结论改）
  - 不把明文 API Key 写进结论文档或提交
  - usageDetails 不返回时不得用 modelUsageList 反推

  **Recommended Agent Profile**:
  - **Category**: `deep` — 理由：需真实 API 调用 + 字段语义判断，结论驱动后续 3 个任务
  - **Skills**: []

  **Parallelization**: YES（Wave 1，与 T1/T3/T4 并行）
  - **Blocks**: T13（usageDetails 明细依赖结论）
  - **Blocked By**: None

  **References**:
  - `src/api/client.ts:252-325` — fetchUsageData 逻辑，套餐识别（TOKENS_LIMIT+unit===6 周等）
  - `src/api/client.ts:287-290` — mcpTotal TODO 注释，重点验证
  - `src/api/types.ts:6-19` — QuotaLimitItem 字段定义
  - `AGENTS.md` "智谱 API 约定" — Base URL/认证头/端点

  **Acceptance Criteria**:
  - [ ] `.sisyphus/evidence/task-2-api-probe.md` 存在，含 4 项验证结论
  - [ ] 结论文档无明文 API Key

  **QA Scenarios**:
  ```
  Scenario: 探针结论文档完整可读
    Tool: Bash
    Steps:
      1. cat .sisyphus/evidence/task-2-api-probe.md
      2. 断言含 4 个小节标题（usageDetails/mcpTotal/number/周绝对值）
      3. grep 明文 key 模式（如 id.secret）应为 0
    Expected Result: 4 小节齐全，无明文 key
    Evidence: .sisyphus/evidence/task-2-api-probe.md
  ```

  **Commit**: NO（结论文档可提交，但非代码）

- [x] 3. 扩展 types.ts 类型定义

  **What to do**:
  - 扩展 `UsageSnapshot`（types.ts:133-146）：新增可选字段 `callCount?`, `tokensUsage?`, `searchCount?`, `webReadCount?`, `mcpUsed?`, `mcpTotal?`, `weeklyUsed?`, `weeklyTotal?`（全部 `?` 可选，老 JSONL 兼容）
  - 扩展 `UsageData`（types.ts:79-116）：若探针确认 usageDetails 可用，新增 `usageDetailsMap?: Record<string, quotaType, Array<{modelCode,usage}>>`
  - 扩展 `WebviewMessage`（webviewManager.ts:37-46）：新增 command `requestMultiKeyCompare`（载荷 `{range}`）
  - 扩展 `ExtensionToWebviewMessage`（webviewManager.ts:52-60）：新增 `multiCompareResult`（载荷 `{series: Array<{name, pct5h, pctWeekly?, pctMcp?}>}`）、`prediction3Result`（载荷 `{name, p5h, pWeekly?, pMcp?}` 各为 Prediction 联合）
  - 确保新消息类型不含明文 `key` 字段（除 addKey）

  **Must NOT do**:
  - 不改既有字段类型（向后兼容）
  - 不在消息类型加 `key: string`（安全不变量）

  **Recommended Agent Profile**:
  - **Category**: `quick` — 纯类型定义扩展
  - **Skills**: []

  **Parallelization**: YES（Wave 1）
  - **Blocks**: T6, T7, T8, T9（数据管道任务依赖新类型）
  - **Blocked By**: None

  **References**:
  - `src/api/types.ts:79-146` — 现有 UsageData/UsageSnapshot 定义
  - `src/ui/webviewManager.ts:37-60` — 现有消息类型联合
  - `src/storage/historyStore.ts:246-252` — parseJsonl 校验逻辑（保持只查 4 核心字段）

  **Acceptance Criteria**:
  - [ ] `npm run compile` 0 error（新类型语法正确）
  - [ ] 新消息类型无 `key: string`（除 addKey）

  **QA Scenarios**:
  ```
  Scenario: 新类型编译通过且无明文 key 泄露
    Tool: Bash
    Steps:
      1. npm run compile
      2. grep -n "key:" src/ui/webviewManager.ts | grep -v addKey  # 应为空
    Expected Result: compile 0 error；grep 无输出（无明文 key 字段）
    Evidence: .sisyphus/evidence/task-3-types.txt
  ```

  **Commit**: YES（group with Wave 2 数据任务）
  - Message: `feat(types): extend UsageSnapshot/UsageData/message types for dashboard`
  - Pre-commit: `npm run compile`

- [x] 4. statusBar 纳入 MCP 独立 tag + 倒计时强化

  **What to do**:
  - 修改 `src/ui/statusBar.ts:226-254` `update()`：MCP 用独立 tag 显示（如 `M:xx%`），不纳入 `maxPct` 告警计算（保持 `maxPct = max(pct5h, weeklyPercentage)`，MCP 独立通道）
  - 显示格式示例：`$(cloud) [name] GLM: 45% W:30% M:20% | 18M/40M`
  - 倒计时强化：当任一限额 nextResetTime 距离当前 < 阈值（如 30 分钟）时，状态栏文本加 ⚠️ 或倒计时分钟数提示
  - AlertManager 逻辑不动（MCP 不纳入告警触发）

  **Must NOT do**:
  - 不改 AlertManager（alertManager.ts）
  - 不改 maxPct 计算（MCP 不混入）

  **Recommended Agent Profile**:
  - **Category**: `quick` — 局部字符串拼接改动
  - **Skills**: []

  **Parallelization**: YES（Wave 1，独立模块）
  - **Blocks**: None
  - **Blocked By**: None

  **References**:
  - `src/ui/statusBar.ts:226-254` — update() 显示逻辑
  - `src/ui/statusBar.ts:233-236` — weekly tag 模式，MCP tag 仿此
  - `src/shared/constants.ts:18-21` — THRESHOLDS
  - `src/shared/formatters.ts:74-82` — getStatusLevel

  **Acceptance Criteria**:
  - [ ] `npm run compile` 0 error
  - [ ] 状态栏文本含 `M:xx%` tag（当 mcpPercentage 存在时）

  **QA Scenarios**:
  ```
  Scenario: 状态栏显示 MCP tag
    Tool: Vitest（mock vscode.StatusBarItem）
    Steps:
      1. 构造 UsageData 含 mcpPercentage=20
      2. 调用 statusBar.update(data)
      3. 断言 statusBarItem.text 含 "M:20%"
      4. 断言 backgroundColor 取 max(pct5h, weekly) 不受 mcp 影响
    Expected Result: text 含 M:20%；背景色不含 mcp
    Evidence: .sisyphus/evidence/task-4-statusbar-mcp.txt
  ```

  **Commit**: YES
  - Message: `feat(statusbar): add MCP independent tag + countdown强化`
  - Pre-commit: `npm run compile`

- [x] 5. dashboardRenderer snapshot 测试基线（mock Chart.js）

  **What to do**:
  - 新建 `src/ui/dashboardRenderer.test.ts`
  - `vi.mock` 或在测试中绕过 `loadChartJsInline`（snapshot 不含 201KB Chart.js）
  - 用代表性 UsageData（老套餐只有 5h / 新套餐含 5h+周+MCP）调用 `buildDashboard(data)`，对返回 HTML 片段做 snapshot（`toMatchSnapshot()`）
  - 断言关键结构：含 `.dashboard`、各限额卡片 class、`data-action`、`esc()` 转义生效
  - 此基线锁定现有结构，T10 重构后 snapshot 应可预期变化（更新 snapshot 即检测点）

  **Must NOT do**:
  - 不对 `buildHtml()` 整体 snapshot（Chart.js 淹没）
  - 不修改 dashboardRenderer 源码（本任务仅建立测试基线）

  **Recommended Agent Profile**:
  - **Category**: `deep` — 理由：snapshot 策略设计 + mock Chart.js 注入需理解构建机制
  - **Skills**: []

  **Parallelization**: YES（Wave 2，依赖 T1）
  - **Blocks**: T10（重构前必须有基线）
  - **Blocked By**: T1

  **References**:
  - `src/ui/dashboardRenderer.ts`（T1 产物）— 被测对象
  - `src/ui/htmlTemplateBuilder.ts:33-50` — loadChartJsInline，mock 目标
  - `vitest.config.ts` — 测试配置
  - `src/services/predictor.test.ts` — 现有单测风格参考

  **Acceptance Criteria**:
  - [ ] `npm test` 通过，新增 snapshot 基线
  - [ ] snapshot 文件不含 Chart.js 源码（体积小）

  **QA Scenarios**:
  ```
  Scenario: snapshot 基线建立且体积合理
    Tool: Bash
    Steps:
      1. npm test -- dashboardRenderer
      2. 检查生成的 .snap 文件大小 < 50KB（不含 Chart.js）
    Expected Result: 测试通过；snap 文件小
    Evidence: .sisyphus/evidence/task-5-snapshot.txt
  ```

  **Commit**: YES（group with Wave 2）
  - Message: `test(ui): add dashboardRenderer snapshot baseline (mock Chart.js)`

- [x] 6. usageService toSnapshot 存储扩展 + 单测

  **What to do**:
  - 修改 `src/services/usageService.ts` 的 `toSnapshot()`（L201-215）：条件赋值新字段（`if (data.modelCallCount !== undefined) snap.callCount = ...`），存 callCount/tokensUsage/searchCount/webReadCount/mcpUsed/mcpTotal
  - 周绝对值若探针（T2）确认 API 返回则一并存
  - 新增 `usageService.test.ts`：mock Fetcher + HistorySink，覆盖缓存命中/过期（30s TTL）、采样策略（激活 Key refresh 采样 vs 非激活 query 采样）、fetchAndRecord 行为
  - 新字段对老数据兼容：parseJsonl 不校验新字段（保持只查 4 核心）

  **Must NOT do**:
  - 不改 fetchAndRecord 的缓存策略（30s TTL）
  - 不改采样触发逻辑（激活/非激活区分）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**: YES（Wave 2，依赖 T3）
  - **Blocks**: T10, T12, T13（渲染依赖存储的新字段）
  - **Blocked By**: T3

  **References**:
  - `src/services/usageService.ts:92-126` — fetchAndRecord
  - `src/services/usageService.ts:201-215` — toSnapshot
  - `src/api/types.ts`（T3 扩展后）— UsageSnapshot 新字段
  - `src/services/keyManager.test.ts` — mock ConfigManager 模式参考

  **Acceptance Criteria**:
  - [ ] `npm test` 通过，新增 toSnapshot/缓存用例
  - [ ] toSnapshot 对 undefined 字段条件跳过（不写入 undefined）

  **QA Scenarios**:
  ```
  Scenario: toSnapshot 条件赋值新字段
    Tool: Vitest
    Steps:
      1. mock UsageData 含 modelCallCount=100, mcpUsed=5
      2. 调用 toSnapshot
      3. 断言 snap.callCount===100, snap.mcpUsed===5
      4. mock UsageData 无这些字段，断言 snap 不含对应 key
    Expected Result: 有值则存，无值则缺 key
    Evidence: .sisyphus/evidence/task-6-tosnapshot.txt
  ```

  **Commit**: YES（group Wave 2）
  - Message: `feat(data): extend toSnapshot with 24h/mcp metrics + tests`

- [x] 7. historyStore 新字段序列读取 + 单测

  **What to do**:
  - 扩展 `src/storage/historyStore.ts` 的 `read()` 返回序列支持新字段（callCount 等）
  - 降采样逻辑（downsampleHourly）保持"每桶最后一点"，新字段随桶保留
  - 新增/扩展 `historyStore.test.ts`：老 JSONL（无新字段）读取时新字段为 undefined；新 JSONL 读取正常
  - 新图表（T12/T13）对 undefined 序列兜底（Chart.js 跳过 null）

  **Must NOT do**:
  - 不改 parseJsonl 的核心 4 字段校验
  - 不改文件路径策略（{baseDir}/history/{sanitizeKey}.jsonl）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**: YES（Wave 2，依赖 T3）
  - **Blocks**: T10, T12, T13, T14
  - **Blocked By**: T3

  **References**:
  - `src/storage/historyStore.ts:137-157` — read + 降采样
  - `src/storage/historyStore.ts:246-252` — parseJsonl 校验
  - `src/storage/historyStore.test.ts` — 现有用例，FsImpl mock 模式

  **Acceptance Criteria**:
  - [ ] `npm test` 通过，新增老/新数据兼容用例

  **QA Scenarios**:
  ```
  Scenario: 老 JSONL 读取新字段为 undefined 不报错
    Tool: Vitest
    Steps:
      1. mock FsImpl 返回老格式 JSONL（仅 ts/pct5h/used5h/total5h）
      2. 调用 read
      3. 断言返回点 callCount === undefined，无异常
    Expected Result: 平滑兼容
    Evidence: .sisyphus/evidence/task-7-history-compat.txt
  ```

  **Commit**: YES（group Wave 2）
  - Message: `feat(storage): historyStore reads new snapshot fields with backward compat`

- [x] 8. predictor 扩展（weekly/mcp 指标 + 合并预测）+ 单测

  **What to do**:
  - 修改 `src/services/predictor.ts`：`predict(key, metric)` 已支持 metric 参数，确认 weekly/mcp series 提取正确（L87-97 的 `?? 0` + filter pct>0）
  - 新增 `predictAll(key): {p5h, pWeekly?, pMcp?}` 合并方法（单次 historyStore.read + 3 次回归），供前端单次请求获取 3 指标
  - 扩展 `predictor.test.ts`：覆盖 weekly/mcp 预测、老套餐（无 weekly/mcp → insufficient）、predictAll 合并
  - 确认 slopePerHour 在 estimate 分支返回（L121/130），供 T11 消耗速率使用

  **Must NOT do**:
  - 不改回归算法（最小二乘）
  - 不改 insufficient(<6 点)/noTrend(斜率≤0) 判定阈值

  **Recommended Agent Profile**:
  - **Category**: `deep`
  - **Skills**: []

  **Parallelization**: YES（Wave 2，依赖 T3）
  - **Blocks**: T11（消耗速率 + 3 指标渲染）
  - **Blocked By**: T3

  **References**:
  - `src/services/predictor.ts:26-39` — Prediction 联合类型
  - `src/services/predictor.ts:75-131` — predict 方法
  - `src/services/predictor.test.ts` — 现有用例
  - `src/ui/webviewManager.ts:274-277` — handlePrediction（写死 '5h'，T11 改为 predictAll）

  **Acceptance Criteria**:
  - [ ] `npm test` 通过，新增 weekly/mcp/predictAll 用例

  **QA Scenarios**:
  ```
  Scenario: predictAll 老套餐返回 insufficient for weekly/mcp
    Tool: Vitest
    Steps:
      1. mock history 只有 pct5h（无 pctWeekly/pctMcp）
      2. 调用 predictAll
      3. 断言 p5h.kind==='estimate'|'insufficient'，pWeekly.kind==='insufficient'
    Expected Result: 老套餐周/MCP 预测 insufficient
    Evidence: .sisyphus/evidence/task-8-predictall.txt
  ```

  **Commit**: YES（group Wave 2）
  - Message: `feat(predictor): add predictAll for 5h/weekly/mcp combined prediction`

- [x] 9. usageService mock 测试基线（缓存/采样）

  **What to do**:
  - 新建 `src/services/usageService.test.ts`（若 T6 未完整覆盖）
  - 重点覆盖：30s 缓存命中（同 name 30s 内二次调用不触发 fetcher）、缓存过期重新 fetch、激活 Key 在 refresh 时采样、非激活 Key 在 query 时采样、fetchMulti 并发聚合
  - 锁定现有行为，为后续改动提供回归网

  **Must NOT do**:
  - 不改 usageService 源码（仅测试）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**: YES（Wave 2，依赖 T3）
  - **Blocks**: None（纯加固）
  - **Blocked By**: T3

  **References**:
  - `src/services/usageService.ts:55-126` — fetchAndRecord + 缓存
  - `src/shared/constants.ts` — CACHE_TTL_MS

  **Acceptance Criteria**:
  - [ ] `npm test` 通过，缓存/采样用例齐全

  **QA Scenarios**:
  ```
  Scenario: 30s 缓存命中
    Tool: Vitest
    Steps:
      1. mock fetcher 返回值，调 fetchAndRecord(name, key, 'refresh')
      2. 立即二次调用同 name
      3. 断言 fetcher 只被调用 1 次
    Expected Result: 缓存命中，fetcher 调用 1 次
    Evidence: .sisyphus/evidence/task-9-cache.txt
  ```

  **Commit**: YES（group Wave 2）
  - Message: `test(services): usageService cache/sampling baseline tests`

- [x] 10. 重构 dashboardRenderer 三限额独立卡片

  **What to do**:
  - 重构 `dashboardRenderer.ts` 的 `buildDashboard(data)`：5h/周/MCP 三种限额改为独立卡片，各有专属视觉语言：
    - 5h：保留环形进度条（主视觉），蓝色系配色，图标 ⚡
    - 周：横向进度条 + 剩余量数字，紫色系配色，图标 📅
    - MCP：仪表盘/数字大屏样式，橙色系配色，图标 🔧
  - 每张卡片含：限额名 + 图标 + 百分比大字 + 已用/总量 + 重置倒计时 + 专属配色
  - 老套餐（无 weeklyPercentage/mcpPercentage）对应卡片显示"该套餐无此限额"占位，不留空位错乱
  - quotaAvailable=false 时：5h 卡显示警告，周/MCP 卡正常（因 modelUsage/toolUsage 端点独立）
  - 更新 T5 的 snapshot（重构后应变化）
  - 保持毛玻璃 + 弥散背景基调，在其上做卡片化

  **Must NOT do**:
  - 不加动画/拖拽/折叠（scope creep，留后续）
  - 不改事件委托/postMessage 路由
  - 不破坏安全不变量（动态文本过 esc()）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering` — 理由：视觉设计 + HTML/CSS 实现，需要前端审美
  - **Skills**: [`frontend-design`] — 理由：卡片视觉语言设计需要 frontend-design 的反 slop 设计原则
  - **Skills Evaluated but Omitted**: `design-taste-frontend`（更偏 landing page，非数据看板）

  **Parallelization**: YES（Wave 3，依赖 T5/T6/T7）
  - **Blocks**: T11, T12, T13, T14, T15
  - **Blocked By**: T5（snapshot 基线）, T6, T7

  **References**:
  - `src/ui/dashboardRenderer.ts`（T1 产物）— 重构对象
  - `src/ui/dashboardRenderer.test.ts`（T5 产物）— snapshot 更新依据
  - `src/ui/htmlTemplateBuilder.ts:82-373` — CSS 变量（--primary 等），新配色扩展此处
  - `src/ui/htmlTemplateBuilder.ts:736-825` — 原始 buildDashboard 逻辑参考
  - `src/shared/formatters.ts:25-36` — formatTokens

  **Acceptance Criteria**:
  - [ ] 三限额卡片视觉可区分（截图证据）
  - [ ] `npm test` 通过（snapshot 已更新）
  - [ ] 老套餐卡片占位合理

  **QA Scenarios**:
  ```
  Scenario: 三限额独立卡片渲染且配色可区分
    Tool: Vitest（buildDashboard 输出断言）+ 截图
    Steps:
      1. 构造新套餐 UsageData（含 5h+周+MCP）
      2. buildDashboard(data)
      3. 断言输出含三张卡片 class（如 .quota-card-5h/.quota-card-weekly/.quota-card-mcp）
      4. 断言各自配色变量引用不同（blue/purple/orange）
    Expected Result: 三卡片独立，配色区分
    Evidence: .sisyphus/evidence/task-10-cards.txt + 截图

  Scenario: 老套餐卡片占位
    Tool: Vitest
    Steps:
      1. 构造老套餐 UsageData（仅 5h）
      2. buildDashboard(data)
      3. 断言周/MCP 卡显示占位文案"该套餐无此限额"
    Expected Result: 占位文案出现，无空位错乱
    Evidence: .sisyphus/evidence/task-10-oldplan.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): three-quota independent dashboard cards with distinct visual language`

- [x] 11. 消耗速率显示 + 预测3指标渲染

  **What to do**:
  - 在 5h/周/MCP 卡片（或预测区块）增加消耗速率显示：
    - estimate 分支：显示 `+X%/h`（来自 prediction.slopePerHour）
    - insufficient 分支：显示"数据不足"
    - noTrend 分支：显示"消耗平稳"
  - 修改 `webviewManager.ts:274-277` handlePrediction：改为调用 `predictor.predictAll(key)`（T8 产物），返回 3 指标，通过新消息 `prediction3Result` 推送
  - 前端接收 prediction3Result，分别填充三张卡片的预测/速率区域
  - 基于 basedOnPoints 标注样本量（estimate 分支）

  **Must NOT do**:
  - 不改回归算法
  - 不并发 3 次 historyStore.read（用 predictAll 合并）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: [`frontend-design`]

  **Parallelization**: YES（Wave 3，依赖 T8/T10）
  - **Blocks**: T15
  - **Blocked By**: T8, T10

  **References**:
  - `src/services/predictor.ts` — Prediction 联合 + slopePerHour
  - `src/ui/webviewManager.ts:274-277` — handlePrediction 改造点
  - `src/ui/dashboardRenderer.ts`（T10 产物）— 卡片速率区域

  **Acceptance Criteria**:
  - [ ] 三分支降级文案正确显示
  - [ ] `npm run compile` 0 error

  **QA Scenarios**:
  ```
  Scenario: 消耗速率三分支降级
    Tool: Vitest
    Steps:
      1. 构造 estimate Prediction（slopePerHour=2.3）→ 断言渲染 "+2.3%/h"
      2. 构造 insufficient → 断言"数据不足"
      3. 构造 noTrend → 断言"消耗平稳"
    Expected Result: 三分支文案正确
    Evidence: .sisyphus/evidence/task-11-rate.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): consumption rate display + 3-metric prediction rendering`

- [x] 12. 趋势图扩展（绝对值 + 24h指标）

  **What to do**:
  - 扩展趋势折线图（htmlTemplateBuilder.ts:908-918 附近）：在现有 5h/周/MCP 百分比三线基础上，增加：
    - 绝对用量线：used5h/total5h（已存储未画，T7 已支持读取）
    - 24h 指标趋势：callCount/tokensUsage/searchCount/webReadCount（T6 已存）
  - 可用 tab 切换或子图区分"百分比趋势"与"绝对值/24h 趋势"，避免单图过密
  - 新图表渲染入口必须先 `destroyCharts(name)` 再 `new Chart`
  - 对 undefined 序列（老数据）兜底（Chart.js spanGaps 或跳过）

  **Must NOT do**:
  - 不做每模型拆分/自定义区间（scope creep）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: [`frontend-design`]

  **Parallelization**: YES（Wave 3，依赖 T6/T7/T10）
  - **Blocks**: T15
  - **Blocked By**: T6, T7, T10

  **References**:
  - `src/ui/htmlTemplateBuilder.ts:908-918` — 现有趋势图
  - `src/ui/htmlTemplateBuilder.ts:441-445` — chartRegistry 注册/销毁
  - `src/storage/historyStore.ts`（T7）— 新字段读取

  **Acceptance Criteria**:
  - [ ] 趋势图含新线，老数据无异常
  - [ ] 新图表 destroyCharts 正确

  **QA Scenarios**:
  ```
  Scenario: 绝对值趋势线渲染 + 老数据兜底
    Tool: Vitest + 截图
    Steps:
      1. 构造历史点（含 used5h/total5h）
      2. 渲染趋势图
      3. 断言图表含绝对值线
      4. 构造老数据（无 used5h）→ 断言不报错，线缺失或跳过
    Expected Result: 新线渲染，老数据兼容
    Evidence: .sisyphus/evidence/task-12-trend.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): trend chart with absolute usage + 24h metrics`

- [x] 13. MCP/周绝对值趋势 + usageDetails 明细

  **What to do**:
  - MCP/周绝对值趋势：基于 T6 存储的 mcpUsed/mcpTotal 和探针（T2）确认的周绝对值字段，渲染独立趋势线
  - 若 T2 探针结论"周绝对值 API 不返回" → 周绝对值趋势跳过，仅 MCP 绝对值
  - usageDetails 明细：若 T2 探针结论"返回" → 在对应限额卡片下展示配额维度模型消耗明细（小表格/条形）；若"不返回" → 显示"暂不支持"占位
  - 新图表渲染入口先 destroyCharts

  **Must NOT do**:
  - usageDetails 不返回时不用 modelUsageList 反推

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: [`frontend-design`]

  **Parallelization**: YES（Wave 3，依赖 T2/T6/T7/T10）
  - **Blocks**: T15
  - **Blocked By**: T2（探针结论）, T6, T7, T10

  **References**:
  - `.sisyphus/evidence/task-2-api-probe.md`（T2 产物）— usageDetails/周绝对值结论
  - `src/api/client.ts:287-290` — mcpTotal TODO
  - `src/ui/dashboardRenderer.ts`（T10）— 卡片扩展点

  **Acceptance Criteria**:
  - [ ] MCP 绝对值趋势渲染
  - [ ] usageDetails 按探针结论展示或占位

  **QA Scenarios**:
  ```
  Scenario: usageDetails 探针结论驱动的降级
    Tool: Bash + Vitest
    Steps:
      1. 读 task-2-api-probe.md 结论
      2. 若"不返回" → 断言 buildDashboard 含"暂不支持"占位
      3. 若"返回" → 断言含明细表格
    Expected Result: 按结论正确分支
    Evidence: .sisyphus/evidence/task-13-usagedetails.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): mcp/weekly absolute trends + usageDetails breakdown`

- [x] 14. 多 Key 横向对比视图

  **What to do**:
  - 新增 Webview 视图模块：横向并排卡片，展示所有已配置 Key 的固定指标（5h%/周%/MCP%/状态色）
  - 数据源（MVP）：只读各 Key 已有历史 JSONL（通过 historyStore.read 每个 Key 最新点），无额外 API 请求（避免 429）
  - 新增消息 command `requestMultiKeyCompare`（T3 已定义）+ webviewManager handler：遍历 configManager.getApiKeys()，对每个 name 调 historyStore.read(name, '24h') 取最新点，组装 series 返回
  - 非激活 Key 历史稀疏 → 空线渲染 + 图例标注"无历史"
  - 无排序/筛选（MVP）

  **Must NOT do**:
  - 不并发实时查询所有 Key（429 风险）
  - 不做排序/筛选/导出

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: [`frontend-design`]

  **Parallelization**: YES（Wave 3，依赖 T7/T10）
  - **Blocks**: T15
  - **Blocked By**: T7, T10

  **References**:
  - `src/ui/webviewManager.ts`（T3 扩展）— requestMultiKeyCompare handler
  - `src/storage/historyStore.ts`（T7）— read 每 Key
  - `src/config/configManager.ts` — getApiKeys
  - `src/ui/htmlTemplateBuilder.ts:670-718` — renderKeyList 分组模式参考

  **Acceptance Criteria**:
  - [ ] 多 Key 对比视图渲染所有已配置 Key
  - [ ] 无历史 Key 标注"无历史"

  **QA Scenarios**:
  ```
  Scenario: 多 Key 对比含无历史 Key
    Tool: Vitest + 截图
    Steps:
      1. mock 3 个 Key（A 有历史/B 无历史/C 有历史）
      2. 触发 requestMultiKeyCompare
      3. 断言 A/C 显示数值，B 显示"无历史"
    Expected Result: 混合状态正确渲染
    Evidence: .sisyphus/evidence/task-14-multikey.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): multi-key horizontal comparison view (MVP)`

- [x] 15. 集成验证 + 倒计时强化卡片 + 消息路由全连通

  **What to do**:
  - 配额倒计时强化：在 dashboardRenderer 新增独立倒计时卡片，聚合 5h/周/MCP 三个 nextResetTime，临近重置（如 < 30min）高亮提醒
  - 消息路由全连通：确认所有新 command（requestMultiKeyCompare、prediction3Result、扩展的 requestHistory）在 webviewManager 有对应 handler 且前端有对应渲染
  - 确认所有新增图表渲染入口均先 destroyCharts
  - 端到端集成验证：`npm run compile && npm run lint && npm test && npm run test:integration` 全过
  - 安全不变量最终 grep 验证：`onclick=` 在 src/ui 为 0；新增消息类型无明文 key
  - data-layout-version 升级（本任务若改了 buildDashboard 结构则 bump 版本号，确保 renderKeyList 丢弃旧快照）

  **Must NOT do**:
  - 不引入新功能（本任务仅集成 + 验证）
  - 不改 API 端点

  **Recommended Agent Profile**:
  - **Category**: `deep` — 理由：集成验证需跨模块理解 + 全量测试通过
  - **Skills**: []

  **Parallelization**: NO（Wave 4 唯一任务，依赖 Wave 3 全部）
  - **Blocks**: F1-F4
  - **Blocked By**: T10, T11, T12, T13, T14

  **References**:
  - 所有 Wave 1-3 产物
  - `src/ui/webviewManager.ts:37-60` — 消息类型，确认全连通
  - `src/ui/htmlTemplateBuilder.ts` — data-layout-version 版本号

  **Acceptance Criteria**:
  - [ ] `npm run compile` 0 error
  - [ ] `npm run lint` 0 error
  - [ ] `npm test` 全过（≥ 基线）
  - [ ] `npm run test:integration` 4 命令注册不变
  - [ ] grep onclick= 为 0

  **QA Scenarios**:
  ```
  Scenario: 全量集成验证通过
    Tool: Bash
    Steps:
      1. npm run compile
      2. npm run lint
      3. npm test
      4. npm run test:integration
      5. Select-String onclick= src/ui → Count=0
    Expected Result: 全部 PASS
    Evidence: .sisyphus/evidence/task-15-integration.txt

  Scenario: 倒计时临近高亮
    Tool: Vitest
    Steps:
      1. 构造 nextResetTime 距当前 20 分钟
      2. buildDashboard
      3. 断言倒计时卡片含高亮 class
    Expected Result: 临近重置高亮
    Evidence: .sisyphus/evidence/task-15-countdown.txt
  ```

  **Commit**: YES
  - Message: `feat(ui): countdown强化 card + full message routing integration`
  - Pre-commit: `npm run compile && npm run lint && npm test`

---

## Final Verification Wave (MANDATORY — after ALL implementation tasks)

> 4 review agents run in PARALLEL. ALL must APPROVE. Present consolidated results to user and get explicit "okay" before completing.
> Do NOT auto-proceed after verification. Wait for user's explicit approval.

- [x] F1. **Plan Compliance Audit** — `oracle`
  Read the plan end-to-end. For each "Must Have": verify implementation exists (read file, run command). For each "Must NOT Have": search codebase for forbidden patterns — reject with file:line if found. Check evidence files exist in .sisyphus/evidence/. Compare deliverables against plan.
  特别检查安全不变量：`grep -r "onclick=" src/ui/` 必须为 0；新增消息类型 TS 定义无明文 key 字段；sendKeyList 载荷仍只含 SafeKeyItem 字段。
  Output: `Must Have [N/N] | Must NOT Have [N/N] | Tasks [N/N] | VERDICT: APPROVE/REJECT`

- [x] F2. **Code Quality Review** — `unspecified-high`
  Run `npm run compile` + `npm run lint` + `npm test`. Review all changed files for: `as any`/`@ts-ignore`, empty catches, console.log in prod, commented-out code, unused imports. Check AI slop: excessive comments, over-abstraction, generic names. 特别检查每个新增 Chart 渲染入口是否先调 destroyCharts。
  Output: `Build [PASS/FAIL] | Lint [PASS/FAIL] | Tests [N pass/N fail] | Files [N clean/N issues] | VERDICT`

- [x] F3. **Real Manual QA** — `unspecified-high`
  Start from clean state. Execute EVERY QA scenario from EVERY task. 重点验证：三限额卡片视觉可区分（截图）；7 项新增数据均有渲染；切换/增删 Key 后布局不错乱（data-layout-version 生效）；老套餐（无 weekly/mcp）卡片渲染合理。Save to `.sisyphus/evidence/final-qa/`.
  Output: `Scenarios [N/N pass] | Integration [N/N] | Edge Cases [N tested] | VERDICT`

- [x] F4. **Scope Fidelity Check** — `deep`
  For each task: read "What to do", read actual diff (git log/diff). Verify 1:1. Check "Must NOT do" compliance. Detect cross-task contamination. 特别检查：AlertManager 是否被误改；事件委托路由是否被动；API 端点 URL/认证头是否被改。
  Output: `Tasks [N/N compliant] | Contamination [CLEAN/N issues] | Unaccounted [CLEAN/N files] | VERDICT`

---

## Commit Strategy

- **Wave 1 后**: `refactor(ui): extract buildDashboard to testable module + add layout versioning` — src/ui/dashboardRenderer.ts, src/ui/htmlTemplateBuilder.ts
- **Wave 2 后**: `test(ui): snapshot baseline + feat(data): extend snapshot/history/predictor` — src/ui/dashboardRenderer.test.ts, src/services/usageService.ts, src/storage/historyStore.ts, src/services/predictor.ts, src/api/types.ts
- **Wave 3 后**: `feat(ui): three-quota independent dashboard cards + trend lines + multi-key compare` — src/ui/dashboardRenderer.ts, src/ui/htmlTemplateBuilder.ts, src/ui/webviewManager.ts
- **Wave 4 后**: `feat(ui): countdown强化 + usageDetails明细 + integration` — src/ui/*
- Pre-commit: `npm run compile && npm run lint && npm test`

---

## Success Criteria

### Verification Commands
```bash
npm run compile           # Expected: 0 error
npm run lint              # Expected: 0 error
npm test                  # Expected: pass ≥ 63 + 新增
npm run test:integration  # Expected: 4 命令注册 smoke 不变
```

### 安全不变量机器验证（PowerShell）
```powershell
# 内联 onclick 必须为 0
Select-String -Path "src\ui\htmlTemplateBuilder.ts" -Pattern "onclick=" | Measure-Object  # Expected Count=0
```

### Final Checklist
- [ ] buildDashboard 已提取为 dashboardRenderer.ts 可测模块
- [ ] snapshot 测试基线已建立（mock Chart.js）
- [ ] data-layout-version 机制已生效
- [ ] 三限额独立卡片视觉可区分（截图证据）
- [ ] 7 项新增数据/功能全部落地（渲染证据）
- [ ] statusBar 显示 MCP 独立 tag
- [ ] 所有安全不变量保持（grep 验证）
- [ ] UsageSnapshot 新字段全部可选 + 老数据兼容
- [ ] 所有新增图表渲染入口先 destroyCharts
- [ ] npm run compile / lint / test / test:integration 全过
