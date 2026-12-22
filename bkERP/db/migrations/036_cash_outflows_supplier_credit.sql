-- Migration 036: Registrar si un comprobante de egreso acreditó saldo a favor directo al proveedor
-- (sin modificar ni afectar ningún registro histórico existente: los anteriores quedan en 0).

ALTER TABLE cash_outflows
  ADD COLUMN IF NOT EXISTS supplier_credit_added numeric(18, 2) NOT NULL DEFAULT 0;
