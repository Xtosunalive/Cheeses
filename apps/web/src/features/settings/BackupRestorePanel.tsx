import { apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type {
  BackupExportResponse,
  BackupRestoreCheckResponse,
  BackupRestoreRunResponse,
} from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Popconfirm, Space, Tag, Typography, theme } from "antd";
import { Archive, RotateCcw, Upload } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";

export function buildBackupRestoreRiskText(summary: BackupRestoreCheckResponse["summary"]) {
  const differences = [
    summary.files_to_replace > 0 ? `替换 ${summary.files_to_replace} 个` : "",
    summary.files_to_add > 0 ? `新增 ${summary.files_to_add} 个` : "",
    summary.files_to_remove > 0 ? `移除 ${summary.files_to_remove} 个` : "",
  ].filter(Boolean);
  return `预检通过只表示归档完整、可执行恢复，不代表备份包与当前库完全一致。${
    differences.length > 0
      ? `当前库与备份包存在文件差异（${differences.join("、")}）；确认后会以备份包为准回滚知识数据。`
      : "当前库与备份包文件清单一致；确认后会以备份包为准回滚知识数据。"
  }原始笔记只补回缺失项，现有新增和修改会保留。`;
}

/**
 * 设置 → 备份与恢复（v2.0 M15，AC-R20-01 / 剧本 18）：
 * - 卡片 1：整包导出 `.tar.gz`（展示 `archive_sha256`、文件数、空目录数、大小）；
 * - 卡片 2：上传归档 `check` 预检（展示补回/跳过文档数与复活账号/令牌提示）→ `run` 确认恢复。
 */
