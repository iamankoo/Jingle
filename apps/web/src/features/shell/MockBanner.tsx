import { USES_MOCK_SERVICES } from '../../config';

/** Shown while every service is a mock, so nobody mistakes the prototype for a working product. */
export function MockBanner() {
  if (!USES_MOCK_SERVICES) return null;
  return (
    <div role="note" className="bg-accent-50 px-4 py-1 text-center text-xs font-semibold text-accent-700">
      Prototype: mock data only. No account, match, call or message is real yet.
    </div>
  );
}
