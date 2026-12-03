-- Marca el aviso manual al cliente desde el panel de Envíos. Mientras sea NULL, logística puede
-- enviar la transportadora y la guía; después de enviarlo la acción queda deshabilitada.
ALTER TABLE `shipments`
  ADD COLUMN `notified_at` DATETIME(3) NULL;
