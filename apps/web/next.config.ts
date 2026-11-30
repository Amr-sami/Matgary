import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres"],
  // Dev only: hosts that may load the dev server's scripts. Without an entry a
  // page opened from that host renders but never hydrates (dead buttons) —
  // e.g. a phone on the LAN, or the Cloudflare tunnel used to test pay links.
  allowedDevOrigins: [
    "192.168.1.42",
    "192.168.1.61",
    "192.168.1.4",
    "192.168.1.26",
    "127.0.0.1",
    "localhost",
    "*.trycloudflare.com",
  ],
  // Standalone output bundles only the runtime files we need into
  // .next/standalone, which the production Dockerfile copies. Cuts the image
  // from ~1.2GB to ~280MB and starts in <1s.
  output: "standalone",
  // H07 — don't advertise the framework in response headers.
  poweredByHeader: false,
};

export default nextConfig;
