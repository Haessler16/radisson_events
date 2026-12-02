import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--canvas)',
        surface: {
          DEFAULT: 'var(--surface)',
          soft: 'var(--surface-soft)',
          muted: 'var(--surface-muted)',
          raised: 'var(--surface-raised)',
        },
        ink: { DEFAULT: 'var(--ink)', soft: 'var(--ink-soft)' },
        muted: 'var(--muted)',
        faint: 'var(--faint)',
        line: { DEFAULT: 'var(--line)', strong: 'var(--line-strong)' },
        gold: {
          DEFAULT: 'var(--gold)',
          strong: 'var(--gold-strong)',
          soft: 'var(--gold-soft)',
        },
        'on-accent': 'var(--on-accent)',
        olive: { DEFAULT: 'var(--olive)', soft: 'var(--olive-soft)' },
        danger: { DEFAULT: 'var(--danger)', soft: 'var(--danger-soft)' },
        natal: { DEFAULT: 'var(--natal)', soft: 'var(--natal-soft)' },
        reveillon: 'var(--reveillon)',
      },
      boxShadow: { soft: 'var(--shadow-panel)' },
    },
  },
  plugins: [],
};

export default config;
