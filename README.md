# Mage – Firefox AGE Encryption Extension

This browser extension provides easy **AGE encryption and decryption** directly inside Firefox.

It uses the modern `age-encryption` JavaScript API, bundled for browser usage.

---

## 🔧 Installation

1. Download the signed extension from the latest release:

   **[➡️ Latest release](https://github.com/docbyte/mage/releases/latest)**

2. Open Firefox → `about:addons`
3. Click the gear icon → **“Install Add-on From File…”**
4. Select the downloaded `.xpi` file and confirm the installation.

---

## ✨ Features

- Generate AGE keypairs
- Store own & foreign public keys
- Encrypt messages using AGE
- Decrypt armored AGE messages
- Copy encrypted output to clipboard
- Export and import the complete vault or single keys
- Optionally protect exports with a password (AGE passphrase encryption)
- Local vault encrypted at rest with a password (asked on startup)
- Change the local vault password
- Send selected text to Mage via the context menu and switch to its tab
- Light and dark mode (follows the system by default, can be toggled)
- Runs on Firefox for Android (context menu is desktop-only)

---

## 🔐 Local Vault

The local vault – all own and foreign keys – is encrypted at rest in
`browser.storage.local`. On every extension start, Mage asks for the vault
password.

- On the first start, you set a password (at least 8 characters).
- Existing plaintext keys from older versions are encrypted automatically
  during that first setup.
- The vault is protected with PBKDF2-HMAC-SHA-256 (600,000 iterations) and
  AES-256-GCM. The derived key exists only in memory while the page is open.
- The password is never stored and cannot be recovered. If it is lost, the
  encrypted vault cannot be decrypted.
- Use **🔑 Passwort** to change the vault password. The current password is
  required; the vault is re-encrypted with a new salt and key.
- Use **🔒 Sperren** to lock the vault manually.
- The vault password is separate from the optional password used for
  import/export files.

---

## 📥 Import & Export

The **Import & Export** section lets you back up or restore the whole vault as well
as individual own or foreign keys.

1. Enter a password (at least 8 characters) to protect the export, or leave the
   field empty for a plain JSON export.
2. Click **Vault exportieren** or the **Exportieren** button next to a key.
3. Password-protected exports are saved as ASCII-armored AGE files (`.age`).
   They can be decrypted with Mage or with the `age` CLI
   (`age -d -o vault.json vault.age`).
4. To import, click **Vault oder Schlüssel importieren…** and pick a `.json` or
   `.age` file. The format is detected automatically; encrypted files ask for
   the password.

Imports are merged with existing keys. If a key with the same name already
exists, you are asked whether to replace it.

## 🖱️ Context Menu

Select text on any page and choose **Auswahl in Mage als Eingabe übernehmen** from
the context menu. Mage opens (or focuses its existing tab) and inserts the text
into the decryption field.

---

## 📱 Firefox for Android

The core features run on Firefox for Android: the encrypted local vault,
encryption/decryption, key management, and import/export. The manifest declares
`gecko_android` so the extension can be offered for Android on AMO.

Known limitations:

- The context menu entry is **desktop-only**, because Firefox for Android does
  not implement the `menus` API.
- The extension is opened through Firefox for Android's extensions menu.
- Import/export use Android's system file picker and download handling.

---

## 📦 Development

### Build the bundled crypto library

```
npm run build
```

This produces:

```
age-bundle.js
```

### Run the tests

```
npm test
```

This checks the AGE encrypt/decrypt roundtrip, the vault import/export helpers
and the encrypted local vault storage.

### Build distributable extension

Load the extension folder directly via `about:debugging#/runtime/this-firefox`
→ **Load Temporary Add-on…**, or zip the root files manually into an `.xpi`.

---

## 📁 Project Structure

```
manifest.json          # Firefox extension manifest
background.js          # Browser action + context menu handler
page.html              # UI
page.js                # UI logic
favicon.png            # Mage icon used as tab favicon and header logo
icon-16.png            # Small extension/menu icons
icon-32.png
icon-48.png
theme-init.js          # Applies the saved light/dark theme before paint
vault.js               # Vault/key import-export and passphrase helpers
vault-store.js         # Encrypted local vault storage (PBKDF2 + AES-GCM)
age-bundle.js          # Bundled age-encryption API
test-age-armor.js      # AGE roundtrip test
test-vault.js          # Vault import/export tests
test-vault-store.js    # Encrypted local vault tests
```

---

## 📜 License

MIT
