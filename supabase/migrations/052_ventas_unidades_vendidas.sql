-- Vencimientos: registrar las unidades sueltas vendidas.
--
-- Una línea puede cargarse en cajas y en unidades sueltas (fraccionables). Cuando a una línea
-- solo le quedan unidades y se marca vendida, la venta se registraba con 0 cajas y la línea
-- quedaba con cantidad_unidades = 0: las unidades vendidas no quedaban en ningún lado y el
-- «monto vendido» de /vencimientos/por-vencer no las valorizaba.
--
-- Aditiva: default 0, el código anterior sigue funcionando igual.
-- Al 2026-12-11 no había ninguna venta de ese tipo registrada (nada que recuperar).
--
-- APLICAR ANTES DE PUBLICAR el código que la usa (base gestionstock en DigitalOcean).

alter table public.vencimientos_detalle_ventas
  add column if not exists unidades_vendidas integer not null default 0;

comment on column public.vencimientos_detalle_ventas.unidades_vendidas is
  'Unidades sueltas (fraccionables) vendidas en este registro; cantidad_vendida es en cajas.';
