-- =============================================================================
-- La forma de pago de cada factura.
--
-- EL SÍNTOMA
--   En Reportes › Ventas y en las tarjetas de Facturas, «Cobros por método» no
--   sumaba lo mismo que las ventas. Con RD$ 2,655 de ventas vigentes salía
--   efectivo 1,360 + tarjeta 1,000 = 2,360; lo cierto era efectivo 180 +
--   tarjeta 2,475.
--
-- LAS DOS CAUSAS
--   1. La forma de pago de una factura solo quedaba escrita en los movimientos
--      de caja, y esos solo se anotan si hay una caja abierta. Tarjeta y
--      transferencia se pueden cobrar sin caja: esas ventas no aparecían en
--      ningún método, y el filtro «Método» tampoco las encontraba.
--   2. Lo cobrado por una factura que luego se anuló seguía contando.
--
-- EL ARREGLO
--   Una tabla, `invoice_payments`, con cómo se pagó cada factura: una fila por
--   método, lo fiado incluido, haya caja o no. «Cobros por método» y el filtro
--   leen de ahí, y solo de facturas vigentes. Por construcción:
--
--       suma de cobros por método (con lo fiado) = ventas del periodo
--
-- LO QUE SIGNIFICA AHORA «COBROS POR MÉTODO»
--   Cómo se pagaron las ventas del periodo. No es el dinero que entró en caja
--   esos días: un abono a una factura fiada el mes pasado es dinero de hoy pero
--   venta de entonces, y se ve en Caja, no aquí.
--
-- LAS FACTURAS YA EMITIDAS
--   Se rellenan con lo que se sabe: lo que entró por caja al emitirlas, lo que
--   se fió y, si salieron de una orden, el método que anotó la orden. De una
--   venta de mostrador antigua cobrada sin caja abierta no quedó escrito cómo se
--   pagó; sale en un renglón aparte, «sin forma de pago registrada», para
--   que la suma siga cuadrando en vez de esconder la diferencia.
--
-- LO QUE NO TOCA
--   Los movimientos de caja ni el arqueo. El informe gerencial antiguo
--   (`management_report`), que sí habla de dinero entrado en caja.
-- =============================================================================


-- ─────────────────────────────────────────────────────────────────────────────
-- 1 · La tabla
-- ─────────────────────────────────────────────────────────────────────────────
create table public.invoice_payments (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null,
  invoice_id   uuid not null,
  method       app.payment_method not null,
  -- Lo que de verdad se quedó el negocio por ese método: al efectivo ya se le
  -- restó el cambio.
  amount_cents bigint not null check (amount_cents > 0),
  reference    text,
  created_at   timestamptz not null default now(),
  constraint invoice_payments_invoice_same_company
    foreign key (invoice_id, company_id)
    references public.invoices (id, company_id) on delete cascade,
  constraint invoice_payments_un_renglon_por_metodo unique (invoice_id, method)
);

create index invoice_payments_company_idx on public.invoice_payments (company_id);

comment on table public.invoice_payments is
  'Cómo se pagó cada factura: una fila por método, lo fiado incluido. Se escribe al emitir, haya caja abierta o no.';

-- La empresa se hereda de la factura, igual que en sus líneas: nadie la elige.
create trigger invoice_payments_inherit_company
  before insert or update of invoice_id on public.invoice_payments
  for each row execute function app.inherit_company_from_invoice();

alter table public.invoice_payments enable row level security;
alter table public.invoice_payments force row level security;

create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using (app.belongs_to_tenant(company_id));

create policy invoice_payments_insert on public.invoice_payments
  for insert to authenticated
  with check (app.belongs_to_tenant(company_id));

-- Solo se lee y se inserta: cómo se pagó una factura no se corrige, se anula la
-- factura. Los permisos por defecto del esquema dan UPDATE; aquí se quita.
grant select, insert on public.invoice_payments to authenticated;
revoke update, delete, truncate on public.invoice_payments from authenticated;
revoke all on public.invoice_payments from anon;


-- ─────────────────────────────────────────────────────────────────────────────
-- 2 · Las facturas ya emitidas
-- ─────────────────────────────────────────────────────────────────────────────
-- Lo que entró por caja AL EMITIR la factura. Los abonos posteriores a una
-- venta fiada también llevan la factura, pero su motivo es otro («Cobro a
-- crédito»): no son la forma de pago de la venta, son el cobro de la deuda.
insert into public.invoice_payments (invoice_id, company_id, method, amount_cents, created_at)
select m.invoice_id, i.company_id, m.method, sum(m.amount_cents), min(m.created_at)
  from public.cash_movements m
  join public.invoices i on i.id = m.invoice_id
 where m.type = 'inflow'
   and m.method is not null
   and m.method <> 'credito'
   and m.reason like 'Factura %'
   and i.credits_invoice_id is null
 group by m.invoice_id, i.company_id, m.method
having sum(m.amount_cents) > 0;

-- Lo que se fió.
insert into public.invoice_payments (invoice_id, company_id, method, amount_cents, created_at)
select r.invoice_id, i.company_id, 'credito', sum(r.total_cents), min(r.created_at)
  from public.receivables r
  join public.invoices i on i.id = r.invoice_id
 where r.invoice_id is not null
   and i.credits_invoice_id is null
 group by r.invoice_id, i.company_id
