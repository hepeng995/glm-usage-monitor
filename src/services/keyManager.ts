/**
 * KeyManager —— Key CRUD 服务（从 webview.ts 剥离）
 *
 * 职责：Key 的增删改查 + 激活切换 + 分组管理，统一在此处处理，
 * 消除 webview.ts handleAddKey/handleRemoveKey/handleSetActive 与配置直连的耦合。
 *
 * 设计要点：
 * - 依赖注入：ConfigManager（配置）、HistoryStore（历史）、cacheInvalidator（UsageService 缓存）
 *   通过 KeyManagerDeps 注入，便于测试与 T11 接线。
 * - 安全不变量（v0.5.0 加固）：listKeys 只返回 maskedKey，明文 key 永不离开本类。
 * - 级联清理（Metis 边界）：removeKey/renameKey 必须同步失效缓存 + 删历史，
 *   避免「Key 已删但缓存/历史残留」的不一致。
 * - renameKey MVP 策略：删旧历史（简单），不迁移历史数据——文档需说明「重命名后历史不迁移」。
 *
 * 后续 T11 将 webview.ts 的 handle* 方法替换为对 KeyManager 的调用。
 */

import type { ConfigManager } from '../config/configManager';

/**
 * KeyManager 依赖。
 * - historyStore: 仅用 deleteKey（级联清理），类型窄化为最小接口便于测试 mock。
 * - cacheInvalidator: UsageService.invalidate 的引用；传 key 清单 Key，不传清全部。
 */
export interface KeyManagerDeps {
    configManager: ConfigManager;
    historyStore: { deleteKey(key: string): Promise<void> };
    cacheInvalidator: (key?: string) => void;
}

/** 添加 Key 的校验结果 */
export interface AddKeyResult {
    ok: boolean;
    error?: string;
}

/** 列表项：仅暴露安全字段（无明文 key） */
export interface KeyListItem {
    name: string;
    maskedKey: string;
    isActive: boolean;
    /** 可选分组标签（T14）；老配置缺省为 undefined */
    group?: string;
}

export class KeyManager {
    private readonly deps: KeyManagerDeps;

    constructor(deps: KeyManagerDeps) {
        this.deps = deps;
    }

