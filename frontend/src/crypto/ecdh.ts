/**
 * E2E primitives built exclusively on the browser Web Crypto API.
 *
 * DM: ECDH P-256 -> HKDF-SHA256("chat-dm-v1") -> AES-GCM-256.
 * Group keys: ECDH P-256 -> HKDF-SHA256("chat-group-key-v1") wraps the raw
 * AES-GCM-256 group key.  The wrapped envelope layout is:
 *
 *     Base64( iv[12] || AES-GCM ciphertext (including tag) )
 *
 * The backend stores that opaque Base64 string and never sees the group key.
 */

export interface EcdhIdentity {
  /** Non-extractable private CryptoKey (usages: deriveBits). */
  privateKey: CryptoKey;
  /** Extractable public CryptoKey (usages: []). */
  publicKey: CryptoKey;
  /** Standard Base64 of the raw 65-byte uncompressed P-256 point. */
  publicKeyRaw: string;
}

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
}

export class CryptoUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CryptoUnavailableError";
  }
}

export class DecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecryptionError";
  }
}

const DM_INFO = "chat-dm-v1";
const GROUP_KEY_INFO = "chat-group-key-v1";
const IV_LENGTH = 12;
const P256_RAW_LENGTH = 65;
const UNCOMPRESSED_POINT_PREFIX = 0x04;

/**
 * Web Crypto is only exposed in secure contexts (HTTPS or localhost).  Fail
 * loudly instead of silently falling back to an unencrypted path.
 */
export function assertWebCrypto(): void {
  if (
    typeof globalThis.crypto === "undefined" ||
    typeof globalThis.crypto.subtle === "undefined"
  ) {
    throw new CryptoUnavailableError(
      "Web Crypto API 不可用：请通过 HTTPS 或 http://localhost 访问，并使用支持 crypto.subtle 的浏览器。",
    );
  }
  if (typeof window !== "undefined" && window.isSecureContext === false) {
    throw new CryptoUnavailableError(
      "当前页面不是安全上下文（secure context），Web Crypto 被禁用。请使用 HTTPS 或 localhost。",
    );
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error("无效的 Base64 数据。");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function assertRawPublicKey(bytes: Uint8Array): void {
  if (
    bytes.length !== P256_RAW_LENGTH ||
    bytes[0] !== UNCOMPRESSED_POINT_PREFIX
  ) {
    throw new Error(
      "公钥必须是 65 字节的未压缩 P-256 点（首字节 0x04）。",
    );
  }
}

/**
 * Generate a P-256 identity.
 *
 * Web Crypto's generateKey() applies a single `extractable` flag to BOTH
 * halves of the pair, so a per-key flag is impossible in one call.  We
 * generate an extractable pair, export the public key, then re-import the
 * private key as NON-extractable and discard the original.  The persisted
 * private key is therefore non-extractable.
 */
export async function generateIdentity(): Promise<EcdhIdentity> {
  assertWebCrypto();

  const generated = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );

  if (!("privateKey" in generated) || !("publicKey" in generated)) {
    throw new Error("生成 ECDH 密钥对失败：返回值不是 CryptoKeyPair。");
  }

  const privateJwk = await crypto.subtle.exportKey("jwk", generated.privateKey);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );

  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", generated.publicKey),
  );
  assertRawPublicKey(raw);

  return {
    privateKey,
    publicKey: generated.publicKey,
    publicKeyRaw: bytesToBase64(raw),
  };
}

export async function exportPublicKeyRaw(publicKey: CryptoKey): Promise<string> {
  assertWebCrypto();
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  assertRawPublicKey(raw);
  return bytesToBase64(raw);
}

export async function importPublicKeyRaw(base64: string): Promise<CryptoKey> {
  assertWebCrypto();
  const raw = base64ToBytes(base64);
  assertRawPublicKey(raw);
  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
}

async function deriveSharedAesKey(
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  info: string,
): Promise<CryptoKey> {
  // The raw ECDH output is NEVER used as an AES key directly.
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPublicKey },
    privateKey,
    256,
  );

  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    sharedSecret,
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptAesGcm(
  key: CryptoKey,
  plaintext: string,
): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoded,
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    iv: bytesToBase64(iv),
  };
}

async function decryptAesGcm(
  key: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string,
): Promise<string> {
  const ciphertext = base64ToBytes(ciphertextBase64);
  const iv = base64ToBytes(ivBase64);
  if (iv.length !== IV_LENGTH) {
    throw new DecryptionError(`IV 必须为 ${IV_LENGTH} 字节。`);
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new DecryptionError("消息解密失败：密钥不匹配、数据损坏或已被篡改。");
  }
}

/** Encrypt a DM for the peer.  The sender cannot decrypt this copy itself. */
export async function encryptForPeer(
  plaintext: string,
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey,
): Promise<EncryptedPayload> {
  assertWebCrypto();
  const key = await deriveSharedAesKey(privateKey, peerPublicKey, DM_INFO);
  return encryptAesGcm(key, plaintext);
}

/** Decrypt a DM sent by the peer. */
export async function decryptFromPeer(
  ciphertextBase64: string,
  ivBase64: string,
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey,
): Promise<string> {
  assertWebCrypto();
  const key = await deriveSharedAesKey(privateKey, peerPublicKey, DM_INFO);
  return decryptAesGcm(key, ciphertextBase64, ivBase64);
}

