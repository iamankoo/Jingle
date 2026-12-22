/** Report queue and decisions, user management with sanctions, safety controls and staff accounts. */
import { useState, type FormEvent } from 'react';
import { can, useLoad, useSession } from '../context';
import { ActionForm, Button, Card, Data, Input, Page, Select, Table, when, words } from '../ui';

const CATEGORIES = [
  'nudity_sexual_content',
  'harassment_bullying',
  'threats_abuse',
  'suspected_underage',
  'spam_advertising',
  'impersonation',
  'scam',
  'other_inappropriate',
] as const;

interface Person {
  userId: number;
  name: string;
}
interface Sanction {
  sanctionId: number;
  type: string;
  reasonCode: string;
  startsAt: string;
  endsAt: string | null;
  active?: boolean;
  liftedAt?: string | null;
}
interface ReportRow {
  reportId: number;
  category: string;
  status: string;
  priority: number;
  createdAt: string;
  version: number;
  reported: Person;
}
interface ReportDetail {
  /** `reporter` is null once the reporter's account was purged (OD-19). */
  report: ReportRow & { reporter: Person | null; description: string | null };
  reportsAgainstReported: number;
  reportsFiledByReporter: number;
  reviews: { outcome: string; notes: string | null; underageFinding: string | null; at: string }[];
  timeline: { type: string; actor: string; at: string }[];
  sanctions: Sanction[];
}

const SANCTION_TYPES = [
  ['warning', 'Warning'],
  ['matchmaking_restriction', 'Restrict matchmaking'],
  ['temporary_suspension', 'Suspend'],
  ['permanent_ban', 'Permanent ban'],
] as const;
/** A suspension or a ban takes the person's access away. */
const removesAccess = (type: string): boolean => type === 'temporary_suspension' || type === 'permanent_ban';
const timed = (type: string): boolean => type === 'matchmaking_restriction' || type === 'temporary_suspension';

/** `name` is set where the list spans several people. */
function Sanctions({ sanctions, onChange }: { sanctions: (Sanction & { name?: string })[]; onChange: () => void }) {
  const { me, api } = useSession();
  const [lifting, setLifting] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const named = sanctions.some((x) => x.name !== undefined);
  return (
    <>
      <Table
        caption="Sanctions"
        head={[...(named ? ['User'] : []), 'Type', 'Reason', 'From', 'Until', 'State', 'Action']}
        rows={sanctions.map((s) => [
          s.sanctionId,
          [
            ...(named ? [<bdi key="u">{s.name}</bdi>] : []),
            words(s.type),
            words(s.reasonCode),
            when(s.startsAt),
            s.endsAt ? when(s.endsAt) : 'No end',
            s.liftedAt ? 'Lifted' : s.active === false ? 'Ended' : 'In effect',
            can(me, 'sanctions.lift') && !s.liftedAt && s.active !== false ? (
              <Button aria-label={`Lift sanction ${s.sanctionId}`} onClick={() => setLifting(s.sanctionId)}>
                Lift
              </Button>
            ) : (
              '—'
            ),
          ],
        ])}
        empty="No sanctions."
      />
      {lifting !== null ? (
        <div className="mt-3">
          <ActionForm
            label={`Lift sanction ${lifting}`}
            submit={`Lift sanction ${lifting} now`}
            disabled={reason.trim() === ''}
            action={() => api.send('POST', `/sanctions/${lifting}/lift`, { reason })}
            onDone={() => {
              setLifting(null);
              setReason('');
              onChange();
            }}
          >
            <Input label="Reason for lifting" value={reason} onChange={(e) => setReason(e.target.value)} />
          </ActionForm>
        </div>
      ) : null}
    </>
  );
}

