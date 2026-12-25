import { store } from './state';

const copy = <T>(value: T): T => (value === undefined ? value : structuredClone(value));
export const WhereConditions = { beginsWith: (prefix: string) => prefix };
export default {
  get: async (key: string) => copy(store.get(key)),
  set: async (key: string, value: unknown) => void store.set(key, copy(value)),
  delete: async (key: string) => void store.delete(key),
  getSecret: async (key: string) => store.get(`secret:${key}`),
  setSecret: async (key: string, value: unknown) => void store.set(`secret:${key}`, value),
  deleteSecret: async (key: string) => void store.delete(`secret:${key}`),
  query() {
    let prefix = '';
    const query = {
      where: (_: string, value: string) => { prefix = value; return query; },
      limit: () => query,
      cursor: () => query,
      getMany: async () => ({ results: [...store].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => ({ key, value: copy(value) })) }),
    };
    return query;
  },
};
