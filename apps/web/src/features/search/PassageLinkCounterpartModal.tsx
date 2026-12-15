import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import type { PassageLinkRelationType, PassageRecord } from "@cheeses/shared";
import { Modal, Radio, Typography, theme } from "antd";
import { useEffect, useState } from "react";

const COUNTERPART_MODAL_TITLES: Record<PassageLinkRelationType, string> = {
  corrects: "当前原段更正了哪一段？",
  followup: "当前原段是哪一段的后续？",
  same_event: "当前原段与哪一段是同一事件？",
};

export interface PassageLinkCounterpartModalProps {
  open: boolean;
  relationType: PassageLinkRelationType | null;
  targetPassage: PassageRecord | null;
  candidates: readonly PassageRecord[];
  onCancel: () => void;
  onConfirm: (counterpart: PassageRecord) => Promise<void>;
}

export function PassageLinkCounterpartModal({
  open,
  relationType,
  targetPassage,
  candidates,
  onCancel,
  onConfirm,
}: PassageLinkCounterpartModalProps) {
  const { token } = theme.useToken();
  const [selectedId, setSelectedId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setSelectedId("");
    }
  }, [open]);

  const selectedPeer = candidates.find((c) => c.passage_id === selectedId) ?? null;
  const modalTitle = relationType ? COUNTERPART_MODAL_TITLES[relationType] : "选择原记录";

  return (
    <Modal
      open={open}
      title={modalTitle}
      onCancel={onCancel}
      onOk={async () => {
        if (!selectedPeer) return;
        setSubmitting(true);
        try {
          await onConfirm(selectedPeer);
        } finally {
          setSubmitting(false);
        }
      }}
      okText="确认关联"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: !selectedPeer }}
      width={600}
      destroyOnHidden
      modalRender={(node) => <div data-testid="passage-counterpart-modal">{node}</div>}
    >
      <div className="space-y-4 pt-2">
        {targetPassage ? (
          <div
            className="space-y-1.5 rounded-[8px] p-3"
            style={{
              background: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <DetailSectionLabel label="当前原段" />
            <div className="micro font-mono" style={{ color: token.colorTextTertiary }}>
              {targetPassage.document_title || targetPassage.relative_path} L
              {targetPassage.start_line}
            </div>
            <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
              {targetPassage.content}
            </Typography.Paragraph>
          </div>
        ) : null}

        <div className="space-y-2">
          <DetailSectionLabel label="原记录" meta={candidates.length} />
          <Radio.Group
            value={selectedId}
            onChange={(event) => setSelectedId(String(event.target.value))}
            className="flex max-h-[300px] w-full flex-col gap-2 overflow-y-auto"
          >
            {candidates.map((cand) => {
              const isSelected = cand.passage_id === selectedId;
              return (
                <div
                  key={cand.passage_id}
                  className="rounded-[8px] p-3 transition-colors duration-150"
                  style={{
                    background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
                    border: `1px solid ${
                      isSelected ? token.colorPrimaryBorder : token.colorBorderSecondary
                    }`,
                  }}
                >
                  <Radio
                    value={cand.passage_id}
                    className="w-full items-start"
                    data-testid={`counterpart-radio-${cand.passage_id}`}
                  >
                    <div className="space-y-1">
                      <div className="micro font-medium" style={{ color: token.colorText }}>
                        {cand.document_title || cand.relative_path}（L{cand.start_line}）
                      </div>
                      <div style={{ color: token.colorTextSecondary }}>
                        {cand.content.slice(0, 160)}
                      </div>
                    </div>
                  </Radio>
                </div>
              );
            })}
          </Radio.Group>
        </div>
      </div>
    </Modal>
  );
}
