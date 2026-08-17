/**
 * 用量服务层（架构决策固化）
 *
 * 职责：统一数据获取 + 30s 缓存 + 历史采样写入。
 * 处于 client.ts（HTTP）与 extension.ts/webview.ts（UI）之间，是用量数据的唯一中转。
 *
 * 决策1 - 缓存键用 Key name 而非明文 apiKey：
 *   安全不变量（见 issues.md 第1条）：apiKey 永不进入持久化结构。
 *   缓存虽是内存 Map，仍遵循此约定——cache key = name，
 *   与 webview 现有 queryCache（webview.ts:139 `this.queryCache.set(name, ...)`）一致。
 *
 * 决策2 - 混合采样策略（采纳 T1/Metis，见 decisions.md 第9-14行）：
 *   - source='refresh' 且 key === 激活 Key → 写入历史（复用定时刷新，不额外发请求）
 *   - source='query'（用户 Webview 主动查询） → 写入历史
 *   - 其他（非激活 Key 的 refresh） → 不写入（避免无谓 IO）
 *   不在 refresh 时轮询所有 Key（会触发智谱 429 限流）。
 *
 * 决策3 - fetchAndRecord 吞错返回 null：
 *   单 Key 失败不向上抛，调用方只处理 null（与 client.ts handleEndpointError 吞错语义一致）。
 *   fetchMulti 另用 Promise.allSettled 做防御性兜底（防未来 fetchAndRecord 改为抛错的回归）。
 *
 * 决策4 - 依赖注入（UsageServiceDeps）：
 *   fetcher / historyStore / getActiveKeyName 均以接口注入，便于单测 mock 且解耦 vscode 运行时。
 */

import type { UsageData, UsageSnapshot } from '../api/types';
import { CACHE_TTL_MS } from '../shared/constants';

/**
 * 用量数据获取器签名（对应 client.ts 的 fetchUsageData）。
 * 实现可在失败时抛 UsageApiError；UsageService 内部 try-catch 兜底返回 null。
 */
export type Fetcher = (apiKey: string) => Promise<UsageData>;

/**
 * HistoryStore 的最小依赖子集（结构化类型，便于注入 mock）。
 * 仅需 append 能力；读/裁剪/枚举由调用方直接持有 HistoryStore 实例。
 */
export interface HistorySink {
    append(key: string, snapshot: UsageSnapshot): Promise<void>;
}

/** UsageService 构造依赖（全注入，便于测试） */
export interface UsageServiceDeps {
    /** API 数据获取器（client.ts fetchUsageData） */
    fetcher: Fetcher;
    /** 历史写入器（HistoryStore 实例） */
    historyStore: HistorySink;
    /** 返回当前激活 Key name 的函数（ConfigManager.getActiveKeyName） */
    getActiveKeyName: () => string;
}

/** 缓存条目 */
interface CacheEntry {
    data: UsageData;
    /** 写入时间戳（毫秒） */
    ts: number;
}

/** 触发采样的来源 */
export type FetchSource = 'refresh' | 'query';

/**
 * 用量服务：统一数据获取 + 缓存 + 历史采样。
 *
 * 不持有 vscode 依赖（通过 deps 注入），可在 node REPL/单测中直接构造。
 * 实例化由 extension.ts 在 T11 接线时完成（本任务不接线）。
 */
export class UsageService {
    /** 缓存键 = Key name（永不存明文 apiKey） */
    private readonly cache = new Map<string, CacheEntry>();
    private readonly deps: UsageServiceDeps;

    constructor(deps: UsageServiceDeps) {
        this.deps = deps;
    }

    /**
     * 获取用量数据并按采样策略写入历史。
     *
     * 流程：
     *   1. 命中未过期缓存 → 直接返回（不发请求、不写历史）
     *   2. 调 fetcher(apiKey) 拉取最新数据
     *   3. 成功后按混合策略决定是否写入历史
     *   4. 更新缓存（键 = name）
     *   5. 返回数据；fetcher 抛错时吞掉并返回 null（单 Key 失败不阻断整体）
     *
     * @param key     Key 标识（name，用作缓存键与历史写入键）
     * @param apiKey  明文 API Key（仅用于调 fetcher，永不存入缓存/历史）
     * @param source  触发来源：'refresh'（定时刷新）或 'query'（用户主动查询）
     */
    async fetchAndRecord(
        key: string,
        apiKey: string,
        source: FetchSource
    ): Promise<UsageData | null> {
        // 1. 命中未过期缓存直接返回（与 webview queryCache 语义一致）
        const cached = this.getCached(key);
        if (cached) {
            return cached;
        }

        // 2. 拉取最新数据（吞错返回 null）
        let data: UsageData;
        try {
            data = await this.deps.fetcher(apiKey);
        } catch (err) {
            console.warn(
                `[UsageService] fetch 失败 key=${key}:`,
                err instanceof Error ? err.message : err
            );
            return null;
        }

        // 3. 写入历史（混合采样策略）
        if (this.shouldSample(key, source)) {
            // historyStore.append 内部已 try-catch 吞错（historyStore.ts:119-128），仍 await 保证串行顺序
            await this.deps.historyStore.append(key, this.toSnapshot(data));
        }

        // 4. 更新缓存（键 = name，data 不含明文 apiKey）
        this.cache.set(key, { data, ts: Date.now() });

        // 5. 返回
        return data;
    }

