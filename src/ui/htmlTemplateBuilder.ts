/**
 * Webview HTML 模板构建器（从 webview.ts 剥离）
 *
 * 职责：生成 Webview 面板的完整 HTML 字符串（含内联 CSS + 内联 JS）。
 * 纯函数模块，无 vscode 依赖，无状态，输入固定（PLAN_COMMON 常量）→ 输出 HTML。
 *
 * 安全不变量（v0.5.0 加固，迁移自 webview.ts，勿破坏）：
 *   1. API Key 永不进 HTML（本模块完全不接触明文 Key）
 *   2. 禁止内联 onclick：前端 JS 用 data-action + 事件委托（见 buildScript）
 *   3. escapeHtml（前端 esc 函数）用于所有拼进 HTML 的用户输入
 *   4. dataset.name 遍历定位 DOM，杜绝选择器字符串拼接
 *   5. 查询只传 name（前端 queryKey 消息只发 name）
 *   6. enableScripts:true，无 CSP nonce（由 WebviewManager 创建面板时设置）
 *
 * 前端 JS 保持单文件内联：buildScript() 返回单一字符串，
 * 嵌入 <script> 标签内，禁止拆为多文件（无构建工具约束）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { PLAN_COMMON } from '../api/plans';

/**
 * Chart.js v4 UMD 源码（构建期一次性读取，内联到 buildScript()）。
 *
 * 路径解析：__dirname 在编译后指向 out/ui/，源码期 vendor 文件在 src/ui/vendor/。
 * 为兼容两种场景，尝试两个路径：
 *   1. out/ui/vendor/chart.umd.min.js（编译产物，由 .vscodeignore 规则决定是否拷贝）
 *   2. src/ui/vendor/chart.umd.min.js（源码相对路径，开发/编译都可用）
 *
 * 读取失败时返回空串（Chart 功能降级，前端 try/catch 包裹使用处）。
 */
function loadChartJsInline(): string {
    const candidates = [
        path.join(__dirname, 'vendor', 'chart.umd.min.js'),
        path.join(__dirname, '..', '..', 'src', 'ui', 'vendor', 'chart.umd.min.js'),
    ];
    for (const p of candidates) {
        try {
            const code = fs.readFileSync(p, 'utf8');
            if (code && code.length > 1000) return code;
        } catch {
            // 继续尝试下一个候选路径
        }
    }
    return '';
}

/** 缓存 Chart.js 源码（模块级，避免每次 buildHtml 都读文件） */
const CHART_JS_CODE = loadChartJsInline();

/**
 * Dashboard Renderer 编译产物（构建期一次性读取，内联到 buildScript()）。
 *
 * 路径解析：__dirname 在编译后指向 out/ui/，dashboardRenderer.ts 由 tsc 编译为
 * 同目录的 dashboardRenderer.js（CommonJS 模块）。本函数只读编译产物——源码 TS 文件
 * 无法被前端 <script> 直接执行，因此依赖 npm run compile 已完成。
 *
 * 读取失败时返回空串（前端 buildDashboard 不可用，看板渲染降级——控制台报错）。
 *
 * 同 loadChartJsInline，刻意保留 try/catch + 候选路径策略，避免硬编码绝对路径。
 */
function loadDashboardRendererInline(): string {
    const candidates = [
        path.join(__dirname, 'dashboardRenderer.js'),
    ];
    for (const p of candidates) {
        try {
            const code = fs.readFileSync(p, 'utf8');
            if (code && code.length > 100) return code;
        } catch {
            // 继续尝试下一个候选路径
        }
    }
    return '';
}

/** 缓存 Dashboard Renderer 编译产物（模块级，避免每次 buildHtml 都读文件） */
const DASHBOARD_RENDERER_CODE = loadDashboardRendererInline();

/**
 * 构建完整的 Webview HTML 文档。
 *
 * 组装顺序：DOCTYPE + head(含内联 CSS) + body(含结构 + 内联 JS)。
 * 所有资源内联，无外部依赖（符合"禁止构建工具/CDN"约束）。
 */
