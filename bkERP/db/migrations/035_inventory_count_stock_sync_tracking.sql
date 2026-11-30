-- Seguimiento de stock al momento de contar y registro de cambios al actualizar stock en cierres de inventario

ALTER TABLE inventory_count_lines
  ADD COLUMN IF NOT EXISTS stock_at_count numeric(18, 4),
  ADD COLUMN IF NOT EXISTS last_sync_change jsonb;

-- Para líneas que ya tienen unidades contadas en un cierre abierto actual, inicializar stock_at_count
UPDATE inventory_count_lines l
SET stock_at_count = l.expected_quantity
FROM inventory_counts c
WHERE l.count_id = c.id
  AND c.status = 'open'
  AND l.counted_quantity > 0
  AND l.stock_at_count IS NULL;

COMMENT ON COLUMN inventory_count_lines.stock_at_count IS
  'Stock real del sistema al momento de registrar/actualizar counted_quantity, usado para descontar ventas o sumar entradas posteriores al conteo.';
COMMENT ON COLUMN inventory_count_lines.last_sync_change IS
  'Detalle del cambio aplicado a esta línea al sincronizar/actualizar el stock del sistema durante el conteo.';
