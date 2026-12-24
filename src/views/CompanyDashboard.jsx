// src/views/CompanyDashboard.jsx
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Package, ClipboardList, Truck, Sun, Moon, ArrowLeft, Settings as SettingsIcon, AlertTriangle, BarChart3,
  Box, TrendingUp, RefreshCw, Globe, DollarSign, Link2, X, FileText as FileTextIcon, Bot
} from 'lucide-react';
import { toast } from 'sonner';
import { get, set } from 'idb-keyval';

import PlannerView from './PlannerView';
import InventoryLogView from './InventoryLogView';
import POView from './POView';
import PurchaseOrderSystem from './PurchaseOrderSystem';
import BotDraftsView from './BotDraftsView';
import LoboOrderDraftsView from './LoboOrderDraftsView';
import VendorManagerView from './VendorManagerView';
import SettingsView from './SettingsView';
import ReportsView from './ReportsView';
import OutgoingOrdersView from './OutgoingOrdersView';
import OutgoingReportsView from './OutgoingReportsView';
import CustomerManagerView from './CustomerManagerView';
import CogsManagerView from './CogsManagerView';
import InternalOrdersView from './InternalOrdersView';
import WebsiteOrdersView from './WebsiteOrdersView';
import ExpenseTrackingView from './ExpenseTrackingView';
import QuotesView from './QuotesView';
import InvoicesView from './InvoicesView';

import { usePrintablePORetry } from '../hooks/usePrintablePORetry';
import { useInventory } from '../context/InventoryContext';
import { useDashboardMetrics } from '../hooks/useDashboardMetrics';
import {
  exportPlannerExcel, exportFullWorkbook, exportLeadTimeReport, exportJsonBackup
} from '../utils/export';
import { hasFeature, getPoComponent } from '../utils/orgConfig';
import { optimizeImageLibrary } from '../utils/imageOptimizer';
import { createSnapshotUrl, parseSnapshotFromUrl, shortenUrl } from '../utils/share';
import { backupKeyDiffers, deletedPurchaseOrdersFromBackup, purchaseOrderBackupFields, purchaseOrdersFromBackup } from '../utils/purchaseOrderDeletion';

// Helper to convert Blob -> Base64 for JSON storage
const urlToBase64 = async (url) => {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (e) {
    console.error('Error converting image to base64', e);
    return null;
  }
};

function backupOrders(handle, data, name = handle.name) {
  return { handle, name, pos: data.pos, outgoingOrders: data.outgoingOrders };
}

