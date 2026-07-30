# Combined StatusLine Script - 两行模式（PowerShell 接管配额渲染版）
# 第1行: ccline (模型、目录、上下文使用率 ⚡️)
# 第2行: [glm]Day/Mon 用量  │  [PowerShell 直调API]5H/WK/MCP 配额 + 重置时间
#
# 设计说明：
#   · glm 包 (api.js) 的 for 循环里两个 TOKENS_LIMIT 命中同一分支、后者覆盖前者，
#     导致「5 小时额度」(unit:3/number:5) 被周额度 (unit:6/number:1) 覆盖丢失。
#   · 故配额区改由 PowerShell 直接调用 /api/monitor/usage/quota/limit 自行解析渲染，
#     Day/Mon 用量仍由 glm 包提供（那部分无 bug）。
#   · 带本地缓存（TTL 2 分钟），API 失败时用过期缓存兜底，token 缺失则优雅降级。
#   · Token 解析多源兼容：优先 Claude Code 的 ANTHROPIC_AUTH_TOKEN，
#     回退 VS Code settings.json 的 zhipu.apiKey（适配非 Claude Code 场景）。

# ===== 配置（集中管理，便于升级）=====
$Config = @{
    CclineExe       = Join-Path $env:USERPROFILE ".claude\ccline\ccline.exe"
    GlmPkg          = "@wangjs-jacky/glm-coding-plan-statusline@1.6.0"
    BarLength       = 8        # 进度条格子数
    ThresholdWarn   = 60       # ≥ 此值显示黄色
    ThresholdDanger = 85       # ≥ 此值显示红色
    # 可选性能钩子：填入 glm 本地入口 js 绝对路径则跳过 npx 解析（留空 = 用 npx）
    GlmLocalEntry   = ""
    # 配额标签（API 的 TOKENS_LIMIT：u3/n5=5小时额度，u6/n1=周额度；TIME_LIMIT=MCP）
    FiveHourLabel   = "5H"     # 5 小时额度标签
    WeeklyLabel     = "WK"     # 周额度标签
    McpLabel        = "MCP"    # MCP 工具配额标签
    # 配额 API（PowerShell 直调）
    QuotaCachePath  = Join-Path $env:USERPROFILE ".claude\ccline\quota-cache.json"
    QuotaCacheTtl   = 120      # 配额缓存秒数（与 glm 一致）
    QuotaTimeout    = 5        # API 超时秒数
    # Token 回退源：VS Code settings.json 路径（ANTHROPIC_AUTH_TOKEN 缺失时使用）
    VscodeSettings  = Join-Path $env:APPDATA "Code\User\settings.json"
}

# ANSI 转义前缀（兼容 PS5，不使用 `e）
$script:ESC = [char]27

# ===== 辅助函数 =====

# 根据百分比返回 ANSI 颜色码
function Get-ColorForPercent {
    param([int]$pct)
    $ESC = $script:ESC
    if ($pct -ge $Config.ThresholdDanger) { return "$ESC[31m" }   # 红色 >= 85%
    if ($pct -ge $Config.ThresholdWarn)   { return "$ESC[33m" }   # 黄色 60-85%
    return "$ESC[32m"                                               # 绿色 < 60%
}

# 构建迷你进度条（█░ 字符）
function Make-Bar {
    param([int]$pct)
    $length = $Config.BarLength
    $filled = [int][math]::Round(($pct / 100) * $length)
    $empty = $length - $filled
    return ('█' * $filled) + ('░' * $empty)
}

# ===== GLM 会话行清洗（Day/Mon 用量，glm 第 1 行）=====

function Clean-GlmSession {
    param([string]$line)
    # 移除开头的模型名前缀（到首个分隔符 │），避免与 ccline 第1行的模型名重复显示
    $line = $line -replace '^\s*(\x1b\[[0-9;]*m)*[^│]*?(\x1b\[[0-9;]*m)?\s*│\s*', ''
    # 移除 Sess:数字 及其周围的 ANSI 颜色码（如 "[2mSess:0[0m"）
    $line = $line -replace '(\x1b\[[0-9;]*m)?\s*Sess:\d+(\x1b\[[0-9;]*m)?', ''
    # 清理连续的分隔符（移除 Sess 后可能留下的空隙，如 "│ │" 或 "│ [2m[0m │"）
    $line = $line -replace '\s*│(\s*\x1b\[[0-9;]*m)*\s*│\s*', ' │ '
    # 去除首尾残留的孤立分隔符与空白
    $line = $line -replace '^\s*│\s*', ''
    $line = $line -replace '\s*│\s*$', ''
    return $line.Trim()
}

