# Validação complementar de produção — Marketplace (23/12/2026)

Complementa [AUDITORIA](AUDITORIA_ERP_MARKETPLACE.md), [MAPA](MAPA_TECNICO_ERP_MARKETPLACE.md) e [CONTEXTO](CONTEXTO_IMPLEMENTACAO_MARKETPLACE.md). Nada foi implementado, migrado, publicado ou commitado.

## 1. Resumo (atualizado com os resultados de produção de 23/12, à noite)

1. **Segurança: crítico e não corrigido.** A chave pública (`anon`) tem permissão para ler e alterar 46 tabelas, ler 22 views e executar funções que movimentam estoque (§6).
2. **Jobs do marketplace não estão rodando.** Só há 2 agendamentos no banco, e as filas estão paradas (§7). **Não ative sem tratar o acúmulo.**
3. **Migrations:** as do marketplace estão aplicadas. Cancelamento parcial e Shopee não.
4. **Conta ML conectada é de teste**, com 4 anúncios Clássicos de 1 produto. A conta real não está conectada.
5. **Dados:** cor e tamanho em 100% das 1.498 variações ativas; nenhum custo zero; só 78 de 670 produtos em família; nenhum kit.
6. **Estoque:** B5 não encontrou divergência entre saldo e último movimento.
7. **Conta de teste:** usa User Products, não tem multiorigem nem Mercado Envios; tarifa estimada a R$ 39,90 de 14% (Clássico) e 19% (Premium).

## 2. Consultas executadas

| Consulta (GET, sem autenticação, em `api.mercadolibre.com`) | Resultado |
|---|---|
| `sites/MLB/domain_discovery/search?q=` calcinha, calcinha feminina, kit calcinhas, calcinha invisivel | 200 |
| `categories/MLB4954` e `/attributes`; `categories/MLB420320` | 200 |
| `categories/MLB4954/sale_terms`, `/technical_specs/input`; `sites/MLB/listing_types`, `/listing_prices`; `domains/MLB-PANTIES/technical_specs`; `catalog_domains/MLB-PANTIES` | 403 (pedem token) |
| Página de fotos de moda íntima (global-selling) | 403 |

Os blocos SQL foram testados só num Postgres local descartável, com tabelas vazias de teste: validam sintaxe, não o seu schema. O script do §5 foi testado com respostas simuladas e depois executado por você.

## 3. Categoria

### 3.1 Confirmado pela API (23/12/2026)

- **MLB4954** — Calçados, Roupas e Bolsas › Moda Íntima e Lingerie › Roupa Intima › Lingerie › Calcinhas (domínio `MLB-PANTIES`), publicação habilitada. Descartadas: MLB2785 (domínio erótico), MLB420320 (gestante).
- Limites: título **60** caracteres; **12** fotos por anúncio, **10** por variação; **100** variações; preço mínimo **R$ 8**; só produto novo.

| Atributo | Situação | Observação |
|---|---|---|
| `BRAND`, `MODEL` | obrigatórios | texto livre |
| `GENDER` | obrigatório | exige modelo de tabela de medidas (`grid_template_required`) |
| `COLOR` | obrigatório, permite variação, define foto | 51 valores sugeridos; **não há "Sortido" nem "Multicolorido"** entre eles |
| `SIZE` | obrigatório, permite variação | sugeridos: PP, P, M, G, GG, XXG, XXXG |
| `PANTY_TYPE` | obrigatório | inclui "Sem costura", "Tanga", "Biquíni", "Hotpant" |
| `PANTY_RISE` | obrigatório para catálogo | Alta, Média, Baixa |
| `MAIN_COLOR` | derivado de variação | lista fechada, **inclui "Multicolorido"** |
| `PANTIES_NUMBER_BY_PACK` | opcional | "Quantidade de calcinhas por kit" |
| `IS_KIT` | oculto | Sim/Não |
| `GTIN` / `EMPTY_GTIN_REASON` | condicionais | motivo "O produto é um kit ou pack" existe |
| `SIZE_GRID_ID`, `SIZE_GRID_ROW_ID` | presentes | tabela de medidas |
| `SALE_FORMAT`, `UNITS_PER_PACK` | **não existem nesta categoria** | usar `PANTIES_NUMBER_BY_PACK` |

O ERP só sugere `BRAND`, `MODEL`, `COLOR` e `SIZE`; `GENDER`, `PANTY_TYPE` e a quantidade do kit precisam ser preenchidos por anúncio.

### 3.2 Formatos pedidos

| Formato | Situação |
|---|---|
| Unidade e kits 2, 3, 4, 5, 6, 7, 10 como anúncio próprio (kit montado no ERP) | A categoria tem campo de quantidade e nada na API limita esses números. Aceitação real **não confirmada**: depende de validação/publicação em conta de teste. |
| Kit virtual nativo do ML | Fontes não oficiais e resumos de busca indicam 2 a 6 produtos, até 10 unidades cada. **Não confirmado**; não basear o plano nele. |
| Cor única | Compatível com `COLOR`. |
| Combinação fixa | `COLOR` aceita texto, mas não sei se valor composto ("Preto/Nude") passa na validação. **Não confirmado.** |
| Cores sortidas | Há anúncios de kits sortidos no site, o que não prova que a regra permita. `MAIN_COLOR` tem "Multicolorido"; o tratamento de `COLOR` para sortido **não está confirmado**. |

