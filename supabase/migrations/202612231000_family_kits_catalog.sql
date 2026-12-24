-- =============================================================================
-- 202612231000_family_kits_catalog.sql
--
-- FAMÍLIAS + KITS VIRTUAIS + KIT SORTIDO (catálogo comercial independente de canal)
--
--   - Família continua sendo product_color_groups / products.color_group_id.
--   - kit_specs: metadados comerciais de um kit gerado a partir de família.
--     single_color | fixed → composição estática em product_kit_components.
--     mixed (sortido)      → NENHUM componente fixo; regras aqui e escolha das
--                            cores dentro de rpc_create_sale, sob lock.
--   - Kit continua sem saldo: criar/editar/vincular kit nunca movimenta estoque.
--
-- Aditiva. Requer 202609231000..1300, 202609261100 e 202610091300.
-- =============================================================================

BEGIN;

-- ─── 1. Especificação comercial do kit ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.kit_specs (
  product_id          INT          PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  company_id          INT          NOT NULL REFERENCES public.companies(id),
  family_id           BIGINT       NOT NULL,
  composition_type    TEXT         NOT NULL CHECK (composition_type IN ('single_color', 'fixed', 'mixed')),
  pieces              INT          NOT NULL CHECK (pieces BETWEEN 2 AND 100),
  included_color_ids  INT[]        NOT NULL DEFAULT '{}',
  excluded_color_ids  INT[]        NOT NULL DEFAULT '{}',
  min_colors          INT          NOT NULL DEFAULT 1 CHECK (min_colors >= 1),
  max_per_color       INT          NOT NULL CHECK (max_per_color >= 1),
  safety_stock        INT          NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  strategy            TEXT         NOT NULL DEFAULT 'highest_available_stock_first'
                                   CHECK (strategy = 'highest_available_stock_first'),
  signature           TEXT         NOT NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_kit_specs_signature UNIQUE (company_id, signature),
  CONSTRAINT fk_kit_specs_family FOREIGN KEY (family_id, company_id)
    REFERENCES public.product_color_groups (id, company_id) ON DELETE RESTRICT,
  CONSTRAINT kit_specs_rules_coherent CHECK (min_colors <= pieces AND min_colors * max_per_color >= 1)
);
CREATE INDEX IF NOT EXISTS idx_kit_specs_family ON public.kit_specs (company_id, family_id);

DROP TRIGGER IF EXISTS trg_kit_specs_touch_updated_at ON public.kit_specs;
CREATE TRIGGER trg_kit_specs_touch_updated_at
  BEFORE UPDATE ON public.kit_specs
  FOR EACH ROW EXECUTE FUNCTION public.company_integrations_touch_updated_at();

CREATE OR REPLACE FUNCTION public.fn_kit_specs_validate()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = NEW.product_id AND company_id = NEW.company_id AND product_kind = 'kit') THEN
    RAISE EXCEPTION 'Especificação só vale para um kit da própria empresa.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_kit_specs_validate ON public.kit_specs;
CREATE TRIGGER trg_kit_specs_validate BEFORE INSERT OR UPDATE ON public.kit_specs
  FOR EACH ROW EXECUTE FUNCTION public.fn_kit_specs_validate();

-- Regras padrão reutilizáveis de sortido, por quantidade de peças.
CREATE TABLE IF NOT EXISTS public.kit_mix_defaults (
  company_id     INT NOT NULL REFERENCES public.companies(id),
  pieces         INT NOT NULL CHECK (pieces BETWEEN 2 AND 100),
  min_colors     INT NOT NULL CHECK (min_colors >= 1),
  max_per_color  INT NOT NULL CHECK (max_per_color >= 1),
  PRIMARY KEY (company_id, pieces),
  CONSTRAINT kit_mix_defaults_coherent CHECK (min_colors <= pieces)
);

-- Kit nunca é membro de família (senão viraria "cor" no widget e candidato de sortido).
CREATE OR REPLACE FUNCTION public.fn_block_kit_in_family()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.color_group_id IS NOT NULL AND NEW.product_kind = 'kit' THEN
    RAISE EXCEPTION 'Um kit não pode ser membro de uma família de produtos.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_block_kit_in_family ON public.products;
CREATE TRIGGER trg_block_kit_in_family BEFORE INSERT OR UPDATE OF color_group_id ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_kit_in_family();

CREATE OR REPLACE FUNCTION public.fn_is_mixed_kit_variation(p_variation_id int)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM product_variations pv
    JOIN kit_specs ks ON ks.product_id = pv.product_id
    WHERE pv.id = p_variation_id AND ks.composition_type = 'mixed');
$$;

-- Sortido não tem componente fixo; os demais kits continuam exigindo ≥ 1.
CREATE OR REPLACE FUNCTION public.fn_kit_variation_requires_components()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_kit_pvid int;
BEGIN
  IF TG_TABLE_NAME = 'product_variations' THEN
    v_kit_pvid := NEW.id;
  ELSE
    v_kit_pvid := OLD.kit_product_variation_id;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.product_variations pv JOIN public.products p ON p.id = pv.product_id
    WHERE pv.id = v_kit_pvid AND p.product_kind = 'kit'
  ) OR public.fn_is_mixed_kit_variation(v_kit_pvid) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.product_kit_components WHERE kit_product_variation_id = v_kit_pvid) THEN
    RAISE EXCEPTION 'Variação de kit #% precisa ter pelo menos um componente.', v_kit_pvid USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.fn_block_components_on_mixed_kit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.fn_is_mixed_kit_variation(NEW.kit_product_variation_id) THEN
    RAISE EXCEPTION 'Kit sortido não aceita composição fixa: altere as regras do sortido.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_block_components_on_mixed_kit ON public.product_kit_components;
CREATE TRIGGER trg_block_components_on_mixed_kit BEFORE INSERT OR UPDATE ON public.product_kit_components
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_components_on_mixed_kit();


-- ─── 2. Candidatos, capacidade e escolha das cores ──────────────────────────

-- Variações físicas que podem entrar num sortido: produtos ativos da família,
-- MESMO tamanho da variação vendida, cor elegível e não excluída.
CREATE OR REPLACE FUNCTION public.fn_kit_mix_candidates(p_company_id int, p_kit_pvid int)
RETURNS TABLE (product_variation_id int, color_value_id int)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH kit AS (
    SELECT ks.family_id, ks.included_color_ids, ks.excluded_color_ids,
           (SELECT a.variation_value_id FROM product_variation_attributes a
             JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'tamanho'
            WHERE a.product_variation_id = kpv.id) AS size_id
    FROM product_variations kpv
    JOIN kit_specs ks ON ks.product_id = kpv.product_id AND ks.composition_type = 'mixed'
    WHERE kpv.id = p_kit_pvid AND ks.company_id = p_company_id
  )
  SELECT pv.id, ca.variation_value_id
  FROM kit
  JOIN products p ON p.color_group_id = kit.family_id AND p.company_id = p_company_id
                 AND p.product_kind = 'standard' AND p.active
  JOIN product_variations pv ON pv.product_id = p.id AND pv.active
  JOIN product_variation_attributes ca ON ca.product_variation_id = pv.id
  JOIN variation_types ct ON ct.id = ca.variation_type_id AND ct.slug = 'cor'
  WHERE (SELECT a.variation_value_id FROM product_variation_attributes a
           JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'tamanho'
          WHERE a.product_variation_id = pv.id) IS NOT DISTINCT FROM kit.size_id
    AND (cardinality(kit.included_color_ids) = 0 OR ca.variation_value_id = ANY(kit.included_color_ids))
    AND NOT (ca.variation_value_id = ANY(kit.excluded_color_ids))
  ORDER BY pv.id;
$$;

