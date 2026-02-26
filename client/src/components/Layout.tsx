import { ReactNode, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useFetch } from '../hooks/useFetch';
import { notifications as notifApi } from '../services/api';

interface LayoutProps {
  children: ReactNode;
  activeView: string;
  onViewChange: (view: string) => void;
}

export function Layout({ children, activeView, onViewChange }: LayoutProps) {
  const { user, logout } = useAuth();
  const { data: notifData, refetch: refetchNotifs } = useFetch(() => notifApi.unread(), []);
  const unreadCount = notifData?.count || 0;
  const [showNotifs, setShowNotifs] = useState(false);

  const navItems = [
    { key: 'my-blockers', label: '🔴 My Blockers', desc: 'What am I waiting on?' },
    { key: 'waiting-on-me', label: '🟡 Waiting on Me', desc: 'Who needs my work?' },
    { key: 'project-health', label: '🟢 Project Health', desc: 'Full project view' },
  ];

  return (
    <div style={styles.wrapper}>
      {/* Sidebar */}
      <nav style={styles.sidebar}>
        <div style={styles.brand}>
          <span style={styles.brandIcon}>◈</span> Ripple
        </div>

        <div style={styles.navSection}>
          <span style={styles.navLabel}>COORDINATION VIEWS</span>
          {navItems.map(item => (
            <button
              key={item.key}
              onClick={() => onViewChange(item.key)}
              style={{
                ...styles.navItem,
                ...(activeView === item.key ? styles.navItemActive : {}),
              }}
            >
              <span>{item.label}</span>
              <span style={styles.navDesc}>{item.desc}</span>
            </button>
          ))}
        </div>

        <div style={styles.userSection}>
          <div style={styles.userName}>{user?.name}</div>
          <div style={styles.userEmail}>{user?.email}</div>
          <button onClick={logout} style={styles.logoutBtn}>Sign Out</button>
        </div>
      </nav>

      {/* Main content */}
      <main style={styles.main}>
        {/* Top bar */}
        <header style={styles.topBar}>
          <h2 style={styles.viewTitle}>
            {navItems.find(n => n.key === activeView)?.label || 'Ripple'}
          </h2>
          <button
            onClick={() => { setShowNotifs(prev => { const next = !prev; if (next) refetchNotifs(); return next; }); }}
            style={styles.notifBtn}
          >
            🔔 {unreadCount > 0 && <span style={styles.badge}>{unreadCount}</span>}
          </button>
        </header>

        {/* Notification dropdown */}
        {showNotifs && notifData && (
          <div style={styles.notifPanel}>
            <div style={styles.notifHeader}>
              <strong>Notifications</strong>
              {unreadCount > 0 && (
                <button
                  onClick={async () => { try { await notifApi.markAllRead(); refetchNotifs(); } catch (err: any) { alert(err.message || 'Failed to mark notifications as read'); } }}
                  style={styles.markAllBtn}
                >
                  Mark all read
                </button>
              )}
            </div>
            {notifData.notifications.length === 0 ? (
              <p style={styles.emptyNotif}>No unread notifications</p>
            ) : (
              notifData.notifications.map((n: any) => (
                <div key={n.id} style={styles.notifItem}>
                  <div style={styles.notifTitle}>{n.title}</div>
                  {n.body && <div style={styles.notifBody}>{n.body}</div>}
                  <div style={styles.notifTime}>{new Date(n.createdAt).toLocaleString()}</div>
                </div>
              ))
            )}
          </div>
        )}

        {/* View content */}
        <div style={styles.content}>
          {children}
        </div>
      </main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrapper: { display: 'flex', height: '100vh', background: '#f5f6f8' },
  sidebar: { width: 260, background: '#1a1a2e', color: '#fff', display: 'flex', flexDirection: 'column', padding: '20px 0', flexShrink: 0 },
  brand: { fontSize: 22, fontWeight: 700, padding: '0 20px 20px', borderBottom: '1px solid rgba(255,255,255,0.1)' },
  brandIcon: { fontSize: 24 },
  navSection: { flex: 1, padding: '16px 0' },
  navLabel: { fontSize: 10, fontWeight: 600, letterSpacing: 1, color: 'rgba(255,255,255,0.4)', padding: '0 20px', display: 'block', marginBottom: 8 },
  navItem: { display: 'flex', flexDirection: 'column', width: '100%', padding: '10px 20px', border: 'none', background: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', textAlign: 'left', fontSize: 14, transition: 'all 0.15s' },
  navItemActive: { background: 'rgba(255,255,255,0.1)', color: '#fff', borderLeft: '3px solid #4ecdc4' },
  navDesc: { fontSize: 11, color: 'rgba(255,255,255,0.35)', marginTop: 2 },
  userSection: { padding: '16px 20px', borderTop: '1px solid rgba(255,255,255,0.1)' },
  userName: { fontWeight: 600, fontSize: 14 },
  userEmail: { fontSize: 12, color: 'rgba(255,255,255,0.5)', marginTop: 2 },
  logoutBtn: { marginTop: 8, padding: '4px 12px', background: 'rgba(255,255,255,0.1)', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 12 },
  main: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' },
  topBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 32px', background: '#fff', borderBottom: '1px solid #e5e7eb' },
  viewTitle: { fontSize: 18, fontWeight: 600, color: '#1a1a2e' },
  notifBtn: { position: 'relative', background: 'none', border: '1px solid #e5e7eb', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 16 },
  badge: { position: 'absolute', top: -6, right: -6, background: '#e74c3c', color: '#fff', borderRadius: '50%', width: 18, height: 18, fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 },
  notifPanel: { position: 'absolute', right: 32, top: 60, width: 380, background: '#fff', borderRadius: 8, boxShadow: '0 4px 24px rgba(0,0,0,0.12)', zIndex: 100, maxHeight: 400, overflowY: 'auto' },
  notifHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid #eee' },
  markAllBtn: { background: 'none', border: 'none', color: '#3498db', cursor: 'pointer', fontSize: 12 },
  emptyNotif: { padding: 24, textAlign: 'center', color: '#999', fontSize: 13 },
  notifItem: { padding: '10px 16px', borderBottom: '1px solid #f0f0f0' },
  notifTitle: { fontSize: 13, fontWeight: 500, color: '#333' },
  notifBody: { fontSize: 12, color: '#666', marginTop: 4, whiteSpace: 'pre-line' },
  notifTime: { fontSize: 11, color: '#aaa', marginTop: 4 },
  content: { flex: 1, overflow: 'auto', padding: 32 },
};
