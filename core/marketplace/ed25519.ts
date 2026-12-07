/**
 * Pure TypeScript FIPS 180-4 SHA-512 + RFC 8032 Ed25519 signature verifier (`/core/marketplace/ed25519.ts`).
 *
 * Zero Node/crypto/browser-unsafe imports so `/core` obeys Gate S4 (`core-purity`).
 */

const MASK64 = 0xffff_ffff_ffff_ffffn;

const SHA512_H0: readonly bigint[] = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];

const SHA512_K: readonly bigint[] = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
];

function rotr64(x: bigint, n: bigint): bigint {
  return ((x >> n) | (x << (64n - n))) & MASK64;
}

function sha512Bytes(bytes: Uint8Array): Uint8Array {
  const bitLen = BigInt(bytes.length) * 8n;
  const paddedLen = Math.ceil((bytes.length + 17) / 128) * 128;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes, 0);
  padded[bytes.length] = 0x80;

  for (let i = 0; i < 16; i += 1) {
    const shift = BigInt((15 - i) * 8);
    padded[paddedLen - 16 + i] = Number((bitLen >> shift) & 0xffn);
  }

  const h = [...SHA512_H0];
  const w = new Array<bigint>(80).fill(0n);

  for (let offset = 0; offset < paddedLen; offset += 128) {
    for (let i = 0; i < 16; i += 1) {
      let val = 0n;
      const base = offset + i * 8;
      for (let b = 0; b < 8; b += 1) {
        val = (val << 8n) | BigInt(padded[base + b]!);
      }
      w[i] = val;
    }
    for (let i = 16; i < 80; i += 1) {
      const s0 = rotr64(w[i - 15]!, 1n) ^ rotr64(w[i - 15]!, 8n) ^ (w[i - 15]! >> 7n);
      const s1 = rotr64(w[i - 2]!, 19n) ^ rotr64(w[i - 2]!, 61n) ^ (w[i - 2]! >> 6n);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) & MASK64;
    }

    let a = h[0]!;
    let b = h[1]!;
    let c = h[2]!;
    let d = h[3]!;
    let e = h[4]!;
    let f = h[5]!;
    let g = h[6]!;
    let hh = h[7]!;

    for (let i = 0; i < 80; i += 1) {
      const S1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n);
      const ch = (e & f) ^ ((~e & MASK64) & g);
      const temp1 = (hh + S1 + ch + SHA512_K[i]! + w[i]!) & MASK64;
      const S0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) & MASK64;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) & MASK64;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) & MASK64;
    }

    h[0] = (h[0]! + a) & MASK64;
    h[1] = (h[1]! + b) & MASK64;
    h[2] = (h[2]! + c) & MASK64;
    h[3] = (h[3]! + d) & MASK64;
    h[4] = (h[4]! + e) & MASK64;
    h[5] = (h[5]! + f) & MASK64;
    h[6] = (h[6]! + g) & MASK64;
    h[7] = (h[7]! + hh) & MASK64;
  }

  const out = new Uint8Array(64);
  for (let i = 0; i < 8; i += 1) {
    const word = h[i]!;
    for (let b = 0; b < 8; b += 1) {
      out[i * 8 + b] = Number((word >> BigInt((7 - b) * 8)) & 0xffn);
    }
  }
  return out;
}

const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;

interface ExtPoint {
  readonly X: bigint;
  readonly Y: bigint;
  readonly Z: bigint;
  readonly T: bigint;
}

const IDENTITY_POINT: ExtPoint = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const BASE_X = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const BASE_Y = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;
const BASE_POINT: ExtPoint = {
  X: BASE_X,
  Y: BASE_Y,
  Z: 1n,
  T: (BASE_X * BASE_Y) % P,
};

function modP(n: bigint): bigint {
  const r = n % P;
  return r >= 0n ? r : r + P;
}

function powModP(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = modP(base);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % P;
    }
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

function pointAdd(p: ExtPoint, q: ExtPoint): ExtPoint {
  const A = modP((p.Y - p.X) * (q.Y - q.X));
  const B = modP((p.Y + p.X) * (q.Y + q.X));
  const C = modP(2n * D * modP(p.T * q.T));
  const D2 = modP(2n * p.Z * q.Z);
  const E = modP(B - A);
  const F = modP(D2 - C);
  const G = modP(D2 + C);
  const H = modP(B + A);
  return {
    X: modP(E * F),
    Y: modP(G * H),
    Z: modP(F * G),
    T: modP(E * H),
  };
}

function pointDouble(p: ExtPoint): ExtPoint {
  const A = modP(p.X * p.X);
  const B = modP(p.Y * p.Y);
  const C = modP(2n * p.Z * p.Z);
  const H = modP(A + B);
  const xPlusY = modP(p.X + p.Y);
  const E = modP(H - modP(xPlusY * xPlusY));
  const G = modP(A - B);
  const F = modP(C + G);
  return {
    X: modP(E * F),
    Y: modP(G * H),
    Z: modP(F * G),
    T: modP(E * H),
  };
}

function scalarMult(point: ExtPoint, scalar: bigint): ExtPoint {
  let acc = IDENTITY_POINT;
  let addend = point;
  let k = scalar;
  while (k > 0n) {
    if ((k & 1n) === 1n) {
      acc = pointAdd(acc, addend);
    }
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return acc;
}

function pointsEqual(p: ExtPoint, q: ExtPoint): boolean {
  return modP(p.X * q.Z - q.X * p.Z) === 0n && modP(p.Y * q.Z - q.Y * p.Z) === 0n;
}

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    out = (out << 8n) | BigInt(bytes[i]!);
  }
  return out;
}

