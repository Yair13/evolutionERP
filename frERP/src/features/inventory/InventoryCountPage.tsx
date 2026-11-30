import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Factory,
  History,
  Minus,
  Package,
  Printer,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  Store,
  X,
} from "lucide-react";
import {
  cancelInventoryCount,
  confirmInventoryCount,
  fetchInventoryCount,
  fetchInventoryCounts,
  fetchOpenInventoryCount,
  openInventoryCount,
  resetInventoryCountCounted,
  syncInventoryCountStock,
  updateInventoryCountLine,
} from "../../api/inventory.js";
const BarcodeScannerModal = lazy(() =>
  import("../../components/inventory/BarcodeScannerModal.js").then((m) => ({
    default: m.BarcodeScannerModal,
  }))
);
import { PrintInventoryCountModal } from "../../components/inventory/PrintInventoryCountModal.js";
import { RealInventoryModal } from "../../components/inventory/RealInventoryModal.js";
import { InventoryPageHeader } from "../../components/inventory/InventoryPageHeader.js";
import { InvScopeBar } from "../../components/inventory/InvScopeBar.js";
import { useAuth } from "../../context/AuthContext.js";
import { useWarehouse } from "../../context/WarehouseContext.js";
import { useResolveScan } from "../../hooks/useResolveScan.js";
import { formatBogotaDateTime } from "../../lib/dateUtils.js";
import { resolveLightMediaUrl } from "../../lib/mediaUrl.js";
import { clearScanCache } from "../../lib/scanCache.js";
import type { ScanMatchable } from "../../lib/scanMatch.js";
import type {
  CountKind,
  InventoryCountDetail,
  InventoryCountLine,
  InventoryCountSummary,
} from "./inventory.types.js";

const MIN_SCAN_LENGTH = 2;

type LineFilter = "all" | "pending" | "short" | "over" | "matched" | "synced";

function lineStatus(line: InventoryCountLine): "pending" | "short" | "over" | "matched" | "idle" {
  if (line.countedQuantity === 0 && line.expectedQuantity > 0) return "pending";
  if (line.countedQuantity === 0 && line.expectedQuantity === 0) return "idle";
  if (line.countedQuantity < line.expectedQuantity) return "short";
  if (line.countedQuantity > line.expectedQuantity) return "over";
  return "matched";
}

function progressPct(counted: number, expected: number): number {
  if (expected <= 0) return counted > 0 ? 100 : 0;
  return Math.min(100, Math.round((counted / expected) * 100));
}

function countErrorMessage(code: string): string {
  switch (code) {
    case "count_already_open":
      return "Ya hay un conteo/cierre abierto en esta sede.";
    case "no_active_products":
      return "No hay productos activos en el catálogo para inventariar.";
    case "count_not_open":
      return "El conteo ya no está abierto.";
    case "count_not_found":
      return "Conteo no encontrado.";
    case "product_not_found":
      return "Producto no encontrado.";
    case "warehouse_id_required":
      return "Selecciona una sede para continuar.";
    case "initial_count_requires_admin":
      return "El inventario inicial solo lo puede realizar la Sede Administrativa.";
    default:
      return code || "Error";
  }
}

type InventoryCountPageProps = {
  /**
   * "initial" = Inventario inicial por sedes (exclusivo de Sede Administrativa).
   * "audit"   = Cierre / descuadre operativo de la sede activa.
   */
  mode?: CountKind;
};

type LineQtyInputProps = {
  value: number;
  disabled?: boolean;
  onChange: (qty: number) => void;
  productName: string;
};

function LineQtyInput({ value, disabled, onChange, productName }: LineQtyInputProps) {
  const [localVal, setLocalVal] = useState(String(value));
  const committedRef = useRef(value);

  useEffect(() => {
    setLocalVal(String(value));
    committedRef.current = value;
  }, [value]);

  const commit = useCallback(
    (rawVal: string) => {
      const num = Math.max(0, Math.round(Number(rawVal) || 0));
      if (num !== committedRef.current) {
        committedRef.current = num;
        onChange(num);
      }
      setLocalVal(String(num));
    },
    [onChange]
  );

  return (
    <input
      type="number"
      inputMode="numeric"
      min={0}
      value={localVal}
      disabled={disabled}
      onChange={(e) => setLocalVal(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit(e.currentTarget.value);
          e.currentTarget.blur();
        }
      }}
      aria-label={`Cantidad contada de ${productName}`}
      className="inv-count-line__qty-input"
    />
  );
}

