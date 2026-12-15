import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import DiagnosticTest from '@/models/DiagnosticTest';
import LabOrder from '@/models/LabOrder';
import escapeRegex from '@/lib/escapeRegex';
import { normalizeCatalogMetrics } from '@/lib/labCatalogUtils';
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
    return handleApiError(error, 'Failed to retrieve test');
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
      updateFields.metrics = normalizeCatalogMetrics(body.metrics);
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
    return handleApiError(error, 'Failed to update test');
  }
}

/**
 * DELETE /api/lab/tests/[id]
 * Soft-disables referenced diagnostic tests or removes unreferenced ones.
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

    const existing = await DiagnosticTest.findOne(query);
    if (!existing) {
      return NextResponse.json(
        { success: false, error: `Diagnostic test '${id}' not found` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    let refCount = 0;
    if (typeof LabOrder?.countDocuments === 'function' && existing.testName) {
      refCount = await LabOrder.countDocuments({
        testName: new RegExp(`^${escapeRegex(existing.testName)}$`, 'i'),
      });
    }

    if (refCount > 0) {
      existing.isActive = false;
      await existing.save();
      return NextResponse.json(
        {
          success: true,
          softDisabled: true,
          test: existing,
          message: `Diagnostic test '${existing.testName}' (${existing.testCode}) is referenced by ${refCount} lab order(s) and has been disabled instead of deleted.`,
        },
        { headers: NO_CACHE_HEADERS }
      );
    }

    await DiagnosticTest.findOneAndDelete({ _id: existing._id });

    return NextResponse.json(
      {
        success: true,
        softDisabled: false,
        message: `Diagnostic test '${existing.testName}' (${existing.testCode}) removed from catalog`,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Failed to remove test');
  }
}
