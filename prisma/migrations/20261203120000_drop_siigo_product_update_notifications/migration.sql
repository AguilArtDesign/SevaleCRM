-- Las actualizaciones de inventario que envía n8n ya no avisan en la campana: un día con muchas
-- sincronizaciones acumulaba decenas de avisos repetidos que no aportaban nada, y el cambio ya queda
-- en la ficha del producto y en los eventos en vivo del inventario. Las filas que ya existían se
-- eliminan una sola vez junto con el cambio.
DELETE FROM `notifications`
WHERE `type` = 'SIIGO_PRODUCT_UPDATED';
