import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import LabOrder from '@/models/LabOrder';
import LabInvoice from '@/models/LabInvoice';
import HospitalInvoice from '@/models/HospitalInvoice';
import DiagnosticTest from '@/models/DiagnosticTest';
import Patient from '@/models/Patient';
import { dispatchNotification } from '@/lib/notificationService';
import { dispatchCompletedLabReportEmail } from '@/lib/labReportDispatcher';
import { computeLabOutstandingBalance } from '@/lib/labCatalogUtils';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

export async function GET(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const labOrder = await LabOrder.findOne({
      $or: [
        { orderId: id.toUpperCase() },
        { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
      ],
    }).lean();

    if (!labOrder) {
      return NextResponse.json(
        { success: false, error: 'Lab order record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        labOrder,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API LabOrder [id] GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error fetching lab order' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function PATCH(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician', 'doctor']);
    if (auth instanceof NextResponse) return auth;
    const { user } = auth;

    await connectDB();
    const { id } = await params;
    const body = await req.json();

    const updateData = { ...body };

    // Handle status transitions
    if (body.status === 'In Progress') {
      if (!updateData.specimenCollectedAt) {
        updateData.specimenCollectedAt = new Date();
      }
    } else if (body.status === 'Completed' || body.findings || body.resultMetrics) {
      updateData.status = 'Completed';
      if (!updateData.completedAt) {
        updateData.completedAt = new Date();
      }
      if (!updateData.processedBy) {
        updateData.processedBy = user?.name ? `${user.name}, Lab Technologist` : (body.processedBy || 'Laboratory Technologist');
      }
    } else if (body.status === 'Specimen Rejected') {
      updateData.status = 'Specimen Rejected';
      updateData.rejectedAt = new Date();
      updateData.rejectedBy = user?.name ? `${user.name}, Lab Technologist` : (body.rejectedBy || 'Laboratory Technologist');
      updateData.rejectionReason = body.rejectionReason || body.notes || 'Specimen compromised (hemolyzed, clotted, or insufficient volume)';
    } else if (body.status === 'Recollection Requested') {
      updateData.status = 'Recollection Requested';
      updateData.rejectionReason = body.rejectionReason || 'Recollection requested by clinical laboratory';
    }

    const labOrder = await LabOrder.findOneAndUpdate(
      {
        $or: [
          { orderId: id.toUpperCase() },
          { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
        ],
      },
      { $set: updateData },
      { new: true, runValidators: true }
    );

    if (!labOrder) {
      return NextResponse.json(
        { success: false, error: 'Lab order record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    // STRICT FINANCIAL VERIFICATION GATE FOR LAB REPORT RELEASE
    // Reports are released if the invoice/order is Paid or Waived (across LabInvoice or HospitalInvoice).
    // If Unpaid or Partially Paid, a payment reminder with accurate balanceDue / catalog total is dispatched.
    if (labOrder.status === 'Completed') {
      (async () => {
        try {
          const [invoice, hospitalInvoice, patient, catalogTests, siblingUnbilledOrders] = await Promise.all([
            LabInvoice.findOne({
              $or: [{ orderId: labOrder.orderId }, { orderIds: labOrder.orderId }],
            }).lean(),
            HospitalInvoice.findOne({
              'items.referenceId': labOrder.orderId,
              paymentStatus: 'Paid',
            })
              .select('invoiceId paymentStatus totalAmount')
              .lean(),
            labOrder.patientId !== 'WALK-IN'
              ? Patient.findOne({ patientId: labOrder.patientId }).select('email phone').lean()
              : Promise.resolve(null),
            DiagnosticTest.find({}).select('testCode testName price').lean(),
            labOrder.consultationId
              ? LabOrder.find({
                  consultationId: labOrder.consultationId,
                  patientId: labOrder.patientId,
                  status: { $nin: ['Cancelled', 'Specimen Rejected'] },
                  billingStatus: { $nin: ['Paid', 'Waived'] },
                })
                  .select('orderId testName billingStatus status consultationId patientId')
                  .lean()
              : Promise.resolve([]),
          ]);

          const recipientEmail =
            patient?.email || invoice?.patientDetails?.email || labOrder.patientContact?.email || '';
          const recipientPhone =
            patient?.phone || invoice?.patientDetails?.phone || labOrder.patientContact?.phone || '';

          const billingSummary = computeLabOutstandingBalance({
            labOrder,
            invoice,
            hospitalInvoice,
            siblingUnbilledOrders,
            catalogTests,
          });

          if (billingSummary.isSettled) {
            const orderObj = typeof labOrder.toObject === 'function' ? labOrder.toObject() : labOrder;
            await dispatchCompletedLabReportEmail({
              completedOrders: [orderObj],
              invoiceId: invoice?.invoiceId || hospitalInvoice?.invoiceId || '',
              fallbackContact: { email: recipientEmail, phone: recipientPhone },
            });
          } else {
            // Bill is unpaid or partially paid; dispatch payment reminder notice with true outstanding balance
            await dispatchNotification({
              recipientId: labOrder.patientId,
              recipientRole: 'patient',
              recipientName: labOrder.patientName,
              recipientEmail,
              recipientPhone,
              type: 'LAB_PAYMENT_PENDING',
              data: {
                orderId: labOrder.orderId,
                patientId: labOrder.patientId,
                patientName: labOrder.patientName,
                testName: labOrder.testName,
                amountDue: billingSummary.amountDue,
                totalBill: billingSummary.totalBill,
                advancePaid: billingSummary.advancePaid,
                invoiceStatus: billingSummary.invoiceStatus,
                consultationId: labOrder.consultationId || '',
                relatedOrderIds: billingSummary.relatedOrderIds,
              },
              channels: ['email', 'whatsapp', 'in_app'],
              metadata: {
                orderId: labOrder.orderId,
                invoiceId: invoice?.invoiceId,
                isPaid: false,
                amountDue: billingSummary.amountDue,
                invoiceStatus: billingSummary.invoiceStatus,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[LabOrder Notification Gate Warning]:', notifErr.message);
        }
      })();
    }

    return NextResponse.json(
      {
        success: true,
        message: 'Lab order findings updated and saved',
        labOrder,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API LabOrder [id] PATCH Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error updating lab order' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function DELETE(req, { params }) {
  try {
    const auth = await authenticateRoute(req, 'admin');
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const labOrder = await LabOrder.findOneAndDelete({
      $or: [
        { orderId: id.toUpperCase() },
        { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
      ],
    });

    if (!labOrder) {
      return NextResponse.json(
        { success: false, error: 'Lab order record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `Lab order ${labOrder.orderId} deleted`,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API LabOrder [id] DELETE Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error deleting lab order' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
