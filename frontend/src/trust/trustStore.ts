/**
 * IndexedDB trust records for peer public-key fingerprints.
 *
 * Only the formatted fingerprint and trustedAt timestamp are stored.  The
 * public key itself is never persisted here: trust must be based on the key
 * the user actually compared, not on a server-supplied "verified" value.
 */
const DB_NAME = "chat-e2ee-trust";
const DB_VERSION = 1;
const STORE_NAME = "trusted-peers";

export interface TrustedPeer {
  fingerprint: string;
  trustedAt: string;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB 不可用，无法保存安全码信任记录。"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        // Out-of-line key: peerUserId -> { fingerprint, trustedAt }.
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("无法打开安全码信任记录。"));
    request.onblocked = () =>
      reject(new Error("安全码信任记录被其他标签页阻塞，请关闭其他页面后重试。"));
  });
}

function readTrustedPeer(
  database: IDBDatabase,
  peerUserId: number,
): Promise<TrustedPeer | null> {
  return new Promise<TrustedPeer | null>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request: IDBRequest<TrustedPeer | undefined> = transaction
      .objectStore(STORE_NAME)
      .get(peerUserId);
    request.onsuccess = () => {
      const value = request.result;
      if (
        value === undefined ||
        typeof value.fingerprint !== "string" ||
        typeof value.trustedAt !== "string"
      ) {
        resolve(null);
        return;
      }
      resolve({ fingerprint: value.fingerprint, trustedAt: value.trustedAt });
    };
    request.onerror = () =>
      reject(request.error ?? new Error("读取安全码信任记录失败。"));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("读取安全码信任记录失败。"));
  });
}

export async function getTrustedPeer(
  peerUserId: number,
): Promise<TrustedPeer | null> {
  const database = await openDatabase();
  try {
    return await readTrustedPeer(database, peerUserId);
  } finally {
    database.close();
  }
}

export async function setTrustedPeer(
  peerUserId: number,
  fingerprint: string,
): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const record: TrustedPeer = {
        fingerprint,
        trustedAt: new Date().toISOString(),
      };
      transaction.objectStore(STORE_NAME).put(record, peerUserId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("保存安全码信任记录失败。"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("保存安全码信任记录事务已中止。"));
    });
  } finally {
    database.close();
  }
}

export async function removeTrustedPeer(peerUserId: number): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(peerUserId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("删除安全码信任记录失败。"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("删除安全码信任记录事务已中止。"));
    });
  } finally {
    database.close();
  }
}
