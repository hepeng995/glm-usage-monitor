/**
 * 智谱用量监控 VSCode 插件入口
 *
 * 功能:
 * 1. 状态栏实时显示5小时Token配额使用率
 * 2. 点击状态栏打开统一面板（Key管理 + 用量看板）
 * 3. 多API Key管理，支持切换和独立查询
 * 4. 支持手动刷新和自动定时刷新
 * 5. 用量过高时状态栏变色告警
 * 6. 套餐等级查询（Lite/Pro/Max 详情，基于 plans.ts 知识库）
 *
 * 架构（T11 接线后）：
 *   activate 实例化 5 个服务并注入：
 *   - ConfigManager：配置读写（zhipu.*）
 *   - HistoryStore：历史用量 JSONL 存储（globalStorageUri）
 *   - UsageService：用量获取 + 30s 缓存 + 历史采样（复用 refresh 采样激活 Key）
 *   - KeyManager：Key CRUD + 级联清理（缓存/历史）
 *   - WebviewManager：Webview 面板生命周期 + 消息路由
 *   refreshUsage 通过 UsageService.fetchAndRecord 走缓存 + 写历史；
 *   Webview 查询通过 UsageService 复用同一缓存。
 */

import * as vscode from 'vscode';
import { fetchUsageData } from './api/client';
import { StatusBarManager } from './ui/statusBar';
import { WebviewManager } from './ui/webviewManager';
import { ConfigManager } from './config/configManager';
import { UsageService } from './services/usageService';
import { KeyManager } from './services/keyManager';
import { Exporter } from './services/exporter';
import { AlertManager } from './services/alertManager';
import { Predictor } from './services/predictor';
import { HistoryStore } from './storage/historyStore';
import { PLAN_COMMON, formatPlanName } from './api/plans';

// 模块级服务实例（在 activate 中初始化）
let statusBar: StatusBarManager;
let webviewManager: WebviewManager;
let configManager: ConfigManager;
let usageService: UsageService;
let alertManager: AlertManager;
let refreshTimer: ReturnType<typeof setInterval> | undefined;

/**
 * 获取当前激活的API Key（含明文 key，供 fetchUsageData 使用）。
 * 用 configManager 读取（每次都 refresh 配置快照，避免过期数据）。
 */
function getActiveApiKey(): { name: string; key: string } | undefined {
    const keys = configManager.getApiKeys();
    if (keys.length === 0) { return undefined; }
    const activeName = configManager.getActiveKeyName();
    if (!activeName) { return keys[0]; }
    return keys.find(k => k.name === activeName) || keys[0];
}

/**
 * 刷新用量数据（状态栏用）。
 *
 * 通过 UsageService.fetchAndRecord(source='refresh') 走缓存 + 历史采样：
 *   - 命中 30s 缓存 → 直接返回（不发请求）
 *   - 未命中 → fetcher 拉取；当 key === 激活 Key 时写入历史（混合采样策略）
 *   - 失败吞错返回 null → 状态栏显示错误
 */
async function refreshUsage(): Promise<void> {
    const active = getActiveApiKey();
    if (!active) {
        statusBar.showNoApiKey();
        return;
    }

    statusBar.showLoading();

    const data = await usageService.fetchAndRecord(active.name, active.key, 'refresh');
    if (data) {
        statusBar.update(data, active.name);
        // 阈值告警检查（fire-and-forget，不阻塞状态栏；冷却+弹窗由 AlertManager 管理）
        void alertManager.checkAndAlert(active.name, data);
    } else {
        // UsageService 吞错返回 null（详细错误已 console.warn 记录）
        statusBar.showError('查询失败');
    }
}

/**
 * 查询并展示当前激活 Key 的套餐等级详情。
 * 复用 UsageService 缓存（30s 内不重复请求）。
 */
