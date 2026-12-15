import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import LabOrder from '@/models/LabOrder';
import Patient from '@/models/Patient';
import escapeRegex from '@/lib/escapeRegex';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || '';
    const patientId = searchParams.get('patientId') || '';
    const priority = searchParams.get('priority') || '';
    const critical = searchParams.get('critical') || '';
    const search = searchParams.get('search') || '';
    const rawLimit = Number.parseInt(searchParams.get('limit') || '100', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 100;

    const query = {};

    if (status && status.toLowerCase() !== 'all') {
      const normalizedStatus = status.toLowerCase();
      if (normalizedStatus === 'pending') query.status = 'Pending';
      else if (normalizedStatus === 'in progress' || normalizedStatus === 'inprogress') query.status = 'In Progress';
      else if (normalizedStatus === 'completed') query.status = 'Completed';
      else if (normalizedStatus === 'cancelled') query.status = 'Cancelled';
      else if (normalizedStatus === 'rejected') {
        query.status = { $in: ['Specimen Rejected', 'Recollection Requested'] };
      } else {
        query.status = status;
      }
    }

    if (patientId) {
      query.patientId = patientId.toUpperCase();
    }

    if (priority && priority.toLowerCase() !== 'all') {
      query.priority = priority;
    }

    const andFilters = [];

    if (critical.toLowerCase() === 'true') {
      andFilters.push({
        $or: [{ criticalAlert: true }, { priority: 'Emergency' }],
      });
    }

    if (search && search.trim()) {
      const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
      andFilters.push({
        $or: [
          { patientName: searchRegex },
          { orderId: searchRegex },
          { testName: searchRegex },
          { findings: searchRegex },
          { patientId: searchRegex },
          { doctorName: searchRegex },
        ],
      });
    }

    if (andFilters.length === 1) {
      Object.assign(query, andFilters[0]);
    } else if (andFilters.length > 1) {
      query.$and = andFilters;
    }

    const [labOrders, aggRows] = await Promise.all([
      LabOrder.find(query).sort({ createdAt: -1 }).limit(limit).lean(),
      LabOrder.aggregate([
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pending: { $sum: { $cond: [{ $eq: ['$status', 'Pending'] }, 1, 0] } },
            inProgress: { $sum: { $cond: [{ $eq: ['$status', 'In Progress'] }, 1, 0] } },
            completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
            rejected: {
              $sum: {
                $cond: [
                  { $in: ['$status', ['Specimen Rejected', 'Recollection Requested']] },
                  1,
                  0,
                ],
              },
            },
            critical: {
              $sum: {
                $cond: [
                  { $or: [{ $eq: ['$criticalAlert', true] }, { $eq: ['$priority', 'Emergency'] }] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
    ]);

    const agg = aggRows?.[0] || {};

    return NextResponse.json(
      {
        success: true,
        count: labOrders.length,
        totalOrders: agg.totalOrders || 0,
        stats: {
          pending: agg.pending || 0,
          inProgress: agg.inProgress || 0,
          completed: agg.completed || 0,
          critical: agg.critical || 0,
          rejected: agg.rejected || 0,
        },
        labOrders,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Error fetching lab orders');
  }
}

export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const body = await req.json();

    const {
      patientId,
      testName,
      priority = 'Routine',
      consultationId,
      doctorName = 'Attending Physician',
      specimenType = 'Blood',
    } = body;

    if (!patientId || !testName) {
      return NextResponse.json(
        { success: false, error: 'Patient ID and Test Name are required' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const patient = await Patient.findOne({
      $or: [
        { patientId: patientId.toUpperCase() },
        { _id: patientId.match(/^[0-9a-fA-F]{24}$/) ? patientId : null },
      ],
    });

    if (!patient) {
      return NextResponse.json(
        { success: false, error: `Patient ${patientId} not found in registry` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    const orderId = (body.orderId && String(body.orderId).trim())
      ? String(body.orderId).trim().toUpperCase()
      : await LabOrder.generateNextOrderId();

    const newLabOrder = await LabOrder.create({
      orderId,
      patient: patient._id,
      patientId: patient.patientId,
      patientName: patient.name,
      doctorName,
      consultationId: consultationId || '',
      testName,
      priority,
      specimenType,
      status: body.status || 'Pending',
      date: new Date().toISOString().split('T')[0],
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Lab order created successfully',
        labOrder: newLabOrder,
      },
      { status: 201, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Error creating lab order');
  }
}
