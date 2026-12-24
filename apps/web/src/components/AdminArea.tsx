import { Outlet, useRouterState } from "@tanstack/react-router";
import { useMe } from "@/auth/session";
import { NoAccess } from "./NotFound";
import { isAllowed, isOn, itemsOf } from "./nav";

/** The hub's own pages, each only for users holding what it needs. */
export function AdminArea() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: me } = useMe();
  const item = itemsOf("admin").find((i) => isOn(i.to, pathname));
  const allowed = !item || isAllowed(item, new Set(me?.permissions));
  return allowed ? <Outlet /> : <NoAccess />;
}
