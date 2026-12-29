/**
 * Ensayo de extremo a extremo del filtro de fechas ESCRITO A MANO.
 *
 * La avería que cubre: el dueño filtraba el reporte de ventas por un rango,
 * escribía el año y el papel salía «14/12/0026 – 29/12/2026», con ventas de
 * fechas que nunca eligió. El campo nativo de fecha entrega un valor con cada
 * tecla (al escribir 2026 pasa por 0002, 0020 y 0202), la pantalla consultaba
 * con cada uno y, al bloquearse mientras cargaba, se comía el resto del año.
 *
 * Las pruebas de `rangosFecha` cubren la aritmética; ninguna tecleaba en un
 * navegador de verdad, que es donde vive el fallo. Esta lo hace:
 *
 *   1. Ventas › Rango: se teclea «desde» y «hasta» tecla a tecla y se mira lo
 *      que la pantalla dice del periodo y lo que le pide al servidor.
 *   2. Lo mismo con el año en dos cifras («26»).
 *   3. Se imprime con detalle y se comprueba que no hay una sola venta de
 *      fuera del rango.
 *   4. El paso 1 se repite en el Kardex y en la Caja gerencial, que usan el
 *      mismo filtro.
 *
 * Si se deshace el arreglo (volver al `<input type="date">` que emite con cada
 * tecla), fallan las comprobaciones de «ninguna consulta con el año a medias».
 *
 * Requiere `tests/e2e/reset.sh`, el proxy en el 3002 y la aplicación en el 4174.
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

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

// Tres ventas del mismo servicio: una DENTRO del rango que se va a teclear
// (1–15 de marzo de 2026), una FUERA pero del mismo mes, y una de HOY. Las
// fechas se fijan a mediodía de Santo Domingo para que el corte del día no
// dependa de la hora a la que corra la prueba.
const factura = (clave, cliente, placa) => `
  select public.create_invoice('22222222-2222-2222-2222-222222222222'::uuid,'${clave}',
    jsonb_build_array(jsonb_build_object('item_type','service',
      'service_id','44444444-4444-4444-4444-444444444444','name','Lavado Completo',
      'quantity',1,'discount_cents',0,'is_membego_covered',false)),
    jsonb_build_array(jsonb_build_object('method','tarjeta','amount_cents',
      (select round(price_cents * 1.18)::bigint from service_prices
        where service_id='44444444-4444-4444-4444-444444444444' and vehicle_category='sedan'))),
    'sedan', null, null, '${cliente}', null, '${placa}', null, null);`;
sql(`
  select set_config('request.jwt.claim.sub','66666666-6666-6666-6666-666666666666',false);
  set role authenticated;
  ${factura('e2e-ff-1', 'Cliente Dentro Del Rango', 'DEN001')}
  ${factura('e2e-ff-2', 'Cliente Fuera Del Rango', 'FUE001')}
  ${factura('e2e-ff-3', 'Cliente De Hoy', 'HOY001')}
  ${factura('e2e-ff-4', 'Cliente De Noche', 'NOC001')}
  reset role;
  -- Una venta a las 9 p. m. del 20 de abril. Para el servidor (UTC) ya es 21.
  update public.invoices set created_at = timestamptz '2026-04-20 21:00:00-04'
   where customer_name = 'Cliente De Noche';
  update public.invoices set created_at = timestamptz '2026-03-10 12:00:00-04'
   where customer_name = 'Cliente Dentro Del Rango';
  update public.invoices set created_at = timestamptz '2026-03-25 12:00:00-04'
   where customer_name = 'Cliente Fuera Del Rango';
  -- Un movimiento de inventario dentro del rango, para que el Kardex tenga qué enseñar.
  insert into public.inventory_movements
    (company_id, branch_id, product_id, kind, qty_change, qty_before, qty_after, reason, created_by, created_at)
  values ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
          '55555555-5555-5555-5555-555555555555','ajuste', 1, 10, 11, 'Ajuste de marzo E2E',
          '66666666-6666-6666-6666-666666666666', timestamptz '2026-03-10 12:00:00-04');
  -- Un gasto con fecha del día 1. La fecha de un gasto es un día de calendario,
  -- sin hora: en hora dominicana se enseñaba como el día anterior.
  insert into public.expenses
    (company_id, branch_id, category, description, amount_cents, payment_method, expense_date, created_by)
  values ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
          'quimicos_insumos', 'Gasto Del Día Uno E2E', 150000, 'transferencia', date '2026-12-01',
          '66666666-6666-6666-6666-666666666666');
`);

const CHROMIUM = process.env.E2E_CHROMIUM ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const browser = await chromium.launch(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {});
const ctx = await browser.newContext({ locale: 'es-DO', timezoneId: 'America/Santo_Domingo' });
const page = await ctx.newPage();

// Todo lo que la pantalla le pide al servidor con un rango de fechas queda
// anotado: es la única forma de ver una consulta «con el año a medias», que en
// pantalla dura medio segundo y no deja rastro.
const pedidos = [];
page.on('request', (req) => {
  const m = req.url().match(/\/rpc\/(\w+)/);
  if (!m || req.method() !== 'POST') return;
  let cuerpo = {};
  try { cuerpo = req.postDataJSON() ?? {}; } catch { /* sin cuerpo */ }
  if (cuerpo.p_from !== undefined || cuerpo.p_to !== undefined) {
    pedidos.push({ rpc: m[1], desde: cuerpo.p_from, hasta: cuerpo.p_to });
  }
});
const de = (rpc, desdeIndice = 0) => pedidos.slice(desdeIndice).filter(p => p.rpc === rpc);
const anio = (f) => Number(String(f ?? '').slice(0, 4));
/** Consultas cuyo año no es de este siglo: el rastro del año a medio escribir. */
const aMedias = (lista) => lista.filter(p => anio(p.desde) < 2000 || anio(p.hasta) < 2000);

