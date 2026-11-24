import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute } from '@/lib/authGuard';
import DiagnosticTest, { DEFAULT_DIAGNOSTIC_CATALOG } from '@/models/DiagnosticTest';
import escapeRegex from '@/lib/escapeRegex';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

/**
 * GET /api/lab/tests
 * Lists all diagnostic tests with search, category filtering, and automatic default seeding.
 * Accessible to Admin, Lab Technicians, Doctors, and Receptionists.
 */
export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'lab-technician', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();

    // Auto-seed default hospital catalog if collection is empty
    const count = await DiagnosticTest.countDocuments();
    if (count === 0) {
      try {
        await DiagnosticTest.insertMany(DEFAULT_DIAGNOSTIC_CATALOG, { ordered: false });
      } catch (seedErr) {
        console.warn('[DiagnosticTest Seed Warn]:', seedErr.message);
      }
    }

    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search')?.trim();
    const category = searchParams.get('category')?.trim();
    const activeOnly = searchParams.get('activeOnly') === 'true';

    const query = {};

    if (activeOnly) {
      query.isActive = true;
    }

    if (category && category !== 'all' && category !== 'All') {
      query.category = category;
    }

    if (search) {
      const safeRegex = new RegExp(escapeRegex(search), 'i');
      query.$or = [
        { testCode: safeRegex },
        { testName: safeRegex },
        { category: safeRegex },
        { specimenType: safeRegex },
        { description: safeRegex },
      ];
    }

    const tests = await DiagnosticTest.find(query)
      .sort({ category: 1, testName: 1 })
      .lean();

    // Category breakdown counts
    const allTests = await DiagnosticTest.find({}).select('category isActive price').lean();
    const categoriesMap = {};
    for (const t of allTests) {
      categoriesMap[t.category] = (categoriesMap[t.category] || 0) + 1;
    }

    return NextResponse.json(
      {
        success: true,
        count: tests.length,
        totalCatalogCount: allTests.length,
        categories: categoriesMap,
        tests,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Tests GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to retrieve diagnostic tests' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

/**
 * POST /api/lab/tests
 * Creates a new diagnostic test with customizable clinical parameters, units, and rates in PKR.
 * Restricted to Admin and Lab Technicians only.
 */
export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const body = await req.json();

    const {
      testCode,
      testName,
      category = 'General Diagnostic',
      price = 0,
      specimenType = 'Whole Blood (EDTA)',
      turnaroundHours = 4,
      description = '',
      metrics = [],
      isActive = true,
    } = body;

    if (!testCode || !testName) {
      return NextResponse.json(
        { success: false, error: 'Test Code and Test Name are mandatory' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const cleanCode = testCode.trim().toUpperCase();

    // Verify uniqueness of test code
    const existing = await DiagnosticTest.findOne({ testCode: cleanCode });
    if (existing) {
      return NextResponse.json(
        { success: false, error: `Test code '${cleanCode}' already exists in diagnostic catalog` },
        { status: 409, headers: NO_CACHE_HEADERS }
      );
    }

    // Clean metrics
    const validatedMetrics = (Array.isArray(metrics) ? metrics : []).map((m) => ({
      name: String(m.name || '').trim(),
      key: String(m.key || m.name || '').toLowerCase().replace(/[^a-z0-9]/g, ''),
      unit: String(m.unit || '').trim(),
      referenceRange: String(m.referenceRange || '').trim(),
      fieldType: ['number', 'text', 'select'].includes(m.fieldType) ? m.fieldType : 'number',
      options: Array.isArray(m.options) ? m.options.map(String) : [],
      isRequired: Boolean(m.isRequired),
    })).filter((m) => Boolean(m.name && m.key));

    const newTest = await DiagnosticTest.create({
      testCode: cleanCode,
      testName: testName.trim(),
      category,
      price: Math.max(0, Number(price) || 0),
      specimenType: specimenType.trim(),
      turnaroundHours: Math.max(1, Number(turnaroundHours) || 4),
      description: description.trim(),
      metrics: validatedMetrics,
      isActive: Boolean(isActive),
    });

    return NextResponse.json(
      {
        success: true,
        message: `Diagnostic test '${newTest.testName}' (${newTest.testCode}) registered successfully`,
        test: newTest,
      },
      { status: 201, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Tests POST Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to register diagnostic test' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
