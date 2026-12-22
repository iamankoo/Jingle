/** Overview, live, matchmaking and call monitoring, and analytics: aggregates only, nothing about a person. */
import { useLoad } from '../context';
import { Button, Card, Data, Page, Stats, Table, words } from '../ui';

interface Queue {
  waiting: number;
  relaxed: number;
  oldestWaitS: number;
}
interface Calls {
  connecting: number;
  active: number;
  longestActiveS: number;
}
interface Accounts {
  registered: number;
  guests: number;
  pendingDeletion: number;
}
interface Hour {
  hour: string;
  values: Record<string, number>;
}
interface Monitoring {
  online: number | null;
  queue: Queue;
  calls: Calls;
  hourly: Hour[] | null;
  services: { database: boolean; ephemeralStore: boolean };
}
interface Overview {
  accounts: Accounts;
  queue: Queue;
  calls: Calls;
  reports: { open: number; underage: number; oldestOpenS: number };
  activeSanctions: number;
  matchmakingPaused: boolean;
}

const duration = (s: number): string =>
  s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
const up = (ok: boolean) => (ok ? 'Up' : 'Down');

function Hours({ hourly, names }: { hourly: Hour[] | null; names: readonly string[] }) {
  if (!hourly) return <p className="text-ink-soft">Activity counters are not available right now.</p>;
  const busy = hourly.filter((h) => names.some((n) => (h.values[n] ?? 0) > 0)).reverse();
  return (
    <Table
      caption="Activity per hour"
      head={['Hour', ...names.map(words)]}
      rows={busy.map((h) => [h.hour, [new Date(h.hour).toLocaleString(), ...names.map((n) => h.values[n] ?? 0)]])}
      empty="No activity in the last 24 hours."
    />
  );
}

export function OverviewPage() {
  const { state, reload } = useLoad<Overview>('/overview');
  return (
    <Page title="Overview" description="Platform health and headline figures.">
      <div>
        <Button onClick={reload}>Refresh</Button>
      </div>
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            {d.matchmakingPaused ? (
              <p role="alert" className="rounded-card bg-danger/10 p-3 font-semibold text-danger">
                Matchmaking is paused.
              </p>
            ) : null}
            <Stats
              values={[
                ['Registered accounts', d.accounts.registered],
                ['Active guests', d.accounts.guests],
                ['Pending deletion', d.accounts.pendingDeletion],
                ['People searching', d.queue.waiting],
                ['Active calls', d.calls.active],
                ['Open reports', d.reports.open],
                ['Open underage reports', d.reports.underage],
                ['Oldest open report', d.reports.open ? duration(d.reports.oldestOpenS) : '—'],
                ['Sanctions in effect', d.activeSanctions],
              ]}
            />
          </>
        )}
      </Data>
    </Page>
  );
}

function useMonitoring() {
  return useLoad<Monitoring>('/monitoring');
}

export function LivePage() {
  const { state, reload } = useMonitoring();
  return (
    <Page title="Live monitoring" description="How many people are online now, and whether the stores answer.">
      <div>
        <Button onClick={reload}>Refresh</Button>
      </div>
      <Data state={state} reload={reload}>
        {(d) => (
          <Stats
            values={[
              ['Online now', d.online ?? 'Unavailable'],
              ['Database', up(d.services.database)],
              ['Live data store', up(d.services.ephemeralStore)],
            ]}
          />
        )}
      </Data>
    </Page>
  );
}

export function MatchmakingPage() {
  const { state, reload } = useMonitoring();
  return (
    <Page title="Matchmaking monitoring" description="Queue size, waiting time and match outcomes.">
      <div>
        <Button onClick={reload}>Refresh</Button>
      </div>
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            <Stats
              values={[
                ['People searching', d.queue.waiting],
                ['In the relaxed stage', d.queue.relaxed],
                ['Longest wait', d.queue.waiting ? duration(d.queue.oldestWaitS) : '—'],
              ]}
            />
            <Card title="Last 24 hours">
              <Hours hourly={d.hourly} names={['matching_joined', 'matching_matched', 'matching_relaxed']} />
            </Card>
          </>
        )}
      </Data>
    </Page>
  );
}

export function CallsPage() {
  const { state, reload } = useMonitoring();
  return (
    <Page title="Active-call monitoring" description="Counts and durations only. Calls cannot be watched or heard.">
      <div>
        <Button onClick={reload}>Refresh</Button>
      </div>
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            <Stats
              values={[
                ['Connecting', d.calls.connecting],
                ['Active', d.calls.active],
                ['Longest active call', d.calls.active ? duration(d.calls.longestActiveS) : '—'],
              ]}
            />
            <Card title="Calls ended, last 24 hours">
              <Hours hourly={d.hourly} names={['calls_ended']} />
            </Card>
          </>
        )}
      </Data>
    </Page>
  );
}

export function AnalyticsPage() {
  const { state, reload } = useLoad<{
    accounts: Accounts;
    activeSanctions: number;
    reportsByCategory: Record<string, number>;
    reportsByStatus: Record<string, number>;
  }>('/analytics');
  return (
    <Page
      title="Analytics"
      description="Accounts and reports. Longer usage history and regional figures are not collected."
    >
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            <Stats
              values={[
                ['Registered accounts', d.accounts.registered],
                ['Active guests', d.accounts.guests],
                ['Sanctions in effect', d.activeSanctions],
              ]}
            />
            <Card title="Reports in the last 30 days, by category">
              <Table
                caption="Reports by category"
                head={['Category', 'Reports']}
                rows={Object.entries(d.reportsByCategory).map(([k, v]) => [k, [words(k), v]])}
                empty="No reports."
              />
            </Card>
            <Card title="Reports in the last 30 days, by status">
              <Table
                caption="Reports by status"
                head={['Status', 'Reports']}
                rows={Object.entries(d.reportsByStatus).map(([k, v]) => [k, [words(k), v]])}
                empty="No reports."
              />
            </Card>
          </>
        )}
      </Data>
    </Page>
  );
}
