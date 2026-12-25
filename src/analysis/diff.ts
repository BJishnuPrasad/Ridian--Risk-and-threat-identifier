import type { ChangedFile } from '../shared/types';

export interface DiffLine {
  type: 'add' | 'del' | 'context';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  previousPath: string | null;
  status: ChangedFile['status'];
  binary: boolean;
  hunks: DiffHunk[];
}

function cleanPath(raw: string): string | null {
  let path = raw.trim();
  if (path.startsWith('"') && path.endsWith('"')) {
    try {
      path = JSON.parse(path);
    } catch {
      path = path.slice(1, -1);
    }
  }
  // git appends a tab after paths that contain spaces
  path = path.replace(/\t.*$/, '');
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

/** Parses a git unified diff. Counts inside each hunk header decide where a hunk ends. */
export function parseUnifiedDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  const lines = diff.split('\n');
  let current: FileDiff | null = null;
  let hunk: DiffHunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;

    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const marker = line[0];
      const text = line.slice(1);
      if (marker === '+') {
        hunk.lines.push({ type: 'add', text, oldLine: null, newLine: newLine++ });
        newLeft--;
        continue;
      }
      if (marker === '-') {
        hunk.lines.push({ type: 'del', text, oldLine: oldLine++, newLine: null });
        oldLeft--;
        continue;
      }
      if (marker === ' ' || line === '') {
        hunk.lines.push({ type: 'context', text, oldLine: oldLine++, newLine: newLine++ });
        oldLeft--;
        newLeft--;
        continue;
      }
      if (marker === '\\') continue;
    }

    if (line.startsWith('diff --git ')) {
      const match = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
      current = {
        path: match?.[2] ?? '',
        previousPath: null,
        status: 'modified',
        binary: false,
        hunks: [],
      };
      hunk = null;
      files.push(current);
      continue;
    }
    if (!current) continue;

    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      oldLeft = header[2] === undefined ? 1 : Number(header[2]);
      newLeft = header[4] === undefined ? 1 : Number(header[4]);
      hunk = { oldStart: oldLine, newStart: newLine, lines: [] };
      current.hunks.push(hunk);
    } else if (line.startsWith('new file mode')) current.status = 'added';
    else if (line.startsWith('deleted file mode')) current.status = 'removed';
    else if (line.startsWith('rename from ')) {
      current.status = 'renamed';
      current.previousPath = cleanPath(line.slice(12));
    } else if (line.startsWith('rename to ')) current.path = cleanPath(line.slice(10)) ?? current.path;
    else if (line.startsWith('+++ ')) current.path = cleanPath(line.slice(4)) ?? current.path;
    else if (line.startsWith('--- ')) {
      const old = cleanPath(line.slice(4));
      if (old && old !== current.path && current.status === 'removed') current.path = old;
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) current.binary = true;
  }
  return files.filter((file) => file.path);
}

export function addedLines(file: FileDiff): DiffLine[] {
  return file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.type === 'add'));
}

export function removedLines(file: FileDiff): DiffLine[] {
  return file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.type === 'del'));
}

export function toChangedFile(file: FileDiff): ChangedFile {
  return {
    path: file.path,
    previousPath: file.previousPath,
    status: file.status,
    linesAdded: addedLines(file).length,
    linesRemoved: removedLines(file).length,
  };
}

/**
 * Rebuilds the file as it was before the change by undoing the diff on the new content.
 * Returns null when the content and the diff disagree, so callers never compare against a wrong base.
 */
export function reverseApply(newContent: string | null, file: FileDiff): string | null {
  if (file.status === 'added') return '';
  if (file.status === 'removed') return removedLines(file).map((line) => line.text).join('\n');
  if (newContent === null) return null;
  const source = newContent.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let cursor = 0; // zero-based index into the new file
  for (const hunk of file.hunks) {
    const newCount = hunk.lines.filter((line) => line.type !== 'del').length;
    // With no new-side lines, git reports the line before the hunk.
    const start = newCount === 0 ? hunk.newStart : hunk.newStart - 1;
    if (start < cursor || start > source.length) return null;
    out.push(...source.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      if (line.type === 'del') {
        out.push(line.text);
        continue;
      }
      if (source[cursor] !== line.text) return null;
      if (line.type === 'context') out.push(line.text);
      cursor++;
    }
  }
  out.push(...source.slice(cursor));
  return out.join('\n');
}
