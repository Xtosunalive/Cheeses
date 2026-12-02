import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select, Textarea } from "@/components/ui/Field";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { RELATION_TYPES, RELATION_TYPE_DISPLAY_NAMES, type RelationType } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
            disabled={mutation.isPending || targetOptions.length === 0}
            data-testid="btn-submit-create-relation"
          >
            {mutation.isPending ? "保存中..." : "新建关系"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {errorMsg ? (
          <div
            className="rounded-[6px] px-3 py-2 t-12"
            style={{
              backgroundColor: "var(--red-3)",
              borderWidth: "0.5px",
              borderStyle: "solid",
              borderColor: "var(--red-6)",
              color: "var(--red-11)",
            }}
            data-testid="create-relation-error"
          >
            {errorMsg}
          </div>
        ) : null}

        <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2 t-13">
          <span className="t-12 text-[var(--text-muted)]">起点概念：</span>
          <span className="font-medium text-[var(--text-primary)]">{sourceConceptName}</span>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="relation-type-select"
            className="t-12 font-medium text-[var(--text-secondary)]"
          >
            关系类型<span style={{ color: "var(--red-10)" }}> *</span>
          </label>
          <Select
            id="relation-type-select"
            value={relationType}
            onChange={(e) => setRelationType(e.target.value as RelationType)}
            data-testid="relation-type-select"
          >
            {RELATION_TYPES.map((typeKey) => (
              <option key={typeKey} value={typeKey}>
                {RELATION_TYPE_DISPLAY_NAMES[typeKey]}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="relation-target-select"
            className="t-12 font-medium text-[var(--text-secondary)]"
          >
            终点概念<span style={{ color: "var(--red-10)" }}> *</span>
          </label>
          {targetOptions.length === 0 ? (
            <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2 t-12 text-[var(--text-muted)]">
              暂无其他已确认概念可供关联，请先确认或新建另一个概念。
            </div>
          ) : (
            <Select
              id="relation-target-select"
              value={effectiveTargetId}
              onChange={(e) => setTargetId(e.target.value)}
              data-testid="relation-target-select"
            >
              {targetOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          )}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="relation-rationale-input"
            className="t-12 font-medium text-[var(--text-secondary)]"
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
