import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ProblemFileItem, ProblemFileNeedsReviewLink } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Modal, Radio, Spin, Typography, theme } from "antd";
import { useEffect, useMemo, useState } from "react";
import {
  type ReassignCandidate,
  extractDocumentParagraphCandidates,
} from "./problem-files-helpers";

export interface MismatchReassignModalProps {
  open: boolean;
  item: ProblemFileItem;
  link: ProblemFileNeedsReviewLink;
  onCancel: () => void;
  onConfirm: (candidate: ReassignCandidate) => Promise<void>;
}

export function MismatchReassignModal({
  open,
  item,
  link,
  onCancel,
  onConfirm,
}: MismatchReassignModalProps) {
  const { token } = theme.useToken();
  const [submitting, setSubmitting] = useState(false);

  const docQuery = useQuery({
    queryKey: queryKeys.documentDetail(item.document_id),
    queryFn: () => apiClient.getDocumentDetail(item.document_id),
    enabled: open,
  });

  const candidates = useMemo(
    () => extractDocumentParagraphCandidates(docQuery.data?.content_markdown ?? ""),
    [docQuery.data?.content_markdown],
  );

  const [selectedId, setSelectedId] = useState<string>("");

  useEffect(() => {
    if (!open) {
      setSelectedId("");
    }
  }, [open]);

  const selectedCandidate = candidates.find((c) => c.id === selectedId) ?? null;

  return (
    <Modal
      open={open}
      title="重新定位引用"
      onCancel={onCancel}
      onOk={async () => {
        if (!selectedCandidate) return;
        setSubmitting(true);
        try {
          await onConfirm(selectedCandidate);
        } finally {
          setSubmitting(false);
        }
      }}
      okText="确认定位"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: !selectedCandidate }}
      width={620}
      destroyOnHidden
      modalRender={(node) => <div data-testid="mismatch-reassign-modal">{node}</div>}
    >
      <div className="space-y-4 pt-2">
        <div
          className="space-y-2 rounded-[8px] p-3"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <DetailSectionLabel label="原引用段落" />
          <div
            className="micro flex flex-wrap items-center gap-3"
            style={{ color: token.colorTextTertiary }}
          >
            <span className="font-mono">{item.relative_path}</span>
            <span>原位置：第 {link.last_start_line} 行</span>
          </div>
          {link.exact ? (
            <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
              {link.exact}
            </Typography.Paragraph>
          ) : null}
          {!link.peer_hidden && link.peer_relative_path ? (
            <div className="micro" style={{ color: token.colorTextSecondary }}>
              关联目标：{link.peer_relative_path}
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <DetailSectionLabel label="选择新段落" meta={candidates.length} />
          {docQuery.isLoading ? (
            <div className="flex justify-center py-6">
              <Spin size="small" />
            </div>
          ) : docQuery.isError ? (
            <Alert
              type="error"
              showIcon
              title="读取文档内容失败"
              description={docQuery.error instanceof Error ? docQuery.error.message : "请重试"}
              action={
                <Button size="small" onClick={() => void docQuery.refetch()}>
                  重试
                </Button>
              }
              data-testid="mismatch-reassign-error"
            />
          ) : candidates.length === 0 ? (
            <Empty description="当前文档暂无可选段落" />
          ) : (
            <Radio.Group
              value={selectedId}
              onChange={(event) => setSelectedId(String(event.target.value))}
              className="flex max-h-[300px] w-full flex-col gap-2 overflow-y-auto"
            >
              {candidates.map((cand) => {
                const isSelected = cand.id === selectedId;
                return (
                  <div
                    key={cand.id}
                    className="rounded-[8px] p-3 transition-colors duration-150"
                    style={{
                      background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
                      border: `1px solid ${
                        isSelected ? token.colorPrimaryBorder : token.colorBorderSecondary
                      }`,
                    }}
                  >
                    <Radio value={cand.id} className="w-full items-start">
                      <div className="space-y-1">
                        <div className="micro flex flex-wrap items-center gap-2">
                          <span
                            className="font-mono font-medium"
                            style={{ color: token.colorText }}
                          >
                            L{cand.lineStart}–L{cand.lineEnd}
                          </span>
                        </div>
                        <div style={{ color: token.colorTextSecondary }}>{cand.excerpt}</div>
                      </div>
                    </Radio>
                  </div>
                );
              })}
            </Radio.Group>
          )}
        </div>
      </div>
    </Modal>
  );
}
