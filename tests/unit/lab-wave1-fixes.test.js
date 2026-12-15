import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/db/connectDB', () => ({
  default: vi.fn(async () => {}),
}));

vi.mock('@/lib/authGuard', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateRoute: vi.fn(async () => ({
      user: { id: '507f1f77bcf86cd799439022', name: 'Bilal Ahmed', role: 'lab-technician' },
    })),
  };
});

vi.mock('@/models/LabOrder', () => ({
  default: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(async () => ({ modifiedCount: 1 })),
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabInvoice', () => ({
  default: {
    findOne: vi.fn(),
    findOneAndDelete: vi.fn(),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    countDocuments: vi.fn(async () => 12),
    insertMany: vi.fn(async () => []),
    find: vi.fn(),
    findOne: vi.fn(),
    create: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
  DEFAULT_DIAGNOSTIC_CATALOG: [],
}));

vi.mock('@/models/Patient', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/lib/notificationService', () => ({
  dispatchNotification: vi.fn(async () => ({ notificationId: 'NOTIF-1' })),
}));

vi.mock('@/lib/labReportDispatcher', () => ({
  dispatchCompletedLabReportEmail: vi.fn(async () => [{ notificationId: 'NOTIF-2' }]),
}));

import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import HospitalInvoice from '@/models/HospitalInvoice';
import DiagnosticTest from '@/models/DiagnosticTest';
import Patient from '@/models/Patient';
import { dispatchNotification } from '@/lib/notificationService';
import { dispatchCompletedLabReportEmail } from '@/lib/labReportDispatcher';

import { GET as getLabInvoiceById } from '@/app/api/lab/invoices/[id]/route';
import { PATCH as patchLabOrder } from '@/app/api/lab-orders/[id]/route';
import { POST as postLabTest } from '@/app/api/lab/tests/route';
import { PATCH as patchLabTest } from '@/app/api/lab/tests/[id]/route';
import {
  slugifyMetricKey,
  normalizeCatalogMetrics,
  validateLabResultSubmission,
} from '@/lib/labCatalogUtils';

const queryWrap = (val) => ({
  lean: vi.fn(async () => val),
  select: vi.fn(() => ({ lean: vi.fn(async () => val) })),
});

