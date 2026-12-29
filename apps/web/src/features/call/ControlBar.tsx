import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../components/ui/cn';
import type { NetworkQuality } from '../../domain/types';
import {
  CameraIcon,
  CameraOffIcon,
  ChatIcon,
  ExpandIcon,
  FlagIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  ShuffleIcon,
  SparkleIcon,
} from '../../components/ui/icons';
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
      className="h-11 w-11 shrink-0 !px-0"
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
  /** A person is on the other end: the chat and report buttons work only then. */
  matched: boolean;
  cameraOn: boolean;
  micOn: boolean;
  quality: NetworkQuality;
  chatOpen: boolean;
  searching: boolean;
  onCamera: () => void;
  onMic: () => void;
  onFullscreen: () => void;
  onNext: () => void;
  onEnd: () => void;
  onChat: () => void;
  onReport: () => void;
}

/** Controls: camera, mic, fullscreen, Next, End Call, chat toggle, filters, network status. The video layout is automatic (layoutManager). */
export function ControlBar(p: ControlBarProps) {
  const [filters, setFilters] = useState(false);
  const matched = p.matched;
  const q = QUALITY[p.quality];
  return (
    <div
      role="toolbar"
      aria-label="Call controls"
      className="call-controls flex min-h-0 min-w-0 flex-col gap-2 rounded-card border border-line bg-surface/90 p-2 shadow-card backdrop-blur sm:p-3 short:gap-1 short:overflow-y-auto short:p-1.5"
    >
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 short:gap-x-1.5 short:gap-y-1">
        <div className="flex flex-wrap items-center justify-center gap-2 short:gap-1">
          <ToolButton
            pressed={p.cameraOn}
            label={p.cameraOn ? 'Turn camera off' : 'Turn camera on'}
            onClick={p.onCamera}
          >
            {p.cameraOn ? <CameraIcon /> : <CameraOffIcon />}
          </ToolButton>
          <ToolButton pressed={p.micOn} label={p.micOn ? 'Mute microphone' : 'Unmute microphone'} onClick={p.onMic}>
            {p.micOn ? <MicIcon /> : <MicOffIcon />}
          </ToolButton>
          <ToolButton label="Toggle fullscreen" onClick={p.onFullscreen}>
            <ExpandIcon />
          </ToolButton>
          <ToolButton label="Filters" onClick={() => setFilters(true)}>
            <SparkleIcon />
          </ToolButton>
        </div>
        <div className="flex max-w-full min-w-[15rem] flex-1 flex-wrap items-center justify-center gap-2 sm:flex-none short:min-w-0 short:gap-1">
          <ToolButton
            pressed={p.chatOpen}
            label={p.chatOpen ? 'Hide chat' : 'Show chat'}
            onClick={p.onChat}
            disabled={!matched}
          >
            <ChatIcon />
          </ToolButton>
          <ToolButton label="Report user" onClick={p.onReport} disabled={!matched}>
            <FlagIcon />
          </ToolButton>
          <Button
            className="flex-1 whitespace-nowrap max-[359px]:px-3 max-[359px]:[&>svg]:hidden sm:flex-none sm:px-6"
            onClick={p.onNext}
            disabled={p.searching && !matched}
          >
            <span>Next</span>
            <ShuffleIcon />
          </Button>
          <Button
            variant="danger"
            className="flex-1 whitespace-nowrap max-[359px]:px-3 max-[359px]:[&>svg]:hidden sm:flex-none"
            onClick={p.onEnd}
          >
            <PhoneOffIcon />
            <span>{matched ? 'End Call' : 'Cancel'}</span>
          </Button>
        </div>
      </div>
      <div className="call-secondary flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
        <p className="inline-flex items-center gap-2 text-ink-soft" role="status">
          <span aria-hidden="true" className={cn('h-2.5 w-2.5 rounded-full', q.tone)} />
          {q.text}
        </p>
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
