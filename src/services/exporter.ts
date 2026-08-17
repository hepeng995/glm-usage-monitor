/**
 * 数据导出服务（T13）
 *
 * 职责：把全部 Key 的最新用量快照导出为 CSV 或 JSON 文件。
 *
 * 安全不变量（MUST NOT）：
 *   1. **绝不导出明文 API Key**——只导出 maskedKey（前4...后4）
 *   2. 用 vscode.workspace.fs.writeFile 写文件（不用 node 原生 fs，保持扩展 API 一致性）
 *   3. CSV 字段如包含逗号/引号/换行需转义（CSV_ESCAPE 规则）
 *
 * 决策（decisions.md 第44-47行）：
 *   - MVP 导出最新快照（所有 Key 当前用量），不导出历史时序
 *   - CSV 带 UTF-8 BOM（'\uFEFF'），防 Excel 打开中文乱码
 *   - 支持两种格式由用户在 saveDialog 选 filters 决定
 */

import * as vscode from 'vscode';
import type { ConfigManager } from '../config/configManager';
import type { UsageService } from '../services/usageService';
import type { KeyManager } from '../services/keyManager';
import type { ApiKeyItem, UsageData } from '../api/types';
import type { HistoryStore } from '../storage/historyStore';
import { analyseAccount } from './dashboardAnalytics';

export interface ExporterDeps {
    configManager: ConfigManager;
    usageService: UsageService;
    keyManager: KeyManager;
    historyStore: HistoryStore;
}

/** 导出操作结果（成功带路径，失败带错误，取消静默） */
export interface ExportResult {
    ok: boolean;
    /** 成功时的文件绝对路径 */
    path?: string;
    /** 失败原因（用户取消时为 undefined，调用方按需区分） */
    error?: string;
}

export class Exporter {
    constructor(private deps: ExporterDeps) {}

