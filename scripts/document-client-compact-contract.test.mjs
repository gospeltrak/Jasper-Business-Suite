import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/modules/sales/DashboardSalesList.tsx', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('{/* Client details */}'), source.indexOf('{/* Product search */}',source.indexOf('{/* Client details */}')));
test('compact client details retain all five labeled fields and responsive grid', () => {
  assert.match(section, /grid grid-cols-2 gap-x-2 gap-y-1\.5/);
  for (const [id,field] of [['name','Name'],['phone','Phone'],['tin','Tin'],['vrn','Vrn'],['address','Address']]) {
    assert.match(section, new RegExp('htmlFor="document-customer-'+id+'"'));
    assert.match(section, new RegExp('id="document-customer-'+id+'"[^>]*value=\\{newDocCustomer'+field+'\\}'));
    assert.match(section, new RegExp('setNewDocCustomer'+field+'\\('));
  }
  assert.equal((section.match(/h-\[38px\]/g)||[]).length,4);
  assert.match(section,/rows=\{2\}[\s\S]*min-h-\[52px\]/);
  assert.match(section,/col-span-2 sm:col-span-1/);
  assert.doesNotMatch(section,/py-2\.5|min-h-\[64px\]/);
});
test('customer search, selection, and tax ID constraints remain intact', () => {
  assert.match(section,/onFocus=\{\(\) => setCustomerPickerOpen\(true\)\}/);
  assert.match(section,/customerOptions\.filter/);
  assert.match(section,/chooseDocumentCustomer\(customer\)/);
  assert.match(section,/setNewDocCustomerTin\(''\); setNewDocCustomerVrn\(''\)/);
  assert.equal((section.match(/maxLength=\{80\}/g)||[]).length,2);
});

test('horizontal fields align their controls even if a label wraps', () => {
  const branch = source.slice(source.indexOf('>Branch sources</p>'), source.indexOf('{/* Client details */}'));
  assert.match(branch, /grid grid-cols-2 items-stretch gap-2/);
  assert.equal((branch.match(/min-h-\[2.5em\]/g) || []).length, 4);
  assert.match(section, /grid grid-cols-2 gap-x-2 gap-y-1\.5 items-end/);
  const charges = source.slice(source.indexOf('{/* Date and optional charges */}'), source.indexOf('{/* Payment Details — optional manual instructions */}'));
  assert.match(charges, /grid grid-cols-2 gap-2 items-end/);
  assert.equal((charges.match(/\bh-11\b/g) || []).length, 4);
  const payment = source.slice(source.indexOf('{/* Payment Details — optional manual instructions */}'), source.indexOf('{/* Totals */}',source.indexOf('{/* Payment Details — optional manual instructions */}')));
  assert.match(payment, /grid grid-cols-2 gap-2 items-end/);
  assert.equal((payment.match(/h-\[42px\]/g) || []).length, 3);
});
