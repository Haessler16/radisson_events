'use client';

import { motion } from 'framer-motion';
import { useMotionPreset } from '@/lib/ui/motion';

/** Troca de valor com fade curto, sem contagem nem alteração de layout. */
export function AnimatedNumber({
  value,
  className = '',
}: {
  value: string;
  className?: string;
}) {
  const { number } = useMotionPreset();
  return (
    <motion.span key={value} {...number} className={`inline-block ${className}`}>
      {value}
    </motion.span>
  );
}
