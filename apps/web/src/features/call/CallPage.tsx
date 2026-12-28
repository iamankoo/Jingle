import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { StatePanel } from '../../components/ui/StatePanel';
import { cn } from '../../components/ui/cn';
import { showMockPanel, USES_MOCK_SERVICES } from '../../config';
import { INITIAL_LAYOUT, layoutReducer, placementOf } from '../../layout/layoutManager';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';
import type { MediaProblem } from '../../services/types';
import { useAppState } from '../../state/appState';
import { ChatPanel } from '../chat/ChatPanel';
import { ReportDialog, type ReportTarget } from '../safety/ReportDialog';
import { ControlBar } from './ControlBar';
import { ELSEWHERE_TEXT } from './elsewhere';
import { MockPanel } from './MockPanel';
import { VideoTile } from './VideoTile';

const BOTH = 'Jingle Mingle needs both your camera and your microphone to find people.';
const BLOCKED: Record<MediaProblem, { title: string; text: string }> = {
  denied: {
    title: 'Camera and microphone access is blocked',
    text: `${BOTH} Allow access in your browser's site settings, then try again.`,
  },
  dismissed: {
    title: 'Camera and microphone were not allowed',
    text: `${BOTH} The request was closed or declined. Try again and allow both; if your browser does not ask, allow access in its site settings.`,
  },
  missing: {
    title: 'No camera or microphone found',
    text: `${BOTH} Connect them, then try again.`,
  },
  busy: {
    title: 'Camera or microphone could not be started',
    text: `${BOTH} Another app may be using one of them. Close it, then try again.`,
  },
  failed: {
    title: 'Camera or microphone could not be started',
    text: `${BOTH} Check your browser and device settings, then try again.`,
  },
};

/** Asks for camera and microphone only on an explicit click. Nothing is switched on before that (requirement 3.1). */
function PermissionScreen({
  problem,
  onAllow,
  onBack,
}: {
  problem: MediaProblem | null;
  onAllow: () => void;
  onBack: () => void;
}) {
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10">
      <h1 className="sr-only">Video chat</h1>
      {problem ? (
        <StatePanel
          kind="denied"
          title={BLOCKED[problem].title}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={onAllow}>Try again</Button>
              <Button variant="secondary" onClick={onBack}>
                Back to preferences
              </Button>
            </div>
          }
        >
          {BLOCKED[problem].text}
        </StatePanel>
      ) : (
        <StatePanel
          kind="empty"
          title="Allow camera and microphone"
          action={
            <Button size="lg" onClick={onAllow}>
              Allow camera and microphone
            </Button>
          }
        >
          Your camera and microphone stay off until you choose to allow them. After that you can turn each one off and
          on at any time.
        </StatePanel>
      )}
    </div>
  );
}

const RETRY_FAILED: Record<MediaProblem, string> = {
  denied: 'Your browser is still blocking it.',
  dismissed: 'The permission request was closed or declined.',
  missing: 'No device was found.',
  busy: 'Another app may be using it.',
  failed: 'It could not be started.',
};

