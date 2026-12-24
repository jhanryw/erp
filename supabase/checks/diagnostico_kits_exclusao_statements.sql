-- SOMENTE LEITURA. Use só se a consulta principal não mostrar registros de exclusão:
-- indica se houve DELETE de produtos fora do ERP (a estatística é agregada, sem horário).
SELECT r.rolname, s.calls, s.rows, left(s.query, 400) AS query
FROM extensions.pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
WHERE s.query ~* 'delete\s+from\s+("?public"?\.)?"?(products|product_variations|kit_specs)"?'
ORDER BY s.rows DESC
LIMIT 30;
