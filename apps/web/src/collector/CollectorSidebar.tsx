import { Link, useRouterState } from "@tanstack/react-router";
import { Activity, type LucideIcon, Route, Settings } from "lucide-react";
import { SidebarEdgeToggle } from "@/components/common/SidebarEdgeToggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { t } from "@/i18n";
import { useStatus } from "./status";

const ITEMS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: "/", label: t("Status"), icon: Activity },
  { to: "/settings", label: t("Settings"), icon: Settings },
];

export function CollectorSidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const machine = useStatus().data?.config?.machine_name;
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/" aria-label={t("llm-hub home")}>
                <span className="flex size-8 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
                  <Route className="size-4" aria-hidden />
                </span>
                <span className="flex flex-col leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="font-semibold">llm-hub</span>
                  <span className="text-muted-foreground text-xs">
                    collector
                  </span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t("Main")}>
          <SidebarGroup>
            <SidebarMenu>
              {ITEMS.map(({ to, label, icon: Icon }) => (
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
          </SidebarGroup>
        </nav>
      </SidebarContent>
      {machine && (
        <SidebarFooter className="truncate px-4 text-muted-foreground text-xs group-data-[collapsible=icon]:hidden">
          {machine}
        </SidebarFooter>
      )}
      <SidebarEdgeToggle />
    </Sidebar>
  );
}
