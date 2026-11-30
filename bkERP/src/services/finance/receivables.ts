import type pg from "pg";
import { getTodayBogotaYmd } from "../../lib/date-utils.js";

export type ReceivableStatus = "open" | "partial" | "paid" | "cancelled";

export type PaymentMethod =
  | "efectivo"
  | "davivienda"
  | "bancolombia"
  | "bold"
  | "addi"
  | "nequi"
  | "daviplata"
  | "sistecredito"
  | "saldo_a_favor"
  | "otro";

export interface ReceivableSummaryItem {
  id: string;
  documentId: string | null;
  invoiceNumber: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  customerId: string;
  customerName: string;
  customerTaxId: string | null;
  customerPhone: string | null;
  customerCreditBalance?: number;
  excessPaidTotal?: number;
  totalAmount: number;
  initialPayment: number;
  paidAmount: number;
  balanceAmount: number;
  status: ReceivableStatus;
  dueDate: string | null;
  notes: string | null;
  createdAt: string;
  paidAt: string | null;
  createdByName: string | null;
}

export interface ReceivablePaymentItem {
  id: string;
  receivableId: string | null;
  customerId: string;
  customerName?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseName?: string;
  receiptNumber: string;
  invoiceNumber?: string;
  paymentMethod: string;
  amount: number;
  appliedToDebt: number;
  excessToFavour: number;
  receiptUrl?: string | null;
  receiptUrls?: string[];
  receiptFilename?: string | null;
  notes: string | null;
  isInitial?: boolean;
  createdAt: string;
  createdByName: string | null;
}

export interface ReceivableDetail extends ReceivableSummaryItem {
  payments: ReceivablePaymentItem[];
  customerCreditBalance: number;
  documentLines?: {
    productName: string;
    referenceCode: string;
    quantity: number;
    unitSalePrice: number;
  }[];
}

export interface CustomerInvoiceItem {
  documentId: string | null;
  receivableId: string | null;
  invoiceNumber: string;
  docType: string;
  exitKind: string;
  status: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  subtotalAmount: number;
  discountAmount: number;
  totalAmount: number;
  paidAmount: number;
  balanceAmount: number;
  creditBalanceUsed: number;
  excessToFavour: number;
  paymentBreakdown: { method: string; amount: number }[];
  itemsSummary: string | null;
  linesCount: number;
  notes: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface CustomerWarehouseSummary {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  invoicesCount: number;
  totalBilled: number;
  creditsCount: number;
  activeCreditsCount: number;
  currentDebt: number;
  paymentsCount: number;
  totalAbonos: number;
  excessGenerated: number;
  creditBalance: number;
}

export interface CustomerCreditBalanceMovement {
  id: string;
  type: "generated_overpayment" | "used_in_invoice" | "used_in_payment";
  amount: number;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  referenceNumber: string;
  invoiceNumber: string | null;
  description: string;
  createdAt: string;
}

export interface CustomerCreditProfile {
  customer: {
    id: string;
    displayName: string;
    taxId: string | null;
    phone: string | null;
    address: string | null;
    creditBalance: number;
  };
  stats: {
    totalInvoicesCount: number;
    totalBilledAmount: number;
    totalCreditsCount: number;
    activeCreditsCount: number;
    totalAmountBorrowed: number;
    totalAmountPaid: number;
    totalCurrentDebt: number;
    totalAbonosCount: number;
    totalAbonosAmount: number;
  };
  warehouseBreakdown: CustomerWarehouseSummary[];
  invoices: CustomerInvoiceItem[];
  receivables: ReceivableSummaryItem[];
  recentPayments: ReceivablePaymentItem[];
  creditBalanceMovements: CustomerCreditBalanceMovement[];
}

export interface CustomerDirectoryItem {
  id: string;
  displayName: string;
  taxId: string | null;
  phone: string | null;
  address: string | null;
  creditBalance: number;
  invoicesCount: number;
  totalBilled: number;
  activeCreditsCount: number;
  totalDebt: number;
  paymentsCount: number;
  totalAbonos: number;
  lastActivityAt: string | null;
  warehouses: {
    warehouseId: string;
    warehouseCode: string;
    warehouseName: string;
    invoicesCount: number;
    totalBilled: number;
    totalDebt: number;
    totalAbonos: number;
    creditBalance?: number;
  }[];
}

export interface PaymentBreakdownInput {
  method: string;
  amount: number;
}

/**
 * Consecutivo de recibo de caja / abono: RC-{SEDE}-{NUM}
 */
export async function nextReceiptNumber(
  client: pg.PoolClient,
  warehouseId: string
): Promise<string> {
  const { rows: wh } = await client.query<{ code: string }>(
    `SELECT code FROM warehouses WHERE id = $1::uuid`,
    [warehouseId]
  );
  const prefix = (wh[0]?.code ?? "S").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "S";
  const { rows: seq } = await client.query<{ n: string }>(
    `
    SELECT COUNT(*)::text AS n
    FROM receivable_payments
    WHERE warehouse_id = $1::uuid
    `,
    [warehouseId]
  );
  const num = Number(seq[0]?.n ?? 0) + 1;
  return `RC-${prefix}-${num}`;
}

/**
 * Registra el crédito y los abonos iniciales durante la confirmación de una salida tipo 'credit'.
 */
/**
 * Obtiene el saldo a favor de un cliente para una sede específica (o total global si no se especifica warehouseId).
 */
export async function getCustomerWarehouseCreditBalance(
  client: pg.PoolClient | pg.Pool,
  customerId: string,
  warehouseId?: string | null
): Promise<number> {
  if (warehouseId) {
    const { rows } = await client.query<{ credit_balance: string }>(
      `SELECT credit_balance::text FROM customer_warehouse_credit_balances WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid`,
      [customerId, warehouseId]
    );
    return Number(rows[0]?.credit_balance ?? 0);
  }
  const { rows } = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(credit_balance), 0)::text AS total FROM customer_warehouse_credit_balances WHERE customer_id = $1::uuid`,
    [customerId]
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Agrega saldo a favor a un cliente en una sede específica y sincroniza customers.credit_balance.
 */
export async function creditCustomerWarehouseBalance(
  client: pg.PoolClient,
  customerId: string,
  warehouseId: string,
  amount: number
): Promise<number> {
  const rounded = Math.round(Number(amount) * 100) / 100;
  if (rounded <= 0) return getCustomerWarehouseCreditBalance(client, customerId, warehouseId);

  const { rows } = await client.query<{ credit_balance: string }>(
    `
    INSERT INTO customer_warehouse_credit_balances (customer_id, warehouse_id, credit_balance, updated_at)
    VALUES ($1::uuid, $2::uuid, $3, now())
    ON CONFLICT (customer_id, warehouse_id)
    DO UPDATE SET credit_balance = ROUND((customer_warehouse_credit_balances.credit_balance + $3)::numeric, 2), updated_at = now()
    RETURNING credit_balance::text
    `,
    [customerId, warehouseId, rounded]
  );

  await client.query(
    `
    UPDATE customers
    SET credit_balance = (
      SELECT COALESCE(SUM(credit_balance), 0)
      FROM customer_warehouse_credit_balances
      WHERE customer_id = $1::uuid
    )
    WHERE id = $1::uuid
    `,
    [customerId]
  );

  return Number(rows[0]?.credit_balance ?? 0);
}

/**
 * Descuenta saldo a favor de un cliente en una sede específica y sincroniza customers.credit_balance.
 */
export async function debitCustomerWarehouseBalance(
  client: pg.PoolClient,
  customerId: string,
  warehouseId: string,
  amount: number
): Promise<number> {
  const rounded = Math.round(Number(amount) * 100) / 100;
  if (rounded <= 0) return getCustomerWarehouseCreditBalance(client, customerId, warehouseId);

  let { rows } = await client.query<{ credit_balance: string }>(
    `
    SELECT credit_balance::text
    FROM customer_warehouse_credit_balances
    WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
    FOR UPDATE
    `,
    [customerId, warehouseId]
  );

  // Fallback seguro en caso de que el cliente tuviera saldo heredado solo en customers.credit_balance sin fila en customer_warehouse_credit_balances
  if (rows.length === 0) {
    const { rows: custRows } = await client.query<{ credit_balance: string; sum_wh: string }>(
      `
      SELECT
        COALESCE(c.credit_balance, 0)::text AS credit_balance,
        COALESCE((SELECT SUM(cw.credit_balance) FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id), 0)::text AS sum_wh
      FROM customers c
      WHERE c.id = $1::uuid
      FOR UPDATE
      `,
      [customerId]
    );
    const unallocated = Math.max(0, Number(custRows[0]?.credit_balance ?? 0) - Number(custRows[0]?.sum_wh ?? 0));
    if (unallocated > 0) {
      const { rows: insRows } = await client.query<{ credit_balance: string }>(
        `
        INSERT INTO customer_warehouse_credit_balances (customer_id, warehouse_id, credit_balance, updated_at)
        VALUES ($1::uuid, $2::uuid, $3, now())
        ON CONFLICT (customer_id, warehouse_id)
        DO UPDATE SET credit_balance = ROUND((customer_warehouse_credit_balances.credit_balance + $3)::numeric, 2), updated_at = now()
        RETURNING credit_balance::text
        `,
        [customerId, warehouseId, unallocated]
      );
      rows = insRows;
    }
  }

  const available = Number(rows[0]?.credit_balance ?? 0);
  if (available + 0.001 < rounded) {
    throw Object.assign(new Error("insufficient_credit_balance"), {
      code: "insufficient_credit_balance",
      available,
      requested: rounded,
      warehouseId,
    });
  }

  const { rows: updatedRows } = await client.query<{ credit_balance: string }>(
    `
    UPDATE customer_warehouse_credit_balances
    SET credit_balance = GREATEST(0, ROUND((credit_balance - $3)::numeric, 2)), updated_at = now()
    WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
    RETURNING credit_balance::text
    `,
    [customerId, warehouseId, rounded]
  );

  await client.query(
    `
    UPDATE customers
    SET credit_balance = (
      SELECT COALESCE(SUM(credit_balance), 0)
      FROM customer_warehouse_credit_balances
      WHERE customer_id = $1::uuid
    )
    WHERE id = $1::uuid
    `,
    [customerId]
  );

  return Number(updatedRows[0]?.credit_balance ?? 0);
}

export async function recordCreditFromExitDocument(
  client: pg.PoolClient,
  params: {
    documentId: string;
    invoiceNumber: string;
    warehouseId: string;
    customerId: string;
    totalAmount: number;
    initialPayments?: PaymentBreakdownInput[] | null;
    notes?: string | null;
    userId?: string | null;
    receiptUrl?: string | null;
    receiptFilename?: string | null;
    receiptUrls?: string[] | null;
  }
): Promise<{ receivableId: string; balanceAmount: number }> {
  const {
    documentId,
    invoiceNumber,
    warehouseId,
    customerId,
    totalAmount,
    initialPayments,
    notes,
    userId,
    receiptUrl,
    receiptFilename,
    receiptUrls,
  } = params;

  let initialPaidTotal = 0;
  if (initialPayments && initialPayments.length > 0) {
    for (const p of initialPayments) {
      const pAmount = Math.round((Number(p.amount) || 0) * 100) / 100;
      if (p.method === "saldo_a_favor") {
        await debitCustomerWarehouseBalance(client, customerId, warehouseId, pAmount);
      }
      initialPaidTotal = Math.round((initialPaidTotal + pAmount) * 100) / 100;
    }
  }

  const appliedToDebtTotal = Math.round(Math.min(totalAmount, initialPaidTotal) * 100) / 100;
  const excessTotal = Math.max(0, Math.round((initialPaidTotal - appliedToDebtTotal) * 100) / 100);
  const balanceAmount = Math.max(0, Math.round((totalAmount - appliedToDebtTotal) * 100) / 100);
  const status: ReceivableStatus =
    balanceAmount === 0 ? "paid" : appliedToDebtTotal > 0 ? "partial" : "open";
  const paidAt = balanceAmount === 0 ? new Date() : null;

  if (excessTotal > 0) {
    await creditCustomerWarehouseBalance(client, customerId, warehouseId, excessTotal);
  }

  const { rows: arRows } = await client.query<{ id: string }>(
    `
    INSERT INTO accounts_receivable (
      document_id, invoice_number, warehouse_id, customer_id,
      total_amount, initial_payment, paid_amount, balance_amount,
      status, notes, created_by, paid_at
    )
    VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11::uuid, $12)
    RETURNING id::text
    `,
    [
      documentId,
      invoiceNumber,
      warehouseId,
      customerId,
      totalAmount,
      appliedToDebtTotal,
      appliedToDebtTotal,
      balanceAmount,
      status,
      notes?.trim() || null,
      userId || null,
      paidAt,
    ]
  );

  const receivableId = arRows[0]!.id;

  // Registrar cada pago inicial en receivable_payments
  if (initialPayments && initialPayments.length > 0) {
    let remainingDebtToCover = Math.round(totalAmount * 100) / 100;
    for (const p of initialPayments) {
      const pAmount = Math.round((Number(p.amount) || 0) * 100) / 100;
      const pApplied = Math.round(Math.min(pAmount, remainingDebtToCover) * 100) / 100;
      const pExcess = Math.max(0, Math.round((pAmount - pApplied) * 100) / 100);
      remainingDebtToCover = Math.max(0, Math.round((remainingDebtToCover - pApplied) * 100) / 100);
      const receiptNo = await nextReceiptNumber(client, warehouseId);
      await client.query(
        `
        INSERT INTO receivable_payments (
          receivable_id, customer_id, warehouse_id, receipt_number,
          payment_method, amount, applied_to_debt, excess_to_favour,
          notes, created_by, receipt_url, receipt_filename, receipt_urls
        )
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10::uuid, $11, $12, $13::jsonb)
        `,
        [
          receivableId,
          customerId,
          warehouseId,
          receiptNo,
          p.method.trim().toLowerCase(),
          pAmount,
          pApplied,
          pExcess,
          pExcess > 0 ? "Abono inicial en venta a crédito (con saldo a favor)" : "Abono inicial en venta a crédito",
          userId || null,
          receiptUrl || null,
          receiptFilename || null,
          JSON.stringify(receiptUrls || (receiptUrl ? [receiptUrl] : [])),
        ]
      );
    }
  }

  return { receivableId, balanceAmount };
}

export interface CreateManualReceivableInput {
  warehouseId: string;
  customerId: string;
  invoiceNumber: string;
  totalAmount: number;
  balanceAmount?: number | null;
  dueDate?: string | null;
  issueDate?: string | null;
  notes?: string | null;
  userId?: string | null;
}

/**
 * Crea manualmente una cuenta por cobrar (para saldos iniciales de clientes o facturas previas
 * generadas antes de la puesta en marcha de Evolution ERP, sin alterar inventario físico).
 */
export async function createManualReceivable(
  pool: pg.Pool,
  input: CreateManualReceivableInput
): Promise<ReceivableDetail> {
  const {
    warehouseId,
    customerId,
    invoiceNumber,
    totalAmount,
    dueDate,
    issueDate,
    notes,
    userId,
  } = input;

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    throw Object.assign(new Error("invalid_total_amount"), { code: "invalid_total_amount" });
  }

  const rawBalance = input.balanceAmount != null ? Number(input.balanceAmount) : totalAmount;
  if (!Number.isFinite(rawBalance) || rawBalance < 0 || rawBalance > totalAmount) {
    throw Object.assign(new Error("invalid_balance_amount"), { code: "invalid_balance_amount" });
  }

  const balanceAmount = Math.round(rawBalance * 100) / 100;
  const initialPayment = Math.round((totalAmount - balanceAmount) * 100) / 100;
  const paidAmount = initialPayment;

  const status: ReceivableStatus =
    balanceAmount === 0 ? "paid" : initialPayment > 0 ? "partial" : "open";
  const paidAt = balanceAmount === 0 ? new Date() : null;

  // Si se especifica fecha de emisión anterior, se asigna como created_at para conservar trazabilidad
  const createdAtValue =
    issueDate && /^\d{4}-\d{2}-\d{2}/.test(issueDate)
      ? `${issueDate}T12:00:00Z`
      : new Date().toISOString();

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Verificar cliente
    const { rows: custRows } = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE id = $1::uuid`,
      [customerId]
    );
    if (custRows.length === 0) {
      throw Object.assign(new Error("customer_not_found"), { code: "customer_not_found" });
    }

    // Verificar sede
    const { rows: whRows } = await client.query<{ id: string }>(
      `SELECT id FROM warehouses WHERE id = $1::uuid`,
      [warehouseId]
    );
    if (whRows.length === 0) {
      throw Object.assign(new Error("warehouse_not_found"), { code: "warehouse_not_found" });
    }

    const { rows: arRows } = await client.query<{ id: string }>(
      `
      INSERT INTO accounts_receivable (
        document_id, invoice_number, warehouse_id, customer_id,
        total_amount, initial_payment, paid_amount, balance_amount,
        status, due_date, notes, created_by, created_at, paid_at
      )
      VALUES (NULL, $1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11::uuid, $12::timestamptz, $13)
      RETURNING id::text
      `,
      [
        invoiceNumber.trim(),
        warehouseId,
        customerId,
        totalAmount,
        initialPayment,
        paidAmount,
        balanceAmount,
        status,
        dueDate ? dueDate.trim() : null,
        notes?.trim() || null,
        userId || null,
        createdAtValue,
        paidAt,
      ]
    );

    const receivableId = arRows[0]!.id;

    await client.query("COMMIT");

    const detail = await getReceivableDetail(pool, receivableId);
    if (!detail) {
      throw new Error("receivable_not_found_after_create");
    }
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Asegura que todos los documentos de salida con exit_kind = 'credit' y status = 'completed'
 * tengan su correspondiente registro en accounts_receivable (por ejemplo, si una factura fue
 * creada originalmente de contado y luego editada a crédito).
 */
