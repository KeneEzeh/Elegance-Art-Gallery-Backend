import assert from "node:assert/strict";
import { test } from "node:test";
import { PaymentStatus } from "../model/cartModel";
import { Role } from "../model/userModel";
import {
	PAYMENT_INTENT_ERRORS,
	PAYMENT_INTENT_TTL_MS,
	StoredPaymentIntent,
	buildPaymentIntentRecord,
	createBuyerPaymentIntent,
	evaluateArtworkForPaymentIntent,
	isReusablePendingIntent,
	isValidArtworkPriceNgn,
} from "./paymentIntent";

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const saleArtwork = {
	id: "art-1",
	artClass: "Sale",
	soldOut: false,
	remaining: 3,
	price: 2500,
};

const buyer = { email: "collector@example.com" };

const newIds = () => ({
	id: "11111111-1111-4111-8111-111111111111",
	reference: "22222222-2222-4222-8222-222222222222",
});

const createIntentFn = async (deps: {
	buyerRole?: string;
	artworkId?: string;
	artwork?: typeof saleArtwork | null;
	buyer?: { email?: string | null } | null;
	pending?: StoredPaymentIntent | null;
	now?: Date;
	createIntent?: (record: ReturnType<typeof buildPaymentIntentRecord>) => Promise<unknown>;
}) => {
	const created: ReturnType<typeof buildPaymentIntentRecord>[] = [];
	const result = await createBuyerPaymentIntent({
		buyerId: "buyer-1",
		buyerRole: deps.buyerRole ?? Role.User,
		artworkId: deps.artworkId ?? "art-1",
		now: deps.now,
		loadArtwork: async () => (deps.artwork === undefined ? saleArtwork : deps.artwork),
		loadBuyer: async () => (deps.buyer === undefined ? buyer : deps.buyer),
		findPendingIntent: async () => deps.pending ?? null,
		createIntent: async (record) => {
			created.push(record);
			if (deps.createIntent) {
				await deps.createIntent(record);
			}
			return record;
		},
		newIds,
	});
	return { result, created };
};

test("valid intent creation stores one artwork, buyer, UUID reference, and Pending status", async () => {
	const { result, created } = await createIntentFn({});

	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(result.status, 200);
	assert.equal(result.reused, false);
	assert.deepEqual(result.body, {
		reference: "22222222-2222-4222-8222-222222222222",
		amount: 250000,
		email: "collector@example.com",
		currency: "NGN",
	});
	assert.equal(created.length, 1);
	assert.deepEqual(created[0].artworks, ["art-1"]);
	assert.equal(created[0].userID, "buyer-1");
	assert.equal(created[0].status, PaymentStatus.PENDING);
	assert.match(created[0].reference, UUID_PATTERN);
	assert.match(created[0].id, UUID_PATTERN);
	assert.equal(result.stored?.artworks.length, 1);
});

test("missing artwork is rejected and creates no intent", async () => {
	const { result, created } = await createIntentFn({ artworkId: "   " });
	assert.equal(result.ok, false);
	if (result.ok) {
		return;
	}
	assert.equal(result.status, 400);
	assert.equal(result.error, PAYMENT_INTENT_ERRORS.missingArtwork);
	assert.equal(created.length, 0);
});

test("unknown artwork is rejected and creates no intent", async () => {
	const { result, created } = await createIntentFn({ artwork: null });
	assert.equal(result.ok, false);
	if (result.ok) {
		return;
	}
	assert.equal(result.status, 400);
	assert.equal(result.error, PAYMENT_INTENT_ERRORS.artworkNotFound);
	assert.equal(created.length, 0);
});

test("auction artwork is rejected and creates no intent", async () => {
	const { result, created } = await createIntentFn({
		artwork: { ...saleArtwork, artClass: "Auction" },
	});
	assert.equal(result.ok, false);
	if (result.ok) {
		return;
	}
	assert.equal(result.status, 400);
	assert.equal(result.error, PAYMENT_INTENT_ERRORS.auctionArtwork);
	assert.equal(created.length, 0);
});

test("soldOut true with remaining greater than zero is rejected", async () => {
	const eligibility = evaluateArtworkForPaymentIntent({
		...saleArtwork,
		soldOut: true,
		remaining: 3,
	});
	assert.equal(eligibility.ok, false);
	if (!eligibility.ok) {
		assert.equal(eligibility.error, PAYMENT_INTENT_ERRORS.soldOut);
	}

	const { result, created } = await createIntentFn({
		artwork: { ...saleArtwork, soldOut: true, remaining: 3 },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 400);
		assert.equal(result.error, PAYMENT_INTENT_ERRORS.soldOut);
	}
	assert.equal(created.length, 0);
});

