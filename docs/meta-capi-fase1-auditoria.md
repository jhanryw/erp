# Meta Conversions API — Fase 1: auditoria (30/12/2026)

Somente auditoria. Nenhum código, migration ou dado foi alterado, e nada foi enviado à Meta.
Arquivo criado junto: `docs/sql/meta-capi-auditoria-readonly.sql` (somente leitura).

**Origem das informações:** *código* = repositório; *Meta* = leitura da sua conta de anúncios hoje;
*docs* = documentação oficial da Meta consultada hoje; *banco 06/11* = `docs/veredito-tecnico-erp-santtorini.md`.
O banco de produção não é acessível daqui.

## 0. O que muda o plano

1. **O pixel já recebe compras do site.** "Pixel da Santtorini" (`3523297524489964`) recebe Pixel + CAPI de `santtorini.com`. Últimos 28 dias: 4 `Purchase`, qualidade de correspondência 8,0. Quatro conjuntos de anúncios usam esse evento para otimização. Excluir a Nuvemshop no ERP é obrigatório.
2. **O ERP não sabe se a venda foi na loja, no WhatsApp ou no Instagram.** Todo o PDV grava `sales_channel='pos'`. `sale_origin` é origem de *marketing* (como a cliente conheceu a marca), não o meio do atendimento.
3. **Histórico curto.** A Meta aceita eventos de servidor de até 7 dias; para `physical_store` as páginas de offline falam em até 62 dias. Na melhor hipótese, só entram vendas desde ~29/10/2026.
4. **Muitas vendas não têm cliente.** Na auditoria de negócio (até 02/12), o "Cliente Avulso" era ~55–65% das vendas recentes. Sem telefone ou e-mail não há correspondência útil.
5. **Ativar sem corte de data é perigoso.** A fila de eventos (`integration_outbox`) tinha 551 eventos parados em 06/11 (banco 06/11). Um consumidor da Meta que os processasse enviaria histórico sem a sua confirmação.

## 1. Diagnóstico técnico

**Stack:** Next.js 14, Supabase self-hosted (Postgres), EasyPanel; `pg_cron` + `pg_net` disponíveis.

**Reaproveitável (código):**

| Peça | Onde | Uso na Meta |
|---|---|---|
| Transactional outbox | `integration_outbox`; `sale.completed` gravado dentro de `rpc_create_sale` e da importação de pedidos de canal | Gatilho da automação |
| Entregas por destino | `integration_event_deliveries` (já aceita `'meta'`), claim com `SKIP LOCKED` | Modelo de fila/retry |
| Config + segredos | `company_integrations` (já aceita provider `'meta'`), `integration_secrets` (AES-256-GCM) | Dataset ID e token |
| Runner | `POST /api/jobs/integrations/run` (Bearer `CRON_SECRET`) | Modelo de job |
| Telefone | `normalizePhoneBR` (`src/lib/utils/phone.ts`) | Base do `ph` |
| Auditoria e papéis | `auditLog`, `requireRole`/`requirePageRole` | Acesso só admin |

**Não existe:** nenhum código de Conversions API, tabela de eventos da Meta, registro de consentimento em uso ou marca de "venda de teste".

**Outros pontos:**
- O job do outbox nunca rodou (banco 06/11). Confirmar se continua assim.
- O catálogo de atacado tem Pixel próprio, configurável (`PageView`, `ViewContent`, `AddToCart`, `InitiateCheckout`; **não** dispara `Purchase`).
- Segurança (banco 06/11): o papel `anon` recebia privilégios em toda tabela nova. Há migration posterior (`202612241200`), sem confirmação de aplicação. As tabelas novas precisam de RLS **e** `REVOKE` explícito.

## 2. Diagnóstico quantitativo — pendente

Rodar `docs/sql/meta-capi-auditoria-readonly.sql` no SQL Editor de produção e colar o JSON. Ele devolve só contagens e somas: totais e datas; status; canal × origem × entrega × varejo/atacado; classes de elegibilidade; janelas de 7/30/60/62/90/180/365 dias e total; qualidade de telefone, e-mail, nome, cidade, UF e CEP; duplicidades; fila, integrações e jobs.

Testado num Postgres local com esquema mínimo, não contra o esquema de produção.

Referências antigas, que **não substituem** a consulta: 546 `sale.completed` entre 17/08 e 06/11; faturamento líquido ~R$ 18,6 mil/mês e ticket ~R$ 84 (até 02/12).

## 3. Estrutura de vendas e clientes

- `sales`: `id`, `sale_number` (`SNT-AAAAMMDD-NNNN`), `customer_id`, `status`, `total`, `sale_date` (data de Brasília), `created_at`, `sales_channel`, `sale_origin`, `sale_type`.
- `sale_items` → `product_variations` → `products`; pagamentos em `sale_payments`.
- Entrega/retirada em `shipments.delivery_mode`; endereço em `sale_recipients` e `customer_addresses`.
- `customers`: `name` (um campo só), `phone` (texto livre), `phone_e164`, `email`, `city`, `state`; CEP só nos endereços.
- **Momento da conclusão:** as funções de venda gravam `status='paid'` na criação. Não há confirmação posterior de pagamento. `invoice` significa "a combinar" (não pago).
- **Valor pago (fonte proposta):** `sales.total` (já líquido de desconto e cashback, inclui frete), conferido com `SUM(sale_payments.net_amount)`.
- **Data do evento:** `created_at`. A função de venda fixa `sale_date` no dia do registro; venda lançada depois sai com a data do lançamento.

