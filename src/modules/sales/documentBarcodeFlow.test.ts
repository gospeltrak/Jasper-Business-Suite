import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createCameraBarcodePresentationGate, findBarcodeProduct } from '../../shared/utils/barcodeScan';
const source=readFileSync(new URL('./DashboardSalesList.tsx', import.meta.url),'utf8');
const start=source.indexOf('  const handleDocumentScan =');
const end=source.indexOf('  const resetNewDocumentForm',start);
function mount() {
  const context=vm.createContext({
    showNewDocModal:true,documentMutationPending:false,docWizardSelectedProductId:'',documentQuantityEditor:null,
    documentPickerProducts:[{id:'p',barcode:'001',name:'Cleaner'},{id:'parent',barcode:'002',name:'Group',isVariationParent:true}],
    findBarcodeProduct,addDocumentProduct:vi.fn(),setDocumentScanFeedback:vi.fn()
  });
  vm.runInContext(stripTypeScriptTypes(source.slice(start,end))+'\nglobalThis.scan=handleDocumentScan;',context);
  return context;
}
describe('Invoice and quotation camera scans',()=>{
  it('accepts one presentation and returns one sound outcome; ignores repeated held reads',()=>{
    const screen=mount(); const gate=createCameraBarcodePresentationGate();
    const outcomes=[];
    for(let i=0;i<3;i++) if(gate.read('001',i*100)) outcomes.push(screen.scan('001'));
    for(let i=3;i<100;i++) { const code=i%2?'001':'unknown'; if(gate.read(code,i*100)) outcomes.push(screen.scan(code)); }
    expect(outcomes).toEqual(['added']);
    expect(screen.addDocumentProduct).toHaveBeenCalledExactlyOnceWith(screen.documentPickerProducts[0],1);
  });
  it('returns only not-found or ignored outcomes for invalid or blocked items',()=>{
    const screen=mount();
    expect(screen.scan('unknown')).toBe('not-found');
    expect(screen.scan('002')).toBe('not-found');
    screen.documentMutationPending=true;
    expect(screen.scan('001')).toBe('ignored');
    expect(screen.addDocumentProduct).not.toHaveBeenCalled();
  });
});
