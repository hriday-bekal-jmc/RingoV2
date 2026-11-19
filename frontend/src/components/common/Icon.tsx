// Shared line-icon set — thin (1.5px) stroke, currentColor. Mirrors the
// design-reference app's icon vocabulary. Add cases as new icons are needed;
// keep the set small — this is not an icon library, just what the UI uses.

export type IconName =
  | 'plus' | 'file' | 'wallet' | 'arrow-back' | 'inbox' | 'check'
  | 'users' | 'user' | 'user-plus' | 'search' | 'history' | 'clock' | 'arrow-right' | 'cog'
  | 'plane' | 'cart' | 'laptop' | 'calendar' | 'sun' | 'train' | 'warning' | 'sparkle'
  | 'route' | 'gift' | 'clipboard' | 'glass'
  | 'briefcase' | 'building' | 'home' | 'phone' | 'mail' | 'star' | 'shield' | 'heart' | 'car' | 'globe'
  | 'x' | 'pencil' | 'trash' | 'copy' | 'dots' | 'download' | 'ban' | 'bus' | 'walk' | 'chevron-down';

const PATHS: Record<IconName, React.ReactNode> = {
  plus:          <path d="M12 5v14M5 12h14" />,
  file:          <path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9zM14 3v6h6M9 13h6M9 17h4" />,
  wallet:        <path d="M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2zM16 12h3" />,
  'arrow-back':  <path d="M9 14l-4-4 4-4M5 10h11a4 4 0 014 4v3" />,
  inbox:         <path d="M3 13l3-9h12l3 9M3 13v6a2 2 0 002 2h14a2 2 0 002-2v-6M3 13h5l1 2h6l1-2h5" />,
  check:         <path d="M5 12l5 5L20 7" />,
  users:         <><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0114 0M16 4a4 4 0 010 8M22 21a7 7 0 00-5-6.7" /></>,
  user:          <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></>,
  search:        <><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></>,
  history:       <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  clock:         <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  'arrow-right': <path d="M5 12h14M13 6l6 6-6 6" />,
  cog:           <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 01-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3h0a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8v0a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></>,
  plane:         <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 00-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1L15 22v-1.5L13 19v-5.5z" />,
  cart:          <><circle cx="9" cy="20" r="1.5" /><circle cx="18" cy="20" r="1.5" /><path d="M3 4h2l3 12h11l2-8H6" /></>,
  laptop:        <><rect x="3" y="5" width="18" height="11" rx="1" /><path d="M2 19h20" /></>,
  calendar:      <><rect x="3" y="5" width="18" height="16" rx="1" /><path d="M3 9h18M8 3v4M16 3v4" /></>,
  sun:           <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" /></>,
  train:         <><rect x="5" y="3" width="14" height="14" rx="2" /><path d="M5 10h14M9 21l-2-3M15 21l2-3" /><circle cx="9" cy="14" r="0.5" fill="currentColor" /><circle cx="15" cy="14" r="0.5" fill="currentColor" /></>,
  warning:       <path d="M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0zM12 9v4M12 17h0" />,
  sparkle:       <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  'user-plus':   <><circle cx="9" cy="7" r="4" /><path d="M2 21a7 7 0 0114 0M19 8v6M22 11h-6" /></>,
  route:         <><circle cx="6" cy="5" r="2" /><circle cx="18" cy="19" r="2" /><path d="M6 7v3a4 4 0 004 4h4a4 4 0 014 4v0" /></>,
  gift:          <><rect x="4" y="8" width="16" height="12" rx="1" /><path d="M4 13h16M12 8v12" /><path d="M12 8c0-2 1.5-4 3.5-4 1.2 0 2 .8 2 1.8 0 1.6-2.2 2.2-5.5 2.2zM12 8c0-2-1.5-4-3.5-4-1.2 0-2 .8-2 1.8 0 1.6 2.2 2.2 5.5 2.2z" /></>,
  clipboard:     <><rect x="6" y="4" width="12" height="16" rx="1" /><rect x="9" y="2" width="6" height="4" rx="1" /><path d="M9 10h6M9 13h6M9 16h4" /></>,
  glass:         <path d="M8 3h8l-1 8a3 3 0 01-6 0zM12 14v6M9 20h6" />,
  briefcase:     <><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2M2 13h20" /></>,
  building:      <><rect x="4" y="2" width="16" height="20" rx="1" /><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 22v-4h4v4" /></>,
  home:          <path d="M3 11l9-7 9 7M5 10v10h14V10" />,
  phone:         <path d="M4 4h4l1.5 5-2 1.5a11 11 0 006 6l1.5-2 5 1.5v4a2 2 0 01-2.2 2A18 18 0 013 6.2 2 2 0 015 4z" />,
  mail:          <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  star:          <path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7z" />,
  shield:        <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />,
  heart:         <path d="M12 20s-7-4.5-9.5-9A5 5 0 0112 5a5 5 0 019.5 6c-2.5 4.5-9.5 9-9.5 9z" />,
  car:           <><path d="M4 16l1.5-5A2 2 0 017.4 9.5h9.2A2 2 0 0118.5 11L20 16" /><rect x="2" y="16" width="20" height="4" rx="1" /><circle cx="7" cy="20" r="1.2" /><circle cx="17" cy="20" r="1.2" /></>,
  globe:         <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" /></>,
  x:             <path d="M6 6l12 12M6 18L18 6" />,
  pencil:        <path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3zM13.5 6.5l3 3" />,
  trash:         <path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M6 7l1 13a1 1 0 001 1h8a1 1 0 001-1l1-13" />,
  copy:          <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M4 16V6a2 2 0 012-2h10" /></>,
  bus:           <><rect x="4" y="4" width="16" height="13" rx="2" /><path d="M4 11h16M7 20v-3M17 20v-3M8 14h.01M16 14h.01" /></>,
  walk:          <><circle cx="13" cy="4.5" r="1.5" /><path d="M9 21l2-6 3 3v3M10 12l1-4 3 1 2 3M11 8l-3 2-1 3" /></>,
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  download:      <path d="M12 4v11M7 10l5 5 5-5M4 19h16" />,
  ban:           <><circle cx="12" cy="12" r="8.5" /><path d="M6 6l12 12" /></>,
  dots:          <><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
};

// Runtime list of every icon name — powers the admin IconPicker without
// duplicating the union type as a hand-maintained array.
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export default function Icon({ name, className = 'w-5 h-5' }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name]}
    </svg>
  );
}