**Mudanças posteriores:**

| Caso | Efeito no ERP | Tratamento proposto |
|---|---|---|
| Cancelamento / devolução total | `status` muda | Se ainda não enviado, ignorar. Se já enviado, a Meta não permite retirar pelo evento |
| Troca parcial | venda-filha com nota `Troca — Venda #N`, total = diferença paga | Não enviar (decisão D4) |
| Troca total | original vira `returned`; filha pode ter total 0 | Nada é enviado se ainda não saiu |
| Correção manual (ex.: venda 1269) | altera `total` | Vale o valor no momento do envio |

## 4. Identificação dos canais

Ordem de classificação (a primeira que bater decide):

| Regra | Decisão |
|---|---|
| `status` cancelled/returned, pending, ou pagamento `invoice` | excluir |
| `sales_channel` = mercadolivre / shopee | excluir |
| `sales_channel='nuvemshop'`, vínculo em `pedidos.sale_id` ou nota "Pedido Nuvemshop" | excluir |
| `sales_channel='wholesale_site'` | decisão D3 |
| `sale_origin='website'` sem os sinais acima | ambíguo: não enviar |
| nota "Troca — Venda #" | decisão D4 |
| `total <= 0` | excluir |
| `pos`, `manual`, `whatsapp` ou sem canal (antigas) | elegível |

Canal novo ou desconhecido fica **fora** por padrão (lista de permitidos, não de bloqueados). Vendas antigas sem canal só são separadas da Nuvemshop pelo vínculo ou pela nota.

**`action_source`** (`physical_store`, `chat`, `phone_call`, `other`, etc.): proposta na decisão D1.

## 5. Qualidade dos dados

Confirmado no código (quantidades dependem da consulta):
- `phone` nunca é normalizado na tela; `phone_e164` só é preenchido em cadastros/edições a partir de agosto e no webhook Nuvemshop. A integração deve normalizar na hora do envio.
- Nome em campo único: `fn` = primeira palavra, `ln` = restante. Sem sobrenome, omitir `ln`.
- E-mail opcional e provavelmente raro no balcão.
- Cliente avulso deve ser excluído do `user_data` (senão pessoas diferentes viram uma só).
- Não há endereço no cadastro simples; cidade/UF/CEP serão parciais.

## 6. Problemas encontrados

1. Meio de atendimento não registrado (item 0.2).
2. `sale_origin='website'` pode ser escolhido à mão no PDV: ambíguo.
3. Venda de troca identificada só por texto na nota.
4. Sem marca de venda de teste.
5. Fila de eventos parada e sem agendamento.
6. Pedidos da Nuvemshop: a última venda no ERP era de 18/08 (banco 06/11), mas o pixel mostra 4 compras no site nos últimos 28 dias. **Vale verificar o webhook** (pode ser também compra de teste ou pedido não pago).
7. Sem registro de consentimento ou recusa de compartilhamento por cliente.

## 7. Vendas elegíveis

Sairá da consulta (`por_classe_de_elegibilidade` e `por_janela`). Regra: elegível = venda direta **e** cliente real com telefone válido ou e-mail válido. Nome, cidade e CEP complementam, mas sozinhos não contam. CPF nunca é enviado.

## 8. Limitações da Meta (docs, v27.0 de 04/11/2026)

- **Antiguidade:** `event_time` até 7 dias; um evento mais antigo faz a requisição inteira ser recusada. As páginas de offline/loja física dizem para enviar `physical_store` em até 62 dias, sem declarar regra de recusa. **As páginas divergem**; a faixa 8–62 dias precisa ser validada num dataset de teste.
- **Lote:** até 1.000 eventos. Há textos divergentes sobre falha parcial; o envio deve validar antes e separar o histórico por idade e fonte.
- **Deduplicação:** `event_id` + `event_name`. Entre Pixel e servidor, janela de 48 h; para offline, até 7 dias. Não serve como proteção principal.
- **Hash SHA-256:** `em` minúsculo sem espaços; `ph` só dígitos com 55; `fn`/`ln`/`ct` minúsculos sem pontuação (`ct` sem espaços); `st`, `zp`, `country` normalizados.
- **Teste:** eventos com `test_event_code` **não são descartados**; contam para mensuração e segmentação. Nunca testar com compra fictícia no pixel real.
- **Token:** gerado no Gerenciador de Eventos; não exige App Review.
- **Mensagens:** otimização de compra em anúncios de WhatsApp/Messenger usa o fluxo `business_messaging` (com `ctwa_clid` e permissões próprias). A documentação lida **não** diz que compras offline habilitam isso. Fora deste escopo.
- **Não verificado:** se os conjuntos atuais (conversão no site) passam a considerar compras offline do mesmo dataset. Conferir no Gerenciador antes de ativar.

