import { describe, it, expect } from 'vitest';
import {
    formatTokens,
    formatTokensFull,
    formatCountdown,
    getStatusLevel,
    getStatusIcon,
} from './formatters';
import { COLOR_LEVEL } from './constants';

describe('formatTokens', () => {
    it('18M 对应百万级', () => {
        expect(formatTokens(18_000_000)).toBe('18M');
    });
    it('40M 边界仍为 M', () => {
        expect(formatTokens(40_000_000)).toBe('40M');
    });
    it('45K 千级', () => {
        expect(formatTokens(45_000)).toBe('45K');
    });
    it('999 小于千直接输出数字字符串', () => {
        expect(formatTokens(999)).toBe('999');
    });
    it('1.2B 十亿级保留一位小数', () => {
        expect(formatTokens(1_200_000_000)).toBe('1.2B');
    });
    it('0 直接输出', () => {
        expect(formatTokens(0)).toBe('0');
    });
});

describe('formatTokensFull', () => {
    it('千分位展示', () => {
        expect(formatTokensFull(18_000_000)).toBe('18,000,000');
    });
});

describe('formatCountdown', () => {
    it('ms <= 0 返回已重置', () => {
        expect(formatCountdown(0)).toBe('已重置');
        expect(formatCountdown(-100)).toBe('已重置');
    });
    it('有小时部分返回 h+m 格式', () => {
        // 2h 15m
        expect(formatCountdown(2 * 3600_000 + 15 * 60_000)).toBe('2h 15m');
    });
    it('不足 1 小时仅返回分钟', () => {
        expect(formatCountdown(15 * 60_000)).toBe('15m');
    });
});

describe('getStatusLevel', () => {
    it('45% 返回 SAFE', () => {
        expect(getStatusLevel(45)).toBe(COLOR_LEVEL.SAFE);
    });
    it('70% 返回 WARNING', () => {
        expect(getStatusLevel(70)).toBe(COLOR_LEVEL.WARNING);
    });
    it('60% 边界返回 WARNING', () => {
        expect(getStatusLevel(60)).toBe(COLOR_LEVEL.WARNING);
    });
    it('90% 返回 ERROR', () => {
        expect(getStatusLevel(90)).toBe(COLOR_LEVEL.ERROR);
    });
    it('85% 边界返回 ERROR', () => {
        expect(getStatusLevel(85)).toBe(COLOR_LEVEL.ERROR);
    });
});

describe('getStatusIcon', () => {
    it('SAFE 返回 🟢', () => {
        expect(getStatusIcon(COLOR_LEVEL.SAFE)).toBe('🟢');
    });
    it('WARNING 返回 🟡', () => {
        expect(getStatusIcon(COLOR_LEVEL.WARNING)).toBe('🟡');
    });
    it('ERROR 返回 🔴', () => {
        expect(getStatusIcon(COLOR_LEVEL.ERROR)).toBe('🔴');
    });
});
