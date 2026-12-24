// Shared by the outgoing order editor and approval of Lobo customer orders.
// Keep the request identity when an approved order is edited or invoiced.
export function createOutgoingOrderForm(order) {
  return {
    id: order?.id || Date.now(),
    date: order?.date || new Date().toISOString().split('T')[0],
    poNumber: order?.poNumber || '',
    invoiceNumber: order?.invoiceNumber || '',
    customerId: order?.customerId || '',
    paymentTerms: order?.paymentTerms || 'Due on Receipt',
    items: order?.items || [],
    processingFee: order?.processingFee || 0,
    shippingCost: order?.shippingCost || 0,
    isPartnerShipping: order?.isPartnerShipping || false,
    adjustment: order?.adjustment || 0,
    adjustmentNote: order?.adjustmentNote || '',
    tracking: order?.tracking || '',
    shippingCompany: order?.shippingCompany || '',
    isPaid: order?.isPaid || false,
    filePO: order?.filePO || null,
    fileInvoice: order?.fileInvoice || null,
    filePOStorage: order?.filePOStorage || null,
    fileInvoiceStorage: order?.fileInvoiceStorage || null,
    parentOrderId: order?.parentOrderId || null,
    rootOrderId: order?.rootOrderId || null,
    isBackorder: order?.isBackorder || false,
    backorderSequence: order?.backorderSequence || null,
    backorderStatus: order?.backorderStatus || null,
    ...(order?.sourceRequestId && { sourceRequestId: order.sourceRequestId, createdBy: order.createdBy }),
  };
}
