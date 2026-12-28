import type { ReactNode } from 'react';

/** Small outline icons (24px grid, 2px stroke, round caps) drawn here so the app needs no icon dependency. Decorative: the button carries the name. */
function Svg({ children, className = 'h-5 w-5' }: { children: ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const MicIcon = () => (
  <Svg>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </Svg>
);
export const MicOffIcon = () => (
  <Svg>
    <path d="M3 3l18 18M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3" />
  </Svg>
);
export const CameraIcon = () => (
  <Svg>
    <rect x="2.5" y="6" width="13" height="12" rx="3" />
    <path d="M15.5 10.5 21 7.5v9l-5.5-3" />
  </Svg>
);
export const CameraOffIcon = () => (
  <Svg>
    <path d="M3 3l18 18M7 6h5.5A3 3 0 0 1 15.5 9v5M15.5 17.5V18a3 3 0 0 1-3 0H5.5a3 3 0 0 1-3-3V9a3 3 0 0 1 1.3-2.5M15.5 10.5 21 7.5v9" />
  </Svg>
);
export const SwitchCameraIcon = () => (
  <Svg>
    <path d="M4 8V6a2 2 0 0 1 2-2h2M20 16v2a2 2 0 0 1-2 2h-2M4 4l3 3M20 20l-3-3" />
    <path d="M8 12a4 4 0 0 1 7-2.6M16 12a4 4 0 0 1-7 2.6" />
  </Svg>
);
export const ExpandIcon = () => (
  <Svg>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
);
export const SparkleIcon = () => (
  <Svg>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z" />
  </Svg>
);
export const ChatIcon = () => (
  <Svg>
    <path d="M21 12a8 8 0 0 1-11.7 7.1L4 20l1-4.5A8 8 0 1 1 21 12Z" />
  </Svg>
);
export const FlagIcon = () => (
  <Svg>
    <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
  </Svg>
);
export const ShuffleIcon = () => (
  <Svg>
    <path d="M3 7h3.5a4 4 0 0 1 3.2 1.6l4.6 6.8a4 4 0 0 0 3.2 1.6H21M3 17h3.5a4 4 0 0 0 3.2-1.6M21 7h-3.5a4 4 0 0 0-3.2 1.6M18 4l3 3-3 3M18 14l3 3-3 3" />
  </Svg>
);
export const PhoneOffIcon = () => (
  <Svg>
    <path d="M3 3l18 18M10.7 5.2 9 4H5a1 1 0 0 0-1 1c0 8.3 6.7 15 15 15a1 1 0 0 0 1-1v-4l-2.4-1.7a1 1 0 0 0-1.3.1l-1.3 1.2M7.5 7.5c-.2 1.7.9 4 2.8 6" />
  </Svg>
);
