import DiagnosticTest from '@/models/DiagnosticTest';
import Patient from '@/models/Patient';
import { dispatchNotification } from '@/lib/notificationService';
import { formatLabReportEntries } from '@/lib/labCatalogUtils';

export { formatLabReportEntries };

/**
 * Dispatches consolidated official LAB_REPORT_READY emails (grouped per patient,
 * keeping walk-in batches separated by invoice/order) with full clinical
 * parameters, reference ranges, and pathological impressions.
 */
export async function dispatchCompletedLabReportEmail({
  completedOrders = [],
  invoiceId = '',
  fallbackContact = null,
}) {
  if (!Array.isArray(completedOrders) || completedOrders.length === 0) {
    return [];
  }

  const catalogTests = await DiagnosticTest.find({}).select('testCode testName metrics').lean();

  const ordersByGroup = new Map();
  for (const order of completedOrders) {
    const pid = String(order?.patientId || '').trim().toUpperCase();
    if (!pid) continue;
    const groupKey =
      pid === 'WALK-IN'
        ? `WALK-IN::${order.invoiceId || order.consultationId || order.orderId}`
        : pid;
    if (!ordersByGroup.has(groupKey)) {
      ordersByGroup.set(groupKey, { patientId: pid, orders: [] });
    }
    ordersByGroup.get(groupKey).orders.push(order);
  }

  const dispatched = [];
  for (const { patientId, orders: groupOrders } of ordersByGroup.values()) {
    const patient =
      patientId !== 'WALK-IN'
        ? await Patient.findOne({ patientId }).select('email phone name age gender bloodGroup').lean()
        : null;
    const reports = formatLabReportEntries(groupOrders, catalogTests);
    const first = groupOrders[0] || {};
    const patientName = patient?.name || first.patientName || 'Patient';
    const orderIdSummary = groupOrders.map((o) => o.orderId).filter(Boolean).join(', ');
    const testNameSummary = groupOrders.map((o) => o.testName).filter(Boolean).join(', ');
    const effectiveInvoiceId = invoiceId || first.invoiceId || '';

    const res = await dispatchNotification({
      recipientId: patientId,
      recipientRole: 'patient',
      recipientName: patientName,
      recipientEmail:
        patient?.email || fallbackContact?.email || first.patientContact?.email || '',
      recipientPhone:
        patient?.phone || fallbackContact?.phone || first.patientContact?.phone || '',
      type: 'LAB_REPORT_READY',
      data: {
        orderId: orderIdSummary,
        patientId,
        patientName,
        patientDetails: {
          age: patient?.age ?? fallbackContact?.age ?? first.patientContact?.age ?? '',
          gender: patient?.gender || fallbackContact?.gender || first.patientContact?.gender || '',
          bloodGroup: patient?.bloodGroup || '',
          phone: patient?.phone || fallbackContact?.phone || first.patientContact?.phone || '',
        },
        testName: testNameSummary,
        specimenType: first.specimenType || '',
        doctorName: first.doctorName || '',
        date: first.date || '',
        processedBy: first.processedBy || '',
        invoiceId: effectiveInvoiceId,
        reports,
      },
      channels: ['email', 'whatsapp', 'in_app'],
      metadata: {
        orderId: first.orderId || '',
        orderIds: groupOrders.map((o) => o.orderId).filter(Boolean),
        invoiceId: effectiveInvoiceId,
        isPaid: true,
      },
    });
    if (res) dispatched.push(res);
  }

  return dispatched;
}
