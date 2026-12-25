/// <reference lib="dom" />
type Listener = (location: { pathname: string }) => void;

const at = () => ({ pathname: location.hash.slice(1) || '/' });
export const invoke = async (name: string, payload?: unknown) => {
  const handler = location.search.includes('admin') ? 'admin' : 'app';
  const reply = await fetch(`/invoke/${handler}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
  return reply.json();
};
export const router = { open: async (url: string) => void window.open(url, '_blank', 'noopener') };
export const view = {
  theme: { enable: async () => { document.documentElement.dataset.colorMode = location.search.includes('dark') ? 'dark' : 'light'; } },
  getContext: async () => ({ extension: { type: location.search.includes('admin') ? 'jira:adminPage' : 'jira:globalPage' } }),
  createHistory: async () => ({
    get location() { return at(); },
    push: (path: string) => { location.hash = path; },
    listen: (listener: Listener) => {
      const run = () => listener(at());
      addEventListener('hashchange', run);
      return () => removeEventListener('hashchange', run);
    },
  }),
};
