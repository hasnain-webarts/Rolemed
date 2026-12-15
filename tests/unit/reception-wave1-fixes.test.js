import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockAuthUser = {
  id: '507f1f77bcf86cd799439031',
  name: 'Fatima Zahra',
  role: 'receptionist',
};

vi.mock('@/db/connectDB', () => ({
  default: vi.fn(async () => {}),
}));

vi.mock('@/lib/authGuard', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateRoute: vi.fn(async (_req, allowedRoles) => {
      if (allowedRoles) {
        const list = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
        if (!list.includes(mockAuthUser.role)) {
          return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403 });
        }
      }
      return { user: mockAuthUser };
    }),
  };
});

vi.mock('@/models/Patient', () => ({
  default: {
    findOneAndUpdate: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/HospitalInvoice', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'hinv-1' })),
    generateNextInvoiceId: vi.fn(async () => 'INV-9099'),
  },
}));

vi.mock('@/models/AuditLog', () => ({
  default: {
    create: vi.fn(async () => ({})),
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
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(async () => ({})),
    findOne: vi.fn(),
    find: vi.fn(),
    updateMany: vi.fn(async () => ({})),
  },
}));

vi.mock('@/models/PharmacyInvoice', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabInvoice', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/LabOrder', () => ({
  default: {
    find: vi.fn(),
    findOne: vi.fn(),
    updateMany: vi.fn(async () => ({})),
  },
}));

