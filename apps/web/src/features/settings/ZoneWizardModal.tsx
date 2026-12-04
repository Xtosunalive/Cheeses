import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  DOMAIN_COLORS,
  type DocumentTreeNode,
  type Domain,
  type DomainColor,
} from "@cheeses/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Collapse,
  Input,
  Modal,
  Select,
  Steps,
  Tree,
  Typography,
  theme,
} from "antd";
import { useEffect, useMemo, useState } from "react";

/**
 * 知识域两步向导弹窗（ADR-049 / 契约 07 §1.2）：
 * 步骤 1 基本信息（名称* / 6 色选盘 / 简介）→ 步骤 2 关联知识范围
 * （`match_tags` 标签 Select(tags) + 已确认概念多选 + 可选文档/目录 `Tree(checkable)`
 * 补充，非物理互斥）。非法载荷 422 由后端返回，错误就近呈现在弹窗内。
 */

export interface ZoneWizardModalProps {
  open: boolean;
  /** 编辑态传入既有域；null 为新建。 */
  editing: Domain | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

interface WizardState {
  name: string;
  description: string;
  color: DomainColor;
  matchTags: string[];
  conceptIds: string[];
  linkedDocIds: string[];
  linkedDirPrefixes: string[];
}

const EMPTY_STATE: WizardState = {
  name: "",
  description: "",
  color: "sky",
  matchTags: [],
  conceptIds: [],
  linkedDocIds: [],
  linkedDirPrefixes: [],
};

interface CheckedKeysPayload {
  checked: string[];
}

function collectTreeChecked(
  nodes: DocumentTreeNodeLite[],
  checked: Set<string>,
  docIds: string[],
  dirPrefixes: string[],
): void {
  for (const node of nodes) {
    if (node.kind === "dir") {
      if (checked.has(node.key)) {
        dirPrefixes.push(node.path);
        // 整目录已选中即覆盖其下全部文档，不再重复塞入子文档 ID
        continue;
      }
      // 父目录处于半选（仅勾选部分子文件）时仍必须递归进入子树收集单选文档
      if (node.children) {
        collectTreeChecked(node.children, checked, docIds, dirPrefixes);
      }
    } else if (checked.has(node.key) && node.document_id) {
      docIds.push(node.document_id);
    }
  }
}

interface DocumentTreeNodeLite {
  key: string;
  title: string;
  path: string;
  kind: "dir" | "file";
  document_id?: string;
  children?: DocumentTreeNodeLite[];
}

function toTreeData(nodes: readonly DocumentTreeNode[]): DocumentTreeNodeLite[] {
  return nodes.map((node) => ({
    key: node.kind === "dir" ? node.path : (node.document_id ?? node.path),
    title: node.name,
    path: node.path,
    kind: node.kind,
    ...(node.document_id ? { document_id: node.document_id } : {}),
    ...(node.children && node.children.length > 0 ? { children: toTreeData(node.children) } : {}),
  }));
}

export function ZoneWizardModal({ open, editing, onClose, onSaved }: ZoneWizardModalProps) {
  const { token } = theme.useToken();
  const [step, setStep] = useState(0);
  const [state, setState] = useState<WizardState>(EMPTY_STATE);
  const [formError, setFormError] = useState<string | null>(null);
  const [checkedTreeKeys, setCheckedTreeKeys] = useState<string[]>([]);

  // 打开时按编辑态预填；弹窗关闭即重置，杜绝上次草稿串场（防串态铁律）
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setFormError(null);
    setCheckedTreeKeys([]);
    setState(
      editing
        ? {
            name: editing.name,
            description: editing.description ?? "",
            color: editing.color,
            matchTags: editing.match_tags,
            conceptIds: [],
            linkedDocIds: editing.linked_doc_ids,
            linkedDirPrefixes: editing.linked_dir_prefixes,
          }
        : EMPTY_STATE,
    );
  }, [open, editing]);

  const certifiedQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    enabled: open && step === 1,
    staleTime: 15_000,
  });

  // 编辑态：按概念 domain_ids 反查本域已挂概念（linked_concept_ids 的持久化形态）
  useEffect(() => {
    if (!open || !editing || !certifiedQuery.data) return;
    const attached = certifiedQuery.data.items
      .filter((item) => (item.domain_ids ?? []).includes(editing.id))
      .map((item) => item.id);
    setState((prev) => ({ ...prev, conceptIds: attached }));
  }, [open, editing, certifiedQuery.data]);

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree(),
    queryFn: () => apiClient.getDocumentsTree(),
    enabled: open && step === 1,
  });

  const treeData = useMemo(() => toTreeData(treeQuery.data?.tree ?? []), [treeQuery.data]);

  const conceptOptions = useMemo(
    () =>
      (certifiedQuery.data?.items ?? []).map((item) => ({
        value: item.id,
        label: item.name,
        searchText: `${item.name} ${item.summary}`,
      })),
    [certifiedQuery.data],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const base = {
        name: state.name.trim(),
        description: state.description.trim(),
        color: state.color,
        match_tags: state.matchTags,
        linked_doc_ids: state.linkedDocIds,
        linked_dir_prefixes: state.linkedDirPrefixes,
        linked_concept_ids: state.conceptIds,
      };
      if (editing) {
        return apiClient.updateDomain(editing.id, base);
      }
      return apiClient.createDomain({ ...base, ai_accessible: false });
    },
    onSuccess: async () => {
      setFormError(null);
      await onSaved();
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  const handleSave = () => {
    if (!state.name.trim()) {
      setFormError("知识域名称不能为空");
      setStep(0);
      return;
    }
    setFormError(null);
    saveMutation.mutate();
  };

  const handleCheck = (checked: unknown) => {
    const keys = checked as CheckedKeysPayload | string[];
    const flat = Array.isArray(keys) ? keys : keys.checked;
    setCheckedTreeKeys(flat);
    const docIds: string[] = [];
    const dirPrefixes: string[] = [];
    collectTreeChecked(treeData, new Set(flat), docIds, dirPrefixes);
    setState((prev) => ({ ...prev, linkedDocIds: docIds, linkedDirPrefixes: dirPrefixes }));
  };

  // 从持久化的关联（编辑态）反推树勾选
  const defaultCheckedKeys = useMemo(() => {
    if (!editing) return [];
    return [...editing.linked_doc_ids, ...editing.linked_dir_prefixes];
  }, [editing]);

  useEffect(() => {
    if (!open || !editing || treeData.length === 0) return;
    setCheckedTreeKeys(defaultCheckedKeys);
  }, [open, editing, treeData, defaultCheckedKeys]);

  const stepItems = [{ title: "基本信息" }, { title: "关联知识范围" }];

  return (
    <Modal
      title={editing ? "编辑知识域" : "新建知识域"}
      open={open}
      onCancel={onClose}
      width={520}
      destroyOnHidden
      footer={null}
      data-testid="zone-wizard-modal"
    >
      <Steps size="small" current={step} items={stepItems} className="mb-4!" />

      {step === 0 ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <Typography.Text strong>
              名称 <span style={{ color: token.colorError }}>*</span>
            </Typography.Text>
            <Input
              value={state.name}
              onChange={(event) => setState((prev) => ({ ...prev, name: event.target.value }))}
              placeholder="如：工程笔记"
              aria-label="知识域名称"
              data-testid="name-input"
            />
          </div>

          <div className="space-y-1">
            <Typography.Text strong>知识域色</Typography.Text>
            <div className="flex items-center gap-2 pt-1">
              {DOMAIN_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`知识域色：${color}`}
                  aria-pressed={state.color === color}
                  onClick={() => setState((prev) => ({ ...prev, color }))}
                  className="h-6 w-6 cursor-pointer rounded-full border-0"
                  style={{
                    background: DOMAIN_COLOR_HEX[color],
                    outline: state.color === color ? `2px solid ${token.colorPrimary}` : "none",
                    outlineOffset: 2,
                  }}
                  data-testid={`color-option-${color}`}
                />
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <Typography.Text strong>简介</Typography.Text>
            <Input.TextArea
              value={state.description}
              onChange={(event) =>
                setState((prev) => ({ ...prev, description: event.target.value }))
              }
              placeholder="一句话描述该知识空间的用途"
              rows={2}
              aria-label="知识域简介"
              data-testid="description-input"
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1">
            <Typography.Text strong>按标签/体裁关联（匹配概念标签与原文标签）</Typography.Text>
            <Select
              mode="tags"
              value={state.matchTags}
              onChange={(values) => setState((prev) => ({ ...prev, matchTags: values }))}
              placeholder="选择或输入标签，如：架构"
              style={{ width: "100%" }}
              aria-label="关联标签"
              open={false}
              tokenSeparators={[","]}
              data-testid="match-tags-select"
            />
          </div>

          <div className="space-y-1">
            <Typography.Text strong>按概念直接归属（可选多选已确认概念）</Typography.Text>
            <Select
              mode="multiple"
              value={state.conceptIds}
              onChange={(values) => setState((prev) => ({ ...prev, conceptIds: values }))}
              placeholder="选择已确认概念"
              style={{ width: "100%" }}
              optionFilterProp="searchText"
              aria-label="关联已确认概念"
              options={conceptOptions}
              loading={certifiedQuery.isLoading}
              data-testid="linked-concepts-select"
            />
          </div>

          <Collapse
            size="small"
            items={[
              {
                key: "linked-tree",
                label: "补充关联文档/目录（可选，非物理互斥）",
                extra:
                  state.linkedDocIds.length + state.linkedDirPrefixes.length > 0 ? (
                    <Typography.Text type="secondary" className="text-xs">
                      已选 {state.linkedDirPrefixes.length} 个目录、{state.linkedDocIds.length}{" "}
                      篇文档
                    </Typography.Text>
                  ) : undefined,
                children: treeQuery.isLoading ? (
                  <Typography.Text type="secondary">文档目录加载中…</Typography.Text>
                ) : (
                  <Tree
                    checkable
                    selectable={false}
                    defaultExpandAll
                    checkedKeys={checkedTreeKeys}
                    onCheck={(checked) => handleCheck(checked)}
                    treeData={treeData}
                    blockNode
                    data-testid="linked-doc-tree"
                  />
                ),
              },
            ]}
          />
        </div>
      )}

      {formError ? (
        <Alert
          type="error"
          showIcon
          className="mt-3!"
          title={formError}
          data-testid="zone-wizard-error"
        />
      ) : null}

      <div className="mt-4 flex items-center justify-end gap-2">
        {step === 1 ? (
          <Button onClick={() => setStep(0)} data-testid="btn-wizard-prev">
            上一步
          </Button>
        ) : null}
        {step === 0 ? (
          <Button
            type="primary"
            onClick={() => {
              if (!state.name.trim()) {
                setFormError("知识域名称不能为空");
                return;
              }
              setFormError(null);
              setStep(1);
            }}
            data-testid="btn-wizard-next"
          >
            下一步
          </Button>
        ) : (
          <Button
            type="primary"
            loading={saveMutation.isPending}
            onClick={handleSave}
            data-testid="btn-wizard-save"
          >
            保存
          </Button>
        )}
      </div>
    </Modal>
  );
}
