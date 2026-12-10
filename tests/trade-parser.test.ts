import { describe, expect, it } from "vitest";
import { parseResourceMap } from "../src/features/trades/parser";

describe("trade parser helpers", () => {
  it("parses JSON resource maps", () => {
    expect(parseResourceMap('{"ore":2,"wood":1}')).toEqual({ ore: 2, wood: 1 });
  });

  it("parses simple resource:quantity maps", () => {
    expect(parseResourceMap("ore:2, wood:1")).toEqual({ ore: 2, wood: 1 });
  });

  it("rejects malformed or negative quantities", () => {
    expect(parseResourceMap("ore:-1")).toBeNull();
    expect(parseResourceMap("ore")).toBeNull();
  });
});
