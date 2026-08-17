/**
 * dashboardRenderer v8 单屏看板结构测试
 *
 * v8 布局（单屏无滚动）：
 *   .board > .board-head（套餐一行） + .board-main（三列：5h / 趋势+预测 / 周+MCP）
 *         + .board-foot（模型 HTML 条形 + 24h chips）
 *
 * 关键断言维度：
 *   - 前端契约钩子（.qc-rate[data-metric] / .prediction-card[data-metric] .pc-body /
 *     .chart-trend / .trend-toggle / .trend-tab）——buildScript 依赖，改名即断
 *   - 数据 → DOM（积分/次数/百分比/重置文本）
 *   - 状态色 lvl-* 三档 + quotaAvailable=false 降级
 *   - XSS 转义（modelName 等 API 输入）
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildDashboard, LAYOUT_VERSION } from './dashboardRenderer';
import type { PlanCommon } from './dashboardRenderer';
import type { UsageData } from '../api/types';

/** 固定 mock 时间（resetTxt 依赖 Date.now()） */
const MOCK_NOW = new Date('2026-08-15T12:00:00Z').getTime();

const MOCK_PLAN_COMMON: PlanCommon = {
    models: ['GLM-5.3', 'GLM-5-Turbo', 'GLM-4.7'],
    highTierMultiplier: '非高峰时段调用按 50% 积分抵扣(高峰为工作日 14:00–18:00)',
    usageMechanism: '每 5 小时积分动态刷新 + 每周积分(自下单起每 7 天刷新)',
    monthlyValueNote: 'MCP 调用每次 1.2 积分,与模型共享套餐积分池',
};

/** 老套餐：仅 5h 数据（API 绝对值可用，无 weekly/mcp/planInfo） */
function makeLegacyUsageData(): UsageData {
    return {
        tokenPercentage: 25,
        tokenUsed: 10_000_000,
        tokenTotal: 40_000_000,
        nextResetTime: MOCK_NOW + 90 * 60 * 1000,
        quotaAvailable: true,
        queryTime: '2026-08-15 12:00:00',
    };
}

/** 新套餐 max：全字段（积分口径 + 周限额 + MCP + 模型明细） */
function makeCodingPlanUsageData(): UsageData {
    return {
        tokenPercentage: 4,
        tokenUsed: 1_120,
        tokenTotal: 28_000,
        nextResetTime: MOCK_NOW + 2 * 3600 * 1000,
        weeklyPercentage: 5,
        weeklyUsed: 7_000,
        weeklyTotal: 140_000,
        weeklyNextResetTime: MOCK_NOW + 3 * 24 * 3600 * 1000,
        mcpPercentage: 1,
        mcpCurrentValue: 10,
        mcpTotal: 4000,
        mcpRemaining: 3990,
        usageDetailsMap: {
            mcp: [
                { modelCode: 'search-prime', usage: 9 },
                { modelCode: 'web-reader', usage: 1 },
                { modelCode: 'zread', usage: 0 },
            ],
        },
        modelCallCount: 438,
        modelTokensUsage: 37_214_606,
        modelUsageList: [
            { modelName: 'GLM-5.3', totalTokens: 36_998_506 },
            { modelName: 'GLM-4.6V', totalTokens: 165_077 },
            { modelName: 'GLM-5.2', totalTokens: 51_023 },
        ],
        networkSearchCount: 8,
        webReadCount: 1,
        planLevel: 'max',
        planInfo: {
            level: 'max',
            displayName: 'Max',
            priceMonthly: 469,
            multiplier: 14,
            creditsPer5h: 28_000,
            creditsPerWeek: 140_000,
            mcpMonthlyQuota: 4000,
            description: '14 倍 Lite 用量,重度/团队级项目',
        },
        quotaAvailable: true,
        queryTime: '2026-08-15 12:00:00',
    };
}