# ===== Token 解析（多源兼容，单一职责）=====

# 优先 Claude Code 环境变量，回退 VS Code settings.json 的 zhipu.apiKey；都没有返回 $null
function Get-QuotaToken {
    if ($env:ANTHROPIC_AUTH_TOKEN) { return $env:ANTHROPIC_AUTH_TOKEN }
    try {
        $path = $Config.VscodeSettings
        if (-not (Test-Path $path)) { return $null }
        # 用正则提取避免 PS5 对带注释/尾逗号的 settings.json 解析失败
        $raw = Get-Content $path -Raw
        if ($raw -match '"zhipu\.apiKey"\s*:\s*"([^"]+)"') { return $Matches[1] }
    } catch { }
    return $null
}

# ===== 配额 API（PowerShell 直调，带本地缓存）=====

# 按 ANTHROPIC_BASE_URL 判断 API 主机（移植自 glm 包 api.js detectPlatform）
function Get-QuotaApiHost {
    $base = $env:ANTHROPIC_BASE_URL
    if ($base -and $base -match 'z\.ai') { return 'api.z.ai' }
    return 'open.bigmodel.cn'
}

# 调用配额接口：缓存命中→返回；过期→调API并写缓存；失败→过期缓存兜底；都没有→$null
function Invoke-QuotaApi {
    $ErrorActionPreference = 'SilentlyContinue'
    $cachePath = $Config.QuotaCachePath
    $token = Get-QuotaToken
    $ttl = $Config.QuotaCacheTtl

    # 1. 读缓存（未过期直接返回）
    if (Test-Path $cachePath) {
        try {
            $age = (Get-Date) - (Get-Item $cachePath).LastWriteTime
            if ($age.TotalSeconds -lt $ttl) {
                return (Get-Content $cachePath -Raw -Encoding UTF8 | ConvertFrom-Json)
            }
        } catch { }
    }

    # 2. 调 API（有 token 才调）
    if ($token) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            $url = "https://$(Get-QuotaApiHost)/api/monitor/usage/quota/limit"
            $resp = Invoke-RestMethod -Uri $url -Headers @{ Authorization = $token; 'Accept-Language' = 'en-US,en' } -TimeoutSec $Config.QuotaTimeout
            try { $resp | ConvertTo-Json -Depth 10 | Set-Content -Path $cachePath -Encoding UTF8 } catch { }
            return $resp
        } catch { }
    }

    # 3. 兜底：用过期缓存
    if (Test-Path $cachePath) {
        try { return (Get-Content $cachePath -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { }
    }

    return $null
}

# 单个配额区块：标签 + 进度条 + 百分比（limit 为 $null 或无 percentage 则返回 ""）
function Make-QuotaBlock {
    param([string]$label, $limit)
    if (-not $limit -or $null -eq $limit.percentage) { return "" }
    $pct = [int]$limit.percentage
    $ESC = $script:ESC
    $color = Get-ColorForPercent $pct
    $bar = Make-Bar $pct
    return "${color}$label ${bar} ${pct}%$ESC[0m"
}

# 解析 limits[] 并按 [5H │ WK │ MCP │ 重置时间] 渲染
function Build-QuotaBars {
    $resp = Invoke-QuotaApi
    if (-not $resp -or -not $resp.data -or -not $resp.data.limits) { return "" }

    $fiveH = $null; $weekly = $null; $mcp = $null
    foreach ($l in $resp.data.limits) {
        if ($l.type -eq 'TOKENS_LIMIT') {
            # unit:3,number:5 → 5 小时额度；unit:6,number:1 → 周额度
            if ($l.unit -eq 3 -and $l.number -eq 5) { $fiveH = $l }
            elseif ($l.unit -eq 6 -and $l.number -eq 1) { $weekly = $l }
        } elseif ($l.type -eq 'TIME_LIMIT') {
            $mcp = $l
        }
    }

    $ESC = $script:ESC
    $sep = "$ESC[2m│$ESC[0m"

    # 进度条区块（5H │ WK │ MCP，缺项自动跳过）
    $parts = @()
    $parts += (Make-QuotaBlock $Config.FiveHourLabel $fiveH)
    $parts += (Make-QuotaBlock $Config.WeeklyLabel   $weekly)
    $parts += (Make-QuotaBlock $Config.McpLabel      $mcp)
    $parts = $parts | Where-Object { $_ }

    # 重置时间：5H → ⏰ HH:mm（青色闹钟，短期窗口），WK → 📅 M/D（蓝色日历，周日期）
    # 两者用暗灰 · 连接为一组，整体作为一个区块接入
    $resetParts = @()
    if ($fiveH -and $fiveH.nextResetTime) {
        try {
            $dt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$fiveH.nextResetTime).LocalDateTime
            $resetParts += "$ESC[36m⏰ $($dt.ToString('HH:mm'))$ESC[0m"
        } catch { }
    }
    if ($weekly -and $weekly.nextResetTime) {
        try {
            $dt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$weekly.nextResetTime).LocalDateTime
            $resetParts += "$ESC[34m📅 $($dt.ToString('MM\/dd'))$ESC[0m"
        } catch { }
    }
    if ($resetParts.Count -gt 0) {
        $parts += ($resetParts -join " $sep ")
    }

    if ($parts.Count -eq 0) { return "" }
    return ($parts -join " $sep ")
}

