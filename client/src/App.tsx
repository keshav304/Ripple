import { useState } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { LoginPage } from './views/LoginPage';
import { Layout } from './components/Layout';
import { MyBlockersView } from './views/MyBlockersView';
import { WaitingOnMeView } from './views/WaitingOnMeView';
import { ProjectHealthView } from './views/ProjectHealthView';

type View = 'my-blockers' | 'waiting-on-me' | 'project-health';

const VIEW_TITLES: Record<View, string> = {
  'my-blockers': 'My Blockers',
  'waiting-on-me': 'Waiting on Me',
  'project-health': 'Project Health',
};

function AppContent() {
  const { user, loading } = useAuth();
  const [currentView, setCurrentView] = useState<View>('my-blockers');

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', color: '#999' }}>
        Loading...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <Layout activeView={currentView} onViewChange={(v: string) => setCurrentView(v as View)}>
      <h2 style={{ margin: '0 0 20px', fontSize: 22, color: '#1a1a2e' }}>
        {VIEW_TITLES[currentView]}
      </h2>
      {currentView === 'my-blockers' && <MyBlockersView />}
      {currentView === 'waiting-on-me' && <WaitingOnMeView />}
      {currentView === 'project-health' && <ProjectHealthView />}
    </Layout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