function decodePoint(bytes: Uint8Array): ExtPoint | null {
  if (bytes.length !== 32) return null;
  const raw = bytesToBigIntLE(bytes);
  const signBit = (raw >> 255n) & 1n;
  const y = raw & ((1n << 255n) - 1n);
  if (y >= P) return null;

  const y2 = modP(y * y);
  const u = modP(y2 - 1n);
  const v = modP(D * y2 + 1n);
  const v3 = modP(v * v * v);
  const v7 = modP(v3 * v3 * v);
  const uv3 = modP(u * v3);
  const uv7 = modP(u * v7);
  let x = modP(uv3 * powModP(uv7, (P - 5n) >> 3n));

  const vx2 = modP(v * modP(x * x));
  if (vx2 !== u) {
    if (vx2 === modP(-u)) {
      x = modP(x * SQRT_M1);
      if (modP(v * modP(x * x)) !== u) {
        return null;
      }
    } else {
      return null;
    }
  }

  if (x === 0n && signBit === 1n) {
    return null;
  }
  if ((x & 1n) !== signBit) {
    x = modP(P - x);
  }

  return { X: x, Y: y, Z: 1n, T: modP(x * y) };
}

function decodeHex(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeBase64(input: string): Uint8Array | null {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return null;
  }
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Map<string, number>();
  for (let i = 0; i < alphabet.length; i += 1) {
    lookup.set(alphabet[i]!, i);
  }
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = lookup.get(padded[i]!) ?? -1;
    const c1 = lookup.get(padded[i + 1]!) ?? -1;
    const c2 = padded[i + 2] === '=' ? -2 : (lookup.get(padded[i + 2]!) ?? -1);
    const c3 = padded[i + 3] === '=' ? -2 : (lookup.get(padded[i + 3]!) ?? -1);
    if (c0 < 0 || c1 < 0 || c2 === -1 || c3 === -1) {
      return null;
    }
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) {
      bytes.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    }
    if (c3 >= 0) {
      bytes.push(((c2 & 0x03) << 6) | c3);
    }
  }
  return new Uint8Array(bytes);
}

const ED25519_SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];

function extractRawPublicKey32(publisherKey: string): Uint8Array | null {
  const trimmed = publisherKey.trim();
  if (!trimmed) return null;

  if (trimmed.includes('-----BEGIN PUBLIC KEY-----')) {
    const body = trimmed
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');
    const der = decodeBase64(body);
    if (!der || der.length !== 44) return null;
    for (let i = 0; i < ED25519_SPKI_PREFIX.length; i += 1) {
      if (der[i] !== ED25519_SPKI_PREFIX[i]) return null;
    }
    return der.slice(12);
  }

  const fromHex = decodeHex(trimmed);
  if (fromHex) {
    if (fromHex.length === 32) return fromHex;
    if (fromHex.length === 44) {
      for (let i = 0; i < ED25519_SPKI_PREFIX.length; i += 1) {
        if (fromHex[i] !== ED25519_SPKI_PREFIX[i]) return null;
      }
      return fromHex.slice(12);
    }
    return null;
  }

  const fromB64 = decodeBase64(trimmed);
  if (!fromB64) return null;
  if (fromB64.length === 32) return fromB64;
  if (fromB64.length === 44) {
    for (let i = 0; i < ED25519_SPKI_PREFIX.length; i += 1) {
      if (fromB64[i] !== ED25519_SPKI_PREFIX[i]) return null;
    }
    return fromB64.slice(12);
  }
  return null;
}

function extractSignature64(signatureInput: string): Uint8Array | null {
  const trimmed = signatureInput.trim();
  if (!trimmed) return null;
  const fromHex = decodeHex(trimmed);
  if (fromHex) {
    return fromHex.length === 64 ? fromHex : null;
  }
  const fromB64 = decodeBase64(trimmed);
  if (fromB64 && fromB64.length === 64) {
    return fromB64;
  }
  return null;
}

const utf8Encoder = new TextEncoder();

export function verifyEd25519Signature(params: {
  readonly publisherKey: string;
  readonly message: string;
  readonly signatureHex: string;
}): boolean {
  const pubBytes = extractRawPublicKey32(params.publisherKey);
  if (!pubBytes) return false;

  const sigBytes = extractSignature64(params.signatureHex);
  if (!sigBytes) return false;

  const publicPoint = decodePoint(pubBytes);
  if (!publicPoint) return false;

  const rBytes = sigBytes.slice(0, 32);
  const sBytes = sigBytes.slice(32, 64);

  const rPoint = decodePoint(rBytes);
  if (!rPoint) return false;

  const sScalar = bytesToBigIntLE(sBytes);
  if (sScalar >= L) return false;

  const msgBytes = utf8Encoder.encode(params.message);
  const digestInput = new Uint8Array(64 + msgBytes.length);
  digestInput.set(rBytes, 0);
  digestInput.set(pubBytes, 32);
  digestInput.set(msgBytes, 64);

  const hBytes = sha512Bytes(digestInput);
  const k = bytesToBigIntLE(hBytes) % L;

  const left = scalarMult(BASE_POINT, sScalar);
  const right = pointAdd(rPoint, scalarMult(publicPoint, k));
  return pointsEqual(left, right);
}
