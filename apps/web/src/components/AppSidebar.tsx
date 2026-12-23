import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  Clapperboard,
  Gauge,
  KeyRound,
  KeySquare,
  Laptop,
  LogOut,
  type LucideIcon,
  Route,
  Settings,
  SlidersHorizontal,
  UserRound,
  Users,
} from "lucide-react";
import { useLogout, useMe } from "@/auth/session";
import { SidebarEdgeToggle } from "@/components/common/SidebarEdgeToggle";
import { notifySignOutFailed } from "@/components/notify";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { rich, t } from "@/i18n";

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown only to users holding this permission (what the page's data needs). */
  permission?: string;
};

const GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: "overview",
    label: t("Overview"),
    items: [
      {
        to: "/status",
        label: t("Status"),
        icon: Activity,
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
      {
        to: "/requests",
        label: t("Requests"),
        icon: ArrowLeftRight,
        permission: "usage.read",
      },
      {
        to: "/account",
        label: t("Account"),
        icon: UserRound,
        permission: "usage.read_all",
      },
    ],
  },
  {
    id: "configure",
    label: t("Configure"),
    items: [
      {
        to: "/credentials",
        label: t("Credentials"),
        icon: KeyRound,
        permission: "credentials.read",
      },
      {
        to: "/models",
        label: t("Models"),
        icon: Boxes,
        permission: "credentials.read",
      },
      {
        to: "/quota",
        label: t("Quota"),
        icon: Gauge,
        permission: "credentials.read",
      },
      {
        to: "/proxy",
        label: t("Proxy"),
        icon: SlidersHorizontal,
        permission: "credentials.read",
      },
      {
        to: "/muse",
        label: t("Muse video"),
        icon: Clapperboard,
        permission: "settings.write",
      },
    ],
  },
  {
    id: "access",
    label: t("Access"),
    items: [
      {
        to: "/keys",
        label: t("Keys"),
        icon: KeySquare,
        permission: "keys.manage",
      },
      {
        to: "/users",
        label: t("Users & Roles"),
        icon: Users,
        permission: "users.manage",
      },
    ],
  },
];

export function AppSidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: me } = useMe();
  const held = new Set(me?.permissions ?? []);
  const groups = GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((i) => !i.permission || held.has(i.permission)),
  })).filter((group) => group.items.length > 0);
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/status" aria-label={t("llm-hub home")}>
                <span className="flex size-8 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
                  <Route className="size-4" aria-hidden />
                </span>
                <span className="flex flex-col leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="font-semibold">llm-hub</span>
                  <span className="text-muted-foreground text-xs">proxy</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t("Main")}>
          {groups.map((group) => (
            <SidebarGroup
              key={group.label}
              role="group"
              aria-labelledby={`nav-${group.id}`}
            >
              <SidebarGroupLabel id={`nav-${group.id}`}>
                {group.label}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map(({ to, label, icon: Icon }) => (
                    <SidebarMenuItem key={to}>
                      <SidebarMenuButton
                        asChild
                        tooltip={label}
                        isActive={pathname === to}
                      >
                        <Link to={to}>
                          <Icon aria-hidden />
                          <span className="group-data-[collapsible=icon]:hidden">
                            {label}
                          </span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <UserMenu username={me?.username} pathname={pathname} />
      </SidebarFooter>
      <SidebarEdgeToggle />
    </Sidebar>
  );
}

/** What every signed-in user gets, whatever their permissions. */
function UserMenu({
  username,
  pathname,
}: {
  username?: string;
  pathname: string;
}) {
  const navigate = useNavigate();
  const logout = useLogout();
  return (
    <SidebarMenu>
      <SidebarMenuItem className="px-2 text-muted-foreground text-xs group-data-[collapsible=icon]:hidden">
        {rich("Signed in as {username}", {
          username: (
            <span className="font-medium text-sidebar-foreground">
              {username}
            </span>
          ),
        })}
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          asChild
          tooltip={t("Settings")}
          isActive={pathname === "/settings"}
        >
          <Link to="/settings">
            <Settings aria-hidden />
            <span className="group-data-[collapsible=icon]:hidden">
              {t("Settings")}
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={t("Sign out")}
          disabled={logout.isPending}
          onClick={() =>
            logout.mutate(undefined, {
              onSuccess: () => void navigate({ to: "/login", replace: true }),
              onError: notifySignOutFailed,
            })
          }
        >
          <LogOut aria-hidden />
          <span className="group-data-[collapsible=icon]:hidden">
            {t("Sign out")}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
