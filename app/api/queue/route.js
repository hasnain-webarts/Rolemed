import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import Appointment from '@/models/Appointment';
import User from '@/models/User';
import escapeRegex from '@/lib/escapeRegex';
import { allocateDoctorQueueNumber } from '@/lib/queueUtils';

export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { searchParams } = new URL(req.url);
    const doctorParam = searchParams.get('doctor') || '';
    const todayStr = new Date().toISOString().split('T')[0];

    const aptQuery = {
      date: todayStr,
      status: { $in: ['Scheduled', 'Checked In', 'In Progress', 'Completed'] },
    };

    if (doctorParam && doctorParam.trim() && doctorParam !== 'All') {
      aptQuery.doctorName = new RegExp(escapeRegex(doctorParam.trim()), 'i');
    }

    // Load active doctors from DB and today's appointments in parallel
    const [appointments, dbDoctors] = await Promise.all([
      Appointment.find(aptQuery).sort({ queueNumber: 1, time: 1 }).lean(),
      User.find({ role: 'doctor', isActive: { $ne: false } })
        .select('name specialization department office deskStation isOnCall leaves')
        .lean(),
    ]);

    const doctorsMap = {};
    for (const doc of dbDoctors) {
      if (!doc?.name) continue;
      const onLeaveToday = Array.isArray(doc.leaves)
        ? doc.leaves.some(
            (l) => l.status === 'Approved' && l.startDate <= todayStr && l.endDate >= todayStr
          )
        : false;
      doctorsMap[doc.name] = {
        name: doc.name,
        specialty: doc.specialization || doc.department || 'General Medicine',
        room: doc.office || doc.deskStation || 'Room 301',
        status: onLeaveToday ? 'Offline' : doc.isOnCall ? 'On Call' : 'Available',
        patientsInQueue: 0,
      };
    }

    // Map appointments to queue display items
    const queue = appointments.map((apt) => {
      let queueStatus = 'Waiting';
      if (apt.status === 'In Progress') queueStatus = 'With Doctor';
      else if (apt.status === 'Checked In') queueStatus = 'Calling';
      else if (apt.status === 'Completed') queueStatus = 'Completed';

      if (apt.doctorName && !doctorsMap[apt.doctorName]) {
        doctorsMap[apt.doctorName] = {
          name: apt.doctorName,
          specialty: 'Consultant',
          room: 'Room 301',
          status: 'Available',
          patientsInQueue: 0,
        };
      }

      const docInfo = doctorsMap[apt.doctorName] || { room: 'Room 301', specialty: 'General' };

      return {
        id: `Q-${String(apt.queueNumber || 1).padStart(2, '0')}`,
        appointmentId: apt.appointmentId,
        patientId: apt.patientId,
        patientName: apt.patientName,
        doctor: apt.doctorName,
        room: docInfo.room,
        time: apt.time,
        status: queueStatus,
      };
    });

    queue.forEach((q) => {
      if (doctorsMap[q.doctor] && q.status !== 'Completed') {
        doctorsMap[q.doctor].patientsInQueue += 1;
        if (q.status === 'With Doctor') {
          doctorsMap[q.doctor].status = 'In Consultation';
        }
      }
    });

    return NextResponse.json({
      success: true,
      count: queue.length,
      queue,
      doctors: Object.values(doctorsMap),
    });
  } catch (error) {
    return handleApiError(error, 'Failed to fetch queue status');
  }
}

export async function PATCH(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const body = await req.json();
    const { appointmentId, status, newDoctor } = body;

    if (!appointmentId) {
      return NextResponse.json(
        { success: false, error: 'Appointment ID is required' },
        { status: 400 }
      );
    }

    const existing = await Appointment.findOne({
      $or: [
        { appointmentId: String(appointmentId).toUpperCase() },
        { _id: String(appointmentId).match(/^[0-9a-fA-F]{24}$/) ? appointmentId : null },
      ],
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Queue appointment not found' },
        { status: 404 }
      );
    }

    const updateFields = {};

    // Only update status when explicitly supplied so doctor reassignment never resets status
    if (status !== undefined && status !== null && String(status).trim() !== '') {
      let aptStatus = String(status).trim();
      if (aptStatus === 'With Doctor') aptStatus = 'In Progress';
      else if (aptStatus === 'Calling') aptStatus = 'Checked In';
      else if (aptStatus === 'Waiting') aptStatus = 'Scheduled';
      else if (aptStatus === 'Completed') aptStatus = 'Completed';
      updateFields.status = aptStatus;
    }

    if (newDoctor && String(newDoctor).trim() && String(newDoctor).trim() !== existing.doctorName) {
      const targetDoctorName = String(newDoctor).trim();
      const targetDoc = await User.findOne({ name: targetDoctorName, role: 'doctor' }).lean();
      updateFields.doctorName = targetDoctorName;
      if (targetDoc?._id) {
        updateFields.doctor = targetDoc._id;
      }
      const nextQueueNum = await allocateDoctorQueueNumber(existing.date, targetDoctorName);
      updateFields.queueNumber = nextQueueNum;
      if (/^Token #\d+$/i.test(String(existing.time || '').trim())) {
        updateFields.time = `Token #${String(nextQueueNum).padStart(2, '0')}`;
      }
    }

    const appointment = await Appointment.findByIdAndUpdate(
      existing._id,
      { $set: updateFields },
      { new: true }
    );

    return NextResponse.json({
      success: true,
      message: `Queue updated for ${appointment.patientName}`,
      appointment,
    });
  } catch (error) {
    return handleApiError(error, 'Failed to update queue item');
  }
}
