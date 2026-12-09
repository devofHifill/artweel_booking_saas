import { randomUUID } from 'node:crypto';
import { formatMoney } from '../../lib/money';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { config } from '../../config';
import { logger } from '../../lib/logger';
import { AppError, BookingErrorCode } from '../../lib/app-error';
import { createHold, convertHold, releaseHold } from '../../scheduling/hold.service';
import {
  createSeriesHold,
  convertSeriesHold,
} from '../../scheduling/series.service';
import {
  evaluatePolicy,
  resolvePolicyForService,
  type PolicyTier,
} from '../policies/policy.service';
import { canAcceptBookings } from '../billing/plan';
import { allocateRefund, collectedCents, priceBooking } from './money';
import { getPaymentProvider } from './provider.registry';
import type { ConnectAccountStatus, WebhookEvent } from './provider';

/**
 * The shortest hold behind a Stripe Checkout Session: Stripe's 30-minute floor
 * on `expires_at`, plus two minutes for the hold being created before the
 * session and for the request itself.
 */
export const CHECKOUT_HOLD_MIN_MINUTES = 32;

/**
 * How much longer the seat hold lasts than the Checkout Session it pays for.
 *
 * Stripe takes the money up to the session's last second, and the webhook
 * saying so arrives after that — usually seconds later, sometimes minutes. A
 * hold that ended with the session refused exactly that late webhook, and the
 * customer was charged for seats that had gone back to the pool. An abandoned
 * checkout does not keep its seats for the extra time: `checkout.session.expired`
 * releases them the moment the session ends.
 */
export const CHECKOUT_HOLD_GRACE_MINUTES = 15;

/**
 * How long a webhook may sit "being processed" before a redelivery of it may
 * take it over. Long enough that no live handler is still running; a process
 * that died mid-handler leaves exactly this state behind.
 */
const WEBHOOK_STALE_CLAIM_MS = 5 * 60_000;

// ---------------------------------------------------------------------------
// Connect onboarding
// ---------------------------------------------------------------------------

/**
 * Starts or resumes Stripe onboarding.
 *
 * The account is created by us; everything sensitive — bank details, identity
 * documents, tax information — is collected by Stripe on their own domain. We
 * never see it, store it, or become responsible for it.
 *
 * A stored account this platform key cannot reach — made under another Stripe
 * account, or a sandbox since replaced — is swapped for a new one, but only
 * while the studio cannot take payments. Until then the old account has never
 * moved money, and the owner was otherwise told to "connect Stripe again" on a
 * screen whose only button minted a link for that same dead account. A studio
 * that IS taking payments is refused instead: an account that worked
 * yesterday and is unreachable today points at a wrong key in the deploy, and
 * replacing it would strand the studio's real account.
 */
export async function startConnectOnboarding(
  organizationId: string,
  actorEmail: string,
) {
  const provider = getPaymentProvider();

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
  });

  const createAccount = async () => {
    const created = await provider.createConnectAccount({
      email: actorEmail,
      organizationName: org.name,
      country: config.STRIPE_ACCOUNT_COUNTRY,
    });
    await prisma.organization.update({
      where: { id: organizationId },
      data: {
        stripeAccountId: created.accountId,
        stripeChargesEnabled: false,
        stripePayoutsEnabled: false,
        stripeOnboardedAt: null,
      },
    });
    return created.accountId;
  };

  const linkFor = (accountId: string) =>
    provider.createAccountLink({
      accountId,
      // Stripe expires the link quickly; refresh sends them back to us to mint
      // a new one rather than showing a dead page. Both land on Settings'
      // Payments section — the client has no `/settings/payments` route, and
      // that path fell through to the dashboard with the flag thrown away.
      refreshUrl: `${config.APP_URL}/settings?section=payments&refresh=1`,
      returnUrl: `${config.APP_URL}/settings?section=payments&done=1`,
    });

  let accountId = org.stripeAccountId ?? (await createAccount());
  let link;

  try {
    link = await linkFor(accountId);
  } catch (err) {
    const unreachable =
      err instanceof AppError && err.code === 'STRIPE_ACCOUNT_UNREACHABLE';
    if (!unreachable || accountId !== org.stripeAccountId || org.stripeChargesEnabled) {
      throw err;
    }

    logger.warn(
      { organizationId, previousAccountId: accountId },
      'Replacing an unreachable Connect account that never took payments',
    );
    accountId = await createAccount();
    link = await linkFor(accountId);
  }

  return { accountId, url: link.url, expiresAt: link.expiresAt };
}

/**
 * The organization fields that mirror Stripe's verdict on a connected account.
 *
 * Shared by the studio's own refresh and the platform admin's, so the two
 * cannot disagree about what "connected" means. `stripeOnboardedAt` is set
 * once, the first time Stripe reports the details submitted, and kept after.
 */
export function connectStatusUpdate(
  status: ConnectAccountStatus,
  onboardedAt: Date | null,
) {
  return {
    stripeChargesEnabled: status.chargesEnabled,
    stripePayoutsEnabled: status.payoutsEnabled,
    stripeOnboardedAt:
      status.detailsSubmitted && !onboardedAt ? new Date() : onboardedAt,
  };
}

/**
 * Re-reads the account from Stripe and mirrors the verdict locally.
 *
 * `chargesEnabled` is Stripe's decision, not ours. An account can exist, look
 * finished, and still be unable to take a payment — so availability of
 * checkout is gated on this mirrored flag rather than on "have they clicked
 * through onboarding".
 */
