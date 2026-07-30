/**
 * 智谱 Coding Plan 套餐知识库
 *
 * 集中管理 Lite/Pro/Max 三档套餐的静态详情,作为套餐信息的唯一事实源。
 * 数据来源(智谱官方文档):
 *   - https://docs.bigmodel.cn/cn/coding-plan/overview
 *   - https://docs.bigmodel.cn/cn/coding-plan/faq
 *
 * 说明:API /api/monitor/usage/quota/limit 的 data.level 仅返回等级字符串
 *   (如 "lite"/"pro"/"max"),价格、MCP 月配额等详情 API 不返回,需本地维护。
 */

import type { PlanInfo } from './types';

/** 按官方文档维护的套餐知识库(键为 level 小写形式) */
const PLAN_REGISTRY: Record<string, PlanInfo> = {
    lite: {
        level: 'lite',
        displayName: 'Lite',
        priceMonthly: 49,
        multiplier: 1,
        mcpMonthlyQuota: 100,
        description: '入门尝鲜,适合轻度开发体验'
    },
    pro: {
        level: 'pro',
        displayName: 'Pro',
        priceMonthly: 149,
        multiplier: 5,
        mcpMonthlyQuota: 1000,
        description: '5 倍 Lite 用量,日常开发主力'
    },
    max: {
        level: 'max',
        displayName: 'Max',
        priceMonthly: 469,
        multiplier: 20,
        mcpMonthlyQuota: 4000,
        description: '20 倍 Lite 用量,重度/团队级项目'
    }
};

/** 所有套餐共享的模型与消耗规则(官方文档统一说明) */
export const PLAN_COMMON = {
    /** 套餐支持的全部模型 */
    models: ['GLM-5.2', 'GLM-5-Turbo', 'GLM-4.7'],
    /** 高阶模型(GLM-5.2 / GLM-5-Turbo)消耗倍率说明 */
    highTierMultiplier: '高峰期 3 倍 / 非高峰期 2 倍(9 月底前非高峰 1 倍福利)',
    /** 用量机制 */
    usageMechanism: '每 5 小时滚动限额 + 每周限额',
    /** 月度等效价值(已计入周限额影响) */
    monthlyValueNote: '每月可用额度约为订阅费用的 15–30 倍'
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
