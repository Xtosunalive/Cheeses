import { MergeConflictDiffView } from "@/features/governance";
import type { ApiClientError } from "@/lib/api-client";
import { Alert, Button, Modal } from "antd";

export interface ConflictProposalContext {
  conceptId: string;
  conflictFields: string[];
  baseFileSha256: string;
  baseSnapshot?: Record<string, unknown>;
  patchPayload: Record<string, unknown>;
}

export function extractConflictFields(err: ApiClientError): string[] {
  if (!err.details) return [];
  return err.details.map((d) => d.field).filter((f): f is string => Boolean(f));
}

export interface ConflictDialogProps {
  open: boolean;
  conceptName: string;
  onReloadDisk: () => void;
  onCancel: () => void;
  isReloading: boolean;
  conflictContext?: ConflictProposalContext | null;
  onProposalCreated?: () => void;
}

export function ConflictDialog({
  open,
  conceptName,
  onReloadDisk,
  onCancel,
  isReloading,
  conflictContext,
  onProposalCreated,
}: ConflictDialogProps) {
  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title={conflictContext ? "检测到协同编辑冲突" : "检测到外部修改冲突"}
      width={500}
      destroyOnHidden
      modalRender={(node) => <div data-testid="conflict-409-dialog">{node}</div>}
      footer={
        <>
          <Button onClick={onCancel} disabled={isReloading} data-testid="btn-conflict-cancel">
            取消
          </Button>
          <Button
            type="primary"
            danger
            onClick={onReloadDisk}
            loading={isReloading}
            data-testid="btn-conflict-reload"
          >
            {isReloading ? "重新加载中..." : "重新加载磁盘最新"}
          </Button>
        </>
      }
    >
      {conflictContext ? (
        <MergeConflictDiffView
          conceptId={conflictContext.conceptId}
          conceptName={conceptName}
          conflictFields={conflictContext.conflictFields}
          baseFileSha256={conflictContext.baseFileSha256}
          baseSnapshot={conflictContext.baseSnapshot}
          patchPayload={conflictContext.patchPayload}
          onProposalCreated={onProposalCreated}
        />
      ) : (
        <Alert
          type="error"
          showIcon
          title={`概念「${conceptName}」已被外部修改`}
          description="为防止覆盖你在本地文件或 Obsidian 中的手动更改，本次保存已被拦截。选择「重新加载磁盘最新」将放弃网页端未保存修改并同步磁盘最新内容；选择「取消」可保留当前表单内容以便对照。"
        />
      )}
    </Modal>
  );
}
