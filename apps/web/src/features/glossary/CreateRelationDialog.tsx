import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { RELATION_TYPES, RELATION_TYPE_DISPLAY_NAMES, type RelationType } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Typography, theme } from "antd";
import { useMemo, useState } from "react";
import type { CSSProperties } from "react";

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
  const { token } = theme.useToken();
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
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交新建关系提案，等待域维护者审阅");
      } else {
        toast.success("已新建关联关系");
      }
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

  const tileStyle: CSSProperties = {
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: 6,
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      title={
        <div>
          <Typography.Title level={4}>新建关联关系</Typography.Title>
          <div className="mt-1 font-normal" style={{ color: token.colorTextSecondary }}>
            仅允许在已确认概念之间建立显式关系。
          </div>
        </div>
      }
      width={480}
      destroyOnHidden
      modalRender={(node) => <div data-testid="create-relation-dialog">{node}</div>}
      footer={
        <>
          <Button onClick={handleClose}>取消</Button>
          <Button
            type="primary"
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
      <div className="space-y-4 pt-2">
        {errorMsg ? (
          <div data-testid="create-relation-error">
            <Alert type="error" showIcon title={errorMsg} />
          </div>
        ) : null}

        <div className="px-3 py-2" style={tileStyle}>
          <span style={{ color: token.colorTextTertiary }}>起点概念：</span>
          <span className="font-medium" style={{ color: token.colorText }}>
            {sourceConceptName}
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="font-medium" style={{ color: token.colorTextSecondary }}>
            关系类型<span style={{ color: token.colorError }}> *</span>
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
          <div className="font-medium" style={{ color: token.colorTextSecondary }}>
            终点概念<span style={{ color: token.colorError }}> *</span>
          </div>
          {targetOptions.length === 0 ? (
            <div className="px-3 py-2" style={{ ...tileStyle, color: token.colorTextTertiary }}>
              暂无其他已确认概念可供关联，请先确认或新建另一个概念。
            </div>
          ) : (
            <Select<string>
              className="w-full"
              showSearch
              optionFilterProp="searchText"
              value={effectiveTargetId}
              onChange={(val) => setTargetId(val)}
              options={targetOptions.map((item) => ({
                value: item.id,
                label: item.name,
                summary: item.summary,
                searchText: `${item.name} ${item.summary} ${item.aliases.join(" ")}`,
              }))}
              optionRender={(option) => (
                <div className="min-w-0 py-0.5">
                  <div className="truncate font-medium" style={{ color: token.colorText }}>
                    {option.data.label}
                  </div>
                  {option.data.summary ? (
                    <div className="truncate" style={{ color: token.colorTextTertiary }}>
                      {option.data.summary}
                    </div>
                  ) : null}
                </div>
              )}
              data-testid="relation-target-select"
            />
          )}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="relation-rationale-input"
            className="block font-medium"
            style={{ color: token.colorTextSecondary }}
          >
            成立依据<span style={{ color: token.colorError }}> *</span>
          </label>
          <Input.TextArea
            id="relation-rationale-input"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            placeholder="简述这两个概念为何存在该关系"
            rows={3}
            data-testid="relation-rationale-input"
          />
        </div>
      </div>
    </Modal>
  );
}