function SearchingPanel({ onCancel }: { onCancel: () => void }) {
  const { mock } = useServices();
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-card border border-line bg-surface-alt p-6 text-center short:gap-1 short:p-1"
      data-testid="searching-panel"
      role="status"
      aria-live="polite"
    >
      <span aria-hidden="true" className="relative flex h-24 w-24 items-center justify-center short:hidden">
        <span className="absolute inset-0 animate-ping rounded-full border border-brand-400/50" />
        <span className="absolute inset-3 animate-ping rounded-full border border-brand-400/60 [animation-delay:400ms]" />
        <span className="h-10 w-10 animate-spin rounded-full border-4 border-brand-200 border-t-brand-600" />
      </span>
      <h2 className="text-xl font-bold text-ink">Looking for someone…</h2>
      {USES_MOCK_SERVICES ? <p className="text-ink-soft">Prototype: no real matching yet.</p> : null}
      {showMockPanel() ? (
        <Button variant="secondary" onClick={() => mock.simulateMatch()}>
          Simulate a match
        </Button>
      ) : null}
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

export function CallPage() {
  const services = useServices();
  const { media, peer, call, chat } = services;
  const preferences = useAppState((s) => s.preferences);
  const navigate = useNavigate();
  const permission = useObservable(media.permission);
  const local = useObservable(media.localStream);
  const remote = useObservable(peer.remoteStream);
  const cameraOn = useObservable(media.cameraOn);
  const micOn = useObservable(media.micOn);
  const quality = useObservable(peer.quality);
  const peerMedia = useObservable(peer.peerMedia);
  const deviceLost = useObservable(media.deviceLost);
  const problem = useObservable(media.problem);
  const callState = useObservable(call.state);
  const [layout, dispatch] = useReducer(layoutReducer, INITIAL_LAYOUT);
  // Chat starts open beside the video on wide screens, and closed on small ones where it overlays the video.
  const [chatOpen, setChatOpen] = useState(() => window.matchMedia?.('(min-width: 1024px)').matches ?? true);
  const stage = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  // Held here, above every screen of the call: the dialog stays open if the other person leaves meanwhile.
  const [report, setReport] = useState<ReportTarget | null>(null);
  const withReport = (screen: ReactNode) => (
    <>
      {screen}
      <ReportDialog target={report} onClose={() => setReport(null)} />
    </>
  );
  const reportPeer = () => {
    if (callState.peer) setReport(callState.peer);
  };

  // The saved enhancement settings apply as soon as the camera is on (and whenever they change).
  const enhancements = useAppState((s) => s.enhancements);
  useEffect(() => {
    if (permission === 'granted') media.setEnhancements(enhancements);
  }, [permission, enhancements, media]);

  // Start searching once permission is granted (and again after Next).
  useEffect(() => {
    if (permission === 'granted' && !started.current && callState.status === 'idle') {
      started.current = true;
      call.beginFind(preferences);
    }
  }, [permission, callState.status, call, preferences]);

  useEffect(() => {
    if (callState.status === 'active') dispatch({ type: 'matched' });
    else if (callState.status === 'searching') dispatch({ type: 'searching' });
  }, [callState.status]);

  // The other tab finished: nothing starts here by itself (ownership never moves silently).
  const wasElsewhere = useRef(false);
  useEffect(() => {
    if (callState.status === 'elsewhere') wasElsewhere.current = true;
    else if (callState.status === 'idle' && wasElsewhere.current) {
      wasElsewhere.current = false;
      navigate('/find');
    }
  }, [callState.status, navigate]);

  // A call that is over needs no camera or microphone: they are released at once, not when the screen is left.
  const over = callState.status === 'ended';
  useEffect(() => {
    if (over) media.stop();
  }, [over, media]);

  // Leaving the call screen stops capture and the call.
  useEffect(
    () => () => {
      call.reset();
      media.stop();
    },
    [call, media],
  );

  if (callState.status === 'elsewhere') {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-10">
        <h1 className="sr-only">Video chat</h1>
        <StatePanel kind="empty" title={ELSEWHERE_TEXT} action={<Button onClick={() => navigate('/')}>Home</Button>}>
          Continue there, or close that tab to use this one.
        </StatePanel>
      </div>
    );
  }

  if (callState.status === 'ended') {
    const name = callState.peer?.username ?? 'The other person';
    return withReport(
      <div className="mx-auto w-full max-w-xl px-4 py-10">
        <h1 className="sr-only">Video chat</h1>
        <StatePanel
          kind="empty"
          title={
            callState.endedReason === 'peer-left'
              ? `${name} left the call`
              : callState.endedReason === 'connection-lost'
                ? 'Connection lost'
                : 'Call ended'
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                onClick={() => {
                  started.current = false;
                  call.reset();
                  void media.requestPermissions();
                }}
              >
                Find someone new
              </Button>
              <Button variant="secondary" onClick={() => navigate('/')}>
                Home
              </Button>
              {callState.peer ? (
                <Button variant="ghost" onClick={reportPeer}>
                  Report {name}
                </Button>
              ) : null}
            </div>
          }
        >
          Chat messages are not kept after a call.
        </StatePanel>
      </div>,
    );
  }

  if (permission !== 'granted') {
    return (
      <PermissionScreen
        problem={permission === 'denied' ? (problem ?? 'failed') : null}
        onAllow={() => void media.requestPermissions()}
        onBack={() => navigate('/find')}
      />
    );
  }

  const matched = layout.phase === 'matched';
  const peerName = callState.peer?.username ?? '';
  const showChat = matched && chatOpen;

  const toggleFullscreen = () => {
    const el = stage.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  return withReport(
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">Video chat</h1>
      {deviceLost ? (
        <p role="alert" className="bg-danger/10 px-3 py-2 text-center text-sm text-danger">
          Your camera or microphone stopped working and is off. Check that it is connected and allowed, then press its
          button to turn it on again.{problem ? ` ${RETRY_FAILED[problem]}` : ''}
        </p>
      ) : null}
      {/* A short screen has no height for the controls below the videos: they go beside them. */}
      <div
        data-testid="call-grid"
        data-chat={showChat ? 'open' : 'closed'}
        className="call-grid min-h-0 flex-1 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:p-3 short:p-1.5"
      >
        <div
          ref={stage}
          data-testid="stage"
          data-layout={layout.phase === 'matching' ? 'matching' : layout.mode}
          className={cn('call-stage relative flex min-h-0 min-w-0 gap-2', 'flex-col lg:flex-row')}
        >
          <VideoTile
            video="local"
            label="You"
            stream={local}
            placement={placementOf(layout, 'local')}
            muted
            cameraOff={!cameraOn}
          />
          <VideoTile
            video="remote"
            label={peerName || 'Them'}
            stream={remote}
            placement={placementOf(layout, 'remote')}
            cameraOff={matched && !peerMedia.cameraOn}
            micOff={matched && !peerMedia.micOn}
            paused={matched && peerMedia.videoPaused === true}
          />
          {!matched ? (
            <SearchingPanel
              onCancel={() => {
                started.current = false;
                call.cancelFind();
                navigate('/find');
              }}
            />
          ) : null}
        </div>
        {showChat ? (
          <div className="call-chat min-h-0 min-w-0 overflow-hidden rounded-card border border-line shadow-card">
            <ChatPanel peerName={peerName} onReport={reportPeer} />
          </div>
        ) : null}
        <ControlBar
          layout={layout}
          dispatch={dispatch}
          cameraOn={cameraOn}
          micOn={micOn}
          quality={quality}
          chatOpen={chatOpen}
          searching={!matched}
          onCamera={() => media.setCameraOn(!cameraOn)}
          onMic={() => media.setMicOn(!micOn)}
          onSwitchCamera={() => media.switchCamera()}
          onFullscreen={toggleFullscreen}
          onNext={() => {
            chat.clear();
            call.next();
          }}
          onEnd={() => (matched ? call.endCall() : ((started.current = false), call.cancelFind(), navigate('/find')))}
          onChat={() => setChatOpen((o) => !o)}
          onReport={reportPeer}
        />
      </div>
      {showMockPanel() ? <MockPanel /> : null}
    </div>,
  );
}
