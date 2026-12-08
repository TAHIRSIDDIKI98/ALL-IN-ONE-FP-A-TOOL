import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

const SANDBOX_HOME_DOTDIRS = new Set(['.aistudio', '.npm', '.cache', '.local', '.arena', '.vite', '.playwright-cli']);

const ALLOWED_ROOT_ENTRIES = new Set([
  '.env.example',
  '.git',
  '.github',
  '.gitignore',
  'AGENTS.md',
  'CHANGELOG.md',
  'CLAUDE.md',
  'GEMINI.md',
  'LICENSE',
  'MASTER_PROMPT.md',
  'README-DEPLOYMENT.md',
  'README.md',
  'SESSION_START.md',
  'SPEC.md',
  'TASKBOARD.md',
  'THIRD_PARTY_LICENSES.md',
  'api',
  'core',
  'db',
  'desktop-win',
  'dist',
  'docs',
  'drizzle',
  'e2e',
  'firebase-applet-config.json',
  'firebase-blueprint.json',
  'firestore.rules',
  'fixtures',
  'index.html',
  'metadata.json',
  'node_modules',
  'package-lock.json',
  'package.json',
  'playwright-report',
  'public',
  'scripts',
  'server',
  'shared',
  'src',
  'test-results',
  'tsconfig.json',
  'tsconfig.server.json',
  'ui-ux-reference',
  'vercel.json',
  'vite.config.ts',
]);

const BANNED_TRACKERS = [
  'KANBAN.json',
  'remediation-ledger.json',
  'compliance-evidence.json',
  'PROGRESS_TRACKER.html',
];

describe('WI-0001 Repository Layout & Constitutional Artifacts (S1, PR1, PR5)', () => {
  it('contains all required root documents and directories with zero stray trackers', () => {
    const entries = readdirSync(ROOT);
    for (const entry of entries) {
      if (SANDBOX_HOME_DOTDIRS.has(entry)) continue;
      expect(
        ALLOWED_ROOT_ENTRIES.has(entry),
        `Unexpected root entry "${entry}" violates MASTER_PROMPT §3.3 / §8.1`,
      ).toBe(true);
    }
    for (const req of [
      'MASTER_PROMPT.md',
      'SESSION_START.md',
      'SPEC.md',
      'TASKBOARD.md',
      'README.md',
      'AGENTS.md',
      'GEMINI.md',
      'CLAUDE.md',
      '.env.example',
      '.gitignore',
      'package.json',
      'tsconfig.json',
      'vite.config.ts',
      '.github/workflows/ci.yml',
      'core',
      'shared',
      'server',
      'src',
      'db',
      'fixtures',
      'e2e',
      'scripts',
      'ui-ux-reference/OneFPA_UI_UX_Reference.html',
    ]) {
      expect(existsSync(join(ROOT, req)), `Missing required path: ${req}`).toBe(true);
    }
    for (const banned of BANNED_TRACKERS) {
      expect(existsSync(join(ROOT, banned))).toBe(false);
    }
    // R6 / DEC-041: root ui-ux-reference must remain byte-identical to docs/ui-ux-reference
    const rootUiRef = readFileSync(join(ROOT, 'ui-ux-reference', 'OneFPA_UI_UX_Reference.html'), 'utf8');
    const docsUiRef = readFileSync(join(ROOT, 'docs', 'ui-ux-reference', 'OneFPA_UI_UX_Reference.html'), 'utf8');
    expect(rootUiRef).toBe(docsUiRef);
  });

  it('enforces identical <=1 KB Session Contract across AGENTS.md, GEMINI.md, and CLAUDE.md (DEC-041)', () => {
    const texts = ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md'].map((file) =>
      readFileSync(join(ROOT, file), 'utf8'),
    );
    for (const text of texts) {
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(1024);
      expect(text).toContain('SESSION_START.md');
      expect(text).toContain('ACK STATE-HASH=');
      expect(text).toContain('docs/CLAIMS.json');
      expect(text).toContain('docs/SESSION_LOG.md');
      expect(text).toContain('MASTER_PROMPT.md');
    }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[1]).toBe(texts[2]);
  });

  it('pins exact dependency versions with no caret/tilde/latest ranges (§3.7)', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, version] of Object.entries(allDeps)) {
      expect(version, `${name} must use exact version, got ${version}`).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('configures CI to always upload diagnostic artifacts even on failure (PR5)', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('if: always()');
    expect(ci).toContain('actions/upload-artifact@v4');
    expect(ci).toContain("node-version: '22'");
  });
});
