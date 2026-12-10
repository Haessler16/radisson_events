export const PAGE_SIZE_OPTIONS = [10, 25, 50] as const;
export const DEFAULT_PAGE_SIZE = 25;

export type PaginationParams = {
  page: number;
  pageSize: number;
};

export type Paginated<T> = {
  data: T[];
  total: number;
  totalPages: number;
  /** Página realmente exibida, já limitada entre 1 e o total de páginas. */
  currentPage: number;
  /** Índice 1-based do primeiro item da página (0 quando não há itens). */
  firstItem: number;
  /** Índice 1-based do último item da página (0 quando não há itens). */
  lastItem: number;
};

/**
 * Paginação client-side usada depois de todos os filtros. A página é limitada
 * ao intervalo válido, então remover registros da última página não deixa a
 * tabela vazia.
 */
export function paginate<T>(items: T[], { page, pageSize }: PaginationParams): Paginated<T> {
  const total = items.length;
  const safePageSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.trunc(pageSize) : DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages);
  const startIndex = (currentPage - 1) * safePageSize;
  const data = items.slice(startIndex, startIndex + safePageSize);
  return {
    data,
    total,
    totalPages,
    currentPage,
    firstItem: total === 0 ? 0 : startIndex + 1,
    lastItem: total === 0 ? 0 : startIndex + data.length,
  };
}
