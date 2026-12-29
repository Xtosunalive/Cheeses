import type { BackupRestoreCheckResponse } from "@cheeses/shared";
import { Alert, Button, Descriptions, Popconfirm, Space, Typography, theme } from "antd";
import { RotateCcw } from "lucide-react";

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

export function BackupRestoreCheckResult({
  checkResult,
  busy,
  onRun,
}: {
  checkResult: BackupRestoreCheckResponse;
  busy: boolean;
  onRun: (fileSha: string) => void;
}) {
  const { token } = theme.useToken();
  return (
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
        <Descriptions.Item label="新增文件">{checkResult.summary.files_to_add}</Descriptions.Item>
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
          title="恢复后将复活以下历史凭据，请确认"
          description={
            <Space orientation="vertical" size={2}>
              {checkResult.will_revive_disabled_accounts.length > 0 ? (
                <span>已禁用账号：{checkResult.will_revive_disabled_accounts.join("、")}</span>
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
          onConfirm={() => onRun(checkResult.archive_sha256)}
        >
          <Button
            type="primary"
            danger
            size="small"
            icon={<RotateCcw />}
            loading={busy}
            data-testid="btn-backup-run"
          >
            确认恢复
          </Button>
        </Popconfirm>
      </div>
    </div>
  );
}
