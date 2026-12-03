-- Camp bookings now pay through Stripe Checkout (Stripe's hosted payment page).
-- The session id lets us close an abandoned checkout and check a payment if the webhook is slow.
alter table public.bookings add column if not exists stripe_checkout_session_id text;
create index if not exists bookings_checkout_session_idx on public.bookings (stripe_checkout_session_id);