export async function refreshConnectStatus(organizationId: string) {
  const provider = getPaymentProvider();

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
  });
  if (!org.stripeAccountId) {
    return { connected: false, chargesEnabled: false, requirements: [] };
  }

  const status = await provider.getAccountStatus(org.stripeAccountId);

  await prisma.organization.update({
    where: { id: organizationId },
    data: connectStatusUpdate(status, org.stripeOnboardedAt),
  });

  /* A studio changing account comes back here from the NEW account's setup,
     so the pending account is what needs reading — and switching to, if
     Stripe now says it can take payments. */
  const { checkPendingAccount } = await import('./connect-change.service');
  const pending = await checkPendingAccount(organizationId);

  if (pending?.switched) {
    const now = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { stripeChargesEnabled: true, stripePayoutsEnabled: true },
    });
    return {
      connected: true,
      chargesEnabled: now.stripeChargesEnabled,
      payoutsEnabled: now.stripePayoutsEnabled,
      requirements: [],
      accountChange: { switched: true, requirements: [] },
    };
  }

  return {
    connected: true,
    chargesEnabled: status.chargesEnabled,
    payoutsEnabled: status.payoutsEnabled,
    requirements: status.requirements,
    accountChange: pending,
  };
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

export type StartCheckoutInput = {
  organizationId: string;
  serviceTypeId: string;
  /** A single class. Mutually exclusive with courseSeriesId. */
  sessionId?: string;
  /** A whole cohort, bought once. Mutually exclusive with sessionId. */
  courseSeriesId?: string;
  customerEmail: string;
  customerName: string;
  /**
   * Carried through Stripe's metadata to the webhook, which creates the
   * customer. It used to stop at the route, so a paid booking never kept the
   * phone the customer typed (FB-15).
   */
  customerPhone?: string;
  seats: number;
  /** How many of `seats` are children, priced at the service's child rate. */
  children?: number;
  travelFeeCents?: number;
  successUrl: string;
  cancelUrl: string;
};

/**
 * Reserves the seats, then sends the customer to Stripe.
 *
 * ORDER MATTERS. The hold is taken FIRST, before the checkout session exists.
 * Reversing it means the customer can be three fields into their card details
 * when somebody else takes the last seat, and the failure lands after they
 * have paid rather than before they started.
 *
 * The amount is computed here from our own records. Nothing in the request
 * body influences it.
 */
export async function startCheckout(input: StartCheckoutInput) {
  const provider = getPaymentProvider();

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: input.organizationId },
  });

  /* The same rule, and the same words, as a free booking (`createPublicBooking`).
     It used to stop there: a studio whose trial had ended, or that was
     suspended, refused free bookings and went on taking paid ones. */
  if (!canAcceptBookings(org.subscriptionStatus)) {
    throw new AppError(
      'This studio is not taking online bookings at the moment. ' +
        'Please contact them directly.',
      409,
      'STUDIO_INACTIVE',
    );
  }

  if (!org.stripeAccountId || !org.stripeChargesEnabled) {
    throw AppError.conflict(
      'This studio is not set up to take payments yet.',
      'PAYMENTS_NOT_ENABLED',
    );
  }

  if (!input.sessionId === !input.courseSeriesId) {
    throw AppError.badRequest(
      'Checkout needs exactly one of a session or a course.',
    );
  }

  /* A customer the studio has blocked is stopped HERE, before a seat is held
     or a payment page is made — not when the payment comes back, by which time
     they have paid. See `refuseBlocked`. */
  const { refuseBlocked } = await import('../public/public.service');
  refuseBlocked(
    await prisma.customer.findFirst({
      where: {
        organizationId: input.organizationId,
        email: input.customerEmail.trim().toLowerCase(),
      },
      select: { status: true },
    }),
  );

  const service = await prisma.serviceType.findFirst({
    where: { id: input.serviceTypeId, organizationId: input.organizationId },
  });
  if (!service) throw AppError.notFound('Service not found.');

  /**
   * A cohort carries its own price, and it is the cohort's that counts.
   *
   * The service's `priceCents` is the per-class price — a drop-in. Charging
   * that for a six-week course would undercharge by a factor of six. Deposit
   * terms still come from the service, because "50% up front" is a studio
   * policy rather than something set per cohort.
   */
  const series = input.courseSeriesId
    ? await prisma.courseSeries.findFirst({
        where: {
          id: input.courseSeriesId,
          organizationId: input.organizationId,
        },
      })
    : null;

  if (input.courseSeriesId && !series) {
    throw AppError.notFound('Course not found.');
  }

  /*
    The class date must be one of THIS service's dates, and the service on sale.

    The request names both — the service sets the price, the session gets the
    seat — and nothing tied them together, so pairing a $5 option's id with a
    $120 class's session bought the $120 seat for $5. The webhook then even
    recorded the cheap service on the booking. A hidden service is refused as
    the free path refuses it (`createPublicBooking`).
  */
  if (input.sessionId) {
    const session = await prisma.session.findFirst({
      where: { id: input.sessionId, organizationId: input.organizationId },
      select: { serviceTypeId: true },
    });
    if (!service.isActive || !session || session.serviceTypeId !== service.id) {
      throw AppError.notFound('Class not found.');
    }
  }
  if (series && series.serviceTypeId !== service.id) {
    throw AppError.notFound('Course not found.');
  }

  const price = priceBooking({
    unitPriceCents: series ? series.priceCents : service.priceCents,
    seats: input.seats,
    // A course's child rate is the cohort's own, for the whole run (0 on every
    // older cohort, so all seats there are adult). Matches quoteBooking
    // exactly: if the two ever disagree the customer is charged something
    // other than what they read.
    children: input.children,
    childPriceCents: series ? series.childPriceCents : service.childPriceCents,
    travelFeeCents: input.travelFeeCents,
    depositType: service.depositType as 'none' | 'percent' | 'fixed',
    depositValue: service.depositValue,
  });

  if (!price.requiresPayment) {
    throw AppError.badRequest(
      'This booking does not require payment.',
      'NO_PAYMENT_REQUIRED',
    );
  }

  /* The studio's own hold window, off the `org` already loaded above, but
     never shorter than Stripe will accept for a Checkout Session. Stripe
     refuses an `expires_at` under 30 minutes away, and the session must not
     outlive the hold (below), so a 15-minute hold — the default — failed every
     paid booking with a 500. The hold stretches to fit rather than the
     session: a payment landing after its hold lapsed charges the customer
     for seats they no longer have. An abandoned checkout still gives its
     seats back on `checkout.session.expired`. */
  const seatHoldMinutes = Math.max(org.seatHoldMinutes, CHECKOUT_HOLD_MIN_MINUTES);
  const holdTtlMinutes = seatHoldMinutes + CHECKOUT_HOLD_GRACE_MINUTES;

  const hold = series
    ? await createSeriesHold({
        organizationId: input.organizationId,
        courseSeriesId: series.id,
        seats: input.seats,
        ttlMinutes: holdTtlMinutes,
      })
    : await createHold({
        organizationId: input.organizationId,
        sessionId: input.sessionId!,
        seats: input.seats,
        ttlMinutes: holdTtlMinutes,
      });

  // The Stripe session must die well before the hold — by the grace period —
  // or a customer paying in its last seconds is charged for seats whose hold
  // ran out while the webhook was on its way.
  const expiresAt = new Date(
    Math.min(
      hold!.expiresAt.getTime() - CHECKOUT_HOLD_GRACE_MINUTES * 60_000,
      Date.now() + seatHoldMinutes * 60_000,
    ),
  );

  try {
    const checkout = await provider.createCheckoutSession({
      connectedAccountId: org.stripeAccountId,
      amountCents: price.dueNowCents,
      currency: org.currency,
      productName: series ? `${series.name} — ${series.sessionCount} weeks` : service.name,
      productDescription:
        price.kind === 'DEPOSIT'
          ? `Deposit — balance of ${formatMoney(price.balanceCents, org.currency)} due at the studio`
          : undefined,
      customerEmail: input.customerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      metadata: {
        holdId: hold!.id,
        organizationId: input.organizationId,
        serviceTypeId: input.serviceTypeId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(series ? { courseSeriesId: series.id } : {}),
        customerEmail: input.customerEmail,
        customerName: input.customerName,
        ...(input.customerPhone?.trim()
          ? { customerPhone: input.customerPhone.trim() }
          : {}),
        seats: String(input.seats),
        children: String(price.children),
        totalCents: String(price.totalCents),
        travelFeeCents: String(price.travelFeeCents),
      },
      expiresAt,
      idempotencyKey: `checkout_${hold!.id}`,
    });

    const payment = await prisma.payment.create({
      data: {
        organizationId: input.organizationId,
        holdId: hold!.id,
        kind: price.kind,
        amountCents: price.dueNowCents,
        currency: org.currency,
        status: 'PENDING',
        provider: provider.name,
        providerCheckoutSessionId: checkout.id,
        providerAccountId: org.stripeAccountId,
      },
    });

    await prisma.bookingHold.update({
      where: { id: hold!.id },
      data: { checkoutReference: checkout.id },
    });

    return {
      checkoutUrl: checkout.url,
      paymentId: payment.id,
      holdId: hold!.id,
      expiresAt,
      price,
    };
  } catch (err) {
    // Stripe refused. Give the seats straight back rather than leaving them
    // reserved for ten minutes for a checkout that will never happen.
    await releaseHold(input.organizationId, hold!.id).catch(() => {});
    throw err;
  }
}

