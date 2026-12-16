/**
 * Estado de pré-visualização do layout.
 *
 * O mapa mostra a posição em edição enquanto salva. Se o PATCH em lote falhar,
 * o preview é descartado e as posições persistidas voltam a valer.
 */
export type TableLayoutPosition = {
  tableId: string;
  positionX: number;
  positionY: number;
  rotation: number;
};

export type LayoutPreviewMap = Record<
  string,
  { positionX: number; positionY: number; rotation: number }
>;

export type LayoutDraftState = {
  preview: LayoutPreviewMap | null;
  status: 'idle' | 'saving' | 'error';
  error: string | null;
};

export const initialLayoutDraftState: LayoutDraftState = {
  preview: null,
  status: 'idle',
  error: null,
};

export type LayoutDraftAction =
  | { type: 'preview'; item: TableLayoutPosition }
  | { type: 'saving'; items: TableLayoutPosition[] }
  | { type: 'saved' }
  | { type: 'failed'; message: string }
  | { type: 'clear-error' };

function toPreviewMap(items: readonly TableLayoutPosition[]): LayoutPreviewMap {
  const map: LayoutPreviewMap = {};
  for (const item of items) {
    map[item.tableId] = {
      positionX: item.positionX,
      positionY: item.positionY,
      rotation: item.rotation,
    };
  }
  return map;
}

export function layoutDraftReducer(
  state: LayoutDraftState,
  action: LayoutDraftAction,
): LayoutDraftState {
  switch (action.type) {
    case 'preview':
      return {
        preview: { ...(state.preview ?? {}), ...toPreviewMap([action.item]) },
        status: state.status,
        error: null,
      };
    case 'saving':
      return {
        preview: { ...(state.preview ?? {}), ...toPreviewMap(action.items) },
        status: 'saving',
        error: null,
      };
    case 'saved':
      return { preview: null, status: 'idle', error: null };
    case 'failed':
      // Descarta o preview: a próxima renderização usa as posições persistidas.
      return { preview: null, status: 'error', error: action.message };
    case 'clear-error':
      return { ...state, status: 'idle', error: null };
  }
}

export function applyLayoutPreview<
  T extends { id: string; positionX: number; positionY: number; rotation: number },
>(tables: readonly T[], preview: LayoutPreviewMap | null): T[] {
  if (!preview) return [...tables];
  return tables.map((table) => {
    const pending = preview[table.id];
    if (!pending) return table;
    return { ...table, ...pending };
  });
}
