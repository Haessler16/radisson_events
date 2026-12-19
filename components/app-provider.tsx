'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname } from 'next/navigation';
import { Loader2, RotateCcw } from 'lucide-react';
import type { Actor, DataSnapshot } from '@/lib/domain/types';
import type { AppRole, Permission } from '@/lib/security/permissions';
import { ApiError, apiFetch } from '@/lib/client-api';
import { PinGate } from './pin-gate';
import { Toasts, type ToastItem } from './toasts';
import { ErrorBanner } from './ui/feedback';

type SessionInfo = {
  required: boolean;
  authenticated: boolean;
  store: 'json' | 'supabase';
  demoMode: boolean;
  method: 'supabase' | 'pin' | 'open';
  /** Identidade autenticada (para desabilitar autoedição na UI). */
  userId?: string | null;
  /** Papel calculado no servidor. A interface só oculta ações; a autorização é no servidor. */
  role: AppRole | null;
  /** Permissões efetivas resolvidas no servidor; usadas apenas na interface. */
  permissions: Permission[];
  /** Primeiro acesso com senha temporária: redireciona para /alterar-senha. */
  mustChangePassword?: boolean;
};

type AppContextValue = {
  data: DataSnapshot | null;
  session: SessionInfo | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  actor: Actor;
  actorEmployeeId: string;
  setActorEmployeeId: (id: string) => void;
  refresh: (options?: { silent?: boolean }) => Promise<void>;
  mutate: <T>(path: string, method: string, body?: unknown) => Promise<T>;
  login: (pin: string) => Promise<void>;
  logout: () => Promise<void>;
  notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
};

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp deve ser usado dentro de AppProvider.');
  return context;
}

const ACTOR_STORAGE_KEY = 'radisson.actor';

