import { describe, expect, it, vi } from "vitest";

const created: string[] = [];
vi.mock("@/lib/db", () => ({ db: { trackEvent: { createMany: async ({ data }: { data: { type: string }[] }) => { for (const d of data) created.push(d.type); } }, appSetting: { findUnique: async () => null } } }));
const refreshed: string[] = [];
vi.mock("@/modules/customers/service", () => ({ refreshCustomer: async (id: string) => { refreshed.push(id); } }));

describe("without ClickHouse or Redis the app works as before", () => {
  it("event store stays on Postgres and keeps every event there", async () => {
    delete process.env.CLICKHOUSE_URL;
    const store = await import("@/lib/events/store");
    expect(await store.mode()).toBe("postgres");
    await store.writeEvents([{ sessionId: "s", siteId: "x", path: "/", type: "click", ts: new Date() }, { sessionId: "s", siteId: "x", path: "/", type: "custom", name: "price_view", ts: new Date() }]);
    expect(created).toEqual(["click", "custom"]);
  });
  it("queued work runs right away", async () => {
    delete process.env.REDIS_URL;
    const q = await import("@/lib/queue");
    await q.enqueueRefresh("cust1");
    expect(refreshed).toEqual(["cust1"]);
    expect(await q.queueStats()).toBeNull();
  });
  it("ClickHouse rows carry every event field", async () => {
    const { chEvent } = await import("@/lib/events/store");
    const r = chEvent({ sessionId: "s1", siteId: "site", path: "/p", type: "click", ts: new Date("2026-11-28T10:00:00.123Z"), xPct: 12.5, yPx: 400, selector: "#a", props: { project: "x" } });
    expect(r).toMatchObject({ site_id: "site", session_id: "s1", type: "click", ts: "2026-11-28 10:00:00.123", x_pct: 12.5, y_px: 400, selector: "#a", props: '{"project":"x"}', name: "" });
  });
});
