/**
 * Smooth open / close for a section (height + fade). AnimatePresence keeps the content
 * mounted until it has slid shut, so nothing snaps. Respects prefers-reduced-motion
 * (framer-motion skips the animation then).
 *
 * overflow is hidden ONLY while moving: left hidden, it clipped dropdowns opened inside
 * the section (e.g. 交通手段 in an open leg).
 */
import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

export default function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const [settled, setSettled] = useState(open);
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="collapse"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
          onAnimationStart={() => setSettled(false)}
          onAnimationComplete={() => setSettled(true)}
          style={{ overflow: settled ? 'visible' : 'hidden' }}
          className={className}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
