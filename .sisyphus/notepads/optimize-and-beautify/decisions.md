# Architectural Decisions (from Metis + Prometheus planning)

## 存储层（T1/T7）
- **历史数据存 globalStorageUri JSONL 文件**，非 globalState（容量/性能风险：5Key×7天≈20MB 逼 globalState 上限，高频写卡顿）
- 按 Key 分文件：`globalStorageUri/history/{sanitize(key)}.jsonl`
- **降采样**：逐点保留 24h + 小时聚合保留 7 天（防容量爆炸）
- **容量保护**：单文件 >5000 行触发 prune；写入失败 try-catch 降级为仅内存 + OutputChannel 日志，不阻断刷新

## 多 Key 采样策略（T1/T8）
- **混合策略**（避免 429）：
  - 激活 Key：复用定时刷新（refresh）时采样写入历史
  - 非激活 Key：用户在 Webview 主动查询（query）时采样写入
  - 其他 refresh 不写入（避免无谓 IO）
- 不轮询所有 Key（会触发智谱 429 限流）

## 预测算法（T15）
- **简单线性外推**（最小二乘），非 ARIMA/ML
- **诚实标注不确定性**：UI 显著"仅供参考"+ confidence（low/medium）
- **数据不足（<6 点）拒绝预测**（返回 insufficient），不强行输出
- 用量下降（重置后斜率≤0）返回 noTrend，不输出荒谬的"永不耗尽"

## mcpTotal 字段（T9）—— CRITICAL GATE
- `client.ts:156` `mcpTotal = limit.usage` 疑似 bug，但 **TIME_LIMIT 语义可能不同于 TOKENS_LIMIT**
- **不可盲改**：gate 在「用户提供真实 TIME_LIMIT API 响应样本」
- 无样本 → 只加 `// TODO(api-verify)` 注释，不改逻辑
- 有样本 → 根据样本修正字段

## Chart.js 注入（T17）
- Chart.js v4 UMD minified（~200KB）下载到 `src/ui/vendor/chart.umd.min.js`
- **内联注入** buildScript()（读文件内容作为字符串），非 CDN、非 bundle
- 符合"允许轻量库注入 Webview"+"禁止构建工具"边界

## webview.ts 拆分边界（T11）—— CRITICAL
- **仅拆 TS 侧**：WebviewManager（生命周期+消息路由）+ HtmlTemplateBuilder（HTML 生成）
- **前端裸 JS 保持单文件内联**（在 buildScript() 单一字符串内）——因禁止构建工具，前端无法模块化
- 目标：webview.ts < 400 行

## 阈值告警（T12）
- statusbar 颜色强化默认开（已有）
- 弹窗告警默认关（alertNotify=false，避免骚扰）
- 弹窗带 30 分钟冷却（ALERT_COOLDOWN_MS），存 globalState（小数据 OK）
- "不再提醒"按钮持久化关闭 alertNotify

## 数据导出（T13）
- MVP：所有 Key 最新快照 CSV（**带 UTF-8 BOM 防 Excel 中文乱码**）+ JSON
- 不导出明文 Key（只 maskedKey 或不导）
- 不导出历史（MVP）
