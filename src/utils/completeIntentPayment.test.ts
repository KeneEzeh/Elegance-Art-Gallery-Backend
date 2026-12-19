import assert from "node:assert/strict";
import { test } from "node:test";
import { PaymentStatus } from "../model/cartModel";
import { Role } from "../model/userModel";
import {
	CreatedOrderRecord,
	bindVerifiedIntent,
	completeIntentPayment,
} from "./completeIntentPayment";
import { PAYMENT_INTENT_ERRORS } from "./paymentIntent";
import { PAYMENT_ERRORS, PaymentVerificationResult } from "./paystackVerification";

const paystackSuccess = (
	overrides: Partial<{ reference: string; amount: number; currency: string; customerEmail: string }> = {}
): PaymentVerificationResult => ({
	ok: true,
	data: {
		status: "success",
		reference: "ref-123",
		amount: 250000,
		currency: "NGN",
		customerEmail: "collector@example.com",
		...overrides,
	},
});

const pendingIntent = {
	reference: "ref-123",
	userID: "buyer-1",
	artworks: ["art-1"],
	status: PaymentStatus.PENDING,
};

const saleArtwork = {
	id: "art-1",
	artClass: "Sale",
	soldOut: false,
	remaining: 2,
	price: 2500,
	artistID: "artist-1",
	artName: "Dawn",
};

const buyer = {
	email: "collector@example.com",
	firstname: "Ada",
	surname: "Collector",
};

const uniqueConstraintError = () => {
	const err = new Error("Validation error");
	err.name = "SequelizeUniqueConstraintError";
	Object.assign(err, { parent: { errno: 1062, code: "ER_DUP_ENTRY" } });
	return err;
};

const runVerify = async (deps: {
	role?: string;
	requesterId?: string;
	reference?: string;
	clientArtworkId?: string;
	paystack?: PaymentVerificationResult;
	intent?: typeof pendingIntent | null;
	order?: Partial<CreatedOrderRecord> | null;
	findOrderImpl?: () => Promise<Partial<CreatedOrderRecord> | null>;
	artwork?: typeof saleArtwork | null;
	buyer?: typeof buyer | null;
	createOrderImpl?: (order: CreatedOrderRecord) => Promise<CreatedOrderRecord>;
	notifyArtistImpl?: () => Promise<void>;
	runInTransactionImpl?: <T>(work: (transaction: unknown) => Promise<T>) => Promise<T>;
}) => {
	const createdOrders: CreatedOrderRecord[] = [];
	const markedPaid: string[] = [];
	const stockUpdates: { artworkId: string; remaining: number; soldOut: boolean }[] = [];
	let transactionRuns = 0;
	let notifyCalls = 0;

	const result = await completeIntentPayment({
		requesterId: deps.requesterId ?? "buyer-1",
		requesterRole: deps.role ?? Role.User,
		submittedReference: deps.reference ?? "ref-123",
		clientArtworkId: deps.clientArtworkId,
		verifyPaystack: async () =>
			deps.paystack ??
			paystackSuccess(),
		runInTransaction: async (work) => {
			transactionRuns += 1;
			if (deps.runInTransactionImpl) {
				return deps.runInTransactionImpl(work);
			}
			return work(undefined);
		},
		findIntentByReference: async () => (deps.intent === undefined ? pendingIntent : deps.intent),
		findOrderByReference: async () => {
			if (deps.findOrderImpl) {
				return deps.findOrderImpl();
			}
			return deps.order === undefined ? null : deps.order;
		},
		loadArtwork: async () => (deps.artwork === undefined ? saleArtwork : deps.artwork),
		loadBuyer: async () => (deps.buyer === undefined ? buyer : deps.buyer),
		createOrder: async (order) => {
			if (deps.createOrderImpl) {
				return deps.createOrderImpl(order);
			}
			createdOrders.push(order);
			return order;
		},
		markIntentPaid: async (reference) => {
			markedPaid.push(reference);
		},
		updateArtworkStock: async (artworkId, remaining, soldOut) => {
			stockUpdates.push({ artworkId, remaining, soldOut });
		},
		notifyArtist: async () => {
			notifyCalls += 1;
			if (deps.notifyArtistImpl) {
				await deps.notifyArtistImpl();
			}
		},
		newOrderId: () => "order-1",
	});

	return { result, createdOrders, markedPaid, stockUpdates, transactionRuns, notifyCalls };
};

