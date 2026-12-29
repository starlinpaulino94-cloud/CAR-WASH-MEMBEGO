/**
 * Ensayo de extremo a extremo de las respuestas que llegan TARDE.
 *
 * La avería que cubre: se cambia un filtro dos veces seguidas y la respuesta de
 * la primera consulta llega después de la segunda. La pantalla se quedaba con
 * los datos viejos mientras el filtro marcaba lo nuevo («Ventas» marcado y en
 * la tabla, ajustes).
 *
 * En local el servidor contesta en milisegundos y en orden, así que el fallo no
 * se ve nunca. Aquí se provoca: la consulta del PRIMER filtro se retiene un par
 * de segundos y la del segundo pasa sin demora.
 *
 *   1. Kardex: «Ajustes» (lento) y enseguida «Ventas».
 *   2. Kardex: cambiar de filtro estando en la página 2 pide UNA sola vez.
 *   3. Facturas: «Anuladas» (lento) y enseguida «Facturas».
 *
 * Mismo montaje que el resto de suites (reset.sh + PostgREST + proxy + preview).
 */

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL = 'http://127.0.0.1:4174/';
const ESPERA_LENTA = 2500;
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`  ${pass ? 'PASA ' : 'FALLA'}  ${name}${detail ? `  [${detail}]` : ''}`);
};

const sql = (q) =>
  execFileSync('psql', ['-h', process.env.PGHOST ?? '/tmp', '-p', process.env.PGPORT ?? '5433',
    '-U', process.env.PGUSER ?? 'postgres', '-d', 'membego_e2e', '-tA', '-c', q])
    .toString().trim();

const factura = (clave, cliente, placa) => `
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'${clave}',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado Completo',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round(price_cents * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, null, '${cliente}', null, '${placa}', null, null);`;

// Dos facturas de hoy, una vigente y una anulada; y movimientos de inventario:
// treinta ajustes (para que haya página 2) y dos ventas.
sql(`
  -- Anular exige una caja abierta donde anotar la devolución.
  insert into public.cash_sessions (company_id, branch_id, cashier_id, initial_amount_cents)
  values ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
          '33333333-3333-3333-3333-333333333333', 500000);
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  ${factura('e2e-rt-1', 'Cliente Vigente Tardio', 'VIG001')}
  ${factura('e2e-rt-2', 'Cliente Anulado Tardio', 'ANU001')}
  select public.annul_invoice((select id from public.invoices where customer_name = 'Cliente Anulado Tardio'),
    'Prueba de respuestas tardías', 'e2e-rt-anula');
  reset role;
  insert into public.inventory_movements
    (company_id, branch_id, product_id, kind, qty_change, qty_before, qty_after, reason, created_by)
  select '11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
         '55555555-5555-5555-5555-555555555555', k.kind::app.inventory_movement_kind, k.cambio, 50, 50 + k.cambio,
         k.motivo, '66666666-6666-6666-6666-666666666666'
  from (
    select 'ajuste' as kind, 1 as cambio, 'RT ajuste ' || g as motivo from generate_series(1, 30) g
    union all
    select 'venta', -1, 'RT venta ' || g from generate_series(1, 2) g
  ) k;
`);

const CHROMIUM = process.env.E2E_CHROMIUM ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const browser = await chromium.launch(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {});
const ctx = await browser.newContext({ locale: 'es-DO', timezoneId: 'America/Santo_Domingo' });
const page = await ctx.newPage();

await page.goto(URL, { waitUntil: 'networkidle' });
await page.getByLabel('Correo electrónico').fill('dueno@example.com');
await page.getByLabel('Contraseña').fill('clave-de-prueba');
await page.getByRole('button', { name: /Entrar/ }).click();
await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Inicio/ }).waitFor({ timeout: 15000 });

const go = async (modulo, submodulo) => {
  await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: modulo }).click();
  await page.locator('nav[aria-label="Submódulos"]').getByRole('link', { name: submodulo }).click();
  await page.waitForTimeout(1500);
};
const chip = (nombre) => page.locator('main').getByRole('button', { name: nombre, exact: true });
const cuerpoDe = (req) => { try { return JSON.parse(req.postData() ?? '{}'); } catch { return {}; } };

