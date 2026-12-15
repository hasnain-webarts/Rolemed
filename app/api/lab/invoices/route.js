import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import HospitalInvoice from '@/models/HospitalInvoice';
import DiagnosticTest from '@/models/DiagnosticTest';
import Patient from '@/models/Patient';
import Counter from '@/models/Counter';
import { dispatchNotification } from '@/lib/notificationService';
import { dispatchCompletedLabReportEmail } from '@/lib/labReportDispatcher';
import escapeRegex from '@/lib/escapeRegex';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

async function getNextLabInvoiceId() {
  return await Counter.getNextSequence('labInvoiceId', {
    prefix: 'LAB-INV-',
    padLength: 3,
    seedFloor: 701,
  });
}

export async function GET(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search') || '';
    const status = searchParams.get('status') || '';
    const rawLimit = Number.parseInt(searchParams.get('limit') || '200', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 200;

    const query = {};

    if (status && status !== 'all') {
      const normalizedStatus = status.toLowerCase().trim();
      if (normalizedStatus === 'paid') query.paymentStatus = 'Paid';
      else if (normalizedStatus === 'partially paid' || normalizedStatus === 'partiallypaid') query.paymentStatus = 'Partially Paid';
      else if (normalizedStatus === 'unpaid') query.paymentStatus = 'Unpaid';
      else if (normalizedStatus === 'waived') query.paymentStatus = 'Waived';
      else query.paymentStatus = status;
    }

    if (search && search.trim()) {
      const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [
        { invoiceId: searchRegex },
        { patientName: searchRegex },
        { patientId: searchRegex },
        { orderId: searchRegex },
        { orderIds: searchRegex },
        { consultationId: searchRegex },
        { paymentMethod: searchRegex },
        { 'tests.testName': searchRegex },
      ];
    }

    const [invoices, statsRows] = await Promise.all([
      LabInvoice.find(query).sort({ createdAt: -1 }).limit(limit).lean(),
      LabInvoice.aggregate([
        {
          $group: {
            _id: '$paymentStatus',
            count: { $sum: 1 },
            revenue: { $sum: { $ifNull: ['$totalAmount', 0] } },
            collectedRevenue: {
              $sum: {
                $cond: [
                  { $eq: ['$paymentStatus', 'Paid'] },
                  { $ifNull: ['$totalAmount', 0] },
                  { $ifNull: ['$paidAmount', { $ifNull: ['$advancePaid', 0] }] },
                ],
              },
            },
          },
        },
      ]),
    ]);

    let totalInvoices = 0;
    let totalRevenue = 0;
    let paidCount = 0;
    let unpaidCount = 0;
    let waivedCount = 0;

    for (const row of statsRows) {
      totalInvoices += row.count || 0;
      if (row._id === 'Paid') {
        paidCount = row.count || 0;
        totalRevenue += row.collectedRevenue ?? row.revenue ?? 0;
      } else if (row._id === 'Partially Paid') {
        unpaidCount += row.count || 0;
        totalRevenue += row.collectedRevenue ?? 0;
      } else if (row._id === 'Unpaid') {
        unpaidCount += row.count || 0;
      } else if (row._id === 'Waived') {
        waivedCount = row.count || 0;
      }
    }

    return NextResponse.json(
      {
        success: true,
        count: invoices.length,
        currency: 'PKR',
        invoices,
        summary: {
          totalInvoices,
          totalRevenue: Math.round(totalRevenue * 100) / 100,
          paidCount,
          unpaidCount,
          waivedCount,
          currency: 'PKR',
        },
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Failed to retrieve lab invoices');
  }
}

export async function POST(req) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;
    const { user } = auth;

    await connectDB();
    const body = await req.json();
    const {
      patient,
      patientId = 'WALK-IN',
      patientName,
      patientDetails = null,
      orderId = '',
      orderIds = [],
      consultationId = '',
      tests,
      discount = 0,
      paymentStatus = 'Paid',
      paymentMethod = 'Cash',
      billedBy,
      notes = '',
    } = body;

    if (!patientName || !tests || !Array.isArray(tests) || tests.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Patient name and at least one diagnostic test are required' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    // Process and validate tests against authoritative DiagnosticTest catalog
    const catalogTests = await DiagnosticTest.find({}).select('testCode testName category price specimenType').lean();
    let calculatedSubtotal = 0;
    const processedTests = [];
    const processedSpecimens = [];

    for (const item of tests) {
      const testName = (item.testName || item.name || '').trim();
      const testCode = (item.testCode || item.code || '').trim().toUpperCase();
      if (!testName) continue;

      const matched =
        (testCode && catalogTests.find((t) => (t.testCode || '').toUpperCase() === testCode)) ||
        catalogTests.find((t) => (t.testName || '').trim().toLowerCase() === testName.toLowerCase());

      const price = matched ? Math.max(0, Number(matched.price) || 0) : Math.max(0, parseFloat(item.price) || 0);
      calculatedSubtotal += price;

      processedTests.push({
        testCode: matched?.testCode || testCode,
        testName: matched?.testName || testName,
        category: (matched?.category || item.category || 'General Diagnostic').trim(),
        price,
      });
      processedSpecimens.push(matched?.specimenType || item.specimenType || 'Blood');
    }

    if (processedTests.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Please select valid diagnostic tests with pricing' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const roundedSubtotal = Math.round(calculatedSubtotal * 100) / 100;
    const appliedDiscount = Math.min(roundedSubtotal, Math.max(0, parseFloat(discount) || 0));
    const finalTotal = Math.max(0, Math.round((roundedSubtotal - appliedDiscount) * 100) / 100);
    const numericAdvance = Math.max(0, parseFloat(body.advancePaid || 0));
    const cappedAdvance = Math.min(finalTotal, numericAdvance);
    const isWaived = paymentStatus === 'Waived';
    const isMarkedPaid = paymentStatus === 'Paid';
    const effectivePaid = isWaived ? 0 : (isMarkedPaid ? finalTotal : cappedAdvance);
    const balanceRemaining =
      isWaived || isMarkedPaid ? 0 : Math.max(0, Math.round((finalTotal - effectivePaid) * 100) / 100);

    let derivedStatus = paymentStatus;
    if (isWaived) {
      derivedStatus = 'Waived';
    } else if (isMarkedPaid || balanceRemaining <= 0) {
      derivedStatus = 'Paid';
    } else if (effectivePaid > 0) {
      derivedStatus = 'Partially Paid';
    } else {
      derivedStatus = 'Unpaid';
    }

    const invoiceId = (body.invoiceId && String(body.invoiceId).trim())
      ? String(body.invoiceId).trim().toUpperCase()
      : await getNextLabInvoiceId();

    const linkedOrderIds = [
      ...new Set(
        [...(Array.isArray(orderIds) ? orderIds : []), orderId]
          .map((id) => String(id || '').trim().toUpperCase())
          .filter(Boolean)
      ),
    ];

    // Prevent generating duplicate invoices for the same LabOrder(s)
    if (linkedOrderIds.length > 0 && typeof LabInvoice.findOne === 'function') {
      const findExisting = LabInvoice.findOne({
        $or: [
          { orderId: { $in: linkedOrderIds } },
          { orderIds: { $in: linkedOrderIds } },
        ],
      });
      const existingOrderInvoice = findExisting?.lean ? await findExisting.lean() : await findExisting;
      if (existingOrderInvoice) {
        const overlapping = linkedOrderIds.filter(
          (id) =>
            existingOrderInvoice.orderId === id ||
            (existingOrderInvoice.orderIds || []).includes(id)
        );
        return NextResponse.json(
          {
            success: false,
            error: `Invoice ${existingOrderInvoice.invoiceId} already exists for order(s) ${overlapping.join(', ')} (Status: ${existingOrderInvoice.paymentStatus}). Please settle or void the existing invoice instead of creating a duplicate.`,
            existingInvoiceId: existingOrderInvoice.invoiceId,
          },
          { status: 409, headers: NO_CACHE_HEADERS }
        );
      }
    }

    if (linkedOrderIds.length > 0 && typeof HospitalInvoice?.findOne === 'function') {
      const findHospInv = HospitalInvoice.findOne({
        'items.referenceId': { $in: linkedOrderIds },
        paymentStatus: { $in: ['Paid', 'Unpaid', 'Waived'] },
      });
      const existingHospitalInvoice = findHospInv?.lean ? await findHospInv.lean() : await findHospInv;
      if (existingHospitalInvoice) {
        return NextResponse.json(
          {
            success: false,
            error: `Hospital invoice ${existingHospitalInvoice.invoiceId} already covers order(s) ${linkedOrderIds.join(', ')} (Status: ${existingHospitalInvoice.paymentStatus}).`,
            existingInvoiceId: existingHospitalInvoice.invoiceId,
          },
          { status: 409, headers: NO_CACHE_HEADERS }
        );
      }
    }

    const sanitizedPatientDetails =
      patientDetails && typeof patientDetails === 'object'
        ? {
            phone: String(patientDetails.phone || '').trim(),
            email: String(patientDetails.email || '').trim().toLowerCase(),
            ...(patientDetails.age !== undefined &&
            patientDetails.age !== '' &&
            Number.isFinite(Number(patientDetails.age))
              ? { age: Math.min(130, Math.max(0, Number(patientDetails.age))) }
              : {}),
            gender: ['Male', 'Female', 'Other'].includes(patientDetails.gender)
              ? patientDetails.gender
              : '',
            cnic: String(patientDetails.cnic || '').trim(),
          }
        : null;

    const normalizedPatientId = (patientId || 'WALK-IN').toUpperCase().trim();
    const validPatientObjectId = patient && String(patient).match(/^[0-9a-fA-F]{24}$/) ? patient : undefined;
    const todayDate = new Date().toISOString().split('T')[0];

    const resolvedBillingStatus =
      derivedStatus === 'Waived'
        ? 'Waived'
        : derivedStatus === 'Paid'
          ? 'Paid'
          : effectivePaid > 0
            ? 'Advance Paid'
            : 'Unbilled';

    // Auto-create LabOrder records for Walk-In or direct lab counter bills (no linked doctor order)
    const autoCreatedOrderIds = [];
    if (
      linkedOrderIds.length === 0 &&
      typeof LabOrder.generateNextOrderId === 'function' &&
      typeof LabOrder.create === 'function'
    ) {
      for (let i = 0; i < processedTests.length; i += 1) {
        const testEntry = processedTests[i];
        const newOrderId = await LabOrder.generateNextOrderId();
        await LabOrder.create({
          orderId: newOrderId,
          ...(validPatientObjectId ? { patient: validPatientObjectId } : {}),
          patientId: normalizedPatientId,
          patientName: patientName.trim(),
          ...(sanitizedPatientDetails ? { patientContact: sanitizedPatientDetails } : {}),
          doctorName: normalizedPatientId === 'WALK-IN' ? 'Walk-In / Self-Referred' : 'Direct Lab Counter',
          consultationId: invoiceId,
          testName: testEntry.testName,
          specimenType: processedSpecimens[i] || 'Blood',
          priority: 'Routine',
          status: 'Pending',
          billingStatus: resolvedBillingStatus,
          invoiceId,
          date: todayDate,
        });
        autoCreatedOrderIds.push(newOrderId);
      }
    }

    const finalOrderIds = linkedOrderIds.length > 0 ? linkedOrderIds : autoCreatedOrderIds;
    const finalConsultationId =
      String(consultationId || '').trim().toUpperCase() ||
      (autoCreatedOrderIds.length > 0 ? invoiceId : '');

    let newInvoice;
    try {
      newInvoice = await LabInvoice.create({
        invoiceId,
        patient: validPatientObjectId,
        patientId: normalizedPatientId,
        patientName: patientName.trim(),
        ...(sanitizedPatientDetails ? { patientDetails: sanitizedPatientDetails } : {}),
        orderId: finalOrderIds[0] || '',
        orderIds: finalOrderIds,
        consultationId: finalConsultationId,
        tests: processedTests,
        subtotal: roundedSubtotal,
        discount: appliedDiscount,
        totalAmount: finalTotal,
        advancePaid: effectivePaid,
        paidAmount: effectivePaid,
        balanceDue: balanceRemaining,
        paymentStatus: derivedStatus,
        paymentMethod,
        billedBy: user?.name || body.billedBy || billedBy || 'Laboratory Technologist',
        notes: notes.trim(),
        date: todayDate,
      });
    } catch (createErr) {
      if (autoCreatedOrderIds.length > 0 && typeof LabOrder.deleteMany === 'function') {
        await LabOrder.deleteMany({ orderId: { $in: autoCreatedOrderIds } }).catch(() => {});
      }
      throw createErr;
    }

    // Synchronize associated LabOrder billing state across pre-existing linked orders
    if (linkedOrderIds.length > 0) {
      await Promise.resolve(
        LabOrder.updateMany(
          { orderId: { $in: linkedOrderIds } },
          {
            $set: {
              billingStatus: resolvedBillingStatus,
              invoiceId,
            },
          }
        )
      ).catch((err) => console.warn('[LabOrder Billing Sync Warn]:', err.message));

      if (derivedStatus === 'Paid' || derivedStatus === 'Waived') {
        (async () => {
          try {
            const completedOrders = await LabOrder.find({
              orderId: { $in: linkedOrderIds },
              status: 'Completed',
            }).lean();

            if (Array.isArray(completedOrders) && completedOrders.length > 0) {
              await dispatchCompletedLabReportEmail({
                completedOrders,
                invoiceId,
                fallbackContact: sanitizedPatientDetails,
              });
            }
          } catch (notifErr) {
            console.warn('[LabInvoice Create Notification Warning]:', notifErr.message);
          }
        })();
      }
    } else if (autoCreatedOrderIds.length > 0) {
      // Dispatch booking & receipt confirmation email/WhatsApp for Walk-In / direct lab orders
      (async () => {
        try {
          const registeredPatient =
            normalizedPatientId !== 'WALK-IN' && typeof Patient.findOne === 'function'
              ? await Patient.findOne({ patientId: normalizedPatientId }).select('email phone').lean()
              : null;
          const recipientEmail =
            sanitizedPatientDetails?.email || registeredPatient?.email || '';
          const recipientPhone =
            sanitizedPatientDetails?.phone || registeredPatient?.phone || '';

          if (recipientEmail || recipientPhone) {
            await dispatchNotification({
              recipientId: normalizedPatientId,
              recipientRole: 'patient',
              recipientName: patientName.trim(),
              recipientEmail,
              recipientPhone,
              type: 'LAB_ORDER_CONFIRMED',
              data: {
                invoiceId,
                orderIds: autoCreatedOrderIds,
                patientName: patientName.trim(),
                tests: processedTests,
                totalAmount: finalTotal,
                paidAmount: effectivePaid,
                balanceDue: balanceRemaining,
                paymentStatus: derivedStatus,
                paymentMethod,
              },
              channels: ['email', 'whatsapp', 'in_app'],
              metadata: {
                invoiceId,
                orderIds: autoCreatedOrderIds,
                patientId: normalizedPatientId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[Walk-In LabOrder Notification Warn]:', notifErr.message);
        }
      })();
    }

    return NextResponse.json(
      {
        success: true,
        message: `Laboratory invoice ${invoiceId} generated successfully`,
        invoice: newInvoice,
        ...(autoCreatedOrderIds.length > 0 ? { createdOrderIds: autoCreatedOrderIds } : {}),
      },
      { status: 201, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    return handleApiError(error, 'Failed to create lab invoice');
  }
}

