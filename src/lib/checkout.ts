import "server-only";
import { timingSafeEqual } from "node:crypto";
import { getStripe, stripeConfigured } from "./stripe";
import { createAdminClient } from "./supabase/server";

/** Frees the places of an unpaid booking straight away (checkout abandoned, cancelled or failed to open). */
export async function releaseHold(bookingId: string) {
  const db = createAdminClient();
  const { data } = await db.from("bookings").update({ status: "expired", hold_expires_at: new Date().toISOString() })
    .eq("id", bookingId).eq("status", "pending").select("id");
  if (data?.length) {
    await db.from("instalments").update({ status: "cancelled" }).eq("booking_id", bookingId).in("status", ["scheduled", "processing"]);
  }
}

/**
 * The parent pressed "Back" on Stripe's checkout page. Closes that checkout so it can't be paid
 * later, and frees the places so they can start again (their answers are kept in the browser).
 */
export async function cancelCheckout(ref: string, token: string): Promise<boolean> {
  if (!/^PS-[A-Z0-9]{6}$/.test(ref) || !/^[a-f0-9]{32}$/.test(token) || !stripeConfigured()) return false;
  const db = createAdminClient();
  const { data: booking } = await db.from("bookings").select("id, status, stripe_checkout_session_id").eq("ref", ref).maybeSingle();
  if (!booking?.stripe_checkout_session_id || booking.status !== "pending") return false;
  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(booking.stripe_checkout_session_id);
  const expected = Buffer.from(session.metadata?.cancel_token ?? "");
  const given = Buffer.from(token);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  if (session.status === "complete") return false; // They paid after all: the webhook confirms it.
  if (session.status === "open") {
    try { await stripe.checkout.sessions.expire(session.id); } catch { /* already closing */ }
  }
  await releaseHold(booking.id);
  return true;
}
