import { ReactNode } from 'react';
import Sidebar from './Sidebar';
import Header from './Header';

interface LayoutProps {
  title: string;
  children: ReactNode;
}

// SSEProvider (mounted at app root) owns the single EventSource connection.
// Do NOT call useSSE here — it would open a SECOND connection per page.
export default function Layout({ title, children }: LayoutProps) {
  return (
    // h-full (not h-screen/h-dvh): #root already has height:100% from index.css,
    // so this fills via the real DOM reflow chain instead of a cached viewport-unit
    // snapshot. vh/dvh units can freeze at a stale value after certain native
    // browser dialogs (file picker) resize the visual viewport — Chromium doesn't
    // always invalidate them. Percentage heights recompute reliably on layout.
    <div className="h-full flex md:p-2 md:gap-2 overflow-hidden">
      {/* Sidebar handles its own mobile-drawer vs desktop-rail layout */}
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden md:gap-2">
        <Header title={title} />
        {/* Tighter padding on mobile, generous on desktop */}
        {/* pb-24 on mobile adds clearance below floating bottom pill (pill height + safe-area) */}
        {/* ringo-scroll: the app's own warm, thin scrollbar (index.css) — the page
            scroller used the OS default, so it never matched the rest of the design. */}
        <main className="flex-1 min-h-0 p-4 pb-24 md:p-6 md:pb-6 lg:p-8 lg:pb-8 overflow-y-scroll [overflow-x:clip] [scrollbar-gutter:stable] ringo-scroll">{children}</main>
      </div>
    </div>
  );
}
