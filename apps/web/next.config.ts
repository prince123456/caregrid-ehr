import type { NextConfig } from "next";

// Static export served by the API container (same origin: no CORS, cookies or tokens across sites).
const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
  // In development, proxy API and realtime calls to the local API.
  ...(process.env.NODE_ENV === "development"
    ? {
        async rewrites() {
          return [{ source: "/api/:path*", destination: "http://localhost:3000/api/:path*" }];
        },
      }
    : {}),
};
export default config;
