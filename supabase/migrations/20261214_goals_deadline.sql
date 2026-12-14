-- ============================================================
-- Mo Lucro — cria a coluna goals.deadline no banco em uso.
--
-- Contexto: supabase/schema.sql declara a coluna, mas ela não existe no
-- projeto Supabase em produção (a API responde 42703 "column goals.deadline
-- does not exist"). O app passou a exigir o prazo da meta (RNE-007), então
-- sem esta coluna a criação de metas falha.
--
-- Como aplicar: Supabase Dashboard > SQL Editor > colar e executar.
-- O script é idempotente (pode ser executado mais de uma vez).
--
-- A coluna fica opcional no banco porque metas antigas não têm prazo.
-- A regra "prazo futuro" é validada pelo aplicativo no cadastro: um CHECK
-- com now() barraria também a atualização do progresso de metas vencidas.
-- ============================================================

alter table public.goals
  add column if not exists deadline timestamptz;

-- Faz o PostgREST enxergar a coluna nova sem esperar o recarregamento.
notify pgrst, 'reload schema';
