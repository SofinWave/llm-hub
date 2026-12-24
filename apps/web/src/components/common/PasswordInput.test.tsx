import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PasswordInput } from "./PasswordInput";

it("shows and hides what was typed without submitting the form", async () => {
  const user = userEvent.setup();
  const submit = vi.fn((e: React.FormEvent) => e.preventDefault());
  render(
    <form onSubmit={submit}>
      <label htmlFor="p">Password</label>
      <PasswordInput id="p" />
    </form>,
  );
  const input = screen.getByLabelText("Password");
  await user.type(input, "hunter2");
  expect(input).toHaveAttribute("type", "password");

  await user.click(screen.getByRole("button", { name: "Show typed value" }));
  expect(input).toHaveAttribute("type", "text");
  expect(input).toHaveValue("hunter2");

  await user.click(screen.getByRole("button", { name: "Hide typed value" }));
  expect(input).toHaveAttribute("type", "password");
  expect(submit).not.toHaveBeenCalled();
});
