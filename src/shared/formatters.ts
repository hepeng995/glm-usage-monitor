/**
 * 共享格式化模块
 *
 * 统一散落在 statusBar.ts / webview.ts 的三套重复格式化逻辑：
 * - 简短数字格式（statusBar.formatNumber + webview 前端 fmt 的简短分支）
 * - 千分位格式（statusBar.fmtNum + webview 前端 fmt）
 * - 倒计时格式（statusBar.getResetCountdown + webview 前端 resetTxt）
 * - 状态等级/图标（statusBar 内联三元 + webview 前端 getColorInfo）
 *
 * 注意：formatTokens 采用 statusBar.formatNumber 的 B/M/K 分级，但 M/K 用 toFixed(0)
 * 让状态栏显示更紧凑（18M 而非 18.0M）。B 保留一位小数（1.2B）。
 */

import { COLOR_LEVEL, THRESHOLDS } from './constants';

/**
 * 格式化数字为简短形式
 * - ≥1e9 → `${(n/1e9).toFixed(1)}B`（如 1.2B）
 * - ≥1e6 → `${(n/1e6).toFixed(0)}M`（如 18M）
 * - ≥1e3 → `${(n/1e3).toFixed(0)}K`（如 45K）
 * - 否则 → `${n}`
 *
 * 用于状态栏紧凑显示：`$(cloud) GLM: 45% | 18M/40M`
 */
export function formatTokens(n: number): string {
    if (n >= 1_000_000_000) {
        return `${(n / 1_000_000_000).toFixed(1)}B`;
    }
    if (n >= 1_000_000) {
        return `${(n / 1_000_000).toFixed(0)}M`;
    }
    if (n >= 1_000) {
        return `${(n / 1_000).toFixed(0)}K`;
    }
    return `${n}`;
}

/**
 * 格式化为千分位完整数字
 * 如 18_000_000 → '18,000,000'
 *
 * 用于看板/tooltip 的精确数值展示（原 statusBar.fmtNum / webview fmt）
 */
export function formatTokensFull(n: number): string {
    return n.toLocaleString('en-US');
}

/**
 * 生成重置倒计时文本（接收剩余毫秒数，非绝对时间戳）
 * - ms <= 0 → '已重置'
 * - 有小时部分 → '2h 15m'
 * - 不足 1 小时 → '15m'
 *
 * 调用方需先计算 `resetTime - Date.now()` 得到剩余毫秒。
 */
export function formatCountdown(ms: number): string {
    if (ms <= 0) {
        return '已重置';
    }
    const hours = Math.floor(ms / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    return `${minutes}m`;
}

/**
 * 根据用量百分比返回颜色等级
 * - pct >= 85（THRESHOLDS.ERROR）→ ERROR
 * - pct >= 60（THRESHOLDS.WARNING）→ WARNING
 * - 否则 → SAFE
 */
export function getStatusLevel(pct: number): COLOR_LEVEL {
    if (pct >= THRESHOLDS.ERROR) {
        return COLOR_LEVEL.ERROR;
    }
    if (pct >= THRESHOLDS.WARNING) {
        return COLOR_LEVEL.WARNING;
    }
    return COLOR_LEVEL.SAFE;
}

/**
 * 根据颜色等级返回状态图标 emoji
 * - SAFE → 🟢
 * - WARNING → 🟡
 * - ERROR → 🔴
 */
export function getStatusIcon(level: COLOR_LEVEL): string {
    switch (level) {
        case COLOR_LEVEL.SAFE:
            return '🟢';
        case COLOR_LEVEL.WARNING:
            return '🟡';
        case COLOR_LEVEL.ERROR:
            return '🔴';
    }
}
