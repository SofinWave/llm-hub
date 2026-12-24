import { Link, useNavigate } from "@tanstack/react-router";
import { ShieldCheck, UserRound } from "lucide-react";
import type { Area } from "@/components/nav";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { t } from "@/i18n";

const AREAS = [
  { area: "personal", to: "/", label: t("Personal"), icon: UserRound },
  { area: "admin", to: "/admin", label: t("Admin"), icon: ShieldCheck },
] as const;

/** Swaps the sidebar between the user's own pages and the hub's. */
export function AreaSwitch({ current }: { current: Area }) {
  const { state, isMobile } = useSidebar();
  const navigate = useNavigate();
  // The icon rail has room for one: where the click leads.
  if (state === "collapsed" && !isMobile) {
    const { to, label, icon: Icon } = current === "admin" ? AREAS[0] : AREAS[1];
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild tooltip={label}>
            <Link to={to} aria-label={label}>
              <Icon aria-hidden />
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      spacing={0}
      className="w-full"
      aria-label={t("Area")}
      value={current}
      onValueChange={(next) => {
        const chosen = AREAS.find((a) => a.area === next);
        // Empty when the current area is pressed again.
        if (chosen) void navigate({ to: chosen.to });
      }}
    >
      {AREAS.map(({ area, label, icon: Icon }) => (
        <ToggleGroupItem key={area} value={area} className="flex-1">
          <Icon aria-hidden />
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
