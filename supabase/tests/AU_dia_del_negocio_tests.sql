-- =============================================================================
-- Un solo «día del negocio» (migración 20261229130000).
-- Continúa sobre las vars de 10/20/30/97: c_a, c_b, b_a, u_owner_a,
-- u_cashier_a, op1, serv, flota.
--
-- El servidor vive en UTC y el negocio en hora dominicana. De 8 p. m. a
-- medianoche el servidor ya está en «mañana», y todo lo que cortaba el día con
-- su reloj se equivocaba durante esas cuatro horas.
--
-- Dos partes:
--   1. REPORTES. Un lavado entregado a las 9 p. m. del día 15 es del día 15, en
--      todos los reportes. La sesión se pone en UTC, como en producción.
--   2. «HOY». No se puede mover el reloj, así que se mueve la sesión a una zona
--      donde hoy es otro día: lo que siga mirando la fecha de la sesión falla.
--
-- Universo propio en 2097.
-- =============================================================================

set role postgres;
set timezone = 'UTC';

do $$
declare
  c    uuid := test.var('c_a')::uuid;
  b    uuid := test.var('b_a')::uuid;
  u    uuid := test.var('u_cashier_a')::uuid;
  op   uuid := test.var('op1')::uuid;
  v_cli uuid;
  v_ord uuid;
begin
  -- Todo ocurre el 15 de marzo de 2097 a partir de las 8:30 p. m., hora
  -- dominicana. Para el servidor ya es 16.
  insert into public.customers (company_id, branch_id, name, phone, created_at)
  values (c, b, 'Cliente Nocturno', '809-555-2097', '2097-03-15 21:00:00-04')
  returning id into v_cli;
  perform test.set_var('dn_cli', v_cli::text);

  insert into public.work_orders (company_id, branch_id, order_number, customer_name,
    vehicle_plate, status, fleet_id, arrival_at, started_at, delivered_at)
  values (c, b, 'DN-ORD-1', 'Cliente Nocturno', 'DN0001', 'entregado', test.var('flota')::uuid,
    '2097-03-15 20:20:00-04', '2097-03-15 20:30:00-04', '2097-03-15 21:00:00-04')
  returning id into v_ord;
  insert into public.work_order_items (work_order_id, item_type, service_id, name, quantity, unit_price_cents)
  values (v_ord, 'service', test.var('serv')::uuid, 'Lavado Alfa', 1, 150000);
  insert into public.work_order_assignees (work_order_id, profile_id, company_id)
  values (v_ord, op, c);

  insert into public.qc_reviews (company_id, branch_id, work_order_id, attempt, result, washer_id, created_at)
  values (c, b, v_ord, 1, 'aprobado', op, '2097-03-15 21:10:00-04');

  -- La comisión de ese lavado, y otra pequeña del 16 para que la segunda
  -- quincena también le abra partida.
  insert into public.commissions (company_id, branch_id, profile_id, work_order_id,
    service_name, base_cents, commission_bps, amount_cents, earned_on)
  values (c, b, op, v_ord, 'Lavado Alfa', 150000, 1000, 15000, '2097-03-15'),
         (c, b, op, v_ord, 'Lavado Alfa',  10000, 1000,  1000, '2097-03-16');

  -- Jornadas: tres horas la noche del 15 y una hora la mañana del 16.
  insert into public.attendance_records (company_id, branch_id, profile_id,
    checked_in_at, checked_out_at, worked_minutes)
  values (c, b, op, '2097-03-15 20:30:00-04', '2097-03-15 23:30:00-04', 180),
         (c, b, op, '2097-03-16 08:00:00-04', '2097-03-16 09:00:00-04', 60);

  insert into public.invoices (company_id, branch_id, invoice_number, customer_id, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'DN-INV-1', v_cli, 'Cliente Nocturno', 100000, 0, 18000, 118000, u, '2097-03-15 21:00:00-04');
end $$;

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

-- ═════════════════════════════════════════════════════════════════════════════
-- 1 · Reportes: las 9 p. m. del 15 son del 15
-- ═════════════════════════════════════════════════════════════════════════════

-- ── Rendimiento del personal ──
select test.check('rendimiento: el lavado de las 9 p. m. del 15 cuenta en la primera quincena',
  (select lavados = 1 and generado_cents = 150000
     from public.washer_performance('2097-03-01', '2097-03-15')
    where profile_id = test.var('op1')::uuid));
select test.check('rendimiento: y no en la segunda',
  coalesce((select lavados from public.washer_performance('2097-03-16', '2097-03-31')
             where profile_id = test.var('op1')::uuid), 0) = 0);

