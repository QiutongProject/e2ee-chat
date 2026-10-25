/**
 * Shared identity bootstrap.
 *
 * The identity is created at most once per browser profile; all callers
 * (useChat, group-key distribution, the sidebar fingerprint) share one
 * in-flight promise so React StrictMode or parallel rooms cannot generate
 * two key pairs.
 */
import { generateIdentity } from "../crypto/ecdh";
import {
  loadIdentity,
  markIdentityUploaded,
  saveIdentity,
  type StoredIdentity,
} from "../crypto/storage";
import { uploadPublicKey } from "./auth";

let identityPromise: Promise<StoredIdentity> | null = null;

export async function ensureIdentity(): Promise<StoredIdentity> {
  if (identityPromise !== null) {
    return identityPromise;
  }

  const task = (async (): Promise<StoredIdentity> => {
    const existing = await loadIdentity();
    if (existing !== null) {
      if (existing.uploadedAt === undefined) {
        // A previous upload may have failed after the key was persisted.
        await uploadPublicKey(existing.publicKeyRaw);
        await markIdentityUploaded();
      }
      return existing;
    }

    const identity = await generateIdentity();
    const record: StoredIdentity = {
      ...identity,
      id: "identity",
      createdAt: new Date().toISOString(),
    };

    // Persist before uploading: if the network call fails the key survives
    // and the next mount retries with the same public key.
    await saveIdentity(record);
    await uploadPublicKey(record.publicKeyRaw);
    await markIdentityUploaded();
    return record;
  })();

  identityPromise = task;
  try {
    return await task;
  } catch (error) {
    identityPromise = null;
    throw error;
  }
}