/**
 * Checkout for a class pack.
 *
 * Its own entry point rather than a third branch inside `startCheckout`,
 * because a pack shares almost nothing with a booking: no seat, no hold, no
 * session, no service, no deposit. Forcing them together would leave
 * `startCheckout` full of null-guards and about nothing in particular.
 *
 * There is no hold because there is nothing to reserve. Two people buying the
 * last pack is not a thing — a pack is not scarce.
 */
export async function startPackCheckout(input: {
  organizationId: string;
  purchaseId: string;
  customerEmail: string;
  customerName: string;
  successUrl: string;
  cancelUrl: string;
}) {
  const provider = getPaymentProvider();

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: input.organizationId },
  });

  if (!org.stripeAccountId || !org.stripeChargesEnabled) {
    throw AppError.conflict(
      'This studio is not set up to take payments yet.',
      'PAYMENTS_NOT_ENABLED',
    );
  }

  const purchase = await prisma.classPackPurchase.findFirst({
    where: { id: input.purchaseId, organizationId: input.organizationId },
    include: { classPack: { select: { name: true } } },
  });
  if (!purchase) throw AppError.notFound('Purchase not found.');

  if (purchase.status !== 'PENDING') {
    throw AppError.conflict(
      'This pack has already been paid for.',
      'PURCHASE_NOT_PENDING',
    );
  }

  // The snapshotted price, not the pack's current one — see startPurchase.
  if (purchase.pricePaidCents <= 0) {
    throw AppError.badRequest(
      'This pack does not require payment.',
      'NO_PAYMENT_REQUIRED',
    );
  }

  const checkout = await provider.createCheckoutSession({
    connectedAccountId: org.stripeAccountId,
    amountCents: purchase.pricePaidCents,
    currency: org.currency,
    productName: `${purchase.classPack.name} — ${purchase.creditCount} classes`,
    customerEmail: input.customerEmail,
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
    metadata: {
      organizationId: input.organizationId,
      packPurchaseId: purchase.id,
      customerEmail: input.customerEmail,
      customerName: input.customerName,
      totalCents: String(purchase.pricePaidCents),
    },
    /**
     * An hour, rather than the ten minutes a seat checkout gets.
     *
     * That window exists to stop an abandoned cart starving a popular class.
     * A pack starves nobody — nothing is held — so the only reason to expire
     * it at all is to stop stale links working forever.
     */
    expiresAt: new Date(Date.now() + 60 * 60_000),
    idempotencyKey: `pack_${purchase.id}`,
  });

  const payment = await prisma.payment.create({
    data: {
      organizationId: input.organizationId,
      packPurchaseId: purchase.id,
      kind: 'FULL',
      amountCents: purchase.pricePaidCents,
      currency: org.currency,
      status: 'PENDING',
      provider: provider.name,
      providerCheckoutSessionId: checkout.id,
      providerAccountId: org.stripeAccountId,
    },
  });

  return {
    checkoutUrl: checkout.url,
    paymentId: payment.id,
    purchaseId: purchase.id,
    amountCents: purchase.pricePaidCents,
  };
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/**
 * Processes a verified webhook exactly once.
 *
 * Stripe retries until it receives a 2xx and does not promise single delivery,
 * so the same `checkout.session.completed` can arrive several times. The
 * unique constraint on (provider, event_id) is what makes that safe: a
 * duplicate loses the insert race and returns without doing the work again.
 *
 * This is also the AUTHORITATIVE path. The browser redirect after payment is
 * a convenience that may never happen — the customer can close the tab — so
 * nothing depends on it.
 *
 * "Exactly once" means once SUCCESSFULLY. A delivery whose processing failed
 * answers 500 so that Stripe sends it again, and that redelivery must then
 * run — see `claimWebhookEvent`. Every handler below is safe to run again
 * after a failure part-way.
 */