export function InventoryCountPage({ mode }: InventoryCountPageProps) {
  const { token, user } = useAuth();
  const isSuperAdmin = user?.roles.includes("super_admin") ?? false;
  const { warehouseId, setWarehouseId, isAllWarehouses, canViewAllWarehouses, warehouses } =
    useWarehouse();

  const effectiveMode: CountKind = mode ?? (isAllWarehouses ? "initial" : "audit");
  const isInitialMode = effectiveMode === "initial";

  /** En Sede Administrativa (inventario inicial), la sede se elige localmente por sede. */
  const [targetWarehouseId, setTargetWarehouseId] = useState<string | null>(null);

  const [count, setCount] = useState<InventoryCountDetail | null>(null);
  const isInitial = isInitialMode || count?.countKind === "initial";
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [flashProductId, setFlashProductId] = useState<string | null>(null);
  const [filter, setFilter] = useState<LineFilter>("all");
  const [query, setQuery] = useState("");
  const [pistolCode, setPistolCode] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [printCountModalData, setPrintCountModalData] = useState<InventoryCountDetail | null>(null);
  const [historyCounts, setHistoryCounts] = useState<InventoryCountSummary[]>([]);
  const [loadingHistoryCounts, setLoadingHistoryCounts] = useState(false);
  const [loadingReprintId, setLoadingReprintId] = useState<string | null>(null);
  const [realInventoryModalOpen, setRealInventoryModalOpen] = useState(false);

  const pistolInputRef = useRef<HTMLInputElement>(null);
  const pistolDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pistolBusyRef = useRef(false);
  const pistolValueRef = useRef("");

  useEffect(() => {
    if (canViewAllWarehouses) return;
    const assigned = user?.warehouseIds;
    if (!assigned || assigned.length !== 1) return;
    const only = assigned[0];
    if (only && only !== warehouseId && warehouses.some((w) => w.id === only)) {
      setWarehouseId(only);
    }
  }, [user?.warehouseIds, warehouseId, warehouses, setWarehouseId, canViewAllWarehouses]);

  // Si en modo inicial solo existe una sede activa, preseleccionarla
  useEffect(() => {
    if (!isInitialMode) return;
    if (targetWarehouseId && warehouses.some((w) => w.id === targetWarehouseId)) return;
    if (warehouses.length === 1) {
      setTargetWarehouseId(warehouses[0]!.id);
    }
  }, [isInitialMode, targetWarehouseId, warehouses]);

  const activeWarehouseId = isInitialMode ? targetWarehouseId : warehouseId;
  const selectedWarehouse = useMemo(
    () => warehouses.find((w) => w.id === activeWarehouseId) ?? null,
    [warehouses, activeWarehouseId]
  );
  const needsWarehouse = isInitialMode ? !activeWarehouseId : isAllWarehouses || !activeWarehouseId;

  const loadOpen = useCallback(async () => {
    if (!token || !activeWarehouseId || (!isInitialMode && isAllWarehouses)) {
      setCount(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { item } = await fetchOpenInventoryCount(token, activeWarehouseId);
      setCount(item);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "count_not_open") {
        setCount(null);
      } else {
        setError(countErrorMessage(msg));
        setCount(null);
      }
    } finally {
      setLoading(false);
    }
  }, [token, activeWarehouseId, isInitialMode, isAllWarehouses]);

  const loadHistoryCounts = useCallback(async () => {
    if (!token || !activeWarehouseId || (!isInitialMode && isAllWarehouses)) {
      setHistoryCounts([]);
      return;
    }
    setLoadingHistoryCounts(true);
    try {
      const res = await fetchInventoryCounts(token, activeWarehouseId, {
        status: "completed",
        limit: 30,
      });
      setHistoryCounts(res.items || []);
    } catch {
      setHistoryCounts([]);
    } finally {
      setLoadingHistoryCounts(false);
    }
  }, [token, activeWarehouseId, isInitialMode, isAllWarehouses]);

  const handleReprintCount = useCallback(
    async (countSummary: InventoryCountSummary) => {
      const whId = countSummary.warehouseId || activeWarehouseId;
      if (!token || !whId) return;
      setLoadingReprintId(countSummary.id);
      setError(null);
      try {
        const { item } = await fetchInventoryCount(token, whId, countSummary.id);
        setPrintCountModalData(item);
      } catch (err) {
        setError(countErrorMessage(err instanceof Error ? err.message : "Error al cargar acta"));
      } finally {
        setLoadingReprintId(null);
      }
    },
    [token, activeWarehouseId]
  );

  useEffect(() => {
    void loadOpen();
    void loadHistoryCounts();
  }, [loadOpen, loadHistoryCounts]);

  const getLocalScanItems = useCallback((): ScanMatchable[] => {
    if (!count) return [];
    return count.lines.map((l) => ({
      id: l.productId,
      name: l.productName,
      barcode: l.barcode,
      referenceCode: l.referenceCode,
      imageUrl: l.imageUrl,
      quantityOnHand: l.expectedQuantity,
    }));
  }, [count]);

  const resolveScan = useResolveScan(token, activeWarehouseId, {
    getLocalItems: getLocalScanItems,
  });

  const applyServerCount = useCallback((item: InventoryCountDetail) => {
    setCount(item);
  }, []);

  const bumpLine = useCallback(
    async (productId: string, delta: number) => {
      if (!token || !activeWarehouseId || !count || count.status !== "open") return;
      setError(null);
      // Optimistic local update for immediate UI feedback
      setCount((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          lines: prev.lines.map((l) => {
            if (l.productId !== productId) return l;
            const countedQuantity = Math.max(0, l.countedQuantity + delta);
            return {
              ...l,
              countedQuantity,
              difference: countedQuantity - l.expectedQuantity,
            };
          }),
          countedTotal: Math.max(0, prev.countedTotal + delta),
        };
      });
      setFlashProductId(productId);
      window.setTimeout(() => setFlashProductId(null), 700);
      try {
        const { item } = await updateInventoryCountLine(token, activeWarehouseId, count.id, {
          productId,
          delta,
        });
        applyServerCount(item);
      } catch (err) {
        setError(countErrorMessage(err instanceof Error ? err.message : "Error"));
        void loadOpen();
      }
    },
    [token, activeWarehouseId, count, applyServerCount, loadOpen]
  );

  const setLineQty = useCallback(
    async (productId: string, countedQuantity: number) => {
      if (!token || !activeWarehouseId || !count || count.status !== "open") return;
      const qty = Math.max(0, Math.round(countedQuantity));
      setCount((prev) => {
        if (!prev) return prev;
        let deltaTotal = 0;
        const lines = prev.lines.map((l) => {
          if (l.productId !== productId) return l;
          deltaTotal = qty - l.countedQuantity;
          return { ...l, countedQuantity: qty, difference: qty - l.expectedQuantity };
        });
        return { ...prev, lines, countedTotal: prev.countedTotal + deltaTotal };
      });
      try {
        const { item } = await updateInventoryCountLine(token, activeWarehouseId, count.id, {
          productId,
          countedQuantity: qty,
        });
        applyServerCount(item);
      } catch (err) {
        setError(countErrorMessage(err instanceof Error ? err.message : "Error"));
        void loadOpen();
      }
    },
    [token, activeWarehouseId, count, applyServerCount, loadOpen]
  );

  const processScan = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (code.length < MIN_SCAN_LENGTH || pistolBusyRef.current) return;
      if (!count || count.status !== "open") return;
      pistolBusyRef.current = true;
      setError(null);
      try {
        const item = await resolveScan(code);
        await bumpLine(item.id, 1);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Código no reconocido");
      } finally {
        pistolBusyRef.current = false;
        setPistolCode("");
        pistolValueRef.current = "";
        if (document.activeElement === pistolInputRef.current) {
          pistolInputRef.current?.focus({ preventScroll: true });
        }
      }
    },
    [count, resolveScan, bumpLine]
  );

  const onPistolChange = (value: string) => {
    pistolValueRef.current = value;
    setPistolCode(value);
    if (pistolDebounceRef.current) clearTimeout(pistolDebounceRef.current);
    pistolDebounceRef.current = setTimeout(() => {
      const v = pistolValueRef.current.trim();
      if (v.length >= MIN_SCAN_LENGTH) void processScan(v);
    }, 90);
  };

  const onPistolKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (pistolDebounceRef.current) clearTimeout(pistolDebounceRef.current);
    const fromDom = e.currentTarget.value.trim() || pistolValueRef.current.trim();
    void processScan(fromDom);
  };

  const startCount = async (kind: CountKind) => {
    if (!token || !activeWarehouseId) return;
    setOpening(true);
    setError(null);
    setSuccess(null);
    try {
      const { item } = await openInventoryCount(token, activeWarehouseId, { countKind: kind });
      setCount(item);
      setSuccess(
        kind === "initial"
          ? `Inventario inicial abierto para ${selectedWarehouse?.name ?? "la sede"}. Pistolea o ingresa cantidades.`
          : "Cierre abierto. Compara sistema vs físico."
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error";
      if (msg === "count_already_open") {
        void loadOpen();
      }
      setError(countErrorMessage(msg));
    } finally {
      setOpening(false);
    }
  };

  const handleSyncStock = async () => {
    if (!token || !activeWarehouseId || !count || count.status !== "open") return;
    setSyncing(true);
    setError(null);
    setSuccess(null);
    try {
      const { item } = await syncInventoryCountStock(token, activeWarehouseId, count.id);
      applyServerCount(item);
      const affectedNow = item.lastSyncAffectedCount ?? 0;
      const countedAdjustedNow = item.lastSyncCountedAdjustedCount ?? 0;
      if (affectedNow > 0) {
        const countedMsg =
          countedAdjustedNow > 0
            ? ` En ${countedAdjustedNow} referencia(s) ya contada(s) se descontó/ajustó también la cantidad contada automáticamente.`
            : " Ninguna de las referencias afectadas tenía conteo previo.";
        setSuccess(
          `Stock actualizado: ${affectedNow} referencia(s) afectada(s) por movimientos recientes.${countedMsg}`
        );
      } else {
        setSuccess(
          "El stock del sistema ya está al día. No hubo ventas, salidas ni entradas nuevas desde la última actualización."
        );
      }
    } catch (err) {
      setError(countErrorMessage(err instanceof Error ? err.message : "Error al actualizar stock"));
    } finally {
      setSyncing(false);
    }
  };

  const handleResetCounted = async () => {
    if (!token || !activeWarehouseId || !count) return;
    if (!window.confirm("¿Reiniciar todas las cantidades contadas a cero? El stock del sistema no cambia.")) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { item } = await resetInventoryCountCounted(token, activeWarehouseId, count.id);
      applyServerCount(item);
      setSuccess(
        count.countKind === "initial"
          ? "Inventario inicial reiniciado. Puedes ingresar cantidades manualmente o con pistola."
          : "Cierre reiniciado. Puedes volver a pistolear."
      );
    } catch (err) {
      setError(countErrorMessage(err instanceof Error ? err.message : "Error"));
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = async () => {
    if (!token || !activeWarehouseId || !count) return;
    const label = count.countKind === "initial" ? "este inventario inicial" : "este cierre";
    if (!window.confirm(`¿Cancelar ${label}? No se aplicará ningún ajuste de stock.`)) return;
    setSaving(true);
    setError(null);
    try {
      await cancelInventoryCount(token, activeWarehouseId, count.id);
      setCount(null);
      setSuccess(count.countKind === "initial" ? "Inventario inicial cancelado." : "Cierre cancelado.");
    } catch (err) {
      setError(countErrorMessage(err instanceof Error ? err.message : "Error"));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirm = async () => {
    if (!token || !activeWarehouseId || !count) return;
    setSaving(true);
    setError(null);
    try {
      const { item } = await confirmInventoryCount(token, activeWarehouseId, count.id, notes || undefined);
      clearScanCache(activeWarehouseId);
      const diffs = item.lines.filter((l) => l.difference !== 0).length;
      setCount(null);
      setConfirmOpen(false);
      setNotes("");
      setPrintCountModalData(item);
      void loadHistoryCounts();
      setSuccess(
        diffs > 0
          ? item.countKind === "initial"
            ? `Inventario inicial aplicado en ${selectedWarehouse?.name ?? "la sede"}: ${diffs} referencia(s) actualizada(s).`
            : `Ajuste aplicado: ${diffs} referencia(s) con descuadre corregida(s).`
          : "Confirmado sin diferencias. Stock sin cambios."
      );
    } catch (err) {
      setError(countErrorMessage(err instanceof Error ? err.message : "Error"));
    } finally {
      setSaving(false);
    }
  };

  const filteredLines = useMemo(() => {
    if (!count) return [];
    const q = query.trim().toLowerCase();
    return count.lines.filter((l) => {
      const st = lineStatus(l);
      if (filter === "pending" && st !== "pending") return false;
      if (filter === "short" && st !== "short") return false;
      if (filter === "over" && st !== "over") return false;
      if (filter === "matched" && st !== "matched") return false;
      if (filter === "synced" && !l.syncChange) return false;
      if (!q) return true;
      return (
        l.productName.toLowerCase().includes(q) ||
        l.referenceCode.toLowerCase().includes(q) ||
        (l.barcode ?? "").toLowerCase().includes(q)
      );
    });
  }, [count, filter, query]);

  const liveStats = useMemo(() => {
    if (!count) {
      return {
        matched: 0,
        short: 0,
        over: 0,
        pending: 0,
        synced: 0,
        latestSynced: 0,
        countedTotal: 0,
        expectedTotal: 0,
        mismatch: 0,
      };
    }
    let matched = 0;
    let short = 0;
    let over = 0;
    let pending = 0;
    let synced = 0;
    let latestSynced = 0;
    let countedTotal = 0;
    let expectedTotal = 0;
    let mismatch = 0;
    for (const l of count.lines) {
      countedTotal += l.countedQuantity;
      expectedTotal += l.expectedQuantity;
      const st = lineStatus(l);
      if (st === "matched") matched += 1;
      else if (st === "short") short += 1;
      else if (st === "over") over += 1;
      else if (st === "pending") pending += 1;
      if (l.syncChange) {
        synced += 1;
        if (l.syncChange.isLatestSync) latestSynced += 1;
      }
      if (l.difference !== 0 && !(l.countedQuantity === 0 && l.expectedQuantity === 0)) {
        mismatch += 1;
      }
    }
    return {
      matched,
      short,
      over,
      pending,
      synced,
      latestSynced,
      countedTotal,
      expectedTotal,
      mismatch,
    };
  }, [count]);

  const overallPct =
    liveStats.expectedTotal > 0
      ? Math.min(100, Math.round((liveStats.countedTotal / liveStats.expectedTotal) * 100))
      : liveStats.countedTotal > 0
        ? 100
        : 0;

  return (
    <div className="inv-page inv-count">
      <InventoryPageHeader
        title={
          <>
            <ClipboardCheck size={28} strokeWidth={2} aria-hidden />
            {isInitialMode ? "Inventario inicial por sede" : "Cierre de inventario"}
          </>
        }
        description={
          isInitialMode
            ? "Exclusivo de Sede Administrativa. Elige la sede a inventariar y registra el conteo inicial sin salir de la administración general."
            : "Compara el stock del sistema con lo físico en esta sede. Cada referencia muestra su barra de progreso y el descuadre."
        }
        backTo={isInitialMode ? "/app" : "/app/inventario"}
        scope={
          isInitialMode ? (
            <InvScopeBar
              focus="stock"
              warehouseId={targetWarehouseId}
              onWarehouseChange={(id) => {
                setError(null);
                setSuccess(null);
                setTargetWarehouseId(id);
              }}
              requireSingleWarehouse
            />
          ) : (
            <InvScopeBar focus="stock" requireSingleWarehouse lockWarehouse />
          )
        }
        actions={
          <button
            type="button"
            className="inv-btn inv-btn--ghost"
            onClick={() => setRealInventoryModalOpen(true)}
            title="Consultar el inventario real actual de la sede y permitir imprimirlo"
          >
            <Printer size={18} strokeWidth={2} aria-hidden />
            <span>Consultar / Imprimir Inventario Real</span>
          </button>
        }
        alerts={
          <>
            {error ? (
              <p className="inv-error" role="alert">
                {error}
              </p>
            ) : null}
            {success ? (
              <p className="inv-success" role="status">
                {success}
              </p>
            ) : null}
          </>
        }
      />

      {needsWarehouse ? (
        isInitialMode ? (
          <div className="inv-count-start">
            {warehouses.length === 0 ? (
              <p className="inv-page__desc">
                No hay sedes operativas activas aún. Crea primero una sede en Sistema → Sedes.
              </p>
            ) : (
              warehouses.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className="inv-count-start__card"
                  onClick={() => {
                    setError(null);
                    setSuccess(null);
                    setTargetWarehouseId(w.id);
                  }}
                >
                  <strong style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    {w.is_factory ? (
                      <Factory size={18} strokeWidth={2} aria-hidden />
                    ) : (
                      <Store size={18} strokeWidth={2} aria-hidden />
                    )}
                    {w.name}
                  </strong>
                  <span>
                    Código <code>{w.code}</code> ·{" "}
                    {w.is_factory ? "Fábrica" : "Punto de venta"} — Seleccionar esta sede para abrir o continuar su inventario inicial.
                  </span>
                </button>
              ))
            )}
          </div>
        ) : (
          <p className="inv-page__desc">Selecciona una sede operativa para abrir o continuar un cierre.</p>
        )
      ) : loading ? (
        <p className="inv-page__desc">Cargando…</p>
      ) : !count ? (
        <div className="inv-count-start">
          {isInitialMode ? (
            <button
              type="button"
              className="inv-count-start__card"
              disabled={opening}
              onClick={() => void startCount("initial")}
            >
              <strong>
                Abrir inventario inicial en {selectedWarehouse?.name ?? "la sede seleccionada"}
              </strong>
              <span>
                Ideal al arrancar o inicializar {selectedWarehouse?.name ?? "la sede"}. Congela el stock actual (normalmente en cero) y registras lo físico con pistola o manualmente. Al confirmar se ajusta el inventario de esa sede.
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="inv-count-start__card"
              disabled={opening}
              onClick={() => void startCount("audit")}
            >
              <strong>Cierre / descuadre</strong>
              <span>
                Compara lo que el sistema tiene vs lo que pistoleas en esta sede. Ves faltantes y sobrantes por referencia y aplicas el ajuste al cerrar.
              </span>
            </button>
          )}
        </div>
      ) : !isInitialMode && count.countKind === "initial" ? (
        <div className="inv-count-start">
          <div className="inv-count-start__card">
            <strong>Inventario inicial en curso ({count.invoiceNumber ?? "abierto"})</strong>
            <span>
              Esta sede tiene un inventario inicial abierto desde la Sede Administrativa. El inventario inicial solo puede gestionarse y confirmarse desde la Sede Administrativa.
            </span>
          </div>
        </div>
      ) : (
        <>
          <section className="inv-count-summary" aria-label="Resumen del cierre">
            <div className="inv-count-summary__top">
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <p className="inv-count-summary__kind">
                  {count.countKind === "initial" ? "Inventario inicial" : "Cierre / descuadre"}
                  {selectedWarehouse ? ` · ${selectedWarehouse.name}` : ""}
                  {count.invoiceNumber ? ` · ${count.invoiceNumber}` : ""}
                </p>
                <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                  <p className="inv-count-summary__totals" style={{ margin: 0 }}>
                    Contado <strong>{liveStats.countedTotal}</strong> / Sistema{" "}
                    <strong>{liveStats.expectedTotal}</strong>
                  </p>
                  <button
                    type="button"
                    className="inv-btn inv-btn--ghost inv-btn--sm"
                    disabled={syncing || saving}
                    onClick={() => void handleSyncStock()}
                    title="Actualizar stock del sistema con las ventas, salidas y entradas ocurridas durante el conteo"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "4px 10px",
                      fontSize: "0.8rem",
                      fontWeight: 600,
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      background: "#ffffff",
                      color: "#0f766e",
                      cursor: syncing || saving ? "not-allowed" : "pointer",
                    }}
                  >
                    <RefreshCw size={13} className={syncing ? "spin" : ""} aria-hidden />
                    <span>{syncing ? "Actualizando stock…" : "Actualizar stock del sistema"}</span>
                  </button>
                </div>
              </div>
              <div className="inv-count-summary__chips" role="list">
                <span className="inv-count-chip inv-count-chip--ok" role="listitem">
                  Cuadran {liveStats.matched}
                </span>
                <span className="inv-count-chip inv-count-chip--short" role="listitem">
                  Faltan {liveStats.short}
                </span>
                <span className="inv-count-chip inv-count-chip--over" role="listitem">
                  Sobran {liveStats.over}
                </span>
                <span className="inv-count-chip inv-count-chip--pending" role="listitem">
                  Pendientes {liveStats.pending}
                </span>
                {liveStats.synced > 0 ? (
                  <button
                    type="button"
                    role="listitem"
                    onClick={() => setFilter((prev) => (prev === "synced" ? "all" : "synced"))}
                    className={`inv-count-chip inv-count-chip--synced${filter === "synced" ? " is-active" : ""}`}
                    title="Haz clic para filtrar los productos afectados al actualizar el stock"
                  >
                    <RefreshCw size={11} style={{ marginRight: 4 }} aria-hidden />
                    Afectados al actualizar {liveStats.synced}
                  </button>
                ) : null}
              </div>
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={overallPct}
              aria-label="Progreso global del cierre"
              className="inv-count-summary__bar"
            >
              <div
                className={`inv-count-summary__bar-fill${liveStats.mismatch === 0 && liveStats.countedTotal > 0 ? " is-complete" : ""}`}
                style={{ width: `${overallPct}%` }}
              />
            </div>
          </section>

          <div className="inv-count-toolbar">
            <label className="inv-count-pistol">
              <ScanLine size={18} strokeWidth={2} aria-hidden />
              <input
                ref={pistolInputRef}
                type="text"
                inputMode="none"
                autoComplete="off"
                spellCheck={false}
                value={pistolCode}
                onChange={(e) => onPistolChange(e.target.value)}
                onKeyDown={onPistolKeyDown}
                placeholder={isInitial ? "Pistola / código (opcional)…" : "Pistola / código…"}
                aria-label="Escanear con pistola"
              />
            </label>
            <button
              type="button"
              className="inv-btn inv-btn--ghost inv-count-camera-btn"
              onClick={() => setCameraOpen(true)}
              title="Escanear código con la cámara del celular"
            >
              <Camera size={16} strokeWidth={2} aria-hidden />
              <span>Cámara</span>
            </button>
            <label className="inv-count-search">
              <Search size={16} strokeWidth={2} aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar referencia o nombre…"
                aria-label="Filtrar referencias"
              />
            </label>
          </div>

          <div className="inv-count-filters" role="tablist" aria-label="Filtrar líneas">
            {(
              [
                ["all", "Todas"],
                ["pending", "Pendientes"],
                ["short", "Faltantes"],
                ["over", "Sobrantes"],
                ["matched", "Cuadran"],
                [
                  "synced",
                  liveStats.synced > 0
                    ? `Afectados al actualizar (${liveStats.synced})`
                    : "Afectados al actualizar",
                ],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`inv-count-filters__btn${key === "synced" && liveStats.synced > 0 ? " inv-count-filters__btn--synced" : ""}${filter === key ? " is-active" : ""}`}
                onClick={() => setFilter(key)}
              >
                {key === "synced" ? (
                  <RefreshCw size={12} style={{ marginRight: 5, verticalAlign: "-1px" }} aria-hidden />
                ) : null}
                {label}
              </button>
            ))}
          </div>

          <ul className="inv-count-list">
            {filteredLines.map((line) => {
              const st = lineStatus(line);
              const pct = progressPct(line.countedQuantity, line.expectedQuantity);
              const img = resolveLightMediaUrl(line.imageUrl, "xs");
              const flash = flashProductId === line.productId;
              const pistolOnly = !isInitial && !isSuperAdmin && Boolean(line.barcode);
              const sc = line.syncChange ?? null;
              return (
                <li
                  key={line.productId}
                  data-product-id={line.productId}
                  className={`inv-count-line inv-count-line--${st}${flash ? " is-flash" : ""}${pistolOnly ? " is-pistol-only" : ""}${sc ? " is-synced" : ""}${sc?.isLatestSync ? " is-latest-sync" : ""}`}
                >
                  {img ? (
                    <img
                      src={img}
                      alt=""
                      width={44}
                      height={44}
                      loading="lazy"
                      decoding="async"
                      className="inv-count-line__thumb"
                    />
                  ) : (
                    <span className="inv-count-line__thumb inv-count-line__thumb--ph">
                      <Package size={20} strokeWidth={1.5} aria-hidden />
                    </span>
                  )}
                  <div className="inv-count-line__info">
                    <div className="inv-count-line__title-row">
                      <strong>{line.productName}</strong>
                      {sc ? (
                        <span
                          className={`inv-count-line__sync-pill${sc.isLatestSync ? " is-latest" : ""}`}
                          title="Este registro fue actualizado al sincronizar el stock del sistema"
                        >
                          <RefreshCw size={11} aria-hidden />
                          {sc.isLatestSync ? "Actualizado ahora" : "Actualizado en conteo"}
                        </span>
                      ) : null}
                    </div>
                    <span>{line.referenceCode}</span>
                    {pistolOnly ? (
                      <span className="inv-count-line__manual inv-count-line__manual--pistol">
                        Solo pistola
                      </span>
                    ) : isInitial || isSuperAdmin ? (
                      <span className="inv-count-line__manual inv-count-line__manual--pistol">
                        {line.barcode ? "Manual o pistola" : "Sin código · ingreso manual"}
                      </span>
                    ) : (
                      <span className="inv-count-line__manual">Sin código · ingreso manual</span>
                    )}
                    {sc ? (
                      <div className="inv-count-line__sync-detail">
                        {sc.isNewProduct ? (
                          <span>
                            Producto nuevo agregado al actualizar · Sistema:{" "}
                            <strong>{sc.newExpected}</strong>
                          </span>
                        ) : (
                          <>
                            <span>
                              Sistema: <strong>{sc.previousExpected}</strong> →{" "}
                              <strong>{sc.newExpected}</strong> (
                              {sc.deltaExpected > 0 ? `+${sc.deltaExpected}` : sc.deltaExpected})
                            </span>
                            {sc.deltaCounted !== 0 ? (
                              <span className="inv-count-line__sync-counted">
                                · Contado ajustado: <strong>{sc.previousCounted}</strong> →{" "}
                                <strong>{sc.newCounted}</strong> (
                                {sc.deltaCounted > 0 ? `+${sc.deltaCounted}` : sc.deltaCounted})
                              </span>
                            ) : (
                              <span className="inv-count-line__sync-uncounted">
                                · Contado sin cambio ({sc.newCounted})
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    ) : null}
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={Math.max(line.expectedQuantity, line.countedQuantity, 1)}
                      aria-valuenow={line.countedQuantity}
                      aria-label={`Progreso de ${line.referenceCode}`}
                      className="inv-count-line__bar"
                    >
                      <div
                        className={`inv-count-line__bar-fill inv-count-line__bar-fill--${st}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="inv-count-line__meta">
                      <span>
                        Contado <strong>{line.countedQuantity}</strong>
                      </span>
                      <span>
                        Sistema <strong>{line.expectedQuantity}</strong>
                      </span>
                      <span
                        className={`inv-count-line__delta inv-count-line__delta--${
                          line.difference === 0 ? "ok" : line.difference > 0 ? "over" : "short"
                        }`}
                      >
                        Δ {line.difference > 0 ? "+" : ""}
                        {line.difference}
                      </span>
                    </div>
                  </div>
                  {pistolOnly ? (
                    <div className="inv-count-line__controls inv-count-line__controls--locked">
                      <span
                        className={`inv-count-line__qty-locked${st === "matched" ? " is-complete" : ""}`}
                        title="Cantidad solo por pistola"
                      >
                        {line.countedQuantity}
                      </span>
                    </div>
                  ) : (
                    <div className="inv-count-line__controls">
                      <button
                        type="button"
                        className="inv-btn inv-btn--ghost inv-count-line__btn"
                        aria-label={`Quitar una unidad de ${line.productName}`}
                        disabled={line.countedQuantity === 0 || saving}
                        onClick={() => void bumpLine(line.productId, -1)}
                      >
                        <Minus size={16} strokeWidth={2.5} aria-hidden />
                      </button>
                      <LineQtyInput
                        value={line.countedQuantity}
                        disabled={saving}
                        onChange={(qty) => void setLineQty(line.productId, qty)}
                        productName={line.productName}
                      />
                      <button
                        type="button"
                        className="inv-btn inv-btn--ghost inv-count-line__btn"
                        aria-label={`Sumar una unidad de ${line.productName}`}
                        disabled={saving}
                        onClick={() => void bumpLine(line.productId, 1)}
                      >
                        <Plus size={16} strokeWidth={2.5} aria-hidden />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            {filteredLines.length === 0 ? (
              <li className="inv-count-list__empty">No hay referencias con este filtro.</li>
            ) : null}
          </ul>

          <footer className="inv-count-actions">
            <button
              type="button"
              className="inv-btn inv-btn--ghost"
              disabled={syncing || saving}
              onClick={() => void handleSyncStock()}
              title="Refrescar el stock del sistema con las ventas, salidas y entradas recientes"
            >
              <RefreshCw size={16} strokeWidth={2} className={syncing ? "spin" : ""} aria-hidden />
              <span>{syncing ? "Actualizando stock…" : "Actualizar stock del sistema"}</span>
            </button>
            <button
              type="button"
              className="inv-btn inv-btn--ghost"
              disabled={syncing || saving}
              onClick={() => setPrintCountModalData(count)}
              title="Imprimir acta de cierre en Baucher o Media Carta"
            >
              <Printer size={16} strokeWidth={2} aria-hidden />
              <span>Imprimir acta</span>
            </button>
            <button
              type="button"
              className="inv-btn inv-btn--ghost"
              disabled={syncing || saving}
              onClick={() => void handleResetCounted()}
            >
              <RotateCcw size={16} strokeWidth={2} aria-hidden />
              Resetear cierre
            </button>
            <button
              type="button"
              className="inv-btn inv-btn--ghost"
              disabled={saving}
              onClick={() => void handleCancel()}
            >
              <X size={16} strokeWidth={2} aria-hidden />
              Cancelar
            </button>
            <button
              type="button"
              className="inv-btn inv-btn--primary"
              disabled={saving}
              onClick={() => setConfirmOpen(true)}
            >
              <CheckCircle2 size={16} strokeWidth={2} aria-hidden />
              Aplicar ajuste
              {liveStats.mismatch > 0 ? ` (${liveStats.mismatch})` : ""}
            </button>
          </footer>
        </>
      )}

      {!needsWarehouse && (
        <section
          aria-label="Historial de actas de cierre de inventario"
          style={{
            marginTop: "24px",
            background: "#ffffff",
            border: "1px solid #e2e8f0",
            borderRadius: "14px",
            padding: "16px 20px",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
              marginBottom: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <History size={20} color="#0f766e" />
              <h2 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800, color: "#0f172a" }}>
                Historial de Actas de Cierre de Inventario
              </h2>
            </div>
            <button
              type="button"
              className="inv-btn inv-btn--ghost inv-btn--sm"
              disabled={loadingHistoryCounts}
              onClick={() => void loadHistoryCounts()}
            >
              <RefreshCw size={14} className={loadingHistoryCounts ? "spin" : ""} aria-hidden />
              <span>Actualizar historial</span>
            </button>
          </div>

          {loadingHistoryCounts ? (
            <p style={{ margin: 0, fontSize: "0.9rem", color: "#64748b" }}>Cargando historial de actas…</p>
          ) : historyCounts.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.9rem", color: "#64748b" }}>
              Aún no hay actas de cierre de inventario confirmadas en esta sede.
            </p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table
                style={{
                  width: "100%",
                  borderCollapse: "collapse",
                  fontSize: "0.86rem",
                }}
              >
                <thead>
                  <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569" }}>
                    <th style={{ padding: "8px 10px" }}>Acta Nº</th>
                    <th style={{ padding: "8px 10px" }}>Tipo</th>
                    <th style={{ padding: "8px 10px" }}>Fecha de Cierre</th>
                    <th style={{ padding: "8px 10px" }}>Responsable</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>Sistema</th>
                    <th style={{ padding: "8px 10px", textAlign: "right" }}>Contado</th>
                    <th style={{ padding: "8px 10px", textAlign: "center" }}>Novedades</th>
                    <th style={{ padding: "8px 10px", textAlign: "center" }}>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {historyCounts.map((hc) => {
                    const net = hc.countedTotal - hc.expectedTotal;
                    const isBusy = loadingReprintId === hc.id;
                    return (
                      <tr key={hc.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                        <td style={{ padding: "9px 10px", fontWeight: 800, color: "#0f766e" }}>
                          {hc.invoiceNumber ?? hc.id.slice(0, 8)}
                        </td>
                        <td style={{ padding: "9px 10px" }}>
                          {hc.countKind === "initial" ? "Inventario inicial" : "Cierre / Descuadre"}
                        </td>
                        <td style={{ padding: "9px 10px", whiteSpace: "nowrap", color: "#334155" }}>
                          {formatBogotaDateTime(hc.completedAt ?? hc.createdAt)}
                        </td>
                        <td style={{ padding: "9px 10px", color: "#475569" }}>
                          {hc.createdByName || "Administrador"}
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "right", fontWeight: 600 }}>
                          {hc.expectedTotal} uds
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "right", fontWeight: 700, color: "#0f766e" }}>
                          {hc.countedTotal} uds
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "center" }}>
                          {hc.shortCount === 0 && hc.overCount === 0 ? (
                            <span
                              style={{
                                padding: "2px 8px",
                                borderRadius: 6,
                                background: "#dcfce7",
                                color: "#166534",
                                fontWeight: 700,
                                fontSize: "0.78rem",
                              }}
                            >
                              ✓ Exacto ({net})
                            </span>
                          ) : (
                            <span style={{ fontSize: "0.8rem", fontWeight: 700 }}>
                              {hc.shortCount > 0 ? (
                                <span style={{ color: "#b91c1c", marginRight: 6 }}>
                                  Faltó en {hc.shortCount}
                                </span>
                              ) : null}
                              {hc.overCount > 0 ? (
                                <span style={{ color: "#0284c7" }}>Sobró en {hc.overCount}</span>
                              ) : null}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: "9px 10px", textAlign: "center" }}>
                          <button
                            type="button"
                            className="inv-btn inv-btn--ghost inv-btn--sm"
                            disabled={isBusy}
                            onClick={() => void handleReprintCount(hc)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "5px",
                              fontWeight: 700,
                              color: "#0f766e",
                            }}
                          >
                            <Printer size={14} />
                            <span>{isBusy ? "Cargando…" : "Ver / Imprimir Acta"}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {confirmOpen && count ? (
        <div className="inv-modal-backdrop" role="presentation" onClick={() => setConfirmOpen(false)}>
          <div
            className="inv-modal inv-count-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="inv-count-confirm-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="inv-count-confirm-title">Aplicar ajuste de inventario</h2>
            <p>
              Se escribirán movimientos de cierre para{" "}
              <strong>{liveStats.mismatch}</strong> referencia(s) con descuadre. El stock del sistema
              quedará igual al conteo físico.
            </p>
            <label className="inv-count-notes">
              <span>Notas (opcional)</span>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                placeholder="Observación del cierre…"
              />
            </label>
            <div className="inv-modal__actions">
              <button
                type="button"
                className="inv-btn inv-btn--ghost"
                disabled={saving}
                onClick={() => setConfirmOpen(false)}
              >
                Volver
              </button>
              <button
                type="button"
                className="inv-btn inv-btn--primary"
                disabled={saving}
                onClick={() => void handleConfirm()}
              >
                {saving ? "Aplicando…" : "Confirmar ajuste"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {printCountModalData ? (
        <PrintInventoryCountModal
          count={printCountModalData}
          onClose={() => setPrintCountModalData(null)}
        />
      ) : null}

      {realInventoryModalOpen ? (
        <RealInventoryModal
          warehouseId={activeWarehouseId}
          onClose={() => setRealInventoryModalOpen(false)}
        />
      ) : null}

      {cameraOpen ? (
        <Suspense fallback={null}>
          <BarcodeScannerModal
            open={cameraOpen}
            onClose={() => setCameraOpen(false)}
            onDetected={(code) => void processScan(code)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
