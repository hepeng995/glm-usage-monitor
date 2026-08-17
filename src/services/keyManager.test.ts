import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KeyManager } from './keyManager';
import type { ConfigManager } from '../config/configManager';
import type { ApiKeyItem } from '../api/types';

/**
 * 构造一个最小可用的 ConfigManager mock，覆盖 KeyManager 用到的方法。
 */
function makeConfigMock(initialKeys: ApiKeyItem[] = [], activeName = ''): ConfigManager {
    let keys = [...initialKeys];
    let active = activeName;
    return {
        getApiKeys: vi.fn(() => keys),
        setApiKeys: vi.fn(async (next: ApiKeyItem[]) => {
            keys = [...next];
        }),
        getActiveKeyName: vi.fn(() => active),
        setActiveKeyName: vi.fn(async (name: string) => {
            active = name;
        }),
    } as unknown as ConfigManager;
}

function makeKeyManager(initialKeys: ApiKeyItem[] = [], activeName = '') {
    const configManager = makeConfigMock(initialKeys, activeName);
    const deleteKey = vi.fn(async () => undefined);
    const cacheInvalidator = vi.fn();
    const km = new KeyManager({ configManager, historyStore: { deleteKey }, cacheInvalidator });
    return { km, configManager, deleteKey, cacheInvalidator };
}

describe('KeyManager.addKey', () => {
    it('合法 id.secret 写入成功', async () => {
        const { km, configManager } = makeKeyManager();
        const res = await km.addKey('first', 'abcd1234.xxxx5678');
        expect(res.ok).toBe(true);
        expect(res.error).toBeUndefined();
        expect(configManager.setApiKeys).toHaveBeenCalledTimes(1);
        // 首个 Key 自动激活
        expect(configManager.setActiveKeyName).toHaveBeenCalledWith('first');
    });

    it('空 name 失败', async () => {
        const { km } = makeKeyManager();
        const res = await km.addKey('', 'abcd1234.xxxx5678');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('不能为空');
    });

    it('空 key 失败', async () => {
        const { km } = makeKeyManager();
        const res = await km.addKey('foo', '');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('不能为空');
    });

    it('重复 name 失败', async () => {
        const { km } = makeKeyManager([{ name: 'foo', key: 'a.b' }]);
        const res = await km.addKey('foo', 'c.d');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('已存在');
    });

    it('Key 无点号格式错误', async () => {
        const { km } = makeKeyManager();
        const res = await km.addKey('foo', 'nodothere');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('格式错误');
    });

    it('Key 两段式但前段为空失败', async () => {
        const { km } = makeKeyManager();
        const res = await km.addKey('foo', '.onlysecret');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('格式错误');
    });

    it('Key 三段（两个点）失败', async () => {
        const { km } = makeKeyManager();
        const res = await km.addKey('foo', 'a.b.c');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('格式错误');
    });

    it('已有 Key 时新 Key 不自动激活', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'first', key: 'a.b' }], 'first');
        await km.addKey('second', 'c.d');
        expect(configManager.setActiveKeyName).not.toHaveBeenCalled();
    });

    it('允许保存可选的本地月费覆盖值', async () => {
        const { km, configManager } = makeKeyManager();
        await km.addKey('first', 'abcd1234.xxxx5678', 299);
        expect(configManager.setApiKeys).toHaveBeenCalledWith([
            { name: 'first', key: 'abcd1234.xxxx5678', monthlyPrice: 299 }
        ]);
    });
});

describe('KeyManager.setMonthlyPrice', () => {
    it('更新指定账户的本地月费', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'first', key: 'a.b' }]);
        await expect(km.setMonthlyPrice('first', 99)).resolves.toEqual({ ok: true });
        expect(configManager.setApiKeys).toHaveBeenCalledWith([{ name: 'first', key: 'a.b', monthlyPrice: 99 }]);
    });
});

describe('KeyManager.maskKey', () => {
    it('标准 id.secret → 前4...后4', () => {
        const { km } = makeKeyManager();
        expect(km.maskKey('abcd1234.wxyz5678')).toBe('abcd...5678');
    });
    it('过短仍按前 4 / 后 4 切（slice 不越界）', () => {
        const { km } = makeKeyManager();
        // 前 4 切完只有 ab，后 4 切完只有 yz
        expect(km.maskKey('ab.yz')).toBe('ab...yz');
    });
    it('无点号返回 ********', () => {
        const { km } = makeKeyManager();
        expect(km.maskKey('nodothere')).toBe('********');
    });
    it('三段返回 ********', () => {
        const { km } = makeKeyManager();
        expect(km.maskKey('a.b.c')).toBe('********');
    });
});