export async function handleWebhook(event: WebhookEvent) {
  const claim = await claimWebhookEvent(event);

  if (claim === 'processed') {
    logger.info({ eventId: event.id }, 'Duplicate webhook ignored');
    return { handled: false, reason: 'duplicate' as const };
  }

  if (claim === 'in_progress') {
    /* Another delivery of this event is being handled right now. Answering
       200 would be a promise about an outcome nobody knows yet — if that run
       then fails, Stripe has already been told not to send it again. A non-2xx
       makes Stripe come back later, when the answer is known. */
    throw new AppError(
      'This event is still being processed.',
      409,
      'WEBHOOK_IN_PROGRESS',
    );
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
        await onCheckoutCompleted(event);
        break;
      case 'checkout.session.expired':
        await onCheckoutExpired(event);
        break;
      case 'account.updated':
        await onAccountUpdated(event);
        break;

      /**
       * Our own subscription events, not Connect ones.
       *
       * They arrive on the same endpoint because they come from the same
       * Stripe account — the platform's. `event.account` is null for these
       * and set for Connect events, which is what tells them apart.
       */
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await onSubscriptionEvent(event);
        break;
      case 'invoice.payment_failed':
        await onInvoicePaymentFailed(event);
        break;
      case 'invoice.payment_succeeded':
        await onInvoicePaymentSucceeded(event);
        break;
      default:
        logger.debug({ type: event.type }, 'Unhandled webhook type');
    }

    await prisma.webhookEvent.update({
      where: { provider_eventId: { provider: 'stripe', eventId: event.id } },
      data: { processedAt: new Date(), error: null },
    });

    return { handled: true };
  } catch (err) {
    // Record the failure and rethrow. A non-2xx makes Stripe retry, which is
    // what we want for a transient fault — and the recorded error is what lets
    // that retry take the event up again (`claimWebhookEvent`), while the
    // platform's webhook log shows it as failed until one succeeds.
    await prisma.webhookEvent.update({
      where: { provider_eventId: { provider: 'stripe', eventId: event.id } },
      data: { error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
}

/**
 * Decides whether this delivery of an event is the one that runs it.
 *
 * The first delivery records the event and runs it. A later delivery of the
 * same event finds the row, and then:
 *
 *  - `processed` — it already ran to the end. A plain duplicate; answer 200.
 *  - `claimed`   — it never finished: the last attempt failed (its error is
 *                  recorded), or died part-way and has sat unfinished past
 *                  `WEBHOOK_STALE_CLAIM_MS`. This is Stripe's retry, and the
 *                  reason retries exist, so it runs.
 *  - `in_progress` — another delivery is running it right now.
 *
 * It used to treat every later delivery as a duplicate. So a payment whose
 * first processing hit a transient fault answered 500, Stripe retried as
 * designed, and every retry was waved through as "already handled": the
 * customer was charged and never booked.
 *
 * Taking the event up is one conditional update, so two overlapping retries
 * cannot both run it: the winner clears the error and restamps the row, and
 * the loser's `WHERE` no longer matches.
 */
async function claimWebhookEvent(
  event: WebhookEvent,
): Promise<'claimed' | 'processed' | 'in_progress'> {
  try {
    await prisma.webhookEvent.create({
      data: {
        provider: 'stripe',
        eventId: event.id,
        eventType: event.type,
        payload: event.data as Prisma.InputJsonValue,
        organizationId: await studioForEvent(event),
      },
    });
    return 'claimed';
  } catch (err) {
    if (
      !(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )
    ) {
      throw err;
    }
  }

  const retaken = await prisma.webhookEvent.updateMany({
    where: {
      provider: 'stripe',
      eventId: event.id,
      processedAt: null,
      OR: [
        { error: { not: null } },
        { createdAt: { lt: new Date(Date.now() - WEBHOOK_STALE_CLAIM_MS) } },
      ],
    },
    // `createdAt` becomes the start of THIS attempt, which is also what keeps
    // a second retry from taking it up again while this one runs.
    data: { error: null, createdAt: new Date() },
  });

  if (retaken.count === 1) {
    logger.warn({ eventId: event.id, type: event.type }, 'Retrying a webhook that did not finish');
    return 'claimed';
  }

  const row = await prisma.webhookEvent.findUnique({
    where: { provider_eventId: { provider: 'stripe', eventId: event.id } },
    select: { processedAt: true },
  });
  return row?.processedAt ? 'processed' : 'in_progress';
}

/**
 * Which studio a webhook is about, for the platform's webhook log.
 *
 * Read off the event the way each handler finds its studio: the connected
 * account for Connect events (current, pending or previous — a studio mid-
 * switch gets events for both), the checkout's own metadata, or the billing
 * customer for our subscription and invoice events. Looked up rather than
 * trusted, because the row's foreign key refuses an id that is not a studio.
 * Best effort: a log entry without a studio beats a webhook that fails.
 */
async function studioForEvent(event: WebhookEvent): Promise<string | null> {
  const data = event.data as {
    id?: string;
    customer?: unknown;
    metadata?: Record<string, string> | null;
  };
  const accountId =
    event.accountId ?? (event.type === 'account.updated' ? (data.id ?? null) : null);
  const metaOrg = data.metadata?.organizationId;
  const customerId = typeof data.customer === 'string' ? data.customer : null;

  const or: Prisma.OrganizationWhereInput[] = [];
  if (accountId) {
    or.push(
      { stripeAccountId: accountId },
      { pendingStripeAccountId: accountId },
      { previousStripeAccountId: accountId },
    );
  }
  if (metaOrg && /^[0-9a-f-]{36}$/i.test(metaOrg)) or.push({ id: metaOrg });
  if (customerId) or.push({ billingCustomerId: customerId });
  if (or.length === 0) return null;

  try {
    const org = await prisma.organization.findFirst({ where: { OR: or }, select: { id: true } });
    return org?.id ?? null;
  } catch (err) {
    logger.warn({ err, eventId: event.id }, 'Could not tell which studio a webhook is about');
    return null;
  }
}

async function onCheckoutCompleted(event: WebhookEvent) {
  const data = event.data as {
    id: string;
    payment_intent?: string;
    payment_status?: string;
    amount_total?: number;
    metadata?: Record<string, string>;
  };

  const metadata = data.metadata ?? {};
  const holdId = metadata.holdId;
  const organizationId = metadata.organizationId;

  if (data.payment_status !== 'paid') {
    logger.warn({ sessionId: data.id }, 'Checkout completed but not paid');
    return;
  }

  /**
   * A class pack is handled before the hold check, because it has no hold —
   * nothing was reserved, so there is nothing to convert. It mints credits
   * instead.
   */
  if (metadata.packPurchaseId && organizationId) {
    const { completePackCheckout } = await import('../packs/pack.service');

    await completePackCheckout({
      organizationId,
      purchaseId: metadata.packPurchaseId,
      checkoutSessionId: data.id,
      paymentIntentId: data.payment_intent ?? null,
    });
    return;
  }

  if (!holdId || !organizationId) {
    logger.warn({ sessionId: data.id }, 'Checkout completed without metadata');
    return;
  }

  /*
    Already turned into a booking by an earlier delivery of this event. The
    payment row is pointed at the booking in the same transaction that makes
    it (below), so this is set if and only if the conversion happened — and a
    redelivery must not queue the confirmation emails a second time.
  */
  if (await checkoutAlreadyBooked(data.id)) {
    logger.info({ checkoutSessionId: data.id }, 'Checkout webhook replayed; booking already made');
    return;
  }

  const customer = await upsertCustomer(organizationId, {
    email: metadata.customerEmail ?? '',
    name: metadata.customerName ?? 'Customer',
    phone: metadata.customerPhone || null,
  });

  const totalCents = Number(metadata.totalCents ?? data.amount_total ?? 0);
  const travelFeeCents = Number(metadata.travelFeeCents ?? 0);

  // A course was bought as one thing and becomes an enrolment, not a booking.
  if (metadata.courseSeriesId) {
    await completeCourseCheckout({
      organizationId,
      holdId,
      customerId: customer.id,
      totalCents,
      // What the charged amount was worked out from, as for a single class below.
      children: Math.max(0, Number(metadata.children ?? 0) || 0),
      checkoutSessionId: data.id,
      paymentIntentId: data.payment_intent ?? null,
    });
    return;
  }

  /*
    Paying confirms the place, always. `convertHold` creates the booking
    CONFIRMED and nothing here changes that.

    There was a studio setting, "Confirm bookings automatically when payment
    succeeds", read right here — and switching it off did nothing, because the
    booking was already CONFIRMED and only ever set CONFIRMED again. Making it
    work needs an approval flow that does not exist (a way to confirm or
    decline a pending booking, and an email that does not say "You are booked
    in"), so the setting was taken away instead (launch review RV-08).
  */

  // The hold already owns the seats, so this transfers them rather than
  // taking more. Double-incrementing here would silently shrink the class.
  //
  // Everything the payment changes happens inside the conversion's own
  // transaction (`finalize`): either the booking exists with its totals and
  // its payment, or nothing was written and the hold is still live for
  // Stripe's retry.
  let booking;
  try {
    booking = await convertHold(organizationId, holdId, {
      customerId: customer.id,
      serviceTypeId: metadata.serviceTypeId,
      source: 'web',
      // Paid already: a hold the sweep has not released still owns its seats.
      acceptExpired: true,
      finalize: async (tx, created) => {
        /*
          `children` comes off the metadata rather than being recomputed,
          because the metadata is what the charged amount was derived from.
          Recomputing it from the service's current rates would disagree with
          the receipt the moment a studio edits its prices between checkout
          and webhook — a window of seconds, but one that lands on a customer
          who has already paid.

          Clamped to the seats the hold actually converted: the CHECK
          constraint refuses children > seats, and a rejected write here would
          strand a paid booking.
        */
        const children = Math.min(
          created.seats,
          Math.max(0, Number(metadata.children ?? 0) || 0),
        );

        const updated = await tx.booking.update({
          where: { id: created.id },
          data: { totalCents, travelFeeCents, children },
        });

        await tx.payment.updateMany({
          where: { providerCheckoutSessionId: data.id },
          data: {
            bookingId: created.id,
            status: 'SUCCEEDED',
            providerPaymentIntentId: data.payment_intent ?? null,
            succeededAt: new Date(),
          },
        });

        return updated;
      },
    });
  } catch (err) {
    if (!(err instanceof AppError && err.code === BookingErrorCode.HOLD_EXPIRED)) {
      throw err;
    }
    // A second delivery that raced the check at the top: the first one has
    // made the booking since. Nothing left to do.
    if (await checkoutAlreadyBooked(data.id)) return;

    await refundLapsedCheckout({
      organizationId,
      checkoutSessionId: data.id,
      paymentIntentId: data.payment_intent ?? null,
    });
    return;
  }

  // Queued, not sent. The webhook must return 200 quickly or Stripe retries
  // it, and an email provider is not something to make Stripe wait on.
  const { scheduleBookingNotifications } = await import(
    '../notifications/notification.service'
  );
  await scheduleBookingNotifications(booking.id).catch((err) => {
    logger.error({ err, bookingId: booking.id }, 'Failed to queue notifications');
  });

  logger.info({ bookingId: booking.id }, 'Booking confirmed by payment');
}

/**
 * Finishes a paid course purchase.
 *
 * Split out because a course diverges from a class in three places at once:
 * the hold covers every week, the result is an Enrollment rather than a
 * Booking, and the confirmation email must be sent once rather than once per
 * week. Inlining that into `onCheckoutCompleted` would have buried the
 * ordinary path in branches.
 */
async function completeCourseCheckout(input: {
  organizationId: string;
  holdId: string;
  customerId: string;
  totalCents: number;
  children: number;
  checkoutSessionId: string;
  paymentIntentId: string | null;
}) {
  let result;
  try {
    result = await convertSeriesHold({
      organizationId: input.organizationId,
      holdId: input.holdId,
      customerId: input.customerId,
      totalCents: input.totalCents,
      children: input.children,
      source: 'web',
    });
  } catch (err) {
    if (!(err instanceof AppError && err.code === BookingErrorCode.HOLD_EXPIRED)) {
      throw err;
    }
    // The hold was swept before the money arrived and no enrolment exists:
    // the seats have gone back. Give the money back rather than keep it.
    await refundLapsedCheckout({
      organizationId: input.organizationId,
      checkoutSessionId: input.checkoutSessionId,
      paymentIntentId: input.paymentIntentId,
    });
    return;
  }

  await prisma.payment.updateMany({
    where: { providerCheckoutSessionId: input.checkoutSessionId },
    data: {
      enrollmentId: result.enrollment.id,
      status: 'SUCCEEDED',
      providerPaymentIntentId: input.paymentIntentId,
      succeededAt: new Date(),
    },
  });

  // A redelivered webhook already has its enrolment and its emails. Queueing
  // again would send the student a second set of six reminders.
  if (result.replayed) {
    logger.info(
      { enrollmentId: result.enrollment.id },
      'Course checkout webhook replayed; enrolment already exists',
    );
    return;
  }

  const { scheduleEnrollmentNotifications } = await import(
    '../notifications/notification.service'
  );
  await scheduleEnrollmentNotifications(result.enrollment.id).catch((err) => {
    logger.error(
      { err, enrollmentId: result.enrollment.id },
      'Failed to queue enrolment notifications',
    );
  });

  logger.info(
    { enrollmentId: result.enrollment.id, weeks: result.sessionCount },
    'Course enrolment confirmed by payment',
  );
}

/** Whether an earlier delivery of this checkout's webhook already made its booking. */
async function checkoutAlreadyBooked(checkoutSessionId: string) {
  const payment = await prisma.payment.findFirst({
    where: { providerCheckoutSessionId: checkoutSessionId, bookingId: { not: null } },
    select: { id: true },
  });
  return payment !== null;
}

const LAPSED_REFUND_REASON = 'Seats released before the payment arrived';

/**
 * Gives the money back for a checkout whose seats were gone before it was paid.
 *
 * Reached only once the hold has been RELEASED — the webhook came after the
 * sweep, beyond the grace `CHECKOUT_HOLD_GRACE_MINUTES` gives it (a Stripe
 * outage, or a retry hours later). The seats may have been sold to somebody
 * else since, so there is nothing to book, and keeping the money for nothing
 * is the one outcome that must not happen. Before this it did: the webhook
 * failed, the payment stayed PENDING, and the money sat with the studio.
 *
 * In full, whatever the studio's cancellation policy says — the customer did
 * not cancel anything. Safe to repeat: a payment already refunded is left
 * alone, and the Stripe idempotency key replays the same refund.
 */
async function refundLapsedCheckout(input: {
  organizationId: string;
  checkoutSessionId: string;
  paymentIntentId: string | null;
}) {
  const payment = await prisma.payment.findFirst({
    where: {
      organizationId: input.organizationId,
      providerCheckoutSessionId: input.checkoutSessionId,
    },
  });
  const paymentIntentId = input.paymentIntentId ?? payment?.providerPaymentIntentId ?? null;

  if (!payment || !paymentIntentId || !payment.providerAccountId) {
    // Thrown, so the webhook fails and shows as failed in the platform's log,
    // where somebody can refund it by hand.
    throw new Error(
      `Paid checkout ${input.checkoutSessionId} lost its seats and cannot be refunded automatically.`,
    );
  }
  if (payment.status === 'REFUNDED') return;

  const refund = await getPaymentProvider().createRefund({
    connectedAccountId: payment.providerAccountId,
    paymentIntentId,
    amountCents: payment.amountCents,
    reason: LAPSED_REFUND_REASON,
    idempotencyKey: `lapsed_${input.checkoutSessionId}`,
  });

  await prisma.$transaction([
    prisma.refund.create({
      data: {
        paymentId: payment.id,
        amountCents: payment.amountCents,
        reason: LAPSED_REFUND_REASON,
        providerRefundId: refund.id,
        status: refund.status,
      },
    }),
    prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'REFUNDED',
        refundedCents: payment.amountCents,
        providerPaymentIntentId: paymentIntentId,
        succeededAt: payment.succeededAt ?? new Date(),
      },
    }),
  ]);

  logger.error(
    {
      organizationId: input.organizationId,
      checkoutSessionId: input.checkoutSessionId,
      amountCents: payment.amountCents,
    },
    'Payment arrived after its seats were released; refunded in full',
  );
}

