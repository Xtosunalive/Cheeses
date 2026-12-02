import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Textarea } from "@/components/ui/Field";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { RELATION_TYPES, RELATION_TYPE_DISPLAY_NAMES, type RelationType } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Select } from "antd";
import { useMemo, useState } from "react";

export interface CreateRelationDialogProps {
  open: boolean;
  sourceConceptId: string;
  sourceConceptName: string;
  onClose: () => void;
}

export function CreateRelationDialog({
  open,
  sourceConceptId,
  sourceConceptName,
  onClose,
}: CreateRelationDialogProps) {
  const queryClient = useQueryClient();
  const [targetId, setTargetId] = useState("");
  const [relationType, setRelationType] = useState<RelationType>("DEPENDS_ON");
  const [rationale, setRationale] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const certifiedQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    enabled: open,
  });

  const targetOptions = useMemo(() => {
    const items = certifiedQuery.data?.items ?? [];
    return items.filter(
      (item) =>
        item.certification === "certified" &&
        item.format_status === "valid" &&
        item.id !== sourceConceptId,
    );
  }, [certifiedQuery.data, sourceConceptId]);

  const effectiveTargetId = targetId || targetOptions[0]?.id || "";

  const reset = () => {
    setTargetId("");
    setRelationType("DEPENDS_ON");
    setRationale("");
    setErrorMsg(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const mutation = useMutation({
    mutationFn: apiClient.createRelation,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      handleClose();
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("新建关系失败，请重试。");
      }
    },
  });

  const handleSubmit = () => {
    if (!effectiveTargetId) {
      setErrorMsg("请先选择目标已确认概念。");
      return;
    }
    if (!rationale.trim()) {
      setErrorMsg("请填写关系成立依据。");
      return;
    }
    setErrorMsg(null);
    mutation.mutate({
      source_id: sourceConceptId,
      target_id: effectiveTargetId,
      relation_type: relationType,
      rationale: rationale.trim(),
      evidence: [],
    });
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="新建关联关系"
      description="仅允许在已确认概念之间建立显式关系。"
      maxWidthClass="max-w-[480px]"
      testId="create-relation-dialog"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={handleClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={handleSubmit}
            loading={mutation.isPending}
            disabled={targetOptions.length === 0}
            data-testid="btn-submit-create-relation"
          >
            {mutation.isPending ? "保存中..." : "新建关系"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {errorMsg ? (
          <div data-testid="create-relation-error">
            <Alert type="error" showIcon title={errorMsg} />
          </div>
        ) : null}

        <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2 t-13">
          <span className="t-12 text-[var(--text-muted)]">起点概念：</span>
          <span className="font-medium text-[var(--text-primary)]">{sourceConceptName}</span>
        </div>

        <div className="space-y-1.5">
          <div className="t-12 font-medium text-[var(--text-secondary)]">
            关系类型<span style={{ color: "var(--red-10)" }}> *</span>
          </div>
          <Select<RelationType>
            className="w-full"
            value={relationType}
            onChange={(val) => setRelationType(val)}
            options={RELATION_TYPES.map((typeKey) => ({
              value: typeKey,
              label: RELATION_TYPE_DISPLAY_NAMES[typeKey],
            }))}
            data-testid="relation-type-select"
          />
        </div>

        <div className="space-y-1.5">
          <div className="t-12 font-medium text-[var(--text-secondary)]">
            终点概念<span style={{ color: "var(--red-10)" }}> *</span>
          </div>
          {targetOptions.length === 0 ? (
            <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2 t-12 text-[var(--text-muted)]">
              暂无其他已确认概念可供关联，请先确认或新建另一个概念。
            </div>
          ) : (
            <Select<string>
              className="w-full"
              showSearch
              optionFilterProp="label"
              value={effectiveTargetId}
              onChange={(val) => setTargetId(val)}
              options={targetOptions.map((item) => ({
                value: item.id,
                label: item.name,
              }))}
              data-testid="relation-target-select"
            />
          )}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="relation-rationale-input"
            className="t-12 font-medium text-[var(--text-secondary)] block"
          >
            成立依据<span style={{ color: "var(--red-10)" }}> *</span>
          </label>
          <Textarea
            id="relation-rationale-input"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            placeholder="简述这两个概念为何存在该关系"
            rows={3}
            data-testid="relation-rationale-input"
          />
        </div>
      </div>
    </Dialog>
  );
}
