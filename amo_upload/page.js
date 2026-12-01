import { generateIdentity, identityToRecipient, Encrypter, Decrypter, armor } from './age-bundle.js';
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
import {
  changeVaultPassword,
  createVault,
  isVaultUnlocked,
  lockVault,
  MIN_PASSWORD_LENGTH,
  saveVault,
  unlockVault,
  vaultExists,
} from './vault-store.js';

let ownKeys = [];
let foreignKeys = [];
let toastTimer = null;

let pendingSetupKeys = null;
let pendingLegacyKeys = null;
let vaultMode = 'unlock';
let vaultBusy = false;

// Remember inputs received from the context menu so a storage event can't
// apply the same selection twice.
const handledInputIds = new Set();

const THEME_KEY = 'mage-theme';
const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');

document.addEventListener('DOMContentLoaded', () => {
  bindEventListeners();
  initTheme();
  initVersion();
  watchPendingInput();

  initVault().catch(err => {
    console.error('Error initializing vault:', err);
    alert('Vault konnte nicht initialisiert werden: ' + errorMessage(err));
  });
});

function bindEventListeners() {
  document.getElementById('themeToggle').addEventListener('click', toggleTheme);
  document.getElementById('changeVaultPassword').addEventListener('click', () => {
    showVaultDialog('change');
  });
  document.getElementById('lockVault').addEventListener('click', handleLockVault);
  document.getElementById('vaultSubmit').addEventListener('click', handleVaultSubmit);
  document.getElementById('vaultCancel').addEventListener('click', closeVaultDialog);

  const vaultDialog = document.getElementById('vaultDialog');
  vaultDialog.addEventListener('cancel', event => {
    // Unlock and first-time setup must not be dismissed.
    if (vaultMode === 'change' && !vaultBusy) return;
    event.preventDefault();
  });
  vaultDialog.addEventListener('close', () => {
    clearVaultPasswordFields();
  });
  for (const id of ['vaultPassword', 'vaultPasswordNew', 'vaultPasswordConfirm']) {
    document.getElementById(id).addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleVaultSubmit();
      }
    });
  }

  document.getElementById('generateKey').addEventListener('click', generateKeyPairHandler);
  document.getElementById('copyPublicKey').addEventListener('click', copyPublicKey);
  document.getElementById('deleteOwnKey').addEventListener('click', deleteOwnKey);
  document.getElementById('exportOwnKey').addEventListener('click', exportSelectedOwnKey);
  document.getElementById('saveForeignKey').addEventListener('click', saveForeignKey);
  document.getElementById('deleteForeignKey').addEventListener('click', deleteForeignKey);
  document.getElementById('exportForeignKey').addEventListener('click', exportSelectedForeignKey);
  document.getElementById('encrypt').addEventListener('click', encryptMessage);
  document.getElementById('decrypt').addEventListener('click', decryptMessage);

  document.getElementById('exportVault').addEventListener('click', exportVault);
  document.getElementById('importFileButton').addEventListener('click', () => {
    document.getElementById('importFile').click();
  });
  document.getElementById('importFile').addEventListener('change', handleImportFileChange);
  document.getElementById('importTextButton').addEventListener('click', () => {
    const text = document.getElementById('importText').value;
    runImport(() => importFromText(text));
  });
}

async function initVault() {
  const [exists, legacy] = await Promise.all([
    vaultExists(),
    browser.storage.local.get(['ownKeys', 'foreignKeys']),
  ]);

  const legacyKeys = {
    ownKeys: Array.isArray(legacy.ownKeys) ? legacy.ownKeys : [],
    foreignKeys: Array.isArray(legacy.foreignKeys) ? legacy.foreignKeys : [],
  };

  if (exists) {
    pendingLegacyKeys = legacyKeys;
    showVaultDialog('unlock');
  } else {
    pendingSetupKeys = legacyKeys;
    showVaultDialog('setup');
  }
}

