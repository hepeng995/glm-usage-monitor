/**
 * 智谱API响应类型定义
 */

/** 配额限制项 */
export interface QuotaLimitItem {
    type: string;        // 'TOKENS_LIMIT' | 'TIME_LIMIT'
    percentage: number;  // 使用百分比 0-100
    unit?: number;       // 时间单位（小时）
    number?: number;     // 数量
    currentValue?: number;
    total?: number;
    usage?: number;
    nextResetTime?: number; // Unix时间戳（毫秒）
    usageDetails?: Array<{ modelCode: string; usage: number }>;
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
        modelUsageList?: Array<{
            modelCode: string;
            callCount: number;
            tokensUsage: number;
        }>;
    };
}

/** 工具使用量响应 */
export interface ToolUsageResponse {
    data?: {
        totalUsage?: {
            totalNetworkSearchCount?: number;
            totalWebReadMcpCount?: number;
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
    /** 24h模型调用次数 */
    modelCallCount?: number;
    /** 24h Token使用量 */
    modelTokensUsage?: number;
    /** 各模型使用详情 */
    modelUsageList?: Array<{
        modelCode: string;
        callCount: number;
        tokensUsage: number;
    }>;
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
}

/** API Key 配置项 */
export interface ApiKeyItem {
    name: string;
    key: string;
}
