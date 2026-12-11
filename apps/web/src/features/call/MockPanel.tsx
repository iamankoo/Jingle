import { Button } from '../../components/ui/Button';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';

/** Prototype-only scenario controls. Rendered only when showMockPanel() is true (dev, or JINGLE_PUBLIC_MOCK_PANEL=true). */
export function MockPanel() {
  const { mock } = useServices();
  const scenario = useObservable(mock.scenario);
  return (
    <details className="border-t border-dashed border-accent-300 bg-accent-50 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold text-accent-700">Mock scenarios (prototype only)</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => mock.simulateMatch()}>
          Simulate a match
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.simulatePeerLeft()}>
          Peer leaves
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.simulatePeerMessage('Hello! 👋')}>
          Peer message
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.simulatePeerTyping()}>
          Peer typing
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.failNextMessage()}>
          Fail next message
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.simulateNetwork('poor')}>
          Poor network
        </Button>
        <Button size="sm" variant="secondary" onClick={() => mock.simulateNetwork('good')}>
          Good network
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => mock.scenario.set({ ...scenario, media: scenario.media === 'deny' ? 'grant' : 'deny' })}
        >
          Camera permission: {scenario.media === 'deny' ? 'deny' : 'grant'}
        </Button>
      </div>
    </details>
  );
}
