import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UsageService, type Fetcher, type HistorySink } from './usageService';
import type { UsageData, UsageSnapshot } from '../api/types';

/**
 * 构造最小可用的 UsageData（必填字段全填，可选字段按 overrides 注入）。
 * 默认值贴近真实 API 响应（5h token + 40M 兜底 total）。
 */
function makeUsageData(overrides: Partial<UsageData> = {}): UsageData {
    return {
        tokenPercentage: 50,
        tokenUsed: 20_000_000,
        tokenTotal: 40_000_000,
        quotaAvailable: true,
        queryTime: '2026-08-01 12:00:00',
        ...overrides,
    };
}

/**
 * 构造 UsageService 测试套件：注入 mock fetcher + mock HistorySink + 可控激活 Key。
 * 返回 service 实例 + 所有 mock 引用，便于断言。
 */
function makeService(opts: { activeKeyName?: string; fetcher?: Fetcher } = {}) {
    const activeKeyName = opts.activeKeyName ?? 'active';
    const append = vi.fn(async (_key: string, _snapshot: UsageSnapshot) => undefined);
    const historyStore: HistorySink = { append };
    const fetcher = opts.fetcher ?? vi.fn(async (_apiKey: string) => makeUsageData());
    const getActiveKeyName = vi.fn(() => activeKeyName);
    const service = new UsageService({ fetcher, historyStore, getActiveKeyName });
    return { service, fetcher, append, getActiveKeyName };
}

// ────────────────────────────────────────────────────────────────────
// toSnapshot 条件赋值（通过 fetchAndRecord → append 捕获 snapshot 间接验证）
// ────────────────────────────────────────────────────────────────────

describe('UsageService.toSnapshot 条件赋值（T6）', () => {
    it('含 modelCallCount/mcpCurrentValue 等扩展字段时写入 snapshot', async () => {
        const data = makeUsageData({
            modelCallCount: 100,
            modelTokensUsage: 5_000_000,
            networkSearchCount: 12,
            webReadCount: 8,
            mcpCurrentValue: 5,
            mcpTotal: 100,
            mcpPercentage: 5,
        });
        const { service, append, fetcher } = makeService({
            fetcher: vi.fn(async () => data),
        });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(append).toHaveBeenCalledTimes(1);
        const snapshot = append.mock.calls[0][1] as UsageSnapshot;
        expect(snapshot.callCount).toBe(100);
        expect(snapshot.tokensUsage).toBe(5_000_000);
        expect(snapshot.searchCount).toBe(12);
        expect(snapshot.webReadCount).toBe(8);
        expect(snapshot.mcpUsed).toBe(5);
        expect(snapshot.mcpTotal).toBe(100);
        expect(snapshot.pctMcp).toBe(5);
    });

    it('不含扩展字段时 snapshot 不含对应 key（不写 undefined）', async () => {
        // 仅必填字段，无任何可选字段
        const data = makeUsageData();
        const { service, append } = makeService({
            fetcher: vi.fn(async () => data),
        });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(append).toHaveBeenCalledTimes(1);
        const snapshot = append.mock.calls[0][1] as UsageSnapshot;
        // 核心字段始终存在
        expect(snapshot.ts).toBeTypeOf('number');
        expect(snapshot.pct5h).toBe(50);
        expect(snapshot.used5h).toBe(20_000_000);
        expect(snapshot.total5h).toBe(40_000_000);
        // 扩展字段全部缺省（undefined 不应写入 key）
        expect(snapshot).not.toHaveProperty('callCount');
        expect(snapshot).not.toHaveProperty('tokensUsage');
        expect(snapshot).not.toHaveProperty('searchCount');
        expect(snapshot).not.toHaveProperty('webReadCount');
        expect(snapshot).not.toHaveProperty('mcpUsed');
        expect(snapshot).not.toHaveProperty('mcpTotal');
        expect(snapshot).not.toHaveProperty('pctWeekly');
        expect(snapshot).not.toHaveProperty('pctMcp');
    });

    it('部分扩展字段存在时仅写入存在的字段', async () => {
        // 仅 modelCallCount + mcpTotal，其余缺省
        const data = makeUsageData({
            modelCallCount: 42,
            mcpTotal: 200,
        });
        const { service, append } = makeService({
            fetcher: vi.fn(async () => data),
        });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        const snapshot = append.mock.calls[0][1] as UsageSnapshot;
        expect(snapshot.callCount).toBe(42);
        expect(snapshot.mcpTotal).toBe(200);
        // 其余扩展字段不应出现
        expect(snapshot).not.toHaveProperty('tokensUsage');
        expect(snapshot).not.toHaveProperty('mcpUsed');
        expect(snapshot).not.toHaveProperty('searchCount');
    });

    it('weeklyPercentage 存在时写 pctWeekly（老逻辑回归）', async () => {
        const data = makeUsageData({ weeklyPercentage: 30 });
        const { service, append } = makeService({
            fetcher: vi.fn(async () => data),
        });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        const snapshot = append.mock.calls[0][1] as UsageSnapshot;
        expect(snapshot.pctWeekly).toBe(30);
        // 周绝对值 weeklyUsed/weeklyTotal 不填充（T2 探针：API 不返回）
        expect(snapshot).not.toHaveProperty('weeklyUsed');
        expect(snapshot).not.toHaveProperty('weeklyTotal');
    });

    it('值为 0 时仍写入（0 是合法值，非 undefined）', async () => {
        const data = makeUsageData({
            modelCallCount: 0,
            mcpCurrentValue: 0,
            networkSearchCount: 0,
        });
        const { service, append } = makeService({
            fetcher: vi.fn(async () => data),
        });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        const snapshot = append.mock.calls[0][1] as UsageSnapshot;
        expect(snapshot.callCount).toBe(0);
        expect(snapshot.mcpUsed).toBe(0);
        expect(snapshot.searchCount).toBe(0);
    });
});

