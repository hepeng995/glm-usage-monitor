# Issues & Gotchas

## 安全不变量（7 项，美化/重构时绝不可破坏）
1. **API Key 永不进 Webview**：只传 {name, maskedKey, isActive}（webview.ts sendKeyList）
2. **禁止内联 onclick**：用 data-action + 事件委托（webview.ts:475-492 的 #keyList click 监听）
3. **escapeHtml（esc 函数）**：所有拼进 HTML 的用户输入（Key 名）必须过 esc()
4. **dataset.name 遍历定位 DOM**：不用 querySelector 选择器拼接（防注入）
5. **查询只传 name**：前端查询只发 name，扩展侧 handleQueryKey 反查真实 Key
6. **maskKey 脱敏**：前4...后4（依赖 id.secret 格式）
7. **enableScripts:true，无 CSP nonce，无 localResourceRoots**

## 护栏（MUST NOT）
- ❌ 引入构建工具（esbuild/webpack/rollup）
- ❌ 引入运行时 HTTP 库（axios/node-fetch）—— 保持原生 https
- ❌ 改扩展 ID / 发布者 / engines.vscode（^1.85.0）
- ❌ 做 CI/CD（保持手动 vsce）
- ❌ 做 i18n（保持中文）
- ❌ 为假设性未来需求过度抽象
- ❌ 5 功能 + 4 可视化 + UI 混在同一提交（分批）
- ❌ 盲改 mcpTotal

## 项目事实
- 当前版本 0.6.0（README badge 还写 0.5.0，T25 修复）
- publisher: zhipu-dev，extension ID: zhipu-dev.zhipu-usage-monitor
- package.json repository.url 是占位错误（zhipu-dev/zhipu-usage-monitor）→ T2 改为 hepeng995/glm-usage-monitor
- 4 个命令：zhipu.refreshUsage / showDetails / manageKeys / showPlan（showPlan 未在 AGENTS.md 记录）
- 存在 src/api/plans.ts（套餐知识库，AGENTS.md 未记录）
- ESLint 脚本存在但未安装，无 .eslintrc
- 无 .vscode/launch.json
- package-lock.json 被 .gitignore 忽略（反标准，T2 修复）
- strict TypeScript，禁止 as any / @ts-ignore

## Webview 图表视觉验收
- 唯一允许的人工验收例外（无标准自动化截图路径）
- 用 test-electron 启动扩展 + 结构验证（canvas/svg 元素存在）+ F5 人工视觉确认

## 编译/验证命令
- `npm run compile`（tsc -p ./）
- `tsc --noEmit -p ./`（strict 检查）
- `npm run lint`（eslint，T3 后可用）
- `npx vitest run`（T23 后可用）
- `node ./out/test/runTest.js`（T24 后可用）

## ⚠️ 环境问题：D 盘磁盘满（CRITICAL for npm commands）
- D 盘（npm cache 在 `D:\SoftWare\nodejs\node_cache`）已满（0 GB free）
- 所有 npm/npx 命令因写 debug log 失败报 ENOSPC
- **解决**：每个 npm/npx 命令前设 `$env:npm_config_cache="F:\npm-tmp-cache"; $env:TMP="F:\npm-tmp"; $env:TEMP="F:\npm-tmp"`
- **tsc 验证绕开 npm**：用 `node node_modules/typescript/bin/tsc -p ./`（不走 npm，不受影响）
- 后续任务传给 subagent 时必须包含此环境变量指令

## ESLint 版本决策（T3）
- eslint@10 仅支持 flat config，不兼容 .eslintrc.json
- 降级到 eslint@8.57.1（最后支持 .eslintrc.json 的版本）
- @typescript-eslint/*@8.65.0 兼容 eslint^8.57.0

## formatTokens 格式变更（T4）
- 原 statusBar.formatNumber 用 toFixed(1)（18.0M），新 formatTokens 用 toFixed(0)（18M，更紧凑）
- B 保留 toFixed(1)（1.2B）
- T22（状态栏精修）需注意此变化会反映到状态栏显示
