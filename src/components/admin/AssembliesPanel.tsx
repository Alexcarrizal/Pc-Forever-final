import { useRef, useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Copy,
  Cpu,
  ExternalLink,
  FolderOpen,
  Info,
  Link2,
  Loader2,
  Package,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Search,
  Store,
  Tag,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  archiveAssemblyQuote,
  deleteAssemblyQuote,
  getAssemblyCatalog,
  listAssemblyQuotes,
  restoreAssemblyQuote,
  saveAssemblyQuote,
} from "@/lib/assembly.functions";
import {
  ASSEMBLY_SLOTS,
  QUOTE_CATEGORY_PRESETS,
  QUOTE_CATEGORY_UNCATEGORIZED,
  collectQuoteCategories,
  filterAssemblyQuotes,
  isQuoteArchived,
  isQuoteLinkedToOrders,
  normalizeQuoteCategory,
  quoteExpiresAt,
  quoteInputSchema,
  quoteSchema,
  type AssemblyQuote,
  type QuoteArchiveFilter,
  type QuoteDraft,
  type QuoteItem,
} from "@/lib/assembly.shared";
import { DELETE_QUOTE_LINKED_ERROR } from "@/lib/assembly-delete";
import {
  cancelArchiveDialogState,
  cancelDeleteDialogState,
  cancelRestoreDialogState,
  consumePendingLeaveAction,
  createInitialArchiveDialogState,
  createInitialDeleteDialogState,
  createInitialRestoreDialogState,
  finishArchiveDialogError,
  finishArchiveDialogSuccess,
  finishDeleteDialogError,
  finishDeleteDialogSuccess,
  finishRestoreDialogError,
  finishRestoreDialogSuccess,
  openArchiveDialogState,
  openDeleteDialogState,
  openRestoreDialogState,
  requestLeaveWithUnsavedCheck,
  shouldClearEditorAfterQuoteDelete,
  startArchiveDialogRequest,
  startDeleteDialogRequest,
  startRestoreDialogRequest,
  type ArchiveDialogState,
  type DeleteDialogState,
  type PendingLeaveAction,
  type RestoreDialogState,
} from "@/lib/assembly-dialogs";
import {
  computeAssemblyQuoteProfitMetrics,
  filterQuotesByLinkStatus,
  formatAdminPercentOrUnavailable,
  formatAdminUiError,
  type QuoteLinkFilter,
} from "@/lib/admin-order-ui";
import { assemblyTotals } from "@/lib/pricing";
import { assemblyCategoryForSlot } from "@/lib/assembly-category";
import { PublishQuoteDialog } from "./PublishQuoteDialog";
import { QuotePrint } from "./QuotePrint";
import { quoteDate, quoteMoney } from "./quote-print.helpers";

const QUOTE_CATEGORY_NONE = "__none__";
const QUOTE_CATEGORY_CUSTOM = "__custom__";

const emptyDraft = (): QuoteDraft => ({
  project_name: "",
  category: "",
  customer_name: "Cliente de mostrador",
  customer_contact: "",
  validity_days: 3,
  gain_percent: 20,
  items: [],
  notes: "",
});
type CatalogProduct = Awaited<ReturnType<typeof getAssemblyCatalog>>["products"][number];

