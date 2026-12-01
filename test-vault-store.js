// Tests for the encrypted local vault storage.
// Run: node test-vault-store.js

const store = {};

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

globalThis.browser = {
  storage: {
    local: {
      async get(keys) {
        if (keys == null) return clone(store);
        if (typeof keys === 'string') return { [keys]: clone(store[keys]) };
        if (Array.isArray(keys)) {
          const result = {};
          for (const key of keys) result[key] = clone(store[key]);
          return result;
        }
        const result = {};
        for (const [key, fallback] of Object.entries(keys)) {
          result[key] = store[key] === undefined ? clone(fallback) : clone(store[key]);
        }
        return result;
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) {
          store[key] = clone(value);
        }
      },
      async remove(keys) {
        const list = typeof keys === 'string' ? [keys] : keys;
        for (const key of list) delete store[key];
      },
    },
  },
};

const {
  changeVaultPassword,
  createVault,
  isVaultUnlocked,
  lockVault,
  MIN_PASSWORD_LENGTH,
  saveVault,
  unlockVault,
  vaultExists,
} = await import('./vault-store.js');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, message) {
  let failed = false;
  try {
    await action();
  } catch {
    failed = true;
  }
  assert(failed, message);
}

async function main() {
  assert(!(await vaultExists()), 'no vault should exist initially');

  const ownKeys = [{ name: 'Alice', privateKey: 'AGE-SECRET-KEY-1TEST', publicKey: 'age1test' }];
  const foreignKeys = [{ name: 'Bob', publicKey: 'age1bob' }];
  store.ownKeys = ownKeys;
  store.foreignKeys = foreignKeys;

  const password = 'test-password-123';
  await createVault(password, ownKeys, foreignKeys);

  const envelope = store.encryptedVault;
  assert(envelope, 'encrypted vault should be stored');
  assert(envelope.format === 'mage-local-vault', 'unexpected envelope format');
  assert(envelope.version === 1, 'unexpected envelope version');
  assert(envelope.kdf.iterations === 600000, 'unexpected KDF iterations');
  assert(store.ownKeys === undefined && store.foreignKeys === undefined, 'legacy plaintext keys were not removed');
  assert(!JSON.stringify(envelope).includes('AGE-SECRET-KEY'), 'private key leaked into the envelope');
  assert(!JSON.stringify(envelope).includes('Alice'), 'key name leaked into the envelope');
  assert(await vaultExists(), 'vault should exist after creation');
  assert(isVaultUnlocked(), 'vault should be unlocked after creation');

  lockVault();
  assert(!isVaultUnlocked(), 'vault should be locked');
  await expectReject(() => saveVault(ownKeys, foreignKeys), 'saving while locked should fail');

  await expectReject(() => unlockVault('wrong-password'), 'wrong password should fail');
  assert(!isVaultUnlocked(), 'vault should remain locked after a wrong password');

  const unlocked = await unlockVault(password);
  assert(unlocked.ownKeys.length === 1 && unlocked.ownKeys[0].name === 'Alice', 'own keys mismatch');
  assert(unlocked.foreignKeys.length === 1 && unlocked.foreignKeys[0].name === 'Bob', 'foreign keys mismatch');
  assert(isVaultUnlocked(), 'vault should be unlocked');

  const updatedOwn = [...ownKeys, { name: 'Carol', privateKey: 'AGE-SECRET-KEY-1CAROL', publicKey: 'age1carol' }];
  await saveVault(updatedOwn, foreignKeys);
  assert(store.encryptedVault.cipher.iv !== envelope.cipher.iv, 'a new IV should be used for each save');

  lockVault();
  const reloaded = await unlockVault(password);
  assert(reloaded.ownKeys.length === 2, 'updated keys were not persisted');

  // Changing the password requires the current password.
  const newPassword = 'new-password-456';
  await expectReject(
    () => changeVaultPassword('wrong-password', newPassword),
    'changing the password with a wrong current password should fail'
  );
  const oldPasswordStillWorks = await unlockVault(password);
  assert(oldPasswordStillWorks.ownKeys.length === 2, 'old password should still work after a failed change');

  const saltBeforeChange = store.encryptedVault.kdf.salt;
  const changed = await changeVaultPassword(password, newPassword);
  assert(changed.ownKeys.length === 2, 'keys should survive the password change');
  assert(store.encryptedVault.kdf.salt !== saltBeforeChange, 'a new salt should be used after changing the password');
  assert(isVaultUnlocked(), 'vault should remain unlocked after changing the password');

  // Saves after the change must use the new session key.
  const changedOwn = [
    ...changed.ownKeys,
    { name: 'Dave', privateKey: 'AGE-SECRET-KEY-1DAVE', publicKey: 'age1dave' },
  ];
  await saveVault(changedOwn, changed.foreignKeys);
  lockVault();
  await expectReject(() => unlockVault(password), 'old password should fail after the change');
  const afterChange = await unlockVault(newPassword);
  assert(afterChange.ownKeys.length === 3, 'keys saved after the change were not encrypted with the new key');
  assert(afterChange.ownKeys.some(key => key.name === 'Dave'), 'new key missing after password change');

  await expectReject(
    () => changeVaultPassword(newPassword, 'short'),
    'a too-short new password should be rejected'
  );

  // Tampering with the ciphertext must be detected.
  const original = structuredClone(store.encryptedVault);
  const tampered = structuredClone(store.encryptedVault);
  tampered.ciphertext = (tampered.ciphertext[0] === 'A' ? 'B' : 'A') + tampered.ciphertext.slice(1);
  store.encryptedVault = tampered;
  lockVault();
  await expectReject(() => unlockVault(newPassword), 'tampered ciphertext should fail');
  store.encryptedVault = original;

  // A too-short password is rejected.
  await expectReject(() => createVault('short', [], []), 'short password should be rejected');
  assert(MIN_PASSWORD_LENGTH === 8, 'unexpected minimum password length');

  // A second vault with the same password uses a different salt and ciphertext.
  delete store.encryptedVault;
  await createVault(password, [], []);
  assert(store.encryptedVault.kdf.salt !== envelope.kdf.salt, 'a new salt should be used for a new vault');

  console.log('vault-store tests ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