-- Estoque utilizável por cor. p_reserved = {"<variação>": qtd} já comprometida
-- por outros itens da MESMA venda. Estoque de segurança é por cor+tamanho.
CREATE OR REPLACE FUNCTION public.fn_mix_color_stock(
  p_company_id int, p_kit_pvid int, p_stock_mode text, p_reserved jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (color_value_id int, available int)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT c.color_value_id,
         GREATEST(0, SUM(GREATEST(0,
             public.fn_physical_available_quantity(p_company_id, c.product_variation_id, p_stock_mode)
             - COALESCE((p_reserved ->> c.product_variation_id::text)::int, 0)))::int
           - COALESCE((SELECT ks.safety_stock FROM product_variations v JOIN kit_specs ks ON ks.product_id = v.product_id
                        WHERE v.id = p_kit_pvid), 0))::int
  FROM public.fn_kit_mix_candidates(p_company_id, p_kit_pvid) c
  GROUP BY c.color_value_id;
$$;

-- K kits de n peças, ≥ m cores e ≤ x por cor são montáveis com estes estoques?
-- Condição necessária E suficiente (distribuição circular por cor).
CREATE OR REPLACE FUNCTION public.fn_mix_feasible(p_stock int[], p_kits int, p_pieces int, p_min int, p_max int)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_kits <= 0 OR (
    p_min <= p_pieces
    AND COALESCE((SELECT SUM(LEAST(s, p_kits::bigint * p_max)) FROM unnest(p_stock) s), 0) >= p_kits::bigint * p_pieces
    AND COALESCE((SELECT SUM(LEAST(s, p_kits)) FROM unnest(p_stock) s), 0) >= p_kits::bigint * p_min);
$$;

CREATE OR REPLACE FUNCTION public.fn_mix_capacity(p_stock int[], p_pieces int, p_min int, p_max int)
RETURNS int LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  lo int := 0;
  hi int;
  mid int;
BEGIN
  SELECT COALESCE(SUM(s), 0) / p_pieces INTO hi FROM unnest(p_stock) s;
  WHILE lo < hi LOOP
    mid := (lo + hi + 1) / 2;
    IF public.fn_mix_feasible(p_stock, mid, p_pieces, p_min, p_max) THEN lo := mid; ELSE hi := mid - 1; END IF;
  END LOOP;
  RETURN lo;
END $$;

-- Vários grupos de sortidos disputando as MESMAS cores (mesma família+tamanho).
-- Grupo k: p_count[k] kits de p_pieces[k] peças, ≥ p_min[k] cores, ≤ p_max[k]
-- por cor; a cor i é permitida se o bit (i-1) de p_mask[k] estiver ligado.
--
-- Condição necessária E suficiente (corte mínimo do fluxo cor → kit): para todo
-- conjunto T de cores, o que os kits SÃO OBRIGADOS a tirar de T cabe no estoque
-- de T. Com N = cores permitidas ao grupo fora de T, cada kit é obrigado a
-- tirar de T max(0, mín − N, peças − N·máx). Cores permitidas aos mesmos grupos
-- são equivalentes, então basta testar as j de MENOR estoque de cada classe.
CREATE OR REPLACE FUNCTION public.fn_mix_feasible_multi(
  p_stock int[], p_count int[], p_pieces int[], p_min int[], p_max int[], p_mask bigint[]
)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  v_colors  int := COALESCE(cardinality(p_stock), 0);
  v_groups  int := COALESCE(cardinality(p_count), 0);
  v_sig     text[] := '{}';   -- classe = lista dos grupos que aceitam a cor
  v_size    int[]  := '{}';
  v_prefix  int[]  := '{}';   -- somas dos j menores estoques, classe a classe
  v_start   int[]  := '{}';   -- posição de j=0 de cada classe em v_prefix
  v_pick    int[];
  v_row     record;
  v_sum     bigint;
  v_demand  bigint;
  v_supply  bigint;
  v_n       int;
  k         int;
  c         int;
BEGIN
  FOR k IN 1..v_groups LOOP
    IF p_count[k] > 0 AND (p_min[k] > p_pieces[k] OR p_pieces[k] < 0) THEN
      RETURN false;
    END IF;
  END LOOP;

  FOR v_row IN
    SELECT sig, array_agg(stock ORDER BY stock) AS stocks
    FROM (
      SELECT GREATEST(p_stock[i], 0) AS stock,
             COALESCE((SELECT string_agg(g::text, ',' ORDER BY g) FROM generate_series(1, v_groups) g
                        WHERE (p_mask[g] >> (i - 1)) & 1 = 1), '') AS sig
      FROM generate_series(1, v_colors) i
    ) t
    WHERE sig <> ''
    GROUP BY sig ORDER BY sig
  LOOP
    v_sig   := v_sig || v_row.sig;
    v_size  := v_size || cardinality(v_row.stocks);
    v_start := v_start || (COALESCE(cardinality(v_prefix), 0) + 1);
    v_prefix := v_prefix || 0;
    v_sum := 0;
    FOR c IN 1..cardinality(v_row.stocks) LOOP
      v_sum := v_sum + v_row.stocks[c];
      v_prefix := v_prefix || v_sum::int;
    END LOOP;
  END LOOP;

  v_pick := array_fill(0, ARRAY[GREATEST(cardinality(v_sig), 1)]);
  LOOP
    v_demand := 0;
    FOR k IN 1..v_groups LOOP
      CONTINUE WHEN p_count[k] <= 0;
      v_n := 0;
      FOR c IN 1..cardinality(v_sig) LOOP
        IF k::text = ANY(string_to_array(v_sig[c], ',')) THEN
          v_n := v_n + v_size[c] - v_pick[c];
        END IF;
      END LOOP;
      v_demand := v_demand + p_count[k]::bigint
        * GREATEST(0, p_min[k] - v_n, p_pieces[k] - v_n::bigint * p_max[k]);
    END LOOP;
    v_supply := 0;
    FOR c IN 1..cardinality(v_sig) LOOP
      v_supply := v_supply + v_prefix[v_start[c] + v_pick[c]];
    END LOOP;
    IF v_demand > v_supply THEN
      RETURN false;
    END IF;

    -- próximo vetor (contador de base mista)
    c := 1;
    WHILE c <= cardinality(v_sig) AND v_pick[c] = v_size[c] LOOP
      v_pick[c] := 0;
      c := c + 1;
    END LOOP;
    EXIT WHEN c > cardinality(v_sig);
    v_pick[c] := v_pick[c] + 1;
  END LOOP;
  RETURN true;
END $$;

-- Composição de todos os kits, na ordem dos grupos. Cada kit pega o MÁXIMO
-- possível da cor com mais saldo naquele momento, depois da segunda, etc.,
-- aceitando uma quantidade só se o que falta (este kit e os demais) continuar
-- viável. Por isso nunca recusa um pedido que tenha alguma composição válida.
-- Retorna [{"group":k,"take":[qtd por cor]}] ou NULL.
CREATE OR REPLACE FUNCTION public.fn_mix_plan_multi(
  p_colors int[], p_stock int[], p_count int[], p_pieces int[], p_min int[], p_max int[], p_mask bigint[]
)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  n        int := COALESCE(cardinality(p_colors), 0);
  v_groups int := COALESCE(cardinality(p_count), 0);
  v_left   int[] := p_stock;
  v_count  int[] := p_count;
  v_kits   jsonb := '[]'::jsonb;
  v_take   int[];
  v_try    int[];
  v_open   bigint;
  v_rem    int;
  v_used   int;
  v_row    record;
  k        int;
  i        int;
  q        int;
  u        int;
BEGIN
  IF n = 0 OR v_groups = 0 OR n > 62
     OR NOT public.fn_mix_feasible_multi(p_stock, p_count, p_pieces, p_min, p_max, p_mask) THEN
    RETURN NULL;
  END IF;

  FOR k IN 1..v_groups LOOP
    FOR u IN 1..p_count[k] LOOP
      v_count[k] := v_count[k] - 1;
      v_take := array_fill(0, ARRAY[n]);
      v_rem := p_pieces[k];
      v_used := 0;
      v_open := p_mask[k];   -- cores ainda não decididas para este kit
      FOR v_row IN
        SELECT t.idx::int AS idx FROM unnest(v_left, p_colors) WITH ORDINALITY t(s, c, idx)
        ORDER BY t.s DESC, t.c
      LOOP
        EXIT WHEN v_rem = 0;
        i := v_row.idx;
        v_open := v_open & ~(1::bigint << (i - 1));
        CONTINUE WHEN (p_mask[k] >> (i - 1)) & 1 = 0;
        q := GREATEST(0, LEAST(p_max[k], v_left[i], v_rem));
        WHILE q >= 0 LOOP
          v_try := v_left;
          v_try[i] := v_try[i] - q;
          EXIT WHEN public.fn_mix_feasible_multi(
            v_try, v_count || 1, p_pieces || (v_rem - q),
            p_min || GREATEST(0, p_min[k] - v_used - (q > 0)::int), p_max || p_max[k], p_mask || v_open);
          q := q - 1;
        END LOOP;
        IF q < 0 THEN
          RETURN NULL;
        END IF;
        IF q > 0 THEN
          v_take[i] := q;
          v_left[i] := v_left[i] - q;
          v_rem := v_rem - q;
          v_used := v_used + 1;
        END IF;
      END LOOP;
      IF v_rem > 0 OR v_used < p_min[k] THEN
        RETURN NULL;
      END IF;
      v_kits := v_kits || jsonb_build_array(jsonb_build_object('group', k, 'take', to_jsonb(v_take)));
    END LOOP;
  END LOOP;
  RETURN v_kits;
END $$;

-- Escolhe as variações físicas de TODOS os itens sortidos de uma venda.
-- p_lines = [{"line":n,"variation_id":id,"quantity":k}]. Itens da mesma família e
-- tamanho são resolvidos JUNTOS. Estoque de segurança: em cada cor vale o maior
-- entre os itens que podem usá-la. p_reserved = já comprometido por itens fixos.
-- Retorna {"units":{"<line>":[[{component…}]]},"reserved":{…}} ou NULL. NÃO grava.
CREATE OR REPLACE FUNCTION public.fn_mix_allocate_order(
  p_company_id int, p_lines jsonb, p_stock_mode text, p_reserved jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_pool     record;
  v_colors   int[];
  v_stock    int[];
  v_count    int[];
  v_pieces   int[];
  v_min      int[];
  v_max      int[];
  v_mask     bigint[];
  v_lines    int[];
  v_pvids    int[];
  v_plan     jsonb;
  v_kit      jsonb;
  v_unit     jsonb;
  v_units    jsonb := '{}'::jsonb;
  v_reserved jsonb := COALESCE(p_reserved, '{}'::jsonb);
  v_cand     record;
  v_line     text;
  v_group    int;
  v_need     int;
  v_take     int;
  i          int;
BEGIN
  IF p_lines IS NULL OR jsonb_array_length(p_lines) = 0 THEN
    RETURN jsonb_build_object('units', v_units, 'reserved', v_reserved);
  END IF;

  FOR v_pool IN
    SELECT ks.family_id, sz.size_id,
           jsonb_agg(jsonb_build_object('line', l.line, 'pvid', l.variation_id, 'qty', l.quantity,
             'pieces', ks.pieces, 'min', ks.min_colors, 'max', ks.max_per_color, 'safety', ks.safety_stock)
             ORDER BY l.line) AS lines
    FROM jsonb_to_recordset(p_lines) AS l(line int, variation_id int, quantity int)
    JOIN product_variations v ON v.id = l.variation_id
    JOIN kit_specs ks ON ks.product_id = v.product_id AND ks.company_id = p_company_id AND ks.composition_type = 'mixed'
    LEFT JOIN LATERAL (
      SELECT a.variation_value_id AS size_id FROM product_variation_attributes a
      JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'tamanho'
      WHERE a.product_variation_id = v.id) sz ON true
    GROUP BY ks.family_id, sz.size_id
    ORDER BY ks.family_id, sz.size_id
  LOOP
    -- cores do conjunto e saldo utilizável (segurança = maior entre quem usa a cor)
    WITH cand AS (
      SELECT (l.value->>'line')::int AS line, (l.value->>'safety')::int AS safety, c.product_variation_id, c.color_value_id
      FROM jsonb_array_elements(v_pool.lines) l
      CROSS JOIN LATERAL public.fn_kit_mix_candidates(p_company_id, (l.value->>'pvid')::int) c
    ), color AS (
      SELECT color_value_id,
             GREATEST(0, (SELECT COALESCE(SUM(GREATEST(0,
                 public.fn_physical_available_quantity(p_company_id, d.product_variation_id, p_stock_mode)
                 - COALESCE((v_reserved ->> d.product_variation_id::text)::int, 0))), 0)
               FROM (SELECT DISTINCT product_variation_id FROM cand x WHERE x.color_value_id = c.color_value_id) d)
               - MAX(safety))::int AS available
      FROM cand c GROUP BY color_value_id
    )
    SELECT array_agg(color_value_id ORDER BY color_value_id), array_agg(available ORDER BY color_value_id)
    INTO v_colors, v_stock FROM color;

    SELECT array_agg((l.value->>'line')::int ORDER BY o), array_agg((l.value->>'pvid')::int ORDER BY o),
           array_agg((l.value->>'qty')::int ORDER BY o), array_agg((l.value->>'pieces')::int ORDER BY o),
           array_agg((l.value->>'min')::int ORDER BY o), array_agg((l.value->>'max')::int ORDER BY o),
           array_agg(COALESCE((
             SELECT SUM(1::bigint << (p.idx::int - 1))::bigint FROM unnest(v_colors) WITH ORDINALITY p(color, idx)
             WHERE p.color IN (SELECT c.color_value_id FROM public.fn_kit_mix_candidates(p_company_id, (l.value->>'pvid')::int) c)
           ), 0) ORDER BY o)
    INTO v_lines, v_pvids, v_count, v_pieces, v_min, v_max, v_mask
    FROM jsonb_array_elements(v_pool.lines) WITH ORDINALITY l(value, o);

    v_plan := public.fn_mix_plan_multi(v_colors, v_stock, v_count, v_pieces, v_min, v_max, v_mask);
    IF v_plan IS NULL THEN
      RETURN NULL;
    END IF;

    FOR v_kit IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
      v_group := (v_kit->>'group')::int;
      v_line := v_lines[v_group]::text;
      v_unit := '[]'::jsonb;
      FOR i IN 1..cardinality(v_colors) LOOP
        v_need := (v_kit->'take'->>(i - 1))::int;
        CONTINUE WHEN v_need = 0;
        -- Mesma cor cadastrada em mais de um produto: sai do que tem mais saldo.
        FOR v_cand IN
          SELECT c.product_variation_id AS pvid,
                 public.fn_physical_available_quantity(p_company_id, c.product_variation_id, p_stock_mode)
                   - COALESCE((v_reserved ->> c.product_variation_id::text)::int, 0) AS avail
          FROM public.fn_kit_mix_candidates(p_company_id, v_pvids[v_group]) c
          WHERE c.color_value_id = v_colors[i]
          ORDER BY 2 DESC, 1
        LOOP
          EXIT WHEN v_need = 0;
          v_take := LEAST(v_need, GREATEST(v_cand.avail, 0));
          CONTINUE WHEN v_take = 0;
          v_need := v_need - v_take;
          v_reserved := jsonb_set(v_reserved, ARRAY[v_cand.pvid::text],
            to_jsonb(COALESCE((v_reserved ->> v_cand.pvid::text)::int, 0) + v_take), true);
          v_unit := v_unit || jsonb_build_object(
            'component_product_variation_id', v_cand.pvid, 'color_value_id', v_colors[i], 'quantity', v_take);
        END LOOP;
        IF v_need > 0 THEN
          RETURN NULL;
        END IF;
      END LOOP;
      v_units := jsonb_set(v_units, ARRAY[v_line], COALESCE(v_units -> v_line, '[]'::jsonb) || jsonb_build_array(v_unit), true);
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('units', v_units, 'reserved', v_reserved);
END $$;

-- Simulação somente leitura (tela do kit): estoque por cor, capacidade e a
-- composição que seria escolhida agora.
CREATE OR REPLACE FUNCTION public.rpc_simulate_mix_kit(
  p_company_id int, p_kit_variation_id int, p_kits int DEFAULT 1, p_stock_mode text DEFAULT 'online_priority'
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_alloc jsonb;
BEGIN
  IF p_kits IS NULL OR p_kits < 1 OR p_kits > 50 THEN
    RAISE EXCEPTION 'Simule entre 1 e 50 kits.' USING ERRCODE = 'P0001';
  END IF;
  v_alloc := public.fn_mix_allocate_order(p_company_id,
    jsonb_build_array(jsonb_build_object('line', 1, 'variation_id', p_kit_variation_id, 'quantity', p_kits)), p_stock_mode);
  RETURN jsonb_build_object(
    'capacity', public.fn_variation_sellable_quantity(p_company_id, p_kit_variation_id, p_stock_mode),
    'colors', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('color_value_id', s.color_value_id, 'color', v.value, 'available', s.available)
                       ORDER BY s.available DESC, s.color_value_id)
      FROM public.fn_mix_color_stock(p_company_id, p_kit_variation_id, p_stock_mode) s
      JOIN variation_values v ON v.id = s.color_value_id), '[]'::jsonb),
    'units', COALESCE(v_alloc -> 'units' -> '1', '[]'::jsonb),
    'possible', v_alloc -> 'units' ? '1');