export function buildHtml(): string {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>智谱用量监控</title>
    <style>
${buildStyles()}
    </style>
</head>
<body>
${buildBody()}
    <script>
${buildScript()}
    </script>
</body>
</html>`;
}

/**
 * 构建内联 CSS（毛玻璃 + 动画 + 响应式 grid）。
 * 返回不带 <style> 标签的纯 CSS 文本（由 buildHtml 包裹）。
 */
function buildStyles(): string {
    return `
        :root {
            --primary: var(--vscode-focusBorder, #007acc);
            --bg: var(--vscode-editor-background);
            --fg: var(--vscode-foreground);
            --glass-bg: color-mix(in srgb, var(--vscode-foreground) 4%, transparent);
            --glass-border: color-mix(in srgb, var(--vscode-foreground) 10%, transparent);
            --glass-shadow: 0 8px 32px 0 color-mix(in srgb, var(--vscode-foreground) 15%, transparent);
            --success: #2ea043;
            --warning: #dbab09;
            --danger: #f85149;
            --card-radius: 16px;
        }

        /* 基础设置 */
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            font-family: var(--vscode-font-family, 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif);
            color: var(--fg);
            background: var(--bg);
            overflow-x: hidden;
            padding: 40px 24px;
            line-height: 1.5;
            -webkit-font-smoothing: antialiased;
        }

        /* 背景渲染：动态 Mesh Gradient 弥散效果 */
        .mesh-bg {
            position: fixed;
            top: 0; left: 0; width: 100vw; height: 100vh;
            z-index: -1;
            background: var(--bg);
            background-image:
                radial-gradient(at 10% 20%, color-mix(in srgb, var(--vscode-focusBorder) 8%, transparent) 0px, transparent 50%),
                radial-gradient(at 90% 10%, color-mix(in srgb, var(--success) 5%, transparent) 0px, transparent 40%),
                radial-gradient(at 50% 90%, color-mix(in srgb, var(--warning) 4%, transparent) 0px, transparent 50%);
            filter: blur(80px);
        }

        .container { max-width: 800px; margin: 0 auto; }

        /* 顶部标题区 */
        .header { text-align: center; margin-bottom: 48px; animation: fadeInDown 0.8s cubic-bezier(0.16, 1, 0.3, 1); }
        .header h1 {
            font-size: 32px; font-weight: 800; letter-spacing: -1px; margin-bottom: 12px;
            background: linear-gradient(135deg, var(--fg) 30%, var(--vscode-descriptionForeground) 100%);
            -webkit-background-clip: text; -webkit-text-fill-color: transparent;
        }
        .header p { font-size: 15px; opacity: 0.5; font-weight: 400; }

        /* 毛玻璃控制卡片 */
        .glass-card {
            background: var(--glass-bg);
            backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
            border: 1px solid var(--glass-border);
            border-radius: var(--card-radius);
            box-shadow: var(--glass-shadow);
            padding: 24px; margin-bottom: 32px;
            transition: transform 0.3s ease, box-shadow 0.3s ease;
        }
        .glass-card:hover { border-color: color-mix(in srgb, var(--vscode-foreground) 15%, transparent); }

        .input-group { display: grid; grid-template-columns: 1fr 2fr auto; gap: 12px; align-items: center; }

        input {
            width: 100%; padding: 12px 16px;
            background: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 10px; color: var(--vscode-input-foreground); font-size: 14px;
            transition: all 0.2s; font-family: inherit;
        }
        input:focus {
            outline: none; border-color: var(--primary);
            background: var(--vscode-input-background);
            box-shadow: 0 0 0 3px color-mix(in srgb, var(--vscode-focusBorder) 10%, transparent);
        }

        /* 按钮美化 */
        .btn {
            padding: 10px 20px; border-radius: 10px; font-size: 14px; font-weight: 600;
            cursor: pointer; transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
            border: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
        }
        .btn:active { transform: scale(0.96); }
        .btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-primary { background: var(--primary); color: var(--vscode-button-foreground); box-shadow: 0 4px 15px color-mix(in srgb, var(--vscode-focusBorder) 25%, transparent); }
        .btn-primary:hover:not(:disabled) { filter: brightness(1.1); transform: translateY(-2px); box-shadow: 0 6px 20px color-mix(in srgb, var(--vscode-focusBorder) 35%, transparent); }
        .btn-secondary { background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent); color: var(--fg); border: 1px solid var(--glass-border); }
        .btn-secondary:hover:not(:disabled) { background: color-mix(in srgb, var(--vscode-foreground) 10%, transparent); transform: translateY(-1px); }

        /* 卡片操作行（导出按钮等） */
        .card-actions { margin-top: 14px; display: flex; justify-content: flex-end; }

        /* Key 分组（多 Key 时按 group 字段折叠） */
        .key-group { margin-bottom: 16px; }
        .group-header {
            display: flex; align-items: center; gap: 8px;
            padding: 10px 16px; margin-bottom: 12px;
            background: color-mix(in srgb, var(--vscode-foreground) 4%, transparent);
            border: 1px solid var(--glass-border);
            border-radius: 10px;
            cursor: pointer; user-select: none;
            transition: background 0.2s ease;
        }
        .group-header:hover { background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent); }
        .group-toggle { font-size: 12px; display: inline-block; transition: transform 0.2s ease; }
        .group-name { font-weight: 700; font-size: 14px; }
        .group-count { opacity: 0.5; font-size: 12px; }
        .group-body { overflow: hidden; transition: max-height 0.3s ease; }
        .key-group.collapsed .group-toggle { transform: rotate(-90deg); }
        .key-group.collapsed .group-body { max-height: 0; }

        /* Key 列表行 */
        .key-row {
            display: flex; justify-content: space-between; align-items: center;
            padding: 18px 24px;
            background: var(--glass-bg);
            backdrop-filter: blur(12px);
            border: 1px solid var(--glass-border);
            border-radius: var(--card-radius);
            margin-bottom: 16px;
            animation: slideUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) backwards;
        }
        .key-row.active { border-color: var(--primary); background: color-mix(in srgb, var(--vscode-focusBorder) 3%, transparent); box-shadow: 0 0 0 1px var(--primary); }
        .key-left { display: flex; align-items: center; gap: 14px; }
        .key-name { font-weight: 600; font-size: 16px; }
        .badge { background: var(--primary); color: var(--vscode-button-foreground); font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 20px; text-transform: uppercase; }
        .key-mask { opacity: 0.4; font-size: 12px; font-family: var(--vscode-editor-font-family, monospace); }

        /* 看板设计 */
        .dashboard {
            margin-top: 24px; padding: 28px;
            background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent);
            border-radius: 20px; border: 1px solid var(--glass-border);
            animation: expandIn 0.5s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .dash-top { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 32px; }
        .dash-title h3 { font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 10px; }
        .dash-update { font-size: 12px; opacity: 0.4; margin-top: 4px; }
        .plan-pill { background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent); padding: 4px 12px; border-radius: 12px; font-size: 11px; font-weight: 600; border: 1px solid var(--glass-border); }

        /* 套餐详情卡片 */
        .plan-card {
            margin-bottom: 28px; padding: 20px;
            background: color-mix(in srgb, var(--vscode-focusBorder) 5%, transparent);
            border: 1px solid color-mix(in srgb, var(--vscode-focusBorder) 20%, transparent);
            border-radius: 14px;
        }
        .plan-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
        .plan-badge { font-size: 18px; font-weight: 800; color: var(--primary); }
        .plan-price { font-size: 16px; font-weight: 700; opacity: 0.85; }
        .plan-desc { font-size: 13px; opacity: 0.55; margin-bottom: 14px; }
        .plan-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
        .plan-cell { padding: 12px 14px; background: color-mix(in srgb, var(--vscode-foreground) 2%, transparent); border-radius: 10px; border: 1px solid color-mix(in srgb, var(--vscode-foreground) 4%, transparent); }
        .plan-tip { margin-top: 12px; font-size: 11px; opacity: 0.45; line-height: 1.6; }

        /* 核心环形进度（多环嵌套：内→外 = 5h → 周 → MCP） */
        .hero-stats { display: flex; align-items: center; justify-content: center; gap: 60px; margin-bottom: 40px; }
        .ring-wrapper { position: relative; width: 180px; height: 180px; }
        .ring-svg { transform: rotate(-90deg); }
        .ring-circle { fill: none; stroke-width: 6; stroke-linecap: round; }
        .ring-bg { stroke: color-mix(in srgb, var(--vscode-foreground) 15%, transparent); }
        .ring-fg { transition: stroke-dashoffset 1.5s cubic-bezier(0.16, 1, 0.3, 1); filter: drop-shadow(0 0 4px var(--ring-color)); }
        .ring-content { position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; pointer-events: none; }
        .ring-val { font-size: 38px; font-weight: 800; letter-spacing: -1px; }
        .ring-label { font-size: 12px; opacity: 0.5; }
        /* 多环图例（环右侧小标签） */
        .ring-legend { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; font-size: 11px; opacity: 0.7; }
        .ring-legend-item { display: flex; align-items: center; gap: 6px; }
        .ring-legend-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }

        /* 统计卡片网格 */
        .metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin-top: 24px; }
        .card-cell { padding: 20px; background: color-mix(in srgb, var(--vscode-foreground) 2%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 3%, transparent); border-radius: 16px; transition: all 0.3s; }
        .card-cell:hover { background: color-mix(in srgb, var(--vscode-foreground) 4%, transparent); transform: translateY(-3px); }
        .card-cell.full { grid-column: 1 / -1; }
        .cd-label { font-size: 11px; font-weight: 700; opacity: 0.4; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; display: flex; align-items: center; gap: 6px; }
        .cd-val { font-size: 20px; font-weight: 700; margin-bottom: 4px; }
        .cd-sub { font-size: 12px; opacity: 0.4; }
        .timer-pill {
            margin-top: 14px; padding: 10px 16px;
            background: color-mix(in srgb, var(--vscode-focusBorder) 10%, transparent);
            border: 1px solid color-mix(in srgb, var(--vscode-focusBorder) 20%, transparent);
            border-radius: 12px; display: inline-block;
            box-shadow: 0 4px 12px color-mix(in srgb, var(--vscode-foreground) 10%, transparent);
        }
        .timer-value { font-size: 22px; font-weight: 800; color: var(--primary); letter-spacing: -0.5px; }
        .progress-track { width: 100%; height: 5px; background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent); border-radius: 10px; margin-top: 14px; overflow: hidden; }
        .progress-bar { height: 100%; border-radius: 10px; transition: width 1.2s cubic-bezier(0.16, 1, 0.3, 1); }

        /* 配额不可用提示 */
        .quota-unavailable {
            margin-bottom: 28px; padding: 16px 20px;
            background: color-mix(in srgb, var(--warning) 8%, transparent); border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
            border-radius: 12px; font-size: 13px; opacity: 0.8;
        }

        /* ===== T10: 三限额独立卡片（5h 蓝 / 周 紫 / MCP 橙） ===== */
        .quota-cards {
            display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
            gap: 16px; margin-bottom: 28px;
        }
        .quota-card {
            padding: 20px; border-radius: 14px;
            border: 1px solid var(--glass-border);
            background: var(--glass-bg);
            backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
            transition: transform 0.3s ease, box-shadow 0.3s ease;
            position: relative; overflow: hidden;
        }
        /* 顶部色带：卡片身份标识，由 --qc-accent 驱动（区别于数据告警色 getColorInfo） */
        .quota-card::before {
            content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
            background: var(--qc-accent); opacity: 0.85;
        }
        .quota-card:hover { transform: translateY(-3px); }
        /* 三色系：蓝(5h) / 紫(周) / 橙(MCP) */
        .quota-card-5h { --qc-accent: #3b82f6; }
        .quota-card-weekly { --qc-accent: #a855f7; }
        .quota-card-mcp { --qc-accent: #f97316; }

        .qc-header {
            display: flex; align-items: center; gap: 8px; margin-bottom: 16px;
            font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.7;
        }
        .qc-icon { font-size: 16px; }
        .qc-body { display: flex; flex-direction: column; gap: 14px; }

        /* 5h 环形（缩小版 140，复用 ring-svg/ring-circle 系列 class） */
        .qc-ring-wrapper { position: relative; width: 140px; height: 140px; margin: 0 auto; }
        .qc-ring-content {
            position: absolute; top: 0; left: 0; width: 100%; height: 100%;
            display: flex; flex-direction: column; justify-content: center; align-items: center; pointer-events: none;
        }
        .qc-val { font-size: 30px; font-weight: 800; letter-spacing: -1px; }
        .qc-sub { font-size: 11px; opacity: 0.5; }
        .qc-details { display: flex; flex-direction: column; gap: 12px; }

        /* 周/MCP 大百分比 */
        .qc-bigval { text-align: center; }
        .qc-pct { font-size: 36px; font-weight: 800; letter-spacing: -1px; }
        .qc-pct-lg { font-size: 44px; }
        .qc-progress { height: 6px; }

        /* MCP 仪表盘式 counts */
        .qc-gauge { text-align: center; display: flex; flex-direction: column; gap: 8px; }
        .qc-counts { font-size: 13px; opacity: 0.65; }
        .qc-counts strong { font-weight: 700; opacity: 1; }

        /* 占位（老套餐无此限额） / 警告（quotaAvailable=false，5h 卡内） */
        .qc-placeholder {
            padding: 24px 12px; text-align: center; font-size: 12px; opacity: 0.4;
            border: 1px dashed var(--glass-border); border-radius: 10px;
        }
        .qc-warn {
            padding: 12px; font-size: 12px;
            background: color-mix(in srgb, var(--warning) 8%, transparent);
            border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
            border-radius: 10px; opacity: 0.85;
        }
        /* ===== T10 END ===== */

        /* ===== T15: 重置倒计时聚合卡片 ===== */
        .reset-countdown-card {
            margin-bottom: 28px; padding: 20px;
            background: var(--glass-bg);
            backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
            border: 1px solid var(--glass-border);
            border-radius: 14px;
        }
        .rcc-header {
            display: flex; align-items: center; gap: 8px; margin-bottom: 14px;
            font-size: 12px; font-weight: 700; text-transform: uppercase;
            letter-spacing: 0.5px; opacity: 0.7;
        }
        .rcc-icon { font-size: 16px; }
        .rcc-body { display: flex; flex-direction: column; gap: 10px; }
        .rcc-row {
            display: flex; justify-content: space-between; align-items: center;
            padding: 10px 14px;
            background: color-mix(in srgb, var(--vscode-foreground) 2%, transparent);
            border: 1px solid transparent;
            border-radius: 10px;
            transition: background 0.2s ease, border-color 0.2s ease;
        }
        .rcc-label { font-size: 13px; opacity: 0.75; }
        .rcc-value { font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
        /* 临近重置高亮（< 30min 且 > 0）：warning 色调，强化感知 */
        .rcc-countdown-urgent {
            background: color-mix(in srgb, var(--warning) 12%, transparent);
            border-color: color-mix(in srgb, var(--warning) 35%, transparent);
        }
        .rcc-countdown-urgent .rcc-value { color: var(--warning); }
        /* ===== T15 END ===== */

        /* Toast */
        .toast { position: fixed; bottom: 32px; left: 50%; transform: translateX(-50%); padding: 12px 24px; border-radius: 12px; font-size: 14px; font-weight: 500; z-index: 9999; backdrop-filter: blur(10px); color: var(--vscode-button-foreground); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); animation: toastIn 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards; display: flex; align-items: center; gap: 8px; }
        .toast.success { background: color-mix(in srgb, var(--success) 85%, transparent); box-shadow: 0 8px 20px color-mix(in srgb, var(--success) 20%, transparent); }
        .toast.error { background: color-mix(in srgb, var(--danger) 85%, transparent); box-shadow: 0 8px 20px color-mix(in srgb, var(--danger) 20%, transparent); }

        .empty-state { text-align: center; padding: 40px; opacity: 0.5; font-size: 14px; }
        .result-loading, .result-error { padding: 20px; text-align: center; opacity: 0.6; }
        .result-error { color: var(--danger); }
        .spinner { width: 24px; height: 24px; border: 3px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); border-top-color: var(--primary); border-radius: 50%; animation: spin 0.8s linear infinite; margin: 0 auto 12px; }

        @keyframes fadeInDown { from { opacity: 0; transform: translateY(-20px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes slideUp { from { opacity: 0; transform: translateY(15px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes expandIn { from { opacity: 0; transform: scale(0.98); } to { opacity: 1; transform: scale(1); } }
        @keyframes spin { 100% { transform: rotate(360deg); } }
        @keyframes toastIn { from { opacity: 0; transform: translate(-50%, 20px); } to { opacity: 1; transform: translate(-50%, 0); } }

        /* 全局汇总区块（T16 多 Key 汇总） */
        .summary-section {
            margin-bottom: 32px; padding: 24px;
            background: var(--glass-bg);
            backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
            border: 1px solid var(--glass-border);
            border-radius: var(--card-radius);
            box-shadow: var(--glass-shadow);
            animation: slideUp 0.6s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .summary-header {
            display: flex; align-items: center; justify-content: space-between;
            margin-bottom: 20px;
        }
        .summary-header h3 { font-size: 18px; font-weight: 700; }
        .summary-stats {
            display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
            gap: 14px;
        }
        .summary-cell {
            padding: 16px; background: color-mix(in srgb, var(--vscode-foreground) 2%, transparent);
            border: 1px solid color-mix(in srgb, var(--vscode-foreground) 4%, transparent);
            border-radius: 12px;
        }
        .summary-cell.full { grid-column: 1 / -1; }
        .summary-cell.alert {
            background: color-mix(in srgb, var(--danger) 8%, transparent);
            border-color: color-mix(in srgb, var(--danger) 30%, transparent);
        }
        .summary-cell .cd-label { font-size: 11px; font-weight: 700; opacity: 0.4; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 10px; display: flex; align-items: center; gap: 6px; }
        .summary-cell .cd-val { font-size: 20px; font-weight: 700; }
        .summary-cell .cd-sub { font-size: 12px; opacity: 0.5; margin-top: 4px; }
        .summary-cell .status-row { display: flex; gap: 14px; flex-wrap: wrap; font-size: 13px; font-weight: 600; }
        .status-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }

        /* 预测区块（T15-UI） */
        .prediction-area { margin-top: 20px; }
        .prediction-card {
            display: flex; flex-wrap: wrap; align-items: center; gap: 14px;
            padding: 14px 20px;
            background: color-mix(in srgb, var(--warning) 6%, transparent);
            border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
            border-radius: 12px;
            animation: expandIn 0.4s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .prediction-eta { font-size: 15px; font-weight: 700; }
        .prediction-conf { font-size: 11px; opacity: 0.55; font-weight: 600; }
        .prediction-warn { font-size: 11px; opacity: 0.7; color: var(--warning); margin-left: auto; font-weight: 600; }
        .muted { opacity: 0.5; font-size: 13px; }
        .charts-section, .trend-section { margin-top: 20px; padding: 18px; background: var(--glass-bg); border: 1px solid var(--glass-border); border-radius: 14px; }
        .chart-row { display: grid; grid-template-columns: 1.5fr 1fr; gap: 16px; }
        .chart-row canvas, .trend-section canvas { max-height: 220px; }
        .trend-controls { display: flex; gap: 8px; margin-bottom: 12px; }
        .btn-small { padding: 5px 12px; font-size: 12px; border-radius: 8px; cursor: pointer; }
        .btn-small.active { background: var(--primary); color: var(--vscode-button-foreground); }
        /* T12: 趋势 Tab 切换（百分比 / 绝对用量 / 24h 指标） */
        .trend-tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
        .trend-tab { background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent); color: var(--fg); border: 1px solid var(--glass-border); }
        .trend-tab.active { background: var(--primary); color: var(--vscode-button-foreground); border-color: var(--primary); }

        /* T14: 多 Key 横向对比 */
        .multi-compare-area { margin-top: 20px; padding: 20px; background: var(--glass-bg); border: 1px solid var(--glass-border); border-radius: 14px; animation: expandIn 0.4s cubic-bezier(0.16, 1, 0.3, 1); }
        .multi-compare-area h4 { font-size: 15px; font-weight: 700; margin-bottom: 14px; display: flex; align-items: center; gap: 8px; }
        .compare-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
        .compare-card { padding: 14px; background: color-mix(in srgb, var(--vscode-foreground) 3%, transparent); border: 1px solid var(--glass-border); border-radius: 10px; transition: transform 0.2s ease; }
        .compare-card:hover { transform: translateY(-2px); }
        .compare-card.no-history { opacity: 0.5; }
        .cc-name { font-size: 13px; font-weight: 700; margin-bottom: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .cc-pct { font-size: 24px; font-weight: 800; letter-spacing: -0.5px; margin-bottom: 8px; }
        .cc-row { display: flex; justify-content: space-between; font-size: 11px; opacity: 0.7; margin-top: 4px; }
        .cc-row strong { font-weight: 700; opacity: 1; }
        .cc-empty { font-size: 12px; opacity: 0.5; text-align: center; padding: 8px 0; }

        /* ===== T21: 骨架屏 ===== */
        .skeleton { background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent); border-radius: 6px; animation: skeleton-pulse 1.5s ease-in-out infinite; }
        @keyframes skeleton-pulse { 0%, 100% { opacity: 0.6; } 50% { opacity: 0.3; } }
        .skeleton-line { height: 14px; margin-bottom: 8px; }
        .skeleton-card { height: 80px; margin-bottom: 12px; }

        /* ===== T21: 错误状态卡片 ===== */
        .error-card { padding: 16px; background: color-mix(in srgb, var(--vscode-errorForeground, var(--danger)) 10%, transparent); border: 1px solid var(--vscode-errorForeground, var(--danger)); border-radius: 12px; margin-top: 12px; }
        .error-card .retry-btn { margin-top: 8px; padding: 6px 16px; background: var(--vscode-button-background, var(--primary)); color: var(--vscode-button-foreground); border: none; border-radius: 6px; cursor: pointer; }

        /* ===== T21: 响应式断点 ===== */
        @media (max-width: 600px) {
            .input-group { grid-template-columns: 1fr !important; }
            .hero-stats { gap: 20px !important; }
            .metrics-grid { grid-template-columns: 1fr !important; }
            body { padding: 20px 12px !important; }
        }
        @media (max-width: 400px) {
            .hero-title { font-size: 20px !important; }
            .glass-card { padding: 16px !important; }
        }
`;
}

/**
 * 构建 body 结构（标题 + 输入卡片 + keyList 容器 + footer）。
 * 返回不带 <body> 标签的 HTML 片段（由 buildHtml 包裹）。
 */
function buildBody(): string {
    return `    <div class="mesh-bg"></div>
    <div class="container">
        <div class="header">
            <h1>✨ 智谱用量中心</h1>
            <p>BigModel API 全局配额与调用指纹实时监控</p>
        </div>
        <div class="glass-card">
            <div class="input-group">
                <input id="iName" placeholder="标识名称 (例: 研发)" autocomplete="off" />
                <input id="iKey" placeholder="API Key (id.secret)" type="password" autocomplete="off" />
                <button class="btn btn-primary" id="btnAdd">✚ 绑定</button>
            </div>
            <div class="card-actions">
                <button class="btn btn-secondary" id="btnExport">📥 导出数据</button>
            </div>
        </div>
        <div id="summarySection" class="summary-section" style="display:none;">
            <div class="summary-header">
                <h3>📊 全局汇总</h3>
                <div style="display:flex; gap:8px;">
                    <button class="btn btn-secondary" id="btnMultiCompare">🔑 横向对比</button>
                    <button class="btn btn-secondary" id="btnRefreshAll">🔄 刷新所有</button>
                </div>
            </div>
            <div id="summaryStats" class="summary-stats"></div>
            <div id="multiCompareArea" class="multi-compare-area" style="display:none;"></div>
        </div>
        <div id="keyList">
            <div class="empty-state">加载中...</div>
        </div>
        <div style="text-align: center; opacity: 0.15; font-size: 11px; margin-top: 60px;">
            ZHIPU USAGE MONITOR · DESIGNED BY ANTIGRAVITY 🐾
        </div>
    </div>`;
}

/**
 * 构建内联前端 JS（单文件内联，禁止拆为多文件）。
 *
 * ⚠️ 安全约束（迁移自 webview.ts，勿破坏）：
 *   - 事件委托：#keyList click 监听用 e.target.closest('[data-action]')，禁止内联 onclick
 *   - 按 name 定位 DOM：dataset.name 遍历（findKeyRow/findResultArea），禁止选择器字符串拼接
 *   - escapeHtml：esc() 函数用于所有拼进 HTML 的用户输入
 *   - 查询只传 name：queryKey 消息只发 {command, name}，不发明文 key
 *
 * 返回不带 <script> 标签的纯 JS 文本（由 buildHtml 包裹）。
 */
function buildScript(): string {
    // 注入常量到前端作用域（套餐共享规则，单一事实源 plans.ts）
    const planCommonLiteral = JSON.stringify(PLAN_COMMON);

    return `
        // === Chart.js v4 UMD 内联注入（构建期读取 vendor/chart.umd.min.js，避免 CDN/构建工具）===
        // 读取失败时为空串，下方 try/catch 保证 Chart 不可用时前端其他功能不受影响。
        try {
            ${CHART_JS_CODE}
        } catch (e) {
            console.warn('[Webview] Chart.js 内联执行失败，图表功能降级:', e);
        }

        // === Dashboard Renderer 内联注入（T1 提取自原内联 buildDashboard 函数）===
        // 构建期读取 out/ui/dashboardRenderer.js 编译产物（CommonJS 模块）。
        // 包裹在 IIFE 中模拟 CommonJS exports，把 buildDashboard / LAYOUT_VERSION 提到 window 全局。
        // 读取失败时 DASHBOARD_RENDERER_CODE 为空串，IIFE 不挂任何全局，下方调用会报 ReferenceError
        // （由 queryResult handler 显式 typeof 守卫，降级为错误卡片）。
        try {
            (function() {
                var exports = {};
                var module = { exports: exports };
                ${DASHBOARD_RENDERER_CODE}
                window.buildDashboard = exports.buildDashboard;
                window.LAYOUT_VERSION = exports.LAYOUT_VERSION;
            })();
        } catch (e) {
            console.error('[Webview] Dashboard Renderer 内联执行失败，看板渲染不可用:', e);
        }

        const vscode = acquireVsCodeApi();
        // 套餐共享规则(由扩展侧 plans.ts 知识库同步，保持单一事实源)
        const PLAN_COMMON = ${planCommonLiteral};

        // T19: 图表注册表 + 趋势范围状态（每个 Key 一组 chart 实例，切换 Key / 重渲染前销毁避免泄漏）
        var currentTrendRange = '24h';
        // T12: 趋势 Tab 状态（percentage=百分比 / absolute=绝对用量 / metrics=24h 指标）
        var currentTrendTab = 'percentage';
        // T12: 缓存最近一次 historyResult 的 points，Tab 切换时无需重新请求
        var lastTrendPoints = {};
        var chartRegistry = {};
        function destroyCharts(name) { (chartRegistry[name] || []).forEach(function(c) { try { c.destroy(); } catch(e) {} }); chartRegistry[name] = []; }
        function regChart(name, chart) { if (!chartRegistry[name]) { chartRegistry[name] = []; } chartRegistry[name].push(chart); }

        // ===== 安全：事件委托代替内联 onclick =====
        document.getElementById('btnAdd').addEventListener('click', addKey);
        document.getElementById('btnExport').addEventListener('click', function() {
            vscode.postMessage({ command: 'exportRequest' });
        });
        var btnRefreshAll = document.getElementById('btnRefreshAll');
        if (btnRefreshAll) {
            btnRefreshAll.addEventListener('click', refreshAll);
        }
        // T14: 多 Key 横向对比入口（只读 JSONL，不并发实时查询避免 429）
        var btnMultiCompare = document.getElementById('btnMultiCompare');
        if (btnMultiCompare) {
            btnMultiCompare.addEventListener('click', function() {
                var area = document.getElementById('multiCompareArea');
                if (area) {
                    area.style.display = 'block';
                    area.innerHTML = '<div class="cc-empty">⏳ 加载历史对比中...</div>';
                }
                vscode.postMessage({ command: 'requestMultiKeyCompare', range: currentTrendRange });
            });
        }
        document.getElementById('iKey').addEventListener('keydown', function(e) {
            if (e.key === 'Enter') addKey();
        });
        document.getElementById('iName').addEventListener('keydown', function(e) {
            if (e.key === 'Enter') document.getElementById('iKey').focus();
        });

        // 事件委托：所有 keyList 内的操作（含 key-row 按钮 + 分组折叠）
        document.getElementById('keyList').addEventListener('click', function(e) {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;

            // 分组折叠：前端自处理，不发消息（MVP 不持久化折叠状态）
            if (action === 'toggleGroup') {
                const group = btn.closest('.key-group');
                if (group) group.classList.toggle('collapsed');
                return;
            }

            // T19: 历史趋势范围切换（24h / 7d），重置 active 按钮后请求新数据
            if (action === 'toggleRange') {
                currentTrendRange = btn.dataset.range;
                var trArea = btn.closest('.result-area');
                var trOwner = trArea ? trArea.dataset.owner : null;
                if (trOwner) {
                    btn.parentElement.querySelectorAll('.trend-toggle').forEach(function(b) { b.classList.remove('active'); });
                    btn.classList.add('active');
                    vscode.postMessage({ command: 'requestHistory', key: trOwner, range: currentTrendRange });
                }
                return;
            }

            // T12: 趋势 Tab 切换（percentage / absolute / metrics），前端本地重渲染（不重新请求）
            // 切换前 destroyCharts 销毁旧 chart 实例，避免 Chart.js 实例泄漏 + canvas 复用报错
            if (action === 'toggleTrendTab') {
                currentTrendTab = btn.dataset.tab;
                var tabArea = btn.closest('.result-area');
                var tabOwner = tabArea ? tabArea.dataset.owner : null;
                if (tabOwner) {
                    btn.parentElement.querySelectorAll('.trend-tab').forEach(function(b) { b.classList.remove('active'); });
                    btn.classList.add('active');
                    var cached = lastTrendPoints[tabOwner];
                    if (cached && cached.length > 0) {
                        destroyCharts(tabOwner);
                        renderTrendChart(tabOwner, cached);
                    }
                }
                return;
            }

            // T21: 错误状态重试（按钮在 result-area 内，不在 key-row 内，须在此分支提前处理）
            if (action === 'retryQuery') {
                var retryArea = btn.closest('.result-area');
                var retryOwner = retryArea ? retryArea.dataset.owner : null;
                if (retryOwner) {
                    retryArea.innerHTML = '<div style="padding:20px;"><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line" style="width:60%"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-line" style="width:40%"></div></div>';
                    vscode.postMessage({ command: 'queryKey', name: retryOwner });
                }
                return;
            }

            const row = btn.closest('.key-row');
            if (!row) return;
            // 安全：用 dataset.name 取值(浏览器自动反转义)，只传 name 不传 key
            const name = row.dataset.name;
            if (action === 'queryKey') {
                btn.disabled = true;
                btn.textContent = '⏳ 查询中...';
                vscode.postMessage({ command: 'queryKey', name: name });
            } else if (action === 'setActive') {
                vscode.postMessage({ command: 'setActive', name: name });
            } else if (action === 'removeKey') {
                vscode.postMessage({ command: 'removeKey', name: name });
            }
        });

        function addKey() {
            const n = document.getElementById('iName').value.trim();
            const k = document.getElementById('iKey').value.trim();
            if (!n || !k) { toast('请填写名称和Key', 'error'); return; }
            vscode.postMessage({ command: 'addKey', name: n, key: k });
            document.getElementById('iName').value = '';
            document.getElementById('iKey').value = '';
        }

        function fmt(n) { return (n === undefined || n === null) ? '-' : Number(n).toLocaleString('en-US'); }
        function getColorInfo(p) {
            if (p >= 85) return { hex: '#f85149', rgb: '248,81,73' };
            if (p >= 60) return { hex: '#dbab09', rgb: '219,171,9' };
            return { hex: '#2ea043', rgb: '46,160,67' };
        }
        function resetTxt(ts) {
            if (!ts) return '未知';
            var d = ts - Date.now();
            if (d <= 0) return '即将重置...';
            return Math.floor(d / 3600000) + '小时 ' + Math.floor((d % 3600000) / 60000) + '分';
        }
        function toast(text, type) {
            var old = document.querySelector('.toast'); if (old) old.remove();
            var el = document.createElement('div');
            el.className = 'toast ' + type;
            el.textContent = (type === 'success' ? '✅ ' : '❌ ') + text;
            document.body.appendChild(el);
            setTimeout(function() { el.remove(); }, 3000);
        }

        // ===== T16: 多 Key 全局汇总 =====
        function refreshAll() {
            var btn = document.getElementById('btnRefreshAll');
            var section = document.getElementById('summarySection');
            var stats = document.getElementById('summaryStats');
            if (!btn || !section || !stats) return;
            if (btn.disabled) return;
            btn.disabled = true;
            btn.textContent = '⏳ 查询中...';
            section.style.display = 'block';
            stats.innerHTML = '<div class="summary-cell full"><div class="result-loading"><div class="spinner"></div>正在并发查询所有 Key...</div></div>';
            vscode.postMessage({ command: 'refreshAll' });
        }

        function renderSummary(s) {
            var section = document.getElementById('summarySection');
            var stats = document.getElementById('summaryStats');
            var btn = document.getElementById('btnRefreshAll');
            if (!section || !stats) return;
            section.style.display = 'block';
            if (btn) { btn.disabled = false; btn.textContent = '🔄 刷新所有'; }

            // 状态分布：online + offline = total
            var online = s.onlineCount || 0;
            var offline = s.offlineCount || 0;
            var total = online + offline;

            // 状态色块统计（按各 Key 的 5h 最大百分比归类）
            var green = s.greenCount || 0;
            var yellow = s.yellowCount || 0;
            var red = s.redCount || 0;

            var html = '';
            // Key 总数 + 状态
            html += '<div class="summary-cell">';
            html += '<div class="cd-label">🔑 Key 总数</div>';
            html += '<div class="cd-val">' + total + '</div>';
            html += '<div class="cd-sub">' + online + ' 在线 · ' + offline + ' 离线</div>';
            html += '</div>';

            // 状态分布
            html += '<div class="summary-cell">';
            html += '<div class="cd-label">📈 状态分布</div>';
            html += '<div class="status-row">';
            if (green > 0) html += '<span><span class="status-dot" style="background:#2ea043"></span>🟢 ' + green + '</span>';
            if (yellow > 0) html += '<span><span class="status-dot" style="background:#dbab09"></span>🟡 ' + yellow + '</span>';
            if (red > 0) html += '<span><span class="status-dot" style="background:#f85149"></span>🔴 ' + red + '</span>';
            if (green + yellow + red === 0) html += '<span class="cd-sub">暂无可用数据</span>';
            html += '</div></div>';

            // 聚合 Token 用量
            if (s.totalUsed !== undefined && s.totalLimit !== undefined && s.totalLimit > 0) {
                var aggPct = Math.round((s.totalUsed / s.totalLimit) * 100);
                var aggColor = getColorInfo(aggPct).hex;
                html += '<div class="summary-cell">';
                html += '<div class="cd-label">💰 聚合 Token</div>';
                html += '<div class="cd-val" style="color:' + aggColor + '">' + aggPct + '%</div>';
                html += '<div class="cd-sub">' + fmt(s.totalUsed) + ' / ' + fmt(s.totalLimit) + '</div>';
                html += '<div class="progress-track"><div class="progress-bar" data-width="' + aggPct + '%" style="width:0; background:' + aggColor + '"></div></div>';
                html += '</div>';
            }

            // 最紧张 Key（红色高亮）
            if (s.hottestName) {
                var hotPct = Math.round(s.hottestPct || 0);
                var hotColor = getColorInfo(hotPct).hex;
                html += '<div class="summary-cell alert">';
                html += '<div class="cd-label">🔥 最紧张 Key</div>';
                html += '<div class="cd-val" style="color:' + hotColor + '">' + esc(s.hottestName) + '</div>';
                html += '<div class="cd-sub">5h 配额 ' + hotPct + '%</div>';
                html += '</div>';
            }

            // 部分失败提示
            if (offline > 0) {
                html += '<div class="summary-cell full">';
                html += '<div class="cd-sub">⚠️ ' + offline + ' 个 Key 查询失败（显示为离线），请稍后重试</div>';
                html += '</div>';
            }

            stats.innerHTML = html;
            // 触发进度条动画
            setTimeout(function() {
                stats.querySelectorAll('.progress-bar').forEach(function(b) {
                    if (b.dataset.width) b.style.width = b.dataset.width;
                });
            }, 50);
        }
        function esc(s) {
            var d = document.createElement('div');
            d.textContent = s;
            return d.innerHTML;
        }

        // ===== 按 name 定位 DOM：一律走 dataset.name 遍历，杜绝选择器注入与 id 拼接问题 =====
        // 返回 dataset.name 匹配的 key-row；找不到返回 null
        function findKeyRow(name) {
            var rows = document.querySelectorAll('.key-row');
            for (var i = 0; i < rows.length; i++) {
                if (rows[i].dataset.name === name) return rows[i];
            }
            return null;
        }
        // result-area 是 key-row 的紧邻兄弟节点
        function findResultArea(name) {
            var row = findKeyRow(name);
            var next = row ? row.nextElementSibling : null;
            return (next && next.classList.contains('result-area')) ? next : null;
        }

        // ===== 增量更新 Key 列表（不丢失查询结果） =====
        // 渲染规则：
        //   - 单 Key：不显示分组标题，直接渲染 key-row（无分组开销）
        //   - 多 Key：按 group 分组（无 group 归"默认"），每组渲染可折叠 group-header
        function renderKeyList(keys) {
            var container = document.getElementById('keyList');
            // T16: 多 Key（≥2）时显示全局汇总区块（含"刷新所有"按钮）
            var summarySection = document.getElementById('summarySection');
            if (summarySection) {
                summarySection.style.display = (keys && keys.length >= 2) ? 'block' : 'none';
            }
            if (!keys || keys.length === 0) {
                container.innerHTML = '<div class="empty-state">暂无 API Key，请在上方添加 ✨</div>';
                return;
            }
            // 保存现有查询结果（含布局版本，renderKeyList 重建 DOM 后用于决定是否恢复）
            // T1: data-layout-version 由 renderKeyRow 写入 result-area；保存快照里同时记录
            //     生成此 innerHTML 时的布局版本，恢复时与当前 LAYOUT_VERSION 比对，不一致丢弃。
            var savedResults = {};
            container.querySelectorAll('.result-area').forEach(function(el) {
                if (el.innerHTML.trim()) {
                    savedResults[el.dataset.owner] = {
                        html: el.innerHTML,
                        version: el.dataset.layoutVersion
                    };
                }
            });

            var html = '';
            if (keys.length === 1) {
                // 单 Key：直接渲染，无分组标题（减少 UI 噪音）
                html += renderKeyRow(keys[0]);
            } else {
                // 多 Key：按 group 分组（无 group 归"默认"）
                var groups = {};
                keys.forEach(function(k) {
                    var g = k.group || '默认';
                    if (!groups[g]) groups[g] = [];
                    groups[g].push(k);
                });
                Object.keys(groups).forEach(function(groupName) {
                    var gEsc = esc(groupName);
                    html += '<div class="key-group" data-group="' + gEsc + '">';
                    html += '<div class="group-header" data-action="toggleGroup" data-group="' + gEsc + '">';
                    html += '<span class="group-toggle">▼</span>';
                    html += '<span class="group-name">' + gEsc + '</span>';
                    html += '<span class="group-count">(' + groups[groupName].length + ')</span>';
                    html += '</div><div class="group-body">';
                    groups[groupName].forEach(function(k) { html += renderKeyRow(k); });
                    html += '</div></div>';
                });
            }

            container.innerHTML = html;
            // 恢复查询结果(纯 dataset.owner 遍历匹配，杜绝选择器字符串拼接)
            // T1: 版本守卫——保存快照的 data-layout-version 与当前 LAYOUT_VERSION 不一致时丢弃，
            //     不恢复旧布局（避免新代码渲染旧结构导致 UI 错乱）。被丢弃的 owner 显示为空，
            //     由用户重新查询触发新版本渲染。
            var areas = container.querySelectorAll('.result-area');
            Object.keys(savedResults).forEach(function(owner) {
                for (var i = 0; i < areas.length; i++) {
                    if (areas[i].dataset.owner === owner) {
                        if (savedResults[owner].version === LAYOUT_VERSION) {
                            areas[i].innerHTML = savedResults[owner].html;
                        }
                        break;
                    }
                }
            });
            // 动画延迟
            container.querySelectorAll('.key-row').forEach(function(row, idx) {
                row.style.animationDelay = (0.1 + idx * 0.08) + 's';
            });
        }

        // 渲染单个 key-row（含按钮 + 紧邻的 result-area 容器）
        function renderKeyRow(k) {
            var name = esc(k.name);
            var html = '<div class="key-row ' + (k.isActive ? 'active' : '') + '" data-name="' + name + '">';
            html += '<div class="key-left"><span class="key-name">' + name + '</span>';
            if (k.isActive) html += '<span class="badge">当前</span>';
            html += '<span class="key-mask">' + esc(k.maskedKey) + '</span></div>';
            html += '<div class="key-btns">';
            if (!k.isActive) html += '<button class="btn btn-sm" data-action="setActive">设为当前</button>';
            html += '<button class="btn btn-query" data-action="queryKey">🔍 查询</button>';
            html += '<button class="btn btn-del" data-action="removeKey">✕</button>';
            html += '</div></div>';
            html += '<div class="result-area" data-owner="' + name + '" data-layout-version="' + LAYOUT_VERSION + '"></div>';
            return html;
        }

        // buildDashboard 已迁移到 src/ui/dashboardRenderer.ts（T1 提取）。
        // 编译产物 out/ui/dashboardRenderer.js 由上方 DASHBOARD_RENDERER_CODE 注入到 window.buildDashboard。
        // 调用方在 queryResult handler 中直接使用 window.buildDashboard（返回 HTML 字符串，非 {html} 对象）。

        window.addEventListener('message', function(e) {
            var msg = e.data;
            if (msg.command === 'updateKeyList') {
                renderKeyList(msg.keys);
            }
            if (msg.command === 'queryStart') {
                var el = findResultArea(msg.name);
                if (el) {
                    el.style.maxHeight = '500px';
                    el.innerHTML = '<div style="padding:20px;"><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line" style="width:60%"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-line" style="width:40%"></div></div>';
                }
            }
            if (msg.command === 'queryResult') {
                var el = findResultArea(msg.name);
                if (el) {
                    // T1: buildDashboard 已迁移至 src/ui/dashboardRenderer.ts，通过 DASHBOARD_RENDERER_CODE 注入。
                    // 新签名直接返回 HTML 字符串（旧版返回 {html}），并显式接收 PLAN_COMMON 参数（保持单一事实源）。
                    // typeof 守卫：dashboardRenderer.js 注入失败时降级为错误卡片，避免 ReferenceError 中断后续消息处理。
                    if (typeof window.buildDashboard !== 'function') {
                        el.innerHTML = '<div class="error-card"><p>❌ 看板渲染器加载失败（dashboardRenderer 未注入），请重启面板</p></div>';
                        restoreQueryBtn(msg.name);
                        return;
                    }
                    el.innerHTML = window.buildDashboard(msg.data, PLAN_COMMON);
                    el.style.maxHeight = '2000px';
                    // 延迟触发动画：遍历所有 .ring-fg（多环嵌套），按各自 data-target-offset 设置
                    setTimeout(function() {
                        el.querySelectorAll('.ring-fg').forEach(function(fg) {
                            var target = fg.dataset.targetOffset;
                            if (target !== undefined && target !== null) fg.style.strokeDashoffset = target;
                        });
                        el.querySelectorAll('.progress-bar').forEach(function(b) {
                            if (b.dataset.width) b.style.width = b.dataset.width;
                        });
                    }, 50);
                    // T19: 渲染模型调用图表（柱状 + 饼图）+ 请求历史趋势
                    destroyCharts(msg.name);
                    setTimeout(function() {
                        var cArea = findResultArea(msg.name);
                        if (cArea && typeof Chart !== 'undefined' && msg.data.modelUsageList && msg.data.modelUsageList.length > 0) {
                            var barC = cArea.querySelector('.chart-model-bar');
                            if (barC) regChart(msg.name, new Chart(barC, { type: 'bar', data: { labels: msg.data.modelUsageList.map(function(m){return m.modelCode;}), datasets: [{ label: '调用次数', data: msg.data.modelUsageList.map(function(m){return m.callCount;}), backgroundColor: '#007acc' }] }, options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } } }));
                            var pieC = cArea.querySelector('.chart-model-pie');
                            if (pieC) regChart(msg.name, new Chart(pieC, { type: 'pie', data: { labels: msg.data.modelUsageList.map(function(m){return m.modelCode;}), datasets: [{ data: msg.data.modelUsageList.map(function(m){return m.tokensUsage;}), backgroundColor: ['#007acc','#2ea043','#dbab09','#f85149','#a371f7','#3b9eff'] }] } }));
                        }
                        vscode.postMessage({ command: 'requestHistory', key: msg.name, range: currentTrendRange });
                    }, 60);
                    // T15-UI: 渲染完成后请求预测（基于历史采样点线性外推）
                    vscode.postMessage({ command: 'requestPrediction', key: msg.name });
                }
                // 恢复查询按钮
                restoreQueryBtn(msg.name);
            }
            if (msg.command === 'queryError') {
                var el = findResultArea(msg.name);
                if (el) {
                    el.innerHTML = '<div class="error-card"><p>❌ ' + esc(msg.text) + '</p><button class="retry-btn" data-action="retryQuery">🔄 重试</button></div>';
                }
                restoreQueryBtn(msg.name);
            }
            // T15-UI: 预测结果渲染（按 name 定位 result-area 内的 .prediction-area）
            if (msg.command === 'predictionResult') {
                var area = findResultArea(msg.name);
                if (!area) return;
                var pEl = area.querySelector('.prediction-area');
                if (!pEl) return;
                var p = msg.prediction;
                if (p.kind === 'insufficient') {
                    pEl.innerHTML = '<span class="muted">📊 数据不足（' + p.basedOnPoints + ' 点），暂无预测</span>';
                } else if (p.kind === 'noTrend') {
                    pEl.innerHTML = '<span class="muted">📊 用量平稳，暂无耗尽风险</span>';
                } else {
                    var hours = Math.floor(p.etaMs / 3600000);
                    var mins = Math.floor((p.etaMs % 3600000) / 60000);
                    var conf = p.confidence === 'low' ? '（低置信度）' : '';
                    var timeStr = hours > 0 ? (hours + 'h ' + mins + 'm') : (mins + 'm');
                    pEl.innerHTML = '<div class="prediction-card">' +
                        '<span class="prediction-eta">⏱ 约 ' + timeStr + ' 后达 100%</span>' +
                        '<span class="prediction-conf">' + conf + '</span>' +
                        '<span class="prediction-warn">⚠ 仅供参考</span>' +
                        '</div>';
                }
            }
            // T11: 三指标预测结果渲染（predictAll 一次推送 5h/周/MCP 三项）。
            // 前端按 name 定位 result-area，分别填充三张卡的 .qc-rate[data-metric] 元素，
            // 同时用 p5h 填充 .prediction-area（5h ETA，迁移自旧 predictionResult handler）。
            // Prediction.kind 三分支：
            //   estimate     → +X%/h（消耗上升，附样本量；slopePerHour 仅此分支定义）
            //   insufficient → 数据不足（点数不够）
            //   noTrend      → 消耗平稳（斜率≤0）
            if (msg.command === 'prediction3Result') {
                var area3 = findResultArea(msg.name);
                if (area3) {
                    var preds = { '5h': msg.p5h, 'weekly': msg.pWeekly, 'mcp': msg.pMcp };
                    Object.keys(preds).forEach(function(metric) {
                        var rateEl = area3.querySelector('.qc-rate[data-metric="' + metric + '"]');
                        if (!rateEl) return;
                        var p = preds[metric];
                        if (p.kind === 'estimate') {
                            rateEl.innerHTML = '<span class="rate-up">+' + p.slopePerHour.toFixed(1) + '%/h</span>'
                                + '<span class="rate-meta">基于 ' + p.basedOnPoints + ' 点</span>';
                        } else if (p.kind === 'insufficient') {
                            rateEl.innerHTML = '<span class="rate-muted">数据不足</span>';
                        } else {
                            rateEl.innerHTML = '<span class="rate-muted">消耗平稳</span>';
                        }
                    });
                    // 5h ETA 同步填 .prediction-area（保留原 predictionResult 视觉）
                    var pEl3 = area3.querySelector('.prediction-area');
                    if (pEl3) {
                        var p5 = msg.p5h;
                        if (p5.kind === 'insufficient') {
                            pEl3.innerHTML = '<span class="muted">📊 数据不足（' + p5.basedOnPoints + ' 点），暂无预测</span>';
                        } else if (p5.kind === 'noTrend') {
                            pEl3.innerHTML = '<span class="muted">📊 用量平稳，暂无耗尽风险</span>';
                        } else {
                            var hours3 = Math.floor(p5.etaMs / 3600000);
                            var mins3 = Math.floor((p5.etaMs % 3600000) / 60000);
                            var conf3 = p5.confidence === 'low' ? '（低置信度）' : '';
                            var timeStr3 = hours3 > 0 ? (hours3 + 'h ' + mins3 + 'm') : (mins3 + 'm');
                            pEl3.innerHTML = '<div class="prediction-card">' +
                                '<span class="prediction-eta">⏱ 约 ' + timeStr3 + ' 后达 100%</span>' +
                                '<span class="prediction-conf">' + conf3 + '</span>' +
                                '<span class="prediction-warn">⚠ 仅供参考</span>' +
                                '</div>';
                        }
                    }
                }
            }
            // T16: 汇总结果渲染
            if (msg.command === 'summaryResult') {
                renderSummary(msg.stats);
            }
            // T12: 历史趋势结果渲染（多 Tab：百分比 / 绝对用量 / 24h 指标）。
            // 缓存 points 供 Tab 切换时本地重渲染（避免重复请求 API），首次渲染由 renderTrendChart 按 currentTrendTab 选择 dataset。
            // destroyCharts(name) 已在 queryResult handler 调用（L897），此处切换 Tab 时也由事件委托分支调用。
            if (msg.command === 'historyResult') {
                var hArea = findResultArea(msg.name);
                if (!hArea) return;
                if (!msg.points || msg.points.length === 0) {
                    destroyCharts(msg.name);
                    var tCanvas0 = hArea.querySelector('.chart-trend');
                    if (tCanvas0) tCanvas0.style.display = 'none';
                    var tSec0 = hArea.querySelector('.trend-section');
                    if (tSec0 && !tSec0.querySelector('.trend-empty')) {
                        tSec0.insertAdjacentHTML('beforeend', '<p class="muted trend-empty">暂无历史数据，将在使用后积累</p>');
                    }
                    return;
                }
                lastTrendPoints[msg.name] = msg.points;
                destroyCharts(msg.name);
                renderTrendChart(msg.name, msg.points);
            }
            // T14: 多 Key 横向对比结果渲染（横向并排卡片，无历史 Key 标注"无历史"）
            if (msg.command === 'multiCompareResult') {
                renderMultiCompare(msg.series);
            }
            if (msg.command === 'toast') toast(msg.text, msg.type);
        });

        // T12: 趋势图渲染（按 currentTrendTab 选择 dataset，老数据无新字段时 spanGaps:true 兜底跳过 undefined 点）
        // 三 Tab：
        //   percentage - 5h/周/MCP 三条百分比线（0-100 固定 Y 轴，原 T19 实现）
        //   absolute   - used5h 线（total5h 恒 40M 兜底，是反推值，趋势只反映 percentage 变化，注释说明）
        //   metrics    - callCount/tokensUsage/searchCount/webReadCount 四线（24h 指标趋势，老数据无字段→undefined→spanGaps 跳过）
        function renderTrendChart(name, points) {
            var area = findResultArea(name);
            if (!area) return;
            var canvas = area.querySelector('.chart-trend');
            if (!canvas || typeof Chart === 'undefined') return;
            canvas.style.display = 'block';
            var empty = area.querySelector('.trend-empty');
            if (empty) empty.remove();
            var labels = points.map(function(p) { return new Date(p.ts).toLocaleString(); });
            var ds = [];
            if (currentTrendTab === 'percentage') {
                ds.push({ label: '5h %', data: points.map(function(p){return p.pct5h;}), borderColor: '#2ea043', fill: false, tension: 0.3, spanGaps: true });
                if (points.some(function(p){return p.pctWeekly != null;})) ds.push({ label: '周限额 %', data: points.map(function(p){return p.pctWeekly;}), borderColor: '#dbab09', fill: false, tension: 0.3, spanGaps: true });
                if (points.some(function(p){return p.pctMcp != null;})) ds.push({ label: 'MCP %', data: points.map(function(p){return p.pctMcp;}), borderColor: '#a371f7', fill: false, tension: 0.3, spanGaps: true });
            } else if (currentTrendTab === 'absolute') {
                // T2 约束：5h tokenTotal 永远 40M 兜底（API 不返回绝对值），used5h 是反推值。
                // 此线趋势只反映 percentage 变化（total 恒定），仅供观察绝对量级，非真实消耗速率。
                ds.push({ label: '5h 已用 Token', data: points.map(function(p){return p.used5h;}), borderColor: '#3b82f6', fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: '5h 配额上限 (兜底)', data: points.map(function(p){return p.total5h;}), borderColor: '#3b82f6', borderDash: [5,5], fill: false, tension: 0, spanGaps: true });
            } else if (currentTrendTab === 'metrics') {
                // 24h 指标趋势（老 JSONL 无 callCount 等字段 → undefined → spanGaps 跳过）
                ds.push({ label: '模型调用 (24h)', data: points.map(function(p){return p.callCount;}), borderColor: '#007acc', fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: 'Token 产出 (24h)', data: points.map(function(p){return p.tokensUsage;}), borderColor: '#2ea043', fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: '网络搜索 (24h)', data: points.map(function(p){return p.searchCount;}), borderColor: '#dbab09', fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: 'Web 读取 (24h)', data: points.map(function(p){return p.webReadCount;}), borderColor: '#f97316', fill: false, tension: 0.3, spanGaps: true });
            }
            var yMax = currentTrendTab === 'percentage' ? 100 : undefined;
            regChart(name, new Chart(canvas, {
                type: 'line',
                data: { labels: labels, datasets: ds },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: yMax }, x: { ticks: { maxTicksLimit: 8 } } },
                    plugins: { legend: { position: 'bottom' } }
                }
            }));
        }

        // T14: 多 Key 横向对比卡片渲染（只读 JSONL，无明文 key，无历史 Key 显示"无历史"）
        function renderMultiCompare(series) {
            var area = document.getElementById('multiCompareArea');
            if (!area) return;
            area.style.display = 'block';
            if (!series || series.length === 0) {
                area.innerHTML = '<div class="cc-empty">暂无 Key 历史数据</div>';
                return;
            }
            var html = '<h4>🔑 多 Key 横向对比 <span class="cd-sub">（基于历史采样，非实时）</span></h4>';
            html += '<div class="compare-cards">';
            series.forEach(function(s) {
                // 后端无历史时 pct5h=-1 哨兵（类型必填），这里 < 0 视为无历史
                var hasData = (typeof s.pct5h === 'number' && s.pct5h >= 0);
                var cardCls = hasData ? 'compare-card' : 'compare-card no-history';
                html += '<div class="' + cardCls + '">';
                html += '<div class="cc-name">' + esc(s.name) + '</div>';
                if (!hasData) {
                    html += '<div class="cc-empty">无历史</div>';
                } else {
                    var c = getColorInfo(s.pct5h);
                    html += '<div class="cc-pct" style="color:' + c.hex + '">' + Math.round(s.pct5h) + '%</div>';
                    html += '<div class="cc-row"><span>周限额</span><strong>' + (s.pctWeekly != null ? Math.round(s.pctWeekly) + '%' : '-') + '</strong></div>';
                    html += '<div class="cc-row"><span>MCP</span><strong>' + (s.pctMcp != null ? Math.round(s.pctMcp) + '%' : '-') + '</strong></div>';
                }
                html += '</div>';
            });
            html += '</div>';
            area.innerHTML = html;
        }

        function restoreQueryBtn(name) {
            // 安全：用 dataset.name 遍历比对，避免 CSS 选择器字符串拼接注入
            var row = findKeyRow(name);
            if (row) {
                var btn = row.querySelector('[data-action="queryKey"]');
                if (btn) { btn.disabled = false; btn.textContent = '🔍 查询'; }
            }
        }

        // ===== 初始化：主动请求 Key 列表(替代服务端预渲染，单一渲染路径) =====
        vscode.postMessage({ command: 'requestKeyList' });
`;
}
