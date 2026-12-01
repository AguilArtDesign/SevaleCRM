-- Los webhooks de la tienda actualizaban la operación con los importes de una sola tienda, así que
-- una operación con Seratus y Pali quedaba con el total de la última que avisó. La operación siempre
-- es la suma de sus pedidos de tienda: se recalcula una sola vez para corregir las filas afectadas.
UPDATE `order_operations` o
JOIN (
  SELECT `operation_id`,
         SUM(`subtotal`) AS `subtotal`,
         SUM(`discount_total`) AS `discount_total`,
         SUM(`shipping_total`) AS `shipping_total`,
         SUM(`total`) AS `total`
  FROM `orders`
  GROUP BY `operation_id`
) t ON t.`operation_id` = o.`id`
SET o.`subtotal` = t.`subtotal`,
    o.`discount_total` = t.`discount_total`,
    o.`shipping_total` = t.`shipping_total`,
    o.`total` = t.`total`;
