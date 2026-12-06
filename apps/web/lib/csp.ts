// H08 / SEC-27 — Content Security Policy. Per-request nonce so we don't have
// to ship 'unsafe-inline' for scripts. middleware.ts ENFORCES it (and copies
// it onto the request so Next.js nonces its own framework scripts);
// CSP_REPORT_ONLY=1 is the emergency rollback to Report-Only.
//
// Inventory behind each directive (checked against a production build):
//   - script-src: Next runtime + page chunks (nonce, 'strict-dynamic' admits
//     the chunks they load); the root-layout splash script (nonce);
//     'wasm-unsafe-eval' for the ZXing WebAssembly barcode decoder used by
//     the scanner polyfill (components/scanner) where BarcodeDetector is
//     missing (iOS Safari, Firefox). No eval() in production.
//   - connect-src: same-origin APIs + SSE; Sentry ingest; the ZXing .wasm
//     which barcode-detector/zxing-wasm fetch from fastly.jsdelivr.net.
//     Gemini/Groq/Green API/Meta are called server-side only.
//   - img-src https: / data: / blob: — receipt logos (data URIs), upload
//     previews (blob:), product images and avatars.
//   - font-src: fonts are self-hosted (app/fonts.css, public/fonts).
//   - worker-src: the offline service worker (/sw.js), same-origin.
//
// `style-src` keeps `'unsafe-inline'` for v1 because Tailwind 4 injects
// runtime inline styles without a nonce hook today. Tracked in task.md §4
// backlog "Strict CSP for styles".
//
// Host wildcards: CSP allows `*` only as the LEFT-MOST label (`*.example.com`,
// which matches any deeper subdomain too). `https://o*.ingest.sentry.io` was
// invalid, and browsers ignored it with a console warning on every page
// (audit web W3). Sentry's DSN hosts (`o<org>.ingest[.<region>].sentry.io`)
// are covered by `https://*.ingest.sentry.io` and by `https://*.sentry.io`.
export function buildCspHeader(nonce: string, isDev: boolean, reportUri?: string): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.sentry.io https://*.ingest.sentry.io https://fastly.jsdelivr.net",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ];
  // Optional violation reporting (CSP_REPORT_URI). Only an https URL without
  // CSP-breaking characters is accepted.
  if (reportUri && /^https:\/\/[^\s;,'"]+$/.test(reportUri)) directives.push(`report-uri ${reportUri}`);
  return directives.join("; ");
}
