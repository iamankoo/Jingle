/** Configuration, safety controls, announcements and the audit log. */
import { useState } from 'react';
import { can, useLoad, useSession } from '../context';
import { ActionForm, Button, Card, Data, Input, Page, Select, Table, when, words } from '../ui';
import { ActiveSanctions } from './moderation';

type Value = Record<string, unknown>;
interface Entry {
  key: string;
  value: Value;
  version: number;
  permission: string;
}
interface Version {
  version: number;
  active: boolean;
  at: string;
  by: string | null;
}

const TITLES: Record<string, string> = {
  matching: 'Matchmaking weights',
  product: 'Product values (45 second window, gender balance)',
  limits: 'Rate limits',
  features: 'Features',
};
const LABELS: Record<string, string> = {
  keywordWeight: 'Weight of one shared keyword',
  genderMax: 'Gender preference, maximum',
  languageMax: 'Language, maximum',
  geographyMax: 'Geography, maximum',
  waitMax: 'Waiting time, maximum',
  rematchCooldownSeconds: 'Seconds before the same pair can meet again',
  relaxAfterSeconds: 'Preferred window in seconds',
  genderMajorShare: 'Share of the preferred gender (0.5 to 0.9)',
  chatMessagesPerWindow: 'Chat messages per 10 seconds',
  requestsPerSenderPerHour: 'Connection requests per sender per hour',
  requestsPerPairPerHour: 'Connection requests per pair per hour',
  reportsPer10Min: 'Reports per person per 10 minutes',
  reportsPerDay: 'Reports per person per day',
  connectionRequests: 'Connection requests are available',
};

function useConfig() {
  const { state, reload } = useLoad<{ entries: Entry[] }>('/config');
  return { state, reload };
}

function History({ entry, onDone }: { entry: Entry; onDone: () => void }) {
  const { api, me } = useSession();
  const { state, reload } = useLoad<{ versions: Version[] }>(`/config/${entry.key}/history`);
  const [reason, setReason] = useState('');
  return (
    <Data state={state} reload={reload}>
      {(d) => (
        <>
          {can(me, entry.permission) && d.versions.length > 1 ? (
            <Input label="Reason for going back" value={reason} onChange={(e) => setReason(e.target.value)} />
          ) : null}
          <Table
            caption={`Versions of ${entry.key}`}
            head={['Version', 'By', 'When', 'Action']}
            rows={d.versions.map((v) => [
              v.version,
              [
                v.version,
                v.by ?? '—',
                when(v.at),
                v.active ? (
                  'In use'
                ) : can(me, entry.permission) ? (
                  <ActionForm
                    key="r"
                    label={`Go back to version ${v.version}`}
                    submit={`Use version ${v.version}`}
                    tone="secondary"
                    disabled={reason.trim() === ''}
                    action={() =>
                      api.send('PUT', `/config/${entry.key}`, {
                        expectedVersion: entry.version,
                        rollbackTo: v.version,
                        reason,
                      })
                    }
                    onDone={onDone}
                  />
                ) : (
                  '—'
                ),
              ],
            ])}
            empty="Never changed: the values the service started with are in use."
          />
        </>
      )}
    </Data>
  );
}

/** One configuration key as a form. `toValue` turns the form's fields into the stored value. */
function ConfigForm({
  entry,
  title,
  initial,
  toValue,
  fields,
  onDone,
}: {
  entry: Entry;
  title: string;
  initial: Record<string, string>;
  toValue: (form: Record<string, string>) => Value;
  fields: (form: Record<string, string>, set: (name: string, value: string) => void) => React.ReactNode;
  onDone: () => void;
}) {
  const { api, me } = useSession();
  const [form, setForm] = useState(initial);
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState(false);
  const allowed = can(me, entry.permission);
  return (
    <Card title={title}>
      <p className="mb-3 text-sm text-ink-soft">
        Version {entry.version === 0 ? 'none (start-up values)' : entry.version}
      </p>
      <ActionForm
        label={title}
        submit={`Save ${title}`}
        disabled={!allowed || reason.trim() === ''}
        action={() =>
          api.send('PUT', `/config/${entry.key}`, {
            expectedVersion: entry.version,
            value: toValue(form),
            reason,
          })
        }
        onDone={() => {
          setReason('');
          onDone();
        }}
      >
        <fieldset disabled={!allowed} className="flex flex-col gap-3">
          {fields(form, (name, value) => setForm((f) => ({ ...f, [name]: value })))}
          <Input label="Reason for the change" value={reason} onChange={(e) => setReason(e.target.value)} />
        </fieldset>
        {!allowed ? <p className="text-sm text-muted">Your account can view this but not change it.</p> : null}
      </ActionForm>
      <Button className="mt-3" aria-expanded={history} onClick={() => setHistory((h) => !h)}>
        {history ? 'Hide history' : 'Show history'}
      </Button>
      {history ? <History entry={entry} onDone={onDone} /> : null}
    </Card>
  );
}

