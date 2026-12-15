/**
 * Escapes special regex characters in a short token.
 */
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips parenthetical suffixes/qualifiers for base test name matching.
 */
function stripParenthetical(str) {
  return (str || '').split('(')[0].trim();
}

/**
 * Matches an order's testName/testCode against the DiagnosticTest catalog.
 * Checks exact testName, exact testCode, full testName substring inclusion,
 * base-name match (ignoring parentheticals), and canonical code-token match.
 */
export function matchDiagnosticTest(testNameOrCode, catalogTests = []) {
  const clean = (testNameOrCode || '').trim().toLowerCase();
  if (!clean || !Array.isArray(catalogTests) || catalogTests.length === 0) return null;

  const cleanBase = stripParenthetical(clean);

  return (
    catalogTests.find((t) => (t.testName || '').trim().toLowerCase() === clean) ||
    catalogTests.find((t) => (t.testCode || '').trim().toLowerCase() === clean) ||
    catalogTests.find((t) => {
      const tn = (t.testName || '').trim().toLowerCase();
      return tn && (clean.includes(tn) || tn.includes(clean));
    }) ||
    catalogTests.find((t) => {
      const tnBase = stripParenthetical((t.testName || '').trim().toLowerCase());
      return cleanBase.length >= 5 && tnBase.length >= 5 && (cleanBase.includes(tnBase) || tnBase.includes(cleanBase));
    }) ||
    catalogTests.find((t) => {
      const rawCode = (t.testCode || '').trim().toLowerCase();
      const token = rawCode.startsWith('t-') ? rawCode.slice(2) : rawCode;
      if (token.length < 3 || !/[a-z]/.test(token)) return false;
      return new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i').test(clean);
    }) ||
    null
  );
}

/**
 * Resolves the authoritative PKR fee for a LabOrder (or test name string)
 * from DiagnosticTest catalog, with a fallback for unlisted custom assays.
 */
export function resolveLabOrderFee(orderOrName, catalogTests = [], fallbackFee = 800) {
  const name = typeof orderOrName === 'string' ? orderOrName : orderOrName?.testName;
  const match = matchDiagnosticTest(name, catalogTests);
  return match && Number(match.price) > 0 ? Number(match.price) : fallbackFee;
}

/**
 * Builds initial form field values for catalog metrics from any previously saved
 * resultMetrics object, performing case-insensitive key lookup and stripping trailing
 * units so re-saving does not duplicate units.
 */
export function buildInitialMetricValues(catalogMetrics = [], existingResultMetrics = {}) {
  const normalizedExisting = {};
  if (existingResultMetrics && typeof existingResultMetrics === 'object') {
    for (const [k, v] of Object.entries(existingResultMetrics)) {
      if (v !== undefined && v !== null) {
        normalizedExisting[String(k).toLowerCase()] = String(v);
      }
    }
  }

  const initial = {};
  for (const m of catalogMetrics || []) {
    if (!m?.key) continue;
    const rawExisting =
      existingResultMetrics?.[m.key] !== undefined && existingResultMetrics?.[m.key] !== null
        ? String(existingResultMetrics[m.key])
        : (normalizedExisting[String(m.key).toLowerCase()] ?? '');

    let value = rawExisting.trim();
    const unit = String(m.unit || '').trim();
    if (value && unit) {
      if (unit === '%' && value.endsWith('%')) {
        value = value.slice(0, -1).trim();
      } else if (value.toLowerCase().endsWith(` ${unit.toLowerCase()}`)) {
        value = value.slice(0, value.length - unit.length - 1).trim();
      }
    }
    initial[m.key] = value;
  }

  return initial;
}

/**
 * Compiles structured resultMetrics and a readable clinical summary string from
 * a matched catalog test's metrics and entered form values.
 */