await page.goto(URL, { waitUntil: 'networkidle' });
await page.getByLabel('Correo electrónico').fill('dueno@example.com');
await page.getByLabel('Contraseña').fill('clave-de-prueba');
await page.getByRole('button', { name: /Entrar/ }).click();
await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Inicio/ }).waitFor({ timeout: 15000 });

const go = async (modulo, submodulo) => {
  await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: modulo }).click();
  if (submodulo) {
    await page.locator('nav[aria-label="Submódulos"]').getByRole('link', { name: submodulo }).click();
  }
  await page.waitForTimeout(1200);
};

// El campo nativo pide los trozos en el orden del idioma del NAVEGADOR
// (día/mes/año o mes/día/año), que no es el de la página ni el que se le pida
// al contexto de Playwright. Se averigua tecleando en un campo de sonda en vez
// de darlo por hecho: con el orden equivocado, «01032026» escribe el 3 de
// enero y la prueba pasaría o fallaría por un motivo que no es el suyo.
const orden = await (async () => {
  await page.evaluate(() => {
    const sonda = document.createElement('input');
    sonda.type = 'date'; sonda.id = 'sonda-orden';
    document.body.appendChild(sonda);
  });
  await page.locator('#sonda-orden').focus();
  await page.keyboard.type('03042026', { delay: 60 });
  const valor = await page.locator('#sonda-orden').inputValue();
  await page.evaluate(() => document.getElementById('sonda-orden')?.remove());
  if (valor === '2026-04-03') return ['day', 'month', 'year'];
  if (valor === '2026-03-04') return ['month', 'day', 'year'];
  throw new Error(`No se pudo averiguar el orden del campo de fecha (la sonda dio «${valor}»).`);
})();
console.log(`(el navegador pide la fecha como ${orden.join(' / ')})`);
const teclas = (dia, mes, anioTxt) =>
  orden.map(t => (t === 'day' ? dia : t === 'month' ? mes : anioTxt)).join('');

