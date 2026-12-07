import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { AccountSummary, OrgUser, SharedSystemRole } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Form, Input, Modal, Select, Typography } from "antd";
import { useEffect } from "react";

interface CreateAccountModalProps {
  user: OrgUser | null;
  onClose: () => void;
}

export function CreateAccountModal({ user, onClose }: CreateAccountModalProps) {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{
    username: string;
    password: string;
    system_role: SharedSystemRole;
  }>();

  useEffect(() => {
    if (user) {
      form.setFieldsValue({
        username: user.email ? (user.email.split("@")[0] ?? "") : "",
        password: "",
        system_role: "contributor",
      });
    }
  }, [user, form]);

  const mutation = useMutation({
    mutationFn: apiClient.createOrgAccount,
    onSuccess: async () => {
      toast.success("已创建登录账号");
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgUsers });
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "创建账号失败，请重试。");
    },
  });

  return (
    <Modal
      open={Boolean(user)}
      title={user ? `为「${user.name}」创建账号` : "创建账号"}
      okText="创建"
      cancelText="取消"
      width="min(480px, 100vw)"
      confirmLoading={mutation.isPending}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
      data-testid="org-create-account-modal"
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => {
          if (!user) return;
          mutation.mutate({
            user_id: user.user_id,
            username: values.username.trim(),
            password: values.password,
            system_role: values.system_role,
          });
        }}
      >
        <Form.Item
          label="用户名"
          name="username"
          rules={[
            { required: true, message: "请输入用户名" },
            { min: 2, message: "用户名至少 2 个字符" },
          ]}
        >
          <Input placeholder="例如 liming" data-testid="create-account-username" />
        </Form.Item>
        <Form.Item
          label="初始密码"
          name="password"
          rules={[
            { required: true, message: "请输入初始密码" },
            { min: 8, message: "密码至少 8 位" },
          ]}
        >
          <Input.Password placeholder="至少 8 位密码" data-testid="create-account-password" />
        </Form.Item>
        <Form.Item label="系统角色" name="system_role">
          <Select<SharedSystemRole>
            options={[
              { label: "Contributor（普通成员）", value: "contributor" },
              { label: "Owner（系统管理员）", value: "owner" },
            ]}
            data-testid="create-account-role"
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

interface ResetPasswordModalProps {
  account: AccountSummary | null;
  onClose: () => void;
}

export function ResetPasswordModal({ account, onClose }: ResetPasswordModalProps) {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ password: string }>();

  useEffect(() => {
    if (account) {
      form.resetFields();
    }
  }, [account, form]);

  const mutation = useMutation({
    mutationFn: (password: string) => apiClient.updateOrgAccount(account!.account_id, { password }),
    onSuccess: async () => {
      toast.success("已重置账号密码");
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgUsers });
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "重置密码失败，请重试。");
    },
  });

  return (
    <Modal
      open={Boolean(account)}
      title={account ? `重置「${account.username}」密码` : "重置密码"}
      okText="确认重置"
      cancelText="取消"
      width="min(480px, 100vw)"
      confirmLoading={mutation.isPending}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
      data-testid="org-reset-password-modal"
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values.password)}>
        <Form.Item
          label="新密码"
          name="password"
          rules={[
            { required: true, message: "请输入新密码" },
            { min: 8, message: "密码至少 8 位" },
          ]}
        >
          <Input.Password placeholder="至少 8 位新密码" data-testid="reset-password-input" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

interface BindOidcModalProps {
  account: AccountSummary | null;
  onClose: () => void;
}

export function BindOidcModal({ account, onClose }: BindOidcModalProps) {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ oidc_subject?: string; bind_email?: string }>();

  useEffect(() => {
    if (account) {
      form.setFieldsValue({
        oidc_subject: account.oidc_subject ?? "",
        bind_email: "",
      });
    }
  }, [account, form]);

  const mutation = useMutation({
    mutationFn: (values: { oidc_subject?: string; bind_email?: string }) => {
      const payload: { oidc_subject?: string | null; bind_email?: string } = {};
      const subject = values.oidc_subject?.trim() ?? "";
      const email = values.bind_email?.trim() ?? "";
      if (subject) payload.oidc_subject = subject;
      if (email) payload.bind_email = email;
      return apiClient.updateOrgAccount(account!.account_id, payload);
    },
    onSuccess: async () => {
      toast.success("已更新 OIDC 绑定信息");
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgUsers });
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "绑定失败，请重试。");
    },
  });

  return (
    <Modal
      open={Boolean(account)}
      title={account ? `绑定「${account.username}」OIDC / 邮箱` : "绑定 OIDC"}
      okText="保存绑定"
      cancelText="取消"
      width="min(480px, 100vw)"
      confirmLoading={mutation.isPending}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
      data-testid="org-bind-oidc-modal"
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Typography.Paragraph type="secondary">
          可填写 OIDC Subject 标识或已验证邮箱以绑定单点登录身份。
        </Typography.Paragraph>
        <Form.Item label="OIDC Subject" name="oidc_subject">
          <Input placeholder="例如 sub_123456" data-testid="bind-oidc-subject-input" />
        </Form.Item>
        <Form.Item
          label="绑定邮箱（可选）"
          name="bind_email"
          rules={[{ type: "email", message: "邮箱格式不正确" }]}
        >
          <Input placeholder="name@example.com" data-testid="bind-oidc-email-input" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
