import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { HistoryStore, sanitizeKey, type FsImpl } from './historyStore';
import type { UsageSnapshot } from '../api/types';

/**
 * 内存 FsImpl：所有文件以绝对路径为 key 存在 Map 中，
 * readFile 缺失时抛错以触发 HistoryStore.read 的 catch 分支返回空数组。
 */
function createMemoryFs(): FsImpl {
    const files = new Map<string, string>();
    return {
        mkdir: async () => undefined,
        readdir: async () => {
            // 返回所有存有 historyDir 下文件的 basename
            const names: string[] = [];
            for (const p of files.keys()) {
                const parts = p.split(/[\\/]/);
                names.push(parts[parts.length - 1]);
            }
            return names;
        },
        readFile: async (p: string) => {
            if (!files.has(p)) {
                throw new Error(`ENOENT: ${p}`);
            }
            return files.get(p)!;
        },
        appendFile: async (p: string, data: string) => {
            files.set(p, (files.get(p) ?? '') + data);
        },
        writeFile: async (p: string, data: string) => {
            files.set(p, data);
        },
        unlink: async (p: string) => {
            files.delete(p);
        },
    };
}

function makeSnapshot(ts: number, pct5h = 50): UsageSnapshot {
    return { ts, pct5h, used5h: pct5h * 10_000, total5h: 40_000_000 };
}

describe('HistoryStore append/read 往返', () => {
    it('append 多条后 read 能取回（24h 内逐点）', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        await store.append('k1', makeSnapshot(now - 3 * 3600_000, 10));
        await store.append('k1', makeSnapshot(now - 2 * 3600_000, 20));
        await store.append('k1', makeSnapshot(now - 1 * 3600_000, 30));

        const points = await store.read('k1', { from: now - 24 * 3600_000, to: now });
        expect(points).toHaveLength(3);
        // 升序
        expect(points[0].pct5h).toBe(10);
        expect(points[2].pct5h).toBe(30);
    });

    it('read 范围过滤掉超范围的点', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        await store.append('k1', makeSnapshot(now - 10 * 3600_000));
        await store.append('k1', makeSnapshot(now - 1 * 3600_000));

        // 只查最近 2 小时，应只剩 1 个点
        const points = await store.read('k1', { from: now - 2 * 3600_000, to: now });
        expect(points).toHaveLength(1);
    });

    it('缺失 key 返回空数组（不抛错）', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const points = await store.read('missing', { from: 0, to: Date.now() });
        expect(points).toEqual([]);
    });

    it('损坏的 JSON 行被跳过（容错）', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        // 通过 append 写入合法点
        await store.append('k1', makeSnapshot(now - 3600_000));
        // 用与 HistoryStore 内部一致的路径拼接，追加损坏行 + 合法行
        const file = path.join('/fake', 'history', `${sanitizeKey('k1')}.jsonl`);
        await fs.appendFile(file, 'this-is-not-json\n', 'utf8');
        await fs.appendFile(file, JSON.stringify(makeSnapshot(now)) + '\n', 'utf8');
        const points = await store.read('k1', { from: 0, to: now + 1 });
        // 应过滤掉损坏行，保留 2 个合法点
        expect(points).toHaveLength(2);
    });
});

describe('HistoryStore deleteKey', () => {
    it('删除已存在的 Key 后 read 返回空', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        await store.append('k1', makeSnapshot(now));
        expect(await store.read('k1', { from: 0, to: now + 1 })).toHaveLength(1);

        await store.deleteKey('k1');
        expect(await store.read('k1', { from: 0, to: now + 1 })).toEqual([]);
    });

    it('删除不存在的 Key 不抛错', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        await expect(store.deleteKey('never')).resolves.toBeUndefined();
    });
});

