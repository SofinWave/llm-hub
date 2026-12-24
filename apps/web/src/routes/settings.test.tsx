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
function setup(routes: FakeRoutes = {}, page = "account") {
  const view = renderApp(`/admin/settings/${page}`, {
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
    expect(await screen.findByText("Profile")).toBeInTheDocument();
    expect(screen.getAllByText("viewer")).not.toHaveLength(0);
    expect(screen.getByText("usage.read")).toBeInTheDocument();
  });

  it("applies and remembers the theme", async () => {
    const { user } = setup({}, "appearance");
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
    expect(router.state.location.pathname).toBe("/settings/account");
  });

  it.each([
    [
      429,
      { error: { type: "rate_limited" } },
      "Too many attempts, try again later",
    ],
    [500, { error: "database is locked" }, "database is locked"],
  ])(
    "explains a %i answer and keeps what was typed",
    async (status, body, text) => {
      const { user } = setup({
        "PUT /auth/password": () => json(body, { status }),
      });
      await fillPasswords(user, "old password", "new password");
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(screen.getByLabelText("New password")).toHaveValue("new password");
    },
  );

  it("says None for a user without permissions", async () => {
    setup({ "GET /auth/me": () => json({ ...viewer, permissions: [] }) });
    expect(await screen.findByText("None")).toBeInTheDocument();
  });

  it("keeps the theme when the chosen one is pressed again", async () => {
    const { user } = setup({}, "appearance");
    const dark = await screen.findByRole("radio", { name: "Dark" });
    await user.click(dark);
    await user.click(dark);
    expect(dark).toBeChecked();
    expect(localStorage.getItem("llm-hub-theme")).toBe("dark");
  });
});
