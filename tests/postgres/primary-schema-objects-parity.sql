-- Production-only structure metadata collected read-only on 2026-12-08.
-- Snapshot contains no rows, credentials, function bodies or sensitive values.
-- Test-only comparison; this file must never run against Primary or DEMO S.
CREATE TEMP TABLE primary_expected_objects(table_name text,kind text,name text,definition text) ON COMMIT PRESERVE ROWS;
INSERT INTO primary_expected_objects VALUES
('business_items','constraint','business_items_booking_fee_max_nonnegative','CHECK (((booking_fee_max IS NULL) OR (booking_fee_max >= (0)::numeric)))'),
('business_items','constraint','business_items_booking_fee_min_nonnegative','CHECK (((booking_fee_min IS NULL) OR (booking_fee_min >= (0)::numeric)))'),
('business_items','constraint','business_items_booking_fee_nonnegative','CHECK (((booking_fee IS NULL) OR (booking_fee >= (0)::numeric)))'),
('business_items','constraint','business_items_booking_fee_range_order','CHECK (((booking_fee_min IS NULL) OR (booking_fee_max IS NULL) OR (booking_fee_max >= booking_fee_min)))'),
('business_items','constraint','business_items_business_id_fkey','FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE'),
('business_items','constraint','business_items_category_id_fkey','FOREIGN KEY (category_id) REFERENCES business_categories(id) ON DELETE SET NULL'),
('business_items','constraint','business_items_customization_options_is_array','CHECK ((jsonb_typeof(customization_options) = ''array''::text))'),
('business_items','constraint','business_items_decor_color_sets_check','CHECK ((jsonb_typeof(decor_color_sets) = ''array''::text))'),
('business_items','constraint','business_items_fashion_color_sets_array_check','CHECK ((jsonb_typeof(fashion_color_sets) = ''array''::text))'),
('business_items','constraint','business_items_item_type_check','CHECK ((item_type = ANY (ARRAY[''product''::text, ''service''::text])))'),
('business_items','constraint','business_items_media_urls_valid','CHECK (((jsonb_typeof(media_urls) = ''array''::text) AND (jsonb_array_length(media_urls) <= 12) AND (NOT jsonb_path_exists(media_urls, ''$[*]?(@.type() != "string" && ((@.type() != "object" || !(exists (@."url"))) || @."url".type() != "string"))''::jsonpath))))'),
('business_items','constraint','business_items_name_length','CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 120)))'),
('business_items','constraint','business_items_pkey','PRIMARY KEY (id)'),
('business_items','constraint','business_items_price_check','CHECK ((price >= (0)::numeric))'),
('business_items','constraint','business_items_price_range_max_nonnegative','CHECK (((price_range_max IS NULL) OR (price_range_max >= (0)::numeric)))'),
('business_items','constraint','business_items_price_range_min_nonnegative','CHECK (((price_range_min IS NULL) OR (price_range_min >= (0)::numeric)))'),
('business_items','constraint','business_items_price_range_order','CHECK (((price_range_min IS NULL) OR (price_range_max IS NULL) OR (price_range_max >= price_range_min)))'),
('business_items','constraint','business_items_view_count_check','CHECK ((view_count >= 0))'),
('business_items','constraint','item_approval_availability_check','CHECK (((NOT is_available) OR (approval_status = ANY (ARRAY[''legacy''::text, ''approved''::text]))))'),
('business_items','constraint','item_approval_evaluation_check','CHECK (((approval_status <> ''approved''::text) OR (legitimacy_passed AND safety_passed AND (reviewed_at IS NOT NULL) AND (reviewed_by IS NOT NULL))))'),
('business_items','constraint','item_approval_status_check','CHECK ((approval_status = ANY (ARRAY[''legacy''::text, ''pending''::text, ''approved''::text, ''changes_requested''::text, ''rejected''::text])))'),
('business_items','index','business_items_business_order_idx','CREATE INDEX business_items_business_order_idx ON public.business_items USING btree (business_id, display_order, created_at)'),
('business_items','index','business_items_category_idx','CREATE INDEX business_items_category_idx ON public.business_items USING btree (category_id)'),
('business_items','index','business_items_pkey','CREATE UNIQUE INDEX business_items_pkey ON public.business_items USING btree (id)'),
('business_items','policy','Owners manage their items','*|authenticated|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = business_items.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = business_items.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))'),
('business_items','policy','Public read available items of published businesses','r|anon,authenticated|((is_available = true) AND (EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = business_items.business_id) AND (b.is_published = true)))))|'),
('business_items','trigger','assign_section_item_type','CREATE TRIGGER assign_section_item_type BEFORE INSERT OR UPDATE OF category_id, item_type ON public.business_items FOR EACH ROW EXECUTE FUNCTION private.assign_section_item_type()'),
('business_items','trigger','carry_listing_review_to_owner_revision','CREATE TRIGGER carry_listing_review_to_owner_revision AFTER UPDATE ON public.business_items FOR EACH ROW EXECUTE FUNCTION private.carry_listing_review_to_owner_revision()'),
('business_items','trigger','guard_item_approval','CREATE TRIGGER guard_item_approval BEFORE INSERT OR UPDATE ON public.business_items FOR EACH ROW EXECUTE FUNCTION private.guard_item_approval()'),
('business_items','trigger','zz_approval_write_maintenance_business_items','CREATE TRIGGER zz_approval_write_maintenance_business_items BEFORE UPDATE ON public.business_items FOR EACH ROW EXECUTE FUNCTION private.guard_approval_operation_write()'),
('business_owner_profiles','constraint','business_owner_profiles_full_name_check','CHECK (((char_length(btrim(full_name)) >= 2) AND (char_length(btrim(full_name)) <= 100)))'),
('business_owner_profiles','constraint','business_owner_profiles_pkey','PRIMARY KEY (user_id)'),
('business_owner_profiles','constraint','business_owner_profiles_referred_by_publisher_id_fkey','FOREIGN KEY (referred_by_publisher_id) REFERENCES publisher_profiles(id) ON DELETE SET NULL'),
('business_owner_profiles','constraint','business_owner_profiles_user_id_fkey','FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE'),
('business_owner_profiles','index','business_owner_profiles_pkey','CREATE UNIQUE INDEX business_owner_profiles_pkey ON public.business_owner_profiles USING btree (user_id)'),
('business_owner_profiles','index','business_owner_profiles_referrer_idx','CREATE INDEX business_owner_profiles_referrer_idx ON public.business_owner_profiles USING btree (referred_by_publisher_id) WHERE (referred_by_publisher_id IS NOT NULL)'),
('business_owner_profiles','policy','Business owners can create own profile','a|authenticated||(( SELECT auth.uid() AS uid) = user_id)'),
('business_owner_profiles','policy','Business owners can read own profile','r|authenticated|(( SELECT auth.uid() AS uid) = user_id)|'),
('business_owner_profiles','policy','Business owners can update own profile','w|authenticated|(( SELECT auth.uid() AS uid) = user_id)|(( SELECT auth.uid() AS uid) = user_id)'),
('business_owner_profiles','trigger','guard_business_owner_referral_update','CREATE TRIGGER guard_business_owner_referral_update BEFORE UPDATE OF referred_by_publisher_id ON public.business_owner_profiles FOR EACH ROW EXECUTE FUNCTION private.guard_business_owner_referral_update()'),
('businesses','constraint','businesses_name_length','CHECK ((char_length(name) <= 120))'),
('businesses','constraint','businesses_owner_id_fkey','FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE'),
('businesses','constraint','businesses_pkey','PRIMARY KEY (id)'),
('businesses','constraint','businesses_shop_status_mode_check','CHECK ((shop_status_mode = ANY (ARRAY[''closed''::text, ''open''::text, ''available_for_bookings''::text, ''hours''::text])))'),
('businesses','constraint','businesses_slug_format','CHECK ((slug ~ ''^[a-z0-9]+(?:-[a-z0-9]+)*$''::text))'),
('businesses','constraint','businesses_slug_key','UNIQUE (slug)'),
('businesses','constraint','shop_hours_have_schedule','CHECK (((shop_status_mode <> ''hours''::text) OR (shop_schedule IS NOT NULL)))'),
('businesses','index','businesses_owner_id_idx','CREATE INDEX businesses_owner_id_idx ON public.businesses USING btree (owner_id)'),
('businesses','index','businesses_pkey','CREATE UNIQUE INDEX businesses_pkey ON public.businesses USING btree (id)'),
('businesses','index','businesses_published_slug_idx','CREATE INDEX businesses_published_slug_idx ON public.businesses USING btree (slug) WHERE is_published'),
('businesses','index','businesses_slug_key','CREATE UNIQUE INDEX businesses_slug_key ON public.businesses USING btree (slug)'),
('businesses','policy','Business owners create their own business','a|authenticated||(owner_id = ( SELECT auth.uid() AS uid))'),
('businesses','policy','Business owners delete their own business','d|authenticated|(owner_id = ( SELECT auth.uid() AS uid))|'),
('businesses','policy','Business owners read their own business','r|authenticated|(owner_id = ( SELECT auth.uid() AS uid))|'),
('businesses','policy','Business owners update their own business','w|authenticated|(owner_id = ( SELECT auth.uid() AS uid))|(owner_id = ( SELECT auth.uid() AS uid))'),
('businesses','policy','Public read published businesses','r|anon,authenticated|(is_published = true)|'),
('customer_profiles','constraint','customer_profiles_exact_address_check','CHECK (((exact_address IS NULL) OR (char_length(btrim(exact_address)) <= 280)))'),
('customer_profiles','constraint','customer_profiles_pkey','PRIMARY KEY (user_id)'),
('customer_profiles','constraint','customer_profiles_place_check','CHECK (((char_length(btrim(place)) >= 2) AND (char_length(btrim(place)) <= 120)))'),
('customer_profiles','constraint','customer_profiles_profile_name_check','CHECK (((char_length(btrim(profile_name)) >= 2) AND (char_length(btrim(profile_name)) <= 100)))'),
('customer_profiles','constraint','customer_profiles_user_id_fkey','FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE'),
('customer_profiles','index','customer_profiles_pkey','CREATE UNIQUE INDEX customer_profiles_pkey ON public.customer_profiles USING btree (user_id)'),
('customer_profiles','policy','Customers can create their own profile','a|authenticated||(user_id = ( SELECT auth.uid() AS uid))'),
('customer_profiles','policy','Customers can read their own profile','r|authenticated|(user_id = ( SELECT auth.uid() AS uid))|'),
('customer_profiles','policy','Customers can update their own profile','w|authenticated|(user_id = ( SELECT auth.uid() AS uid))|(user_id = ( SELECT auth.uid() AS uid))'),
('customer_profiles','trigger','customer_profiles_sync_name_on_insert','CREATE TRIGGER customer_profiles_sync_name_on_insert AFTER INSERT ON public.customer_profiles FOR EACH ROW EXECUTE FUNCTION sync_customer_profile_name_to_records()'),
('customer_profiles','trigger','customer_profiles_sync_name_on_update','CREATE TRIGGER customer_profiles_sync_name_on_update AFTER UPDATE OF profile_name ON public.customer_profiles FOR EACH ROW EXECUTE FUNCTION sync_customer_profile_name_to_records()'),
('service_booking_requests','constraint','appointment_payment_method_check','CHECK ((((payment_method IS NULL) AND (status <> ''confirmed''::text)) OR ((NOT (payment_method IS DISTINCT FROM ''pay_at_appointment''::text)) AND ((appointment_time IS NOT NULL) OR is_consultation) AND (status = ANY (ARRAY[''confirmed''::text, ''completed''::text])))))'),
('service_booking_requests','constraint','consultation_pricing_check','CHECK ((((consultation_total_zar IS NULL) AND (consultation_deposit_zar IS NULL)) OR (is_consultation AND (consultation_total_zar IS NOT NULL) AND (consultation_deposit_zar IS NOT NULL) AND (consultation_total_zar >= (0)::numeric) AND ((consultation_deposit_zar >= (0)::numeric) AND (consultation_deposit_zar <= consultation_total_zar)) AND (consultation_total_zar < (''10000000000''::bigint)::numeric))))'),
('service_booking_requests','constraint','service_booking_requests_appointment_note_check','CHECK ((char_length(appointment_note) <= 500))'),
('service_booking_requests','constraint','service_booking_requests_business_id_fkey','FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE'),
('service_booking_requests','constraint','service_booking_requests_check','CHECK (((payment_received_at IS NULL) OR (status = ANY (ARRAY[''confirmed''::text, ''completed''::text]))))'),
('service_booking_requests','constraint','service_booking_requests_check1','CHECK (((payment_received_zar IS NULL) OR ((payment_received_zar > (0)::numeric) AND (payment_received_zar < (''10000000000''::bigint)::numeric) AND (payment_received_at IS NOT NULL) AND (appointment_time IS NOT NULL) AND (NOT (payment_method IS DISTINCT FROM ''pay_at_appointment''::text)) AND (status = ANY (ARRAY[''confirmed''::text, ''completed''::text])))))'),
('service_booking_requests','constraint','service_booking_requests_contact_email_check','CHECK (((contact_email IS NULL) OR ((char_length(btrim(contact_email)) >= 5) AND (char_length(btrim(contact_email)) <= 160))))'),
('service_booking_requests','constraint','service_booking_requests_contact_phone_check','CHECK (((contact_phone IS NULL) OR ((char_length(btrim(contact_phone)) >= 7) AND (char_length(btrim(contact_phone)) <= 40))))'),
('service_booking_requests','constraint','service_booking_requests_contact_required','CHECK (((NULLIF(btrim(COALESCE(contact_phone, ''''::text)), ''''::text) IS NOT NULL) OR (NULLIF(btrim(COALESCE(contact_email, ''''::text)), ''''::text) IS NOT NULL)))'),
('service_booking_requests','constraint','service_booking_requests_customer_name_check','CHECK (((char_length(btrim(customer_name)) >= 2) AND (char_length(btrim(customer_name)) <= 100)))'),
('service_booking_requests','constraint','service_booking_requests_customer_user_id_fkey','FOREIGN KEY (customer_user_id) REFERENCES auth.users(id) ON DELETE SET NULL'),
('service_booking_requests','constraint','service_booking_requests_event_location_check','CHECK (((char_length(btrim(event_location)) >= 2) AND (char_length(btrim(event_location)) <= 180)))'),
('service_booking_requests','constraint','service_booking_requests_guest_count_check','CHECK (((guest_count IS NULL) OR ((guest_count >= 1) AND (guest_count <= 100000))))'),
('service_booking_requests','constraint','service_booking_requests_item_id_fkey','FOREIGN KEY (item_id) REFERENCES business_items(id) ON DELETE CASCADE'),
('service_booking_requests','constraint','service_booking_requests_notes_check','CHECK ((char_length(notes) <= 1500))'),
('service_booking_requests','constraint','service_booking_requests_pkey','PRIMARY KEY (id)'),
('service_booking_requests','constraint','service_booking_requests_status_check','CHECK (((status = ANY (ARRAY[''pending''::text, ''accepted''::text, ''declined''::text, ''completed''::text])) OR (((appointment_time IS NOT NULL) OR is_consultation) AND (status = ANY (ARRAY[''alternative_proposed''::text, ''awaiting_payment''::text, ''confirmed''::text, ''cancelled''::text])))))'),
('service_booking_requests','index','service_booking_requests_by_business','CREATE INDEX service_booking_requests_by_business ON public.service_booking_requests USING btree (business_id, created_at DESC)'),
('service_booking_requests','index','service_booking_requests_customer_created_idx','CREATE INDEX service_booking_requests_customer_created_idx ON public.service_booking_requests USING btree (customer_user_id, created_at DESC) WHERE (customer_user_id IS NOT NULL)'),
('service_booking_requests','index','service_booking_requests_pkey','CREATE UNIQUE INDEX service_booking_requests_pkey ON public.service_booking_requests USING btree (id)'),
('service_booking_requests','index','service_booking_requests_tracking_token_idx','CREATE UNIQUE INDEX service_booking_requests_tracking_token_idx ON public.service_booking_requests USING btree (tracking_token) WHERE (tracking_token IS NOT NULL)'),
('service_booking_requests','policy','Customers can read their own service bookings','r|authenticated|(customer_user_id = ( SELECT auth.uid() AS uid))|'),
('service_booking_requests','policy','Owners can read their business booking requests','r|authenticated|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = service_booking_requests.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))|'),
('service_booking_requests','policy','Owners can update their business booking request statuses','w|authenticated|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = service_booking_requests.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = service_booking_requests.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))'),
('service_booking_requests','policy','Public can request a published available service','a|anon,authenticated||((status = ''pending''::text) AND ((customer_user_id IS NULL) OR (customer_user_id = ( SELECT auth.uid() AS uid))) AND (EXISTS ( SELECT 1
   FROM (businesses b
     JOIN business_items i ON ((i.business_id = b.id)))
  WHERE ((b.id = service_booking_requests.business_id) AND (i.id = service_booking_requests.item_id) AND (b.is_published = true) AND (i.item_type = ''service''::text) AND (i.is_available = true)))))'),
