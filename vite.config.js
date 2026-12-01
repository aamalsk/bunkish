import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  server: {
    host: '0.0.0.0',
    port: 8000,
    strictPort: true,
  },
});