# ===== 外部命令调用（封装错误抑制 + stdin 继承）=====
# ⚠️ 关键：ccline 与 glm 都必须直接 & 调用以继承脚本 stdin（Claude Code 传入的 JSON）。
# PowerShell 5.1 下 "$str | & 原生命令" 的重新管道不会把字符串送入子进程 stdin，
# 故不能先 ReadToEnd 再 pipe。ccline 先读光 stdin（得到完整 JSON，输出含上下文 ⚡️），
# glm 随后继承到空 stdin，靠 glm-cache.json 缓存兜底（已验证）。

function Invoke-Ccline {
    # 错误抑制局部化于函数作用域，调用结束自动恢复，不污染调用方
    $ErrorActionPreference = 'SilentlyContinue'
    $out = & $Config.CclineExe 2>$null
    # 移除模型名后重复的 context_limit 显示（ccline 会把 id 里的 [1M] 解析为 limit 并追加显示，
    # 与 display_name 里的 [1M] 重复，如 "GLM-5.2[1M] 1M" → "GLM-5.2[1M]"）
    $out -replace '(\[\d+(?:\.\d+)?[KkMmGgTt]\])\s+\d+(?:\.\d+)?[KkMmGgTt]', '$1'
}

function Invoke-Glm {
    $ErrorActionPreference = 'SilentlyContinue'
    # GLM：会话用量（Day/Mon）；配额改由 PowerShell 直调 API，glm 第 2 行不再使用
    if ($Config.GlmLocalEntry) {
        & node $Config.GlmLocalEntry 2>$null
    } else {
        & npx --yes $Config.GlmPkg 2>$null
    }
}

# ===== 主流程：调用 → 构建 → 合并输出（两行显示）=====
$cclineOutput = Invoke-Ccline
$glmOutput    = Invoke-Glm

# glm 第1行 → Day/Mon 用量
$glmSession = ""
if ($glmOutput) {
    $lines = @($glmOutput) | ForEach-Object { $_ -split "`n" } | Where-Object { $_.Trim() -ne "" }
    if ($lines.Count -ge 1) { $glmSession = Clean-GlmSession $lines[0] }
}

# 第2行 = Day/Mon + PowerShell 配额条（5H/WK/MCP + 重置时间）
$sep = "$($script:ESC)[2m│$($script:ESC)[0m"
$quotaBars = Build-QuotaBars
$secondLine = (@($glmSession, $quotaBars) | Where-Object { $_ }) -join " $sep "

if ($cclineOutput -and $secondLine) {
    Write-Output "$cclineOutput`n$secondLine"
} elseif ($cclineOutput) {
    Write-Output $cclineOutput
} elseif ($secondLine) {
    Write-Output $secondLine
}
