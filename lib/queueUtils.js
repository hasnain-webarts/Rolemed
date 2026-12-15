import Appointment from '@/models/Appointment';
import Counter from '@/models/Counter';

/**
 * Atomically allocates a monotonic per-doctor-per-day OPD queue token number.
 * Guards against concurrent booking collisions and cancelled-token re-use.
 */
export async function allocateDoctorQueueNumber(date, doctorName) {
  const safeDate = String(date || new Date().toISOString().split('T')[0]).trim();
  const safeDoctor = String(doctorName || 'Consultant').trim();
  const doctorSlug = safeDoctor.toLowerCase().replace(/[^a-z0-9]/g, '') || 'doctor';
  const counterKey = `queue_${safeDate}_${doctorSlug}`;

  let seedFloor = 1;
  if (typeof Appointment?.findOne === 'function') {
    const latest = await Appointment.findOne({
      date: safeDate,
      doctorName: safeDoctor,
      status: { $ne: 'Cancelled' },
    })
      .sort({ queueNumber: -1 })
      .select('queueNumber')
      .lean();
    if (latest && Number.isFinite(Number(latest.queueNumber))) {
      seedFloor = Math.max(1, Number(latest.queueNumber) + 1);
    }
  }

  if (typeof Counter?.getNextSequence === 'function') {
    const seqStr = await Counter.getNextSequence(counterKey, {
      prefix: '',
      padLength: 1,
      seedFloor,
    });
    const parsed = Number.parseInt(seqStr, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return seedFloor;
}
