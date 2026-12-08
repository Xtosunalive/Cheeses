import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { notifyDuplicateWarningAuthors, useAuthorDisplay } from "@/lib/author-display";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Typography, theme } from "antd";
import { useState } from "react";
import {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
  SummaryField,
  validateAndBuildConceptInput,
} from "./ConceptFormFields";
import { DuplicateNameAlert } from "./DuplicateNameAlert";

export interface CreateConceptDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (conceptId: string) => void;
}

export function CreateConceptDialog({ open, onClose, onCreated }: CreateConceptDialogProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [domainIds, setDomainIds] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    enabled: open,
    staleTime: 30_000,
  });

  const resetForm = () => {
    setName("");
    setSummary("");
    setKeyPoints([""]);
    setAliases([]);
    setTags([]);
    setDomainIds([]);
    setPropertyRows([]);
    setFormError(null);
  };

  const isDirty =
    name.trim().length > 0 ||
    summary.trim().length > 0 ||
    keyPoints.some((k) => k.trim().length > 0) ||
    aliases.length > 0 ||
    tags.length > 0 ||
    domainIds.length > 0 ||
    propertyRows.some((r) => r.key.trim().length > 0 || r.value.trim().length > 0);

  const handleClose = () => {
    if (isDirty && !createMutation.isPending) {
      Modal.confirm({
        title: "放弃未保存的概念草稿？",
        content: "关闭后当前已填写的内容将丢失。",
        okText: "放弃并关闭",
        cancelText: "继续编辑",
        okButtonProps: { danger: true },
        onOk: () => {
          resetForm();
          onClose();
        },
      });
      return;
    }
    resetForm();
    onClose();
  };

  const createMutation = useMutation({
    mutationFn: apiClient.createConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      resetForm();
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交新建概念申请，等待域维护者审批");
        onClose();
        return;
      }
      // v2.0 M18（R18）：VAL-01 同名 200 放行时消费 duplicate_warning 弹作者消歧提示。
      if (res.duplicate_warning) {
        notifyDuplicateWarningAuthors(res.duplicate_warning, displayAuthor);
      }
      onCreated(res.concept.id);
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setFormError(err.message);
      } else {
        setFormError("创建概念失败，请重试。");
      }
    },
  });

  const handleSubmit = () => {
    const validated = validateAndBuildConceptInput({
      name,
      summary,
      keyPoints,
      aliases,
      tags,
      propertyRows,
    });
    if (!validated.ok) {
      setFormError(validated.error);
      return;
    }
    setFormError(null);
    createMutation.mutate({
      ...validated.data,
      ...(domainIds.length > 0 ? { domain_ids: domainIds } : {}),
    });
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      title={<Typography.Title level={4}>新建概念</Typography.Title>}
      width={580}
      destroyOnHidden
      modalRender={(node) => <div data-testid="create-concept-dialog">{node}</div>}
      footer={
        <>
          <Button onClick={handleClose}>取消</Button>
          <Button
            type="primary"
            onClick={handleSubmit}
            disabled={createMutation.isPending}
            data-testid="btn-submit-create-concept"
          >
            {createMutation.isPending ? "保存中..." : "保存"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 pt-2">
        {formError ? (
          <div data-testid="create-concept-error">
            <Alert type="error" showIcon title={formError} />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="create-concept-name-input"
            className="font-medium"
            style={{ color: token.colorTextSecondary }}
          >
            概念名称<span style={{ color: token.colorError }}> *</span>
          </label>
          <Input
            id="create-concept-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：Apache Kafka"
            data-testid="create-concept-name-input"
          />
          <DuplicateNameAlert candidateName={name} candidateAliases={aliases} enabled={open} />
        </div>

        <SummaryField value={summary} onChange={setSummary} testId="create-concept-summary-input" />

        <div className="space-y-1.5">
          <div className="font-medium" style={{ color: token.colorTextSecondary }}>
            所属知识域
          </div>
          <Select
            mode="multiple"
            className="w-full"
            value={domainIds}
            onChange={setDomainIds}
            placeholder="选择所属知识域（选填，不选则归入默认域）"
            options={(domainsQuery.data?.domains ?? []).map((d) => ({
              value: d.id,
              label: d.name,
            }))}
            data-testid="create-concept-domains-select"
          />
        </div>

        <KeyPointsEditor items={keyPoints} onChange={setKeyPoints} testIdPrefix="create-keypoint" />

        <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
          <ChipListEditor
            label="别名"
            items={aliases}
            onChange={setAliases}
            placeholder="输入别名后回车"
            addButtonLabel="别名"
            testIdPrefix="create-alias"
          />

          <ChipListEditor
            label="标签"
            items={tags}
            onChange={setTags}
            placeholder="输入标签后回车"
            addButtonLabel="标签"
            testIdPrefix="create-tag"
          />
        </div>

        <PropertiesEditor
          rows={propertyRows}
          onChange={setPropertyRows}
          testIdPrefix="create-property"
        />
      </div>
    </Modal>
  );
}
