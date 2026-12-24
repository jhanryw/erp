# ERP Santtorini — Situação de segurança (13/12/2026)

Verificação **somente leitura** do repositório. Nenhuma consulta foi executada em produção; nada de código, banco ou configuração foi alterado.

**Rótulos**
- **[BANCO 06/11]**: confirmado por consulta em produção em 06/11/2026 (`veredito-tecnico-erp-santtorini.md`). Pode ter mudado.
- **[CÓDIGO]**: confirmado no repositório hoje.
- **[VERIFICAR]**: depende de rodar `docs/sql/2027-security-verification-readonly.sql` (V00–V14).

## 1. Resposta curta

- **Nenhuma correção dos achados de 06/11 foi versionada.** As migrations posteriores não revogam grants, não ligam RLS em tabelas antigas nem trocam policies [CÓDIGO].
- Também não há nos documentos nem em `docs/sql/` registro de correção feita à mão. O `snapshot-permissoes-antes-da-correcao.sql` existe, mas não há saída salva nem script de correção. Se algo foi alterado direto no banco, só V01–V07 mostram.
- **Há um ponto que as auditorias anteriores não mediram: views e materialized views** (seção 4).

## 2. Migrations posteriores a 06/11

| Migration | Commit | Conteúdo de segurança | Aplicada? |
|---|---|---|---|
| `202610151000_company_fiscal_regime_history` (nome anterior a 06/11, commit de 16/11) | versionada | Tabela nova com RLS ligado, sem policy (fechada) | V10 |
| `202611181000_finance_entries_scheduled_status` | versionada | Só constraints e índice | V10 |
| `202611191000_fn_settle_scheduled_payments` | versionada | Não é `SECURITY DEFINER`; `REVOKE` de PUBLIC, anon, authenticated (correto) | V10 |
| `202611191100_cron_settle_scheduled_payments` | versionada | Job no pg_cron | V11 |
| `202611231000_sale_partial_cancellation` | **não commitada** | 4 tabelas com RLS e sem policy; RPCs e `vw_sale_net_values` só para `service_role` (correto) | V10 |
| `202611231100_vw_dre_mensal_sale_adjustments` | **não commitada**, marcada "não aplicada" | `DROP` + `CREATE VIEW`, só `GRANT` a authenticated, **sem `REVOKE` e sem `security_invoker`** (seção 4) | V04 |

O banco não tinha `supabase_migrations.schema_migrations` [BANCO 06/11], então aplicação só se comprova por impressão digital (V09, V10).

**Antes de aplicar a `231100`:** corrigir os grants (ver P0-3), senão a view recriada herda os privilégios padrão do Supabase para `anon`.

## 3. Achados de 06/11: situação hoje

| # | Achado | Evidência de 06/11 | Correção versionada depois? | Hoje |
|---|---|---|---|---|
| A1 | 46 tabelas sem RLS, `anon` com SELECT/INSERT/UPDATE/DELETE (inclui endereços, envios, pedidos com nome e e-mail, backups) | [BANCO] | Não | [VERIFICAR] V01, V02 |
| A2 | ~16 funções `SECURITY DEFINER` de escrita executáveis por `anon`, sem checar o chamador | [BANCO], por indicadores de texto | Não | [VERIFICAR] V05 |
| A3 | `refresh_materialized_view(text)` executável por `anon`; corpo desconhecido (não está nas migrations) | [BANCO] | Não | [VERIFICAR] V05 (`sql_dinamico`) |
| A4 | `USING (true)` em `stock`, `stock_lots`, `suppliers`, `audit_log`, `marketing_costs`, `categories`, `collections` | [BANCO] | Não | [VERIFICAR] V06 |
| A5 | `crm.contact_merges` e 2 tabelas `analytics.*` sem RLS (outras aplicações no mesmo projeto) | [BANCO] | Não (fora do repositório) | [VERIFICAR] com o dono dessas aplicações |
| A6 | Default privileges do Supabase abrem todo objeto novo em `public` | [BANCO] | Não; migrations novas compensam caso a caso | [VERIFICAR] V12 |
| A7 | Fila `integration_outbox` sem consumidor (551 pendentes) | [BANCO] | Não | Fora do escopo desta verificação |

### Por que a `20260816` não basta
Ela faz `REVOKE ... FROM PUBLIC`. O Supabase concede EXECUTE **diretamente** a `anon` e `authenticated`, então esse REVOKE não remove o acesso. A correção precisa citar os três.

### Funções `SECURITY DEFINER` nas migrations [CÓDIGO]
Leitura estática do texto; `DO`/SQL dinâmico e alterações manuais não são capturados. V05 é a fonte final.

