import { Loader2, Pencil, Power } from 'lucide-react';
import type { EventTypeRecord } from '@/lib/domain/types';
import { resolveEventIdentityForType } from '@/lib/ui/event-identity';

export function EventTypesTable({
  types,
  editionCounts,
  busyId,
  canManage,
  onEdit,
  onToggle,
}: {
  types: EventTypeRecord[];
  editionCounts: Record<string, number>;
  busyId: string | null;
  canManage: boolean;
  onEdit: (type: EventTypeRecord) => void;
  onToggle: (type: EventTypeRecord) => void;
}) {
  return (
    <div className="table-wrap">
      <table className="!min-w-[680px]">
        <thead>
          <tr>
            <th>Nome</th>
            <th>Descrição</th>
            <th>Edições</th>
            <th>Estado</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {types.map((type) => {
            const count = editionCounts[type.id] ?? 0;
            const identity = resolveEventIdentityForType(type);
            return (
              <tr
                key={type.id}
                className={`event-tone-${identity.key} hover:bg-surface-raised`}
              >
                <td>
                  <div className="flex items-center gap-2 font-semibold text-ink-soft">
                    <span className="event-dot h-2 w-2 shrink-0 rounded-full" aria-hidden />
                    {type.name}
                    <span className="event-chip rounded-full px-2 py-0.5 text-[10px] font-medium">
                      {identity.label}
                    </span>
                  </div>
                  <div className="text-[10px] text-faint mt-1">{type.slug}</div>
                </td>
                <td className="max-w-[360px] text-xs text-muted">
                  {type.description || '—'}
                </td>
                <td className="whitespace-nowrap">
                  {count} ediç{count === 1 ? 'ão' : 'ões'}
                </td>
                <td>
                  <span
                    className={`pill ${
                      type.active
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-surface-muted text-ink-soft border border-line'
                    }`}
                  >
                    {type.active ? 'Ativo' : 'Inativo'}
                  </span>
                </td>
                <td>
                  {canManage && (
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        className="btn-quiet !py-1.5 !px-2 text-[11px] flex items-center gap-1"
                        onClick={() => onEdit(type)}
                      >
                        <Pencil size={12} /> Editar
                      </button>
                      <button
                        type="button"
                        className="btn-quiet !py-1.5 !px-2 text-[11px] flex items-center gap-1"
                        onClick={() => onToggle(type)}
                        disabled={busyId === type.id}
                      >
                        {busyId === type.id ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Power size={12} />
                        )}
                        {type.active ? 'Desativar' : 'Ativar'}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
