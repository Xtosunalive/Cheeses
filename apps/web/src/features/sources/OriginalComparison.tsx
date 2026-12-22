import { SidePanelSection } from "@/components/shell/SidePanel";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentDetailResponse, PassageRecord } from "@cheeses/shared";
import { QueryClientContext, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Collapse, Spin, Typography, theme } from "antd";
import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { type DemoNote, compareNotes, demoId, demoScene, selectedNote } from "./comparison-demo";

interface ComparisonProps {
  libraryName?: string;
  documentId: string;
  path: string;
  passage?: PassageRecord;
  restoreScene?: string;
  content?: string;
  onOpenDocument?: (id: string, line?: number) => void;
  onJumpCurrentLine?: (line: number) => void;
}

function useDemoScene() {
  const client = useContext(QueryClientContext);
  const subscribe = useCallback(
    (refresh: () => void) => {
      const unsubscribe = client?.getQueryCache().subscribe((event) => {
        if (
          event.query.queryKey[0] === queryKeys.libraries[0] &&
          (event.type === "updated" || event.type === "removed")
        )
          refresh();
      });
      window.addEventListener("storage", refresh);
      window.addEventListener("chez37.demo", refresh);
      window.addEventListener("focus", refresh);
      return () => {
        unsubscribe?.();
        window.removeEventListener("storage", refresh);
        window.removeEventListener("chez37.demo", refresh);
        window.removeEventListener("focus", refresh);
      };
    },
    [client],
  );
  return useSyncExternalStore(
    subscribe,
    () => (client ? demoScene(client) : ""),
    () => "",
  );
}

export function useComparisonSample(passage: PassageRecord) {
  const scene = useDemoScene();
  if (!scene) return false;
  const current = selectedNote(passage.relative_path, passage.document_id);
  return current?.quote === passage.content.trim() && current.line === passage.start_line;
}

const collapseStyles = {
  header: { paddingInline: 0 },
  body: { padding: 0 },
};

export function OriginalComparison(props: ComparisonProps) {
  const scene = useDemoScene();
  if (!scene) return null;
  const { path, documentId, content, passage, libraryName } = props;
  const current = selectedNote(path, documentId);
  if (!current || content?.replaceAll("\r\n", "\n").trim() !== current.body) return null;
  if (
    passage &&
    (passage.start_line !== current.line ||
      passage.end_line !== current.line ||
      passage.content.trim() !== current.quote)
  )
    return null;

  const identity = JSON.stringify([libraryName, documentId, passage?.passage_id]);
  const comparison = (
    <ComparisonRead key={identity + scene} {...props} current={current} scene={scene} />
  );
  if (passage) {
    return (
      <SidePanelSection title="对照原文" variant="flush" testId="comparison-passage">
        {comparison}
      </SidePanelSection>
    );
  }
  return (
    <div data-testid="comparison-document" key={identity}>
      <Collapse
        ghost
        destroyOnHidden
        styles={collapseStyles}
        expandIconPlacement="end"
        items={[
          {
            key: "comparison",
            label: <Typography.Text strong>对照原文</Typography.Text>,
            children: comparison,
          },
        ]}
      />
    </div>
  );
}

const reasons: Record<string, string> = {
  pending: "正在整理",
  noModel: "尚未配置模型",
  off: "自动整理未开启",
  scope: "当前目录未允许 AI 分析",
  denied: "未允许 AI 分析",
  tooLong: "原段过长，未分析",
};
const failures: Record<string, string> = {
  error: "读取原文失败",
  failed: "整理失败",
  interrupted: "整理中断",
  invalid: "原句核对失败",
};

function ComparisonRead({
  scene,
  current,
  ...props
}: ComparisonProps & { scene: string; current: DemoNote }) {
  const { token } = theme.useToken();
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  const [retried, setRetried] = useState(props.restoreScene === scene);
  const [lost, setLost] = useState(false);
  const delay = scene === "slow" && current.title === "早班" ? 3000 : 240;

  useEffect(() => {
    if (scene === "loading" || ready) return;
    const timer = window.setTimeout(() => setReady(true), delay);
    return () => window.clearTimeout(timer);
  }, [scene, delay, ready]);

  if (!ready)
    return (
      <output aria-label="正在读取原文" className="flex justify-center py-3">
        <Spin size="small" />
      </output>
    );
  if (lost) return <Alert type="warning" title="暂时找不到原句" />;
  if (failures[scene] && !retried) {
    return (
      <Alert
        type="error"
        title={failures[scene]}
        action={
          <Button
            size="small"
            onClick={() => {
              setReady(false);
              setRetried(true);
            }}
          >
            {scene === "interrupted" ? "补跑" : "重试"}
          </Button>
        }
      />
    );
  }

  const group = compareNotes(current, scene);
  if (reasons[scene] || !group) {
    return (
      <Typography.Text type="secondary">{reasons[scene] ?? "暂无可对照的原文"}</Typography.Text>
    );
  }

  function locate(item: DemoNote) {
    const id = demoId(item);
    // 仅核对已有缓存或拍摄快照，不发起额外读取。
    const cached = id
      ? client.getQueryData<DocumentDetailResponse>(queryKeys.documentDetail(id))
      : undefined;
    const body = cached?.content_markdown ?? item.body;
    if (
      scene === "stale" ||
      demoScene(client) !== scene ||
      !id ||
      demoId(current) !== props.documentId ||
      (cached && cached.document.relative_path !== item.path) ||
      body.replaceAll("\r\n", "\n").split("\n")[item.line - 1] !== item.quote
    ) {
      setLost(true);
      return;
    }
    if (item === current && props.onJumpCurrentLine) {
      props.onJumpCurrentLine(item.line);
    } else {
      props.onOpenDocument?.(id, item.line);
    }
  }

  const rows = (
    <div className="min-w-0 space-y-3 pb-2 [overflow-wrap:anywhere]">
      {group.members.map((item) => {
        const selected = props.passage && item === current;
        return (
          <div key={item.path} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <button
                type="button"
                className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left hover:underline focus-visible:underline"
                onClick={() => locate(item)}
              >
                <span style={{ color: token.colorLink }}>
                  {item.title} L{item.line}
                </span>
              </button>
              <Typography.Text type="secondary" className="micro">
                {(selected && props.passage?.event_date) || "日期未知"}
              </Typography.Text>
            </div>
            {selected ? (
              <Typography.Text type="secondary">所选原段</Typography.Text>
            ) : (
              <div>{item.quote}</div>
            )}
          </div>
        );
      })}
    </div>
  );
  if (group.members.length === 1) return rows;
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <Typography.Text strong>AI 提示：{group.topic}</Typography.Text>
      <div className="mt-1">{group.summary}</div>
      <Collapse
        ghost
        size="small"
        defaultActiveKey={props.restoreScene === scene ? ["quotes"] : []}
        styles={collapseStyles}
        items={[
          {
            key: "quotes",
            label: group.status === "可查看原句" ? group.status : `${group.status}，查看原句`,
            children: rows,
          },
        ]}
      />
    </div>
  );
}
