import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Loader2, Printer } from 'lucide-react';
import { Button } from '../ui/button';
import { useAuth } from '../../context/AuthContext';
import { can } from '../../lib/auth';
import { formatCents } from '../../lib/money';
import {
  fetchReporteVentas, fetchFacturasDelReporte, fetchRenglonesDelReporte,
  ReporteVentas, FiltrosReporte, FacturaReporte, RenglonReporte
} from '../../data/reportsRepository';
import { fetchActiveBranches, Branch } from '../../data/branchRepository';
import { fetchTeam, fetchServicesWithPrices, Profile, ServiceWithPrices } from '../../data/adminRepository';
import { ViewHeader, ErrorState, ReadOnlyNotice } from '../common/DataViewShell';
import { FiltroFechas } from '../common/FiltroFechas';
import { FiltrosReporteBar, OpcionSelect } from '../common/FiltrosReporte';
import { RejillaKpi, Kpi } from '../common/RejillaKpi';
import { TablaDatos } from '../common/TablaDatos';
import { PanelDetalle } from '../common/PanelDetalle';
import { ReporteImprimible, imprimirReporte } from '../common/ReporteImprimible';
import { SeleccionFecha, rangoDeFechas, describirRango } from '../../lib/rangosFecha';
import { useCategoriasServicio } from '../../hooks/useCategoriasServicio';
import { etiquetaMetodo } from '../../lib/etiquetas';

/**
 * Reporte de ventas.
 *
 * Sobre sales_report: siete filtros combinables (sucursal, cajero, lavador,
 * servicio, categoría, método, estado) que refrescan TODA la pantalla —KPIs,
 * tablas, exportación e impresión salen del mismo universo—, y drill-down:
 * cada KPI de ventas y cada fila de las tablas abre las facturas que lo forman.
 */

const ROLES_MOSTRADOR = ['cajero', 'supervisor', 'administrador', 'propietario', 'superadmin'];
const ROLES_LAVADOR = ['operario', 'supervisor'];

