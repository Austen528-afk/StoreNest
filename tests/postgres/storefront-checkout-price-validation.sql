DO $test$
DECLARE
  v_business uuid := '00000000-0000-4000-8000-000000000701';
  v_item uuid := '00000000-0000-4000-8000-000000000702';
  v_card_order uuid := '00000000-0000-4000-8000-000000000703';
  v_cash_order uuid := '00000000-0000-4000-8000-000000000704';
  v_rejected_order uuid := '00000000-0000-4000-8000-000000000705';
  v_result public.storefront_orders%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'public.storefront_orders'::regclass
      AND NOT trigger_row.tgisinternal
      AND trigger_row.tgfoid = 'public.prepare_storefront_order()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'Checkout validation trigger is not attached.';
  END IF;

  INSERT INTO public.businesses (id, is_published) VALUES (v_business, true);
  INSERT INTO public.business_items (
    id, business_id, name, price, customization_options
  ) VALUES (
    v_item,
    v_business,
    'SYNTHETIC TEST ITEM',
    10.00,
    '[{"id":"extras","name":"Extras","selection":"multiple","required":false,"max":2,"priceMode":"additional","options":[{"id":"cheese","name":"Cheese","price":5.00}]}]'::jsonb
  );

  -- Browser sends a false subtotal and no trusted line totals. The BEFORE
  -- INSERT trigger computes the card order at R30.00 from the stored catalog.
  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, subtotal, items
  ) VALUES (
    v_card_order, v_business, 'Synthetic Checkout Customer', '+27111111111', 'card', 0.01,
    jsonb_build_array(jsonb_build_object(
      'item_id', v_item,
      'quantity', 2,
      'selection', jsonb_build_object('extras', jsonb_build_array('cheese')),
      'unit_price', 0.01,
      'line_total', 0.02
    ))
  ) RETURNING * INTO v_result;

  IF v_result.subtotal <> 30.00 OR v_result.payment_status <> 'pending'
     OR v_result.status <> 'new'
     OR v_result.items->0->>'line_total' <> '30.00'
     OR v_result.items->0->>'unit_price' <> '15.00' THEN
    RAISE EXCEPTION 'Card checkout did not replace browser prices with server-calculated values.';
  END IF;

  -- Existing Pay on Collection order creation retains its unpaid state while
  -- receiving the same server-calculated catalog total.
  INSERT INTO public.storefront_orders (
    id, business_id, customer_name, contact_phone, payment_method, subtotal, items
  ) VALUES (
    v_cash_order, v_business, 'Synthetic Cash Customer', '+27111111112', 'pay_on_collection', 999.00,
    jsonb_build_array(jsonb_build_object('item_id', v_item, 'quantity', 1, 'selection', '{}'::jsonb))
  ) RETURNING * INTO v_result;

  IF v_result.subtotal <> 10.00 OR v_result.payment_status <> 'unpaid' OR v_result.status <> 'new' THEN
    RAISE EXCEPTION 'Pay on Collection order creation changed unexpectedly.';
  END IF;

  -- Invalid catalog items must not create an order.
  BEGIN
    INSERT INTO public.storefront_orders (
      id, business_id, customer_name, contact_phone, payment_method, items
    ) VALUES (
      v_rejected_order, v_business, 'Synthetic Invalid Customer', '+27111111113', 'card',
      jsonb_build_array(jsonb_build_object(
        'item_id', '00000000-0000-4000-8000-000000000799',
        'quantity', 1,
        'selection', '{}'::jsonb
      ))
    );
    RAISE EXCEPTION 'Invalid catalog order unexpectedly succeeded.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Invalid catalog order unexpectedly succeeded.' THEN RAISE; END IF;
  END;

  IF EXISTS (SELECT 1 FROM public.storefront_orders WHERE id = v_rejected_order) THEN
    RAISE EXCEPTION 'Rejected order was persisted.';
  END IF;

  RAISE NOTICE 'Synthetic storefront checkout price validation passed.';
END;
$test$;
