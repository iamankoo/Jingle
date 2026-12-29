import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { API_MODE, showMockPanel } from './config';
import { useServices } from './services/context';
import { useObservable } from './services/observable';
import { ELSEWHERE_TEXT } from './features/call/elsewhere';
import { AboutPage } from './features/home/AboutPage';
import { HomePage } from './features/home/HomePage';
import { CallPage } from './features/call/CallPage';
import { FindPage } from './features/find/FindPage';
import { AccountPage } from './features/account/AccountPage';
import { LoginPage, RegisterPage } from './features/account/AuthPages';
import { BlockedPage, RecentPage, RequestsPage, SavedPage } from './features/social/ListPages';
import { SettingsPage } from './features/settings/SettingsPage';
import { AppShell } from './features/shell/AppShell';
import { RegisteredOnly, RequireActiveAccount, RequireUsername } from './features/shell/guards';
import { MockBanner } from './features/shell/MockBanner';
import { NotFound } from './features/shell/NotFound';
import { SessionGate } from './features/shell/SessionGate';

/**
 * Test only: throws while rendering, so the error boundary can be exercised in a real browser. The route exists only where
 * the mock panel does (mock services AND a development or JINGLE_PUBLIC_MOCK_PANEL build); a real-mode build, which is what
 * is deployed, has no such route (e2e-real/error-boundary-probe.spec.ts proves it).
 */
function RenderErrorProbe(): never {
  throw new Error('probe: render failed while showing hunter2-typed-secret');
}

/**
 * Real mode only: a match found while the person is elsewhere (an accepted connection request) takes them to the call
 * screen. In mock mode the call screen owns this, so nothing changes there.
 */
function CallRedirect() {
  const { call } = useServices();
  const state = useObservable(call.state);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (API_MODE === 'real' && state.status === 'active' && pathname !== '/call') void navigate('/call');
  }, [state.status, pathname, navigate]);
  return null;
}

/** Away from the call screen, a tab that does not own the search or call still says where it is (OD-17). */
function ElsewhereNotice() {
  const { call } = useServices();
  const state = useObservable(call.state);
  const { pathname } = useLocation();
  if (state.status !== 'elsewhere' || pathname === '/call') return null;
  return (
    <p role="status" className="border-b border-line bg-surface-alt px-4 py-2 text-center text-sm">
      {ELSEWHERE_TEXT}
    </p>
  );
}

/** Routes never contain ARIL or call IDs (frontend-architecture.md §3.1). */
export function App() {
  // The call screen fills exactly the screen (the video and controls share what is left under the banner and header).
  const onCall = useLocation().pathname === '/call';
  return (
    <div className={onCall ? 'flex h-dvh flex-col' : 'flex min-h-dvh flex-col'}>
      <MockBanner />
      <SessionGate>
        <CallRedirect />
        <ElsewhereNotice />
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<HomePage />} />
            <Route path="about" element={<AboutPage />} />
            <Route
              path="find"
              element={
                <RequireUsername>
                  <RequireActiveAccount>
                    <FindPage />
                  </RequireActiveAccount>
                </RequireUsername>
              }
            />
            <Route
              path="call"
              element={
                <RequireUsername>
                  <RequireActiveAccount>
                    <CallPage />
                  </RequireActiveAccount>
                </RequireUsername>
              }
            />
            <Route path="register" element={<RegisterPage />} />
            <Route path="login" element={<LoginPage />} />
            <Route
              path="saved"
              element={
                <RegisteredOnly feature="Saved users">
                  <SavedPage />
                </RegisteredOnly>
              }
            />
            <Route
              path="blocked"
              element={
                <RegisteredOnly feature="Blocked users">
                  <BlockedPage />
                </RegisteredOnly>
              }
            />
            <Route
              path="requests"
              element={
                <RegisteredOnly feature="Connection requests">
                  <RequestsPage />
                </RegisteredOnly>
              }
            />
            <Route path="recent" element={<RecentPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="home" element={<Navigate to="/" replace />} />
            {showMockPanel() ? <Route path="__test/render-error" element={<RenderErrorProbe />} /> : null}
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </SessionGate>
    </div>
  );
}
