import type { WorkspaceEnvelope, AiChatThread } from '../../shared/wave11Sync.js';

const DB_NAME = 'onefpa_workspace_v1';
const DB_VERSION = 1;

export interface LocalEnvelopeRecord {
  companyId: string;
  envelope: WorkspaceEnvelope;
  sha256: string;
  /** Cloud digest this copy was last synced with; `null` means "unknown, ask the server". */
  baseSha256: string | null;
  updatedAt: string;
}

const memoryFallback = {
  envelopes: new Map<string, LocalEnvelopeRecord>(),
  outbox: new Map<string, { id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }>(),
  ai_threads: new Map<string, AiChatThread>(),
};

function hasForbiddenSecrets(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const str = JSON.stringify(obj).toLowerCase();
  return (
    str.includes('accesstoken') ||
    str.includes('refreshtoken') ||
    str.includes('oauthtoken') ||
    str.includes('secret')
  );
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => resolve(null);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains('envelopes')) {
        db.createObjectStore('envelopes', { keyPath: 'companyId' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('ai_threads')) {
        db.createObjectStore('ai_threads', { keyPath: 'threadId' });
      }
    };
    request.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result);
  });
}

export async function saveLocalEnvelope(
  companyId: string,
  envelope: WorkspaceEnvelope,
  sha256: string,
  baseSha256: string | null = null,
): Promise<{ companyId: string; sha256: string; baseSha256: string | null; updatedAt: string }> {
  if (hasForbiddenSecrets(envelope)) {
    throw new Error('SECURITY_VIOLATION: Attempted to persist authentication secrets in local storage store.');
  }
  const updatedAt = new Date().toISOString();
  const record: LocalEnvelopeRecord = { companyId, envelope, sha256, baseSha256, updatedAt };

  const db = await openDb();
  if (!db) {
    memoryFallback.envelopes.set(companyId, record);
    return { companyId, sha256, baseSha256, updatedAt };
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('envelopes', 'readwrite');
    const store = tx.objectStore('envelopes');
    const req = store.put(record);
    req.onsuccess = () => resolve({ companyId, sha256, baseSha256, updatedAt });
    req.onerror = () => reject(req.error);
  });
}

function normalizeEnvelopeRecord(raw: unknown): LocalEnvelopeRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<LocalEnvelopeRecord> & { baseSha256?: unknown };
  if (typeof candidate.companyId !== 'string' || typeof candidate.sha256 !== 'string' || !candidate.envelope) {
    return null;
  }
  return {
    companyId: candidate.companyId,
    envelope: candidate.envelope,
    sha256: candidate.sha256,
    // Records written before base tracking existed carry no ancestor: keep that explicit as `null`
    // rather than inventing a base that would authorise an overwrite.
    baseSha256: typeof candidate.baseSha256 === 'string' && /^[0-9a-f]{64}$/.test(candidate.baseSha256)
      ? candidate.baseSha256
      : null,
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date(0).toISOString(),
  };
}

export async function loadLocalEnvelope(companyId: string): Promise<LocalEnvelopeRecord | null> {
  const db = await openDb();
  if (!db) {
    return memoryFallback.envelopes.get(companyId) ?? null;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('envelopes', 'readonly');
    const store = tx.objectStore('envelopes');
    const req = store.get(companyId);
    req.onsuccess = () => resolve(normalizeEnvelopeRecord(req.result));
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueLocalMutation(item: {
  id: string;
  companyId: string;
  kind: string;
  payloadJson: string;
  createdAt: string;
}): Promise<void> {
  if (hasForbiddenSecrets(item)) {
    throw new Error('SECURITY_VIOLATION: Attempted to persist secrets in mutation outbox.');
  }

  const db = await openDb();
  if (!db) {
    memoryFallback.outbox.set(item.id, item);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite');
    const store = tx.objectStore('outbox');
    const req = store.put(item);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function listPendingMutations(
  companyId: string,
): Promise<Array<{ id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }>> {
  const db = await openDb();
  if (!db) {
    const results: Array<{ id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }> = [];
    for (const val of memoryFallback.outbox.values()) {
      if (val.companyId === companyId) results.push(val);
    }
    return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readonly');
    const store = tx.objectStore('outbox');
    const req = store.getAll();
    req.onsuccess = () => {
      const all = (req.result ?? []) as Array<{ id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }>;
      const filtered = all.filter((item) => item.companyId === companyId);
      filtered.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      resolve(filtered);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearPendingMutation(id: string): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryFallback.outbox.delete(id);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite');
    const store = tx.objectStore('outbox');
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function saveCachedAiThread(thread: AiChatThread): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryFallback.ai_threads.set(thread.threadId, thread);
    return;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('ai_threads', 'readwrite');
    const store = tx.objectStore('ai_threads');
    const req = store.put(thread);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function listCachedAiThreads(companyId: string): Promise<AiChatThread[]> {
  const db = await openDb();
  if (!db) {
    const threads: AiChatThread[] = [];
    for (const t of memoryFallback.ai_threads.values()) {
      if (t.companyId === companyId) threads.push(t);
    }
    return threads;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('ai_threads', 'readonly');
    const store = tx.objectStore('ai_threads');
    const req = store.getAll();
    req.onsuccess = () => {
      const all = (req.result ?? []) as AiChatThread[];
      resolve(all.filter((t) => t.companyId === companyId));
    };
    req.onerror = () => reject(req.error);
  });
}
