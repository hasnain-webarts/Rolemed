import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

const admissionLimitSpy = vi.fn();
const rosterLimitSpy = vi.fn();
let currentTestRole = 'receptionist';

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
        if (!list.includes(currentTestRole)) {
          return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
        }
      }
      return {
        user: { id: '507f1f77bcf86cd799439031', name: 'Fatima Zahra', role: currentTestRole },
      };
    }),
  };
});

vi.mock('@/models/Admission', () => ({
  default: {
    find: vi.fn(),
  },
}));

vi.mock('@/models/Equipment', () => ({
  default: {
    find: vi.fn(() => ({
      select: vi.fn(() => ({ lean: vi.fn(async () => []) })),
      sort: vi.fn(() => ({ lean: vi.fn(async () => []) })),
    })),
  },
}));

vi.mock('@/models/DutyRoster', () => ({
  default: {
    find: vi.fn(),
    aggregate: vi.fn(async () => []),
    countDocuments: vi.fn(async () => 0),
  },
}));

vi.mock('@/models/Patient', () => ({
  default: {
    generateNextPatientId: vi.fn(async () => 'PAT-401'),
    create: vi.fn(async (doc) => ({ ...doc, _id: 'pat-401' })),
  },
}));

vi.mock('@/models/Appointment', () => ({ default: {} }));
vi.mock('@/models/Consultation', () => ({ default: {} }));
vi.mock('@/models/User', () => ({ default: {} }));
vi.mock('@/models/AuditLog', () => ({ default: { create: vi.fn(async () => ({})) } }));
vi.mock('@/lib/notificationService', () => ({ dispatchNotification: vi.fn(async () => ({})) }));

import Admission from '@/models/Admission';
import DutyRoster from '@/models/DutyRoster';
import Patient from '@/models/Patient';
import { GET as getAdmissions } from '@/app/api/admissions/route';
import { GET as getDutyRosters } from '@/app/api/admin/duty-rosters/route';
import { POST as postPatient } from '@/app/api/patients/route';
import { GET as getQueue } from '@/app/api/queue/route';

function makeChain(spy) {
  const lean = vi.fn(async () => []);
  const limit = vi.fn((n) => {
    spy(n);
    return { lean };
  });
  const sort = vi.fn(() => ({ limit }));
  const select = vi.fn(() => ({ lean }));
  return { sort, limit, select, lean };
}

describe('Receptionist Wave 4 Limits, Counter/Audit & RBAC Polish (REC-26 through REC-30)', () => {
  beforeEach(() => {
    currentTestRole = 'receptionist';
    vi.clearAllMocks();
  });

  it('REC-26: clamps limit parameters (1..200) on GET /api/admissions and GET /api/admin/duty-rosters', async () => {
    Admission.find.mockImplementation(() => ({
      ...makeChain(admissionLimitSpy),
      select: vi.fn(() => ({ lean: vi.fn(async () => []) })),
    }));
    const admRes = await getAdmissions(new Request('http://localhost:3000/api/admissions?limit=9999'));
    expect(admRes.status).toBe(200);
    expect(admissionLimitSpy).toHaveBeenLastCalledWith(200);
    await getAdmissions(new Request('http://localhost:3000/api/admissions?limit=-10'));
    expect(admissionLimitSpy).toHaveBeenLastCalledWith(1);
    await getAdmissions(new Request('http://localhost:3000/api/admissions?limit=bad'));
    expect(admissionLimitSpy).toHaveBeenLastCalledWith(100);

    DutyRoster.find.mockImplementation(() => makeChain(rosterLimitSpy));
    const rosRes = await getDutyRosters(new Request('http://localhost:3000/api/admin/duty-rosters?limit=9999'));
    expect(rosRes.status).toBe(200);
    expect(rosterLimitSpy).toHaveBeenLastCalledWith(200);
    await getDutyRosters(new Request('http://localhost:3000/api/admin/duty-rosters?limit=0'));
    expect(rosterLimitSpy).toHaveBeenLastCalledWith(1);
    await getDutyRosters(new Request('http://localhost:3000/api/admin/duty-rosters?limit=abc'));
    expect(rosterLimitSpy).toHaveBeenLastCalledWith(100);
  });

  it('REC-29: POST /api/patients records registeredBy and normalizes object emergencyContact', async () => {
    const res = await postPatient(
      new Request('http://localhost:3000/api/patients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Usman Tariq',
          age: 29,
          gender: 'Male',
          phone: '03001234567',
          emergencyContact: { name: 'Sara Tariq', phone: '03005551133', relation: 'Family' },
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(Patient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: 'PAT-401',
        registeredBy: '507f1f77bcf86cd799439031',
        emergencyContact: {
          name: 'Sara Tariq',
          phone: '03005551133',
          relation: 'Family',
        },
      })
    );
  });

  it('REC-30: GET /api/queue rejects non-clinic roles (pharmacist/lab-technician) with 403', async () => {
    currentTestRole = 'pharmacist';
    const res = await getQueue(new Request('http://localhost:3000/api/queue'));
    expect(res.status).toBe(403);
  });
});