END $$;


-- ─── 3. Snapshot do consumo: um grupo por kit sortido vendido ───────────────

ALTER TABLE public.sale_item_components ADD COLUMN IF NOT EXISTS kit_unit_index INT NOT NULL DEFAULT 0;
ALTER TABLE public.sale_item_components DROP CONSTRAINT IF EXISTS uq_sale_item_components_item_comp_loc;
ALTER TABLE public.sale_item_components
  ADD CONSTRAINT uq_sale_item_components_item_comp_loc
  UNIQUE (sale_item_id, component_product_variation_id, stock_location_id, kit_unit_index);
COMMENT ON COLUMN public.sale_item_components.kit_unit_index IS
  '0 = composição fixa (linhas valem para todos os kits do item). 1..N = composição do N-ésimo kit sortido vendido.';

CREATE OR REPLACE FUNCTION public._consume_mix_units(
  p_company_id int, p_sale_id int, p_sale_item_id int, p_kit_pvid int, p_units jsonb,
  p_stock_mode text, p_main_store_id int, p_user_id uuid
)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_unit    jsonb;
  v_idx     bigint;
  v_comp    record;
  v_loc     record;
  v_remain  int;
  v_debit   int;
  v_kit_sku text;
BEGIN
  SELECT sku_variation INTO v_kit_sku FROM product_variations WHERE id = p_kit_pvid;

  FOR v_unit, v_idx IN SELECT value, ord FROM jsonb_array_elements(p_units) WITH ORDINALITY AS t(value, ord) LOOP
    FOR v_comp IN
      SELECT (e.value ->> 'component_product_variation_id')::int AS pvid,
             (e.value ->> 'quantity')::int AS qty,
             pv.product_id, pv.sku_variation AS sku,
             ROUND(COALESCE(pv.cost_override, p.base_cost, 0), 2) AS unit_cost
      FROM jsonb_array_elements(v_unit) e
      JOIN product_variations pv ON pv.id = (e.value ->> 'component_product_variation_id')::int
      JOIN products p ON p.id = pv.product_id AND p.company_id = p_company_id
      ORDER BY 1
    LOOP
      v_remain := v_comp.qty;
      FOR v_loc IN
        SELECT sb.stock_location_id AS location_id, sb.quantity
        FROM stock_balances sb
        JOIN stock_locations sl ON sl.id = sb.stock_location_id
        WHERE sb.product_variation_id = v_comp.pvid
          AND sl.company_id = p_company_id
          AND sb.quantity > 0
          AND CASE WHEN p_stock_mode = 'main_store' THEN sl.id = p_main_store_id ELSE sl.active END
        ORDER BY sl.priority, sl.id
        FOR UPDATE OF sb
      LOOP
        EXIT WHEN v_remain = 0;
        v_debit := LEAST(v_remain, v_loc.quantity);
        v_remain := v_remain - v_debit;

        UPDATE stock_balances SET quantity = quantity - v_debit, last_updated = NOW()
        WHERE product_variation_id = v_comp.pvid AND stock_location_id = v_loc.location_id;

        INSERT INTO stock_movements (
          product_variation_id, product_id, type, quantity, previous_stock, new_stock, unit_cost, reference_id,
          company_id, source_location_id, movement_type, reference_type, created_by, notes
        ) VALUES (
          v_comp.pvid, v_comp.product_id, 'sale', -v_debit, v_loc.quantity, v_loc.quantity - v_debit, v_comp.unit_cost,
          p_sale_id::text, p_company_id, v_loc.location_id, 'sale',
          CASE WHEN p_stock_mode = 'main_store' THEN 'sale' ELSE 'online_order' END, p_user_id,
          'Componente do kit sortido ' || v_kit_sku
        );

        INSERT INTO sale_item_components (
          company_id, sale_id, sale_item_id, kit_product_variation_id, component_product_variation_id,
          stock_location_id, quantity_per_kit, kit_quantity, total_quantity, quantity, unit_cost, kit_unit_index
        ) VALUES (
          p_company_id, p_sale_id, p_sale_item_id, p_kit_pvid, v_comp.pvid,
          v_loc.location_id, v_comp.qty, 1, v_comp.qty, v_debit, v_comp.unit_cost, v_idx::int
        );
      END LOOP;

      IF v_remain > 0 THEN
        RAISE EXCEPTION 'Estoque insuficiente do componente % para o kit sortido %.', v_comp.sku, v_kit_sku
          USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END LOOP;
END $$;


-- ─── 4. Fan-out: mudança física → sortidos dependentes ──────────────────────

CREATE OR REPLACE FUNCTION public.fn_enqueue_mix_dependents(p_company_id int, p_family_id bigint, p_reason text, p_source int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_family_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason, source_product_variation_id)
  SELECT ks.company_id, pv.id, p_reason, p_source
  FROM kit_specs ks JOIN product_variations pv ON pv.product_id = ks.product_id
  WHERE ks.company_id = p_company_id AND ks.family_id = p_family_id AND ks.composition_type = 'mixed'
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION public.fn_enqueue_availability_change(p_company_id int, p_variation_id int, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_company_id IS NULL OR p_variation_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason, source_product_variation_id)
  VALUES (p_company_id, p_variation_id, p_reason, p_variation_id)
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;

  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason, source_product_variation_id)
  SELECT kc.company_id, kc.kit_product_variation_id, p_reason, p_variation_id
  FROM product_kit_components kc
  WHERE kc.component_product_variation_id = p_variation_id AND kc.company_id = p_company_id
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;

  PERFORM public.fn_enqueue_mix_dependents(p_company_id,
    (SELECT p.color_group_id FROM product_variations pv JOIN products p ON p.id = pv.product_id WHERE pv.id = p_variation_id),
    p_reason, p_variation_id);
