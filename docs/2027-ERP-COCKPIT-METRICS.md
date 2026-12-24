# Executive Cockpit — dicionário de indicadores (13/12/2026)

Definições propostas a partir do código e das migrations. **Nenhum valor foi calculado em produção.** Confiabilidade: **Alta** (fonte íntegra, regra clara) · **Média** (ressalva conhecida) · **Baixa** (aproximação) · **N/D** (o ERP não registra).

## Convenções (valem para todos)

- **Empresa:** `company_id = :empresa`, obrigatório.
- **Venda válida (V):** `sales.status NOT IN ('cancelled','returned')`. É a regra do Dashboard. A `vw_daily_revenue_trend` usa `IN ('paid','shipped','delivered')` (exclui `pending`): não usar no Cockpit.
- **Período (P):** `sales.sale_date BETWEEN :de AND :ate` (data em America/Fortaleza). Financeiro: `finance_entries.reference_date`.
- **Itens:** `sale_items` via `sale_id`; produto via `product_variations.product_id`.
- **Duas receitas diferentes. Nunca misturar no mesmo painel sem rótulo:**
  - *Faturamento* = `sales.total` (inclui frete cobrado e acréscimo, líquido de desconto e cashback). Dashboard.
  - *Receita líquida (DRE)* = `subtotal − discount_amount − cashback_used` (sem frete e sem acréscimo da venda). `vw_dre_mensal`.
- **Estado no mês:** o Dashboard remove a venda cancelada do mês original; a DRE mantém o mês original e estorna no mês do cancelamento.
- **Não descontados hoje:** trocas parciais (`exchanges.returned_amount`) em nenhum relatório; cancelamento parcial (`sale_adjustments`) só na DRE nova, não aplicada. Depois de aplicada, usar `vw_sale_net_values`.

## Indicadores

| Indicador | Fórmula | Fonte (tabela.coluna) | Filtros / período | Denominador | Conf. |
|---|---|---|---|---|---|
| Faturamento | Σ `total` | `sales.total` | V, P | — | **Alta** |
| Receita recebida (caixa) | Σ (`net_amount` − `fee_amount`) | `sale_payments` ⋈ `sales` | V, P por `sale_date` | — | **Baixa** |
| Pedidos | contagem de `sales.id` | `sales` | V, P | — | **Alta** |
| Ticket médio | Faturamento ÷ Pedidos | idem | V, P | Pedidos (nulo se 0) | **Alta** |
| COGS / CMV | Σ `unit_cost × quantity` | `sale_items` | V, P (ou coluna `cmv` da DRE) | — | **Média** |
| Margem bruta | Receita líquida − CMV | `vw_dre_mensal.lucro_bruto` | mês | % = ÷ `receita_liquida` | **Média** |
| Margem de contribuição | Margem bruta − `frete` − `tarifas_marketplace` − taxas de cartão (Σ `sale_payments.fee_amount`) − `impostos` | DRE + `sale_payments` | mês | Receita líquida | **Baixa–Média** |
| Resultado operacional | `resultado_operacional` = lucro bruto − `total_opex` | `vw_dre_mensal` | mês | % = ÷ receita líquida | **Média** |
| Contas a pagar | Σ `amount`; vencida se `reference_date < hoje` | `finance_entries.amount` | `type='expense'`, `payment_status IN ('pending','scheduled')`; posição atual | — | **Baixa** |
| Contas a receber | Σ `amount` com `type='income'` e `payment_status='pending'` | `finance_entries` | posição atual | — | **N/D** |
| Estoque ao custo | Σ `quantity × avg_cost` | `stock_balances` | todos os locais ativos; posição atual | — | **Média–Alta** |
| Estoque ao preço de venda | Σ `quantity × COALESCE(price_override, base_price)` | `stock_balances`, `product_variations`, `products` | idem | — | **Alta** (preço de varejo, sem desconto) |
| Estoque parado | Valor ao custo das variações com saldo > 0 e sem venda V nos últimos 90 dias | `stock_balances` + `sale_items`/`sales`; `stock_lots.entry_date` | janela móvel 90 d; excluir entrada < 90 d | % = ÷ estoque ao custo | **Média** |
| Giro (sell-through) | unidades vendidas ÷ (vendidas + saldo atual) | `sale_items.quantity`, `stock_balances.quantity` | 90 d | o próprio denominador | **Média** |
| Cobertura (dias) | saldo ÷ (unidades vendidas 90 d ÷ 90) | idem | 90 d | venda média diária | **Média** |
| Vendas por canal | Σ `total`, contagem | `sales.sales_channel` | V, P | % = ÷ faturamento | **Baixa** no histórico, **Alta** desde que o canal é gravado |
| Vendas por categoria | Σ `total_price` por `products.category_id` | `sale_items`, `products`, `categories.name` | V, P | % = ÷ Σ `total_price` | **Média** |
| Mais vendidos | Σ `quantity` (e Σ `total_price`, Σ `gross_profit`) por produto | `sale_items` | V, P | — | **Alta** (unidades) |
| Varejo | indicadores acima com `sale_type='retail'` (nulo conta como varejo) | `sales.sale_type` | V, P | faturamento total | **Média–Alta** |
| Atacado | idem com `sale_type='wholesale'` | `sales.sale_type` | V, P | faturamento total | **Alta**, amostra mínima |
| Marketplaces | idem com `sales_channel IN ('mercadolivre','shopee','nuvemshop')`; tarifas da DRE | `sales`, `channel_orders`, `finance_entries` (`marketplace_fee`) | V, P | faturamento total | **Baixa** (quase sem operação) |
| Despesas de marketing | Σ `amount` `category='marketing'`, `type='expense'` | `finance_entries` | P por `reference_date` | % = ÷ faturamento | **Média** |

