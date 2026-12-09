import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

// Mock DB connection & authGuard so route handlers execute deterministically without mutating live DB
vi.mock('@/db/connectDB', () => ({
  default: vi.fn(async () => {}),
}));

vi.mock('@/lib/authGuard', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateRoute: vi.fn(async () => ({
      user: { id: '507f1f77bcf86cd799439011', name: 'Test Staff', role: 'admin' },
    })),
  };
});

// Mock models
vi.mock('@/models/Medicine', () => ({
  default: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
}));

vi.mock('@/models/Prescription', () => ({
  default: {
    findOne: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabOrder', () => ({
  default: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    find: vi.fn(),
    generateNextOrderId: vi.fn(async () => 'REQ-900'),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'lab-order-1' })),
  },
}));

vi.mock('@/lib/notificationService', () => ({
  dispatchNotification: vi.fn(async () => ({ notificationId: 'NOTIF-901' })),
}));

vi.mock('@/models/LabInvoice', () => ({
  default: {
    create: vi.fn(async (doc) => ({ ...doc, _id: 'lab-inv-1' })),
    find: vi.fn(),
    findOne: vi.fn(),
    aggregate: vi.fn(),
  },
}));

vi.mock('@/models/PharmacyInvoice', () => ({
  default: {
    create: vi.fn(async (doc) => ({ ...doc, _id: 'ph-inv-1' })),
    find: vi.fn(),
    aggregate: vi.fn(),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    generateNextInvoiceId: vi.fn(async () => 'INV-9001'),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'hosp-inv-1' })),
    find: vi.fn(),
    countDocuments: vi.fn(),
  },
}));

vi.mock('@/models/HospitalSetting', () => ({
  default: {
    getSettings: vi.fn(async () => ({
      billingMode: 'Centralized',
      departmentBillingConfig: {
        reception: { enabled: true, mode: 'merged', isFinal: true },
        pharmacy: { enabled: true, mode: 'merged', isFinal: false },
        laboratory: { enabled: true, mode: 'separate', isFinal: false },
      },
      pricingRules: {
        dailyBedRateGeneralWard: 1500,
        dailyBedRateICU: 8000,
        dailyBedRateEmergency: 2000,
        standardConsultationFee: 1000,
      },
    })),
  },
}));

vi.mock('@/models/Counter', () => ({
  default: {
    getNextSequence: vi.fn(async (key) => (key === 'labInvoiceId' ? 'LAB-INV-901' : 'PH-INV-901')),
  },
}));

