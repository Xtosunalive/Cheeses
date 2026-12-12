import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { useAuthorDisplay } from "@/lib/author-display";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Tooltip, Typography } from "antd";
import { Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { type ConflictProposalContext, extractConflictFields } from "./ConflictDialog";

export interface ConceptPropertiesTabProps {
  data: ConceptDetailResponse;
  disabled: boolean;
  reloadNonce?: number;
  onConflict: (ctx?: ConflictProposalContext) => void;
}

interface PropRow {
  rowId: string;
  key: string;
  value: string;
}

let propRowSeq = 0;
function nextRowId(): string {
  propRowSeq += 1;
  return `prop-${propRowSeq}`;
}

function toRows(properties: Record<string, string | number | boolean>): PropRow[] {
  return Object.entries(properties).map(([key, value]) => ({
    rowId: nextRowId(),
    key,
    value: String(value),
  }));
}

function toNormalizedRecord(
  properties: Record<string, string | number | boolean>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(properties)) {
    const trimmed = k.trim();
    if (trimmed) out[trimmed] = String(v);
  }
  return out;
}

function toRecord(rows: readonly PropRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (k) out[k] = row.value.trim();
  }
  return out;
}

function validatePropRows(rows: readonly PropRow[]): string | null {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) {
      return "存在空的属性名，请填写属性名或删除空行。";
    }
    const lower = key.toLowerCase();
    if (seen.has(lower)) {
      return `存在重复的属性名「${key}」，请合并或修改后再保存。`;
    }
    seen.add(lower);
  }
  return null;
}

/**
 * 概念详情 Tab 6「自定义属性」（ADR-090）：
 * 自由键值对局部编辑，仅提交 `properties` + `expected_file_sha256`。
 */
export function ConceptPropertiesTab({
  data,
  disabled,
  reloadNonce = 0,
  onConflict,
}: ConceptPropertiesTabProps) {
  const queryClient = useQueryClient();
  // v2.0 M18（R18）：创建者部门+角色消歧展示；组织数据不可用时退化为不渲染（既有展示）。
  const { displayAuthor } = useAuthorDisplay();
  const creatorText = displayAuthor(data.concept.created_by_user_id);
  const [rows, setRows] = useState<PropRow[]>(() => toRows(data.concept.properties));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lastConceptIdRef = useRef(data.concept.id);
  const lastReloadNonceRef = useRef(reloadNonce);
  const baseFileShaRef = useRef(data.file_sha256);
  const basePropsRef = useRef<Record<string, string>>(toNormalizedRecord(data.concept.properties));

  const normalizedCurrent = toNormalizedRecord(data.concept.properties);
  const isDirty =
    rows.some((r) => !r.key.trim()) ||
    JSON.stringify(toRecord(rows)) !== JSON.stringify(normalizedCurrent);

  useDirtySessionRegistration(
    `concept-properties-${data.concept.id}`,
    isDirty,
    `概念「${data.concept.name}」的未保存属性修改`,
  );

  useEffect(() => {
    const conceptChanged = lastConceptIdRef.current !== data.concept.id;
    const forceReload = lastReloadNonceRef.current !== reloadNonce;
    if (conceptChanged || forceReload) {
      lastConceptIdRef.current = data.concept.id;
      lastReloadNonceRef.current = reloadNonce;
      baseFileShaRef.current = data.file_sha256;
      basePropsRef.current = toNormalizedRecord(data.concept.properties);
      setRows(toRows(data.concept.properties));
      setErrorMsg(null);
      return;
    }
    if (!isDirty) {
      baseFileShaRef.current = data.file_sha256;
      basePropsRef.current = toNormalizedRecord(data.concept.properties);
      setRows(toRows(data.concept.properties));
      setErrorMsg(null);
    }
  }, [data.concept.id, data.concept.properties, data.file_sha256, isDirty, reloadNonce]);

  const saveMutation = useMutation({
    mutationFn: (nextProps: Record<string, string>) =>
      apiClient.updateConcept(data.concept.id, {
        name: data.concept.name,
        summary: data.concept.summary,
        key_points: data.concept.key_points,
        properties: nextProps,
        expected_file_sha256: baseFileShaRef.current,
      }),
    onSuccess: async (res, nextProps) => {
      setErrorMsg(null);
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交属性变更申请，等待域维护者审批");
        setRows(toRows(data.concept.properties));
      } else {
        baseFileShaRef.current = res.file_sha256;
        basePropsRef.current = nextProps;
        toast.success("已保存自定义属性");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err, nextProps) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code !== "ACTIVE_LIBRARY_CHANGED"
      ) {
        onConflict(
          err.code === "MERGE_CONFLICT"
            ? {
                conceptId: data.concept.id,
                conflictFields: extractConflictFields(err),
                baseFileSha256: baseFileShaRef.current,
                baseSnapshot: { properties: basePropsRef.current },
                patchPayload: {
                  name: data.concept.name,
                  summary: data.concept.summary,
                  key_points: data.concept.key_points,
                  properties: nextProps,
                  expected_file_sha256: baseFileShaRef.current,
                },
              }
            : undefined,
        );
        return;
      }
      setErrorMsg(err instanceof ApiClientError ? err.message : "保存自定义属性失败");
    },
  });

  return (
    <div className="space-y-4" data-testid="concept-properties-tab">
      <div className="flex items-center justify-between gap-2">
        <DetailSectionLabel label="自定义属性" meta={rows.length} />
        <div className="flex items-center gap-2">
          <Tooltip title="添加属性">
            <Button
              size="small"
              icon={<Plus />}
              aria-label="添加属性"
              disabled={disabled}
              onClick={() =>
                setRows((prev) => [...prev, { rowId: nextRowId(), key: "", value: "" }])
              }
              data-testid="btn-add-property-row"
            />
          </Tooltip>
          <Tooltip title="保存属性">
            <Button
              type="primary"
              size="small"
              icon={<Save />}
              aria-label="保存属性"
              disabled={!isDirty || disabled}
              loading={saveMutation.isPending}
              onClick={() => {
                const validationErr = validatePropRows(rows);
                if (validationErr) {
                  setErrorMsg(validationErr);
                  return;
                }
                setErrorMsg(null);
                saveMutation.mutate(toRecord(rows));
              }}
              data-testid="btn-save-properties"
            />
          </Tooltip>
        </div>
      </div>

      {errorMsg ? <Alert type="error" showIcon title={errorMsg} /> : null}

      {creatorText ? (
        <Typography.Text type="secondary" data-testid="properties-creator">
          创建者：{creatorText}
        </Typography.Text>
      ) : null}

      {rows.length === 0 ? (
        <Typography.Text type="secondary">暂无自定义属性，可点击「添加属性」补充。</Typography.Text>
      ) : (
        <div className="space-y-2">
          {rows.map((row, idx) => (
            <div key={row.rowId} className="flex items-center gap-2">
              <Input
                placeholder="属性名"
                value={row.key}
                disabled={disabled}
                onChange={(e) =>
                  setRows((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                  )
                }
                data-testid={`prop-key-${idx}`}
              />
              <Input
                placeholder="属性值"
                value={row.value}
                disabled={disabled}
                onChange={(e) =>
                  setRows((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                  )
                }
                data-testid={`prop-val-${idx}`}
              />
              <Button
                type="text"
                size="small"
                icon={<Trash2 />}
                disabled={disabled}
                aria-label="删除属性"
                onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
