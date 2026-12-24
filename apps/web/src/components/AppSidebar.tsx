import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronRight, LogOut, Route } from "lucide-react";
import { useId, useState } from "react";
import { useLogout, useMe } from "@/auth/session";
import { AreaSwitch } from "@/components/common/AreaSwitch";
import { SidebarEdgeToggle } from "@/components/common/SidebarEdgeToggle";
import {
  adminHome,
  allowed,
  isOn,
  NAV,
  type NavFolder,
} from "@/components/nav";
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

export function AppSidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: me } = useMe();
  const held = new Set(me?.permissions);
  const isAdmin = adminHome(me?.permissions ?? []) !== undefined;
  const area = isAdmin && isOn("/admin", pathname) ? "admin" : "personal";
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link
                to={area === "admin" ? "/admin" : "/"}
                aria-label={t("llm-hub home")}
              >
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
        {isAdmin && <AreaSwitch current={area} />}
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t("Main")}>
          {allowed(NAV[area].groups, held).map((group) => (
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
                        isActive={isOn(to, pathname)}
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
                {allowed(NAV[area].folders, held).map((folder) => (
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

/** Folders the user left open, by id, kept across reloads. */
const openKey = (id: string) => `llm-hub-nav-${id}`;

/** Open while one of its pages is, or when the user left it open. */
function Folder({
  folder: { id, label, icon: Icon, items },
  pathname,
}: {
  folder: NavFolder;
  pathname: string;
}) {
  const { state, isMobile, setOpen: setSidebarOpen } = useSidebar();
  const [chosen, setChosen] = useState<boolean | undefined>(
    () => localStorage.getItem(openKey(id)) !== null || undefined,
  );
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
          if (open) localStorage.removeItem(openKey(id));
          else localStorage.setItem(openKey(id), "1");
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
