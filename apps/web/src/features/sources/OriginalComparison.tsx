import { SidePanelSection } from "@/components/shell/SidePanel";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { KnowledgePack, PassageRecord } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Collapse, Spin, Typography, theme } from "antd";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { ComparisonEmptyState, ComparisonEmptyText } from "./comparison-empty";
import { analysisHint, groupHeadline, groupStatusLabel, titleOf } from "./comparison-topic";

/**
 * v3.7 W5「对照原文」（UI-R21-01/02/03、UI-R22-01、UI-R24-03/04）：
 * - 按读者动态投影真实知识包（`GET /api/documents/:id/evidence-pack`）；零组呈真空态，
 *   本人另按已可见配置与 `organize_failed` 判别原因并就近重试（UI-R9-01）；
 * - 失权/切库走既有事件失效刷新 + 服务端逐请求核对；搜索右栏只列含本段的组，
 *   文档引用区默认收起、展开才请求、换文档恢复收起；
 * - 组状态固定三态；点击出处先重取复核（失配提示「暂时找不到原句」）再回源定位；
 *   单成员组只呈原段；历史起点非空时提示「历史记录无法从原文重建」。
 */

export interface OriginalComparisonProps {
  documentId: string;
  path: string;
  passage?: PassageRecord;
  /** 返回态：直接展开原句折叠（出处返回路径恢复用）。 */
  expandQuotes?: boolean;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
}

const collapseStyles = {
  header: { paddingInline: 0 },
  body: { padding: 0 },
} as const;

function packRange(passage?: PassageRecord) {
  return passage != null ? { startLine: passage.start_line, endLine: passage.end_line } : undefined;
}

/** 选段生命周期标识：切对象/切段/退出即变化，迟到的回源复核一律丢弃（UI-R21-03）。 */
const LOCATE_LIFECYCLE_GONE = "gone";

function locateLifecycleKey(documentId: string, passage?: PassageRecord): string {
  return passage != null
    ? `${documentId}|${passage.passage_id}|${passage.document_id}|${passage.start_line}-${passage.end_line}`
    : `${documentId}|doc`;
}

/**
 * 选段生命周期守卫（UI-R21-03）：标识随每次渲染同步刷新（props 的纯派生值，双渲染幂等），
 * 组件卸载即置空——等待中的回源复核在返回时核对标识，失配即丢弃（不跳转、不改内容、
 * 不误报「找不到原句」），绝不让旧请求的返回触发新对象的导航。
 */
function useLocateLifecycle(documentId: string, passage?: PassageRecord): RefObject<string> {
  const lifecycleRef = useRef<string>(LOCATE_LIFECYCLE_GONE);
  lifecycleRef.current = locateLifecycleKey(documentId, passage);
  useEffect(() => {
    return () => {
      lifecycleRef.current = LOCATE_LIFECYCLE_GONE;
    };
  }, []);
  return lifecycleRef;
}

export function OriginalComparison(props: OriginalComparisonProps) {
  if (props.passage != null) {
    return <ComparisonBody {...props} passage={props.passage} enabled withSection />;
  }
  // 文档引用区形态（UI-R22-01）：默认仅一行「对照原文」折叠，展开才请求。
  return <DocumentComparisonCollapsed {...props} />;
}

/** 文档引用区折叠形态：destroyOnHidden 保证未展开零请求，换文档随 key 重挂恢复收起。 */
function DocumentComparisonCollapsed(props: OriginalComparisonProps) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div data-testid="comparison-document">
      <Collapse
        ghost
        destroyOnHidden
        styles={collapseStyles}
        expandIconPlacement="end"
        activeKey={expanded ? ["comparison"] : []}
        onChange={(keys) => setExpanded(keys.length > 0)}
        items={[
          {
            key: "comparison",
            label: <Typography.Text strong>对照原文</Typography.Text>,
            children: <ComparisonBody {...props} enabled />,
          },
        ]}
      />
    </div>
  );
}

