/**
 * 状态栏管理模块
 *
 * 在VSCode状态栏显示智谱用量概览
 * 格式: $(cloud) GLM: 45% | 18M/40M
 * 悬停显示Markdown富文本用量详情
 * 颜色根据用量比例变化：绿色(<60%) → 黄色(60-85%) → 红色(>85%)
 *
 * 格式化/阈值/状态等级统一复用 shared 模块（formatters + constants），
 * 本文件只保留状态栏专有逻辑（进度条、Tooltip 区块组装）。
 */

import * as vscode from 'vscode';
import type { UsageData } from '../api/types';
import { PLAN_COMMON, formatPlanName } from '../api/plans';
import {
    THRESHOLDS,
    COLOR_LEVEL,
    getStatusLevel,
    formatTokens,
    formatTokensFull,
    formatCountdown
} from '../shared';

export class StatusBarManager {
    private statusBarItem: vscode.StatusBarItem;

    constructor() {
        this.statusBarItem = vscode.window.createStatusBarItem(
            vscode.StatusBarAlignment.Right,
            100
        );
        this.statusBarItem.command = 'zhipu.showDetails';
        this.statusBarItem.tooltip = '点击查看智谱用量详情';
        this.statusBarItem.text = '$(cloud) GLM: 加载中...';
        this.statusBarItem.show();
    }

    /**
     * 生成进度条文本 (用Unicode方块字符)
     */
    private makeProgressBar(pct: number, length: number = 20): string {
        const filled = Math.round((pct / 100) * length);
        const empty = length - filled;
        return '█'.repeat(filled) + '░'.repeat(empty);
    }

    /**
     * 细粒度状态 emoji（5 档，用于 Tooltip 区块标题）
     *
     * 状态栏 backgroundColor 仍走 getStatusLevel 三档（safe/warning/error），
     * 此处提供更细的视觉区分：≥95 🚨 / ≥85 🔴 / ≥60 🟡 / 其他 🟢。
     */
    private getDetailedEmoji(pct: number): string {
        if (pct >= 95) { return '🚨'; }
        if (pct >= THRESHOLDS.ERROR) { return '🔴'; }
        if (pct >= THRESHOLDS.WARNING) { return '🟡'; }
        return '🟢';
    }

    /**
     * 计算重置剩余毫秒数（formatCountdown 接收剩余毫秒，非绝对时间戳）
     */
    private remainingMs(resetTime: number | undefined): number {
        if (!resetTime) { return 0; }
        return resetTime - Date.now();
    }

    /**
     * 千分位格式化（undefined → '-'，保持原 fmtNum 语义）
     * formatTokensFull 是纯函数（仅接收 number），此方法封装业务层缺失语义
     */
    private fmt(n: number | undefined): string {
        if (n === undefined) { return '-'; }
        return formatTokensFull(n);
    }

    /**
     * 套餐详情区块（有 planInfo 时展示完整卡片，数据来源 plans.ts 知识库）
     */
    private buildPlanSection(data: UsageData): string[] {
        const plan = data.planInfo;
        if (!plan) { return []; }
        return [
            `🏆 **套餐等级** — **${plan.displayName}**`,
            '',
            plan.description,
            '',
            `| 项目 | 内容 |`,
            `|:--|--:|`,
            `| $(credit-card) 月订阅费 | ¥${plan.priceMonthly} |`,
            `| $(zap) 5小时积分 | ${formatTokensFull(plan.creditsPer5h)} |`,
            `| $(pulse) 每周积分 | ${formatTokensFull(plan.creditsPerWeek)} |`,
            `| $(package) MCP 月配额 | ${formatTokensFull(plan.mcpMonthlyQuota)} 次 |`,
            `| $(mention) 支持模型 | ${PLAN_COMMON.models.join(' / ')} |`,
            '',
            `$(info) ${PLAN_COMMON.highTierMultiplier}`,
            '',
            '---',
            ''
        ];
    }

