import { toast } from "@/lib/toast";
import { Button, Card, Checkbox, Collapse, Switch, Tooltip, Typography, theme } from "antd";
import { RefreshCw, Save } from "lucide-react";
import { useMemo, useState } from "react";
import { V312QuickConnectCard, V312TokensCard } from "./V312McpSecondaryCards";
import { V312McpTestCard } from "./V312McpTestCard";
import {
  type V312DemoPassageHit,
  type V312PassageDetailLevel,
  type V312TestMode,
  V312_DEMO_DIRS,
  V312_DEMO_DOMAINS,
  V312_DEMO_MCP_LOGS,
  V312_DEMO_TOOLS,
} from "./v312-demo-data";

export interface V312McpSettingsSceneProps {
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly mode: V312TestMode;
  readonly detailLevel: V312PassageDetailLevel;
  readonly focusedPassageId?: string | null;
  readonly onQueryInputChange: (value: string) => void;
  readonly onModeChange: (mode: V312TestMode) => void;
  readonly onDetailLevelChange: (level: V312PassageDetailLevel) => void;
  readonly onSubmitQuery: (query: string) => void;
  readonly onOpenPassageDocument: (hit: V312DemoPassageHit, hasDirDraft: boolean) => void;
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

export function V312McpSettingsScene(props: V312McpSettingsSceneProps) {
  const {
    queryInput,
    submittedQuery,
    mode,
    detailLevel,
    focusedPassageId,
    onQueryInputChange,
    onModeChange,
    onDetailLevelChange,
    onSubmitQuery,
    onOpenPassageDocument,
  } = props;

  // 1. 开放范围
  const [enabledDomainIds, setEnabledDomainIds] = useState<string[]>(() =>
    V312_DEMO_DOMAINS.filter((d) => d.defaultEnabled).map((d) => d.id),
  );
  const openConceptCount = useMemo(() => {
    const enabled = new Set(enabledDomainIds);
    return V312_DEMO_DOMAINS.reduce(
      (sum, d) => (enabled.has(d.id) ? sum + d.conceptCount : sum),
      0,
    );
  }, [enabledDomainIds]);

  // 2. 开放给外部助手的目录
  const defaultDirs = useMemo(
    () => V312_DEMO_DIRS.filter((d) => !d.excluded && d.defaultEnabled).map((d) => d.path),
    [],
  );
  const [savedDirsEnabled, setSavedDirsEnabled] = useState(true);
  const [draftDirsEnabled, setDraftDirsEnabled] = useState(true);
  const [savedDirPaths, setSavedDirPaths] = useState<string[]>(defaultDirs);
  const [draftDirPaths, setDraftDirPaths] = useState<string[]>(defaultDirs);

  const hasDirDraft =
    draftDirsEnabled !== savedDirsEnabled || !sameStringSet(draftDirPaths, savedDirPaths);
  const isAuthorized = savedDirsEnabled && savedDirPaths.length > 0;

  const toggleItem = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string,
    checked: boolean,
  ) => {
    setter((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)));
  };

  const handleSaveDirs = () => {
    setSavedDirsEnabled(draftDirsEnabled);
    setSavedDirPaths(draftDirPaths);
    toast.success("目录授权已保存");
  };

  return (
    <div className="flex flex-col gap-4" data-testid="v312-mcp-settings-scene">
      {/* 1. 开放范围 */}
      <Card
        size="small"
        title="开放范围"
        extra={
          <Typography.Text type="secondary" className="tabular-nums">
            {openConceptCount}
          </Typography.Text>
        }
      >
        <div className="flex flex-col items-start gap-2">
          {V312_DEMO_DOMAINS.map((domain) => (
            <Checkbox
              key={domain.id}
              checked={enabledDomainIds.includes(domain.id)}
              onChange={(e) => toggleItem(setEnabledDomainIds, domain.id, e.target.checked)}
            >
              <span>{domain.name}</span>
              <Typography.Text type="secondary" className="micro ml-2 tabular-nums">
                {domain.conceptCount}
              </Typography.Text>
            </Checkbox>
          ))}
        </div>
      </Card>

      {/* 2. 开放给外部助手的目录 */}
      <Card
        size="small"
        title="开放给外部助手的目录"
        extra={
          <div className="flex items-center gap-2">
            <Switch
              size="small"
              checked={draftDirsEnabled}
              onChange={setDraftDirsEnabled}
              aria-label="目录开放总开关"
            />
            <Tooltip title="保存目录设置">
              <Button
                type={hasDirDraft ? "primary" : "text"}
                size="small"
                disabled={!hasDirDraft}
                icon={<Save aria-hidden="true" />}
                aria-label="保存目录设置"
                onClick={handleSaveDirs}
              />
            </Tooltip>
          </div>
        }
      >
        <div className="flex flex-col items-start gap-2">
          {V312_DEMO_DIRS.map((dir) => (
            <Checkbox
              key={dir.path}
              disabled={dir.excluded || !draftDirsEnabled}
              checked={!dir.excluded && draftDirPaths.includes(dir.path)}
              onChange={(e) => toggleItem(setDraftDirPaths, dir.path, e.target.checked)}
            >
              <Typography.Text type={dir.excluded ? "secondary" : undefined}>
                {dir.label}
              </Typography.Text>
              {dir.excluded ? (
                <Typography.Text type="secondary" className="micro ml-2">
                  已排除
                </Typography.Text>
              ) : null}
            </Checkbox>
          ))}
        </div>
      </Card>

      {/* 3. 命名令牌 */}
      <V312TokensCard />

      {/* 4. 快速接入 */}
      <V312QuickConnectCard />

      {/* 5. 检索测试 */}
      <V312McpTestCard
        queryInput={queryInput}
        submittedQuery={submittedQuery}
        mode={mode}
        detailLevel={detailLevel}
        hasDirDraft={hasDirDraft}
        isAuthorized={isAuthorized}
        focusedPassageId={focusedPassageId}
        onQueryInputChange={onQueryInputChange}
        onModeChange={onModeChange}
        onDetailLevelChange={onDetailLevelChange}
        onSubmitQuery={onSubmitQuery}
        onOpenPassageDocument={(hit) => onOpenPassageDocument(hit, hasDirDraft)}
      />

      {/* 6. 最近调用记录 */}
      <V312AuditLogsCard />

      {/* 7. 只读工具 */}
      <V312ToolsCard />
    </div>
  );
}