END $$;

-- Entrar/sair da família ou ativar/desativar um membro muda o que o sortido pode usar.
CREATE OR REPLACE FUNCTION public.fn_family_member_enqueue_mix()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row record;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    IF NEW.color_group_id IS DISTINCT FROM OLD.color_group_id OR NEW.active IS DISTINCT FROM OLD.active THEN
      PERFORM public.fn_enqueue_mix_dependents(NEW.company_id, OLD.color_group_id, 'catalog_status', NULL);
      PERFORM public.fn_enqueue_mix_dependents(NEW.company_id, NEW.color_group_id, 'catalog_status', NULL);
    END IF;
  ELSIF NEW.active IS DISTINCT FROM OLD.active THEN
    SELECT company_id, color_group_id INTO v_row FROM products WHERE id = NEW.product_id;
    PERFORM public.fn_enqueue_mix_dependents(v_row.company_id, v_row.color_group_id, 'catalog_status', NEW.id);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_products_family_enqueue_mix ON public.products;
CREATE TRIGGER trg_products_family_enqueue_mix AFTER UPDATE OF color_group_id, active ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.fn_family_member_enqueue_mix();
DROP TRIGGER IF EXISTS trg_variations_family_enqueue_mix ON public.product_variations;
CREATE TRIGGER trg_variations_family_enqueue_mix AFTER UPDATE OF active ON public.product_variations
  FOR EACH ROW EXECUTE FUNCTION public.fn_family_member_enqueue_mix();

CREATE OR REPLACE FUNCTION public.fn_kit_specs_enqueue_availability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason)
  SELECT NEW.company_id, pv.id, 'kit_composition' FROM product_variations pv WHERE pv.product_id = NEW.product_id
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_kit_specs_enqueue_availability ON public.kit_specs;
CREATE TRIGGER trg_kit_specs_enqueue_availability AFTER UPDATE ON public.kit_specs
  FOR EACH ROW EXECUTE FUNCTION public.fn_kit_specs_enqueue_availability();


-- ─── 5. Teto de quantidade anunciada por oferta ─────────────────────────────

ALTER TABLE public.channel_listings ADD COLUMN IF NOT EXISTS max_quantity INT;
ALTER TABLE public.channel_listings DROP CONSTRAINT IF EXISTS channel_listings_max_quantity_valid;
ALTER TABLE public.channel_listings
  ADD CONSTRAINT channel_listings_max_quantity_valid CHECK (max_quantity IS NULL OR max_quantity >= 0);
COMMENT ON COLUMN public.channel_listings.max_quantity IS
  'Teto opcional da quantidade enviada ao canal (proteção contra expor o mesmo estoque várias vezes). Não reserva nem movimenta estoque.';


-- ─── 6. Criação idempotente de kit de família ───────────────────────────────

CREATE OR REPLACE FUNCTION public.rpc_create_family_kit(
  p_user_id uuid, p_spec jsonb, p_product jsonb, p_variations jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company   int;
  v_family    bigint := (p_spec ->> 'family_id')::bigint;
  v_type      text := p_spec ->> 'composition_type';
  v_pieces    int := (p_spec ->> 'pieces')::int;
  v_signature text := btrim(COALESCE(p_spec ->> 'signature', ''));
  v_included  int[] := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_spec -> 'included_color_ids', '[]'::jsonb))::int ORDER BY 1);
  v_excluded  int[] := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_spec -> 'excluded_color_ids', '[]'::jsonb))::int ORDER BY 1);
  v_product   int;
  v_created   boolean := false;
  v_added     int := 0;
  v_var       jsonb;
  v_size      int;
  v_type_id   int;
  v_pvid      int;
  v_sku       text;
  v_price     numeric;
  v_category  int;
  v_name      text;
  v_ano       text;
BEGIN
  SELECT company_id INTO v_company FROM users WHERE id = p_user_id;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a empresa.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM product_color_groups WHERE id = v_family AND company_id = v_company) THEN
    RAISE EXCEPTION 'Família não encontrada.' USING ERRCODE = 'P0001';
  END IF;
  IF v_type IS NULL OR v_type NOT IN ('single_color', 'fixed', 'mixed') OR v_pieces IS NULL OR v_pieces < 2 OR v_signature = '' THEN
    RAISE EXCEPTION 'Especificação de kit inválida.' USING ERRCODE = 'P0001';
  END IF;
  IF p_variations IS NULL OR jsonb_typeof(p_variations) <> 'array' OR jsonb_array_length(p_variations) = 0 THEN
    RAISE EXCEPTION 'O kit precisa ter pelo menos uma variação vendável.' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('family_kit:' || v_company || ':' || v_signature, 0));

  SELECT product_id INTO v_product FROM kit_specs WHERE company_id = v_company AND signature = v_signature;

  IF v_product IS NULL THEN
    v_name     := btrim(COALESCE(p_product ->> 'name', ''));
    v_price    := NULLIF(p_product ->> 'base_price', '')::numeric;
    v_category := NULLIF(p_product ->> 'category_id', '')::int;
    v_ano      := to_char(NOW() AT TIME ZONE 'America/Sao_Paulo', 'YYYY');
    IF length(v_name) < 2 THEN
      RAISE EXCEPTION 'Nome do kit é obrigatório.' USING ERRCODE = 'P0001';
    END IF;
    IF v_price IS NULL OR v_price <= 0 THEN
      RAISE EXCEPTION 'Preço do kit precisa ser maior que zero.' USING ERRCODE = 'P0001';
    END IF;
    IF v_category IS NULL OR NOT EXISTS (SELECT 1 FROM categories WHERE id = v_category AND (company_id = v_company OR company_id IS NULL)) THEN
      RAISE EXCEPTION 'Categoria inválida.' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM products WHERE company_id = v_company AND lower(btrim(name)) = lower(v_name)
                 AND tipo = 'kit' AND modelo = 'kit' AND ano = v_ano) THEN
      RAISE EXCEPTION 'Já existe um kit chamado "%".', v_name USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO products (
      name, sku, category_id, brand_id, origin, base_cost, base_price, company_id, active,
      tipo, modelo, ano, sku_scheme, product_kind, ncm, cest, origem, unidade_med
    ) VALUES (
      v_name, btrim(p_product ->> 'sku'), v_category, NULLIF(p_product ->> 'brand_id', '')::int,
      'third_party'::product_origin, 0, v_price, v_company, true,
      'kit', 'kit', v_ano, 'legacy', 'kit',
      NULLIF(p_product ->> 'ncm', ''), NULLIF(p_product ->> 'cest', ''),
      NULLIF(p_product ->> 'origem', '')::smallint, COALESCE(NULLIF(p_product ->> 'unidade_med', ''), 'UN')
    ) RETURNING id INTO v_product;

    INSERT INTO kit_specs (
      product_id, company_id, family_id, composition_type, pieces, included_color_ids, excluded_color_ids,
      min_colors, max_per_color, safety_stock, signature
    ) VALUES (
      v_product, v_company, v_family, v_type, v_pieces, v_included, v_excluded,
      CASE WHEN v_type = 'mixed' THEN COALESCE((p_spec ->> 'min_colors')::int, 1) ELSE 1 END,
      CASE WHEN v_type = 'mixed' THEN COALESCE((p_spec ->> 'max_per_color')::int, v_pieces) ELSE v_pieces END,
      CASE WHEN v_type = 'mixed' THEN COALESCE((p_spec ->> 'safety_stock')::int, 0) ELSE 0 END,
      v_signature
    );
    v_created := true;
  END IF;

  FOR v_var IN SELECT value FROM jsonb_array_elements(p_variations) LOOP
    v_size := NULLIF(v_var ->> 'size_value_id', '')::int;
    -- Tamanho já existente neste kit → não recria (idempotência).
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM product_variations pv
      WHERE pv.product_id = v_product
        AND (SELECT a.variation_value_id FROM product_variation_attributes a
               JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'tamanho'
              WHERE a.product_variation_id = pv.id) IS NOT DISTINCT FROM v_size);

    -- Composição estática: só componentes DA FAMÍLIA, somando exatamente as peças.
    IF v_type <> 'mixed' THEN
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_var -> 'components', '[]'::jsonb)) e
        WHERE NOT EXISTS (
          SELECT 1 FROM product_variations pv JOIN products p ON p.id = pv.product_id
          WHERE pv.id = (e.value ->> 'component_product_variation_id')::int
            AND p.company_id = v_company AND p.color_group_id = v_family)
      ) THEN
        RAISE EXCEPTION 'Componente fora da família do kit.' USING ERRCODE = 'P0001';
      END IF;
      IF (SELECT COALESCE(SUM((e.value ->> 'quantity')::int), 0)
            FROM jsonb_array_elements(COALESCE(v_var -> 'components', '[]'::jsonb)) e) <> v_pieces THEN
        RAISE EXCEPTION 'A composição precisa somar % peças.', v_pieces USING ERRCODE = 'P0001';
      END IF;
      PERFORM public._kit_create_variation(v_company, v_product, v_var, p_user_id);
    ELSE
      v_sku := btrim(COALESCE(v_var ->> 'sku_variation', ''));
      IF length(v_sku) < 2 OR length(v_sku) > 60 THEN
        RAISE EXCEPTION 'SKU da variação do kit inválido.' USING ERRCODE = 'P0001';
      END IF;
      IF EXISTS (SELECT 1 FROM product_variations WHERE sku_variation = v_sku) THEN
        RAISE EXCEPTION 'SKU "%" já está em uso.', v_sku USING ERRCODE = 'P0001';
      END IF;
      INSERT INTO product_variations (product_id, sku_variation, active)
      VALUES (v_product, v_sku, true) RETURNING id INTO v_pvid;
      IF v_size IS NOT NULL THEN
        SELECT variation_type_id INTO v_type_id FROM variation_values WHERE id = v_size;
        INSERT INTO product_variation_attributes (product_variation_id, variation_type_id, variation_value_id)
        VALUES (v_pvid, v_type_id, v_size);
      END IF;
      INSERT INTO stock_availability_changes (company_id, product_variation_id, reason)
      VALUES (v_company, v_pvid, 'kit_composition')
      ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;
    END IF;
    v_added := v_added + 1;
  END LOOP;

  RETURN jsonb_build_object('product_id', v_product, 'created', v_created, 'variations_added', v_added);
