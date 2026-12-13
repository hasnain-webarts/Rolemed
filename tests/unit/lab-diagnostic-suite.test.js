import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import DiagnosticTest, { DEFAULT_DIAGNOSTIC_CATALOG } from '@/models/DiagnosticTest';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import {
  resolveLabOrderFee,
  matchDiagnosticTest,
  buildInitialMetricValues,
  buildCatalogSubmission,
  getSiblingLabOrders,
  groupLabOrdersByBatch,
  invoiceMatchesOrder,
  computeLabOutstandingBalance,
  formatReferringDoctor,
  matchesCompletedQueueSearch,
  paginateItems,
  buildPaginationSequence,
} from '@/lib/labCatalogUtils';
import { formatLabReportEntries } from '@/lib/labReportDispatcher';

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

  describe('Dynamic Catalog Parameter Matching & Submission Helpers', () => {
    it('matches all 12 DEFAULT_DIAGNOSTIC_CATALOG tests with their complete metrics definitions', () => {
      for (const catalogTest of DEFAULT_DIAGNOSTIC_CATALOG) {
        const matched = matchDiagnosticTest(catalogTest.testName, DEFAULT_DIAGNOSTIC_CATALOG);
        expect(matched).not.toBeNull();
        expect(matched.testCode).toBe(catalogTest.testCode);
        expect(matched.metrics.length).toBe(catalogTest.metrics.length);
      }

      const ua = matchDiagnosticTest('Urine Routine Examination (Urine R/E)', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(ua.metrics.map((m) => m.key)).toEqual(['appearance', 'spGravity', 'ph', 'protein', 'pusCells', 'rbcUr']);

      const cbc = matchDiagnosticTest('Complete Blood Count (CBC) with ESR', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(cbc.metrics.map((m) => m.key)).toEqual(['hb', 'wbc', 'platelets', 'rbc', 'esr']);

      const hba1c = matchDiagnosticTest('Glycated Hemoglobin (HbA1c)', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(hba1c.metrics.map((m) => m.key)).toEqual(['hba1c', 'eag']);

      const lft = matchDiagnosticTest('Liver Function Panel (ALT, AST, Bilirubin)', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(lft.metrics.map((m) => m.key)).toEqual(['alt', 'ast', 'bilirubin', 'alp']);

      const rft = matchDiagnosticTest('Renal Function Panel (Urea, Creatinine)', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(rft.metrics.map((m) => m.key)).toEqual(['creatinine', 'bun', 'uricAcid']);

      const dengue = matchDiagnosticTest('Dengue NS1 Antigen & Serology', DEFAULT_DIAGNOSTIC_CATALOG);
      expect(dengue.metrics).toHaveLength(3);
      expect(dengue.metrics.every((m) => m.fieldType === 'select')).toBe(true);
    });

    it('matches seeded and variant test names while returning null for unlisted assays', () => {
      expect(
        matchDiagnosticTest('Complete Blood Count (CBC) with Platelets', DEFAULT_DIAGNOSTIC_CATALOG)?.testCode
      ).toBe('T-CBC');
      expect(
        matchDiagnosticTest('Lipid Profile (Cholesterol, HDL, LDL, Triglycerides)', DEFAULT_DIAGNOSTIC_CATALOG)?.testCode
      ).toBe('T-LIP');
      expect(
        matchDiagnosticTest('Liver Function Tests (LFT Panel) with Bilirubin', DEFAULT_DIAGNOSTIC_CATALOG)?.testCode
      ).toBe('T-LFT');
      expect(
        matchDiagnosticTest('Dengue NS1 Antigen Rapid & Serology', DEFAULT_DIAGNOSTIC_CATALOG)?.testCode
      ).toBe('T-DENGUE');

      expect(matchDiagnosticTest('Unlisted Rare Assay', DEFAULT_DIAGNOSTIC_CATALOG)).toBeNull();
      expect(
        matchDiagnosticTest('Cardiac Enzymes: Troponin-I Quantitative & CK-MB', DEFAULT_DIAGNOSTIC_CATALOG)
      ).toBeNull();
      expect(
        matchDiagnosticTest('Typhidot IgM / IgG (Enteric Fever Screening)', DEFAULT_DIAGNOSTIC_CATALOG)
      ).toBeNull();
    });

    it('matches custom catalog tests with custom metrics cleanly', () => {
      const customCatalog = [
        ...DEFAULT_DIAGNOSTIC_CATALOG,
        {
          testCode: 'T-101',
          testName: 'Serum Ferritin Profile',
          price: 1800,
          metrics: [
            { name: 'Serum Ferritin', key: 'serumferritin', unit: 'ng/mL', referenceRange: '20 - 250', fieldType: 'number', isRequired: true },
          ],
        },
      ];

      const matched = matchDiagnosticTest('Serum Ferritin Profile', customCatalog);
      expect(matched?.testCode).toBe('T-101');
      expect(matched?.metrics).toHaveLength(1);
      expect(matchDiagnosticTest('Unrelated Custom String 101', customCatalog)).toBeNull();
    });

    it('initializes metric values case-insensitively and strips trailing units to prevent double-appending', () => {
      const cbc = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-CBC');
      const rft = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-RFT');
      const hba1c = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-HBA1C');

      const cbcInit = buildInitialMetricValues(cbc.metrics, {
        hb: '14.2 g/dL',
        WBC: '7.5 K/µL',
        esr: '12 mm/hr',
      });
      expect(cbcInit).toEqual({
        hb: '14.2',
        wbc: '7.5',
        platelets: '',
        rbc: '',
        esr: '12',
      });

      const rftInit = buildInitialMetricValues(rft.metrics, {
        creatinine: '0.9 mg/dL',
        uricacid: '5.4 mg/dL',
      });
      expect(rftInit).toEqual({
        creatinine: '0.9',
        bun: '',
        uricAcid: '5.4',
      });

      const hba1cInit = buildInitialMetricValues(hba1c.metrics, { hba1c: '5.6%' });
      expect(hba1cInit).toEqual({ hba1c: '5.6', eag: '' });
    });

    it('compiles structured resultMetrics with units, omits blank optional fields, and handles empty fallback', () => {
      const hba1c = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-HBA1C');
      const compiled = buildCatalogSubmission(
        hba1c,
        { hba1c: '6.1%', eag: '' },
        'Borderline prediabetic range.'
      );

      expect(compiled.metrics).toEqual({ hba1c: '6.1%' });
      expect(compiled.resultString).toContain('Glycated Hemoglobin (HbA1c): HbA1c Level: 6.1%');
      expect(compiled.resultString).toContain('(Ref: < 5.7 (Normal), 5.7 - 6.4 (Prediabetes))');
      expect(compiled.resultString).toContain('Borderline prediabetic range.');

      const cbc = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-CBC');
      const cbcCompiled = buildCatalogSubmission(cbc, { hb: '14.0', esr: '11' }, '');
      expect(cbcCompiled.metrics).toEqual({ hb: '14.0 g/dL', esr: '11 mm/hr' });

      const ua = DEFAULT_DIAGNOSTIC_CATALOG.find((t) => t.testCode === 'T-UA');
      const fallbackCompiled = buildCatalogSubmission(ua, {}, 'Specimen clear, no abnormalities noted.');
      expect(fallbackCompiled.metrics).toEqual({ findings: 'Specimen clear, no abnormalities noted.' });
      expect(fallbackCompiled.resultString).toBe('Specimen clear, no abnormalities noted.');

      const defaultFallback = buildCatalogSubmission(ua, {}, '');
      expect(defaultFallback.metrics).toEqual({});
      expect(defaultFallback.resultString).toBe('Diagnostic examination completed within expected clinical limits.');
    });
  });

  describe('Combined Multi-Order Grouping & LabInvoice Matching', () => {
    const sampleOrders = [
      { orderId: 'REQ-315', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: 'CON-1008', testName: 'Urine Routine Examination (Urine R/E)', status: 'Completed', billingStatus: 'Unbilled', date: '2026-12-09' },
      { orderId: 'REQ-314', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: 'CON-1008', testName: 'Complete Blood Count (CBC) with ESR', status: 'Completed', billingStatus: 'Unbilled', date: '2026-12-09' },
      { orderId: 'REQ-313', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: 'CON-1008', testName: 'Fasting Blood Sugar (FBS)', status: 'Completed', billingStatus: 'Unbilled', date: '2026-12-09' },
      { orderId: 'REQ-312', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: 'CON-1008', testName: 'Lipid Profile', status: 'Cancelled', billingStatus: 'Unbilled', date: '2026-12-09' },
      { orderId: 'REQ-311', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: 'CON-1008', testName: 'Thyroid Stimulating Hormone (TSH)', status: 'Completed', billingStatus: 'Paid', date: '2026-12-09' },
      { orderId: 'REQ-310', patientId: 'PAT-005', patientName: 'Ghulam Rasool', consultationId: 'CON-1008', testName: 'Fasting Blood Sugar (FBS)', status: 'Pending', billingStatus: 'Unbilled', date: '2026-12-09' },
      { orderId: 'REQ-309', patientId: 'PAT-017', patientName: 'Muhammad Ahmed', consultationId: '', testName: 'Chest X-Ray (PA View)', status: 'Pending', billingStatus: 'Unbilled', date: '2026-12-09' },
    ];

    it('validates LabInvoice with multi-order orderIds array and consultationId', () => {
      const combinedInvoice = new LabInvoice({
        invoiceId: 'LAB-INV-901',
        patientName: 'Muhammad Ahmed',
        patientId: 'PAT-017',
        orderId: 'REQ-313',
        orderIds: ['REQ-313', 'REQ-314', 'REQ-315'],
        consultationId: 'CON-1008',
        tests: [
          { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', category: 'Biochemistry', price: 350 },
          { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC) with ESR', category: 'Hematology', price: 950 },
          { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', category: 'Pathology', price: 450 },
        ],
        subtotal: 1750,
        discount: 0,
        totalAmount: 1750,
        paidAmount: 1750,
        balanceDue: 0,
        paymentStatus: 'Paid',
        paymentMethod: 'Cash',
      });

      expect(combinedInvoice.validateSync()).toBeUndefined();
      expect(combinedInvoice.orderIds).toEqual(['REQ-313', 'REQ-314', 'REQ-315']);
      expect(combinedInvoice.consultationId).toBe('CON-1008');
    });

    it('bundles same-consultation sibling orders sorted by orderId and respects unbilledOnly & status exclusions', () => {
      const anchor = sampleOrders.find((o) => o.orderId === 'REQ-315');
      const unbilledBundle = getSiblingLabOrders(anchor, sampleOrders, { unbilledOnly: true });
      expect(unbilledBundle.map((o) => o.orderId)).toEqual(['REQ-313', 'REQ-314', 'REQ-315']);

      const allActiveBundle = getSiblingLabOrders(anchor, sampleOrders, { unbilledOnly: false });
      expect(allActiveBundle.map((o) => o.orderId)).toEqual(['REQ-311', 'REQ-313', 'REQ-314', 'REQ-315']);

      const standalone = sampleOrders.find((o) => o.orderId === 'REQ-309');
      expect(getSiblingLabOrders(standalone, sampleOrders, { unbilledOnly: true }).map((o) => o.orderId)).toEqual([
        'REQ-309',
      ]);
    });

    it('groups same-consultation orders into a batch while leaving standalone orders ungrouped', () => {
      const activeOrders = sampleOrders.filter((o) => o.status !== 'Cancelled' && o.billingStatus !== 'Paid');
      const groups = groupLabOrdersByBatch(activeOrders);

      expect(groups).toHaveLength(3);
      expect(groups[0].consultationId).toBe('CON-1008');
      expect(groups[0].patientId).toBe('PAT-017');
      expect(groups[0].isBatch).toBe(true);
      expect(groups[0].orders.map((o) => o.orderId)).toEqual(['REQ-315', 'REQ-314', 'REQ-313']);

      expect(groups[1].isBatch).toBe(false);
      expect(groups[1].orders.map((o) => o.orderId)).toEqual(['REQ-310']);

      expect(groups[2].isBatch).toBe(false);
      expect(groups[2].orders.map((o) => o.orderId)).toEqual(['REQ-309']);
    });

    it('matches invoices by both legacy single orderId and multi-order orderIds case-insensitively', () => {
      const multiInv = { orderId: 'REQ-313', orderIds: ['REQ-313', 'REQ-314', 'REQ-315'] };
      expect(invoiceMatchesOrder(multiInv, 'req-314')).toBe(true);
      expect(invoiceMatchesOrder(multiInv, 'REQ-315')).toBe(true);
      expect(invoiceMatchesOrder(multiInv, 'REQ-999')).toBe(false);

      const legacyInv = { orderId: 'REQ-201' };
      expect(invoiceMatchesOrder(legacyInv, 'REQ-201')).toBe(true);
      expect(invoiceMatchesOrder(legacyInv, 'REQ-202')).toBe(false);
    });

    it('computes accurate outstanding balance from catalog tariffs, combined batches, partial payments, and waived/hospital invoices', () => {
      const singleOrder = {
        orderId: 'REQ-315',
        testName: 'Urine Routine Examination (Urine R/E)',
        status: 'Completed',
        billingStatus: 'Unbilled',
      };
      const singleResult = computeLabOutstandingBalance({
        labOrder: singleOrder,
        catalogTests: DEFAULT_DIAGNOSTIC_CATALOG,
      });
      expect(singleResult.isSettled).toBe(false);
      expect(singleResult.amountDue).toBe(450);
      expect(singleResult.totalBill).toBe(450);
      expect(singleResult.invoiceStatus).toBe('Unpaid');

      const batchOrders = [
        { orderId: 'REQ-313', testName: 'Fasting Blood Sugar (FBS)', status: 'Completed', billingStatus: 'Unbilled' },
        { orderId: 'REQ-314', testName: 'Complete Blood Count (CBC) with ESR', status: 'Completed', billingStatus: 'Unbilled' },
        singleOrder,
      ];
      const batchResult = computeLabOutstandingBalance({
        labOrder: singleOrder,
        siblingUnbilledOrders: batchOrders,
        catalogTests: DEFAULT_DIAGNOSTIC_CATALOG,
      });
      expect(batchResult.isSettled).toBe(false);
      expect(batchResult.amountDue).toBe(1750);
      expect(batchResult.totalBill).toBe(1750);
      expect(batchResult.relatedOrderIds).toEqual(['REQ-313', 'REQ-314', 'REQ-315']);

      const partialResult = computeLabOutstandingBalance({
        labOrder: singleOrder,
        invoice: {
          orderId: 'REQ-313',
          orderIds: ['REQ-313', 'REQ-314', 'REQ-315'],
          totalAmount: 1750,
          paidAmount: 750,
          balanceDue: 1000,
          paymentStatus: 'Partially Paid',
        },
      });
      expect(partialResult.isSettled).toBe(false);
      expect(partialResult.amountDue).toBe(1000);
      expect(partialResult.totalBill).toBe(1750);
      expect(partialResult.advancePaid).toBe(750);
      expect(partialResult.invoiceStatus).toBe('Partially Paid');

      const waivedResult = computeLabOutstandingBalance({
        labOrder: singleOrder,
        invoice: { orderId: 'REQ-315', totalAmount: 450, balanceDue: 0, paymentStatus: 'Waived' },
      });
      expect(waivedResult.isSettled).toBe(true);
      expect(waivedResult.amountDue).toBe(0);

      const hospitalPaidResult = computeLabOutstandingBalance({
        labOrder: singleOrder,
        hospitalInvoice: { invoiceId: 'HOSP-901', totalAmount: 450, paymentStatus: 'Paid' },
      });
      expect(hospitalPaidResult.isSettled).toBe(true);
      expect(hospitalPaidResult.amountDue).toBe(0);
    });

    it('formats completed LabOrders with catalog parameter names and reference ranges for report emails', () => {
      const formatted = formatLabReportEntries(
        [
          {
            orderId: 'REQ-314',
            testName: 'Complete Blood Count (CBC) with ESR',
            specimenType: 'Whole Blood (EDTA)',
            doctorName: 'Dr. Ayesha Siddiqui',
            date: '2026-12-09',
            processedBy: 'Zainab Bibi, Lab Technologist',
            findings: 'All hematological indices normal.',
            criticalAlert: false,
            resultMetrics: {
              hb: '14.2 g/dL',
              esr: '12 mm/hr',
            },
          },
          {
            orderId: 'REQ-315',
            testName: 'Urine Routine Examination (Urine R/E)',
            specimenType: 'Midstream Urine',
            findings: 'Clear specimen.',
            resultMetrics: {
              spgravity: '1.015',
              findings: 'Should not duplicate findings row',
            },
          },
        ],
        DEFAULT_DIAGNOSTIC_CATALOG
      );

      expect(formatted).toHaveLength(2);
      expect(formatted[0].metricRows).toEqual([
        { name: 'Hemoglobin (Hb)', value: '14.2 g/dL', referenceRange: '13.5 - 17.5 (M), 12.0 - 15.5 (F) g/dL' },
        { name: 'ESR (Westergren)', value: '12 mm/hr', referenceRange: '0 - 15 (M), 0 - 20 (F) mm/hr' },
      ]);
      expect(formatted[1].metricRows).toEqual([
        { name: 'Specific Gravity', value: '1.015', referenceRange: '1.005 - 1.030' },
      ]);
    });

    it('validates LabInvoice with walk-in patientDetails (phone, email, age, gender, cnic)', () => {
      const walkInInvoice = new LabInvoice({
        invoiceId: 'LAB-INV-902',
        patientId: 'WALK-IN',
        patientName: 'Tariq Mehmood',
        patientDetails: {
          phone: '0300-1234567',
          email: 'Tariq@Example.com',
          age: 34,
          gender: 'Male',
          cnic: '35202-1234567-1',
        },
        tests: [{ testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', category: 'Biochemistry', price: 350 }],
        subtotal: 350,
        discount: 0,
        totalAmount: 350,
        paidAmount: 350,
        balanceDue: 0,
        paymentStatus: 'Paid',
        paymentMethod: 'Cash',
      });

      expect(walkInInvoice.validateSync()).toBeUndefined();
      expect(walkInInvoice.patientDetails.email).toBe('tariq@example.com');
      expect(walkInInvoice.patientDetails.age).toBe(34);
      expect(walkInInvoice.patientDetails.gender).toBe('Male');
    });

    it('validates walk-in LabOrder without registered Patient ObjectId and formats referring doctors cleanly', () => {
      const walkInOrder = new LabOrder({
        orderId: 'REQ-910',
        patientId: 'WALK-IN',
        patientName: 'Tariq Mehmood',
        patientContact: {
          phone: '0300-1234567',
          email: 'Tariq@Example.com',
          age: 34,
          gender: 'Male',
        },
        doctorName: 'Walk-In / Self-Referred',
        testName: 'Fasting Blood Sugar (FBS)',
        specimenType: 'Fluoride Plasma',
        status: 'Pending',
        billingStatus: 'Paid',
      });

      expect(walkInOrder.validateSync()).toBeUndefined();
      expect(walkInOrder.patientContact.email).toBe('tariq@example.com');

      expect(formatReferringDoctor('Walk-In / Self-Referred')).toBe('Walk-In / Self-Referred');
      expect(formatReferringDoctor('Dr. Ayesha Siddiqui')).toBe('Dr. Ayesha Siddiqui');
      expect(formatReferringDoctor('Ayesha Siddiqui')).toBe('Dr. Ayesha Siddiqui');
      expect(formatReferringDoctor('')).toBe('Referring Physician');
    });
  });

  describe('Completed Queue Search & Pagination Helpers', () => {
    it('slices items cleanly using fixed page size 6 and clamps out-of-range pages', () => {
      const items = Array.from({ length: 14 }, (_, idx) => ({ id: idx + 1 }));

      const page1 = paginateItems(items, 1, 6);
      expect(page1.totalItems).toBe(14);
      expect(page1.totalPages).toBe(3);
      expect(page1.currentPage).toBe(1);
      expect(page1.startItem).toBe(1);
      expect(page1.endItem).toBe(6);
      expect(page1.pageItems.map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6]);

      const page2 = paginateItems(items, 2, 6);
      expect(page2.startItem).toBe(7);
      expect(page2.endItem).toBe(12);
      expect(page2.pageItems.map((i) => i.id)).toEqual([7, 8, 9, 10, 11, 12]);

      const page3 = paginateItems(items, 3, 6);
      expect(page3.startItem).toBe(13);
      expect(page3.endItem).toBe(14);
      expect(page3.pageItems.map((i) => i.id)).toEqual([13, 14]);

      const clampedHigh = paginateItems(items, 9, 6);
      expect(clampedHigh.currentPage).toBe(3);
      expect(clampedHigh.pageItems.map((i) => i.id)).toEqual([13, 14]);

      const empty = paginateItems([], 2, 6);
      expect(empty).toEqual({
        pageItems: [],
        currentPage: 1,
        totalPages: 1,
        totalItems: 0,
        startItem: 0,
        endItem: 0,
      });
    });

    it('builds compact pagination sequences with ellipsis markers for large page counts', () => {
      expect(buildPaginationSequence(1, 1)).toEqual([]);
      expect(buildPaginationSequence(1, 3)).toEqual([1, 2, 3]);
      expect(buildPaginationSequence(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(buildPaginationSequence(1, 10)).toEqual([1, 2, 3, 4, '...', 10]);
      expect(buildPaginationSequence(5, 10)).toEqual([1, '...', 4, 5, 6, '...', 10]);
      expect(buildPaginationSequence(9, 10)).toEqual([1, '...', 7, 8, 9, 10]);
    });

    it('matches completed queue cards across patient, order IDs, consultation ID, invoice ID, and tests', () => {
      const sampleItem = {
        consultationId: 'CON-1008',
        order: {
          orderId: 'REQ-315',
          patientId: 'PAT-017',
          patientName: 'Muhammad Ahmed',
          testName: 'Urine Routine Examination (Urine R/E)',
        },
        orders: [
          { orderId: 'REQ-315', testName: 'Urine Routine Examination (Urine R/E)' },
          { orderId: 'REQ-314', testName: 'Complete Blood Count (CBC) with ESR' },
        ],
        invoice: { invoiceId: 'LAB-INV-713' },
      };

      expect(matchesCompletedQueueSearch(sampleItem, '')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, '  ahmed ')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'pat-017')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'req-314')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'con-1008')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'cbc')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'lab-inv-713')).toBe(true);
      expect(matchesCompletedQueueSearch(sampleItem, 'lipid profile')).toBe(false);
    });
  });
});
