const DOCUMENT_STORAGE_ROOT_NAME = 'document-storage';
export const COMPANY_LOGO_CHANGED_EVENT = 'tim-and-lobo:company-logo-changed';

const KNOWN_ORGANIZATION_FOLDERS = {
  lobo: 'lobo',
  'company-a': 'lobo',
  tim: 'timothys-toolbox',
  timothy: 'timothys-toolbox',
  'timothys-toolbox': 'timothys-toolbox',
  'company-b': 'timothys-toolbox',
};

const MIME_EXTENSIONS = {
  'application/pdf': 'pdf',
  'text/html': 'html',
  'text/plain': 'txt',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

const invalidPathCharacters = /[<>:"/\\|?*]/g;

export const getDocumentStorageRootName = () => DOCUMENT_STORAGE_ROOT_NAME;

export const isDocumentStorageRootName = (name) => name === DOCUMENT_STORAGE_ROOT_NAME;

export const sanitizePathSegment = (value, fallback = 'unknown') => {
  const cleaned = String(value ?? '')
    .trim()
    .split('')
    .filter(character => character.charCodeAt(0) >= 32)
    .join('')
    .replace(invalidPathCharacters, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[. -]+|[. -]+$/g, '')
    .toLowerCase();
  return cleaned || fallback;
};

export const getOrganizationStorageFolder = (orgKey) => {
  const normalized = sanitizePathSegment(orgKey, 'organization');
  if (KNOWN_ORGANIZATION_FOLDERS[normalized]) {
    return KNOWN_ORGANIZATION_FOLDERS[normalized];
  }
  if (normalized.includes('lobo')) return 'lobo';
  if (normalized.includes('tim')) return 'timothys-toolbox';
  return normalized;
};

export const getOrganizationDocumentStoragePath = (rootHandle, orgKey) =>
  `${rootHandle?.name || DOCUMENT_STORAGE_ROOT_NAME}/${getOrganizationStorageFolder(orgKey)}`;

export const hasDocumentStoragePermission = async (rootHandle, mode = 'read') => {
  if (!rootHandle || typeof rootHandle.queryPermission !== 'function') return false;
  try {
    return await rootHandle.queryPermission({ mode }) === 'granted';
  } catch {
    return false;
  }
};

const getBusinessYear = (businessDate) => {
  const match = String(businessDate ?? '').match(/^(\d{4})-/);
  if (match) return match[1];
  const parsed = new Date(businessDate);
  if (!Number.isNaN(parsed.getTime())) return String(parsed.getFullYear());
  throw new Error('A valid PO or invoice business date is required before storing a document.');
};

export const ensurePermission = async (rootHandle, mode = 'readwrite', requestIfNeeded = true) => {
  if (!rootHandle) {
    throw new Error('Connect the document-storage root in Settings before uploading documents.');
  }

  const permissionOptions = { mode };
  if (typeof rootHandle.queryPermission === 'function') {
    const existing = await rootHandle.queryPermission(permissionOptions);
    if (existing === 'granted') return;
  }
  if (requestIfNeeded && typeof rootHandle.requestPermission === 'function') {
    const requested = await rootHandle.requestPermission(permissionOptions);
    if (requested === 'granted') return;
  }
  throw new Error('Permission to the document-storage root is required. Reconnect it in Settings.');
};

const getOrCreateDirectory = async (parentHandle, name) =>
  parentHandle.getDirectoryHandle(name, { create: true });

export const walkDirectories = async (rootHandle, segments, create = false) => {
  let current = rootHandle;
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, create ? { create: true } : undefined);
  }
  return current;
};

