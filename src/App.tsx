import React, { useState, useEffect, useMemo, useRef } from "react";
import { downloadSelectedPhotos } from "./lib/downloadSelectedPhotos";
import { Session } from "@supabase/supabase-js";
import {
  PantItem,
  FilterType,
  AnalysisFilterType,
  GenerationFilterType,
  ArticleNumberFilterType,
  MeasurementsFilterType,
  ExpenseItem,
  SaleStatus,
  PantImage,
  VintedDraftData,
} from "./types";
import {
  createVintedDraftFromPant,
  keepExistingVintedDraftFields,
  loadVintedDraftsFromStorage,
  saveVintedDraftToStorage,
  saveVintedDraftsToStorage,
  deleteVintedDraftFromStorage,
  isPantEligibleForVintedDraft,
  setupVintedExtensionBridge,
} from "./lib/vintedDraftUtils";
import { DEFAULT_VINTED_PROMPT } from "./lib/defaultPrompt";
import { exportPantsAsJson, exportPantsAsCsv, parseImportedJson } from "./lib/exportUtils";
import {
  supabase,
  fetchPantsFromSupabase,
  savePantToSupabase,
  deletePantFromSupabase,
  fetchExpensesFromSupabase,
  saveExpenseToSupabase,
  deleteExpenseFromSupabase,
} from "./lib/supabase";
import {
  savePantToDB,
  saveMultiplePantsToDB,
  deletePantFromDB,
  clearAllPantsFromDB,
} from "./lib/indexedDb";
import {
  formatTitleWithArticleNumber,
  appendKeywordsToDescription,
} from "./lib/titleUtils";
import { sortPantsByArticleNumber, isValidArticleNumber } from "./lib/articleNumberUtils";
import { generatePantFitpic, fitpicVariationForPant, type FitpicGenerationOptions } from "./lib/fitpic";
import { SALE_STATUS_OPTIONS, getSaleStatusLabel } from "./lib/saleStatus";
import { planBulkSaleStatusChange, type BulkStatusScope } from "./lib/bulkSaleStatus";
import { isPantMissingMeasurements } from "./lib/measurementUtils";
import { Auth } from "./components/Auth";
import { Header } from "./components/Header";
import { FilterBar } from "./components/FilterBar";
import { PantCard } from "./components/PantCard";
import { SettingsModal } from "./components/SettingsModal";
import { AddMultipleModal } from "./components/AddMultipleModal";
import { BulkUploadModal } from "./components/BulkUploadModal";
import { ConfirmModal } from "./components/ConfirmModal";
import { StatsModal } from "./components/StatsModal";
import { ExpenseModal } from "./components/ExpenseModal";
import { SoldModal } from "./components/SoldModal";
import { BatchSelectionModal } from "./components/BatchSelectionModal";
import { VintedDraftsModal } from "./components/VintedDraftsModal";
import { ListingsWorkspace } from "./components/ListingsWorkspace";
import {
  Plus,
  Sparkles,
  AlertCircle,
  RefreshCw,
  Loader2,
  StopCircle,
  CheckSquare,
  Download,
  X,
} from "lucide-react";

const MAX_PANTS_LIMIT = 100;
const PROMPT_STORAGE_KEY = "sascha_vinted_custom_prompt";
const DARK_MODE_STORAGE_KEY = "sascha_vinted_dark_mode";

/**
 * Calculates next numeric pant number (highest current + 1)
 */
function getNextNumber(currentPants: PantItem[]): number {
  if (currentPants.length === 0) return 1;
  const max = Math.max(...currentPants.map((p) => p.number || 0));
  return max + 1;
}

