-- Existing enquiries have a date only. Appointment requests also carry a South African local time.
alter table public.service_booking_requests add column appointment_time time without time zone;
