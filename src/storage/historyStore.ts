/**
 * 历史用量存储层（架构决策固化）
 *
 * 决策1 - 为何用 globalStorageUri 文件而非 globalState：
 *   globalState 设计用于小配置（几 KB），高频写时间序列会导致全量序列化卡顿；
 *   5Key×7天≈1万条快照约 10-20MB 逼容量上限。文件 JSONL 适合时序追加。
 *
 * 决策2 - 多 Key 混合采样策略：
 *   激活 Key 复用定时刷新采样；非激活 Key 在 Webview 主动查询时记录。
 *   不轮询全部（触发智谱 429）。采样调用由 UsageService(T8) 负责，本层只存。
 *
 * 决策3 - 降采样保留策略：
 *   最近 24h 保留逐点精度；2-7 天按小时、8-30 天按 6 小时、31-90 天按天聚合。
 *   平衡 30 天分析需求与本地文件体积。
 */

import * as path from 'path';
import * as fs from 'fs/promises';
import type { UsageSnapshot } from '../api/types';

/** 单文件最大点数，超过触发强制裁剪（防容量爆炸） */
export const MAX_POINTS_PER_FILE = 10_000;
/** 最近逐点保留窗口（小时） */
export const RETENTION_RECENT_HOURS = 24;
/** 历史保留总天数 */
export const RETENTION_DAYS = 90;

const HISTORY_SUBDIR = 'history';
const MS_PER_HOUR = 3600 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const RETENTION_MS = RETENTION_DAYS * MS_PER_DAY;
const RECENT_WINDOW_MS = RETENTION_RECENT_HOURS * MS_PER_HOUR;

/**
 * 可注入的 fs 接口。默认实现为 Node 原生 fs/promises；
 * 测试时可注入内存 mock，无需真实磁盘（也无需 vscode 运行时）。
 */
export interface FsImpl {
    mkdir(p: string, options: { recursive: true }): Promise<string | undefined>;
    readdir(p: string): Promise<string[]>;
    readFile(p: string, encoding: 'utf8'): Promise<string>;
    appendFile(p: string, data: string, encoding: 'utf8'): Promise<void>;
    writeFile(p: string, data: string, encoding: 'utf8'): Promise<void>;
    unlink(p: string): Promise<void>;
}

/** 默认 fs 实现：Node 原生 fs/promises */
const defaultFs: FsImpl = {
    mkdir: (p, opts) => fs.mkdir(p, opts),
    readdir: (p) => fs.readdir(p),
    readFile: (p, enc) => fs.readFile(p, enc),
    appendFile: (p, data, enc) => fs.appendFile(p, data, enc),
    writeFile: (p, data, enc) => fs.writeFile(p, data, enc),
    unlink: (p) => fs.unlink(p),
};

/**
 * 移除文件名非法字符（/ \ : * ? " < > |），用下划线替换。
 * 防 Key 名造成路径穿越或非法文件名。
 * 注意：映射有损（多个非法字符合并为 _），无法反推原名——
 * 因此 getAllKeysWithHistory 返回 sanitized 后的标识，调用方需自行维护映射。
 */