    /**
     * 5小时积分配额区块
     * quotaAvailable 为 false 时不展示不可靠的百分比，仅提示刷新。
     * 积分绝对值由套餐知识库推导（2026-08 起 API 仅返回百分比），未知套餐只显示百分比。
     */
    private buildQuotaSection(data: UsageData): string[] {
        if (!data.quotaAvailable) {
            return [
                '⚠️ **配额数据暂不可用**',
                '',
                '配额接口请求失败,百分比不可靠,请稍后刷新重试'
            ];
        }
        const pct = Math.round(data.tokenPercentage);
        const icon = this.getDetailedEmoji(pct);
        const resetText = formatCountdown(this.remainingMs(data.nextResetTime));
        const lines = [
            `${icon} **5小时配额（积分）**`,
            '',
            `\`${this.makeProgressBar(pct)}\` **${pct}%**`,
            ''
        ];
        if (data.tokenUsed !== undefined && data.tokenTotal !== undefined) {
            lines.push(`已用 **${formatTokensFull(data.tokenUsed)}** / 额度 **${formatTokensFull(data.tokenTotal)}** 积分`, '');
        }
        lines.push(`$(clock) 重置倒计时: **${resetText}**`);
        return lines;
    }

    /**
     * 周限额区块（新套餐 Coding Plan 独有）
     */
    private buildWeeklySection(data: UsageData): string[] {
        if (data.weeklyPercentage === undefined) { return []; }
        const wp = Math.round(data.weeklyPercentage);
        const icon = this.getDetailedEmoji(wp);
        const resetText = formatCountdown(this.remainingMs(data.weeklyNextResetTime));
        const lines = [
            '',
            '---',
            '',
            `${icon} **📅 周限额（积分）**`,
            '',
            `\`${this.makeProgressBar(wp)}\` **${wp}%**`,
            ''
        ];
        if (data.weeklyUsed !== undefined && data.weeklyTotal !== undefined) {
            lines.push(`已用 **${formatTokensFull(data.weeklyUsed)}** / 额度 **${formatTokensFull(data.weeklyTotal)}** 积分`, '');
        }
        lines.push(`$(clock) 周重置倒计时: **${resetText}**`);
        return lines;
    }

    /**
     * MCP 月度配额区块
     */
    private buildMcpSection(data: UsageData): string[] {
        if (data.mcpPercentage === undefined) { return []; }
        const mcpPct = Math.round(data.mcpPercentage);
        const lines = [
            '',
            '---',
            '',
            `📦 **MCP 月度配额** — **${mcpPct}%**`,
            '',
            `\`${this.makeProgressBar(mcpPct)}\``
        ];
        if (data.mcpCurrentValue !== undefined && data.mcpTotal !== undefined) {
            lines.push(
                '',
                `已用 **${formatTokensFull(data.mcpCurrentValue)}** / 总量 **${formatTokensFull(data.mcpTotal)}**`
            );
        }
        return lines;
    }

    /**
     * 24 小时统计表格区块
     */
    private build24hStatsSection(data: UsageData): string[] {
        return [
            '',
            '---',
            '',
            '**24 小时统计**',
            '',
            `| 指标 | 数值 |`,
            `|:--|--:|`,
            `| $(symbol-method) 模型调用 | ${this.fmt(data.modelCallCount)} 次 |`,
            `| $(symbol-key) Token 消耗 | ${this.fmt(data.modelTokensUsage)} |`,
            `| $(search) 网络搜索 | ${this.fmt(data.networkSearchCount)} 次 |`,
            `| $(globe) Web 读取 | ${this.fmt(data.webReadCount)} 次 |`
        ];
    }

    /**
     * 生成Markdown悬停提示（组装各子区块）
     */
    private buildTooltip(data: UsageData): vscode.MarkdownString {
        const planName = formatPlanName(data.planLevel);

        const lines: string[] = [];
        // 标题
        lines.push(`**$(cloud) 智谱 AI 用量监控** · ${planName}`);
        lines.push('');
        lines.push('---');
        lines.push('');

        // 各区块
        lines.push(...this.buildPlanSection(data));
        lines.push(...this.buildQuotaSection(data));
        lines.push(...this.buildWeeklySection(data));
        lines.push(...this.buildMcpSection(data));
        lines.push(...this.build24hStatsSection(data));

        // 底部
        lines.push('');
        lines.push('---');
        lines.push('');
        lines.push(`$(info) ${data.queryTime} · *点击查看详情*`);

        const md = new vscode.MarkdownString(lines.join('\n'), true);
        md.isTrusted = true;
        md.supportThemeIcons = true;
        return md;
    }

    /**
     * 倒计时强化：取所有已知限额 nextResetTime 中最近的剩余毫秒数
     * 仅考虑 5h 与 周限额（MCP 月度配额百分比通常稳定，不纳入倒计时告警）
     * 返回 0 表示无可用时间戳
     */
    private nearestResetMs(data: UsageData): number {
        const now = Date.now();
        const candidates: number[] = [];
        if (data.nextResetTime !== undefined) {
            candidates.push(data.nextResetTime - now);
        }
        if (data.weeklyNextResetTime !== undefined) {
            candidates.push(data.weeklyNextResetTime - now);
        }
        if (candidates.length === 0) { return 0; }
        return Math.min(...candidates);
    }

