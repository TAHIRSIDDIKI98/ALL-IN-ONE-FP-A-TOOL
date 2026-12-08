import { getCachedGoogleAccessToken } from './firebaseAuth.js';
import type { WorkspaceEnvelope } from '../../core/ops/workspaceSync.js';

export interface DriveEnvelopeFile {
  fileId: string;
  envelope: WorkspaceEnvelope;
  sha256: string;
}

const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonKeys(item));
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = sortJsonKeys(v);
    }
    return out;
  }
  return value;
}

export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(sortJsonKeys(value));
}

export async function computeCanonicalSha256(value: unknown): Promise<string> {
  const payload = typeof value === 'string' ? value : canonicalJsonString(value);
  const data = new TextEncoder().encode(payload);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function readAppDataEnvelope(
  companyId: string,
  fetchImpl: typeof fetch = fetch,
  expectedSha256: string | null = null,
): Promise<DriveEnvelopeFile | null> {
  const token = await getCachedGoogleAccessToken();
  if (!token) {
    throw new Error('UNAUTHORIZED_GOOGLE_WORKSPACE');
  }

  const q = encodeURIComponent(`name = 'fpa_envelope_${companyId}.json' and 'appDataFolder' in parents and trashed = false`);
  const listRes = await fetchImpl(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!listRes.ok) {
    throw new Error(`DRIVE_LIST_FAILED_${listRes.status}`);
  }

  const listData = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
  const file = listData.files?.[0];
  if (!file) {
    return null;
  }

  const contentRes = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!contentRes.ok) {
    throw new Error(`DRIVE_READ_FAILED_${contentRes.status}`);
  }

  const envelope = (await contentRes.json()) as WorkspaceEnvelope;
  const embeddedSha = (envelope as unknown as { sha256?: string }).sha256?.trim() ?? '';
  const sha256 = HEX_SHA256_PATTERN.test(embeddedSha)
    ? embeddedSha.toLowerCase()
    : await computeCanonicalSha256(envelope);
  if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) {
    throw new Error('DRIVE_DIGEST_MISMATCH');
  }
  return {
    fileId: file.id,
    envelope,
    sha256,
  };
}

export async function writeAppDataEnvelope(
  companyId: string,
  envelope: WorkspaceEnvelope,
  expectedRemoteSha256: string | null = null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ fileId: string; sha256: string }> {
  const token = await getCachedGoogleAccessToken();
  if (!token) {
    throw new Error('UNAUTHORIZED_GOOGLE_WORKSPACE');
  }

  const existing = await readAppDataEnvelope(companyId, fetchImpl);
  if (expectedRemoteSha256 && existing && existing.sha256 !== expectedRemoteSha256) {
    throw new Error('SYNC_CONFLICT_MANUAL_REVIEW');
  }

  const fileName = `fpa_envelope_${companyId}.json`;
  const envelopeJson = canonicalJsonString(envelope);
  const sha256 = await computeCanonicalSha256(envelopeJson);

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const metadata = existing
    ? {}
    : {
        name: fileName,
        parents: ['appDataFolder'],
      };

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    envelopeJson +
    closeDelimiter;

  const fileId = existing?.fileId;
  let url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
  let method = 'POST';

  if (fileId) {
    url = `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`;
    method = 'PATCH';
  }

  const res = await fetchImpl(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartRequestBody,
  });

  if (!res.ok) {
    throw new Error(`DRIVE_WRITE_FAILED_${res.status}`);
  }

  const resData = (await res.json()) as { id?: string };
  return {
    fileId: resData.id ?? fileId ?? 'unknown_id',
    sha256,
  };
}

