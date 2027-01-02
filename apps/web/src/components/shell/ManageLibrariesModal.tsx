import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { useLibraryActivation } from "@/lib/use-library-activation";
import type { LibraryEntry } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Divider,
  Empty,
  Input,
  type InputRef,
  Modal,
  Popconfirm,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ArrowRightLeft, Check, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ManageLibrariesModalProps {
  open: boolean;
  onClose: () => void;
  onSwitchLibrary: (id: string) => void;
  onLibraryActivated?: () => void;
  switchingId: string | null;
  focusRegisterInput?: boolean;
}

interface RowProps {
  lib: LibraryEntry;
  activeLibraryId: string | null;
  switchingId: string | null;
  onSwitchLibrary: (id: string) => void;
}

function LibraryListItemRow({ lib, activeLibraryId, switchingId, onSwitchLibrary }: RowProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [editingName, setEditingName] = useState("");
  const [busy, setBusy] = useState(false);
  const isActive = lib.id === activeLibraryId;

  const submitRename = async () => {
    const trimmed = editingName.trim();
    if (!trimmed) return void toast.error("知识库名称不能为空。");
    setBusy(true);
    try {
      await apiClient.updateLibrary(lib.id, { display_name: trimmed });
      setEditing(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.libraries });
      if (isActive) await queryClient.invalidateQueries({ queryKey: queryKeys.systemStatus });
      toast.success("知识库已重命名");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重命名失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  const runDelete = async () => {
    setBusy(true);
    try {
      await apiClient.deleteLibrary(lib.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.libraries });
      toast.success(`已解绑知识库「${lib.display_name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解绑知识库失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex items-center justify-between gap-3 px-3 py-2"
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
      }}
      data-testid={`library-row-${lib.id}`}
    >
      {editing ? (
        <div className="flex flex-1 items-center gap-1.5">
          <Input
            size="small"
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            onPressEnter={() => void submitRename()}
            maxLength={80}
            autoFocus
            data-testid={`input-rename-library-${lib.id}`}
          />
          <Tooltip title="确认" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              icon={<Check aria-hidden="true" />}
              aria-label="确认"
              loading={busy}
              onClick={() => void submitRename()}
              data-testid={`btn-confirm-rename-${lib.id}`}
            />
          </Tooltip>
          <Tooltip title="取消" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              icon={<X aria-hidden="true" />}
              aria-label="取消"
              onClick={() => setEditing(false)}
              data-testid={`btn-cancel-rename-${lib.id}`}
            />
          </Tooltip>
        </div>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Typography.Text strong ellipsis>
                {lib.display_name}
              </Typography.Text>
              {isActive ? <Tag>当前</Tag> : null}
            </div>
            <Typography.Text
              type="secondary"
              ellipsis={{ tooltip: lib.root_path }}
              className="block"
            >
              {lib.root_path}
            </Typography.Text>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!isActive ? (
              <Tooltip title="切换到此库" trigger={["hover", "focus"]}>
                <Button
                  type="text"
                  size="small"
                  icon={<ArrowRightLeft aria-hidden="true" />}
                  aria-label="切换到此库"
                  loading={switchingId === lib.id}
                  onClick={() => onSwitchLibrary(lib.id)}
                  data-testid={`btn-switch-library-${lib.id}`}
                />
              </Tooltip>
            ) : null}
            <Tooltip title="重命名" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<Pencil aria-hidden="true" />}
                aria-label="重命名"
                onClick={() => {
                  setEditing(true);
                  setEditingName(lib.display_name);
                }}
                data-testid={`btn-rename-library-${lib.id}`}
              />
            </Tooltip>
            {isActive ? (
              <Tooltip
                title="当前正在使用该知识库，请先切换到其他库后再解绑"
                trigger={["hover", "focus"]}
              >
                <Button
                  type="text"
                  size="small"
                  icon={<Trash2 aria-hidden="true" />}
                  aria-label="解绑"
                  disabled
                  data-testid={`btn-delete-library-${lib.id}`}
                />
              </Tooltip>
            ) : (
              <Popconfirm
                title="解绑知识库"
                description="确定解绑该知识库吗？仅从列表移除，不会删除磁盘上的任何 Markdown 或库文件。"
                okText="确定解绑"
                cancelText="取消"
                onConfirm={() => void runDelete()}
              >
                <Tooltip title="解绑" trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    size="small"
                    icon={<Trash2 aria-hidden="true" />}
                    aria-label="解绑"
                    loading={busy}
                    data-testid={`btn-delete-library-${lib.id}`}
                  />
                </Tooltip>
              </Popconfirm>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** 知识库管理弹窗（多知识库登记 / 切换 / 重命名 / 解绑，Popconfirm 二次确认）。 */
export function ManageLibrariesModal(props: ManageLibrariesModalProps) {
  const {
    open,
    onClose,
    onSwitchLibrary,
    onLibraryActivated,
    switchingId,
    focusRegisterInput = false,
  } = props;
  const queryClient = useQueryClient();
  const { confirmLeaveThrough } = useUnsavedExitGuard();
  const rootPathInputRef = useRef<InputRef>(null);
  const [rootPath, setRootPath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [registering, setRegistering] = useState(false);

  const { registering: activatingRegister, registerAndActivate } = useLibraryActivation({
    onActivated: () => {
      onClose();
      onLibraryActivated?.();
    },
  });
  const librariesQuery = useQuery({
    queryKey: queryKeys.libraries,
    queryFn: () =>
      apiClient.listLibraries?.() ?? Promise.resolve({ active_library_id: null, libraries: [] }),
    enabled: open,
  });

  const libraries = librariesQuery.data?.libraries ?? [];
  const activeLibraryId = librariesQuery.data?.active_library_id ?? null;
  const isRegistering = registering || activatingRegister;
  const invalidateLibs = () => queryClient.invalidateQueries({ queryKey: queryKeys.libraries });

  useEffect(() => {
    if (!open || !focusRegisterInput) return;
    rootPathInputRef.current?.focus();
    const timer = window.setTimeout(() => rootPathInputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [open, focusRegisterInput]);

  const performRegister = async (activate: boolean) => {
    const payload = {
      root_path: rootPath.trim(),
      ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
    };
    setRegistering(true);
    try {
      if (activate) {
        const entry = await registerAndActivate(payload);
        if (entry) {
          setRootPath("");
          setDisplayName("");
        } else await invalidateLibs();
        return;
      }
      const res = await apiClient.registerLibrary(payload);
      setRootPath("");
      setDisplayName("");
      await invalidateLibs();
      toast.success(`已登记知识库「${res.library.display_name}」`);
    } catch (err) {
      await invalidateLibs();
      toast.error(err instanceof Error ? err.message : "登记知识库失败，请检查路径后重试。");
    } finally {
      setRegistering(false);
    }
  };

  const handleRegister = (activate = false) => {
    if (!rootPath.trim()) return void toast.error("请输入知识库目录路径。");
    if (activate) confirmLeaveThrough(() => void performRegister(true));
    else void performRegister(false);
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="管理知识库"
      width={560}
      destroyOnHidden
      data-testid="manage-libraries-modal"
    >
      <div className="space-y-4 pt-2">
        {librariesQuery.isLoading ? (
          <div className="flex justify-center py-6" data-testid="manage-libraries-loading">
            <Spin />
          </div>
        ) : librariesQuery.isError ? (
          <Alert
            type="error"
            showIcon
            title={
              librariesQuery.error instanceof Error
                ? librariesQuery.error.message
                : "无法加载知识库列表，请重试。"
            }
            data-testid="manage-libraries-error"
            action={
              <Button size="small" onClick={() => void librariesQuery.refetch()}>
                重试
              </Button>
            }
          />
        ) : libraries.length === 0 ? (
          <Empty description="暂无已登记知识库" data-testid="manage-libraries-empty" />
        ) : (
          <div className="max-h-72 space-y-2 overflow-y-auto" data-testid="manage-libraries-list">
            {libraries.map((lib) => (
              <LibraryListItemRow
                key={lib.id}
                lib={lib}
                activeLibraryId={activeLibraryId}
                switchingId={switchingId}
                onSwitchLibrary={onSwitchLibrary}
              />
            ))}
          </div>
        )}
        <Divider />
        <div className="space-y-2">
          <Typography.Text strong>登记新知识库</Typography.Text>
          <Input
            ref={rootPathInputRef}
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
            placeholder="输入本地笔记目录路径，如 ~/Notes 或 D:\Notes"
            data-testid="input-library-root-path"
          />
          <div className="flex items-center gap-2">
            <Input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              onPressEnter={() => handleRegister(true)}
              placeholder="显示名称（可选，默认取目录名）"
              maxLength={80}
              data-testid="input-library-display-name"
            />
            <Button
              loading={isRegistering}
              onClick={() => handleRegister(false)}
              data-testid="btn-register-library"
            >
              登记知识库
            </Button>
            <Button
              type="primary"
              loading={isRegistering}
              onClick={() => handleRegister(true)}
              data-testid="btn-register-and-switch-library"
            >
              打开并切换
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
