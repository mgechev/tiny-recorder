const STORAGE_KEY = 'tiny-recorder-theme';

function detectInitialTheme() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/**
 * Manages Light / Dark theme state with persistence and change notification.
 */
export function createThemeController({ buttonEl, onThemeChange }) {
  let current = detectInitialTheme();

  function apply(theme) {
    current = theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    localStorage.setItem(STORAGE_KEY, theme);
    if (buttonEl) {
      const nextLabel = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      buttonEl.setAttribute('aria-label', nextLabel);
      buttonEl.setAttribute('title', nextLabel);
      buttonEl.textContent = theme === 'dark' ? '☀' : '☾';
    }
    if (onThemeChange) onThemeChange(theme);
  }

  function toggle() {
    apply(current === 'dark' ? 'light' : 'dark');
  }

  buttonEl?.addEventListener('click', toggle);
  apply(current);

  return {
    toggle,
    get theme() {
      return current;
    },
  };
}