describe('Wave 1 Lab Dashboard Bug Fixes (LAB-01, LAB-02, LAB-03, LAB-08)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    LabInvoice.findOne.mockReturnValue(queryWrap({ invoiceId: 'LAB-INV-701', paymentStatus: 'Paid' }));
    HospitalInvoice.findOne.mockReturnValue(queryWrap(null));
    Patient.findOne.mockReturnValue(queryWrap({ email: 'pat@rolemed.org', phone: '03001234567' }));
    DiagnosticTest.find.mockReturnValue(queryWrap([]));
    LabOrder.find.mockReturnValue(queryWrap([]));
  });

  it('LAB-01: GET /api/lab/invoices/[id] does not reset linked LabOrders on read', async () => {
    const invoiceDoc = {
      _id: '507f1f77bcf86cd799439099',
      invoiceId: 'LAB-INV-713',
      paymentStatus: 'Paid',
      totalAmount: 950,
    };
    LabInvoice.findOne.mockReturnValueOnce(queryWrap(invoiceDoc));

    const req = new Request('http://localhost:3000/api/lab/invoices/LAB-INV-713', { method: 'GET' });
    const res = await getLabInvoiceById(req, { params: Promise.resolve({ id: 'LAB-INV-713' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.invoice.invoiceId).toBe('LAB-INV-713');
    expect(LabOrder.updateMany).not.toHaveBeenCalled();
  });

  it('LAB-02: PATCH /api/lab-orders/[id] strips protected fields and respects Specimen Rejected even with findings', async () => {
    LabOrder.findOne.mockReturnValueOnce(
      queryWrap({
        _id: '507f1f77bcf86cd799439011',
        orderId: 'REQ-314',
        patientId: 'PAT-017',
        patientName: 'Muhammad Ahmed',
        status: 'In Progress',
        billingStatus: 'Unbilled',
      })
    );

    LabOrder.findOneAndUpdate.mockImplementationOnce(async (_filter, update) => ({
      _id: '507f1f77bcf86cd799439011',
      orderId: 'REQ-314',
      patientId: 'PAT-017',
      patientName: 'Muhammad Ahmed',
      billingStatus: 'Unbilled',
      ...update.$set,
    }));

    const req = new Request('http://localhost:3000/api/lab-orders/REQ-314', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'Specimen Rejected',
        findings: 'Sample clotted on arrival',
        billingStatus: 'Paid',
        invoiceId: 'LAB-INV-FAKE',
        patientId: 'PAT-999',
      }),
    });

    const res = await patchLabOrder(req, { params: Promise.resolve({ id: 'REQ-314' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.labOrder.status).toBe('Specimen Rejected');

    const passedSet = LabOrder.findOneAndUpdate.mock.calls[0][1].$set;
    expect(passedSet.billingStatus).toBeUndefined();
    expect(passedSet.invoiceId).toBeUndefined();
    expect(passedSet.patientId).toBeUndefined();
    expect(passedSet.status).toBe('Specimen Rejected');

    await new Promise((r) => setTimeout(r, 20));
    expect(dispatchCompletedLabReportEmail).not.toHaveBeenCalled();
    expect(dispatchNotification).not.toHaveBeenCalled();
  });

  it('LAB-02: PATCH /api/lab-orders/[id] emails once on transition to Completed and skips duplicate emails on later edits', async () => {
    // First transition: In Progress -> Completed (should dispatch)
    LabOrder.findOne.mockReturnValueOnce(
      queryWrap({
        _id: '507f1f77bcf86cd799439012',
        orderId: 'REQ-315',
        patientId: 'PAT-017',
        patientName: 'Muhammad Ahmed',
        testName: 'Complete Blood Count',
        status: 'In Progress',
        billingStatus: 'Paid',
      })
    );
    LabOrder.findOneAndUpdate.mockResolvedValueOnce({
      _id: '507f1f77bcf86cd799439012',
      orderId: 'REQ-315',
      patientId: 'PAT-017',
      patientName: 'Muhammad Ahmed',
      testName: 'Complete Blood Count',
      status: 'Completed',
      billingStatus: 'Paid',
      findings: 'Hb: 14.2 g/dL',
    });

    const req1 = new Request('http://localhost:3000/api/lab-orders/REQ-315', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Completed', findings: 'Hb: 14.2 g/dL' }),
    });
    const res1 = await patchLabOrder(req1, { params: Promise.resolve({ id: 'REQ-315' }) });
    expect(res1.status).toBe(200);

    await new Promise((r) => setTimeout(r, 25));
    expect(dispatchCompletedLabReportEmail).toHaveBeenCalledTimes(1);

    // Second edit: Completed -> Completed (typo correction, no resendNotification)
    vi.clearAllMocks();
    LabOrder.findOne.mockReturnValueOnce(
      queryWrap({
        _id: '507f1f77bcf86cd799439012',
        orderId: 'REQ-315',
        patientId: 'PAT-017',
        status: 'Completed',
        billingStatus: 'Paid',
        completedAt: new Date(),
        processedBy: 'Bilal Ahmed, Lab Technologist',
      })
    );
    LabOrder.findOneAndUpdate.mockResolvedValueOnce({
      _id: '507f1f77bcf86cd799439012',
      orderId: 'REQ-315',
      patientId: 'PAT-017',
      status: 'Completed',
      billingStatus: 'Paid',
      findings: 'Hb: 14.3 g/dL (corrected)',
    });

    const req2 = new Request('http://localhost:3000/api/lab-orders/REQ-315', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ findings: 'Hb: 14.3 g/dL (corrected)' }),
    });
    const res2 = await patchLabOrder(req2, { params: Promise.resolve({ id: 'REQ-315' }) });
    expect(res2.status).toBe(200);

    await new Promise((r) => setTimeout(r, 25));
    expect(dispatchCompletedLabReportEmail).not.toHaveBeenCalled();
    expect(dispatchNotification).not.toHaveBeenCalled();
  });

  it('LAB-03: slugifyMetricKey and normalizeCatalogMetrics prevent single-char key lock and collisions', async () => {
    expect(slugifyMetricKey('Hemoglobin (Hb)')).toBe('hemoglobinhb');
    expect(slugifyMetricKey('Hematocrit (HCT)')).toBe('hematocrithct');

    const normalized = normalizeCatalogMetrics([
      { name: 'Hemoglobin', key: '', unit: 'g/dL', referenceRange: '13-17', isRequired: true },
      { name: 'Hematocrit', key: '', unit: '%', referenceRange: '40-50', isRequired: true },
      { name: 'Hematocrit', key: '', unit: '%', referenceRange: '40-50', isRequired: false },
    ]);

    expect(normalized.map((m) => m.key)).toEqual(['hemoglobin', 'hematocrit', 'hematocrit2']);
    expect(normalized[2].isRequired).toBe(false);

    // API integration check for POST & PATCH /api/lab/tests
    DiagnosticTest.findOne.mockResolvedValueOnce(null);
    DiagnosticTest.create.mockImplementationOnce(async (doc) => ({ ...doc, _id: 'test-id-1' }));

    const postReq = new Request('http://localhost:3000/api/lab/tests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testCode: 'T-HEME',
        testName: 'Hematology Mini',
        price: 600,
        metrics: [
          { name: 'Hemoglobin', unit: 'g/dL' },
          { name: 'Hematocrit', unit: '%' },
        ],
      }),
    });
    const postRes = await postLabTest(postReq);
    const postData = await postRes.json();
    expect(postRes.status).toBe(201);
    expect(postData.test.metrics.map((m) => m.key)).toEqual(['hemoglobin', 'hematocrit']);

    DiagnosticTest.findOneAndUpdate.mockImplementationOnce(async (_q, update) => ({
      _id: 'test-id-1',
      testCode: 'T-HEME',
      testName: 'Hematology Mini',
      metrics: update.metrics,
    }));

    const patchReq = new Request('http://localhost:3000/api/lab/tests/T-HEME', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metrics: [
          { name: 'Potassium Level', key: '' },
          { name: 'Potassium Level', key: '' },
        ],
      }),
    });
    const patchRes = await patchLabTest(patchReq, { params: Promise.resolve({ id: 'T-HEME' }) });
    const patchData = await patchRes.json();
    expect(patchRes.status).toBe(200);
    expect(patchData.test.metrics.map((m) => m.key)).toEqual(['potassiumlevel', 'potassiumlevel2']);
  });

  it('LAB-08: validateLabResultSubmission enforces required catalog metrics and clinical findings', () => {
    const cbcCatalog = {
      testCode: 'T-CBC',
      testName: 'Complete Blood Count (CBC)',
      metrics: [
        { name: 'Hemoglobin (Hb)', key: 'hb', isRequired: true },
        { name: 'WBC Count', key: 'wbc', isRequired: true },
        { name: 'ESR (Westergren)', key: 'esr', isRequired: false },
      ],
    };

    const missingBoth = validateLabResultSubmission({
      catalogTest: cbcCatalog,
      dynamicMetrics: {},
      generalFindings: '',
    });
    expect(missingBoth.ok).toBe(false);
    expect(missingBoth.missingFields).toEqual(['Hemoglobin (Hb)', 'WBC Count']);
    expect(missingBoth.error).toContain('Hemoglobin (Hb)');

    const onlyRequiredFilled = validateLabResultSubmission({
      catalogTest: cbcCatalog,
      dynamicMetrics: { hb: '14.2', wbc: '7.5', esr: '' },
      generalFindings: '',
    });
    expect(onlyRequiredFilled.ok).toBe(true);

    const noMetricsBlankFindings = validateLabResultSubmission({
      catalogTest: null,
      dynamicMetrics: {},
      generalFindings: '   ',
      legacyHasMetricValue: false,
    });
    expect(noMetricsBlankFindings.ok).toBe(false);
    expect(noMetricsBlankFindings.missingFields).toEqual(['Clinical Findings']);

    const noMetricsWithFindings = validateLabResultSubmission({
      catalogTest: null,
      dynamicMetrics: {},
      generalFindings: 'Normal radiographic cardiac silhouette.',
      legacyHasMetricValue: false,
    });
    expect(noMetricsWithFindings.ok).toBe(true);
  });
});
