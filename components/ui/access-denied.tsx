import { ShieldAlert } from 'lucide-react';

/**
 * Aviso renderizado no servidor quando o papel autenticado não tem a permissão
 * da página. Nenhum dado da seção é carregado nem enviado ao cliente.
 */
export function AccessDenied({
  title = 'Acesso restrito',
  description = 'Seu perfil não tem permissão para acessar esta seção.',
}: {
  title?: string;
  description?: string;
}) {
  return (
    <section className="panel mx-auto max-w-xl p-8 text-center" role="alert">
      <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-danger">
        <ShieldAlert size={24} />
      </span>
      <h1 className="text-base font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted">{description}</p>
    </section>
  );
}
