/**
 * 配置访问共享层
 *
 * 封装所有 `zhipu.*` 配置项的读写，消除 extension.ts 与 webview.ts
 * 各自 `vscode.workspace.getConfiguration('zhipu')` 的重复调用。
 *
 * 设计要点：
 * - 每个读方法内部调用 `refresh()` 重取 config 快照，避免过期数据
 *   （VSCode 配置变更后，缓存实例不会自动同步）
 * - 写方法用 `ConfigurationTarget.Global`（与现有 webview.ts 行为一致，
 *   Key/激活名都是用户级配置）
 * - `getRefreshInterval` 做 clamp：raw=0→1, raw=100→60, raw=null/缺失→5
 * - 告警阈值/通知默认值与 THRESHOLDS 常量对齐
 *
 * 后续 T11 将 extension.ts/webview.ts 迁移到本模块。
 */

import * as vscode from 'vscode';
import { THRESHOLDS } from '../shared/constants';
import type { ApiKeyItem } from '../api/types';

/** 告警百分比阈值结构 */
export interface AlertThresholds {
    /** 黄色告警阈值（默认 60） */
    warning: number;
    /** 红色告警阈值（默认 85） */
    error: number;
}

export class ConfigManager {
    private cfg: vscode.WorkspaceConfiguration;

    constructor() {
        this.cfg = vscode.workspace.getConfiguration('zhipu');
    }

    /** 重取配置快照（配置变更后必须调用） */
    private refresh(): void {
        this.cfg = vscode.workspace.getConfiguration('zhipu');
    }

    // ========== API Key 列表 ==========

    /** 读取全部 API Key 列表（每项含可选 group 字段） */
    getApiKeys(): ApiKeyItem[] {
        this.refresh();
        return this.cfg.get<ApiKeyItem[]>('apiKeys') || [];
    }

    /** 写入全部 API Key 列表（全量覆盖，Global 目标） */
    async setApiKeys(keys: ApiKeyItem[]): Promise<void> {
        await this.cfg.update('apiKeys', keys, vscode.ConfigurationTarget.Global);
        this.refresh();
    }

    // ========== 激活 Key ==========

    /** 读取当前激活的 Key 名称（空字符串表示未设置） */
    getActiveKeyName(): string {
        this.refresh();
        return this.cfg.get<string>('activeKeyName', '');
    }

    /** 设置当前激活的 Key 名称（Global 目标） */
    async setActiveKeyName(name: string): Promise<void> {
        await this.cfg.update('activeKeyName', name, vscode.ConfigurationTarget.Global);
        this.refresh();
    }

    // ========== 刷新间隔 ==========

    /**
     * 读取自动刷新间隔（分钟），带 clamp 防御：
     * - null/undefined/NaN → 默认 5
     * - raw ≤ 0 → 1（下界）
     * - raw ≥ 60 → 60（上界）
     * - 其余原值
     *
     * package.json schema 已限 [1,60]，此处 clamp 处理用户直改 settings.json 的情况。
     */
    getRefreshInterval(): number {
        this.refresh();
        const raw = this.cfg.get<number>('refreshInterval');
        // 缺失或非数字 → 默认 5（注意：不能用 `raw || 5`，否则 raw=0 会变 5 而非 clamp 到 1）
        if (raw === undefined || raw === null || Number.isNaN(raw)) {
            return 5;
        }
        return Math.min(60, Math.max(1, raw));
    }

    // ========== 告警阈值/通知（新配置项） ==========

    /**
     * 读取用量告警百分比阈值。
     * 默认 { warning: 60, error: 85 }，与 THRESHOLDS 常量一致。
     * 用户在 settings.json 未填或缺字段时回退到常量默认值。
     */
    getAlertThresholds(): AlertThresholds {
        this.refresh();
        const raw = this.cfg.get<{ warning?: number; error?: number }>('alertThresholds');
        const warning = raw?.warning;
        const error = raw?.error;
        return {
            warning: typeof warning === 'number' && !Number.isNaN(warning) ? warning : THRESHOLDS.WARNING,
            error: typeof error === 'number' && !Number.isNaN(error) ? error : THRESHOLDS.ERROR
        };
    }

    /**
     * 读取是否在达到阈值时弹出 VSCode 通知。
     * 默认 false（仅状态栏变色），用户需显式开启。
     */
    getAlertNotify(): boolean {
        this.refresh();
        return this.cfg.get<boolean>('alertNotify') ?? false;
    }

    // ========== 配置变更监听 ==========

    /**
     * 注册配置变更监听器，仅在 `zhipu.*` 相关配置变化时触发。
     * 触发前自动 refresh() 重取快照，listener 读到的总是最新值。
     * 返回 Disposable，便于调用方加入 context.subscriptions。
     */
    onDidChange(listener: () => void): vscode.Disposable {
        return vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('zhipu')) {
                this.refresh();
                listener();
            }
        });
    }
}
