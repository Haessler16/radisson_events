import { AppProvider } from '@/components/app-provider';
import { Shell } from '@/components/shell';

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppProvider>
      <Shell>{children}</Shell>
    </AppProvider>
  );
}