describe('KeyManager.listKeys', () => {
    it('仅返回 maskedKey + isActive，不含明文 key', () => {
        const { km } = makeKeyManager(
            [{ name: 'k1', key: 'abcd1111.wxyz2222' }, { name: 'k2', key: 'efgh3333.uvwx4444' }],
            'k1',
        );
        const list = km.listKeys('k1');
        expect(list).toHaveLength(2);
        expect(list[0]).toEqual({ name: 'k1', maskedKey: 'abcd...2222', isActive: true, group: undefined });
        expect(list[1]).toEqual({ name: 'k2', maskedKey: 'efgh...4444', isActive: false, group: undefined });
        // 明文 key 不能出现在任何字段
        const json = JSON.stringify(list);
        expect(json).not.toContain('abcd1111');
        expect(json).not.toContain('wxyz2222');
    });

    it('group 字段透传', () => {
        const { km } = makeKeyManager([{ name: 'g1', key: 'a.b', group: 'team-a' }]);
        const list = km.listKeys('g1');
        expect(list[0].group).toBe('team-a');
    });
});

describe('KeyManager.removeKey', () => {
    it('删除激活 Key 自动切到剩余第一个', async () => {
        const initial = [
            { name: 'a', key: 'a.b' },
            { name: 'b', key: 'c.d' },
        ];
        const { km, configManager, deleteKey, cacheInvalidator } = makeKeyManager(initial, 'a');
        await km.removeKey('a');
        // 配置剩 b
        expect(configManager.getApiKeys().map(k => k.name)).toEqual(['b']);
        // 激活切换到 b
        expect(configManager.getActiveKeyName()).toBe('b');
        // 级联清理触发
        expect(cacheInvalidator).toHaveBeenCalledWith('a');
        expect(deleteKey).toHaveBeenCalledWith('a');
    });

    it('删除最后一个 Key 激活置空', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'a', key: 'a.b' }], 'a');
        await km.removeKey('a');
        expect(configManager.getApiKeys()).toEqual([]);
        expect(configManager.getActiveKeyName()).toBe('');
    });

    it('删除非激活 Key 不改变激活', async () => {
        const initial = [
            { name: 'a', key: 'a.b' },
            { name: 'b', key: 'c.d' },
        ];
        const { km, configManager } = makeKeyManager(initial, 'a');
        await km.removeKey('b');
        expect(configManager.getActiveKeyName()).toBe('a');
    });
});

describe('KeyManager.setActive', () => {
    it('直接写激活名', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'a', key: 'x.y' }]);
        await km.setActive('a');
        expect(configManager.setActiveKeyName).toHaveBeenCalledWith('a');
    });
});

describe('KeyManager.renameKey', () => {
    it('重命名激活 Key 同步激活名 + 删旧历史', async () => {
        const initial = [{ name: 'old', key: 'a.b' }];
        const { km, configManager, deleteKey, cacheInvalidator } = makeKeyManager(initial, 'old');
        await km.renameKey('old', 'new');
        expect(configManager.getApiKeys()[0].name).toBe('new');
        expect(configManager.getActiveKeyName()).toBe('new');
        expect(deleteKey).toHaveBeenCalledWith('old');
        expect(cacheInvalidator).toHaveBeenCalledWith('old');
    });

    it('oldName === newName 直接 no-op', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'x', key: 'a.b' }]);
        await km.renameKey('x', 'x');
        expect(configManager.setApiKeys).not.toHaveBeenCalled();
    });

    it('newName 已存在抛错', async () => {
        const initial = [
            { name: 'a', key: 'a.b' },
            { name: 'b', key: 'c.d' },
        ];
        const { km } = makeKeyManager(initial, 'a');
        await expect(km.renameKey('a', 'b')).rejects.toThrow();
    });

    it('oldName 不存在抛错', async () => {
        const { km } = makeKeyManager([{ name: 'a', key: 'a.b' }]);
        await expect(km.renameKey('missing', 'new')).rejects.toThrow();
    });
});

describe('KeyManager.setGroup / removeGroup', () => {
    it('setGroup 写入 group 字段', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'a', key: 'a.b' }]);
        await km.setGroup('a', 'team-x');
        expect(configManager.getApiKeys()[0].group).toBe('team-x');
    });

    it('setGroup 空串等价于移除分组', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'a', key: 'a.b', group: 'old' }]);
        await km.setGroup('a', '');
        expect(configManager.getApiKeys()[0].group).toBeUndefined();
    });

    it('setGroup 目标不存在抛错', async () => {
        const { km } = makeKeyManager([]);
        await expect(km.setGroup('missing', 'g')).rejects.toThrow();
    });

    it('removeGroup 等价于 setGroup(name, "")', async () => {
        const { km, configManager } = makeKeyManager([{ name: 'a', key: 'a.b', group: 'g' }]);
        await km.removeGroup('a');
        expect(configManager.getApiKeys()[0].group).toBeUndefined();
    });
});
