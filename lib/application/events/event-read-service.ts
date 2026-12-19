import { assertCanRead, type Principal } from './authorization.ts';
import { normalizePageSize, type CursorPage } from './cursor.ts';
import type { EventEditionDetail, EventEditionSummary, EventTypeSummary } from './dto.ts';
import { EventReadError } from './errors.ts';
import type { EventReadRepository } from './ports.ts';
import {
  toEventEditionDetail,
  toEventEditionSummary,
  toEventTypeSummary,
} from './redaction.ts';
import {
  getEventEditionInputSchema,
  listEventEditionsInputSchema,
  listEventTypesInputSchema,
  parseInput,
} from './schemas.ts';

export class EventReadService {
  private readonly repository: EventReadRepository;
  private readonly principal: Principal;

  constructor(repository: EventReadRepository, principal: Principal) {
    this.repository = repository;
    this.principal = assertCanRead(principal, 'events.view');
  }

  async listEventTypes(input: unknown = {}): Promise<CursorPage<EventTypeSummary>> {
    assertCanRead(this.principal, 'events.view');
    const parsed = parseInput(listEventTypesInputSchema, input);
    const page = await this.repository.listEventTypes({
      limit: normalizePageSize(parsed.limit),
      cursor: parsed.cursor ?? null,
    });
    return { items: page.items.map(toEventTypeSummary), nextCursor: page.nextCursor };
  }

  async listEventEditions(input: unknown = {}): Promise<CursorPage<EventEditionSummary>> {
    assertCanRead(this.principal, 'events.view');
    const parsed = parseInput(listEventEditionsInputSchema, input);
    const page = await this.repository.listEventEditions({
      limit: normalizePageSize(parsed.limit),
      cursor: parsed.cursor ?? null,
      eventTypeId: parsed.eventTypeId,
      status: parsed.status,
      year: parsed.year,
    });
    return { items: page.items.map(toEventEditionSummary), nextCursor: page.nextCursor };
  }

  async getEventEdition(input: unknown): Promise<EventEditionDetail> {
    assertCanRead(this.principal, 'events.view');
    const parsed = parseInput(getEventEditionInputSchema, input);
    const event = await this.repository.getEventEdition(parsed.eventId);
    if (!event) throw new EventReadError('NOT_FOUND');
    return toEventEditionDetail(event);
  }
}
