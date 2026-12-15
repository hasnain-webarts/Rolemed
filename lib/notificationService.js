import connectDB from '@/db/connectDB';
import Notification from '@/models/Notification';
import nodemailer from 'nodemailer';
import { generateLabReportPdf } from '@/lib/labReportPdf';
import { formatReferringDoctor } from '@/lib/labCatalogUtils';

/**
 * Pakistani E.164 Mobile Number Normalization for WhatsApp Delivery
 * Converts "03001234567", "0300-1234567", "+92 300 1234567" into "+923001234567"
 * @param {string} phone
 * @returns {string|null} E.164 formatted string or null if invalid
 */
export function formatPakistaniWhatsAppNumber(phone) {
  if (!phone || typeof phone !== 'string') return null;
  let digits = phone.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0092')) {
    digits = digits.slice(4);
  } else if (digits.startsWith('92') && digits.length >= 11) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  // Authentic Pakistani mobile codes always start with 3 (e.g. 300, 301, 321, 333, 345, 315) and are 10 digits
  if (digits.startsWith('3') && digits.length === 10) {
    return `+92${digits}`;
  }

  return null;
}

/**
 * Hospital Email Layout Wrapper
 */
function wrapEmailHtml(title, bodyHtml, footerNote = '') {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 20px; color: #0f172a; }
    .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
    .header { background: #0284c7; padding: 24px; color: #ffffff; text-align: left; }
    .header h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.5px; }
    .header p { margin: 4px 0 0; font-size: 12px; opacity: 0.9; }
    .content { padding: 28px 24px; font-size: 14px; line-height: 1.6; color: #334155; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 700; text-transform: uppercase; }
    .badge-blue { background: #e0f2fe; color: #0369a1; }
    .badge-green { background: #dcfce7; color: #15803d; }
    .badge-amber { background: #fef3c7; color: #b45309; }
    .badge-purple { background: #f3e8ff; color: #7e22ce; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 18px 0; }
    .footer { background: #f1f5f9; padding: 16px 24px; font-size: 11px; color: #64748b; text-align: center; border-top: 1px solid #e2e8f0; }
    .button { display: inline-block; background: #0284c7; color: #ffffff !important; padding: 10px 20px; border-radius: 8px; font-weight: 600; text-decoration: none; font-size: 13px; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header" style="background: #0284c7; padding: 24px; color: #ffffff; text-align: left;">
      <h1 style="margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.5px; color: #ffffff;">🩺 RoleMed Healthcare System</h1>
      <p style="margin: 4px 0 0; font-size: 12px; color: #e0f2fe;">Automated Hospital Communication Service</p>
    </div>
    <div class="content">
      ${bodyHtml}
    </div>
    <div class="footer">
      <p style="margin: 0 0 4px;">RoleMed RB-HMS • Hospital Management & Clinical Operations</p>
      <p style="margin: 0;">${footerNote || 'This is an automated operational notification. Please do not reply directly to this message.'}</p>
    </div>
  </div>
</body>
</html>
  `.trim();
}

/**
 * Builds standard content for clinical hospital notifications
 */
export function generateNotificationContent(type, data = {}) {
  switch (type) {
    case 'PATIENT_REGISTRATION': {
      const patientId = data.patientId || 'PAT-000';
      const name = data.name || 'Valued Patient';
      const title = `Welcome to RoleMed Hospital — Patient ID: ${patientId}`;
      const message = `Dear ${name}, welcome to RoleMed Hospital. Your registered Master Patient Index ID is ${patientId}. Please present this ID for OPD appointments, prescriptions, and diagnostic labs.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-blue">New Patient Registration</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Welcome to RoleMed Hospital</h2>
          <p>Dear <strong>${name}</strong>,</p>
          <p>Your electronic medical record profile has been successfully registered in our clinical management system.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Master Patient Index (MPI) ID:</strong> <span style="font-family: monospace; font-size: 15px; color: #0284c7; font-weight: bold;">${patientId}</span></p>
            ${data.cnic ? `<p style="margin: 0 0 6px;"><strong>CNIC / Identity:</strong> ${data.cnic}</p>` : ''}
            ${data.bloodGroup ? `<p style="margin: 0 0 6px;"><strong>Blood Group:</strong> ${data.bloodGroup}</p>` : ''}
            <p style="margin: 0;"><strong>Registered Phone:</strong> ${data.phone || 'N/A'}</p>
          </div>
          <p style="font-size: 12px; color: #64748b;">Please quote your <strong>Patient ID (${patientId})</strong> when visiting our reception counters, OPD clinics, or pharmacy.</p>
        `
      );
      return { title, message, html };
    }

    case 'APPOINTMENT_CONFIRMATION': {
      const aptId = data.appointmentId || 'APT-000';
      const patientName = data.patientName || 'Patient';
      const doctorName = data.doctorName || 'Attending Specialist';
      const date = data.date || 'Scheduled Date';
      const time = data.time || 'Scheduled Time';
      const title = `Consultation Booked: ${aptId} with ${doctorName}`;
      const message = `Dear ${patientName}, your appointment (${aptId}) with ${doctorName} is confirmed for ${date} at ${time}. Sequential OPD Token has been allocated. Please arrive 15 minutes before your time slot.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-green">OPD Consultation Confirmed</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Clinical Appointment Scheduled</h2>
          <p>Dear <strong>${patientName}</strong>,</p>
          <p>Your outpatient consultation has been scheduled with our specialist.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Appointment ID:</strong> <span style="font-family: monospace; color: #0284c7; font-weight: bold;">${aptId}</span></p>
            <p style="margin: 0 0 6px;"><strong>Attending Doctor:</strong> ${doctorName}</p>
            <p style="margin: 0 0 6px;"><strong>Date:</strong> ${date}</p>
            <p style="margin: 0 0 6px;"><strong>Consultation Slot:</strong> ${time}</p>
            ${data.reason ? `<p style="margin: 0;"><strong>Reason for Visit:</strong> ${data.reason}</p>` : ''}
          </div>
          <p style="font-size: 12px; color: #64748b;">Please check in at the reception desk 15 minutes prior to your allocated time.</p>
        `
      );
      return { title, message, html };
    }

    case 'APPOINTMENT_RESCHEDULED': {
      const aptId = data.appointmentId || 'APT-000';
      const patientName = data.patientName || 'Patient';
      const doctorName = data.doctorName || 'Doctor';
      const title = `Schedule Update: Appointment ${aptId} Requires Rescheduling`;
      const message = `Dear ${patientName}, your appointment ${aptId} with ${doctorName} on ${data.date || 'the scheduled date'} requires rescheduling due to a doctor schedule adjustment. Please contact the RoleMed reception desk to choose a new time slot.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-amber">Action Required: Reschedule Notice</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Appointment Reschedule Notice</h2>
          <p>Dear <strong>${patientName}</strong>,</p>
          <p>Due to clinical scheduling adjustments for <strong>${doctorName}</strong>, your appointment (<strong>${aptId}</strong>) on <strong>${data.date}</strong> has been flagged for rescheduling.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Appointment ID:</strong> ${aptId}</p>
            <p style="margin: 0 0 6px;"><strong>Doctor:</strong> ${doctorName}</p>
            <p style="margin: 0;"><strong>Status:</strong> Reschedule Required</p>
          </div>
          <p>Please call our reception helpline or visit the hospital reception desk to select an alternative date and time.</p>
        `
      );
      return { title, message, html };
    }

    case 'LAB_ORDER_CONFIRMED': {
      const invoiceId = data.invoiceId || 'LAB-INV';
      const orderIdsList = Array.isArray(data.orderIds)
        ? data.orderIds.filter(Boolean).join(', ')
        : String(data.orderIds || data.orderId || 'REQ-LAB');
      const patientName = data.patientName || 'Valued Patient';
      const testsList = (Array.isArray(data.tests) ? data.tests : [])
        .map((t) => (typeof t === 'string' ? { testName: t, price: null } : t))
        .filter((t) => t?.testName);
      const testNamesText = testsList.map((t) => t.testName).join(', ') || 'Diagnostic Investigation';
      const totalAmount = Number(data.totalAmount || 0);
      const paidAmount = Number(data.paidAmount || 0);
      const balanceDue = Number(data.balanceDue || 0);
      const paymentStatus = data.paymentStatus || 'Paid';
      const paymentMethod = data.paymentMethod || 'Cash';
      const isSettled = paymentStatus === 'Paid' || paymentStatus === 'Waived' || balanceDue <= 0;

      const title = `Diagnostic Lab Order Confirmed — ${invoiceId} (${orderIdsList})`;
      const message = `Dear ${patientName}, your diagnostic lab order (${orderIdsList}, Invoice ${invoiceId}) for ${testNamesText} has been registered. Total: Rs. ${totalAmount.toLocaleString()}, Paid: Rs. ${paidAmount.toLocaleString()}, Balance: Rs. ${balanceDue.toLocaleString()} (${paymentStatus}). Your official report will be sent once analysis is completed.`;

      const testsRowsHtml =
        testsList.length > 0
          ? `
            <table style="width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 12px;">
              <thead>
                <tr style="background: #e2e8f0; text-align: left; color: #334155;">
                  <th style="padding: 7px 8px; border: 1px solid #cbd5e1;">Diagnostic Examination</th>
                  <th style="padding: 7px 8px; border: 1px solid #cbd5e1; text-align: right;">Fee (PKR)</th>
                </tr>
              </thead>
              <tbody>
                ${testsList
                  .map(
                    (t) => `
                      <tr>
                        <td style="padding: 6px 8px; border: 1px solid #e2e8f0; color: #0f172a; font-weight: 600;">${t.testName}</td>
                        <td style="padding: 6px 8px; border: 1px solid #e2e8f0; text-align: right; color: #334155;">${t.price !== null && t.price !== undefined ? `Rs. ${Number(t.price).toLocaleString()}` : '—'}</td>
                      </tr>
                    `
                  )
                  .join('')}
              </tbody>
            </table>
          `
          : '';

      const html = wrapEmailHtml(
        title,
        `
          <span class="badge ${isSettled ? 'badge-green' : 'badge-amber'}">Diagnostic Order &amp; Receipt (${paymentStatus})</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Diagnostic Test Booking Confirmed</h2>
          <p>Dear <strong>${patientName}</strong>,</p>
          <p>Your diagnostic laboratory booking has been logged in our clinical processing queue.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Invoice Reference:</strong> <span style="font-family: monospace; color: #0284c7; font-weight: bold;">${invoiceId}</span></p>
            <p style="margin: 0 0 6px;"><strong>Lab Order ID(s):</strong> <span style="font-family: monospace; font-weight: bold; color: #0f172a;">${orderIdsList}</span></p>
            ${testsRowsHtml}
            <p style="margin: 8px 0 4px;"><strong>Total Bill:</strong> Rs. ${totalAmount.toLocaleString()}</p>
            <p style="margin: 0 0 4px;"><strong>Amount Paid (${paymentMethod}):</strong> Rs. ${paidAmount.toLocaleString()}</p>
            <p style="margin: 0 0 4px;"><strong>Balance Due:</strong> <strong style="color: ${balanceDue > 0 ? '#b45309' : '#15803d'};">Rs. ${balanceDue.toLocaleString()}</strong></p>
            <p style="margin: 0;"><strong>Payment Status:</strong> ${paymentStatus}</p>
          </div>
          <p style="font-size: 12px; color: #64748b;">
            ${isSettled ? 'Your official diagnostic test report will be automatically emailed to this address as soon as laboratory analysis and verification are completed.' : 'Once your test analysis is completed and any remaining balance is settled at the lab counter, your official diagnostic report will be released.'}
          </p>
        `
      );
      return { title, message, html };
    }

    case 'LAB_REPORT_READY': {
      const orderId = data.orderId || 'LAB-000';
      const patientName = data.patientName || 'Patient';
      const testName = data.testName || 'Diagnostic Test';
      const reportList =
        Array.isArray(data.reports) && data.reports.length > 0
          ? data.reports
          : [
              {
                orderId,
                testName,
                specimenType: data.specimenType || '',
                doctorName: data.doctorName || '',
                date: data.date || '',
                processedBy: data.processedBy || '',
                findings: data.findings || '',
                criticalAlert: Boolean(data.criticalAlert),
                metricRows: Array.isArray(data.metricRows) ? data.metricRows : [],
                resultMetrics: data.resultMetrics || {},
              },
            ];

      const orderIdList = reportList.map((r) => r.orderId).filter(Boolean).join(', ') || orderId;
      const testNamesList = reportList.map((r) => r.testName).filter(Boolean).join(', ') || testName;
      const title =
        reportList.length > 1
          ? `Official Diagnostic Lab Reports Verified (${reportList.length} Tests — ${orderIdList})`
          : `Diagnostic Lab Report Verified: Order ${orderId}`;

      const hasCriticalAlert = reportList.some((r) => Boolean(r.criticalAlert));
      const primaryDoctorRaw = data.doctorName || reportList[0]?.doctorName || '';
      const referringDoctor = primaryDoctorRaw ? formatReferringDoctor(primaryDoctorRaw) : '';
      const reportDate = data.date || reportList[0]?.date || '';
      const verifiedBy = data.processedBy || reportList[0]?.processedBy || '';

      const message = `RoleMed Healthcare System: Dear ${patientName}, your verified diagnostic lab report for ${testNamesList} (Order: ${orderIdList}) has been released (${data.invoiceId ? `Invoice ${data.invoiceId}, ` : ''}Paid & Settled).${hasCriticalAlert ? ' CRITICAL CLINICAL ALERT: Immediate physician review recommended.' : ''} Please review the attached official hospital letterhead PDF report.`;

      const criticalAlertHtml = hasCriticalAlert
        ? `<div style="background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 10px 14px; border-radius: 8px; font-size: 12px; font-weight: 700; margin: 12px 0;">⚠️ CRITICAL CLINICAL ALERT: Abnormal or urgent findings flagged in your report. Please consult your physician promptly.</div>`
        : '';

      const testsSummaryHtml =
        reportList.length > 1
          ? `<ul style="margin: 6px 0 10px; padding-left: 18px; color: #0f172a; font-size: 13px;">
              ${reportList
                .map(
                  (r) =>
                    `<li style="margin-bottom: 4px;"><strong>${r.testName || testName}</strong> <span style="font-family: monospace; color: #0284c7;">(${r.orderId || orderId})</span></li>`
                )
                .join('')}
            </ul>`
          : `<p style="margin: 0 0 6px;"><strong>Test Performed:</strong> ${testNamesList}</p>`;

      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-green">Fee Settled • Official PDF Report Attached</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Diagnostic Lab Results Ready</h2>
          <p>Dear <strong>${patientName}</strong>,</p>
          <p>Your laboratory examination has been analyzed, medically verified, and officially released. Your signed <strong>RoleMed Healthcare System</strong> letterhead report is attached to this email as a <strong>PDF document</strong>.</p>
          ${criticalAlertHtml}
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Order ID(s):</strong> <span style="font-family: monospace; color: #0284c7; font-weight: bold;">${orderIdList}</span></p>
            ${reportList.length > 1 ? `<p style="margin: 0 0 4px;"><strong>Tests Included (${reportList.length}):</strong></p>` : ''}
            ${testsSummaryHtml}
            <p style="margin: 0 0 6px;"><strong>Billing Verification:</strong> <span style="color: #15803d; font-weight: bold;">Paid &amp; Settled</span>${data.invoiceId ? ` • <span style="font-family: monospace; color: #475569;">Invoice: ${data.invoiceId}</span>` : ''}</p>
            ${referringDoctor ? `<p style="margin: 0 0 6px;"><strong>Referring Physician:</strong> ${referringDoctor}</p>` : ''}
            ${reportDate ? `<p style="margin: 0 0 6px;"><strong>Report Date:</strong> ${reportDate}</p>` : ''}
            ${verifiedBy ? `<p style="margin: 0;"><strong>Verified By:</strong> ${verifiedBy}</p>` : ''}
          </div>
          <p style="font-size: 12px; color: #64748b;">Please open the attached PDF file to view full diagnostic parameters, normal reference ranges, and pathologist findings, or present this report at the laboratory desk for a stamped hard copy.</p>
        `
      );
      return { title, message, html };
    }

    case 'LAB_PAYMENT_PENDING': {
      const orderId = data.orderId || 'LAB-000';
      const patientName = data.patientName || 'Patient';
      const testName = data.testName || 'Diagnostic Test';
      const numericDue = Number(data.amountDue);
      const amountDue =
        data.amountDue !== undefined && data.amountDue !== null && Number.isFinite(numericDue) && numericDue > 0
          ? `Rs. ${numericDue.toLocaleString()}`
          : 'Pending Fee (Confirm at Lab Counter)';
      const invoiceStatus = data.invoiceStatus || 'Unpaid';
      const hasAdvanceBreakdown = Number(data.advancePaid) > 0 && Number(data.totalBill) > 0;
      const relatedOrdersHtml =
        Array.isArray(data.relatedOrderIds) && data.relatedOrderIds.length > 1
          ? `<p style="margin: 0 0 6px;"><strong>Included Orders${data.consultationId ? ` (${data.consultationId})` : ''}:</strong> ${data.relatedOrderIds.join(', ')}</p>`
          : '';
      const totalAdvanceHtml = hasAdvanceBreakdown
        ? `<p style="margin: 0 0 6px;"><strong>Total Bill:</strong> Rs. ${Number(data.totalBill).toLocaleString()} (Advance Paid: Rs. ${Number(data.advancePaid).toLocaleString()})</p>`
        : '';
      const title = `Lab Results Completed — Billing Settlement Required (Order ${orderId})`;
      const message = `Dear ${patientName}, your diagnostic lab test for "${testName}" (Order: ${orderId}) has been analyzed and completed. Please settle the pending invoice (${amountDue}) at the hospital billing desk to access and release your official diagnostic report.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-amber">Billing Settlement Pending</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Diagnostic Results Ready — Payment Required</h2>
          <p>Dear <strong>${patientName}</strong>,</p>
          <p>Your laboratory examination for <strong>${testName}</strong> (Order <strong>${orderId}</strong>) has been completed by our laboratory technologists.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Diagnostic Test:</strong> ${testName}</p>
            <p style="margin: 0 0 6px;"><strong>Order ID:</strong> ${orderId}</p>
            ${relatedOrdersHtml}
            ${totalAdvanceHtml}
            <p style="margin: 0 0 6px;"><strong>Outstanding Balance:</strong> <strong style="color: #b45309;">${amountDue}</strong></p>
            <p style="margin: 0;"><strong>Invoice Status:</strong> ${invoiceStatus}</p>
          </div>
          <p>As per hospital policy, official diagnostic reports are released upon invoice payment settlement. Please visit the laboratory billing cashier to complete payment.</p>
        `
      );
      return { title, message, html };
    }

    case 'INPATIENT_ADMISSION': {
      const admId = data.admissionId || 'ADM-000';
      const patientName = data.patientName || 'Patient';
      const ward = data.ward || 'General Ward';
      const bedNumber = data.bedNumber || 'Bed';
      const doctorName = data.doctorName || 'Attending Physician';
      const title = `Inpatient Admission Confirmed: ${patientName} (${ward} - Bed ${bedNumber})`;
      const message = `Inpatient admission confirmed for ${patientName} (Admission: ${admId}). Allocated Ward: ${ward}, Bed Number: ${bedNumber}. Attending Physician: ${doctorName}. Diagnosis: ${data.admittingDiagnosis || 'Clinical Stabilization'}.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-purple">Inpatient Ward Intake</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Inpatient Admission Confirmation</h2>
          <p>Inpatient admission details for <strong>${patientName}</strong>:</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Admission ID:</strong> <span style="font-family: monospace; color: #0284c7; font-weight: bold;">${admId}</span></p>
            <p style="margin: 0 0 6px;"><strong>Target Ward:</strong> ${ward}</p>
            <p style="margin: 0 0 6px;"><strong>Allocated Bed Number:</strong> <span style="font-weight: bold; color: #7e22ce;">${bedNumber}</span></p>
            <p style="margin: 0 0 6px;"><strong>Attending Physician:</strong> ${doctorName}</p>
            <p style="margin: 0;"><strong>Admitting Diagnosis:</strong> ${data.admittingDiagnosis || 'Clinical Observation'}</p>
          </div>
        `
      );
      return { title, message, html };
    }

    case 'INPATIENT_DISCHARGE': {
      const admId = data.admissionId || 'ADM-000';
      const patientName = data.patientName || 'Patient';
      const title = `Inpatient Discharge Summary: ${patientName} (${admId})`;
      const message = `Discharge completed for ${patientName} (${data.patientId || ''}) from ${data.ward || 'Ward'} (Bed ${data.bedNumber || ''}). Bed has been sanitized and reverted to Operational status.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-blue">Discharge Summary</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Patient Discharge Completed</h2>
          <p>Discharge record for <strong>${patientName}</strong>:</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Admission Reference:</strong> ${admId}</p>
            <p style="margin: 0 0 6px;"><strong>Discharged From:</strong> ${data.ward} (Bed ${data.bedNumber})</p>
            <p style="margin: 0;"><strong>Discharge Date:</strong> ${new Date().toLocaleDateString()}</p>
          </div>
          <p>Please adhere to prescribed follow-up instructions and post-discharge medications.</p>
        `
      );
      return { title, message, html };
    }

    case 'STAFF_CREDENTIALS': {
      const name = data.name || 'Medical Staff';
      const role = data.role || 'Staff';
      const email = data.email || '';
      const tempPassword = data.tempPassword || 'RoleMed2026!';
      const title = `RoleMed Clinical Portal Access: Account Credentials for ${name}`;
      const message = `Welcome to RoleMed Medical Staff, ${name}. Your staff account (${role}) has been provisioned. Login Email: ${email}, Temporary Password: ${tempPassword}. Please login at /login and update your password immediately.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-blue">Staff Onboarding &amp; Credentials</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Welcome to RoleMed Healthcare</h2>
          <p>Dear <strong>${name}</strong>,</p>
          <p>Your institutional user account has been provisioned by the Hospital Administration.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Staff Role:</strong> <span style="text-transform: capitalize; font-weight: bold;">${role}</span></p>
            ${data.department ? `<p style="margin: 0 0 6px;"><strong>Department:</strong> ${data.department}</p>` : ''}
            <p style="margin: 0 0 6px;"><strong>Login Email:</strong> <span style="font-family: monospace; font-weight: bold;">${email}</span></p>
            <p style="margin: 0 0 6px;"><strong>Temporary Password:</strong> <span style="font-family: monospace; background: #e2e8f0; padding: 2px 6px; border-radius: 4px; font-weight: bold;">${tempPassword}</span></p>
            ${data.employeeId ? `<p style="margin: 0;"><strong>Employee ID:</strong> ${data.employeeId}</p>` : ''}
          </div>
          <p style="color: #b45309; font-size: 12px;"><strong>Security Advisory:</strong> For patient safety and HIPAA/audit compliance, you must change your temporary password immediately upon your first sign-in.</p>
        `
      );
      return { title, message, html };
    }

    case 'LEAVE_STATUS_UPDATE': {
      const doctorName = data.doctorName || 'Doctor';
      const status = data.status || 'Reviewed';
      const isApproved = status.toLowerCase() === 'approved';
      const title = `Doctor Leave Request ${status}: ${data.startDate} to ${data.endDate}`;
      const message = `Dr. ${doctorName}, your leave request for ${data.startDate} to ${data.endDate} has been marked as "${status}". ${data.reviewNote ? `Admin remarks: ${data.reviewNote}.` : ''} ${data.conflictCount ? `Note: ${data.conflictCount} conflicting appointment(s) were flagged for rescheduling.` : ''}`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge ${isApproved ? 'badge-green' : 'badge-amber'}">Leave Request ${status}</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Leave Application Status Update</h2>
          <p>Dear <strong>Dr. ${doctorName}</strong>,</p>
          <p>Your hospital leave request has been reviewed by the Chief Medical Administrator.</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Leave Period:</strong> ${data.startDate} to ${data.endDate}</p>
            <p style="margin: 0 0 6px;"><strong>Status:</strong> <strong style="color: ${isApproved ? '#15803d' : '#b45309'};">${status}</strong></p>
            ${data.reason ? `<p style="margin: 0 0 6px;"><strong>Applied Reason:</strong> ${data.reason}</p>` : ''}
            ${data.reviewNote ? `<p style="margin: 0 0 6px;"><strong>Admin Review Note:</strong> ${data.reviewNote}</p>` : ''}
            ${data.conflictCount ? `<p style="margin: 0; color: #b45309;"><strong>Conflicting OPD Appointments Flagged:</strong> ${data.conflictCount}</p>` : ''}
          </div>
        `
      );
      return { title, message, html };
    }

    case 'EQUIPMENT_MAINTENANCE_DUE': {
      const assetId = data.assetId || 'EQP-000';
      const title = `Biomedical Alert: Maintenance Due for ${assetId} (${data.name || 'Medical Machine'})`;
      const message = `Biomedical machinery ${data.name || ''} [${assetId}] in ${data.department || 'Ward'} (${data.locationRoom || ''}) has reached its maintenance service threshold. Scheduled Date: ${data.dueDate || 'Immediate'}.`;
      const html = wrapEmailHtml(
        title,
        `
          <span class="badge badge-amber">Biomedical Engineering Alert</span>
          <h2 style="font-size: 18px; margin: 12px 0 8px; color: #0f172a;">Scheduled Equipment Maintenance Due</h2>
          <p>Biomedical asset maintenance notification:</p>
          <div class="card">
            <p style="margin: 0 0 6px;"><strong>Asset ID:</strong> <span style="font-family: monospace; font-weight: bold;">${assetId}</span></p>
            <p style="margin: 0 0 6px;"><strong>Equipment Name:</strong> ${data.name}</p>
            <p style="margin: 0 0 6px;"><strong>Department / Room:</strong> ${data.department} (${data.locationRoom || 'Main Bay'})</p>
            <p style="margin: 0 0 6px;"><strong>Assigned Engineer:</strong> ${data.assignedTechnician || 'Biomedical Lead'}</p>
            <p style="margin: 0;"><strong>Scheduled Due Date:</strong> ${data.dueDate || 'Immediate'}</p>
          </div>
          <p style="font-size: 12px; color: #64748b;">Please log the completed calibration or service in the Admin Equipment Fleet panel.</p>
        `
      );
      return { title, message, html };
    }

    default: {
      const title = data.title || 'RoleMed Hospital Notification';
      const message = data.message || 'You have received a clinical notification from RoleMed Hospital.';
      const html = wrapEmailHtml(title, `<p>${message}</p>`);
      return { title, message, html };
    }
  }
}

/**
 * Checks whether outbound SMTP email transport credentials are fully configured
 */
export function isSmtpConfigured() {
  const service = process.env.SMTP_SERVICE;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  return Boolean((service || host) && user && pass);
}

/**
 * Creates and returns configured Nodemailer transport
 */
export function getEmailTransporter() {
  const service = process.env.SMTP_SERVICE;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);

  if (service) {
    return nodemailer.createTransport({
      service,
      auth: { user, pass },
    });
  }

  if (host) {
    const isSecure = process.env.SMTP_SECURE === 'true' || port === 465;
    return nodemailer.createTransport({
      host,
      port,
      secure: isSecure,
      auth: { user, pass },
      tls: {
        rejectUnauthorized: process.env.SMTP_IGNORE_TLS !== 'true',
      },
    });
  }

  return null;
}

/**
 * Dispatches an email via configured SMTP transport or falls back to simulated development outbox
 */
export async function sendEmailDelivery({ to, subject, html, text, attachments = [] }) {
  if (!to) {
    return { status: 'skipped', details: 'No recipient email provided' };
  }

  const user = process.env.SMTP_USER;
  const from = process.env.SMTP_FROM || (user ? `"RoleMed Healthcare" <${user}>` : '"RoleMed Healthcare" <notifications@rolemed.org>');
  const normalizedAttachments = Array.isArray(attachments) ? attachments.filter(Boolean) : [];

  if (isSmtpConfigured()) {
    try {
      const transporter = getEmailTransporter();
      if (!transporter) {
        throw new Error('Transporter initialization failed.');
      }

      const info = await transporter.sendMail({
        from,
        to,
        subject,
        text,
        html,
        ...(normalizedAttachments.length > 0 ? { attachments: normalizedAttachments } : {}),
      });

      console.log(`[NotificationService Email] Live email delivered to ${to} (MessageId: ${info.messageId})`);
      return { status: 'sent', details: `SMTP messageId: ${info.messageId}` };
    } catch (err) {
      console.error('[NotificationService Email Error]:', err.message);
      return { status: 'failed', details: `SMTP Error: ${err.message}` };
    }
  }

  // Development / Sandbox Simulated Mode
  const attSummary =
    normalizedAttachments.length > 0
      ? ` [Attachments: ${normalizedAttachments.map((a) => `${a.filename || 'file'} (${a.content?.length || 0} bytes)`).join(', ')}]`
      : '';
  console.log(`[SIMULATED EMAIL OUTBOX] To: ${to} | Subject: "${subject}"${attSummary} (No SMTP configured)`);
  return {
    status: 'simulated',
    details: `Simulated dispatch: SMTP credentials (SMTP_USER/SMTP_PASS) are not configured in .env.local${attSummary}`,
  };
}

/**
 * Dispatches a WhatsApp message (and optional direct PDF document upload via Meta WhatsApp Cloud API)
 * or falls back to Twilio text / simulated development sandbox.
 */
export async function sendWhatsAppDelivery({ phone, text, document = null }) {
  const e164 = formatPakistaniWhatsAppNumber(phone);
  if (!e164) {
    return { status: 'skipped', details: 'Invalid Pakistani mobile number for WhatsApp' };
  }

  const metaToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const metaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const metaVersion = process.env.WHATSAPP_API_VERSION || 'v21.0';

  if (metaToken && metaPhoneId) {
    try {
      const toDigits = e164.replace(/^\+/, '');
      const baseUrl = `https://graph.facebook.com/${metaVersion}/${metaPhoneId}`;

      if (document?.buffer) {
        const formData = new FormData();
        formData.append('messaging_product', 'whatsapp');
        formData.append('type', document.contentType || 'application/pdf');
        const pdfBlob = new Blob([document.buffer], {
          type: document.contentType || 'application/pdf',
        });
        formData.append('file', pdfBlob, document.filename || 'RoleMed-Lab-Report.pdf');

        const uploadRes = await fetch(`${baseUrl}/media`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${metaToken}` },
          body: formData,
        });
        const uploadJson = await uploadRes.json();
        if (!uploadRes.ok || !uploadJson.id) {
          return {
            status: 'failed',
            details: uploadJson?.error?.message || 'WhatsApp media upload failure',
          };
        }

        const msgRes = await fetch(`${baseUrl}/messages`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: toDigits,
            type: 'document',
            document: {
              id: uploadJson.id,
              filename: document.filename || 'RoleMed-Lab-Report.pdf',
              caption: String(text || '').slice(0, 1024),
            },
          }),
        });
        const msgJson = await msgRes.json();
        if (!msgRes.ok) {
          return {
            status: 'failed',
            details: msgJson?.error?.message || 'WhatsApp document send failure',
          };
        }
        return {
          status: 'sent',
          details: `Meta WhatsApp document ID: ${msgJson?.messages?.[0]?.id || uploadJson.id}`,
        };
      }

      const textRes = await fetch(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${metaToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: toDigits,
          type: 'text',
          text: { body: String(text || '') },
        }),
      });
      const textJson = await textRes.json();
      if (!textRes.ok) {
        return {
          status: 'failed',
          details: textJson?.error?.message || 'WhatsApp message send failure',
        };
      }
      return {
        status: 'sent',
        details: `Meta WhatsApp message ID: ${textJson?.messages?.[0]?.id || 'ok'}`,
      };
    } catch (err) {
      console.error('[NotificationService Meta WhatsApp Error]:', err.message);
      return { status: 'failed', details: err.message };
    }
  }

  const twilioSid = process.env.TWILIO_ACCOUNT_SID;
  const twilioToken = process.env.TWILIO_AUTH_TOKEN;
  const twilioFrom = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886';

  if (twilioSid && twilioToken) {
    try {
      const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`;
      const params = new URLSearchParams();
      params.append('From', twilioFrom);
      params.append('To', `whatsapp:${e164}`);
      params.append('Body', text);

      const authHeader = 'Basic ' + Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const json = await res.json();
      if (!res.ok) {
        return { status: 'failed', details: json.message || 'Twilio delivery failure' };
      }
      return { status: 'sent', details: `Twilio SID: ${json.sid}` };
    } catch (err) {
      console.error('[NotificationService WhatsApp Error]:', err.message);
      return { status: 'failed', details: err.message };
    }
  }

  // Development / Sandbox Simulated Mode
  const pdfNote = document?.filename
    ? ` [PDF: ${document.filename} (${document.buffer?.length || 0} bytes)]`
    : '';
  console.log(`[SIMULATED WHATSAPP OUTBOX] To: ${e164} | Body: "${text.slice(0, 100)}..."${pdfNote}`);
  return {
    status: 'simulated',
    details: `Simulated dispatch to ${e164} (WhatsApp gateway not configured)${pdfNote}`,
  };
}

/**
 * Master Dispatch Notification Entry Point
 * Dispatches to Email, WhatsApp, and In-App channels in parallel and awaits delivery settlement before saving.
 * Guarantees that failures in third-party delivery do NOT throw or block calling routes.
 *
 * @param {Object} options
 * @param {string} options.recipientId - e.g. "PAT-001", "DOC-102", "admin"
 * @param {string} options.recipientRole - "patient" | "doctor" | "admin" | "receptionist" | "pharmacist" | "lab-technician"
 * @param {string} options.recipientName - e.g. "Muhammad Ali"
 * @param {string} [options.recipientEmail] - e.g. "staff@rolemed.org"
 * @param {string} [options.recipientPhone] - e.g. "03001234567"
 * @param {string} options.type - One of the valid notification types
 * @param {Object} [options.data] - Data payload for template rendering
 * @param {Array<string>} [options.channels] - ['email', 'whatsapp', 'in_app']
 * @param {Object} [options.metadata] - Extra entity metadata
 * @returns {Promise<Object>} Created Notification record
 */
export async function dispatchNotification({
  recipientId,
  recipientRole = 'patient',
  recipientName = 'Patient',
  recipientEmail = '',
  recipientPhone = '',
  type,
  data = {},
  channels = ['email', 'whatsapp', 'in_app'],
  metadata = {},
}) {
  try {
    await connectDB();

    const { title, message, html } = generateNotificationContent(type, data);
    const notificationId = await Notification.generateNextNotificationId();

    let labPdfDoc = null;
    if (
      type === 'LAB_REPORT_READY' &&
      (channels.includes('email') || channels.includes('whatsapp'))
    ) {
      try {
        labPdfDoc = await generateLabReportPdf({
          ...data,
          patientId: data.patientId || recipientId,
          patientName: data.patientName || recipientName,
        });
      } catch (pdfErr) {
        console.warn('[NotificationService PDF Warning]:', pdfErr.message);
      }
    }

    const emailAttachments = labPdfDoc
      ? [
          {
            filename: labPdfDoc.filename,
            content: labPdfDoc.buffer,
            contentType: labPdfDoc.contentType,
          },
        ]
      : [];

    const notification = new Notification({
      notificationId,
      recipientId: String(recipientId),
      recipientRole,
      recipientName,
      recipientEmail: recipientEmail ? String(recipientEmail).trim().toLowerCase() : '',
      recipientPhone: recipientPhone ? String(recipientPhone).trim() : '',
      type,
      title,
      message,
      html,
      channels,
      metadata: {
        ...metadata,
        ...data,
        ...(labPdfDoc
          ? {
              pdfAttachment: {
                filename: labPdfDoc.filename,
                byteLength: labPdfDoc.buffer.length,
              },
            }
          : {}),
      },
      deliveryStatus: {
        email: channels.includes('email') ? 'pending' : 'skipped',
        whatsapp: channels.includes('whatsapp') ? 'pending' : 'skipped',
        inApp: channels.includes('in_app') ? 'unread' : 'skipped',
      },
    });

    // Execute third-party external network dispatches in parallel
    const deliveryPromises = [];

    if (channels.includes('email') && notification.recipientEmail) {
      deliveryPromises.push(
        sendEmailDelivery({
          to: notification.recipientEmail,
          subject: title,
          html,
          text: message,
          attachments: emailAttachments,
        }).then((res) => {
          notification.deliveryStatus.email = res.status;
          if (res.status === 'failed' || res.status === 'simulated') {
            notification.errorDetails = res.details;
          }
        })
      );
    } else if (channels.includes('email')) {
      notification.deliveryStatus.email = 'skipped';
    }

    if (channels.includes('whatsapp') && notification.recipientPhone) {
      deliveryPromises.push(
        sendWhatsAppDelivery({
          phone: notification.recipientPhone,
          text: message,
          document: labPdfDoc,
        }).then((res) => {
          notification.deliveryStatus.whatsapp = res.status;
          if (res.status === 'failed' && !notification.errorDetails) {
            notification.errorDetails = res.details;
          }
        })
      );
    } else if (channels.includes('whatsapp')) {
      notification.deliveryStatus.whatsapp = 'skipped';
    }

    // Await with Promise.allSettled so no network throw stops database insertion
    await Promise.allSettled(deliveryPromises);

    await notification.save();
    return notification;
  } catch (error) {
    console.error('[NotificationService Master Dispatch Error]:', error);
    // Never rethrow to protect clinical transaction integrity
    return null;
  }
}