describe('HistoryStore getAllKeysWithHistory', () => {
    it('返回所有有历史的 Key（sanitized）', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        await store.append('a', makeSnapshot(now));
        await store.append('b', makeSnapshot(now));
        const keys = await store.getAllKeysWithHistory();
        expect(keys.sort()).toEqual(['a', 'b']);
    });

    it('空目录返回空数组', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        expect(await store.getAllKeysWithHistory()).toEqual([]);
    });
});

describe('HistoryStore prune', () => {
    it('prune 删除早于 90 天的点', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        const old = now - 91 * 24 * 3600_000; // 91 天前，超出保留期
        const recent = now - 3600_000;
        await store.append('k1', makeSnapshot(old));
        await store.append('k1', makeSnapshot(recent));
        await store.prune();
        const points = await store.read('k1', { from: 0, to: now + 1 });
        expect(points).toHaveLength(1);
        expect(points[0].ts).toBe(recent);
    });

    it('prune 将 8-30 天的数据压缩为 6 小时桶，保留桶内最后一点', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        const base = Math.floor((now - 10 * 24 * 3600_000) / (6 * 3600_000)) * (6 * 3600_000);
        await store.append('k1', makeSnapshot(base, 10));
        await store.append('k1', makeSnapshot(base + 2 * 3600_000, 20));
        await store.prune();
        const points = await store.read('k1', { from: base - 1, to: now + 1 });
        expect(points).toHaveLength(1);
        expect(points[0].pct5h).toBe(20);
    });
});