having sum(r.total_cents) > 0
on conflict (invoice_id, method) do nothing;

-- En las primeras versiones lo fiado se anotaba como un movimiento de caja con
-- método «crédito», sin cuenta por cobrar. Donde no hubo cuenta, vale ese.
insert into public.invoice_payments (invoice_id, company_id, method, amount_cents, created_at)
select m.invoice_id, i.company_id, 'credito', sum(m.amount_cents), min(m.created_at)
  from public.cash_movements m
  join public.invoices i on i.id = m.invoice_id
 where m.type = 'inflow'
   and m.method = 'credito'
   and m.reason like 'Factura %'
   and i.credits_invoice_id is null
 group by m.invoice_id, i.company_id
having sum(m.amount_cents) > 0
on conflict (invoice_id, method) do nothing;

-- Lo que se cobró sin caja abierta no dejó movimiento, pero si la factura salió
-- de una orden, la orden sí anotó con qué se pagó. Solo sirve cuando fue un
-- único método: de un pago «mixto» no se sabe cuánto fue de cada uno. (Las
-- versiones más antiguas anotaban en la orden solo el primer método aunque
-- hubiera dos; sin caja abierta eso solo pudo pasar con tarjeta más
-- transferencia, y ahí esta línea atribuye todo al primero.)
insert into public.invoice_payments (invoice_id, company_id, method, amount_cents, created_at)
select i.id, i.company_id, o.payment_method, i.total_cents, i.created_at
  from public.invoices i
  join public.work_orders o on o.id = i.work_order_id
 where i.credits_invoice_id is null
   and i.total_cents > 0
   and o.payment_method is not null
   and o.payment_method <> 'mixto'
   and not exists (select 1 from public.invoice_payments p where p.invoice_id = i.id);


-- ─────────────────────────────────────────────────────────────────────────────
-- 3 · Al emitir una factura se guarda cómo se pagó
-- ─────────────────────────────────────────────────────────────────────────────
-- Las dos funciones se copian tal como estaban; solo se añade el bloque que
-- escribe en `invoice_payments`.

create or replace function public.create_invoice(
  p_branch_id         uuid,
  p_client_request_id text,
  p_items             jsonb,
  p_payments          jsonb,
  p_vehicle_category  app.vehicle_category default 'sedan',
  p_work_order_id     uuid    default null,
  p_customer_id       uuid    default null,
  p_customer_name     text    default 'Consumidor Final',
  p_customer_tax_id   text    default null,
  p_vehicle_plate     text    default null,
  p_ncf_type          app.ncf_type default null,
  p_cash_session_id   uuid    default null,
  p_promotion_code    text    default null
)
returns public.invoices
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company      uuid;
  v_existing     public.invoices;
  v_invoice      public.invoices;
  v_item         record;
  v_payment      record;
  v_price        bigint;
  v_subtotal     bigint := 0;
  v_discount     bigint := 0;
  v_membego      bigint := 0;
  v_taxable      bigint;
  v_rate_bps     integer;
  v_incluido     boolean;
  v_tax          bigint;
  v_total        bigint;
  v_paid         bigint := 0;
  v_cash_paid    bigint := 0;
  v_credit_paid  bigint := 0;
  v_methods      integer := 0;
  v_change       bigint;
  v_ncf          text := null;
  v_session      public.cash_sessions;
  v_credit       record;
  v_receivable   public.receivables;
  v_pay_status   app.payment_status;
  v_pay_method   app.payment_method;
  v_fleet        uuid;
  v_promo_disc   bigint := 0;
  v_promo_lines  jsonb  := '[]'::jsonb;
  v_max_bps      integer;
  v_rows         integer;
