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
    getNextSequence: vi.fn(async () => 'LAB-INV-777'),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    countDocuments: vi.fn(async () => 12),
    findOne: vi.fn(),
    findOneAndDelete: vi.fn(),
    create: vi.fn(),
  },
  DEFAULT_DIAGNOSTIC_CATALOG: [],
}));

vi.mock('@/models/LabOrder', () => ({
  default: {
    countDocuments: vi.fn(),
  },
}));

import Counter from '@/models/Counter';
import DiagnosticTest from '@/models/DiagnosticTest';
import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import { handleApiError } from '@/lib/authGuard';
import { POST as postLabTest } from '@/app/api/lab/tests/route';
import { DELETE as deleteLabTest } from '@/app/api/lab/tests/[id]/route';

describe('Wave 3 Lab Catalog Safety, Error Mapping & Atomic IDs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('LAB-13: DELETE /api/lab/tests/[id] soft-disables referenced tests and hard-deletes unreferenced tests', async () => {
    const referencedTest = {
      _id: '507f1f77bcf86cd799439051',
      testCode: 'T-CBC',
      testName: 'Complete Blood Count (CBC) with ESR',
      isActive: true,
      save: vi.fn(async function () {
        return this;
      }),
    };
    DiagnosticTest.findOne.mockResolvedValueOnce(referencedTest);
    LabOrder.countDocuments.mockResolvedValueOnce(4);

    const req1 = new Request('http://localhost:3000/api/lab/tests/T-CBC', { method: 'DELETE' });
    const res1 = await deleteLabTest(req1, { params: Promise.resolve({ id: 'T-CBC' }) });
    const data1 = await res1.json();

    expect(res1.status).toBe(200);
    expect(data1.success).toBe(true);
    expect(data1.softDisabled).toBe(true);
    expect(referencedTest.isActive).toBe(false);
    expect(referencedTest.save).toHaveBeenCalledTimes(1);
    expect(DiagnosticTest.findOneAndDelete).not.toHaveBeenCalled();

    const unreferencedTest = {
      _id: '507f1f77bcf86cd799439052',
      testCode: 'T-TEMP',
      testName: 'Temporary Unused Assay',
      isActive: true,
    };
    DiagnosticTest.findOne.mockResolvedValueOnce(unreferencedTest);
    LabOrder.countDocuments.mockResolvedValueOnce(0);
    DiagnosticTest.findOneAndDelete.mockResolvedValueOnce(unreferencedTest);

    const req2 = new Request('http://localhost:3000/api/lab/tests/T-TEMP', { method: 'DELETE' });
    const res2 = await deleteLabTest(req2, { params: Promise.resolve({ id: 'T-TEMP' }) });
    const data2 = await res2.json();

    expect(res2.status).toBe(200);
    expect(data2.success).toBe(true);
    expect(data2.softDisabled).toBe(false);
    expect(DiagnosticTest.findOneAndDelete).toHaveBeenCalledWith({ _id: unreferencedTest._id });
  });

  it('LAB-20: handleApiError maps ValidationError/CastError/SyntaxError to 400, duplicate 11000 to 409, and unknown errors to 500', async () => {
    const valErr = new Error('Path `category` is invalid');
    valErr.name = 'ValidationError';
    const valRes = handleApiError(valErr, 'Fallback');
    expect(valRes.status).toBe(400);

    const syntaxErr = new SyntaxError('Unexpected end of JSON input');
    const syntaxRes = handleApiError(syntaxErr, 'Fallback');
    expect(syntaxRes.status).toBe(400);

    const dupErr = new Error('E11000 duplicate key');
    dupErr.code = 11000;
    const dupRes = handleApiError(dupErr, 'Fallback');
    expect(dupRes.status).toBe(409);

    const unknownErr = new Error('Socket hang up');
    const unknownRes = handleApiError(unknownErr, 'Fallback');
    expect(unknownRes.status).toBe(500);
  });

  it('LAB-20: POST /api/lab/tests returns HTTP 400 on Mongoose ValidationError', async () => {
    DiagnosticTest.findOne.mockResolvedValueOnce(null);
    const valErr = new Error('`InvalidCategory` is not a valid enum value for path `category`.');
    valErr.name = 'ValidationError';
    DiagnosticTest.create.mockRejectedValueOnce(valErr);

    const req = new Request('http://localhost:3000/api/lab/tests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testCode: 'T-BAD',
        testName: 'Invalid Category Assay',
        category: 'InvalidCategory',
        price: 500,
      }),
    });

    const res = await postLabTest(req);
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.success).toBe(false);
    expect(data.error).toContain('InvalidCategory');
  });

  it('LAB-20: LabInvoice.generateNextInvoiceId delegates atomically to Counter.getNextSequence', async () => {
    const nextId = await LabInvoice.generateNextInvoiceId();
    expect(nextId).toBe('LAB-INV-777');
    expect(Counter.getNextSequence).toHaveBeenCalledWith('labInvoiceId', {
      prefix: 'LAB-INV-',
      padLength: 3,
      seedFloor: 701,
    });
  });
});