### 3.3 Não confirmado (regras)

- **Imagens de moda íntima:** página específica recusada. Resumos de busca citam capa com modelo, manequim invisível ou só o produto, fundo claro e liso, sem marca d'água nem contato.
- **Duplicidade, agrupamento (User Products) e Clássico × Premium:** só resumos de terceiros; confirmar na Central de Ajuda. Kits de quantidades diferentes *provavelmente* contam como produtos distintos (inferência).
- **Tabela de medidas obrigatória** na prática: a ficha referencia `SIZE_GRID`, mas a obrigatoriedade só se confirma na publicação. Tarifas e tipos da conta de teste estão no §5.

## 4. Consultas ao banco

**Executadas por você em 23/12:** B1 a B4 (abaixo, mantidas para repetir). Resultados nos §6, §7 e §9.

### 4.1 Resultados de dados (B3)

| Tema | Resultado |
|---|---|
| Kits | 0 produtos, 0 componentes, 0 vendas com componentes |
| Famílias | 13 grupos; 78 de 670 produtos ativos (12%) |
| Cor e tamanho | 1.498 de 1.498 variações ativas |
| Custo zero | 0 |
| Saldos | 1.440 linhas, nenhuma negativa, nenhuma sem movimento |
| Tabela antiga `stock` × `stock_balances` | **809 divergem** |
| Saldo × último movimento | **0 divergências** (B5). Os 37 indícios do B3 eram falsos: a consulta ignorava o local de destino das entradas |
| Anúncios | 4 ativos, `gold_special`, MLB4954, 1 produto; nunca reconciliados |
| IDs externos guardados | `family_id`, `family_name`, `user_product_id` |
| Pedidos | 1, de teste, cancelado |

Famílias existentes: Invisible High, Invisible Low, Invisible Low Fio, Invisible Renda, Pérola Trás, Poliamida Renda, Pós Parto, Renda Laço, Renda Lateral, Renda Superior, Rendinha Superior, Tanga Renda Fio, Baby Doll Tricot Rendado. Das famílias que você citou, **não aparecem Canelada nem Canelada Fio**; confirmar se "Pala Alta" é a "Invisible High" e se existe a versão fio.

A divergência com a tabela antiga confirma um risco da auditoria: a trava de exclusão de produto, outras leituras em `produtos.service.ts` e `api/produtos/[id]`, e o custo no webhook da Nuvemshop ainda consultam `stock`.

### 4.2 B5 (executada em 23/12; 0 divergentes, 0 não comparáveis)

```sql
-- B5 | ESTOQUE: saldo x último movimento de cada local (corrige a comparação do B3)
WITH toques AS (
  SELECT product_variation_id id, source_location_id loc, new_stock, movement_type, created_at, id mid FROM public.stock_movements WHERE source_location_id IS NOT NULL
  UNION ALL
  SELECT product_variation_id, destination_location_id, new_stock, movement_type, created_at, id FROM public.stock_movements WHERE destination_location_id IS NOT NULL AND source_location_id IS NULL
  UNION ALL
  SELECT product_variation_id, destination_location_id, NULL, movement_type, created_at, id FROM public.stock_movements WHERE destination_location_id IS NOT NULL AND source_location_id IS NOT NULL
), ult AS (SELECT DISTINCT ON (id,loc) * FROM toques ORDER BY id, loc, created_at DESC, mid DESC),
dif AS (SELECT b.product_variation_id v, b.stock_location_id l, b.quantity saldo, u.new_stock ultimo, u.movement_type tipo, u.created_at mov, b.last_updated
  FROM public.stock_balances b JOIN ult u ON u.id=b.product_variation_id AND u.loc=b.stock_location_id WHERE u.new_stock IS NOT NULL AND b.quantity<>u.new_stock)
SELECT jsonb_pretty(jsonb_build_object('bloco','B5',
  'divergentes',(SELECT count(*) FROM dif),
  'nao_comparaveis_ultimo_foi_entrada_de_transferencia',(SELECT count(*) FROM ult WHERE new_stock IS NULL),
  'detalhe',(SELECT jsonb_agg(x) FROM (SELECT d.*, pv.sku_variation sku FROM dif d JOIN public.product_variations pv ON pv.id=d.v ORDER BY abs(d.saldo-d.ultimo) DESC LIMIT 40) x))) AS b5;
```

### Bloco B1

