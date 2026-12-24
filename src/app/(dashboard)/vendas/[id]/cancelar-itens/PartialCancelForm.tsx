'use client'

import { useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Calculator } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { AuthorizationModal } from '@/components/auth/AuthorizationModal'
import { formatCurrency } from '@/lib/utils/currency'
import type { AdjustmentMessage, PartialCancelLine, PartialCancelPreview, StockDisposition } from '@/services/vendas.adjustments.service'

interface Props {
  saleId: number
  saleNumber: string
  requiresAuth: boolean
  lines: PartialCancelLine[]
  saleBlockers: AdjustmentMessage[]
}

interface Selection { quantity: number; disposition: StockDisposition | '' }

const DISPOSITION_LABEL: Record<StockDisposition, string> = {
  restock_now:   'Retorna ao estoque agora',
  await_receipt: 'Aguardar recebimento',
  discard:       'Não retorna (danificado/perda)',
}

const newKey = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`)

export function PartialCancelForm({ saleId, saleNumber, requiresAuth, lines, saleBlockers }: Props) {
  const router = useRouter()
  const [sel, setSel] = useState<Record<number, Selection>>({})
  const [reason, setReason] = useState('')
  const [confirmedStock, setConfirmedStock] = useState(false)
  const [preview, setPreview] = useState<PartialCancelPreview | null>(null)
  const [loading, setLoading] = useState<'preview' | 'execute' | null>(null)
  const [showAuth, setShowAuth] = useState(false)
  // Chave de idempotência: nova a cada mudança de seleção; reutilizada em
  // cliques repetidos da MESMA confirmação (a operação nunca duplica).
  const keyRef = useRef(newKey())

  const selected = useMemo(
    () => lines.filter((l) => (sel[l.sale_item_id]?.quantity ?? 0) > 0),
    [lines, sel],
  )
  const itemsPayload = selected.map((l) => ({
    sale_item_id: l.sale_item_id,
    quantity: sel[l.sale_item_id].quantity,
    disposition: sel[l.sale_item_id].disposition,
  }))
  const selectionComplete = selected.length > 0 && itemsPayload.every((i) => i.disposition !== '')
  const hasRestockNow = itemsPayload.some((i) => i.disposition === 'restock_now')
  const blocked = saleBlockers.length > 0

  function change(id: number, patch: Partial<Selection>) {
    setSel((prev) => ({ ...prev, [id]: { ...({ quantity: 0, disposition: '' } as Selection), ...prev[id], ...patch } }))
    setPreview(null)
    setConfirmedStock(false)
    keyRef.current = newKey()
  }

  async function doPreview() {
    setLoading('preview')
    try {
      const res = await fetch(`/api/vendas/${saleId}/cancelamento-parcial/previa`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: itemsPayload }),
      })
      const json = await res.json()
      if (!res.ok) { toast.error('Não foi possível calcular', { description: typeof json.error === 'string' ? json.error : 'Verifique a seleção.' }); return }
      setPreview(json as PartialCancelPreview)
    } catch {
      toast.error('Erro ao calcular o impacto.')
    } finally { setLoading(null) }
  }

  async function doExecute(tokenId?: string) {
    setLoading('execute')
    try {
      const res = await fetch(`/api/vendas/${saleId}/cancelamento-parcial`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: itemsPayload, reason, idempotency_key: keyRef.current, authorization_token_id: tokenId }),
      })
      const json = await res.json()
      if (!res.ok) { toast.error('Cancelamento não realizado', { description: typeof json.error === 'string' ? json.error : 'Erro.' }); return }
      toast.success(json.replayed ? 'Operação já havia sido registrada.' : 'Itens cancelados com sucesso.')
      router.push(`/vendas/${saleId}`)
      router.refresh()
    } catch {
      toast.error('Falha de rede. Confira o histórico da venda antes de tentar novamente.')
    } finally { setLoading(null) }
  }

  function onConfirm() {
    if (requiresAuth) setShowAuth(true)
    else doExecute()
  }

  const t = preview?.totals
  const canConfirm = !!preview?.can_execute && reason.trim().length >= 3 && (!hasRestockNow || confirmedStock) && loading === null

  return (
    <div className="space-y-5">
      {blocked && (
        <div className="rounded-lg border border-error/30 bg-error/5 px-4 py-3 text-sm text-error space-y-1">
          {saleBlockers.map((b) => (<p key={b.code + b.message}><AlertTriangle className="inline w-3.5 h-3.5 mr-1" />{b.message}</p>))}
        </div>
      )}

      <Card padding="md">
        <h3 className="text-sm font-semibold mb-3">1. Itens e quantidades</h3>
        <div className="space-y-3">
          {lines.map((l) => {
            const available = l.quantity_sold - l.quantity_already_cancelled
            const s = sel[l.sale_item_id]
            return (
              <div key={l.sale_item_id} className="rounded-lg border border-border p-3 grid gap-3 sm:grid-cols-[1fr_90px_1fr] items-end">
                <div>
                  <p className="text-sm font-medium">{l.product_name}</p>
                  <p className="text-xs text-text-muted font-mono">{l.sku}</p>
                  <p className="text-xs text-text-muted">
                    Vendido: {l.quantity_sold} × {formatCurrency(l.unit_price)}
                    {l.quantity_already_cancelled > 0 && <> · já cancelado: {l.quantity_already_cancelled}</>}
                    {l.is_kit && <> · kit (não suportado)</>}
                  </p>
                </div>
                <Input
                  label="Cancelar"
                  type="number" min={0} max={available}
                  value={s?.quantity ?? 0}
                  disabled={blocked || available === 0 || l.is_kit}
                  onChange={(e) => change(l.sale_item_id, { quantity: Math.max(0, Math.min(available, Number(e.target.value) || 0)) })}
                />
                <Select
                  label="Estoque"
                  value={s?.disposition ?? ''}
                  disabled={blocked || !(s?.quantity > 0)}
                  onChange={(e) => change(l.sale_item_id, { disposition: e.target.value as StockDisposition })}
                  placeholder="Escolha…"
                >
                  {(Object.keys(DISPOSITION_LABEL) as StockDisposition[]).map((d) => (
                    <option key={d} value={d}>{DISPOSITION_LABEL[d]}</option>
                  ))}
                </Select>
              </div>
            )
          })}
        </div>
      </Card>

      <Card padding="md">
        <h3 className="text-sm font-semibold mb-3">2. Motivo</h3>
        <Input
          label="Motivo do cancelamento (obrigatório)"
          value={reason} maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Ex.: cliente desistiu das camisolas"
        />
      </Card>

      <Button onClick={doPreview} loading={loading === 'preview'} disabled={blocked || !selectionComplete || loading !== null} variant="secondary">
        <Calculator className="w-4 h-4 mr-1.5" />
        Calcular impacto
      </Button>

      {preview && t && (
        <Card padding="md" className="space-y-4">
          <h3 className="text-sm font-semibold">3. Impacto — nada foi gravado ainda</h3>

          <div>
            <p className="text-xs font-medium text-text-muted mb-1">Camisolas/itens que serão retirados</p>
            <ul className="text-sm space-y-1">
              {preview.lines.filter((l) => l.quantity_cancel > 0).map((l) => (
                <li key={l.sale_item_id} className="flex flex-wrap justify-between gap-2">
                  <span>{l.quantity_cancel}× {l.product_name} <span className="font-mono text-xs text-text-muted">{l.sku}</span></span>
                  <span className="text-text-secondary">
                    {formatCurrency(l.effective_cancel)}
                    {l.disposition === 'restock_now' && l.restock_plan.length > 0 && (
                      <> · volta para {l.restock_plan.map((p) => `${p.location_name ?? 'Estoque Loja'} (${p.quantity})`).join(', ')}</>
                    )}
                    {l.disposition === 'await_receipt' && <> · aguardando recebimento</>}
                    {l.disposition === 'discard' && <> · não volta ao estoque</>}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-text-muted">Unidades retiradas</dt><dd className="text-right">{t.units_cancelled}</dd>
            <dt className="text-text-muted">Voltam ao estoque agora</dt><dd className="text-right">{t.units_restock_now}</dd>
            <dt className="text-text-muted">Aguardam recebimento</dt><dd className="text-right">{t.units_await_receipt}</dd>
            <dt className="text-text-muted">Não voltam (descarte)</dt><dd className="text-right">{t.units_discard}</dd>
            <dt className="text-text-muted">Descontado da venda (já com desconto rateado)</dt><dd className="text-right font-semibold text-error">− {formatCurrency(t.cancelled_effective)}</dd>
            <dt className="text-text-muted">Valor efetivo dos produtos mantidos</dt><dd className="text-right font-semibold">{formatCurrency(t.kept_products_effective)}</dd>
            <dt className="text-text-muted">Total original → líquido (com frete)</dt><dd className="text-right">{formatCurrency(t.original_total)} → <strong>{formatCurrency(t.new_net_total)}</strong></dd>
            <dt className="text-text-muted">Reembolso devido (pendente)</dt><dd className="text-right font-semibold">{formatCurrency(t.refund_due)}</dd>
            {t.cashback_restored > 0 && (<><dt className="text-text-muted">Cashback restituído</dt><dd className="text-right">{formatCurrency(t.cashback_restored)}</dd></>)}
          </dl>

          {preview.blockers.length > 0 && (
            <div className="rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm text-error space-y-1">
              <p className="font-semibold">Pendências que impedem a operação</p>
              {preview.blockers.map((b) => (<p key={b.code + b.message}>• {b.message}</p>))}
            </div>
          )}
          {preview.warnings.length > 0 && (
            <div className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-sm text-warning space-y-1">
              <p className="font-semibold">Atenção</p>
              {preview.warnings.map((w) => (<p key={w.code + w.message}>• {w.message}</p>))}
            </div>
          )}

          {hasRestockNow && preview.can_execute && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={confirmedStock} onChange={(e) => setConfirmedStock(e.target.checked)} />
              <span>Confirmo que as unidades marcadas como “retorna ao estoque agora” estão fisicamente disponíveis para venda (não saíram e estão em boas condições).</span>
            </label>
          )}

          <Button onClick={onConfirm} loading={loading === 'execute'} disabled={!canConfirm}>
            <CheckCircle2 className="w-4 h-4 mr-1.5" />
            Confirmar cancelamento dos itens
          </Button>
        </Card>
      )}

      <AuthorizationModal
        open={showAuth}
        action="partial_cancel_sale"
        title="Autorizar cancelamento parcial"
        description={`Esta ação em ${saleNumber} requer aprovação de gerente. Informe as credenciais de um gerente ou administrador.`}
        resourceType="sale"
        resourceId={String(saleId)}
        reasonRequired={true}
        onAuthorized={(tokenId) => { setShowAuth(false); doExecute(tokenId) }}
        onCancel={() => setShowAuth(false)}
      />
    </div>
  )
}
