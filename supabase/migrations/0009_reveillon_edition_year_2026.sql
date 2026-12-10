-- ============================================================================
-- Radisson Eventos — 0009 Réveillon 2026
--
-- Aplicar DEPOIS de 0001–0008, primeiro em staging.
--
-- A ceia de Réveillon acontece em 31/12/2026 e as reservas são da temporada
-- 2026. A edição passa a ser "Réveillon 2026" (antes "Réveillon 2027"), para
-- ficar consistente com Natal 2026.
--
-- Idempotente: pode rodar mais de uma vez.
--   * instalação nova (0001 já cria reveillon-2026): não altera nada;
--   * base antiga (reveillon-2027): renomeia pelo slug, mantendo o id.
--
-- Não altera id, preço, status, período atual, reservas nem `source_file`
-- (o nome do arquivo de origem faz parte da identidade da importação).
-- ============================================================================

begin;

do $$
declare
  has_legacy boolean := exists (select 1 from public.events where slug = 'reveillon-2027');
  has_new boolean := exists (select 1 from public.events where slug = 'reveillon-2026');
begin
  if has_legacy and has_new then
    -- Duas edições de Réveillon 2026 existiriam. Não escolher sozinho qual
    -- fica: avisar para revisão manual (a unique de slug impede o rename).
    raise notice '0009: reveillon-2026 já existe; reveillon-2027 foi preservada. Revise manualmente.';
  elsif has_legacy then
    update public.events
    set slug = 'reveillon-2026',
        edition_year = 2026
    where slug = 'reveillon-2027';
  end if;

  -- Garante o ano comercial da edição, mesmo que o slug já esteja correto.
  update public.events
  set edition_year = 2026
  where slug = 'reveillon-2026'
    and edition_year is distinct from 2026;

  -- A ceia é em 31/12/2026. Corrige data vazia ou herdada de 2027; não mexe em
  -- outra data de 2026 que a gestão tenha confirmado.
  update public.events
  set event_date = date '2026-12-31'
  where slug = 'reveillon-2026'
    and (event_date is null or event_date >= date '2027-01-01');
end;
$$;

commit;