begin
  if p_client_request_id is null or length(trim(p_client_request_id)) = 0 then
    raise exception 'Falta la clave de idempotencia (p_client_request_id)'
      using errcode = 'invalid_parameter_value';
  end if;

  v_company := app.current_company_id();
  if v_company is null then
    raise exception 'El usuario no tiene empresa asignada' using errcode = 'insufficient_privilege';
  end if;

  -- ---------------------------------------------------------- Idempotencia
  -- Un segundo clic sobre "Cobrar" devuelve la MISMA factura en lugar de emitir
  -- otra, duplicar el descuento de stock y volver a sumar el ingreso a la caja.
  select * into v_existing
  from public.invoices
  where company_id = v_company and client_request_id = p_client_request_id;

  if v_existing.id is not null then
    return v_existing;
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'La factura no tiene líneas' using errcode = 'invalid_parameter_value';
  end if;

  -- Tarifa de contrato: se resuelve por la placa, igual que en la orden.
  v_fleet := app.fleet_for_plate(v_company, p_vehicle_plate);

  -- ------------------------------------------------------------- Totales
  -- Calculados en el servidor a partir del catálogo. Lo que envía el cliente
  -- sobre precios se ignora deliberadamente.
  for v_item in
    select * from jsonb_to_recordset(p_items) as x(
      item_type          app.item_type,
      service_id         uuid,
      product_id         uuid,
      name               text,
      quantity           integer,
      discount_cents     bigint,
      is_membego_covered boolean
    )
  loop
    if coalesce(v_item.quantity, 0) <= 0 then
      raise exception 'Cantidad inválida en la línea "%"', v_item.name
        using errcode = 'invalid_parameter_value';
    end if;

    v_price := app.resolve_item_price(
      v_item.item_type, v_item.service_id, v_item.product_id, p_vehicle_category, v_fleet
    );

    if coalesce(v_item.is_membego_covered, false) then
      v_membego := v_membego + v_price * v_item.quantity;
    else
      v_discount := v_discount + coalesce(v_item.discount_cents, 0);
    end if;
    v_subtotal := v_subtotal + v_price * v_item.quantity;

    -- Detalle por línea para la promoción: con esto sabe si su alcance
    -- («este servicio», «las camionetas») toca algo de esta venta.
    v_promo_lines := v_promo_lines || jsonb_build_object(
      'service_id', v_item.service_id,
      'category', p_vehicle_category,
      'amount_cents', v_price * v_item.quantity - coalesce(v_item.discount_cents, 0)
    );
  end loop;

  select tax_rate_bps, max_manual_discount_bps, prices_include_tax
    into v_rate_bps, v_max_bps, v_incluido
  from public.companies where id = v_company;

  -- ------------------------------------------------- Techo del descuento manual
  -- Antes de 0032 el descuento lo ponía el cliente y nadie lo miraba: se podía
  -- dejar una factura en cero. La propiedad y la administración siguen pudiendo
  -- decidir, pero queda en la bitácora.
  if v_discount > 0 and v_subtotal > 0
     and not app.has_role('propietario', 'administrador', 'superadmin') then
    if v_discount * 10000 > v_subtotal::numeric * v_max_bps then
      raise exception
        'El descuento supera el máximo autorizado para su rol (% %% del subtotal).',
        rtrim(trim(to_char(v_max_bps / 100.0, 'FM999999990.99')), '.') using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- ---------------------------------------------------------------- Promoción
  -- El código NO trae importe: el servidor lo recalcula con sus propias reglas.
  -- Lo que enseñó la pantalla es una previsualización, nunca la cifra que vale.
  if p_promotion_code is not null and length(trim(p_promotion_code)) > 0 then
    v_promo_disc := app.promotion_discount(
      (select p from public.promotions p
        where p.company_id = v_company
          and upper(p.code) = upper(trim(p_promotion_code))),
      v_subtotal, p_customer_id, v_promo_lines);
    v_discount := v_discount + v_promo_disc;
  end if;

  -- MISMA fórmula que app.recalc_work_order_totals(). En la aplicación auditada
  -- había tres versiones divergentes y la factura de una orden con beneficio
  -- Membego calculaba un ITBIS distinto al de la propia orden.
  v_taxable := greatest(0, v_subtotal - v_discount - v_membego);
  if v_incluido then
    -- El precio YA incluye el ITBIS: el cliente paga v_taxable y el impuesto va
    -- dentro. Se extrae, no se suma encima (ITBIS incluido, como ZenWash).
    v_total := v_taxable;
    v_tax   := v_taxable - round(v_taxable::numeric * 10000 / (10000 + v_rate_bps))::bigint;
  else
    v_tax   := round(v_taxable::numeric * v_rate_bps / 10000)::bigint;
    v_total := v_taxable + v_tax;
  end if;

  -- ------------------------------------------------------------- Pagos
  for v_payment in
    select * from jsonb_to_recordset(p_payments) as x(
      method       app.payment_method,
      amount_cents bigint,
      reference    text
    )
  loop
    if coalesce(v_payment.amount_cents, 0) <= 0 then
      raise exception 'Importe de pago inválido' using errcode = 'invalid_parameter_value';
    end if;
    v_paid := v_paid + v_payment.amount_cents;
    if v_payment.method = 'efectivo' then
      v_cash_paid := v_cash_paid + v_payment.amount_cents;
    elsif v_payment.method = 'credito' then
      v_credit_paid := v_credit_paid + v_payment.amount_cents;
    end if;
  end loop;

  select count(distinct method) into v_methods
  from jsonb_to_recordset(p_payments) as x(method app.payment_method);

  if v_paid < v_total then
    raise exception 'Pago insuficiente: recibido % de un total de %', v_paid, v_total
      using errcode = 'invalid_parameter_value';
  end if;

  -- El cambio se calcula UNA vez sobre el total, no una vez por pago. El código
  -- auditado hacía `cashAdd += p.amount - changeAmount` dentro de un bucle, de
  -- modo que con dos pagos en efectivo restaba el cambio dos veces.
  v_change := v_paid - v_total;

  if v_change > 0 and v_cash_paid < v_change then
    raise exception 'Solo puede devolverse cambio sobre pagos en efectivo'
      using errcode = 'invalid_parameter_value';
  end if;

  -- ------------------------------------------------------------- Crédito
  -- Fiar no es cobrar. Antes de emitir se comprueba a quién se le fía, si tiene
  -- autorización, si está al día y si le queda cupo.
  if v_credit_paid > 0 then
    if v_change > 0 then
      raise exception 'Una venta a crédito no genera cambio: cobre el importe exacto.'
        using errcode = 'invalid_parameter_value';
    end if;
    if p_customer_id is null then
      raise exception 'No se fía a consumidor final: seleccione el cliente.'
        using errcode = 'invalid_parameter_value';
    end if;

    -- Bloquea la fila del cliente: dos cajas fiando a la vez no pueden
    -- saltarse el cupo leyendo ambas el mismo saldo antiguo.
    perform 1 from public.customers
    where id = p_customer_id and company_id = v_company for update;
    if not found then
      raise exception 'Cliente inexistente o fuera de su alcance.' using errcode = 'no_data_found';
    end if;

    select * into v_credit from app.credit_snapshot(p_customer_id);

    if not v_credit.credit_enabled then
      raise exception 'El cliente no tiene crédito autorizado.' using errcode = 'insufficient_privilege';
    end if;
    if v_credit.overdue_cents > 0 then
      raise exception
        'El cliente tiene % centavos vencidos desde el %. Cobre antes de volver a fiar.',
        v_credit.overdue_cents, v_credit.oldest_due using errcode = 'check_violation';
    end if;
    if v_credit_paid > v_credit.available_cents then
      raise exception 'Cupo insuficiente: disponible % de un cupo de %.',
        v_credit.available_cents, v_credit.limit_cents using errcode = 'check_violation';
    end if;
  end if;

  -- --------------------------------------------------------- Caja abierta
  if v_cash_paid > 0 then
    select * into v_session from public.cash_sessions
    where id = p_cash_session_id and status = 'open';

    if v_session.id is null then
      raise exception 'No hay una sesión de caja abierta para registrar el efectivo'
        using errcode = 'invalid_parameter_value';
    end if;
  end if;

  -- ---------------------------------------------------------------- NCF
  if p_ncf_type is not null then
    if p_ncf_type = 'B04' then
      raise exception 'B04 es exclusivo de notas de crédito: use annul_invoice()'
        using errcode = 'invalid_parameter_value';
    end if;
    v_ncf := app.allocate_ncf(v_company, p_ncf_type);
  end if;

  -- ------------------------------------------------------------- Escritura
  insert into public.invoices (
    company_id, branch_id, client_request_id, ncf, ncf_type,
    work_order_id, customer_id, customer_name, customer_tax_id, vehicle_plate,
    subtotal_cents, discount_cents, tax_cents, total_cents, change_cents,
    cash_session_id, cashier_id
  ) values (
    v_company, p_branch_id, p_client_request_id, v_ncf, p_ncf_type,
    p_work_order_id, p_customer_id, p_customer_name, p_customer_tax_id, p_vehicle_plate,
    v_subtotal, v_discount + v_membego, v_tax, v_total, v_change,
    p_cash_session_id, auth.uid()
  )
  returning * into v_invoice;

  -- Líneas, de nuevo con el precio del servidor.
  for v_item in
    select * from jsonb_to_recordset(p_items) as x(
      item_type          app.item_type,
      service_id         uuid,
      product_id         uuid,
      name               text,
      quantity           integer,
      discount_cents     bigint,
      is_membego_covered boolean
    )
  loop
    v_price := app.resolve_item_price(
      v_item.item_type, v_item.service_id, v_item.product_id, p_vehicle_category, v_fleet
    );

    insert into public.invoice_items (
      invoice_id, item_type, service_id, product_id, name,
      quantity, unit_price_cents, discount_cents, is_membego_covered
    ) values (
      v_invoice.id, v_item.item_type, v_item.service_id, v_item.product_id, v_item.name,
      v_item.quantity, v_price,
      case when coalesce(v_item.is_membego_covered,false) then 0 else coalesce(v_item.discount_cents,0) end,
      coalesce(v_item.is_membego_covered, false)
    );

    -- Inventario. El contexto clasifica el movimiento que registra el trigger
    -- de products (0019): sin él, el trigger rechaza el cambio de existencia.
    if v_item.item_type = 'product' then
      perform set_config('app.inventory_ctx', jsonb_build_object(
        'kind', 'venta', 'invoice_id', v_invoice.id, 'branch_id', v_invoice.branch_id
      )::text, true);
      update public.products
         set stock = stock - v_item.quantity
       where id = v_item.product_id and company_id = v_company;
    end if;
  end loop;

  -- ---------------------------------------------------------- Formas de pago
  -- Se guardan SIEMPRE, haya caja abierta o no. Antes solo quedaban en los
  -- movimientos de caja, y una venta con tarjeta o transferencia cobrada sin
  -- caja abierta no dejaba rastro de cómo se pagó. Una fila por método, con el
  -- cambio descontado del efectivo una sola vez: suman el total de la factura.
  insert into public.invoice_payments (invoice_id, method, amount_cents, reference)
  select v_invoice.id, x.method,
         sum(x.amount_cents) - case when x.method = 'efectivo' then v_change else 0 end,
         nullif(string_agg(nullif(trim(x.reference), ''), ' · '), '')
  from jsonb_to_recordset(p_payments) as x(
    method app.payment_method, amount_cents bigint, reference text)
  group by x.method
  having sum(x.amount_cents) - case when x.method = 'efectivo' then v_change else 0 end > 0;

  -- ------------------------------------------------------- Movimientos de caja
  if p_cash_session_id is not null then
    for v_payment in
      select * from jsonb_to_recordset(p_payments) as x(
        method app.payment_method, amount_cents bigint, reference text
      )
    loop
      -- Lo fiado NO entra a la caja: no ha entrado dinero. Antes se registraba
      -- como ingreso y el arqueo cuadraba contra un cobro que no existía.
      continue when v_payment.method = 'credito';

      insert into public.cash_movements (
        company_id, cash_session_id, type, method, amount_cents, reason, invoice_id, created_by
      ) values (
        v_company, p_cash_session_id, 'inflow', v_payment.method,
        -- Solo del efectivo se descuenta el cambio entregado, y una sola vez.
        case when v_payment.method = 'efectivo'
             then v_payment.amount_cents - v_change
             else v_payment.amount_cents end,
        'Factura ' || v_invoice.invoice_number
          || case when v_payment.reference is not null then ' · ref ' || v_payment.reference else '' end,
        v_invoice.id, auth.uid()
      );
    end loop;
  end if;

  -- ------------------------------------------------------------- Canje
  -- Se registra con la factura ya creada: el canje apunta a ella, y el tope de
  -- usos se cuenta sobre canjes reales, no sobre intentos.
  if v_promo_disc > 0 then
    perform app.redeem_promotion(p_promotion_code, v_company, v_invoice,
                                 v_subtotal, v_promo_lines, p_customer_id);
  end if;

  -- ------------------------------------------------- Cuenta por cobrar
  if v_credit_paid > 0 then
    v_receivable := app.open_receivable(v_invoice, v_credit_paid, p_customer_id);
  end if;

  -- --------------------------------------------------------- Orden de trabajo
  if p_work_order_id is not null then
    -- El estado dice lo que de verdad se cobró: sin crédito queda pagada;
    -- fiada entera queda pendiente; mixta, parcial.
    v_pay_status := case
      when v_credit_paid = 0        then 'pagado'
      when v_credit_paid >= v_total then 'pendiente'
      else 'parcial'
    end;
    v_pay_method := case
      when v_methods > 1 then 'mixto'::app.payment_method
      else (p_payments -> 0 ->> 'method')::app.payment_method
    end;

    update public.work_orders
       set payment_status = v_pay_status,
           payment_method = v_pay_method
     where id = p_work_order_id and company_id = v_company;

    get diagnostics v_rows = row_count;
    -- RLS filtra en silencio: sin esta comprobación, una orden no autorizada
    -- quedaría sin marcar y nadie se enteraría.
    if v_rows = 0 then
      raise exception 'No se pudo marcar como pagada la orden %', p_work_order_id
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  insert into public.audit_logs (company_id, branch_id, action, entity, entity_id, details, metadata)
  values (
    v_company, p_branch_id, 'EMITIR_FACTURA', 'Invoice', v_invoice.id::text,
    'Factura ' || v_invoice.invoice_number || ' por ' || v_total || ' centavos'
      || coalesce(' · NCF ' || v_ncf, ' · sin NCF')
      || case when v_credit_paid > 0 then ' · a crédito ' || v_credit_paid else '' end
      || case when v_promo_disc > 0
              then ' · promoción ' || upper(trim(p_promotion_code)) || ' −' || v_promo_disc
              else '' end,
    jsonb_build_object('total_cents', v_total, 'ncf', v_ncf,
                       'idempotency', p_client_request_id,
                       'credit_cents', v_credit_paid,
                       'receivable_id', v_receivable.id,
                       'fleet_id', v_fleet)
  );

  return v_invoice;
