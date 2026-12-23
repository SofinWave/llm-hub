import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

type MeResponse = components["schemas"]["MeResponse"];

function renderAs(permissions: string[]) {
  renderApp("/admin/status", {
    "GET /auth/me": () =>
      json<MeResponse>({ id: 2, username: "viewer", permissions }),
    "GET /api/admin/status": () => json({}),
    "GET /api/admin/usage/summary": () =>
      json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
    "GET /api/admin/requests/recent": () => json({ items: [], total_count: 0 }),
  });
}

describe("Sidebar", () => {
  it("hides Keys and Users & Roles without the permissions", async () => {
    renderAs(["usage.read"]);
    expect(await screen.findByText("viewer")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Keys" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Users & Roles" })).toBeNull();
  });

  it("shows Keys and Users & Roles with the permissions", async () => {
    renderAs(adminMe.permissions);
    expect(
      await screen.findByRole("link", { name: "Keys" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Users & Roles" }),
    ).toBeInTheDocument();
  });
  it("shows only the pages a usage.read user can open", async () => {
    renderAs(["usage.read"]);
    expect(await screen.findByText("viewer")).toBeInTheDocument();
    for (const name of [
      "Status",
      "Usage",
      "Local usage",
      "Requests",
      "Settings",
    ]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    for (const name of ["Account", "Credentials", "Models", "Quota", "Proxy"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
  });

  it("shows Configure with credentials.read and Account with usage.read_all", async () => {
    renderAs(["credentials.read", "usage.read_all"]);
    expect(
      await screen.findByRole("link", { name: "Credentials" }),
    ).toBeInTheDocument();
    for (const name of ["Models", "Quota", "Proxy", "Account"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: "Usage" })).toBeNull();
  });
});
