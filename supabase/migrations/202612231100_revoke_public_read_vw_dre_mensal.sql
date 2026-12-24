-- A view da DRE roda com os privilégios do dono (ignora RLS): anon/authenticated não podem lê-la.
-- O app lê somente pelo servidor (service_role). Não altera dados nem a definição da view.
BEGIN;
REVOKE ALL ON public.vw_dre_mensal FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vw_dre_mensal TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
