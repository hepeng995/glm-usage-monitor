/**
 * Dashboard 渲染器（v8 单屏紧凑布局）
 *
 * v8 设计目标：**单屏无滚动**——所有配额/趋势/预测/模型信息压缩进一张网格看板：
 *
 *   ┌ board-head ──────────────────────────────────────────────┐
 *   │ Max · ¥469/月 · 28,000/5h · 140,000/周      同步 12:00   │
 *   ├ board-main（三列）───────────────────────────────────────┤
 *   │ ┌ 5h 配额 ┐  ┌ 历史趋势（主体）────────────┐  ┌ 周限额   ┐ │
 *   │ │ 大号%   │  │ 1h/24h/7d/30d + 三Tab      │  │ % + 进度 │ │
 *   │ │ 进度条  │  │ chart-trend                 │  ├─────────┤ │
 *   │ │ 已用/剩 │  ├ 预测条（5h/周/MCP 三段）───┤  │ MCP 月度 │ │
 *   │ │ 重置    │  └─────────────────────────────┘  │ 明细     │ │
 *   │ └────────┘                                   └─────────┘ │
 *   ├ board-foot（跨全宽）─────────────────────────────────────┤
 *   │ 模型(24h): GLM-5.3 ▇▇▇▇▇ 37.0M …  │ 调用438 · Token37.2M │
 *   └──────────────────────────────────────────────────────────┘
 *
 * 相对 v7 删除的独立区块（信息并入对应面板，不丢数据）：
 *   - plan-card 整卡 → board-head 一行（描述/tip 进 title 悬浮）
 *   - 5h 270° 环 → 横向进度条（省 140px 高度）
 *   - reset-countdown-card → 并入各配额面板"⏳ xx 后重置"行
 *   - model-table 表格 + Chart.js 柱/饼图 → 纯 HTML 模型条形（零 canvas、零高度浪费）
 *   - metrics-grid 统计卡 → 底部 chip 行
 *
 * 前端契约钩子（htmlTemplateBuilder.buildScript 依赖，勿改名）：
 *   .qc-rate[data-metric] / .prediction-card[data-metric] .pc-body /
 *   .chart-trend + .chart-trend-wrap / .trend-toggle[data-range] / .trend-tab[data-tab]
 *
 * 安全不变量：所有动态字符串过 esc()；纯函数返回 HTML 字符串，无 DOM 副作用。
 * 模块独立性约束：禁止运行时 import（浏览器沙箱 require 不可用），仅 type-only。
 */

import type { UsageData } from '../api/types';

/**
 * 共享套餐规则类型（与 plans.ts PLAN_COMMON 结构一致）。
 * 前端由 buildScript 注入同名 const PLAN_COMMON 全局，与本类型保持一致。
 */
export interface PlanCommon {
    readonly models: readonly string[];
    readonly highTierMultiplier: string;
    readonly usageMechanism: string;
    readonly monthlyValueNote: string;
}

/**
 * 当前布局版本。任何改变 buildDashboard 输出 DOM 结构的改动都必须 bump。
 * v8: 2026-08 单屏紧凑网格重构（shadcn 设计语言，删环/删卡/删表，信息并入面板行）。
 */
export const LAYOUT_VERSION = 'v8';

/**
 * HTML 转义（纯字符串替换，脱离 DOM 环境；覆盖 & < > " ' 五个关键字符）。
 */
