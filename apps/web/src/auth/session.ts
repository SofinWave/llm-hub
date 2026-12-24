import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { hasStatus, unwrap } from "@/api/errors";
import type { components } from "@/api/schema";
import type { AppRouter } from "@/router";

type Schemas = components["schemas"];
export type Me = Schemas["MeResponse"];

export const meQueryKey = ["auth", "me"] as const;

/** The signed-in user (`GET /auth/me`); fails with 401 when signed out. */
export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: async () => unwrap(await api.GET("/auth/me")),
    staleTime: 60_000,
  });
}

/**
 * The signed-in user's id. Until it is known, one no user has, so that a
 * page of their own rows never asks for everyone's.
 */
export function useMyId(): number {
  return useMe().data?.id ?? -1;
}

/** True when the signed-in user holds `permission`. */
export function useCan(permission: string): boolean {
  const { data } = useMe();
  return data?.permissions.includes(permission) ?? false;
}

/**
 * Signs in. Clears every cached query first so nothing from an earlier
 * session leaks into the new one, then seeds `useMe`.
 */
export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas["LoginRequest"]) =>
      unwrap(await api.POST("/auth/login", { body })),
    onSuccess: ({ user }) => {
      queryClient.clear();
      queryClient.setQueryData(meQueryKey, user);
    },
  });
}

/** Changes the user's own password; the answer is a new session. */
export function useChangePassword() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas["ChangePasswordRequest"]) =>
      unwrap(await api.PUT("/auth/password", { body })),
    onSuccess: ({ user }) => queryClient.setQueryData(meQueryKey, user),
  });
}

/** Signs out. A 401 means the session is already gone, which is as good. */
export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        unwrap(await api.POST("/auth/logout"));
      } catch (error) {
        if (!hasStatus(error, 401)) throw error;
      }
    },
    onSuccess: () => queryClient.clear(),
  });
}

/** An in-app path to return to after login, or the home page when unsafe or missing. */
export function safeRedirect(redirect: unknown): string {
  // Browsers read `\` as `/` and drop tabs and newlines, so `/\evil` would
  // leave the site: refuse both rather than guess how a URL parses.
  if (
    typeof redirect !== "string" ||
    !redirect.startsWith("/") ||
    redirect.startsWith("//") ||
    redirect.includes("\\") ||
    [...redirect].some((c) => c.charCodeAt(0) < 0x20) ||
    redirect.startsWith("/login")
  ) {
    return "/";
  }
  return redirect;
}

/** Sends the user to `/login`, remembering the current page. No-op on `/login`. */
export function goToLogin(router: AppRouter) {
  const location = router.state.location;
  if (location.pathname === "/login") return;
  void router.navigate({
    to: "/login",
    search: { redirect: location.href },
    replace: true,
  });
}
