/**
 * 阈值告警管理（T12）
 *
 * 职责：在用量达到告警阈值时，按用户策略弹出 VSCode 通知。
 * - statusBar 颜色告警独立运作（硬编码 60/85），本模块不干预（T22 统一重构）
 * - 弹窗告警默认关闭（alertNotify=false，避免骚扰），用户显式开启后生效
 * - 弹窗带 30 分钟冷却（ALERT_COOLDOWN_MS），存 globalState（小数据 OK）
 * - "不再提醒"按钮持久化关闭 alertNotify（写 Global 配置）
 *
 * 触发时机：extension.ts refreshUsage 成功路径调用 checkAndAlert（复用定时刷新，不引入新定时器）。
 *
 * 依赖注入（AlertManagerDeps）：
 *   - configManager：读阈值/通知开关
 *   - globalState：存冷却时间戳（结构化类型，便于注入 mock）
 */

import * as vscode from 'vscode';
import type { ConfigManager } from '../config/configManager';
import type { UsageData } from '../api/types';
import { ALERT_COOLDOWN_MS } from '../shared/constants';

/**
 * globalState 的最小依赖子集（结构化类型，便于单测注入 mock）。
 * 与 vscode.Memento 的 get/update 签名对齐。
 */
export interface AlertGlobalState {
    get<T>(key: string): T | undefined;
    update(key: string, value: unknown): Thenable<void>;
}

/** AlertManager 构造依赖 */
export interface AlertManagerDeps {
    configManager: ConfigManager;
    /** VSCode globalState（存冷却时间戳，小数据适合） */
    globalState: AlertGlobalState;
}

/** 告警等级 */
type AlertLevel = 'warning' | 'error';

export class AlertManager {
    constructor(private readonly deps: AlertManagerDeps) {}

    /**
     * 检查用量并按策略告警。
     *
     * 流程：
     *   1. data 为 null/undefined → 直接返回（数据缺失不告警，优雅降级）
     *   2. 计算 maxPct = max(token, weekly, mcp)；< warning 阈值 → 返回（安全区间）
     *   3. alertNotify=false → 返回（仅 statusBar 变色，不弹窗）
     *   4. 冷却期内（同 key + 同 level 30min 内已告警）→ 返回
     *   5. 弹窗 + "不再提醒"；用户点"不再提醒"则持久化关闭 alertNotify
     *   6. 记录冷却时间戳
     *
     * @param key  Key 标识（name，用作冷却键组成部分）
     * @param data 用量数据（UsageData | null）
     */
    async checkAndAlert(key: string, data: UsageData | null): Promise<void> {
        // 1. 数据缺失不告警
        if (!data) {
            return;
        }

        const thresholds = this.deps.configManager.getAlertThresholds();

        // 2. 取三类配额百分比的最大值（可选字段缺失按 0 参与 max，不影响判定）
        const maxPct = Math.max(
            data.tokenPercentage,
            data.weeklyPercentage ?? 0,
            data.mcpPercentage ?? 0
        );

        // 安全区间不告警（statusBar 已是绿色）
        if (maxPct < thresholds.warning) {
            return;
        }

        // 3. alertNotify=false → 不弹窗（statusBar 自身已按阈值变色，T22 统一处理）
        if (!this.deps.configManager.getAlertNotify()) {
            return;
        }

        // 判定等级
        const level: AlertLevel = maxPct >= thresholds.error ? 'error' : 'warning';

        // 4. 冷却检查（同 key + 同 level 30min 内不重复弹窗）
        const cooldownKey = `alert.cooldown.${key}.${level}`;
        const lastAlert = this.deps.globalState.get<number>(cooldownKey);
        if (lastAlert !== undefined && (Date.now() - lastAlert) < ALERT_COOLDOWN_MS) {
            return;
        }

        // 5. 弹窗 + "不再提醒"
        const msg = this.buildMessage(key, maxPct, level);
        const action = await vscode.window.showWarningMessage(msg, '不再提醒');
        if (action === '不再提醒') {
            // 持久化关闭弹窗告警（Global 目标，与 ConfigManager 写策略一致）
            await vscode.workspace
                .getConfiguration('zhipu')
                .update('alertNotify', false, vscode.ConfigurationTarget.Global);
        }

        // 6. 记录冷却时间戳（无论用户是否点按钮，都标记本次已弹窗）
        await this.deps.globalState.update(cooldownKey, Date.now());
    }

    /**
     * 构造告警消息文案。
     * - error：🔴 接近耗尽语气
     * - warning：🟡 提醒语气
     */
    private buildMessage(key: string, maxPct: number, level: AlertLevel): string {
        const pctText = maxPct.toFixed(0);
        if (level === 'error') {
            return `🔴 "${key}" 用量已达 ${pctText}%，接近耗尽！`;
        }
        return `🟡 "${key}" 用量已达 ${pctText}%，请注意`;
    }
}
