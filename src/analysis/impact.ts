import type { ChangedSymbol, Dependency, DependencyImpact, GraphNode, NodeState } from '../shared/types';
import { type CodeGraph, isPython, isTestFile } from './python/graph';

const MAX_NODES = 60;
const MAX_DEPTH = 4;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function unavailableImpact(note: string): DependencyImpact {
  return {
    status: 'unavailable', note, filesAnalysed: 0, nodes: [], edges: [],
    directCount: 0, indirectCount: 0, unverifiedCount: 0,
  };
}

/**
 * Walks the dependency graph backwards from the changed files. A file only appears when a chain of
 * references leads from it to a change. Sharing a repository is never enough.
 */
export function analyseImpact(
  graph: CodeGraph,
  changedPaths: string[],
  symbols: ChangedSymbol[],
  coverage: { complete: boolean; note: string },
): DependencyImpact {
  const changed = changedPaths.filter(isPython);
  const nodes = new Map<string, GraphNode>();
  const names = (file: string) => symbols.filter((symbol) => symbol.file === file).map((symbol) => symbol.name);

  for (const file of changed) {
    nodes.set(file, {
      id: file,
      label: file.split('/').pop()!,
      state: 'modified',
      isTest: isTestFile(file),
      usesChangedSymbol: false,
      changedSymbols: names(file),
      reason: names(file).length ? `Changed: ${names(file).join(', ')}` : 'Changed outside any function or class',
    });
  }

  const incoming = new Map<string, Dependency[]>();
  for (const edge of graph.edges) {
    const list = incoming.get(edge.targetComponent) ?? [];
    list.push(edge);
    incoming.set(edge.targetComponent, list);
  }

  const visit = (allowInferred: boolean) => {
    let frontier = [...nodes.values()].filter((node) => allowInferred || node.state === 'modified').map((node) => node.id);
    for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
      const next: string[] = [];
      for (const target of frontier) {
        for (const edge of incoming.get(target) ?? []) {
          if (!allowInferred && edge.relationshipType === 'inferred') continue;
          const from = edge.sourceComponent;
          if (nodes.has(from) || nodes.size >= MAX_NODES) continue;
          // Nothing depends on a test at runtime, so tests end the walk.
          const state: NodeState = allowInferred ? 'unverified' : depth === 1 ? 'direct' : 'indirect';
          const label = target.split('/').pop();
          nodes.set(from, {
            id: from,
            label: from.split('/').pop()!,
            state,
            isTest: isTestFile(from),
            usesChangedSymbol: false,
            changedSymbols: [],
            reason:
              edge.relationshipType === 'inferred'
                ? `Calls a method named ${edge.detail.split('.').pop()}, which may be the one in ${label}`
                : `${edge.relationshipType === 'import' ? 'Imports' : 'Calls'} ${edge.detail} ${edge.relationshipType === 'import' ? 'from' : 'in'} ${label}`,
          });
          if (!isTestFile(from)) next.push(from);
        }
      }
      frontier = next;
    }
  };
  visit(false);
  visit(true);

  for (const call of graph.calls) {
    if (call.kind !== 'call' || call.fromFile === call.toFile) continue;
    const node = nodes.get(call.fromFile);
    if (!node) continue;
    const hit = symbols.find((symbol) => symbol.file === call.toFile && symbol.name === call.toSymbol);
    if (hit && !node.usesChangedSymbol) {
      node.usesChangedSymbol = true;
      if (node.state === 'direct') node.reason = `Calls ${hit.name}, which this PR changes`;
    }
  }

  const list = [...nodes.values()];
  const count = (state: NodeState) => list.filter((node) => node.state === state && !node.isTest).length;
  const edges = graph.edges.filter(
    (edge) => nodes.has(edge.sourceComponent) && nodes.has(edge.targetComponent),
  );
  return {
    status: coverage.complete ? 'complete' : 'partial',
    note: coverage.note,
    filesAnalysed: graph.modules.size,
    nodes: list,
    edges,
    directCount: count('direct'),
    indirectCount: count('indirect'),
    unverifiedCount: count('unverified'),
  };
}

export function describeImpact(impact: DependencyImpact): string {
  if (impact.status === 'unavailable') return impact.note;
  const parts = [];
  if (impact.directCount) parts.push(`${plural(impact.directCount, 'module')} ${impact.directCount === 1 ? 'depends' : 'depend'} directly on the changed files`);
  if (impact.indirectCount) parts.push(`${impact.indirectCount} more indirectly`);
  if (impact.unverifiedCount) parts.push(`${plural(impact.unverifiedCount, 'link')} could not be verified`);
  return parts.length ? `${parts.join(', ')}.` : 'No other module in the repository refers to the changed files.';
}
