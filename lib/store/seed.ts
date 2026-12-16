import type {
  AuditLogRecord,
  DataSnapshot,
  EmployeeRecord,
  EventMetricSnapshotRecord,
  EventRecord,
  EventTypeRecord,
  ImportBatchRecord,
  InfoBlockRecord,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
  ReservationView,
} from '../domain/types.ts';
import { buildReservationView, sortReservationsNewestFirst } from '../domain/pricing.ts';
import type { EventTableRecord, TableAssignmentRecord } from '../domain/tables.ts';

export const STORE_SCHEMA_VERSION = 2;

export type StoreData = {
  version: number;
  events: EventRecord[];
  eventTypes: EventTypeRecord[];
  legacyFinancials: LegacyFinancialRecord[];
  metricSnapshots: EventMetricSnapshotRecord[];
  employees: EmployeeRecord[];
  reservations: ReservationRecord[];
  payments: PaymentRecord[];
  guests: import('../domain/types').GuestRecord[];
  infoBlocks: InfoBlockRecord[];
  auditLogs: AuditLogRecord[];
  importBatches: ImportBatchRecord[];
  /** Módulo dedicado de Mesas (não entra em GET /api/state). */
  eventTables?: EventTableRecord[];
  tableAssignments?: TableAssignmentRecord[];
};

const EVENT_TYPES: EventTypeRecord[] = [
  {
    id: '55555555-5555-4555-8555-000000000001',
    slug: 'natal',
    name: 'Natal',
    description: 'Ceia de Natal do Radisson Hotel Curitiba.',
    active: true,
    createdAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '55555555-5555-4555-8555-000000000002',
    slug: 'reveillon',
    name: 'Réveillon',
    description: 'Ceia de Réveillon do Radisson Hotel Curitiba.',
    active: true,
    createdAt: '2026-11-01T12:00:00.000Z',
  },
];

const EVENTS: EventRecord[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'natal-2026',
    name: 'Natal',
    eventDate: '2026-12-24',
    adultPriceCents: 89650,
    childPriceCents: 44825,
    createdAt: '2026-11-01T12:00:00.000Z',
    eventTypeId: EVENT_TYPES[0].id,
    editionYear: 2026,
    status: 'open',
    isCurrentPeriod: true,
    description: null,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'reveillon-2026',
    name: 'Réveillon',
    eventDate: '2026-12-31',
    adultPriceCents: 108900,
    childPriceCents: 54450,
    createdAt: '2026-11-01T12:00:00.000Z',
    eventTypeId: EVENT_TYPES[1].id,
    editionYear: 2026,
    status: 'open',
    isCurrentPeriod: true,
    description: null,
  },
  // Edições históricas: existem para comparar em /analise e receber a
  // importação das planilhas. Sem reservas até a importação; data pendente
  // de confirmação, então `eventDate` fica vazio (não inventar data).
  {
    id: '66666666-6666-4666-8666-000000000001',
    slug: 'natal-2025',
    name: 'Natal',
    eventDate: '',
    adultPriceCents: 89650,
    childPriceCents: 44825,
    createdAt: '2026-11-01T12:00:00.000Z',
    eventTypeId: EVENT_TYPES[0].id,
    editionYear: 2025,
    status: 'archived',
    isCurrentPeriod: false,
    description:
      'Edição histórica importada de RESERVAS NATAL 2025-RHC-RECEPCAO10.xlsx. Data a confirmar pela gestão.',
  },
  {
    id: '66666666-6666-4666-8666-000000000002',
    slug: 'reveillon-2025',
    name: 'Réveillon',
    eventDate: '',
    adultPriceCents: 108900,
    childPriceCents: 54450,
    createdAt: '2026-11-01T12:00:00.000Z',
    eventTypeId: EVENT_TYPES[1].id,
    editionYear: 2025,
    status: 'archived',
    isCurrentPeriod: false,
    description:
      'Edição histórica importada de RESERVAS REVEILLON 2025.xlsx. Data a confirmar pela gestão.',
  },
];

const EMPLOYEE_NAMES = [
  'Amanda',
  'Bruna',
  'Caio',
  'Gabriel',
  'Guilherme',
  'Leandro',
  'José Maria',
];

