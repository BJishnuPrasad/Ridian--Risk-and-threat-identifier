import { view } from '@forge/bridge';
import { useCallback, useEffect, useState } from 'react';
import type { AppError } from '../../../src/shared/types';
import { ApiError } from './api';

export type Loadable<T> = { data: T | null; error: AppError | null; loading: boolean; reload: () => void };

const asError = (error: unknown): AppError =>
  error instanceof ApiError ? error.detail : { code: 'UNEXPECTED', message: 'Something went wrong on this page.', hint: 'Reload the page.', retryable: true };

/** Loads data and ignores replies that arrive after the inputs have changed. With keep, old data stays until new data arrives. */
export function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[], keep = false): Loadable<T> {
  const [state, setState] = useState<{ data: T | null; error: AppError | null; loading: boolean }>({ data: null, error: null, loading: load !== null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!load) {
      setState({ data: null, error: null, loading: false });
      return;
    }
    let live = true;
    setState((old) => ({ data: keep ? old.data : null, error: null, loading: true }));
    load().then(
      (data) => live && setState({ data, error: null, loading: false }),
      (error) => live && setState({ data: null, error: asError(error), loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);
  return { ...state, reload: useCallback(() => setRound((n) => n + 1), []) };
}

export { asError };

interface History {
  location: { pathname: string };
  push(path: string): void;
  listen(listener: (location: { pathname: string }) => void): () => void;
}

/** Keeps the page in the Jira address bar, so links and the Back button work. */
export function useRoute(): [string[], (path: string) => void] {
  const [history, setHistory] = useState<History | null>(null);
  const [path, setPath] = useState('/');
  useEffect(() => {
    let stop: (() => void) | undefined;
    let live = true;
    view.createHistory().then((created) => {
      if (!live) return;
      const next = created as unknown as History;
      setHistory(next);
      setPath(next.location.pathname);
      stop = next.listen((location) => setPath(location.pathname));
    }, () => undefined);
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  const go = useCallback((to: string) => {
    if (history) history.push(to);
    setPath(to);
    window.scrollTo(0, 0);
  }, [history]);
  return [path.split('/').filter(Boolean).map(decodeURIComponent), go];
}
