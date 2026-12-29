import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { Button } from '../ui/button';
import {
  Receipt, Search, Printer, Ban, AlertCircle, RefreshCw, Loader2,
  ChevronLeft, ChevronRight, FileMinus
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { can } from '../../lib/auth';
import { formatCents } from '../../lib/money';
import {
  fetchInvoicePage, annulInvoice, fetchFiscalStatus, revertirEnMembego,
  Invoice, InvoiceKindFilter, FiscalStatus
} from '../../data/billingRepository';
import { TicketSupabaseModal, AnnulInvoiceDialog } from '../modals/TicketSupabaseModal';
import { ExportButton } from '../common/ExportButton';
import { invoicesExport } from '../../lib/exportSpecs';
import { FiltroFechas } from '../common/FiltroFechas';
import { RejillaKpi, Kpi } from '../common/RejillaKpi';
import { SeleccionFecha, rangoDeFechas, limitesDelRango } from '../../lib/rangosFecha';
import { fetchResumenFacturas, ResumenFacturas } from '../../data/reportsRepository';
import { etiquetaMetodo } from '../../lib/etiquetas';
import { useUltimaPeticion, usePagina } from '../../hooks/useUltimaPeticion';

const PAGE_SIZE = 25;

const FILTERS: { id: InvoiceKindFilter; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'invoices', label: 'Facturas' },
  { id: 'credit_notes', label: 'Notas de crédito' },
  { id: 'annulled', label: 'Anuladas' }
];

/**
 * Historial de comprobantes sobre Supabase.
 *
 * Diferencias de fondo con la versión auditada:
 *  - Paginado y filtrado en el SERVIDOR. Antes se renderizaban todas las filas
 *    del histórico sin paginar ni virtualizar (§3.3).
 *  - Anular emite una nota de crédito B04 y revierte inventario y caja, en una
 *    sola transacción. Antes invertía un booleano y dejaba los tres registros
 *    en desacuerdo permanente (C9).
 *  - La anulación exige motivo y confirmación, y está restringida por rol; RLS
 *    la aplica de todos modos aunque se llame al API directamente.
 */
