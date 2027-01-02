#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

print_usage() {
  cat <<'EOF'
cheeses 一键启动脚本

用法：
  ./scripts/start.sh [选项] [知识库目录]

选项：
  --dir <目录>   指定本地 Markdown 知识库目录（也可直接作为位置参数传入）
  --prod         单端口产物模式（默认，按需构建并启动内置前端的产物服务）
  --dev          开发模式（运行 pnpm dev）
  --no-open      启动后不自动打开浏览器（也可设置 CHEESES_NO_OPEN=1 或 true）
  -h, --help     显示此帮助信息并退出

说明：
  未传入知识库目录时，不再阻塞询问；服务端将自动读取 .env / 注册表，
  或以欢迎模式启动，可在浏览器中选择目录或体验示例笔记。
EOF
}

MODE="prod"
NO_OPEN="0"
LIBRARY_DIR_ARG=""
HAS_DIR_ARG="0"

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      print_usage
      exit 0
      ;;
    --dev)
      MODE="dev"
      shift
      ;;
    --prod)
      MODE="prod"
      shift
      ;;
    --no-open)
      NO_OPEN="1"
      shift
      ;;
    --dir)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        echo "[cheeses] 参数 --dir 缺少目录路径。" >&2
        exit 1
      fi
      LIBRARY_DIR_ARG="$2"
      HAS_DIR_ARG="1"
      shift 2
      ;;
    --dir=*)
      LIBRARY_DIR_ARG="${1#--dir=}"
      if [ -z "$LIBRARY_DIR_ARG" ]; then
        echo "[cheeses] 参数 --dir 缺少目录路径。" >&2
        exit 1
      fi
      HAS_DIR_ARG="1"
      shift
      ;;
    --)
      shift
      if [ $# -gt 0 ]; then
        if [ "$HAS_DIR_ARG" = "1" ]; then
          echo "[cheeses] 只能指定一个知识库目录参数。" >&2
          exit 1
        fi
        LIBRARY_DIR_ARG="$1"
        HAS_DIR_ARG="1"
        shift
      fi
      if [ $# -gt 0 ]; then
        echo "[cheeses] 存在多余参数：$1" >&2
        exit 1
      fi
      ;;
    -*)
      echo "[cheeses] 未知选项：$1（请使用 --help 查看用法）" >&2
      exit 1
      ;;
    *)
      if [ "$HAS_DIR_ARG" = "1" ]; then
        echo "[cheeses] 只能指定一个知识库目录参数，多余参数：$1" >&2
        exit 1
      fi
      LIBRARY_DIR_ARG="$1"
      HAS_DIR_ARG="1"
      shift
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "[cheeses] 未检测到 node。请先安装 Node.js >= 22（https://nodejs.org/）。" >&2
  exit 1
fi

NODE_VERSION="$(node -v)"
NODE_MAJOR="${NODE_VERSION#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[cheeses] 当前 Node.js 版本为 ${NODE_VERSION}，要求 >= v22.0.0。" >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "[cheeses] 未检测到 pnpm。请先执行 corepack enable 或安装 pnpm。" >&2
  exit 1
fi

if [ "$HAS_DIR_ARG" = "1" ]; then
  case "$LIBRARY_DIR_ARG" in
    "~")
      LIBRARY_DIR_ARG="$HOME"
      ;;
    "~/"*)
      LIBRARY_DIR_ARG="$HOME/${LIBRARY_DIR_ARG#~/}"
      ;;
  esac

  if [ -z "$LIBRARY_DIR_ARG" ] || [ ! -d "$LIBRARY_DIR_ARG" ]; then
    echo "[cheeses] 知识库目录不存在或不是有效目录：$LIBRARY_DIR_ARG" >&2
    exit 1
  fi

  RESOLVED_DIR="$(cd "$LIBRARY_DIR_ARG" && pwd)"
  export CHEESES_LIBRARY_DIR="$RESOLVED_DIR"
  echo "[cheeses] 知识库目录：$RESOLVED_DIR"
fi

cd "$REPO_ROOT"

if [ ! -d "$REPO_ROOT/node_modules" ]; then
  echo "[cheeses] 首次运行，正在安装依赖 (pnpm install)..."
  pnpm install
fi

if [ "$MODE" = "dev" ]; then
  echo "[cheeses] 正在启动开发工作台 (pnpm dev)..."
  exec pnpm dev
