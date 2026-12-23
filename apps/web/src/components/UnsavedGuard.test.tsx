import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";
import { UnsavedGuard } from "./UnsavedGuard";

function Page() {
  const [dirty, setDirty] = useState(false);
  return (
    <>
      <UnsavedGuard dirty={dirty} />
      <button type="button" onClick={() => setDirty((d) => !d)}>
        {dirty ? "Save" : "Edit"}
      </button>
    </>
  );
}

/** Whether the browser would ask before closing the tab. */
function closingAsks() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it("asks before the tab closes only with unsaved changes", async () => {
  const user = userEvent.setup();
  // The memory history of `renderApp` ignores tab closes.
  const history = createBrowserHistory();
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history,
  });
  render(<RouterProvider router={router as never} />);
  const edit = await screen.findByRole("button", { name: "Edit" });
  expect(closingAsks()).toBe(false);
  await user.click(edit);
  expect(closingAsks()).toBe(true);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(closingAsks()).toBe(false);
  history.destroy();
});