```sql
-- B1 | SCHEMA (tabelas, colunas, funções, triggers, constraints, migrations)
WITH alvo(t) AS (SELECT unnest(ARRAY['products','product_variations','product_variation_attributes','variation_types','variation_values','product_kit_components','sale_item_components','product_color_groups','stock','stock_balances','stock_movements','stock_locations','stock_availability_changes','sales','sale_items','sale_adjustments','company_integrations','integration_secrets','integration_outbox','inbound_events','channel_listings','channel_listing_items','channel_orders','produto_map']))
SELECT jsonb_pretty(jsonb_build_object(
 'bloco','B1','agora',now(),
 'tabelas',(SELECT jsonb_object_agg(a.t,(SELECT string_agg(c.column_name,',' ORDER BY c.ordinal_position) FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=a.t)) FROM alvo a),
 'funcoes',(SELECT jsonb_agg(p.oid::regprocedure::text ORDER BY 1) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
   AND p.proname ~* '(stock|sale|kit|channel|availab|listing|order|cancel|return|exchange|inbound|outbox|integration|settle|color)'),
 'triggers',(SELECT jsonb_agg(c.relname||' | '||t.tgname||' | '||t.tgfoid::regproc::text||CASE WHEN t.tgenabled='D' THEN ' | DESLIGADO' ELSE '' END ORDER BY c.relname,t.tgname)
   FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN alvo a ON a.t=c.relname WHERE NOT t.tgisinternal AND c.relnamespace='public'::regnamespace),
 'constraints',(SELECT jsonb_agg(c.relname||' | '||k.conname||' | '||pg_get_constraintdef(k.oid) ORDER BY c.relname,k.conname)
   FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN alvo a ON a.t=c.relname WHERE c.relnamespace='public'::regnamespace AND k.contype IN ('c','u','f','x')),
 'indices_unicos',(SELECT jsonb_agg(indexdef ORDER BY indexname) FROM pg_indexes i JOIN alvo a ON a.t=i.tablename WHERE schemaname='public' AND indexdef ILIKE 'CREATE UNIQUE%'),
 'migrations',jsonb_build_object(
   'historico_cli',to_regclass('supabase_migrations.schema_migrations')::text,
   'kits_202609231000',to_regclass('public.product_kit_components') IS NOT NULL,
   'ml_oauth_202609241000',EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='company_integrations' AND column_name='refresh_lease_until'),
   'anuncios_202609251000',to_regclass('public.channel_listings') IS NOT NULL,
   'pedidos_202609261100',to_regclass('public.channel_orders') IS NOT NULL,
   'reconciliacao_202609271000',EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='channel_listings' AND column_name='last_reconciled_at'),
   'shopee_202609281000',EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.company_integrations') AND pg_get_constraintdef(oid) ILIKE '%shopee%'),
   'familias_202610091300',to_regclass('public.product_color_groups') IS NOT NULL,
   'agendado_202611181000',EXISTS(SELECT 1 FROM pg_constraint WHERE conname='fe_scheduled_requires_payment_plan'),
   'cancel_parcial_202611231000',to_regclass('public.sale_adjustments') IS NOT NULL)
)) AS b1;
```

### Bloco B2

```sql
-- B2 | SEGURANÇA (RLS, grants, SECURITY DEFINER, policies, views, buckets)
WITH t AS (SELECT c.oid,c.relname,c.relkind,c.relrowsecurity rls,c.reloptions FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m')),
g AS (SELECT t.*, r.papel, concat(
   CASE WHEN has_table_privilege(r.papel,t.oid,'SELECT') THEN 's' END, CASE WHEN has_table_privilege(r.papel,t.oid,'INSERT') THEN 'i' END,
   CASE WHEN has_table_privilege(r.papel,t.oid,'UPDATE') THEN 'u' END, CASE WHEN has_table_privilege(r.papel,t.oid,'DELETE') THEN 'd' END) p
 FROM t CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role')) r(papel))
SELECT jsonb_pretty(jsonb_build_object(
 'bloco','B2',
 'tabelas_total',(SELECT count(*) FROM t WHERE relkind IN ('r','p')),
 'sem_rls',(SELECT count(*) FROM t WHERE relkind IN ('r','p') AND NOT rls),
 'expostas (tabela|rls|anon|auth|service)',(SELECT jsonb_agg(x ORDER BY x) FROM (
   SELECT relname||'|'||bool_or(rls)||'|'||max(p) FILTER (WHERE papel='anon')||'|'||max(p) FILTER (WHERE papel='authenticated')||'|'||max(p) FILTER (WHERE papel='service_role') x
   FROM g WHERE relkind IN ('r','p') GROUP BY relname HAVING NOT bool_or(rls) OR max(p) FILTER (WHERE papel='anon')<>'') q),
 'views_legiveis (nome|anon|auth|opcoes)',(SELECT jsonb_agg(x ORDER BY x) FROM (
   SELECT relname||'|'||max(p) FILTER (WHERE papel='anon')||'|'||max(p) FILTER (WHERE papel='authenticated')||'|'||coalesce(max(array_to_string(reloptions,',')),'') x
   FROM g WHERE relkind IN ('v','m') GROUP BY relname HAVING max(p) FILTER (WHERE papel IN ('anon','authenticated'))<>'') q),
 'security_definer (funcao|anon|auth|search_path|escreve)',(SELECT jsonb_agg(p.oid::regprocedure::text
     ||'|'||has_function_privilege('anon',p.oid,'EXECUTE')||'|'||has_function_privilege('authenticated',p.oid,'EXECUTE')
     ||'|'||coalesce(array_to_string(p.proconfig,',') ILIKE '%search_path%',false)
     ||'|'||(p.prosrc ~* '(insert\s+into|update\s+[a-z_."]+\s+set|delete\s+from)') ORDER BY 1)
   FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prosecdef AND p.prorettype<>'trigger'::regtype),
 'policies',(SELECT jsonb_agg(tablename||'|'||policyname||'|'||cmd||'|'||roles::text||'|using='||coalesce(left(qual,120),'-')||'|check='||coalesce(left(with_check,120),'-') ORDER BY tablename,policyname) FROM pg_policies WHERE schemaname IN ('public','storage')),
 'default_privileges',(SELECT jsonb_agg(pg_get_userbyid(defaclrole)||'|'||defaclnamespace::regnamespace::text||'|'||defaclobjtype::text||'|'||defaclacl::text) FROM pg_default_acl),
 'empresas',(SELECT count(*) FROM public.companies),
 'buckets',(SELECT jsonb_agg(id||'|publico='||public ORDER BY id) FROM storage.buckets)
)) AS b2;
```

