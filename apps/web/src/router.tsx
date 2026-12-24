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
import { homePage } from "./components/nav";
import { RouteError, RoutePending } from "./components/RouteFallbacks";
import { LoginScreen } from "./routes/login";
import { StatusScreen } from "./routes/status";

const rootRoute = createRootRoute({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
  }),
  component: LoginScreen,
});

/** Every page but `/login`: needs a session, renders inside the sidebar layout. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AuthGate,
});

/** Which page comes first depends on the user, known once signed in. */
function Home() {
  const { data: me } = useMe();
  return me ? <Navigate to={homePage(me.permissions)} replace /> : null;
}

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: Home,
});

const statusRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/status",
  component: StatusScreen,
});

const credentialsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/credentials",
  component: lazyRouteComponent(
    () => import("./routes/accounts"),
    "AccountsScreen",
  ),
});

const modelsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/models",
  component: lazyRouteComponent(
    () => import("./routes/models"),
    "ModelsScreen",
  ),
});

const quotaRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/quota",
  component: lazyRouteComponent(() => import("./routes/quota"), "QuotaScreen"),
});

const proxyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/proxy",
  component: lazyRouteComponent(() => import("./routes/proxy"), "ProxyScreen"),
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

const settingsKeysRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/keys",
  component: lazyRouteComponent(() => import("./routes/keys"), "KeysScreen"),
});

const settingsUsersRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/users",
  component: lazyRouteComponent(() => import("./routes/users"), "UsersScreen"),
});

const settingsRolesRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/roles",
  component: lazyRouteComponent(() => import("./routes/roles"), "RolesScreen"),
});

const settingsRoleRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/roles/$roleId",
  component: lazyRouteComponent(() => import("./routes/roles"), "RoleScreen"),
});

const settingsPermissionsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/permissions",
  component: lazyRouteComponent(
    () => import("./routes/permissions"),
    "PermissionsScreen",
  ),
});

/** The name is a search value: model globs in it may contain `/` and `*`. */
const settingsPermissionRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/permissions/detail",
  validateSearch: (search: Record<string, unknown>): { name: string } => ({
    name: String(search.name ?? ""),
  }),
  beforeLoad: ({ search }) => {
    if (!search.name) throw redirect({ to: "/settings/permissions" });
  },
  component: lazyRouteComponent(
    () => import("./routes/permissions"),
    "PermissionScreen",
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

const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connect",
  component: lazyRouteComponent(
    () => import("./routes/connect"),
    "ConnectScreen",
  ),
});

const mcpRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/mcp",
  component: lazyRouteComponent(() => import("./routes/mcp"), "McpScreen"),
});

/** What Extension was called when it could only make Muse videos. */
const oldMuseRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/muse",
  beforeLoad: () => {
    throw redirect({ to: "/extension", replace: true });
  },
});

const requestsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/requests",
  validateSearch: (search: Record<string, unknown>): { key?: number } => ({
    key: typeof search.key === "number" ? search.key : undefined,
  }),
  component: lazyRouteComponent(
    () => import("./routes/requests"),
    "RequestsScreen",
  ),
});

const usageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/usage",
  component: lazyRouteComponent(() => import("./routes/usage"), "UsageScreen"),
});

const localUsageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/local-usage",
  component: lazyRouteComponent(
    () => import("./routes/localUsage"),
    "LocalUsageScreen",
  ),
});

const balancesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/balances",
  component: lazyRouteComponent(
    () => import("./routes/balances"),
    "BalancesScreen",
  ),
});

/** What Balances & limits was called before. */
const oldAccountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  beforeLoad: () => {
    throw redirect({ to: "/balances", replace: true });
  },
});

/** Where Keys and Users & Roles lived before they moved into Settings. */
const oldKeysRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/keys",
  beforeLoad: () => {
    throw redirect({ to: "/settings/keys", replace: true });
  },
});

const oldUsersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/users",
  beforeLoad: () => {
    throw redirect({ to: "/settings/users", replace: true });
  },
});

const appRoutes = appRoute.addChildren([
  indexRoute,
  statusRoute,
  credentialsRoute,
  modelsRoute,
  quotaRoute,
  requestsRoute,
  usageRoute,
  localUsageRoute,
  balancesRoute,
  oldAccountRoute,
  proxyRoute,
  settingsRoute.addChildren([
    settingsIndexRoute,
    settingsAccountRoute,
    settingsAppearanceRoute,
    settingsKeysRoute,
    settingsUsersRoute,
    settingsRolesRoute,
    settingsRoleRoute,
    settingsPermissionsRoute,
    settingsPermissionRoute,
  ]),
  extensionRoute,
  connectRoute,
  mcpRoute,
  oldMuseRoute,
  oldKeysRoute,
  oldUsersRoute,
]);

const routeTree = rootRoute.addChildren([loginRoute, appRoutes]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    basepath: "/admin",
    history,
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