    /**
     * 导出所有 Key 的最新快照。
     *
     * 流程：
     *   1. 检查 Key 列表（空则失败）
     *   2. 弹出系统 SaveDialog（用户选 CSV/JSON + 路径）
     *   3. fetchMulti 拉取所有 Key 最新数据（走 UsageService 缓存，30s 内不重复请求）
     *   4. 按扩展名分支构建 CSV/JSON
     *   5. 写入文件
     *
     * 安全：fetchMulti 拉数据用的是明文 key（内部），但导出内容只用 maskedKey。
     */
    async exportAll(): Promise<ExportResult> {
        const keys = this.deps.configManager.getApiKeys();
        if (keys.length === 0) {
            return { ok: false, error: '无可导出的 API Key' };
        }

        // SaveDialog：用户取消返回 undefined（静默，不算错误）
        const uri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file('zhipu-usage-export'),
            filters: { 'CSV': ['.csv'], 'JSON': ['.json'] },
            saveLabel: '导出'
        });
        if (!uri) {
            return { ok: false };
        }

        // fetchMulti 走 UsageService 缓存（键=name），复用 30s TTL 避免重复请求
        const results = await this.deps.usageService.fetchMulti(
            keys.map(k => ({ name: k.name, apiKey: k.key }))
        );

        const activeName = this.deps.configManager.getActiveKeyName();
        const keyList = this.deps.keyManager.listKeys(activeName);
        const isCsv = uri.fsPath.toLowerCase().endsWith('.csv');

        const now = Date.now();
        const histories = new Map<string, Awaited<ReturnType<HistoryStore['read']>>>();
        await Promise.all(keys.map(async key => {
            histories.set(key.name, await this.deps.historyStore.read(key.name, { from: now - 24 * 3600_000, to: now }));
        }));
        const content = isCsv
            ? this.buildCsv(keys, keyList, results, activeName, histories, now)
            : this.buildJson(keys, keyList, results, activeName, histories, now);

        // vscode.workspace.fs 写入（不用 node fs）
        await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
        return { ok: true, path: uri.fsPath };
    }

    /**
     * 构建 CSV 字符串（带 UTF-8 BOM 防 Excel 中文乱码）。
     *
     * 字段：Key名称, 分组, 是否激活, 脱敏Key, 5h百分比, 周限额百分比, MCP百分比,
     *      5h已用, 5h总量, 查询时间
     *
     * 安全：只用 maskedKey，不导明文 key。
     */
    private buildCsv(
        keys: ApiKeyItem[],
        keyList: Array<{ name: string; maskedKey: string; group?: string }>,
        results: Map<string, UsageData | null>,
        activeName: string,
        histories: Map<string, Awaited<ReturnType<HistoryStore['read']>>>,
        now: number
    ): string {
        // UTF-8 BOM：Excel 识别 BOM 后才用 UTF-8 解码中文
        const BOM = '\uFEFF';
        const header =
            'Key名称,分组,是否激活,脱敏Key,5h百分比,周限额百分比,MCP百分比,5h已用积分,5h积分额度,24h模型调用,24h模型Token,月费估算,风险等级,近1h消耗率,查询时间\n';

        const rows = keys.map(k => {
            const data = results.get(k.name);
            const kl = keyList.find(x => x.name === k.name);
            const analytics = data ? analyseAccount(data, histories.get(k.name) ?? [], k.monthlyPrice ?? data.planInfo?.priceMonthly, now) : undefined;
            return [
                csvEscape(k.name),
                csvEscape(k.group ?? ''),
                k.name === activeName ? '是' : '否',
                csvEscape(kl?.maskedKey ?? '********'),
                fmtPct(data?.tokenPercentage),
                fmtPct(data?.weeklyPercentage),
                fmtPct(data?.mcpPercentage),
                fmtNum(data?.tokenUsed),
                fmtNum(data?.tokenTotal),
                fmtNum(data?.modelCallCount),
                fmtNum(data?.modelTokensUsage),
                fmtNum(analytics?.monthlyPrice),
                analytics?.risk ?? 'offline',
                fmtNum(analytics?.rate1h.perHour),
                csvEscape(data?.queryTime ?? '')
            ].join(',');
        }).join('\n');

        return BOM + header + rows + '\n';
    }

    /**
     * 构建 JSON 字符串（人类可读，缩进 2 空格）。
     * 结构：{ exportTime, keys: [{ name, group, isActive, maskedKey, usage }] }
     *
     * 安全：maskedKey + usage（UsageData 不含明文 key）。明文 key 永不出现在导出内容。
     */
    private buildJson(
        keys: ApiKeyItem[],
        keyList: Array<{ name: string; maskedKey: string; group?: string }>,
        results: Map<string, UsageData | null>,
        activeName: string,
        histories: Map<string, Awaited<ReturnType<HistoryStore['read']>>>,
        now: number
    ): string {
        const payload = {
            exportTime: new Date().toISOString(),
            keys: keys.map(k => {
                const kl = keyList.find(x => x.name === k.name);
                const usage = results.get(k.name) ?? null;
                return {
                    name: k.name,
                    group: k.group,
                    isActive: k.name === activeName,
                    maskedKey: kl?.maskedKey,
                    usage,
                    analysis: usage
                        ? analyseAccount(usage, histories.get(k.name) ?? [], k.monthlyPrice ?? usage.planInfo?.priceMonthly, now)
                        : null
                };
            })
        };
        return JSON.stringify(payload, null, 2);
    }
}

// ===== 工具函数（模块私有） =====

/**
 * CSV 字段转义（RFC 4180 简化版）。
 * 含逗号/引号/换行 → 用双引号包裹，内部双引号变 ""。
 */
function csvEscape(value: string): string {
    if (/[",\r\n]/.test(value)) {
        return '"' + value.replace(/"/g, '""') + '"';
    }
    return value;
}

/** 百分比格式化（保留 1 位小数；undefined → 'N/A'） */
function fmtPct(value: number | undefined): string {
    return value === undefined ? 'N/A' : value.toFixed(1);
}

/** 数值格式化（undefined → 'N/A'，否则原值字符串） */
function fmtNum(value: number | undefined): string {
    return value === undefined ? 'N/A' : String(value);
}
