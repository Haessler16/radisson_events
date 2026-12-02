import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#25241F',
        muted: '#817D72',
        gold: '#9B835B',
        olive: '#B8B9A7',
        cream: '#F7F5F0',
        line: '#E9E5DC',
      },
      boxShadow: { soft: '0 12px 36px rgba(48,43,32,.06)' },
    },
  },
  plugins: [],
};

export default config;
