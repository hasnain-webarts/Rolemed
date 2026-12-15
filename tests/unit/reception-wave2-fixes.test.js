import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/db/connectDB', () => ({
  default: vi.fn(async () => {}),
}));

vi.mock('@/lib/authGuard', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateRoute: vi.fn(async () => ({
      user: { id: '507f1f77bcf86cd799439031', name: 'Fatima Zahra', role: 'receptionist' },
    })),
  };
});

vi.mock('@/models/Patient', () => ({
  default: {
    findOneAndUpdate: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/Admission', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
    create: vi.fn(),
    generateNextAdmissionId: vi.fn(async () => 'ADM-301'),
  },
}));

vi.mock('@/models/Equipment', () => ({
  default: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(async () => ({})),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'hinv-w2' })),
    generateNextInvoiceId: vi.fn(async () => 'INV-9100'),
  },
}));

vi.mock('@/models/HospitalSetting', () => ({
  default: {
    getSettings: vi.fn(async () => ({
      billingMode: 'Centralized',
      departmentBillingConfig: {
        reception: { enabled: true, mode: 'merged', isFinal: true },
        pharmacy: { enabled: true, mode: 'merged', isFinal: false },
        laboratory: { enabled: true, mode: 'merged', isFinal: false },
      },
      pricingRules: {
        dailyBedRateGeneralWard: 1500,
        dailyBedRateICU: 8000,
        dailyBedRateEmergency: 2000,
        standardConsultationFee: 1000,
      },
    })),
  },
}));

vi.mock('@/models/DiagnosticTest', () => ({
  default: {
    find: vi.fn(() => ({
      select: vi.fn(() => ({ lean: vi.fn(async () => []) })),
    })),
  },
}));

vi.mock('@/models/Prescription', () => ({
  default: {
    updateMany: vi.fn(async () => ({})),
  },
}));

vi.mock('@/models/LabOrder', () => ({
  default: {
    updateMany: vi.fn(async () => ({})),
  },
}));