-- ── Reporte de lavadores, y las órdenes que lo respaldan ──
select test.check('lavadores: un lavado y su media hora de trabajo, en la primera quincena',
  (select (l ->> 'lavados')::int = 1 and (l ->> 'segundos_promedio')::bigint = 1800
     from jsonb_array_elements(public.washer_report('2097-03-01', '2097-03-15') -> 'lavadores') l
    where l ->> 'profile_id' = test.var('op1')));
select test.check('lavadores: la revisión de calidad de esa noche también es del 15',
  (select (l ->> 'revisiones')::int = 1
     from jsonb_array_elements(public.washer_report('2097-03-15', '2097-03-15') -> 'lavadores') l
    where l ->> 'profile_id' = test.var('op1')));
select test.check('lavadores: en la segunda quincena no hay lavados suyos',
  coalesce((select (l ->> 'lavados')::int
     from jsonb_array_elements(public.washer_report('2097-03-16', '2097-03-31') -> 'lavadores') l
    where l ->> 'profile_id' = test.var('op1')), 0) = 0);
select test.check('órdenes del lavador: la del 15 aparece el 15',
  (public.washer_report_orders('2097-03-15', '2097-03-15', test.var('op1')::uuid) ->> 'total')::int = 1);
select test.check('órdenes del lavador: y el 16 no hay ninguna',
  (public.washer_report_orders('2097-03-16', '2097-03-16', test.var('op1')::uuid) ->> 'total')::int = 0);

-- ── Calidad ──
select test.check('retrabajo: la revisión de las 9:10 p. m. se cuenta el 15',
  (select (x ->> 'reviews')::int = 1
     from jsonb_array_elements(public.qc_rework_index('2097-03-15', '2097-03-15')) x
    where x ->> 'profile_id' = test.var('op1')));
select test.check('retrabajo: el 16 no hay revisiones',
  jsonb_array_length(public.qc_rework_index('2097-03-16', '2097-03-16')) = 0);

-- ── Origen de clientes ──
select test.check('origen: el cliente dado de alta esa noche es nuevo del 15, y su factura también',
  (select sum((v ->> 'nuevos')::int) = 1 and sum((v ->> 'facturas')::int) = 1
     from jsonb_each(public.customer_origin_summary('2097-03-15', '2097-03-15') -> 'por_origen') e(k, v)));
select test.check('origen: el 16 no hay clientes nuevos ni facturas',
  (select sum((v ->> 'nuevos')::int) = 0 and sum((v ->> 'facturas')::int) = 0
     from jsonb_each(public.customer_origin_summary('2097-03-16', '2097-03-16') -> 'por_origen') e(k, v)));

-- ── Informe gerencial ──
select test.check('gerencial: la venta de las 9 p. m. es del 15',
  (public.management_report('2097-03-15', '2097-03-15') -> 'sales' ->> 'invoice_count')::int = 1
  and (public.management_report('2097-03-15', '2097-03-15') -> 'sales' ->> 'total_cents')::bigint = 118000);
select test.check('gerencial: el 16 no hubo ventas',
  (public.management_report('2097-03-16', '2097-03-16') -> 'sales' ->> 'invoice_count')::int = 0);

-- ── Flotas ──
select test.check('flota: el servicio de esa noche sale en el estado de cuenta del 15',
  (public.fleet_statement(test.var('flota')::uuid, '2097-03-15', '2097-03-15') -> 'totals' ->> 'services')::int = 1);
select test.check('flota: y no en el del 16',
  (public.fleet_statement(test.var('flota')::uuid, '2097-03-16', '2097-03-16') -> 'totals' ->> 'services')::int = 0);
select test.expect_error('flota: facturar el 16 no encuentra nada que cobrar',
  format($q$select public.invoice_fleet_period(%L::uuid, '2097-03-16', '2097-03-16', 'dn-flota-16')$q$,
         test.var('flota')));

-- ── Nómina: lo que decide en qué quincena cobra ──
select test.set_var('dn_q1',
  (public.open_payroll_period('2097-03-01', '2097-03-15', null, 'Primera quincena · día del negocio')).id::text);
select test.check('nómina: las tres horas de la noche del 15 y su comisión se pagan en la primera quincena',
  (select worked_minutes = 180 and commissions_cents = 15000 from public.payroll_items
    where period_id = test.var('dn_q1')::uuid and profile_id = test.var('op1')::uuid),
  (select format('%s min · %s de comisión', worked_minutes, commissions_cents) from public.payroll_items
    where period_id = test.var('dn_q1')::uuid and profile_id = test.var('op1')::uuid));

select test.set_var('dn_q2',
  (public.open_payroll_period('2097-03-16', '2097-03-31', null, 'Segunda quincena · día del negocio')).id::text);