const YES_NO = [
  ['true', 'Yes'],
  ['false', 'No'],
] as const;

function GenericConfig({ entry, onDone }: { entry: Entry; onDone: () => void }) {
  const booleans = new Set(Object.entries(entry.value).flatMap(([k, v]) => (typeof v === 'boolean' ? [k] : [])));
  return (
    <ConfigForm
      entry={entry}
      title={TITLES[entry.key] ?? words(entry.key)}
      initial={Object.fromEntries(Object.entries(entry.value).map(([k, v]) => [k, String(v)]))}
      toValue={(form) =>
        Object.fromEntries(Object.entries(form).map(([k, v]) => [k, booleans.has(k) ? v === 'true' : Number(v)]))
      }
      fields={(form, set) =>
        Object.keys(entry.value).map((name) =>
          booleans.has(name) ? (
            <Select
              key={name}
              label={LABELS[name] ?? name}
              value={form[name]}
              options={YES_NO}
              onChange={(e) => set(name, e.target.value)}
            />
          ) : (
            <Input
              key={name}
              label={LABELS[name] ?? name}
              type="number"
              step="any"
              value={form[name]}
              onChange={(e) => set(name, e.target.value)}
            />
          ),
        )
      }
      onDone={onDone}
    />
  );
}

export function ConfigurationPage() {
  const { state, reload } = useConfig();
  return (
    <Page title="Configuration" description="Matchmaking settings, limits and features. Every change is versioned.">
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            {d.entries
              .filter((e) => e.key in TITLES)
              .map((e) => (
                <GenericConfig key={`${e.key}:${e.version}`} entry={e} onDone={reload} />
              ))}
          </>
        )}
      </Data>
    </Page>
  );
}

export function SafetyPage() {
  const { me } = useSession();
  const { state, reload } = useConfig();
  return (
    <Page title="Safety controls" description="Pause matchmaking, block keywords and review sanctions in effect.">
      {can(me, 'config.view') ? (
        <Data state={state} reload={reload}>
          {(d) => {
            const pause = d.entries.find((e) => e.key === 'safety');
            const keywords = d.entries.find((e) => e.key === 'keywords');
            return (
              <>
                {pause ? (
                  <ConfigForm
                    key={`safety:${pause.version}`}
                    entry={pause}
                    title="Emergency matchmaking pause"
                    initial={{ paused: String(pause.value['matchmakingPaused']) }}
                    toValue={(f) => ({ matchmakingPaused: f['paused'] === 'true' })}
                    fields={(f, set) => (
                      <Select
                        label="Matchmaking is paused"
                        value={f['paused']}
                        options={YES_NO}
                        onChange={(e) => set('paused', e.target.value)}
                      />
                    )}
                    onDone={reload}
                  />
                ) : null}
                {keywords ? (
                  <ConfigForm
                    key={`keywords:${keywords.version}`}
                    entry={keywords}
                    title="Blocked keywords"
                    initial={{ list: (keywords.value['blocked'] as string[]).join(', ') }}
                    toValue={(f) => ({
                      blocked: (f['list'] ?? '')
                        .split(',')
                        .map((k) => k.trim())
                        .filter(Boolean),
                    })}
                    fields={(f, set) => (
                      <Input
                        label="Keywords, separated by commas"
                        value={f['list']}
                        onChange={(e) => set('list', e.target.value)}
                      />
                    )}
                    onDone={reload}
                  />
                ) : null}
              </>
            );
          }}
        </Data>
      ) : null}
      <ActiveSanctions />
    </Page>
  );
}