test("soldOut false with remaining greater than zero is eligible", async () => {
	const eligibility = evaluateArtworkForPaymentIntent({
		...saleArtwork,
		soldOut: false,
		remaining: 3,
	});
	assert.equal(eligibility.ok, true);
	if (eligibility.ok) {
		assert.equal(eligibility.amountKobo, 250000);
	}

	const { result, created } = await createIntentFn({
		artwork: { ...saleArtwork, soldOut: false, remaining: 3 },
	});
	assert.equal(result.ok, true);
	assert.equal(created.length, 1);
});

test("remaining zero is rejected even when soldOut is false", async () => {
	const eligibility = evaluateArtworkForPaymentIntent({
		...saleArtwork,
		soldOut: false,
		remaining: 0,
	});
	assert.equal(eligibility.ok, false);
	if (!eligibility.ok) {
		assert.equal(eligibility.error, PAYMENT_INTENT_ERRORS.soldOut);
	}

	const { result, created } = await createIntentFn({
		artwork: { ...saleArtwork, remaining: 0, soldOut: false },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 400);
		assert.equal(result.error, PAYMENT_INTENT_ERRORS.soldOut);
	}
	assert.equal(created.length, 0);
});

test("invalid artwork prices are rejected and create no intent", async () => {
	for (const price of [0, -10, 12.5, Number.NaN, Number.POSITIVE_INFINITY, null]) {
		const eligibility = evaluateArtworkForPaymentIntent({
			...saleArtwork,
			price,
		});
		assert.equal(eligibility.ok, false);

		const { result, created } = await createIntentFn({
			artwork: { ...saleArtwork, price: price as number },
		});
		assert.equal(result.ok, false);
		if (!result.ok) {
			assert.equal(result.status, 400);
			assert.equal(result.error, PAYMENT_INTENT_ERRORS.invalidPrice);
		}
		assert.equal(created.length, 0);
	}
	assert.equal(isValidArtworkPriceNgn(2500), true);
	assert.equal(isValidArtworkPriceNgn(0), false);
});

test("non-buyer roles are rejected and create no intent", async () => {
	const artist = await createIntentFn({ buyerRole: Role.Artist });
	assert.equal(artist.result.ok, false);
	if (!artist.result.ok) {
		assert.equal(artist.result.status, 403);
		assert.equal(artist.result.error, PAYMENT_INTENT_ERRORS.collectorOnly);
	}
	assert.equal(artist.created.length, 0);

	const missingBuyer = await createIntentFn({ buyer: null });
	assert.equal(missingBuyer.result.ok, false);
	if (!missingBuyer.result.ok) {
		assert.equal(missingBuyer.result.status, 403);
	}
	assert.equal(missingBuyer.created.length, 0);
});

test("unexpired Pending intent for the same buyer and artwork is reused", async () => {
	const { result, created } = await createIntentFn({
		now: new Date("2026-12-09T00:10:00.000Z"),
		pending: {
			reference: "pending-ref-1",
			status: PaymentStatus.PENDING,
			createdAt: new Date("2026-12-09T00:00:00.000Z"),
			userID: "buyer-1",
			artworks: ["art-1"],
		},
	});

	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(result.reused, true);
	assert.equal(result.body.reference, "pending-ref-1");
	assert.equal(result.body.amount, 250000);
	assert.equal(result.body.email, "collector@example.com");
	assert.equal(result.body.currency, "NGN");
	assert.equal(created.length, 0);
});

test("Paid and expired intents are not reused", async () => {
	assert.equal(
		isReusablePendingIntent({
			status: PaymentStatus.PAID,
			createdAt: new Date(),
		}),
		false
	);

	const expiredAt = new Date("2026-12-09T01:00:00.000Z");
	const createdAt = new Date(expiredAt.getTime() - PAYMENT_INTENT_TTL_MS - 1);
	assert.equal(
		isReusablePendingIntent(
			{
				status: PaymentStatus.PENDING,
				createdAt,
			},
			expiredAt
		),
		false
	);

	const { result, created } = await createIntentFn({
		now: expiredAt,
		pending: {
			reference: "expired-ref",
			status: PaymentStatus.PENDING,
			createdAt,
			userID: "buyer-1",
			artworks: ["art-1"],
		},
	});
	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(result.reused, false);
	assert.equal(created.length, 1);
	assert.equal(created[0].reference, "22222222-2222-4222-8222-222222222222");
});

test("intent createdAt is required before treating a Pending row as unexpired", () => {
	assert.equal(
		isReusablePendingIntent({
			status: PaymentStatus.PENDING,
		}),
		false
	);
	assert.equal(
		isReusablePendingIntent({
			status: PaymentStatus.PENDING,
			createdAt: "not-a-date",
		}),
		false
	);
});
