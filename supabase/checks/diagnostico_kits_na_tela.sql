-- SOMENTE LEITURA. Por que uma família mostra só "unidade" na geração de anúncios?
-- Uma linha por empresa × família × quantidade. A tela só oferece uma quantidade
-- quando há kit_specs ligado à MESMA família e empresa, com variações.
BEGIN READ ONLY;
SELECT g.company_id, g.id AS familia_id, g.name AS familia, k.pieces AS pecas,
       k.composition_type AS composicao,
       count(DISTINCT k.product_id) AS produtos_kit,
       count(DISTINCT v.id) AS variacoes,
       count(DISTINCT v.id) FILTER (WHERE v.active) AS variacoes_ativas,
       count(DISTINCT p.id) FILTER (WHERE p.active) AS produtos_ativos,
       count(DISTINCT p.id) FILTER (WHERE p.company_id <> g.company_id) AS empresa_divergente
FROM product_color_groups g
LEFT JOIN kit_specs k ON k.family_id = g.id AND k.company_id = g.company_id
LEFT JOIN products p ON p.id = k.product_id
LEFT JOIN product_variations v ON v.product_id = k.product_id
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1, 3, 4, 5;

-- Kits sem ficha (kit_specs): não entram em nenhuma família.
SELECT p.company_id, p.id, p.name FROM products p
WHERE p.product_kind = 'kit' AND NOT EXISTS (SELECT 1 FROM kit_specs k WHERE k.product_id = p.id)
ORDER BY 1, 3;
ROLLBACK;
