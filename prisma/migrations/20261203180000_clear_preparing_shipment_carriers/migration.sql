-- El formulario enviaba la transportadora por defecto («Coordinadora») incluso cuando el envío
-- apenas quedaba en «Preparando», donde todavía no se conoce. Las filas creadas así se limpian una
-- sola vez: un envío en Preparando solo guarda estado y nota. No toca los envíos antiguos que ya
-- tienen guía ni los despachos internos, que no tienen estado.
UPDATE `shipments`
SET `carrier` = NULL
WHERE UPPER(`status`) = 'PREPARING'
  AND `carrier` IS NOT NULL
  AND (`tracking_number` IS NULL OR `tracking_number` = '');
