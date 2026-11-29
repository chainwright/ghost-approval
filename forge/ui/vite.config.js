// Forge Custom UI is served from a sub-path inside an iframe: every asset URL must be relative (base './').
// No external network at runtime: fonts are bundled from public/fonts, nothing is loaded from a CDN.
import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
});