test("no matching intent is rejected", async () => {
	const { result, createdOrders, markedPaid } = await runVerify({ intent: null });
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 400);
		assert.equal(result.error, PAYMENT_ERRORS.intentNotFound);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("wrong buyer is rejected without order details", async () => {
	const bound = bindVerifiedIntent({
		intent: { ...pendingIntent, userID: "buyer-2" },
		requesterId: "buyer-1",
	});
	assert.equal(bound.ok, false);
	if (!bound.ok) {
		assert.equal(bound.status, 409);
		assert.equal(bound.error, PAYMENT_ERRORS.duplicateReference);
	}

	const { result, createdOrders, markedPaid } = await runVerify({
		intent: { ...pendingIntent, userID: "buyer-2" },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 409);
		assert.equal(result.error, PAYMENT_ERRORS.duplicateReference);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("missing userID on the intent is rejected", async () => {
	const { result, createdOrders, markedPaid } = await runVerify({
		intent: { ...pendingIntent, userID: "" },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 409);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("empty or malformed artworks are rejected", async () => {
	for (const artworks of [undefined, [], "", "   "]) {
		const bound = bindVerifiedIntent({
			intent: { ...pendingIntent, artworks },
			requesterId: "buyer-1",
		});
		assert.equal(bound.ok, false);
		if (!bound.ok) {
			assert.equal(bound.error, PAYMENT_ERRORS.intentInvalid);
		}
	}
});

test("multiple artwork IDs are rejected", async () => {
	const bound = bindVerifiedIntent({
		intent: { ...pendingIntent, artworks: ["art-1", "art-2"] },
		requesterId: "buyer-1",
	});
	assert.equal(bound.ok, false);
	if (!bound.ok) {
		assert.equal(bound.error, PAYMENT_ERRORS.intentInvalid);
	}
});

test("client artworkId mismatch is rejected", async () => {
	const { result, createdOrders, markedPaid } = await runVerify({
		clientArtworkId: "art-2",
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 400);
		assert.equal(result.error, PAYMENT_ERRORS.artworkMismatch);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("correct intent binding when another artwork has the same price", async () => {
	const { result, createdOrders } = await runVerify({
		clientArtworkId: "art-1",
		artwork: { ...saleArtwork, id: "art-1", price: 2500 },
	});
	assert.equal(result.ok, true);
	assert.equal(createdOrders.length, 1);
	assert.equal(createdOrders[0].artworkId, "art-1");
	assert.equal(createdOrders[0].userId, "buyer-1");
	assert.equal(createdOrders[0].price, 2500);
});

test("price changed since intent creation is rejected", async () => {
	const { result, createdOrders, markedPaid } = await runVerify({
		artwork: { ...saleArtwork, price: 4000 },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 400);
		assert.equal(result.error, PAYMENT_ERRORS.amountMismatch);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("auction, sold-out, and unavailable artwork are rejected", async () => {
	const auction = await runVerify({
		artwork: { ...saleArtwork, artClass: "Auction" },
	});
	assert.equal(auction.result.ok, false);
	if (!auction.result.ok) {
		assert.equal(auction.result.error, PAYMENT_INTENT_ERRORS.auctionArtwork);
	}
	assert.equal(auction.createdOrders.length, 0);

	const soldOut = await runVerify({
		artwork: { ...saleArtwork, soldOut: true, remaining: 4 },
	});
	assert.equal(soldOut.result.ok, false);
	if (!soldOut.result.ok) {
		assert.equal(soldOut.result.error, PAYMENT_INTENT_ERRORS.soldOut);
	}
	assert.equal(soldOut.createdOrders.length, 0);

	const unavailable = await runVerify({
		artwork: { ...saleArtwork, remaining: 0, soldOut: false },
	});
	assert.equal(unavailable.result.ok, false);
	assert.equal(unavailable.createdOrders.length, 0);
});

test("missing or invalid Paystack amount or currency is rejected", async () => {
	const failed = await runVerify({
		paystack: { ok: false, error: PAYMENT_ERRORS.verificationFailed },
	});
	assert.equal(failed.result.ok, false);
	assert.equal(failed.createdOrders.length, 0);
	assert.equal(failed.markedPaid.length, 0);

	const badCurrency = await runVerify({
		paystack: paystackSuccess({ currency: "USD" }),
	});
	assert.equal(badCurrency.result.ok, false);
	if (!badCurrency.result.ok) {
		assert.equal(badCurrency.result.error, PAYMENT_ERRORS.currencyMismatch);
	}

	const badAmount = await runVerify({
		paystack: paystackSuccess({ amount: 250000.5 }),
	});
	assert.equal(badAmount.result.ok, false);
});

test("successful verification creates an order for the intent artwork and buyer", async () => {
	const { result, createdOrders, markedPaid, stockUpdates } = await runVerify({});
	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(createdOrders.length, 1);
	assert.equal(createdOrders[0].artworkId, "art-1");
	assert.equal(createdOrders[0].userId, "buyer-1");
	assert.equal(createdOrders[0].artistId, "artist-1");
	assert.equal(createdOrders[0].price, 2500);
	assert.equal(createdOrders[0].paymentReference, "ref-123");
	assert.equal(markedPaid.length, 1);
	assert.equal(result.intentMarkedPaid, true);
	assert.equal(stockUpdates[0]?.remaining, 1);
	assert.equal(stockUpdates[0]?.soldOut, false);
});

test("last remaining copy marks the artwork soldOut", async () => {
	const { result, stockUpdates } = await runVerify({
		artwork: { ...saleArtwork, remaining: 1 },
	});
	assert.equal(result.ok, true);
	assert.equal(stockUpdates[0]?.remaining, 0);
	assert.equal(stockUpdates[0]?.soldOut, true);
});

test("intent becomes Paid only after successful order creation", async () => {
	const { result, markedPaid } = await runVerify({
		createOrderImpl: async () => {
			throw new Error("order insert failed");
		},
	});
	assert.equal(result.ok, false);
	assert.equal(markedPaid.length, 0);
});

test("existing same-buyer duplicate verification remains idempotent", async () => {
	const existing = {
		id: "order-existing",
		userId: "buyer-1",
		artworkId: "art-1",
		artistId: "artist-1",
		price: 2500,
		paymentReference: "ref-123",
		isPaid: true,
		status: "completed",
		quantity: 1,
		checkoutUrl: "/dashboard/order",
	};
	const { result, createdOrders, markedPaid } = await runVerify({
		intent: { ...pendingIntent, status: PaymentStatus.PAID },
		order: existing,
	});
	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(result.body.data.id, "order-existing");
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
});

test("another buyer cannot retrieve an existing order through duplicate verification", async () => {
	const { result, createdOrders } = await runVerify({
		requesterId: "buyer-2",
		intent: { ...pendingIntent, status: PaymentStatus.PAID, userID: "buyer-1" },
		order: {
			id: "order-existing",
			userId: "buyer-1",
			artworkId: "art-1",
			artistId: "artist-1",
			price: 2500,
			paymentReference: "ref-123",
			isPaid: true,
			status: "completed",
			quantity: 1,
			checkoutUrl: "/dashboard/order",
		},
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 409);
		assert.equal(result.error, PAYMENT_ERRORS.duplicateReference);
	}
	assert.equal(createdOrders.length, 0);
	if (!result.ok) {
		assert.equal("data" in result, false);
	}
});

test("failed Paystack verification creates no order and does not mark intent Paid", async () => {
	const { result, createdOrders, markedPaid, transactionRuns } = await runVerify({
		paystack: { ok: false, error: PAYMENT_ERRORS.invalidTransaction },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.invalidTransaction);
	}
	assert.equal(createdOrders.length, 0);
	assert.equal(markedPaid.length, 0);
	assert.equal(result.intentMarkedPaid, false);
	assert.equal(transactionRuns, 0);
});

test("local fulfillment runs inside a transaction after Paystack success", async () => {
	const { result, transactionRuns } = await runVerify({});
	assert.equal(result.ok, true);
	assert.equal(transactionRuns, 1);
});

test("existing same-buyer verification does not decrement stock again", async () => {
	const existing = {
		id: "order-existing",
		userId: "buyer-1",
		artworkId: "art-1",
		artistId: "artist-1",
		price: 2500,
		paymentReference: "ref-123",
		isPaid: true,
		status: "completed",
		quantity: 1,
		checkoutUrl: "/dashboard/order",
	};
	const { result, createdOrders, stockUpdates, notifyCalls } = await runVerify({
		intent: { ...pendingIntent, status: PaymentStatus.PENDING },
		order: existing,
	});
	assert.equal(result.ok, true);
	assert.equal(createdOrders.length, 0);
	assert.equal(stockUpdates.length, 0);
	assert.equal(notifyCalls, 0);
});

test("unique paymentReference conflict returns the existing order without a second stock decrement", async () => {
	const existing = {
		id: "order-existing",
		userId: "buyer-1",
		artworkId: "art-1",
		artistId: "artist-1",
		price: 2500,
		paymentReference: "ref-123",
		isPaid: true,
		status: "completed",
		quantity: 1,
		checkoutUrl: "/dashboard/order",
	};
	let lookups = 0;
	const { result, createdOrders, stockUpdates, markedPaid, notifyCalls } = await runVerify({
		findOrderImpl: async () => {
			lookups += 1;
			return lookups === 1 ? null : existing;
		},
		createOrderImpl: async () => {
			throw uniqueConstraintError();
		},
	});
	assert.equal(result.ok, true);
	if (!result.ok) {
		return;
	}
	assert.equal(result.body.data.id, "order-existing");
	assert.equal(createdOrders.length, 0);
	assert.equal(stockUpdates.length, 0);
	assert.equal(markedPaid.length, 1);
	assert.equal(notifyCalls, 0);
});

test("unique paymentReference conflict for another buyer is rejected", async () => {
	let lookups = 0;
	const { result, stockUpdates, notifyCalls } = await runVerify({
		findOrderImpl: async () => {
			lookups += 1;
			if (lookups === 1) {
				return null;
			}
			return {
				id: "order-existing",
				userId: "buyer-other",
				artworkId: "art-1",
				artistId: "artist-1",
				price: 2500,
				paymentReference: "ref-123",
				isPaid: true,
				status: "completed",
				quantity: 1,
				checkoutUrl: "/dashboard/order",
			};
		},
		createOrderImpl: async () => {
			throw uniqueConstraintError();
		},
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 409);
		assert.equal(result.error, PAYMENT_ERRORS.duplicateReference);
	}
	assert.equal(stockUpdates.length, 0);
	assert.equal(notifyCalls, 0);
});

test("notification failure after commit still returns payment success", async () => {
	const { result, createdOrders, markedPaid, stockUpdates, notifyCalls } = await runVerify({
		notifyArtistImpl: async () => {
			throw new Error("notify failed");
		},
	});
	assert.equal(result.ok, true);
	assert.equal(createdOrders.length, 1);
	assert.equal(markedPaid.length, 1);
	assert.equal(stockUpdates.length, 1);
	assert.equal(notifyCalls, 1);
});

test("transaction rollback leaves intent unpaid when order creation throws a non-unique error", async () => {
	let committed = true;
	const { result, markedPaid, stockUpdates } = await runVerify({
		createOrderImpl: async () => {
			throw new Error("order insert failed");
		},
		runInTransactionImpl: async (work) => {
			try {
				const outcome = await work("tx");
				return outcome;
			} catch (err) {
				committed = false;
				throw err;
			}
		},
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.status, 500);
	}
	assert.equal(committed, false);
	assert.equal(markedPaid.length, 0);
	assert.equal(stockUpdates.length, 0);
});