('service_booking_requests','policy','appointment_responses_use_rpc','w|authenticated|(((appointment_time IS NULL) AND (NOT is_consultation)) OR (status = ''accepted''::text))|(((appointment_time IS NULL) AND (NOT is_consultation)) OR (status = ''completed''::text))'),
('service_booking_requests','policy','consultation_pricing_owner_only','a|anon,authenticated||((consultation_total_zar IS NULL) AND (consultation_deposit_zar IS NULL))'),
('service_booking_requests','trigger','appointment_pin_status','CREATE TRIGGER appointment_pin_status AFTER UPDATE OF status ON public.service_booking_requests FOR EACH ROW WHEN (((old.status IS DISTINCT FROM new.status) AND ((new.appointment_time IS NOT NULL) OR new.is_consultation))) EXECUTE FUNCTION storenest_booking_private.sync_appointment_pin()'),
('service_booking_requests','trigger','prepare_appointment_tracking','CREATE TRIGGER prepare_appointment_tracking BEFORE INSERT ON public.service_booking_requests FOR EACH ROW EXECUTE FUNCTION storenest_booking_private.prepare_appointment_tracking()'),
('service_booking_requests','trigger','service_booking_requests_analytics_lifecycle','CREATE TRIGGER service_booking_requests_analytics_lifecycle AFTER INSERT OR UPDATE OF status ON public.service_booking_requests FOR EACH ROW EXECUTE FUNCTION storenest_private.record_analytics_lifecycle_transition(''booking'')'),
('storefront_orders','constraint','storefront_orders_business_id_fkey','FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE'),
('storefront_orders','constraint','storefront_orders_contact_email_check','CHECK (((contact_email IS NULL) OR (((char_length(btrim(contact_email)) >= 5) AND (char_length(btrim(contact_email)) <= 160)) AND (POSITION((''@''::text) IN (contact_email)) > 1) AND (POSITION((''.''::text) IN (split_part(contact_email, ''@''::text, 2))) > 1))))'),
('storefront_orders','constraint','storefront_orders_contact_phone_check','CHECK (((char_length(btrim(contact_phone)) >= 7) AND (char_length(btrim(contact_phone)) <= 40)))'),
('storefront_orders','constraint','storefront_orders_customer_name_check','CHECK (((char_length(btrim(customer_name)) >= 2) AND (char_length(btrim(customer_name)) <= 100)))'),
('storefront_orders','constraint','storefront_orders_customer_user_id_fkey','FOREIGN KEY (customer_user_id) REFERENCES auth.users(id) ON DELETE SET NULL'),
('storefront_orders','constraint','storefront_orders_items_check','CHECK ((jsonb_typeof(items) = ''array''::text))'),
('storefront_orders','constraint','storefront_orders_payment_method_check','CHECK ((payment_method = ANY (ARRAY[''pay_on_collection''::text, ''card''::text])))'),
('storefront_orders','constraint','storefront_orders_payment_status_check','CHECK ((payment_status = ANY (ARRAY[''unpaid''::text, ''pending''::text, ''paid''::text, ''failed''::text, ''refunded''::text])))'),
('storefront_orders','constraint','storefront_orders_pkey','PRIMARY KEY (id)'),
('storefront_orders','constraint','storefront_orders_status_check','CHECK ((status = ANY (ARRAY[''new''::text, ''accepted''::text, ''preparing''::text, ''prepared''::text, ''ready''::text, ''completed''::text, ''cancelled''::text])))'),
('storefront_orders','constraint','storefront_orders_subtotal_check','CHECK ((subtotal >= (0)::numeric))'),
('storefront_orders','index','storefront_orders_business_created_idx','CREATE INDEX storefront_orders_business_created_idx ON public.storefront_orders USING btree (business_id, created_at DESC)'),
('storefront_orders','index','storefront_orders_customer_user_created_idx','CREATE INDEX storefront_orders_customer_user_created_idx ON public.storefront_orders USING btree (customer_user_id, created_at DESC) WHERE (customer_user_id IS NOT NULL)'),
('storefront_orders','index','storefront_orders_pkey','CREATE UNIQUE INDEX storefront_orders_pkey ON public.storefront_orders USING btree (id)'),
('storefront_orders','policy','Customers can read their own storefront orders','r|authenticated|(customer_user_id = ( SELECT auth.uid() AS uid))|'),
('storefront_orders','policy','Owners can read their storefront orders','r|authenticated|(EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = storefront_orders.business_id) AND (b.owner_id = ( SELECT auth.uid() AS uid)))))|'),
('storefront_orders','policy','Verified customers with profiles can submit orders','a|authenticated||((customer_user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM customer_profiles cp
  WHERE (cp.user_id = ( SELECT auth.uid() AS uid)))) AND (status = ''new''::text) AND (payment_status =
CASE
    WHEN (payment_method = ''card''::text) THEN ''pending''::text
    ELSE ''unpaid''::text
END) AND (EXISTS ( SELECT 1
   FROM businesses b
  WHERE ((b.id = storefront_orders.business_id) AND (b.is_published = true)))))'),
