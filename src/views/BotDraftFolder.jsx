import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FolderOpen, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { hasDocumentStoragePermission } from '../utils/documentStorage';

const panel = 'space-y-3 rounded-lg bg-white p-4 shadow dark:bg-gray-800';
const button = 'inline-flex items-center justify-center gap-2 rounded px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';
const secondary = `${button} border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700`;
const muted = 'text-sm text-gray-600 dark:text-gray-300';
const warning = 'text-amber-800 dark:text-amber-300';

function parseFiles(files, parseDraft) {
  const firstFile = new Map();
  return files.map(file => {
    const { draft, errors } = parseDraft(file.text, file.size);
    if (file.readError) return { file, errors: [file.readError] };
    if (!draft) return { file, errors };
    if (firstFile.has(draft.requestId)) {
      return { file, errors: [`Duplicate requestId "${draft.requestId}" also appears in ${firstFile.get(draft.requestId)}.`] };
    }
    firstFile.set(draft.requestId, file.name);
    return { file, draft };
  });
}

export function ProblemCard({ fileName, title, messages }) {
  return (
    <article className={panel}>
      <h3 className={`flex items-center gap-2 font-semibold ${warning}`}><AlertTriangle size={16} /> {title}</h3>
      <p className="break-all">{fileName}</p>
      <ul className="list-disc pl-5 text-sm">{messages.map(message => <li key={message}>{message}</li>)}</ul>
    </article>
  );
}

export function DraftCard({ entry, busy, onDecide, approvedOrder, canApprove, blockers, children }) {
  const { file, draft } = entry;
  const [reason, setReason] = useState('');
  return (
    <article className={panel}>
      <header>
        <h3 className="break-all font-semibold">{file.name}</h3>
        <p className={muted}>Created by {draft.createdBy} · <time dateTime={draft.createdAt}>{draft.createdAt}</time></p>
        <p className={muted}>Request ID <code>{draft.requestId}</code></p>
      </header>
      {children}
      {blockers.length > 0 && (
        <div className={warning}>
          <h4 className="font-semibold">{approvedOrder ? 'Already approved' : 'Approval blocked'}</h4>
          <ul className="list-disc pl-5 text-sm">{blockers.map(message => <li key={message}>{message}</li>)}</ul>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
        {approvedOrder ? (
          <button type="button" className={secondary} disabled={busy} onClick={() => onDecide(file, draft, 'approved', approvedOrder)}>
            <FolderOpen size={16} /> Move file to approved
          </button>
        ) : (
          <>
            <button type="button" className={`${button} bg-indigo-600 text-white hover:bg-indigo-700`}
              disabled={busy || !canApprove} onClick={() => onDecide(file, draft, 'approved')}>
              <Check size={16} /> Approve
            </button>
            <label className={`flex flex-col gap-1 sm:ml-auto ${muted}`}>
              Rejection reason (optional)
              <input className="rounded border border-gray-300 bg-white px-3 py-2 dark:border-gray-600 dark:bg-gray-700"
                value={reason} onChange={event => setReason(event.target.value)} disabled={busy} />
            </label>
            <button type="button" className={`${secondary} text-red-700 dark:text-red-300`} disabled={busy}
              onClick={() => onDecide(file, draft, 'rejected', null, reason.trim())}>
              <X size={16} /> Reject
            </button>
          </>
        )}
      </div>
    </article>
  );
}

export default function BotDraftFolder({
  rootHandle, orgKey, title, folderPath, reviewLabel, listFiles, parseDraft, readOrders, onDecide, renderCard, children,
}) {
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState(null);
  const [busy, setBusy] = useState(false);
  const decisionLock = useRef(false);
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    if (!rootHandle) return;
    let active = true;
    async function load() {
      const finish = result => {
        if (active) setListing({ rootHandle, revision, ...result });
      };
      try {
        const granted = await hasDocumentStoragePermission(rootHandle, 'readwrite');
        if (!active) return;
        if (!granted) {
          finish({ status: 'disconnected' });
          return;
        }
        const [{ folderExists, files }, orders] = await Promise.all([
          listFiles({ rootHandle, orgKey }), readOrders?.(),
        ]);
        finish({ status: 'ready', folderExists, orders, entries: parseFiles(files, parseDraft) });
      } catch (error) {
        finish({ status: 'error', message: error?.message || 'Could not read the draft folder.' });
      }
    }
    load();
    return () => { active = false; };
  }, [rootHandle, orgKey, revision, listFiles, parseDraft, readOrders]);

  async function reconnect() {
    try {
      await rootHandle.requestPermission({ mode: 'readwrite' });
    } catch (error) {
      toast.error(error?.message || 'Could not reconnect the document-storage folder.');
    } finally {
      refresh();
    }
  }

  async function decide(...args) {
    if (decisionLock.current) return;
    decisionLock.current = true;
    setBusy(true);
    try {
      if (!await hasDocumentStoragePermission(rootHandle, 'readwrite')) {
        toast.warning('Reconnect the document-storage folder in Settings.');
        return;
      }
      await onDecide(...args);
    } catch (error) {
      toast.error(error?.message || 'Could not complete the decision.');
    } finally {
      refresh();
      setBusy(false);
      decisionLock.current = false;
    }
  }

  const current = listing?.rootHandle === rootHandle && listing?.revision === revision ? listing : null;
  const disconnected = !rootHandle || current?.status === 'disconnected';
  let content;
  if (disconnected) {
    content = (
      <div className={panel}>
        <p>{rootHandle ? 'Reconnect' : 'Connect'} the document-storage folder in Settings to review {reviewLabel}.</p>
        {rootHandle && <button type="button" className={secondary} onClick={reconnect}><FolderOpen size={16} /> Reconnect folder</button>}
      </div>
    );
  } else if (!current) {
    content = <p role="status" className={panel}>Loading drafts…</p>;
  } else if (current.status === 'error') {
    content = <p role="alert" className={panel}>{current.message}</p>;
  } else if (!current.entries.length) {
    content = <p className={panel}>{current.folderExists ? 'No drafts to review.' : `No drafts yet. They will appear here when the ${folderPath.split('/').pop()} folder contains a draft.`}</p>;
  } else {
    content = current.entries.map(entry => entry.errors
      ? <ProblemCard key={entry.file.name} fileName={entry.file.name} title="Invalid draft" messages={entry.errors} />
      : renderCard({ entry, busy, onDecide: decide }, current.orders));
  }

  return (
    <div className="space-y-6 text-gray-900 dark:text-gray-100">
      <section className="space-y-4">
        <header className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
          <div>
            <h2 className="text-xl font-bold">{title}</h2>
            <p className={`break-all ${muted}`}>{folderPath}</p>
          </div>
          {!disconnected && <button type="button" className={secondary} disabled={busy || !current} onClick={refresh}>
            <RefreshCw size={16} /> Refresh
          </button>}
        </header>
        {content}
      </section>
      {!disconnected && children?.({ revision, refresh })}
    </div>
  );
}