export function sanitizeKey(key: string): string {
    return key.replace(/[/\\:*?"<>|]/g, '_');
}

export interface HistoryStoreOptions {
    /** 存储根目录（扩展侧传 context.globalStorageUri.fsPath） */
    baseDir: string;
    /** 可选：注入 fs 实现（测试用 mock）；默认 Node 原生 fs/promises */
    fsImpl?: FsImpl;
}

/**
 * 历史用量存储。按 Key 分文件（{baseDir}/history/{sanitize(key)}.jsonl），
 * 每行一条 JSON 快照。提供追加、范围读取（自动降采样）、清理、删除、枚举能力。
 *
 * 本层只负责存储与降采样，不发起任何 API 请求（采样由 UsageService/T8 调度）。
 */
export class HistoryStore {
    private readonly baseDir: string;
    private readonly fsImpl: FsImpl;
    private readonly historyDir: string;
    /** 单 Key append 串行化队列：Map<key, Promise>，防并发写与未来 read-modify-write 冲突 */
    private readonly appendChains = new Map<string, Promise<void>>();
    private dirEnsured = false;

    constructor(opts: HistoryStoreOptions) {
        if (!opts || !opts.baseDir) {
            throw new Error('HistoryStore: baseDir is required');
        }
        this.baseDir = opts.baseDir;
        this.fsImpl = opts.fsImpl ?? defaultFs;
        this.historyDir = path.join(this.baseDir, HISTORY_SUBDIR);
    }

    /** 幂等确保 history 目录存在 */
    private async ensureHistoryDir(): Promise<void> {
        if (this.dirEnsured) { return; }
        await this.fsImpl.mkdir(this.historyDir, { recursive: true });
        this.dirEnsured = true;
    }

    /**
     * 追加一条快照到 {key}.jsonl。
     *
     * 并发保护：同一 Key 的多次 append 通过内存 Promise chain 串行执行，
     * 避免并发 append 与后续 prune（read-modify-write）交错损坏文件。
     * 容错：内部 try-catch，失败仅 console.warn，不抛错（保证不阻断刷新）。
     */
    append(key: string, snapshot: UsageSnapshot): Promise<void> {
        const prev = this.appendChains.get(key) ?? Promise.resolve();
        const task = prev.then(() => this.appendUnchecked(key, snapshot));
        // chain 设为永远 resolve，确保单次失败不阻断后续 append
        this.appendChains.set(key, task.then(undefined, () => undefined));
        return task;
    }

    private async appendUnchecked(key: string, snapshot: UsageSnapshot): Promise<void> {
        try {
            await this.ensureHistoryDir();
            const file = path.join(this.historyDir, `${sanitizeKey(key)}.jsonl`);
            const line = JSON.stringify(snapshot) + '\n';
            await this.fsImpl.appendFile(file, line, 'utf8');
        } catch (err) {
            console.warn(`[HistoryStore] append 失败 key=${key}:`, err);
        }
    }

    /**
     * 读取指定 Key 在 [from, to] 时间范围内的快照，并按降采样策略返回：
 * - 范围 ≤ 24h：返回逐点（按 ts 升序）
 * - 范围 ≤ 7d：按小时；≤30d：按 6 小时；其余按天聚合
     *
     * 容错：文件不存在/解析失败返回空数组，不抛错。
     */
    async read(key: string, range: { from: number; to: number }): Promise<UsageSnapshot[]> {
        try {
            const file = path.join(this.historyDir, `${sanitizeKey(key)}.jsonl`);
            let content: string;
            try {
                content = await this.fsImpl.readFile(file, 'utf8');
            } catch {
                return []; // 文件不存在视为空历史
            }
            const points = parseJsonl(content);
            const filtered = points.filter((s) => s.ts >= range.from && s.ts <= range.to);
            // 调用方可能用 from=0 读取刚写入的少量点；粒度应由实际数据跨度决定，
            // 而不是由人为设定的宽泛查询边界决定。
            const actualSpan = filtered.length > 1 ? filtered[filtered.length - 1].ts - filtered[0].ts : 0;
            // from=0 是导出/兼容读取的“全量”哨兵，不能因其虚假的超长跨度压缩刚写入的数据；
            // 正常趋势查询仍以用户选择的时间窗口决定图表粒度。
            const span = range.from <= 0 ? actualSpan : range.to - range.from;
            return downsampleForSpan(filtered, span);
        } catch (err) {
            console.warn(`[HistoryStore] read 失败 key=${key}:`, err);
            return [];
        }
    }

    /**
     * 遍历 history 目录所有 .jsonl 文件：
     * - 删除 ts 早于 (now - 90天) 的行
     * - 重写时按保留分层真实压缩历史，避免 JSONL 持续累积
     * - 单文件剩余行 > 10000 时，强制裁剪保留最近 10000 行
     *
     * 容错：单文件失败不影响其他文件；整体失败仅 console.warn。
     */
    async prune(): Promise<void> {
        try {
            await this.ensureHistoryDir();
            const files = await this.fsImpl.readdir(this.historyDir);
            const cutoff = Date.now() - RETENTION_MS;
            for (const name of files) {
                if (!name.endsWith('.jsonl')) { continue; }
                const file = path.join(this.historyDir, name);
                try {
                    await this.pruneFile(file, cutoff);
                } catch (err) {
                    console.warn(`[HistoryStore] prune 单文件失败 ${name}:`, err);
                }
            }
        } catch (err) {
            console.warn(`[HistoryStore] prune 失败:`, err);
        }
    }

    private async pruneFile(file: string, cutoff: number): Promise<void> {
        let content: string;
        try {
            content = await this.fsImpl.readFile(file, 'utf8');
        } catch {
            return; // 读取失败跳过该文件
        }
        const points = parseJsonl(content);
        let kept = compactForRetention(points.filter((s) => s.ts >= cutoff), Date.now());
        if (kept.length > MAX_POINTS_PER_FILE) {
            kept = kept.slice(kept.length - MAX_POINTS_PER_FILE);
        }
        const text =
            (kept.length > 0 ? kept.map((p) => JSON.stringify(p)).join('\n') + '\n' : '');
        await this.fsImpl.writeFile(file, text, 'utf8');
    }

    /** 删除整个 {key}.jsonl。文件不存在视为成功（不报错）。 */
    async deleteKey(key: string): Promise<void> {
        try {
            const file = path.join(this.historyDir, `${sanitizeKey(key)}.jsonl`);
            await this.fsImpl.unlink(file);
        } catch (err) {
            // 文件不存在（ENOENT）等不视为错误，仅记录便于排查
            console.warn(`[HistoryStore] deleteKey 失败 key=${key}:`, err);
        }
    }

    /**
     * 列出有历史数据的所有 Key 标识。
     *
     * 返回 sanitized 后的文件名（去掉 .jsonl 后缀）。
     * 注意：sanitizeKey 有损，无法反推原始 Key 名——调用方应自行维护
     * name→sanitized 映射，或接受以 sanitized 标识作为 Key 句柄。
     */
    async getAllKeysWithHistory(): Promise<string[]> {
        try {
            await this.ensureHistoryDir();
            const files = await this.fsImpl.readdir(this.historyDir);
            return files.filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length));
        } catch (err) {
            console.warn(`[HistoryStore] getAllKeysWithHistory 失败:`, err);
            return [];
        }
    }
}

