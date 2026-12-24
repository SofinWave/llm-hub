import { Outlet } from "@tanstack/react-router";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppSidebar } from "./AppSidebar";
import { NewKeyDialog } from "./NewKeyDialog";
import { MobileHeader } from "./PageHeader";

/** The sidebar writes this cookie itself but leaves reading it to us. */
const sidebarOpen = () => !document.cookie.includes("sidebar_state=false");

export function RootLayout() {
  return (
    <TooltipProvider delayDuration={0}>
      <SidebarProvider defaultOpen={sidebarOpen()}>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <MobileHeader />
          <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-8">
            <Outlet />
          </div>
        </SidebarInset>
        <NewKeyDialog />
        <Toaster position="bottom-right" />
      </SidebarProvider>
    </TooltipProvider>
  );
}