END $$;

-- Edita as regras de um sortido (nunca mexe em vendas já registradas).
CREATE OR REPLACE FUNCTION public.rpc_update_mix_kit_rules(
  p_user_id uuid, p_product_id int, p_min_colors int, p_max_per_color int, p_safety_stock int,
  p_excluded_color_ids int[], p_signature text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company int;
BEGIN
  SELECT company_id INTO v_company FROM users WHERE id = p_user_id;
  UPDATE kit_specs
  SET min_colors = p_min_colors, max_per_color = p_max_per_color, safety_stock = p_safety_stock,
      excluded_color_ids = COALESCE(p_excluded_color_ids, '{}'), signature = p_signature
  WHERE product_id = p_product_id AND company_id = v_company AND composition_type = 'mixed';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Kit sortido não encontrado.' USING ERRCODE = 'P0001';
  END IF;
END $$;


-- ─── 7. Disponibilidade e reversão (versões vigentes + sortido) ────────────

CREATE OR REPLACE FUNCTION public.fn_variation_sellable_quantity(
  p_company_id   int,
  p_variation_id int,
  p_stock_mode   text
)
RETURNS int
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_kind    text;
  v_company int;
  v_result  int;
BEGIN
  IF p_stock_mode NOT IN ('main_store', 'online_priority') THEN
    RAISE EXCEPTION 'p_stock_mode inválido: %.', p_stock_mode USING ERRCODE = 'P0001';
  END IF;

  SELECT p.product_kind, p.company_id INTO v_kind, v_company
  FROM product_variations pv JOIN products p ON p.id = pv.product_id
  WHERE pv.id = p_variation_id;

  -- Variação inexistente ou de outra empresa → nada vendável (nunca vaza
  -- saldo de outro tenant).
  IF v_company IS NULL OR v_company IS DISTINCT FROM p_company_id THEN
    RETURN 0;
  END IF;

  IF v_kind <> 'kit' THEN
    RETURN public.fn_physical_available_quantity(p_company_id, p_variation_id, p_stock_mode);
  END IF;

  -- Sortido: quantos kits são de fato montáveis com as regras de cor.
  IF public.fn_is_mixed_kit_variation(p_variation_id) THEN
    SELECT public.fn_mix_capacity(array_agg(s.available), MAX(ks.pieces), MAX(ks.min_colors), MAX(ks.max_per_color))
    INTO v_result
    FROM public.fn_mix_color_stock(p_company_id, p_variation_id, p_stock_mode) s
    CROSS JOIN (SELECT k.pieces, k.min_colors, k.max_per_color FROM kit_specs k
                JOIN product_variations v ON v.product_id = k.product_id WHERE v.id = p_variation_id) ks;
    RETURN COALESCE(v_result, 0);
  END IF;

  -- Kit: MIN(floor(disponível do componente / quantidade por kit)).
  -- Sem componentes → 0 (nunca vendável).
  SELECT MIN(public.fn_physical_available_quantity(p_company_id, kc.component_product_variation_id, p_stock_mode) / kc.quantity)
  INTO v_result
  FROM product_kit_components kc
  WHERE kc.kit_product_variation_id = p_variation_id;

  RETURN COALESCE(v_result, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public._restore_kit_components(
  p_company_id     int,
  p_sale_id        int,
  p_sale_item_id   int,
  p_target         text,     -- 'origin' | 'main_store'
  p_kit_units      int,      -- NULL = todas as unidades vendidas do item
  p_main_store_id  int,
  p_movement_type  text,     -- 'cancel' | 'return' | 'exchange'
  p_user_id        uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row       record;
  v_prev_qty  int;
  v_qty       int;
  v_loc       int;
  v_units     int;
  v_distinct  int;
BEGIN
  IF p_target NOT IN ('origin', 'main_store') THEN
    RAISE EXCEPTION 'Destino de reversão inválido: %.', p_target USING ERRCODE = 'P0001';
  END IF;

  IF p_target = 'origin' THEN
    FOR v_row IN
      SELECT sic.component_product_variation_id AS pvid,
             sic.stock_location_id               AS loc,
             sic.quantity                        AS qty,
             sic.unit_cost                       AS unit_cost,
             cpv.product_id                      AS product_id,
             kpv.sku_variation                   AS kit_sku
      FROM sale_item_components sic
      JOIN product_variations cpv ON cpv.id = sic.component_product_variation_id
      JOIN product_variations kpv ON kpv.id = sic.kit_product_variation_id
      WHERE sic.sale_item_id = p_sale_item_id
        AND sic.company_id   = p_company_id
      ORDER BY sic.component_product_variation_id, sic.stock_location_id
    LOOP
      SELECT quantity INTO v_prev_qty
      FROM stock_balances
      WHERE product_variation_id = v_row.pvid AND stock_location_id = v_row.loc
      FOR UPDATE;
      v_prev_qty := COALESCE(v_prev_qty, 0);

      INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity, last_updated)
      VALUES (v_row.pvid, v_row.loc, v_row.qty, NOW())
      ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE
        SET quantity = stock_balances.quantity + v_row.qty, last_updated = NOW();

      INSERT INTO stock_movements (
        product_variation_id, product_id, type, quantity,
        previous_stock, new_stock, unit_cost, reference_id,
        company_id, source_location_id, movement_type, reference_type, created_by, notes
      )
      VALUES (
        v_row.pvid, v_row.product_id, 'return', v_row.qty,
        v_prev_qty, v_prev_qty + v_row.qty, v_row.unit_cost, p_sale_id::text,
        p_company_id, v_row.loc, p_movement_type, 'sale', p_user_id,
        'Componente do kit ' || v_row.kit_sku
      );
    END LOOP;
    RETURN;
  END IF;

  -- main_store: agrega por componente (a composição congelada é a mesma em
  -- todas as linhas de local do componente).
  v_loc := p_main_store_id;

  -- Sortido (kit_unit_index > 0): cada kit vendido tem a sua composição. Sem
  -- saber QUAL kit voltou, devolução parcial só é segura se todos forem iguais.
  SELECT COUNT(DISTINCT kit_unit_index) INTO v_units
  FROM sale_item_components
  WHERE sale_item_id = p_sale_item_id AND company_id = p_company_id AND kit_unit_index > 0;
  IF v_units > 0 AND p_kit_units IS NOT NULL AND p_kit_units < v_units THEN
    SELECT COUNT(DISTINCT comp) INTO v_distinct FROM (
      SELECT string_agg(component_product_variation_id || 'x' || q, ',' ORDER BY component_product_variation_id) AS comp
      FROM (SELECT kit_unit_index, component_product_variation_id, SUM(quantity) AS q
            FROM sale_item_components
            WHERE sale_item_id = p_sale_item_id AND company_id = p_company_id
            GROUP BY 1, 2) a
      GROUP BY kit_unit_index) b;
    IF v_distinct > 1 THEN
      RAISE EXCEPTION 'Kits sortidos deste item têm composições diferentes: a troca/devolução precisa incluir os % kits. Para devolver só parte, registre o ajuste de estoque e o reembolso manualmente.', v_units
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  FOR v_row IN
    SELECT sic.component_product_variation_id AS pvid,
           CASE WHEN v_units > 0 THEN
             CASE WHEN p_kit_units IS NULL OR p_kit_units >= v_units THEN SUM(sic.quantity)::int
                  ELSE (SUM(sic.quantity) / v_units * p_kit_units)::int END
           END                                  AS mix_qty,
           MAX(sic.quantity_per_kit)            AS qpk,
           MAX(sic.kit_quantity)                AS kit_qty,
           MAX(sic.unit_cost)                   AS unit_cost,
           MAX(cpv.product_id)                  AS product_id,
           MAX(kpv.sku_variation)               AS kit_sku
    FROM sale_item_components sic
    JOIN product_variations cpv ON cpv.id = sic.component_product_variation_id
    JOIN product_variations kpv ON kpv.id = sic.kit_product_variation_id
    WHERE sic.sale_item_id = p_sale_item_id
      AND sic.company_id   = p_company_id
    GROUP BY sic.component_product_variation_id
    ORDER BY sic.component_product_variation_id
  LOOP
    v_qty := COALESCE(v_row.mix_qty, v_row.qpk * COALESCE(p_kit_units, v_row.kit_qty));
    IF v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT quantity INTO v_prev_qty
    FROM stock_balances
    WHERE product_variation_id = v_row.pvid AND stock_location_id = v_loc
    FOR UPDATE;
    v_prev_qty := COALESCE(v_prev_qty, 0);

    INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity, last_updated)
    VALUES (v_row.pvid, v_loc, v_qty, NOW())
    ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE
      SET quantity = stock_balances.quantity + v_qty, last_updated = NOW();

    INSERT INTO stock_movements (
      product_variation_id, product_id, type, quantity,
      previous_stock, new_stock, unit_cost, reference_id,
      company_id, source_location_id, movement_type, reference_type, created_by, notes
    )
    VALUES (
      v_row.pvid, v_row.product_id, 'return', v_qty,
      v_prev_qty, v_prev_qty + v_qty, v_row.unit_cost, p_sale_id::text,
      p_company_id, v_loc, p_movement_type, 'sale', p_user_id,
      'Componente do kit ' || v_row.kit_sku
    );
  END LOOP;
END;
$$;


-- ─── 8. rpc_create_sale: corpo de 202609261100 + escolha/baixa do sortido ──
-- Mesma assinatura (CREATE OR REPLACE preserva os grants).

CREATE OR REPLACE FUNCTION public.rpc_create_sale(
  p_customer_id           int,
  p_seller_id             uuid,
  p_payment_method        payment_method,
  p_sale_origin           text,
  p_discount_amount       numeric,
  p_cashback_used         numeric,
  p_shipping_charged      numeric,
  p_notes                 text,
  p_items                 jsonb,
  p_system_user_id        uuid,
  p_card_fee              numeric  DEFAULT 0,
  p_surcharge_amount      numeric  DEFAULT 0,
  p_payments              jsonb    DEFAULT NULL,
  p_cash_session_id       bigint   DEFAULT NULL,
  p_stock_mode            text     DEFAULT 'main_store',
  p_responsible_seller_id int      DEFAULT NULL,
  p_delivery_recipient    jsonb    DEFAULT NULL,
  -- Modalidade COMERCIAL da venda — retail/wholesale (fundação varejo/
  -- atacado, 2026-08-31). Nunca inferida — sempre explícita do caller;
  -- default 'retail' cobre todo caller que ainda não sabe sobre esta
  -- dimensão (ex.: PDV atual, antes de ganhar o seletor).
  p_sale_type             text     DEFAULT 'retail',
  -- Canal/origem OPERACIONAL da venda — pos/manual/whatsapp/nuvemshop/
  -- wholesale_site. NULL = não classificado ainda (ver comentário da
  -- coluna sales.sales_channel).
  p_sales_channel         text     DEFAULT NULL,
  -- Fase 3 marketplace (2026-09-26): marketplace NÃO gera cashback da loja.
  -- DEFAULT true = comportamento de todos os canais existentes inalterado;
  -- só o importador de pedidos de canal passa false, explicitamente.
  p_earn_cashback         boolean  DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_id         int;
  v_sale_number     text;
  v_subtotal        numeric := 0;
  v_products_total  numeric;
  v_gross           numeric;
  v_total           numeric;
  v_eff_cashback    numeric;
  v_avail_credit    numeric;
  v_item            jsonb;
  v_pvid            int;
  v_qty             int;
  v_unit_price      numeric;
  v_unit_cost       numeric;
  v_discount        numeric;
  v_item_surcharge  numeric;
  v_list_price      numeric;
  v_current_qty     int;
  v_item_total      numeric;
  v_company_id      int;
  v_item_company    int;
  v_card_fee        numeric;
  v_surcharge       numeric;
  v_brazil_date     date;
  v_main_store_id   int;

  v_pmt             jsonb;
  v_pmt_method      payment_method;
  v_pmt_tendered    numeric;
  v_pmt_change      numeric;
  v_pmt_change_mth  text;
  v_pmt_net         numeric;
  v_pmt_install     int;
  v_pmt_brand       text;
  v_pmt_acquirer    text;
  v_pmt_fee         numeric;
  v_dominant_method payment_method;
  v_max_net         numeric := -1;

  v_online_loc      record;
  v_loc_qty         int;
  v_debit           int;
  v_remaining       int;

  v_is_anon         boolean;
  v_rate_pct        numeric;
  v_release_days    int;
  v_expiry_days     int;
  v_min_order       numeric;
  v_earn_amount     numeric;
  v_earn_status     cashback_status;
  v_earn_release    date;
  v_earn_expiry     date;

  v_recip_source_addr_id int;
  v_recip_addr           record;
  v_recip_cep             text;
  v_recip_logradouro      text;
  v_recip_numero          text;
  v_recip_complemento     text;
  v_recip_bairro          text;
  v_recip_municipio       text;
  v_recip_uf              text;
  v_recip_municipio_ibge  text;
  v_recip_ibge_source     text;

  -- Kits (202609231100)
  v_has_kit         boolean := false;
  v_kind            text;
  v_req             record;
  v_avail           int;
  v_sale_item_id    int;
  -- Sortido (202612231000)
  v_has_mix         boolean := false;
  v_line            int := 0;
  v_alloc           jsonb;
  v_mix             jsonb := '{}'::jsonb;
  v_reserved        jsonb := '{}'::jsonb;
BEGIN
  PERFORM set_config('app.stock_rpc', '1', true);

  IF p_stock_mode NOT IN ('main_store', 'online_priority') THEN
    RAISE EXCEPTION 'p_stock_mode inválido: %. Aceitos: main_store, online_priority.', p_stock_mode
      USING ERRCODE = 'P0001';
  END IF;

  IF p_sale_type NOT IN ('retail', 'wholesale') THEN
    RAISE EXCEPTION 'p_sale_type inválido: %. Aceitos: retail, wholesale.', p_sale_type
      USING ERRCODE = 'P0001';
  END IF;

  SELECT company_id INTO v_company_id FROM users WHERE id = p_system_user_id;

  IF v_company_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a empresa.' USING ERRCODE = 'P0001';
  END IF;

  IF p_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM customers WHERE id = p_customer_id AND company_id = v_company_id
  ) THEN
    RAISE EXCEPTION 'Cliente não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;

  IF p_responsible_seller_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sellers
    WHERE id = p_responsible_seller_id
      AND company_id = v_company_id
      AND active = TRUE
  ) THEN
    RAISE EXCEPTION 'Vendedor responsável inválido ou inativo.' USING ERRCODE = 'P0001';
  END IF;

  v_brazil_date := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

  IF p_stock_mode = 'main_store' THEN
    v_main_store_id := public.fn_main_store_id(v_company_id);
    IF v_main_store_id IS NULL THEN
      RAISE EXCEPTION 'Estoque Loja não configurado para esta empresa (company_id=%).',
        v_company_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Nenhum item na venda.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_pvid           := (v_item->>'product_variation_id')::int;
    v_qty            := (v_item->>'quantity')::int;
    v_unit_price     := (v_item->>'unit_price')::numeric;
    v_discount       := COALESCE((v_item->>'discount_amount')::numeric, 0);
    v_item_surcharge := COALESCE((v_item->>'surcharge_amount')::numeric, 0);

    SELECT p.company_id, p.product_kind INTO v_item_company, v_kind
    FROM product_variations pv JOIN products p ON p.id = pv.product_id
    WHERE pv.id = v_pvid;

    IF v_item_company IS DISTINCT FROM v_company_id THEN
      RAISE EXCEPTION 'Produto não pertence à empresa.' USING ERRCODE = 'P0001';
    END IF;

    IF v_kind = 'kit' THEN
      v_has_kit := true;
      IF COALESCE(v_qty, 0) <= 0 THEN
        RAISE EXCEPTION 'Quantidade inválida para o kit (variação #%).', v_pvid USING ERRCODE = 'P0001';
      END IF;
      IF public.fn_is_mixed_kit_variation(v_pvid) THEN
        v_has_mix := true;
      ELSIF NOT EXISTS (
        SELECT 1 FROM product_kit_components
        WHERE kit_product_variation_id = v_pvid AND company_id = v_company_id
      ) THEN
        RAISE EXCEPTION 'Kit sem composição (variação #%) não pode ser vendido.', v_pvid USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_subtotal := v_subtotal + ROUND(v_unit_price * v_qty - v_discount + v_item_surcharge, 2);
  END LOOP;

  v_card_fee       := COALESCE(p_card_fee, 0);
  v_surcharge      := COALESCE(p_surcharge_amount, 0);
  v_products_total := ROUND(v_subtotal - COALESCE(p_discount_amount, 0) + v_surcharge, 2);
  v_eff_cashback   := LEAST(COALESCE(p_cashback_used, 0), v_subtotal - COALESCE(p_discount_amount, 0));
  v_gross          := ROUND(v_subtotal - COALESCE(p_discount_amount, 0) + v_surcharge + COALESCE(p_shipping_charged, 0), 2);
  v_total          := ROUND(v_gross - v_eff_cashback, 2);

  IF v_eff_cashback > 0 THEN
    IF p_customer_id IS NULL THEN
      RAISE EXCEPTION 'Não é possível usar crédito em venda sem cliente identificado.'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT GREATEST(0,
      COALESCE(SUM(CASE
                     WHEN type = 'earn'
                      AND status = 'available'
                      AND amount > 0
                      AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
                     THEN amount ELSE 0 END), 0) -
      COALESCE(SUM(CASE WHEN type = 'use' THEN amount ELSE 0 END), 0)
    ) INTO v_avail_credit
    FROM cashback_transactions
    WHERE customer_id = p_customer_id
      AND company_id  = v_company_id;

    IF v_avail_credit < v_eff_cashback THEN
      RAISE EXCEPTION
        'Saldo de crédito insuficiente. Disponível: R$ %, solicitado: R$ %.',
        v_avail_credit, v_eff_cashback
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    FOR v_pmt IN SELECT value FROM jsonb_array_elements(p_payments) LOOP
      v_pmt_net := COALESCE((v_pmt->>'net_amount')::numeric, 0);
      IF v_pmt_net > v_max_net THEN
        v_max_net         := v_pmt_net;
        v_dominant_method := (v_pmt->>'method')::payment_method;
      END IF;
    END LOOP;
  END IF;

  IF v_has_kit THEN
    -- Kits: lock sobre o conjunto FÍSICO (componentes expandidos + itens
    -- standard), ordem determinística por (variação, local).
    -- Um único lock em ordem (variação, local) sobre tudo que PODE sair:
    -- requisitos fixos + todas as cores candidatas dos sortidos.
    PERFORM 1
    FROM stock_balances sb
    JOIN stock_locations sl ON sl.id = sb.stock_location_id
    WHERE sb.product_variation_id IN (
      SELECT r.product_variation_id FROM public.fn_resolve_stock_requirements(p_items) r
      UNION
      SELECT c.product_variation_id
      FROM jsonb_array_elements(p_items) i
      CROSS JOIN LATERAL public.fn_kit_mix_candidates(v_company_id, (i.value->>'product_variation_id')::int) c
    )
      AND sl.company_id = v_company_id
      AND CASE WHEN p_stock_mode = 'main_store' THEN sl.id = v_main_store_id ELSE sl.active END
    ORDER BY sb.product_variation_id ASC, sb.stock_location_id ASC
    FOR UPDATE OF sb;

    -- Validação de TODOS os requisitos (já sob lock) antes de qualquer baixa.
    FOR v_req IN SELECT * FROM public.fn_resolve_stock_requirements(p_items) LOOP
      v_avail := public.fn_physical_available_quantity(v_company_id, v_req.product_variation_id, p_stock_mode);
      IF v_avail < v_req.quantity THEN
        RAISE EXCEPTION
          'Estoque insuficiente para a variação % (inclui componentes de kits). Disponível: %, necessário: %.',
          (SELECT sku_variation FROM product_variations WHERE id = v_req.product_variation_id),
          v_avail, v_req.quantity
          USING ERRCODE = 'P0001';
      END IF;
    END LOOP;

    -- Sortidos: cores escolhidas agora, sob lock, para TODOS os itens do pedido
    -- juntos, descontando o que os itens fixos já vão consumir.
    IF v_has_mix THEN
      SELECT COALESCE(jsonb_object_agg(r.product_variation_id::text, r.quantity), '{}'::jsonb)
      INTO v_reserved FROM public.fn_resolve_stock_requirements(p_items) r;
      v_alloc := public.fn_mix_allocate_order(v_company_id, (
        SELECT jsonb_agg(jsonb_build_object('line', i.ord, 'variation_id', (i.value->>'product_variation_id')::int,
                                            'quantity', (i.value->>'quantity')::int) ORDER BY i.ord)
        FROM jsonb_array_elements(p_items) WITH ORDINALITY i(value, ord)
        WHERE public.fn_is_mixed_kit_variation((i.value->>'product_variation_id')::int)
      ), p_stock_mode, v_reserved);
      IF v_alloc IS NULL THEN
        RAISE EXCEPTION 'Estoque insuficiente para montar os kits sortidos deste pedido dentro das regras de cores.'
          USING ERRCODE = 'P0001';
      END IF;
      v_mix := v_alloc -> 'units';
    END IF;
  ELSIF p_stock_mode = 'main_store' THEN
    FOR v_pvid IN
      SELECT DISTINCT (value->>'product_variation_id')::int AS pvid
      FROM jsonb_array_elements(p_items) ORDER BY pvid
    LOOP
      PERFORM 1
      FROM stock_balances
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id
      FOR UPDATE;
    END LOOP;
  ELSE
    PERFORM 1
    FROM stock_balances sb
    JOIN stock_locations sl ON sl.id = sb.stock_location_id
    WHERE sb.product_variation_id IN (
      SELECT DISTINCT (value->>'product_variation_id')::int
      FROM jsonb_array_elements(p_items)
    )
      AND sl.company_id = v_company_id
      AND sl.active     = true
    ORDER BY sb.product_variation_id ASC, sb.stock_location_id ASC
    FOR UPDATE OF sb;
  END IF;

  INSERT INTO sales (
    customer_id, seller_id, status,
    subtotal, discount_amount, surcharge_amount, cashback_used, shipping_charged, total,
    products_total,
    payment_method, sale_origin, notes, sale_date, company_id, cash_session_id,
    responsible_seller_id, sale_type, sales_channel
  )
  VALUES (
    p_customer_id, p_seller_id, 'paid',
    ROUND(v_subtotal, 2), p_discount_amount, v_surcharge, p_cashback_used,
    p_shipping_charged, ROUND(v_total, 2),
    v_products_total,
    COALESCE(v_dominant_method, p_payment_method),
    NULLIF(p_sale_origin, '')::customer_origin,
    p_notes, v_brazil_date, v_company_id, p_cash_session_id,
    p_responsible_seller_id, p_sale_type, NULLIF(p_sales_channel, '')
  )
  RETURNING id, sale_number INTO v_sale_id, v_sale_number;

  IF v_eff_cashback > 0 AND p_customer_id IS NOT NULL THEN
    INSERT INTO cashback_transactions (
      customer_id, company_id, sale_id,
      type, amount, status,
      used_at, used_in_sale_id
    )
    VALUES (
      p_customer_id, v_company_id, v_sale_id,
      'use', v_eff_cashback, 'used',
      NOW(), v_sale_id
    );
  END IF;

  v_line := 0;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_line           := v_line + 1;
    v_pvid           := (v_item->>'product_variation_id')::int;
    v_qty            := (v_item->>'quantity')::int;
    v_unit_price     := (v_item->>'unit_price')::numeric;
    v_unit_cost      := (v_item->>'unit_cost')::numeric;
    v_discount       := COALESCE((v_item->>'discount_amount')::numeric, 0);
    v_item_surcharge := COALESCE((v_item->>'surcharge_amount')::numeric, 0);
    v_list_price     := NULLIF(v_item->>'list_price_snapshot', '')::numeric;
    v_item_total     := ROUND(v_unit_price * v_qty - v_discount + v_item_surcharge, 2);

    v_kind := NULL;
    IF v_has_kit THEN
      SELECT p.product_kind INTO v_kind
      FROM product_variations pv JOIN products p ON p.id = pv.product_id
      WHERE pv.id = v_pvid;

      IF v_kind = 'kit' THEN
        -- Custo autoritativo do kit = soma dos componentes (snapshot).
        SELECT ROUND(COALESCE(SUM(ROUND(COALESCE(cpv.cost_override, cp.base_cost, 0), 2) * kc.quantity), 0), 2)
        INTO v_unit_cost
        FROM product_kit_components kc
        JOIN product_variations cpv ON cpv.id = kc.component_product_variation_id
        JOIN products cp            ON cp.id  = cpv.product_id
        WHERE kc.kit_product_variation_id = v_pvid;

        IF v_mix ? v_line::text THEN
          SELECT ROUND(SUM(ROUND(COALESCE(cpv.cost_override, cp.base_cost, 0), 2) * (e.value->>'quantity')::int) / v_qty, 2)
          INTO v_unit_cost
          FROM jsonb_array_elements(v_mix -> v_line::text) u
          CROSS JOIN LATERAL jsonb_array_elements(u.value) e
          JOIN product_variations cpv ON cpv.id = (e.value->>'component_product_variation_id')::int
          JOIN products cp            ON cp.id  = cpv.product_id;
        END IF;
      END IF;
    END IF;

    INSERT INTO sale_items (
      sale_id, product_variation_id, quantity,
      unit_price, unit_cost, discount_amount, surcharge_amount, list_price_snapshot, total_price
    )
    VALUES (v_sale_id, v_pvid, v_qty, v_unit_price, v_unit_cost, v_discount, v_item_surcharge, v_list_price, v_item_total)
    RETURNING id INTO v_sale_item_id;

    IF v_mix ? v_line::text THEN
      PERFORM public._consume_mix_units(
        v_company_id, v_sale_id, v_sale_item_id, v_pvid, v_mix -> v_line::text,
        p_stock_mode, v_main_store_id, p_system_user_id
      );
      CONTINUE;
    END IF;

    IF v_kind = 'kit' THEN
      PERFORM public._consume_kit_components(
        v_company_id, v_sale_id, v_sale_item_id, v_pvid, v_qty,
        p_stock_mode, v_main_store_id, p_system_user_id
      );
      CONTINUE;
    END IF;

    IF p_stock_mode = 'main_store' THEN

      SELECT COALESCE(quantity, 0) INTO v_current_qty
      FROM stock_balances
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id;

      IF COALESCE(v_current_qty, 0) < v_qty THEN
        RAISE EXCEPTION
          'Produto sem saldo no Estoque Loja (variação #%). '
          'Disponível: %, solicitado: %. Transfira antes de vender.',
          v_pvid, COALESCE(v_current_qty, 0), v_qty
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE stock_balances
      SET quantity     = quantity - v_qty,
          last_updated = NOW()
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id;

      INSERT INTO stock_movements (
        product_variation_id, product_id, type, quantity,
        previous_stock, new_stock, unit_cost, reference_id, company_id,
        source_location_id, movement_type, reference_type, created_by
      )
      SELECT
        v_pvid, pv.product_id,
        'sale', -v_qty,
        v_current_qty, v_current_qty - v_qty,
        v_unit_cost, v_sale_id::text, v_company_id,
        v_main_store_id, 'sale', 'sale', p_system_user_id
      FROM product_variations pv WHERE pv.id = v_pvid;

    ELSE

      SELECT COALESCE(SUM(sb.quantity), 0) INTO v_current_qty
      FROM stock_balances sb
      JOIN stock_locations sl ON sl.id = sb.stock_location_id
      WHERE sb.product_variation_id = v_pvid
        AND sl.company_id = v_company_id
        AND sl.active     = true;

      IF v_current_qty < v_qty THEN
        RAISE EXCEPTION
          'Estoque total insuficiente para venda online (variação #%). '
          'Disponível: %, solicitado: %.',
          v_pvid, v_current_qty, v_qty
          USING ERRCODE = 'P0001';
      END IF;

      v_remaining := v_qty;

      FOR v_online_loc IN
        SELECT sl.id AS location_id, sl.priority
        FROM stock_locations sl
        JOIN stock_balances sb ON sb.stock_location_id = sl.id
                              AND sb.product_variation_id = v_pvid
        WHERE sl.company_id = v_company_id
          AND sl.active     = true
          AND sb.quantity   > 0
        ORDER BY sl.priority ASC, sl.id ASC
      LOOP
        EXIT WHEN v_remaining = 0;

        SELECT COALESCE(quantity, 0) INTO v_loc_qty
        FROM stock_balances
        WHERE product_variation_id = v_pvid
          AND stock_location_id    = v_online_loc.location_id;

        v_debit     := LEAST(v_remaining, v_loc_qty);
        v_remaining := v_remaining - v_debit;

        UPDATE stock_balances
        SET quantity     = quantity - v_debit,
            last_updated = NOW()
        WHERE product_variation_id = v_pvid
          AND stock_location_id    = v_online_loc.location_id;

        INSERT INTO stock_movements (
          product_variation_id, product_id, type, quantity,
          previous_stock, new_stock, unit_cost, reference_id, company_id,
          source_location_id, movement_type, reference_type, created_by
        )
        SELECT
          v_pvid, pv.product_id,
          'sale', -v_debit,
          v_loc_qty, v_loc_qty - v_debit,
          v_unit_cost, v_sale_id::text, v_company_id,
          v_online_loc.location_id, 'sale', 'online_order', p_system_user_id
        FROM product_variations pv WHERE pv.id = v_pvid;

      END LOOP;

      IF v_remaining > 0 THEN
        RAISE EXCEPTION
          'Erro interno: não foi possível debitar % unidades restantes da variação #%.',
          v_remaining, v_pvid
          USING ERRCODE = 'P0001';
      END IF;

    END IF;

  END LOOP;

  IF v_total > 0 THEN
    INSERT INTO finance_entries (
      type, category, description, amount, reference_date, sale_id, created_by, company_id
    )
    VALUES (
      'income', 'sale', 'Venda ' || v_sale_number,
      v_total, v_brazil_date, v_sale_id, p_system_user_id, v_company_id
    );
  END IF;

  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    FOR v_pmt IN SELECT value FROM jsonb_array_elements(p_payments) LOOP
      v_pmt_method     := (v_pmt->>'method')::payment_method;
      v_pmt_tendered   := COALESCE((v_pmt->>'amount_tendered')::numeric, 0);
      v_pmt_change     := COALESCE((v_pmt->>'change_amount')::numeric, 0);
      v_pmt_change_mth := v_pmt->>'change_method';
      v_pmt_net        := COALESCE((v_pmt->>'net_amount')::numeric, 0);
      v_pmt_install    := COALESCE((v_pmt->>'installments')::int, 1);
      v_pmt_brand      := v_pmt->>'card_brand';
      v_pmt_acquirer   := v_pmt->>'acquirer';
      v_pmt_fee        := COALESCE((v_pmt->>'fee_amount')::numeric, ROUND(v_pmt_net * v_card_fee / 100, 2));

      INSERT INTO sale_payments (
        sale_id, company_id, method,
        amount_tendered, change_amount, change_method,
        net_amount, installments, card_brand, acquirer, fee_amount
      )
      VALUES (
        v_sale_id, v_company_id, v_pmt_method,
        v_pmt_tendered, v_pmt_change,
        v_pmt_change_mth::payment_method,
        v_pmt_net, v_pmt_install, v_pmt_brand, v_pmt_acquirer, v_pmt_fee
      );
    END LOOP;
  END IF;

  IF COALESCE(p_earn_cashback, true) AND COALESCE(p_cashback_used, 0) = 0 AND p_customer_id IS NOT NULL THEN
    SELECT is_anonymous INTO v_is_anon
    FROM customers WHERE id = p_customer_id;

    IF NOT COALESCE(v_is_anon, false) THEN
      SELECT rate_pct, release_days, expiry_days, min_order_value
      INTO v_rate_pct, v_release_days, v_expiry_days, v_min_order
      FROM cashback_config
      WHERE company_id = v_company_id AND active = true
      LIMIT 1;

      IF FOUND AND v_total >= COALESCE(v_min_order, 0) THEN
        v_earn_amount  := ROUND(v_total * v_rate_pct / 100.0, 2);

        IF v_earn_amount > 0 THEN
          v_release_days := COALESCE(v_release_days, 0);
          v_expiry_days  := COALESCE(v_expiry_days, 0);
          v_earn_release := v_brazil_date + v_release_days;
          v_earn_status  := CASE WHEN v_release_days = 0
                                 THEN 'available'::cashback_status
                                 ELSE 'pending'::cashback_status END;
          v_earn_expiry  := CASE WHEN v_expiry_days > 0
                                 THEN v_earn_release + v_expiry_days
                                 ELSE NULL END;

          INSERT INTO cashback_transactions (
            customer_id, company_id, sale_id,
            type, amount, status,
            release_date, expiry_date
          )
          VALUES (
            p_customer_id, v_company_id, v_sale_id,
            'earn', v_earn_amount, v_earn_status,
            v_earn_release, v_earn_expiry
          );
        END IF;
      END IF;
    END IF;
  END IF;

  IF p_delivery_recipient IS NOT NULL THEN
    v_recip_source_addr_id := NULLIF(p_delivery_recipient->>'customer_address_id', '')::int;

    IF v_recip_source_addr_id IS NOT NULL THEN
      SELECT cep, street, number, complement, neighborhood, city, state, municipio_ibge, ibge_source
      INTO v_recip_addr
      FROM customer_addresses
      WHERE id = v_recip_source_addr_id
        AND customer_id = p_customer_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Endereço de entrega selecionado não encontrado para este cliente.' USING ERRCODE = 'P0001';
      END IF;

      v_recip_cep            := v_recip_addr.cep;
      v_recip_logradouro     := v_recip_addr.street;
      v_recip_numero         := v_recip_addr.number;
      v_recip_complemento    := v_recip_addr.complement;
      v_recip_bairro         := v_recip_addr.neighborhood;
      v_recip_municipio      := v_recip_addr.city;
      v_recip_uf              := v_recip_addr.state;
      v_recip_municipio_ibge  := v_recip_addr.municipio_ibge;
      v_recip_ibge_source     := v_recip_addr.ibge_source;

    ELSE
      v_recip_cep            := p_delivery_recipient->>'cep';
      v_recip_logradouro     := p_delivery_recipient->>'logradouro';
      v_recip_numero         := p_delivery_recipient->>'numero';
      v_recip_complemento    := p_delivery_recipient->>'complemento';
      v_recip_bairro         := p_delivery_recipient->>'bairro';
      v_recip_municipio      := p_delivery_recipient->>'municipio';
      v_recip_uf              := UPPER(p_delivery_recipient->>'uf');
      v_recip_municipio_ibge  := NULLIF(p_delivery_recipient->>'municipio_ibge', '');
      v_recip_ibge_source     := NULLIF(p_delivery_recipient->>'ibge_source', '');

      IF COALESCE((p_delivery_recipient->>'save_as_customer_address')::boolean, false) THEN
        IF p_customer_id IS NULL THEN
          RAISE EXCEPTION 'Não é possível salvar endereço reutilizável sem cliente identificado.' USING ERRCODE = 'P0001';
        END IF;

        INSERT INTO customer_addresses (
          customer_id, cep, street, number, complement, neighborhood, city, state,
          municipio_ibge, ibge_source
        )
        VALUES (
          p_customer_id, v_recip_cep, v_recip_logradouro, v_recip_numero, v_recip_complemento,
          v_recip_bairro, v_recip_municipio, v_recip_uf, v_recip_municipio_ibge, v_recip_ibge_source
        )
        RETURNING id INTO v_recip_source_addr_id;
      END IF;
    END IF;

    INSERT INTO sale_recipients (
      sale_id, company_id, source_address_id,
      nome, cpf, cnpj, telefone,
      cep, logradouro, numero, complemento, bairro, municipio, municipio_ibge, uf, ibge_source
    )
    VALUES (
      v_sale_id, v_company_id, v_recip_source_addr_id,
      p_delivery_recipient->>'nome',
      NULLIF(p_delivery_recipient->>'cpf', ''),
      NULLIF(p_delivery_recipient->>'cnpj', ''),
      NULLIF(p_delivery_recipient->>'telefone', ''),
      v_recip_cep, v_recip_logradouro, v_recip_numero, v_recip_complemento,
      v_recip_bairro, v_recip_municipio, v_recip_municipio_ibge, v_recip_uf, v_recip_ibge_source
    );
  END IF;

  -- ─── Evento de domínio (Fase 2 — Integration Foundation) ─────────────────
  -- ÚNICA mudança funcional deste bloco em relação à versão vigente: o
  -- payload ganha sale_type/sales_channel — consumidores futuros (fiscal,
  -- BI, integrações) precisam saber a modalidade/canal sem consultar a
  -- tabela sales de novo. Retrocompatível: apenas 2 chaves novas somadas
  -- ao objeto JSON existente, nenhuma removida/renomeada.
  INSERT INTO integration_outbox (
    company_id, event_id, event_type, aggregate_type, aggregate_id, payload
  )
  VALUES (
    v_company_id,
    'sale:' || v_sale_id || ':completed',
    'sale.completed',
    'sale',
    v_sale_id::text,
    jsonb_build_object(
      'sale_id',         v_sale_id,
      'sale_number',     v_sale_number,
      'customer_id',     p_customer_id,
      'total',           ROUND(v_total, 2),
      'payment_method',  COALESCE(v_dominant_method, p_payment_method),
      'sale_date',       v_brazil_date,
      'sale_type',       p_sale_type,
      'sales_channel',   p_sales_channel
    )
  );

  RETURN jsonb_build_object(
    'id',          v_sale_id,
    'sale_number', v_sale_number,
    'total',       ROUND(v_total, 2)
  );
