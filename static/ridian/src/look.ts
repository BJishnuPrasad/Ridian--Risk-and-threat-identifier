const KEY = 'ridian-look';
type Look = 'light' | 'dark';

const jiraLook = (): Look => (document.documentElement.dataset.colorMode === 'dark' ? 'dark' : 'light');

function savedLook(): Look | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null; // Some browsers block storage inside embedded apps.
  }
}

/** Follows the theme the person chose in Jira, unless they picked another one here. */
function applyLook(look: Look = savedLook() ?? jiraLook()): void {
  document.documentElement.dataset.look = look;
}

export const currentLook = (): Look => (document.documentElement.dataset.look === 'dark' ? 'dark' : 'light');

export function switchLook(): Look {
  const next: Look = currentLook() === 'dark' ? 'light' : 'dark';
  try {
    // Going back to Jira's own theme means following it again.
    if (next === jiraLook()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // The choice still applies until the page is reloaded.
  }
  applyLook(next);
  return next;
}

export function followJiraTheme(): void {
  applyLook();
  new MutationObserver(() => applyLook()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
}
