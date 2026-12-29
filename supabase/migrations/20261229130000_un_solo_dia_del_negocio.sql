-- =============================================================================
-- Un solo «día del negocio».
--
-- EL SÍNTOMA
--   Un lavado entregado a las 9 p. m. del día 15 se pagaba en la quincena del
--   16 al 31. Una promoción dejaba de valer cuatro horas antes de terminar su
--   último día. Un gasto anotado de noche quedaba con fecha de mañana. El
--   recordatorio de una cita de las 10 a. m. le decía al cliente «a las 14:00».
--
-- LA CAUSA
--   El servidor de la base vive en UTC y el negocio en hora dominicana (UTC−4).
--   Entre las 8 p. m. y la medianoche, para el servidor ya es mañana. Ventas,
--   Rentabilidad, Kardex y Caja ya cortaban el día con `app.dia_operativo` y la
--   zona de la empresa; estas funciones seguían con `current_date`, `::date` o
--   comparando una hora con una fecha.
--
-- EL ARREGLO
--   1. Dos funciones nuevas: `app.zona_del_negocio()` y `app.hoy_del_negocio()`.
--   2. Los reportes cortan el día con `app.dia_operativo(…, zona)`.
--   3. Toda regla que preguntaba «¿qué día es hoy?» pregunta por el del negocio.
--   4. Las columnas que se rellenaban solas con la fecha del servidor se
--      rellenan con la del negocio.
--
-- Cada función se copia tal como estaba y solo cambian las líneas de fecha.
--
-- LO QUE NO TOCA
--   Los datos ya guardados. Una comisión, un gasto o una cuenta por cobrar que
--   se anotaron de noche con la fecha del día siguiente siguen con esa fecha:
--   moverlas cambia quincenas pasadas y es una decisión del propietario.
-- =============================================================================


-- ─────────────────────────────────────────────────────────────────────────────
-- 1 · La zona y el «hoy» del negocio
-- ─────────────────────────────────────────────────────────────────────────────
-- Sin argumento responden por la empresa de quien llama. Con argumento, por la
-- empresa que se les pasa: lo usan las funciones que ya la tienen en la mano y
-- los disparadores, que conocen la empresa de la fila y no la de la sesión.
--
-- SECURITY DEFINER porque también las evalúan los valores por defecto de las
-- columnas, desde funciones y roles que no siempre pueden leer `companies`. Lo
-- único que dejan ver es una zona horaria, y solo a quien ya puede usar el
-- esquema `app` (los usuarios anónimos no pueden).
create or replace function app.zona_del_negocio(p_company uuid default null)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    nullif((select c.timezone from public.companies c
             where c.id = coalesce(p_company, app.current_company_id())), ''),
    'America/Santo_Domingo');
$$;

create or replace function app.hoy_del_negocio(p_company uuid default null)
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.dia_operativo(now(), app.zona_del_negocio(p_company));
$$;

comment on function app.zona_del_negocio(uuid) is
  'Zona horaria de la empresa (la de quien llama si no se pasa una). Nunca nula.';
comment on function app.hoy_del_negocio(uuid) is
  'El día de hoy en la zona de la empresa. Úsese en vez de current_date, que es el día del servidor.';


-- ─────────────────────────────────────────────────────────────────────────────
-- 2 · Reportes: el día se corta en la zona del negocio
-- ─────────────────────────────────────────────────────────────────────────────

-- Rendimiento del personal: los lavados se cuentan en el día en que se entregaron.
create or replace function public.washer_performance(
  p_from date,
  p_to   date
)
returns table (
  profile_id           uuid,
  full_name            text,
  lavados              bigint,
  generado_cents       bigint,
  comision_cents       bigint,
  comision_pagada_cents bigint,
  costo_bps            integer,
  meta_lavados         integer,
  meta_generado_cents  bigint
)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if app.current_company_id() is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar el rendimiento del personal.'
      using errcode = 'insufficient_privilege';
  end if;
  return query
  with ordenes as (
    select a.profile_id, o.id as order_id,
           (select coalesce(sum(i.unit_price_cents * i.quantity - i.discount_cents), 0)
              from public.work_order_items i
             where i.work_order_id = o.id and i.item_type = 'service')
           / greatest(count(*) over (partition by o.id), 1) as parte_cents
      from public.work_orders o
      join public.work_order_assignees a on a.work_order_id = o.id
     where o.company_id = app.current_company_id()
       and o.status = 'entregado'
       and app.dia_operativo(o.delivered_at, (select app.zona_del_negocio())) between p_from and p_to
  ),
  produccion as (
    select ordenes.profile_id, count(distinct order_id) as lavados,
           coalesce(sum(parte_cents), 0) as generado_cents
      from ordenes group by ordenes.profile_id
  ),
  pagos as (
    select c.profile_id,
           coalesce(sum(c.amount_cents), 0) as comision_cents,
           coalesce(sum(c.amount_cents) filter (where c.is_paid), 0) as pagada_cents
      from public.commissions c
     where c.company_id = app.current_company_id()
       and c.earned_on between p_from and p_to
     group by c.profile_id
  ),
  metas as (
    select distinct on (g.profile_id)
           g.profile_id, g.target_washes, g.target_revenue_cents
      from public.washer_goals g
     where g.company_id = app.current_company_id()
       and g.period_from <= p_to and g.period_to >= p_from
     order by g.profile_id, (g.period_to - g.period_from) asc
  )
  select p.id, p.full_name,
         coalesce(pr.lavados, 0)::bigint, coalesce(pr.generado_cents, 0)::bigint,
         coalesce(pg.comision_cents, 0)::bigint, coalesce(pg.pagada_cents, 0)::bigint,
         case when coalesce(pr.generado_cents, 0) > 0
              then round(coalesce(pg.comision_cents, 0)::numeric * 10000 / pr.generado_cents)::integer
              else 0 end,
         m.target_washes, m.target_revenue_cents::bigint
    from public.profiles p
    left join produccion pr on pr.profile_id = p.id
    left join pagos      pg on pg.profile_id = p.id
    left join metas      m  on m.profile_id  = p.id
   where p.company_id = app.current_company_id()
     and p.role in ('operario', 'supervisor')
     and (p.is_active or pr.lavados is not null)
   order by coalesce(pr.generado_cents, 0) desc, p.full_name;
end;
$$;

-- Reporte de lavadores: lo mismo, y con la misma zona para calidad y para entregas.
create or replace function public.washer_report(
  p_from      date,
  p_to        date,
  p_branch_id uuid default null,
  p_profile_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_out     jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar el rendimiento del personal.'
      using errcode = 'insufficient_privilege';
  end if;

  with base as (
    -- washer_performance ya trae lavados, generado, comisión y metas. No se
    -- reescribe: se reutiliza y se le cuelga lo demás.
    select * from public.washer_performance(p_from, p_to)
  ),
  -- Reprocesos y revisiones por lavador, del control de calidad.
  calidad as (
    select r.washer_id,
           count(*) as revisiones,
           count(*) filter (where r.result = 'rechazado') as reprocesos,
           count(*) filter (where r.result = 'aprobado' and r.attempt = 1) as aprob_primera
      from public.qc_reviews r
     where r.company_id = v_company
       and r.washer_id is not null
       and app.dia_operativo(r.created_at,
             v_tz) between p_from and p_to
     group by r.washer_id
  ),
  -- Tiempo de ciclo (inicio→entrega) de las órdenes que trabajó, y sucursal.
  tiempos as (
    select a.profile_id,
           avg(extract(epoch from (o.delivered_at - o.started_at)))
             filter (where o.started_at is not null and o.delivered_at is not null) as seg_promedio,
           count(distinct o.id) filter (where p_branch_id is null or o.branch_id = p_branch_id) as lavados_sucursal
      from public.work_orders o
      join public.work_order_assignees a on a.work_order_id = o.id
     where o.company_id = v_company
       and o.status = 'entregado'
       and app.dia_operativo(o.delivered_at, v_tz) between p_from and p_to
     group by a.profile_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'profile_id', b.profile_id,
    'full_name', b.full_name,
    'lavados', b.lavados,
    'generado_cents', b.generado_cents,
    'ticket_promedio_cents',
      case when b.lavados > 0 then (b.generado_cents / b.lavados)::bigint else 0 end,
    'comision_cents', b.comision_cents,
    'comision_pagada_cents', b.comision_pagada_cents,
    'comision_pendiente_cents', b.comision_cents - b.comision_pagada_cents,
    'costo_bps', b.costo_bps,
    'meta_lavados', b.meta_lavados,
    'meta_generado_cents', b.meta_generado_cents,
    'cumplimiento_lavados_pct',
      case when coalesce(b.meta_lavados, 0) > 0
           then round(b.lavados * 100.0 / b.meta_lavados)::int else null end,
    'cumplimiento_generado_pct',
      case when coalesce(b.meta_generado_cents, 0) > 0
           then round(b.generado_cents * 100.0 / b.meta_generado_cents)::int else null end,
    'revisiones', coalesce(c.revisiones, 0),
    'reprocesos', coalesce(c.reprocesos, 0),
    'reproceso_pct',
      case when coalesce(c.revisiones, 0) > 0
           then round(c.reprocesos * 100.0 / c.revisiones)::int else null end,
    'aprobacion_primera_pct',
      case when coalesce(c.revisiones, 0) > 0
           then round(c.aprob_primera * 100.0 / c.revisiones)::int else null end,
    'segundos_promedio', round(coalesce(t.seg_promedio, 0))::bigint,
    'productividad_dia',
      case when (p_to - p_from + 1) > 0
           then round(b.lavados::numeric / (p_to - p_from + 1), 1) else 0 end
  ) order by b.generado_cents desc), '[]'::jsonb)
  into v_out
  from base b
  left join calidad c on c.washer_id = b.profile_id
  left join tiempos t on t.profile_id = b.profile_id
  where p_profile_id is null or b.profile_id = p_profile_id;

  return jsonb_build_object('from', p_from, 'to', p_to, 'lavadores', v_out);
