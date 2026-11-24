import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute } from '@/lib/authGuard';
import DiagnosticTest from '@/models/DiagnosticTest';
import mongoose from 'mongoose';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

/**
 * GET /api/lab/tests/[id]
 * Retrieves a single diagnostic test by MongoDB _id or testCode.
 */
export async function GET(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'lab-technician', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { _id: id }
      : { testCode: id.toUpperCase().trim() };

    const test = await DiagnosticTest.findOne(query).lean();
    if (!test) {
      return NextResponse.json(
        { success: false, error: `Diagnostic test '${id}' not found` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json({ success: true, test }, { headers: NO_CACHE_HEADERS });
  } catch (error) {
    console.error('[API Lab Tests GET [id] Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to retrieve test' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

/**
 * PATCH /api/lab/tests/[id]
 * Updates test attributes, fees in PKR, metrics, or active status.
 * Restricted to Admin and Lab Technicians only.
 */
export async function PATCH(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;
    const body = await req.json();

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { _id: id }
      : { testCode: id.toUpperCase().trim() };

    const updateFields = {};

    if (body.testName !== undefined) updateFields.testName = String(body.testName).trim();
    if (body.category !== undefined) updateFields.category = body.category;
    if (body.price !== undefined) updateFields.price = Math.max(0, Number(body.price) || 0);
    if (body.specimenType !== undefined) updateFields.specimenType = String(body.specimenType).trim();
    if (body.turnaroundHours !== undefined) updateFields.turnaroundHours = Math.max(1, Number(body.turnaroundHours) || 4);
    if (body.description !== undefined) updateFields.description = String(body.description).trim();
    if (body.isActive !== undefined) updateFields.isActive = Boolean(body.isActive);

    if (Array.isArray(body.metrics)) {
      updateFields.metrics = body.metrics.map((m) => ({
        name: String(m.name || '').trim(),
        key: String(m.key || m.name || '').toLowerCase().replace(/[^a-z0-9]/g, ''),
        unit: String(m.unit || '').trim(),
        referenceRange: String(m.referenceRange || '').trim(),
        fieldType: ['number', 'text', 'select'].includes(m.fieldType) ? m.fieldType : 'number',
        options: Array.isArray(m.options) ? m.options.map(String) : [],
        isRequired: Boolean(m.isRequired),
      })).filter((m) => Boolean(m.name && m.key));
    }

    const updated = await DiagnosticTest.findOneAndUpdate(query, updateFields, {
      new: true,
      runValidators: true,
    });

    if (!updated) {
      return NextResponse.json(
        { success: false, error: `Diagnostic test '${id}' not found` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `Diagnostic test '${updated.testName}' updated successfully`,
        test: updated,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Tests PATCH [id] Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to update test' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

/**
 * DELETE /api/lab/tests/[id]
 * Deactivates or removes a diagnostic test.
 * Restricted to Admin and Lab Technicians only.
 */
export async function DELETE(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { _id: id }
      : { testCode: id.toUpperCase().trim() };

    const deleted = await DiagnosticTest.findOneAndDelete(query);
    if (!deleted) {
      return NextResponse.json(
        { success: false, error: `Diagnostic test '${id}' not found` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `Diagnostic test '${deleted.testName}' (${deleted.testCode}) removed from catalog`,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Tests DELETE [id] Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to remove test' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
