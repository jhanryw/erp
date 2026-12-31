# Meta Conversions API — implementação (30/12/2026)

Envio histórico e automático das compras do ERP ao pixel existente. **Nada foi ativado, aplicado em produção ou enviado à Meta.** Alterações sem commit.

## O que foi feito

- **Tela:** Configurações → "Integrações · Meta Ads" (só admin): dataset, token, teste de conexão, envio de 1 venda como teste, prévia e envio do histórico, automação liga/desliga, contadores, histórico de envios e reprocessamento.
- **Controle:** tabela `meta_capi_events`, uma linha por venda (`event_id = erp:<empresa>:sale:<id>`), usada pelo histórico e pelo automático.
- **Automático:** job a cada 5 min envia vendas criadas **depois** da ativação, com 1 h de carência. Lê a tabela de vendas, não a fila antiga de eventos.
- **Sem mudança** em PDV, cadastro de vendas, origem da cliente, funções de venda, Nuvemshop, campanhas ou pixel. Em arquivos existentes: um cartão na tela de Configurações e um tipo na auditoria.

## Regras aplicadas

- **Enviadas:** vendas pagas dos canais `pos`, `manual`, `whatsapp`, pedidos de atacado e vendas antigas sem canal, com telefone ou e-mail válido.
- **Fora:** Nuvemshop, marketplaces, canal desconhecido, origem "site" sem canal, canceladas, devolvidas, não pagas, trocas, valor zero, cliente avulso ou sem identificação.
- **`action_source`:** entrega → `chat` (limite de 7 dias); retirada/balcão → `physical_store` (62 dias).
- **Valor:** pagamentos líquidos da venda (frete incluso, já sem desconto e cashback), menos reembolsos.
- **Dados:** telefone, e-mail, nome, sobrenome, cidade, UF, CEP, país e ID interno, todos em SHA-256. CPF nunca.
- **Falhas:** temporárias são repetidas (1, 5, 30, 120, 360 min; 6 tentativas); token inválido pausa sem gastar tentativa; evento recusado é isolado do lote.

## Resultado dos testes

| Verificação | Resultado |
|---|---|
| Suíte completa (`vitest`) | 2.961 passaram, 21 pulados, 0 falhas |
| Typecheck e `next build` | sem erros |
| Migration da tabela em Postgres local | reaplicação, unicidade, bloqueio de `anon`/`authenticated`, 3 claims concorrentes, retomada após reinício |
| Consulta de diagnóstico em Postgres local | executa |

Os testes novos cobrem a sua lista: canais elegíveis e excluídos, normalização e hash, duplicidade, cliques e vendas simultâneas, falha temporária, token inválido, rate limit, interrupção e retomada, reprocessamento, limite de idade, data original e valor pago.

**Não verificado** (depende de produção):
- nenhuma chamada real à Meta; o cliente foi testado com respostas simuladas;
- leitura no Supabase real (testada com cliente simulado) e o esquema de produção;
- a tela no navegador (não há banco acessível daqui);
- se a Meta aceita `physical_store` entre 8 e 62 dias (a documentação diverge);
- se o token do Gerenciador de Eventos permite a leitura usada em "Testar conexão"; se recusar, o envio ainda pode funcionar;
- a migration do agendamento (usa `pg_net` e `vault`).

## Ativação em produção (só com a sua autorização)

1. Conferir no EasyPanel: `INTEGRATION_SECRETS_MASTER_KEY_V1`, `INTEGRATION_SECRETS_CURRENT_KEY_VERSION` e `CRON_SECRET`.
2. Aplicar `supabase/migrations/202612301000_meta_capi_events.sql`.
3. Fazer commit e deploy.
4. Aplicar `supabase/migrations/202612301100_meta_capi_cron.sql` (não envia nada por si só).
5. Na tela: salvar Dataset ID `3523297524489964` e o token (gerado no Gerenciador de Eventos → Configurações → API de Conversões).
6. Abrir **Enviar histórico de compras** e conferir os números **sem confirmar**.
7. Enviar 1 venda como teste (é uma venda real e conta) e conferir no Gerenciador de Eventos.
8. Confirmar o histórico e ligar a automação.

## Riscos que continuam

- Venda por WhatsApp retirada na loja sai como loja física (limite aceito em D1).
- O envio não pode ser desfeito: venda cancelada depois de enviada continua na Meta.
- Não há campo de recusa de compartilhamento (não foi alterado o cadastro). Vale atualizar o aviso de privacidade.
- Compras offline entram no mesmo pixel usado pelos conjuntos do site; acompanhe os resultados nos primeiros dias.
