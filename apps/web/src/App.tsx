import { Navigate, Route, Routes } from 'react-router';
import { AboutPage } from './features/home/AboutPage';
import { HomePage } from './features/home/HomePage';
import { CallPage } from './features/call/CallPage';
import { FindPage } from './features/find/FindPage';
import { LoginPage, RegisterPage } from './features/account/AuthPages';
import { BlockedPage, RecentPage, RequestsPage, SavedPage } from './features/social/ListPages';
import { SettingsPage } from './features/settings/SettingsPage';
import { AppShell } from './features/shell/AppShell';
import { RegisteredOnly, RequireActiveAccount, RequireUsername } from './features/shell/guards';
import { MockBanner } from './features/shell/MockBanner';
import { NotFound } from './features/shell/NotFound';
import { SessionGate } from './features/shell/SessionGate';

/** Routes never contain ARIL or call IDs (frontend-architecture.md §3.1). */
export function App() {
  return (
    <div className="flex min-h-dvh flex-col">
      <MockBanner />
      <SessionGate>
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
            <Route path="home" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </SessionGate>
    </div>
  );
}