    /**
     * 更新状态栏显示
     *
     * 文本格式：`$(cloud) [name] GLM: 45% W:30% M:20% ⚠️25m | 280/28,000积分`
     * - 周限额 tag（W:xx%）与 MCP tag（M:xx%）独立通道，仅在对应字段存在时拼接
     * - 尾部积分 used/total：套餐知识库推导值；未知套餐（无法推导）时省略整段，
     *   不再以 40M Token 兜底编造（2026-08 积分制修正）
     * - 倒计时 ⚠️Nm：当任一限额 nextResetTime 距当前 < 30 分钟时追加（提前预警）
     * - 背景色由 getStatusLevel(maxPct) 决定；maxPct 仅取 max(5h, weekly)，**不含 MCP**
     *   （MCP 是次数语义，月度配额百分比通常低且稳定，混入会被 5h 主导而误导）
     */
    update(data: UsageData, keyName?: string): void {
        const pct = Math.round(data.tokenPercentage);
        const nameTag = keyName ? `[${keyName}] ` : '';

        // 积分 used/total 后缀：仅在绝对值可推导时拼接
        let creditTag = '';
        if (data.tokenUsed !== undefined && data.tokenTotal !== undefined) {
            creditTag = ` | ${formatTokens(data.tokenUsed)}/${formatTokens(data.tokenTotal)}分`;
        }

        // 周限额 tag（仿 weekly tag 模式，MCP 独立通道）
        let weeklyTag = '';
        if (data.weeklyPercentage !== undefined) {
            weeklyTag = ` W:${Math.round(data.weeklyPercentage)}%`;
        }

        // MCP 独立 tag：仅当 mcpPercentage 存在时拼接，不纳入 maxPct 告警计算
        let mcpTag = '';
        if (data.mcpPercentage !== undefined) {
            mcpTag = ` M:${Math.round(data.mcpPercentage)}%`;
        }

        // 倒计时强化：取最近重置剩余时间，<30 分钟时追加 ⚠️Nm
        let countdownTag = '';
        const nearest = this.nearestResetMs(data);
        if (nearest > 0 && nearest < 30 * 60 * 1000) {
            const minutes = Math.max(1, Math.ceil(nearest / 60000));
            countdownTag = ` ⚠️${minutes}m`;
        }

        this.statusBarItem.text = `$(cloud) ${nameTag}GLM: ${pct}%${weeklyTag}${mcpTag}${countdownTag}${creditTag}`;
        this.statusBarItem.tooltip = this.buildTooltip(data);

        // 根据用量百分比设置颜色（取5h和周限额中较高的，复用 shared 的 getStatusLevel）
        // 注意：MCP 不纳入 maxPct（独立 tag 通道）
        const maxPct = Math.max(pct, data.weeklyPercentage ?? 0);
        const level = getStatusLevel(maxPct);
        if (level === COLOR_LEVEL.ERROR) {
            this.statusBarItem.backgroundColor = new vscode.ThemeColor(
                'statusBarItem.errorBackground'
            );
        } else if (level === COLOR_LEVEL.WARNING) {
            this.statusBarItem.backgroundColor = new vscode.ThemeColor(
                'statusBarItem.warningBackground'
            );
        } else {
            this.statusBarItem.backgroundColor = undefined;
        }
    }

    /**
     * 显示错误状态
     */
    showError(message: string): void {
        this.statusBarItem.text = '$(cloud) GLM: $(warning) 错误';
        this.statusBarItem.tooltip = message;
        this.statusBarItem.backgroundColor = new vscode.ThemeColor(
            'statusBarItem.errorBackground'
        );
    }

    /**
     * 显示无API Key状态
     */
    showNoApiKey(): void {
        this.statusBarItem.text = '$(cloud) GLM: 未配置';
        this.statusBarItem.tooltip = '请在设置中配置 zhipu.apiKeys(复数数组,每项含 name 与 key)';
        this.statusBarItem.backgroundColor = undefined;
    }

    /**
     * 显示加载中状态（旋转图标）
     */
    showLoading(): void {
        this.statusBarItem.text = `$(sync~spin) 智谱`;
    }

    dispose(): void {
        this.statusBarItem.dispose();
    }
}
