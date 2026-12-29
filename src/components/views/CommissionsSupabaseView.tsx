import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { Target, RefreshCw, Loader2, AlertCircle, Eye } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { can } from '../../lib/auth';
import { formatCents, parseAmountToCents, bpsToPercent } from '../../lib/money';
import {
  fetchRendimientoLavadores, upsertMetaLavador, RendimientoLavador
} from '../../data/payrollRepository';
import { ViewHeader, InlineAlert } from '../common/DataViewShell';
import { PanelDetalle } from '../common/PanelDetalle';
import { TablaDatos } from '../common/TablaDatos';
import {
  fetchReporteLavadores, fetchOrdenesDelLavador,
  RendimientoLavadorDetalle, OrdenLavador
} from '../../data/reportsRepository';
import { FormModal, Field, textInputClass } from '../common/FormModal';
import { CampoFecha } from '../common/CampoFecha';
import { useUltimaPeticion } from '../../hooks/useUltimaPeticion';

/**
 * COMISIONES Y METAS — lo que cada lavador produce contra lo que cuesta.
 *
 * La pregunta del dueño es una sola: «este lavador, ¿cuánto me genera y cuánto
 * me cuesta?». Por eso las dos cifras van en la MISMA fila y con su relación
 * calculada al lado; en dos pantallas separadas habría que hacer la división
 * mentalmente, y entonces nadie la hace.
 *
 * El periodo por defecto es la quincena en curso, que es como se paga aquí.
 */

/** Primer o segundo tramo del mes: del 1 al 15, o del 16 al final. */
function quincenaActual(): { desde: string; hasta: string } {
  const hoy = new Date();
  const y = hoy.getFullYear();
  const m = hoy.getMonth();
  const primera = hoy.getDate() <= 15;
  const desde = new Date(y, m, primera ? 1 : 16);
  const hasta = primera ? new Date(y, m, 15) : new Date(y, m + 1, 0);
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { desde: iso(desde), hasta: iso(hasta) };
}

/** Cuánto se lleva del objetivo, acotado a 100 para no pintar barras absurdas. */
const avance = (hecho: number, meta: number | null) =>
  meta && meta > 0 ? Math.min(100, Math.round((hecho / meta) * 100)) : null;

