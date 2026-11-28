import { metrics, trace, SpanStatusCode, type Attributes } from "@opentelemetry/api";

/**
 * OpenTelemetry: traces (HTTP in, Prisma, platform API calls, queue jobs) and
 * metrics (beacons, queue jobs, syncs, events) sent over OTLP to the collector
 * when OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise every call here is a no-op.
 * Worker-safe.
 */

const meter = () => metrics.getMeter("gildana-insights");
const counters = new Map<string, ReturnType<ReturnType<typeof meter>["createCounter"]>>();
const histograms = new Map<string, ReturnType<ReturnType<typeof meter>["createHistogram"]>>();

export function counter(name: string, attrs: Attributes = {}, n = 1) {
  if (!counters.has(name)) counters.set(name, meter().createCounter(name));
  counters.get(name)!.add(n, attrs);
}
export function histogram(name: string, value: number, attrs: Attributes = {}, unit = "ms") {
  if (!histograms.has(name)) histograms.set(name, meter().createHistogram(name, { unit }));
  histograms.get(name)!.record(value, attrs);
}

/** Runs `fn` inside a span (and times it). */
export async function span<T>(name: string, attrs: Attributes, fn: () => Promise<T>): Promise<T> {
  return trace.getTracer("gildana-insights").startActiveSpan(name, { attributes: attrs }, async (s) => {
    const t = Date.now();
    try { return await fn(); }
    catch (e) { s.recordException(e as Error); s.setStatus({ code: SpanStatusCode.ERROR, message: (e as Error).message }); throw e; }
    finally { histogram(`${name.split(" ")[0]}_duration`, Date.now() - t, attrs); s.end(); }
  });
}

let started = false;
/** Starts the SDK in this process (web: src/instrumentation.ts, worker: src/worker/index.ts). */
export async function startTelemetry(serviceName: string) {
  if (started || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  started = true;
  const [{ NodeSDK }, { OTLPTraceExporter }, { OTLPMetricExporter }, { PeriodicExportingMetricReader }, { HttpInstrumentation }, { PrismaInstrumentation }, { resourceFromAttributes }] = await Promise.all([
    import("@opentelemetry/sdk-node"), import("@opentelemetry/exporter-trace-otlp-http"), import("@opentelemetry/exporter-metrics-otlp-http"),
    import("@opentelemetry/sdk-metrics"), import("@opentelemetry/instrumentation-http"), import("@prisma/instrumentation"), import("@opentelemetry/resources"),
  ]);
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ "service.name": serviceName, "deployment.environment": process.env.NODE_ENV ?? "development" }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: 15_000 })],
    instrumentations: [new HttpInstrumentation({ ignoreIncomingRequestHook: (r) => /\/_next\/|\.(js|css|png|svg|ico)$/.test(r.url ?? "") }), new PrismaInstrumentation()],
  });
  sdk.start();
  process.once("SIGTERM", () => { void sdk.shutdown(); });
  console.log(`[otel] ${serviceName} exporting to ${process.env.OTEL_EXPORTER_OTLP_ENDPOINT}`);
}