end;
$$;

-- Las órdenes detrás de un lavador: el mismo corte que su total.
create or replace function public.washer_report_orders(
  p_from       date,
  p_to         date,
  p_profile_id uuid,
  p_page       integer default 0,
  p_size       integer default 50
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_total   bigint;
  v_rows    jsonb;
  v_size    integer := least(greatest(coalesce(p_size, 50), 1), 200);
  v_page    integer := greatest(coalesce(p_page, 0), 0);
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar el rendimiento del personal.'
      using errcode = 'insufficient_privilege';
  end if;

  select count(*) into v_total
    from public.work_orders o
    join public.work_order_assignees a on a.work_order_id = o.id
   where o.company_id = v_company and a.profile_id = p_profile_id
     and o.status = 'entregado'
     and app.dia_operativo(o.delivered_at, v_tz) between p_from and p_to;

  select coalesce(jsonb_agg(fila order by delivered_at desc), '[]'::jsonb)
    into v_rows
  from (
    select jsonb_build_object(
      'order_id', o.id,
      'order_number', o.order_number,
      'delivered_at', o.delivered_at,
      'vehicle_plate', o.vehicle_plate,
      'vehicle_make_model', o.vehicle_make_model,
      'servicios', (select string_agg(i.name, ', ')
                      from public.work_order_items i
                     where i.work_order_id = o.id and i.item_type = 'service'),
      'servicios_cents', (select coalesce(sum(i.unit_price_cents * i.quantity - i.discount_cents), 0)
                            from public.work_order_items i
                           where i.work_order_id = o.id and i.item_type = 'service'),
      -- Su parte: lo facturado en servicios repartido entre los asignados.
      -- `sum()` sobre bigint devuelve NUMERIC, y dividirlo dejaba centavos con
      -- decimales: 50000.000000000000, o 3333.333… al repartir entre tres. El
      -- dinero de este sistema son centavos ENTEROS; un céntimo fraccionario no
      -- existe y además hacía que las partes no sumaran el total. Se baja a
      -- bigint ANTES de dividir, así la división es entera.
      'parte_cents', (select coalesce(sum(i.unit_price_cents * i.quantity - i.discount_cents), 0)::bigint
                        from public.work_order_items i
                       where i.work_order_id = o.id and i.item_type = 'service')
                     / greatest((select count(*) from public.work_order_assignees x where x.work_order_id = o.id), 1)::bigint,
      'comision_cents', (select coalesce(sum(c.amount_cents), 0)
                           from public.commissions c
                          where c.work_order_id = o.id and c.profile_id = p_profile_id),
      'compartida', (select count(*) > 1 from public.work_order_assignees x where x.work_order_id = o.id),
      'otros_lavadores', (select string_agg(pp.full_name, ', ')
                            from public.work_order_assignees x
                            join public.profiles pp on pp.id = x.profile_id
                           where x.work_order_id = o.id and x.profile_id <> p_profile_id),
      'calidad', (select r.result::text from public.qc_reviews r
                   where r.work_order_id = o.id order by r.attempt desc limit 1)
    ) as fila,
    o.delivered_at
    from public.work_orders o
    join public.work_order_assignees a on a.work_order_id = o.id
   where o.company_id = v_company and a.profile_id = p_profile_id
     and o.status = 'entregado'
     and app.dia_operativo(o.delivered_at, v_tz) between p_from and p_to
   order by o.delivered_at desc
   limit v_size offset v_page * v_size
  ) t;

  return jsonb_build_object('total', v_total, 'rows', v_rows, 'page', v_page, 'size', v_size);
end;
$$;

-- Origen de clientes: clientes nuevos y facturas, en su día.
create or replace function public.customer_origin_summary(
  p_from date default null,
  p_to   date default null
)
returns jsonb
language sql
security invoker
stable
set search_path = public, app, pg_temp
as $$
  with rango as (
    select coalesce(p_from, app.hoy_del_negocio() - 365) as desde,
           coalesce(p_to,   app.hoy_del_negocio())       as hasta,
           app.zona_del_negocio()                        as zona
  ),
  base as (
    select c.origin,
           count(*)                                        as clientes,
           count(*) filter (where app.dia_operativo(c.created_at, (select zona from rango))
                            between (select desde from rango)
                                and (select hasta from rango)) as nuevos,
           coalesce(sum(c.total_visits), 0)                 as visitas,
           coalesce(sum(c.total_spent_cents), 0)            as consumo_historico_cents
    from public.customers c
    group by c.origin
  ),
  -- Lo facturado en el rango se cuenta sobre las facturas, no sobre el
  -- acumulado del cliente: el acumulado no sabe de fechas.
  facturado as (
    select c.origin,
           count(i.*)                            as facturas,
           coalesce(sum(i.total_cents), 0)::bigint as facturado_cents
    from public.invoices i
    join public.customers c on c.id = i.customer_id
    where not i.is_annulled
      and app.dia_operativo(i.created_at, (select zona from rango))
          between (select desde from rango)
                                 and (select hasta from rango)
    group by c.origin
  )
  select jsonb_build_object(
    'desde', (select desde from rango),
    'hasta', (select hasta from rango),
    'por_origen', coalesce(jsonb_object_agg(o.origin, jsonb_build_object(
        'clientes',        coalesce(b.clientes, 0),
        'nuevos',          coalesce(b.nuevos, 0),
        'visitas',         coalesce(b.visitas, 0),
        'consumo_historico_cents', coalesce(b.consumo_historico_cents, 0),
        'facturas',        coalesce(f.facturas, 0),
        'facturado_cents', coalesce(f.facturado_cents, 0)
      )), '{}'::jsonb)
  )
  -- Se parte del enum, no de las filas: un origen sin un solo cliente tiene que
  -- salir en cero, no desaparecer del informe.
  from (select unnest(enum_range(null::app.customer_origin))::text as origin) o
  left join base b      on b.origin::text = o.origin
  left join facturado f on f.origin::text = o.origin;
$$;

-- Nómina: las horas de una jornada cuentan en el día en que se entró a trabajar.
create or replace function public.open_payroll_period(
  p_from      date,
  p_to        date,
  p_branch_id uuid default null,
  p_notes     text default null
)
returns public.payroll_periods
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_period  public.payroll_periods;
  v_emp     record;
  v_item    public.payroll_items;
  v_days    integer;
  v_base    bigint;
  v_minutes integer;
  v_comm    bigint;
  v_adv     bigint;
  v_count   integer := 0;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'contador', 'superadmin') then
    raise exception 'Su rol no permite abrir nóminas.' using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.payroll_periods
             where company_id = v_company and period_from = p_from and period_to = p_to) then
    raise exception 'Ya existe una nómina para ese periodo.' using errcode = 'unique_violation';
  end if;

  v_days := (p_to - p_from) + 1;

  insert into public.payroll_periods (
    company_id, branch_id, period_from, period_to, notes, created_by
  ) values (v_company, p_branch_id, p_from, p_to, p_notes, auth.uid())
  returning * into v_period;

  for v_emp in
    select id, full_name, payroll_type, base_salary_cents, hourly_rate_cents
    from public.profiles
    where company_id = v_company and is_active
      and (p_branch_id is null or branch_id = p_branch_id)
    order by full_name
  loop
    -- Horas efectivamente trabajadas en el periodo (solo jornadas cerradas).
    select coalesce(sum(worked_minutes), 0) into v_minutes
    from public.attendance_records
    where profile_id = v_emp.id
      and checked_out_at is not null
      and app.dia_operativo(checked_in_at, v_tz) between p_from and p_to;

    v_base := case v_emp.payroll_type
      -- Mensual prorrateado sobre 30 días: es como se paga la quincena.
      when 'mensual'  then round(v_emp.base_salary_cents::numeric * v_days / 30)::bigint
      when 'por_hora' then round(v_emp.hourly_rate_cents::numeric * v_minutes / 60)::bigint
      else 0
    end;

    select coalesce(sum(amount_cents), 0) into v_comm
    from public.commissions
    where profile_id = v_emp.id and company_id = v_company
      and payroll_item_id is null and not is_paid
      and earned_on between p_from and p_to;

    select coalesce(sum(amount_cents), 0) into v_adv
    from public.payroll_advances
    where profile_id = v_emp.id and company_id = v_company
      and payroll_item_id is null;

    -- A quien no se le debe nada no se le abre partida: una nómina llena de
    -- ceros esconde a los que sí cobran.
    continue when v_base = 0 and v_comm = 0 and v_adv = 0;

    insert into public.payroll_items (
      company_id, period_id, profile_id, payroll_type, base_cents,
      worked_minutes, commissions_cents, advances_cents, net_cents
    ) values (
      v_company, v_period.id, v_emp.id, v_emp.payroll_type, v_base,
      v_minutes, v_comm, v_adv, v_base + v_comm - v_adv
    )
    returning * into v_item;

    update public.commissions set payroll_item_id = v_item.id
    where profile_id = v_emp.id and company_id = v_company
      and payroll_item_id is null and not is_paid
      and earned_on between p_from and p_to;

    update public.payroll_advances set payroll_item_id = v_item.id
    where profile_id = v_emp.id and company_id = v_company
      and payroll_item_id is null;

    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'No hay nada que pagar en ese periodo.' using errcode = 'no_data_found';
  end if;

  v_period := app.recalc_payroll_period(v_period.id);

  insert into public.audit_logs (company_id, branch_id, action, entity, entity_id, details)
  values (v_company, p_branch_id, 'ABRIR_NOMINA', 'payroll_period', v_period.id::text,
          format('%s al %s · %s empleados · neto %s centavos',
                 p_from, p_to, v_count, v_period.net_cents));

  return v_period;