export function buildCatalogSubmission(catalogTest, metricValues = {}, generalFindings = '') {
  const metrics = {};
  const summaryParts = [];

  for (const m of catalogTest?.metrics || []) {
    if (!m?.key) continue;
    const raw = String(metricValues?.[m.key] ?? '').trim();
    if (!raw) continue;

    const unit = String(m.unit || '').trim();
    let formatted = raw;
    if (unit && !raw.toLowerCase().endsWith(unit.toLowerCase())) {
      formatted = unit === '%' ? `${raw}%` : `${raw} ${unit}`;
    }

    metrics[m.key] = formatted;
    summaryParts.push(`${m.name}: ${formatted}${m.referenceRange ? ` (Ref: ${m.referenceRange})` : ''}`);
  }

  const trimmedFindings = String(generalFindings || '').trim();
  let resultString = '';
  if (summaryParts.length > 0) {
    resultString = `${catalogTest.testName}: ${summaryParts.join(', ')}.${trimmedFindings ? ` ${trimmedFindings}` : ''}`;
  } else {
    resultString = trimmedFindings || 'Diagnostic examination completed within expected clinical limits.';
    if (trimmedFindings) {
      metrics.findings = trimmedFindings;
    }
  }

  return { metrics, resultString };
}

/**
 * Checks if a LabInvoice covers a given LabOrder ID (matching either legacy `orderId`
 * or multi-order `orderIds` array, case-insensitively).
 */
export function invoiceMatchesOrder(invoice, orderId) {
  const target = (orderId || '').trim().toUpperCase();
  if (!target || !invoice) return false;
  if ((invoice.orderId || '').trim().toUpperCase() === target) return true;
  if (Array.isArray(invoice.orderIds)) {
    return invoice.orderIds.some((id) => String(id || '').trim().toUpperCase() === target);
  }
  return false;
}

/**
 * Resolves all sibling LabOrders from the same consultation & patient so they can
 * be billed together in one combined invoice. Standalone orders (without consultationId)
 * remain isolated.
 */
export function getSiblingLabOrders(anchorOrder, allOrders = [], { unbilledOnly = false } = {}) {
  if (!anchorOrder) return [];

  const anchorId = (anchorOrder.orderId || '').trim().toUpperCase();
  const conId = (anchorOrder.consultationId || '').trim().toUpperCase();
  const patId = (anchorOrder.patientId || '').trim().toUpperCase();

  if (!conId) {
    return [anchorOrder];
  }

  const excludedStatuses = new Set(['Cancelled', 'Specimen Rejected']);
  const seenIds = new Set();
  const siblings = [];

  for (const ord of Array.isArray(allOrders) ? allOrders : []) {
    const ordId = (ord?.orderId || '').trim().toUpperCase();
    const ordConId = (ord?.consultationId || '').trim().toUpperCase();
    const ordPatId = (ord?.patientId || '').trim().toUpperCase();

    if (ordConId !== conId || ordPatId !== patId) continue;

    const isAnchor = Boolean(anchorId && ordId === anchorId);
    if (!isAnchor && excludedStatuses.has(ord.status)) continue;

    if (unbilledOnly && ord.billingStatus === 'Paid' && !(isAnchor && anchorOrder.billingStatus === 'Paid')) {
      continue;
    }

    const dedupeKey = ordId || String(ord._id || '');
    if (dedupeKey && !seenIds.has(dedupeKey)) {
      seenIds.add(dedupeKey);
      siblings.push(ord);
    }
  }

  if (anchorId && !seenIds.has(anchorId)) {
    siblings.push(anchorOrder);
  }

  if (siblings.length === 0) {
    return [anchorOrder];
  }

  return siblings.sort((a, b) => (a.orderId || '').localeCompare(b.orderId || ''));
}

/**
 * Groups an ordered list of LabOrders by (patientId + consultationId) while keeping
 * standalone orders ungrouped and preserving first-appearance order.
 */
export function groupLabOrdersByBatch(orders = []) {
  const groups = [];
  const groupIndexByKey = new Map();

  for (const ord of Array.isArray(orders) ? orders : []) {
    const conId = (ord?.consultationId || '').trim();
    const patId = (ord?.patientId || '').trim();
    const groupKey = conId
      ? `CON::${patId.toUpperCase()}::${conId.toUpperCase()}`
      : `SINGLE::${ord?.orderId || ord?._id || groups.length}`;

    if (groupIndexByKey.has(groupKey)) {
      groups[groupIndexByKey.get(groupKey)].orders.push(ord);
    } else {
      groupIndexByKey.set(groupKey, groups.length);
      groups.push({
        groupKey,
        consultationId: conId,
        patientId: patId,
        patientName: ord?.patientName || '',
        doctorName: ord?.doctorName || '',
        date: ord?.date || '',
        priority: ord?.priority || 'Routine',
        orders: [ord],
        isBatch: false,
      });
    }
  }

  for (const g of groups) {
    g.isBatch = g.orders.length > 1;
  }

  return groups;
}