async function saveKeys() {
  if (!isVaultUnlocked()) {
    throw new Error('Der Vault ist gesperrt.');
  }
  await saveVault(ownKeys, foreignKeys);
}

function showVaultDialog(mode) {
  vaultMode = mode;
  const isSetup = mode === 'setup';
  const isChange = mode === 'change';
  const dialog = document.getElementById('vaultDialog');
  const hasPendingKeys = pendingSetupKeys !== null &&
    (pendingSetupKeys.ownKeys.length > 0 || pendingSetupKeys.foreignKeys.length > 0);

  document.getElementById('vaultDialogTitle').textContent = isSetup
    ? 'Vault-Passwort festlegen'
    : isChange
      ? 'Vault-Passwort ändern'
      : 'Vault entsperren';

  let description;
  if (isSetup) {
    description = hasPendingKeys
      ? 'Für den lokalen Vault gibt es noch kein Passwort. Deine vorhandenen Schlüssel werden jetzt mit einem neuen Passwort verschlüsselt.'
      : 'Lege ein Passwort fest, mit dem alle Schlüssel im lokalen Vault verschlüsselt werden.';
  } else if (isChange) {
    description = 'Bestätige dein aktuelles Passwort und lege ein neues fest. Andere geöffnete Mage-Tabs müssen danach neu geladen werden.';
  } else {
    description = 'Gib das Passwort ein, um den lokalen Vault zu entschlüsseln. Das Passwort kann nicht wiederhergestellt werden.';
  }
  document.getElementById('vaultDialogText').textContent = description;

  document.getElementById('vaultCurrentFields').hidden = isSetup;
  document.getElementById('vaultSetupFields').hidden = !isSetup && !isChange;
  document.getElementById('vaultCurrentLabel').textContent = isChange ? 'Aktuelles Passwort' : 'Passwort';
  document.getElementById('vaultNewHint').textContent = isChange
    ? 'Das neue Passwort schützt den lokalen Vault und kann nicht wiederhergestellt werden.'
    : 'Das Passwort schützt den lokalen Vault und kann nicht wiederhergestellt werden.';

  clearVaultPasswordFields();
  document.getElementById('vaultError').hidden = true;
  document.getElementById('vaultError').textContent = '';
  document.getElementById('vaultCancel').hidden = !isChange;
  setVaultBusy(false);

  if (!dialog.open) dialog.showModal();
  document.getElementById(isSetup ? 'vaultPasswordNew' : 'vaultPassword').focus();
}

function setVaultBusy(busy) {
  vaultBusy = busy;
  const submit = document.getElementById('vaultSubmit');
  submit.disabled = busy;
  document.getElementById('vaultCancel').disabled = busy;
  if (busy) {
    submit.textContent = vaultMode === 'setup'
      ? 'Verschlüsseln…'
      : vaultMode === 'change'
        ? 'Ändern…'
        : 'Entsperren…';
  } else {
    submit.textContent = vaultMode === 'setup'
      ? 'Vault verschlüsseln'
      : vaultMode === 'change'
        ? 'Passwort ändern'
        : 'Entsperren';
  }
}

function clearVaultPasswordFields() {
  for (const id of ['vaultPassword', 'vaultPasswordNew', 'vaultPasswordConfirm']) {
    const element = document.getElementById(id);
    if (element) element.value = '';
  }
}

function closeVaultDialog() {
  clearVaultPasswordFields();
  const dialog = document.getElementById('vaultDialog');
  if (dialog.open) dialog.close();
}

