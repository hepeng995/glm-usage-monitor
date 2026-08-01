/**
 * 智谱API客户端
 * 
 * 调用智谱监控API获取用量数据
 * 端点基于 https://open.bigmodel.cn
 * 认证方式：Authorization头直接传API Key（无Bearer前缀）
 * 
 * 支持新老套餐:
 *   - 老套餐: 1个 TOKENS_LIMIT (unit=3, 5小时)
 *   - 新套餐(Coding Plan): 2个 TOKENS_LIMIT (unit=3 五小时 + unit=6 周限额)
 */

import * as https from 'https';
import type {
    QuotaLimitResponse,
    ModelUsageResponse,
    ToolUsageResponse,
    UsageData
} from './types';
import { getPlanInfo } from './plans';

const BASE_URL = 'https://open.bigmodel.cn';
const ENDPOINTS = {
    quotaLimit: '/api/monitor/usage/quota/limit',
    modelUsage: '/api/monitor/usage/model-usage',
    toolUsage: '/api/monitor/usage/tool-usage'
};
const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_TOKEN_LIMIT = 40_000_000;

/** 响应体大小上限：1MB（防恶意/异常大响应耗尽内存） */
const MAX_RESPONSE_BYTES = 1_048_576;
/** 429 重试默认退避（Retry-After 头缺失时使用） */
const RATE_LIMIT_BACKOFF_MS = 2000;

/**
 * 智谱 API 错误分类。供调用方（如 UsageService）按类别做差异化处理：
 * - network: DNS/连接/超时（ENOTFOUND/ECONNRESET/ETIMEDOUT 等）
 * - auth: 401（API Key 失效）
 * - rateLimit: 429（限流，已自动重试 1 次）
 * - server: 5xx 或其他非 200
 * - unknown: 未分类（如 JSON 解析失败）
 */
export type UsageApiErrorKind = 'network' | 'auth' | 'rateLimit' | 'server' | 'unknown';

export class UsageApiError extends Error {
    readonly kind: UsageApiErrorKind;
    readonly statusCode?: number;
    constructor(kind: UsageApiErrorKind, message: string, statusCode?: number) {
        super(message);
        this.name = 'UsageApiError';
        this.kind = kind;
        this.statusCode = statusCode;
    }
}

/** 将底层 Node.js 网络错误码映射为 UsageApiErrorKind */
function classifyNetworkError(code: string | undefined): UsageApiErrorKind {
    switch (code) {
        case 'ENOTFOUND':
        case 'ECONNRESET':
        case 'ECONNREFUSED':
        case 'ETIMEDOUT':
        case 'EAI_AGAIN':
        case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
            return 'network';
        default:
            return 'network'; // req.on('error') 触发的均可视为网络层
    }
}

/**
 * 发送GET请求
 *
 * 健壮性：
 *   - GET 请求无 body，故不带 Content-Type 头
 *   - 429（限流）：读 Retry-After 头优先，否则默认 2s 退避，重试 1 次（retryCount 防无限递归）
 *   - 其他非 200：按状态码分类（401→auth, 5xx→server）直接 reject，不重试
 *   - 响应体累积上限 1MB，超限 destroy 并 reject
 *   - 网络/超时错误：包装为 UsageApiError('network')
 *
 * @param retryCount 内部用：当前已重试次数（最多 1）
 */