- **Sem revogação para `anon` (só `FROM PUBLIC`):** `rpc_claim_event_deliveries`, `rpc_claim_outbox_events`, `rpc_create_product`, `rpc_decrease_online_sale_stock`, `rpc_import_products_batch`, `rpc_pagar_repasse_motoboy`, `rpc_reconcile_stock_divergence`, `rpc_set_primary_media`, `rpc_stock_initialize`, `rpc_stock_transfer_bulk`, `rpc_transfer_stock`, `rpc_update_products_by_sku_batch`, `fn_main_store_id`.
- **Sem revogação para `anon` (nenhuma, ou só de `authenticated` na `20260811`):** `rpc_stock_entry`, `rpc_stock_adjust`, `rpc_cancel_sale`, `rpc_return_sale`, `rpc_process_exchange`, `rpc_open_cash_session`, `rpc_add_cash_movement`, `rpc_cancel_cash_movement`, `rpc_reopen_cash_session`, `rpc_pagar_repasse_lote`, `rpc_apply_crm_message_status`, `rpc_find_or_create_crm_person_by_identity`, `rpc_search_crm_conversations`, `rpc_simulate_taxes`, `rpc_regularizar_despesa_caixa`, `release_stale_pedido_locks`, `refresh_analytics_views` (também sem `search_path`), `get_dominant_payment_method`.
  - Várias destas **não** apareceram na lista exposta de 06/11 (ex.: `rpc_cancel_sale`). Podem ter sido fechadas por outro meio. V05 decide.
- **Fechadas corretamente:** `rpc_create_sale`, canais, fiscal, OAuth, kits, cancelamento parcial, `rpc_close_cash_session`, `fn_verify_user_password`.

## 4. Views e materialized views (lacuna das auditorias anteriores)

Nenhuma migration usa `security_invoker` [CÓDIGO]. Logo, toda view roda como o dono e **ignora o RLS** das tabelas, e matview não tem RLS. As consultas de 06/11 olharam só tabelas (`relkind r,p`) e funções.

| Objeto | Problema [CÓDIGO] | Consequência se o grant existir |
|---|---|---|
| `vw_dre_mensal` | Sem filtro de empresa no corpo; `GRANT` a authenticated; recriada com `DROP/CREATE` sem `REVOKE` | Qualquer usuário logado lê a DRE de todas as empresas; `anon` provavelmente também |
| `vw_stock_live` | Sem `company_id` nem filtro; lida pelo navegador | Custo e saldo visíveis entre empresas (e a `anon`, se houver grant) |
| `mv_customer_rfm`, `mv_daily_sales_summary`, `mv_monthly_financial`, `mv_color_performance`, `mv_supplier_performance` | Agregam **todas** as empresas, sem coluna `company_id` | Mistura de dados entre empresas, inclusive nas telas do ERP |
| `mv_product_performance`, `mv_stock_status`, `mv_abc_by_*` | `GRANT` a authenticated sem RLS possível | Leitura direta pela API ignora a empresa |

Hoje aparenta existir uma única empresa (V08 confirma). Nesse caso o risco entre empresas é **latente**; o risco de `anon` **não** depende disso. Tudo aqui é [VERIFICAR] com V03 e V04.

**Estado da `vw_dre_mensal`:** a versão vigente no repositório é a de `202609261100` (reversão por data, frete e tarifas líquidos). A de cancelamento parcial (`231100`) não está aplicada segundo o próprio arquivo. A view inclui lançamentos `pending`/`scheduled` (correto para competência).

## 5. Isolamento por `company_id` e uso de `service_role`

O backend usa `createAdminClient()` (`service_role`, ignora RLS) em praticamente tudo. **O isolamento entre empresas depende de cada consulta filtrar `company_id`**; RLS só protege o que passa pelo navegador ou pela sessão [CÓDIGO].

Problemas no código, confirmados por leitura:

| Onde | Problema | Gravidade |
|---|---|---|
| `src/app/api/debug/intelligence-views/route.ts` | Sem checagem de papel: qualquer usuário logado lê amostras das matviews (inclui RFM de clientes) com `service_role` e dispara refresh | Alta, independe de nº de empresas |
| `relatorios/financeiro`, `relatorios/vendas` | Leem `mv_monthly_financial` / `mv_daily_sales_summary`, sem empresa | Latente |
| `inteligencia/giro` | `service_role` + `vw_stock_live` sem filtro | Latente |
| `inteligencia/*` (rfm, abc, margem, cores, fornecedores), alguns relatórios e telas de marketing | Arquivos com `service_role` sem menção a `company_id` (heurística; revisar um a um) | A revisar |
| `GET /api/variacoes` | Sem filtro de empresa (catálogo de atributos) | Baixa |
| `webhooks/nuvemshop/order` | Loja e token por variável de ambiente; `produto_map` sem empresa | Latente; bloqueia segunda loja |
| `vw_stock_live`, `mv_stock_status` | Só o local principal | Não é segurança; afeta indicadores |

A heurística listou também rotas/páginas que filtram por `id`. A revisão completa das 218 referências a `createAdminClient` **não foi feita**.

## 6. Acesso público intencional

**Nenhuma tabela precisa de grant para `anon` por causa do ERP.** Toda superfície pública passa por rota do servidor com `service_role` [CÓDIGO]. Isso não cobre outras aplicações do mesmo projeto.

