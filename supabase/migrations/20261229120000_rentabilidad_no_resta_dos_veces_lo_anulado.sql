-- =============================================================================
-- RENTABILIDAD RESTABA DOS VECES CADA FACTURA ANULADA
--
-- EL SÍNTOMA
--
-- Con RD$ 2,250 de ventas vigentes y una factura de RD$ 1,180 anulada el mismo
-- día, el «Ingreso neto» salía en RD$ 1,070. Lo correcto es RD$ 2,250: la
-- factura anulada no es una venta, y ya está.
--
-- POR QUÉ
--
-- Anular una factura hace dos cosas: marca la original como anulada y emite una
-- nota de crédito (B04) por su importe. `profit_report` reaccionaba a las DOS:
--
--     ventas  = facturas NO anuladas          → la anulada ya no está
--     notas   = todas las B04 del periodo     → y se resta otra vez
--     ingreso = ventas − descuentos − notas
--
-- La venta salía del informe por un lado y se descontaba por el otro. Cada
-- anulación bajaba el ingreso neto, el margen de contribución y el resultado
-- operativo por el total de la factura. Y si la factura era de un mes y la
-- anulación de otro, el segundo mes cargaba con una resta que no era suya.
--
-- Además la resta se hacía con `total_cents`, que incluye el ITBIS, contra unas
-- ventas medidas por `subtotal_cents`. En una nota PARCIAL —la única que sí
-- corresponde restar, porque su factura sigue contando entera— se restaban
-- RD$ 1,180 donde la venta acreditada había sumado RD$ 1,000.
--
-- La prueba de reportes no lo veía porque su factura anulada se inserta a mano,
-- sin la nota de crédito que una anulación de verdad siempre deja.
--
-- EL ARREGLO
--
-- Solo cambia el renglón de notas de crédito:
--
--   1. Una nota se resta únicamente si la factura que acredita sigue vigente.
--   2. Se resta su base (subtotal − descuento), no su total con impuesto.
--
-- Todo lo demás de la función queda idéntico; se reescribe entera porque
-- PostgreSQL no permite cambiar un trozo.
--
-- LO QUE NO TOCA
--
-- El «Margen por servicio» y el reporte de Ventas siguen contando entera una
-- línea acreditada a medias. Es otro fallo, más pequeño, y va en su tarjeta.
-- =============================================================================

