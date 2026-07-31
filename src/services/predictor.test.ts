import { describe, it, expect, vi } from 'vitest';
import { Predictor } from './predictor';
import type { UsageSnapshot } from '../api/types';

/**
 * 构造一份线性递增的快照序列（pct5h 从 start 起，每步增加 step，间隔 intervalMs）
 */
function makeRampingSnapshots(
    count: number,
    startPct: number,
    stepPct: number,
    intervalMs: number,
    now: number,
    slope: 'up' | 'down' = 'up',
): UsageSnapshot[] {
    const out: UsageSnapshot[] = [];
    for (let i = 0; i < count; i++) {
        const delta = slope === 'up' ? i * stepPct : -i * stepPct;
        out.push({
            ts: now - (count - 1 - i) * intervalMs,
            pct5h: Math.max(1, startPct + delta),
            used5h: 1_000_000 * i,
            total5h: 40_000_000,
        });
    }
    return out;
}

function makePredictor(snapshotReader: (key: string, range: { from: number; to: number }) => UsageSnapshot[] | Promise<UsageSnapshot[]>) {
    const deps = {
        historyStore: {
            read: vi.fn(snapshotReader),
        },
    };
    return { predictor: new Predictor(deps), deps };
}

describe('Predictor.predict', () => {
    it('数据点 < 6 返回 insufficient', async () => {
        const now = Date.now();
        // 仅 5 个点，过滤 0 后仍 < 6
        const points = makeRampingSnapshots(5, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('insufficient');
    });

    it('稳定增长返回 estimate 且 slopePerHour > 0', async () => {
        const now = Date.now();
        // 8 个点，每 10 分钟一点，pct 从 50 → 85（每点 +5%）
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('estimate');
        if (result.kind === 'estimate') {
            expect(result.etaMs).toBeGreaterThan(0);
            expect(result.slopePerHour).toBeGreaterThan(0);
            expect(result.basedOnPoints).toBe(8);
            expect(result.confidence).toBe('low');
        }
    });

    it('数据足够且高斜率时 confidence 升为 medium', async () => {
        const now = Date.now();
        // 12 个点，每 10 分钟一点，pct 从 30 → 85（每点 +5%），slopePerHour = 30%/h > 1
        const points = makeRampingSnapshots(12, 30, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('estimate');
        if (result.kind === 'estimate') {
            expect(result.basedOnPoints).toBeGreaterThanOrEqual(10);
            expect(result.slopePerHour).toBeGreaterThan(1);
            expect(result.confidence).toBe('medium');
        }
    });

    it('用量下降返回 noTrend', async () => {
        const now = Date.now();
        // 8 个点，pct 从 80 → 45（每点 -5%），斜率为负
        const points = makeRampingSnapshots(8, 80, 5, 600_000, now, 'down');
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('noTrend');
    });

    it('全 0 的百分比被过滤后不足返回 insufficient', async () => {
        const now = Date.now();
        // 8 个点但 pct5h 全为 0，过滤后 series 为空
        const points: UsageSnapshot[] = Array.from({ length: 8 }, (_, i) => ({
            ts: now - (7 - i) * 600_000,
            pct5h: 0,
            used5h: 0,
            total5h: 40_000_000,
        }));
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('insufficient');
    });

    it('historyStore.read 收到正确的 key 与 24h 范围', async () => {
        const now = Date.now();
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor, deps } = makePredictor(() => points);
        await predictor.predict('my-key', '5h');
        expect(deps.historyStore.read).toHaveBeenCalledWith(
            'my-key',
            expect.objectContaining({
                from: expect.any(Number),
                to: expect.any(Number),
            }),
        );
        const callArg = deps.historyStore.read.mock.calls[0][1];
        expect(callArg.to - callArg.from).toBeLessThanOrEqual(24 * 3600 * 1000);
    });
});
