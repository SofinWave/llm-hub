import {
  keepPreviousData,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { t } from "@/i18n";
import { api } from "./client";
import { unwrap } from "./errors";
import type { components } from "./schema";

type Schemas = components["schemas"];

/** Narrows the Local usage summary; a missing field keeps everything. */
export type CollectedUsageFilter = {
  machine?: string;
  source?: string;
  model?: string;
  project?: string;
  user?: number;
};

export const queryKeys = {
  status: ["status"],
  config: ["config"],
  credentialKinds: ["credential-kinds"],
  requests: (limit: number, offset: number, user?: number, key?: number) =>
    ["requests", limit, offset, user ?? null, key ?? null] as const,
  usage: (from: number, to: number, user?: number) =>
    ["usage", from, to, user ?? null] as const,
  collectedUsage: (from: number, to: number, filter: CollectedUsageFilter) =>
    ["collected-usage", from, to, filter] as const,
  accountUsage: ["account-usage"],
  quotaStatus: ["quota-status"],
  extension: ["extension"],
  mcpTools: ["mcp", "tools"],
  mcpCalls: (user?: number) => ["mcp", "calls", user ?? null] as const,
  myModels: ["config", "my-models"],
  keys: ["keys"],
  userKeys: (user: number) => ["keys", user] as const,
  newKeySecrets: ["new-key-secrets"],
  users: ["users"],
  roles: ["roles"],
  permissions: ["permissions"],
} as const;

export const STATUS_REFRESH_MS = 5_000;
export const ACCOUNT_REFRESH_MS = 60_000;

export function useStatus(live = true) {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: async () => unwrap(await api.GET("/api/admin/status")),
    refetchInterval: live ? STATUS_REFRESH_MS : false,
  });
}

export function useConfig(enabled = true) {
  return useQuery({
    queryKey: queryKeys.config,
    enabled,
    queryFn: async () => unwrap(await api.GET("/api/admin/config")),
  });
}

export function useCredentialKinds() {
  return useQuery({
    queryKey: queryKeys.credentialKinds,
    queryFn: async () => unwrap(await api.GET("/api/admin/credential-kinds")),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Where a request for `model` would go. Under `config`, so a save asks again. */
export function useModelRoute(model: string) {
  return useQuery({
    queryKey: [...queryKeys.config, "route", model],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/admin/models/route", {
          params: { query: { model } },
        }),
      ),
    enabled: model !== "",
  });
}

/**
 * Base for every config-writing mutation hook: refetches `["config"]` after
 * a successful save. Screen hooks wrap it, e.g.
 * `useConfigMutation(async (body: X) => unwrap(await api.PUT("/api/admin/quota", { body })))`.
 */
export function useConfigMutation<TVariables, TData>(
  mutationFn: (variables: TVariables) => Promise<TData>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.config }),
  });
}

/**
 * Config mutation whose response is the updated `ConfigPayload`: shows it
 * right away, then refetches to stay in step with the daemon.
 */
function useConfigPayloadMutation<TVariables>(
  mutationFn: (variables: TVariables) => Promise<Schemas["ConfigPayload"]>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (config) => {
      queryClient.setQueryData(queryKeys.config, config);
      return queryClient.invalidateQueries({ queryKey: queryKeys.config });
    },
  });
}

export const useCreateCredential = () =>
  useConfigPayloadMutation(async (body: Schemas["CredentialPayload"]) =>
    unwrap(await api.POST("/api/admin/credentials", { body })),
  );

export const useUpdateCredential = () =>
  useConfigPayloadMutation(
    async ({
      name,
      body,
    }: {
      name: string;
      body: Schemas["CredentialUpdateRequest"];
    }) =>
      unwrap(
        await api.PUT("/api/admin/credentials/{name}", {
          params: { path: { name } },
          body,
        }),
      ),
  );

