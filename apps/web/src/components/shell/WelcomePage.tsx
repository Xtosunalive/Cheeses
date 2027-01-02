import { buildAppTheme } from "@/lib/antd-theme";
import { useLibraryActivation } from "@/lib/use-library-activation";
import { Alert, Button, ConfigProvider, Input, Segmented, Typography, theme } from "antd";
import { Moon, Sun } from "lucide-react";
import { useState } from "react";

export interface WelcomePageProps {
  readonly isDark: boolean;
  readonly onToggleTheme: () => void;
  readonly onActivated: () => void;
}

interface SpecimenCase {
  readonly id: string;
  readonly label: string;
  readonly filePath: string;
  readonly hitRangeLabel: string;
  readonly hitRangeCode: string;
  readonly lines: ReadonlyArray<{
    readonly num: number;
    readonly text: string;
    readonly hit?: boolean;
  }>;
  readonly mcpAnswer: string;
}

const SPECIMEN_CASES: ReadonlyArray<SpecimenCase> = [
  {
    id: "redis",
    label: "Redis 缓存雪崩",
    filePath: "工程复盘/redis-cache-avalanche.md",
    hitRangeLabel: "第 42–43 行命中",
    hitRangeCode: "42-43",
    lines: [
      { num: 40, text: "## 修复结论" },
      { num: 41, text: "热点缓存同时过期导致数据库查询量瞬间放大 8 倍。" },
      {
        num: 42,
        text: "为同类热点缓存叠加 10% 至 20% 随机过期时间，避免集中失效。",
        hit: true,
      },
      {
        num: 43,
        text: "并对同一热点键合并并发回源请求，仅放行首个查询。",
        hit: true,
      },
      { num: 44, text: "压测恢复正常，核心接口 P99 回到 38 ms。" },
    ],
    mcpAnswer: "已定位原笔记结论：为热点缓存叠加 10%–20% 随机过期时间，并合并并发回源请求。",
  },
  {
    id: "rollback",
    label: "发版回滚步骤",
    filePath: "运维手册/release-rollback-checklist.md",
    hitRangeLabel: "第 27–28 行命中",
    hitRangeCode: "27-28",
    lines: [
      { num: 25, text: "## 紧急回滚顺序" },
      { num: 26, text: "先暂停新版本发布流水线，防止二次触发自动部署。" },
      {
        num: 27,
        text: "将网关流量切回上一个稳定镜像，并核对错误率降至 0.1% 以下。",
        hit: true,
      },
      {
        num: 28,
        text: "确认写请求已携带幂等编号，再清理队列积压任务。",
        hit: true,
      },
      { num: 29, text: "回滚完成后在复盘文档登记影响时长与触发条件。" },
    ],
    mcpAnswer:
      "按运维手册第 27–28 行：先切回上一稳定镜像并核对错误率低于 0.1%，确认幂等编号后再清理队列。",
  },
  {
    id: "p18",
    label: "P18 告警",
    filePath: "工程复盘/p18-gateway-timeout.md",
    hitRangeLabel: "第 19–20 行命中",
    hitRangeCode: "19-20",
    lines: [
      { num: 17, text: "## 根因定位" },
      { num: 18, text: "初期怀疑数据库慢查询，排查日志后排除 SQL 锁等待。" },
      {
        num: 19,
        text: "真实根因是连接池耗尽后健康检查仍返回 200，流量持续打入异常节点。",
        hit: true,
      },
      {
        num: 20,
        text: "改为健康检查检测连接池可用数，异常节点 5 秒内自动摘除。",
        hit: true,
      },
      { num: 21, text: "后续同类告警恢复时间从 18 分钟降至 30 秒内。" },
    ],
    mcpAnswer:
      "P18 告警根因是连接池耗尽后健康检查仍返回 200，改为检测可用连接数后 5 秒内自动摘除。",
  },
];