end;
$$;

-- Estado de cuenta de una flota.
create or replace function public.fleet_statement(
  p_fleet_id uuid,
  p_from     date,
  p_to       date
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_fleet   public.fleets;
  v_result  jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar estados de cuenta.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;

  select * into v_fleet from public.fleets
  where id = p_fleet_id and company_id = v_company;
  if v_fleet.id is null then
    raise exception 'Flotilla inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  with ordenes as (
    select o.id, o.order_number, o.vehicle_plate, o.delivered_at,
           o.total_cents, o.consolidated_invoice_id,
           exists (select 1 from public.invoices i
                    where i.work_order_id = o.id and not i.is_annulled) as facturada_suelta
    from public.work_orders o
    where o.company_id = v_company
      and o.fleet_id = p_fleet_id
      and o.status = 'entregado'
      and app.dia_operativo(o.delivered_at, v_tz) between p_from and p_to
  )
  select jsonb_build_object(
    'fleet', jsonb_build_object('id', v_fleet.id, 'name', v_fleet.name,
                                'code', v_fleet.code, 'po_reference', v_fleet.po_reference),
    'from', p_from, 'to', p_to,
    'totals', jsonb_build_object(
      'services',        count(*),
      'total_cents',     coalesce(sum(total_cents), 0),
      'billed_cents',    coalesce(sum(total_cents) filter
                           (where consolidated_invoice_id is not null or facturada_suelta), 0),
      'unbilled_cents',  coalesce(sum(total_cents) filter
                           (where consolidated_invoice_id is null and not facturada_suelta), 0)
    ),
    'by_vehicle', coalesce((
      select jsonb_agg(x order by x ->> 'plate')
      from (
        select jsonb_build_object(
          'plate',       vehicle_plate,
          'services',    count(*),
          'total_cents', sum(total_cents)
        ) as x
        from ordenes group by vehicle_plate
      ) g
    ), '[]'::jsonb),
    -- Lo que la flotilla debe HOY, venga de donde venga: es el número por el
    -- que llama el dueño.
    'balance_cents', coalesce((
      select sum(r.total_cents - r.paid_cents)
      from public.receivables r
      where r.company_id = v_company
        and r.customer_id = v_fleet.customer_id
        and r.status = 'pendiente'
    ), 0)
  ) into v_result
  from ordenes;

  return v_result;
end;
$$;

-- Facturar el periodo de una flota: las mismas órdenes que muestra su estado de cuenta.
create or replace function public.invoice_fleet_period(
  p_fleet_id          uuid,
  p_from              date,
  p_to                date,
  p_client_request_id text,
  p_ncf_type          app.ncf_type default null
)
returns public.invoices
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company    uuid := app.current_company_id();
  v_tz         text := app.zona_del_negocio(v_company);
  v_fleet      public.fleets;
  v_existing   public.invoices;
  v_invoice    public.invoices;
  v_customer   public.customers;
  v_credit     record;
  v_order      record;
  v_branch     uuid;
  v_subtotal   bigint := 0;
  v_discount   bigint := 0;
  v_tax        bigint := 0;
  v_total      bigint := 0;
  v_count      integer := 0;
  v_ids        uuid[];
  v_ncf        text := null;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'contador', 'superadmin') then
    raise exception 'Su rol no permite facturar flotillas.' using errcode = 'insufficient_privilege';
  end if;
  if p_client_request_id is null or length(trim(p_client_request_id)) = 0 then
    raise exception 'Falta la clave de idempotencia' using errcode = 'invalid_parameter_value';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;

  -- Idempotencia: un segundo clic devuelve la factura ya emitida, no una nueva.
  select * into v_existing from public.invoices
  where company_id = v_company and client_request_id = p_client_request_id;
  if v_existing.id is not null then
    return v_existing;
  end if;

  -- Sin FOR UPDATE sobre fleets: la tabla solo tiene política de lectura, y
  -- bajo RLS un SELECT ... FOR UPDATE exige además política de UPDATE, así que
  -- devolvería cero filas. Lo que hay que serializar es el cupo, y eso se
  -- consigue bloqueando al cliente que paga, igual que hace create_invoice.
  select * into v_fleet from public.fleets
  where id = p_fleet_id and company_id = v_company;
  if v_fleet.id is null then
    raise exception 'Flotilla inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  select * into v_customer from public.customers
  where id = v_fleet.customer_id and company_id = v_company
  for update;

  -- Se factura a crédito, así que el cliente que paga tiene que tenerlo.
  select * into v_credit from app.credit_snapshot(v_fleet.customer_id);
  if not v_credit.credit_enabled then
    raise exception
      'El cliente de facturación de % no tiene crédito autorizado. Autorícelo antes de consolidar.',
      v_fleet.name using errcode = 'insufficient_privilege';
  end if;

  -- Órdenes entregadas del periodo que nadie ha cobrado todavía: ni por caja
  -- (una factura propia vigente) ni en una consolidada anterior. Se guardan los
  -- identificadores en un arreglo en vez de una tabla temporal: una tabla
  -- temporal rompería si se consolidan dos flotillas en la misma transacción.
  select array_agg(o.id),
         count(*),
         coalesce(sum(o.subtotal_cents), 0),
         coalesce(sum(o.discount_cents + o.membego_benefit_cents), 0),
         coalesce(sum(o.tax_cents), 0),
         coalesce(sum(o.total_cents), 0),
         -- La factura vive en una sucursal: se toma la de la primera orden del
         -- periodo. (No hay min(uuid), y tampoco tendría sentido.)
         (array_agg(o.branch_id order by o.delivered_at))[1]
    into v_ids, v_count, v_subtotal, v_discount, v_tax, v_total, v_branch
  from public.work_orders o
  where o.company_id = v_company
    and o.fleet_id = p_fleet_id
    and o.status = 'entregado'
    and app.dia_operativo(o.delivered_at, v_tz) between p_from and p_to
    and o.consolidated_invoice_id is null
    and not exists (
      select 1 from public.invoices i
      where i.work_order_id = o.id and not i.is_annulled
    );

  if v_count = 0 then
    raise exception 'No hay órdenes entregadas y sin cobrar de % entre el % y el %.',
      v_fleet.name, p_from, p_to using errcode = 'no_data_found';
  end if;

  if v_total > v_credit.available_cents then
    raise exception
      'La consolidación (%) supera el cupo disponible de % centavos. Cobre o amplíe el cupo.',
      v_total, v_credit.available_cents using errcode = 'check_violation';
  end if;

  if p_ncf_type is not null then
    if p_ncf_type = 'B04' then
      raise exception 'B04 es exclusivo de notas de crédito' using errcode = 'invalid_parameter_value';
    end if;
    v_ncf := app.allocate_ncf(v_company, p_ncf_type);
  end if;

  insert into public.invoices (
    company_id, branch_id, client_request_id, ncf, ncf_type,
    customer_id, customer_name, customer_tax_id, vehicle_plate,
    subtotal_cents, discount_cents, tax_cents, total_cents, change_cents,
    cash_session_id, cashier_id
  ) values (
    v_company, v_branch, p_client_request_id, v_ncf, p_ncf_type,
    v_fleet.customer_id, v_customer.name, v_customer.tax_id,
    -- No hay una placa: son muchas. El detalle va en las líneas.
    null,
    v_subtotal, v_discount, v_tax, v_total, 0,
    null, auth.uid()
  )
  returning * into v_invoice;

  -- Una línea por línea de orden, con la placa en el nombre: el estado de
  -- cuenta corporativo se lee por vehículo, no por concepto.
  insert into public.invoice_items (
    invoice_id, item_type, service_id, product_id, name,
    quantity, unit_price_cents, discount_cents, is_membego_covered
  )
  select v_invoice.id, i.item_type, i.service_id, i.product_id,
         i.name || ' · ' || p.vehicle_plate || ' · ' || p.order_number,
         i.quantity, i.unit_price_cents, i.discount_cents, i.is_membego_covered
  from public.work_orders p
  join public.work_order_items i on i.work_order_id = p.id
  where p.id = any(v_ids);

  -- Las órdenes quedan selladas contra esta factura: no se pueden volver a
  -- consolidar ni cobrar por caja.
  update public.work_orders
     set consolidated_invoice_id = v_invoice.id,
         payment_status = 'pendiente',
         payment_method = 'credito'
   where id = any(v_ids);

  -- Una sola cuenta por cobrar por toda la consolidación.
  perform app.open_receivable(v_invoice, v_total, v_fleet.customer_id);

  insert into public.audit_logs (company_id, branch_id, action, entity, entity_id, details, metadata)
  values (
    v_company, v_branch, 'FACTURAR_FLOTILLA', 'Invoice', v_invoice.id::text,
    format('%s · %s órdenes del %s al %s · %s centavos a crédito',
           v_fleet.name, v_count, p_from, p_to, v_total),
    jsonb_build_object('fleet_id', p_fleet_id, 'orders', v_count,
                       'from', p_from, 'to', p_to, 'total_cents', v_total)
  );

  return v_invoice;
