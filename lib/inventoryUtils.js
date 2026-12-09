import Medicine from '@/models/Medicine';
import escapeRegex from '@/lib/escapeRegex';

/**
 * Resolves a Medicine document by SKU, exact name/genericName, or first-word prefix.
 */
export async function findMedicineByNameOrSku(name, sku = '') {
  const cleanSku = (sku || '').trim().toUpperCase();
  if (cleanSku && cleanSku !== 'MED-GEN') {
    const bySku = await Medicine.findOne({ sku: cleanSku });
    if (bySku) return bySku;
  }

  const trimmedName = (name || '').trim();
  if (!trimmedName) return null;

  const nameRegex = new RegExp(`^${escapeRegex(trimmedName)}$`, 'i');
  let med = await Medicine.findOne({
    $or: [{ name: nameRegex }, { genericName: nameRegex }],
  });

  if (!med) {
    const firstWord = trimmedName.split(' ')[0];
    if (firstWord && firstWord.length >= 3) {
      med = await Medicine.findOne({
        $or: [
          { name: new RegExp(escapeRegex(firstWord), 'i') },
          { genericName: new RegExp(escapeRegex(firstWord), 'i') },
        ],
      });
    }
  }

  return med;
}

/**
 * Validates stock availability and deducts each item via atomic per-document $inc updates (no multi-document transaction or rollback across items).
 * Returns { ok: true } or { ok: false, status: 409, error: string }.
 */
export async function deductMedicineStock(items = []) {
  const resolved = [];

  for (const item of items) {
    if (!item || !item.name) continue;
    const qtyNeeded = Math.max(1, parseInt(item.qtyNeeded ?? item.qtyUnits ?? item.quantity, 10) || 1);
    const med = await findMedicineByNameOrSku(item.name, item.sku);
    if (!med) continue;

    if ((med.stockQuantity ?? 0) < qtyNeeded) {
      return {
        ok: false,
        status: 409,
        error: `Insufficient stock for ${med.name}: ${med.stockQuantity ?? 0} available, ${qtyNeeded} requested.`,
      };
    }
    resolved.push({ med, qtyNeeded });
  }

  for (const { med, qtyNeeded } of resolved) {
    const updated = await Medicine.findOneAndUpdate(
      { _id: med._id, stockQuantity: { $gte: qtyNeeded } },
      { $inc: { stockQuantity: -qtyNeeded } },
      { new: true }
    );
    if (!updated) {
      return {
        ok: false,
        status: 409,
        error: `Insufficient stock for ${med.name} due to a concurrent checkout. Please refresh and try again.`,
      };
    }
  }

  return { ok: true };
}
