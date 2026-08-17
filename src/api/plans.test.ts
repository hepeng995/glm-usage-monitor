import { describe, it, expect } from 'vitest';
import { getPlanInfo, formatPlanName, PLAN_COMMON } from './plans';

describe('getPlanInfo', () => {
    it('已知等级 lite 返回对应套餐', () => {
        const info = getPlanInfo('lite');
        expect(info).toBeDefined();
        expect(info?.level).toBe('lite');
        expect(info?.displayName).toBe('Lite');
        expect(info?.priceMonthly).toBe(49);
        expect(info?.multiplier).toBe(1);
        expect(info?.creditsPer5h).toBe(2_000);
        expect(info?.creditsPerWeek).toBe(10_000);
        expect(info?.mcpMonthlyQuota).toBe(100);
    });
    it('已知等级 pro 返回对应套餐（2026-08 官方：6× / 12000 / 60000）', () => {
        const info = getPlanInfo('pro');
        expect(info).toBeDefined();
        expect(info?.displayName).toBe('Pro');
        expect(info?.priceMonthly).toBe(149);
        expect(info?.multiplier).toBe(6);
        expect(info?.creditsPer5h).toBe(12_000);
        expect(info?.creditsPerWeek).toBe(60_000);
        expect(info?.mcpMonthlyQuota).toBe(1000);
    });
    it('已知等级 max 返回对应套餐（2026-08 官方：14× / 28000 / 140000）', () => {
        const info = getPlanInfo('max');
        expect(info).toBeDefined();
        expect(info?.displayName).toBe('Max');
        expect(info?.priceMonthly).toBe(469);
        expect(info?.multiplier).toBe(14);
        expect(info?.creditsPer5h).toBe(28_000);
        expect(info?.creditsPerWeek).toBe(140_000);
        expect(info?.mcpMonthlyQuota).toBe(4000);
    });
    it('大小写不敏感（PRO 等同 pro）', () => {
        expect(getPlanInfo('PRO')?.level).toBe('pro');
        expect(getPlanInfo('Max')?.level).toBe('max');
    });
    it('未知等级返回 undefined', () => {
        expect(getPlanInfo('unknown')).toBeUndefined();
    });
    it('空字符串返回 undefined', () => {
        expect(getPlanInfo('')).toBeUndefined();
    });
    it('undefined 返回 undefined', () => {
        expect(getPlanInfo(undefined)).toBeUndefined();
    });
});

describe('formatPlanName', () => {
    it('pro → Pro', () => {
        expect(formatPlanName('pro')).toBe('Pro');
    });
    it('lite → Lite', () => {
        expect(formatPlanName('lite')).toBe('Lite');
    });
    it('max → Max', () => {
        expect(formatPlanName('max')).toBe('Max');
    });
    it('未知等级回退为 Standard', () => {
        expect(formatPlanName('xxx')).toBe('Standard');
    });
    it('undefined 回退为 Standard', () => {
        expect(formatPlanName(undefined)).toBe('Standard');
    });
});

describe('PLAN_COMMON', () => {
    it('包含模型列表', () => {
        expect(Array.isArray(PLAN_COMMON.models)).toBe(true);
        expect(PLAN_COMMON.models.length).toBeGreaterThan(0);
    });
    it('用量机制字段存在', () => {
        expect(typeof PLAN_COMMON.usageMechanism).toBe('string');
        expect(PLAN_COMMON.usageMechanism).toContain('5 小时');
    });
});
