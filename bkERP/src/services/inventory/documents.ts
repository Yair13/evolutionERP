import type pg from "pg";
import { canSeeProductionCost } from "../../lib/inventory-permissions.js";
import type { AuthContext } from "../auth-context.js";
import { listDocumentEvents, type DocumentStatusEventView } from "./document-events.js";
import {
  canManageMovementEditing,
  MOVEMENT_EDIT_TZ,
} from "./movement-edit-settings.js";
import { recordCreditFromExitDocument, debitCustomerWarehouseBalance, creditCustomerWarehouseBalance, ensureMissingCreditReceivables } from "../finance/receivables.js";
import { nextOutflowVoucherNumber } from "../finance/transfers-egress.js";
import { getTodayBogotaYmd } from "../../lib/date-utils.js";
import { redeemLayawayInSale } from "../finance/layaways.js";

export type DocType = "entry" | "exit";
export type ExitKind = "sale" | "return" | "credit" | "warranty" | "distribution" | "transfer" | "return_to_factory" | "exchange";
export type ExchangeSurplusHandling = "favour_balance" | "cash_refund";

export type ConfirmExitInput = {
  exitKind: ExitKind;
  lines: ConfirmLineInput[];
  notes?: string | null;
  customerName?: string | null;
  relatedInvoiceNumber?: string | null;
  createProductionOrder?: boolean;
  customerId?: string | null;
  paymentMethod?: string | null;
  paymentBreakdown?: { method: string; amount: number }[] | null;
  destinationWarehouseId?: string | null;
  layawayId?: string | null;
  receiptUrl?: string | null;
  receiptUrls?: string[] | null;
  receiptFilename?: string | null;
  discountAmount?: number;
  discountReason?: string | null;
  exchangeSurplusHandling?: ExchangeSurplusHandling | null;
};

export type ConfirmLineInput = {
  productId: string;
  quantity: number;
  unitSalePrice?: number;
  isReturn?: boolean;
};

function resolveUnitSalePrice(requested: number | undefined, suggested: number): number {
  const min = Math.round(Number(suggested) || 0);
  if (requested == null || !Number.isFinite(requested)) {
    return min;
  }
  const price = Math.round(Number(requested));
  if (price < min) {
    throw Object.assign(new Error("sale_price_below_suggested"), {
      code: "sale_price_below_suggested",
      suggested: min,
      requested: price,
    });
  }
  return price;
}

export type InventoryDocumentSummary = {
  id: string;
  warehouseId?: string;
  docType: DocType | "warranty" | "return" | "adjustment";
  status: string;
  notes: string | null;
  reason?: string | null;
  lineCount: number;
  totalQuantity: number;
  createdAt: string;
  completedAt: string | null;
  createdByName: string | null;
  invoiceNumber?: string | null;
  exitKind?: ExitKind | null;
  customerName?: string | null;
  relatedInvoiceNumber?: string | null;
  warehouseName?: string | null;
  warehouseCode?: string | null;
  subtotalAmount?: number;
  discountAmount?: number;
  discountReason?: string | null;
  totalAmount?: number;
  lastEditObservation?: string | null;
  lastUnlockObservation?: string | null;
  editCount?: number;
  editingUnlocked?: boolean;
  productionOrderCode?: string | null;
  purchaseOrderCode?: string | null;
  entryType?: string | null;
  labelsPrintedAt?: string | null;
  backupLabels?: BackupLabelsData | null;
  customerTaxId?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  metadata?: any;
};

export type BackupLabelItem = {
  productId: string;
  productName: string;
  referenceCode: string;
  barcode: string | null;
  quantity: number;
};

export type BackupLabelsData = {
  status: "pending" | "printed";
  totalQuantity: number;
  items: BackupLabelItem[];
  requestedAt: string;
  requestedBy: string;
  requestedByName?: string | null;
  printedAt?: string | null;
  printedBy?: string | null;
  printedByName?: string | null;
};

export type CreateBackupLabelsInput = {
  items: Array<{
    productId: string;
    quantity: number;
  }>;
};

export type DocumentLineView = {
  id: string;
  productId: string;
  productName: string;
  referenceCode: string;
  barcode?: string | null;
  imageUrl: string | null;
  quantity: number;
  unitSalePrice: number | null;
  unitCost: number | null;
  lineNotes?: string | null;
  expectedQuantity?: number | null;
  countedQuantity?: number | null;
  difference?: number | null;
};

export type InventoryDocumentDetail = InventoryDocumentSummary & {
  lines: DocumentLineView[];
  events?: DocumentStatusEventView[];
  customerId?: string | null;
  customerCreditBalance?: number;
  customerTotalWarehouseDebt?: number;
  receivable?: {
    id: string;
    totalAmount: number;
    initialPayment: number;
    paidAmount: number;
    balanceAmount: number;
    status: string;
    dueDate: string | null;
  } | null;
};

export type UnlockDocumentEditingInput = {
  observation: string;
};

export type MovementKind = "entry" | "production_order" | "exit" | ExitKind;

export type EditCompletedDocumentInput = {
  movementKind: MovementKind;
  lines: ConfirmLineInput[];
  notes?: string | null;
  customerName?: string | null;
  relatedInvoiceNumber?: string | null;
};

function parseMovementKind(kind: MovementKind): {
  docType: InventoryDocumentSummary["docType"];
  exitKind: ExitKind | null;
  isEntry: boolean;
  isProductionOrder?: boolean;
} {
  if (kind === "entry") {
    return { docType: "entry", exitKind: null, isEntry: true };
  }
  if (kind === "production_order") {
    return { docType: "entry", exitKind: null, isEntry: true, isProductionOrder: true };
  }
  const effectiveExitKind: ExitKind = kind === "exit" ? "sale" : (kind as ExitKind);
  return { docType: docTypeForExitKind(effectiveExitKind), exitKind: effectiveExitKind, isEntry: false };
}

function mergeEditLines(lines: ConfirmLineInput[]): ConfirmLineInput[] {
  const map = new Map<string, { quantity: number; unitSalePrice?: number }>();
  for (const line of lines) {
    const qty = Number(line.quantity);
    if (!line.productId || !Number.isFinite(qty) || qty <= 0) continue;
    const prev = map.get(line.productId);
    const unitSalePrice =
      line.unitSalePrice != null && Number.isFinite(Number(line.unitSalePrice))
        ? Number(line.unitSalePrice)
        : prev?.unitSalePrice;
    map.set(line.productId, {
      quantity: (prev?.quantity ?? 0) + qty,
      ...(unitSalePrice !== undefined ? { unitSalePrice } : {}),
    });
  }
  return [...map.entries()].map(([productId, data]) => ({
    productId,
    quantity: data.quantity,
    ...(data.unitSalePrice !== undefined ? { unitSalePrice: data.unitSalePrice } : {}),
  }));
}

function warehouseScopeSql(
  auth: AuthContext,
  warehouseId: string | null | undefined,
  alias: string,
  params: unknown[]
): string {
  if (warehouseId) {
    params.push(warehouseId);
    return `${alias}.warehouse_id = $${params.length}::uuid`;
  }
  if (auth.warehouseIds === null || auth.hasAdminAccess) {
    return "TRUE";
  }
  if (auth.warehouseIds.length === 0) {
    return "FALSE";
  }
  params.push(auth.warehouseIds);
  return `${alias}.warehouse_id = ANY($${params.length}::uuid[])`;
}

function movementTypeFor(docType: DocType): string {
  return docType === "entry" ? "entry_factory" : "sale";
}

function signedQuantity(docType: DocType, qty: number): number {
  const n = Math.abs(qty);
  return docType === "entry" ? n : -n;
}

function docTypeForExitKind(kind: ExitKind): InventoryDocumentSummary["docType"] {
  if (kind === "warranty") return "warranty";
  if (kind === "return") return "return";
  return "exit";
}

function movementTypeForExitKind(kind: ExitKind): string {
  switch (kind) {
    case "sale":
      return "sale";
    case "credit":
      return "credit";
    case "warranty":
      return "warranty";
    case "return":
      return "return_in";
    case "distribution":
      return "transfer_out";
    case "transfer":
      return "transfer_out";
    case "return_to_factory":
      return "transfer_out";
    case "exchange":
      return "exchange";
  }
}

/** Devolución ingresa stock; el resto de salidas lo reduce. */
function signedQuantityForExit(kind: ExitKind, qty: number): number {
  const n = Math.abs(qty);
  return kind === "return" ? n : -n;
}

function exitKindLabel(kind: ExitKind): string {
  switch (kind) {
    case "sale":
      return "Venta";
    case "credit":
      return "Crédito";
    case "warranty":
      return "Garantía";
    case "return":
      return "Devolución";
    case "distribution":
      return "Distribución";
    case "transfer":
      return "Traslado";
    case "return_to_factory":
      return "Devolución a Fábrica";
    case "exchange":
      return "Cambio";
  }
}

/** Normaliza códigos cortos: mayúsculas, sin espacios. Ej. "lc40 - 15" → "LC40-15" */
export function normalizeInvoiceCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/–|—/g, "-");
}

function warehouseCodePrefix(code: string | null | undefined): string {
  return (code ?? "S").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "S";
}

/**
 * Código corto usable en tablet: SEDE-consecutivo (ej. LC40-15).
 * Sin fecha: menos caracteres, más fácil de digitar al recibir en destino.
 */
async function nextInvoiceNumber(
  client: pg.PoolClient,
  warehouseId: string
): Promise<string> {
  const { rows: wh } = await client.query<{ code: string }>(
    `SELECT code FROM warehouses WHERE id = $1::uuid`,
    [warehouseId]
  );
  const prefix = warehouseCodePrefix(wh[0]?.code);
  const { rows: seq } = await client.query<{ n: string }>(
    `
    SELECT COUNT(*)::text AS n
    FROM inventory_documents
    WHERE warehouse_id = $1::uuid AND invoice_number IS NOT NULL
    `,
    [warehouseId]
  );
  const num = Number(seq[0]?.n ?? 0) + 1;
  return `${prefix}-${num}`;
}

async function nextProductionOrderCode(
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
    FROM production_orders
    WHERE warehouse_id = $1::uuid
    `,
    [warehouseId]
  );
  const num = Number(seq[0]?.n ?? 0) + 1;
  const ymd = getTodayBogotaYmd().replace(/-/g, "");
  return `OP-${prefix}-${ymd}-${String(num).padStart(4, "0")}`;
}

async function nextPurchaseOrderCode(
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
    FROM inventory_documents
    WHERE warehouse_id = $1::uuid
      AND (metadata->>'entryType' = 'purchase' OR invoice_number LIKE 'COM-%')
    `,
    [warehouseId]
  );
  const num = Number(seq[0]?.n ?? 0) + 1;
  const ymd = getTodayBogotaYmd().replace(/-/g, "");
  return `COM-${prefix}-${ymd}-${String(num).padStart(4, "0")}`;
}

async function resolveCustomerId(
  client: pg.PoolClient,
  name: string | null | undefined
): Promise<string | null> {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  const { rows: existing } = await client.query<{ id: string }>(
    `SELECT id::text FROM customers WHERE lower(trim(display_name)) = lower(trim($1)) LIMIT 1`,
    [trimmed]
  );
  if (existing[0]) return existing[0].id;
  const { rows: created } = await client.query<{ id: string }>(
    `INSERT INTO customers (display_name) VALUES ($1) RETURNING id::text`,
    [trimmed]
  );
  return created[0]?.id ?? null;
}

