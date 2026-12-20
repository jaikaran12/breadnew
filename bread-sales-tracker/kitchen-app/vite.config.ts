import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// Served by the server at /kitchen/. The Android kitchen app is a thin wrapper that opens that page.
export default defineConfig({
  base: './',
  plugins: [react()],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(process.env.APP_VERSION || pkg.version),
  },
  build: {
    // Kitchen phones may be old; keep the output conservative.
    target: ['es2019', 'chrome70'],
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    proxy: { '/api': 'http://localhost:8080' },
  },
});
