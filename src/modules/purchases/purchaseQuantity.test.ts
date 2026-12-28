import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { parseDirectPurchaseQuantity } from './PurchaseQuantityModal';

const source = readFileSync(new URL('./DashboardPurchases.tsx', import.meta.url), 'utf8');
describe('Direct purchase quantity', () => {
  it('accepts bulk and fractional quantities', () => {
    for (const [input, expected] of [['500', 500], ['1', 1], ['2.125', 2.125], ['.5', .5], [' 500 ', 500]] as const) {
      expect(parseDirectPurchaseQuantity(input)).toBe(expected);
    }
  });
  it('rejects invalid, zero, negative, excessive precision and unsafe quantities', () => {
    for (const value of ['', ' ', '0', '-3', '0.0001', '1.2345', 'NaN', 'Infinity', '1e3', '0x10', '3a', '999999999999999999999999']) {
      expect(parseDirectPurchaseQuantity(value)).toBeNull();
    }
  });
  it('sets only the chosen cart line, retains cost and package, and recalculates total using the existing handler', () => {
    const start = source.indexOf('  const handleUpdateQty =');
    const end = source.indexOf('  const handleUpdateCostPrice', start);
    const handler = stripTypeScriptTypes(source.slice(start, end));
    const original = [{ product: { id: 'a' }, qty: 5, costPrice: 100, unitLevelId: 'box' }, { product: { id: 'b' }, qty: 2, costPrice: 200 }];
    let cart = original;
    const context = vm.createContext({ setCart: (fn: (items: typeof cart) => typeof cart) => { cart = fn(cart); } });
    vm.runInContext(handler + '\nglobalThis.update = handleUpdateQty;', context);
    context.update('a', parseDirectPurchaseQuantity('500'));
    expect(cart).toEqual([{ ...original[0], qty: 500 }, original[1]]);
    expect(cart.reduce((sum, item) => sum + item.qty * item.costPrice, 0)).toBe(50400);
    context.update('a', 501);
    expect(cart[0].qty).toBe(501);
    context.update('a', 500);
    expect(cart[0].qty).toBe(500);
    expect(original[0].qty).toBe(5);
  });
  it('opens a dialog from the cart number, not from the + or − buttons, without writing a purchase', () => {
    expect(source).toContain('onClick={() => setQuantityEditorProductId(item.product.id)}');
    expect(source).toContain('handleUpdateQty(quantityEditorItem.product.id, quantity)');
    expect(source).toContain('onClose={() => setQuantityEditorProductId(null)}');
    expect(source).toContain('handleUpdateQty(item.product.id, item.qty - 1)');
    expect(source).toContain('handleUpdateQty(item.product.id, item.qty + 1)');
  });
});
