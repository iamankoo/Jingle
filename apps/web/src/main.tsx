import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import './index.css';
import { API_MODE } from './config';
import { createHttpApiClient } from './services/http';
import { createMockServices } from './services/mock';
import { createRealtimeManager } from './services/realtime';
import { ServicesProvider } from './services/context';
import { AppStateProvider } from './state/appState';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// Phase 3: the session and account operations are real when JINGLE_PUBLIC_API_MODE=real; the rest stay mocks until Phases 4 to 7.
const mocks = createMockServices();
const services =
  API_MODE === 'real'
    ? {
        ...mocks,
        api: createHttpApiClient({ fallback: mocks.api, onAccountSwitched: () => mocks.recent.clear() }),
        // Phase 5: the live online count and saved-user notifications come from the Realtime Gateway.
        realtime: createRealtimeManager({ notifications: mocks.notifications }),
      }
    : mocks;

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
