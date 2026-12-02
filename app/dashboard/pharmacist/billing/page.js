"use client";

import Sidebar from '@/components/Pharmacist_Sidebar';
import DepartmentBillingGate from '@/components/DepartmentBillingGate';
import PharmacyWalkInBilling from '@/components/PharmacyWalkInBilling';

export default function PharmacyBillingPage() {
  return (
    <DepartmentBillingGate
      department="Pharmacy"
      SidebarComponent={Sidebar}
      portalTitle="Pharmacy Final Consolidated Cashier Desk"
      fallbackHref="/dashboard/pharmacist/prescriptions"
      fallbackLabel="Go to Dispense Rx"
      walkInTabLabel="Walk-In / OTC Sales POS"
    >
      <PharmacyWalkInBilling />
    </DepartmentBillingGate>
  );
}
