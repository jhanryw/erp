import { Card, CardHeader } from '@/components/ui/card'
import { formatCurrency } from '@/lib/utils/currency'
import { formatDate } from '@/lib/utils/date'
import type { SaleAdjustmentView, SaleNetValues } from '@/services/vendas.adjustments.service'
import { AdjustmentActions } from './adjustment-actions'

const STOCK_LABEL: Record<string, string> = {
  restocked: 'Voltou ao estoque',
  awaiting_receipt: 'Aguardando recebimento',
  discarded: 'Não voltou (descarte)',
}

/**
 * Histórico auditável dos cancelamentos parciais da venda. A venda original
 * (itens, total, pagamentos) continua exibida como foi; aqui ficam o valor
 * cancelado, o líquido atual e o estado do estoque/reembolso de cada ajuste.
 */
export function SaleAdjustmentsCard({
  adjustments, net, canManage,
}: { adjustments: SaleAdjustmentView[]; net: SaleNetValues | null; canManage: boolean }) {
  if (adjustments.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <h3 className="text-sm font-semibold text-text-primary">Cancelamentos parciais</h3>
      </CardHeader>
      <div className="p-4 space-y-4">
        {net && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div><p className="text-xs text-text-muted">Total original</p><p className="font-semibold">{formatCurrency(net.original_total)}</p></div>
            <div><p className="text-xs text-text-muted">Cancelado</p><p className="font-semibold text-error">− {formatCurrency(net.cancelled_effective)}</p></div>
            <div><p className="text-xs text-text-muted">Líquido atual</p><p className="font-semibold">{formatCurrency(net.net_total)}</p></div>
            <div><p className="text-xs text-text-muted">Reembolso</p>
              <p className="font-semibold">
                {net.refund_pending > 0 ? <span className="text-warning">{formatCurrency(net.refund_pending)} pendente</span> : net.refunded > 0 ? <span className="text-success">{formatCurrency(net.refunded)} pago</span> : '—'}
              </p></div>
          </div>
        )}

        {adjustments.map((a) => (
          <div key={a.id} className="rounded-lg border border-border p-3 space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">Ajuste #{a.id} · {formatDate(a.adjustment_date)}</span>
              <span className="text-error">− {formatCurrency(a.cancelled_effective)}</span>
            </div>
            <p className="text-text-muted">Motivo: {a.reason}</p>
            <ul className="space-y-1">
              {a.items.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{i.quantity}× {i.product_name} <span className="font-mono text-xs text-text-muted">{i.sku}</span> — {STOCK_LABEL[i.stock_status]}</span>
                  {canManage && i.stock_status === 'awaiting_receipt' && <AdjustmentActions kind="receipt" id={i.id} />}
                </li>
              ))}
            </ul>
            {a.refund && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <span>
                  Reembolso {formatCurrency(a.refund.amount)} —{' '}
                  {a.refund.status === 'pending' ? <span className="text-warning">pendente</span> : <span className="text-success">pago ({a.refund.method})</span>}
                </span>
                {canManage && a.refund.status === 'pending' && <AdjustmentActions kind="refund" id={a.refund.id} />}
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  )
}
