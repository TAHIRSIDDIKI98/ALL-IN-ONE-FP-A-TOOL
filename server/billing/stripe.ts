import { createHmac, timingSafeEqual } from 'node:crypto';

export function signStripePayload(rawBody: string, secret: string, timestamp: number = Math.floor(Date.now() / 1000)): string {
  const signedPayload = `${timestamp}.${rawBody}`;
  const signature = createHmac('sha256', secret).update(signedPayload).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export function verifyStripeWebhookSignature(options: {
  readonly rawBody: string;
  readonly signatureHeader: string | undefined;
  readonly secret: string;
  readonly toleranceSeconds?: number;
  readonly nowEpochSeconds?: number;
}): { readonly ok: boolean; readonly errorCode?: string } {
  const { rawBody, signatureHeader, secret, toleranceSeconds = 300, nowEpochSeconds = Math.floor(Date.now() / 1000) } = options;

  if (!signatureHeader) {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  // Parse header: t=TIMESTAMP,v1=SIGNATURE
  let timestamp: number | null = null;
  let signature: string | null = null;

  const parts = signatureHeader.split(',');
  for (const part of parts) {
    const [key, value] = part.split('=');
    if (key?.trim() === 't') {
      timestamp = Number(value?.trim());
    } else if (key?.trim() === 'v1') {
      signature = value?.trim() ?? null;
    }
  }

  if (timestamp === null || isNaN(timestamp) || !signature) {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  // Check tolerance
  if (Math.abs(nowEpochSeconds - timestamp) > toleranceSeconds) {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  const expectedSignedPayload = `${timestamp}.${rawBody}`;
  const expectedSigBuf = createHmac('sha256', secret).update(expectedSignedPayload).digest();
  
  let providedSigBuf: Buffer;
  try {
    providedSigBuf = Buffer.from(signature, 'hex');
  } catch {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  if (expectedSigBuf.length !== providedSigBuf.length) {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  try {
    if (!timingSafeEqual(expectedSigBuf, providedSigBuf)) {
      return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
    }
  } catch {
    return { ok: false, errorCode: 'STRIPE_SIGNATURE_INVALID' };
  }

  return { ok: true };
}
