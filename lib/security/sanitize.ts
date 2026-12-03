/** Neutralização de fórmulas em exportações (CSV/Excel Formula Injection). */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Prefixa com apóstrofo valores que o Excel/Sheets interpretaria como fórmula.
 * Aplicar somente a campos de texto exportados, nunca a números.
 */
export function neutralizeSpreadsheetFormula(value: string): string {
  if (!value) return value;
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

/** Nome de arquivo seguro para download (sem separadores, controles ou fórmulas). */
export function safeDownloadFileName(name: string, fallback = 'arquivo'): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return cleaned || fallback;
}

/**
 * As células de CSV são cercadas por aspas; o neutralizador evita que o
 * software de planilha avalie o conteúdo mesmo entre aspas.
 */
export function escapeCsvCell(value: string | number): string {
  const text =
    typeof value === 'number'
      ? String(value)
      : neutralizeSpreadsheetFormula(value.replace(/\r?\n/g, ' '));
  return `"${text.replace(/"/g, '""')}"`;
}