/** Retiene las consultas que `esLenta` reconozca. Devuelve cuántas retuvo y cuántas ya soltó. */
const retrasar = async (patron, esLenta) => {
  const cuenta = { retenidas: 0, entregadas: 0 };
  await page.route(patron, async (route) => {
    if (!esLenta(route.request())) return route.continue();
    cuenta.retenidas++;
    const respuesta = await route.fetch();
    await new Promise(r => setTimeout(r, ESPERA_LENTA));
    await route.fulfill({ response: respuesta });
    cuenta.entregadas++;
  });
  return cuenta;
};

// =========================================================================
console.log('\n[1] Kardex: la respuesta del filtro anterior llega tarde');
// =========================================================================
await go(/^Inventario/, /^Movimientos/);
const kardex = await retrasar('**/rpc/kardex_page', req => cuerpoDe(req).p_kind === 'ajuste');

await chip('Ajustes').click();
await page.waitForTimeout(300);
await chip('Ventas').click();
await page.waitForTimeout(ESPERA_LENTA + 1500);

const tablaKardex = await page.locator('main table').first().innerText();
check('la consulta lenta se retuvo y llegó después', kardex.retenidas === 1 && kardex.entregadas === 1,
  `retenidas ${kardex.retenidas}, entregadas ${kardex.entregadas}`);
check('el filtro marca «Ventas»', (await chip('Ventas').getAttribute('aria-pressed')) === 'true');
check('la tabla enseña las ventas', tablaKardex.includes('RT venta 1') && tablaKardex.includes('RT venta 2'));
check('y NINGÚN ajuste, aunque su respuesta llegó la última', !tablaKardex.includes('RT ajuste'),
  `${(tablaKardex.match(/RT ajuste/g) ?? []).length} ajustes en la tabla`);
await page.unroute('**/rpc/kardex_page');

// =========================================================================
console.log('\n[2] Kardex: cambiar de filtro en la página 2 pide una sola vez');
// =========================================================================
await chip('Todos').click();
await page.waitForTimeout(1500);
await page.locator('main').getByRole('button', { name: /Siguiente|Página siguiente/ }).first().click();
await page.waitForTimeout(1500);

const pedidas = [];
const anotar = (req) => {
  if (req.method() === 'POST' && /\/rpc\/kardex_page$/.test(req.url())) pedidas.push(cuerpoDe(req));
};
page.on('request', anotar);
await chip('Ventas').click();
await page.waitForTimeout(2000);
page.off('request', anotar);
check('una sola consulta, ya de la primera página',
  pedidas.length === 1 && pedidas[0].p_page === 0 && pedidas[0].p_kind === 'venta',
  pedidas.map(p => `${p.p_kind}·pág ${p.p_page}`).join(' | ') || 'ninguna');

// =========================================================================
console.log('\n[3] Facturas: la respuesta del filtro anterior llega tarde');
// =========================================================================
await go(/^Facturación/, /^Facturas/);
const listado = await retrasar('**/rest/v1/invoices?*', req => req.url().includes('is_annulled=eq.true'));
const tarjetas = await retrasar('**/rpc/invoices_summary', req => cuerpoDe(req).p_kind === 'annulled');

await chip('Anuladas').click();
await page.waitForTimeout(300);
await chip('Facturas').click();
await page.waitForTimeout(ESPERA_LENTA + 1500);

const tablaFacturas = await page.locator('main table').first().innerText();
check('el listado y las tarjetas lentas se retuvieron y llegaron después',
  listado.entregadas === 1 && tarjetas.entregadas === 1,
  `listado ${listado.entregadas}, tarjetas ${tarjetas.entregadas}`);
check('el filtro marca «Facturas»', (await chip('Facturas').getAttribute('aria-pressed')) === 'true');
// «Facturas» son los comprobantes que no son nota de crédito: entran la vigente
// y la anulada. «Anuladas» solo trae la anulada, así que si la vigente falta es
// que mandó la respuesta vieja.
check('la tabla es la del último filtro: está la factura vigente',
  tablaFacturas.includes('Cliente Vigente Tardio'));
const pantalla = await page.locator('main').innerText();
check('y las tarjetas cuentan la vigente', /1 comprobantes/.test(pantalla),
  (pantalla.match(/\d+ comprobantes/) ?? ['sin tarjeta'])[0]);

await browser.close();

const failed = results.filter(r => !r.pass);
console.log(`\n${'='.repeat(62)}`);
console.log(`RESULTADO: ${results.length - failed.length}/${results.length} comprobaciones pasan`);
if (failed.length) { console.log('\nFALLOS:'); failed.forEach(f => console.log(`  - ${f.name}`)); process.exit(1); }
