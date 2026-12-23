import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

const unauthorized = () =>
  json({ error: { type: "unauthorized" } }, { status: 401 });

describe("Auth gate", () => {
  it("sends a signed-out visitor to the login page", async () => {
    const { router } = renderApp("/admin/status", {
      "GET /auth/me": unauthorized,
    });
    expect(
      await screen.findByRole("button", { name: "Sign in" }),
    ).toBeInTheDocument();
    expect(router.history.location.pathname).toBe("/admin/login");
    expect(router.state.location.search).toEqual({ redirect: "/status" });
  });

  it("sends the user to the login page when a request answers 401", async () => {
    const { router } = renderApp("/admin/status", {
      "GET /api/admin/status": unauthorized,
      "GET /api/admin/usage/summary": unauthorized,
      "GET /api/admin/requests/recent": unauthorized,
    });
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/admin/login"),
    );
  });

  it("signs out from the sidebar", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const { router } = renderApp("/admin/status", {
      "GET /api/admin/status": () => json({}),
      "GET /api/admin/usage/summary": () =>
        json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
      "GET /api/admin/requests/recent": () =>
        json({ items: [], total_count: 0 }),
      "POST /auth/logout": () => {
        calls += 1;
        return new Response(null, { status: 204 });
      },
    });
    expect(await screen.findByText("admin")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/admin/login"),
    );
    expect(calls).toBe(1);
  });
});
