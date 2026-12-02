const creditRecipients = [
  { company: 'Trackside', matches: /^trackside\b/i },
  { company: "Timothy's Toolbox", matches: /^timothy(?:['’]?s\b|\s+toolbox\b|$)/i },
];

export function getCreditRecipients(customers) {
  return creditRecipients.flatMap(({ company, matches }) => {
    const existing = customers.filter(customer => matches.test(customer.company?.trim()));
    return existing.length ? existing : [{ company }];
  });
}

export function internalOrderAmounts(order) {
  const revenue = order.type === 'credit' ? -order.amount : order.count * order.price;
  const cost = order.type === 'credit' ? 0 : order.count * order.unitCost;
  return { revenue, profit: revenue - cost };
}

function creditLine(credit) {
  return { type: 'credit', id: credit.id, date: credit.date, sku: 'Credit', memo: credit.memo, ...internalOrderAmounts(credit) };
}

export function invoiceMonth(invoice, orders) {
  if (invoice.billingMonth) return invoice.billingMonth;
  const linkedIds = new Set(invoice.orderIds);
  const months = new Set(orders.filter(order => linkedIds.has(order.id) && order.date).map(order => order.date.slice(0, 7)));
  return months.size === 1 ? [...months][0] : invoice.date?.slice(0, 7);
}

export function unpaidInvoicesForMonth(invoices, orders, customerId, date) {
  if (customerId == null || !date) return [];
  return invoices.filter(invoice => !invoice.isPaid && Array.isArray(invoice.orderIds) &&
    String(invoice.customerId) === String(customerId) && invoiceMonth(invoice, orders) === date.slice(0, 7));
}

export function addInvoiceCredit(invoice, credit) {
  if (invoice.isPaid || invoice.orderIds.includes(credit.id)) return invoice;
  return {
    ...invoice,
    billingMonth: credit.date.slice(0, 7),
    items: [...invoice.items, creditLine(credit)],
    orderIds: [...invoice.orderIds, credit.id],
    total: (Math.round(invoice.total * 100) - Math.round(credit.amount * 100)) / 100,
  };
}

export function summarizeInternalOrders(orders) {
  const products = new Map();
  const credits = [];
  let totalOwed = 0;
  let totalProfit = 0;
  for (const order of orders) {
    const { revenue, profit } = internalOrderAmounts(order);
    totalOwed += revenue;
    totalProfit += profit;
    if (order.type === 'credit') {
      credits.push(creditLine(order));
      continue;
    }
    const item = products.get(order.sku) || { sku: order.sku, count: 0, revenue: 0, profit: 0, price: order.price };
    item.count += Number(order.count);
    item.revenue += revenue;
    item.profit += profit;
    products.set(order.sku, item);
  }
  return { totalOwed: Math.round(totalOwed * 100) / 100, totalProfit, items: [...products.values(), ...credits] };
}