function ComparisonBody(
  props: OriginalComparisonProps & {
    readonly documentId: string;
    readonly passage?: PassageRecord;
    readonly enabled: boolean;
    /** 搜索右栏形态：包一层「对照原文」区块标题（测试锚点 comparison-passage）。 */
    readonly withSection?: boolean;
  },
) {
  const { passage, enabled, withSection } = props;
  const range = packRange(passage);
  const queryClient = useQueryClient();
  // 选段生命周期（UI-R21-03）：切对象/切段/退出后，迟到响应一律丢弃，旧失配提示清空。
  const lifecycleRef = useLocateLifecycle(props.documentId, passage);
  const packQuery = useQuery({
    queryKey: queryKeys.documentEvidencePack(props.documentId, range),
    queryFn: () => apiClient.getDocumentEvidencePack(props.documentId, range),
    enabled,
    // 迟到响应由 react-query 按键隔离：切对象/换文档丢弃旧内容（UI-R21-03）。
    staleTime: 0,
    // 失权/切库及时清空走既有事件失效刷新（M17 changes-poller 全量失效 + 切库
    // queryClient.clear），安全核对始终在服务端逐请求执行，不以定时轮询代替。
  });
  // 出处复核失配（UI-R21-02）：收回旧摘录与跳转，原处提示「暂时找不到原句」；
  // 切对象/切段即清空旧失配——失配只属于当时那一段（render 期比对生命周期重置）。
  const [lost, setLost] = useState(false);
  const [lostLifecycle, setLostLifecycle] = useState(() =>
    locateLifecycleKey(props.documentId, passage),
  );
  const lifecycleNow = locateLifecycleKey(props.documentId, passage);
  if (lostLifecycle !== lifecycleNow) {
    setLostLifecycle(lifecycleNow);
    setLost(false);
  }
  // 错误态清缓存（含失权 404/403）：旧 data 不得继续渲染。effect 内执行。
  useEffect(() => {
    if (packQuery.isError) {
      queryClient.removeQueries({
        queryKey: queryKeys.documentEvidencePack(props.documentId, range),
      });
    }
  }, [packQuery.isError, queryClient, props.documentId, range]);

  let body: ReactNode = null;
  if (packQuery.isPending) {
    body = (
      <output aria-label="正在读取原文" className="flex justify-center py-3">
        <Spin size="small" />
      </output>
    );
  } else {
    const error = packQuery.error;
    const errorStatus = error instanceof ApiClientError ? error.status : undefined;
    if (packQuery.isError) {
      // 诚实四态：错误状态绝不复用旧缓存数据（404/403 后 data 仍在
      // 会继续渲染旧组）；失权/不存在与从无一致清空展示。
      if (errorStatus !== 403 && errorStatus !== 404) {
        // 读取失败仍能看原段和引用（UI-R21-06）：就近重试，绝不显示假零值。
        body = (
          <Alert
            type="error"
            title="读取原文失败"
            action={
              <Button
                size="small"
                onClick={() => void packQuery.refetch()}
                data-testid="comparison-retry"
              >
                重试
              </Button>
            }
            data-testid="comparison-error"
          />
        );
      } else {
        // 404/403 与无权一致：纯真空态（不判别自动整理原因，零配置提示）。
        body = <ComparisonEmptyText />;
      }
    } else {
      const pack = packQuery.data?.pack ?? null;
      const organizeFailed = packQuery.data?.organize_failed ?? false;
      if (lost) {
        body = <Alert type="warning" title="暂时找不到原句" data-testid="comparison-lost" />;
      } else if (!pack || pack.groups.length === 0) {
        // 零组（UI-R9-01 / AC-R9-16）：本人按已可见配置与失败标记判别原因，其他读者纯真空态。
        body = (
          <ComparisonEmptyState
            path={props.path}
            organizeFailed={organizeFailed}
            onRetrySuccess={() => void packQuery.refetch()}
          />
        );
      } else {
        body = (
          <ComparisonGroups
            pack={pack}
            {...props}
            lifecycleRef={lifecycleRef}
            onLocateLost={() => setLost(true)}
          />
        );
      }
    }
  }
  if (!body) return null;
  if (!withSection) return <>{body}</>;
  return (
    <SidePanelSection title="对照原文" variant="flush" testId="comparison-passage">
      {body}
    </SidePanelSection>
  );
}

type ComparisonBodyProps = {
  readonly documentId: string;
  readonly passage?: PassageRecord;
  readonly enabled: boolean;
  readonly withSection?: boolean;
};

type ComparisonGroupsProps = Omit<ComparisonBodyProps, "enabled" | "withSection"> & {
  readonly pack: KnowledgePack;
  /** 出处复核失配回调（收回旧摘录与跳转，改显「暂时找不到原句」）。 */
  readonly onLocateLost: () => void;
  /** 选段生命周期守卫：迟到响应按当前标识核对，失配即丢弃（UI-R21-03）。 */
  readonly lifecycleRef: RefObject<string>;
};

function ComparisonGroups({ pack, lifecycleRef, ...props }: ComparisonGroupsProps) {
  const ordered = [...pack.groups].sort((a, b) => {
    const aSeq = Math.min(...a.members.map((member) => member.source_sequence));
    const bSeq = Math.min(...b.members.map((member) => member.source_sequence));
    return aSeq - bSeq || (a.group_id < b.group_id ? -1 : 1);
  });
  return (
    <div className="space-y-3 pb-2" data-testid="comparison-groups">
      {ordered.map((group) => (
        <ComparisonGroup
          key={group.group_id}
          pack={pack}
          group={group}
          {...props}
          lifecycleRef={lifecycleRef}
        />
      ))}
      {pack.history_started_at != null ? (
        <Typography.Text
          type="secondary"
          className="micro block"
          data-testid="comparison-history-note"
        >
          出处提示：历史记录无法从原文重建
        </Typography.Text>
      ) : null}
    </div>
  );
}

