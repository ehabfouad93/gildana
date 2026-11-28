import { describe, expect, it } from "vitest";
import { splitTodos } from "@/lib/copilot-todos";

describe("copilot suggested to-dos", () => {
  it("are taken out of the answer and kept only with in-app links", () => {
    const r = splitTodos('Do this.\n```todo\n[{"title":"Call 12 hot leads","detail":"40% chance to buy","href":"/customers/next-actions?action=call_now"},{"title":"Bad","detail":"x","href":"https://evil.example"},{"title":"Proto","detail":"y","href":"//evil.example"}]\n```');
    expect(r.text).toBe("Do this.");
    expect(r.suggestions.map((s) => s.href)).toEqual(["/customers/next-actions?action=call_now", "", ""]);
  });
  it("leave answers without a block alone, and survive broken JSON", () => {
    expect(splitTodos("Plain answer")).toEqual({ text: "Plain answer", suggestions: [] });
    expect(splitTodos("x ```todo not json```").suggestions).toEqual([]);
  });
});
