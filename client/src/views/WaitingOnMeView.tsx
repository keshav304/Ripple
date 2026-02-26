import { useFetch } from '../hooks/useFetch';
import { views, edges as edgesApi } from '../services/api';
import type { WaitingOnMeEntry } from '../types';

const STATUS_COLORS: Record<string, string> = {
  not_started: '#95a5a6',
  in_progress: '#3498db',
  blocked: '#e74c3c',
  done: '#27ae60',
};

export function WaitingOnMeView() {
  const { data, loading, error, refetch } = useFetch(() => views.waitingOnMe(), []);

  if (loading) return <div style={styles.loading}>Loading...</div>;
  if (error) return <div style={styles.error}>Error: {error}</div>;

  const waiting: WaitingOnMeEntry[] = data?.waiting || [];

  if (waiting.length === 0) {
    return (
      <div style={styles.empty}>
        <span style={styles.emptyIcon}>👍</span>
        <h3>Nobody is waiting on you</h3>
        <p>No unresolved dependencies point to your work.</p>
      </div>
    );
  }

  // Group by "my node" (the thing people are waiting on)
  const grouped = new Map<string, WaitingOnMeEntry[]>();
  for (const entry of waiting) {
    const list = grouped.get(entry.myNodeId) || [];
    list.push(entry);
    grouped.set(entry.myNodeId, list);
  }

  const handleAck = async (edgeId: string) => {
    try {
      await edgesApi.acknowledge(edgeId);
      refetch();
    } catch (err: any) {
      alert(err.message);
    }
  };

  return (
    <div>
      <div style={styles.header}>
        <p style={styles.subtitle}>
          {waiting.length} team{waiting.length > 1 ? 's' : ''} waiting on {grouped.size} of your items
        </p>
        <button onClick={refetch} style={styles.refreshBtn}>↻ Refresh</button>
      </div>

      {Array.from(grouped.entries()).map(([myNodeId, entries]) => {
        const first = entries[0];
        const totalDownstream = entries.reduce((sum, e) => sum + e.downstreamCount, 0);

        return (
          <div key={myNodeId} style={styles.card}>
            {/* Your node that others depend on */}
            <div style={styles.myNodeRow}>
              <span style={{ ...styles.statusDot, background: STATUS_COLORS[first.myNodeStatus] }} />
              <span style={styles.nodeTitle}>{first.myNodeTitle}</span>
              <span style={styles.statusLabel}>{first.myNodeStatus.replace('_', ' ')}</span>
              {totalDownstream > 0 && (
                <span style={styles.impactBadge}>
                  {totalDownstream} downstream
                </span>
              )}
            </div>

            {/* Who is waiting */}
            <div style={styles.waitersSection}>
              <span style={styles.waitersLabel}>Waiting on this:</span>
              {entries.map(entry => {
                const urgencyColor = entry.waitingDays >= 7 ? '#e74c3c' : entry.waitingDays >= 3 ? '#f39c12' : '#95a5a6';
                const urgencyLabel = entry.waitingDays === 0 ? 'today' : `${entry.waitingDays}d`;
                return (
                <div key={entry.edgeId} style={styles.waiterRow}>
                  <span style={{ ...styles.urgencyBadge, background: urgencyColor }}>{urgencyLabel}</span>
                  <span style={styles.waiterArrow}>←</span>
                  <span style={styles.waiterTitle}>{entry.waitingNodeTitle}</span>
                  <span style={styles.waiterOwner}>{entry.waitingNodeOwnerName}</span>
                  <span style={{
                    ...styles.modeBadge,
                    background: entry.edgeMode === 'active_blocker' ? '#e74c3c' : '#f39c12'
                  }}>
                    {entry.edgeMode === 'active_blocker' ? 'BLOCKED' : 'PLANNED'}
                  </span>
                  {entry.edgeStatus === 'ack_pending' && (
                    <div style={styles.ackActions}>
                      <button onClick={() => handleAck(entry.edgeId)} style={styles.gotItBtn}>Got it</button>
                    </div>
                  )}
                  {entry.downstreamCount > 0 && (
                    <span style={styles.downstreamNote}>+{entry.downstreamCount} downstream</span>
                  )}
                </div>
                );
              })}
            </div>
          </div>
        );
      })}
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
  card: { background: '#fff', borderRadius: 10, padding: 20, marginBottom: 16, border: '1px solid #e8e8e8' },
  myNodeRow: { display: 'flex', alignItems: 'center', gap: 8 },
  statusDot: { width: 10, height: 10, borderRadius: '50%', flexShrink: 0 },
  nodeTitle: { fontSize: 16, fontWeight: 600, color: '#1a1a2e' },
  statusLabel: { fontSize: 12, color: '#888', textTransform: 'capitalize' },
  impactBadge: { fontSize: 11, background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: 4, fontWeight: 600, marginLeft: 'auto' },
  waitersSection: { marginTop: 12, paddingLeft: 12, borderLeft: '2px solid #f39c12' },
  waitersLabel: { fontSize: 11, color: '#999', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, display: 'block', marginBottom: 6 },
  waiterRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', flexWrap: 'wrap' },
  waiterArrow: { color: '#ccc', fontSize: 14 },
  waiterTitle: { fontSize: 14, fontWeight: 500, color: '#333' },
  waiterOwner: { fontSize: 12, color: '#888' },
  modeBadge: { fontSize: 10, fontWeight: 700, color: '#fff', padding: '2px 6px', borderRadius: 3, letterSpacing: 0.5 },
  downstreamNote: { fontSize: 11, color: '#f39c12', fontWeight: 500, marginLeft: 4 },
  urgencyBadge: { fontSize: 10, fontWeight: 700, color: '#fff', padding: '2px 6px', borderRadius: 3, minWidth: 28, textAlign: 'center' },
  ackActions: { display: 'flex', gap: 6, marginLeft: 8 },
  gotItBtn: { padding: '3px 10px', background: '#27ae60', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 600 },
};
