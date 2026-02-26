import { useFetch } from '../hooks/useFetch';
import { views } from '../services/api';
import type { MyBlockerEntry } from '../types';

const STATUS_COLORS: Record<string, string> = {
  not_started: '#95a5a6',
  in_progress: '#3498db',
  blocked: '#e74c3c',
  done: '#27ae60',
};

const MODE_LABELS: Record<string, { label: string; color: string }> = {
  active_blocker: { label: 'ACTIVE BLOCKER', color: '#e74c3c' },
  pending: { label: 'PLANNED', color: '#f39c12' },
};

export function MyBlockersView() {
  const { data, loading, error, refetch } = useFetch(() => views.myBlockers(), []);

  if (loading) return <div style={styles.loading}>Loading blockers...</div>;
  if (error) return <div style={styles.error}>Error: {error}</div>;

  const blockers: MyBlockerEntry[] = data?.blockers || [];

  if (blockers.length === 0) {
    return (
      <div style={styles.empty}>
        <span style={styles.emptyIcon}>✅</span>
        <h3>No blockers</h3>
        <p>Nothing is blocking your work right now.</p>
      </div>
    );
  }

  return (
    <div>
      <div style={styles.header}>
        <p style={styles.subtitle}>
          {blockers.length} item{blockers.length > 1 ? 's' : ''} blocked · Showing full root-blocker chain
        </p>
        <button onClick={refetch} style={styles.refreshBtn}>↻ Refresh</button>
      </div>

      {blockers.map(entry => (
        <div key={`${entry.blockedNodeId}-${entry.edgeId}`} style={styles.card}>
          {/* The blocked node (yours) */}
          <div style={styles.blockedRow}>
            <span style={{ ...styles.statusDot, background: STATUS_COLORS[entry.blockedNodeStatus] || '#999' }} />
            <span style={styles.nodeTitle}>{entry.blockedNodeTitle}</span>
            <span style={styles.projectBadge}>{entry.projectName}</span>
          </div>

          {/* Arrow + Direct blocker */}
          <div style={styles.chainSection}>
            <div style={styles.arrowDown}>↓ blocked by</div>
            <div style={styles.blockerItem}>
              <span style={{
                ...styles.modeBadge,
                background: MODE_LABELS[entry.edgeMode]?.color || '#999',
              }}>
                {MODE_LABELS[entry.edgeMode]?.label || entry.edgeMode}
              </span>
              <span style={{ ...styles.statusDot, background: STATUS_COLORS[entry.directBlockerStatus] || '#999' }} />
              <span style={styles.blockerTitle}>{entry.directBlockerTitle}</span>
              <span style={styles.ownerLabel}>→ {entry.directBlockerOwner}</span>
            </div>

            {/* Root blocker chain (transitive) */}
            {entry.rootBlockerChain.length > 0 && (
              <div style={styles.chainContainer}>
                <div style={styles.chainLabel}>Root blocker chain:</div>
                {entry.rootBlockerChain.map((item, i) => (
                  <div key={item.nodeId} style={{ ...styles.chainItem, paddingLeft: 20 + item.depth * 16 }}>
                    <span style={styles.chainArrow}>↳</span>
                    <span style={{ ...styles.statusDot, background: STATUS_COLORS[item.nodeStatus] || '#999' }} />
                    <span style={styles.chainNodeTitle}>{item.nodeTitle}</span>
                    <span style={styles.chainOwner}>{item.ownerName}</span>
                    {item.teamName && <span style={styles.chainTeam}>({item.teamName})</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  loading: { padding: 40, textAlign: 'center', color: '#999' },
  error: { padding: 20, color: '#e74c3c', background: '#fdf0ef', borderRadius: 8 },
  empty: { padding: 60, textAlign: 'center', color: '#666' },
  emptyIcon: { fontSize: 48, display: 'block', marginBottom: 16 },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  subtitle: { color: '#666', fontSize: 14 },
  refreshBtn: { background: 'none', border: '1px solid #ddd', borderRadius: 6, padding: '4px 12px', cursor: 'pointer', fontSize: 13 },
  card: { background: '#fff', borderRadius: 10, padding: 20, marginBottom: 16, border: '1px solid #e8e8e8', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' },
  blockedRow: { display: 'flex', alignItems: 'center', gap: 8 },
  statusDot: { width: 10, height: 10, borderRadius: '50%', display: 'inline-block', flexShrink: 0 },
  nodeTitle: { fontSize: 16, fontWeight: 600, color: '#1a1a2e' },
  projectBadge: { fontSize: 11, background: '#f0f2f5', color: '#666', padding: '2px 8px', borderRadius: 4, marginLeft: 'auto' },
  chainSection: { marginTop: 12, paddingLeft: 12, borderLeft: '2px solid #e74c3c' },
  arrowDown: { fontSize: 12, color: '#e74c3c', fontWeight: 500, margin: '4px 0 8px' },
  blockerItem: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' },
  modeBadge: { fontSize: 10, fontWeight: 700, color: '#fff', padding: '2px 6px', borderRadius: 3, letterSpacing: 0.5 },
  blockerTitle: { fontSize: 14, fontWeight: 500, color: '#333' },
  ownerLabel: { fontSize: 12, color: '#888' },
  chainContainer: { marginTop: 8, padding: '8px 0 0' },
  chainLabel: { fontSize: 11, color: '#999', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 },
  chainItem: { display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0', fontSize: 13 },
  chainArrow: { color: '#ccc', fontSize: 14 },
  chainNodeTitle: { color: '#555', fontWeight: 500 },
  chainOwner: { color: '#888', fontSize: 12 },
  chainTeam: { color: '#aaa', fontSize: 11 },
};
