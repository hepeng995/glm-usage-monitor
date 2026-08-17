/**
 * Webview HTML 模板构建器（从 webview.ts 剥离）
 *
 * 职责：生成 Webview 面板的完整 HTML 字符串（含内联 CSS + 内联 JS）。
 * 纯函数模块，无 vscode 依赖，无状态，输入固定（PLAN_COMMON 常量）→ 输出 HTML。
 *
 * v0.8 信息架构（单面板重构，取代旧的 总览卡+账户行+抽屉 三层结构）：
 *   toolbar（标题/刷新/导出）→ account-tabs（账户一排 Tab，点选直达）
 *   → detailPanel（唯一详情区，dashboardRenderer 整版看板）
 *   → key-mgmt（<details> 折叠的 Key 管理，默认收起）
 *   过期消息（用户切 Tab 后返回的 queryResult 等）按 selectedName 丢弃，防串台。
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
 * Tailwind 编译产物（构建期一次性读取，内联到 <style> 头部）。
 *
 * 由 npm run build:css 生成（tailwindcss -i src/ui/tw.css -o out/ui/tw.css --minify），
 * 扫描 src 下所有 TS 文件提取工具类。读取失败（如只跑了 tsc 没跑 build:css）时返回空串：
 * 页面退化为下方手写 CSS 的基础观感，功能不受影响。
 */