| Superfície pública | Dados | Proteção |
|---|---|---|
| Site de atacado (`/atacado`, `/api/wholesale/*`) | `products`, `product_variations`, `categories`, `media*`, `stock_balances`, `product_color_groups`, `wholesale_*`, `company_fiscal_settings`; grava `wholesale_orders` | Validação no servidor, limite por IP |
| `/comprovante/[token]` | venda (sem custo nem CPF) | Token aleatório |
| `/api/shipping/calculate`, `/cep` | `shipping_origins`, `shipping_zones`, regras | Só leitura |
| `/api/public/familia` (não commitado) | nomes, cores, URLs, miniaturas | Só leitura; CORS `*` por padrão |
| `/api/webhooks/*`, Chatwoot | pedidos, eventos | HMAC/segredo; ML sem assinatura (relê na API) |
| `/api/jobs/*`, `/api/automations/*`, `/api/alerts/daily` | operação | Segredo próprio |

Acesso **autenticado** direto (navegador/sessão), que não pode quebrar: `customers`, `products`, `product_variations`, `suppliers`, `stock_locations`, `vw_stock_live`, `sales`, `finance_entries`, `users`, `stock_lots`, `exchanges`, `collections`, `cashback_config`, `cashback_transactions`, `cash_register_sessions`, `cash_movements`, `campaigns`, `mv_*`; RPCs `rpc_regularizar_despesa_caixa` e `refresh_analytics_views`. Realtime: `crm_conversations`, `crm_messages` (consumidor externo ao ERP).

## 7. Plano de correção priorizado (nada executado)

### Passo 0 — evidência (antes de tudo)
Rodar V00–V14 e `snapshot-permissoes-antes-da-correcao.sql` (rollback). O snapshot não cobre views/matviews: guardar também a saída de V03.

### Comprovados no código (não dependem de produção)
| Prio | Ação |
|---|---|
| P0 | Exigir papel `admin` em `api/debug/intelligence-views` ou remover a rota |
| P0 | Antes de aplicar `231100`: acrescentar `REVOKE ALL ON public.vw_dre_mensal FROM PUBLIC, anon, authenticated` (o ERP lê a DRE só por `service_role`) |
| P1 | Filtrar empresa nas telas que usam views/matviews; dar `company_id` às 5 matviews |

### Dependem de verificação em produção
| Prio | Se a verificação mostrar | Ação | Risco de regressão |
|---|---|---|---|
| P0 | `anon_exec` em V05 | `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT` a `service_role`, por assinatura exata. Manter `authenticated` em `rpc_regularizar_despesa_caixa`, `refresh_analytics_views` e nas auxiliares de policy | Baixo |
| P0 | `anon` em V02/V03 | `REVOKE ALL ... FROM anon` em tabelas, views e matviews | Baixo para o ERP; médio para outras apps |
| P1 | Tabelas sem RLS (V01) | Ligar RLS; criar antes a policy por empresa onde há leitura autenticada (`cashback_config`, `campaigns` se estiver sem RLS) | Médio: tela vazia sem erro |
| P1 | `USING(true)` (V06) | Trocar por policy por empresa | Médio nas telas de estoque |
| P1 | `authenticated` em views sem uso pelo navegador | Revogar | Baixo |
| P2 | Default privileges (V12) | `ALTER DEFAULT PRIVILEGES`, com acordo das outras aplicações | Afeta objetos futuros de todos |
| P2 | `search_path` ausente | Fixar | Baixo |

**Antes de cada REVOKE:** conferir nos logs do gateway se há chamadas com a chave `anon`.

## 8. Impacto potencial das correções

| Área | Usa | Risco | Teste de fumaça |
|---|---|---|---|
| PDV | rota com `service_role`; busca de produto/cliente pelo navegador | Médio (RLS/policies) | venda com cada forma de pagamento; buscar cliente e produto |
| Caixa | RPCs via `service_role` | Baixo | abrir, sangria, fechar, reabrir |
| Estoque | RPCs via `service_role`; telas leem `suppliers`, `stock_locations` | Médio | entrada, ajuste, transferência, inventário |
| Webhooks (Nuvemshop, ML, Chatwoot) | `service_role` | Baixo | evento de teste |
| Marketplaces | `channel_*` (já fechadas) | Baixo | sync de estoque |
| Atacado público | `service_role` | Baixo | catálogo e pedido |
| Financeiro | relatórios leem `mv_*` e `finance_entries` por sessão | **Médio**: revogar `authenticated` quebra o relatório | relatórios, DRE, regularização de caixa |
| n8n / Chatwoot / outras apps | desconhecido fora das rotas do ERP | **Desconhecido** | logs do gateway |

## 9. Limites
- Não houve acesso ao banco nem teste de exploração.
- Corpos de funções não foram auditados um a um.
- O SQL de verificação foi testado só contra um banco local vazio (sintaxe e modo somente leitura).
- Não foram revisados: dependências (`npm audit`), configuração do GoTrue (cadastro aberto?), gateway/WAF, buckets de Storage (V14 lista).
