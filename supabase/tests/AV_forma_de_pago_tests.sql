-- =============================================================================
-- La forma de pago de cada factura (migración 20261229140000).
-- Continúa sobre las vars de 10/20/97 y AU: c_a, b_a, u_owner_a, u_cashier_a,
-- u_owner_b, serv, flota.
--
-- Lo que fija: «Cobros por método» suma lo mismo que las ventas, con y sin
-- anulaciones, con y sin caja abierta, con lo fiado incluido.
--
-- Antes la forma de pago solo quedaba en los movimientos de caja. Una venta con
-- tarjeta o transferencia cobrada sin caja abierta no aparecía en ningún
-- método, y lo cobrado por una factura anulada seguía contando.
--
-- Las facturas se emiten de verdad, con `create_invoice`, y luego se llevan al
-- 10 de febrero de 2096 para que el reporte de ese día sea solo de esta prueba.
-- =============================================================================

set role postgres;

do $$
declare
  c uuid := test.var('c_a')::uuid;
  b uuid := test.var('b_a')::uuid;
  v_sess uuid;
  v_cli  uuid;
begin
  select id into v_sess from public.cash_sessions where branch_id = b and status = 'open';
  if v_sess is null then
    insert into public.cash_sessions (company_id, branch_id, cashier_id, initial_amount_cents)
    values (c, b, test.var('u_cashier_a')::uuid, 900000)
    returning id into v_sess;
  end if;
  perform test.set_var('fp_sess', v_sess::text);

  insert into public.customers (company_id, branch_id, name, phone)
  values (c, b, 'Cliente Que Fía', '809-555-2096')
  returning id into v_cli;
  perform test.set_var('fp_cli', v_cli::text);
end $$;

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;
do $$ begin
  perform public.set_customer_credit(test.var('fp_cli')::uuid, true, 5000000, 30);
end $$;

set role postgres;
select set_config('request.jwt.claim.sub', test.var('u_cashier_a'), false);
set role authenticated;

do $$
declare
  b    uuid := test.var('b_a')::uuid;
  caja uuid := test.var('fp_sess')::uuid;
  linea jsonb := jsonb_build_array(jsonb_build_object('item_type', 'service',
    'service_id', test.var('serv'), 'name', 'Lavado', 'quantity', 1,
    'discount_cents', 0, 'is_membego_covered', false));
  t    bigint;
  v    public.invoices;
begin
  -- 2 · Efectivo con cambio, con caja. Luego se anula. Va la primera porque
  -- solo el efectivo admite pagar de más: así el total de un lavado sale de
  -- una factura real y no de una cuenta hecha aquí.
  v := public.create_invoice(b, 'fp-2', linea,
    jsonb_build_array(jsonb_build_object('method', 'efectivo', 'amount_cents', 5000000)),
    'sedan', null, null, 'FP Efectivo Que Se Anula', null, 'FP0002', null, caja);
  t := v.total_cents;
  perform test.set_var('fp_total', t::text);
  perform test.set_var('fp_2', v.id::text);

  -- 1 · Tarjeta, con caja abierta.
  v := public.create_invoice(b, 'fp-1', linea,
    jsonb_build_array(jsonb_build_object('method', 'tarjeta', 'amount_cents', t)),
    'sedan', null, null, 'FP Tarjeta Con Caja', null, 'FP0001', null, caja);
  perform test.set_var('fp_1', v.id::text);

  -- 3 · Mixta: efectivo (con 2,000 de cambio) y 20,000 de tarjeta.
  v := public.create_invoice(b, 'fp-3', linea,
    jsonb_build_array(
      jsonb_build_object('method', 'efectivo', 'amount_cents', t - 20000 + 2000),
      jsonb_build_object('method', 'tarjeta',  'amount_cents', 20000)),
    'sedan', null, null, 'FP Mixta', null, 'FP0003', null, caja);
  perform test.set_var('fp_3', v.id::text);

  -- 4 · Transferencia SIN caja abierta: la que antes no dejaba rastro.
  v := public.create_invoice(b, 'fp-4', linea,
    jsonb_build_array(jsonb_build_object('method', 'transferencia', 'amount_cents', t,
      'reference', 'TRF-9911')),
    'sedan', null, null, 'FP Transferencia Sin Caja', null, 'FP0004', null, null);
  perform test.set_var('fp_4', v.id::text);

  -- 5 · Fiada entera.
  v := public.create_invoice(b, 'fp-5', linea,
    jsonb_build_array(jsonb_build_object('method', 'credito', 'amount_cents', t)),
    'sedan', null, test.var('fp_cli')::uuid, 'Cliente Que Fía', null, 'FP0005', null, caja);
  perform test.set_var('fp_5', v.id::text);
