import { useState, FormEvent } from 'react';
import { useAuth } from '../hooks/useAuth';

export function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await login(email, password);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={styles.container}>
      <div style={styles.card}>
        <h1 style={styles.logo}>◈ Ripple</h1>
        <p style={styles.tagline}>Dependency Intelligence Platform</p>
        <form onSubmit={handleSubmit} style={styles.form}>
          <label htmlFor="login-email" style={{ fontSize: 13, fontWeight: 500, color: '#555' }}>Email</label>
          <input
            id="login-email"
            type="email"
            placeholder="Email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            style={styles.input}
            required
            autoComplete="email"
            aria-label="Email address"
            aria-describedby="login-error"
          />
          <label htmlFor="login-password" style={{ fontSize: 13, fontWeight: 500, color: '#555' }}>Password</label>
          <input
            id="login-password"
            type="password"
            placeholder="Password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            style={styles.input}
            required
            autoComplete="current-password"
            aria-label="Password"
            aria-describedby="login-error"
          />
          {error && <p id="login-error" style={styles.error}>{error}</p>}
          <button type="submit" style={styles.button} disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
        <p style={styles.hint}>Demo: alice/bob/charlie/diana@example.com · password123</p>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', background: '#f0f2f5' },
  card: { background: '#fff', borderRadius: 12, padding: '48px 40px', width: 400, boxShadow: '0 2px 12px rgba(0,0,0,0.08)' },
  logo: { fontSize: 32, fontWeight: 700, textAlign: 'center', color: '#1a1a2e' },
  tagline: { textAlign: 'center', color: '#666', marginTop: 4, marginBottom: 32, fontSize: 14 },
  form: { display: 'flex', flexDirection: 'column', gap: 12 },
  input: { padding: '10px 14px', border: '1px solid #ddd', borderRadius: 8, fontSize: 14, outline: 'none' },
  button: { padding: '10px 14px', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 8, fontSize: 14, cursor: 'pointer', fontWeight: 600, marginTop: 4 },
  error: { color: '#e74c3c', fontSize: 13, textAlign: 'center' },
  hint: { textAlign: 'center', color: '#999', fontSize: 12, marginTop: 16 },
};
