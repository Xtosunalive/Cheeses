import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Field";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert } from "antd";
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
    <Dialog
      open={open}
      onClose={handleClose}
      title="导入笔记"
      description="仅登记库内已有笔记，不复制原文，也不会改动原始文件内容。"
      maxWidthClass="max-w-[460px]"
      testId="register-document-dialog"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={handleClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={handleSubmit}
            disabled={mutation.isPending}
            data-testid="btn-submit-register-document"
          >
            {mutation.isPending ? "登记中..." : "登记导入"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {errorMsg ? (
          <div data-testid="register-document-error">
            <Alert type="error" showIcon title={errorMsg} />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="register-relative-path"
            className="t-12 font-medium text-[var(--text-secondary)]"
          >
            库内相对路径<span style={{ color: "var(--red-10)" }}> *</span>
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
          <p className="t-12 text-[var(--text-muted)]">
            请填写相对于当前知识库根目录的路径（系统会自动跳过概念目录与隐藏目录）。
          </p>
        </div>
      </div>
    </Dialog>
  );
}