end $$;

set role postgres;
select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

do $$ begin
  perform public.annul_invoice(test.var('fp_2')::uuid, 'Prueba de forma de pago', 'fp-anula-2');
end $$;

-- Al 10 de febrero de 2096, con sus notas de crédito. Y una factura «antigua»
-- el día 11: insertada a mano, sin forma de pago, como las de antes del cambio.
set role postgres;
update public.invoices set created_at = timestamptz '2096-02-10 12:00:00-04'
 where id in (test.var('fp_1')::uuid, test.var('fp_2')::uuid, test.var('fp_3')::uuid,
              test.var('fp_4')::uuid, test.var('fp_5')::uuid)
    or credits_invoice_id = test.var('fp_2')::uuid;
insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
  subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
values (test.var('c_a')::uuid, test.var('b_a')::uuid, 'FP96-VIEJA', 'FP Antigua Sin Registro',
  50000, 0, 9000, 59000, test.var('u_cashier_a')::uuid, '2096-02-11 12:00:00-04');

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que queda escrito al emitir
-- ═════════════════════════════════════════════════════════════════════════════
select test.check('cada factura emitida guarda formas de pago que suman su total',
  (select count(*) = 5 and bool_and(pagado = total_cents)
     from (select i.total_cents,
                  (select coalesce(sum(p.amount_cents), 0) from public.invoice_payments p
                    where p.invoice_id = i.id) as pagado
             from public.invoices i
            where i.client_request_id in ('fp-1', 'fp-2', 'fp-3', 'fp-4', 'fp-5')) x));

select test.check('al efectivo se le resta el cambio: queda el total, no lo entregado',
  (select amount_cents = test.var('fp_total')::bigint from public.invoice_payments
    where invoice_id = test.var('fp_2')::uuid and method = 'efectivo'));

select test.check('un pago mixto guarda un renglón por método, con el cambio fuera del efectivo',
  (select count(*) = 2
      and max(amount_cents) filter (where method = 'tarjeta')  = 20000
      and max(amount_cents) filter (where method = 'efectivo') = test.var('fp_total')::bigint - 20000
     from public.invoice_payments where invoice_id = test.var('fp_3')::uuid));

select test.check('la venta cobrada SIN caja guarda su forma de pago y su referencia',
  (select method = 'transferencia' and amount_cents = test.var('fp_total')::bigint and reference = 'TRF-9911'
     from public.invoice_payments where invoice_id = test.var('fp_4')::uuid)
  and (select count(*) = 0 from public.cash_movements where invoice_id = test.var('fp_4')::uuid));

select test.check('lo fiado queda como forma de pago «crédito», aunque no entre a la caja',
  (select method = 'credito' and amount_cents = test.var('fp_total')::bigint
     from public.invoice_payments where invoice_id = test.var('fp_5')::uuid)
  and (select count(*) = 0 from public.cash_movements
        where invoice_id = test.var('fp_5')::uuid and type = 'inflow'));

select test.check('la empresa del pago se hereda de la factura',
  (select bool_and(p.company_id = i.company_id) from public.invoice_payments p
     join public.invoices i on i.id = p.invoice_id
    where i.client_request_id like 'fp-%'));

-- ═════════════════════════════════════════════════════════════════════════════
-- Reportes › Ventas
-- ═════════════════════════════════════════════════════════════════════════════
select test.set_var('fp_rep', public.sales_report('2096-02-10', '2096-02-10', '{}'::jsonb)::text);

select test.check('montaje: el día tiene 4 ventas vigentes y 1 anulada',
  (test.var('fp_rep')::jsonb -> 'kpis' ->> 'facturas')::int = 4
  and (test.var('fp_rep')::jsonb -> 'kpis' ->> 'anuladas')::int = 1
  and (test.var('fp_rep')::jsonb -> 'kpis' ->> 'ventas_cents')::bigint = 4 * test.var('fp_total')::bigint);

select test.check('ventas: los cobros por método, con lo fiado, suman exactamente las ventas',
  (select sum((m ->> 'amount_cents')::bigint) from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m)
  = (test.var('fp_rep')::jsonb -> 'kpis' ->> 'ventas_cents')::bigint,
  test.var('fp_rep')::jsonb ->> 'por_metodo');