export type LinkedEntryType = "distribution" | "transfer" | "return_to_factory";

const ENTRY_EXIT_KIND_MAP: Record<LinkedEntryType, ExitKind> = {
  distribution: "distribution",
  transfer: "transfer",
  return_to_factory: "return_to_factory",
};

export type OriginExitLookup = {
  documentId: string;
  warehouseId: string;
  invoiceNumber: string;
  exitKind: ExitKind;
  destinationWarehouseId: string | null;
  alreadyReceived: boolean;
};

function isLinkedEntryType(value: string | null | undefined): value is LinkedEntryType {
  return value === "distribution" || value === "transfer" || value === "return_to_factory";
}

/** Valida factura de salida para entradas de distribución / traslado / devolución a fábrica.
 * Reglas: solo sede destino, un solo uso, búsqueda tolerante a mayúsculas/espacios. */
export async function lookupOriginExitForEntry(
  pool: pg.Pool,
  opts: {
    invoiceNumber: string;
    entryType: LinkedEntryType;
    receivingWarehouseId: string;
  }
): Promise<OriginExitLookup> {
  const invoiceNumber = normalizeInvoiceCode(opts.invoiceNumber);
  if (!invoiceNumber) {
    throw Object.assign(new Error("origin_invoice_required"), { code: "origin_invoice_required" });
  }

  const expectedKind = ENTRY_EXIT_KIND_MAP[opts.entryType];
  const { rows } = await pool.query<{
    id: string;
    warehouse_id: string;
    invoice_number: string;
    exit_kind: ExitKind | null;
    destination_warehouse_id: string | null;
    status: string;
  }>(
    `
    SELECT
      d.id::text,
      d.warehouse_id::text,
      d.invoice_number,
      d.customer_id::text AS customer_id,
      d.exit_kind,
      d.metadata->>'destinationWarehouseId' AS destination_warehouse_id,
      d.status
    FROM inventory_documents d
    WHERE upper(replace(d.invoice_number, ' ', '')) = $1
      AND d.doc_type IN ('exit', 'warranty', 'return')
    ORDER BY d.completed_at DESC NULLS LAST
    LIMIT 1
    `,
    [invoiceNumber]
  );

  const doc = rows[0];
  if (!doc || doc.status === "cancelled") {
    throw Object.assign(new Error("origin_invoice_not_found"), { code: "origin_invoice_not_found" });
  }
  if (doc.exit_kind !== expectedKind) {
    throw Object.assign(new Error("origin_invoice_wrong_type"), {
      code: "origin_invoice_wrong_type",
      expected: expectedKind,
      actual: doc.exit_kind,
    });
  }
  if (!doc.destination_warehouse_id) {
    throw Object.assign(new Error("origin_invoice_missing_destination"), {
      code: "origin_invoice_missing_destination",
    });
  }
  if (doc.destination_warehouse_id !== opts.receivingWarehouseId) {
    throw Object.assign(new Error("origin_invoice_wrong_destination"), {
      code: "origin_invoice_wrong_destination",
    });
  }

  const canonical = normalizeInvoiceCode(doc.invoice_number);
  const { rows: recv } = await pool.query<{ id: string }>(
    `
    SELECT id::text
    FROM inventory_documents
    WHERE doc_type = 'entry'
      AND status = 'completed'
      AND upper(replace(COALESCE(metadata->>'originInvoiceNumber', ''), ' ', '')) = $1
    LIMIT 1
    `,
    [canonical]
  );

  return {
    documentId: doc.id,
    warehouseId: doc.warehouse_id,
    invoiceNumber: doc.invoice_number,
    exitKind: doc.exit_kind!,
    destinationWarehouseId: doc.destination_warehouse_id,
    alreadyReceived: recv.length > 0,
  };
}

