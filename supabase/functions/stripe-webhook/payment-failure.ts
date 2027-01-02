// Safety net for bank payments. A job (or credit pack) goes live as soon as checkout finishes, card
// or bank (Adam, 2027-01-02). A bank payment can still fail days later; Stripe then sends
// checkout.session.async_payment_failed and this file:
//   1. gives the job 2 more days (by pulling expires_at in - nothing scheduled is needed),
//   2. pauses a pack's unused credits, and gives its live jobs the same 2 days,
//   3. emails the employer a link to pay again by card (retry-payment function), and tells Adam.
// Paying again puts everything back, plus any days the job was down.
// Every step is safe to repeat: Stripe redelivers events, and any error returns 500 so it retries.

const GRACE_MS = 2 * 24 * 60 * 60 * 1000;
const FROM = "Verde Talent <postings@updates.verdetalent.com>";
const ADMIN_EMAIL = "contact@verdetalent.com";
const RETRY_URL = `${Deno.env.get("SUPABASE_URL")}/functions/v1/retry-payment`;

// deno-lint-ignore no-explicit-any
type Any = any;
type Snap = { id: string; expires_at: string | null; featured_until: string | null };

const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const money = (cents: number) => "$" + (cents / 100).toLocaleString("en-US");
const ms = (d: string | null | undefined) => (d ? Date.parse(d) : 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
function when(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZone: "America/New_York",
  }) + " Eastern time";
}
function must<T extends { error: Any }>(res: T, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message || JSON.stringify(res.error)}`);
  return res;
}

export async function handlePaymentFailed(session: Any, db: Any, resend: Any): Promise<Response> {
  const meta = session.metadata || {};
  if (session.mode !== "payment") return reply({ received: true, ignored: "not a one-time payment" });
  const kind = meta.purchase_id ? "pack" : meta.job_posting_id ? (meta.kind === "featured" ? "featured" : "posting") : null;
  if (!kind) return reply({ received: true, ignored: "no posting or pack on this payment" });

  let { data: failure } = must(await db.from("payment_failures").select("*").eq("stripe_session_id", session.id).maybeSingle(), "read failure");

  if (!failure) {
    const graceUntil = new Date(Date.now() + GRACE_MS).toISOString();
    let snapshot: Snap[] = [], label = "", email: string | null = null;
    const fields = "id, status, job_title, company_name, company_email, expires_at, featured_until";

    if (kind === "pack") {
      const { data: pack } = must(await db.from("employer_credit_purchases").select("id, status, pack_size, employer_user_id").eq("id", meta.purchase_id).maybeSingle(), "read pack");
      if (!pack) return reply({ received: true, ignored: "pack no longer exists" });
      // The "checkout finished" event hasn't been handled yet: let Stripe try this one again later.
      if (pack.status === "pending_payment") throw new Error(`pack ${pack.id} failed before it was marked paid`);
      const { data: jobs } = must(await db.from("job_postings").select(fields).eq("credit_purchase_id", pack.id).eq("status", "paid").gt("expires_at", new Date().toISOString()), "read pack jobs");
      snapshot = (jobs || []).map((j: Any) => ({ id: j.id, expires_at: j.expires_at, featured_until: j.featured_until }));
      label = `${pack.pack_size}-job posting pack`;
      const { data: user } = await db.auth.admin.getUserById(pack.employer_user_id);
      email = user?.user?.email || null;
    } else {
      const { data: job } = must(await db.from("job_postings").select(fields).eq("id", meta.job_posting_id).maybeSingle(), "read posting");
      if (!job) return reply({ received: true, ignored: "posting no longer exists" });
      if (job.status === "pending_payment") throw new Error(`posting ${job.id} failed before it was marked paid`);
      // They took the job down themselves: nothing to keep live or chase automatically.
      if (job.status !== "paid") {
        must(await resend.emails.send({
          from: FROM, to: ADMIN_EMAIL, subject: `Bank payment failed on a removed job: ${money(session.amount_total)}`,
          text: `The ${money(session.amount_total)} bank payment for "${job.job_title}" at ${job.company_name} failed. ${job.company_email} had already removed the job, so nothing else was sent.`,
        }), "email about removed job");
        return reply({ received: true, ignored: "posting already removed" });
      }
      // A Featured add-on also lengthened the job; without it the job goes back to its own end date.
      const prior = kind === "featured" ? ms(meta.prior_expires_at) : 0;
      snapshot = [{ id: job.id, expires_at: job.expires_at, featured_until: job.featured_until }];
      if (prior) (snapshot[0] as Any).prior_expires_at = meta.prior_expires_at;
      label = `"${job.job_title}" at ${job.company_name}`;
      email = job.company_email;
    }

    ({ data: failure } = must(await db.from("payment_failures").insert({
      stripe_session_id: session.id, kind,
      job_posting_id: kind === "pack" ? null : meta.job_posting_id,
      purchase_id: kind === "pack" ? meta.purchase_id : null,
      amount_cents: session.amount_total, label, employer_email: email, grace_until: graceUntil, snapshot,
    }).select("*").single(), "save failure"));
  }

  // Already dealt with: never pull a repaid job back down because of a late redelivery.
  if (failure.resolved_at || failure.notified_at) return reply({ received: true, already_processed: true });

  const now = new Date().toISOString();
  const grace = ms(failure.grace_until);
  const sooner = (d: string | null) => (d && ms(d) < grace ? d : failure.grace_until);
  if (kind === "pack") {
    must(await db.from("employer_credit_purchases").update({ payment_failed_at: now }).eq("id", failure.purchase_id), "pause credits");
  }
  for (const s of failure.snapshot as Any[]) {
    const change: Any = {};
    if (kind === "featured") {
      // The job itself was paid for; only the Featured add-on is at risk.
      if (s.featured_until) change.featured_until = sooner(s.featured_until);
      if (s.prior_expires_at) change.expires_at = new Date(Math.min(ms(s.expires_at), Math.max(ms(s.prior_expires_at), grace))).toISOString();
    } else {
      change.expires_at = sooner(s.expires_at);
      change.payment_failed_at = now;
    }
    if (Object.keys(change).length) must(await db.from("job_postings").update(change).eq("id", s.id), "start 2-day limit");
  }

  const payLink = `${RETRY_URL}?id=${failure.id}&token=${failure.token}`;
  const amount = money(failure.amount_cents), deadline = when(failure.grace_until), live = failure.snapshot.length;
  const text: Record<string, string[]> = {
    posting: [
      `Your bank payment of ${amount} for ${failure.label} didn't go through, so we haven't been paid for this job yet.`, ``,
      `Your job is still live. To keep it up, please pay by card before ${deadline}:`, payLink, ``,
      `If we don't receive payment by then, the job will come down. You can still use the link after that, and the job will go back up with the time it missed added on.`,
    ],
    featured: [
      `Your bank payment of ${amount} to feature ${failure.label} didn't go through, so we haven't been paid for the Featured spot yet.`, ``,
      `To keep the Featured spot, please pay by card before ${deadline}:`, payLink, ``,
      `If we don't receive payment by then, the Featured spot will end. Your job posting itself is already paid for and isn't affected.`,
    ],
    pack: [
      `Your bank payment of ${amount} for a ${failure.label} didn't go through, so we haven't been paid for it yet.`, ``,
      live
        ? `Your unused credits are paused. ${live === 1 ? "The job" : `The ${live} jobs`} you posted with this pack ${live === 1 ? "is" : "are"} still live until ${deadline}.`
        : `Your unused credits are paused until it's paid.`,
      ``, `To turn everything back on, please pay by card:`, payLink,
    ],
  };
  const signoff = [``, `Have a question, or can't pay by card? Email ${ADMIN_EMAIL}.`, ``, `Verde Talent`];
  if (failure.employer_email) {
    must(await resend.emails.send({
      from: FROM, to: failure.employer_email, replyTo: ADMIN_EMAIL,
      subject: `Your payment didn't go through: ${failure.label.replace(/"/g, "")}`,
      text: [...text[kind], ...signoff].join("\n"),
    }), "email employer");
  }
  must(await db.from("payment_failures").update({ notified_at: now }).eq("id", failure.id), "mark notified");

  const told = failure.employer_email
    ? `${failure.employer_email} has been emailed a link to pay by card.`
    : `We have no email address for them, so nobody has been told.`;
  const next = kind === "pack"
    ? `Their unused credits are paused. ${plural(live, "live job")} from the pack will come down ${deadline} unless they pay.`
    : kind === "featured"
      ? `The Featured spot will end ${deadline} unless they pay. The job itself stays up.`
      : `The job will come down ${deadline} unless they pay.`;
  const { error } = await resend.emails.send({
    from: FROM, to: ADMIN_EMAIL,
    subject: `Bank payment failed: ${amount}, ${failure.label.replace(/"/g, "")}`,
    text: [`A ${amount} bank payment for ${failure.label} failed.`, ``, told, next, ``, `You don't need to do anything.`].join("\n"),
  });
  if (error) console.error("Failed to tell Adam about a failed payment", failure.id, error);
  return reply({ received: true });
}

