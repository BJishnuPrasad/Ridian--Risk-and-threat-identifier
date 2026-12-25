import { type ReactNode, useEffect, useRef } from 'react';
import type { AppError, FindingKind, RiskLevel, Severity } from '../../../src/shared/types';

const MARKS = {
  low: 'M4.5 8.300l2.300 2.300 4.700-5',
  medium: 'M8 4v5M8 11.600v.1',
  high: 'M8 12V4.500M4.800 7.500L8 4.300l3.200 3.200',
  critical: 'M5 5l6 6M11 5l-6 6',
  info: 'M8 7v5M8 4.300v.1',
} as const;
export type Level = keyof typeof MARKS;

export function LevelIcon({ level }: { level: Level }) {
  return (
    <svg className={`level ${level}`} viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="8" cy="8" r="8" />
      <path d={MARKS[level]} />
    </svg>
  );
}

const LEVEL_NAMES: Record<Severity, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical', info: 'Informational' };
export const levelName = (level: Severity) => LEVEL_NAMES[level];
export const KIND_LABELS: Record<FindingKind, string> = { defect: 'Confirmed defect', concern: 'Needs checking', suggestion: 'Suggestion' };

export const Badge = ({ level, children }: { level: Level; children?: ReactNode }) => <span className="badge"><LevelIcon level={level} />{children ?? LEVEL_NAMES[level]}</span>;

export function Score({ level, score }: { level: RiskLevel; score: number }) {
  return <span className="score"><LevelIcon level={level} /><b>{score}</b><span className="muted">{LEVEL_NAMES[level]}</span></span>;
}

const ICONS = {
  plus: 'M10 4v12M4 10h12', home: 'M3.500 9L10 3.500 16.500 9v7.500H12V12H8v4.500H3.500z',
  pull: 'M6 7v6M4 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0M14 13V8.500a3 3 0 0 0-3-3h-.5',
  history: 'M3.500 10a6.500 6.500 0 1 0 2-4.700M3.500 3v3.500H7M10 6.500V10l2.500 1.500', settings: 'M3 6h8M15 6h2M3 14h2M9 14h8M11 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M5 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  search: 'M9 3.500a5.500 5.500 0 1 0 0 11 5.500 5.500 0 1 0 0-11M13 13l4 4', external: 'M8 4H4v12h12v-4M11 4h5v5M16 4l-7 7',
  sun: 'M10 6.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 1 0 0-7M10 2v1.500M10 16.500V18M2 10h1.500M16.500 10H18M4.500 4.500l1 1M14.500 14.500l1 1M15.500 4.500l-1 1M5.500 14.500l-1 1', moon: 'M16 12a6.500 6.500 0 0 1-8-8 6.500 6.500 0 1 0 8 8z',
  bin: 'M4 6h12M8 6V4h4v2M5.500 6l.8 10.500h7.400l.8-10.500M8.500 9v5M11.500 9v5', copy: 'M7 7h9v9H7zM4 13V4h9', check: 'M4.500 10.500L8 14l7.500-8', flag: 'M4 17V3M4 4h11l-2.500 3.500L15 11H4',
} as const;
export type IconName = keyof typeof ICONS;
export const Icon = ({ name }: { name: IconName }) => <svg className="icon" viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[name]} /></svg>;

export function ErrorNote({ error, onRetry }: { error: AppError; onRetry?: () => void }) {
  return (
    <div className="note error" role="alert">
      <LevelIcon level="critical" />
      <div><strong>{error.message}</strong>{error.hint && <p>{error.hint}</p>}</div>
      {onRetry && <button type="button" className="button" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Note({ children, level = 'info', action }: { children: ReactNode; level?: Level; action?: ReactNode }) {
  return <div className="note" role="status"><LevelIcon level={level} /><div>{children}</div>{action}</div>;
}

export const Loading = ({ label }: { label: string }) => <div className="loading" role="status"><span className="spinner" aria-hidden="true" />{label}</div>;

/** A page with one message and what to do about it. */
export function Message({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className="message"><h1>{title}</h1>{children}{actions && <div className="actions">{actions}</div>}</div>;
}

export function PageHead({ crumb, title, children }: { crumb?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return <header className="page-head"><div>{crumb && <div className="crumb">{crumb}</div>}<h1>{title}</h1></div>{children && <div className="actions">{children}</div>}</header>;
}

export function Panel({ title, aside, children, flush, className = '' }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return <section className={`panel ${flush ? 'flush' : ''} ${className}`}>{title && <div className="panel-head"><h2>{title}</h2>{aside}</div>}{children}</section>;
}

export function Strip({ items }: { items: [label: string, value: ReactNode, note?: string][] }) {
  return <dl className="strip">{items.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value}{note && <small>{note}</small>}</dd></div>)}</dl>;
}

export function Filters<T extends string>({ label, items, value, onChange }: { label: string; items: { key: T; name: string; count?: number }[]; value: T; onChange: (key: T) => void }) {
  return (
    <div className="filters" role="group" aria-label={label}>
      {items.map((item) => <button key={item.key} type="button" aria-pressed={value === item.key} onClick={() => onChange(item.key)}>{item.name}{item.count !== undefined && ` ${item.count}`}</button>)}
    </div>
  );
}

export function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <div className="field-search"><Icon name="search" /><input type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} /></div>;
}

/** A native modal dialog, so focus stays inside and Escape closes it. */
export function Dialog({ label, className = '', onClose, children }: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={className} aria-label={label} onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => event.target === ref.current && onClose()}>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

export const formatDate = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(new Date(iso).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const place = (file: string | null, line: number | null) => (file ? `${file}${line ? `:${line}` : ''}` : '');

/** Puts text on the clipboard. Returns false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Some browsers block the clipboard API inside embedded apps.
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    return done;
  }
}