select test.check('ventas: el efectivo NO incluye lo cobrado por la factura anulada',
  (select (m ->> 'amount_cents')::bigint from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m
    where m ->> 'method' = 'efectivo') = test.var('fp_total')::bigint - 20000);

select test.check('ventas: la tarjeta es la venta con tarjeta más la parte de la mixta',
  (select (m ->> 'amount_cents')::bigint from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m
    where m ->> 'method' = 'tarjeta') = test.var('fp_total')::bigint + 20000);

select test.check('ventas: la transferencia cobrada sin caja aparece',
  (select (m ->> 'amount_cents')::bigint from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m
    where m ->> 'method' = 'transferencia') = test.var('fp_total')::bigint);

select test.check('ventas: lo fiado aparece como crédito',
  (select (m ->> 'amount_cents')::bigint from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m
    where m ->> 'method' = 'credito') = test.var('fp_total')::bigint);

select test.check('ventas: con todo registrado no hay renglón «sin registrar»',
  not exists (select 1 from jsonb_array_elements(test.var('fp_rep')::jsonb -> 'por_metodo') m
               where m ->> 'method' = 'sin_registrar'));

-- ── El filtro «Método» usa la misma fuente ──
select test.check('filtro: por transferencia encuentra la venta cobrada sin caja',
  (public.sales_report('2096-02-10', '2096-02-10', '{"payment_method":"transferencia"}'::jsonb)
     -> 'kpis' ->> 'ventas_cents')::bigint = test.var('fp_total')::bigint);
select test.check('filtro: el listado por transferencia trae esa factura y solo esa',
  (select (r ->> 'total')::int = 1 and r -> 'rows' -> 0 ->> 'customer_name' = 'FP Transferencia Sin Caja'
     from (select public.sales_report_invoices('2096-02-10', '2096-02-10',
             '{"payment_method":"transferencia"}'::jsonb, 0, 50) r) x));
select test.check('filtro: por crédito encuentra la fiada',
  (public.sales_report('2096-02-10', '2096-02-10', '{"payment_method":"credito"}'::jsonb)
     -> 'kpis' ->> 'facturas')::int = 1);
select test.check('filtro: por tarjeta salen las dos que llevan tarjeta, y el detalle no falla',
  (public.sales_report('2096-02-10', '2096-02-10', '{"payment_method":"tarjeta"}'::jsonb)
     -> 'kpis' ->> 'facturas')::int = 2
  and public.sales_report_lines('2096-02-10', '2096-02-10', '{"payment_method":"tarjeta"}'::jsonb) is not null);
select test.check('filtro: un método que no existe no rompe, devuelve cero',
  (public.sales_report('2096-02-10', '2096-02-10', '{"payment_method":"cheque"}'::jsonb)
     -> 'kpis' ->> 'facturas')::int = 0);

-- ═════════════════════════════════════════════════════════════════════════════
-- Tarjetas de Facturas
-- ═════════════════════════════════════════════════════════════════════════════
select test.set_var('fp_res',
  public.invoices_summary(test.var('b_a')::uuid, '2096-02-10', '2096-02-10', null)::text);
select test.check('facturas: los cobros por método suman la tarjeta «Facturado»',
  (select sum((m ->> 'amount_cents')::bigint) from jsonb_array_elements(test.var('fp_res')::jsonb -> 'por_metodo') m)
  = (test.var('fp_res')::jsonb ->> 'facturado_cents')::bigint,
  test.var('fp_res')::jsonb ->> 'por_metodo');
select test.check('facturas: y tampoco cuentan lo de la anulada ni lo de su nota de crédito',
  (select (m ->> 'amount_cents')::bigint from jsonb_array_elements(test.var('fp_res')::jsonb -> 'por_metodo') m
    where m ->> 'method' = 'efectivo') = test.var('fp_total')::bigint - 20000);

-- ═════════════════════════════════════════════════════════════════════════════
-- Un abono a lo fiado es dinero de hoy, no otra forma de pago de la venta
-- ═════════════════════════════════════════════════════════════════════════════
do $$ begin
  perform public.collect_receivable(
    (select id from public.receivables where invoice_id = test.var('fp_5')::uuid),
    18000, 'efectivo', 'AB-FP-5', test.var('fp_sess')::uuid);
end $$;
select test.check('abono: tras cobrar parte de lo fiado, los cobros por método no cambian',
  (public.sales_report('2096-02-10', '2096-02-10', '{}'::jsonb) -> 'por_metodo')
  = (test.var('fp_rep')::jsonb -> 'por_metodo'));

