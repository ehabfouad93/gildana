export type Suggestion = { title: string; detail: string; href: string };

/** Pulls the ```todo block (suggested to-dos) out of an answer. Only links inside the app are kept. Pure, unit-tested. */
export function splitTodos(text: string): { text: string; suggestions: Suggestion[] } {
  const m = text.match(/```todo\s*([\s\S]*?)```/);
  if (!m) return { text, suggestions: [] };
  let suggestions: Suggestion[] = [];
  try {
    suggestions = (JSON.parse(m[1]) as Suggestion[]).filter((x) => x && typeof x.title === "string").slice(0, 5)
      .map((x) => ({ title: String(x.title).slice(0, 160), detail: String(x.detail ?? "").slice(0, 600), href: typeof x.href === "string" && x.href.startsWith("/") && !x.href.startsWith("//") ? x.href.slice(0, 300) : "" }));
  } catch { /* not JSON: leave the text as is */ }
  return { text: text.replace(m[0], "").trim(), suggestions };
}

