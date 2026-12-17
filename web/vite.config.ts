import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

// Built assets land in web/dist and are served by `orch ui` (src/server/http.ts).
// `npm run web:dev` runs this dev server and proxies /api to a running `orch ui`.
export default defineConfig({
  root,
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rolldownOptions: {
      // "use no memo" is only a hint to the React Compiler, so bundling may drop it safely.
      onLog(level, log, defaultHandler) {
        if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.id?.includes('react-compiler-runtime')) {
          return;
        }
        defaultHandler(level, log);
      },
      // Vendor code alone exceeds the 500 kB chunk warning, so React and the rest split off.
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 3,
            },
            // React Flow and what only it uses, loaded with the lazy ticket map (FlowGraph.tsx).
            // Below react, so React stays in its own chunk instead of following React Flow here.
            {
              name: 'flow',
              test: /[\\/]node_modules[\\/](@xyflow|d3-[^\\/]+|zustand|classcat|react-compiler-runtime)[\\/]/,
              priority: 2,
            },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:4777' },
  },
});