vi.mock('@/models/Appointment', () => ({
  default: {
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/User', () => ({
  default: {
    findById: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/AuditLog', () => ({
  default: {
    create: vi.fn(async () => ({})),
  },
}));

vi.mock('@/lib/notificationService', () => ({
  dispatchNotification: vi.fn(async () => ({})),
}));

import Patient from '@/models/Patient';
import Admission from '@/models/Admission';
import Equipment from '@/models/Equipment';
import HospitalInvoice from '@/models/HospitalInvoice';
import Prescription from '@/models/Prescription';
import LabOrder from '@/models/LabOrder';
import Appointment from '@/models/Appointment';
import User from '@/models/User';

import { PATCH as patchPatient } from '@/app/api/patients/[id]/route';
import { POST as postAdmission } from '@/app/api/admissions/route';
import { PATCH as patchAdmission } from '@/app/api/admissions/[id]/route';
import { POST as postHospitalInvoice } from '@/app/api/billing/invoices/route';
import { PATCH as patchHospitalInvoice } from '@/app/api/billing/invoices/[id]/route';
import { PATCH as patchAppointment, DELETE as deleteAppointment } from '@/app/api/appointments/[id]/route';
import { POST as postDutyRoster } from '@/app/api/admin/duty-rosters/route';

const leanWrap = (val) => ({ lean: vi.fn(async () => val) });

describe('Receptionist Wave 2 High-Severity Guards & Billing Fixes (REC-09 through REC-17)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('REC-09: PATCH /api/patients/[id] strips mass-assigned clinical/immutable fields', async () => {
    Patient.findOneAndUpdate.mockResolvedValueOnce({ patientId: 'PAT-001', name: 'Ahmed Ali' });

    const req = new Request('http://localhost:3000/api/patients/PAT-001', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ahmed Ali',
        patientId: 'PAT-HACK',
        status: 'Inpatient',
        assignedBed: 'ICU-99',
        registeredBy: 'someone-else',
      }),
    });

    const res = await patchPatient(req, { params: Promise.resolve({ id: 'PAT-001' }) });
    expect(res.status).toBe(200);
    const setObj = Patient.findOneAndUpdate.mock.calls[0][1].$set;
    expect(setObj.name).toBe('Ahmed Ali');
    expect(setObj.patientId).toBeUndefined();
    expect(setObj.status).toBeUndefined();
    expect(setObj.assignedBed).toBeUndefined();
    expect(setObj.registeredBy).toBeUndefined();
  });

  it('REC-10 & REC-11: POST /api/admissions blocks duplicate active admission (409) and scopes Equipment check by department', async () => {
    Admission.findOne.mockResolvedValueOnce({
      admissionId: 'ADM-101',
      patientId: 'PAT-001',
      patientName: 'Ahmed Ali',
      ward: 'ICU',
      bedNumber: 'B-01',
      status: 'Admitted',
    });

    const dupRes = await postAdmission(
      new Request('http://localhost:3000/api/admissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'PAT-001',
          ward: 'General Ward A',
          bedNumber: 'B-02',
          doctorName: 'Dr. Ayesha Siddiqui',
        }),
      })
    );
    expect(dupRes.status).toBe(409);

    Admission.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    Equipment.findOne.mockResolvedValueOnce({
      category: 'Hospital Bed',
      department: 'General Ward A',
      bedNumber: 'B-02',
      status: 'Under Maintenance',
      condition: 'Repair',
    });

    const maintRes = await postAdmission(
      new Request('http://localhost:3000/api/admissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'PAT-002',
          ward: 'General Ward A',
          bedNumber: 'B-02',
          doctorName: 'Dr. Ayesha Siddiqui',
        }),
      })
    );
    expect(maintRes.status).toBe(409);
    expect(Equipment.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'Hospital Bed',
        department: 'General Ward A',
        bedNumber: 'B-02',
      })
    );
  });

  it('REC-12: PATCH /api/admissions/[id] rejects re-discharge (409) and ignores status overwrite outside discharge', async () => {
    const dischargedAdm = {
      admissionId: 'ADM-201',
      patientId: 'PAT-001',
      status: 'Discharged',
      ward: 'ICU',
      bedNumber: 'B-01',
      save: vi.fn(async function () {
        return this;
      }),
    };
    Admission.findOne.mockResolvedValueOnce(dischargedAdm);

    const res1 = await patchAdmission(
      new Request('http://localhost:3000/api/admissions/ADM-201', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Discharged' }),
      }),
      { params: Promise.resolve({ id: 'ADM-201' }) }
    );
    expect(res1.status).toBe(409);

    Admission.findOne.mockResolvedValueOnce(dischargedAdm);
    const res2 = await patchAdmission(
      new Request('http://localhost:3000/api/admissions/ADM-201', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Admitted', notes: 'Audit note' }),
      }),
      { params: Promise.resolve({ id: 'ADM-201' }) }
    );
    expect(res2.status).toBe(200);
    expect(dischargedAdm.status).toBe('Discharged');
    expect(dischargedAdm.notes).toBe('Audit note');
  });

  it('REC-13 & REC-14: HospitalInvoice caps discount at subtotal and settles linked Prescription & LabOrder on Paid transition', async () => {
    const reqCreate = new Request('http://localhost:3000/api/billing/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientId: 'PAT-001',
        patientName: 'Muhammad Ali',
        discount: 99999,
        paymentStatus: 'Unpaid',
        items: [{ department: 'Reception', itemType: 'Service', itemName: 'OPD Visit', quantity: 1, unitPrice: 500 }],
      }),
    });
    const resCreate = await postHospitalInvoice(reqCreate);
    expect(resCreate.status).toBe(201);
    const createdData = await resCreate.json();
    expect(createdData.invoice.discount).toBe(500);
    expect(createdData.invoice.totalAmount).toBe(0);

    const unpaidInv = {
      _id: 'hinv-2',
      invoiceId: 'INV-9101',
      totalAmount: 1800,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      paymentMethod: 'Cash',
      items: [
        { department: 'Pharmacy', itemType: 'Medication', referenceId: 'RX-300' },
        { department: 'Laboratory', itemType: 'Diagnostic Test', referenceId: 'REQ-300' },
      ],
      save: vi.fn(async function () {
        return this;
      }),
    };
    HospitalInvoice.findOne.mockResolvedValueOnce(unpaidInv);

    const resPatch = await patchHospitalInvoice(
      new Request('http://localhost:3000/api/billing/invoices/INV-9101', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentStatus: 'Paid' }),
      }),
      { params: Promise.resolve({ id: 'INV-9101' }) }
    );
    expect(resPatch.status).toBe(200);
    expect(unpaidInv.paidAmount).toBe(1800);
    expect(Prescription.updateMany).toHaveBeenCalledTimes(1);
    expect(LabOrder.updateMany).toHaveBeenCalledTimes(1);
  });

  it('REC-15 & REC-17: Appointments block Completed/Cancelled modifications (409) and DutyRoster returns 404 on unknown staff', async () => {
    Appointment.findOne.mockResolvedValueOnce({
      appointmentId: 'APT-101',
      status: 'Completed',
    });
    const patchRes = await patchAppointment(
      new Request('http://localhost:3000/api/appointments/APT-101', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Scheduled' }),
      }),
      { params: Promise.resolve({ id: 'APT-101' }) }
    );
    expect(patchRes.status).toBe(409);

    Appointment.findOne.mockResolvedValueOnce({
      appointmentId: 'APT-101',
      status: 'Completed',
    });
    const delRes = await deleteAppointment(
      new Request('http://localhost:3000/api/appointments/APT-101', { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'APT-101' }) }
    );
    expect(delRes.status).toBe(409);

    User.findOne.mockReturnValueOnce(leanWrap(null));
    const rosterRes = await postDutyRoster(
      new Request('http://localhost:3000/api/admin/duty-rosters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staffName: 'Ghost Doctor',
          shift: 'Morning (08:00 - 16:00)',
          date: '2026-12-15',
        }),
      })
    );
    expect(rosterRes.status).toBe(404);
  });
});
