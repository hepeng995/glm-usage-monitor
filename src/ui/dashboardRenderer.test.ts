/**
 * dashboardRenderer snapshot 基线测试（T5，webview-dashboard-revamp 计划行 406-449）
 *
 * 目的：锁定 buildDashboard 输出 DOM 结构，使 T10 重构后 snapshot 变化可被立即检测。
 *
 * 关键设计：
 *   - 直接 import dashboardRenderer（不 import htmlTemplateBuilder），天然隔离 201KB Chart.js
 *   - resetTxt() 内部用 Date.now()，必须 vi.useFakeTimers + setSystemTime 固定时间稳定 snapshot
 *   - 双场景覆盖：老套餐（仅 5h）/ 新套餐（5h + 周 + MCP + planInfo + modelUsageList）
 *   - 额外结构断言不依赖 snapshot 精确匹配（class / data-action / esc 转义 / LAYOUT_VERSION）
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildDashboard, LAYOUT_VERSION } from './dashboardRenderer';
import type { PlanCommon } from './dashboardRenderer';
import type { UsageData } from '../api/types';

/** 固定 mock 时间（resetTxt 依赖 Date.now()，不固定则 snapshot 不稳定） */
const MOCK_NOW = new Date('2026-01-15T12:00:00Z').getTime();

/** mock PlanCommon（结构对齐 plans.ts PLAN_COMMON，避免 import 真实常量引入耦合） */
const MOCK_PLAN_COMMON: PlanCommon = {
    models: ['GLM-5.2', 'GLM-5-Turbo', 'GLM-4.7'],
    highTierMultiplier: '高峰期 3 倍 / 非高峰期 2 倍',
    usageMechanism: '每 5 小时滚动限额 + 每周限额',
    monthlyValueNote: '每月可用额度约为订阅费用的 15–30 倍',
};

/** 测 PlanCommon 参数注入的覆盖配置（验证不写死 plans.ts 常量） */
const OVERRIDE_PLAN_COMMON: PlanCommon = {
    models: ['M1'],
    highTierMultiplier: 'TEST_HIGH_TIER',
    usageMechanism: 'TEST_USAGE_MECHANISM',
    monthlyValueNote: 'TEST_MONTHLY_NOTE',
};

/** 老套餐 UsageData：仅 5h 数据，无 weekly/mcp/planInfo（代表 v0.3.0 之前 API 行为） */
function makeLegacyUsageData(): UsageData {
    return {
        tokenPercentage: 45.6,
        tokenUsed: 18_000_000,
        tokenTotal: 40_000_000,
        // 1 小时 30 分钟后重置 → resetTxt 输出 "1小时 30分"
        nextResetTime: MOCK_NOW + 90 * 60 * 1000,
        quotaAvailable: true,
        queryTime: '2026-01-15 12:00:00',
    };
}

/** 新套餐 UsageData：5h + 周限额 + MCP + planInfo + 24h 模型明细（代表 Coding Plan max 套餐） */
function makeCodingPlanUsageData(): UsageData {
    return {
        tokenPercentage: 72,
        tokenUsed: 28_800_000,
        tokenTotal: 40_000_000,
        nextResetTime: MOCK_NOW + 2 * 3600 * 1000, // 2 小时后重置
        weeklyPercentage: 30,
        weeklyNextResetTime: MOCK_NOW + 3 * 24 * 3600 * 1000, // 3 天后重置
        mcpPercentage: 18.5,
        mcpCurrentValue: 185,
        mcpTotal: 1000,
        // T13: MCP 剩余次数（T2 探针新发现字段 = usage - currentValue）
        mcpRemaining: 815,
        // T13: MCP 工具明细（T2 探针证实仅 MCP 项返回，3 类固定）
        usageDetailsMap: {
            mcp: [
                { modelCode: 'search-prime', usage: 100 },
                { modelCode: 'web-reader', usage: 50 },
                { modelCode: 'zread', usage: 35 },
            ],
        },
        modelCallCount: 1234,
        modelTokensUsage: 5_678_900,
        modelUsageList: [
            { modelCode: 'GLM-5.2', callCount: 800, tokensUsage: 4_000_000 },
            { modelCode: 'GLM-5-Turbo', callCount: 300, tokensUsage: 1_000_000 },
            { modelCode: 'GLM-4.7', callCount: 134, tokensUsage: 678_900 },
        ],
        networkSearchCount: 56,
        webReadCount: 12,
        planLevel: 'max',
        planInfo: {
            level: 'max',
            displayName: 'Max',
            priceMonthly: 469,
            multiplier: 20,
            mcpMonthlyQuota: 4000,
            description: '20 倍 Lite 用量,重度/团队级项目',
        },
        quotaAvailable: true,
        queryTime: '2026-01-15 12:00:00',
    };
}

