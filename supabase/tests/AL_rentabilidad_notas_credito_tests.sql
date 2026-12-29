-- =============================================================================
-- Rentabilidad y notas de crédito (migración 20261229120000).
-- Continúa sobre las vars de 10/20/30: c_a, b_a, u_owner_a, u_cashier_a.
--
-- El fallo que fija: anular una factura la saca de las ventas Y emite una nota
-- de crédito; el informe restaba esa nota de unas ventas en las que la factura
-- ya no estaba. Cada anulación se descontaba dos veces.
--
-- `AJ_reportes_gerenciales_tests` tiene una factura anulada, pero insertada a
-- mano y SIN su nota de crédito, así que nunca vio la doble resta. Aquí cada
-- anulada lleva su nota, como las deja `annul_invoice` de verdad, y las notas
-- se insertan con `ncf_type` nulo para que sea el disparador quien las marque
-- B04 — el camino real de un recibo interno.
--
-- Universo propio en 2098, un caso por mes, para que ninguno contamine a otro.
-- =============================================================================

set role postgres;
do $$
declare
  c  uuid := test.var('c_a')::uuid;
  b  uuid := test.var('b_a')::uuid;
  u  uuid := test.var('u_cashier_a')::uuid;
  v_orig uuid;
begin
  -- ── MARZO · anulación completa el mismo día ─────────────────────────────
  -- Dos ventas vigentes (base 1,000 y 1,250) y una de 1,000 anulada.
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-V1', 'Vigente Uno', 100000, 0, 18000, 118000, u, '2098-03-10 10:00:00-04'),
         (c, b, 'NC98-V2', 'Vigente Dos', 125000, 0, 22500, 147500, u, '2098-03-10 11:00:00-04');

  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, credited_cents, cashier_id, created_at,
    is_annulled, annulled_reason, annulled_at)
  values (c, b, 'NC98-A1', 'Anulada Entera', 100000, 0, 18000, 118000, 118000, u, '2098-03-10 12:00:00-04',
    true, 'prueba: anulación completa', '2098-03-10 13:00:00-04')
  returning id into v_orig;
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name, credits_invoice_id,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-N1', 'Anulada Entera', v_orig, 100000, 0, 18000, 118000, u, '2098-03-10 13:00:00-04');

  -- ── ABRIL · nota PARCIAL: la factura sigue vigente ──────────────────────
  -- Venta de 2 unidades a 1,000 con 200 de descuento; se acredita 1 unidad.
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, credited_cents, cashier_id, created_at)
  values (c, b, 'NC98-P1', 'Acreditada A Medias', 200000, 20000, 32400, 212400, 106200, u, '2098-04-10 10:00:00-04')
  returning id into v_orig;
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name, credits_invoice_id,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-NP1', 'Acreditada A Medias', v_orig, 100000, 10000, 16200, 106200, u, '2098-04-10 16:00:00-04');

  -- ── MAYO → JUNIO · se vende un mes y se anula al siguiente ──────────────
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, credited_cents, cashier_id, created_at,
    is_annulled, annulled_reason, annulled_at)
  values (c, b, 'NC98-M1', 'Anulada Al Mes Siguiente', 50000, 0, 9000, 59000, 59000, u, '2098-05-20 10:00:00-04',
    true, 'prueba: anulada en junio', '2098-06-02 10:00:00-04')
  returning id into v_orig;
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name, credits_invoice_id,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-NM1', 'Anulada Al Mes Siguiente', v_orig, 50000, 0, 9000, 59000, u, '2098-06-02 10:00:00-04');
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-J1', 'Vigente De Junio', 30000, 0, 5400, 35400, u, '2098-06-02 11:00:00-04');

  -- ── JULIO · dos notas parciales que, juntas, anulan la factura ──────────
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, credited_cents, cashier_id, created_at,
    is_annulled, annulled_reason, annulled_at)
  values (c, b, 'NC98-C1', 'Acreditada Hasta El Total', 80000, 0, 14400, 94400, 94400, u, '2098-07-05 10:00:00-04',
    true, 'prueba: acreditada por completo', '2098-07-05 15:00:00-04')
  returning id into v_orig;
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name, credits_invoice_id,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-NC1', 'Acreditada Hasta El Total', v_orig, 40000, 0, 7200, 47200, u, '2098-07-05 12:00:00-04'),
         (c, b, 'NC98-NC2', 'Acreditada Hasta El Total', v_orig, 40000, 0, 7200, 47200, u, '2098-07-05 15:00:00-04');
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-L1', 'Vigente De Julio', 10000, 0, 1800, 11800, u, '2098-07-05 16:00:00-04');

  -- ── AGOSTO · una nota sin factura de origen (un B04 importado) ──────────
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-G1', 'Vigente De Agosto', 60000, 0, 10800, 70800, u, '2098-08-01 10:00:00-04');
  insert into public.invoices (company_id, branch_id, invoice_number, customer_name, ncf_type,
    subtotal_cents, discount_cents, tax_cents, total_cents, cashier_id, created_at)
  values (c, b, 'NC98-NH1', 'Nota Huérfana', 'B04', 10000, 0, 1800, 11800, u, '2098-08-01 12:00:00-04');
