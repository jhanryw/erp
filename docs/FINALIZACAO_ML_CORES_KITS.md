# Finalização Mercado Livre — cores, kits e sincronização (26/12/2026)

Situação: verificado localmente (testes e navegador com o Mercado Livre simulado). Nada foi publicado nem alterado na conta real, e nada foi validado contra a API real de escrita.

## 1. Correções

| Tema | O que mudou |
|---|---|
| MAIN_COLOR | Sugestão automática com o id oficial da categoria (Azul Claro/Escuro → Azul, Rosê/Rosa Claro → Rosa, Nude → Bege, Preta → Preto, sortido → Multicolorido). COLOR mantém o nome comercial. Escolha manual nos padrões da família, na oferta e em "Atributo da categoria" (por cor). Valor inexistente bloqueia antes do envio. |
| Kits | PANTIES_NUMBER_BY_PACK = peças e IS_KIT = Sim (242085) na MLB4954; descrição ganha "Quantidade: N peças" se não citar; nome de kit sem a quantidade é recusado. |
| Título "Preto Preto" | O nome gerado não repete mais a cor (o Mercado Livre já a acrescenta). Publicados não são alterados. |
| Fotos | Uma cor não herda a foto escolhida para outra cor do mesmo kit. |
| Parciais e "avulsos" | Os 14 registros sem ID externo são os vínculos das tentativas recusadas: são reaproveitados na nova tentativa e agora aparecem dentro da oferta. Nada apagado. |
| Erros e conta | Causa (texto ou objeto), status, código, Request ID e Correlation ID gravados; `status.list.allow=false` impede o envio; o 403 de conta para o lote; renovação de token de outro vendedor exige reconexão. Falha antiga aparece como "Última tentativa (histórico)". |

**Cor no nome:** oferta de uma cor só pode ter a cor no nome (aparece apenas um aviso de que o Mercado Livre também a acrescenta). Com várias cores na mesma família, a cor no nome continua bloqueada.

**Atributos em massa:** na Central, "Atributo da categoria" também envia aos anúncios **já publicados** da oferta (a pré-visualização informa quantos). Para corrigir só os pendentes, use "ajustar atributos" na tela da oferta individual.

**Não implementado:** enviar o atributo `ITEM_CONDITION` (o anúncio segue com `condition: "new"`) e guardar o corpo bruto da resposta de erro.

## 2. Exemplos de payload (`POST /items`)

Gerados pelo código real contra o simulador. Os campos entre `<>` dependem do seu cadastro; `available_quantity` é ilustrativo e significa **quantidade de kits**. A descrição segue em chamada separada. O SKU da unidade é o informado por você.

### 1. Unidade Invisible Low Preto P/M

```json
{
  "category_id": "MLB4954",
  "price": "<preço da unidade>",
  "currency_id": "BRL",
  "available_quantity": 40,
  "buying_mode": "buy_it_now",
  "listing_type_id": "gold_special",
  "condition": "new",
  "pictures": [{"source": "<URL da foto de 1 peça preta>"}],
  "attributes": [
    {"id": "BRAND", "value_name": "<marca>"},
    {"id": "MODEL", "value_name": "<modelo>"},
    {"id": "GENDER", "value_id": "339665", "value_name": "Feminino"},
    {"id": "PANTY_TYPE", "value_name": "<tipo cadastrado>"},
    {"id": "SIZE_GRID_ID", "value_name": "20542977"},
    {"id": "SELLER_PACKAGE_HEIGHT", "value_name": "<altura medida> cm"},
    {"id": "SELLER_PACKAGE_WIDTH", "value_name": "<largura medida> cm"},
    {"id": "SELLER_PACKAGE_LENGTH", "value_name": "<comprimento medido> cm"},
    {"id": "SELLER_PACKAGE_WEIGHT", "value_name": "<peso medido> g"},
    {"id": "SIZE_GRID_ROW_ID", "value_name": "20542977:<linha do P/M>"},
    {"id": "COLOR", "value_id": "52049", "value_name": "Preto"},
    {"id": "SIZE", "value_name": "P/M"},
    {"id": "MAIN_COLOR", "value_id": "2450295", "value_name": "Preto"},
    {"id": "SELLER_SKU", "value_name": "0204010826"}
  ],
  "family_name": "Calcinha Invisible Low"
}
```

### 2. Kit 3 Invisible Low Preto P/M