export default function App() {
  // Supabase Auth session state
  const [session, setSession] = useState<Session | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);

  // App data state
  const [pants, setPants] = useState<PantItem[]>([]);
  const [fitpicBusyIds, setFitpicBusyIds] = useState<string[]>([]);
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [vintedDrafts, setVintedDrafts] = useState<VintedDraftData[]>([]);
  const [customPrompt, setCustomPrompt] = useState<string>(DEFAULT_VINTED_PROMPT);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);

  // UI Filter & Search states
  const [filter, setFilter] = useState<FilterType>("all");
  const [analysisFilter, setAnalysisFilter] = useState<AnalysisFilterType>("all");
  const [generationFilter, setGenerationFilter] = useState<GenerationFilterType>("all");
  const [articleNumberFilter, setArticleNumberFilter] = useState<ArticleNumberFilterType>("all");
  const [measurementsFilter, setMeasurementsFilter] = useState<MeasurementsFilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [articleNumberSearchQuery, setArticleNumberSearchQuery] = useState("");
  const [editingArticleNumberPantId, setEditingArticleNumberPantId] = useState<string | null>(null);

  // Selection state (UI-only, resets on reload)
  const [photoZipBusy, setPhotoZipBusy] = useState(false);
  const [selectedPantIds, setSelectedPantIds] = useState<Set<string>>(new Set());
  const [bulkStatusScope, setBulkStatusScope] = useState<BulkStatusScope>("visible");
  const [bulkStatusTarget, setBulkStatusTarget] = useState<Exclude<SaleStatus,"sold">>("draft");
  const [bulkStatusBusy, setBulkStatusBusy] = useState(false);
  const [bulkStatusProgress, setBulkStatusProgress] = useState<{done:number;total:number}|null>(null);

  // Modal states
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isExpensesOpen, setIsExpensesOpen] = useState(false);
  const [isAddMultipleOpen, setIsAddMultipleOpen] = useState(false);
  const [isBulkUploadOpen, setIsBulkUploadOpen] = useState(false);
  const [isDeleteProjectOpen, setIsDeleteProjectOpen] = useState(false);
  const [isVintedDraftsOpen, setIsVintedDraftsOpen] = useState(false);
  const [pantToDeleteId, setPantToDeleteId] = useState<string | null>(null);
  const [pantForSaleModalId, setPantForSaleModalId] = useState<string | null>(null);

  // Toast notifications
  const [toastMessage, setToastMessage] = useState<{
    text: string;
    type: "info" | "success" | "error";
  } | null>(null);

  // Batch analysis state
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchActiveCount, setBatchActiveCount] = useState(0);
  const [batchProgress, setBatchProgress] = useState<{
    totalToProcess: number;
    completed: number;
    skippedNoArtNr: number;
    skippedNoImages: number;
    pendingCount: number;
    isStopping: boolean;
  } | null>(null);
  const stopBatchRef = useRef(false);

  const showToast = (
    text: string,
    type: "info" | "success" | "error" = "info"
  ) => {
    setToastMessage({ text, type });
    setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  };

  // Initialize Vinted Browser Extension bridge on app mount
  useEffect(() => {
    const cleanup = setupVintedExtensionBridge();
    return () => {
      cleanup();
    };
  }, []);

  // 1. Initial Auth Session check & subscription
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setLoadingSession(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setLoadingSession(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // 2. Load preferences & saved prompt from localStorage
  useEffect(() => {
    const savedPrompt = localStorage.getItem(PROMPT_STORAGE_KEY);
    if (savedPrompt) setCustomPrompt(savedPrompt);

    loadVintedDraftsFromStorage().then((loadedDrafts) => {
      setVintedDrafts(loadedDrafts);
    });

    const savedDarkMode = localStorage.getItem(DARK_MODE_STORAGE_KEY);
    if (savedDarkMode !== null) {
      const isDark = savedDarkMode === "true";
      setIsDarkMode(isDark);
      if (isDark) {
        document.documentElement.classList.add("dark");
      } else {
        document.documentElement.classList.remove("dark");
      }
    } else {
      if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
        setIsDarkMode(true);
        document.documentElement.classList.add("dark");
      }
    }
  }, []);

  // 3. Load user pants and expenses from Supabase on session
  useEffect(() => {
    if (!session?.user?.id) {
      setPants([]);
      setExpenses([]);
      return;
    }

    const userId = session.user.id;
    let isCancelled = false;

    async function loadData() {
      setIsSyncing(true);
      try {
        const [fetchedPants, fetchedExpenses] = await Promise.all([
          fetchPantsFromSupabase(userId),
          fetchExpensesFromSupabase(userId),
        ]);

        if (!isCancelled) {
          setPants(fetchedPants);
          setExpenses(fetchedExpenses);
          saveMultiplePantsToDB(fetchedPants).catch((err) =>
            console.warn("Failed saving pants to IndexedDB:", err)
          );
        }
      } catch (err) {
        console.error("Error loading data from Supabase:", err);
        if (!isCancelled) {
          showToast("Fehler beim Laden der Daten aus Supabase.", "error");
        }
      } finally {
        if (!isCancelled) {
          setIsSyncing(false);
        }
      }
    }

    loadData();

    return () => {
      isCancelled = true;
    };
  }, [session?.user?.id]);

  // Dark Mode Toggle
  const handleToggleDarkMode = () => {
    const newMode = !isDarkMode;
    setIsDarkMode(newMode);
    localStorage.setItem(DARK_MODE_STORAGE_KEY, String(newMode));
    if (newMode) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  };

  // Vinted Draft Handlers
  const handleUpdateVintedDraft = async (updatedDraft: VintedDraftData) => {
    setVintedDrafts((prev) =>
      prev.map((d) => (d.id === updatedDraft.id ? updatedDraft : d))
    );
    await saveVintedDraftToStorage(updatedDraft);
  };

  const handleRemoveVintedDraft = async (draftId: string) => {
    setVintedDrafts((prev) => prev.filter((d) => d.id !== draftId));
    await deleteVintedDraftFromStorage(draftId);
    showToast("Vinted-Entwurf aus der Warteschlange entfernt.", "info");
  };

  const handlePrepareSingleVintedDraft = async (pant: PantItem) => {
    if (!isPantEligibleForVintedDraft(pant)) {
      showToast(
        "Diese Hose ist nicht für einen Vinted-Entwurf bereit (Ergebnis oder Fotos fehlen).",
        "error"
      );
      return;
    }

    const existing = vintedDrafts.find((d) => d.pantId === pant.id);
    const generated = createVintedDraftFromPant(pant, existing?.id);
    const draft = generated ? keepExistingVintedDraftFields(generated, existing) : null;
    if (!draft) {
      showToast("Vinted-Entwurf konnte nicht erstellt werden.", "error");
      return;
    }

    setVintedDrafts((prev) => {
      const existsIndex = prev.findIndex((d) => d.id === draft.id || d.pantId === draft.pantId);
      let next: VintedDraftData[];
      if (existsIndex >= 0) {
        next = [...prev];
        next[existsIndex] = draft;
      } else {
        next = [draft, ...prev];
      }
      return next;
    });
    await saveVintedDraftToStorage(draft);

    showToast(`Vinted-Entwurf für Hose #${pant.number} vorbereitet!`, "success");
  };

  const handlePrepareMultipleVintedDrafts = () => {
    const selectedPants = pants.filter((p) => selectedPantIds.has(p.id));
    if (selectedPants.length === 0) {
      showToast("Keine Hosen ausgewählt.", "info");
      return;
    }

    let createdCount = 0;
    let skippedCount = 0;
    const newDraftsMap = new Map(vintedDrafts.map((d) => [d.pantId, d]));

    for (const pant of selectedPants) {
      if (isPantEligibleForVintedDraft(pant)) {
        const existing = newDraftsMap.get(pant.id);
        const generated = createVintedDraftFromPant(pant, existing?.id);
        const draft = generated ? keepExistingVintedDraftFields(generated, existing) : null;
        if (draft) {
          newDraftsMap.set(pant.id, draft);
          createdCount++;
        } else {
          skippedCount++;
        }
      } else {
        skippedCount++;
      }
    }

    const updatedDraftsList = Array.from(newDraftsMap.values());
    setVintedDrafts(updatedDraftsList);
    saveVintedDraftsToStorage(updatedDraftsList);

    if (createdCount > 0) {
      let msg = `${createdCount} ${
        createdCount === 1 ? "Vinted-Entwurf" : "Vinted-Entwürfe"
      } vorbereitet!`;
      if (skippedCount > 0) {
        msg += ` (${skippedCount} ungültige Hosen übersprungen)`;
      }
      showToast(msg, "success");
    } else {
      showToast(
        "Keine der ausgewählten Hosen war bereit für einen Vinted-Entwurf (nicht generiert oder ohne Bilder).",
        "error"
      );
    }
  };

  // New listings workspace uses the same Vinted draft storage as the
  // existing Studio and extension. Apply the entire selection atomically,
  // avoiding stale React state when preparing dozens of jeans at once.
  const handlePrepareListingsDrafts = async (items: PantItem[]) => {
    const byPant = new Map(vintedDrafts.map(d => [d.pantId,d]));
    let added=0,skipped=0;
    for(const item of items){
      if(!isPantEligibleForVintedDraft(item)){skipped++;continue;}
      const previous=byPant.get(item.id);
      const made=createVintedDraftFromPant(item,previous?.id);
      const result=made?keepExistingVintedDraftFields(made,previous):null;
      if(!result){skipped++;continue;}
      byPant.set(item.id,result);
      added++;
    }
    if(!added){showToast("Keine fertig generierten Artikel mit Fotos ausgewählt.","error");return;}
    const next=[...byPant.values()];
    await saveVintedDraftsToStorage(next);
    setVintedDrafts(next);
    showToast(added+" Vinted-Entwürfe vorbereitet"+(skipped?" ("+skipped+" übersprungen)":"")+".","success");
  };

  // Prompt Save
  const handleSavePrompt = (newPrompt: string) => {
    setCustomPrompt(newPrompt);
    localStorage.setItem(PROMPT_STORAGE_KEY, newPrompt);
    showToast("Vinted-Prompt erfolgreich gespeichert!", "success");
  };

  // Logout
  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
      setSession(null);
      setPants([]);
      setExpenses([]);
      showToast("Erfolgreich abgemeldet.", "info");
    } catch (err) {
      console.error("Logout error:", err);
    }
  };

  // Single Pant Update Helper (Updates Local State + Saves to Supabase)
  const handleUpdatePant = async (updatedPant: PantItem) => {
    if (!session?.user?.id) return;
    const userId = session.user.id;

    // Optimistic UI update
    setPants((prev) =>
      prev.map((p) => (p.id === updatedPant.id ? updatedPant : p))
    );

    try {
      const saved = await savePantToSupabase(userId, updatedPant);
      setPants((prev) =>
        prev.map((p) => (p.id === saved.id ? saved : p))
      );
      savePantToDB(saved).catch((err) =>
        console.warn("Failed saving pant to IndexedDB:", err)
      );
    } catch (err) {
      console.error("Failed to save pant to Supabase:", err);
      showToast("Fehler beim Speichern in Supabase.", "error");
    }
  };

  // Add Single Pant
  const handleAddNewPant = async () => {
    if (!session?.user?.id) return;
    if (pants.length >= MAX_PANTS_LIMIT) {
      showToast(`Maximales Limit von ${MAX_PANTS_LIMIT} Hosen erreicht.`, "error");
      return;
    }

    const userId = session.user.id;
    const newPant: PantItem = {
      id: `pant_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      number: getNextNumber(pants),
      artikelnummer: "",
      images: [],
      measurements: {
        waist: "",
        totalLength: "",
        inseam: "",
        legOpening: "",
        thighWidth: "",
      },
      customNotes: "",
      status: "waiting",
      saleStatus: "draft",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    setPants((prev) => [newPant, ...prev]);

    try {
      const saved = await savePantToSupabase(userId, newPant);
      setPants((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
      savePantToDB(saved).catch((err) =>
        console.warn("Failed saving new pant to IndexedDB:", err)
      );
      showToast(`Hose #${saved.number} angelegt.`, "success");
    } catch (err) {
      console.error("Failed to add new pant to Supabase:", err);
      showToast("Fehler beim Anlegen der Hose.", "error");
    }
  };

  // Add Multiple Pants
  const handleAddMultiple = async (countToAdd: number) => {
    if (!session?.user?.id) return;
    const availableSlots = MAX_PANTS_LIMIT - pants.length;
    const toAdd = Math.min(countToAdd, availableSlots);

    if (toAdd <= 0) {
      showToast(`Maximales Limit von ${MAX_PANTS_LIMIT} Hosen erreicht.`, "error");
      return;
    }

    const userId = session.user.id;
    let currentMax = getNextNumber(pants) - 1;
    const newItems: PantItem[] = [];

    for (let i = 0; i < toAdd; i++) {
      currentMax += 1;
      newItems.push({
        id: `pant_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}`,
        number: currentMax,
        artikelnummer: "",
        images: [],
        measurements: {
          waist: "",
          totalLength: "",
          inseam: "",
          legOpening: "",
          thighWidth: "",
        },
        customNotes: "",
        status: "waiting",
        saleStatus: "draft",
        createdAt: Date.now() + i,
        updatedAt: Date.now() + i,
      });
    }

    setPants((prev) => [...newItems, ...prev]);

    try {
      setIsSyncing(true);
      const savedItems: PantItem[] = [];
      for (const item of newItems) {
        const saved = await savePantToSupabase(userId, item);
        savedItems.push(saved);
      }
      saveMultiplePantsToDB(savedItems).catch((err) =>
        console.warn("Failed saving multiple pants to IndexedDB:", err)
      );
      showToast(`${toAdd} Hosen erfolgreich angelegt!`, "success");
    } catch (err) {
      console.error("Failed adding multiple pants to Supabase:", err);
      showToast("Fehler beim Speichern der Hosen in Supabase.", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  // Create Pants from Bulk Photo Upload Groups
  const handleCreatePantsFromGroups = async (
    groupsToAdd: PantImage[][]
  ): Promise<{ added: number; skipped: number }> => {
    if (!session?.user?.id || groupsToAdd.length === 0) {
      return { added: 0, skipped: groupsToAdd.length };
    }
    const userId = session.user.id;

    let currentMax = getNextNumber(pants) - 1;
    const newItems: PantItem[] = groupsToAdd.map((imgs, i) => {
      currentMax += 1;
      return {
        id: `pant_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}`,
        number: currentMax,
        artikelnummer: "",
        images: imgs.slice(0, 5),
        measurements: {
          waist: "",
          totalLength: "",
          inseam: "",
          legOpening: "",
          thighWidth: "",
        },
        customNotes: "",
        status: "waiting",
        saleStatus: "draft",
        createdAt: Date.now() + i,
        updatedAt: Date.now() + i,
      };
    });

    setPants((prev) => [...newItems, ...prev]);

    try {
      setIsSyncing(true);
      const savedItems = await Promise.all(
        newItems.map((item) => savePantToSupabase(userId, item))
      );
      setPants((prev) => {
        const savedMap = new Map(savedItems.map((s) => [s.id, s]));
        return prev.map((p) => savedMap.get(p.id) || p);
      });
      saveMultiplePantsToDB(savedItems).catch((err) =>
        console.warn("Failed saving bulk pants to IndexedDB:", err)
      );
      showToast(`${groupsToAdd.length} Hosen mit Fotos angelegt!`, "success");
      return { added: groupsToAdd.length, skipped: 0 };
    } catch (err) {
      console.error("Error creating bulk pants in Supabase:", err);
      showToast("Fehler beim Erstellen der Sammel-Hosen in Supabase.", "error");
      return { added: 0, skipped: groupsToAdd.length };
    } finally {
      setIsSyncing(false);
    }
  };

  // Duplicate Pant
  const handleDuplicatePant = async (pant: PantItem) => {
    if (!session?.user?.id) return;
    if (pants.length >= MAX_PANTS_LIMIT) {
      showToast(`Maximales Limit von ${MAX_PANTS_LIMIT} Hosen erreicht.`, "error");
      return;
    }

    const userId = session.user.id;
    const duplicatedPant: PantItem = {
      id: `pant_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      number: getNextNumber(pants),
      artikelnummer: "",
      images: [], // Explicitly no photos
      measurements: { ...pant.measurements },
      customNotes: pant.customNotes || "",
      status: "waiting",
      saleStatus: "draft",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    setPants((prev) => [duplicatedPant, ...prev]);

    try {
      const saved = await savePantToSupabase(userId, duplicatedPant);
      setPants((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
      savePantToDB(saved).catch((err) =>
        console.warn("Failed saving duplicated pant to IndexedDB:", err)
      );
      showToast(`Hose #${duplicatedPant.number} dupliziert!`, "success");
    } catch (err) {
      console.error("Failed to save duplicated pant to Supabase:", err);
      showToast("Fehler beim Duplizieren der Hose.", "error");
    }
  };

  // Selection Handlers
  const handleToggleSelectPant = (id: string) => {
    setSelectedPantIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleDeselectAllVisible = () => {
    const visibleSet = new Set(filteredPants.map((p) => p.id));
    setSelectedPantIds((prev) => {
      const next = new Set(prev);
      visibleSet.forEach((id) => next.delete(id));
      return next;
    });
  };

  const handleDeselectAll = () => {
    setSelectedPantIds(new Set());
  };

  // Delete Single Pant
  const handleDeletePant = async (pantId: string) => {
    if (!session?.user?.id) return;
    const userId = session.user.id;

    const target = pants.find((p) => p.id === pantId);
    setPants((prev) => prev.filter((p) => p.id !== pantId));
    setSelectedPantIds((prev) => {
      const next = new Set(prev);
      next.delete(pantId);
      return next;
    });

    try {
      await deletePantFromSupabase(userId, pantId, target?.images);
      deletePantFromDB(pantId).catch((err) =>
        console.warn("Failed deleting pant from IndexedDB:", err)
      );
      showToast("Hose gelöscht.", "info");
    } catch (err) {
      console.error("Error deleting pant from Supabase:", err);
      showToast("Fehler beim Löschen der Hose in Supabase.", "error");
    }
  };

  // Delete Entire Project
  const handleConfirmDeleteProject = async () => {
    if (!session?.user?.id) return;
    const userId = session.user.id;

    try {
      setIsSyncing(true);
      for (const p of pants) {
        await deletePantFromSupabase(userId, p.id, p.images);
      }
      for (const e of expenses) {
        await deleteExpenseFromSupabase(userId, e.id);
      }
      setPants([]);
      setExpenses([]);
      clearAllPantsFromDB().catch((err) =>
        console.warn("Failed clearing pants in IndexedDB:", err)
      );
      setIsDeleteProjectOpen(false);
      showToast("Gesamtes Projekt gelöscht.", "info");
    } catch (err) {
      console.error("Error deleting project in Supabase:", err);
      showToast("Fehler beim Löschen des Projekts.", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  // Expenses management
  const handleSaveExpense = async (expense: ExpenseItem) => {
    if (!session?.user?.id) return;
    const userId = session.user.id;

    setExpenses((prev) => {
      const exists = prev.some((e) => e.id === expense.id);
      if (exists) {
        return prev.map((e) => (e.id === expense.id ? expense : e));
      }
      return [expense, ...prev];
    });

    try {
      await saveExpenseToSupabase(userId, expense);
      showToast("Ausgabe gespeichert.", "success");
    } catch (err) {
      console.error("Error saving expense to Supabase:", err);
      showToast("Fehler beim Speichern der Ausgabe.", "error");
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    if (!session?.user?.id) return;
    const userId = session.user.id;

    setExpenses((prev) => prev.filter((e) => e.id !== expenseId));

    try {
      await deleteExpenseFromSupabase(userId, expenseId);
      showToast("Ausgabe gelöscht.", "info");
    } catch (err) {
      console.error("Error deleting expense from Supabase:", err);
      showToast("Fehler beim Löschen der Ausgabe.", "error");
    }
  };

  // Sale status changes
  const handleSaleStatusChange = async (targetPant: PantItem, newStatus: SaleStatus) => {
    if (newStatus === "sold" && targetPant.saleStatus !== "sold") {
      setPantForSaleModalId(targetPant.id);
      return;
    }

    const updated: PantItem = {
      ...targetPant,
      saleStatus: newStatus,
      uploadedAt:
        newStatus === "uploaded" && !targetPant.uploadedAt
          ? Date.now()
          : targetPant.uploadedAt,
      updatedAt: Date.now(),
    };
    await handleUpdatePant(updated);
  };

  const handleSaveSale = async (price: number, date: string) => {
    if (!pantForSaleModalId) return;
    const targetPant = pants.find((p) => p.id === pantForSaleModalId);
    if (!targetPant) return;

    const updated: PantItem = {
      ...targetPant,
      saleStatus: "sold",
      salePrice: price,
      saleDate: date,
      soldAt: targetPant.soldAt || Date.now(),
      updatedAt: Date.now(),
    };

    setPantForSaleModalId(null);
    await handleUpdatePant(updated);
    showToast(`Hose #${targetPant.number} als verkauft markiert!`, "success");
  };

  // Collapse / Expand All
  const areAllCollapsed = useMemo(() => {
    if (pants.length === 0) return false;
    return pants.every((p) => p.isCollapsed);
  }, [pants]);

  const handleToggleCollapseAll = () => {
    const nextState = !areAllCollapsed;
    setPants((prev) =>
      prev.map((p) => ({
        ...p,
        isCollapsed: nextState,
      }))
    );
  };

  // Single Pant AI Analysis
  const analyzeSinglePant = async (
    targetPant: PantItem,
    promptToUse: string,
    createFitpic = false
  ): Promise<boolean> => {
    // A missing article number can be read from the fifth bag photo.
    if (!targetPant.artikelnummer?.trim() && targetPant.images.length !== 5) {
      showToast("Für automatische Artikelnummer bitte 5 Fotos hochladen (Tüte zuletzt).", "error");
      return false;
    }

    // Check photos
    if (targetPant.images.length === 0) {
      showToast("Bitte zuerst mindestens ein Foto hinzufügen.", "error");
      return false;
    }

    // Set status analyzing
    const analyzingPant: PantItem = {
      ...targetPant,
      status: "analyzing",
      errorMessage: undefined,
      updatedAt: Date.now(),
    };
    await handleUpdatePant(analyzingPant);

    try {
      // Build images payload for API
      const validPayloadImages = targetPant.images.map((img) => img.dataUrl);

      const response = await fetch("/api/analyze-pant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pantId: targetPant.id,
          number: targetPant.number,
          artikelnummer: targetPant.artikelnummer,
          images: validPayloadImages,
          measurements: targetPant.measurements,
          customNotes: targetPant.customNotes,
          customPrompt: promptToUse,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        const errMsg = data?.error || "Analyse fehlgeschlagen – erneut versuchen.";
        const failedPant: PantItem = {
          ...targetPant,
          status: "error",
          errorMessage: errMsg,
          updatedAt: Date.now(),
        };
        await handleUpdatePant(failedPant);
        return false;
      }

      // Preserve manually entered numbers; otherwise accept only validated bag OCR.
      const rawResult = data.data;
      const resolvedArticleNumber = targetPant.artikelnummer?.trim() || String(rawResult.artikelnummer || "").trim();
      if (!isValidArticleNumber(resolvedArticleNumber) && !targetPant.artikelnummer?.trim()) {
        showToast("Artikelnummer nicht eindeutig erkannt. Bitte manuell eintragen.", "error");
        await handleUpdatePant({ ...targetPant, status: "error", errorMessage: "Artikelnummer nicht lesbar.", updatedAt: Date.now() });
        return false;
      }
      const formattedTitle = formatTitleWithArticleNumber(
        rawResult.title || "",
        resolvedArticleNumber
      );
      const formattedDescription = appendKeywordsToDescription(
        rawResult.description || "",
        rawResult.keywords || []
      );

      const donePant: PantItem = {
        ...targetPant,
        artikelnummer: resolvedArticleNumber,
        status: "done",
        saleStatus: targetPant.saleStatus === "draft" ? "ready" : targetPant.saleStatus,
        errorMessage: undefined,
        result: {
          title: formattedTitle,
          description: formattedDescription,
          keywords: rawResult.keywords || [],
          detected: rawResult.detected || {
            brand: "",
            model: "",
            gender: "",
            size: "",
            color: "",
            fit: "",
            material: "",
          },
          pricing: rawResult.pricing,
        },
        updatedAt: Date.now(),
      };

      // A fitpic is a separate illustration; it does not count towards the
      // five original photos or interfere with article-number recognition.
      let completedPant = donePant;
      if (createFitpic) {
        try {
          const generated = await generatePantFitpic(donePant, session?.access_token || "");
          completedPant = {
            ...donePant,
            fitpic: generated.fitpic,
            fitpicApproved: false,
            fitpicVariation: generated.variation,
            fitpicError: undefined,
          };
        } catch (error: any) {
          completedPant = {
            ...donePant,
            fitpicVariation: fitpicVariationForPant(donePant),
            fitpicError: error?.message || "Fitpic konnte nicht erstellt werden.",
          };
          console.warn("Fitpic generation failed; listing still completed:", error);
        }
      }
      await handleUpdatePant(completedPant);
      return true;
    } catch (err: any) {
      console.error("Client side pant analysis exception:", err);
      const failedPant: PantItem = {
        ...targetPant,
        status: "error",
        errorMessage: "Netzwerkfehler bei der Kommunikation mit dem Server.",
        updatedAt: Date.now(),
      };
      await handleUpdatePant(failedPant);
      return false;
    }
  };

  // Card trigger handler for single analysis
  const handleAnalyzeFromCard = async (pant: PantItem) => {
    if (isBatchRunning) return;
    // The normal listing button should not silently incur paid FLUX
    // generations without review of front/back and inventory photos.
    // The explicit Fitpic button handles FLUX cost confirmation.
    const success = await analyzeSinglePant(pant, customPrompt, false);
    if (success) {
      showToast(`Anzeige für Hose #${pant.number} fertiggestellt!`, "success");
    }
  };

  const handleGenerateFitpic = async (pant: PantItem, options:FitpicGenerationOptions) => {
    if (fitpicBusyIds.includes(pant.id)) return;
    setFitpicBusyIds((prev) => [...prev, pant.id]);
    try {
      const generated = await generatePantFitpic(pant, session?.access_token || "", options);
      await handleUpdatePant({
        ...pant,
        fitpic: generated.fitpic,
        fitpicApproved: false,
        fitpicVariation: generated.variation,
        fitpicError: undefined,
      });
      showToast(`Fitpic für Hose #${pant.number} erstellt!`, "success");
    } catch (error: any) {
      const message = error?.message || "Fitpic konnte nicht erstellt werden.";
      await handleUpdatePant({ ...pant, fitpicVariation: fitpicVariationForPant(pant), fitpicError: message });
      showToast(message, "error");
    } finally {
      setFitpicBusyIds((prev) => prev.filter((id) => id !== pant.id));
    }
  };

  // Export handlers
  const handleExportJson = () => {
    exportPantsAsJson(pants);
    showToast("Projekt als JSON exportiert.", "success");
  };

  const handleExportCsv = (items: PantItem[]) => {
    if (!items.length) { showToast("Keine Hosen im aktuellen Filter.", "error"); return; }
    exportPantsAsCsv(items);
    showToast(`CSV mit ${items.length} Hosen exportiert.`, "success");
  };

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const importedPants = parseImportedJson(text);
      if (importedPants.length > 0) {
        if (session?.user?.id) {
          setIsSyncing(true);
          for (const item of importedPants) {
            await savePantToSupabase(session.user.id, item);
          }
        }
        setPants(importedPants);
        showToast(`${importedPants.length} Hosen erfolgreich importiert!`, "success");
      } else {
        showToast("Keine gültigen Hosen im JSON gefunden.", "error");
      }
    } catch (err: any) {
      console.error("JSON Import Error:", err);
      showToast("Fehler beim Importieren der JSON-Datei.", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  // Status counts for filters
  const counts = useMemo(() => {
    const res: Record<FilterType, number> = {
      all: pants.length,
      draft: 0,
      ready: 0,
      uploaded: 0,
      sold: 0,
      archived: 0,
    };
    for (const p of pants) {
      const st = p.saleStatus || "draft";
      if (res[st] !== undefined) {
        res[st]++;
      }
    }
    return res;
  }, [pants]);

  const analysisCounts = useMemo(() => {
    const res: Record<AnalysisFilterType, number> = {
      all: pants.length,
      waiting: 0,
      done: 0,
      error: 0,
    };
    for (const p of pants) {
      const st = p.status === "analyzing" ? "waiting" : p.status;
      if (res[st] !== undefined) {
        res[st]++;
      }
    }
    return res;
  }, [pants]);

  const generationCounts = useMemo(() => {
    let generated = 0;
    let notGenerated = 0;
    for (const p of pants) {
      if (p.status === "done" && p.result) {
        generated++;
      } else {
        notGenerated++;
      }
    }
    return {
      all: pants.length,
      generated,
      not_generated: notGenerated,
    };
  }, [pants]);

  const articleNumberCounts = useMemo(() => {
    let missing = 0;
    let digit1 = 0;
    let digit2 = 0;
    let digit3Plus = 0;
    for (const p of pants) {
      const trimmed = p.artikelnummer?.trim() || "";
      if (!trimmed) {
        missing++;
      } else if (/^\d+$/.test(trimmed)) {
        const val = parseInt(trimmed, 10);
        if (val >= 0 && val <= 9) {
          digit1++;
        } else if (val >= 10 && val <= 99) {
          digit2++;
        } else if (val >= 100) {
          digit3Plus++;
        }
      }
    }
    return {
      all: pants.length,
      missing,
      digit_1: digit1,
      digit_2: digit2,
      digit_3_plus: digit3Plus,
    };
  }, [pants]);

  const measurementsCounts = useMemo(() => {
    let missing = 0;
    for (const p of pants) {
      if (isPantMissingMeasurements(p)) {
        missing++;
      }
    }
    return {
      all: pants.length,
      missing,
    };
  }, [pants]);

  // Filter & Search pipeline
  const filteredPants = useMemo(() => {
    let result = [...pants];

    // 1. Filter by Verkaufsstatus
    if (filter !== "all") {
      result = result.filter((p) => (p.saleStatus || "draft") === filter);
    }

    // 2. Filter by Analyse-Status
    if (analysisFilter !== "all") {
      result = result.filter((p) => {
        if (analysisFilter === "waiting") {
          return p.status === "waiting" || p.status === "analyzing";
        }
        return p.status === analysisFilter;
      });
    }

    // 3. Filter by Generation status
    if (generationFilter !== "all") {
      result = result.filter((p) => {
        const isGen = p.status === "done" && Boolean(p.result);
        return generationFilter === "generated" ? isGen : !isGen;
      });
    }

    // 4. Filter by Article Number status
    if (articleNumberFilter !== "all") {
      result = result.filter((p) => {
        const trimmed = p.artikelnummer?.trim() || "";
        if (articleNumberFilter === "missing") {
          return !trimmed || p.id === editingArticleNumberPantId;
        }
        if (!/^\d+$/.test(trimmed)) {
          return false;
        }
        const val = parseInt(trimmed, 10);
        if (articleNumberFilter === "digit_1") {
          return val >= 0 && val <= 9;
        }
        if (articleNumberFilter === "digit_2") {
          return val >= 10 && val <= 99;
        }
        if (articleNumberFilter === "digit_3_plus") {
          return val >= 100;
        }
        return true;
      });
    }

    // 5. Filter by Measurements status
    if (measurementsFilter !== "all") {
      result = result.filter((p) => {
        if (measurementsFilter === "missing") {
          return isPantMissingMeasurements(p);
        }
        return true;
      });
    }

    // 6. Article number search filter
    if (articleNumberSearchQuery.trim()) {
      const q = articleNumberSearchQuery.trim().toLowerCase();
      result = result.filter((p) => {
        const art = (p.artikelnummer || "").trim().toLowerCase();
        return art.includes(q);
      });
    }

    // 7. Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((p) => {
        const titleMatch = p.result?.title?.toLowerCase().includes(q);
        const brandMatch = p.result?.detected?.brand?.toLowerCase().includes(q);
        const notesMatch = p.customNotes?.toLowerCase().includes(q);
        const artNrMatch = p.artikelnummer?.toLowerCase().includes(q);
        const numberMatch = `hose #${p.number}`.includes(q) || `#${p.number}`.includes(q);
        return titleMatch || brandMatch || notesMatch || artNrMatch || numberMatch;
      });
    }

    // 8. Numeric sorting: if filter is "uploaded" or generationFilter is "generated", sort numerically by artikelnummer
    if (filter === "uploaded" || generationFilter === "generated") {
      return sortPantsByArticleNumber(result);
    }

    // Default sort: numerical by hose number descending (highest number first)
    return result.sort((a, b) => b.number - a.number);
  }, [pants, filter, analysisFilter, generationFilter, articleNumberFilter, measurementsFilter, searchQuery, articleNumberSearchQuery, editingArticleNumberPantId]);

  // Check if all currently visible/filtered pants are selected
  const areAllVisibleSelected = useMemo(() => {
    if (filteredPants.length === 0) return false;
    return filteredPants.every((p) => selectedPantIds.has(p.id));
  }, [filteredPants, selectedPantIds]);

  const handleSelectAllVisible = () => {
    const visibleIds = filteredPants.map((p) => p.id);
    setSelectedPantIds((prev) => {
      const next = new Set(prev);
      visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };

  // One deliberate, confirmed status action for the filtered category or
  // the explicit cross-filter selection. Save every item to Supabase, and
  // only display the new status after its server write succeeded.
  const handleBulkSaleStatusChange = async () => {
    if (bulkStatusBusy || !session?.user?.id || isBatchRunning) return;
    const userId = session.user.id;
    const visibleIds = new Set(filteredPants.map((pant) => pant.id));
    let planned: ReturnType<typeof planBulkSaleStatusChange>;
    try {
      planned = planBulkSaleStatusChange(pants, visibleIds, selectedPantIds,
        bulkStatusScope, bulkStatusTarget);
    } catch (e:any) {
      showToast(e?.message || "Statuswechsel nicht möglich.", "error");
      return;
    }
    if(planned.inScope===0) {
      showToast(bulkStatusScope==="selected"
        ? "Bitte zuerst Hosen auswählen."
        : "Keine Hosen im aktuellen Filter.", "info");
      return;
    }
    if(planned.updates.length===0) {
      showToast("Alle passenden Hosen haben diesen Status bereits oder sind verkauft.", "info");
      return;
    }
    const scopeText=bulkStatusScope==="visible"
      ? "mit den aktuell aktiven Filtern sichtbar"
      : "explizit ausgewählt (auch außerhalb der aktuellen Filter)";
    const extra=planned.skippedSold>0
      ? ` ${planned.skippedSold} verkaufte Hosen bleiben unverändert.` : "";
    if(!window.confirm(
      `${planned.updates.length} Hosen auf „${getSaleStatusLabel(bulkStatusTarget)}“ setzen?`+
      `\nBereich: ${scopeText}. ${planned.unchanged} bereits passend.${extra}`+
      "\nTitel, Fotos, Artikelnummern und Beschreibungen bleiben erhalten."+
      "\nDiese Änderung wird in deinem Sascha-AI-Konto gespeichert."
    ))return;

    setBulkStatusBusy(true);
    setBulkStatusProgress({done:0,total:planned.updates.length});
    const successfulIds:string[]=[];
    let failures=0;
    try {
      // Small batches avoid flooding Supabase with simultaneous full
      // garment-document upserts/storage operations.
      for(let i=0;i<planned.updates.length;i+=3) {
        const chunk=planned.updates.slice(i,i+3);
        const results=await Promise.allSettled(chunk.map(async updated=>{
          const saved=await savePantToSupabase(userId,updated);
          await savePantToDB(saved).catch(err=>{
            console.warn("Local backup failed for bulk status update:",err);
          });
          return saved;
        }));
        const savedPants:PantItem[]=[];
        results.forEach((r,idx)=>{
          if(r.status==="fulfilled") {
            savedPants.push(r.value);
            successfulIds.push(r.value.id);
          } else {
            failures++;
            console.error("Bulk status save failed for pant",chunk[idx].id,r.reason);
          }
        });
        if(savedPants.length) {
          const savedById=new Map(savedPants.map(p=>[p.id,p]));
          setPants(prev=>prev.map(p=>savedById.get(p.id)||p));
        }
        setBulkStatusProgress({done:Math.min(i+chunk.length,planned.updates.length),
          total:planned.updates.length});
      }
      if(successfulIds.length) {
        const doneIds=new Set(successfulIds);
        setSelectedPantIds(prev=>new Set([...prev].filter(id=>!doneIds.has(id))));
      }
      if(failures) {
        showToast(`${successfulIds.length} Hosen gespeichert, ${failures} fehlgeschlagen. Bitte erneut versuchen.`,"error");
      } else {
        showToast(`${successfulIds.length} Hosen nach „${getSaleStatusLabel(bulkStatusTarget)}“ verschoben.`,"success");
      }
    } finally {
      setBulkStatusBusy(false);
      setBulkStatusProgress(null);
    }
  };

  // Calculate batch modal pre-selection stats based on currently filtered pants
  const batchModalStats = useMemo(() => {
    const visiblePants = filteredPants;
    let skippedNoArtNr = 0;
    let skippedNoImages = 0;
    let alreadyGenerated = 0;
    let allCandidates = 0;
    let notGeneratedCandidates = 0;

    for (const p of visiblePants) {
      const hasImages = p.images.length > 0;
      const hasArtNr = Boolean(p.artikelnummer?.trim()) || p.images.length === 5;
      const isDone = p.status === "done" && Boolean(p.result);

      if (isDone) {
        alreadyGenerated++;
      }

      if (!hasImages) {
        skippedNoImages++;
      } else if (!hasArtNr) {
        skippedNoArtNr++;
      } else {
        allCandidates++;
        if (!isDone) {
          notGeneratedCandidates++;
        }
      }
    }

    const selectedCount = pants.filter((p) => selectedPantIds.has(p.id)).length;

    return {
      visiblePantsCount: visiblePants.length,
      allCandidatesCount: allCandidates,
      notGeneratedCandidatesCount: notGeneratedCandidates,
      selectedCandidatesCount: selectedCount,
      skippedNoArtNrCount: skippedNoArtNr,
      skippedNoImagesCount: skippedNoImages,
      alreadyGeneratedCount: alreadyGenerated,
    };
  }, [filteredPants, pants, selectedPantIds]);

  // Batch analysis engine with Concurrency Pool (max 3 simultaneously)
  const handleStartBatch = async (mode: "all" | "only_not_generated" | "selected") => {
    setIsBatchModalOpen(false);

    let targetPool: PantItem[] = [];
    if (mode === "selected") {
      targetPool = pants.filter((p) => selectedPantIds.has(p.id));
    } else {
      targetPool = filteredPants;
    }

    if (targetPool.length === 0) {
      showToast(
        mode === "selected"
          ? "Keine Hosen ausgewählt."
          : "Keine Hosen zur Generierung vorhanden.",
        "info"
      );
      return;
    }

    let skippedNoArtNr = 0;
    let skippedNoImages = 0;

    const candidates: PantItem[] = [];
    for (const p of targetPool) {
      const hasImages = p.images.length > 0;
      const hasArtNr = Boolean(p.artikelnummer?.trim());
      const isDone = p.status === "done" && Boolean(p.result);

      if (mode === "only_not_generated" && isDone) {
        continue;
      }

      if (!hasImages) {
        skippedNoImages++;
        continue;
      }

      if (!hasArtNr) {
        skippedNoArtNr++;
        continue;
      }

      candidates.push(p);
    }

    if (candidates.length === 0) {
      if (mode === "selected") {
        if (skippedNoArtNr > 0) {
          showToast(
            `${skippedNoArtNr} ${
              skippedNoArtNr === 1
                ? "ausgewählte Hose wurde übersprungen, weil die Artikelnummer fehlt."
                : "ausgewählte Hosen wurden übersprungen, weil die Artikelnummer fehlt."
            }`,
            "error"
          );
        } else if (skippedNoImages > 0) {
          showToast("Die ausgewählten Hosen besitzen keine Fotos.", "error");
        } else {
          showToast("Keine generierbaren Hosen ausgewählt.", "info");
        }
      } else {
        showToast(
          mode === "only_not_generated"
            ? "Keine ausstehenden Hosen zur Generierung im aktuellen Kontext."
            : "Keine generierbaren Hosen mit Fotos und Artikelnummer im aktuellen Kontext.",
          "info"
        );
      }
      return;
    }

    setIsBatchRunning(true);
    stopBatchRef.current = false;

    setBatchProgress({
      totalToProcess: candidates.length,
      completed: 0,
      skippedNoArtNr,
      skippedNoImages,
      pendingCount: candidates.length,
      isStopping: false,
    });

    if (mode === "selected" && skippedNoArtNr > 0) {
      showToast(
        `${skippedNoArtNr} ${
          skippedNoArtNr === 1
            ? "ausgewählte Hose wurde übersprungen, weil die Artikelnummer fehlt."
            : "ausgewählte Hosen wurden übersprungen, weil die Artikelnummer fehlt."
        }`,
        "info"
      );
    } else {
      showToast(
        `Generierung für ${candidates.length} ${
          candidates.length === 1 ? "Hose" : "Hosen"
        } gestartet...`,
        "info"
      );
    }

    const queue = [...candidates];
    let active = 0;
    let completedCount = 0;

    return new Promise<void>((resolve) => {
      const processNext = () => {
        if (active === 0 && (stopBatchRef.current || queue.length === 0)) {
          setIsBatchRunning(false);
          setBatchActiveCount(0);
          const wasStopped = stopBatchRef.current;

          if (completedCount > 0) {
            let msg = wasStopped
              ? `Generierung gestoppt. ${completedCount} Hosen wurden generiert.`
              : `${completedCount} ${
                  completedCount === 1 ? "Anzeige wurde" : "Anzeigen wurden"
                } erfolgreich generiert!`;

            if (skippedNoArtNr > 0) {
              msg += ` (${skippedNoArtNr} ohne Artikelnummer übersprungen)`;
            }

            showToast(msg, "success");
          } else if (wasStopped) {
            showToast("Batch-Generierung abgebrochen.", "info");
          } else if (skippedNoArtNr > 0) {
            showToast(
              `${skippedNoArtNr} ${
                skippedNoArtNr === 1
                  ? "ausgewählte Hose wurde übersprungen, weil die Artikelnummer fehlt."
                  : "ausgewählte Hosen wurden übersprungen, weil die Artikelnummer fehlt."
              }`,
              "error"
            );
          }

          setBatchProgress(null);
          resolve();
          return;
        }

        while (active < 3 && queue.length > 0 && !stopBatchRef.current) {
          const item = queue.shift()!;
          active++;
          setBatchActiveCount(active);

          analyzeSinglePant(item, customPrompt).then((success) => {
            if (success) completedCount++;
            active--;
            setBatchActiveCount(active);

            setBatchProgress((prev) => {
              if (!prev) return null;
              const nextCompleted = success ? prev.completed + 1 : prev.completed;
              const remainingQueue = queue.length + active;
              return {
                ...prev,
                completed: nextCompleted,
                pendingCount: remainingQueue,
              };
            });

            processNext();
          });
        }
      };

      processNext();
    });
  };

  const handleStopBatch = () => {
    stopBatchRef.current = true;
    setBatchProgress((prev) => (prev ? { ...prev, isStopping: true } : null));
    showToast("Generierung wird nach der aktuellen Hose gestoppt...", "info");
  };

  const analysisDoneCount = useMemo(() => {
    return pants.filter((p) => p.status === "done" && p.result).length;
  }, [pants]);

  const pantForSaleModal = useMemo(() => {
    return pants.find((p) => p.id === pantForSaleModalId);
  }, [pants, pantForSaleModalId]);

  // If loading session state from Supabase, display loader
  if (loadingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-100 dark:bg-stone-950 text-stone-800 dark:text-stone-100">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-stone-900 dark:text-stone-100" />
          <p className="text-sm font-semibold">Lade Anmeldesitzung...</p>
        </div>
      </div>
    );
  }

  // If not authenticated, render Auth screen (NO main app shown without login)
  if (!session) {
    return <Auth onSuccess={() => {}} />;
  }

  const isListingsView = typeof window !== "undefined" && window.location.pathname === "/listings";

  return (
    <div className="min-h-screen bg-stone-100 dark:bg-stone-950 text-stone-900 dark:text-stone-100 font-sans antialiased flex flex-col selection:bg-stone-900 selection:text-stone-100 dark:selection:bg-stone-100 dark:selection:text-stone-900 transition-colors">
      {isListingsView ? (
        <ListingsWorkspace
          pants={pants}
          drafts={vintedDrafts}
          userEmail={session.user.email}
          isSyncing={isSyncing}
          onCreate={handleAddNewPant}
          onUpdate={handleUpdatePant}
          onSaleStatusChange={handleSaleStatusChange}
          onPrepareDraft={handlePrepareSingleVintedDraft}
          onPrepareMany={handlePrepareListingsDrafts}
          onOpenDrafts={() => setIsVintedDraftsOpen(true)}
          onExportCsv={handleExportCsv}
          onEditSold={pant => setPantForSaleModalId(pant.id)}
          onDelete={id => setPantToDeleteId(id)}
          onNotify={showToast}
        />
      ) : (
        <>
      {/* Sticky Header */}
      <Header
        userEmail={session.user.email}
        onLogout={handleLogout}
        totalCount={pants.length}
        maxLimit={MAX_PANTS_LIMIT}
        doneCount={analysisDoneCount}
        isBatchRunning={isBatchRunning}
        batchActiveCount={batchActiveCount}
        isDarkMode={isDarkMode}
        onToggleDarkMode={handleToggleDarkMode}
        onAddNewPant={handleAddNewPant}
        onOpenAddMultiple={() => setIsAddMultipleOpen(true)}
        onOpenBulkUpload={() => setIsBulkUploadOpen(true)}
        onOpenBatchModal={() => setIsBatchModalOpen(true)}
        onStopBatch={handleStopBatch}
        onToggleCollapseAll={handleToggleCollapseAll}
        areAllCollapsed={areAllCollapsed}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenStats={() => setIsStatsOpen(true)}
        onOpenExpenses={() => setIsExpensesOpen(true)}
        onExportJson={handleExportJson}
        onImportJson={handleImportJson}
        onExportCsv={() => handleExportCsv(filteredPants)}
        onOpenDeleteProject={() => setIsDeleteProjectOpen(true)}
        vintedDraftsCount={vintedDrafts.length}
        onOpenVintedDraftsModal={() => setIsVintedDraftsOpen(true)}
      />

      {/* Sync indicator */}
      {isSyncing && (
        <div className="bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-[11px] py-1 px-3 text-center font-medium flex items-center justify-center gap-1.5 animate-pulse">
          <RefreshCw className="w-3 h-3 animate-spin" />
          <span>Synchronisiere mit Supabase...</span>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-3 py-3 sm:px-6 space-y-3 sm:space-y-4">
        {/* Batch Progress Banner */}
        {isBatchRunning && batchProgress && (
          <div
            id="batch-progress-banner"
            className="bg-stone-900 dark:bg-stone-900 text-white border border-stone-800 rounded-2xl p-3.5 sm:p-4 shadow-lg space-y-2.5 animate-in fade-in slide-in-from-top-2 duration-200"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400 animate-spin" />
                  <span className="text-xs sm:text-sm font-bold text-white">
                    {batchProgress.isStopping
                      ? "Generierung wird gestoppt..."
                      : "Batch-Generierung läuft..."}
                  </span>
                </div>
                <p className="text-xs sm:text-sm font-black text-emerald-400">
                  {batchProgress.completed} von {batchProgress.totalToProcess} generiert
                </p>
              </div>

              {/* Abbrechen Button */}
              <button
                type="button"
                onClick={handleStopBatch}
                disabled={batchProgress.isStopping}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-stone-800 disabled:text-stone-500 text-xs font-semibold text-white transition-colors shrink-0 min-h-[40px] shadow-sm"
              >
                <StopCircle className="w-4 h-4" />
                <span>
                  {batchProgress.isStopping ? "Stoppt..." : "Generierung abbrechen"}
                </span>
              </button>
            </div>

            {/* Visual Progress Bar */}
            <div className="w-full bg-stone-800 rounded-full h-2 overflow-hidden">
              <div
                className="bg-emerald-500 h-2 transition-all duration-300 rounded-full"
                style={{
                  width: `${Math.round(
                    (batchProgress.completed / Math.max(1, batchProgress.totalToProcess)) * 100
                  )}%`,
                }}
              />
            </div>

            {/* Details Summary */}
            <div className="flex flex-wrap items-center justify-between text-[11px] text-stone-300 font-medium pt-0.5">
              <span>
                Ausstehend: <strong className="text-white">{batchProgress.pendingCount}</strong>
              </span>
              {batchProgress.skippedNoArtNr > 0 && (
                <span className="text-amber-400">
                  {batchProgress.skippedNoArtNr} übersprungen (keine Artikelnummer)
                </span>
              )}
            </div>
          </div>
        )}

        {/* Filter & Search Bar */}
        {pants.length > 0 && (
          <FilterBar
            generationFilter={generationFilter}
            onGenerationFilterChange={setGenerationFilter}
            generationCounts={generationCounts}
            analysisFilter={analysisFilter}
            onAnalysisFilterChange={setAnalysisFilter}
            analysisCounts={analysisCounts}
            saleFilter={filter}
            onSaleFilterChange={setFilter}
            saleCounts={counts}
            articleNumberFilter={articleNumberFilter}
            onArticleNumberFilterChange={setArticleNumberFilter}
            articleNumberCounts={articleNumberCounts}
            measurementsFilter={measurementsFilter}
            onMeasurementsFilterChange={setMeasurementsFilter}
            measurementsCounts={measurementsCounts}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            articleNumberSearchQuery={articleNumberSearchQuery}
            onArticleNumberSearchChange={setArticleNumberSearchQuery}
          />
        )}

        {/* Selection Toolbar */}
        {pants.length > 0 && (
          <div
            id="selection-action-bar"
            className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-2.5 sm:p-3 shadow-xs flex flex-wrap items-center justify-between gap-2.5 transition-colors"
          >
            <div className="flex items-center gap-2 flex-wrap">
              <button
                id="select-all-visible-btn"
                type="button"
                onClick={areAllVisibleSelected ? handleDeselectAllVisible : handleSelectAllVisible}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 hover:bg-stone-100 dark:hover:bg-stone-700/80 text-xs font-semibold text-stone-800 dark:text-stone-200 transition-colors min-h-[36px]"
              >
                <CheckSquare className="w-4 h-4 text-stone-600 dark:text-stone-400" />
                <span>{areAllVisibleSelected ? "Sichtbare abwählen" : "Alle sichtbaren auswählen"}</span>
              </button>

              {selectedPantIds.size > 0 && (
                <button
                  id="deselect-all-btn"
                  type="button"
                  onClick={handleDeselectAll}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 transition-colors min-h-[36px]"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Auswahl aufheben</span>
                </button>
              )}

              <span
                id="selected-count-badge"
                className="text-xs font-bold text-stone-700 dark:text-stone-300 px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800"
              >
                {selectedPantIds.size} {selectedPantIds.size === 1 ? "Hose" : "Hosen"} ausgewählt
              </span>
            </div>

            <div className="flex items-end gap-2 flex-wrap" id="bulk-sale-status-controls">
              <label className="text-xs font-semibold text-stone-700 dark:text-stone-200">
                Status ändern für
                <select id="bulk-status-scope" value={bulkStatusScope}
                  disabled={bulkStatusBusy||isBatchRunning}
                  onChange={e=>setBulkStatusScope(e.target.value as BulkStatusScope)}
                  className="block mt-1 min-h-[38px] max-w-[200px] rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-800 px-2 text-xs text-stone-900 dark:text-stone-100">
                  <option value="visible">Alle sichtbaren ({filteredPants.length})</option>
                  <option value="selected">Ausgewählte ({selectedPantIds.size})</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-stone-700 dark:text-stone-200">
                Neuer Status
                <select id="bulk-status-target" value={bulkStatusTarget}
                  disabled={bulkStatusBusy||isBatchRunning}
                  onChange={e=>setBulkStatusTarget(e.target.value as Exclude<SaleStatus,"sold">)}
                  className="block mt-1 min-h-[38px] rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-800 px-2 text-xs text-stone-900 dark:text-stone-100">
                  {SALE_STATUS_OPTIONS.filter(o=>o.id!=="sold").map(o=>(
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </label>
              <button id="bulk-status-apply-btn" type="button"
                disabled={bulkStatusBusy||isBatchRunning||(bulkStatusScope==="visible"?filteredPants.length===0:selectedPantIds.size===0)}
                onClick={handleBulkSaleStatusChange}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed">
                {bulkStatusBusy?<Loader2 className="w-4 h-4 animate-spin"/>:<CheckSquare className="w-4 h-4"/>}
                {bulkStatusBusy && bulkStatusProgress
                  ? `Speichere ${bulkStatusProgress.done}/${bulkStatusProgress.total}…`
                  : "Status übernehmen"}
              </button>
              <span className="text-[11px] text-stone-500 dark:text-stone-400">
                Verkauft bleibt geschützt
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" disabled={!selectedPantIds.size || photoZipBusy}
                onClick={async () => {
                  setPhotoZipBusy(true);
                  try { await downloadSelectedPhotos(pants.filter(p => selectedPantIds.has(p.id))); }
                  catch (e) { window.alert(e instanceof Error ? e.message : "Download fehlgeschlagen."); }
                  finally { setPhotoZipBusy(false); }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-bold min-h-[38px] disabled:opacity-40">
                {photoZipBusy ? <Loader2 className="w-4 h-4 animate-spin"/> : <Download className="w-4 h-4"/>}
                {photoZipBusy ? "ZIP wird erstellt…" : "Alle Bilder herunterladen (" + selectedPantIds.size + ")"}
              </button>
              <button
                id="generate-selected-btn"
                type="button"
                disabled={selectedPantIds.size === 0 || isBatchRunning}
                onClick={() => handleStartBatch("selected")}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-stone-200 dark:disabled:bg-stone-800 text-white disabled:text-stone-400 text-xs font-bold transition-all shadow-xs disabled:shadow-none min-h-[38px] disabled:pointer-events-none"
              >
                <Sparkles className="w-4 h-4" />
                <span>Ausgewählte generieren ({selectedPantIds.size})</span>
              </button>

              <button
                id="prepare-selected-vinted-drafts-btn"
                type="button"
                disabled={selectedPantIds.size === 0}
                onClick={handlePrepareMultipleVintedDrafts}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-stone-200 dark:disabled:bg-stone-800 text-white disabled:text-stone-400 text-xs font-bold transition-all shadow-xs disabled:shadow-none min-h-[38px] disabled:pointer-events-none"
              >
                <Sparkles className="w-4 h-4" />
                <span>Vinted-Entwürfe vorbereiten ({selectedPantIds.size})</span>
              </button>
            </div>
          </div>
        )}

        {/* Empty State when no pants exist */}
        {pants.length === 0 && (
          <div
            id="empty-state"
            className="text-center py-12 px-5 bg-white dark:bg-stone-900 rounded-3xl border border-stone-200 dark:border-stone-800 shadow-xs max-w-xl mx-auto my-6"
          >
            <div className="flex h-12 w-12 mx-auto items-center justify-center rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 mb-3">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-bold text-stone-900 dark:text-stone-100">
              Noch keine Hosen angelegt
            </h2>
            <p className="mt-1.5 text-xs sm:text-sm text-stone-700 dark:text-stone-400 leading-relaxed max-w-md mx-auto">
              Lege deine erste Hose an, lade 1 bis 5 Fotos hoch und lasse dir per Sascha AI eine fertige Vinted-Anzeige mit suchoptimiertem Titel, Beschreibung und Keywords erstellen.
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                id="empty-state-add-first-btn"
                type="button"
                onClick={handleAddNewPant}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-stone-900 dark:bg-stone-100 text-xs sm:text-sm font-semibold text-white dark:text-stone-900 hover:bg-stone-800 dark:hover:bg-stone-200 transition-colors shadow-xs min-h-[44px]"
              >
                <Plus className="h-4 w-4" />
                <span>+ Erste Hose anlegen</span>
              </button>

              <button
                id="empty-state-add-five-btn"
                type="button"
                onClick={() => handleAddMultiple(5)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-800 text-xs sm:text-sm font-semibold text-stone-800 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-700 transition-colors min-h-[44px]"
              >
                <span>5 Hosen auf einmal anlegen</span>
              </button>
            </div>
          </div>
        )}

        {/* No Search Results */}
        {pants.length > 0 && filteredPants.length === 0 && (
          <div className="text-center py-10 px-4 bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800">
            <AlertCircle className="h-7 w-7 mx-auto text-stone-600 dark:text-stone-400 mb-2" />
            <p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
              Keine Hosen gefunden
            </p>
            <p className="text-xs text-stone-700 dark:text-stone-400 mt-1">
              Keine Einträge für die aktiven Filter{" "}
              {searchQuery && `oder die Suche „${searchQuery}“`}.
            </p>
            <button
              type="button"
              onClick={() => {
                setFilter("all");
                setAnalysisFilter("all");
                setGenerationFilter("all");
                setArticleNumberFilter("all");
                setMeasurementsFilter("all");
                setSearchQuery("");
                setArticleNumberSearchQuery("");
              }}
              className="mt-3 px-3.5 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-xs font-semibold text-stone-800 dark:text-stone-200 transition-colors min-h-[40px]"
            >
              Filter zurücksetzen
            </button>
          </div>
        )}

        {/* List of Pant Cards */}
        <div id="pants-list" className="space-y-2 sm:space-y-3">
          {filteredPants.map((pant) => (
            <PantCard
              key={pant.id}
              pant={pant}
              allPants={pants}
              isSelected={selectedPantIds.has(pant.id)}
              onToggleSelect={handleToggleSelectPant}
              onUpdate={handleUpdatePant}
              onDelete={(id) => setPantToDeleteId(id)}
              onDuplicate={handleDuplicatePant}
              onAnalyze={handleAnalyzeFromCard}
              onGenerateFitpic={handleGenerateFitpic}
              isGeneratingFitpic={fitpicBusyIds.includes(pant.id)}
              onSaleStatusChange={handleSaleStatusChange}
              onEditSale={(p) => setPantForSaleModalId(p.id)}
              isAnalyzingAny={isBatchRunning}
              onArticleNumberFocus={(id) => setEditingArticleNumberPantId(id)}
              onArticleNumberBlur={() => setEditingArticleNumberPantId(null)}
              onPrepareVintedDraft={handlePrepareSingleVintedDraft}
            />
          ))}
        </div>
      </main>
        </>
      )}

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div
          id="global-toast-notification"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-lg border text-sm font-medium animate-fade-in max-w-sm ${
            toastMessage.type === "error"
              ? "bg-rose-900 text-white border-rose-800"
              : toastMessage.type === "success"
              ? "bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 border-stone-800 dark:border-stone-200"
              : "bg-white dark:bg-stone-800 text-stone-900 dark:text-stone-100 border-stone-200 dark:border-stone-700 shadow-md"
          }`}
        >
          {toastMessage.text}
        </div>
      )}

      {/* Vinted Drafts Modal */}
      <VintedDraftsModal
        isOpen={isVintedDraftsOpen}
        drafts={vintedDrafts}
        pants={pants}
        onClose={() => setIsVintedDraftsOpen(false)}
        onUpdateDraft={handleUpdateVintedDraft}
        onRemoveDraft={handleRemoveVintedDraft}
      />

      {/* Batch Selection Modal */}
      <BatchSelectionModal
        isOpen={isBatchModalOpen}
        onClose={() => setIsBatchModalOpen(false)}
        onConfirm={handleStartBatch}
        visiblePantsCount={batchModalStats.visiblePantsCount}
        allCandidatesCount={batchModalStats.allCandidatesCount}
        notGeneratedCandidatesCount={batchModalStats.notGeneratedCandidatesCount}
        selectedCandidatesCount={batchModalStats.selectedCandidatesCount}
        skippedNoArtNrCount={batchModalStats.skippedNoArtNrCount}
        skippedNoImagesCount={batchModalStats.skippedNoImagesCount}
        alreadyGeneratedCount={batchModalStats.alreadyGeneratedCount}
      />

      {/* Settings Modal (Mein Vinted-Prompt) */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        currentPrompt={customPrompt}
        onSavePrompt={handleSavePrompt}
      />

      {/* Stats Modal */}
      <StatsModal
        isOpen={isStatsOpen}
        pants={pants}
        onClose={() => setIsStatsOpen(false)}
      />

      {/* Expense Modal */}
      <ExpenseModal
        isOpen={isExpensesOpen}
        expenses={expenses}
        onClose={() => setIsExpensesOpen(false)}
        onSaveExpense={handleSaveExpense}
        onDeleteExpense={handleDeleteExpense}
      />

      {/* Add Multiple Modal */}
      <AddMultipleModal
        isOpen={isAddMultipleOpen}
        onClose={() => setIsAddMultipleOpen(false)}
        currentCount={pants.length}
        maxLimit={MAX_PANTS_LIMIT}
        onAdd={handleAddMultiple}
      />

      {/* Sammel-Upload Modal */}
      <BulkUploadModal
        isOpen={isBulkUploadOpen}
        onClose={() => setIsBulkUploadOpen(false)}
        remainingPantSlots={Math.max(0, MAX_PANTS_LIMIT - pants.length)}
        onCreatePants={handleCreatePantsFromGroups}
        onToast={showToast}
      />

      <SoldModal
        isOpen={pantForSaleModal !== undefined}
        pantNumber={pantForSaleModal?.number || 0}
        initialPrice={pantForSaleModal?.salePrice}
        initialDate={pantForSaleModal?.saleDate}
        onClose={() => setPantForSaleModalId(null)}
        onSave={(data) => handleSaveSale(data.salePrice, data.saleDate)}
      />

      {/* Confirm Delete Single Pant */}
      <ConfirmModal
        isOpen={pantToDeleteId !== null}
        title="Hose löschen?"
        message="Möchtest du diese Hose und alle zugehörigen Fotos und Daten wirklich entfernen?"
        confirmLabel="Hose löschen"
        isDestructive={true}
        onConfirm={() => {
          if (pantToDeleteId) {
            handleDeletePant(pantToDeleteId);
            setPantToDeleteId(null);
          }
        }}
        onClose={() => setPantToDeleteId(null)}
      />

      {/* Confirm Delete Whole Project */}
      <ConfirmModal
        isOpen={isDeleteProjectOpen}
        title="Gesamtes Projekt löschen?"
        message="Möchtest du wirklich alle Hosen, Maße, Fotos und generierten Anzeigen unwiderruflich löschen?"
        confirmLabel="Alles löschen"
        isDestructive={true}
        onConfirm={handleConfirmDeleteProject}
        onClose={() => setIsDeleteProjectOpen(false)}
      />
    </div>
  );
}
