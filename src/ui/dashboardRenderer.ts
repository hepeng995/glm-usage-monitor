/**
 * Dashboard 渲染器（v1 布局）
 *
 * 从 htmlTemplateBuilder.ts 内联 buildDashboard 提取而来（T1，webview-dashboard-revamp 计划），
 * 使前端渲染逻辑可被 Node 侧单元测试覆盖（snapshot/结构断言）。
 *
 * 注入到 Webview 的方式：htmlTemplateBuilder.buildScript() 通过 loadDashboardRendererInline()
 * 在构建期读取本文件编译产物（out/ui/dashboardRenderer.js），用 IIFE 包裹（模拟 CommonJS exports）
 * 注入到 <script> 标签内，前端调用方通过 window.buildDashboard / window.LAYOUT_VERSION 访问。
 *
 * 安全不变量（继承自 htmlTemplateBuilder）：
 *   1. 所有动态字符串（key name / plan display / queryTime 等）过 esc() 转义后再拼接
 *   2. 函数纯返回 HTML 字符串，无 DOM/全局副作用
 *
 * 模块独立性约束：
 *   - 禁止 import 任何运行时依赖（浏览器沙箱中 require 不可用）
 *   - 允许 type-only import（tsc 编译后被擦除，不影响前端注入）
 *   - PLAN_COMMON 由调用方作为参数传入（前端已有同名全局，测试时可显式构造）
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
 * 当前 result-area 布局版本。
 *
 * renderKeyList 恢复保存的快照时用于版本比对：保存的 innerHTML 里写入的版本
 * 若与当前版本不一致，则丢弃该 owner 的快照（不恢复，避免新旧布局错乱混用）。
 *
 * 版本演进约定：
 *   - v1: 2024-12 首版提取（T1 建立）
 *   - v2: 2026-08 三限额独立卡片重构（T10：删除 hero-stats 多环嵌套，
 *         改为 .quota-cards 三卡网格，5h/周/MCP 各自视觉语言）
 *   - v3: 2026-08 T11+T13 合并：三卡新增 .qc-rate 速率占位（前端 prediction3Result 填充），
 *         MCP 卡新增 usageDetails 明细（search-prime/web-reader/zread 三类）+ 剩余次数显示
 *   - v4: 2026-08 T12 趋势图扩展：trend-section 新增 .trend-tabs 三 Tab 切换按钮
 *         （百分比/绝对用量/24h 指标），前端按 currentTrendTab 重渲染 chart（destroyCharts 后重建）
 *   - v5: 2026-08 T15 集成收尾：quota-cards 后新增独立 .reset-countdown-card，聚合 5h/周
 *         nextResetTime，临近重置（<30min 且 >0）行加 .rcc-countdown-urgent 高亮 + ⚠️ 图标。
 *         MCP 无 mcpNextResetTime 字段（types.ts 确认），不纳入倒计时聚合。
 *   - 后续任何改变 buildDashboard 输出 DOM 结构的改动都必须 bump 此版本
 */
export const LAYOUT_VERSION = 'v5';

/**
 * HTML 转义（替换原前端 DOM-based esc()）。
 *
 * 原 esc() 用 `document.createElement('div').textContent = s; return div.innerHTML;`，
 * 等价覆盖 5 个关键字符（& < > " '）。本模块脱离 DOM 环境（Node 测试 + Webview 注入），
 * 改为纯字符串替换，转义结果与浏览器 textContent/innerHTML 序列化一致。
 */
