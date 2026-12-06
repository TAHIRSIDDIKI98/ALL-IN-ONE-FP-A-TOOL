import { cpus } from 'node:os';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const VITEST_MAX_FORKS = Math.min(4, Math.max(2, cpus().length));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/') ||
            id.includes('commonjsHelpers')
          ) {
            return 'react-vendor';
          }
          if (id.includes('ag-grid')) return 'ag-grid';
          if (id.includes('exceljs') || id.includes('pdfmake')) return 'exports';
          if (id.includes('firebase')) return 'firebase';
          return undefined;
        },
      },
    },
  },
  test: {
    testTimeout: 30000,
    hookTimeout: 30000,
    poolOptions: {
      vmThreads: {
        maxThreads: Math.max(2, VITEST_MAX_FORKS - 1),
        minThreads: Math.max(2, VITEST_MAX_FORKS - 1),
      },
      forks: {
        maxForks: 1,
        minForks: 1,
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'core/**/*.test.ts',
            'shared/**/*.test.ts',
            'server/auth/**/*.test.ts',
            'server/db/**/*.test.ts',
            'db/**/*.test.ts',
            'fixtures/**/*.test.ts',
            'scripts/**/*.test.ts',
            'src/**/*.test.ts',
            'src/**/*.test.tsx',
          ],
          exclude: ['node_modules/**', 'dist/**', 'e2e/**'],
          environment: 'node',
          pool: 'vmThreads',
        },
      },
      {
        extends: true,
        test: {
          name: 'server-http',
          include: ['server/**/*.test.ts'],
          exclude: ['node_modules/**', 'dist/**', 'e2e/**', 'server/auth/**/*.test.ts', 'server/db/**/*.test.ts'],
          environment: 'node',
          pool: 'forks',
        },
      },
    ],
  },
});
