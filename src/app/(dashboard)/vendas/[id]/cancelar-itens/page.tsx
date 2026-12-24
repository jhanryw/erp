import { notFound } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { Button } from '@/components/ui/button'
import { previewPartialCancel } from '@/services/vendas.adjustments.service'
import { PartialCancelForm } from './PartialCancelForm'

export const dynamic = 'force-dynamic'

/**
 * Cancelamento parcial de itens. A página só monta a seleção: toda a
 * validação/valores vêm do banco (preview com seleção vazia devolve as linhas
 * da venda e os bloqueios da venda, como fiscal em produção). Nada é gravado
 * aqui — a gravação só acontece após a prévia e a confirmação explícita.
 */
export default async function CancelarItensPage({ params }: { params: { id: string } }) {
  const profile = await requirePageRole('usuario')
  const saleId = Number(params.id)
  if (!Number.isInteger(saleId) || saleId <= 0 || !profile.company_id) notFound()

  const result = await previewPartialCancel(saleId, profile.id, [])
  if (!result.ok && result.status === 404) notFound()

  return (
    <div className="max-w-3xl space-y-5">
      <div className="flex items-center gap-3">
        <Link href={`/vendas/${saleId}`}>
          <Button variant="ghost" size="icon"><ArrowLeft className="w-4 h-4" /></Button>
        </Link>
        <div>
          <h1 className="text-xl font-semibold">
            Cancelar itens{result.ok && <> — <span className="font-mono text-text-secondary">{result.data.sale.sale_number}</span></>}
          </h1>
          <p className="text-sm text-text-muted">
            A venda original não é alterada: o cancelamento gera um ajuste auditável.
          </p>
        </div>
      </div>

      {!result.ok ? (
        <div className="rounded-lg border border-error/30 bg-error/5 px-4 py-3 text-sm text-error">
          {result.status >= 500
            ? 'Cancelamento parcial indisponível (verifique se as migrations de ajuste foram aplicadas).'
            : result.error}
        </div>
      ) : (
        <PartialCancelForm
          saleId={saleId}
          requiresAuth={profile.role === 'usuario'}
          saleNumber={result.data.sale.sale_number}
          lines={result.data.lines}
          saleBlockers={result.data.blockers.filter((b) => b.code !== 'no_items')}
        />
      )}
    </div>
  )
}