export const SalesReportSupabaseView: React.FC = () => {
  const { company, profile, phase } = useAuth();
  const symbol = company?.currency_symbol ?? 'RD$';
  const allowed = can(profile, 'viewAuditLog');
  const { categorias } = useCategoriasServicio();

  const [sel, setSel] = useState<SeleccionFecha>({ preset: 'hoy' });
  const [filtros, setFiltros] = useState<FiltrosReporte>({});
  const [branches, setBranches] = useState<Branch[]>([]);
  const [team, setTeam] = useState<Profile[]>([]);
  const [servicios, setServicios] = useState<ServiceWithPrices[]>([]);
  const [report, setReport] = useState<ReporteVentas | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /**
   * Imprimir con detalle o solo con cantidades.
   *
   * Por defecto, CON detalle: un reporte que solo dice «Lavado Básico · 2» no
   * sirve para revisar nada, y quien quiere el resumen corto puede pedirlo. Al
   * revés —resumen por defecto— el detalle no lo encuentra nadie.
   */
  const [conDetalle, setConDetalle] = useState(true);
  const [renglones, setRenglones] = useState<RenglonReporte[] | null>(null);
  const [recortado, setRecortado] = useState(false);
  const [preparando, setPreparando] = useState(false);

  // Drill-down: las facturas del universo, o de una fila concreta.
  const [drill, setDrill] = useState<{ titulo: string; filtros: FiltrosReporte } | null>(null);
  const [facturas, setFacturas] = useState<FacturaReporte[]>([]);
  const [drillTotal, setDrillTotal] = useState(0);
  const [drillCargando, setDrillCargando] = useState(false);

  useEffect(() => {
    if (phase !== 'ready' || !allowed) return;
    fetchActiveBranches().then(setBranches).catch(() => setBranches([]));
    fetchTeam().then(setTeam).catch(() => setTeam([]));
    fetchServicesWithPrices().then(setServicios).catch(() => setServicios([]));
  }, [phase, allowed]);

  const { desde, hasta } = rangoDeFechas(sel);

  /**
   * Solo cuenta la ÚLTIMA consulta lanzada.
   *
   * Dos cambios de filtro seguidos lanzan dos consultas, y nada garantiza que
   * vuelvan en orden: si la primera (un rango enorme) tarda más que la segunda,
   * llegaba después y pisaba los números. La pantalla decía un periodo y
   * enseñaba —e imprimía— los datos de otro. Cada consulta lleva su turno y la
   * que ya no es la última se descarta al volver.
   */
  const turno = useRef(0);

  const reload = useCallback(() => {
    if (phase !== 'ready' || !allowed) return;
    const mio = ++turno.current;
    const vigente = () => mio === turno.current;
    setLoading(true); setError(null);
    fetchReporteVentas(desde, hasta, filtros)
      .then(r => { if (vigente()) setReport(r); })
      .catch(err => { if (vigente()) setError(err instanceof Error ? err.message : 'No se pudo cargar el reporte'); })
      .finally(() => { if (vigente()) setLoading(false); });
  }, [phase, allowed, desde, hasta, filtros]);

  useEffect(() => { reload(); }, [reload]);

  // Si cambia el universo, el detalle que hubiera cargado ya no corresponde:
  // imprimirlo mezclaría el resumen de un filtro con los renglones de otro.
  useEffect(() => { setRenglones(null); setRecortado(false); }, [desde, hasta, filtros]);

  /**
   * Imprimir: primero se traen los renglones, LUEGO se imprime.
   *
   * Como en el kardex, `window.print()` compone con lo que haya en el DOM en
   * ese instante, así que pedir y mandar a imprimir en la misma tanda sacaría
   * el papel sin el detalle. Se guardan en el estado y el efecto de abajo
   * imprime cuando el navegador ya los pintó.
   *
   * En modo «solo cantidades» no se pide nada: se imprime directo.
   */
  const prepararImpresion = async () => {
    if (preparando || !report) return;
    if (!conDetalle) { imprimirReporte('carta'); return; }
    if (renglones) { imprimirReporte('carta'); return; }
    setPreparando(true); setError(null);
    const mio = turno.current;
    try {
      const r = await fetchRenglonesDelReporte(desde, hasta, filtros);
      // Si mientras tanto cambió el periodo o un filtro, este detalle es de
      // otro universo: no se guarda ni se imprime.
      if (mio !== turno.current) return;
      setRenglones(r.rows);
      setRecortado(r.truncated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo preparar el detalle');
    } finally {
      setPreparando(false);
    }
  };

  useEffect(() => {
    if (!renglones) return;
    imprimirReporte('carta');
  }, [renglones]);

  /** Los renglones agrupados por concepto, que es como se leen en el papel. */
  const detallePorConcepto = useMemo(() => {
    if (!renglones) return [];
    const grupos = new Map<string, RenglonReporte[]>();
    for (const r of renglones) {
      const k = `${r.kind}·${r.item_name}`;
      const lista = grupos.get(k);
      if (lista) lista.push(r); else grupos.set(k, [r]);
    }
    return [...grupos.entries()].map(([clave, filas]) => ({
      clave,
      nombre: filas[0].item_name,
      esServicio: filas[0].kind === 'service',
      unidades: filas.reduce((a, f) => a + f.quantity, 0),
      importe: filas.reduce((a, f) => a + f.amount_cents, 0),
      filas
    })).sort((a, b) => b.importe - a.importe);
  }, [renglones]);

  const abrirDrill = useCallback((titulo: string, extra: FiltrosReporte) => {
    const combinado = { ...filtros, ...extra };
    setDrill({ titulo, filtros: combinado });
    setDrillCargando(true);
    fetchFacturasDelReporte(desde, hasta, combinado, 0, 100)
      .then(r => { setFacturas(r.rows); setDrillTotal(r.total); })
      .catch(() => { setFacturas([]); setDrillTotal(0); })
      .finally(() => setDrillCargando(false));
  }, [filtros, desde, hasta]);

  /**
   * El cuadre del papel: servicios + productos contra la tarjeta «Ventas».
   *
   * Los renglones valen cantidad × precio − descuento del renglón; la factura
   * puede llevar además ITBIS sumado encima y descuentos generales. Cuando la
   * empresa vende con el impuesto incluido ambas cifras son iguales, y cuando
   * no, difieren. En vez de afirmar una de las dos cosas, se calcula.
   */
  const cuadre = useMemo(() => {
    if (!report) return null;
    const servicios = report.por_servicio.reduce((a, x) => a + x.sales_cents, 0);
    const productos = report.por_producto.reduce((a, x) => a + x.sales_cents, 0);
    return { servicios, productos, renglones: servicios + productos,
             diferencia: report.kpis.ventas_cents - (servicios + productos) };
  }, [report]);

  /**
   * Si los importes de los renglones llevan o no el ITBIS dentro. Depende de
   * cómo vende la empresa: con el impuesto incluido en el precio, el renglón ya
   * lo trae; con el impuesto sumado aparte, el renglón es la base y el ITBIS va
   * encima, en la factura. El papel tiene que decir cuál de las dos, porque
   * quien lo lee va a sumar o a restar el 18 % según lo que crea.
   */
  const itbisIncluido = company?.prices_include_tax ?? false;

  const cajeros: OpcionSelect[] = useMemo(
    () => team.filter(p => p.role && ROLES_MOSTRADOR.includes(p.role)).map(p => ({ id: p.id, label: p.full_name })), [team]);
  const lavadores: OpcionSelect[] = useMemo(
    () => team.filter(p => p.role && ROLES_LAVADOR.includes(p.role)).map(p => ({ id: p.id, label: p.full_name })), [team]);
  const opcServicios: OpcionSelect[] = useMemo(
    () => servicios.map(s => ({ id: s.id, label: s.name })), [servicios]);
  const opcCategorias: OpcionSelect[] = useMemo(
    () => categorias.map(c => ({ id: c.code, label: c.label })), [categorias]);

  const money = (c: number) => formatCents(c, symbol);

  const kpis: Kpi[] = useMemo(() => report ? [
    { id: 'ventas', label: 'Ventas del periodo', valor: report.kpis.ventas_cents, moneda: true, tono: 'ok',
      hint: `${report.kpis.facturas} facturas`, onClick: () => abrirDrill('Facturas del periodo', {}) },
    { id: 'ticket', label: 'Ticket promedio', valor: report.kpis.ticket_promedio_cents, moneda: true },
    { id: 'vehiculos', label: 'Vehículos atendidos', valor: report.kpis.vehiculos,
      hint: `${report.servicios_vendidos} servicios` },
    { id: 'anulado', label: 'Anulado', valor: report.kpis.anulado_cents, moneda: true,
      tono: report.kpis.anulado_cents > 0 ? 'bad' : undefined,
      hint: `${report.kpis.anuladas} facturas`,
      onClick: report.kpis.anuladas > 0 ? () => abrirDrill('Facturas anuladas', { status: 'anulada' }) : undefined },
    { id: 'descuentos', label: 'Descuentos', valor: report.kpis.descuento_cents, moneda: true, tono: 'warn' },
    { id: 'membego', label: 'Beneficio Membego', valor: report.kpis.membego_cents, moneda: true, tono: 'brand' },
    { id: 'itbis', label: 'ITBIS', valor: report.kpis.impuesto_cents, moneda: true },
    { id: 'clientes', label: 'Clientes con ficha', valor: report.kpis.clientes }
  ] : [], [report, abrirDrill]);

  const filtrosLegibles = useMemo(() => {
    const l: string[] = [];
    if (filtros.branch_id) l.push(`Sucursal: ${branches.find(b => b.id === filtros.branch_id)?.name ?? ''}`);
    if (filtros.cashier_id) l.push(`Cajero: ${team.find(t => t.id === filtros.cashier_id)?.full_name ?? ''}`);
    if (filtros.washer_id) l.push(`Lavador: ${team.find(t => t.id === filtros.washer_id)?.full_name ?? ''}`);
    if (filtros.service_id) l.push(`Servicio: ${servicios.find(s => s.id === filtros.service_id)?.name ?? ''}`);
    if (filtros.service_category) l.push(`Categoría: ${categorias.find(c => c.code === filtros.service_category)?.label ?? ''}`);
    if (filtros.payment_method) l.push(`Método: ${etiquetaMetodo(filtros.payment_method)}`);
    return l;
  }, [filtros, branches, team, servicios, categorias]);

  function exportCsv() {
    if (!report) return;
    const m = (c: number) => (c / 100).toFixed(2);
    const L: string[] = [`Reporte de ventas;${desde} a ${hasta}`];
    filtrosLegibles.forEach(f => L.push(`${f};`));
    L.push('', 'RESUMEN;');
    L.push(`Ventas;${m(report.kpis.ventas_cents)};${report.kpis.facturas} facturas`);
    L.push(`Ticket promedio;${m(report.kpis.ticket_promedio_cents)}`);
    L.push(`Anulado;${m(report.kpis.anulado_cents)};${report.kpis.anuladas} facturas`);
    L.push('', 'POR SERVICIO;Cant.;Importe');
    report.por_servicio.forEach(s => L.push(`${s.name};${s.qty};${m(s.sales_cents)}`));
    L.push('', 'POR PRODUCTO;Cant.;Importe');
    report.por_producto.forEach(s => L.push(`${s.name};${s.qty};${m(s.sales_cents)}`));
    L.push('', 'POR FORMA DE PAGO;Importe');
    report.por_metodo.forEach(x => L.push(`${etiquetaMetodo(x.method)};${m(x.amount_cents)}`));
    L.push('', 'POR CAJERO;Facturas;Importe');
    report.por_cajero.forEach(x => L.push(`${x.name};${x.invoice_count};${m(x.sales_cents)}`));
    const blob = new Blob(['﻿' + L.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ventas-${desde}-a-${hasta}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (phase !== 'ready' || !allowed) {
    return (
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        <ViewHeader title="Ventas" subtitle="Reporte comercial del periodo" />
        <ReadOnlyNotice>
          {phase !== 'ready' ? 'Disponible al conectar la base de datos.'
            : 'Su rol no permite consultar los reportes gerenciales.'}
        </ReadOnlyNotice>
      </div>
    );
  }

  if (error) return <ErrorState message={error} onRetry={reload} title="No se pudo cargar el reporte" />;

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <ViewHeader
        title="Ventas"
        subtitle="Qué se vendió, quién lo cobró y cómo se pagó"
        actions={
          <>
            {/* El interruptor va PEGADO al botón de imprimir, no escondido en
                los filtros: es una decisión sobre el papel, y se toma justo
                antes de pulsar. */}
            <div className="inline-flex rounded-lg border border-line overflow-hidden" role="group"
              aria-label="Nivel de detalle al imprimir">
              <button type="button" onClick={() => setConDetalle(true)}
                aria-pressed={conDetalle}
                className={`px-2.5 py-1 text-xs font-bold transition-colors ${
                  conDetalle ? 'bg-brand text-on-accent' : 'bg-surface-2 text-muted hover:text-strong'}`}>
                Detallado
              </button>
              <button type="button" onClick={() => setConDetalle(false)}
                aria-pressed={!conDetalle}
                className={`px-2.5 py-1 text-xs font-bold transition-colors ${
                  !conDetalle ? 'bg-brand text-on-accent' : 'bg-surface-2 text-muted hover:text-strong'}`}>
                Solo cantidades
              </button>
            </div>
            <Button variant="outline" size="sm" disabled={!report || loading || preparando}
              onClick={() => void prepararImpresion()}>
              {preparando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
              {preparando ? 'Preparando…' : 'Imprimir'}
            </Button>
            <Button variant="outline" size="sm" disabled={!report || loading} onClick={exportCsv}>
              <Download className="w-4 h-4" /> Exportar filtrado
            </Button>
          </>
        }
      />

      <div className="space-y-3 bg-surface/60 border border-line rounded-2xl p-4">
        <FiltroFechas valor={sel} onCambiar={setSel} disabled={loading} />
        <FiltrosReporteBar
          valor={filtros} onCambiar={setFiltros} disabled={loading}
          sucursales={branches.map(b => ({ id: b.id, label: b.name }))}
          cajeros={cajeros} lavadores={lavadores}
          servicios={opcServicios} categorias={opcCategorias}
          conMetodo conEstado
        />
      </div>

      <RejillaKpi kpis={kpis} cargando={loading || !report} symbol={symbol} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="space-y-2">
          <h3 className="font-bold text-strong text-sm">Ventas por servicio</h3>
          <TablaDatos
            columnas={[
              { id: 'n', label: 'Servicio', render: s => <span className="font-medium text-strong">{s.name}</span> },
              { id: 'q', label: 'Cant.', numerica: true, render: s => s.qty },
              { id: 'i', label: 'Importe', numerica: true, render: s => money(s.sales_cents) }
            ]}
            filas={report?.por_servicio ?? []} clave={s => s.service_id ?? s.name}
            cargando={loading} vacio="Sin ventas de servicios en el periodo."
            onFila={s => s.service_id && abrirDrill(`Ventas de ${s.name}`, { service_id: s.service_id })}
            etiqueta="Ventas por servicio" />
        </section>
        <section className="space-y-2">
          <h3 className="font-bold text-strong text-sm">Ventas por producto</h3>
          <TablaDatos
            columnas={[
              { id: 'n', label: 'Producto', render: s => <span className="font-medium text-strong">{s.name}</span> },
              { id: 'q', label: 'Cant.', numerica: true, render: s => s.qty },
              { id: 'i', label: 'Importe', numerica: true, render: s => money(s.sales_cents) }
            ]}
            filas={report?.por_producto ?? []} clave={s => s.product_id ?? s.name}
            cargando={loading} vacio="Sin ventas de productos en el periodo."
            etiqueta="Ventas por producto" />
        </section>
        <section className="space-y-2">
          <h3 className="font-bold text-strong text-sm">Ventas por forma de pago</h3>
          <p className="text-xs text-muted">
            Cómo se pagaron las ventas vigentes del periodo, lo fiado incluido: la suma es igual a
            «Ventas». Lo cobrado por una factura anulada no cuenta. El dinero que entró esos días
            —abonos a cuentas viejas incluidos— se ve en Caja.
          </p>
          <TablaDatos
            columnas={[
              { id: 'm', label: 'Método', render: x => etiquetaMetodo(x.method) },
              { id: 'i', label: 'Importe', numerica: true, render: x => money(x.amount_cents) }
            ]}
            filas={report?.por_metodo ?? []} clave={x => x.method}
            cargando={loading} vacio="Sin ventas en el periodo."
            onFila={x => abrirDrill(`Ventas · ${etiquetaMetodo(x.method)}`, { payment_method: x.method })}
            etiqueta="Ventas por forma de pago" />
        </section>
        <section className="space-y-2">
          <h3 className="font-bold text-strong text-sm">Ventas por cajero</h3>
          <TablaDatos
            columnas={[
              { id: 'n', label: 'Cajero', render: x => <span className="font-medium text-strong">{x.name}</span> },
              { id: 'f', label: 'Facturas', numerica: true, render: x => x.invoice_count },
              { id: 'i', label: 'Importe', numerica: true, render: x => money(x.sales_cents) }
            ]}
            filas={report?.por_cajero ?? []} clave={x => x.profile_id}
            cargando={loading} vacio="Sin ventas en el periodo."
            onFila={x => abrirDrill(`Ventas de ${x.name}`, { cashier_id: x.profile_id })}
            etiqueta="Ventas por cajero" />
        </section>
      </div>

      <PanelDetalle
        abierto={!!drill}
        titulo={drill?.titulo ?? ''}
        subtitulo={`${describirRango(sel)} · ${drillTotal} ${drillTotal === 1 ? 'factura' : 'facturas'}`}
        onCerrar={() => setDrill(null)}
      >
        {drillCargando ? (
          <p className="text-xs text-faint flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Cargando facturas…</p>
        ) : (
          <TablaDatos
            columnas={[
              { id: 'num', label: 'Factura', render: (f: FacturaReporte) => (
                <span className={f.is_annulled ? 'line-through text-faint' : 'font-medium text-strong'}>{f.invoice_number}</span>) },
              { id: 'fecha', label: 'Fecha', ocultarEnMovil: true,
                render: f => new Date(f.created_at).toLocaleString('es-DO', { day: '2-digit', month: '2-digit', hour: 'numeric', minute: '2-digit' }) },
              { id: 'cli', label: 'Cliente', render: f => f.customer_name },
              { id: 'placa', label: 'Placa', ocultarEnMovil: true, render: f => f.vehicle_plate || '—' },
              { id: 'tot', label: 'Total', numerica: true, render: f => money(f.total_cents) }
            ]}
            filas={facturas} clave={f => f.id}
            vacio="Ninguna factura en este universo." etiqueta="Facturas del reporte" />
        )}
      </PanelDetalle>

      {report && (
        <ReporteImprimible
          empresa={company?.trade_name}
          titulo="Reporte de ventas"
          periodo={describirRango(sel)}
          filtros={filtrosLegibles}
          generadoPor={profile?.full_name}
        >
          <div className="pr-kpis">
            {[
              ['Ventas', money(report.kpis.ventas_cents), `${report.kpis.facturas} facturas`],
              ['Ticket promedio', money(report.kpis.ticket_promedio_cents), ''],
              ['Vehículos', String(report.kpis.vehiculos), `${report.servicios_vendidos} servicios`],
              ['Anulado', money(report.kpis.anulado_cents), `${report.kpis.anuladas} facturas`]
            ].map(([l, v, h]) => (
              <div key={l as string}>
                <div className="pr-kpi-label">{l}</div><div className="pr-kpi-valor">{v}</div>
                {h && <div className="pr-kpi-label">{h}</div>}
              </div>
            ))}
          </div>
          <h3>Ventas por servicio</h3>
          <table><thead><tr><th>Servicio</th><th className="num">Cant.</th><th className="num">Importe</th></tr></thead>
            <tbody>{report.por_servicio.map(s => (
              <tr key={s.name}><td>{s.name}</td><td className="num">{s.qty}</td><td className="num">{money(s.sales_cents)}</td></tr>))}</tbody></table>
          {/* Los productos se veían en pantalla pero NO salían en el papel: el
              resumen impreso sumaba menos que la tarjeta «Ventas» y que su
              propio detalle, que sí los trae. */}
          {report.por_producto.length > 0 && (
            <>
              <h3>Ventas por producto</h3>
              <table><thead><tr><th>Producto</th><th className="num">Cant.</th><th className="num">Importe</th></tr></thead>
                <tbody>{report.por_producto.map(s => (
                  <tr key={s.product_id ?? s.name}><td>{s.name}</td><td className="num">{s.qty}</td><td className="num">{money(s.sales_cents)}</td></tr>))}</tbody></table>
            </>
          )}
          {cuadre && (
            <p className="pr-nota">
              Servicios {money(cuadre.servicios)} + productos {money(cuadre.productos)} = {money(cuadre.renglones)}.
              {cuadre.diferencia === 0
                ? ' Coincide con la tarjeta «Ventas».'
                : ` La tarjeta «Ventas» marca ${money(report.kpis.ventas_cents)}: la diferencia de ${money(cuadre.diferencia)} son impuestos y descuentos aplicados a la factura completa, no a un renglón.`}
            </p>
          )}
          {(filtros.service_id || filtros.service_category) && (
            <p className="pr-nota">
              Filtrado por servicio o categoría: entran las FACTURAS que lo contienen, con todos
              sus renglones. Por eso pueden aparecer otros servicios y productos vendidos en esas
              mismas facturas.
            </p>
          )}
          <h3>Ventas por forma de pago</h3>
          <table><thead><tr><th>Método</th><th className="num">Importe</th></tr></thead>
            <tbody>{report.por_metodo.map(x => (
              <tr key={x.method}><td>{etiquetaMetodo(x.method)}</td><td className="num">{money(x.amount_cents)}</td></tr>))}</tbody></table>
          <h3>Ventas por cajero</h3>
          <table><thead><tr><th>Cajero</th><th className="num">Facturas</th><th className="num">Importe</th></tr></thead>
            <tbody>{report.por_cajero.map(x => (
              <tr key={x.profile_id}><td>{x.name}</td><td className="num">{x.invoice_count}</td><td className="num">{money(x.sales_cents)}</td></tr>))}</tbody></table>
          {/* EL DETALLE. Lo que estaba detrás de cada cantidad y no salía en
              ninguna parte: cuáles fueron esos dos lavados básicos, a qué
              vehículo, en qué factura y quién los cobró. */}
          {conDetalle && renglones && (
            <>
              <h3>Detalle de cada venta</h3>
              {/* Antes decía aquí, siempre, «base sin ITBIS; la tarjeta Ventas
                  incluye el impuesto, por eso suma más». Con el impuesto
                  incluido en el precio eso era falso y contradecía al propio
                  papel. Ahora se dice lo que corresponde a cómo vende la
                  empresa, y la relación entre ambas cifras la da el cuadre de
                  arriba, calculado. */}
              <p className="pr-nota">
                Los importes son los mismos de «Ventas por servicio» y «Ventas por producto»:
                cantidad × precio, menos el descuento del renglón.
                {itbisIncluido
                  ? ' Ya llevan el ITBIS dentro: la empresa vende con el impuesto incluido en el precio.'
                  : ' Van sin ITBIS: el impuesto se suma aparte, en la factura.'}
              </p>
              {recortado && (
                <p className="pr-nota">
                  ATENCIÓN: hay más renglones de los que caben en un reporte. Se imprimen los
                  primeros {renglones.length}. Acote el periodo o use los filtros para verlos todos.
                </p>
              )}
              {detallePorConcepto.map(g => (
                <table key={g.clave}>
                  <thead>
                    <tr>
                      <th colSpan={3}>
                        {g.nombre} {g.esServicio ? '' : '(producto)'} · {g.unidades} {g.unidades === 1 ? 'unidad' : 'unidades'}
                      </th>
                      <th className="num" colSpan={3}>{money(g.importe)}</th>
                    </tr>
                    <tr>
                      <th>Fecha</th><th>Factura</th><th>Vehículo / cliente</th>
                      <th className="num">Cant.</th><th className="num">Importe</th><th>Facturó</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.filas.map((r, i) => (
                      <tr key={`${r.invoice_id}-${i}`}>
                        <td>{new Date(r.created_at).toLocaleString('es-DO', {
                          // El año completo: «11/09/26» es justo la forma
                          // de escribir que confunde 2026 con el año 26.
                          day: '2-digit', month: '2-digit', year: 'numeric',
                          hour: '2-digit', minute: '2-digit'
                        })}</td>
                        <td>{r.invoice_number}</td>
                        <td>{[r.vehicle_plate, r.customer_name].filter(Boolean).join(' · ') || '—'}</td>
                        <td className="num">{r.quantity}</td>
                        <td className="num">{money(r.amount_cents)}</td>
                        <td>{r.cashier_name ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
            </>
          )}

          <p className="pr-nota">Ventas de facturas vigentes; las anuladas se cuentan aparte y las notas de crédito quedan fuera. Las formas de pago son las de esas mismas ventas, lo fiado incluido, y suman lo mismo.{conDetalle && renglones ? ' El detalle solo incluye facturas vigentes, para que sume lo mismo que el resumen.' : ''}</p>
        </ReporteImprimible>
      )}
    </div>
  );
};
