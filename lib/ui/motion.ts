'use client';

import { useMemo } from 'react';
import { useReducedMotion, type Transition } from 'framer-motion';

/**
 * Timings centralizados do sistema de motion.
 * Prioridade para `transform` e `opacity`; nenhum preset anima filtros.
 */
export const motionTiming = {
  press: 90,
  fast: 150,
  crossfade: 180,
  page: 180,
  drawer: 200,
  modal: 220,
  number: 160,
  toast: 180,
  stagger: 30,
  /** A partir deste índice o item aparece sem stagger (listas grandes). */
  staggerLimit: 8,
  ease: [0.22, 1, 0.36, 1] as const,
};

export const motionEase = motionTiming.ease;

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
export function createMotionPresets(reduced: boolean) {
  const t = (ms: number) => transition(ms, reduced);
  const fade = {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: t(motionTiming.crossfade) },
    exit: { opacity: 0, transition: t(motionTiming.fast) },
  };

  return {
    reduced,
    fade,
    crossfade: fade,
    page: {
      initial: { opacity: 0, y: reduced ? 0 : 6 },
      animate: { opacity: 1, y: 0, transition: t(motionTiming.page) },
      exit: { opacity: 0, y: reduced ? 0 : -4, transition: t(motionTiming.fast) },
    },
    modal: {
      initial: {
        opacity: 0,
        y: reduced ? 0 : 8,
        scale: reduced ? 1 : 0.985,
      },
      animate: {
        opacity: 1,
        y: 0,
        scale: 1,
        transition: t(motionTiming.modal),
      },
      exit: {
        opacity: 0,
        y: reduced ? 0 : 4,
        scale: reduced ? 1 : 0.99,
        transition: t(motionTiming.fast),
      },
    },
    drawer: (axis: 'horizontal' | 'vertical' = 'horizontal') => {
      const delta = reduced ? 0 : axis === 'horizontal' ? 24 : 28;
      const exitDelta = reduced ? 0 : axis === 'horizontal' ? 20 : 24;
      const initial = axis === 'horizontal' ? { x: delta, opacity: 0 } : { y: delta, opacity: 0 };
      const exit = axis === 'horizontal' ? { x: exitDelta, opacity: 0 } : { y: exitDelta, opacity: 0 };
      return {
        initial,
        animate: { x: 0, y: 0, opacity: 1, transition: t(motionTiming.drawer) },
        exit: { ...exit, transition: t(motionTiming.fast) },
      };
    },
    cardHover: {
      whileHover: reduced ? undefined : { scale: 1.015 },
      whileTap: reduced ? undefined : { scale: 0.992 },
      transition: t(motionTiming.fast),
    },
    press: {
      whileTap: reduced ? undefined : { scale: 0.98 },
      transition: t(motionTiming.press),
    },
    /** Itens acima do limite entram sem animação para não pesar listas grandes. */
    staggerItem: (index = 0) => {
      if (index >= motionTiming.staggerLimit) return {};
      return {
        initial: { opacity: 0, y: reduced ? 0 : 4 },
        animate: { opacity: 1, y: 0 },
        transition: {
          ...t(motionTiming.crossfade),
          delay: reduced ? 0 : (index * motionTiming.stagger) / 1000,
        },
      };
    },
    number: {
      initial: { opacity: 0, y: reduced ? 0 : 2 },
      animate: { opacity: 1, y: 0, transition: t(motionTiming.number) },
    },
    layout: reduced
      ? { duration: 0 }
      : { duration: motionTiming.crossfade / 1000, ease: motionTiming.ease },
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
        transition: t(motionTiming.toast),
      },
      exit: {
        opacity: 0,
        y: reduced ? 0 : 6,
        scale: reduced ? 1 : 0.99,
        transition: t(motionTiming.fast),
      },
    },
  };
}

export function useMotionPreset() {
  const reduced = Boolean(useReducedMotion());
  return useMemo(() => createMotionPresets(reduced), [reduced]);
}
