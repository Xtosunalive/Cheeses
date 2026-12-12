import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Select, Tag, Tooltip, Typography, theme } from "antd";
import { ArrowRight, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { ConceptSynonymClustersSection } from "./ConceptSynonymClustersSection";
import { type ConflictProposalContext, extractConflictFields } from "./ConflictDialog";

export interface ConceptTermsTabProps {
  data: ConceptDetailResponse;
  disabled: boolean;
  reloadNonce?: number;
  onOpenConcept: (conceptId: string) => void;
  onConflict: (ctx?: ConflictProposalContext) => void;
}

/**
 * 概念详情 Tab 2「术语」（ADR-090）：
 * - 上下位概念列表（`BROADER` outgoing = 上位概念，incoming = 下位概念）；
 * - `aliases[]` 局部编辑保存（仅提交 `aliases` + `expected_file_sha256`）。
 */
export function ConceptTermsTab({
  data,
  disabled,
  reloadNonce = 0,
  onOpenConcept,
  onConflict,
}: ConceptTermsTabProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [aliases, setAliases] = useState<string[]>(data.concept.aliases);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lastConceptIdRef = useRef(data.concept.id);
  const lastReloadNonceRef = useRef(reloadNonce);
  const baseFileShaRef = useRef(data.file_sha256);
  const baseAliasesRef = useRef<string[]>(data.concept.aliases);

  const isDirty =
    JSON.stringify(aliases.map((a) => a.trim()).filter(Boolean)) !==
    JSON.stringify(data.concept.aliases);

  useDirtySessionRegistration(
    `concept-terms-${data.concept.id}`,
    isDirty,
    `概念「${data.concept.name}」的未保存别名修改`,
  );

  useEffect(() => {
    const conceptChanged = lastConceptIdRef.current !== data.concept.id;
    const forceReload = lastReloadNonceRef.current !== reloadNonce;
    if (conceptChanged || forceReload) {
      lastConceptIdRef.current = data.concept.id;
      lastReloadNonceRef.current = reloadNonce;
      baseFileShaRef.current = data.file_sha256;
      baseAliasesRef.current = data.concept.aliases;
      setAliases(data.concept.aliases);
      setErrorMsg(null);
      return;
    }
    if (!isDirty) {
      baseFileShaRef.current = data.file_sha256;
      baseAliasesRef.current = data.concept.aliases;
      setAliases(data.concept.aliases);
      setErrorMsg(null);
    }
  }, [data.concept.id, data.concept.aliases, data.file_sha256, isDirty, reloadNonce]);

  const saveMutation = useMutation({
    mutationFn: (nextAliases: string[]) =>
      apiClient.updateConcept(data.concept.id, {
        name: data.concept.name,
        summary: data.concept.summary,
        key_points: data.concept.key_points,
        aliases: nextAliases,
        expected_file_sha256: baseFileShaRef.current,
      }),
    onSuccess: async (res, nextAliases) => {
      setErrorMsg(null);
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交别名变更申请，等待域维护者审批");
        setAliases(data.concept.aliases);
      } else {
        baseFileShaRef.current = res.file_sha256;
        baseAliasesRef.current = nextAliases;
        toast.success("已保存别名");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err, nextAliases) => {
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
                baseSnapshot: { aliases: baseAliasesRef.current },
                patchPayload: {
                  name: data.concept.name,
                  summary: data.concept.summary,
                  key_points: data.concept.key_points,
                  aliases: nextAliases,
                  expected_file_sha256: baseFileShaRef.current,
                },
              }
            : undefined,
        );
        return;
      }
      setErrorMsg(err instanceof ApiClientError ? err.message : "保存别名失败");
    },
  });

  const broaderRelations = data.relations.filter(
    (rel) => rel.relation_type.toUpperCase() === "BROADER" && rel.direction === "outgoing",
  );
  const narrowerRelations = data.relations.filter(
    (rel) => rel.relation_type.toUpperCase() === "BROADER" && rel.direction === "incoming",
  );

  return (
    <div className="space-y-6" data-testid="concept-terms-tab">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <DetailSectionLabel label="同义词 / 别名" meta={aliases.length} />
          <Tooltip title="保存别名">
            <Button
              type="primary"
              size="small"
              icon={<Save />}
              aria-label="保存别名"
              disabled={!isDirty || disabled}
              loading={saveMutation.isPending}
              onClick={() =>
                saveMutation.mutate(
                  Array.from(new Set(aliases.map((a) => a.trim()).filter(Boolean))),
                )
              }
              data-testid="btn-save-aliases"
            />
          </Tooltip>
        </div>

        {errorMsg ? <Alert type="error" showIcon title={errorMsg} /> : null}

        <Select
          mode="tags"
          className="w-full"
          disabled={disabled}
          value={aliases}
          onChange={(vals) => setAliases(vals)}
          placeholder="输入别名后按回车添加"
          tokenSeparators={[",", "，"]}
          data-testid="input-aliases-local"
        />
      </section>

      <section className="space-y-3">
        <DetailSectionLabel
          label="上下位概念"
          meta={broaderRelations.length + narrowerRelations.length}
        />

        {broaderRelations.length === 0 && narrowerRelations.length === 0 ? (
          <Typography.Text type="secondary">暂无上下位概念关系</Typography.Text>
        ) : (
          <div className="space-y-2">
            {broaderRelations.map((rel) => (
              <div
                key={rel.id}
                className="flex items-center gap-2 rounded-lg px-3 py-2"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                data-testid="term-broader-item"
              >
                <Tag style={{ marginInlineEnd: 0 }}>上位概念</Tag>
                <ArrowRight aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                <button
                  type="button"
                  onClick={() => onOpenConcept(rel.peer_id)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                  style={{ color: token.colorPrimary }}
                >
                  {rel.peer_name}
                </button>
              </div>
            ))}
            {narrowerRelations.map((rel) => (
              <div
                key={rel.id}
                className="flex items-center gap-2 rounded-lg px-3 py-2"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                data-testid="term-narrower-item"
              >
                <Tag style={{ marginInlineEnd: 0 }}>下位概念</Tag>
                <ArrowRight aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                <button
                  type="button"
                  onClick={() => onOpenConcept(rel.peer_id)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                  style={{ color: token.colorPrimary }}
                >
                  {rel.peer_name}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <ConceptSynonymClustersSection
        clusters={data.synonym_clusters ?? []}
        fileSha256={data.file_sha256}
        disabled={disabled}
      />
    </div>
  );
}
