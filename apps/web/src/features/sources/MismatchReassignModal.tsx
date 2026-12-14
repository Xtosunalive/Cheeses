import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { Modal, Radio, Typography, theme } from "antd";
import { useEffect, useState } from "react";
import type { MockProblemFileItem } from "./mock-problem-files";

export interface MismatchReassignModalProps {
  item: MockProblemFileItem | null;
  onCancel: () => void;
  onConfirm: (itemId: string, candidateId: string) => void;
}

export function MismatchReassignModal({ item, onCancel, onConfirm }: MismatchReassignModalProps) {
  const { token } = theme.useToken();
  const candidates = item?.candidates ?? [];
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>(candidates[0]?.id ?? "");

  useEffect(() => {
    setSelectedCandidateId(item?.candidates?.[0]?.id ?? "");
  }, [item]);

  return (
    <Modal
      open={item !== null}
      title="重新定位引用"
      onCancel={onCancel}
      onOk={() => {
        if (item && selectedCandidateId) {
          onConfirm(item.id, selectedCandidateId);
        }
      }}
      okText="确认定位"
      cancelText="取消"
      okButtonProps={{ disabled: !selectedCandidateId }}
      width={620}
      destroyOnHidden
      modalRender={(node) => <div data-testid="mismatch-reassign-modal">{node}</div>}
    >
      {item ? (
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
              <span className="font-mono">{item.relativePath}</span>
              {item.lineNo ? <span>原位置：第 {item.lineNo} 行</span> : null}
            </div>
            {item.anchorQuote ? (
              <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
                {item.anchorQuote}
              </Typography.Paragraph>
            ) : null}
            {item.linkedTargetTitle ? (
              <div className="micro" style={{ color: token.colorTextSecondary }}>
                关联目标：{item.linkedTargetTitle}
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <DetailSectionLabel label="选择新段落" meta={candidates.length} />
            <Radio.Group
              value={selectedCandidateId}
              onChange={(event) => setSelectedCandidateId(String(event.target.value))}
              className="flex w-full flex-col gap-2"
            >
              {candidates.map((cand) => {
                const isSelected = cand.id === selectedCandidateId;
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
                          <span
                            className="rounded px-1.5 py-0.5"
                            style={{
                              background: token.colorFillQuaternary,
                              color: token.colorTextSecondary,
                            }}
                          >
                            {cand.matchHint}
                          </span>
                        </div>
                        <div style={{ color: token.colorTextSecondary }}>{cand.excerpt}</div>
                      </div>
                    </Radio>
                  </div>
                );
              })}
            </Radio.Group>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
