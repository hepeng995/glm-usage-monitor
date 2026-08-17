/**
 * 智谱API客户端
 *
 * 调用智谱监控API获取用量数据
 * 端点基于 https://open.bigmodel.cn
 * 认证方式：Authorization头直接传API Key（无Bearer前缀）
 *
 * 2026-08 线上核实（用真实 Key 探测三端点）：
 *   - 套餐已改「积分制」：TOKENS_LIMIT 的 percentage 按积分计算；
 *   - TOKENS_LIMIT（5h unit=3 / 周 unit=6）**只返回 percentage + nextResetTime**，
 *     不再返回 usage/currentValue 等绝对值 → 绝对额度由 plans.ts 套餐知识库
 *     （官方文档数字）推导，未知套餐则留 undefined，绝不编造；
 *   - TIME_LIMIT（MCP 月度次数）仍返回 usage=总量 / currentValue=已用 / remaining；
 *   - model-usage 端点改版：modelUsageList 消失，改为 modelDataList
 *     （modelName + 按小时桶 tokensUsage 数组），24h 精确值需对小时桶求和。
 */

import * as https from 'https';
import type {
    QuotaLimitResponse,
    ModelUsageResponse,
    ModelUsageEntry,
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

/** percentage 归一：夹到 0-100（API 偶发返回小数/越界值时保底） */
function clampPct(raw: number | undefined): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) { return 0; }
    return Math.min(100, Math.max(0, raw));
}

/**
 * 推导 TOKENS_LIMIT 项的已用/总量（积分口径）。
 *
 * 优先级（2026-08 线上核实）：
 *   1. API 绝对值兜底：老格式曾返回 usage=总量 / currentValue=已用
 *      （与 TIME_LIMIT 语义一致；社区样本 cross-check: percentage≈usage/currentValue×100）
 *   2. 套餐知识库（plans.ts 官方文档积分额度）：total=额度，used=额度×pct/100
 *   3. 都没有 → undefined（UI 只显示百分比，不编造绝对值）
 */
function deriveAbsolutes(
    item: { usage?: number; currentValue?: number },
    pct: number,
    planCredits: number | undefined
): { total?: number; used?: number } {
    const apiTotal = typeof item.usage === 'number' && item.usage > 0 ? item.usage : undefined;
    if (apiTotal !== undefined) {
        const used = typeof item.currentValue === 'number'
            ? item.currentValue
            : Math.round(apiTotal * pct / 100);
        return { total: apiTotal, used };
    }
    if (planCredits !== undefined && planCredits > 0) {
        return { total: planCredits, used: Math.round(planCredits * pct / 100) };
    }
    return {};
}

/** parseQuotaData 的返回子集（与 UsageData 同名字段） */
type QuotaParsed = Pick<
    UsageData,
    | 'quotaAvailable' | 'planLevel'
    | 'tokenPercentage' | 'tokenUsed' | 'tokenTotal' | 'nextResetTime'
    | 'weeklyPercentage' | 'weeklyUsed' | 'weeklyTotal' | 'weeklyNextResetTime'
    | 'mcpPercentage' | 'mcpCurrentValue' | 'mcpTotal' | 'mcpRemaining' | 'usageDetailsMap'
>;

/**
 * 解析 quota/limit 端点响应（纯函数，供单测直接覆盖）。
 *
 * 2026-08 线上核实：TOKENS_LIMIT（5h unit=3 / 周 unit=6）仅返回 percentage +
 * nextResetTime，绝对积分额度由套餐知识库推导；TIME_LIMIT（MCP）返回
 * usage=总量 / currentValue=已用 / remaining=剩余次数 / usageDetails 三工具明细。
 */
