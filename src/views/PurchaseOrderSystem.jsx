import React, { useState, useMemo, useRef } from 'react';
import { Plus, Download, Upload, Check, Trash2, ArrowLeft, FileText, Calendar, DollarSign, Eye, Search, SlidersHorizontal, X, ArchiveRestore } from 'lucide-react';
import { toast } from 'sonner';
import { useTable } from '../hooks/useTable';
import { SortableHeaderCell } from '../components/SortableHeaderCell';
import { VendorCell } from '../components/VendorCell';
import { OrderLocationKey, OrderLocations } from '../components/PurchaseOrderLocations';
import { matchingOrderBackups, printablePOPath } from '../utils/purchaseOrderLocations';
import { getStoredDocumentFile, storeDocumentFile } from '../utils/documentStorage';
import { formatDate, formatMoney, renderPurchaseOrder } from '../utils/printablePurchaseOrder';
import { blobToDataUrl } from '../utils/imageDataUrl';
import { filterPurchaseOrderList, preparePurchaseOrdersForList } from '../utils/purchaseOrderFilters';
import { createBlankPurchaseOrder, deletedOrderRecord, finalizeNewPurchaseOrder, getNextPurchaseOrderNumber } from '../utils/purchaseOrders';
import { getPurchaseOrderDeleteBlock, sortDeletedPurchaseOrders } from '../utils/purchaseOrderDeletion';
import DeletePurchaseOrderDialog from '../components/DeletePurchaseOrderDialog';

const supportsCatalogPreview = globalThis.CSS?.supports('appearance', 'base-select') && globalThis.CSS.supports('selector(::picker(select))');

const PURCHASE_ORDER_VIEWS = [
    { id: 'all', label: 'All orders' },
    { id: 'open', label: 'Open' },
    { id: 'needs-invoice', label: 'Needs invoice' },
    { id: 'due-soon', label: 'Due soon' },
    { id: 'overdue', label: 'Overdue' },
    { id: 'paid', label: 'Paid' },
];

const DEFAULT_LIST_FILTERS = {
    search: '',
    vendorId: 'all',
    startDate: '',
    endDate: '',
    orderStage: 'all',
    invoiceState: 'all',
    minTotal: '',
    maxTotal: '',
};

