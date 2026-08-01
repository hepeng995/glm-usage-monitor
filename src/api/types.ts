/**
 * 智谱API响应类型定义
 */

/** 配额限制项 */
export interface QuotaLimitItem {
    /** 限额类型：TOKENS_LIMIT=Token 配额（5h 滚动窗口或周限额），TIME_LIMIT=MCP 月度配额 */
    type: 'TOKENS_LIMIT' | 'TIME_LIMIT';
    /** 使用百分比 0-100 */
    percentage: number;
    /** 已知值：3=小时, 6=周。其他未知值按默认（5h 窗口）处理 */
    unit?: number;
    number?: number;     // 数量
    currentValue?: number;
    total?: number;
    usage?: number;
    nextResetTime?: number; // Unix时间戳（毫秒）
    usageDetails?: Array<{ modelCode: string; usage: number }>;
    /** 剩余值（仅 TIME_LIMIT/MCP 项由 API 额外返回 = usage - currentValue；T2 探针确认） */
    remaining?: number;
}

/** 单个模型的 24h 使用量条目（ModelUsageResponse 与 UsageData 共用） */
export interface ModelUsageEntry {
    modelCode: string;
    callCount: number;
    tokensUsage: number;
}

/** 配额限制响应 */
export interface QuotaLimitResponse {
    data?: {
        limits?: QuotaLimitItem[];
        level?: string;   // 套餐等级: lite, pro, max 等
    };
}

/** 模型使用量响应 */
export interface ModelUsageResponse {
    data?: {
        totalUsage?: {
            totalModelCallCount?: number;
            totalTokensUsage?: number;
        };
        modelUsageList?: ModelUsageEntry[];
    };
}

/** 工具使用量响应 */
export interface ToolUsageResponse {
    data?: {
        totalUsage?: {
            totalNetworkSearchCount?: number;
            totalWebReadMcpCount?: number;
            /**
             * @deprecated client.ts 当前未读取此字段。
             * 保留以维持 API 响应兼容性，后续如确认无用可移除。
             */
            totalZreadMcpCount?: number;
        };
    };
}

/** 套餐详情（本地知识库维护，详见 plans.ts） */
export interface PlanInfo {
    /** API 返回的 level 字段（小写） */
    level: string;
    /** 展示名 */
    displayName: string;
    /** 月订阅费用（元） */
    priceMonthly: number;
    /** 相对 Lite 的用量倍数 */
    multiplier: number;
    /** MCP（联网搜索/网页读取/开源仓库）每月合计次数上限 */
    mcpMonthlyQuota: number;
    /** 套餐定位描述 */
    description: string;
}

/** 处理后的用量数据 */
export interface UsageData {
    /** 5小时Token配额百分比 */
    tokenPercentage: number;
    /** Token已用量 */
    tokenUsed: number;
    /** Token总限额 */
    tokenTotal: number;
    /** 下次重置时间（Unix毫秒） */
    nextResetTime?: number;
    /** 周限额百分比（新套餐独有） */
    weeklyPercentage?: number;
    /** 周限额下次重置时间（Unix毫秒） */
    weeklyNextResetTime?: number;
    /** MCP月度配额百分比 */
    mcpPercentage?: number;
    /** MCP当前值 */
    mcpCurrentValue?: number;
    /** MCP总量 */
    mcpTotal?: number;
    /**
     * MCP 剩余次数（T2 探针新发现：API 在 TIME_LIMIT 项额外返回 remaining = usage - currentValue）。
     * 仅当 API 返回该字段时填充；老套餐/字段缺失时为 undefined。
     */
    mcpRemaining?: number;
    /** 24h模型调用次数 */
    modelCallCount?: number;
    /** 24h Token使用量 */
    modelTokensUsage?: number;
    /** 各模型使用详情 */
    modelUsageList?: ModelUsageEntry[];
    /** 网络搜索次数 */
    networkSearchCount?: number;
    /** Web读取次数 */
    webReadCount?: number;
    /** 套餐等级（API 原始 level 字符串） */
    planLevel?: string;
    /** 套餐详情（由 plans.ts 知识库匹配填充，未知等级为 undefined） */
    planInfo?: PlanInfo;
    /** 配额接口是否成功获取；false 表示 token/weekly 数据不可靠 */
    quotaAvailable: boolean;
    /** 查询时间 */
    queryTime: string;
    /**
     * T3 扩展：按 quotaType 分组的模型用量明细（T13 模型明细图表用）。
     *
     * key 为 quotaType 标识（如 '5h' / 'weekly'），value 为该配额下的模型用量列表。
     * 仅当 T2 探针确认 API 返回 usageDetails 时由 client.ts 填充；
     * 探针未通过则此字段为 undefined，类型保留以供后续启用。
     */
    usageDetailsMap?: Record<string, Array<{ modelCode: string; usage: number }>>;
}

/** API Key 配置项 */
export interface ApiKeyItem {
    name: string;
    key: string;
    /** 可选分组标签（T14 Key 分组功能用），向后兼容老配置（缺省即无分组） */
    group?: string;
}

/**
 * 历史用量快照（时序存储的最小单元）
 *
 * 由 UsageService（T8）在采样时从 UsageData 抽取百分比 + 总量字段构造，
 * 仅保留绘制趋势/预测所需的核心数值，不存全部 UsageData（控容量）。
 * 存储于 globalStorageUri/history/{key}.jsonl，参见 src/storage/historyStore.ts。
 */
export interface UsageSnapshot {
    /** 采样时间戳（Unix 毫秒） */
    ts: number;
    /** 5 小时滚动窗口配额百分比（0-100） */
    pct5h: number;
    /** 周限额百分比（新套餐独有；老套餐省略） */
    pctWeekly?: number;
    /** MCP 月度配额百分比（无 MCP 数据时省略） */
    pctMcp?: number;
    /** 5 小时窗口 Token 已用量 */
    used5h: number;
    /** 5 小时窗口 Token 总限额 */
    total5h: number;
    // ─── T3 扩展字段（全部可选，老 JSONL 兼容） ───
    /** 24h 模型调用次数（T13 模型明细图表用） */
    callCount?: number;
    /** 24h Token 使用量（T13 模型明细图表用） */
    tokensUsage?: number;
    /** 24h 网络搜索次数（T13 模型明细图表用） */
    searchCount?: number;
    /** 24h Web 读取次数（T13 模型明细图表用） */
    webReadCount?: number;
    /** MCP 月度已用次数（无 MCP 数据时省略） */
    mcpUsed?: number;
    /** MCP 月度总配额（无 MCP 数据时省略） */
    mcpTotal?: number;
    /** 周限额已用量（新套餐独有；老套餐省略） */
    weeklyUsed?: number;
    /** 周限额总配额（新套餐独有；老套餐省略） */
    weeklyTotal?: number;
}
