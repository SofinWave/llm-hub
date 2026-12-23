import { ChevronLeft, ChevronRight } from "lucide-react";
import { useSidebar } from "@/components/ui/sidebar";
import { t } from "@/i18n";

/**
 * Desktop collapse/expand arrow: a tab on the sidebar's right edge, ~1/5
 * down. It starts 1px inside the sidebar to cover its right border, so the
 * tab reads as part of the sidebar.
 */
export function SidebarEdgeToggle() {
  const { state, toggleSidebar } = useSidebar();
  const expanded = state === "expanded";
  const Icon = expanded ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      aria-label={expanded ? t("Collapse sidebar") : t("Expand sidebar")}
      aria-expanded={expanded}
      title={expanded ? t("Collapse sidebar") : t("Expand sidebar")}
      className="absolute top-[20%] -right-[15px] z-30 hidden h-8 w-4 items-center justify-center rounded-r-md border border-sidebar-border border-l-0 bg-sidebar text-muted-foreground transition-colors hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring md:flex"
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
