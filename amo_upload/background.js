const PAGE_URL = browser.runtime.getURL('page.html');
const MENU_ID = 'mage-use-selection';
const MENU_TITLE = 'Auswahl in Mage als Eingabe übernehmen';

// The menus API is not available in Firefox for Android.
const menuApi = (() => {
  try {
    return browser.menus ?? browser.contextMenus ?? null;
  } catch {
    return null;
  }
})();

function createContextMenu() {
  if (!menuApi) return;

  menuApi.removeAll()
    .then(() => menuApi.create({
      id: MENU_ID,
      title: MENU_TITLE,
      contexts: ['selection'],
      icons: {
        16: 'icon-16.png',
        32: 'icon-32.png',
      },
    }))
    .catch(err => console.error('Kontextmenü konnte nicht erstellt werden:', err));
}

browser.runtime.onInstalled.addListener(createContextMenu);
browser.runtime.onStartup.addListener(createContextMenu);

browser.action.onClicked.addListener(() => {
  focusOrOpenMageTab().catch(err => {
    console.error('Mage-Tab konnte nicht geöffnet werden:', err);
  });
});

if (menuApi?.onClicked) {
  menuApi.onClicked.addListener((info) => {
    if (info.menuItemId !== MENU_ID) return;
    handleSelection(info.selectionText).catch(err => {
      console.error('Auswahl konnte nicht an Mage übergeben werden:', err);
    });
  });
}

async function handleSelection(selectionText) {
  const text = String(selectionText ?? '').trim();
  if (!text) return;

  await browser.storage.local.set({
    pendingInput: {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      text,
      createdAt: Date.now(),
    },
  });

  await focusOrOpenMageTab();
}

async function focusOrOpenMageTab() {
  const tabs = await browser.tabs.query({});
  const existing = tabs.find(tab => {
    if (typeof tab.url !== 'string') return false;
    return tab.url === PAGE_URL ||
      tab.url.startsWith(`${PAGE_URL}#`) ||
      tab.url.startsWith(`${PAGE_URL}?`);
  });

  if (existing) {
    await browser.tabs.update(existing.id, { active: true });
    if (typeof existing.windowId === 'number' && browser.windows?.update) {
      try {
        await browser.windows.update(existing.windowId, { focused: true });
      } catch (err) {
        // The window may have been closed in the meantime.
        console.debug('Fenster konnte nicht fokussiert werden:', err);
      }
    }
    return;
  }

  await browser.tabs.create({ url: PAGE_URL, active: true });
}
