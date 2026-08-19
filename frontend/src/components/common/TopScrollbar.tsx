/**
 * A horizontal scrollbar that sits ABOVE the thing it scrolls, stuck to the top of the view.
 *
 * A browser puts a scrollbar at the BOTTOM of the scroll box. For a long table that means the
 * only way to scroll sideways is to travel to the last row first, scroll, and travel back — so
 * the reader loses their place to reach a control they need while reading the middle. This
 * mirrors the scroll position both ways, so the bar is wherever they are.
 *
 * Collapses to zero height when the content fits, so it costs nothing on narrow tables.
 *
 * Extracted from History, which had it inline. The detail page's 表形式 tables need exactly the
 * same behaviour, and a second copy would have been a second set of sync bugs.
 */
import { useEffect, useRef, useState } from 'react';

export default function TopScrollbar({ targetRef }: { targetRef: React.RefObject<HTMLDivElement | null> }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [overflowing, setOverflowing] = useState(false);
  // Guards the two-way mirror: without it, setting one side's scrollLeft fires the other's
  // scroll handler, which sets this side back, and the bar fights the reader.
  const lock = useRef(false);

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const measure = () => {
      setWidth(target.scrollWidth);
      setOverflowing(target.scrollWidth > target.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(target);
    const onTarget = () => {
      if (lock.current || !barRef.current) return;
      lock.current = true; barRef.current.scrollLeft = target.scrollLeft; lock.current = false;
    };
    target.addEventListener('scroll', onTarget, { passive: true });
    return () => { ro.disconnect(); target.removeEventListener('scroll', onTarget); };
  }, [targetRef]);

  const onBar = () => {
    const target = targetRef.current, bar = barRef.current;
    if (!target || !bar || lock.current) return;
    lock.current = true; target.scrollLeft = bar.scrollLeft; lock.current = false;
  };

  return (
    <div
      ref={barRef}
      onScroll={onBar}
      aria-hidden
      className="ringo-scroll no-print sticky top-0 z-20 overflow-x-auto overflow-y-hidden overscroll-x-contain transition-[height] duration-150"
      style={{ height: overflowing ? 14 : 0 }}
    >
      <div style={{ width, height: 1 }} />
    </div>
  );
}
