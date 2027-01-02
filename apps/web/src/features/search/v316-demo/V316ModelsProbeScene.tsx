import { Button, Card, Divider, Input, Tooltip, Typography, theme } from "antd";
import { Check, Copy, RefreshCw, Save } from "lucide-react";
import { useState } from "react";
import { DEMO_LOCAL_MODELS } from "./v316-demo-data";

function LocalDetectedModelsCard({
  filledHint,
  cmdCopied,
  onRedetect,
  onFill,
  onCopyCmd,
}: {
  filledHint: string | null;
  cmdCopied: boolean;
  onRedetect: () => void;
  onFill: (kind: "embedding" | "chat", baseUrl: string, model: string) => void;
  onCopyCmd: () => void;
}) {
  const { token } = theme.useToken();
  const hasEmbeddingModel = DEMO_LOCAL_MODELS.some((item) => item.kind === "embedding");
  return (
    <Card
      size="small"
      title="本地已安装模型"
      extra={
        <Button
          size="small"
          icon={<RefreshCw aria-hidden="true" />}
          onClick={onRedetect}
          data-testid="btn-probe-local-models"
        >
          重新检测
        </Button>
      }
      style={{ borderColor: token.colorBorderSecondary }}
      data-testid="local-model-probe-card"
    >
      <div className="space-y-2.5">
        {DEMO_LOCAL_MODELS.map((item) => (
          <div
            key={`${item.provider}-${item.model}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block size-1.5 rounded-full"
                  style={{ background: token.colorSuccess }}
                />
                <Typography.Text strong>{item.model}</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {item.kind === "embedding" ? "向量模型" : "对话模型"}
                </Typography.Text>
                {item.recommended ? (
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
                <Typography.Text type="secondary" className="micro tabular-nums">
                  {item.sizeLabel}
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="micro block font-mono">
                {item.provider} {item.baseUrl}
              </Typography.Text>
            </div>
            <Button size="small" onClick={() => onFill(item.kind, item.baseUrl, item.model)}>
              一键填入
            </Button>
          </div>
        ))}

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
              ollama pull bge-m3
            </Typography.Text>
            <Tooltip title={cmdCopied ? "已复制" : "复制命令"} trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={cmdCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                aria-label="复制下载命令"
                onClick={onCopyCmd}
              />
            </Tooltip>
          </div>
        )}
      </div>
    </Card>
  );
}

export function V316ModelsProbeScene() {
  const { token } = theme.useToken();
  const [chatUrl, setChatUrl] = useState("");
  const [chatModel, setChatModel] = useState("");
  const [chatApiKey, setChatApiKey] = useState("");
  const [embeddingUrl, setEmbeddingUrl] = useState("");
  const [embeddingModel, setEmbeddingModel] = useState("");
  const [filledHint, setFilledHint] = useState<string | null>(null);
  const [cmdCopied, setCmdCopied] = useState(false);

  const handleFill = (kind: "embedding" | "chat", baseUrl: string, model: string) => {
    if (kind === "embedding") {
      setEmbeddingUrl(baseUrl);
      setEmbeddingModel(model);
      setFilledHint("已填入下方「向量模型」配置，点击该卡片右上角保存按钮即可开启语义搜索。");
    } else {
      setChatUrl(baseUrl);
      setChatModel(model);
      setFilledHint("已填入下方「对话模型」配置，点击该卡片右上角保存按钮生效。");
    }
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
      style={{ background: token.colorBgContainer }}
      data-testid="v316-models-probe-scene"
    >
      <div className="mx-auto max-w-[860px] space-y-4 pb-8">
        <LocalDetectedModelsCard
          filledHint={filledHint}
          cmdCopied={cmdCopied}
          onRedetect={() => setFilledHint("检测到 2 个本地可用模型。")}
          onFill={handleFill}
          onCopyCmd={() => setCmdCopied(true)}
        />

        <Card
          size="small"
          title="对话模型（用于生成摘要）"
          extra={
            <Tooltip title="保存对话模型" trigger={["hover", "focus"]}>
              <Button
                type="primary"
                size="small"
                icon={<Save aria-hidden="true" />}
                aria-label="保存对话模型"
              />
            </Tooltip>
          }
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <Typography.Text type="secondary" className="micro">
                接口地址
              </Typography.Text>
              <Input
                value={chatUrl}
                onChange={(e) => setChatUrl(e.target.value)}
                placeholder="例如：https://api.openai.com/v1"
              />
            </div>
            <div className="space-y-1">
              <Typography.Text type="secondary" className="micro">
                模型名称
              </Typography.Text>
              <Input
                value={chatModel}
                onChange={(e) => setChatModel(e.target.value)}
                placeholder="例如：qwen2.5:7b"
              />
            </div>
            <div className="space-y-1">
              <Typography.Text type="secondary" className="micro">
                API Key
              </Typography.Text>
              <Input.Password
                value={chatApiKey}
                onChange={(e) => setChatApiKey(e.target.value)}
                placeholder="本地服务可留空"
              />
            </div>
          </div>
        </Card>

        <Card
          size="small"
          title="向量模型（用于语义搜索）"
          extra={
            <Tooltip title="保存向量模型" trigger={["hover", "focus"]}>
              <Button
                type="primary"
                size="small"
                icon={<Save aria-hidden="true" />}
                aria-label="保存向量模型"
              />
            </Tooltip>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro">
                  接口地址
                </Typography.Text>
                <Input
                  value={embeddingUrl}
                  onChange={(e) => setEmbeddingUrl(e.target.value)}
                  placeholder="例如：http://127.0.0.1:11434/v1"
                />
              </div>
              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro">
                  模型名称
                </Typography.Text>
                <Input
                  value={embeddingModel}
                  onChange={(e) => setEmbeddingModel(e.target.value)}
                  placeholder="例如：bge-m3"
                />
              </div>
            </div>
            <Divider style={{ margin: "4px 0" }} />
            <Typography.Text type="secondary" className="micro block">
              不配置也不影响关键词搜索；保存后将自动开启语义搜索。
            </Typography.Text>
          </div>
        </Card>
      </div>
    </div>
  );
}
