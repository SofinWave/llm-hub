import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  ChevronRight,
  Clapperboard,
  Gauge,
  IdCard,
  KeyRound,
  KeySquare,
  Laptop,
  ListChecks,
  LogOut,
  type LucideIcon,
  Palette,
  Route,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  UserCog,
  UserRound,
  Users,
} from "lucide-react";
import { useId, useState } from "react";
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
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { rich, t } from "@/i18n";
import { cn } from "@/lib/utils";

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
];

type NavFolder = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
};

/** Items that open in place to show their pages. */
const FOLDERS: NavFolder[] = [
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
function allowed<T extends { items: NavItem[] }>(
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

export function AppSidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: me } = useMe();
  const held = new Set(me?.permissions ?? []);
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
          {allowed(GROUPS, held).map((group) => (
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
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {allowed(FOLDERS, held).map((folder) => (
                  <Folder key={folder.id} folder={folder} pathname={pathname} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <UserMenu username={me?.username} />
      </SidebarFooter>
      <SidebarEdgeToggle />
    </Sidebar>
  );
}

/** True on the page itself and on the detail pages under it. */
const isOn = (to: string, pathname: string) =>
  pathname === to || pathname.startsWith(`${to}/`);

/** Open while one of its pages is, until the user opens or closes it. */
function Folder({
  folder: { label, icon: Icon, items },
  pathname,
}: {
  folder: NavFolder;
  pathname: string;
}) {
  const { state, isMobile, setOpen: setSidebarOpen } = useSidebar();
  const [chosen, setChosen] = useState<boolean>();
  const listId = useId();
  const active = items.some((i) => isOn(i.to, pathname));
  const iconOnly = state === "collapsed" && !isMobile;
  const open = !iconOnly && (chosen ?? active);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip={label}
        isActive={active && !open}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          // The icon rail has no room for the pages, so widen it first.
          if (iconOnly) setSidebarOpen(true);
          setChosen(!open);
        }}
      >
        <Icon aria-hidden />
        <span className="group-data-[collapsible=icon]:hidden">{label}</span>
        <ChevronRight
          aria-hidden
          className={cn(
            "ml-auto transition-transform group-data-[collapsible=icon]:hidden",
            open && "rotate-90",
          )}
        />
      </SidebarMenuButton>
      {open && (
        <SidebarMenuSub id={listId} aria-label={label}>
          {items.map((item) => (
            <SidebarMenuSubItem key={item.to}>
              <SidebarMenuSubButton asChild isActive={isOn(item.to, pathname)}>
                <Link to={item.to}>
                  <item.icon aria-hidden />
                  <span>{item.label}</span>
                </Link>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  );
}

/** What every signed-in user gets, whatever their permissions. */
function UserMenu({ username }: { username?: string }) {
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
