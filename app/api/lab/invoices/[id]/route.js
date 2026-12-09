import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import LabInvoice from '@/models/LabInvoice';
import LabOrder from '@/models/LabOrder';
import { dispatchCompletedLabReportEmail } from '@/lib/labReportDispatcher';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

export async function GET(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const invoice = await LabInvoice.findOne({
      $or: [
        { invoiceId: id.toUpperCase() },
        { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
      ],
    }).lean();

    if (!invoice) {
      return NextResponse.json(
        { success: false, error: 'Laboratory invoice record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    await LabOrder.updateMany(
      { invoiceId: invoice.invoiceId },
      { $set: { billingStatus: 'Unbilled', invoiceId: '' } }
    ).catch(() => {});

    return NextResponse.json(
      {
        success: true,
        invoice,
        currency: 'PKR',
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Invoice [id] GET Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error fetching lab invoice' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function PATCH(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;
    const body = await req.json();

    const existingInvoice = await LabInvoice.findOne({
      $or: [
        { invoiceId: id.toUpperCase() },
        { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
      ],
    });

    if (!existingInvoice) {
      return NextResponse.json(
        { success: false, error: 'Laboratory invoice record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    if (body.collectBalance === true || body.paymentStatus === 'Paid') {
      existingInvoice.paidAmount = existingInvoice.totalAmount;
      existingInvoice.balanceDue = 0;
      existingInvoice.paymentStatus = 'Paid';
    } else if (body.additionalPayment !== undefined && Number(body.additionalPayment) > 0) {
      const addAmt = Number(body.additionalPayment);
      const currentPaid = Number(existingInvoice.paidAmount || existingInvoice.advancePaid || 0);
      const newPaid = Math.min(existingInvoice.totalAmount, currentPaid + addAmt);
      existingInvoice.paidAmount = newPaid;
      existingInvoice.balanceDue = Math.max(0, existingInvoice.totalAmount - newPaid);
      if (existingInvoice.balanceDue <= 0) {
        existingInvoice.paymentStatus = 'Paid';
      } else {
        existingInvoice.paymentStatus = 'Partially Paid';
      }
    } else if (body.paymentStatus !== undefined) {
      existingInvoice.paymentStatus = body.paymentStatus;
      if (body.paymentStatus === 'Paid') {
        existingInvoice.paidAmount = existingInvoice.totalAmount;
        existingInvoice.balanceDue = 0;
      }
    }

    if (body.paymentMethod !== undefined) {
      existingInvoice.paymentMethod = body.paymentMethod;
    }
    if (body.notes !== undefined) {
      existingInvoice.notes = body.notes;
    }

    await existingInvoice.save();

    const linkedOrderIds = [
      ...new Set(
        [...(existingInvoice.orderIds || []), existingInvoice.orderId]
          .map((x) => String(x || '').trim().toUpperCase())
          .filter(Boolean)
      ),
    ];

    // Synchronize linked LabOrder billing status across all linked orders
    if (linkedOrderIds.length > 0) {
      await LabOrder.updateMany(
        { orderId: { $in: linkedOrderIds } },
        {
          $set: {
            billingStatus:
              existingInvoice.paymentStatus === 'Waived'
                ? 'Waived'
                : existingInvoice.paymentStatus === 'Paid'
                  ? 'Paid'
                  : existingInvoice.paidAmount > 0
                    ? 'Advance Paid'
                    : 'Unbilled',
            invoiceId: existingInvoice.invoiceId,
          },
        }
      ).catch(() => {});
    }

    // If invoice is settled as Paid or Waived, check if associated LabOrders are Completed and release reports
    if ((existingInvoice.paymentStatus === 'Paid' || existingInvoice.paymentStatus === 'Waived') && linkedOrderIds.length > 0) {
      (async () => {
        try {
          const completedOrders = await LabOrder.find({
            orderId: { $in: linkedOrderIds },
            status: 'Completed',
          }).lean();

          if (Array.isArray(completedOrders) && completedOrders.length > 0) {
            await dispatchCompletedLabReportEmail({
              completedOrders,
              invoiceId: existingInvoice.invoiceId,
              fallbackContact: existingInvoice.patientDetails || null,
            });
          }
        } catch (notifErr) {
          console.warn('[LabInvoice Payment Notification Warning]:', notifErr.message);
        }
      })();
    }

    return NextResponse.json(
      {
        success: true,
        message: `Laboratory invoice ${existingInvoice.invoiceId} updated successfully`,
        invoice: existingInvoice,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Invoice [id] PATCH Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error updating lab invoice' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function DELETE(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    await connectDB();
    const { id } = await params;

    const invoice = await LabInvoice.findOneAndDelete({
      $or: [
        { invoiceId: id.toUpperCase() },
        { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
      ],
    });

    if (!invoice) {
      return NextResponse.json(
        { success: false, error: 'Laboratory invoice record not found' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    await LabOrder.updateMany(
      { invoiceId: invoice.invoiceId },
      { $set: { billingStatus: 'Unbilled', invoiceId: '' } }
    ).catch(() => {});

    return NextResponse.json(
      {
        success: true,
        message: `Laboratory invoice ${invoice.invoiceId} voided and removed`,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error('[API Lab Invoice [id] DELETE Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error deleting lab invoice' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

