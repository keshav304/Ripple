import { useState, useEffect } from 'react';
import { nodes as nodesApi, edges as edgesApi } from '../services/api';
import type { NodeStatus } from '../types';

interface MarkBlockedModalProps {
  nodeId: string;
  nodeTitle: string;
  projectId: string;
  onClose: () => void;
  onBlocked: () => void;
}

interface SearchResult {
  id: string;
  title: string;
  ownerName: string;
  teamName: string;
  status: string;
}

const STATUS_COLORS: Record<string, string> = {
  not_started: '#95a5a6',
  in_progress: '#3498db',
  blocked: '#e74c3c',
  done: '#27ae60',
};

export function MarkBlockedModal({ nodeId, nodeTitle, projectId, onClose, onBlocked }: MarkBlockedModalProps) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [context, setContext] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Search for nodes as user types
  useEffect(() => {
    if (search.length < 2) {
      setResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await nodesApi.getByProject(projectId);
        const allNodes: SearchResult[] = (res.nodes || [])
          .filter((n: any) => n.id !== nodeId) // exclude self
          .filter((n: any) =>
            n.title.toLowerCase().includes(search.toLowerCase()) ||
            n.ownerName?.toLowerCase().includes(search.toLowerCase()) ||
            n.teamName?.toLowerCase().includes(search.toLowerCase())
          )
          .map((n: any) => ({
            id: n.id,
            title: n.title,
            ownerName: n.ownerName || n.owner_name || 'Unknown',
            teamName: n.teamName || n.team_name || '',
            status: n.status,
          }));
        setResults(allNodes);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [search, projectId, nodeId]);

  const handleSubmit = async () => {
    if (!selectedId) return;
    setSubmitting(true);
    setError(null);

    try {
      await edgesApi.markBlocked(nodeId, selectedId, context || undefined);
      onBlocked();
    } catch (err: any) {
      setError(err.message || 'Failed to mark as blocked');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={styles.overlay} onClick={onClose}>
      <div style={styles.modal} onClick={e => e.stopPropagation()}>
        <div style={styles.header}>
          <h3 style={styles.title}>Mark as Blocked</h3>
          <button onClick={onClose} style={styles.closeBtn}>✕</button>
        </div>

        <p style={styles.subtitle}>
          What is blocking <strong>{nodeTitle}</strong>?
        </p>

        {/* Search */}
        <input
          type="text"
          placeholder="Search for the blocking task…"
          value={search}
          onChange={e => { setSearch(e.target.value); setSelectedId(null); }}
          style={styles.searchInput}
          autoFocus
        />

        {/* Results */}
        {loading && <div style={styles.searchStatus}>Searching...</div>}
        {!loading && search.length >= 2 && results.length === 0 && (
          <div style={styles.searchStatus}>No matching tasks found</div>
        )}

        {results.length > 0 && !selectedId && (
          <div style={styles.resultsList}>
            {results.map(r => (
              <button
                key={r.id}
                onClick={() => { setSelectedId(r.id); setSearch(r.title); }}
                style={styles.resultItem}
              >
                <span style={{ ...styles.statusDot, background: STATUS_COLORS[r.status] }} />
                <span style={styles.resultTitle}>{r.title}</span>
                <span style={styles.resultMeta}>{r.ownerName} · {r.teamName}</span>
              </button>
            ))}
          </div>
        )}

        {/* Selected confirmation */}
        {selectedId && (
          <div style={styles.selectedCard}>
            <span style={styles.selectedLabel}>Blocker:</span>
            <span style={styles.selectedTitle}>{search}</span>
          </div>
        )}

        {/* Context */}
        <textarea
          placeholder="Why is this blocking you? (optional, max 300 chars)"
          value={context}
          onChange={e => setContext(e.target.value.slice(0, 300))}
          style={styles.contextInput}
          rows={2}
        />
        <div style={styles.charCount}>{context.length}/300</div>

        {error && <div style={styles.error}>{error}</div>}

        {/* Actions */}
        <div style={styles.actions}>
          <button onClick={onClose} style={styles.cancelBtn}>Cancel</button>
          <button
            onClick={handleSubmit}
            disabled={!selectedId || submitting}
            style={{
              ...styles.submitBtn,
              opacity: !selectedId || submitting ? 0.5 : 1,
            }}
          >
            {submitting ? 'Marking…' : 'Mark as Blocked'}
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    background: 'rgba(0,0,0,0.5)', display: 'flex', justifyContent: 'center', alignItems: 'center',
    zIndex: 1000,
  },
  modal: {
    background: '#fff', borderRadius: 14, padding: 28, width: 480, maxHeight: '80vh',
    overflow: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.2)',
  },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  title: { fontSize: 18, fontWeight: 700, color: '#1a1a2e' },
  closeBtn: { background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: '#999', padding: 4 },
  subtitle: { fontSize: 14, color: '#666', marginBottom: 16 },
  searchInput: {
    width: '100%', padding: '10px 14px', fontSize: 14, border: '1px solid #ddd',
    borderRadius: 8, outline: 'none', marginBottom: 4,
  },
  searchStatus: { padding: '8px 0', fontSize: 13, color: '#999' },
  resultsList: {
    border: '1px solid #e8e8e8', borderRadius: 8, maxHeight: 200, overflow: 'auto',
    marginBottom: 12,
  },
  resultItem: {
    display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '10px 12px',
    background: 'none', border: 'none', borderBottom: '1px solid #f5f5f5',
    cursor: 'pointer', textAlign: 'left', fontSize: 14,
  },
  statusDot: { width: 8, height: 8, borderRadius: '50%', flexShrink: 0 },
  resultTitle: { fontWeight: 500, color: '#333' },
  resultMeta: { fontSize: 12, color: '#aaa', marginLeft: 'auto' },
  selectedCard: {
    display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px',
    background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8, marginBottom: 12,
  },
  selectedLabel: { fontSize: 12, fontWeight: 600, color: '#0284c7' },
  selectedTitle: { fontSize: 14, fontWeight: 500, color: '#1a1a2e' },
  contextInput: {
    width: '100%', padding: '10px 14px', fontSize: 13, border: '1px solid #ddd',
    borderRadius: 8, outline: 'none', resize: 'vertical',
  },
  charCount: { textAlign: 'right', fontSize: 11, color: '#ccc', marginTop: 2, marginBottom: 12 },
  error: { padding: 10, background: '#fdf0ef', color: '#e74c3c', borderRadius: 6, fontSize: 13, marginBottom: 12 },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 10 },
  cancelBtn: {
    padding: '8px 16px', background: '#f5f5f5', border: '1px solid #ddd',
    borderRadius: 8, cursor: 'pointer', fontSize: 14, color: '#666',
  },
  submitBtn: {
    padding: '8px 20px', background: '#e74c3c', color: '#fff', border: 'none',
    borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 600,
  },
};