// ────────────────────────────────────────────────────────────────────
// 30s 缓存策略（T9）
// ────────────────────────────────────────────────────────────────────

describe('UsageService 30s 缓存策略（T9）', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-01T12:00:00Z'));
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('同 name 30s 内二次调用命中缓存，fetcher 仅调 1 次', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        // 立即二次调用（同 name）
        const second = await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(second).not.toBeNull();
    });

    it('缓存命中时不写历史（append 不触发）', async () => {
        const { service, append } = makeService({ activeKeyName: 'k1' });

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        // 第二次命中缓存，shouldSample 分支不进入，append 只被调 1 次
        expect(append).toHaveBeenCalledTimes(1);
    });

    it('缓存过期（>30s）后二次调用重新 fetch', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        // 前进 31 秒，超过 CACHE_TTL_MS（30_000）
        vi.advanceTimersByTime(31_000);
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('恰好 30s 边界仍算未过期（<= maxAge）', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        // 前进恰好 30 秒
        vi.advanceTimersByTime(30_000);
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        // Date.now() - entry.ts > maxAge 用严格 >，30s 时差值 = 30000 不 > 30000，命中
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('不同 name 各自独立缓存', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'key1', 'refresh');
        await service.fetchAndRecord('k2', 'key2', 'refresh');
        // 二次调用各自命中
        await service.fetchAndRecord('k1', 'key1', 'refresh');
        await service.fetchAndRecord('k2', 'key2', 'refresh');

        // 每个 name 只 fetch 1 次
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('invalidate(key) 清除单个缓存后重新 fetch', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        service.invalidate('k1');
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('invalidate() 无参清除全部缓存', async () => {
        const { service, fetcher } = makeService();

        await service.fetchAndRecord('k1', 'key1', 'refresh');
        await service.fetchAndRecord('k2', 'key2', 'refresh');
        service.invalidate();
        await service.fetchAndRecord('k1', 'key1', 'refresh');
        await service.fetchAndRecord('k2', 'key2', 'refresh');

        expect(fetcher).toHaveBeenCalledTimes(4);
    });

    it('getCached 命中返回数据，未命中返回 null', async () => {
        const { service } = makeService();

        // 未 fetch 前
        expect(service.getCached('k1')).toBeNull();
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        // fetch 后命中
        expect(service.getCached('k1')).not.toBeNull();
        // 过期后返回 null
        vi.advanceTimersByTime(31_000);
        expect(service.getCached('k1')).toBeNull();
    });
});

// ────────────────────────────────────────────────────────────────────
// 采样策略（混合策略：refresh 仅激活 Key，query 始终采样）
// ────────────────────────────────────────────────────────────────────

describe('UsageService 混合采样策略', () => {
    it('激活 Key + source=refresh → 写入历史', async () => {
        const { service, append } = makeService({ activeKeyName: 'k1' });

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        expect(append).toHaveBeenCalledTimes(1);
    });

    it('非激活 Key + source=refresh → 不写入历史', async () => {
        const { service, append } = makeService({ activeKeyName: 'active-one' });

        await service.fetchAndRecord('other-key', 'apiKey', 'refresh');

        expect(append).not.toHaveBeenCalled();
    });

    it('任意 Key + source=query → 始终写入历史', async () => {
        const { service, append } = makeService({ activeKeyName: 'active-one' });

        // 非激活 Key 主动查询也采样
        await service.fetchAndRecord('other-key', 'apiKey', 'query');

        expect(append).toHaveBeenCalledTimes(1);
    });

    it('激活 Key + source=query → 也写入历史（query 始终优先）', async () => {
        const { service, append } = makeService({ activeKeyName: 'k1' });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(append).toHaveBeenCalledTimes(1);
    });

    it('缓存命中时不写历史（即使 shouldSample 本应采样）', async () => {
        const { service, append } = makeService({ activeKeyName: 'k1' });

        await service.fetchAndRecord('k1', 'apiKey', 'refresh');
        await service.fetchAndRecord('k1', 'apiKey', 'refresh');

        // 第二次命中缓存，append 不重复触发
        expect(append).toHaveBeenCalledTimes(1);
    });
});

// ────────────────────────────────────────────────────────────────────
// fetchAndRecord 错误处理
// ────────────────────────────────────────────────────────────────────

describe('UsageService.fetchAndRecord 错误处理', () => {
    it('fetcher 抛错时吞掉返回 null', async () => {
        const fetcher = vi.fn(async () => {
            throw new Error('network down');
        });
        const { service } = makeService({ fetcher });

        const result = await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(result).toBeNull();
    });

    it('fetcher 抛错时不写历史', async () => {
        const fetcher = vi.fn(async () => {
            throw new Error('network down');
        });
        const { service, append } = makeService({ fetcher });

        await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(append).not.toHaveBeenCalled();
    });

    it('fetcher 抛错后不缓存（下次仍重新 fetch）', async () => {
        let calls = 0;
        const fetcher = vi.fn(async () => {
            calls++;
            if (calls === 1) {
                throw new Error('first fails');
            }
            return makeUsageData();
        });
        const { service } = makeService({ fetcher });

        const first = await service.fetchAndRecord('k1', 'apiKey', 'query');
        const second = await service.fetchAndRecord('k1', 'apiKey', 'query');

        expect(first).toBeNull();
        expect(second).not.toBeNull();
        expect(fetcher).toHaveBeenCalledTimes(2);
    });
});

// ────────────────────────────────────────────────────────────────────
// fetchMulti 并发聚合
// ────────────────────────────────────────────────────────────────────

describe('UsageService.fetchMulti 并发聚合', () => {
    it('最多同时请求 3 个 Key，仍保留输入顺序', async () => {
        let running = 0;
        let maximum = 0;
        const fetcher = vi.fn(async () => {
            running++;
            maximum = Math.max(maximum, running);
            await new Promise<void>(resolve => setTimeout(resolve, 5));
            running--;
            return makeUsageData();
        });
        const { service } = makeService({ fetcher });
        const map = await service.fetchMulti(Array.from({ length: 7 }, (_, i) => ({ name: `k${i}`, apiKey: `key${i}` })));
        expect(maximum).toBeLessThanOrEqual(3);
        expect(Array.from(map.keys())).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
    });

    it('多 Key 并发返回聚合 Map，顺序与入参一致', async () => {
        const fetcher = vi.fn(async (apiKey: string) => {
            // 按 apiKey 区分返回值
            return makeUsageData({ tokenPercentage: apiKey === 'key1' ? 10 : 20 });
        });
        const { service } = makeService({ fetcher });

        const map = await service.fetchMulti([
            { name: 'k1', apiKey: 'key1' },
            { name: 'k2', apiKey: 'key2' },
        ]);

        expect(map).toBeInstanceOf(Map);
        expect(map.size).toBe(2);
        expect(map.get('k1')?.tokenPercentage).toBe(10);
        expect(map.get('k2')?.tokenPercentage).toBe(20);
    });

    it('单个 Key fetcher 抛错时对应值 null，不影响其他', async () => {
        const fetcher = vi.fn(async (apiKey: string) => {
            if (apiKey === 'bad') {
                throw new Error('fail');
            }
            return makeUsageData();
        });
        const { service } = makeService({ fetcher });

        const map = await service.fetchMulti([
            { name: 'good', apiKey: 'good' },
            { name: 'bad', apiKey: 'bad' },
        ]);

        expect(map.get('good')).not.toBeNull();
        // fetchAndRecord 吞错返回 null，allSettled 见 fulfilled:null 而非 rejected
        expect(map.get('bad')).toBeNull();
    });

    it('空入参返回空 Map', async () => {
        const { service } = makeService();

        const map = await service.fetchMulti([]);

        expect(map.size).toBe(0);
    });

    it('fetchMulti 以 source=query 触发（写入历史）', async () => {
        const { service, append } = makeService({ activeKeyName: 'someone-else' });

        await service.fetchMulti([{ name: 'k1', apiKey: 'key1' }]);

        // query 始终采样，即使 k1 非激活
        expect(append).toHaveBeenCalledTimes(1);
    });

    it('fetchMulti 内部命中缓存不重复 fetch', async () => {
        const { service, fetcher } = makeService();

        // 先单独 fetch 一次填充缓存
        await service.fetchAndRecord('k1', 'key1', 'query');
        // fetchMulti 再查同 Key
        await service.fetchMulti([{ name: 'k1', apiKey: 'key1' }]);

        expect(fetcher).toHaveBeenCalledTimes(1);
    });
});