### Bloco B3

```sql
-- B3 | DADOS (kits, famílias, atributos, custo, estoque, filas, anúncios, pedidos). Sem dados pessoais nem tokens.
WITH var AS (SELECT v.id, v.cost_override, p.base_cost, p.id product_id, p.color_group_id, p.product_kind FROM public.product_variations v JOIN public.products p ON p.id=v.product_id WHERE v.active AND p.active),
attr AS (SELECT a.product_variation_id id, lower(t.slug) slug FROM public.product_variation_attributes a JOIN public.variation_types t ON t.id=a.variation_type_id),
bal AS (SELECT product_variation_id id, stock_location_id loc, quantity q FROM public.stock_balances),
ult AS (SELECT DISTINCT ON (product_variation_id, source_location_id) product_variation_id id, source_location_id loc, new_stock FROM public.stock_movements
        WHERE source_location_id IS NOT NULL AND coalesce(movement_type,'')<>'transfer' ORDER BY product_variation_id, source_location_id, created_at DESC, id DESC)
SELECT jsonb_pretty(jsonb_build_object(
 'bloco','B3',
 'kits',(SELECT jsonb_build_object('produtos_kit',(SELECT count(*) FROM public.products WHERE product_kind='kit'),
    'variacoes_kit_ativas',(SELECT count(*) FROM var WHERE product_kind='kit'),'linhas_componentes',(SELECT count(*) FROM public.product_kit_components),
    'variacoes_kit_sem_componente',(SELECT count(*) FROM var WHERE product_kind='kit' AND id NOT IN (SELECT kit_product_variation_id FROM public.product_kit_components)),
    'vendas_com_componentes',(SELECT count(DISTINCT sale_id) FROM public.sale_item_components))),
 'familias',(SELECT jsonb_build_object('grupos',(SELECT count(*) FROM public.product_color_groups),
    'produtos_ativos_total',(SELECT count(*) FROM public.products WHERE active AND product_kind='standard'),
    'produtos_ativos_agrupados',(SELECT count(*) FROM public.products WHERE active AND color_group_id IS NOT NULL),
    'detalhe',(SELECT jsonb_agg(x) FROM (SELECT g.name, count(DISTINCT v.product_id) produtos, count(DISTINCT v.id) variacoes
        FROM public.product_color_groups g LEFT JOIN var v ON v.color_group_id=g.id GROUP BY g.id,g.name ORDER BY g.name) x))),
 'atributos',(SELECT jsonb_build_object('variacoes_ativas',count(*),
    'com_cor',count(*) FILTER (WHERE EXISTS(SELECT 1 FROM attr a WHERE a.id=var.id AND a.slug IN ('cor','color'))),
    'com_tamanho',count(*) FILTER (WHERE EXISTS(SELECT 1 FROM attr a WHERE a.id=var.id AND a.slug IN ('tamanho','size'))),
    'custo_zero',count(*) FILTER (WHERE product_kind='standard' AND coalesce(cost_override,base_cost,0)=0),
    'custo_zero_com_saldo',count(*) FILTER (WHERE product_kind='standard' AND coalesce(cost_override,base_cost,0)=0 AND id IN (SELECT id FROM bal WHERE q>0))) FROM var),
 'tipos_de_variacao',(SELECT jsonb_agg(slug ORDER BY slug) FROM public.variation_types),
 'estoque',jsonb_build_object(
    'linhas_saldo',(SELECT count(*) FROM bal),'saldos_negativos',(SELECT count(*) FROM bal WHERE q<0),
    'saldo_sem_movimento',(SELECT count(*) FROM bal b WHERE q>0 AND NOT EXISTS(SELECT 1 FROM public.stock_movements m WHERE m.product_variation_id=b.id)),
    'indicio_saldo_difere_do_ultimo_movimento',(SELECT count(*) FROM bal b JOIN ult u USING (id,loc) WHERE b.q<>u.new_stock),
    'amostra_diferencas (variacao,local,saldo,ultimo)',(SELECT jsonb_agg(x) FROM (SELECT jsonb_build_array(b.id,b.loc,b.q,u.new_stock) x FROM bal b JOIN ult u USING (id,loc) WHERE b.q<>u.new_stock LIMIT 15) y),
    'legado_stock_difere_da_soma',(SELECT count(*) FROM public.stock s FULL JOIN (SELECT id, sum(q) q FROM bal GROUP BY id) b ON b.id=s.product_variation_id WHERE coalesce(s.quantity,0)<>coalesce(b.q,0))),
 'fila_disponibilidade',(SELECT jsonb_agg(x) FROM (SELECT status,count(*) n,min(created_at) mais_antigo,max(processed_at) ultimo_processado FROM public.stock_availability_changes GROUP BY status) x),
 'fila_outbox',(SELECT jsonb_agg(x) FROM (SELECT status,event_type,count(*) n,max(attempts) tentativas,min(created_at) mais_antigo,max(processed_at) ultimo_processado FROM public.integration_outbox GROUP BY 1,2) x),
 'fila_inbound',(SELECT jsonb_agg(x) FROM (SELECT provider,topic,status,count(*) n,min(created_at) mais_antigo,max(processed_at) ultimo_processado FROM public.inbound_events GROUP BY 1,2,3) x),
 'integracoes',(SELECT jsonb_agg(to_jsonb(i) - 'settings' - 'last_error' - 'created_by' - 'refresh_lease_owner'
    || jsonb_build_object('tem_erro',i.last_error IS NOT NULL,'site_id',i.settings->>'site_id','conta_de_teste',i.settings->>'is_test_user')) FROM public.company_integrations i),
 'anuncios',(SELECT jsonb_agg(x) FROM (SELECT provider,local_status,external_status,listing_type_id,external_category_id,stock_sync_pending,
    count(*) n, count(DISTINCT product_id) produtos, count(external_group_id) com_group_id, count(external_product_id) com_product_id, count(external_variant_id) com_variant_id,
    max(last_synced_at) ultima_sync, max(last_reconciled_at) ultima_reconciliacao FROM public.channel_listings GROUP BY 1,2,3,4,5,6) x),
 'chaves_de_ids_externos',(SELECT jsonb_agg(DISTINCT k) FROM public.channel_listings l, jsonb_object_keys(coalesce(l.external_ids,'{}'::jsonb)) k),
 'pedidos',(SELECT jsonb_agg(x) FROM (SELECT provider,processing_state,channel_status,is_test,count(*) n,count(sale_id) com_venda,max(created_at) ultimo FROM public.channel_orders GROUP BY 1,2,3,4) x)
)) AS b3;
```

