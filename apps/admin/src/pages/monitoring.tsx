/** Overview, live, matchmaking and call monitoring, and analytics: aggregates only, nothing about a person. */
import { useState } from 'react';
import { useLoad } from '../context';
import { Button, Card, Data, Page, Select, Stats, Table, words } from '../ui';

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

interface AnalyticsRow {
  bucket: string;
  searches: number;
  peopleMatched: number;
  callsStarted: number;
  callsCompleted: number;
  callsEndedBeforeConnecting: number;
  averageCallSeconds: number | null;
  peakOnline: number | null;
  registrations: number | null;
  reports: number | null;
  moderationActions: number | null;
  sanctionsIssued: number | null;
}
interface Analytics {
  period: 'day' | 'week' | 'month';
  accounts: { registered: number };
  activeSanctions: number | null;
  minimumGroup: number;
  totals: Omit<AnalyticsRow, 'bucket' | 'peakOnline'>;
  rates: { searchMatched: number | null; callConnected: number | null };
  series: AnalyticsRow[];
  reportsByCategory: Record<string, number | null>;
}

const PERIODS: readonly (readonly [string, string])[] = [
  ['day', 'Daily, last 30 days'],
  ['week', 'Weekly, last 26 weeks'],
  ['month', 'Monthly, last 12 months'],
];
/** A figure about people that is withheld because the group is too small to be shown. */
const figure = (n: number | null | undefined): string => (n === null || n === undefined ? 'Fewer than 5' : String(n));
const optional = (n: number | null | undefined): string => (n === null || n === undefined ? 'None' : String(n));
const percent = (n: number | null): string => (n === null ? 'None yet' : `${Math.round(n * 100)}%`);
const callLength = (s: number | null): string => (s === null ? 'None yet' : `${Math.floor(s / 60)} min ${s % 60} s`);

export function AnalyticsPage() {
  const [period, setPeriod] = useState('day');
  const { state, reload } = useLoad<Analytics>(`/analytics?period=${period}`);
  return (
    <Page
      title="Analytics"
      description="Totals and trends only. Nothing is recorded or shown per person, and a figure about people below 5 is withheld."
    >
      <Select label="Period" value={period} onChange={(e) => setPeriod(e.target.value)} options={PERIODS} />
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            <Stats
              values={[
                ['Registered accounts', d.accounts.registered],
                ['Sanctions in effect', figure(d.activeSanctions)],
                ['Registrations', figure(d.totals.registrations)],
                ['Searches', d.totals.searches],
                ['People matched', d.totals.peopleMatched],
                ['Calls started', d.totals.callsStarted],
                ['Calls completed', d.totals.callsCompleted],
                ['Average call length', callLength(d.totals.averageCallSeconds)],
                ['Calls connected', percent(d.rates.callConnected)],
                ['Searches that matched', percent(d.rates.searchMatched)],
                ['Reports', figure(d.totals.reports)],
                ['Moderation actions', figure(d.totals.moderationActions)],
                ['Sanctions issued', figure(d.totals.sanctionsIssued)],
              ]}
            />
            <Card title="Trend">
              <Table
                caption="Activity by period"
                head={[
                  'Start of period',
                  'Peak online',
                  'Registrations',
                  'Searches',
                  'Calls started',
                  'Calls completed',
                  'Average call',
                  'Reports',
                  'Actions',
                  'Sanctions',
                ]}
                rows={d.series.map((r) => [
                  r.bucket,
                  [
                    r.bucket,
                    optional(r.peakOnline),
                    figure(r.registrations),
                    r.searches,
                    r.callsStarted,
                    r.callsCompleted,
                    callLength(r.averageCallSeconds),
                    figure(r.reports),
                    figure(r.moderationActions),
                    figure(r.sanctionsIssued),
                  ],
                ])}
                empty="Nothing recorded in this period yet."
              />
            </Card>
            <Card title="Reports in this period, by category">
              <Table
                caption="Reports by category"
                head={['Category', 'Reports']}
                rows={Object.entries(d.reportsByCategory).map(([k, v]) => [k, [words(k), figure(v)]])}
                empty="No reports."
              />
            </Card>
            <p className="text-sm text-ink-soft">
              Peak online is the most people connected in one hour, not a count of different people. Searches that
              matched is approximate: a search can also end because the person stopped waiting. Figures are totals of
              events, kept 12 months; no figure here can be traced to a person.
            </p>
          </>
        )}
      </Data>
    </Page>
  );
}