vi.mock('@/models/Admission', () => ({
  default: {
    findOne: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('@/models/Appointment', () => ({
  default: {
    find: vi.fn(),
    findOne: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'apt-new-1' })),
    generateNextAppointmentId: vi.fn(async () => 'APT-501'),
  },
}));

vi.mock('@/models/User', () => ({
  default: {
    find: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('@/models/Counter', () => ({
  default: {
    getNextSequence: vi.fn(async () => '4'),
  },
}));

vi.mock('@/models/DutyRoster', () => ({
  default: {
    create: vi.fn(async (doc) => ({ ...doc, _id: 'roster-1' })),
    findByIdAndDelete: vi.fn(async () => ({ _id: 'roster-1', staffName: 'Dr. Raza', date: '2026-12-15' })),
  },
}));

vi.mock('@/lib/notificationService', () => ({
  dispatchNotification: vi.fn(async () => ({})),
}));

import Patient from '@/models/Patient';
import HospitalInvoice from '@/models/HospitalInvoice';
import AuditLog from '@/models/AuditLog';
import Prescription from '@/models/Prescription';
import PharmacyInvoice from '@/models/PharmacyInvoice';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import Admission from '@/models/Admission';
import Appointment from '@/models/Appointment';
import User from '@/models/User';
import Counter from '@/models/Counter';

import { PATCH as patchPatient } from '@/app/api/patients/[id]/route';
import { PATCH as patchHospitalInvoice } from '@/app/api/billing/invoices/[id]/route';
import { POST as postHospitalInvoice } from '@/app/api/billing/invoices/route';
import { GET as getPendingCharges } from '@/app/api/billing/pending-charges/route';
import { GET as getQueue, PATCH as patchQueue } from '@/app/api/queue/route';
import { POST as postAppointment } from '@/app/api/appointments/route';
import { PATCH as patchAppointment } from '@/app/api/appointments/[id]/route';
import { POST as postDutyRoster } from '@/app/api/admin/duty-rosters/route';
import { DELETE as deleteDutyRoster } from '@/app/api/admin/duty-rosters/[id]/route';

const leanWrap = (val) => ({ lean: vi.fn(async () => val) });

describe('Receptionist Wave 1 Critical Fixes (REC-01 through REC-08)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('REC-01: PATCH /api/patients/[id] normalizes string emergencyContact + emergencyPhone and splits allergies', async () => {
    Patient.findOneAndUpdate.mockResolvedValueOnce({ patientId: 'PAT-001', name: 'Ahmed Ali' });

    const req = new Request('http://localhost:3000/api/patients/PAT-001', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ahmed Ali',
        emergencyContact: 'Sara Ali',
        emergencyPhone: '03001234567',
        allergies: 'Penicillin, Dust, none',
      }),
    });

    const res = await patchPatient(req, { params: Promise.resolve({ id: 'PAT-001' }) });
    expect(res.status).toBe(200);

    const updateDoc = Patient.findOneAndUpdate.mock.calls[0][1].$set;
    expect(updateDoc.emergencyContact).toEqual({
      name: 'Sara Ali',
      phone: '03001234567',
      relation: 'Family',
    });
    expect(updateDoc.emergencyPhone).toBeUndefined();
    expect(updateDoc.allergies).toEqual(['Penicillin', 'Dust']);
  });

  it('REC-02: PATCH /api/billing/invoices/[id] writes valid AuditLog schema and never throws 500 on audit warning', async () => {
    const invoiceDoc = {
      _id: '507f1f77bcf86cd799439099',
      invoiceId: 'INV-101',
      totalAmount: 1500,
      paymentStatus: 'Unpaid',
      paymentMethod: 'Cash',
      save: vi.fn(async function () {
        return this;
      }),
    };
    HospitalInvoice.findOne.mockResolvedValueOnce(invoiceDoc);

    const req = new Request('http://localhost:3000/api/billing/invoices/INV-101', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentStatus: 'Paid', paymentMethod: 'Card' }),
    });

    const res = await patchHospitalInvoice(req, { params: Promise.resolve({ id: 'INV-101' }) });
    expect(res.status).toBe(200);
    expect(AuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'BILLING',
        module: 'Billing',
        description: expect.stringContaining('INV-101'),
        user: 'Fatima Zahra',
        userRole: 'receptionist',
      })
    );
  });

  it('REC-03: POST /api/billing/invoices prices multi-drug prescriptions per drug line instead of multiplying rxTotal', async () => {
    Prescription.findById.mockReturnValueOnce(
      leanWrap({
        _id: '507f1f77bcf86cd799439088',
        prescriptionId: 'RX-200',
        totalAmount: 1000,
        drugs: [
          { name: 'Panadol', qtyNeeded: 10, unitPrice: 20, totalPrice: 200 },
          { name: 'Augmentin', qtyNeeded: 10, unitPrice: 80, totalPrice: 800 },
        ],
      })
    );

    const req = new Request('http://localhost:3000/api/billing/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patientId: 'PAT-001',
        patientName: 'Muhammad Ali',
        paymentStatus: 'Paid',
        items: [
          {
            department: 'Pharmacy',
            itemType: 'Medication',
            itemName: 'Panadol (500mg) - Dr. Ayesha',
            quantity: 10,
            unitPrice: 1,
            totalPrice: 1,
            referenceId: '507f1f77bcf86cd799439088',
          },
          {
            department: 'Pharmacy',
            itemType: 'Medication',
            itemName: 'Augmentin (625mg) - Dr. Ayesha',
            quantity: 10,
            unitPrice: 1,
            totalPrice: 1,
            referenceId: '507f1f77bcf86cd799439088',
          },
        ],
      }),
    });

    const res = await postHospitalInvoice(req);
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.invoice.subtotal).toBe(1000);
    expect(data.invoice.totalAmount).toBe(1000);
  });

  it('REC-04: GET /api/billing/pending-charges excludes prescriptions already paid in PharmacyInvoice', async () => {
    const selectLean = (val) => ({ select: vi.fn(() => leanWrap(val)) });
    HospitalInvoice.find.mockReturnValueOnce(selectLean([]));
    LabInvoice.find.mockReturnValueOnce(selectLean([]));
    PharmacyInvoice.find.mockReturnValueOnce(selectLean([{ prescriptionId: 'rx-paid-1' }]));
    Patient.findOne.mockReturnValueOnce(
      leanWrap({ _id: 'p1', patientId: 'PAT-001', name: 'Muhammad Ali', phone: '03001234567' })
    );
    Admission.findOne.mockReturnValueOnce(leanWrap(null));
    Appointment.find.mockReturnValueOnce(leanWrap([]));
    Prescription.find.mockReturnValueOnce(
      leanWrap([
        { _id: 'rx-paid-1', consultationId: 'CON-10', doctorName: 'Dr. Ayesha', totalAmount: 500, drugs: [] },
        { _id: 'rx-unpaid-2', consultationId: 'CON-11', doctorName: 'Dr. Ayesha', totalAmount: 900, drugs: [] },
      ])
    );
    LabOrder.find.mockReturnValueOnce(leanWrap([]));

    const req = new Request('http://localhost:3000/api/billing/pending-charges?patientId=PAT-001&department=Reception');
    const res = await getPendingCharges(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.charges.prescriptions).toHaveLength(1);
    expect(data.charges.prescriptions[0].prescriptionId).toBe('rx-unpaid-2');
  });

  it('REC-05 & REC-06: /api/queue loads doctors dynamically from DB and preserves status + recalculates queueNumber on reassign', async () => {
    const chain = {
      sort: vi.fn(() => chain),
      lean: vi.fn(async () => [
        {
          appointmentId: 'APT-101',
          patientId: 'PAT-001',
          patientName: 'Ali',
          doctorName: 'Dr. New Cardiologist',
          queueNumber: 1,
          time: 'Token #01',
          status: 'Checked In',
        },
      ]),
    };
    Appointment.find.mockReturnValueOnce(chain);
    User.find.mockReturnValueOnce({
      select: vi.fn(() =>
        leanWrap([
          {
            _id: 'doc-99',
            name: 'Dr. New Cardiologist',
            specialization: 'Interventional Cardiology',
            office: 'Suite 410',
            leaves: [],
          },
        ])
      ),
    });

    const getRes = await getQueue(new Request('http://localhost:3000/api/queue'));
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();
    expect(getData.doctors).toHaveLength(1);
    expect(getData.doctors[0].room).toBe('Suite 410');
    expect(getData.queue[0].room).toBe('Suite 410');

    // Reassign doctor without sending status -> must NOT reset status to Scheduled
    Appointment.findOne
      .mockResolvedValueOnce({
        _id: 'apt-obj-1',
        appointmentId: 'APT-101',
        date: '2026-12-15',
        doctorName: 'Dr. New Cardiologist',
        status: 'Checked In',
        time: 'Token #01',
      })
      .mockReturnValueOnce({
        sort: vi.fn(() => ({
          select: vi.fn(() => leanWrap({ queueNumber: 3 })),
        })),
      });
    User.findOne.mockReturnValueOnce(leanWrap({ _id: 'doc-100', name: 'Dr. Asim Raza' }));
    Counter.getNextSequence.mockResolvedValueOnce('4');
    Appointment.findByIdAndUpdate.mockResolvedValueOnce({
      patientName: 'Ali',
      doctorName: 'Dr. Asim Raza',
      queueNumber: 4,
      status: 'Checked In',
    });

    const patchRes = await patchQueue(
      new Request('http://localhost:3000/api/queue', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appointmentId: 'APT-101', newDoctor: 'Dr. Asim Raza' }),
      })
    );
    expect(patchRes.status).toBe(200);
    const setPayload = Appointment.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(setPayload.status).toBeUndefined();
    expect(setPayload.doctorName).toBe('Dr. Asim Raza');
    expect(setPayload.doctor).toBe('doc-100');
    expect(setPayload.queueNumber).toBe(4);
    expect(setPayload.time).toBe('Token #04');
  });

  it('REC-07: POST /api/appointments and PATCH reschedule allocate monotonic queueNumber', async () => {
    User.findOne.mockReturnValueOnce(leanWrap({ _id: 'doc-1', name: 'Dr. Ayesha Siddiqui', leaves: [], weeklySchedule: [] }));
    Patient.findOne.mockReturnValueOnce(leanWrap({ _id: 'pat-1', patientId: 'PAT-001', name: 'Ali' }));
    Appointment.findOne.mockReturnValueOnce({
      sort: vi.fn(() => ({
        select: vi.fn(() => leanWrap({ queueNumber: 3 })),
      })),
    });
    Counter.getNextSequence.mockResolvedValueOnce('4');

    const postRes = await postAppointment(
      new Request('http://localhost:3000/api/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: 'PAT-001',
          doctorName: 'Dr. Ayesha Siddiqui',
          date: '2026-12-15',
        }),
      })
    );
    expect(postRes.status).toBe(201);
    const postData = await postRes.json();
    expect(postData.appointment.queueNumber).toBe(4);
    expect(postData.appointment.time).toBe('Token #04');

    // Reschedule date -> recalculates queueNumber
    const existingApt = {
      _id: 'apt-1',
      appointmentId: 'APT-501',
      date: '2026-12-15',
      doctorName: 'Dr. Ayesha Siddiqui',
      time: 'Token #04',
      queueNumber: 4,
      save: vi.fn(async function () {
        return this;
      }),
    };
    Appointment.findOne
      .mockResolvedValueOnce(existingApt)
      .mockReturnValueOnce({
        sort: vi.fn(() => ({
          select: vi.fn(() => leanWrap({ queueNumber: 1 })),
        })),
      });
    User.findOne.mockReturnValueOnce(leanWrap({ _id: 'doc-1', name: 'Dr. Ayesha Siddiqui', leaves: [], weeklySchedule: [] }));
    Counter.getNextSequence.mockResolvedValueOnce('2');

    const patchRes = await patchAppointment(
      new Request('http://localhost:3000/api/appointments/APT-501', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: '2026-12-16' }),
      }),
      { params: Promise.resolve({ id: 'APT-501' }) }
    );
    expect(patchRes.status).toBe(200);
    expect(existingApt.queueNumber).toBe(2);
    expect(existingApt.time).toBe('Token #02');
  });

  it('REC-08: Receptionist can create and delete duty rosters without 403 Forbidden', async () => {
    User.findOne.mockReturnValueOnce(leanWrap({ _id: 'doc-2', name: 'Dr. Asim Raza', role: 'doctor', department: 'Neurology' }));

    const postRes = await postDutyRoster(
      new Request('http://localhost:3000/api/admin/duty-rosters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staffId: 'doc-2',
          staffName: 'Dr. Asim Raza',
          shift: 'Morning (08:00 - 16:00)',
          date: '2026-12-15',
        }),
      })
    );
    expect(postRes.status).toBe(201);

    const delRes = await deleteDutyRoster(
      new Request('http://localhost:3000/api/admin/duty-rosters/roster-1', { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'roster-1' }) }
    );
    expect(delRes.status).toBe(200);
  });
});
