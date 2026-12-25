import { type FileDiff, parseUnifiedDiff } from '../../src/analysis/diff';
import { type CodeGraph, buildGraph } from '../../src/analysis/python/graph';
import { parsePython } from '../../src/analysis/python/parser';
import type { ReviewFinding } from '../../src/shared/types';

export function graphOf(files: Record<string, string>): CodeGraph {
  return buildGraph(new Map(Object.entries(files).map(([path, source]) => [path, parsePython(source)])));
}

/** A one-hunk diff that replaces the whole file. */
export function rewrite(path: string, before: string, after: string): FileDiff {
  const old = before.split('\n');
  const now = after.split('\n');
  return parseUnifiedDiff([
    `diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -1,${old.length} +1,${now.length} @@`,
    ...old.map((line) => `-${line}`), ...now.map((line) => `+${line}`),
  ].join('\n'))[0]!;
}

export function finding(over: Partial<ReviewFinding>): ReviewFinding {
  return {
    id: 'f', analysisReportId: 'r', category: 'requirement', kind: 'concern', source: 'static', severity: 'high', title: 'Finding',
    description: '', filePath: null, lineNumber: null, recommendation: 'Do it', confidence: 1, evidence: [], ...over,
  };
}
