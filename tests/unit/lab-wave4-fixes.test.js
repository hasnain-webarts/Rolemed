import { describe, it, expect, vi, beforeEach } from 'vitest';

const orderLimitSpy = vi.fn();
const invoiceLimitSpy = vi.fn();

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
    find: vi.fn(),
    aggregate: vi.fn(),
  },
}));

vi.mock('@/models/Patient', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/LabInvoice', () => ({
  default: {
    find: vi.fn(),
    aggregate: vi.fn(),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/Counter', () => ({
  default: {
    getNextSequence: vi.fn(async () => 'LAB-INV-799'),
  },
}));

import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import { GET as getLabOrders } from '@/app/api/lab-orders/route';
import { GET as getLabInvoices } from '@/app/api/lab/invoices/route';

function makeOrderFindChain(rows = []) {
  const lean = vi.fn(async () => rows);
  const limit = vi.fn((n) => {
    orderLimitSpy(n);
    return { lean };
  });
  const sort = vi.fn(() => ({ limit }));
  return { sort, limit, lean };
}

function makeInvoiceFindChain(rows = []) {
  const lean = vi.fn(async () => rows);
  const limit = vi.fn((n) => {
    invoiceLimitSpy(n);
    return { lean };
  });
  const sort = vi.fn(() => ({ limit }));
  return { sort, limit, lean };
}

describe('Wave 4 API Limit Clamping, Aggregation & Query Filters (LAB-18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clamps GET /api/lab-orders limit bounds (NaN -> 100, -5 -> 1, 9999 -> 200) and aggregates stats in MongoDB', async () => {
    LabOrder.aggregate.mockResolvedValue([
      {
        _id: null,
        totalOrders: 42,
        pending: 12,
        inProgress: 8,
        completed: 19,
        rejected: 3,
        critical: 5,
      },
    ]);

    LabOrder.find.mockImplementation(() => makeOrderFindChain([{ orderId: 'REQ-501', status: 'Pending' }]));

    const resHigh = await getLabOrders(new Request('http://localhost:3000/api/lab-orders?limit=9999'));
    const dataHigh = await resHigh.json();
    expect(resHigh.status).toBe(200);
    expect(orderLimitSpy).toHaveBeenLastCalledWith(200);
    expect(LabOrder.find).toHaveBeenCalledTimes(1);
    expect(LabOrder.aggregate).toHaveBeenCalledTimes(1);
    expect(dataHigh.totalOrders).toBe(42);
    expect(dataHigh.stats).toEqual({
      pending: 12,
      inProgress: 8,
      completed: 19,
      critical: 5,
      rejected: 3,
    });

    await getLabOrders(new Request('http://localhost:3000/api/lab-orders?limit=-5'));
    expect(orderLimitSpy).toHaveBeenLastCalledWith(1);

    await getLabOrders(new Request('http://localhost:3000/api/lab-orders?limit=abc'));
    expect(orderLimitSpy).toHaveBeenLastCalledWith(100);
  });

  it('supports server-side status=rejected and critical=true filters in GET /api/lab-orders', async () => {
    LabOrder.aggregate.mockResolvedValue([]);
    LabOrder.find.mockImplementation(() => makeOrderFindChain([]));

    await getLabOrders(new Request('http://localhost:3000/api/lab-orders?status=rejected'));
    expect(LabOrder.find).toHaveBeenLastCalledWith({
      status: { $in: ['Specimen Rejected', 'Recollection Requested'] },
    });

    await getLabOrders(new Request('http://localhost:3000/api/lab-orders?critical=true&search=Ali'));
    const lastQuery = LabOrder.find.mock.calls.at(-1)[0];
    expect(Array.isArray(lastQuery.$and)).toBe(true);
    expect(lastQuery.$and).toHaveLength(2);
    expect(lastQuery.$and[0]).toEqual({
      $or: [{ criticalAlert: true }, { priority: 'Emergency' }],
    });
    expect(Array.isArray(lastQuery.$and[1].$or)).toBe(true);
  });

  it('clamps GET /api/lab/invoices limit bounds (0 -> 1, invalid -> 200, 9999 -> 200)', async () => {
    LabInvoice.find.mockImplementation(() => makeInvoiceFindChain([]));
    LabInvoice.aggregate.mockResolvedValue([]);

    const resMax = await getLabInvoices(new Request('http://localhost:3000/api/lab/invoices?limit=9999'));
    expect(resMax.status).toBe(200);
    expect(invoiceLimitSpy).toHaveBeenLastCalledWith(200);

    await getLabInvoices(new Request('http://localhost:3000/api/lab/invoices?limit=0'));
    expect(invoiceLimitSpy).toHaveBeenLastCalledWith(1);

    await getLabInvoices(new Request('http://localhost:3000/api/lab/invoices?limit=invalid'));
    expect(invoiceLimitSpy).toHaveBeenLastCalledWith(200);
  });
});
