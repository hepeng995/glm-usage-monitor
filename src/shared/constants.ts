/**
 * 共享常量模块
 *
 * 统一散落在 statusBar.ts / webview.ts / client.ts 的重复常量：
 * - 颜色阈值（statusBar 颜色告警 + webview 前端 getColorInfo 共用 60/85）
 * - 历史数据保留策略
 * - 默认 token 上限（原 client.ts:29）
 * - 查询缓存 TTL（原 webview.ts:26）
 * - 告警冷却时间
 */

/**
 * 用量百分比阈值（百分比，非小数）
 * - WARNING: 60（≥60% 变黄）
 * - ERROR: 85（≥85% 变红）
 * 来源：statusBar.ts:200-212 backgroundColor + webview.ts:504-508 getColorInfo
 */
export const THRESHOLDS = {
    WARNING: 60,
    ERROR: 85
} as const;

/**
 * 颜色等级枚举
 * 用于 getStatusLevel 返回值与状态栏/看板颜色映射
 */
export enum COLOR_LEVEL {
    SAFE = 'SAFE',
    WARNING = 'WARNING',
    ERROR = 'ERROR'
}

/**
 * 历史数据保留策略
 * - RECENT_HOURS: 最近明细小时数
 * - AGGREGATE_DAYS: 聚合天数
 * - MAX_POINTS_PER_FILE: 单文件最大数据点
 */
export const HISTORY_RETENTION = {
    RECENT_HOURS: 24,
    AGGREGATE_DAYS: 90,
    MAX_POINTS_PER_FILE: 10_000
} as const;

/**
 * 默认 Token 配额上限
 * 来源：client.ts:29 —— API 未返回 total 时兜底
 */
export const DEFAULT_TOKEN_LIMIT = 40_000_000;

/**
 * 查询缓存生存时间（毫秒）
 * 来源：webview.ts:26 —— 30 秒缓存，防恶意连点
 */
export const CACHE_TTL_MS = 30_000;

/**
 * 告警冷却时间（毫秒）—— 30 分钟
 * 同一告警在冷却期内不重复触发
 */
export const ALERT_COOLDOWN_MS = 30 * 60 * 1000;