interface ComparisonGroupProps {
  readonly pack: KnowledgePack;
  readonly group: KnowledgePack["groups"][number];
  readonly documentId: string;
  readonly passage?: PassageRecord;
  readonly expandQuotes?: boolean;
  readonly onOpenDocument?: (documentId: string, lineNo?: number) => void;
  readonly onJumpCurrentLine?: (lineNo: number) => void;
  /** 出处复核失配回调（父层收回旧摘录与跳转并提示）。 */
  readonly onLocateLost: () => void;
  /** 选段生命周期守卫：迟到响应按当前标识核对，失配即丢弃（UI-R21-03）。 */
  readonly lifecycleRef: RefObject<string>;
}

function ComparisonGroup(props: ComparisonGroupProps) {
  const { pack, group, passage, expandQuotes, onOpenDocument, onJumpCurrentLine, onLocateLost } =
    props;
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [verifying, setVerifying] = useState(false);
  const range = packRange(passage);
  const hint = analysisHint(group.analysis_status, group.analysis_reason);
  const statusLabel = groupStatusLabel(pack, group.group_id, group.status);

  async function locate(evidenceId: string, documentId: string, line: number) {
    // 生命周期令牌在点击时取值：等待返回后核对，切对象/切段/退出即丢弃（UI-R21-03），
    // 旧请求的返回绝不触发跳转或改变新内容。
    const lifecycleToken = props.lifecycleRef.current;
    setVerifying(true);
    try {
      // 回源前复核（UI-R21-02）：重取知识包，失配即收回旧摘录与跳转。
      const fresh = await queryClient.fetchQuery({
        queryKey: queryKeys.documentEvidencePack(props.documentId, range),
        queryFn: () => apiClient.getDocumentEvidencePack(props.documentId, range),
        staleTime: 0,
      });
      if (props.lifecycleRef.current !== lifecycleToken) return;
      const freshGroup = fresh.pack.groups.find((item) => item.group_id === group.group_id);
      const member = freshGroup?.members.find((item) => item.evidence_id === evidenceId);
      if (!freshGroup || !member) {
        onLocateLost();
        return;
      }
      if (passage != null && documentId === passage.document_id && onJumpCurrentLine) {
        onJumpCurrentLine(line);
      } else {
        onOpenDocument?.(documentId, line);
      }
    } catch {
      if (props.lifecycleRef.current === lifecycleToken) onLocateLost();
    } finally {
      setVerifying(false);
    }
  }

  const rows = (
    <div className="min-w-0 space-y-3 pb-2 [overflow-wrap:anywhere]">
      {group.members.map((member) => {
        const selected =
          passage != null &&
          member.document_id === passage.document_id &&
          member.start_line === passage.start_line &&
          member.end_line === passage.end_line;
        return (
          <div key={member.evidence_id} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <button
                type="button"
                className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left hover:underline focus-visible:underline"
                style={{ color: token.colorLink }}
                disabled={verifying}
                onClick={() =>
                  void locate(member.evidence_id, member.document_id, member.start_line)
                }
                data-testid={`comparison-locate-${member.evidence_id}`}
              >
                {titleOf(member.relative_path)} L{member.start_line}
              </button>
              <Typography.Text type="secondary" className="micro">
                {member.event_date ?? "日期未知"}
              </Typography.Text>
            </div>
            {selected ? (
              <Typography.Text type="secondary">所选原段</Typography.Text>
            ) : (
              <div style={{ color: token.colorText }}>{member.excerpt}</div>
            )}
          </div>
        );
      })}
    </div>
  );

  if (group.members.length === 1) {
    // 一条只显示原话（零编号堆叠、零徽标）。
    return <div data-testid="comparison-group">{rows}</div>;
  }
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]" data-testid="comparison-group">
      <Typography.Text strong>AI 提示：{groupHeadline(group)}</Typography.Text>
      {hint ? (
        <Typography.Text type="secondary" className="micro block">
          {hint}
        </Typography.Text>
      ) : null}
      <Collapse
        ghost
        size="small"
        defaultActiveKey={expandQuotes ? ["quotes"] : []}
        styles={collapseStyles}
        items={[
          {
            key: "quotes",
            label: statusLabel,
            children: rows,
          },
        ]}
      />
    </div>
  );
}