/**
 * Computes the accurate outstanding balance and settlement status for a LabOrder,
 * resolving invoice balanceDue (for unpaid/partially paid invoices), Paid/Waived
 * hospital or lab invoices, or summing authoritative catalog fees across unbilled
 * consultation siblings when no invoice exists yet.
 */
export function computeLabOutstandingBalance({
  labOrder,
  invoice = null,
  hospitalInvoice = null,
  siblingUnbilledOrders = [],
  catalogTests = [],
}) {
  const relatedFromInvoice =
    Array.isArray(invoice?.orderIds) && invoice.orderIds.length > 0
      ? invoice.orderIds
      : invoice?.orderId
        ? [invoice.orderId]
        : [];

  const isSettled = Boolean(
    hospitalInvoice?.paymentStatus === 'Paid' ||
      labOrder?.billingStatus === 'Paid' ||
      labOrder?.billingStatus === 'Waived' ||
      invoice?.paymentStatus === 'Paid' ||
      invoice?.paymentStatus === 'Waived'
  );

  if (isSettled) {
    const totalBill = Number(invoice?.totalAmount || hospitalInvoice?.totalAmount || 0);
    const advancePaid = Number(
      invoice?.paidAmount ?? invoice?.advancePaid ?? hospitalInvoice?.totalAmount ?? 0
    );
    const invoiceStatus =
      invoice?.paymentStatus ||
      hospitalInvoice?.paymentStatus ||
      labOrder?.billingStatus ||
      'Paid';
    const relatedOrderIds =
      relatedFromInvoice.length > 0
        ? relatedFromInvoice
        : labOrder?.orderId
          ? [labOrder.orderId]
          : [];

    return {
      isSettled: true,
      amountDue: 0,
      totalBill,
      advancePaid,
      invoiceStatus,
      relatedOrderIds,
    };
  }

  if (invoice) {
    const totalBill = Math.max(0, Number(invoice.totalAmount) || 0);
    const advancePaid = Math.max(0, Number(invoice.paidAmount ?? invoice.advancePaid ?? 0) || 0);
    const amountDue =
      invoice.balanceDue !== undefined && invoice.balanceDue !== null
        ? Math.max(0, Number(invoice.balanceDue))
        : Math.max(0, totalBill - advancePaid);
    const relatedOrderIds =
      relatedFromInvoice.length > 0
        ? relatedFromInvoice
        : labOrder?.orderId
          ? [labOrder.orderId]
          : [];

    if (amountDue === 0 && totalBill > 0) {
      return {
        isSettled: true,
        amountDue: 0,
        totalBill,
        advancePaid,
        invoiceStatus: 'Paid',
        relatedOrderIds,
      };
    }

    const invoiceStatus = invoice.paymentStatus || (advancePaid > 0 ? 'Partially Paid' : 'Unpaid');
    return {
      isSettled: false,
      amountDue,
      totalBill,
      advancePaid,
      invoiceStatus,
      relatedOrderIds,
    };
  }

  // No invoice yet: resolve catalog pricing for active unbilled orders in the batch
  const anchorOrderId = (labOrder?.orderId || '').trim().toUpperCase();
  const excludedStatuses = new Set(['Cancelled', 'Specimen Rejected']);
  const settledStatuses = new Set(['Paid', 'Waived']);
  const ordersById = new Map();

  for (const ord of [...(Array.isArray(siblingUnbilledOrders) ? siblingUnbilledOrders : []), labOrder]) {
    if (!ord) continue;
    const ordId = (ord.orderId || '').trim().toUpperCase();
    const isAnchor = Boolean(anchorOrderId && ordId === anchorOrderId);
    if (!isAnchor && (excludedStatuses.has(ord.status) || settledStatuses.has(ord.billingStatus))) {
      continue;
    }
    const key = ordId || String(ord._id || ordersById.size);
    if (!ordersById.has(key)) {
      ordersById.set(key, ord);
    }
  }

  const ordersToPrice = Array.from(ordersById.values()).sort((a, b) =>
    (a.orderId || '').localeCompare(b.orderId || '')
  );
  const totalBill = ordersToPrice.reduce(
    (sum, ord) => sum + resolveLabOrderFee(ord, catalogTests),
    0
  );

  return {
    isSettled: false,
    amountDue: totalBill,
    totalBill,
    advancePaid: 0,
    invoiceStatus: 'Unpaid',
    relatedOrderIds: ordersToPrice.map((o) => o.orderId).filter(Boolean),
  };
}

