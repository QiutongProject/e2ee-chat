/**
 * IndexedDB persistence for the ECDH identity.
 *
 * The private key exists only as a non-extractable CryptoKey inside the
 * `keys` object store under the `"identity"` key.  It is never written to
 * localStorage/sessionStorage, never sent over the network, and never placed
 * in React state.
 */
import type { EcdhIdentity } from "./ecdh";

const DB_NAME = "chat-e2ee";
const DB_VERSION = 1;
const STORE_NAME = "keys";
const IDENTITY_KEY = "identity";

export interface StoredIdentity extends EcdhIdentity {
  readonly id: "identity";
  readonly createdAt: string;
  /**
   * Set only after the public key was accepted by the backend.  A record
   * without it is retried on the next mount (the private key is never
   * regenerated).
   */
  readonly uploadedAt?: string;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB 不可用，无法保存端到端加密身份密钥。"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("无法打开 IndexedDB。"));
    request.onblocked = () =>
      reject(new Error("IndexedDB 被其他标签页阻塞，请关闭其他页面后重试。"));
  });
}

export async function loadIdentity(): Promise<StoredIdentity | null> {
  const database = await openDatabase();
  try {
    return await new Promise<StoredIdentity | null>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const request: IDBRequest<StoredIdentity | undefined> =
        store.get(IDENTITY_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () =>
        reject(request.error ?? new Error("读取身份密钥失败。"));
    });
  } finally {
    database.close();
  }
}

export async function saveIdentity(identity: StoredIdentity): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      try {
        store.put(identity, IDENTITY_KEY);
      } catch (error) {
        reject(
          error instanceof Error
            ? error
            : new Error("写入身份密钥失败。"),
        );
        return;
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("写入身份密钥失败。"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("写入身份密钥事务已中止。"));
    });
  } finally {
    database.close();
  }
}

export async function markIdentityUploaded(
  uploadedAt: string = new Date().toISOString(),
): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request: IDBRequest<StoredIdentity | undefined> =
        store.get(IDENTITY_KEY);

      request.onsuccess = () => {
        const record = request.result;
        if (record) {
          store.put({ ...record, uploadedAt }, IDENTITY_KEY);
        }
      };
      request.onerror = () =>
        reject(request.error ?? new Error("读取身份密钥失败。"));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("更新身份密钥失败。"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("更新身份密钥事务已中止。"));
    });
  } finally {
    database.close();
  }
}

/**
 * DANGER: destroys the only copy of the identity private key and therefore
 * makes existing encrypted history unreadable.  Intended for tests/account
 * reset only; the UI must never call this on normal logout.
 */
export async function clearIdentity(): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(IDENTITY_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("删除身份密钥失败。"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("删除身份密钥事务已中止。"));
    });
  } finally {
    database.close();
  }
}