vi.mock('@/models/Appointment', () => ({
  default: {
    findOne: vi.fn(),
    findById: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('@/models/Admission', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('@/models/Patient', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('@/models/AuditLog', () => ({
  default: {
    create: vi.fn(async () => ({})),
  },
}));

import Medicine from '@/models/Medicine';
import Prescription from '@/models/Prescription';
import DiagnosticTest from '@/models/DiagnosticTest';
import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import PharmacyInvoice from '@/models/PharmacyInvoice';
import HospitalInvoice from '@/models/HospitalInvoice';
import Patient from '@/models/Patient';
import Appointment from '@/models/Appointment';
import Admission from '@/models/Admission';
import { dispatchNotification } from '@/lib/notificationService';

import { deductMedicineStock } from '@/lib/inventoryUtils';
import { PATCH as patchPrescription } from '@/app/api/prescriptions/[id]/route';
import { GET as getLabInvoices, POST as postLabInvoice } from '@/app/api/lab/invoices/route';
import { POST as postPharmacyInvoice } from '@/app/api/pharmacy/invoices/route';
import { GET as getHospitalInvoices, POST as postHospitalInvoice } from '@/app/api/billing/invoices/route';
import { GET as getPendingCharges } from '@/app/api/billing/pending-charges/route';

const leanWrap = (val) => ({
  lean: vi.fn(async () => val),
  select: vi.fn(() => ({ lean: vi.fn(async () => val) })),
});

describe('Route Handler Verification for Billing, Dispense & Inventory Fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('lib/inventoryUtils.js — deductMedicineStock', () => {
    it('blocks with 409 before deducting any item if a later item has insufficient stock', async () => {
      Medicine.findOne
        .mockResolvedValueOnce({ _id: 'med-1', name: 'Panadol', sku: 'MED-1', stockQuantity: 50 })
        .mockResolvedValueOnce({ _id: 'med-2', name: 'Augmentin', sku: 'MED-2', stockQuantity: 2 });

      const result = await deductMedicineStock([
        { name: 'Panadol', sku: 'MED-1', qtyNeeded: 10 },
        { name: 'Augmentin', sku: 'MED-2', qtyNeeded: 5 },
      ]);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(409);
      expect(result.error).toContain('Augmentin');
      expect(result.error).toContain('2 available, 5 requested');
      expect(Medicine.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('atomically decrements stockQuantity when all items have sufficient stock', async () => {
      Medicine.findOne.mockResolvedValueOnce({
        _id: 'med-1',
        name: 'Panadol',
        sku: 'MED-1',
        stockQuantity: 50,
      });
      Medicine.findOneAndUpdate.mockResolvedValueOnce({ _id: 'med-1', stockQuantity: 40 });

      const result = await deductMedicineStock([{ name: 'Panadol', sku: 'MED-1', qtyNeeded: 10 }]);
      expect(result).toEqual({ ok: true });
      expect(Medicine.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'med-1', stockQuantity: { $gte: 10 } },
        { $inc: { stockQuantity: -10 } },
        { new: true }
      );
    });
  });

  describe('PATCH /api/prescriptions/[id] — Dispense Rx', () => {
    it('returns 409 Conflict when stock is insufficient and does not mark Dispensed', async () => {
      Prescription.findOne.mockResolvedValueOnce({
        _id: 'rx-obj-1',
        prescriptionId: 'RX-101',
        status: 'Pending',
        paymentStatus: 'Unpaid',
        drugs: [{ name: 'Augmentin', qtyNeeded: 10 }],
      });
      Medicine.findOne.mockResolvedValueOnce({ _id: 'med-2', name: 'Augmentin', stockQuantity: 3 });

      const req = new Request('http://localhost:3000/api/prescriptions/RX-101', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Dispensed', paymentStatus: 'Paid' }),
      });

      const res = await patchPrescription(req, { params: Promise.resolve({ id: 'RX-101' }) });
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('Insufficient stock');
      expect(Prescription.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('never marks an Unpaid prescription as Paid on dispense even if client sends Paid', async () => {
      Prescription.findOne.mockResolvedValueOnce({
        _id: 'rx-obj-2',
        prescriptionId: 'RX-102',
        status: 'Pending',
        paymentStatus: 'Unpaid',
        drugs: [{ name: 'Panadol', qtyNeeded: 5 }],
      });
      Medicine.findOne.mockResolvedValueOnce({ _id: 'med-1', name: 'Panadol', stockQuantity: 20 });
      Medicine.findOneAndUpdate.mockResolvedValueOnce({ _id: 'med-1', stockQuantity: 15 });
      Prescription.findByIdAndUpdate.mockResolvedValueOnce({
        _id: 'rx-obj-2',
        prescriptionId: 'RX-102',
        status: 'Dispensed',
        paymentStatus: 'Unpaid',
      });

      const req = new Request('http://localhost:3000/api/prescriptions/RX-102', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Dispensed', paymentStatus: 'Paid', paymentMethod: 'Cash' }),
      });

      const res = await patchPrescription(req, { params: Promise.resolve({ id: 'RX-102' }) });
      expect(res.status).toBe(200);
      expect(Prescription.findByIdAndUpdate).toHaveBeenCalledWith(
        'rx-obj-2',
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'Dispensed',
            paymentStatus: 'Unpaid',
            paymentMethod: 'Pending',
          }),
        }),
        expect.any(Object)
      );
    });
  });

  describe('POST /api/lab/invoices — Authoritative Tariff & Waived Status', () => {
    it('overrides spoofed client price using DiagnosticTest catalog and preserves Waived status', async () => {
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([{ testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', category: 'Hematology', price: 950 }])
      );
      LabOrder.findOneAndUpdate.mockResolvedValueOnce({});

      const req = new Request('http://localhost:3000/api/lab/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientName: 'Charity Patient',
          tests: [{ testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', price: 1 }],
          paymentStatus: 'Waived',
          advancePaid: 0,
        }),
      });

      const res = await postLabInvoice(req);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.invoice.subtotal).toBe(950);
      expect(data.invoice.totalAmount).toBe(950);
      expect(data.invoice.paymentStatus).toBe('Waived');
      expect(data.invoice.balanceDue).toBe(0);
    });

    it('rejects duplicate invoice creation with HTTP 409 when an order already has an invoice', async () => {
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([
          { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC) with ESR', category: 'Hematology', price: 950 },
          { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', category: 'Pathology', price: 450 },
        ])
      );
      LabInvoice.findOne.mockReturnValueOnce(
        leanWrap({
          invoiceId: 'LAB-INV-713',
          orderId: 'REQ-314',
          orderIds: ['REQ-314', 'REQ-315'],
          paymentStatus: 'Paid',
        })
      );

      const req = new Request('http://localhost:3000/api/lab/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientName: 'Muhammad Ahmed',
          orderId: 'REQ-314',
          orderIds: ['REQ-314', 'REQ-315'],
          tests: [
            { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC) with ESR', price: 950 },
            { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', price: 450 },
          ],
          paymentStatus: 'Unpaid',
        }),
      });

      const res = await postLabInvoice(req);
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.existingInvoiceId).toBe('LAB-INV-713');
      expect(LabInvoice.create).not.toHaveBeenCalled();
    });

    it('records Paid status with full paidAmount and 0 balanceDue even if advancePaid is 0', async () => {
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([{ testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', category: 'Hematology', price: 950 }])
      );
      LabInvoice.findOne.mockReturnValueOnce(leanWrap(null));
      LabOrder.updateMany.mockResolvedValueOnce({});

      const req = new Request('http://localhost:3000/api/lab/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'PAT-017',
          patientName: 'Muhammad Ahmed',
          orderId: 'REQ-314',
          tests: [{ testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', price: 950 }],
          paymentStatus: 'Paid',
          advancePaid: 0,
        }),
      });

      const res = await postLabInvoice(req);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.invoice.paymentStatus).toBe('Paid');
      expect(data.invoice.paidAmount).toBe(950);
      expect(data.invoice.balanceDue).toBe(0);
    });

    it('auto-creates Pending LabOrders and dispatches LAB_ORDER_CONFIRMED email/SMS for Walk-In bills', async () => {
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([
          { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', category: 'Biochemistry', price: 350, specimenType: 'Fluoride Plasma' },
          { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', category: 'Pathology', price: 450, specimenType: 'Midstream Urine' },
        ])
      );
      LabOrder.generateNextOrderId
        .mockResolvedValueOnce('REQ-901')
        .mockResolvedValueOnce('REQ-902');

      const req = new Request('http://localhost:3000/api/lab/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'WALK-IN',
          patientName: 'Tariq Mehmood',
          patientDetails: {
            phone: '0300-1234567',
            email: 'Tariq@Example.com',
            age: 34,
            gender: 'Male',
          },
          tests: [
            { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', price: 350 },
            { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', price: 450 },
          ],
          paymentStatus: 'Paid',
          paymentMethod: 'Cash',
        }),
      });

      const res = await postLabInvoice(req);
      expect(res.status).toBe(201);
      const data = await res.json();

      expect(data.createdOrderIds).toEqual(['REQ-901', 'REQ-902']);
      expect(data.invoice.orderId).toBe('REQ-901');
      expect(data.invoice.orderIds).toEqual(['REQ-901', 'REQ-902']);
      expect(data.invoice.paymentStatus).toBe('Paid');
      expect(data.invoice.paidAmount).toBe(800);
      expect(data.invoice.balanceDue).toBe(0);

      expect(LabOrder.create).toHaveBeenCalledTimes(2);
      expect(LabOrder.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          orderId: 'REQ-901',
          patientId: 'WALK-IN',
          patientName: 'Tariq Mehmood',
          specimenType: 'Fluoride Plasma',
          doctorName: 'Walk-In / Self-Referred',
          billingStatus: 'Paid',
          status: 'Pending',
          patientContact: expect.objectContaining({
            email: 'tariq@example.com',
            phone: '0300-1234567',
          }),
        })
      );
      expect(LabOrder.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          orderId: 'REQ-902',
          specimenType: 'Midstream Urine',
        })
      );

      // Flush fire-and-forget notification dispatch
      await new Promise((r) => setTimeout(r, 0));
      expect(dispatchNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'WALK-IN',
          recipientEmail: 'tariq@example.com',
          recipientPhone: '0300-1234567',
          type: 'LAB_ORDER_CONFIRMED',
          data: expect.objectContaining({
            invoiceId: 'LAB-INV-901',
            orderIds: ['REQ-901', 'REQ-902'],
            totalAmount: 800,
            paidAmount: 800,
            balanceDue: 0,
          }),
        })
      );
    });
  });

  describe('POST /api/pharmacy/invoices — Authoritative Medicine Pricing & 409 Stock Block', () => {
    it('returns 409 when walk-in sale exceeds available stock', async () => {
      Medicine.findOne.mockResolvedValueOnce({
        _id: 'med-3',
        name: 'Brufen 400mg',
        sku: 'MED-BRU',
        stockQuantity: 4,
        pricePerPack: 120,
        unitPrice: 12,
      });

      const req = new Request('http://localhost:3000/api/pharmacy/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientName: 'Walk-In Customer',
          items: [{ sku: 'MED-BRU', name: 'Brufen 400mg', qtyUnits: 10, billingType: 'Unit', unitPrice: 1 }],
        }),
      });

      const res = await postPharmacyInvoice(req);
      expect(res.status).toBe(409);
      expect(PharmacyInvoice.create).not.toHaveBeenCalled();
    });

    it('overrides spoofed unitPrice from Medicine catalog on valid walk-in sale', async () => {
      Medicine.findOne.mockResolvedValue({
        _id: 'med-3',
        name: 'Brufen 400mg',
        sku: 'MED-BRU',
        stockQuantity: 30,
        pricePerPack: 120,
        unitPrice: 12,
      });
      Medicine.findOneAndUpdate.mockResolvedValueOnce({ _id: 'med-3', stockQuantity: 25 });

      const req = new Request('http://localhost:3000/api/pharmacy/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientName: 'Walk-In Customer',
          items: [{ sku: 'MED-BRU', name: 'Brufen 400mg', qtyUnits: 5, billingType: 'Unit', unitPrice: 1 }],
        }),
      });

      const res = await postPharmacyInvoice(req);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.invoice.subtotal).toBe(60); // 5 * 12, not 5 * 1
      expect(data.invoice.totalAmount).toBe(60);
    });
  });

  describe('POST /api/billing/invoices — Consolidated Pricing & Prescription Status', () => {
    it('resolves authoritative LabOrder + Prescription prices and only sets paymentStatus Paid (not Dispensed)', async () => {
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([{ testCode: 'T-LIP', testName: 'Lipid Profile', price: 1800 }])
      );
      Prescription.findOne.mockReturnValueOnce(
        leanWrap({ _id: 'rx-1', prescriptionId: 'RX-500', totalAmount: 750 })
      );
      LabOrder.findOne.mockReturnValueOnce(
        leanWrap({ orderId: 'REQ-500', testName: 'Lipid Profile' })
      );
      Prescription.updateMany.mockResolvedValueOnce({});
      LabOrder.updateMany.mockResolvedValueOnce({});
      LabOrder.updateMany.mockResolvedValueOnce({});

      const req = new Request('http://localhost:3000/api/billing/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'PAT-001',
          patientName: 'Muhammad Ali',
          paymentStatus: 'Paid',
          items: [
            { department: 'Pharmacy', itemType: 'Medication', name: 'Rx-500', referenceId: 'RX-500', unitPrice: 1, totalPrice: 1 },
            { department: 'Laboratory', itemType: 'Diagnostic Test', name: 'Lipid Profile', referenceId: 'REQ-500', unitPrice: 1, totalPrice: 1 },
          ],
        }),
      });

      const res = await postHospitalInvoice(req);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.invoice.subtotal).toBe(2550); // 750 + 1800
      expect(data.invoice.totalAmount).toBe(2550);

      // Must update paymentStatus: 'Paid' ONLY without setting status: 'Dispensed'
      expect(Prescription.updateMany).toHaveBeenCalledWith(
        { consultationId: 'RX-500' },
        { paymentStatus: 'Paid' }
      );
      expect(LabOrder.updateMany).toHaveBeenCalledWith(
        { orderId: { $in: ['REQ-500'] } },
        { $set: { billingStatus: 'Paid', invoiceId: expect.any(String) } }
      );
      expect(LabOrder.updateMany).toHaveBeenCalledWith(
        { orderId: { $in: ['REQ-500'] }, status: 'Pending' },
        { $set: { status: 'In Progress' } }
      );
    });
  });

  describe('GET /api/billing/pending-charges — Dynamic DiagnosticTest Tariffs', () => {
    it('returns catalog price for matching LabOrders and 800 fallback for unlisted tests', async () => {
      HospitalInvoice.find.mockReturnValueOnce(leanWrap([]));
      LabInvoice.find.mockReturnValueOnce(leanWrap([]));
      DiagnosticTest.find.mockReturnValueOnce(
        leanWrap([{ testCode: 'T-CBC', testName: 'Complete Blood Count (CBC)', price: 950 }])
      );
      Patient.findOne.mockReturnValueOnce(
        leanWrap({ _id: 'p1', patientId: 'PAT-001', name: 'Muhammad Ali', phone: '03001234567' })
      );
      Admission.findOne.mockReturnValueOnce(leanWrap(null));
      Appointment.find.mockReturnValueOnce(leanWrap([]));
      Prescription.find.mockReturnValueOnce(leanWrap([]));
      LabOrder.find.mockReturnValueOnce(
        leanWrap([
          { orderId: 'REQ-1', testName: 'Complete Blood Count (CBC)', priority: 'Routine', doctorName: 'Dr. Raza' },
          { orderId: 'REQ-2', testName: 'Custom Unlisted Assay', priority: 'Routine', doctorName: 'Dr. Raza' },
        ])
      );

      const req = new Request('http://localhost:3000/api/billing/pending-charges?patientId=PAT-001&department=Laboratory');
      const res = await getPendingCharges(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.charges.labOrders[0].fee).toBe(950);
      expect(data.charges.labOrders[1].fee).toBe(800);
      expect(data.charges.subtotals.laboratory).toBe(1750);
    });
  });

  describe('GET /api/billing/invoices & GET /api/lab/invoices — Query & Aggregation', () => {
    it('combines search and department filters using $and without overwriting $or', async () => {
      const chain = {
        sort: vi.fn(() => chain),
        skip: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        lean: vi.fn(async () => []),
      };
      HospitalInvoice.find.mockReturnValueOnce(chain);
      HospitalInvoice.countDocuments.mockResolvedValueOnce(0);

      const req = new Request('http://localhost:3000/api/billing/invoices?search=Ali&department=Pharmacy');
      const res = await getHospitalInvoices(req);
      expect(res.status).toBe(200);

      const passedQuery = HospitalInvoice.find.mock.calls[0][0];
      expect(passedQuery.$and).toBeDefined();
      expect(passedQuery.$and).toHaveLength(2);
    });

    it('computes lab invoice summary via MongoDB aggregate instead of full collection scan', async () => {
      const chain = {
        sort: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        lean: vi.fn(async () => []),
      };
      LabInvoice.find.mockReturnValueOnce(chain);
      LabInvoice.aggregate.mockResolvedValueOnce([
        { _id: 'Paid', count: 4, revenue: 5200 },
        { _id: 'Unpaid', count: 2, revenue: 1800 },
        { _id: 'Waived', count: 1, revenue: 950 },
      ]);

      const req = new Request('http://localhost:3000/api/lab/invoices');
      const res = await getLabInvoices(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(LabInvoice.aggregate).toHaveBeenCalledTimes(1);
      expect(data.summary).toEqual({
        totalInvoices: 7,
        totalRevenue: 5200,
        paidCount: 4,
        unpaidCount: 2,
        waivedCount: 1,
        currency: 'PKR',
      });
    });
  });
});
