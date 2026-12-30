-- =============================================================================
-- El Kardex no repite ni se salta movimientos al pasar de página.
--
-- EL SÍNTOMA
--   La lista se ordenaba solo por la hora. Varios movimientos comparten hora (las
--   líneas de una misma factura, una carga inicial) y el servidor los devolvía
--   en el orden que quería en CADA consulta: al juntar las páginas unos salían
--   dos veces y otros ninguna. Con 1,753 movimientos, 352 repetidos y 352
--   perdidos. Afecta a la paginación de la pantalla, al CSV y al papel.
--
-- EL ARREGLO
--   Desempatar por `id`. La función es la de 20260912120000, sin más cambios.
-- =============================================================================

create or replace function public.kardex_page(
  p_from       date default null,
  p_to         date default null,
  p_product_id uuid default null,
  p_category   text default null,
  p_kind       text default null,
  p_branch_id  uuid default null,
  p_user_id    uuid default null,
  p_search     text default null,
  p_page       integer default 0,
  p_size       integer default 25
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
  v_total   bigint;
  v_rows    jsonb;
  v_size    integer := least(greatest(coalesce(p_size, 25), 1), 200);
  v_page    integer := greatest(coalesce(p_page, 0), 0);
  v_busca   text := nullif(trim(coalesce(p_search, '')), '');
begin
  if v_company is null then
    raise exception 'Sin empresa en el contexto.' using errcode = 'insufficient_privilege';
  end if;
  select timezone into v_tz from public.companies where id = v_company;

  with filtrado as (
    select m.id, m.kind, m.qty_change, m.qty_before, m.qty_after, m.reason,
           m.created_at, m.invoice_id, m.work_order_id, m.purchase_id, m.created_by,
           p.name as product_name, p.code as product_code, p.unit as product_unit,
           p.cost_cents
      from public.inventory_movements m
      join public.products p on p.id = m.product_id
     where m.company_id = v_company
       and (p_from is null or p_to is null
            or app.dia_operativo(m.created_at, v_tz) between p_from and p_to)
       and (p_product_id is null or m.product_id = p_product_id)
       and (p_category is null or p.category = p_category)
       and (p_kind is null or m.kind = p_kind::app.inventory_movement_kind)
       and (p_branch_id is null or m.branch_id = p_branch_id)
       and (p_user_id is null or m.created_by = p_user_id)
       and (v_busca is null
            or p.name ilike '%' || v_busca || '%'
            or p.code ilike '%' || v_busca || '%')
  ),
  pagina as (
    select jsonb_build_object(
      'id', k.id, 'kind', k.kind, 'qty_change', k.qty_change,
      'qty_before', k.qty_before, 'qty_after', k.qty_after,
      'reason', k.reason, 'created_at', k.created_at,
      'product_name', k.product_name, 'product_code', k.product_code, 'product_unit', k.product_unit,
      -- Valor del movimiento al costo actual del producto: una estimación, pero
      -- suficiente para dimensionar una merma o una entrada de un vistazo.
      'valor_cents', abs(k.qty_change) * k.cost_cents,
      -- El documento de origen, ya resuelto a algo que se puede leer Y abrir.
      'doc_tipo', case when k.invoice_id is not null then 'factura'
                       when k.purchase_id is not null then 'compra'
                       when k.work_order_id is not null then 'orden' else null end,
      'doc_id', coalesce(k.invoice_id, k.purchase_id, k.work_order_id),
      'doc_ref', coalesce(
        (select invoice_number from public.invoices where id = k.invoice_id),
        (select coalesce(nullif(invoice_ref, ''), 'Compra') from public.purchases where id = k.purchase_id),
        (select order_number from public.work_orders where id = k.work_order_id)),
      'responsable', (select full_name from public.profiles where id = k.created_by)
    ) as fila, k.created_at, k.id
    from filtrado k
    -- El id desempata. Sin él, los movimientos con la MISMA hora (las líneas de
    -- una factura, una carga) salen en un orden distinto en cada página.
    order by k.created_at desc, k.id desc
    limit v_size offset v_page * v_size
  )
  select (select count(*) from filtrado),
         (select coalesce(jsonb_agg(fila order by created_at desc, id desc), '[]'::jsonb) from pagina)
    into v_total, v_rows;

  return jsonb_build_object('total', v_total, 'rows', v_rows, 'page', v_page, 'size', v_size);
end;
$$;
