import { Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from '@xyflow/react';
import { useMemo, useState } from 'react';
import type { AnalysisReport, GraphNode, NodeState } from '../../../../src/shared/types';
import { Message, Panel } from '../ui';

const STATES: Record<NodeState, { label: string; explain: string }> = {
  modified: { label: 'Modified', explain: 'Changed by this pull request' },
  direct: { label: 'Affected', explain: 'Imports or calls a modified file' },
  indirect: { label: 'Indirect', explain: 'Depends on a direct dependent' },
  unverified: { label: 'Unverified', explain: 'Matched by method name only' },
};
const ORDER: NodeState[] = ['modified', 'direct', 'indirect', 'unverified'];
type ModuleNode = Node<{ node: GraphNode }, 'module'>;

function Module({ data: { node }, selected }: NodeProps<ModuleNode>) {
  return (
    <div className={`module ${node.state}${selected ? ' selected' : ''}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <strong>{node.label}</strong>
      <span>{STATES[node.state].label}{node.isTest ? ' test' : ''}</span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}
const nodeTypes = { module: Module };

function layout(report: AnalysisReport, showTests: boolean, showUnverified: boolean): { nodes: ModuleNode[]; edges: Edge[] } {
  const visible = report.dependencies.nodes.filter((node) => (showTests || !node.isTest || node.state === 'modified') && (showUnverified || node.state !== 'unverified'));
  const ids = new Set(visible.map((node) => node.id));
  // Several references between two files are drawn as one line, using the strongest evidence.
  const pairs = new Map<string, (typeof report.dependencies.edges)[number]>();
  for (const edge of report.dependencies.edges) {
    if (!ids.has(edge.sourceComponent) || !ids.has(edge.targetComponent)) continue;
    const key = `${edge.targetComponent}|${edge.sourceComponent}`;
    const known = pairs.get(key);
    if (!known || known.relationshipType === 'inferred' || edge.relationshipType === 'call') pairs.set(key, edge);
  }
  // Each module sits to the right of everything it depends on. The cap keeps import cycles finite.
  const layer = new Map(visible.map((node) => [node.id, 0]));
  for (let round = 0; round < 8; round++) {
    for (const edge of pairs.values()) {
      const next = layer.get(edge.targetComponent)! + 1;
      if (next <= 8 && next > layer.get(edge.sourceComponent)!) layer.set(edge.sourceComponent, next);
    }
  }
  const used = [...new Set(layer.values())].sort((a, b) => a - b);
  const columns = used.map((value) => visible.filter((node) => layer.get(node.id) === value)
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || Number(a.isTest) - Number(b.isTest)));
  const nodes = columns.flatMap((column, x) => column.map((node, y): ModuleNode => ({
    id: node.id, type: 'module', data: { node }, ariaLabel: `${node.label}, ${STATES[node.state].label}`,
    // Every other column is shifted, so a line that skips a column does not run behind its modules.
    position: { x: x * 292, y: (y - (column.length - 1) / 2) * 96 + (x % 2 ? 48 : 0) },
  })));
  const edges = [...pairs.values()].map((edge): Edge => ({
    // Arrows point the way an effect travels: from the changed file to whatever uses it.
    id: edge.id, source: edge.targetComponent, target: edge.sourceComponent, className: edge.relationshipType,
    markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--ink2)' },
  }));
  return { nodes, edges };
}

export function DependenciesTab({ report }: { report: AnalysisReport }) {
  const { dependencies: impact } = report;
  // Tests are shown from the start only while the graph stays easy to read.
  const [showTests, setShowTests] = useState(impact.nodes.length <= 9);
  const [showUnverified, setShowUnverified] = useState(true);
  const [selected, setSelected] = useState<string | null>(() => (impact.nodes.find((item) => item.state === 'direct' && !item.isTest) ?? impact.nodes[0])?.id ?? null);
  const graph = useMemo(() => layout(report, showTests, showUnverified), [report, showTests, showUnverified]);
  if (!impact.nodes.length) return <Message title="No dependency graph for this pull request"><p>{impact.note}</p></Message>;
  const node = impact.nodes.find((item) => item.id === selected);
  const uses = impact.edges.filter((edge) => edge.sourceComponent === selected);
  const usedBy = impact.edges.filter((edge) => edge.targetComponent === selected);
  const present = ORDER.filter((state) => impact.nodes.some((item) => item.state === state));
  return (
    <div className="split graph">
      <Panel title="What uses the changed code" aside={(
        <div className="legend">
          {present.map((state) => <span key={state} title={STATES[state].explain}><i className={state} />{STATES[state].label}</span>)}
          {impact.nodes.some((item) => item.isTest) && <label className="check"><input type="checkbox" checked={showTests} onChange={(event) => setShowTests(event.target.checked)} />Tests</label>}
          {impact.unverifiedCount > 0 && <label className="check"><input type="checkbox" checked={showUnverified} onChange={(event) => setShowUnverified(event.target.checked)} />Unverified</label>}
        </div>
      )}>
        <p>{report.dependencySummary}</p>
        <div className="canvas">
          <ReactFlow
            key={`${report.id}${showTests}${showUnverified}`} defaultNodes={graph.nodes.map((item) => ({ ...item, selected: item.id === selected }))} defaultEdges={graph.edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ maxZoom: 1, padding: 0.08 }}
            minZoom={0.2} nodesConnectable={false} deleteKeyCode={null} preventScrolling={false} zoomOnScroll={false} onNodeClick={(_, item) => setSelected(item.id)}
            onSelectionChange={({ nodes }) => nodes[0] && setSelected(nodes[0].id)}
          >
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <p className="muted small">{impact.note} Links come from reading the code, and none has been confirmed at runtime.</p>
      </Panel>
      <section className="panel" aria-live="polite">
        {node ? (
          <>
            <div className="panel-head"><h2>{node.label}</h2></div>
            {node.id !== node.label && <p><code>{node.id}</code></p>}
            <p>{node.reason}{node.reason.endsWith('.') ? '' : '.'}</p>
            {uses.length > 0 && <><h3>Uses</h3><ul className="uses">{uses.map((edge) => <li key={edge.id}><code>{edge.targetComponent}</code><small>{describe(edge)}</small></li>)}</ul></>}
            {usedBy.length > 0 && <><h3>Used by</h3><ul className="uses">{usedBy.map((edge) => <li key={edge.id}><code>{edge.sourceComponent}</code><small>{describe(edge)}</small></li>)}</ul></>}
          </>
        ) : <p className="muted">Select a module to see where it is used.</p>}
      </section>
    </div>
  );
}

function describe(edge: AnalysisReport['dependencies']['edges'][number]): string {
  const how = { import: 'imports', call: 'calls', inferred: 'may call' }[edge.relationshipType];
  return `${how} ${edge.detail}${edge.line ? `, line ${edge.line}` : ''}`;
}
