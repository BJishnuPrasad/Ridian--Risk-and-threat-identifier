import { view } from '@forge/bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import './styles.css';
import { App } from './App';
import { followJiraTheme } from './look';
import { SettingsPage } from './pages/Settings';

async function start() {
  // Follows the light or dark theme the person chose in Jira.
  await view.theme.enable().catch(() => undefined);
  followJiraTheme();
  const context = await view.getContext();
  const admin = (context.extension as { type?: string }).type === 'jira:adminPage';
  createRoot(document.getElementById('root')!).render(<StrictMode>{admin ? <div className="page"><SettingsPage /></div> : <App />}</StrictMode>);
}

void start();