function httpGet<T>(path: string, apiKey: string, retryCount = 0): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const url = new URL(BASE_URL + path);
        let settled = false;
        let dataBytes = 0;

        const settle = (fn: () => void) => {
            if (!settled) { settled = true; fn(); }
        };

        const options: https.RequestOptions = {
            hostname: url.hostname,
            port: 443,
            path: url.pathname + url.search,
            method: 'GET',
            headers: {
                'Authorization': apiKey,  // 无 Bearer 前缀
                'Accept-Language': 'zh-CN,zh'
                // 不设 Content-Type：GET 无 body
            }
        };

        const req = https.request(options, (res) => {
            const chunks: Buffer[] = [];

            res.on('data', (chunk: Buffer) => {
                dataBytes += chunk.length;
                if (dataBytes > MAX_RESPONSE_BYTES) {
                    // 响应体超限，立即中断连接避免继续吃内存
                    req.destroy();
                    settle(() => reject(new UsageApiError(
                        'server',
                        `响应体超过 ${MAX_RESPONSE_BYTES} 字节上限（已收 ${dataBytes} 字节）`,
                        res.statusCode
                    )));
                    return;
                }
                chunks.push(chunk);
            });

            res.on('end', () => {
                if (settled) { return; } // 已被 size-limit 中断
                const statusCode = res.statusCode ?? 0;
                const body = Buffer.concat(chunks).toString('utf8');

                // 429：限流重试 1 次
                if (statusCode === 429 && retryCount < 1) {
                    const retryAfterHeader = res.headers['retry-after'];
                    let delayMs = RATE_LIMIT_BACKOFF_MS;
                    if (typeof retryAfterHeader === 'string') {
                        const parsed = parseInt(retryAfterHeader, 10);
                        if (!Number.isNaN(parsed) && parsed > 0) {
                            // Retry-After 既可能是秒数也可能是 HTTP-date，这里只取数字秒
                            delayMs = parsed * 1000;
                        }
                    }
                    setTimeout(() => {
                        httpGet<T>(path, apiKey, retryCount + 1).then(resolve, reject);
                    }, delayMs);
                    return;
                }

                // 非 200：按类别 reject
                if (statusCode !== 200) {
                    let kind: UsageApiErrorKind;
                    if (statusCode === 401) {
                        kind = 'auth';
                    } else if (statusCode === 429) {
                        kind = 'rateLimit'; // 已重试仍 429
                    } else if (statusCode >= 500) {
                        kind = 'server';
                    } else {
                        kind = 'server';
                    }
                    settle(() => reject(new UsageApiError(
                        kind,
                        `API请求失败 (${statusCode}): ${body.substring(0, 200)}`,
                        statusCode
                    )));
                    return;
                }

                // 200：解析 JSON
                try {
                    settle(() => resolve(JSON.parse(body) as T));
                } catch {
                    settle(() => reject(new UsageApiError(
                        'unknown',
                        `JSON解析失败: ${body.substring(0, 200)}`,
                        statusCode
                    )));
                }
            });
        });

        req.setTimeout(REQUEST_TIMEOUT_MS);
        req.on('timeout', () => {
            req.destroy();
            settle(() => reject(new UsageApiError('network', `请求超时 (${REQUEST_TIMEOUT_MS}ms)`)));
        });
        req.on('error', (err: NodeJS.ErrnoException) => {
            const kind = classifyNetworkError(err.code);
            settle(() => reject(new UsageApiError(kind, `网络错误: ${err.message}${err.code ? ` [${err.code}]` : ''}`)));
        });
        req.end();
    });
}

/**
 * 获取24小时时间窗口查询参数
 *
 * 窗口语义（有意为之，勿改）：
 *   - startTime = 昨日同一整点（startTime 已对齐到 HH:00:00）
 *   - endTime   = 今日 HH:59:59（minutes/seconds 设为 59/59）
 *   - 实际跨度最多 24h59m（而非精确的 24h），用以覆盖"昨日此刻到当下"的完整窗口
 *   - 后端按整点桶统计，把 endTime 推到本小时末可避免漏算当前小时的累计
 */
function getTimeWindowParams(): string {
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);

    // 格式: yyyy-MM-dd HH:00:00
    const fmt = (d: Date) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const h = String(d.getHours()).padStart(2, '0');
        return `${y}-${m}-${day} ${h}:00:00`;
    };

    const endDate = new Date(now);
    endDate.setMinutes(59, 59, 0);

    return `startTime=${encodeURIComponent(fmt(yesterday))}&endTime=${encodeURIComponent(fmt(endDate))}`;
}

/**
 * 查询所有用量数据
 */