```json
{
  "category_id": "MLB4954",
  "price": "<preço do kit inteiro>",
  "currency_id": "BRL",
  "available_quantity": 13,
  "buying_mode": "buy_it_now",
  "listing_type_id": "gold_special",
  "condition": "new",
  "pictures": [{"source": "<URL da foto de 3 peças pretas>"}],
  "attributes": [
    {"id": "BRAND", "value_name": "<marca>"},
    {"id": "MODEL", "value_name": "<modelo>"},
    {"id": "GENDER", "value_id": "339665", "value_name": "Feminino"},
    {"id": "PANTY_TYPE", "value_name": "<tipo cadastrado>"},
    {"id": "SIZE_GRID_ID", "value_name": "20542977"},
    {"id": "SELLER_PACKAGE_HEIGHT", "value_name": "<altura medida> cm"},
    {"id": "SELLER_PACKAGE_WIDTH", "value_name": "<largura medida> cm"},
    {"id": "SELLER_PACKAGE_LENGTH", "value_name": "<comprimento medido> cm"},
    {"id": "SELLER_PACKAGE_WEIGHT", "value_name": "<peso medido> g"},
    {"id": "SIZE_GRID_ROW_ID", "value_name": "20542977:<linha do P/M>"},
    {"id": "COLOR", "value_id": "52049", "value_name": "Preto"},
    {"id": "SIZE", "value_name": "P/M"},
    {"id": "MAIN_COLOR", "value_id": "2450295", "value_name": "Preto"},
    {"id": "PANTIES_NUMBER_BY_PACK", "value_name": "3"},
    {"id": "IS_KIT", "value_id": "242085", "value_name": "Sim"},
    {"id": "SELLER_SKU", "value_name": "<SKU do Kit 3 Preto P/M>"}
  ],
  "family_name": "Kit 3 Calcinha Invisible Low"
}
```

### 3. Kit 5 Invisible Low Preto P/M

```json
{
  "category_id": "MLB4954",
  "price": "<preço do kit inteiro>",
  "currency_id": "BRL",
  "available_quantity": 8,
  "buying_mode": "buy_it_now",
  "listing_type_id": "gold_special",
  "condition": "new",
  "pictures": [{"source": "<URL da foto de 5 peças pretas>"}],
  "attributes": [
    {"id": "BRAND", "value_name": "<marca>"},
    {"id": "MODEL", "value_name": "<modelo>"},
    {"id": "GENDER", "value_id": "339665", "value_name": "Feminino"},
    {"id": "PANTY_TYPE", "value_name": "<tipo cadastrado>"},
    {"id": "SIZE_GRID_ID", "value_name": "20542977"},
    {"id": "SELLER_PACKAGE_HEIGHT", "value_name": "<altura medida> cm"},
    {"id": "SELLER_PACKAGE_WIDTH", "value_name": "<largura medida> cm"},
    {"id": "SELLER_PACKAGE_LENGTH", "value_name": "<comprimento medido> cm"},
    {"id": "SELLER_PACKAGE_WEIGHT", "value_name": "<peso medido> g"},
    {"id": "SIZE_GRID_ROW_ID", "value_name": "20542977:<linha do P/M>"},
    {"id": "COLOR", "value_id": "52049", "value_name": "Preto"},
    {"id": "SIZE", "value_name": "P/M"},
    {"id": "MAIN_COLOR", "value_id": "2450295", "value_name": "Preto"},
    {"id": "PANTIES_NUMBER_BY_PACK", "value_name": "5"},
    {"id": "IS_KIT", "value_id": "242085", "value_name": "Sim"},
    {"id": "SELLER_SKU", "value_name": "<SKU do Kit 5 Preto P/M>"}
  ],
  "family_name": "Kit 5 Calcinha Invisible Low"
}
```

### 4. Kit 10 Invisible Low Fio Sortido P/M

```json
{
  "category_id": "MLB4954",
  "price": "<preço do kit inteiro>",
  "currency_id": "BRL",
  "available_quantity": 50,
  "buying_mode": "buy_it_now",
  "listing_type_id": "gold_special",
  "condition": "new",
  "pictures": [{"source": "<URL da foto de 10 peças sortidas>"}],
  "attributes": [
    {"id": "BRAND", "value_name": "<marca>"},
    {"id": "MODEL", "value_name": "<modelo>"},
    {"id": "GENDER", "value_id": "339665", "value_name": "Feminino"},
    {"id": "PANTY_TYPE", "value_name": "<tipo cadastrado>"},
    {"id": "SIZE_GRID_ID", "value_name": "20542977"},
    {"id": "SELLER_PACKAGE_HEIGHT", "value_name": "<altura medida> cm"},
    {"id": "SELLER_PACKAGE_WIDTH", "value_name": "<largura medida> cm"},
    {"id": "SELLER_PACKAGE_LENGTH", "value_name": "<comprimento medido> cm"},
    {"id": "SELLER_PACKAGE_WEIGHT", "value_name": "<peso medido> g"},
    {"id": "COLOR", "value_name": "Sortido"},
    {"id": "SIZE_GRID_ROW_ID", "value_name": "20542977:<linha do P/M>"},
    {"id": "SIZE", "value_name": "P/M"},
    {"id": "MAIN_COLOR", "value_id": "46671867", "value_name": "Multicolorido"},
    {"id": "PANTIES_NUMBER_BY_PACK", "value_name": "10"},
    {"id": "IS_KIT", "value_id": "242085", "value_name": "Sim"},
    {"id": "SELLER_SKU", "value_name": "<SKU do Kit 10 Sortido P/M>"}
  ],
  "family_name": "Kit 10 Calcinha Invisible Low Fio Sortido"
}
```

## 3. Testes