end;
$$;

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

  -- Toda la consolidación va fiada: esa es su forma de pago.
  insert into public.invoice_payments (invoice_id, method, amount_cents)
  values (v_invoice.id, 'credito', v_total);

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


-- ─────────────────────────────────────────────────────────────────────────────
-- 4 · Los reportes leen de ahí
-- ─────────────────────────────────────────────────────────────────────────────
-- «Cobros por método» sale de las facturas vigentes, y el filtro «Método» usa
-- la misma fuente en el resumen, en el listado y en el detalle. El valor
-- `sin_registrar` filtra las que no tienen forma de pago guardada.

create or replace function public.sales_report(
  p_from    date,
  p_to      date,
  p_filtros jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company  uuid := app.current_company_id();
  v_tz       text;
  v_branch   uuid := nullif(p_filtros ->> 'branch_id', '')::uuid;
  v_cashier  uuid := nullif(p_filtros ->> 'cashier_id', '')::uuid;
  v_washer   uuid := nullif(p_filtros ->> 'washer_id', '')::uuid;
  v_service  uuid := nullif(p_filtros ->> 'service_id', '')::uuid;
  v_scat     text := nullif(p_filtros ->> 'service_category', '');
  v_method   text := nullif(p_filtros ->> 'payment_method', '');
  v_result   jsonb;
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

  -- El universo de facturas del reporte, con todos los filtros aplicados UNA vez.
  -- Todo lo demás agrega sobre esta CTE, así que KPIs y tablas comparten el
  -- mismo conjunto por construcción: no puede pasar que la tarjeta diga una cosa
  -- y la tabla otra.
  with universo as (
    select i.*
    from public.invoices i
    where i.company_id = v_company
      and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
      and i.ncf_type is distinct from 'B04'          -- las notas de crédito no son ventas
      -- Las anuladas SÍ entran al universo: el KPI «anulado» las cuenta aparte.
      -- Vender y anular ocurrieron en el periodo; esconder las anuladas del KPI
      -- es justo lo que impide detectar un patrón de anulaciones.
      and (v_branch  is null or i.branch_id  = v_branch)
      and (v_cashier is null or i.cashier_id = v_cashier)
      and (v_method  is null
           or (v_method = 'sin_registrar' and not exists (
                 select 1 from public.invoice_payments ip where ip.invoice_id = i.id))
           or exists (
                 select 1 from public.invoice_payments ip
                 where ip.invoice_id = i.id and ip.method::text = v_method))
      and (v_service is null or exists (
            select 1 from public.invoice_items ii
            where ii.invoice_id = i.id and ii.service_id = v_service))
      and (v_scat is null or exists (
            select 1 from public.invoice_items ii
            join public.services s on s.id = ii.service_id
            where ii.invoice_id = i.id and s.category = v_scat))
      and (v_washer is null or exists (
            select 1 from public.work_order_assignees wa
            where wa.work_order_id = i.work_order_id and wa.profile_id = v_washer))
  ),
  -- Renglones de las facturas del universo. Base única: qty·precio − descuento.
  lineas as (
    select ii.*, u.id as inv_id
    from public.invoice_items ii
    join universo u on u.id = ii.invoice_id
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'filtros', p_filtros,
    'kpis', (
      select jsonb_build_object(
        'ventas_cents',      coalesce(sum(total_cents) filter (where not is_annulled), 0),
        'anulado_cents',     coalesce(sum(total_cents) filter (where is_annulled), 0),
        'facturas',          count(*) filter (where not is_annulled),
        'anuladas',          count(*) filter (where is_annulled),
        'descuento_cents',   coalesce(sum(discount_cents) filter (where not is_annulled), 0),
        'impuesto_cents',    coalesce(sum(tax_cents) filter (where not is_annulled), 0),
        'membego_cents',     coalesce((
            select sum(o.membego_benefit_cents) from public.work_orders o
            where o.id in (select work_order_id from universo where not is_annulled
                           and work_order_id is not null)), 0),
        'ticket_promedio_cents',
          case when count(*) filter (where not is_annulled) = 0 then 0
               else (sum(total_cents) filter (where not is_annulled)
                     / count(*) filter (where not is_annulled))::bigint end,
        'clientes',          count(distinct customer_id) filter (where not is_annulled and customer_id is not null),
        'vehiculos',         count(distinct vehicle_plate) filter (where not is_annulled and vehicle_plate <> '')
      )
      from universo
    ),
    -- Vehículos y servicios se cuentan de los renglones, no de las facturas.
    'servicios_vendidos', coalesce((
      select sum(ii.quantity) from lineas ii
      join universo u on u.id = ii.inv_id
      where ii.item_type = 'service' and not u.is_annulled), 0),
    'por_servicio', coalesce((
      select jsonb_agg(jsonb_build_object('service_id', service_id, 'name', name, 'qty', qty, 'sales_cents', amount) order by amount desc)
      from (
        select ii.service_id, ii.name, sum(ii.quantity) qty,
               sum(ii.quantity * ii.unit_price_cents - ii.discount_cents) amount
        from lineas ii join universo u on u.id = ii.inv_id
        where ii.item_type = 'service' and not u.is_annulled
        group by ii.service_id, ii.name) t), '[]'::jsonb),
    'por_producto', coalesce((
      select jsonb_agg(jsonb_build_object('product_id', product_id, 'name', name, 'qty', qty, 'sales_cents', amount) order by amount desc)
      from (
        select ii.product_id, ii.name, sum(ii.quantity) qty,
               sum(ii.quantity * ii.unit_price_cents - ii.discount_cents) amount
        from lineas ii join universo u on u.id = ii.inv_id
        where ii.item_type = 'product' and not u.is_annulled
        group by ii.product_id, ii.name) t), '[]'::jsonb),
    'por_metodo', coalesce((
      select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount) order by amount desc)
      from (
        -- Cómo se pagaron las ventas VIGENTES del periodo. Una factura anulada
        -- no es una venta, así que lo que se cobró por ella tampoco cuenta.
        select ip.method::text as method, sum(ip.amount_cents) amount
        from public.invoice_payments ip
        join universo u on u.id = ip.invoice_id
        where not u.is_annulled
        group by ip.method
        union all
        -- Lo que no tiene forma de pago guardada: ventas de antes de que se
        -- guardara, cobradas sin caja abierta. Va en su propio renglón para
        -- que la suma siga siendo igual a las ventas.
        select 'sin_registrar', sum(f.falta)
        from (
          select u.total_cents - coalesce((
                   select sum(ip.amount_cents) from public.invoice_payments ip
                   where ip.invoice_id = u.id), 0) as falta
          from universo u
          where not u.is_annulled) f
        where f.falta > 0
        having sum(f.falta) > 0) t), '[]'::jsonb),
    'por_cajero', coalesce((
      select jsonb_agg(jsonb_build_object('profile_id', cashier_id, 'name', name, 'invoice_count', n, 'sales_cents', amount) order by amount desc)
      from (
        select u.cashier_id, p.full_name name, count(*) n, sum(u.total_cents) amount
        from universo u join public.profiles p on p.id = u.cashier_id
        where not u.is_annulled
        group by u.cashier_id, p.full_name) t), '[]'::jsonb),
    'por_dia', coalesce((
      select jsonb_agg(jsonb_build_object('dia', dia, 'sales_cents', amount, 'facturas', n) order by dia)
      from (
        select app.dia_operativo(u.created_at, v_tz) dia, sum(u.total_cents) amount, count(*) n
        from universo u where not u.is_annulled
        group by 1) t), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

create or replace function public.sales_report_invoices(
  p_from    date,
  p_to      date,
  p_filtros jsonb default '{}'::jsonb,
  p_page    integer default 0,
  p_size    integer default 50
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company  uuid := app.current_company_id();
  v_tz       text;
  v_branch   uuid := nullif(p_filtros ->> 'branch_id', '')::uuid;
  v_cashier  uuid := nullif(p_filtros ->> 'cashier_id', '')::uuid;
  v_washer   uuid := nullif(p_filtros ->> 'washer_id', '')::uuid;
  v_service  uuid := nullif(p_filtros ->> 'service_id', '')::uuid;
  v_scat     text := nullif(p_filtros ->> 'service_category', '');
  v_method   text := nullif(p_filtros ->> 'payment_method', '');
  v_status   text := coalesce(nullif(p_filtros ->> 'status', ''), 'vigente');
  v_total    bigint;
  v_rows     jsonb;
  v_size     integer := least(greatest(coalesce(p_size, 50), 1), 200);
  v_page     integer := greatest(coalesce(p_page, 0), 0);
begin
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar los reportes gerenciales.'
      using errcode = 'insufficient_privilege';
  end if;

  select timezone into v_tz from public.companies where id = v_company;

  -- El mismo universo que sales_report, en una CTE (nada de tabla temporal: la
  -- función es STABLE y crear tablas no lo es). El total se saca con una ventana
  -- para no repetir la consulta.
  with universo as (
    select i.id, i.invoice_number, i.ncf, i.created_at, i.customer_name,
           i.vehicle_plate, i.total_cents, i.is_annulled, i.cashier_id
    from public.invoices i
    where i.company_id = v_company
      and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
      and i.ncf_type is distinct from 'B04'
      and (v_status = 'todas'
           or (v_status = 'vigente'  and not i.is_annulled)
           or (v_status = 'anulada' and i.is_annulled))
      and (v_branch  is null or i.branch_id  = v_branch)
      and (v_cashier is null or i.cashier_id = v_cashier)
      and (v_method  is null
           or (v_method = 'sin_registrar' and not exists (
                 select 1 from public.invoice_payments ip where ip.invoice_id = i.id))
           or exists (
                 select 1 from public.invoice_payments ip
                 where ip.invoice_id = i.id and ip.method::text = v_method))
      and (v_service is null or exists (
            select 1 from public.invoice_items ii
            where ii.invoice_id = i.id and ii.service_id = v_service))
      and (v_scat is null or exists (
            select 1 from public.invoice_items ii
            join public.services s on s.id = ii.service_id
            where ii.invoice_id = i.id and s.category = v_scat))
      and (v_washer is null or exists (
            select 1 from public.work_order_assignees wa
            join public.invoices i2 on i2.id = i.id
            where wa.work_order_id = i2.work_order_id and wa.profile_id = v_washer))
  ),
  contado as (select count(*)::bigint as n from universo),
  pagina as (
    select * from universo order by created_at desc
    limit v_size offset v_page * v_size
  )
  select (select n from contado),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'invoice_number', invoice_number, 'ncf', ncf,
           'created_at', created_at, 'customer_name', customer_name,
           'vehicle_plate', vehicle_plate, 'total_cents', total_cents,
           'is_annulled', is_annulled,
           'cashier_name', (select full_name from public.profiles where id = cashier_id)
         ) order by created_at desc), '[]'::jsonb)
    into v_total, v_rows
    from pagina;

  return jsonb_build_object('total', v_total, 'rows', v_rows, 'page', v_page, 'size', v_size);