### Bloco B4

```sql
-- B4 | JOBS (pg_cron). Não devolve o texto dos comandos (podem conter segredos).
SELECT jsonb_pretty(jsonb_build_object('bloco','B4',
 'jobs',(SELECT jsonb_agg(x) FROM (
   SELECT j.jobname, j.schedule, j.active, substring(j.command from '/api/jobs/[a-z/_-]+') rota, substring(j.command from 'fn_[a-z_]+') funcao,
     (SELECT count(*) FROM cron.job_run_details d WHERE d.jobid=j.jobid AND d.start_time>now()-interval '7 days') execucoes_7d,
     (SELECT count(*) FROM cron.job_run_details d WHERE d.jobid=j.jobid AND d.status<>'succeeded' AND d.start_time>now()-interval '7 days') falhas_7d,
     (SELECT max(d.start_time) FROM cron.job_run_details d WHERE d.jobid=j.jobid) ultima
   FROM cron.job j ORDER BY j.jobname) x)
)) AS b4;
-- Opcional (rodar separado): respostas HTTP recentes do pg_net, se a extensão existir.
-- SELECT status_code, count(*), max(created) FROM net._http_response GROUP BY 1;
```

## 5. Conta Mercado Livre

Script executado em 23/12, após renovar o token, na **conta de teste** (vendedor 3712586716). A conta real não está conectada e nada se sabe sobre ela.

| Item | Resultado |
|---|---|
| Tags | `user_product_seller`, `test_user`, `normal` |
| User Products | **sim** |
| Multiorigem (`warehouse_management`) | não |
| Pode anunciar | sim, sem pendências |
| Tipos em MLB4954 | Premium, Diamante, Clássico, Ouro, Prata, Bronze, Grátis (10 restantes) |
| Envio | apenas `custom` e `not_specified`: **sem Mercado Envios** |
| Tarifa estimada a R$ 39,90 | Clássico R$ 5,59 (14%); Premium R$ 7,58 (19%); taxa fixa retornada 0 |
| Tabela de medidas | a ficha da categoria referencia `SIZE_GRID` |
| Condições de venda | incluem `INVOICE`, garantia, prazo de fabricação, quantidade mínima e máxima |
| Anúncios | 4: MLB5286936843, MLB5286936759, MLB5286898461, MLB5286885411 |

Sem Mercado Envios, esta conta não serve para homologar etiqueta, rastreio, Flex ou Full. As tarifas são estimativas da API e não incluem frete.

**Não respondido:** elegibilidade para kit virtual nativo; detalhes dos 4 anúncios (a leitura em lote voltou vazia e o script não registrou o status HTTP). O banco mostra que guardam `family_id`, `family_name` e `user_product_id`.

