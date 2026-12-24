# Plano de 90 dias — Santtorini (03/12/2026 a 03/03/2027)

Base: auditoria dos lotes 1 a 7 (dados de abril a 02/12/2026). Números marcados com `~` são estimativas.

## Ponto de partida

| Indicador | Hoje |
|---|---|
| Faturamento líquido | ~R$ 18,5 mil/mês (~R$ 4,3 mil/semana, ~8,5 vendas/dia) |
| Ticket / peças por venda | R$ 84 / 2,35 |
| Margem bruta (custo corrigido) | ~62% → ~R$ 52 de lucro bruto por venda |
| Lucro operacional | ~R$ 0 a +1 mil/mês (sem retirada, antes de taxas de cartão) |
| Estoque a custo | R$ 38,7 mil (4.286 peças); 82% sem venda 90d ou com cobertura > 6 meses |
| Vendas com cliente identificado | ~35% (varia de 6% a 57% por semana) |
| Dívida com a Qarvon | ~R$ 93,5 mil **se** a leitura da tabela de parcelas estiver certa (a confirmar) |

Resultado × caixa: enquanto o estoque é vendido sem repor, o caixa fica **acima** do lucro
(~R$ 5 a 7 mil/mês). Quando o estoque normalizar (~3 meses de cobertura), o caixa cai para o
nível do lucro. O estoque libera ~R$ 15 mil (38,7 → ~23,6 mil). O resto da dívida só sai com lucro.

## Metas (fim de fevereiro)

| Alavanca | De → Para | Efeito mensal estimado |
|---|---|---|
| Peças por venda | 2,35 → 2,8 (kits/"leve 3") | +R$ 2,0 mil de lucro bruto |
| Tráfego pago | ~R$ 3,6 mil → ~R$ 2,6 mil, teto R$ 45 de custo por venda atribuída | +R$ 1,0 mil |
| Última semana do mês (hoje a mais fraca) | R$ 2,5–3,1 mil → R$ 4,3 mil | +R$ 0,8 mil de lucro bruto |
| Indicação | 3 vendas/mês → 15 | +R$ 0,5 mil |
| **Lucro operacional** | **~R$ 1 mil → ~R$ 4 a 5 mil** | |
| Estoque a custo | R$ 38,7 mil → ≤ R$ 25 mil | libera ~R$ 14 mil de caixa |
| Identificação no balcão | 35% → 70% | habilita indicação e reativação |

## Semana a semana

**Semanas 1–2 (03 a 16/12) — Natal e Réveillon**
- Excluir o lançamento duplicado de agosto (id 2716) depois de conferir a fatura; ajustar o `paid_at` do id 3092.
- Padronizar a origem da venda: anúncio = "tráfego pago" (inclui anúncio de Instagram); "instagram" só orgânico.
- Repor só o V02 (~R$ 750 de custo): Short de Compressão Bege, Calcinha Invisible Low Bege/Rosê/High Bege, Cinta Liga Vermelho, Lubrificante, Calcinha Rendada Vermelho/Borboleta.
- Vitrine e anúncio nas cores de data: **branco** (Réveillon: Duo Fio Branco, Corset Branco) e **vermelho** (Natal: Heart, Liga, Top, Rendado sem Bojo Vermelho). São peças paradas de R$ 90–110.
- Kit calcinha "leve 3" e oferta de acréscimo no caixa.

**Semanas 3–6 (17/12 a 13/01)**
- Liquidar Short Segunda Pele Premium (146 peças, R$ 2,9 mil a custo, preço R$ 44,99): R$ 29,90 ou 2 por R$ 49,90, em kit com calcinha.
- Fita Mamilo (49 peças, custo ~R$ 3,3) como brinde em compra acima de R$ 120.
- Cesta de liquidação com as 436 variações sem venda em 90d (média de R$ 39 de custo cada): mesa/vitrine a preço de queima, sem anúncio.
- Pedir indicação em toda venda: cashback para quem indica e para o indicado.

**Semanas 7–13 (14/01 a 03/03) — janeiro/fevereiro fracos**
- Compras só pela lista V02, teto R$ 2 mil/mês, apenas à vista ou 1x.
- Reativar os ~287 clientes inativos por WhatsApp (combo de calcinha ou conjunto).
- Rotina: **última semana do mês** com campanha própria (as 3 últimas semanas dos meses de set/out/nov foram as mais fracas).
- Rever o tráfego: manter só as campanhas abaixo de R$ 45 por venda atribuída.

## Acompanhamento semanal (10 minutos)
1. V03 (faturamento, ticket, % identificadas por semana).
2. Peças por venda (M06) e vendas por origem (T06).
3. Estoque a custo (U01) e cobertura (U04).
4. Quanto foi comprado no mês contra o CMV.

## Pendências de organização financeira
- Lançar a dívida com a Qarvon como conta a pagar (hoje não existe no ERP).
- Reclassificar o aporte de R$ 5,26 mil (hoje em "outras receitas") como capital, fora do resultado.
- Reclassificar a obra da loja (R$ 19,56 mil) como investimento e as sacolas (R$ 5,4 mil) como estoque de material.
- Lançar taxas de cartão e conferir o imposto de novembro (R$ 2,8 mil).
- Corrigir o `stock_lots` (saldo dos lotes continua 100%, valor irreal de R$ 85 mil) e a tabela antiga `stock` (parada desde junho): nenhum relatório deve usá-las.
