import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json } from "@/test/fakeFetch";
import texts from "./vi.json";

const sources = Object.entries(
  import.meta.glob<string>("../**/*.{ts,tsx}", {
    eager: true,
    query: "?raw",
    import: "default",
  }),
)
  .filter(([file]) => !file.includes(".test."))
  .map(([, source]) => source)
  .join("\n");

/** Loads modules again with a saved language, as a page reload would. */
async function reloadIn(saved: string | null, browser = "en-US") {
  if (saved) localStorage.setItem("llm-hub-language", saved);
  else localStorage.clear();
  vi.spyOn(navigator, "language", "get").mockReturnValue(browser);
  vi.resetModules();
  return import(".");
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("i18n", () => {
  it("keeps every placeholder in the Vietnamese text", () => {
    const names = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const [en, viText] of Object.entries(texts)) {
      expect(names(viText), en).toEqual(names(en));
    }
  });

  it("has no translations the app no longer uses", () => {
    const unused = Object.keys(texts).filter(
      (key) => !sources.includes(JSON.stringify(key)),
    );
    expect(unused).toEqual([]);
  });

  it("uses the saved language, then the browser's, then English", async () => {
    expect((await reloadIn(null)).t("Save")).toBe("Save");
    expect((await reloadIn(null, "vi-VN")).t("Save")).toBe("Lưu");
    expect((await reloadIn("en", "vi-VN")).t("Save")).toBe("Save");
    expect((await reloadIn(null, "fr-FR")).t("Save")).toBe("Save");
  });

  it("fills in placeholders", async () => {
    const { t } = await reloadIn("vi");
    expect(
      t("Showing {from}-{to} of {total}", { from: 1, to: 5, total: 9 }),
    ).toBe("Hiện 1-5 trên tổng 9");
  });

  it("shows the English text when a translation is missing", async () => {
    const { t } = await reloadIn("vi");
    expect(t("Not translated" as "Save")).toBe("Not translated");
  });

  it("shows the app in Vietnamese and offers English", async () => {
    await reloadIn("vi");
    const { renderApp } = await import("@/test/renderApp");
    renderApp("/ui/keys", {
      "GET /admin/keys": () => json([]),
      "GET /admin/roles": () => json([]),
    });
    expect(
      await screen.findByRole("link", { name: "Cài đặt" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "English" })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute("lang", "vi");
    expect(await screen.findByText("Chưa có key nào")).toBeInTheDocument();
  });
});
