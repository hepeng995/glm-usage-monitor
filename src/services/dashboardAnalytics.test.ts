import { describe, expect, it } from 'vitest';
import { analyseAccount, buildDashboardOverview } from './dashboardAnalytics';
import type { UsageData, UsageSnapshot } from '../api/types';

const NOW = new Date('2026-08-01T12:00:00Z').getTime();

function usage(overrides: Partial<UsageData> = {}): UsageData {
    return {
        tokenPercentage: 70,
        tokenUsed: 28_000_000,
        tokenTotal: 40_000_000,
        weeklyPercentage: 20,
        mcpPercentage: 10,
        modelCallCount: 2_000,
        modelTokensUsage: 10_000_000,
        quotaAvailable: true,
        queryTime: '2026-08-01 20:00:00',
        ...overrides,
    };
}

function point(hoursAgo: number, pct5h: number): UsageSnapshot {
    return { ts: NOW - hoursAgo * 3600_000, pct5h, used5h: pct5h * 400_000, total5h: 40_000_000 };
}

describe('dashboardAnalytics', () => {
    it('计算近 1h/24h 的消耗速率和套餐价值估算', () => {
        const analytics = analyseAccount(usage(), [point(2, 40), point(1, 50), point(0, 60)], 300, NOW);
        expect(analytics.rate1h).toMatchObject({ state: 'available', perHour: 10 });
        expect(analytics.rate24h).toMatchObject({ state: 'available', perHour: 10 });
        expect(analytics.monthlyPrice).toBe(300);
        expect(analytics.dailySubscriptionCost).toBe(10);
        expect(analytics.costPerMillionTokens).toBe(1);
        expect(analytics.costPerThousandCalls).toBe(5);
    });

    it('检测到配额下降时标记新周期，不输出误导性的速率', () => {
        const analytics = analyseAccount(usage(), [point(2, 80), point(1, 5), point(0, 12)], undefined, NOW);
        expect(analytics.rate24h.state).toBe('newCycle');
    });

    it('按综合风险排序且不聚合不同账户的滚动额度', () => {
        const keys = [{ name: '安全', key: 'a.b' }, { name: '风险', key: 'c.d', group: '生产' }];
        const results = new Map<string, UsageData | null>([
            ['安全', usage({ tokenPercentage: 20 })],
            ['风险', usage({ tokenPercentage: 90 })],
        ]);
        const histories = new Map<string, UsageSnapshot[]>([['安全', []], ['风险', []]]);
        const overview = buildDashboardOverview(keys, results, histories, '安全', NOW);
        expect(overview.accounts.map(account => account.name)).toEqual(['风险', '安全']);
        expect(overview.accounts[0].analytics?.risk).toBe('critical');
        expect('totalTokenLimit' in overview).toBe(false);
    });
});