end;
$$;

-- Índice de retrabajo.
create or replace function public.qc_rework_index(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare v_out jsonb;
begin
  if app.current_company_id() is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar el control de calidad.'
      using errcode = 'insufficient_privilege';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'profile_id', washer_id, 'name', coalesce(full_name, '—'),
    'reviews', reviews, 'rejected', rejected,
    'rework_pct', case when reviews = 0 then 0 else round(rejected * 100.0 / reviews)::int end
  ) order by rejected desc), '[]'::jsonb)
  into v_out
  from (
    select r.washer_id, p.full_name, count(*) as reviews,
           count(*) filter (where r.result = 'rechazado') as rejected
    from public.qc_reviews r
    left join public.profiles p on p.id = r.washer_id
    where r.company_id = app.current_company_id()
      and app.dia_operativo(r.created_at, (select app.zona_del_negocio())) between p_from and p_to
      and r.washer_id is not null
    group by r.washer_id, p.full_name) t;
  return v_out;
end;
$$;

-- Informe gerencial: ocho cortes por hora que comparaban contra la medianoche del servidor.
create or replace function public.management_report(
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
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_sales   jsonb;
  v_result  jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar los reportes gerenciales.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches where id = p_branch_id and company_id = v_company
  ) then
    raise exception 'Sucursal inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  -- Ventas del periodo: facturas vigentes, excluyendo notas de crédito (B04).
  select jsonb_build_object(
    'total_cents',    coalesce(sum(total_cents) filter (where not is_annulled), 0),
    'invoice_count',  count(*) filter (where not is_annulled),
    'annulled_cents', coalesce(sum(total_cents) filter (where is_annulled), 0),
    'annulled_count', count(*) filter (where is_annulled),
    'avg_ticket_cents',
      case when count(*) filter (where not is_annulled) = 0 then 0
           else (sum(total_cents) filter (where not is_annulled)
                 / count(*) filter (where not is_annulled))::bigint end
  ) into v_sales
  from public.invoices
  where company_id = v_company
    and app.dia_operativo(created_at, v_tz) between p_from and p_to
    and ncf_type is distinct from 'B04'
    and (p_branch_id is null or branch_id = p_branch_id);

  v_result := jsonb_build_object(
    'from', p_from, 'to', p_to,
    'branch_id', p_branch_id,
    'sales', v_sales,

    -- Cobros registrados en caja por método (entradas ligadas a facturas).
    'by_method', coalesce((
      select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount) order by amount desc)
      from (
        select m.method, sum(m.amount_cents) as amount
        from public.cash_movements m
        -- El movimiento no lleva sucursal: la hereda de su sesión de caja.
        join public.cash_sessions cs on cs.id = m.cash_session_id
        where m.company_id = v_company and m.type = 'inflow'
          and app.dia_operativo(m.created_at, v_tz) between p_from and p_to
          and (p_branch_id is null or cs.branch_id = p_branch_id)
        group by m.method
      ) t
    ), '[]'::jsonb),

    -- Ventas por servicio (renglones de facturas vigentes).
    'by_service', coalesce((
      select jsonb_agg(jsonb_build_object(
        'service_id', service_id, 'name', name, 'qty', qty, 'sales_cents', amount
      ) order by amount desc)
      from (
        select ii.service_id, ii.name, sum(ii.quantity) as qty,
               sum(ii.quantity * ii.unit_price_cents - ii.discount_cents) as amount
        from public.invoice_items ii
        join public.invoices i on i.id = ii.invoice_id
        where i.company_id = v_company and not i.is_annulled
          and i.ncf_type is distinct from 'B04'
          and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
          and (p_branch_id is null or i.branch_id = p_branch_id)
          and ii.item_type = 'service'
        group by ii.service_id, ii.name
      ) t
    ), '[]'::jsonb),

    -- Ventas por producto.
    'by_product', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', product_id, 'name', name, 'qty', qty, 'sales_cents', amount
      ) order by amount desc)
      from (
        select ii.product_id, ii.name, sum(ii.quantity) as qty,
               sum(ii.quantity * ii.unit_price_cents - ii.discount_cents) as amount
        from public.invoice_items ii
        join public.invoices i on i.id = ii.invoice_id
        where i.company_id = v_company and not i.is_annulled
          and i.ncf_type is distinct from 'B04'
          and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
          and (p_branch_id is null or i.branch_id = p_branch_id)
          and ii.item_type = 'product'
        group by ii.product_id, ii.name
      ) t
    ), '[]'::jsonb),

    -- Ventas por cajero.
    'by_employee', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', cashier_id, 'name', full_name, 'invoice_count', n, 'sales_cents', amount
      ) order by amount desc)
      from (
        select i.cashier_id, coalesce(p.full_name, '—') as full_name,
               count(*) as n, sum(i.total_cents) as amount
        from public.invoices i
        left join public.profiles p on p.id = i.cashier_id
        where i.company_id = v_company and not i.is_annulled
          and i.ncf_type is distinct from 'B04'
          and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
          and (p_branch_id is null or i.branch_id = p_branch_id)
        group by i.cashier_id, p.full_name
      ) t
    ), '[]'::jsonb),

    -- Gastos del periodo por categoría.
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object('category', category, 'amount_cents', amount) order by amount desc)
      from (
        select category, sum(amount_cents) as amount
        from public.expenses
        where company_id = v_company
          and expense_date between p_from and p_to
          and (p_branch_id is null or branch_id = p_branch_id)
        group by category
      ) t
    ), '[]'::jsonb),
    'expenses_total_cents', coalesce((
      select sum(amount_cents) from public.expenses
      where company_id = v_company and expense_date between p_from and p_to
        and (p_branch_id is null or branch_id = p_branch_id)
    ), 0),

    -- Compras del periodo y cuentas por pagar VIGENTES (independiente del rango).
    'purchases_total_cents', coalesce((
      select sum(total_cents) from public.purchases
      where company_id = v_company and status = 'recibida'
        and purchase_date between p_from and p_to
        and (p_branch_id is null or branch_id = p_branch_id)
    ), 0),
    'payables_cents', coalesce((
      select sum(total_cents - paid_cents) from public.purchases
      where company_id = v_company and status = 'recibida'
        and paid_cents < total_cents
        and (p_branch_id is null or branch_id = p_branch_id)
    ), 0),

    -- Cuentas por cobrar VIGENTES (0028): lo fiado que todavía no ha entrado.
    'receivables_cents', coalesce((
      select sum(total_cents - paid_cents) from public.receivables
      where company_id = v_company and status = 'pendiente'
        and (p_branch_id is null or branch_id = p_branch_id)
    ), 0),

    -- Costo de insumos consumidos por recetas en el periodo.
    'consumption_cents', coalesce((
      select sum(cost_cents) from public.service_consumptions
      where company_id = v_company
        and app.dia_operativo(created_at, v_tz) between p_from and p_to
    ), 0),

    -- Margen por servicio: ventas del servicio − costo de insumos consumidos.
    'service_margin', coalesce((
      select jsonb_agg(jsonb_build_object(
        'service_id', sid, 'name', sname,
        'sales_cents', sales, 'consumption_cents', cons,
        'margin_cents', sales - cons
      ) order by (sales - cons) desc)
      from (
        select coalesce(v.service_id, c.service_id) as sid,
               coalesce(v.name, s.name, '—') as sname,
               coalesce(v.amount, 0) as sales,
               coalesce(c.cost, 0) as cons
        from (
          select ii.service_id, ii.name,
                 sum(ii.quantity * ii.unit_price_cents - ii.discount_cents) as amount
          from public.invoice_items ii
          join public.invoices i on i.id = ii.invoice_id
          where i.company_id = v_company and not i.is_annulled
            and i.ncf_type is distinct from 'B04'
            and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
            and (p_branch_id is null or i.branch_id = p_branch_id)
          and (p_branch_id is null or i.branch_id = p_branch_id)
            and ii.item_type = 'service' and ii.service_id is not null
          group by ii.service_id, ii.name
        ) v
        full outer join (
          select service_id, sum(cost_cents) as cost
          from public.service_consumptions
          where company_id = v_company and service_id is not null
            and app.dia_operativo(created_at, v_tz) between p_from and p_to
          group by service_id
        ) c on c.service_id = v.service_id
        left join public.services s on s.id = coalesce(v.service_id, c.service_id)
      ) t
    ), '[]'::jsonb)
  );

  -- Utilidad bruta estimada del periodo: ventas − insumos consumidos − gastos.
  v_result := v_result || jsonb_build_object(
    'gross_profit_cents',
      (v_sales ->> 'total_cents')::bigint
      - (v_result ->> 'consumption_cents')::bigint
      - (v_result ->> 'expenses_total_cents')::bigint
  );

  return v_result;
