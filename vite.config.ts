import { cpus } from 'node:os';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const VITEST_MAX_FORKS = Math.min(4, Math.max(2, cpus().length));

const HEAVY_TEST_PRIORITY: readonly string[] = [
  'server/server.test.ts',
  'server/db/client.test.ts',
  'scripts/schema-parity.test.ts',
  'server/db/repositories/reports.test.ts',
  'scripts/gates.test.ts',
  'server/desktop.test.ts',
  'server/db/repositories/import.test.ts',
  'core/modules/profitability.test.ts',
  'server/m5_m6.test.ts',
  'server/db/schema.test.ts',
  'core/money/money.test.ts',
  'server/export/boardPack.test.ts',
  'server/compute/dotnetBridge.test.ts',
  'fixtures/corpus/corpus.test.ts',
  'server/db/repositories/setup.test.ts',
  'src/spine.test.tsx',
  'src/planning.test.tsx',
  'server/wave11.test.ts',
];

interface MinimalTestSpec {
  readonly moduleId: string;
}

class LongestFirstSequencer {
  async shard<T>(files: T[]): Promise<T[]> {
    return files;
  }

  async sort<T extends MinimalTestSpec>(files: T[]): Promise<T[]> {
    const rank = (spec: T): number => {
      const id = spec.moduleId.replace(/\\/g, '/');
      const idx = HEAVY_TEST_PRIORITY.findIndex((suffix) => id.endsWith(suffix));
      return idx !== -1 ? idx : 100;
    };
    return [...files].sort((a, b) => rank(a) - rank(b));
  }
}

export default defineConfig(({ mode }) => ({
  plugins: mode === 'test' ? [react()] : [react(), tailwindcss()],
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
    include: [
      'core/**/*.test.ts',
      'shared/**/*.test.ts',
      'server/**/*.test.ts',
      'db/**/*.test.ts',
      'fixtures/**/*.test.ts',
      'scripts/**/*.test.ts',
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
    ],
    exclude: ['node_modules/**', 'dist/**', 'e2e/**'],
    environment: 'node',
    pool: 'threads',
    maxWorkers: VITEST_MAX_FORKS,
    isolate: false,
    sequence: {
      sequencer: LongestFirstSequencer,
    },
  },
}));
