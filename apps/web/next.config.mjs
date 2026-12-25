const api = process.env.API_URL ?? "http://localhost:4000";

/** @type {import('next').NextConfig} */
export default {
  output: process.env.BUILD_STANDALONE ? "standalone" : undefined, // small container image
  compress: false, // keeps server-sent events unbuffered; put compression in the reverse proxy
  poweredByHeader: false,
  devIndicators: false,
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
  async redirects() {
    return [{ source: "/", destination: "/missions", permanent: false }];
  },
  async headers() {
    return [{
      source: "/((?!api/).*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        // Next.js needs inline bootstrap scripts; everything else is limited to this origin.
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" },
      ],
    }];
  },
};
