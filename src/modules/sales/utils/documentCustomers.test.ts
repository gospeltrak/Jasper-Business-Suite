import { describe, it, expect } from 'vitest';
import { documentCustomerOptions } from './documentCustomers';
import type { SalesDocument } from '../../../types';
const fixture=(values:Partial<SalesDocument>)=>({id:'one',tenantId:'tenant-a',type:'price quote',documentNumber:'Q1',items:[],total:0,tax:0,status:'pending',customerName:'Company A',timestamp:'2026-12-30',...values}) as SalesDocument;
describe('Saved document customer directory',()=>{
  it('only remembers contacts from saved non-deleted, noncancelled documents in the same tenant',()=>{
    const results=documentCustomerOptions([fixture({customerTin:'123',customerVrn:'456'}),fixture({tenantId:'tenant-b',customerName:'Other'}),fixture({deletedAt:'2026-12-30',customerName:'Removed'}),fixture({status:'cancelled',customerName:'Cancelled'}),fixture({customerName:'Customer'})],'tenant-a');
    expect(results).toHaveLength(1);expect(results[0]).toMatchObject({tin:'123',vrn:'456'});
  });
  it('deduplicates exact matches but never merges different same-name customers',()=>{
    const results=documentCustomerOptions([fixture({customerName:'Company A',customerPhone:'123'}),fixture({customerName:' company a ',customerPhone:'123'}),fixture({customerName:'Company A',customerPhone:'999'})],'tenant-a');
    expect(results).toHaveLength(2);expect(results.map(x=>x.phone)).toEqual(['123','999']);
  });
  it('does not invent tax credentials for a legacy customer',()=>{
    expect(documentCustomerOptions([fixture({})],'tenant-a')[0]).toMatchObject({tin:'',vrn:''});
  });
});
