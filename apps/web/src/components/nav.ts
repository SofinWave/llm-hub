import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  Gauge,
  House,
  IdCard,
  KeyRound,
  KeySquare,
  Laptop,
  ListChecks,
  type LucideIcon,
  Palette,
  Plug,
  Puzzle,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  UserCog,
  Users,
  Wallet,
} from "lucide-react";
import { t } from "@/i18n";

export type Area = "personal" | "admin";

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown only to users holding all of these (what the page's data needs). */
  needs?: readonly string[];
};

export type NavGroup = { id: string; label: string; items: NavItem[] };

/** Items that open in place to show their pages. */
export type NavFolder = NavGroup & { icon: LucideIcon };

const USAGE = ["usage.read"];
const EVERYONES_USAGE = ["usage.read", "usage.read_all"];
const CONFIG = ["credentials.read"];
const USERS = ["users.manage"];

export const NAV: Record<Area, { groups: NavGroup[]; folders: NavFolder[] }> = {
  personal: {
    groups: [
      {
        id: "overview",
        label: t("My usage"),
        items: [
          { to: "/", label: t("Overview"), icon: House },
          {
            to: "/requests",
            label: t("Requests"),
            icon: ArrowLeftRight,
            needs: USAGE,
          },
          { to: "/usage", label: t("Usage"), icon: BarChart3, needs: USAGE },
          {
            to: "/local-usage",
            label: t("Local usage"),
            icon: Laptop,
            needs: USAGE,
          },
        ],
      },
      {
        id: "use",
        label: t("Use the hub"),
        items: [
          {
            to: "/keys",
            label: t("Keys"),
            icon: KeySquare,
            needs: ["keys.manage"],
          },
          { to: "/models", label: t("Models"), icon: Boxes },
          { to: "/connect", label: t("Connect a tool"), icon: SquareTerminal },
          {
            to: "/extension",
            label: t("Extension"),
            icon: Puzzle,
            needs: ["extension.connect"],
          },
          { to: "/mcp", label: t("MCP"), icon: Plug, needs: ["mcp.use"] },
        ],
      },
    ],
    folders: [
      {
        id: "settings",
        label: t("Settings"),
        icon: Settings,
        items: [
          { to: "/settings/account", label: t("My account"), icon: UserCog },
          { to: "/settings/appearance", label: t("Appearance"), icon: Palette },
        ],
      },
    ],
  },
  admin: {
    groups: [
      {
        id: "system",
        label: t("Whole hub"),
        items: [
          {
            to: "/admin/status",
            label: t("Status"),
            icon: Activity,
            needs: ["usage.read_all"],
          },
          {
            to: "/admin/requests",
            label: t("Requests"),
            icon: ArrowLeftRight,
            needs: EVERYONES_USAGE,
          },
          {
            to: "/admin/usage",
            label: t("Usage"),
            icon: BarChart3,
            needs: EVERYONES_USAGE,
          },
          {
            to: "/admin/local-usage",
            label: t("Local usage"),
            icon: Laptop,
            needs: EVERYONES_USAGE,
          },
        ],
      },
      {
        id: "providers",
        label: t("Providers"),
        items: [
          {
            to: "/admin/credentials",
            label: t("Credentials"),
            icon: KeyRound,
            needs: CONFIG,
          },
          {
            to: "/admin/balances",
            label: t("Balances & limits"),
            icon: Wallet,
            needs: ["usage.read_all"],
          },
          {
            to: "/admin/quota",
            label: t("Quota"),
            icon: Gauge,
            needs: CONFIG,
          },
        ],
      },
      {
        id: "gateway",
        label: t("Gateway"),
        items: [
          {
            to: "/admin/models",
            label: t("Models"),
            icon: Boxes,
            needs: CONFIG,
          },
          {
            to: "/admin/proxy",
            label: t("Proxy"),
            icon: SlidersHorizontal,
            needs: CONFIG,
          },
          {
            to: "/admin/integrations",
            label: t("Extension & MCP"),
            icon: Plug,
            needs: ["settings.write"],
          },
        ],
      },
    ],
    folders: [
      {
        id: "access",
        label: t("Access management"),
        icon: ShieldCheck,
        items: [
          {
            to: "/admin/users",
            label: t("Users"),
            icon: Users,
            needs: USERS,
          },
          {
            to: "/admin/roles",
            label: t("Roles"),
            icon: IdCard,
            needs: USERS,
          },
          {
            to: "/admin/permissions",
            label: t("Permissions"),
            icon: ListChecks,
            needs: USERS,
          },
        ],
      },
    ],
  },
};

export const itemsOf = (area: Area): NavItem[] =>
  [...NAV[area].groups, ...NAV[area].folders].flatMap((g) => g.items);

export const isAllowed = (item: NavItem, held: ReadonlySet<string>) =>
  (item.needs ?? []).every((p) => held.has(p));

/** Drops the items the user may not open, then the groups left empty. */
export function allowed<T extends { items: NavItem[] }>(
  groups: T[],
  held: ReadonlySet<string>,
): T[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((i) => isAllowed(i, held)),
    }))
    .filter((group) => group.items.length > 0);
}

/** True on the page itself and on the detail pages under it. */
export const isOn = (to: string, pathname: string) =>
  pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));

/** The first admin page the user may open, if any. */
export const adminHome = (permissions: readonly string[]) => {
  const held = new Set(permissions);
  return itemsOf("admin").find((i) => isAllowed(i, held))?.to;
};

/** Where pages lived before there were two areas. */
const MOVED: Record<string, string> = {
  "/status": "/admin/status",
  "/credentials": "/admin/credentials",
  "/balances": "/admin/balances",
  "/account": "/admin/balances",
  "/quota": "/admin/quota",
  "/proxy": "/admin/proxy",
  "/muse": "/extension",
  "/users": "/admin/users",
  "/settings/keys": "/keys",
  "/settings/users": "/admin/users",
  "/settings/roles": "/admin/roles",
  "/settings/permissions": "/admin/permissions",
};

/** The new address of a page that moved, detail pages included. */
export function movedTo(pathname: string): string | undefined {
  const from = Object.keys(MOVED).find((p) => isOn(p, pathname));
  return from && MOVED[from] + pathname.slice(from.length);
}
