# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> 仓库另有 `AGENTS.md`，是更详尽的仓库导航（事实来源）；本文件为其精炼版，面向 Claude Code 高频操作。两者冲突时以 `AGENTS.md` + 代码为准。

## 项目概览

VS Code 扩展（TypeScript / Node），在状态栏实时监控智谱 AI（BigModel.cn）API 用量（5 小时 Token 配额、周限额、MCP 月度配额）。**中文项目**——UI 文案、命令标题、代码注释均为中文，改动时保持语言一致。

## 开发命令

```bash
npm install          # 仓库不含 node_modules，必须先装
npm run compile      # tsc -p ./  → 输出到 out/
npm run watch        # tsc -watch，配合 VS Code「Extension Development Host」调试（F5）
npm run lint         # eslint src --ext ts（仓库内无 .eslintrc，可能依赖默认/全局配置）
```

- 入口 `./out/extension.js`（由 `src/extension.ts` 编译）；`activationEvents: ["onStartupFinished"]`，IDE 启动即激活。
- **无任何测试套件**。验证方式：`npm run compile` 通过 + 按 F5 启动 Extension Host，手动点状态栏 / 打开 Webview。
- 打包：`vsce package`（需全局安装 `@vscode/vsce`）生成 `.vsix`；打包排除规则见 `.vscodeignore`（`src/`、`tsconfig.json`、`**/*.map`、`*.vsix` 等均排除）。无 CI。

## 架构（三层，文件少）

```
src/extension.ts          ← 入口：注册 3 个命令、配置监听、定时刷新（setInterval）
src/api/
  client.ts               ← 唯一对外 HTTP 客户端（原生 https，无 axios）
  types.ts                ← 所有 API 响应/配置类型
src/ui/
  statusBar.ts            ← 状态栏（Markdown tooltip + 颜色告警）
  webview.ts              ← Webview 面板（HTML/CSS/JS 全部内联在 getHtml() 单文件）
```

- **三个命令**（命令面板 `Ctrl+Shift+P`）：`zhipu.refreshUsage`、`zhipu.showDetails`、`zhipu.manageKeys`（后两者都打开同一个 Webview 面板）。
- **三个配置项**（`zhipu.*`）：`apiKeys`（`{name,key}[]`）、`activeKeyName`（string）、`refreshInterval`（1–60 分钟，默认 5）。
- 数据流：`extension.ts` 的 `refreshUsage()` 拉取激活 Key 的数据 → 更新状态栏；Webview 面板则自行管理查询（前端只回传 `name`，扩展侧反查真实 Key）。

## 智谱 API 约定（易踩坑，事实来源 `src/api/client.ts`）

- **Base URL**：`https://open.bigmodel.cn`。三个端点：`/api/monitor/usage/quota/limit`、`/api/monitor/usage/model-usage`、`/api/monitor/usage/tool-usage`（后两者带 `startTime`/`endTime`，格式 `yyyy-MM-dd HH:00:00`，URL-encoded）。
- **认证头是 `Authorization: <apiKey>`，没有 `Bearer` 前缀**——改了就全挂。
- **API Key 格式 `id.secret`**，靠 `.` 分两段（`maskKey()` 依赖此格式）。
- **套餐识别**（在 `fetchUsageData` 的循环里）：
  - `TOKENS_LIMIT` + `unit === 6` → 周限额（Coding Plan 新套餐独有）
  - `TOKENS_LIMIT` + 其他/无 `unit` → 5 小时滚动窗口
  - `TIME_LIMIT` → MCP 月度配额
  - 老套餐只有 1 个 `TOKENS_LIMIT`；新套餐有 2 个。代码必须同时兼容。
- 三个端点用 `Promise.all` 并行，单个失败吞掉返回 `null`；**三者全失败才抛错**。
- `DEFAULT_TOKEN_LIMIT = 40_000_000`（API 没返回 total 时的兜底）。

## Webview 安全不变量（v0.5.0 加固，勿破坏）

改 `src/ui/webview.ts` 必读：

1. **API Key 永不进入 Webview**。传给前端的只有 `{ name, maskedKey, isActive }`（`sendKeyList()`）。查询时前端只回传 `name`，由扩展侧 `handleQueryKey()` 反查真实 Key 发请求。
2. **禁止内联 `onclick`**。用 `data-action` + 事件委托（`#keyList` 的 click 监听里 `e.target.closest('[data-action]')`）。新增按钮必须走这套。
3. 任何拼进 HTML 的用户输入（Key 名）必须过 `escapeHtml()`。
4. Webview HTML/CSS/JS **全部内联在 `getHtml()` 模板字符串里**，无外部资源；只开了 `enableScripts: true`，无 CSP nonce。
5. 查询结果有 30 秒缓存（`CACHE_TTL_MS`，按 name 存在 `queryCache`），刷新面板走增量 DOM 更新，不要全量重建 HTML（会丢查询结果）。

## 状态栏阈值（`statusBar.ts`）

颜色取 5h 与周限额百分比的 **max**：< 60 绿、60–85 黄（`statusBarItem.warningBackground`）、≥ 85 红（`statusBarItem.errorBackground`）。显示格式：`$(cloud) [name] GLM: 45% W:30% | 18M/40M`。

## TypeScript 配置

`tsconfig.json`：`strict: true`、`target: ES2022`、`module: commonjs`、`outDir: out`、`rootDir: src`、`sourceMap: true`。禁止用 `as any` / `@ts-ignore` 绕过类型——strict 模式下编译会直接暴露问题，应正面修。

## 不要混淆的东西

- **`combined-statusline.ps1` 是独立外部工具，不属于扩展**：它调 `npx @wangjs-jacky/glm-coding-plan-statusline@latest` + `ccline.exe`，并从 VS Code `settings.json` 用正则读 **`zhipu.apiKey`（单数，旧字段）**——而扩展实际配置是 `zhipu.apiKeys`（复数数组）。改扩展配置不会影响该脚本，反之亦然。
- `package-lock.json` 被 `.gitignore` 忽略（非默认行为，改动依赖时注意）。
- 仓库**非 git 仓库**（`git init` 也未做）；`*.vsix` 已提交到仓库根。
- README 里有大段历史版本更新日志（v0.3.0–v0.4.5），**当前事实以代码为准**，README 与代码不一致时信代码。
