import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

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

  it("offers a retry when the session check fails for another reason", async () => {
    const user = userEvent.setup();
    let up = false;
    const { router } = renderApp("/admin/settings/account", {
      "GET /auth/me": () =>
        up
          ? json(adminMe)
          : json({ error: "database is down" }, { status: 503 }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "database is down",
    );
    expect(router.history.location.pathname).toBe("/admin/settings/account");
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();

    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Profile")).toBeInTheDocument();
  });

  it.each([401, 403])(
    "does not repeat a session check answered with %i",
    async (status) => {
      let calls = 0;
      renderApp(
        "/admin/settings/account",
        {
          "GET /auth/me": () => {
            calls += 1;
            return json({ error: "refused" }, { status });
          },
        },
        {},
      );
      await screen.findByRole("button", {
        name: status === 401 ? "Sign in" : "Retry",
      });
      expect(calls).toBe(1);
    },
  );

  it("repeats a session check that failed on the server or the network", async () => {
    let calls = 0;
    renderApp(
      "/admin/settings/account",
      {
        "GET /auth/me": () => {
          calls += 1;
          if (calls === 1) return json({ error: "down" }, { status: 503 });
          if (calls === 2) throw new TypeError("Failed to fetch");
          return json(adminMe);
        },
      },
      { queries: { retryDelay: 1 } },
    );
    expect(await screen.findByText("Profile")).toBeInTheDocument();
    expect(calls).toBe(3);
  });

  it("stays signed in and says so when signing out fails", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/admin/settings/account", {
      "POST /auth/logout": () =>
        json({ error: "database is down" }, { status: 503 }),
    });
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByText("Not signed out")).toBeInTheDocument();
    expect(screen.getByText("database is down")).toBeInTheDocument();
    expect(router.history.location.pathname).toBe("/admin/settings/account");
    expect(screen.getByText("Profile")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });

  it("counts an already ended session as signed out", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/admin/settings/account", {
      "POST /auth/logout": unauthorized,
    });
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(
      await screen.findByRole("button", { name: "Sign in" }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toEqual({});
    expect(screen.queryByText("Not signed out")).not.toBeInTheDocument();
  });
});
