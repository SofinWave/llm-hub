import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { setTheme } from "@/lib/theme";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
const viewer: Schemas["MeResponse"] = {
  id: 2,
  username: "viewer",
  permissions: ["usage.read"],
};

/** Signed in without `credentials.read`: the page is for everyone. */
function setup(routes: FakeRoutes = {}) {
  const view = renderApp("/admin/settings", {
    "GET /auth/me": () => json(viewer),
    ...routes,
  });
  return { user: userEvent.setup(), ...view };
}

async function fillPasswords(
  user: ReturnType<typeof userEvent.setup>,
  current: string,
  next: string,
  repeat = next,
) {
  await user.type(await screen.findByLabelText("Current password"), current);
  await user.type(screen.getByLabelText("New password"), next);
  await user.type(screen.getByLabelText("Repeat new password"), repeat);
  await user.click(screen.getByRole("button", { name: "Change password" }));
}

afterEach(() => {
  setTheme("system");
  localStorage.clear();
});

describe("Settings screen", () => {
  it("shows the signed-in user's name and permissions", async () => {
    setup();
    expect(await screen.findByText("My account")).toBeInTheDocument();
    expect(screen.getAllByText("viewer")).not.toHaveLength(0);
    expect(screen.getByText("usage.read")).toBeInTheDocument();
  });

  it("applies and remembers the theme", async () => {
    const { user } = setup();
    const themes = within(
      await screen.findByRole("radiogroup", { name: "Theme" }),
    );
    expect(themes.getByRole("radio", { name: "System" })).toBeChecked();

    await user.click(themes.getByRole("radio", { name: "Dark" }));
    expect(themes.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(document.documentElement).toHaveClass("dark");
    expect(localStorage.getItem("llm-hub-theme")).toBe("dark");

    await user.click(themes.getByRole("radio", { name: "Light" }));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("changes the password and clears the form", async () => {
    const bodies: unknown[] = [];
    const { user } = setup({
      "PUT /auth/password": async (req) => {
        bodies.push(await req.json());
        return json<Schemas["LoginResponse"]>({ user: viewer, token: "t" });
      },
    });
    await fillPasswords(user, "old password", "new password");
    await waitFor(() =>
      expect(screen.getByLabelText("Current password")).toHaveValue(""),
    );
    expect(bodies).toEqual([
      { current_password: "old password", new_password: "new password" },
    ]);
  });

  it("checks the new password before sending", async () => {
    const { user } = setup();
    await fillPasswords(user, "old password", "short", "other");
    expect(screen.getByText("Use at least 8 characters")).toBeInTheDocument();
    expect(screen.getByText("The two passwords differ")).toBeInTheDocument();
  });

  it("says when the current password is wrong", async () => {
    const { user, router } = setup({
      "PUT /auth/password": () =>
        json<Schemas["ErrorEnvelope"]>(
          { error: { type: "permission_error", message: "wrong" } },
          { status: 403 },
        ),
    });
    await fillPasswords(user, "bad password", "new password");
    expect(
      await screen.findByText("The current password is wrong"),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings");
  });
});