export const useDeleteCredential = () =>
  useConfigPayloadMutation(async (name: string) =>
    unwrap(
      await api.DELETE("/api/admin/credentials/{name}", {
        params: { path: { name } },
      }),
    ),
  );

export function useTestCredential() {
  return useMutation({
    mutationFn: async ({ name, model }: { name: string; model: string }) =>
      unwrap(
        await api.POST("/api/admin/credentials/{name}/test", {
          params: { path: { name } },
          body: { model },
        }),
      ),
  });
}

/** Server login endpoints: `/api/admin/oauth/{flow}/{start,complete}`. */
export type LoginFlow = "anthropic" | "openai" | "muse";

async function startLogin(flow: LoginFlow, credentialName: string) {
  const body = { credential_name: credentialName };
  switch (flow) {
    case "anthropic":
      return unwrap(
        await api.POST("/api/admin/oauth/anthropic/start", { body }),
      );
    case "openai":
      return unwrap(await api.POST("/api/admin/oauth/openai/start", { body }));
    case "muse":
      return unwrap(await api.POST("/api/admin/oauth/muse/start", { body }));
  }
}

async function completeLogin(
  flow: LoginFlow,
  body: Schemas["CompleteOAuthRequest"],
) {
  switch (flow) {
    case "anthropic":
      return unwrap(
        await api.POST("/api/admin/oauth/anthropic/complete", { body }),
      );
    case "openai":
      return unwrap(
        await api.POST("/api/admin/oauth/openai/complete", { body }),
      );
    case "muse":
      return unwrap(await api.POST("/api/admin/oauth/muse/complete", { body }));
  }
}

export function useStartLogin(flow: LoginFlow) {
  return useMutation({
    mutationFn: (credentialName: string) => startLogin(flow, credentialName),
  });
}

/**
 * Completes a login. The server answers 200 with `success: false` on failure
 * (and `pending: true` while a device login awaits approval); only a
 * successful answer updates `["config"]`.
 */
export function useCompleteLogin(flow: LoginFlow) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas["CompleteOAuthRequest"]) =>
      completeLogin(flow, body),
    onSuccess: (result) => {
      if (!result.success) return;
      if (result.config)
        queryClient.setQueryData(queryKeys.config, result.config);
      return queryClient.invalidateQueries({ queryKey: queryKeys.config });
    },
  });
}

/**
 * Why a login attempt failed, or null: the request's error, or the text of a
 * finished `success: false` answer (a pending answer is not a failure).
 */
export function loginFailure(complete: {
  error: unknown;
  data: Schemas["CompleteOAuthResponse"] | undefined;
}): unknown {
  if (complete.error) return complete.error;
  const result = complete.data;
  if (!result || result.success || result.pending) return null;
  return result.error || t("Sign-in failed");
}

export const useUpdateModels = () =>
  useConfigPayloadMutation(async (body: Schemas["ModelsSectionPayload"]) =>
    unwrap(await api.PUT("/api/admin/models", { body })),
  );

export const useUpdateQuota = () => {
  const queryClient = useQueryClient();
  return useConfigPayloadMutation(
    async (body: Schemas["QuotaSectionPayload"]) => {
      const config = unwrap(await api.PUT("/api/admin/quota", { body }));
      // The saved rules are counted from now on.
      void queryClient.invalidateQueries({ queryKey: queryKeys.quotaStatus });
      return config;
    },
  );
};

export const useUpdateSettings = () =>
  useConfigPayloadMutation(async (body: Schemas["SettingsPayload"]) =>
    unwrap(await api.PUT("/api/admin/settings", { body })),
  );

/** Whose rows to read (missing: all the caller may see), and how often. */
type Scope = {
  user?: number;
  enabled?: boolean;
  refetchInterval?: number | false;
};

