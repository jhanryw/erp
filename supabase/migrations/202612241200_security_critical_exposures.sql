-- =============================================================================
-- Exposições críticas confirmadas em produção (24/12/2026):
--   * companies, customer_addresses, sale_shipping sem RLS, abertas a anon;
--   * funções SECURITY DEFINER que gravam, executáveis por anon/authenticated;
--   * stock e stock_lots com policy "qualquer login, qualquer empresa".
--
-- O ERP acessa tudo isso com service_role (servidor). Em stock e stock_lots o
-- usuário logado mantém só a leitura da própria empresa. Não altera dados.
--
-- O estado anterior de grants/policies/RLS é guardado em
-- security_rollback.m202612241200 (ver supabase/checks/…_rollback.sql).
-- Pode ser reaplicada.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS security_rollback;
REVOKE ALL ON SCHEMA security_rollback FROM PUBLIC;
CREATE TABLE IF NOT EXISTS security_rollback.m202612241200 (id bigserial PRIMARY KEY, undo text NOT NULL);
REVOKE ALL ON security_rollback.m202612241200 FROM PUBLIC;

CREATE TEMP TABLE sec_fn ON COMMIT DROP AS
SELECT p.oid, p.oid::regprocedure::text AS sig, p.proacl, p.proowner
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
  'rpc_find_or_create_crm_person_by_identity','rpc_pagar_repasse_motoboy','release_stale_pedido_locks',
  'rpc_claim_outbox_events','rpc_claim_event_deliveries','rpc_update_products_by_sku_batch',
  'rpc_stock_transfer_bulk','rpc_set_primary_media','rpc_stock_entry','rpc_apply_crm_message_status',
  'rpc_stock_initialize','rpc_transfer_stock','rpc_decrease_online_sale_stock',
  -- também gravam estoque, só são chamadas pelo servidor
  'rpc_stock_adjust','rpc_cancel_sale','rpc_return_sale','rpc_process_exchange');

CREATE TEMP TABLE sec_tb ON COMMIT DROP AS
SELECT c.oid, c.relname, c.relrowsecurity, c.relacl, c.relowner
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
  AND c.relname IN ('companies','customer_addresses','sale_shipping','stock','stock_lots');

-- ─── Retrato do estado anterior (só na primeira aplicação) ──────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM security_rollback.m202612241200) THEN RETURN; END IF;

  INSERT INTO security_rollback.m202612241200 (undo)
  SELECT format('DROP POLICY IF EXISTS %I ON public.%I', n.pol, n.tb)
  FROM (VALUES ('stock_select_company','stock'), ('stock_lots_select_company','stock_lots')) n(pol, tb)
  WHERE NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = n.tb AND p.policyname = n.pol)
    AND to_regclass('public.' || n.tb) IS NOT NULL;

  INSERT INTO security_rollback.m202612241200 (undo)
  SELECT format('CREATE POLICY %I ON public.%I AS %s FOR %s TO %s%s%s', policyname, tablename, permissive, cmd,
                (SELECT string_agg(CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END, ', ') FROM unnest(roles) r),
                CASE WHEN qual IS NOT NULL THEN ' USING (' || qual || ')' ELSE '' END,
                CASE WHEN with_check IS NOT NULL THEN ' WITH CHECK (' || with_check || ')' ELSE '' END)
  FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('stock','stock_lots');

  INSERT INTO security_rollback.m202612241200 (undo)
  SELECT format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', relname) FROM sec_tb WHERE NOT relrowsecurity;

  INSERT INTO security_rollback.m202612241200 (undo)
  SELECT format('GRANT %s ON public.%I TO %s', a.privilege_type, t.relname,
                CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END)
  FROM sec_tb t, aclexplode(COALESCE(t.relacl, acldefault('r', t.relowner))) a
  WHERE a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated');

  INSERT INTO security_rollback.m202612241200 (undo)
  SELECT format('GRANT EXECUTE ON FUNCTION %s TO %s', f.sig,
                CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END)
  FROM sec_fn f, aclexplode(COALESCE(f.proacl, acldefault('f', f.proowner))) a
  WHERE a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated');
END $$;

-- ─── Funções: só o servidor ─────────────────────────────────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT sig FROM sec_fn LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;

-- ─── Dados de empresa, cliente e entrega: só o servidor ─────────────────────
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT relname FROM sec_tb LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t.relname);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t.relname);
  END LOOP;
END $$;

-- ─── Estoque: leitura só da própria empresa; escrita só pelo servidor ───────
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('stock','stock_lots') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;

  IF to_regclass('public.stock') IS NOT NULL THEN
    GRANT SELECT ON public.stock TO authenticated;
    CREATE POLICY stock_select_company ON public.stock FOR SELECT TO authenticated
      USING (company_id = public.current_company_id());
  END IF;
  IF to_regclass('public.stock_lots') IS NOT NULL THEN
    GRANT SELECT ON public.stock_lots TO authenticated;
    CREATE POLICY stock_lots_select_company ON public.stock_lots FOR SELECT TO authenticated
      USING (EXISTS (SELECT 1 FROM public.product_variations pv JOIN public.products pr ON pr.id = pv.product_id
                     WHERE pv.id = stock_lots.product_variation_id AND pr.company_id = public.current_company_id()));
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
