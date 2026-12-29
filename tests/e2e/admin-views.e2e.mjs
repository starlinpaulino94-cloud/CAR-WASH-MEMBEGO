/**
 * Ensayo de extremo a extremo de las vistas restantes: panel, clientes,
 * vehículos, servicios, productos, equipo, gastos, bahías, reportes, ajustes y
 * los ajustes de Membego.
 *
 * Requiere `tests/e2e/reset.sh`, el proxy en el 3002 y la aplicación en el 4174.
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL = 'http://127.0.0.1:4174/';
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`  ${pass ? 'PASA ' : 'FALLA'}  ${name}${detail ? `  [${detail}]` : ''}`);
};

const sql = (q) =>
  execFileSync('psql', ['-h', process.env.PGHOST ?? '/tmp', '-p', process.env.PGPORT ?? '5433',
    '-U', process.env.PGUSER ?? 'postgres', '-d', 'membego_e2e', '-tA', '-c', q])
    .toString().trim();

// Datos de partida: bahías, una venta de hoy y algunos clientes.
sql(`
  insert into public.bays (company_id, branch_id, name, type, status) values
    ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','Bahía 1','lavado','disponible');
  insert into public.cash_sessions (company_id, branch_id, cashier_id, initial_amount_cents)
    values ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
            '33333333-3333-3333-3333-333333333333', 500000);
  select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
  set role authenticated;
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'adm-1',
    jsonb_build_array(jsonb_build_object('item_type','product',
      'product_id','55555555-5555-5555-5555-555555555555','name','Aromatizante',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',29500)),
    'sedan', null, null, 'Cliente Panel', null, 'AD0001', 'B02',
    (select id from public.cash_sessions where status='open' limit 1));
  -- Una orden de trabajo: es la que da de alta vehículo y cliente. Facturar no
  -- crea vehículos, solo guarda la placa como texto en el comprobante.
  select public.create_work_order('22222222-2222-2222-2222-222222222222'::uuid,'adm-wo-1',
    'AD0001','sedan',
    jsonb_build_array(jsonb_build_object('service_id','44444444-4444-4444-4444-444444444444',
      'name','Lavado','quantity',1,'discount_cents',0,'is_membego_covered',false)),
    'Cliente Panel');
`);

async function login(page, email) {
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña').fill('clave-de-prueba');
  await page.getByRole('button', { name: /Entrar/ }).click();
  await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Inicio/ }).waitFor({ timeout: 15000 });
}
// Navegación nueva: módulo en el sidebar y, si hace falta, pestaña de submódulo.
const go = async (page, modulo, submodulo) => {
  await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: modulo }).click();
  await page.waitForTimeout(600);
  if (submodulo) {
    await page.locator('nav[aria-label="Submódulos"]').getByRole('link', { name: submodulo }).click();
  }
  await page.waitForTimeout(1800);
};

// El navegador: la ruta de este contenedor si existe, y si no, la que resuelva
// Playwright (lo que pasa en CI tras `playwright install`). Estaba fija, así que
// la suite solo arrancaba aquí.
const CHROMIUM = process.env.E2E_CHROMIUM ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const browser = await chromium.launch(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {});
let ctx = await browser.newContext();
let page = await ctx.newPage();

// ======================================================= Panel
console.log('\n[1] Panel — indicadores con rango de fechas');
await login(page, 'cajero@example.com');
await page.waitForTimeout(1800);

check('el panel separa el estado del taller de los resultados del periodo',
  await page.getByText('En el taller ahora').isVisible().catch(() => false)
  && await page.getByRole('button', { name: 'Hoy', exact: true }).isVisible().catch(() => false));

check('las ventas de HOY reflejan la factura emitida',
  (await page.locator('section[aria-label="Resultados del periodo"]').innerText()).includes('295.00'),
  (await page.locator('section[aria-label="Resultados del periodo"]').innerText()).replace(/\n/g, ' ').slice(0, 110));

// El rango no es decorativo: un periodo distinto da otros números.
await page.getByRole('button', { name: 'Este mes', exact: true }).click();
await page.waitForTimeout(1500);
check('cambiar el rango vuelve a consultar al servidor',
  await page.getByText(/este mes/i).first().isVisible().catch(() => false));

// ======================================================= Clientes
console.log('\n[2] Clientes');
await go(page, /^Clientes/);

const before = Number(sql('select count(*) from customers'));
await page.getByLabel('Nombre *').fill('Cliente Nuevo E2E');
await page.getByLabel('Teléfono').fill('809-555-0777');
await page.getByRole('button', { name: /Guardar cliente/ }).click();
await page.waitForTimeout(2000);

check('el cliente se creó en la base',
  Number(sql('select count(*) from customers')) === before + 1);
check('la interfaz confirma el alta',
  await page.getByText(/Cliente Nuevo E2E registrado/).isVisible().catch(() => false));

await page.getByLabel('Buscar cliente').fill('Nuevo E2E');
await page.waitForTimeout(1300);
check('la búsqueda de clientes filtra en el servidor',
  (await page.locator('tbody tr').count()) === 1,
  `${await page.locator('tbody tr').count()} fila(s)`);

// ======================================================= Gastos
console.log('\n[3] Gastos — atómicos con la caja');
await go(page, /^Caja/, /^Gastos/);

const cashBefore = Number(sql("select expected_cash_cents from cash_sessions where status='open'"));
await page.getByLabel(/Concepto/).fill('Compra de jabón industrial');
await page.getByLabel(/Importe/).fill('1250.50');
await page.getByRole('button', { name: /Registrar gasto$/ }).click();
await page.waitForTimeout(2200);

check('el gasto se guardó en centavos exactos',
  sql("select amount_cents from expenses order by created_at desc limit 1") === '125050',
  sql("select amount_cents from expenses order by created_at desc limit 1"));
check('el gasto en efectivo descontó la caja en la MISMA operación',
  Number(sql("select expected_cash_cents from cash_sessions where status='open'")) === cashBefore - 125050,
  `${cashBefore} → ${sql("select expected_cash_cents from cash_sessions where status='open'")}`);
check('quedó su movimiento de salida en caja',
  sql("select count(*) from cash_movements where type='outflow' and reason like 'Gasto:%'") === '1');

// ======================================================= Permisos del cajero
console.log('\n[4] Restricciones de rol (cajero)');
await go(page, /^Ventas/, /^Servicios/);
check('el cajero ve el catálogo en solo lectura',
  await page.getByText(/no cambiar precios/).isVisible().catch(() => false));

// Con la navegación por permisos, el módulo entero desaparece para el cajero.
check('el cajero no ve el módulo de Reportes (auditoría vedada)',
  !(await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Reportes/ }).isVisible().catch(() => false)));

await go(page, /^Configuración/);
// No se busca la FRASE exacta: el aviso cambió al dar acceso al superadmin
// («o un superadministrador») y esta comprobación llevaba meses en rojo sin que
// nadie lo viera, porque la suite no se ejecutaba. Se busca el aviso —tiene
// `role="status"`— y que hable de modificar; eso sobrevive a una reescritura y
// sigue fallando si el aviso desaparece, que es lo que de verdad importa.
check('el cajero ve los ajustes en solo lectura',
  await page.getByRole('status').filter({ hasText: /modificar/ }).first()
    .isVisible().catch(() => false));

await go(page, /^Personal/);
check('el cajero solo ve sus propias comisiones',
  await page.getByText(/solo permite ver sus propias comisiones/).isVisible().catch(() => false));

// El banco de pruebas de Membego se retiró junto con su simulador. Lo real que
// tenía —la bitácora de sincronización— vive ahora en Configuración › Membego, y
// su persistencia se cubre en las pruebas SQL (40_admin_tests.sql).

await ctx.close();

// ======================================================= Propietario
console.log('\n[6] Propietario — edición y auditoría');
ctx = await browser.newContext();
page = await ctx.newPage();
await login(page, 'dueno@example.com');
await page.waitForTimeout(1500);

// --- Servicios: editar un precio
await go(page, /^Ventas/, /^Servicios/);
check('el propietario sí puede editar precios',
  !(await page.getByText(/no cambiar precios/).isVisible().catch(() => false)));

await page.getByRole('button', { name: 'Precio de Lavado Completo para Jeep' }).click();
await page.waitForTimeout(400);
await page.getByLabel('Precio de Lavado Completo para Jeep').fill('1750');
await page.keyboard.press('Enter');
await page.waitForTimeout(2000);

check('el precio nuevo se guardó en centavos',
  sql(`select price_cents from service_prices
       where vehicle_category='jeep'
         and service_id='44444444-4444-4444-4444-444444444444'`) === '175000',
  sql(`select coalesce(price_cents::text,'(sin fila)') from service_prices
       where vehicle_category='jeep' and service_id='44444444-4444-4444-4444-444444444444'`));

// --- Productos: ajustar existencia (desde 0019 exige modal con motivo)
await go(page, /^Inventario/);
await page.getByRole('button', { name: /Existencia de Aromatizante/ }).click();
await page.waitForTimeout(400);
await page.getByLabel(/Nueva existencia de Aromatizante/).fill('42');
await page.getByLabel(/Motivo del ajuste/).fill('Conteo físico E2E');
await page.getByRole('button', { name: 'Registrar ajuste' }).click();
await page.waitForTimeout(2000);
check('la existencia ajustada se guardó',
  sql("select stock from products where code='AR1'") === '42',
  sql("select stock from products where code='AR1'"));
check('el ajuste quedó en el kardex con su motivo',
  sql(`select count(*) from inventory_movements m
       join products p on p.id = m.product_id
       where p.code='AR1' and m.kind='ajuste' and m.reason='Conteo físico E2E'`) === '1');

// --- Y AHORA SIN MOTIVO, que es el caso que reventaba en el mostrador.
//
// El formulario exigía cinco caracteres y, si no llegaban, no dejaba registrar
// el ajuste. Quien contaba la nevera y veía 24 donde el sistema decía 1 se
// quedaba sin poder corregirlo. Se prueba por la PANTALLA —abrir, escribir la
// cantidad, dejar el motivo en blanco y pulsar— porque la validación que
// molestaba vivía ahí: comprobar la función no habría probado el botón.
await page.getByRole('button', { name: /Existencia de Aromatizante/ }).click();
await page.waitForTimeout(400);
await page.getByLabel(/Nueva existencia de Aromatizante/).fill('55');
await page.getByRole('button', { name: 'Registrar ajuste' }).click();
await page.waitForTimeout(2000);

check('se puede ajustar la existencia SIN escribir un motivo',
  sql("select stock from products where code='AR1'") === '55',
  sql("select stock from products where code='AR1'"));

check('y el movimiento queda igual en el kardex, con autor y hora',
  sql(`select count(*) from inventory_movements m
       join products p on p.id = m.product_id
       where p.code='AR1' and m.kind='ajuste'
         and m.qty_before=42 and m.qty_after=55
         and m.reason is null and m.created_by is not null`) === '1');

check('el formulario no se queda quejándose del motivo',
  (await page.getByText(/motivo del ajuste \(mínimo/i).count()) === 0);

// --- El reporte imprimible de los movimientos.
//
// `window.print()` se sustituye antes de pulsar: en el navegador de pruebas
// abriría un diálogo que nadie va a cerrar. Lo que se comprueba no es que
// imprima, sino lo que IRÍA al papel — que es todo lo filtrado y no la página
// visible, que era el punto de tener un reporte.
// Antes de imprimir se fabrican movimientos de sobra. Sin esto la prueba no
// podría distinguir «imprime todo» de «imprime la página visible»: con cuatro
// movimientos en la base, ambas cosas dan cuatro filas y la comprobación
// pasaría sin comprobar nada. Con más de una página, solo pasa si el papel
// lleva de verdad todo lo filtrado.
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  do $$
  declare v_prod uuid := '55555555-5555-5555-5555-555555555555';
  begin
    for i in 1..30 loop
      perform public.adjust_stock(v_prod, 100 + i, 'relleno e2e ' || i);
    end loop;
  end $$;
`);

await go(page, /^Inventario/, /^Movimientos/);
await page.waitForTimeout(1500);
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3000);

check('el botón de imprimir llega a disparar la impresión',
  (await page.evaluate(() => window.__imprimio)) === 1);

const filasPapel = await page.locator('.print-report tbody tr').count();
const filasPantalla = await page.locator('tbody tr:visible').count();
const totalMovs = Number(sql("select count(*) from inventory_movements"));
check('el papel lleva TODOS los movimientos del filtro, no solo la página visible',
  filasPapel === totalMovs && filasPapel > filasPantalla,
  `papel ${filasPapel} · pantalla ${filasPantalla} · base ${totalMovs}`);

check('el papel dice de qué empresa y quién lo generó',
  (await page.locator('.print-report .pr-cabecera').innerText()).includes('Generado por'));

check('y el ajuste sin motivo se explica en el papel, no sale en blanco',
  (await page.locator('.print-report tbody').innerText()).includes('sin motivo indicado'));

// --- Bahías
await go(page, /^Operaciones/, /^Bahías/);
await page.getByRole('button', { name: /Fuera de servicio/ }).click();
await page.waitForTimeout(2000);
check('marcar una bahía fuera de servicio se refleja en la base',
  sql("select status from bays where name='Bahía 1'") === 'mantenimiento',
  sql("select status from bays where name='Bahía 1'"));

// --- Reportes
// Auditoría es la tercera pestaña de Reportes (Ventas y Rentabilidad van antes).
await go(page, /^Reportes/, /^Auditoría/);
// Cada informe lleva ahora una isla de impresión (`ReporteImprimible`) que
// repite en papel lo que hay en pantalla: mismo título, misma tabla. Está bien
// hecha —`aria-hidden` y `display:none` en pantalla— pero `getByText` y un
// `locator('tbody tr')` a secas la cuentan igual, así que el título salía
// duplicado (Playwright falla por ambiguo) y las filas, dobladas.
//
// Se pregunta por lo que el usuario VE: el encabezado por su rol —los roles no
// existen bajo `aria-hidden`— y las filas con `:visible`.
const filasBitacora = () => page.locator('tbody tr:visible').count();

check('el propietario sí ve la bitácora de auditoría',
  await page.getByRole('heading', { name: 'Bitácora de auditoría' })
    .isVisible().catch(() => false));
check('la bitácora está paginada y muestra eventos reales',
  (await filasBitacora()) > 0 && (await filasBitacora()) <= 25,
  `${await filasBitacora()} filas de ${sql('select count(*) from audit_logs')} eventos`);

await page.getByLabel('Buscar en la bitácora').fill('REGISTRAR_GASTO');
await page.waitForTimeout(1300);
check('la bitácora se filtra en el servidor',
  (await filasBitacora()) === 1,
  `${await filasBitacora()} fila(s)`);

// --- La bitácora impresa: TODO lo filtrado, no la página visible.
//
// Salía línea por línea —es una bitácora, no tiene cantidades que desglosar—
// pero solo las 25 de la página. Una bitácora archivada con 25 de 400 eventos
// no sirve para auditar: lo que se busca suele estar en las otras 375.
//
// Primero se quita el filtro de búsqueda, que acaba de dejar una sola fila.
await page.getByLabel('Buscar en la bitácora').fill('');
await page.waitForTimeout(1500);
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });

check('«Todo lo filtrado» viene marcado por defecto',
  (await page.getByRole('button', { name: 'Todo lo filtrado' }).getAttribute('aria-pressed')) === 'true');

const enPantalla = await filasBitacora();
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3500);

check('imprimir la bitácora dispara la impresión',
  (await page.evaluate(() => window.__imprimio)) === 1);

const filasPapelAud = await page.locator('.print-report tbody tr').count();
const totalEventos = Number(sql("select count(*) from audit_logs"));
check('el papel lleva TODOS los eventos del filtro, no solo la página visible',
  filasPapelAud > enPantalla && filasPapelAud === totalEventos,
  `papel ${filasPapelAud} · pantalla ${enPantalla} · base ${totalEventos}`);

const papelAud = await page.locator('.print-report').innerText();
check('la cabecera dice cuántos eventos se imprimen del total',
  /Eventos:\s*\d+\s*de\s*\d+/.test(papelAud), papelAud.slice(0, 200));
check('cada evento dice con qué ROL se hizo, no solo quién',
  papelAud.includes('Rol'));

// Y el modo corto, para quien solo quiere la hoja de la pantalla.
await page.getByRole('button', { name: 'Solo esta página' }).click();
await page.waitForTimeout(400);
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(1200);
const filasPapelCorto = await page.locator('.print-report tbody tr').count();
check('en «solo esta página» el papel vuelve a las filas visibles',
  filasPapelCorto === enPantalla,
  `papel ${filasPapelCorto} · pantalla ${enPantalla}`);

// --- Ajustes (la nota de pie vive en el submódulo Impresión)
await go(page, /^Configuración/, /^Impresión/);
await page.getByLabel(/Nota de pie/).fill('Gracias por su visita — E2E');
await page.getByRole('button', { name: /Guardar cambios/ }).click();
await page.waitForTimeout(2200);
check('el propietario puede guardar los ajustes de la empresa',
  sql("select footer_note from companies") === 'Gracias por su visita — E2E',
  sql("select coalesce(footer_note,'(nulo)') from companies"));

// --- Equipo
await go(page, /^Personal/);
check('el propietario ve el resumen de comisiones del equipo',
  await page.getByText('Comisiones del periodo').isVisible().catch(() => false));

// --- Vehículos
await go(page, /^Clientes/, /^Vehículos/);
check('la flotilla lista los vehículos registrados',
  await page.getByText('AD0001').first().isVisible().catch(() => false));

// ======================================================= Crédito y por cobrar
console.log('\n[7] Por cobrar — crédito, saldo y abonos');
await go(page, /^Clientes/, /^Por cobrar/);

// El propietario autoriza el cupo. Es la ÚNICA vía: un UPDATE directo sobre
// customers lo rechaza el guardia de la 0028 (comprobado en 96_credit_tests).
await page.getByRole('button', { name: /Autorizar crédito/ }).click();
await page.waitForTimeout(500);
await page.getByLabel(/Buscar cliente/).fill('Cliente Panel');
await page.waitForTimeout(1200);
await page.getByRole('button', { name: /Cliente Panel/ }).click();
await page.waitForTimeout(500);
await page.getByLabel('Cupo autorizado').fill('5000');
await page.getByLabel('Plazo en días').fill('10');
await page.getByRole('button', { name: /Guardar cupo/ }).click();
await page.waitForTimeout(2000);

check('el cupo autorizado se guardó en centavos y con su plazo',
  sql(`select credit_enabled || '|' || credit_limit_cents || '|' || credit_terms_days
       from customers where name='Cliente Panel'`) === 'true|500000|10',
  sql(`select credit_enabled || '|' || credit_limit_cents || '|' || credit_terms_days
       from customers where name='Cliente Panel'`));

// Una venta fiada: no entra a caja y abre la cuenta por cobrar.
sql(`
  select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
  set role authenticated;
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'adm-cred-1',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','credito','amount_cents',
      (select (price_cents * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, (select id from customers where name='Cliente Panel'),
    'Cliente Panel', null, 'AD0001', null,
    (select id from cash_sessions where status='open' limit 1));
`);

check('lo fiado abre cuenta por cobrar y NO entra a la caja',
  sql("select count(*) from receivables where status='pendiente'") === '1'
  && sql(`select count(*) from cash_movements m
          join invoices i on i.id = m.invoice_id
          where i.client_request_id='adm-cred-1' and m.type='inflow'`) === '0');

// Se vuelve a entrar para que la pantalla lea la cuenta recién abierta.
await go(page, /^Clientes/, /^Vehículos/);
await go(page, /^Clientes/, /^Por cobrar/);

check('la cuenta pendiente aparece en el listado',
  await page.getByRole('button', { name: /^Cobrar$/ }).first().isVisible().catch(() => false));

await page.getByRole('button', { name: /^Cobrar$/ }).first().click();
await page.waitForTimeout(600);
await page.getByLabel('Importe a cobrar').fill('300');
await page.getByLabel('Forma de pago').selectOption('transferencia');
await page.getByRole('button', { name: /Registrar cobro/ }).click();
await page.waitForTimeout(2200);

check('el abono se guardó en centavos y dejó la cuenta pendiente',
  sql("select paid_cents || '|' || status from receivables limit 1") === '30000|pendiente',
  sql("select paid_cents || '|' || status from receivables limit 1"));
check('el abono quedó registrado con su forma de pago',
  sql("select count(*) from receivable_payments where amount_cents=30000 and payment_method='transferencia'") === '1');

// ======================================================= Flotillas
console.log('\n[8] Flotillas — cuenta corporativa y tarifa de contrato');
await go(page, /^Clientes/, /^Flotillas/);

await page.getByRole('button', { name: /Nueva flotilla/ }).click();
await page.waitForTimeout(500);
await page.getByLabel('Nombre *').fill('Transporte E2E SRL');
await page.getByLabel(/Cliente que paga/).fill('Cliente Panel');
await page.waitForTimeout(1200);
// El cliente se elige de la lista: la flotilla apunta a quien recibe la factura.
await page.getByRole('button', { name: 'Cliente Panel', exact: true }).click();
await page.getByLabel('Código').fill('TE-01');
await page.getByRole('button', { name: /Crear flotilla/ }).click();
await page.waitForTimeout(2200);

check('la flotilla se creó apuntando a quien paga',
  sql(`select f.code from fleets f join customers c on c.id = f.customer_id
       where f.name='Transporte E2E SRL' and c.name='Cliente Panel'`) === 'TE-01',
  sql("select coalesce((select code from fleets where name='Transporte E2E SRL'),'(ninguna)')"));

// Tarifa pactada: 500,00 frente a los 1.000,00 del catálogo para sedán.
await page.getByRole('button', { name: 'Transporte E2E SRL' }).click();
await page.waitForTimeout(1800);
await page.getByRole('button', { name: 'Pactar' }).click();
await page.waitForTimeout(600);
await page.getByLabel('Servicio').selectOption({ label: 'Lavado Completo' });
await page.getByLabel('Precio pactado').fill('500');
await page.getByRole('button', { name: /Guardar tarifa/ }).click();
await page.waitForTimeout(2200);

check('la tarifa pactada se guardó en centavos, sin categoría (todo el parque)',
  sql(`select price_cents from fleet_rates r join fleets f on f.id = r.fleet_id
       where f.name='Transporte E2E SRL' and r.vehicle_category is null`) === '50000',
  sql(`select coalesce((select price_cents::text from fleet_rates r
        join fleets f on f.id=r.fleet_id where f.name='Transporte E2E SRL'),'(ninguna)')`));

// El vehículo entra a la flotilla y, a partir de ahí, manda el contrato.
await page.getByRole('button', { name: 'Añadir' }).click();
await page.waitForTimeout(500);
await page.getByLabel(/Buscar placa/).fill('AD0001');
await page.waitForTimeout(1200);
await page.getByRole('button', { name: /AD0001/ }).click();
await page.waitForTimeout(2200);

check('el vehículo quedó dentro de la flotilla',
  sql(`select count(*) from vehicles v join fleets f on f.id = v.fleet_id
       where v.plate='AD0001' and f.name='Transporte E2E SRL'`) === '1');

// La prueba que importa: una orden nueva de esa placa cobra la tarifa pactada
// sin que nadie aplique un descuento a mano.
sql(`
  select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
  set role authenticated;
  select public.create_work_order('22222222-2222-2222-2222-222222222222'::uuid,'e2e-flota-1',
    'AD0001','sedan',
    jsonb_build_array(jsonb_build_object('service_id','44444444-4444-4444-4444-444444444444',
      'name','Lavado','quantity',1,'discount_cents',0,'is_membego_covered',false)),
    'Cliente Panel');
`);

check('la orden de un vehículo de flota cobra la tarifa de contrato',
  sql(`select i.unit_price_cents from work_order_items i
       join work_orders o on o.id = i.work_order_id
       where o.client_request_id='e2e-flota-1'`) === '50000',
  sql(`select i.unit_price_cents::text from work_order_items i
       join work_orders o on o.id = i.work_order_id
       where o.client_request_id='e2e-flota-1'`));

check('la orden queda sellada con su flotilla para facturarla luego',
  sql(`select count(*) from work_orders o join fleets f on f.id = o.fleet_id
       where o.client_request_id='e2e-flota-1' and f.name='Transporte E2E SRL'`) === '1');

// ======================================================= Nómina
console.log('\n[9] Personal — sueldo, adelanto y nómina');

// El sueldo NO se puede tocar por la vía directa: lo prueba el guardia de 0030.
await go(page, /^Personal/, /^Nómina/);
await page.getByRole('button', { name: /Fijar sueldo/ }).first().click();
await page.waitForTimeout(600);
await page.getByLabel('Modalidad').selectOption('mensual');
await page.getByLabel('Sueldo mensual').fill('30000');
await page.getByRole('button', { name: /Guardar sueldo/ }).click();
await page.waitForTimeout(2200);

check('el sueldo mensual se guardó en centavos por la vía correcta',
  sql("select count(*) from profiles where payroll_type='mensual' and base_salary_cents=3000000") === '1',
  sql("select coalesce((select payroll_type || '/' || base_salary_cents from profiles where payroll_type='mensual'),'(ninguno)')"));

// Un UPDATE directo sobre la ficha lo rechaza la base, aunque venga del API.
check('el guardia rechaza cambiar el sueldo con un UPDATE directo',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
           set role authenticated;
           update public.profiles set base_salary_cents = 99999999
            where id = '33333333-3333-3333-3333-333333333333';`);
      return false;
    } catch { return true; }
  })());

// Adelanto: sale de la gaveta.
const cashPreAdvance = Number(sql("select expected_cash_cents from cash_sessions where status='open'"));
await page.getByRole('button', { name: /Dar adelanto/ }).click();
await page.waitForTimeout(600);
await page.getByLabel('Empleado').selectOption({ index: 1 });
await page.getByLabel('Importe').fill('500');
await page.getByRole('button', { name: /Entregar adelanto/ }).click();
await page.waitForTimeout(2200);

check('el adelanto salió de la caja en la misma operación',
  Number(sql("select expected_cash_cents from cash_sessions where status='open'")) === cashPreAdvance - 50000,
  `${cashPreAdvance} → ${sql("select expected_cash_cents from cash_sessions where status='open'")}`);

// Nómina del periodo: calcula, y el adelanto aparece descontado.
await page.getByRole('button', { name: /Abrir nómina/ }).click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: /^Calcular$/ }).click();
await page.waitForTimeout(2600);

check('la nómina nace en borrador con sus partidas',
  sql("select status from payroll_periods limit 1") === 'borrador',
  sql("select coalesce((select status::text from payroll_periods limit 1),'(ninguna)')"));

check('el adelanto entregado se descontó en la partida',
  sql("select coalesce(sum(advances_cents),0) from payroll_items") === '50000',
  sql("select coalesce(sum(advances_cents),0)::text from payroll_items"));

check('el neto del periodo cuadra con la suma de sus partidas',
  sql(`select (p.net_cents = (select coalesce(sum(i.net_cents),0)
         from payroll_items i where i.period_id = p.id))::text
       from payroll_periods p limit 1`) === 'true');

// ======================================================= Sucursales
console.log('\n[10] Sucursales — alta y alcance del personal');
await go(page, /^Configuración/, /^Sucursales/);

await page.getByRole('button', { name: /Nueva sucursal/ }).click();
await page.waitForTimeout(600);
await page.getByLabel('Nombre *').fill('Sucursal Autopista E2E');
await page.getByLabel('Dirección').fill('Km 12');
await page.getByRole('button', { name: /Crear sucursal/ }).click();
await page.waitForTimeout(2200);

check('la sucursal se creó activa y no principal',
  sql("select (is_active and not is_main)::text from branches where name='Sucursal Autopista E2E'") === 'true',
  sql("select coalesce((select (is_active and not is_main)::text from branches where name='Sucursal Autopista E2E'),'(ninguna)')"));

// El alcance del cajero: de «todas» a una sola sucursal.
await page.getByRole('button', { name: /Cambiar alcance/ }).first().click();
await page.waitForTimeout(600);
await page.getByLabel(/Qué puede ver/).selectOption('sucursal');
await page.getByLabel('Sucursal').selectOption({ label: 'Sucursal Autopista E2E' });
await page.getByRole('button', { name: /Guardar alcance/ }).click();
await page.waitForTimeout(2200);

check('el alcance quedó limitado a la sucursal elegida',
  sql(`select count(*) from profiles p join branches b on b.id = p.branch_id
       where p.branch_scope='sucursal' and b.name='Sucursal Autopista E2E'`) === '1',
  sql("select count(*)::text from profiles where branch_scope='sucursal'"));

// La frontera es de la base: ni el API la salta.
check('el guardia rechaza cambiar el alcance con un UPDATE directo',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
           set role authenticated;
           update public.profiles set branch_scope = 'todas'
            where id = '33333333-3333-3333-3333-333333333333';`);
      return false;
    } catch { return true; }
  })());

// La frontera es real: el mismo dato, visto por quien quedó limitado, desaparece.
const limitado = sql("select id::text from profiles where branch_scope='sucursal' limit 1");
const ordenesTotales = Number(sql('select count(*) from work_orders'));
// Varias sentencias en un solo psql devuelven varias líneas: la que interesa
// es la última, la del SELECT.
const ultimaLinea = (out) => out.split('\n').filter(l => l.trim()).pop() ?? '';
const ordenesVistas = Number(ultimaLinea(sql(`
  select set_config('request.jwt.claim.sub', '${limitado}', false);
  set role authenticated;
  select count(*) from public.work_orders;`)));

check('quien quedó limitado a otra sucursal deja de ver las órdenes de la principal',
  ordenesTotales > 0 && ordenesVistas === 0,
  `${ordenesVistas} visibles de ${ordenesTotales} existentes`);

// ======================================================= Descuentos
console.log('\n[11] Descuentos — promoción con reglas y techo del manual');
await go(page, /^Ventas/, /^Descuentos/);

await page.getByRole('button', { name: /Nueva promoción/ }).click();
await page.waitForTimeout(600);
await page.getByLabel('Código *').fill('E2E15');
await page.getByLabel('Nombre *').fill('Quince por ciento');
await page.getByLabel('Porcentaje (%)').fill('15');
await page.getByRole('button', { name: /Crear promoción/ }).click();
await page.waitForTimeout(2200);

check('la promoción se guardó con su porcentaje en puntos base',
  sql("select value_bps::text from promotions where code='E2E15'") === '1500',
  sql("select coalesce((select value_bps::text from promotions where code='E2E15'),'(ninguna)')"));

check('la promoción nace activa y sin usos',
  sql("select (is_active and uses_count = 0)::text from promotions where code='E2E15'") === 'true');

// Lo que de verdad importa: el importe lo pone el servidor, no la pantalla.
// Se emite una venta con el código y se comprueba el descuento resultante.
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'e2e-promo-1',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round((price_cents * 0.85) * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, null, 'Consumidor Final', null, 'PR0001', null, null, 'E2E15');
`);

const precioSedan = Number(sql(`select price_cents from service_prices
  where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'`));

check('el servidor calculó el 15 % sobre el precio de catálogo',
  Number(sql("select discount_cents from invoices where client_request_id='e2e-promo-1'"))
    === Math.round(precioSedan * 0.15),
  `${sql("select discount_cents from invoices where client_request_id='e2e-promo-1'")} de ${precioSedan}`);

check('el canje quedó registrado y el contador subió',
  sql("select uses_count::text from promotions where code='E2E15'") === '1'
  && sql(`select count(*) from promotion_redemptions r join invoices i on i.id = r.invoice_id
          where i.client_request_id='e2e-promo-1'`) === '1');

// El techo del descuento manual: se baja al 10 % y el cajero deja de poder.
sql("update public.companies set max_manual_discount_bps = 1000;");

check('con techo puesto, un cajero no puede rebajar la factura a voluntad',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
           set role authenticated;
           select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'e2e-abuso',
             jsonb_build_array(jsonb_build_object('item_type','service',
               'service_id','44444444-4444-4444-4444-444444444444','name','Lavado',
               'quantity',1,'discount_cents',${precioSedan - 100},'is_membego_covered',false)),
             jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',118)),
             'sedan', null, null, 'Consumidor Final', null, 'AB0001', null, null);`);
      return false;
    } catch { return true; }
  })());

sql("update public.companies set max_manual_discount_bps = 10000;");

// ======================================================= Avisos
console.log('\n[12] Avisos — bandeja que se llena sola');

// Un producto bajo mínimo: se sube el mínimo, porque la existencia la protege
// el guardia del kardex.
sql("update public.products set min_stock = greatest(stock + 1, 5) where code='AR1';");

await go(page, /^Inicio/, /^Avisos/);
await page.getByRole('button', { name: /Buscar avisos/ }).click();
await page.waitForTimeout(2600);

check('el barrido encoló el aviso de inventario bajo mínimo',
  sql("select count(*) from notifications where kind='stock_bajo' and status='pendiente'") === '1',
  sql("select count(*)::text from notifications where kind='stock_bajo'"));

// Lo que hace usable la bandeja: repetir el barrido no la llena de copias.
await page.getByRole('button', { name: /Buscar avisos/ }).click();
await page.waitForTimeout(2600);

check('repetir el barrido no duplica el aviso',
  sql("select count(*) from notifications where kind='stock_bajo'") === '1');

check('la pantalla anuncia que no hay nada nuevo',
  await page.getByText(/Todo al día/).isVisible().catch(() => false));

// El aviso al cliente lo genera la base sola, al quedar lista la orden.
// Se hace con el propietario: al cajero se le limitó el alcance a otra sucursal
// en el bloque anterior, y la política de sucursal —correctamente— lo frena.
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  select public.create_work_order('22222222-2222-2222-2222-222222222222'::uuid,'e2e-aviso-1',
    'AV9999','sedan',
    jsonb_build_array(jsonb_build_object('service_id','44444444-4444-4444-4444-444444444444',
      'name','Lavado','quantity',1,'discount_cents',0,'is_membego_covered',false)),
    'Doña E2E', null, '809-555-0123');
`);
sql(`
  -- La única bahía quedó en mantenimiento en el bloque [6]: hace falta una libre.
  insert into public.bays (company_id, branch_id, name, type, status) values
    ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
     'Bahía Avisos','lavado','disponible');
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  select public.advance_work_order(
    (select id from work_orders where client_request_id='e2e-aviso-1'), 'en_espera');
  select public.advance_work_order(
    (select id from work_orders where client_request_id='e2e-aviso-1'), 'en_proceso',
    (select id from bays where name='Bahía Avisos'));
  select public.advance_work_order(
    (select id from work_orders where client_request_id='e2e-aviso-1'), 'listo');
`);

check('al quedar listo el vehículo, el aviso al cliente se encola solo',
  sql(`select count(*) from notifications n join work_orders o on o.id = n.work_order_id
       where o.client_request_id='e2e-aviso-1' and n.kind='orden_lista'
         and n.channel='whatsapp' and n.recipient_phone='809-555-0123'`) === '1');

// Marcar como enviado lo saca de lo pendiente, y sella quién y cuándo.
await go(page, /^Operaciones/, /^Órdenes/);
await go(page, /^Inicio/, /^Avisos/);
await page.waitForTimeout(1800);
await page.getByRole('button', { name: /Marcar como enviado/ }).first().click();
await page.waitForTimeout(2200);

check('marcar el aviso sella la hora y lo saca de lo pendiente',
  sql("select count(*) from notifications where status='enviado' and sent_at is not null") === '1',
  sql("select count(*)::text from notifications where status='enviado'"));

// ============================================ Los tres que decían «PRONTO»
console.log('\n[13] Notas de crédito, Fiscal y Usuarios');

// --- Notas de crédito PARCIALES: se acredita 1 de 3, la factura sigue viva.
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'e2e-nc-1',
    jsonb_build_array(jsonb_build_object('item_type','product',
      'product_id','55555555-5555-5555-5555-555555555555','name','Aromatizante',
      'quantity',3,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round(price_cents * 3 * 1.18)::bigint from products
        where code='AR1'))),
    'sedan', null, null, 'Cliente NC E2E', null, 'NCE001', null, null);
`);

// La existencia ANTES de acreditar. Se mide el movimiento, no un número
// absoluto: lo que esta prueba afirma es que la nota devuelve una unidad al
// inventario, y eso no debería depender de cuánto ajustó una prueba anterior
// cincuenta líneas más arriba. Con el número fijo, tocar cualquier otra prueba
// rompía ésta sin que nada estuviera mal.
const stockAntesNC = Number(sql("select stock from products where code='AR1'"));

await go(page, /^Facturación/, /^Notas de crédito/);
await page.getByRole('button', { name: /Emitir nota/ }).click();
await page.waitForTimeout(600);
await page.getByLabel(/Buscar factura/).fill('Cliente NC E2E');
await page.waitForTimeout(1400);
await page.getByRole('button', { name: /Cliente NC E2E/ }).click();
await page.waitForTimeout(700);
await page.getByLabel(/Unidades a acreditar de Aromatizante/).fill('1');
await page.getByLabel('Motivo *').fill('Se entregó uno de menos');
await page.getByRole('button', { name: /Emitir por/ }).click();
await page.waitForTimeout(2600);

const stockNC = Number(sql("select stock from products where code='AR1'"));
check('la nota parcial acredita solo una unidad y deja viva la factura',
  sql(`select (not is_annulled and credited_cents = 29500)::text
       from invoices where client_request_id='e2e-nc-1'`) === 'true',
  sql("select credited_cents::text from invoices where client_request_id='e2e-nc-1'"));

check('la línea recuerda lo acreditado y el inventario volvió por una unidad',
  sql(`select i.credited_quantity::text from invoice_items i
       join invoices f on f.id = i.invoice_id
       where f.client_request_id='e2e-nc-1'`) === '1' && stockNC === stockAntesNC + 1,
  `stock ${stockAntesNC} → ${stockNC}`);

// --- Fiscal: cargar un rango NCF y verlo vigente.
await go(page, /^Facturación/, /^Fiscal/);
await page.getByRole('button', { name: /Cargar rango/ }).click();
await page.waitForTimeout(600);
await page.getByLabel('Tipo de comprobante').selectOption('B01');
await page.getByLabel('Desde').fill('500');
await page.getByLabel('Hasta', { exact: true }).fill('900');
await page.getByLabel('Autorizado hasta').fill('2030-12-31');
await page.getByRole('dialog').getByRole('button', { name: /Cargar rango$/ }).click();
await page.waitForTimeout(2200);

check('el rango NCF se cargó con su correlativo en el inicio',
  sql("select (range_start || '/' || next_value || '/' || range_end) from ncf_sequences where ncf_type='B01'") === '500/500/900',
  sql("select coalesce((select range_start::text from ncf_sequences where ncf_type='B01'),'(ninguno)')"));

// --- Usuarios y roles: cambiar el rol de otra persona.
await go(page, /^Configuración/, /^Usuarios/);
await page.waitForTimeout(1200);
await page.getByLabel(/Rol de Cajero E2E/).selectOption('supervisor');
await page.waitForTimeout(2200);

check('el cambio de rol se guardó',
  sql("select role::text from profiles where full_name='Cajero E2E'") === 'supervisor',
  sql("select role::text from profiles where full_name='Cajero E2E'"));

// --- Poner el nombre a una ficha que llegó en blanco.
//
// Quien entra por el enlace de Membego llega SIN nombre —el token trae correo,
// rol y empresa, nunca cómo se llama— y hasta ahora no había forma de
// arreglarlo desde ninguna pantalla: `full_name` solo se escribía al dar de
// alta a mano. Se prueba por la interfaz porque lo que faltaba era justamente
// el botón; la base ya lo permitía.
sql(`update public.profiles set full_name = '' where id='33333333-3333-3333-3333-333333333333';`);
await go(page, /^Configuración/, /^Impresión/);
await go(page, /^Configuración/, /^Usuarios/);

check('una ficha sin nombre se ve como «(sin nombre)», no como un hueco',
  (await page.getByText('(sin nombre)').count()) > 0);

await page.getByRole('button', { name: /Editar la ficha de cajero@example\.com/i }).click();
await page.waitForTimeout(600);
await page.getByLabel(/Nombre completo/).fill('Cajero Con Nombre E2E');
await page.getByLabel(/Teléfono/).fill('809-555-4321');
await page.getByRole('button', { name: 'Guardar ficha' }).click();
await page.waitForTimeout(2200);

check('el nombre puesto desde la pantalla se guardó',
  sql("select full_name from profiles where id='33333333-3333-3333-3333-333333333333'")
    === 'Cajero Con Nombre E2E',
  sql("select coalesce(nullif(full_name,''),'(vacío)') from profiles where id='33333333-3333-3333-3333-333333333333'"));

check('y el teléfono también',
  sql("select coalesce(phone,'(nulo)') from profiles where id='33333333-3333-3333-3333-333333333333'")
    === '809-555-4321');

check('el correo NO se edita aquí: sigue siendo la llave del acceso',
  (await page.getByRole('textbox', { name: /Correo/i }).count()) === 0);

// Se devuelve el nombre que esperan las comprobaciones de más abajo.
sql(`update public.profiles set full_name = 'Cajero E2E' where id='33333333-3333-3333-3333-333333333333';`);

// La base impide ascenderse a uno mismo, aunque se llame al API directamente.
check('nadie se asciende a sí mismo, ni el propietario',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
           set role authenticated;
           update public.profiles set role='superadmin'
            where id='66666666-6666-6666-6666-666666666666';`);
      // RLS filtra en silencio: si no lanzó, el rol NO debe haber cambiado.
      return sql("select role::text from profiles where full_name='Dueño E2E'") === 'propietario';
    } catch { return true; }
  })());


// --- [14] Importar y exportar: el ensayo enseña qué pasará y no escribe nada.
await go(page, /^Clientes/, /^Clientes/);
await page.waitForTimeout(1200);

const clientesAntes = Number(sql("select count(*) from customers"));

// Un archivo con tres filas: una nueva, una repetida (mismo teléfono que la
// primera, escrito distinto) y una sin nombre, que debe caer sola.
const csv = [
  'Nombre,Apellido,Teléfono,Correo',
  'Ramona,Ventura,809-777-1234,ramona@ejemplo.com',
  'Ramona Ventura,,1-809-777-1234,',
  ',,809-777-9999,'   // sin nombre NI apellido: esta es la que debe caer
].join('\r\n');

await page.getByRole('button', { name: /^Importar/ }).click();
await page.getByRole('dialog').waitFor();
await page.locator('#import-file').setInputFiles({
  name: 'clientes.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8')
});
await page.waitForTimeout(400);
await page.getByRole('button', { name: /Previsualizar/ }).click();
await page.waitForTimeout(2000);

check('la previsualización NO escribió nada todavía',
  Number(sql("select count(*) from customers")) === clientesAntes,
  `antes ${clientesAntes}, ahora ${sql("select count(*) from customers")}`);

const dialogo = page.getByRole('dialog');
check('la previsualización avisa de que no ha guardado nada',
  (await dialogo.getByText(/todavía no se ha guardado nada/i).count()) > 0);
check('la previsualización clasifica las tres filas',
  (await dialogo.getByText('crear', { exact: true }).count()) === 1
  && (await dialogo.getByText('error', { exact: true }).count()) === 1);

// Ahora sí: aplicar.
await dialogo.getByRole('button', { name: /Aplicar esta importación/ }).click();
await page.waitForTimeout(2500);

check('al aplicar entra UNA sola clienta, no dos',
  Number(sql("select count(*) from customers")) === clientesAntes + 1,
  `${clientesAntes} → ${sql("select count(*) from customers")}`);
check('el mismo teléfono con el 1 delante no duplicó a Ramona',
  sql("select count(*) from customers where name='Ramona Ventura'") === '1');
check('el teléfono quedó normalizado a formato dominicano',
  sql("select phone from customers where name='Ramona Ventura'") === '809-777-1234',
  sql("select phone from customers where name='Ramona Ventura'"));
check('la fila sin nombre ni apellido no entró',
  sql("select count(*) from customers where phone like '%777-9999%'") === '0');
check('la importación quedó en la bitácora',
  sql("select count(*) from audit_logs where action='IMPORTAR'") === '1');

// Un cajero no puede importar ni llamando al API directamente.
check('un cajero no importa, aunque se salte la pantalla',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',false);
           set role authenticated;
           select public.import_batch('clientes',
             jsonb_build_array(jsonb_build_object('nombre','Pirata')), true);`);
      return false;
    } catch { return true; }
  })());


// El diálogo de importar sigue abierto tras aplicar: se cierra antes de seguir,
// o su capa tapa los clics de todo lo que venga después.
await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).last().click();
await page.waitForTimeout(600);

// --- [15] Procedencia: de dónde vino el cliente, y que no se pueda reescribir.
sql(`insert into public.customers (company_id, branch_id, name, phone, membego_customer_id)
     values ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
             'Vino De Membego','809-700-0001','MG-E2E-1');`);

await go(page, /^Clientes/, /^Clientes/);
await page.waitForTimeout(1500);

check('la base sella la procedencia de quien llega por Membego',
  sql("select origin::text from customers where name='Vino De Membego'") === 'membego');
check('y el que registró el car wash queda como propio',
  sql("select origin::text from customers where name='Ramona Ventura'") === 'carwash');

// El filtro pregunta al servidor: el contador tiene que ser el de la base.
await page.getByRole('button', { name: 'De Membego', exact: true }).click();
await page.waitForTimeout(1800);

const deMembego = Number(sql("select count(*) from customers where origin='membego'"));
check('el filtro «De Membego» trae exactamente los de Membego',
  (await page.getByRole('row', { name: /Vino De Membego/ }).count()) === 1
  && (await page.getByRole('row', { name: /Ramona Ventura/ }).count()) === 0,
  `en la base hay ${deMembego}`);

await page.getByRole('button', { name: 'Del car wash', exact: true }).click();
await page.waitForTimeout(1800);
check('y «Del car wash» deja fuera a los de Membego',
  (await page.getByRole('row', { name: /Vino De Membego/ }).count()) === 0);

// Vincular después a Membego NO cambia de dónde vino: es lo que hace fiable la
// atribución de ventas entre los dos canales.
sql(`update public.customers set membego_customer_id='MG-E2E-TARDIO'
      where name='Ramona Ventura';`);
check('vincular a Membego un cliente propio no lo transfiere de canal',
  sql("select origin::text from customers where name='Ramona Ventura'") === 'carwash');

check('la procedencia no se reescribe ni llamando al API directamente',
  (() => {
    try {
      sql(`select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
           set role authenticated;
           update public.customers set origin='membego' where name='Ramona Ventura';`);
      return false;
    } catch { return true; }
  })());


// --- [16] Modo día y modo noche.
// El tema dejó de vivir en la barra superior: es una preferencia que se elige
// una vez, y ahora está donde están los ajustes.
await go(page, /^Configuración/, /^Apariencia/);

check('el tema se elige desde Configuración › Apariencia',
  await page.getByRole('radiogroup', { name: 'Tema de la interfaz' }).isVisible().catch(() => false));
check('la barra superior ya no lleva el selector de tema',
  (await page.locator('header').getByRole('button', { name: /Modo noche|Como el sistema/ }).count()) === 0);
check('la barra superior conserva la salida a Membego',
  await page.locator('header').getByRole('button', { name: /Ir a Membego/ }).isVisible().catch(() => false));

// La miga ya no repite lo que dice la pestaña activa dos centímetros más abajo.
const miga = await page.getByRole('navigation', { name: 'Ruta de navegación' }).innerText();
check('la miga no repite el submódulo cuando hay pestañas',
  !miga.includes('Apariencia') && miga.includes('Configuración'),
  miga.replace(/\n/g, ' '));

// (El caso sin pestañas —cuando los permisos dejan un solo submódulo visible—
//  sí escribe el submódulo en la miga; no se ensaya aquí porque con este
//  usuario todos los módulos tienen más de uno.)

const fondo = () => page.evaluate(() =>
  getComputedStyle(document.body).backgroundColor);

// El navegador de ensayo arranca con preferencia de sistema CLARA, así que la
// noche hay que pedirla: dar por supuesto el punto de partida haría que la
// comparación de abajo pasara sin comparar nada.
await page.getByRole('radio', { name: 'Noche' }).click();
await page.waitForTimeout(600);
const fondoNoche = await fondo();

await page.getByRole('radio', { name: 'Día' }).click();
await page.waitForTimeout(600);
const fondoDia = await fondo();

check('el modo día cambia el lienzo de verdad',
  fondoDia !== fondoNoche, `${fondoNoche} → ${fondoDia}`);

// El de día tiene que ser CLARO y el de noche OSCURO: que cambie no basta.
// Desde la paleta b0 los colores se declaran en oklch y el navegador los
// serializa tal cual, así que se leen ambos formatos: en oklch la L ya ES la
// claridad perceptual; en rgb se calcula la luminancia relativa.
const luminancia = (color) => {
  const ok = color.match(/^oklch\(\s*([\d.]+%?)/);
  if (ok) return ok[1].endsWith('%') ? parseFloat(ok[1]) / 100 : parseFloat(ok[1]);
  const [r, g, b] = color.match(/\d+/g).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};
check('de día el fondo es claro y de noche oscuro',
  luminancia(fondoDia) > 0.8 && luminancia(fondoNoche) < 0.2,
  `día ${luminancia(fondoDia).toFixed(2)} · noche ${luminancia(fondoNoche).toFixed(2)}`);

check('el atributo del tema queda puesto en la raíz',
  (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light');

// La elección sobrevive a recargar: si no, el cajero la repite cada mañana.
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
check('la preferencia se recuerda al recargar',
  (await fondo()) === fondoDia, await fondo());

// «Como el sistema» quita el atributo para que mande el sistema operativo.
await page.getByRole('radio', { name: 'Como el sistema' }).click();
await page.waitForTimeout(600);
check('«como el sistema» devuelve la decisión al sistema operativo',
  (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === null);

// El ticket se imprime en papel: su blanco NO sigue al tema.
await page.getByRole('radio', { name: 'Noche' }).click();
await page.waitForTimeout(600);
check('el modo noche vuelve a oscurecer',
  luminancia(await fondo()) < 0.2, await fondo());

// =========================================================================
console.log('\n[16] Reporte de ventas: el detalle detrás de las cantidades');
// =========================================================================
//
// La queja era: «si dice que hay dos lavados básicos y le doy a imprimir, me
// debe aparecer el detalle de esos dos lavados y quién los facturó». Se montan
// DOS facturas del mismo servicio para que el resumen diga «2» y el papel tenga
// algo que desglosar.
// Factura el DUEÑO y no el cajero: una prueba anterior de esta misma suite le
// cambió el rol a supervisor, y un supervisor no emite facturas (la RLS de
// `invoices` no lo incluye, igual que el permiso `issueInvoice`). Lo que se
// comprueba aquí es que el papel diga quién facturó, no cuál de los dos fue.
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'e2e-det-1',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado Completo',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round(price_cents * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, null, 'Cliente Detalle Uno', null, 'DET001', null, null);
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'e2e-det-2',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado Completo',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round(price_cents * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, null, 'Cliente Detalle Dos', null, 'DET002', null, null);
`);

await go(page, /^Reportes/, /^Ventas/);
await page.waitForTimeout(2500);
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });

check('«Detallado» viene marcado por defecto, sin tener que pedirlo',
  (await page.getByRole('button', { name: 'Detallado' }).getAttribute('aria-pressed')) === 'true');

await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3500);

check('imprimir en detalle llega a disparar la impresión',
  (await page.evaluate(() => window.__imprimio)) === 1);

const papel = await page.locator('.print-report').innerText();

check('el papel ya no se queda en la cantidad: trae el detalle de cada venta',
  papel.includes('Detalle de cada venta'));
check('y nombra CADA una de las dos ventas por su factura',
  papel.includes('DET001') && papel.includes('DET002'),
  `DET001=${papel.includes('DET001')} DET002=${papel.includes('DET002')}`);
check('con el vehículo o el cliente de cada una',
  papel.includes('Cliente Detalle Uno') && papel.includes('Cliente Detalle Dos'));
// Esta comprobación se acotó a la SECCIÓN de detalle a propósito. Escrita
// contra el papel entero pasaba igual con el detalle apagado, porque «Dueño
// E2E» también aparece en el resumen «Ventas por cajero»: comprobaba que el
// nombre existe en algún sitio, no que acompañe a cada venta.
const soloDetalle = papel.slice(papel.indexOf('Detalle de cada venta'));
check('y QUIÉN las facturó, junto a cada venta y no solo en el resumen',
  soloDetalle.includes('Facturó') && soloDetalle.includes('Dueño E2E'),
  `sección de detalle: ${soloDetalle.length} caracteres`);
check('el papel avisa de que los importes van sin ITBIS, para que nadie reste mal',
  papel.includes('sin ITBIS'));

// Y el otro modo: quien quiera el resumen corto lo tiene.
await page.getByRole('button', { name: 'Solo cantidades' }).click();
await page.waitForTimeout(400);
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(1500);

const papelCorto = await page.locator('.print-report').innerText();
check('en «solo cantidades» el detalle NO sale',
  !papelCorto.includes('Detalle de cada venta'));
check('pero el resumen por servicio sigue ahí',
  papelCorto.includes('Ventas por servicio'));

// La misma nota, con la empresa vendiendo con el ITBIS DENTRO del precio.
//
// El papel decía «sin ITBIS» siempre, vendiera la empresa como vendiera. Con el
// impuesto incluido era falso, y quien cuadraba el reporte le sumaba un 18 %
// que ya estaba dentro. La comprobación de arriba sola no lo habría visto: en
// este ensayo el impuesto va aparte, que es justo el caso en que la frase
// fija acertaba.
sql('update companies set prices_include_tax = true');
await page.reload();
await page.waitForTimeout(2500);
await go(page, /^Reportes/, /^Ventas/);
await page.waitForTimeout(2500);
await page.evaluate(() => { window.print = () => {}; });
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3500);

const papelIncluido = await page.locator('.print-report').innerText();
check('con el ITBIS incluido en el precio, el papel NO dice que van sin ITBIS',
  papelIncluido.includes('Detalle de cada venta') && !papelIncluido.includes('sin ITBIS'));
check('y dice que el impuesto ya va dentro del importe',
  papelIncluido.includes('Ya llevan el ITBIS dentro'));

// Se deja como estaba: lo que sigue se escribió con el impuesto aparte.
sql('update companies set prices_include_tax = false');
await page.reload();
await page.waitForTimeout(2500);

// =========================================================================
console.log('\n[17] Cierre de caja: el detalle detrás del descuadre');
// =========================================================================
//
// El cierre impreso llevaba solo el arqueo. Un descuadre se VEÍA —«faltan
// 500»— pero no se podía rastrear: el movimiento que lo explica estaba en la
// pantalla y no en el papel que se archiva.
await go(page, /^Caja/, /^Caja actual/);
await page.waitForTimeout(2500);

const sesionesCaja = page.locator('table:has(caption:text-is("Histórico de cajas")) tbody tr');
const hayCajas = await sesionesCaja.count();
check('el histórico de cajas trae al menos una sesión que revisar',
  hayCajas > 0, `${hayCajas} sesión(es)`);

if (hayCajas > 0) {
  await sesionesCaja.first().click();
  await page.waitForTimeout(2000);
  await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });

  check('el cierre de caja también viene en «Detallado» por defecto',
    (await page.getByRole('button', { name: 'Detallado' }).getAttribute('aria-pressed')) === 'true');

  await page.getByRole('button', { name: /^Imprimir/ }).click();
  await page.waitForTimeout(1500);
  check('imprimir el cierre dispara la impresión',
    (await page.evaluate(() => window.__imprimio)) === 1);

  const papelCaja = await page.locator('.print-report').innerText();
  check('el cierre impreso ya no se queda en el arqueo: trae los movimientos',
    papelCaja.includes('Movimientos de la caja'));

  // Acotado a la sección de movimientos: «Registró» solo existe en esa tabla,
  // así que buscarlo en el papel entero no distinguiría un cierre con detalle
  // de uno sin él.
  const soloMovs = papelCaja.slice(papelCaja.indexOf('Movimientos de la caja'));
  check('cada movimiento dice de qué factura salió y quién lo anotó',
    soloMovs.includes('Factura') && soloMovs.includes('Registró'),
    `sección: ${soloMovs.length} caracteres`);
  check('el papel avisa de que el neto incluye todos los métodos, no solo la gaveta',
    papelCaja.includes('pasa por la gaveta'));

  // Y el modo corto sigue existiendo para quien solo quiere el arqueo.
  await page.getByRole('button', { name: 'Solo totales' }).click();
  await page.waitForTimeout(400);
  const papelCorto2 = await page.locator('.print-report').innerText();
  check('en «solo totales» los movimientos NO salen',
    !papelCorto2.includes('Movimientos de la caja'));
  check('pero el arqueo sigue completo',
    papelCorto2.includes('Efectivo esperado') && papelCorto2.includes('Diferencia'));
}

// =========================================================================
console.log('\n[18] Rentabilidad: qué hay detrás de un margen');
// =========================================================================
//
// La pantalla ya avisa de cuántos servicios se vendieron por debajo de su
// costo, pero el papel no daba NADA con qué averiguar por qué. Un aviso sin el
// detrás es una alarma que no se puede atender.
// El panel de la caja sigue abierto del paso anterior y su fondo intercepta
// los clics. Se cierra con Escape, igual que haría el usuario.
await page.keyboard.press('Escape');
await page.waitForTimeout(600);

await go(page, /^Reportes/, /^Rentabilidad/);
await page.waitForTimeout(2500);
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });

check('Rentabilidad también viene en «Detallado» por defecto',
  (await page.getByRole('button', { name: 'Detallado' }).getAttribute('aria-pressed')) === 'true');

await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3500);

check('imprimir Rentabilidad en detalle dispara la impresión',
  (await page.evaluate(() => window.__imprimio)) === 1);

const papelRent = await page.locator('.print-report').innerText();
check('el papel trae el detalle por servicio, no solo el margen',
  papelRent.includes('Detalle por servicio'));

// Acotado a la sección de detalle: «Lavado Completo» y los importes también
// salen en el resumen de arriba, así que buscarlos en el papel entero no
// distinguiría un reporte con detalle de uno sin él.
const soloRent = papelRent.slice(papelRent.indexOf('Detalle por servicio'));
check('bajo cada servicio salen sus ventas, con factura y quién cobró',
  soloRent.includes('Facturó') && (soloRent.includes('DET001') || soloRent.includes('DET002')),
  `sección: ${soloRent.length} caracteres`);

// Lo que NO se hace, y es una decisión: no se mezclan en una fila.
check('el papel explica por qué ventas, insumos y comisiones van por separado',
  papelRent.includes('no se reparten entre cada venta'));

await page.getByRole('button', { name: 'Solo totales' }).click();
await page.waitForTimeout(400);
const rentCorto = await page.locator('.print-report').innerText();
check('en «solo totales» el detalle por servicio NO sale',
  !rentCorto.includes('Detalle por servicio'));
check('pero la cascada y el margen por servicio siguen',
  rentCorto.includes('Resultado operativo estimado') && rentCorto.includes('Margen por servicio'));

await browser.close();

const failed = results.filter(r => !r.pass);
console.log(`\n${'='.repeat(62)}`);
console.log(`RESULTADO: ${results.length - failed.length}/${results.length} comprobaciones pasan`);
if (failed.length) { console.log('\nFALLOS:'); failed.forEach(f => console.log(`  - ${f.name}`)); process.exit(1); }
