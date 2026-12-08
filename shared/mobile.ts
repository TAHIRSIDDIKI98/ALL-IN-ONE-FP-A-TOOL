import { z } from 'zod';

export const MobileActionSchema = z.object({
  idempotencyKey: z.string().min(1),
  actionType: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type MobileAction = z.infer<typeof MobileActionSchema>;

export function enqueueMobileAction(queue: readonly MobileAction[], action: MobileAction): readonly MobileAction[] {
  return [...queue, action];
}

export function deduplicateMobileQueue(queue: readonly MobileAction[]): readonly MobileAction[] {
  const seen = new Set<string>();
  const result: MobileAction[] = [];
  for (const item of queue) {
    if (!seen.has(item.idempotencyKey)) {
      seen.add(item.idempotencyKey);
      result.push(item);
    }
  }
  return result;
}

export const TokenStorageConfigSchema = z.object({
  storageBackend: z.enum(['ios_keychain', 'android_keystore', 'web_memory', 'localStorage', 'plaintext']),
  tokenLiteral: z.string().optional(),
});
export type TokenStorageConfig = z.infer<typeof TokenStorageConfigSchema>;

export function validateMobileTokenStorage(config: TokenStorageConfig): { readonly ok: boolean; readonly code: string | null } {
  if (config.storageBackend === 'localStorage' || config.storageBackend === 'plaintext') {
    return { ok: false, code: 'MOBILE_INSECURE_TOKEN_STORAGE' };
  }
  if (config.tokenLiteral && /^(bearer|token|secret|sk_|ey[A-Za-z0-9-_]+)/i.test(config.tokenLiteral)) {
    return { ok: false, code: 'MOBILE_INSECURE_TOKEN_STORAGE' };
  }
  return { ok: true, code: null };
}