function ReportView({ id, onChange, onClose }: { id: number; onChange: () => void; onClose: () => void }) {
  const { me, api } = useSession();
  const { state, reload } = useLoad<ReportDetail>(`/reports/${id}`);
  const [decision, setDecision] = useState('dismiss');
  const [notes, setNotes] = useState('');
  const [hours, setHours] = useState('24');
  const [finding, setFinding] = useState('');
  const sanction = decision !== 'dismiss' && decision !== 'escalate';
  const refresh = () => {
    reload();
    onChange();
  };
  return (
    <Card title={`Report ${id}`}>
      <Button onClick={onClose}>Close report</Button>
      <Data state={state} reload={reload}>
        {(d) => {
          const open = d.report.status === 'open' || d.report.status === 'in_review';
          const underage = d.report.category === 'suspected_underage';
          return (
            <div className="mt-3 flex flex-col gap-3">
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                <div>
                  <dt className="inline font-semibold">Category: </dt>
                  <dd className="inline">{words(d.report.category)}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Status: </dt>
                  <dd className="inline">{words(d.report.status)}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Reported: </dt>
                  <dd className="inline">
                    <bdi>{d.report.reported.name}</bdi> ({d.reportsAgainstReported} reports in total)
                  </dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Reporter: </dt>
                  <dd className="inline">
                    {d.report.reporter ? (
                      <>
                        <bdi>{d.report.reporter.name}</bdi> ({d.reportsFiledByReporter} reports filed)
                      </>
                    ) : (
                      'Not shown: the reporter deleted their account'
                    )}
                  </dd>
                </div>
              </dl>
              <p className="rounded-xl bg-surface-alt p-3">
                <span className="font-semibold">Details from the reporter: </span>
                <bdi className="whitespace-pre-wrap break-words">{d.report.description ?? 'None given.'}</bdi>
              </p>
              <h3 className="font-bold">History</h3>
              <ul className="text-sm text-ink-soft">
                {d.timeline.map((e, i) => (
                  <li key={i}>
                    {when(e.at)}: {words(e.type)} ({e.actor})
                  </li>
                ))}
              </ul>
              {d.reviews.map((r, i) => (
                <p key={i} className="text-sm">
                  <span className="font-semibold">{words(r.outcome)}:</span> <bdi>{r.notes ?? 'no notes'}</bdi>
                  {r.underageFinding ? ` (underage finding: ${words(r.underageFinding)})` : ''}
                </p>
              ))}
              <Sanctions sanctions={d.sanctions} onChange={refresh} />
              {open && can(me, 'reports.decide') ? (
                <>
                  {d.report.status === 'open' ? (
                    <ActionForm
                      label="Start review"
                      submit="Start review"
                      tone="secondary"
                      action={() => api.send('POST', `/reports/${id}/claim`, { version: d.report.version })}
                      onDone={refresh}
                    />
                  ) : null}
                  <ActionForm
                    label="Decision"
                    submit="Record decision"
                    tone={sanction ? 'danger' : 'primary'}
                    disabled={
                      (sanction && notes.trim() === '') ||
                      (removesAccess(decision) && underage && finding !== 'credible')
                    }
                    action={() =>
                      api.send('POST', `/reports/${id}/decision`, {
                        version: d.report.version,
                        decision,
                        ...(notes.trim() === '' ? {} : { notes }),
                        ...(timed(decision) ? { durationHours: Number(hours) } : {}),
                        ...(underage && finding !== '' ? { underageFinding: finding } : {}),
                      })
                    }
                    onDone={refresh}
                  >
                    <Select
                      label="Decision"
                      value={decision}
                      onChange={(e) => setDecision(e.target.value)}
                      options={[
                        ['dismiss', 'Dismiss'],
                        ['escalate', 'Escalate'],
                        ...(can(me, 'sanctions.apply') ? SANCTION_TYPES : []),
                      ]}
                    />
                    {underage ? (
                      <Select
                        label="Underage finding"
                        value={finding}
                        onChange={(e) => setFinding(e.target.value)}
                        options={[
                          ['', 'No finding: an unverified report'],
                          ['not_established', 'Not established'],
                          ['credible', 'Credible: reasons in the notes'],
                        ]}
                      />
                    ) : null}
                    {timed(decision) ? (
                      <Input
                        label="Duration in hours"
                        type="number"
                        min={1}
                        max={8760}
                        value={hours}
                        onChange={(e) => setHours(e.target.value)}
                      />
                    ) : null}
                    <Input
                      label={sanction ? 'Notes (required)' : 'Notes'}
                      value={notes}
                      maxLength={2000}
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  </ActionForm>
                </>
              ) : null}
            </div>
          );
        }}
      </Data>
    </Card>
  );
}