| Verificação | Resultado |
|---|---|
| `vitest`, `tsc --noEmit`, `next build` | ver o resumo da entrega |
| Ponta a ponta em Postgres local descartável (pedido → baixa → kits dependentes → cancelamento) | 4/4 |
| Navegador: galeria do kit | foto enviada em Preta aparece em P e M, na oferta exclusiva e na de todas as cores |
| Navegador: oferta parcial | cor principal corrigida só nos 2 pendentes; 2 `POST`, nenhum `PUT`; vínculos publicados idênticos |

Não verificado na API real: aceitação de `IS_KIT`, de `COLOR = "Sortido"` e dos nomes gerados. O ERP chama `/items/validate` antes de publicar; recusa ali não cria anúncio.

## 4. Migration

**Nenhuma.** A cor principal por cor é gravada no JSON de padrões já existente.

## 5. Fotos e dimensões

**Fotos:** Produtos → Famílias → família → linha do Kit N. Envie/escolha a galeria de cada cor e salve. A mesma galeria vale para os dois tamanhos e para "só Preto" e "todas as cores". Em rascunhos já criados: Central de anúncios → selecionar → "Fotos: aplicar galeria atual". Foto de unidade como principal de kit continua bloqueada.

**Peso e medidas:** família → "Gerar anúncios em massa" → "2. Padrões no Mercado Livre" → "Valem para: Somente Kit N". Preencha os quatro campos do pacote **final de envio**, com unidade (`5 cm`, `200 g`), e salve. Depois, na Central, "Aplicar padrões da família (itens não publicados)". Meça o pacote; não multiplique a unidade.

## 6. Publicar o primeiro kit

Depois do deploy:

1. Cadastre a galeria e o pacote do Kit 3.
2. Na Central, escolha uma oferta pequena: **Kit 3 Preto** (P/M e G/GG, 2 anúncios).
3. Confira o nome (deve conter "Kit 3") e aplique os padrões.
4. Operação "Publicar" → "Pré-visualizar". Só siga se disser "Apta para publicar".
5. "Confirmar e executar" (**cria anúncios reais**).
6. No Mercado Livre confira: título, 3 peças, preço, foto, tabela de medidas, quantidade em kits.

Para as 14 unidades recusadas: selecione as ofertas delas, pré-visualize "Publicar" e use "Reprocessar falhas". Os 26 publicados não são recriados.

## 7. Disponibilidade e sincronização de estoque

### Kits sortidos (199 / 100 / 66 / 50)

A regra é: nenhuma cor passa de um máximo por kit e cada kit tem um mínimo de cores (padrões: Kit 3 = 2/2, Kit 5 = 2/3, Kit 7 = 3/4, Kit 10 = 3/6, mínimo/máximo). Com muito Preto e cerca de 200 peças nas outras cores, o limite passa a ser o das outras cores. Exemplo reproduzido no banco local com saldos `[398, 80, 60, 40, 20]`: exatamente 199, 100, 66 e 50. **É uma hipótese sobre os seus saldos**; confirme com esta consulta, que só lê:

```sql
SELECT p.name AS kit, pv.sku_variation, ks.pieces, ks.min_colors, ks.max_per_color, ks.safety_stock,
       vv.value AS cor, s.available AS saldo_cor,
       public.fn_variation_sellable_quantity(p.company_id, pv.id, 'online_priority') AS kits_vendaveis
  FROM kit_specs ks
  JOIN products p ON p.id = ks.product_id
  JOIN product_variations pv ON pv.product_id = p.id
 CROSS JOIN LATERAL public.fn_mix_color_stock(p.company_id, pv.id, 'online_priority') s
  LEFT JOIN variation_values vv ON vv.id = s.color_value_id
 WHERE ks.composition_type = 'mixed' AND p.name ILIKE '%invisible low%'
 ORDER BY pv.sku_variation, s.available DESC;
```

Nenhuma regra foi alterada.

### Jobs em produção

Informado pela operação: desde 24/12 estão ativos `ml-inbound` (1 min), `ml-reconcile` (15 min), `ml-refresh-tokens` (30 min) e o webhook de pedidos e envios. O diagnóstico de 23/12 não vale mais. Não há nada a criar.

### Teste controlado (executado por você, com movimentos reais)

Use uma variação unitária publicada. Anote antes: saldo no ERP, quantidade no anúncio e disponibilidade dos kits que a usam.

| Passo | Ação | Esperado |
|---|---|---|
| Loja física | registrar a próxima venda real dessa peça | saldo −1; em até ~2 min o anúncio e os kits dependentes refletem o novo saldo |
| Mercado Livre | na primeira venda real, abrir Vendas → Marketplace | pedido importado uma vez; saldo baixa uma vez; outros canais atualizados |
| Kit | na primeira venda real de kit | baixa das peças físicas (3, 5, 7 ou 10); unidade e outros kits atualizados |
| Cancelamento | quando houver um cancelamento real | as mesmas peças voltam uma única vez |

Sem esperar uma venda: faça um ajuste de estoque real de −1, confira o anúncio e desfaça. Se o anúncio não mudar, use "Sincronizar estoque" na Central e verifique o log do job.
