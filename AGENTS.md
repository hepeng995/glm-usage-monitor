# AGENTS.md

面向 OpenCode 会话的仓库导航。仅记录「不看代码很难猜到」的事实，通用约定不写。

## 这是什么

VS Code 扩展（TypeScript / Node），在状态栏实时监控智谱 AI（BigModel.cn）API 用量。中文项目，UI 文案、命令名、注释均为中文——改动时保持语言一致。

## 开发命令

```bash
npm install          # 仓库不含 node_modules，必须先装（devDeps 含 tailwindcss，UI 样式编译依赖它）
npm run compile      # tsc -p ./ + 复制 Chart.js 到 out/ui/vendor/ + build:css（Tailwind 编译 out/ui/tw.css）
npm run build:css    # tailwindcss -i src/ui/tw.css -o out/ui/tw.css --minify（单独重跑样式）
npm run watch        # tsc -watch，配合 VS Code「Extension Development Host」调试
npm run lint         # eslint src --ext ts（已内置 .eslintrc.json）
npm run test         # vitest run（纯逻辑单测，无 VSCode 依赖，秒级完成）
npm run test:integration  # @vscode/test-electron（需下载 VSCode，首次约 200MB，CI/D 盘满会失败）
```

- 入口：`./out/extension.js`（由 `src/extension.ts` 编译），`activationEvents: ["onStartupFinished"]`，IDE 启动即激活。
- **v0.10 起 Webview 样式为 Tailwind v4 编译期产物**：`src/ui/tw.css`（shadcn token → `--vscode-*` 映射）经 build:css 生成 `out/ui/tw.css`，htmlTemplateBuilder 模块加载时读取内联到 `<style>`（在语义层之后，工具类可覆盖）。工具类写在 TS 模板字符串里，`@source "../**/*.ts"` 扫描提取；运行时无 CDN/外部资源，安全约束不变。改样式后必须重跑 `npm run compile`（只跑 tsc 时 Tailwind 产物缺失会降级为基础观感）。
- **两类测试**：
  - **单元测试（vitest）**：`src/**/*.test.ts`，纯逻辑（格式化/套餐库/预测/存储/Key 管理），无 vscode 运行时依赖，由 `npm run test` 触发。`tsconfig.json` 已排除 `*.test.ts`，不影响 compile 产物。
  - **集成测试（test-electron）**：`src/test/suite/extension.test.ts`，仅 smoke 级（扩展激活 + 4 个命令注册），需下载独立 VSCode，由 `npm run test:integration` 触发。CI/离线环境跳过。
- 打包产物 `*.vsix` 已提交到仓库根（如 `zhipu-usage-monitor-0.5.0.vsix`）。打包规则见 `.vscodeignore`（`src/`、`tsconfig.json`、`*.map` 等都被排除）。
- `package-lock.json` 被 `.gitignore` 忽略（非默认行为，改动依赖时注意）。

## 架构（v0.7.0 服务化分层）

`extension.ts` 在 `activate` 中实例化 7 个服务并依赖注入，避免全局可变状态；UI 层只消费服务接口。

```
src/extension.ts              ← 入口：依赖注入 + 注册 4 个命令 + 配置监听 + 定时刷新
src/api/
  client.ts                   ← 唯一对外 HTTP 客户端（原生 https，无 axios）
  plans.ts                    ← Coding Plan 套餐知识库（Lite/Pro/Max 静态详情，唯一事实源）
  types.ts                    ← 所有 API 响应/配置类型
src/config/
  configManager.ts            ← ConfigManager：封装所有 zhipu.* 配置读写 + clamp + 监听
src/services/
  usageService.ts             ← UsageService：用量获取 + 30s 缓存 + 历史采样（混合策略）
  keyManager.ts               ← KeyManager：Key CRUD + 级联清理（缓存/历史），明文 key 不出本类
  predictor.ts                ← Predictor：线性外推耗尽时间预测（estimate/noTrend/insufficient）
  alertManager.ts             ← AlertManager：阈值告警（30min 冷却 + 可选通知）
  exporter.ts                 ← Exporter：历史数据导出（CSV/JSON）
src/storage/
  historyStore.ts             ← HistoryStore：JSONL 时序存储 + 降采样（24h 逐点 / 7d 小时桶）
src/shared/
  constants.ts                ← 阈值/保留策略/默认上限等共享常量
  formatters.ts               ← 统一格式化（formatTokens / formatCountdown / getStatusLevel）
src/ui/
  statusBar.ts                ← 状态栏（Markdown tooltip + 颜色告警）
  webviewManager.ts           ← WebviewManager：Webview 面板生命周期 + postMessage 路由
  htmlTemplateBuilder.ts      ← HtmlTemplateBuilder：内联 HTML/CSS/JS 模板生成（Tailwind 产物 + shadcn 语义组件层）
  tw.css                      ← Tailwind v4 入口：shadcn token 映射 --vscode-*（build:css 编译为 out/ui/tw.css）
  dashboardRenderer.ts        ← v8 单屏看板渲染器（buildDashboard 纯函数，前端契约钩子见文件头注释）
  vendor/chart.umd.min.js     ← Chart.js 打包产物（compile 时复制到 out/ui/vendor/）
src/test/                     ← test-electron 集成测试入口与 smoke 套件
```