<details><summary>Como repetir a coleta</summary>

Revalide ou renove o token no ERP e cole no console do container:

```bash
echo 'H4sIAAAAAAACE4VX23LjNhJ991cgKZVJVhjSdiapWClHZXtYs954PC5JM7WJx0VBZEtChiQYAJTtKPqa/ZT9se0GL6I1N79YaDT6htOnwTBkE5lDYYBlIEyl+JBNouvocsoKySZVyedcAwP2KrKS16ASnkp2LdYKAnbzv/9KpqCQa86M/ACFzwoSLRVf8+a3yEslcmAalgpSGRygQCrDNixRwA28hESUK1BizbZsoWTOnEKmMEzUU2mkc5DIQhsWsTNWKpmA1gEU60Z6eT5FufP6+uLF6Y8vWl09RyHXT0XC3JKblcfOfmWbA8bqbUW7D1wYtgCTrNzZYBMFN9F/pvHt24vrq8t48vb2/OJ8EsVvx9fbUIE24fo4HGzI1nbmY+Qr4CkoPcSfvBQf4GnIoqA7NonG764uo3j85jqKf4t+99l5ZVZSib+5EbIYstkFcAWKkePPntrOsB5bD8MWC+Z+owL5wWNmpeQDK+CBRUpJ5c66K/rX' > /tmp/m.b64
echo 'dHqLBlWgDTeV3s7opAK80oKp4E8tC9c72DYVSsFWFwvh1sU38Gh8tt6rFCaGKhfVYgEqoKtxo7vZ1c00ejU+n169ucGYL8fRdBK/Pp9MozFFHb8bbNbb2T0bjZjj+Myh4H564Xid0fmeyX4AH2unqL2PE9fhoL8/+fGn75dJjj4wTJ/NA13NuVL8yT3y2fGJRzbSQIOh4k/50u1pHJ/47ORnr1eiJiJ0mnDj3qVBVabotH+IDvhociEKnrnevRcYOTFKFEvXqcziZ2dXX7wk3aFMz10nkXnJi6dYYKdhcxAM9AjxvBaIozP4K8jrxsqorw41ZJCYM5H63bnUr+/VxzqBwgBiniSyKgxuoWNyKzMIMonBNE4SCRqr8+/JmxsEBcUpFk8uhRbkvHTdDUOrrOeB1S4QdASDL+3j38FCKkSPTVcwubA5Y20yDM91H62JxwaM7OwMu5QnRqzB8bwewu70fb9Os159Yo0gBaNHfZlIqViDjQhE' >> /tmp/m.b64
echo 'uj3cxdZKd5LtIcKCxFgnJI3Y0lNb2R7mUCteYy+j9VnXbNojeurXVEPO+pYc7xdSMKKogG27fOweZtQ0mKuDPrx10PO2wzhSCHViFLyOxpfnL99cX70bR/H57RUREPvnH+asjCn1MAxRc4eUOTIw5ut4gYIy4wm44fvwu0GIbdRroCWYHht2Df45MqRYvmPlHsl9lr9svjum6toJT2PIQ9bSEfanTJEla1ctHwXYa+jTtVEVVZZ5tpS7csrKclSBI6plp/6tzN4XhKzBhhS274sZhr4H97VvDSMjeLua4DRqs8byuE5YaUw0zMFpEZBDQAmwb9D8ydERwQFjwT5vFNmCZytZOX6XaXMCCUIkOESdy0z8hdBA2Hw7hjXPRMoVuYdHHIrf0iyNxrc4WBXOOoQLCtYycLCMn8RVhQGjByoiymwopMVtAAjqDBRifsiqwPapMNAsm58+o8hj81QCSbuFzwxfahLRf99eod1EbkqrxMS17VZh' >> /tmp/m.b64
echo 'FIgiyaoUdF2KPTUH+TGvMgSJEkvI4wdECVZJQ5zzgqMEHxqfMvUpPbTVwtTwOIXY4ByGT52mjZiiIfclljPmRVUkgtuwa/yNgkxoMwp4lskH1IIiBVLRja78WDVBS4hb7K3K8ITXGnWlaxn1AirDGjKscN0A9maMKKWmO21sIyR0KQskP0GEvAPerAHeYEP3tg3x0SQyPs8gphAQwfaO9AjbBJZSWaIbbPDRg9O981YqwMlVZ0NO8XUk5Bfd6JUoS7LeHQU9w2m2gsJ1VUv+bQPXqM6pGrQkCI6CvC4ONiEFmvR2OtGonjJZa4+ODFlmjyLsKDFa1hnWusbqGivzaMzYUdMmqnlGKFA5pslZUxPB91Jt5UD5UqnC3bmvJSlSDOmchn0gtP3v1ml5bNQk+DxQkXqsVxScDojeZ0EvRLLCtzEkBdICcw2fQ8bpmnJIkRK099Xw8eyKDmexLiHRoSgQfF/LxGD3Ta7+iOJX46uXw4/eADbg' >> /tmp/m.b64
echo '+onm9TqpO+F0le9NeUNT/s5Zyiy1oQie0QPPrpEHnHvvM5OlzoyYSIf4VA9bcON3ASJvZP+d/XAanB5+DPTDfifUYlO/bVs/j+jny3d2d3Tf3ZI9SDczM1yJBWdIHiLnCKjx4IdT//SIWQc+26+oRdECkFxyenYN2eMo2JP1lFIw2Mr6uVYjrJlix+36eK9Sz7sVy5brUOPETVajTOTCnJ0czTqANRyje6NIH7cokIZndl0DtORLLOUosPIG7t0mfucgdevdJ8f+DnFdsaTPqf41p3vB23BHaBpvqrHQGgj+lKJwHd/x2hu0GeANqIo+PVmKtNnLx007nN7ha7t5tNYPCfqK2Gz7T1WUBbtHKq3ap0cPVSTuLZHBnsOL9vdE9RhizAiTAe3bHz6+AHKRPcUFz620t+z2anvdwn8+WuvdPZGNliOJtiOgibgvaiNqqbYZ65hwQ+w7Fm6G/Bqxbr8HSMsu6i+Q5kapwkftU2BuB2zb/1v8' >> /tmp/m.b64
echo 'pvk/Hwh+OSUQAAA=' >> /tmp/m.b64
base64 -d < /tmp/m.b64 | gunzip > /tmp/ml-leitura.mjs
sha256sum /tmp/ml-leitura.mjs
```

