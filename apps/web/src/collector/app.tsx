import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { MobileHeader } from "@/components/PageHeader";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CollectorSidebar } from "./CollectorSidebar";
import { SettingsPage } from "./SettingsPage";
import { StatusPage } from "./StatusPage";

const rootRoute = createRootRoute({
  component: () => (
    <TooltipProvider delayDuration={0}>
      <SidebarProvider>
        <CollectorSidebar />
        <SidebarInset>
          <MobileHeader />
          <div className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-8">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  ),
});

const routeTree = rootRoute.addChildren([
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: StatusPage,
  }),
  // crates/collector/src/ui.rs serves the page at this path too.
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: SettingsPage,
  }),
]);

/** `history` is for tests; the app uses the address bar. */
export function createCollectorApp(history?: RouterHistory) {
  const router = createRouter({ routeTree, history });
  const client = new QueryClient();
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
}
