import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';

function getEncryptionKey(): Buffer {
  const secret = process.env.ONEFPA_ENCRYPTION_KEY ?? process.env.DATABASE_URL ?? 'onefpa-default-fallback-encryption-key-32bytes';
  return createHash('sha256').update(secret).digest();
}

export function encryptSecret(plainText: string): string {
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:aes256gcm:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertextEnvelope: string): string {
  if (!ciphertextEnvelope.startsWith('enc:aes256gcm:')) {
    // Fallback if legacy plaintext or hash was stored
    return ciphertextEnvelope;
  }
  const parts = ciphertextEnvelope.split(':');
  if (parts.length !== 5) {
    throw new Error('Invalid encrypted secret format.');
  }
  const key = getEncryptionKey();
  const iv = Buffer.from(parts[2]!, 'hex');
  const tag = Buffer.from(parts[3]!, 'hex');
  const encrypted = Buffer.from(parts[4]!, 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(encrypted) + decipher.final('utf8');
}
