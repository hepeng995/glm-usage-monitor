/**
 * client.ts 解析层单测（2026-08 数据准确度修正）
 *
 * 夹具全部取自 2026-08-14 用真实 API Key 探测线上端点的实际响应
 * （脱敏后逐字段保留），锁定两类关键修正：
 *   1. TOKENS_LIMIT 现仅返回 percentage：绝对积分额度按套餐知识库推导
 *      （lite=2000/10000，pro=12000/60000，max=28000/140000），
 *      不再以 40M Token 兜底编造 used/total；
 *   2. 老格式曾返回 usage=总量 / currentValue=已用（非"usage=已用"），
 *      百分比 ≈ currentValue/usage×100 可交叉验证。
 */
import { describe, it, expect } from 'vitest';
import { parseQuotaData, parseModelUsageList } from './client';
import type { QuotaLimitResponse, ModelUsageResponse } from './types';

/** 2026-08-14 线上实测：max 套餐 quota/limit 响应（TOKENS_LIMIT 仅 percentage） */
const LIVE_QUOTA_MAX: QuotaLimitResponse = {
    data: {
        limits: [
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 1, nextResetTime: 1786735164012 },
            { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 4, nextResetTime: 1787025133998 },
            {
                type: 'TIME_LIMIT', unit: 5, number: 1,
                usage: 4000, currentValue: 10, remaining: 3990, percentage: 1,
                nextResetTime: 1787284333998,
                usageDetails: [
                    { modelCode: 'search-prime', usage: 9 },
                    { modelCode: 'web-reader', usage: 1 },
                    { modelCode: 'zread', usage: 0 },
                ],
            },
        ],
        level: 'max',
    },
};

/** 社区样本（quotio#75）：老格式 TOKENS_LIMIT 返回 usage=总量 / currentValue=已用 */
const LEGACY_QUOTA_NO_LEVEL: QuotaLimitResponse = {
    data: {
        limits: [
            {
                type: 'TOKENS_LIMIT', unit: 3, number: 5,
                usage: 40_000_000, currentValue: 10_261_098, remaining: 29_738_902,
                percentage: 25, nextResetTime: 1767373239187,
            },
        ],
        // 无 level（标准账户，套餐知识库不命中）
    },
};

describe('parseQuotaData：现行积分制响应（线上实测）', () => {
    it('max 套餐：5h/周绝对值按知识库积分推导，不再 40M 兜底', () => {
        const r = parseQuotaData(LIVE_QUOTA_MAX);
        expect(r.quotaAvailable).toBe(true);
        expect(r.planLevel).toBe('max');
        // 5h：percentage=1 → 28000 × 1% = 280 积分
        expect(r.tokenPercentage).toBe(1);
        expect(r.tokenTotal).toBe(28_000);
        expect(r.tokenUsed).toBe(280);
        expect(r.nextResetTime).toBe(1786735164012);
        // 周：percentage=4 → 140000 × 4% = 5600 积分
        expect(r.weeklyPercentage).toBe(4);
        expect(r.weeklyTotal).toBe(140_000);
        expect(r.weeklyUsed).toBe(5_600);
        expect(r.weeklyNextResetTime).toBe(1787025133998);
    });

    it('lite/pro 套餐分别按各自积分额度推导', () => {
        const lite = parseQuotaData({
            data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 50 }], level: 'lite' },
        });
        expect(lite.tokenTotal).toBe(2_000);
        expect(lite.tokenUsed).toBe(1_000);

        const pro = parseQuotaData({
            data: {
                limits: [
                    { type: 'TOKENS_LIMIT', unit: 3, percentage: 10 },
                    { type: 'TOKENS_LIMIT', unit: 6, percentage: 25 },
                ],
                level: 'pro',
            },
        });
        expect(pro.tokenTotal).toBe(12_000);
        expect(pro.tokenUsed).toBe(1_200);
        expect(pro.weeklyTotal).toBe(60_000);
        expect(pro.weeklyUsed).toBe(15_000);
    });

    it('MCP（TIME_LIMIT）：usage=总量 / currentValue=已用 / remaining 透传', () => {
        const r = parseQuotaData(LIVE_QUOTA_MAX);
        expect(r.mcpTotal).toBe(4000);
        expect(r.mcpCurrentValue).toBe(10);
        expect(r.mcpRemaining).toBe(3990);
        expect(r.mcpPercentage).toBe(1);
        expect(r.usageDetailsMap?.mcp).toEqual([
            { modelCode: 'search-prime', usage: 9 },
            { modelCode: 'web-reader', usage: 1 },
            { modelCode: 'zread', usage: 0 },
        ]);
    });
});