function employeeId(index: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, '0')}`;
}

const EMPLOYEES: EmployeeRecord[] = EMPLOYEE_NAMES.map((name, index) => ({
  id: employeeId(index),
  name,
  active: true,
  createdAt: '2026-11-01T12:00:00.000Z',
}));

function findEmployee(name: string): string {
  return EMPLOYEES.find((employee) => employee.name === name)?.id ?? EMPLOYEES[0].id;
}

type SeedReservation = {
  id: string;
  name: string;
  phone: string;
  booking: string;
  eventId: string;
  free: number;
  child: number;
  adults: number;
  totalCents: number;
  paidCents: number;
  employee: string;
  stay: boolean;
  notes: string;
  createdAt: string;
  waitlist?: boolean;
};

const SEED_RESERVATIONS: SeedReservation[] = [
  {
    id: 'N-001',
    name: 'Maria Vanessa de Souza',
    phone: '(43) 8416-6734',
    booking: '1091357196',
    eventId: EVENTS[0].id,
    free: 0,
    child: 1,
    adults: 2,
    totalCents: 234312,
    paidCents: 117156,
    employee: 'Leandro',
    stay: true,
    notes: 'Reserva importada da planilha. Valor histórico preservado.',
    createdAt: '2026-11-18T12:00:00.000Z',
  },
  {
    id: 'N-002',
    name: 'Fabio M. Malagó',
    phone: '(11) 99652-0000',
    booking: '1090704852',
    eventId: EVENTS[0].id,
    free: 0,
    child: 1,
    adults: 2,
    totalCents: 234312,
    paidCents: 117156,
    employee: 'Leandro',
    stay: true,
    notes: 'Reserva importada da planilha. Valor histórico preservado.',
    createdAt: '2026-11-19T12:00:00.000Z',
  },
  {
    id: 'N-003',
    name: 'Ana Paula Braga',
    phone: '(13) 99658-3286',
    booking: '',
    eventId: EVENTS[0].id,
    free: 1,
    child: 0,
    adults: 2,
    totalCents: 179300,
    paidCents: 179300,
    employee: 'Bruna',
    stay: false,
    notes: 'Lançado na avulsa. Valor total original preservado para conferência.',
    createdAt: '2026-11-20T12:00:00.000Z',
  },
  {
    id: 'R-001',
    name: 'Reinaldo Bento Lima',
    phone: '(11) 99634-5365',
    booking: '1091004463',
    eventId: EVENTS[1].id,
    free: 0,
    child: 0,
    adults: 2,
    totalCents: 217800,
    paidCents: 108900,
    employee: 'Leandro',
    stay: true,
    notes: 'Reserva importada da planilha.',
    createdAt: '2026-11-21T12:00:00.000Z',
  },
  {
    id: 'R-002',
    name: 'Sarah Sztulman',
    phone: '(11) 99288-0891',
    booking: '1090801165',
    eventId: EVENTS[1].id,
    free: 0,
    child: 0,
    adults: 1,
    totalCents: 108900,
    paidCents: 108900,
    employee: 'Bruna',
    stay: true,
    notes: 'Pagamento lançado na reserva.',
    createdAt: '2026-11-22T12:00:00.000Z',
  },
  {
    id: 'R-003',
    name: 'David Pelissari',
    phone: '',
    booking: '',
    eventId: EVENTS[1].id,
    free: 0,
    child: 0,
    adults: 2,
    totalCents: 217800,
    paidCents: 217800,
    employee: 'Caio',
    stay: false,
    notes: 'Pagamento lançado em avulsa da ceia. Telefone não informado na planilha.',
    createdAt: '2026-11-23T12:00:00.000Z',
  },
];

function seedPayments(): PaymentRecord[] {
  return SEED_RESERVATIONS.filter((reservation) => reservation.paidCents > 0).map(
    (reservation) => ({
      id: `pay-${reservation.id}`,
      reservationId: reservation.id,
      amountCents: reservation.paidCents,
      method: 'outro',
      paidAt: reservation.createdAt.slice(0, 10),
      note: 'Pagamento histórico importado da planilha.',
      origin: 'imported',
      createdByEmployeeId: null,
      createdAt: reservation.createdAt,
    }),
  );
}

function seedReservations(): ReservationRecord[] {
  return SEED_RESERVATIONS.map((seed) => ({
    id: seed.id,
    eventId: seed.eventId,
    employeeId: findEmployee(seed.employee),
    guestName: seed.name,
    phone: seed.phone,
    bookingCode: seed.booking,
    stay: seed.stay,
    adults: seed.adults,
    children: seed.child,
    courtesy: seed.free,
    notes: seed.notes,
    totalCents: seed.totalCents,
    legacyDueCents: Math.max(0, seed.totalCents - seed.paidCents),
    isHistorical: true,
    source: 'import',
    sourceFile:
      seed.eventId === EVENTS[0].id
        ? 'planilha-natal-2026.xlsx'
        : 'planilha-reveillon-2026.xlsx',
    sourceSheet: seed.eventId === EVENTS[0].id ? 'Natal' : 'Réveillon',
    sourceRow: null,
    statusOverride: null,
    statusOverrideReason: null,
    waitlist: Boolean(seed.waitlist),
    canceledAt: null,
    canceledReason: null,
    dataQualityFlags: [
      'carga_inicial',
      ...(seed.phone ? [] : ['telefone_vazio']),
      ...(seed.booking ? [] : ['reserva_sem_codigo']),
    ],
    createdByEmployeeId: null,
    createdAt: seed.createdAt,
    updatedAt: seed.createdAt,
  }));
}

const INFO_BLOCKS: InfoBlockRecord[] = [
  {
    id: '33333333-3333-4333-8333-000000000001',
    title: 'Natal 2026',
    subtitle: 'Restaurante Catanzaro',
    content:
      'Natal no Restaurante Catanzaro.\nRéveillon na Ametista I e II.\n\nNatal: os hóspedes poderão escolher mesas.\nRéveillon: mesas compartilhadas — o mapa de mesa para escolha será compartilhado.',
    position: 1,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-000000000002',
    title: 'Bebidas e rolha',
    subtitle: 'O que está incluso',
    content:
      'Bebidas inclusas: soft drinks — suco, água e refrigerante. 1 taça de espumante para a entrada.\nTaxa de rolha: R$ 88,00 (10% incluso).\nOs hóspedes podem escolher qualquer vinho da carta.',
    position: 2,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-000000000003',
    title: 'Crianças e cortesias',
    subtitle: 'Faixas de idade',
    content:
      'Crianças de 0 a 6 anos: cortesia.\nCrianças de 7 a 12 anos: meia entrada (50% do valor adulto).\n13 anos ou mais: entrada inteira, cadastrar como adulto.\n\nRecreação infantil com monitor: sim.',
    position: 3,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-000000000004',
    title: 'Hospedagem',
    subtitle: 'Desconto de 15%',
    content:
      'O desconto de 15% é aplicado somente sobre a diária do pacote com hospedagem. Não se aplica ao valor da ceia.\n\nEstacionamento: incluso, mediante carimbo do restaurante.',
    position: 4,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-000000000005',
    title: 'Presentes e Papai Noel',
    subtitle: 'Entrega de presentes',
    content:
      'Presentes do Papai Noel: deixar na recepção, identificados com nome e sobrenome da criança.\nO Papai Noel estará no hotel entre 20h e 21h.',
    position: 5,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-000000000006',
    title: 'Pontos a confirmar com a gestão',
    subtitle: 'Não informar ao cliente sem validação',
    content:
      '• Os preços informados incluem taxas ou há taxa adicional por pessoa?\n• O valor de criança de 7 a 12 anos é sempre exatamente 50% do adulto?\n• Como classificar linhas incompletas da planilha e textos livres de pagamento?\n• Existe alguma taxa de serviço não descrita nos materiais?\n\nEnquanto não houver confirmação, não inventar valores nem prometer condições.',
    position: 6,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
];

export function createSeedData(): StoreData {
  const reservations = seedReservations();
  return {
    version: STORE_SCHEMA_VERSION,
    events: EVENTS,
    eventTypes: EVENT_TYPES,
    legacyFinancials: [],
    metricSnapshots: [],
    employees: EMPLOYEES,
    reservations,
    payments: seedPayments(),
    guests: [],
    infoBlocks: INFO_BLOCKS,
    auditLogs: [
      {
        id: 'audit-seed',
        entityType: 'system',
        entityId: 'seed',
        action: 'seed_inicial',
        actorEmployeeId: null,
        actorUserId: null,
        actorLabel: 'Sistema',
        requestId: null,
        beforeState: null,
        afterState: { reservations: reservations.length },
        metadata: {
          observacao:
            'Carga inicial com dados de demonstração baseados nas planilhas históricas entregues ao protótipo.',
        },
        createdAt: '2026-11-01T12:00:00.000Z',
      },
    ],
    eventTables: [],
    tableAssignments: [],
    importBatches: [
      {
        id: 'batch-seed',
        fileName: 'planilhas históricas (carga inicial)',
        eventId: EVENTS[0].id,
        totalRows: reservations.length,
        importedRows: reservations.length,
        skippedRows: 0,
        reviewRows: 4,
        errors: [],
        createdByEmployeeId: null,
        createdAt: '2026-11-01T12:00:00.000Z',
      },
    ],
  };
}

export function buildSnapshot(data: StoreData): DataSnapshot {
  const eventById = new Map(data.events.map((event) => [event.id, event]));
  const employeeById = new Map(data.employees.map((employee) => [employee.id, employee]));
  const legacyByReservation = new Map(
    (data.legacyFinancials ?? []).map((record) => [record.reservationId, record]),
  );
  const views: ReservationView[] = data.reservations.map((reservation) =>
    buildReservationView(
      reservation,
      data.payments,
      eventById.get(reservation.eventId),
      reservation.employeeId ? employeeById.get(reservation.employeeId) : undefined,
      legacyByReservation.get(reservation.id),
    ),
  );
  return {
    events: data.events,
    eventTypes: data.eventTypes ?? [],
    legacyFinancials: data.legacyFinancials ?? [],
    metricSnapshots: data.metricSnapshots ?? [],
    employees: data.employees,
    reservations: sortReservationsNewestFirst(views),
    payments: data.payments,
    infoBlocks: [...data.infoBlocks].sort((a, b) => a.position - b.position),
    auditLogs: [...data.auditLogs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 200),
    importBatches: [...data.importBatches].sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : -1,
    ),
    serverTime: new Date().toISOString(),
  };
}
