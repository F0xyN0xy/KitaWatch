import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

const buildId = new Date().toISOString();

const deploymentVersionPlugin: Plugin = {
  name: 'kitawatch-deployment-version',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ buildId }),
    });
  },
};

export default defineConfig({
  define: {
    __KITAWATCH_BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [react(), tailwindcss(), deploymentVersionPlugin],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // Tauri dev expects a fixed port
  server: {
    host: true,
    allowedHosts: ['kitawatch.free.nf'],
    port: 1420,
    strictPort: true,
  },
  build: {
    target: 'es2021',
  },
});