end;
$$;


-- ─────────────────────────────────────────────────────────────────────────────
-- 3 · Reglas que preguntan «¿qué día es hoy?»
-- ─────────────────────────────────────────────────────────────────────────────

-- NCF: una secuencia vale hasta el final de su último día autorizado.
create or replace function app.allocate_ncf(p_company uuid, p_type app.ncf_type)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_seq   public.ncf_sequences%rowtype;
  v_value bigint;
begin
  select * into v_seq
  from public.ncf_sequences
  where company_id = p_company
    and ncf_type   = p_type
    and is_active
    and next_value <= range_end
    and authorized_until >= app.hoy_del_negocio(p_company)
  order by range_start
  limit 1
  for update;   -- serializa a los cajeros concurrentes

  if v_seq.id is null then
    raise exception
      'No hay secuencia NCF % vigente y con existencias para la empresa %. '
      'Solicite una nueva autorización a la DGII antes de facturar.',
      p_type, p_company
      using errcode = 'insufficient_resources';
  end if;

  v_value := v_seq.next_value;

  update public.ncf_sequences
     set next_value = next_value + 1
   where id = v_seq.id;

  -- Formato DGII: letra de serie + tipo (2 dígitos) + secuencia de 8 dígitos.
  return v_seq.series
       || substring(p_type::text from 2)
       || lpad(v_value::text, 8, '0');
end;
$$;

-- Estado fiscal: el mismo criterio que usa la asignación.
create or replace function public.fiscal_status()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with usable as (
    select s.ncf_type
    from public.ncf_sequences s
    where s.company_id = app.current_company_id()
      and s.is_active
      and s.next_value <= s.range_end        -- rango no agotado
      and s.authorized_until >= (select app.hoy_del_negocio()) -- autorización vigente
  )
  select jsonb_build_object(
    'ready', exists (select 1 from usable),
    'types', coalesce((select jsonb_agg(distinct ncf_type order by ncf_type) from usable), '[]'::jsonb)
  );
$$;

-- Promociones: valen hasta el final de su último día, y el día de la semana es el del negocio.
create or replace function app.promotion_discount(
  p_promotion  public.promotions,
  p_subtotal   bigint,
  p_customer_id uuid,
  p_lines      jsonb,
  p_as_of      date default null
)
returns bigint
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_base  bigint := 0;
  v_line  record;
  v_usos  integer;
begin
  -- Sin fecha, la promoción se juzga con el día del negocio, no el del servidor.
  p_as_of := coalesce(p_as_of, app.hoy_del_negocio(p_promotion.company_id));

  if not p_promotion.is_active then
    raise exception 'La promoción % está desactivada.', p_promotion.code
      using errcode = 'check_violation';
  end if;
  if p_as_of < p_promotion.starts_on then
    raise exception 'La promoción % empieza el %.', p_promotion.code, p_promotion.starts_on
      using errcode = 'check_violation';
  end if;
  if p_promotion.ends_on is not null and p_as_of > p_promotion.ends_on then
    raise exception 'La promoción % venció el %.', p_promotion.code, p_promotion.ends_on
      using errcode = 'check_violation';
  end if;
  -- extract(dow) devuelve 0 = domingo, igual que el arreglo.
  if p_promotion.weekdays is not null
     and not (extract(dow from p_as_of)::smallint = any (p_promotion.weekdays)) then
    raise exception 'La promoción % no aplica hoy.', p_promotion.code
      using errcode = 'check_violation';
  end if;
  if p_subtotal < p_promotion.min_purchase_cents then
    raise exception 'La promoción % exige una compra mínima de % centavos.',
      p_promotion.code, p_promotion.min_purchase_cents using errcode = 'check_violation';
  end if;
  if p_promotion.max_uses is not null and p_promotion.uses_count >= p_promotion.max_uses then
    raise exception 'La promoción % agotó sus % usos.', p_promotion.code, p_promotion.max_uses
      using errcode = 'check_violation';
  end if;

  if p_promotion.max_uses_per_customer is not null then
    if p_customer_id is null then
      raise exception 'La promoción % es por cliente: seleccione a quién se le aplica.',
        p_promotion.code using errcode = 'invalid_parameter_value';
    end if;
    select count(*) into v_usos from public.promotion_redemptions
    where promotion_id = p_promotion.id and customer_id = p_customer_id;
    if v_usos >= p_promotion.max_uses_per_customer then
      raise exception 'Ese cliente ya usó la promoción % las % veces permitidas.',
        p_promotion.code, p_promotion.max_uses_per_customer using errcode = 'check_violation';
    end if;
  end if;

  -- Base sobre la que se calcula: todo, o solo las líneas que encajan.
  for v_line in
    select * from jsonb_to_recordset(coalesce(p_lines, '[]'::jsonb)) as x(
      service_id   uuid,
      category     app.vehicle_category,
      amount_cents bigint
    )
  loop
    if p_promotion.scope = 'total'
       or (p_promotion.scope = 'servicio'  and v_line.service_id = p_promotion.service_id)
       or (p_promotion.scope = 'categoria' and v_line.category   = p_promotion.vehicle_category) then
      v_base := v_base + coalesce(v_line.amount_cents, 0);
    end if;
  end loop;

  if v_base <= 0 then
    raise exception 'La promoción % no aplica a nada de esta venta.', p_promotion.code
      using errcode = 'check_violation';
  end if;

  -- Un importe fijo mayor que la base no regala la diferencia: se topa.
  return case p_promotion.kind
    when 'porcentaje' then round(v_base::numeric * p_promotion.value_bps / 10000)::bigint
    else least(p_promotion.value_cents, v_base)
  end;
