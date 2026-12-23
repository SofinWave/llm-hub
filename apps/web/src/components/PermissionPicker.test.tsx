import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { CheckList, PermissionPicker } from "./PermissionPicker";

function Picker({ initial }: { initial: string[] }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <PermissionPicker
        options={["usage.read"]}
        value={value}
        onChange={setValue}
      />
      <output>{value.join(" ")}</output>
    </>
  );
}

const chosen = () => screen.getByRole("status").textContent;

describe("PermissionPicker", () => {
  it("adds a model glob once and clears the field", async () => {
    const user = userEvent.setup();
    render(<Picker initial={[]} />);
    const glob = screen.getByLabelText("Model glob");
    expect(screen.getByRole("button", { name: "Add model" })).toBeDisabled();
    await user.type(glob, "  {Enter}");
    expect(chosen()).toBe("");

    await user.type(glob, "glm-* {Enter}");
    expect(chosen()).toBe("llm.invoke:glm-*");
    expect(glob).toHaveValue("");

    await user.type(glob, "glm-*");
    await user.click(screen.getByRole("button", { name: "Add model" }));
    expect(chosen()).toBe("llm.invoke:glm-*");
  });

  it("removes only the chosen glob", async () => {
    const user = userEvent.setup();
    render(<Picker initial={["usage.read", "llm.invoke:a", "llm.invoke:b"]} />);
    await user.click(
      screen.getByRole("button", { name: "Remove llm.invoke:a" }),
    );
    expect(chosen()).toBe("usage.read llm.invoke:b");
  });

  it("says when there is nothing to choose from", () => {
    render(
      <CheckList legend="Roles" options={[]} value={[]} onChange={() => {}} />,
    );
    expect(screen.getByRole("group", { name: "Roles" })).toHaveTextContent(
      "None available",
    );
  });
});
