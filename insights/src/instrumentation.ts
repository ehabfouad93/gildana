/** Next.js start-up hook: OpenTelemetry for the web process (no-op without OTEL_EXPORTER_OTLP_ENDPOINT). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./lib/telemetry")).startTelemetry("insights-web");
}
