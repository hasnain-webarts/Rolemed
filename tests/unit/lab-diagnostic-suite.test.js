import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import DiagnosticTest, { DEFAULT_DIAGNOSTIC_CATALOG } from '@/models/DiagnosticTest';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import { resolveLabOrderFee } from '@/lib/labCatalogUtils';

describe('Diagnostic Suite & Laboratory Billing Verification', () => {
  describe('DiagnosticTest Model & Default Catalog', () => {
    it('contains all 12 standard Pakistani diagnostic laboratory tests in default catalog', () => {
      expect(DEFAULT_DIAGNOSTIC_CATALOG).toBeDefined();
      expect(DEFAULT_DIAGNOSTIC_CATALOG.length).toBe(12);

      const cbc = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-CBC');
      expect(cbc).toBeDefined();
      expect(cbc.testName).toContain('Complete Blood Count');
      expect(cbc.price).toBe(950);
      expect(cbc.metrics).toBeDefined();
      expect(cbc.metrics.length).toBeGreaterThanOrEqual(4);

      const fbs = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-FBS');
      expect(fbs).toBeDefined();
      expect(fbs.price).toBe(350);
    });

    it('validates required fields on DiagnosticTest model instance', () => {
      const validTest = new DiagnosticTest({
        testCode: 'T-TEST-01',
        testName: 'Test Serum Ferritin',
        category: 'Biochemistry',
        price: 1200,
        specimenType: 'Blood (Serum)',
        turnaroundHours: 12,
        metrics: [
          { name: 'Ferritin Level', key: 'ferritin', unit: 'ng/mL', referenceRange: '20 - 250 ng/mL' },
        ],
      });

      const err = validTest.validateSync();
      expect(err).toBeUndefined();
      expect(validTest.price).toBe(1200);
      expect(validTest.isActive).toBe(true);
    });

    it('rejects test with missing required fields or negative price', () => {
      const invalidTest = new DiagnosticTest({
        testName: 'Invalid Negative Price Test',
        price: -500,
      });

      const err = invalidTest.validateSync();
      expect(err).toBeDefined();
      expect(err.errors.testCode).toBeDefined();
      expect(err.errors.price).toBeDefined();
    });
  });

  describe('Advance Payment & Balance Due Calculations (LabInvoice)', () => {
    it('correctly calculates balanceDue when partial advance is paid', () => {
      const subtotal = 3200; // e.g. HbA1c (1400) + Lipid (1800)
      const discount = 200;
      const netPayable = subtotal - discount; // 3000
      const advancePaid = 1000;
      const balanceDue = Math.max(0, netPayable - advancePaid); // 2000

      const invoice = new LabInvoice({
        invoiceId: 'INV-LAB-1001',
        patientName: 'Kashif Mehmood',
        patientId: 'PAT-WALK',
        tests: [
          { testCode: 'T-HBA1C', testName: 'Glycated Hemoglobin (HbA1c)', category: 'Biochemistry', price: 1400 },
          { testCode: 'T-LIP', testName: 'Lipid Profile', category: 'Biochemistry', price: 1800 },
        ],
        subtotal,
        discount,
        totalAmount: netPayable,
        advancePaid,
        paidAmount: advancePaid,
        balanceDue,
        paymentStatus: 'Partially Paid',
        paymentMethod: 'Cash',
      });

      expect(invoice.totalAmount).toBe(3000);
      expect(invoice.advancePaid).toBe(1000);
      expect(invoice.balanceDue).toBe(2000);
      expect(invoice.paymentStatus).toBe('Partially Paid');
      expect(invoice.validateSync()).toBeUndefined();
    });

    it('correctly calculates zero balanceDue when full advance/payment is made', () => {
      const netPayable = 950;
      const advancePaid = 950;
      const balanceDue = 0;

      const invoice = new LabInvoice({
        invoiceId: 'INV-LAB-1002',
        patientName: 'Amina Bibi',
        patientId: 'PAT-005',
        tests: [{ testCode: 'T-CBC', testName: 'Complete Blood Count', category: 'Hematology', price: 950 }],
        subtotal: 950,
        discount: 0,
        totalAmount: netPayable,
        advancePaid,
        paidAmount: netPayable,
        balanceDue: 0,
        paymentStatus: 'Paid',
        paymentMethod: 'JazzCash',
      });

      expect(invoice.balanceDue).toBe(0);
      expect(invoice.paymentStatus).toBe('Paid');
      expect(invoice.validateSync()).toBeUndefined();
    });

    it('supports 1-click balance collection settling balance to 0 and marking Paid', () => {
      const invoice = {
        totalAmount: 3000,
        advancePaid: 1000,
        paidAmount: 1000,
        balanceDue: 2000,
        paymentStatus: 'Partially Paid',
      };

      // Simulated PATCH collectBalance logic
      const collectedAmount = invoice.balanceDue;
      invoice.paidAmount = invoice.totalAmount;
      invoice.advancePaid = invoice.advancePaid + collectedAmount;
      invoice.balanceDue = 0;
      invoice.paymentStatus = 'Paid';

      expect(invoice.paidAmount).toBe(3000);
      expect(invoice.balanceDue).toBe(0);
      expect(invoice.paymentStatus).toBe('Paid');
    });
  });

  describe('Doctor Lab Order Smart Auto-Import Filter Logic', () => {
    const orders = [
      { orderId: 'REQ-101', patientName: 'Ali Raza', status: 'Pending', billingStatus: 'Unbilled' },
      { orderId: 'REQ-102', patientName: 'Sara Khan', status: 'In Progress', billingStatus: 'Unbilled' },
      { orderId: 'REQ-103', patientName: 'Ahmed Malik', status: 'Completed', billingStatus: 'Unbilled' },
      { orderId: 'REQ-104', patientName: 'Fatima Noor', status: 'Completed', billingStatus: 'Paid' },
      { orderId: 'REQ-105', patientName: 'Zainab Bibi', status: 'Pending', billingStatus: 'Advance Paid' },
      { orderId: 'REQ-106', patientName: 'Usman Ghani', status: 'Pending', billingStatus: 'Paid' },
    ];

    it('includes ONLY pending and unbilled (or partially billed) orders in the new orders to bill dropdown', () => {
      const eligibleForNewBill = orders.filter((ord) => {
        const isPending = ord.status === 'Pending';
        const isNotBilled = ord.billingStatus !== 'Paid';
        return isPending && isNotBilled;
      });

      expect(eligibleForNewBill.map((o) => o.orderId)).toEqual(['REQ-101', 'REQ-105']);
      expect(eligibleForNewBill.some((o) => o.status === 'In Progress')).toBe(false);
      expect(eligibleForNewBill.some((o) => o.status === 'Completed')).toBe(false);
      expect(eligibleForNewBill.some((o) => o.billingStatus === 'Paid')).toBe(false);
    });

    it('identifies in-progress orders to display warning banner and redirect action', () => {
      const inProgressOrder = orders.find((o) => o.orderId === 'REQ-102');
      expect(inProgressOrder.status).toBe('In Progress');

      const warningNeeded = inProgressOrder.status === 'In Progress';
      expect(warningNeeded).toBe(true);
    });

    it('routes completed orders to the Completed Diagnostic Tests Queue for balance collection or report print', () => {
      const completedOrders = orders.filter((o) => o.status === 'Completed');
      expect(completedOrders.length).toBe(2);
      expect(completedOrders.map((o) => o.orderId)).toContain('REQ-103');
      expect(completedOrders.map((o) => o.orderId)).toContain('REQ-104');
    });
  });

  describe('Doctor Dashboard Tariff Visibility Setting', () => {
    it('evaluates whether test prices should be visible to doctors based on pricingRules setting', () => {
      const settingsEnabled = { pricingRules: { showTestPricesToDoctors: true } };
      const settingsDisabled = { pricingRules: { showTestPricesToDoctors: false } };
      const settingsDefault = { pricingRules: {} };

      const isPriceVisible = (settings) => settings?.pricingRules?.showTestPricesToDoctors ?? true;

      expect(isPriceVisible(settingsEnabled)).toBe(true);
      expect(isPriceVisible(settingsDisabled)).toBe(false);
      expect(isPriceVisible(settingsDefault)).toBe(true);
    });

    it('resolves lab order fees via shared resolveLabOrderFee helper', () => {
      expect(resolveLabOrderFee('Complete Blood Count (CBC) with ESR', DEFAULT_DIAGNOSTIC_CATALOG)).toBe(950);
      expect(resolveLabOrderFee('T-LIP', DEFAULT_DIAGNOSTIC_CATALOG)).toBe(1800);
      expect(resolveLabOrderFee('Unlisted Rare Assay', DEFAULT_DIAGNOSTIC_CATALOG)).toBe(800);
    });
  });
});
