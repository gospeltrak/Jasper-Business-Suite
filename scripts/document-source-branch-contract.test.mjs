import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/modules/sales/DashboardSalesList.tsx', import.meta.url),'utf8');
const branchCard = source.slice(source.indexOf('>Branch sources</p>'), source.indexOf('{/* Client details */}',source.indexOf('>Branch sources</p>')));
test('document creator uses a single source selector alongside its fixed document brand', () => {
  assert.match(branchCard, /grid grid-cols-2[\s\S]*Document Brand[\s\S]*Product Source Branch/);
  assert.doesNotMatch(branchCard, /Issuing Branch|setNewDocIssuingBranchId|col-span-2/);
  assert.equal((branchCard.match(/<select /g) || []).length, 1);
  assert.match(branchCard, /<select id="document-product-source-branch" value=\{docWizardSourceBranchId\}/);
  assert.match(branchCard, /setDocWizardSourceBranchId\(e.target.value\);[\s\S]*setDocWizardSelectedProductId\(''\);[\s\S]*setDocWizardProductSearchQuery\(''\);[\s\S]*setDocumentScannerOpen\(false\)/);
});
test('source selection scopes search, scan and cart line identity without rebranding existing items', () => {
  assert.match(source, /docWizardSourceBranchId === activeBranchId\) return sellableProducts/);
  assert.match(source, /product.branchId === docWizardSourceBranchId && product.quantity > 0/);
  assert.match(source, /findBarcodeProduct\(documentPickerProducts, code\)/);
  assert.match(source, /item.productId === found.id && item.sourceBranchId === sourceBranchId/);
  assert.match(source, /sourceBranchId: item.sourceBranchId!/);
  assert.match(source, /setNewDocIssuingBranchId\(doc.issuingBranchId \|\| ''\)/);
  assert.match(source, /setNewDocIssuingBranchId\(preferredBranch\?\.id \|\| ''\)/);
});

test('cart line hides the source branch label while preserving source branch identity', () => {
  const itemList = source.slice(source.indexOf('{/* Items list */}'), source.indexOf('{/* Date and optional charges */}'));
  assert.doesNotMatch(itemList, /Internal source:|item.sourceBranchName/);
  assert.match(source, /item.productId === found.id && item.sourceBranchId === sourceBranchId/);
  assert.match(source, /sourceBranchId: item.sourceBranchId!/);
});
