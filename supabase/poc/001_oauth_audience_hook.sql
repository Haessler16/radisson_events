-- ============================================================================
-- PoC Ficha 07 — Custom Access Token Hook con audiencia por cliente permitido
--
-- NO es una migración de producción. Vive en `supabase/poc/` para pruebas
-- locales exclusivas. No aplicar de forma remota.
--
-- Objetivo:
--   * Emitir `aud: ["authenticated", <resourceURL>]` solo para clientes OAuth
--     pre-registrados y explícitamente autorizados en la tabla de allowlist.
--   * No confiar en el parámetro `resource` enviado por el cliente OAuth
--     (Supabase hosted aún no lo vincula al token; PR #2894 abierto).
--   * Mantener `aud: "authenticated"` para sesiones normales (sin client_id).
-- ============================================================================

begin;

create table if not exists public.poc_oauth_allowed_clients (
  client_id uuid primary key,
  resource_url text not null,
  created_at timestamptz not null default now(),
  constraint poc_oauth_allowed_clients_resource_url_check
    check (resource_url ~ '^https?://[^?#]+$')
);

alter table public.poc_oauth_allowed_clients enable row level security;
revoke all on public.poc_oauth_allowed_clients from public, anon, authenticated;

create or replace function public.poc_custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claims jsonb;
  v_client_id text;
  v_resource_url text;
begin
  claims := event->'claims';
  v_client_id := nullif(claims->>'client_id', '');

  if v_client_id is not null then
    select a.resource_url
      into v_resource_url
    from public.poc_oauth_allowed_clients a
    where a.client_id::text = v_client_id
    limit 1;

    if v_resource_url is not null then
      claims := jsonb_set(
        claims,
        '{aud}',
        jsonb_build_array('authenticated', v_resource_url),
        true
      );
    end if;
  else
    -- Restaura o formato original do token de sessão (string), evitando que
    -- o hook altere a audiência de sessões normais para array.
    claims := jsonb_set(claims, '{aud}', to_jsonb('authenticated'::text), true);
  end if;

  return jsonb_build_object('claims', claims);
end;
$$;

revoke all on function public.poc_custom_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function public.poc_custom_access_token_hook(jsonb) to supabase_auth_admin;

commit;