describe('dashboardRenderer v8', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(MOCK_NOW));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('LAYOUT_VERSION 为 v8', () => {
        expect(LAYOUT_VERSION).toBe('v8');
    });

    describe('整体结构', () => {
        it('board 三段：board-head / board-main / board-foot', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('class="board flex flex-col gap-2"');
            expect(html).toContain('board-head');
            expect(html).toContain('board-main');
            expect(html).toContain('board-foot');
        });

        it('board-main 三列：panel-5h / panel-trend / col-right(周+MCP)', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('panel panel-5h');
            expect(html).toContain('panel panel-trend');
            expect(html).toContain('col-right');
            expect(html).toContain('panel panel-weekly');
            expect(html).toContain('panel panel-mcp');
        });

        it('v7 大区块全部移除（plan-card/环/reset 卡/模型表/charts-section）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).not.toContain('plan-card');
            expect(html).not.toContain('ring-svg');
            expect(html).not.toContain('reset-countdown-card');
            expect(html).not.toContain('model-table');
            expect(html).not.toContain('charts-section');
            expect(html).not.toContain('chart-model-bar');
        });

        it('v0.10 修复：panel-trend 挂 trend-section class（空历史提示选择器依赖）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toMatch(/panel-trend trend-section/);
        });
    });

    describe('board-head（套餐信息一行）', () => {
        it('套餐名 + 价格/积分 meta + 同步时间', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('bh-plan');
            expect(html).toContain('>Max<');
            expect(html).toContain('¥469/月');
            expect(html).toContain('28,000/5h');
            expect(html).toContain('140,000/周');
            expect(html).toContain('同步 2026-08-15 12:00:00');
        });

        it('planInfo 缺失时回退 STANDARD，meta 为空不崩溃', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('>STANDARD<');
            expect(html).toContain('bh-meta');
        });

        it('套餐说明全文进 title 悬浮（不占版面）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('title="14 倍 Lite 用量');
            expect(html).toContain(MOCK_PLAN_COMMON.highTierMultiplier);
        });
    });

    describe('5h 面板', () => {
        it('大号百分比 + 进度条 + 已用/剩余/重置 + 速率钩子', () => {
            const data = makeCodingPlanUsageData();
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('huge-pct lvl-safe-text');
            expect(html).toContain('>4<small');
            expect(html).toMatch(/rounded-full bg-muted/);
            expect(html).toContain('meter-fill lvl-safe-bg" style="width:4.0%"');
            expect(html).toContain('1,120 / 28,000');
            expect(html).toContain('26,880');
            expect(html).toContain('2时0分');
            expect(html).toContain('class="qc-rate" data-metric="5h"');
        });

        it('quotaAvailable=false → 警告占位，不渲染百分比', () => {
            const data: UsageData = { ...makeCodingPlanUsageData(), quotaAvailable: false };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('border-dashed');
            expect(html).not.toContain('huge-pct');
        });

        it('绝对值未知时已用积分显示 "-"，不编造', () => {
            const data: UsageData = { ...makeLegacyUsageData(), tokenUsed: undefined, tokenTotal: undefined };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('已用积分');
            expect(html).toContain('- / -');
        });
    });

    describe('状态色三档（lvl-*）', () => {
        it('<60 safe / 60-84 warning / ≥85 error', () => {
            const safe = buildDashboard({ ...makeLegacyUsageData(), tokenPercentage: 30 }, MOCK_PLAN_COMMON);
            expect(safe).toContain('lvl-safe-text');
            expect(safe).toContain('lvl-safe-bg');

            const warn = buildDashboard({ ...makeLegacyUsageData(), tokenPercentage: 70 }, MOCK_PLAN_COMMON);
            expect(warn).toContain('lvl-warning-text');
            expect(warn).toContain('lvl-warning-bg');

            const err = buildDashboard({ ...makeLegacyUsageData(), tokenPercentage: 90 }, MOCK_PLAN_COMMON);
            expect(err).toContain('lvl-error-text');
            expect(err).toContain('lvl-error-bg');
        });
    });

    describe('趋势面板（前端契约钩子）', () => {
        it('4 个范围按钮 + 3 个 Tab 按钮 + canvas 容器', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            const ranges = html.match(/data-action="toggleRange"/g);
            expect(ranges).toHaveLength(4);
            const tabs = html.match(/data-action="toggleTrendTab"/g);
            expect(tabs).toHaveLength(3);
            expect(html).toContain('class="chart-trend-wrap"');
            expect(html).toContain('<canvas class="chart-trend"></canvas>');
        });

        it('pred-strip 三段 prediction-card[data-metric] + pc-body（prediction3Result 填充钩子）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('prediction-card');
            expect(html).toContain('" data-metric="5h"');
            expect(html).toContain('" data-metric="weekly"');
            expect(html).toContain('" data-metric="mcp"');
            expect((html.match(/class="pc-body min-w-0 flex-1"/g) || [])).toHaveLength(3);
            // 左侧彩色边带按指标区分（shadcn 变体语义）
            expect(html).toContain('border-l-chart-blue');
            expect(html).toContain('border-l-chart-purple');
            expect(html).toContain('border-l-chart-orange');
        });
    });

    describe('周限额 / MCP 面板', () => {
        it('周限额：mid-pct + 进度 + 积分 + 重置 + 速率钩子', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('mid-pct lvl-safe-text');
            expect(html).toContain('>5<small');
            expect(html).toContain('7,000 / 140,000');
            expect(html).toContain('3天0时');
            expect(html).toContain('class="qc-rate" data-metric="weekly"');
        });

        it('老套餐无周限额 → 虚线占位', () => {
            const html = buildDashboard(makeLegacyUsageData(), MOCK_PLAN_COMMON);
            const weeklyMatch = html.match(/panel-weekly[\s\S]*?(?=panel-mcp|$)/);
            expect(weeklyMatch).toBeTruthy();
            expect(weeklyMatch![0]).toContain('border-dashed');
            expect(weeklyMatch![0]).toContain('该套餐无此限额');
        });

        it('MCP：次数 + 剩余 + 三工具明细 + 速率钩子', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('10 / 4,000');
            expect(html).toContain('3,990 次');
            expect(html).toContain('search-prime 9');
            expect(html).toContain('web-reader 1');
            expect(html).toContain('zread 0');
            expect(html).toContain('class="qc-rate" data-metric="mcp"');
        });
    });

    describe('board-foot（模型条形 + 统计 chips）', () => {
        it('每个模型一行 HTML 条形（宽度按 Token 占比）', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('bg-chart-blue');
            expect(html).toContain('GLM-5.3');
            expect(html).toContain('36,998,506');
            // 36,998,506 / 37,214,606 ≈ 99.4%
            expect(html).toContain('width:99.4%');
        });

        it('modelUsageList 为空 → 暂无数据占位', () => {
            const html = buildDashboard({ ...makeLegacyUsageData(), modelUsageList: [] }, MOCK_PLAN_COMMON);
            expect(html).toContain('暂无模型调用数据');
            expect(html).not.toContain('bg-chart-blue');
        });

        it('24h 统计四枚 chips', () => {
            const html = buildDashboard(makeCodingPlanUsageData(), MOCK_PLAN_COMMON);
            expect(html).toContain('调用 <b class="font-semibold tabular-nums text-foreground">438</b>');
            expect(html).toContain('Token <b class="font-semibold tabular-nums text-foreground">37,214,606</b>');
            expect(html).toContain('搜索 <b class="font-semibold tabular-nums text-foreground">8</b>');
            expect(html).toContain('抓取 <b class="font-semibold tabular-nums text-foreground">1</b>');
        });
    });

    describe('resetTxt 文本格式', () => {
        it('90 分钟 → 1时30分；已过期 → 即将重置；无值 → 未知', () => {
            const base = makeLegacyUsageData();
            const h1 = buildDashboard({ ...base, nextResetTime: MOCK_NOW + 90 * 60 * 1000 }, MOCK_PLAN_COMMON);
            expect(h1).toContain('1时30分');
            const h2 = buildDashboard({ ...base, nextResetTime: MOCK_NOW - 1000 }, MOCK_PLAN_COMMON);
            expect(h2).toContain('即将重置');
            const h3 = buildDashboard({ ...base, nextResetTime: undefined }, MOCK_PLAN_COMMON);
            expect(h3).toContain('未知');
        });
    });

    describe('XSS 防御', () => {
        it('modelName 含 <script> 被 esc 转义', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                modelUsageList: [{ modelName: '<script>alert(1)</script>', totalTokens: 10 }],
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).toContain('&lt;script&gt;');
            expect(html).not.toContain('<script>alert(1)</script>');
        });

        it('queryTime / usageDetails modelCode 转义', () => {
            const data: UsageData = {
                ...makeCodingPlanUsageData(),
                queryTime: '<img src=x onerror=alert(1)>',
                usageDetailsMap: { mcp: [{ modelCode: '<b>x</b>', usage: 1 }] },
            };
            const html = buildDashboard(data, MOCK_PLAN_COMMON);
            expect(html).not.toContain('<img src=x');
            expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
        });
    });
});