describe('parseQuotaData：老格式与边界', () => {
    it('老格式 usage=总量/currentValue=已用：直接采用 API 绝对值（修正"usage 当已用"的旧 bug）', () => {
        const r = parseQuotaData(LEGACY_QUOTA_NO_LEVEL);
        expect(r.tokenTotal).toBe(40_000_000);
        expect(r.tokenUsed).toBe(10_261_098); // 旧代码此处会错拿 usage=40M 当已用
        expect(r.tokenPercentage).toBe(25);
    });

    it('老格式缺 currentValue：由 usage × percentage 反推已用', () => {
        const r = parseQuotaData({
            data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, usage: 40_000_000, percentage: 25 }] },
        });
        expect(r.tokenTotal).toBe(40_000_000);
        expect(r.tokenUsed).toBe(10_000_000);
    });

    it('未知套餐且无 API 绝对值：绝对值留空，不编造', () => {
        const r = parseQuotaData({
            data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 30 }], level: 'unknown-tier' },
        });
        expect(r.tokenPercentage).toBe(30);
        expect(r.tokenTotal).toBeUndefined();
        expect(r.tokenUsed).toBeUndefined();
        expect(r.weeklyPercentage).toBeUndefined();
    });

    it('percentage 越界/非法值被夹到 0-100', () => {
        const r = parseQuotaData({
            data: {
                limits: [
                    { type: 'TOKENS_LIMIT', unit: 3, percentage: 130 },
                    { type: 'TOKENS_LIMIT', unit: 6, percentage: -5 },
                ],
                level: 'max',
            },
        });
        expect(r.tokenPercentage).toBe(100);
        expect(r.weeklyPercentage).toBe(0);
    });

    it('响应为 null：quotaAvailable=false 且全部留空', () => {
        const r = parseQuotaData(null);
        expect(r.quotaAvailable).toBe(false);
        expect(r.tokenPercentage).toBe(0);
        expect(r.tokenTotal).toBeUndefined();
        expect(r.mcpPercentage).toBeUndefined();
    });
});

describe('parseModelUsageList：2026-08 新格式 modelDataList', () => {
    /** 2026-08-14 线上实测（截取）：GLM-5.2 的 totalTokens 混入窗口外累计 */
    const LIVE_MODEL_USAGE: ModelUsageResponse = {
        data: {
            totalUsage: {
                totalModelCallCount: 403,
                totalTokensUsage: 34_507_185,
                modelSummaryList: [
                    { modelName: 'GLM-5.3', totalTokens: 34_291_085, sortOrder: 1 },
                    { modelName: 'GLM-5.2', totalTokens: 6_499_892, sortOrder: 2 },
                    { modelName: 'GLM-4.6V', totalTokens: 165_077, sortOrder: 3 },
                ],
            },
            modelDataList: [
                {
                    modelName: 'GLM-5.3', sortOrder: 1, totalTokens: 34_291_085,
                    tokensUsage: [0, 10_000_154, 14_588_497, 3_463_412, 1_472_808, 1_955_838, 2_810_376],
                },
                {
                    modelName: 'GLM-5.2', sortOrder: 2, totalTokens: 6_499_892,
                    tokensUsage: [0, 51_023, 0, 0, 0, 0, 0],
                },
                {
                    modelName: 'GLM-4.6V', sortOrder: 3, totalTokens: 165_077,
                    tokensUsage: [0, 49_674, 3_410, 0, 111_993, 0, 0],
                },
            ],
            granularity: 'hourly',
        },
    };

    it('24h 值 = 小时桶求和（GLM-5.2 的 totalTokens 混入窗口外 6.5M 累计，必须剔除）', () => {
        const list = parseModelUsageList(LIVE_MODEL_USAGE);
        expect(list).toBeDefined();
        const byName = new Map(list!.map(m => [m.modelName, m.totalTokens]));
        expect(byName.get('GLM-5.3')).toBe(34_291_085); // 桶和 = 其 totalTokens
        expect(byName.get('GLM-5.2')).toBe(51_023);      // 而非污染的 6_499_892
        expect(byName.get('GLM-4.6V')).toBe(165_077);
    });

    it('结果按 24h 用量降序排列', () => {
        const list = parseModelUsageList(LIVE_MODEL_USAGE)!;
        expect(list.map(m => m.modelName)).toEqual(['GLM-5.3', 'GLM-4.6V', 'GLM-5.2']);
    });

    it('小时桶缺失时退回 totalTokens；全零/缺失返回 undefined', () => {
        const fallback = parseModelUsageList({
            data: { modelDataList: [{ modelName: 'GLM-4.7', totalTokens: 123 }] },
        });
        expect(fallback).toEqual([{ modelName: 'GLM-4.7', totalTokens: 123 }]);

        expect(parseModelUsageList({ data: { modelDataList: [{ modelName: 'X', totalTokens: 0 }] } })).toBeUndefined();
        expect(parseModelUsageList({ data: {} })).toBeUndefined();
        expect(parseModelUsageList(null)).toBeUndefined();
    });
});