export async function fetchUsageData(apiKey: string): Promise<UsageData> {
    const timeParams = getTimeWindowParams();

    // 并行查询三个端点
    // 单端点失败不再静默吞没：记录分类日志，仍返回 null 以保持 Promise.all 解构语义
    const capturedErrors: UsageApiError[] = [];
    const handleEndpointError = (endpoint: string) => (err: unknown) => {
        if (err instanceof UsageApiError) {
            capturedErrors.push(err);
            console.warn(`[client] 端点 ${endpoint} 失败 kind=${err.kind}${err.statusCode ? ` status=${err.statusCode}` : ''}: ${err.message}`);
        } else {
            const wrapped = new UsageApiError('unknown', err instanceof Error ? err.message : String(err));
            capturedErrors.push(wrapped);
            console.warn(`[client] 端点 ${endpoint} 异常:`, wrapped.message);
        }
        return null;
    };

    const [quotaRes, modelRes, toolRes] = await Promise.all([
        httpGet<QuotaLimitResponse>(ENDPOINTS.quotaLimit, apiKey).catch(handleEndpointError('quotaLimit')),
        httpGet<ModelUsageResponse>(
            `${ENDPOINTS.modelUsage}?${timeParams}`, apiKey
        ).catch(handleEndpointError('modelUsage')),
        httpGet<ToolUsageResponse>(
            `${ENDPOINTS.toolUsage}?${timeParams}`, apiKey
        ).catch(handleEndpointError('toolUsage'))
    ]);

    // 解析配额数据
    let tokenPercentage = 0;
    let tokenTotal = DEFAULT_TOKEN_LIMIT;
    let tokenUsed = 0;
    let nextResetTime: number | undefined;
    let weeklyPercentage: number | undefined;
    let weeklyNextResetTime: number | undefined;
    let mcpPercentage: number | undefined;
    let mcpCurrentValue: number | undefined;
    let mcpTotal: number | undefined;
    /** T2 探针新发现：MCP 剩余次数（API 在 TIME_LIMIT 项额外返回 = usage - currentValue） */
    let mcpRemaining: number | undefined;
    /** T2 探针证实：usageDetails 仅 MCP 项返回（3 类固定：search-prime/web-reader/zread） */
    let usageDetailsMap: Record<string, Array<{ modelCode: string; usage: number }>> | undefined;
    let planLevel: string | undefined;
    let quotaAvailable = false;

    if (quotaRes?.data) {
        quotaAvailable = true;
        planLevel = quotaRes.data.level;
        const limits = quotaRes.data.limits || [];

        for (const limit of limits) {
            if (limit.type === 'TOKENS_LIMIT') {
                if (limit.unit === 6) {
                    // 周限额（新套餐 Coding Plan 独有，unit=6 代表"周"）
                    weeklyPercentage = limit.percentage || 0;
                    weeklyNextResetTime = limit.nextResetTime;
                } else {
                    // 5小时滚动窗口（unit=3 代表"小时"，兼容无 unit 的老格式）
                    tokenPercentage = limit.percentage || 0;
                    // 优先使用 API 直接返回的 total/usage,缺失时兜底,避免百分比反推丢精度
                    tokenTotal = limit.total ?? DEFAULT_TOKEN_LIMIT;
                    tokenUsed = limit.usage ?? Math.round(tokenTotal * tokenPercentage / 100);
                    nextResetTime = limit.nextResetTime;
                }
            } else if (limit.type === 'TIME_LIMIT') {
                mcpPercentage = limit.percentage || 0;
                mcpCurrentValue = limit.currentValue;
                // T2 探针已证实：API 在 TIME_LIMIT 语境下 usage=总量（与 TOKENS_LIMIT 语境下 usage=已用语义不同）。
                // 原 TODO(api-verify) 注释已消除，mcpTotal = limit.usage 确认正确。
                mcpTotal = limit.usage;
                // T2 新发现：remaining = usage - currentValue（MCP 项额外返回，供 UI 显示「剩余 N 次」）
                mcpRemaining = limit.remaining;
                // T2 探针证实：usageDetails 仅 MCP 项返回，3 类固定（search-prime/web-reader/zread）。
                // TOKENS_LIMIT 项（5h/周）不返回 usageDetails；5h 模型明细走 modelUsageList（已有逻辑）。
                if (limit.usageDetails && limit.usageDetails.length > 0) {
                    usageDetailsMap = { mcp: limit.usageDetails };
                }
            }
        }
    }

    // 如果所有请求都失败了，抛出错误
    if (!quotaRes && !modelRes && !toolRes) {
        // 若三个错误同类型，沿用该类型；否则标 unknown
        const kinds = new Set(capturedErrors.map(e => e.kind));
        const aggregatedKind: UsageApiErrorKind = (kinds.size === 1 ? [...kinds][0] : 'unknown');
        const detail = capturedErrors.length > 0
            ? capturedErrors.map(e => `[${e.kind}] ${e.message}`).join(' | ')
            : '无详细错误信息';
        throw new UsageApiError(aggregatedKind, `无法连接到智谱API，请检查网络和API Key。详情: ${detail}`);
    }

    return {
        tokenPercentage,
        tokenUsed,
        tokenTotal,
        nextResetTime,
        weeklyPercentage,
        weeklyNextResetTime,
        mcpPercentage,
        mcpCurrentValue,
        mcpTotal,
        mcpRemaining,
        modelCallCount: modelRes?.data?.totalUsage?.totalModelCallCount,
        modelTokensUsage: modelRes?.data?.totalUsage?.totalTokensUsage,
        modelUsageList: modelRes?.data?.modelUsageList,
        networkSearchCount: toolRes?.data?.totalUsage?.totalNetworkSearchCount,
        webReadCount: toolRes?.data?.totalUsage?.totalWebReadMcpCount,
        planLevel,
        planInfo: getPlanInfo(planLevel),
        quotaAvailable,
        queryTime: new Date().toLocaleString('zh-CN'),
        usageDetailsMap,
    };
}