export function NotificationsPage() {
  const { state, reload } = useConfig();
  return (
    <Page title="Notifications" description="An announcement shown to everyone using the site while it is active.">
      <Data state={state} reload={reload}>
        {(d) => {
          const entry = d.entries.find((e) => e.key === 'announcement');
          return entry ? (
            <ConfigForm
              key={`announcement:${entry.version}`}
              entry={entry}
              title="Announcement"
              initial={{ active: String(entry.value['active']), message: String(entry.value['message']) }}
              toValue={(f) => ({ active: f['active'] === 'true', message: (f['message'] ?? '').trim() })}
              fields={(f, set) => (
                <>
                  <Input
                    label="Message"
                    maxLength={300}
                    value={f['message']}
                    onChange={(e) => set('message', e.target.value)}
                  />
                  <Select
                    label="Shown to users"
                    value={f['active']}
                    options={YES_NO}
                    onChange={(e) => set('active', e.target.value)}
                  />
                </>
              )}
              onDone={reload}
            />
          ) : null;
        }}
      </Data>
    </Page>
  );
}

interface AuditEntry {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  outcome: string;
  target: { kind: string; id: string } | null;
  reason: string | null;
  before: unknown;
  after: unknown;
}

export function AuditPage() {
  const { api } = useSession();
  const [action, setAction] = useState('');
  const [outcome, setOutcome] = useState('');
  const [before, setBefore] = useState<number | null>(null);
  const [chain, setChain] = useState<string>();
  const query = new URLSearchParams({
    ...(action.trim() ? { action: action.trim() } : {}),
    ...(outcome ? { outcome } : {}),
    ...(before === null ? {} : { before: String(before) }),
  }).toString();
  const { state, reload } = useLoad<{ entries: AuditEntry[] }>(`/audit${query ? `?${query}` : ''}`);
  return (
    <Page title="Audit logs" description="Every staff action, including refused ones. Entries cannot be changed here.">
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label="Action"
          placeholder="for example report.view"
          value={action}
          onChange={(e) => {
            setBefore(null);
            setAction(e.target.value);
          }}
        />
        <Select
          label="Outcome"
          value={outcome}
          onChange={(e) => {
            setBefore(null);
            setOutcome(e.target.value);
          }}
          options={[
            ['', 'All'],
            ['allowed', 'Allowed'],
            ['denied', 'Denied'],
            ['failed', 'Failed'],
          ]}
        />
        <Button
          onClick={() => {
            setBefore(null);
            reload();
          }}
        >
          Refresh
        </Button>
        <Button
          onClick={() => {
            setChain('Checking…');
            api.get<{ checked: number; brokenAt: number | null }>('/audit/verify').then(
              (r) =>
                setChain(
                  r.brokenAt === null
                    ? `${r.checked} entries checked: the chain is intact.`
                    : `The chain is broken at entry ${r.brokenAt}.`,
                ),
              () => setChain('The check could not be run.'),
            );
          }}
        >
          Check integrity
        </Button>
      </div>
      {chain ? <p role="status">{chain}</p> : null}
      <Data state={state} reload={reload}>
        {(d) => (
          <>
            <Table
              caption="Audit entries"
              head={['When', 'Who', 'Action', 'Outcome', 'Target', 'Reason and change']}
              rows={d.entries.map((e) => [
                e.id,
                [
                  when(e.at),
                  e.actor ?? '—',
                  e.action,
                  e.outcome,
                  e.target ? `${e.target.kind} ${e.target.id}` : '—',
                  <span key="r" className="break-all">
                    {e.reason ?? ''}
                    {e.before || e.after ? (
                      <code className="block text-xs text-muted">
                        {JSON.stringify({ before: e.before, after: e.after })}
                      </code>
                    ) : null}
                  </span>,
                ],
              ])}
              empty="No entries match."
            />
            {d.entries.length === 50 ? (
              <Button onClick={() => setBefore(d.entries.at(-1)?.id ?? null)}>Older entries</Button>
            ) : null}
          </>
        )}
      </Data>
    </Page>
  );
}
