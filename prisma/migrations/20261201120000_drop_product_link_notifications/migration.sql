-- Vincular o refrescar un producto dejó de avisar en la campana: ese movimiento ya queda en la
-- ficha del producto y en el resultado de la vinculación. Solo la actualización que envía n8n sigue
-- creando notificaciones. Las filas que ya existían se eliminan una sola vez junto con el cambio.
DELETE FROM `notifications`
WHERE `type` IN ('PRODUCT_LINKED', 'PRODUCT_LINK_UPDATED');
