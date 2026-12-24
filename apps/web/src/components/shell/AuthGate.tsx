import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { useAuth } from "@/lib/auth-context";
import { API_PATHS } from "@cheeses/shared";
import { Alert, Button, Card, Divider, Form, Input, Spin, Typography, theme } from "antd";
import { KeyRound, ShieldCheck } from "lucide-react";
import { type ReactNode, useState } from "react";

interface LoginFormValues {
  username: string;
  password: string;
}

interface BootstrapFormValues {
  bootstrap_token: string;
  username: string;
  password: string;
  name: string;
  email?: string;
}

/**
 * 服务化认证门卫（AC-R15-01 / 剧本 17）：
 * - `auth_mode === "required"` 且未认证时拦截主工作区，按 `needs_bootstrap` 展示
 *   「首次初始化 Owner 引导页（必含 bootstrap_token）」或「登录页（本地密码 + OIDC 入口）」；
 * - `disabled_local_only` 或已认证时直接透传 `children`。
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { token } = theme.useToken();
  const {
    status,
    isLoading,
    isError,
    error,
    refetchStatus,
    login,
    bootstrapOwner,
    isLoggingIn,
    isBootstrapping,
  } = useAuth();
  const [submitError, setSubmitError] = useState<string | null>(null);

  // 切库清缓存后 status 短暂为 undefined，必须保持加载门卫，绝不放行主工作区裸奔吃 401。
  if (isLoading || (!status && !isError)) {
    return (
      <div
        className="flex h-screen w-screen items-center justify-center"
        style={{ background: token.colorBgLayout }}
        data-testid="auth-gate-loading"
      >
        <Spin />
      </div>
    );
  }

  if (isError) {
    return (
      <div
        className="flex h-screen w-screen items-center justify-center p-6"
        style={{ background: token.colorBgLayout }}
        data-testid="auth-gate-error"
      >
        <Card size="small" className="w-full max-w-[420px]">
          <QueryErrorState
            error={error}
            onRetry={() => {
              void refetchStatus();
            }}
            compact
          />
        </Card>
      </div>
    );
  }

  if (!status || status.auth_mode !== "required" || status.authenticated) {
    return <>{children}</>;
  }

  const handleLogin = async (values: LoginFormValues) => {
    setSubmitError(null);
    try {
      await login({
        username: values.username.trim(),
        password: values.password,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "登录失败，请检查账号或密码。");
    }
  };

  const handleBootstrap = async (values: BootstrapFormValues) => {
    setSubmitError(null);
    try {
      await bootstrapOwner({
        bootstrap_token: values.bootstrap_token.trim(),
        username: values.username.trim(),
        password: values.password,
        name: values.name.trim(),
        email: values.email?.trim() ? values.email.trim() : "",
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "初始化管理员失败，请检查引导口令。");
    }
  };

  return (
    <div
      className="flex min-h-screen w-screen items-center justify-center p-6"
      style={{ background: token.colorBgLayout }}
      data-testid="auth-gate"
    >
      {status.needs_bootstrap ? (
        <Card
          className="w-full max-w-[440px]"
          title={
            <span className="flex items-center gap-2">
              <ShieldCheck />
              <span>初始化首个管理员（Owner）</span>
            </span>
          }
          data-testid="auth-bootstrap-card"
        >
          <div className="space-y-4">
            <Typography.Paragraph type="secondary" className="mb-0!">
              当前知识库尚未创建管理员账号。请输入服务端首启控制台输出的一次性引导口令完成初始化。
            </Typography.Paragraph>

            {submitError ? (
              <Alert type="error" showIcon title={submitError} data-testid="auth-submit-error" />
            ) : null}

            <Form<BootstrapFormValues>
              layout="vertical"
              onFinish={handleBootstrap}
              autoComplete="off"
              data-testid="auth-bootstrap-form"
            >
              <Form.Item
                label="初始化引导口令（bootstrap_token）"
                name="bootstrap_token"
                rules={[{ required: true, message: "请填写初始化引导口令" }]}
              >
                <Input.Password
                  placeholder="粘贴服务端首启输出的引导口令"
                  data-testid="bootstrap-token-input"
                />
              </Form.Item>
              <Form.Item
                label="管理员用户名"
                name="username"
                rules={[
                  { required: true, message: "请填写用户名" },
                  { min: 2, message: "用户名至少 2 个字符" },
                ]}
              >
                <Input placeholder="例如 owner" data-testid="bootstrap-username-input" />
              </Form.Item>
              <Form.Item
                label="姓名"
                name="name"
                rules={[{ required: true, message: "请填写姓名" }]}
              >
                <Input placeholder="例如 张架构" data-testid="bootstrap-name-input" />
              </Form.Item>
              <Form.Item label="邮箱（可选）" name="email">
                <Input placeholder="name@example.com" data-testid="bootstrap-email-input" />
              </Form.Item>
              <Form.Item
                label="登录密码"
                name="password"
                rules={[
                  { required: true, message: "请填写密码" },
                  { min: 8, message: "密码至少 8 位" },
                ]}
              >
                <Input.Password
                  placeholder="至少 8 位密码"
                  data-testid="bootstrap-password-input"
                />
              </Form.Item>
              <Button
                type="primary"
                htmlType="submit"
                block
                loading={isBootstrapping}
                data-testid="btn-bootstrap-submit"
              >
                创建管理员并登录
              </Button>
            </Form>
          </div>
        </Card>
      ) : (
        <Card
          className="w-full max-w-[400px]"
          title={
            <span className="flex items-center gap-2">
              <KeyRound />
              <span>登录 Cheeses</span>
            </span>
          }
          data-testid="auth-login-card"
        >
          <div className="space-y-4">
            {submitError ? (
              <Alert type="error" showIcon title={submitError} data-testid="auth-submit-error" />
            ) : null}

            <Form<LoginFormValues>
              layout="vertical"
              onFinish={handleLogin}
              data-testid="auth-login-form"
            >
              <Form.Item
                label="用户名"
                name="username"
                rules={[{ required: true, message: "请输入用户名" }]}
              >
                <Input
                  placeholder="请输入用户名"
                  autoComplete="username"
                  data-testid="login-username-input"
                />
              </Form.Item>
              <Form.Item
                label="密码"
                name="password"
                rules={[{ required: true, message: "请输入密码" }]}
              >
                <Input.Password
                  placeholder="请输入密码"
                  autoComplete="current-password"
                  data-testid="login-password-input"
                />
              </Form.Item>
              <Button
                type="primary"
                htmlType="submit"
                block
                loading={isLoggingIn}
                data-testid="btn-login-submit"
              >
                登录
              </Button>
            </Form>

            {status.oidc_enabled ? (
              <>
                <Divider plain>或</Divider>
                <Button block href={API_PATHS.AUTH_OIDC_LOGIN} data-testid="btn-oidc-login">
                  使用 OIDC 单点登录
                </Button>
              </>
            ) : null}
          </div>
        </Card>
      )}
    </div>
  );
}