async function handleVaultSubmit() {
  if (vaultBusy) return;

  const isSetup = vaultMode === 'setup';
  const isChange = vaultMode === 'change';
  const errorEl = document.getElementById('vaultError');
  errorEl.hidden = true;
  errorEl.textContent = '';

  try {
    setVaultBusy(true);

    if (isSetup) {
      const password = document.getElementById('vaultPasswordNew').value;
      const confirmation = document.getElementById('vaultPasswordConfirm').value;
      if (password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein.`);
      }
      if (password !== confirmation) {
        throw new Error('Die Passwörter stimmen nicht überein.');
      }

      const keys = pendingSetupKeys ?? { ownKeys: [], foreignKeys: [] };
      await createVault(password, keys.ownKeys, keys.foreignKeys);
      ownKeys = keys.ownKeys;
      foreignKeys = keys.foreignKeys;
      pendingSetupKeys = null;
      await finishUnlock('Vault verschlüsselt und entsperrt.');
    } else if (isChange) {
      const currentPassword = document.getElementById('vaultPassword').value;
      const newPassword = document.getElementById('vaultPasswordNew').value;
      const confirmation = document.getElementById('vaultPasswordConfirm').value;

      if (!currentPassword) {
        throw new Error('Bitte das aktuelle Passwort eingeben.');
      }
      if (newPassword.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`Das neue Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein.`);
      }
      if (newPassword !== confirmation) {
        throw new Error('Die neuen Passwörter stimmen nicht überein.');
      }

      const data = await changeVaultPassword(currentPassword, newPassword);
      ownKeys = data.ownKeys;
      foreignKeys = data.foreignKeys;
      populateDropdowns();
      closeVaultDialog();
      showToast('Vault-Passwort geändert.');
    } else {
      const password = document.getElementById('vaultPassword').value;
      const data = await unlockVault(password);
      ownKeys = data.ownKeys;
      foreignKeys = data.foreignKeys;

      if (pendingLegacyKeys) {
        const merged = absorbLegacyKeys(pendingLegacyKeys);
        if (merged) await saveVault(ownKeys, foreignKeys);
        await browser.storage.local.remove(['ownKeys', 'foreignKeys']);
        pendingLegacyKeys = null;
      }

      await finishUnlock('Vault entsperrt.');
    }
  } catch (err) {
    console.error('Vault action failed:', err);
    const message = errorMessage(err);
    errorEl.textContent = message;
    errorEl.hidden = false;

    let inputId = 'vaultPassword';
    if (isSetup || (isChange && !message.includes('aktuelle Passwort'))) {
      inputId = 'vaultPasswordNew';
    }
    const input = document.getElementById(inputId);
    input.focus();
    if (inputId === 'vaultPassword') input.select();
  } finally {
    setVaultBusy(false);
  }
}

function absorbLegacyKeys(legacy) {
  let changed = false;

  for (const key of legacy.ownKeys) {
    if (!ownKeys.some(existing => existing.name === key.name)) {
      ownKeys.push(key);
      changed = true;
    }
  }
  for (const key of legacy.foreignKeys) {
    if (!foreignKeys.some(existing => existing.name === key.name)) {
      foreignKeys.push(key);
      changed = true;
    }
  }

  return changed;
}

async function finishUnlock(message) {
  clearVaultPasswordFields();
  populateDropdowns();
  document.getElementById('changeVaultPassword').hidden = false;
  document.getElementById('lockVault').hidden = false;
  const dialog = document.getElementById('vaultDialog');
  if (dialog.open) dialog.close();
  showToast(message);

  try {
    await consumePendingInput();
  } catch (err) {
    console.error('Error applying pending input after unlock:', err);
  }
}

function handleLockVault() {
  if (!isVaultUnlocked()) return;
  if (!confirm('Vault sperren? Entschlüsselte Inhalte werden aus der Ansicht entfernt.')) return;

  lockVault();
  ownKeys = [];
  foreignKeys = [];
  pendingLegacyKeys = null;
  populateDropdowns();
  clearSensitiveFields();
  document.getElementById('changeVaultPassword').hidden = true;
  document.getElementById('lockVault').hidden = true;
  showVaultDialog('unlock');
}

function clearSensitiveFields() {
  for (const id of [
    'message',
    'encryptedMessage',
    'decryptedMessage',
    'importText',
    'backupPassword',
    'importPasswordPrompt',
  ]) {
    const element = document.getElementById(id);
    if (element) element.value = '';
  }
}

function populateDropdowns() {
  const ownPublicSelect = document.getElementById('ownPublicKeys');
  const encryptSelect = document.getElementById('encryptKey');
  const decryptSelect = document.getElementById('decryptKey');
  const foreignSelect = document.getElementById('foreignKeys');

  populateSelect(ownPublicSelect, ownKeys);
  populateSelect(decryptSelect, ownKeys);
  populateSelect(encryptSelect, foreignKeys);
  populateSelect(foreignSelect, foreignKeys);
}

function populateSelect(select, keys) {
  const previousValue = select.value;
  select.innerHTML = '';
  keys.forEach((key, index) => {
    select.appendChild(new Option(key.name, index));
  });
  if (previousValue !== '' && Number(previousValue) < keys.length) {
    select.value = previousValue;
  }
}

async function generateKeyPairHandler() {
  console.log('Generate key button clicked');
  const name = document.getElementById('keyName').value.trim();
  if (!name) return alert('Name eingeben');
  try {
    const identity = await generateIdentity();
    const recipient = await identityToRecipient(identity);
    ownKeys.push({ name, privateKey: identity, publicKey: recipient });
    await saveKeys();
    populateDropdowns();
    alert('Schlüsselpaar generiert und gespeichert');
  } catch (err) {
    console.error('Error generating key pair:', err);
    alert('Fehler bei Schlüsselgenerierung: ' + errorMessage(err));
  }
}

function copyPublicKey() {
  const select = document.getElementById('ownPublicKeys');
  const index = select.value;
  if (index === '') return;
  navigator.clipboard.writeText(ownKeys[index].publicKey);
  alert('Public Key kopiert');
}

async function saveForeignKey() {
  console.log('Save foreign key button clicked');
  const name = document.getElementById('foreignName').value.trim();
  const publicKey = document.getElementById('foreignPublicKey').value.trim();
  if (!name || !publicKey) return alert('Name und Public Key eingeben');
  if (!isValidRecipient(publicKey)) {
    return alert('Das sieht nicht wie ein gültiger AGE Public Key aus (erwartet: age1…).');
  }
  try {
    foreignKeys.push({ name, publicKey });
    await saveKeys();
    populateDropdowns();
    alert('Fremder Public Key gespeichert');
  } catch (err) {
    console.error('Error saving foreign key:', err);
    alert('Fehler beim Speichern: ' + errorMessage(err));
  }
}

async function deleteOwnKey() {
  const select = document.getElementById('ownPublicKeys');
  const index = select.value;
  if (index === '') return alert('Keinen eigenen Schlüssel ausgewählt');
  const keyName = ownKeys[index]?.name;
  if (!confirm(`Schlüssel "${keyName}" wirklich löschen?`)) return;
  ownKeys.splice(index, 1);
  await saveKeys();
  populateDropdowns();
}

async function deleteForeignKey() {
  const select = document.getElementById('foreignKeys');
  const index = select.value;
  if (index === '') return alert('Keinen fremden Schlüssel ausgewählt');
  const keyName = foreignKeys[index]?.name;
  if (!confirm(`Fremden Schlüssel "${keyName}" wirklich löschen?`)) return;
  foreignKeys.splice(index, 1);
  await saveKeys();
  populateDropdowns();
}

function encryptMessage() {
  const message = document.getElementById('message').value;
  const select = document.getElementById('encryptKey');
  const index = select.value;
  if (!message || index === '') return alert('Nachricht und Schlüssel auswählen');
  console.log('Encrypting message:', message);
  const publicKey = foreignKeys[index].publicKey;
  console.log('Using public key:', publicKey);
  const encrypter = new Encrypter();
  encrypter.addRecipient(publicKey);
  encrypter.encrypt(message).then(encryptedBytes => {
    const encrypted = armor.encode(encryptedBytes);
    console.log('Encrypted result:', encrypted);
    navigator.clipboard.writeText(encrypted);
    alert('Verschlüsselte Nachricht kopiert');
  }).catch(err => {
    console.error('Encrypt error:', err);
    alert('Fehler bei Verschlüsselung: ' + errorMessage(err));
  });
}

function decryptMessage() {
  const encrypted = document.getElementById('encryptedMessage').value;
  const select = document.getElementById('decryptKey');
  const index = select.value;
  if (!encrypted || index === '') return alert('Verschlüsselte Nachricht und Schlüssel auswählen');
  console.log('Decrypting armored string:', JSON.stringify(encrypted));
  const privateKey = ownKeys[index].privateKey;
  // Don't log private keys.
  const decrypter = new Decrypter();
  decrypter.addIdentity(privateKey);
  // The age library's `decrypt()` expects the raw encrypted bytes, not the ASCII armor,
  // so decode the UI's armored text first.
  let ciphertext;
  try {
    ciphertext = armor.decode(normalizeAgeArmor(encrypted));
  } catch (err) {
    console.error('Armor decode error:', err);
    alert('Ungültiges AGE-Armor-Format: ' + errorMessage(err));
    return;
  }

  decrypter.decrypt(ciphertext, 'text').then(decrypted => {
    document.getElementById('decryptedMessage').value = decrypted;
  }).catch(err => {
    console.error('Decrypt error:', err);
    alert('Entschlüsselung fehlgeschlagen: ' + errorMessage(err));
  });
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

async function exportVault() {
  if (ownKeys.length === 0 && foreignKeys.length === 0) {
    return alert('Der Vault ist leer – es gibt nichts zu exportieren.');
  }
  await exportPayload(
    buildVaultExport(ownKeys, foreignKeys),
    'mage-vault',
    ownKeys.length > 0
  );
}

async function exportSelectedOwnKey() {
  const select = document.getElementById('ownPublicKeys');
  const index = select.value;
  if (index === '' || !ownKeys[index]) return alert('Keinen eigenen Schlüssel ausgewählt');
  const key = ownKeys[index];
  await exportPayload(
    buildKeyExport(key, 'own'),
    `mage-key-${slugify(key.name)}`,
    true
  );
}

async function exportSelectedForeignKey() {
  const select = document.getElementById('foreignKeys');
  const index = select.value;
  if (index === '' || !foreignKeys[index]) return alert('Keinen fremden Schlüssel ausgewählt');
  const key = foreignKeys[index];
  await exportPayload(
    buildKeyExport(key, 'foreign'),
    `mage-key-${slugify(key.name)}`,
    false
  );
}

async function exportPayload(payload, baseName, containsPrivateKeys) {
  const password = readExportPassword();
  if (password === null) return;

  let content = JSON.stringify(payload, null, 2);
  let extension = 'json';

  if (password) {
    try {
      content = await encryptTextWithPassword(content, password);
      extension = 'age';
    } catch (err) {
      console.error('Export encryption failed:', err);
      alert('Verschlüsselter Export fehlgeschlagen: ' + errorMessage(err));
      return;
    }
  } else if (containsPrivateKeys) {
    const proceed = confirm(
      'Der Export ist nicht passwortgeschützt und enthält private Schlüssel im Klartext. ' +
      'Trotzdem unverschlüsselt exportieren?'
    );
    if (!proceed) return;
  }

  const filename = `${baseName}-${dateStamp()}.${extension}`;
  downloadTextFile(filename, content);
  showToast(`Export gespeichert: ${filename}${password ? ' (passwortgeschützt)' : ''}`);
}

function readExportPassword() {
  const input = document.getElementById('backupPassword');
  const password = input.value;
  if (!password) return '';
  if (password.length < 8) {
    alert('Das Passwort muss mindestens 8 Zeichen lang sein.');
    input.focus();
    return null;
  }
  return password;
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

async function handleImportFileChange(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;

  await runImport(async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Not UTF-8 – most likely a binary age file.
    }

    if (text && (isAgeArmored(text) || looksLikeJson(text))) {
      await importFromText(text);
      return;
    }
    await importFromBytes(bytes);
  });
}

async function importFromText(rawText) {
  let text = String(rawText ?? '').trim();
  if (!text) throw new Error('Es wurden keine Importdaten gefunden.');

  if (isAgeArmored(text)) {
    const password = await requestImportPassword();
    if (password === null) return;
    try {
      text = await decryptTextWithPassword(text, password);
    } catch {
      throw new Error('Die Importdaten konnten nicht entschlüsselt werden. Ist das Passwort korrekt?');
    }
  }

  await importJsonText(text);
}

async function importFromBytes(bytes) {
  const password = await requestImportPassword();
  if (password === null) return;

  let text;
  try {
    text = await decryptBytesWithPassword(bytes, password);
  } catch {
    throw new Error('Die Datei konnte nicht entschlüsselt werden. Ist das Passwort korrekt?');
  }
  await importJsonText(text);
}

async function importJsonText(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text).trim());
  } catch {
    throw new Error('Die Importdaten sind kein gültiges JSON.');
  }

  const imported = await parseImportedPayload(parsed);
  await applyImport(imported);
}

async function applyImport(imported) {
  if (imported.kind === 'vault') {
    const ownSummary = mergeKeys(ownKeys, imported.ownKeys, 'eigener Schlüssel');
    const foreignSummary = mergeKeys(foreignKeys, imported.foreignKeys, 'fremder Schlüssel');
    await saveKeys();
    populateDropdowns();

    const added = ownSummary.added + foreignSummary.added;
    const replaced = ownSummary.replaced + foreignSummary.replaced;
    const skipped = ownSummary.skipped + foreignSummary.skipped;
    showToast(`Vault importiert: ${added} hinzugefügt, ${replaced} ersetzt, ${skipped} übersprungen.`);
  } else {
    const target = imported.type === 'own' ? ownKeys : foreignKeys;
    const label = imported.type === 'own' ? 'Eigener Schlüssel' : 'Fremder Schlüssel';
    const mergeLabel = imported.type === 'own' ? 'eigener Schlüssel' : 'fremder Schlüssel';
    const summary = mergeKeys(target, [imported.key], mergeLabel);
    await saveKeys();
    populateDropdowns();

    const result = summary.added ? 'importiert' : summary.replaced ? 'ersetzt' : 'unverändert';
    showToast(`${label} "${imported.key.name}" ${result}.`);
  }

  document.getElementById('importText').value = '';
}

function mergeKeys(target, incoming, label) {
  let added = 0;
  let replaced = 0;
  let skipped = 0;

  for (const key of incoming) {
    const index = target.findIndex(existing => existing.name === key.name);
    if (index === -1) {
      target.push({ ...key });
      added += 1;
      continue;
    }

    const existing = target[index];
    if (existing.privateKey === key.privateKey && existing.publicKey === key.publicKey) {
      skipped += 1;
      continue;
    }

    const shouldReplace = confirm(
      `Ein ${label} mit dem Namen "${key.name}" existiert bereits. Vorhandenen Schlüssel ersetzen?`
    );
    if (shouldReplace) {
      target[index] = { ...key };
      replaced += 1;
    } else {
      skipped += 1;
    }
  }

  return { added, replaced, skipped };
}

function requestImportPassword() {
  const field = document.getElementById('backupPassword');
  if (field.value) return Promise.resolve(field.value);

  const dialog = document.getElementById('importPasswordDialog');
  const input = document.getElementById('importPasswordPrompt');
  const okButton = document.getElementById('importPasswordOk');
  const cancelButton = document.getElementById('importPasswordCancel');

  if (dialog.open) return Promise.resolve(null);

  input.value = '';

  return new Promise(resolve => {
    function cleanup() {
      okButton.removeEventListener('click', onOk);
      cancelButton.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKeydown);
      dialog.removeEventListener('close', onClose);
    }

    function finish(value) {
      cleanup();
      if (dialog.open) dialog.close();
      resolve(value);
    }

    function onOk() {
      if (!input.value) {
        input.focus();
        return;
      }
      finish(input.value);
    }

    function onCancel() {
      finish(null);
    }

    function onClose() {
      finish(null);
    }

    function onKeydown(event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        onOk();
      }
    }

    okButton.addEventListener('click', onOk);
    cancelButton.addEventListener('click', onCancel);
    input.addEventListener('keydown', onKeydown);
    dialog.addEventListener('close', onClose);
    dialog.showModal();
    input.focus();
  });
}

async function runImport(action) {
  try {
    await action();
  } catch (err) {
    console.error('Import failed:', err);
    alert('Import fehlgeschlagen: ' + errorMessage(err));
  }
}

// ---------------------------------------------------------------------------
// Context-menu input
// ---------------------------------------------------------------------------

function watchPendingInput() {
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.pendingInput) return;
    const pending = changes.pendingInput.newValue;
    if (pending && pending.text) {
      consumePendingInput(pending).catch(err => {
        console.error('Error applying pending input:', err);
      });
    }
  });
}

async function consumePendingInput(candidate) {
  // Keep the selection in storage until the vault is unlocked.
  if (!isVaultUnlocked()) return;

  let pending = candidate;
  if (!pending) {
    const stored = await browser.storage.local.get('pendingInput');
    pending = stored.pendingInput;
  }
  if (!pending || !pending.text || handledInputIds.has(pending.id)) return;

  handledInputIds.add(pending.id);
  applyPendingInput(pending.text);

  // Remove the pending input only if it hasn't been replaced in the meantime.
  const stored = await browser.storage.local.get('pendingInput');
  if (stored.pendingInput && stored.pendingInput.id === pending.id) {
    await browser.storage.local.remove('pendingInput');
  }
}

function applyPendingInput(text) {
  const target = document.getElementById('encryptedMessage');
  target.value = text;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.focus();
  target.setSelectionRange(text.length, text.length);

  showToast('Ausgewählter Text im Entschlüsseln-Feld übernommen.');
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function initTheme() {
  updateThemeToggle();

  themeMedia.addEventListener('change', () => {
    if (getStoredTheme()) return;
    document.documentElement.dataset.theme = themeMedia.matches ? 'dark' : 'light';
    updateThemeToggle();
  });

  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_KEY) return;
    const stored = event.newValue === 'light' || event.newValue === 'dark'
      ? event.newValue
      : null;
    applyTheme(stored || (themeMedia.matches ? 'dark' : 'light'));
  });
}

function getStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  updateThemeToggle();
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // The theme still applies to this page if storage is unavailable.
  }
  applyTheme(next);
  showToast(next === 'dark' ? 'Dunkelmodus aktiviert.' : 'Hellmodus aktiviert.');
}

function updateThemeToggle() {
  const button = document.getElementById('themeToggle');
  if (!button) return;
  const isDark = document.documentElement.dataset.theme === 'dark';
  button.textContent = isDark ? '☀️ Hellmodus' : '🌙 Dunkelmodus';
  button.title = isDark ? 'Zum hellen Design wechseln' : 'Zum dunklen Design wechseln';
  button.setAttribute('aria-label', button.title);
}

function initVersion() {
  const element = document.getElementById('versionInfo');
  if (!element) return;
  try {
    element.textContent = `Mage v${browser.runtime.getManifest().version}`;
  } catch {
    // Keep the static fallback when the extension API is unavailable.
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function looksLikeJson(text) {
  return String(text).trim().startsWith('{');
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function slugify(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'key';
}

function errorMessage(err) {
  return err && err.message ? err.message : String(err);
}

function showToast(message, isError = false) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), isError ? 12000 : 7000);
}