-- ═════════════════════════════════════════════════════════════════════════════
-- Las facturas de antes: lo que no se sabe se dice, no se esconde
-- ═════════════════════════════════════════════════════════════════════════════
select test.check('antiguas: una venta sin forma de pago guardada sale como «sin registrar»',
  (public.sales_report('2096-02-11', '2096-02-11', '{}'::jsonb) -> 'por_metodo')
  = '[{"method": "sin_registrar", "amount_cents": 59000}]'::jsonb,
  public.sales_report('2096-02-11', '2096-02-11', '{}'::jsonb) ->> 'por_metodo');
select test.check('antiguas: y aun así la suma sigue siendo igual a las ventas',
  (select sum((m ->> 'amount_cents')::bigint)
     from jsonb_array_elements(public.sales_report('2096-02-10', '2096-02-11', '{}'::jsonb) -> 'por_metodo') m)
  = (public.sales_report('2096-02-10', '2096-02-11', '{}'::jsonb) -> 'kpis' ->> 'ventas_cents')::bigint);
select test.check('antiguas: el filtro «sin registrar» las encuentra',
  (select (r ->> 'total')::int = 1 and r -> 'rows' -> 0 ->> 'customer_name' = 'FP Antigua Sin Registro'
     from (select public.sales_report_invoices('2096-02-10', '2096-02-11',
             '{"payment_method":"sin_registrar"}'::jsonb, 0, 50) r) x));
select test.check('antiguas: en Facturas también cuadra',
  (select sum((m ->> 'amount_cents')::bigint) = 59000
     from jsonb_array_elements(public.invoices_summary(test.var('b_a')::uuid, '2096-02-11', '2096-02-11', null)
            -> 'por_metodo') m));

-- ═════════════════════════════════════════════════════════════════════════════
-- Flotas: una consolidación va entera a crédito
-- ═════════════════════════════════════════════════════════════════════════════
-- La orden de la noche del 15 de marzo de 2097 la dejó sin facturar la prueba
-- del día del negocio.
select test.set_var('fp_flota_inv',
  (public.invoice_fleet_period(test.var('flota')::uuid, '2097-03-15', '2097-03-15', 'fp-flota-15')).id::text);
select test.check('flota: la factura consolidada guarda «crédito» por su total',
  (select count(*) = 1 and max(p.method::text) = 'credito' and max(p.amount_cents) = max(i.total_cents)
     from public.invoice_payments p join public.invoices i on i.id = p.invoice_id
    where i.id = test.var('fp_flota_inv')::uuid));

-- ═════════════════════════════════════════════════════════════════════════════
-- Quién puede ver y tocar
-- ═════════════════════════════════════════════════════════════════════════════
select test.expect_error('nadie corrige una forma de pago ya escrita',
  format($q$update public.invoice_payments set amount_cents = 1 where invoice_id = %L$q$, test.var('fp_1')));
select test.expect_error('ni la borra',
  format($q$delete from public.invoice_payments where invoice_id = %L$q$, test.var('fp_1')));
-- Una factura de la otra empresa, creada desde fuera, para intentar colgarle un
-- pago desde esta.
set role postgres;
do $$
declare v uuid;
begin
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  select test.var('c_b')::uuid, (select id from public.branches where company_id = test.var('c_b')::uuid limit 1),
         'FP96-AJENA', 'FP De Otra Empresa', 10000, 0, 1800, 11800,
         test.var('u_owner_b')::uuid, '2096-02-10 12:00:00-04'
  returning id into v;
  perform test.set_var('fp_ajena', v::text);
end $$;
select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;
select test.expect_error('no se puede escribir un pago en la factura de otra empresa',
  format($q$insert into public.invoice_payments (invoice_id, method, amount_cents)
            values (%L, 'efectivo', 100)$q$, test.var('fp_ajena')));
select test.expect_error('ni diciendo que es de la empresa propia',
  format($q$insert into public.invoice_payments (invoice_id, company_id, method, amount_cents)
            values (%L, %L, 'efectivo', 100)$q$, test.var('fp_ajena'), test.var('c_a')));

set role postgres;
select set_config('request.jwt.claim.sub', test.var('u_owner_b'), false);
set role authenticated;
select test.check('otra empresa no ve estas formas de pago',
  (select count(*) = 0 from public.invoice_payments
    where invoice_id in (test.var('fp_1')::uuid, test.var('fp_4')::uuid)));

set role postgres;
reset role;
