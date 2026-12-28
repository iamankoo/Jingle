import { useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { LIMITS } from '../../config';
import { addKeyword, removeKeyword } from '../../domain/validation';

/** Multiple custom keywords (requirement 3.4). Enter or a comma adds one. Limits are provisional (OD-32). */
export function KeywordInput({
  keywords,
  onChange,
}: {
  keywords: readonly string[];
  onChange: (next: readonly string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | undefined>();

  function commit(raw: string) {
    const result = addKeyword(keywords, raw);
    setError(result.error);
    if (!result.error) {
      onChange(result.keywords);
      setDraft('');
    }
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit(draft);
    } else if (event.key === 'Backspace' && draft === '' && keywords.length > 0) {
      onChange(keywords.slice(0, -1));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor="keyword-input" className="sr-only">
            Add a keyword
          </label>
          <input
            id="keyword-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(undefined);
            }}
            onKeyDown={onKeyDown}
            placeholder="e.g. music, travel, football"
            aria-describedby="keyword-hint keyword-error"
            aria-invalid={error ? true : undefined}
            className="min-h-11 w-full min-w-0 rounded-xl border border-line bg-surface px-3 text-base text-ink placeholder:text-muted"
          />
        </div>
        <Button variant="secondary" onClick={() => commit(draft)}>
          Add
        </Button>
      </div>
      <p id="keyword-hint" className="text-sm text-muted">
        Press Enter or a comma to add. Up to {LIMITS.keywordMax} keywords, {LIMITS.keywordLength} characters each. More
        shared keywords can mean a better match.
      </p>
      <p id="keyword-error" role="alert" className="min-h-0 text-sm font-medium text-danger">
        {error}
      </p>
      {keywords.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Your keywords">
          {keywords.map((keyword) => (
            <li
              key={keyword}
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-brand-100 py-1 pl-3 pr-1 text-brand-900"
            >
              <bdi className="break-all">{keyword}</bdi>
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-brand-200"
                aria-label={`Remove keyword ${keyword}`}
                onClick={() => onChange(removeKeyword(keywords, keyword))}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