export function ReportsPage() {
  const [closed, setClosed] = useState(false);
  const [category, setCategory] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const query = `/reports?closed=${closed}${category ? `&category=${category}` : ''}`;
  const { state, reload } = useLoad<{ backlog: { open: number; underage: number }; reports: ReportRow[] }>(query);
  return (
    <Page title="Reports and moderation" description="Review reports and take action. The most severe come first.">
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label="Show"
          value={closed ? 'closed' : 'open'}
          onChange={(e) => setClosed(e.target.value === 'closed')}
          options={[
            ['open', 'Open reports'],
            ['closed', 'Closed reports'],
          ]}
        />
        <Select
          label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          options={[['', 'All categories'], ...CATEGORIES.map((c) => [c, words(c)] as const)]}
        />
        <Button onClick={reload}>Refresh</Button>
      </div>
      <Data state={state} reload={reload}>
        {(d) => (
          <Card title={`${d.backlog.open} open, ${d.backlog.underage} of them underage reports`}>
            <Table
              caption="Reports"
              head={['Report', 'Category', 'Reported', 'Status', 'Received', 'Action']}
              rows={d.reports.map((r) => [
                r.reportId,
                [
                  r.reportId,
                  words(r.category),
                  <bdi key="n">{r.reported.name}</bdi>,
                  words(r.status),
                  when(r.createdAt),
                  <Button key="o" aria-label={`Open report ${r.reportId}`} onClick={() => setOpen(r.reportId)}>
                    Open
                  </Button>,
                ],
              ])}
              empty="No reports here."
            />
          </Card>
        )}
      </Data>
      {open !== null ? <ReportView key={open} id={open} onChange={reload} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}

interface FoundUser {
  userId: number;
  arilId: string;
  name: string;
  kind: string;
  status: string;
}
interface UserDetail {
  user: FoundUser & { createdAt: string; purgeAfter: string | null; email: string | null };
  sanctions: Sanction[];
  reports: { reportId: number; category: string; status: string; createdAt: string }[];
}

function UserView({ id }: { id: number }) {
  const { me, api } = useSession();
  const { state, reload } = useLoad<UserDetail>(`/users/${id}`);
  const [type, setType] = useState('warning');
  const [hours, setHours] = useState('24');
  const [reason, setReason] = useState('');
  const [accountReason, setAccountReason] = useState('');
  const [confirm, setConfirm] = useState('');
  return (
    <Data state={state} reload={reload}>
      {(d) => (
        <Card title={d.user.name}>
          <div className="flex flex-col gap-4">
            <p className="text-sm">
              {d.user.arilId} · {words(d.user.kind)} · {words(d.user.status)} · created {when(d.user.createdAt)}
              {d.user.email ? ` · ${d.user.email} (unverified)` : ''}
              {d.user.purgeAfter ? ` · to be deleted ${when(d.user.purgeAfter)}` : ''}
            </p>
            <Sanctions sanctions={d.sanctions} onChange={reload} />
            {can(me, 'sanctions.apply') && (d.user.status === 'active' || d.user.status === 'deletion_pending') ? (
              <ActionForm
                label="Apply a sanction"
                submit="Apply sanction"
                tone="danger"
                disabled={reason.trim() === ''}
                action={() =>
                  api.send('POST', `/users/${id}/sanctions`, {
                    type,
                    reason,
                    ...(timed(type) ? { durationHours: Number(hours) } : {}),
                  })
                }
                onDone={reload}
              >
                <Select
                  label="Sanction"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  options={SANCTION_TYPES}
                />
                {timed(type) ? (
                  <Input
                    label="Duration in hours"
                    type="number"
                    min={1}
                    max={8760}
                    value={hours}
                    onChange={(e) => setHours(e.target.value)}
                  />
                ) : null}
                <Input label="Reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </ActionForm>
            ) : null}
            <h3 className="font-bold">Reports about this account</h3>
            <Table
              caption="Reports about this account"
              head={['Report', 'Category', 'Status', 'Received']}
              rows={d.reports.map((r) => [
                r.reportId,
                [r.reportId, words(r.category), words(r.status), when(r.createdAt)],
              ])}
              empty="No reports."
            />
            {d.user.kind === 'registered' && d.user.status !== 'purged' ? (
              <>
                {d.user.status === 'deletion_pending' && can(me, 'users.restore') ? (
                  <ActionForm
                    label="Restore account"
                    submit="Restore account"
                    disabled={accountReason.trim() === ''}
                    action={() => api.send('POST', `/users/${id}/restore`, { reason: accountReason })}
                    onDone={reload}
                  >
                    <Input
                      label="Reason for restoring"
                      value={accountReason}
                      onChange={(e) => setAccountReason(e.target.value)}
                    />
                  </ActionForm>
                ) : null}
                {can(me, 'users.delete') ? (
                  <ActionForm
                    label="Delete account permanently"
                    submit="Delete permanently"
                    tone="danger"
                    disabled={confirm !== d.user.arilId || accountReason.trim() === ''}
                    action={() => api.send('POST', `/users/${id}/delete`, { reason: accountReason })}
                    onDone={reload}
                  >
                    <p className="text-sm text-danger">This cannot be undone.</p>
                    <Input
                      label="Reason for deleting"
                      value={accountReason}
                      onChange={(e) => setAccountReason(e.target.value)}
                    />
                    <Input
                      label={`Type ${d.user.arilId} to confirm`}
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                    />
                  </ActionForm>
                ) : null}
              </>
            ) : null}
          </div>
        </Card>
      )}
    </Data>
  );
}

interface StaffRow {
  adminId: number;
  login: string;
  displayName: string;
  role: string;
  status: string;
  permissions: string[];
}

function StaffAccounts() {
  const { api } = useSession();
  const { state, reload } = useLoad<{ staff: StaffRow[] }>('/staff');
  const [form, setForm] = useState({ login: '', displayName: '', password: '' });
  const [link, setLink] = useState<string>();
  const [edit, setEdit] = useState<{ adminId: number; permissions: string } | null>(null);
  return (
    <Card title="Staff accounts">
      <Data state={state} reload={reload}>
        {(d) => (
          <Table
            caption="Staff accounts"
            head={['Name', 'Sign-in name', 'Role', 'Status', 'Action']}
            rows={d.staff.map((s) => [
              s.adminId,
              [
                <bdi key="n">{s.displayName}</bdi>,
                s.login,
                words(s.role),
                s.status,
                s.role === 'super_admin' ? (
                  '—'
                ) : (
                  <span key="a" className="flex flex-wrap gap-2">
                    <ActionForm
                      label={`${s.status === 'active' ? 'Disable' : 'Enable'} ${s.login}`}
                      submit={s.status === 'active' ? 'Disable' : 'Enable'}
                      tone="secondary"
                      action={() =>
                        api.send('PATCH', `/staff/${s.adminId}`, {
                          status: s.status === 'active' ? 'disabled' : 'active',
                        })
                      }
                      onDone={reload}
                    />
                    <Button onClick={() => setEdit({ adminId: s.adminId, permissions: s.permissions.join(' ') })}>
                      Permissions
                    </Button>
                  </span>
                ),
              ],
            ])}
            empty="No staff."
          />
        )}
      </Data>
      {edit ? (
        <div className="mt-3">
          <ActionForm
            label="Permissions"
            submit="Save permissions"
            action={() =>
              api.send('PATCH', `/staff/${edit.adminId}`, {
                permissions: edit.permissions.split(/\s+/).filter(Boolean),
              })
            }
            onDone={() => {
              setEdit(null);
              reload();
            }}
          >
            <Input
              label="Permission codes, separated by spaces"
              value={edit.permissions}
              onChange={(e) => setEdit({ ...edit, permissions: e.target.value })}
            />
          </ActionForm>
        </div>
      ) : null}
      <h3 className="mb-2 mt-4 font-bold">Add an Admin</h3>
      <ActionForm
        label="Add an Admin"
        submit="Create account"
        disabled={!form.login || !form.displayName || form.password.length < 12}
        action={async () => {
          const made = await api.send<{ otpauth: string }>('POST', '/staff', form);
          setLink(made.otpauth);
        }}
        onDone={() => {
          setForm({ login: '', displayName: '', password: '' });
          reload();
        }}
      >
        <Input label="Sign-in name" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} />
        <Input
          label="Display name"
          value={form.displayName}
          onChange={(e) => setForm({ ...form, displayName: e.target.value })}
        />
        <Input
          label="First password (12 characters or more)"
          type="password"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
        />
      </ActionForm>
      {link ? (
        <p role="status" className="mt-3 break-all rounded-xl bg-accent-50 p-3 text-sm">
          Add this to their authenticator app now. It is shown only once: <code>{link}</code>
        </p>
      ) : null}
    </Card>
  );
}

export function UsersPage() {
  const { me } = useSession();
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const { state, reload } = useLoad<{ users: FoundUser[] }>(query === null ? null : `/users?q=${query}`);
  function search(event: FormEvent) {
    event.preventDefault();
    if (term.trim().length < 2) return;
    setOpen(null);
    setQuery(encodeURIComponent(term.trim()));
    reload();
  }
  return (
    <Page title="User management" description="Find an account by exact username, ARIL ID or (Super Admin) email.">
      <form role="search" onSubmit={search} className="flex flex-wrap items-end gap-3">
        <Input label="Username, ARIL ID or email" value={term} onChange={(e) => setTerm(e.target.value)} />
        <Button type="submit" tone="primary">
          Search
        </Button>
      </form>
      {query !== null ? (
        <Data state={state} reload={reload}>
          {(d) => (
            <Table
              caption="Search results"
              head={['ARIL ID', 'Name', 'Kind', 'Status', 'Action']}
              rows={d.users.map((u) => [
                u.userId,
                [
                  u.arilId,
                  <bdi key="n">{u.name}</bdi>,
                  u.kind,
                  words(u.status),
                  <Button key="o" aria-label={`Open ${u.name}`} onClick={() => setOpen(u.userId)}>
                    Open
                  </Button>,
                ],
              ])}
              empty="No account matches exactly."
            />
          )}
        </Data>
      ) : null}
      {open !== null ? <UserView key={open} id={open} /> : null}
      {can(me, 'staff.manage') ? <StaffAccounts /> : null}
    </Page>
  );
}

export function ActiveSanctions() {
  const { state, reload } = useLoad<{ sanctions: (Sanction & Person)[] }>('/sanctions');
  return (
    <Card title="Sanctions in effect">
      <Data state={state} reload={reload}>
        {(d) => <Sanctions sanctions={d.sanctions} onChange={reload} />}
      </Data>
    </Card>
  );
}
