import test from 'node:test';
import assert from 'node:assert/strict';
import { SYNC_TARGETS } from '../lib/import/sync.ts';
import {
  inspectSyncFolder,
  type DirectoryHandleLike,
  type FileHandleLike,
} from '../lib/sync/fs.ts';

const NATAL_FOLDER = '1 - CEIA NATAL';
const REVEILLON_FOLDER = '2 - CEIA REVEILLON';

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function fakeFile(name: string): FileHandleLike {
  return {
    kind: 'file',
    name,
    getFile: async () => new File([], name),
  };
}

function fakeDirectory(
  name: string,
  entries: Record<string, FileHandleLike | DirectoryHandleLike>,
): DirectoryHandleLike {
  const lookup = (requested: string, kind: 'file' | 'directory') => {
    const entry = entries[requested];
    if (!entry || entry.kind !== kind) {
      throw namedError('NotFoundError', `Entrada "${requested}" não encontrada.`);
    }
    return entry;
  };

  return {
    kind: 'directory',
    name,
    getFileHandle: async (requested) => lookup(requested, 'file') as FileHandleLike,
    getDirectoryHandle: async (requested) =>
      lookup(requested, 'directory') as DirectoryHandleLike,
    values: async function* () {
      yield* Object.values(entries);
    },
  };
}

function deniedDirectory(name: string): DirectoryHandleLike {
  const denied = () => {
    throw namedError('NotAllowedError', 'Permissão de leitura não concedida.');
  };
  return {
    kind: 'directory',
    name,
    getFileHandle: async () => denied(),
    getDirectoryHandle: async () => denied(),
    values: async function* () {
      denied();
    },
  };
}

/** Estrutura padrão: 00 - CEIAS_2026/2026/<evento>/<arquivo>.xlsx */
function ceiasFolder(options: { withReveillonFile?: boolean } = {}) {
  const natal = fakeDirectory(NATAL_FOLDER, {
    'RESERVAS NATAL 2026.xlsx': fakeFile('RESERVAS NATAL 2026.xlsx'),
  });
  const reveillonEntries: Record<string, FileHandleLike> = {};
  if (options.withReveillonFile !== false) {
    reveillonEntries['RESERVAS REVEILLON 2026.xlsx'] = fakeFile('RESERVAS REVEILLON 2026.xlsx');
  }
  const reveillon = fakeDirectory(REVEILLON_FOLDER, reveillonEntries);
  const year = fakeDirectory('2026', { [NATAL_FOLDER]: natal, [REVEILLON_FOLDER]: reveillon });
  return fakeDirectory('00 - CEIAS_2026', { '2026': year });
}

test('encontra as duas planilhas com nomes exatos', async () => {
  const root = ceiasFolder();
  const inspection = await inspectSyncFolder(root, SYNC_TARGETS);

  assert.deepEqual(inspection.problems, []);
  assert.equal(inspection.root, root);
  assert.deepEqual(
    inspection.files.map((entry) => entry.target.key),
    ['natal', 'reveillon'],
  );
  assert.equal(inspection.files[0].handle.name, 'RESERVAS NATAL 2026.xlsx');
  assert.equal(inspection.files[1].handle.name, 'RESERVAS REVEILLON 2026.xlsx');
});

test('encontra as planilhas com acentos e maiúsculas diferentes', async () => {
  const natal = fakeDirectory('1 - Ceia Natal', {
    'reservas natal 2026.XLSX': fakeFile('reservas natal 2026.XLSX'),
  });
  const reveillon = fakeDirectory('2 - ceia reveillon', {
    'Reservas Reveillon 2026.xlsx': fakeFile('Reservas Reveillon 2026.xlsx'),
  });
  const root = fakeDirectory('00 - CEIAS_2026', {
    '2026': fakeDirectory('2026', {
      '1 - ceia natal': natal,
      '2 - Ceia Réveillon': reveillon,
    }),
  });

  const inspection = await inspectSyncFolder(root, SYNC_TARGETS);

  assert.deepEqual(inspection.problems, []);
  assert.deepEqual(
    inspection.files.map((entry) => entry.handle.name),
    ['reservas natal 2026.XLSX', 'Reservas Reveillon 2026.xlsx'],
  );
});

test('aceita a pasta pai que contém 00 - CEIAS_2026', async () => {
  const ceias = ceiasFolder();
  const parent = fakeDirectory('Biblioteca da equipe', {
    '00 - CEIAS_2026': ceias,
    'Documentos': fakeDirectory('Documentos', {}),
  });

  const inspection = await inspectSyncFolder(parent, SYNC_TARGETS);

  assert.deepEqual(inspection.problems, []);
  assert.equal(inspection.root, ceias, 'devolve a pasta efetivamente usada');
  assert.equal(inspection.files.length, 2);
});

test('reporta a planilha ausente sem invalidar a outra', async () => {
  const root = ceiasFolder({ withReveillonFile: false });
  const inspection = await inspectSyncFolder(root, SYNC_TARGETS);

  assert.equal(inspection.root, root);
  assert.deepEqual(
    inspection.files.map((entry) => entry.target.key),
    ['natal'],
  );
  assert.deepEqual(inspection.problems, [
    `Planilha não encontrada: 2026/${REVEILLON_FOLDER}/RESERVAS REVEILLON 2026.xlsx`,
  ]);
});

test('propaga erro de permissão em vez de tratar como pasta ausente', async () => {
  const denied = deniedDirectory('00 - CEIAS_2026');

  await assert.rejects(
    () => inspectSyncFolder(denied, SYNC_TARGETS),
    (error: Error) => error.name === 'NotAllowedError',
  );

  // Falha profunda (uma pasta de evento sem permissão) também propaga.
  const deniedEvent = deniedDirectory(REVEILLON_FOLDER);
  const root = fakeDirectory('00 - CEIAS_2026', {
    '2026': fakeDirectory('2026', {
      [NATAL_FOLDER]: fakeDirectory(NATAL_FOLDER, {}),
      [REVEILLON_FOLDER]: deniedEvent,
    }),
  });

  await assert.rejects(
    () => inspectSyncFolder(root, SYNC_TARGETS),
    (error: Error) => error.name === 'NotAllowedError',
  );
});
