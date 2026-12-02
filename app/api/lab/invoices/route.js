import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import DiagnosticTest from '@/models/DiagnosticTest';
import Counter from '@/models/Counter';
import escapeRegex from '@/lib/escapeRegex';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

async function getNextLabInvoiceId() {
  return await Counter.getNextSequence('labInvoiceId', {
    prefix: 'LAB-INV-',
    padLength: 3,
    seedFloor: 701,
  });
}

export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search') || '';
    const status = searchParams.get('status') || '';
    const limit = parseInt(searchParams.get('limit') || '200', 10);

    const query = {};

    if (status && status !== 'all') {
      if (status.toLowerCase() === 'paid') query.paymentStatus = 'Paid';
      else if (status.toLowerCase() === 'unpaid') query.paymentStatus = 'Unpaid';
      else if (status.toLowerCase() === 'waived') query.paymentStatus = 'Waived';
      else query.paymentStatus = status;
    }

    if (search && search.trim()) {
      const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [
        { invoiceId: searchRegex },
        { patientName: searchRegex },
        { patientId: searchRegex },
        { orderId: searchRegex },
        { paymentMethod: searchRegex },
        { 'tests.testName': searchRegex },
      ];
    }

    const [invoices, statsRows] = await Promise.all([
      LabInvoice.find(query).sort({ createdAt: -1 }).limit(limit).lean(),
      LabInvoice.aggregate([
        {
          $group: {
            _id: '$paymentStatus',
            count: { $sum: 1 },
            revenue: { $sum: { $ifNull: ['$totalAmount', 0] } },
          },
        },
      ]),
    ]);

    let totalInvoices = 0;
    let totalRevenue = 0;
    let paidCount = 0;
    let unpaidCount = 0;
    let waivedCount = 0;

    for (const row of statsRows) {
      totalInvoices += row.count || 0;
      if (row._id === 'Paid') {
        paidCount = row.count || 0;
        totalRevenue += row.revenue || 0;
      } else if (row._id === 'Unpaid') {
        unpaidCount = row.count || 0;
      } else if (row._id === 'Waived') {
        waivedCount = row.count || 0;
      }
    }

    return NextResponse.json(
      {
        success: true,
        count: invoices.length,
        currency: 'PKR',
        invoices,
        summary: {
          totalInvoices,
          totalRevenue: Math.round(totalRevenue * 100) / 100,
          paidCount,
          unpaidCount,
          waivedCount,
          currency: 'PKR',
        },
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Invoices GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to retrieve lab invoices' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;
    const { user } = auth;

    await connectDB();
    const body = await req.json();
    const {
      patient,
      patientId = 'WALK-IN',
      patientName,
      orderId = '',
      tests,
      discount = 0,
      paymentStatus = 'Paid',
      paymentMethod = 'Cash',
      billedBy,
      notes = '',
    } = body;

    if (!patientName || !tests || !Array.isArray(tests) || tests.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Patient name and at least one diagnostic test are required' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    // Process and validate tests against authoritative DiagnosticTest catalog
    const catalogTests = await DiagnosticTest.find({}).select('testCode testName category price').lean();
    let calculatedSubtotal = 0;
    const processedTests = [];

    for (const item of tests) {
      const testName = (item.testName || item.name || '').trim();
      const testCode = (item.testCode || item.code || '').trim().toUpperCase();
      if (!testName) continue;

      const matched =
        (testCode && catalogTests.find((t) => (t.testCode || '').toUpperCase() === testCode)) ||
        catalogTests.find((t) => (t.testName || '').trim().toLowerCase() === testName.toLowerCase());

      const price = matched ? Math.max(0, Number(matched.price) || 0) : Math.max(0, parseFloat(item.price) || 0);
      calculatedSubtotal += price;

      processedTests.push({
        testCode: matched?.testCode || testCode,
        testName: matched?.testName || testName,
        category: (matched?.category || item.category || 'General Diagnostic').trim(),
        price,
      });
    }

    if (processedTests.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Please select valid diagnostic tests with pricing' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const numericDiscount = Math.max(0, parseFloat(discount) || 0);
    const finalTotal = Math.max(0, Math.round((calculatedSubtotal - numericDiscount) * 100) / 100);
    const numericAdvance = Math.max(0, parseFloat(body.advancePaid || 0));
    const cappedAdvance = Math.min(finalTotal, numericAdvance);
    const isWaived = paymentStatus === 'Waived';
    const balanceRemaining = isWaived ? 0 : Math.max(0, Math.round((finalTotal - cappedAdvance) * 100) / 100);

    let derivedStatus = paymentStatus;
    if (isWaived) {
      derivedStatus = 'Waived';
    } else if (balanceRemaining <= 0) {
      derivedStatus = 'Paid';
    } else if (cappedAdvance > 0) {
      derivedStatus = 'Partially Paid';
    } else {
      derivedStatus = 'Unpaid';
    }

    const invoiceId = (body.invoiceId && String(body.invoiceId).trim())
      ? String(body.invoiceId).trim().toUpperCase()
      : await getNextLabInvoiceId();

    const newInvoice = await LabInvoice.create({
      invoiceId,
      patient: patient && patient.match(/^[0-9a-fA-F]{24}$/) ? patient : undefined,
      patientId: (patientId || 'WALK-IN').toUpperCase().trim(),
      patientName: patientName.trim(),
      orderId: (orderId || '').toUpperCase().trim(),
      tests: processedTests,
      subtotal: Math.round(calculatedSubtotal * 100) / 100,
      discount: numericDiscount,
      totalAmount: finalTotal,
      advancePaid: cappedAdvance,
      paidAmount: cappedAdvance > 0 ? cappedAdvance : (derivedStatus === 'Paid' ? finalTotal : 0),
      balanceDue: balanceRemaining,
      paymentStatus: derivedStatus,
      paymentMethod,
      billedBy: user?.name || body.billedBy || billedBy || 'Laboratory Technologist',
      notes: notes.trim(),
      date: new Date().toISOString().split('T')[0],
    });

    // Synchronize associated LabOrder billing state
    if (orderId && String(orderId).trim()) {
      await LabOrder.findOneAndUpdate(
        { orderId: orderId.toUpperCase().trim() },
        {
          billingStatus: derivedStatus === 'Paid' ? 'Paid' : (cappedAdvance > 0 ? 'Advance Paid' : 'Unbilled'),
          invoiceId,
        }
      ).catch((err) => console.warn('[LabOrder Billing Sync Warn]:', err.message));
    }

    return NextResponse.json(
      {
        success: true,
        message: `Laboratory invoice ${invoiceId} generated successfully`,
        invoice: newInvoice,
      },
      { status: 201, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Invoices POST Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to create lab invoice' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

