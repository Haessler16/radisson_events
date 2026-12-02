import './globals.css';
import type { Metadata, Viewport } from 'next';
import { ThemePrintGuard } from '@/components/ui/theme-print-guard';

export const metadata: Metadata = {
  title: 'Radisson | Gestão de Eventos',
  description: 'Gestão de reservas de Natal e Réveillon — Radisson Hotel Curitiba',
  applicationName: 'Radisson Eventos',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f6f2',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{if(localStorage.getItem('radisson-theme')==='dark'){document.documentElement.classList.add('dark')}}catch(e){}",
          }}
        />
      </head>
      <body>
        <ThemePrintGuard />
        {children}
      </body>
    </html>
  );
}
