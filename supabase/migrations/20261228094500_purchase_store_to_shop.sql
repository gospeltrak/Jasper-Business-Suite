-- Move a complete received purchase between the two stock locations of its
-- own branch. The caller supplies only the purchase identity, never quantities.
-- No new table, treasury mutation, purchase duplication or production data edit.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.send_current_branch_purchase_to_shop(p_purchase_id text)
returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  v_actor uuid := (select auth.uid());
  v_tenant uuid := private.current_tenant_id();
  v_context jsonb;
  v_branch uuid;
  v_primary boolean;
  v_normalized boolean;
  v_payload jsonb;
  v_purchase jsonb;
  v_product jsonb;
  v_stock jsonb;
  v_purchase_row uuid;
  v_product_row uuid;
  v_stock_row uuid;
  v_purchase_idx int;
  v_product_idx int;
  v_stock_idx int;
  v_count int;
  v_line record;
  v_item jsonb;
  v_batch jsonb;
  v_batches jsonb;
  v_batch_total numeric;
  v_qty numeric;
  v_shop numeric;
  v_store numeric;
  v_total numeric;
  v_owned boolean;
  v_already boolean := false;
  v_now timestamptz := clock_timestamp();
  v_products jsonb := '[]'::jsonb;
  v_stocks jsonb := '[]'::jsonb;