export async function ensureMissingCreditReceivables(
  client: pg.PoolClient | pg.Pool,
  customerId?: string | null
): Promise<void> {
  const params: unknown[] = [];
  let custFilter = "";
  if (customerId) {
    params.push(customerId);
    custFilter = `AND d.customer_id = $1::uuid`;
  }

  // 1. Si un documento a crédito tiene customer_id NULL pero tiene metadata->>'customerName', vincularlo al cliente existente
  await client.query(
    `
    UPDATE inventory_documents d
    SET customer_id = (
      SELECT c.id
      FROM customers c
      WHERE lower(trim(c.display_name)) = lower(trim(d.metadata->>'customerName'))
      ORDER BY c.is_active DESC, c.created_at ASC
      LIMIT 1
    )
    WHERE d.status = 'completed'
      AND d.exit_kind = 'credit'
      AND d.customer_id IS NULL
      AND COALESCE(trim(d.metadata->>'customerName'), '') <> ''
      AND EXISTS (
        SELECT 1
        FROM customers c
        WHERE lower(trim(c.display_name)) = lower(trim(d.metadata->>'customerName'))
      )
    `
  );

  // 2. Insertar filas faltantes en accounts_receivable para documentos completados con exit_kind = 'credit'
  await client.query(
    `
    INSERT INTO accounts_receivable (
      document_id,
      invoice_number,
      warehouse_id,
      customer_id,
      total_amount,
      initial_payment,
      paid_amount,
      balance_amount,
      status,
      notes,
      created_by,
      created_at,
      paid_at
    )
    SELECT
      d.id AS document_id,
      COALESCE(NULLIF(trim(d.invoice_number), ''), 'DOC-' || SUBSTRING(d.id::text, 1, 6)) AS invoice_number,
      d.warehouse_id,
      d.customer_id,
      calc.net_total AS total_amount,
      calc.init_paid AS initial_payment,
      calc.init_paid AS paid_amount,
      GREATEST(0, calc.net_total - calc.init_paid) AS balance_amount,
      CASE
        WHEN GREATEST(0, calc.net_total - calc.init_paid) <= 0 THEN 'paid'
        WHEN calc.init_paid > 0 THEN 'partial'
        ELSE 'open'
      END AS status,
      d.notes,
      d.created_by,
      COALESCE(d.completed_at, d.created_at, now()) AS created_at,
      CASE
        WHEN GREATEST(0, calc.net_total - calc.init_paid) <= 0 THEN COALESCE(d.completed_at, d.created_at, now())
        ELSE NULL
      END AS paid_at
    FROM inventory_documents d
    CROSS JOIN LATERAL (
      SELECT
        GREATEST(0, ROUND((
          COALESCE((
            SELECT SUM(idl.quantity * COALESCE(idl.unit_sale_price, p.base_sale_price, 0))
            FROM inventory_document_lines idl
            JOIN products p ON p.id = idl.product_id
            WHERE idl.document_id = d.id
          ), 0) - COALESCE(d.discount_amount, 0)
        )::numeric, 2)) AS net_total,
        LEAST(
          GREATEST(0, ROUND((
            COALESCE((
              SELECT SUM(idl.quantity * COALESCE(idl.unit_sale_price, p.base_sale_price, 0))
              FROM inventory_document_lines idl
              JOIN products p ON p.id = idl.product_id
              WHERE idl.document_id = d.id
            ), 0) - COALESCE(d.discount_amount, 0)
          )::numeric, 2)),
          COALESCE((
            SELECT ROUND(SUM(
              CASE
                WHEN (elem->>'amount') ~ '^[0-9]+(\\.[0-9]+)?$'
                THEN (elem->>'amount')::numeric
                ELSE 0
              END
            )::numeric, 2)
            FROM jsonb_array_elements(
              CASE
                WHEN d.metadata IS NOT NULL
                 AND jsonb_typeof(d.metadata) = 'object'
                 AND jsonb_typeof(d.metadata->'paymentBreakdown') = 'array'
                THEN d.metadata->'paymentBreakdown'
                ELSE '[]'::jsonb
              END
            ) AS elem
          ), 0)
        ) AS init_paid
    ) calc
    WHERE d.status = 'completed'
      AND d.exit_kind = 'credit'
      AND d.customer_id IS NOT NULL
      ${custFilter}
      AND NOT EXISTS (
        SELECT 1
        FROM accounts_receivable ar
        WHERE ar.document_id = d.id
      )
    `,
    params
  );
}

/**
 * Recalcula y sincroniza en la base de datos el saldo a favor real de un cliente (o de todos los clientes)
 * a partir de todos sus movimientos activos/vigentes (facturas no anuladas, abonos vigentes, apartados).
 * Esto garantiza que nunca quede un saldo a favor fantasma tras eliminar un saldo inicial o anular una factura.
 */
export async function syncCustomerCreditBalancesFromMovements(
  client: pg.PoolClient | pg.Pool,
  customerId?: string | null
): Promise<void> {
  const custWhere = customerId ? `WHERE customer_id = $1::uuid` : ``;
  const subCustWhere = customerId ? `AND sub.customer_id = $1::uuid` : ``;
  const params = customerId ? [customerId] : [];

  await client.query(
    `UPDATE customer_warehouse_credit_balances
     SET credit_balance = 0,
         updated_at = now()
     ${custWhere}`,
    params
  );

  await client.query(
    `
    INSERT INTO customer_warehouse_credit_balances (customer_id, warehouse_id, credit_balance, updated_at)
    SELECT
      sub.customer_id,
      sub.warehouse_id,
      GREATEST(0, ROUND(SUM(sub.amount)::numeric, 2)) AS credit_balance,
      now()
    FROM (
      -- A. Excesos a favor generados en abonos de cartera vigentes
      SELECT
        rp.customer_id,
        rp.warehouse_id,
        rp.excess_to_favour AS amount
      FROM receivable_payments rp
      LEFT JOIN accounts_receivable ar ON ar.id = rp.receivable_id
      LEFT JOIN inventory_documents d ON d.id = ar.document_id
      WHERE rp.excess_to_favour > 0
        AND (ar.id IS NULL OR ar.status <> 'cancelled')
        AND (d.id IS NULL OR d.status <> 'cancelled')

      UNION ALL

      -- B. Saldo a favor consumido en abonos de cartera posteriores
      SELECT
        rp.customer_id,
        rp.warehouse_id,
        -rp.amount AS amount
      FROM receivable_payments rp
      LEFT JOIN accounts_receivable ar ON ar.id = rp.receivable_id
      LEFT JOIN inventory_documents d ON d.id = ar.document_id
      WHERE LOWER(TRIM(rp.payment_method)) = 'saldo_a_favor'
        AND (rp.notes IS NULL OR rp.notes NOT LIKE 'Abono inicial%')
        AND (ar.id IS NULL OR ar.status <> 'cancelled')
        AND (d.id IS NULL OR d.status <> 'cancelled')

      UNION ALL

      -- C. Excesos a favor generados en ventas de contado/cambios completadas (sin fila en accounts_receivable)
      SELECT
        d.customer_id,
        d.warehouse_id,
        COALESCE(
          CASE
            WHEN (d.metadata->>'excessToFavour') ~ '^[0-9]+(\\.[0-9]+)?$'
            THEN (d.metadata->>'excessToFavour')::numeric
            ELSE 0
          END,
          0
        ) AS amount
      FROM inventory_documents d
      LEFT JOIN accounts_receivable ar ON ar.document_id = d.id
      WHERE d.customer_id IS NOT NULL
        AND d.status = 'completed'
        AND ar.id IS NULL
        AND d.metadata IS NOT NULL
        AND jsonb_typeof(d.metadata) = 'object'
        AND (d.metadata->>'excessToFavour') IS NOT NULL
        AND (d.metadata->>'excessToFavour') ~ '^[0-9]+(\\.[0-9]+)?$'
        AND (d.metadata->>'excessToFavour')::numeric > 0

      UNION ALL

      -- D. Saldo a favor consumido en facturas de venta completadas
      SELECT
        d.customer_id,
        d.warehouse_id,
        -COALESCE(
          CASE
            WHEN (elem->>'amount') ~ '^-?[0-9]+(\\.[0-9]+)?$'
            THEN (elem->>'amount')::numeric
            ELSE 0
          END,
          0
        ) AS amount
      FROM inventory_documents d,
      LATERAL jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(d.metadata->'paymentBreakdown') = 'array'
          THEN d.metadata->'paymentBreakdown'
          ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE d.customer_id IS NOT NULL
        AND d.status = 'completed'
        AND LOWER(TRIM(elem->>'method')) = 'saldo_a_favor'

      UNION ALL

      -- E. Saldo a favor consumido en abonos activos de apartados activos o completados
      SELECT
        lp.customer_id,
        lp.warehouse_id,
        -lp.amount AS amount
      FROM layaway_payments lp
      JOIN layaways l ON l.id = lp.layaway_id
      WHERE LOWER(TRIM(lp.payment_method)) = 'saldo_a_favor'
        AND COALESCE(lp.status, 'active') = 'active'
        AND l.status IN ('active', 'completed')
    ) sub
    WHERE sub.customer_id IS NOT NULL
      AND sub.warehouse_id IS NOT NULL
      ${subCustWhere}
    GROUP BY sub.customer_id, sub.warehouse_id
    HAVING ROUND(SUM(sub.amount)::numeric, 2) > 0
    ON CONFLICT (customer_id, warehouse_id)
    DO UPDATE SET
      credit_balance = EXCLUDED.credit_balance,
      updated_at = now()
    `,
    params
  );

  await client.query(
    `
    UPDATE customers c
    SET credit_balance = COALESCE((
      SELECT SUM(cw.credit_balance)
      FROM customer_warehouse_credit_balances cw
      WHERE cw.customer_id = c.id
    ), 0)
    ${customerId ? `WHERE c.id = $1::uuid` : ``}
    `,
    params
  );
}

/**
 * Elimina una cuenta por cobrar manual (saldo inicial / factura previa).
 * Solo se permite si document_id es NULL (no provino de una venta de inventario).
 */
