import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  Gauge,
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

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown only to users holding this permission (what the page's data needs). */
  permission?: string;
};

export const GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: "overview",
    label: t("Overview"),
    items: [
      {
        to: "/status",
        label: t("Status"),
        icon: Activity,
        permission: "usage.read_all",
      },
      {
        to: "/requests",
        label: t("Requests"),
        icon: ArrowLeftRight,
        permission: "usage.read",
      },
      {
        to: "/usage",
        label: t("Usage"),
        icon: BarChart3,
        permission: "usage.read",
      },
      {
        to: "/local-usage",
        label: t("Local usage"),
        icon: Laptop,
        permission: "usage.read",
      },
    ],
  },
  {
    id: "providers",
    label: t("Providers"),
    items: [
      {
        to: "/credentials",
        label: t("Credentials"),
        icon: KeyRound,
        permission: "credentials.read",
      },
      {
        to: "/balances",
        label: t("Balances & limits"),
        icon: Wallet,
        permission: "usage.read_all",
      },
      {
        to: "/quota",
        label: t("Quota"),
        icon: Gauge,
        permission: "credentials.read",
      },
    ],
  },
  {
    id: "routing",
    label: t("Routing"),
    items: [
      {
        to: "/models",
        label: t("Models"),
        icon: Boxes,
        permission: "credentials.read",
      },
      {
        to: "/proxy",
        label: t("Proxy"),
        icon: SlidersHorizontal,
        permission: "credentials.read",
      },
    ],
  },
  {
    id: "integrations",
    label: t("Integrations"),
    items: [
      { to: "/connect", label: t("Connect a tool"), icon: SquareTerminal },
      {
        to: "/extension",
        label: t("Extension"),
        icon: Puzzle,
        permission: "extension.connect",
      },
      {
        to: "/mcp",
        label: t("MCP"),
        icon: Plug,
        permission: "mcp.use",
      },
    ],
  },
];

export type NavFolder = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
};

/** Items that open in place to show their pages. */
export const FOLDERS: NavFolder[] = [
  {
    id: "settings",
    label: t("Settings"),
    icon: Settings,
    items: [
      { to: "/settings/account", label: t("My account"), icon: UserCog },
      { to: "/settings/appearance", label: t("Appearance"), icon: Palette },
      {
        to: "/settings/keys",
        label: t("Keys"),
        icon: KeySquare,
        permission: "keys.manage",
      },
    ],
  },
  {
    id: "access",
    label: t("Access management"),
    icon: ShieldCheck,
    items: [
      {
        to: "/settings/users",
        label: t("Users"),
        icon: Users,
        permission: "users.manage",
      },
      {
        to: "/settings/roles",
        label: t("Roles"),
        icon: IdCard,
        permission: "users.manage",
      },
      {
        to: "/settings/permissions",
        label: t("Permissions"),
        icon: ListChecks,
        permission: "users.manage",
      },
    ],
  },
];

/** Drops the items the user may not open, then the groups left empty. */
export function allowed<T extends { items: NavItem[] }>(
  groups: T[],
  held: Set<string>,
): T[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((i) => !i.permission || held.has(i.permission)),
    }))
    .filter((group) => group.items.length > 0);
}

/** The first page the user may open; everyone has their own account. */
export function homePage(permissions: readonly string[]): string {
  const [first] = allowed(GROUPS, new Set(permissions));
  return first?.items[0].to ?? "/settings/account";
}
