import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';

const mockSendMail = vi.fn(async () => ({ messageId: 'msg-pdf-001' }));
let savedNotifications = [];

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: mockSendMail,
    })),
  },
}));

vi.mock('@/db/connectDB', () => ({
  default: vi.fn(async () => {}),
}));

vi.mock('@/models/Notification', () => {
  class MockNotification {
    constructor(payload) {
      Object.assign(this, payload);
    }
    async save() {
      savedNotifications.push(this);
      return this;
    }
  }
  MockNotification.generateNextNotificationId = vi.fn(async () => 'NOTIF-901');
  return { default: MockNotification };
});

import {
  generateLabReportPdf,
  buildLabReportPdfFilename,
  sanitizePdfText,
} from '@/lib/labReportPdf';
import {
  sendEmailDelivery,
  sendWhatsAppDelivery,
  dispatchNotification,
} from '@/lib/notificationService';

describe('Hospital Letterhead PDF Lab Reports & Direct Attachments', () => {
  const envBackup = {};
  const fetchSpy = vi.spyOn(globalThis, 'fetch');

  beforeEach(() => {
    savedNotifications = [];
    vi.clearAllMocks();
    for (const key of [
      'SMTP_HOST',
      'SMTP_SERVICE',
      'SMTP_USER',
      'SMTP_PASS',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
    ]) {
      envBackup[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(envBackup)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it('sanitizes clinical glyphs for WinAnsi and builds clean report PDF filenames', () => {
    expect(sanitizePdfText('WBC ≤ 11.0 × 10^3/µL, Temp 98.6°F — Normal ⚠️')).toBe(
      'WBC <= 11.0 x 10^3/uL, Temp 98.6 degF - Normal '
    );
    expect(buildLabReportPdfFilename({ orderId: 'REQ-314', reports: [{ orderId: 'REQ-314' }] })).toBe(
      'RoleMed-Lab-Report-REQ-314.pdf'
    );
    expect(
      buildLabReportPdfFilename({
        invoiceId: 'LAB-INV-722',
        reports: [{ orderId: 'REQ-313' }, { orderId: 'REQ-314' }],
      })
    ).toBe('RoleMed-Lab-Report-LAB-INV-722.pdf');
  });

  it('generates a valid multi-page A4 hospital letterhead PDF with multiple tests & 25+ parameters', async () => {
    const manyMetrics = Array.from({ length: 28 }, (_, i) => ({
      name: `Parameter ${i + 1} (Clinically Verified)`,
      value: `${(i + 1) * 1.5} µIU/mL`,
      referenceRange: '≤ 45.0 µIU/mL',
    }));

    const pdf = await generateLabReportPdf({
      orderId: 'REQ-314, REQ-315',
      patientId: 'PAT-017',
      patientName: 'Muhammad Ahmed',
      patientDetails: {
        age: 34,
        gender: 'Male',
        bloodGroup: 'O+',
        phone: '03001234567',
      },
      invoiceId: 'LAB-INV-722',
      doctorName: 'Dr. Ayesha Siddiqui',
      date: '2026-12-09',
      processedBy: 'Zainab Bibi, Lab Technologist',
      reports: [
        {
          orderId: 'REQ-314',
          testName: 'Complete Blood Count (CBC) with ESR & Extended Panel',
          specimenType: 'Blood',
          doctorName: 'Dr. Ayesha Siddiqui',
          date: '2026-12-09',
          processedBy: 'Zainab Bibi, Lab Technologist',
          findings: 'Mild leukocytosis noted; follow-up recommended with physician.',
          criticalAlert: true,
          metricRows: manyMetrics,
        },
        {
          orderId: 'REQ-315',
          testName: 'Urine Routine Examination (Urine R/E)',
          specimenType: 'Urine',
          date: '2026-12-09',
          findings: 'Clear pale yellow urine; no cellular casts seen.',
          criticalAlert: false,
          metricRows: [
            { name: 'Specific Gravity', value: '1.015', referenceRange: '1.005 - 1.030' },
          ],
        },
      ],
    });

    expect(pdf.filename).toBe('RoleMed-Lab-Report-LAB-INV-722.pdf');
    expect(pdf.contentType).toBe('application/pdf');
    expect(Buffer.isBuffer(pdf.buffer)).toBe(true);
    expect(pdf.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const loaded = await PDFDocument.load(pdf.buffer);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(loaded.getTitle()).toContain('RoleMed Official Lab Report');
  });

  it('attaches PDF buffers directly to Nodemailer SMTP and Meta WhatsApp Cloud API (zero URL)', async () => {
    process.env.SMTP_HOST = 'smtp.rolemed.test';
    process.env.SMTP_USER = 'alerts@rolemed.test';
    process.env.SMTP_PASS = 'secret';

    process.env.WHATSAPP_ACCESS_TOKEN = 'meta-wa-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '9988776655';

    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'media-12345' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ messages: [{ id: 'wamid.xyz' }] }),
      });

    const samplePdf = await generateLabReportPdf({
      orderId: 'REQ-400',
      patientId: 'WALK-IN',
      patientName: 'Tariq Mehmood',
      testName: 'Fasting Blood Sugar (FBS)',
      metricRows: [{ name: 'Fasting Glucose', value: '95 mg/dL', referenceRange: '70 - 99 mg/dL' }],
      findings: 'Normal fasting glucose.',
    });

    const emailRes = await sendEmailDelivery({
      to: 'tariq@example.com',
      subject: 'Diagnostic Lab Report Verified: Order REQ-400',
      html: '<p>Attached PDF</p>',
      text: 'Attached PDF',
      attachments: [
        {
          filename: samplePdf.filename,
          content: samplePdf.buffer,
          contentType: samplePdf.contentType,
        },
      ],
    });

    expect(emailRes.status).toBe('sent');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const mailArgs = mockSendMail.mock.calls[0][0];
    expect(mailArgs.attachments).toHaveLength(1);
    expect(mailArgs.attachments[0].filename).toBe('RoleMed-Lab-Report-REQ-400.pdf');
    expect(Buffer.isBuffer(mailArgs.attachments[0].content)).toBe(true);

    const waRes = await sendWhatsAppDelivery({
      phone: '03001234567',
      text: 'Your official lab report PDF is attached.',
      document: samplePdf,
    });

    expect(waRes.status).toBe('sent');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://graph.facebook.com/v21.0/9988776655/media');
    expect(fetchSpy.mock.calls[0][1].body).toBeInstanceOf(FormData);
    expect(fetchSpy.mock.calls[1][0]).toBe('https://graph.facebook.com/v21.0/9988776655/messages');
    const waMsgPayload = JSON.parse(fetchSpy.mock.calls[1][1].body);
    expect(waMsgPayload.type).toBe('document');
    expect(waMsgPayload.document.id).toBe('media-12345');
    expect(waMsgPayload.document.filename).toBe('RoleMed-Lab-Report-REQ-400.pdf');
    expect(waMsgPayload.document.link).toBeUndefined();
  });

  it('dispatchNotification generates & attaches PDF for LAB_REPORT_READY without storing raw bytes in MongoDB', async () => {
    const notif = await dispatchNotification({
      recipientId: 'PAT-017',
      recipientRole: 'patient',
      recipientName: 'Muhammad Ahmed',
      recipientEmail: 'ahmed@hotmail.com',
      recipientPhone: '03009876543',
      type: 'LAB_REPORT_READY',
      data: {
        orderId: 'REQ-314',
        patientId: 'PAT-017',
        patientName: 'Muhammad Ahmed',
        testName: 'Complete Blood Count (CBC)',
        invoiceId: 'LAB-INV-722',
        metricRows: [{ name: 'Hemoglobin', value: '14 g/dL', referenceRange: '13.5 - 17.5 g/dL' }],
      },
      channels: ['email', 'whatsapp', 'in_app'],
    });

    expect(notif).toBeTruthy();
    expect(notif.deliveryStatus.email).toBe('simulated');
    expect(notif.deliveryStatus.whatsapp).toBe('simulated');
    expect(notif.errorDetails).toContain('RoleMed-Lab-Report-REQ-314.pdf');
    expect(notif.metadata.pdfAttachment).toEqual(
      expect.objectContaining({
        filename: 'RoleMed-Lab-Report-REQ-314.pdf',
      })
    );
    expect(notif.metadata.pdfAttachment.byteLength).toBeGreaterThan(1000);
    expect(notif.metadata.pdfAttachment.buffer).toBeUndefined();
  });
});
