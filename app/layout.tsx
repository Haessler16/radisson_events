import './globals.css';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { ThemePrintGuard } from '@/components/ui/theme-print-guard';
import { DevToolsGuard } from '@/components/security/devtools-guard';

export const metadata: Metadata = {
  title: 'Radisson | Gestão de Eventos',
  description: 'Gestão de reservas de Natal e Réveillon — Radisson Hotel Curitiba',
  applicationName: 'Radisson Eventos',
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon-32.png', type: 'image/png', sizes: '32x32' },
      { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
      { url: '/icon-512.png', type: 'image/png', sizes: '512x512' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f6f2',
};

const THEME_BOOTSTRAP =
  "try{if(localStorage.getItem('radisson-theme')==='dark'){document.documentElement.classList.add('dark')}}catch(e){}";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Nonce emitido pelo middleware e aplicado ao único script inline da aplicação.
  // O conteúdo é uma constante: nunca interpola dados de usuário.
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/*
          React não serializa `nonce` para o cliente durante a hidratação (por
          segurança), o que gera um aviso de mismatch benigno. O script já foi
          executado a partir do HTML do servidor com o nonce válido.
        */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }}
        />
      </head>
      <body>
        <ThemePrintGuard />
        <DevToolsGuard />
        {children}
      </body>
    </html>
  );
}