const SUPABASE_AUTH = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [data, setData] = useState<DataSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actorId, setActorId] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const actorIdRef = useRef('');
  const dataRef = useRef<DataSnapshot | null>(null);
  const sessionRef = useRef<SessionInfo | null>(null);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const pendingLoadRef = useRef<Promise<void> | null>(null);
  const loadStateRef = useRef<(silent?: boolean) => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  const notify = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'success') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setToasts((current) => [...current, { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, 5200);
    },
    [],
  );

  const redirectToLogin = useCallback(() => {
    window.location.href = '/login';
  }, []);

  const performLoad = useCallback(
    async (silent: boolean): Promise<void> => {
      if (!silent) setRefreshing(true);
      try {
        const snapshot = await apiFetch<DataSnapshot & { store: string }>('/api/state');
        setData(snapshot);
        setError(null);
      } catch (requestError) {
        if (requestError instanceof ApiError && requestError.status === 401) {
          setSession((current) => (current ? { ...current, authenticated: false } : current));
          setData(null);
          if (SUPABASE_AUTH) redirectToLogin();
        } else {
          const message =
            requestError instanceof Error ? requestError.message : 'Falha ao carregar os dados.';
          setError(message);
          if (!silent) notify(message, 'error');
        }
      } finally {
        setRefreshing(false);
      }
    },
    [notify, redirectToLogin],
  );

  const loadState = useCallback(
    (silent = false): Promise<void> => {
      // Evita requisições concorrentes entre polling, foco, rota e mutações.
      if (!loadPromiseRef.current) {
        const task = performLoad(silent);
        loadPromiseRef.current = task.finally(() => {
          loadPromiseRef.current = null;
        });
        return loadPromiseRef.current;
      }

      // Já existe uma leitura em voo. Ela pode ter começado antes de uma mutação,
      // então agendamos UMA recarga posterior (compartilhada por quem pedir agora).
      // Assim a mutação não reutiliza uma resposta potencialmente velha.
      if (!pendingLoadRef.current) {
        pendingLoadRef.current = loadPromiseRef.current
          .catch(() => undefined)
          .then(() => {
            pendingLoadRef.current = null;
            return loadStateRef.current(silent);
          });
      }
      return pendingLoadRef.current;
    },
    [performLoad],
  );

  useEffect(() => {
    loadStateRef.current = loadState;
  }, [loadState]);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const info = await apiFetch<SessionInfo>('/api/session');
      setSession(info);
      if (info.authenticated) {
        if (info.mustChangePassword && window.location.pathname !== '/alterar-senha') {
          window.location.href = '/alterar-senha';
          return;
        }
        await loadState(true);
      } else if (info.method === 'supabase') {
        redirectToLogin();
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : 'Falha ao iniciar a aplicação.',
      );
    } finally {
      setLoading(false);
    }
  }, [loadState, redirectToLogin]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Ao trocar de aba/rota, atualiza silenciosamente sem esperar o polling.
  const pathname = usePathname();
  const lastPathnameRef = useRef(pathname);
  useEffect(() => {
    if (lastPathnameRef.current === pathname) return;
    lastPathnameRef.current = pathname;
    if (sessionRef.current?.authenticated) void loadState(true);
  }, [pathname, loadState]);

  useEffect(() => {
    if (!session?.authenticated) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadState(true);
      }
    }, 12_000);
    const onFocus = () => void loadState(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [session?.authenticated, loadState]);

  useEffect(() => {
    if (!data) return;
    const stored = window.localStorage.getItem(ACTOR_STORAGE_KEY) || '';
    const active = data.employees.filter((employee) => employee.active);
    const preferred =
      active.find((employee) => employee.id === actorIdRef.current) ||
      active.find((employee) => employee.id === stored) ||
      active[0];
    if (preferred) {
      actorIdRef.current = preferred.id;
      setActorId(preferred.id);
    }
  }, [data]);

  const setActorEmployeeId = useCallback((id: string) => {
    actorIdRef.current = id;
    setActorId(id);
    window.localStorage.setItem(ACTOR_STORAGE_KEY, id);
  }, []);

  const actor = useMemo<Actor>(() => {
    const employee = data?.employees.find((item) => item.id === actorId);
    return {
      employeeId: employee?.id ?? null,
      label: employee?.name ?? 'Operação compartilhada',
    };
  }, [actorId, data?.employees]);

  const currentActor = useCallback((): Actor => {
    const employee = dataRef.current?.employees.find((item) => item.id === actorIdRef.current);
    return {
      employeeId: employee?.id ?? null,
      label: employee?.name ?? 'Operação compartilhada',
    };
  }, []);

  const refresh = useCallback(
    async (options?: { silent?: boolean }) => {
      await loadState(options?.silent ?? false);
    },
    [loadState],
  );

  const mutate = useCallback(
    async <T,>(path: string, method: string, body?: unknown): Promise<T> => {
      try {
        const result = await apiFetch<T>(
          path,
          {
            method,
            body: body === undefined ? undefined : JSON.stringify(body),
          },
          currentActor(),
        );
        await loadState(true);
        return result;
      } catch (requestError) {
        if (requestError instanceof ApiError && requestError.status === 401) {
          setSession((current) => (current ? { ...current, authenticated: false } : current));
          if (SUPABASE_AUTH) redirectToLogin();
        }
        throw requestError;
      }
    },
    [currentActor, loadState, redirectToLogin],
  );

  const login = useCallback(
    async (pin: string) => {
      await apiFetch<{ ok: true }>('/api/session', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      const info = await apiFetch<SessionInfo>('/api/session');
      setSession(info);
      await loadState(true);
    },
    [loadState],
  );

  const logout = useCallback(async () => {
    await apiFetch('/api/session', { method: 'DELETE' });
    setData(null);
    setSession((current) => (current ? { ...current, authenticated: false } : current));
    if (SUPABASE_AUTH) redirectToLogin();
  }, [redirectToLogin]);

  const value = useMemo<AppContextValue>(
    () => ({
      data,
      session,
      loading,
      refreshing,
      error,
      actor,
      actorEmployeeId: actorId,
      setActorEmployeeId,
      refresh,
      mutate,
      login,
      logout,
      notify,
    }),
    [
      data,
      session,
      loading,
      refreshing,
      error,
      actor,
      actorId,
      setActorEmployeeId,
      refresh,
      mutate,
      login,
      logout,
      notify,
    ],
  );

  if (loading && !session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas">
        <div className="text-center">
          <div className="text-2xl tracking-[.22em] font-light text-gold">RADISSON</div>
          <div className="eyebrow mt-2">CARREGANDO GESTÃO DE EVENTOS</div>
          <span className="mt-6 mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-surface-soft text-gold">
            <Loader2 size={26} className="animate-spin" strokeWidth={1.8} />
          </span>
        </div>
      </div>
    );
  }

  if (!loading && error && !data && session?.authenticated) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-canvas p-5">
        <div className="w-full max-w-md">
          <ErrorBanner title="Não foi possível carregar os dados" message={error} />
          <button
            className="btn-primary mt-4 w-full flex items-center justify-center gap-2"
            onClick={() => void loadState()}
          >
            <RotateCcw size={16} /> Tentar novamente
          </button>
        </div>
      </main>
    );
  }

  if (session?.required && !session.authenticated) {
    if (SUPABASE_AUTH) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-canvas">
          <div className="text-center">
            <div className="text-2xl tracking-[.22em] font-light text-gold">RADISSON</div>
            <div className="eyebrow mt-2">REDIRECIONANDO PARA O LOGIN</div>
            <span className="mt-5 mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-surface-soft text-gold">
              <Loader2 size={22} className="animate-spin" strokeWidth={1.8} />
            </span>
          </div>
        </div>
      );
    }
    return (
      <>
        <PinGate onLogin={login} />
        <Toasts items={toasts} />
      </>
    );
  }

  return (
    <AppContext.Provider value={value}>
      {children}
      <Toasts items={toasts} />
    </AppContext.Provider>
  );
}