('storefront_orders','trigger','storefront_card_commission_on_confirmation','CREATE TRIGGER storefront_card_commission_on_confirmation AFTER UPDATE OF payment_status, status ON public.storefront_orders FOR EACH ROW WHEN (((new.payment_method = ''card''::text) AND (new.payment_status = ''paid''::text) AND (new.status = ''completed''::text) AND ((old.payment_status IS DISTINCT FROM new.payment_status) OR (old.status IS DISTINCT FROM new.status)))) EXECUTE FUNCTION private.record_completed_card_order_financials()'),
('storefront_orders','trigger','storefront_order_collection_pin_insert','CREATE TRIGGER storefront_order_collection_pin_insert AFTER INSERT ON public.storefront_orders FOR EACH ROW EXECUTE FUNCTION storenest_private.create_storefront_order_collection_pin()'),
('storefront_orders','trigger','storefront_orders_analytics_lifecycle','CREATE TRIGGER storefront_orders_analytics_lifecycle AFTER INSERT OR UPDATE OF status ON public.storefront_orders FOR EACH ROW EXECUTE FUNCTION storenest_private.record_analytics_lifecycle_transition(''order'')'),
('storefront_orders','trigger','storefront_orders_customer_profile_insert','CREATE TRIGGER storefront_orders_customer_profile_insert BEFORE INSERT ON public.storefront_orders FOR EACH ROW EXECUTE FUNCTION attach_storefront_order_customer_profile()'),
('storefront_orders','trigger','storefront_orders_prepare_insert','CREATE TRIGGER storefront_orders_prepare_insert BEFORE INSERT ON public.storefront_orders FOR EACH ROW EXECUTE FUNCTION prepare_storefront_order()');
CREATE TEMP TABLE primary_expected_functions(schema_name text,name text,signature text,security_definer boolean,grants text,def_md5 text) ON COMMIT PRESERVE ROWS;
INSERT INTO primary_expected_functions VALUES
('private','get_my_publisher_commission_records','','true','authenticated:EXECUTE,postgres:EXECUTE','5ca830076c9e9a90b8cc3f8b40fd9c0b'),
('private','get_my_publisher_commission_summary','','true','authenticated:EXECUTE,postgres:EXECUTE','a62e7705c51c1080d35be5741727c078'),
('private','get_platform_admin_publisher_commission_report','','true','authenticated:EXECUTE,postgres:EXECUTE','a5f85cacc639c1575e3efe84fa2f68c8'),
('private','guard_publisher_commission_earned','','true','postgres:EXECUTE','79e8c94eb034733ded4b75f5dd62c3cd'),
('private','record_completed_card_order_financials','','true','postgres:EXECUTE','749516a48e0cc4d3a4fe2f747d04113d'),
('private','record_storefront_order_publisher_commission','p_order_id uuid','true','postgres:EXECUTE','6f182ecd0a5f4c54fcea12eedd873b03'),
('private','record_test_publisher_commission','p_test_transaction_id uuid','true','postgres:EXECUTE','c5049022afb56728e2cdb19272962e3c'),
('private','run_publisher_commission_test_1','','true','authenticated:EXECUTE,postgres:EXECUTE','8252ed13bd0ccf24457aa9ecd6c18086'),
('public','attach_storefront_order_customer_profile','','false','PUBLIC:EXECUTE,anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','0c4a408933994d4cee3be1d793fac514'),
('public','confirm_appointment_payment','p_id uuid, p_amount numeric, p_version timestamp with time zone','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','d83c49240ed5992fd74be19c83611207'),
('public','confirm_storefront_order_cash_payment','p_order_id uuid','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','40af79884eb88d5327f4c38e270a4f0a'),
('public','get_facebook_api_configuration_status','','true','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','6ab51c3b804a31525eb2e66b9c4d4c0b'),
('public','get_my_publisher_commission_records','','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','4d5c08c1b8f3dd7476e07841a19f3399'),
('public','get_my_publisher_commission_summary','','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','0d0a8264afe058cbf5ee367a756d45ee'),
('public','get_platform_admin_publisher_commission_report','','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','853143bc0928398054649c92eeee04fd'),
('public','get_service_booking_progress','p_booking_id uuid, p_tracking_token uuid','false','anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','a86a3a97a5ae0ca78e109fcdd34a56b4'),
('public','get_service_booking_progress_v2','p_booking_id uuid, p_tracking_token uuid','false','anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','6bdce22245f61f8272f20060b2406893'),
('public','get_service_booking_progress_v3','p_booking_id uuid, p_tracking_token uuid','false','anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','7dcc9285494700c976e2dafaed8887d3'),
('public','get_storefront_order_collection_pin','p_order_id uuid','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','16cbf2e1616b9f43af4bc6a96401ba34'),
('public','get_storefront_order_progress','p_order_id uuid, p_tracking_token text','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','ad9121e414665b8cf4ce9c63b7c8c38c'),
('public','hq_publisher_commission_totals','','true','postgres:EXECUTE,service_role:EXECUTE','de13b3ef9508d44e4e1ccd706858b297'),
('public','prepare_storefront_order','','false','postgres:EXECUTE,service_role:EXECUTE','790dbd594b46b5ac88c9a6a968be4003'),
('public','read_appointment_pin','p_id uuid, p_token uuid','false','anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','3790376198ea25a52f00e3c6f4eeba18'),
('public','run_publisher_commission_test_1','','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','d01f8bd5fad4a0a1cda9df8b954903f7'),
('public','save_facebook_api_configuration','p_meta_app_id text, p_meta_app_secret text','true','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','fe46e508bc5bebe6c46b5c0356169ad7'),
('public','undo_appointment_payment_method','p_booking_id uuid, p_version timestamp with time zone, p_token uuid','false','anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','a4aad2ac226b4ebf3a3494a2e32ead1c'),
('public','update_storefront_order_status','p_order_id uuid, p_next_status text','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','e0c074ad56c5046211d2660b6986bb1d'),
('public','verify_appointment_pin','p_id uuid, p_pin text','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','9c8cbc5fef0c52bb0bae01bd44b51b64'),
('public','verify_storefront_order_collection_pin','p_order_id uuid, p_pin text','false','authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE','813f968d90d31564c08fba5811955026'),
('storenest_private','confirm_storefront_order_cash_payment','p_order_id uuid','true','authenticated:EXECUTE,postgres:EXECUTE','678fa47fbeba4fe46b9cb144f9e42659'),
('storenest_private','create_storefront_order_collection_pin','','true','postgres:EXECUTE','3f1963e9fde15ca4da125fae0d6b94c9'),
('storenest_private','get_storefront_order_collection_pin','p_order_id uuid','true','authenticated:EXECUTE,postgres:EXECUTE','95332b407592581afb06d19546ae4228'),
('storenest_private','update_storefront_order_status','p_order_id uuid, p_next_status text','true','authenticated:EXECUTE,postgres:EXECUTE','d01d6da13a78c300528ce8d95532eaf7'),
('storenest_private','verify_storefront_order_collection_pin','p_order_id uuid, p_pin text','true','authenticated:EXECUTE,postgres:EXECUTE','c93e932bdf9fb569199c98b7f7937f70');
CREATE TEMP TABLE primary_expected_grants(table_name text,grantee text,privilege_type text) ON COMMIT PRESERVE ROWS;
INSERT INTO primary_expected_grants VALUES
('business_items','anon','DELETE'),
('business_items','anon','INSERT'),
('business_items','anon','REFERENCES'),
('business_items','anon','SELECT'),
('business_items','anon','TRIGGER'),
('business_items','anon','TRUNCATE'),
('business_items','anon','UPDATE'),
('business_items','authenticated','DELETE'),
('business_items','authenticated','INSERT'),
('business_items','authenticated','REFERENCES'),
('business_items','authenticated','SELECT'),
('business_items','authenticated','TRIGGER'),
('business_items','authenticated','TRUNCATE'),
('business_items','authenticated','UPDATE'),
('business_items','service_role','DELETE'),
('business_items','service_role','INSERT'),
('business_items','service_role','REFERENCES'),
('business_items','service_role','SELECT'),
('business_items','service_role','TRIGGER'),
('business_items','service_role','TRUNCATE'),
('business_items','service_role','UPDATE'),
('business_owner_profiles','authenticated','DELETE'),
('business_owner_profiles','authenticated','REFERENCES'),
('business_owner_profiles','authenticated','SELECT'),
('business_owner_profiles','authenticated','TRIGGER'),
('business_owner_profiles','authenticated','TRUNCATE'),
('business_owner_profiles','service_role','DELETE'),
('business_owner_profiles','service_role','INSERT'),
('business_owner_profiles','service_role','REFERENCES'),
('business_owner_profiles','service_role','SELECT'),
('business_owner_profiles','service_role','TRIGGER'),
('business_owner_profiles','service_role','TRUNCATE'),
('business_owner_profiles','service_role','UPDATE'),
('businesses','anon','DELETE'),
('businesses','anon','INSERT'),
('businesses','anon','REFERENCES'),
('businesses','anon','SELECT'),
('businesses','anon','TRIGGER'),
('businesses','anon','TRUNCATE'),
('businesses','anon','UPDATE'),
('businesses','authenticated','DELETE'),
('businesses','authenticated','INSERT'),
('businesses','authenticated','REFERENCES'),
('businesses','authenticated','SELECT'),
('businesses','authenticated','TRIGGER'),
('businesses','authenticated','TRUNCATE'),
('businesses','authenticated','UPDATE'),
('businesses','service_role','DELETE'),
('businesses','service_role','INSERT'),
('businesses','service_role','REFERENCES'),
('businesses','service_role','SELECT'),
('businesses','service_role','TRIGGER'),
('businesses','service_role','TRUNCATE'),
('businesses','service_role','UPDATE'),
('customer_profiles','authenticated','DELETE'),
('customer_profiles','authenticated','INSERT'),
('customer_profiles','authenticated','REFERENCES'),
('customer_profiles','authenticated','SELECT'),
('customer_profiles','authenticated','TRIGGER'),
('customer_profiles','authenticated','TRUNCATE'),
('customer_profiles','authenticated','UPDATE'),
('customer_profiles','service_role','DELETE'),
('customer_profiles','service_role','INSERT'),
('customer_profiles','service_role','REFERENCES'),
('customer_profiles','service_role','SELECT'),
('customer_profiles','service_role','TRIGGER'),
('customer_profiles','service_role','TRUNCATE'),
('customer_profiles','service_role','UPDATE'),
('service_booking_requests','anon','INSERT'),
('service_booking_requests','authenticated','INSERT'),
('service_booking_requests','authenticated','SELECT'),
('service_booking_requests','service_role','DELETE'),
('service_booking_requests','service_role','INSERT'),
('service_booking_requests','service_role','REFERENCES'),
('service_booking_requests','service_role','SELECT'),
('service_booking_requests','service_role','TRIGGER'),
('service_booking_requests','service_role','TRUNCATE'),
('service_booking_requests','service_role','UPDATE'),
('storefront_orders','authenticated','INSERT'),
('storefront_orders','authenticated','SELECT'),
('storefront_orders','service_role','DELETE'),
('storefront_orders','service_role','INSERT'),
('storefront_orders','service_role','REFERENCES'),
('storefront_orders','service_role','SELECT'),
('storefront_orders','service_role','TRIGGER'),
('storefront_orders','service_role','TRUNCATE'),
('storefront_orders','service_role','UPDATE');
CREATE TEMP VIEW primary_actual_objects AS
WITH target AS (
 SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN ('storefront_orders','service_booking_requests','businesses','business_items','business_owner_profiles','customer_profiles')
)
SELECT x.table_name,x.kind,x.name,x.definition FROM (
 SELECT t.relname table_name,'constraint' kind,k.conname name,pg_get_constraintdef(k.oid) definition FROM target t JOIN pg_constraint k ON k.conrelid=t.oid
 UNION ALL SELECT t.relname,'index',i.indexrelid::regclass::text,pg_get_indexdef(i.indexrelid) FROM target t JOIN pg_index i ON i.indrelid=t.oid
 UNION ALL SELECT t.relname,'trigger',g.tgname,pg_get_triggerdef(g.oid) FROM target t JOIN pg_trigger g ON g.tgrelid=t.oid AND NOT g.tgisinternal
 UNION ALL SELECT t.relname,'policy',pol.polname,concat(pol.polcmd,'|',(SELECT string_agg(CASE WHEN z=0 THEN 'PUBLIC' ELSE pg_get_userbyid(z) END,',' ORDER BY CASE WHEN z=0 THEN 'PUBLIC' ELSE pg_get_userbyid(z) END) FROM unnest(pol.polroles) z),'|',coalesce(pg_get_expr(pol.polqual,pol.polrelid),''),'|',coalesce(pg_get_expr(pol.polwithcheck,pol.polrelid),'')) FROM target t JOIN pg_policy pol ON pol.polrelid=t.oid
) x;
DO $check$
DECLARE missing text; different text; extras text; begin
 SELECT string_agg(e.kind||':'||e.table_name||'.'||e.name,', ' ORDER BY e.kind,e.table_name,e.name)
 INTO missing FROM primary_expected_objects e LEFT JOIN primary_actual_objects a USING(table_name,kind,name)
 WHERE a.name IS NULL;
 SELECT string_agg(e.kind||':'||e.table_name||'.'||e.name,', ' ORDER BY e.kind,e.table_name,e.name)
 INTO different FROM primary_expected_objects e JOIN primary_actual_objects a USING(table_name,kind,name)
 WHERE md5(e.definition) <> md5(a.definition);
 SELECT string_agg(a.kind||':'||a.table_name||'.'||a.name,', ' ORDER BY a.kind,a.table_name,a.name)
 INTO extras FROM primary_actual_objects a LEFT JOIN primary_expected_objects e USING(table_name,kind,name)
 WHERE e.name IS NULL;
 IF different IS NOT NULL THEN
   RAISE NOTICE 'Constraint comparison expected: %', (SELECT definition FROM primary_expected_objects WHERE kind='constraint' AND name='storefront_orders_contact_email_check');
   RAISE NOTICE 'Constraint comparison actual: %', (SELECT definition FROM primary_actual_objects WHERE kind='constraint' AND name='storefront_orders_contact_email_check');
 END IF;
 IF missing IS NOT NULL OR different IS NOT NULL OR extras IS NOT NULL THEN
   RAISE EXCEPTION 'Primary DDL mismatch: missing=[%], altered=[%], extra=[%]',coalesce(missing,''),coalesce(different,''),coalesce(extras,'');
 END IF;
 RAISE NOTICE 'Primary DDL object definitions: % matched', (SELECT count(*) FROM primary_expected_objects);