end;
$$;

-- Una promoción sin fecha de inicio empieza hoy.
create or replace function public.upsert_promotion(
  p_code                  text,
  p_name                  text,
  p_kind                  app.promotion_kind,
  p_scope                 app.promotion_scope default 'total',
  p_promotion_id          uuid default null,
  p_value_bps             integer default null,
  p_value_cents           bigint default null,
  p_service_id            uuid default null,
  p_vehicle_category      app.vehicle_category default null,
  p_starts_on             date default null,
  p_ends_on               date default null,
  p_weekdays              smallint[] default null,
  p_min_purchase_cents    bigint default 0,
  p_max_uses              integer default null,
  p_max_uses_per_customer integer default null,
  p_is_active             boolean default true
)
returns public.promotions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_promo   public.promotions;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'superadmin') then
    raise exception 'Su rol no permite administrar promociones.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_code is null or length(trim(p_code)) = 0 then
    raise exception 'La promoción necesita un código.' using errcode = 'check_violation';
  end if;
  if p_kind = 'porcentaje' and coalesce(p_value_bps, 0) <= 0 then
    raise exception 'Un descuento por porcentaje necesita su porcentaje.'
      using errcode = 'check_violation';
  end if;
  if p_kind = 'importe' and coalesce(p_value_cents, 0) <= 0 then
    raise exception 'Un descuento por importe necesita su importe.'
      using errcode = 'check_violation';
  end if;
  if p_scope = 'servicio' and p_service_id is null then
    raise exception 'Una promoción de un servicio necesita decir cuál.'
      using errcode = 'check_violation';
  end if;
  if p_scope = 'categoria' and p_vehicle_category is null then
    raise exception 'Una promoción por categoría necesita decir cuál.'
      using errcode = 'check_violation';
  end if;
  if p_service_id is not null and not exists (
    select 1 from public.services where id = p_service_id and company_id = v_company
  ) then
    raise exception 'Servicio inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  if p_promotion_id is null then
    insert into public.promotions (
      company_id, code, name, kind, scope,
      value_bps, value_cents, service_id, vehicle_category,
      starts_on, ends_on, weekdays, min_purchase_cents,
      max_uses, max_uses_per_customer, is_active, created_by
    ) values (
      v_company, upper(trim(p_code)), trim(p_name), p_kind, p_scope,
      case when p_kind = 'porcentaje' then p_value_bps end,
      case when p_kind = 'importe'    then p_value_cents end,
      case when p_scope = 'servicio'  then p_service_id end,
      case when p_scope = 'categoria' then p_vehicle_category end,
      coalesce(p_starts_on, app.hoy_del_negocio(v_company)), p_ends_on, p_weekdays,
      coalesce(p_min_purchase_cents, 0), p_max_uses, p_max_uses_per_customer,
      coalesce(p_is_active, true), auth.uid()
    )
    returning * into v_promo;
  else
    update public.promotions
       set code                  = upper(trim(p_code)),
           name                  = trim(p_name),
           kind                  = p_kind,
           scope                 = p_scope,
           value_bps             = case when p_kind = 'porcentaje' then p_value_bps end,
           value_cents           = case when p_kind = 'importe'    then p_value_cents end,
           service_id            = case when p_scope = 'servicio'  then p_service_id end,
           vehicle_category      = case when p_scope = 'categoria' then p_vehicle_category end,
           starts_on             = coalesce(p_starts_on, starts_on),
           ends_on               = p_ends_on,
           weekdays              = p_weekdays,
           min_purchase_cents    = coalesce(p_min_purchase_cents, 0),
           max_uses              = p_max_uses,
           max_uses_per_customer = p_max_uses_per_customer,
           is_active             = coalesce(p_is_active, is_active)
     where id = p_promotion_id and company_id = v_company
    returning * into v_promo;

    if v_promo.id is null then
      raise exception 'Promoción inexistente o fuera de su alcance.' using errcode = 'no_data_found';
    end if;
  end if;

  insert into public.audit_logs (company_id, action, entity, entity_id, details)
  values (v_company,
          case when p_promotion_id is null then 'CREAR_PROMOCION' else 'EDITAR_PROMOCION' end,
          'promotion', v_promo.id::text,
          format('%s · %s · %s', v_promo.code, v_promo.name,
                 case v_promo.kind when 'porcentaje'
                      then (v_promo.value_bps / 100)::text || '%'
                      else v_promo.value_cents::text || ' centavos' end));

  return v_promo;
end;
$$;

-- Crédito del cliente: lo vencido se mide contra hoy.
create or replace function app.credit_snapshot(
  p_customer_id uuid,
  p_as_of       date default null
)
returns table (
  credit_enabled  boolean,
  limit_cents     bigint,
  terms_days      integer,
  balance_cents   bigint,
  overdue_cents   bigint,
  oldest_due      date,
  available_cents bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select
    c.credit_enabled,
    c.credit_limit_cents,
    c.credit_terms_days,
    coalesce(r.balance, 0),
    coalesce(r.overdue, 0),
    r.oldest,
    greatest(0, c.credit_limit_cents - coalesce(r.balance, 0))
  from public.customers c
  cross join lateral (select coalesce(p_as_of, app.hoy_del_negocio(c.company_id)) as hoy) h
  left join lateral (
    select
      sum(total_cents - paid_cents)                                   as balance,
      sum(total_cents - paid_cents) filter (where due_on < h.hoy)   as overdue,
      min(due_on) filter (where due_on < h.hoy)                     as oldest
    from public.receivables
    where customer_id = c.id and status = 'pendiente'
  ) r on true
  where c.id = p_customer_id;
$$;

-- Cuenta por cobrar: se emite hoy y vence contando desde hoy.
create or replace function app.open_receivable(
  p_invoice     public.invoices,
  p_amount      bigint,
  p_customer_id uuid
)
returns public.receivables
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_snapshot record;
  v_result   public.receivables;
  v_hoy      date := app.hoy_del_negocio(p_invoice.company_id);
begin
  select * into v_snapshot from app.credit_snapshot(p_customer_id);
  if not found then
    raise exception 'Cliente inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  insert into public.receivables (
    company_id, branch_id, customer_id, invoice_id, work_order_id,
    issued_on, due_on, total_cents, created_by
  ) values (
    p_invoice.company_id, p_invoice.branch_id, p_customer_id, p_invoice.id,
    p_invoice.work_order_id,
    v_hoy, v_hoy + v_snapshot.terms_days, p_amount, auth.uid()
  )
  returning * into v_result;

  return v_result;
end;
$$;

