// @vitest-environment happy-dom
import { AuthGate } from "@/components/shell/AuthGate";
import { UserMenu } from "@/components/shell/UserMenu";
import { apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import type { AuthStatusResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      getAuthStatus: vi.fn(),
      bootstrapOwner: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
    },
  };
});

function Harness({ children }: { children: ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    </AntApp>
  );
}

const AUTH_REQUIRED_LOGIN: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: false,
  needs_bootstrap: false,
  oidc_enabled: true,
  account: null,
  user: null,
  steward_domain_ids: [],
};

const AUTH_REQUIRED_BOOTSTRAP: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: false,
  needs_bootstrap: true,
  oidc_enabled: false,
  account: null,
  user: null,
  steward_domain_ids: [],
};

const AUTH_AUTHENTICATED_CONTRIBUTOR: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: true,
  account: {
    account_id: "acc-2",
    username: "liming",
    system_role: "contributor",
  },
  user: {
    user_id: "user-2",
    name: "李明",
    department_id: "dept-1",
    department_name: "研发部",
    role_title: "架构师",
    email: "liming@example.com",
  },
  steward_domain_ids: ["dom-1"],
};

describe("SPEC M15 AuthGate & UserMenu (AC-R15-01 / 剧本 17)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAuthStatus).mockReset();
    vi.mocked(apiClient.bootstrapOwner).mockReset();
    vi.mocked(apiClient.login).mockReset();
    vi.mocked(apiClient.logout).mockReset();
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders bootstrap-owner form with bootstrap_token when needs_bootstrap is true and submits", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(AUTH_REQUIRED_BOOTSTRAP);
    vi.mocked(apiClient.bootstrapOwner).mockResolvedValue({
      ok: true,
      account: { account_id: "acc-1", username: "owner", system_role: "owner" },
      user: {
        user_id: "user-1",
        name: "管理员",
        department_id: null,
        role_title: "Owner",
        email: "owner@example.com",
      },
      steward_domain_ids: [],
    });

    render(
      <Harness>
        <AuthGate>
          <div data-testid="protected-app">主工作区</div>
        </AuthGate>
      </Harness>,
    );

    await screen.findByTestId("auth-bootstrap-card");
    expect(screen.queryByTestId("protected-app")).toBeNull();

    fireEvent.change(screen.getByTestId("bootstrap-token-input"), {
      target: { value: "boot-secret-123" },
    });
    fireEvent.change(screen.getByTestId("bootstrap-username-input"), {
      target: { value: "owner" },
    });
    fireEvent.change(screen.getByTestId("bootstrap-name-input"), {
      target: { value: "管理员" },
    });
    fireEvent.change(screen.getByTestId("bootstrap-password-input"), {
      target: { value: "password123" },
    });
    fireEvent.click(screen.getByTestId("btn-bootstrap-submit"));

    await waitFor(() => expect(apiClient.bootstrapOwner).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.bootstrapOwner).mock.calls[0]?.[0]).toEqual({
      bootstrap_token: "boot-secret-123",
      username: "owner",
      name: "管理员",
      email: "",
      password: "password123",
    });
  });

  it("renders login form and OIDC entry when auth_mode=required and unauthenticated", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(AUTH_REQUIRED_LOGIN);
    vi.mocked(apiClient.login).mockResolvedValue({
      ok: true,
      account: AUTH_AUTHENTICATED_CONTRIBUTOR.account!,
      user: AUTH_AUTHENTICATED_CONTRIBUTOR.user!,
      steward_domain_ids: ["dom-1"],
    });

    render(
      <Harness>
        <AuthGate>
          <div data-testid="protected-app">主工作区</div>
        </AuthGate>
      </Harness>,
    );

    await screen.findByTestId("auth-login-card");
    expect(screen.getByTestId("btn-oidc-login")).not.toBeNull();

    fireEvent.change(screen.getByTestId("login-username-input"), {
      target: { value: "liming" },
    });
    fireEvent.change(screen.getByTestId("login-password-input"), {
      target: { value: "secret123" },
    });
    fireEvent.click(screen.getByTestId("btn-login-submit"));

    await waitFor(() => expect(apiClient.login).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.login).mock.calls[0]?.[0]).toEqual({
      username: "liming",
      password: "secret123",
    });
  });

  it("renders UserMenu with user name, role, steward badge and triggers logout", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(AUTH_AUTHENTICATED_CONTRIBUTOR);
    vi.mocked(apiClient.logout).mockResolvedValue({ ok: true });

    render(
      <Harness>
        <AuthGate>
          <UserMenu />
        </AuthGate>
      </Harness>,
    );

    await screen.findByTestId("user-menu");
    expect(screen.getByTestId("user-menu-name").textContent).toBe("李明");
    expect(screen.getByTestId("user-menu-role").textContent).toBe("Contributor");
    expect(screen.getByTestId("user-menu-steward").textContent).toContain("Steward (1)");

    fireEvent.click(screen.getByTestId("btn-logout"));
    await waitFor(() => expect(apiClient.logout).toHaveBeenCalledTimes(1));
  });

  it("hides UserMenu in disabled_local_only mode without local-owner or local-mode noise", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue({
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: { account_id: "local-owner", username: "local-owner", system_role: "owner" },
      user: {
        user_id: "local-owner",
        name: "Local Owner",
        department_id: null,
        role_title: "Owner",
        email: "",
      },
      steward_domain_ids: [],
    });

    render(
      <Harness>
        <AuthGate>
          <div data-testid="app-ready">ok</div>
          <UserMenu />
        </AuthGate>
      </Harness>,
    );

    await screen.findByTestId("app-ready");
    expect(screen.queryByTestId("user-menu")).toBeNull();
    expect(screen.queryByTestId("user-menu-local-mode")).toBeNull();
  });

  it("blocks workspace and transitions to login when auth cache is cleared on library switch (#186)", async () => {
    const client = createInteractiveQueryClient();
    vi.mocked(apiClient.getAuthStatus)
      .mockResolvedValueOnce({
        auth_mode: "required",
        authenticated: true,
        needs_bootstrap: false,
        oidc_enabled: false,
        account: { account_id: "acc-1", username: "owner", system_role: "owner" },
        user: {
          user_id: "usr-1",
          name: "所有者",
          department_id: null,
          role_title: "Owner",
          email: "",
        },
        steward_domain_ids: [],
      })
      .mockResolvedValueOnce({
        auth_mode: "required",
        authenticated: false,
        needs_bootstrap: false,
        oidc_enabled: false,
        account: null,
        user: null,
        steward_domain_ids: [],
      });

    render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <AuthGate>
            <div data-testid="app-ready">ok</div>
          </AuthGate>
        </AuthProvider>
      </QueryClientProvider>,
    );

    await screen.findByTestId("app-ready");
    // 模拟切库：清空全部缓存并重拉新库认证态，AuthGate 必须切回登录页而非继续滞留主工作区。
    await client.resetQueries();
    await screen.findByTestId("auth-login-card");
    expect(screen.queryByTestId("app-ready")).toBeNull();
  });
});
