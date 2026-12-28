import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import './index.css';
import { API_MODE } from './config';
import { createHttpApiClient } from './services/http';
import { createMockServices } from './services/mock';
import { createRealtimeManager } from './services/realtime';
import { createRealtimeCallController } from './services/realtime/call';
import { createRealChat } from './services/realtime/chat';
import { createRealMediaPipeline } from './services/realtime/media';
import { createPeerConnectionManager } from './services/realtime/peer';
import { ServicesProvider } from './services/context';
import { AppStateProvider } from './state/appState';
import { AppErrorBoundary } from './features/shell/ErrorBoundary';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// Phase 3: the session and account operations are real when JINGLE_PUBLIC_API_MODE=real; the rest stay mocks until Phases 4 to 7.
const mocks = createMockServices();
const realServices = () => {
  // Phase 5: the live online count and saved-user notifications come from the Realtime Gateway.
  const realtime = createRealtimeManager({ notifications: mocks.notifications });
  // Phase 7: camera and microphone, the peer connection, chat and Recent Users are real in real mode.
  const media = createRealMediaPipeline();
  const peer = createPeerConnectionManager({ realtime, media });
  const chat = createRealChat({ realtime });
  return {
    ...mocks,
    api: createHttpApiClient({
      fallback: mocks.api,
      pageSession: realtime.pageSessionId,
      onAccountSwitched: () => mocks.recent.clear(),
      onSessionChanged: () => realtime.reconnect(),
    }),
    realtime,
    media,
    peer,
    chat,
    call: createRealtimeCallController({ realtime, peer, chat, recent: mocks.recent }),
  };
};
const services = API_MODE === 'real' ? realServices() : mocks;

createRoot(root).render(
  <StrictMode>
    <ServicesProvider services={services}>
      <AppStateProvider>
        <BrowserRouter>
          <AppErrorBoundary>
            <App />
          </AppErrorBoundary>
        </BrowserRouter>
      </AppStateProvider>
    </ServicesProvider>
  </StrictMode>,
);
