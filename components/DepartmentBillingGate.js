"use client";

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowRight, CreditCard, RefreshCw } from 'lucide-react';
import BillingDesk from '@/components/BillingDesk';
import Footer from '@/components/Footer';

/**
 * Reusable billing gate that enforces Admin Billing Rules (/api/admin/billing-rules)
 * for any clinical department (e.g., Laboratory, Pharmacy):
 * - Disabled: shows disabled notice
 * - Merged (non-final): shows notice redirecting to the active Final Counter
 * - Merged + Final: mounts the consolidated Hospital BillingDesk
 * - Separate: renders the department's own autonomous POS (children)
 */
export default function DepartmentBillingGate({
  department = 'Laboratory',
  SidebarComponent,
  portalTitle,
  fallbackHref = '/dashboard',
  fallbackLabel = 'Return to Workspace',
  children,
}) {
  const deptKey = department.toLowerCase();
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [config, setConfig] = useState({
    enabled: true,
    mode: deptKey === 'laboratory' ? 'separate' : 'merged',
    isFinal: false,
    finalDepartmentName: 'Reception',
  });

  const handleRefresh = useCallback(() => {
    setLoading(true);
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let ignore = false;
    async function fetchRules() {
      try {
        const res = await fetch('/api/admin/billing-rules', { cache: 'no-store' });
        const data = await res.json().catch(() => ({ success: false }));

        if (!ignore && data.success && data.settings) {
          const dbc = data.settings.departmentBillingConfig;
          const ebd = data.settings.enabledBillingDepartments;
          const enabled = dbc?.[deptKey]?.enabled ?? ebd?.[deptKey] ?? true;
          const mode = dbc?.[deptKey]?.mode || (deptKey === 'laboratory' ? 'separate' : 'merged');
          const isFinal = Boolean(dbc?.[deptKey]?.isFinal);

          let finalDept = 'Reception';
          if (dbc?.pharmacy?.enabled && dbc?.pharmacy?.mode === 'merged' && dbc?.pharmacy?.isFinal) {
            finalDept = 'Pharmacy';
          } else if (dbc?.laboratory?.enabled && dbc?.laboratory?.mode === 'merged' && dbc?.laboratory?.isFinal) {
            finalDept = 'Laboratory';
          } else if (dbc?.reception?.enabled && dbc?.reception?.mode === 'merged' && dbc?.reception?.isFinal) {
            finalDept = 'Reception';
          }

          setConfig({
            enabled: Boolean(enabled),
            mode,
            isFinal,
            finalDepartmentName: finalDept,
          });
        }
      } catch (err) {
        console.error(`Error loading billing rules for ${department}:`, err);
      } finally {
        if (!ignore) setLoading(false);
      }
    }

    fetchRules();
    return () => {
      ignore = true;
    };
  }, [deptKey, department, refreshKey]);

  if (loading) {
    return (
      <div className="flex bg-background min-h-screen text-on-surface">
        {SidebarComponent && <SidebarComponent />}
        <main className="flex-1 flex items-center justify-center p-8">
          <div className="flex items-center gap-2.5 text-sm text-outline font-medium">
            <RefreshCw className="w-4 h-4 animate-spin text-primary" />
            <span>Syncing {department} billing rules...</span>
          </div>
        </main>
      </div>
    );
  }

  if (!config.enabled) {
    return (
      <div className="flex bg-background min-h-screen text-on-surface">
        {SidebarComponent && <SidebarComponent />}
        <main className="flex-1 flex flex-col min-w-0">
          <div className="p-6 md:p-8 flex-1 flex items-center justify-center">
            <div className="max-w-md w-full bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 text-center space-y-4 shadow-sm">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 flex items-center justify-center mx-auto">
                <AlertCircle className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-lg font-bold font-headline">{department} Billing Disabled</h2>
                <p className="text-xs text-outline leading-relaxed">
                  Direct billing at the {department} counter is currently disabled in Admin Billing Rules. Please direct patients to the active hospital billing desk.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRefresh}
                className="cursor-pointer px-4 py-2 rounded-xl border border-outline-variant/30 text-xs font-semibold hover:bg-surface-container inline-flex items-center gap-2"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh Rules
              </button>
            </div>
          </div>
          <Footer />
        </main>
      </div>
    );
  }

  if (config.mode === 'merged' && !config.isFinal) {
    return (
      <div className="flex bg-background min-h-screen text-on-surface">
        {SidebarComponent && <SidebarComponent />}
        <main className="flex-1 flex flex-col min-w-0">
          <div className="p-6 md:p-8 flex-1 flex items-center justify-center">
            <div className="w-full bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 text-center space-y-4 shadow-sm">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
                <CreditCard className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/10 text-primary uppercase tracking-wider">
                  Merged Department Mode
                </span>
                <h2 className="text-lg font-bold font-headline">
                  Billing Handled by {config.finalDepartmentName} Final Counter
                </h2>
                <p className="text-xs text-outline leading-relaxed">
                  Under the current Admin Billing Rules, {department} charges are merged with other clinical departments and collected centrally at the{' '}
                  <span className="font-bold text-on-surface">{config.finalDepartmentName}</span> final billing desk.
                </p>
              </div>
              <div className="flex items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="cursor-pointer px-4 py-2 rounded-xl border border-outline-variant/30 text-xs font-semibold hover:bg-surface-container inline-flex items-center gap-2"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Sync Admin Rules
                </button>
                <Link
                  href={fallbackHref}
                  className="cursor-pointer px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold hover:opacity-90 inline-flex items-center gap-1.5"
                >
                  <span>{fallbackLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          </div>
          <Footer />
        </main>
      </div>
    );
  }

  if (config.mode === 'merged' && config.isFinal) {
    return (
      <BillingDesk
        department={department}
        SidebarComponent={SidebarComponent}
        portalTitle={portalTitle || `${department} Final Consolidated Cashier Desk`}
      />
    );
  }

  return children;
}
