import { defineConfig, type Plugin } from 'vite';

/** Only our own origin. The browser itself blocks anything else. */
export const csp = (dev: boolean) =>
  [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    // Mediabunny merges transparency in a worker made from a blob. This policy covers it, too.
    "worker-src 'self' blob:",
    // three.js reads the textures inside an avatar as blobs.
    `connect-src 'self' blob:${dev ? ' ws://localhost:*' : ''}`,
    "img-src 'self'",
    "font-src 'self'",
    `style-src 'self'${dev ? " 'unsafe-inline'" : ''}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

/** Any static host serves the page with the policy, even without header support. */
const cspMeta: Plugin = {
  name: 'avaturm-csp-meta',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: csp(false) },
      injectTo: 'head-prepend',
    },
  ],
};

export default defineConfig({
  base: './',
  plugins: [cspMeta],
  worker: { format: 'es' },
  // three.js alone is bigger than the 500 kB that Vite warns of.
  build: { target: 'es2023', assetsInlineLimit: 0, chunkSizeWarningLimit: 700 },
  // The meta tag does not reach workers; the header does.
  server: { headers: { 'Content-Security-Policy': csp(true) } },
  preview: { headers: { 'Content-Security-Policy': csp(false) } },
  test: { include: ['tests/unit/**/*.test.ts'] },
} as Parameters<typeof defineConfig>[0]);
