import type { ReactNode } from 'react';
// Simple line icons (inline SVG, no downloads).
type P = { size?: number };
const svg = (size: number, children: ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
export const IconBack = ({ size = 26 }: P) => svg(size, <path d="M15 18l-6-6 6-6" />);
export const IconNext = ({ size = 22 }: P) => svg(size, <path d="M9 18l6-6-6-6" />);
export const IconPlus = ({ size = 24 }: P) => svg(size, <path d="M12 5v14M5 12h14" />);
export const IconMinus = ({ size = 24 }: P) => svg(size, <path d="M5 12h14" />);
export const IconRefresh = ({ size = 20 }: P) => svg(size, <><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></>);
export const IconWifiOff = ({ size = 22 }: P) => svg(size, <><path d="M2 2l20 20" /><path d="M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5-2.7M19 13a10 10 0 0 0-2-1.5M12 20h.01" /></>);
export const IconClock = ({ size = 24 }: P) => svg(size, <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const IconAlert = ({ size = 24 }: P) => svg(size, <><path d="M12 3l10 18H2L12 3z" /><path d="M12 10v4M12 17h.01" /></>);
export const IconLogout = ({ size = 22 }: P) => svg(size, <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></>);
export const IconCalendar = ({ size = 24 }: P) => svg(size, <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>);
export const IconTruck = ({ size = 24 }: P) => svg(size, <><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>);
export const IconOven = ({ size = 24 }: P) => svg(size, <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 6.5h.01M10 6.5h.01" /><rect x="7" y="12" width="10" height="5" rx="1" /></>);
export const IconGive = ({ size = 24 }: P) => svg(size, <><path d="M5 12h12M13 6l6 6-6 6" /></>);
export const IconTakeBack = ({ size = 24 }: P) => svg(size, <><path d="M19 12H7M11 6l-6 6 6 6" /></>);
export const IconTrash = ({ size = 24 }: P) => svg(size, <><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></>);
export const IconBox = ({ size = 24 }: P) => svg(size, <><path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8" /></>);
export const IconLock = ({ size = 18 }: P) => svg(size, <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
