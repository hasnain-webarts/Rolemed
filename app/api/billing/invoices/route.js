import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute } from '@/lib/authGuard';
import HospitalInvoice from '@/models/HospitalInvoice';
import HospitalSetting from '@/models/HospitalSetting';
import Prescription from '@/models/Prescription';
import LabOrder from '@/models/LabOrder';
import DiagnosticTest from '@/models/DiagnosticTest';
import Appointment from '@/models/Appointment';
import Admission from '@/models/Admission';
import AuditLog from '@/models/AuditLog';
import { resolveLabOrderFee } from '@/lib/labCatalogUtils';
import { dispatchCompletedLabReportEmail } from '@/lib/labReportDispatcher';
import { escapeRegex } from '@/lib/escapeRegex';
import mongoose from 'mongoose';

/**
 * GET /api/billing/invoices
 * Lists hospital invoices with search, department filtering, payment status filter, and pagination.
 */
export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist', 'pharmacist', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();

    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search')?.trim();
    const status = searchParams.get('status')?.trim();
    const department = searchParams.get('department')?.trim();
    const page = Math.max(1, parseInt(searchParams.get('page')) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit')) || 20));
    const skip = (page - 1) * limit;

    const query = {};
    const andConditions = [];

    if (search) {
      const safeRegex = new RegExp(escapeRegex(search), 'i');
      andConditions.push({
        $or: [
          { invoiceId: safeRegex },
          { patientName: safeRegex },
          { patientId: safeRegex },
          { patientPhone: safeRegex },
        ],
      });
    }

    if (status && ['Paid', 'Unpaid', 'Partially Paid', 'Waived'].includes(status)) {
      query.paymentStatus = status;
    }

    if (department && department !== 'All') {
      andConditions.push({
        $or: [
          { issuedDepartment: department },
          { 'items.department': department },
        ],
      });
    }

    if (andConditions.length === 1) {
      Object.assign(query, andConditions[0]);
    } else if (andConditions.length > 1) {
      query.$and = andConditions;
    }

    const [invoices, total] = await Promise.all([
      HospitalInvoice.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      HospitalInvoice.countDocuments(query),
    ]);

    return NextResponse.json({
      success: true,
      invoices,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    console.error('[API Hospital Invoices GET Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve hospital invoices' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/billing/invoices
 * Issues a consolidated master hospital invoice across OPD, Bed Stay, Pharmacy, and Diagnostics.
 */
export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'receptionist', 'pharmacist', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    const body = await req.json();
    const {
      patientId,
      patientName,
      patientPhone = '',
      issuedDepartment = 'Reception',
      items = [],
      discount = 0,
      paymentMethod = 'Cash',
      paymentStatus = 'Paid',
      notes = '',
    } = body;

    if (!patientId || !patientName) {
      return NextResponse.json(
        { success: false, error: 'Patient ID and patient name are required' },
        { status: 400 }
      );
    }

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Invoice must contain at least one billable line item' },
        { status: 400 }
      );
    }

    await connectDB();
    const [settings, catalogTests] = await Promise.all([
      HospitalSetting.getSettings(),
      DiagnosticTest.find({}).select('testCode testName price').lean(),
    ]);

    // Verify subtotal and resolve authoritative prices from DB when referenceId exists
    let computedSubtotal = 0;
    const validatedItems = [];
    const rxCache = new Map();
    const rxItemCounts = new Map();

    for (const it of items) {
      const refId = (it.referenceId || '').trim();
      if (refId && (it.itemType === 'Medication' || it.department === 'Pharmacy')) {
        rxItemCounts.set(refId, (rxItemCounts.get(refId) || 0) + 1);
      }
    }

    for (const it of items) {
      const qty = Math.max(1, Number(it.quantity) || 1);
      let unitPrice = Math.max(0, Number(it.unitPrice) || 0);
      let lineTotal = Number(it.totalPrice) > 0 ? Number(it.totalPrice) : qty * unitPrice;
      const refId = (it.referenceId || '').trim();

      if (refId) {
        if (it.itemType === 'Medication' || it.department === 'Pharmacy') {
          let rx = rxCache.get(refId);
          if (rx === undefined) {
            rx = mongoose.Types.ObjectId.isValid(refId)
              ? await Prescription.findById(refId).lean()
              : await Prescription.findOne({ $or: [{ prescriptionId: refId }, { consultationId: refId }] }).lean();
            rxCache.set(refId, rx || null);
          }
          if (rx) {
            const drugs = Array.isArray(rx.drugs) ? rx.drugs : [];
            const itemNameLower = String(it.itemName || '').toLowerCase();
            const matchedDrug = drugs.find((d) => {
              const dName = String(d?.name || '').trim().toLowerCase();
              return dName && itemNameLower.startsWith(dName);
            });

            if (matchedDrug) {
              const drugQty = Math.max(1, Number(matchedDrug.qtyNeeded) || qty);
              const drugUnit =
                Number(matchedDrug.unitPrice) ||
                (Number(matchedDrug.totalPrice) > 0 ? Number(matchedDrug.totalPrice) / drugQty : 0);
              const drugTotal =
                Number(matchedDrug.totalPrice) > 0
                  ? Number(matchedDrug.totalPrice)
                  : drugUnit * drugQty;
              if (drugTotal > 0 || drugUnit > 0) {
                unitPrice = drugUnit;
                lineTotal = drugTotal;
              }
            } else if ((rxItemCounts.get(refId) || 1) === 1) {
              const rxTotal =
                Number(rx.totalAmount) ||
                drugs.reduce(
                  (acc, d) =>
                    acc + (Number(d.totalPrice) || Number(d.unitPrice || 0) * Number(d.qtyNeeded || 1)),
                  0
                );
              if (rxTotal > 0) {
                unitPrice = rxTotal;
                lineTotal = rxTotal;
              }
            }
          }
        } else if (it.itemType === 'Diagnostic Test' || it.department === 'Laboratory') {
          const labOrder = await LabOrder.findOne({ orderId: refId }).lean();
          if (labOrder) {
            const fee = resolveLabOrderFee(labOrder, catalogTests);
            unitPrice = fee;
            lineTotal = fee * qty;
          }
        } else if (it.itemType === 'Consultation') {
          const apt = mongoose.Types.ObjectId.isValid(refId)
            ? await Appointment.findById(refId).lean()
            : await Appointment.findOne({ appointmentId: refId }).lean();
          if (apt) {
            const fee = Number(apt.fee) > 0 ? Number(apt.fee) : (settings.pricingRules?.standardConsultationFee || 1000);
            unitPrice = fee;
            lineTotal = fee * qty;
          }
        } else if (it.itemType === 'Bed Stay') {
          const adm = await Admission.findOne({ admissionId: refId }).lean();
          if (adm) {
            const admissionTime = new Date(adm.admissionDate).getTime();
            const endTime = adm.dischargeDate ? new Date(adm.dischargeDate).getTime() : Date.now();
            const stayDays = Math.max(1, Math.ceil(Math.max(0, endTime - admissionTime) / (1000 * 60 * 60 * 24)));
            const wardUpper = (adm.ward || '').toUpperCase();
            let dailyRate = settings.pricingRules?.dailyBedRateGeneralWard || 1500;
            if (wardUpper.includes('ICU') || wardUpper.includes('INTENSIVE')) {
              dailyRate = settings.pricingRules?.dailyBedRateICU || 8000;
            } else if (wardUpper.includes('EMERGENCY') || wardUpper.includes('TRAUMA') || /\bER\b/.test(wardUpper)) {
              dailyRate = settings.pricingRules?.dailyBedRateEmergency || 2000;
            }
            unitPrice = dailyRate;
            lineTotal = stayDays * dailyRate;
          }
        }
      }

      computedSubtotal += lineTotal;
      const title = it.itemName || it.name || 'Clinical Service';

      validatedItems.push({
        department: it.department || 'Reception',
        itemType: it.itemType || 'Service',
        name: title,
        itemName: title,
        quantity: qty,
        unitPrice,
        totalPrice: lineTotal,
        referenceId: refId,
      });
    }

    const numDiscount = Math.min(computedSubtotal, Math.max(0, Number(discount) || 0));
    const netTotal = Math.max(0, computedSubtotal - numDiscount);

    // Generate atomic next sequence invoice ID (e.g. INV-1001)
    const invoiceId = await HospitalInvoice.generateNextInvoiceId();

    const cashierName = auth.user?.name || 'Authorized Cashier';

    const newInvoice = await HospitalInvoice.create({
      invoiceId,
      patientId: patientId.toUpperCase().trim(),
      patientName: patientName.trim(),
      patientPhone: patientPhone.trim(),
      billingMode: settings.billingMode || 'Centralized',
      issuedDepartment,
      items: validatedItems,
      subtotal: computedSubtotal,
      discount: numDiscount,
      tax: 0,
      totalAmount: netTotal,
      paidAmount: paymentStatus === 'Paid' ? netTotal : 0,
      paymentMethod,
      paymentStatus,
      paidAt: paymentStatus === 'Paid' ? new Date() : null,
      collectedBy: cashierName,
      cashierRole: auth.user?.role || 'receptionist',
      notes: notes.trim(),
    });

    // If paid, settle referenced prescriptions and lab orders
    if (paymentStatus === 'Paid') {
      const rxRefIds = validatedItems
        .filter((it) => it.department === 'Pharmacy' || it.itemType === 'Medication')
        .map((it) => it.referenceId)
        .filter(Boolean);

      if (rxRefIds.length > 0) {
        for (const refId of rxRefIds) {
          // Only mark Paid here; stock deduction and Dispensed status happen in Dispense Rx
          if (mongoose.Types.ObjectId.isValid(refId)) {
            await Prescription.findByIdAndUpdate(refId, {
              paymentStatus: 'Paid',
            });
          } else {
            await Prescription.updateMany(
              { consultationId: refId },
              { paymentStatus: 'Paid' }
            );
          }
        }
      }

      const labRefIds = validatedItems
        .filter((it) => it.department === 'Laboratory' || it.itemType === 'Diagnostic Test')
        .map((it) => it.referenceId)
        .filter(Boolean);

      if (labRefIds.length > 0) {
        await LabOrder.updateMany(
          { orderId: { $in: labRefIds } },
          { $set: { billingStatus: 'Paid', invoiceId } }
        );
        await LabOrder.updateMany(
          { orderId: { $in: labRefIds }, status: 'Pending' },
          { $set: { status: 'In Progress' } }
        );

        (async () => {
          try {
            const findQuery = LabOrder.find?.({
              orderId: { $in: labRefIds },
              status: 'Completed',
            });
            const completedOrders = findQuery?.lean
              ? await findQuery.lean()
              : (await findQuery) || [];
            if (Array.isArray(completedOrders) && completedOrders.length > 0) {
              await dispatchCompletedLabReportEmail({ completedOrders, invoiceId });
            }
          } catch (notifErr) {
            console.warn('[HospitalInvoice Lab Report Notification Warn]:', notifErr.message);
          }
        })();
      }
    }

    // Record audit log safely without interrupting invoice issuance
    try {
      await AuditLog.create({
        action: 'BILLING',
        module: 'Billing',
        description: `Issued hospital invoice ${invoiceId} for ${patientName} (${patientId}) - Rs. ${netTotal}`,
        user: cashierName,
        userId: auth.user?.id && mongoose.Types.ObjectId.isValid(auth.user.id) ? auth.user.id : undefined,
        userRole: auth.user?.role || 'receptionist',
        ip: req.headers.get('x-forwarded-for') || '127.0.0.1',
        alert: false,
      });
    } catch (auditErr) {
      console.warn('[AuditLog Warn]: Could not record invoice audit log:', auditErr.message);
    }

    return NextResponse.json({
      success: true,
      message: `Consolidated hospital invoice ${invoiceId} generated successfully`,
      invoice: newInvoice,
    }, { status: 201 });
  } catch (error) {
    console.error('[API Hospital Invoices POST Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to create hospital invoice' },
      { status: 500 }
    );
  }
}
