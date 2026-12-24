import { describe, expect, it } from "vitest";
import { withEntry } from "./entries";

const list = [{ name: "a" }, { name: "b" }];

describe("withEntry", () => {
  it("adds, replaces and removes", () => {
    expect(withEntry(list, null, { name: "c" })).toEqual([
      ...list,
      { name: "c" },
    ]);
    expect(withEntry(list, { name: "a" }, { name: "x" })).toEqual([
      { name: "x" },
      { name: "b" },
    ]);
    expect(withEntry(list, { name: "a" }, null)).toEqual([{ name: "b" }]);
  });

  it("refuses an entry that is gone", () => {
    expect(withEntry(list, { name: "z" }, { name: "x" })).toBeNull();
    expect(withEntry(list, { name: "z" }, null)).toBeNull();
  });
});
