# Plano de ação v2 — Santtorini (03/12/2026)

Metas: (1) lucro que sustente retiradas, (2) pagar a obra (R$ 19,6 mil) e a dívida com a Qarvon,
(3) fazer isso sem aumentar o custo fixo. Números `~` são estimativas; regras fiscais e trabalhistas
precisam ser validadas com contador (de preferência uma segunda opinião, dado o atraso do DAS).

## 1. A conta que manda em tudo (por venda)

| | R$ por venda |
|---|---|
| Ticket médio | 84 |
| Contribuição (margem bruta 62% − Simples ~5% − cartão ~2,5% = ~54,5%) | ~46 |
| Custo fixo por venda (~220 vendas/mês): aluguel 15 + funcionária 11 + marketing 16 + operação 2 | ~45 |
| **Lucro por venda** | **~1** |

- Cada **venda extra por dia** (26/mês) acrescenta ~R$ 1,2 mil de lucro por mês, sem custo fixo novo.
- Cada **+0,45 peça por venda** (2,35 → 2,8) acrescenta ~R$ 10 por venda: ~R$ 2,2 mil por mês.

## 2. Cenários (fixo com funcionária e marketing de R$ 2,6 mil = R$ 8,85 mil/mês)

| Cenário | Vendas/dia | Ticket | Faturamento | Lucro/mês |
|---|---|---|---|---|
| Hoje | 8,5 | R$ 84 | R$ 18,6 mil | ~R$ 1 mil |
| Peças por venda 2,8 | 8,5 | R$ 100 | R$ 22,1 mil | ~R$ 3,2 mil |
| + mais fluxo/recorrência | 10 | R$ 100 | R$ 26 mil | ~R$ 5,3 mil |
| Meta de 6 meses | 12 | R$ 100 | R$ 31,2 mil | ~R$ 8,2 mil |

Sem a funcionária o custo fixo cai ~R$ 2,5 mil (mais encargos), **mas só vale se a venda por dia não cair**.
Antes de decidir: quem é o vendedor `f9065bc1…` (968 vendas, 70% do total)? Se for ela, cortar é arriscar a maior parte das vendas.

## 3. Decisões que não recomendo sem contador

**Voltar a MEI.**
- O teto do MEI é R$ 81 mil/ano (confirmar se mudou). A loja fatura ~R$ 220 mil/ano.
- Passar do limite desenquadra de novo, com cobrança retroativa; o histórico do ERP já registra a saída do MEI.
- MEI não pode ter sócio. Se Santtorini tem duas sócias, a mudança nem é possível.

**Qarvon (MEI) virar varejista para dividir compras e recebimentos.**
- MEI titular não pode ser sócio, titular ou administrador de outra empresa (LC 123/2006, art. 18-A). Conferir se a Qarvon já está nessa situação.
- Dividir a receita da mesma loja entre CNPJs para ficar abaixo de limites é o tipo de arranjo que a Receita desconsidera.
- Mercadoria que passa de um CNPJ para o outro precisa de nota fiscal.
- Dívida entre CNPJs precisa de contrato de mútuo e tem IOF.
- Alternativa que atinge o mesmo objetivo: **Santtorini compra no próprio CNPJ** (Pix, cartão 1x, boleto a prazo com fornecedor) e a dívida atual com a Qarvon vira um contrato com parcelas.

**Perguntas para o contador:** (1) o que explica os atrasos e as multas do DAS? (2) Qual a alíquota efetiva do Simples sobre ~R$ 220 mil/ano? (3) A Qarvon pode seguir como MEI sendo você sócia da Santtorini? (4) Como formalizar a dívida com a Qarvon? (5) Custo real de rescisão e encargos da funcionária? (6) Há risco fiscal em já ter passado compras no cartão da Qarvon?

## 4. Receita com o mesmo custo fixo

1. **Loja (R$ 0 de custo):** kit "leve 3" de calcinha; acréscimo no caixa; cadastro obrigatório (meta 70%); indicação com cashback; campanha própria na **última semana do mês** (hoje a mais fraca).
2. **Atacado** (módulo já existente no ERP): primeira saída para as ~2.100 calcinhas e 580 shorts parados. Preço de atacado perto de R$ 7–8 na calcinha (custo ~R$ 4) ainda deixa ~45% de margem, sem anúncio.
3. **Mercado Livre e Shopee: só kits e peças de ticket ≥ R$ 60–80.** Tarifa fixa por unidade (cerca de R$ 6) + comissão (~14–20%) inviabilizam calcinha avulsa de R$ 10. Exemplo: kit de 6 calcinhas por R$ 69,90 ≈ R$ 20 de lucro (~30%), antes de conferir a tabela atual. O ERP já tem os módulos; pelo histórico do projeto faltam deploy, migrations e homologação em modo teste.
4. **E-commerce próprio:** sem tráfego pago. Só orgânico e catálogo, para não repetir prejuízo.

## 5. Marketing
- Orçamento ~R$ 2,6 mil/mês, **teto de R$ 45 por venda atribuída**, meta de ROAS ≥ 3 (equilíbrio ~1,9).
- Anúncio para o que sobra em estoque: conjuntos de data (branco/vermelho), kits, shorts.
- Origem da venda padronizada. Pausa de 2 semanas em janeiro como teste.

## 6. Estoque em caixa
- Compras ≤ R$ 2 mil/mês, só itens de giro (V02). Alvo: estoque a custo de R$ 38,7 mil → ≤ R$ 25 mil até fevereiro (libera ~R$ 14 mil).
- Short Premium (146 peças): R$ 29,90 ou 2 por R$ 49,90. Cesta de queima com as ~436 variações sem venda.

## 7. Dívida e obra: ordem de pagamento do caixa
1. Custos fixos e impostos em dia. 2. Compra de reposição. 3. Parcela fixa à Qarvon (a combinar). 4. Retirada. 5. Reserva.
- Obra: R$ 19,6 mil ÷ lucro mensal → ~20 meses com R$ 1 mil, ~6 com R$ 3,2 mil, ~2,5 com R$ 8 mil.

## 8. Portões de decisão
Só abrir novo canal ou aumentar tráfego quando: lucro ≥ R$ 4 mil por 2 meses seguidos; estoque a custo ≤ R$ 25 mil; ROAS ≥ 3 nos últimos 60 dias; contador confirmou regime e dívida.

## 9. Em aberto
Quem é o vendedor de 70% das vendas; leitura da tabela de parcelas da Qarvon (~R$ 93,5 mil?); fatura de agosto (excluir id 2716); horário de funcionamento da loja.
