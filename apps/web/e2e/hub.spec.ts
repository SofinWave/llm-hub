import { expect, type Page, test } from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run mise run test:e2e`);
  return value;
}

async function signIn(page: Page, password: string, username = "root") {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const menu = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name, exact: true })
    .click();

test("a wrong password stays on the login page", async ({ page }) => {
  await page.goto("keys");
  await signIn(page, "wrong");
  await expect(page.getByText("Wrong username or password")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("from an empty hub to a served, logged and revoked key", async ({
  page,
  request,
}) => {
  const ask = (key: string, model: string) =>
    request.post(`${env("PROXY_URL")}/v1/chat/completions`, {
      headers: { authorization: `Bearer ${key}` },
      data: { model, messages: [{ role: "user", content: "ping" }] },
    });

  // Signing in returns to the page first asked for.
  await page.goto("admin/credentials");
  await signIn(page, env("E2E_PASSWORD"));
  await expect(page).toHaveURL(/\/app\/admin\/credentials/);

  await page.getByRole("button", { name: "Add credential" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill("mock");
  await form.getByLabel("Kind", { exact: true }).click();
  await page.getByPlaceholder("Search providers…").fill("custom");
  await page.getByRole("option", { name: /custom/i }).click();
  await form.getByLabel("Auth type", { exact: true }).click();
  await page.getByRole("option", { name: "Bearer token" }).click();
  await form.getByLabel("Token", { exact: true }).fill("upstream-secret");
  await form
    .getByLabel("OpenAI base URL", { exact: true })
    .fill(env("E2E_UPSTREAM_URL"));
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("row", { name: /mock/ })).toBeVisible();

  await menu(page, "Models");
  await page.getByRole("button", { name: "Add model" }).first().click();
  const model = page.getByRole("dialog");
  await model
    .getByRole("button", { name: /Give a model your own name/ })
    .click();
  await model.getByLabel("Model name", { exact: true }).fill("smart");
  await model
    .getByLabel("Model at the provider", { exact: true })
    .fill("e2e-upstream");
  await model.getByRole("button", { name: "Save" }).click();
  await expect(model).toBeHidden();
  await page.reload();
  await expect(page.getByRole("row", { name: /smart/ })).toBeVisible();
  await page.getByLabel("Where does a model name go?").fill("smart");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("status")).toContainText("mock (e2e-upstream)");

  await page.getByRole("radio", { name: "Personal", exact: true }).click();
  await menu(page, "Keys");
  await page.getByRole("button", { name: "Create key" }).click();
  const create = page.getByRole("dialog");
  await create.getByLabel("Name", { exact: true }).fill("app");
  await create
    .getByLabel("Allow only some models", { exact: true })
    .fill("smart");
  await create.getByRole("button", { name: "Add model" }).click();
  await create.getByRole("button", { name: "Create", exact: true }).click();
  const key =
    (await page.getByRole("dialog").locator("code").textContent()) ?? "";
  await page.getByRole("button", { name: "Done" }).click();

  const served = await ask(key, "smart");
  expect(served.status()).toBe(200);
  expect((await served.json()).choices[0].message.content).toBe("pong");
  expect((await ask(key, "other")).status()).toBe(403);

  await menu(page, "Requests");
  const row = page.getByRole("row", { name: /smart/ });
  // The hub logs in the background and the page loads the list only once.
  await expect(async () => {
    await page.reload();
    await expect(row).toContainText("completed", { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(row).toContainText("mock");

  await menu(page, "Keys");
  await page.getByRole("button", { name: "Revoke app" }).click();
  await page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog"))
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(page.getByRole("row", { name: /app/ })).toContainText("Revoked");
  expect((await ask(key, "smart")).status()).toBe(401);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Password")).toBeVisible();
  await page.goto("keys");
  // The session check retries its 401 for about seven seconds first.
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
});

test("someone with the user role sees only their own side", async ({
  page,
}) => {
  // An address from before the two areas.
  await page.goto("settings/users");
  await signIn(page, env("E2E_PASSWORD"));
  await expect(page).toHaveURL(/\/app\/admin\/users/);
  await page.getByRole("button", { name: "Add user" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Username", { exact: true }).fill("bob");
  await form.getByLabel("Password", { exact: true }).fill("bobs password");
  await expect(
    form.getByRole("checkbox", { name: "user", exact: true }),
  ).toBeChecked();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Sign out" }).click();

  await signIn(page, "bobs password", "bob");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Admin" })).toHaveCount(0);
  await page.getByRole("link", { name: "1. Create a key" }).click();
  await page.getByRole("button", { name: "Create key" }).click();
  const create = page.getByRole("dialog");
  await create.getByLabel("Name", { exact: true }).fill("laptop");
  await create.getByRole("checkbox", { name: "llm.invoke:*" }).click();
  await create.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("row", { name: /laptop/ })).toBeVisible();

  await page.goto("admin/users");
  await expect(page.getByText("You may not open this page")).toBeVisible();
});