```bash
node /tmp/ml-leitura.mjs
```

</details>

## 6. Segurança (B2)

126 tabelas, **46 sem RLS**, 2 empresas no mesmo banco. A chave `anon` é pública: vai no navegador (`NEXT_PUBLIC_SUPABASE_ANON_KEY`). O que segue vem das permissões declaradas; não testei chamadas reais.

| Exposição | Alcance |
|---|---|
| 46 tabelas sem RLS | `anon` pode ler, inserir, alterar e apagar. Inclui `companies`, `customer_addresses`, `customer_metrics`, `sellers`, `produto_map`, `sale_shipping`, `returns`, `media`, `product_variation_attributes` e backups de vendas |
| 22 views e materialized views | legíveis por `anon`, sem `security_invoker`: ignoram o RLS. Inclui `vw_dre_mensal`, `mv_customer_rfm`, `mv_monthly_financial` |
| Funções `SECURITY DEFINER` que gravam, executáveis por `anon` | 13 detectadas, entre elas `rpc_stock_initialize`, `rpc_transfer_stock`, `rpc_stock_transfer_bulk`, `rpc_stock_entry` (assinatura antiga), `rpc_decrease_online_sale_stock`, `rpc_update_products_by_sku_batch`, `rpc_pagar_repasse_motoboy`. `rpc_create_product` também é executável |
| Policies `USING (true)` para `authenticated` | `stock`, `stock_lots`, `suppliers`, `categories`, `collections`, `marketing_costs`, `audit_log`: qualquer login, de qualquer empresa |
| Privilégios padrão | todo objeto novo em `public` nasce liberado para `anon` |

**Fechadas corretamente:** `company_integrations`, `integration_secrets`, `channel_listings`, `channel_orders`, `inbound_events`, `integration_outbox` e as funções de canal, kit e venda.

Plano de correção já escrito: [2027-ERP-SECURITY-STATUS.md](2027-ERP-SECURITY-STATUS.md), §7 (nada executado). Antes de revogar, conferir nos logs se alguma aplicação usa a chave `anon`.

## 7. Jobs (B4 e filas)

**No `pg_cron`:** `daily-sales-summary-17h` e `settle-scheduled-payments`, ambos ativos, 7 execuções e 0 falhas em 7 dias. **Nenhum do marketplace.**

| Evidência | Leitura |
|---|---|
| 1.778 mudanças de disponibilidade pendentes desde 25/09 | recálculo e propagação parados; anúncios podem mostrar estoque antigo |
| 1.015 eventos em `integration_outbox` desde 17/08, 0 tentativas | nunca processados |
| Reconciliação de anúncios sem nenhuma execução registrada | parada |
| Token vencido em 25/09 | renovação não agendada |
| 8 notificações de pedido processadas em 25/09 | a rota de webhook processa na própria chegada; sem job não há nova tentativa |

Um agendador externo que funcionasse teria esvaziado essas filas. Confira ainda EasyPanel e n8n para descobrir se há algum configurado e falhando.

Rotas (`POST`, `Authorization: Bearer <CRON_SECRET>`): `channels/inbound` (1 min), `stock-availability/run`, `channels/reconcile` (15 min), `mercadolivre/refresh-tokens` (30 min), `integrations/run`, todas sob `/api/jobs/`.

**Antes de ativar qualquer uma:**
- `integrations/run` passaria a consumir 1.009 eventos antigos de venda concluída, além dos demais, podendo disparar ações atrasadas no Chatwoot e em fluxos ligados a ele. Decidir o que descartar.
- `stock-availability/run` e `channels/inbound` enviariam estoque à **loja Nuvemshop real** e aos anúncios. O envio à Nuvemshop usa o saldo atual, mas é uma escrita em produção.

## 8. Árvore de trabalho