create or replace function public.profit_report(
  p_from      date,
  p_to        date,
  p_branch_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company     uuid := app.current_company_id();
  v_tz          text;
  v_ventas      bigint;   -- subtotal (antes de descuento e impuesto)
  v_descuentos  bigint;
  v_notas       bigint;   -- base de las notas de crédito sobre ventas que siguen vigentes
  v_ingreso_neto bigint;
  v_insumos     bigint;
  v_comisiones  bigint;
  v_margen_contrib bigint;
  v_gastos      bigint;
  v_nomina      bigint;
  v_resultado   bigint;
  v_margen      jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar los reportes gerenciales.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;

  select timezone into v_tz from public.companies where id = v_company;

  -- Ventas vigentes (subtotal y descuentos), excluyendo notas de crédito.
  select coalesce(sum(subtotal_cents), 0), coalesce(sum(discount_cents), 0)
    into v_ventas, v_descuentos
    from public.invoices
   where company_id = v_company
     and not is_annulled
     and ncf_type is distinct from 'B04'
     and app.dia_operativo(created_at, v_tz) between p_from and p_to
     and (p_branch_id is null or branch_id = p_branch_id);

  -- Notas de crédito del periodo que REBAJAN una venta que sigue contando.
  --
  -- Dos condiciones, y las dos importan:
  --
  --   · La factura acreditada sigue VIGENTE. Si ya está anulada —por una
  --     anulación completa o porque las notas parciales alcanzaron su total—,
  --     no está en `v_ventas`: restar además su nota es descontarla dos veces.
  --   · Se resta la BASE de la nota (subtotal − descuento), que es la misma
  --     medida con la que la venta entró en `v_ventas` y `v_descuentos`. Antes
  --     se restaba `total_cents`, que lleva el ITBIS: peras de manzanas.
  --
  -- Una nota sin factura de origen (un B04 importado) se sigue restando: no
  -- hay con qué comprobar que su venta ya salió del informe.
  select coalesce(sum(greatest(n.subtotal_cents - n.discount_cents, 0)), 0) into v_notas
    from public.invoices n
    left join public.invoices o on o.id = n.credits_invoice_id
   where n.company_id = v_company
     and n.ncf_type = 'B04'
     and (o.id is null or not o.is_annulled)
     and app.dia_operativo(n.created_at, v_tz) between p_from and p_to
     and (p_branch_id is null or n.branch_id = p_branch_id);

  v_ingreso_neto := v_ventas - v_descuentos - v_notas;

  -- Insumos consumidos, cruzando por la orden para respetar la sucursal.
  select coalesce(sum(sc.cost_cents), 0) into v_insumos
    from public.service_consumptions sc
    join public.work_orders o on o.id = sc.work_order_id
   where sc.company_id = v_company
     and app.dia_operativo(sc.created_at, v_tz) between p_from and p_to
     and (p_branch_id is null or o.branch_id = p_branch_id);

  -- Comisiones directas devengadas en el periodo.
  select coalesce(sum(amount_cents), 0) into v_comisiones
    from public.commissions
   where company_id = v_company
     and earned_on between p_from and p_to
     and (p_branch_id is null or branch_id = p_branch_id);

  v_margen_contrib := v_ingreso_neto - v_insumos - v_comisiones;

  -- Gastos operativos registrados.
  select coalesce(sum(amount_cents), 0) into v_gastos
    from public.expenses
   where company_id = v_company
     and expense_date between p_from and p_to
     and (p_branch_id is null or branch_id = p_branch_id);

  -- Nómina atribuible: por cada periodo de nómina aprobado o pagado que solape
  -- el rango, se toma el bruto MENOS sus comisiones (ya contadas arriba) y se
  -- prorratea por los días de solape. Sumar la nómina completa contaría las
  -- comisiones dos veces.
  select coalesce(sum(
           (pp.gross_cents - coalesce(pc.comisiones, 0))
           * (least(pp.period_to, p_to) - greatest(pp.period_from, p_from) + 1)
           / greatest(pp.period_to - pp.period_from + 1, 1)
         ), 0)
    into v_nomina
    from public.payroll_periods pp
    left join (
      select period_id, sum(commissions_cents) as comisiones
        from public.payroll_items group by period_id
    ) pc on pc.period_id = pp.id
   where pp.company_id = v_company
     and pp.status in ('aprobada', 'pagada')
     and pp.period_from <= p_to and pp.period_to >= p_from
     and (p_branch_id is null or pp.branch_id = p_branch_id or pp.branch_id is null);

  v_resultado := v_margen_contrib - v_gastos - v_nomina;

  -- Margen por servicio (ventas, cantidad, insumos, comisiones, margen).
  select coalesce(jsonb_agg(jsonb_build_object(
           'service_id', service_id, 'name', name,
           'sales_cents', sales_cents, 'qty', qty,
           'consumption_cents', consumo, 'commission_cents', comision,
           'margin_cents', sales_cents - consumo - comision,
           'margin_pct', case when sales_cents > 0
                              then round((sales_cents - consumo - comision) * 100.0 / sales_cents)::int
                              else null end
         ) order by (sales_cents - consumo - comision) desc), '[]'::jsonb)
    into v_margen
  from (
    select ii.service_id, ii.name,
           sum(ii.quantity * ii.unit_price_cents - ii.discount_cents)::bigint as sales_cents,
           sum(ii.quantity)::bigint as qty,
           coalesce((select sum(sc.cost_cents) from public.service_consumptions sc
                      join public.work_orders o2 on o2.id = sc.work_order_id
                     where sc.service_id = ii.service_id and sc.company_id = v_company
                       and app.dia_operativo(sc.created_at, v_tz) between p_from and p_to
                       and (p_branch_id is null or o2.branch_id = p_branch_id)), 0)::bigint as consumo,
           coalesce((select sum(c.amount_cents) from public.commissions c
                      where c.service_name = ii.name and c.company_id = v_company
                        and c.earned_on between p_from and p_to
                        and (p_branch_id is null or c.branch_id = p_branch_id)), 0)::bigint as comision
      from public.invoice_items ii
      join public.invoices i on i.id = ii.invoice_id
     where i.company_id = v_company and not i.is_annulled
       and i.ncf_type is distinct from 'B04'
       and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
       and (p_branch_id is null or i.branch_id = p_branch_id)
       and ii.item_type = 'service'
     group by ii.service_id, ii.name
  ) t;

  return jsonb_build_object(
    'from', p_from, 'to', p_to, 'branch_id', p_branch_id,
    'ventas_cents', v_ventas,
    'descuentos_cents', v_descuentos,
    'notas_credito_cents', v_notas,
    'ingreso_neto_cents', v_ingreso_neto,
    'insumos_cents', v_insumos,
    'comisiones_cents', v_comisiones,
    'margen_contribucion_cents', v_margen_contrib,
    'gastos_cents', v_gastos,
    'nomina_cents', v_nomina,
    'resultado_operativo_cents', v_resultado,
    'margen_por_servicio', v_margen
  );
end;
$$;

grant execute on function public.profit_report(date, date, uuid) to authenticated;

comment on function public.profit_report is
  'Estado de resultados estimado en cascada. Insumos por sucursal; comisiones '
  'una sola vez (la nómina entra sin su parte de comisiones). Las notas de '
  'crédito se restan por su base y solo si su factura sigue vigente: una '
  'factura anulada ya no está en las ventas. No es utilidad neta contable y '
  'por eso el resultado se rotula estimado.';