### 模块职责要点

- **ConfigManager**：每个读方法内部 `refresh()` 重取配置快照；写方法用 `ConfigurationTarget.Global`；`getRefreshInterval` 做 clamp（≤0→1, ≥60→60, 缺失→5）。
- **UsageService**：`fetchAndRecord(name, key, source)` 是唯一入口——命中 30s 缓存直接返回；未命中走 fetcher；当 name === 激活 Key 时写历史（激活 Key 复用定时刷新采样，非激活 Key 在 Webview 查询时采样）。
- **KeyManager**：安全不变量——`listKeys()` 只返回 `maskedKey`，明文 key 永不出本类；`removeKey/renameKey` 必须级联清理（`cacheInvalidator` + `historyStore.deleteKey`）；`renameKey` MVP 直接删旧历史，不迁移。
- **HistoryStore**：按 Key 分文件 `{baseDir}/history/{sanitizeKey(key)}.jsonl`，每行一条 JSON 快照；同 Key append 通过 Promise chain 串行化；`read` 范围 ≤24h 逐点，>24h 按小时桶聚合（每桶取最后一个点）。
- **Predictor**：最小二乘线性回归；点数 <6 或过滤 0 后 <6 返回 `insufficient`；斜率 ≤0 返回 `noTrend`；外推到 100% 给 `estimate`（必带 `confidence: low|medium`，UI 应显著标注"仅供参考"）。
- **AlertManager**：30min 冷却防重复打扰；阈值取自 `ConfigManager.getAlertThresholds`（默认 60/85）；`alertNotify=false`（默认）时仅状态栏变色。
- **Exporter**：从 HistoryStore 读全部 Key 历史，转 CSV/JSON；明文 key 不入导出。
- **WebviewManager**：面板单例（`show()` 复用同一 panel）；`onDidReceiveMessage` 路由到 KeyManager/UsageService/Exporter；刷新面板走增量 DOM 更新而非全量重建（保留查询结果）。
- **HtmlTemplateBuilder**：纯函数式 HTML 生成；接收预处理后的安全数据（无明文 key），输出内联 HTML/CSS/JS 单文件字符串。

四个命令（命令面板 `Ctrl+Shift+P`）：
- `zhipu.refreshUsage` — 刷新状态栏用量（走 UsageService 缓存）
- `zhipu.showDetails` / `zhipu.manageKeys` — 都打开同一个 Webview 面板
- `zhipu.showPlan` — 查询当前激活 Key 的套餐等级（Lite/Pro/Max），命中本地知识库弹 InformationMessage

五个配置项（`zhipu.*`）：
- `apiKeys`（`{name,key,group?}[]`）— Key 列表
- `activeKeyName`（string）— 当前激活的 Key 名
- `refreshInterval`（1–60 分钟，默认 5）
- `alertThresholds`（`{warning=60, error=85}`）— 状态栏变色 + 告警阈值
- `alertNotify`（boolean，默认 false）— 达到阈值是否弹 VSCode 通知

## 智谱 API 约定（易踩坑）

`src/api/client.ts` 是事实来源：

- **Base URL**：`https://open.bigmodel.cn`
- **三个端点**：`/api/monitor/usage/quota/limit`、`/api/monitor/usage/model-usage`、`/api/monitor/usage/tool-usage`（后两者带 `startTime`/`endTime` 查询参数，格式 `yyyy-MM-dd HH:00:00`，URL-encoded）。
- **认证头是 `Authorization: <apiKey>`，没有 `Bearer` 前缀**。改了就全挂。
- **API Key 格式 `id.secret`**，靠 `.` 分两段（`maskKey()` 依赖此格式）。
- **套餐识别**（`parseQuotaData` 纯函数，2026-08-14 线上核实）：
  - `TOKENS_LIMIT` + `unit === 6` → 周限额（Coding Plan 新套餐独有）
  - `TOKENS_LIMIT` + 其他/无 `unit` → 5 小时滚动窗口
  - `TIME_LIMIT` → MCP 月度配额
  - 老套餐只有 1 个 `TOKENS_LIMIT`；新套餐有 2 个。代码必须同时兼容。
