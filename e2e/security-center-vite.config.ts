import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/security-fixture/',
  resolve: { alias: [{find:'../utils/superAdminData',replacement:path.resolve(process.cwd(),'e2e/security-center-mock.ts')}] },
  build: {
    outDir: 'dist/security-fixture',
    emptyOutDir: false,
    rollupOptions: { input: path.resolve(process.cwd(),'e2e/security-center.html') },
  },
});
