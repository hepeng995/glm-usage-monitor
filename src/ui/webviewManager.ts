/**
 * WebviewManager —— Webview 面板生命周期 + 消息路由（从 webview.ts 剥离）
 *
 * 职责（单一：UI 编排）：
 *   1. 创建/reveal WebviewPanel（enableScripts:true，无 CSP）
 *   2. 路由前端消息到对应服务（KeyManager/UsageService）
 *   3. 增量推送 Key 列表（sendKeyList，安全不变量：明文 Key 永不进 Webview）
 *   4. dispose 面板与消息订阅
 *
 * 不直接读写 vscode config（由 ConfigManager 统一）；
 * 不直接调 fetchUsageData（由 UsageService 统一，复用缓存 + 历史采样）；
 * 不直接处理 Key CRUD（由 KeyManager 统一，含级联清理）。
 *
 * 安全不变量（v0.5.0 加固，迁移自 webview.ts，勿破坏）：
 *   1. sendKeyList 只传 {name, maskedKey, isActive}（明文 Key 永不进 Webview）
 *   2. handleQueryKey 只接收 name，由本方法反查 ConfigManager 得到明文 Key 发请求
 *   3. 无 CSP nonce（仅 enableScripts:true，HTML 由 HtmlTemplateBuilder 静态生成）
 *
 * 缓存策略：委托给 UsageService（30s TTL，键=name）。
 * 原 webview.ts 的 queryCache 已上提到 UsageService，消除两层缓存冗余。
 */

import * as vscode from 'vscode';
import type { ConfigManager } from '../config/configManager';
import type { UsageService } from '../services/usageService';
import type { KeyManager } from '../services/keyManager';
import type { HistoryStore } from '../storage/historyStore';
import type { Exporter } from '../services/exporter';
import type { Predictor, Prediction } from '../services/predictor';
import type { UsageData, UsageSnapshot } from '../api/types';
import { buildHtml } from './htmlTemplateBuilder';
import { buildDashboardOverview, type DashboardOverview } from '../services/dashboardAnalytics';

/**
 * Webview → Extension 消息（前端 postMessage 的载荷）。
 * 前端只发明文 key 于 addKey（首次绑定），其余操作只传 name（安全不变量 #5）。
 */
export type WebviewMessage =
    | { command: 'addKey'; name: string; key: string; monthlyPrice?: number }
    | { command: 'removeKey'; name: string }
    | { command: 'queryKey'; name: string }
    | { command: 'setActive'; name: string }
    | { command: 'setMonthlyPrice'; name: string; monthlyPrice?: number }
    | { command: 'requestKeyList' }
    | { command: 'exportRequest' }
    | { command: 'refreshAll' }
    | { command: 'requestDashboardOverview' }
    | { command: 'requestPrediction'; key: string }
    | { command: 'requestHistory'; key: string; range: '1h' | '24h' | '7d' | '30d' }
    | { command: 'requestMultiKeyCompare'; range: '24h' | '7d' };

/**
 * Extension → Webview 消息（postMessage 回前端的载荷）。
 * updateKeyList 只携带 maskedKey（安全不变量 #1）。
 */
type ExtensionToWebviewMessage =
    | { command: 'updateKeyList'; keys: SafeKeyItem[] }
    | { command: 'queryStart'; name: string }
    | { command: 'queryResult'; name: string; data: UsageData }
    | { command: 'queryError'; name: string; text: string }
    | { command: 'toast'; text: string; type: 'success' | 'error' }
    | { command: 'summaryResult'; stats: SummaryStats }
    | { command: 'dashboardOverviewResult'; overview: DashboardOverview }
    | { command: 'predictionResult'; name: string; prediction: Prediction }
    | { command: 'historyResult'; name: string; points: UsageSnapshot[] }
    | {
          command: 'multiCompareResult';
          series: Array<{
              name: string;
              pct5h: number;
              pctWeekly?: number;
              pctMcp?: number;
              ts: number;
          }>;
      }
    | {
          command: 'prediction3Result';
          name: string;
          /**
           * 三项指标预测（对齐 Predictor.predictAll 返回签名，三项均必填）。
           * T8 设计：数据不足时对应字段返回 { kind: 'insufficient' }，而非 undefined，
           * 前端 switch(kind) 一次即可收窄类型，无需 if(pWeekly) 判空。
           */
          p5h: Prediction;
          pWeekly: Prediction;
          pMcp: Prediction;
      };

/** T16: 多 Key 全局汇总统计（推给前端，只含安全字段：name + maskedKey + 数值） */
interface SummaryStats {
    /** 在线 Key 数（查询成功） */
    onlineCount: number;
    /** 离线 Key 数（查询失败） */
    offlineCount: number;
    /** 5h 百分比 < 60 的 Key 数（绿） */
    greenCount: number;
    /** 60 ≤ 5h 百分比 < 85 的 Key 数（黄） */
    yellowCount: number;
    /** 5h 百分比 ≥ 85 的 Key 数（红） */
    redCount: number;
    /** 最紧张 Key 名称（5h 百分比最高） */
    hottestName?: string;
    /** 最紧张 Key 的 5h 百分比 */
    hottestPct?: number;
}

