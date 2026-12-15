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

vi.mock('@/models/Counter', () => ({
  default: {
    getNextSequence: vi.fn(async () => 'LAB-INV-950'),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabOrder', () => ({
  default: {
    generateNextOrderId: vi.fn(),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'lo-1' })),
    updateMany: vi.fn(async () => ({ modifiedCount: 1 })),
    deleteMany: vi.fn(async () => ({ deletedCount: 2 })),
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabInvoice', () => ({
  default: {
    find: vi.fn(),
    findOne: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
    findOneAndDelete: vi.fn(),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/Patient', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/lib/notificationService', () => ({
  dispatchNotification: vi.fn(async () => ({ notificationId: 'NOTIF-950' })),
}));

vi.mock('@/lib/labReportDispatcher', () => ({
  dispatchCompletedLabReportEmail: vi.fn(async () => []),
}));

import DiagnosticTest from '@/models/DiagnosticTest';
import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import HospitalInvoice from '@/models/HospitalInvoice';
import { GET as getLabInvoices, POST as postLabInvoice } from '@/app/api/lab/invoices/route';
import { PATCH as patchLabInvoice, DELETE as deleteLabInvoice } from '@/app/api/lab/invoices/[id]/route';

const queryWrap = (val) => ({
  lean: vi.fn(async () => val),
  select: vi.fn(() => ({ lean: vi.fn(async () => val) })),
});

describe('Wave 2 Lab Billing Math, Atomicity & Guard Fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    DiagnosticTest.find.mockReturnValue(
      queryWrap([
        { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', category: 'Biochemistry', price: 350, specimenType: 'Fluoride Plasma' },
        { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', category: 'Hematology', price: 950, specimenType: 'Whole Blood' },
      ])
    );
    LabInvoice.findOne.mockReturnValue(queryWrap(null));
    HospitalInvoice.findOne.mockReturnValue(queryWrap(null));
    LabOrder.find.mockReturnValue(queryWrap([]));
  });

  it('LAB-04: PATCH /api/lab/invoices/[id] resets paidAmount, advancePaid, balanceDue and LabOrder billingStatus when marked Unpaid or Waived', async () => {
    const mockInvoice = {
      _id: '507f1f77bcf86cd799439011',
      invoiceId: 'LAB-INV-720',
      orderId: 'REQ-401',
      orderIds: ['REQ-401'],
      totalAmount: 950,
      paidAmount: 950,
      advancePaid: 950,
      balanceDue: 0,
      paymentStatus: 'Paid',
      save: vi.fn(async function () {
        return this;
      }),
    };
    LabInvoice.findOne.mockResolvedValueOnce(mockInvoice);

    const reqUnpaid = new Request('http://localhost:3000/api/lab/invoices/LAB-INV-720', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentStatus: 'Unpaid' }),
    });
    const resUnpaid = await patchLabInvoice(reqUnpaid, { params: Promise.resolve({ id: 'LAB-INV-720' }) });
    const dataUnpaid = await resUnpaid.json();

    expect(resUnpaid.status).toBe(200);
    expect(dataUnpaid.invoice.paymentStatus).toBe('Unpaid');
    expect(dataUnpaid.invoice.paidAmount).toBe(0);
    expect(dataUnpaid.invoice.advancePaid).toBe(0);
    expect(dataUnpaid.invoice.balanceDue).toBe(950);
    expect(LabOrder.updateMany).toHaveBeenCalledWith(
      { orderId: { $in: ['REQ-401'] } },
      { $set: { billingStatus: 'Unbilled', invoiceId: 'LAB-INV-720' } }
    );

    vi.clearAllMocks();
    LabInvoice.findOne.mockResolvedValueOnce({
      ...mockInvoice,
      save: vi.fn(async function () {
        return this;
      }),
    });

    const reqWaived = new Request('http://localhost:3000/api/lab/invoices/LAB-INV-720', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentStatus: 'Waived' }),
    });
    const resWaived = await patchLabInvoice(reqWaived, { params: Promise.resolve({ id: 'LAB-INV-720' }) });
    const dataWaived = await resWaived.json();

    expect(resWaived.status).toBe(200);
    expect(dataWaived.invoice.paymentStatus).toBe('Waived');
    expect(dataWaived.invoice.paidAmount).toBe(0);
    expect(dataWaived.invoice.advancePaid).toBe(0);
    expect(dataWaived.invoice.balanceDue).toBe(0);
  });

  it('LAB-06: GET /api/lab/invoices aggregates Partially Paid collectedRevenue and pending counts and normalizes query status', async () => {
    const chain = {
      sort: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      lean: vi.fn(async () => []),
    };
    LabInvoice.find.mockReturnValueOnce(chain);
    LabInvoice.aggregate.mockResolvedValueOnce([
      { _id: 'Paid', count: 2, revenue: 1900, collectedRevenue: 1900 },
      { _id: 'Partially Paid', count: 1, revenue: 1000, collectedRevenue: 400 },
      { _id: 'Unpaid', count: 3, revenue: 2100, collectedRevenue: 0 },
      { _id: 'Waived', count: 1, revenue: 350, collectedRevenue: 0 },
    ]);

    const req = new Request('http://localhost:3000/api/lab/invoices?status=partially%20paid');
    const res = await getLabInvoices(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(LabInvoice.find).toHaveBeenCalledWith({ paymentStatus: 'Partially Paid' });
    expect(data.summary).toEqual({
      totalInvoices: 7,
      totalRevenue: 2300,
      paidCount: 2,
      unpaidCount: 4,
      waivedCount: 1,
      currency: 'PKR',
    });
  });

  it('LAB-10: POST /api/lab/invoices blocks orders already billed in HospitalInvoice and rolls back walk-in LabOrders if LabInvoice.create fails', async () => {
    HospitalInvoice.findOne.mockReturnValueOnce(
      queryWrap({ invoiceId: 'INV-888', paymentStatus: 'Paid' })
    );

    const dupReq = new Request('http://localhost:3000/api/lab/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientId: 'PAT-017',
        patientName: 'Muhammad Ahmed',
        orderId: 'REQ-500',
        tests: [{ testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', price: 350 }],
        paymentStatus: 'Paid',
      }),
    });
    const dupRes = await postLabInvoice(dupReq);
    const dupData = await dupRes.json();

    expect(dupRes.status).toBe(409);
    expect(dupData.existingInvoiceId).toBe('INV-888');
    expect(LabInvoice.create).not.toHaveBeenCalled();

    // Rollback test for walk-in LabOrder creation
    HospitalInvoice.findOne.mockReturnValueOnce(queryWrap(null));
    LabOrder.generateNextOrderId
      .mockResolvedValueOnce('REQ-951')
      .mockResolvedValueOnce('REQ-952');
    LabInvoice.create.mockRejectedValueOnce(new Error('DB write failure'));

    const rollbackReq = new Request('http://localhost:3000/api/lab/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientId: 'WALK-IN',
        patientName: 'Tariq Mehmood',
        tests: [
          { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', price: 350 },
          { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', price: 950 },
        ],
        paymentStatus: 'Paid',
      }),
    });
    const rollbackRes = await postLabInvoice(rollbackReq);
    expect(rollbackRes.status).toBe(500);
    expect(LabOrder.deleteMany).toHaveBeenCalledWith({ orderId: { $in: ['REQ-951', 'REQ-952'] } });
  });

  it('LAB-10: DELETE /api/lab/invoices/[id] cancels unstarted Pending walk-in orders and resets billing on other linked orders', async () => {
    LabInvoice.findOneAndDelete.mockResolvedValueOnce({
      _id: 'inv-1',
      invoiceId: 'LAB-INV-950',
      orderId: 'REQ-951',
    });

    const delReq = new Request('http://localhost:3000/api/lab/invoices/LAB-INV-950', {
      method: 'DELETE',
    });
    const delRes = await deleteLabInvoice(delReq, { params: Promise.resolve({ id: 'LAB-INV-950' }) });
    const delData = await delRes.json();

    expect(delRes.status).toBe(200);
    expect(delData.success).toBe(true);
    expect(LabOrder.updateMany).toHaveBeenNthCalledWith(
      1,
      { invoiceId: 'LAB-INV-950', consultationId: 'LAB-INV-950', status: 'Pending' },
      { $set: { status: 'Cancelled', billingStatus: 'Unbilled', invoiceId: '' } }
    );
    expect(LabOrder.updateMany).toHaveBeenNthCalledWith(
      2,
      { invoiceId: 'LAB-INV-950' },
      { $set: { billingStatus: 'Unbilled', invoiceId: '' } }
    );
  });

  it('LAB-16: POST /api/lab/invoices caps discount at subtotal before persisting', async () => {
    LabInvoice.create.mockImplementationOnce(async (doc) => ({ ...doc, _id: 'lab-inv-cap' }));

    const req = new Request('http://localhost:3000/api/lab/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Charity Walk-In',
        orderId: 'REQ-600',
        tests: [{ testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', price: 350 }],
        discount: 9999,
        paymentStatus: 'Paid',
      }),
    });
    const res = await postLabInvoice(req);
    const data = await res.json();

    expect(res.status).toBe(201);
    expect(data.invoice.subtotal).toBe(350);
    expect(data.invoice.discount).toBe(350);
    expect(data.invoice.totalAmount).toBe(0);
  });
});
