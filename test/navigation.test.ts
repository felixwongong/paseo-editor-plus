import { describe, expect, it } from "vitest";
import { normalizeLocations, previewLine } from "../client/navigation";

describe("navigation locations", () => {
  it("reads Location arrays, single Locations, and LocationLinks, sorted and deduplicated", () => {
    expect(
      normalizeLocations([
        {
          uri: "file:///b.cs",
          range: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } },
        },
        {
          targetUri: "file:///a.cs",
          targetSelectionRange: {
            start: { line: 1, character: 2 },
            end: { line: 1, character: 5 },
          },
          targetRange: { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } },
        },
        {
          uri: "file:///b.cs",
          range: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } },
        },
      ]),
    ).toEqual([
      { uri: "file:///a.cs", line: 1, character: 2 },
      { uri: "file:///b.cs", line: 3, character: 4 },
    ]);
    expect(
      normalizeLocations({
        uri: "file:///one.cs",
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
      }),
    ).toEqual([{ uri: "file:///one.cs", line: 0, character: 0 }]);
    expect(normalizeLocations(null)).toEqual([]);
    expect(normalizeLocations([{ uri: 1 }, { range: {} }])).toEqual([]);
  });

  it("trims preview lines and truncates long ones", () => {
    expect(previewLine("   var x = 1;  ")).toBe("var x = 1;");
    expect(previewLine("   ")).toBeNull();
    expect(previewLine(undefined)).toBeNull();
    expect(previewLine("x".repeat(300))).toHaveLength(200);
  });
});