async function showPlanInfo(): Promise<void> {
    const active = getActiveApiKey();
    if (!active) {
        vscode.window.showWarningMessage('请先在设置中配置 zhipu.apiKeys（每项含 name 与 key）');
        return;
    }

    const data = await usageService.fetchAndRecord(active.name, active.key, 'query');
    if (!data) {
        vscode.window.showErrorMessage('套餐查询失败: 查询失败，请稍后重试');
        return;
    }

    const plan = data.planInfo;
    if (plan) {
        const summary = [
            `🏆 ${plan.displayName} · ¥${plan.priceMonthly}/月`,
            `${plan.multiplier}× Lite 用量 · MCP 月配额 ${plan.mcpMonthlyQuota} 次`,
            `模型: ${PLAN_COMMON.models.join(' / ')}`,
            PLAN_COMMON.highTierMultiplier
        ].join('\n');
        const action = await vscode.window.showInformationMessage(
            summary,
            '打开用量看板'
        );
        if (action === '打开用量看板') {
            webviewManager.show();
        }
    } else {
        // API 返回了 level 但未命中本地知识库（可能为新套餐）
        vscode.window.showInformationMessage(
            `当前等级标识: "${formatPlanName(data.planLevel)}"（level=${data.planLevel ?? '空'}，本地知识库暂无该套餐详情）`
        );
    }
}

function startAutoRefresh(): void {
    stopAutoRefresh();
    refreshTimer = setInterval(() => { void refreshUsage(); }, configManager.getRefreshInterval() * 60 * 1000);
}

function stopAutoRefresh(): void {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = undefined; }
}

/**
 * 插件激活：实例化服务树 + 注册命令/监听 + 启动定时刷新。
 */
export function activate(context: vscode.ExtensionContext): void {
    // ===== 服务树实例化（依赖注入） =====
    configManager = new ConfigManager();
    const historyStore = new HistoryStore({ baseDir: context.globalStorageUri.fsPath });
    usageService = new UsageService({
        fetcher: fetchUsageData,
        historyStore,
        getActiveKeyName: () => configManager.getActiveKeyName()
    });
    const keyManager = new KeyManager({
        configManager,
        historyStore,
        cacheInvalidator: (key?: string) => usageService.invalidate(key)
    });
    const exporter = new Exporter({ configManager, usageService, keyManager, historyStore });
    const predictor = new Predictor({ historyStore });
    statusBar = new StatusBarManager();
    alertManager = new AlertManager({ configManager, globalState: context.globalState });
    webviewManager = new WebviewManager({
        configManager,
        usageService,
        keyManager,
        historyStore,
        exporter,
        predictor
    });

    // 历史降采样清理：fire-and-forget（失败仅 console.warn，不阻断激活）
    void historyStore.prune();

    // ===== 命令注册 =====
    const refreshCmd = vscode.commands.registerCommand('zhipu.refreshUsage', () => { void refreshUsage(); });
    const detailsCmd = vscode.commands.registerCommand('zhipu.showDetails', () => webviewManager.show());
    const manageCmd = vscode.commands.registerCommand('zhipu.manageKeys', () => webviewManager.show());
    const showPlanCmd = vscode.commands.registerCommand('zhipu.showPlan', () => { void showPlanInfo(); });

    // ===== 配置变更监听（复用 ConfigManager.onDidChange） =====
    const configWatcher = configManager.onDidChange(() => {
        // 任一 zhipu.* 配置变化都触发刷新（ConfigManager 内部已 refresh 快照）
        // 注：Key 列表/激活名变化 → 刷新状态栏；刷新间隔变化 → 重启定时器
        void refreshUsage();
        startAutoRefresh();
    });

    context.subscriptions.push(refreshCmd, detailsCmd, manageCmd, showPlanCmd, configWatcher, {
        dispose: () => {
            stopAutoRefresh();
            statusBar.dispose();
            webviewManager.dispose();
        }
    });

    void refreshUsage();
    startAutoRefresh();
}

export function deactivate(): void {
    stopAutoRefresh();
}
