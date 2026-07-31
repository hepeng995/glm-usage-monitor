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
    it('prune 删除早于 7 天的点', async () => {
        const store = new HistoryStore({ baseDir: '/fake', fsImpl: createMemoryFs() });
        const now = Date.now();
        const old = now - 8 * 24 * 3600_000; // 8 天前，超出保留期
        const recent = now - 3600_000;
        await store.append('k1', makeSnapshot(old));
        await store.append('k1', makeSnapshot(recent));
        await store.prune();
        const points = await store.read('k1', { from: 0, to: now + 1 });
        expect(points).toHaveLength(1);
        expect(points[0].ts).toBe(recent);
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