describe('dashboardRenderer', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(MOCK_NOW));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('LAYOUT_VERSION', () => {
        it('当前为 v5（T15 集成收尾：新增 .reset-countdown-card 倒计时聚合卡片 bump v4→v5）', () => {
            expect(LAYOUT_VERSION).toBe('v5');
        });
    });

    describe('buildDashboard snapshot 基线', () => {
        it('老套餐（仅 5h）渲染稳定', () => {
            const data = makeLegacyUsageData();
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toMatchSnapshot();
        });

        it('新套餐（5h + 周 + MCP + planInfo + modelUsageList）渲染稳定', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toMatchSnapshot();
        });

        it('配额不可用时 5h 卡内警告（T10：不再整块 quota-unavailable）', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                quotaAvailable: false,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toMatchSnapshot();
        });

        it('无 planInfo 时 planDisplay 回退到 STANDARD', () => {
            // makeLegacyUsageData 无 planLevel 也无 planInfo → 回退 STANDARD
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('STANDARD');
            expect(html).not.toContain('plan-card');
        });
    });

    describe('关键结构断言（不依赖 snapshot 精确匹配）', () => {
        it('输出以 .dashboard 容器包裹', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="dashboard"');
            expect(html.startsWith('<div class="dashboard"')).toBe(true);
            expect(html.endsWith('</div>')).toBe(true);
        });

        it('trend-section 含 data-action="toggleRange" 按钮委托', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('data-action="toggleRange"');
            // 24h 与 7d 两个按钮均存在
            expect(html).toContain('data-range="24h"');
            expect(html).toContain('data-range="7d"');
        });

        it('新套餐渲染 plan-card（planInfo 存在时）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="plan-card"');
            expect(html).toContain('🏆 Max');
            expect(html).toContain('¥469/月');
        });

        it('新套餐渲染三限额独立 quota-card（T10：替代多环嵌套）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            // hero-stats / ring-legend 已移除
            expect(html).not.toContain('class="hero-stats"');
            expect(html).not.toContain('class="ring-legend"');
            // 三张独立卡片 class 存在
            expect(html).toContain('class="quota-cards"');
            expect(html).toContain('class="quota-card quota-card-5h"');
            expect(html).toContain('class="quota-card quota-card-weekly"');
            expect(html).toContain('class="quota-card quota-card-mcp"');
            // 5h 卡仍用 SVG 单环（class 复用）
            expect(html).toContain('class="ring-svg"');
            expect(html).toContain('5h 滚动配额');
        });

        it('metrics-grid 仅含 24h 模型/工具统计（T10：周/MCP 迁至 quota-cards）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="metrics-grid"');
            expect(html).toContain('🤖 模型调用 (24h)');
            expect(html).toContain('🔍 工具调用 (24h)');
            // 周/MCP 已迁至 quota-card，不再在 metrics-grid
            expect(html).toContain('class="quota-card quota-card-weekly"');
            expect(html).toContain('class="quota-card quota-card-mcp"');
        });

        it('老套餐周/MCP 卡显示占位文案（T10：不隐藏卡片，保持布局一致）', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="quota-card quota-card-weekly"');
            expect(html).toContain('class="quota-card quota-card-mcp"');
            // 占位文案出现两次（周卡 + MCP 卡）
            const matches = html.match(/该套餐无此限额/g);
            expect(matches).toHaveLength(2);
        });

        it('modelUsageList 非空时渲染 canvas 图表占位', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="charts-section"');
            expect(html).toContain('class="chart-model-bar"');
            expect(html).toContain('class="chart-model-pie"');
        });

        it('modelUsageList 空时显示"暂无模型调用数据"', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('暂无模型调用数据');
        });

        it('prediction-area 占位存在（由扩展侧异步填充）', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="prediction-area"');
        });

        it('trend-section canvas 占位存在', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="trend-section"');
            expect(html).toContain('class="chart-trend"');
        });

        it('T12: trend-section 含三 Tab 切换按钮（百分比/绝对用量/24h 指标）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="trend-tabs"');
            expect(html).toContain('data-action="toggleTrendTab"');
            expect(html).toContain('data-tab="percentage"');
            expect(html).toContain('data-tab="absolute"');
            expect(html).toContain('data-tab="metrics"');
            // 默认 percentage Tab active
            expect(html).toContain('class="btn btn-small trend-tab active" data-action="toggleTrendTab" data-tab="percentage"');
        });
    });

    describe('XSS 防护（esc 转义生效）', () => {
        it('queryTime 含 <script> 被转义为 &lt;script&gt;', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                queryTime: '<script>alert(1)</script>',
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('&lt;script&gt;');
            // 绝不可在动态文本位置出现未转义的 <script>
            expect(html).not.toContain('<script>alert(1)</script>');
        });

        it('queryTime 含双引号与 & 被转义', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                queryTime: 'a"&<>"\'',
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // " → &quot; / & → &amp; / < → &lt; / > → &gt; / ' → &#39;
            expect(html).toContain('&quot;');
            expect(html).toContain('&amp;');
            expect(html).toContain('&lt;');
            expect(html).toContain('&gt;');
            expect(html).toContain('&#39;');
        });

        it('planInfo.displayName 含 HTML 被转义（plan-card 标题）', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                planInfo: {
                    ...makeCodingPlanUsageData().planInfo!,
                    displayName: '<b>Max</b>',
                },
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // plan-pill（dash-top）与 plan-badge（plan-card）两处均需转义
            expect(html).not.toContain('<b>Max</b>');
            expect(html).toContain('&lt;b&gt;Max&lt;/b&gt;');
        });
    });

    describe('颜色阈值（getColorInfo 边界）', () => {
        it('百分比 < 60 使用绿色 (#2ea043)', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                tokenPercentage: 30,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('#2ea043');
        });

        it('百分比 60-84 使用黄色 (#dbab09)', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                tokenPercentage: 70,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('#dbab09');
        });

        it('百分比 >= 85 使用红色 (#f85149)', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                tokenPercentage: 90,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('#f85149');
        });
    });

    describe('resetTxt 倒计时（依赖 Date.now mock）', () => {
        it('剩余 1h30min 渲染为 "1小时 30分"', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                nextResetTime: MOCK_NOW + 90 * 60 * 1000,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('1小时 30分');
        });

        it('nextResetTime 缺省显示"未知"', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                nextResetTime: undefined,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('未知');
        });

        it('已过期显示"即将重置..."', () => {
            const data: UsageData = {
                ...makeLegacyUsageData(),
                nextResetTime: MOCK_NOW - 1000,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('即将重置...');
        });
    });

    describe('PlanCommon 参数注入', () => {
        it('models 列表拼接到 plan-grid（planInfo 存在时）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            // planCommon.models.join(' / ')
            expect(html).toContain('GLM-5.2 / GLM-5-Turbo / GLM-4.7');
        });

        it('highTierMultiplier / usageMechanism / monthlyValueNote 渲染到 plan-tip', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), OVERRIDE_PLAN_COMMON);
            expect(html).toContain('TEST_HIGH_TIER');
            expect(html).toContain('TEST_USAGE_MECHANISM');
            expect(html).toContain('TEST_MONTHLY_NOTE');
        });
    });

    describe('T10 三限额独立卡片', () => {
        it('三张 quota-card class 同时存在（新套餐）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('quota-card-5h');
            expect(html).toContain('quota-card-weekly');
            expect(html).toContain('quota-card-mcp');
        });

        it('quota-card-5h 含 SVG 环 + 百分比 + 已用/配额上限/重置', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const data = makeCodingPlanUsageData();
            expect(html).toContain('⚡');
            expect(html).toContain('5h 滚动配额');
            expect(html).toContain('<svg class="ring-svg" width="140"');
            expect(html).toContain('已用 Token');
            expect(html).toContain(fmtMatcher(data.tokenUsed));
            expect(html).toContain('配额上限');
            expect(html).toContain('下次重置');
        });

        it('quota-card-weekly 含百分比 + 横向进度条 + 倒计时（无绝对值）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('📅');
            expect(html).toContain('周限额周期');
            expect(html).toContain('qc-bigval');
            expect(html).toContain('qc-progress');
            expect(html).toContain('周重置倒计时');
            // 周卡区块内不应出现"已用 X / 总量 Y"绝对值形式
            const weeklyCardMatch = html.match(/quota-card-weekly[\s\S]*?(?=<div class="quota-card |$)/);
            expect(weeklyCardMatch).toBeTruthy();
            expect(weeklyCardMatch![0]).not.toMatch(/已用 Token/);
            expect(weeklyCardMatch![0]).not.toMatch(/配额上限/);
        });

        it('quota-card-mcp 含百分比大字 + 已用/总量 + "次"语义', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const data = makeCodingPlanUsageData();
            expect(html).toContain('🔧');
            expect(html).toContain('MCP 月度资源池');
            expect(html).toContain('qc-gauge');
            expect(html).toContain('qc-pct-lg');
            expect(html).toContain(fmtMatcher(data.mcpCurrentValue));
            expect(html).toContain(fmtMatcher(data.mcpTotal));
            expect(html).toContain('次');
        });

        it('quotaAvailable=false 时 5h 卡警告(qc-warn)，周/MCP 卡正常', () => {
            const data: UsageData = { ...makeCodingPlanUsageData(), quotaAvailable: false };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // 5h 卡内含警告
            expect(html).toContain('class="qc-warn"');
            // 5h 卡不渲染环
            const card5hMatch = html.match(/quota-card-5h[\s\S]*?(?=<div class="quota-card |$)/);
            expect(card5hMatch).toBeTruthy();
            expect(card5hMatch![0]).not.toContain('ring-svg');
            // 周卡仍有百分比 + 倒计时
            const cardWeeklyMatch = html.match(/quota-card-weekly[\s\S]*?(?=<div class="quota-card |$)/);
            expect(cardWeeklyMatch![0]).toContain('qc-bigval');
            expect(cardWeeklyMatch![0]).toContain('周重置倒计时');
            // MCP 卡仍有次数
            const cardMcpMatch = html.match(/quota-card-mcp[\s\S]*?(?=<\/div><\/div><div class="metrics|$)/);
            expect(cardMcpMatch).toBeTruthy();
            expect(html).toContain('1,000');
        });

        it('老套餐仅 5h 卡有环，周/MCP 卡显示占位', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            // 5h 卡正常（老套餐 quotaAvailable=true，有环）
            expect(html).toContain('5h 滚动配额');
            // 周/MCP 占位各一次
            const matches = html.match(/该套餐无此限额/g);
            expect(matches).toHaveLength(2);
        });

        it('三卡片配色 CSS class 区分（5h/weekly/mcp 各自独立 class）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            // 三色由 CSS class 提供（--qc-accent 在 buildStyles 定义），HTML 含三个独立 class
            expect(html).toMatch(/quota-card quota-card-5h/);
            expect(html).toMatch(/quota-card quota-card-weekly/);
            expect(html).toMatch(/quota-card quota-card-mcp/);
        });
    });

    describe('T11 消耗速率占位（.qc-rate）', () => {
        it('三张卡均含 .qc-rate[data-metric] 占位（新套餐）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="qc-rate" data-metric="5h"');
            expect(html).toContain('class="qc-rate" data-metric="weekly"');
            expect(html).toContain('class="qc-rate" data-metric="mcp"');
        });

        it('初始占位文案为"预测加载中..."（前端 prediction3Result 填充前）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            // 三张卡的 .qc-rate 占位各一个（不含 .prediction-area 的同名文案）
            const matches = html.match(/class="qc-rate"[^>]*>预测加载中\.\.\./g);
            expect(matches).toHaveLength(3);
        });

        it('5h 卡 quotaAvailable=false 时不渲染 .qc-rate（数据不可靠，速率无意义）', () => {
            const data: UsageData = { ...makeCodingPlanUsageData(), quotaAvailable: false };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // 提取 5h 卡区块
            const card5hMatch = html.match(/quota-card-5h[\s\S]*?(?=<div class="quota-card |$)/);
            expect(card5hMatch).toBeTruthy();
            expect(card5hMatch![0]).not.toContain('qc-rate');
            // 但周/MCP 卡仍有 .qc-rate（数据来自独立端点）
            expect(html).toContain('data-metric="weekly"');
            expect(html).toContain('data-metric="mcp"');
        });

        it('老套餐周/MCP 占位时无 .qc-rate（无数据可预测）', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            // 老套餐仅 5h 卡正常，有 .qc-rate[data-metric="5h"]
            expect(html).toContain('data-metric="5h"');
            // 周卡 placeholder 分支无 .qc-rate
            const weeklyCardMatch = html.match(/quota-card-weekly[\s\S]*?(?=<div class="quota-card |$)/);
            expect(weeklyCardMatch![0]).not.toContain('qc-rate');
            const mcpCardMatch = html.match(/quota-card-mcp[\s\S]*?(?=<\/div><\/div><div class="metrics|$)/);
            expect(mcpCardMatch![0]).not.toContain('qc-rate');
        });
    });

    describe('T13 MCP usageDetails 明细 + 剩余次数', () => {
        it('MCP 卡含 usageDetails 三类工具明细（search-prime/web-reader/zread）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="qc-mcp-details"');
            expect(html).toContain('MCP 工具明细');
            expect(html).toContain('search-prime');
            expect(html).toContain('web-reader');
            expect(html).toContain('zread');
        });

        it('MCP 卡显示剩余次数（mcpRemaining 可得时）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('剩余');
            // makeCodingPlanUsageData.mcpRemaining = 815 → 千分位无（<1000）
            expect(html).toContain('815');
            expect(html).toContain('次');
        });

        it('MCP 卡无 usageDetails 时不渲染明细区块（usageDetailsMap 缺失）', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                usageDetailsMap: undefined,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).not.toContain('qc-mcp-details');
            expect(html).not.toContain('MCP 工具明细');
        });

        it('MCP 卡 mcpRemaining undefined 时不显示剩余次数', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                mcpRemaining: undefined,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // 提取 MCP 卡区块断言不含"剩余"
            const mcpCardMatch = html.match(/quota-card-mcp[\s\S]*?(?=<\/div><\/div><div class="metrics|$)/);
            expect(mcpCardMatch).toBeTruthy();
            expect(mcpCardMatch![0]).not.toMatch(/剩余/);
        });

        it('usageDetails 明细 modelCode 被 esc 转义（XSS 防御）', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                usageDetailsMap: {
                    mcp: [{ modelCode: '<script>x</script>', usage: 1 }],
                },
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('&lt;script&gt;');
            expect(html).not.toContain('<script>x</script>');
        });

        it('老套餐 MCP 卡占位时不渲染 usageDetails 明细', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).not.toContain('qc-mcp-details');
        });
    });

    describe('T15 重置倒计时聚合卡片', () => {
        it('新套餐渲染 .reset-countdown-card（5h + 周限额两行）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="reset-countdown-card"');
            expect(html).toContain('class="rcc-header"');
            expect(html).toContain('重置倒计时');
            // 5h 行 + 周限额行（makeCodingPlanUsageData 有 weeklyPercentage）
            expect(html).toContain('⚡ 5h 配额');
            expect(html).toContain('📅 周限额');
        });

        it('倒计时卡片位于 quota-cards 与 metrics-grid 之间', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const idxQuota = html.indexOf('class="quota-cards"');
            const idxCountdown = html.indexOf('class="reset-countdown-card"');
            const idxMetrics = html.indexOf('class="metrics-grid"');
            expect(idxQuota).toBeGreaterThan(-1);
            expect(idxCountdown).toBeGreaterThan(-1);
            expect(idxMetrics).toBeGreaterThan(-1);
            // 顺序：quota-cards < reset-countdown-card < metrics-grid
            expect(idxQuota).toBeLessThan(idxCountdown);
            expect(idxCountdown).toBeLessThan(idxMetrics);
        });

        it('临近重置（< 30min 且 > 0）行追加 .rcc-countdown-urgent + ⚠️ 图标', () => {
            // 5h 距今 20 分钟（< 30min）→ urgent；周限额距今 3 天 → 非 urgent
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                nextResetTime: MOCK_NOW + 20 * 60 * 1000,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            // 倒计时区块提取
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            const card = cardMatch![0];
            // 5h 行 urgent，周限额行非 urgent
            expect(card).toContain('rcc-countdown-urgent');
            expect(card).toContain('⚠️');
            // 5h 行（20 分钟后重置 → "0小时 20分"）
            expect(card).toContain('0小时 20分');
        });

        it('非临近重置（>= 30min）不加 urgent class', () => {
            // makeCodingPlanUsageData: nextResetTime = +2h, weeklyNextResetTime = +3d，均不临近
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            expect(cardMatch![0]).not.toContain('rcc-countdown-urgent');
            expect(cardMatch![0]).not.toContain('⚠️');
        });

        it('5h 卡 quotaAvailable=false 时倒计时卡片不含 5h 行（数据不可靠）', () => {
            const data: UsageData = { ...makeCodingPlanUsageData(), quotaAvailable: false };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            const card = cardMatch![0];
            // 5h 行不出现，周限额行仍出现
            expect(card).not.toContain('⚡ 5h 配额');
            expect(card).toContain('📅 周限额');
        });

        it('老套餐（无 weeklyPercentage）倒计时卡片仅含 5h 行', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="reset-countdown-card"');
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            const card = cardMatch![0];
            expect(card).toContain('⚡ 5h 配额');
            expect(card).not.toContain('📅 周限额');
        });

        it('MCP 不纳入倒计时聚合（无 mcpNextResetTime 字段）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            // 倒计时卡片内不含 MCP 行
            expect(cardMatch![0]).not.toMatch(/MCP/);
        });

        it('5h 已过期（<=0）时不标 urgent（resetTxt 显示"即将重置..."）', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                nextResetTime: MOCK_NOW - 1000, // 已过期
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            const card = cardMatch![0];
            // 过期不算 urgent（避免过期项持续告警噪音）
            expect(card).toContain('即将重置...');
            // 5h 行（过期时间戳）不应是 urgent（虽然 ⚠️ 字符可能出现在他处，检查 class 数量）
            const urgentCount = (card.match(/rcc-countdown-urgent/g) || []).length;
            expect(urgentCount).toBe(0);
        });

        it('nextResetTime 缺失显示"未知"，不算 urgent', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                nextResetTime: undefined,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            const cardMatch = html.match(/reset-countdown-card[\s\S]*?(?=<div class="metrics-grid")/);
            expect(cardMatch).toBeTruthy();
            expect(cardMatch![0]).toContain('未知');
            expect(cardMatch![0]).not.toContain('rcc-countdown-urgent');
        });

        it('极端场景：quotaAvailable=false 且老套餐 → 不渲染倒计时卡片（无任何可展示项）', () => {
            // 老套餐无 weeklyPercentage；quotaAvailable=false 跳过 5h → items 为空 → 返回空串
            const data: UsageData = {
                ...makeLegacyUsageData(),
                quotaAvailable: false,
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).not.toContain('reset-countdown-card');
        });
    });
});

/** 辅助：数字 → 千分位匹配片段（避免重复 toLocaleString 调用） */
function fmtMatcher(n: number | undefined | null): string {
    return (n === undefined || n === null) ? '-' : Number(n).toLocaleString('en-US');
}
