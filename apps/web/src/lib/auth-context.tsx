import { apiClient } from "@/lib/api-client";
import { bumpLibraryGeneration, registerUnauthorizedHandler } from "@/lib/api-client-core";
import { queryKeys } from "@/lib/query-keys";
import type {
  AuthSessionResponse,
  AuthStatusResponse,
  BootstrapOwnerRequest,
  LoginRequest,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

const FALLBACK_LOCAL_STATUS: AuthStatusResponse = {
  auth_mode: "disabled_local_only",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: false,
  account: {
    account_id: "local-owner",
    username: "local-owner",
    system_role: "owner",
  },
  user: {
    user_id: "local-owner",
    name: "Local Owner",
    department_id: null,
    role_title: "Owner",
    email: "",
  },
  steward_domain_ids: [],
};

export interface AuthContextValue {
  status: AuthStatusResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetchStatus: () => Promise<unknown>;
  login: (payload: LoginRequest) => Promise<AuthSessionResponse>;
  bootstrapOwner: (payload: BootstrapOwnerRequest) => Promise<AuthSessionResponse>;
  logout: () => Promise<void>;
  isLoggingIn: boolean;
  isBootstrapping: boolean;
  isLoggingOut: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const hasAuthEndpoint = typeof apiClient.getAuthStatus === "function";

  const statusQuery = useQuery({
    queryKey: queryKeys.authStatus,
    queryFn: () => apiClient.getAuthStatus(),
    enabled: hasAuthEndpoint,
    retry: false,
    staleTime: 30_000,
  });

  const resetSessionQueries = useCallback(() => {
    // 同库换号也要终止旧会话的批量写入，并丢弃尚未返回的可见范围查询。
    bumpLibraryGeneration();
    void queryClient.cancelQueries({ queryKey: queryKeys.authStatus });
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== queryKeys.authStatus[0],
    });
  }, [queryClient]);

  const refetchRef = useRef(statusQuery.refetch);
  refetchRef.current = statusQuery.refetch;

  useEffect(() => {
    if (!hasAuthEndpoint) return;
    registerUnauthorizedHandler(() => {
      resetSessionQueries();
      queryClient.setQueryData<AuthStatusResponse>(queryKeys.authStatus, (prev) =>
        prev && prev.auth_mode === "required"
          ? { ...prev, authenticated: false, account: null, user: null, steward_domain_ids: [] }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.authStatus });
      // 若缓存刚被 queryClient.clear() 清空，须经 observer 强制 refetch 才能把 AuthGate 拉回登录页。
      void refetchRef.current();
    });
    return () => registerUnauthorizedHandler(null);
  }, [hasAuthEndpoint, queryClient, resetSessionQueries]);

  const applySession = useCallback(
    async (session: AuthSessionResponse) => {
      resetSessionQueries();
      queryClient.setQueryData<AuthStatusResponse>(queryKeys.authStatus, (prev) => ({
        auth_mode: prev?.auth_mode ?? "required",
        authenticated: true,
        needs_bootstrap: false,
        oidc_enabled: prev?.oidc_enabled ?? false,
        account: session.account,
        user: session.user,
        steward_domain_ids: session.steward_domain_ids,
      }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.authStatus });
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemStatus });
    },
    [queryClient, resetSessionQueries],
  );

  const loginMutation = useMutation({
    mutationFn: (payload: LoginRequest) => apiClient.login(payload),
    onSuccess: applySession,
  });

  const bootstrapMutation = useMutation({
    mutationFn: (payload: BootstrapOwnerRequest) => apiClient.bootstrapOwner(payload),
    onSuccess: applySession,
  });

  const logoutMutation = useMutation({
    mutationFn: () => apiClient.logout(),
    onSuccess: async () => {
      resetSessionQueries();
      queryClient.setQueryData<AuthStatusResponse>(queryKeys.authStatus, (prev) => ({
        auth_mode: prev?.auth_mode ?? "required",
        authenticated: false,
        needs_bootstrap: prev?.needs_bootstrap ?? false,
        oidc_enabled: prev?.oidc_enabled ?? false,
        account: null,
        user: null,
        steward_domain_ids: [],
      }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.authStatus });
    },
  });

  const value = useMemo<AuthContextValue>(
    () => ({
      status: hasAuthEndpoint ? statusQuery.data : FALLBACK_LOCAL_STATUS,
      isLoading: hasAuthEndpoint ? statusQuery.isLoading : false,
      isError: hasAuthEndpoint ? statusQuery.isError : false,
      error: hasAuthEndpoint ? statusQuery.error : null,
      refetchStatus: () => statusQuery.refetch(),
      login: (payload) => loginMutation.mutateAsync(payload),
      bootstrapOwner: (payload) => bootstrapMutation.mutateAsync(payload),
      logout: async () => {
        await logoutMutation.mutateAsync();
      },
      isLoggingIn: loginMutation.isPending,
      isBootstrapping: bootstrapMutation.isPending,
      isLoggingOut: logoutMutation.isPending,
    }),
    [hasAuthEndpoint, statusQuery, loginMutation, bootstrapMutation, logoutMutation],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