function loadTailwindCssInline(): string {
    const candidates = [
        path.join(__dirname, 'tw.css'),
        path.join(__dirname, '..', '..', 'out', 'ui', 'tw.css'),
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

/** 缓存 Tailwind CSS 产物（模块级） */
const TAILWIND_CSS_CODE = loadTailwindCssInline();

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
${TAILWIND_CSS_CODE}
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
 * 构建内联 CSS（2026-08 VS Code 原生卡片风重构，方案 B）。
 *
 * 设计原则（依据官方 Webview UX 规范）：
 *   - 全部颜色走 --vscode-* 主题变量（浅色/深色/高对比主题自动适配，含 fallback）
 *   - 移除毛玻璃(backdrop-filter)/Mesh 渐变/发光阴影/大圆角，改用 4-6px 圆角轻卡片
 *   - 按钮/输入框/徽章对齐 --vscode-button-* / --vscode-input-* / --vscode-badge-*
 *   - 列表行 hover 用 --vscode-list-hoverBackground，语义色用 --vscode-charts-*
 * 返回不带 <style> 标签的纯 CSS 文本（由 buildHtml 包裹）。
 */
function buildStyles(): string {
    return `
        :root {
            /* 基础色板：全部映射 VS Code 主题变量（Tailwind @theme 见 tw.css，此处供 JS 内联 var() 引用） */
            --primary: var(--vscode-focusBorder, #007acc);
            --bg: var(--vscode-editor-background);
            --fg: var(--vscode-foreground);
            --fg-muted: var(--vscode-descriptionForeground, rgba(128, 128, 128, 0.9));
            --border: var(--vscode-panel-border, rgba(128, 128, 128, 0.35));
            --widget-border: var(--vscode-widget-border, var(--border));
            --card-bg: color-mix(in srgb, var(--vscode-foreground) 3%, transparent);
            --card-bg-hover: color-mix(in srgb, var(--vscode-foreground) 5%, transparent);
            --hover-bg: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.12));
            --btn-bg: var(--vscode-button-background, #007acc);
            --btn-fg: var(--vscode-button-foreground, #ffffff);
            --btn-hover-bg: var(--vscode-button-hoverBackground, #0062a3);
            --btn-border: var(--vscode-button-border, transparent);
            --btn-sec-bg: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.1));
            --btn-sec-fg: var(--vscode-button-secondaryForeground, var(--fg));
            --input-bg: var(--vscode-input-background);
            --input-fg: var(--vscode-input-foreground);
            --input-border: var(--vscode-input-border, transparent);
            --focus-ring: var(--vscode-focusBorder, #007acc);
            --badge-bg: var(--vscode-badge-background, #4d4d4d);
            --badge-fg: var(--vscode-badge-foreground, #ffffff);
            /* 语义色：图表色板随主题 */
            --success: var(--vscode-charts-green, #2ea043);
            --warning: var(--vscode-charts-yellow, #dbab09);
            --danger: var(--vscode-charts-red, #f85149);
            --error-fg: var(--vscode-errorForeground, var(--danger));
            --accent-blue: var(--vscode-charts-blue, #3794ff);
            --accent-purple: var(--vscode-charts-purple, #b180d7);
            --accent-orange: var(--vscode-charts-orange, #d18616);
        }

        /* 状态色工具类：文本 / 背景 / SVG stroke（dashboardRenderer getColorInfo 输出 lvl-*） */
        .lvl-safe { stroke: var(--success); }
        .lvl-warning { stroke: var(--warning); }
        .lvl-error { stroke: var(--danger); }
        .lvl-safe-text { color: var(--success); }
        .lvl-warning-text { color: var(--warning); }
        .lvl-error-text { color: var(--danger); }
        .lvl-safe-bg { background: var(--success); }
        .lvl-warning-bg { background: var(--warning); }
        .lvl-error-bg { background: var(--danger); }

        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { overflow-x: hidden; padding: 20px 20px 36px; line-height: 1.5; -webkit-font-smoothing: antialiased; }

        /* ===== shadcn Button 语义（布局工具类由 Tailwind 提供）===== */
        .btn {
            display: inline-flex; align-items: center; justify-content: center; gap: 6px;
            height: 28px; padding: 0 12px; border-radius: 6px;
            font-size: 13px; font-weight: 400; font-family: inherit;
            cursor: pointer; border: 1px solid transparent;
            transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
            white-space: nowrap;
        }
        .btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
        .btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-primary { background: var(--btn-bg); color: var(--btn-fg); border-color: var(--btn-border); }
        .btn-primary:hover:not(:disabled) { background: var(--btn-hover-bg); }
        .btn-secondary { background: var(--btn-sec-bg); color: var(--btn-sec-fg); border-color: var(--btn-border); }
        .btn-secondary:hover:not(:disabled) { background: var(--hover-bg); }
        .btn-ghost { background: transparent; color: var(--fg); }
        .btn-ghost:hover:not(:disabled) { background: var(--hover-bg); }
        .btn-destructive { background: transparent; color: var(--danger); border-color: transparent; }
        .btn-destructive:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 12%, transparent); }
        .btn-small { height: 22px; padding: 0 9px; font-size: 12px; border-radius: 5px; }

        /* 分段开关 active 态（基础观感走工具类，选中态由此覆盖；specificity 高于单个工具类） */
        .trend-toggle.active, .trend-tab.active {
            background: var(--btn-bg); color: var(--btn-fg); border-color: transparent;
        }

        /* 输入框：shadcn Input 语义（.field 类选择器，优先级高于 Tailwind preflight 的元素级 reset） */
        .field {
            width: 100%; height: 28px; padding: 0 8px;
            background: var(--input-bg); border: 1px solid var(--input-border);
            border-radius: 6px; color: var(--input-fg);
            font-size: 13px; font-family: inherit;
            transition: border-color 0.15s ease;
        }
        .field::placeholder { color: var(--fg-muted); }
        .field:focus { outline: 1px solid var(--focus-ring); outline-offset: -1px; border-color: var(--focus-ring); }

        /* shadcn Badge 语义（key 管理行） */
        .badge { background: var(--badge-bg); color: var(--badge-fg); font-size: 10px; font-weight: 600; padding: 1px 7px; border-radius: 5px; text-transform: uppercase; }
        .key-name { font-weight: 600; font-size: 13px; }
        .key-mask { color: var(--fg-muted); font-size: 12px; font-family: var(--vscode-editor-font-family, monospace); }

        /* shadcn Tabs 触发器（账户切换）active 态覆盖（含 .account-tab.active 高于工具类） */
        .account-tab.active { border-color: var(--primary); background: color-mix(in srgb, var(--primary) 12%, transparent); }
        .account-tab.offline { opacity: 0.7; }

        /* 趋势图容器：Chart.js maintainAspectRatio:false 需要父容器有明确高度 */
        .chart-trend-wrap { flex: 1; min-height: 150px; }

        /* 配额面板消耗速率（prediction3Result 填充） */
        .qc-rate { font-size: 11px; color: var(--fg-muted); display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; margin-top: auto; }
        .rate-up { color: var(--warning); font-weight: 600; font-variant-numeric: tabular-nums; }
        .rate-meta { color: var(--fg-muted); font-size: 10px; }
        .rate-muted { color: var(--fg-muted); }
        .muted { color: var(--fg-muted); font-size: 12px; }

        /* Toast（Sonner 风格入出场动画保留自定义 keyframe） */
        @keyframes toastIn { from { opacity: 0; transform: translate(-50%, 16px); } to { opacity: 1; transform: translate(-50%, 0); } }
        .toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); animation: toastIn 0.2s ease forwards; }
        .toast.success { background: var(--success); color: var(--btn-fg); }
        .toast.error { background: var(--danger); color: var(--btn-fg); }

        .empty-state { text-align: center; padding: 28px; color: var(--fg-muted); font-size: 13px; }

        /* 错误卡片：shadcn Alert(destructive) */
        .error-card { padding: 14px; background: color-mix(in srgb, var(--error-fg) 10%, transparent); border: 1px solid var(--error-fg); border-radius: 8px; margin-top: 12px; }
        .error-card .retry-btn { margin-top: 8px; }

        /* 窄面板降级：三列变单列（<860px 允许滚动，小屏不硬塞） */
        @media (max-width: 860px) {
            .board-main { grid-template-columns: 1fr !important; }
            .col-right { grid-template-rows: none !important; }
            .chart-trend-wrap { min-height: 180px; }
            .board-foot { grid-template-columns: 1fr !important; }
            .toolbar { flex-direction: column; align-items: flex-start; }
        }


`;
}

/**
 * 构建 body 结构（v0.8 单面板架构）。
 *
 * 信息架构（对应"砍掉冗余"重构）：
 *   1. toolbar —— 标题 + 刷新/导出（唯一全局操作区）
 *   2. account-tabs —— 账户一排 Tab（点选即在下方展示，取代旧的
 *      "总览卡 + 账户行 + 滑出抽屉"三层结构，消灭二次点击界面）
 *   3. detailPanel —— 唯一详情区（dashboardRenderer 输出整个看板）
 *   4. key-mgmt —— Key 管理折叠区（添加/激活/月费/删除），默认收起
 *
 * 安全不变量不变：无内联 onclick（data-action 委托）、Key 名一律 esc()。
 */
function buildBody(): string {
    return `    <div class="container w-full">
        <header class="toolbar mb-3 flex items-center justify-between gap-3">
            <div class="min-w-0">
                <h1 class="text-base font-semibold leading-tight">智谱用量监控</h1>
                <span id="syncHint" class="block text-[11px] text-muted-foreground">正在加载…</span>
            </div>
            <div class="flex shrink-0 gap-2">
                <button id="btnRefresh" class="btn btn-secondary">⟳ 刷新</button>
                <button id="btnExport" class="btn btn-secondary">⬇ 导出数据</button>
            </div>
        </header>
        <nav id="accountTabs" class="mb-3 flex flex-wrap gap-1.5" aria-label="账户切换"></nav>
        <main id="detailPanel" aria-live="polite"></main>
        <details id="keyManager" class="mt-4 rounded-lg border bg-card px-3.5">
            <summary class="cursor-pointer select-none py-2.5 font-semibold text-muted-foreground hover:text-foreground">⚙ Key 管理（添加 / 激活 / 月费 / 删除）</summary>
            <div class="mb-4 rounded-lg border bg-card p-4">
                <div class="grid grid-cols-1 sm:grid-cols-[1fr_2fr_140px_auto] items-center gap-2.5">
                    <input id="iName" class="field" placeholder="名称（如：工作号）" />
                    <input id="iKey" class="field" placeholder="API Key（id.secret 格式）" />
                    <input id="iMonthlyPrice" class="field" type="number" min="0" step="0.01" placeholder="月费(可选)" />
                    <button id="btnAdd" class="btn btn-primary">＋ 添加</button>
                </div>
                <div id="keyList" class="mt-3 grid gap-1.5"></div>
            </div>
        </details>
    </div>`;
}

/**
 * 构建前端脚本（v0.8 单面板架构）。
 *
 * 核心简化（相对旧版删除的界面）：
 *   - 删除首页"账户健康总览"统计卡 + 分组 chips + 账户行列表（与 Tab 重复）
 *   - 删除滑出式账户详情抽屉（二次点击界面），改为 Tab 直达
 *   - 删除多 Key 汇总区块 / 多 Key 横向对比区块（低频，且与 Tab 信息重复）
 *   - Key 管理折叠进 <details>（默认收起，不再常驻页面中部）
 *
 * 保留：扩展侧消息契约全部不变（updateKeyList/dashboardOverviewResult/queryKey/
 * queryResult/queryError/historyResult/prediction3Result/toast…），
 * Chart.js/dashboardRenderer 内联注入、趋势图/预测/模型图表逻辑原样迁移。
 */
function buildScript(): string {
    // 注入常量到前端作用域（套餐共享规则，单一事实源 plans.ts）
    const planCommonLiteral = JSON.stringify(PLAN_COMMON);

    return `
        // === Chart.js v4 UMD 内联注入（构建期读取 vendor/chart.umd.min.js，避免 CDN/构建工具）===
        try {
            ${CHART_JS_CODE}
        } catch (e) {
            console.warn('[Webview] Chart.js 内联执行失败，图表功能降级:', e);
        }

        // === Dashboard Renderer 内联注入（读取 out/ui/dashboardRenderer.js 编译产物）===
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
        const PLAN_COMMON = ${planCommonLiteral};

        // ===== 状态（单面板：只有一个当前选中账户）=====
        var keyItems = [];              // updateKeyList 载荷（name/maskedKey/isActive/group）
        var overviewMap = {};           // name → dashboardOverviewResult 的 account 项
        var selectedName = null;        // 当前 Tab
        var currentTrendRange = '24h';
        var currentTrendTab = 'percentage';
        var lastTrendPoints = {};
        var chartRegistry = {};

        // === 主题色运行时解析（Chart.js canvas 不能直接用 CSS 变量）===
        function cssVar(name, fallback) {
            var v = getComputedStyle(document.body).getPropertyValue(name).trim();
            return v || fallback;
        }
        var CHART_TXT = cssVar('--vscode-charts-foreground', cssVar('--vscode-descriptionForeground', '#888888'));
        var CHART_LEGEND = cssVar('--vscode-descriptionForeground', '#888888');
        var CHART_GRID = cssVar('--vscode-editorGroup-border', 'rgba(128,128,128,0.25)');
        var CHART_BLUE = cssVar('--vscode-charts-blue', '#3794ff');
        var CHART_GREEN = cssVar('--vscode-charts-green', '#2ea043');
        var CHART_YELLOW = cssVar('--vscode-charts-yellow', '#dbab09');
        var CHART_ORANGE = cssVar('--vscode-charts-orange', '#d18616');
        var CHART_RED = cssVar('--vscode-charts-red', '#f85149');
        var CHART_PURPLE = cssVar('--vscode-charts-purple', '#b180d7');
        var CHART_PALETTE = [CHART_BLUE, CHART_PURPLE, CHART_ORANGE, CHART_GREEN, CHART_YELLOW, CHART_RED];
        function destroyCharts(name) { (chartRegistry[name] || []).forEach(function(c) { try { c.destroy(); } catch(e) {} }); chartRegistry[name] = []; }
        function regChart(name, chart) { if (!chartRegistry[name]) { chartRegistry[name] = []; } chartRegistry[name].push(chart); }

        // ===== 工具 =====
        function esc(s) {
            var d = document.createElement('div');
            d.textContent = s;
            return d.innerHTML;
        }
        function fmt(n) { return (n === undefined || n === null) ? '-' : Number(n).toLocaleString('en-US'); }
        function toast(text, type) {
            var old = document.querySelector('.toast'); if (old) old.remove();
            var el = document.createElement('div');
            el.className = 'toast ' + type + ' z-[9999] flex items-center gap-2 rounded-md border px-4 py-2.5 text-[13px] shadow-lg';
            el.textContent = (type === 'success' ? '✅ ' : '❌ ') + text;
            document.body.appendChild(el);
            setTimeout(function() { el.remove(); }, 3000);
        }
        function riskColor(risk) {
            return risk === 'critical' ? 'var(--danger)' : risk === 'warning' ? 'var(--warning)' : risk === 'offline' ? 'var(--fg-muted)' : 'var(--success)';
        }
        /** shadcn Skeleton：animate-pulse + bg-muted（Tailwind 提供） */
        function skeletonHtml() {
            return '<div class="p-5"><div class="mb-2 h-3.5 animate-pulse rounded-md bg-muted"></div><div class="mb-2 h-3.5 w-3/5 animate-pulse rounded-md bg-muted"></div><div class="mb-3 h-20 animate-pulse rounded-md bg-muted"></div><div class="h-3.5 w-2/5 animate-pulse rounded-md bg-muted"></div></div>';
        }
        /** 当前详情面板内的 result-area（唯一） */
        function currentArea() {
            return document.querySelector('#detailPanel .result-area');
        }
        /** 消息是否属于当前选中账户（过期结果直接丢弃，防止串台） */
        function isCurrent(name) { return name === selectedName; }

        // ===== 账户 Tab =====
        function renderTabs() {
            var nav = document.getElementById('accountTabs');
            if (!nav) return;
            if (!keyItems.length) { nav.innerHTML = ''; return; }
            nav.innerHTML = keyItems.map(function(k) {
                var ov = overviewMap[k.name];
                var data = ov && ov.data;
                var risk = (ov && ov.analytics) ? ov.analytics.risk : 'offline';
                var plan = data && data.planInfo ? data.planInfo.displayName : '';
                var cls = 'account-tab inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md border bg-card px-3 py-1 text-xs transition-colors hover:bg-accent'
                    + (k.name === selectedName ? ' active' : '') + (risk === 'offline' ? ' offline' : '');
                var badge = data
                    ? '<span class="font-semibold tabular-nums" style="color:' + riskColor(risk) + '">' + Math.round(data.tokenPercentage) + '%</span>'
                    : '<span class="font-semibold tabular-nums text-muted-foreground">…</span>';
                var planTag = plan ? '<span class="truncate text-[11px] text-muted-foreground">' + esc(plan) + '</span>' : '';
                var dot = '<span class="size-2 shrink-0 rounded-full" style="background:' + riskColor(risk) + '"></span>';
                var cur = k.isActive ? '<span class="badge">当前</span>' : '';
                return '<button class="' + cls + '" data-account="' + esc(k.name) + '" title="' + esc(k.name) + '" aria-label="查看 ' + esc(k.name) + '">'
                    + dot + '<span class="min-w-0 truncate font-semibold">' + esc(k.name) + cur + '</span>' + planTag + badge + '</button>';
            }).join('');
        }

        function selectAccount(name) {
            selectedName = name;
            destroyCharts(name);
            renderTabs();
            document.getElementById('detailPanel').innerHTML =
                '<div class="result-area" data-owner="' + esc(name) + '">' + skeletonHtml() + '</div>';
            vscode.postMessage({ command: 'queryKey', name: name });
        }

        // ===== 概览（Tab 徽标数据源；也承担"刷新"动作）=====
        function requestOverview() {
            var btn = document.getElementById('btnRefresh');
            var hint = document.getElementById('syncHint');
            if (btn) { btn.disabled = true; btn.textContent = '⟳ 刷新中…'; }
            if (hint) hint.textContent = '正在刷新全部账户…';
            vscode.postMessage({ command: 'requestDashboardOverview' });
        }

        function onOverview(overview) {
            var btn = document.getElementById('btnRefresh');
            var hint = document.getElementById('syncHint');
            if (btn) { btn.disabled = false; btn.textContent = '⟳ 刷新'; }
            overviewMap = {};
            (overview.accounts || []).forEach(function(a) { overviewMap[a.name] = a; });
            if (hint) hint.textContent = '最近同步 ' + esc(overview.generatedAt);
            if (!keyItems.length) {
                renderTabs();
                document.getElementById('detailPanel').innerHTML =
                    '<div class="empty-state">暂无 API Key，展开下方「Key 管理」添加第一个账户</div>';
                return;
            }
            // 自动选中优先级：保持当前选中 > 激活 Key > 第一个
            var next = selectedName;
            if (!next || !keyItems.some(function(k) { return k.name === next; })) {
                var active = keyItems.filter(function(k) { return k.isActive; })[0];
                next = (active && active.name) || keyItems[0].name;
            }
            selectAccount(next);
        }

        // ===== Key 管理（折叠区内）=====
        function renderKeyManager() {
            var box = document.getElementById('keyList');
            if (!box) return;
            if (!keyItems.length) {
                box.innerHTML = '<div class="empty-state">暂无 Key，请在上方表单添加</div>';
                return;
            }
            box.innerHTML = keyItems.map(function(k) {
                var price = overviewMap[k.name] && overviewMap[k.name].analytics
                    ? overviewMap[k.name].analytics.monthlyPrice : undefined;
                return '<div class="mgmt-row flex flex-wrap items-center justify-between gap-2.5 rounded-md border px-2.5 py-2 transition-colors hover:bg-accent" data-name="' + esc(k.name) + '">'
                    + '<div class="flex min-w-0 items-center gap-2"><span class="key-name truncate">' + esc(k.name) + '</span>'
                    + (k.isActive ? '<span class="badge shrink-0">当前</span>' : '')
                    + '<code class="key-mask truncate">' + esc(k.maskedKey) + '</code></div>'
                    + '<div class="flex flex-wrap items-center gap-1.5">'
                    + (k.isActive ? '' : '<button class="btn btn-small btn-secondary" data-action="setActive">设为当前</button>')
                    + '<input class="field h-6 w-20 text-xs" type="number" min="0" step="0.01" placeholder="月费" value="' + (price == null ? '' : price) + '" aria-label="本地月费（元）" />'
                    + '<button class="btn btn-small btn-secondary" data-action="savePrice">保存月费</button>'
                    + '<button class="btn btn-small btn-destructive" data-action="removeKey">删除</button>'
                    + '</div></div>';
            }).join('');
        }

        function addKey() {
            var n = document.getElementById('iName').value.trim();
            var k = document.getElementById('iKey').value.trim();
            var priceInput = document.getElementById('iMonthlyPrice');
            var rawPrice = priceInput.value.trim();
            var monthlyPrice = rawPrice === '' ? undefined : Number(rawPrice);
            if (!n || !k) { toast('请填写名称和Key', 'error'); return; }
            if (monthlyPrice !== undefined && (!Number.isFinite(monthlyPrice) || monthlyPrice < 0)) { toast('月费必须是非负数', 'error'); return; }
            vscode.postMessage({ command: 'addKey', name: n, key: k, monthlyPrice: monthlyPrice });
            document.getElementById('iName').value = '';
            document.getElementById('iKey').value = '';
            priceInput.value = '';
        }

        // ===== 事件绑定（全部委托，无内联 onclick）=====
        document.getElementById('btnAdd').addEventListener('click', addKey);
        document.getElementById('btnExport').addEventListener('click', function() {
            vscode.postMessage({ command: 'exportRequest' });
        });
        document.getElementById('btnRefresh').addEventListener('click', requestOverview);
        document.getElementById('iKey').addEventListener('keydown', function(e) {
            if (e.key === 'Enter') addKey();
        });
        document.getElementById('iName').addEventListener('keydown', function(e) {
            if (e.key === 'Enter') document.getElementById('iKey').focus();
        });

        // Tab 点击 → 直达详情（取代旧版"账户行 → 抽屉"二次点击）
        document.getElementById('accountTabs').addEventListener('click', function(e) {
            var tab = e.target.closest('[data-account]');
            if (!tab) return;
            var name = tab.dataset.account;
            if (name && name !== selectedName) selectAccount(name);
        });

        // Key 管理区操作
        document.getElementById('keyList').addEventListener('click', function(e) {
            var btn = e.target.closest('[data-action]');
            if (!btn) return;
            var row = btn.closest('.mgmt-row');
            if (!row) return;
            var name = row.dataset.name;
            var action = btn.dataset.action;
            if (action === 'setActive') {
                vscode.postMessage({ command: 'setActive', name: name });
            } else if (action === 'removeKey') {
                vscode.postMessage({ command: 'removeKey', name: name });
            } else if (action === 'savePrice') {
                var input = row.querySelector('.price-input');
                var raw = input ? input.value.trim() : '';
                var value = raw === '' ? undefined : Number(raw);
                if (value !== undefined && (!Number.isFinite(value) || value < 0)) { toast('月费必须是非负数', 'error'); return; }
                vscode.postMessage({ command: 'setMonthlyPrice', name: name, monthlyPrice: value });
            }
        });

        // 详情面板内操作（趋势范围/Tab 切换、查询失败重试）
        document.getElementById('detailPanel').addEventListener('click', function(e) {
            var btn = e.target.closest('[data-action]');
            if (!btn) return;
            var action = btn.dataset.action;
            var owner = selectedName;
            if (!owner) return;
            if (action === 'retryQuery') {
                var area = currentArea();
                if (area) area.innerHTML = skeletonHtml();
                vscode.postMessage({ command: 'queryKey', name: owner });
            } else if (action === 'toggleRange') {
                currentTrendRange = btn.dataset.range;
                btn.parentElement.querySelectorAll('.trend-toggle').forEach(function(item) { item.classList.remove('active'); });
                btn.classList.add('active');
                vscode.postMessage({ command: 'requestHistory', key: owner, range: currentTrendRange });
            } else if (action === 'toggleTrendTab') {
                currentTrendTab = btn.dataset.tab;
                btn.parentElement.querySelectorAll('.trend-tab').forEach(function(item) { item.classList.remove('active'); });
                btn.classList.add('active');
                var cached = lastTrendPoints[owner];
                if (cached && cached.length > 0) { destroyCharts(owner); renderTrendChart(owner, cached); }
            }
        });

        // ===== 扩展 → 前端消息处理 =====
        window.addEventListener('message', function(event) {
            var msg = event.data;

            if (msg.command === 'updateKeyList') {
                keyItems = msg.keys || [];
                // 当前账户被删除时清空详情（下次 overview 会自动重选）
                if (selectedName && !keyItems.some(function(k) { return k.name === selectedName; })) {
                    selectedName = null;
                    document.getElementById('detailPanel').innerHTML = '';
                }
                renderTabs();
                renderKeyManager();
                return;
            }

            if (msg.command === 'dashboardOverviewResult') { onOverview(msg.overview); return; }

            if (msg.command === 'queryStart') {
                if (isCurrent(msg.name)) {
                    var sArea = currentArea();
                    if (sArea) sArea.innerHTML = skeletonHtml();
                }
                return;
            }

            if (msg.command === 'queryResult') {
                if (!isCurrent(msg.name)) return;  // 用户已切 Tab，过期结果丢弃
                var el = currentArea();
                if (!el) return;
                if (typeof window.buildDashboard !== 'function') {
                    el.innerHTML = '<div class="error-card"><p>❌ 看板渲染器加载失败，请关闭面板重新打开</p></div>';
                    return;
                }
                destroyCharts(msg.name);
                el.innerHTML = window.buildDashboard(msg.data, PLAN_COMMON);
                // v8：模型分布已是纯 HTML 条形（dashboardRenderer 输出），无 canvas 图表；
                // 仅趋势图走 Chart.js，数据由 requestHistory 异步到达后渲染。
                setTimeout(function() {
                    vscode.postMessage({ command: 'requestHistory', key: msg.name, range: currentTrendRange });
                }, 60);
                vscode.postMessage({ command: 'requestPrediction', key: msg.name });
                return;
            }

            if (msg.command === 'queryError') {
                if (!isCurrent(msg.name)) return;
                var eArea = currentArea();
                if (eArea) {
                    eArea.innerHTML = '<div class="error-card"><p class="mb-1 text-[13px]">❌ ' + esc(msg.text) + '</p><button class="btn btn-secondary retry-btn" data-action="retryQuery">🔄 重试</button></div>';
                }
                return;
            }

            // 三指标预测：填充 quota-card 速率 + 三张 ETA 卡
            if (msg.command === 'prediction3Result') {
                if (!isCurrent(msg.name)) return;
                var area3 = currentArea();
                if (!area3) return;
                var preds = { '5h': msg.p5h, 'weekly': msg.pWeekly, 'mcp': msg.pMcp };
                Object.keys(preds).forEach(function(metric) {
                    var p = preds[metric];
                    var rateEl = area3.querySelector('.qc-rate[data-metric="' + metric + '"]');
                    if (rateEl && p) {
                        if (p.kind === 'estimate') {
                            rateEl.innerHTML = '<span class="rate-up">+' + p.slopePerHour.toFixed(1) + '%/h</span>'
                                + '<span class="rate-meta">基于 ' + p.basedOnPoints + ' 点</span>';
                        } else if (p.kind === 'insufficient') {
                            rateEl.innerHTML = '<span class="rate-muted">数据不足</span>';
                        } else {
                            rateEl.innerHTML = '<span class="rate-muted">消耗平稳</span>';
                        }
                    }
                    var cardEl = area3.querySelector('.prediction-card[data-metric="' + metric + '"]');
                    var bodyEl = cardEl ? cardEl.querySelector('.pc-body') : null;
                    if (bodyEl) bodyEl.innerHTML = p ? renderEtaBody(p) : '<div class="pc-line">暂无数据</div>';
                });
                return;
            }

            // 历史趋势（缓存 points 供 Tab 本地切换）
            if (msg.command === 'historyResult') {
                if (!isCurrent(msg.name)) return;
                var hArea = currentArea();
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
                return;
            }

            if (msg.command === 'toast') { toast(msg.text, msg.type); return; }
            // summaryResult / multiCompareResult / predictionResult：旧界面消息，v0.8 不再消费
        });

        // ===== 趋势图渲染（percentage / absolute / metrics 三 Tab）=====
        function renderTrendChart(name, points) {
            var area = currentArea();
            if (!area || name !== selectedName) return;
            var canvas = area.querySelector('.chart-trend');
            if (!canvas || typeof Chart === 'undefined') return;
            canvas.style.display = 'block';
            var empty = area.querySelector('.trend-empty');
            if (empty) empty.remove();
            var labels = points.map(function(p) { return new Date(p.ts).toLocaleString(); });
            var ds = [];
            if (currentTrendTab === 'percentage') {
                ds.push({ label: '5h %', data: points.map(function(p){return p.pct5h;}), borderColor: CHART_GREEN, fill: false, tension: 0.3, spanGaps: true });
                if (points.some(function(p){return p.pctWeekly != null;})) ds.push({ label: '周限额 %', data: points.map(function(p){return p.pctWeekly;}), borderColor: CHART_YELLOW, fill: false, tension: 0.3, spanGaps: true });
                if (points.some(function(p){return p.pctMcp != null;})) ds.push({ label: 'MCP %', data: points.map(function(p){return p.pctMcp;}), borderColor: CHART_PURPLE, fill: false, tension: 0.3, spanGaps: true });
            } else if (currentTrendTab === 'absolute') {
                // 2026-08 积分制：used5h/total5h 为积分口径（未知套餐 undefined→spanGaps 跳过）
                ds.push({ label: '5h 已用积分', data: points.map(function(p){return p.used5h;}), borderColor: CHART_BLUE, fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: '5h 积分额度', data: points.map(function(p){return p.total5h;}), borderColor: CHART_BLUE, borderDash: [5,5], fill: false, tension: 0, spanGaps: true });
            } else {
                ds.push({ label: '模型调用 (24h)', data: points.map(function(p){return p.callCount;}), borderColor: CHART_BLUE, fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: 'Token 产出 (24h)', data: points.map(function(p){return p.tokensUsage;}), borderColor: CHART_GREEN, fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: '网络搜索 (24h)', data: points.map(function(p){return p.searchCount;}), borderColor: CHART_YELLOW, fill: false, tension: 0.3, spanGaps: true });
                ds.push({ label: 'Web 读取 (24h)', data: points.map(function(p){return p.webReadCount;}), borderColor: CHART_ORANGE, fill: false, tension: 0.3, spanGaps: true });
            }
            var yMax = currentTrendTab === 'percentage' ? 100 : undefined;
            regChart(name, new Chart(canvas, {
                type: 'line',
                data: { labels: labels, datasets: ds },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: yMax, ticks: { color: CHART_TXT }, grid: { color: CHART_GRID } }, x: { ticks: { color: CHART_TXT, maxTicksLimit: 8 }, grid: { color: CHART_GRID } } },
                    plugins: { legend: { position: 'bottom', labels: { color: CHART_LEGEND } } }
                }
            }));
        }

        // 单张 ETA 行渲染（estimate / insufficient / noTrend 三分支）。
        // v8.1 文案精简：日期去年份（跨年才带）、置信度与"仅供参考"合并为一段，
        // 保证在预测横条单行内完整显示不截断。
        function renderEtaBody(p) {
            if (p.kind === 'insufficient') { return '<span class="pc-line">数据不足，暂无法预测</span>'; }
            if (p.kind === 'noTrend') { return '<span class="pc-line">趋势平稳，无耗尽风险</span>'; }
            var etaDate = new Date(Date.now() + p.etaMs);
            var now = new Date();
            var year = etaDate.getFullYear() !== now.getFullYear() ? etaDate.getFullYear() + '-' : '';
            var mm = String(etaDate.getMonth() + 1).padStart(2, '0');
            var dd = String(etaDate.getDate()).padStart(2, '0');
            var hh = String(etaDate.getHours()).padStart(2, '0');
            var mi = String(etaDate.getMinutes()).padStart(2, '0');
            var confTxt = p.confidence === 'low' ? '低置信度' : '中置信度';
            return '<span class="pc-line">预计 ' + year + mm + '-' + dd + ' ' + hh + ':' + mi + ' 耗尽</span>'
                + '<span class="pc-conf">' + confTxt + ' · 仅供参考</span>';
        }

        // ===== 初始化：Key 列表 + 全量概览（自动选中激活账户）=====
        vscode.postMessage({ command: 'requestKeyList' });
        requestOverview();
`;
}
