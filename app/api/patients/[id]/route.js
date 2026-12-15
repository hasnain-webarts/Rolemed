import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import { normalizePhoneForStorage } from '@/lib/phoneUtils';
import Patient from '@/models/Patient';
import Appointment from '@/models/Appointment';
import Admission from '@/models/Admission';
import Consultation from '@/models/Consultation';
import Prescription from '@/models/Prescription';
import LabOrder from '@/models/LabOrder';
import HospitalInvoice from '@/models/HospitalInvoice';

export async function GET(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist', 'pharmacist', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    // Search by either patientId (e.g. PAT-001) or Mongo ObjectId
    const patient = await Patient.findOne({
      $or: [{ patientId: id.toUpperCase() }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }],
    }).lean();

    if (!patient) {
      return NextResponse.json(
        { success: false, error: 'Patient not found in registry' },
        { status: 404 }
      );
    }

    // Attach related clinical records and invoices in parallel
    const [appointments, currentAdmission, allAdmissions, consultations, prescriptions, labOrders, invoices] = await Promise.all([
      Appointment.find({ patientId: patient.patientId }).sort({ date: -1 }).limit(50).lean(),
      Admission.findOne({ patientId: patient.patientId, status: 'Admitted' }).lean(),
      Admission.find({ patientId: patient.patientId }).sort({ admissionDate: -1 }).limit(20).lean(),
      Consultation.find({ patientId: patient.patientId }).sort({ createdAt: -1 }).limit(50).lean(),
      Prescription.find({ patientId: patient.patientId }).sort({ createdAt: -1 }).limit(50).lean(),
      LabOrder.find({ patientId: patient.patientId }).sort({ createdAt: -1 }).limit(50).lean(),
      HospitalInvoice.find({ patientId: patient.patientId }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);

    return NextResponse.json({
      success: true,
      patient: {
        ...patient,
        appointments: appointments || [],
        currentAdmission: currentAdmission || null,
        allAdmissions: allAdmissions || [],
        consultations: consultations || [],
        prescriptions: prescriptions || [],
        labOrders: labOrders || [],
        invoices: invoices || [],
      },
    });
  } catch (error) {
    console.error('[API Patient [id] GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error fetching patient details' },
      { status: 500 }
    );
  }
}

export async function PATCH(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'receptionist', 'doctor']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;
    const body = await req.json();

    if (body.phone !== undefined) {
      body.phone = normalizePhoneForStorage(body.phone);
    }

    // Normalize emergencyContact whether sent as an embedded object or legacy string + emergencyPhone
    if (typeof body.emergencyContact === 'string' || body.emergencyPhone !== undefined) {
      const contactName =
        typeof body.emergencyContact === 'string' ? body.emergencyContact.trim() : undefined;
      const contactPhone =
        body.emergencyPhone !== undefined ? normalizePhoneForStorage(body.emergencyPhone) : undefined;
      body.emergencyContact = {
        ...(contactName !== undefined ? { name: contactName } : {}),
        ...(contactPhone !== undefined ? { phone: contactPhone } : {}),
        relation: 'Family',
      };
      delete body.emergencyPhone;
    } else if (
      body.emergencyContact &&
      typeof body.emergencyContact === 'object' &&
      body.emergencyContact.phone !== undefined
    ) {
      body.emergencyContact.phone = normalizePhoneForStorage(body.emergencyContact.phone);
    }

    if (typeof body.allergies === 'string') {
      body.allergies = body.allergies
        .split(',')
        .map((a) => a.trim())
        .filter((a) => a && a.toLowerCase() !== 'none' && a.toLowerCase() !== 'n/a');
    } else if (Array.isArray(body.allergies)) {
      body.allergies = body.allergies.map((a) => String(a).trim()).filter(Boolean);
    }

    const ALLOWED_PATIENT_FIELDS = [
      'name',
      'age',
      'gender',
      'phone',
      'cnic',
      'email',
      'bloodGroup',
      'address',
      'emergencyContact',
      'allergies',
      'medicalHistory',
    ];
    const safeUpdates = {};
    for (const field of ALLOWED_PATIENT_FIELDS) {
      if (body[field] !== undefined) {
        safeUpdates[field] = body[field];
      }
    }

    const patient = await Patient.findOneAndUpdate(
      { $or: [{ patientId: id.toUpperCase() }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }] },
      { $set: safeUpdates },
      { new: true, runValidators: true }
    );

    if (!patient) {
      return NextResponse.json(
        { success: false, error: 'Patient not found to update' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Patient profile updated successfully',
      patient,
    });
  } catch (error) {
    return handleApiError(error, 'Failed to update patient profile');
  }
}

export async function DELETE(req, { params }) {
  try {
    const auth = await authenticateRoute(req, 'admin');
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const patient = await Patient.findOneAndDelete({
      $or: [{ patientId: id.toUpperCase() }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }],
    });

    if (!patient) {
      return NextResponse.json(
        { success: false, error: 'Patient not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `Patient ${patient.name} (${patient.patientId}) deleted from registry`,
    });
  } catch (error) {
    console.error('[API Patient [id] DELETE Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to delete patient' },
      { status: 500 }
    );
  }
}
