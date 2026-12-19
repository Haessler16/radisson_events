'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  ChartNoAxesCombined,
  FolderSync,
  History,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Layers,
  LogOut,
  Menu,
  RefreshCw,
  Upload,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@/lib/security/permissions';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { useApp } from './app-provider';
import { useSync } from './sync/sync-provider';
import { ThemeToggle } from './ui/theme-toggle';

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  permission: Permission;
};

const NAV: readonly NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: 'dashboard.view' },
  { href: '/eventos', label: 'Eventos', icon: Layers, permission: 'events.manage' },
  { href: '/reservas', label: 'Reservas', icon: CalendarDays, permission: 'reservations.view' },
  { href: '/mesas', label: 'Mesas', icon: LayoutGrid, permission: 'tables.view' },
  { href: '/analise', label: 'Análise de eventos', icon: ChartNoAxesCombined, permission: 'analytics.view' },
  { href: '/informacoes', label: 'Informações', icon: BookOpen, permission: 'information.view' },
  { href: '/funcionarios', label: 'Funcionários', icon: Users, permission: 'employees.view' },
  { href: '/importar', label: 'Importar planilha', icon: Upload, permission: 'import.use' },
  { href: '/sincronizacao', label: 'Sincronização', icon: FolderSync, permission: 'sync.use' },
  { href: '/auditoria', label: 'Auditoria', icon: History, permission: 'audit.view' },
  { href: '/usuarios', label: 'Usuários', icon: UserCog, permission: 'users.manage' },
];

function pageTitle(pathname: string): string {
  const found = NAV.find((item) => pathname.startsWith(item.href));
  return found?.label ?? 'Gestão de eventos';
}

export function Sidebar({ children }: { children: ReactNode }) {
  const { data, session, actorEmployeeId, setActorEmployeeId, refresh, refreshing, logout } =
    useApp();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { files } = useSync();
  // Revisão pendente precisa ser visível fora da tela de sincronização.
  const pendingReview = files.filter((file) => file.status === 'review').length;
  const reviewLabel = `${pendingReview} planilha${pendingReview === 1 ? '' : 's'} em revisão`;
  // A navegação é apenas conforto: cada página/endpoint revalida no servidor.
  const visibleNav = NAV.filter((item) => sessionHasPermission(session, item.permission));

  const nav = (
    <>
      <div className="mb-9 px-2">
        <Link href="/dashboard" onClick={() => setMobileOpen(false)}>
          <div className="text-[23px] tracking-[.22em] font-light text-gold">RADISSON</div>
          <div className="eyebrow mt-1">HOTEL CURITIBA · EVENTOS</div>
        </Link>
      </div>
      <div className="eyebrow px-3 mb-3">MENU PRINCIPAL</div>
      <nav className="space-y-1" aria-label="Menu principal">
        {visibleNav.map((item) => {
          const active = pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={`nav-item ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon size={17} />
              {item.label}
              {item.href === '/sincronizacao' && pendingReview > 0 && (
                <>
                  <span
                    className="pill ml-auto bg-amber-50 text-amber-800 border border-amber-200"
                    aria-hidden="true"
                    title={reviewLabel}
                  >
                    {pendingReview}
                  </span>
                  <span className="sr-only">{reviewLabel}</span>
                </>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto panel p-4 bg-surface-soft !shadow-none">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <span
            className={`h-2 w-2 rounded-full ${session?.store === 'supabase' ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
          />
          {session?.store === 'supabase' ? 'Supabase conectado' : 'Demonstração local'}
        </div>
        <p className="text-[11px] text-muted mt-1.5 leading-relaxed">
          {session?.store === 'supabase'
            ? 'Dados compartilhados entre os computadores, com sincronização automática.'
            : 'Dados salvos localmente no servidor. Configure o Supabase para uso compartilhado em produção.'}
        </p>
        <div className="flex gap-1 mt-3" aria-hidden>
          <span className="h-1.5 flex-1 rounded-full bg-gold" />
          <span className="h-1.5 flex-1 rounded-full bg-olive" />
        </div>
      </div>
    </>
  );

  return (
    <main className="app-shell flex">
      <aside className="hidden lg:flex w-[238px] shrink-0 bg-surface border-r border-line p-5 flex-col min-h-screen sticky top-0 h-screen">
        {nav}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden print:hidden">
          <button
            className="absolute inset-0 bg-black/30"
            aria-label="Fechar menu"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-[270px] h-full bg-surface p-5 flex flex-col shadow-2xl">
            <button
              className="btn-quiet !p-2 absolute right-4 top-4"
              onClick={() => setMobileOpen(false)}
              aria-label="Fechar menu"
            >
              <X size={16} />
            </button>
            {nav}
          </aside>
        </div>
      )}

      <section className="flex-1 min-w-0">
        <header className="app-header min-h-[72px] flex flex-wrap items-center justify-between gap-3 px-4 md:px-9 py-2.5 md:py-3 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              className="btn-quiet !p-2 lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Abrir menu"
            >
              <Menu size={18} />
            </button>
            <div className="min-w-0">
              <div className="eyebrow hidden sm:block">RADISSON HOTEL CURITIBA</div>
              <div className="text-sm font-semibold sm:mt-1 truncate">
                <span className="hidden sm:inline">Gestão de eventos / </span>
                <span className="sm:text-faint sm:font-normal">{pageTitle(pathname)}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 md:gap-3 shrink-0">
            {pendingReview > 0 && (
              <Link
                href="/sincronizacao"
                className="hidden md:inline-flex pill gap-1.5 bg-amber-50 text-amber-800 border border-amber-200"
                title={`${reviewLabel} — abrir sincronização`}
              >
                <AlertTriangle size={12} /> {reviewLabel}
              </Link>
            )}
            {session?.demoMode && (
              <span className="hidden md:inline-flex pill bg-amber-50 text-amber-800 border border-amber-200">
                Modo demonstração
              </span>
            )}
            <div className="hidden lg:flex items-center gap-2">
              <label htmlFor="actor" className="text-[10px] text-faint uppercase tracking-wider">
                Atuando como
              </label>
              <select
                id="actor"
                className="field !w-auto !py-2 !px-3 text-xs max-w-[150px]"
                value={actorEmployeeId}
                onChange={(event) => setActorEmployeeId(event.target.value)}
              >
                {(data?.employees ?? [])
                  .filter((employee) => employee.active)
                  .map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.name}
                    </option>
                  ))}
              </select>
            </div>
            <button
              className="btn-quiet !p-2.5"
              onClick={() => void refresh()}
              title="Atualizar dados"
              aria-label="Atualizar dados"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
            </button>
            <ThemeToggle />
            {session?.authenticated && (
              <Link
                href="/alterar-senha"
                className="btn-quiet !p-2.5"
                title="Alterar senha"
                aria-label="Alterar senha"
              >
                <KeyRound size={15} />
              </Link>
            )}
            {sessionHasPermission(session, 'import.use') && (
              <Link href="/importar" className="btn-quiet hidden sm:flex items-center gap-2">
                <Upload size={14} /> Importar
              </Link>
            )}
            {session?.required && (
              <button
                className="btn-quiet !p-2.5"
                onClick={() => void logout()}
                title="Sair"
                aria-label="Sair"
              >
                <LogOut size={15} />
              </button>
            )}
            <div className="h-9 w-9 shrink-0 rounded-full bg-gold text-on-accent flex items-center justify-center text-xs font-bold shadow-sm">
              RC
            </div>
          </div>
        </header>

        <div className="p-4 md:p-9 max-w-[1500px] mx-auto">{children}</div>
      </section>
    </main>
  );
}
