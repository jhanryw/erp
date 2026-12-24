// CONSULTA SOMENTE LEITURA do status de UMA NF-e na Focus (GET /v2/nfe/{ref}), para rodar no container do ERP.
// Não emite, não reenvia, não grava nada no ERP. Token (emissão, produção) decifrado só em memória.
// Uso: node focus-nfe-consulta-container.mjs [ref]   (padrão: qarvon-1-1243-nfe-producao)
import { createDecipheriv } from 'node:crypto'
const REF = process.argv[2] || 'qarvon-1-1243-nfe-producao'
const dec = (c, v, env) => {
  const k = Buffer.from(env[`INTEGRATION_SECRETS_MASTER_KEY_V${v}`] || '', 'base64')
  if (k.length !== 32) throw new Error('chave mestra ausente/inválida')
  const p = Buffer.from(c, 'base64'); const d = createDecipheriv('aes-256-gcm', k, p.subarray(0, 12)); d.setAuthTag(p.subarray(12, 28))
  return Buffer.concat([d.update(p.subarray(28)), d.final()]).toString('utf8')
}
const rest = async (env, path) => {
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } })
  if (!r.ok) throw new Error(`falha ao ler o banco (HTTP ${r.status})`)
  return r.json()
}
async function main(env = process.env) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('rode dentro do container do ERP')
  const [i] = await rest(env, 'company_integrations?select=id&company_id=eq.1&provider=eq.focus_nfe')
  const [s] = await rest(env, `integration_secrets?select=ciphertext,key_version&integration_id=eq.${i?.id}&company_id=eq.1&key=eq.emission_token_producao`)
  if (!s) throw new Error('emission_token_producao não encontrado')
  const token = dec(s.ciphertext, s.key_version, env)
  const res = await fetch(`https://api.focusnfe.com.br/v2/nfe/${encodeURIComponent(REF)}`, { method: 'GET', headers: { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}` } })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Focus respondeu HTTP ${res.status}${typeof j?.codigo === 'string' ? ` (${j.codigo})` : ''}`)
  const ch = j.chave_nfe ? String(j.chave_nfe).replace(/^NFe/, '') : null
  console.log(JSON.stringify({
    ref: REF, status: j.status ?? null, status_sefaz: j.status_sefaz ?? null,
    mensagem_sefaz: typeof j.mensagem_sefaz === 'string' ? j.mensagem_sefaz.slice(0, 300) : null,
    numero: j.numero ?? null, serie: j.serie ?? null,
    chave_nfe: ch, chave_aamm: ch ? ch.slice(2, 6) : null, chave_numero: ch ? Number(ch.slice(25, 34)) : null,
    tem_protocolo: !!j.protocolo_nota_fiscal?.numero_protocolo, tem_xml: !!j.caminho_xml_nota_fiscal, tem_danfe: !!j.caminho_danfe,
  }, null, 2))
}
main().catch((e) => { console.error('Erro:', e.message); process.exit(1) })