- **2026-08 积分制（数据准确度核心事实，勿回退）**：
  - 现行 `TOKENS_LIMIT` 项**只返回 `percentage` + `nextResetTime`**，无 usage/total 绝对值；percentage 按积分计算。
  - 绝对积分额度由 `plans.ts` 知识库推导（官方文档：Lite 2,000/5h·10,000/周；Pro 12,000·60,000；Max 28,000·140,000）。未知套餐时绝对值留 `undefined`，**绝不再用 40M Token 兜底编造**（`DEFAULT_TOKEN_LIMIT` 已删除）。
  - 老格式若返回 `usage`/`currentValue`：语义是 `usage=总量`、`currentValue=已用`（社区样本 cross-check：percentage≈currentValue/usage×100），**不是"usage=已用"**。
  - `TIME_LIMIT`（MCP）：`usage=总量`、`currentValue=已用`、`remaining=剩余次数`、`usageDetails` 三工具明细（search-prime/web-reader/zread）。
  - `model-usage` 端点已改版：`modelUsageList` 消失，改为 `modelDataList`（`modelName` + 按小时桶 `tokensUsage[]` 数组）。每模型 24h 精确值 = 小时桶求和；条目自带的 `totalTokens` 可能混入查询窗口外的累计（实测 GLM-5.2 totalTokens=6.5M 而窗口内仅 51K），只作数组缺失时的兜底。新格式无每模型调用次数。
  - `tool-usage` 端点字段未变（totalNetworkSearchCount/totalWebReadMcpCount），另新增 toolSummaryList 中文名等可忽略字段。
  - 解析逻辑已抽为纯函数 `parseQuotaData` / `parseModelUsageList`，单测夹具即线上实测响应（`client.test.ts`）。
- 三个端点用 `Promise.all` 并行，单个失败吞掉返回 `null`；**三者全失败才抛错**。

## Webview 安全不变量（v0.5.0 加固，勿破坏）

`src/ui/webviewManager.ts`，改 Webview 必读：

1. **API Key 永不进入 Webview**。传给前端的只有 `{ name, maskedKey, isActive }`（`sendKeyList()`）。查询时前端只回传 `name`，由扩展侧 `handleQueryKey()` 反查真实 Key 发请求。
2. **禁止内联 `onclick`**。用 `data-action` + 事件委托（`#keyList` 的 click 监听里 `e.target.closest('[data-action]')`）。新增按钮必须走这套。
3. 任何拼进 HTML 的用户输入（Key 名）必须过 `escapeHtml()`。
4. Webview HTML/CSS/JS **全部内联在 `getHtml()` 模板字符串里**，没有外部资源；只开了 `enableScripts: true`，无 CSP nonce。
5. 查询结果有 30 秒缓存（`CACHE_TTL_MS`，按 name 存在 `queryCache`），刷新面板走增量 DOM 更新，不要全量重建 HTML（会丢查询结果）。

## 状态栏阈值（`statusBar.ts`）

颜色取 5h 与周限额百分比的 **max**：< 60 绿、60–85 黄（`warningBackground`）、≥ 85 红（`errorBackground`）。显示格式：`$(cloud) [name] GLM: 45% W:30% | 280/28,000分`（尾部积分 used/total 由套餐知识库推导，未知套餐时省略）。

## TypeScript 配置

`tsconfig.json`：`strict: true`、`target: ES2022`、`module: commonjs`、`outDir: out`、`rootDir: src`、`sourceMap: true`。禁止用 `as any` / `@ts-ignore` 绕过类型——strict 模式下编译会直接暴露问题，应该正面修。

## 不要混淆的东西

- **`combined-statusline.ps1` 是独立外部工具**，不属于扩展：它调 `npx @wangjs-jacky/glm-coding-plan-statusline@latest` + `ccline.exe`，并从 VS Code `settings.json` 用正则读 **`zhipu.apiKey`（单数，旧字段）**——而扩展实际配置是 `zhipu.apiKeys`（复数数组）。改扩展配置不会影响该脚本，反之亦然。
- `.spec-workflow/` 只有空模板目录，没有实际 spec/steering 文档。
- README 里有大段历史版本更新日志（v0.3.0–v0.4.5），**当前事实以代码为准**，README 与代码不一致时信代码。

## 提交/发布

仓库非 git 仓库（`git init` 也未做）。发布流程：本地 `npm run compile` → 用 `vsce package`（需全局安装 `@vscode/vsce`）生成 `.vsix` → 提交 vsix 到仓库 + GitHub Releases。无 CI。