select test.check('nómina: la segunda quincena solo lleva la hora de la mañana del 16 (60, no 240)',
  (select worked_minutes = 60 and commissions_cents = 1000 from public.payroll_items
    where period_id = test.var('dn_q2')::uuid and profile_id = test.var('op1')::uuid),
  (select format('%s min · %s de comisión', worked_minutes, commissions_cents) from public.payroll_items
    where period_id = test.var('dn_q2')::uuid and profile_id = test.var('op1')::uuid));


-- ═════════════════════════════════════════════════════════════════════════════
-- 2 · «Hoy» es el día del negocio, no el del servidor
-- ═════════════════════════════════════════════════════════════════════════════
-- Se elige una zona para la sesión donde HOY es otro día que en Santo Domingo:
-- Kiritimati (UTC+14) va un día por delante desde las 6 a. m. dominicanas; antes
-- de esa hora, Pago Pago (UTC−11) va un día por detrás. Así `current_date`
-- miente a cualquier hora que corra la prueba.
set role postgres;
select set_config('TimeZone',
  case when extract(hour from now() at time zone 'America/Santo_Domingo') >= 6
       then 'Pacific/Kiritimati' else 'Pacific/Pago_Pago' end, false);
select test.set_var('dn_hoy', ((now() at time zone 'America/Santo_Domingo')::date)::text);

select test.check('montaje: para esta sesión hoy es otro día que en el negocio',
  current_date <> test.var('dn_hoy')::date,
  format('sesión %s · negocio %s', current_date, test.var('dn_hoy')));

select test.check('hoy_del_negocio: el día de Santo Domingo, diga lo que diga la sesión',
  app.hoy_del_negocio(test.var('c_a')::uuid) = test.var('dn_hoy')::date);

-- La zona es la de CADA empresa, no una fija.
update public.companies set timezone = 'Asia/Tokyo' where id = test.var('c_b')::uuid;
select test.check('hoy_del_negocio: una empresa en Tokio tiene su propio hoy',
  app.zona_del_negocio(test.var('c_b')::uuid) = 'Asia/Tokyo'
  and app.hoy_del_negocio(test.var('c_b')::uuid) = (now() at time zone 'Asia/Tokyo')::date);
update public.companies set timezone = 'America/Santo_Domingo' where id = test.var('c_b')::uuid;

select test.check('zona_del_negocio: una empresa que no existe cae en Santo Domingo, nunca en nulo',
  app.zona_del_negocio('00000000-0000-0000-0000-000000000000'::uuid) = 'America/Santo_Domingo');

-- Datos de «hoy»: dos secuencias de NCF (una vence hoy, otra venció ayer), dos
-- compras a crédito (una vence hoy, otra venció ayer) y una cita para dentro de
-- tres horas.
do $$
declare
  c     uuid := test.var('c_a')::uuid;
  b     uuid := test.var('b_a')::uuid;
  hoy   date := test.var('dn_hoy')::date;
  v_sup uuid;
  v_cita uuid;
begin
  update public.ncf_sequences set is_active = false
   where company_id = c and ncf_type in ('B14', 'B15');
  insert into public.ncf_sequences (company_id, ncf_type, range_start, range_end, next_value, authorized_until)
  values (c, 'B14', 1, 100, 1, hoy),
         (c, 'B15', 1, 100, 1, hoy - 1);

  insert into public.suppliers (company_id, name) values (c, 'Proveedor Día Del Negocio')
  returning id into v_sup;
  insert into public.purchases (company_id, branch_id, supplier_id, invoice_ref, purchase_date,
    is_credit, due_date, subtotal_cents, tax_cents, total_cents, paid_cents)
  values (c, b, v_sup, 'DN-C-HOY',  '2097-05-10', true, hoy,     5000, 0, 5000, 0),
         (c, b, v_sup, 'DN-C-AYER', '2097-06-10', true, hoy - 1, 7000, 0, 7000, 0);

  insert into public.appointments (company_id, branch_id, customer_name, vehicle_plate,
    service_name, scheduled_at, status)
  values (c, b, 'Cita Del Día', 'DN0002', 'Lavado Alfa', now() + interval '3 hours', 'confirmada')
  returning id into v_cita;
  perform test.set_var('dn_cita', v_cita::text);
  perform test.set_var('dn_cita_hora',
    to_char((now() + interval '3 hours') at time zone 'America/Santo_Domingo', 'DD/MM a las HH24:MI'));
end $$;

-- Una comisión sin fecha: la pone la columna.
insert into public.commissions (company_id, branch_id, profile_id, work_order_id, service_name, base_cents, commission_bps, amount_cents)
select company_id, branch_id, test.var('op1')::uuid, id, 'DN sin fecha', 10000, 1000, 1000
  from public.work_orders where order_number = 'DN-ORD-1';
