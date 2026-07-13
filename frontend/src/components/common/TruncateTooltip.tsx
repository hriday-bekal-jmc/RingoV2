import { useEffect, useRef, useState } from 'react';

// Ellipsis-truncates text and reveals a styled tooltip with the full string
// on hover — but ONLY when the text is actually clipped (measured via
// scrollWidth vs clientWidth), so short labels that already fit get no
// pointless hover affordance. Styled to match the app (warmgray-800 chip,
// rounded, .animate-fade-in) instead of the browser's native `title` box.
interface Props {
  text: string;
  className?: string;
  /** Classes for the outer wrapper — set display/flex-basis here (e.g. "flex-1 min-w-0"). */
  wrapClassName?: string;
}

export default function TruncateTooltip({ text, className = '', wrapClassName = '' }: Props) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  return (
    <span className={`relative group/tt ${wrapClassName}`}>
      <p ref={ref} className={`truncate ${className}`}>{text}</p>
      {truncated && (
        <span
          role="tooltip"
          className="pointer-events-none absolute z-50 left-1/2 -translate-x-1/2 bottom-full mb-2 hidden group-hover/tt:block
                     w-max max-w-[260px] rounded-lg bg-warmgray-800 text-white text-[11px] leading-snug font-medium
                     px-2.5 py-1.5 shadow-lg animate-fade-in whitespace-normal text-center"
        >
          {text}
          <span className="absolute top-full left-1/2 -translate-x-1/2 -mt-1 w-2 h-2 bg-warmgray-800 rotate-45" />
        </span>
      )}
    </span>
  );
}
