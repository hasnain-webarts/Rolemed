import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import DutyRoster from '@/models/DutyRoster';
import User from '@/models/User';
import AuditLog from '@/models/AuditLog';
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
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist', 'pharmacist', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { searchParams } = new URL(req.url);
    const department = searchParams.get('department') || '';
    const shift = searchParams.get('shift') || '';
    const date = searchParams.get('date') || '';
    const search = searchParams.get('search') || '';
    const rawLimit = Number.parseInt(searchParams.get('limit') || '100', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 100;

    const query = {};

    if (department && department.toLowerCase() !== 'all') {
      query.department = new RegExp(escapeRegex(department), 'i');
    }

    if (shift && shift.toLowerCase() !== 'all') {
      query.shift = new RegExp(escapeRegex(shift), 'i');
    }

    if (date) {
      query.date = date;
    }

    if (search && search.trim()) {
      const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [
        { staffName: searchRegex },
        { department: searchRegex },
        { role: searchRegex },
        { notes: searchRegex },
      ];
    }

    const [rosters, shiftStats, onDutyCount] = await Promise.all([
      DutyRoster.find(query).sort({ date: -1, createdAt: -1 }).limit(limit).lean(),
      DutyRoster.aggregate([
        {
          $group: {
            _id: '$shift',
            count: { $sum: 1 },
          },
        },
      ]),
      DutyRoster.countDocuments({ status: 'On Duty' }),
    ]);

    let morning = 0;
    let evening = 0;
    let night = 0;
    let total = 0;
    for (const s of shiftStats) {
      total += s.count;
      if (s._id?.includes('Morning')) morning += s.count;
      else if (s._id?.includes('Evening')) evening += s.count;
      else if (s._id?.includes('Night')) night += s.count;
    }

    const stats = {
      total,
      morning,
      evening,
      night,
      onDuty: onDutyCount,
    };

    return NextResponse.json(
      {
        success: true,
        count: rosters.length,
        stats,
        rosters,
        dutyRosters: rosters,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Error fetching duty rosters');
  }
}

export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const body = await req.json();

    const {
      staffId,
      staffName,
      role = 'Staff Practitioner',
      department = 'General Operations',
      shift = 'Morning (08:00 - 16:00)',
      date = new Date().toISOString().split('T')[0],
      status = 'Scheduled',
      notes = '',
    } = body;

    let finalStaffName = staffName;
    let finalStaffId = staffId;
    let finalRole = role;

    if (staffId && staffId.match(/^[0-9a-fA-F]{24}$/)) {
      const u = await User.findById(staffId).select('name role department').lean();
      if (!u) {
        return NextResponse.json(
          { success: false, error: 'Selected staff member not found' },
          { status: 404, headers: NO_CACHE_HEADERS }
        );
      }
      finalStaffName = u.name;
      finalRole = u.role ? u.role.charAt(0).toUpperCase() + u.role.slice(1) : role;
    } else if (staffName && staffName.trim()) {
      const u = await User.findOne({ name: new RegExp(escapeRegex(staffName.trim()), 'i') }).lean();
      if (!u) {
        return NextResponse.json(
          { success: false, error: `Staff member '${staffName}' not found` },
          { status: 404, headers: NO_CACHE_HEADERS }
        );
      }
      finalStaffId = u._id;
      finalStaffName = u.name;
      finalRole = u.role ? u.role.charAt(0).toUpperCase() + u.role.slice(1) : role;
    }

    if (!finalStaffId || !finalStaffName) {
      return NextResponse.json(
        { success: false, error: 'Staff member selection is required' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const newRoster = await DutyRoster.create({
      staff: finalStaffId,
      staffName: finalStaffName,
      role: finalRole,
      department,
      shift,
      date,
      status,
      notes,
    });

    try {
      await AuditLog.create({
        action: 'CREATE',
        module: 'Schedules',
        description: `Scheduled shift for ${finalStaffName} (${shift}) in ${department} on ${date}`,
        user: auth.user?.name || 'Admin Administrator',
        userRole: auth.user?.role || 'admin',
        alert: false,
      });
    } catch (auditErr) {
      console.warn('Failed to log audit event:', auditErr.message);
    }

    return NextResponse.json(
      {
        success: true,
        message: `Shift roster assigned for ${finalStaffName}`,
        roster: newRoster,
      },
      { status: 201, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Error creating duty roster');
  }
}