const CompanyDashboard = ({
  orgKey = 'lobo',
  initialCompanyName,
  isDarkMode,
  onToggleTheme,
  onBack,
}) => {
  const [companyName] = useState(initialCompanyName);

  // Feature checks based on org config
  const has = (feature) => hasFeature(orgKey, feature);
  const poComponentType = getPoComponent(orgKey);

  // Check if any outgoing features are enabled
  const hasOutgoingSection = has('outgoingOrders') || has('internalOrders') || has('websiteOrders');
  const hasQuotesSection = has('quotes');
  // Bot PO drafts are for Timothy's Toolbox only. Keep the tab available even when
  // VITE_ORG_CONFIG overrides the defaults without the botPoDrafts feature.
  const hasBotPoDrafts = orgKey === 'timothy' && poComponentType === 'PurchaseOrderSystem' && has('purchaseOrders');

  const hasBotOrderDrafts = orgKey === 'lobo' && has('outgoingOrders') && has('botOrderDrafts');

  // Helper to get initial tab
  const getInitialTab = () => {
    if (has('inventoryLog')) return 'inventory';
    if (has('purchaseOrders')) return 'pos';
    return 'settings';
  };

  // App keys InventoryProvider by organization, resetting both selections on switch.
  const [parentTab, setParentTab] = useState('inventory');

  // SUB TABS
  const [activeTab, setActiveTab] = useState(getInitialTab);

  // Consume Context
  const {
    dataLoaded, dataLoadError,
    snapshots, setSnapshots,
    pos, setPos, posSavedInBrowser, readPurchaseOrders,
    deletedPos, deletePurchaseOrder, restoreDeletedPurchaseOrder, replaceDeletedPurchaseOrders,
    settings, setSettings,
    vendors, setVendors,
    skuImages, setSkuImages,
    handleImageUpload,
    customers, setCustomers,
    cogs, setCogs,
    websitePrices, setWebsitePrices,
    skuDescriptions, setSkuDescriptions,
    outgoingOrders, setOutgoingOrders,
    internalOrders, setInternalOrders,
    invoices, setInvoices,
    websiteOrders, setWebsiteOrders,
    documentStorageRootHandle, updateDocumentStorageRootHandle, documentFolderStatus,
    myCompany, setMyCompany, companyLogo, handleLogoUpload,
    expenses, setExpenses,
    expenseCategories, setExpenseCategories,
    cogsHistory, setCogsHistory,
    shipments, setShipments,
    quotes, setQuotes,
    lastModifiedAt
  } = useInventory();

  // Rate/Metrics/Cloud Logic
  const [rateParams, setRateParams] = useState({ timeframe: 'last-period', customStart: '', customEnd: '' });
  const [cloudFileHandle, setCloudFileHandle] = useState(null);
  const [cloudStatus, setCloudStatus] = useState('');
  const syncQueue = useRef(Promise.resolve());
  const [verifiedLiveBackup, setVerifiedLiveBackup] = useState(null);
  const [verifiedAutoBackup, setVerifiedAutoBackup] = useState(null);

  // Reconnect prompt state
  const [checkedStartupBackup, setCheckedStartupBackup] = useState(false);
  const [pendingReconnectHandle, setPendingReconnectHandle] = useState(null);
  const [pendingReconnectName, setPendingReconnectName] = useState('');
  const [reconnectDismissed, setReconnectDismissed] = useState(false);

  // Conflict resolution dialog state
  const [conflictData, setConflictData] = useState(null); // { fileData, handle, fileTime, browserTime }

  // Auto-backup state
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(true);
  const [lastAutoBackupTime, setLastAutoBackupTime] = useState(null);
  const [autoBackupFolderHandle, setAutoBackupFolderHandle] = useState(null);
  const autoBackupLoadedRef = useRef(false);
  const prepareDataRef = useRef(null);
  const currentImagesRef = useRef(null);
  const { plannerData, leadTimeStats } = useDashboardMetrics({ snapshots, pos, settings, rateParams });

  // Handlers
  const handleAddSnapshot = (e) => { e.preventDefault(); const formData = new FormData(e.target); const sku = formData.get('sku').trim(); const qty = parseInt(formData.get('qty'), 10); const date = formData.get('date'); if (!sku || isNaN(qty)) return; setSnapshots((prev) => [...prev, { id: Date.now(), sku, qty, date }]); e.target.reset(); toast.success(`Logged ${qty} units for ${sku}`); };
  const deleteSnapshot = (id) => { setSnapshots((prev) => prev.filter((s) => s.id !== id)); toast.error('Snapshot deleted'); };
  const updateSkuSetting = useCallback((sku, field, value) => { const val = Number.isNaN(Number(value)) ? 0 : Number(value); setSettings((prev) => { const exists = prev.find((s) => s.sku === sku); if (!exists) return [...prev, { sku, leadTime: 90, minDays: 60, targetMonths: 6, [field]: val }]; return prev.map((s) => (s.sku === sku ? { ...s, [field]: val } : s)); }); }, [setSettings]);
  const handleAddPO = (e) => { e.preventDefault(); const formData = new FormData(e.target); const poNumber = formData.get('poNumber').trim(); const sku = formData.get('sku').trim(); if (!poNumber || !sku) return; setPos((prev) => [...prev, { id: Date.now(), poNumber, sku, orderDate: formData.get('orderDate'), qty: Number(formData.get('qty')) || 0, eta: formData.get('eta'), received: false, receivedDate: '', vendor: '' }]); e.target.reset(); toast.success(`PO ${poNumber} created`); };
  const toggleReceivePO = (id) => { const today = new Date().toISOString().split('T')[0]; setPos((prev) => prev.map((p) => p.id === id ? { ...p, received: !p.received, receivedDate: !p.received ? today : '' } : p)); };
  const updateReceivedDate = (id, date) => setPos((prev) => prev.map((p) => p.id === id ? { ...p, receivedDate: date } : p));
  const deletePO = (id) => setPos((prev) => prev.filter((p) => p.id !== id));
  const updatePOVendor = (id, v) => setPos((prev) => prev.map((p) => p.id === id ? { ...p, vendor: v } : p));
  const addVendor = (name) => { const trimmed = name.trim(); if (!trimmed) return; setVendors((prev) => prev.some(v => v.name === trimmed) ? prev : [...prev, { id: Date.now(), name: trimmed }]); toast.success(`Vendor "${trimmed}" added`); };

  const handleClearPartnerShipping = () => {
    if (confirm("Clear all Partner Shipping amounts (Reset to $0)? This cannot be undone.")) {
      setOutgoingOrders(prev => prev.map(o => o.isPartnerShipping ? { ...o, isPartnerShipping: false } : o));
      setWebsiteOrders(prev => prev.map(o => o.isPartnerShipping ? { ...o, isPartnerShipping: false } : o));
      toast.success("Partner shipping cleared");
    }
  };

  const prepareDataPayload = () => ({
    version: 2, orgKey, companyName, exportedAt: new Date().toISOString(),
    snapshots, ...purchaseOrderBackupFields(pos, deletedPos), settings, vendors, customers, cogs, websitePrices, skuDescriptions, outgoingOrders,
    internalOrders, invoices, websiteOrders, expenses, expenseCategories, cogsHistory, shipments, quotes, myCompany
  });
  prepareDataRef.current = prepareDataPayload;
  const prepareImagesPayload = async () => { const imagesBase64 = {}; for (const [sku, blob] of Object.entries(skuImages)) { if (blob) { if (typeof blob === 'string') { imagesBase64[sku] = blob; } else { const url = URL.createObjectURL(blob); imagesBase64[sku] = await urlToBase64(url); URL.revokeObjectURL(url); } } } let logoBase64 = null; if (companyLogo) { if (typeof companyLogo === 'string') { logoBase64 = companyLogo; } else { const url = URL.createObjectURL(companyLogo); logoBase64 = await urlToBase64(url); URL.revokeObjectURL(url); } } return { version: 1, orgKey, type: 'image_archive', exportedAt: new Date().toISOString(), skuImages: imagesBase64, companyLogo: logoBase64 }; };

  currentImagesRef.current = { skuImages, companyLogo, prepareImagesPayload };
  const handleExportDataOnly = () => { exportJsonBackup(prepareDataPayload(), `${orgKey}_data.json`); toast.success('Exported'); };
  const handleExportImagesOnly = async () => { toast.promise(async () => { const p = await prepareImagesPayload(); exportJsonBackup(p, `${orgKey}_images.json`); }, { loading: 'Packaging...', success: 'Done', error: 'Failed' }); };
  const handleImportBackup = async (data, { forceOverwrite = false } = {}) => {
    // Smart merge helpers: when linking a cloud file (forceOverwrite=false),
    // skip overwriting a field if the file data is empty but current data has entries.
    // This prevents accidentally deleting data when the sync file is stale/empty.
    const mergeArray = (fileArr, currentArr, setter) => {
      if (!fileArr) return;
      if (!forceOverwrite && Array.isArray(fileArr) && fileArr.length === 0 && currentArr.length > 0) return;
      return setter(fileArr);
    };
    const mergeObj = (fileObj, currentObj, setter) => {
      if (!fileObj) return;
      if (!forceOverwrite && typeof fileObj === 'object' && Object.keys(fileObj).length === 0
        && Object.keys(currentObj).length > 0) return;
      setter(fileObj);
    };

    const importedPos = purchaseOrdersFromBackup(data, pos, forceOverwrite);
    if (importedPos !== undefined) await setPos(importedPos);
    // Recently deleted orders travel with every backup. A backup made before this
    // existed has no deletedPOs key and leaves the current list alone.
    const importedDeleted = deletedPurchaseOrdersFromBackup(data, deletedPos, forceOverwrite);
    if (importedDeleted !== undefined) await replaceDeletedPurchaseOrders(importedDeleted);
    mergeArray(data.snapshots, snapshots, setSnapshots);
    mergeArray(data.settings, settings, setSettings);
    mergeArray(data.vendors, vendors, setVendors);
    mergeArray(data.customers, customers, setCustomers);
    mergeObj(data.cogs, cogs, setCogs);
    mergeObj(data.websitePrices, websitePrices, setWebsitePrices);
    mergeObj(data.skuDescriptions, skuDescriptions, setSkuDescriptions);
    await mergeArray(data.outgoingOrders, outgoingOrders, setOutgoingOrders);
    mergeArray(data.internalOrders, internalOrders, setInternalOrders);
    mergeArray(data.invoices, invoices, setInvoices);
    mergeArray(data.websiteOrders, websiteOrders, setWebsiteOrders);
    mergeArray(data.expenses, expenses, setExpenses);
    mergeArray(data.expenseCategories, expenseCategories, setExpenseCategories);
    mergeArray(data.cogsHistory, cogsHistory, setCogsHistory);
    mergeArray(data.shipments, shipments, setShipments);
    mergeArray(data.quotes, quotes, setQuotes);
    mergeObj(data.myCompany, myCompany, setMyCompany);
    if (data.skuImages) { 
        setSkuImages(prev => {
            const merged = { ...prev, ...data.skuImages };
            set(`${orgKey}_images`, merged).catch(console.error);
            return merged;
        }); 
    }
    if (data.companyLogo) { handleLogoUpload(data.companyLogo); }
    toast.success('Imported successfully');
  };

  const handleExportExcelAction = () => exportPlannerExcel(plannerData, 'planner.xlsx');
  const handleExportAllAction = () => exportFullWorkbook({ plannerData, snapshots, pos }, 'full.xlsx');
  const handleExportLeadTimeAction = () => exportLeadTimeReport({ pos, settings }, 'leadtime.xlsx');
  // Helper to finish linking a cloud file (set handle, status, etc.)
  const finishLink = async (handle, backup) => {
    await set(`${orgKey}_cloudFileHandle`, handle);
    setVerifiedLiveBackup(backup?.orgKey === orgKey ? backupOrders(handle, backup) : null);
    setCloudFileHandle(handle);
    setCloudStatus(`Linked ${handle.name}`);
    setPendingReconnectHandle(null);
    setReconnectDismissed(false);
  };

  const handleLinkCloudFile = async () => {
    if (!window.showOpenFilePicker) return;
    try {
      const [handle] = await window.showOpenFilePicker({ types: [{ accept: { 'application/json': ['.json'] } }], multiple: false });
      const file = await handle.getFile();
      const text = await file.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { }

      // If file is empty or unparseable, just start syncing browser data to it
      if (!json || (typeof json === 'object' && Object.keys(json).length === 0)) {
        await finishLink(handle);
        toast.success('Linked — your data will sync to this file');
        return;
      }

      const fileTime = json.exportedAt ? new Date(json.exportedAt).getTime() : null;
      const browserTime = lastModifiedAt ? new Date(lastModifiedAt).getTime() : null;
      const FIVE_MIN = 5 * 60 * 1000;

      if (fileTime && browserTime) {
        const diff = fileTime - browserTime;
        if (diff > FIVE_MIN) {
          // File is clearly newer — import from file
          await handleImportBackup(json);
          await finishLink(handle, json);
          return;
        } else if (diff < -FIVE_MIN) {
          // Browser is clearly newer — keep browser data, write to file
          await finishLink(handle, json);
          toast.success('Linked — your newer browser data will sync to file');
          return;
        }
      }

      // Ambiguous or missing timestamps — show conflict dialog
      if (!cloudFileHandle && json.orgKey === orgKey) setVerifiedLiveBackup(backupOrders(handle, json));
      setConflictData({
        fileData: json,
        handle,
        fileTime: json.exportedAt || 'Unknown',
        browserTime: lastModifiedAt || 'Unknown'
      });
    } catch (e) { }
  };
  const handleCreateShareLink = async (shorten) => { try { let url = createSnapshotUrl(prepareDataPayload()); if (shorten) { const s = await shortenUrl(url); if (s) url = s; } navigator.clipboard.writeText(url); toast.success("Copied"); } catch (e) { toast.error("Too large"); } };
  const handleOptimizeImages = async () => { const opt = await optimizeImageLibrary(skuImages); setSkuImages(opt); };
  const handlePruneData = (m) => { /* existing logic */ };

  // A saved file can be stale. Compare both copies before enabling writes.
  const resumeCloudFile = async (handle, current = () => true) => {
    const file = await handle.getFile();
    const backup = JSON.parse(await file.text());
    if (!backup || backup.orgKey !== orgKey) throw new Error('The backup belongs to a different organization or has no organization ID.');
    if (!current()) return;
    setVerifiedLiveBackup(backupOrders(handle, backup));
    const initial = currentImagesRef.current;
    const images = await initial.prepareImagesPayload();
    if (!current()) return;
    const contents = { ...prepareDataRef.current(), skuImages: images.skuImages, companyLogo: images.companyLogo };
    const dataKeys = Object.keys(contents).filter(key => !['exportedAt', 'version', 'companyName'].includes(key));
    if (initial.skuImages !== currentImagesRef.current.skuImages || initial.companyLogo !== currentImagesRef.current.companyLogo ||
        dataKeys.some(key => backupKeyDiffers(backup, contents, key))) {
      setConflictData({ fileData: backup, handle, fileTime: backup.exportedAt || 'Unknown', browserTime: lastModifiedAt || 'Unknown' });
      return;
    }
    setCloudFileHandle(handle);
    setCloudStatus(`Linked ${handle.name}`);
    setPendingReconnectHandle(null);
  };

  // --- Feature 1: Startup Reconnect (auto if permission persisted, else banner) ---
  useEffect(() => {
    if (!dataLoaded || cloudFileHandle) return;
    let active = true;
    // Give the initial JSON comparison time to finish before attaching recovered
    // references. An unreachable JSON file must not block the document folder.
    const startupTimer = setTimeout(() => setCheckedStartupBackup(true), 5000);
    const checkSavedHandle = async () => {
      try {
        const savedHandle = await get(`${orgKey}_cloudFileHandle`);
        if (!savedHandle || !savedHandle.name) return;

        // queryPermission does NOT require a user gesture (unlike requestPermission)
        try {
          const status = await savedHandle.queryPermission({ mode: 'readwrite' });
          if (status === 'granted') {
            // Permission already persisted — reconnect silently
            await resumeCloudFile(savedHandle, () => active);
            return;
          }
        } catch (e) {
          // queryPermission not supported or failed, fall through to banner
        }

        // Permission not persisted — show reconnect banner for one-click reconnect
        if (!active) return;
        setPendingReconnectHandle(savedHandle);
        setPendingReconnectName(savedHandle.name);
        if (await savedHandle.queryPermission?.({ mode: 'read' }) === 'granted') {
          const backup = JSON.parse(await (await savedHandle.getFile()).text());
          if (active && backup?.orgKey === orgKey) setVerifiedLiveBackup(backupOrders(savedHandle, backup));
        }
      } catch (e) {
        console.log('No saved file handle found');
      } finally {
        clearTimeout(startupTimer);
        if (active) setCheckedStartupBackup(true);
      }
    };
    checkSavedHandle();
    return () => { active = false; clearTimeout(startupTimer); };
  }, [dataLoaded, orgKey, cloudFileHandle]);

  const handleReconnect = async () => {
    if (!pendingReconnectHandle) return;
    try {
      const permission = await pendingReconnectHandle.requestPermission({ mode: 'readwrite' });
      if (permission === 'granted') {
        await resumeCloudFile(pendingReconnectHandle);
      } else {
        toast.error('Permission denied. Please link manually.');
        setPendingReconnectHandle(null);
      }
    } catch (e) {
      console.error('Reconnect failed', e);
      toast.error('Could not reconnect. Please link manually.');
      setPendingReconnectHandle(null);
    }
  };

  // --- Feature 2: Auto-Backup (every 30 minutes) ---
  useEffect(() => {
    if (!dataLoaded) return;
    const loadPref = async () => {
      const saved = await get(`${orgKey}_autoBackupEnabled`);
      if (saved !== undefined) setAutoBackupEnabled(saved);
      const savedFolder = await get(`${orgKey}_autoBackupFolderHandle`);
      if (savedFolder) setAutoBackupFolderHandle(savedFolder);
      autoBackupLoadedRef.current = true;
    };
    loadPref();
  }, [dataLoaded, orgKey]);

  useEffect(() => {
    if (!autoBackupFolderHandle) return;
    let active = true;
    async function checkAutoBackup() {
      try {
        if (await autoBackupFolderHandle.queryPermission({ mode: 'read' }) !== 'granted') return;
        const handle = await autoBackupFolderHandle.getFileHandle(`${orgKey}_autobackup.json`);
        const backup = JSON.parse(await (await handle.getFile()).text());
        if (active && backup?.orgKey === orgKey) {
          setVerifiedAutoBackup(previous => previous?.handle === autoBackupFolderHandle ? previous :
            backupOrders(autoBackupFolderHandle, backup, handle.name));
        }
      } catch { /* There may be no readable backup in this folder yet. */ }
    }
    checkAutoBackup();
    return () => { active = false; };
  }, [autoBackupFolderHandle, orgKey]);

  const handleToggleAutoBackup = useCallback(async (enabled) => {
    setAutoBackupEnabled(enabled);
    await set(`${orgKey}_autoBackupEnabled`, enabled);
  }, [orgKey]);

  const handleSetAutoBackupFolder = useCallback(async () => {
    if (!window.showDirectoryPicker) return;
    try {
      const handle = await window.showDirectoryPicker();
      setAutoBackupFolderHandle(handle);
      await set(`${orgKey}_autoBackupFolderHandle`, handle);
      toast.success(`Auto-backup folder set: ${handle.name}`);
    } catch (e) {
      console.log('Folder picker cancelled');
    }
  }, [orgKey]);

  useEffect(() => {
    if (!dataLoaded || !autoBackupEnabled || !autoBackupLoadedRef.current) return;
    const runBackup = async () => {
      try {
        const data = prepareDataRef.current();
        const json = JSON.stringify(data, null, 2);

        if (autoBackupFolderHandle) {
          // Write directly to the chosen folder
          try {
            const permission = await autoBackupFolderHandle.requestPermission({ mode: 'readwrite' });
            if (permission === 'granted') {
              const fileHandle = await autoBackupFolderHandle.getFileHandle(`${orgKey}_autobackup.json`, { create: true });
              const writable = await fileHandle.createWritable();
              await writable.write(json);
              await writable.close();
              setVerifiedAutoBackup(backupOrders(autoBackupFolderHandle, data, fileHandle.name));
              setLastAutoBackupTime(new Date().toLocaleTimeString());
              return;
            }
          } catch (folderErr) {
            console.error('Folder write failed, falling back to download', folderErr);
          }
        }

        // Fallback: download to Downloads folder
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${orgKey}_autobackup.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        setLastAutoBackupTime(new Date().toLocaleTimeString());
      } catch (err) {
        console.error('Auto-backup failed', err);
      }
    };
    const intervalId = setInterval(runBackup, 30 * 60 * 1000); // 30 minutes
    return () => clearInterval(intervalId);
  }, [dataLoaded, autoBackupEnabled, orgKey, autoBackupFolderHandle]);

  useEffect(() => {
    if (!cloudFileHandle || !dataLoaded) return;
    let active = true;
    const syncData = async () => {
      if (!active) return;
      setCloudStatus('Syncing...');
      try {
        const data = prepareDataPayload();
        const images = await prepareImagesPayload();
        if (!active) return;
        const fullPayload = { ...data, skuImages: images.skuImages, companyLogo: images.companyLogo };
        const writable = await cloudFileHandle.createWritable();
        await writable.write(JSON.stringify(fullPayload, null, 2));
        await writable.close();
        if (active) {
          setVerifiedLiveBackup(backupOrders(cloudFileHandle, data));
          setCloudStatus(`Synced ${new Date().toLocaleTimeString()}`);
        }
      } catch (err) { if (active) setCloudStatus('Sync paused'); }
    };
    const timer = setTimeout(() => { syncQueue.current = syncQueue.current.then(syncData); }, 2000);
    return () => { active = false; clearTimeout(timer); };
  }, [cloudFileHandle, snapshots, pos, deletedPos, settings, vendors, customers, cogs, websitePrices, skuDescriptions, outgoingOrders, internalOrders, invoices, websiteOrders, expenses, expenseCategories, cogsHistory, shipments, quotes, skuImages, myCompany, companyLogo, dataLoaded]);



  const liveBackup = verifiedLiveBackup?.handle === (cloudFileHandle || pendingReconnectHandle || conflictData?.handle) ? verifiedLiveBackup : null;
  const autoBackup = verifiedAutoBackup?.handle === autoBackupFolderHandle ? verifiedAutoBackup : null;

  const filingPrintables = usePrintablePORetry({
    enabled: orgKey === 'timothy' && dataLoaded && posSavedInBrowser && !conflictData && (checkedStartupBackup || Boolean(cloudFileHandle)),
    root: documentStorageRootHandle, folderStatus: documentFolderStatus, pos, updatePOs: setPos, vendors, myCompany, companyLogo,
  });

  if (!dataLoaded) {
    return (
      <div className="p-10 text-center text-gray-500">
        {dataLoadError ? (
          <div className="mx-auto max-w-xl rounded-xl border border-red-200 bg-red-50 p-5 text-red-800">
            <p className="font-semibold">Waiting for local inventory</p>
            <p className="mt-2 text-xs font-mono">{dataLoadError}</p>
            <button type="button" onClick={() => window.location.reload()} className="mt-3 rounded border px-3 py-1">Reload and retry</button>
          </div>
        ) : 'Loading database...'}
      </div>
    );
  }

  // Build inventory tabs dynamically based on features
  const inventoryTabs = [
    has('inventoryLog') && { id: 'inventory', label: 'Inventory Log', icon: Package },
    has('purchaseOrders') && { id: 'pos', label: 'Purchase Orders', icon: Truck },
    hasBotPoDrafts && { id: 'bot-drafts', label: 'Bot drafts', icon: Bot },
    has('reorderPlanner') && { id: 'planner', label: 'Reorder Planner', icon: ClipboardList },
    has('reports') && { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ].filter(Boolean);

  // Build outgoing tabs dynamically based on features
  const outgoingTabs = [
    has('outgoingOrders') && { id: 'outgoing', label: 'Outgoing Orders', icon: Box },
    hasBotOrderDrafts && { id: 'order-drafts', label: 'Bot drafts', icon: Bot },
    has('internalOrders') && { id: 'internal', label: 'Internal Orders', icon: RefreshCw },
    has('websiteOrders') && { id: 'website', label: 'Website Orders', icon: Globe },
    hasOutgoingSection && { id: 'outgoing-reports', label: 'Reports', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ].filter(Boolean);

  // Build quotes tabs
  const quotesTabs = [
    { id: 'quotes-list', label: 'Quotes', icon: FileTextIcon },
  ];
  const invoicesTabs = [
    { id: 'invoices-list', label: 'Invoices', icon: FileTextIcon },
  ];

  // Build expenses tabs
  const expensesTabs = [
    { id: 'expenses-dashboard', label: 'Expense Tracking', icon: DollarSign },
  ];

  // Select current tabs based on parent tab
  const currentTabs = parentTab === 'outgoing' && hasOutgoingSection ? outgoingTabs
    : parentTab === 'quotes' && hasQuotesSection ? quotesTabs
    : parentTab === 'invoices' ? invoicesTabs
    : parentTab === 'expenses' ? expensesTabs
      : inventoryTabs;

  return (
    <div className="min-h-screen bg-gray-100 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <div className="w-full mx-auto px-6 py-6 space-y-6">

        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            {onBack && (
              <button onClick={onBack} className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full border border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800">
                <ArrowLeft className="w-3 h-3" /> Back
              </button>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
                <span>{companyName}</span>
                <span className="text-sm font-normal text-gray-500 dark:text-gray-400">Manager</span>
              </h1>
            </div>
          </div>
          <button onClick={onToggleTheme} className="self-start inline-flex items-center gap-2 px-3 py-2 rounded-full border border-gray-300 dark:border-gray-700 text-sm hover:bg-gray-50 dark:hover:bg-gray-800">
            {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />} {isDarkMode ? 'Light' : 'Dark'}
          </button>
        </header>

        {(hasOutgoingSection || hasQuotesSection) && (
          <div className="flex p-1 space-x-1 bg-gray-200 dark:bg-gray-800 rounded-xl w-fit max-w-full overflow-x-auto">
            <button onClick={() => { setParentTab('inventory'); setActiveTab(inventoryTabs[0].id); }} className={`px-4 py-2 text-sm font-medium rounded-lg transition-all ${parentTab === 'inventory' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}>Inventory</button>
            {hasOutgoingSection && (
              <button onClick={() => { setParentTab('outgoing'); setActiveTab(outgoingTabs[0].id); }} className={`px-4 py-2 text-sm font-medium rounded-lg transition-all ${parentTab === 'outgoing' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}>Outgoing Orders</button>
            )}
            {hasQuotesSection && (
              <button onClick={() => { setParentTab('quotes'); setActiveTab('quotes-list'); }} className={`flex items-center gap-1 px-4 py-2 text-sm font-medium rounded-lg transition-all ${parentTab === 'quotes' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}><FileTextIcon className="w-4 h-4" /> Quotes</button>
            )}
            <button onClick={() => { setParentTab('expenses'); setActiveTab('expenses-dashboard'); }} className={`flex items-center gap-1 px-4 py-2 text-sm font-medium rounded-lg transition-all ${parentTab === 'expenses' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}><DollarSign className="w-4 h-4" /> Expenses</button>
            <button onClick={() => { setParentTab('invoices'); setActiveTab('invoices-list'); }} className={`flex items-center gap-1 px-4 py-2 text-sm font-medium rounded-lg transition-all ${parentTab === 'invoices' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}><FileTextIcon className="w-4 h-4" /> Invoices</button>
          </div>
        )}

        <nav className="border-b border-gray-200 dark:border-gray-700 flex gap-4 overflow-x-auto custom-scroll">
          {currentTabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)} className={`whitespace-nowrap px-3 pb-2 pt-1 border-b-2 text-sm font-medium flex items-center gap-2 -mb-px transition-colors ${activeTab === tab.id ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}>
                <Icon className="w-4 h-4" /> {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Reconnect Prompt Banner */}
        {!cloudFileHandle && pendingReconnectHandle && !reconnectDismissed && (
          <div className="mt-4 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-900/50 p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-full bg-indigo-100 dark:bg-indigo-800/50 text-indigo-600 dark:text-indigo-400"><Link2 className="w-5 h-5" /></div>
              <div className="text-sm">
                <p className="font-semibold text-indigo-900 dark:text-indigo-100">Reconnect to Backup?</p>
                <p className="text-indigo-700 dark:text-indigo-300/80">Previously linked to <strong>{pendingReconnectName}</strong>. Click to resume live syncing.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleReconnect} className="whitespace-nowrap px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-sm font-semibold text-white transition-colors shadow-sm">Reconnect</button>
              <button onClick={() => setReconnectDismissed(true)} className="p-2 rounded-lg text-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors"><X className="w-4 h-4" /></button>
            </div>
          </div>
        )}

        {!cloudFileHandle && (!pendingReconnectHandle || reconnectDismissed) && (
          <div className="mt-4 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-900/50 p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-full bg-amber-100 dark:bg-amber-800/50 text-amber-600 dark:text-amber-400"><AlertTriangle className="w-5 h-5" /></div>
              <div className="text-sm">
                <p className="font-semibold text-amber-900 dark:text-amber-100">Sync Not Active</p>
                <p className="text-amber-700 dark:text-amber-300/80">Data stored in browser. Link file to backup.</p>
              </div>
            </div>
            <button onClick={handleLinkCloudFile} className="whitespace-nowrap px-4 py-2 rounded-lg bg-amber-100 dark:bg-amber-800 hover:bg-amber-200 dark:hover:bg-amber-700 text-sm font-semibold text-amber-900 dark:text-amber-100 transition-colors shadow-sm">Link File</button>
          </div>
        )}

        <main className="mt-4 relative z-0">
          {parentTab === 'inventory' && activeTab === 'planner' && has('reorderPlanner') && <PlannerView plannerData={plannerData} skuImages={skuImages} handleImageUpload={handleImageUpload} updateSkuSetting={updateSkuSetting} handleExportExcel={handleExportExcelAction} handleExportAll={handleExportAllAction} rateParams={rateParams} setRateParams={setRateParams} />}
          {parentTab === 'inventory' && activeTab === 'inventory' && has('inventoryLog') && <InventoryLogView snapshots={snapshots} pos={pos} skuImages={skuImages} handleAddSnapshot={handleAddSnapshot} deleteSnapshot={deleteSnapshot} cogs={cogs} />}
          {activeTab === 'pos' && has('purchaseOrders') && (
            poComponentType === 'PurchaseOrderSystem'
              ? <PurchaseOrderSystem pos={pos} updatePOs={setPos} vendors={vendors} setVendors={setVendors} skuImages={skuImages} documentStorageRootHandle={documentStorageRootHandle} orgKey={orgKey} myCompany={myCompany} companyLogo={companyLogo}
                  filingPrintables={filingPrintables}
                  posSavedInBrowser={posSavedInBrowser}
                  deletedPos={deletedPos}
                  deletePurchaseOrder={deletePurchaseOrder}
                  restoreDeletedPurchaseOrder={restoreDeletedPurchaseOrder}
                  liveBackup={liveBackup}
                  autoBackup={autoBackup}
                  onOpenVendors={() => { setParentTab('inventory'); setActiveTab('vendors'); }} />
              : <POView pos={pos} handleAddPO={handleAddPO} toggleReceivePO={toggleReceivePO} updateReceivedDate={updateReceivedDate} deletePO={deletePO} skuImages={skuImages} vendors={vendors} updatePOVendor={updatePOVendor} addVendor={addVendor} cogs={cogs} setCogs={setCogs} snapshots={snapshots} setSnapshots={setSnapshots} cogsHistory={cogsHistory} setCogsHistory={setCogsHistory} shipments={shipments} setShipments={setShipments} updatePOs={setPos} />
          )}
          {parentTab === 'inventory' && activeTab === 'bot-drafts' && hasBotPoDrafts && <BotDraftsView readOrders={readPurchaseOrders} pos={pos} deletedPos={deletedPos} updatePOs={setPos} vendors={vendors} myCompany={myCompany} documentStorageRootHandle={documentStorageRootHandle} orgKey={orgKey} />}
          {parentTab === 'inventory' && activeTab === 'vendors' && <VendorManagerView vendors={vendors} updateVendors={setVendors} onBack={() => setActiveTab('settings')} />}
          {parentTab === 'inventory' && activeTab === 'reports' && has('reports') && <ReportsView leadTimeStats={leadTimeStats} onExportLeadTimeReport={handleExportLeadTimeAction} snapshots={snapshots} pos={pos} />}

          {parentTab === 'outgoing' && activeTab === 'outgoing' && has('outgoingOrders') && <OutgoingOrdersView liveBackup={liveBackup} autoBackup={autoBackup} outgoingOrders={outgoingOrders} setOutgoingOrders={setOutgoingOrders} customers={customers} cogs={cogs} settings={settings} companyLogo={companyLogo} documentStorageRootHandle={documentStorageRootHandle} orgKey={orgKey} />}
          {parentTab === 'outgoing' && activeTab === 'order-drafts' && hasBotOrderDrafts && <LoboOrderDraftsView />}
          {parentTab === 'outgoing' && activeTab === 'internal' && has('internalOrders') && <InternalOrdersView internalOrders={internalOrders} setInternalOrders={setInternalOrders} invoices={invoices} setInvoices={setInvoices} customers={customers} cogs={cogs} settings={settings} />}
          {parentTab === 'outgoing' && activeTab === 'website' && has('websiteOrders') && <WebsiteOrdersView websiteOrders={websiteOrders} setWebsiteOrders={setWebsiteOrders} cogs={cogs} websitePrices={websitePrices} settings={settings} />}
          {parentTab === 'outgoing' && activeTab === 'outgoing-reports' && hasOutgoingSection && <OutgoingReportsView outgoingOrders={outgoingOrders} setOutgoingOrders={setOutgoingOrders} internalOrders={internalOrders} websiteOrders={websiteOrders} setWebsiteOrders={setWebsiteOrders} customers={customers} settings={settings} />}

          {parentTab === 'expenses' && activeTab === 'expenses-dashboard' && <ExpenseTrackingView expenses={expenses} setExpenses={setExpenses} expenseCategories={expenseCategories} setExpenseCategories={setExpenseCategories} />}

          {parentTab === 'quotes' && activeTab === 'quotes-list' && hasQuotesSection && <QuotesView quotes={quotes} setQuotes={setQuotes} customers={customers} myCompany={myCompany} companyLogo={companyLogo} />}
          {parentTab === 'invoices' && activeTab === 'invoices-list' && <InvoicesView invoices={invoices} setInvoices={setInvoices} customers={customers} myCompany={myCompany} companyLogo={companyLogo} />}          {activeTab === 'settings' && (
            <SettingsView
              onOpenVendors={() => { setParentTab('inventory'); setActiveTab('vendors'); }}
              onOpenCustomers={() => setActiveTab('customers')}
              onOpenCogs={() => setActiveTab('cogs')}
              onLinkCloudFile={handleLinkCloudFile}
              onExportData={handleExportDataOnly}
              onExportImages={handleExportImagesOnly}
              onImportBackup={handleImportBackup}
              cloudStatus={cloudStatus}
              onPruneData={handlePruneData}
              onOptimizeImages={handleOptimizeImages}
              onCreateShareLink={handleCreateShareLink}
              onClearPartnerShipping={handleClearPartnerShipping}
              documentStorageRootHandle={documentStorageRootHandle}
              onSetDocumentStorageRoot={updateDocumentStorageRootHandle}
              autoBackupEnabled={autoBackupEnabled}
              onToggleAutoBackup={handleToggleAutoBackup}
              lastAutoBackupTime={lastAutoBackupTime}
              autoBackupFolderHandle={autoBackupFolderHandle}
              onSetAutoBackupFolder={handleSetAutoBackupFolder}
            />
          )}
          {activeTab === 'customers' && <CustomerManagerView customers={customers} setCustomers={setCustomers} cogs={cogs} settings={settings} onBack={() => setActiveTab('settings')} />}
          {activeTab === 'cogs' && <CogsManagerView cogs={cogs} setCogs={setCogs} websitePrices={websitePrices} setWebsitePrices={setWebsitePrices} skuDescriptions={skuDescriptions} setSkuDescriptions={setSkuDescriptions} settings={settings} setSettings={setSettings} skuImages={skuImages} handleImageUpload={handleImageUpload} onBack={() => setActiveTab('settings')} cogsHistory={cogsHistory} setCogsHistory={setCogsHistory} />}
        </main>
      </div>

      {/* Conflict Resolution Dialog */}
      {conflictData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full mx-4 p-6 space-y-4">
            <div className="relative flex items-center justify-center">
              <div className="absolute left-0 p-2 rounded-full bg-amber-100 dark:bg-amber-800/50 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Data Conflict</h2>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              The backup file and your browser contain different data. Choose the copy to keep, or continue with cloud sync paused.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
                <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">File</p>
                <p className="text-xs text-gray-700 dark:text-gray-300 mt-1">
                  {conflictData.fileTime !== 'Unknown'
                    ? new Date(conflictData.fileTime).toLocaleString()
                    : 'Unknown time'}
                </p>
              </div>
              <div className="p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
                <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">Browser</p>
                <p className="text-xs text-gray-700 dark:text-gray-300 mt-1">
                  {conflictData.browserTime !== 'Unknown'
                    ? new Date(conflictData.browserTime).toLocaleString()
                    : 'Unknown time'}
                </p>
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button
                onClick={async () => {
                  await finishLink(conflictData.handle, conflictData.fileData);
                  setConflictData(null);
                  toast.success('Linked — your browser data will sync to file');
                }}
                className="flex-1 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-sm font-semibold text-white transition-colors"
              >
                Keep Browser Data
              </button>
              <button
                onClick={async () => {
                  await handleImportBackup(conflictData.fileData, { forceOverwrite: true });
                  await finishLink(conflictData.handle, conflictData.fileData);
                  setConflictData(null);
                }}
                className="flex-1 px-4 py-2.5 rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 text-sm font-semibold text-gray-700 dark:text-gray-200 transition-colors"
              >
                Use File Data
              </button>
            </div>
            <button type="button" onClick={() => { setConflictData(null); setPendingReconnectHandle(conflictData.handle); setPendingReconnectName(conflictData.handle.name); }} className="w-full text-sm text-gray-600 dark:text-gray-300">Continue with sync paused</button>
            <button
              onClick={() => setConflictData(null)}
              className="w-full text-center text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default CompanyDashboard;