Base: `main` em `97c6131` (18/11). Tudo abaixo está **sem commit** e é anterior à auditoria.

| Grupo | Arquivos | Relação com o marketplace |
|---|---|---|
| Cancelamento parcial (também estoque e DRE) | `vendas/[id]/page.tsx`, `_components/*adjustment*`, `cancelar-itens/`, `api/vendas/**`, `vendas.adjustments*`, `api/auth/authorize`, `partialCancellation.pg.test.ts`, migrations `202611231000` e `202611231100`, `sql/diagnostico-cancelamento-parcial.sql` | Bloqueia de propósito venda de canal externo e venda com kit |
| Famílias de produtos | `colorGroups.ts` (+teste), `ColorGroupsManager.tsx`, `services/catalog/productFamilies*` | **Dependência direta:** base natural das famílias e do sortido |
| Widget "Outras cores" (Nuvemshop) | `api/public/familia/**`, `familyWidget*`, `outrasCoresWidget*`, `middleware(.test).ts`, `lib/integrations/nuvemshop.ts`, `docs/nuvemshop/` | Outro canal; usa as mesmas famílias |
| Outros | documentos e SQL de auditoria, plano e fiscal, `sql/correcao-venda-1269/`, `scripts/focus-nfe-consulta-container.mjs`, `.claude/worktrees/…` | Sem dependência |
| Marketplace ML | nenhum arquivo de código alterado | — |

**Antes de desenvolver:** concluir (commit) famílias e cancelamento parcial em separado, para o trabalho de marketplace não se misturar. A correção da venda 1269 tem script que grava em produção: não sei se foi aplicado.

## 9. Divergências entre código e produção (B1)

| Item | Situação |
|---|---|
| Kits, OAuth ML, anúncios, pedidos, reconciliação, famílias, pagamento agendado | aplicados (objetos presentes) |
| Cancelamento parcial (`202611231000`) | **não aplicado**: não publicar o código antes da migration |
| `202611231100` (DRE) | depende da anterior; antes de aplicar, acrescentar o `REVOKE` do plano de segurança |
| Shopee (`202609281000`) | não aplicada; fora do escopo atual |
| Histórico de migrations | não existe: a conferência é por objetos |
| Agendamentos de marketplace | o código pressupõe jobs que não existem (§7) |

## 10. Requisito novo: composição inteligente de kits sortidos

Registrado para o plano; **não implementado**.

**Regras:** priorizar a cor com mais estoque na família e tamanho comprados; participação maior para cor com mais saldo; preservar cor baixa; recalcular a cada alocação; considerar reservas, cotas e estoque de segurança; respeitar a diversidade prometida; nunca trocar modelo ou tamanho; excluir cores; limitar repetições por cor; desempate determinístico (antiguidade só com dado confiável); transacional, sem saldo negativo; gravar os componentes escolhidos (separação, baixa, CMV, devolução). Um único motor de estoque.

**Proposta de encaixe:**
- Alocação dentro da mesma transação de venda e importação de pedido, com trava nos saldos dos candidatos; grava em `sale_item_components`, que já existe.
- Algoritmo: preencher uma unidade por vez com a cor de maior saldo livre (saldo − segurança − reservas), descontando a cada escolha e respeitando o máximo por cor.
- Exemplo, kit 5, máximo 3 por cor, Preto 30, Nude 10, Branco 4: sai 3 Preto + 2 Nude. Se o anúncio prometer 3 cores, a diversidade mínima força 1 Branco.
- Disponibilidade publicada: quantos kits completos cumprem **todas** as regras, não a soma dos saldos dividida pelo tamanho.

**Ainda não existe no ERP:** composição dinâmica, reservas, cotas e estoque de segurança (ver auditoria). "Família" precisa de regra para identificar mesmo modelo entre os produtos do grupo.

**Decisões suas:** máximo de repetições padrão; mínimo de cores por tamanho de kit; estoque de segurança (fixo ou por produto); cores excluídas; o que fazer quando nenhuma composição cumpre as regras; troca de componente na separação.

## 11. Bloqueadores

**De implementação**
1. Famílias e cancelamento parcial sem commit (§8).
2. Só 12% dos produtos em família; Canelada sem grupo (§4.1).
3. Correção de segurança antes de criar tabelas ou funções novas, que nascem liberadas para `anon`.

**De publicação**
1. Exposição por `anon`, em especial as funções de estoque (§6).
2. Jobs parados e filas acumuladas (§7).
3. Sem reserva de estoque e cada anúncio oferecendo o saldo total.
4. Conta real não conectada; publicação nela travada por configuração até a homologação em teste.
5. Cores sortidas, combinadas e duplicidade não confirmadas (§3.3).
6. Tabela de medidas, fotos e GTIN por resolver.
7. Envio (Mercado Envios) sem como homologar na conta de teste atual.

## 12. Não verificável agora

Capacidades e tarifas da conta real; kit virtual nativo; estrutura detalhada dos anúncios; agendadores externos e variáveis do EasyPanel; chamadas efetivas com a chave `anon`; regras oficiais de imagem, duplicidade, agrupamento; aceitação dos atributos para kits.