export function useRecentRequests(
  limit: number,
  offset: number,
  { user, key, ...options }: Scope & { key?: number } = {},
) {
  return useQuery({
    queryKey: queryKeys.requests(limit, offset, user, key),
    queryFn: async () =>
      unwrap(
        await api.GET("/api/admin/requests/recent", {
          params: { query: { limit, offset, user, key } },
        }),
      ),
    placeholderData: keepPreviousData,
    ...options,
  });
}

export function useUsageSummary(
  from: number,
  to: number,
  { user, ...options }: Scope = {},
) {
  return useQuery({
    queryKey: queryKeys.usage(from, to, user),
    queryFn: async () =>
      unwrap(
        await api.GET("/api/admin/usage/summary", {
          params: { query: { from, to, user } },
        }),
      ),
    placeholderData: keepPreviousData,
    ...options,
  });
}

export function useCollectedUsageSummary(
  from: number,
  to: number,
  filter: CollectedUsageFilter,
) {
  return useQuery({
    queryKey: queryKeys.collectedUsage(from, to, filter),
    queryFn: async () =>
      unwrap(
        await api.GET("/api/admin/collected-usage/summary", {
          params: { query: { from_ms: from, to_ms: to, ...filter } },
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

export function useAccountUsage() {
  return useQuery({
    queryKey: queryKeys.accountUsage,
    queryFn: async () => unwrap(await api.GET("/api/admin/account/usage")),
    refetchInterval: ACCOUNT_REFRESH_MS,
  });
}

/** Quota counters (`usage.read_all`). Pass `enabled: false` to skip the fetch. */
export function useQuotaStatus(enabled = true) {
  return useQuery({
    enabled,
    queryKey: queryKeys.quotaStatus,
    queryFn: async () => unwrap(await api.GET("/api/admin/quota/status")),
    refetchInterval: ACCOUNT_REFRESH_MS,
  });
}

export function useExtension() {
  return useQuery({
    queryKey: queryKeys.extension,
    queryFn: async () => unwrap(await api.GET("/api/admin/extension")),
    refetchInterval: STATUS_REFRESH_MS,
  });
}

export function useUpdateMuseVideoSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas["MuseVideoSettingsRequest"]) =>
      unwrap(
        await api.PUT("/api/admin/extension/muse-video/settings", { body }),
      ),
    onSuccess: (info) => queryClient.setQueryData(queryKeys.extension, info),
  });
}

export function useMcpTools() {
  return useQuery({
    queryKey: queryKeys.mcpTools,
    queryFn: async () => unwrap(await api.GET("/api/admin/mcp/tools")),
  });
}

export function useSetMcpTool() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, enabled }: { name: string; enabled: boolean }) =>
      unwrap(
        await api.PUT("/api/admin/mcp/tools/{name}", {
          params: { path: { name } },
          body: { enabled },
        }),
      ),
    onSuccess: (tools) => queryClient.setQueryData(queryKeys.mcpTools, tools),
  });
}

/** The latest calls of `user`, or without one of everyone the caller may see. */
export function useMcpCalls(user?: number) {
  return useQuery({
    queryKey: queryKeys.mcpCalls(user),
    queryFn: async () =>
      unwrap(
        await api.GET("/api/admin/mcp/calls", { params: { query: { user } } }),
      ),
    refetchInterval: STATUS_REFRESH_MS,
  });
}

/** The model names the user may ask for. Under `config`, so a save asks again. */
export function useMyModels() {
  return useQuery({
    queryKey: queryKeys.myModels,
    queryFn: async () => unwrap(await api.GET("/api/admin/my-models")),
  });
}

/** Another user's keys (`users.manage`). Under `keys`, so a revoke asks again. */
export function useUserKeys(user: number | undefined) {
  return useQuery({
    queryKey: queryKeys.userKeys(user ?? -1),
    queryFn:
      user === undefined
        ? skipToken
        : async () =>
            unwrap(
              await api.GET("/api/admin/users/{id}/keys", {
                params: { path: { id: user } },
              }),
            ),
  });
}

