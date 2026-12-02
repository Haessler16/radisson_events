'use client';

import { useReducedMotion, type Transition } from 'framer-motion';

export const motionTiming = {
  fast: 150,
  normal: 200,
  slow: 280,
  ease: [0.22, 1, 0.36, 1] as const,
};

function transition(ms: number, reduced: boolean): Transition {
  return {
    duration: reduced ? 0 : ms / 1000,
    ease: motionTiming.ease,
  };
}

/**
 * Presets compartilhados de animação. Com `prefers-reduced-motion`, duração e
 * deslocamentos são zerados; a interface continua funcional, sem movimento.
 */
export function useMotionPreset() {
  const reduced = Boolean(useReducedMotion());

  return {
    reduced,
    fade: {
      initial: { opacity: 0 },
      animate: { opacity: 1, transition: transition(motionTiming.normal, reduced) },
      exit: { opacity: 0, transition: transition(motionTiming.fast, reduced) },
    },
    modal: {
      initial: {
        opacity: 0,
        y: reduced ? 0 : 12,
        scale: reduced ? 1 : 0.985,
      },
      animate: {
        opacity: 1,
        y: 0,
        scale: 1,
        transition: transition(motionTiming.slow, reduced),
      },
      exit: {
        opacity: 0,
        y: reduced ? 0 : 6,
        scale: reduced ? 1 : 0.99,
        transition: transition(motionTiming.fast, reduced),
      },
    },
    toast: {
      initial: {
        opacity: 0,
        y: reduced ? 0 : 10,
        scale: reduced ? 1 : 0.985,
      },
      animate: {
        opacity: 1,
        y: 0,
        scale: 1,
        transition: transition(motionTiming.normal, reduced),
      },
      exit: {
        opacity: 0,
        y: reduced ? 0 : 6,
        scale: reduced ? 1 : 0.99,
        transition: transition(motionTiming.fast, reduced),
      },
    },
  };
}
