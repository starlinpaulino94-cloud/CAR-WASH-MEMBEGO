/**
 * Rangos de fecha, con el reloj en la mano.
 * Ejecutar: node --import tsx --test tests/api/rangos-fecha.test.mjs
 *
 * La prueba que importa es la de las 21:30: la versión anterior serializaba
 * con toISOString() (UTC) y a esa hora, en República Dominicana, «Hoy» ya era
 * mañana. El dueño que miraba las ventas al cerrar veía cero.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const { rangoDeFechas, describirRango, ymdLocal } = await import('../../src/lib/rangosFecha.ts')

// Las 21:30 del 11/09/2026 en el huso del proceso. La prueba corre con
// TZ=America/Santo_Domingo en CI y localmente da igual el huso: lo que se
// comprueba es que el resultado use los componentes LOCALES de esta fecha.
const NOCHE = new Date(2026, 8, 11, 21, 30, 0)

test('«Hoy» a las 21:30 sigue siendo hoy, no mañana', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'hoy' }, NOCHE),
    { desde: '2026-09-11', hasta: '2026-09-11' })
})

test('«Ayer» es el día anterior completo', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'ayer' }, NOCHE),
    { desde: '2026-09-10', hasta: '2026-09-10' })
})

test('«Últimos 7 días» incluye hoy y seis días atrás', () => {
  assert.deepEqual(rangoDeFechas({ preset: '7dias' }, NOCHE),
    { desde: '2026-09-05', hasta: '2026-09-11' })
})

test('«Este mes» va del 1 a hoy', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'este_mes' }, NOCHE),
    { desde: '2026-09-01', hasta: '2026-09-11' })
})

test('«Mes anterior» es agosto entero', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'mes_anterior' }, NOCHE),
    { desde: '2026-08-01', hasta: '2026-08-31' })
})

test('«Mes anterior» en enero cruza de año', () => {
  const enero = new Date(2027, 0, 5, 9, 0, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'mes_anterior' }, enero),
    { desde: '2026-12-01', hasta: '2026-12-31' })
})

test('«Ayer» el 1 de marzo tras febrero bisiesto da 29/02', () => {
  const m1 = new Date(2028, 2, 1, 8, 0, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'ayer' }, m1),
    { desde: '2028-02-29', hasta: '2028-02-29' })
})

test('fecha exacta: un solo día', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '2026-09-03' }, NOCHE),
    { desde: '2026-09-03', hasta: '2026-09-03' })
})

test('rango al revés se endereza en vez de quedar vacío', () => {
  assert.deepEqual(
    rangoDeFechas({ preset: 'rango', desde: '2026-09-10', hasta: '2026-09-01' }, NOCHE),
    { desde: '2026-09-01', hasta: '2026-09-10' })
})

test('rango sin fechas todavía: hoy, nunca un universo vacío', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'rango' }, NOCHE),
    { desde: '2026-09-11', hasta: '2026-09-11' })
})

test('mes concreto: entero, también febrero bisiesto', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'mes', mes: '2028-02' }, NOCHE),
    { desde: '2028-02-01', hasta: '2028-02-29' })
})

test('año concreto: del 1 de enero al 31 de diciembre', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'anio', anio: 2025 }, NOCHE),
    { desde: '2025-01-01', hasta: '2025-12-31' })
})

test('ymdLocal nunca usa UTC', () => {
  assert.equal(ymdLocal(NOCHE), '2026-09-11')
})

test('describirRango: un día con nombre, un rango con dos fechas', () => {
  assert.equal(describirRango({ preset: 'hoy' }, NOCHE), 'Hoy, 11/09/2026')
  assert.equal(
    describirRango({ preset: 'rango', desde: '2026-09-01', hasta: '2026-09-10' }, NOCHE),
    '01/09/2026 – 10/09/2026')
  assert.equal(describirRango({ preset: 'fecha', desde: '2026-09-03' }, NOCHE), '03/09/2026')
})

// ─────────────────────────────────────────── La fecha escrita a mano
//
// El reporte impreso que dio origen a esto decía «Periodo: 14/12/0026 –
// 29/12/2026». Un <input type="date"> entrega `0026-12-14` a quien teclea el
// año como «26», y la pantalla consultaba desde el año 26: toda la historia.

const { normalizarFechaEscrita, anioAMedioEscribir } = await import('../../src/lib/rangosFecha.ts')

test('año de dos cifras es de este siglo: 0026 es 2026', () => {
  assert.equal(normalizarFechaEscrita('0026-12-14'), '2026-12-14')
  assert.equal(normalizarFechaEscrita('0026-12'), '2026-12')
  assert.equal(normalizarFechaEscrita('0026-12-14T08:30'), '2026-12-14T08:30')
})

test('una fecha bien escrita no se toca', () => {
  assert.equal(normalizarFechaEscrita('2026-12-14'), '2026-12-14')
  assert.equal(normalizarFechaEscrita('2028-02-29'), '2028-02-29')
})

test('año fuera de rango no es una fecha', () => {
  assert.equal(normalizarFechaEscrita('0202-12-14'), null)   // a medio teclear 2026
  assert.equal(normalizarFechaEscrita('1026-12-14'), null)
  assert.equal(normalizarFechaEscrita('20261-12-14'), null)  // el año admite 6 cifras
  assert.equal(normalizarFechaEscrita('2101-01-01'), null)
})

test('lo que no es una fecha, tampoco', () => {
  for (const v of ['', null, undefined, 'hola', '2026-13-01', '2026-02-30', '2027-02-29', '2026-12T08:30'])
    assert.equal(normalizarFechaEscrita(v), null, String(v))
})

test('el año a medio teclear se reconoce', () => {
  for (const v of ['0002-12-14', '0020-12-14', '0202-12-14', '0026-12'])
    assert.equal(anioAMedioEscribir(v), true, v)
  assert.equal(anioAMedioEscribir('2026-12-14'), false)
  assert.equal(anioAMedioEscribir(''), false)
})

test('EL CASO DEL REPORTE: un rango con el año 0026 no llega al servidor', () => {
  const HOY = new Date(2026, 11, 29, 10, 28, 0)
  assert.deepEqual(
    rangoDeFechas({ preset: 'rango', desde: '0026-12-14', hasta: '2026-12-29' }, HOY),
    { desde: '2026-12-14', hasta: '2026-12-29' })
  assert.equal(
    describirRango({ preset: 'rango', desde: '0026-12-14', hasta: '2026-12-29' }, HOY),
    '14/12/2026 – 29/12/2026')
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '0026-11-12' }, HOY),
    { desde: '2026-11-12', hasta: '2026-11-12' })
  assert.deepEqual(rangoDeFechas({ preset: 'mes', mes: '0026-11' }, HOY),
    { desde: '2026-11-01', hasta: '2026-11-30' })
})

test('un año a medias cuenta como «todavía no eligió»: hoy, nunca toda la historia', () => {
  const HOY = new Date(2026, 11, 29, 10, 28, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '0202-11-12' }, HOY),
    { desde: '2026-12-29', hasta: '2026-12-29' })
  assert.deepEqual(rangoDeFechas({ preset: 'anio', anio: 26 }, HOY),
    { desde: '2026-01-01', hasta: '2026-12-31' })
})

// ── El rango de días convertido en instantes, en la zona del negocio ──
// El listado de Facturas filtra una columna de fecha y hora. Mandarle la fecha
// sin zona dejaba que el servidor (UTC) pusiera la medianoche: la venta de las
// 9 p. m. salía en el listado del día siguiente.
const { limitesDelRango } = await import('../../src/lib/rangosFecha.ts')

test('un día en Santo Domingo va de las 04:00 UTC a las 03:59:59.999 UTC del siguiente', () => {
  assert.deepEqual(limitesDelRango({ desde: '2026-12-28', hasta: '2026-12-28' }, 'America/Santo_Domingo'),
    { desdeIso: '2026-12-28T04:00:00.000Z', hastaIso: '2026-12-29T03:59:59.999Z' })
})

test('la venta de las 9 p. m. del 28 cae dentro del 28 y fuera del 29', () => {
  const venta = new Date('2026-12-28T21:00:00-04:00').toISOString()
  const d28 = limitesDelRango({ desde: '2026-12-28', hasta: '2026-12-28' }, 'America/Santo_Domingo')
  const d29 = limitesDelRango({ desde: '2026-12-29', hasta: '2026-12-29' }, 'America/Santo_Domingo')
  assert.ok(venta >= d28.desdeIso && venta <= d28.hastaIso)
  assert.ok(venta < d29.desdeIso)
})

test('un rango que cruza el fin de mes y de año', () => {
  assert.deepEqual(limitesDelRango({ desde: '2026-12-16', hasta: '2026-12-31' }, 'America/Santo_Domingo'),
    { desdeIso: '2026-12-16T04:00:00.000Z', hastaIso: '2027-01-01T03:59:59.999Z' })
})

test('sin zona se asume la dominicana, no la del navegador ni UTC', () => {
  for (const zona of [null, undefined, '', '  ']) {
    assert.equal(limitesDelRango({ desde: '2026-06-01', hasta: '2026-06-01' }, zona).desdeIso,
      '2026-06-01T04:00:00.000Z')
  }
})

test('respeta la zona de cada empresa, también con horario de verano', () => {
  // Madrid: UTC+1 en invierno, UTC+2 en verano.
  assert.equal(limitesDelRango({ desde: '2026-01-15', hasta: '2026-01-15' }, 'Europe/Madrid').desdeIso,
    '2026-01-14T23:00:00.000Z')
  assert.equal(limitesDelRango({ desde: '2026-07-15', hasta: '2026-07-15' }, 'Europe/Madrid').desdeIso,
    '2026-07-14T22:00:00.000Z')
  // El día del cambio de hora (29/03/2026) dura 23 horas.
  assert.deepEqual(limitesDelRango({ desde: '2026-03-29', hasta: '2026-03-29' }, 'Europe/Madrid'),
    { desdeIso: '2026-03-28T23:00:00.000Z', hastaIso: '2026-03-29T21:59:59.999Z' })
})

test('el resultado no depende del huso del equipo donde se abre la pantalla', () => {
  const antes = process.env.TZ
  try {
    for (const tz of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
      process.env.TZ = tz
      assert.equal(limitesDelRango({ desde: '2026-12-28', hasta: '2026-12-28' }, 'America/Santo_Domingo').desdeIso,
        '2026-12-28T04:00:00.000Z', tz)
    }
  } finally {
    if (antes === undefined) delete process.env.TZ; else process.env.TZ = antes
  }
})

// ---------------------------------------------------------------------------
// Fechas sin hora: se muestran y se exportan tal cual
// ---------------------------------------------------------------------------
// La base guarda la fecha de un gasto como un día de calendario («2026-12-01»).
// `new Date('2026-12-01')` lo lee como medianoche en UTC, que en República
// Dominicana son las 8 p. m. del día anterior: Gastos, Proveedores, Productos,
// Rentabilidad, Membego y los CSV enseñaban el 30 de noviembre.

const { formatoFecha } = await import('../../src/lib/rangosFecha.ts')
/** Corre `fn` con el proceso en cada huso, y lo deja como estaba. */
const enCadaHuso = (husos, fn) => {
  const antes = process.env.TZ
  try {
    for (const tz of husos) { process.env.TZ = tz; fn(tz) }
  } finally {
    if (antes === undefined) delete process.env.TZ; else process.env.TZ = antes
  }
}
const HUSOS = ['America/Santo_Domingo', 'UTC', 'Asia/Tokyo', 'America/Los_Angeles', 'Pacific/Kiritimati']

