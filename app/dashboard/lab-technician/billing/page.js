"use client";

import { useState, useEffect, useMemo, useRef, Suspense } from 'react';
import { useSession } from 'next-auth/react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Search,
  Receipt,
  Plus,
  Check,
  Trash2,
  Printer,
  Eye,
  X,
  RefreshCw,
  FileText,
  AlertCircle,
  CreditCard,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  User,
  FlaskConical,
  Clock,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  ShieldCheck,
  Coins,
  Banknote,
} from 'lucide-react';
import Sidebar from '@/components/Lab_Technician_Sidebar';
import Footer from '@/components/Footer';
import DepartmentBillingGate from '@/components/DepartmentBillingGate';
import PatientDossierPrintModal from '@/components/PatientDossierPrintModal';
import {
  matchDiagnosticTest,
  getSiblingLabOrders,
  groupLabOrdersByBatch,
  invoiceMatchesOrder,
  formatReferringDoctor,
  matchesCompletedQueueSearch,
  paginateItems,
  buildPaginationSequence,
  resolveLabOrderFee,
} from '@/lib/labCatalogUtils';
import { printElementInIframe } from '@/lib/printUtils';

const COMPLETED_QUEUE_PAGE_SIZE = 6;
const LEDGER_PAGE_SIZE = 10;

// Fallback Standard Diagnostic Catalog in PKR
const FALLBACK_LAB_CATALOG = [
  { testCode: 'T-CBC', testName: 'Complete Blood Count (CBC) with ESR', category: 'Hematology', price: 950 },
  { testCode: 'T-FBS', testName: 'Fasting Blood Sugar (FBS)', category: 'Biochemistry', price: 350 },
  { testCode: 'T-HBA1C', testName: 'Glycated Hemoglobin (HbA1c)', category: 'Biochemistry', price: 1400 },
  { testCode: 'T-LIP', testName: 'Lipid Profile (Chol, HDL, LDL, Trig)', category: 'Biochemistry', price: 1800 },
  { testCode: 'T-LFT', testName: 'Liver Function Panel (ALT, AST, Bilirubin)', category: 'Biochemistry', price: 1650 },
  { testCode: 'T-RFT', testName: 'Renal Function Panel (Urea, Creatinine)', category: 'Biochemistry', price: 1500 },
  { testCode: 'T-UA', testName: 'Urine Routine Examination (Urine R/E)', category: 'Pathology', price: 450 },
  { testCode: 'T-TSH', testName: 'Thyroid Stimulating Hormone (TSH)', category: 'Endocrinology', price: 1200 },
  { testCode: 'T-ECG', testName: 'Electrocardiogram (12-Lead ECG)', category: 'Cardiology', price: 1000 },
  { testCode: 'T-CXR', testName: 'Chest X-Ray (PA View)', category: 'Radiology', price: 1500 },
  { testCode: 'T-USG', testName: 'Ultrasound Abdomen & Pelvis', category: 'Radiology', price: 2500 },
  { testCode: 'T-DENGUE', testName: 'Dengue NS1 Antigen & Serology', category: 'Microbiology', price: 1800 },
];

function buildSelectedTestsForOrders(targetOrders, catalogList) {
  return (targetOrders || []).map((ord) => {
    const matched = matchDiagnosticTest(ord.testName, catalogList);
    if (matched) {
      return { ...matched, linkedOrderId: ord.orderId };
    }
    return {
      testCode: 'T-REQ',
      testName: ord.testName || 'Diagnostic Investigation',
      category: 'Diagnostic Order',
      price: resolveLabOrderFee(ord, catalogList),
      linkedOrderId: ord.orderId,
    };
  });
}

