// Plain-JavaScript copy of apps/web/next.config.ts used by the web container (next start loads it without TypeScript).
// Keep the two files aligned; apps/web/tests/next-config.test.cjs checks that they are.
export const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)' },
];

export default {
  reactStrictMode: true,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The offline service worker is always fetched fresh so a new version takes over at once.
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      { source: '/api/v1/:path*', destination: `${process.env.API_INTERNAL_URL || 'http://api:4100'}/api/v1/:path*` },
    ];
  },
};