const PurchaseOrderSystem = ({
    pos, // List of PO documents
    updatePOs, // Function to update PO list
    posSavedInBrowser, liveBackup, autoBackup, filingPrintables,
    deletedPos = [], deletePurchaseOrder, restoreDeletedPurchaseOrder, // safe delete + Recently deleted
    vendors,
    setVendors,
    skuImages,
    documentStorageRootHandle,
    orgKey,
    myCompany,
    companyLogo,
    onOpenVendors
}) => {
    const [viewMode, setViewMode] = useState('list'); // list, create
    const savingPO = useRef(false);
    const [isSavingPO, setIsSavingPO] = useState(false);
    const [saveMessage, setSaveMessage] = useState('');
    const [previewPO, setPreviewPO] = useState(null);
    const [previewHtml, setPreviewHtml] = useState('');
    const [activeSubTab, setActiveSubTab] = useState('orders'); // orders, reports

    // --- Purchase Order List Filters ---
    const [listView, setListView] = useState('all');
    const [listFilters, setListFilters] = useState(DEFAULT_LIST_FILTERS);
    const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

    // --- New Vendor Inline State ---
    const [showNewVendorInput, setShowNewVendorInput] = useState(false);
    const [newVendorName, setNewVendorName] = useState('');

    // --- Report State ---
    const [reportStartDate, setReportStartDate] = useState(() => {
        const d = new Date(); d.setMonth(d.getMonth() - 3);
        return d.toISOString().split('T')[0];
    });
    const [reportEndDate, setReportEndDate] = useState(new Date().toISOString().split('T')[0]);
    const [reportVendorFilter, setReportVendorFilter] = useState('all');

    // --- Create Mode State ---
    const [newPO, setNewPO] = useState({
        poNumber: '',
        vendorId: '',
        orderDate: new Date().toISOString().split('T')[0],
        items: [],
        notes: '',
        status: 'Draft', // Draft, Sent, Received, Paid
        termType: 'Due on Receipt',
        termDays: 0,
        // Ship To Address fields
        isDropShip: false,
        dropShipRecipient: '',
        shipAddress: '',
        shipAddress2: '',
        shipCity: '',
        shipState: '',
        shipZip: '',
        // Bill To Address fields (separate)
        billAddress: '',
        billAddress2: '',
        billCity: '',
        billState: '',
        billZip: ''
    });

    const termOptions = ['Due on Receipt', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'Custom'];

    // --- Document Handling State ---
    const fileInputRef = useRef(null);
    const [receivingPO, setReceivingPO] = useState(null);

    // --- Safe delete state ---
    const [deleteTargetId, setDeleteTargetId] = useState(null);
    const [deleteBusy, setDeleteBusy] = useState(false);
    const [deleteError, setDeleteError] = useState('');
    const [showDeleted, setShowDeleted] = useState(false);
    const [restoringId, setRestoringId] = useState(null);

    // Filter out legacy POs
    const validPOs = useMemo(() => pos.filter(p => p.items && Array.isArray(p.items)), [pos]);
    const backupsByPO = useMemo(() => matchingOrderBackups(validPOs, [liveBackup, autoBackup], 'pos'), [validPOs, liveBackup, autoBackup]);

    // --- Report Computed Data ---
    const filteredPOs = useMemo(() => {
        return validPOs.filter(po => {
            const d = po.orderDate;
            if (d < reportStartDate || d > reportEndDate) return false;
            if (reportVendorFilter !== 'all' && String(po.vendorId) !== String(reportVendorFilter)) return false;
            return true;
        });
    }, [validPOs, reportStartDate, reportEndDate, reportVendorFilter]);

    const vendorSummary = useMemo(() => {
        const map = {};
        filteredPOs.forEach(po => {
            const vendor = vendors.find(v => v.id == po.vendorId);
            const name = vendor?.name?.name || vendor?.name || 'Unknown';
            if (!map[po.vendorId]) map[po.vendorId] = { name, poCount: 0, totalSpend: 0, items: 0 };
            map[po.vendorId].poCount += 1;
            map[po.vendorId].totalSpend += (po.totalAmount || 0);
            map[po.vendorId].items += po.items.reduce((s, i) => s + (i.qty || 0), 0);
        });
        return Object.values(map).sort((a, b) => b.totalSpend - a.totalSpend);
    }, [filteredPOs, vendors]);

    const skuSummary = useMemo(() => {
        const map = {};
        filteredPOs.forEach(po => {
            po.items.forEach(item => {
                const key = item.sku || 'Unknown';
                if (!map[key]) map[key] = { sku: key, totalQty: 0, totalSpend: 0, poCount: 0, vendors: new Set() };
                map[key].totalQty += (item.qty || 0);
                map[key].totalSpend += ((item.qty || 0) * (item.unitPrice || 0));
                map[key].poCount += 1;
                const vendor = vendors.find(v => v.id == po.vendorId);
                map[key].vendors.add(vendor?.name?.name || vendor?.name || 'Unknown');
            });
        });
        return Object.values(map).map(s => ({ ...s, vendors: [...s.vendors].join(', ') })).sort((a, b) => b.totalSpend - a.totalSpend);
    }, [filteredPOs, vendors]);

    const reportTotals = useMemo(() => ({
        totalPOs: filteredPOs.length,
        totalSpend: filteredPOs.reduce((s, po) => s + (po.totalAmount || 0), 0),
        totalItems: filteredPOs.reduce((s, po) => s + po.items.reduce((s2, i) => s2 + (i.qty || 0), 0), 0)
    }), [filteredPOs]);

    // --- List View Logic ---
    const purchaseOrderListRows = useMemo(
        () => preparePurchaseOrdersForList(validPOs, vendors),
        [validPOs, vendors],
    );
    const filteredPurchaseOrderList = useMemo(
        () => filterPurchaseOrderList(purchaseOrderListRows, { ...listFilters, view: listView }),
        [purchaseOrderListRows, listFilters, listView],
    );
    const { processedData, sortConfig, handleSort } = useTable(
        filteredPurchaseOrderList,
        { key: 'orderDate', direction: 'desc' },
    );
    const updateListFilter = (key, value) => {
        setListFilters(current => ({ ...current, [key]: value }));
    };
    const resetListFilters = () => {
        setListView('all');
        setListFilters(DEFAULT_LIST_FILTERS);
    };
    const hasAdvancedListFilters = Boolean(
        listFilters.startDate
        || listFilters.endDate
        || listFilters.orderStage !== 'all'
        || listFilters.invoiceState !== 'all'
        || listFilters.minTotal !== ''
        || listFilters.maxTotal !== '',
    );
    const hasActiveListFilters = Boolean(
        listView !== 'all'
        || listFilters.search
        || listFilters.vendorId !== 'all'
        || hasAdvancedListFilters,
    );
    const selectedListVendor = vendors.find(vendor => String(vendor.id) === String(listFilters.vendorId));
    const activeListFilterLabels = [
        listView !== 'all' ? PURCHASE_ORDER_VIEWS.find(view => view.id === listView)?.label : null,
        listFilters.search ? `Search: ${listFilters.search}` : null,
        listFilters.vendorId !== 'all' ? `Vendor: ${selectedListVendor?.name?.name || selectedListVendor?.name || 'Unknown'}` : null,
        listFilters.startDate ? `From: ${formatDate(listFilters.startDate)}` : null,
        listFilters.endDate ? `Through: ${formatDate(listFilters.endDate)}` : null,
        listFilters.orderStage !== 'all' ? `Stage: ${listFilters.orderStage}` : null,
        listFilters.invoiceState !== 'all' ? `Invoice: ${listFilters.invoiceState}` : null,
        listFilters.minTotal !== '' ? `Minimum: ${formatMoney(Number(listFilters.minTotal))}` : null,
        listFilters.maxTotal !== '' ? `Maximum: ${formatMoney(Number(listFilters.maxTotal))}` : null,
    ].filter(Boolean);

    // --- Helpers ---

    // Calculate term days from termType
    const getTermDays = (termType, customDays) => {
        if (termType === 'Due on Receipt') return 0;
        if (termType === 'Custom') return Number(customDays) || 0;
        // Parse "Net XX" format
        const match = termType?.match(/Net (\d+)/);
        return match ? parseInt(match[1], 10) : 0;
    };

    const generatePOHtml = (po, vendor) => renderPurchaseOrder(po, vendor, myCompany, companyLogo);

    // --- Handlers ---

    const getNextPONumber = (vendorId) => getNextPurchaseOrderNumber({ vendors, pos, deletedPos, vendorId });

    const vendorNameFor = (po) => {
        const vendor = vendors.find(v => v.id == po?.vendorId);
        return vendor?.name?.name || vendor?.name || 'Unknown';
    };

    // The delete dialog always shows the SAVED order, never unsaved edits on screen.
    const deleteTarget = deleteTargetId == null ? null : pos.find(p => p.id === deleteTargetId) || null;
    const closeDeleteDialog = () => { setDeleteTargetId(null); setDeleteError(''); };

    const handleRestoreDeleted = async (id) => {
        if (!restoreDeletedPurchaseOrder || restoringId != null) return;
        setRestoringId(id);
        try {
            const { po } = await restoreDeletedPurchaseOrder(id);
            toast.success(`${po.poNumber} was restored to Purchase Orders.`);
        } catch (error) {
            toast.error(error?.code ? error.message : 'Chrome could not save the restore. Nothing was changed.');
        } finally {
            setRestoringId(null);
        }
    };

    const handleConfirmDelete = async () => {
        if (!deleteTarget || !deletePurchaseOrder || deleteBusy) return;
        setDeleteBusy(true);
        setDeleteError('');
        try {
            const { entry } = await deletePurchaseOrder(deleteTarget.id);
            closeDeleteDialog();
            setViewMode('list');
            toast.success(`${entry.po.poNumber} moved to Recently deleted.`, {
                duration: 15000,
                action: { label: 'Undo', onClick: () => handleRestoreDeleted(entry.po.id) },
            });
        } catch (error) {
            setDeleteError(error?.code ? error.message : 'Chrome could not save the delete. Nothing was changed.');
        } finally {
            setDeleteBusy(false);
        }
    };

    const handleCreateStart = () => {
        setSaveMessage('');
        setNewPO(createBlankPurchaseOrder(myCompany));
        setViewMode('create');
    };

    const handleEditPO = (po) => {
        setSaveMessage('');
        setNewPO({
            ...po,
            termDays: po.termDays || 0,
            isDropShip: po.isDropShip || false,
            dropShipRecipient: po.dropShipRecipient || '',
            shipAddress: po.shipAddress || myCompany?.address1 || '',
            shipAddress2: po.shipAddress2 || myCompany?.address2 || '',
            shipCity: po.shipCity || myCompany?.city || '',
            shipState: po.shipState || myCompany?.state || '',
            shipZip: po.shipZip || myCompany?.zip || '',
            billAddress: po.billAddress || myCompany?.address1 || '',
            billAddress2: po.billAddress2 || myCompany?.address2 || '',
            billCity: po.billCity || myCompany?.city || '',
            billState: po.billState || myCompany?.state || '',
            billZip: po.billZip || myCompany?.zip || ''
        });
        setViewMode('create');
    };

    const handleAddItem = () => {
        setNewPO(prev => ({
            ...prev,
            items: [...prev.items, { id: Date.now(), sku: '', description: '', qty: 1, unitPrice: 0 }]
        }));
    };

    const updateItem = (id, field, value) => {
        setNewPO(prev => ({
            ...prev,
            items: prev.items.map(item => item.id === id ? { ...item, [field]: value } : item)
        }));
    };

    const removeItem = (id) => {
        setNewPO(prev => ({
            ...prev,
            items: prev.items.filter(item => item.id !== id)
        }));
    };

    const handleVendorSelect = (vendorId) => {
        const poNumber = getNextPONumber(vendorId);
        setNewPO(prev => ({ ...prev, vendorId, poNumber }));
    };

    const handleVendorProductSelect = (itemId, product) => {
        updateItem(itemId, 'sku', product.sku);
        updateItem(itemId, 'description', product.description);
        updateItem(itemId, 'unitPrice', product.price);
    };

    const savePO = async () => {
        if (savingPO.current) return;
        if (!newPO.vendorId) {
            setSaveMessage('Select a vendor before saving this purchase order.');
            return;
        }
        // Check if updating existing PO or creating new one
        const isUpdate = newPO.id;
        const finalPO = finalizeNewPurchaseOrder(newPO);

        savingPO.current = true;
        setIsSavingPO(true);
        setSaveMessage('Saving the purchase order in this browser…');
        const slowSave = setTimeout(() => {
            setSaveMessage('Chrome is still saving this purchase order. Keep the form open.');
        }, 8000);
        try {
            await updatePOs(current => {
                if (!isUpdate) return [...current, finalPO];
                if (!current.some(po => po.id === finalPO.id)) throw new Error('The original order was removed.');
                return current.map(po => po.id === finalPO.id ? { ...po, ...finalPO } : po);
            });
            setViewMode('list');
            toast.success(`Purchase order ${finalPO.poNumber} saved in this browser.`);
            if (!printablePOPath(finalPO)) toast.info('The printable PO will file automatically when the shared folder is available.');
        } catch (error) {
            setSaveMessage(`Purchase order could not be saved. Your entries are still here. ${error?.message || 'Try again.'}`);
            return;
        } finally {
            clearTimeout(slowSave);
            savingPO.current = false;
            setIsSavingPO(false);
        }

    };

    const handleMarkPaid = (poId) => {
        updatePOs(pos.map(p => p.id === poId ? { ...p, status: 'Paid' } : p));
    };

    const handleUndoPaid = (poId) => {
        updatePOs(pos.map(p => p.id === poId ? { ...p, status: 'Received' } : p));
    };

    const handleUpdateInvoiceDate = (poId, newInvoiceDate) => {
        updatePOs(pos.map(p => {
            if (p.id === poId) {
                // Recalculate due date based on new invoice date and terms
                const termsDays = getTermDays(p.termType, p.termDays);
                const iDate = new Date(newInvoiceDate);
                iDate.setDate(iDate.getDate() + termsDays);
                const dueDate = !isNaN(iDate.getTime()) ? iDate.toISOString().split('T')[0] : '';
                return { ...p, invoiceDate: newInvoiceDate, dueDate };
            }
            return p;
        }));
    };

    const selectedVendor = vendors.find(v => v.id == newPO.vendorId);

    const handleUploadClick = (poId) => {
        const po = pos.find(p => p.id === poId);
        if (!po) return;
        setReceivingPO({
            po,
            items: po.items.map(item => ({ ...item, orderedQty: item.qty, receivedQty: item.qty })),
            invoiceDate: new Date().toISOString().split('T')[0],
            file: null
        });
    };

    const handleReceiveSubmit = async () => {
        if (!receivingPO) return;
        
        const { po, items, invoiceDate, file } = receivingPO;
        if (!invoiceDate) {
            toast.error("Invoice Date is required");
            return;
        }

        const hasBackorders = items.some(item => item.receivedQty < item.orderedQty);

        let finalPoNumber = po.poNumber;
        if (po.poNumber.endsWith('-BO')) {
            finalPoNumber = po.poNumber.replace('-BO', '-1');
            let counter = 1;
            while([...pos, ...deletedPos.map(deletedOrderRecord)].some(p => p.id !== po.id && p.poNumber === finalPoNumber)) {
                counter++;
                finalPoNumber = po.poNumber.replace('-BO', `-${counter}`);
            }
        }

        let newDoc = null;
        if (file) {
            if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
                toast.error('Vendor invoices must be uploaded as PDF files.');
                return;
            }
            if (!documentStorageRootHandle) {
                toast.error('Connect the shared document-storage root in Settings before uploading an invoice.');
                return;
            }
            let base64Data;
            try {
                base64Data = await blobToDataUrl(file);
            } catch (err) {
                console.error('Could not read selected invoice file', err);
                toast.error('The selected invoice PDF could not be read. Re-select the file and make sure it is available on this device.');
                return;
            }

            try {
                const vendor = vendors.find(v => v.id == po.vendorId);
                const vendorName = typeof vendor?.name === 'object' ? vendor.name.name : vendor?.name;
                const storageReference = await storeDocumentFile({
                    rootHandle: documentStorageRootHandle,
                    orgKey,
                    partyType: 'vendors',
                    partyId: vendor?.id ?? po.vendorId,
                    partyName: vendorName || 'Unknown Vendor',
                    businessDate: invoiceDate,
                    direction: 'incoming',
                    documentType: 'invoices',
                    recordId: po.id,
                    recordLabel: `invoice-${finalPoNumber}`,
                    area: 'originals',
                    file,
                    metadata: {
                        vendorId: po.vendorId,
                        purchaseOrderNumber: finalPoNumber,
                        invoiceDate,
                    },
                });
                newDoc = {
                    id: Date.now(),
                    name: file.name,
                    type: 'invoice',
                    data: base64Data,
                    date: new Date().toISOString(),
                    storage: storageReference,
                };
            } catch (err) {
                console.error('Could not store invoice in document-storage', err);
                toast.error(err?.name === 'NotFoundError'
                    ? 'The connected document-storage folder could not be written. Reconnect it in Settings and try again.'
                    : err?.message || 'Failed to store invoice.');
                return;
            }
        }

        const termsDays = getTermDays(po.termType, po.termDays);
        const iDate = new Date(invoiceDate);
        iDate.setDate(iDate.getDate() + termsDays);
        const dueDate = !isNaN(iDate.getTime()) ? iDate.toISOString().split('T')[0] : '';

        const updatedOriginalItems = items
            .filter(item => item.receivedQty > 0)
            .map(item => {
                const { orderedQty, receivedQty, ...rest } = item;
                return { ...rest, qty: receivedQty };
            });
            
        const originalTotal = updatedOriginalItems.reduce((sum, item) => sum + (item.qty * item.unitPrice), 0);

        const updatedOriginalPo = {
            ...po,
            poNumber: finalPoNumber,
            items: updatedOriginalItems,
            totalAmount: originalTotal,
            status: 'Received',
            invoiceDate: invoiceDate,
            dueDate: dueDate,
            documents: newDoc ? [...(po.documents || []), newDoc] : (po.documents || [])
        };

        let newPOsList = pos.map(p => p.id === po.id ? updatedOriginalPo : p);

        if (hasBackorders) {
            const backorderItems = items
                .filter(item => item.orderedQty > item.receivedQty)
                .map(item => {
                    const { orderedQty, receivedQty, ...rest } = item;
                    return { ...rest, qty: orderedQty - receivedQty };
                });
            
            const backorderTotal = backorderItems.reduce((sum, item) => sum + (item.qty * item.unitPrice), 0);

            let boNumber = po.poNumber;
            if (!boNumber.includes('-BO')) {
                boNumber = `${boNumber}-BO`;
            }

            const backorderPo = {
                ...po,
                id: Date.now() + 1,
                poNumber: boNumber,
                generatedPOStorage: null,
                items: backorderItems,
                totalAmount: backorderTotal,
                status: 'Sent',
                invoiceDate: '',
                dueDate: '',
                documents: []
            };

            newPOsList = [...newPOsList, backorderPo];
        }

        updatePOs(newPOsList);
        
        setReceivingPO(null);
        toast.success(hasBackorders ? "Invoice matched & Backorder PO created" : "Invoice matched & PO Received");
    };

    const downloadDocument = async (doc) => {
        const link = document.createElement('a');
        let objectUrl = null;
        if (doc.storage && documentStorageRootHandle) {
            try {
                const storedFile = await getStoredDocumentFile(documentStorageRootHandle, doc.storage);
                objectUrl = URL.createObjectURL(storedFile);
                link.href = objectUrl;
            } catch (error) {
                console.error('Could not open stored invoice; using browser copy', error);
            }
        }
        if (!link.href && doc.data) link.href = doc.data;
        if (!link.href) {
            toast.error('Document file is missing. Reconnect document-storage in Settings.');
            return;
        }
        link.download = doc.name;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    };

    const downloadPO = async (po) => {
        const vendor = vendors.find(v => v.id == po.vendorId);
        const html = await generatePOHtml(po, vendor);

        // Open in new window for printing
        const printWindow = window.open('', '_blank');
        printWindow.document.write(html);
        printWindow.document.close();
        setTimeout(() => printWindow.print(), 500);
    };

    const openPreview = async (po) => {
        const vendor = vendors.find(v => v.id == po.vendorId);
        const html = await generatePOHtml(po, vendor);
        setPreviewHtml(html);
        setPreviewPO(po);
    };

    const closePreview = () => {
        setPreviewPO(null);
        setPreviewHtml('');
    };


    // --- Render Functions ---

    if (viewMode === 'create') {
        const savedPO = newPO.id ? pos.find(p => p.id === newPO.id) : null;
        const deleteBlock = savedPO ? getPurchaseOrderDeleteBlock(savedPO) : '';
        return (
            <>
            <fieldset disabled={isSavingPO} aria-label="Purchase order" className="min-w-0 bg-white dark:bg-gray-800 rounded-lg shadow p-6 max-w-5xl mx-auto space-y-6">
                <div className="flex justify-between items-center border-b pb-4 dark:border-gray-700">
                    <h2 className="text-xl font-bold dark:text-white">{newPO.id ? 'Edit' : 'Create'} Purchase Order</h2>
                    <button disabled={isSavingPO} onClick={() => setViewMode('list')} className="text-gray-500 hover:text-gray-700 dark:text-gray-400">Cancel</button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Vendor</label>
                        {!showNewVendorInput ? (
                            <select
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.vendorId}
                                onChange={(e) => {
                                    if (e.target.value === '__new__') {
                                        setShowNewVendorInput(true);
                                    } else {
                                        handleVendorSelect(e.target.value);
                                    }
                                }}
                            >
                                <option value="">Select Vendor...</option>
                                {vendors.map(v => (
                                    <option key={v.id} value={v.id}>{v.name?.name || v.name}</option>
                                ))}
                                <option value="__new__">+ Create New Vendor</option>
                            </select>
                        ) : (
                            <div className="mt-1 flex gap-2">
                                <input
                                    type="text"
                                    autoFocus
                                    className="flex-1 rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border text-sm"
                                    placeholder="Vendor name..."
                                    value={newVendorName}
                                    onChange={(e) => setNewVendorName(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                            setShowNewVendorInput(false);
                                            setNewVendorName('');
                                        }
                                        if (e.key === 'Enter' && newVendorName.trim()) {
                                            const id = Date.now();
                                            setVendors(prev => [...prev, { id, name: newVendorName.trim() }]);
                                            handleVendorSelect(id);
                                            toast.success(`Vendor "${newVendorName.trim()}" created`);
                                            setNewVendorName('');
                                            setShowNewVendorInput(false);
                                        }
                                    }}
                                />
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!newVendorName.trim()) return;
                                        const id = Date.now();
                                        setVendors(prev => [...prev, { id, name: newVendorName.trim() }]);
                                        handleVendorSelect(id);
                                        toast.success(`Vendor "${newVendorName.trim()}" created`);
                                        setNewVendorName('');
                                        setShowNewVendorInput(false);
                                    }}
                                    className="px-3 py-2 bg-indigo-600 text-white rounded-md text-sm font-medium hover:bg-indigo-700"
                                >
                                    Add
                                </button>
                                <button
                                    type="button"
                                    onClick={() => { setShowNewVendorInput(false); setNewVendorName(''); }}
                                    className="px-2 py-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">PO Number</label>
                        <input
                            type="text"
                            className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                            value={newPO.poNumber}
                            onChange={(e) => setNewPO({ ...newPO, poNumber: e.target.value })}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Order Date</label>
                        <input
                            type="date"
                            className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                            value={newPO.orderDate}
                            onChange={(e) => setNewPO({ ...newPO, orderDate: e.target.value })}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Payment Terms</label>
                        <select
                            className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                            value={newPO.termType}
                            onChange={(e) => setNewPO({ ...newPO, termType: e.target.value })}
                        >
                            {termOptions.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                    </div>
                    {newPO.termType === 'Custom' && (
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Days to Pay</label>
                            <input
                                type="number"
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.termDays}
                                onChange={(e) => setNewPO({ ...newPO, termDays: e.target.value })}
                            />
                        </div>
                    )}
                </div>

                {/* Ship To and Bill To - Separate Sections */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-4 dark:border-gray-700">
                    {/* Ship To */}
                    <div className="space-y-4">
                        <div className="flex justify-between items-center">
                            <h3 className="text-lg font-medium dark:text-white">Ship To</h3>
                            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                                <input 
                                    type="checkbox" 
                                    className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                    checked={newPO.isDropShip || false}
                                    onChange={(e) => setNewPO({...newPO, isDropShip: e.target.checked})}
                                />
                                Drop Ship Order?
                            </label>
                        </div>
                        {newPO.isDropShip && (
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Recipient Name / Company</label>
                                <input
                                    type="text"
                                    placeholder="Enter drop ship recipient name..."
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.dropShipRecipient || ''}
                                    onChange={(e) => setNewPO({ ...newPO, dropShipRecipient: e.target.value })}
                                />
                            </div>
                        )}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Address Line 1</label>
                            <input
                                type="text"
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.shipAddress || ''}
                                onChange={(e) => setNewPO({ ...newPO, shipAddress: e.target.value })}
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Address Line 2</label>
                            <input
                                type="text"
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.shipAddress2 || ''}
                                onChange={(e) => setNewPO({ ...newPO, shipAddress2: e.target.value })}
                            />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">City</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.shipCity || ''}
                                    onChange={(e) => setNewPO({ ...newPO, shipCity: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">State</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.shipState || ''}
                                    onChange={(e) => setNewPO({ ...newPO, shipState: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Zip</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.shipZip || ''}
                                    onChange={(e) => setNewPO({ ...newPO, shipZip: e.target.value })}
                                />
                            </div>
                        </div>
                        {(newPO.shipCountry || newPO.shipPhone) && (
                            <div className="grid grid-cols-2 gap-2">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Country</label>
                                    <input
                                        type="text"
                                        className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                        value={newPO.shipCountry || ''}
                                        onChange={(e) => setNewPO({ ...newPO, shipCountry: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Phone</label>
                                    <input
                                        type="text"
                                        className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                        value={newPO.shipPhone || ''}
                                        onChange={(e) => setNewPO({ ...newPO, shipPhone: e.target.value })}
                                    />
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Bill To */}
                    <div className="space-y-4">
                        <h3 className="text-lg font-medium dark:text-white">Bill To</h3>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Address Line 1</label>
                            <input
                                type="text"
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.billAddress || ''}
                                onChange={(e) => setNewPO({ ...newPO, billAddress: e.target.value })}
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Address Line 2</label>
                            <input
                                type="text"
                                className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                value={newPO.billAddress2 || ''}
                                onChange={(e) => setNewPO({ ...newPO, billAddress2: e.target.value })}
                            />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">City</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.billCity || ''}
                                    onChange={(e) => setNewPO({ ...newPO, billCity: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">State</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.billState || ''}
                                    onChange={(e) => setNewPO({ ...newPO, billState: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Zip</label>
                                <input
                                    type="text"
                                    className="mt-1 block w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border"
                                    value={newPO.billZip || ''}
                                    onChange={(e) => setNewPO({ ...newPO, billZip: e.target.value })}
                                />
                            </div>
                        </div>
                    </div>
                </div>

                {/* Line Items */}
                <div>
                    <div className="flex justify-between items-center mb-2">
                        <h3 className="text-lg font-medium dark:text-white">Items</h3>
                        <button type="button" onClick={handleAddItem} className="text-sm bg-indigo-50 text-indigo-600 px-3 py-1 rounded hover:bg-indigo-100">+ Add Item</button>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-900 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700">
                        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                            <thead className="bg-gray-100 dark:bg-gray-800">
                                <tr>
                                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">SKU</th>
                                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Description</th>
                                    <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Qty</th>
                                    <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Unit Price</th>
                                    <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Amount</th>
                                    <th className="w-10"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                                {newPO.items.map((item) => (
                                    <tr key={item.id}>
                                        <td className="p-2">
                                            <div className="flex flex-col">
                                                {selectedVendor?.products?.length > 0 ? (
                                                    <select
                                                        aria-label="Vendor catalog SKU"
                                                        className="po-catalog-select text-sm border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1 mb-1"
                                                        onChange={(e) => {
                                                            const prod = selectedVendor.products.find(p => p.sku === e.target.value);
                                                            if (prod) handleVendorProductSelect(item.id, prod);
                                                        }}
                                                        value={item.sku}
                                                    >
                                                        <option value="">Select from Catalog...</option>
                                                        {selectedVendor.products.map(product => (
                                                            <option key={product.sku} value={product.sku}
                                                                data-description={product.description || undefined}
                                                                aria-label={[product.sku, product.description].filter(Boolean).join(' - ')}>
                                                                {supportsCatalogPreview || !product.description ? product.sku : product.sku + ' - ' + product.description}
                                                            </option>
                                                        ))}
                                                    </select>
                                                ) : null}
                                                <input
                                                    className="w-full text-sm border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1"
                                                    placeholder="Custom SKU"
                                                    value={item.sku}
                                                    onChange={(e) => updateItem(item.id, 'sku', e.target.value)}
                                                />
                                            </div>
                                        </td>
                                        <td className="p-2">
                                            <input
                                                className="w-full text-sm border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1"
                                                value={item.description}
                                                onChange={(e) => updateItem(item.id, 'description', e.target.value)}
                                            />
                                        </td>
                                        <td className="p-2">
                                            <input
                                                type="number" className="w-full text-sm text-right border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1"
                                                value={item.qty}
                                                onChange={(e) => updateItem(item.id, 'qty', parseFloat(e.target.value))}
                                            />
                                        </td>
                                        <td className="p-2">
                                            <input
                                                type="number" step="0.01" className="w-full text-sm text-right border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1"
                                                value={item.unitPrice}
                                                onChange={(e) => updateItem(item.id, 'unitPrice', parseFloat(e.target.value))}
                                            />
                                        </td>
                                        <td className="p-2 text-right text-sm font-medium dark:text-white">
                                            {formatMoney(item.qty * item.unitPrice)}
                                        </td>
                                        <td className="p-2 text-center">
                                            <button onClick={() => removeItem(item.id)} className="text-red-500 hover:text-red-700"><Trash2 className="w-4 h-4" /></button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot className="bg-gray-50 dark:bg-gray-800">
                                <tr>
                                    <td colSpan={5} className="p-2 text-right font-bold text-gray-700 dark:text-gray-300">Total:</td>
                                    <td className="p-2 text-right font-bold text-indigo-600 dark:text-indigo-400">
                                        {formatMoney(newPO.items.reduce((sum, i) => sum + (i.qty * i.unitPrice), 0))}
                                    </td>
                                    <td></td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>

                {/* Notes */}
                <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Notes</label>
                    <textarea
                        rows={3}
                        className="w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white p-2 border text-sm"
                        placeholder="Optional notes for this purchase order..."
                        value={newPO.notes || ''}
                        onChange={(e) => setNewPO({ ...newPO, notes: e.target.value })}
                    />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 pt-4">
                    <span role="status" className="text-sm text-gray-700 dark:text-gray-300">{saveMessage}</span>
                    <button type="button" disabled={isSavingPO} onClick={savePO} className="bg-indigo-600 text-white px-6 py-2 rounded shadow hover:bg-indigo-700 disabled:cursor-wait">{isSavingPO ? 'Saving…' : 'Save Purchase Order'}</button>
                </div>

                {savedPO && deletePurchaseOrder && (
                    <section aria-labelledby="delete-po-heading" className="mt-10 space-y-2 rounded-lg border border-red-300 p-4 dark:border-red-800">
                        <h3 id="delete-po-heading" className="text-sm font-semibold text-red-700 dark:text-red-300">Delete this order</h3>
                        {deleteBlock ? (
                            <p className="text-sm text-gray-700 dark:text-gray-300">{deleteBlock}</p>
                        ) : (
                            <>
                                <p className="text-sm text-gray-700 dark:text-gray-300">
                                    Moves the saved order to Recently deleted, where you can restore it. You will be asked to confirm first.
                                </p>
                                <button type="button" disabled={isSavingPO}
                                    onClick={() => { setDeleteError(''); setDeleteTargetId(savedPO.id); }}
                                    className="rounded border border-red-600 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-500 dark:text-red-300 dark:hover:bg-red-950">
                                    Delete order…
                                </button>
                            </>
                        )}
                    </section>
                )}
            </fieldset>
            {deleteTarget && (
                <DeletePurchaseOrderDialog po={deleteTarget} vendorName={vendorNameFor(deleteTarget)} busy={deleteBusy}
                    error={deleteError} onCancel={closeDeleteDialog} onConfirm={handleConfirmDelete} />
            )}
            </>
        );
    }

    // --- List View ---
    const renderOrdersList = () => (
        <div className="space-y-6">

            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 bg-white dark:bg-gray-800 p-4 rounded-lg shadow">
                <div>
                    <h2 className="text-xl font-bold text-gray-900 dark:text-white">Purchase Orders</h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Manage your vendor orders</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {restoreDeletedPurchaseOrder && (
                        <button type="button" onClick={() => setShowDeleted(value => !value)} aria-expanded={showDeleted}
                            className="px-4 py-2 rounded border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700">
                            Recently deleted ({deletedPos.length})
                        </button>
                    )}
                    <button onClick={handleCreateStart} className="bg-indigo-600 text-white px-4 py-2 rounded flex items-center gap-2 hover:bg-indigo-700">
                        <Plus className="w-4 h-4" /> New Order
                    </button>
                </div>
            </div>

            {showDeleted && restoreDeletedPurchaseOrder && (
                <section aria-label="Recently deleted purchase orders" className="bg-white dark:bg-gray-800 rounded-lg shadow p-4 space-y-3">
                    <h3 className="font-semibold text-gray-900 dark:text-white">Recently deleted</h3>
                    <p className="text-sm text-gray-600 dark:text-gray-300">These orders are hidden from your list, reports and totals. Restore puts one back exactly as it was.</p>
                    {deletedPos.length === 0 ? (
                        <p className="text-sm text-gray-500 dark:text-gray-400">Nothing has been deleted.</p>
                    ) : (
                        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                            {sortDeletedPurchaseOrders(deletedPos).map(entry => {
                                const po = deletedOrderRecord(entry);
                                const alreadyActive = pos.some(p => p.id === po?.id);
                                return (
                                    <li key={po?.id ?? entry.deletedAt} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                                        <div className="min-w-0">
                                            <p className="font-medium text-gray-900 dark:text-white">{po?.poNumber} · {vendorNameFor(po)}</p>
                                            <p className="text-gray-500 dark:text-gray-400">
                                                {po?.status} · {po?.orderDate ? formatDate(po.orderDate) : 'No date'} · {formatMoney(po?.totalAmount || 0)} · {(po?.items || []).length} line{(po?.items || []).length === 1 ? '' : 's'}
                                                {entry.deletedAt ? ` · deleted ${new Date(entry.deletedAt).toLocaleString()}` : ''}
                                            </p>
                                            {alreadyActive && <p className="text-amber-700 dark:text-amber-300">An active order with the same record already exists, so this one cannot be restored.</p>}
                                        </div>
                                        <button type="button" disabled={restoringId != null || alreadyActive} onClick={() => handleRestoreDeleted(po.id)}
                                            className="inline-flex items-center gap-2 rounded border border-gray-300 px-3 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700">
                                            <ArchiveRestore className="w-4 h-4" /> Restore
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            )}

            <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-4 space-y-4">
                <div className="flex items-center gap-1 overflow-x-auto border-b border-gray-200 dark:border-gray-700">
                    {PURCHASE_ORDER_VIEWS.map(view => (
                        <button
                            key={view.id}
                            type="button"
                            onClick={() => setListView(view.id)}
                            className={`shrink-0 px-3 py-2 text-sm font-medium border-b-2 transition-colors ${listView === view.id
                                ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                                : 'border-transparent text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200'
                            }`}
                        >
                            {view.label}
                        </button>
                    ))}
                </div>

                <div className="flex flex-col lg:flex-row gap-3">
                    <label className="relative flex-1 min-w-0">
                        <span className="sr-only">Search purchase orders</span>
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                        <input
                            type="search"
                            value={listFilters.search}
                            onChange={event => updateListFilter('search', event.target.value)}
                            placeholder="Search PO #, vendor, invoice, SKU, or status"
                            className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                        />
                    </label>

                    <label className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
                        <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Vendor</span>
                        <select
                            value={listFilters.vendorId}
                            onChange={event => updateListFilter('vendorId', event.target.value)}
                            className="min-w-48 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                        >
                            <option value="all">All vendors</option>
                            {[...vendors]
                                .sort((a, b) => String(a.name?.name || a.name).localeCompare(String(b.name?.name || b.name)))
                                .map(vendor => (
                                    <option key={vendor.id} value={vendor.id}>{vendor.name?.name || vendor.name}</option>
                                ))}
                        </select>
                    </label>

                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={() => setShowAdvancedFilters(current => !current)}
                            className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${hasAdvancedListFilters
                                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'
                                : 'border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700'
                            }`}
                            aria-expanded={showAdvancedFilters}
                        >
                            <SlidersHorizontal className="w-4 h-4" /> More filters
                        </button>
                        {hasActiveListFilters && (
                            <button
                                type="button"
                                onClick={resetListFilters}
                                className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
                            >
                                Clear all
                            </button>
                        )}
                    </div>
                </div>

                {(showAdvancedFilters || hasAdvancedListFilters) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-6 gap-3 rounded-lg bg-gray-50 p-3 dark:bg-gray-900/40">
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Order date from</span>
                            <input type="date" value={listFilters.startDate} onChange={event => updateListFilter('startDate', event.target.value)} className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white" />
                        </label>
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Order date through</span>
                            <input type="date" value={listFilters.endDate} onChange={event => updateListFilter('endDate', event.target.value)} className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white" />
                        </label>
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Order stage</span>
                            <select value={listFilters.orderStage} onChange={event => updateListFilter('orderStage', event.target.value)} className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                                <option value="all">Any stage</option>
                                <option value="Draft">Draft</option>
                                <option value="Sent">Sent</option>
                                <option value="Received">Received</option>
                                <option value="Paid">Paid</option>
                            </select>
                        </label>
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Invoice</span>
                            <select value={listFilters.invoiceState} onChange={event => updateListFilter('invoiceState', event.target.value)} className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                                <option value="all">Any invoice state</option>
                                <option value="missing">Missing invoice</option>
                                <option value="uploaded">Invoice received</option>
                            </select>
                        </label>
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Minimum total</span>
                            <input type="number" min="0" step="0.01" value={listFilters.minTotal} onChange={event => updateListFilter('minTotal', event.target.value)} placeholder="$0" className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white" />
                        </label>
                        <label className="space-y-1">
                            <span className="block text-xs font-medium text-gray-500 dark:text-gray-400">Maximum total</span>
                            <input type="number" min="0" step="0.01" value={listFilters.maxTotal} onChange={event => updateListFilter('maxTotal', event.target.value)} placeholder="Any" className="w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white" />
                        </label>
                    </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
                    <OrderLocationKey />
                    {filingPrintables && <span role="status">Filing printable POs…</span>}
                    <span>Showing {processedData.length} of {validPOs.length} purchase orders</span>
                    {activeListFilterLabels.length > 0 && (
                        <div className="flex flex-wrap justify-end gap-1.5" aria-label="Active filters">
                            {activeListFilterLabels.map(label => (
                                <span key={label} className="rounded-full bg-indigo-50 px-2 py-1 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">{label}</span>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-lg shadow overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                        <thead className="bg-gray-50 dark:bg-gray-700">
                            <tr>
                                <th scope="col" title="Confirmed save locations" className="w-px px-2 py-3 text-left align-top text-[10px] font-medium uppercase text-gray-500 dark:text-gray-300">Saved</th>
                                <SortableHeaderCell label="PO #" sortKey="poNumber" currentSort={sortConfig} onSort={handleSort} filterable={false} />
                                <SortableHeaderCell label="Vendor" sortKey="vendorName" currentSort={sortConfig} onSort={handleSort} filterable={false} />
                                <SortableHeaderCell label="Order Date" sortKey="orderDate" currentSort={sortConfig} onSort={handleSort} filterable={false} />
                                <SortableHeaderCell label="Invoice" sortKey="invoiceDate" currentSort={sortConfig} onSort={handleSort} filterable={false} />
                                <SortableHeaderCell label="Status" sortKey="paymentSort" currentSort={sortConfig} onSort={handleSort} filterable={false} />
                                <SortableHeaderCell label="Total" sortKey="totalAmount" currentSort={sortConfig} onSort={handleSort} filterable={false} className="text-right" />
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-300 uppercase">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                            {processedData.map((po) => {
                                const hasDocs = Boolean(po.documents?.length);
                                const { vendorName, hasInvoice, daysUntilDue } = po;

                                return (
                                    <tr key={po.id} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                                        <OrderLocations browser={posSavedInBrowser} backups={backupsByPO.get(po.id)} file={printablePOPath(po)} />
                                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-indigo-600 dark:text-indigo-400">
                                            {po.poNumber}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-white">{vendorName}</td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">{formatDate(po.orderDate)}</td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm">
                                            {po.invoiceDate ? (
                                                <div className="space-y-1">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-xs text-gray-500">Inv:</span>
                                                        <input
                                                            type="date"
                                                            value={po.invoiceDate}
                                                            onChange={(e) => handleUpdateInvoiceDate(po.id, e.target.value)}
                                                            className="text-xs border rounded px-1 py-0.5 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                                                        />
                                                    </div>
                                                    {po.dueDate && (
                                                        <div className="text-xs text-amber-600 dark:text-amber-400">
                                                            Due: {formatDate(po.dueDate)}
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                <button onClick={() => downloadPO(po)} className="text-xs flex items-center gap-1 text-indigo-600 hover:underline">
                                                    <Download className="w-3 h-3" /> PO
                                                </button>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm">
                                            {po.status === 'Paid' ? (
                                                <button
                                                    onClick={() => handleUndoPaid(po.id)}
                                                    className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-200 cursor-pointer"
                                                    title="Click to undo Paid status"
                                                >
                                                    PAID ✕
                                                </button>
                                            ) : hasInvoice ? (
                                                // Has invoice - show status with mark as paid option
                                                daysUntilDue !== null && daysUntilDue < 0 ? (
                                                    <button
                                                        onClick={() => handleMarkPaid(po.id)}
                                                        className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-200 cursor-pointer"
                                                        title="Click to mark as Paid"
                                                    >
                                                        OVERDUE
                                                    </button>
                                                ) : daysUntilDue !== null && daysUntilDue <= 10 ? (
                                                    <button
                                                        onClick={() => handleMarkPaid(po.id)}
                                                        className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-200 cursor-pointer"
                                                        title="Click to mark as Paid"
                                                    >
                                                        {po.paymentLabel}
                                                    </button>
                                                ) : (
                                                    <button
                                                        onClick={() => handleMarkPaid(po.id)}
                                                        className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200 hover:bg-yellow-200 cursor-pointer"
                                                        title="Click to mark as Paid"
                                                    >
                                                        {po.status} {daysUntilDue !== null && `(${daysUntilDue}d)`}
                                                    </button>
                                                )
                                            ) : (
                                                <span className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full 
                                                    ${po.status === 'Sent' ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-800'}`}>
                                                    {po.status}
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-right text-gray-900 dark:text-white font-medium">
                                            {formatMoney(po.totalAmount)}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2">
                                            <button onClick={() => handleEditPO(po)} className="text-gray-400 hover:text-indigo-600" title="View/Edit PO">
                                                <Eye className="w-4 h-4" />
                                            </button>
                                            <button onClick={() => downloadPO(po)} className="text-gray-400 hover:text-indigo-600" title="Download PO">
                                                <Download className="w-4 h-4" />
                                            </button>
                                            <button onClick={() => handleUploadClick(po.id)} className="text-gray-400 hover:text-indigo-600" title="Upload Invoice">
                                                <Upload className="w-4 h-4" />
                                            </button>
                                            {hasDocs && (
                                                <button onClick={() => downloadDocument(po.documents[po.documents.length - 1])} className="text-gray-400 hover:text-indigo-600" title="Download Last Invoice">
                                                    <FileText className="w-4 h-4" />
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                            {processedData.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="px-6 py-12 text-center">
                                        <p className="text-sm font-medium text-gray-700 dark:text-gray-200">No purchase orders match these filters.</p>
                                        <button type="button" onClick={resetListFilters} className="mt-2 text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">Clear filters</button>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );

    // --- Reports View ---
    const renderReports = () => (
        <div className="space-y-6">
            {/* Filters */}
            <div className="bg-white dark:bg-gray-800 p-4 rounded-lg shadow">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Report Filters</h3>
                <div className="flex flex-wrap gap-4 items-end">
                    <div>
                        <label className="block text-xs font-medium text-gray-500 mb-1">Start Date</label>
                        <input type="date" value={reportStartDate} onChange={e => setReportStartDate(e.target.value)} className="p-2 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-500 mb-1">End Date</label>
                        <input type="date" value={reportEndDate} onChange={e => setReportEndDate(e.target.value)} className="p-2 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-500 mb-1">Vendor</label>
                        <select value={reportVendorFilter} onChange={e => setReportVendorFilter(e.target.value)} className="p-2 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white">
                            <option value="all">All Vendors</option>
                            {vendors.map(v => <option key={v.id} value={v.id}>{v.name?.name || v.name}</option>)}
                        </select>
                    </div>
                </div>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-5">
                    <p className="text-xs text-gray-500 uppercase font-medium">Total POs</p>
                    <p className="text-3xl font-bold text-gray-900 dark:text-white mt-1">{reportTotals.totalPOs}</p>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-5">
                    <p className="text-xs text-gray-500 uppercase font-medium">Total Spend</p>
                    <p className="text-3xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{formatMoney(reportTotals.totalSpend)}</p>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-5">
                    <p className="text-xs text-gray-500 uppercase font-medium">Total Items Ordered</p>
                    <p className="text-3xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{reportTotals.totalItems.toLocaleString()}</p>
                </div>
            </div>

            {/* Vendor Summary */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow overflow-hidden">
                <div className="p-4 border-b border-gray-200 dark:border-gray-700">
                    <h3 className="font-bold text-gray-900 dark:text-white">Purchases by Vendor</h3>
                </div>
                <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                        <thead className="bg-gray-50 dark:bg-gray-700">
                            <tr>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Vendor</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">POs</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Items</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Total Spend</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                            {vendorSummary.map((row, i) => (
                                <tr key={i} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                                    <td className="px-6 py-4 text-sm font-medium text-gray-900 dark:text-white">{row.name}</td>
                                    <td className="px-6 py-4 text-sm text-right text-gray-600 dark:text-gray-300">{row.poCount}</td>
                                    <td className="px-6 py-4 text-sm text-right text-gray-600 dark:text-gray-300">{row.items.toLocaleString()}</td>
                                    <td className="px-6 py-4 text-sm text-right font-medium text-gray-900 dark:text-white">{formatMoney(row.totalSpend)}</td>
                                </tr>
                            ))}
                            {vendorSummary.length === 0 && (
                                <tr><td colSpan={4} className="px-6 py-8 text-center text-gray-400">No purchase orders in this date range.</td></tr>
                            )}
                        </tbody>
                        {vendorSummary.length > 1 && (
                            <tfoot className="bg-gray-50 dark:bg-gray-800">
                                <tr>
                                    <td className="px-6 py-3 text-sm font-bold text-gray-900 dark:text-white">Total</td>
                                    <td className="px-6 py-3 text-sm text-right font-bold text-gray-900 dark:text-white">{reportTotals.totalPOs}</td>
                                    <td className="px-6 py-3 text-sm text-right font-bold text-gray-900 dark:text-white">{reportTotals.totalItems.toLocaleString()}</td>
                                    <td className="px-6 py-3 text-sm text-right font-bold text-emerald-600 dark:text-emerald-400">{formatMoney(reportTotals.totalSpend)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </div>

            {/* SKU Summary */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow overflow-hidden">
                <div className="p-4 border-b border-gray-200 dark:border-gray-700">
                    <h3 className="font-bold text-gray-900 dark:text-white">Purchases by SKU</h3>
                </div>
                <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                        <thead className="bg-gray-50 dark:bg-gray-700">
                            <tr>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">SKU</th>
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Vendor(s)</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Orders</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Total Qty</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Total Spend</th>
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Avg Unit Cost</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                            {skuSummary.map((row, i) => (
                                <tr key={i} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                                    <td className="px-6 py-4 text-sm font-medium text-gray-900 dark:text-white">{row.sku}</td>
                                    <td className="px-6 py-4 text-sm text-gray-500 dark:text-gray-400 max-w-[200px] truncate" title={row.vendors}>{row.vendors}</td>
                                    <td className="px-6 py-4 text-sm text-right text-gray-600 dark:text-gray-300">{row.poCount}</td>
                                    <td className="px-6 py-4 text-sm text-right text-gray-600 dark:text-gray-300">{row.totalQty.toLocaleString()}</td>
                                    <td className="px-6 py-4 text-sm text-right font-medium text-gray-900 dark:text-white">{formatMoney(row.totalSpend)}</td>
                                    <td className="px-6 py-4 text-sm text-right text-gray-600 dark:text-gray-300">{formatMoney(row.totalQty > 0 ? row.totalSpend / row.totalQty : 0)}</td>
                                </tr>
                            ))}
                            {skuSummary.length === 0 && (
                                <tr><td colSpan={6} className="px-6 py-8 text-center text-gray-400">No items found in this date range.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );

    // --- Main Return with Tab Bar ---
    return (
        <div className="space-y-6">
            {/* Tab Bar */}
            <div className="flex gap-4 border-b border-gray-200 dark:border-gray-700">
                <button onClick={() => { setActiveSubTab('orders'); setViewMode('list'); }} className={`pb-2 px-4 font-medium ${activeSubTab === 'orders' ? 'border-b-2 border-indigo-600 text-indigo-600' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}>Purchase Orders</button>
                <button onClick={() => setActiveSubTab('reports')} className={`pb-2 px-4 font-medium ${activeSubTab === 'reports' ? 'border-b-2 border-indigo-600 text-indigo-600' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'}`}>Reports</button>
            </div>

            {activeSubTab === 'orders' && renderOrdersList()}
            {activeSubTab === 'reports' && renderReports()}

            {/* Receiving Modal */}
            {receivingPO && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
                    <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-3xl w-full mx-4 p-6 space-y-6 max-h-[90vh] overflow-y-auto">
                        <div className="flex justify-between items-center border-b pb-4 dark:border-gray-700">
                            <h2 className="text-xl font-bold dark:text-white">Receive PO {receivingPO.po.poNumber}</h2>
                            <button onClick={() => setReceivingPO(null)} className="text-gray-500 hover:text-gray-700 dark:text-gray-400">
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Invoice Date</label>
                                <input
                                    type="date"
                                    className="w-full rounded-md border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:text-white p-2 border text-sm"
                                    value={receivingPO.invoiceDate}
                                    onChange={(e) => setReceivingPO({ ...receivingPO, invoiceDate: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Upload Invoice</label>
                                <input
                                    type="file"
                                    accept="application/pdf,.pdf"
                                    className="w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 dark:file:bg-gray-700 dark:file:text-gray-300"
                                    onChange={(e) => setReceivingPO({ ...receivingPO, file: e.target.files?.[0] || null })}
                                />
                            </div>
                        </div>

                        <div>
                            <h3 className="text-lg font-medium dark:text-white mb-2">Verify Items Received</h3>
                            <div className="bg-gray-50 dark:bg-gray-900 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 overflow-x-auto">
                                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                                    <thead className="bg-gray-100 dark:bg-gray-800">
                                        <tr>
                                            <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">SKU</th>
                                            <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Description</th>
                                            <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Ordered</th>
                                            <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Received</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                                        {receivingPO.items.map((item, idx) => (
                                            <tr key={item.id || idx}>
                                                <td className="px-4 py-2 text-sm text-gray-900 dark:text-white">{item.sku}</td>
                                                <td className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">{item.description}</td>
                                                <td className="px-4 py-2 text-sm text-right text-gray-500 dark:text-gray-400">{item.orderedQty}</td>
                                                <td className="px-4 py-2 text-right">
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        max={item.orderedQty}
                                                        className="w-20 text-sm text-right border-gray-300 rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white p-1"
                                                        value={item.receivedQty}
                                                        onChange={(e) => {
                                                            let val = parseFloat(e.target.value);
                                                            if (isNaN(val) || val < 0) val = 0;
                                                            if (val > item.orderedQty) val = item.orderedQty;
                                                            const newItems = [...receivingPO.items];
                                                            newItems[idx] = { ...item, receivedQty: val };
                                                            setReceivingPO({ ...receivingPO, items: newItems });
                                                        }}
                                                    />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <p className="mt-2 text-xs text-gray-500">
                                Any items with a received quantity less than the ordered quantity will automatically be split into a new Backorder PO.
                            </p>
                        </div>

                        <div className="flex justify-end gap-3 pt-4 border-t dark:border-gray-700">
                            <button onClick={() => setReceivingPO(null)} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 dark:bg-gray-700 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-600">Cancel</button>
                            <button onClick={handleReceiveSubmit} className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 border border-transparent rounded-md shadow-sm hover:bg-indigo-700">Receive & Save</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};


export default PurchaseOrderSystem;