/** 推给前端的 Key 列表项（无明文 key，安全） */
interface SafeKeyItem {
    name: string;
    maskedKey: string;
    isActive: boolean;
    /** 分组标签（T14 传给前端分组渲染；老配置无 group → undefined，前端归"默认"） */
    group?: string;
}

/** WebviewManager 构造依赖（全注入，便于测试） */
export interface WebviewManagerDeps {
    configManager: ConfigManager;
    usageService: UsageService;
    keyManager: KeyManager;
    /** HistoryStore 实例（保留注入位，当前 Webview 层未直接使用，预留给 T16 多 Key 汇总） */
    historyStore: HistoryStore;
    /** 数据导出服务（T13，CSV/JSON 导出） */
    exporter: Exporter;
    /** 用量预测服务（T15-UI，基于历史采样点线性外推） */
    predictor: Predictor;
}

export class WebviewManager {
    private panel?: vscode.WebviewPanel;
    private readonly deps: WebviewManagerDeps;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(deps: WebviewManagerDeps) {
        this.deps = deps;
    }

    /**
     * 显示面板（创建或 reveal）。
     * HTML 由 HtmlTemplateBuilder 静态生成，无动态注入（消除 XSS 面）。
     */
    show(): void {
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.One);
            return;
        }

        this.panel = vscode.window.createWebviewPanel(
            'zhipuUsage',
            '智谱用量监控',
            vscode.ViewColumn.One,
            { enableScripts: true }
        );
        this.panel.webview.html = buildHtml();

        // 处理 Webview 消息（类型安全路由）
        const msgSub = this.panel.webview.onDidReceiveMessage(
            (msg: WebviewMessage) => { void this.handleMessage(msg); }
        );
        this.disposables.push(msgSub);

        this.panel.onDidDispose(() => {
            this.panel = undefined;
            for (const d of this.disposables) { d.dispose(); }
            this.disposables.length = 0;
        });
    }

    /** 面板是否可见（供 refresh 策略判断用） */
    isVisible(): boolean {
        return this.panel?.visible ?? false;
    }

    /** 销毁面板与所有订阅 */
    dispose(): void {
        this.panel?.dispose();
        for (const d of this.disposables) { d.dispose(); }
        this.disposables.length = 0;
    }

    // ========== 消息路由 ==========

    private async handleMessage(msg: WebviewMessage): Promise<void> {
        switch (msg.command) {
            case 'addKey':
                await this.handleAddKey(msg.name, msg.key, msg.monthlyPrice);
                break;
            case 'removeKey':
                await this.handleRemoveKey(msg.name);
                break;
            case 'queryKey':
                // 安全不变量 #5：前端只传 name，由本方法反查明文 Key
                await this.handleQueryKey(msg.name);
                break;
            case 'setActive':
                await this.handleSetActive(msg.name);
                break;
            case 'setMonthlyPrice':
                await this.handleSetMonthlyPrice(msg.name, msg.monthlyPrice);
                break;
            case 'requestKeyList':
                // 前端加载完成后主动请求一次 Key 列表（替代服务端预渲染，单一渲染路径）
                this.sendKeyList();
                break;
            case 'exportRequest':
                // 用户点击"导出数据"按钮 → 委托 Exporter.exportAll
                await this.handleExport();
                break;
            case 'refreshAll':
                // T16: 用户点击"刷新所有" → 并发查询所有 Key → 聚合统计推回前端
                await this.handleRefreshAll();
                break;
            case 'requestDashboardOverview':
                await this.handleDashboardOverview();
                break;
            case 'requestPrediction':
                // T15-UI: 前端渲染 dashboard 后请求预测 → 线性外推 ETA
                await this.handlePrediction(msg.key);
                break;
            case 'requestHistory':
                await this.handleHistory(msg.key, msg.range);
                break;
            case 'requestMultiKeyCompare':
                // T14: 多 Key 横向对比（MVP 只读 JSONL，不并发实时查询避免 429）
                await this.handleMultiKeyCompare(msg.range);
                break;
            }
    }

    /** 添加 Key：委托 KeyManager.addKey（含格式校验 + 唯一性校验） */
    private async handleAddKey(name: string, key: string, monthlyPrice?: number): Promise<void> {
        const result = await this.deps.keyManager.addKey(name, key, monthlyPrice);
        if (!result.ok) {
            this.post({ command: 'toast', type: 'error', text: result.error ?? '添加失败' });
            return;
        }
        this.sendKeyList();
        this.post({ command: 'toast', type: 'success', text: `已添加 "${name}"` });
    }

    /** 删除 Key：委托 KeyManager.removeKey（含级联清理缓存 + 历史） */
    private async handleRemoveKey(name: string): Promise<void> {
        await this.deps.keyManager.removeKey(name);
        this.sendKeyList();
    }

    /** 设置激活 Key：委托 KeyManager.setActive + 触发状态栏刷新 */
    private async handleSetActive(name: string): Promise<void> {
        await this.deps.keyManager.setActive(name);
        this.sendKeyList();
        vscode.commands.executeCommand('zhipu.refreshUsage');
    }

    private async handleSetMonthlyPrice(name: string, monthlyPrice?: number): Promise<void> {
        const result = await this.deps.keyManager.setMonthlyPrice(name, monthlyPrice);
        if (!result.ok) {
            this.post({ command: 'toast', type: 'error', text: result.error ?? '月费更新失败' });
            return;
        }
        this.sendKeyList();
        this.post({ command: 'toast', type: 'success', text: '本地月费已更新' });
    }

    /**
     * 导出数据：委托 Exporter.exportAll。
     * - 成功 → toast 显示路径
     * - 用户取消 → 静默（error 为 undefined）
     * - 失败 → toast 错误信息
     */
    private async handleExport(): Promise<void> {
        const result = await this.deps.exporter.exportAll();
        if (result.ok) {
            this.post({ command: 'toast', type: 'success', text: `已导出到 ${result.path}` });
        } else if (result.error) {
            // 用户取消时 error 为 undefined，不弹错误 toast（静默）
            this.post({ command: 'toast', type: 'error', text: result.error });
        }
    }

    /**
     * T16: 多 Key 全局汇总。并发查询所有 Key → 聚合统计 → 推回前端。
     */
    private async handleRefreshAll(): Promise<void> {
        const keys = this.deps.configManager.getApiKeys();
        if (keys.length === 0) {
            this.post({ command: 'toast', type: 'error', text: '未配置任何 API Key' });
            return;
        }
        const results = await this.deps.usageService.fetchMulti(
            keys.map(k => ({ name: k.name, apiKey: k.key }))
        );
        let online = 0, offline = 0, green = 0, yellow = 0, red = 0;
        let hottestName: string | undefined;
        let hottestPct = -1;
        for (const [name, data] of results) {
            if (!data) { offline++; continue; }
            online++;
            const pct = data.tokenPercentage;
            if (pct >= 85) { red++; } else if (pct >= 60) { yellow++; } else { green++; }
            if (pct > hottestPct) { hottestPct = pct; hottestName = name; }
        }
        this.post({
            command: 'summaryResult',
            stats: {
                onlineCount: online, offlineCount: offline,
                greenCount: green, yellowCount: yellow, redCount: red,
                hottestName, hottestPct: hottestPct >= 0 ? hottestPct : undefined
            }
        });
    }

    /**
     * 专业控制台首页：受限并发刷新全部 Key，再一次性推送安全的原始数据与本地分析。
     * 历史只读最近 24h，用于速率/新周期识别；单个历史文件异常不影响其他账户。
     */
    private async handleDashboardOverview(): Promise<void> {
        const keys = this.deps.configManager.getApiKeys();
        if (keys.length === 0) {
            this.post({
                command: 'dashboardOverviewResult',
                overview: {
                    generatedAt: new Date().toLocaleString('zh-CN'), accounts: [], onlineCount: 0,
                    offlineCount: 0, attentionCount: 0, groups: []
                }
            });
            return;
        }
        const results = await this.deps.usageService.fetchMulti(
            keys.map(key => ({ name: key.name, apiKey: key.key })),
            3
        );
        const now = Date.now();
        const histories = new Map<string, UsageSnapshot[]>();
        await Promise.all(keys.map(async key => {
            histories.set(key.name, await this.deps.historyStore.read(key.name, { from: now - 24 * 3600_000, to: now }));
        }));
        this.post({
            command: 'dashboardOverviewResult',
            overview: buildDashboardOverview(keys, results, histories, this.deps.configManager.getActiveKeyName(), now)
        });
    }

    /**
     * T11: 用量预测（三指标合并）。委托 Predictor.predictAll（单次 historyStore.read，
     * 三次独立回归），通过 prediction3Result 一次推三指标，前端按 kind 三分支渲染消耗速率。
     *
     * 替代 T15-UI 的单指标 predictionResult（仅 5h）：predictAll 返回 {p5h, pWeekly, pMcp}
     * 三项必填（数据不足时 kind='insufficient'，非 undefined），前端无需判空。
     */
    private async handlePrediction(key: string): Promise<void> {
        const { p5h, pWeekly, pMcp } = await this.deps.predictor.predictAll(key);
        this.post({ command: 'prediction3Result', name: key, p5h, pWeekly, pMcp });
    }

    /** T19: 历史趋势数据。 */
    private async handleHistory(key: string, range: '1h' | '24h' | '7d' | '30d'): Promise<void> {
        const now = Date.now();
        const hours = range === '1h' ? 1 : range === '24h' ? 24 : range === '7d' ? 168 : 720;
        const points = await this.deps.historyStore.read(key, { from: now - hours * 3600000, to: now });
        this.post({ command: 'historyResult', name: key, points });
    }

    /**
     * T14: 多 Key 横向对比（MVP）。
     *
     * 策略：遍历 configManager.getApiKeys() 的 name，对每个 name 读 JSONL 历史，
     * 取最新点组装 series（含 pct5h/pctWeekly?/pctMcp?/ts）。无历史 Key 对应字段 undefined，
     * 前端渲染"无历史"占位。
     *
     * 约束（MVP）：
     *   - 只读 JSONL（historyStore.read），**不并发实时查询**（避免 429）
     *   - 无排序/筛选/导出
     *   - 安全不变量：series 只传 name + 百分比，无明文 key
     */
    private async handleMultiKeyCompare(range: '24h' | '7d'): Promise<void> {
        const keys = this.deps.configManager.getApiKeys();
        if (keys.length === 0) {
            this.post({ command: 'multiCompareResult', series: [] });
            return;
        }
        const now = Date.now();
        const hours = range === '24h' ? 24 : 168;
        const from = now - hours * 3600000;
        // 串行读（避免并发 fs 压力；Key 数量通常 ≤10）
        const series: Array<{
            name: string;
            pct5h: number;
            pctWeekly?: number;
            pctMcp?: number;
            ts: number;
        }> = [];
        for (const k of keys) {
            const points = await this.deps.historyStore.read(k.name, { from, to: now });
            if (points.length === 0) {
                // 无历史：pct5h 必填但置 -1 标记（前端判 undefined/-1 显示"无历史"）
                // 类型要求 pct5h: number，这里用 -1 作为哨兵值，前端 s.pct5h !== undefined 判存在
                series.push({ name: k.name, pct5h: -1, ts: now });
                continue;
            }
            const latest = points[points.length - 1];
            series.push({
                name: k.name,
                pct5h: latest.pct5h,
                pctWeekly: latest.pctWeekly,
                pctMcp: latest.pctMcp,
                ts: latest.ts,
            });
        }
        this.post({ command: 'multiCompareResult', series });
    }

    /**
     * 安全版查询：仅接收 name，由扩展侧反查明文 Key。
     *
     * 缓存 + 历史采样委托给 UsageService.fetchAndRecord：
     *   - 命中 30s 缓存 → 立即返回（不发请求）
     *   - 未命中 → fetcher(apiKey) 拉取，source='query' 触发历史写入
     *   - 失败吞错返回 null → 本方法映射为 queryError
     */
    private async handleQueryKey(name: string): Promise<void> {
        // 根据 name 反查 API Key（明文 Key 永不进 Webview）
        const keys = this.deps.configManager.getApiKeys();
        const keyItem = keys.find(k => k.name === name);
        if (!keyItem) {
            this.post({ command: 'queryError', name, text: `未找到 Key "${name}"` });
            return;
        }

        this.post({ command: 'queryStart', name });
        const data = await this.deps.usageService.fetchAndRecord(name, keyItem.key, 'query');
        if (data) {
            this.post({ command: 'queryResult', name, data });
        } else {
            // UsageService 吞错返回 null（详细错误已 console.warn 记录）
            this.post({ command: 'queryError', name, text: '查询失败，请稍后重试' });
        }
    }

    // ========== 推送前端 ==========

    /**
     * 类型安全的 postMessage 包装。
     * 仅接受 ExtensionToWebviewMessage 联合类型，禁止裸 Record<string, unknown>。
     */
    private post(msg: ExtensionToWebviewMessage): void {
        this.panel?.webview.postMessage(msg);
    }

    /**
     * 增量推送 Key 列表（安全不变量 #1：明文 Key 永不进 Webview）。
     *
     * KeyManager.listKeys 已返回 maskedKey，本方法只做结构窄化：
     *   - 保留 {name, maskedKey, isActive}
     *   - 保留 group（T14：前端按 group 分组渲染，无 group 归"默认"）
     * 明文 key 永不出现在载荷中。
     */
    private sendKeyList(): void {
        const activeName = this.deps.configManager.getActiveKeyName();
        const keys = this.deps.keyManager.listKeys(activeName).map<SafeKeyItem>(k => ({
            name: k.name,
            maskedKey: k.maskedKey,
            isActive: k.isActive,
            group: k.group
        }));
        this.post({ command: 'updateKeyList', keys });
    }
}
