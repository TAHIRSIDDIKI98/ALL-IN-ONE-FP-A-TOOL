import { describe, expect, it } from 'vitest';
import {
  DESKTOP_EXCEL_MANIFEST_SCHEMA_VERSION,
  DESKTOP_LOOPBACK_ORIGIN_PATTERN,
  buildDesktopLoopbackExcelManifest,
  buildExcelOfficeManifestXml,
} from './spreadsheets.js';

/**
 * Desktop Excel sideloader manifest (`WI-0097B`, `DESK2`, `CC1`, `CC2`).
 *
 * The desktop add-in runs from the local sidecar, so the manifest must point at loopback and nothing
 * else. These tests pin that boundary plus the fact that no calculation logic leaks into the XML.
 */

const COMPANY_ID = '11111111-2222-4333-8444-555555555555';

describe('WI-0097B desktop loopback Excel manifest', () => {
  it('emits a valid Office task-pane manifest pointed strictly at loopback', () => {
    const xml = buildDesktopLoopbackExcelManifest({
      loopbackOrigin: 'http://127.0.0.1:43123',
      companyId: COMPANY_ID,
    });

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')).toBe(true);
    expect(xml).toContain('<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1"');
    expect(xml).toContain('xsi:type="TaskPaneApp"');
    expect(xml).toContain('<Host Name="Workbook" />');
    expect(xml).toContain('<AppDomain>http://127.0.0.1:43123</AppDomain>');
    expect(xml).toContain(
      `<SourceLocation DefaultValue="http://127.0.0.1:43123/model-grid?tab=planning&amp;bridge=excel&amp;companyId=${COMPANY_ID}&amp;surface=desktop" />`,
    );
    expect(xml).toContain(`/api/companies/${COMPANY_ID}/spreadsheets/excel/pull`);
    expect(xml).toContain(`/api/companies/${COMPANY_ID}/spreadsheets/excel/push`);
    expect(xml.trimEnd().endsWith('</OfficeApp>')).toBe(true);

    // No fetch target may be anything but loopback. XML namespace identifiers are not fetch targets,
    // so they are filtered out by their host.
    const urls = [...xml.matchAll(/https?:\/\/[^\s"'<]+/g)]
      .map((m) => m[0])
      .filter((url) => !url.includes('schemas.microsoft.com') && !url.includes('w3.org'));
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith('http://127.0.0.1:43123')).toBe(true);
    }

    // Zero calculation logic in the manifest: no formulas, no arithmetic, no script.
    expect(xml).not.toMatch(/<script/i);
    expect(xml).not.toMatch(/=\s*SUM\(/i);
    expect(xml).not.toMatch(/\bMath\.|\bparseFloat\b/);
    expect(DESKTOP_EXCEL_MANIFEST_SCHEMA_VERSION).toBe('onefpa.desktop.excel.v1');
  });

  it('rejects any non-loopback origin instead of rewriting it', () => {
    const reject = (origin: string): void => {
      expect(() =>
        buildDesktopLoopbackExcelManifest({ loopbackOrigin: origin, companyId: COMPANY_ID }),
      ).toThrow(/SPREADSHEET_LOOPBACK_ORIGIN_INVALID/);
    };

    reject('http://evil.example.com');
    reject('http://192.168.1.50:43123');
    reject('https://127.0.0.1:43123');
    reject('http://localhost:43123');
    reject('http://127.0.0.1');
    reject('http://127.0.0.1:4312x');
    reject('file://127.0.0.1:43123');
    reject('');

    expect(DESKTOP_LOOPBACK_ORIGIN_PATTERN.test('http://127.0.0.1:43123')).toBe(true);
    expect(DESKTOP_LOOPBACK_ORIGIN_PATTERN.test('http://127.0.0.1:43123/path')).toBe(false);
  });

  it('rejects a port outside the TCP range and a non-UUID company', () => {
    expect(() =>
      buildDesktopLoopbackExcelManifest({
        loopbackOrigin: 'http://127.0.0.1:99999',
        companyId: COMPANY_ID,
      }),
    ).toThrow(/SPREADSHEET_LOOPBACK_ORIGIN_INVALID/);

    expect(() =>
      buildDesktopLoopbackExcelManifest({
        loopbackOrigin: 'http://127.0.0.1:43123',
        companyId: 'not-a-uuid',
      }),
    ).toThrow(/SPREADSHEET_COMPANY_ID_INVALID/);
  });

  it('normalises a trailing slash and keeps a custom app name escaped', () => {
    const xml = buildDesktopLoopbackExcelManifest({
      loopbackOrigin: 'http://127.0.0.1:45555/',
      companyId: COMPANY_ID,
      appName: 'OneFP&A <Field Ops>',
    });
    expect(xml).toContain('<AppDomain>http://127.0.0.1:45555</AppDomain>');
    expect(xml).toContain('DefaultValue="OneFP&amp;A &lt;Field Ops&gt;"');
    expect(xml).not.toContain('<Field Ops>');
  });

  it('leaves the hosted web manifest behaviour unchanged', () => {
    const hosted = buildExcelOfficeManifestXml({ originUrl: 'https://app.onefpa.example/' });
    expect(hosted).toContain('<AppDomain>https://app.onefpa.example</AppDomain>');
    expect(hosted).not.toContain('127.0.0.1');
  });
});