export async function ensureFpaAppDriveFolder(fetchImpl: typeof fetch = fetch): Promise<string> {
  const token = await getCachedGoogleAccessToken();
  if (!token) {
    throw new Error('UNAUTHORIZED_GOOGLE_WORKSPACE');
  }

  const q = encodeURIComponent("name = 'FP&A App' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
  const listRes = await fetchImpl(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!listRes.ok) {
    throw new Error(`DRIVE_FOLDER_LIST_FAILED_${listRes.status}`);
  }

  const listData = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (listData.files?.[0]?.id) {
    return listData.files[0].id;
  }

  const createRes = await fetchImpl('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'FP&A App',
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });

  if (!createRes.ok) {
    throw new Error(`DRIVE_FOLDER_CREATE_FAILED_${createRes.status}`);
  }

  const createData = (await createRes.json()) as { id?: string };
  if (!createData.id) {
    throw new Error('DRIVE_FOLDER_CREATE_NO_ID');
  }

  return createData.id;
}

export async function uploadRollingDriveBackup(
  companyId: string,
  label: string,
  snapshotJson: string,
  sha256: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ uploadedFileId: string; sha256: string; retainedIds: readonly string[]; evictedIds: readonly string[] }> {
  const token = await getCachedGoogleAccessToken();
  if (!token) {
    throw new Error('UNAUTHORIZED_GOOGLE_WORKSPACE');
  }

  const resolvedSha = HEX_SHA256_PATTERN.test(sha256)
    ? sha256.toLowerCase()
    : await computeCanonicalSha256(JSON.parse(snapshotJson) as unknown);

  const folderId = await ensureFpaAppDriveFolder(fetchImpl);
  const backupName = `backup_${companyId}_${Date.now()}.json`;

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const metadata = {
    name: backupName,
    parents: [folderId],
    description: `${label} · sha256=${resolvedSha}`,
  };

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    snapshotJson +
    closeDelimiter;

  const res = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,createdTime', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartRequestBody,
  });

  if (!res.ok) {
    throw new Error(`DRIVE_BACKUP_UPLOAD_FAILED_${res.status}`);
  }

  const uploadedData = (await uploadedDataFn(res)) as { id?: string };
  const uploadedFileId = uploadedData.id ?? 'unknown_backup_id';

  // List existing backups in folder to enforce 5-snapshot rolling retention
  const q = encodeURIComponent(`'${folderId}' in parents and name contains 'backup_${companyId}_' and trashed = false`);
  const listRes = await fetchImpl(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&orderBy=createdTime desc`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!listRes.ok) {
    throw new Error(`DRIVE_BACKUP_LIST_FAILED_${listRes.status}`);
  }

  const listData = (await listRes.json()) as { files?: Array<{ id: string; name: string; createdTime?: string }> };
  const backups = listData.files ?? [];

  const retainedIds: string[] = [];
  const evictedIds: string[] = [];

  backups.forEach((b, idx) => {
    if (idx < 5) {
      retainedIds.push(b.id);
    } else {
      evictedIds.push(b.id);
    }
  });

  for (const evictedId of evictedIds) {
    await fetchImpl(`https://www.googleapis.com/drive/v3/files/${evictedId}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  }

  return {
    uploadedFileId,
    sha256: resolvedSha,
    retainedIds,
    evictedIds,
  };
}

export async function restoreVisibleDriveBackup(
  fileId: string,
  expectedSha256: string | null = null,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveEnvelopeFile> {
  const token = await getCachedGoogleAccessToken();
  if (!token) {
    throw new Error('UNAUTHORIZED_GOOGLE_WORKSPACE');
  }
  const contentRes = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!contentRes.ok) {
    throw new Error(`DRIVE_BACKUP_READ_FAILED_${contentRes.status}`);
  }
  const envelope = (await contentRes.json()) as WorkspaceEnvelope;
  const sha256 = await computeCanonicalSha256(envelope);
  if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) {
    throw new Error('DRIVE_BACKUP_DIGEST_MISMATCH');
  }
  return { fileId, envelope, sha256 };
}

async function uploadedDataFn(res: Response): Promise<{ id?: string }> {
  return (await res.json()) as { id?: string };
}
