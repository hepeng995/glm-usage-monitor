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
