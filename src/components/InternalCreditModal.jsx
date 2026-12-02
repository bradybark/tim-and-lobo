import { useState } from 'react';
import { getCreditRecipients, unpaidInvoicesForMonth } from '../utils/internalOrders';

export default function InternalCreditModal({ credit, customers, invoices, orders, onClose, onSave }) {
  const recipients = getCreditRecipients(customers);
  const [recipientKey, setRecipientKey] = useState(String(credit?.customerId ?? ''));
  const [date, setDate] = useState(credit?.date ?? new Date().toLocaleDateString('en-CA'));
  const recipient = recipients.find(customer => String(customer.id ?? customer.company) === recipientKey);
  const matchingInvoices = unpaidInvoicesForMonth(invoices, orders, recipient?.id, date);
  const fieldClass = 'mt-1 block w-full rounded border p-2 dark:bg-gray-700 dark:border-gray-600';

  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = Number(form.get('amount'));
    if (!recipient || !Number.isFinite(amount) || amount <= 0) return;
    const invoice = matchingInvoices.find(item => String(item.id) === form.get('invoice'));
    if (matchingInvoices.length && !invoice) return;
    onSave(recipient, { date, amount, memo: form.get('memo').trim() }, invoice);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="credit-title" className="w-full max-w-md space-y-4 rounded-xl bg-white p-6 shadow-2xl dark:bg-gray-800 dark:text-white">
        <h2 id="credit-title" className="text-xl font-bold">{credit ? 'Edit Credit' : 'New Credit'}</h2>
        <label className="block text-sm">Partner company
          <select autoFocus name="recipient" required value={recipientKey} onChange={event => setRecipientKey(event.target.value)} className={fieldClass}>
            <option value="">Select partner…</option>
            {recipients.map(customer => <option key={customer.id ?? customer.company} value={customer.id ?? customer.company}>{customer.company}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label className="block text-sm">Date
            <input name="date" type="date" required value={date} onChange={event => setDate(event.target.value)} className={fieldClass} />
          </label>
          <label className="block text-sm">Credit amount ($)
            <input name="amount" type="number" min="0.01" step="0.01" required defaultValue={credit?.amount} className={fieldClass} />
          </label>
        </div>
        {recipient && date && (matchingInvoices.length ? (
          <label className="block text-sm">Apply to unpaid invoice
            <select key={matchingInvoices.map(invoice => invoice.id).join('|')} name="invoice" required defaultValue={matchingInvoices.length === 1 ? matchingInvoices[0].id : ''} className={fieldClass}>
              <option value="" disabled>Select invoice…</option>
              {matchingInvoices.map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.id} · ${invoice.total.toFixed(2)}</option>)}
            </select>
          </label>
        ) : <p className="text-sm text-gray-500">This credit will appear on the next internal invoice for {date.slice(0, 7)}.</p>)}
        <label className="block text-sm">Memo (optional)
          <input name="memo" defaultValue={credit?.memo} className={fieldClass} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded px-4 py-2">Cancel</button>
          <button type="submit" className="rounded bg-purple-600 px-4 py-2 text-white hover:bg-purple-700">Save Credit</button>
        </div>
      </form>
    </div>
  );
}