const BarraMeta: React.FC<{ pct: number | null; texto: string }> = ({ pct, texto }) => {
  if (pct === null) return <span className="text-faint text-xs">Sin meta</span>;
  return (
    <div className="space-y-1 min-w-[7rem]">
      <div className="flex justify-between text-xs">
        <span className={pct >= 100 ? 'text-success font-bold' : 'text-body'}>{texto}</span>
        <span className={pct >= 100 ? 'text-success font-bold' : 'text-muted'}>{pct}%</span>
      </div>
      <div className="h-1.5 bg-surface-2 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${pct >= 100 ? 'bg-success' : 'bg-brand'}`}
          style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};

export const CommissionsSupabaseView: React.FC = () => {
  const { profile, company } = useAuth();
  const symbol = company?.currency_symbol ?? 'RD$';
  const puedeFijarMetas = can(profile, 'manageStaff');

  const inicial = useMemo(quincenaActual, []);
  const [desde, setDesde] = useState(inicial.desde);
  const [hasta, setHasta] = useState(inicial.hasta);
  const [filas, setFilas] = useState<RendimientoLavador[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Detalle de un lavador: sus métricas de calidad y tiempo (que la tabla no
  // cabe en mostrar) y sus órdenes una a una.
  const [detalle, setDetalle] = useState<RendimientoLavadorDetalle | null>(null);
  const [ordenes, setOrdenes] = useState<OrdenLavador[]>([]);
  const [detalleCargando, setDetalleCargando] = useState(false);

  const pedirTurno = useUltimaPeticion();
  const pedirTurnoDelDetalle = useUltimaPeticion();

  const cargar = useCallback(async () => {
    const vigente = pedirTurno();
    setLoading(true);
    setError(null);
    try {
      const rendimiento = await fetchRendimientoLavadores(desde, hasta);
      if (vigente()) setFilas(rendimiento);
    } catch (err) {
      if (vigente()) setError(err instanceof Error ? err.message : 'No se pudo cargar el rendimiento');
    } finally {
      if (vigente()) setLoading(false);
    }
  }, [desde, hasta, pedirTurno]);

  useEffect(() => { void cargar(); }, [cargar]);

  const verDetalle = useCallback(async (profileId: string) => {
    // Si se abrió otro lavador mientras tanto, lo de este ya no se muestra.
    const vigente = pedirTurnoDelDetalle();
    setDetalleCargando(true);
    setDetalle(null);
    setOrdenes([]);
    try {
      const [lav, ord] = await Promise.all([
        fetchReporteLavadores(desde, hasta, null, profileId),
        fetchOrdenesDelLavador(desde, hasta, profileId, 0, 100)
      ]);
      if (!vigente()) return;
      setDetalle(lav[0] ?? null);
      setOrdenes(ord.rows);
    } catch {
      if (vigente()) setDetalle(null);
    } finally {
      if (vigente()) setDetalleCargando(false);
    }
  }, [desde, hasta, pedirTurnoDelDetalle]);

  // --- Fijar meta
  const [metaTarget, setMetaTarget] = useState<RendimientoLavador | null>(null);
  const [metaLavados, setMetaLavados] = useState('');
  const [metaMonto, setMetaMonto] = useState('');
  const [busy, setBusy] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  const abrirMeta = (f: RendimientoLavador) => {
    setMetaTarget(f);
    setMetaLavados(f.meta_lavados ? String(f.meta_lavados) : '');
    setMetaMonto(f.meta_generado_cents ? String(f.meta_generado_cents / 100) : '');
    setMetaError(null);
  };

  const guardarMeta = async () => {
    if (!metaTarget || busy) return;
    const lavados = metaLavados.trim() ? Number(metaLavados) : null;
    if (lavados !== null && (!Number.isFinite(lavados) || lavados < 0)) {
      setMetaError('La meta de lavados debe ser un número.'); return;
    }
    setBusy(true); setMetaError(null);
    try {
      await upsertMetaLavador({
        profileId: metaTarget.profile_id,
        desde, hasta,
        metaLavados: lavados,
        metaGeneradoCents: parseAmountToCents(metaMonto)
      });
      setNotice(`Meta de ${metaTarget.full_name} guardada para este periodo.`);
      setMetaTarget(null);
      await cargar();
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'No se pudo guardar la meta');
    } finally {
      setBusy(false);
    }
  };

  const totales = filas.reduce(
    (acc, f) => ({
      lavados: acc.lavados + f.lavados,
      generado: acc.generado + f.generado_cents,
      comision: acc.comision + f.comision_cents
    }),
    { lavados: 0, generado: 0, comision: 0 }
  );

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <ViewHeader
        title="Comisiones y metas"
        subtitle="Lo que cada lavador genera para el negocio, lo que se lleva, y su meta del periodo"
      />

      {notice && <InlineAlert tone="success" onDismiss={() => setNotice(null)}>{notice}</InlineAlert>}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      <section className="bg-surface border border-line rounded-2xl p-4 flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="com-desde" className="text-xs font-semibold text-muted uppercase">Desde</label>
          <CampoFecha id="com-desde" value={desde} onChange={setDesde}
            className={textInputClass} />
        </div>
        <div className="space-y-1">
          <label htmlFor="com-hasta" className="text-xs font-semibold text-muted uppercase">Hasta</label>
          <CampoFecha id="com-hasta" value={hasta} onChange={setHasta}
            className={textInputClass} />
        </div>
        <Button size="sm" variant="secondary" onClick={() => void cargar()} disabled={loading}>
          <RefreshCw className="w-4 h-4" /> Actualizar
        </Button>
        <p className="text-xs text-faint basis-full sm:basis-auto sm:ml-auto">
          Cuenta las órdenes <strong>entregadas</strong> en el periodo.
        </p>
      </section>

      {/* Los tres números del periodo, arriba: lo que entró, lo que se paga, y
          qué parte es lo segundo de lo primero. */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-surface border border-line rounded-2xl p-4">
          <div className="text-xs text-muted uppercase font-semibold">Lavados</div>
          <div className="text-2xl font-black text-strong">{totales.lavados}</div>
        </div>
        <div className="bg-surface border border-line rounded-2xl p-4">
          <div className="text-xs text-muted uppercase font-semibold">Generado</div>
          <div className="text-2xl font-black text-strong">{formatCents(totales.generado, symbol)}</div>
        </div>
        <div className="bg-surface border border-line rounded-2xl p-4">
          <div className="text-xs text-muted uppercase font-semibold">Comisiones</div>
          <div className="text-2xl font-black text-warning">{formatCents(totales.comision, symbol)}</div>
          <div className="text-xs text-faint">
            {totales.generado > 0
              ? `${bpsToPercent(Math.round((totales.comision / totales.generado) * 10000))} de lo generado`
              : '—'}
          </div>
        </div>
      </section>

      <section className="bg-surface border border-line rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-muted" aria-busy="true">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando…
          </div>
        ) : filas.length === 0 ? (
          <div className="p-8 text-center text-xs text-faint">
            No hay lavadores con actividad ni metas en este periodo.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="p-3 text-left">Lavador</TableHead>
                  <TableHead className="p-3 text-right">Lavados</TableHead>
                  <TableHead className="p-3 text-right">Generado</TableHead>
                  <TableHead className="p-3 text-right">Comisión</TableHead>
                  <TableHead className="p-3 text-right">Le cuesta</TableHead>
                  <TableHead className="p-3 text-left">Meta lavados</TableHead>
                  <TableHead className="p-3 text-left">Meta generado</TableHead>
                  <TableHead className="p-3 text-right">Detalle</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filas.map(f => (
                  <TableRow key={f.profile_id} className="hover:bg-surface-2/40 transition-colors">
                    <TableCell className="p-3 font-bold text-strong">{f.full_name}</TableCell>
                    <TableCell className="p-3 text-right text-body">{f.lavados}</TableCell>
                    <TableCell className="p-3 text-right font-bold text-body whitespace-nowrap">
                      {formatCents(f.generado_cents, symbol)}
                    </TableCell>
                    <TableCell className="p-3 text-right text-warning whitespace-nowrap">
                      {formatCents(f.comision_cents, symbol)}
                      {f.comision_pagada_cents > 0 && (
                        <span className="block text-xs text-faint">
                          {formatCents(f.comision_pagada_cents, symbol)} pagada
                        </span>
                      )}
                    </TableCell>
                    {/* La cifra que responde «¿me conviene esta tarifa?». */}
                    <TableCell className="p-3 text-right text-muted whitespace-nowrap">
                      {f.generado_cents > 0 ? bpsToPercent(f.costo_bps) : '—'}
                    </TableCell>
                    <TableCell className="p-3">
                      <BarraMeta pct={avance(f.lavados, f.meta_lavados)}
                        texto={f.meta_lavados ? `${f.lavados} / ${f.meta_lavados}` : ''} />
                    </TableCell>
                    <TableCell className="p-3">
                      <BarraMeta pct={avance(f.generado_cents, f.meta_generado_cents)}
                        texto={f.meta_generado_cents
                          ? `${formatCents(f.generado_cents, symbol)} / ${formatCents(f.meta_generado_cents, symbol)}`
                          : ''} />
                    </TableCell>
                    <TableCell className="p-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => void verDetalle(f.profile_id)}>
                          <Eye className="w-4 h-4" /> Ver
                        </Button>
                        {puedeFijarMetas && (
                          <Button size="sm" variant="secondary" onClick={() => abrirMeta(f)}>
                            <Target className="w-4 h-4" /> Meta
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <p className="text-xs text-faint flex items-start gap-1.5">
        <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
        <span>
          «Generado» son los <strong>servicios</strong> de sus lavados, no los productos
          que el cliente compró en caja. Cuando varios comparten un carro, se reparte
          entre ellos: así la suma del equipo cuadra con lo que facturó el negocio.
        </span>
      </p>

      {metaTarget && (
        <FormModal
          title={`Meta — ${metaTarget.full_name}`}
          submitLabel="Guardar meta"
          busy={busy}
          error={metaError}
          onSubmit={() => void guardarMeta()}
          onClose={() => setMetaTarget(null)}
          onDismissError={() => setMetaError(null)}
        >
          <p className="text-xs text-muted">
            Para el periodo <strong>{desde}</strong> a <strong>{hasta}</strong>. Si ya tenía
            una meta en estas fechas, se reemplaza.
          </p>
          <Field label="Meta de lavados" htmlFor="meta-lav" hint="Déjalo vacío si no aplica.">
            <input id="meta-lav" className={textInputClass} value={metaLavados}
              inputMode="numeric" onChange={e => setMetaLavados(e.target.value)} />
          </Field>
          <Field label="Meta de dinero generado" htmlFor="meta-monto"
            hint="Lo que el negocio factura por sus lavados. Déjalo vacío si no aplica.">
            <input id="meta-monto" className={textInputClass} value={metaMonto}
              inputMode="decimal" onChange={e => setMetaMonto(e.target.value)} />
          </Field>

        </FormModal>
      )}
            <PanelDetalle
        abierto={!!detalle || detalleCargando}
        titulo={detalle ? detalle.full_name : 'Detalle del lavador'}
        subtitulo={`${desde} a ${hasta}`}
        onCerrar={() => { setDetalle(null); setOrdenes([]); }}
      >
        {detalleCargando ? (
          <p className="text-xs text-faint flex items-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin" /> Cargando…
          </p>
        ) : detalle ? (
          <div className="space-y-5">
            {/* Lo que la tabla no cabe en mostrar: calidad, tiempo y ritmo. */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[
                ['Lavados', String(detalle.lavados)],
                ['Generado', formatCents(detalle.generado_cents, symbol)],
                ['Ticket promedio', formatCents(detalle.ticket_promedio_cents, symbol)],
                ['Comisión', formatCents(detalle.comision_cents, symbol)],
                ['Pendiente', formatCents(detalle.comision_pendiente_cents, symbol)],
                ['Le cuesta al negocio', detalle.generado_cents > 0 ? bpsToPercent(detalle.costo_bps) : '—'],
                ['Reprocesos', detalle.reproceso_pct === null ? '—' : `${detalle.reprocesos} (${detalle.reproceso_pct}%)`],
                ['Aprobado a la primera', detalle.aprobacion_primera_pct === null ? '—' : `${detalle.aprobacion_primera_pct}%`],
                ['Tiempo por vehículo', detalle.segundos_promedio > 0 ? `${Math.round(detalle.segundos_promedio / 60)} min` : '—'],
                ['Productividad', `${detalle.productividad_dia} / día`]
              ].map(([l, v]) => (
                <div key={l} className="bg-canvas border border-line rounded-xl p-3">
                  <div className="text-xs text-muted">{l}</div>
                  <div className="text-base font-bold text-strong tabular-nums">{v}</div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold text-strong">Sus vehículos en el periodo</h3>
              <TablaDatos
                columnas={[
                  { id: 'ord', label: 'Orden', render: (o: OrdenLavador) => (
                    <span className="font-medium text-strong">{o.order_number}</span>) },
                  { id: 'f', label: 'Entrega', ocultarEnMovil: true,
                    render: o => new Date(o.delivered_at).toLocaleDateString('es-DO', { day: '2-digit', month: '2-digit' }) },
                  { id: 'placa', label: 'Placa', render: o => o.vehicle_plate },
                  { id: 'serv', label: 'Servicio', ocultarEnMovil: true, render: o => o.servicios ?? '—' },
                  { id: 'parte', label: 'Su parte', numerica: true, render: o => (
                    <>
                      {formatCents(o.parte_cents, symbol)}
                      {o.compartida && <span className="block text-xs text-faint">con {o.otros_lavadores}</span>}
                    </>) },
                  { id: 'com', label: 'Comisión', numerica: true, render: o => formatCents(o.comision_cents, symbol) },
                  { id: 'qc', label: 'Calidad', render: o => o.calidad === 'rechazado'
                    ? <span className="text-danger font-semibold">Reproceso</span>
                    : o.calidad === 'aprobado' ? <span className="text-success">Aprobado</span> : '—' }
                ]}
                filas={ordenes} clave={o => o.order_id}
                vacio="Sin órdenes entregadas en el periodo."
                etiqueta="Órdenes del lavador" />
            </div>
          </div>
        ) : (
          <p className="text-xs text-faint">Sin datos para este lavador en el periodo.</p>
        )}
      </PanelDetalle>
    </div>
  );
};