    /**
     * 添加 Key：
     * 1. name 非空、不重复
     * 2. key 格式校验：id.secret（含且仅含一个 '.'，两段均非空）
     * 3. 首个 Key 自动设为激活（与 webview.ts:97-99 行为一致）
     */
    async addKey(name: string, key: string, monthlyPrice?: number): Promise<AddKeyResult> {
        // 1. 非空校验
        if (!name || !key) {
            return { ok: false, error: '名称和Key不能为空' };
        }
        // 2. name 唯一校验
        const keys = this.deps.configManager.getApiKeys();
        if (keys.some(k => k.name === name)) {
            return { ok: false, error: `"${name}" 已存在` };
        }
        // 3. key 格式校验：id.secret
        const parts = key.split('.');
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
            return { ok: false, error: 'Key 格式错误，应为 id.secret' };
        }
        if (monthlyPrice !== undefined && (!Number.isFinite(monthlyPrice) || monthlyPrice < 0)) {
            return { ok: false, error: '月费必须是非负数' };
        }
        // 4. 写入配置
        await this.deps.configManager.setApiKeys([...keys, { name, key, monthlyPrice }]);
        // 5. 首个 Key 自动激活
        if (keys.length === 0) {
            await this.deps.configManager.setActiveKeyName(name);
        }
        return { ok: true };
    }

    /**
     * 删除 Key：从配置删除 + 级联清理（缓存 + 历史）。
     * 若删除的是激活 Key，自动切到剩余的第一个（无剩余则置空）。
     */
    async removeKey(name: string): Promise<void> {
        const keys = this.deps.configManager.getApiKeys();
        const remaining = keys.filter(k => k.name !== name);
        await this.deps.configManager.setApiKeys(remaining);
        // 激活 Key 被删时回退到第一个
        const activeName = this.deps.configManager.getActiveKeyName();
        if (activeName === name) {
            await this.deps.configManager.setActiveKeyName(remaining[0]?.name || '');
        }
        // 级联清理：缓存 + 历史
        this.deps.cacheInvalidator(name);
        await this.deps.historyStore.deleteKey(name);
    }

    /**
     * 设置激活 Key。
     * 不校验存在性（调用方保证）；非法 name 由上层 UI 列表约束。
     */
    async setActive(name: string): Promise<void> {
        await this.deps.configManager.setActiveKeyName(name);
    }

    /** 更新本地月费覆盖值；undefined 表示恢复套餐知识库默认价。 */
    async setMonthlyPrice(name: string, monthlyPrice?: number): Promise<AddKeyResult> {
        if (monthlyPrice !== undefined && (!Number.isFinite(monthlyPrice) || monthlyPrice < 0)) {
            return { ok: false, error: '月费必须是非负数' };
        }
        const keys = this.deps.configManager.getApiKeys();
        if (!keys.some(key => key.name === name)) return { ok: false, error: `未找到 Key "${name}"` };
        await this.deps.configManager.setApiKeys(keys.map(key => key.name === name ? { ...key, monthlyPrice } : key));
        return { ok: true };
    }

    /**
     * 重命名 Key：MVP = 删旧历史（不迁移）。
     *
     * 策略说明：历史文件按 Key 名分文件（historyStore.ts:122），
     * 迁移需 read 旧 + write 新 + delete 旧，三步原子性难保证且增加复杂度。
     * MVP 选择直接删旧历史，文档需说明「重命名后历史不迁移」。
     *
     * 步骤：
     * 1. 校验 newName 不重复（且与 oldName 不同）
     * 2. 更新配置（改 name 字段，保留 key 与 group）
     * 3. 同步激活名（若旧名是激活的）
     * 4. 删旧历史 + 失效旧缓存
     */
    async renameKey(oldName: string, newName: string): Promise<void> {
        if (oldName === newName) {
            return;
        }
        const keys = this.deps.configManager.getApiKeys();
        if (keys.some(k => k.name === newName)) {
            throw new Error(`"${newName}" 已存在`);
        }
        const target = keys.find(k => k.name === oldName);
        if (!target) {
            throw new Error(`未找到 Key "${oldName}"`);
        }
        // 更新配置：保留 key 与 group，仅改 name
        const updated = keys.map(k => (k.name === oldName ? { ...k, name: newName } : k));
        await this.deps.configManager.setApiKeys(updated);
        // 同步激活名
        const activeName = this.deps.configManager.getActiveKeyName();
        if (activeName === oldName) {
            await this.deps.configManager.setActiveKeyName(newName);
        }
        // 级联清理旧名：删历史 + 失效缓存（不迁移）
        await this.deps.historyStore.deleteKey(oldName);
        this.deps.cacheInvalidator(oldName);
    }

    /**
     * 列出全部 Key（含 maskedKey，不含明文 key）。
     * 安全不变量：明文 key 永不出本方法。
     */
    listKeys(activeName: string): KeyListItem[] {
        const keys = this.deps.configManager.getApiKeys();
        return keys.map(k => ({
            name: k.name,
            maskedKey: this.maskKey(k.key),
            isActive: k.name === activeName,
            group: k.group
        }));
    }

    /**
     * 脱敏 API Key：前4...后4（迁移自 webview.ts:183-187）。
     * 格式非 id.secret（无 '.' 或段数为非 2）时返回 '********'。
     */
    maskKey(key: string): string {
        const parts = key.split('.');
        if (parts.length !== 2) {
            return '********';
        }
        return `${parts[0].slice(0, 4)}...${parts[1].slice(-4)}`;
    }

    /**
     * 设置分组标签（T14 用）。
     * 空字符串等价于移除分组（写入 undefined，避免配置残留空串）。
     */
    async setGroup(name: string, group: string): Promise<void> {
        const keys = this.deps.configManager.getApiKeys();
        const target = keys.find(k => k.name === name);
        if (!target) {
            throw new Error(`未找到 Key "${name}"`);
        }
        const updated = keys.map(k =>
            k.name === name ? { ...k, group: group || undefined } : k
        );
        await this.deps.configManager.setApiKeys(updated);
    }

    /** 移除分组标签（等价于 setGroup(name, '')） */
    async removeGroup(name: string): Promise<void> {
        await this.setGroup(name, '');
    }
}
