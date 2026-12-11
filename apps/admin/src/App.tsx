import { NavLink, Navigate, Route, Routes } from 'react-router';
import { MODULES } from './modules';

/**
 * Admin Console shell (Phase 2, task 2.9): navigation for the 11 modules and empty states.
 * It is a separate build and origin from the Web Client and shares no session, storage
 * or code with it (AD-20). There is no staff sign-in yet, so no real data is shown.
 */
function ModulePage({ title, description }: { title: string; description: string }) {
  return (
    <section aria-labelledby="module-title" className="mx-auto max-w-3xl p-6">
      <h1 id="module-title" className="text-3xl font-extrabold text-ink">
        {title}
      </h1>
      <p className="mt-2 text-ink-soft">{description}</p>
      <div role="status" className="mt-6 rounded-card border border-line bg-surface-alt p-8 text-center">
        <h2 className="text-lg font-bold text-ink">Nothing to show yet</h2>
        <p className="mt-1 text-ink-soft">This module is built in a later phase. No data is shown.</p>
      </div>
    </section>
  );
}

export function App() {
  return (
    <div className="flex min-h-dvh flex-col">
      <div role="note" className="bg-accent-50 px-4 py-1 text-center text-xs font-semibold text-accent-700">
        Admin Console shell: staff sign-in is not built yet, and no real data is shown.
      </div>
      <div className="flex flex-1 flex-col md:flex-row">
        <nav
          aria-label="Administration"
          className="border-b border-line bg-white md:w-64 md:shrink-0 md:border-b-0 md:border-r"
        >
          <p className="px-4 py-3 text-lg font-extrabold">
            <span className="text-brand-800">Jingle</span> <span className="text-accent-600">Mingle</span>{' '}
            <span className="text-sm font-semibold text-ink-soft">Admin</span>
          </p>
          <ul className="flex flex-row gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:overflow-visible">
            {MODULES.map((m) => (
              <li key={m.path} className="shrink-0">
                <NavLink
                  to={`/${m.path}`}
                  className={({ isActive }) =>
                    `block whitespace-nowrap rounded-full px-3 py-2 font-semibold md:rounded-xl ${isActive ? 'bg-brand-100 text-brand-900' : 'text-ink-soft hover:bg-brand-50'}`
                  }
                >
                  {m.title}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <main id="main" className="flex-1">
          <Routes>
            <Route index element={<Navigate to="/overview" replace />} />
            {MODULES.map((m) => (
              <Route key={m.path} path={m.path} element={<ModulePage title={m.title} description={m.description} />} />
            ))}
            <Route path="*" element={<ModulePage title="Page not found" description="That module does not exist." />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