// The employer paid again through the retry-payment link (metadata.kind = "retry").
export async function handleRetryPaid(session: Any, db: Any, resend: Any): Promise<Response> {
  const { data: failure } = must(await db.from("payment_failures").select("*").eq("id", session.metadata.payment_failure_id).maybeSingle(), "read failure");
  if (!failure) throw new Error(`retry payment ${session.id} has no matching failure`);
  const amount = money(session.amount_total ?? failure.amount_cents);

  if (failure.resolved_at) {
    if (failure.resolved_session_id !== session.id) {
      must(await resend.emails.send({
        from: FROM, to: ADMIN_EMAIL, subject: `Paid twice, needs a refund: ${failure.label.replace(/"/g, "")}`,
        text: `${failure.employer_email} paid ${amount} twice for ${failure.label}. Please refund one of them in Stripe. Checkout: ${session.id}`,
      }), "email about double payment");
    }
    return reply({ received: true, already_processed: true });
  }

  const now = Date.now(), grace = ms(failure.grace_until);
  // Give back what the job had, plus the time it was down after the 2 days ran out.
  const restored = (d: string) => new Date(ms(d) + (ms(d) > grace ? Math.max(0, now - grace) : 0)).toISOString();
  for (const s of failure.snapshot as Snap[]) {
    const change: Any = { payment_failed_at: null };
    if (s.expires_at) change.expires_at = restored(s.expires_at);
    if (s.featured_until) change.featured_until = restored(s.featured_until);
    must(await db.from("job_postings").update(change).eq("id", s.id), "restore posting");
  }
  if (failure.purchase_id) {
    must(await db.from("employer_credit_purchases").update({ payment_failed_at: null }).eq("id", failure.purchase_id), "restore credits");
  }
  must(await db.from("payment_failures").update({ resolved_at: new Date(now).toISOString(), resolved_session_id: session.id }).eq("id", failure.id), "mark resolved");

  const done: Record<string, string> = {
    posting: `${failure.label} is paid for and live.`,
    featured: `The Featured spot for ${failure.label} is paid for and on.`,
    pack: `Your ${failure.label} is paid for. Your credits and any jobs you posted with them are back on.`,
  };
  const messages = [{
    from: FROM, to: ADMIN_EMAIL, subject: `Paid after a failed bank payment: ${amount}, ${failure.label.replace(/"/g, "")}`,
    text: `${failure.employer_email || "The employer"} paid ${amount} by card for ${failure.label}. Everything is back on, and you don't need to do anything.`,
  } as Any];
  if (failure.employer_email) messages.push({
    from: FROM, to: failure.employer_email, replyTo: ADMIN_EMAIL, subject: "Payment received, thank you",
    text: [`Thank you. We received your ${amount} payment.`, ``, done[failure.kind], ``, `Verde Talent`].join("\n"),
  });
  for (const m of messages) {
    const { error } = await resend.emails.send(m);
    if (error) console.error("Failed to send repaid email", failure.id, error);
  }
  return reply({ received: true });
}
