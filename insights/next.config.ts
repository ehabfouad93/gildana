import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Server-only libraries loaded from node_modules (not bundled): BullMQ has optional clients the bundler can't resolve.
  serverExternalPackages: ["@prisma/client", "bcryptjs", "playwright-core", "bullmq", "ioredis", "@clickhouse/client", "@opentelemetry/sdk-node", "@prisma/instrumentation"],
  // The bundled demo landing page (public/demo-site) is reachable at /demo-site.
  rewrites: async () => [{ source: "/demo-site", destination: "/demo-site/index.html" }],
};

export default config;