end $$;

select test.check('montaje: las notas con factura de origen quedaron marcadas B04 por el disparador',
  (select count(*) from public.invoices
    where invoice_number like 'NC98-N%' and credits_invoice_id is not null and ncf_type = 'B04') = 5);

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

-- ── Anulación completa: la factura no es una venta, y se acabó ──
select test.check('marzo: las ventas son solo las dos facturas vigentes (225000)',
  (public.profit_report('2098-03-10','2098-03-10') ->> 'ventas_cents')::bigint = 225000);
select test.check('marzo: la nota de una factura ANULADA no se resta (0, no 118000)',
  (public.profit_report('2098-03-10','2098-03-10') ->> 'notas_credito_cents')::bigint = 0);
select test.check('marzo: el ingreso neto es 225000 — antes salía 107000, la anulada restada dos veces',
  (public.profit_report('2098-03-10','2098-03-10') ->> 'ingreso_neto_cents')::bigint = 225000);
select test.check('marzo: y el margen de contribución hereda la cifra buena',
  (public.profit_report('2098-03-10','2098-03-10') ->> 'margen_contribucion_cents')::bigint = 225000);

-- ── Nota parcial: se resta, pero su base y no su total con ITBIS ──
select test.check('abril: la nota parcial resta su BASE, 90000 (subtotal 100000 − descuento 10000)',
  (public.profit_report('2098-04-10','2098-04-10') ->> 'notas_credito_cents')::bigint = 90000);
select test.check('abril: ingreso neto = 200000 − 20000 − 90000 = 90000 (antes 73800, restando el ITBIS)',
  (public.profit_report('2098-04-10','2098-04-10') ->> 'ingreso_neto_cents')::bigint = 90000);
select test.check('abril: filtrando por la sucursal de la nota da lo mismo',
  (public.profit_report('2098-04-10','2098-04-10', test.var('b_a')::uuid) ->> 'ingreso_neto_cents')::bigint = 90000);

-- ── Vendida un mes, anulada al siguiente ──
select test.check('mayo: la factura anulada después ya no cuenta como venta de mayo',
  (public.profit_report('2098-05-01','2098-05-31') ->> 'ingreso_neto_cents')::bigint = 0);
select test.check('junio: su nota no se le carga a junio (0, no 59000)',
  (public.profit_report('2098-06-01','2098-06-30') ->> 'notas_credito_cents')::bigint = 0);
select test.check('junio: el ingreso neto es la venta de junio, 30000 — antes salía NEGATIVO (−29000)',
  (public.profit_report('2098-06-01','2098-06-30') ->> 'ingreso_neto_cents')::bigint = 30000);

-- ── Notas parciales que alcanzan el total: la factura quedó anulada ──
select test.check('julio: dos notas que juntas anulan la factura no restan nada',
  (public.profit_report('2098-07-05','2098-07-05') ->> 'notas_credito_cents')::bigint = 0);
select test.check('julio: el ingreso neto es solo la venta vigente, 10000',
  (public.profit_report('2098-07-05','2098-07-05') ->> 'ingreso_neto_cents')::bigint = 10000);

-- ── Nota sin factura de origen: se sigue restando, por su base ──
select test.check('agosto: un B04 sin factura de origen se resta por su base (10000)',
  (public.profit_report('2098-08-01','2098-08-01') ->> 'notas_credito_cents')::bigint = 10000);
select test.check('agosto: ingreso neto = 60000 − 10000 = 50000',
  (public.profit_report('2098-08-01','2098-08-01') ->> 'ingreso_neto_cents')::bigint = 50000);

-- ── El año entero: la suma de los meses, sin restas de más ──
-- 225000 (mar) + 90000 (abr) + 0 (may) + 30000 (jun) + 10000 (jul) + 50000 (ago)
select test.check('2098 completo: el ingreso neto es la suma de sus meses (405000)',
  (public.profit_report('2098-01-01','2098-12-31') ->> 'ingreso_neto_cents')::bigint = 405000);

reset role;
