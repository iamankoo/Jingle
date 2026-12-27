import * as Switch from '@radix-ui/react-switch';
import { USES_MOCK_SERVICES } from '../../config';
import type { EnhancementSettings } from '../../domain/types';
import { useAppState } from '../../state/appState';
import { useServices } from '../../services/context';

export function ToggleRow({
  id,
  label,
  checked,
  onChange,
  disabled,
  hint,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4">
      <label htmlFor={id} className="flex flex-col">
        <span className="font-semibold text-ink">{label}</span>
        {hint ? <span className="text-sm text-muted">{hint}</span> : null}
      </label>
      <Switch.Root
        id={id}
        checked={checked}
        disabled={disabled ?? false}
        onCheckedChange={onChange}
        className="relative h-7 w-12 shrink-0 rounded-full bg-line data-[state=checked]:bg-brand-600 disabled:opacity-50"
      >
        <Switch.Thumb className="block h-5 w-5 translate-x-1 rounded-full bg-white transition data-[state=checked]:translate-x-6" />
      </Switch.Root>
    </div>
  );
}

/** Video enhancement controls (requirement 3.7): master switch, individual effects, optional beauty mode, intensity. */
export function EnhancementControls() {
  const { media } = useServices();
  const settings = useAppState((s) => s.enhancements);
  const setEnhancements = useAppState((s) => s.setEnhancements);
  const apply = (patch: Partial<EnhancementSettings>) => {
    const next = { ...settings, ...patch };
    setEnhancements(next);
    media.setEnhancements(next);
  };
  const off = !settings.enabled;
  return (
    <div className="flex flex-col gap-1">
      <ToggleRow
        id="enh-enabled"
        label="Video enhancements"
        checked={settings.enabled}
        onChange={(enabled) => apply({ enabled })}
        hint="Turn off to disable all enhancement."
      />
      <ToggleRow
        id="enh-skin"
        label="Smooth skin"
        checked={settings.smoothSkin}
        disabled={off}
        onChange={(smoothSkin) => apply({ smoothSkin })}
      />
      <ToggleRow
        id="enh-light"
        label="Auto lighting"
        checked={settings.autoLighting}
        disabled={off}
        onChange={(autoLighting) => apply({ autoLighting })}
      />
      <ToggleRow
        id="enh-exposure"
        label="Exposure correction"
        checked={settings.exposureCorrection}
        disabled={off}
        onChange={(exposureCorrection) => apply({ exposureCorrection })}
      />
      <ToggleRow
        id="enh-beauty"
        label="Beauty mode"
        checked={settings.beautyMode}
        disabled={off}
        onChange={(beautyMode) => apply({ beautyMode })}
        hint="Optional, off by default."
      />
      <div className="flex flex-col gap-1 py-2">
        <label htmlFor="enh-intensity" className="font-semibold text-ink">
          Intensity: {settings.intensity}
        </label>
        <input
          id="enh-intensity"
          type="range"
          min={0}
          max={100}
          value={settings.intensity}
          disabled={off}
          onChange={(e) => apply({ intensity: Number(e.target.value) })}
          className="min-h-6 accent-brand-600"
        />
      </div>
      {USES_MOCK_SERVICES ? (
        <p className="text-sm text-muted">Prototype: these settings do not change any video yet.</p>
      ) : null}
    </div>
  );
}
