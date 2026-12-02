import { defineConfig } from 'vite';
import { effectweb } from '@effectweb/compiler/vite';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
  plugins: [effectweb(), tailwindcss()],
  base: './',
  resolve: {
    dedupe: ['effect', 'effectweb', '@effectweb/base-ui', '@effectweb/lucide'],
  },
  optimizeDeps: {
    exclude: ['effectweb', '@derpycrabs/ui'],
  },
  // Stylus dispatches AST visitors using constructor.name.
  worker: { format: 'iife', rollupOptions: { output: { codeSplitting: false, keepNames: true } } },
  build: { target: 'es2023', sourcemap: true, rollupOptions: { input: { index: 'index.html', collections: 'src/collections.ts', 'settings-layout': 'src/settings-layout.tsx' }, output: { entryFileNames: 'assets/[name].js' } } },
});
