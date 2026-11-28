import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

/**
 * The background worker runs outside Next.js, where importing a web-only
 * module ("server-only", next/headers, the session) throws at start-up and
 * stops every sync. These are the modules the worker loads for the daily
 * audit and rules; importing them here fails the same way if one of them
 * starts depending on web-only code.
 */
describe("modules the worker imports", () => {
  it("load outside the web app", async () => {
    const run = await import("@/lib/optimise-run");
    const proposals = await import("@/lib/proposals");
    expect(typeof run.runAudit).toBe("function");
    expect(typeof run.runRules).toBe("function");
    expect(typeof proposals.propose).toBe("function");
    expect(typeof (await import("@/lib/lead-sync")).deliverLeads).toBe("function");
    expect(typeof (await import("@/modules/customers/service")).resolveLeads).toBe("function");
    expect(typeof (await import("@/lib/demo-traffic")).generateDemoTraffic).toBe("function");
    expect(typeof (await import("@/modules/audiences/evaluate")).evaluateDue).toBe("function");
    expect(typeof (await import("@/modules/activation/sync")).syncDue).toBe("function");
    expect(typeof (await import("@/modules/conversions/send")).sendConversions).toBe("function");
    expect(typeof (await import("@/modules/predict/run")).predictDue).toBe("function");
    expect(typeof (await import("@/modules/journeys/journeys")).trackAllJourneys).toBe("function");
    expect(typeof (await import("@/modules/crm/ingest")).ingestCrm).toBe("function");
    expect(typeof (await import("@/modules/revenue/build")).rebuildAttribution).toBe("function");
    expect(typeof (await import("@/modules/revenue/experiments")).experimentResult).toBe("function");
    expect(typeof (await import("@/modules/ml/train")).trainWorkspace).toBe("function");
    expect(typeof (await import("@/modules/ml/score")).scoreWorkspace).toBe("function");
    expect(typeof (await import("@/modules/personalise/plan")).planWorkspace).toBe("function");
    expect(typeof (await import("@/lib/queue")).startQueueWorkers).toBe("function");
    expect(typeof (await import("@/lib/governance")).applyRetention).toBe("function");
    expect(typeof (await import("@/lib/events/store")).writeEvents).toBe("function");
    expect(typeof (await import("@/lib/telemetry")).startTelemetry).toBe("function");
    expect(typeof (await import("@/modules/dsp/write")).dspChange).toBe("function");
  });
});
