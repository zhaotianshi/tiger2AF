const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CACHE_AGE = 7 * 24 * 60 * 60 * 1000;
const CACHE_STORE = 'vaults';

export function toBase64(bytes) {
  let text = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    text += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(text);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export function createSalt() {
  return toBase64(crypto.getRandomValues(new Uint8Array(16)));
}

export async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'PBKDF2', salt: fromBase64(salt), iterations: 600000, hash: 'SHA-256',
  }, material, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function exportKey(key) {
  return toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

export function importKey(raw) {
  return crypto.subtle.importKey('raw', fromBase64(raw), 'AES-GCM', true, ['encrypt', 'decrypt']);
}

export async function encrypt(entries, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(entries))));
  const combined = new Uint8Array(iv.length + data.length);
  combined.set(iv);
  combined.set(data, iv.length);
  return toBase64(combined);
}

export async function decrypt(value, key) {
  const bytes = fromBase64(value);
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  return JSON.parse(decoder.decode(data));
}

export function normalizeSecret(value) {
  return value.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const totpKeys = new Map();

export function clearTotpKeys() {
  totpKeys.clear();
}

export function importTotpKey(secret) {
  if (!/^[A-Z2-7]{2,1024}$/.test(secret) || [1, 3, 6].includes(secret.length % 8)) {
    throw new Error('Invalid Base32 secret');
  }

  const bytes = new Uint8Array(Math.floor(secret.length * 5 / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of secret) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = buffer >> bits;
    }
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
}

export async function totpFromKey(key, time) {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(time / 30000)));
  const signature = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = signature.getUint8(signature.byteLength - 1) & 0x0f;
  return String((signature.getUint32(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export async function generateTOTP(secret, time) {
  if (!totpKeys.has(secret)) totpKeys.set(secret, importTotpKey(secret));
  return totpFromKey(await totpKeys.get(secret), time);
}

let database;
function vaultCache() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('tiger2af-cache', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(CACHE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

export async function readCache(accountId) {
  try {
    const db = await vaultCache();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(CACHE_STORE).objectStore(CACHE_STORE).get(accountId);
      request.onsuccess = () => {
        const record = request.result;
        resolve(record && (record.dirty || Date.now() - record.cachedAt < CACHE_AGE) ? record : null);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

export async function writeCache(accountId, record) {
  try {
    const db = await vaultCache();
    return await new Promise((resolve) => {
      const tx = db.transaction(CACHE_STORE, 'readwrite');
      tx.objectStore(CACHE_STORE).put({ ...record, cachedAt: Date.now() }, accountId);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function api(path, options) {
  const response = await fetch('/api/' + path, { ...options, cache: 'no-store' });
  if (!response.ok) throw Object.assign(new Error('API request failed'), { status: response.status });
  return response.status === 204 ? null : response.json();
}

export async function readVault(account) {
  const result = await api('data', { headers: { 'X-Vault-Account': account.id } });
  return result.vault;
}

export async function writeVault(account, record) {
  const result = await api('data', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Vault-Account': account.id },
    body: JSON.stringify({ data: record.data, salt: record.salt, revision: record.revision }),
  });
  return result.vault;
}
