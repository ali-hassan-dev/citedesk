import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// The whole repo shares one .env.local at the root (see .env.example), so
// load it here. Next.js only looks in apps/web by default. forceReload makes
// it read the root files even though Next.js already loaded apps/web.
loadEnvConfig(path.resolve(process.cwd(), "../.."), process.env.NODE_ENV !== "production", undefined, true);

const securityHeaders = [
  // Don't let browsers guess file types.
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Send only our origin, not full URLs, when people follow external links.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The dashboard must never load inside another site's frame.
  { key: "X-Frame-Options", value: "DENY" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