end;
$$;

create or replace function public.sales_report_lines(
  p_from    date,
  p_to      date,
  p_filtros jsonb default '{}'::jsonb,
  p_limit   integer default 2000
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company  uuid := app.current_company_id();
  v_tz       text;
  v_branch   uuid := nullif(p_filtros ->> 'branch_id', '')::uuid;
  v_cashier  uuid := nullif(p_filtros ->> 'cashier_id', '')::uuid;
  v_washer   uuid := nullif(p_filtros ->> 'washer_id', '')::uuid;
  v_service  uuid := nullif(p_filtros ->> 'service_id', '')::uuid;
  v_scat     text := nullif(p_filtros ->> 'service_category', '');
  v_method   text := nullif(p_filtros ->> 'payment_method', '');
  v_limit    integer := least(greatest(coalesce(p_limit, 2000), 1), 5000);
  v_total    bigint;
  v_rows     jsonb;
begin
  -- Mismo portero que `sales_report`: quien no puede ver el resumen tampoco
  -- puede ver el desglose, que dice MÁS.
  if v_company is null
     or not app.has_role('propietario', 'administrador', 'supervisor', 'contador', 'superadmin') then
    raise exception 'Su rol no permite consultar los reportes gerenciales.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Rango de fechas inválido.' using errcode = 'check_violation';
  end if;

  select timezone into v_tz from public.companies where id = v_company;

  with universo as (
    select i.*
    from public.invoices i
    where i.company_id = v_company
      and app.dia_operativo(i.created_at, v_tz) between p_from and p_to
      and i.ncf_type is distinct from 'B04'
      and (v_branch  is null or i.branch_id  = v_branch)
      and (v_cashier is null or i.cashier_id = v_cashier)
      and (v_method  is null
           or (v_method = 'sin_registrar' and not exists (
                 select 1 from public.invoice_payments ip where ip.invoice_id = i.id))
           or exists (
                 select 1 from public.invoice_payments ip
                 where ip.invoice_id = i.id and ip.method::text = v_method))
      and (v_service is null or exists (
            select 1 from public.invoice_items ii
            where ii.invoice_id = i.id and ii.service_id = v_service))
      and (v_scat is null or exists (
            select 1 from public.invoice_items ii
            join public.services s on s.id = ii.service_id
            where ii.invoice_id = i.id and s.category = v_scat))
      and (v_washer is null or exists (
            select 1 from public.work_order_assignees wa
            where wa.work_order_id = i.work_order_id and wa.profile_id = v_washer))
  ),
  -- Solo VIGENTES, igual que `por_servicio` y `por_producto`: el detalle tiene
  -- que sumar exactamente lo que dice el resumen de arriba.
  renglones as (
    select
      ii.item_type::text                                        as kind,
      coalesce(ii.service_id, ii.product_id)                    as item_id,
      ii.name                                                   as item_name,
      ii.quantity                                               as quantity,
      (ii.quantity * ii.unit_price_cents - ii.discount_cents)   as amount_cents,
      u.id                                                      as invoice_id,
      u.invoice_number                                          as invoice_number,
      u.created_at                                              as created_at,
      u.customer_name                                           as customer_name,
      u.vehicle_plate                                           as vehicle_plate,
      (select pr.full_name from public.profiles pr where pr.id = u.cashier_id) as cashier_name
    from public.invoice_items ii
    join universo u on u.id = ii.invoice_id
    where not u.is_annulled
  ),
  contado as (select count(*)::bigint as n from renglones),
  pagina as (
    -- Ordenado por concepto y luego por fecha: así el papel agrupa «los dos
    -- lavados básicos» uno detrás de otro sin que el cliente tenga que ordenar.
    select * from renglones order by item_name, created_at limit v_limit
  )
  select (select n from contado),
         coalesce(jsonb_agg(jsonb_build_object(
           'kind', kind, 'item_id', item_id, 'item_name', item_name,
           'quantity', quantity, 'amount_cents', amount_cents,
           'invoice_id', invoice_id, 'invoice_number', invoice_number,
           'created_at', created_at, 'customer_name', customer_name,
           'vehicle_plate', vehicle_plate, 'cashier_name', cashier_name
         ) order by item_name, created_at), '[]'::jsonb)
    into v_total, v_rows
    from pagina;

  return jsonb_build_object(
    'total', v_total,
    'rows', v_rows,
    'limit', v_limit,
    'truncated', v_total > v_limit
  );
end;
$$;

create or replace function public.invoices_summary(
  p_branch_id uuid,
  p_from      date default null,
  p_to        date default null,
  p_kind      text default null   -- 'invoices' | 'credit_notes' | 'annulled' | null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_company uuid := app.current_company_id();
  v_tz      text;
  v_result  jsonb;
begin
  if v_company is null then
    raise exception 'Sin empresa en el contexto.' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id and company_id = v_company) then
    raise exception 'Sucursal inexistente o fuera de su alcance.' using errcode = 'no_data_found';
  end if;
  select timezone into v_tz from public.companies where id = v_company;

  with facturas as (
    select * from public.invoices i
    where i.company_id = v_company and i.branch_id = p_branch_id
      and (p_from is null or p_to is null
           or app.dia_operativo(i.created_at, v_tz) between p_from and p_to)
      and (p_kind is null or p_kind = 'all'
           or (p_kind = 'invoices'     and i.credits_invoice_id is null)
           or (p_kind = 'credit_notes' and i.credits_invoice_id is not null)
           or (p_kind = 'annulled'     and i.is_annulled))
  )
  select jsonb_build_object(
    -- Facturado: comprobantes vigentes que NO son nota de crédito.
    'facturado_cents', coalesce(sum(total_cents)
      filter (where not is_annulled and credits_invoice_id is null), 0),
    'facturas', count(*) filter (where credits_invoice_id is null and not is_annulled),
    'anulado_cents', coalesce(sum(total_cents) filter (where is_annulled), 0),
    'anuladas', count(*) filter (where is_annulled),
    'notas_credito_cents', coalesce(sum(total_cents) filter (where credits_invoice_id is not null), 0),
    'notas_credito', count(*) filter (where credits_invoice_id is not null),
    'ticket_promedio_cents', (
      select case when count(*) = 0 then 0 else (sum(total_cents) / count(*))::bigint end
      from facturas where not is_annulled and credits_invoice_id is null),
    'por_metodo', coalesce((
      select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount) order by amount desc)
      from (
        -- Cómo se pagó lo FACTURADO: comprobantes vigentes que no son nota de
        -- crédito. La suma de estos renglones es la tarjeta «Facturado».
        select ip.method::text as method, sum(ip.amount_cents) amount
        from public.invoice_payments ip
        join facturas f on f.id = ip.invoice_id
        where not f.is_annulled and f.credits_invoice_id is null
        group by ip.method
        union all
        select 'sin_registrar', sum(g.falta)
        from (
          select f.total_cents - coalesce((
                   select sum(ip.amount_cents) from public.invoice_payments ip
                   where ip.invoice_id = f.id), 0) as falta
          from facturas f
          where not f.is_annulled and f.credits_invoice_id is null) g
        where g.falta > 0
        having sum(g.falta) > 0) t), '[]'::jsonb)
  ) into v_result
  from facturas;

  return v_result;
end;
$$;
