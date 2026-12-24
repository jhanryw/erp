# ERP Santtorini → Executive Cockpit (Qarvon OS) — plano de integração

Proposta. Nada implementado. Depende de [2027-ERP-SECURITY-STATUS.md](2027-ERP-SECURITY-STATUS.md) e [2027-ERP-COCKPIT-METRICS.md](2027-ERP-COCKPIT-METRICS.md).

## Princípios
1. O Cockpit **não acessa o banco** e **não recebe** `service_role` nem a chave `anon`.
2. Só **agregados**. Sem nome, telefone, e-mail, CPF ou endereço de cliente.
3. Somente leitura, uma empresa por credencial: o `company_id` vem da credencial no servidor, nunca do pedido.
4. Uma definição por indicador, calculada no ERP e versionada.

## Arquitetura recomendada

```
Cockpit (servidor) ──HTTPS + token próprio──▶ ERP /api/cockpit/v1/*  ──service_role──▶ funções SQL de agregação
```

| Opção | Avaliação |
|---|---|
| **API de agregados no ERP** (recomendada) | Reusa as regras do ERP; uma superfície pequena para auditar |
| Role de banco somente leitura com views próprias | Acopla o Cockpit ao schema; views ignoram RLS se mal configuradas |
| Exportação agendada (push) | Boa para histórico; pode complementar depois. A fila `integration_outbox` hoje não tem consumidor, não contar com ela |

Requisitos da API: token exclusivo com rotação, comparado em tempo constante (`requireAutomationSecret`, a confirmar se serve); limite de requisições; log de acesso; sem CORS; rota liberada no middleware por caminho específico, nunca por prefixo amplo.

Contrato sugerido: `GET /summary?from&to`, `/dre?month`, `/inventory`, `/breakdown?dim=channel|category|product|modality`, `/quality`. Toda resposta traz `as_of`, `definition_version`, período e avisos de qualidade; indicador não controlado volta `null` com motivo.

Funções SQL novas devem nascer com `REVOKE ALL ... FROM PUBLIC, anon, authenticated`, `GRANT` só a `service_role`, `search_path` fixo e filtro de empresa obrigatório.

## Fases e portões

| Fase | Entrega | Só começa quando |
|---|---|---|
| 0. Evidência | V00–V14 rodadas e resultados analisados; snapshot guardado | aprovação desta verificação |
| 1. Fechar exposição | P0 do relatório de segurança, com smoke tests e rollback | Fase 0 |
| 2. Base de schema | `pg_dump --schema-only` datado; lista de migrations aplicadas; decidir as duas não commitadas | Fase 1 |
| 3. Isolamento e definições | P1: RLS/policies, empresa nas views; decisões 1–5 das métricas | Fase 2 |
| 4. API do Cockpit | Agregados principais (faturamento, pedidos, ticket, DRE, estoque) com testes em Postgres local | **Portão:** nenhum dado legível por `anon` |
| 5. Ampliação | Parado, giro, canais, categorias, contas a pagar; snapshot diário de estoque | Fase 4 estável |

**Conciliação para aceitar a Fase 4:** um mês fechado deve bater entre API, DRE da tela e consulta SQL direta, com diferenças explicadas.

## Cuidados de integração
| Área | Cuidado |
|---|---|
| PDV | Agregação não pode competir com venda: consultas curtas, cache de alguns minutos |
| Estoque | Ler `stock_balances`; nunca gravar |
| Webhooks e marketplaces | Sem mudança; o Cockpit não consome eventos |
| Financeiro | Cancelamento parcial e pagamento agendado mudam números: fixar `definition_version` |
| Multiempresa | Não habilitar segunda empresa antes de corrigir matviews e views |

## Aguardando aprovação
1. Executar a Fase 0 (você roda o SQL e envia os resultados).
2. Aprovar as correções P0 comprovadas no código (rota de debug e grants da DRE nova).
3. Confirmar a arquitetura de API de agregados.
4. Informar quais outras aplicações usam o mesmo projeto Supabase.