function WelcomeMcpCitationStrip({ specimen }: { specimen: SpecimenCase }) {
  const { token } = theme.useToken();
  return (
    <div
      className="space-y-1.5 px-5 py-4"
      style={{
        background: token.colorBgElevated,
        borderTop: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="welcome-specimen-mcp"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block size-1.5 rounded-full"
            style={{ background: token.colorSuccess }}
          />
          <Typography.Text strong className="micro">
            AI 助手引用（MCP）
          </Typography.Text>
        </div>
        <Typography.Text type="secondary" className="micro font-mono tabular-nums">
          {specimen.filePath}:{specimen.hitRangeCode}
        </Typography.Text>
      </div>
      <Typography.Text className="micro block">{specimen.mcpAnswer}</Typography.Text>
    </div>
  );
}

function WelcomeLiveSpecimen({ isDark }: { isDark: boolean }) {
  const { token } = theme.useToken();
  const [caseId, setCaseId] = useState(SPECIMEN_CASES[0]?.id ?? "redis");
  const active = SPECIMEN_CASES.find((item) => item.id === caseId) ?? SPECIMEN_CASES[0];

  if (!active) return null;

  return (
    <div className="space-y-3" data-testid="welcome-live-specimen">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          size="small"
          value={caseId}
          onChange={(val) => setCaseId(String(val))}
          options={SPECIMEN_CASES.map((item) => ({
            label: item.label,
            value: item.id,
          }))}
          aria-label="切换示例笔记预览"
        />
        <Typography.Text type="secondary" className="micro">
          交互预览
        </Typography.Text>
      </div>

      <div
        className="overflow-hidden rounded-[12px]"
        style={{
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          boxShadow: isDark ? "none" : token.boxShadowSecondary,
        }}
      >
        <div
          className="flex items-center justify-between gap-2 px-5 py-3"
          style={{
            background: token.colorFillQuaternary,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Text strong className="micro truncate font-mono">
            {active.filePath}
          </Typography.Text>
          <Typography.Text type="secondary" className="micro shrink-0 tabular-nums">
            {active.hitRangeLabel}
          </Typography.Text>
        </div>

        <section className="space-y-0.5 py-3.5" aria-label="原文定位预览">
          {active.lines.map((line) => (
            <div
              key={line.num}
              className="flex items-baseline gap-4 px-5 py-1.5"
              style={{
                background: line.hit ? token.colorPrimaryBg : "transparent",
                borderLeft: line.hit ? `2px solid ${token.colorPrimary}` : "2px solid transparent",
              }}
            >
              <span
                className="micro w-6 shrink-0 text-right font-mono tabular-nums"
                style={{
                  color: line.hit ? token.colorText : token.colorTextQuaternary,
                }}
              >
                {line.num}
              </span>
              <Typography.Text
                strong={line.hit}
                style={{
                  color: line.hit ? token.colorText : token.colorTextSecondary,
                }}
              >
                {line.text}
              </Typography.Text>
            </div>
          ))}
        </section>

        <ConfigProvider
          theme={{
            ...buildAppTheme(true),
            inherit: false,
            cssVar: { key: "cheeses-welcome-mcp-strip" },
          }}
        >
          <WelcomeMcpCitationStrip specimen={active} />
        </ConfigProvider>
      </div>
    </div>
  );
}

/** 首次启动零库欢迎引导页：Cheeses Mono 双栏一屏布局，支持打开本地目录或一键载入示例笔记。 */
export function WelcomePage({ isDark, onToggleTheme, onActivated }: WelcomePageProps) {
  const { token } = theme.useToken();
  const [dirPath, setDirPath] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { registering, mountingDemo, isBusy, registerAndActivate, mountDemoLibrary } =
    useLibraryActivation({ onActivated });

  const handleOpen = async () => {
    if (isBusy) return;
    const trimmed = dirPath.trim();
    if (!trimmed) {
      setErrorMsg("请输入本地 Markdown 笔记目录路径。");
      return;
    }
    setErrorMsg(null);
    try {
      await registerAndActivate({ root_path: trimmed }, { silentErrorToast: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "打开目录失败，请检查路径后重试。");
    }
  };

  const handleTryDemo = async () => {
    if (isBusy) return;
    setErrorMsg(null);
    try {
      await mountDemoLibrary({ silentErrorToast: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "载入示例笔记失败，请重试。");
    }
  };

  return (
    <div
      className="flex min-h-screen w-screen flex-col"
      style={{ background: token.colorBgLayout }}
      data-testid="welcome-page"
    >
      <header className="mx-auto flex w-full max-w-[1160px] items-center justify-between px-6 py-5 lg:px-10">
        <div className="flex items-center gap-2.5">
          <img
            src={isDark ? "/brand-logo.png" : "/brand-logo-dark.png"}
            alt="Cheeses"
            className="size-7 object-contain"
            draggable={false}
          />
          <Typography.Text strong className="lead">
            Cheeses
          </Typography.Text>
        </div>
        <Button
          type="text"
          icon={isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          style={{ color: token.colorTextSecondary }}
          aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
          onClick={onToggleTheme}
          data-testid="action-toggle-theme"
        />
      </header>

      <main className="mx-auto flex w-full max-w-[1160px] flex-1 items-center px-6 pt-2 pb-12 lg:px-10">
        <div className="grid w-full grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="space-y-7 lg:col-span-5">
            <div className="space-y-3.5">
              <Typography.Title level={1} className="m-0! tracking-tight leading-[1.2]!">
                本地笔记秒查原句，
                <br />
                AI 助手精准引用。
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="lead mb-0!">
                直接读取本地 Markdown 目录，不复制也不改动原文件。
              </Typography.Paragraph>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <Typography.Text strong>本地笔记目录</Typography.Text>
                <Input
                  size="large"
                  allowClear
                  value={dirPath}
                  onChange={(e) => {
                    setDirPath(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  onPressEnter={() => void handleOpen()}
                  placeholder="输入笔记目录路径，例如 ~/Notes"
                  aria-label="本地笔记目录路径"
                  data-testid="welcome-dir-input"
                />
              </div>

              {errorMsg ? (
                <Alert type="error" showIcon title={errorMsg} data-testid="welcome-error-alert" />
              ) : null}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Button
                  type="primary"
                  size="large"
                  loading={registering}
                  disabled={isBusy && !registering}
                  onClick={() => void handleOpen()}
                  data-testid="btn-welcome-open-dir"
                >
                  打开此目录
                </Button>
                <Button
                  size="large"
                  loading={mountingDemo}
                  disabled={isBusy && !mountingDemo}
                  onClick={() => void handleTryDemo()}
                  data-testid="btn-welcome-try-demo"
                >
                  先用示例笔记体验
                </Button>
              </div>
            </div>

            <Typography.Text type="secondary" className="micro block">
              无需整理目录或改格式即可全文搜索，遇到关键结论再按需存为概念卡片。
            </Typography.Text>
          </div>

          <div className="lg:col-span-7">
            <WelcomeLiveSpecimen isDark={isDark} />
          </div>
        </div>
      </main>
    </div>
  );
}
