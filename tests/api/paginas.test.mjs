/**
 * Juntar las páginas de un listado.
 * Ejecutar: node --import tsx --test tests/api/paginas.test.mjs
 *
 * La avería: el Kardex pedía 500 filas, el servidor entregaba 200 como máximo y
 * la pantalla daba la primera página por la última. El CSV y el papel salían
 * con 200 movimientos, sin avisar.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const { juntarPaginas } = await import('../../src/lib/paginas.ts')

const filas = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }))
/** Un servidor que nunca entrega más de `maximo` filas, se le pidan las que se le pidan. */
const servidor = (todas, maximo = 200) => {
  const pedidas = []
  return {
    pedidas,
    pedir: async (p) => {
      pedidas.push(p)
      return { total: todas.length, size: maximo, rows: todas.slice(p * maximo, (p + 1) * maximo) }
    }
  }
}

test('con 252 filas y un servidor de 200 por página, salen las 252', async () => {
  const s = servidor(filas(252))
  const r = await juntarPaginas(s.pedir, f => f.id)
  assert.equal(r.rows.length, 252)
  assert.equal(r.total, 252)
  assert.equal(r.incompleto, false)
  assert.deepEqual(s.pedidas, [0, 1])
})

test('un múltiplo exacto de la página no pide una de más', async () => {
  const s = servidor(filas(400))
  const r = await juntarPaginas(s.pedir, f => f.id)
  assert.equal(r.rows.length, 400)
  assert.deepEqual(s.pedidas, [0, 1])
})

test('sin filas, una sola petición', async () => {
  const s = servidor([])
  const r = await juntarPaginas(s.pedir, f => f.id)
  assert.deepEqual([r.rows.length, r.incompleto, s.pedidas.length], [0, false, 1])
})

test('al llegar al tope lo dice, no lo calla', async () => {
  const r = await juntarPaginas(servidor(filas(1000)).pedir, f => f.id, 500)
  assert.equal(r.rows.length, 500)
  assert.equal(r.total, 1000)
  assert.equal(r.incompleto, true)
})

test('una fila repetida entre páginas cuenta una vez, y la falta se avisa', async () => {
  // La segunda página vuelve a traer la última de la primera: entró una fila
  // nueva mientras se leía.
  const paginas = [filas(2), [{ id: 2 }]]
  const r = await juntarPaginas(async p => ({ total: 3, size: 2, rows: paginas[p] ?? [] }), f => f.id)
  assert.deepEqual(r.rows.map(f => f.id), [1, 2])
  assert.equal(r.incompleto, true)
})
