-- SOMENTE LEITURA. Confere, no banco real, o que os dois diagnósticos de exclusão usam.
-- Esperado: existe = true em todas as linhas.
WITH usado(tabela, coluna) AS (VALUES
  ('produto_map','produto_id'), ('produto_map','product_variation_id'),
  ('audit_logs','ts'), ('audit_logs','action'), ('audit_logs','resource'), ('audit_logs','resource_id'),
  ('audit_logs','detail'), ('audit_logs','user_id'), ('audit_logs','user_role'), ('audit_logs','before_data'),
  ('media_usages','entity_type'), ('media_usages','entity_id'), ('media_usages','media_id'), ('media_usages','role'),
  ('wholesale_order_items','product_id'), ('wholesale_order_items','variation_id'),
  ('products','id'), ('product_variations','id'),
  ('pg_stat_statements','userid'), ('pg_stat_statements','query'), ('pg_stat_statements','calls'), ('pg_stat_statements','rows')
)
SELECT u.tabela, u.coluna, c.table_schema AS esquema, c.data_type AS tipo, c.column_name IS NOT NULL AS existe
FROM usado u
LEFT JOIN information_schema.columns c
  ON c.table_name = u.tabela AND c.column_name = u.coluna AND c.table_schema IN ('public', 'extensions')
ORDER BY existe, u.tabela, u.coluna;
