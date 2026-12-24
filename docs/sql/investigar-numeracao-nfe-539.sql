-- SOMENTE LEITURA — investigação da rejeição 539 (duplicidade de NF-e, chave diferente). Venda 1243.
-- A chave de acesso tem AAMM nas posições 3-6: substr(access_key,3,4) = '2608' => agosto/2026.

-- 1) Todas as NF-e (modelo 55) da empresa 1, em ordem de número.
select id, sale_id, environment, status, number, series,
       substr(access_key,3,4) as aamm_chave,
       access_key is not null as tem_chave, authorization_protocol is not null as tem_protocolo,
       xml_path is not null as tem_xml, danfe_path is not null as tem_danfe,
       status_sefaz, left(status_message, 200) as msg,
       coalesce(authorized_at, issued_at, created_at) as data_ref, provider_ref
from public.fiscal_documents
where company_id = 1 and document_type = 'nfe'
order by environment, nullif(number,'')::int nulls last, id;

-- 2) A nota de agosto com número 3 / série 1, se o ERP a conhece.
select id, sale_id, status, number, series, access_key, authorization_protocol, status_sefaz,
       authorized_at, provider_ref, xml_path, danfe_path
from public.fiscal_documents
where company_id = 1 and document_type = 'nfe' and environment = 'producao'
  and number = '3' and series = '1';

-- 3) Documento 32 (venda 1243): resposta bruta e payload enviado (sem dados pessoais do destinatário).
select id, status, number, series, status_sefaz, status_message, submission_error_code,
       provider_payload,
       request_payload - 'cpf_destinatario' - 'nome_destinatario' - 'logradouro_destinatario'
                       - 'numero_destinatario' - 'bairro_destinatario' - 'cep_destinatario'
                       - 'telefone_destinatario' - 'email_destinatario' as request_payload_sem_pii
from public.fiscal_documents where id = 32;

-- 4) O ERP envia numero/serie? (se vier nulo/ausente, a numeração é da Focus)
select request_payload ? 'numero' as envia_numero, request_payload ? 'serie' as envia_serie
from public.fiscal_documents where id = 32;
