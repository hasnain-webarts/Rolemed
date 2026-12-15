"use client";

import { useState, useEffect, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import {
  FlaskConical,
  Search,
  Plus,
  Edit2,
  Trash2,
  Check,
  X,
  RefreshCw,
  Coins,
  Clock,
  Layers,
  Activity,
  Sliders,
  AlertCircle,
  Eye,
  CheckCircle2,
} from 'lucide-react';
import Sidebar from '@/components/Lab_Technician_Sidebar';
import Footer from '@/components/Footer';
import { slugifyMetricKey, normalizeCatalogMetrics } from '@/lib/labCatalogUtils';

const CATEGORIES = [
  'All',
  'Hematology',
  'Biochemistry',
  'Pathology',
  'Microbiology',
  'Endocrinology',
  'Radiology',
  'Cardiology',
  'General Diagnostic',
];

export default function LabTestCatalogPage() {
  const { data: session } = useSession();
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [notification, setNotification] = useState(null);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTest, setEditingTest] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Form State
  const [testCode, setTestCode] = useState('');
  const [testName, setTestName] = useState('');
  const [category, setCategory] = useState('General Diagnostic');
  const [price, setPrice] = useState(500);
  const [specimenType, setSpecimenType] = useState('Whole Blood (EDTA)');
  const [turnaroundHours, setTurnaroundHours] = useState(4);
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [metrics, setMetrics] = useState([]);

  // Detail Drawer / Viewer
  const [viewingTest, setViewingTest] = useState(null);

  const showNotice = (type, message) => {
    setNotification({ type, message });
    setTimeout(() => setNotification(null), 4500);
  };

  // Fetch Catalog Data
  useEffect(() => {
    let ignore = false;
    async function fetchTests() {
      setLoading(true);
      try {
        const res = await fetch('/api/lab/tests', { cache: 'no-store' });
        const data = await res.json();
        if (!ignore && data.success) {
          setTests(data.tests || []);
        }
      } catch (err) {
        console.error('Error fetching test catalog:', err);
        if (!ignore) showNotice('error', 'Failed to load diagnostic catalog from server');
      } finally {
        if (!ignore) setLoading(false);
      }
    }

    fetchTests();
    return () => {
      ignore = true;
    };
  }, [refreshKey]);

  // Open Create Modal
  const handleOpenCreate = () => {
    setEditingTest(null);
    setTestCode(`T-${Math.floor(100 + Math.random() * 900)}`);
    setTestName('');
    setCategory('General Diagnostic');
    setPrice(500);
    setSpecimenType('Whole Blood (EDTA)');
    setTurnaroundHours(4);
    setDescription('');
    setIsActive(true);
    setMetrics([
      { name: 'Primary Finding', key: 'primaryfinding', unit: '', referenceRange: 'Normal', fieldType: 'text', options: [], optionsText: '', isRequired: true, _preserveKey: false },
    ]);
    setIsModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (test) => {
    setEditingTest(test);
    setTestCode(test.testCode);
    setTestName(test.testName);
    setCategory(test.category || 'General Diagnostic');
    setPrice(test.price || 0);
    setSpecimenType(test.specimenType || 'Whole Blood (EDTA)');
    setTurnaroundHours(test.turnaroundHours || 4);
    setDescription(test.description || '');
    setIsActive(test.isActive !== false);
    setMetrics(
      Array.isArray(test.metrics)
        ? test.metrics.map((m) => ({
            ...m,
            fieldType: ['number', 'text', 'select'].includes(m.fieldType) ? m.fieldType : 'number',
            options: Array.isArray(m.options) ? m.options : [],
            optionsText: Array.isArray(m.options) ? m.options.join(', ') : '',
            isRequired: m.isRequired !== false,
            _preserveKey: Boolean(m.key),
          }))
        : []
    );
    setIsModalOpen(true);
  };

  // Metric Builder Helpers
  const handleAddMetric = () => {
    setMetrics((prev) => [
      ...prev,
      { name: '', key: '', unit: '', referenceRange: '', fieldType: 'number', options: [], optionsText: '', isRequired: true, _preserveKey: false },
    ]);
  };

  const handleUpdateMetric = (index, field, value) => {
    setMetrics((prev) => {
      const copy = [...prev];
      const updatedRow = { ...copy[index], [field]: value };
      if (field === 'name' && !updatedRow._preserveKey) {
        updatedRow.key = slugifyMetricKey(value);
      } else if (field === 'optionsText') {
        updatedRow.options = String(value || '')
          .split(',')
          .map((opt) => opt.trim())
          .filter(Boolean);
      } else if (field === 'fieldType' && value === 'select' && !updatedRow.optionsText) {
        updatedRow.optionsText = Array.isArray(updatedRow.options) ? updatedRow.options.join(', ') : '';
      }
      copy[index] = updatedRow;
      return copy;
    });
  };

  const handleRemoveMetric = (index) => {
    setMetrics((prev) => prev.filter((_, i) => i !== index));
  };

  // Save Test (Create or Update)
  const handleSaveTest = async (e) => {
    e.preventDefault();
    if (!testCode || !testName) {
      showNotice('error', 'Test code and test name are required');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        testCode: testCode.trim().toUpperCase(),
        testName: testName.trim(),
        category,
        price: Number(price) || 0,
        specimenType: specimenType.trim(),
        turnaroundHours: Number(turnaroundHours) || 4,
        description: description.trim(),
        isActive,
        metrics: normalizeCatalogMetrics(metrics),
      };

      const url = editingTest ? `/api/lab/tests/${editingTest._id || editingTest.testCode}` : '/api/lab/tests';
      const method = editingTest ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save diagnostic test');
      }

      showNotice('success', editingTest ? `Updated '${payload.testName}' tariff successfully` : `Added '${payload.testName}' to diagnostic catalog`);
      setIsModalOpen(false);
      setRefreshKey((k) => k + 1);
    } catch (err) {
      console.error('Save test error:', err);
      showNotice('error', err.message || 'Error saving test');
    } finally {
      setSubmitting(false);
    }
  };

  // Toggle Active Status
  const handleToggleActive = async (test) => {
    try {
      const nextActive = !test.isActive;
      const res = await fetch(`/api/lab/tests/${test._id || test.testCode}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update test status');
      }
      showNotice('success', `Test '${test.testName}' marked as ${nextActive ? 'Active' : 'Disabled'}`);
      setRefreshKey((k) => k + 1);
    } catch (err) {
      showNotice('error', err.message || 'Error updating status');
    }
  };

  // Delete Test
  const handleDeleteTest = async (test) => {
    if (!confirm(`Are you sure you want to remove '${test.testName}' (${test.testCode}) from the catalog?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/lab/tests/${test._id || test.testCode}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to delete test');
      }
      showNotice('success', `Test '${test.testName}' removed from catalog`);
      setRefreshKey((k) => k + 1);
    } catch (err) {
      showNotice('error', err.message || 'Error deleting test');
    }
  };

  // Filtered Tests
  const filteredTests = useMemo(() => {
    return tests.filter((t) => {
      if (selectedCategory !== 'All' && t.category !== selectedCategory) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      const code = (t.testCode || '').toLowerCase();
      const name = (t.testName || '').toLowerCase();
      const cat = (t.category || '').toLowerCase();
      const spec = (t.specimenType || '').toLowerCase();
      return code.includes(q) || name.includes(q) || cat.includes(q) || spec.includes(q);
    });
  }, [tests, selectedCategory, searchQuery]);

  // Catalog Summary Metrics
  const metricsSummary = useMemo(() => {
    const total = tests.length;
    const active = tests.filter((t) => t.isActive !== false).length;
    const categoriesCount = new Set(tests.map((t) => t.category)).size;
    const avgPrice = total > 0 ? Math.round(tests.reduce((s, t) => s + (t.price || 0), 0) / total) : 0;
    const turnaroundValues = tests
      .map((t) => Number(t.turnaroundHours))
      .filter((n) => Number.isFinite(n) && n > 0);
    const turnaroundSla =
      turnaroundValues.length === 0
        ? '—'
        : Math.min(...turnaroundValues) === Math.max(...turnaroundValues)
          ? `${Math.min(...turnaroundValues)} hrs`
          : `${Math.min(...turnaroundValues)} - ${Math.max(...turnaroundValues)} hrs`;
    return { total, active, categoriesCount, avgPrice, turnaroundSla };
  }, [tests]);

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
                  <FlaskConical className="w-6 h-6" />
                </div>
                <div>
                  <h1 className="text-2xl font-bold font-headline tracking-tight">
                    Diagnostic Test Catalog &amp; Tariff Management
                  </h1>
                  <p className="text-sm text-outline">
                    Configure clinical laboratory investigations, normal reference ranges, specimen requirements, and charges in PKR.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setRefreshKey((k) => k + 1)}
                disabled={loading}
                className="cursor-pointer px-3.5 py-2 border border-outline-variant/30 rounded-xl text-xs font-semibold hover:bg-surface-container flex items-center gap-2 transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={handleOpenCreate}
                className="cursor-pointer px-4 py-2 bg-primary hover:bg-primary/90 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-xs transition"
              >
                <Plus className="w-4 h-4" />
                <span>Add Diagnostic Test</span>
              </button>
            </div>
          </div>

          {/* Alert Notification */}
          {notification && (
            <div
              className={`p-4 rounded-xl border text-sm font-semibold flex items-center justify-between animate-in fade-in ${notification.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-700'
                : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                }`}
            >
              <div className="flex items-center gap-2">
                {notification.type === 'error' ? (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                ) : (
                  <Check className="w-4 h-4 shrink-0" />
                )}
                <span>{notification.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotification(null)}
                className="p-1 rounded-lg hover:bg-black/5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Quick Metrics Bar in PKR */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Total Tests</span>
                <FlaskConical className="w-4 h-4 text-primary" />
              </div>
              <p className="text-2xl font-black font-headline text-slate-900">{metricsSummary.total}</p>
              <p className="text-[11px] text-slate-400 mt-0.5">{metricsSummary.active} actively available</p>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Clinical Categories</span>
                <Layers className="w-4 h-4 text-purple-600" />
              </div>
              <p className="text-2xl font-black font-headline text-slate-900">{metricsSummary.categoriesCount}</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Specialized laboratory sections</p>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Average Tariff</span>
                <Coins className="w-4 h-4 text-amber-500" />
              </div>
              <p className="text-2xl font-black font-headline text-emerald-600">
                Rs. {metricsSummary.avgPrice}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">Mean investigation rate (PKR)</p>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider">Turnaround SLA</span>
                <Clock className="w-4 h-4 text-blue-500" />
              </div>
              <p className="text-2xl font-black font-headline text-slate-900">{metricsSummary.turnaroundSla}</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Standard clinical report release</p>
            </div>
          </div>

          {/* Filters Bar & Category Pills */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              {/* Category Pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 max-w-full">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`cursor-pointer px-3.5 py-1.5 rounded-xl text-xs font-bold transition shrink-0 ${selectedCategory === cat
                      ? 'bg-primary text-white shadow-xs'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {/* Search Box */}
              <div className="relative shrink-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search code, test name, or specimen..."
                  className="pl-9 pr-4 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:ring-primary focus:border-primary w-full sm:w-64 font-medium"
                />
              </div>
            </div>
          </div>

          {/* Diagnostic Catalog Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50/80 text-slate-500 text-[11px] font-bold border-b border-slate-200 uppercase tracking-wider">
                  <tr>
                    <th className="p-3.5">Code</th>
                    <th className="p-3.5">Diagnostic Test</th>
                    <th className="p-3.5">Category</th>
                    <th className="p-3.5">Specimen Type</th>
                    <th className="p-3.5">Turnaround</th>
                    <th className="p-3.5 text-right">Tariff (PKR)</th>
                    <th className="p-3.5 text-center">Parameters</th>
                    <th className="p-3.5 text-center">Status</th>
                    <th className="p-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTests.map((test) => (
                    <tr key={test._id || test.testCode} className="hover:bg-slate-50/60 transition-colors">
                      <td className="p-3.5 font-mono font-bold text-slate-800">
                        {test.testCode}
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-slate-900 text-xs">{test.testName}</div>
                        {test.description && (
                          <div className="text-[11px] text-slate-400 line-clamp-1">{test.description}</div>
                        )}
                      </td>
                      <td className="p-3.5">
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200/60">
                          {test.category}
                        </span>
                      </td>
                      <td className="p-3.5 text-slate-600 font-medium">
                        {test.specimenType || 'Whole Blood'}
                      </td>
                      <td className="p-3.5 text-slate-500">
                        {test.turnaroundHours || 4} hrs
                      </td>
                      <td className="p-3.5 text-right font-mono font-bold text-emerald-700 text-sm whitespace-nowrap">
                        Rs. {test.price?.toLocaleString()}
                      </td>
                      <td className="p-3.5 text-center">
                        <span className="inline-block px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700">
                          {test.metrics?.length || 0} fields
                        </span>
                      </td>
                      <td className="p-3.5 text-center">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(test)}
                          className={`cursor-pointer px-2.5 py-1 rounded-full text-[10px] font-bold transition ${test.isActive !== false
                            ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                            : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                            }`}
                        >
                          {test.isActive !== false ? 'Active' : 'Disabled'}
                        </button>
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewingTest(test)}
                            className="cursor-pointer p-1.5 hover:bg-slate-100 text-slate-500 hover:text-slate-700 rounded-lg transition"
                            title="View Clinical Parameters & Reference Ranges"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(test)}
                            className="cursor-pointer p-1.5 hover:bg-slate-100 text-primary rounded-lg transition"
                            title="Edit Test & Rate"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTest(test)}
                            className="cursor-pointer p-1.5 hover:bg-rose-50 text-rose-500 rounded-lg transition"
                            title="Remove from Catalog"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}

                  {filteredTests.length === 0 && (
                    <tr>
                      <td colSpan="9" className="py-12 text-center text-slate-400">
                        {loading ? 'Loading diagnostic investigations...' : 'No diagnostic tests found matching criteria.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <Footer />
      </main>

      {/* Detail Parameters Drawer / Modal */}
      {viewingTest && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="font-mono text-xs font-bold text-primary block">{viewingTest.testCode}</span>
                <h3 className="text-base font-bold text-slate-800">{viewingTest.testName}</h3>
              </div>
              <button
                type="button"
                onClick={() => setViewingTest(null)}
                className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">Category</span>
                  <span className="font-semibold text-slate-800">{viewingTest.category}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">Tariff Rate</span>
                  <span className="font-bold text-emerald-700">Rs. {viewingTest.price}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">Specimen</span>
                  <span className="font-semibold text-slate-800">{viewingTest.specimenType}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">Turnaround SLA</span>
                  <span className="font-semibold text-slate-800">{viewingTest.turnaroundHours} hours</span>
                </div>
              </div>

              <div>
                <span className="font-bold text-slate-800 block mb-2">Clinical Parameters &amp; Reference Ranges</span>
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-400 border-b border-slate-200">
                      <tr>
                        <th className="p-2">Parameter</th>
                        <th className="p-2">Unit</th>
                        <th className="p-2">Normal Range</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(viewingTest.metrics || []).map((m, idx) => (
                        <tr key={idx}>
                          <td className="p-2 font-semibold text-slate-800">{m.name}</td>
                          <td className="p-2 font-mono text-slate-500">{m.unit || '—'}</td>
                          <td className="p-2 text-slate-600">{m.referenceRange || 'Clinical interpretation'}</td>
                        </tr>
                      ))}
                      {(!viewingTest.metrics || viewingTest.metrics.length === 0) && (
                        <tr>
                          <td colSpan="3" className="p-4 text-center text-slate-400 italic">
                            No discrete sub-parameters configured. Findings recorded as qualitative narrative.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setViewingTest(null)}
                className="px-4 py-2 border border-slate-200 hover:bg-slate-50 rounded-xl text-xs font-semibold text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Test Modal with Parameter Builder */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200">
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-5 h-5 text-primary" />
                <h3 className="text-base font-bold text-slate-800">
                  {editingTest ? `Edit Diagnostic Test (${editingTest.testCode})` : 'Register New Diagnostic Investigation'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveTest} className="p-6 overflow-y-auto space-y-5 flex-1 text-xs">
              {/* Primary Details Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-700 font-bold mb-1">
                    Test Code * {editingTest && <span className="text-[10px] font-normal text-slate-400">(locked on edit)</span>}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingTest)}
                    value={testCode}
                    onChange={(e) => setTestCode(e.target.value.toUpperCase())}
                    placeholder="e.g. T-CBC, T-LFT"
                    className={`w-full px-3 py-2 border border-slate-200 rounded-xl font-mono font-bold focus:ring-primary focus:border-primary uppercase ${
                      editingTest ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : 'bg-slate-50'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Test Name *</label>
                  <input
                    type="text"
                    required
                    value={testName}
                    onChange={(e) => setTestName(e.target.value)}
                    placeholder="e.g. Complete Blood Count (CBC) with ESR"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-semibold focus:ring-primary focus:border-primary"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Category *</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:ring-primary focus:border-primary"
                  >
                    {CATEGORIES.filter((c) => c !== 'All').map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Hospital Tariff Rate (PKR) *</label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-xs font-bold text-slate-400">Rs.</span>
                    <input
                      type="number"
                      required
                      min="0"
                      step="50"
                      value={price}
                      onChange={(e) => setPrice(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold font-mono focus:ring-primary focus:border-primary"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Specimen / Sample Type</label>
                  <input
                    type="text"
                    value={specimenType}
                    onChange={(e) => setSpecimenType(e.target.value)}
                    placeholder="e.g. Whole Blood (EDTA), Serum, Urine"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-primary focus:border-primary"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Turnaround Target (Hours)</label>
                  <input
                    type="number"
                    min="1"
                    max="168"
                    value={turnaroundHours}
                    onChange={(e) => setTurnaroundHours(Math.max(1, Number(e.target.value) || 4))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-primary focus:border-primary"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">Description / Clinical Indication</label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Clinical purpose, indications, preparation requirements..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-primary focus:border-primary"
                />
              </div>

              {/* Dynamic Parameter Metrics Builder */}
              <div className="border-t border-slate-100 pt-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="font-bold text-slate-800 text-sm block">Clinical Parameters &amp; Normal Ranges</span>
                    <span className="text-[11px] text-slate-400">
                      Define discrete laboratory metrics that technologists will enter upon analysis.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddMetric}
                    className="cursor-pointer px-3 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 rounded-lg font-bold text-xs flex items-center gap-1 border border-purple-200 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Parameter</span>
                  </button>
                </div>

                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {metrics.map((m, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2"
                    >
                      <div className="grid grid-cols-12 gap-2 items-center">
                        <div className="col-span-4">
                          <input
                            type="text"
                            required
                            placeholder="e.g. Hemoglobin (Hb)"
                            value={m.name}
                            onChange={(e) => handleUpdateMetric(idx, 'name', e.target.value)}
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold focus:ring-primary"
                          />
                        </div>
                        <div className="col-span-2">
                          <input
                            type="text"
                            placeholder="Unit (g/dL)"
                            value={m.unit}
                            onChange={(e) => handleUpdateMetric(idx, 'unit', e.target.value)}
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono focus:ring-primary"
                          />
                        </div>
                        <div className="col-span-3">
                          <input
                            type="text"
                            placeholder="Normal range (13.5-17.5)"
                            value={m.referenceRange}
                            onChange={(e) => handleUpdateMetric(idx, 'referenceRange', e.target.value)}
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:ring-primary"
                          />
                        </div>
                        <div className="col-span-2">
                          <select
                            value={m.fieldType || 'number'}
                            onChange={(e) => handleUpdateMetric(idx, 'fieldType', e.target.value)}
                            aria-label="Parameter field type"
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:ring-primary"
                          >
                            <option value="number">Number</option>
                            <option value="text">Text</option>
                            <option value="select">Select</option>
                          </select>
                        </div>
                        <div className="col-span-1 text-right">
                          <button
                            type="button"
                            onClick={() => handleRemoveMetric(idx)}
                            className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                            title="Remove Parameter"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={m.isRequired !== false}
                            onChange={(e) => handleUpdateMetric(idx, 'isRequired', e.target.checked)}
                            className="w-3.5 h-3.5 accent-primary rounded cursor-pointer"
                          />
                          <span>Required</span>
                        </label>

                        {m.fieldType === 'select' && (
                          <input
                            type="text"
                            value={m.optionsText ?? (Array.isArray(m.options) ? m.options.join(', ') : '')}
                            onChange={(e) => handleUpdateMetric(idx, 'optionsText', e.target.value)}
                            placeholder="Dropdown options (comma-separated, e.g. Negative, Positive)"
                            className="flex-1 min-w-[200px] px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-[11px] focus:ring-primary"
                          />
                        )}
                      </div>
                    </div>
                  ))}

                  {metrics.length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                      No parameters configured. Click &quot;Add Parameter&quot; to define test components.
                    </div>
                  )}
                </div>
              </div>

              {/* Status Switch */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <span className="font-bold text-slate-800 block">Available for Ordering &amp; Invoicing</span>
                  <span className="text-[11px] text-slate-400">
                    When active, test appears in doctor order sheets and lab billing counters.
                  </span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                </label>
              </div>

              {/* Actions Footer */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-slate-200 hover:bg-slate-50 rounded-xl font-semibold text-slate-700 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 bg-primary hover:bg-primary/90 text-white rounded-xl font-bold flex items-center gap-2 shadow-sm transition disabled:opacity-50"
                >
                  {submitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  <span>{editingTest ? 'Save Tariff Changes' : 'Create Diagnostic Test'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