export async function confirmDocument(
  pool: pg.Pool,
  auth: AuthContext,
  warehouseId: string,
  docType: DocType,
  lines: ConfirmLineInput[],
  notes?: string | null,
  entryType?: string | null,
  originInvoiceNumber?: string | null
): Promise<InventoryDocumentDetail> {
  const cleaned = lines
    .map((l) => ({ productId: l.productId, quantity: Number(l.quantity) }))
    .filter((l) => l.quantity > 0);

  if (cleaned.length === 0) {
    throw Object.assign(new Error("lines_required"), { code: "lines_required" });
  }

  const isProductionOrder = docType === "entry" && entryType === "production_order";
  const isPurchase = docType === "entry" && entryType === "purchase";

  let originLink: OriginExitLookup | null = null;
  if (docType === "entry" && isLinkedEntryType(entryType)) {
    if (!originInvoiceNumber?.trim()) {
      throw Object.assign(new Error("origin_invoice_required"), { code: "origin_invoice_required" });
    }
    originLink = await lookupOriginExitForEntry(pool, {
      invoiceNumber: originInvoiceNumber,
      entryType,
      receivingWarehouseId: warehouseId,
    });
    if (originLink.alreadyReceived) {
      throw Object.assign(new Error("origin_invoice_already_received"), {
        code: "origin_invoice_already_received",
      });
    }

    const { rows: originLines } = await pool.query<{
      product_id: string;
      quantity: string;
    }>(
      `
      SELECT product_id::text, ABS(quantity)::text AS quantity
      FROM inventory_document_lines
      WHERE document_id = $1::uuid
      `,
      [originLink.documentId]
    );
    const originByProduct = new Map(
      originLines.map((l) => [l.product_id, Number(l.quantity)])
    );
    for (const line of cleaned) {
      const allowed = originByProduct.get(line.productId);
      if (allowed == null) {
        throw Object.assign(new Error("entry_line_not_in_origin"), {
          code: "entry_line_not_in_origin",
        });
      }
      if (line.quantity > allowed) {
        throw Object.assign(new Error("entry_qty_exceeds_origin"), {
          code: "entry_qty_exceeds_origin",
          requested: line.quantity,
          available: allowed,
        });
      }
    }
    if (cleaned.length !== originByProduct.size) {
      // Must receive exactly the same products as the origin exit (full receipt)
      const cleanedIds = new Set(cleaned.map((l) => l.productId));
      for (const productId of originByProduct.keys()) {
        if (!cleanedIds.has(productId)) {
          throw Object.assign(new Error("entry_missing_origin_lines"), {
            code: "entry_missing_origin_lines",
          });
        }
      }
    }
  }

  const includeCost = canSeeProductionCost(auth);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows: whRows } = await client.query<{ is_factory: boolean }>(
      `SELECT COALESCE(is_factory, false) AS is_factory FROM warehouses WHERE id = $1::uuid`,
      [warehouseId]
    );
    const isFactoryWarehouse = whRows[0]?.is_factory === true;

    if (isProductionOrder && !isFactoryWarehouse) {
      throw Object.assign(new Error("production_order_requires_factory"), {
        code: "production_order_requires_factory",
      });
    }

    let productionOrderId: string | null = null;
    let productionOrderCode: string | null = null;
    let purchaseOrderCode: string | null = null;
    let invoiceNumber: string | null = null;

    if (isProductionOrder) {
      productionOrderCode = await nextProductionOrderCode(client, warehouseId);
      invoiceNumber = productionOrderCode;
      const { rows: poRows } = await client.query<{ id: string }>(
        `INSERT INTO production_orders (order_code, warehouse_id, status, notes, created_by)
         VALUES ($1, $2::uuid, 'open', $3, $4::uuid)
         RETURNING id::text`,
        [productionOrderCode, warehouseId, notes?.trim() || null, auth.userId]
      );
      productionOrderId = poRows[0]!.id;
    } else if (isPurchase) {
      purchaseOrderCode = await nextPurchaseOrderCode(client, warehouseId);
      invoiceNumber = purchaseOrderCode;
    }

    const metadata = {
      entryType: entryType || "transfer",
      originInvoiceNumber: originLink
        ? normalizeInvoiceCode(originLink.invoiceNumber)
        : originInvoiceNumber
          ? normalizeInvoiceCode(originInvoiceNumber)
          : null,
      originDocumentId: originLink?.documentId ?? null,
      productionOrderCode,
      productionOrderId,
      purchaseOrderCode,
    };

    const reason = isProductionOrder
      ? `Orden de producción ${productionOrderCode}`
      : isPurchase
        ? `Entrada por compra ${purchaseOrderCode}`
        : docType === "entry"
          ? "Ingreso de mercancía"
          : "Egreso de mercancía";

    const { rows: docRows } = await client.query<{ id: string }>(
      `
      INSERT INTO inventory_documents (
        warehouse_id, doc_type, status, notes, metadata, created_by, completed_at, reason, invoice_number
      )
      VALUES ($1::uuid, $2, 'completed', $3, $4::jsonb, $5::uuid, now(), $6, $7)
      RETURNING id::text
      `,
      [
        warehouseId,
        docType,
        notes?.trim() || null,
        JSON.stringify(metadata),
        auth.userId,
        reason,
        invoiceNumber,
      ]
    );
    const documentId = docRows[0]!.id;

    await client.query(
      `
      INSERT INTO document_status_events (document_id, status, comment, actor_id)
      VALUES ($1::uuid, 'completed', $2, $3::uuid)
      `,
      [
        documentId,
        isProductionOrder
          ? `Orden de producción confirmada · ${productionOrderCode}`
          : isPurchase
            ? `Entrada por compra confirmada · ${purchaseOrderCode}`
            : docType === "entry"
              ? "Recepción confirmada"
              : "Salida confirmada",
        auth.userId,
      ]
    );

    const movementType = movementTypeFor(docType);

    for (const line of cleaned) {
      const { rows: products } = await client.query<{
        base_sale_price: string;
        production_cost: string;
        name: string;
        reference_code: string;
        barcode: string | null;
        is_active: boolean;
      }>(
        `SELECT base_sale_price::text, production_cost::text, name, reference_code, barcode, is_active
         FROM products WHERE id = $1::uuid`,
        [line.productId]
      );
      const product = products[0];
      if (!product?.is_active) {
        throw Object.assign(new Error("product_not_found"), {
          code: "product_not_found",
          productId: line.productId,
        });
      }

      if (docType === "exit") {
        const { rows: stockRows } = await client.query<{ qty: string }>(
          `
          SELECT COALESCE(SUM(quantity), 0)::text AS qty
          FROM stock_movements
          WHERE warehouse_id = $1::uuid AND product_id = $2::uuid
          `,
          [warehouseId, line.productId]
        );
        const onHand = Number(stockRows[0]?.qty ?? 0);
        if (onHand < line.quantity) {
          throw Object.assign(new Error("insufficient_stock"), {
            code: "insufficient_stock",
            productId: line.productId,
            productName: product.name,
            available: onHand,
            requested: line.quantity,
          });
        }
      }

      const unitSale = Number(product.base_sale_price);
      const unitCost = includeCost ? Number(product.production_cost) : null;

      await client.query(
        `
        INSERT INTO inventory_document_lines (
          document_id, product_id, quantity, unit_cost, unit_sale_price
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5)
        `,
        [documentId, line.productId, line.quantity, unitCost, unitSale]
      );

      await client.query(
        `
        INSERT INTO stock_movements (
          warehouse_id, product_id, movement_type, quantity, unit_cost, batch_id, created_by, notes, production_order_id
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::uuid, $8, $9::uuid)
        `,
        [
          warehouseId,
          line.productId,
          movementType,
          signedQuantity(docType, line.quantity),
          unitCost,
          documentId,
          auth.userId,
          notes?.trim() || null,
          productionOrderId,
        ]
      );
    }

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, warehouseId);
    if (!detail) throw new Error("document_confirm_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function confirmExitDocument(
  pool: pg.Pool,
  auth: AuthContext,
  warehouseId: string,
  input: ConfirmExitInput
): Promise<InventoryDocumentDetail> {
  const { exitKind, lines, notes, customerName, relatedInvoiceNumber } = input;

  if ((exitKind === "sale" || exitKind === "credit") && !customerName?.trim() && !input.customerId) {
    throw Object.assign(new Error("customer_name_required"), { code: "customer_name_required" });
  }
  if (exitKind === "warranty" && !relatedInvoiceNumber?.trim()) {
    throw Object.assign(new Error("related_invoice_required"), { code: "related_invoice_required" });
  }
  if (exitKind === "exchange" && !relatedInvoiceNumber?.trim()) {
    throw Object.assign(new Error("related_invoice_required"), { code: "related_invoice_required" });
  }

  const needsDestination =
    exitKind === "transfer" || exitKind === "distribution" || exitKind === "return_to_factory";
  if (needsDestination && !input.destinationWarehouseId) {
    throw Object.assign(new Error("destination_warehouse_required"), {
      code: "destination_warehouse_required",
    });
  }

  const cleaned = lines
    .map((l) => ({
      productId: l.productId,
      quantity: Number(l.quantity),
      unitSalePrice: l.unitSalePrice,
      isReturn: Boolean(l.isReturn),
    }))
    .filter((l) => l.quantity > 0);

  if (cleaned.length === 0) {
    throw Object.assign(new Error("lines_required"), { code: "lines_required" });
  }

  if ((exitKind === "sale" || exitKind === "credit") && input.paymentBreakdown && input.paymentBreakdown.length > 0) {
    const invalidPayment = input.paymentBreakdown.some(
      (payment) =>
        !payment.method?.trim() ||
        !Number.isFinite(Number(payment.amount)) ||
        Number(payment.amount) <= 0
    );
    if (invalidPayment) {
      throw Object.assign(new Error("payment_total_mismatch"), {
        code: "payment_total_mismatch",
      });
    }
  }

  if (exitKind === "exchange" || exitKind === "warranty") {
    const hasOut = cleaned.some((l) => !l.isReturn);
    const hasIn = cleaned.some((l) => l.isReturn);
    if (!hasOut || !hasIn) {
      throw Object.assign(new Error("exchange_lines_required"), {
        code: "exchange_lines_required",
      });
    }
  }

  const includeCost = canSeeProductionCost(auth);
  const client = await pool.connect();
  const docType = docTypeForExitKind(exitKind);
  const movementType = movementTypeForExitKind(exitKind);

  try {
    await client.query("BEGIN");

    const { rows: whRows } = await client.query<{ is_factory: boolean }>(
      `SELECT COALESCE(is_factory, false) AS is_factory FROM warehouses WHERE id = $1::uuid`,
      [warehouseId]
    );
    const isFactoryWarehouse = whRows[0]?.is_factory === true;

    if (exitKind === "distribution" && !isFactoryWarehouse) {
      throw Object.assign(new Error("distribution_requires_factory"), {
        code: "distribution_requires_factory",
      });
    }

    let destinationWarehouseName: string | null = null;
    let destinationWarehouseCode: string | null = null;
    if (input.destinationWarehouseId) {
      const { rows: destWh } = await client.query<{
        name: string;
        code: string;
        is_factory: boolean;
      }>(
        `SELECT name, code, COALESCE(is_factory, false) AS is_factory
         FROM warehouses WHERE id = $1::uuid AND is_active = true`,
        [input.destinationWarehouseId]
      );
      if (!destWh[0]) {
        throw Object.assign(new Error("destination_warehouse_not_found"), {
          code: "destination_warehouse_not_found",
        });
      }
      if (input.destinationWarehouseId === warehouseId) {
        throw Object.assign(new Error("destination_same_as_origin"), {
          code: "destination_same_as_origin",
        });
      }
      if (exitKind === "return_to_factory" && !destWh[0].is_factory) {
        throw Object.assign(new Error("return_destination_must_be_factory"), {
          code: "return_destination_must_be_factory",
        });
      }
      destinationWarehouseName = destWh[0].name;
      destinationWarehouseCode = destWh[0].code;
    }

    const subtotal = cleaned.reduce(
      (sum, line) => sum + (line.isReturn ? -line.quantity : line.quantity) * (Number(line.unitSalePrice) || 0),
      0
    );
    const maxDiscount = Math.max(0, Math.round(subtotal * 0.10));
    const discountAmount = Math.max(0, Math.round(Number(input.discountAmount) || 0));
    if (discountAmount > maxDiscount) {
      throw Object.assign(new Error("discount_exceeds_max_percent"), {
        code: "discount_exceeds_max_percent",
        subtotal,
        maxDiscount,
        requested: discountAmount,
      });
    }
    const discountReason = input.discountReason?.trim() || null;
    const finalNetSaleTotal = Math.max(0, subtotal - discountAmount);
    const exchangeSurplusAmount =
      exitKind === "exchange" && subtotal < 0
        ? Math.max(0, Math.round(Math.abs(subtotal) * 100) / 100)
        : 0;
    const exchangeSurplusHandling: ExchangeSurplusHandling | null =
      exchangeSurplusAmount > 0
        ? input.exchangeSurplusHandling === "cash_refund"
          ? "cash_refund"
          : "favour_balance"
        : null;

    let customerId = input.customerId || null;
    if (!customerId && customerName?.trim()) {
      customerId = await resolveCustomerId(client, customerName);
    }

    if (exchangeSurplusAmount > 0 && exchangeSurplusHandling === "favour_balance" && !customerId) {
      throw Object.assign(new Error("customer_name_required"), {
        code: "customer_name_required",
      });
    }

    const initialPaidTotalForMeta = (exitKind === "credit" || exitKind === "sale" || exitKind === "exchange" || exitKind === "warranty") && input.paymentBreakdown
      ? Math.round(input.paymentBreakdown.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100) / 100
      : 0;

    if (exitKind === "sale" || exitKind === "exchange" || exitKind === "warranty") {
      if (finalNetSaleTotal > 0 && initialPaidTotalForMeta + 0.01 < finalNetSaleTotal) {
        throw Object.assign(new Error("payment_total_mismatch"), {
          code: "payment_total_mismatch",
          expected: finalNetSaleTotal,
          received: initialPaidTotalForMeta,
        });
      }
      if (initialPaidTotalForMeta > finalNetSaleTotal + 0.01 && !customerId) {
        throw Object.assign(new Error("payment_total_mismatch"), {
          code: "payment_total_mismatch",
          expected: finalNetSaleTotal,
          received: initialPaidTotalForMeta,
        });
      }
    }

    const excessToFavourForMeta =
      (exitKind === "sale" || exitKind === "credit" || exitKind === "exchange" || exitKind === "warranty") && initialPaidTotalForMeta > finalNetSaleTotal
        ? Math.max(0, Math.round((initialPaidTotalForMeta - finalNetSaleTotal) * 100) / 100)
        : 0;

    const creditBalanceForMeta = Math.max(0, Math.round((finalNetSaleTotal - initialPaidTotalForMeta) * 100) / 100);

    const invoiceNumber = await nextInvoiceNumber(client, warehouseId);
    let exchangeRefundVoucherNumber: string | null = null;
    if (exchangeSurplusAmount > 0 && exchangeSurplusHandling === "cash_refund") {
      exchangeRefundVoucherNumber = await nextOutflowVoucherNumber(client, warehouseId);
    }

    const metadata = {
      exitKind,
      customerName: customerName?.trim() || null,
      relatedInvoiceNumber: relatedInvoiceNumber?.trim() || null,
      exitKindLabel: exitKindLabel(exitKind),
      productionOrderCode: null,
      productionOrderId: null,
      paymentMethod: input.paymentMethod || null,
      paymentBreakdown:
        exitKind === "sale" || exitKind === "credit" || exitKind === "exchange" || exitKind === "warranty" ? input.paymentBreakdown || null : null,
      isCredit: exitKind === "credit",
      subtotalAmount: subtotal,
      discountAmount,
      discountReason,
      totalAmount: finalNetSaleTotal,
      paidAmount: initialPaidTotalForMeta,
      excessToFavour:
        exchangeSurplusAmount > 0 && exchangeSurplusHandling === "favour_balance"
          ? exchangeSurplusAmount
          : excessToFavourForMeta > 0
            ? excessToFavourForMeta
            : null,
      exchangeSurplusAmount: exchangeSurplusAmount > 0 ? exchangeSurplusAmount : null,
      exchangeSurplusHandling,
      exchangeRefundVoucherNumber,
      creditTotal: exitKind === "credit" ? finalNetSaleTotal : null,
      creditInitialPayment: exitKind === "credit" ? Math.min(finalNetSaleTotal, initialPaidTotalForMeta) : null,
      creditBalance: exitKind === "credit" ? creditBalanceForMeta : null,
      destinationWarehouseId: input.destinationWarehouseId || null,
      destinationWarehouseName,
      destinationWarehouseCode,
      layawayId: input.layawayId || null,
    };

    const finalReceiptUrls = (input.receiptUrls && input.receiptUrls.length > 0)
      ? input.receiptUrls
      : (input.receiptUrl ? [input.receiptUrl] : []);
    const primaryReceiptUrl = finalReceiptUrls[0] || input.receiptUrl?.trim() || null;
    const jsonReceiptUrls = JSON.stringify(finalReceiptUrls);

    const { rows: docRows } = await client.query<{ id: string }>(
      `
      INSERT INTO inventory_documents (
        warehouse_id, doc_type, status, notes, metadata, created_by, completed_at,
        invoice_number, exit_kind, customer_id, reason, receipt_url, receipt_filename, receipt_urls,
        discount_amount, discount_reason
      )
      VALUES ($1::uuid, $2, 'completed', $3, $4::jsonb, $5::uuid, now(), $6, $7, $8::uuid, $9, $10, $11, $12::jsonb, $13, $14)
      RETURNING id::text
      `,
      [
        warehouseId,
        docType,
        notes?.trim() || null,
        JSON.stringify(metadata),
        auth.userId,
        invoiceNumber,
        exitKind,
        customerId,
        exitKindLabel(exitKind),
        primaryReceiptUrl,
        input.receiptFilename?.trim() || null,
        jsonReceiptUrls,
        discountAmount,
        discountReason,
      ]
    );
    const documentId = docRows[0]!.id;

    await client.query(
      `
      INSERT INTO document_status_events (document_id, status, comment, actor_id)
      VALUES ($1::uuid, 'completed', $2, $3::uuid)
      `,
      [
        documentId,
        `${exitKindLabel(exitKind)} confirmada · ${invoiceNumber}`,
        auth.userId,
      ]
    );

    for (const line of cleaned) {
      const { rows: products } = await client.query<{
        base_sale_price: string;
        production_cost: string;
        name: string;
        reference_code: string;
        is_active: boolean;
      }>(
        `SELECT base_sale_price::text, production_cost::text, name, reference_code, is_active
         FROM products WHERE id = $1::uuid`,
        [line.productId]
      );
      const product = products[0];
      if (!product?.is_active) {
        throw Object.assign(new Error("product_not_found"), {
          code: "product_not_found",
          productId: line.productId,
        });
      }

      if (exitKind !== "return" && !line.isReturn) {
        const { rows: stockRows } = await client.query<{ qty: string }>(
          `
          SELECT COALESCE(SUM(quantity), 0)::text AS qty
          FROM stock_movements
          WHERE warehouse_id = $1::uuid AND product_id = $2::uuid
          `,
          [warehouseId, line.productId]
        );
        const onHand = Number(stockRows[0]?.qty ?? 0);
        if (onHand < line.quantity) {
          throw Object.assign(new Error("insufficient_stock"), {
            code: "insufficient_stock",
            productId: line.productId,
            productName: product.name,
            available: onHand,
            requested: line.quantity,
          });
        }
      }

      // Salidas internas (traslado/distribución/devolución a fábrica) van a un almacén,
      // no a cliente final: se registran sin valor de venta.
      const unitSale = needsDestination
        ? null
        : line.isReturn
          ? Math.max(0, Math.round(Number(line.unitSalePrice) || 0))
          : resolveUnitSalePrice(line.unitSalePrice, Number(product.base_sale_price));
      const unitCost = includeCost ? Number(product.production_cost) : null;
      const lineQty = line.isReturn ? -line.quantity : line.quantity;

      await client.query(
        `
        INSERT INTO inventory_document_lines (
          document_id, product_id, quantity, unit_cost, unit_sale_price
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5)
        `,
        [documentId, line.productId, lineQty, unitCost, unitSale]
      );

      // En Garantía, el producto recibido (line.isReturn) viene defectuoso/por garantía,
      // por lo que NO se suma al stock disponible para venta de la sede.
      if (!(exitKind === "warranty" && line.isReturn)) {
        let signedQty = -line.quantity;
        let movType = movementType;
        if (exitKind === "return" || line.isReturn) {
          signedQty = line.quantity;
          movType = "return_in";
        }

        await client.query(
          `
          INSERT INTO stock_movements (
            warehouse_id, product_id, movement_type, quantity, unit_cost, batch_id, created_by, notes, production_order_id
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::uuid, $8, $9::uuid)
          `,
          [
            warehouseId,
            line.productId,
            movType,
            signedQty,
            unitCost,
            documentId,
            auth.userId,
            notes?.trim() || null,
            null,
          ]
        );
      }
    }

    if (exitKind === "credit") {
      await recordCreditFromExitDocument(client, {
        documentId,
        invoiceNumber,
        warehouseId,
        customerId: customerId!,
        totalAmount: finalNetSaleTotal,
        initialPayments: input.paymentBreakdown || null,
        notes: notes?.trim() || null,
        userId: auth.userId,
        receiptUrl: primaryReceiptUrl,
        receiptFilename: input.receiptFilename?.trim() || null,
        receiptUrls: finalReceiptUrls,
      });
    } else if ((exitKind === "sale" || exitKind === "exchange" || exitKind === "warranty") && input.paymentBreakdown) {
      for (const p of input.paymentBreakdown) {
        const pAmount = Math.round((Number(p.amount) || 0) * 100) / 100;
        if (p.method === "saldo_a_favor" && customerId) {
          await debitCustomerWarehouseBalance(client, customerId, warehouseId, pAmount);
        }
      }
      if (excessToFavourForMeta > 0 && customerId) {
        await creditCustomerWarehouseBalance(client, customerId, warehouseId, excessToFavourForMeta);
      }
    }

    if (exitKind === "exchange" && exchangeSurplusAmount > 0) {
      if (exchangeSurplusHandling === "favour_balance" && customerId) {
        await creditCustomerWarehouseBalance(client, customerId, warehouseId, exchangeSurplusAmount);
      } else if (exchangeSurplusHandling === "cash_refund") {
        const voucherNum = exchangeRefundVoucherNumber || (await nextOutflowVoucherNumber(client, warehouseId));
        const beneficiary = customerName?.trim() || "Cliente Mostrador";
        const origRef = relatedInvoiceNumber?.trim() || "anterior";
        const refundConcept = `Devolución de excedente por cambio de producto (${invoiceNumber} · Ref: ${origRef})`;
        await client.query(
          `
          INSERT INTO cash_outflows (
            voucher_number, warehouse_id, concept, beneficiary_name, beneficiary_doc,
            amount, payment_method, supplier_id, payable_id, reference_code,
            notes, created_by, receipt_url, receipt_filename, receipt_urls
          )
          VALUES (
            $1, $2::uuid, $3, $4, NULL,
            $5, 'efectivo', NULL, NULL, $6,
            $7, $8::uuid, $9, $10, $11::jsonb
          )
          `,
          [
            voucherNum,
            warehouseId,
            refundConcept,
            beneficiary,
            exchangeSurplusAmount,
            invoiceNumber,
            notes?.trim() || `Reembolso en efectivo por diferencia a favor del cliente en cambio ${invoiceNumber}`,
            auth.userId,
            primaryReceiptUrl,
            input.receiptFilename?.trim() || null,
            jsonReceiptUrls,
          ]
        );
      }
    }

    if (input.layawayId && customerId) {
      await redeemLayawayInSale(client, {
        layawayId: input.layawayId,
        documentId,
        saleTotal: finalNetSaleTotal,
        customerId,
      });
    }

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, warehouseId);
    if (!detail) throw new Error("document_confirm_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function listDocuments(
  pool: pg.Pool,
  auth: AuthContext,
  opts?: {
    warehouseId?: string | null;
    docType?: DocType | "adjustment";
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  }
): Promise<{ items: InventoryDocumentSummary[]; total: number }> {
  const limit = Math.min(Math.max(opts?.limit ?? 1000, 1), 5000);
  const offset = Math.max(opts?.offset ?? 0, 0);
  const params: unknown[] = [];
  const whFilter = warehouseScopeSql(auth, opts?.warehouseId, "d", params);
  let typeFilter = "";
  if (opts?.docType === "entry") {
    typeFilter = ` AND d.doc_type = 'entry'`;
  } else if (opts?.docType === "exit") {
    typeFilter = ` AND d.doc_type IN ('exit', 'warranty', 'return')`;
  } else if (opts?.docType === "adjustment") {
    typeFilter = ` AND d.doc_type = 'adjustment'`;
  }

  let dateFilter = "";
  if (opts?.dateFrom) {
    params.push(opts.dateFrom);
    dateFilter += ` AND (COALESCE(d.completed_at, d.created_at) AT TIME ZONE 'America/Bogota')::date >= $${params.length}::date`;
  }
  if (opts?.dateTo) {
    params.push(opts.dateTo);
    dateFilter += ` AND (COALESCE(d.completed_at, d.created_at) AT TIME ZONE 'America/Bogota')::date <= $${params.length}::date`;
  }

  const countSql = `
    SELECT COUNT(*)::text AS c FROM inventory_documents d
    WHERE d.status IN ('completed', 'cancelled') AND (${whFilter}) ${typeFilter}${dateFilter}
  `;
  const { rows: countRows } = await pool.query<{ c: string }>(countSql, params);
  const total = Number(countRows[0]?.c ?? 0);

  const listParams = [...params, limit, offset];
  const limitIdx = listParams.length - 1;
  const offsetIdx = listParams.length;
  const { rows } = await pool.query<{
    id: string;
    warehouse_id: string;
    warehouse_name: string;
    warehouse_code: string;
    doc_type: string;
    status: string;
    notes: string | null;
    reason: string | null;
    metadata: any;
    line_count: string;
    total_qty: string;
    subtotal_amount: string;
    discount_amount: string;
    discount_reason: string | null;
    total_amount: string;
    created_at: string;
    completed_at: string | null;
    created_by_name: string | null;
    invoice_number: string | null;
    exit_kind: ExitKind | null;
    customer_name: string | null;
    production_order_code: string | null;
    purchase_order_code: string | null;
    entry_type: string | null;
    labels_printed_at: string | null;
    edit_count: string;
    last_edit_observation: string | null;
    last_unlock_observation: string | null;
    editing_unlocked: boolean;
  }>(
    `
    SELECT
      d.id::text,
      d.warehouse_id::text,
      w.name AS warehouse_name,
      w.code AS warehouse_code,
      d.doc_type,
      d.status,
      d.notes,
      d.reason,
      d.metadata,
      COUNT(l.id)::text AS line_count,
      COALESCE(SUM(l.quantity), 0)::text AS total_qty,
      COALESCE(SUM(l.quantity * COALESCE(l.unit_sale_price, 0)), 0)::text AS subtotal_amount,
      COALESCE(d.discount_amount, 0)::text AS discount_amount,
      d.discount_reason,
      GREATEST(0, COALESCE(SUM(l.quantity * COALESCE(l.unit_sale_price, 0)), 0) - COALESCE(d.discount_amount, 0))::text AS total_amount,
      d.created_at::text,
      d.completed_at::text,
      u.full_name AS created_by_name,
      d.invoice_number,
      d.customer_id::text AS customer_id,
      d.exit_kind,
      COALESCE(c.display_name, d.metadata->>'customerName') AS customer_name,
      d.metadata->>'productionOrderCode' AS production_order_code,
      d.metadata->>'purchaseOrderCode' AS purchase_order_code,
      d.metadata->>'entryType' AS entry_type,
      d.metadata->>'labelsPrintedAt' AS labels_printed_at,
      (
        SELECT COUNT(*)::text
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edited'
      ) AS edit_count,
      (
        SELECT e.comment
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edited'
        ORDER BY e.created_at DESC
        LIMIT 1
      ) AS last_edit_observation,
      (
        SELECT e.comment
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edit_unlocked'
        ORDER BY e.created_at DESC
        LIMIT 1
      ) AS last_unlock_observation,
      (d.editing_unlocked_at IS NOT NULL) AS editing_unlocked
    FROM inventory_documents d
    JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN inventory_document_lines l ON l.document_id = d.id
    LEFT JOIN users u ON u.id = d.created_by
    LEFT JOIN customers c ON c.id = d.customer_id
    WHERE d.status IN ('completed', 'cancelled') AND (${whFilter}) ${typeFilter}${dateFilter}
    GROUP BY d.id, d.warehouse_id, w.name, w.code, u.full_name, d.invoice_number, d.exit_kind, c.display_name, d.metadata, d.reason, d.discount_amount, d.discount_reason
    ORDER BY d.completed_at DESC NULLS LAST, d.created_at DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `,
    listParams
  );

  return {
    items: rows.map((r) => ({
      id: r.id,
      warehouseId: r.warehouse_id,
      warehouseName: r.warehouse_name,
      warehouseCode: r.warehouse_code,
      docType: r.doc_type as InventoryDocumentSummary["docType"],
      status: r.status,
      notes: r.notes,
      reason: r.reason,
      metadata: r.metadata ?? null,
      lineCount: Number(r.line_count),
      totalQuantity: Number(r.total_qty),
      createdAt: r.created_at,
      completedAt: r.completed_at,
      createdByName: r.created_by_name,
      invoiceNumber: r.invoice_number,
      exitKind: r.exit_kind,
      customerName: r.customer_name,
      productionOrderCode: r.production_order_code,
      purchaseOrderCode: r.purchase_order_code,
      entryType: r.entry_type,
      labelsPrintedAt: r.labels_printed_at,
      backupLabels: r.metadata?.backupLabels ?? null,
      subtotalAmount: Number(r.subtotal_amount),
      discountAmount: Number(r.discount_amount),
      discountReason: r.discount_reason,
      totalAmount: Number(r.total_amount),
      editCount: Number(r.edit_count),
      lastEditObservation: r.last_edit_observation,
      lastUnlockObservation: r.last_unlock_observation,
      editingUnlocked: r.editing_unlocked,
    })),
    total,
  };
}

export async function unlockDocumentEditing(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  input: UnlockDocumentEditingInput
): Promise<InventoryDocumentDetail> {
  if (!canManageMovementEditing(auth)) {
    throw Object.assign(new Error("movement_edit_forbidden"), { code: "movement_edit_forbidden" });
  }

  const observation = input.observation?.trim();
  if (!observation) {
    throw Object.assign(new Error("observation_required"), { code: "observation_required" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      status: string;
      is_today: boolean;
      already_unlocked: boolean;
    }>(
      `
      SELECT
        warehouse_id::text,
        status,
        (
          (COALESCE(completed_at, created_at) AT TIME ZONE $2)::date
          = (now() AT TIME ZONE $2)::date
        ) AS is_today,
        (editing_unlocked_at IS NOT NULL) AS already_unlocked
      FROM inventory_documents
      WHERE id = $1::uuid
      `,
      [documentId, MOVEMENT_EDIT_TZ]
    );
    const doc = docRows[0];
    if (!doc || doc.status !== "completed") {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }

    if (!doc.already_unlocked) {
      await client.query(
        `
        UPDATE inventory_documents
        SET editing_unlocked_at = now(), editing_unlocked_by = $2::uuid
        WHERE id = $1::uuid
        `,
        [documentId, auth.userId]
      );
      await client.query(
        `
        INSERT INTO document_status_events (document_id, status, comment, actor_id)
        VALUES ($1::uuid, 'edit_unlocked', $2, $3::uuid)
        `,
        [documentId, observation, auth.userId]
      );
    }

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, doc.warehouse_id);
    if (!detail) throw new Error("document_unlock_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function editCompletedDocument(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  input: EditCompletedDocumentInput
): Promise<InventoryDocumentDetail> {
  if (!canManageMovementEditing(auth)) {
    throw Object.assign(new Error("movement_edit_forbidden"), { code: "movement_edit_forbidden" });
  }

  const { movementKind, notes, customerName, relatedInvoiceNumber } = input;
  const parsed = parseMovementKind(movementKind);

  if ((parsed.exitKind === "sale" || parsed.exitKind === "credit") && !customerName?.trim()) {
    throw Object.assign(new Error("customer_name_required"), { code: "customer_name_required" });
  }
  if (parsed.exitKind === "warranty" && !relatedInvoiceNumber?.trim()) {
    throw Object.assign(new Error("related_invoice_required"), { code: "related_invoice_required" });
  }

  const cleaned = mergeEditLines(input.lines);
  if (cleaned.length === 0) {
    throw Object.assign(new Error("lines_required"), { code: "lines_required" });
  }

  const includeCost = canSeeProductionCost(auth);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      doc_type: string;
      exit_kind: ExitKind | null;
      status: string;
      completed_at: string | null;
      created_at: string;
      is_today: boolean;
      editing_unlocked: boolean;
      invoice_number: string | null;
      customer_id: string | null;
      existing_customer_name: string | null;
      discount_amount: string;
      metadata: any;
    }>(
      `
      SELECT
        d.warehouse_id::text,
        d.doc_type,
        d.exit_kind,
        d.status,
        d.completed_at::text,
        d.created_at::text,
        (
          (COALESCE(d.completed_at, d.created_at) AT TIME ZONE $2)::date
          = (now() AT TIME ZONE $2)::date
        ) AS is_today,
        (d.editing_unlocked_at IS NOT NULL) AS editing_unlocked,
        d.invoice_number,
        d.customer_id::text AS customer_id,
        c.display_name AS existing_customer_name,
        COALESCE(d.discount_amount, 0)::text AS discount_amount,
        d.metadata
      FROM inventory_documents d
      LEFT JOIN customers c ON c.id = d.customer_id
      WHERE d.id = $1::uuid
      `,
      [documentId, MOVEMENT_EDIT_TZ]
    );
    const doc = docRows[0];
    if (!doc || doc.status !== "completed") {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }

    if (!doc.editing_unlocked) {
      throw Object.assign(new Error("editing_not_unlocked"), { code: "editing_not_unlocked" });
    }

    const warehouseId = doc.warehouse_id;
    const exitKind = parsed.exitKind;
    const isEntry = parsed.isEntry;
    const movementType = isEntry
      ? movementTypeFor("entry")
      : movementTypeForExitKind(exitKind!);

    const prevMetadata = (doc.metadata && typeof doc.metadata === "object") ? (doc.metadata as any) : {};
    const isProductionOrder = parsed.isProductionOrder || (isEntry && prevMetadata.entryType === "production_order");

    let productionOrderCode = prevMetadata.productionOrderCode ?? null;
    let productionOrderId = prevMetadata.productionOrderId ?? null;

    if (isProductionOrder && !productionOrderCode) {
      productionOrderCode = await nextProductionOrderCode(client, warehouseId);
      const { rows: poRows } = await client.query<{ id: string }>(
        `INSERT INTO production_orders (order_code, warehouse_id, status, notes, created_by)
         VALUES ($1, $2::uuid, 'open', $3, $4::uuid)
         RETURNING id::text`,
        [productionOrderCode, warehouseId, notes?.trim() || null, auth.userId]
      );
      productionOrderId = poRows[0]?.id ?? null;
    }

    const metadata = isEntry
      ? {
          ...prevMetadata,
          entryType: isProductionOrder ? "production_order" : (prevMetadata.entryType || "distribution"),
          productionOrderCode: isProductionOrder ? productionOrderCode : (prevMetadata.productionOrderCode ?? null),
          productionOrderId: isProductionOrder ? productionOrderId : (prevMetadata.productionOrderId ?? null),
        }
      : {
          ...prevMetadata,
          exitKind: exitKind!,
          isCredit: exitKind === "credit",
          customerName: customerName?.trim() || null,
          relatedInvoiceNumber: relatedInvoiceNumber?.trim() || null,
          exitKindLabel: exitKindLabel(exitKind!),
          ...(exitKind === "credit" && doc.exit_kind !== "credit"
            ? {
                paymentBreakdown: [],
                paymentMethod: null,
                paidAmount: 0,
                creditInitialPayment: 0,
              }
            : {}),
        };

    const customerId = isEntry
      ? null
      : (doc.customer_id &&
          doc.existing_customer_name &&
          customerName?.trim() &&
          doc.existing_customer_name.trim().toLowerCase() === customerName.trim().toLowerCase())
        ? doc.customer_id
        : await resolveCustomerId(client, customerName);

    // Revertir el inventario previo del comprobante antes de aplicar las nuevas cantidades
    await client.query(
      `DELETE FROM stock_movements WHERE batch_id = $1::uuid`,
      [documentId]
    );

    await client.query(`DELETE FROM inventory_document_lines WHERE document_id = $1::uuid`, [documentId]);

    await client.query(
      `
      UPDATE inventory_documents
      SET
        doc_type = $2,
        exit_kind = $3,
        notes = $4,
        metadata = $5::jsonb,
        customer_id = $6::uuid,
        reason = $7
      WHERE id = $1::uuid
      `,
      [
        documentId,
        parsed.docType,
        exitKind,
        notes?.trim() || null,
        JSON.stringify(metadata),
        customerId,
        isEntry ? (isProductionOrder && productionOrderCode ? `Orden de producción ${productionOrderCode}` : null) : exitKindLabel(exitKind!),
      ]
    );

    for (const line of cleaned) {
      const { rows: products } = await client.query<{
        base_sale_price: string;
        production_cost: string;
        name: string;
        is_active: boolean;
      }>(
        `SELECT base_sale_price::text, production_cost::text, name, is_active
         FROM products WHERE id = $1::uuid`,
        [line.productId]
      );
      const product = products[0];
      if (!product?.is_active) {
        throw Object.assign(new Error("product_not_found"), { code: "product_not_found", productId: line.productId });
      }

      if (!isEntry && exitKind !== "return") {
        const { rows: stockRows } = await client.query<{ qty: string }>(
          `
          SELECT COALESCE(SUM(quantity), 0)::text AS qty
          FROM stock_movements
          WHERE warehouse_id = $1::uuid AND product_id = $2::uuid
          `,
          [warehouseId, line.productId]
        );
        const onHand = Number(stockRows[0]?.qty ?? 0);
        if (onHand < line.quantity) {
          throw Object.assign(new Error("insufficient_stock"), {
            code: "insufficient_stock",
            productId: line.productId,
            productName: product.name,
            available: onHand,
            requested: line.quantity,
          });
        }
      }

      const suggested = Number(product.base_sale_price);
      const unitSale = isEntry
        ? suggested
        : resolveUnitSalePrice(line.unitSalePrice, suggested);
      const unitCost = includeCost ? Number(product.production_cost) : null;

      const signedQty = isEntry
        ? signedQuantity("entry", line.quantity)
        : signedQuantityForExit(exitKind!, line.quantity);

      await client.query(
        `
        INSERT INTO inventory_document_lines (
          document_id, product_id, quantity, unit_cost, unit_sale_price
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5)
        `,
        [documentId, line.productId, line.quantity, unitCost, unitSale]
      );

      await client.query(
        `
        INSERT INTO stock_movements (
          warehouse_id, product_id, movement_type, quantity, unit_cost, batch_id, created_by, notes
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::uuid, $8)
        `,
        [
          warehouseId,
          line.productId,
          movementType,
          signedQty,
          unitCost,
          documentId,
          auth.userId,
          "Cambios aplicados",
        ]
      );
    }

    const auditLabel = isEntry ? "Entrada" : exitKindLabel(exitKind!);
    await client.query(
      `
      INSERT INTO document_status_events (document_id, status, comment, actor_id)
      VALUES ($1::uuid, 'edited', $2, $3::uuid)
      `,
      [
        documentId,
        `Guardado: ${auditLabel} · ${cleaned.length} línea(s)${doc.invoice_number ? ` · ${doc.invoice_number}` : ""}`,
        auth.userId,
      ]
    );

    const { rows: sumRows } = await client.query<{ subtotal: string }>(
      `SELECT COALESCE(SUM(quantity * COALESCE(unit_sale_price, 0)), 0)::text AS subtotal
       FROM inventory_document_lines WHERE document_id = $1::uuid`,
      [documentId]
    );
    const subtotal = Number(sumRows[0]?.subtotal ?? 0);
    const discount = Number(doc.discount_amount ?? 0);
    const newTotal = Math.max(0, subtotal - discount);

    if (exitKind === "credit") {
      const { rows: existingAr } = await client.query<{ id: string }>(
        `SELECT id::text FROM accounts_receivable WHERE document_id = $1::uuid LIMIT 1`,
        [documentId]
      );

      if (existingAr.length > 0) {
        await client.query(
          `UPDATE accounts_receivable
           SET customer_id = COALESCE($3::uuid, customer_id),
               total_amount = $2,
               balance_amount = GREATEST(0, $2 - GREATEST(COALESCE(initial_payment, 0), COALESCE(paid_amount, 0))),
               status = CASE
                 WHEN GREATEST(0, $2 - GREATEST(COALESCE(initial_payment, 0), COALESCE(paid_amount, 0))) <= 0 THEN 'paid'
                 WHEN COALESCE(paid_amount, 0) > 0 OR COALESCE(initial_payment, 0) > 0 THEN 'partial'
                 ELSE 'open'
               END,
               paid_at = CASE
                 WHEN GREATEST(0, $2 - GREATEST(COALESCE(initial_payment, 0), COALESCE(paid_amount, 0))) <= 0 THEN COALESCE(paid_at, now())
                 ELSE NULL
               END
           WHERE document_id = $1::uuid`,
          [documentId, newTotal, customerId]
        );
      } else if (customerId) {
        await client.query(
          `INSERT INTO accounts_receivable (
             document_id, invoice_number, warehouse_id, customer_id,
             total_amount, initial_payment, paid_amount, balance_amount,
             status, notes, created_by, created_at
           )
           VALUES (
             $1::uuid, $2, $3::uuid, $4::uuid,
             $5, 0, 0, $5,
             CASE WHEN $5 <= 0 THEN 'paid' ELSE 'open' END,
             $6, $7::uuid, COALESCE($8::timestamptz, now())
           )`,
          [
            documentId,
            doc.invoice_number || `DOC-${documentId.slice(0, 6)}`,
            warehouseId,
            customerId,
            newTotal,
            notes?.trim() || null,
            auth.userId,
            doc.completed_at || doc.created_at,
          ]
        );
      }

      // Actualizar metadata del documento con los valores del crédito
      await client.query(
        `UPDATE inventory_documents
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'subtotalAmount', $2::numeric,
           'totalAmount', $3::numeric,
           'creditTotal', $3::numeric,
           'creditBalance', (
             SELECT COALESCE(ar.balance_amount, $3::numeric)
             FROM accounts_receivable ar
             WHERE ar.document_id = $1::uuid
             LIMIT 1
           )
         )
         WHERE id = $1::uuid`,
        [documentId, subtotal, newTotal]
      );
    } else {
      // Si antes era un crédito y se cambió a venta de contado u otro tipo, cancelar la cuenta por cobrar abierta
      await client.query(
        `UPDATE accounts_receivable
         SET status = 'cancelled',
             balance_amount = 0
         WHERE document_id = $1::uuid
           AND status <> 'cancelled'`,
        [documentId]
      );

      if (!isEntry) {
        await client.query(
          `UPDATE inventory_documents
           SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
             'subtotalAmount', $2::numeric,
             'totalAmount', $3::numeric
           )
           WHERE id = $1::uuid`,
          [documentId, subtotal, newTotal]
        );
      }
    }

    await client.query(
      `
      UPDATE inventory_documents
      SET editing_unlocked_at = NULL, editing_unlocked_by = NULL
      WHERE id = $1::uuid
      `,
      [documentId]
    );

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, warehouseId);
    if (!detail) throw new Error("document_edit_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getDocument(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  warehouseId?: string | null
): Promise<InventoryDocumentDetail | null> {
  const params: unknown[] = [documentId];
  const whFilter = warehouseScopeSql(auth, warehouseId, "d", params);

  const { rows } = await pool.query<{
    warehouse_id: string;
    id: string;
    doc_type: string;
    status: string;
    notes: string | null;
    reason: string | null;
    line_count: string;
    total_qty: string;
    subtotal_amount: string;
    discount_amount: string;
    discount_reason: string | null;
    total_amount: string;
    created_at: string;
    completed_at: string | null;
    created_by_name: string | null;
    invoice_number: string | null;
    exit_kind: ExitKind | null;
    metadata: any;
    warehouse_name: string;
    warehouse_code: string;
    customer_id: string | null;
    customer_name: string | null;
    customer_tax_id: string | null;
    customer_phone: string | null;
    customer_address: string | null;
    customer_credit_balance: string | null;
    editing_unlocked: boolean;
    edit_count: string;
    last_edit_observation: string | null;
    last_unlock_observation: string | null;
  }>(
    `
    SELECT
      d.id::text,
      d.warehouse_id::text,
      d.doc_type,
      d.status,
      d.notes,
      d.reason,
      COUNT(l.id)::text AS line_count,
      COALESCE(SUM(l.quantity), 0)::text AS total_qty,
      COALESCE(SUM(l.quantity * COALESCE(l.unit_sale_price, 0)), 0)::text AS subtotal_amount,
      COALESCE(d.discount_amount, 0)::text AS discount_amount,
      d.discount_reason,
      GREATEST(0, COALESCE(SUM(l.quantity * COALESCE(l.unit_sale_price, 0)), 0) - COALESCE(d.discount_amount, 0))::text AS total_amount,
      d.created_at::text,
      d.completed_at::text,
      u.full_name AS created_by_name,
      d.invoice_number,
      d.customer_id::text AS customer_id,
      d.exit_kind,
      d.metadata,
      w.name AS warehouse_name,
      w.code AS warehouse_code,
      COALESCE(c.display_name, d.metadata->>'customerName') AS customer_name,
      c.tax_id AS customer_tax_id,
      c.phone AS customer_phone,
      c.address AS customer_address,
      COALESCE((
        SELECT cw.credit_balance
        FROM customer_warehouse_credit_balances cw
        WHERE cw.customer_id = d.customer_id AND cw.warehouse_id = d.warehouse_id
      ), 0)::text AS customer_credit_balance,
      (d.editing_unlocked_at IS NOT NULL) AS editing_unlocked,
      (
        SELECT COUNT(*)::text
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edited'
      ) AS edit_count,
      (
        SELECT e.comment
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edited'
        ORDER BY e.created_at DESC
        LIMIT 1
      ) AS last_edit_observation,
      (
        SELECT e.comment
        FROM document_status_events e
        WHERE e.document_id = d.id AND e.status = 'edit_unlocked'
        ORDER BY e.created_at DESC
        LIMIT 1
      ) AS last_unlock_observation
    FROM inventory_documents d
    JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN inventory_document_lines l ON l.document_id = d.id
    LEFT JOIN users u ON u.id = d.created_by
    LEFT JOIN customers c ON c.id = d.customer_id
    WHERE d.id = $1::uuid AND (${whFilter})
    GROUP BY d.id, d.warehouse_id, d.customer_id, u.full_name, w.name, w.code, c.display_name, c.tax_id, c.phone, c.address, c.credit_balance, d.metadata, d.reason, d.discount_amount, d.discount_reason
    `,
    params
  );
  const head = rows[0];
  if (!head) return null;

  const meta = head.metadata ?? {};

  const countIdUuid =
    typeof meta.countId === "string" && /^[0-9a-f-]{36}$/i.test(meta.countId)
      ? meta.countId
      : null;

  const { rows: lineRows } = await pool.query<{
    id: string;
    product_id: string;
    product_name: string;
    reference_code: string;
    barcode: string | null;
    image_url: string | null;
    quantity: string;
    unit_sale_price: string | null;
    unit_cost: string | null;
    line_notes: string | null;
    expected_quantity: string | null;
    counted_quantity: string | null;
    movement_delta: string | null;
  }>(
    `
    SELECT
      l.id::text,
      l.product_id::text,
      p.name AS product_name,
      p.reference_code,
      p.barcode,
      (
        SELECT COALESCE(
          NULLIF(pi.variants->>'sm', ''),
          NULLIF(pi.variants->>'xs', ''),
          NULLIF(pi.variants->>'md', ''),
          pi.thumb_url,
          pi.url
        )
        FROM product_images pi
        WHERE pi.product_id = p.id
        ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1
      ) AS image_url,
      l.quantity::text,
      l.unit_sale_price::text,
      l.unit_cost::text,
      l.line_notes,
      icl.expected_quantity::text AS expected_quantity,
      icl.counted_quantity::text AS counted_quantity,
      (
        SELECT sm.quantity::text
        FROM stock_movements sm
        WHERE sm.batch_id = l.document_id AND sm.product_id = l.product_id
        LIMIT 1
      ) AS movement_delta
    FROM inventory_document_lines l
    JOIN products p ON p.id = l.product_id
    LEFT JOIN inventory_count_lines icl
      ON $2::uuid IS NOT NULL
     AND icl.count_id = $2::uuid
     AND icl.product_id = l.product_id
    WHERE l.document_id = $1::uuid
    ORDER BY p.name
    `,
    [documentId, countIdUuid]
  );

  return {
    id: head.id,
    warehouseId: head.warehouse_id,
    docType: head.doc_type as InventoryDocumentSummary["docType"],
    status: head.status,
    notes: head.notes,
    reason: head.reason,
    lineCount: Number(head.line_count),
    totalQuantity: Number(head.total_qty),
    createdAt: head.created_at,
    completedAt: head.completed_at,
    createdByName: head.created_by_name,
    invoiceNumber: head.invoice_number,
    exitKind: head.exit_kind,
    customerId: head.customer_id ?? null,
    customerName: head.customer_name ?? meta.customerName ?? null,
    customerTaxId: head.customer_tax_id ?? null,
    customerPhone: head.customer_phone ?? null,
    customerAddress: head.customer_address ?? null,
    customerCreditBalance: Number(head.customer_credit_balance ?? 0),
    relatedInvoiceNumber: meta.relatedInvoiceNumber ?? null,
    productionOrderCode: meta.productionOrderCode ?? null,
    purchaseOrderCode: meta.purchaseOrderCode ?? null,
    entryType: meta.entryType ?? null,
    labelsPrintedAt: meta.labelsPrintedAt ?? null,
    backupLabels: meta.backupLabels ?? null,
    warehouseName: head.warehouse_name,
    warehouseCode: head.warehouse_code,
    subtotalAmount: Number(head.subtotal_amount),
    discountAmount: Number(head.discount_amount),
    discountReason: head.discount_reason,
    totalAmount: Number(head.total_amount),
    editCount: Number(head.edit_count),
    lastEditObservation: head.last_edit_observation,
    lastUnlockObservation: head.last_unlock_observation,
    editingUnlocked: head.editing_unlocked,
    metadata: meta,
    lines: lineRows.map((l) => {
      const expectedQuantity =
        l.expected_quantity != null ? Number(l.expected_quantity) : null;
      const countedQuantity =
        l.counted_quantity != null ? Number(l.counted_quantity) : null;
      let difference: number | null = null;
      if (expectedQuantity != null && countedQuantity != null) {
        difference = countedQuantity - expectedQuantity;
      } else if (l.movement_delta != null) {
        difference = Number(l.movement_delta);
      } else if (l.line_notes) {
        const m = l.line_notes.match(/Δ\s*([+-]?\d+(?:\.\d+)?)/);
        if (m) difference = Number(m[1]);
      }
      return {
        id: l.id,
        productId: l.product_id,
        productName: l.product_name,
        referenceCode: l.reference_code,
        barcode: l.barcode,
        imageUrl: l.image_url,
        quantity: Number(l.quantity),
        unitSalePrice: l.unit_sale_price != null ? Number(l.unit_sale_price) : null,
        unitCost: l.unit_cost != null ? Number(l.unit_cost) : null,
        lineNotes: l.line_notes ?? null,
        expectedQuantity,
        countedQuantity,
        difference,
      };
    }),
    events: await listDocumentEvents(pool, documentId),
    customerTotalWarehouseDebt: await (async () => {
      if (!head.customer_id || !head.warehouse_id) return 0;
      if (head.exit_kind === "credit" && head.status === "completed") {
        await ensureMissingCreditReceivables(pool, head.customer_id);
      }
      const { rows } = await pool.query<{ total: string }>(
        `SELECT COALESCE(SUM(balance_amount), 0)::text AS total
         FROM accounts_receivable
         WHERE customer_id = $1::uuid
           AND warehouse_id = $2::uuid
           AND status IN ('open', 'partial')`,
        [head.customer_id, head.warehouse_id]
      );
      return Number(rows[0]?.total ?? 0);
    })(),
    receivable: await (async () => {
      if (head.exit_kind !== "credit") return null;
      const { rows: arRows } = await pool.query<{
        id: string;
        total_amount: string;
        initial_payment: string;
        paid_amount: string;
        balance_amount: string;
        status: string;
        due_date: string | null;
      }>(
        `SELECT id::text, total_amount::text, initial_payment::text, paid_amount::text, balance_amount::text, status, due_date::text
         FROM accounts_receivable WHERE document_id = $1::uuid LIMIT 1`,
        [documentId]
      );
      if (!arRows[0]) return null;
      return {
        id: arRows[0].id,
        totalAmount: Number(arRows[0].total_amount),
        initialPayment: Number(arRows[0].initial_payment),
        paidAmount: Number(arRows[0].paid_amount),
        balanceAmount: Number(arRows[0].balance_amount),
        status: arRows[0].status,
        dueDate: arRows[0].due_date,
      };
    })(),
  };
}

export async function cancelDocument(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  _warehouseId?: string | null
): Promise<InventoryDocumentDetail> {
  if (!canManageMovementEditing(auth)) {
    throw Object.assign(new Error("movement_edit_forbidden"), { code: "movement_edit_forbidden" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      status: string;
      invoice_number: string | null;
      doc_type: string;
      customer_id: string | null;
      metadata: any;
      created_at: string;
      completed_at: string | null;
    }>(
      `SELECT
         warehouse_id::text,
         status,
         invoice_number,
         doc_type,
         customer_id::text,
         metadata,
         created_at::text,
         completed_at::text
       FROM inventory_documents
       WHERE id = $1::uuid
       FOR UPDATE`,
      [documentId]
    );

    const doc = docRows[0];
    if (!doc) {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }
    if (doc.status === "cancelled") {
      throw Object.assign(new Error("document_already_cancelled"), { code: "document_already_cancelled" });
    }

    await client.query(
      `DELETE FROM stock_movements WHERE batch_id = $1::uuid`,
      [documentId]
    );

    await client.query(
      `UPDATE inventory_documents
       SET status = 'cancelled'
       WHERE id = $1::uuid`,
      [documentId]
    );

    // 1. Si tenía una cuenta por cobrar (venta a crédito) vinculada, anularla y revertir saldos a favor generados o consumidos
    const { rows: arRows } = await client.query<{
      id: string;
      customer_id: string;
      warehouse_id: string;
      status: string;
    }>(
      `SELECT id::text, customer_id::text, warehouse_id::text, status
       FROM accounts_receivable
       WHERE document_id = $1::uuid
       FOR UPDATE`,
      [documentId]
    );

    let handledViaReceivable = false;
    for (const ar of arRows) {
      handledViaReceivable = true;
      const { rows: rpRows } = await client.query<{
        id: string;
        warehouse_id: string;
        payment_method: string;
        amount: string;
        excess_to_favour: string;
        created_at: string;
      }>(
        `SELECT id::text, warehouse_id::text, payment_method, amount::text, excess_to_favour::text, created_at::text
         FROM receivable_payments
         WHERE receivable_id = $1::uuid
         FOR UPDATE`,
        [ar.id]
      );

      for (const rp of rpRows) {
        const whId = rp.warehouse_id || ar.warehouse_id;
        const amt = Math.round((Number(rp.amount) || 0) * 100) / 100;
        const excess = Math.round((Number(rp.excess_to_favour) || 0) * 100) / 100;
        const rpMethod = (rp.payment_method || "").trim().toLowerCase();

        // Si el pago usó saldo a favor previo, restituirlo al cliente
        if (rpMethod === "saldo_a_favor" && amt > 0) {
          await creditCustomerWarehouseBalance(client, ar.customer_id, whId, amt);
        } else if (amt > 0) {
          // Si este abono de la factura anulada cayó dentro de un cierre diario o general ya emitido, descontarlo de sus totales guardados
          const isCash = rpMethod === "efectivo";
          if (isCash) {
            await client.query(
              `
              UPDATE daily_closures
              SET cash_credit_payments = GREATEST(0, ROUND((cash_credit_payments - $1)::numeric, 2)),
                  expected_cash = ROUND((expected_cash - $1)::numeric, 2),
                  cash_difference = ROUND((counted_cash - (expected_cash - $1))::numeric, 2)
              WHERE warehouse_id = $2::uuid
                AND status <> 'voided'
                AND (started_at IS NULL OR started_at < $3::timestamptz)
                AND COALESCE(closed_at, created_at) >= $3::timestamptz
              `,
              [amt, whId, rp.created_at]
            );
          } else {
            const { rows: dcBankRows } = await client.query<{ id: string }>(
              `
              SELECT id::text
              FROM daily_closures
              WHERE warehouse_id = $1::uuid
                AND status <> 'voided'
                AND (started_at IS NULL OR started_at < $2::timestamptz)
                AND COALESCE(closed_at, created_at) >= $2::timestamptz
              FOR UPDATE
              `,
              [whId, rp.created_at]
            );
            for (const dc of dcBankRows) {
              await client.query(
                `
                UPDATE daily_closures
                SET bank_payments_total = GREATEST(0, ROUND((bank_payments_total - $1)::numeric, 2))
                WHERE id = $2::uuid
                `,
                [amt, dc.id]
              );
              await client.query(
                `
                UPDATE closure_payment_breakdown
                SET amount = GREATEST(0, ROUND((amount - $1)::numeric, 2))
                WHERE daily_closure_id = $2::uuid AND method_code = $3
                `,
                [amt, dc.id, rpMethod]
              );
            }
          }

          await client.query(
            `
            UPDATE global_closures
            SET total_credit_payments = GREATEST(0, ROUND((total_credit_payments - $1)::numeric, 2)),
                total_net_cash = CASE
                  WHEN $4::boolean THEN ROUND((total_net_cash - $1)::numeric, 2)
                  ELSE total_net_cash
                END,
                cash_to_withdraw = CASE
                  WHEN $4::boolean THEN GREATEST(0, ROUND(((COALESCE(opening_cash, 0) + total_net_cash - $1) - cash_to_keep)::numeric, 2))
                  ELSE cash_to_withdraw
                END
            WHERE (warehouse_id = $2::uuid OR warehouse_id IS NULL)
              AND ($3::timestamptz AT TIME ZONE 'America/Bogota')::date BETWEEN date_from AND date_to
              AND COALESCE(closed_at, created_at) >= $3::timestamptz
            `,
            [amt, whId, rp.created_at, isCash]
          );
        }

        // Si el pago había generado excedente a favor, descontarlo del saldo a favor de la sede
        if (excess > 0) {
          await client.query(
            `
            UPDATE customer_warehouse_credit_balances
            SET credit_balance = GREATEST(0, ROUND((credit_balance - $3)::numeric, 2)),
                updated_at = now()
            WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
            `,
            [ar.customer_id, whId, excess]
          );
        }
      }

      if (rpRows.length > 0) {
        await client.query(`DELETE FROM receivable_payments WHERE receivable_id = $1::uuid`, [ar.id]);
      }

      await client.query(
        `UPDATE accounts_receivable
         SET status = 'cancelled',
             balance_amount = 0,
             paid_amount = 0
         WHERE id = $1::uuid`,
        [ar.id]
      );

      await client.query(
        `
        UPDATE customers
        SET credit_balance = COALESCE((
          SELECT SUM(credit_balance)
          FROM customer_warehouse_credit_balances
          WHERE customer_id = $1::uuid
        ), 0)
        WHERE id = $1::uuid
        `,
        [ar.customer_id]
      );
    }

    // 2. Si fue una venta de contado/cambio/garantía (sin fila en accounts_receivable),
    // revertir saldos a favor del cliente (si lo tenía) y actualizar cierres diarios/generales si ya habían sido emitidos
    const docMeta = doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
    const rawDocBreakdown = Array.isArray(docMeta.paymentBreakdown) ? docMeta.paymentBreakdown : [];
    const docEffectiveAt = doc.completed_at || doc.created_at;

    if (!handledViaReceivable && doc.customer_id) {
      const creditUsedInDoc = rawDocBreakdown
        .filter((b: any) => b && String(b.method || "").trim().toLowerCase() === "saldo_a_favor")
        .reduce((sum: number, b: any) => sum + (Number(b.amount) || 0), 0);
      const roundedCreditUsed = Math.round(creditUsedInDoc * 100) / 100;

      if (roundedCreditUsed > 0) {
        await creditCustomerWarehouseBalance(client, doc.customer_id, doc.warehouse_id, roundedCreditUsed);
      }

      const metaExcess = Math.round((Number(docMeta.excessToFavour) || 0) * 100) / 100;
      if (metaExcess > 0) {
        await client.query(
          `
          UPDATE customer_warehouse_credit_balances
          SET credit_balance = GREATEST(0, ROUND((credit_balance - $3)::numeric, 2)),
              updated_at = now()
          WHERE customer_id = $1::uuid AND warehouse_id = $2::uuid
          `,
          [doc.customer_id, doc.warehouse_id, metaExcess]
        );
        await client.query(
          `
          UPDATE customers
          SET credit_balance = COALESCE((
            SELECT SUM(credit_balance)
            FROM customer_warehouse_credit_balances
            WHERE customer_id = $1::uuid
          ), 0)
          WHERE id = $1::uuid
          `,
          [doc.customer_id]
        );
      }
    }

    // 2b. Si la venta de salida/garantía tenía pagos registrados en metadata->paymentBreakdown
    // y cayó dentro de un cierre diario o cierre contable general ya guardado, ajustar esos cierres
    if (["exit", "sale", "warranty"].includes(doc.doc_type) && rawDocBreakdown.length > 0) {
      for (const b of rawDocBreakdown) {
        const method = String(b?.method || "").trim().toLowerCase();
        const amt = Math.round((Number(b?.amount) || 0) * 100) / 100;
        if (!method || amt <= 0) continue;

        const isCash = method === "efectivo";
        const isInternalCreditOrLayaway = method === "saldo_a_favor" || method === "apartado";

        if (isCash) {
          await client.query(
            `
            UPDATE daily_closures
            SET cash_sales = GREATEST(0, ROUND((cash_sales - $1)::numeric, 2)),
                expected_cash = ROUND((expected_cash - $1)::numeric, 2),
                cash_difference = ROUND((counted_cash - (expected_cash - $1))::numeric, 2)
            WHERE warehouse_id = $2::uuid
              AND status <> 'voided'
              AND (started_at IS NULL OR started_at < $3::timestamptz)
              AND COALESCE(closed_at, created_at) >= $3::timestamptz
            `,
            [amt, doc.warehouse_id, docEffectiveAt]
          );
        } else if (!isInternalCreditOrLayaway) {
          const { rows: dcBankRows } = await client.query<{ id: string }>(
            `
            SELECT id::text
            FROM daily_closures
            WHERE warehouse_id = $1::uuid
              AND status <> 'voided'
              AND (started_at IS NULL OR started_at < $2::timestamptz)
              AND COALESCE(closed_at, created_at) >= $2::timestamptz
            FOR UPDATE
            `,
            [doc.warehouse_id, docEffectiveAt]
          );
          for (const dc of dcBankRows) {
            await client.query(
              `
              UPDATE daily_closures
              SET bank_payments_total = GREATEST(0, ROUND((bank_payments_total - $1)::numeric, 2))
              WHERE id = $2::uuid
              `,
              [amt, dc.id]
            );
            await client.query(
              `
              UPDATE closure_payment_breakdown
              SET amount = GREATEST(0, ROUND((amount - $1)::numeric, 2))
              WHERE daily_closure_id = $2::uuid AND method_code = $3
              `,
              [amt, dc.id, method]
            );
          }
        }

        await client.query(
          `
          UPDATE global_closures
          SET total_sales = GREATEST(0, ROUND((total_sales - $1)::numeric, 2)),
              total_cash_sales = CASE
                WHEN $4::boolean THEN GREATEST(0, ROUND((total_cash_sales - $1)::numeric, 2))
                ELSE total_cash_sales
              END,
              total_bank_sales = CASE
                WHEN NOT $4::boolean THEN GREATEST(0, ROUND((total_bank_sales - $1)::numeric, 2))
                ELSE total_bank_sales
              END,
              total_net_cash = CASE
                WHEN $4::boolean THEN ROUND((total_net_cash - $1)::numeric, 2)
                ELSE total_net_cash
              END,
              cash_to_withdraw = CASE
                WHEN $4::boolean THEN GREATEST(0, ROUND(((COALESCE(opening_cash, 0) + total_net_cash - $1) - cash_to_keep)::numeric, 2))
                ELSE cash_to_withdraw
              END
          WHERE (warehouse_id = $2::uuid OR warehouse_id IS NULL)
            AND ($3::timestamptz AT TIME ZONE 'America/Bogota')::date BETWEEN date_from AND date_to
            AND COALESCE(closed_at, created_at) >= $3::timestamptz
          `,
          [amt, doc.warehouse_id, docEffectiveAt, isCash]
        );
      }
    }

    // 3. Si esta factura había redimido un apartado (layaway), reactivarlo (el eventual sobrante a favor ya fue revertido en el paso 1 o 2 vía metadata.excessToFavour / receivable_payments)
    await client.query(
      `UPDATE layaways
       SET status = 'active',
           completed_at = NULL,
           resulting_document_id = NULL
       WHERE resulting_document_id = $1::uuid AND status = 'completed'`,
      [documentId]
    );

    await client.query(
      `INSERT INTO document_status_events (document_id, status, comment, actor_id)
       VALUES ($1::uuid, 'cancelled', $2, $3::uuid)`,
      [documentId, "Comprobante anulado - Stock restituido", auth.userId]
    );

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, doc.warehouse_id);
    if (!detail) throw new Error("document_cancel_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Marca las etiquetas de una Orden de producción como impresas (una sola vez).
 * Si ya fueron impresas, lanza `labels_already_printed`.
 */
export async function markLabelsPrinted(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  _warehouseId?: string | null
): Promise<InventoryDocumentDetail> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      status: string;
      doc_type: string;
      metadata: any;
    }>(
      `SELECT warehouse_id::text, status, doc_type, metadata
       FROM inventory_documents
       WHERE id = $1::uuid
       FOR UPDATE`,
      [documentId]
    );

    const doc = docRows[0];
    if (!doc) {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }
    const meta = doc.metadata ?? {};
    const isLabelEligible =
      doc.doc_type === "entry" &&
      (meta.entryType === "production_order" ||
        meta.entryType === "purchase" ||
        Boolean(meta.productionOrderCode) ||
        Boolean(meta.purchaseOrderCode));
    if (!isLabelEligible) {
      throw Object.assign(new Error("not_a_production_order"), { code: "not_a_production_order" });
    }
    if (doc.status === "cancelled") {
      throw Object.assign(new Error("document_already_cancelled"), { code: "document_already_cancelled" });
    }

    const printedAt = new Date().toISOString();
    const nextMeta = { ...meta, labelsPrintedAt: printedAt, labelsPrintedBy: auth.userId };
    await client.query(
      `UPDATE inventory_documents SET metadata = $2::jsonb WHERE id = $1::uuid`,
      [documentId, JSON.stringify(nextMeta)]
    );

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, doc.warehouse_id);
    if (!detail) throw new Error("labels_print_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Permite al administrador generar / autorizar un conjunto de etiquetas de respaldo
 * para una Orden de Producción (especificando productos y cantidades a reimprimir).
 */
export async function createBackupLabels(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  input: CreateBackupLabelsInput,
  _warehouseId?: string | null
): Promise<InventoryDocumentDetail> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      status: string;
      doc_type: string;
      metadata: any;
    }>(
      `SELECT warehouse_id::text, status, doc_type, metadata
       FROM inventory_documents
       WHERE id = $1::uuid
       FOR UPDATE`,
      [documentId]
    );

    const doc = docRows[0];
    if (!doc) {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }
    if (doc.status === "cancelled") {
      throw Object.assign(new Error("document_already_cancelled"), { code: "document_already_cancelled" });
    }

    const meta = doc.metadata ?? {};
    const isLabelEligible =
      doc.doc_type === "entry" &&
      (meta.entryType === "production_order" ||
        meta.entryType === "purchase" ||
        Boolean(meta.productionOrderCode) ||
        Boolean(meta.purchaseOrderCode));
    if (!isLabelEligible) {
      throw Object.assign(new Error("not_a_production_order"), { code: "not_a_production_order" });
    }

    if (!input || !Array.isArray(input.items) || input.items.length === 0) {
      throw Object.assign(new Error("invalid_backup_items"), { code: "invalid_backup_items" });
    }

    const { rows: lineRows } = await client.query<{
      product_id: string;
      name: string;
      reference_code: string;
      barcode: string | null;
      quantity: string;
    }>(
      `SELECT l.product_id::text, p.name, p.reference_code, p.barcode, l.quantity::text
       FROM inventory_document_lines l
       JOIN products p ON p.id = l.product_id
       WHERE l.document_id = $1::uuid`,
      [documentId]
    );

    const linesMap = new Map<string, { name: string; reference_code: string; barcode: string | null; maxQty: number }>();
    for (const lr of lineRows) {
      linesMap.set(lr.product_id, {
        name: lr.name,
        reference_code: lr.reference_code,
        barcode: lr.barcode,
        maxQty: Math.max(1, Math.floor(Math.abs(Number(lr.quantity)))),
      });
    }

    const backupItems: BackupLabelItem[] = [];
    let totalQty = 0;

    for (const item of input.items) {
      const q = Math.floor(Number(item.quantity) || 0);
      if (q <= 0) continue;
      const line = linesMap.get(item.productId);
      if (!line) continue;
      backupItems.push({
        productId: item.productId,
        productName: line.name,
        referenceCode: line.reference_code,
        barcode: line.barcode ?? null,
        quantity: q,
      });
      totalQty += q;
    }

    if (backupItems.length === 0 || totalQty <= 0) {
      throw Object.assign(new Error("empty_backup_quantities"), { code: "empty_backup_quantities" });
    }

    let requestedByName: string | null = null;
    const { rows: userRows } = await client.query<{ full_name: string }>(
      `SELECT full_name FROM users WHERE id = $1::uuid`,
      [auth.userId]
    );
    if (userRows.length > 0) {
      requestedByName = userRows[0]!.full_name;
    }

    const backupData: BackupLabelsData = {
      status: "pending",
      totalQuantity: totalQty,
      items: backupItems,
      requestedAt: new Date().toISOString(),
      requestedBy: auth.userId,
      requestedByName,
      printedAt: null,
      printedBy: null,
      printedByName: null,
    };

    const nextMeta = { ...meta, backupLabels: backupData };
    await client.query(
      `UPDATE inventory_documents SET metadata = $2::jsonb WHERE id = $1::uuid`,
      [documentId, JSON.stringify(nextMeta)]
    );

    await client.query(
      `INSERT INTO document_status_events (document_id, status, comment, actor_id)
       VALUES ($1::uuid, 'edited', $2, $3::uuid)`,
      [
        documentId,
        `Respaldo de etiquetas generado: ${totalQty} unidades autorizadas para impresión`,
        auth.userId,
      ]
    );

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, doc.warehouse_id);
    if (!detail) throw new Error("backup_labels_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Marca las etiquetas de respaldo como impresas por la sede (una sola vez).
 */
export async function markBackupLabelsPrinted(
  pool: pg.Pool,
  auth: AuthContext,
  documentId: string,
  _warehouseId?: string | null
): Promise<InventoryDocumentDetail> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: docRows } = await client.query<{
      warehouse_id: string;
      status: string;
      doc_type: string;
      metadata: any;
    }>(
      `SELECT warehouse_id::text, status, doc_type, metadata
       FROM inventory_documents
       WHERE id = $1::uuid
       FOR UPDATE`,
      [documentId]
    );

    const doc = docRows[0];
    if (!doc) {
      throw Object.assign(new Error("document_not_found"), { code: "document_not_found" });
    }
    if (doc.status === "cancelled") {
      throw Object.assign(new Error("document_already_cancelled"), { code: "document_already_cancelled" });
    }

    const meta = doc.metadata ?? {};
    const backup: BackupLabelsData | undefined = meta.backupLabels;
    if (!backup || !backup.items || backup.items.length === 0) {
      throw Object.assign(new Error("no_pending_backup_labels"), { code: "no_pending_backup_labels" });
    }
    if (backup.status === "printed") {
      throw Object.assign(new Error("backup_labels_already_printed"), { code: "backup_labels_already_printed" });
    }

    let printedByName: string | null = null;
    const { rows: userRows } = await client.query<{ full_name: string }>(
      `SELECT full_name FROM users WHERE id = $1::uuid`,
      [auth.userId]
    );
    if (userRows.length > 0) {
      printedByName = userRows[0]!.full_name;
    }

    const updatedBackup: BackupLabelsData = {
      ...backup,
      status: "printed",
      printedAt: new Date().toISOString(),
      printedBy: auth.userId,
      printedByName,
    };

    const nextMeta = { ...meta, backupLabels: updatedBackup };
    await client.query(
      `UPDATE inventory_documents SET metadata = $2::jsonb WHERE id = $1::uuid`,
      [documentId, JSON.stringify(nextMeta)]
    );

    await client.query(
      `INSERT INTO document_status_events (document_id, status, comment, actor_id)
       VALUES ($1::uuid, 'edited', $2, $3::uuid)`,
      [
        documentId,
        `Respaldo de etiquetas impreso: ${backup.totalQuantity} unidades`,
        auth.userId,
      ]
    );

    await client.query("COMMIT");

    const detail = await getDocument(pool, auth, documentId, doc.warehouse_id);
    if (!detail) throw new Error("mark_backup_labels_failed");
    return detail;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export { getMovementEditSettings, updateMovementEditSettings } from "./movement-edit-settings.js";
export type { MovementEditSettings } from "./movement-edit-settings.js";
export type { DocumentStatusEventView } from "./document-events.js";