begin
  if v_actor is null or v_tenant is null or nullif(btrim(p_purchase_id),'') is null then
    raise exception using errcode='42501', message='Sign in and select a purchase.';
  end if;
  v_context := public.get_current_branch_context();
  v_branch := nullif(v_context->>'activeBranchId','')::uuid;
  v_primary := coalesce((v_context->'selectedBranch'->>'includesUnassignedHistoricalRecords')::boolean,false);
  if v_context->>'activeScope' is distinct from 'branch' or v_branch is null
    or not coalesce(private.can_write_branch(v_tenant,v_branch,'purchases.write'),false)
    or not coalesce(private.can_write_branch(v_tenant,v_branch,'products.write'),false) then
    raise exception using errcode='42501', message='Select the purchase branch and check Purchases and Products write permissions.';
  end if;

  -- Same lock as existing purchase, product and sales writers. Each following
  -- change is in this transaction, including legacy and normalized storage.
  select w.payload into v_payload from public.tenant_workspaces w
    where w.tenant_id=v_tenant for update;
  if not found then raise exception using errcode='P0002',message='Purchase workspace not found.'; end if;
  v_now := clock_timestamp();
  v_normalized := private.normalized_writes_enabled(v_tenant);

  if v_normalized then
    select p.id,p.source_record into v_purchase_row,v_purchase from public.purchases p
      where p.tenant_id=v_tenant and p.legacy_id=p_purchase_id and p.source_active
        and (p.branch_id=v_branch or (p.branch_id is null and v_primary))
      for update;
  else
    select count(*),min(ord::int)-1 into v_count,v_purchase_idx
      from jsonb_array_elements(coalesce(v_payload->'purchases','[]'::jsonb)) with ordinality as a(item,ord)
      where item->>'id'=p_purchase_id
        and (item->>'branchId'=v_branch::text or (nullif(item->>'branchId','') is null and v_primary));
    if v_count=1 then v_purchase:=v_payload->'purchases'->v_purchase_idx; end if;
  end if;
  if v_purchase is null or v_purchase->>'id' is distinct from p_purchase_id then
    raise exception using errcode='P0002',message='Purchase not found in the selected branch.';
  end if;
  if v_purchase->>'destination'='shop' and nullif(v_purchase->>'storeToShopTransferredAt','') is not null then
    v_already := true;
  elsif v_purchase->>'destination' is distinct from 'store'
      or nullif(v_purchase->>'storeToShopTransferredAt','') is not null
      or v_purchase->>'deliveryStatus' is distinct from 'Full order delivered' then
    raise exception using errcode='23514',message='Only a fully delivered Store purchase can be sent to Shop.';
  end if;
  if jsonb_typeof(v_purchase->'items') is distinct from 'array' or jsonb_array_length(v_purchase->'items')=0 then
    raise exception using errcode='23514',message='The purchase has no transferable items.';
  end if;
  for v_item in select value from jsonb_array_elements(v_purchase->'items') loop
    -- Older base-unit purchases may have only qty; packaged purchases must
    -- carry their immutable base quantity. Never infer a missing conversion.
    v_qty := case when jsonb_typeof(v_item->'baseQty')='number' then (v_item->>'baseQty')::numeric
      when coalesce(v_item->>'selectedLevel','base') in ('base','piece')
        and nullif(v_item->>'packageLevelId','') is null and jsonb_typeof(v_item->'qty')='number'
      then (v_item->>'qty')::numeric end;
    if nullif(v_item->>'productId','') is null or v_qty is null or v_qty<=0
      or v_qty<>round(v_qty,3) then
      raise exception using errcode='23514',message='Purchase quantities could not be verified. No items were moved.';
    end if;
  end loop;

  -- Group repeated SKUs, always in one lock order. Variations are child IDs.
  for v_line in
    select item->>'productId' as product_id,
      sum(case when jsonb_typeof(item->'baseQty')='number' then (item->>'baseQty')::numeric else (item->>'qty')::numeric end) as qty
    from jsonb_array_elements(v_purchase->'items') as lines(item)
    group by item->>'productId' order by item->>'productId'
  loop
    v_product:=null;v_stock:=null;
    if v_normalized then
      select p.id,p.source_record into v_product_row,v_product
        from public.products p where p.tenant_id=v_tenant
          and p.legacy_id=v_line.product_id and p.source_active for update;
      select s.id,s.source_record,s.shop_stock_qty,s.store_stock_qty,s.quantity
        into v_stock_row,v_stock,v_shop,v_store,v_total
        from public.branch_stock s where s.tenant_id=v_tenant and s.branch_id=v_branch
          and s.product_id=v_line.product_id and s.source_active for update;
    else
      select count(*),min(ord::int)-1 into v_count,v_product_idx from
        jsonb_array_elements(coalesce(v_payload->'products','[]'::jsonb)) with ordinality as a(item,ord)
        where item->>'id'=v_line.product_id;
      if v_count=1 then v_product:=v_payload->'products'->v_product_idx;end if;
      select count(*),min(ord::int)-1 into v_count,v_stock_idx from
        jsonb_array_elements(coalesce(v_payload->'branchStocks','[]'::jsonb)) with ordinality as a(item,ord)
        where item->>'productId'=v_line.product_id and item->>'branchId'=v_branch::text;
      if v_count=1 then v_stock:=v_payload->'branchStocks'->v_stock_idx;end if;
      v_shop:=case when jsonb_typeof(v_stock->'shopStockQty')='number' then (v_stock->>'shopStockQty')::numeric end;
      v_store:=case when jsonb_typeof(v_stock->'storeStockQty')='number' then (v_stock->>'storeStockQty')::numeric end;
      v_total:=case when jsonb_typeof(v_stock->'quantity')='number' then (v_stock->>'quantity')::numeric end;
    end if;
    if v_already then
      if v_product is not null then v_products:=v_products||jsonb_build_array(v_product);end if;
      if v_stock is not null then v_stocks:=v_stocks||jsonb_build_array(v_stock||jsonb_build_object('shopStockQty',v_shop,'storeStockQty',v_store,'quantity',v_total));end if;
      continue;
    end if;
    if v_product is null or v_stock is null or v_product->>'id' is distinct from v_line.product_id
      or v_stock->>'productId' is distinct from v_line.product_id
      or v_stock->>'branchId' is distinct from v_branch::text
      or coalesce((v_product->>'isVariationParent')::boolean,false)
      or v_shop is null or v_store is null or v_total is null
      or v_shop::text in ('NaN','Infinity','-Infinity') or v_store::text in ('NaN','Infinity','-Infinity')
      or v_total::text in ('NaN','Infinity','-Infinity') or v_shop<0 or v_store<v_line.qty
      or v_total<>v_shop+v_store then
      raise exception using errcode='23514',message='Insufficient or unverified Store stock. No items were moved.';
    end if;

    -- Batch source is the purchase, not simply any stock of this SKU. Only
    -- untouched, fully available batches can be moved. Do not split a batch,
    -- recreate costs, change quantities, or consume other purchase batches.
    v_batch_total:=0;v_batches:='[]'::jsonb;
    if jsonb_typeof(v_product->'batches') is distinct from 'array' then
      raise exception using errcode='23514',message='Purchase batch cannot be verified. No items were moved.';
    end if;
    for v_batch in select value from jsonb_array_elements(v_product->'batches') loop
      if v_batch->>'purchaseId'=p_purchase_id then
        if v_batch->>'destination' is distinct from 'store' or v_batch->>'status' is distinct from 'active'
          or v_batch->>'productId' is distinct from v_line.product_id
          or jsonb_typeof(v_batch->'quantityPurchased') is distinct from 'number'
          or jsonb_typeof(v_batch->'quantityRemaining') is distinct from 'number'
          or (v_batch->>'quantityPurchased')::numeric<=0
          or (v_batch->>'quantityRemaining')::numeric<>(v_batch->>'quantityPurchased')::numeric then
          raise exception using errcode='23514',message='The purchase batch has changed. No items were moved.';
        end if;
        v_batch_total:=v_batch_total+(v_batch->>'quantityPurchased')::numeric;
        v_batch:=jsonb_set(v_batch,'{destination}','"shop"'::jsonb);
      end if;
      v_batches:=v_batches||jsonb_build_array(v_batch);
    end loop;
    if v_batch_total<>v_line.qty then
      raise exception using errcode='23514',message='The complete purchase batch is not available. No items were moved.';
    end if;
    v_shop:=v_shop+v_line.qty;v_store:=v_store-v_line.qty;
    v_owned:=coalesce(v_product->>'branchId'=v_branch::text,false)
      or (nullif(v_product->>'branchId','') is null and v_primary);
    v_product:=v_product||jsonb_build_object('batches',v_batches,'syncUpdatedAt',v_now,'updatedAt',v_now);
    -- Shared catalogues can belong to another branch; only change its stock
    -- counters when they belong to the purchasing branch. Branch row is
    -- always authoritative for this transfer.
    if v_owned then
      v_product:=v_product||jsonb_build_object('shopStockQty',v_shop,'storeStockQty',v_store,'stockQty',v_total);
    end if;
    v_stock:=v_stock||jsonb_build_object('shopStockQty',v_shop,'storeStockQty',v_store,
      'quantity',v_total,'updatedAt',v_now);
    if v_normalized then
      update public.products set source_record=v_product,source_payload_hash=md5(v_product::text),
        source_updated_at=v_now,updated_at=v_now,
        shop_stock_qty=case when v_owned then v_shop else shop_stock_qty end,
        store_stock_qty=case when v_owned then v_store else store_stock_qty end,
        stock_qty=case when v_owned then v_total else stock_qty end
        where id=v_product_row and tenant_id=v_tenant;
      update public.branch_stock set source_record=v_stock,shop_stock_qty=v_shop,store_stock_qty=v_store,
        quantity=v_total,source_updated_at=v_now,updated_at=v_now
        where id=v_stock_row and tenant_id=v_tenant and branch_id=v_branch;
    else
      v_payload:=jsonb_set(v_payload,array['products',v_product_idx::text],v_product,false);
      v_payload:=jsonb_set(v_payload,array['branchStocks',v_stock_idx::text],v_stock,false);
    end if;
    v_products:=v_products||jsonb_build_array(v_product);
    v_stocks:=v_stocks||jsonb_build_array(v_stock);
  end loop;

  if not v_already then
    v_purchase:=v_purchase||jsonb_build_object('destination','shop','storeToShopTransferredAt',v_now,
      'storeToShopTransferredBy',v_actor,'syncUpdatedAt',v_now,'updatedAt',v_now);
    if v_normalized then
      update public.purchases set destination='shop',source_record=v_purchase,
        source_payload_hash=md5(v_purchase::text),source_updated_at=v_now
        where id=v_purchase_row and tenant_id=v_tenant;
      update public.tenant_workspaces set updated_at=v_now,updated_by=v_actor where tenant_id=v_tenant;
    else
      v_payload:=jsonb_set(v_payload,array['purchases',v_purchase_idx::text],v_purchase,false);
      update public.tenant_workspaces set payload=v_payload,updated_at=v_now,updated_by=v_actor where tenant_id=v_tenant;
    end if;
  end if;
  return jsonb_build_object('status',case when v_already then 'already_transferred' else 'transferred' end,
    'purchase',v_purchase,'products',v_products,'branchStocks',v_stocks);
end;
$body$;
revoke all on function public.send_current_branch_purchase_to_shop(text) from public,anon,authenticated;
grant execute on function public.send_current_branch_purchase_to_shop(text) to authenticated;
commit;
