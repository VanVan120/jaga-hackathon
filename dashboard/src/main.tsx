import { useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardView } from './dashboard.tsx';
import { createDashboardSession, emptyModel, type DashboardSession } from './dashboard-state.ts';
import { readTheme, saveTheme, type Theme } from './theme.ts';
import './styles.css';
import './incident-banner.css';
import './change-view.css';
import './motion.css';
import './motion-strong.css';
import './reset-confirm.css';

function Dashboard() {
  const [model, setModel] = useState(emptyModel);
  const [session, setSession] = useState<DashboardSession>();
  const [theme, setTheme] = useState(() => readTheme(localStorage, matchMedia('(prefers-color-scheme: dark)').matches));

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const current = createDashboardSession(setModel);
    setSession(current);
    return current.stop;
  }, []);

  function chooseTheme(value: Theme) {
    saveTheme(localStorage, value);
    setTheme(value);
  }

  return <DashboardView model={model} theme={theme} onThemeChange={chooseTheme} commands={session} />;
}

createRoot(document.getElementById('root')!).render(<Dashboard />);
