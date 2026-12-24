import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  Outlet,
  type RouterHistory,
  redirect,
} from "@tanstack/react-router";
import { AuthGate } from "./auth/AuthGate";
import { useMe } from "./auth/session";
import { AdminArea } from "./components/AdminArea";
import { NotFound } from "./components/NotFound";
import { adminHome } from "./components/nav";
import { RouteError, RoutePending } from "./components/RouteFallbacks";
import { LoginScreen } from "./routes/login";
import { OverviewScreen } from "./routes/overview";

const rootRoute = createRootRoute({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
  }),
  component: LoginScreen,
});

const id = (value: unknown) => (typeof value === "number" ? value : undefined);

/** Admin pages of many people's rows can be narrowed to one of them. */
const byUser = (search: Record<string, unknown>): { user?: number } => ({
  user: id(search.user),
});

/** Every page but `/login`: needs a session, renders inside the sidebar layout. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AuthGate,
});

const overviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: OverviewScreen,
});

const requestsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/requests",
  validateSearch: (search: Record<string, unknown>): { key?: number } => ({
    key: id(search.key),
  }),
  component: lazyRouteComponent(
    () => import("./routes/requests"),
    "MyRequestsScreen",
  ),
});

const usageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/usage",
  component: lazyRouteComponent(
    () => import("./routes/usage"),
    "MyUsageScreen",
  ),
});

const localUsageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/local-usage",
  component: lazyRouteComponent(
    () => import("./routes/localUsage"),
    "MyLocalUsageScreen",
  ),
});

const keysRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/keys",
  component: lazyRouteComponent(() => import("./routes/keys"), "KeysScreen"),
});

const myModelsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/models",
  component: lazyRouteComponent(
    () => import("./routes/myModels"),
    "MyModelsScreen",
  ),
});

const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connect",
  validateSearch: (search: Record<string, unknown>): { model?: string } => ({
    model: typeof search.model === "string" ? search.model : undefined,
  }),
  component: lazyRouteComponent(
    () => import("./routes/connect"),
    "ConnectScreen",
  ),
});

const extensionRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/extension",
  component: lazyRouteComponent(
    () => import("./routes/extension"),
    "ExtensionScreen",
  ),
});

const mcpRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mcp",
  component: lazyRouteComponent(() => import("./routes/mcp"), "McpScreen"),
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
});

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/settings/account", replace: true });
  },
});

const settingsAccountRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/account",
  component: lazyRouteComponent(
    () => import("./routes/settings"),
    "AccountSettings",
  ),
});

const settingsAppearanceRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/appearance",
  component: lazyRouteComponent(
    () => import("./routes/settings"),
    "AppearanceSettings",
  ),
});

/** Pages about the whole hub, each only for users holding what it needs. */
const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: AdminArea,
});

/** Which page comes first depends on the user, known once signed in. */
function AdminHome() {
  const { data: me } = useMe();
  return me ? <Navigate to={adminHome(me.permissions) ?? "/"} replace /> : null;
}

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  component: AdminHome,
});

const adminStatusRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/status",
  component: lazyRouteComponent(
    () => import("./routes/status"),
    "StatusScreen",
  ),
});

const adminRequestsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/requests",
  validateSearch: (
    search: Record<string, unknown>,
  ): { user?: number; key?: number } => ({
    ...byUser(search),
    key: id(search.key),
  }),
  component: lazyRouteComponent(
    () => import("./routes/requests"),
    "AllRequestsScreen",
  ),
});

const adminUsageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/usage",
  validateSearch: byUser,
  component: lazyRouteComponent(
    () => import("./routes/usage"),
    "AllUsageScreen",
  ),
});

const adminLocalUsageRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/local-usage",
  validateSearch: byUser,
  component: lazyRouteComponent(
    () => import("./routes/localUsage"),
    "AllLocalUsageScreen",
  ),
});

const credentialsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/credentials",
  component: lazyRouteComponent(
    () => import("./routes/accounts"),
    "AccountsScreen",
  ),
});

const balancesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/balances",
  component: lazyRouteComponent(
    () => import("./routes/balances"),
    "BalancesScreen",
  ),
});

const quotaRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/quota",
  component: lazyRouteComponent(() => import("./routes/quota"), "QuotaScreen"),
});

const modelsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/models",
  component: lazyRouteComponent(
    () => import("./routes/models"),
    "ModelsScreen",
  ),
});

const proxyRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/proxy",
  component: lazyRouteComponent(() => import("./routes/proxy"), "ProxyScreen"),
});

const integrationsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/integrations",
  component: lazyRouteComponent(
    () => import("./routes/integrations"),
    "IntegrationsScreen",
  ),
});

const usersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/users",
  component: lazyRouteComponent(() => import("./routes/users"), "UsersScreen"),
});

const rolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles",
  component: lazyRouteComponent(() => import("./routes/roles"), "RolesScreen"),
});

const roleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/roles/$roleId",
  component: lazyRouteComponent(() => import("./routes/roles"), "RoleScreen"),
});

const permissionsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/permissions",
  component: lazyRouteComponent(
    () => import("./routes/permissions"),
    "PermissionsScreen",
  ),
});

/** The name is a search value: model globs in it may contain `/` and `*`. */
const permissionRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/permissions/detail",
  validateSearch: (search: Record<string, unknown>): { name: string } => ({
    name: String(search.name ?? ""),
  }),
  beforeLoad: ({ search }) => {
    if (!search.name) throw redirect({ to: "/admin/permissions" });
  },
  component: lazyRouteComponent(
    () => import("./routes/permissions"),
    "PermissionScreen",
  ),
});

const appRoutes = appRoute.addChildren([
  overviewRoute,
  requestsRoute,
  usageRoute,
  localUsageRoute,
  keysRoute,
  myModelsRoute,
  connectRoute,
  extensionRoute,
  mcpRoute,
  settingsRoute.addChildren([
    settingsIndexRoute,
    settingsAccountRoute,
    settingsAppearanceRoute,
  ]),
  adminRoute.addChildren([
    adminIndexRoute,
    adminStatusRoute,
    adminRequestsRoute,
    adminUsageRoute,
    adminLocalUsageRoute,
    credentialsRoute,
    balancesRoute,
    quotaRoute,
    modelsRoute,
    proxyRoute,
    integrationsRoute,
    usersRoute,
    rolesRoute,
    roleRoute,
    permissionsRoute,
    permissionRoute,
  ]),
]);

const routeTree = rootRoute.addChildren([loginRoute, appRoutes]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    basepath: "/app",
    history,
    defaultNotFoundComponent: NotFound,
    defaultPendingComponent: RoutePending,
    defaultPendingMs: 150,
    defaultErrorComponent: ({ error }) => <RouteError error={error} />,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
