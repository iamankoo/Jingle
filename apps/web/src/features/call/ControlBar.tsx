import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../components/ui/cn';
import type { NetworkQuality } from '../../domain/types';
import type { LayoutAction, LayoutState } from '../../layout/layoutManager';
import { EnhancementControls } from '../settings/EnhancementControls';

const QUALITY: Record<NetworkQuality, { text: string; tone: string }> = {
  good: { text: 'Network: good', tone: 'bg-success' },
  fair: { text: 'Network: fair', tone: 'bg-warning' },
  poor: { text: 'Network: poor', tone: 'bg-danger' },
  reconnecting: { text: 'Network: reconnecting…', tone: 'bg-warning' },
};

function ToolButton({
  pressed,
  label,
  onClick,
  children,
  disabled,
}: {
  pressed?: boolean | undefined;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <Button
      variant={pressed ? 'primary' : 'secondary'}
      className="min-w-11 px-3"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled ?? false}
      onClick={onClick}
      title={label}
    >
      <span aria-hidden="true">{children}</span>
      <span className="sr-only">{label}</span>
    </Button>
  );
}

export interface ControlBarProps {
  layout: LayoutState;
  dispatch: (action: LayoutAction) => void;
  cameraOn: boolean;
  micOn: boolean;
  quality: NetworkQuality;
  chatOpen: boolean;
  searching: boolean;
  onCamera: () => void;
  onMic: () => void;
  onSwitchCamera: () => void;
  onFullscreen: () => void;
  onNext: () => void;
  onEnd: () => void;
  onChat: () => void;
  onReport: () => void;
}

/** Controls: camera, mic, switch camera, fullscreen, Next, End Call, chat toggle, filters, network status (task 2.5). */
export function ControlBar(p: ControlBarProps) {
  const [filters, setFilters] = useState(false);
  const matched = p.layout.phase === 'matched';
  const q = QUALITY[p.quality];
  return (
    <div
      role="toolbar"
      aria-label="Call controls"
      className="flex flex-col gap-2 bg-white/95 px-3 py-2 short:w-60 short:shrink-0 short:gap-1 short:overflow-y-auto short:px-1 short:py-1"
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <ToolButton pressed={p.cameraOn} label={p.cameraOn ? 'Turn camera off' : 'Turn camera on'} onClick={p.onCamera}>
          {p.cameraOn ? '📷' : '🚫'}
        </ToolButton>
        <ToolButton pressed={p.micOn} label={p.micOn ? 'Mute microphone' : 'Unmute microphone'} onClick={p.onMic}>
          {p.micOn ? '🎤' : '🔇'}
        </ToolButton>
        <ToolButton label="Switch camera" onClick={p.onSwitchCamera}>
          🔄
        </ToolButton>
        <ToolButton label="Toggle fullscreen" onClick={p.onFullscreen}>
          ⛶
        </ToolButton>
        <ToolButton label="Filters" onClick={() => setFilters(true)}>
          ✨
        </ToolButton>
        <ToolButton
          pressed={p.chatOpen}
          label={p.chatOpen ? 'Hide chat' : 'Show chat'}
          onClick={p.onChat}
          disabled={!matched}
        >
          💬
        </ToolButton>
        <ToolButton label="Report user" onClick={p.onReport} disabled={!matched}>
          🚩
        </ToolButton>
        <Button variant="secondary" onClick={p.onNext} disabled={p.searching && !matched}>
          Next
        </Button>
        <Button variant="danger" onClick={p.onEnd}>
          {matched ? 'End Call' : 'Cancel'}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="inline-flex items-center gap-2 text-ink-soft" role="status">
          <span aria-hidden="true" className={cn('h-2.5 w-2.5 rounded-full', q.tone)} />
          {q.text}
        </p>
        {matched ? (
          <div role="group" aria-label="Video layout" className="flex flex-wrap gap-1">
            <Button
              size="sm"
              variant={p.layout.mode === 'split' ? 'primary' : 'secondary'}
              aria-pressed={p.layout.mode === 'split'}
              onClick={() => p.dispatch({ type: 'show-split' })}
            >
              50/50
            </Button>
            <Button
              size="sm"
              variant={p.layout.mode === 'pip' ? 'primary' : 'secondary'}
              aria-pressed={p.layout.mode === 'pip'}
              onClick={() => p.dispatch({ type: 'show-pip' })}
            >
              Picture-in-picture
            </Button>
            <Button
              size="sm"
              variant={p.layout.mode === 'expanded' && p.layout.primary === 'remote' ? 'primary' : 'secondary'}
              onClick={() => p.dispatch({ type: 'expand', target: 'remote' })}
            >
              Expand their video
            </Button>
            <Button
              size="sm"
              variant={p.layout.mode === 'expanded' && p.layout.primary === 'local' ? 'primary' : 'secondary'}
              onClick={() => p.dispatch({ type: 'expand', target: 'local' })}
            >
              Expand my video
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={p.layout.mode === 'split'}
              onClick={() => p.dispatch({ type: 'swap-primary' })}
            >
              Swap videos
            </Button>
          </div>
        ) : null}
      </div>
      <Modal
        open={filters}
        onOpenChange={setFilters}
        title="Video enhancements"
        description="Applied to your own video before it is sent."
      >
        <EnhancementControls />
      </Modal>
    </div>
  );
}
