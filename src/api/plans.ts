/**
 * 智谱 Coding Plan 套餐知识库
 *
 * 集中管理 Lite/Pro/Max 三档套餐的静态详情,作为套餐信息的唯一事实源。
 * 数据来源(智谱官方文档,2026-08 核对):
 *   - https://docs.bigmodel.cn/cn/coding-plan/overview
 *   - https://docs.bigmodel.cn/cn/coding-plan/faq
 *
 * 重要背景(2026 积分制):现行套餐采用「积分」计量,而非裸 Token:
 *   - 每 5 小时积分 + 每周积分,API 的 TOKENS_LIMIT percentage 即按积分计算;
 *   - /api/monitor/usage/quota/limit 对 TOKENS_LIMIT 仅返回 percentage,
 *     绝对积分额度需以本知识库数字为准(client.ts 据此推导已用/总量);
 *   - MCP 调用(联网搜索/网页读取/开源仓库)每次 1.2 积分,与模型共享积分池,
 *     同时 TIME_LIMIT 仍返回独立的月度次数配额。
 */

import type { PlanInfo } from './types';

export type { PlanInfo };

/** 按官方文档维护的套餐知识库(键为 level 小写形式) */
const PLAN_REGISTRY: Record<string, PlanInfo> = {
    lite: {
        level: 'lite',
        displayName: 'Lite',
        priceMonthly: 49,
        multiplier: 1,
        creditsPer5h: 2_000,
        creditsPerWeek: 10_000,
        mcpMonthlyQuota: 100,
        description: '入门尝鲜,适合轻度开发体验'
    },
    pro: {
        level: 'pro',
        displayName: 'Pro',
        priceMonthly: 149,
        multiplier: 6,
        creditsPer5h: 12_000,
        creditsPerWeek: 60_000,
        mcpMonthlyQuota: 1000,
        description: '6 倍 Lite 用量,日常开发主力'
    },
    max: {
        level: 'max',
        displayName: 'Max',
        priceMonthly: 469,
        multiplier: 14,
        creditsPer5h: 28_000,
        creditsPerWeek: 140_000,
        mcpMonthlyQuota: 4000,
        description: '14 倍 Lite 用量,重度/团队级项目'
    }
};

/** 所有套餐共享的模型与消耗规则(官方文档统一说明,2026-08 核对) */
export const PLAN_COMMON = {
    /** 套餐支持的全部模型(调用 GLM-5.2/5.1 会自动切换至 GLM-5.3) */
    models: ['GLM-5.3', 'GLM-5-Turbo', 'GLM-4.7'],
    /** 积分抵扣:非高峰时段按 50% 抵扣;高峰时段为工作日 14:00–18:00(UTC+8) */
    highTierMultiplier: '非高峰时段调用按 50% 积分抵扣(高峰为工作日 14:00–18:00)',
    /** 用量机制 */
    usageMechanism: '每 5 小时积分动态刷新 + 每周积分(自下单起每 7 天刷新)',
    /** MCP 抵扣说明 */
    monthlyValueNote: 'MCP 调用每次 1.2 积分,与模型共享套餐积分池'
} as const;

/**
 * 按 level 查询套餐详情
 * @param level API 返回的等级字符串(大小写不敏感)
 * @returns 命中返回 PlanInfo,未知等级或空值返回 undefined
 */
export function getPlanInfo(level: string | undefined): PlanInfo | undefined {
    if (!level) { return undefined; }
    return PLAN_REGISTRY[level.toLowerCase()];
}

/**
 * 将 level 格式化为展示名(如 "pro" → "Pro",未知 → "Standard")
 */
export function formatPlanName(level: string | undefined): string {
    return getPlanInfo(level)?.displayName ?? 'Standard';
}
