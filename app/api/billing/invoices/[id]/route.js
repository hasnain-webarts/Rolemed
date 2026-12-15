import { NextResponse } from 'next/server';
import connectDB from '@/db/connectDB';
import { authenticateRoute, handleApiError } from '@/lib/authGuard';
import HospitalInvoice from '@/models/HospitalInvoice';
import Prescription from '@/models/Prescription';
import LabOrder from '@/models/LabOrder';
import AuditLog from '@/models/AuditLog';
import mongoose from 'mongoose';

/**
 * GET /api/billing/invoices/[id]
 * Retrieves full details for a single hospital invoice (by _id or invoiceId like INV-1001).
 */
export async function GET(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'doctor', 'receptionist', 'pharmacist', 'lab-technician']);
    if (auth instanceof NextResponse) return auth;

    const resolvedParams = await params;
    const { id } = resolvedParams;

    if (!id) {
      return NextResponse.json({ success: false, error: 'Invoice ID is required' }, { status: 400 });
    }

    await connectDB();

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { invoiceId: id.toUpperCase() }] }
      : { invoiceId: id.toUpperCase() };

    const invoice = await HospitalInvoice.findOne(query).lean();
    if (!invoice) {
      return NextResponse.json({ success: false, error: 'Invoice not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      invoice,
    });
  } catch (error) {
    console.error('[API Hospital Invoice [id] GET Error]:', error);
    return NextResponse.json({ success: false, error: 'Failed to retrieve invoice' }, { status: 500 });
  }
}

/**
 * PATCH /api/billing/invoices/[id]
 * Updates payment status (e.g. marking Unpaid invoice as Paid, or Waived) with cashier tracking.
 */
export async function PATCH(req, { params }) {
  try {
    const auth = await authenticateRoute(req, ['admin', 'receptionist']);
    if (auth instanceof NextResponse) return auth;

    const resolvedParams = await params;
    const { id } = resolvedParams;
    const body = await req.json();

    if (!id) {
      return NextResponse.json({ success: false, error: 'Invoice ID is required' }, { status: 400 });
    }

    await connectDB();

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { invoiceId: id.toUpperCase() }] }
      : { invoiceId: id.toUpperCase() };

    const invoice = await HospitalInvoice.findOne(query);
    if (!invoice) {
      return NextResponse.json({ success: false, error: 'Invoice not found' }, { status: 404 });
    }

    const { paymentStatus, paymentMethod, notes } = body;
    const prevStatus = invoice.paymentStatus;

    if (paymentStatus && ['Paid', 'Unpaid', 'Partially Paid', 'Waived'].includes(paymentStatus)) {
      invoice.paymentStatus = paymentStatus;
      if (paymentStatus === 'Paid') {
        invoice.paidAmount = invoice.totalAmount;
        invoice.paidAt = new Date();
        invoice.collectedBy = auth.user?.name || invoice.collectedBy;
      } else if (paymentStatus === 'Unpaid' || paymentStatus === 'Waived') {
        invoice.paidAmount = 0;
        invoice.paidAt = null;
      }
    }

    if (paymentMethod) {
      invoice.paymentMethod = paymentMethod;
    }

    if (notes !== undefined) {
      invoice.notes = notes;
    }

    await invoice.save();

    // When transitioning to Paid, settle linked Prescription and LabOrder records
    if (invoice.paymentStatus === 'Paid' && prevStatus !== 'Paid' && Array.isArray(invoice.items)) {
      const rxRefs = invoice.items
        .filter((it) => it.referenceId && (it.itemType === 'Medication' || it.department === 'Pharmacy'))
        .map((it) => it.referenceId);
      if (rxRefs.length > 0 && typeof Prescription?.updateMany === 'function') {
        const objectIds = rxRefs.filter((r) => mongoose.Types.ObjectId.isValid(r));
        await Prescription.updateMany(
          {
            $or: [
              ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
              { prescriptionId: { $in: rxRefs } },
              { consultationId: { $in: rxRefs } },
            ],
          },
          { $set: { paymentStatus: 'Paid' } }
        ).catch(() => {});
      }

      const labRefs = invoice.items
        .filter((it) => it.referenceId && (it.itemType === 'Diagnostic Test' || it.department === 'Laboratory'))
        .map((it) => it.referenceId);
      if (labRefs.length > 0 && typeof LabOrder?.updateMany === 'function') {
        await LabOrder.updateMany(
          { orderId: { $in: labRefs } },
          { $set: { billingStatus: 'Paid', invoiceId: invoice.invoiceId } }
        ).catch(() => {});
      }
    }

    try {
      await AuditLog.create({
        action: 'BILLING',
        module: 'Billing',
        description: `Updated hospital invoice ${invoice.invoiceId} (${invoice.paymentStatus} via ${invoice.paymentMethod})`,
        user: auth.user?.name || 'Cashier',
        userRole: auth.user?.role || 'receptionist',
        ip: req.headers.get('x-forwarded-for') || '127.0.0.1',
      });
    } catch (auditErr) {
      console.warn('[API Hospital Invoice [id] Audit Warning]:', auditErr.message);
    }

    return NextResponse.json({
      success: true,
      message: `Invoice ${invoice.invoiceId} updated successfully`,
      invoice,
    });
  } catch (error) {
    return handleApiError(error, 'Failed to update invoice');
  }
}
