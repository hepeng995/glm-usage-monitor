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

// ─────────────────────────────────────────────────────────────
// T8 扩展：weekly/mcp 指标、老套餐、predictAll、slopePerHour
// ─────────────────────────────────────────────────────────────

/**
 * 构造同时含 pct5h/pctWeekly/pctMcp 三序列的快照。
 * 各指标独立 ramp（startPct.X + i*stepPct.X）。
 */
function makeMultiMetricSnapshots(
    count: number,
    now: number,
    opts: {
        start5h: number;
        step5h: number;
        startWeekly?: number;
        stepWeekly?: number;
        startMcp?: number;
        stepMcp?: number;
    },
    intervalMs = 600_000,
): UsageSnapshot[] {
    const out: UsageSnapshot[] = [];
    for (let i = 0; i < count; i++) {
        out.push({
            ts: now - (count - 1 - i) * intervalMs,
            pct5h: Math.max(1, opts.start5h + i * opts.step5h),
            used5h: 1_000_000 * i,
            total5h: 40_000_000,
            pctWeekly:
                opts.startWeekly === undefined
                    ? undefined
                    : Math.max(1, opts.startWeekly + i * opts.stepWeekly!),
            pctMcp:
                opts.startMcp === undefined
                    ? undefined
                    : Math.max(1, opts.startMcp + i * opts.stepMcp!),
        });
    }
    return out;
}

describe('Predictor.predict (weekly/mcp metric)', () => {
    it('weekly 序列稳定增长返回 estimate', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(8, now, {
            start5h: 50, step5h: 1, // 5h 缓增（仅占位）
            startWeekly: 30, stepWeekly: 5, // 8 点 30→65
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'weekly');
        expect(result.kind).toBe('estimate');
        if (result.kind === 'estimate') {
            expect(result.etaMs).toBeGreaterThan(0);
            expect(result.slopePerHour).toBeGreaterThan(0);
            expect(result.basedOnPoints).toBe(8);
        }
    });

    it('mcp 序列稳定增长返回 estimate', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(10, now, {
            start5h: 50, step5h: 1,
            startMcp: 20, stepMcp: 3, // 10 点 20→47
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'mcp');
        expect(result.kind).toBe('estimate');
        if (result.kind === 'estimate') {
            expect(result.basedOnPoints).toBe(10);
        }
    });

    it('weekly 用量下降返回 noTrend', async () => {
        const now = Date.now();
        // pctWeekly 从 80 递减到 45
        const points = makeMultiMetricSnapshots(8, now, {
            start5h: 50, step5h: 5,
            startWeekly: 80, stepWeekly: -5,
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'weekly');
        expect(result.kind).toBe('noTrend');
    });
});

describe('Predictor.predict (老套餐 weekly/mcp 缺失)', () => {
    it('老套餐无 pctWeekly → predict weekly 返回 insufficient', async () => {
        const now = Date.now();
        // 仅 pct5h，pctWeekly/pctMcp 全 undefined
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'weekly');
        expect(result.kind).toBe('insufficient');
        if (result.kind === 'insufficient') {
            expect(result.basedOnPoints).toBe(0);
        }
    });

    it('老套餐无 pctMcp → predict mcp 返回 insufficient', async () => {
        const now = Date.now();
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'mcp');
        expect(result.kind).toBe('insufficient');
    });

    it('pctWeekly 全为 0 时被过滤 → insufficient', async () => {
        const now = Date.now();
        // 显式构造 pctWeekly: 0 的快照（边缘：API 偶发返回 0）
        const points: UsageSnapshot[] = Array.from({ length: 8 }, (_, i) => ({
            ts: now - (7 - i) * 600_000,
            pct5h: 50 + i,
            used5h: i * 1_000_000,
            total5h: 40_000_000,
            pctWeekly: 0,
        }));
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', 'weekly');
        expect(result.kind).toBe('insufficient');
    });
});

