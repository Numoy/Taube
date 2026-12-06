import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { WorkspaceBoundary } from './app/WorkspaceBoundary';
import { readStorage } from './components/storage';
import './styles/base.css';
import './styles/editor-results.css';
import './styles/connection-dialog.css';
import './styles/menus-popups.css';
import './styles/workbench-overrides.css';
import './styles/design-tokens.css';
import './app/workspace-design.css';
import './app/workspace-services-design.css';
import './grid/grid-design.css';
import './styles/dialog-chrome.css';
import './styles/dialog-projects-actions.css';
import './styles/dialog-controls.css';
document.documentElement.dataset.theme = readStorage('fieldwork-theme') ?? 'dark';
createRoot(document.getElementById('root')!).render(
  <WorkspaceBoundary>
    <App />
  </WorkspaceBoundary>,
);
