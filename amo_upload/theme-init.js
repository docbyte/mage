// Apply the saved theme before the page is painted to avoid a flash of the
// wrong color scheme.
(() => {
  try {
    const stored = localStorage.getItem('mage-theme');
    const dark = stored === 'dark' ||
      (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
})();
