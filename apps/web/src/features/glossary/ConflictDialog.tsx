import { Alert, Button, Modal } from "antd";

export interface ConflictDialogProps {
  open: boolean;
  conceptName: string;
  onReloadDisk: () => void;
  onCancel: () => void;
  isReloading: boolean;
}

export function ConflictDialog({
  open,
  conceptName,
  onReloadDisk,
  onCancel,
  isReloading,
}: ConflictDialogProps) {
  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title="检测到外部修改冲突"
      width={460}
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
      <Alert
        type="error"
        showIcon
        title={`概念「${conceptName}」已被外部修改`}
        description="为防止覆盖你在本地文件或 Obsidian 中的手动更改，本次保存已被拦截。选择「重新加载磁盘最新」将放弃网页端未保存修改并同步磁盘最新内容；选择「取消」可保留当前表单内容以便对照。"
      />
    </Modal>
  );
}
