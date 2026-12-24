-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 4 (somente leitura)
-- Pergunta: as vendas ONLINE (Nuvemshop) estão dentro da tabela sales?
-- Se não estiverem, toda a análise de receita/marketing até aqui só vê a loja.
-- =============================================================================

-- ===== S01 | Existem tabelas de pedidos online? Quantas linhas? =============
SELECT 'pedidos' AS tabela, to_regclass('public.pedidos') IS NOT NULL AS existe,
       CASE WHEN to_regclass('public.pedidos') IS NOT NULL
            THEN (xpath('/row/c/text()', query_to_xml('SELECT COUNT(*) AS c FROM public.pedidos', false, true, '')))[1]::text END AS linhas
UNION ALL
SELECT 'channel_orders', to_regclass('public.channel_orders') IS NOT NULL,
       CASE WHEN to_regclass('public.channel_orders') IS NOT NULL
            THEN (xpath('/row/c/text()', query_to_xml('SELECT COUNT(*) AS c FROM public.channel_orders', false, true, '')))[1]::text END;

-- ===== S02 | Colunas de pedidos (para eu montar a consulta certa) ===========
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name IN ('pedidos','pedidos_itens')
ORDER BY table_name, ordinal_position;

-- ===== S03 | Pedidos de canal (ML/Shopee/etc.) por provedor e mês ===========
-- (rode só se S01 mostrar channel_orders com linhas)
SELECT provider,
       DATE_TRUNC('month', created_at)::date AS mes,
       COUNT(*) AS pedidos,
       ROUND(SUM(gross_amount),2) AS bruto
FROM public.channel_orders
GROUP BY 1,2 ORDER BY 1,2;