/**
 * The customer walked away. Give the seats back immediately rather than
 * waiting for the sweep — a popular class should not sit half-reserved
 * because somebody opened checkout and changed their mind.
 */
async function onCheckoutExpired(event: WebhookEvent) {
  const data = event.data as { id: string; metadata?: Record<string, string> };
  const holdId = data.metadata?.holdId;
  const organizationId = data.metadata?.organizationId;

  if (holdId && organizationId) {
    await releaseHold(organizationId, holdId).catch(() => {});
  }

  await prisma.payment.updateMany({
    where: { providerCheckoutSessionId: data.id, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
}

async function onAccountUpdated(event: WebhookEvent) {
  const data = event.data as {
    id: string;
    charges_enabled?: boolean;
    payouts_enabled?: boolean;
    details_submitted?: boolean;
  };

  await prisma.organization.updateMany({
    where: { stripeAccountId: data.id },
    data: {
      stripeChargesEnabled: data.charges_enabled ?? false,
      stripePayoutsEnabled: data.payouts_enabled ?? false,
      ...(data.details_submitted ? { stripeOnboardedAt: new Date() } : {}),
    },
  });

  // The new account of a studio changing accounts: switch once it is ready.
  const changing = await prisma.organization.findUnique({
    where: { pendingStripeAccountId: data.id },
    select: { id: true },
  });
  if (changing) {
    const { promotePendingAccount } = await import('./connect-change.service');
    await promotePendingAccount(changing.id, data.id, {
      chargesEnabled: data.charges_enabled ?? false,
      payoutsEnabled: data.payouts_enabled ?? false,
      detailsSubmitted: data.details_submitted ?? false,
    });
  }
}

async function onSubscriptionEvent(event: WebhookEvent) {
  const data = event.data as {
    id: string;
    status: string;
    customer: string;
    current_period_end?: number;
    items?: { data?: { current_period_end?: number }[] };
    metadata?: Record<string, string>;
  };

  const { onSubscriptionChanged } = await import('../billing/billing.service');

  await onSubscriptionChanged({
    id: data.id,
    // A deletion arrives with whatever status it had; treat it as cancelled.
    status: event.type === 'customer.subscription.deleted' ? 'canceled' : data.status,
    customerId: data.customer,
    // Top level up to API version 2025-01-27.acacia; from 2025-03-31.basil
    // Stripe moved it onto each item. Our destinations run a Dahlia version,
    // so in practice it arrives on the item; both are read so either works.
    currentPeriodEnd:
      data.current_period_end ?? data.items?.data?.[0]?.current_period_end ?? null,
    planId: data.metadata?.planId,
  });
}

async function onInvoicePaymentFailed(event: WebhookEvent) {
  const data = event.data as { customer: string };
  const { onPaymentFailed } = await import('../billing/billing.service');
  await onPaymentFailed(data.customer);
}

async function onInvoicePaymentSucceeded(event: WebhookEvent) {
  const data = event.data as { customer: string };
  const { onPaymentSucceeded } = await import('../billing/billing.service');
  await onPaymentSucceeded(data.customer);
}

async function upsertCustomer(
  organizationId: string,
  input: { email: string; name: string; phone?: string | null },
) {
  const email = input.email.trim().toLowerCase();

  const existing = await prisma.customer.findFirst({
    where: { organizationId, email },
  });
  /* Deliberately NOT refused when blocked. This runs from the payment webhook,
     after the customer has paid: refusing here would keep their money and make
     no booking. Blocked customers are stopped before checkout starts, in
     `startCheckout` above. */
  if (existing) {
    /* A phone given at checkout replaces the one on file, as a free booking
       does (`upsertCustomer` in public.service). No phone keeps the old one. */
    if (input.phone && input.phone !== existing.phone) {
      return prisma.customer.update({
        where: { id: existing.id },
        data: { phone: input.phone },
      });
    }
    return existing;
  }

  return prisma.customer.create({
    data: { organizationId, email, name: input.name, phone: input.phone ?? null },
  });
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

/**
 * Refunds a cancelled booking according to the studio's policy.
 *
 * The amount comes from the same `evaluatePolicy` the customer saw quoted on
 * the manage page, so the number they were promised and the number they
 * receive cannot disagree.
 *
 * Refunds are apportioned across the payments that actually happened — a
 * deposit and a balance are two separate charges, possibly on two cards, and
 * "refund 50%" has to be split between them.
 */
export async function refundForCancellation(
  organizationId: string,
  bookingId: string,
  opts: {
    reason?: string;
    hoursOfNotice?: number;
    /**
     * Everything back, whatever the policy says. For when the STUDIO calls it
     * off — a cancelled class. The policy's late fee is what a customer pays
     * for pulling out late; charging it to somebody whose class was cancelled
     * under them would be the studio keeping money for a class it did not run.
     */
    inFull?: boolean;
  } = {},
) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, organizationId },
    include: { payments: true },
  });
  if (!booking) throw AppError.notFound('Booking not found.');

  const succeeded = booking.payments.filter(
    (p) => p.status === 'SUCCEEDED' || p.status === 'PARTIALLY_REFUNDED',
  );

  const collected = collectedCents(succeeded);
  if (collected <= 0) {
    return { refundedCents: 0, refunds: [] };
  }

  const policy = await resolvePolicyForService(
    organizationId,
    booking.serviceTypeId,
  );

  const hoursOfNotice =
    opts.hoursOfNotice ??
    Math.max(0, (booking.startsAt.getTime() - Date.now()) / 3_600_000);

  const outcome =
    policy && !opts.inFull
      ? evaluatePolicy(
          policy.tiers as unknown as PolicyTier[],
          collected,
          hoursOfNotice,
        )
      : { refundCents: collected, tier: null };

  if (outcome.refundCents <= 0) {
    return { refundedCents: 0, refunds: [] };
  }

  const issued = await issueRefunds({
    succeeded,
    refundCents: outcome.refundCents,
    scopeKey: booking.id,
    reason: opts.reason,
  });

  logger.info(
    { bookingId, refundedCents: outcome.refundCents },
    'Cancellation refund issued',
  );

  return {
    refundedCents: outcome.refundCents,
    refunds: issued,
  };
}

