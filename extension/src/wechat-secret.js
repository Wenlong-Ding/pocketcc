const STORE = 'keys';
const KEY = 'wechat-app-secret';
const ALGORITHM = 'AES-GCM';

function openVault() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pocketcc.wechat.secrets', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function readKey(db, candidate) {
  return new Promise((resolve, reject) => {
    const transaction = candidate
      ? db.transaction(STORE, 'readwrite', { durability: 'strict' })
      : db.transaction(STORE, 'readonly');
    const store = transaction.objectStore(STORE);
    const request = store.get(KEY);
    let key;
    request.onsuccess = () => {
      key = request.result;
      if (!key && candidate) {
        key = candidate;
        store.add(key, KEY);
      }
    };
    transaction.onabort = () =>
      reject(transaction.error || new Error('WeChat vault write aborted'));
    transaction.oncomplete = () => resolve(key);
  });
}

async function secretKey(create) {
  const db = await openVault();
  try {
    const stored = await readKey(db);
    if (stored) return stored;
    if (!create) throw new Error('WeChat vault key unavailable');

    const candidate = await crypto.subtle.generateKey({ name: ALGORITHM, length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    // 生成密钥期间其他请求可能已写入。写事务内重新读取，所有请求使用同一把已落盘的密钥。
    return await readKey(db, candidate);
  } finally {
    db.close();
  }
}

function params(iv, uid, appId) {
  return {
    name: ALGORITHM,
    iv,
    additionalData: new TextEncoder().encode(JSON.stringify([uid, appId])),
  };
}

/** 扩展存储只保存密文，密钥留在扩展自己的 IndexedDB 中。 */
export async function encryptWechatSecret(secret, uid, appId) {
  const key = await secretKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    params(iv, uid, appId),
    key,
    new TextEncoder().encode(secret),
  );
  return { iv: Array.from(iv), ciphertext: Array.from(new Uint8Array(ciphertext)) };
}

export async function decryptWechatSecret(record, uid, appId) {
  const key = await secretKey(false);
  const plaintext = await crypto.subtle.decrypt(
    params(new Uint8Array(record.iv), uid, appId),
    key,
    new Uint8Array(record.ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}
