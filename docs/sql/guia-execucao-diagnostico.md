# Guia de execução — diagnóstico do banco real (Santtorini)

Arquivo de consultas: [`diagnostico-banco-santtorini.sql`](diagnostico-banco-santtorini.sql) · 67 consultas, identificadas por `Q01A` … `Q12F`.

## 1. Regras de segurança (leia antes)

- **Todas as consultas são só de leitura** (`SELECT`/`WITH` sobre tabelas e catálogos). Nenhuma chama RPC de negócio, bloqueia tabela ou altera algo.
- Foram testadas em um Postgres local **vazio** (tabelas de teste), apenas para validar a sintaxe. **Não foram executadas no seu banco.**
- Rode no **SQL Editor do Supabase** autenticado como administrador do projeto. Não use a `service_role` em ferramentas externas.
- Nenhuma consulta devolve nome, e-mail, telefone, CPF, token, segredo ou corpo de função. Mesmo assim, **antes de colar o resultado, confira** se não há nada sensível (principalmente nas consultas `Q09F`, `Q11B`).
- Se alguma saída tiver dado que você não queira compartilhar, substitua por `[omitido]`.

## 2. Como executar

1. Abra o arquivo `.sql`, localize o cabeçalho `-- ===== Q.. |`.
2. Copie **somente aquela consulta** (do cabeçalho até o `;`). Não rode o arquivo inteiro.
3. Cole no SQL Editor e clique em *Run*. O editor mostra só o **último** resultado: por isso rode uma consulta por vez.
4. Copie o resultado (botão *Copy* ou exportar CSV) e cole na conversa, **na ordem do lote**, com o título `Q..`.
5. Se uma consulta der erro, **não corrija sozinho**: cole o identificador e a mensagem de erro completa.

## 3. Como interpretar erros

| Mensagem | Significado | O que fazer |
|---|---|---|
| `relation "public.X" does not exist` | A tabela não existe no banco (migration não aplicada) | **É um achado.** Cole o erro e siga. |
| `column "X" does not exist` | Coluna não existe ou tem outro nome | Cole o erro. Em geral eu envio versão corrigida. |
| `permission denied` | Papel sem leitura | Cole o erro; pode ser a RLS/privilégios. |
| `canceling statement due to statement timeout` | Consulta pesada demais | Use a alternativa leve indicada no comentário da consulta. |

## 4. Ordem de execução e dependências

Execute **na ordem**. As marcadas “condicional” só valem se a anterior indicar que a estrutura existe.

| Lote | Consultas | Depende de | Custo |
|---|---|---|---|
| **L01** *(comece por aqui)* | Q01A, Q01B, Q02A, Q02D | — (nunca falham) | baixo |
| L02 | Q01C, Q01D, Q01E | L01 | baixo (saída grande: Q01C ~300 linhas; pode enviar por partes) |
| L03 | Q02B, Q02C | **Q02A** mostrar `tabela_supabase_cli` preenchida; senão pule | baixo |
| L04 | Q03A, Q03B, Q03C | — | baixo |
| L05 | Q04A, Q04B, Q04C, Q04D | `stock`, `stock_balances`, `stock_locations` existem (Q01A) | baixo/médio |
| L06 | Q04E, Q05A, Q05B, Q05C | Q04E exige `products.product_kind` (kits); Q05B percorre o ledger | **Q05B: médio** |
| L07 | Q05D, Q05G | L06 (Q05C confirma colunas) | Q05D: médio |
| L08 | Q05E, Q05F | **Q05B** (sinal do ledger). Só interpretar se vendas forem negativas | **ALTO** (agrega todo o ledger) |
| L09 | Q06A, Q06B, Q06C, Q06D | — | baixo/médio |
| L10 | Q06E, Q06F, Q07A, Q07B | Q07B só se Q07A = (tabela existe, coluna true) | baixo/médio |
| L11 | Q07C, Q07D, Q07E | Q07A; Q07E usa `variation_types.name` | baixo |
| L12 | Q08A, Q08B, Q08C, Q08D | `channel_listings` existe (Q01A); Q08C usa `stock_sync_pending` | baixo/médio |
| L13 | Q08E, Q08F, Q08G, Q08H | `produto_map` existe | baixo/médio |
| L14 | Q09A, Q09B, Q09C, Q09D | `pedidos`, `pedidos_itens`; Q09A usa `pedidos.created_at` | baixo |
| L15 | Q09E, Q09G, Q09H | `sales.sales_channel` (Q01C) | médio |
| (L15b) | Q09F | **Só se Q09E mostrar `com_mais_de_uma_venda_ATIVA` > 0** | médio |
| L16 | Q10A, Q10B, Q10C, Q10D | `wholesale_orders` existe | baixo/médio |
| L17 | Q10E, Q10F, Q11A, Q11B | — | baixo |
| L18 | Q11C, Q11D | — | baixo |
| L19 | Q12A, Q12B, Q12C | Q12A: médio; Q12B/C exigem `inbound_events`/`channel_orders` | médio |
| L20 | Q12D, Q12E, Q12F | Q12E exige tabelas de kits | baixo/médio |

### Consultas custosas (e alternativa leve)
- **Q05B, Q05E, Q05F** varrem `stock_movements` inteiro. Se o editor reclamar de tempo, acrescente ao final dos `FROM public.stock_movements`: `WHERE created_at > now() - interval '90 days'` (os resultados passam a cobrir só os últimos 90 dias e **não** servem para reconciliação completa). Rode em horário de menor movimento.
- **Q12A** junta itens de venda de 180 dias com custos; reduza para `interval '60 days'` se demorar.
- **Q09E/Q09F** extraem o número do pedido do texto das observações; usam só `sales_channel = 'nuvemshop'`.

## 5. O que eu preciso receber de volta

Para cada lote: o **identificador** (`Q..`) + o **resultado** (texto ou CSV) ou a **mensagem de erro completa**.

Resultados prioritários (sinalize na hora se algo aparecer):
- **Q01A**: tabelas que não existem.
- **Q03A**: mais de uma assinatura de `rpc_create_sale`.
- **Q04C/Q04D**: saldos negativos, órfãos ou duplicados.
- **Q09E/Q09F**: mais de uma venda ativa para o mesmo pedido da Nuvemshop.
- **Q11B/Q11C**: tabelas internas com RLS desligado ou policies `using_true`.

## 6. Como evitar expor dados sensíveis
- Não cole `connection strings`, chaves ou tokens, nem print do painel com chaves visíveis.
- Se `Q09F`/`Q12` mostrarem ids de venda, tudo bem (são técnicos). Se aparecer nome ou telefone por algum motivo, omita.
- Não execute nada fora do que está no arquivo. Se quiser rodar outra consulta, me peça antes.

## 7. Limitações conhecidas
- Nomes **prováveis**, não confirmados nas migrations: `products.weight_g` e `channel_listings.last_reconciled_at` (Q02D) — `false` ali não prova que a migration falhou; `pedidos.created_at` (Q09A); `status/created_at` das tabelas de outbox (Q12D); `variation_types.name` (Q07E).
- Q05E/Q05F pressupõem que o ledger tem quantidade **assinada**; só valem se Q05B confirmar isso.
- Um resultado “sem divergências” prova apenas que **esta consulta** não achou problema, não a ausência de problemas.