describe('HistoryStore T7：新字段序列读取（向后兼容）', () => {
    /**
     * 直接在内存 fs 里预置 JSONL 文本（绕过 append 的字段构造），以精确模拟老/新/混合数据。
     * 路径必须与 HistoryStore 内部一致：{baseDir}/history/{sanitizeKey(key)}.jsonl
     */
    function seed(fs: FsImpl, key: string, lines: string[]): Promise<void> {
        const file = path.join('/fake', 'history', `${sanitizeKey(key)}.jsonl`);
        return fs.appendFile(file, lines.map((l) => l + '\n').join(''), 'utf8');
    }

    it('老 JSONL（仅 4 核心字段）读取时新字段为 undefined，无异常', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        // 模拟老版本写入：仅 4 核心字段，无任何 T3 扩展
        await seed(fs, 'old', [
            JSON.stringify({ ts: now - 3600_000, pct5h: 10, used5h: 1_000_000, total5h: 40_000_000 }),
            JSON.stringify({ ts: now, pct5h: 20, used5h: 2_000_000, total5h: 40_000_000 }),
        ]);
        const points = await store.read('old', { from: 0, to: now + 1 });
        expect(points).toHaveLength(2);
        for (const p of points) {
            // 4 核心字段必须存在且为 number
            expect(typeof p.ts).toBe('number');
            expect(typeof p.pct5h).toBe('number');
            expect(typeof p.used5h).toBe('number');
            expect(typeof p.total5h).toBe('number');
            // T3 扩展字段必须缺省为 undefined（不能用 in 断言，因 undefined 是有意兼容语义）
            expect(p.callCount).toBeUndefined();
            expect(p.tokensUsage).toBeUndefined();
            expect(p.searchCount).toBeUndefined();
            expect(p.webReadCount).toBeUndefined();
            expect(p.mcpUsed).toBeUndefined();
            expect(p.mcpTotal).toBeUndefined();
            expect(p.weeklyUsed).toBeUndefined();
            expect(p.weeklyTotal).toBeUndefined();
            expect(p.pctWeekly).toBeUndefined();
            expect(p.pctMcp).toBeUndefined();
        }
    });

    it('新 JSONL（含 T3 扩展字段）读取时全部字段值正确', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        // 模拟 T6 之后的写入：4 核心 + 全部 T3 扩展字段
        await seed(fs, 'new', [
            JSON.stringify({
                ts: now - 3600_000,
                pct5h: 10, used5h: 1_000_000, total5h: 40_000_000,
                pctWeekly: 15, pctMcp: 30,
                callCount: 42, tokensUsage: 1_234_567,
                searchCount: 8, webReadCount: 3,
                mcpUsed: 120, mcpTotal: 400,
                weeklyUsed: 6_000_000, weeklyTotal: 40_000_000,
            }),
            JSON.stringify({
                ts: now,
                pct5h: 20, used5h: 2_000_000, total5h: 40_000_000,
                pctWeekly: 25, pctMcp: 35,
                callCount: 88, tokensUsage: 2_345_678,
                searchCount: 12, webReadCount: 5,
                mcpUsed: 140, mcpTotal: 400,
                weeklyUsed: 10_000_000, weeklyTotal: 40_000_000,
            }),
        ]);
        const points = await store.read('new', { from: 0, to: now + 1 });
        expect(points).toHaveLength(2);
        // 升序排列
        expect(points[0].ts).toBe(now - 3600_000);
        expect(points[1].ts).toBe(now);
        // 验证最后一个点所有字段
        const last = points[1];
        expect(last.pct5h).toBe(20);
        expect(last.used5h).toBe(2_000_000);
        expect(last.total5h).toBe(40_000_000);
        expect(last.pctWeekly).toBe(25);
        expect(last.pctMcp).toBe(35);
        expect(last.callCount).toBe(88);
        expect(last.tokensUsage).toBe(2_345_678);
        expect(last.searchCount).toBe(12);
        expect(last.webReadCount).toBe(5);
        expect(last.mcpUsed).toBe(140);
        expect(last.mcpTotal).toBe(400);
        expect(last.weeklyUsed).toBe(10_000_000);
        expect(last.weeklyTotal).toBe(40_000_000);
    });

    it('混合 JSONL（老新行交替）逐行兼容：老行新字段 undefined，新行有值', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        await seed(fs, 'mixed', [
            // 老格式行（T6 之前写入）
            JSON.stringify({ ts: now - 3 * 3600_000, pct5h: 5, used5h: 500_000, total5h: 40_000_000 }),
            // 新格式行（T6 之后写入）
            JSON.stringify({
                ts: now - 2 * 3600_000,
                pct5h: 10, used5h: 1_000_000, total5h: 40_000_000,
                callCount: 10, tokensUsage: 100_000,
                searchCount: 2, webReadCount: 1,
                mcpUsed: 50, mcpTotal: 400,
                weeklyUsed: 3_000_000, weeklyTotal: 40_000_000,
                pctWeekly: 8, pctMcp: 12,
            }),
            // 又一行老格式（模拟升级后又降级或字段缺失的容错）
            JSON.stringify({ ts: now - 3600_000, pct5h: 15, used5h: 1_500_000, total5h: 40_000_000 }),
            // 最新行新格式
            JSON.stringify({
                ts: now,
                pct5h: 25, used5h: 2_500_000, total5h: 40_000_000,
                callCount: 30, tokensUsage: 250_000,
                searchCount: 4, webReadCount: 2,
                mcpUsed: 80, mcpTotal: 400,
                weeklyUsed: 5_000_000, weeklyTotal: 40_000_000,
                pctWeekly: 13, pctMcp: 20,
            }),
        ]);
        const points = await store.read('mixed', { from: 0, to: now + 1 });
        expect(points).toHaveLength(4);

        // 行 0（老）：新字段 undefined
        expect(points[0].pct5h).toBe(5);
        expect(points[0].callCount).toBeUndefined();
        expect(points[0].tokensUsage).toBeUndefined();
        expect(points[0].mcpUsed).toBeUndefined();
        expect(points[0].pctWeekly).toBeUndefined();

        // 行 1（新）：新字段有值
        expect(points[1].pct5h).toBe(10);
        expect(points[1].callCount).toBe(10);
        expect(points[1].tokensUsage).toBe(100_000);
        expect(points[1].mcpUsed).toBe(50);
        expect(points[1].pctWeekly).toBe(8);

        // 行 2（老）：再次 undefined（兼容切换）
        expect(points[2].pct5h).toBe(15);
        expect(points[2].callCount).toBeUndefined();
        expect(points[2].tokensUsage).toBeUndefined();
        expect(points[2].mcpUsed).toBeUndefined();

        // 行 3（新）：值正确
        expect(points[3].pct5h).toBe(25);
        expect(points[3].callCount).toBe(30);
        expect(points[3].tokensUsage).toBe(250_000);
        expect(points[3].mcpUsed).toBe(80);
    });

    it('新格式行缺 ts/pct5h 硬核心仍跳过；缺 used5h/total5h 可读（积分制可选）', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        await seed(fs, 'partial', [
            // 缺 pct5h：硬核心缺失，即使有 callCount 也必须跳过
            JSON.stringify({ ts: now - 7200_000, used5h: 1_000_000, callCount: 5 }),
            // 2026-08 积分制：API 仅返回百分比、套餐未知时无绝对值 → 无 used5h/total5h 的行合法
            JSON.stringify({ ts: now - 3600_000, pct5h: 10, callCount: 7 }),
            // 合法新格式（全字段）
            JSON.stringify({ ts: now, pct5h: 20, used5h: 5_600, total5h: 28_000, callCount: 10 }),
        ]);
        const points = await store.read('partial', { from: 0, to: now + 1 });
        expect(points).toHaveLength(2);
        expect(points[0].ts).toBe(now - 3600_000);
        expect(points[0].pct5h).toBe(10);
        expect(points[0].used5h).toBeUndefined();
        expect(points[1].ts).toBe(now);
        expect(points[1].callCount).toBe(10);
    });

    it('降采样（>24h 范围）保留 T3 扩展字段：每桶最后一点的扩展字段不丢', async () => {
        const fs = createMemoryFs();
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: fs });
        const now = Date.now();
        // 跨 48 小时范围：触发 downsampleHourly 路径
        // 同一小时桶里放 2 个点，后写入的点 ts 更大（应被选为桶代表）
        const hourBucket = Math.floor((now - 7200_000) / 3600_000) * 3600_000; // 2 小时前整点
        await seed(fs, 'ds', [
            JSON.stringify({
                ts: hourBucket,
                pct5h: 10, used5h: 1_000_000, total5h: 40_000_000,
                callCount: 1, tokensUsage: 100,
            }),
            JSON.stringify({
                ts: hourBucket + 1800_000, // 半小时后，桶代表
                pct5h: 15, used5h: 1_500_000, total5h: 40_000_000,
                callCount: 2, tokensUsage: 200,
                mcpUsed: 5, mcpTotal: 100,
            }),
        ]);
        // 范围 > 24h → 走 downsampleHourly
        const points = await store.read('ds', { from: now - 48 * 3600_000, to: now });
        // 两点同桶，应只保留 ts 较大者（每小时桶最后一点）
        expect(points).toHaveLength(1);
        const rep = points[0];
        expect(rep.ts).toBe(hourBucket + 1800_000);
        // 关键断言：扩展字段随桶代表保留
        expect(rep.callCount).toBe(2);
        expect(rep.tokensUsage).toBe(200);
        expect(rep.mcpUsed).toBe(5);
        expect(rep.mcpTotal).toBe(100);
    });
});

describe('sanitizeKey', () => {
    it('保留普通字符', () => {
        expect(sanitizeKey('hello')).toBe('hello');
    });
    it('替换非法路径字符为下划线', () => {
        expect(sanitizeKey('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    });
});

describe('HistoryStore 构造校验', () => {
    it('baseDir 缺失抛错', () => {
        expect(() => new HistoryStore({ baseDir: '' })).toThrow();
        // @ts-expect-error 测试空入参
        expect(() => new HistoryStore({})).toThrow();
    });
});