export function AssembliesPanel() {
  const queryClient = useQueryClient();
  const fetchCatalog = getAssemblyCatalog;
  const fetchQuotes = listAssemblyQuotes;
  const saveQuote = saveAssemblyQuote;
  const deleteQuote = deleteAssemblyQuote;
  const runArchiveQuote = archiveAssemblyQuote;
  const runRestoreQuote = restoreAssemblyQuote;

  const catalog = useQuery({ queryKey: ["assembly-catalog"], queryFn: () => fetchCatalog() });
  const quotesQuery = useQuery({ queryKey: ["assembly-quotes"], queryFn: () => fetchQuotes() });
  const allQuotes = quotesQuery.data?.quotes ?? [];
  const archiveSupported = quotesQuery.data?.archiveSupported ?? true;

  const [draft, setDraft] = useState<QuoteDraft>(emptyDraft);
  const [saved, setSaved] = useState<AssemblyQuote | null>(null);
  const [dirty, setDirty] = useState(false);
  const [history, setHistory] = useState(false);
  const [search, setSearch] = useState("");
  const [archiveFilter, setArchiveFilter] = useState<QuoteArchiveFilter>("active");
  const [linkFilter, setLinkFilter] = useState<QuoteLinkFilter>("all");
  const [quoteCategoryFilter, setQuoteCategoryFilter] = useState<string>("all");
  const [customCategoryMode, setCustomCategoryMode] = useState(false);
  const [slot, setSlot] = useState<string | null>(null);
  const [componentSearch, setComponentSearch] = useState("");
  const [category, setCategory] = useState("auto");
  const [manual, setManual] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualCost, setManualCost] = useState("");
  const [printQuote, setPrintQuote] = useState<AssemblyQuote | null>(null);
  const [publishQuote, setPublishQuote] = useState<AssemblyQuote | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>(createInitialDeleteDialogState);
  const [archiveDialog, setArchiveDialog] = useState<ArchiveDialogState>(createInitialArchiveDialogState);
  const [restoreDialog, setRestoreDialog] = useState<RestoreDialogState>(createInitialRestoreDialogState);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<PendingLeaveAction | null>(null);
  const deleteInFlightRef = useRef(false);
  const archiveInFlightRef = useRef(false);
  const restoreInFlightRef = useRef(false);
  const leaveConfirmInFlightRef = useRef(false);

  const totals = assemblyTotals(draft.items, draft.gain_percent, catalog.data?.rounding);
  const profitMetrics = computeAssemblyQuoteProfitMetrics({
    costWithIva: totals.cost,
    salePrice: totals.total,
  });
  const valid = !!catalog.data && quoteInputSchema.safeParse(draft).success;

  const activeCount = allQuotes.filter((q) => !isQuoteArchived(q)).length;
  const archivedCount = allQuotes.length - activeCount;
  const linkedQuotesCount = allQuotes.filter((q) => isQuoteLinkedToOrders(q)).length;

  const isEditingLinkedQuote = Boolean(saved && isQuoteLinkedToOrders(saved));
  const isEditingArchivedQuote = Boolean(saved && isQuoteArchived(saved));

  function change(patch: Partial<QuoteDraft>) {
    if (isEditingArchivedQuote) return;
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
  }
  function updateItem(key: string, patch: Partial<QuoteItem>) {
    if (isEditingArchivedQuote) return;
    change({ items: draft.items.map((item) => (item.key === key ? { ...item, ...patch } : item)) });
  }
  function executeLeaveAction(action: PendingLeaveAction) {
    setCustomCategoryMode(false);
    if (action.type === "reset") {
      setDraft(emptyDraft());
      setSaved(null);
      setDirty(false);
      setHistory(false);
      return;
    }
    setDraft(quoteSchema.parse(action.quote));
    setSaved(action.quote);
    setDirty(false);
    setHistory(false);
  }

  const save = useMutation({
    mutationFn: (copy: boolean) => {
      if (!copy && isEditingArchivedQuote) {
        throw new Error(
          "Esta cotización está archivada y se encuentra en modo de solo lectura. Restáurala o guárdala como una nueva cotización para editarla.",
        );
      }
      const { id, ...values } = draft;
      return saveQuote({ data: { ...values, ...(!copy && id ? { id } : {}) } });
    },
    onSuccess: (quote, copy) => {
      setDraft(quoteSchema.parse(quote));
      setSaved(quote);
      setDirty(false);
      setCustomCategoryMode(false);
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-manual-order-options"] });
      toast.success(
        copy
          ? `Nueva cotización creada · ${quote.folio}`
          : `Cotización guardada · ${quote.folio}`,
      );
    },
    onError: (error) => {
      const formatted = formatAdminUiError(error, "No pudimos guardar la cotización. Intenta nuevamente.");
      toast.error(formatted.message);
    },
  });

  const duplicateFromListMutation = useMutation({
    mutationFn: (sourceQuote: AssemblyQuote) => {
      const parsed = quoteSchema.parse(sourceQuote);
      const { id: _ignoredId, ...values } = parsed;
      return saveQuote({ data: values });
    },
    onSuccess: (created) => {
      setDraft(quoteSchema.parse(created));
      setSaved(created);
      setDirty(false);
      setHistory(false);
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-manual-order-options"] });
      toast.success(`Nueva cotización duplicada · ${created.folio}`);
    },
    onError: (error) => {
      const formatted = formatAdminUiError(
        error,
        "No pudimos duplicar la cotización como nueva. Intenta nuevamente.",
      );
      toast.error(formatted.message);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteQuote({ data: { id } }),
    onSuccess: (_, id) => {
      setDeleteDialog(finishDeleteDialogSuccess());
      if (shouldClearEditorAfterQuoteDelete(draft.id, id)) {
        setDraft(emptyDraft());
        setSaved(null);
        setDirty(false);
      }
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-manual-order-options"] });
      toast.success("Cotización eliminada");
    },
    onError: (error) => {
      setDeleteDialog((current) => finishDeleteDialogError(current));
      const formatted = formatAdminUiError(
        error,
        "No pudimos eliminar la cotización. Intenta nuevamente.",
      );
      toast.error(formatted.message);
    },
    onSettled: () => {
      deleteInFlightRef.current = false;
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => runArchiveQuote({ data: { id } }),
    onSuccess: (result) => {
      setArchiveDialog(finishArchiveDialogSuccess());
      if (saved && saved.id === result.id) {
        setSaved({
          ...saved,
          archived_at: result.archived_at,
          archived_by: result.archived_by,
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-manual-order-options"] });
      toast.success("Cotización archivada. Su historial de pedidos permanece intacto.");
    },
    onError: (error) => {
      setArchiveDialog((current) => finishArchiveDialogError(current));
      const formatted = formatAdminUiError(
        error,
        "No pudimos archivar la cotización. Intenta nuevamente.",
      );
      toast.error(formatted.message);
    },
    onSettled: () => {
      archiveInFlightRef.current = false;
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) => runRestoreQuote({ data: { id } }),
    onSuccess: (result) => {
      setRestoreDialog(finishRestoreDialogSuccess());
      if (saved && saved.id === result.id) {
        setSaved({
          ...saved,
          archived_at: null,
          archived_by: null,
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-manual-order-options"] });
      toast.success("Cotización restaurada a activas.");
    },
    onError: (error) => {
      setRestoreDialog((current) => finishRestoreDialogError(current));
      const formatted = formatAdminUiError(
        error,
        "No pudimos restaurar la cotización. Intenta nuevamente.",
      );
      toast.error(formatted.message);
    },
    onSettled: () => {
      restoreInFlightRef.current = false;
    },
  });

  const isDeletingQuote = remove.isPending || deleteDialog.isDeleting;
  const isArchivingQuote = archiveMutation.isPending || archiveDialog.isArchiving;
  const isRestoringQuote = restoreMutation.isPending || restoreDialog.isRestoring;
  const hasBlockingDialog =
    deleteDialog.selectedQuote !== null ||
    isDeletingQuote ||
    archiveDialog.selectedQuote !== null ||
    isArchivingQuote ||
    restoreDialog.selectedQuote !== null ||
    isRestoringQuote;

  function safeToLeave(action: PendingLeaveAction) {
    const decision = requestLeaveWithUnsavedCheck(dirty, action, hasBlockingDialog);
    if (decision.executeImmediately) {
      executeLeaveAction(decision.executeImmediately);
      return;
    }
    if (decision.pendingAction) {
      setSlot(null);
      setPendingLeaveAction(decision.pendingAction);
    }
  }
  function reset() {
    safeToLeave({ type: "reset" });
  }
  function load(quote: AssemblyQuote) {
    safeToLeave({ type: "load", quote });
  }
  function confirmDiscardChanges() {
    if (leaveConfirmInFlightRef.current) return;
    const { nextState, actionToExecute } = consumePendingLeaveAction({
      pendingAction: pendingLeaveAction,
    });
    if (!actionToExecute) return;
    leaveConfirmInFlightRef.current = true;
    setPendingLeaveAction(nextState.pendingAction);
    try {
      executeLeaveAction(actionToExecute);
    } finally {
      leaveConfirmInFlightRef.current = false;
    }
  }

  function openDeleteConfirmation(quote: AssemblyQuote) {
    if (isQuoteLinkedToOrders(quote)) {
      toast.error(DELETE_QUOTE_LINKED_ERROR);
      return;
    }
    if (isDeletingQuote || deleteInFlightRef.current || isArchivingQuote) return;
    setSlot(null);
    setPendingLeaveAction(null);
    setArchiveDialog(createInitialArchiveDialogState());
    setDeleteDialog((current) => openDeleteDialogState(current, quote));
  }
  function closeDeleteConfirmation() {
    if (isDeletingQuote || deleteInFlightRef.current) return;
    setDeleteDialog((current) => cancelDeleteDialogState(current));
  }
  function confirmDeleteQuote() {
    if (isDeletingQuote || deleteInFlightRef.current) return;
    const { nextState, quoteIdToDelete } = startDeleteDialogRequest(deleteDialog);
    if (!quoteIdToDelete) return;
    deleteInFlightRef.current = true;
    setDeleteDialog(nextState);
    remove.mutate(quoteIdToDelete);
  }

  function openArchiveConfirmation(quote: AssemblyQuote) {
    if (!archiveSupported) {
      toast.error(
        "El archivado estará disponible al aplicar la migración SQL 08 en Supabase.",
      );
      return;
    }
    if (isArchivingQuote || archiveInFlightRef.current || isDeletingQuote) return;
    setSlot(null);
    setPendingLeaveAction(null);
    setDeleteDialog(createInitialDeleteDialogState());
    setArchiveDialog((current) => openArchiveDialogState(current, quote));
  }
  function closeArchiveConfirmation() {
    if (isArchivingQuote || archiveInFlightRef.current) return;
    setArchiveDialog((current) => cancelArchiveDialogState(current));
  }
  function confirmArchiveQuote() {
    if (isArchivingQuote || archiveInFlightRef.current) return;
    const { nextState, quoteIdToArchive } = startArchiveDialogRequest(archiveDialog);
    if (!quoteIdToArchive) return;
    archiveInFlightRef.current = true;
    setArchiveDialog(nextState);
    archiveMutation.mutate(quoteIdToArchive);
  }

  function openRestoreConfirmation(quote: AssemblyQuote) {
    if (!archiveSupported) {
      toast.error(
        "La restauración de cotizaciones estará disponible al aplicar la migración SQL 08 en Supabase.",
      );
      return;
    }
    if (isRestoringQuote || restoreInFlightRef.current || isDeletingQuote || isArchivingQuote) return;
    setSlot(null);
    setPendingLeaveAction(null);
    setDeleteDialog(createInitialDeleteDialogState());
    setArchiveDialog(createInitialArchiveDialogState());
    setRestoreDialog((current) => openRestoreDialogState(current, quote));
  }
  function closeRestoreConfirmation() {
    if (isRestoringQuote || restoreInFlightRef.current) return;
    setRestoreDialog((current) => cancelRestoreDialogState(current));
  }
  function confirmRestoreQuote() {
    if (isRestoringQuote || restoreInFlightRef.current) return;
    const { nextState, quoteIdToRestore } = startRestoreDialogRequest(restoreDialog);
    if (!quoteIdToRestore) return;
    restoreInFlightRef.current = true;
    setRestoreDialog(nextState);
    restoreMutation.mutate(quoteIdToRestore);
  }

  function preview() {
    if (!valid) {
      toast.error("Agrega componentes y completa el nombre del ensamble y del cliente");
      return;
    }
    setPrintQuote({
      ...draft,
      id: draft.id ?? "draft",
      folio: saved?.folio ?? "BORRADOR · SIN GUARDAR",
      created_at: saved?.created_at ?? new Date().toISOString(),
      cost_total: totals.cost,
      profit_total: totals.gain,
      total: totals.total,
    });
  }
  function openPicker(targetSlot: string) {
    if (isEditingArchivedQuote || hasBlockingDialog || pendingLeaveAction !== null) return;
    setSlot(targetSlot);
    setComponentSearch("");
    setCategory("auto");
    setManual(false);
    setManualName("");
    setManualCost("");
    void queryClient.invalidateQueries({ queryKey: ["assembly-catalog"] });
  }
  function addItem(name: string, cost: number, product: CatalogProduct | null) {
    if (isEditingArchivedQuote || !slot) return;
    const item: QuoteItem = {
      key: crypto.randomUUID(),
      slot,
      product_id: product?.id ?? null,
      name,
      sku: product?.sku ?? null,
      unit_cost: cost,
      quantity: 1,
    };
    const replace = ASSEMBLY_SLOTS.some((s) => s === slot);
    change({ items: [...draft.items.filter((i) => !replace || i.slot !== slot), item] });
    setSlot(null);
  }

  const selectedCategory =
    category === "auto" ? assemblyCategoryForSlot(slot, catalog.data?.categories ?? []) : category;
  const filtered = (catalog.data?.products ?? [])
    .filter(
      (product) =>
        (selectedCategory === "all" || product.category_id === selectedCategory) &&
        `${product.name} ${product.sku ?? ""}`
          .toLocaleLowerCase()
          .includes(componentSearch.toLocaleLowerCase()),
    )
    .sort((a, b) => {
      const costA = a.unit_cost ?? Number.POSITIVE_INFINITY;
      const costB = b.unit_cost ?? Number.POSITIVE_INFINITY;
      return costA - costB || a.name.localeCompare(b.name, "es");
    });
  const archiveScopedQuotes = allQuotes.filter((q) => {
    const archived = isQuoteArchived(q);
    if (archiveFilter === "active" && archived) return false;
    if (archiveFilter === "archived" && !archived) return false;
    return true;
  });
  const savedQuoteCategories = collectQuoteCategories(allQuotes);
  const availableQuoteCategories = (() => {
    const byLower = new Map<string, string>();
    for (const preset of QUOTE_CATEGORY_PRESETS) {
      byLower.set(preset.toLocaleLowerCase("es"), preset);
    }
    for (const used of savedQuoteCategories) {
      const key = used.toLocaleLowerCase("es");
      if (!byLower.has(key)) byLower.set(key, used);
    }
    return Array.from(byLower.values());
  })();
  const visibleQuoteCategories = collectQuoteCategories(archiveScopedQuotes);
  const uncategorizedQuotesCount = archiveScopedQuotes.filter(
    (q) => !normalizeQuoteCategory(q.category),
  ).length;
  const activeQuoteCategoryFilter =
    quoteCategoryFilter === "all" ||
    (quoteCategoryFilter === QUOTE_CATEGORY_UNCATEGORIZED && uncategorizedQuotesCount > 0) ||
    visibleQuoteCategories.some(
      (cat) => cat.toLocaleLowerCase("es") === quoteCategoryFilter.toLocaleLowerCase("es"),
    )
      ? quoteCategoryFilter
      : "all";
  const matchedPresetOrSavedCategory = availableQuoteCategories.find(
    (cat) => cat.toLocaleLowerCase("es") === normalizeQuoteCategory(draft.category).toLocaleLowerCase("es"),
  );
  const categorySelectValue = customCategoryMode
    ? QUOTE_CATEGORY_CUSTOM
    : !normalizeQuoteCategory(draft.category)
      ? QUOTE_CATEGORY_NONE
      : matchedPresetOrSavedCategory ?? QUOTE_CATEGORY_CUSTOM;
  const historyQuotes = filterQuotesByLinkStatus(
    filterAssemblyQuotes(allQuotes, archiveFilter, search, activeQuoteCategoryFilter),
    linkFilter,
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
        <div className="flex items-center gap-3">
          <Cpu className="size-7 shrink-0 text-primary" />
          <div>
            <h2 className="font-display text-xl font-semibold">
              {history ? "Cotizaciones guardadas" : "Ensambles y cotizaciones"}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {history
                ? `${activeCount} activas · ${archivedCount} archivadas`
                : saved?.folio ?? "Nueva cotización"}
              {!history && dirty ? " · Sin guardar" : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setHistory(!history)}>
            {history ? <ArrowLeft className="size-4" /> : <FolderOpen className="size-4" />}
            {history ? "Volver al ensamble" : `Guardadas (${allQuotes.length})`}
          </Button>
          <Button variant="outline" size="sm" onClick={reset}>
            <RotateCcw className="size-4" />
            Nuevo ensamble
          </Button>
          {!history ? (
            <>
              {saved && !isEditingArchivedQuote ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={dirty}
                  title={
                    dirty
                      ? "Guarda los cambios de la cotización antes de publicarla en la tienda"
                      : saved.published_product_id
                        ? "Actualizar esta cotización publicada en la tienda"
                        : "Publicar esta cotización como producto a la venta en la tienda"
                  }
                  onClick={() => setPublishQuote(saved)}
                >
                  <Store className="size-4" />
                  {saved.published_product_id ? "Actualizar en tienda" : "Publicar en tienda"}
                </Button>
              ) : null}
              <Button variant="secondary" size="sm" onClick={preview} disabled={!valid}>
                <Printer className="size-4" />
                Imprimir / PDF
              </Button>
              <Button
                size="sm"
                onClick={() => save.mutate(false)}
                disabled={!valid || save.isPending || isEditingArchivedQuote}
                title={
                  isEditingArchivedQuote
                    ? "Cotización archivada en modo de solo lectura. Restáurala o guárdala como nueva."
                    : undefined
                }
              >
                {save.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                Guardar{draft.id ? " cambios" : " cotización"}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {history ? (
        <section className="space-y-5">
          {!archiveSupported ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground"
            >
              <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <p>
                El archivado de cotizaciones se habilitará automáticamente al aplicar la migración
                SQL 08 en Supabase. Mientras tanto, la protección contra eliminación de cotizaciones
                vinculadas a pedidos ya está activa en esta pantalla y en el servidor.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
              <Input
                className="pl-9"
                aria-label="Buscar cotizaciones"
                placeholder="Folio, cliente, ensamble o categoría"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por estado de archivo">
              {(
                [
                  ["active", `Activas (${activeCount})`],
                  ["archived", `Archivadas (${archivedCount})`],
                  ["all", `Todas (${allQuotes.length})`],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={archiveFilter === value ? "default" : "outline"}
                  onClick={() => setArchiveFilter(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="Filtrar por categoría">
            <span className="mr-1 text-muted-foreground">Categoría:</span>
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              variant={activeQuoteCategoryFilter === "all" ? "secondary" : "ghost"}
              onClick={() => setQuoteCategoryFilter("all")}
            >
              Todas ({archiveScopedQuotes.length})
            </Button>
            {visibleQuoteCategories.map((cat) => {
              const count = archiveScopedQuotes.filter(
                (q) => normalizeQuoteCategory(q.category).toLocaleLowerCase("es") === cat.toLocaleLowerCase("es"),
              ).length;
              const isSelected =
                activeQuoteCategoryFilter.toLocaleLowerCase("es") === cat.toLocaleLowerCase("es");
              return (
                <Button
                  key={cat}
                  type="button"
                  size="sm"
                  className="h-7 text-xs"
                  variant={isSelected ? "secondary" : "ghost"}
                  onClick={() => setQuoteCategoryFilter(cat)}
                >
                  {cat} ({count})
                </Button>
              );
            })}
            {uncategorizedQuotesCount > 0 ? (
              <Button
                type="button"
                size="sm"
                className="h-7 text-xs"
                variant={activeQuoteCategoryFilter === QUOTE_CATEGORY_UNCATEGORIZED ? "secondary" : "ghost"}
                onClick={() => setQuoteCategoryFilter(QUOTE_CATEGORY_UNCATEGORIZED)}
              >
                Sin categoría ({uncategorizedQuotesCount})
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="Filtrar por vínculo con pedidos">
            <span className="mr-1 text-muted-foreground">Vínculo con pedidos:</span>
            {(
              [
                ["all", "Todos"],
                ["linked", `Vinculadas (${linkedQuotesCount})`],
                ["unlinked", `Sin pedidos (${allQuotes.length - linkedQuotesCount})`],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                type="button"
                size="sm"
                className="h-7 text-xs"
                variant={linkFilter === value ? "secondary" : "ghost"}
                onClick={() => setLinkFilter(value)}
              >
                {label}
              </Button>
            ))}
          </div>

          {quotesQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin" />
          ) : quotesQuery.isError ? (
            (() => {
              const formatted = formatAdminUiError(
                quotesQuery.error,
                "No pudimos cargar las cotizaciones guardadas.",
              );
              return (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive"
                >
                  <span>
                    <strong>{formatted.title}:</strong> {formatted.message}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void quotesQuery.refetch()}
                  >
                    Reintentar
                  </Button>
                </div>
              );
            })()
          ) : historyQuotes.length === 0 ? (
            <div className="py-14 text-center text-muted-foreground">
              <FolderOpen className="mx-auto mb-3 size-8" />
              {search || linkFilter !== "all" || activeQuoteCategoryFilter !== "all"
                ? "No hay cotizaciones que coincidan con los filtros actuales."
                : archiveFilter === "archived"
                  ? "No hay cotizaciones archivadas."
                  : "Aún no hay cotizaciones guardadas."}
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {historyQuotes.map((quote) => {
                const expires = quoteExpiresAt(quote.created_at, quote.validity_days);
                const expired = expires.getTime() < Date.now();
                const archived = isQuoteArchived(quote);
                const linked = isQuoteLinkedToOrders(quote);
                const linkedCount = quote.linked_orders_count ?? 0;

                return (
                  <article
                    key={quote.id}
                    className={`rounded-lg border p-5 ${
                      archived
                        ? "border-border/80 bg-muted/30"
                        : "border-border bg-surface"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-primary">{quote.folio}</span>
                        {normalizeQuoteCategory(quote.category) ? (
                          <Badge
                            variant="outline"
                            className="gap-1 border-primary/30 bg-primary/5 text-[11px] font-medium text-foreground"
                          >
                            <Tag className="size-3 text-primary" aria-hidden="true" />
                            {normalizeQuoteCategory(quote.category)}
                          </Badge>
                        ) : null}
                        {quote.published_product_slug ? (
                          <a
                            href={`/producto/${quote.published_product_slug}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
                            title="Ver producto publicado en la tienda"
                          >
                            <Store className="size-3" aria-hidden="true" />
                            En tienda
                            <ExternalLink className="size-2.5" aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {archived ? (
                          <Badge
                            variant="secondary"
                            className="gap-1 border border-border bg-secondary text-secondary-foreground text-[11px]"
                          >
                            <Archive className="size-3" aria-hidden="true" />
                            Archivada
                            {quote.archived_at ? ` · ${quoteDate(quote.archived_at)}` : ""}
                          </Badge>
                        ) : null}
                        <span
                          className={
                            expired ? "text-xs text-destructive" : "text-xs text-success"
                          }
                        >
                          {expired ? "Vencida" : "Vigente"}
                        </span>
                      </div>
                    </div>

                    <h3 className="mt-3 break-words text-lg font-semibold">
                      {quote.project_name}
                    </h3>
                    <p className="mt-1 break-words text-sm text-muted-foreground">
                      {quote.customer_name}
                    </p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {quoteDate(quote.created_at)} · Vence: {quoteDate(expires)}
                    </p>

                    {linked ? (
                      <div className="mt-2.5 flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs text-foreground">
                        <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span>
                          Vinculada a {linkedCount}{" "}
                          {linkedCount === 1 ? "pedido" : "pedidos"} · protegida contra
                          eliminación definitiva
                        </span>
                      </div>
                    ) : null}

                    <ul className="my-4 space-y-1 border-y border-border py-3 text-xs">
                      {quote.items.slice(0, 3).map((item) => (
                        <li key={item.key} className="flex gap-2">
                          <span className="min-w-0 flex-1 break-words">
                            {item.slot}: {item.name}
                          </span>
                          <span>×{item.quantity}</span>
                        </li>
                      ))}
                      {quote.items.length > 3 ? (
                        <li className="text-muted-foreground">
                          +{quote.items.length - 3} componentes
                        </li>
                      ) : null}
                    </ul>

                    {(() => {
                      const cardMetrics = computeAssemblyQuoteProfitMetrics({
                        costWithIva: quote.cost_total,
                        salePrice: quote.total,
                      });
                      return (
                        <div className="flex flex-wrap justify-between gap-2 tabular-nums">
                          <div className="space-y-0.5 text-xs text-muted-foreground">
                            <p>
                              Costo sin IVA: {quoteMoney(cardMetrics.costWithoutIva)} · Con IVA:{" "}
                              {quoteMoney(quote.cost_total)}
                            </p>
                            <p>
                              Margen s/venta:{" "}
                              {formatAdminPercentOrUnavailable(cardMetrics.saleMarginPct)} ·
                              Ganancia s/costo:{" "}
                              {formatAdminPercentOrUnavailable(cardMetrics.markupOnCostPct)} (
                              {quoteMoney(quote.profit_total)})
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-xs text-muted-foreground">Total cotizado</p>
                            <p className="text-xl font-bold text-primary">
                              {quoteMoney(quote.total)}
                            </p>
                          </div>
                        </div>
                      );
                    })()}

                    <div className="mt-5 flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => load(quote)}>
                        <FolderOpen className="size-4" />
                        {archived ? "Consultar" : "Cargar"}
                      </Button>
                      {!archived ? (
                        <Button
                          variant={quote.published_product_id ? "outline" : "default"}
                          size="sm"
                          title={
                            quote.published_product_id
                              ? "Actualizar publicación o volver a publicar en la tienda"
                              : "Publicar esta cotización como producto a la venta en la tienda"
                          }
                          onClick={() => setPublishQuote(quote)}
                        >
                          <Store className="size-4" />
                          {quote.published_product_id ? "Actualizar en tienda" : "Publicar en tienda"}
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={duplicateFromListMutation.isPending}
                        title="Crear una nueva cotización activa a partir de esta versión"
                        onClick={() => duplicateFromListMutation.mutate(quote)}
                      >
                        <Copy className="size-4" />
                        Duplicar
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setPrintQuote(quote)}
                      >
                        <Printer className="size-4" />
                        Imprimir / PDF
                      </Button>
                      {archived ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!archiveSupported || isRestoringQuote}
                          onClick={() => openRestoreConfirmation(quote)}
                        >
                          <ArchiveRestore className="size-4" />
                          Restaurar
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!archiveSupported || isArchivingQuote}
                          title={
                            archiveSupported
                              ? "Archivar cotización conservando su historial"
                              : "Requiere aplicar la migración SQL 08"
                          }
                          onClick={() => openArchiveConfirmation(quote)}
                        >
                          <Archive className="size-4" />
                          Archivar
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={
                          linked
                            ? `No se puede eliminar ${quote.folio} porque está vinculada a pedidos`
                            : `Eliminar ${quote.folio}`
                        }
                        title={
                          linked
                            ? DELETE_QUOTE_LINKED_ERROR
                            : "Eliminar cotización definitivamente"
                        }
                        disabled={isDeletingQuote || linked}
                        onClick={() => openDeleteConfirmation(quote)}
                      >
                        <Trash2
                          className={`size-4 ${
                            linked ? "text-muted-foreground/50" : "text-destructive"
                          }`}
                        />
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <div className="grid min-w-0 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-7">
            {isEditingLinkedQuote ? (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Esta cotización está vinculada a {saved?.linked_orders_count}{" "}
                    {saved?.linked_orders_count === 1 ? "pedido anterior" : "pedidos anteriores"}.
                  </p>
                  <p>
                    Los cambios que guardes aquí no modificarán los costos, componentes, precios ni
                    el historial de esos pedidos. Si prefieres conservar esta versión intacta, usa{" "}
                    <strong>«Guardar como nueva cotización»</strong>.
                  </p>
                </div>
              </div>
            ) : null}

            {isEditingArchivedQuote ? (
              <div
                role="alert"
                className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <Archive
                    className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Modo de solo lectura · Cotización archivada
                    </p>
                    <p>
                      Esta cotización está archivada y no permite modificar componentes, costos,
                      cantidades, márgenes ni precios, ni incorporarse a nuevos pedidos. Puedes
                      consultarla, imprimirla, restaurarla o guardarla como una nueva cotización.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {saved && archiveSupported ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isRestoringQuote}
                      onClick={() => openRestoreConfirmation(saved)}
                    >
                      <ArchiveRestore className="size-4" />
                      Restaurar
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!valid || save.isPending}
                    onClick={() => save.mutate(true)}
                  >
                    <Copy className="size-4" />
                    Guardar como nueva cotización
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="assembly-project">Nombre del ensamble</Label>
                <Input
                  id="assembly-project"
                  maxLength={200}
                  placeholder="PC Gamer / Estación de trabajo"
                  disabled={isEditingArchivedQuote}
                  value={draft.project_name}
                  onChange={(e) => change({ project_name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="assembly-category">Categoría de cotización</Label>
                <Select
                  disabled={isEditingArchivedQuote}
                  value={categorySelectValue}
                  onValueChange={(value) => {
                    if (value === QUOTE_CATEGORY_NONE) {
                      setCustomCategoryMode(false);
                      change({ category: "" });
                    } else if (value === QUOTE_CATEGORY_CUSTOM) {
                      setCustomCategoryMode(true);
                      if (matchedPresetOrSavedCategory) {
                        change({ category: "" });
                      }
                    } else {
                      setCustomCategoryMode(false);
                      change({ category: value });
                    }
                  }}
                >
                  <SelectTrigger id="assembly-category" aria-label="Categoría de cotización">
                    <SelectValue placeholder="Sin categoría" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={QUOTE_CATEGORY_NONE}>Sin categoría</SelectItem>
                    {availableQuoteCategories.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {cat}
                      </SelectItem>
                    ))}
                    <SelectItem value={QUOTE_CATEGORY_CUSTOM}>+ Nueva categoría…</SelectItem>
                  </SelectContent>
                </Select>
                {categorySelectValue === QUOTE_CATEGORY_CUSTOM ? (
                  <Input
                    aria-label="Nombre de nueva categoría"
                    maxLength={80}
                    placeholder="Ej. Arquitectura, Escolar, AMD Ryzen…"
                    disabled={isEditingArchivedQuote}
                    value={draft.category ?? ""}
                    onChange={(e) => change({ category: e.target.value })}
                  />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="assembly-client">Cliente</Label>
                <Input
                  id="assembly-client"
                  maxLength={200}
                  disabled={isEditingArchivedQuote}
                  value={draft.customer_name}
                  onChange={(e) => change({ customer_name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="assembly-contact">Teléfono o correo (opcional)</Label>
                <Input
                  id="assembly-contact"
                  maxLength={300}
                  disabled={isEditingArchivedQuote}
                  value={draft.customer_contact}
                  onChange={(e) => change({ customer_contact: e.target.value })}
                />
              </div>
            </section>
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="font-semibold">Componentes</h3>
                <span className="text-xs text-muted-foreground">
                  Costo unitario con IVA · MXN
                </span>
              </div>
              {ASSEMBLY_SLOTS.map((s) => {
                const item = draft.items.find((i) => i.slot === s);
                return (
                  <div key={s} className="border-b border-border py-4">
                    <div className="flex items-center justify-between gap-3">
                      <h4 className="text-xs font-semibold uppercase text-muted-foreground">
                        {s}
                      </h4>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isEditingArchivedQuote}
                        onClick={() => openPicker(s)}
                      >
                        <Plus className="size-3.5" />
                        {item ? "Cambiar" : "Seleccionar"}
                      </Button>
                    </div>
                    {item ? (
                      <ComponentRow
                        item={item}
                        readOnly={isEditingArchivedQuote}
                        update={updateItem}
                        remove={(key) =>
                          change({ items: draft.items.filter((i) => i.key !== key) })
                        }
                      />
                    ) : (
                      <p className="mt-2 text-sm text-muted-foreground">Sin componente</p>
                    )}
                  </div>
                );
              })}
              {draft.items
                .filter((i) => !ASSEMBLY_SLOTS.some((s) => s === i.slot))
                .map((item) => (
                  <div key={item.key} className="border-b border-border py-4">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                      {item.slot}
                    </p>
                    <ComponentRow
                      item={item}
                      readOnly={isEditingArchivedQuote}
                      update={updateItem}
                      remove={(key) =>
                        change({ items: draft.items.filter((i) => i.key !== key) })
                      }
                    />
                  </div>
                ))}
              <Button
                className="mt-4"
                variant="outline"
                size="sm"
                disabled={isEditingArchivedQuote || draft.items.length >= 100}
                onClick={() => openPicker("Adicional / Servicio")}
              >
                <Plus className="size-4" />
                Agregar adicional o servicio
              </Button>
            </section>
            <div className="space-y-2">
              <Label htmlFor="assembly-notes">Notas y condiciones</Label>
              <Textarea
                id="assembly-notes"
                rows={4}
                maxLength={10000}
                placeholder="Garantía, tiempo de entrega, condiciones de pago…"
                disabled={isEditingArchivedQuote}
                value={draft.notes}
                onChange={(e) => change({ notes: e.target.value })}
              />
            </div>
          </div>
          <aside className="min-w-0 space-y-6 lg:sticky lg:top-24 lg:self-start">
            <section className="border-b border-border pb-5 space-y-2 tabular-nums">
              <h3 className="mb-3 font-semibold">Resumen financiero</h3>
              <div className="flex justify-between gap-2 text-sm">
                <span className="text-muted-foreground">Componentes</span>
                <span>{draft.items.reduce((n, item) => n + item.quantity, 0)} piezas</span>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span>Costo sin IVA</span>
                <span>{quoteMoney(profitMetrics.costWithoutIva)}</span>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span>IVA incluido (16%)</span>
                <span>{quoteMoney(profitMetrics.costIvaAmount)}</span>
              </div>
              <div className="flex justify-between gap-2 pt-1 text-sm">
                <span>Costo total con IVA</span>
                <strong className="text-success">{quoteMoney(totals.cost)}</strong>
              </div>
            </section>
            <div className="space-y-3">
              <Label htmlFor="assembly-gain">Margen sobre precio de venta (%)</Label>
              <Input
                id="assembly-gain"
                type="number"
                min={0}
                max={99.99}
                step="0.1"
                disabled={isEditingArchivedQuote}
                value={draft.gain_percent}
                onChange={(e) => change({ gain_percent: Number(e.target.value) })}
              />
              <div className="flex gap-2">
                {[15, 20, 25, 30].map((pct) => (
                  <Button
                    key={pct}
                    variant={draft.gain_percent === pct ? "default" : "outline"}
                    size="sm"
                    className="flex-1"
                    disabled={isEditingArchivedQuote}
                    onClick={() => change({ gain_percent: pct })}
                  >
                    {pct}%
                  </Button>
                ))}
              </div>
              <div className="space-y-1 rounded-md border border-border bg-surface/60 p-2.5 text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Utilidad bruta</span>
                  <strong className="text-success">+{quoteMoney(totals.gain)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Margen sobre venta</span>
                  <span className="font-medium text-foreground">
                    {formatAdminPercentOrUnavailable(profitMetrics.saleMarginPct)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Ganancia sobre costo (markup)</span>
                  <span className="font-medium text-foreground">
                    {formatAdminPercentOrUnavailable(profitMetrics.markupOnCostPct)}
                  </span>
                </div>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="assembly-validity">Vigencia (días)</Label>
              <Input
                id="assembly-validity"
                type="number"
                min={1}
                max={365}
                disabled={isEditingArchivedQuote}
                value={draft.validity_days}
                onChange={(e) => change({ validity_days: Number(e.target.value) })}
              />
            </div>
            <section className="border-y-2 border-primary py-5">
              <p className="text-sm font-semibold">PRECIO AL CLIENTE</p>
              <p className="mt-2 break-words text-3xl font-bold text-primary">
                {quoteMoney(totals.total)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">MXN · IVA incluido</p>
            </section>
            <Button
              className="w-full"
              disabled={!valid || save.isPending || isEditingArchivedQuote}
              title={
                isEditingArchivedQuote
                  ? "Cotización archivada en modo de solo lectura. Restáurala o guárdala como nueva."
                  : undefined
              }
              onClick={() => save.mutate(false)}
            >
              <Save className="size-4" />
              {draft.id ? "Guardar cambios" : "Guardar cotización"}
            </Button>
            {draft.id ? (
              <Button
                className="w-full"
                variant="outline"
                disabled={!valid || save.isPending}
                onClick={() => save.mutate(true)}
              >
                <Copy className="size-4" />
                Guardar como nueva cotización
              </Button>
            ) : null}
          </aside>
        </div>
      )}

      <Dialog
        open={!!slot}
        onOpenChange={(open) => {
          if (!open) setSlot(null);
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{slot}</DialogTitle>
            <DialogDescription>
              Costos del proveedor con IVA incluido, en pesos mexicanos.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={!manual ? "default" : "outline"}
              size="sm"
              onClick={() => setManual(false)}
            >
              <Package className="size-4" />
              Catálogo
            </Button>
            <Button
              variant={manual ? "default" : "outline"}
              size="sm"
              onClick={() => setManual(true)}
            >
              <Plus className="size-4" />
              Componente manual
            </Button>
          </div>
          {manual ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="manual-name">Componente o servicio</Label>
                <Input
                  id="manual-name"
                  maxLength={200}
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manual-cost">Costo con IVA (MXN)</Label>
                <Input
                  id="manual-cost"
                  type="number"
                  min={0}
                  max={9999999}
                  step="0.01"
                  value={manualCost}
                  onChange={(e) => setManualCost(e.target.value)}
                />
              </div>
              <Button
                disabled={
                  !manualName.trim() ||
                  manualCost === "" ||
                  !Number.isFinite(Number(manualCost)) ||
                  Number(manualCost) < 0 ||
                  Number(manualCost) > 9999999
                }
                onClick={() => addItem(manualName.trim(), Number(manualCost), null)}
              >
                <Plus className="size-4" />
                Agregar componente
              </Button>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  aria-label="Buscar componente"
                  placeholder="Buscar nombre o SKU"
                  value={componentSearch}
                  onChange={(e) => setComponentSearch(e.target.value)}
                />
                <Select value={selectedCategory} onValueChange={setCategory}>
                  <SelectTrigger aria-label="Categoría de componente">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas las categorías</SelectItem>
                    {(catalog.data?.categories ?? []).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {catalog.isLoading ? (
                <Loader2 className="size-5 animate-spin" />
              ) : catalog.isError ? (
                (() => {
                  const formatted = formatAdminUiError(
                    catalog.error,
                    "No pudimos cargar el catálogo de componentes.",
                  );
                  return (
                    <div role="alert" className="text-sm text-destructive">
                      {formatted.message}
                      <Button
                        variant="outline"
                        className="mt-2 block"
                        onClick={() => void catalog.refetch()}
                      >
                        Reintentar
                      </Button>
                    </div>
                  );
                })()
              ) : (
                <div className="max-h-[48vh] overflow-y-auto">
                  {filtered.length === 0 ? (
                    <p className="py-8 text-center text-muted-foreground">
                      No se encontraron componentes.
                    </p>
                  ) : (
                    filtered.map((product) => (
                      <div
                        key={product.id}
                        className="flex items-center gap-3 border-b border-border py-3"
                      >
                        <div className="grid size-14 shrink-0 place-items-center rounded-md bg-product-image-bg">
                          {product.image_url ? (
                            <img
                              src={product.image_url}
                              alt={product.name}
                              loading="lazy"
                              className="product-image-clean h-full w-full object-contain"
                            />
                          ) : (
                            <Package className="size-5 text-muted-foreground" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-medium">{product.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {product.sku ?? "Sin SKU"}
                            {!product.is_active ? " · Oculto en tienda" : ""}
                          </p>
                          <p
                            className={
                              product.unit_cost === null || product.unit_cost === 0
                                ? "mt-1 text-xs text-destructive"
                                : "mt-1 text-sm font-semibold text-success"
                            }
                          >
                            {product.unit_cost === null
                              ? "Sin costo capturado"
                              : product.unit_cost === 0
                                ? "Agotado · Costo $0"
                                : `${quoteMoney(product.unit_cost)} · IVA incluido`}
                          </p>
                        </div>
                        <Button
                          size="icon"
                          variant="outline"
                          title={`Agregar ${product.name}`}
                          aria-label={`Agregar ${product.name}`}
                          disabled={product.unit_cost === null || product.unit_cost <= 0}
                          onClick={() => {
                            if (product.unit_cost != null)
                              addItem(product.name, product.unit_cost, product);
                          }}
                        >
                          <Plus className="size-4" />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteDialog.selectedQuote !== null}
        onOpenChange={(open) => {
          if (!open) closeDeleteConfirmation();
        }}
      >
        <AlertDialogContent
          onEscapeKeyDown={(event) => {
            if (isDeletingQuote) event.preventDefault();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-foreground">
              <AlertTriangle className="size-5 shrink-0 text-destructive" aria-hidden="true" />
              ¿Eliminar definitivamente la cotización?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {deleteDialog.selectedQuote ? (
                  <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-foreground">
                    <p className="font-mono text-xs font-semibold text-destructive">
                      {deleteDialog.selectedQuote.folio}
                    </p>
                    <p className="mt-0.5 break-words text-sm font-medium text-foreground">
                      {deleteDialog.selectedQuote.project_name}
                    </p>
                  </div>
                ) : null}
                <p className="font-medium text-foreground">Esta acción no se puede deshacer.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeletingQuote}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              className={buttonVariants({ variant: "destructive" })}
              disabled={isDeletingQuote || !deleteDialog.selectedQuote}
              aria-busy={isDeletingQuote}
              onClick={(event) => {
                event.preventDefault();
                confirmDeleteQuote();
              }}
            >
              {isDeletingQuote ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Eliminando…
                </>
              ) : (
                <>
                  <Trash2 className="size-4" aria-hidden="true" />
                  Eliminar definitivamente
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={archiveDialog.selectedQuote !== null}
        onOpenChange={(open) => {
          if (!open) closeArchiveConfirmation();
        }}
      >
        <AlertDialogContent
          onEscapeKeyDown={(event) => {
            if (isArchivingQuote) event.preventDefault();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-foreground">
              <Archive className="size-5 shrink-0 text-primary" aria-hidden="true" />
              ¿Archivar esta cotización?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {archiveDialog.selectedQuote ? (
                  <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-foreground">
                    <p className="font-mono text-xs font-semibold text-primary">
                      {archiveDialog.selectedQuote.folio}
                    </p>
                    <p className="mt-0.5 break-words text-sm font-medium text-foreground">
                      {archiveDialog.selectedQuote.project_name}
                    </p>
                  </div>
                ) : null}
                <p>
                  La cotización dejará de aparecer en las cotizaciones activas y en los selectores
                  de nuevos pedidos, pero conservará intacto su historial y podrás restaurarla en
                  cualquier momento.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isArchivingQuote}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={isArchivingQuote || !archiveDialog.selectedQuote}
              aria-busy={isArchivingQuote}
              onClick={(event) => {
                event.preventDefault();
                confirmArchiveQuote();
              }}
            >
              {isArchivingQuote ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Archivando…
                </>
              ) : (
                <>
                  <Archive className="size-4" aria-hidden="true" />
                  Archivar cotización
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={restoreDialog.selectedQuote !== null}
        onOpenChange={(open) => {
          if (!open) closeRestoreConfirmation();
        }}
      >
        <AlertDialogContent
          onEscapeKeyDown={(event) => {
            if (isRestoringQuote) event.preventDefault();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-foreground">
              <ArchiveRestore className="size-5 shrink-0 text-primary" aria-hidden="true" />
              ¿Restaurar esta cotización a activas?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {restoreDialog.selectedQuote ? (
                  <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-foreground">
                    <p className="font-mono text-xs font-semibold text-primary">
                      {restoreDialog.selectedQuote.folio}
                    </p>
                    <p className="mt-0.5 break-words text-sm font-medium text-foreground">
                      {restoreDialog.selectedQuote.project_name}
                    </p>
                  </div>
                ) : null}
                <p>
                  La cotización volverá a estar disponible en cotizaciones activas. Si ya estuvo
                  vinculada a pedidos anteriores, los snapshots históricos de esos pedidos jamás se
                  modificarán.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isRestoringQuote}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={isRestoringQuote || !restoreDialog.selectedQuote}
              aria-busy={isRestoringQuote}
              onClick={(event) => {
                event.preventDefault();
                confirmRestoreQuote();
              }}
            >
              {isRestoringQuote ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Restaurando…
                </>
              ) : (
                <>
                  <ArchiveRestore className="size-4" aria-hidden="true" />
                  Restaurar cotización
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingLeaveAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeaveAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Descartar los cambios sin guardar?</AlertDialogTitle>
            <AlertDialogDescription>
              Los cambios realizados en esta cotización se perderán si continúas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Seguir editando</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              className={buttonVariants({ variant: "destructive" })}
              onClick={(event) => {
                event.preventDefault();
                confirmDiscardChanges();
              }}
            >
              Descartar cambios
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PublishQuoteDialog
        quote={publishQuote}
        catalogProducts={catalog.data?.products ?? []}
        onClose={() => setPublishQuote(null)}
        onPublished={({ quoteId, productId, slug }) => {
          if (saved && saved.id === quoteId) {
            setSaved({
              ...saved,
              published_product_id: productId,
              published_product_slug: slug,
            });
          }
        }}
      />

      <QuotePrint quote={printQuote} onClose={() => setPrintQuote(null)} />
    </div>
  );
}

function ComponentRow({
  item,
  readOnly = false,
  update,
  remove,
}: {
  item: QuoteItem;
  readOnly?: boolean;
  update: (key: string, patch: Partial<QuoteItem>) => void;
  remove: (key: string) => void;
}) {
  return (
    <div className="mt-3 space-y-3">
      <p className="break-words text-sm font-medium">{item.name}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-20 space-y-1">
          <Label className="text-xs text-muted-foreground" htmlFor={`qty-${item.key}`}>
            Cantidad
          </Label>
          <Input
            id={`qty-${item.key}`}
            type="number"
            min={1}
            max={100}
            disabled={readOnly}
            value={item.quantity}
            onChange={(e) => update(item.key, { quantity: Number(e.target.value) })}
          />
        </div>
        <div className="w-36 space-y-1">
          <Label className="text-xs text-muted-foreground" htmlFor={`cost-${item.key}`}>
            Costo unitario con IVA
          </Label>
          <Input
            id={`cost-${item.key}`}
            type="number"
            min={0}
            max={9999999}
            step="0.01"
            disabled={readOnly}
            value={item.unit_cost}
            onChange={(e) => update(item.key, { unit_cost: Number(e.target.value) })}
          />
        </div>
        <span className="mb-2 ml-auto text-sm font-semibold">
          {quoteMoney(item.unit_cost * item.quantity)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          title={readOnly ? "Cotización archivada en modo de solo lectura" : "Quitar componente"}
          aria-label={`Quitar ${item.name}`}
          disabled={readOnly}
          onClick={() => remove(item.key)}
        >
          <Trash2
            className={`size-4 ${readOnly ? "text-muted-foreground/50" : "text-destructive"}`}
          />
        </Button>
      </div>
    </div>
  );
}