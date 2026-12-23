'use client';

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { useMotionPreset } from '@/lib/ui/motion';

export default function PanelTemplate({ children }: { children: ReactNode }) {
  const { page } = useMotionPreset();
  return <motion.div {...page}>{children}</motion.div>;
}