function esc(s: string): string {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 数字格式化（对应原前端 fmt()，undefined/null 显示 '-'，否则 en-US 千分位）。 */
function fmt(n: number | undefined | null): string {
    return (n === undefined || n === null) ? '-' : Number(n).toLocaleString('en-US');
}

/** 百分比 → 颜色（对应原前端 getColorInfo()，≥85 红 / ≥60 黄 / 其他 绿）。 */
function getColorInfo(p: number): { hex: string; rgb: string } {
    if (p >= 85) return { hex: '#f85149', rgb: '248,81,73' };
    if (p >= 60) return { hex: '#dbab09', rgb: '219,171,9' };
    return { hex: '#2ea043', rgb: '46,160,67' };
}

/** 重置倒计时文本（对应原前端 resetTxt()，时间未知显示"未知"，已过期显示"即将重置..."）。 */
function resetTxt(ts: number | undefined): string {
    if (!ts) return '未知';
    const d = ts - Date.now();
    if (d <= 0) return '即将重置...';
    return Math.floor(d / 3600000) + '小时 ' + Math.floor((d % 3600000) / 60000) + '分';
}

/**
 * 构建 5h 滚动配额卡片（蓝色系 / 环形 / ⚡，T10）。
 *
 * 正常态：140×140 单环（r=58）+ 百分比大字 + 已用 Token / 配额上限 / 重置倒计时。
 * quotaAvailable=false：卡内 .qc-warn 警告条（不渲染环），周/MCP 卡不受影响。
 */
function buildQuotaCard5h(d: UsageData): string {
    let html = '<div class="quota-card quota-card-5h">';
    html += '<div class="qc-header"><span class="qc-icon">⚡</span><span class="qc-name">5h 滚动配额</span></div>';
    html += '<div class="qc-body">';
    if (!d.quotaAvailable) {
        html += '<div class="qc-warn">⚠️ 配额接口请求失败，5h 百分比数据暂不可靠</div>';
    } else {
        const p = Math.round(d.tokenPercentage || 0);
        const c = getColorInfo(d.tokenPercentage || 0);
        const r = 58;
        const circ = 2 * Math.PI * r;
        const targetOffset = (circ * (1 - (d.tokenPercentage || 0) / 100)).toFixed(2);
        html += '<div class="qc-ring-wrapper">';
        html += '<svg class="ring-svg" width="140" height="140" viewBox="0 0 140 140">';
        html += '<circle class="ring-circle ring-bg" cx="70" cy="70" r="' + r + '"/>';
        html += '<circle class="ring-circle ring-fg" data-target-offset="' + targetOffset + '" cx="70" cy="70" r="' + r + '" stroke="' + c.hex + '" stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + circ.toFixed(2) + '"/>';
        html += '</svg>';
        html += '<div class="qc-ring-content"><div class="qc-val" style="color:' + c.hex + '">' + p + '%</div><div class="qc-sub">已用</div></div>';
        html += '</div>';
        html += '<div class="qc-details">';
        html += '<div><div class="cd-label">已用 Token</div><div class="cd-val">' + fmt(d.tokenUsed) + '</div><div class="cd-sub">配额上限 ' + fmt(d.tokenTotal) + '</div></div>';
        html += '<div><div class="cd-label">⏳ 下次重置</div><div class="cd-val">' + resetTxt(d.nextResetTime) + '</div></div>';
        html += '</div>';
        // T11: 消耗速率占位（前端 prediction3Result handler 按 Prediction.kind 三分支填充：
        // estimate → +X%/h / insufficient → 数据不足 / noTrend → 消耗平稳）
        html += '<div class="qc-rate" data-metric="5h">预测加载中...</div>';
    }
    html += '</div></div>';
    return html;
}

/**
 * 构建周限额卡片（紫色系 / 横向进度条 / 📅，T10）。
 *
 * T2 探针证实：API 不返回周限额绝对值（无 total/usage），仅有 weeklyPercentage +
 * weeklyNextResetTime。故本卡只显示百分比 + 倒计时，绝不编造绝对值。
 * 老套餐（weeklyPercentage === undefined）：显示 .qc-placeholder "该套餐无此限额"。
 */
function buildQuotaCardWeekly(d: UsageData): string {
    let html = '<div class="quota-card quota-card-weekly">';
    html += '<div class="qc-header"><span class="qc-icon">📅</span><span class="qc-name">周限额周期</span></div>';
    html += '<div class="qc-body">';
    if (d.weeklyPercentage === undefined) {
        html += '<div class="qc-placeholder">该套餐无此限额</div>';
    } else {
        const wp = Math.round(d.weeklyPercentage);
        const c = getColorInfo(wp);
        html += '<div class="qc-bigval"><span class="qc-pct" style="color:' + c.hex + '">' + wp + '%</span></div>';
        html += '<div class="progress-track qc-progress"><div class="progress-bar" data-width="' + wp + '%" style="width:0;background:' + c.hex + '"></div></div>';
        html += '<div class="cd-sub">周重置倒计时: ' + resetTxt(d.weeklyNextResetTime) + '</div>';
        // T11: 消耗速率占位（同 5h 卡，前端 prediction3Result 填充）
        html += '<div class="qc-rate" data-metric="weekly">预测加载中...</div>';
    }
    html += '</div></div>';
    return html;
}

/**
 * 构建 MCP 月度配额卡片（橙色系 / 数字大屏 / 🔧，T10）。
 *
 * MCP 为次数语义（TIME_LIMIT），显示百分比大字 + 已用/总量（带"次"单位）。
 * T13 扩展：
 *   - usageDetails 明细：当 d.usageDetailsMap['mcp'] 存在且非空时，展示三类工具
 *     （search-prime/web-reader/zread）各自的 usage（小表格行）。T2 探针证实仅 MCP 项返回。
 *   - 剩余次数：当 d.mcpRemaining !== undefined 时显示"剩余 N 次"（T2 新发现字段）。
 *   - 消耗速率占位 .qc-rate（T11，前端 prediction3Result 填充）。
 * 老套餐（mcpPercentage === undefined）：显示 .qc-placeholder "该套餐无此限额"。
 */
function buildQuotaCardMcp(d: UsageData): string {
    let html = '<div class="quota-card quota-card-mcp">';
    html += '<div class="qc-header"><span class="qc-icon">🔧</span><span class="qc-name">MCP 月度资源池</span></div>';
    html += '<div class="qc-body">';
    if (d.mcpPercentage === undefined) {
        html += '<div class="qc-placeholder">该套餐无此限额</div>';
    } else {
        const mp = Math.round(d.mcpPercentage);
        const c = getColorInfo(mp);
        html += '<div class="qc-gauge">';
        html += '<div class="qc-pct qc-pct-lg" style="color:' + c.hex + '">' + mp + '%</div>';
        html += '<div class="qc-counts">已用 <strong>' + fmt(d.mcpCurrentValue) + '</strong> / 总量 <strong>' + fmt(d.mcpTotal) + '</strong> 次</div>';
        // T13: 剩余次数（mcpRemaining 可得时；T2 探针 = usage - currentValue）
        if (d.mcpRemaining !== undefined) {
            html += '<div class="cd-sub">剩余 ' + fmt(d.mcpRemaining) + ' 次</div>';
        }
        html += '</div>';
        // T13: usageDetails 明细（T2 探针证实仅 MCP 项返回，3 类固定：search-prime/web-reader/zread）
        const mcpDetails = d.usageDetailsMap?.['mcp'];
        if (mcpDetails && mcpDetails.length > 0) {
            html += '<div class="qc-mcp-details">';
            html += '<div class="cd-label">MCP 工具明细</div>';
            for (const item of mcpDetails) {
                // esc 防御性转义（modelCode 来自 API，理论固定但遵循安全不变量）
                html += '<div class="qc-detail-row"><span>' + esc(item.modelCode) + '</span><span>' + fmt(item.usage) + '</span></div>';
            }
            html += '</div>';
        }
        // T11: 消耗速率占位（同 5h/周卡，前端 prediction3Result 填充）
        html += '<div class="qc-rate" data-metric="mcp">预测加载中...</div>';
    }
    html += '</div></div>';
    return html;
}

/**
 * 构建独立重置倒计时卡片（T15 集成收尾）。
 *
 * 聚合 5h nextResetTime + 周限额 weeklyNextResetTime，逐行展示剩余时间。
 * 临近重置（剩余 >0 且 < 30min）的行追加 `.rcc-countdown-urgent` 高亮 class + ⚠️ 图标，
 * 阈值与 statusBar.ts nearestResetMs 一致（T4 决策）。
 *
 * 数据源约束：
 *   - 5h 行仅在 quotaAvailable=true 时展示（数据可靠；false 时跳过，与 5h 卡 .qc-warn 一致策略）
 *   - 周限额行仅在 weeklyPercentage !== undefined 时展示（老套餐占位分支无倒计时数据）
 *   - MCP **不纳入**：types.ts UsageData 无 mcpNextResetTime 字段（T2 探针 + T4 learnings 确认，
 *     MCP 月度重置周期长，30min 预警语义不适用）
 *
 * 边界：
 *   - 任意可展示项都没有 → 返回空串（不渲染卡片，避免空 DOM 块）
 *   - nextResetTime 缺失（undefined/0）→ resetTxt 返回"未知"，不算 urgent
 *   - 已过期（≤0）→ resetTxt 返回"即将重置..."，不算 urgent（避免过期项持续告警）
 */
function buildResetCountdownCard(d: UsageData): string {
    /** 临近重置阈值：30 分钟（与 statusBar nearestResetMs 阈值一致） */
    const URGENT_MS = 30 * 60 * 1000;

    interface CountdownItem {
        icon: string;
        label: string;
        ts: number | undefined;
    }

    const items: CountdownItem[] = [];
    // 5h：仅在 quotaAvailable=true 时纳入（数据可靠，与 buildQuotaCard5h 的 .qc-warn 分支一致）
    if (d.quotaAvailable) {
        items.push({ icon: '⚡', label: '5h 配额', ts: d.nextResetTime });
    }
    // 周限额：老套餐 weeklyPercentage===undefined，跳过
    if (d.weeklyPercentage !== undefined) {
        items.push({ icon: '📅', label: '周限额', ts: d.weeklyNextResetTime });
    }
    // MCP：types.ts 无 mcpNextResetTime 字段，无法纳入（T4 learnings 已决策）

    if (items.length === 0) return '';

    let html = '<div class="reset-countdown-card">';
    html += '<div class="rcc-header"><span class="rcc-icon">⏰</span><span class="rcc-title">重置倒计时</span></div>';
    html += '<div class="rcc-body">';
    for (const item of items) {
        const ms = item.ts ? (item.ts - Date.now()) : Number.NaN;
        // 临近重置：剩余时间存在、为正、且 < 30min
        const isUrgent = !Number.isNaN(ms) && ms > 0 && ms < URGENT_MS;
        const rowCls = isUrgent ? 'rcc-row rcc-countdown-urgent' : 'rcc-row';
        const valueTxt = isUrgent ? ('⚠️ ' + resetTxt(item.ts)) : resetTxt(item.ts);
        html += '<div class="' + rowCls + '">';
        html += '<span class="rcc-label">' + item.icon + ' ' + esc(item.label) + '</span>';
        html += '<span class="rcc-value">' + valueTxt + '</span>';
        html += '</div>';
    }
    html += '</div></div>';
    return html;
}

/**
 * 构建 Dashboard HTML 片段（v2 布局，T10 三限额独立卡片重构）。
 *
 * 布局结构（与原内联实现完全一致，纯提取无改动）：
 *   - .dashboard 容器（含 --ring-color CSS 变量）
 *   - 顶部 .dash-top（标题 + plan-pill + 最新同步时间）
 *   - 套餐详情卡片 .plan-card（planInfo 存在时）
 *   - 配额不可用提示 .quota-unavailable（quotaAvailable=false 时）
 *     或多环嵌套 Hero（5h → 周 → MCP，老套餐自动降级）
 *   - .metrics-grid（周/MCP 卡片 + 24h 模型/工具调用统计）
 *   - 模型分布图表占位 .charts-section
 *   - 历史趋势图表占位 .trend-section
 *   - 预测区块占位 .prediction-area（由扩展侧 requestPrediction 异步填充）
 *
 * @param d 已处理的用量数据
 * @param planCommon 共享套餐规则（前端注入 PLAN_COMMON 全局，TS 测试可显式传值）
 * @returns HTML 片段字符串；包含的 data-action 按钮事件委托由 buildScript 注册
 */
export function buildDashboard(d: UsageData, planCommon: PlanCommon): string {
    const colorObj = getColorInfo(d.tokenPercentage || 0);
    // planInfo 由扩展侧 plans.ts 知识库匹配后填充，前端直接读取展示
    const pi = d.planInfo;
    const planDisplay = pi ? pi.displayName : (d.planLevel ? d.planLevel.toUpperCase() : 'STANDARD');
    let html = '<div class="dashboard" style="--ring-color: ' + colorObj.hex + '">';
    html += '<div class="dash-top"><h3>📊 资源看板 <span class="plan-pill">' + esc(planDisplay) + '</span></h3><div class="dash-update">最新同步: ' + esc(d.queryTime) + '</div></div>';

    // 套餐详情卡片(有 planInfo 时展示完整权益)
    if (pi) {
        html += '<div class="plan-card">';
        html += '<div class="plan-head"><span class="plan-badge">🏆 ' + esc(pi.displayName) + '</span><span class="plan-price">¥' + pi.priceMonthly + '/月</span></div>';
        html += '<div class="plan-desc">' + esc(pi.description) + '</div>';
        html += '<div class="plan-grid">';
        html += '<div class="plan-cell"><div class="cd-label">用量倍数</div><div class="cd-val">' + pi.multiplier + '× Lite</div></div>';
        html += '<div class="plan-cell"><div class="cd-label">MCP 月配额</div><div class="cd-val">' + fmt(pi.mcpMonthlyQuota) + ' 次</div></div>';
        html += '<div class="plan-cell"><div class="cd-label">支持模型</div><div class="cd-val" style="font-size:13px">' + planCommon.models.join(' / ') + '</div></div>';
        html += '</div>';
        html += '<div class="plan-tip">⚡ ' + esc(planCommon.highTierMultiplier) + '<br>📅 ' + esc(planCommon.usageMechanism) + ' · ' + esc(planCommon.monthlyValueNote) + '</div>';
        html += '</div>';
    }

    // T10: 三限额独立卡片（替代原 hero-stats 多环嵌套 + metrics-grid 中的周/MCP 卡）。
    // 三卡始终渲染保持 grid 布局一致；老套餐无 weekly/mcp 时卡内显示占位，不隐藏卡片。
    // quotaAvailable=false 时：5h 卡内 .qc-warn 警告，周/MCP 卡正常（数据来自独立端点）。
    html += '<div class="quota-cards">';
    html += buildQuotaCard5h(d);
    html += buildQuotaCardWeekly(d);
    html += buildQuotaCardMcp(d);
    html += '</div>';

    // T15: 独立重置倒计时卡片（聚合 5h/周 nextResetTime，临近重置高亮）。
    // 无可展示项时返回空串（不渲染）。位置：quota-cards 与 metrics-grid 之间。
    html += buildResetCountdownCard(d);

    // metrics-grid：仅保留 24h 模型/工具统计（原周/MCP 卡已迁移到 quota-cards）
    html += '<div class="metrics-grid">';
    html += '<div class="card-cell"><div class="cd-label">🤖 模型调用 (24h)</div><div class="cd-val">' + fmt(d.modelCallCount) + '</div><div class="cd-sub">消耗 Token: ' + fmt(d.modelTokensUsage) + '</div></div>';
    html += '<div class="card-cell"><div class="cd-label">🔍 工具调用 (24h)</div><div class="cd-val">' + fmt((d.networkSearchCount || 0) + (d.webReadCount || 0)) + '</div><div class="cd-sub">搜索 ' + fmt(d.networkSearchCount) + ' | 抓取 ' + fmt(d.webReadCount) + '</div></div>';
    html += '</div>';
    // T15-UI: 预测区块占位（查询渲染后由 queryResult handler 发 requestPrediction，收到 predictionResult 填充）
    if (d.modelUsageList && d.modelUsageList.length > 0) {
        html += '<div class="charts-section"><h4>📊 模型调用分布（24h）</h4><div class="chart-row"><div><canvas class="chart-model-bar"></canvas></div><div><canvas class="chart-model-pie"></canvas></div></div></div>';
    } else {
        html += '<div class="charts-section"><h4>📊 模型调用分布（24h）</h4><p class="muted">暂无模型调用数据</p></div>';
    }
    html += '<div class="trend-section"><h4>📈 历史趋势</h4><div class="trend-controls"><button class="btn btn-small trend-toggle active" data-action="toggleRange" data-range="24h">24小时</button><button class="btn btn-small trend-toggle" data-action="toggleRange" data-range="7d">7天</button></div><div class="trend-tabs"><button class="btn btn-small trend-tab active" data-action="toggleTrendTab" data-tab="percentage">百分比</button><button class="btn btn-small trend-tab" data-action="toggleTrendTab" data-tab="absolute">绝对用量</button><button class="btn btn-small trend-tab" data-action="toggleTrendTab" data-tab="metrics">24h 指标</button></div><canvas class="chart-trend"></canvas></div>';
    html += '<div class="prediction-area"><span class="muted">📊 预测加载中...</span></div>';
    html += '</div>';
    return html;
}