export const readOptionalFile = async (directory, name) => {
  try {
    return await (await directory.getFileHandle(name)).getFile();
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
};

export const writeFile = async (directoryHandle, fileName, contents, onlyIfEmpty = false) => {
  const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable(onlyIfEmpty ? { mode: 'exclusive' } : undefined);
  try {
    if (onlyIfEmpty && (await fileHandle.getFile()).size) {
      throw new Error('Another writer filled this file. Retry to adopt its saved copy.');
    }
    await writable.write(contents);
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
};

const extensionFor = (file) => {
  const existing = String(file.name || '').match(/\.([a-z0-9]{1,10})$/i)?.[1];
  return existing?.toLowerCase() || MIME_EXTENSIONS[file.type] || 'bin';
};

const limitPathSegment = (value, fallback, maxLength) =>
  sanitizePathSegment(value, fallback).slice(0, maxLength).replace(/[. -]+$/g, '') || fallback;

export const checksumSha256 = async (file) => {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

const dataUrlToBlob = (dataUrl) => {
  const [header, encoded] = String(dataUrl).split(',');
  const mimeType = header?.match(/^data:([^;]+);base64$/)?.[1];
  if (!mimeType || !encoded) throw new Error('The stored company logo is not a valid image.');
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
};

const normalizeLogoBlob = (logo) => {
  if (!logo) return null;
  if (logo instanceof Blob) return logo;
  if (typeof logo === 'string' && logo.startsWith('data:')) return dataUrlToBlob(logo);
  throw new Error('The company logo format is not supported.');
};

export const initializeDocumentStorageRoot = async (rootHandle) => {
  if (!isDocumentStorageRootName(rootHandle?.name)) {
    throw new Error(`Select the folder named exactly ${DOCUMENT_STORAGE_ROOT_NAME}.`);
  }
  await ensurePermission(rootHandle);
  for (const organization of ['lobo', 'timothys-toolbox']) {
    const organizationHandle = await getOrCreateDirectory(rootHandle, organization);
    await getOrCreateDirectory(organizationHandle, 'customers');
    await getOrCreateDirectory(organizationHandle, 'vendors');
    await getOrCreateDirectory(organizationHandle, 'company-profile');
  }
};

export const storeCompanyProfile = async ({ rootHandle, orgKey, profile, logo }) => {
  await ensurePermission(rootHandle);
  const organization = getOrganizationStorageFolder(orgKey);
  const directory = await walkDirectories(rootHandle, [organization, 'company-profile'], true);
  const storedAt = new Date().toISOString();
  const logoBlob = normalizeLogoBlob(logo);
  let logoMetadata = null;

  if (logoBlob) {
    const extension = extensionFor(logoBlob);
    const storedName = `logo.${extension}`;
    await writeFile(directory, storedName, logoBlob);
    logoMetadata = {
      originalName: logoBlob.name || storedName,
      storedName,
      mimeType: logoBlob.type || 'application/octet-stream',
      size: logoBlob.size,
      lastModified: logoBlob.lastModified || null,
      checksumSha256: await checksumSha256(logoBlob),
    };
  }

  const payload = {
    schemaVersion: 1,
    organization,
    profile: profile || {},
    logo: logoMetadata,
    updatedAt: storedAt,
  };
  await writeFile(
    directory,
    'profile.json',
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
  );
  return payload;
};

export const readCompanyProfile = async ({ rootHandle, orgKey }) => {
  await ensurePermission(rootHandle, 'read', false);
  const organization = getOrganizationStorageFolder(orgKey);
  try {
    const directory = await walkDirectories(rootHandle, [organization, 'company-profile'], false);
    const profileHandle = await directory.getFileHandle('profile.json');
    const profileFile = await profileHandle.getFile();
    const payload = JSON.parse(await profileFile.text());
    let logo = null;
    if (payload.logo?.storedName) {
      try {
        const logoHandle = await directory.getFileHandle(payload.logo.storedName);
        const file = await logoHandle.getFile();
        // A OneDrive-backed File can block an IndexedDB write while Chrome
        // resolves the external file. Keep the cached logo self-contained.
        logo = new File([await file.arrayBuffer()], file.name, { type: file.type, lastModified: file.lastModified });
      } catch (logoError) {
        if (logoError?.name !== 'NotFoundError') throw logoError;
      }
    }
    return { ...payload, profile: payload.profile || {}, logo };
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
};

export const storeDocumentFile = async ({
  rootHandle,
  orgKey,
  partyType,
  partyId,
  partyName,
  businessDate,
  direction,
  documentType,
  recordId,
  recordLabel,
  area = 'originals',
  file,
  metadata = {},
  preservePrintable = false,
  botInvoiceKey,
}) => {
  await ensurePermission(rootHandle, 'readwrite', !preservePrintable);
  if (!(file instanceof Blob)) throw new Error('A valid document file is required.');
  if (!['customers', 'vendors'].includes(partyType)) throw new Error('Document party type must be customers or vendors.');
  if (!['incoming', 'outgoing'].includes(direction)) throw new Error('Document direction must be incoming or outgoing.');

  const organizationFolder = getOrganizationStorageFolder(orgKey);
  const year = getBusinessYear(businessDate);
  const safeArea = sanitizePathSegment(area, 'originals');
  const extension = extensionFor(file);
  const baseName = String(file.name || `${documentType}.${extension}`).replace(/\.[^.]+$/, '');
  if (botInvoiceKey && !/^[a-f0-9]{64}$/.test(botInvoiceKey)) throw new Error('Invalid invoice file key.');
  const fileName = botInvoiceKey ? `bot-${botInvoiceKey}.pdf` : `${limitPathSegment(baseName, documentType, 64)}.${extension}`;
  const preserveExisting = preservePrintable || Boolean(botInvoiceKey);

  // Keep the physical path compact. OneDrive roots are often already deeply
  // nested, and the older descriptive hierarchy could exceed Windows' path
  // length limit and surface as a misleading NotFoundError. Human-readable
  // party and record labels remain available in record.json.
  const recordFolder = limitPathSegment(recordId, 'record', 48);
  const directorySegments = [
    organizationFolder,
    partyType,
    year,
    `${direction}-${sanitizePathSegment(documentType, 'documents')}`,
    recordFolder,
    safeArea,
  ];
  const directoryHandle = await walkDirectories(rootHandle, directorySegments, true);
  const existingFile = preserveExisting ? await readOptionalFile(directoryHandle, fileName) : null;
  let storedFile = file;
  if (existingFile?.size && botInvoiceKey) {
    if (await checksumSha256(existingFile) !== await checksumSha256(file)) {
      throw new Error('The stored invoice differs from the reviewed PDF.');
    }
    storedFile = existingFile;
  } else if (existingFile?.size) {
    // A previous run can finish the HTML before the manifest or database commits.
    const title = (await existingFile.text()).match(/<title>([\s\S]*?)<\/title>/i)?.[1];
    const escapedLabel = String(recordLabel).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    if (![recordLabel, escapedLabel].some(label => title === 'Purchase Order ' + label)) {
      throw new Error('A different file already occupies the PO document path.');
    }
    storedFile = existingFile;
  } else {
    await writeFile(directoryHandle, fileName, file, preserveExisting);
  }

  const storedAt = new Date().toISOString();
  const checksum = await checksumSha256(storedFile);
  const relativePath = [...directorySegments, fileName].join('/');
  const recordDirectorySegments = directorySegments.slice(0, -1);
  const manifest = {
    schemaVersion: 1,
    organization: organizationFolder,
    party: { type: partyType, id: partyId, name: partyName },
    businessDate,
    year,
    direction,
    documentType,
    record: { id: recordId, label: recordLabel },
    file: {
      area: safeArea,
      originalName: file.name || fileName,
      storedName: fileName,
      mimeType: file.type || 'application/octet-stream',
      size: storedFile.size,
      lastModified: storedFile.lastModified || null,
      checksumSha256: checksum,
      relativePath,
    },
    sourceMetadata: metadata,
    storedAt,
  };
  const recordDirectory = await walkDirectories(rootHandle, recordDirectorySegments, true);
  let manifestName = botInvoiceKey ? fileName + '.json' : 'record.json';
  let existingManifest = preserveExisting ? await readOptionalFile(recordDirectory, manifestName) : null;
  if (existingManifest?.size) {
    const prior = JSON.parse(await existingManifest.text());
    if (prior.file?.relativePath !== relativePath) {
      manifestName = fileName + '.json';
      existingManifest = await readOptionalFile(recordDirectory, manifestName);
    }
  }
  if (!existingManifest?.size) {
    await writeFile(recordDirectory, manifestName, new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), preserveExisting);
  } else {
    const prior = JSON.parse(await existingManifest.text());
    if (prior.file?.relativePath !== relativePath || String(prior.record?.id) !== String(recordId)) {
      throw new Error('A different record already occupies the PO manifest path.');
    }
  }

  return {
    storageVersion: 2,
    ...(botInvoiceKey && { botInvoiceKey }),
    relativePath,
    manifestPath: [...recordDirectorySegments, manifestName].join('/'),
    routing: {
      organization: organizationFolder,
      partyType,
      partyId,
      businessDate,
      direction,
      documentType,
      recordId,
      recordLabel,
      area: safeArea,
    },
    originalName: file.name || fileName,
    storedName: fileName,
    mimeType: file.type || 'application/octet-stream',
    size: storedFile.size,
    lastModified: storedFile.lastModified || null,
    checksumSha256: checksum,
    storedAt,
  };
};

// Manual receiving and bot intake file vendor originals with identical routing.
export function storeVendorInvoiceFile({ rootHandle, orgKey, po, poNumber = po.poNumber, vendor, invoiceDate, file, botInvoiceKey }) {
  const vendorName = typeof vendor?.name === 'string' ? vendor.name : vendor?.name?.name;
  return storeDocumentFile({
    rootHandle, orgKey, partyType: 'vendors', partyId: vendor?.id ?? po.vendorId,
    partyName: vendorName || 'Unknown Vendor', businessDate: invoiceDate, direction: 'incoming',
    documentType: 'invoices', recordId: po.id, recordLabel: `invoice-${poNumber}`,
    area: 'originals', file, botInvoiceKey,
    metadata: { vendorId: po.vendorId, purchaseOrderNumber: poNumber, invoiceDate },
  });
}

export const getStoredDocumentFile = async (rootHandle, storageReference, requestIfNeeded = true) => {
  await ensurePermission(rootHandle, 'read', requestIfNeeded);
  const path = storageReference?.relativePath;
  if (!path) throw new Error('This record does not contain a document-storage path.');
  const segments = path.split('/').filter(Boolean);
  const fileName = segments.pop();
  const directoryHandle = await walkDirectories(rootHandle, segments, false);
  const fileHandle = await directoryHandle.getFileHandle(fileName);
  return fileHandle.getFile();
};

// --- Bot draft inboxes -----------------------------------------------------
// Each inbox is read without creating directories. Only a decision creates an
// archive folder, and only a verified, unchanged draft may leave the inbox.
export const PO_DRAFTS_FOLDER = 'po-drafts';
export const ORDER_DRAFTS_FOLDER = 'order-drafts';
export const PO_DRAFT_DECISION_FOLDERS = ['approved', 'rejected'];
const DRAFT_READ_LIMIT_BYTES = 256 * 1024;

export const getPoDraftFolderPath = (rootHandle, orgKey) =>
  `${getOrganizationDocumentStoragePath(rootHandle, orgKey)}/${PO_DRAFTS_FOLDER}`;

export const getOrderDraftFolderPath = (rootHandle, orgKey) =>
  `${getOrganizationDocumentStoragePath(rootHandle, orgKey)}/${ORDER_DRAFTS_FOLDER}`;

function checkOrderDraftOrg(orgKey) {
  if (orgKey !== 'lobo') throw new Error('Customer order drafts are only available for Lobo.');
}

export const listPoDraftFiles = options => listDraftFiles(PO_DRAFTS_FOLDER, options);
export const listOrderDraftFiles = async options => {
  checkOrderDraftOrg(options.orgKey);
  return listDraftFiles(ORDER_DRAFTS_FOLDER, options);
};

// Files over the size limit are reported without being read.
const listDraftFiles = async (folder, { rootHandle, orgKey }) => {
  await ensurePermission(rootHandle, 'read', false);
  const organization = getOrganizationStorageFolder(orgKey);
  let directory;
  try {
    directory = await walkDirectories(rootHandle, [organization, folder], false);
  } catch (error) {
    if (error?.name === 'NotFoundError') return { folderExists: false, files: [] };
    throw error;
  }
  const files = [];
  for await (const [name, handle] of directory.entries()) {
    if (handle.kind !== 'file' || !/\.json$/i.test(name)) continue;
    try {
      const file = await handle.getFile();
      files.push({
        name,
        size: file.size,
        lastModified: file.lastModified || null,
        text: file.size > DRAFT_READ_LIMIT_BYTES ? null : await file.text(),
      });
    } catch (error) {
      files.push({ name, size: 0, lastModified: null, text: null, readError: error?.message || 'The file could not be read.' });
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { folderExists: true, files };
};

export const movePoDraftFile = options => moveDraftFile(PO_DRAFTS_FOLDER, options);
export const moveOrderDraftFile = async options => {
  checkOrderDraftOrg(options.orgKey);
  return moveDraftFile(ORDER_DRAFTS_FOLDER, options);
};

// Check before committing an order as well as when archiving the file. A bot
// may have replaced the file while the owner was reviewing the card.
export async function checkOrderDraftFile(options) {
  checkOrderDraftOrg(options.orgKey);
  await readReviewedDraft(ORDER_DRAFTS_FOLDER, options, false);
}

async function readReviewedDraft(folder, { rootHandle, orgKey, fileName, expectedText }, requestPermission) {
  if (!fileName || /[\\/]/.test(fileName)) throw new Error('Invalid draft file name.');
  if (folder === ORDER_DRAFTS_FOLDER && !/\.json$/i.test(fileName)) throw new Error('Invalid draft file name.');
  await ensurePermission(rootHandle, 'readwrite', requestPermission);
  const organization = getOrganizationStorageFolder(orgKey);
  const source = await walkDirectories(rootHandle, [organization, folder], false);
  const file = await (await source.getFileHandle(fileName)).getFile();
  if (folder === ORDER_DRAFTS_FOLDER && (typeof expectedText !== 'string' || file.size > DRAFT_READ_LIMIT_BYTES)) {
    throw new Error('Refresh and review this draft before deciding.');
  }
  const currentText = await file.text();
  if (typeof expectedText === 'string' && currentText !== expectedText) {
    throw new Error('The draft file changed after it was loaded. Refresh the list before deciding.');
  }
  return { source, currentText };
}

// Moves a handled draft into approved/ or rejected/ without losing it: the
// original text is copied and read back first, a small .result.json note is
// written beside it, and the source is removed only if it is still unchanged.
const moveDraftFile = async (folder, options) => {
  const { fileName, decision, details = {} } = options;
  if (!PO_DRAFT_DECISION_FOLDERS.includes(decision)) throw new Error('The decision must be approved or rejected.');
  const { source, currentText } = await readReviewedDraft(folder, options, true);

  const destination = await getOrCreateDirectory(source, decision);
  const baseName = fileName.replace(/\.json$/i, '');
  let destinationName = fileName;
  let noteName = baseName + '.result.json';
  let suffix = Date.now();
  while (await readOptionalFile(destination, destinationName) || await readOptionalFile(destination, noteName)) {
    const suffixedBase = `${baseName}.${suffix++}`;
    destinationName = suffixedBase + '.json';
    noteName = suffixedBase + '.result.json';
  }
  await writeFile(destination, destinationName, new Blob([currentText], { type: 'application/json' }), true);
  const copied = await (await destination.getFileHandle(destinationName)).getFile();
  if (await copied.text() !== currentText) {
    throw new Error('The copy in the decision folder did not match the draft. The original was left in place.');
  }

  try {
    const note = { schemaVersion: 1, decision, decidedAt: new Date().toISOString(), originalFile: fileName, ...details };
    const noteText = JSON.stringify(note, null, 2);
    await writeFile(destination, noteName, new Blob([noteText], { type: 'application/json' }), true);
    if (folder === ORDER_DRAFTS_FOLDER) {
      const savedNote = await readOptionalFile(destination, noteName);
      if (!savedNote || await savedNote.text() !== noteText) {
        throw new Error('Could not verify the draft decision note. The original was left in place.');
      }
    }
  } catch (error) {
    if (folder === ORDER_DRAFTS_FOLDER) throw error;
    console.warn('Could not write the draft decision note', error);
  }

  const latest = await (await source.getFileHandle(fileName)).getFile();
  if (await latest.text() !== currentText) {
    throw new Error('The draft file changed while it was being moved. Refresh the list before deciding.');
  }
  await source.removeEntry(fileName);
  return { movedTo: `${folder}/${decision}/${destinationName}` };
};