function esc(s: string): string {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 数字格式化（undefined/null 显示 '-'，否则 en-US 千分位）。 */
function fmt(n: number | undefined | null): string {
    return (n === undefined || n === null) ? '-' : Number(n).toLocaleString('en-US');
}

/**
 * 百分比 → 状态色（≥85 红 / ≥60 黄 / 其他 绿）。
 * 返回 CSS 主题变量（--vscode-charts-*）+ lvl-* class（CSS 按类着色）。
 */
function getColorInfo(p: number): { cls: string; color: string; fallback: string } {
    if (p >= 85) return { cls: 'lvl-error', color: 'var(--vscode-charts-red, #f85149)', fallback: '#f85149' };
    if (p >= 60) return { cls: 'lvl-warning', color: 'var(--vscode-charts-yellow, #dbab09)', fallback: '#dbab09' };
    return { cls: 'lvl-safe', color: 'var(--vscode-charts-green, #2ea043)', fallback: '#2ea043' };
}

/** 重置倒计时文本（未知/已过期兜底）。 */
function resetTxt(ts: number | undefined): string {
    if (!ts) return '未知';
    const d = ts - Date.now();
    if (d <= 0) return '即将重置';
    const h = Math.floor(d / 3600000);
    const m = Math.floor((d % 3600000) / 60000);
    if (h > 24) { return Math.floor(h / 24) + '天' + (h % 24) + '时'; }
    return h + '时' + m + '分';
}

/** 横向进度条（shadcn Progress 风格，纯 HTML；lvl-* 语义类置尾便于测试断言）。 */
function meter(pct: number, cls: string): string {
    const w = Math.max(0, Math.min(100, pct)).toFixed(1);
    return '<div class="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow="' + Math.round(pct) + '"><div class="h-full rounded-full transition-[width] duration-500 meter-fill ' + cls + '-bg" style="width:' + w + '%"></div></div>';
}

/** 键值行（标签 + 值）。 */
function kv(label: string, value: string): string {
    return '<div class="flex items-baseline justify-between gap-2 text-xs text-muted-foreground"><span class="shrink-0">' + label + '</span><b class="min-w-0 text-right font-semibold tabular-nums text-foreground">' + value + '</b></div>';
}

/**
 * 顶行：套餐徽标 + 积分额度 + 同步时间（原 plan-card 整卡的压缩版）。
 * 完整套餐说明（描述/倍率/机制）进 title 悬浮提示，不占版面。
 */
function buildBoardHead(d: UsageData, planCommon: PlanCommon): string {
    const pi = d.planInfo;
    const planName = pi ? pi.displayName : (d.planLevel ? d.planLevel.toUpperCase() : 'STANDARD');
    const tip = pi
        ? pi.description + ' | ' + planCommon.highTierMultiplier + ' | ' + planCommon.usageMechanism + ' | ' + planCommon.monthlyValueNote
        : planCommon.usageMechanism;
    let meta = '';
    if (pi) {
        meta = '¥' + pi.priceMonthly + '/月 · ' + fmt(pi.creditsPer5h) + '/5h · ' + fmt(pi.creditsPerWeek) + '/周 · MCP ' + fmt(pi.mcpMonthlyQuota) + '次';
    }
    return '<div class="board-head flex items-center gap-2.5 rounded-lg border bg-card px-3 py-1.5" title="' + esc(tip) + '">'
        + '<span class="shrink-0 text-[13px] font-bold text-primary bh-plan">' + esc(planName) + '</span>'
        + '<span class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground bh-meta">' + esc(meta) + '</span>'
        + '<span class="shrink-0 text-[11px] text-muted-foreground bh-sync">同步 ' + esc(d.queryTime) + '</span>'
        + '</div>';
}

/**
 * 左列：5h 滚动配额面板（大号百分比 + 进度条 + 已用/剩余/重置 + 速率钩子）。
 */
function buildPanel5h(d: UsageData): string {
    let html = '<section class="panel panel-5h flex min-w-0 flex-col gap-1.5 rounded-lg border border-t-2 border-t-chart-blue bg-card p-3"><div class="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">⚡ 5h 滚动配额</div>';
    if (!d.quotaAvailable) {
        html += '<div class="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">⚠️ 配额接口请求失败，百分比暂不可靠，请刷新重试</div>';
    } else {
        const pct = Math.round(d.tokenPercentage || 0);
        const c = getColorInfo(d.tokenPercentage || 0);
        const remaining = (d.tokenTotal != null && d.tokenUsed != null) ? (d.tokenTotal - d.tokenUsed) : undefined;
        html += '<div class="text-[40px] font-bold leading-none tabular-nums huge-pct ' + c.cls + '-text">' + pct + '<small class="text-lg font-semibold">%</small></div>';
        html += meter(d.tokenPercentage || 0, c.cls);
        html += kv('已用积分', fmt(d.tokenUsed) + ' / ' + fmt(d.tokenTotal));
        html += kv('剩余', fmt(remaining));
        html += kv('⏳ 重置', resetTxt(d.nextResetTime));
        html += '<div class="qc-rate" data-metric="5h"><span class="rate-muted">…</span></div>';
    }
    html += '</section>';
    return html;
}

/**
 * 中列：历史趋势（Chart.js 唯一保留下来的 canvas）+ 紧凑预测条。
 * 范围(1h/24h/7d/30d)与 Tab(百分比/绝对/指标) 合并为面板头部的两排小按钮。
 */
function buildTrendPanel(): string {
    // panel-trend 同时挂 trend-section class：buildScript 的空历史提示选择器依赖它（v0.10 修复失效钩子）
    return '<section class="panel panel-trend trend-section flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-3">'
        + '<div class="flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">📈 历史趋势'
        + '<span class="flex gap-1">'
        + '<button class="btn btn-small btn-secondary trend-toggle" data-action="toggleRange" data-range="1h">1h</button>'
        + '<button class="btn btn-small btn-secondary trend-toggle active" data-action="toggleRange" data-range="24h">24h</button>'
        + '<button class="btn btn-small btn-secondary trend-toggle" data-action="toggleRange" data-range="7d">7d</button>'
        + '<button class="btn btn-small btn-secondary trend-toggle" data-action="toggleRange" data-range="30d">30d</button>'
        + '</span></div>'
        + '<div class="flex flex-wrap gap-1.5">'
        + '<button class="btn btn-small btn-secondary trend-tab active" data-action="toggleTrendTab" data-tab="percentage">百分比</button>'
        + '<button class="btn btn-small btn-secondary trend-tab" data-action="toggleTrendTab" data-tab="absolute">绝对用量</button>'
        + '<button class="btn btn-small btn-secondary trend-tab" data-action="toggleTrendTab" data-tab="metrics">24h 指标</button>'
        + '</div>'
        + '<div class="chart-trend-wrap"><canvas class="chart-trend"></canvas></div>'
        + '<div class="flex flex-col gap-1">'
        + '<div class="prediction-card flex min-w-0 items-center gap-2 rounded-md border border-l-2 border-l-chart-blue bg-foreground/[0.02] px-2 py-1" data-metric="5h"><span class="w-8 shrink-0 text-[10px] font-bold uppercase text-muted-foreground">5h</span><div class="pc-body min-w-0 flex-1">…</div></div>'
        + '<div class="prediction-card flex min-w-0 items-center gap-2 rounded-md border border-l-2 border-l-chart-purple bg-foreground/[0.02] px-2 py-1" data-metric="weekly"><span class="w-8 shrink-0 text-[10px] font-bold uppercase text-muted-foreground">周</span><div class="pc-body min-w-0 flex-1">…</div></div>'
        + '<div class="prediction-card flex min-w-0 items-center gap-2 rounded-md border border-l-2 border-l-chart-orange bg-foreground/[0.02] px-2 py-1" data-metric="mcp"><span class="w-8 shrink-0 text-[10px] font-bold uppercase text-muted-foreground">MCP</span><div class="pc-body min-w-0 flex-1">…</div></div>'
        + '</div>'
        + '</section>';
}

/**
 * 右列：周限额 + MCP 月度（上下两块，各含进度条/数值/重置/速率钩子）。
 */
function buildRightCol(d: UsageData): string {
    let html = '<div class="col-right grid min-h-0 grid-rows-2 gap-2">';

    // 周限额
    html += '<section class="panel panel-weekly flex min-w-0 flex-col gap-1.5 rounded-lg border border-t-2 border-t-chart-purple bg-card p-3"><div class="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">📅 周限额</div>';
    if (d.weeklyPercentage === undefined) {
        html += '<div class="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">该套餐无此限额</div>';
    } else {
        const wp = Math.round(d.weeklyPercentage);
        const c = getColorInfo(d.weeklyPercentage);
        html += '<div class="text-[26px] font-bold leading-none tabular-nums mid-pct ' + c.cls + '-text">' + wp + '<small class="text-[13px] font-semibold">%</small></div>';
        html += meter(d.weeklyPercentage, c.cls);
        if (d.weeklyUsed !== undefined && d.weeklyTotal !== undefined) {
            html += kv('已用积分', fmt(d.weeklyUsed) + ' / ' + fmt(d.weeklyTotal));
        }
        html += kv('⏳ 重置', resetTxt(d.weeklyNextResetTime));
        html += '<div class="qc-rate" data-metric="weekly"><span class="rate-muted">…</span></div>';
    }
    html += '</section>';

    // MCP 月度（次数语义 + 三工具明细行内显示）
    html += '<section class="panel panel-mcp flex min-w-0 flex-col gap-1.5 rounded-lg border border-t-2 border-t-chart-orange bg-card p-3"><div class="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">🔧 MCP 月度</div>';
    if (d.mcpPercentage === undefined) {
        html += '<div class="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">该套餐无此限额</div>';
    } else {
        const mp = Math.round(d.mcpPercentage);
        const c = getColorInfo(d.mcpPercentage);
        html += '<div class="text-[26px] font-bold leading-none tabular-nums mid-pct ' + c.cls + '-text">' + mp + '<small class="text-[13px] font-semibold">%</small></div>';
        html += meter(d.mcpPercentage, c.cls);
        html += kv('已用次数', fmt(d.mcpCurrentValue) + ' / ' + fmt(d.mcpTotal));
        if (d.mcpRemaining !== undefined) {
            html += kv('剩余', fmt(d.mcpRemaining) + ' 次');
        }
        const det = d.usageDetailsMap?.['mcp'];
        if (det && det.length > 0) {
            html += '<div class="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground"><span class="shrink-0">明细</span><b class="min-w-0 text-right text-[11px] font-medium text-foreground">' + det.map(t => esc(t.modelCode) + ' ' + fmt(t.usage)).join(' · ') + '</b></div>';
        }
        html += '<div class="qc-rate" data-metric="mcp"><span class="rate-muted">…</span></div>';
    }
    html += '</section>';

    html += '</div>';
    return html;
}

/**
 * 底条：模型用量（纯 HTML 条形，替代原 Chart.js 柱/饼 + 表格）+ 24h 统计 chips。
 */
function buildFoot(d: UsageData): string {
    let html = '<footer class="board-foot grid items-stretch gap-2 [grid-template-columns:1.6fr_1fr]">';

    // 模型条形（全部模型各一行，占比按 Token 合计）
    html += '<div class="flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-3 py-2"><div class="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">🤖 模型 (24h)</div>';
    const list = d.modelUsageList || [];
    if (list.length === 0) {
        html += '<div class="text-xs text-muted-foreground">暂无模型调用数据</div>';
    } else {
        const total = list.reduce((s, it) => s + Math.max(0, it.totalTokens || 0), 0);
        for (const it of list) {
            const ratio = total > 0 ? (Math.max(0, it.totalTokens || 0) / total) * 100 : 0;
            html += '<div class="flex items-center gap-2 text-[11px]">'
                + '<span class="w-[88px] shrink-0 truncate font-semibold">' + esc(it.modelName) + '</span>'
                + '<div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"><div class="h-full rounded-full bg-chart-blue" style="width:' + ratio.toFixed(1) + '%"></div></div>'
                + '<span class="w-16 shrink-0 text-right tabular-nums text-muted-foreground">' + fmt(it.totalTokens) + '</span>'
                + '</div>';
        }
    }
    html += '</div>';

    // 24h 统计 chips
    html += '<div class="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card px-3 py-2"><div class="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">📊 24h 统计</div><div class="flex flex-wrap gap-1.5">';
    html += '<span class="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground">调用 <b class="font-semibold tabular-nums text-foreground">' + fmt(d.modelCallCount) + '</b></span>';
    html += '<span class="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground">Token <b class="font-semibold tabular-nums text-foreground">' + fmt(d.modelTokensUsage) + '</b></span>';
    html += '<span class="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground">搜索 <b class="font-semibold tabular-nums text-foreground">' + fmt(d.networkSearchCount) + '</b></span>';
    html += '<span class="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground">抓取 <b class="font-semibold tabular-nums text-foreground">' + fmt(d.webReadCount) + '</b></span>';
    html += '</div></div>';

    html += '</footer>';
    return html;
}

/**
 * 构建单屏看板 HTML 片段。
 *
 * @param d 已处理的用量数据
 * @param planCommon 共享套餐规则（前端注入 PLAN_COMMON 全局，测试可显式传值）
 */
export function buildDashboard(d: UsageData, planCommon: PlanCommon): string {
    let html = '<div class="board flex flex-col gap-2">';
    html += buildBoardHead(d, planCommon);
    html += '<div class="board-main grid items-stretch gap-2.5 [grid-template-columns:minmax(220px,300px)_1fr_minmax(220px,300px)]">';
    html += buildPanel5h(d);
    html += buildTrendPanel();
    html += buildRightCol(d);
    html += '</div>';
    html += buildFoot(d);
    html += '</div>';
    return html;
}
