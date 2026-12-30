/**
 * Juntar TODAS las filas de un listado paginado por el servidor.
 *
 * El servidor pone su propio tope de filas por página, así que no se puede dar
 * por terminado «porque vinieron menos de las que pedí»: el Kardex pedía 500,
 * recibía 200 y creía que no había más. Se sigue hasta cubrir el `total` que el
 * propio servidor declara.
 */

export interface Pagina<T> {
  total: number;
  /** Filas por página que el servidor aplicó de verdad. */
  size: number;
  rows: T[];
}

export interface Completo<T> {
  rows: T[];
  /** Las que dice el servidor que hay. */
  total: number;
  /** No están todas: se alcanzó el tope, o la lista cambió mientras se leía. */
  incompleto: boolean;
}

export async function juntarPaginas<T>(
  pedir: (pagina: number) => Promise<Pagina<T>>,
  clave: (fila: T) => unknown,
  tope = 20000
): Promise<Completo<T>> {
  // Por clave: si entra un movimiento mientras se lee, las filas se corren una
  // posición y la página siguiente repite la última de la anterior.
  const vistas = new Map<unknown, T>();
  let total = 0;
  for (let pagina = 0; vistas.size < tope; pagina++) {
    const r = await pedir(pagina);
    total = r.total;
    for (const fila of r.rows) vistas.set(clave(fila), fila);
    if (r.rows.length === 0 || (pagina + 1) * r.size >= total) break;
  }
  const rows = [...vistas.values()].slice(0, tope);
  return { rows, total, incompleto: rows.length < total };
}
