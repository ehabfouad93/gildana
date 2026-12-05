import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { parseSegment, segmentParam, withPart, parseAction, actionParam, actionLabel } = await import("@/lib/web");

describe("traffic segments in URLs", () => {
  it("round-trips several conditions, including values with ':' '~' and spaces", () => {
    const seg = [{ dim: "channel" as const, value: "Paid social" }, { dim: "campaign" as const, value: "Porto: Sokhna ~ Leads" }];
    const q = segmentParam(seg)!;
    expect(parseSegment(q)).toEqual(seg);
    expect(parseSegment(new URLSearchParams({ seg: q }).get("seg")!)).toEqual(seg);
  });
  it("ignores unknown dimensions, duplicates and junk", () => {
    expect(parseSegment("nope:x~channel:Direct~channel:Other~:x~bad")).toEqual([{ dim: "channel", value: "Direct" }]);
    expect(parseSegment(undefined)).toEqual([]);
    expect(segmentParam([])).toBeUndefined();
  });
  it("adding a condition replaces the same dimension", () => {
    expect(withPart([{ dim: "channel", value: "Direct" }], "channel", "Paid search")).toEqual([{ dim: "channel", value: "Paid search" }]);
    expect(withPart([{ dim: "channel", value: "Paid social" }], "source", "instagram")).toHaveLength(2);
  });
});

describe("'did something' filters", () => {
  it("pages and events round-trip", () => {
    for (const a of [{ path: "/pricing" }, { type: "form_submit" }, { type: "click", name: "Book | visit" }, { type: "custom", name: "" }]) expect(parseAction(actionParam(a))).toEqual(a);
    expect(parseAction("weird")).toBeNull();
    expect(actionLabel({ type: "form_submit", name: "lead" })).toBe("form submit “lead”");
  });
});