END $check$;
-- Report function presence and security attributes without copying function bodies.
CREATE TEMP VIEW primary_actual_functions AS
SELECT n.nspname schema_name,p.proname name,pg_get_function_identity_arguments(p.oid) signature,
p.prosecdef security_definer,md5(pg_get_functiondef(p.oid)) def_md5,
coalesce((SELECT string_agg(DISTINCT CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END||':'||x.privilege_type,',' ORDER BY CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END||':'||x.privilege_type) FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x),'') grants
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname IN ('public','private','storenest_private') AND (p.proname ILIKE '%order%' OR p.proname ILIKE '%book%' OR p.proname ILIKE '%pin%' OR p.proname ILIKE '%cash%' OR p.proname ILIKE '%payment%' OR p.proname ILIKE '%commission%');
DO $func$
DECLARE missing text; flags text; extra text; begin
 SELECT string_agg(e.schema_name||'.'||e.name||'('||e.signature||')',', ') INTO missing FROM primary_expected_functions e LEFT JOIN primary_actual_functions a USING(schema_name,name,signature) WHERE a.name IS NULL;
 SELECT string_agg(e.schema_name||'.'||e.name||'('||e.signature||')',', ') INTO flags FROM primary_expected_functions e JOIN primary_actual_functions a USING(schema_name,name,signature) WHERE e.security_definer IS DISTINCT FROM a.security_definer OR e.grants<>a.grants;
 SELECT string_agg(a.schema_name||'.'||a.name||'('||a.signature||')',', ') INTO extra FROM primary_actual_functions a LEFT JOIN primary_expected_functions e USING(schema_name,name,signature) WHERE e.name IS NULL;
 IF missing IS NOT NULL OR flags IS NOT NULL OR extra IS NOT NULL THEN RAISE EXCEPTION 'Primary function mismatch: missing=[%], permissions=[%], extra=[%]',coalesce(missing,''),coalesce(flags,''),coalesce(extra,''); END IF;
 RAISE NOTICE 'Primary function signatures/privileges: % matched', (SELECT count(*) FROM primary_expected_functions);
