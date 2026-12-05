import { useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardView } from './dashboard.tsx';
import { emptyModel, subscribeToDashboard } from './dashboard-state.ts';
import { readTheme, saveTheme, type Theme } from './theme.ts';
import './styles.css';

function Dashboard() {
  const [model, setModel] = useState(emptyModel);
  const [theme, setTheme] = useState(() => readTheme(localStorage, matchMedia('(prefers-color-scheme: dark)').matches));

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => subscribeToDashboard(setModel), []);

  function chooseTheme(value: Theme) {
    saveTheme(localStorage, value);
    setTheme(value);
  }

  return <DashboardView model={model} theme={theme} onThemeChange={chooseTheme} />;
}

createRoot(document.getElementById('root')!).render(<Dashboard />);
