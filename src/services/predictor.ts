/**
 * 用量预测模块（T15）
 *
 * 决策（见 decisions.md「预测算法」）：
 *   - 简单线性外推（最小二乘），非 ARIMA/ML——MVP 够用且可解释
 *   - 诚实标注不确定性：estimate 必带 confidence（low/medium），UI 应显著"仅供参考"
 *   - 数据不足（<MIN_POINTS）拒绝预测，返回 insufficient——绝不强行输出
 *   - 用量下降（重置后斜率≤0）返回 noTrend——不输出荒谬的"永不耗尽"
 *
 * 依赖：HistoryStore.read（T7）已实现降采样，24h 内逐点精度。
 * 本模块只读不写，无副作用，可独立单测。
 */

import type { UsageSnapshot } from '../api/types';

/** 预测目标指标：5h 窗口 / 周限额 / MCP 月度 */
export type PredictionMetric = '5h' | 'weekly' | 'mcp';

/**
 * 预测结果（判别联合，强制调用方处理所有分支）
 *
 * - insufficient：数据点不足，无法可靠预测
 * - noTrend：斜率≤0（用量下降/重置后平缓），不外推
 * - estimate：给出 ETA，但必须展示 confidence 与 basedOnPoints
 */
export type Prediction =
    | { kind: 'insufficient'; basedOnPoints: number }
    | { kind: 'noTrend'; basedOnPoints: number }
    | {
          kind: 'estimate';
          /** 距离 100% 的预计毫秒数（从最近一个采样点起算） */
          etaMs: number;
          /** 置信度：点数不足或斜率过小降为 low */
          confidence: 'low' | 'medium';
          /** 参与回归的有效点数 */
          basedOnPoints: number;
          /** 斜率（百分比/小时），供 UI 展示速率 */
          slopePerHour: number;
      };

/**
 * Predictor 依赖：仅需 HistoryStore.read 能力（结构化类型，便于注入 mock）。
 *
 * 注意：此处用结构化接口而非直接依赖 HistoryStore 类，解耦 + 可测。
 */
export interface PredictorDeps {
    historyStore: {
        read(key: string, range: { from: number; to: number }): Promise<UsageSnapshot[]>;
    };
}

/** 线性回归取样窗口（最近 24h，与 HistoryStore 逐点保留窗口对齐） */
const SAMPLE_WINDOW_MS = 24 * 3600 * 1000;

export class Predictor {
    /** 触发预测所需的最少有效点数（过滤 0 后） */
    private static readonly MIN_POINTS = 6;

    constructor(private readonly deps: PredictorDeps) {}

    /**
     * 对指定 Key 的某项指标做耗尽时间预测。
     *
     * 流程：
     *   1. 读取最近 24h 采样点
     *   2. 抽取目标指标百分比序列，过滤 0（无效/未上报）
     *   3. 点数不足 → insufficient
     *   4. 最小二乘拟合 pct = a + b·ts
     *   5. 斜率≤0 → noTrend（用量下降或已重置）
     *   6. 外推到 100%，返回 etaMs + confidence
     *
     * @param key Key 句柄（与 HistoryStore 一致，调用方负责 sanitize 映射）
     * @param metric 预测指标
     */
    async predict(key: string, metric: PredictionMetric): Promise<Prediction> {
        const now = Date.now();
        const points = await this.deps.historyStore.read(key, {
            from: now - SAMPLE_WINDOW_MS,
            to: now,
        });
        return this.regressFromPoints(points, metric);
    }

    /**
     * 一次性预测 5h / 周 / MCP 三项指标（T8）。
     *
     * 优化：相对分别调用 predict 减少 2/3 的 historyStore.read（避免重复磁盘 IO）。
     * 用途：Webview 渲染三指标时（T11）单次请求拿全，避免 3 次 read。
     *
     * 任意指标数据不足时对应字段返回 insufficient，不抛错；
     * 老套餐 pctWeekly/pctMcp 全 undefined 时 pWeekly/pMcp.kind === 'insufficient'。
     */
    async predictAll(key: string): Promise<{
        p5h: Prediction;
        pWeekly: Prediction;
        pMcp: Prediction;
    }> {
        const now = Date.now();
        const points = await this.deps.historyStore.read(key, {
            from: now - SAMPLE_WINDOW_MS,
            to: now,
        });
        // 单次 read，三次回归（独立副本：series 过滤不互相污染）
        const p5h = this.regressFromPoints(points, '5h');
        const pWeekly = this.regressFromPoints(points, 'weekly');
        const pMcp = this.regressFromPoints(points, 'mcp');
        return { p5h, pWeekly, pMcp };
    }

    /**
     * 内部回归 helper：从原始 points 抽取目标指标序列 + 跑最小二乘 + 阈值判定。
     *
     * 三档判定（与 predict 一致，不可改阈值）：
     *   - points 不足 MIN_POINTS → insufficient
     *   - 过滤 0 后不足 MIN_POINTS → insufficient
     *   - 斜率≤0 → noTrend
     *   - 否则 → estimate（含 slopePerHour，供 T11 渲染消耗速率）
     */
    private regressFromPoints(
        points: UsageSnapshot[],
        metric: PredictionMetric,
    ): Prediction {
        if (points.length < Predictor.MIN_POINTS) {
            return { kind: 'insufficient', basedOnPoints: points.length };
        }

        // 抽取目标指标百分比序列；过滤 0（无效/未上报数据，避免污染回归）
        // 老套餐 pctWeekly/pctMcp 为 undefined，`?? 0` 后被 filter 剔除
        const series = points
            .map((p) => ({
                ts: p.ts,
                pct:
                    metric === '5h'
                        ? p.pct5h
                        : metric === 'weekly'
                          ? (p.pctWeekly ?? 0)
                          : (p.pctMcp ?? 0),
            }))
            .filter((s) => s.pct > 0);

        if (series.length < Predictor.MIN_POINTS) {
            return { kind: 'insufficient', basedOnPoints: series.length };
        }

        // 最小二乘线性回归：pct = a + b·ts
        // b（斜率）= Σ((x-x̄)(y-ȳ)) / Σ((x-x̄)²)
        const n = series.length;
        const xMean = series.reduce((s, p) => s + p.ts, 0) / n;
        const yMean = series.reduce((s, p) => s + p.pct, 0) / n;
        let num = 0;
        let den = 0;
        for (const p of series) {
            num += (p.ts - xMean) * (p.pct - yMean);
            den += (p.ts - xMean) ** 2;
        }
        const slope = den === 0 ? 0 : num / den; // pct/ms

        if (slope <= 0) {
            return { kind: 'noTrend', basedOnPoints: n };
        }

        // 外推到 100%：以最近一个采样点为起点
        const slopePerHour = slope * 3600 * 1000; // pct/hour
        const currentPct = series[series.length - 1].pct;
        const remainingPct = 100 - currentPct;
        const etaMs = remainingPct / slope; // ms 到 100%

        // 置信度：点数≥10 且斜率显著（>1%/h）才升 medium，否则保守 low
        const confidence: 'low' | 'medium' =
            n >= 10 && slopePerHour > 1 ? 'medium' : 'low';

        return { kind: 'estimate', etaMs, confidence, basedOnPoints: n, slopePerHour };
    }
}