export function parseQuotaData(quotaRes: QuotaLimitResponse | null): QuotaParsed {
    if (!quotaRes?.data) {
        return {
            quotaAvailable: false, planLevel: undefined,
            tokenPercentage: 0, tokenUsed: undefined, tokenTotal: undefined, nextResetTime: undefined,
            weeklyPercentage: undefined, weeklyUsed: undefined, weeklyTotal: undefined, weeklyNextResetTime: undefined,
            mcpPercentage: undefined, mcpCurrentValue: undefined, mcpTotal: undefined, mcpRemaining: undefined,
            usageDetailsMap: undefined
        };
    }
    const planLevel = quotaRes.data.level;
    const planInfo = getPlanInfo(planLevel);
    let tokenPercentage = 0;
    let tokenUsed: number | undefined;
    let tokenTotal: number | undefined;
    let nextResetTime: number | undefined;
    let weeklyPercentage: number | undefined;
    let weeklyUsed: number | undefined;
    let weeklyTotal: number | undefined;
    let weeklyNextResetTime: number | undefined;
    let mcpPercentage: number | undefined;
    let mcpCurrentValue: number | undefined;
    let mcpTotal: number | undefined;
    let mcpRemaining: number | undefined;
    let usageDetailsMap: Record<string, Array<{ modelCode: string; usage: number }>> | undefined;

    for (const limit of quotaRes.data.limits || []) {
        if (limit.type === 'TOKENS_LIMIT') {
            if (limit.unit === 6) {
                // 周限额（新套餐 Coding Plan 独有，unit=6 代表"周"）
                const pct = clampPct(limit.percentage);
                weeklyPercentage = pct;
                weeklyNextResetTime = limit.nextResetTime;
                const { total, used } = deriveAbsolutes(limit, pct, planInfo?.creditsPerWeek);
                weeklyTotal = total;
                weeklyUsed = used;
            } else {
                // 5小时滚动窗口（unit=3 代表"小时"，兼容无 unit 的老格式）
                const pct = clampPct(limit.percentage);
                tokenPercentage = pct;
                nextResetTime = limit.nextResetTime;
                const { total, used } = deriveAbsolutes(limit, pct, planInfo?.creditsPer5h);
                tokenTotal = total;
                tokenUsed = used;
            }
        } else if (limit.type === 'TIME_LIMIT') {
            mcpPercentage = clampPct(limit.percentage);
            mcpCurrentValue = limit.currentValue;
            // API 在 TIME_LIMIT 语境下 usage=总量（线上核实）。
            mcpTotal = limit.usage;
            // MCP 项额外返回 remaining = usage - currentValue（供 UI 显示「剩余 N 次」）
            mcpRemaining = limit.remaining;
            // usageDetails 仅 MCP 项返回，3 类固定（search-prime/web-reader/zread）。
            if (limit.usageDetails && limit.usageDetails.length > 0) {
                usageDetailsMap = { mcp: limit.usageDetails };
            }
        }
    }

    return {
        quotaAvailable: true, planLevel,
        tokenPercentage, tokenUsed, tokenTotal, nextResetTime,
        weeklyPercentage, weeklyUsed, weeklyTotal, weeklyNextResetTime,
        mcpPercentage, mcpCurrentValue, mcpTotal, mcpRemaining, usageDetailsMap
    };
}

/**
 * 解析 model-usage 端点为模型明细列表（纯函数，供单测直接覆盖）。
 *
 * 新格式 modelDataList（modelName + 按小时桶数组）。24h 精确值 = 小时桶求和；
 * totalTokens 原值可能混入查询窗口外的累计（实测 GLM-5.2 totalTokens=6.5M
 * 而窗口内仅 51K），仅作数组缺失时的兜底。结果按用量降序。
 */
export function parseModelUsageList(modelRes: ModelUsageResponse | null): ModelUsageEntry[] | undefined {
    const list = modelRes?.data?.modelDataList
        ?.map(m => ({
            modelName: m.modelName,
            totalTokens: m.tokensUsage && m.tokensUsage.length > 0
                ? m.tokensUsage.reduce((sum, v) => sum + (v || 0), 0)
                : (m.totalTokens ?? 0)
        }))
        .filter(m => m.totalTokens > 0)
        .sort((a, b) => b.totalTokens - a.totalTokens);
    return list && list.length > 0 ? list : undefined;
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

    // 解析配额数据（纯函数，见 parseQuotaData 文档）
    const quotaParsed = parseQuotaData(quotaRes);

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
        ...quotaParsed,
        modelCallCount: modelRes?.data?.totalUsage?.totalModelCallCount,
        modelTokensUsage: modelRes?.data?.totalUsage?.totalTokensUsage,
        modelUsageList: parseModelUsageList(modelRes),
        networkSearchCount: toolRes?.data?.totalUsage?.totalNetworkSearchCount,
        webReadCount: toolRes?.data?.totalUsage?.totalWebReadMcpCount,
        planInfo: getPlanInfo(quotaParsed.planLevel),
        queryTime: new Date().toLocaleString('zh-CN'),
    };
}
