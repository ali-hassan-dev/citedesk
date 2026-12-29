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
];

/** The dashboard must never load inside another site's frame, or a page could trick people into clicking in it. */
const neverInAFrame = { key: "X-Frame-Options", value: "DENY" };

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
    return [
      { source: "/:path*", headers: securityHeaders },
      // Everything but the chat window, which shops show in a frame. It shows
      // nothing until the shop's page hands it a pass (see lib/widget/pass.ts).
      { source: "/((?!widget$).*)", headers: [neverInAFrame] },
      // Shops can't update the script themselves, so browsers may keep it for
      // an hour at most.
      { source: "/widget.js", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] },
    ];
  },
};

export default nextConfig;
