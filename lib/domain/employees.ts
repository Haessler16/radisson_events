/**
 * Variações de nome encontradas nas planilhas históricas.
 * A chave é o texto normalizado (sem acento, minúsculo, espaços colapsados).
 * Nenhuma atribuição é inventada: nomes fora deste mapa precisam de revisão.
 */
export const EMPLOYEE_ALIASES: Record<string, string> = {
  amanda: 'amanda',
  bruna: 'bruna',
  caio: 'caio',
  gabriel: 'gabriel',
  'gabriel rsva': 'gabriel',
  'gabriel rsvas': 'gabriel',
  guilherme: 'guilherme',
  leandro: 'leandro',
  'jose maria': 'jose maria',
};

export function normalizeEmployeeKey(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return EMPLOYEE_ALIASES[base] ?? base;
}

export function findEmployeeByImportName<T extends { name: string }>(
  rawName: string,
  employees: T[],
): T | undefined {
  const key = normalizeEmployeeKey(rawName);
  if (!key) return undefined;
  return employees.find((employee) => normalizeEmployeeKey(employee.name) === key);
}
