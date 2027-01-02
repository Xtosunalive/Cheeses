import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { LocalModelProbeItem } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Spin, Tooltip, Typography, theme } from "antd";
import { Check, Copy, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";

const PROBE_STALE_TIME_MS = 30_000;
const OLLAMA_PULL_BGE_M3_CMD = "ollama pull bge-m3";

function formatModelSize(sizeBytes: number): string {
  if (sizeBytes >= 1024 ** 3) return `${(sizeBytes / 1024 ** 3).toFixed(1)} GB`;
  if (sizeBytes >= 1024 ** 2) return `${Math.round(sizeBytes / 1024 ** 2)} MB`;
  if (sizeBytes >= 1024) return `${Math.round(sizeBytes / 1024)} KB`;
  return `${sizeBytes} B`;
}

export interface LocalModelProbeCardProps {
  readonly onFill: (item: LocalModelProbeItem) => void;
}

export function LocalModelProbeCard({ onFill }: LocalModelProbeCardProps) {
  if (typeof apiClient.probeLocalModels !== "function") {
    return null;
  }
  return <LocalModelProbeCardContent onFill={onFill} />;
}

function LocalModelProbeCardContent({ onFill }: LocalModelProbeCardProps) {
  const { token } = theme.useToken();
  const [filledHint, setFilledHint] = useState<string | null>(null);
  const [cmdCopied, setCmdCopied] = useState(false);

  const probeQuery = useQuery({
    queryKey: queryKeys.localModelProbe,
    queryFn: ({ signal }) => apiClient.probeLocalModels({ signal }),
    staleTime: PROBE_STALE_TIME_MS,
    retry: false,
  });

  const sortedModels = useMemo(() => {
    const raw = probeQuery.isError ? [] : (probeQuery.data?.models ?? []);
    return [...raw].sort((a, b) => (a.kind === "chat" ? 0 : 1) - (b.kind === "chat" ? 0 : 1));
  }, [probeQuery.data?.models, probeQuery.isError]);

  const hasEmbeddingModel = sortedModels.some((item) => item.kind === "embedding");

  const handleFill = (item: LocalModelProbeItem) => {
    onFill(item);
    setFilledHint(
      item.kind === "embedding"
        ? "已填入下方「向量模型（Embedding）」配置，点击该卡片右上角保存按钮即可开启语义搜索。"
        : "已填入下方「对话模型」配置，点击该卡片右上角保存按钮生效。",
    );
  };

  const handleCopyCmd = async () => {
    try {
      await navigator.clipboard.writeText(OLLAMA_PULL_BGE_M3_CMD);
      setCmdCopied(true);
      toast.success("已复制命令");
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };

  return (
    <Card
      size="small"
      title="本地已安装模型"
      extra={
        <Button
          size="small"
          icon={<RefreshCw aria-hidden="true" />}
          loading={probeQuery.isFetching}
          onClick={() => void probeQuery.refetch()}
          data-testid="btn-probe-local-models"
        >
          重新检测
        </Button>
      }
      style={{ borderColor: token.colorBorderSecondary }}
      data-testid="local-model-probe-card"
    >
      <div className="space-y-2.5">
        {probeQuery.isLoading ? (
          <div className="flex items-center gap-2 py-1">
            <Spin size="small" />
            <Typography.Text type="secondary" className="micro">
              正在检测本地模型服务…
            </Typography.Text>
          </div>
        ) : null}

        {sortedModels.map((item) => (
          <div
            key={`${item.provider}-${item.kind}-${item.model}-${item.base_url}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block size-1.5 rounded-full"
                  style={{ background: token.colorSuccess }}
                />
                <Typography.Text strong>{item.model}</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {item.kind === "embedding" ? "向量模型" : "对话模型"}
                </Typography.Text>
                {item.recommended === true ? (
                  <span
                    className="micro rounded px-1.5 py-0.5 leading-none"
                    style={{
                      background: token.colorBgContainer,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      color: token.colorTextSecondary,
                    }}
                  >
                    推荐
                  </span>
                ) : null}
                {item.size_bytes !== undefined ? (
                  <Typography.Text type="secondary" className="micro tabular-nums">
                    {formatModelSize(item.size_bytes)}
                  </Typography.Text>
                ) : null}
              </div>
              <Typography.Text type="secondary" className="micro block font-mono">
                {item.provider === "ollama" ? "Ollama" : "LM Studio"} {item.base_url}
              </Typography.Text>
            </div>
            <Button
              size="small"
              onClick={() => handleFill(item)}
              data-testid={`btn-fill-local-model-${item.kind}-${item.model}`}
            >
              一键填入
            </Button>
          </div>
        ))}

        {!probeQuery.isLoading && sortedModels.length === 0 ? (
          <Typography.Text type="secondary" className="micro block">
            未检测到运行中的 Ollama 或 LM Studio，你仍可在下方手动填写任意 OpenAI 兼容接口地址
          </Typography.Text>
        ) : null}

        {filledHint ? (
          <div className="micro flex items-center gap-1.5 pt-1">
            <Check aria-hidden="true" style={{ color: token.colorSuccess }} />
            <Typography.Text className="micro">{filledHint}</Typography.Text>
          </div>
        ) : null}

        {hasEmbeddingModel ? (
          <div className="micro flex flex-wrap items-center gap-1.5 pt-1">
            <Typography.Text type="secondary" className="micro">
              如需下载其他本地模型，可在终端运行：
            </Typography.Text>
            <Typography.Text code className="micro">
              ollama pull &lt;模型名&gt;
            </Typography.Text>
          </div>
        ) : (
          <div className="micro flex flex-wrap items-center gap-1.5 pt-1">
            <Typography.Text type="secondary" className="micro">
              已安装 Ollama 但尚未下载向量模型？运行：
            </Typography.Text>
            <Typography.Text code className="micro">
              {OLLAMA_PULL_BGE_M3_CMD}
            </Typography.Text>
            <Tooltip title={cmdCopied ? "已复制" : "复制命令"} trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={cmdCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                aria-label="复制下载命令"
                onClick={() => void handleCopyCmd()}
                data-testid="btn-copy-ollama-pull"
              />
            </Tooltip>
          </div>
        )}
      </div>
    </Card>
  );
}
