'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EXCLUSION_LABELS, type ExclusionReason } from '@/lib/meta-capi/eligibility'
import type { MetaConfigView } from '@/services/integrations/meta-capi/config'
import type { DashboardData } from '@/services/integrations/meta-capi/dashboard'
import type { EventStatus, Preview } from '@/services/integrations/meta-capi/engine'

const API = '/api/integrations/meta-capi'

const STATUS_LABELS: Record<EventStatus, string> = {
  pending: 'Aguardando',
  processing: 'Em processamento',
  sent: 'Aceito pela Meta',
  failed: 'Falha',
  skipped: 'Ignorado',
  too_old: 'Fora do prazo',
}

const money = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const date = (v: string | null) => (v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const inputClass = 'w-full rounded-lg border border-border bg-bg-overlay px-3 py-2 text-sm text-text-primary'

export function MetaAdsIntegration() {
  const [config, setConfig] = useState<MetaConfigView | null>(null)
  const [dashboard, setDashboard] = useState<DashboardData | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [datasetId, setDatasetId] = useState('')
  const [token, setToken] = useState('')
  const [testCode, setTestCode] = useState('')
  const [filter, setFilter] = useState<EventStatus | ''>('')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`${API}?page=${page}${filter ? `&status=${filter}` : ''}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return setLoadError(json.error ?? 'Não foi possível carregar.')
    setLoadError(null)
    setConfig(json.config)
    setDashboard(json.dashboard)
    setDatasetId((current) => current || json.config.datasetId || '')
  }, [page, filter])

  useEffect(() => { void load() }, [load])

  // Enquanto houver fila, atualiza o progresso.
  const inFlight = (dashboard?.counts.pending ?? 0) + (dashboard?.counts.processing ?? 0)
  useEffect(() => {
    if (!inFlight) return
    const timer = setInterval(() => void load(), 10_000)
    return () => clearInterval(timer)
  }, [inFlight, load])

  async function call(method: 'PUT' | 'POST', body: Record<string, unknown>) {
    setBusy(true)
    try {
      const res = await fetch(API, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(json.error ?? 'Operação não concluída.')
        return null
      }
      return json
    } catch {
      toast.error('Falha de comunicação.')
      return null
    } finally {
      setBusy(false)
      void load()
    }
  }

  async function save() {
    const json = await call('PUT', { datasetId: datasetId || undefined, token: token || undefined })
    if (json) { setToken(''); toast.success('Configuração salva.') }
  }

  async function toggleAutomation() {
    const enable = !config?.automationEnabled
    const message = enable
      ? 'Ligar o envio automático? Vendas pagas a partir de agora serão enviadas à Meta cerca de 1 hora depois.'
      : 'Desligar o envio automático?'
    if (!window.confirm(message)) return
    if (await call('PUT', { automationEnabled: enable })) toast.success(enable ? 'Automação ligada.' : 'Automação desligada.')
  }

  async function openPreview() {
    const json = await call('POST', { action: 'preview' })
    if (json) setPreview(json.preview)
  }

  async function confirmHistory() {
    if (!preview) return
    if (!window.confirm(`Enviar ${preview.eligible} compras (${money(preview.eligibleValue)}) ao dataset ${config?.datasetId}? Não é possível desfazer.`)) return
    const json = await call('POST', { action: 'enqueue_history' })
    if (json) { setPreview(null); toast.success(`${json.count} compras na fila.`) }
  }

  async function retry() {
    const json = await call('POST', { action: 'retry' })
    if (json) toast.success(`${json.count} eventos voltaram para a fila.`)
  }

  async function testConnection() {
    const json = await call('POST', { action: 'test_connection' })
    if (json) toast.success(json.message)
  }

  async function testEvent() {
    if (!window.confirm('A Meta não descarta eventos de teste: a venda real mais recente será contabilizada e não será reenviada. Continuar?')) return
    const json = await call('POST', { action: 'test_event', testEventCode: testCode })
    if (json) toast.success(json.message)
  }

  if (loadError) return <div className="card p-5 text-sm text-text-muted">{loadError}</div>
  if (!config || !dashboard) return <div className="card p-5 text-sm text-text-muted">Carregando…</div>

  const retryable = dashboard.counts.failed + dashboard.counts.skipped
  const pages = Math.max(1, Math.ceil(dashboard.total / 50))

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link href="/configuracoes">
          <Button variant="ghost" size="icon" aria-label="Voltar"><ArrowLeft className="h-4 w-4" /></Button>
        </Link>
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Meta Ads</h2>
          <p className="text-sm text-text-muted">Envio das compras do ERP ao pixel pela API de Conversões ({config.graphVersion})</p>
        </div>
      </div>

      <div className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{config.configured ? 'Configurada' : 'Não configurada'}</Badge>
          <Badge>{config.automationEnabled ? `Automação ligada desde ${date(config.activatedAt)}` : 'Automação desligada'}</Badge>
        </div>
        {config.lastError && <p className="text-sm text-red-500">Último erro da Meta: {config.lastError}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-text-muted">Dataset ID (Pixel)
            <input className={inputClass} value={datasetId} inputMode="numeric" onChange={(e) => setDatasetId(e.target.value.trim())} />
          </label>
          <label className="text-xs text-text-muted">Token de acesso {config.tokenHint ? `(salvo: ${config.tokenHint})` : ''}
            <input className={inputClass} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={config.tokenHint ? 'Deixe em branco para manter' : ''} />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={save} disabled={busy || !datasetId}>Salvar</Button>
          <Button variant="ghost" onClick={testConnection} disabled={busy || !config.configured}>Testar conexão</Button>
          <Button variant="ghost" onClick={toggleAutomation} disabled={busy || !config.configured}>
            {config.automationEnabled ? 'Desligar automação' : 'Ligar automação'}
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-text-muted">Código de teste (Gerenciador de Eventos)
            <input className={inputClass} value={testCode} onChange={(e) => setTestCode(e.target.value.trim())} placeholder="TEST12345" />
          </label>
          <Button variant="ghost" onClick={testEvent} disabled={busy || !config.configured || !testCode}>Enviar 1 venda como teste</Button>
        </div>
      </div>

      <div className="card p-5 space-y-3">
        <h3 className="text-sm font-semibold text-text-primary">Histórico de compras</h3>
        <p className="text-xs text-text-muted">
          A Meta aceita compras de loja física de até 62 dias e de atendimento remoto (entrega) de até 7 dias. A data original é preservada.
        </p>
        <Button onClick={openPreview} disabled={busy}>{busy ? 'Aguarde…' : 'Enviar histórico de compras'}</Button>
        {preview && (
          <div className="space-y-2 text-sm text-text-secondary">
            <p><strong>{preview.eligible}</strong> compras elegíveis, <strong>{money(preview.eligibleValue)}</strong>
              {preview.periodFrom && <> — de {date(preview.periodFrom)} a {date(preview.periodTo)}</>}</p>
            <p className="text-xs">Loja física: {preview.byActionSource.physical_store} · Entrega (chat): {preview.byActionSource.chat}</p>
            <p className="text-xs">
              Vendas no ERP: {preview.found} · Já enviadas: {preview.alreadySent} · Na fila: {preview.alreadyQueued} · Com falha: {preview.previouslyFailed}
            </p>
            <ul className="text-xs text-text-muted">
              {(Object.keys(preview.excluded) as ExclusionReason[]).filter((k) => preview.excluded[k] > 0).map((k) => (
                <li key={k}>{EXCLUSION_LABELS[k]}: {preview.excluded[k]}</li>
              ))}
            </ul>
            <p className="text-xs">Dataset de destino: {config.datasetId ?? 'não configurado'}</p>
            <div className="flex gap-2">
              <Button onClick={confirmHistory} disabled={busy || !config.configured || preview.eligible === 0}>Confirmar envio</Button>
              <Button variant="ghost" onClick={() => setPreview(null)}>Cancelar</Button>
            </div>
          </div>
        )}
      </div>

      <div className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-text-primary">Envios</h3>
          <Button variant="ghost" onClick={retry} disabled={busy || !config.configured || retryable === 0}>Reprocessar falhas e ignorados ({retryable})</Button>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-text-secondary">
          {(Object.keys(STATUS_LABELS) as EventStatus[]).map((s) => <span key={s}>{STATUS_LABELS[s]}: <strong>{dashboard.counts[s]}</strong></span>)}
        </div>
        <p className="text-xs text-text-muted">
          Valor aceito: {money(dashboard.sentValue)} · Último envio: {date(dashboard.lastSentAt)} · Último erro: {date(dashboard.lastErrorAt)}.
          “Aceito pela Meta” significa recebido pela API, não que a compra veio de um anúncio.
        </p>
        <select className={`${inputClass} max-w-xs`} value={filter} onChange={(e) => { setFilter(e.target.value as EventStatus | ''); setPage(1) }} aria-label="Filtrar por status">
          <option value="">Todos os status</option>
          {(Object.keys(STATUS_LABELS) as EventStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </select>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-text-muted">
              <tr>{['Venda', 'Data da compra', 'Canal', 'Valor', 'Status', 'Tentativas', 'Enviado em', 'Erro'].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="text-text-secondary">
              {dashboard.items.map((i) => (
                <tr key={i.saleId} className="border-t border-border">
                  <td className="py-2 pr-3"><Link className="underline" href={`/vendas/${i.saleId}`}>{i.saleNumber ?? i.saleId}</Link></td>
                  <td className="py-2 pr-3 whitespace-nowrap">{date(i.saleDate)}</td>
                  <td className="py-2 pr-3">{i.channel ?? '—'}{i.actionSource === 'chat' ? ' · entrega' : ''}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{money(i.value)}</td>
                  <td className="py-2 pr-3">{STATUS_LABELS[i.status]}</td>
                  <td className="py-2 pr-3">{i.attempts}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{date(i.sentAt)}</td>
                  <td className="py-2 pr-3">{i.error ?? ''}</td>
                </tr>
              ))}
              {dashboard.items.length === 0 && <tr><td colSpan={8} className="py-4 text-center text-text-muted">Nenhum envio ainda.</td></tr>}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <Button variant="ghost" onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>Anterior</Button>
            Página {page} de {pages}
            <Button variant="ghost" onClick={() => setPage((p) => p + 1)} disabled={page >= pages}>Próxima</Button>
          </div>
        )}
      </div>
    </div>
  )
}