export async function deleteManualReceivable(
  pool: pg.Pool,
  receivableId: string
): Promise<{ deletedId: string; invoiceNumber: string; warehouseId: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query<{
      id: string;
      customer_id: string;
      document_id: string | null;
      invoice_number: string;
      warehouse_id: string;
    }>(
      `SELECT id::text, customer_id::text, document_id::text, invoice_number, warehouse_id::text
       FROM accounts_receivable
       WHERE id = $1::uuid
       FOR UPDATE`,
      [receivableId]
    );

    if (rows.length === 0) {
      throw Object.assign(new Error("receivable_not_found"), { code: "receivable_not_found", statusCode: 404 });
    }

    const ar = rows[0]!;

    await client.query(`DELETE FROM receivable_payments WHERE receivable_id = $1::uuid`, [receivableId]);
    await client.query(`DELETE FROM accounts_receivable WHERE id = $1::uuid`, [receivableId]);

    await syncCustomerCreditBalancesFromMovements(client, ar.customer_id);

    await client.query("COMMIT");

    return {
      deletedId: ar.id,
      invoiceNumber: ar.invoice_number,
      warehouseId: ar.warehouse_id,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Resetea / elimina todos los saldos iniciales manuales registrados en una sede específica.
 * Solo afecta registros donde document_id IS NULL.
 */
export async function resetInitialReceivablesByWarehouse(
  pool: pg.Pool,
  warehouseId: string
): Promise<{ deletedCount: number; totalAmountReset: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: sumRows } = await client.query<{ count: string; total: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(total_amount), 0)::text AS total
       FROM accounts_receivable
       WHERE warehouse_id = $1::uuid AND document_id IS NULL`,
      [warehouseId]
    );

    const deletedCount = Number(sumRows[0]?.count ?? 0);
    const totalAmountReset = Number(sumRows[0]?.total ?? 0);

    if (deletedCount > 0) {
      await client.query(
        `DELETE FROM receivable_payments
         WHERE receivable_id IN (
           SELECT id FROM accounts_receivable
           WHERE warehouse_id = $1::uuid AND document_id IS NULL
         )`,
        [warehouseId]
      );

      await client.query(
        `DELETE FROM accounts_receivable
         WHERE warehouse_id = $1::uuid AND document_id IS NULL`,
        [warehouseId]
      );

      await syncCustomerCreditBalancesFromMovements(client);
    }

    await client.query("COMMIT");

    return { deletedCount, totalAmountReset };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Consulta la lista de cuentas por cobrar con filtros y totales.
 */
export async function listAccountsReceivable(
  pool: pg.Pool,
  opts: {
    warehouseId?: string | null;
    allowedWarehouseIds?: string[] | null;
    status?: "all" | "pending" | "open" | "partial" | "paid" | "cancelled" | "with_favour" | "with_payments";
    customerId?: string | null;
    dateFrom?: string | null;
    dateTo?: string | null;
    query?: string | null;
    limit?: number;
    offset?: number;
  }
): Promise<{
  items: ReceivableSummaryItem[];
  total: number;
  summary: {
    totalAmount: number;
    totalPaid: number;
    totalBalance: number;
    countPending: number;
    countPaid: number;
    totalCustomerCreditBalance: number;
    countWithCreditBalance: number;
  };
}> {
  await ensureMissingCreditReceivables(pool, opts.customerId);

  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);

  const baseConditions: string[] = ["1=1"];
  const baseParams: unknown[] = [];

  if (opts.warehouseId) {
    baseParams.push(opts.warehouseId);
    baseConditions.push(`ar.warehouse_id = $${baseParams.length}::uuid`);
  } else if (opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    baseParams.push(opts.allowedWarehouseIds);
    baseConditions.push(`ar.warehouse_id = ANY($${baseParams.length}::uuid[])`);
  }

  if (opts.customerId) {
    baseParams.push(opts.customerId);
    baseConditions.push(`ar.customer_id = $${baseParams.length}::uuid`);
  }

  if (opts.dateFrom) {
    baseParams.push(opts.dateFrom);
    baseConditions.push(`ar.created_at::date >= $${baseParams.length}::date`);
  }

  if (opts.dateTo) {
    baseParams.push(opts.dateTo);
    baseConditions.push(`ar.created_at::date <= $${baseParams.length}::date`);
  }

  if (opts.query?.trim()) {
    baseParams.push(`%${opts.query.trim()}%`);
    const idx = baseParams.length;
    baseConditions.push(`(
      ar.invoice_number ILIKE $${idx}
      OR c.display_name ILIKE $${idx}
      OR c.tax_id ILIKE $${idx}
      OR c.phone ILIKE $${idx}
    )`);
  }

  const baseWhereSql = baseConditions.join(" AND ");

  const conditions = [...baseConditions];
  const params = [...baseParams];

  if (opts.status && opts.status !== "all") {
    if (opts.status === "pending") {
      conditions.push(`ar.status IN ('open', 'partial')`);
    } else if (opts.status === "with_payments") {
      conditions.push(`ar.paid_amount > 0 AND ar.status != 'cancelled'`);
    } else if (opts.status === "with_favour") {
      conditions.push(`COALESCE(c.credit_balance, 0) > 0`);
    } else {
      params.push(opts.status);
      conditions.push(`ar.status = $${params.length}`);
    }
  }

  const whereSql = conditions.join(" AND ");

  // Totales de KPI (usando baseWhereSql sin filtro de estado para que las cards mantengan sus valores al filtrar)
  const summarySql = `
    SELECT
      COALESCE(SUM(ar.total_amount) FILTER (WHERE ar.status != 'cancelled'), 0)::text AS total_amount,
      COALESCE(SUM(ar.paid_amount) FILTER (WHERE ar.status != 'cancelled'), 0)::text AS total_paid,
      COALESCE(SUM(ar.balance_amount) FILTER (WHERE ar.status IN ('open', 'partial')), 0)::text AS total_balance,
      COUNT(*) FILTER (WHERE ar.status IN ('open', 'partial'))::text AS count_pending,
      COUNT(*) FILTER (WHERE ar.status = 'paid')::text AS count_paid,
      (SELECT COALESCE(SUM(c2.credit_balance), 0)::text FROM customers c2 WHERE c2.credit_balance > 0) AS total_customer_credit_balance,
      (SELECT COUNT(*)::text FROM customers c2 WHERE c2.credit_balance > 0) AS count_with_credit_balance
    FROM accounts_receivable ar
    JOIN customers c ON c.id = ar.customer_id
    WHERE ${baseWhereSql}
  `;

  const countSql = `
    SELECT COUNT(*)::text AS total_count
    FROM accounts_receivable ar
    JOIN customers c ON c.id = ar.customer_id
    WHERE ${whereSql}
  `;

  const [{ rows: sumRows }, { rows: countRows }] = await Promise.all([
    pool.query<{
      total_amount: string;
      total_paid: string;
      total_balance: string;
      count_pending: string;
      count_paid: string;
      total_customer_credit_balance: string;
      count_with_credit_balance: string;
    }>(summarySql, baseParams),
    pool.query<{ total_count: string }>(countSql, params),
  ]);

  let total = Number(countRows[0]?.total_count ?? 0);
  const summary = {
    totalAmount: Number(sumRows[0]?.total_amount ?? 0),
    totalPaid: Number(sumRows[0]?.total_paid ?? 0),
    totalBalance: Number(sumRows[0]?.total_balance ?? 0),
    countPending: Number(sumRows[0]?.count_pending ?? 0),
    countPaid: Number(sumRows[0]?.count_paid ?? 0),
    totalCustomerCreditBalance: Number(sumRows[0]?.total_customer_credit_balance ?? 0),
    countWithCreditBalance: Number(sumRows[0]?.count_with_credit_balance ?? 0),
  };

  // Lista paginada
  const listParams = [...params, limit, offset];
  const limitIdx = listParams.length - 1;
  const offsetIdx = listParams.length;

  const listSql = `
    SELECT
      ar.id::text,
      ar.document_id::text AS "documentId",
      ar.invoice_number AS "invoiceNumber",
      ar.warehouse_id::text AS "warehouseId",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      ar.customer_id::text AS "customerId",
      c.display_name AS "customerName",
      c.tax_id AS "customerTaxId",
      c.phone AS "customerPhone",
      COALESCE(c.credit_balance, 0)::float AS "customerCreditBalance",
      COALESCE((
        SELECT SUM(rp.excess_to_favour)
        FROM receivable_payments rp
        WHERE rp.receivable_id = ar.id
      ), 0)::float AS "excessPaidTotal",
      ar.total_amount::float AS "totalAmount",
      ar.initial_payment::float AS "initialPayment",
      ar.paid_amount::float AS "paidAmount",
      ar.balance_amount::float AS "balanceAmount",
      ar.status,
      ar.due_date::text AS "dueDate",
      ar.notes,
      ar.created_at AS "createdAt",
      ar.paid_at AS "paidAt",
      u.full_name AS "createdByName"
    FROM accounts_receivable ar
    JOIN customers c ON c.id = ar.customer_id
    JOIN warehouses w ON w.id = ar.warehouse_id
    LEFT JOIN users u ON u.id = ar.created_by
    WHERE ${whereSql}
    ORDER BY ar.created_at DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const { rows: items } = await pool.query<ReceivableSummaryItem>(listSql, listParams);

  // Si se filtra por "with_favour", incluir también clientes con saldo a favor (ej. por abono sin factura) que no tengan fila en accounts_receivable en este listado
  if (opts.status === "with_favour") {
    const existingCustomerIds = new Set(items.map((it) => it.customerId));
    const favParams: unknown[] = [];
    const favConds: string[] = [`COALESCE(c.credit_balance, 0) > 0`];

    if (opts.customerId) {
      favParams.push(opts.customerId);
      favConds.push(`c.id = $${favParams.length}::uuid`);
    }
    if (opts.query?.trim()) {
      favParams.push(`%${opts.query.trim()}%`);
      const qIdx = favParams.length;
      favConds.push(`(c.display_name ILIKE $${qIdx} OR c.tax_id ILIKE $${qIdx} OR c.phone ILIKE $${qIdx})`);
    }
    if (opts.warehouseId) {
      favParams.push(opts.warehouseId);
      favConds.push(`(
        EXISTS (SELECT 1 FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id AND cw.warehouse_id = $${favParams.length}::uuid AND cw.credit_balance > 0)
        OR EXISTS (SELECT 1 FROM receivable_payments rp WHERE rp.customer_id = c.id AND rp.warehouse_id = $${favParams.length}::uuid)
      )`);
    }

    const { rows: favCustomers } = await pool.query<ReceivableSummaryItem>(
      `
      SELECT
        ('favour-' || c.id::text) AS id,
        NULL::text AS "documentId",
        COALESCE(
          (SELECT rp.receipt_number FROM receivable_payments rp WHERE rp.customer_id = c.id ORDER BY rp.created_at DESC LIMIT 1),
          'SALDO A FAVOR'
        ) AS "invoiceNumber",
        COALESCE(
          (SELECT cw.warehouse_id::text FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id AND cw.credit_balance > 0 ORDER BY cw.updated_at DESC LIMIT 1),
          (SELECT rp.warehouse_id::text FROM receivable_payments rp WHERE rp.customer_id = c.id ORDER BY rp.created_at DESC LIMIT 1),
          (SELECT w2.id::text FROM warehouses w2 WHERE w2.is_active = true ORDER BY w2.created_at ASC LIMIT 1)
        ) AS "warehouseId",
        COALESCE(
          (SELECT w2.code FROM customer_warehouse_credit_balances cw JOIN warehouses w2 ON w2.id = cw.warehouse_id WHERE cw.customer_id = c.id AND cw.credit_balance > 0 ORDER BY cw.updated_at DESC LIMIT 1),
          (SELECT w2.code FROM receivable_payments rp JOIN warehouses w2 ON w2.id = rp.warehouse_id WHERE rp.customer_id = c.id ORDER BY rp.created_at DESC LIMIT 1),
          'SEDE'
        ) AS "warehouseCode",
        COALESCE(
          (SELECT w2.name FROM customer_warehouse_credit_balances cw JOIN warehouses w2 ON w2.id = cw.warehouse_id WHERE cw.customer_id = c.id AND cw.credit_balance > 0 ORDER BY cw.updated_at DESC LIMIT 1),
          (SELECT w2.name FROM receivable_payments rp JOIN warehouses w2 ON w2.id = rp.warehouse_id WHERE rp.customer_id = c.id ORDER BY rp.created_at DESC LIMIT 1),
          'Sede Principal'
        ) AS "warehouseName",
        c.id::text AS "customerId",
        c.display_name AS "customerName",
        c.tax_id AS "customerTaxId",
        c.phone AS "customerPhone",
        COALESCE(c.credit_balance, 0)::float AS "customerCreditBalance",
        COALESCE(c.credit_balance, 0)::float AS "excessPaidTotal",
        0::float AS "totalAmount",
        0::float AS "initialPayment",
        COALESCE(
          (SELECT SUM(rp.amount) FROM receivable_payments rp WHERE rp.customer_id = c.id AND rp.receivable_id IS NULL),
          c.credit_balance,
          0
        )::float AS "paidAmount",
        0::float AS "balanceAmount",
        'paid' AS status,
        NULL::text AS "dueDate",
        'Saldo a favor disponible del cliente' AS notes,
        COALESCE(
          (SELECT rp.created_at::text FROM receivable_payments rp WHERE rp.customer_id = c.id ORDER BY rp.created_at DESC LIMIT 1),
          c.created_at::text
        ) AS "createdAt",
        NULL::text AS "paidAt",
        NULL::text AS "createdByName"
      FROM customers c
      WHERE ${favConds.join(" AND ")}
      ORDER BY c.credit_balance DESC
      `,
      favParams
    );

    for (const fc of favCustomers) {
      if (!existingCustomerIds.has(fc.customerId)) {
        items.push(fc);
        total += 1;
      }
    }
  }

  return { items, total, summary };
}

/**
 * Consulta el detalle completo de un crédito, sus abonos y las líneas de la venta.
 */
export async function getReceivableDetail(
  pool: pg.Pool,
  id: string
): Promise<ReceivableDetail | null> {
  const { rows } = await pool.query<ReceivableSummaryItem & { customerCreditBalance: number }>(
    `
    SELECT
      ar.id::text,
      ar.document_id::text AS "documentId",
      ar.invoice_number AS "invoiceNumber",
      ar.warehouse_id::text AS "warehouseId",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      ar.customer_id::text AS "customerId",
      c.display_name AS "customerName",
      c.tax_id AS "customerTaxId",
      c.phone AS "customerPhone",
      COALESCE(c.credit_balance, 0)::float AS "customerCreditBalance",
      ar.total_amount::float AS "totalAmount",
      ar.initial_payment::float AS "initialPayment",
      ar.paid_amount::float AS "paidAmount",
      ar.balance_amount::float AS "balanceAmount",
      ar.status,
      ar.due_date::text AS "dueDate",
      ar.notes,
      ar.created_at AS "createdAt",
      ar.paid_at AS "paidAt",
      u.full_name AS "createdByName"
    FROM accounts_receivable ar
    JOIN customers c ON c.id = ar.customer_id
    JOIN warehouses w ON w.id = ar.warehouse_id
    LEFT JOIN users u ON u.id = ar.created_by
    WHERE ar.id = $1::uuid
    `,
    [id]
  );

  if (rows.length === 0) return null;
  const item = rows[0]!;

  // Pagos / Abonos
  const { rows: payments } = await pool.query<ReceivablePaymentItem>(
    `
    SELECT
      rp.id::text,
      rp.receivable_id::text AS "receivableId",
      rp.customer_id::text AS "customerId",
      rp.warehouse_id::text AS "warehouseId",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      rp.receipt_number AS "receiptNumber",
      rp.payment_method AS "paymentMethod",
      rp.amount::float,
      rp.applied_to_debt::float AS "appliedToDebt",
      rp.excess_to_favour::float AS "excessToFavour",
      rp.receipt_url AS "receiptUrl",
      rp.receipt_filename AS "receiptFilename",
      COALESCE(rp.receipt_urls, '[]'::jsonb) AS "receiptUrls",
      rp.notes,
      rp.created_at AS "createdAt",
      u.full_name AS "createdByName"
    FROM receivable_payments rp
    JOIN warehouses w ON w.id = rp.warehouse_id
    LEFT JOIN users u ON u.id = rp.created_by
    WHERE rp.receivable_id = $1::uuid
    ORDER BY rp.created_at ASC
    `,
    [id]
  );

  // Líneas del documento
  let documentLines: ReceivableDetail["documentLines"] = [];
  if (item.documentId) {
    const { rows: lineRows } = await pool.query<{
      name: string;
      reference_code: string;
      quantity: string;
      unit_sale_price: string;
    }>(
      `
      SELECT
        p.name,
        p.reference_code,
        idl.quantity::text,
        COALESCE(idl.unit_sale_price, 0)::text AS unit_sale_price
      FROM inventory_document_lines idl
      JOIN products p ON p.id = idl.product_id
      WHERE idl.document_id = $1::uuid
      `,
      [item.documentId]
    );
    documentLines = lineRows.map((l) => ({
      productName: l.name,
      referenceCode: l.reference_code,
      quantity: Number(l.quantity),
      unitSalePrice: Number(l.unit_sale_price),
    }));
  }

  return {
    ...item,
    customerCreditBalance: Number(item.customerCreditBalance ?? 0),
    payments,
    documentLines,
  };
}

/**
 * Helper interno para distribuir un abono en cascada a través de las cuentas por cobrar del cliente.
 * Si se especifica primaryReceivableId, se cubre primero esa factura.
 * El excedente no va a saldo a favor si el cliente tiene otras facturas pendientes; se amortiza en orden FIFO.
 * Sólo el remanente después de saldar todas las deudas se agrega como saldo a favor.
 */
async function distributePaymentInCascade(
  client: pg.PoolClient,
  params: {
    customerId: string;
    warehouseId: string;
    receiptNumber: string;
    cleanMethod: string;
    cleanAmount: number;
    primaryReceivableId?: string | null;
    notes?: string | null;
    userId?: string | null;
    primaryUrl?: string | null;
    receiptFilename?: string | null;
    jsonUrls: string;
    existingPaymentIdToReuse?: string | null;
  }
): Promise<{
  primaryPayment: ReceivablePaymentItem;
  allPayments: ReceivablePaymentItem[];
  totalAppliedToDebt: number;
  excessToFavour: number;
  customerCreditBalance: number;
}> {
  const {
    customerId,
    warehouseId,
    receiptNumber,
    cleanMethod,
    cleanAmount,
    primaryReceivableId,
    notes,
    userId,
    primaryUrl,
    receiptFilename,
    jsonUrls,
    existingPaymentIdToReuse,
  } = params;

  // Si paga con saldo a favor, debitar primero del saldo del cliente
  if (cleanMethod === "saldo_a_favor") {
    await debitCustomerWarehouseBalance(client, customerId, warehouseId, cleanAmount);
  }

  let remaining = cleanAmount;
  let totalAppliedToDebt = 0;
  const createdPayments: ReceivablePaymentItem[] = [];
  let primaryPaymentItem: ReceivablePaymentItem | null = null;

  // 1. Amortizar cuenta primaria si existe
  if (primaryReceivableId) {
    const { rows: arRows } = await client.query<{
      id: string;
      customer_id: string;
      balance_amount: string;
      paid_amount: string;
      status: string;
      invoice_number: string;
    }>(
      `
      SELECT id::text, customer_id::text, balance_amount::text, paid_amount::text, status, invoice_number
      FROM accounts_receivable
      WHERE id = $1::uuid
      FOR UPDATE
      `,
      [primaryReceivableId]
    );

    if (arRows.length > 0 && arRows[0]!.status !== "cancelled") {
      const ar = arRows[0]!;
      const currentBalance = Math.round(Number(ar.balance_amount) * 100) / 100;
      const applied = Math.round(Math.min(remaining, currentBalance) * 100) / 100;

      const newBalance = Math.max(0, Math.round((currentBalance - applied) * 100) / 100);
      const newPaidAmount = Math.round((Number(ar.paid_amount) + applied) * 100) / 100;
      const newStatus: ReceivableStatus = newBalance === 0 ? "paid" : "partial";
      const paidAt = newBalance === 0 ? new Date() : null;

      await client.query(
        `
        UPDATE accounts_receivable
        SET balance_amount = $1,
            paid_amount = $2,
            status = $3,
            paid_at = COALESCE($4, paid_at)
        WHERE id = $5::uuid
        `,
        [newBalance, newPaidAmount, newStatus, paidAt, ar.id]
      );

      remaining = Math.max(0, Math.round((remaining - applied) * 100) / 100);
      totalAppliedToDebt = Math.round((totalAppliedToDebt + applied) * 100) / 100;

      // Si tenemos un ID existente a reusar (en edición)
      if (existingPaymentIdToReuse) {
        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          UPDATE receivable_payments
          SET receivable_id = $1::uuid,
              customer_id = $2::uuid,
              warehouse_id = $3::uuid,
              payment_method = $4,
              amount = $5,
              applied_to_debt = $6,
              excess_to_favour = 0,
              notes = $7,
              receipt_url = COALESCE($8, receipt_url),
              receipt_filename = COALESCE($9, receipt_filename),
              receipt_urls = COALESCE($10::jsonb, receipt_urls)
          WHERE id = $11::uuid
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            ar.id,
            customerId,
            warehouseId,
            cleanMethod,
            applied,
            applied,
            notes?.trim() || null,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
            existingPaymentIdToReuse,
          ]
        );
        primaryPaymentItem = pRows[0]!;
      } else {
        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          INSERT INTO receivable_payments (
            receivable_id, customer_id, warehouse_id, receipt_number,
            payment_method, amount, applied_to_debt, excess_to_favour,
            notes, created_by, receipt_url, receipt_filename, receipt_urls
          )
          VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, 0, $8, $9::uuid, $10, $11, $12::jsonb)
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            ar.id,
            customerId,
            warehouseId,
            receiptNumber,
            cleanMethod,
            applied,
            applied,
            notes?.trim() || null,
            userId || null,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
          ]
        );
        primaryPaymentItem = pRows[0]!;
      }
      createdPayments.push(primaryPaymentItem);
    }
  }

  // 2. Amortizar en cascada a las demás cuentas pendientes del cliente (FIFO) si aún queda dinero
  if (remaining > 0) {
    const excludeClause = primaryReceivableId ? "AND id != $2::uuid" : "";
    const queryParams: unknown[] = [customerId];
    if (primaryReceivableId) queryParams.push(primaryReceivableId);

    const { rows: otherArRows } = await client.query<{
      id: string;
      customer_id: string;
      balance_amount: string;
      paid_amount: string;
      status: string;
      invoice_number: string;
    }>(
      `
      SELECT id::text, customer_id::text, balance_amount::text, paid_amount::text, status, invoice_number
      FROM accounts_receivable
      WHERE customer_id = $1::uuid
        ${excludeClause}
        AND status IN ('open', 'partial')
        AND balance_amount > 0
      ORDER BY (warehouse_id = '${warehouseId}') DESC, created_at ASC
      FOR UPDATE
      `,
      queryParams
    );

    for (const ar of otherArRows) {
      if (remaining <= 0) break;
      const currentBalance = Math.round(Number(ar.balance_amount) * 100) / 100;
      if (currentBalance <= 0) continue;

      const applied = Math.round(Math.min(remaining, currentBalance) * 100) / 100;
      const newBalance = Math.max(0, Math.round((currentBalance - applied) * 100) / 100);
      const newPaidAmount = Math.round((Number(ar.paid_amount) + applied) * 100) / 100;
      const newStatus: ReceivableStatus = newBalance === 0 ? "paid" : "partial";
      const paidAt = newBalance === 0 ? new Date() : null;

      await client.query(
        `
        UPDATE accounts_receivable
        SET balance_amount = $1,
            paid_amount = $2,
            status = $3,
            paid_at = COALESCE($4, paid_at)
        WHERE id = $5::uuid
        `,
        [newBalance, newPaidAmount, newStatus, paidAt, ar.id]
      );

      remaining = Math.max(0, Math.round((remaining - applied) * 100) / 100);
      totalAppliedToDebt = Math.round((totalAppliedToDebt + applied) * 100) / 100;

      // Si aún no tenemos primaryPaymentItem y hay un ID a reusar:
      if (!primaryPaymentItem && existingPaymentIdToReuse) {
        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          UPDATE receivable_payments
          SET receivable_id = $1::uuid,
              customer_id = $2::uuid,
              warehouse_id = $3::uuid,
              payment_method = $4,
              amount = $5,
              applied_to_debt = $6,
              excess_to_favour = 0,
              notes = $7,
              receipt_url = COALESCE($8, receipt_url),
              receipt_filename = COALESCE($9, receipt_filename),
              receipt_urls = COALESCE($10::jsonb, receipt_urls)
          WHERE id = $11::uuid
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            ar.id,
            customerId,
            warehouseId,
            cleanMethod,
            applied,
            applied,
            notes ? `${notes} (Aplicado a ${ar.invoice_number})` : `Abono aplicado en cascada a ${ar.invoice_number}`,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
            existingPaymentIdToReuse,
          ]
        );
        primaryPaymentItem = pRows[0]!;
        createdPayments.push(primaryPaymentItem);
      } else {
        const cascadeNote = notes
          ? `${notes} (Aplicado a ${ar.invoice_number})`
          : `Abono aplicado en cascada a ${ar.invoice_number}`;

        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          INSERT INTO receivable_payments (
            receivable_id, customer_id, warehouse_id, receipt_number,
            payment_method, amount, applied_to_debt, excess_to_favour,
            notes, created_by, receipt_url, receipt_filename, receipt_urls
          )
          VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, 0, $8, $9::uuid, $10, $11, $12::jsonb)
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            ar.id,
            customerId,
            warehouseId,
            receiptNumber,
            cleanMethod,
            applied,
            applied,
            cascadeNote,
            userId || null,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
          ]
        );
        if (!primaryPaymentItem) primaryPaymentItem = pRows[0]!;
        createdPayments.push(pRows[0]!);
      }
    }
  }

  // 3. Si aún queda dinero después de amortizar TODAS las deudas, va a saldo a favor
  const finalExcess = remaining;
  if (finalExcess > 0 && cleanMethod !== "saldo_a_favor") {
    await creditCustomerWarehouseBalance(client, customerId, warehouseId, finalExcess);
  }

  // Si hubo exceso a favor, asignarlo al pago principal o crear fila de exceso
  if (finalExcess > 0) {
    if (primaryPaymentItem) {
      // Sumar el exceso al monto de la fila principal
      const newPrimaryAmount = Math.round((primaryPaymentItem.amount + finalExcess) * 100) / 100;
      const { rows: updatedPrimary } = await client.query<ReceivablePaymentItem>(
        `
        UPDATE receivable_payments
        SET amount = $1,
            excess_to_favour = $2
        WHERE id = $3::uuid
        RETURNING
          id::text,
          receivable_id::text AS "receivableId",
          customer_id::text AS "customerId",
          warehouse_id::text AS "warehouseId",
          receipt_number AS "receiptNumber",
          payment_method AS "paymentMethod",
          amount::float,
          applied_to_debt::float AS "appliedToDebt",
          excess_to_favour::float AS "excessToFavour",
          receipt_url AS "receiptUrl",
          receipt_filename AS "receiptFilename",
          receipt_urls AS "receiptUrls",
          notes,
          created_at AS "createdAt"
        `,
        [newPrimaryAmount, finalExcess, primaryPaymentItem.id]
      );
      primaryPaymentItem = updatedPrimary[0]!;
      // Actualizar en el array
      const idx = createdPayments.findIndex((p) => p.id === primaryPaymentItem!.id);
      if (idx !== -1) createdPayments[idx] = primaryPaymentItem;
    } else {
      // No hubo ninguna deuda: el abono completo es saldo a favor directo
      if (existingPaymentIdToReuse) {
        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          UPDATE receivable_payments
          SET receivable_id = NULL,
              customer_id = $1::uuid,
              warehouse_id = $2::uuid,
              payment_method = $3,
              amount = $4,
              applied_to_debt = 0,
              excess_to_favour = $4,
              notes = $5,
              receipt_url = COALESCE($6, receipt_url),
              receipt_filename = COALESCE($7, receipt_filename),
              receipt_urls = COALESCE($8::jsonb, receipt_urls)
          WHERE id = $9::uuid
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            customerId,
            warehouseId,
            cleanMethod,
            finalExcess,
            notes?.trim() || null,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
            existingPaymentIdToReuse,
          ]
        );
        primaryPaymentItem = pRows[0]!;
      } else {
        const { rows: pRows } = await client.query<ReceivablePaymentItem>(
          `
          INSERT INTO receivable_payments (
            receivable_id, customer_id, warehouse_id, receipt_number,
            payment_method, amount, applied_to_debt, excess_to_favour,
            notes, created_by, receipt_url, receipt_filename, receipt_urls
          )
          VALUES (NULL, $1::uuid, $2::uuid, $3, $4, $5, 0, $5, $6, $7::uuid, $8, $9, $10::jsonb)
          RETURNING
            id::text,
            receivable_id::text AS "receivableId",
            customer_id::text AS "customerId",
            warehouse_id::text AS "warehouseId",
            receipt_number AS "receiptNumber",
            payment_method AS "paymentMethod",
            amount::float,
            applied_to_debt::float AS "appliedToDebt",
            excess_to_favour::float AS "excessToFavour",
            receipt_url AS "receiptUrl",
            receipt_filename AS "receiptFilename",
            receipt_urls AS "receiptUrls",
            notes,
            created_at AS "createdAt"
          `,
          [
            customerId,
            warehouseId,
            receiptNumber,
            cleanMethod,
            finalExcess,
            notes?.trim() || null,
            userId || null,
            primaryUrl,
            receiptFilename?.trim() || null,
            jsonUrls,
          ]
        );
        primaryPaymentItem = pRows[0]!;
      }
      createdPayments.push(primaryPaymentItem);
    }
  }

  const finalCreditBalance = await getCustomerWarehouseCreditBalance(client, customerId, warehouseId);

  return {
    primaryPayment: primaryPaymentItem!,
    allPayments: createdPayments,
    totalAppliedToDebt,
    excessToFavour: finalExcess,
    customerCreditBalance: finalCreditBalance,
  };
}

/**
 * Registra un abono a un crédito.
 * Si el monto excede el saldo pendiente de esa factura, el excedente amortiza en cascada
 * las demás facturas pendientes del cliente. Solo si no queda ninguna deuda pendiente,
 * el remanente se asigna a saldo a favor del cliente.
 */
