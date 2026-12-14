import { toast } from "@/lib/toast";
import { Button, Typography, theme } from "antd";
import { useState } from "react";
import { MismatchReassignModal } from "./MismatchReassignModal";
import { MOCK_PROBLEM_FILES } from "./mock-problem-files";

export interface DocumentMismatchBannerProps {
  documentId: string;
}

export function DocumentMismatchBanner({ documentId }: DocumentMismatchBannerProps) {
  const { token } = theme.useToken();
  const [modalOpen, setModalOpen] = useState(false);
  const [resolved, setResolved] = useState(false);

  const mismatchItem = MOCK_PROBLEM_FILES.find(
    (item) => item.documentId === documentId && item.kind === "link_mismatch",
  );

  if (!mismatchItem || resolved) {
    return null;
  }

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
            {mismatchItem.lineNo ? (
              <span className="micro" style={{ color: token.colorTextTertiary }}>
                原位置：第 {mismatchItem.lineNo} 行
              </span>
            ) : null}
          </div>
          <div className="micro" style={{ color: token.colorTextSecondary }}>
            {mismatchItem.reason}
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
        item={modalOpen ? mismatchItem : null}
        onCancel={() => setModalOpen(false)}
        onConfirm={() => {
          setResolved(true);
          setModalOpen(false);
          toast.success("已重新定位引用段落");
        }}
      />
    </>
  );
}
