import { type ReactNode, useState } from 'react';
import type { Severity } from '../../../../src/shared/types';
import { LevelIcon, Panel } from '../ui';

export interface Entry { id: string; group?: string; level: Severity; title: string; note: string }

/** A list on the left and the chosen item on the right. */
export function Picker({ label, entries, children, foot }: { label: string; entries: Entry[]; children: (id: string) => ReactNode; foot?: ReactNode }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const active = entries.find((entry) => entry.id === chosen) ?? entries[0]!;
  const choose = (id: string) => {
    setChosen(id);
    // The detail is below the list on a narrow window.
    if (matchMedia('(max-width: 1080px)').matches) requestAnimationFrame(() => document.getElementById('detail')?.scrollIntoView({ block: 'start' }));
  };
  return (
    <div className="split picker">
      <Panel flush>
        <ul className="entries" aria-label={label}>
          {entries.map((entry, index) => (
            <li key={entry.id}>
              {entry.group && entries[index - 1]?.group !== entry.group && <h3>{entry.group}</h3>}
              <button type="button" aria-pressed={entry === active} onClick={() => choose(entry.id)}><LevelIcon level={entry.level} /><span><strong>{entry.title}</strong><small>{entry.note}</small></span></button>
            </li>
          ))}
        </ul>
        {foot}
      </Panel>
      <section id="detail" className="panel detail" aria-live="polite" key={active.id}>{children(active.id)}</section>
    </div>
  );
}

export const Fact = ({ title, children }: { title: string; children: ReactNode }) => <div className="fact"><h3>{title}</h3><div>{children}</div></div>;

export function Code({ file, note, children }: { file: ReactNode; note?: ReactNode; children: string }) {
  return <figure className="code"><figcaption><span>{file}</span><span>{note}</span></figcaption><pre tabIndex={0}>{children}</pre></figure>;
}
