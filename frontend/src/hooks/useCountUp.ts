import { useEffect, useState } from 'react';

// Animates a number counting up from its previous value (0 on first mount)
// whenever the target changes — badges tick up instead of just appearing.
export function useCountUp(target: number, duration = 400): number {
  const [value, setValue] = useState(0);

  useEffect(() => {
    const from = value;
    const delta = target - from;
    if (delta === 0) return;
    const start = performance.now();
    let raf: number;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) * (1 - t); // ease-out
      setValue(Math.round(from + delta * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return value;
}