/**
 * 解析 JSONL 文本，跳过空行与解析失败/结构不合法的行。
 *
 * 字段保留策略（T7，2026-08 积分制修订）：
 *  - 核心必填字段 ts/pct5h 缺失或类型非 number → 视为损坏行跳过；
 *  - used5h/total5h 改为可选（API 对 TOKENS_LIMIT 仅返回百分比，未知套餐
 *    无法推导积分绝对值；老 JSONL 行均有此二字段，不受影响），存在时必须为 number；
 *  - 核心校验通过时，**保留 JSON 行的全部字段**（含 T3 扩展的 callCount / tokensUsage /
 *    searchCount / webReadCount / mcpUsed / mcpTotal / weeklyUsed / weeklyTotal 等）。
 *    因此老 JSONL（仅核心字段）与新 JSONL（含扩展字段）可同时被解析，
 *    老数据扩展字段缺省为 undefined，新数据扩展字段透传到返回序列。
 */
function parseJsonl(text: string): UsageSnapshot[] {
    const result: UsageSnapshot[] = [];
    const lines = text.split('\n');
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) { continue; }
        let obj: unknown;
        try {
            obj = JSON.parse(line);
        } catch {
            continue; // 跳过损坏行
        }
        // 运行时结构校验：ts/pct5h 必须为 number；used5h/total5h 可选但存在时必须为 number
        const rec = (obj as Record<string, unknown> | null);
        const optionalNumber = (v: unknown): boolean => v === undefined || typeof v === 'number';
        if (
            typeof obj === 'object' && obj !== null &&
            typeof rec?.ts === 'number' &&
            typeof rec?.pct5h === 'number' &&
            optionalNumber(rec?.used5h) &&
            optionalNumber(rec?.total5h)
        ) {
            // 整个 obj 推入：天然保留 JSON 行中的全部字段（核心 + T3 扩展），不做字段筛选
            result.push(obj as UsageSnapshot);
        }
    }
    return result;
}

/**
 * 按指定窗口聚合：桶 key = floor(ts / bucketMs)，每桶保留 ts 最大的点。
 * 返回结果按 ts 升序排序。
 */
function downsample(points: UsageSnapshot[], bucketMs: number): UsageSnapshot[] {
    const buckets = new Map<number, UsageSnapshot>();
    for (const p of points) {
        const bucket = Math.floor(p.ts / bucketMs);
        const existing = buckets.get(bucket);
        if (!existing || p.ts > existing.ts) {
            buckets.set(bucket, p);
        }
    }
    return Array.from(buckets.values()).sort((a, b) => a.ts - b.ts);
}

function downsampleForSpan(points: UsageSnapshot[], span: number): UsageSnapshot[] {
    if (span <= RECENT_WINDOW_MS) return points.sort((a, b) => a.ts - b.ts);
    if (span <= 7 * MS_PER_DAY) return downsample(points, MS_PER_HOUR);
    if (span <= 30 * MS_PER_DAY) return downsample(points, 6 * MS_PER_HOUR);
    return downsample(points, MS_PER_DAY);
}

/** 按每条数据距今的年龄压缩，用于 prune 后写回磁盘。 */
function compactForRetention(points: UsageSnapshot[], now: number): UsageSnapshot[] {
    const raw: UsageSnapshot[] = [];
    const hourly: UsageSnapshot[] = [];
    const sixHourly: UsageSnapshot[] = [];
    const daily: UsageSnapshot[] = [];
    for (const point of points) {
        const age = now - point.ts;
        if (age <= RECENT_WINDOW_MS) raw.push(point);
        else if (age <= 7 * MS_PER_DAY) hourly.push(point);
        else if (age <= 30 * MS_PER_DAY) sixHourly.push(point);
        else daily.push(point);
    }
    return [...raw, ...downsample(hourly, MS_PER_HOUR), ...downsample(sixHourly, 6 * MS_PER_HOUR), ...downsample(daily, MS_PER_DAY)]
        .sort((a, b) => a.ts - b.ts);
}
