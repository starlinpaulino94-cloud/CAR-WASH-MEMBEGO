-- ════════════════════════════════════════════════════════════════════
-- VENTAS SIN FORMA DE PAGO REGISTRADA
--
-- Desde la migración 20261229140000 cada factura guarda cómo se pagó. Las de
-- antes se rellenaron con lo que se sabía: lo que entró por caja, lo que se
-- fió y el método anotado en la orden. De una venta de mostrador antigua
-- cobrada con tarjeta o transferencia SIN caja abierta no quedó escrito nada,
-- y en Reportes › Ventas sale en el renglón «Sin forma de pago registrada».
--
-- Esta consulta dice cuántas son y cuánto suman, por mes. Solo lee.
-- Pegar en Supabase → SQL Editor, DESPUÉS de aplicar la migración.
--
-- Si no devuelve filas, no hay ninguna: todo el historial quedó atribuido.
-- ════════════════════════════════════════════════════════════════════
select
  co.trade_name                                                  as empresa,
  to_char(app.dia_operativo(i.created_at, co.timezone), 'YYYY-MM') as mes,
  count(*)                                                    as facturas,
  to_char(sum(i.total_cents - coalesce(p.pagado, 0)) / 100.0, 'FM999,999,990.00')
                                                              as importe_sin_forma_de_pago
from public.invoices i
join public.companies co on co.id = i.company_id
left join lateral (
  select sum(ip.amount_cents) as pagado
  from public.invoice_payments ip where ip.invoice_id = i.id
) p on true
where not i.is_annulled
  and i.ncf_type is distinct from 'B04'
  and i.total_cents > coalesce(p.pagado, 0)
group by co.trade_name, 2
order by co.trade_name, 2;
