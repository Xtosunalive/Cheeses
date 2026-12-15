import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Typography, theme } from "antd";
import { useState } from "react";
import { MismatchReassignModal } from "./MismatchReassignModal";
import type { ReassignCandidate } from "./problem-files-helpers";

export interface DocumentMismatchBannerProps {
  documentId: string;
}

export function DocumentMismatchBanner({ documentId }: DocumentMismatchBannerProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);

  const problemsQuery = useQuery({
    queryKey: queryKeys.problemFiles,
    queryFn: () => passagesApiClient.listProblemFiles(),
  });

  const problemItem = problemsQuery.data?.items.find(
    (item) => item.document_id === documentId && item.needs_review_links.length > 0,
  );
  const firstLink = problemItem?.needs_review_links[0] ?? null;

  if (problemsQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        title="检查引用失配状态失败"
        action={
          <Button size="small" onClick={() => void problemsQuery.refetch()}>
            重试
          </Button>
        }
        data-testid="doc-mismatch-banner-error"
      />
    );
  }

  if (!problemItem || !firstLink) {
    return null;
  }

  const handleConfirm = async (candidate: ReassignCandidate) => {
    try {
      await passagesApiClient.rebindPassageLink(firstLink.link_id, {
        side: firstLink.side,
        anchor: {
          document_id: problemItem.document_id,
          relative_path: problemItem.relative_path,
          block_id: null,
          selector: {
            exact: candidate.excerpt.slice(0, 200) || " ",
            prefix: "",
            suffix: "",
          },
          last_start_line: candidate.lineStart,
          last_end_line: candidate.lineEnd,
        },
      });
      setModalOpen(false);
      toast.success("已重新定位引用段落");
      await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重新定位失败");
    }
  };

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] px-4 py-3"
        style={{
          background: token.colorBgLayout,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
        data-testid="doc-mismatch-banner"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: token.colorWarning }}
            />
            <Typography.Text strong style={{ color: token.colorText }}>
              引用失效
            </Typography.Text>
            <span className="micro" style={{ color: token.colorTextTertiary }}>
              原位置：第 {firstLink.last_start_line} 行
            </span>
          </div>
          <div className="micro" style={{ color: token.colorTextSecondary }}>
            原段内容已变动或移动，请重新指认本篇新段落。
          </div>
        </div>

        <Button
          size="small"
          type="primary"
          onClick={() => setModalOpen(true)}
          data-testid="doc-mismatch-reassign-btn"
        >
          重新定位
        </Button>
      </div>

      <MismatchReassignModal
        open={modalOpen}
        item={problemItem}
        link={firstLink}
        onCancel={() => setModalOpen(false)}
        onConfirm={handleConfirm}
      />
    </>
  );
}
