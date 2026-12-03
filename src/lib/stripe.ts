import "server-only";
import Stripe from "stripe";
import { requireServerEnv } from "./env";

let stripe: Stripe | null = null;

export function getStripe(): Stripe {
  stripe ??= new Stripe(requireServerEnv("STRIPE_SECRET_KEY"), { maxNetworkRetries: 2, appInfo: { name: "Prime Sports UK" } });
  return stripe;
}

export function stripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

/** How long a parent has on Stripe's checkout page. Stripe's minimum is 30 minutes. */
export const CHECKOUT_MINUTES = 31;

/**
 * Creates a one-off Stripe Checkout Session for an amount our server has already worked out.
 * The metadata is copied onto the PaymentIntent, so the existing `payment_intent.succeeded`
 * webhook records the payment exactly as before. With `saveCard`, Checkout keeps the card for
 * the off-session instalments our daily job takes later.
 */
export async function createPaymentCheckout(p: {
  customerId: string;
  amountPence: number;
  name: string;
  description: string;
  saveCard: boolean;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}): Promise<Stripe.Checkout.Session> {
  return getStripe().checkout.sessions.create(
    {
      mode: "payment",
      customer: p.customerId,
      line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: p.amountPence, product_data: { name: p.name, description: p.description } } }],
      payment_intent_data: {
        description: `${p.name}: ${p.description}`.slice(0, 1000),
        metadata: Object.fromEntries(Object.entries(p.metadata).filter(([k]) => k !== "cancel_token")),
        ...(p.saveCard ? { setup_future_usage: "off_session" as const } : {}),
      },
      client_reference_id: p.metadata.booking_id,
      metadata: p.metadata,
      success_url: p.successUrl,
      cancel_url: p.cancelUrl,
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
      locale: "en-GB",
    },
    { idempotencyKey: p.idempotencyKey },
  );
}

/** Finds or creates the Stripe customer for a parent and stores the id on their profile. */
export async function ensureCustomer(
  db: ReturnType<typeof import("./supabase/server").createAdminClient>,
  parent: { id: string; email: string; name: string; phone?: string },
): Promise<string> {
  const { data: profile } = await db.from("profiles").select("stripe_customer_id").eq("id", parent.id).single();
  if (profile?.stripe_customer_id) return profile.stripe_customer_id;
  const customer = await getStripe().customers.create(
    { email: parent.email, name: parent.name, phone: parent.phone, metadata: { parent_id: parent.id } },
    { idempotencyKey: `customer-${parent.id}` },
  );
  await db.from("profiles").update({ stripe_customer_id: customer.id }).eq("id", parent.id);
  return customer.id;
}