/** Virtual API keys (`keys.manage`). Pass `enabled: false` to skip the fetch. */
export function useKeys(enabled = true) {
  return useQuery({
    queryKey: queryKeys.keys,
    queryFn: async () => unwrap(await api.GET("/api/admin/keys")),
    enabled,
  });
}

/** A mutation that refetches `queryKey` once it succeeds. */
function useRefetchingMutation<TVariables, TData>(
  queryKey: readonly string[],
  mutationFn: (variables: TVariables) => Promise<TData>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
}

/**
 * Creates a key and queues its secret for `useNewKeySecrets`. The server never
 * repeats the secret, so it must not depend on the form still being open.
 */
export function useCreateKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas["CreateApiKeyRequest"]) =>
      unwrap(await api.POST("/api/admin/keys", { body })),
    onSuccess: ({ key }) => {
      queryClient.setQueryData<string[]>(
        queryKeys.newKeySecrets,
        (secrets = []) => [...secrets, key],
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.keys });
    },
  });
}

/** Secrets of keys just created, oldest first, until dismissed. */
export function useNewKeySecrets() {
  const queryClient = useQueryClient();
  const { data } = useQuery<string[]>({
    queryKey: queryKeys.newKeySecrets,
    queryFn: skipToken,
  });
  return {
    secret: data?.[0] ?? null,
    dismiss: () =>
      queryClient.setQueryData<string[]>(queryKeys.newKeySecrets, (secrets) =>
        secrets?.slice(1),
      ),
  };
}

export const useRevokeKey = () =>
  useRefetchingMutation(queryKeys.keys, async (id: number) =>
    unwrap(
      await api.DELETE("/api/admin/keys/{id}", { params: { path: { id } } }),
    ),
  );

/** Users (`users.manage`). Pass `enabled: false` to skip the fetch. */
export function useUsers(enabled = true) {
  return useQuery({
    queryKey: queryKeys.users,
    queryFn: async () => unwrap(await api.GET("/api/admin/users")),
    enabled,
  });
}

export const useCreateUser = () =>
  useRefetchingMutation(
    queryKeys.users,
    async (body: Schemas["CreateUserRequest"]) =>
      unwrap(await api.POST("/api/admin/users", { body })),
  );

export const useUpdateUser = () =>
  useRefetchingMutation(
    queryKeys.users,
    async ({ id, body }: { id: number; body: Schemas["UpdateUserRequest"] }) =>
      unwrap(
        await api.PUT("/api/admin/users/{id}", {
          params: { path: { id } },
          body,
        }),
      ),
  );

/** Roles (`users.manage`). Pass `enabled: false` to skip the fetch. */
export function useRoles(enabled = true) {
  return useQuery({
    queryKey: queryKeys.roles,
    queryFn: async () => unwrap(await api.GET("/api/admin/roles")),
    enabled,
  });
}

export const useCreateRole = () =>
  useRefetchingMutation(queryKeys.roles, async (body: Schemas["RoleRequest"]) =>
    unwrap(await api.POST("/api/admin/roles", { body })),
  );

export const useUpdateRole = () =>
  useRefetchingMutation(
    queryKeys.roles,
    async ({ id, body }: { id: number; body: Schemas["RoleRequest"] }) =>
      unwrap(
        await api.PUT("/api/admin/roles/{id}", {
          params: { path: { id } },
          body,
        }),
      ),
  );

export const useDeleteRole = () =>
  useRefetchingMutation(queryKeys.roles, async (id: number) =>
    unwrap(
      await api.DELETE("/api/admin/roles/{id}", { params: { path: { id } } }),
    ),
  );

/** The permission catalogue (`GET /api/admin/permissions`). */
export function usePermissionCatalogue() {
  return useQuery({
    queryKey: queryKeys.permissions,
    queryFn: async () => unwrap(await api.GET("/api/admin/permissions")).names,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
