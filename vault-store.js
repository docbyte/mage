const STORAGE_KEY = 'encryptedVault';
const FORMAT = 'mage-local-vault';
const VERSION = 1;

const PBKDF2_ITERATIONS = 600000;
const MIN_ITERATIONS = 100000;
const MAX_ITERATIONS = 5000000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export const MIN_PASSWORD_LENGTH = 8;

let sessionKey = null;
let sessionSalt = null;
let sessionIterations = null;

export function isVaultUnlocked() {
  return sessionKey !== null;
}

export async function vaultExists() {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return Boolean(stored[STORAGE_KEY]);
}

/**
 * Creates a new encrypted vault and removes the legacy plaintext key arrays.
 */
export async function createVault(password, ownKeys = [], foreignKeys = []) {
  validatePassword(password);

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const key = await deriveVaultKey(password, salt, PBKDF2_ITERATIONS);
  const envelope = await sealVault(key, { ownKeys, foreignKeys }, salt, PBKDF2_ITERATIONS);

  await browser.storage.local.set({ [STORAGE_KEY]: envelope });
  await browser.storage.local.remove(['ownKeys', 'foreignKeys']);

  rememberSession(key, salt, PBKDF2_ITERATIONS);
  return { ownKeys, foreignKeys };
}

/**
 * Decrypts the stored vault with the given password and keeps the derived key
 * in memory for subsequent saves.
 */
export async function unlockVault(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Bitte ein Passwort eingeben.');
  }

  const envelope = await readEnvelope();
  if (!envelope) throw new Error('Es ist noch kein verschlüsselter Vault vorhanden.');

  const { key, salt, iterations, data } = await openEnvelope(envelope, password);
  rememberSession(key, salt, iterations);
  return data;
}

/**
 * Verifies the current password, re-encrypts the vault with a new password
 * (and a fresh salt) and updates the in-memory session key.
 */
export async function changeVaultPassword(currentPassword, newPassword) {
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    throw new Error('Bitte das aktuelle Passwort eingeben.');
  }
  validatePassword(newPassword);

  const envelope = await readEnvelope();
  if (!envelope) throw new Error('Es ist noch kein verschlüsselter Vault vorhanden.');

  let opened;
  try {
    opened = await openEnvelope(envelope, currentPassword);
  } catch {
    throw new Error('Das aktuelle Passwort ist falsch oder der Vault ist beschädigt.');
  }

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const key = await deriveVaultKey(newPassword, salt, PBKDF2_ITERATIONS);
  const newEnvelope = await sealVault(key, opened.data, salt, PBKDF2_ITERATIONS);

  await browser.storage.local.set({ [STORAGE_KEY]: newEnvelope });
  await browser.storage.local.remove(['ownKeys', 'foreignKeys']);

  rememberSession(key, salt, PBKDF2_ITERATIONS);
  return opened.data;
}

/**
 * Re-encrypts the in-memory keys with the key derived at unlock/setup time.
 */
export async function saveVault(ownKeys, foreignKeys) {
  if (!sessionKey || !sessionSalt || !sessionIterations) {
    throw new Error('Der Vault ist gesperrt.');
  }
  const envelope = await sealVault(
    sessionKey,
    { ownKeys, foreignKeys },
    sessionSalt,
    sessionIterations
  );
  await browser.storage.local.set({ [STORAGE_KEY]: envelope });
}

export function lockVault() {
  sessionKey = null;
  sessionSalt = null;
  sessionIterations = null;
}

function rememberSession(key, salt, iterations) {
  sessionKey = key;
  sessionSalt = salt;
  sessionIterations = iterations;
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein.`);
  }
}

async function deriveVaultKey(password, salt, iterations) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function sealVault(key, data, salt, iterations) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );

  return {
    format: FORMAT,
    version: VERSION,
    kdf: {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations,
      salt: bytesToBase64(salt),
    },
    cipher: {
      name: 'AES-GCM',
      iv: bytesToBase64(iv),
    },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    updatedAt: new Date().toISOString(),
  };
}

async function readEnvelope() {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY] ?? null;
}

async function openEnvelope(envelope, password) {
  const { salt, iterations, iv, ciphertext } = validateEnvelope(envelope);
  const key = await deriveVaultKey(password, salt, iterations);

  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
  } catch {
    throw new Error('Falsches Passwort oder beschädigter Vault.');
  }

  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw new Error('Der Vault konnte nicht gelesen werden.');
  }

  return { key, salt, iterations, data: normalizeVaultData(data) };
}

function validateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Der Vault ist beschädigt.');
  }
  if (envelope.format !== FORMAT || envelope.version !== VERSION) {
    throw new Error('Unbekanntes Vault-Format.');
  }
  if (
    envelope.kdf?.name !== 'PBKDF2' ||
    envelope.kdf?.hash !== 'SHA-256' ||
    envelope.cipher?.name !== 'AES-GCM'
  ) {
    throw new Error('Der Vault verwendet ein nicht unterstütztes Verfahren.');
  }

  const iterations = Number(envelope.kdf.iterations);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_ITERATIONS ||
    iterations > MAX_ITERATIONS
  ) {
    throw new Error('Der Vault ist beschädigt.');
  }

  const salt = decodeBase64(envelope.kdf.salt);
  const iv = decodeBase64(envelope.cipher.iv);
  const ciphertext = decodeBase64(envelope.ciphertext);

  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || ciphertext.length === 0) {
    throw new Error('Der Vault ist beschädigt.');
  }

  return { salt, iterations, iv, ciphertext };
}

function normalizeVaultData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Der Vault enthält ungültige Daten.');
  }
  return {
    ownKeys: Array.isArray(data.ownKeys) ? data.ownKeys : [],
    foreignKeys: Array.isArray(data.foreignKeys) ? data.foreignKeys : [],
  };
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Der Vault ist beschädigt.');
  }
  try {
    return base64ToBytes(value);
  } catch {
    throw new Error('Der Vault ist beschädigt.');
  }
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
