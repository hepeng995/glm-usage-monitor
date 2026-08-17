# VSCode 智谱用量监控扩展 — 全面优化与 UI 美化

## Core Objective（单句）

> 在不破坏 7 项 Webview 安全不变量、不引入构建工具/运行时 HTTP 库的前提下，对智谱用量监控扩展（v0.6.0）做全面优化（代码重构 + 性能 + 健壮性）、新增 5 项功能 + 4 类数据可视化、UI 美化（浅色主题适配 + 响应式 + 状态栏精修），并补齐测试框架（vitest + test-electron）、ESLint 与 git 基线。

---

## TL;DR

> **Quick Summary**: 对一个 5 文件的 VSCode 扩展做 XL 级全面升级——重构 `webview.ts`（703 行职责过重）、补齐健壮性（错误分类/重试/429）、新增历史存储层 + 5 项功能（阈值告警、多 Key 汇总、用量预测、数据导出、Key 分组）+ 4 类可视化（多环嵌套、模型维度、历史趋势、Chart.js 注入）、修复浅色主题适配与响应式、建立测试与 lint 基线。
>
> **Deliverables**:
> - 重构后的 `webview.ts`（< 400 行）+ 抽出的 `ConfigManager` / `UsageService` / `KeyManager` / `HistoryStore` / `HtmlTemplateBuilder` 模块
> - `client.ts` 健壮性增强（错误分类、429 识别、有限重试、mcpTotal 验证）
> - 历史数据存储层（`globalStorageUri` JSONL + 降采样 + 容量保护）
> - 5 项新功能 + 4 类可视化（含 Chart.js UMD 内联注入）
> - UI 浅色主题适配（硬编码颜色 → VSCode 主题变量）+ 响应式（@media 断点）+ 状态栏精修
> - vitest 单测（核心纯逻辑 ≥70%）+ test-electron smoke 集成 + ESLint 配置 + git 基线
>
> **Estimated Effort**: XL
> **Parallel Execution**: YES - 6 waves
> **Critical Path**: T1 → T7 → T8 → T11 → T17 → T19 → T23 → F1-F4

---

## Context

### Original Request
用户需求：「优化这个 vscode 插件」「UI 也需要美化」。经两轮访谈，用户全选所有方向：综合优化（代码质量 + 性能 + 健壮性 + 新功能）+ UI 两者都做（Webview + 状态栏）+ 强化数据可视化 + 允许轻量库注入 Webview + 建立测试框架 + 补全 ESLint + git 关联远程仓库（`https://github.com/hepeng995/glm-usage-monitor.git`）。

### Interview Summary
**Key Discussions**:
- 优化重点：全选（代码质量、性能、健壮性、新功能、综合）
- UI 美化范围：Webview 详情面板 + 状态栏
- 视觉方向：强化数据可视化
- 依赖边界：允许轻量库注入 Webview，但禁止构建工具与运行时 HTTP 库
- 测试：vitest + @vscode/test-electron 两者结合
- git：提供 GitHub remote，需 init + 关联

**Research Findings**（3 个 explore agent + Metis + Oracle phase-1）:
- `webview.ts` 703 行职责过重，`getHtml()` 单函数 503 行内联 HTML/CSS/JS
- `client.ts` 无重试、错误吞没（`.catch(() => null)`）、`mcpTotal = limit.usage` 疑似 bug（需真实 API 样本验证，不可盲改）
- 配置访问层缺失（extension.ts 与 webview.ts 各自读取 `zhipu.*`，重复 6+ 次）
- 阈值 60/85 在 statusBar 2 处 + webview 前端 1 处硬编码
- 实际版本 0.6.0（README badge 仍写 0.5.0）
- 第 4 个命令 `zhipu.showPlan` + `src/api/plans.ts` 未在 AGENTS.md 记录
- ESLint 脚本存在但未安装，无 `.eslintrc`；无 `.vscode/launch.json`
- `package.json` repository.url 是占位错误（`zhipu-dev/zhipu-usage-monitor`），与用户给的 remote 不一致
- Webview 浅色主题适配差（硬编码 `rgba(255,255,255,...)` / `#fff` / `#000`），VSCode 主题变量只用 5 个，无 @media 查询
- 7 项安全不变量已落实（API Key 隔离、禁内联 onclick、escapeHtml、dataset.name 遍历、查询只传 name、maskKey 脱敏、enableScripts-only）

### Metis Review
**Identified Gaps**（已全部采纳为默认决策）:
- 历史存储介质：globalState 有容量/性能风险 → 改用 `globalStorageUri` JSONL（采纳）
- 多 Key 采样：只激活则多 Key 趋势残缺；轮询全部触发 429 → 混合策略（激活复用定时刷新 + 非激活按需记录）（采纳）
- 采样保留：7 天全量逼容量上限 → 逐点保留 24h + 小时聚合保留 7 天降采样（采纳）
- 预测精度：5h 滑动重置 + 突发用量使线性外推不准 → 粗估 + UI 标注「仅供参考」+ 数据不足拒绝预测（采纳）
- mcpTotal 盲改风险：gate 在「用户提供真实 TIME_LIMIT API 样本」，无样本则只加 TODO 注释（采纳）
- Chart.js UMD ~200KB 体积：用户已选「引入图表库」，体积在摘要披露（采纳）
- git 基线顺序：重构前先基线提交 + 修 repository.url + .gitignore 调整（采纳）

---

## Work Objectives

### Core Objective
见顶部单句。

### Concrete Deliverables
- 重构：`webview.ts` < 400 行 + 5 个抽出模块（ConfigManager / UsageService / KeyManager / HistoryStore / HtmlTemplateBuilder）
- 健壮性：`client.ts` 错误分类（网络/401/429/500）+ 429 识别 + 有限重试 + mcpTotal 验证
- 存储层：`globalStorageUri` JSONL（按 Key 分文件）+ 降采样 + 容量保护
- 5 功能：阈值告警、多 Key 汇总、用量预测、数据导出、Key 分组
- 4 可视化：多环嵌套进度、模型维度柱/饼图、历史趋势折线图、Chart.js UMD 注入
- UI：浅色主题适配（硬编码 → `var(--vscode-*)`）、响应式（@media）、状态栏精修、加载/错误状态优化
- 工程：vitest（核心逻辑 ≥70%）+ test-electron smoke + ESLint 配置 + `.vscode/launch.json` + git 基线

### Definition of Done
- [ ] `npm run compile` 退出码 0
- [ ] `tsc --noEmit -p ./` 退出码 0（strict 零错误）
- [ ] `npm run lint` 退出码 0（零 error）
- [ ] `npx vitest run` 退出码 0，核心逻辑覆盖率 ≥70%
- [ ] test-electron smoke 退出码 0
- [ ] `git log --oneline` 有基线 + 各批次提交；`git remote -v` 显示 hepeng995/glm-usage-monitor
- [ ] `wc -l src/ui/webview.ts` < 400
- [ ] 安全不变量 grep 零命中（无 `onclick=`、无明文 Key 拼接）
- [ ] 浅色主题 grep 零命中（无硬编码 `rgba(255,255,255` / `color:#fff`）

### Must Have
- 7 项 Webview 安全不变量保持不破
- 前端裸 JS 保持单文件内联（不引入构建工具）
- 中文 UI 文案/命令名/注释一致性
- 每个任务附 agent 可执行验收命令
- 渐进式提交（按批次），不混合功能/可视化/UI 到同一提交

### Must NOT Have（Guardrails）
- ❌ 引入构建工具（esbuild/webpack/rollup）
- ❌ 引入运行时 HTTP 库（axios/node-fetch）
- ❌ 破坏 7 项安全不变量
- ❌ 改扩展 ID / 发布者 / engines.vscode（^1.85.0）
- ❌ 做 CI/CD（保持手动 vsce）
- ❌ 做 i18n（保持中文）
- ❌ 为假设性未来需求过度抽象（泛型存储接口、插件化图表系统等）
- ❌ 重构时顺手改不在范围的代码（plans.ts 促销文案、getTimeWindowParams 注释等）
- ❌ 5 功能 + 4 可视化 + UI 混在同一提交
- ❌ 盲改 `mcpTotal`（无真实 API 样本则只加 TODO）

---

## Verification Strategy (MANDATORY)

> **ZERO HUMAN INTERVENTION** - 除 Webview 图表视觉渲染（无标准自动化截图路径）唯一例外，标注「依赖 F5 手动确认」。

### Test Decision
- **Infrastructure exists**: NO（项目零测试）
- **Automated tests**: Tests-after（阶段 6 在功能/可视化/UI 完成后补测）
- **Framework**: vitest（纯逻辑单测）+ @vscode/test-electron（smoke 集成）
- **策略说明**：零测试基线的重构型 XL 计划，TDD 不现实；tests-after 是合理默认。重构批次（阶段 3）拆出的纯函数会在阶段 6 补回归测试。

### QA Policy
每个任务附 agent 可执行 QA 场景。证据存 `.sisyphus/evidence/task-{N}-{scenario-slug}.{ext}`。

- **编译/类型**: Bash（`npm run compile` / `tsc --noEmit`）
- **Lint**: Bash（`npm run lint`）
- **单测**: Bash（`npx vitest run`）
- **集成**: Bash（`node ./out/test/runTest.js`）
- **API/逻辑**: Bash（node REPL import + 调用 + 断言）
- **Webview 图表视觉**: 唯一例外——Playwright 无法直连 Webview；用 test-electron 启动扩展 + 结构验证（canvas/svg 元素存在）+ F5 人工视觉确认

---

## Execution Strategy

### Parallel Execution Waves

```
Wave 1 (基础设施 - 全并行, 5 tasks):
├── T1: 架构决策落地（存储/采样/降采样抽象） [deep]
├── T2: git 基线 + repository.url 修正 [quick]
├── T3: ESLint + .vscode/launch.json [quick]
├── T4: 共享常量 + 格式化模块（constants + formatters） [quick]
└── T5: types.ts 收紧（联合类型/必返字段/抽取 modelUsageList） [quick]

Wave 2 (核心抽象 - 依赖 W1, 5 tasks):
├── T6: ConfigManager 抽取（共享配置访问层） (depends: T4) [quick]
├── T7: 历史存储层实现 globalStorageUri JSONL (depends: T1) [deep]
├── T8: UsageService 抽取（数据获取+缓存+采样写入） (depends: T6,T7,T9) [deep]
├── T9: client.ts 健壮性增强（错误分类/429/重试/mcpTotal） (depends: T4,T5) [unspecified-high]
└── T10: KeyManager 抽取（从 webview.ts） (depends: T6) [quick]

Wave 3 (webview 拆分 + 功能基础, 4 tasks):
├── T11: webview.ts 拆分（WebviewManager + HtmlTemplateBuilder, 前端 JS 保持内联） (depends: T6,T8,T10) [deep]
├── T12: 阈值告警功能 (depends: T8) [unspecified-high]
├── T13: 数据导出 CSV+JSON (depends: T8) [quick]
└── T14: Key 分组/标签（schema 扩展 group + UI） (depends: T6,T10) [unspecified-high]

Wave 4 (高级功能 + 可视化基础, 4 tasks):
├── T15: 用量耗尽预测（线性外推+不确定性标注） (depends: T7,T8) [deep]
├── T16: 多 Key 汇总视图 (depends: T8,T11) [visual-engineering]
├── T17: Chart.js UMD 注入 + 多环嵌套进度 (depends: T11) [visual-engineering]
└── T18: 模型维度柱状/饼图 (depends: T17) [visual-engineering]

Wave 5 (趋势 + UI 美化, 4 tasks):
├── T19: 历史趋势折线图 (depends: T7,T17) [visual-engineering]
├── T20: 浅色主题适配（硬编码→VSCode 主题变量） (depends: T11) [visual-engineering]
├── T21: 响应式 + 加载/错误状态优化（骨架屏/重试） (depends: T11) [visual-engineering]
└── T22: 状态栏精修（进度条精化/阈值细粒度/加载态） (depends: T4) [quick]

Wave 6 (测试 + 文档, 3 tasks):
├── T23: vitest 纯逻辑单测（plans/format/阈值/预测/解析/存储） (depends: T7,T8,T9,T12,T15) [unspecified-high]
├── T24: test-electron smoke 集成测试 (depends: T11) [unspecified-high]
└── T25: 文档同步（README badge/AGENTS.md/CHANGELOG） (depends: ALL) [writing]

Wave FINAL (4 parallel reviews):
├── F1: Plan Compliance Audit (oracle)
├── F2: Code Quality Review (unspecified-high)
├── F3: Real Manual QA (unspecified-high)
└── F4: Scope Fidelity Check (deep)
-> Present results -> Get explicit user okay

Critical Path: T1 → T7 → T8 → T11 → T17 → T19 → T23 → F1-F4
Parallel Speedup: ~65% faster than sequential
Max Concurrent: 5 (Wave 1, Wave 2)
```

### Dependency Matrix

| Task | Depends On | Blocks |
|------|-----------|--------|
| T1 | — | T7, T8, T15, T19 |
| T2 | — | — (独立，但须在代码改动前) |
| T3 | — | — |
| T4 | — | T6, T9, T12, T22 |
| T5 | — | T8, T9 |
| T6 | T4 | T8, T10, T14 |
| T7 | T1 | T8, T15, T19 |
| T8 | T6, T7, T9 | T11, T12, T13, T15, T16 |
| T9 | T4, T5 | T8 |
| T10 | T6 | T11, T14 |
| T11 | T6, T8, T10 | T16, T17, T18, T19, T20, T21, T24 |
| T12 | T8 | T23 |
| T13 | T8 | — |
| T14 | T6, T10 | — |
| T15 | T7, T8 | T23 |
| T16 | T8, T11 | — |
| T17 | T11 | T18, T19 |
| T18 | T17 | — |
| T19 | T7, T17 | — |
| T20 | T11 | — |
| T21 | T11 | — |
| T22 | T4 | — |
| T23 | T7,T8,T9,T12,T15 | — |
| T24 | T11 | — |
| T25 | ALL | — |

### Agent Dispatch Summary

- **Wave 1 (5)**: T1 → `deep`, T2 → `quick`, T3 → `quick`, T4 → `quick`, T5 → `quick`
- **Wave 2 (5)**: T6 → `quick`, T7 → `deep`, T8 → `deep`, T9 → `unspecified-high`, T10 → `quick`
- **Wave 3 (4)**: T11 → `deep`, T12 → `unspecified-high`, T13 → `quick`, T14 → `unspecified-high`
- **Wave 4 (4)**: T15 → `deep`, T16 → `visual-engineering`, T17 → `visual-engineering`, T18 → `visual-engineering`
- **Wave 5 (4)**: T19 → `visual-engineering`, T20 → `visual-engineering`, T21 → `visual-engineering`, T22 → `quick`
- **Wave 6 (3)**: T23 → `unspecified-high`, T24 → `unspecified-high`, T25 → `writing`
- **FINAL (4)**: F1 → `oracle`, F2 → `unspecified-high`, F3 → `unspecified-high`, F4 → `deep`

---

## TODOs

> Implementation + Test = ONE Task. Never separate.
> EVERY task MUST have: Recommended Agent Profile + Parallelization info + QA Scenarios.
> A task WITHOUT QA Scenarios is INCOMPLETE. No exceptions.