select test.check('comisión: sin fecha, se gana en el día del negocio — es la que decide la quincena',
  (select earned_on = test.var('dn_hoy')::date from public.commissions where service_name = 'DN sin fecha'),
  (select earned_on::text from public.commissions where service_name = 'DN sin fecha'));

select test.check('NCF: se asigna de una secuencia autorizada hasta hoy',
  app.allocate_ncf(test.var('c_a')::uuid, 'B14') like 'B14%');
select test.expect_error('NCF: una secuencia que venció ayer ya no se usa',
  format($q$select app.allocate_ncf(%L::uuid, 'B15')$q$, test.var('c_a')));

select test.check('cuenta por cobrar: se emite hoy y vence contando desde hoy',
  (select r.issued_on = test.var('dn_hoy')::date
      and r.due_on = test.var('dn_hoy')::date + (select credit_terms_days from public.customers where id = i.customer_id)
     from public.invoices i, lateral app.open_receivable(i, 1000, i.customer_id) r
    where i.invoice_number = 'DN-INV-1'));

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

select test.check('hoy_del_negocio: sin argumento responde por la empresa de quien llama',
  app.hoy_del_negocio() = test.var('dn_hoy')::date);

-- ── Estado fiscal ──
select test.check('fiscal: la secuencia que vence hoy sigue contando, la de ayer no',
  (public.fiscal_status() -> 'types') ? 'B14' and not (public.fiscal_status() -> 'types') ? 'B15',
  public.fiscal_status() ->> 'types');

-- ── Promociones ──
do $$
declare hoy date := test.var('dn_hoy')::date;
begin
  -- Empieza y termina hoy: vale todo el día de hoy, ni antes ni después.
  perform public.upsert_promotion('DNHOY', 'Solo por hoy', 'porcentaje', 'total', null, 1000,
    null, null, null, hoy, hoy);
  -- Solo el día de la semana que es hoy en el negocio.
  perform public.upsert_promotion('DNDIA', 'El día de hoy', 'porcentaje', 'total', null, 1000,
    null, null, null, null, null, array[extract(dow from hoy)::smallint]);
end $$;
select test.check('promoción: en su último día sigue valiendo',
  (public.validate_promotion('DNHOY', 100000,
     jsonb_build_array(jsonb_build_object('amount_cents', 100000))) ->> 'valid')::boolean,
  public.validate_promotion('DNHOY', 100000,
     jsonb_build_array(jsonb_build_object('amount_cents', 100000))) ->> 'reason');
select test.check('promoción: el día de la semana es el del negocio',
  (public.validate_promotion('DNDIA', 100000,
     jsonb_build_array(jsonb_build_object('amount_cents', 100000))) ->> 'valid')::boolean,
  public.validate_promotion('DNDIA', 100000,
     jsonb_build_array(jsonb_build_object('amount_cents', 100000))) ->> 'reason');
select test.check('promoción: sin fecha de inicio, empieza hoy',
  (select starts_on = test.var('dn_hoy')::date from public.promotions where code = 'DNDIA'));

-- ── Gastos ──
select test.check('gasto: sin fecha, es de hoy',
  (public.create_expense(test.var('b_a')::uuid, 'dn-gasto-1', 'Gasto nocturno', 5000,
     'varios', 'transferencia')).expense_date = test.var('dn_hoy')::date);

-- ── Cuentas por cobrar ──
select test.check('antigüedad de saldos: sin fecha, se mide contra hoy',
  (public.receivables_aging() ->> 'as_of')::date = test.var('dn_hoy')::date);

-- ── Compras ──
select test.check('compras: lo que vence hoy todavía no está vencido',
  (public.purchases_summary('2097-05-01', '2097-05-31') ->> 'vencido_cents')::bigint = 0);
select test.check('compras: lo que venció ayer sí',
  (public.purchases_summary('2097-06-01', '2097-06-30') ->> 'vencido_cents')::bigint = 7000);
select test.check('proveedor: su ficha da por vencida solo la de ayer',
  (select (public.supplier_detail(id) ->> 'vencido_cents')::bigint = 7000
      and (select count(*) from jsonb_array_elements(public.supplier_detail(id) -> 'compras') x
            where (x ->> 'vencida')::boolean) = 1
     from public.suppliers where name = 'Proveedor Día Del Negocio'));

-- ── Avisos: la hora que se le escribe al cliente ──
select test.set_var('dn_barrido', public.refresh_alerts()::text);
select test.check('aviso de cita: la hora es la del negocio, no la del servidor',
  (select body like '%' || test.var('dn_cita_hora') || '%' from public.notifications
    where appointment_id = test.var('dn_cita')::uuid),
  (select body || '  · esperado: ' || test.var('dn_cita_hora') from public.notifications
    where appointment_id = test.var('dn_cita')::uuid));

set role postgres;
reset timezone;
reset role;
