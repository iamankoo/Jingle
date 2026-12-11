import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import './index.css';
import { createMockServices } from './services/mock';
import { ServicesProvider } from './services/context';
import { AppStateProvider } from './state/appState';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// Phase 2: every service is a mock. Phases 3 to 7 swap real implementations in here.
const services = createMockServices();

createRoot(root).render(
  <StrictMode>
    <ServicesProvider services={services}>
      <AppStateProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AppStateProvider>
    </ServicesProvider>
  </StrictMode>,
);