export const InvoicesSupabaseView: React.FC = () => {
  const { profile, company, branch } = useAuth();
  const symbol = company?.currency_symbol ?? 'RD$';

  const [rows, setRows] = useState<Invoice[]>([]);
  const [total, setTotal] = useState(0);
  const [sel, setSel] = useState<SeleccionFecha>({ preset: 'este_mes' });
  const [resumen, setResumen] = useState<ResumenFacturas | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<InvoiceKindFilter>('all');
  // Cambiar de periodo, de tipo o de búsqueda devuelve a la primera página.
  const [page, setPage] = usePagina([branch?.id, sel, kind, search]);
  const pedirTurno = useUltimaPeticion();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fiscal, setFiscal] = useState<FiscalStatus>({ ready: true, types: [] });

  const [ticket, setTicket] = useState<Invoice | null>(null);
  const [toAnnul, setToAnnul] = useState<Invoice | null>(null);
  const [annulBusy, setAnnulBusy] = useState(false);
  const [annulError, setAnnulError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * Clave de idempotencia de la anulación en curso. Igual que en el POS: se
   * conserva entre reintentos para que un fallo de red no acabe emitiendo dos
   * notas de crédito.
   */
  const annulRequestId = useRef<string | null>(null);

  // Búsqueda con retardo: sin esto, cada tecla dispararía una consulta al
  // servidor y un re-render de la tabla completa.
  useEffect(() => {
    const id = window.setTimeout(() => setSearch(searchInput), 350);
    return () => window.clearTimeout(id);
  }, [searchInput]);

  const load = useCallback(async () => {
    if (!branch) return;
    const vigente = pedirTurno();
    setLoading(true);
    setLoadError(null);
    try {
      const { desde, hasta } = rangoDeFechas(sel);
      // El listado corta el día donde lo cortan sus tarjetas: en la zona de la
      // empresa, no en la medianoche del servidor.
      const { desdeIso, hastaIso } = limitesDelRango({ desde, hasta }, company?.timezone);
      const [pageData, resumenData, fisc] = await Promise.all([
        fetchInvoicePage({ branchId: branch.id, page, pageSize: PAGE_SIZE, search, kind, fromDate: desdeIso, toDate: hastaIso }),
        fetchResumenFacturas(branch.id, desde, hasta, kind === 'all' ? null : kind),
        fetchFiscalStatus()
      ]);
      if (!vigente()) return;   // llegó tarde: ya hay otra consulta en camino
      setRows(pageData.rows);
      setTotal(pageData.total);
      setResumen(resumenData);
      setFiscal(fisc);
    } catch (err) {
      if (vigente()) setLoadError(err instanceof Error ? err.message : 'No se pudo cargar el historial');
    } finally {
      if (vigente()) setLoading(false);
    }
  }, [branch, page, search, kind, sel, company?.timezone, pedirTurno]);

  useEffect(() => { void load(); }, [load]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canAnnul = can(profile, 'annulInvoice');

  const handleAnnul = async (reason: string) => {
    if (!toAnnul) return;
    if (!annulRequestId.current) annulRequestId.current = crypto.randomUUID();

    setAnnulBusy(true);
    setAnnulError(null);
    try {
      const credit = await annulInvoice(toAnnul.id, reason, annulRequestId.current);

      /*
       * Devolverle el lavado al cliente.
       *
       * Sin esto, anular era medio trabajo: se le devolvía el dinero y se le
       * quedaba consumido el lavado de su membresía. Perdía el cliente, en
       * silencio y sin forma de reclamarlo.
       *
       * Va DESPUÉS de anular y su fallo no deshace la anulación: la factura ya
       * está anulada y esa es la parte que no puede quedar a medias. Si Membego
       * no contesta, se dice y se puede reintentar —la reversa es idempotente,
       * repetirla devuelve un lavado y no dos.
       */
      let avisoMembego = '';
      if (toAnnul.membego_visit_id && toAnnul.membego_canje_estado === 'canjeado') {
        const r = await revertirEnMembego(
          toAnnul.id, toAnnul.membego_visit_id, `Factura ${toAnnul.invoice_number} anulada: ${reason}`
        );
        avisoMembego = r.ok
          ? ' Se le devolvió el lavado de su membresía.'
          : ` OJO: el lavado de su membresía NO se devolvió (${r.mensaje}). Reinténtelo.`;
      }

      setNotice(
        `Factura ${toAnnul.invoice_number} anulada. Nota de crédito ${credit.invoice_number}` +
        `${credit.ncf ? ` (NCF ${credit.ncf})` : ''} emitida por ${formatCents(credit.total_cents, symbol)}.` +
        avisoMembego
      );
      annulRequestId.current = null;   // operación cerrada
      setToAnnul(null);
      await load();
    } catch (err) {
      // NO se limpia la clave: reintentar debe llevar la misma.
      setAnnulError(err instanceof Error ? err.message : 'No se pudo anular la factura');
    } finally {
      setAnnulBusy(false);
    }
  };

  const openAnnul = (invoice: Invoice) => {
    annulRequestId.current = null;   // nueva operación, clave nueva
    setAnnulError(null);
    setToAnnul(invoice);
  };

  const kpis: Kpi[] = useMemo(() => resumen ? [
    { id: 'fact', label: 'Facturado', valor: resumen.facturado_cents, moneda: true, tono: 'ok',
      hint: `${resumen.facturas} comprobantes` },
    { id: 'ticket', label: 'Ticket promedio', valor: resumen.ticket_promedio_cents, moneda: true },
    { id: 'nc', label: 'Notas de crédito', valor: resumen.notas_credito_cents, moneda: true,
      tono: resumen.notas_credito_cents > 0 ? 'warn' : undefined, hint: `${resumen.notas_credito} emitidas` },
    { id: 'anul', label: 'Anulado', valor: resumen.anulado_cents, moneda: true,
      tono: resumen.anulado_cents > 0 ? 'bad' : undefined, hint: `${resumen.anuladas} facturas` }
  ] : [], [resumen]);

  if (loadError) {
    return (
      <div className="p-6 max-w-md mx-auto">
        <div role="alert" className="bg-danger/40 border border-danger/40 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-danger font-bold text-sm">
            <AlertCircle className="w-5 h-5" /> No se pudo cargar el historial
          </div>
          <p className="text-xs text-body">{loadError}</p>
          <Button size="sm" onClick={() => void load()} >
            <RefreshCw className="w-4 h-4" /> Reintentar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-line pb-4">
        <div>
          <h2 className="text-xl font-bold text-strong flex items-center gap-2">
            <Receipt className="w-5 h-5 text-brand" /> Facturas y comprobantes
          </h2>
          <p className="text-xs text-muted">
            {branch?.name} · Reimpresión, NCF fiscal y anulación con nota de crédito
          </p>
        </div>
        <div className="self-start sm:self-auto">
          <ExportButton {...invoicesExport()} label="Exportar libro de ventas" />
        </div>
      </div>

      {!fiscal.ready && (
        <div role="status" className="bg-surface-2/60 border border-line-strong rounded-xl px-4 py-3 text-xs text-body flex items-start gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-muted" />
          <span>
            <strong>Comprobantes sin NCF.</strong> La facturación fiscal (DGII) no está
            configurada, así que las ventas se registran como <strong>recibos internos</strong>
            {' '}sin número fiscal. El historial y la anulación funcionan igual. Si cargas
            rangos NCF, los nuevos comprobantes podrán llevar NCF.
          </span>
        </div>
      )}

      <FiltroFechas valor={sel} onCambiar={setSel} disabled={loading} />

      <RejillaKpi kpis={kpis} cargando={loading || !resumen} symbol={symbol} />

      {resumen && resumen.por_metodo.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {resumen.por_metodo.map(m => (
            <span key={m.method} className="inline-flex items-center gap-1.5 bg-surface border border-line rounded-xl px-3 py-1.5 text-xs">
              <span className="text-muted">{etiquetaMetodo(m.method)}</span>
              <strong className="text-strong tabular-nums">{formatCents(m.amount_cents, symbol)}</strong>
            </span>
          ))}
        </div>
      )}

      {notice && (
        <div role="status" className="flex items-start gap-2 p-3 bg-success/40 border border-success/40 rounded-xl text-xs text-success">
          <FileMinus className="w-4 h-4 flex-shrink-0 text-success mt-0.5" />
          <div className="flex-1">{notice}</div>
          <button onClick={() => setNotice(null)} className="text-success hover:text-success font-bold px-1" aria-label="Descartar aviso">×</button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <label htmlFor="inv-search" className="sr-only">Buscar comprobante</label>
          <input
            id="inv-search"
            type="search"
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="Buscar por número, NCF, cliente o placa…"
            className="w-full bg-surface border border-line rounded-xl pl-9 pr-4 py-2 text-xs text-strong placeholder-faint focus:outline-none focus:border-brand"
          />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {FILTERS.map(f => (
            <button
              key={f.id}
              onClick={() => setKind(f.id)}
              aria-pressed={kind === f.id}
              className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                kind === f.id
                  ? 'bg-brand text-on-accent border-brand'
                  : 'bg-surface text-muted border-line hover:border-line-strong'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-surface/80 border border-line rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <Table className="text-xs">
            <caption className="sr-only">Historial de comprobantes emitidos</caption>
            <TableHeader>
              <TableRow className="border-b border-line text-muted bg-canvas/50">
                <TableHead scope="col" className="p-3 font-semibold">COMPROBANTE</TableHead>
                <TableHead scope="col" className="p-3 font-semibold">FECHA</TableHead>
                <TableHead scope="col" className="p-3 font-semibold">CLIENTE</TableHead>
                <TableHead scope="col" className="p-3 font-semibold">NCF</TableHead>
                <TableHead scope="col" className="p-3 font-semibold text-right">TOTAL</TableHead>
                <TableHead scope="col" className="p-3 font-semibold text-right">ACCIONES</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <TableRow key={i} aria-hidden="true">
                    <TableCell colSpan={6} className="p-3">
                      <div className="h-5 bg-surface-2/60 rounded animate-pulse" />
                    </TableCell>
                  </TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="p-10 text-center text-faint italic">
                    {search || kind !== 'all'
                      ? 'Ningún comprobante coincide con el filtro.'
                      : 'Todavía no se ha emitido ningún comprobante.'}
                  </TableCell>
                </TableRow>
              ) : rows.map(inv => {
                const isCredit = Boolean(inv.credits_invoice_id);
                return (
                  <TableRow key={inv.id} className={`hover:bg-surface-2/40 transition-colors ${inv.is_annulled ? 'opacity-60' : ''}`}>
                    <TableCell className="p-3">
                      <div className="font-bold text-brand-hi">{inv.invoice_number}</div>
                      {isCredit && (
                        <span className="text-xs bg-warning/20 text-warning border border-warning/30 px-1.5 py-0.5 rounded font-bold">
                          NOTA DE CRÉDITO
                        </span>
                      )}
                      {inv.is_annulled && (
                        <span className="text-xs bg-danger/20 text-danger border border-danger/30 px-1.5 py-0.5 rounded font-bold">
                          ANULADA
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="p-3 text-muted whitespace-nowrap">
                      {new Date(inv.created_at).toLocaleString('es-DO')}
                    </TableCell>
                    <TableCell className="p-3">
                      <div className="text-strong font-medium">{inv.customer_name}</div>
                      {inv.vehicle_plate && (
                        <div className="text-xs text-faint">{inv.vehicle_plate}</div>
                      )}
                    </TableCell>
                    <TableCell className="p-3 text-body font-mono text-xs">
                      {inv.ncf ?? <span className="text-faint">Sin NCF</span>}
                    </TableCell>
                    <TableCell className={`p-3 font-bold text-right whitespace-nowrap ${isCredit ? 'text-warning' : 'text-strong'}`}>
                      {isCredit ? '−' : ''}{formatCents(inv.total_cents, symbol)}
                    </TableCell>
                    <TableCell className="p-3">
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => setTicket(inv)}
                          className="px-2 py-1.5 bg-brand hover:bg-brand text-on-accent rounded text-xs flex items-center gap-1 font-semibold"
                        >
                          <Printer className="w-3.5 h-3.5" /> Ticket
                        </button>
                        {!inv.is_annulled && !isCredit && (
                          <button
                            onClick={() => openAnnul(inv)}
                            disabled={!canAnnul}
                            title={canAnnul ? undefined : 'Su rol no permite anular facturas'}
                            className="px-2 py-1.5 bg-danger/30 text-danger hover:bg-danger hover:text-on-accent disabled:opacity-30 disabled:cursor-not-allowed rounded text-xs flex items-center gap-1 font-semibold border border-danger/30"
                          >
                            <Ban className="w-3.5 h-3.5" /> Anular
                          </button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t border-line text-xs">
          <span className="text-muted">
            {total === 0 ? 'Sin resultados' : (
              <>Mostrando {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} de {total}</>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon-sm"
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0 || loading}
              aria-label="Página anterior"
              
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <span className="text-muted tabular-nums">{page + 1} / {pageCount}</span>
            <Button variant="outline" size="icon-sm"
              onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}
              disabled={page >= pageCount - 1 || loading}
              aria-label="Página siguiente"
              
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
            {loading && <Loader2 className="w-4 h-4 animate-spin text-faint" />}
          </div>
        </div>
      </div>

      {ticket && (
        <TicketSupabaseModal
          invoice={ticket}
          company={company}
          branch={branch}
          onClose={() => setTicket(null)}
        />
      )}

      {toAnnul && (
        <AnnulInvoiceDialog
          invoice={toAnnul}
          symbol={symbol}
          busy={annulBusy}
          error={annulError}
          onConfirm={reason => void handleAnnul(reason)}
          onCancel={() => { if (!annulBusy) { setToAnnul(null); setAnnulError(null); } }}
        />
      )}
    </div>
  );
};