/**
 * Formats referring physician or walk-in/direct referral label cleanly
 * without double-prefixing "Dr." or prepending "Dr." to "Walk-In".
 */
export function formatReferringDoctor(doctorName) {
  const clean = String(doctorName || '').trim();
  if (!clean) return 'Referring Physician';
  if (/^(walk-?in|direct|self|dr\.?\s)/i.test(clean)) {
    return clean;
  }
  return `Dr. ${clean}`;
}

/**
 * Formats completed LabOrders into structured report entries enriched with catalog
 * parameter names and normal reference ranges for email rendering and UI display.
 */
export function formatLabReportEntries(completedOrders = [], catalogTests = []) {
  return (Array.isArray(completedOrders) ? completedOrders : []).map((order) => {
    const matchedCatalog = matchDiagnosticTest(order?.testName, catalogTests);
    const rawMetrics =
      order?.resultMetrics && typeof order.resultMetrics === 'object' ? order.resultMetrics : {};

    const normalizedMetrics = {};
    for (const [k, v] of Object.entries(rawMetrics)) {
      if (v !== '' && v !== null && v !== undefined) {
        normalizedMetrics[String(k).toLowerCase()] = { originalKey: k, value: String(v) };
      }
    }

    const usedKeysLower = new Set(['findings']);
    const metricRows = [];

    if (matchedCatalog && Array.isArray(matchedCatalog.metrics)) {
      for (const def of matchedCatalog.metrics) {
        const keyLower = String(def?.key || '').toLowerCase();
        if (!keyLower) continue;
        const found = normalizedMetrics[keyLower];
        if (found) {
          usedKeysLower.add(keyLower);
          const refRange = def.referenceRange
            ? def.unit && !def.referenceRange.toLowerCase().includes(def.unit.toLowerCase())
              ? `${def.referenceRange} ${def.unit}`
              : def.referenceRange
            : def.unit || '—';
          metricRows.push({
            name: def.name,
            value: found.value,
            referenceRange: refRange,
          });
        }
      }
    }

    for (const [keyLower, entry] of Object.entries(normalizedMetrics)) {
      if (usedKeysLower.has(keyLower)) continue;
      metricRows.push({
        name: String(entry.originalKey).toUpperCase(),
        value: entry.value,
        referenceRange: '—',
      });
    }

    return {
      orderId: order.orderId,
      testName: order.testName,
      specimenType: order.specimenType || '',
      doctorName: order.doctorName || '',
      date: order.date || '',
      processedBy: order.processedBy || '',
      findings: order.findings || '',
      criticalAlert: Boolean(order.criticalAlert),
      metricRows,
      resultMetrics: rawMetrics,
    };
  });
}

/**
 * Checks whether a grouped Completed Tests Queue entry matches a search string
 * across patient name/ID, order IDs, consultation ID, invoice ID, or test names.
 */
export function matchesCompletedQueueSearch(item, searchQuery = '') {
  const q = String(searchQuery || '').trim().toLowerCase();
  if (!q) return true;
  if (!item) return false;

  const primaryOrder = item.order || {};
  const orders = Array.isArray(item.orders) && item.orders.length > 0 ? item.orders : [primaryOrder];

  const haystacks = [
    primaryOrder.patientName,
    primaryOrder.patientId,
    item.consultationId || primaryOrder.consultationId,
    item.invoice?.invoiceId,
    ...orders.map((o) => o?.orderId),
    ...orders.map((o) => o?.testName),
  ];

  return haystacks.some((val) => String(val || '').toLowerCase().includes(q));
}

/**
 * Slices an array for client-side pagination and safely clamps out-of-range page numbers.
 */
