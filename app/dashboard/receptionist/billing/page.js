"use client";

import BillingDesk from "@/components/BillingDesk";
import DepartmentBillingGate from "@/components/DepartmentBillingGate";
import ReceptionistSidebar from "@/components/Receptionist_Sidebar";

export default function ReceptionistBillingPage() {
  return (
    <DepartmentBillingGate
      department="Reception"
      SidebarComponent={ReceptionistSidebar}
      portalTitle="Receptionist Cashier & Hospital Billing Desk"
      fallbackHref="/dashboard/receptionist"
      fallbackLabel="Go to Dashboard"
    >
      <BillingDesk
        department="Reception"
        SidebarComponent={ReceptionistSidebar}
        portalTitle="Receptionist Cashier & Hospital Billing Desk"
      />
    </DepartmentBillingGate>
  );
}
