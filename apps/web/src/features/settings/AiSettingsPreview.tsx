import { ZoneDocTreePicker } from "@/components/shell/ZoneDocTreePicker";
import { getLibraryGeneration } from "@/lib/api-client";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { DocumentTreeNode } from "@cheeses/shared";
import { Button, Card, Divider, Select, Switch, Tooltip, Typography } from "antd";
import { Save } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AiScopeCard, type AiScopeDraft } from "./AiScopeCard";

export function readSettingsPreview() {
  try {
    if (getLibraryGeneration() !== 0) return null;
    const value = JSON.parse(window.localStorage.getItem("chez37.settings") ?? "null");
    if (
      value?.fixture !== "chez37-isolated" ||
      typeof value.libraryId !== "string" ||
      !value.libraryId
    ) {
      return null;
    }
    const scenario: unknown = value.scenario;
    if (
      scenario === "local" ||
      scenario === "cloud" ||
      scenario === "empty" ||
      scenario === "fail"
    ) {
      return { libraryId: String(value.libraryId), scenario } as const;
    }
  } catch {
    return null;
  }
  return null;
}

const documents = [
  { id: "note-1", directory: "交接", name: "早班" },
  { id: "note-2", directory: "交接", name: "晚班" },
  { id: "note-3", directory: "东馆", name: "巡检" },
  { id: "note-4", directory: "场地预约", name: "音乐会" },
].map((doc) => ({ ...doc, path: `${doc.directory}/${doc.name}.md` }));
const directories = [...new Set(documents.map((doc) => doc.directory))];
const directoryTree = directories.map((name) => ({ name, path: name, kind: "dir" as const }));
const cloudTree: DocumentTreeNode[] = directoryTree.map((dir) => ({
  ...dir,
  children: documents
    .filter((doc) => doc.directory === dir.path)
    .map((doc) => ({
      kind: "file",
      name: doc.name,
      path: doc.path,
      document_id: doc.id,
    })),
}));

function coveredDocuments(scope: AiScopeDraft) {
  return documents.filter(
    (doc) =>
      scope.linkedDocIds.includes(doc.id) ||
      scope.linkedDirPrefixes.some((dir) => doc.path.startsWith(`${dir}/`)),
  );
}

const models = [
  { value: "local", label: "本机　Ollama / Qwen3 8B" },
  { value: "cloud", label: "云端　百炼 / Qwen Plus" },
];

interface PreviewProps {
  scenario: NonNullable<ReturnType<typeof readSettingsPreview>>["scenario"];
  children: ReactNode;
}

// 仅供隔离样稿使用。许可、目录和模拟失败都只保留在本次挂载中。
export function AiSettingsPreview({ scenario, children }: PreviewProps) {
  const [model, setModel] = useState(scenario === "cloud" ? "cloud" : "local");
  const [localDirs, setLocalDirs] = useState(scenario === "empty" ? [] : directories.slice(0, 2));
  const [cloudScope, setCloudScope] = useState<AiScopeDraft>({
    linkedDirPrefixes: ["交接"],
    linkedDocIds: [],
  });
  const [draft, setDraft] = useState<AiScopeDraft | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [failOnce, setFailOnce] = useState(scenario === "fail");
  const [feedback, setFeedback] = useState("");
  const local = model === "local";
  const saved = local ? localDirs : cloudScope.linkedDirPrefixes;
  const paths = local
    ? saved
    : [
        ...saved,
        ...documents
          .filter((doc) => cloudScope.linkedDocIds.includes(doc.id))
          .map((doc) => doc.path),
      ];
  const dirty = draft !== null;
  useDirtySessionRegistration("preview-ai-scope", dirty, "尚未保存的整理范围");

  function editScope(next: AiScopeDraft) {
    const previous = local ? { linkedDirPrefixes: localDirs, linkedDocIds: [] } : cloudScope;
    const same = (a: string[], b: string[]) =>
      a.length === b.length && a.every((v) => b.includes(v));
    setDraft(
      same(next.linkedDirPrefixes, previous.linkedDirPrefixes) &&
        same(next.linkedDocIds, previous.linkedDocIds)
        ? null
        : next,
    );
    setFeedback("");
  }

  function saveScope(next: AiScopeDraft) {
    const previous = coveredDocuments(
      local ? { linkedDirPrefixes: localDirs, linkedDocIds: [] } : cloudScope,
    );
    const coverage = coveredDocuments(next);
    const expanded = coverage.some((doc) => !previous.includes(doc));
    if (local) setLocalDirs(next.linkedDirPrefixes);
    else setCloudScope(next);
    setDraft(null);
    if (expanded || !coverage.length) {
      setEnabled(false);
    }
    setFeedback(expanded ? "范围已扩大，请重新允许自动整理。" : "范围已保存。");
  }

  function toggle(next: boolean) {
    if (failOnce) {
      setFailOnce(false);
      setFeedback("保存失败，请重试。");
      return;
    }
    setEnabled(next);
    setFeedback(next ? "已保存。" : "已关闭，后续自动整理已停止。");
  }

  return (
    <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
      {!local && (
        <AiScopeCard
          preview={{
            tree: cloudTree,
            saved: cloudScope,
            draft,
            onChange: editScope,
            onSave: saveScope,
          }}
        />
      )}
      <Card size="small" title="策略开关" data-testid="ai-preferences-card">
        <div className="flex flex-col gap-3" data-testid="auto-notes">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Typography.Text strong>当前库：场馆值班笔记</Typography.Text>
            <Select
              aria-label="模型去向"
              className="w-64 max-w-full"
              options={models}
              value={model}
              disabled={dirty}
              onChange={(value) => {
                setModel(value);
                setEnabled(false);
                setFeedback("模型去向已变，请重新允许自动整理。");
              }}
            />
          </div>
          {local && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Typography.Text>本机目录</Typography.Text>
                <Tooltip title="保存本机目录" trigger={["hover", "focus"]}>
                  <Button
                    size="small"
                    aria-label="保存本机目录"
                    icon={<Save />}
                    disabled={!draft}
                    onClick={() => draft && saveScope(draft)}
                  />
                </Tooltip>
              </div>
              <ZoneDocTreePicker
                tree={directoryTree}
                linkedDocIds={[]}
                linkedDirPrefixes={draft?.linkedDirPrefixes ?? localDirs}
                onChange={editScope}
              />
            </div>
          )}
          <Typography.Text>
            {local ? "本机已保存" : "云端已允许"}：{paths.join("、") || "暂无"}
          </Typography.Text>
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Typography.Text strong className="block">
                自动整理新笔记
              </Typography.Text>
              <Typography.Text className="block" type="secondary">
                从下次扫描起整理新增和改动的笔记。范围内的旧笔记可供对照，也可用「AI 发现」补跑。
              </Typography.Text>
              <output className="block">
                {dirty ? "请先保存范围。" : !paths.length ? "请先选择并保存范围。" : feedback}
              </output>
            </div>
            <Switch
              aria-label="自动整理新笔记"
              checked={enabled}
              disabled={!enabled && (dirty || !paths.length)}
              onChange={toggle}
            />
          </div>
        </div>
        <Divider />
        {children}
      </Card>
    </div>
  );
}
