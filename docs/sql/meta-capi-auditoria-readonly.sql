-- =============================================================================
-- Auditoria quantitativa — Meta Conversions API (Fase 1)
-- SOMENTE LEITURA. Uma única consulta, devolve um JSON só com contagens e somas
-- (nenhum nome, telefone, e-mail ou CPF). Rodar no SQL Editor de produção e
-- colar o resultado inteiro.
--
-- Colunas/tabelas opcionais são lidas via to_jsonb(...) para não quebrar caso
-- alguma migration ainda não esteja aplicada.
-- =============================================================================
BEGIN;
SET TRANSACTION READ ONLY;

WITH hoje AS (
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS d
),
cli AS (
  SELECT
    c.id,
    to_jsonb(c) AS j,
    (COALESCE((to_jsonb(c)->>'is_anonymous')::boolean, false)
      OR COALESCE(c.cpf, '') = '11111111111'
      OR c.name ILIKE '%avulso%') AS anonimo,
    regexp_replace(COALESCE(c.phone, ''), '\D', '', 'g') AS dig
  FROM customers c
),
cli2 AS (
  -- espelha src/lib/utils/phone.ts (normalizePhoneBR)
  SELECT cli.*,
    CASE WHEN length(dig) IN (12, 13) AND dig LIKE '55%' THEN substr(dig, 3)
         WHEN length(dig) IN (10, 11) THEN dig END AS nac
  FROM cli
),
cli3 AS (
  SELECT id, anonimo,
    CASE
      WHEN dig = '' THEN 'vazio'
      WHEN length(dig) IN (8, 9) THEN 'sem_ddd'
      WHEN nac IS NULL THEN 'tamanho_invalido'
      WHEN nac !~ '^[1-9][0-9]' THEN 'ddd_invalido'
      WHEN length(nac) = 11 AND substr(nac, 3, 1) <> '9' THEN 'ambiguo'
      WHEN nac ~ '^[1-9][0-9]([0-9])\1{7,}$' THEN 'repetido_falso'
      ELSE 'valido'
    END AS tel_status,
    (length(dig) IN (10, 11)) AS tel_sem_ddi,
    CASE WHEN nac IS NOT NULL THEN '55' || nac END AS tel_e164,
    COALESCE(j->>'email', '') ~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' AS email_ok,
    btrim(COALESCE(j->>'name', '')) ~ '\s' AS tem_sobrenome,
    btrim(COALESCE(j->>'name', '')) <> '' AS tem_nome,
    btrim(COALESCE(j->>'city', '')) <> '' AS tem_cidade,
    btrim(COALESCE(j->>'state', '')) <> '' AS tem_uf
  FROM cli2
),
cep AS (
  SELECT DISTINCT (to_jsonb(a)->>'customer_id')::bigint AS customer_id
  FROM customer_addresses a
  WHERE regexp_replace(COALESCE(to_jsonb(a)->>'cep', ''), '\D', '', 'g') ~ '^\d{8}$'
),
ent AS (
  SELECT (to_jsonb(sh)->>'order_id') AS sale_id, -- shipments liga à venda por order_id
         bool_or(to_jsonb(sh)->>'delivery_mode' = 'delivery') AS entrega
  FROM shipments sh
  WHERE to_jsonb(sh)->>'order_id' IS NOT NULL
  GROUP BY 1
),
nuv AS (
  SELECT DISTINCT (to_jsonb(p)->>'sale_id') AS sale_id
  FROM pedidos p
  WHERE to_jsonb(p)->>'sale_id' IS NOT NULL
),
base AS (
  SELECT
    s.id,
    s.sale_date,
    s.created_at,
    s.total,
    s.status::text AS status,
    s.payment_method::text AS pagamento,
    COALESCE(to_jsonb(s)->>'sales_channel', '(sem canal)') AS canal,
    COALESCE(to_jsonb(s)->>'sale_origin', '(sem origem)') AS origem,
    COALESCE(to_jsonb(s)->>'sale_type', 'retail') AS tipo,
    COALESCE(to_jsonb(s)->>'notes', '') AS notas,
    CASE WHEN e.entrega THEN 'entrega' WHEN e.sale_id IS NOT NULL THEN 'retirada' ELSE '(sem registro)' END AS modo,
    n.sale_id IS NOT NULL AS tem_pedido_nuvemshop,
    c.anonimo,
    c.tel_status,
    c.tel_e164,
    COALESCE(c.tel_status = 'valido' AND NOT c.anonimo, false) AS tel_ok,
    COALESCE(c.email_ok AND NOT c.anonimo, false) AS email_ok,
    c.id AS customer_id,
    s.company_id
  FROM sales s
  LEFT JOIN cli3 c ON c.id = s.customer_id
  LEFT JOIN ent e ON e.sale_id = s.id::text
  LEFT JOIN nuv n ON n.sale_id = s.id::text
),
cls AS (
  SELECT base.*,
    CASE
      WHEN status = 'cancelled' THEN '1_cancelada'
      WHEN status = 'returned' THEN '2_devolvida'
      WHEN status NOT IN ('paid', 'shipped', 'delivered') OR pagamento = 'invoice' THEN '3_nao_paga'
      WHEN canal IN ('mercadolivre', 'shopee') THEN '4_marketplace'
      WHEN canal = 'nuvemshop' OR tem_pedido_nuvemshop OR notas ILIKE 'Pedido Nuvemshop%' THEN '5_nuvemshop'
      WHEN canal = 'wholesale_site' THEN '6_site_atacado_a_decidir'
      WHEN origem = 'website' THEN '7_origem_site_ambigua'
      WHEN notas LIKE 'Troca — Venda #%' THEN '8_venda_de_troca'
      WHEN total <= 0 THEN '9_valor_zero'
      ELSE 'A_venda_direta'
    END AS classe,
    (tel_ok OR email_ok) AS identificavel
  FROM base
),
janelas AS (
  SELECT * FROM (VALUES
    ('a_007d', 7), ('b_030d', 30), ('c_060d', 60), ('d_062d_limite_meta_loja', 62),
    ('e_090d', 90), ('f_180d', 180), ('g_365d', 365), ('h_tudo', 100000)
  ) v(janela, dias)
),
por_janela AS (
  SELECT j.janela,
    jsonb_build_object(
      'vendas', count(c.id),
      'faturamento_nao_cancelado', COALESCE(sum(c.total) FILTER (WHERE c.status NOT IN ('cancelled', 'returned')), 0),
      'venda_direta', count(*) FILTER (WHERE c.classe = 'A_venda_direta'),
      'venda_direta_valor', COALESCE(sum(c.total) FILTER (WHERE c.classe = 'A_venda_direta'), 0),
      'elegivel_identificavel', count(*) FILTER (WHERE c.classe = 'A_venda_direta' AND c.identificavel),
      'elegivel_identificavel_valor', COALESCE(sum(c.total) FILTER (WHERE c.classe = 'A_venda_direta' AND c.identificavel), 0),
      'cliente_avulso', count(*) FILTER (WHERE c.classe = 'A_venda_direta' AND COALESCE(c.anonimo, true)),
      'identificado_sem_tel_nem_email', count(*) FILTER (WHERE c.classe = 'A_venda_direta' AND NOT c.anonimo AND NOT c.identificavel),
      'com_telefone_valido', count(*) FILTER (WHERE c.classe = 'A_venda_direta' AND c.tel_ok),
      'com_email_valido', count(*) FILTER (WHERE c.classe = 'A_venda_direta' AND c.email_ok)
    ) AS dados
  FROM janelas j
  CROSS JOIN hoje h
  LEFT JOIN cls c ON c.sale_date > h.d - j.dias
  GROUP BY j.janela
)
SELECT jsonb_pretty(jsonb_build_object(
  'gerado_em', now(),
  'periodo', (SELECT jsonb_build_object('primeira', min(sale_date), 'ultima', max(sale_date), 'total_vendas', count(*),
                'faturamento_registrado', sum(total), 'empresas', count(DISTINCT company_id)) FROM cls),
  'por_status', (SELECT jsonb_object_agg(status, x) FROM (
      SELECT status, jsonb_build_object('qtd', count(*), 'valor', sum(total)) x FROM cls GROUP BY status) t),
  'por_canal', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.qtd DESC) FROM (
      SELECT canal, origem, modo, tipo, count(*) qtd, sum(total) valor FROM cls GROUP BY 1, 2, 3, 4) t),
  'por_pagamento', (SELECT jsonb_object_agg(COALESCE(pagamento, '?'), qtd) FROM (
      SELECT pagamento, count(*) qtd FROM cls GROUP BY 1) t),
  'por_classe_de_elegibilidade', (SELECT jsonb_object_agg(classe, x) FROM (
      SELECT classe, jsonb_build_object('qtd', count(*), 'valor', sum(total),
             'identificaveis', count(*) FILTER (WHERE identificavel)) x FROM cls GROUP BY classe) t),
  'por_janela', (SELECT jsonb_object_agg(janela, dados) FROM por_janela),
  'clientes', (SELECT jsonb_build_object(
      'total', count(*),
      'avulsos', count(*) FILTER (WHERE anonimo),
      'reais', count(*) FILTER (WHERE NOT anonimo),
      'com_nome', count(*) FILTER (WHERE NOT anonimo AND tem_nome),
      'com_sobrenome', count(*) FILTER (WHERE NOT anonimo AND tem_sobrenome),
      'email_valido', count(*) FILTER (WHERE NOT anonimo AND email_ok),
      'com_cidade', count(*) FILTER (WHERE NOT anonimo AND tem_cidade),
      'com_uf', count(*) FILTER (WHERE NOT anonimo AND tem_uf),
      'com_cep', count(*) FILTER (WHERE NOT anonimo AND id IN (SELECT customer_id FROM cep)),
      'telefone_sem_codigo_pais', count(*) FILTER (WHERE NOT anonimo AND tel_status = 'valido' AND tel_sem_ddi)
    ) FROM cli3),
  'telefones_por_situacao', (SELECT jsonb_object_agg(tel_status, qtd) FROM (
      SELECT tel_status, count(*) qtd FROM cli3 WHERE NOT anonimo GROUP BY 1) t),
  'telefones_duplicados', (SELECT jsonb_build_object('grupos', count(*), 'clientes_envolvidos', COALESCE(sum(q), 0))
      FROM (SELECT count(*) q FROM cli3 WHERE NOT anonimo AND tel_status = 'valido' GROUP BY tel_e164 HAVING count(*) > 1) t),
  'possiveis_vendas_duplicadas', (SELECT count(*) FROM cls a JOIN cls b
      ON b.id > a.id AND b.customer_id = a.customer_id AND b.total = a.total AND a.total > 0
     AND abs(extract(epoch FROM b.created_at - a.created_at)) < 300
     AND a.status <> 'cancelled' AND b.status <> 'cancelled'),
  'data_da_venda_difere_do_registro', (SELECT count(*) FROM cls
      WHERE sale_date <> (created_at AT TIME ZONE 'America/Sao_Paulo')::date),
  'fila_outbox', (SELECT jsonb_agg(to_jsonb(t)) FROM (
      SELECT event_type, status, count(*) qtd, min(created_at) desde, max(created_at) ate
      FROM integration_outbox GROUP BY 1, 2) t),
  'integracoes', (SELECT jsonb_agg(to_jsonb(t)) FROM (
      SELECT provider, status, count(*) qtd FROM company_integrations GROUP BY 1, 2) t),
  'cron_jobs', (SELECT query_to_xml('SELECT jobname, schedule, active FROM cron.job', false, true, '')::text)
)) AS resultado;

COMMIT;
