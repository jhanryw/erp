-- =============================================================================
-- SNAPSHOT DE PERMISSÕES — rode ANTES de qualquer correção (SOMENTE LEITURA)
-- Finalidade: guardar o estado atual de GRANT/RLS para permitir ROLLBACK exato.
-- Salve a saída (CSV) fora do repositório. Não contém dados de negócio nem segredos:
-- só nomes de objetos e as listas de privilégios (ACL).
-- =============================================================================

-- ===== S01 | Tabelas: RLS e ACL atuais (schema public) ==========================
SELECT c.relname AS tabela, c.relrowsecurity AS rls_ligado, coalesce(c.relacl::text,'(padrão do dono)') AS acl
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p')
ORDER BY c.relname;

-- ===== S02 | Funções: assinatura e ACL atuais (schema public, apenas rpc_* e auxiliares de venda) ==
SELECT p.oid::regprocedure::text AS assinatura, p.prosecdef AS security_definer,
       coalesce(p.proacl::text,'(padrão: EXECUTE para PUBLIC)') AS acl
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.prokind='f' AND p.prorettype <> 'trigger'::regtype
  AND (p.proname LIKE 'rpc\_%' ESCAPE '\' OR p.prosecdef)
ORDER BY 1;

-- ===== S03 | Policies atuais (nomes e comandos; sem expressões) =================
SELECT schemaname AS schema, tablename AS tabela, policyname AS policy, cmd, roles::text AS papeis
FROM pg_policies WHERE schemaname IN ('public','crm','messaging','attribution','analytics')
ORDER BY 1,2,3;

-- ===== S04 | Default privileges atuais (origem do problema) =====================
SELECT pg_get_userbyid(defaclrole) AS dono, defaclnamespace::regnamespace::text AS schema,
       defaclobjtype::text AS tipo, defaclacl::text AS acl
FROM pg_default_acl ORDER BY 2,3,1;