fi

NEEDS_BUILD="$(node -e '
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
')"

if [ "$NEEDS_BUILD" = "1" ]; then
  echo "[cheeses] 正在按需构建产物 (pnpm build)..."
  pnpm build
else
  echo "[cheeses] 构建产物已是最新，跳过构建。"
fi

HOST_VAL="${HOST:-127.0.0.1}"
PORT_VAL="${PORT:-3100}"
case "$HOST_VAL" in
  "0.0.0.0"|"::"|"[::]")
    OPEN_HOST="127.0.0.1"
    ;;
  "::1"|"[::1]")
    OPEN_HOST="[::1]"
    ;;
  *:*)
    OPEN_HOST="[$HOST_VAL]"
    ;;
  *)
    OPEN_HOST="$HOST_VAL"
    ;;
esac
OPEN_URL="http://${OPEN_HOST}:${PORT_VAL}"

NO_OPEN_ENV="$(printf '%s' "${CHEESES_NO_OPEN:-}" | tr '[:upper:]' '[:lower:]')"
if [ "$NO_OPEN_ENV" = "1" ] || [ "$NO_OPEN_ENV" = "true" ]; then
  NO_OPEN="1"
fi

SERVER_PID=""
OPEN_WAITER_PID=""

cleanup_waiter() {
  if [ -n "$OPEN_WAITER_PID" ] && kill -0 "$OPEN_WAITER_PID" 2>/dev/null; then
    kill "$OPEN_WAITER_PID" 2>/dev/null || true
    wait "$OPEN_WAITER_PID" 2>/dev/null || true
  fi
  OPEN_WAITER_PID=""
}

forward_signal() {
  local sig="$1"
  cleanup_waiter
  local exit_code=0
  if [ -n "$SERVER_PID" ]; then
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill "-$sig" "$SERVER_PID" 2>/dev/null || true
    fi
    wait "$SERVER_PID" || exit_code=$?
  fi
  exit "$exit_code"
}

trap 'forward_signal INT' INT
trap 'forward_signal TERM' TERM
trap 'cleanup_waiter' EXIT

echo "[cheeses] 启动单端口产物服务（${OPEN_URL}，内置托管前端界面）..."
node apps/server/dist/index.js &
SERVER_PID=$!

if [ "$NO_OPEN" != "1" ]; then
  node -e '
const { spawn, execFileSync } = require("node:child_process");
const serverPid = Number(process.argv[1]);
const targetUrl = process.argv[2];
const healthUrl = `${targetUrl}/api/auth/status`;
const deadline = Date.now() + 30000;

function serverAlive() {
  try {
    process.kill(serverPid, 0);
    return true;
  } catch {
    return false;
  }
}

function openBrowser() {
  if (process.platform === "darwin") {
    try {
      const child = spawn("open", [targetUrl], { stdio: "ignore", detached: true });
      child.on("error", () => {
        process.stdout.write(`[cheeses] 请在浏览器打开：${targetUrl}\n`);
      });
      child.unref();
      return;
    } catch {
      // fall through
    }
  } else if (process.platform === "linux") {
    if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
      let hasXdgOpen = false;
      try {
        execFileSync("sh", ["-c", "command -v xdg-open >/dev/null 2>&1"]);
        hasXdgOpen = true;
      } catch {
        hasXdgOpen = false;
      }
      if (hasXdgOpen) {
        try {
          const child = spawn("xdg-open", [targetUrl], { stdio: "ignore", detached: true });
          child.on("error", () => {
            process.stdout.write(`[cheeses] 请在浏览器打开：${targetUrl}\n`);
          });
          child.unref();
          return;
        } catch {
          // fall through
        }
      }
    }
  }
  process.stdout.write(`[cheeses] 服务已就绪，请在浏览器打开：${targetUrl}\n`);
}

async function poll() {
  while (Date.now() < deadline) {
    if (!serverAlive()) return;
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1000) });
      if (res.status === 200) {
        openBrowser();
        return;
      }
    } catch {
      // server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

poll().catch(() => {});
' "$SERVER_PID" "$OPEN_URL" &
  OPEN_WAITER_PID=$!
fi

set +e
wait "$SERVER_PID"
SERVER_EXIT=$?
set -e
cleanup_waiter
exit "$SERVER_EXIT"
