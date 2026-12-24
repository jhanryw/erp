-- NÃO EXECUTADO. Alinha o ERP ao que JÁ está correto na Focus, para a sincronização cadastral não
-- omitir (e possivelmente apagar) complemento e telefone. Compare-and-set: só preenche se estiver nulo.
-- Valores lidos da Focus pela consulta do container (16/11/2026). Não toca em fiscal_documents.

-- ANTES
select complemento, telefone from public.company_fiscal_settings where company_id = 1;

update public.company_fiscal_settings
   set complemento = 'Loja L31'
 where company_id = 1 and complemento is null;

update public.company_fiscal_settings
   set telefone = '(84) 99978-2677'
 where company_id = 1 and telefone is null;

-- DEPOIS
select complemento, telefone, razao_social, crt from public.company_fiscal_settings where company_id = 1;
