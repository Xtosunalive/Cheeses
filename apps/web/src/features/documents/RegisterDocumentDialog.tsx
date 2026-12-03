import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, theme } from "antd";
import { useState } from "react";

export interface RegisterDocumentDialogProps {
  open: boolean;
  onClose: () => void;
  onRegistered: (documentId: string) => void;
}

export function RegisterDocumentDialog({
  open,
  onClose,
  onRegistered,
}: RegisterDocumentDialogProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [relativePath, setRelativePath] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleClose = () => {
    setRelativePath("");
    setErrorMsg(null);
    onClose();
  };

  const mutation = useMutation({
    mutationFn: apiClient.registerDocument,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      setRelativePath("");
      setErrorMsg(null);
      toast.success("笔记已登记入池");
      onRegistered(res.document.id);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "导入登记失败，请检查路径后重试。");
    },
  });

  const handleSubmit = () => {
    const trimmed = relativePath.trim();
    if (!trimmed) {
      setErrorMsg("请输入库内笔记的相对路径。");
      return;
    }
    setErrorMsg(null);
    mutation.mutate({ relative_path: trimmed });
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      title={
        <div>
          <div className="t-18 font-semibold">导入笔记</div>
          <div className="t-12 mt-1 font-normal" style={{ color: token.colorTextSecondary }}>
            仅登记库内已有笔记，不复制原文，也不会改动原始文件内容。
          </div>
        </div>
      }
      width={460}
      destroyOnHidden
      modalRender={(node) => <div data-testid="register-document-dialog">{node}</div>}
      footer={
        <>
          <Button onClick={handleClose}>取消</Button>
          <Button
            type="primary"
            onClick={handleSubmit}
            disabled={mutation.isPending}
            data-testid="btn-submit-register-document"
          >
            {mutation.isPending ? "登记中..." : "登记导入"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 pt-2">
        {errorMsg ? (
          <div data-testid="register-document-error">
            <Alert type="error" showIcon title={errorMsg} />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="register-relative-path"
            className="t-12 font-medium"
            style={{ color: token.colorTextSecondary }}
          >
            库内相对路径<span style={{ color: token.colorError }}> *</span>
          </label>
          <Input
            id="register-relative-path"
            value={relativePath}
            onChange={(e) => setRelativePath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="例如：notes/kafka.md"
            data-testid="register-document-path-input"
          />
          <p className="t-12" style={{ color: token.colorTextTertiary }}>
            请填写相对于当前知识库根目录的路径（系统会自动跳过概念目录与隐藏目录）。
          </p>
        </div>
      </div>
    </Modal>
  );
}
