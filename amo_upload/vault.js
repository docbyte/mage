import { Decrypter, Encrypter, armor, identityToRecipient } from './age-bundle.js';

export const VAULT_FORMAT = 'mage-vault';
export const KEY_FORMAT = 'mage-key';
export const FORMAT_VERSION = 1;

const ARMOR_BEGIN = '-----BEGIN AGE ENCRYPTED FILE-----';

/**
 * Returns true if the given text looks like an ASCII-armored age file.
 */
export function isAgeArmored(text) {
  return normalizeAgeArmor(text).startsWith(ARMOR_BEGIN);
}

/**
 * Normalizes armored input that may have been copied as a JSON string or with
 * escaped newlines. Shared by message decryption and encrypted imports.
 */
export function normalizeAgeArmor(text) {
  let normalized = String(text ?? '').trim();
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    try {
      normalized = JSON.parse(normalized);
    } catch {
      // ignore; we'll try other normalizations below
    }
  }
  if (!normalized.includes('\n') && normalized.includes('\\n')) {
    normalized = normalized.replace(/\\n/g, '\n');
  }
  return normalized.replace(/\r\n/g, '\n');
}

/**
 * Returns true if the given string is a supported age recipient.
 */
export function isValidRecipient(publicKey) {
  const value = normalizeText(publicKey);
  if (!value.startsWith('age1')) return false;
  try {
    new Encrypter().addRecipient(value);
    return true;
  } catch {
    return false;
  }
}

export function buildVaultExport(ownKeys, foreignKeys) {
  return {
    format: VAULT_FORMAT,
    version: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    ownKeys: ownKeys.map(({ name, privateKey, publicKey }) => ({ name, privateKey, publicKey })),
    foreignKeys: foreignKeys.map(({ name, publicKey }) => ({ name, publicKey })),
  };
}

export function buildKeyExport(key, type) {
  if (type === 'own') {
    return {
      format: KEY_FORMAT,
      version: FORMAT_VERSION,
      type: 'own',
      exportedAt: new Date().toISOString(),
      name: key.name,
      privateKey: key.privateKey,
      publicKey: key.publicKey,
    };
  }
  return {
    format: KEY_FORMAT,
    version: FORMAT_VERSION,
    type: 'foreign',
    exportedAt: new Date().toISOString(),
    name: key.name,
    publicKey: key.publicKey,
  };
}

/**
 * Encrypts text with an age passphrase and returns an ASCII-armored string.
 */
export async function encryptTextWithPassword(text, password) {
  const encrypter = new Encrypter();
  encrypter.setPassphrase(password);
  const ciphertext = await encrypter.encrypt(String(text));
  return armor.encode(ciphertext);
}

/**
 * Decrypts an ASCII-armored age file using a passphrase.
 */
export async function decryptTextWithPassword(armoredText, password) {
  const decrypter = new Decrypter();
  decrypter.addPassphrase(password);
  const ciphertext = armor.decode(normalizeAgeArmor(armoredText));
  return await decrypter.decrypt(ciphertext, 'text');
}

/**
 * Decrypts a binary age file using a passphrase.
 */
export async function decryptBytesWithPassword(bytes, password) {
  const decrypter = new Decrypter();
  decrypter.addPassphrase(password);
  return await decrypter.decrypt(bytes, 'text');
}

/**
 * Parses and validates an imported vault or single-key payload.
 *
 * @returns {Promise<{kind: 'vault', ownKeys: Array, foreignKeys: Array} |
 *   {kind: 'key', type: 'own'|'foreign', key: object}>}
 */
export async function parseImportedPayload(parsed) {
  const data = requireObject(parsed, 'Die Importdaten haben ein unbekanntes Format.');

  if (data.format === KEY_FORMAT) {
    const type = data.type === 'own' || data.type === 'foreign'
      ? data.type
      : (data.privateKey ? 'own' : 'foreign');
    const key = type === 'own'
      ? await normalizeOwnKey(data, 0)
      : normalizeForeignKey(data, 0);
    return { kind: 'key', type, key };
  }

  if (
    data.format === VAULT_FORMAT ||
    Array.isArray(data.ownKeys) ||
    Array.isArray(data.foreignKeys)
  ) {
    const rawOwn = data.ownKeys ?? [];
    const rawForeign = data.foreignKeys ?? [];
    if (!Array.isArray(rawOwn) || !Array.isArray(rawForeign)) {
      throw new Error('Die Importdaten enthalten ungültige Schlüssellisten.');
    }

    const ownKeys = [];
    for (let index = 0; index < rawOwn.length; index += 1) {
      ownKeys.push(await normalizeOwnKey(rawOwn[index], index));
    }
    const foreignKeys = rawForeign.map((key, index) => normalizeForeignKey(key, index));

    if (ownKeys.length === 0 && foreignKeys.length === 0) {
      throw new Error('Der Vault enthält keine Schlüssel.');
    }
    return { kind: 'vault', ownKeys, foreignKeys };
  }

  throw new Error(
    'Unbekanntes Importformat. Erwartet wird ein von Mage exportierter Vault oder Schlüssel.'
  );
}

function requireObject(value, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(message);
  }
  return value;
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

async function normalizeOwnKey(raw, index) {
  const key = requireObject(raw, `Eigener Schlüssel #${index + 1} ist ungültig.`);
  const name = normalizeText(key.name) || `Importierter Schlüssel ${index + 1}`;
  const privateKey = normalizeText(key.privateKey);
  if (!privateKey.startsWith('AGE-SECRET-KEY-')) {
    throw new Error(`Eigener Schlüssel "${name}" enthält keinen gültigen privaten Schlüssel.`);
  }

  let derivedPublicKey;
  try {
    derivedPublicKey = await identityToRecipient(privateKey);
  } catch (err) {
    throw new Error(`Privater Schlüssel von "${name}" ist ungültig: ${err.message}`);
  }

  const importedPublicKey = normalizeText(key.publicKey);
  if (importedPublicKey && importedPublicKey !== derivedPublicKey) {
    throw new Error(`Der Public Key von "${name}" passt nicht zum privaten Schlüssel.`);
  }

  return { name, privateKey, publicKey: derivedPublicKey };
}

function normalizeForeignKey(raw, index) {
  const key = requireObject(raw, `Fremder Schlüssel #${index + 1} ist ungültig.`);
  const name = normalizeText(key.name) || `Importierter fremder Schlüssel ${index + 1}`;
  const publicKey = normalizeText(key.publicKey);
  if (!isValidRecipient(publicKey)) {
    throw new Error(`Fremder Schlüssel "${name}" enthält keinen gültigen Public Key.`);
  }
  return { name, publicKey };
}