/** Teclea una fecha en un campo, tecla a tecla, como una persona. */
const teclear = async (id, dia, mes, anioTxt, { salir = false } = {}) => {
  const campo = page.locator(`#${id}`);
  await campo.focus();
  await page.keyboard.type(teclas(dia, mes, anioTxt), { delay: 180 });
  // Salir del campo de verdad. Un solo Tab no basta en Chromium: desde el año
  // salta al icono del calendario, que sigue siendo el mismo campo.
  if (salir) await campo.blur();
  return campo;
};

/** Pone «Rango» y teclea 01/03/2026 – 15/03/2026. Devuelve dónde empezó a anotar. */
const filtrarMarzo = async () => {
  await page.getByRole('button', { name: 'Rango', exact: true }).click();
  await page.waitForTimeout(600);
  const marca = pedidos.length;
  await teclear('ff-desde', '01', '03', '2026');
  await page.waitForTimeout(900);
  await teclear('ff-hasta', '15', '03', '2026');
  await page.waitForTimeout(2500);
  return marca;
};

// =========================================================================
console.log('\n[1] Ventas: un rango tecleado a mano');
// =========================================================================
await go(/^Reportes/, /^Ventas/);
let marca = await filtrarMarzo();

check('el campo «Desde» se queda con lo tecleado, año completo incluido',
  (await page.locator('#ff-desde').inputValue()) === '2026-03-01',
  await page.locator('#ff-desde').inputValue());
check('y el campo «Hasta» también',
  (await page.locator('#ff-hasta').inputValue()) === '2026-03-15',
  await page.locator('#ff-hasta').inputValue());
check('la pantalla dice el periodo que se tecleó',
  (await page.locator('main').innerText()).includes('01/03/2026 – 15/03/2026'));

let ventas = de('sales_report', marca);
check('el reporte se pidió al servidor tras teclear', ventas.length > 0, `${ventas.length} consulta(s)`);
check('la última consulta lleva exactamente esas dos fechas',
  ventas.at(-1)?.desde === '2026-03-01' && ventas.at(-1)?.hasta === '2026-03-15',
  JSON.stringify(ventas.at(-1)));
check('NINGUNA consulta salió con el año a medio escribir (0002, 0020, 0202…)',
  aMedias(ventas).length === 0,
  aMedias(ventas).map(p => `${p.desde}→${p.hasta}`).join(' ') || 'ninguna');