## 9. Arquitetura proposta

```
venda (rpc) ──► integration_outbox (sale.completed, mesma transação)
                        │
     job a cada 5 min   ▼
     elegibilidade ──► meta_capi_events  ◄── "Enviar histórico" (mesma tabela)
                        │  UNIQUE (company_id, sale_id)
     job de envio      ▼
     relê a venda ──► normaliza + hash ──► Graph API ──► sent / failed / skipped
```

- **Uma única tabela de controle** para histórico e tempo real: uma linha por venda, `event_id = santtorini:sale:<id>`, `order_id = sale_number`.
- **Sem dados pessoais na tabela:** normalização e hash acontecem no envio; guarda só IDs, valor, status, tentativas e erro sanitizado.
- **Carência de 1 h** antes do envio em tempo real, para absorver cancelamentos; status revalidado na hora.
- **Corte de ativação:** a automação só considera vendas criadas depois de ligada. O passado só entra pelo botão.
- **Rede de segurança:** varredura diária das vendas elegíveis sem linha na tabela (não depende do outbox).
- **Estados:** pending, processing, sent, failed (retry com backoff), dead, skipped, too_old.
- **Nenhuma chamada HTTP dentro da venda;** o PDV não muda.
- **"Aceito pela API" ≠ "atribuído a anúncio";** a tela mostrará só o primeiro.

## 10. Migrations necessárias

1. `meta_capi_events` (controle/fila, índices, `UNIQUE (company_id, sale_id)`).
2. `meta_capi_batches` (execuções do histórico; índice único para só um lote ativo, contra clique duplo).
3. Funções de enfileirar e reivindicar (`SKIP LOCKED`, recuperação de `processing` preso), só para `service_role`.
4. RLS sem política pública + `REVOKE` de `anon`/`authenticated`.
5. Jobs `pg_cron` (aplicados desligados; segredo via `vault`).

`company_integrations` e `integration_secrets` já servem. Nenhuma alteração nas funções de venda.

## 11. Plano de implementação

1. Migrations + testes SQL em Postgres local.
2. Elegibilidade, normalização e hash (funções puras, com testes).
3. Cliente Graph API (erros transitórios × permanentes, rate limit).
4. Enfileiramento e envio (idempotência, concorrência, reinício, retomada).
5. Tela **Configurações → Integrações → Meta Ads**, só admin (a área de Configurações hoje libera gerente): status, dataset, token mascarado, versão da API, teste, prévia do histórico, reprocessamento.
6. Painel e histórico de eventos.
7. Testes da sua lista, incluindo regressão de venda/estoque/financeiro.
8. Validação num **dataset de teste** separado.
9. Produção desligada até a sua autorização.

## 12. Riscos e decisões pendentes

**Riscos:** duplicar compra do site; inflar ou distorcer sinal de campanhas que otimizam no mesmo pixel; disparo acidental do histórico; baixa correspondência por falta de identificação; classificar venda remota como loja física; envio de dados pessoais sem base legal registrada.

**LGPD:** o hash não dispensa base legal. Atualizar o aviso de privacidade, aceitar os termos de dados de clientes da Meta e ter como excluir uma cliente que se oponha (proponho um campo de recusa no cadastro). Recomendo validar com quem cuida da parte jurídica.

**Decisões (com a minha recomendação):**

| # | Questão | Recomendação |
|---|---|---|
| D1 | Como definir `action_source`? | Sem pedir nada à vendedora: entrega → `chat`; retirada/balcão → `physical_store`. Limite: venda por WhatsApp retirada na loja sai como física, e entrega de compra feita na loja sai como `chat`. Alternativa precisa: um campo "atendimento" no PDV |
| D2 | Valor com frete? | Sim, o total pago |
| D3 | Pedidos do catálogo de atacado fechados pela equipe | Enviar: a venda é fechada no atendimento e o catálogo não dispara `Purchase` |
| D4 | Venda de troca com diferença | Não enviar |
| D5 | Venda sem telefone nem e-mail | Não enviar (marcar `skipped`) |
| D6 | Mesmo pixel do site ou dataset separado? | Mesmo pixel (é o seu objetivo), depois de conferir o efeito nos conjuntos atuais |
| D7 | Fila antiga do outbox | Meta ignora tudo anterior à ativação; descarte dos demais destinos é decisão separada |

**Para avançar:** o JSON da consulta e as respostas de D1–D7.

## Fontes (docs da Meta)

- https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event
- https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters
- https://developers.facebook.com/docs/marketing-api/conversions-api/offline-events
- https://developers.facebook.com/docs/marketing-api/conversions-api/using-the-api
- https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events
- https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging
- https://developers.facebook.com/docs/marketing-api/conversions-api/get-started
- https://developers.facebook.com/docs/graph-api/changelog