type RefundablePayment = {
  id: string;
  amountCents: number;
  refundedCents: number;
  succeededAt: Date | null;
  providerPaymentIntentId: string | null;
  providerAccountId: string | null;
};

/**
 * Splits a refund across the charges that actually happened, and issues it.
 *
 * Shared by bookings and course enrolments because the mechanics are identical
 * once the amount is decided — a deposit and a balance are two charges, and
 * "refund 50%" has to be apportioned between them whichever kind of thing is
 * being cancelled. Only the questions BEFORE this point differ: which payments
 * belong to the thing, and how much notice was given.
 *
 * `scopeKey` seeds the idempotency key, so it must identify the thing being
 * cancelled — a booking id or an enrolment id. A retried cancellation then
 * cannot refund the same money twice.
 */
async function issueRefunds(params: {
  succeeded: RefundablePayment[];
  refundCents: number;
  scopeKey: string;
  reason?: string;
}) {
  const provider = getPaymentProvider();

  const allocations = allocateRefund(
    params.succeeded.map((p) => ({
      id: p.id,
      amountCents: p.amountCents,
      refundedCents: p.refundedCents,
      succeededAt: p.succeededAt,
    })),
    params.refundCents,
  );

  const issued: { paymentId: string; amountCents: number; refundId: string }[] = [];

  for (const allocation of allocations) {
    const payment = params.succeeded.find((p) => p.id === allocation.paymentId)!;
    if (!payment.providerPaymentIntentId || !payment.providerAccountId) continue;

    const refund = await provider.createRefund({
      connectedAccountId: payment.providerAccountId,
      paymentIntentId: payment.providerPaymentIntentId,
      amountCents: allocation.amountCents,
      reason: params.reason ?? 'requested_by_customer',
      // What was already refunded is part of the key: a retry of THIS refund
      // repeats it, while a later one on the same payment (the rest, after a
      // partial policy refund) is a new request rather than a replay of the
      // first, which Stripe would refuse for its different amount.
      idempotencyKey: `refund_${params.scopeKey}_${payment.id}_${payment.refundedCents}`,
    });

    const refundedTotal = payment.refundedCents + allocation.amountCents;

    await prisma.$transaction([
      prisma.refund.create({
        data: {
          paymentId: payment.id,
          amountCents: allocation.amountCents,
          reason: params.reason,
          providerRefundId: refund.id,
          status: refund.status,
        },
      }),
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          refundedCents: refundedTotal,
          status:
            refundedTotal >= payment.amountCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        },
      }),
    ]);

    issued.push({
      paymentId: payment.id,
      amountCents: allocation.amountCents,
      refundId: refund.id,
    });
  }

  return issued;
}

