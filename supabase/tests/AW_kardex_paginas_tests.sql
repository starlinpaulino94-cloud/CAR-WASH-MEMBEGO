-- =============================================================================
-- El Kardex paginado (migración 20261230120000).
--
-- Lo que fija: juntando todas las páginas salen TODOS los movimientos, cada uno
-- una sola vez, también cuando muchos comparten la hora exacta. Ordenando solo
-- por la hora, unos salían dos veces y otros ninguna.
-- =============================================================================

set role postgres;

-- Un producto aparte, para contar solo lo de esta prueba: 1.500 movimientos
-- repartidos en tres horas exactas de 2097.
do $$
declare
  c uuid := test.var('c_a')::uuid;
  b uuid := test.var('b_a')::uuid;
  v_prod uuid;
begin
  insert into public.products (company_id, name, code, price_cents, cost_cents, stock)
  values (c, 'Producto de paginado', 'PAG-KDX', 100, 50, 0)
  returning id into v_prod;
  perform test.set_var('kx_prod', v_prod::text);

  insert into public.inventory_movements
    (company_id, branch_id, product_id, kind, qty_change, qty_before, qty_after, created_at)
  select c, b, v_prod, 'ajuste', 1, 0, 1,
         timestamptz '2097-03-10 12:00+00' + ((g % 3) || ' seconds')::interval
    from generate_series(1, 1500) g;
end $$;

select set_config('request.jwt.claim.sub', test.var('u_owner_a'), false);
set role authenticated;

do $$
declare
  v_total bigint;
  v_filas bigint;
  v_distintas bigint;
begin
  select (public.kardex_page(p_product_id => test.var('kx_prod')::uuid) ->> 'total')::bigint into v_total;
  select count(*), count(distinct x ->> 'id') into v_filas, v_distintas
    from generate_series(0, 7) p,
         lateral jsonb_array_elements(
           public.kardex_page(p_product_id => test.var('kx_prod')::uuid, p_page => p, p_size => 200) -> 'rows') x;

  perform test.check('kardex: el total cuenta los 1.500 movimientos', v_total = 1500, v_total::text);
  perform test.check('kardex: las ocho páginas traen 1.500 filas', v_filas = 1500, v_filas::text);
  perform test.check('kardex: y ninguna repetida ni perdida', v_distintas = 1500, v_distintas::text);
end $$;

set role postgres;
