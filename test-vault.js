// Tests for the vault import/export helpers.
// Run: node test-vault.js

import { generateIdentity, identityToRecipient, armor } from './age-bundle.js';
import {
  buildKeyExport,
  buildVaultExport,
  decryptBytesWithPassword,
  decryptTextWithPassword,
  encryptTextWithPassword,
  isAgeArmored,
  isValidRecipient,
  normalizeAgeArmor,
  parseImportedPayload,
} from './vault.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const identity1 = await generateIdentity();
  const recipient1 = await identityToRecipient(identity1);
  const identity2 = await generateIdentity();
  const recipient2 = await identityToRecipient(identity2);

  const ownKeys = [
    { name: 'Eigener Schlüssel', privateKey: identity1, publicKey: recipient1 },
    { name: 'Zweiter Schlüssel', privateKey: identity2, publicKey: recipient2 },
  ];
  const foreignKeys = [{ name: 'Bob', publicKey: recipient2 }];

  // Vault roundtrip with password protection.
  const vault = buildVaultExport(ownKeys, foreignKeys);
  const protectedVault = await encryptTextWithPassword(JSON.stringify(vault), 'correct horse battery staple');
  assert(isAgeArmored(protectedVault), 'encrypted export should be armored');

  const decrypted = await decryptTextWithPassword(protectedVault, 'correct horse battery staple');
  const parsedVault = await parseImportedPayload(JSON.parse(decrypted));
  assert(parsedVault.kind === 'vault', 'expected a vault import');
  assert(parsedVault.ownKeys.length === 2, 'expected two own keys');
  assert(parsedVault.foreignKeys.length === 1, 'expected one foreign key');
  assert(parsedVault.ownKeys[0].privateKey === identity1, 'private key mismatch');
  assert(parsedVault.foreignKeys[0].publicKey === recipient2, 'foreign key mismatch');

  // Binary (non-armored) age file import.
  const binary = armor.decode(protectedVault);
  const binaryText = await decryptBytesWithPassword(binary, 'correct horse battery staple');
  assert(JSON.parse(binaryText).format === 'mage-vault', 'binary decryption failed');

  // Wrong password must fail.
  let wrongPasswordFailed = false;
  try {
    await decryptTextWithPassword(protectedVault, 'wrong password');
  } catch {
    wrongPasswordFailed = true;
  }
  assert(wrongPasswordFailed, 'wrong password should fail');

  // Single own key export/import.
  const ownExport = buildKeyExport(ownKeys[0], 'own');
  const parsedOwn = await parseImportedPayload(ownExport);
  assert(parsedOwn.kind === 'key' && parsedOwn.type === 'own', 'expected an own key import');
  assert(parsedOwn.key.publicKey === recipient1, 'own key public key mismatch');

  // Single foreign key export/import.
  const foreignExport = buildKeyExport(foreignKeys[0], 'foreign');
  const parsedForeign = await parseImportedPayload(foreignExport);
  assert(parsedForeign.kind === 'key' && parsedForeign.type === 'foreign', 'expected a foreign key import');
  assert(parsedForeign.key.name === 'Bob', 'foreign key name mismatch');

  // Missing public key is derived from the private key.
  const withoutPublicKey = { ...ownExport };
  delete withoutPublicKey.publicKey;
  const derived = await parseImportedPayload(withoutPublicKey);
  assert(derived.key.publicKey === recipient1, 'public key was not derived');

  // A public key that does not match the private key is rejected.
  let mismatchedKeyFailed = false;
  try {
    await parseImportedPayload({ ...ownExport, publicKey: recipient2 });
  } catch {
    mismatchedKeyFailed = true;
  }
  assert(mismatchedKeyFailed, 'mismatched public key should be rejected');

  assert(isValidRecipient(recipient1), 'valid recipient should be accepted');
  assert(!isValidRecipient('age1invalid'), 'malformed recipient should be rejected');

  // JSON-escaped armor is normalized.
  const escaped = JSON.stringify(protectedVault);
  assert(normalizeAgeArmor(escaped) === protectedVault, 'escaped armor should be normalized');

  // Invalid payloads are rejected.
  let invalidFailed = false;
  try {
    await parseImportedPayload({ hello: 'world' });
  } catch {
    invalidFailed = true;
  }
  assert(invalidFailed, 'unknown format should be rejected');

  let invalidKeyFailed = false;
  try {
    await parseImportedPayload({ format: 'mage-key', type: 'foreign', name: 'X', publicKey: 'nope' });
  } catch {
    invalidKeyFailed = true;
  }
  assert(invalidKeyFailed, 'invalid public key should be rejected');

  console.log('vault tests ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
