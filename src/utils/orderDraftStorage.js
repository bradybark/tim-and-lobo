import { appendDraftOutgoingOrder, parseLoboOrderDraftText } from './botLoboOrderDrafts.js';
import { checkOrderDraftFile, moveOrderDraftFile } from './documentStorage.js';

// The reviewed text is the only draft input. Filing can be retried independently
// of creation, even after a refresh or a second window approving the same file.
export async function decideOrderDraft({
  rootHandle, orgKey, file, decision, approvedOrder, reason = '', context, updateOrders, readOrders,
}) {
  const { draft, errors } = parseLoboOrderDraftText(file.text, file.size);
  if (!draft) throw new Error(errors.join(' '));
  const { requestId } = draft;
  const options = { rootHandle, orgKey, fileName: file.name, expectedText: file.text, decision };
  const matchesRequest = order => order?.sourceRequestId === requestId;
  if (decision === 'rejected') {
    if ((await readOrders()).some(matchesRequest)) throw new Error('This request was already approved.');
    return moveOrderDraftFile({ ...options, details: { requestId, reason: reason.trim() } });
  }
  if (decision !== 'approved') throw new Error('The decision must be approved or rejected.');

  let order = approvedOrder;
  if (!order) {
    await checkOrderDraftFile(options);
    let existing;
    await updateOrders(current => {
      existing = current.find(matchesRequest);
      if (existing) return current;
      const result = appendDraftOutgoingOrder(current, draft, context);
      order = result.order;
      return result.outgoingOrders;
    });
    if (existing) return { alreadyApproved: true, order: existing };
  }

  // Read back after the transaction commits. The recovery button only takes
  // this path and can never create a replacement if the order disappeared.
  const saved = (await readOrders()).find(matchesRequest);
  if (order?.id == null || saved?.id !== order.id) {
    throw new Error('Could not verify the saved order. The draft was left in place.');
  }
  const details = { requestId, orderId: saved.id, poNumber: saved.poNumber };
  try {
    const result = await moveOrderDraftFile({ ...options, details });
    return { ...result, order: saved };
  } catch (error) {
    throw new Error(`Order ${saved.poNumber} was saved, but the draft could not be moved. ${error.message}`, { cause: error });
  }
}