END;
$$;

-- ─── 9. Privilégios — deny-by-default ──────────────────────────────────────
REVOKE ALL ON FUNCTION public.fn_is_mixed_kit_variation(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_is_mixed_kit_variation(int) TO service_role;
REVOKE ALL ON FUNCTION public.fn_kit_mix_candidates(int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_kit_mix_candidates(int, int) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_color_stock(int, int, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_color_stock(int, int, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_feasible(int[], int, int, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_feasible(int[], int, int, int, int) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_capacity(int[], int, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_capacity(int[], int, int, int) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_feasible_multi(int[], int[], int[], int[], int[], bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_feasible_multi(int[], int[], int[], int[], int[], bigint[]) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_plan_multi(int[], int[], int[], int[], int[], int[], bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_plan_multi(int[], int[], int[], int[], int[], int[], bigint[]) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mix_allocate_order(int, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mix_allocate_order(int, jsonb, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_simulate_mix_kit(int, int, int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_simulate_mix_kit(int, int, int, text) TO service_role;
REVOKE ALL ON FUNCTION public._consume_mix_units(int, int, int, int, jsonb, text, int, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._consume_mix_units(int, int, int, int, jsonb, text, int, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_enqueue_mix_dependents(int, bigint, text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_enqueue_mix_dependents(int, bigint, text, int) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_create_family_kit(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_family_kit(uuid, jsonb, jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_update_mix_kit_rules(uuid, int, int, int, int, int[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_mix_kit_rules(uuid, int, int, int, int, int[], text) TO service_role;
ALTER TABLE public.kit_specs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kit_specs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.kit_specs TO service_role;
ALTER TABLE public.kit_mix_defaults ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kit_mix_defaults FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.kit_mix_defaults TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
