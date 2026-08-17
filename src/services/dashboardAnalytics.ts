/**
 * 看板分析服务：只根据安全的 UsageData、本地历史与本地套餐价格生成可解释的分析结果。
 * 本模块不接触 API Key，也不把任何估算值伪装成智谱官方账单。
 */
import type { ApiKeyItem, UsageData, UsageSnapshot } from '../api/types';

export type RiskLevel = 'safe' | 'warning' | 'critical' | 'offline';
export type RateState = 'available' | 'insufficient' | 'newCycle';

export interface ConsumptionRate {
    state: RateState;
    perHour?: number;
    samples: number;
}

export interface AccountAnalytics {
    risk: RiskLevel;
    riskScore: number;
    riskReasons: string[];
    rate1h: ConsumptionRate;
    rate24h: ConsumptionRate;
    monthlyPrice?: number;
    dailySubscriptionCost?: number;
    costPerMillionTokens?: number;
    costPerThousandCalls?: number;
}

export interface DashboardAccount {
    name: string;
    group: string;
    isActive: boolean;
    data: UsageData | null;
    analytics: AccountAnalytics | null;
}

export interface DashboardOverview {
    generatedAt: string;
    accounts: DashboardAccount[];
    onlineCount: number;
    offlineCount: number;
    attentionCount: number;
    groups: Array<{ name: string; total: number; attention: number; critical: number }>;
}

const HOUR = 3600_000;

function pctFor(snapshot: UsageSnapshot): number { return snapshot.pct5h; }

function consumptionRate(points: UsageSnapshot[], from: number): ConsumptionRate {
    const recent = points.filter(p => p.ts >= from).sort((a, b) => a.ts - b.ts);
    if (recent.length < 2) return { state: 'insufficient', samples: recent.length };
    for (let i = 1; i < recent.length; i++) {
        if (pctFor(recent[i]) < pctFor(recent[i - 1])) {
            return { state: 'newCycle', samples: recent.length };
        }
    }
    const first = recent[0];
    const last = recent[recent.length - 1];
    const elapsed = last.ts - first.ts;
    if (elapsed <= 0) return { state: 'insufficient', samples: recent.length };
    return { state: 'available', perHour: ((pctFor(last) - pctFor(first)) / elapsed) * HOUR, samples: recent.length };
}

export function analyseAccount(data: UsageData, history: UsageSnapshot[], monthlyPrice?: number, now = Date.now()): AccountAnalytics {
    const rate1h = consumptionRate(history, now - HOUR);
    const rate24h = consumptionRate(history, now - 24 * HOUR);
    const pcts = [data.tokenPercentage, data.weeklyPercentage, data.mcpPercentage]
        .filter((value): value is number => value !== undefined);
    const highest = Math.max(0, ...pcts);
    const risk: RiskLevel = highest >= 85 ? 'critical' : highest >= 60 ? 'warning' : 'safe';
    let riskScore = highest;
    const riskReasons: string[] = [];
    if (highest >= 85) riskReasons.push('至少一项配额已达严重阈值');
    else if (highest >= 60) riskReasons.push('至少一项配额已进入关注区间');
    if (rate1h.state === 'available' && (rate1h.perHour ?? 0) >= 15) {
        riskScore = Math.min(100, riskScore + 10);
        riskReasons.push('近 1 小时消耗较快');
    }
    if (data.nextResetTime && data.nextResetTime > now && data.nextResetTime - now < 30 * 60_000) {
        riskScore = Math.min(100, riskScore + 5);
        riskReasons.push('5h 配额将在 30 分钟内重置');
    }
    if (riskReasons.length === 0) riskReasons.push('当前配额处于安全区间');
    const validPrice = monthlyPrice !== undefined && Number.isFinite(monthlyPrice) && monthlyPrice >= 0
        ? monthlyPrice : undefined;
    const dailySubscriptionCost = validPrice === undefined ? undefined : validPrice / 30;
    return {
        risk,
        riskScore,
        riskReasons,
        rate1h,
        rate24h,
        monthlyPrice: validPrice,
        dailySubscriptionCost,
        costPerMillionTokens: dailySubscriptionCost !== undefined && data.modelTokensUsage && data.modelTokensUsage > 0
            ? dailySubscriptionCost / (data.modelTokensUsage / 1_000_000) : undefined,
        costPerThousandCalls: dailySubscriptionCost !== undefined && data.modelCallCount && data.modelCallCount > 0
            ? dailySubscriptionCost / (data.modelCallCount / 1_000) : undefined,
    };
}

export function buildDashboardOverview(
    keys: ApiKeyItem[],
    results: Map<string, UsageData | null>,
    histories: Map<string, UsageSnapshot[]>,
    activeName: string,
    now = Date.now(),
): DashboardOverview {
    const accounts = keys.map(key => {
        const data = results.get(key.name) ?? null;
        const price = key.monthlyPrice ?? data?.planInfo?.priceMonthly;
        const analytics = data ? analyseAccount(data, histories.get(key.name) ?? [], price, now) : null;
        return { name: key.name, group: key.group || '默认', isActive: key.name === activeName, data, analytics };
    }).sort((a, b) => (b.analytics?.riskScore ?? -1) - (a.analytics?.riskScore ?? -1) || a.name.localeCompare(b.name, 'zh-CN'));
    const groupMap = new Map<string, { total: number; attention: number; critical: number }>();
    for (const account of accounts) {
        const value = groupMap.get(account.group) ?? { total: 0, attention: 0, critical: 0 };
        value.total++;
        if (account.analytics?.risk !== 'safe') value.attention++;
        if (account.analytics?.risk === 'critical') value.critical++;
        groupMap.set(account.group, value);
    }
    return {
        generatedAt: new Date(now).toLocaleString('zh-CN'),
        accounts,
        onlineCount: accounts.filter(a => a.data).length,
        offlineCount: accounts.filter(a => !a.data).length,
        attentionCount: accounts.filter(a => a.analytics?.risk !== 'safe').length,
        groups: Array.from(groupMap, ([name, value]) => ({ name, ...value })),
    };
}
