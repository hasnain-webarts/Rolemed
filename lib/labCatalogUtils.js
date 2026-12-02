/**
 * Matches an order's testName/testCode against the DiagnosticTest catalog.
 * Checks exact testName, exact testCode, then substring inclusion.
 */
export function matchDiagnosticTest(testNameOrCode, catalogTests = []) {
  const clean = (testNameOrCode || '').trim().toLowerCase();
  if (!clean || !Array.isArray(catalogTests) || catalogTests.length === 0) return null;

  return (
    catalogTests.find((t) => (t.testName || '').trim().toLowerCase() === clean) ||
    catalogTests.find((t) => (t.testCode || '').trim().toLowerCase() === clean) ||
    catalogTests.find((t) => {
      const tn = (t.testName || '').trim().toLowerCase();
      return tn && (clean.includes(tn) || tn.includes(clean));
    }) ||
    null
  );
}

/**
 * Resolves the authoritative PKR fee for a LabOrder (or test name string)
 * from DiagnosticTest catalog, with a fallback for unlisted custom assays.
 */
export function resolveLabOrderFee(orderOrName, catalogTests = [], fallbackFee = 800) {
  const name = typeof orderOrName === 'string' ? orderOrName : orderOrName?.testName;
  const match = matchDiagnosticTest(name, catalogTests);
  return match && Number(match.price) > 0 ? Number(match.price) : fallbackFee;
}
