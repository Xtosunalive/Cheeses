<#
.SYNOPSIS
  cheeses Windows 一键启动脚本（档位 2：Node >= 22 + pnpm）。
.DESCRIPTION
  1. 校验 Node.js (>= 22) 与 pnpm 是否可用；
  2. 接收 -LibraryDir 参数或读取 CHEESES_LIBRARY_DIR / .env（均未设置时由服务端读取注册表或自动进入欢迎模式）；
  3. 缺失依赖时自动执行 pnpm install；
  4. 单端口产物模式按需构建并启动内置前端的产物服务，就绪后自动打开浏览器（传 -NoOpen 或设置 CHEESES_NO_OPEN=1 可禁用）；传 -Dev 时走开发模式 pnpm dev。
#>
param(
  [string]$LibraryDir = "",
  [switch]$Prod,
  [switch]$Dev,
  [switch]$NoOpen
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

function Assert-Command([string]$Name, [string]$Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    Write-Error "[cheeses] 未检测到 $Name。$Hint"
    exit 1
  }
}

Assert-Command "node" "请先安装 Node.js >= 22（https://nodejs.org/）。"
Assert-Command "pnpm" "请先启用 corepack enable 或安装 pnpm。"

$NodeVersionRaw = (& node -v).Trim()
$NodeMajor = [int](($NodeVersionRaw -replace '^v', '').Split('.')[0])
if ($NodeMajor -lt 22) {
  Write-Error "[cheeses] 当前 Node.js 版本为 $NodeVersionRaw，要求 >= v22.0.0。"
  exit 1
}

if ([string]::IsNullOrWhiteSpace($LibraryDir)) {
  $LibraryDir = $env:CHEESES_LIBRARY_DIR
}

if ([string]::IsNullOrWhiteSpace($LibraryDir) -and (Test-Path (Join-Path $RepoRoot ".env"))) {
  $EnvLine = Get-Content (Join-Path $RepoRoot ".env") -Encoding UTF8 |
    Where-Object { $_ -match '^\s*CHEESES_LIBRARY_DIR\s*=' } |
    Select-Object -First 1
  if ($EnvLine) {
    $LibraryDir = ($EnvLine -replace '^\s*CHEESES_LIBRARY_DIR\s*=\s*', '').Trim().Trim('"').Trim("'")
  }
}

if (-not [string]::IsNullOrWhiteSpace($LibraryDir)) {
  if ($LibraryDir -eq "~") {
    $LibraryDir = $HOME
  } elseif ($LibraryDir -match '^~[/\\](.*)$') {
    $LibraryDir = Join-Path $HOME $Matches[1]
  }

  if (-not (Test-Path -LiteralPath $LibraryDir -PathType Container)) {
    Write-Error "[cheeses] 知识库目录不存在或不可访问：$LibraryDir"
    exit 1
  }

  $ResolvedVault = (Resolve-Path -LiteralPath $LibraryDir).Path
  if ($ResolvedVault.StartsWith("\\")) {
    Write-Error "[cheeses] 仅支持 Windows 本机原生盘符目录，不支持 UNC 网络共享路径：$ResolvedVault"
    exit 1
  }

  $env:CHEESES_LIBRARY_DIR = $ResolvedVault
  Write-Host "[cheeses] 知识库目录：$ResolvedVault" -ForegroundColor Cyan
} else {
  Write-Host "[cheeses] 未指定知识库目录，将由服务端读取注册表或自动进入欢迎模式。" -ForegroundColor Cyan
}

if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
  Write-Host "[cheeses] 首次运行，正在安装依赖 (pnpm install)..." -ForegroundColor Yellow
  & pnpm install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Dev -and -not $Prod) {
  Write-Host "[cheeses] 正在启动开发工作台 (pnpm dev)..." -ForegroundColor Green
  Write-Host "[cheeses] 提示：若 Windows 下 concurrently + tsx watch 未监听 3100，请改用默认产物模式（不传 -Dev）或双终端分别运行 dev:server / dev:web。" -ForegroundColor Yellow
  & pnpm dev
  exit $LASTEXITCODE
}

$BuildCheckScript = @'
const fs = require("node:fs");
const path = require("node:path");
if (process.env.CHEESES_FORCE_BUILD === "1") {
  process.stdout.write("1");
  process.exit(0);
}
const required = [
  "apps/server/dist/index.js",
  "apps/web/dist/index.html",
  "packages/shared/dist/index.js",
];
for (const file of required) {
  if (!fs.existsSync(file)) {
    process.stdout.write("1");
    process.exit(0);
  }
}
const oldestDist = Math.min(
  fs.statSync("apps/server/dist/index.js").mtimeMs,
  fs.statSync("apps/web/dist/index.html").mtimeMs,
);
function maxMtime(dir) {
  if (!fs.existsSync(dir)) return 0;
  let max = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      max = Math.max(max, maxMtime(full));
    } else if (entry.isFile()) {
      max = Math.max(max, fs.statSync(full).mtimeMs);
    }
  }
  return max;
}
const newestSrc = Math.max(
  maxMtime("packages/shared/src"),
  maxMtime("apps/server/src"),
  maxMtime("apps/web/src"),
);
process.stdout.write(newestSrc > oldestDist ? "1" : "0");
'@

$NeedsBuild = ($BuildCheckScript | & node -).Trim()
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($NeedsBuild -eq "1") {
  Write-Host "[cheeses] 正在按需构建产物 (pnpm build)..." -ForegroundColor Yellow
  & pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "[cheeses] 构建产物已是最新，跳过构建。" -ForegroundColor DarkGray
}

$HostVal = if ([string]::IsNullOrWhiteSpace($env:HOST)) { "127.0.0.1" } else { $env:HOST.Trim() }
$PortVal = if ([string]::IsNullOrWhiteSpace($env:PORT)) { "3100" } else { $env:PORT.Trim() }
$OpenHost = switch ($HostVal) {
  "0.0.0.0" { "127.0.0.1" }
  "::" { "127.0.0.1" }
  "[::]" { "127.0.0.1" }
  "::1" { "[::1]" }
  "[::1]" { "[::1]" }
  default {
    if ($HostVal.Contains(":")) { "[$HostVal]" } else { $HostVal }
  }
}
$OpenUrl = "http://${OpenHost}:${PortVal}"

$NoOpenEnv = if ($null -eq $env:CHEESES_NO_OPEN) { "" } else { $env:CHEESES_NO_OPEN.Trim().ToLowerInvariant() }
$ShouldOpen = (-not $NoOpen) -and ($NoOpenEnv -ne "1") -and ($NoOpenEnv -ne "true")

$WaiterJob = $null
if ($ShouldOpen) {
  $WaiterJob = Start-Job -ScriptBlock {
    param([string]$Url)
    $HealthUrl = "${Url}/api/auth/status"
    $Deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $Deadline) {
      try {
        $Resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
        if ($Resp.StatusCode -eq 200) {
          try { Start-Process -FilePath $Url } catch {}
          break
        }
      } catch {}
      Start-Sleep -Milliseconds 250
    }
  } -ArgumentList $OpenUrl
}

Write-Host "[cheeses] 启动单端口产物服务（${OpenUrl}，内置托管前端界面）..." -ForegroundColor Green
try {
  & node apps/server/dist/index.js
  exit $LASTEXITCODE
} finally {
  if ($null -ne $WaiterJob) {
    Stop-Job -Job $WaiterJob -ErrorAction SilentlyContinue
    Remove-Job -Job $WaiterJob -Force -ErrorAction SilentlyContinue
  }
}
