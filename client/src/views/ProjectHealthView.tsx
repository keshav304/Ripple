import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { FixedSizeList as List } from 'react-window';
import { useFetch } from '../hooks/useFetch';
import { views, projects as projectsApi } from '../services/api';
import type { ProjectHealthNode, Project } from '../types';

const STATUS_COLORS: Record<string, string> = {
  not_started: '#95a5a6',
  in_progress: '#3498db',
  blocked: '#e74c3c',
  done: '#27ae60',
};

const STATUS_LABELS: Record<string, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  blocked: 'Blocked',
  done: 'Done',
};

const ROW_HEIGHT = 40;
const VIRTUALIZATION_THRESHOLD = 100; // Only virtualize when > 100 visible rows

interface TreeNodeItem extends ProjectHealthNode {
  children: TreeNodeItem[];
}

interface FlatRow {
  node: TreeNodeItem;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
}

export function ProjectHealthView() {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState(600);

  const { data: projectsData, loading: projectsLoading } = useFetch(() => projectsApi.list(), []);
  const { data: healthData, loading: healthLoading, error: healthError } = useFetch(
    () => selectedProjectId ? views.projectHealth(selectedProjectId) : Promise.resolve(null),
    [selectedProjectId]
  );

  const projects: Project[] = projectsData?.projects || [];
  const nodes: ProjectHealthNode[] = healthData?.nodes || [];

  // Measure container height for virtualized list
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerHeight(Math.max(entry.contentRect.height, 200));
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // Auto-expand all nodes on initial load
  useEffect(() => {
    if (nodes.length > 0 && expandedIds.size === 0) {
      setExpandedIds(new Set(nodes.map(n => n.id)));
    }
  }, [nodes]);

  // Build tree from flat list
  const { roots, nodeMap } = useMemo(() => {
    const map = new Map<string, TreeNodeItem>();
    const rootList: TreeNodeItem[] = [];
    for (const n of nodes) {
      map.set(n.id, { ...n, children: [] });
    }
    for (const n of nodes) {
      const node = map.get(n.id)!;
      if (n.parentId && map.has(n.parentId)) {
        map.get(n.parentId)!.children.push(node);
      } else {
        rootList.push(node);
      }
    }
    return { roots: rootList, nodeMap: map };
  }, [nodes]);

  // Flatten tree respecting expand/collapse state
  const flatRows = useMemo(() => {
    const rows: FlatRow[] = [];
    function walk(items: TreeNodeItem[], depth: number) {
      for (const node of items) {
        const hasChildren = node.children.length > 0;
        const isExpanded = expandedIds.has(node.id);
        rows.push({ node, depth, hasChildren, isExpanded });
        if (hasChildren && isExpanded) {
          walk(node.children, depth + 1);
        }
      }
    }
    walk(roots, 0);
    return rows;
  }, [roots, expandedIds]);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Compute summary
  const summary = {
    total: nodes.length,
    done: nodes.filter(n => n.effectiveStatus === 'done').length,
    inProgress: nodes.filter(n => n.effectiveStatus === 'in_progress').length,
    blocked: nodes.filter(n => n.effectiveStatus === 'blocked').length,
    notStarted: nodes.filter(n => n.effectiveStatus === 'not_started').length,
    discrepancies: nodes.filter(n => n.statusDiscrepancy).length,
  };

  const useVirtualization = flatRows.length > VIRTUALIZATION_THRESHOLD;

  return (
    <div>
      {/* Project selector */}
      <div style={styles.selector}>
        {projectsLoading ? (
          <span style={{ color: '#999' }}>Loading projects...</span>
        ) : projects.length === 0 ? (
          <span style={{ color: '#999' }}>No projects found</span>
        ) : (
          <select
            value={selectedProjectId || ''}
            onChange={e => setSelectedProjectId(e.target.value || null)}
            style={styles.select}
          >
            <option value="">Select a project…</option>
            {projects.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </div>

      {!selectedProjectId && (
        <div style={styles.empty}>
          <span style={styles.emptyIcon}>📊</span>
          <h3>Select a project to view health</h3>
          <p>Choose a project from the dropdown above.</p>
        </div>
      )}

      {selectedProjectId && healthLoading && (
        <div style={styles.loading}>Loading project health...</div>
      )}

      {healthError && (
        <div style={styles.error}>Error: {healthError}</div>
      )}

      {selectedProjectId && !healthLoading && !healthError && (
        <>
          {/* Summary strip */}
          <div style={styles.summaryStrip}>
            <SummaryStat label="Total" value={summary.total} color="#333" />
            <SummaryStat label="Done" value={summary.done} color={STATUS_COLORS.done} />
            <SummaryStat label="In Progress" value={summary.inProgress} color={STATUS_COLORS.in_progress} />
            <SummaryStat label="Blocked" value={summary.blocked} color={STATUS_COLORS.blocked} />
            <SummaryStat label="Not Started" value={summary.notStarted} color={STATUS_COLORS.not_started} />
            {summary.discrepancies > 0 && (
              <SummaryStat label="⚠ Discrepancies" value={summary.discrepancies} color="#e67e22" />
            )}
          </div>

          {/* Progress bar */}
          {summary.total > 0 && (
            <div style={styles.progressBar}>
              <div style={{ ...styles.progressSegment, width: `${(summary.done / summary.total) * 100}%`, background: STATUS_COLORS.done }} />
              <div style={{ ...styles.progressSegment, width: `${(summary.inProgress / summary.total) * 100}%`, background: STATUS_COLORS.in_progress }} />
              <div style={{ ...styles.progressSegment, width: `${(summary.blocked / summary.total) * 100}%`, background: STATUS_COLORS.blocked }} />
              <div style={{ ...styles.progressSegment, width: `${(summary.notStarted / summary.total) * 100}%`, background: STATUS_COLORS.not_started }} />
            </div>
          )}

          {/* Tree view */}
          <div style={styles.treeContainer} ref={containerRef}>
            {flatRows.length === 0 ? (
              <div style={{ ...styles.empty, padding: 40 }}>No nodes in this project yet.</div>
            ) : useVirtualization ? (
              /* Virtualized rendering for large trees (>100 rows) */
              <List
                height={Math.min(containerHeight, flatRows.length * ROW_HEIGHT)}
                itemCount={flatRows.length}
                itemSize={ROW_HEIGHT}
                width="100%"
                itemData={{ rows: flatRows, toggleExpand }}
              >
                {VirtualRow}
              </List>
            ) : (
              /* Direct rendering for small trees */
              flatRows.map((row, idx) => (
                <TreeRowComponent
                  key={row.node.id}
                  row={row}
                  onToggle={toggleExpand}
                />
              ))
            )}
          </div>

          {useVirtualization && (
            <div style={{ fontSize: 11, color: '#888', marginTop: 4, textAlign: 'right' }}>
              Showing {flatRows.length} rows (virtualized)
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SummaryStat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div style={styles.stat}>
      <div style={{ ...styles.statValue, color }}>{value}</div>
      <div style={styles.statLabel}>{label}</div>
    </div>
  );
}

// Virtualized row renderer for react-window
function VirtualRow({ index, style, data }: {
  index: number;
  style: React.CSSProperties;
  data: { rows: FlatRow[]; toggleExpand: (id: string) => void };
}) {
  const row = data.rows[index];
  return (
    <div style={style}>
      <TreeRowComponent row={row} onToggle={data.toggleExpand} />
    </div>
  );
}

function TreeRowComponent({ row, onToggle }: { row: FlatRow; onToggle: (id: string) => void }) {
  const { node, depth, hasChildren, isExpanded } = row;

  return (
    <div
      style={{
        ...styles.treeRow,
        paddingLeft: 16 + depth * 24,
        background: node.statusDiscrepancy ? '#fef3c7' : undefined,
      }}
    >
      {hasChildren ? (
        <button onClick={() => onToggle(node.id)} style={styles.expandBtn}>
          {isExpanded ? '▾' : '▸'}
        </button>
      ) : (
        <span style={styles.expandPlaceholder} />
      )}

      <span style={{ ...styles.statusDot, background: STATUS_COLORS[node.effectiveStatus] }} />

      <span style={styles.treeNodeTitle}>
        {node.title}
      </span>

      {node.effectiveStatus !== node.status && (
        <span style={styles.effectiveLabel}>
          {STATUS_LABELS[node.status]} → {STATUS_LABELS[node.effectiveStatus]}
        </span>
      )}

      {node.statusDiscrepancy && (
        <span style={styles.discrepancyBadge} title="Status says in_progress but has unresolved active blockers">
          ⚠
        </span>
      )}

      {node.unresolvedDependencies.length > 0 && (
        <span style={styles.blockerCount}>
          {node.unresolvedDependencies.length} blocker{node.unresolvedDependencies.length > 1 ? 's' : ''}
        </span>
      )}

      <span style={styles.ownerLabel}>{node.ownerName}</span>

      {node.teamName && (
        <span style={styles.teamLabel}>{node.teamName}</span>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  selector: { marginBottom: 20 },
  select: { padding: '8px 12px', fontSize: 15, borderRadius: 8, border: '1px solid #ddd', minWidth: 260, background: '#fff' },
  loading: { padding: 40, textAlign: 'center', color: '#999' },
  error: { padding: 20, color: '#e74c3c', background: '#fdf0ef', borderRadius: 8 },
  empty: { padding: 60, textAlign: 'center', color: '#666' },
  emptyIcon: { fontSize: 48, display: 'block', marginBottom: 16 },
  summaryStrip: { display: 'flex', gap: 24, marginBottom: 16, flexWrap: 'wrap' },
  stat: { textAlign: 'center' },
  statValue: { fontSize: 28, fontWeight: 700 },
  statLabel: { fontSize: 12, color: '#888', marginTop: 2 },
  progressBar: { display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: '#f0f0f0', marginBottom: 24 },
  progressSegment: { height: '100%', transition: 'width 0.3s ease' },
  treeContainer: { background: '#fff', borderRadius: 10, border: '1px solid #e8e8e8', overflow: 'hidden' },
  treeRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderBottom: '1px solid #f5f5f5', fontSize: 14 },
  expandBtn: { background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, width: 20, textAlign: 'center', color: '#888', padding: 0 },
  expandPlaceholder: { width: 20, display: 'inline-block' },
  statusDot: { width: 10, height: 10, borderRadius: '50%', flexShrink: 0 },
  treeNodeTitle: { fontWeight: 500, color: '#1a1a2e' },
  effectiveLabel: { fontSize: 11, color: '#e67e22', fontWeight: 500 },
  discrepancyBadge: { fontSize: 16, cursor: 'help' },
  blockerCount: { fontSize: 11, background: '#fde8e8', color: '#e74c3c', padding: '2px 6px', borderRadius: 3, fontWeight: 600 },
  ownerLabel: { fontSize: 12, color: '#888', marginLeft: 'auto' },
  teamLabel: { fontSize: 11, color: '#aaa', background: '#f5f5f5', padding: '2px 6px', borderRadius: 3 },
};
