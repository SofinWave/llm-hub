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
        options={["llm.invoke:*", "usage.read"]}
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
    const glob = screen.getByLabelText("Allow only some models");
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

  it("asks for models only while not every model is allowed", async () => {
    const user = userEvent.setup();
    render(<Picker initial={["llm.invoke:glm-*"]} />);
    const all = screen.getByRole("checkbox", { name: "llm.invoke:*" });
    await user.click(all);
    expect(screen.queryByLabelText("Allow only some models")).toBeNull();
    // Still granted, so still shown and removable.
    expect(
      screen.getByRole("button", { name: "Remove llm.invoke:glm-*" }),
    ).toBeInTheDocument();
    await user.click(all);
    expect(screen.getByLabelText("Allow only some models")).toBeVisible();
  });

  it("explains permissions and models in one panel on the side", async () => {
    const user = userEvent.setup();
    render(<Picker initial={[]} />);
    await user.click(screen.getByRole("button", { name: "Help: Permissions" }));
    expect(
      screen.getByRole("dialog", { name: "Permissions" }),
    ).toHaveTextContent("Call every model through /v1.");

    await user.click(
      screen.getByRole("button", { name: "Help: Allow only some models" }),
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByRole("dialog", { name: "Allow only some models" }),
    ).toHaveTextContent("Every model whose name starts with glm-.");

    await user.type(
      screen.getByRole("textbox", { name: "Allow only some models" }),
      "a{Enter}",
    );
    expect(chosen()).toBe("llm.invoke:a");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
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