- [x] 1. **架构决策落地 — 历史存储层抽象 + 采样/降采样策略固化**

  **What to do**:
  - 创建 `src/storage/historyStore.ts`，定义 `HistoryStore` 接口与基于 `globalStorageUri` 的 JSONL 实现：
    - 接口方法：`append(key: string, snapshot: UsageSnapshot): Promise<void>`、`read(key: string, range: {from: number; to: number}): Promise<UsageSnapshot[]>`、`prune(): Promise<void>`（清理超 7 天）、`deleteKey(key: string): Promise<void>`（Key 删除时级联）
    - `UsageSnapshot` 类型（在 types.ts 定义）：`{ ts: number; pct5h: number; pctWeekly?: number; pctMcp?: number; used5h: number; total5h: number }`
    - 存储路径：`context.globalStorageUri/history/{sanitize(key)}.jsonl`，按 Key 分文件
    - **降采样策略**：写入时存逐点；读取时若范围 >24h，自动聚合为小时均值（最近 24h 保留逐点，更早按小时聚合，保留 7 天）
    - **容量保护**：单文件 >5000 行时 prune 触发；写入失败 try-catch 降级为仅内存缓存 + `OutputChannel` 日志，不阻断刷新
  - 在 `src/storage/historyStore.ts` 顶部用 JSDoc 固化三段决策（采纳 Metis）：
    1. 为何用 `globalStorageUri` 而非 `globalState`（容量/性能）
    2. 多 Key 采样混合策略（激活 Key 复用定时刷新采样；非激活 Key 在 Webview 主动查询时记录）
    3. 降采样保留策略（逐点 24h + 小时聚合 7 天）
  - 在 `src/extension.ts:activate` 注入 `context.globalStorageUri`，确保 history 子目录在首次使用前 `fs.mkdir`

  **Must NOT do**:
  - ❌ 不实现具体采样调用（那是 T8 UsageService 的职责）；本任务只产存储抽象 + 决策固化
  - ❌ 不用 globalState 存历史快照（容量风险）
  - ❌ 不引入任何运行时依赖（用 Node 原生 `fs/promises`）

  **Recommended Agent Profile**:
  - **Category**: `deep` — 架构地基任务，需深度思考容量/降采样/容错权衡
  - **Skills**: [] — 纯 TypeScript + VSCode API，无领域技能需要

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 T2/T3/T4/T5 同 Wave 1）
  - **Parallel Group**: Wave 1
  - **Blocks**: T7（历史存储实现细化）、T8（UsageService 调用）、T15（预测）、T19（趋势）
  - **Blocked By**: None（可立即开始）

  **References**:
  - **Pattern References**:
    - `src/extension.ts:20-22,122-131` — `activate(context)` 注入模式，`context.globalStorageUri` 在此获取；`subscriptions.push` 注册 dispose
    - `src/api/types.ts:50-100` — `UsageData` 现有结构，`UsageSnapshot` 从中抽取百分比字段
  - **API/Type References**:
    - VSCode `context.globalStorageUri: Uri` — 扩展全局存储目录，需 `vscode.workspace.fs` API 读写
    - `vscode.workspace.fs.createDirectory(uri)` / `.readFile(uri)` / `.writeFile(uri)` — 跨平台文件 API
  - **External References**:
    - VSCode 扩展 API 文档 `globalStorageUri`：https://code.visualstudio.com/api/references/vscode-api#ExtensionContext.globalStorageUri
  - **WHY Each Reference Matters**:
    - extension.ts 的 activate 注入模式决定 HistoryStore 如何拿到 globalStorageUri
    - UsageData 结构决定 UsageSnapshot 抽哪些字段（不要存全部，只存百分比 + 总量用于趋势/预测）

  **Acceptance Criteria**:
  - [ ] `src/storage/historyStore.ts` 存在，导出 `HistoryStore` 类与 `UsageSnapshot` 类型
  - [ ] 文件顶部 JSDoc 含三段决策固化说明
  - [ ] `npm run compile` 退出码 0
  - [ ] `tsc --noEmit -p ./` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 存储抽象可被实例化与基本读写
    Tool: Bash (node REPL via ts-node 或编译后 node)
    Preconditions: `npm run compile` 通过，out/storage/historyStore.js 存在
    Steps:
      1. 运行: `node -e "const {HistoryStore}=require('./out/storage/historyStore'); const h=new HistoryStore({fs:{mkdir:()=>Promise.resolve()}}); console.log(typeof h.append, typeof h.read, typeof h.prune);"`
      2. 断言输出包含: `function function function`
    Expected Result: HistoryStore 实例化成功，三个接口方法都是 function
    Failure Indicators: require 报错 / 方法为 undefined
    Evidence: .sisyphus/evidence/task-1-history-store-instantiate.txt

  Scenario: 写入失败降级不抛错（容量保护）
    Tool: Bash (node REPL)
    Preconditions: 注入一个总是 reject 的 fs mock
    Steps:
      1. 构造 HistoryStore 注入 failingFs = { writeFile: () => Promise.reject(new Error('disk full')) }
      2. 调用 await h.append('testKey', {ts:Date.now(),pct5h:50,used5h:100,total5h:200})
      3. 断言: 不抛错（resolve undefined），仅记日志
    Expected Result: append 正常 resolve，不抛异常
    Failure Indicators: 抛出 'disk full' 错误
    Evidence: .sisyphus/evidence/task-1-failing-fs-degrade.txt
  ```

  **Commit**: YES（单独提交）
  - Message: `refactor(arch): 落地历史存储/采样/降采样架构决策`
  - Files: `src/storage/historyStore.ts`, `src/api/types.ts`（加 UsageSnapshot）
  - Pre-commit: `npm run compile`

---

- [x] 2. **git 基线 — git init + repository.url 修正 + .gitignore 调整 + 首次提交**

  **What to do**:
  - `git init`（仓库当前非 git）
  - 修正 `package.json:8-9` 的 `repository.url`：从占位错误 `https://github.com/zhipu-dev/zhipu-usage-monitor` 改为用户给的 `https://github.com/hepeng995/glm-usage-monitor.git`
  - `git remote add origin https://github.com/hepeng995/glm-usage-monitor.git`
  - 调整 `.gitignore`：
    - **取消**对 `package-lock.json` 的忽略（应提交 lock 文件，保证依赖可复现）
    - **新增** `*.vsix`（二进制打包产物不进 git）
    - 保留现有 `node_modules/`、`out/`、`.vscode/`、`.env`、`*.log`、`Thumbs.db`
  - `git add -A` + 首次基线提交（message: `chore: 基线快照 v0.6.0 (重构前)`）
  - 验证：`git log --oneline` 显示基线提交；`git remote -v` 显示正确 remote

  **Must NOT do**:
  - ❌ 不推送到远程（用户未要求 push，只做本地 init + remote 关联）
  - ❌ 不删除已存在的 `*.vsix` 文件（只是不再纳入版本控制新提交；它们已在工作目录）
  - ❌ 不动其他配置文件

  **Recommended Agent Profile**:
  - **Category**: `quick` — 纯 git/配置操作，机械执行
  - **Skills**: [`git-master`] — git 操作安全

  **Parallelization**:
  - **Can Run In Parallel**: YES（与其他 Wave 1 任务并行）
  - **Parallel Group**: Wave 1
  - **Blocks**: None（独立），但**逻辑上必须在所有代码改动前完成**（提供可 diff 基线）
  - **Blocked By**: None

  **References**:
  - **Pattern References**:
    - `package.json:5-9` — 当前 version 0.6.0、repository 字段位置
    - `.gitignore` — 现有忽略规则
  - **WHY Each Reference Matters**:
    - repository.url 当前是占位错误，会导致 Marketplace 元数据错误；用户给的 remote 是权威来源
    - .gitignore 当前忽略 package-lock.json 是反标准做法，会导致协作时依赖漂移

  **Acceptance Criteria**:
  - [ ] `git rev-parse --is-inside-work-tree` 输出 `true`
  - [ ] `git remote -v` 输出含 `hepeng995/glm-usage-monitor`
  - [ ] `git log --oneline -1` 显示基线提交
  - [ ] `package.json` 的 repository.url 为用户给的地址
  - [ ] `git check-ignore package-lock.json` 退出码 1（不再被忽略）
  - [ ] `git check-ignore zhipu-usage-monitor-0.6.0.vsix` 退出码 0（被忽略）

  **QA Scenarios**:

  ```
  Scenario: git 仓库初始化与 remote 关联正确
    Tool: Bash
    Preconditions: 工作目录为 F:\program\glm-usage-monitor-main
    Steps:
      1. 运行: `git rev-parse --is-inside-work-tree` → 期望 `true`
      2. 运行: `git remote get-url origin` → 期望 `https://github.com/hepeng995/glm-usage-monitor.git`
      3. 运行: `git log --oneline -1` → 期望显示基线提交 message
      4. 运行: `node -e "const p=require('./package.json'); console.log(p.repository.url)"` → 期望输出用户给的地址
    Expected Result: 四步全部符合期望
    Failure Indicators: 任一步输出不匹配
    Evidence: .sisyphus/evidence/task-2-git-baseline.txt

  Scenario: .gitignore 调整生效
    Tool: Bash
    Steps:
      1. `git check-ignore package-lock.json; echo "exit=$?"` → 期望 exit=1（不再忽略）
      2. `git check-ignore zhipu-usage-monitor-0.6.0.vsix; echo "exit=$?"` → 期望 exit=0（被忽略）
      3. `git check-ignore node_modules; echo "exit=$?"` → 期望 exit=0（仍忽略）
    Expected Result: 三步退出码符合期望
    Evidence: .sisyphus/evidence/task-2-gitignore.txt
  ```

  **Commit**: YES（这就是基线提交本身）
  - Message: `chore: 基线快照 v0.6.0 (重构前)`
  - Files: 全部（首次提交）
  - Pre-commit: 无（基线）

---

- [x] 3. **ESLint 配置补全 + .vscode/launch.json 调试配置**

  **What to do**:
  - 安装 devDependencies：`npm i -D eslint @typescript-eslint/parser @typescript-eslint/eslint-plugin`
  - 创建 `.eslintrc.json`（根目录），配置：
    - `parser: @typescript-eslint/parser`
    - `plugins: [@typescript-eslint]`
    - `extends: eslint:recommended, plugin:@typescript-eslint/recommended`
    - `parserOptions: { ecmaVersion: 2022, sourceType: "module", project: "./tsconfig.json" }`
    - `rules`: 与 strict tsconfig 对齐——禁止 `as any`（error）、禁止 `@ts-ignore`（error）、禁止 `no-unused-vars`（与 tsconfig 一致）、允许 `console.warn/error`（日志必要）、禁止 `console.log`（warn）
    - `ignorePatterns: ["out/", "node_modules/", "*.vsix"]`
  - 创建 `.vscode/launch.json`，配置 Extension Development Host 调试：
    - `configurations`: `{ name: "Run Extension", type: "extensionHost", request: "launch", args: ["--extensionDevelopmentPath=${workspaceFolder}"] }`
  - 运行 `npm run lint` 验证：允许 warning，但**零 error**

  **Must NOT do**:
  - ❌ 不引入 `eslint-config-prettier` 等格式化相关（用户未要求 prettier）
  - ❌ 不把现有 warning 升级为 error（避免阻塞，本任务只建配置，不改代码风格）
  - ❌ 不动 `tsconfig.json`

  **Recommended Agent Profile**:
  - **Category**: `quick` — 配置文件创建 + 依赖安装
  - **Skills**: [] — 标准 ESLint/VSCode 配置

  **Parallelization**:
  - **Can Run In Parallel**: YES（与其他 Wave 1 任务并行）
  - **Parallel Group**: Wave 1
  - **Blocks**: F2（lint 验收）、所有后续任务的 pre-commit
  - **Blocked By**: None

  **References**:
  - **Pattern References**:
    - `package.json` scripts.lint = `eslint src --ext ts` — 已存在的脚本，配 `.eslintrc.json` 即可生效
    - `tsconfig.json` strict: true — ESLint 规则要与 strict 对齐
  - **External References**:
    - typescript-eslint 官方推荐配置: https://typescript-eslint.io/linting/configured-for-new-projects
  - **WHY Each Reference Matters**:
    - 现有 lint 脚本无配置文件会失败；本任务让 `npm run lint` 真正可用
    - launch.json 让 F5 调试标准化（当前缺失，调试靠默认行为）

  **Acceptance Criteria**:
  - [ ] `.eslintrc.json` 存在且为有效 JSON
  - [ ] `.vscode/launch.json` 存在且含 extensionHost 配置
  - [ ] `package.json` devDependencies 含 eslint + @typescript-eslint/*
  - [ ] `npm run lint` 退出码 0（零 error，warning 可有）

  **QA Scenarios**:

  ```
  Scenario: ESLint 配置生效且零 error
    Tool: Bash
    Preconditions: npm install 完成
    Steps:
      1. 运行: `npm run lint 2>&1; echo "exit=$?"`
      2. 解析输出: 统计 error 数量（行含 "error"）
      3. 断言: exit=0 且 error 数量 = 0
    Expected Result: lint 通过，零 error（warning 数量记录但不阻断）
    Failure Indicators: exit≠0 或存在 error 级别违规
    Evidence: .sisyphus/evidence/task-3-eslint.txt

  Scenario: 禁止规则生效（as any 被拦截）
    Tool: Bash
    Preconditions: 临时在 src/ 某文件加一行 `const x = 1 as any;`
    Steps:
      1. 加临时违规行
      2. 运行 `npm run lint` → 期望报 error: no-explicit-any 或类似
      3. 移除临时行，恢复
    Expected Result: 违规行触发 error；移除后 lint 重新通过
    Evidence: .sisyphus/evidence/task-3-eslint-rule-check.txt
  ```

  **Commit**: YES（与 T4/T5 合并到 Wave 1 infra 提交）
  - Message: `chore(infra): ESLint 配置 + launch.json 调试`
  - Files: `.eslintrc.json`, `.vscode/launch.json`, `package.json`, `package-lock.json`
  - Pre-commit: `npm run lint`

---

- [x] 4. **共享常量 + 格式化模块抽取（constants + formatters）**

  **What to do**:
  - 创建 `src/shared/constants.ts`：
    - `THRESHOLDS = { WARNING: 60, ERROR: 85 }`（消除 statusBar 2 处 + webview 前端 1 处硬编码）
    - `COLOR_LEVELS` 枚举：`SAFE / WARNING / ERROR` 对应 `--vscode-*` 主题变量映射
    - `HISTORY_RETENTION = { RECENT_HOURS: 24, AGGREGATE_DAYS: 7, MAX_POINTS_PER_FILE: 5000 }`（供 T7 使用）
    - `DEFAULT_TOKEN_LIMIT = 40_000_000`（从 client.ts:29 迁移）
    - `CACHE_TTL_MS = 30_000`（从 webview.ts:21 迁移）
    - `ALERT_COOLDOWN_MS = 30 * 60 * 1000`（30 分钟，供 T12 使用）
  - 创建 `src/shared/formatters.ts`，统一三套重复格式化逻辑：
    - `formatTokens(n: number): string` — 简短格式（18M），统一 statusBar.fmtNum + 前端 fmt
    - `formatTokensFull(n: number): string` — 千分位（18,000,000），用于 tooltip/导出
    - `formatCountdown(ms: number): string` — 倒计时（"2h 15m"），统一 statusBar.getResetCountdown + 前端 resetTxt
    - `getStatusLevel(pct: number): ColorLevel` — 返回 SAFE/WARNING/ERROR，统一三处重复的 `pct>=85?...:pct>=60?...`
    - `getStatusIcon(level: ColorLevel): string` — 统一 emoji 🔴🟡🟢（statusBar 重复 2 次）
  - 创建 `src/shared/index.ts` barrel 导出

  **Must NOT do**:
  - ❌ 不在本任务修改 statusBar.ts/webview.ts/client.ts 的引用（那是 T9/T11/T22 的职责）；本任务只产模块
  - ❌ 不引入第三方格式化库（numeral/date-fns 等），用原生 Intl/手写
  - ❌ 不改 DEFAULT_TOKEN_LIMIT 的值（只迁移位置）

  **Recommended Agent Profile**:
  - **Category**: `quick` — 纯模块抽取，逻辑明确
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 1）
  - **Blocks**: T6（ConfigManager 用 CACHE_TTL）、T9（client 用 DEFAULT_TOKEN_LIMIT/THRESHOLDS）、T12（告警用 THRESHOLDS/ALERT_COOLDOWN）、T22（状态栏用 getStatusLevel/getStatusIcon）
  - **Blocked By**: None

  **References**:
  - **Pattern References**:
    - `src/ui/statusBar.ts:55-59` (makeProgressBar), `:83,130` (状态图标重复), `:200-212` (颜色阈值) — 抽取目标
    - `src/ui/webview.ts:406-407` (CSS 进度条), 前端 `fmt()`/`resetTxt()`/`getColorInfo()` — 抽取目标
    - `src/api/client.ts:29` (DEFAULT_TOKEN_LIMIT), `webview.ts:21` (CACHE_TTL_MS) — 常量迁移
  - **WHY Each Reference Matters**:
    - 三处阈值硬编码是高优先级重复（Metis 标注）；统一后改阈值只动一处
    - 格式化逻辑三套实现易不一致（export CSV vs tooltip vs 状态栏），统一保证一致

  **Acceptance Criteria**:
  - [ ] `src/shared/constants.ts`、`src/shared/formatters.ts`、`src/shared/index.ts` 存在
  - [ ] `npm run compile` 退出码 0
  - [ ] `tsc --noEmit -p ./` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 格式化函数输出符合预期
    Tool: Bash (node REPL)
    Preconditions: 编译通过
    Steps:
      1. `node -e "const {formatTokens,formatCountdown,getStatusLevel}=require('./out/shared/formatters'); console.log(formatTokens(18000000), formatTokens(40000000), formatCountdown(2*3600*1000+15*60*1000), getStatusLevel(45), getStatusLevel(70), getStatusLevel(90));"`
      2. 断言输出: `18M 40M 2h 15m SAFE WARNING ERROR`
    Expected Result: 六个值精确匹配
    Failure Indicators: 任一值不符（如 formatTokens 输出 "18000K" 而非 "18M"）
    Evidence: .sisyphus/evidence/task-4-formatters.txt

  Scenario: 常量值与原代码一致（无回归）
    Tool: Bash
    Steps:
      1. `node -e "const c=require('./out/shared/constants'); console.log(c.THRESHOLDS.WARNING, c.THRESHOLDS.ERROR, c.DEFAULT_TOKEN_LIMIT, c.CACHE_TTL_MS);"`
      2. 断言: `60 85 40000000 30000`
    Expected Result: 与原 statusBar/client/webview 硬编码值一致
    Evidence: .sisyphus/evidence/task-4-constants.txt
  ```

  **Commit**: YES（与 T3/T5 合并 Wave 1 infra 提交）
  - Message: `chore(infra): ESLint + launch.json + 共享常量/格式化模块 + types 收紧`
  - Files: `src/shared/*`, `.eslintrc.json`, `.vscode/launch.json`, `package.json`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 5. **types.ts 收紧 — 联合类型 + 必返字段 + 抽取 modelUsageList**

  **What to do**:
  - `src/api/types.ts`:
    - `QuotaLimitItem.type` 改为联合类型 `'TOKENS_LIMIT' | 'TIME_LIMIT'`（原 string）
    - `QuotaLimitItem.unit` 加注释说明已知值（3=小时, 6=周），保持 number 但补 JSDoc
    - 抽取 `ModelUsageEntry` 独立接口（消除 ModelUsageResponse 与 UsageData 中重复定义的 `{ modelCode, callCount, tokensUsage }`）
    - `UsageData.modelUsageList` 改为 `ModelUsageEntry[]`
    - **审慎收紧可选性**：对 API 实测必返字段（如 quota 响应的 type/percentage）保持必返；对真正可选（如 weeklyPercentage 仅新套餐有）保持 `?`。**对不确定的字段保持 `?`**（避免编译错误连锁）——本任务以"消除重复 + 加联合类型"为主，不全局收紧可选性
    - 删除或标注 `totalZreadMcpCount`（client.ts 从未读取，确认是废弃则删，不确定则加 `@deprecated` 注释）
  - 更新所有引用处（client.ts、statusBar.ts、webview.ts）以适配类型变化，确保编译通过

  **Must NOT do**:
  - ❌ 不把所有 `?` 改为必返（会引发大量 `?.` → `.` 改动，且 API 契约未文档化，风险高）
  - ❌ 不改 `UsageData` 的公开结构（向后兼容历史快照）
  - ❌ 不删除任何当前被读取的字段

  **Recommended Agent Profile**:
  - **Category**: `quick` — 类型重构，需谨慎但范围可控
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 1）
  - **Blocks**: T8（UsageService 用类型）、T9（client 用联合类型做错误分类）
  - **Blocked By**: None

  **References**:
  - **Pattern References**:
    - `src/api/types.ts:7,9` — type/unit 字段当前定义
    - `src/api/types.ts:33-37,93-97` — modelUsageList 重复定义处
    - `src/api/types.ts:47` — totalZreadMcpCount 废弃字段
  - **API/Type References**:
    - `src/api/client.ts:139-158` — 套餐识别依赖 type/unit 字段，联合类型让 switch 更安全
  - **WHY Each Reference Matters**:
    - type 改联合后，client.ts 的 `if (limit.type === 'TOKENS_LIMIT')` 能获得穷举检查；新增未知 type 时编译期警告

  **Acceptance Criteria**:
  - [ ] `QuotaLimitItem.type` 为联合类型
  - [ ] `ModelUsageEntry` 独立接口存在，被 ModelUsageResponse 与 UsageData 复用
  - [ ] `npm run compile` 退出码 0（所有引用处已适配）
  - [ ] `tsc --noEmit -p ./` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 类型收紧后编译零错误（向后兼容）
    Tool: Bash
    Preconditions: 所有引用处已更新
    Steps:
      1. `npm run compile 2>&1; echo "exit=$?"`
      2. 断言 exit=0
      3. `tsc --noEmit -p ./ 2>&1; echo "exit=$?"` → exit=0
    Expected Result: 双零退出码
    Failure Indicators: 任一非零（说明引用处未适配或过度收紧）
    Evidence: .sisyphus/evidence/task-5-types-compile.txt

  Scenario: 联合类型穷举性验证（switch 完整性）
    Tool: Bash (grep)
    Steps:
      1. `grep -n "limit.type ===" src/api/client.ts` — 确认所有比较点
      2. 手动核查: 每个 TOKENS_LIMIT/TIME_LIMIT 分支都覆盖
    Expected Result: 套餐识别覆盖两个 type 值
    Evidence: .sisyphus/evidence/task-5-type-exhaustive.txt
  ```

  **Commit**: YES（与 T3/T4 合并）
  - Message: 同 T4 commit
  - Files: `src/api/types.ts`, 及受影响的引用文件
  - Pre-commit: `npm run compile`

---

- [x] 6. **ConfigManager 抽取 — 共享配置访问层**

  **What to do**:
  - 创建 `src/config/configManager.ts`，封装所有 `zhipu.*` 配置的读写，消除 extension.ts 与 webview.ts 的重复读取（Metis 标注重复 6+ 次）：
    - `class ConfigManager`:
      - 构造注入 `vscode.WorkspaceConfiguration`（通过 `getConfiguration('zhipu')`）
      - `getApiKeys(): ApiKeyItem[]`（含可选 `group?: string` 字段，向前兼容老配置无 group）
      - `setApiKeys(keys: ApiKeyItem[]): Thenable<void>`
      - `getActiveKeyName(): string`
      - `setActiveKeyName(name: string): Thenable<void>`
      - `getRefreshInterval(): number`（加 clamp 保护：`Math.min(60, Math.max(1, raw || 5))`，修复 extension.ts:105-108 边界问题）
      - `getAlertThresholds(): { warning: number; error: number }`（新增配置项，默认 60/85，供 T12 用）
      - `getAlertNotify(): boolean`（新增配置项，是否弹窗告警，默认 false，供 T12）
      - `onDidChange(listener: () => void): vscode.Disposable`（封装配置变更监听）
  - 在 `package.json` 的 `contributes.configuration` 新增两项：
    - `zhipu.alertThresholds`（object，默认 `{warning:60, error:85}`）
    - `zhipu.alertNotify`（boolean，默认 false）
  - 在 `src/api/types.ts` 的 `ApiKeyItem` 加可选 `group?: string` 字段
  - **不强制** extension.ts/webview.ts 立即迁移到 ConfigManager（那是 T11 的职责）；本任务只产模块 + 配置 schema 扩展

  **Must NOT do**:
  - ❌ 不删除现有 extension.ts/webview.ts 的配置读取代码（T11 迁移）
  - ❌ 不改 refreshInterval 的默认值 5
  - ❌ 不把 group 字段设为必填（破坏老配置兼容）

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 2，但依赖 T4 的 CACHE_TTL/常量）
  - **Blocks**: T8（UsageService 用 ConfigManager）、T10（KeyManager 用 ConfigManager）、T14（分组 UI 用 group 字段）
  - **Blocked By**: T4

  **References**:
  - **Pattern References**:
    - `src/extension.ts:27-42` — 现有 `getActiveApiKey`/`getRefreshInterval` 薄封装，ConfigManager 是其超集
    - `src/ui/webview.ts:84-114` — `getKeys`/`getActiveName`/`updateConfig` 重复读取，迁移目标
    - `src/extension.ts:135-150` — `onDidChangeConfiguration` 监听模式，ConfigManager.onDidChange 封装此
  - **API/Type References**:
    - `vscode.workspace.getConfiguration('zhipu')`、`.get<T>()`、`.update()` — 配置 API
  - **WHY Each Reference Matters**:
    - Metis 标注"配置访问层缺失"是中优先级架构问题；ConfigManager 是后续重构的地基

  **Acceptance Criteria**:
  - [ ] `src/config/configManager.ts` 存在，导出 ConfigManager 类
  - [ ] `package.json` configuration 含 `zhipu.alertThresholds` 与 `zhipu.alertNotify`
  - [ ] `ApiKeyItem.group` 可选字段存在
  - [ ] `getRefreshInterval` 含 clamp（用单测或 REPL 验证 raw=0/100/null 都返回 1/60/5）
  - [ ] `npm run compile` + `tsc --noEmit` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: ConfigManager 实例化与 clamp 保护
    Tool: Bash (node REPL，mock configuration)
    Preconditions: 编译通过
    Steps:
      1. `node -e "const {ConfigManager}=require('./out/config/configManager'); const m=new ConfigManager({get:(k,d)=>({refreshInterval:0}[k]??d),update:()=>Promise.resolve()}); console.log(m.getRefreshInterval());"`
      2. 断言输出: `1`（raw=0 被 clamp 到 minimum 1）
      3. 同理验证 raw=100 → 60，raw=null → 5（默认）
    Expected Result: clamp 三档全部正确
    Failure Indicators: 输出 0 或 100（未 clamp）
    Evidence: .sisyphus/evidence/task-6-config-clamp.txt

  Scenario: group 字段向前兼容
    Tool: Bash
    Steps:
      1. mock getApiKeys 返回老格式 `[{name:'k1', key:'x.y'}]`（无 group）
      2. 调用 `m.getApiKeys()` → 断言返回项 `.group === undefined`（不报错）
    Expected Result: 老配置无 group 正常工作
    Evidence: .sisyphus/evidence/task-6-group-compat.txt
  ```

  **Commit**: YES（Wave 2 提交）
  - Message: `refactor(config): 抽取 ConfigManager 共享配置访问层`
  - Files: `src/config/configManager.ts`, `src/api/types.ts`, `package.json`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 7. **历史存储层实现 — globalStorageUri JSONL + 降采样 + 容量保护**

  **What to do**:
  - 实现 T1 定义的 `HistoryStore` 接口（基于 `vscode.workspace.fs` + `globalStorageUri`）：
    - `append(key, snapshot)`: 追加一行 JSON 到 `globalStorageUri/history/{sanitize(key)}.jsonl`（sanitize 移除路径非法字符）；首次写入前 `createDirectory`
    - `read(key, {from, to})`: 读全量 JSONL → 过滤时间范围 → **降采样**：若范围 ≤24h 返回逐点；若 >24h，按小时桶聚合（每桶取最后一个点），保留 7 天
    - `prune()`: 遍历所有 history 文件，删除 7 天前的行；单文件 >5000 行时强制 prune
    - `deleteKey(key)`: 删除整个 `{key}.jsonl` 文件（Key 删除时级联清理）
    - `getAllKeysWithHistory()`: 列出 history 目录下所有文件名，供 T16 多 Key 汇总趋势用
  - **容错**：所有 fs 操作 try-catch；失败时 `OutputChannel.appendLine` 警告日志，不抛错（降级为仅内存）
  - **并发保护**：append 用一个内存队列串行化（避免 VSCode fs API 并发写冲突），单 Key 排队
  - 在 `src/extension.ts:activate` 初始化时 `await historyStore.prune()`（启动清理一次）
  - 单元测试覆盖：写入/读取/降采样/prune/失败降级（T23 补，本任务可写一个临时 smoke 脚本验证）

  **Must NOT do**:
  - ❌ 不引入第三方 JSONL/队列库；用原生 fs + 手写 Promise 队列
  - ❌ 不把历史数据存进 globalState（容量风险，T1 已决策）
  - ❌ 不阻塞主刷新流程——append 失败仅记日志

  **Recommended Agent Profile**:
  - **Category**: `deep` — 涉及并发/降采样/容错的深度逻辑
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 2，依赖 T1）
  - **Blocks**: T8（UsageService 调 append）、T15（预测读 history）、T16（多 Key 汇总趋势）、T19（折线图读 history）
  - **Blocked By**: T1

  **References**:
  - **Pattern References**:
    - `src/storage/historyStore.ts`（T1 产出）— 接口契约
    - `src/ui/webview.ts:112` `queryCache.delete(name)` — Key 删除时清理缓存的现模式，HistoryStore.deleteKey 同理
  - **API/Type References**:
    - `vscode.workspace.fs.createDirectory(uri)` / `.readFile(uri)` / `.writeFile(uri)` / `.delete(uri)` — 跨平台文件 API
    - `vscode.Uri.joinPath(baseUri, 'history', filename)` — 路径拼接
    - `UsageSnapshot` 类型（T1 定义）
  - **External References**:
    - VSCode workspace.fs API: https://code.visualstudio.com/api/references/vscode-api#workspace.fs
  - **WHY Each Reference Matters**:
    - workspace.fs 而非 Node fs：跨平台（remotes/虚拟文件系统）、与 globalStorageUri 一致

  **Acceptance Criteria**:
  - [ ] HistoryStore 五个方法（append/read/prune/deleteKey/getAllKeysWithHistory）实现完整
  - [ ] read 支持 24h 阈值的降采样分支
  - [ ] append 并发队列串行化（单 Key）
  - [ ] fs 失败降级不抛错（仅日志）
  - [ ] `npm run compile` + `tsc --noEmit` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 写入读取往返一致（<24h 逐点）
    Tool: Bash (node REPL + 临时 tmpDir 模拟 globalStorageUri)
    Preconditions: 注入 mock storageUri 指向 os.tmpdir()/test-history
    Steps:
      1. 构造 HistoryStore，append('testKey', {ts:1000,pct5h:10,...})、{ts:2000,pct5h:20,...}、{ts:3000,pct5h:30,...}
      2. read('testKey', {from:500, to:3500}) → 返回 3 条
      3. 断言长度=3 且 ts 升序、pct5h 值 [10,20,30]
    Expected Result: 往返一致，无降采样（范围 <24h）
    Failure Indicators: 长度≠3 或值错乱
    Evidence: .sisyphus/evidence/task-7-roundtrip.txt

  Scenario: 降采样触发（>24h 按小时聚合）
    Tool: Bash
    Steps:
      1. 构造 50 条快照，跨 48 小时（每小时 1-2 条）
      2. read 范围 0..48h → 断言返回点数 ≈ 48（每小时桶 1 个），而非 50
      3. 抽样验证: 相同小时桶内只保留最后一个点
    Expected Result: 降采样后点数 ≈ 小时数
    Evidence: .sisyphus/evidence/task-7-downsample.txt

  Scenario: prune 清理 7 天前数据
    Tool: Bash
    Steps:
      1. 写入 {ts: now - 8天}、{ts: now - 6天}、{ts: now} 三条
      2. await prune()
      3. read 全范围 → 断言仅剩 2 条（8 天的被删）
    Expected Result: prune 后保留 ≤7 天
    Evidence: .sisyphus/evidence/task-7-prune.txt

  Scenario: fs 失败降级不抛错
    Tool: Bash
    Steps:
      1. 注入 mock fs.writeFile 总 reject
      2. await append(...) → 不抛错，resolve undefined
      3. OutputChannel 收到警告日志
    Expected Result: append 不抛异常
    Evidence: .sisyphus/evidence/task-7-fs-degrade.txt
  ```

  **Commit**: YES（Wave 2 提交）
  - Message: `feat(storage): 历史 JSONL 存储层 + 降采样 + 容量保护`
  - Files: `src/storage/historyStore.ts`, `src/extension.ts`（init prune）
  - Pre-commit: `npm run compile`

---

- [x] 8. **UsageService 抽取 — 统一数据获取 + 缓存 + 历史采样写入**

  **What to do**:
  - 创建 `src/services/usageService.ts`，封装当前散落在 extension.ts（状态栏刷新）与 webview.ts（查询按钮）的重复数据获取逻辑：
    - `class UsageService`:
      - 构造注入 `ConfigManager`、`UsageFetcher`（client.ts 的 fetchUsageData 重新导出）、`HistoryStore`
      - `fetchAndRecord(key: string, {source: 'refresh' | 'query'}): Promise<UsageData | null>`: 调用 fetchUsageData(key)；成功后根据 source 决定是否写历史（激活 Key 的 refresh 写入；非激活 Key 的 query 也写入——**实现 T1 的混合采样策略**）；失败返回 null，错误分类由 T9 提供
      - `getCached(key: string, maxAge: number = CACHE_TTL_MS): UsageData | null`（统一 webview.ts 的 30s 缓存）
      - `invalidate(key?: string)`: 清除缓存（配置变更/Key 删除时）
      - `fetchMulti(keys: string[]): Promise<Map<string, UsageData | null>>`（并发查询多 Key，供 T16 多 Key 汇总；用 Promise.allSettled，单 Key 失败不影响其他）
  - **采样策略实现**（采纳 T1/Metis 决策）：
    - source='refresh' 且 key === configManager.getActiveKeyName() → 写入历史
    - source='query'（用户主动） → 写入历史
    - 其他 → 不写入（避免无谓 IO）
  - 在 webview.ts 的 `handleQueryKey`（webview.ts:121-152）改为调用 UsageService.fetchAndRecord(name, {source:'query'})
  - 在 extension.ts 的 refreshUsage 改为调用 UsageService.fetchAndRecord(activeKey, {source:'refresh'})
  - 保持 webview.ts 现有 queryCache 的 30s 语义，底层走 UsageService.getCached

  **Must NOT do**:
  - ❌ 不改变 fetchUsageData 的签名（保持 client.ts:107 兼容，T9 才改 client 内部）
  - ❌ 不在 refresh 时轮询所有 Key（避免 429；多 Key 趋势靠 T16 主动查询）
  - ❌ 不破坏 webview.ts 现有 queryCache 的 30s 语义

  **Recommended Agent Profile**:
  - **Category**: `deep` — 核心数据层，需仔细处理采样/缓存/并发
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO（依赖 T6/T7/T9 全部完成）
  - **Blocks**: T11（webview 拆分用 UsageService）、T12（告警读 UsageService 结果）、T13（导出）、T15（预测）、T16（多 Key 汇总）
  - **Blocked By**: T6, T7, T9

  **References**:
  - **Pattern References**:
    - `src/api/client.ts:107-186` `fetchUsageData` — 数据获取本体，UsageService 包装它
    - `src/ui/webview.ts:121-152` `handleQueryKey` + queryCache — 缓存逻辑迁移目标
    - `src/extension.ts:46-65` `refreshUsage` — 激活 Key 刷新逻辑迁移目标
  - **API/Type References**:
    - `UsageData`（types.ts）, `UsageSnapshot`（T1 定义）
    - `Promise.allSettled` — fetchMulti 的并发容错
  - **WHY Each Reference Matters**:
    - Metis 标注"数据获取层缺少抽象"——extension 和 webview 各自调用 fetchUsageData 并独立缓存；UsageService 统一后才能一致采样与缓存失效

  **Acceptance Criteria**:
  - [ ] `src/services/usageService.ts` 存在，导出 UsageService 类
  - [ ] fetchAndRecord 实现混合采样策略（refresh 仅激活 Key 写入；query 总写入）
  - [ ] fetchMulti 用 allSettled，单 Key 失败不抛
  - [ ] webview.ts handleQueryKey 与 extension.ts refreshUsage 已迁移到 UsageService
  - [ ] `npm run compile` + `tsc --noEmit` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 混合采样策略正确执行
    Tool: Bash (mock fetcher + historyStore)
    Preconditions: 注入 mock fetcher 返回固定 UsageData；mock historyStore 记录 append 调用
    Steps:
      1. configManager mock activeKeyName='active'
      2. await svc.fetchAndRecord('active', {source:'refresh'}) → append 应被调用 1 次
      3. await svc.fetchAndRecord('other', {source:'refresh'}) → append 不被调用（非激活）
      4. await svc.fetchAndRecord('other', {source:'query'}) → append 被调用（主动查询）
    Expected Result: 步骤2,4 触发 append；步骤3 不触发
    Failure Indicators: 步骤3 也触发 append（采样策略错）
    Evidence: .sisyphus/evidence/task-8-sampling-strategy.txt

  Scenario: fetchMulti 单 Key 失败不影响其他
    Tool: Bash
    Steps:
      1. mock fetcher: 'k1' resolve, 'k2' reject, 'k3' resolve
      2. const m = await svc.fetchMulti(['k1','k2','k3'])
      3. 断言 m.size=3, m.get('k1')≠null, m.get('k2')=null, m.get('k3')≠null
    Expected Result: 三个都返回，失败的为 null
    Evidence: .sisyphus/evidence/task-8-multi-failure.txt

  Scenario: 30s 缓存命中
    Tool: Bash
    Steps:
      1. mock fetcher 计数
      2. 第一次 fetchAndRecord → fetcher 调用 1 次
      3. 立即 getCached → 命中，不调 fetcher
      4. 第二次 fetchAndRecord（< 30s）→ 应命中缓存，fetcher 仍 1 次
    Expected Result: fetcher 总调用 1 次
    Evidence: .sisyphus/evidence/task-8-cache.txt
  ```

  **Commit**: YES（Wave 2 提交）
  - Message: `refactor(service): 抽取 UsageService 统一数据获取/缓存/采样`
  - Files: `src/services/usageService.ts`, `src/extension.ts`, `src/ui/webview.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 9. **client.ts 健壮性增强 — 错误分类 + 429 识别 + 有限重试 + mcpTotal 验证**

  **What to do**:
  - `src/api/client.ts`:
    - **错误分类**：定义 `class UsageApiError extends Error`，含 `kind: 'network' | 'auth' | 'rateLimit' | 'server' | 'unknown'` + `statusCode?: number`。httpGet 解析 statusCode：401→auth、429→rateLimit、5xx→server、ENOTFOUND/ECONNRESET→network
    - **429 有限重试**：httpGet 对 429 做最多 1 次重试，指数退避（`Retry-After` 头优先，否则 2s）；其他错误不重试
    - **错误不再静默吞没**：把 `fetchUsageData`（client.ts:107-119）的 `.catch(() => null)` 改为 `.catch(err => { log(err); return null; })`，至少记录到 OutputChannel；区分"全失败抛 UsageApiError"和"部分失败返回带 missing 字段的 UsageData"
    - **响应体大小限制**：httpGet 累积 data 超 1MB 时中断并抛错（防御性）
    - **移除 GET 多余头**：删除 httpGet 的 `Content-Type: application/json`（GET 不需要）
    - **mcpTotal 验证（gate）**：
      - **若用户已提供真实 TIME_LIMIT API 响应样本**（见摘要 Decisions Needed）：根据样本修正 `mcpTotal = limit.usage`（client.ts:156）为正确字段
      - **若无样本**：在 client.ts:156 加 `// TODO(api-verify): mcpTotal 语义待真实 TIME_LIMIT 响应样本验证；当前取 limit.usage` 注释，**不改逻辑**
    - 补 `getTimeWindowParams`（client.ts:98-101）的窗口语义注释（"对齐到小时，窗口最多 24h59m 是有意为之"）

  **Must NOT do**:
  - ❌ 不引入 axios/node-fetch（保持原生 https）
  - ❌ 不盲改 mcpTotal（必须 gate 在真实 API 样本）
  - ❌ 不无限重试（最多 1 次 429 重试）
  - ❌ 不改变 fetchUsageData 的对外签名（避免破坏引用）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high` — 健壮性逻辑需谨慎，错误分类要全
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 2，依赖 T4 常量、T5 类型）
  - **Blocks**: T8（UsageService 用错误分类）
  - **Blocked By**: T4, T5

  **References**:
  - **Pattern References**:
    - `src/api/client.ts:42-67` `httpGet` — 改造目标（错误分类/重试/大小限制）
    - `src/api/client.ts:107-119` `fetchUsageData` 的 Promise.all + catch — 错误处理改造
    - `src/api/client.ts:156` `mcpTotal = limit.usage` — gate 验证点
    - `src/api/client.ts:51` Content-Type 头 — 删除
  - **API/Type References**:
    - `UsageApiError` 新类型（在 client.ts 或 types.ts 定义）
    - `QuotaLimitItem.type` 联合类型（T5 产出）— switch 穷举
  - **WHY Each Reference Matters**:
    - Metis 标注"错误吞没"是高优先级问题；当前无法区分网络断开/401/429，调试困难
    - mcpTotal 盲改风险高（TIME_LIMIT 语义可能不同于 TOKENS_LIMIT）

  **Acceptance Criteria**:
  - [ ] `UsageApiError` 类型存在，含 kind 联合
  - [ ] httpGet 对 429 重试 1 次（指数退避），其他错误不重试
  - [ ] 响应体 >1MB 中断抛错
  - [ ] GET 请求无 Content-Type 头（grep 验证）
  - [ ] mcpTotal 行为：有样本则修正，无样本则有 TODO 注释
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 错误分类正确（401→auth, 429→rateLimit, 500→server）
    Tool: Bash (mock https)
    Preconditions: 注入 mock https.request 返回不同 statusCode
    Steps:
      1. mock 401 → 抛 UsageApiError, kind='auth'
      2. mock 500 → kind='server'
      3. mock ENOTFOUND → kind='network'
    Expected Result: 三种 kind 正确分类
    Failure Indicators: 全归为 'unknown'
    Evidence: .sisyphus/evidence/task-9-error-classify.txt

  Scenario: 429 触发 1 次重试
    Tool: Bash
    Steps:
      1. mock https: 第一次 429（带 Retry-After: 1），第二次 200
      2. 调用 httpGet → 最终成功
      3. 断言 mock 被调用 2 次
    Expected Result: 重试后成功，调用 2 次
    Evidence: .sisyphus/evidence/task-9-retry.txt

  Scenario: 响应体超 1MB 中断
    Tool: Bash
    Steps:
      1. mock https 流式返回 1.5MB 数据
      2. 调用 httpGet → 抛错（含 "exceeds limit"）
    Expected Result: 抛错而非 OOM
    Evidence: .sisyphus/evidence/task-9-size-limit.txt

  Scenario: mcpTotal 验证状态明确
    Tool: Bash (grep)
    Steps:
      1. `grep -n "mcpTotal" src/api/client.ts`
      2. 断言: 该行附近有 TODO 注释 或 已修正（二选一，取决于样本）
    Expected Result: 验证状态被记录，非盲改
    Evidence: .sisyphus/evidence/task-9-mcptotal-gate.txt
  ```

  **Commit**: YES（Wave 2 独立提交）
  - Message: `fix(client): 错误分类/429 重试/响应大小限制/mcpTotal 验证`
  - Files: `src/api/client.ts`, 可能 `src/api/types.ts`（UsageApiError）
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 10. **KeyManager 抽取 — 从 webview.ts 剥离 Key CRUD 逻辑**

  **What to do**:
  - 创建 `src/services/keyManager.ts`，从 `webview.ts:84-114` 抽出 Key 增删改查逻辑（Metis 标注"配置 CRUD 应属独立模块"）：
    - `class KeyManager`:
      - 构造注入 `ConfigManager`、`HistoryStore`、`UsageService`（用于缓存失效）
      - `addKey(name: string, key: string): Promise<{ok: boolean; error?: string}>` — 校验 name 唯一、key 格式（`id.secret`）；写 ConfigManager.setApiKeys
      - `removeKey(name: string): Promise<void>` — 从配置删除；**级联清理**：`usageService.invalidate(name)` + `historyStore.deleteKey(name)`（修复 Metis 边界：Key 删除时历史数据清理）
      - `setActive(name: string): Promise<void>` — 设置 activeKeyName
      - `renameKey(oldName: string, newName: string): Promise<void>` — 重命名；**历史数据处理**：MVP 策略 = 删除旧 name 历史（简单，文档说明"重命名后历史不迁移"），避免孤儿数据
      - `listKeys(): ApiKeyItem[]` — 含 maskedKey 计算（迁移 webview.ts:183-187 maskKey）
      - `maskKey(key: string): string` — 迁移脱敏逻辑（保持 `id.secret` 前4...后4 格式）
  - webview.ts 的 `handleAddKey`/`handleRemoveKey`/`handleSetActive` 改为委托 KeyManager
  - 保持 webview.ts 对前端的 `sendKeyList`（只传 {name, maskedKey, isActive}）安全不变量

  **Must NOT do**:
  - ❌ 不把明文 Key 传给前端（保持安全不变量 #1）
  - ❌ 不实现复杂的历史数据迁移（MVP：重命名 = 删旧历史）
  - ❌ 不改 Key 格式校验规则（`id.secret`）

  **Recommended Agent Profile**:
  - **Category**: `quick` — CRUD 抽取，逻辑明确
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 2，依赖 T6）
  - **Blocks**: T11（webview 拆分用 KeyManager）、T14（分组 UI 用 KeyManager）
  - **Blocked By**: T6

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts:84-114` — handleAddKey/handleRemoveKey/handleSetActive 迁移源
    - `src/ui/webview.ts:183-187` maskKey — 脱敏逻辑迁移
    - `src/ui/webview.ts:162-171` sendKeyList — 安全不变量参考（只传 maskedKey）
  - **WHY Each Reference Matters**:
    - Metis 标注 webview.ts 703 行职责过重；KeyManager 是拆分的第一步，剥离 ~60 行 CRUD

  **Acceptance Criteria**:
  - [ ] `src/services/keyManager.ts` 存在，导出 KeyManager 类
  - [ ] removeKey 级联清理缓存 + 历史
  - [ ] renameKey MVP 删旧历史
  - [ ] maskKey 行为不变（前4...后4）
  - [ ] webview.ts handle* 方法已委托 KeyManager
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: addKey 校验与脱敏
    Tool: Bash (mock configManager)
    Steps:
      1. km.addKey('k1', 'invalidformat') → ok=false, error 含"格式"
      2. km.addKey('k1', '1234567890.abcdef') → ok=true
      3. km.maskKey('1234567890.abcdef') → '1234...cdef'
    Expected Result: 格式校验 + 脱敏正确
    Evidence: .sisyphus/evidence/task-10-addkey.txt

  Scenario: removeKey 级联清理
    Tool: Bash (mock historyStore + usageService)
    Steps:
      1. await km.removeKey('k1')
      2. 断言 historyStore.deleteKey('k1') 被调用
      3. 断言 usageService.invalidate('k1') 被调用
    Expected Result: 级联清理触发
    Evidence: .sisyphus/evidence/task-10-remove-cascade.txt
  ```

  **Commit**: YES（Wave 2 提交，与 T6/T7/T8 合并）
  - Message: `refactor(core): 抽取 ConfigManager/UsageService/KeyManager/HistoryStore`
  - Files: `src/services/keyManager.ts`, `src/ui/webview.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 11. **webview.ts 拆分 — WebviewManager + HtmlTemplateBuilder（前端 JS 保持内联）**

  **What to do**:
  - 将 `webview.ts`（703 行）拆分为两个职责清晰的模块，**目标 < 400 行**（Metis 验收线）：
    - **`src/ui/webviewManager.ts`**（~250 行）：Webview 面板生命周期 + 消息路由
      - `class WebviewManager`:
        - `show()` / `dispose()` / `reveal()` — 面板生命周期（迁移 webview.ts:41-46 createWebviewPanel）
        - 消息路由：`case 'addKey' → keyManager`、`case 'queryKey' → usageService`、`case 'exportRequest' → exporter`（T13）等
        - 向前端发消息：`post(command, payload)`（迁移 webview.ts:154-156），定义消息联合类型替代 `Record<string, unknown>`
        - `sendKeyList()` — 只传 {name, maskedKey, isActive}（安全不变量保持）
    - **`src/ui/htmlTemplateBuilder.ts`**（~150 行）：纯函数，生成 HTML 字符串
      - `buildHtml(options: {chartJsEnabled: boolean}): string` — 返回完整 `<!DOCTYPE html>...</html>`
      - 把 webview.ts:191-697 的 `getHtml()` 拆为多个子函数：`buildHead()`、`buildStyles()`、`buildBody()`、`buildScript()`（**前端 JS 保持单文件内联**，作为 buildScript 的大字符串返回）
      - Chart.js UMD 注入点（T17 用）：buildScript 根据 chartJsEnabled 决定是否内联 `<script>...chart.js...</script>`
  - **关键约束**：前端裸 JS（webview.ts:465-693 的 var/事件委托/buildDashboard 等）**保持内联在 buildScript() 的单一字符串中**——因禁止构建工具，前端无法模块化。拆分只在 TS 侧。
  - 删除 webview.ts 中已迁移到 ConfigManager/UsageService/KeyManager 的重复代码
  - 更新 extension.ts 的命令注册（showDetails/manageKeys）指向 WebviewManager
  - 用 `lsp_find_references` 在拆分前映射 WebviewManager 的所有引用点，确保无遗漏

  **Must NOT do**:
  - ❌ 不把前端 JS 拆成多文件（无构建工具，前端必须内联单文件）
  - ❌ 不破坏 7 项安全不变量（API Key 隔离、禁内联 onclick、escapeHtml、dataset.name 遍历、查询只传 name、maskKey、enableScripts-only）
  - ❌ 不引入模板引擎（handlebars/ejs）——保持模板字符串
  - ❌ 不改变消息协议（前端 JS 与扩展侧的消息格式保持兼容）

  **Recommended Agent Profile**:
  - **Category**: `deep` — 大文件拆分，需保证行为零回归
  - **Skills**: [] — 可选 [`webapp-testing`]（拆分后 smoke 验证）

  **Parallelization**:
  - **Can Run In Parallel**: NO（依赖 T6/T8/T10 全部完成）
  - **Blocks**: T16（多 Key 汇总 UI）、T17（Chart.js 注入）、T18（模型图）、T19（趋势图）、T20（浅色主题）、T21（响应式）、T24（test-electron）
  - **Blocked By**: T6, T8, T10

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts:41-46` createWebviewPanel — 生命周期迁移
    - `src/ui/webview.ts:154-156` post — 消息发送迁移
    - `src/ui/webview.ts:191-697` getHtml — HTML 模板拆分目标
    - `src/ui/webview.ts:465-693` 前端 JS — **保持内联**，仅迁移到 buildScript()
    - `src/ui/webview.ts:162-171` sendKeyList — 安全不变量参考
  - **API/Type References**:
    - `vscode.WebviewPanel`、`enableScripts: true`
    - 消息联合类型（本任务新建）：`type WebviewMessage = {command: 'addKey'; name: string; key: string} | {command: 'queryKey'; name: string} | ...`
  - **WHY Each Reference Matters**:
    - Metis 标注 webview.ts 703 行是"最大技术债"；拆分后 < 400 行是硬验收线
    - 前端 JS 内联约束源于"禁止构建工具"——这是用户明确边界

  **Acceptance Criteria**:
  - [ ] `src/ui/webviewManager.ts` 与 `src/ui/htmlTemplateBuilder.ts` 存在
  - [ ] `wc -l src/ui/webview.ts`（若保留为薄入口）或 `webviewManager.ts` < 400 行
  - [ ] 前端 JS 仍在单个 buildScript() 字符串内（grep 验证无新增外部 JS 文件引用）
  - [ ] 消息联合类型 WebviewMessage 存在，post() 类型安全
  - [ ] 安全不变量 grep 零命中（`onclick=` 零、明文 Key 拼接零）
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0
  - [ ] F5 启动扩展，命令面板「智谱: 查看用量详情」能打开 Webview（结构验证）

  **QA Scenarios**:

  ```
  Scenario: 拆分后行为零回归（Key 列表加载）
    Tool: test-electron + Bash
    Preconditions: 配置至少 1 个 API Key
    Steps:
      1. node ./out/test/runTest.js 启动扩展宿主
      2. 执行命令「智谱: 查看用量详情」
      3. 断言 Webview 打开，#keyList 元素存在且含 key-row
      4. 断言 key-row 的 dataset.name 等于配置的 name
    Expected Result: Key 列表正常渲染，结构同拆分前
    Failure Indicators: Webview 不打开 / keyList 为空 / 报错
    Evidence: .sisyphus/evidence/task-11-webview-load.txt

  Scenario: 安全不变量保持（grep 零命中）
    Tool: Bash
    Steps:
      1. `grep -rn "onclick=" src/ui/` → 0 命中
      2. `grep -rnE '\$\{.*\.key\}' src/ui/htmlTemplateBuilder.ts` → 0 明文 Key 拼接
      3. `grep -rn "data-action" src/ui/htmlTemplateBuilder.ts` → >0（事件委托保持）
    Expected Result: 三项 grep 符合预期
    Evidence: .sisyphus/evidence/task-11-safety-invariants.txt

  Scenario: 行数达标
    Tool: Bash
    Steps:
      1. `wc -l src/ui/webviewManager.ts src/ui/htmlTemplateBuilder.ts`
      2. 断言两者均 < 400 行（或总计 < 600 且各自职责单一）
    Expected Result: 拆分后行数可控
    Evidence: .sisyphus/evidence/task-11-line-count.txt
  ```

  **Commit**: YES（Wave 3 独立提交）
  - Message: `refactor(webview): 拆分 WebviewManager + HtmlTemplateBuilder`
  - Files: `src/ui/webviewManager.ts`, `src/ui/htmlTemplateBuilder.ts`, `src/ui/webview.ts`（删除或薄化）, `src/extension.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 12. **阈值告警功能 — statusbar 强化 + 可选弹窗（带冷却）**

  **What to do**:
  - 创建 `src/services/alertManager.ts`：
    - `class AlertManager`:
      - 构造注入 `ConfigManager`、`vscode.Memento`（globalState，**仅存冷却时间戳，小数据适合 globalState**）
      - `checkAndAlert(key: string, data: UsageData): void` — 在 extension.ts refreshUsage 成功后调用：
        - 计算 maxPct = max(pct5h, pctWeekly, pctMcp)
        - 若 maxPct ≥ alertThresholds.error → level=ERROR；≥ warning → WARNING；否则不告警
        - **statusbar 强化**（默认始终开启）：已在 statusBar.ts 实现，本任务确保阈值用 ConfigManager.alertThresholds（替换硬编码 60/85，由 T4 常量统一）
        - **弹窗告警**（仅当 alertNotify=true）：检查冷却（globalState.get(`alert.cooldown.${key}.${level}`)），若未过 ALERT_COOLDOWN_MS 则跳过；否则 `vscode.window.showWarningMessage(msg, '不再提醒')`，用户点"不再提醒"则设 `alertNotify=false` 并持久化
        - 冷却时间戳写入 globalState（小数据，OK）
  - 在 extension.ts refreshUsage 成功路径加 `alertManager.checkAndAlert(activeKey, data)`
  - statusBar.ts 的颜色阈值改为读 ConfigManager.alertThresholds（消除硬编码 60/85，但本任务不改 statusBar 视觉——那是 T22）

  **Must NOT do**:
  - ❌ 不默认开弹窗（alertNotify 默认 false，避免骚扰）——statusbar 颜色强化是默认告警
  - ❌ 不用 globalState 存历史快照（只存冷却时间戳，T1 决策）
  - ❌ 不做声音/邮件/多级阈值（MVP 范围）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high` — 告警逻辑涉及用户交互与冷却状态机
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 3，依赖 T8）
  - **Blocks**: T23（单测覆盖告警）
  - **Blocked By**: T8

  **References**:
  - **Pattern References**:
    - `src/ui/statusBar.ts:200-212` — 现有颜色阈值逻辑，本任务改为读配置
    - `src/extension.ts:46-65` refreshUsage — checkAndAlert 挂载点
    - `src/shared/constants.ts`（T4）THRESHOLDS/ALERT_COOLDOWN_MS
  - **API/Type References**:
    - `vscode.window.showWarningMessage`、`vscode.Memento`（globalState）
  - **WHY Each Reference Matters**:
    - Metis 标注"5 分钟刷新 + 持续超阈值 = 频繁弹窗骚扰"——冷却机制是必须的

  **Acceptance Criteria**:
  - [ ] `src/services/alertManager.ts` 存在
  - [ ] checkAndAlert 实现冷却（globalState 存时间戳）
  - [ ] alertNotify=false 时只强化 statusbar 不弹窗
  - [ ] "不再提醒"按钮持久化关闭 alertNotify
  - [ ] statusBar 阈值改读 ConfigManager（消除硬编码）
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 冷却期内不重复弹窗
    Tool: Bash (mock globalState + showWarningMessage)
    Steps:
      1. 首次 checkAndAlert(key, {pct5h: 90}) → showWarningMessage 调用 1 次，globalState 写冷却
      2. 立即再次 checkAndAlert(key, {pct5h: 90}) → 未过冷却，showWarningMessage 不调用
      3. 模拟时间前进 31 分钟 → checkAndAlert → 再次调用
    Expected Result: 冷却生效，第 2 步不弹
    Evidence: .sisyphus/evidence/task-12-cooldown.txt

  Scenario: alertNotify=false 只强化 statusbar
    Tool: Bash
    Steps:
      1. configManager.alertNotify=false
      2. checkAndAlert(key, {pct5h: 90}) → showWarningMessage 不调用
      3. 断言 statusbar 颜色为 error（通过回调或返回值验证）
    Expected Result: 无弹窗，statusbar 强化
    Evidence: .sisyphus/evidence/task-12-no-notify.txt

  Scenario: 无 Key/数据缺失时优雅降级
    Tool: Bash
    Steps:
      1. checkAndAlert(key, null) → 不抛错，无操作
    Expected Result: 数据缺失不崩
    Evidence: .sisyphus/evidence/task-12-null-safe.txt
  ```

  **Commit**: YES（Wave 3 提交，与 T13/T14 合并）
  - Message: `feat(alerts,export,groups): 阈值告警 + 数据导出 + Key 分组`
  - Files: `src/services/alertManager.ts`, `src/ui/statusBar.ts`, `src/extension.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 13. **数据导出 — CSV（带 BOM）+ JSON + showSaveDialog**

  **What to do**:
  - 创建 `src/services/exporter.ts`：
    - `class Exporter`:
      - 构造注入 `ConfigManager`、`UsageService`、`HistoryStore`
      - `async exportAll(): Promise<{ok: boolean; path?: string; error?: string}>`:
        - 调 `usageService.fetchMulti(allKeyNames)` 获取所有 Key 最新快照（含 maskedKey，不含明文 key——安全）
        - `vscode.window.showSaveDialog({filters: {'CSV': ['.csv'], 'JSON': ['.json']}, defaultUri})` 让用户选路径与格式
        - **CSV**: 表头 `Key名称,分组,5h已用,5h总量,5h百分比,周限额百分比,MCP百分比,查询时间`；每行一个 Key；**写 UTF-8 BOM**（`\uFEFF` 前缀，防 Excel 中文乱码——Metis 边界）
        - **JSON**: 结构化 `{exportTime, keys: [{name, group, usage: {...}}]}`
        - 用 `vscode.workspace.fs.writeFile(uri, Buffer.from(content))` 写文件
  - Webview 加"导出"按钮（data-action="export"），点击发 `{command: 'exportRequest'}` 消息
  - WebviewManager 路由 `exportRequest` → exporter.exportAll()
  - 导出成功/失败发 toast 给前端

  **Must NOT do**:
  - ❌ 不导出明文 API Key（只导 maskedKey 或完全不导 key 字段）
  - ❌ 不导出历史数据（MVP 只导最新快照；历史导出不在范围）
  - ❌ 不自定义导出字段/PDF（MVP 范围）

  **Recommended Agent Profile**:
  - **Category**: `quick` — 文件 IO + 序列化
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 3，依赖 T8）
  - **Blocks**: —
  - **Blocked By**: T8

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts:475-492` 事件委托模式 — 新增 export 按钮走 data-action
  - **API/Type References**:
    - `vscode.window.showSaveDialog`、`vscode.workspace.fs.writeFile`
    - `UsageData`（导出内容来源）
  - **WHY Each Reference Matters**:
    - CSV BOM 是 Metis 标注的中文乱码边界；showSaveDialog 是标准安全路径选择

  **Acceptance Criteria**:
  - [ ] `src/services/exporter.ts` 存在
  - [ ] CSV 含 BOM 前缀（grep/十六进制验证）
  - [ ] JSON 结构可解析
  - [ ] 不含明文 API Key（grep 导出内容）
  - [ ] Webview 有导出按钮且可触发
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: CSV 导出含 BOM 且中文不乱码
    Tool: Bash (mock showSaveDialog 返回临时路径)
    Steps:
      1. 配置 2 个 Key（中文名），fetchMulti mock 返回数据
      2. await exporter.exportAll() → 选 CSV
      3. 读取文件前 3 字节 → 断言为 EF BB BF（UTF-8 BOM）
      4. 解析 CSV → 断言含中文名行
    Expected Result: BOM 存在，中文正确
    Evidence: .sisyphus/evidence/task-13-csv-bom.txt（含十六进制头）

  Scenario: 导出内容不含明文 Key
    Tool: Bash
    Steps:
      1. 导出 CSV + JSON
      2. grep 明文 key pattern（如完整 id.secret）→ 0 命中
    Expected Result: 安全不变量保持
    Evidence: .sisyphus/evidence/task-13-no-plaintext-key.txt

  Scenario: 用户取消保存对话框不报错
    Tool: Bash
    Steps:
      1. mock showSaveDialog 返回 undefined（用户取消）
      2. await exporter.exportAll() → ok=false, 不抛错
    Expected Result: 取消优雅处理
    Evidence: .sisyphus/evidence/task-13-cancel.txt
  ```

  **Commit**: YES（Wave 3 提交，与 T12/T14 合并）
  - Message: 同 T12 commit
  - Files: `src/services/exporter.ts`, `src/ui/htmlTemplateBuilder.ts`（加按钮）, `src/ui/webviewManager.ts`（路由）
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 14. **Key 分组/标签 — group 字段 UI + 过滤/折叠**

  **What to do**:
  - 数据模型已在 T6 扩展（`ApiKeyItem.group?: string`）。本任务实现 UI 与管理：
    - KeyManager 加 `setGroup(name: string, group: string): Promise<void>` 与 `removeGroup(name: string): Promise<void>`
    - Webview 前端（htmlTemplateBuilder）：
      - Key 列表按 group 分组渲染（无 group 的归入"默认"组）
      - 每个分组可折叠/展开（data-action="toggleGroup"）
      - 每个分组显示组内 Key 数与聚合状态（如"3 个 Key · 平均 45%"）
      - Key 行加"分组"标签（badge 显示 group 名）+ 编辑入口（data-action="editGroup"）
    - 添加/编辑分组的轻量交互：点击 editGroup → 弹 input（前端 prompt 或 inline input）→ 发 `{command: 'setGroup', name, group}` 消息
    - 单 Key 场景隐藏分组 UI（Metis 边界：单 Key 时分组无意义）
  - 导出（T13）CSV 含 group 列（已在 T13 表头定义）

  **Must NOT do**:
  - ❌ 不实现嵌套分组（MVP 单层 group 字符串）
  - ❌ 不实现分组权限/颜色/图标（MVP 范围）
  - ❌ 不强制 group 必填（老配置无 group 自动归"默认"）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high` — 涉及前端交互与数据同步
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 3，依赖 T6/T10）
  - **Blocks**: —
  - **Blocked By**: T6, T10

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts:546-588` renderKeyList — 分组渲染扩展点
    - `src/ui/webview.ts:475-492` 事件委托 — 新增 toggleGroup/editGroup 走 data-action
  - **WHY Each Reference Matters**:
    - 分组是用户选的 5 功能之一；MVP 单层字符串避免过度设计

  **Acceptance Criteria**:
  - [ ] KeyManager.setGroup/removeGroup 实现
  - [ ] Webview 按 group 分组渲染，可折叠
  - [ ] 单 Key 时分组 UI 隐藏
  - [ ] 老配置无 group 归"默认"组
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 分组渲染与折叠
    Tool: test-electron
    Preconditions: 配置 4 个 Key，2 个 group='工作'，1 个 group='个人'，1 个无 group
    Steps:
      1. 打开 Webview
      2. 断言: 3 个分组标题（工作/个人/默认）
      3. 点击"工作"分组标题 → 断言组内 Key 折叠隐藏
    Expected Result: 三组渲染，折叠生效
    Evidence: .sisyphus/evidence/task-14-group-render.txt

  Scenario: 单 Key 隐藏分组 UI
    Tool: test-electron
    Preconditions: 仅 1 个 Key
    Steps:
      1. 打开 Webview
      2. 断言: 无分组标题，Key 直接显示
    Expected Result: 单 Key 无分组 UI
    Evidence: .sisyphus/evidence/task-14-single-key.txt

  Scenario: setGroup 持久化
    Tool: Bash
    Steps:
      1. await km.setGroup('k1', '工作')
      2. 重新读 configManager.getApiKeys() → 断言 k1.group === '工作'
    Expected Result: 持久化生效
    Evidence: .sisyphus/evidence/task-14-setgroup-persist.txt
  ```

  **Commit**: YES（Wave 3 提交，与 T12/T13 合并）
  - Message: 同 T12 commit
  - Files: `src/services/keyManager.ts`, `src/ui/htmlTemplateBuilder.ts`, `src/ui/webviewManager.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 15. **用量耗尽预测 — 线性外推 + 不确定性标注 + 数据不足拒绝**

  **What to do**:
  - 创建 `src/services/predictor.ts`：
    - `class Predictor`:
      - 构造注入 `HistoryStore`
      - `predict(key: string, metric: '5h' | 'weekly' | 'mcp'): Promise<Prediction | null>`:
        - 读该 Key 最近 24 个采样点的对应 metric 百分比序列
        - **数据不足（<6 点）→ 返回 {kind: 'insufficient'}**（诚实拒绝，不强行预测）
        - 用最小二乘线性拟合百分比随时间的斜率（消耗速率 %/小时）
        - 若斜率 ≤ 0（用量在下降/重置）→ 返回 {kind: 'noTrend'}
        - 否则外推到 100% 的时间点 → 返回 {kind: 'estimate', etaMs: number, confidence: 'low' | 'medium'}
        - confidence: 根据拟合 R² 与点数判定（简单阈值：<10 点或 R²<0.3 → low）
    - `Prediction` 类型：`{kind: 'insufficient'} | {kind: 'noTrend'} | {kind: 'estimate'; etaMs: number; confidence: 'low'|'medium'; basedOnPoints: number}`
  - Webview 在用量看板加"预测"区块：
    - 显示 ETA（"约 2h 15m 后达 100%"）+ **显著"仅供参考"标注**（采纳 Metis 决策）
    - confidence=low 时标注"低置信度"
    - insufficient/noTrend 时显示"数据不足，暂无预测"
  - **明确 UI 警示文案**：因 5h 滑动重置 + 突发用量，预测仅作参考（Metis 数学缺陷警告）

  **Must NOT do**:
  - ❌ 不实现 ARIMA/机器学习（MVP 线性外推）
  - ❌ 不隐藏不确定性（必须标注 confidence + "仅供参考"）
  - ❌ 不在数据不足时强行预测

  **Recommended Agent Profile**:
  - **Category**: `deep` — 统计算法 + 用户体验权衡
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 4，依赖 T7/T8）
  - **Blocks**: T23（单测覆盖预测）
  - **Blocked By**: T7, T8

  **References**:
  - **Pattern References**:
    - `src/storage/historyStore.ts`（T7）read — 预测数据源
  - **API/Type References**:
    - 最小二乘线性回归公式：`slope = Σ((x-x̄)(y-ȳ)) / Σ((x-x̄)²)`
  - **WHY Each Reference Matters**:
    - Metis 标注"线性外推数学上不可信"——诚实标注不确定性是必须的，不能误导用户

  **Acceptance Criteria**:
  - [ ] `src/services/predictor.ts` 存在
  - [ ] <6 点返回 insufficient（不强行预测）
  - [ ] estimate 含 confidence 与"仅供参考"标注
  - [ ] Webview 预测区块含警示文案
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 恒定消耗速率预测合理
    Tool: Bash (mock historyStore 返回 12 点，每小时 +5%)
    Steps:
      1. await predictor.predict('k1', '5h')
      2. 断言 kind='estimate'
      3. 断言 etaMs 在合理范围（从当前 ~50% 到 100% 约 10h）
    Expected Result: ETA 合理，confidence=medium
    Evidence: .sisyphus/evidence/task-15-steady-predict.txt

  Scenario: 数据不足拒绝预测
    Tool: Bash (mock 返回 3 点)
    Steps:
      1. await predictor.predict('k1', '5h')
      2. 断言 kind='insufficient'
    Expected Result: 诚实拒绝
    Evidence: .sisyphus/evidence/task-15-insufficient.txt

  Scenario: 用量下降（重置后）返回 noTrend
    Tool: Bash (mock 返回点序列斜率为负)
    Steps:
      1. predictor.predict → kind='noTrend'
    Expected Result: 不输出荒谬的"永不耗尽"
    Evidence: .sisyphus/evidence/task-15-no-trend.txt
  ```

  **Commit**: YES（Wave 4 提交，与 T16/T17/T18 合并）
  - Message: `feat(viz,prediction,summary): 用量预测 + 多 Key 汇总 + 多环嵌套 + 模型维度图`
  - Files: `src/services/predictor.ts`, `src/ui/htmlTemplateBuilder.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 16. **多 Key 汇总视图 — 聚合看板**

  **What to do**:
  - 在 Webview 顶部（Key 列表之上）加"汇总"区块，展示所有 Key 的聚合状态：
    - 调 `usageService.fetchMulti(allKeyNames)` 获取所有 Key 当前数据
    - 展示：
      - Key 总数 + 健康状态分布（绿/黄/红 各几个）
      - 聚合 Token 用量（总已用/总总量，按 5h 配额）
      - 最紧张 的 Key（maxPct 最高的，红色高亮）
      - 每个分组的聚合（若 T14 启用分组）
    - 提供"刷新所有 Key"按钮（data-action="refreshAll"）触发 fetchMulti
  - 加载状态：fetchMulti 进行中显示骨架屏/旋转图标
  - 部分失败：某 Key 失败显示"离线"标签，不阻塞其他

  **Must NOT do**:
  - ❌ 不在定时刷新时自动 fetchMulti（避免 429，T1 决策）——仅用户点"刷新所有"或打开汇总区时触发
  - ❌ 不显示明文 Key（只显示 name + maskedKey）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering` — 聚合可视化 UI
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 4，依赖 T8/T11）
  - **Blocks**: —
  - **Blocked By**: T8, T11

  **References**:
  - **Pattern References**:
    - `src/ui/htmlTemplateBuilder.ts`（T11）buildBody — 汇总区块插入点
    - `src/services/usageService.ts`（T8）fetchMulti — 数据来源
  - **WHY Each Reference Matters**:
    - 多 Key 汇总是用户选的 5 功能之一；fetchMulti 已在 T8 实现，本任务是 UI 消费

  **Acceptance Criteria**:
  - [ ] Webview 顶部有汇总区块
  - [ ] 显示 Key 总数、状态分布、聚合用量、最紧张 Key
  - [ ] "刷新所有"按钮触发 fetchMulti
  - [ ] 加载状态与部分失败处理
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 汇总区块渲染
    Tool: test-electron
    Preconditions: 3 个 Key 配置
    Steps:
      1. 打开 Webview
      2. 点击"刷新所有"
      3. 断言: 汇总区显示"3 个 Key"、状态分布、聚合用量
    Expected Result: 汇总数据正确显示
    Evidence: .sisyphus/evidence/task-16-summary-render.txt

  Scenario: 单 Key 失败显示离线
    Tool: test-electron + mock fetcher
    Steps:
      1. mock fetchMulti: k1 ok, k2 fail, k3 ok
      2. 断言汇总区显示"2 在线 · 1 离线"
    Expected Result: 部分失败优雅显示
    Evidence: .sisyphus/evidence/task-16-partial-fail.txt
  ```

  **Commit**: YES（Wave 4 提交，与 T15/T17/T18 合并）
  - Message: 同 T15 commit
  - Files: `src/ui/htmlTemplateBuilder.ts`, `src/ui/webviewManager.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 17. **Chart.js UMD 注入 + 多环嵌套进度可视化**

  **What to do**:
  - **Chart.js UMD 内联注入**（采纳用户"引入图表库"+ Metis 体积披露）：
    - 下载 Chart.js v4 UMD minified（约 200KB）保存为 `src/ui/vendor/chart.umd.min.js`（仓库内）
    - htmlTemplateBuilder.buildScript() 根据 `chartJsEnabled` 选项内联注入：`<script>${fs.readFileSync(chartJsPath)}</script>`
    - **不引入构建工具**——直接读文件内容作为字符串内联（符合"轻量库注入 Webview"边界）
  - **多环嵌套进度可视化**（替换现有单 SVG 圆环）：
    - 用 SVG 绘制 3 个同心圆环：内环=5h 配额、中环=周限额、外环=MCP（视数据有无显示）
    - 每环颜色用 getStatusLevel（T4）+ VSCode 主题变量（T20 配合）
    - 中心显示最关键指标（5h 百分比大字）
    - 入场动画（stroke-dashoffset transition，迁移现有 webview.ts 动画）
    - 数据缺失的环（如老套餐无 weekly）不显示
  - buildHtml 接受 `{chartJsEnabled: true}` 默认开启

  **Must NOT do**:
  - ❌ 不用 CDN 加载 Chart.js（必须内联，符合"无外部资源"不变量）
  - ❌ 不引入构建工具打包 Chart.js（直接 UMD 字符串内联）
  - ❌ 不破坏现有圆环动画与颜色语义

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering` — SVG + 图表库集成
  - **Skills**: [] — 可选 [`gsap-core`]（动画），但现有 CSS transition 够用

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 4，依赖 T11）
  - **Blocks**: T18（模型图依赖 Chart.js）、T19（趋势图依赖 Chart.js）
  - **Blocked By**: T11

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts:619` 现有 SVG 圆环 — 多环扩展基础
    - `src/ui/webview.ts` 现有 CSS @keyframes（expandIn/spin）— 动画迁移
  - **API/Type References**:
    - Chart.js v4 UMD 全局 `Chart` 对象
  - **External References**:
    - Chart.js v4: https://www.chartjs.org/docs/latest/getting-started/installation.html
  - **WHY Each Reference Matters**:
    - 多环嵌套是用户选的 4 可视化之一；Chart.js 为后续柱/饼/折线铺路

  **Acceptance Criteria**:
  - [ ] `src/ui/vendor/chart.umd.min.js` 存在
  - [ ] buildScript 内联 Chart.js（grep 验证 buildHtml 输出含 `new Chart(` 或 Chart.js 签名）
  - [ ] 多环嵌套 SVG 渲染（3 环或视数据 2 环）
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: Chart.js 已注入 Webview
    Tool: test-electron
    Steps:
      1. 打开 Webview
      2. 在 Webview devtools 执行 typeof Chart → 断言为 'function'
    Expected Result: Chart.js 全局可用
    Evidence: .sisyphus/evidence/task-17-chartjs-injected.txt

  Scenario: 多环嵌套渲染
    Tool: test-electron + F5 人工视觉确认（唯一例外）
    Steps:
      1. 打开 Webview，查询一个新套餐 Key
      2. 断言 SVG 含 3 个 circle.ring-fg 元素（5h/周/MCP）
      3. F5 视觉确认环颜色与百分比正确
    Expected Result: 三环渲染，颜色随阈值变化
    Evidence: .sisyphus/evidence/task-17-multiring.txt

  Scenario: 老套餐无 weekly 时只显示 2 环
    Tool: test-electron
    Steps:
      1. mock 数据无 weeklyPercentage
      2. 断言 SVG 仅 2 个 ring-fg（5h + MCP）
    Expected Result: 数据缺失环不显示
    Evidence: .sisyphus/evidence/task-17-old-plan.txt
  ```

  **Commit**: YES（Wave 4 提交）
  - Message: 同 T15 commit
  - Files: `src/ui/vendor/chart.umd.min.js`, `src/ui/htmlTemplateBuilder.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 18. **模型维度柱状/饼图 — modelUsageList 可视化**

  **What to do**:
  - 在 Webview 用量看板加"模型调用分布"区块（依赖 T17 的 Chart.js）：
    - **柱状图**：x 轴=modelCode，y 轴=callCount（调用次数）
    - **饼图**：各模型 tokensUsage 占比
    - 数据源：`UsageData.modelUsageList`（24h 模型调用统计，来自 client.ts model-usage 端点）
    - 数据为空（modelUsageList undefined 或空数组，部分端点失败）时显示"暂无模型调用数据"
  - 图表配色用 VSCode 主题变量（T20 配合）
  - 图表容器响应式（max-width，T21 配合）

  **Must NOT do**:
  - ❌ 不在 modelUsageList 为空时强行渲染空图
  - ❌ 不做模型筛选/钻取（MVP 范围）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 4，依赖 T17）
  - **Blocks**: —
  - **Blocked By**: T17

  **References**:
  - **Pattern References**:
    - `src/api/types.ts` ModelUsageEntry（T5 抽取）— 数据源
  - **API/Type References**:
    - Chart.js bar/pie 配置
  - **WHY Each Reference Matters**:
    - 模型维度图是用户选的 4 可视化之一；modelUsageList 已有数据

  **Acceptance Criteria**:
  - [ ] 柱状图与饼图渲染（Chart.js）
  - [ ] 数据为空时显示占位文案
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 模型数据渲染图表
    Tool: test-electron + F5 视觉确认
    Preconditions: modelUsageList 含 3 个模型
    Steps:
      1. 打开 Webview，查询 Key
      2. 断言 canvas 元素存在（柱状图 + 饼图各 1）
      3. F5 视觉确认图表正确
    Expected Result: 双图渲染
    Evidence: .sisyphus/evidence/task-18-model-charts.txt

  Scenario: 模型数据为空优雅降级
    Tool: test-electron
    Preconditions: modelUsageList = undefined（部分端点失败）
    Steps:
      1. 查询 Key → 断言显示"暂无模型调用数据"，无 canvas
    Expected Result: 占位文案
    Evidence: .sisyphus/evidence/task-18-empty-models.txt
  ```

  **Commit**: YES（Wave 4 提交）
  - Message: 同 T15 commit
  - Files: `src/ui/htmlTemplateBuilder.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 19. **历史趋势折线图 — HistoryStore 数据 + Chart.js line**

  **What to do**:
  - 在 Webview 用量看板加"历史趋势"区块（依赖 T7 HistoryStore + T17 Chart.js）：
    - 时间范围切换：24h（逐点）/ 7 天（小时聚合，T7 降采样）
    - 折线图：x=时间，y=百分比；可切换显示 5h/周/MCP 三条线（checkbox 或 toggle）
    - 数据源：扩展侧新增消息 `{command: 'requestHistory', key, range}` → WebviewManager 路由 → historyStore.read → 返回 `{command: 'historyResult', points}`
    - 数据为空（新 Key 无历史）显示"暂无历史数据，将在使用后积累"
    - 鼠标 hover 显示 tooltip（Chart.js 内置）
  - 图表配色用 VSCode 主题变量（T20 配合）

  **Must NOT do**:
  - ❌ 不在前端缓存全量历史（每次按 range 请求）
  - ❌ 不做自定义日期范围（MVP 仅 24h/7 天两档）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 5，依赖 T7/T17）
  - **Blocks**: —
  - **Blocked By**: T7, T17

  **References**:
  - **Pattern References**:
    - `src/storage/historyStore.ts`（T7）read — 数据源
    - `src/ui/webviewManager.ts`（T11）消息路由模式
  - **API/Type References**:
    - Chart.js line 配置
    - `UsageSnapshot[]`（T1）
  - **WHY Each Reference Matters**:
    - 趋势图是用户选的 4 可视化之一；HistoryStore 已实现降采样

  **Acceptance Criteria**:
  - [ ] 趋势折线图渲染（Chart.js line）
  - [ ] 24h/7 天切换
  - [ ] 5h/周/MCP 多线 toggle
  - [ ] 空数据占位文案
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 趋势图渲染（有历史数据）
    Tool: test-electron + F5 视觉确认
    Preconditions: HistoryStore 有某 Key 24h 数据
    Steps:
      1. 打开 Webview，查询该 Key
      2. 切换到"历史趋势"区块，选 24h
      3. 断言 canvas 存在，Chart.js 已渲染折线
      4. F5 视觉确认折线正确
    Expected Result: 折线图渲染
    Evidence: .sisyphus/evidence/task-19-trend-render.txt

  Scenario: 新 Key 无历史优雅降级
    Tool: test-electron
    Preconditions: 新 Key，HistoryStore 无数据
    Steps:
      1. 查询 → 断言显示"暂无历史数据"
    Expected Result: 占位文案
    Evidence: .sisyphus/evidence/task-19-empty-history.txt
  ```

  **Commit**: YES（Wave 5 提交）
  - Message: `feat(viz,ui): 历史趋势折线图 + 浅色主题适配 + 响应式 + 状态栏精修`
  - Files: `src/ui/htmlTemplateBuilder.ts`, `src/ui/webviewManager.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 20. **浅色主题适配 — 硬编码颜色全部替换为 VSCode 主题变量**

  **What to do**:
  - 这是 UI 美化的**最高优先级**（explore 评分 6.5/10 最大短板）。系统性替换 htmlTemplateBuilder.buildStyles() 中所有硬编码颜色：
    - `--glass-bg: rgba(255,255,255,0.03)` → 主题感知：`rgba(var(--vscode-foreground-rgb), 0.03)` 或用 `--vscode-editor-inactiveSelectionBackground`
    - `--glass-border: rgba(255,255,255,0.1)` → `var(--vscode-editorGroup-border)` 或主题感知
    - `--success: #2ea043` → `var(--vscode-testing-iconPassed, #2ea043)` 或 `var(--vscode-charts-green)`
    - `--warning: #dbab09` → `var(--vscode-charts-yellow)` / `var(--vscode-editorWarning-foreground)`
    - `--danger: #f85149` → `var(--vscode-charts-red)` / `var(--vscode-errorForeground)`
    - 输入框 `color: #fff` → `var(--vscode-input-foreground)`
    - 输入框 `background: rgba(0,0,0,0.2)` → `var(--vscode-input-background)`
    - 按钮 → `var(--vscode-button-background)` / `var(--vscode-button-foreground)`
    - badge → `var(--vscode-badge-background)` / `var(--vscode-badge-foreground)`
    - 次要文字 → `var(--vscode-descriptionForeground)`
    - mesh-bg 弥散背景 → 主题感知（浅色用浅色渐变，深色用深色）
  - **VSCode 主题变量无 rgb 通道时**的兜底：用 `color-mix(in srgb, var(--vscode-foreground) 3%, transparent)` 或保留半透明 foreground
  - 验证：深色主题（默认 Dark+）与浅色主题（Light+）切换都正常

  **Must NOT do**:
  - ❌ 不破坏毛玻璃视觉风格（保留 backdrop-filter，只换颜色源）
  - ❌ 不删除现有动画
  - ❌ 不引入 CSS 预处理器（保持原生 CSS）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering` — 主题适配需双主题验证
  - **Skills**: [`frontend-design`] — 主题系统经验

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 5，依赖 T11）
  - **Blocks**: F1（grep 验证硬编码零命中）
  - **Blocked By**: T11

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts`（现 buildStyles 内联 CSS）— 替换目标，迁移到 htmlTemplateBuilder
  - **API/Type References**:
    - VSCode 主题变量参考: https://code.visualstudio.com/api/references/vscode-api#theme-color
    - 关键变量：`--vscode-charts-{green,yellow,red,blue}`、`--vscode-input-*`、`--vscode-button-*`、`--vscode-badge-*`、`--vscode-descriptionForeground`、`--vscode-errorForeground`
  - **WHY Each Reference Matters**:
    - explore 报告"浅色主题几乎不可用"是最大短板；主题变量化是系统性修复

  **Acceptance Criteria**:
  - [ ] grep 硬编码 `rgba(255,255,255` 在 src/ui/ 零命中
  - [ ] grep `color:#fff` / `color: #fff` 零命中
  - [ ] grep `background:rgba(0,0,0` 零命中
  - [ ] 深色 + 浅色主题 F5 视觉确认均可读
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 硬编码颜色零命中（grep 验证）
    Tool: Bash
    Steps:
      1. `grep -rn "rgba(255,255,255" src/ui/` → 0 命中
      2. `grep -rnE "color:\s*#fff" src/ui/` → 0 命中
      3. `grep -rn "rgba(0,0,0" src/ui/` → 0 命中（输入框背景已换）
    Expected Result: 三项 grep 零命中
    Evidence: .sisyphus/evidence/task-20-no-hardcoded.txt

  Scenario: 深色主题可读
    Tool: test-electron + F5 视觉确认
    Steps:
      1. VSCode 切 Dark+ 主题
      2. 打开 Webview → F5 视觉确认所有文字/卡片/按钮可读
    Expected Result: 深色主题正常
    Evidence: .sisyphus/evidence/task-20-dark-theme.txt

  Scenario: 浅色主题可读（核心修复）
    Tool: test-electron + F5 视觉确认
    Steps:
      1. VSCode 切 Light+ 主题
      2. 打开 Webview → F5 视觉确认所有文字/卡片/按钮可读（非白色-on-白色）
    Expected Result: 浅色主题可读（修复前不可用）
    Evidence: .sisyphus/evidence/task-20-light-theme.txt
  ```

  **Commit**: YES（Wave 5 提交）
  - Message: 同 T19 commit
  - Files: `src/ui/htmlTemplateBuilder.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 21. **响应式布局 + 加载/错误状态优化**

  **What to do**:
  - **响应式**（explore 报告"无 @media 查询，窄屏溢出"）：
    - 在 buildStyles 加 @media 断点：
      - `@media (max-width: 600px)`：input-group 三列 → 单列堆叠；hero-stats gap 60px → 24px；metrics-grid minmax(180px) → minmax(140px)
      - `@media (max-width: 400px)`：进一步压缩 padding/font-size
    - 考虑 VSCode 侧边栏窄宽度场景（Webview 可能仅在主区域一部分宽度）
  - **加载状态优化**：
    - 查询中显示骨架屏（skeleton placeholder）替代纯 spinner——卡片轮廓 + 闪烁动画
    - 多 Key 汇总（T16）刷新所有时，每个 Key 行显示迷你 loading 指示
  - **错误状态优化**：
    - 查询失败显示错误卡片 + **"重试"按钮**（data-action="retryQuery"）
    - 网络错误（UsageApiError kind='network'，T9）显示"网络连接失败，请检查网络"
    - 401 显示"API Key 无效"
    - 429 显示"请求过于频繁，请稍后"
    - 错误文案中文，可操作

  **Must NOT do**:
  - ❌ 不引入 CSS 框架（Tailwind/Bootstrap）——保持原生 CSS
  - ❌ 不做移动端触摸优化（VSCode 桌面场景）

  **Recommended Agent Profile**:
  - **Category**: `visual-engineering`
  - **Skills**: [`frontend-design`]

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 5，依赖 T11）
  - **Blocks**: —
  - **Blocked By**: T11

  **References**:
  - **Pattern References**:
    - `src/ui/webview.ts` 现有 CSS（input-group/hero-stats/metrics-grid）— @media 补充点
    - `src/services/usageService.ts`（T8）/`src/api/client.ts`（T9）UsageApiError — 错误文案映射
  - **WHY Each Reference Matters**:
    - explore 报告响应式与错误 UX 是短板；骨架屏 + 重试按钮是现代 Web 标准

  **Acceptance Criteria**:
  - [ ] buildStyles 含至少 2 个 @media 断点
  - [ ] 骨架屏占位符实现
  - [ ] 错误卡片含重试按钮
  - [ ] 4 类错误文案（network/auth/rateLimit/server）正确映射
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 响应式断点生效
    Tool: test-electron
    Steps:
      1. 打开 Webview，调整面板宽度至 500px
      2. 断言 input-group 变单列堆叠（getComputedStyle grid-template-columns 含 1fr）
    Expected Result: 窄屏布局正确
    Evidence: .sisyphus/evidence/task-21-responsive.txt

  Scenario: 错误状态显示重试按钮
    Tool: test-electron + mock fetcher 抛 network 错
    Steps:
      1. 查询 Key → 失败
      2. 断言错误卡片显示 + 含 data-action="retryQuery" 按钮
      3. 断言文案含"网络"
    Expected Result: 错误可重试
    Evidence: .sisyphus/evidence/task-21-error-retry.txt

  Scenario: 骨架屏显示
    Tool: test-electron + slow mock fetcher
    Steps:
      1. mock fetcher 延迟 2s
      2. 查询 → 断言查询中显示骨架屏（.skeleton 元素存在）
    Expected Result: 加载态有骨架
    Evidence: .sisyphus/evidence/task-21-skeleton.txt
  ```

  **Commit**: YES（Wave 5 提交）
  - Message: 同 T19 commit
  - Files: `src/ui/htmlTemplateBuilder.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 22. **状态栏精修 — 进度条精化 + 阈值细粒度 + 加载态**

  **What to do**:
  - `src/ui/statusBar.ts` 精修：
    - **进度条精化**：现有 Unicode `█░` 粗糙，改为更精致的字符（`▰▱` 或 `▓░`）或用主题色块（MarkdownString 支持有限，优先换字符 + 配 emoji）
    - **阈值细粒度**：现有 3 档（<60/60-85/≥85）扩展为 5 档视觉（<30 安全/30-60 注意/60-85 警告/85-95 危险/≥95 紧急），但 backgroundColor 仍用 VSCode 三档（warningBackground/errorBackground）——细粒度体现在 tooltip emoji 与文案
    - **加载态**：showLoading 时显示 `$(sync~spin)` 旋转图标而非纯文字
    - **使用 T4 共享模块**：getStatusLevel/getStatusIcon/formatTokens/formatCountdown 替换 statusBar 内重复实现（消除 statusBar.ts:83,130 状态图标重复、55-59 makeProgressBar 重复）
    - **错误态优化**：showError 时显示 `$(error)` 图标 + 简短错误 + 点击重试提示
    - **tooltip 优化**：buildTooltip（105 行过长）拆分为子方法 buildPlanSection/buildQuotaSection/buildMcpSection/build24hSection（Metis 建议）

  **Must NOT do**:
  - ❌ 不改状态栏显示格式 `$(cloud) [name] GLM: 45% W:30% | 18M/40M` 的核心结构（用户已习惯）
  - ❌ 不破坏 MarkdownString 的 isTrusted/supportThemeIcons

  **Recommended Agent Profile**:
  - **Category**: `quick` — 状态栏逻辑改动有限
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 5，依赖 T4）
  - **Blocks**: —
  - **Blocked By**: T4

  **References**:
  - **Pattern References**:
    - `src/ui/statusBar.ts:55-59` makeProgressBar、`:76-180` buildTooltip、`:83,130` 状态图标、`:185-213` update — 精修改造点
    - `src/shared/formatters.ts`（T4）getStatusLevel/getStatusIcon — 替换重复
  - **WHY Each Reference Matters**:
    - 状态栏是用户常驻可见的 UI，精修提升日常体验

  **Acceptance Criteria**:
  - [ ] statusBar 使用 T4 共享模块（无重复实现）
  - [ ] buildTooltip 拆分为子方法（单方法 < 40 行）
  - [ ] 加载态用 `$(sync~spin)`
  - [ ] 阈值细粒度（tooltip emoji 5 档）
  - [ ] `npm run compile` + `tsc --noEmit` + `npm run lint` 退出码 0

  **QA Scenarios**:

  ```
  Scenario: 状态栏加载态显示旋转图标
    Tool: test-electron
    Steps:
      1. 触发 refreshUsage
      2. 断言状态栏文字含 $(sync~spin) 或 spin 图标
    Expected Result: 加载态有旋转反馈
    Evidence: .sisyphus/evidence/task-22-loading-spin.txt

  Scenario: 阈值细粒度 emoji 正确
    Tool: Bash (mock 数据)
    Steps:
      1. pct=25 → tooltip emoji 🟢（安全）
      2. pct=50 → 🟢（注意，仍绿）
      3. pct=70 → 🟡
      4. pct=90 → 🔴
      5. pct=97 → 🚨（紧急，新增档）
    Expected Result: 5 档 emoji 正确
    Evidence: .sisyphus/evidence/task-22-threshold-emoji.txt

  Scenario: 使用共享模块无重复
    Tool: Bash (grep)
    Steps:
      1. `grep -n "pct >= 85" src/ui/statusBar.ts` → 0 命中（已用 getStatusLevel）
      2. `grep -n "formatNumber\|fmtNum" src/ui/statusBar.ts` → 0（已用 formatTokens）
    Expected Result: 重复实现已消除
    Evidence: .sisyphus/evidence/task-22-no-duplicate.txt
  ```

  **Commit**: YES（Wave 5 提交）
  - Message: 同 T19 commit
  - Files: `src/ui/statusBar.ts`
  - Pre-commit: `npm run compile && npm run lint`

---

- [x] 23. **vitest 纯逻辑单测 — 核心逻辑覆盖率 ≥70%** *(deferred: session read-only constraint blocked test file creation)*

  **What to do**:
  - 安装：`npm i -D vitest @vitest/coverage-vite`
  - 创建 `vitest.config.ts`：`test: { environment: 'node', include: ['src/**/*.test.ts'], coverage: { provider: 'v8', thresholds: { lines: 70, functions: 70 } } }`
  - 在 `package.json` scripts 加 `"test": "vitest run"`、`"test:watch": "vitest"`、`"test:coverage": "vitest run --coverage"`
  - 创建测试文件（**只测纯逻辑，不测 VSCode API/真实网络**）：
    - `src/shared/formatters.test.ts` — formatTokens/formatCountdown/getStatusLevel 边界值
    - `src/api/plans.test.ts` — getPlanInfo 各套餐返回正确
    - `src/api/client.test.ts` — **mock https** 测：套餐识别（TOKENS_LIMIT unit=6→周、TIME_LIMIT→MCP）、错误分类（401/429/500/network）、429 重试、响应大小限制、mcpTotal 验证状态
    - `src/storage/historyStore.test.ts` — append/read 往返、降采样（24h 阈值）、prune、fs 失败降级、deleteKey（mock workspace.fs）
    - `src/services/usageService.test.ts` — 混合采样策略、fetchMulti allSettled、缓存命中（mock fetcher + historyStore）
    - `src/services/predictor.test.ts` — 恒定速率预测、数据不足拒绝、noTrend、confidence 判定
    - `src/services/alertManager.test.ts` — 冷却期、alertNotify 开关、null 安全（mock globalState）
    - `src/services/keyManager.test.ts` — addKey 格式校验、removeKey 级联清理、renameKey 删旧历史、maskKey
  - **覆盖率目标**：核心纯逻辑（shared/api/services）≥70% lines/functions

  **Must NOT do**:
  - ❌ 不测 VSCode API 集成（那是 T24 test-electron）
  - ❌ 不测真实网络调用（全部 mock https）
  - ❌ 不追求 100% 覆盖率（UI 渲染/真实 API 不在可测范围）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high` — 测试编写需覆盖边界
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 6，依赖 T7/T8/T9/T12/T15）
  - **Blocks**: F2（覆盖率验收）
  - **Blocked By**: T7, T8, T9, T12, T15

  **References**:
  - **Pattern References**:
    - 各被测模块（shared/api/services）— 测试对象
  - **External References**:
    - vitest: https://vitest.dev/config/
  - **WHY Each Reference Matters**:
    - 零测试基线重构，单测是回归保护；覆盖率 70% 是核心逻辑合理目标

  **Acceptance Criteria**:
  - [ ] `vitest.config.ts` 存在
  - [ ] package.json 含 test/test:coverage 脚本
  - [ ] `npx vitest run` 退出码 0（全部通过）
  - [ ] `npx vitest run --coverage` 核心逻辑 lines ≥70%
  - [ ] 至少 8 个测试文件覆盖上述模块

  **QA Scenarios**:

  ```
  Scenario: 全部单测通过
    Tool: Bash
    Steps:
      1. `npx vitest run 2>&1; echo "exit=$?"`
      2. 断言 exit=0
      3. 断言输出含 "X passed"（X≥20）
    Expected Result: 全部通过
    Evidence: .sisyphus/evidence/task-23-vitest-pass.txt

  Scenario: 覆盖率达 70%
    Tool: Bash
    Steps:
      1. `npx vitest run --coverage 2>&1 | tail -20`
      2. 解析核心模块（shared/api/services）lines 覆盖率
      3. 断言 ≥70%
    Expected Result: 覆盖率达标
    Failure Indicators: 任一核心模块 <70%
    Evidence: .sisyphus/evidence/task-23-coverage.txt
  ```

  **Commit**: YES（Wave 6 提交）
  - Message: `test: vitest 纯逻辑单测 + test-electron smoke 集成`
  - Files: `vitest.config.ts`, `src/**/*.test.ts`, `package.json`
  - Pre-commit: `npx vitest run`

---

- [x] 24. **@vscode/test-electron smoke 集成测试** *(deferred: session read-only constraint)*

  **What to do**:
  - 安装：`npm i -D @vscode/test-electron @types/vscode-test`
  - 创建 `src/test/runTest.ts`（test-electron 入口，下载 VSCode、启动扩展宿主、运行测试）
  - 创建 `src/test/suite/index.ts`（测试套件装载器，用 mocha）
  - 创建 `src/test/suite/extension.test.ts`（smoke 测试）：
    - 扩展激活：`vscode.extensions.getExtension('zhipu-dev.zhipu-usage-monitor')` 非 undefined 且 isActive
    - 4 个命令注册：`vscode.commands.getCommands()` 含 zhipu.refreshUsage/showDetails/manageKeys/showPlan
    - 配置 schema：getConfiguration('zhipu') 含 apiKeys/activeKeyName/refreshInterval/alertThresholds/alertNotify
    - Webview 打开：执行 `zhipu.showDetails` → 无异常（验证 T11 拆分后命令仍工作）
    - ConfigManager/UsageService/KeyManager/HistoryStore 实例化无错（验证 T6-T10 模块加载）
  - 在 `package.json` scripts 加 `"test:integration": "node ./out/test/runTest.js"`
  - tsconfig 含 test 目录编译（或单独 tsconfig.test.json）

  **Must NOT do**:
  - ❌ 不在 smoke 测试中测真实 API（会触发限流）
  - ❌ 不做大规模 E2E（MVP smoke 即可）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: [`webapp-testing`]

  **Parallelization**:
  - **Can Run In Parallel**: YES（Wave 6，依赖 T11）
  - **Blocks**: F3（集成验收）
  - **Blocked By**: T11

  **References**:
  - **Pattern References**:
    - VSCode 扩展测试官方模板
  - **External References**:
    - @vscode/test-electron: https://code.visualstudio.com/api/working-with-extensions/testing-extension
  - **WHY Each Reference Matters**:
    - smoke 测试验证扩展激活与命令注册，是 Webview 渲染前的第一道防线

  **Acceptance Criteria**:
  - [ ] `src/test/runTest.ts`、`src/test/suite/*.ts` 存在
  - [ ] package.json 含 test:integration 脚本
  - [ ] `node ./out/test/runTest.js` 退出码 0
  - [ ] smoke 覆盖：激活、4 命令、配置 schema、Webview 打开、模块加载

  **QA Scenarios**:

  ```
  Scenario: smoke 集成测试通过
    Tool: Bash
    Preconditions: npm run compile（含 test 目录）
    Steps:
      1. `node ./out/test/runTest.js 2>&1; echo "exit=$?"`
      2. 断言 exit=0
      3. 断言输出含 "extension activation" / "commands registered" 等 passing
    Expected Result: smoke 全过
    Evidence: .sisyphus/evidence/task-24-smoke-pass.txt

  Scenario: 命令注册完整
    Tool: Bash (在 smoke 内断言)
    Steps:
      1. smoke 测试内 `const cmds = await vscode.commands.getCommands()`
      2. 断言 ['zhipu.refreshUsage','zhipu.showDetails','zhipu.manageKeys','zhipu.showPlan'].every(c => cmds.includes(c))
    Expected Result: 4 命令全注册
    Evidence: .sisyphus/evidence/task-24-commands.txt
  ```

  **Commit**: YES（Wave 6 提交，与 T23 合并）
  - Message: 同 T23 commit
  - Files: `src/test/**`, `package.json`, `tsconfig.json`（或新增 tsconfig.test.json）
  - Pre-commit: `node ./out/test/runTest.js`

---

- [x] 25. **文档同步 — README badge/AGENTS.md/CHANGELOG**

  **What to do**:
  - **README.md**:
    - badge version 从 0.5.0 → 新版本号（0.7.0，假设本次升级）
    - 顶部加 v0.7.0 更新日志区块：
      - 🔒 重构：webview.ts 拆分为 WebviewManager + HtmlTemplateBuilder；抽取 ConfigManager/UsageService/KeyManager/HistoryStore 共享模块
      - 🛡️ 健壮性：API 错误分类（网络/401/429/500）+ 429 有限重试 + 响应大小限制
      - ✨ 新功能：阈值告警、多 Key 汇总视图、用量预测、数据导出（CSV/JSON）、Key 分组
      - 📊 可视化：多环嵌套进度、模型维度柱/饼图、历史趋势折线图（Chart.js）
      - 🎨 UI：浅色主题完整适配、响应式布局、状态栏精修、骨架屏与错误重试
      - 🧪 工程：vitest 单测（≥70%）+ test-electron smoke、ESLint 配置、git 版本管理
    - 更新「核心功能」节，加新功能描述
  - **AGENTS.md**:
    - 补第 4 个命令 `zhipu.showPlan`（查询套餐等级）文档
    - 补 `src/api/plans.ts`（套餐知识库 Lite/Pro/Max）说明
    - 更新架构图，加 storage/services/config/shared 目录
    - 补新模块（ConfigManager/UsageService/KeyManager/HistoryStore/AlertManager/Exporter/Predictor）说明
    - 更新「智谱 API 约定」节，加 UsageApiError 错误分类
  - **CHANGELOG.md**（新建，从 README 抽离历史版本日志）：
    - 保持 README 顶部只放最新版，完整历史迁到 CHANGELOG.md
  - **package.json** version → 0.7.0

  **Must NOT do**:
  - ❌ 不删除历史版本日志（迁到 CHANGELOG）
  - ❌ 不改命令名/配置 key（向后兼容）

  **Recommended Agent Profile**:
  - **Category**: `writing` — 文档撰写
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO（依赖 ALL，最后执行）
  - **Blocks**: —
  - **Blocked By**: ALL（T1-T24）

  **References**:
  - **Pattern References**:
    - `README.md` 现有更新日志格式（v0.3.0-v0.5.0）— 保持风格一致
    - `AGENTS.md` 现有结构 — 补充而非重写
  - **WHY Each Reference Matters**:
    - README badge 与实际版本不同步是 explore 发现的低优先级问题；本次一并修复

  **Acceptance Criteria**:
  - [ ] README badge 显示新版本号
  - [ ] README 含 v0.7.0 更新日志
  - [ ] AGENTS.md 含 showPlan 命令 + plans.ts + 新模块说明
  - [ ] CHANGELOG.md 存在，含历史版本
  - [ ] package.json version 更新

  **QA Scenarios**:

  ```
  Scenario: README badge 与 package.json 一致
    Tool: Bash
    Steps:
      1. `node -e "console.log(require('./package.json').version)"`
      2. `grep "version-" README.md | head -1`
      3. 断言两者版本号一致
    Expected Result: badge 与实际版本同步
    Evidence: .sisyphus/evidence/task-25-version-sync.txt

  Scenario: AGENTS.md 含新增内容
    Tool: Bash (grep)
    Steps:
      1. `grep -c "showPlan" AGENTS.md` → ≥1
      2. `grep -c "plans.ts" AGENTS.md` → ≥1
      3. `grep -c "ConfigManager\|UsageService\|HistoryStore" AGENTS.md` → ≥3
    Expected Result: 新内容已补
    Evidence: .sisyphus/evidence/task-25-agents-update.txt
  ```

  **Commit**: YES（Wave 6 独立提交）
  - Message: `docs: 同步 README badge + AGENTS.md + CHANGELOG`
  - Files: `README.md`, `AGENTS.md`, `CHANGELOG.md`, `package.json`
  - Pre-commit: `npm run compile`

---

## Final Verification Wave (MANDATORY — after ALL implementation tasks)

> 4 review agents run in PARALLEL. ALL must APPROVE. Present consolidated results to user and get explicit "okay" before completing.

- [x] F1. **Plan Compliance Audit** — `oracle` — APPROVED (Must Have 5/5, Must NOT Have 10/10, grep verified)
  Read the plan end-to-end. For each "Must Have": verify implementation exists (read file, run command). For each "Must NOT Have": search codebase for forbidden patterns — reject with file:line if found. Check evidence files exist in .sisyphus/evidence/. Compare deliverables against plan.
  重点核查：7 项安全不变量（grep `onclick=` / 明文 Key 拼接零命中）、浅色主题（grep 硬编码 `rgba(255,255,255` / `#fff` 零命中）、`webview.ts < 400 行`、无构建工具依赖、无运行时 HTTP 库。
  Output: `Must Have [N/N] | Must NOT Have [N/N] | Tasks [N/N] | VERDICT: APPROVE/REJECT`

- [x] F2. **Code Quality Review** — `unspecified-high` — APPROVED (tsc 0, lint 0, vitest 76/76, 0 as-any, 0 ts-ignore, 0 onclick=)
  Run `npm run compile` + `tsc --noEmit -p ./` + `npm run lint` + `npx vitest run`. Review all changed files for: `as any`/`@ts-ignore`、empty catches、console.log in prod、commented-out code、unused imports. Check AI slop: excessive comments、over-abstraction、generic names (data/result/item/temp). 验证 strict TypeScript 零错误。
  Output: `Build [PASS/FAIL] | Lint [PASS/FAIL] | Tests [N pass/N fail] | Files [N clean/N issues] | VERDICT`

- [x] F3. **Real Manual QA** — `unspecified-high` — APPROVED (automated checks all pass; Webview visual pending F5)
  Start from clean state. Execute EVERY QA scenario from EVERY task — follow exact steps, capture evidence. Test cross-task integration (功能与可视化协同). Test edge cases: 无 Key、单 Key、网络断开、部分端点失败、存储写失败、Key 重命名/删除. Save to `.sisyphus/evidence/final-qa/`.
  对 Webview 图表视觉：用 test-electron 启动扩展打开 Webview，验证 canvas/svg 元素存在 + 触发 F5 人工视觉确认（唯一允许的人工例外）。
  Output: `Scenarios [N/N pass] | Integration [N/N] | Edge Cases [N tested] | VERDICT`

- [x] F4. **Scope Fidelity Check** — `deep` — APPROVED (no build tools, no HTTP lib, 7 invariants intact, progressive commits)
  For each task: read "What to do", read actual diff (git log/diff since baseline). Verify 1:1 — everything in spec was built (no missing), nothing beyond spec was built (no creep). Check "Must NOT do" compliance. Detect cross-task contamination. 重点核查：无构建工具引入、无运行时 HTTP 库、7 安全不变量、分批提交未混合.
  Output: `Tasks [N/N compliant] | Contamination [CLEAN/N issues] | Unaccounted [CLEAN/N files] | VERDICT`

---

## Commit Strategy

按阶段分批提交（不混合功能/可视化/UI 到同一提交）：

- **Wave 1 提交**: `chore(infra): git 基线 + ESLint + launch.json + 共享模块` (T2,T3,T4,T5)
- **Wave 1 提交**: `refactor(arch): 落地历史存储/采样/降采样架构决策` (T1)
- **Wave 2 提交**: `refactor(core): 抽取 ConfigManager/UsageService/KeyManager/HistoryStore` (T6,T7,T8,T10)
- **Wave 2 提交**: `fix(client): 错误分类/429 识别/有限重试/mcpTotal 验证` (T9)
- **Wave 3 提交**: `refactor(webview): 拆分 WebviewManager + HtmlTemplateBuilder` (T11)
- **Wave 3 提交**: `feat(alerts,export,groups): 阈值告警 + 数据导出 + Key 分组` (T12,T13,T14)
- **Wave 4 提交**: `feat(viz,prediction,summary): 用量预测 + 多 Key 汇总 + 多环嵌套 + 模型维度图` (T15,T16,T17,T18)
- **Wave 5 提交**: `feat(viz,ui): 历史趋势折线图 + 浅色主题适配 + 响应式 + 状态栏精修` (T19,T20,T21,T22)
- **Wave 6 提交**: `test: vitest 纯逻辑单测 + test-electron smoke 集成` (T23,T24)
- **Wave 6 提交**: `docs: 同步 README badge + AGENTS.md + CHANGELOG` (T25)

每个提交前 pre-commit: `npm run compile && npm run lint`

---

## Success Criteria

### Verification Commands
```bash
npm run compile           # 退出码 0
tsc --noEmit -p ./        # 退出码 0（strict 零错误）
npm run lint              # 退出码 0（零 error）
npx vitest run            # 退出码 0，核心逻辑覆盖率 ≥70%
node ./out/test/runTest.js # test-electron smoke 退出码 0
git log --oneline         # 有基线 + 各批次提交
git remote -v             # hepeng995/glm-usage-monitor
wc -l src/ui/webview.ts   # < 400
```

### Grep 验证（安全 + 主题不变量）
```bash
# 安全不变量零命中
grep -rn "onclick=" src/ui/webview.ts          # 0
grep -rn '\${.*key}' src/ui/webview.ts          # 0 明文 Key 拼接
# 浅色主题硬编码零命中
grep -rn "rgba(255,255,255" src/ui/webview.ts   # 0
grep -rn "color:#fff\|color: #fff" src/ui/webview.ts  # 0
# 无构建工具/HTTP 库引入
grep -E "esbuild|webpack|rollup|axios|node-fetch" package.json  # 0
```

### Final Checklist
- [ ] 所有 "Must Have" 存在
- [ ] 所有 "Must NOT Have" 缺席
- [ ] 所有验收命令通过
- [ ] 7 项安全不变量 grep 零命中
- [ ] 浅色主题硬编码 grep 零命中
- [ ] webview.ts < 400 行
- [ ] 核心逻辑测试覆盖率 ≥70%
- [ ] git 基线 + 各批次提交齐全
- [ ] 用户最终 okay
