export interface SheetsTabMetadata {
  sheetId: number;
  title: string;
  index: number;
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  tabs: readonly SheetsTabMetadata[];
}

export interface SheetsTabPayload {
  title: string;
  values: readonly (readonly string[])[];
}

export async function fetchSpreadsheetMetadata(
  spreadsheetId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SpreadsheetMetadata> {
  const res = await fetchImpl(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );

  if (!res.ok) {
    throw new Error(`SHEETS_METADATA_FAILED_${res.status}`);
  }

  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string; index?: number } }>;
  };

  const title = data.properties?.title ?? 'Untitled Spreadsheet';
  const tabs: SheetsTabMetadata[] = (data.sheets ?? []).map((s, i) => ({
    sheetId: s.properties?.sheetId ?? i,
    title: s.properties?.title ?? `Sheet${i + 1}`,
    index: s.properties?.index ?? i,
  }));

  return {
    spreadsheetId,
    title,
    tabs,
  };
}

export async function readSheetTabValues(
  spreadsheetId: string,
  tabTitle: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[][]> {
  if (!tabTitle) {
    throw new Error('INVALID_TAB_TITLE');
  }

  const range = encodeURIComponent(`${tabTitle}!A1:Z100`);
  const res = await fetchImpl(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );

  if (!res.ok) {
    throw new Error(`SHEETS_READ_FAILED_${res.status}`);
  }

  const data = (await res.json()) as { values?: string[][] };
  return data.values ?? [];
}

export async function writeCanonicalTabsToSpreadsheet(
  spreadsheetId: string,
  tabs: readonly SheetsTabPayload[],
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ updatedSpreadsheetId: string; processedTabs: number }> {
  const metadata = await fetchSpreadsheetMetadata(spreadsheetId, accessToken, fetchImpl);
  const existingTabTitles = new Set(metadata.tabs.map((t) => t.title));

  const missingTabs = tabs.filter((t) => !existingTabTitles.has(t.title));
  if (missingTabs.length > 0) {
    const requests = missingTabs.map((t) => ({
      addSheet: {
        properties: {
          title: t.title,
        },
      },
    }));

    const updateRes = await fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requests }),
      },
    );

    if (!updateRes.ok) {
      throw new Error(`SHEETS_ADD_TABS_FAILED_${updateRes.status}`);
    }
  }

  for (const tab of tabs) {
    const range = encodeURIComponent(`${tab.title}!A1`);
    const writeRes = await fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          range: `${tab.title}!A1`,
          majorDimension: 'ROWS',
          values: tab.values,
        }),
      },
    );

    if (!writeRes.ok) {
      throw new Error(`SHEETS_WRITE_TAB_FAILED_${writeRes.status}`);
    }
  }

  return {
    updatedSpreadsheetId: spreadsheetId,
    processedTabs: tabs.length,
  };
}
