import { describe, expect, it } from 'vitest';
import { addedLines, parseUnifiedDiff, reverseApply, toChangedFile } from '../../src/analysis/diff';

const DIFF = `diff --git a/app.py b/app.py
index 1..2 100644
--- a/app.py
+++ b/app.py
@@ -1,4 +1,4 @@
 import os
-x = 1
+x = 2
+y = 3
 
-z = 4
@@ -10,0 +10,1 @@ def f():
+--- not a header
diff --git a/old name.py b/new name.py
similarity index 100%
rename from old name.py
rename to new name.py
diff --git a/gone.py b/gone.py
deleted file mode 100644
--- a/gone.py
+++ /dev/null
@@ -1 +0,0 @@
-pass
\\ No newline at end of file
diff --git a/logo.png b/logo.png
new file mode 100644
Binary files /dev/null and b/logo.png differ`;

describe('parseUnifiedDiff', () => {
  const files = parseUnifiedDiff(DIFF);
  it('reads every kind of change', () => {
    expect(files.map((file) => [file.path, file.status, file.binary])).toEqual([
      ['app.py', 'modified', false], ['new name.py', 'renamed', false], ['gone.py', 'removed', false], ['logo.png', 'added', true],
    ]);
    expect(files[1]!.previousPath).toBe('old name.py');
  });
  it('numbers lines and does not mistake content for headers', () => {
    expect(addedLines(files[0]!).map((line) => [line.newLine, line.text])).toEqual([[2, 'x = 2'], [3, 'y = 3'], [10, '--- not a header']]);
    expect(toChangedFile(files[0]!)).toMatchObject({ linesAdded: 3, linesRemoved: 2 });
  });
  it('returns nothing for an empty diff', () => expect(parseUnifiedDiff('')).toEqual([]));
});

describe('reverseApply', () => {
  const file = parseUnifiedDiff(`diff --git a/a.py b/a.py
--- a/a.py
+++ b/a.py
@@ -2,2 +2,2 @@
 b
-c
+C
@@ -5,1 +4,0 @@
-e`)[0]!;
  it('rebuilds the earlier file', () => expect(reverseApply('a\nb\nC\nd\nf', file)).toBe('a\nb\nc\nd\ne\nf'));
  it('refuses when the content does not match the diff', () => expect(reverseApply('a\nX\nC\nd\nf', file)).toBeNull());
});