// Las ventas de esta prueba se cobran con tarjeta y SIN caja abierta. Antes no
// aparecían en ningún método: la forma de pago solo quedaba en los movimientos
// de caja. Ahora la tabla tiene que sumar lo mismo que «Ventas».
{
  const pantalla = await page.locator('main').innerText();
  const tabla = pantalla.slice(pantalla.indexOf('Ventas por forma de pago'));
  const importe = (tabla.match(/Tarjeta\s+(RD\$\s?[\d.,]+)/) ?? [])[1];
  const totalVentas = sql(`select total_cents from public.invoices
                            where customer_name = 'Cliente Dentro Del Rango'`);
  const esperado = (Number(totalVentas) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  check('la venta con tarjeta cobrada sin caja abierta sale en «Ventas por forma de pago»',
    pantalla.includes('Ventas por forma de pago') && !!importe,
    importe ?? 'sin renglón de tarjeta');
  check('y su importe es el de la venta del periodo',
    (importe ?? '').replace(/[^\d.,]/g, '') === esperado,
    `${importe ?? '—'} · esperado ${esperado}`);
}

// =========================================================================
console.log('\n[2] Ventas: el año en dos cifras');
// =========================================================================
// Quien escribe «26» quiere 2026. Antes el campo se quedaba en el año 26 y el
// reporte traía toda la historia del negocio.
marca = pedidos.length;
await teclear('ff-desde', '02', '03', '26', { salir: true });
await page.waitForTimeout(2500);

check('«26» se convierte en 2026 al salir del campo',
  (await page.locator('#ff-desde').inputValue()) === '2026-03-02',
  await page.locator('#ff-desde').inputValue());
ventas = de('sales_report', marca);
check('y el servidor recibe 2026, no el año 26',
  ventas.length > 0 && ventas.at(-1)?.desde === '2026-03-02',
  JSON.stringify(ventas.at(-1) ?? null));
check('tampoco aquí salió ninguna consulta con el año a medias',
  aMedias(ventas).length === 0,
  aMedias(ventas).map(p => `${p.desde}→${p.hasta}`).join(' ') || 'ninguna');

// =========================================================================
console.log('\n[3] Ventas: el papel no trae nada de fuera del rango');
// =========================================================================
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForTimeout(3500);

check('se llega a imprimir', (await page.evaluate(() => window.__imprimio)) === 1);
const papel = await page.locator('.print-report').innerText();
check('la cabecera del papel dice el periodo tecleado',
  papel.includes('02/03/2026 – 15/03/2026'),
  (papel.match(/Periodo:[^\n]*\n?[^\n]*/) ?? [''])[0].replace(/\n/g, ' '));
check('el papel trae la venta de dentro del rango',
  papel.includes('Cliente Dentro Del Rango'));
check('el papel trae la forma de pago de esa venta',
  /Ventas por forma de pago[\s\S]*Tarjeta/i.test(papel));
check('y NO trae la venta del 25 de marzo, que queda fuera',
  !papel.includes('Cliente Fuera Del Rango') && !papel.includes('FUE001'));
check('ni la venta de hoy',
  !papel.includes('Cliente De Hoy') && !papel.includes('HOY001'));
// Ninguna fecha impresa puede caer fuera del rango: se leen todas las del
// detalle, no solo las de los clientes que esta prueba conoce.
const detalle = papel.slice(Math.max(0, papel.indexOf('Detalle de cada venta')));
const fechasDelDetalle = [...detalle.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)]
  .map(m => `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
const fuera = fechasDelDetalle.filter(f => f < '2026-03-02' || f > '2026-03-15');
check('ninguna fecha del detalle impreso cae fuera del 2 al 15 de marzo',
  fechasDelDetalle.length > 0 && fuera.length === 0,
  `${fechasDelDetalle.length} fecha(s); fuera: ${fuera.join(' ') || 'ninguna'}`);

// =========================================================================
console.log('\n[4] Kardex: el mismo filtro');
// =========================================================================
await go(/^Inventario/, /^Movimientos/);
marca = await filtrarMarzo();
const kardex = de('kardex_page', marca);
check('Kardex: la última consulta lleva las dos fechas tecleadas',
  kardex.at(-1)?.desde === '2026-03-01' && kardex.at(-1)?.hasta === '2026-03-15',
  JSON.stringify(kardex.at(-1) ?? null));
check('Kardex: ninguna consulta con el año a medias',
  kardex.length > 0 && aMedias(kardex).length === 0,
  aMedias(kardex).map(p => `${p.desde}→${p.hasta}`).join(' ') || 'ninguna');
check('Kardex: enseña el movimiento de marzo',
  (await page.locator('main').innerText()).includes('Ajuste de marzo E2E')
  || (await page.locator('main table tbody tr').count()) === 1);

// =========================================================================
console.log('\n[5] Caja gerencial: el mismo filtro');
// =========================================================================
await go(/^Caja/, /^Caja actual/);
marca = await filtrarMarzo();
const caja = [...de('cash_summary', marca), ...de('cash_sessions_page', marca)];
const ultimaCaja = de('cash_sessions_page', marca).at(-1);
check('Caja gerencial: la última consulta lleva las dos fechas tecleadas',
  ultimaCaja?.desde === '2026-03-01' && ultimaCaja?.hasta === '2026-03-15',
  JSON.stringify(ultimaCaja ?? null));
check('Caja gerencial: ninguna consulta con el año a medias',
  caja.length > 0 && aMedias(caja).length === 0,
  aMedias(caja).map(p => `${p.rpc}:${p.desde}→${p.hasta}`).join(' ') || 'ninguna');

// =========================================================================
console.log('\n[6] Facturas: la venta de las 9 p. m. es del día en que se hizo');
// =========================================================================
// Las tarjetas cortan el día en la zona de la empresa. El listado mandaba la
// fecha sin zona y el servidor ponía la medianoche en UTC: la venta de las
// 9 p. m. del 20 salía en el listado del 21 con las tarjetas del 21 en cero.
const filtrarDia = async (dia, mes, anioTxt) => {
  await page.getByRole('button', { name: 'Rango', exact: true }).click();
  await page.waitForTimeout(600);
  await teclear('ff-desde', dia, mes, anioTxt);
  await page.waitForTimeout(900);
  await teclear('ff-hasta', dia, mes, anioTxt, { salir: true });
  await page.waitForTimeout(2500);
};
await go(/^Facturación/, /^Facturas/);
await filtrarDia('20', '04', '2026');
const lista20 = await page.locator('main').innerText();
check('Facturas: el 20 de abril el listado trae la venta de las 9 p. m.',
  lista20.includes('Cliente De Noche'));
check('Facturas: y las tarjetas cuentan ese mismo comprobante',
  /1 comprobantes/.test(lista20), (lista20.match(/\d+ comprobantes/) ?? ['sin tarjeta'])[0]);

await page.getByRole('button', { name: 'Hoy', exact: true }).click();
await page.waitForTimeout(1200);
await filtrarDia('21', '04', '2026');
const lista21 = await page.locator('main').innerText();
check('Facturas: el 21 de abril no aparece ni en el listado ni en las tarjetas',
  !lista21.includes('Cliente De Noche') && /0 comprobantes/.test(lista21),
  (lista21.match(/\d+ comprobantes/) ?? ['sin tarjeta'])[0]);

// =========================================================================
console.log('\n[7] Gastos: una fecha sin hora no se corre al día anterior');
// =========================================================================
await go(/^Caja/, /^Gastos/);
await page.getByText('Gasto Del Día Uno E2E').first().waitFor({ timeout: 10000 });
const filaGasto = await page.locator('tr', { hasText: 'Gasto Del Día Uno E2E' }).first().innerText();
check('Gastos: el gasto del 1 de diciembre se ve como día 1',
  /\b0?1\/12\/2026\b/.test(filaGasto), filaGasto.replace(/\s+/g, ' ').slice(0, 80));
check('Gastos: y no como 30 de noviembre',
  !/30\/11\/2026/.test(filaGasto));

const descarga = page.waitForEvent('download', { timeout: 15000 });
await page.getByRole('button', { name: /^Exportar/ }).click();
const csv = readFileSync(await (await descarga).path(), 'utf8');
const lineaCsv = csv.split(/\r?\n/).find(l => l.includes('Gasto Del Día Uno E2E')) ?? '';
check('Gastos: el CSV trae ese gasto', lineaCsv !== '', lineaCsv.slice(0, 80) || 'no está');
check('Gastos: y lo exporta con fecha del día 1',
  /(^|[;,"])0?1\/12\/2026/.test(lineaCsv) && !/30\/11\/2026/.test(lineaCsv), lineaCsv.slice(0, 80));

await browser.close();

const failed = results.filter(r => !r.pass);
console.log(`\n${'='.repeat(62)}`);
console.log(`RESULTADO: ${results.length - failed.length}/${results.length} comprobaciones pasan`);
if (failed.length) { console.log('\nFALLOS:'); failed.forEach(f => console.log(`  - ${f.name}`)); process.exit(1); }
