import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProviderLogo } from "./ProviderLogo";

// A glob, not an import: the web Docker image type-checks without `crates/`.
const [catalog] = Object.values(
  import.meta.glob<{ slug: string }[]>(
    "../../../../crates/hub/src/provider_catalog.json",
    { eager: true, import: "default" },
  ),
);

const BUILTIN = [
  "anthropic",
  "zai",
  "deepseek",
  "openai",
  "codex",
  "minimax",
  "kimi",
  "opencode_go",
  "muse",
];
// No logo available for these; they show their first letter.
const WITHOUT_LOGO = ["custom", "nano-gpt", "nscale", "scaleway", "synthetic"];

function show(kind: string, label = kind) {
  return render(<ProviderLogo kind={kind} label={label} />).container;
}

describe("ProviderLogo", () => {
  it("shows a full-color logo as an image", () => {
    expect(show("gemini").querySelector("img")).toHaveAttribute("src");
  });

  it("shows a single-color logo as a shape in the text color", () => {
    expect(show("groq").querySelector("[data-logo=groq]")).toHaveClass(
      "bg-current",
    );
  });

  it("falls back to the first letter of the label", () => {
    expect(show("retired_kind", "retired")).toHaveTextContent("R");
  });

  it("has a logo for every provider except the known gaps", () => {
    const kinds = [...BUILTIN, ...catalog.map((e) => e.slug)];
    const missing = kinds.filter((kind) => show(kind).textContent !== "");
    expect(missing.sort()).toEqual(WITHOUT_LOGO);
  });
});
