// The "pay by card" link in the failed-bank-payment email (see stripe-webhook/payment-failure.ts).
// GET ?id=<payment_failures.id>&token=<its secret token> -> sends the employer to a fresh Stripe
// checkout for the same amount. Card only, so the payment is settled on the spot.
// The amount comes from our own record, never from the link.
//
// Deploy with --no-verify-jwt: it is opened straight from an email; the token is the authentication.
// Env vars: STRIPE_SECRET_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2024-06-20" });
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const SITE_ORIGIN = "https://verdetalent.com";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const go = (url: string) => new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store" } });
const say = (text: string, status: number) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
const HELP = "Please email contact@verdetalent.com and we'll sort it out.";

Deno.serve(async (req) => {
  // Email scanners probe links with HEAD; don't open a checkout for those.
  if (req.method !== "GET") return say("", req.method === "HEAD" ? 200 : 405);
  try {
    const params = new URL(req.url).searchParams;
    const id = params.get("id") || "", token = params.get("token") || "";
    if (!UUID.test(id) || !UUID.test(token)) return say(`This payment link isn't complete. ${HELP}`, 400);

    const { data: failure, error } = await supabase.from("payment_failures").select("*").eq("id", id).eq("token", token).maybeSingle();
    if (error) throw error;
    if (!failure) return say(`We couldn't find this payment. ${HELP}`, 404);

    let back = `${SITE_ORIGIN}/employer-account.html`;
    if (failure.job_posting_id) {
      const { data: job, error: jobError } = await supabase.from("job_postings").select("id, manage_token").eq("id", failure.job_posting_id).maybeSingle();
      if (jobError) throw jobError;
      if (job) back = `${SITE_ORIGIN}/manage-posting.html?id=${job.id}&token=${encodeURIComponent(job.manage_token)}`;
    }
    if (failure.resolved_at) return go(back);

    // Opening the link twice returns to the same checkout, so nobody pays twice.
    if (failure.retry_session_id) {
      const open = await stripe.checkout.sessions.retrieve(failure.retry_session_id);
      if (open.status === "open" && open.url) return go(open.url);
      if (open.status === "complete") return go(back);
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [{
        price_data: {
          currency: "usd",
          unit_amount: failure.amount_cents,
          product_data: { name: failure.kind === "pack" ? `Verde Talent: ${failure.label}` : failure.kind === "featured" ? "Verde Talent: Featured job" : "Verde Talent: job posting", description: failure.label },
        },
        quantity: 1,
      }],
      metadata: { kind: "retry", payment_failure_id: failure.id },
      success_url: back,
      cancel_url: back,
    });
    const { error: saveError } = await supabase.from("payment_failures").update({ retry_session_id: session.id }).eq("id", failure.id);
    if (saveError) throw saveError;
    return go(session.url!);
  } catch (err) {
    console.error("retry-payment failed:", err);
    return say(`Something went wrong opening the payment page. Please try the link again, or email contact@verdetalent.com.`, 500);
  }
});
