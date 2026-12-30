import type { SalesDocument } from '../../../types';

export type DocumentCustomer = { key: string; name: string; phone: string; address: string; tin: string; vrn: string };
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const normalized = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, ' ');

/** Reuse already-authorized, durably saved documents as the customer directory.
 * No extra server fetch, no name-only merge or write to unrelated records.
 * Exact duplicate records collapse; different same-name contacts stay separate.
 */
export function documentCustomerOptions(documents: readonly SalesDocument[], tenantId: string): DocumentCustomer[] {
  const unique = new Map<string, DocumentCustomer>();
  for (const row of documents) {
    if (row.tenantId !== tenantId || row.deletedAt || row.status === 'cancelled') continue;
    const name = clean(row.customerName);
    if (!name || /^(customer|general customer|walk[- ]in customer)$/i.test(name)) continue;
    const phone = clean(row.customerPhone), address = clean(row.customerAddress);
    const tin = clean(row.customerTin), vrn = clean(row.customerVrn);
    const key = JSON.stringify([name, phone, address, tin, vrn].map(normalized));
    if (!unique.has(key)) unique.set(key, { key, name, phone, address, tin, vrn });
  }
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
}