/** Generate an extractable epoch key (extractable so it can be wrapped). */
export async function generateGroupKey(): Promise<CryptoKey> {
  assertWebCrypto();
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

/**
 * Wrap the raw group key for one member.
 * Returns Base64(iv || ciphertext) suitable for GroupKeyEnvelope.wrapped_key.
 */
export async function wrapGroupKeyForMember(
  groupKey: CryptoKey,
  ownerPrivateKey: CryptoKey,
  memberPublicKey: CryptoKey,
): Promise<string> {
  assertWebCrypto();
  if (!groupKey.extractable) {
    throw new Error("群组密钥不可导出，无法包裹给成员。");
  }

  const wrappingKey = await deriveSharedAesKey(
    ownerPrivateKey,
    memberPublicKey,
    GROUP_KEY_INFO,
  );
  const rawGroupKey = await crypto.subtle.exportKey("raw", groupKey);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    wrappingKey,
    rawGroupKey,
  );

  const envelope = new Uint8Array(
    iv.length + ciphertext.byteLength,
  );
  envelope.set(iv, 0);
  envelope.set(new Uint8Array(ciphertext), iv.length);
  return bytesToBase64(envelope);
}

/** Unwrap a member's group key envelope with the member's private key. */
export async function unwrapGroupKey(
  wrappedKeyBase64: string,
  memberPrivateKey: CryptoKey,
  ownerPublicKey: CryptoKey,
): Promise<CryptoKey> {
  assertWebCrypto();
  const envelope = base64ToBytes(wrappedKeyBase64);
  if (envelope.length <= IV_LENGTH + 16) {
    throw new Error("wrapped_key 长度非法。");
  }

  const iv = envelope.slice(0, IV_LENGTH);
  const ciphertext = envelope.slice(IV_LENGTH);
  const wrappingKey = await deriveSharedAesKey(
    memberPrivateKey,
    ownerPublicKey,
    GROUP_KEY_INFO,
  );

  try {
    const rawGroupKey = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      wrappingKey,
      ciphertext,
    );
    return await crypto.subtle.importKey(
      "raw",
      rawGroupKey,
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"],
    );
  } catch {
    throw new DecryptionError("群组密钥解包失败：密钥不匹配或数据损坏。");
  }
}

export async function encryptGroupMessage(
  plaintext: string,
  groupKey: CryptoKey,
): Promise<EncryptedPayload> {
  assertWebCrypto();
  return encryptAesGcm(groupKey, plaintext);
}

export async function decryptGroupMessage(
  ciphertextBase64: string,
  ivBase64: string,
  groupKey: CryptoKey,
): Promise<string> {
  assertWebCrypto();
  return decryptAesGcm(groupKey, ciphertextBase64, ivBase64);
}

/**
 * In-memory cache for epoch keys.  The key-distribution round (round 3) will
 * populate this after unwrapping GroupKeyEnvelope rows; until then send /
 * receive for groups fails with an explicit error instead of silently
 * dropping messages.
 */
const groupKeyCache = new Map<string, CryptoKey>();

function groupKeyCacheId(groupId: number, epoch: number): string {
  return `${groupId}:${epoch}`;
}

export function cacheGroupKey(
  groupId: number,
  epoch: number,
  key: CryptoKey,
): void {
  groupKeyCache.set(groupKeyCacheId(groupId, epoch), key);
}

export function getCachedGroupKey(
  groupId: number,
  epoch: number,
): CryptoKey | null {
  return groupKeyCache.get(groupKeyCacheId(groupId, epoch)) ?? null;
}

export function clearGroupKeyCache(groupId?: number): void {
  if (groupId === undefined) {
    groupKeyCache.clear();
    return;
  }
  const prefix = `${groupId}:`;
  for (const key of [...groupKeyCache.keys()]) {
    if (key.startsWith(prefix)) {
      groupKeyCache.delete(key);
    }
  }
}

/**
 * Full SHA-256 fingerprint of a raw P-256 public key.
 *
 * The complete 32-byte digest is Base64-encoded and never truncated: a short
 * fingerprint has a much higher collision/forgery chance and must not be used
 * as a safety code.  This uses only the browser Web Crypto API.
 */
export async function computePublicKeyFingerprint(
  publicKeyRaw: Uint8Array,
): Promise<string> {
  assertWebCrypto();
  // Copy into a fresh Uint8Array<ArrayBuffer> so the DOM BufferSource typing
  // accepts it and the caller cannot mutate the hashed bytes mid-flight.
  const raw = new Uint8Array(publicKeyRaw);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return bytesToBase64(new Uint8Array(digest));
}

/**
 * Human-comparable display form: groups of four Base64 characters, separated
 * by spaces and uppercased.  Formatting only; no truncation or hashing here.
 */
export function formatFingerprint(fingerprintBase64: string): string {
  const normalized = fingerprintBase64.replace(/\s+/g, "").toUpperCase();
  const groups = normalized.match(/.{1,4}/g);
  return groups === null ? normalized : groups.join(" ");
}

/**
 * Six-digit out-of-band short code derived from two full Base64 fingerprints.
 *
 * Sort the two canonical Base64 strings lexicographically, concatenate them,
 * SHA-256 the UTF-8 bytes, take the first three digest bytes as an integer,
 * and reduce modulo 1,000,000.  The result is always six digits (zero-padded).
 */
export async function deriveShortCode(
  fingerprintA: string,
  fingerprintB: string,
): Promise<string> {
  assertWebCrypto();
  const ordered = [fingerprintA, fingerprintB].sort();
  const encoded = new TextEncoder().encode(
    (ordered[0] ?? "") + (ordered[1] ?? ""),
  );
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  const value =
    ((bytes[0] ?? 0) << 16) |
    ((bytes[1] ?? 0) << 8) |
    (bytes[2] ?? 0);
  return (value % 1_000_000).toString().padStart(6, "0");
}