describe('Predictor.predictAll (T8 合并预测)', () => {
    it('新套餐三指标齐全 → p5h/pWeekly/pMcp 各自独立回归', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(10, now, {
            start5h: 30, step5h: 5,
            startWeekly: 40, stepWeekly: 3,
            startMcp: 20, stepMcp: 2,
        });
        const { predictor, deps } = makePredictor(() => points);
        const result = await predictor.predictAll('k1');

        expect(result.p5h.kind).toBe('estimate');
        expect(result.pWeekly.kind).toBe('estimate');
        expect(result.pMcp.kind).toBe('estimate');

        // 三项 slopePerHour 不同（步长不同）→ 证明独立回归，未串扰
        if (
            result.p5h.kind === 'estimate' &&
            result.pWeekly.kind === 'estimate' &&
            result.pMcp.kind === 'estimate'
        ) {
            expect(result.p5h.slopePerHour).toBeGreaterThan(result.pWeekly.slopePerHour);
            expect(result.pWeekly.slopePerHour).toBeGreaterThan(result.pMcp.slopePerHour);
            // 每项 basedOnPoints 都是有效序列长度（10）
            expect(result.p5h.basedOnPoints).toBe(10);
            expect(result.pWeekly.basedOnPoints).toBe(10);
            expect(result.pMcp.basedOnPoints).toBe(10);
        }

        // 关键：只调用 1 次 historyStore.read（非 3 次）
        expect(deps.historyStore.read).toHaveBeenCalledTimes(1);
        expect(deps.historyStore.read).toHaveBeenCalledWith(
            'k1',
            expect.objectContaining({
                from: expect.any(Number),
                to: expect.any(Number),
            }),
        );
    });

    it('老套餐（仅 pct5h）→ p5h 正常预测，pWeekly/pMcp 为 insufficient', async () => {
        const now = Date.now();
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predictAll('k1');

        expect(result.p5h.kind).toBe('estimate');
        expect(result.pWeekly.kind).toBe('insufficient');
        expect(result.pMcp.kind).toBe('insufficient');
        if (result.pWeekly.kind === 'insufficient') {
            expect(result.pWeekly.basedOnPoints).toBe(0);
        }
    });

    it('部分指标缺失（仅 5h+weekly，无 mcp）→ pMcp 为 insufficient', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(8, now, {
            start5h: 30, step5h: 5,
            startWeekly: 40, stepWeekly: 5,
            // startMcp 不传 → pctMcp undefined
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predictAll('k1');

        expect(result.p5h.kind).toBe('estimate');
        expect(result.pWeekly.kind).toBe('estimate');
        expect(result.pMcp.kind).toBe('insufficient');
    });

    it('总点数 < MIN_POINTS → 三项全部 insufficient', async () => {
        const now = Date.now();
        // 仅 5 个点
        const points = makeMultiMetricSnapshots(5, now, {
            start5h: 30, step5h: 5,
            startWeekly: 40, stepWeekly: 5,
            startMcp: 20, stepMcp: 3,
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predictAll('k1');

        expect(result.p5h.kind).toBe('insufficient');
        expect(result.pWeekly.kind).toBe('insufficient');
        expect(result.pMcp.kind).toBe('insufficient');
    });

    it('predictAll 与 predict 三次结果一致（相同数据）', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(10, now, {
            start5h: 30, step5h: 5,
            startWeekly: 40, stepWeekly: 3,
            startMcp: 20, stepMcp: 2,
        });
        const { predictor } = makePredictor(() => points);

        const all = await predictor.predictAll('k1');
        const p5h = await predictor.predict('k1', '5h');
        const pWeekly = await predictor.predict('k1', 'weekly');
        const pMcp = await predictor.predict('k1', 'mcp');

        // 同输入应得同输出（kind + basedOnPoints + slopePerHour 都一致）
        expect(all.p5h).toEqual(p5h);
        expect(all.pWeekly).toEqual(pWeekly);
        expect(all.pMcp).toEqual(pMcp);
    });
});

describe('Predictor slopePerHour 存在性（T11 依赖）', () => {
    it('estimate 分支必含 slopePerHour 字段', async () => {
        const now = Date.now();
        const points = makeRampingSnapshots(8, 50, 5, 600_000, now);
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predict('k1', '5h');
        expect(result.kind).toBe('estimate');
        if (result.kind === 'estimate') {
            expect(result).toHaveProperty('slopePerHour');
            expect(typeof result.slopePerHour).toBe('number');
            expect(Number.isFinite(result.slopePerHour)).toBe(true);
            expect(result.slopePerHour).toBeGreaterThan(0);
        }
    });

    it('predictAll 各 estimate 分支均含 slopePerHour', async () => {
        const now = Date.now();
        const points = makeMultiMetricSnapshots(10, now, {
            start5h: 30, step5h: 5,
            startWeekly: 40, stepWeekly: 5,
            startMcp: 20, stepMcp: 3,
        });
        const { predictor } = makePredictor(() => points);
        const result = await predictor.predictAll('k1');
        for (const p of [result.p5h, result.pWeekly, result.pMcp]) {
            expect(p.kind).toBe('estimate');
            if (p.kind === 'estimate') {
                expect(p).toHaveProperty('slopePerHour');
                expect(typeof p.slopePerHour).toBe('number');
            }
        }
    });

    it('insufficient/noTrend 分支不含 slopePerHour 字段', async () => {
        const now = Date.now();
        // 5 点 → insufficient
        const few = makeRampingSnapshots(5, 50, 5, 600_000, now);
        const { predictor: p1 } = makePredictor(() => few);
        const insuff = await p1.predict('k1', '5h');
        expect(insuff.kind).toBe('insufficient');
        expect(insuff).not.toHaveProperty('slopePerHour');

        // 下降 → noTrend
        const down = makeRampingSnapshots(8, 80, 5, 600_000, now, 'down');
        const { predictor: p2 } = makePredictor(() => down);
        const noTrend = await p2.predict('k1', '5h');
        expect(noTrend.kind).toBe('noTrend');
        expect(noTrend).not.toHaveProperty('slopePerHour');
    });
});
