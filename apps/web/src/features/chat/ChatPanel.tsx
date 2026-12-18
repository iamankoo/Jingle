import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../components/ui/cn';
import { LIMITS } from '../../config';
import type { ChatMessage } from '../../domain/types';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';

const EMOJI = ['😀', '😂', '😍', '👍', '🙏', '🎉', '😢', '🔥'];
const STATUS_TEXT: Record<ChatMessage['status'], string> = {
  sending: 'Sending…',
  sent: 'Sent',
  failed: 'Failed to send',
};

export const formatTime = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);

/** Pure rule: stay pinned to the newest message only if the reader is already at the bottom, or wrote the message. */
export const shouldFollow = (atBottom: boolean, lastFromMe: boolean): boolean => atBottom || lastFromMe;

function Bubble({ message, onRetry }: { message: ChatMessage; onRetry: () => void }) {
  const [copied, setCopied] = useState(false);
  const mine = message.from === 'me';
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text); // only on an explicit click
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <li className={cn('flex flex-col gap-0.5', mine ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3 py-2',
          mine ? 'bg-brand-600 text-white' : 'bg-surface-alt text-ink',
          message.status === 'failed' && 'ring-2 ring-danger',
        )}
      >
        {/* User text is always rendered as text, never as markup. dir=auto handles RTL. */}
        <p dir="auto" className="whitespace-pre-wrap break-words">
          {message.text}
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted">
        <time dateTime={new Date(message.at).toISOString()}>{formatTime(message.at)}</time>
        {mine ? <span>{STATUS_TEXT[message.status]}</span> : null}
        {message.status === 'failed' ? (
          <button type="button" className="font-semibold text-danger underline" onClick={onRetry}>
            Retry
          </button>
        ) : null}
        <button type="button" className="underline" onClick={() => void copy()} aria-label="Copy message">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </li>
  );
}

function SafetyDialog({
  kind,
  onClose,
  onBlock,
}: {
  kind: 'report' | 'block' | null;
  onClose: () => void;
  onBlock: () => Promise<void>;
}) {
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDone(false);
    setFailed(false);
  }, [kind]);
  return (
    <Modal
      open={kind !== null}
      onOpenChange={(o) => !o && onClose()}
      title={kind === 'report' ? 'Report this user' : 'Block this user'}
      description={
        kind === 'report'
          ? 'Tell us what went wrong. Prototype: reports are not sent anywhere yet.'
          : 'Blocking ends this call and stops you from being matched with this person again.'
      }
    >
      {done ? (
        <p role="status" className="text-ink-soft">
          {kind === 'block'
            ? 'Blocked.'
            : 'Noted for this prototype only. The real report flow arrives in a later phase.'}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {failed ? (
            <p role="alert" className="text-danger">
              That did not work. Please try again.
            </p>
          ) : null}
          <Button
            variant={kind === 'block' ? 'danger' : 'primary'}
            onClick={() => {
              if (kind !== 'block') return setDone(true);
              onBlock().then(
                () => setDone(true),
                () => setFailed(true),
              );
            }}
          >
            {kind === 'report' ? 'Submit report' : 'Block user'}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      )}
    </Modal>
  );
}

/** Text-only chat for a call (requirement 3.5). No attachments. The transcript lives in memory only. */
export function ChatPanel({ peerName }: { peerName: string }) {
  const { chat, call, api } = useServices();
  const messages = useObservable(chat.messages);
  const typing = useObservable(chat.peerTyping);
  const [draft, setDraft] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const [safety, setSafety] = useState<'report' | 'block' | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const seen = useRef(0);

  const toBottom = () => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(0);
  };

  useEffect(() => {
    const added = messages.length - seen.current;
    seen.current = messages.length;
    if (added <= 0) return;
    const last = messages[messages.length - 1];
    if (last && shouldFollow(atBottom.current, last.from === 'me')) toBottom();
    else setUnseen((n) => n + added);
  }, [messages]);

  function onScroll() {
    const el = list.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (atBottom.current) setUnseen(0);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() === '') return;
    chat.send(draft);
    setDraft('');
    setEmojiOpen(false);
  }

  return (
    <section aria-label={`Chat with ${peerName}`} className="flex h-full min-h-0 flex-col bg-white">
      <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h2 className="truncate font-bold text-ink">
          Chat with <bdi>{peerName}</bdi>
        </h2>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setSafety('report')}>
            Report
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSafety('block')}>
            Block
          </Button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <div
          ref={list}
          onScroll={onScroll}
          role="log"
          aria-live="polite"
          aria-label="Messages"
          className="h-full overflow-y-auto p-3"
        >
          <ul className="flex flex-col gap-3">
            {messages.length === 0 ? <li className="text-center text-muted">No messages yet. Say hello!</li> : null}
            {messages.map((m) => (
              <Bubble key={m.id} message={m} onRetry={() => chat.retry(m.id)} />
            ))}
          </ul>
        </div>
        {unseen > 0 ? (
          <Button size="sm" className="absolute bottom-2 left-1/2 -translate-x-1/2" onClick={toBottom}>
            {unseen} new {unseen === 1 ? 'message' : 'messages'} ↓
          </Button>
        ) : null}
      </div>
      <p className="h-5 px-3 text-sm text-muted" aria-live="polite">
        {typing ? `${peerName} is typing…` : ''}
      </p>
      {emojiOpen ? (
        <div role="group" aria-label="Emoji" className="flex flex-wrap gap-1 border-t border-line px-3 py-2">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              className="h-10 w-10 rounded-lg text-xl hover:bg-brand-50"
              aria-label={`Insert ${e}`}
              onClick={() => setDraft((d) => d + e)}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}
      <form onSubmit={submit} className="flex items-center gap-2 border-t border-line p-3">
        <Button variant="ghost" aria-label="Emoji" aria-expanded={emojiOpen} onClick={() => setEmojiOpen((o) => !o)}>
          😊
        </Button>
        <label htmlFor="chat-input" className="sr-only">
          Message
        </label>
        <input
          id="chat-input"
          dir="auto"
          value={draft}
          maxLength={LIMITS.chatMessageMax}
          onChange={(e) => {
            setDraft(e.target.value);
            chat.notifyTyping();
          }}
          placeholder="Type a message"
          autoComplete="off"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-line px-3 text-base"
        />
        <Button type="submit" disabled={draft.trim() === ''}>
          Send
        </Button>
      </form>
      <SafetyDialog
        kind={safety}
        onClose={() => setSafety(null)}
        onBlock={async () => {
          const who = call.state.get().peer;
          if (who) await api.blockUser(who.ref);
        }}
      />
    </section>
  );
}
