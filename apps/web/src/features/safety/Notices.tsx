import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';
import { useAppState } from '../../state/appState';
import { warningText } from './labels';

const ANNOUNCEMENT_EVERY_MS = 60_000;

/** A staff announcement banner, and warnings shown at the next visit until the person confirms them. */
export function Notices() {
  const { api, realtime } = useServices();
  const identity = useAppState((s) => s.identity.kind);
  const connection = useObservable(realtime.status);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<readonly string[]>([]);

  const load = useCallback(() => {
    // A failure shows nothing new; the next visit, connection or minute asks again.
    api.getAnnouncement().then(setAnnouncement, () => undefined);
    if (identity !== 'anonymous') api.listWarnings().then(setWarnings, () => undefined);
    else setWarnings([]);
  }, [api, identity]);

  useEffect(() => {
    load();
    const timer = setInterval(load, ANNOUNCEMENT_EVERY_MS);
    return () => clearInterval(timer);
  }, [load, connection]);

  return (
    <>
      {announcement ? (
        <p role="status" className="border-b border-line bg-brand-50 px-4 py-2 text-center text-ink">
          <bdi>{announcement}</bdi>
        </p>
      ) : null}
      <Modal
        open={warnings.length > 0}
        onOpenChange={() => undefined}
        dismissible={false}
        title="A warning about your conduct"
        description="Our team reviewed a report about you."
      >
        <ul className="list-disc pl-5 text-ink">
          {warnings.map((reason, i) => (
            <li key={i}>{warningText(reason)}</li>
          ))}
        </ul>
        <p className="mt-3 text-ink-soft">Repeated problems can lead to restrictions or a ban.</p>
        <Button
          className="mt-4"
          onClick={() => {
            api.acknowledgeWarnings().then(
              () => setWarnings([]),
              () => undefined,
            );
          }}
        >
          I understand
        </Button>
      </Modal>
    </>
  );
}