export function paginateItems(items = [], page = 1, pageSize = 6) {
  const list = Array.isArray(items) ? items : [];
  const safeSize = Math.max(1, Math.floor(Number(pageSize) || 6));
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const parsedPage = Math.floor(Number(page) || 1);
  const currentPage = Math.min(Math.max(1, parsedPage), totalPages);
  const startIndex = (currentPage - 1) * safeSize;
  const pageItems = totalItems > 0 ? list.slice(startIndex, startIndex + safeSize) : [];
  const startItem = totalItems > 0 ? startIndex + 1 : 0;
  const endItem = Math.min(startIndex + pageItems.length, totalItems);

  return { pageItems, currentPage, totalPages, totalItems, startItem, endItem };
}

/**
 * Builds a compact page-button sequence with ellipsis markers for pagination footers.
 */
export function buildPaginationSequence(currentPage, totalPages) {
  const total = Math.max(0, Math.floor(Number(totalPages) || 0));
  if (total <= 1) return [];
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }

  const current = Math.min(Math.max(1, Math.floor(Number(currentPage) || 1)), total);
  const pages = [1];

  let windowStart = Math.max(2, current - 1);
  let windowEnd = Math.min(total - 1, current + 1);

  if (current <= 3) {
    windowStart = 2;
    windowEnd = 4;
  } else if (current >= total - 2) {
    windowStart = total - 3;
    windowEnd = total - 1;
  }

  if (windowStart > 2) {
    pages.push('...');
  }
  for (let p = windowStart; p <= windowEnd; p++) {
    pages.push(p);
  }
  if (windowEnd < total - 1) {
    pages.push('...');
  }
  pages.push(total);

  return pages;
}

/**
 * Generates an alphanumeric lowercase metric key slug from a parameter label.
 */
export function slugifyMetricKey(label = '') {
  return String(label || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Normalizes catalog diagnostic test parameters and enforces unique non-empty keys
 * across all parameters in a test definition.
 */
export function normalizeCatalogMetrics(metrics = []) {
  if (!Array.isArray(metrics)) return [];
  const usedKeys = new Set();
  const normalized = [];

  for (const m of metrics) {
    const name = String(m?.name || '').trim();
    if (!name) continue;

    const baseKey = slugifyMetricKey(m?.key || name) || 'param';
    let candidate = baseKey;
    let suffix = 2;
    while (usedKeys.has(candidate)) {
      candidate = `${baseKey}${suffix}`;
      suffix += 1;
    }
    usedKeys.add(candidate);

    normalized.push({
      name,
      key: candidate,
      unit: String(m?.unit || '').trim(),
      referenceRange: String(m?.referenceRange || '').trim(),
      fieldType: ['number', 'text', 'select'].includes(m?.fieldType) ? m.fieldType : 'number',
      options: Array.isArray(m?.options) ? m.options.map(String) : [],
      isRequired: m?.isRequired !== false,
    });
  }

  return normalized;
}

/**
 * Validates clinical result entry before releasing a LabOrder report.
 * Enforces all catalog metrics with isRequired !== false, or non-empty Clinical Findings
 * when no catalog metrics or legacy fallback metric values are entered.
 */
export function validateLabResultSubmission({
  catalogTest = null,
  dynamicMetrics = {},
  generalFindings = '',
  legacyHasMetricValue = false,
}) {
  if (catalogTest && Array.isArray(catalogTest.metrics) && catalogTest.metrics.length > 0) {
    const missing = catalogTest.metrics.filter(
      (m) => m?.isRequired !== false && String(dynamicMetrics?.[m.key] ?? '').trim() === ''
    );
    if (missing.length > 0) {
      const missingFields = missing.map((m) => m.name || m.key);
      return {
        ok: false,
        missingFields,
        error: `Please fill in all required parameter(s): ${missingFields.join(', ')}.`,
      };
    }
    return { ok: true, missingFields: [], error: '' };
  }

  if (!legacyHasMetricValue && !String(generalFindings || '').trim()) {
    return {
      ok: false,
      missingFields: ['Clinical Findings'],
      error: 'Please enter Clinical Findings & Pathological Impression before finalizing this report.',
    };
  }

  return { ok: true, missingFields: [], error: '' };
}
