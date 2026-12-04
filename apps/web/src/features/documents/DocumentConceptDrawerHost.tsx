import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { CertifiedConceptDetail } from "@/features/concepts";
import { PendingConceptDetail } from "@/features/concepts";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { ExpandOutlined } from "@ant-design/icons";
import { Button, Drawer, Space, Tag } from "antd";
import { QuickCreateConceptForm } from "./QuickCreateConceptForm";

export type DocumentConceptDrawerTarget =
  | { kind: "pending"; entityKey: string; pendingKey: string; name: string; lineNo: number | null }
  | {
      kind: "certified";
      entityKey: string;
      conceptId: string;
      name: string;
      lineNo: number | null;
    }
  | {
      kind: "create";
      selectedText: string;
      lineNo: number;
      excerpt: string;
      existingConflictName?: string;
    };

export interface DocumentConceptDrawerHostProps {
  drawerTarget: DocumentConceptDrawerTarget | null;
  onClose: () => void;
  documentId: string;
  documentRelativePath: string;
  documentContentHash: string;
  libraryName: string;
  sourceTags: string[];
  onSelectDocument: (documentId: string) => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onQuickCreated: (conceptId: string, conceptName: string, lineNo: number | null) => void;
  onPendingConfirmed: (conceptId: string, conceptName: string, lineNo: number | null) => void;
  onDrawerNameResolved: (resolvedName: string) => void;
  /** Swap the drawer to another certified concept (peer navigation inside the drawer). */
  onSwitchDrawerConcept: (conceptId: string) => void;
}

export function DocumentConceptDrawerHost({
  drawerTarget,
  onClose,
  documentId,
  documentRelativePath,
  documentContentHash,
  libraryName,
  sourceTags,
  onSelectDocument,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onQuickCreated,
  onPendingConfirmed,
  onDrawerNameResolved,
  onSwitchDrawerConcept,
}: DocumentConceptDrawerHostProps) {
  const { confirmLeaveThrough } = useUnsavedExitGuard();

  // AC-R7-07 抽屉出口确认：Esc / 遮罩 / 关闭按钮经统一守卫桥（脏会话存在时先确认）
  const requestClose = (afterClose?: () => void) => {
    confirmLeaveThrough(() => {
      onClose();
      afterClose?.();
    });
  };

  return (
    <Drawer
      open={Boolean(drawerTarget)}
      onClose={() => requestClose()}
      getContainer={false}
      placement="right"
      mask={false}
      size="min(480px, 100vw)"
      destroyOnHidden
      rootStyle={{ position: "absolute" }}
      title={
        drawerTarget ? (
          drawerTarget.kind === "create" ? (
            <Space size={8} className="min-w-0">
              <span className="truncate font-semibold">新建概念：{drawerTarget.selectedText}</span>
              <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                划词提炼
              </Tag>
            </Space>
          ) : (
            <Space size={8} className="min-w-0">
              <span className="truncate font-semibold">{drawerTarget.name}</span>
              <ConceptStatusBadge
                certification={drawerTarget.kind === "certified" ? "certified" : "pending"}
                formatStatus="valid"
              />
            </Space>
          )
        ) : null
      }
      extra={
        drawerTarget && drawerTarget.kind !== "create" ? (
          <Button
            size="small"
            icon={<ExpandOutlined />}
            onClick={() => {
              const current = drawerTarget;
              requestClose(() => {
                if (current.kind === "certified") {
                  onOpenCertifiedConcept(current.conceptId);
                } else {
                  onOpenPendingConcept(current.pendingKey);
                }
              });
            }}
            data-testid="btn-drawer-open-full-concept"
          >
            全屏打开概念页
          </Button>
        ) : null
      }
      styles={{
        body: { padding: 16 },
      }}
    >
      <div data-testid="doc-concept-drawer">
        {drawerTarget?.kind === "create" ? (
          <QuickCreateConceptForm
            key={`${drawerTarget.selectedText}-${drawerTarget.lineNo}-${drawerTarget.existingConflictName ?? ""}`}
            initialName={drawerTarget.selectedText}
            existingConflictName={drawerTarget.existingConflictName}
            documentId={documentId}
            relativePath={documentRelativePath}
            contentHash={documentContentHash}
            lineNo={drawerTarget.lineNo}
            excerpt={drawerTarget.excerpt}
            suggestedTags={sourceTags}
            onCreated={(conceptId, conceptName) =>
              onQuickCreated(conceptId, conceptName, drawerTarget.lineNo)
            }
            onCancel={() => requestClose()}
          />
        ) : drawerTarget?.kind === "pending" ? (
          <PendingConceptDetail
            key={drawerTarget.entityKey}
            mode="drawer"
            pendingKey={drawerTarget.pendingKey}
            suggestedTags={sourceTags}
            onConfirmed={(conceptId) =>
              onPendingConfirmed(conceptId, drawerTarget.name, drawerTarget.lineNo)
            }
            onRejected={() => requestClose()}
            onOpenDocument={(targetDocId) => {
              if (targetDocId === documentId) {
                onClose();
              } else {
                onSelectDocument(targetDocId);
              }
            }}
          />
        ) : drawerTarget?.kind === "certified" ? (
          <CertifiedConceptDetail
            key={drawerTarget.entityKey}
            mode="drawer"
            conceptId={drawerTarget.conceptId}
            libraryName={libraryName}
            onOpenConcept={(targetId) => confirmLeaveThrough(() => onSwitchDrawerConcept(targetId))}
            onOpenPendingConcept={(pendingKey) =>
              confirmLeaveThrough(() => onOpenPendingConcept(pendingKey))
            }
            onOpenDocument={(targetDocId) => {
              if (targetDocId === documentId) {
                requestClose();
              } else {
                requestClose(() => onSelectDocument(targetDocId));
              }
            }}
            onOpenInGraph={(targetConceptId) => {
              requestClose(() => onOpenInGraph(targetConceptId));
            }}
            onBackToOrigin={() => requestClose()}
            onTitleResolved={onDrawerNameResolved}
          />
        ) : null}
      </div>
    </Drawer>
  );
}