function V312AuditLogsCard() {
  const { token } = theme.useToken();
  const logs = useMemo(() => [...V312_DEMO_MCP_LOGS].reverse(), []);

  return (
    <Card
      size="small"
      title="最近调用记录"
      extra={
        <Tooltip title="刷新调用记录">
          <Button
            type="text"
            size="small"
            icon={<RefreshCw aria-hidden="true" />}
            aria-label="刷新调用记录"
            onClick={() => toast.success("已刷新")}
          />
        </Tooltip>
      }
    >
      <div className="flex flex-col divide-y" style={{ borderColor: token.colorBorderSecondary }}>
        {logs.map((row) => (
          <div
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  background: row.status === "ok" ? token.colorSuccess : token.colorWarning,
                }}
              />
              <Typography.Text strong>{row.tokenName}</Typography.Text>
              <Typography.Text code className="micro">
                {row.toolName}
              </Typography.Text>
              <Typography.Text type="secondary" className="micro truncate">
                {row.querySummary}
              </Typography.Text>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <Typography.Text type="secondary" className="micro tabular-nums">
                {row.durationMs} ms
              </Typography.Text>
              <Typography.Text type="secondary" className="micro tabular-nums">
                {row.time}
              </Typography.Text>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function V312ToolsCard() {
  return (
    <Card
      size="small"
      title="只读工具"
      extra={
        <Typography.Text type="secondary" className="tabular-nums">
          {V312_DEMO_TOOLS.length}
        </Typography.Text>
      }
    >
      <Collapse
        size="small"
        defaultActiveKey={[]}
        items={[
          {
            key: "tools",
            label: "展开查看",
            children: (
              <div className="flex flex-col gap-1.5">
                {V312_DEMO_TOOLS.map((tool) => (
                  <div key={tool.name} className="flex items-center gap-3">
                    <Typography.Text>{tool.label}</Typography.Text>
                    <Typography.Text code type="secondary" className="micro">
                      {tool.name}
                    </Typography.Text>
                  </div>
                ))}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}