-- Antigüedad de saldos.
create or replace function public.receivables_aging(p_as_of date default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_result  jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar las cuentas por cobrar.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Sin fecha, los tramos se miden contra el día del negocio.
  p_as_of := coalesce(p_as_of, app.hoy_del_negocio(v_company));

  -- Los tramos se miden en días transcurridos DESDE el vencimiento; lo que aún
  -- no vence va a «corriente», no al tramo 0-30.
  with saldos as (
    select r.customer_id,
           c.name as customer_name,
           r.total_cents - r.paid_cents as saldo,
           case
             when r.due_on >= p_as_of then 'corriente'
             when p_as_of - r.due_on <= 30 then 'd1_30'
             when p_as_of - r.due_on <= 60 then 'd31_60'
             when p_as_of - r.due_on <= 90 then 'd61_90'
             else 'd90_mas'
           end as tramo
    from public.receivables r
    join public.customers c on c.id = r.customer_id
    where r.company_id = v_company
      and r.status = 'pendiente'
      and r.total_cents > r.paid_cents
  )
  select jsonb_build_object(
    'as_of', p_as_of,
    'totals', jsonb_build_object(
      'corriente', coalesce(sum(saldo) filter (where tramo = 'corriente'), 0),
      'd1_30',     coalesce(sum(saldo) filter (where tramo = 'd1_30'), 0),
      'd31_60',    coalesce(sum(saldo) filter (where tramo = 'd31_60'), 0),
      'd61_90',    coalesce(sum(saldo) filter (where tramo = 'd61_90'), 0),
      'd90_mas',   coalesce(sum(saldo) filter (where tramo = 'd90_mas'), 0),
      'total',     coalesce(sum(saldo), 0),
      'vencido',   coalesce(sum(saldo) filter (where tramo <> 'corriente'), 0)
    ),
    'by_customer', coalesce((
      select jsonb_agg(x order by x ->> 'customer_name')
      from (
        select jsonb_build_object(
          'customer_id',   customer_id,
          'customer_name', customer_name,
          'corriente', coalesce(sum(saldo) filter (where tramo = 'corriente'), 0),
          'd1_30',     coalesce(sum(saldo) filter (where tramo = 'd1_30'), 0),
          'd31_60',    coalesce(sum(saldo) filter (where tramo = 'd31_60'), 0),
          'd61_90',    coalesce(sum(saldo) filter (where tramo = 'd61_90'), 0),
          'd90_mas',   coalesce(sum(saldo) filter (where tramo = 'd90_mas'), 0),
          'total',     sum(saldo)
        ) as x
        from saldos group by customer_id, customer_name
      ) g
    ), '[]'::jsonb)
  ) into v_result
  from saldos;

  return v_result;
end;
$$;

-- Un gasto sin fecha es de hoy.
create or replace function public.create_expense(
  p_branch_id         uuid,
  p_client_request_id text,
  p_description       text,
  p_amount_cents      bigint,
  p_category          app.expense_category default 'varios',
  p_payment_method    app.payment_method default 'efectivo',
  p_supplier_name     text default null,
  p_invoice_ref       text default null,
  p_expense_date      date default null,
  p_cash_session_id   uuid default null
)
returns public.expenses
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company  uuid;
  v_existing public.expenses;
  v_expense  public.expenses;
begin
  if p_client_request_id is null or length(trim(p_client_request_id)) = 0 then
    raise exception 'Falta la clave de idempotencia' using errcode = 'invalid_parameter_value';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'El importe del gasto debe ser mayor que cero'
      using errcode = 'invalid_parameter_value';
  end if;

  v_company := app.current_company_id();

  select * into v_existing from public.expenses
  where company_id = v_company and client_request_id = p_client_request_id;
  if v_existing.id is not null then
    return v_existing;
  end if;

  -- Un gasto en efectivo sin caja abierta no puede registrarse: saldría dinero
  -- de una gaveta que nadie está cuadrando.
  if p_payment_method = 'efectivo' then
    if p_cash_session_id is null
       or not exists (select 1 from public.cash_sessions
                      where id = p_cash_session_id and status = 'open') then
      raise exception 'Un gasto en efectivo exige una caja abierta'
        using errcode = 'invalid_parameter_value';
    end if;
  end if;

  insert into public.expenses (
    company_id, branch_id, client_request_id, category, description, amount_cents,
    payment_method, supplier_name, invoice_ref, cash_session_id, expense_date, created_by
  ) values (
    v_company, p_branch_id, p_client_request_id, p_category, p_description, p_amount_cents,
    p_payment_method, p_supplier_name, p_invoice_ref, p_cash_session_id,
    coalesce(p_expense_date, app.hoy_del_negocio(v_company)), auth.uid()
  )
  returning * into v_expense;

  if p_payment_method = 'efectivo' then
    insert into public.cash_movements (
      company_id, cash_session_id, type, method, amount_cents, reason, expense_id, created_by
    ) values (
      v_company, p_cash_session_id, 'outflow', 'efectivo', p_amount_cents,
      'Gasto: ' || p_description, v_expense.id, auth.uid()
    );
  end if;

  insert into public.audit_logs (company_id, branch_id, action, entity, entity_id, details)
  values (v_company, p_branch_id, 'REGISTRAR_GASTO', 'Expense', v_expense.id::text,
          p_description || ' · ' || p_amount_cents || ' centavos (' || p_payment_method || ')');

  return v_expense;
end;
$$;

-- Compras: qué está vencido.
create or replace function public.purchases_summary(
  p_from      date default null,
  p_to        date default null,
  p_supplier_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_result  jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar el resumen de compras.'
      using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'compras_cents', coalesce(sum(total_cents), 0),
    'compras_count', count(*),
    'pagado_cents', coalesce(sum(paid_cents), 0),
    'pendiente_cents', coalesce(sum(total_cents - paid_cents) filter (where paid_cents < total_cents), 0),
    -- Vencido: crédito con saldo cuya fecha de vencimiento ya pasó.
    'vencido_cents', coalesce(sum(total_cents - paid_cents)
      filter (where is_credit and paid_cents < total_cents
                and due_date is not null and due_date < app.hoy_del_negocio(v_company)), 0)
  ) into v_result
  from public.purchases
  where company_id = v_company
    and (p_from is null or p_to is null or purchase_date between p_from and p_to)
    and (p_supplier_id is null or supplier_id = p_supplier_id)
    and status <> 'anulada';

  -- Proveedores con saldo pendiente (vigente, sin importar el rango: es una deuda).
  v_result := v_result || jsonb_build_object(
    'proveedores_con_saldo', coalesce((
      select count(*) from (
        select supplier_id from public.purchases
        where company_id = v_company and supplier_id is not null
          and paid_cents < total_cents and status <> 'anulada'
        group by supplier_id) t), 0));

  return v_result;
end;
$$;

-- Ficha del proveedor: lo mismo.
create or replace function public.supplier_detail(
  p_supplier_id uuid,
  p_from        date default null,
  p_to          date default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_result  jsonb;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar los proveedores.'
      using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.suppliers
                 where id = p_supplier_id and company_id = v_company) then
    raise exception 'Proveedor inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;

  select jsonb_build_object(
    -- Totales de SIEMPRE: la relación y la deuda no dependen del rango.
    'total_comprado_cents', coalesce((
      select sum(total_cents) from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company and status <> 'anulada'), 0),
    'saldo_cents', coalesce((
      select sum(total_cents - paid_cents) from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company
        and paid_cents < total_cents and status <> 'anulada'), 0),
    'vencido_cents', coalesce((
      select sum(total_cents - paid_cents) from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company
        and is_credit and paid_cents < total_cents and status <> 'anulada'
        and due_date is not null and due_date < app.hoy_del_negocio(v_company)), 0),
    'compras_total', coalesce((
      select count(*) from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company and status <> 'anulada'), 0),
    'ultima_compra', (
      select purchase_date from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company and status <> 'anulada'
      order by purchase_date desc limit 1),
    -- Del PERIODO, si se pidió: cuánto se le compró en ese rango.
    'periodo_cents', case when p_from is null or p_to is null then null else coalesce((
      select sum(total_cents) from public.purchases
      where supplier_id = p_supplier_id and company_id = v_company and status <> 'anulada'
        and purchase_date between p_from and p_to), 0) end,
    -- Lo que más se le compra, por importe.
    'productos_top', coalesce((
      select jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'total_cents', total) order by total desc)
      from (
        select p.name, sum(pi.quantity) qty, sum(pi.quantity * pi.unit_cost_cents) total
        from public.purchase_items pi
        join public.purchases pu on pu.id = pi.purchase_id
        join public.products p on p.id = pi.product_id
        where pu.supplier_id = p_supplier_id and pi.company_id = v_company and pu.status <> 'anulada'
        group by p.id, p.name
        order by total desc limit 8) t), '[]'::jsonb),
    -- El historial de compras (las últimas 20).
    'compras', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'invoice_ref', invoice_ref, 'purchase_date', purchase_date,
        'total_cents', total_cents, 'paid_cents', paid_cents, 'is_credit', is_credit,
        'due_date', due_date, 'status', status,
        'vencida', is_credit and paid_cents < total_cents and due_date is not null and due_date < app.hoy_del_negocio(v_company)
      ) order by purchase_date desc)
      from (select * from public.purchases
            where supplier_id = p_supplier_id and company_id = v_company
            order by purchase_date desc limit 20) p), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

-- Mantenimiento: el servicio se hizo hoy y el siguiente se cuenta desde hoy.
create or replace function public.complete_maintenance(
  p_maintenance_id uuid,
  p_cost_cents     bigint default 0,
  p_resolution     text default null,
  p_parts          text default null
)
returns public.maintenance_orders
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_hoy     date := app.hoy_del_negocio(v_company);
  v_order   public.maintenance_orders;
  v_equip   public.equipment;
  v_minutes integer;