test('el fallo que se corrige: en hora dominicana el día 1 se leía como día 30', () => {
  enCadaHuso(['America/Santo_Domingo'], () => {
    assert.equal(new Date('2026-12-01').toLocaleDateString('es-DO'), '30/11/2026')
  })
})

test('un gasto del día 1 se muestra como día 1, en cualquier huso', () => {
  enCadaHuso(HUSOS, tz => {
    assert.equal(formatoFecha('2026-12-01'), '1/12/2026', tz)
    assert.equal(formatoFecha('2026-01-01'), '1/1/2026', tz)     // ni se va al año anterior
    assert.equal(formatoFecha('2024-02-29'), '29/2/2024', tz)    // ni pierde el bisiesto
    assert.equal(formatoFecha('2026-12-31'), '31/12/2026', tz)
  })
})

test('respeta el formato que pide cada pantalla', () => {
  enCadaHuso(HUSOS, tz => {
    assert.equal(formatoFecha('2026-12-01', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      '01/12/2026', tz)
    assert.match(formatoFecha('2026-12-01', { day: '2-digit', month: 'short' }), /^01[ -]dic/, tz)
  })
})

test('un instante con hora se sigue pasando al huso del equipo', () => {
  enCadaHuso(['America/Santo_Domingo'], () => {
    // Las 2:30 a. m. UTC del día 1 son las 10:30 p. m. del 30 en Santo Domingo.
    assert.equal(formatoFecha('2026-12-01T02:30:00+00:00'), '30/11/2026')
    assert.equal(formatoFecha('2026-12-01T15:30:00+00:00'), '1/12/2026')
  })
})

test('vacío o ilegible no rompe: devuelve cadena vacía', () => {
  assert.equal(formatoFecha(null), '')
  assert.equal(formatoFecha(undefined), '')
  assert.equal(formatoFecha(''), '')
  assert.equal(formatoFecha('no es una fecha'), '')
})

// Los CSV y las pantallas no se pueden importar aquí (arrastran el cliente de
// Supabase, que solo existe en el navegador), así que se vigila el código: la
// prueba de navegador `admin-views` comprueba el resultado en Gastos.
const { readFileSync, readdirSync, statSync } = await import('node:fs')
const { join } = await import('node:path')
const RAIZ = new URL('../../src/', import.meta.url).pathname
const fuentes = (dir) => readdirSync(dir).flatMap(n => {
  const ruta = join(dir, n)
  return statSync(ruta).isDirectory() ? fuentes(ruta) : /\.tsx?$/.test(n) ? [ruta] : []
})

// Las columnas `date` de la base (sin hora), más las que las funciones devuelven
// con otro nombre.
const SIN_HORA = ['earned_on', 'expense_date', 'purchase_date', 'due_date', 'due_on', 'issued_on',
  'starts_on', 'ends_on', 'valid_from', 'valid_until', 'authorized_until', 'period_from', 'period_to',
  'next_service_at', 'last_service_at', 'warranty_until', 'ultima_compra']

test('ninguna pantalla lee una fecha sin hora con new Date(…) a secas', () => {
  const patron = new RegExp(`new Date\\(\\s*[\\w.?]*\\b(${SIN_HORA.join('|')})\\s*\\)`)
  const culpables = fuentes(RAIZ).flatMap(ruta =>
    readFileSync(ruta, 'utf8').split('\n')
      .map((linea, i) => patron.test(linea) ? `${ruta.slice(RAIZ.length)}:${i + 1}` : null)
      .filter(Boolean))
  assert.deepEqual(culpables, [], 'usar formatoFecha() de src/lib/rangosFecha.ts')
})

test('los CSV formatean sus fechas con el mismo ayudante', () => {
  const src = readFileSync(join(RAIZ, 'lib/exportSpecs.ts'), 'utf8')
  assert.match(src, /const date = \(iso[^)]*\): string => formatoFecha\(iso\);/)
  assert.doesNotMatch(src, /toLocaleDateString/)
})
