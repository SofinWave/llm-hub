import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/api/schema";
import { config } from "@/routes/accounts/fixtures";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type ConfigPayload = components["schemas"]["ConfigPayload"];

describe("App shell", () => {
  it("groups navigation by what the pages are about", async () => {
    renderApp("/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    });
    const nav = await screen.findByRole("navigation", { name: "Main" });
    const links = (name: string) =>
      within(within(nav).getByRole("group", { name }))
        .getAllByRole("link")
        .map((a) => a.textContent);
    expect(links("Overview")).toEqual([
      "Status",
      "Requests",
      "Usage",
      "Local usage",
    ]);
    expect(links("Providers")).toEqual([
      "Credentials",
      "Balances & limits",
      "Quota",
    ]);
    expect(links("Routing")).toEqual(["Models", "Proxy"]);
    expect(links("Integrations")).toEqual([
      "Connect a tool",
      "Extension",
      "MCP",
    ]);
    expect(within(nav).getByRole("link", { name: "Proxy" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("is branded llm-hub", async () => {
    renderApp("/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    });
    expect(
      await screen.findByRole("link", { name: "llm-hub home" }),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("cli-router");
  });

  it("collapses and expands the sidebar from the edge arrow", async () => {
    const user = userEvent.setup();
    renderApp("/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    });
    const collapse = await screen.findByRole("button", {
      name: "Collapse sidebar",
    });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await user.click(collapse);
    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
      "data-collapsible",
      "icon",
    );
    await user.click(expand);
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeInTheDocument();
  });

  it("stays collapsed after a reload", async () => {
    const user = userEvent.setup();
    const routes = {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    };
    const { unmount } = renderApp("/admin/proxy", routes);
    await user.click(
      await screen.findByRole("button", { name: "Collapse sidebar" }),
    );
    unmount();
    renderApp("/admin/proxy", routes);
    expect(
      await screen.findByRole("button", { name: "Expand sidebar" }),
    ).toBeInTheDocument();
  });

  it("has no Routing link", async () => {
    renderApp("/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    });
    await screen.findByLabelText("Port");
    expect(screen.queryByRole("link", { name: "Routing" })).toBeNull();
  });

  it("shows the save bar only when a section has unsaved changes", async () => {
    const user = userEvent.setup();
    renderApp("/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(config),
      "GET /api/admin/status": () => json({}),
    });
    const port = await screen.findByLabelText("Port");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    await user.type(port, "1");
    expect(
      screen.getByRole("region", { name: "Unsaved changes" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("moves the navigation into a drawer on a narrow window", async () => {
    const wide = window.innerWidth;
    const listeners = new Set<(e: { matches: boolean }) => void>();
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: false,
      media,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) =>
        listeners.add(fn),
      removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) =>
        listeners.delete(fn),
    }));
    const user = userEvent.setup();
    renderApp("/admin/settings", {});
    try {
      expect(
        await screen.findByRole("navigation", { name: "Main" }),
      ).toBeInTheDocument();
      act(() => {
        window.innerWidth = 500;
        for (const notify of listeners) notify({ matches: false });
      });
      expect(
        screen.queryByRole("navigation", { name: "Main" }),
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Toggle sidebar" }));
      expect(
        within(await screen.findByRole("dialog")).getByRole("link", {
          name: "Usage",
        }),
      ).toBeInTheDocument();
    } finally {
      window.innerWidth = wide;
    }
  });
});