begin
  if not app.has_role('propietario', 'administrador', 'supervisor', 'superadmin') then
    raise exception 'Su rol no permite cerrar intervenciones de mantenimiento.'
      using errcode = 'insufficient_privilege';
  end if;
  if coalesce(p_cost_cents, 0) < 0 then
    raise exception 'El costo no puede ser negativo.' using errcode = 'check_violation';
  end if;

  select * into v_order from public.maintenance_orders
  where id = p_maintenance_id and company_id = v_company for update;
  if v_order.id is null then
    raise exception 'Intervención inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;
  if v_order.status <> 'abierta' then
    raise exception 'Esta intervención ya está cerrada.' using errcode = 'check_violation';
  end if;

  select * into v_equip from public.equipment
  where id = v_order.equipment_id and company_id = v_company for update;

  v_minutes := greatest(0, (extract(epoch from (now() - v_order.started_at)) / 60)::integer);

  update public.maintenance_orders
     set status = 'completada', finished_at = now(),
         cost_cents = coalesce(p_cost_cents, 0),
         resolution = p_resolution, parts = p_parts
   where id = p_maintenance_id
  returning * into v_order;

  update public.equipment
     set status = 'operativo',
         maintenance_cents = maintenance_cents + coalesce(p_cost_cents, 0),
         downtime_minutes  = downtime_minutes + v_minutes,
         last_service_at   = v_hoy,
         next_service_at   = case when service_every_days is not null
                                  then v_hoy + service_every_days
                                  else next_service_at end
   where id = v_equip.id and company_id = v_company;

  insert into public.audit_logs (company_id, branch_id, action, entity, entity_id, details)
  values (v_company, v_equip.branch_id, 'CERRAR_MANTENIMIENTO', 'equipment', v_equip.id,
          format('%s · costo %s · %s min fuera de servicio',
                 v_equip.name, coalesce(p_cost_cents, 0), v_minutes));

  return v_order;
end;
$$;

-- Avisos: vencimientos y cajas de ayer contra el día del negocio, y las horas que se
-- le escriben al cliente, en la hora del negocio.
create or replace function public.refresh_alerts()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text := app.zona_del_negocio(v_company);
  v_dia     date := app.dia_operativo(now(), v_tz);
  v_hoy     text := v_dia::text;
  v_row     record;
  v_stock   integer := 0;
  v_venc    integer := 0;
  v_mant    integer := 0;
  v_citas   integer := 0;
  v_caja    integer := 0;
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite refrescar los avisos.' using errcode = 'insufficient_privilege';
  end if;

  -- ------------------------------------------------------------ Stock bajo
  for v_row in
    select id, branch_id, name, code, stock, min_stock, unit
    from public.products
    where company_id = v_company and is_active and stock <= min_stock
  loop
    if app.enqueue_notification(
      v_company, 'stock_bajo', 'interno',
      format('%s bajo mínimo', v_row.name),
      format('Quedan %s %s de %s (mínimo %s). Toca reponer.',
             v_row.stock, coalesce(v_row.unit, 'u'), v_row.code, v_row.min_stock),
      'stock_bajo:' || v_row.id::text || ':' || v_hoy,
      v_row.branch_id
    ) then
      v_stock := v_stock + 1;
    end if;
  end loop;

  -- ------------------------------------------------------ Cuentas vencidas
  for v_row in
    select r.id, r.branch_id, r.due_on, r.total_cents - r.paid_cents as saldo,
           c.name as cliente
    from public.receivables r
    join public.customers c on c.id = r.customer_id
    where r.company_id = v_company and r.status = 'pendiente' and r.due_on < v_dia
  loop
    if app.enqueue_notification(
      v_company, 'cuenta_vencida', 'interno',
      format('%s debe desde el %s', v_row.cliente, v_row.due_on),
      format('Saldo vencido de %s centavos, %s días de atraso.',
             v_row.saldo, v_dia - v_row.due_on),
      'cuenta_vencida:' || v_row.id::text || ':' || v_hoy,
      v_row.branch_id
    ) then
      v_venc := v_venc + 1;
    end if;
  end loop;

  -- -------------------------------------------------- Mantenimiento vencido
  for v_row in
    select id, branch_id, name, next_service_at
    from public.equipment
    where company_id = v_company and status <> 'retirado'
      and next_service_at is not null and next_service_at <= v_dia
  loop
    if app.enqueue_notification(
      v_company, 'mantenimiento_pendiente', 'interno',
      format('%s necesita mantenimiento', v_row.name),
      format('Le tocaba el %s. Un equipo parado en hora punta cuesta más que el servicio.',
             v_row.next_service_at),
      'mantenimiento:' || v_row.id::text || ':' || v_hoy,
      v_row.branch_id
    ) then
      v_mant := v_mant + 1;
    end if;
  end loop;

  -- ------------------------------------------------- Citas de las próximas 24 h
  for v_row in
    select a.id, a.branch_id, a.customer_name, a.customer_phone,
           a.vehicle_plate, a.scheduled_at, a.service_name
    from public.appointments a
    where a.company_id = v_company
      and a.status in ('pendiente', 'confirmada')
      and a.scheduled_at >= now()
      and a.scheduled_at < now() + interval '24 hours'
  loop
    if app.enqueue_notification(
      v_company, 'recordatorio_cita',
      (case when v_row.customer_phone is not null
            then 'cliente' else 'interno' end)::app.notification_audience,
      format('Cita de %s', v_row.customer_name),
      format('%s, le recordamos su cita del %s para %s (%s).',
             v_row.customer_name,
             to_char(v_row.scheduled_at at time zone v_tz, 'DD/MM a las HH24:MI'),
             coalesce(v_row.service_name, 'su servicio'), v_row.vehicle_plate),
      'cita:' || v_row.id::text,
      v_row.branch_id,
      (case when v_row.customer_phone is not null
            then 'whatsapp' else 'app' end)::app.notification_channel,
      null, null, v_row.id, v_row.customer_phone
    ) then
      v_citas := v_citas + 1;
    end if;
  end loop;

  -- ------------------------------------------- Caja abierta de un día anterior
  -- Una caja que no se cierra al terminar el turno es un arqueo que ya no se
  -- puede cuadrar contra nada.
  for v_row in
    select cs.id, cs.branch_id, cs.opened_at, b.name as sucursal
    from public.cash_sessions cs
    left join public.branches b on b.id = cs.branch_id
    where cs.company_id = v_company and cs.status = 'open'
      and app.dia_operativo(cs.opened_at, v_tz) < v_dia
  loop
    if app.enqueue_notification(
      v_company, 'caja_sin_cerrar', 'interno',
      format('Caja sin cerrar en %s', coalesce(v_row.sucursal, 'la sucursal')),
      format('Abierta desde el %s. Un arqueo tardío ya no cuadra contra nada.',
             to_char(v_row.opened_at at time zone v_tz, 'DD/MM')),
      'caja_sin_cerrar:' || v_row.id::text || ':' || v_hoy,
      v_row.branch_id
    ) then
      v_caja := v_caja + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'stock_bajo', v_stock,
    'cuentas_vencidas', v_venc,
    'mantenimiento', v_mant,
    'citas', v_citas,
    'caja_sin_cerrar', v_caja,
    'total', v_stock + v_venc + v_mant + v_citas + v_caja
  );
end;
$$;

-- El año del número de orden.
create or replace function app.assign_order_number()
returns trigger
language plpgsql
as $$
declare
  v_year text;
begin
  -- El año es el del negocio: a las 9 p. m. del 31 de diciembre sigue siendo este año.
  v_year := to_char(now() at time zone app.zona_del_negocio(new.company_id), 'YYYY');
  if new.order_number is null or new.order_number = '' then
    new.order_number := 'CW-' || v_year || '-' ||
      lpad(app.next_document_number(new.company_id, 'work_order', v_year)::text, 5, '0');
  end if;
  return new;
end;
$$;


-- ─────────────────────────────────────────────────────────────────────────────
-- 4 · Columnas que se rellenan solas con la fecha de hoy
-- ─────────────────────────────────────────────────────────────────────────────
-- `earned_on` es la que decide en qué quincena se paga una comisión.
alter table public.commissions alter column earned_on     set default app.hoy_del_negocio();
alter table public.expenses    alter column expense_date  set default app.hoy_del_negocio();
alter table public.purchases   alter column purchase_date set default app.hoy_del_negocio();
alter table public.receivables alter column issued_on     set default app.hoy_del_negocio();
alter table public.promotions  alter column starts_on     set default app.hoy_del_negocio();