export function BackupRestorePanel() {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [exportResult, setExportResult] = useState<Omit<BackupExportResponse, "created_at"> | null>(
    null,
  );
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [checkResult, setCheckResult] = useState<BackupRestoreCheckResponse | null>(null);
  const [runResult, setRunResult] = useState<BackupRestoreRunResponse | null>(null);

  const exportMutation = useMutation({
    mutationFn: apiClient.exportBackup,
    onMutate: () => setExportResult(null),
    onSuccess: (res) => {
      setExportResult(res);
      toast.success(`整包备份已生成：${res.filename}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "导出备份失败，请重试。");
    },
  });

  const checkMutation = useMutation({
    mutationFn: (file: File) => apiClient.checkBackupRestore(file),
    onMutate: () => {
      setCheckResult(null);
      setRunResult(null);
    },
    onSuccess: (res) => {
      setCheckResult(res);
      toast.success("归档预检通过，请核对摘要后确认恢复");
    },
    onError: (err) => {
      setCheckResult(null);
      toast.error(err instanceof Error ? err.message : "归档预检失败，请检查归档完整性。");
    },
  });

  const runMutation = useMutation({
    mutationFn: ({ file, sha }: { file: File; sha: string }) =>
      apiClient.runBackupRestore(file, { archive_sha256: sha }),
    onSuccess: async (res) => {
      setCheckResult(null);
      setSelectedFile(null);
      setRunResult(res);
      toast.success(`恢复完成（审计序号 #${res.audit_seq}）`);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "执行恢复失败，请重试。");
    },
  });

  const busy = checkMutation.isPending || runMutation.isPending;

  const handleFileSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setCheckResult(null);
    setRunResult(null);
    event.target.value = "";
  };

  return (
    <div className="flex flex-col gap-4" data-testid="settings-backup-panel">
      <Card
        size="small"
        title="整包导出"
        extra={
          <Button
            type="primary"
            size="small"
            icon={<Archive />}
            loading={exportMutation.isPending}
            onClick={() => exportMutation.mutate()}
            data-testid="btn-backup-export"
          >
            导出整包 (.tar.gz)
          </Button>
        }
        data-testid="backup-export-card"
      >
        <div className="space-y-3">
          <Typography.Text type="secondary">
            在维护锁内导出脱敏数据库快照与知识内容集（排除本机密钥与运行时缓存）。
          </Typography.Text>

          {exportResult ? (
            <Descriptions size="small" column={1} bordered data-testid="backup-export-result">
              <Descriptions.Item label="归档文件名">{exportResult.filename}</Descriptions.Item>
              <Descriptions.Item label="归档校验值">
                <Typography.Text copyable code data-testid="backup-export-sha256">
                  {exportResult.archive_sha256}
                </Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label="内容统计">
                文件 {exportResult.file_count} 个 / 空目录 {exportResult.empty_dir_count} 个 / 大小{" "}
                {exportResult.size_bytes} 字节
              </Descriptions.Item>
            </Descriptions>
          ) : null}
        </div>
      </Card>

      <Card size="small" title="归档预检与恢复" data-testid="backup-restore-card">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              disabled={busy}
              type="file"
              accept=".tar.gz,.tgz,application/gzip"
              className="hidden"
              onChange={handleFileSelected}
              data-testid="backup-restore-file-input"
            />
            <Button
              size="small"
              disabled={busy}
              icon={<Upload />}
              onClick={() => fileInputRef.current?.click()}
              data-testid="btn-backup-select-file"
            >
              选择归档文件
            </Button>
            {selectedFile ? (
              <Tag data-testid="backup-selected-filename">{selectedFile.name}</Tag>
            ) : (
              <Typography.Text type="secondary">尚未选择 .tar.gz 备份包</Typography.Text>
            )}
            <Button
              size="small"
              type="primary"
              disabled={!selectedFile || busy}
              loading={checkMutation.isPending}
              onClick={() => {
                if (selectedFile) checkMutation.mutate(selectedFile);
              }}
              data-testid="btn-backup-check"
            >
              上传并预检
            </Button>
          </div>

          {checkResult && selectedFile ? (
            <div
              className="space-y-3 rounded-[6px] p-3"
              style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              data-testid="backup-check-result"
            >
              <Descriptions size="small" column={2} bordered>
                <Descriptions.Item label="归档校验值" span={2}>
                  <Typography.Text code data-testid="backup-check-sha256">
                    {checkResult.archive_sha256}
                  </Typography.Text>
                </Descriptions.Item>
                <Descriptions.Item label="补回原始文档">
                  <span data-testid="backup-check-restore-docs">
                    {checkResult.summary.source_docs_to_restore}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="跳过保留现网文档">
                  <span data-testid="backup-check-skip-docs">
                    {checkResult.summary.source_docs_skipped_existing}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="替换文件">
                  {checkResult.summary.files_to_replace}
                </Descriptions.Item>
                <Descriptions.Item label="新增文件">
                  {checkResult.summary.files_to_add}
                </Descriptions.Item>
                <Descriptions.Item label="移除文件">
                  {checkResult.summary.files_to_remove}
                </Descriptions.Item>
                <Descriptions.Item label="空目录数">
                  {checkResult.summary.empty_dirs_count}
                </Descriptions.Item>
              </Descriptions>

              <Alert
                type={checkResult.summary.files_to_remove > 0 ? "warning" : "info"}
                showIcon
                title="预检结果说明"
                description={buildBackupRestoreRiskText(checkResult.summary)}
                data-testid="backup-check-risk-explanation"
              />

              {checkResult.will_revive_disabled_accounts.length > 0 ||
              checkResult.will_revive_revoked_tokens.length > 0 ? (
                <Alert
                  type="warning"
                  showIcon
                  message="恢复后将复活以下历史凭据，请确认"
                  description={
                    <Space orientation="vertical" size={2}>
                      {checkResult.will_revive_disabled_accounts.length > 0 ? (
                        <span>
                          已禁用账号：{checkResult.will_revive_disabled_accounts.join("、")}
                        </span>
                      ) : null}
                      {checkResult.will_revive_revoked_tokens.length > 0 ? (
                        <span>已吊销令牌：{checkResult.will_revive_revoked_tokens.join("、")}</span>
                      ) : null}
                    </Space>
                  }
                  data-testid="backup-check-revive-warning"
                />
              ) : null}

              <div className="flex justify-end">
                <Popconfirm
                  title="确认执行整包恢复？"
                  description="将回滚本体、概念与协作库，原始笔记仅补回缺失项且原地保留现网新增与修改。"
                  okText="执行恢复"
                  cancelText="取消"
                  disabled={busy}
                  onConfirm={() =>
                    runMutation.mutate({ file: selectedFile, sha: checkResult.archive_sha256 })
                  }
                >
                  <Button
                    type="primary"
                    danger
                    size="small"
                    icon={<RotateCcw />}
                    loading={runMutation.isPending}
                    data-testid="btn-backup-run"
                  >
                    确认恢复
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ) : null}

          {runResult ? (
            <Alert
              type="success"
              showIcon
              message={`恢复完成：恢复文件 ${runResult.restored_files} 个、空目录 ${runResult.restored_empty_dirs} 个（审计序号 #${runResult.audit_seq}）`}
              data-testid="backup-run-result"
            />
          ) : null}
        </div>
      </Card>
    </div>
  );
}
