<#
.SYNOPSIS
  cheeses Windows 一键启动脚本（档位 2：Node >= 22 + pnpm）。
.DESCRIPTION
  1. 校验 Node.js (>= 22) 与 pnpm 是否可用；
  2. 接收 -LibraryDir 参数或读取 CHEESES_LIBRARY_DIR / .env（均未设置时提示输入）；
  3. 缺失依赖时自动执行 pnpm install；
  4. 启动本地工作台（默认构建并启动产物版服务端与前端预览；传 -Dev 时走开发模式 pnpm dev）。
#>
param(
  [string]$LibraryDir = "",
  [switch]$Prod,
  [switch]$Dev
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

if ([string]::IsNullOrWhiteSpace($LibraryDir)) {
  $LibraryDir = Read-Host "请输入本地知识库根目录路径（例如 D:\Notes\MyVault）"
}

if ([string]::IsNullOrWhiteSpace($LibraryDir) -or -not (Test-Path -LiteralPath $LibraryDir -PathType Container)) {
  Write-Error "[cheeses] 知识库目录不存在或不可访问：$LibraryDir"
  exit 1
}

$ResolvedVault = (Resolve-Path -LiteralPath $LibraryDir).Path
if ($ResolvedVault.StartsWith("\\")) {
  Write-Error "[cheeses] v3.3 仅支持 Windows 本机原生盘符目录，不支持 UNC 网络共享路径：$ResolvedVault"
  exit 1
}

$env:CHEESES_LIBRARY_DIR = $ResolvedVault
Write-Host "[cheeses] 知识库目录：$ResolvedVault" -ForegroundColor Cyan

if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
  Write-Host "[cheeses] 首次运行，正在安装依赖 (pnpm install)..." -ForegroundColor Yellow
  & pnpm install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Dev -and -not $Prod) {
  Write-Host "[cheeses] 正在启动开发工作台 (pnpm dev)..." -ForegroundColor Green
  Write-Host "[cheeses] 提示：若 Windows 下 concurrently + tsx watch 未监听 3100，请改用默认产物模式（不传 -Dev）或双终端分别运行 dev:server / dev:web。" -ForegroundColor Yellow
  & pnpm dev
} else {
  Write-Host "[cheeses] 正在构建产物 (pnpm build)..." -ForegroundColor Yellow
  & pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host "[cheeses] 启动产物服务端与前端预览..." -ForegroundColor Green
  & pnpm exec concurrently -n server,web -c cyan,magenta "node apps/server/dist/index.js" "pnpm --filter @cheeses/web preview --host 127.0.0.1 --port 5173"
}
