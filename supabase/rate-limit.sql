-- =====================================================================
-- Limite de envios compartilhado (login, orçamento e upload)
-- Execute UMA vez no Supabase: Dashboard › SQL Editor › New query › Run
--
-- Por quê: o limitador em memória vale só para um servidor da Vercel.
-- Como a Vercel usa vários servidores ao mesmo tempo, um robô conseguia
-- passar do limite. Esta tabela guarda a contagem num lugar só.
-- Os IPs são gravados como hash (não dá para saber o IP original).
-- =====================================================================

create table if not exists public.rate_limits (
  key text primary key,
  count int not null default 0,
  reset_at timestamptz not null
);

alter table public.rate_limits enable row level security;
-- Sem políticas: só o servidor do site (chave service_role) acessa.

-- Registra uma tentativa e diz se ainda está dentro do limite (operação atômica).
create or replace function public.rate_limit_hit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
as $$
declare
  v_count int;
begin
  insert into public.rate_limits as r (key, count, reset_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update
    set count    = case when r.reset_at < now() then 1 else r.count + 1 end,
        reset_at = case when r.reset_at < now() then now() + make_interval(secs => p_window_seconds) else r.reset_at end
  returning count into v_count;

  -- limpeza ocasional de contadores antigos
  if random() < 0.01 then
    delete from public.rate_limits where reset_at < now() - interval '1 day';
  end if;

  return v_count <= p_limit;
end;
$$;

-- A chave pública (anon) e usuários logados não podem chamar a função.
revoke all on function public.rate_limit_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, int, int) to service_role;