END $func$;
DO $grant$
DECLARE missing text; extra text; begin
 SELECT string_agg(e.table_name||':'||e.grantee||':'||e.privilege_type,', ') INTO missing
 FROM primary_expected_grants e LEFT JOIN information_schema.role_table_grants a
 ON a.table_schema='public' AND a.table_name=e.table_name AND a.grantee=e.grantee AND a.privilege_type=e.privilege_type WHERE a.table_name IS NULL;
 SELECT string_agg(a.table_name||':'||a.grantee||':'||a.privilege_type,', ') INTO extra
 FROM information_schema.role_table_grants a LEFT JOIN primary_expected_grants e
 ON a.table_name=e.table_name AND a.grantee=e.grantee AND a.privilege_type=e.privilege_type
 WHERE a.table_schema='public' AND a.table_name IN ('storefront_orders','service_booking_requests','businesses','business_items','business_owner_profiles','customer_profiles')
 AND a.grantee IN ('anon','authenticated','service_role','PUBLIC') AND e.table_name IS NULL;
 IF missing IS NOT NULL OR extra IS NOT NULL THEN RAISE EXCEPTION 'Primary grants mismatch: missing=[%], extra=[%]',coalesce(missing,''),coalesce(extra,''); END IF;
 RAISE NOTICE 'Primary table grants: % matched', (SELECT count(*) FROM primary_expected_grants);
END $grant$;
