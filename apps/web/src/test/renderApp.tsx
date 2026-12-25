import type { DefaultOptions } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { components } from "@/api/schema";
import { App, createQueryClient } from "@/app";
import { createAppRouter } from "@/router";
import { type FakeRoutes, fakeFetch, json } from "./fakeFetch";

type ConfigPayload = components["schemas"]["ConfigPayload"];
type MeResponse = components["schemas"]["MeResponse"];

export const ALL_PERMISSIONS = [
  "credentials.read",
  "credentials.write",
  "keys.manage",
  "llm.invoke:*",
  "models.read",
  "models.write",
  "settings.write",
  "extension.connect",
  "mcp.use",
  "usage.read",
  "usage.read_all",
  "users.manage",
];

/** The signed-in user every test gets unless it overrides `GET /auth/me`. */
export const adminMe: MeResponse = {
  id: 1,
  username: "admin",
  permissions: ALL_PERMISSIONS,
};

/**
 * Renders the full app at `path` (e.g. "/app/admin/status") against faked routes.
 * `GET /auth/me` answers with `adminMe`, and the config (asked for by every
 * page that shows credential names) with an empty one, unless `routes`
 * overrides them.
 * Failures are not retried; pass `defaultOptions` to test the app's own policy.
 */
export function renderApp(
  path: string,
  routes: FakeRoutes,
  defaultOptions: DefaultOptions = {
    queries: { retry: false },
    mutations: { retry: false },
  },
) {
  vi.stubGlobal(
    "fetch",
    fakeFetch({
      "GET /auth/me": () => json<MeResponse>(adminMe),
      "GET /api/admin/config": () =>
        json<ConfigPayload>({ port: 8787, credentials: [], models: [] }),
      ...routes,
    }),
  );
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  const queryClient = createQueryClient(router, defaultOptions);
  const result = render(<App router={router} queryClient={queryClient} />);
  return { ...result, router, queryClient };
}
