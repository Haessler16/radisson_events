-- ============================================================================
-- Radisson Eventos — 0011 Proteção de reservas históricas no banco
--
-- Aplicar DEPOIS de 0001–0010, primeiro em staging.
--
-- A interface e o store já bloqueiam alterações operacionais em reservas
-- históricas, mas uma chamada direta ao Supabase com o token do usuário
-- (`authenticated`) poderia editar a linha. Esta migration fecha esse caminho
-- na camada de banco, via RLS:
--   * UPDATE de reserva histórica (ou de edição encerrada/arquivada) é negado;
--   * INSERT/DELETE de pagamento em reserva histórica é negado;
--   * INSERT/UPDATE/DELETE de hóspedes de reserva histórica é negado.
--
-- O fluxo de importação histórica continua funcionando porque a função
-- `import_reservations_batch` é SECURITY DEFINER (roda como dona das tabelas e
-- ignora RLS). Admin/service_role também ignoram RLS. Assim, correções
-- administrativas exigem um caminho explícito e auditado, não um UPDATE direto.
--
-- Não remove dados e não altera valores existentes.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Reservas: atualização somente fora do histórico e de edições fechadas
-- ---------------------------------------------------------------------------
drop policy if exists reservations_update_authenticated on public.reservations;
create policy reservations_update_authenticated
  on public.reservations for update to authenticated
  using (
    not is_historical
    and exists (
      select 1 from public.events e
      where e.id = reservations.event_id
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  )
  with check (
    not is_historical
    and exists (
      select 1 from public.events e
      where e.id = reservations.event_id
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

-- ---------------------------------------------------------------------------
-- Pagamentos: nada operacional em reserva histórica
-- ---------------------------------------------------------------------------
drop policy if exists payments_insert_authenticated on public.payments;
create policy payments_insert_authenticated
  on public.payments for insert to authenticated
  with check (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and r.canceled_at is null
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
    and (
      created_by_employee_id is null
      or exists (select 1 from public.employees emp where emp.id = created_by_employee_id)
    )
  );

drop policy if exists payments_delete_authenticated on public.payments;
create policy payments_delete_authenticated
  on public.payments for delete to authenticated
  using (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

-- ---------------------------------------------------------------------------
-- Hóspedes: pertencem à reserva e seguem a mesma regra
-- ---------------------------------------------------------------------------
drop policy if exists reservation_guests_insert_authenticated on public.reservation_guests;
create policy reservation_guests_insert_authenticated
  on public.reservation_guests for insert to authenticated
  with check (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

drop policy if exists reservation_guests_update_authenticated on public.reservation_guests;
create policy reservation_guests_update_authenticated
  on public.reservation_guests for update to authenticated
  using (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  )
  with check (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

drop policy if exists reservation_guests_delete_authenticated on public.reservation_guests;
create policy reservation_guests_delete_authenticated
  on public.reservation_guests for delete to authenticated
  using (
    exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

commit;