    /**
     * 获取缓存数据（不触发请求）。
     * @param key    Key 标识（name）
     * @param maxAge 缓存有效期（毫秒），默认 30s（CACHE_TTL_MS）
     * @returns 命中且未过期返回数据，否则 null
     */
    getCached(key: string, maxAge: number = CACHE_TTL_MS): UsageData | null {
        const entry = this.cache.get(key);
        if (!entry) {
            return null;
        }
        if (Date.now() - entry.ts > maxAge) {
            // 过期：惰性清除
            this.cache.delete(key);
            return null;
        }
        return entry.data;
    }

    /**
     * 清除缓存。
     * - 传 key：清除单个（Key 删除/重命名时）
     * - 不传：清除全部（配置大变更/重置时）
     */
    invalidate(key?: string): void {
        if (key === undefined) {
            this.cache.clear();
        } else {
            this.cache.delete(key);
        }
    }

    /**
     * 并发查询多 Key（供 T16 多 Key 汇总）。
     *
     * 用 Promise.allSettled：单个 Key 的 fetchAndRecord 即使意外 reject 也不影响其他，
     * rejected 对应在结果 Map 中记为 null。
     * 每个查询以 source='query' 触发（用户主动查询语义，写入历史）。
     *
     * @param keys 待查 Key 列表（name + 明文 apiKey）
     * @returns Map<name, UsageData | null>，顺序与入参一致
     */
    async fetchMulti(
        keys: Array<{ name: string; apiKey: string }>,
        concurrency = 3
    ): Promise<Map<string, UsageData | null>> {
        const map = new Map<string, UsageData | null>();
        const limit = Math.max(1, Math.min(3, Math.floor(concurrency) || 3));
        let cursor = 0;
        const worker = async (): Promise<void> => {
            while (cursor < keys.length) {
                const index = cursor++;
                const { name, apiKey } = keys[index];
                try {
                    map.set(name, await this.fetchAndRecord(name, apiKey, 'query'));
                } catch {
                    // 防御性兜底：未来 fetchAndRecord 若改为抛错，也不影响其他账户。
                    map.set(name, null);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, worker));
        // Map 顺序与输入顺序一致，便于调用方做稳定的二次排序。
        const ordered = new Map<string, UsageData | null>();
        for (const { name } of keys) {
            ordered.set(name, map.get(name) ?? null);
        }
        return ordered;
    }

    /**
     * 采样判定（混合策略）。
     * - 'query' → 始终采样
     * - 'refresh' → 仅当 key === 激活 Key 时采样
     */
    private shouldSample(key: string, source: FetchSource): boolean {
        if (source === 'query') {
            return true;
        }
        return key === this.deps.getActiveKeyName();
    }

    /**
     * 从 UsageData 构造 UsageSnapshot（抽取百分比 + 总量核心字段）。
     *
     * 所有可选字段（pctWeekly/pctMcp/callCount/tokensUsage/searchCount/webReadCount/mcpUsed/mcpTotal）
     * 在源数据缺失时省略，保持快照精简（与 UsageSnapshot 注释"老套餐省略 pctWeekly"一致）。
     *
     * 2026-08 积分制调整：used5h/total5h 改为条件写入——API 对 TOKENS_LIMIT 仅返回
     * 百分比，绝对值由套餐知识库推导（未知套餐为 undefined），不再以 40M 兜底编造。
     * 周限额同理：weeklyUsed/weeklyTotal 在套餐额度已知时写入。
     */
    private toSnapshot(data: UsageData): UsageSnapshot {
        const snapshot: UsageSnapshot = {
            ts: Date.now(),
            pct5h: data.tokenPercentage
        };
        if (data.tokenUsed !== undefined) {
            snapshot.used5h = data.tokenUsed;
        }
        if (data.tokenTotal !== undefined) {
            snapshot.total5h = data.tokenTotal;
        }
        if (data.weeklyPercentage !== undefined) {
            snapshot.pctWeekly = data.weeklyPercentage;
        }
        if (data.weeklyUsed !== undefined) {
            snapshot.weeklyUsed = data.weeklyUsed;
        }
        if (data.weeklyTotal !== undefined) {
            snapshot.weeklyTotal = data.weeklyTotal;
        }
        if (data.mcpPercentage !== undefined) {
            snapshot.pctMcp = data.mcpPercentage;
        }
        // T6 扩展：24h 模型/工具用量 + MCP 月度配额（仅当有值时写入，保持老 JSONL 兼容）
        if (data.modelCallCount !== undefined) {
            snapshot.callCount = data.modelCallCount;
        }
        if (data.modelTokensUsage !== undefined) {
            snapshot.tokensUsage = data.modelTokensUsage;
        }
        if (data.networkSearchCount !== undefined) {
            snapshot.searchCount = data.networkSearchCount;
        }
        if (data.webReadCount !== undefined) {
            snapshot.webReadCount = data.webReadCount;
        }
        if (data.mcpCurrentValue !== undefined) {
            snapshot.mcpUsed = data.mcpCurrentValue;
        }
        if (data.mcpTotal !== undefined) {
            snapshot.mcpTotal = data.mcpTotal;
        }
        return snapshot;
    }
}