function LabBillingInner() {
  const { data: session } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryOrderId = searchParams.get('orderId');
  const queryOrderIds = searchParams.get('orderIds');
  const queryConsultationId = searchParams.get('consultationId');
  const queryPatientId = searchParams.get('patientId');

  // Data states
  const [catalog, setCatalog] = useState(FALLBACK_LAB_CATALOG);
  const [patients, setPatients] = useState([]);
  const [labOrders, setLabOrders] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [summaryStats, setSummaryStats] = useState({
    totalInvoices: 0,
    totalRevenue: 0,
    paidCount: 0,
    unpaidCount: 0,
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Success and Error banners
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Auto-Import & Form States
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [selectedConsultationId, setSelectedConsultationId] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [isOrderDropdownOpen, setIsOrderDropdownOpen] = useState(false);
  const [orderImportWarning, setOrderImportWarning] = useState(null); // { type: 'in-progress'|'completed', order }
  const orderDropdownRef = useRef(null);
  const lastAppliedQueryRef = useRef('');

  // Patient Selection
  const [patientSearch, setPatientSearch] = useState('');
  const [isPatientDropdownOpen, setIsPatientDropdownOpen] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [isWalkIn, setIsWalkIn] = useState(false);
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [walkInEmail, setWalkInEmail] = useState('');
  const [walkInAge, setWalkInAge] = useState('');
  const [walkInGender, setWalkInGender] = useState('');
  const [walkInCnic, setWalkInCnic] = useState('');
  const patientDropdownRef = useRef(null);

  // Diagnostic Test Selection
  const [selectedTests, setSelectedTests] = useState([]);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [customDiscount, setCustomDiscount] = useState(0);
  const [advancePayment, setAdvancePayment] = useState(0);
  const [paymentStatus, setPaymentStatus] = useState('Unpaid');
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [notes, setNotes] = useState('');

  // Completed Queue filter, search & pagination state
  const [completedQueueFilter, setCompletedQueueFilter] = useState('all'); // 'all' | 'due' | 'paid'
  const [completedQueueSearch, setCompletedQueueSearch] = useState('');
  const [completedQueuePage, setCompletedQueuePage] = useState(1);

  // Modals
  const [viewingInvoice, setViewingInvoice] = useState(null);
  const [dossierPatientId, setDossierPatientId] = useState(null);
  const receiptPrintRef = useRef(null);

  // Table Filters & Ledger Search
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [ledgerPage, setLedgerPage] = useState(1);

  // Close dropdowns on outside click
  useEffect(() => {
    function handleClickOutside(event) {
      if (orderDropdownRef.current && !orderDropdownRef.current.contains(event.target)) {
        setIsOrderDropdownOpen(false);
      }
      if (patientDropdownRef.current && !patientDropdownRef.current.contains(event.target)) {
        setIsPatientDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fetch Live Data (Diagnostic Catalog, Patients, Lab Orders, Invoices)
  useEffect(() => {
    let ignore = false;
    async function loadData() {
      setIsLoading(true);
      try {
        const [testsRes, patientsRes, ordersRes, invoicesRes] = await Promise.all([
          fetch('/api/lab/tests?activeOnly=true', { cache: 'no-store' }),
          fetch('/api/patients?limit=150', { cache: 'no-store' }),
          fetch('/api/lab-orders?limit=150', { cache: 'no-store' }),
          fetch('/api/lab/invoices?limit=150', { cache: 'no-store' }),
        ]);

        const [testsData, patientsData, ordersData, invoicesData] = await Promise.all([
          testsRes.json().catch(() => ({ success: false })),
          patientsRes.json().catch(() => ({ success: false })),
          ordersRes.json().catch(() => ({ success: false })),
          invoicesRes.json().catch(() => ({ success: false })),
        ]);

        if (!ignore) {
          if (testsData.success && Array.isArray(testsData.tests) && testsData.tests.length > 0) {
            setCatalog(testsData.tests);
          }
          if (patientsData.success) {
            setPatients(patientsData.patients || []);
          }
          if (ordersData.success) {
            setLabOrders(ordersData.labOrders || []);
          }
          if (invoicesData.success) {
            setInvoices(invoicesData.invoices || []);
            if (invoicesData.summary) {
              setSummaryStats(invoicesData.summary);
            }
          }
        }
      } catch (err) {
        console.error('Error fetching billing data:', err);
        if (!ignore) {
          setErrorMsg('Failed to fetch diagnostic billing records.');
        }
      } finally {
        if (!ignore) setIsLoading(false);
      }
    }

    loadData();
    return () => {
      ignore = true;
    };
  }, [refreshKey]);

  // Handle URL Query Params (?orderIds=...&consultationId=...&orderId=...&patientId=...)
  useEffect(() => {
    const queryKey = `${queryOrderId || ''}|${queryOrderIds || ''}|${queryConsultationId || ''}|${queryPatientId || ''}`;
    if (!queryOrderId && !queryOrderIds && !queryConsultationId && !queryPatientId) {
      lastAppliedQueryRef.current = '';
      return;
    }
    if (lastAppliedQueryRef.current === queryKey) return;
    if (labOrders.length === 0 && patients.length === 0) return;

    const timer = setTimeout(() => {
      lastAppliedQueryRef.current = queryKey;
      let targetOrders = [];

      if (queryOrderIds) {
        const requestedIds = queryOrderIds
          .split(',')
          .map((id) => id.trim().toUpperCase())
          .filter(Boolean);
        targetOrders = labOrders.filter((o) =>
          requestedIds.includes((o.orderId || o._id || '').toString().toUpperCase())
        );
      } else if (queryConsultationId) {
        const conUpper = queryConsultationId.trim().toUpperCase();
        const patUpper = (queryPatientId || '').trim().toUpperCase();
        const conOrders = labOrders.filter(
          (o) =>
            (o.consultationId || '').trim().toUpperCase() === conUpper &&
            (!patUpper || (o.patientId || '').trim().toUpperCase() === patUpper)
        );
        const unbilled = conOrders.filter(
          (o) => o.billingStatus !== 'Paid' && o.status !== 'Cancelled' && o.status !== 'Specimen Rejected'
        );
        targetOrders = unbilled.length > 0 ? unbilled : conOrders;
      } else if (queryOrderId) {
        const ord = labOrders.find(
          (o) => (o.orderId || o._id || '').toString().toUpperCase() === queryOrderId.toUpperCase()
        );
        if (ord) {
          targetOrders = getSiblingLabOrders(ord, labOrders, {
            unbilledOnly: ord.billingStatus !== 'Paid',
          });
        }
      }

      if (targetOrders.length > 0) {
        targetOrders = [...targetOrders].sort((a, b) => (a.orderId || '').localeCompare(b.orderId || ''));
        const anchor = targetOrders[0];
        const ids = targetOrders.map((o) => o.orderId).filter(Boolean);

        setSelectedOrderIds(ids);
        setSelectedOrderId(ids[0] || '');
        setSelectedConsultationId(anchor.consultationId || queryConsultationId || '');

        // Find matched patient
        const p = patients.find(
          (pat) => (pat.patientId || '').toUpperCase() === (anchor.patientId || '').toUpperCase()
        );
        if (p) {
          setSelectedPatient(p);
          setIsWalkIn(false);
        } else {
          setSelectedPatient(null);
          setIsWalkIn(true);
          setWalkInName(anchor.patientName || 'Patient');
        }

        setSelectedTests(buildSelectedTestsForOrders(targetOrders, catalog));

        // Check if invoice already exists for any linked order
        const existingInv = invoices.find((inv) => ids.some((id) => invoiceMatchesOrder(inv, id)));
        const orderRefLabel = ids.join(', ');
        const conPrefix = anchor.consultationId ? `${anchor.consultationId} • ` : '';
        if (existingInv) {
          setCustomDiscount(existingInv.discount || 0);
          setAdvancePayment(existingInv.advancePaid || existingInv.paidAmount || 0);
          setNotes(`Settling invoice for ${conPrefix}${orderRefLabel} (Prior Inv: ${existingInv.invoiceId})`);
        } else {
          setNotes(
            `${conPrefix}Order${ids.length > 1 ? 's' : ''} ${orderRefLabel} - ${formatReferringDoctor(anchor.doctorName)}`
          );
        }
      } else if (queryPatientId) {
        const p = patients.find(
          (pat) => (pat.patientId || '').toUpperCase() === queryPatientId.toUpperCase()
        );
        if (p) {
          setSelectedPatient(p);
          setIsWalkIn(false);
        }
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [queryOrderId, queryOrderIds, queryConsultationId, queryPatientId, labOrders, patients, invoices, catalog]);

  // SMART AUTO-IMPORT: List ONLY New / Pending orders that have not been invoiced or paid
  const newOrdersToBill = useMemo(() => {
    return labOrders.filter((ord) => {
      const isPending = ord.status === 'Pending';
      const isNotBilled =
        ord.billingStatus !== 'Paid' &&
        ord.billingStatus !== 'Waived' &&
        !ord.invoiceId &&
        !invoices.some((inv) => invoiceMatchesOrder(inv, ord.orderId));
      return isPending && isNotBilled;
    });
  }, [labOrders, invoices]);

  // Filtered Orders for Combobox Search
  const filteredOrders = useMemo(() => {
    if (!orderSearch.trim()) return newOrdersToBill;
    const q = orderSearch.toLowerCase().trim();
    // Search across active/completed orders while excluding cancelled or rejected specimens
    return labOrders.filter((ord) => {
      if (ord.status === 'Cancelled' || ord.status === 'Specimen Rejected') return false;
      const orderId = (ord.orderId || '').toLowerCase();
      const pName = (ord.patientName || '').toLowerCase();
      const pId = (ord.patientId || '').toLowerCase();
      const testName = (ord.testName || '').toLowerCase();
      return orderId.includes(q) || pName.includes(q) || pId.includes(q) || testName.includes(q);
    });
  }, [labOrders, newOrdersToBill, orderSearch]);

  // Filtered Patients for Combobox
  const filteredPatients = useMemo(() => {
    if (!patientSearch.trim()) return patients;
    const q = patientSearch.toLowerCase().trim();
    return patients.filter((p) => {
      const pId = (p.patientId || '').toLowerCase();
      const name = (p.name || '').toLowerCase();
      const cnic = (p.cnic || '').toLowerCase();
      const phone = (p.phone || '').toLowerCase();
      return pId.includes(q) || name.includes(q) || cnic.includes(q) || phone.includes(q);
    });
  }, [patients, patientSearch]);

  // Filtered Diagnostic Catalog
  const filteredCatalog = useMemo(() => {
    if (!catalogSearch.trim()) return catalog;
    const q = catalogSearch.toLowerCase().trim();
    return catalog.filter((test) => {
      return (
        test.testName.toLowerCase().includes(q) ||
        test.testCode.toLowerCase().includes(q) ||
        (test.category || '').toLowerCase().includes(q)
      );
    });
  }, [catalog, catalogSearch]);

  const clearOrderSelection = () => {
    setSelectedOrderId('');
    setSelectedOrderIds([]);
    setSelectedConsultationId('');
    setOrderImportWarning(null);
  };

  // Handle Selection of Doctor Order from dropdown (bundles sibling tests from same consultation)
  const handleSelectOrder = (ord) => {
    setOrderSearch('');
    setIsOrderDropdownOpen(false);

    if (ord.status === 'Cancelled' || ord.status === 'Specimen Rejected') {
      setErrorMsg(`Order ${ord.orderId} is ${ord.status} and cannot be billed.`);
      setTimeout(() => setErrorMsg(''), 4000);
      return;
    }

    // Warn if order is already In Progress so findings are completed before final billing
    if (ord.status === 'In Progress') {
      setOrderImportWarning({
        type: 'in-progress',
        order: ord,
        message: `Order ${ord.orderId} is currently In Progress / Under Analysis. Specimen has been collected. Please process findings in Test Requests before final billing.`,
      });
      setSelectedOrderId('');
      setSelectedOrderIds([]);
      setSelectedConsultationId('');
      return;
    }

    // Inform user if order is already Completed so they can settle from the Completed Tests Queue
    if (ord.status === 'Completed') {
      setOrderImportWarning({
        type: 'completed',
        order: ord,
        message: `Order ${ord.orderId} is Completed & Released. You can settle balance and print official findings in the 'Completed Tests Queue' below.`,
      });
    } else {
      setOrderImportWarning(null);
    }

    const bundle = getSiblingLabOrders(ord, labOrders, {
      unbilledOnly: ord.billingStatus !== 'Paid',
    });
    const bundleIds = bundle.map((o) => o.orderId).filter(Boolean);

    setSelectedOrderIds(bundleIds);
    setSelectedOrderId(bundleIds[0] || ord.orderId);
    setSelectedConsultationId(ord.consultationId || '');

    // Auto-match patient
    const matchedPatient = patients.find(
      (p) => (p.patientId || '').toUpperCase() === (ord.patientId || '').toUpperCase()
    );

    if (matchedPatient) {
      setSelectedPatient(matchedPatient);
      setIsWalkIn(false);
    } else {
      setSelectedPatient(null);
      setIsWalkIn(true);
      setWalkInName(ord.patientName || 'Walk-in Patient');
    }

    setSelectedTests(buildSelectedTestsForOrders(bundle, catalog));

    const orderRefStr = bundleIds.join(', ') || ord.orderId;
    const conPrefix = ord.consultationId ? `${ord.consultationId} • ` : '';
    setNotes(`${conPrefix}Doctor Order${bundleIds.length > 1 ? 's' : ''}: ${orderRefStr} (${formatReferringDoctor(ord.doctorName)})`);

    if (bundle.length > 1) {
      setSuccessMsg(
        `Auto-imported ${bundle.length} tests from ${ord.consultationId || ord.patientName} (${orderRefStr}) into one combined invoice!`
      );
    } else {
      setSuccessMsg(`Auto-imported doctor order ${ord.orderId} for ${ord.patientName}!`);
    }
    setTimeout(() => setSuccessMsg(''), 4000);
  };

  // Toggle Test in Bill
  const handleToggleTest = (test) => {
    const exists = selectedTests.some((t) => t.testCode === test.testCode && t.testName === test.testName);
    if (exists) {
      const removed = selectedTests.find((t) => t.testCode === test.testCode && t.testName === test.testName);
      if (removed?.linkedOrderId) {
        const nextIds = selectedOrderIds.filter((id) => id !== removed.linkedOrderId);
        setSelectedOrderIds(nextIds);
        setSelectedOrderId(nextIds[0] || '');
      }
      setSelectedTests((prev) =>
        prev.filter((t) => !(t.testCode === test.testCode && t.testName === test.testName))
      );
    } else {
      setSelectedTests((prev) => [...prev, test]);
    }
  };

  const handleRemoveTest = (index) => {
    const removed = selectedTests[index];
    if (removed?.linkedOrderId) {
      const nextIds = selectedOrderIds.filter((id) => id !== removed.linkedOrderId);
      setSelectedOrderIds(nextIds);
      setSelectedOrderId(nextIds[0] || '');
    }
    setSelectedTests((prev) => prev.filter((_, i) => i !== index));
  };

  // Financial Calculations in PKR
  const subtotalPKR = useMemo(() => {
    return selectedTests.reduce((sum, t) => sum + (Number(t.price) || 0), 0);
  }, [selectedTests]);

  const discountPKR = Math.max(0, parseFloat(customDiscount) || 0);
  const netPayablePKR = Math.max(0, Math.round((subtotalPKR - discountPKR) * 100) / 100);
  const advancePaidPKR = Math.max(0, parseFloat(advancePayment) || 0);
  const balanceDuePKR =
    paymentStatus === 'Waived' || paymentStatus === 'Paid'
      ? 0
      : Math.max(0, Math.round((netPayablePKR - advancePaidPKR) * 100) / 100);

  const activeSelectedIds =
    selectedOrderIds.length > 0 ? selectedOrderIds : selectedOrderId ? [selectedOrderId] : [];
  const existingInvoiceForSelection =
    activeSelectedIds.length > 0
      ? invoices.find((inv) => activeSelectedIds.some((id) => invoiceMatchesOrder(inv, id))) || null
      : null;

  // Submit Invoice to MongoDB
  const handleCreateInvoice = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (existingInvoiceForSelection) {
      setErrorMsg(
        `Invoice ${existingInvoiceForSelection.invoiceId} already exists for the selected order(s) (Status: ${existingInvoiceForSelection.paymentStatus}). Please settle or view the existing invoice instead.`
      );
      return;
    }

    const patientName = isWalkIn ? walkInName.trim() : selectedPatient?.name;
    const patientId = isWalkIn ? 'WALK-IN' : selectedPatient?.patientId || 'WALK-IN';
    const patientObjId = !isWalkIn && selectedPatient?._id ? selectedPatient._id : undefined;

    if (!patientName) {
      setErrorMsg('Please select a registered patient or enter walk-in customer name.');
      return;
    }

    if (selectedTests.length === 0) {
      setErrorMsg('Please select at least one diagnostic test from the catalog.');
      return;
    }

    // Determine derived payment status and paid amount
    let derivedPaymentStatus = paymentStatus;
    if (derivedPaymentStatus !== 'Waived' && derivedPaymentStatus !== 'Paid') {
      if (advancePaidPKR > 0 && advancePaidPKR < netPayablePKR) {
        derivedPaymentStatus = 'Partially Paid';
      } else if (advancePaidPKR >= netPayablePKR && netPayablePKR > 0) {
        derivedPaymentStatus = 'Paid';
      }
    }

    const paidAmount =
      derivedPaymentStatus === 'Waived'
        ? 0
        : derivedPaymentStatus === 'Paid'
          ? netPayablePKR
          : Math.min(netPayablePKR, advancePaidPKR);
    const effectiveBalanceDue =
      derivedPaymentStatus === 'Waived' || derivedPaymentStatus === 'Paid'
        ? 0
        : Math.max(0, Math.round((netPayablePKR - paidAmount) * 100) / 100);

    setIsSubmitting(true);
    try {
      const payload = {
        patient: patientObjId,
        patientId,
        patientName,
        ...(isWalkIn
          ? {
            patientDetails: {
              phone: walkInPhone.trim(),
              email: walkInEmail.trim(),
              ...(walkInAge !== '' ? { age: Number(walkInAge) } : {}),
              gender: walkInGender,
              cnic: walkInCnic.trim(),
            },
          }
          : {}),
        orderId: selectedOrderIds[0] || selectedOrderId || '',
        orderIds: selectedOrderIds,
        consultationId: selectedConsultationId || '',
        tests: selectedTests,
        discount: discountPKR,
        advancePaid: paidAmount,
        paidAmount,
        balanceDue: effectiveBalanceDue,
        paymentStatus: derivedPaymentStatus,
        paymentMethod,
        notes,
        billedBy: session?.user?.name ? `${session.user.name}, Lab Specialist` : 'Lab Specialist',
      };

      const res = await fetch('/api/lab/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to compile lab invoice');
      }

      const queuedNote =
        Array.isArray(data.createdOrderIds) && data.createdOrderIds.length > 0
          ? ` Queued ${data.createdOrderIds.length} test request(s) (${data.createdOrderIds.join(', ')}) in Test Requests.`
          : '';
      setSuccessMsg(
        `Invoice ${data.invoice.invoiceId} generated (${derivedPaymentStatus})! Collected: Rs. ${paidAmount.toLocaleString()}, Balance: Rs. ${effectiveBalanceDue.toLocaleString()}.${queuedNote}`
      );

      // Reset Form
      setSelectedOrderId('');
      setSelectedOrderIds([]);
      setSelectedConsultationId('');
      setOrderSearch('');
      setOrderImportWarning(null);
      setSelectedPatient(null);
      setPatientSearch('');
      setIsWalkIn(false);
      setWalkInName('');
      setWalkInPhone('');
      setWalkInEmail('');
      setWalkInAge('');
      setWalkInGender('');
      setWalkInCnic('');
      setSelectedTests([]);
      setCustomDiscount(0);
      setAdvancePayment(0);
      setPaymentStatus('Paid');
      setPaymentMethod('Cash');
      setNotes('');

      if (queryOrderId || queryOrderIds || queryConsultationId || queryPatientId) {
        lastAppliedQueryRef.current = '';
        router.replace('/dashboard/lab-technician/billing', { scroll: false });
      }

      // Refresh data
      setRefreshKey((k) => k + 1);

      setTimeout(() => {
        setSuccessMsg('');
      }, 5000);
    } catch (err) {
      console.error('Invoice creation error:', err);
      setErrorMsg(err.message || 'Error creating invoice. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 1-Click Collect Balance on an existing invoice
  const handleCollectBalance = async (inv) => {
    try {
      const res = await fetch(`/api/lab/invoices/${inv.invoiceId || inv._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collectBalance: true,
          paymentMethod: inv.paymentMethod && inv.paymentMethod !== 'Pending' ? inv.paymentMethod : paymentMethod,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to settle balance');
      }

      setSuccessMsg(`Balance of Rs. ${(inv.balanceDue || 0).toLocaleString()} collected for ${inv.patientName} (${inv.invoiceId}). Status marked Paid!`);
      setRefreshKey((k) => k + 1);
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to settle balance.');
      setTimeout(() => setErrorMsg(''), 4000);
    }
  };

  // Toggle Payment Status (Paid <-> Unpaid)
  const handleTogglePaymentStatus = async (invoice) => {
    try {
      const nextStatus = invoice.paymentStatus === 'Paid' ? 'Unpaid' : 'Paid';
      const res = await fetch(`/api/lab/invoices/${invoice.invoiceId || invoice._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentStatus: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update payment status');
      }

      setSuccessMsg(`Invoice ${invoice.invoiceId} status marked as ${nextStatus}.`);
      setRefreshKey((k) => k + 1);
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to toggle payment status.');
      setTimeout(() => setErrorMsg(''), 4000);
    }
  };

  // Void Invoice
  const handleVoidInvoice = async (invoice) => {
    if (!confirm(`Are you sure you want to void and remove invoice ${invoice.invoiceId}?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/lab/invoices/${invoice.invoiceId || invoice._id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to void invoice');
      }

      setSuccessMsg(`Invoice ${invoice.invoiceId} voided successfully.`);
      if (viewingInvoice?.invoiceId === invoice.invoiceId) {
        setViewingInvoice(null);
      }
      setRefreshKey((k) => k + 1);
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to void invoice.');
      setTimeout(() => setErrorMsg(''), 4000);
    }
  };

  // Completed Orders Queue grouped by consultation batch (for Settlement & Printing cards)
  const completedOrdersWithBilling = useMemo(() => {
    const completedOrders = labOrders.filter((o) => o.status === 'Completed');
    const grouped = groupLabOrdersByBatch(completedOrders);

    return grouped.map((group) => {
      const anchorOrder = group.orders[0];
      const matchingInv = invoices.find((inv) =>
        group.orders.some((o) => invoiceMatchesOrder(inv, o.orderId))
      );

      const estimatedTotal = group.orders.reduce(
        (sum, o) => sum + resolveLabOrderFee(o, catalog),
        0
      );

      let status = 'Unpaid';
      let balanceDue = estimatedTotal;
      let advancePaid = 0;
      let totalAmount = estimatedTotal;

      if (matchingInv) {
        status = matchingInv.paymentStatus || 'Paid';
        balanceDue =
          matchingInv.balanceDue !== undefined
            ? matchingInv.balanceDue
            : status === 'Paid'
              ? 0
              : matchingInv.totalAmount;
        advancePaid = matchingInv.paidAmount ?? matchingInv.advancePaid ?? 0;
        totalAmount = matchingInv.totalAmount || 0;
      } else if (group.orders.every((o) => o.billingStatus === 'Paid' || o.billingStatus === 'Waived')) {
        status = group.orders.some((o) => o.billingStatus === 'Waived') ? 'Waived' : 'Paid';
        balanceDue = 0;
      } else if (group.orders.some((o) => o.billingStatus === 'Advance Paid')) {
        status = 'Partially Paid';
      }

      return {
        groupKey: group.groupKey,
        orders: group.orders,
        order: anchorOrder,
        isBatch: group.isBatch,
        consultationId: group.consultationId,
        invoice: matchingInv,
        status,
        balanceDue,
        advancePaid,
        totalAmount,
      };
    });
  }, [labOrders, invoices, catalog]);

  // Filtered Completed Queue
  const filteredCompletedQueue = useMemo(() => {
    return completedOrdersWithBilling.filter((item) => {
      if (completedQueueFilter === 'due') {
        if (!(item.status === 'Unpaid' || item.status === 'Partially Paid' || item.balanceDue > 0)) {
          return false;
        }
      } else if (completedQueueFilter === 'paid') {
        if (!((item.status === 'Paid' || item.status === 'Waived') && item.balanceDue === 0)) {
          return false;
        }
      }
      return matchesCompletedQueueSearch(item, completedQueueSearch);
    });
  }, [completedOrdersWithBilling, completedQueueFilter, completedQueueSearch]);

  const completedQueuePagination = useMemo(
    () => paginateItems(filteredCompletedQueue, completedQueuePage, COMPLETED_QUEUE_PAGE_SIZE),
    [filteredCompletedQueue, completedQueuePage]
  );

  const completedQueuePageNumbers = useMemo(
    () => buildPaginationSequence(completedQueuePagination.currentPage, completedQueuePagination.totalPages),
    [completedQueuePagination.currentPage, completedQueuePagination.totalPages]
  );

  // Filtered Ledger List
  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      const matchesStatus =
        statusFilter === 'all' || inv.paymentStatus?.toLowerCase() === statusFilter.toLowerCase();

      if (!matchesStatus) return false;

      if (!ledgerSearch.trim()) return true;
      const q = ledgerSearch.toLowerCase().trim();
      const invId = (inv.invoiceId || '').toLowerCase();
      const pName = (inv.patientName || '').toLowerCase();
      const pId = (inv.patientId || '').toLowerCase();
      const ordId = (inv.orderId || '').toLowerCase();
      const ordIdsStr = (inv.orderIds || []).join(' ').toLowerCase();
      const conId = (inv.consultationId || '').toLowerCase();
      const testsStr = (inv.tests || []).map((t) => t.testName).join(' ').toLowerCase();

      return (
        invId.includes(q) ||
        pName.includes(q) ||
        pId.includes(q) ||
        ordId.includes(q) ||
        ordIdsStr.includes(q) ||
        conId.includes(q) ||
        testsStr.includes(q)
      );
    });
  }, [invoices, statusFilter, ledgerSearch]);

  const ledgerPagination = useMemo(
    () => paginateItems(filteredInvoices, ledgerPage, LEDGER_PAGE_SIZE),
    [filteredInvoices, ledgerPage]
  );

  const ledgerPageNumbers = useMemo(
    () => buildPaginationSequence(ledgerPagination.currentPage, ledgerPagination.totalPages),
    [ledgerPagination.currentPage, ledgerPagination.totalPages]
  );

  return (
    <div className="flex bg-background min-h-screen text-on-surface">
      <Sidebar />

      <main className="flex-1 flex flex-col min-w-0">
        <div className="p-6 md:p-8 space-y-6 flex-1">
          {/* Header */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-outline-variant/10">
            <div>
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
                  <Receipt className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h1 className="text-2xl font-bold font-headline tracking-tight">
                      Diagnostic Invoicing &amp; Cashier POS
                    </h1>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
                      Autonomous Counter (Separate)
                    </span>
                  </div>
                  <p className="text-sm text-outline">
                    Generate diagnostic patient bills in PKR, collect advance payments, auto-import doctor lab orders, and manage settlements.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setRefreshKey((k) => k + 1)}
                disabled={isLoading}
                className="cursor-pointer px-3.5 py-2 border border-outline-variant/30 rounded-xl text-xs font-semibold hover:bg-surface-container flex items-center gap-2 transition-all disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                Refresh Data
              </button>
            </div>
          </div>

          {/* Alert Banners */}
          {successMsg && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-sm font-semibold flex items-center justify-between animate-in fade-in">
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0" />
                <span>{successMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setSuccessMsg('')}
                className="cursor-pointer p-1 rounded-lg hover:bg-emerald-500/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-sm font-semibold flex items-center justify-between animate-in fade-in">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMsg('')}
                className="cursor-pointer p-1 rounded-lg hover:bg-rose-500/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Quick Metrics Bar in PKR */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-surface-container-lowest border border-outline-variant/10 shadow-sm">
              <div className="flex items-center justify-between text-outline mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Total Invoices</span>
                <FileText className="w-4 h-4 text-primary" />
              </div>
              <p className="text-2xl font-black font-headline">{summaryStats.totalInvoices}</p>
              <p className="text-[11px] text-outline mt-0.5">Recorded laboratory bills</p>
            </div>

            <div className="p-4 rounded-2xl bg-surface-container-lowest border border-outline-variant/10 shadow-sm">
              <div className="flex items-center justify-between text-outline mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Total Revenue</span>
                <span className="font-bold text-xs text-emerald-600">PKR</span>
              </div>
              <p className="text-2xl font-black font-headline text-emerald-600 dark:text-emerald-400">
                Rs. {summaryStats.totalRevenue.toLocaleString()}
              </p>
              <p className="text-[11px] text-outline mt-0.5">Diagnostic realized sales</p>
            </div>

            <div className="p-4 rounded-2xl bg-surface-container-lowest border border-outline-variant/10 shadow-sm">
              <div className="flex items-center justify-between text-outline mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Paid Bills</span>
                <Check className="w-4 h-4 text-emerald-500" />
              </div>
              <p className="text-2xl font-black font-headline text-emerald-600 dark:text-emerald-400">
                {summaryStats.paidCount}
              </p>
              <p className="text-[11px] text-outline mt-0.5">Settled at counter</p>
            </div>

            <div className="p-4 rounded-2xl bg-surface-container-lowest border border-outline-variant/10 shadow-sm">
              <div className="flex items-center justify-between text-outline mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Unpaid Balances</span>
                <CreditCard className="w-4 h-4 text-amber-500" />
              </div>
              <p className="text-2xl font-black font-headline text-amber-600 dark:text-amber-400">
                {summaryStats.unpaidCount}
              </p>
              <p className="text-[11px] text-outline mt-0.5">Pending settlement</p>
            </div>
          </div>

          {/* SECTION: Completed Diagnostic Tests Queue (Payment Settlement & Printing) */}
          <div className="bg-surface-container-lowest p-5 md:p-6 rounded-2xl border border-outline-variant/10 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-outline-variant/10 pb-3">
              <div>
                <h2 className="text-base font-bold font-headline flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  Completed Tests — Settlement &amp; Reporting Queue
                </h2>
                <p className="text-xs text-outline">
                  Patients with finalized diagnostic findings awaiting fee settlement or official report printing.
                </p>
              </div>

              {/* Search & Filter Tabs */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-wrap">
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={completedQueueSearch}
                    onChange={(e) => {
                      setCompletedQueueSearch(e.target.value);
                      setCompletedQueuePage(1);
                    }}
                    placeholder="Search patient, ID, or order..."
                    aria-label="Search completed diagnostic tests queue"
                    className="w-full pl-8 pr-7 py-1.5 rounded-xl border border-outline-variant/30 bg-surface-container/30 text-xs text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/40"
                  />
                  {completedQueueSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setCompletedQueueSearch('');
                        setCompletedQueuePage(1);
                      }}
                      aria-label="Clear completed queue search"
                      className="cursor-pointer absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-outline hover:text-on-surface"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 p-1 bg-surface-container/40 rounded-xl border border-outline-variant/20">
                  <button
                    type="button"
                    onClick={() => {
                      setCompletedQueueFilter('all');
                      setCompletedQueuePage(1);
                    }}
                    className={`cursor-pointer px-3 py-1 rounded-lg text-xs font-bold transition-all ${completedQueueFilter === 'all'
                        ? 'bg-surface-container-lowest text-primary shadow-xs'
                        : 'text-outline hover:text-on-surface'
                      }`}
                  >
                    All Completed ({completedOrdersWithBilling.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompletedQueueFilter('due');
                      setCompletedQueuePage(1);
                    }}
                    className={`cursor-pointer px-3 py-1 rounded-lg text-xs font-bold transition-all ${completedQueueFilter === 'due'
                        ? 'bg-surface-container-lowest text-amber-600 dark:text-amber-400 shadow-xs'
                        : 'text-outline hover:text-on-surface'
                      }`}
                  >
                    Balance Due (
                    {
                      completedOrdersWithBilling.filter(
                        (i) => i.status === 'Unpaid' || i.status === 'Partially Paid' || i.balanceDue > 0
                      ).length
                    }
                    )
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompletedQueueFilter('paid');
                      setCompletedQueuePage(1);
                    }}
                    className={`cursor-pointer px-3 py-1 rounded-lg text-xs font-bold transition-all ${completedQueueFilter === 'paid'
                        ? 'bg-surface-container-lowest text-emerald-600 dark:text-emerald-400 shadow-xs'
                        : 'text-outline hover:text-on-surface'
                      }`}
                  >
                    Settled / Ready (
                    {
                      completedOrdersWithBilling.filter(
                        (i) => (i.status === 'Paid' || i.status === 'Waived') && i.balanceDue === 0
                      ).length
                    }
                    )
                  </button>
                </div>
              </div>
            </div>

            {/* Completed Cards Deck */}
            {filteredCompletedQueue.length === 0 ? (
              <div className="py-8 text-center text-xs text-outline border border-dashed border-outline-variant/20 rounded-xl space-y-2">
                <p>No completed test orders match the current filter or search.</p>
                {completedQueueSearch.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompletedQueueSearch('');
                      setCompletedQueuePage(1);
                    }}
                    className="cursor-pointer px-3 py-1 rounded-lg border border-outline-variant/30 text-primary font-semibold hover:bg-primary/5 transition-colors"
                  >
                    Clear search
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {completedQueuePagination.pageItems.map(({ groupKey, orders: batchOrders, order, isBatch, consultationId, invoice, status, balanceDue, advancePaid }) => (
                  <div
                    key={groupKey || order.orderId || order._id}
                    className="p-4 rounded-xl border border-outline-variant/20 bg-surface-container/20 hover:border-primary/40 transition-all flex flex-col justify-between space-y-3"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-xs text-primary">
                              {batchOrders.map((o) => o.orderId).join(', ')}
                            </span>
                            {isBatch && consultationId && (
                              <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-mono font-bold text-[9px]">
                                {consultationId} • {batchOrders.length} Tests
                              </span>
                            )}
                          </div>
                          <h3 className="font-bold text-sm text-on-surface mt-0.5">{order.patientName}</h3>
                          <p className="text-[10px] text-outline">
                            ID: {order.patientId} • {formatReferringDoctor(order.doctorName)}
                          </p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${status === 'Paid'
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                              : status === 'Waived'
                                ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20'
                                : status === 'Partially Paid'
                                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                            }`}
                        >
                          {status}
                        </span>
                      </div>

                      <div className="mt-2.5 p-2 bg-surface-container-lowest rounded-lg border border-outline-variant/10 text-xs space-y-1">
                        <div className="flex justify-between gap-2">
                          <span className="text-outline text-[11px] shrink-0">
                            {isBatch ? 'Tests:' : 'Test:'}
                          </span>
                          <span
                            className="font-semibold text-on-surface truncate max-w-[190px] text-right"
                            title={batchOrders.map((o) => o.testName).join(', ')}
                          >
                            {batchOrders.map((o) => o.testName).join(', ')}
                          </span>
                        </div>
                        {advancePaid > 0 && (
                          <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                            <span className="text-[11px]">{status === 'Paid' ? 'Amount Paid:' : 'Advance Paid:'}</span>
                            <span className="font-bold">Rs. {advancePaid.toLocaleString()}</span>
                          </div>
                        )}
                        <div className="flex justify-between items-center border-t border-outline-variant/10 pt-1">
                          <span className="text-outline text-[11px]">Balance Due:</span>
                          <span
                            className={`font-black ${balanceDue > 0
                                ? 'text-amber-600 dark:text-amber-400 text-sm'
                                : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                          >
                            Rs. {balanceDue.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="pt-2 border-t border-outline-variant/10 flex items-center justify-between gap-2">
                      {order.patientId === 'WALK-IN' ? (
                        <Link
                          href={`/dashboard/lab-technician/reports?orderId=${encodeURIComponent(order.orderId || '')}`}
                          className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 text-outline hover:text-on-surface hover:bg-surface-container font-bold text-[11px] transition-all flex items-center gap-1"
                          title="Open Completed Reports certificate to print"
                        >
                          <Printer className="w-3 h-3 text-primary" />
                          <span>Print Report</span>
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setDossierPatientId(order.patientId)}
                          className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 text-outline hover:text-on-surface hover:bg-surface-container font-bold text-[11px] transition-all flex items-center gap-1"
                          title="Print official report / dossier"
                        >
                          <Printer className="w-3 h-3 text-primary" />
                          <span>Print Report</span>
                        </button>
                      )}

                      {balanceDue > 0 ? (
                        invoice ? (
                          <button
                            type="button"
                            onClick={() => handleCollectBalance(invoice)}
                            className="cursor-pointer px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-[11px] hover:bg-emerald-700 transition-all flex items-center gap-1 shadow-xs"
                          >
                            <Banknote className="w-3 h-3" />
                            <span>Collect Rs. {balanceDue.toLocaleString()}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSelectOrder(order)}
                            className="cursor-pointer px-3 py-1.5 rounded-lg bg-primary text-on-primary font-bold text-[11px] hover:opacity-90 transition-all flex items-center gap-1 shadow-xs"
                          >
                            <Receipt className="w-3 h-3" />
                            <span>{isBatch ? `Bill ${batchOrders.length} Tests` : 'Create Bill'}</span>
                          </button>
                        )
                      ) : (
                        invoice && (
                          <button
                            type="button"
                            onClick={() => setViewingInvoice(invoice)}
                            className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 text-outline hover:text-on-surface hover:bg-surface-container text-[11px] font-semibold flex items-center gap-1"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Receipt</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                  ))}
                </div>

                {completedQueuePagination.totalPages > 1 && (
                  <div className="pt-3 border-t border-outline-variant/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <span className="text-xs text-outline font-medium">
                      Showing {completedQueuePagination.startItem}–{completedQueuePagination.endItem} of{' '}
                      {completedQueuePagination.totalItems} completed{' '}
                      {completedQueuePagination.totalItems === 1 ? 'entry' : 'entries'}
                    </span>

                    <nav aria-label="Completed tests pagination" className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        disabled={completedQueuePagination.currentPage <= 1}
                        onClick={() =>
                          setCompletedQueuePage(Math.max(1, completedQueuePagination.currentPage - 1))
                        }
                        className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center gap-1"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Prev</span>
                      </button>

                      {completedQueuePageNumbers.map((token, idx) =>
                        token === '...' ? (
                          <span
                            key={`ellipsis-${idx}`}
                            className="px-1.5 text-xs text-outline select-none"
                          >
                            ...
                          </span>
                        ) : (
                          <button
                            key={token}
                            type="button"
                            onClick={() => setCompletedQueuePage(token)}
                            aria-current={
                              token === completedQueuePagination.currentPage ? 'page' : undefined
                            }
                            className={`cursor-pointer min-w-[30px] px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                              token === completedQueuePagination.currentPage
                                ? 'bg-primary text-on-primary shadow-xs'
                                : 'border border-outline-variant/30 bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                            }`}
                          >
                            {token}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        disabled={
                          completedQueuePagination.currentPage >= completedQueuePagination.totalPages
                        }
                        onClick={() =>
                          setCompletedQueuePage(
                            Math.min(
                              completedQueuePagination.totalPages,
                              completedQueuePagination.currentPage + 1
                            )
                          )
                        }
                        className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center gap-1"
                      >
                        <span>Next</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </nav>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Main Grid: Invoice Generator Form (Left) & Diagnostic Test Checklist (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Patient & Order Details & Bill Formulation */}
            <div className="lg:col-span-6 bg-surface-container-lowest p-5 md:p-6 rounded-2xl border border-outline-variant/10 shadow-sm space-y-5">
              <h2 className="text-base font-bold font-headline flex items-center gap-2 border-b border-outline-variant/10 pb-3">
                <Plus className="w-4 h-4 text-primary" />
                Generate Diagnostic Invoice &amp; Settle Fee
              </h2>

              {/* 1. Smart Auto-Import from Doctor Lab Orders */}
              <div className="bg-primary/5 p-3.5 rounded-xl border border-primary/20 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-primary flex items-center gap-1.5 uppercase tracking-wider">
                    <FlaskConical className="w-3.5 h-3.5" />
                    Auto-Import From Doctor Order (Pending Orders Only)
                  </span>
                  <span className="text-[10px] text-outline font-semibold">
                    {newOrdersToBill.length} new request{newOrdersToBill.length !== 1 ? 's' : ''}
                  </span>
                </div>

                <div className="relative" ref={orderDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setIsOrderDropdownOpen(!isOrderDropdownOpen)}
                    className="cursor-pointer w-full p-2.5 text-left border border-primary/30 rounded-xl text-xs bg-surface-container-lowest text-on-surface flex items-center justify-between focus:ring-2 focus:ring-primary/40 focus:outline-none"
                  >
                    <span className={selectedOrderIds.length > 0 || selectedOrderId ? 'font-semibold' : 'text-outline'}>
                      {selectedOrderIds.length > 1
                        ? (() => {
                          const firstOrder = labOrders.find(
                            (ord) => (ord.orderId || '').toUpperCase() === selectedOrderIds[0].toUpperCase()
                          );
                          return `${selectedOrderIds.join(', ')} — ${firstOrder?.patientName || ''} (${selectedOrderIds.length} tests${selectedConsultationId ? ` • ${selectedConsultationId}` : ''})`;
                        })()
                        : selectedOrderId
                          ? (() => {
                            const o = labOrders.find(
                              (ord) =>
                                (ord.orderId || '').toUpperCase() === selectedOrderId.toUpperCase()
                            );
                            return o
                              ? `${o.orderId} - ${o.patientName} (${o.testName})`
                              : selectedOrderId;
                          })()
                          : 'Select New Doctor Order (REQ-xxx)...'}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-outline shrink-0 ml-1" />
                  </button>

                  {/* Order Combobox Floating Dropdown */}
                  {isOrderDropdownOpen && (
                    <div className="absolute top-full left-0 right-0 mt-1 z-50 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-xl max-h-56 overflow-y-auto p-1 space-y-1">
                      <div className="sticky top-0 bg-surface-container-lowest p-1.5 border-b border-outline-variant/10 flex items-center gap-2 z-10">
                        <Search className="w-3.5 h-3.5 text-outline shrink-0" />
                        <input
                          type="text"
                          value={orderSearch}
                          onChange={(e) => setOrderSearch(e.target.value)}
                          placeholder="Search pending orders by ID, Patient or Test..."
                          className="w-full text-xs bg-transparent focus:outline-none"
                          autoFocus
                        />
                      </div>

                      {filteredOrders.length > 0 ? (
                        filteredOrders.map((ord) => (
                          <button
                            key={ord.orderId || ord._id}
                            type="button"
                            onClick={() => handleSelectOrder(ord)}
                            className="w-full p-2 text-left rounded-lg hover:bg-surface-container/60 transition-colors flex items-center justify-between text-xs cursor-pointer group"
                          >
                            <div className="truncate">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-bold text-primary group-hover:underline">
                                  {ord.orderId}
                                </span>
                                <span className="font-bold text-on-surface truncate">
                                  {ord.patientName}
                                </span>
                              </div>
                              <p className="text-[10px] text-outline truncate mt-0.5">
                                {ord.testName} • {formatReferringDoctor(ord.doctorName)}
                              </p>
                            </div>
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ml-2 ${ord.status === 'Completed'
                                  ? 'bg-emerald-500/10 text-emerald-600'
                                  : ord.status === 'In Progress'
                                    ? 'bg-blue-500/10 text-blue-600'
                                    : 'bg-amber-500/10 text-amber-600'
                                }`}
                            >
                              {ord.status}
                            </span>
                          </button>
                        ))
                      ) : (
                        <div className="py-3 text-center text-xs text-outline">
                          No pending orders matching &quot;{orderSearch}&quot;
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Warning / Redirect banner if In Progress or Completed */}
                {orderImportWarning && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${orderImportWarning.type === 'in-progress'
                        ? 'bg-blue-500/10 border-blue-500/30 text-blue-800 dark:text-blue-200'
                        : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                      }`}
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">{orderImportWarning.message}</p>
                      </div>
                    </div>
                    {orderImportWarning.type === 'in-progress' && (
                      <Link
                        href="/dashboard/lab-technician/test-requests"
                        className="cursor-pointer px-2.5 py-1 rounded-lg bg-blue-600 text-white font-bold text-[11px] shrink-0 hover:bg-blue-700 flex items-center gap-1"
                      >
                        <span>Test Requests</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Patient Selection Section */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-outline uppercase tracking-wider">
                    Patient Assignment
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setIsWalkIn(!isWalkIn);
                      setSelectedPatient(null);
                      clearOrderSelection();
                    }}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    {isWalkIn ? '← Pick Registered Patient' : '+ Walk-In Patient'}
                  </button>
                </div>

                {isWalkIn ? (
                  <div className="p-3.5 bg-surface-container/20 rounded-xl border border-outline-variant/10 space-y-3">
                    <div>
                      <label className="block text-[11px] text-outline font-semibold mb-1">
                        Walk-In Patient Name *
                      </label>
                      <input
                        type="text"
                        value={walkInName}
                        onChange={(e) => setWalkInName(e.target.value)}
                        placeholder="e.g., Tariq Mehmood"
                        className="w-full p-2.5 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-outline font-semibold mb-1">
                          Phone Number
                        </label>
                        <input
                          type="tel"
                          value={walkInPhone}
                          onChange={(e) => setWalkInPhone(e.target.value)}
                          placeholder="e.g., 0300-1234567"
                          className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] text-outline font-semibold mb-1">
                          Email Address
                        </label>
                        <input
                          type="email"
                          value={walkInEmail}
                          onChange={(e) => setWalkInEmail(e.target.value)}
                          placeholder="e.g., tariq@example.com"
                          className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] text-outline font-semibold mb-1">
                          Age (Years)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="130"
                          value={walkInAge}
                          onChange={(e) => setWalkInAge(e.target.value)}
                          placeholder="e.g., 34"
                          className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] text-outline font-semibold mb-1">
                          Gender
                        </label>
                        <select
                          value={walkInGender}
                          onChange={(e) => setWalkInGender(e.target.value)}
                          className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                        >
                          <option value="">Select gender...</option>
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-outline font-semibold mb-1">
                        CNIC / Identity No. (Optional)
                      </label>
                      <input
                        type="text"
                        value={walkInCnic}
                        onChange={(e) => setWalkInCnic(e.target.value)}
                        placeholder="e.g., 35202-1234567-1"
                        className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:ring-2 focus:ring-primary/40 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="relative" ref={patientDropdownRef}>
                    {selectedPatient ? (
                      <div className="flex items-center justify-between p-3 border border-primary/30 rounded-xl text-xs bg-primary/5 text-on-surface">
                        <div className="flex items-center gap-2.5 truncate">
                          <div className="p-1.5 rounded-lg bg-primary/10 text-primary">
                            <User className="w-4 h-4" />
                          </div>
                          <div className="truncate">
                            <span className="font-bold text-primary mr-1.5">
                              {selectedPatient.patientId}
                            </span>
                            <span className="font-semibold text-on-surface">{selectedPatient.name}</span>
                            <p className="text-[10px] text-outline truncate">
                              CNIC: {selectedPatient.cnic || 'N/A'} • {selectedPatient.gender}, {selectedPatient.age}y
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPatient(null);
                            clearOrderSelection();
                          }}
                          className="cursor-pointer text-xs font-bold text-rose-500 hover:text-rose-600 px-2 py-1"
                        >
                          Change
                        </button>
                      </div>
                    ) : (
                      <div>
                        <button
                          type="button"
                          onClick={() => setIsPatientDropdownOpen(!isPatientDropdownOpen)}
                          className="cursor-pointer w-full p-2.5 text-left border border-outline-variant/30 rounded-xl text-xs bg-surface-container-lowest text-on-surface flex items-center justify-between focus:ring-2 focus:ring-primary/40 focus:outline-none"
                        >
                          <span className="text-outline">Search and choose patient from registry...</span>
                          <ChevronDown className="w-3.5 h-3.5 text-outline" />
                        </button>

                        {isPatientDropdownOpen && (
                          <div className="absolute top-full left-0 right-0 mt-1 z-50 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-xl max-h-56 overflow-y-auto p-1 space-y-1">
                            <div className="sticky top-0 bg-surface-container-lowest p-1.5 border-b border-outline-variant/10 flex items-center gap-2 z-10">
                              <Search className="w-3.5 h-3.5 text-outline shrink-0" />
                              <input
                                type="text"
                                value={patientSearch}
                                onChange={(e) => setPatientSearch(e.target.value)}
                                placeholder="Search by Name, PAT-ID or CNIC..."
                                className="w-full text-xs bg-transparent focus:outline-none"
                                autoFocus
                              />
                            </div>

                            {filteredPatients.length > 0 ? (
                              filteredPatients.map((p) => (
                                <button
                                  key={p.patientId || p._id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedPatient(p);
                                    setIsPatientDropdownOpen(false);
                                    setPatientSearch('');
                                  }}
                                  className="w-full p-2 text-left rounded-lg hover:bg-surface-container/60 transition-colors flex items-center justify-between text-xs cursor-pointer group"
                                >
                                  <div className="truncate">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-mono font-bold text-primary group-hover:underline">
                                        {p.patientId}
                                      </span>
                                      <span className="font-bold text-on-surface truncate">{p.name}</span>
                                    </div>
                                    <p className="text-[10px] text-outline truncate">
                                      CNIC: {p.cnic || 'N/A'} • {p.gender}, {p.age}y
                                    </p>
                                  </div>
                                </button>
                              ))
                            ) : (
                              <div className="py-3 text-center text-xs text-outline">
                                No patients found matching &quot;{patientSearch}&quot;
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Selected Tests Table Summary */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-outline uppercase tracking-wider">
                    Invoice Items ({selectedTests.length})
                  </span>
                  {selectedTests.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTests([]);
                        clearOrderSelection();
                      }}
                      className="text-xs text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {selectedTests.length === 0 ? (
                  <div className="p-6 text-center border border-dashed border-outline-variant/30 rounded-xl bg-surface-container/20">
                    <FlaskConical className="w-6 h-6 text-outline mx-auto mb-1.5" />
                    <p className="text-xs text-outline font-medium">No diagnostic tests added yet.</p>
                    <p className="text-[11px] text-outline mt-0.5">
                      Check items from the catalog on the right or auto-import from doctor orders.
                    </p>
                  </div>
                ) : (
                  <div className="border border-outline-variant/15 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-surface-container/50 text-outline text-[11px] font-bold">
                        <tr>
                          <th className="p-2.5">Code</th>
                          <th className="p-2.5">Diagnostic Examination</th>
                          <th className="p-2.5 text-right">Price (PKR)</th>
                          <th className="p-2.5 text-center">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/10">
                        {selectedTests.map((test, index) => (
                          <tr key={`${test.testCode}-${index}`} className="hover:bg-surface-container/30">
                            <td className="p-2.5 font-mono font-bold text-primary">{test.testCode}</td>
                            <td className="p-2.5">
                              <span className="font-semibold text-on-surface">{test.testName}</span>
                              <span className="block text-[10px] text-outline">{test.category}</span>
                            </td>
                            <td className="p-2.5 text-right font-bold text-on-surface">
                              Rs. {Number(test.price).toLocaleString()}
                            </td>
                            <td className="p-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => handleRemoveTest(index)}
                                className="cursor-pointer p-1 text-rose-500 hover:bg-rose-500/10 rounded transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* 4. Financial Calculations & Settlement (With Advance Payment) */}
              <div className="bg-surface-container/30 p-4 rounded-xl border border-outline-variant/10 space-y-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-outline">Subtotal Amount:</span>
                  <span className="font-bold text-sm">Rs. {subtotalPKR.toLocaleString()}</span>
                </div>

                <div className="flex justify-between items-center text-xs">
                  <label htmlFor="lab-discount-input" className="text-outline">
                    Concession / Discount (PKR):
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="text-outline text-xs">Rs.</span>
                    <input
                      id="lab-discount-input"
                      type="number"
                      min="0"
                      value={customDiscount}
                      onChange={(e) => setCustomDiscount(e.target.value)}
                      className="w-24 p-1.5 text-right text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>
                </div>

                <div className="flex justify-between items-center text-xs border-t border-outline-variant/10 pt-2">
                  <span className="font-bold text-on-surface">Net Total Payable:</span>
                  <span className="font-bold text-base text-primary">Rs. {netPayablePKR.toLocaleString()}</span>
                </div>

                {/* ADVANCE PAYMENT FIELD (User Request #1) */}
                <div className="p-3 bg-primary/5 rounded-xl border border-primary/20 space-y-2">
                  <div className="flex justify-between items-center">
                    <label htmlFor="lab-advance-input" className="text-xs font-bold text-primary flex items-center gap-1">
                      <Coins className="w-3.5 h-3.5" />
                      Advance Payment Collected (PKR):
                    </label>
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-bold text-primary">Rs.</span>
                      <input
                        id="lab-advance-input"
                        type="number"
                        min="0"
                        max={netPayablePKR}
                        value={advancePayment}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAdvancePayment(val);
                          const num = parseFloat(val) || 0;
                          if (num > 0 && num < netPayablePKR) {
                            setPaymentStatus('Partially Paid');
                          } else if (num >= netPayablePKR && netPayablePKR > 0) {
                            setPaymentStatus('Paid');
                          } else {
                            setPaymentStatus('Unpaid');
                          }
                        }}
                        placeholder="0"
                        className="w-28 p-1.5 text-right text-xs font-bold bg-surface-container-lowest border border-primary/40 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </div>
                  </div>

                  <div className="flex justify-between items-center text-xs pt-1 border-t border-primary/10">
                    <span className="text-outline">Remaining Balance Due:</span>
                    <span
                      className={`font-black ${balanceDuePKR > 0 ? 'text-amber-600 dark:text-amber-400 font-headline' : 'text-emerald-600'
                        }`}
                    >
                      Rs. {balanceDuePKR.toLocaleString()}
                    </span>
                  </div>
                </div>

                {/* Settlement Attributes */}
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-outline uppercase mb-1">
                      Payment Method
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:outline-none"
                    >
                      <option value="Cash">Cash at Counter</option>
                      <option value="Card">Debit / Credit Card</option>
                      <option value="JazzCash">JazzCash</option>
                      <option value="EasyPaisa">EasyPaisa</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Insurance">Health Insurance TPA</option>
                      <option value="Pending">Pending Collection</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-outline uppercase mb-1">
                      Payment Status
                    </label>
                    <select
                      value={paymentStatus}
                      onChange={(e) => {
                        const newStatus = e.target.value;
                        setPaymentStatus(newStatus)
                        if (newStatus === 'Paid') {
                          setAdvancePayment(String(netPayablePKR));
                        } else if (newStatus === 'Unpaid') {
                          setAdvancePayment('0');
                        } else if (newStatus === 'Waived') {
                          setAdvancePayment('0');
                        } else if (newStatus === 'Partially Paid') {
                          setAdvancePayment('0');
                        }
                      }}
                      className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:outline-none"
                    >
                      <option value="Paid">Paid / Full Settlement</option>
                      <option value="Partially Paid">Partially Paid (Advance)</option>
                      <option value="Unpaid">Unpaid / On Account</option>
                      <option value="Waived">Waived / Exempt</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-outline uppercase mb-1">
                    Invoice Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g., Pre-operative diagnostic workup clearance"
                    className="w-full p-2 text-xs bg-surface-container-lowest border border-outline-variant/30 rounded-xl focus:outline-none"
                  />
                </div>
              </div>

              {/* Duplicate Invoice Guard Banner */}
              {existingInvoiceForSelection && (
                <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold ">
                          Invoice {existingInvoiceForSelection.invoiceId} Already Exists (
                          {existingInvoiceForSelection.paymentStatus})
                        </p>
                        <p className="text-[11px] mt-0.5">
                          Total: Rs. {(existingInvoiceForSelection.totalAmount || 0).toLocaleString()} • Balance Due: Rs.{' '}
                          {(existingInvoiceForSelection.balanceDue || 0).toLocaleString()}. Settle or view the existing invoice rather than creating a duplicate.
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(existingInvoiceForSelection.balanceDue || 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => handleCollectBalance(existingInvoiceForSelection)}
                        className="cursor-pointer px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-[11px] hover:bg-emerald-700 transition-all flex items-center gap-1"
                      >
                        <Banknote className="w-3 h-3" />
                        <span>Settle Balance (Rs. {(existingInvoiceForSelection.balanceDue || 0).toLocaleString()})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setViewingInvoice(existingInvoiceForSelection)}
                      className="cursor-pointer px-3 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-on-surface font-semibold text-[11px] hover:bg-surface-container flex items-center gap-1"
                    >
                      <Eye className="w-3 h-3" />
                      <span>View Receipt</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedOrderId('');
                        setSelectedOrderIds([]);
                        setSelectedConsultationId('');
                        setSelectedTests([]);
                        setNotes('');
                        if (queryOrderId || queryOrderIds || queryConsultationId || queryPatientId) {
                          lastAppliedQueryRef.current = '';
                          router.replace('/dashboard/lab-technician/billing', { scroll: false });
                        }
                      }}
                      className="cursor-pointer px-2.5 py-1.5 rounded-lg text-outline hover:text-on-surface text-[11px] font-semibold"
                    >
                      Clear Selection
                    </button>
                  </div>
                </div>
              )}

              {/* Submit Button */}
              <button
                type="button"
                onClick={handleCreateInvoice}
                disabled={isSubmitting || selectedTests.length === 0 || Boolean(existingInvoiceForSelection)}
                className="cursor-pointer w-full py-3 bg-primary text-on-primary rounded-xl font-bold text-sm hover:opacity-90 transition-all flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Compiling Diagnostic Invoice in PKR...
                  </>
                ) : (
                  <>
                    <Receipt className="w-4 h-4" />
                    Finalize &amp; Issue Lab Bill (Net Total: Rs. {balanceDuePKR.toLocaleString()})
                  </>
                )}
              </button>
            </div>

            {/* Right Column: Diagnostic Test Catalog Checklist with PKR Rates */}
            <div className="lg:col-span-6 bg-surface-container-lowest p-5 md:p-6 rounded-2xl border border-outline-variant/10 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-outline-variant/10 pb-3">
                <div>
                  <h2 className="text-base font-bold font-headline flex items-center gap-2">
                    <FlaskConical className="w-4 h-4 text-primary" />
                    Diagnostic Test Catalog ({catalog.length})
                  </h2>
                  <p className="text-xs text-outline">Select one or multiple tests to append to current invoice.</p>
                </div>

                {/* Catalog Search */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-outline absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder="Filter test catalog..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-surface-container/40 border border-outline-variant/30 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>

              {/* Tests Grid */}
              <div className="space-y-2 max-h-[580px] overflow-y-auto pr-1">
                {filteredCatalog.map((test) => {
                  const isChecked = selectedTests.some(
                    (t) => t.testCode === test.testCode && t.testName === test.testName
                  );

                  return (
                    <div
                      key={test.testCode || test._id}
                      onClick={() => handleToggleTest(test)}
                      className={`cursor-pointer p-3 rounded-xl border transition-all flex items-center justify-between ${isChecked
                          ? 'border-primary bg-primary/5 text-on-surface shadow-xs'
                          : 'border-outline-variant/15 hover:border-outline-variant/40 bg-surface-container/20'
                        }`}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center transition-colors ${isChecked ? 'bg-primary text-on-primary' : 'border border-outline-variant/40'
                            }`}
                        >
                          {isChecked && <Check className="w-3.5 h-3.5" />}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-primary">{test.testCode}</span>
                            <span className="text-xs font-bold text-on-surface">{test.testName}</span>
                          </div>
                          <span className="text-[10px] text-outline font-medium">{test.category}</span>
                        </div>
                      </div>

                      <div className="text-right">
                        <span className="text-xs font-black text-on-surface block">
                          Rs. {Number(test.price).toLocaleString()}
                        </span>
                        <span className="text-[9px] text-outline uppercase font-semibold">Standard Tariff</span>
                      </div>
                    </div>
                  );
                })}

                {filteredCatalog.length === 0 && (
                  <div className="py-8 text-center text-xs text-outline">
                    No diagnostic tests found matching &quot;{catalogSearch}&quot;
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Persistent Transactions Ledger */}
          <div className="bg-surface-container-lowest p-5 md:p-6 rounded-2xl border border-outline-variant/10 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-outline-variant/10 pb-4">
              <div>
                <h2 className="text-lg font-bold font-headline flex items-center gap-2">
                  <FileText className="w-5 h-5 text-primary" />
                  Diagnostic Billing Ledger &amp; Invoices
                </h2>
                <p className="text-xs text-outline">
                  Real-time MongoDB invoice records, advance payment tracking, and receipt generation.
                </p>
              </div>

              {/* Search & Status Filters */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-outline absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    value={ledgerSearch}
                    onChange={(e) => {
                      setLedgerSearch(e.target.value);
                      setLedgerPage(1);
                    }}
                    placeholder="Search invoices by ID, Patient, Order..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-surface-container/40 border border-outline-variant/30 rounded-xl focus:outline-none focus:ring-1 focus:ring-primary w-60"
                  />
                </div>

                <div className="flex items-center bg-surface-container/40 p-1 rounded-xl border border-outline-variant/20">
                  {['all', 'Paid', 'Partially Paid', 'Unpaid', 'Waived'].map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setStatusFilter(st);
                        setLedgerPage(1);
                      }}
                      className={`cursor-pointer px-3 py-1 rounded-lg text-xs font-semibold capitalize transition-all ${statusFilter === st
                          ? 'bg-surface-container-lowest text-primary shadow-xs font-bold'
                          : 'text-outline hover:text-on-surface'
                        }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Invoices Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-container/40 text-outline text-[11px] font-bold">
                  <tr>
                    <th className="p-3">Invoice ID</th>
                    <th className="p-3">Date</th>
                    <th className="p-3">Patient</th>
                    <th className="p-3">Order Ref</th>
                    <th className="p-3">Tests Billed</th>
                    <th className="p-3 text-right">Net Total</th>
                    <th className="p-3 text-right">Amount Paid</th>
                    <th className="p-3 text-right">Balance Due</th>
                    <th className="p-3">Method</th>
                    <th className="p-3 text-center">Status</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {ledgerPagination.pageItems.map((inv) => (
                    <tr key={inv.invoiceId || inv._id} className="hover:bg-surface-container/30 transition-colors">
                      <td className="p-3 font-mono font-bold text-primary">{inv.invoiceId}</td>
                      <td className="p-3 text-outline">{inv.date}</td>
                      <td className="p-3">
                        <span className="font-bold text-on-surface">{inv.patientName}</span>
                        <span className="block text-[10px] text-outline font-mono">
                          {inv.patientId}
                          {inv.patientId === 'WALK-IN' && inv.patientDetails?.phone
                            ? ` • ${inv.patientDetails.phone}`
                            : ''}
                        </span>
                      </td>
                      <td className="p-3 font-mono text-[11px] text-outline">
                        {inv.orderIds?.length > 1 ? (
                          <div className="space-y-0.5">
                            <span className="bg-primary/5 text-primary px-1.5 py-0.5 rounded font-semibold inline-block">
                              {inv.orderIds.join(', ')}
                            </span>
                            {inv.consultationId && (
                              <span className="block text-[9px] text-outline">{inv.consultationId}</span>
                            )}
                          </div>
                        ) : inv.orderId ? (
                          <span className="bg-primary/5 text-primary px-1.5 py-0.5 rounded font-semibold">
                            {inv.orderId}
                          </span>
                        ) : (
                          'Direct'
                        )}
                      </td>
                      <td className="p-3">
                        <span className="font-semibold text-on-surface">
                          {inv.tests?.length || 0} test{inv.tests?.length !== 1 ? 's' : ''}
                        </span>
                        <span className="block text-[10px] text-outline truncate max-w-xs">
                          {inv.tests?.map((t) => t.testName).join(', ')}
                        </span>
                      </td>
                      <td className="p-3 text-right font-black text-on-surface">
                        Rs. {(inv.totalAmount || 0).toLocaleString()}
                      </td>
                      <td className="p-3 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                        Rs. {(inv.paidAmount ?? inv.advancePaid ?? 0).toLocaleString()}
                      </td>
                      <td className="p-3 text-right font-black text-amber-600 dark:text-amber-400">
                        Rs. {(inv.balanceDue || 0).toLocaleString()}
                      </td>
                      <td className="p-3 font-medium text-outline">{inv.paymentMethod}</td>
                      <td className="p-3 text-center">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold ${inv.paymentStatus === 'Paid'
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                              : inv.paymentStatus === 'Waived'
                                ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                                : inv.paymentStatus === 'Partially Paid'
                                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            }`}
                        >
                          {inv.paymentStatus}
                        </span>
                      </td>
                      <td className="p-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {inv.balanceDue > 0 && (
                            <button
                              type="button"
                              onClick={() => handleCollectBalance(inv)}
                              title="Collect remaining balance"
                              className="cursor-pointer px-2 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 text-[10px] font-bold transition-colors"
                            >
                              Settle
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setViewingInvoice(inv)}
                            title="View Receipt"
                            className="cursor-pointer p-1.5 rounded-lg border border-outline-variant/20 hover:bg-surface-container text-outline hover:text-on-surface transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleTogglePaymentStatus(inv)}
                            title={`Mark as ${inv.paymentStatus === 'Paid' ? 'Unpaid' : 'Paid'}`}
                            className="cursor-pointer px-2 py-1 rounded-lg border border-outline-variant/20 hover:bg-surface-container text-[10px] font-bold text-outline hover:text-primary transition-colors"
                          >
                            {inv.paymentStatus === 'Paid' ? 'Mark Unpaid' : 'Mark Paid'}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleVoidInvoice(inv)}
                            title="Void Bill"
                            className="cursor-pointer p-1.5 rounded-lg border border-outline-variant/20 hover:bg-rose-500/10 text-outline hover:text-rose-500 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}

                  {filteredInvoices.length === 0 && (
                    <tr>
                      <td colSpan="11" className="p-8 text-center text-outline text-xs">
                        {isLoading ? 'Loading invoices from MongoDB...' : 'No invoices found matching criteria.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {ledgerPagination.totalPages > 1 && (
              <div className="pt-3 border-t border-outline-variant/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span className="text-xs text-outline font-medium">
                  Showing {ledgerPagination.startItem}–{ledgerPagination.endItem} of{' '}
                  {ledgerPagination.totalItems} {ledgerPagination.totalItems === 1 ? 'invoice' : 'invoices'}
                </span>

                <nav aria-label="Diagnostic billing ledger pagination" className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    disabled={ledgerPagination.currentPage <= 1}
                    onClick={() => setLedgerPage(Math.max(1, ledgerPagination.currentPage - 1))}
                    className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>

                  {ledgerPageNumbers.map((token, idx) =>
                    token === '...' ? (
                      <span key={`ledger-ellipsis-${idx}`} className="px-1.5 text-xs text-outline select-none">
                        ...
                      </span>
                    ) : (
                      <button
                        key={token}
                        type="button"
                        onClick={() => setLedgerPage(token)}
                        aria-current={token === ledgerPagination.currentPage ? 'page' : undefined}
                        className={`cursor-pointer min-w-[30px] px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                          token === ledgerPagination.currentPage
                            ? 'bg-primary text-on-primary shadow-xs'
                            : 'border border-outline-variant/30 bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                        }`}
                      >
                        {token}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    disabled={ledgerPagination.currentPage >= ledgerPagination.totalPages}
                    onClick={() =>
                      setLedgerPage(Math.min(ledgerPagination.totalPages, ledgerPagination.currentPage + 1))
                    }
                    className="cursor-pointer px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center gap-1"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </nav>
              </div>
            )}
          </div>
        </div>

        {/* View Invoice Modal */}
        {viewingInvoice && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 backdrop-blur-xs animate-in fade-in">
            <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
              <div className="p-4 border-b border-outline-variant/10 flex items-center justify-between bg-surface-container/30 shrink-0">
                <div className="flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-primary" />
                  <span className="font-bold text-sm">Diagnostic Payment Receipt</span>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingInvoice(null)}
                  className="cursor-pointer p-1 rounded-lg hover:bg-surface-container text-outline"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div ref={receiptPrintRef} className="p-6 space-y-4 text-xs overflow-y-auto flex-1">
                {/* Header Info */}
                <div className="flex justify-between items-start border-b border-outline-variant/10 pb-3">
                  <div>
                    <h3 className="text-base font-bold font-headline text-primary">RoleMed Diagnostics</h3>
                    <p className="text-[11px] text-outline">Clinical Pathology &amp; Diagnostic Wing</p>
                    <p className="text-[10px] text-outline font-mono mt-0.5">Billed by: {viewingInvoice.billedBy || 'Lab Staff'}</p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono font-bold text-sm text-primary block">{viewingInvoice.invoiceId}</span>
                    <span className="text-[10px] text-outline">{viewingInvoice.date}</span>
                    {viewingInvoice.orderIds?.length > 1 ? (
                      <span className="block text-[10px] text-outline font-mono">
                        Orders: {viewingInvoice.orderIds.join(', ')}
                        {viewingInvoice.consultationId ? ` (${viewingInvoice.consultationId})` : ''}
                      </span>
                    ) : viewingInvoice.orderId ? (
                      <span className="block text-[10px] text-outline font-mono">Order: {viewingInvoice.orderId}</span>
                    ) : null}
                  </div>
                </div>

                {/* Patient Demographics */}
                <div className="bg-surface-container/30 p-3 rounded-xl border border-outline-variant/10 flex justify-between items-start gap-3">
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-outline uppercase font-semibold block">Patient Demographics</span>
                    <span className="font-bold text-sm block">{viewingInvoice.patientName}</span>
                    {viewingInvoice.patientDetails &&
                      (viewingInvoice.patientDetails.gender ||
                        viewingInvoice.patientDetails.age !== undefined ||
                        viewingInvoice.patientDetails.phone ||
                        viewingInvoice.patientDetails.email ||
                        viewingInvoice.patientDetails.cnic) && (
                        <div className="text-[10px] text-outline space-y-0.5 pt-0.5">
                          {(viewingInvoice.patientDetails.gender ||
                            viewingInvoice.patientDetails.age !== undefined ||
                            viewingInvoice.patientDetails.phone) && (
                              <p>
                                {[
                                  viewingInvoice.patientDetails.gender,
                                  viewingInvoice.patientDetails.age !== undefined
                                    ? `${viewingInvoice.patientDetails.age} yrs`
                                    : '',
                                  viewingInvoice.patientDetails.phone,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')}
                              </p>
                            )}
                          {(viewingInvoice.patientDetails.email || viewingInvoice.patientDetails.cnic) && (
                            <p>
                              {[
                                viewingInvoice.patientDetails.email
                                  ? `Email: ${viewingInvoice.patientDetails.email}`
                                  : '',
                                viewingInvoice.patientDetails.cnic
                                  ? `CNIC: ${viewingInvoice.patientDetails.cnic}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                            </p>
                          )}
                        </div>
                      )}
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-[10px] text-outline uppercase font-semibold block">Patient ID</span>
                    <span className="font-mono font-bold text-xs">{viewingInvoice.patientId}</span>
                  </div>
                </div>

                {/* Itemized Tests */}
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-outline uppercase tracking-wider block">
                    Diagnostic Examinations
                  </span>
                  <div className="border border-outline-variant/15 rounded-xl overflow-hidden">
                    <table className="w-full text-left">
                      <thead className="bg-surface-container/50 text-[10px] text-outline font-bold">
                        <tr>
                          <th className="p-2">Examination</th>
                          <th className="p-2 text-right">Fee (PKR)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/10">
                        {viewingInvoice.tests?.map((t, idx) => (
                          <tr key={idx}>
                            <td className="p-2">
                              <span className="font-semibold text-on-surface">{t.testName}</span>
                              <span className="block text-[9px] text-outline font-mono">{t.testCode} • {t.category}</span>
                            </td>
                            <td className="p-2 text-right font-bold">
                              Rs. {(t.price || 0).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Totals Summary */}
                <div className="bg-surface-container/40 p-3 rounded-xl border border-outline-variant/10 space-y-1.5">
                  <div className="flex justify-between text-outline text-[11px]">
                    <span>Subtotal:</span>
                    <span>Rs. {(viewingInvoice.subtotal || 0).toLocaleString()}</span>
                  </div>
                  {viewingInvoice.discount > 0 && (
                    <div className="flex justify-between text-emerald-600 text-[11px]">
                      <span>Discount / Waiver:</span>
                      <span>- Rs. {viewingInvoice.discount.toLocaleString()}</span>
                    </div>
                  )}
                  <div className="border-t border-outline-variant/15 pt-1.5 flex justify-between items-center font-bold text-sm">
                    <span className="font-headline">Net Total:</span>
                    <span className="text-on-surface font-headline font-black">
                      Rs. {(viewingInvoice.totalAmount || 0).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between text-emerald-600 dark:text-emerald-400 text-[11px]">
                    <span>Advance / Amount Paid:</span>
                    <span className="font-bold">
                      Rs. {(viewingInvoice.paidAmount ?? viewingInvoice.advancePaid ?? 0).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between text-amber-600 dark:text-amber-400 text-[11px] font-bold">
                    <span>Balance Due:</span>
                    <span>Rs. {(viewingInvoice.balanceDue || 0).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between items-center pt-1 text-[10px] text-outline">
                    <span>Payment Method: {viewingInvoice.paymentMethod}</span>
                    <span
                      className={`font-bold px-2 py-0.5 rounded-full ${viewingInvoice.paymentStatus === 'Paid'
                          ? 'bg-emerald-500/10 text-emerald-600'
                          : viewingInvoice.paymentStatus === 'Waived'
                            ? 'bg-indigo-500/10 text-indigo-600'
                            : viewingInvoice.paymentStatus === 'Partially Paid'
                              ? 'bg-amber-500/15 text-amber-600'
                              : 'bg-rose-500/10 text-rose-600'
                        }`}
                    >
                      {viewingInvoice.paymentStatus}
                    </span>
                  </div>
                </div>

                {viewingInvoice.notes && (
                  <p className="text-[11px] text-outline italic">Notes: {viewingInvoice.notes}</p>
                )}
              </div>

              {/* Footer Controls */}
              <div className="p-4 border-t border-outline-variant/10 bg-surface-container/20 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 print:hidden">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      printElementInIframe(
                        receiptPrintRef.current,
                        `Lab Receipt - ${viewingInvoice.invoiceId}`
                      )
                    }
                    className="cursor-pointer px-4 py-2 border border-outline-variant/30 rounded-xl font-bold hover:bg-surface-container flex items-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print Receipt
                  </button>
                  {viewingInvoice.patientId && viewingInvoice.patientId !== 'WALK-IN' && (
                    <button
                      type="button"
                      onClick={() => setDossierPatientId(viewingInvoice.patientId)}
                      className="cursor-pointer px-3 py-2 border border-outline-variant/30 rounded-xl font-semibold text-primary hover:bg-surface-container flex items-center gap-1.5"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Print Lab Report
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setViewingInvoice(null)}
                  className="cursor-pointer px-4 py-2 bg-primary text-on-primary rounded-xl font-bold hover:opacity-90 transition-all"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Unified Patient Dossier Print Modal */}
        {dossierPatientId && (
          <PatientDossierPrintModal
            patientId={dossierPatientId}
            isOpen={Boolean(dossierPatientId)}
            initialPreset="lab_report"
            onClose={() => setDossierPatientId(null)}
          />
        )}

        <Footer />
      </main>
    </div>
  );
}

export default function LabBillingPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center min-h-screen bg-background">
          <div className="flex items-center gap-2 text-sm text-outline">
            <RefreshCw className="w-4 h-4 animate-spin text-primary" />
            <span>Loading Diagnostic Cashier POS...</span>
          </div>
        </div>
      }
    >
      <DepartmentBillingGate
        department="Laboratory"
        SidebarComponent={Sidebar}
        portalTitle="Diagnostic Laboratory Final Consolidated Cashier Desk"
        fallbackHref="/dashboard/lab-technician/test-requests"
        fallbackLabel="Go to Test Requests"
        allowWalkInInMergedMode
      >
        <LabBillingInner />
      </DepartmentBillingGate>
    </Suspense>
  );
}