## Ressalvas que mudam o número

1. **Receita recebida:** `sale_payments` só existe desde 22/05/2026; não há data de liquidação de cartão nem parcelas. O lançamento `income/sale` de `finance_entries` é criado na data da venda, então não prova recebimento. Rotular como "recebível das vendas", não "dinheiro em conta".
2. **CMV:** é o custo de cadastro no momento da venda (não FIFO nem média). Em 06/11 havia 410 itens antigos (26,5%) e 12 no PDV com custo zero. Mostrar junto o "% de itens com custo zero".
3. **Margem do Dashboard está superestimada:** `sale_items.gross_profit` não desconta desconto e cashback dados no total da venda, e o denominador (`total`) inclui frete (`services/dashboard.ts`). No Cockpit, usar a DRE.
4. **Margem de contribuição não existe no ERP.** Conferir se as taxas de cartão são lançadas também em `finance_entries` antes de subtrair, para não contar duas vezes. `impostos` é só o que foi lançado à mão.
5. **Resultado operacional** exclui `outras_receitas` e `stock_purchase`; depende de lançamentos manuais. `/api/financeiro/resumo` e o relatório financeiro tratam **compra de estoque como CMV**: não usar no Cockpit.
6. **Contas a pagar:** linhas antigas nasceram `paid` por padrão; dívidas fora do ERP (ex.: compras em cartão de terceiros) não aparecem. Informar "somente o registrado".
7. **Contas a receber:** não há fiado, parcelas nem vencimento. Pedido de atacado (`wholesale_orders`) é intenção, não recebível. Exibir "não controlado", nunca zero.
8. **Estoque:** usar `stock_balances`. **Nunca** `stock` (congelada desde junho). `vw_stock_live` e `mv_stock_status` contam só o local principal. Monitorar divergência saldo × movimentos (3 variações em 06/11).
9. **Giro contábil** (CMV ÷ estoque médio) exige saldo histórico, que não é fotografado. Começar um snapshot diário se o indicador for necessário.
10. **Canal:** três dimensões distintas: `sales_channel` (operacional, nulo nas vendas antigas), `sale_origin` (marketing) e `sale_type`. Rotular nulos como "não informado".
11. **Categoria:** `total_price` é por item; descontos da venda não são rateados, então a soma não fecha com o faturamento. Ratear proporcionalmente ou avisar.
12. **Marketing:** `marketing_costs` já é espelhado em `finance_entries`; **não somar os dois**. Há um possível lançamento duplicado de agosto/2026 (manual + tela Marketing) pendente de conferência.
13. **Não usar** `mv_monthly_financial`, `mv_daily_sales_summary`, `mv_color_performance`, `mv_customer_rfm`, `mv_supplier_performance` (sem empresa) nem `mv_abc_by_*` (histórico acumulado, sem período).

## Qualidade dos dados a exibir no Cockpit
Para cada carga: data/hora de referência, % de itens com custo zero, % de vendas sem canal, número de vendas `pending`, divergências de estoque e data do último lançamento de despesa por categoria.

## Decisões do proprietário
1. Faturamento com ou sem frete?
2. `pending` conta como venda?
3. Janela de estoque parado (proposta: 90 dias).
4. O que entra na margem de contribuição (marketing entra ou não?).
5. Regra de custo (cadastro, média ou lote) e correção do histórico zerado.