/**
 * Refunds a cancelled COURSE enrolment.
 *
 * A course is paid for once, as a course, so the money hangs off the enrolment
 * rather than off one arbitrarily chosen session booking — which is why the
 * booking-shaped refund above could never find it. Cancelling an enrolment
 * previously released six seats and kept the money silently.
 *
 * Notice is measured against the FIRST session, because that is when the thing
 * being cancelled starts. A student pulling out in week four therefore gets
 * whatever the studio's policy grants for zero notice, which is usually
 * nothing. Pro-rating the unused weeks would be kinder and is what some
 * studios do, but it is a policy the cancellation tiers cannot express, so
 * inventing it here would put a rule in code that a studio cannot see or
 * change. Left as a product decision.
 */
export async function refundForEnrollmentCancellation(
  organizationId: string,
  enrollmentId: string,
  opts: { reason?: string; hoursOfNotice?: number } = {},
) {
  const enrollment = await prisma.enrollment.findFirst({
    where: { id: enrollmentId, organizationId },
    include: {
      payments: true,
      courseSeries: { select: { serviceTypeId: true } },
    },
  });
  if (!enrollment) throw AppError.notFound('Enrolment not found.');

  const succeeded = enrollment.payments.filter(
    (p) => p.status === 'SUCCEEDED' || p.status === 'PARTIALLY_REFUNDED',
  );

  const collected = collectedCents(succeeded);
  if (collected <= 0) {
    return { refundedCents: 0, refunds: [] };
  }

  const policy = await resolvePolicyForService(
    organizationId,
    enrollment.courseSeries.serviceTypeId,
  );

  let hoursOfNotice = opts.hoursOfNotice;
  if (hoursOfNotice === undefined) {
    const first = await prisma.booking.findFirst({
      where: { enrollmentId: enrollment.id },
      orderBy: { startsAt: 'asc' },
      select: { startsAt: true },
    });
    hoursOfNotice = first
      ? Math.max(0, (first.startsAt.getTime() - Date.now()) / 3_600_000)
      : 0;
  }

  const outcome = policy
    ? evaluatePolicy(
        policy.tiers as unknown as PolicyTier[],
        collected,
        hoursOfNotice,
      )
    : { refundCents: collected, tier: null };

  if (outcome.refundCents <= 0) {
    return { refundedCents: 0, refunds: [] };
  }

  const issued = await issueRefunds({
    succeeded,
    refundCents: outcome.refundCents,
    scopeKey: enrollment.id,
    reason: opts.reason,
  });

  logger.info(
    { enrollmentId, refundedCents: outcome.refundCents },
    'Course cancellation refund issued',
  );

  return {
    refundedCents: outcome.refundCents,
    refunds: issued,
  };
}

/** What has been paid and what is still owed, for the dashboard and receipts. */
export async function getBookingPaymentSummary(
  organizationId: string,
  bookingId: string,
) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, organizationId },
    include: { payments: { include: { refunds: true } } },
  });
  if (!booking) throw AppError.notFound('Booking not found.');

  const paidCents = collectedCents(booking.payments);

  return {
    totalCents: booking.totalCents,
    paidCents,
    outstandingCents: Math.max(0, booking.totalCents - paidCents),
    payments: booking.payments.map((p) => ({
      id: p.id,
      kind: p.kind,
      amountCents: p.amountCents,
      refundedCents: p.refundedCents,
      status: p.status,
      succeededAt: p.succeededAt,
    })),
  };
}

export { randomUUID };