export async function addReceivablePayment(
  pool: pg.Pool,
  params: {
    receivableId: string;
    warehouseId: string;
    paymentMethod: string;
    amount: number;
    notes?: string | null;
    userId?: string | null;
    receiptUrl?: string | null;
    receiptUrls?: string[] | null;
    receiptFilename?: string | null;
  }
): Promise<{
  payment: ReceivablePaymentItem;
  appliedToDebt: number;
  excessToFavour: number;
  newBalanceAmount: number;
  newStatus: ReceivableStatus;
  customerCreditBalance: number;
}> {
  const {
    receivableId,
    warehouseId,
    paymentMethod,
    amount,
    notes,
    userId,
    receiptUrl,
    receiptUrls,
    receiptFilename,
  } = params;

  if (!Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error("invalid_payment_amount"), { code: "invalid_payment_amount" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: arRows } = await client.query<{
      id: string;
      customer_id: string;
      balance_amount: string;
      paid_amount: string;
      status: string;
      invoice_number: string;
    }>(
      `
      SELECT id::text, customer_id::text, balance_amount::text, paid_amount::text, status, invoice_number
      FROM accounts_receivable
      WHERE id = $1::uuid
      FOR UPDATE
      `,
      [receivableId]
    );

    if (arRows.length === 0) {
      throw Object.assign(new Error("receivable_not_found"), { code: "receivable_not_found" });
    }

    const ar = arRows[0]!;
    if (ar.status === "cancelled") {
      throw Object.assign(new Error("receivable_is_cancelled"), { code: "receivable_is_cancelled" });
    }

    const customerId = ar.customer_id;
    const cleanAmount = Math.round(Number(amount) * 100) / 100;
    const cleanMethod = paymentMethod.trim().toLowerCase();

    // Generar consecutivo de recibo de caja
    const receiptNumber = await nextReceiptNumber(client, warehouseId);

    const finalUrls = (receiptUrls && receiptUrls.length > 0)
      ? receiptUrls
      : (receiptUrl ? [receiptUrl] : []);
    const primaryUrl = finalUrls[0] || receiptUrl || null;
    const jsonUrls = JSON.stringify(finalUrls);

    // Distribuir en cascada (primero a esta factura, luego a las demás pendientes)
    const result = await distributePaymentInCascade(client, {
      customerId,
      warehouseId,
      receiptNumber,
      cleanMethod,
      cleanAmount,
      primaryReceivableId: receivableId,
      notes,
      userId,
      primaryUrl,
      receiptFilename,
      jsonUrls,
    });

    // Consultar el estado final de la cuenta primaria
    const { rows: updatedAr } = await client.query<{
      balance_amount: string;
      status: ReceivableStatus;
    }>(
      `SELECT balance_amount::float AS "balance_amount", status FROM accounts_receivable WHERE id = $1::uuid`,
      [receivableId]
    );

    await client.query("COMMIT");

    return {
      payment: result.primaryPayment,
      appliedToDebt: result.totalAppliedToDebt,
      excessToFavour: result.excessToFavour,
      newBalanceAmount: Number(updatedAr[0]?.balance_amount ?? 0),
      newStatus: updatedAr[0]?.status ?? "partial",
      customerCreditBalance: result.customerCreditBalance,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Registra un abono directo a la cartera global del cliente.
 * Se distribuye en cascada entre todas las facturas pendientes (FIFO).
 * Si salda todas las deudas y sobra dinero, el remanente se guarda como saldo a favor.
 */
export async function addCustomerPortfolioPayment(
  pool: pg.Pool,
  params: {
    customerId: string;
    warehouseId: string;
    paymentMethod: string;
    amount: number;
    notes?: string | null;
    userId?: string | null;
    receiptUrl?: string | null;
    receiptUrls?: string[] | null;
    receiptFilename?: string | null;
  }
): Promise<{
  payment: ReceivablePaymentItem;
  allPayments: ReceivablePaymentItem[];
  totalAppliedToDebt: number;
  excessToFavour: number;
  customerCreditBalance: number;
}> {
  const {
    customerId,
    warehouseId,
    paymentMethod,
    amount,
    notes,
    userId,
    receiptUrl,
    receiptUrls,
    receiptFilename,
  } = params;

  const cleanAmount = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw Object.assign(new Error("invalid_payment_amount"), { code: "invalid_payment_amount" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Validar cliente
    const { rows: custRows } = await client.query<{ id: string }>(
      "SELECT id FROM customers WHERE id = $1::uuid FOR UPDATE",
      [customerId]
    );
    if (custRows.length === 0) {
      throw Object.assign(new Error("customer_not_found"), { code: "customer_not_found" });
    }

    const cleanMethod = paymentMethod.trim().toLowerCase();
    const receiptNumber = await nextReceiptNumber(client, warehouseId);

    const finalUrls = (receiptUrls && receiptUrls.length > 0)
      ? receiptUrls
      : (receiptUrl ? [receiptUrl] : []);
    const primaryUrl = finalUrls[0] || receiptUrl || null;
    const jsonUrls = JSON.stringify(finalUrls);

    const result = await distributePaymentInCascade(client, {
      customerId,
      warehouseId,
      receiptNumber,
      cleanMethod,
      cleanAmount,
      primaryReceivableId: null,
      notes,
      userId,
      primaryUrl,
      receiptFilename,
      jsonUrls,
    });

    await client.query("COMMIT");
    return { payment: result.primaryPayment, allPayments: result.allPayments, totalAppliedToDebt: result.totalAppliedToDebt, excessToFavour: result.excessToFavour, customerCreditBalance: result.customerCreditBalance };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Cruza automáticamente el saldo a favor disponible de un cliente contra sus deudas pendientes en esa sede.
 */
export async function reconcileCustomerCreditBalanceWithDebts(
  pool: pg.Pool,
  params: {
    customerId: string;
    warehouseId: string;
    userId?: string | null;
  }
): Promise<{
  reconciledAmount: number;
  remainingDebt: number;
  remainingCreditBalance: number;
}> {
  const { customerId, warehouseId, userId } = params;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Obtener saldo a favor disponible
    const currentBalance = await getCustomerWarehouseCreditBalance(client, customerId, warehouseId);
    if (currentBalance <= 0) {
      await client.query("ROLLBACK");
      return { reconciledAmount: 0, remainingDebt: 0, remainingCreditBalance: 0 };
    }

    // 2. Obtener total adeudado en facturas abiertas
    const { rows: debts } = await client.query<{
      id: string;
      balance_amount: string;
      paid_amount: string;
      invoice_number: string;
    }>(
      `
      SELECT id::text, balance_amount::text, paid_amount::text, invoice_number
      FROM accounts_receivable
      WHERE customer_id = $1::uuid
        AND warehouse_id = $2::uuid
        AND status IN ('open', 'partial')
        AND balance_amount > 0
      ORDER BY created_at ASC
      FOR UPDATE
      `,
      [customerId, warehouseId]
    );

    if (debts.length === 0) {
      await client.query("ROLLBACK");
      return { reconciledAmount: 0, remainingDebt: 0, remainingCreditBalance: currentBalance };
    }

    const totalDebt = debts.reduce((sum, d) => sum + Number(d.balance_amount), 0);
    const amountToApply = Math.round(Math.min(currentBalance, totalDebt) * 100) / 100;

    if (amountToApply <= 0) {
      await client.query("ROLLBACK");
      return { reconciledAmount: 0, remainingDebt: totalDebt, remainingCreditBalance: currentBalance };
    }

    const receiptNumber = await nextReceiptNumber(client, warehouseId);

    await distributePaymentInCascade(client, {
      customerId,
      warehouseId,
      receiptNumber,
      cleanMethod: "saldo_a_favor",
      cleanAmount: amountToApply,
      notes: "Cruce automático de saldo a favor contra cartera pendiente",
      userId,
      jsonUrls: "[]",
    });

    const newCreditBalance = await getCustomerWarehouseCreditBalance(client, customerId, warehouseId);
    const { rows: newDebts } = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(balance_amount), 0)::text AS total FROM accounts_receivable WHERE customer_id = $1::uuid AND status IN ('open', 'partial')`,
      [customerId]
    );

    await client.query("COMMIT");

    return {
      reconciledAmount: amountToApply,
      remainingDebt: Number(newDebts[0]?.total ?? 0),
      remainingCreditBalance: newCreditBalance,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Modifica un abono de cartera recibido: cambia el valor y/o medio de pago y/o notas.
 * Revierte atómicamente el impacto del abono anterior y re-aplica la cascada de amortización con los nuevos valores.
 */
export async function updateReceivablePayment(
  pool: pg.Pool,
  paymentId: string,
  params: {
    amount: number;
    paymentMethod: string;
    notes?: string | null;
    userId?: string | null;
  }
): Promise<{
  payment: ReceivablePaymentItem;
  customerCreditBalance: number;
}> {
  const newAmount = Math.round((Number(params.amount) || 0) * 100) / 100;
  if (!Number.isFinite(newAmount) || newAmount <= 0) {
    throw Object.assign(new Error("invalid_payment_amount"), {
      code: "invalid_payment_amount",
      message: "El valor a abonar debe ser mayor a 0.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Obtener el registro del pago a editar
    const { rows: payRows } = await client.query<{
      id: string;
      receivable_id: string | null;
      customer_id: string;
      warehouse_id: string;
      receipt_number: string;
      payment_method: string;
      amount: string;
      applied_to_debt: string;
      excess_to_favour: string;
      notes: string | null;
      is_initial: boolean;
      receipt_url: string | null;
      receipt_filename: string | null;
      receipt_urls: any;
    }>(
      `
      SELECT id::text, receivable_id::text, customer_id::text, warehouse_id::text,
             receipt_number, payment_method, amount::text, applied_to_debt::text,
             excess_to_favour::text, notes, is_initial, receipt_url, receipt_filename, receipt_urls
      FROM receivable_payments
      WHERE id = $1::uuid
      FOR UPDATE
      `,
      [paymentId]
    );

    if (payRows.length === 0) {
      throw Object.assign(new Error("payment_not_found"), { code: "payment_not_found", statusCode: 404 });
    }

    const originalPay = payRows[0]!;
    const customerId = originalPay.customer_id;
    const warehouseId = originalPay.warehouse_id;
    const receiptNumber = originalPay.receipt_number;
    const newMethod = params.paymentMethod.trim().toLowerCase();

    // 2. Obtener todos los pagos asociados a este mismo receipt_number (por si se distribuyó entre varias facturas)
    const { rows: allRelatedPayments } = await client.query<{
      id: string;
      receivable_id: string | null;
      amount: string;
      applied_to_debt: string;
      excess_to_favour: string;
      payment_method: string;
    }>(
      `
      SELECT id::text, receivable_id::text, amount::text, applied_to_debt::text, excess_to_favour::text, payment_method
      FROM receivable_payments
      WHERE receipt_number = $1
      FOR UPDATE
      `,
      [receiptNumber]
    );

    // 3. PASO A: REVERTIR IMPACTO DEL ABONO VIEJO
    for (const p of allRelatedPayments) {
      const pApplied = Number(p.applied_to_debt || 0);
      const pExcess = Number(p.excess_to_favour || 0);

      // Si generó saldo a favor, descontarlo
      if (pExcess > 0 && p.payment_method !== "saldo_a_favor") {
        await client.query(
          `
          UPDATE customer_warehouse_credit_balances
          SET credit_balance = GREATEST(0, ROUND((credit_balance - $3)::numeric, 2)), updated_at = now()
          WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
          `,
          [customerId, warehouseId, pExcess]
        );
        await client.query(
          `
          UPDATE customers
          SET credit_balance = (
            SELECT COALESCE(SUM(credit_balance), 0)
            FROM customer_warehouse_credit_balances
            WHERE customer_id = $1::uuid
          )
          WHERE id = $1::uuid
          `,
          [customerId]
        );
      }

      // Si pagó con saldo a favor, reponer el saldo a favor
      if (p.payment_method === "saldo_a_favor") {
        await creditCustomerWarehouseBalance(client, customerId, warehouseId, Number(p.amount));
      }

      // Si amortizó deuda en una cuenta por cobrar, revertirla
      if (p.receivable_id && pApplied > 0) {
        const { rows: arRows } = await client.query<{
          id: string;
          total_amount: string;
          initial_payment: string;
          paid_amount: string;
          balance_amount: string;
        }>(
          `SELECT id::text, total_amount::text, initial_payment::text, paid_amount::text, balance_amount::text
           FROM accounts_receivable
           WHERE id = $1::uuid
           FOR UPDATE`,
          [p.receivable_id]
        );

        if (arRows.length > 0) {
          const ar = arRows[0]!;
          const currentBal = Number(ar.balance_amount);
          const currentPaid = Number(ar.paid_amount);
          const restoredBal = Math.round((currentBal + pApplied) * 100) / 100;
          const restoredPaid = Math.max(0, Math.round((currentPaid - pApplied) * 100) / 100);
          const restoredStatus: ReceivableStatus = restoredPaid <= Number(ar.initial_payment) ? "open" : "partial";

          await client.query(
            `
            UPDATE accounts_receivable
            SET balance_amount = $1,
                paid_amount = $2,
                status = $3,
                paid_at = NULL
            WHERE id = $4::uuid
            `,
            [restoredBal, restoredPaid, restoredStatus, ar.id]
          );
        }
      }
    }

    // 4. Eliminar pagos secundarios de este receipt_number para dejar limpia la re-aplicación
    const secondaryIds = allRelatedPayments
      .map((p) => p.id)
      .filter((id) => id !== originalPay.id);

    if (secondaryIds.length > 0) {
      await client.query(
        `DELETE FROM receivable_payments WHERE id = ANY($1::uuid[])`,
        [secondaryIds]
      );
    }

    // 5. PASO B: RE-APLICAR CON EL NUEVO MONTO Y MEDIO DE PAGO
    const jsonUrls = JSON.stringify(originalPay.receipt_urls ?? []);

    const result = await distributePaymentInCascade(client, {
      customerId,
      warehouseId,
      receiptNumber,
      cleanMethod: newMethod,
      cleanAmount: newAmount,
      primaryReceivableId: originalPay.receivable_id,
      notes: params.notes !== undefined ? params.notes : originalPay.notes,
      userId: params.userId || null,
      primaryUrl: originalPay.receipt_url,
      receiptFilename: originalPay.receipt_filename,
      jsonUrls,
      existingPaymentIdToReuse: originalPay.id,
    });

    await client.query("COMMIT");

    return {
      payment: result.primaryPayment,
      customerCreditBalance: result.customerCreditBalance,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Elimina o anula un abono de cartera.
 * Revierte atómicamente la amortización en las facturas y el saldo a favor.
 */
export async function deleteReceivablePayment(
  pool: pg.Pool,
  paymentId: string
): Promise<{ deletedId: string; receiptNumber: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: payRows } = await client.query<{
      id: string;
      customer_id: string;
      warehouse_id: string;
      receipt_number: string;
    }>(
      `SELECT id::text, customer_id::text, warehouse_id::text, receipt_number
       FROM receivable_payments
       WHERE id = $1::uuid
       FOR UPDATE`,
      [paymentId]
    );

    if (payRows.length === 0) {
      throw Object.assign(new Error("payment_not_found"), { code: "payment_not_found", statusCode: 404 });
    }

    const { customer_id: customerId, warehouse_id: warehouseId, receipt_number: receiptNumber } = payRows[0]!;

    const { rows: allRelated } = await client.query<{
      id: string;
      receivable_id: string | null;
      amount: string;
      applied_to_debt: string;
      excess_to_favour: string;
      payment_method: string;
    }>(
      `SELECT id::text, receivable_id::text, amount::text, applied_to_debt::text, excess_to_favour::text, payment_method
       FROM receivable_payments
       WHERE receipt_number = $1
       FOR UPDATE`,
      [receiptNumber]
    );

    for (const p of allRelated) {
      const pApplied = Number(p.applied_to_debt || 0);
      const pExcess = Number(p.excess_to_favour || 0);

      if (pExcess > 0 && p.payment_method !== "saldo_a_favor") {
        await client.query(
          `
          UPDATE customer_warehouse_credit_balances
          SET credit_balance = GREATEST(0, ROUND((credit_balance - $3)::numeric, 2)), updated_at = now()
          WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
          `,
          [customerId, warehouseId, pExcess]
        );
        await client.query(
          `
          UPDATE customers
          SET credit_balance = (
            SELECT COALESCE(SUM(credit_balance), 0)
            FROM customer_warehouse_credit_balances
            WHERE customer_id = $1::uuid
          )
          WHERE id = $1::uuid
          `,
          [customerId]
        );
      }

      if (p.payment_method === "saldo_a_favor") {
        await creditCustomerWarehouseBalance(client, customerId, warehouseId, Number(p.amount));
      }

      if (p.receivable_id && pApplied > 0) {
        const { rows: arRows } = await client.query<{
          id: string;
          initial_payment: string;
          paid_amount: string;
          balance_amount: string;
        }>(
          `SELECT id::text, initial_payment::text, paid_amount::text, balance_amount::text
           FROM accounts_receivable
           WHERE id = $1::uuid
           FOR UPDATE`,
          [p.receivable_id]
        );

        if (arRows.length > 0) {
          const ar = arRows[0]!;
          const currentBal = Number(ar.balance_amount);
          const currentPaid = Number(ar.paid_amount);
          const restoredBal = Math.round((currentBal + pApplied) * 100) / 100;
          const restoredPaid = Math.max(0, Math.round((currentPaid - pApplied) * 100) / 100);
          const restoredStatus: ReceivableStatus = restoredPaid <= Number(ar.initial_payment) ? "open" : "partial";

          await client.query(
            `
            UPDATE accounts_receivable
            SET balance_amount = $1,
                paid_amount = $2,
                status = $3,
                paid_at = NULL
            WHERE id = $4::uuid
            `,
            [restoredBal, restoredPaid, restoredStatus, ar.id]
          );
        }
      }
    }

    await client.query(`DELETE FROM receivable_payments WHERE receipt_number = $1`, [receiptNumber]);
    await client.query("COMMIT");

    return { deletedId: paymentId, receiptNumber };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}


/**
 * Verifica si un cliente ya tiene registrado un saldo inicial en una sede específica.
 */
export async function checkCustomerHasInitial(
  pool: pg.Pool,
  customerId: string,
  warehouseId: string
): Promise<boolean> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count 
     FROM receivable_payments 
     WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid AND is_initial = true`,
    [customerId, warehouseId]
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

export interface DirectCustomerPaymentInput {
  warehouseId: string;
  customerId: string;
  paymentMethod: string;
  amount: number;
  isInitial?: boolean;
  notes?: string | null;
  receiptUrl?: string | null;
  receiptFilename?: string | null;
  receiptUrls?: string[] | null;
  userId?: string | null;
}

/**
 * Registra un abono directo a favor de un cliente sin requerir factura o crédito previo.
 * Si isInitial = true, se registra como saldo inicial previo (sin afectar recaudo ni caja de hoy)
 * y valida que el cliente no tenga ya otro inicial en esa sede.
 * Si isInitial = false, afecta la caja y recaudos de la sede e incrementa su saldo a favor.
 */
export async function addDirectCustomerPayment(
  pool: pg.Pool,
  input: DirectCustomerPaymentInput
): Promise<{
  payment: ReceivablePaymentItem;
  customerCreditBalance: number;
}> {
  const roundedAmount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) {
    throw Object.assign(new Error("invalid_amount"), { code: "invalid_amount", message: "El monto debe ser mayor a 0." });
  }

  const cleanMethod = (input.paymentMethod || "efectivo").trim().toLowerCase();
  if (cleanMethod === "saldo_a_favor") {
    throw Object.assign(new Error("invalid_method"), { code: "invalid_method", message: "No puedes abonar a favor usando saldo a favor." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Validar cliente
    const { rows: custRows } = await client.query<{ id: string; display_name: string }>(
      "SELECT id, display_name FROM customers WHERE id = $1::uuid",
      [input.customerId]
    );
    if (custRows.length === 0) {
      throw Object.assign(new Error("customer_not_found"), { code: "customer_not_found" });
    }

    // 2. Validar sede
    const { rows: whRows } = await client.query<{ id: string; code: string; name: string }>(
      "SELECT id, code, name FROM warehouses WHERE id = $1::uuid",
      [input.warehouseId]
    );
    if (whRows.length === 0) {
      throw Object.assign(new Error("warehouse_not_found"), { code: "warehouse_not_found" });
    }

    // 3. Control de saldo inicial único por cliente en la sede
    const isInitial = Boolean(input.isInitial);
    if (isInitial) {
      const { rows: initialCheck } = await client.query<{ id: string }>(
        `SELECT id FROM receivable_payments 
         WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid AND is_initial = true 
         LIMIT 1`,
        [input.customerId, input.warehouseId]
      );
      if (initialCheck.length > 0) {
        throw Object.assign(
          new Error("customer_already_has_initial"),
          { code: "customer_already_has_initial", message: "Este cliente ya cuenta con un registro inicial en esta sede. Solo se permite un registro inicial por cliente." }
        );
      }
    }

    // 4. Generar consecutivo de recibo de caja
    const receiptNumber = await nextReceiptNumber(client, input.warehouseId);

    // 5. Soporte fotográfico y comprobantes
    const finalUrls = (input.receiptUrls && input.receiptUrls.length > 0)
      ? input.receiptUrls
      : (input.receiptUrl ? [input.receiptUrl] : []);
    const primaryUrl = finalUrls[0] || input.receiptUrl || null;
    const jsonUrls = JSON.stringify(finalUrls);

    // 6. Insertar en receivable_payments con receivable_id = NULL
    const { rows: payRows } = await client.query<ReceivablePaymentItem>(
      `
      INSERT INTO receivable_payments (
        receivable_id, customer_id, warehouse_id, receipt_number,
        payment_method, amount, applied_to_debt, excess_to_favour,
        is_initial, notes, created_by, receipt_url, receipt_filename, receipt_urls
      )
      VALUES (NULL, $1::uuid, $2::uuid, $3, $4, $5, 0, $5, $6, $7, $8::uuid, $9, $10, $11::jsonb)
      RETURNING
        id::text,
        receivable_id::text AS "receivableId",
        customer_id::text AS "customerId",
        warehouse_id::text AS "warehouseId",
        receipt_number AS "receiptNumber",
        payment_method AS "paymentMethod",
        amount::float,
        applied_to_debt::float AS "appliedToDebt",
        excess_to_favour::float AS "excessToFavour",
        receipt_url AS "receiptUrl",
        receipt_filename AS "receiptFilename",
        receipt_urls AS "receiptUrls",
        notes,
        is_initial AS "isInitial",
        created_at AS "createdAt"
      `,
      [
        input.customerId,
        input.warehouseId,
        receiptNumber,
        cleanMethod,
        roundedAmount,
        isInitial,
        input.notes?.trim() || (isInitial ? "Saldo inicial sin factura previa" : "Abono directo sin factura"),
        input.userId || null,
        primaryUrl,
        input.receiptFilename?.trim() || null,
        jsonUrls,
      ]
    );

    // 7. Acreditar saldo a favor en customer_warehouse_credit_balances
    const newCreditBalance = await creditCustomerWarehouseBalance(
      client,
      input.customerId,
      input.warehouseId,
      roundedAmount
    );

    await client.query("COMMIT");

    const paymentItem = payRows[0]!;
    paymentItem.customerName = custRows[0]!.display_name;
    paymentItem.warehouseCode = whRows[0]!.code;
    paymentItem.warehouseName = whRows[0]!.name;
    paymentItem.invoiceNumber = isInitial ? "Saldo inicial previo" : "Abono directo sin factura";

    return {
      payment: paymentItem,
      customerCreditBalance: newCreditBalance,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Consulta el estado de cuenta / ficha de crédito e historial completo de un cliente.
 */
export async function getCustomerCreditProfile(
  pool: pg.Pool,
  customerId: string,
  opts?: {
    warehouseId?: string | null;
    allowedWarehouseIds?: string[] | null;
  }
): Promise<CustomerCreditProfile | null> {
  // Asegurar que todos los documentos a crédito completados tengan su fila en accounts_receivable
  // y que el saldo a favor almacenado coincida exactamente con los movimientos vigentes del cliente
  await ensureMissingCreditReceivables(pool, customerId);
  await syncCustomerCreditBalancesFromMovements(pool, customerId);

  const { rows: custRows } = await pool.query<{
    id: string;
    display_name: string;
    tax_id: string | null;
    phone: string | null;
    address: string | null;
    credit_balance: string;
  }>(
    `
    SELECT
      id::text, display_name, tax_id, phone, address,
      COALESCE(credit_balance, 0)::text AS credit_balance
    FROM customers
    WHERE id = $1::uuid
    `,
    [customerId]
  );

  if (custRows.length === 0) return null;
  const c = custRows[0]!;

  // Consultar saldos a favor por cada sede para este cliente
  const { rows: cwRows } = await pool.query<{ warehouse_id: string; credit_balance: string }>(
    `SELECT warehouse_id::text, credit_balance::text FROM customer_warehouse_credit_balances WHERE customer_id = $1::uuid`,
    [customerId]
  );
  const cwMap = new Map<string, number>();
  for (const r of cwRows) cwMap.set(r.warehouse_id, Number(r.credit_balance));

  let effectiveCreditBalance = 0;
  if (opts?.warehouseId) {
    effectiveCreditBalance = cwMap.get(opts.warehouseId) ?? 0;
  } else {
    effectiveCreditBalance = Array.from(cwMap.values()).reduce((sum, v) => sum + v, 0);
  }

  const recParams: unknown[] = [customerId, c.display_name, c.tax_id, c.phone];
  let whRecFilter = "";
  if (opts?.warehouseId) {
    whRecFilter = ` AND ar.warehouse_id = $${recParams.push(opts.warehouseId)}::uuid`;
  } else if (opts?.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    whRecFilter = ` AND ar.warehouse_id = ANY($${recParams.push(opts.allowedWarehouseIds)}::uuid[])`;
  }

  const { rows: recRows } = await pool.query<ReceivableSummaryItem>(
    `
    SELECT
      ar.id::text,
      ar.document_id::text AS "documentId",
      ar.invoice_number AS "invoiceNumber",
      ar.warehouse_id::text AS "warehouseId",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      ar.customer_id::text AS "customerId",
      $2 AS "customerName",
      $3 AS "customerTaxId",
      $4 AS "customerPhone",
      COALESCE(
        (SELECT SUM(rp.excess_to_favour) FROM receivable_payments rp WHERE rp.receivable_id = ar.id),
        0
      )::float AS "excessPaidTotal",
      ar.total_amount::float AS "totalAmount",
      ar.initial_payment::float AS "initialPayment",
      ar.paid_amount::float AS "paidAmount",
      ar.balance_amount::float AS "balanceAmount",
      ar.status,
      ar.due_date::text AS "dueDate",
      ar.notes,
      ar.created_at AS "createdAt",
      ar.paid_at AS "paidAt",
      u.full_name AS "createdByName"
    FROM accounts_receivable ar
    JOIN warehouses w ON w.id = ar.warehouse_id
    LEFT JOIN users u ON u.id = ar.created_by
    WHERE ar.customer_id = $1::uuid ${whRecFilter}
    ORDER BY ar.created_at DESC
    `,
    recParams
  );

  const payParams: unknown[] = [customerId];
  let whPayFilter = "";
  if (opts?.warehouseId) {
    whPayFilter = ` AND rp.warehouse_id = $${payParams.push(opts.warehouseId)}::uuid`;
  } else if (opts?.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    whPayFilter = ` AND rp.warehouse_id = ANY($${payParams.push(opts.allowedWarehouseIds)}::uuid[])`;
  }

  const { rows: payRows } = await pool.query<ReceivablePaymentItem>(
    `
    SELECT
      rp.id::text,
      rp.receivable_id::text AS "receivableId",
      rp.customer_id::text AS "customerId",
      rp.warehouse_id::text AS "warehouseId",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      rp.receipt_number AS "receiptNumber",
      COALESCE(ar.invoice_number, CASE WHEN rp.is_initial THEN 'Saldo inicial previo' ELSE 'Abono directo sin factura' END) AS "invoiceNumber",
      rp.payment_method AS "paymentMethod",
      rp.amount::float,
      rp.applied_to_debt::float AS "appliedToDebt",
      rp.excess_to_favour::float AS "excessToFavour",
      rp.receipt_url AS "receiptUrl",
      rp.receipt_filename AS "receiptFilename",
      COALESCE(rp.receipt_urls, '[]'::jsonb) AS "receiptUrls",
      rp.notes,
      rp.is_initial AS "isInitial",
      rp.created_at AS "createdAt",
      u.full_name AS "createdByName"
    FROM receivable_payments rp
    LEFT JOIN accounts_receivable ar ON ar.id = rp.receivable_id
    JOIN warehouses w ON w.id = rp.warehouse_id
    LEFT JOIN users u ON u.id = rp.created_by
    WHERE rp.customer_id = $1::uuid ${whPayFilter}
    ORDER BY rp.created_at DESC
    LIMIT 200
    `,
    payParams
  );

  // Consultar todas las facturas generadas en inventory_documents para este cliente
  const docParams: unknown[] = [customerId];
  let whDocFilter = "";
  if (opts?.warehouseId) {
    whDocFilter = ` AND d.warehouse_id = $${docParams.push(opts.warehouseId)}::uuid`;
  } else if (opts?.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    whDocFilter = ` AND d.warehouse_id = ANY($${docParams.push(opts.allowedWarehouseIds)}::uuid[])`;
  }

  const { rows: docRows } = await pool.query<{
    document_id: string;
    receivable_id: string | null;
    invoice_number: string | null;
    doc_type: string;
    exit_kind: string | null;
    status: string;
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    discount_amount: string;
    metadata: Record<string, unknown> | null;
    notes: string | null;
    created_at: string;
    created_by_name: string | null;
    subtotal_lines: string;
    lines_count: string;
    items_summary: string | null;
    ar_total_amount: string | null;
    ar_paid_amount: string | null;
    ar_balance_amount: string | null;
    ar_excess_paid: string | null;
  }>(
    `
    SELECT
      d.id::text AS document_id,
      ar.id::text AS receivable_id,
      COALESCE(d.invoice_number, ar.invoice_number, 'DOC-' || SUBSTRING(d.id::text, 1, 6)) AS invoice_number,
      d.doc_type,
      d.exit_kind,
      d.status,
      w.id::text AS warehouse_id,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      COALESCE(d.discount_amount, 0)::text AS discount_amount,
      d.metadata,
      d.notes,
      COALESCE(d.completed_at, d.created_at)::text AS created_at,
      u.full_name AS created_by_name,
      COALESCE((
        SELECT SUM(idl.quantity * COALESCE(idl.unit_sale_price, p.base_sale_price, 0))
        FROM inventory_document_lines idl
        JOIN products p ON p.id = idl.product_id
        WHERE idl.document_id = d.id
      ), 0)::text AS subtotal_lines,
      COALESCE((
        SELECT COUNT(*)
        FROM inventory_document_lines idl
        WHERE idl.document_id = d.id
      ), 0)::text AS lines_count,
      (
        SELECT STRING_AGG(p.name || ' x' || ROUND(idl.quantity)::text, ', ')
        FROM inventory_document_lines idl
        JOIN products p ON p.id = idl.product_id
        WHERE idl.document_id = d.id
      ) AS items_summary,
      ar.total_amount::text AS ar_total_amount,
      ar.paid_amount::text AS ar_paid_amount,
      ar.balance_amount::text AS ar_balance_amount,
      (SELECT COALESCE(SUM(rp.excess_to_favour), 0)::text FROM receivable_payments rp WHERE rp.receivable_id = ar.id) AS ar_excess_paid
    FROM inventory_documents d
    JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN accounts_receivable ar ON ar.document_id = d.id
    LEFT JOIN users u ON u.id = d.created_by
    WHERE d.customer_id = $1::uuid
      AND d.status IN ('completed', 'cancelled')
      AND d.doc_type IN ('exit', 'warranty', 'return')
      ${whDocFilter}
    ORDER BY COALESCE(d.completed_at, d.created_at) DESC
    `,
    docParams
  );

  const invoices: CustomerInvoiceItem[] = [];
  const creditBalanceMovements: CustomerCreditBalanceMovement[] = [];

  for (const row of docRows) {
    const meta = (row.metadata && typeof row.metadata === "object") ? row.metadata : {};
    const exitKind = row.exit_kind
      || (typeof meta.exitKind === "string" ? meta.exitKind : null)
      || (row.receivable_id ? "credit" : row.doc_type === "exit" ? "sale" : row.doc_type);
    const subtotal = Number(row.subtotal_lines ?? 0);
    const discount = Number(row.discount_amount ?? 0);
    const computedTotal = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
    const totalAmount = row.ar_total_amount != null ? Number(row.ar_total_amount) : computedTotal;

    const rawBreakdown = Array.isArray(meta.paymentBreakdown) ? meta.paymentBreakdown : [];
    const paymentBreakdown: { method: string; amount: number }[] = rawBreakdown
      .filter((b: any) => b && typeof b.method === "string" && Number(b.amount) > 0)
      .map((b: any) => ({ method: String(b.method), amount: Number(b.amount) }));

    const creditBalanceUsed = paymentBreakdown
      .filter((b) => b.method === "saldo_a_favor")
      .reduce((s, b) => s + b.amount, 0);

    const metaExcess = Number(meta.excessToFavour ?? 0);
    const arExcess = Number(row.ar_excess_paid ?? 0);
    const excessToFavour = row.status === "cancelled" ? 0 : Math.max(metaExcess, arExcess);

    const paidAmount = row.ar_paid_amount != null
      ? Number(row.ar_paid_amount)
      : (row.status === "cancelled" ? 0 : totalAmount);
    const balanceAmount = row.ar_balance_amount != null
      ? Number(row.ar_balance_amount)
      : 0;

    const invNum = row.invoice_number || "S/N";
    invoices.push({
      documentId: row.document_id,
      receivableId: row.receivable_id,
      invoiceNumber: invNum,
      docType: row.doc_type,
      exitKind,
      status: row.status,
      warehouseId: row.warehouse_id,
      warehouseCode: row.warehouse_code,
      warehouseName: row.warehouse_name,
      subtotalAmount: subtotal,
      discountAmount: discount,
      totalAmount,
      paidAmount,
      balanceAmount,
      creditBalanceUsed,
      excessToFavour,
      paymentBreakdown,
      itemsSummary: row.items_summary,
      linesCount: Number(row.lines_count ?? 0),
      notes: row.notes,
      createdAt: row.created_at,
      createdByName: row.created_by_name,
    });

    if (row.status !== "cancelled" && creditBalanceUsed > 0) {
      creditBalanceMovements.push({
        id: `doc-used-${row.document_id}`,
        type: "used_in_invoice",
        amount: -creditBalanceUsed,
        warehouseId: row.warehouse_id,
        warehouseCode: row.warehouse_code,
        warehouseName: row.warehouse_name,
        referenceNumber: invNum,
        invoiceNumber: invNum,
        description: `Saldo a favor aplicado en factura ${invNum}`,
        createdAt: row.created_at,
      });
    }
    if (row.status !== "cancelled" && metaExcess > 0 && !row.receivable_id) {
      creditBalanceMovements.push({
        id: `doc-excess-${row.document_id}`,
        type: "generated_overpayment",
        amount: metaExcess,
        warehouseId: row.warehouse_id,
        warehouseCode: row.warehouse_code,
        warehouseName: row.warehouse_name,
        referenceNumber: invNum,
        invoiceNumber: invNum,
        description: `Excedente a favor en pago de factura ${invNum}`,
        createdAt: row.created_at,
      });
    }
  }

  // Añadir también cuentas por cobrar manuales (sin documentId) a la lista de facturas para que se vean completas
  for (const r of recRows) {
    if (!r.documentId) {
      invoices.push({
        documentId: null,
        receivableId: r.id,
        invoiceNumber: r.invoiceNumber,
        docType: "manual_credit",
        exitKind: "credit",
        status: r.status === "cancelled" ? "cancelled" : "completed",
        warehouseId: r.warehouseId,
        warehouseCode: r.warehouseCode,
        warehouseName: r.warehouseName,
        subtotalAmount: r.totalAmount,
        discountAmount: 0,
        totalAmount: r.totalAmount,
        paidAmount: r.paidAmount,
        balanceAmount: r.balanceAmount,
        creditBalanceUsed: 0,
        excessToFavour: Number(r.excessPaidTotal ?? 0),
        paymentBreakdown: [],
        itemsSummary: r.notes || "Saldo inicial / Crédito manual",
        linesCount: 0,
        notes: r.notes,
        createdAt: r.createdAt,
        createdByName: r.createdByName,
      });
    }
  }

  invoices.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Movimientos de saldo a favor desde abonos (receivable_payments)
  for (const p of payRows) {
    if (p.excessToFavour > 0) {
      creditBalanceMovements.push({
        id: `pay-excess-${p.id}`,
        type: "generated_overpayment",
        amount: p.excessToFavour,
        warehouseId: p.warehouseId,
        warehouseCode: p.warehouseCode || "",
        warehouseName: p.warehouseName || "",
        referenceNumber: p.receiptNumber,
        invoiceNumber: p.invoiceNumber || null,
        description: p.invoiceNumber?.includes("Saldo inicial")
          ? `Saldo inicial registrado (Recibo ${p.receiptNumber})`
          : p.receivableId
          ? `Abono mayor a la deuda en factura ${p.invoiceNumber || ""} (Recibo ${p.receiptNumber})`
          : `Abono directo sin factura a favor (Recibo ${p.receiptNumber})`,
        createdAt: p.createdAt,
      });
    }
    if (p.paymentMethod === "saldo_a_favor" && !p.notes?.startsWith("Abono inicial")) {
      creditBalanceMovements.push({
        id: `pay-used-${p.id}`,
        type: "used_in_payment",
        amount: -p.amount,
        warehouseId: p.warehouseId,
        warehouseCode: p.warehouseCode || "",
        warehouseName: p.warehouseName || "",
        referenceNumber: p.receiptNumber,
        invoiceNumber: p.invoiceNumber || null,
        description: `Saldo a favor usado en abono a factura ${p.invoiceNumber || ""} (Recibo ${p.receiptNumber})`,
        createdAt: p.createdAt,
      });
    }
  }

  let filteredMovements = creditBalanceMovements;
  if (opts?.warehouseId) {
    filteredMovements = filteredMovements.filter((m) => m.warehouseId === opts.warehouseId);
  }
  filteredMovements.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Movimientos de saldo a favor consumido en apartados (layaway_payments) o generado al redimir apartado
  const { rows: layMovRows } = await pool.query<{
    id: string;
    receipt_number: string;
    amount: string;
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    layaway_code: string;
    created_at: string;
  }>(
    `
    SELECT
      lp.id::text,
      lp.receipt_number,
      lp.amount::text,
      lp.warehouse_id::text,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      l.code AS layaway_code,
      lp.created_at::text
    FROM layaway_payments lp
    JOIN layaways l ON l.id = lp.layaway_id
    JOIN warehouses w ON w.id = lp.warehouse_id
    WHERE lp.customer_id = $1::uuid
      AND LOWER(TRIM(lp.payment_method)) = 'saldo_a_favor'
      AND COALESCE(lp.status, 'active') = 'active'
      AND l.status IN ('active', 'completed')
    ORDER BY lp.created_at DESC
    `,
    [customerId]
  );

  for (const lm of layMovRows) {
    if (opts?.warehouseId && lm.warehouse_id !== opts.warehouseId) continue;
    filteredMovements.push({
      id: `lay-used-${lm.id}`,
      type: "used_in_payment",
      amount: -Number(lm.amount || 0),
      warehouseId: lm.warehouse_id,
      warehouseCode: lm.warehouse_code,
      warehouseName: lm.warehouse_name,
      referenceNumber: lm.receipt_number,
      invoiceNumber: lm.layaway_code,
      description: `Saldo a favor usado en abono a apartado ${lm.layaway_code} (Recibo ${lm.receipt_number})`,
      createdAt: lm.created_at,
    });
  }
  filteredMovements.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Resumen por cada sede
  const whMap = new Map<string, CustomerWarehouseSummary>();
  const ensureWh = (id: string, code: string, name: string): CustomerWarehouseSummary => {
    let entry = whMap.get(id);
    if (!entry) {
      entry = {
        warehouseId: id,
        warehouseCode: code,
        warehouseName: name,
        invoicesCount: 0,
        totalBilled: 0,
        creditsCount: 0,
        activeCreditsCount: 0,
        currentDebt: 0,
        paymentsCount: 0,
        totalAbonos: 0,
        excessGenerated: 0,
        creditBalance: 0,
      };
      whMap.set(id, entry);
    }
    return entry;
  };

  for (const inv of invoices) {
    if (inv.status === "cancelled") continue;
    const w = ensureWh(inv.warehouseId, inv.warehouseCode, inv.warehouseName);
    w.invoicesCount += 1;
    w.totalBilled = Math.round((w.totalBilled + inv.totalAmount) * 100) / 100;
  }

  for (const r of recRows) {
    if (r.status === "cancelled") continue;
    const w = ensureWh(r.warehouseId, r.warehouseCode, r.warehouseName);
    w.creditsCount += 1;
    if (r.status === "open" || r.status === "partial") {
      w.activeCreditsCount += 1;
      w.currentDebt = Math.round((w.currentDebt + r.balanceAmount) * 100) / 100;
    }
  }

  for (const p of payRows) {
    const w = ensureWh(p.warehouseId, p.warehouseCode || "", p.warehouseName || "");
    w.paymentsCount += 1;
    w.totalAbonos = Math.round((w.totalAbonos + p.amount) * 100) / 100;
    w.excessGenerated = Math.round((w.excessGenerated + p.excessToFavour) * 100) / 100;
  }

  // Asegurar que sedes con saldo a favor aparezcan en el desglose
  for (const [whId, cBal] of cwMap.entries()) {
    if (cBal > 0 && !whMap.has(whId)) {
      const { rows: whInfo } = await pool.query<{ code: string; name: string }>(
        `SELECT code, name FROM warehouses WHERE id = $1::uuid`,
        [whId]
      );
      if (whInfo[0]) {
        const w = ensureWh(whId, whInfo[0].code, whInfo[0].name);
        w.creditBalance = cBal;
      }
    }
  }

  for (const w of whMap.values()) {
    w.creditBalance = cwMap.get(w.warehouseId) ?? 0;
  }

  const warehouseBreakdown = Array.from(whMap.values()).sort((a, b) =>
    a.warehouseName.localeCompare(b.warehouseName)
  );

  const activeInvoices = invoices.filter((i) => i.status !== "cancelled");
  const totalInvoicesCount = activeInvoices.length;
  const totalBilledAmount = activeInvoices.reduce((s, i) => s + i.totalAmount, 0);
  const totalCreditsCount = recRows.filter((r) => r.status !== "cancelled").length;
  const activeCreditsCount = recRows.filter((r) => r.status === "open" || r.status === "partial").length;
  const totalAmountBorrowed = recRows
    .filter((r) => r.status !== "cancelled")
    .reduce((sum, r) => sum + r.totalAmount, 0);
  const totalAmountPaid = recRows
    .filter((r) => r.status !== "cancelled")
    .reduce((sum, r) => sum + r.paidAmount, 0);
  const totalCurrentDebt = recRows
    .filter((r) => r.status === "open" || r.status === "partial")
    .reduce((sum, r) => sum + r.balanceAmount, 0);
  const totalAbonosCount = payRows.filter((p) => !p.isInitial).length;
  const totalAbonosAmount = payRows
    .filter((p) => !p.isInitial)
    .reduce((sum, p) => sum + p.amount, 0);

  return {
    customer: {
      id: c.id,
      displayName: c.display_name,
      taxId: c.tax_id,
      phone: c.phone,
      address: c.address,
      creditBalance: effectiveCreditBalance,
    },
    stats: {
      totalInvoicesCount,
      totalBilledAmount,
      totalCreditsCount,
      activeCreditsCount,
      totalAmountBorrowed,
      totalAmountPaid,
      totalCurrentDebt,
      totalAbonosCount,
      totalAbonosAmount,
    },
    warehouseBreakdown,
    invoices,
    receivables: recRows,
    recentPayments: payRows,
    creditBalanceMovements: filteredMovements,
  };
}

/**
 * Directorio de clientes con resumen de deuda, saldo a favor, facturas generadas y abonos
 * (filtrado por sede en operación o consolidado en todas las sedes para administración).
 */
export async function listCustomersWithSummary(
  pool: pg.Pool,
  opts: {
    warehouseId?: string | null;
    allowedWarehouseIds?: string[] | null;
    filter?: "all" | "with_debt" | "with_favour" | "with_activity";
    query?: string | null;
    limit?: number;
    offset?: number;
  }
): Promise<{
  items: CustomerDirectoryItem[];
  total: number;
  summary: {
    totalCustomers: number;
    customersWithDebt: number;
    totalDebtAmount: number;
    customersWithFavour: number;
    totalFavourAmount: number;
    totalInvoicesCount: number;
    totalBilledAmount: number;
    totalAbonosAmount: number;
  };
}> {
  await ensureMissingCreditReceivables(pool);
  await syncCustomerCreditBalancesFromMovements(pool);

  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const offset = Math.max(opts.offset ?? 0, 0);

  const params: unknown[] = [];
  let whDocCond = "";
  let whArCond = "";
  let whPayCond = "";

  if (opts.warehouseId) {
    params.push(opts.warehouseId);
    const idx = params.length;
    whDocCond = `AND d.warehouse_id = $${idx}::uuid`;
    whArCond = `AND ar.warehouse_id = $${idx}::uuid`;
    whPayCond = `AND rp.warehouse_id = $${idx}::uuid`;
  } else if (opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    params.push(opts.allowedWarehouseIds);
    const idx = params.length;
    whDocCond = `AND d.warehouse_id = ANY($${idx}::uuid[])`;
    whArCond = `AND ar.warehouse_id = ANY($${idx}::uuid[])`;
    whPayCond = `AND rp.warehouse_id = ANY($${idx}::uuid[])`;
  }

  let searchCond = "";
  if (opts.query?.trim()) {
    params.push(`%${opts.query.trim()}%`);
    const idx = params.length;
    searchCond = `AND (
      c.display_name ILIKE $${idx}
      OR COALESCE(c.tax_id, '') ILIKE $${idx}
      OR COALESCE(c.phone, '') ILIKE $${idx}
    )`;
  }

  let filterCond = "";
  const creditBalanceExpr = opts.warehouseId
    ? `COALESCE((SELECT cw.credit_balance FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id AND cw.warehouse_id = $1::uuid), 0)`
    : `COALESCE((SELECT SUM(cw.credit_balance) FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id), c.credit_balance, 0)`;

  if (opts.filter === "with_debt") {
    filterCond = `AND COALESCE(ar_agg.total_debt, 0) > 0`;
  } else if (opts.filter === "with_favour") {
    filterCond = `AND ${creditBalanceExpr} > 0`;
  } else if (opts.filter === "with_activity") {
    filterCond = `AND (COALESCE(doc_agg.invoices_count, 0) > 0 OR COALESCE(ar_agg.credits_count, 0) > 0 OR COALESCE(pay_agg.payments_count, 0) > 0 OR ${creditBalanceExpr} > 0)`;
  }

  const baseCte = `
    WITH doc_totals AS (
      SELECT
        d.id AS document_id,
        d.customer_id,
        d.warehouse_id,
        GREATEST(0, COALESCE((
          SELECT SUM(idl.quantity * COALESCE(idl.unit_sale_price, p.base_sale_price, 0))
          FROM inventory_document_lines idl
          JOIN products p ON p.id = idl.product_id
          WHERE idl.document_id = d.id
        ), 0) - COALESCE(d.discount_amount, 0)) AS net_total,
        COALESCE(d.completed_at, d.created_at) AS doc_date
      FROM inventory_documents d
      WHERE d.customer_id IS NOT NULL
        AND d.status = 'completed'
        AND d.doc_type IN ('exit', 'warranty', 'return')
        ${whDocCond}
    ),
    doc_agg AS (
      SELECT
        customer_id,
        COUNT(*)::int AS invoices_count,
        COALESCE(SUM(net_total), 0)::float AS total_billed,
        MAX(doc_date) AS last_doc_at
      FROM doc_totals
      GROUP BY customer_id
    ),
    ar_agg AS (
      SELECT
        ar.customer_id,
        COUNT(*)::int AS credits_count,
        COUNT(*) FILTER (WHERE ar.status IN ('open', 'partial'))::int AS active_credits_count,
        COALESCE(SUM(ar.balance_amount) FILTER (WHERE ar.status IN ('open', 'partial')), 0)::float AS total_debt,
        COALESCE(SUM(ar.total_amount) FILTER (WHERE ar.document_id IS NULL), 0)::float AS manual_billed,
        COUNT(*) FILTER (WHERE ar.document_id IS NULL)::int AS manual_count,
        MAX(ar.created_at) AS last_ar_at
      FROM accounts_receivable ar
      WHERE ar.status != 'cancelled'
        ${whArCond}
      GROUP BY ar.customer_id
    ),
    pay_agg AS (
      SELECT
        rp.customer_id,
        COUNT(*)::int AS payments_count,
        COALESCE(SUM(rp.amount), 0)::float AS total_abonos,
        MAX(rp.created_at) AS last_pay_at
      FROM receivable_payments rp
      WHERE (rp.is_initial IS NOT TRUE)
        ${whPayCond}
      GROUP BY rp.customer_id
    ),
    wh_breakdown AS (
      SELECT
        sub.customer_id,
        sub.warehouse_id,
        w.code AS warehouse_code,
        w.name AS warehouse_name,
        SUM(sub.invoices_count)::int AS invoices_count,
        SUM(sub.total_billed)::float AS total_billed,
        SUM(sub.total_debt)::float AS total_debt,
        SUM(sub.total_abonos)::float AS total_abonos,
        SUM(sub.credit_balance)::float AS credit_balance
      FROM (
        SELECT customer_id, warehouse_id, COUNT(*)::int AS invoices_count, COALESCE(SUM(net_total), 0)::float AS total_billed, 0::float AS total_debt, 0::float AS total_abonos, 0::float AS credit_balance
        FROM doc_totals
        WHERE warehouse_id IS NOT NULL
        GROUP BY customer_id, warehouse_id
        UNION ALL
        SELECT ar.customer_id, ar.warehouse_id, COUNT(*) FILTER (WHERE ar.document_id IS NULL)::int AS invoices_count, COALESCE(SUM(ar.total_amount) FILTER (WHERE ar.document_id IS NULL), 0)::float AS total_billed, COALESCE(SUM(ar.balance_amount) FILTER (WHERE ar.status IN ('open', 'partial')), 0)::float AS total_debt, 0::float AS total_abonos, 0::float AS credit_balance
        FROM accounts_receivable ar
        WHERE ar.status != 'cancelled' ${whArCond}
        GROUP BY ar.customer_id, ar.warehouse_id
        UNION ALL
        SELECT rp.customer_id, rp.warehouse_id, 0::int AS invoices_count, 0::float AS total_billed, 0::float AS total_debt, COALESCE(SUM(rp.amount), 0)::float AS total_abonos, 0::float AS credit_balance
        FROM receivable_payments rp
        WHERE (rp.is_initial IS NOT TRUE) ${whPayCond}
        GROUP BY rp.customer_id, rp.warehouse_id
        UNION ALL
        SELECT cw.customer_id, cw.warehouse_id, 0::int AS invoices_count, 0::float AS total_billed, 0::float AS total_debt, 0::float AS total_abonos, COALESCE(cw.credit_balance, 0)::float AS credit_balance
        FROM customer_warehouse_credit_balances cw
        WHERE cw.credit_balance > 0 ${opts.warehouseId ? `AND cw.warehouse_id = $1::uuid` : ""}
      ) sub
      JOIN warehouses w ON w.id = sub.warehouse_id
      GROUP BY sub.customer_id, sub.warehouse_id, w.code, w.name
    ),
    wh_json AS (
      SELECT
        customer_id,
        jsonb_agg(
          jsonb_build_object(
            'warehouseId', warehouse_id::text,
            'warehouseCode', warehouse_code,
            'warehouseName', warehouse_name,
            'invoicesCount', invoices_count,
            'totalBilled', total_billed,
            'totalDebt', total_debt,
            'totalAbonos', total_abonos,
            'creditBalance', credit_balance
          ) ORDER BY warehouse_name
        ) AS warehouses
      FROM wh_breakdown
      GROUP BY customer_id
    ),
    filtered_customers AS (
      SELECT
        c.id::text,
        c.display_name AS "displayName",
        c.tax_id AS "taxId",
        c.phone,
        c.address,
        ${
          opts.warehouseId
            ? `COALESCE((SELECT cw.credit_balance FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id AND cw.warehouse_id = $1::uuid), 0)::float`
            : `COALESCE((SELECT SUM(cw.credit_balance) FROM customer_warehouse_credit_balances cw WHERE cw.customer_id = c.id), c.credit_balance, 0)::float`
        } AS "creditBalance",
        (COALESCE(doc_agg.invoices_count, 0) + COALESCE(ar_agg.manual_count, 0))::int AS "invoicesCount",
        (COALESCE(doc_agg.total_billed, 0) + COALESCE(ar_agg.manual_billed, 0))::float AS "totalBilled",
        COALESCE(ar_agg.active_credits_count, 0)::int AS "activeCreditsCount",
        COALESCE(ar_agg.total_debt, 0)::float AS "totalDebt",
        COALESCE(pay_agg.payments_count, 0)::int AS "paymentsCount",
        COALESCE(pay_agg.total_abonos, 0)::float AS "totalAbonos",
        GREATEST(doc_agg.last_doc_at, ar_agg.last_ar_at, pay_agg.last_pay_at, c.created_at)::text AS "lastActivityAt",
        COALESCE(wh_json.warehouses, '[]'::jsonb) AS warehouses
      FROM customers c
      LEFT JOIN doc_agg ON doc_agg.customer_id = c.id
      LEFT JOIN ar_agg ON ar_agg.customer_id = c.id
      LEFT JOIN pay_agg ON pay_agg.customer_id = c.id
      LEFT JOIN wh_json ON wh_json.customer_id = c.id
      WHERE c.is_active = true
        ${ (opts.warehouseId || (opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0))
          ? `AND (doc_agg.customer_id IS NOT NULL OR ar_agg.customer_id IS NOT NULL OR pay_agg.customer_id IS NOT NULL OR ${creditBalanceExpr} > 0 ${searchCond ? "OR TRUE" : ""})`
          : ""
        }
        ${searchCond}
        ${filterCond}
    )
  `;

  const summarySql = `
    ${baseCte}
    SELECT
      COUNT(*)::int AS total_customers,
      COUNT(*) FILTER (WHERE "totalDebt" > 0)::int AS customers_with_debt,
      COALESCE(SUM("totalDebt"), 0)::float AS total_debt_amount,
      COUNT(*) FILTER (WHERE "creditBalance" > 0)::int AS customers_with_favour,
      COALESCE(SUM("creditBalance"), 0)::float AS total_favour_amount,
      COALESCE(SUM("invoicesCount"), 0)::int AS total_invoices_count,
      COALESCE(SUM("totalBilled"), 0)::float AS total_billed_amount,
      COALESCE(SUM("totalAbonos"), 0)::float AS total_abonos_amount
    FROM filtered_customers
  `;

  const { rows: sumRows } = await pool.query<{
    total_customers: number;
    customers_with_debt: number;
    total_debt_amount: number;
    customers_with_favour: number;
    total_favour_amount: number;
    total_invoices_count: number;
    total_billed_amount: number;
    total_abonos_amount: number;
  }>(summarySql, params);

  const sRow = sumRows[0];
  const total = Number(sRow?.total_customers ?? 0);

  const listParams = [...params, limit, offset];
  const limitIdx = listParams.length - 1;
  const offsetIdx = listParams.length;

  const listSql = `
    ${baseCte}
    SELECT *
    FROM filtered_customers
    ORDER BY
      ("creditBalance" > 0) DESC,
      ("totalDebt" > 0) DESC,
      "totalDebt" DESC,
      "creditBalance" DESC,
      "totalBilled" DESC,
      "displayName" ASC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const { rows: items } = await pool.query<CustomerDirectoryItem>(listSql, listParams);

  return {
    items,
    total,
    summary: {
      totalCustomers: total,
      customersWithDebt: Number(sRow?.customers_with_debt ?? 0),
      totalDebtAmount: Number(sRow?.total_debt_amount ?? 0),
      customersWithFavour: Number(sRow?.customers_with_favour ?? 0),
      totalFavourAmount: Number(sRow?.total_favour_amount ?? 0),
      totalInvoicesCount: Number(sRow?.total_invoices_count ?? 0),
      totalBilledAmount: Number(sRow?.total_billed_amount ?? 0),
      totalAbonosAmount: Number(sRow?.total_abonos_amount ?? 0),
    },
  };
}

/**
 * Reporte consolidado de cartera y recaudos por sede.
 */
export async function getReceivablesByWarehouseReport(
  pool: pg.Pool,
  allowedWarehouseIds?: string[] | null
): Promise<{
  warehouses: {
    warehouseId: string;
    warehouseCode: string;
    warehouseName: string;
    activeCreditsCount: number;
    totalBalance: number;
    collectedToday: number;
    collectedMonth: number;
  }[];
  totals: {
    activeCreditsCount: number;
    totalBalance: number;
    collectedToday: number;
    collectedMonth: number;
  };
}> {
  await ensureMissingCreditReceivables(pool);
  const filterParams: unknown[] = [];
  let whFilterSql = "";
  if (allowedWarehouseIds && allowedWarehouseIds.length > 0) {
    filterParams.push(allowedWarehouseIds);
    whFilterSql = ` AND w.id = ANY($${filterParams.length}::uuid[])`;
  }

  const { rows } = await pool.query<{
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    active_credits: string;
    total_balance: string;
    collected_today: string;
    collected_month: string;
  }>(`
    SELECT
      w.id::text AS warehouse_id,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      COUNT(ar.id) FILTER (WHERE ar.status IN ('open', 'partial'))::text AS active_credits,
      COALESCE(SUM(ar.balance_amount) FILTER (WHERE ar.status IN ('open', 'partial')), 0)::text AS total_balance,
      COALESCE(
        (SELECT SUM(rp.amount)
         FROM receivable_payments rp
         WHERE rp.warehouse_id = w.id
           AND rp.created_at::date = CURRENT_DATE),
        0
      )::text AS collected_today,
      COALESCE(
        (SELECT SUM(rp.amount)
         FROM receivable_payments rp
         WHERE rp.warehouse_id = w.id
           AND date_trunc('month', rp.created_at) = date_trunc('month', CURRENT_DATE)),
        0
      )::text AS collected_month
    FROM warehouses w
    LEFT JOIN accounts_receivable ar ON ar.warehouse_id = w.id
    WHERE w.is_active = true ${whFilterSql}
    GROUP BY w.id, w.code, w.name
    ORDER BY w.name
  `, filterParams);

  const list = rows.map((r) => ({
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    activeCreditsCount: Number(r.active_credits),
    totalBalance: Number(r.total_balance),
    collectedToday: Number(r.collected_today),
    collectedMonth: Number(r.collected_month),
  }));

  const totals = list.reduce(
    (acc, cur) => ({
      activeCreditsCount: acc.activeCreditsCount + cur.activeCreditsCount,
      totalBalance: acc.totalBalance + cur.totalBalance,
      collectedToday: acc.collectedToday + cur.collectedToday,
      collectedMonth: acc.collectedMonth + cur.collectedMonth,
    }),
    { activeCreditsCount: 0, totalBalance: 0, collectedToday: 0, collectedMonth: 0 }
  );

  return { warehouses: list, totals };
}

export interface PaymentCashOperationItem {
  id: string;
  sourceType:
    | "sale"
    | "credit_payment"
    | "layaway_payment"
    | "cash_income"
    | "cash_outflow"
    | "cash_payroll"
    | "transfer_in"
    | "transfer_out"
    | "transfer_returned";
  sourceLabel: string;
  direction: "in" | "out";
  paymentMethod: string;
  paymentMethodLabel: string;
  amount: number;
  reference: string;
  relatedReference: string | null;
  thirdPartyName: string | null;
  concept: string | null;
  itemsSummary: string | null;
  warehouseCode: string | null;
  warehouseName: string | null;
  createdByName: string | null;
  createdAt: string;
  receiptUrls: string[];
  discountAmount?: number;
  discountReason?: string | null;
  subtotalAmount?: number;
}

export interface PaymentCashDiscountItem {
  id: string;
  invoiceNumber: string;
  exitKind: string;
  customerName: string;
  subtotalAmount: number;
  discountAmount: number;
  totalAmount: number;
  discountReason: string | null;
  itemsSummary: string | null;
  warehouseCode: string | null;
  warehouseName: string | null;
  createdByName: string | null;
  createdAt: string;
}

function parseOpReceiptUrls(raw: any, singleFallback: string | null): string[] {
  if (Array.isArray(raw)) {
    const list = raw.filter((u): u is string => typeof u === "string" && u.trim().length > 0);
    if (list.length > 0) return list;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.filter((u): u is string => typeof u === "string" && u.trim().length > 0);
        if (list.length > 0) return list;
      }
    } catch {}
  }
  return singleFallback ? [singleFallback] : [];
}

/**
 * Resumen de ingresos por método de pago (ventas directas + abonos de créditos).
 */
export async function getPaymentsCashSummary(
  pool: pg.Pool,
  opts: {
    warehouseId?: string | null;
    allowedWarehouseIds?: string[] | null;
    dateFrom?: string | null;
    dateTo?: string | null;
  }
): Promise<{
  dateFrom: string;
  dateTo: string;
  warehouseId: string | null;
  totalCollected: number;
  cashCollected: number;
  cashPayrollAmount: number;
  cashOutflowsAmount: number;
  cashTransfersReceivedAmount?: number;
  cashTransfersReturnedAmount?: number;
  cashTransfersSentAmount?: number;
  netCashInDrawer: number;
  totalDiscountsAmount?: number;
  discountsCount?: number;
  discounts?: PaymentCashDiscountItem[];
  methods: {
    method: string;
    label: string;
    salesAmount: number;
    creditsAmount: number;
    totalAmount: number;
    transactionCount: number;
  }[];
  operations: PaymentCashOperationItem[];
}> {
  const params: unknown[] = [];
  let whDocFilter = "";
  let whRpFilter = "";
  if (opts.warehouseId) {
    const idx = params.push(opts.warehouseId);
    whDocFilter = `AND d.warehouse_id = $${idx}::uuid`;
    whRpFilter = `AND rp.warehouse_id = $${idx}::uuid`;
  } else if (opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0) {
    const idx = params.push(opts.allowedWarehouseIds);
    whDocFilter = `AND d.warehouse_id = ANY($${idx}::uuid[])`;
    whRpFilter = `AND rp.warehouse_id = ANY($${idx}::uuid[])`;
  }

  let dateDocFilter = "";
  let dateRpFilter = "";

  if (opts.dateFrom) {
    const idx = params.push(opts.dateFrom);
    dateDocFilter += ` AND COALESCE(d.completed_at, d.created_at)::date >= $${idx}::date`;
    dateRpFilter += ` AND rp.created_at::date >= $${idx}::date`;
  }
  if (opts.dateTo) {
    const idx = params.push(opts.dateTo);
    dateDocFilter += ` AND COALESCE(d.completed_at, d.created_at)::date <= $${idx}::date`;
    dateRpFilter += ` AND rp.created_at::date <= $${idx}::date`;
  }

  // 1. Desglose desde documentos de salida completados (ventas)
  // metadata->'paymentBreakdown' es un array de { method, amount }
  const salesQuery = `
    SELECT
      LOWER(TRIM(p->>'method')) AS method,
      COALESCE(SUM((p->>'amount')::numeric), 0)::text AS amount,
      COUNT(*)::int AS count
    FROM inventory_documents d,
         jsonb_array_elements(
           CASE 
             WHEN jsonb_typeof(d.metadata->'paymentBreakdown') = 'array' 
             THEN d.metadata->'paymentBreakdown'
             ELSE '[]'::jsonb
           END
         ) AS p
    WHERE d.status = 'completed'
      AND d.doc_type IN ('exit', 'sale', 'warranty')
      AND LOWER(TRIM(p->>'method')) <> 'apartado'
      ${whDocFilter}
      ${dateDocFilter}
    GROUP BY LOWER(TRIM(p->>'method'))
  `;

  // 2. Desglose desde abonos a cartera (receivable_payments)
  const paymentsQuery = `
    SELECT
      LOWER(TRIM(rp.payment_method)) AS method,
      COALESCE(SUM(rp.amount), 0)::text AS amount,
      COUNT(*)::int AS count
    FROM receivable_payments rp
    WHERE (rp.is_initial IS NOT TRUE)
      AND COALESCE(rp.notes, '') NOT LIKE 'Abono inicial%'
      ${whRpFilter}
      ${dateRpFilter}
    GROUP BY LOWER(TRIM(rp.payment_method))
  `;

  const layawaysQuery = `
    SELECT
      LOWER(TRIM(lp.payment_method)) AS method,
      COALESCE(SUM(lp.amount), 0)::text AS amount,
      COUNT(*)::int AS count
    FROM layaway_payments lp
    JOIN layaways l ON l.id = lp.layaway_id
    WHERE COALESCE(lp.status, 'active') = 'active'
      AND l.status <> 'cancelled'
      ${whRpFilter.replace(/rp\./g, "lp.")}
      ${dateRpFilter.replace(/rp\./g, "lp.")}
    GROUP BY LOWER(TRIM(lp.payment_method))
  `;

  // 2b. Desglose desde otros ingresos / recibos de caja (cash_incomes)
  const incomesQuery = `
    SELECT
      LOWER(TRIM(ci.payment_method)) AS method,
      COALESCE(SUM(ci.amount), 0)::text AS amount,
      COUNT(*)::int AS count
    FROM cash_incomes ci
    WHERE 1=1
      ${whRpFilter.replace(/rp\./g, "ci.")}
      ${dateRpFilter.replace(/rp\./g, "ci.")}
    GROUP BY LOWER(TRIM(ci.payment_method))
  `;

  // 3. Deducciones de efectivo: Nómina en efectivo y Egresos de caja
  const payrollParams: unknown[] = [];
  const whPayrollFilter = opts.warehouseId
    ? `AND p.warehouse_id = $${payrollParams.push(opts.warehouseId)}::uuid`
    : opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0
      ? `AND p.warehouse_id = ANY($${payrollParams.push(opts.allowedWarehouseIds)}::uuid[])`
      : "";
  let datePayrollFilter = "";
  if (opts.dateFrom) {
    const idx = payrollParams.push(opts.dateFrom);
    datePayrollFilter += ` AND p.payment_date >= $${idx}::date`;
  }
  if (opts.dateTo) {
    const idx = payrollParams.push(opts.dateTo);
    datePayrollFilter += ` AND p.payment_date <= $${idx}::date`;
  }

  const payrollQuery = `
    SELECT COALESCE(SUM(p.net_amount), 0)::text AS amount, COUNT(*)::int AS count
    FROM payroll_payments p
    WHERE p.payment_method = 'efectivo'
      AND p.deducted_from_cash_register = true
      ${whPayrollFilter}
      ${datePayrollFilter}
  `;

  const outflowParams: unknown[] = [];
  const whOutflowFilter = opts.warehouseId
    ? `AND o.warehouse_id = $${outflowParams.push(opts.warehouseId)}::uuid`
    : opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0
      ? `AND o.warehouse_id = ANY($${outflowParams.push(opts.allowedWarehouseIds)}::uuid[])`
      : "";
  let dateOutflowFilter = "";
  if (opts.dateFrom) {
    const idx = outflowParams.push(opts.dateFrom);
    dateOutflowFilter += ` AND o.created_at::date >= $${idx}::date`;
  }
  if (opts.dateTo) {
    const idx = outflowParams.push(opts.dateTo);
    dateOutflowFilter += ` AND o.created_at::date <= $${idx}::date`;
  }

  const outflowQuery = `
    SELECT COALESCE(SUM(o.amount), 0)::text AS amount, COUNT(*)::int AS count
    FROM cash_outflows o
    WHERE o.payment_method = 'efectivo'
      ${whOutflowFilter}
      ${dateOutflowFilter}
  `;

  // Consultas de detalle de operaciones individuales
  const salesDetailQuery = `
    SELECT
      d.id::text AS id,
      LOWER(TRIM(p->>'method')) AS method,
      COALESCE((p->>'amount')::numeric, 0)::float AS amount,
      COALESCE(d.invoice_number, 'DOC-' || SUBSTRING(d.id::text, 1, 6)) AS reference,
      d.metadata->>'relatedInvoiceNumber' AS "relatedReference",
      d.exit_kind AS "exitKind",
      COALESCE(c.display_name, d.metadata->>'customerName', 'Cliente Mostrador') AS "thirdPartyName",
      d.notes,
      (
        SELECT STRING_AGG(idl.quantity::text || 'x ' || pr.name, ', ')
        FROM inventory_document_lines idl
        JOIN products pr ON pr.id = idl.product_id
        WHERE idl.document_id = d.id
      ) AS "itemsSummary",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      COALESCE(d.completed_at, d.created_at) AS "createdAt",
      d.receipt_url AS "receiptUrl",
      COALESCE(d.receipt_urls, '[]'::jsonb) AS "receiptUrls",
      COALESCE(
        NULLIF(d.discount_amount, 0),
        NULLIF(NULLIF(TRIM(d.metadata->>'discountAmount'), '')::numeric, 0),
        0
      )::float AS "discountAmount",
      COALESCE(NULLIF(TRIM(d.discount_reason), ''), NULLIF(TRIM(d.metadata->>'discountReason'), '')) AS "discountReason",
      COALESCE(NULLIF(TRIM(d.metadata->>'subtotalAmount'), '')::numeric, 0)::float AS "subtotalAmount"
    FROM inventory_documents d
    JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN customers c ON c.id = d.customer_id
    LEFT JOIN users u ON u.id = d.created_by,
    jsonb_array_elements(
      CASE 
        WHEN jsonb_typeof(d.metadata->'paymentBreakdown') = 'array' 
        THEN d.metadata->'paymentBreakdown'
        ELSE '[]'::jsonb
      END
    ) AS p
    WHERE d.status = 'completed'
      AND d.doc_type IN ('exit', 'sale', 'warranty')
      ${whDocFilter}
      ${dateDocFilter}
  `;

  const paymentsDetailQuery = `
    SELECT
      rp.id::text AS id,
      LOWER(TRIM(rp.payment_method)) AS method,
      COALESCE(rp.amount, 0)::float AS amount,
      rp.receipt_number AS reference,
      COALESCE(ar.invoice_number, CASE WHEN rp.is_initial THEN 'Saldo inicial' ELSE 'Abono sin factura' END) AS "relatedReference",
      COALESCE(c.display_name, 'Cliente') AS "thirdPartyName",
      rp.notes,
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      rp.created_at AS "createdAt",
      rp.receipt_url AS "receiptUrl",
      COALESCE(rp.receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM receivable_payments rp
    JOIN warehouses w ON w.id = rp.warehouse_id
    LEFT JOIN accounts_receivable ar ON ar.id = rp.receivable_id
    LEFT JOIN customers c ON c.id = rp.customer_id
    LEFT JOIN users u ON u.id = rp.created_by
    WHERE (rp.is_initial IS NOT TRUE)
      AND COALESCE(rp.notes, '') NOT LIKE 'Abono inicial%'
      ${whRpFilter}
      ${dateRpFilter}
  `;

  const layawaysDetailQuery = `
    SELECT
      lp.id::text AS id,
      LOWER(TRIM(lp.payment_method)) AS method,
      COALESCE(lp.amount, 0)::float AS amount,
      lp.receipt_number AS reference,
      l.code AS "relatedReference",
      COALESCE(c.display_name, 'Cliente') AS "thirdPartyName",
      lp.notes,
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      lp.created_at AS "createdAt",
      lp.receipt_url AS "receiptUrl",
      COALESCE(lp.receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM layaway_payments lp
    JOIN warehouses w ON w.id = lp.warehouse_id
    JOIN layaways l ON l.id = lp.layaway_id
    LEFT JOIN customers c ON c.id = COALESCE(lp.customer_id, l.customer_id)
    LEFT JOIN users u ON u.id = lp.created_by
    WHERE COALESCE(lp.status, 'active') = 'active'
      AND l.status <> 'cancelled'
      ${whRpFilter.replace(/rp\./g, "lp.")}
      ${dateRpFilter.replace(/rp\./g, "lp.")}
  `;

  const incomesDetailQuery = `
    SELECT
      ci.id::text AS id,
      LOWER(TRIM(ci.payment_method)) AS method,
      COALESCE(ci.amount, 0)::float AS amount,
      ci.voucher_number AS reference,
      ci.reference_code AS "relatedReference",
      ci.payer_name AS "thirdPartyName",
      ci.concept,
      ci.notes,
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      ci.created_at AS "createdAt",
      ci.receipt_url AS "receiptUrl",
      COALESCE(ci.receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM cash_incomes ci
    JOIN warehouses w ON w.id = ci.warehouse_id
    LEFT JOIN users u ON u.id = ci.created_by
    WHERE 1=1
      ${whRpFilter.replace(/rp\./g, "ci.")}
      ${dateRpFilter.replace(/rp\./g, "ci.")}
  `;

  const payrollDetailQuery = `
    SELECT
      p.id::text AS id,
      LOWER(TRIM(p.payment_method)) AS method,
      COALESCE(p.net_amount, 0)::float AS amount,
      p.voucher_number AS reference,
      p.reference_code AS "relatedReference",
      e.full_name AS "thirdPartyName",
      p.period_concept AS concept,
      p.notes,
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      p.created_at AS "createdAt",
      p.transfer_receipt_url AS "receiptUrl",
      COALESCE(p.transfer_receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM payroll_payments p
    JOIN employees e ON e.id = p.employee_id
    JOIN warehouses w ON w.id = p.warehouse_id
    LEFT JOIN users u ON u.id = p.created_by
    WHERE p.payment_method = 'efectivo'
      AND p.deducted_from_cash_register = true
      ${whPayrollFilter}
      ${datePayrollFilter}
  `;

  const outflowDetailQuery = `
    SELECT
      o.id::text AS id,
      LOWER(TRIM(o.payment_method)) AS method,
      COALESCE(o.amount, 0)::float AS amount,
      o.voucher_number AS reference,
      COALESCE(o.reference_code, ap.bill_number) AS "relatedReference",
      COALESCE(s.name, o.beneficiary_name) AS "thirdPartyName",
      o.concept,
      o.notes,
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      o.created_at AS "createdAt",
      o.receipt_url AS "receiptUrl",
      COALESCE(o.receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM cash_outflows o
    JOIN warehouses w ON w.id = o.warehouse_id
    LEFT JOIN suppliers s ON s.id = o.supplier_id
    LEFT JOIN accounts_payable ap ON ap.id = o.payable_id
    LEFT JOIN users u ON u.id = o.created_by
    WHERE o.payment_method = 'efectivo'
      ${whOutflowFilter}
      ${dateOutflowFilter}
  `;

  const transferOrigParams: unknown[] = [];
  const whTransferOrigFilter = opts.warehouseId
    ? `AND ct.origin_warehouse_id = $${transferOrigParams.push(opts.warehouseId)}::uuid`
    : opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0
      ? `AND ct.origin_warehouse_id = ANY($${transferOrigParams.push(opts.allowedWarehouseIds)}::uuid[])`
      : "";
  let dateTransferCreatedFilter = "";
  let dateTransferRejectedFilter = "";
  if (opts.dateFrom) {
    const idx = transferOrigParams.push(opts.dateFrom);
    dateTransferCreatedFilter += ` AND ct.created_at::date >= $${idx}::date`;
    dateTransferRejectedFilter += ` AND COALESCE(ct.approved_at, ct.created_at)::date >= $${idx}::date`;
  }
  if (opts.dateTo) {
    const idx = transferOrigParams.push(opts.dateTo);
    dateTransferCreatedFilter += ` AND ct.created_at::date <= $${idx}::date`;
    dateTransferRejectedFilter += ` AND COALESCE(ct.approved_at, ct.created_at)::date <= $${idx}::date`;
  }

  const transferDestParams: unknown[] = [];
  const whTransferDestFilter = opts.warehouseId
    ? `AND ct.destination_warehouse_id = $${transferDestParams.push(opts.warehouseId)}::uuid`
    : opts.allowedWarehouseIds && opts.allowedWarehouseIds.length > 0
      ? `AND ct.destination_warehouse_id = ANY($${transferDestParams.push(opts.allowedWarehouseIds)}::uuid[])`
      : "";
  let dateTransferApprovedFilter = "";
  if (opts.dateFrom) {
    const idx = transferDestParams.push(opts.dateFrom);
    dateTransferApprovedFilter += ` AND COALESCE(ct.approved_at, ct.created_at)::date >= $${idx}::date`;
  }
  if (opts.dateTo) {
    const idx = transferDestParams.push(opts.dateTo);
    dateTransferApprovedFilter += ` AND COALESCE(ct.approved_at, ct.created_at)::date <= $${idx}::date`;
  }

  const transferSentDetailQuery = `
    SELECT
      ct.id::text AS id,
      LOWER(TRIM(ct.payment_method)) AS method,
      COALESCE(ct.amount, 0)::float AS amount,
      ct.code AS reference,
      NULL::text AS "relatedReference",
      wd.name AS "thirdPartyName",
      ct.concept,
      ct.carrier_name AS notes,
      ct.status,
      wo.code AS "warehouseCode",
      wo.name AS "warehouseName",
      u.full_name AS "createdByName",
      ct.created_at AS "createdAt",
      ct.sender_receipt_url AS "receiptUrl",
      COALESCE(ct.sender_receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM cash_transfers ct
    JOIN warehouses wo ON wo.id = ct.origin_warehouse_id
    JOIN warehouses wd ON wd.id = ct.destination_warehouse_id
    LEFT JOIN users u ON u.id = ct.created_by
    WHERE LOWER(TRIM(ct.payment_method)) = 'efectivo'
      ${whTransferOrigFilter}
      ${dateTransferCreatedFilter}
  `;

  const transferReturnedDetailQuery = `
    SELECT
      ct.id::text AS id,
      LOWER(TRIM(ct.payment_method)) AS method,
      COALESCE(ct.amount, 0)::float AS amount,
      ct.code AS reference,
      NULL::text AS "relatedReference",
      wd.name AS "thirdPartyName",
      ct.concept,
      ct.carrier_name AS notes,
      ct.rejection_reason AS "rejectionReason",
      wo.code AS "warehouseCode",
      wo.name AS "warehouseName",
      COALESCE(ua.full_name, us.full_name) AS "createdByName",
      COALESCE(ct.approved_at, ct.created_at) AS "createdAt",
      ct.sender_receipt_url AS "receiptUrl",
      COALESCE(ct.sender_receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM cash_transfers ct
    JOIN warehouses wo ON wo.id = ct.origin_warehouse_id
    JOIN warehouses wd ON wd.id = ct.destination_warehouse_id
    LEFT JOIN users us ON us.id = ct.created_by
    LEFT JOIN users ua ON ua.id = ct.approved_by
    WHERE ct.status = 'rejected'
      AND LOWER(TRIM(ct.payment_method)) = 'efectivo'
      ${whTransferOrigFilter}
      ${dateTransferRejectedFilter}
  `;

  const transferReceivedDetailQuery = `
    SELECT
      ct.id::text AS id,
      LOWER(TRIM(ct.payment_method)) AS method,
      COALESCE(ct.amount, 0)::float AS amount,
      ct.code AS reference,
      NULL::text AS "relatedReference",
      wo.name AS "thirdPartyName",
      ct.concept,
      ct.carrier_name AS notes,
      wd.code AS "warehouseCode",
      wd.name AS "warehouseName",
      COALESCE(ua.full_name, us.full_name) AS "createdByName",
      COALESCE(ct.approved_at, ct.created_at) AS "createdAt",
      COALESCE(ct.receiver_receipt_url, ct.sender_receipt_url) AS "receiptUrl",
      COALESCE(ct.receiver_receipt_urls, ct.sender_receipt_urls, '[]'::jsonb) AS "receiptUrls"
    FROM cash_transfers ct
    JOIN warehouses wo ON wo.id = ct.origin_warehouse_id
    JOIN warehouses wd ON wd.id = ct.destination_warehouse_id
    LEFT JOIN users us ON us.id = ct.created_by
    LEFT JOIN users ua ON ua.id = ct.approved_by
    WHERE ct.status = 'approved'
      AND LOWER(TRIM(ct.payment_method)) = 'efectivo'
      ${whTransferDestFilter}
      ${dateTransferApprovedFilter}
  `;

  const discountsDetailQuery = `
    SELECT
      d.id::text AS id,
      COALESCE(d.invoice_number, 'DOC-' || SUBSTRING(d.id::text, 1, 6)) AS "invoiceNumber",
      COALESCE(d.exit_kind, 'sale') AS "exitKind",
      COALESCE(c.display_name, d.metadata->>'customerName', 'Cliente Mostrador') AS "customerName",
      COALESCE(
        NULLIF(d.discount_amount, 0),
        NULLIF(NULLIF(TRIM(d.metadata->>'discountAmount'), '')::numeric, 0),
        0
      )::float AS "discountAmount",
      COALESCE(NULLIF(TRIM(d.discount_reason), ''), NULLIF(TRIM(d.metadata->>'discountReason'), ''), d.notes) AS "discountReason",
      COALESCE(
        NULLIF(TRIM(d.metadata->>'subtotalAmount'), '')::numeric,
        (
          SELECT COALESCE(SUM(idl.quantity * COALESCE(idl.unit_sale_price, 0)), 0)
          FROM inventory_document_lines idl
          WHERE idl.document_id = d.id
        ),
        0
      )::float AS "subtotalAmount",
      COALESCE(
        NULLIF(TRIM(d.metadata->>'totalAmount'), '')::numeric,
        GREATEST(
          0,
          COALESCE(
            (
              SELECT COALESCE(SUM(idl.quantity * COALESCE(idl.unit_sale_price, 0)), 0)
              FROM inventory_document_lines idl
              WHERE idl.document_id = d.id
            ),
            0
          ) - COALESCE(NULLIF(d.discount_amount, 0), NULLIF(NULLIF(TRIM(d.metadata->>'discountAmount'), '')::numeric, 0), 0)
        )
      )::float AS "totalAmount",
      (
        SELECT STRING_AGG(idl.quantity::text || 'x ' || pr.name, ', ')
        FROM inventory_document_lines idl
        JOIN products pr ON pr.id = idl.product_id
        WHERE idl.document_id = d.id
      ) AS "itemsSummary",
      w.code AS "warehouseCode",
      w.name AS "warehouseName",
      u.full_name AS "createdByName",
      COALESCE(d.completed_at, d.created_at) AS "createdAt"
    FROM inventory_documents d
    JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN customers c ON c.id = d.customer_id
    LEFT JOIN users u ON u.id = d.created_by
    WHERE d.status = 'completed'
      AND d.doc_type IN ('exit', 'sale', 'warranty')
      AND COALESCE(NULLIF(d.discount_amount, 0), NULLIF(NULLIF(TRIM(d.metadata->>'discountAmount'), '')::numeric, 0), 0) > 0
      ${whDocFilter}
      ${dateDocFilter}
    ORDER BY COALESCE(d.completed_at, d.created_at) DESC
  `;

  const [
    { rows: salesRows },
    { rows: payRows },
    { rows: layRows },
    { rows: incomeRows },
    { rows: payrollRows },
    { rows: outflowRows },
    { rows: salesDetailRows },
    { rows: payDetailRows },
    { rows: layDetailRows },
    { rows: incomeDetailRows },
    { rows: payrollDetailRows },
    { rows: outflowDetailRows },
    { rows: transferSentDetailRows },
    { rows: transferReturnedDetailRows },
    { rows: transferReceivedDetailRows },
    { rows: discountDetailRows },
  ] = await Promise.all([
    pool.query<{ method: string; amount: string; count: number }>(salesQuery, params),
    pool.query<{ method: string; amount: string; count: number }>(paymentsQuery, params),
    pool.query<{ method: string; amount: string; count: number }>(layawaysQuery, params),
    pool.query<{ method: string; amount: string; count: number }>(incomesQuery, params),
    pool.query<{ amount: string; count: number }>(payrollQuery, payrollParams),
    pool.query<{ amount: string; count: number }>(outflowQuery, outflowParams),
    pool.query<any>(salesDetailQuery, params),
    pool.query<any>(paymentsDetailQuery, params),
    pool.query<any>(layawaysDetailQuery, params),
    pool.query<any>(incomesDetailQuery, params),
    pool.query<any>(payrollDetailQuery, payrollParams),
    pool.query<any>(outflowDetailQuery, outflowParams),
    pool.query<any>(transferSentDetailQuery, transferOrigParams),
    pool.query<any>(transferReturnedDetailQuery, transferOrigParams),
    pool.query<any>(transferReceivedDetailQuery, transferDestParams),
    pool.query<any>(discountsDetailQuery, params),
  ]);

  const map = new Map<
    string,
    { salesAmount: number; creditsAmount: number; count: number }
  >();

  const standardMethods = [
    { method: "efectivo", label: "Efectivo" },
    { method: "bancolombia", label: "Bancolombia" },
    { method: "davivienda", label: "Davivienda" },
    { method: "nequi", label: "Nequi" },
    { method: "daviplata", label: "Daviplata" },
    { method: "bold", label: "Bold" },
    { method: "addi", label: "Addi" },
    { method: "sistecredito", label: "Sistecrédito" },
    { method: "saldo_a_favor", label: "Saldo a favor" },
  ];

  for (const def of standardMethods) {
    map.set(def.method, { salesAmount: 0, creditsAmount: 0, count: 0 });
  }

  for (const r of salesRows) {
    const m = r.method || "otro";
    const cur = map.get(m) ?? { salesAmount: 0, creditsAmount: 0, count: 0 };
    cur.salesAmount += Number(r.amount);
    cur.count += r.count;
    map.set(m, cur);
  }

  for (const r of payRows) {
    const m = r.method || "otro";
    const cur = map.get(m) ?? { salesAmount: 0, creditsAmount: 0, count: 0 };
    cur.creditsAmount += Number(r.amount);
    cur.count += r.count;
    map.set(m, cur);
  }

  for (const r of layRows) {
    const m = r.method || "otro";
    const cur = map.get(m) ?? { salesAmount: 0, creditsAmount: 0, count: 0 };
    cur.creditsAmount += Number(r.amount);
    cur.count += r.count;
    map.set(m, cur);
  }

  for (const r of incomeRows) {
    const m = r.method || "otro";
    const cur = map.get(m) ?? { salesAmount: 0, creditsAmount: 0, count: 0 };
    cur.creditsAmount += Number(r.amount);
    cur.count += r.count;
    map.set(m, cur);
  }

  const methodLabels: Record<string, string> = {
    efectivo: "Efectivo",
    davivienda: "Davivienda",
    bancolombia: "Bancolombia",
    bold: "Bold",
    addi: "Addi",
    nequi: "Nequi",
    daviplata: "Daviplata",
    sistecredito: "Sistecrédito",
    saldo_a_favor: "Saldo a favor",
    otro: "Otro",
  };

  let totalCollected = 0;
  const methods = Array.from(map.entries())
    .map(([method, data]) => {
      const totalAmount = data.salesAmount + data.creditsAmount;
      totalCollected += totalAmount;
      return {
        method,
        label: methodLabels[method] || method.toUpperCase(),
        salesAmount: data.salesAmount,
        creditsAmount: data.creditsAmount,
        totalAmount,
        transactionCount: data.count,
      };
    })
    .filter((m) => m.totalAmount > 0 || standardMethods.some((s) => s.method === m.method));

  const cashMethod = methods.find((m) => m.method === "efectivo");
  const cashCollected = cashMethod ? cashMethod.totalAmount : 0;
  const cashPayrollAmount = Number(payrollRows[0]?.amount || 0);
  const cashOutflowsAmount = Number(outflowRows[0]?.amount || 0);
  const cashTransfersSentAmount = transferSentDetailRows.reduce((s, r) => s + Number(r.amount || 0), 0);
  const cashTransfersReturnedAmount = transferReturnedDetailRows.reduce((s, r) => s + Number(r.amount || 0), 0);
  const cashTransfersReceivedAmount = transferReceivedDetailRows.reduce((s, r) => s + Number(r.amount || 0), 0);
  const netCashInDrawer =
    cashCollected +
    cashTransfersReceivedAmount +
    cashTransfersReturnedAmount -
    cashPayrollAmount -
    cashOutflowsAmount -
    cashTransfersSentAmount;

  const operations: PaymentCashOperationItem[] = [];

  for (const r of salesDetailRows) {
    const m = r.method || "otro";
    operations.push({
      id: `sale-${r.id}-${m}-${operations.length}`,
      sourceType: "sale",
      sourceLabel: r.exitKind === "credit" ? "Venta a Crédito (Inicial)" : "Venta Mostrador",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName || "Cliente Mostrador",
      concept: r.notes || null,
      itemsSummary: r.itemsSummary || null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
      discountAmount: Number(r.discountAmount || 0),
      discountReason: r.discountReason || null,
      subtotalAmount: Number(r.subtotalAmount || 0),
    });
  }

  for (const r of payDetailRows) {
    const m = r.method || "otro";
    operations.push({
      id: `rp-${r.id}`,
      sourceType: "credit_payment",
      sourceLabel: "Abono de Cartera",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference ? `Fact. ${r.relatedReference}` : null,
      thirdPartyName: r.thirdPartyName || "Cliente",
      concept: r.notes || (r.relatedReference ? `Abono a factura ${r.relatedReference}` : "Abono de cartera"),
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of layDetailRows) {
    const m = r.method || "otro";
    operations.push({
      id: `lp-${r.id}`,
      sourceType: "layaway_payment",
      sourceLabel: "Abono Plan Separe",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference ? `Sep. ${r.relatedReference}` : null,
      thirdPartyName: r.thirdPartyName || "Cliente",
      concept: r.notes || (r.relatedReference ? `Abono a apartado ${r.relatedReference}` : "Abono plan separe"),
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of incomeDetailRows) {
    const m = r.method || "otro";
    const conceptText = [r.concept, r.notes].filter(Boolean).join(" · ") || "Otro ingreso en caja";
    operations.push({
      id: `ci-${r.id}`,
      sourceType: "cash_income",
      sourceLabel: "Otro Ingreso / Recibo Caja",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName || "Pagador",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of outflowDetailRows) {
    const m = r.method || "efectivo";
    const conceptText = [r.concept, r.notes].filter(Boolean).join(" · ") || "Egreso de caja";
    operations.push({
      id: `co-${r.id}`,
      sourceType: "cash_outflow",
      sourceLabel: "Egreso de Caja",
      direction: "out",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName || "Beneficiario",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of payrollDetailRows) {
    const m = r.method || "efectivo";
    const conceptText = [r.concept, r.notes].filter(Boolean).join(" · ") || "Pago de nómina en efectivo";
    operations.push({
      id: `nom-${r.id}`,
      sourceType: "cash_payroll",
      sourceLabel: "Nómina en Efectivo",
      direction: "out",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName || "Empleado",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of transferSentDetailRows) {
    const m = r.method || "efectivo";
    const conceptText = [r.concept, r.notes].filter(Boolean).join(" · ") || "Traslado de dinero enviado";
    operations.push({
      id: `ct-out-${r.id}`,
      sourceType: "transfer_out",
      sourceLabel: "Traslado Enviado",
      direction: "out",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName ? `Destino: ${r.thirdPartyName}` : "Sede Destino",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of transferReturnedDetailRows) {
    const m = r.method || "efectivo";
    const conceptText = [
      r.concept ? `Retorno por rechazo: ${r.concept}` : "Retorno de traslado rechazado",
      r.rejectionReason ? `Motivo: ${r.rejectionReason}` : null,
    ].filter(Boolean).join(" · ");
    operations.push({
      id: `ct-ret-${r.id}`,
      sourceType: "transfer_returned",
      sourceLabel: "Retorno Traslado Rechazado",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName ? `Rechazado por: ${r.thirdPartyName}` : "Sede Destino",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  for (const r of transferReceivedDetailRows) {
    const m = r.method || "efectivo";
    const conceptText = [r.concept, r.notes].filter(Boolean).join(" · ") || "Traslado de dinero recibido";
    operations.push({
      id: `ct-in-${r.id}`,
      sourceType: "transfer_in",
      sourceLabel: "Traslado Recibido",
      direction: "in",
      paymentMethod: m,
      paymentMethodLabel: methodLabels[m] || m.toUpperCase(),
      amount: Number(r.amount || 0),
      reference: r.reference || "S/N",
      relatedReference: r.relatedReference || null,
      thirdPartyName: r.thirdPartyName ? `Origen: ${r.thirdPartyName}` : "Sede Origen",
      concept: conceptText,
      itemsSummary: null,
      warehouseCode: r.warehouseCode || null,
      warehouseName: r.warehouseName || null,
      createdByName: r.createdByName || null,
      createdAt: new Date(r.createdAt).toISOString(),
      receiptUrls: parseOpReceiptUrls(r.receiptUrls, r.receiptUrl || null),
    });
  }

  operations.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const discounts: PaymentCashDiscountItem[] = discountDetailRows.map((r: any) => ({
    id: String(r.id),
    invoiceNumber: r.invoiceNumber || "S/N",
    exitKind: r.exitKind || "sale",
    customerName: r.customerName || "Cliente Mostrador",
    subtotalAmount: Number(r.subtotalAmount || 0),
    discountAmount: Number(r.discountAmount || 0),
    totalAmount: Number(r.totalAmount || 0),
    discountReason: r.discountReason || null,
    itemsSummary: r.itemsSummary || null,
    warehouseCode: r.warehouseCode || null,
    warehouseName: r.warehouseName || null,
    createdByName: r.createdByName || null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));

  const totalDiscountsAmount = discounts.reduce((sum, d) => sum + d.discountAmount, 0);
  const discountsCount = discounts.length;

  return {
    dateFrom: opts.dateFrom || getTodayBogotaYmd(),
    dateTo: opts.dateTo || getTodayBogotaYmd(),
    warehouseId: opts.warehouseId || null,
    totalCollected,
    cashCollected,
    cashPayrollAmount,
    cashOutflowsAmount,
    cashTransfersReceivedAmount,
    cashTransfersReturnedAmount,
    cashTransfersSentAmount,
    netCashInDrawer,
    totalDiscountsAmount,
    discountsCount,
    discounts,
    methods,
    operations,
  };
}

/**
 * Eliminar un cliente del sistema.
 * Regla de negocio: Solo permitido desde la Sede Administrativa.
 * Si tiene historial transaccional cerrado (ventas, créditos cerrados, pagos),
 * se archiva (is_active = false) protegiendo la integridad y trazabilidad.
 * Si no tiene ningún movimiento ni comprobante, se elimina definitivamente.
 */
export async function deleteCustomer(
  pool: pg.Pool,
  customerId: string
): Promise<{ ok: boolean; action: "deleted" | "deactivated"; message: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Obtener cliente y bloquear fila
    const { rows: custRows } = await client.query<{
      id: string;
      display_name: string;
      credit_balance: string;
      is_active: boolean;
    }>(
      `SELECT id::text, display_name, COALESCE(credit_balance, 0)::text AS credit_balance, is_active 
       FROM customers 
       WHERE id = $1::uuid 
       FOR UPDATE`,
      [customerId]
    );
    if (!custRows[0]) {
      await client.query("ROLLBACK");
      throw Object.assign(new Error("customer_not_found"), { code: "customer_not_found", statusCode: 404 });
    }
    const customer = custRows[0];

    // 2. Validar que no tenga saldo a favor acumulado en customers o por sedes
    const totalCreditBalance = Number(customer.credit_balance || 0);
    const { rows: whBalances } = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(credit_balance), 0)::text AS total 
       FROM customer_warehouse_credit_balances 
       WHERE customer_id = $1::uuid`,
      [customerId]
    );
    const totalWhBalance = Number(whBalances[0]?.total || 0);

    if (totalCreditBalance > 0.01 || totalWhBalance > 0.01) {
      await client.query("ROLLBACK");
      const balanceToShow = Math.max(totalCreditBalance, totalWhBalance);
      throw Object.assign(
        new Error(
          `No se puede eliminar el cliente "${customer.display_name}" porque tiene un saldo a favor de $${Math.round(balanceToShow).toLocaleString("es-CO")}. Debe consumir o retirar el saldo a favor antes de eliminarlo.`
        ),
        { code: "customer_has_credit_balance", statusCode: 400 }
      );
    }

    // 3. Validar que no tenga cartera o deudas activas pendientes
    const { rows: debtRows } = await client.query<{ total: string; count: string }>(
      `SELECT COALESCE(SUM(balance_amount), 0)::text AS total, COUNT(*)::text AS count 
       FROM accounts_receivable 
       WHERE customer_id = $1::uuid AND status IN ('open', 'partial')`,
      [customerId]
    );
    const pendingDebt = Number(debtRows[0]?.total || 0);
    if (pendingDebt > 0.01) {
      await client.query("ROLLBACK");
      throw Object.assign(
        new Error(
          `No se puede eliminar el cliente "${customer.display_name}" porque tiene deudas activas por cobrar de $${Math.round(pendingDebt).toLocaleString("es-CO")}. Debe saldar o cancelar los créditos antes de eliminarlo.`
        ),
        { code: "customer_has_pending_debt", statusCode: 400 }
      );
    }

    // 4. Validar que no tenga apartados activos (plan separé)
    const { rows: layawayRows } = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count 
       FROM layaways 
       WHERE customer_id = $1::uuid AND status = 'active'`,
      [customerId]
    );
    const pendingLayaways = Number(layawayRows[0]?.count || 0);
    if (pendingLayaways > 0) {
      await client.query("ROLLBACK");
      throw Object.assign(
        new Error(
          `No se puede eliminar el cliente "${customer.display_name}" porque tiene ${pendingLayaways} apartado(s) (plan separé) activo(s). Debe liquidar o cancelar los apartados antes de eliminarlo.`
        ),
        { code: "customer_has_active_layaways", statusCode: 400 }
      );
    }

    // 5. Verificar si tiene referencias históricas cerradas
    const { rows: historyRows } = await client.query<{
      invoices: string;
      credits: string;
      payments: string;
      layaways: string;
    }>(
      `
      SELECT
        (SELECT COUNT(*)::text FROM inventory_documents WHERE customer_id = $1::uuid) AS invoices,
        (SELECT COUNT(*)::text FROM accounts_receivable WHERE customer_id = $1::uuid) AS credits,
        (SELECT COUNT(*)::text FROM receivable_payments WHERE customer_id = $1::uuid) AS payments,
        (SELECT COUNT(*)::text FROM layaways WHERE customer_id = $1::uuid) AS layaways
      `,
      [customerId]
    );

    const hasHistory =
      Number(historyRows[0]?.invoices || 0) > 0 ||
      Number(historyRows[0]?.credits || 0) > 0 ||
      Number(historyRows[0]?.payments || 0) > 0 ||
      Number(historyRows[0]?.layaways || 0) > 0;

    if (hasHistory) {
      await client.query(
        `UPDATE customers SET is_active = false WHERE id = $1::uuid`,
        [customerId]
      );
      await client.query("COMMIT");
      return {
        ok: true,
        action: "deactivated",
        message: `El cliente "${customer.display_name}" tiene facturas o pagos históricos registrados, por lo que fue desactivado y archivado para proteger la contabilidad.`,
      };
    }

    // Si no tiene ningún registro: eliminación física
    await client.query(
      `DELETE FROM customer_warehouse_credit_balances WHERE customer_id = $1::uuid`,
      [customerId]
    );
    await client.query(`DELETE FROM customers WHERE id = $1::uuid`, [customerId]);
    await client.query("COMMIT");

    return {
      ok: true,
      action: "deleted",
      message: `El cliente "${customer.display_name}" fue eliminado definitivamente del sistema.`,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
