import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
	PAYMENT_ERRORS,
	artworkPriceToKobo,
	assertVerifiedTransaction,
	getConfiguredPaystackCurrency,
	getPaystackSecret,
	isNgnCurrency,
	orderPriceFromArtwork,
	parsePaystackVerifyResult,
	resolveDuplicateReference,
	verifyPaystackTransaction,
} from "./paystackVerification";

afterEach(() => {
	mock.restoreAll();
});

const successBody = {
	status: true,
	message: "Verification successful",
	data: {
		status: "success",
		reference: "ref-123",
		amount: 250000,
		currency: "NGN",
		customer: { email: "collector@example.com" },
	},
};

const parsedSuccess = () => {
	const parsed = parsePaystackVerifyResult(true, successBody);
	assert.equal(parsed.ok, true);
	return parsed;
};

test("missing or empty PAYSTACK_SECRET_KEY fails closed", () => {
	assert.equal(getPaystackSecret({}), null);
	assert.equal(getPaystackSecret({ PAYSTACK_SECRET_KEY: "" }), null);
	assert.equal(getPaystackSecret({ PAYSTACK_SECRET_KEY: "   " }), null);
	assert.equal(getPaystackSecret({ PAYSTACK_SECRET_KEY: "sk_test_present" }), "sk_test_present");
});

test("failed Paystack HTTP verification is rejected", async () => {
	const fetchImpl = async () =>
		({
			ok: false,
			status: 400,
			json: async () => ({ status: false, message: "Invalid key" }),
		}) as Response;

	const result = await verifyPaystackTransaction({
		secret: "sk_test_present",
		baseUrl: "https://api.paystack.co",
		reference: "ref-123",
		fetchImpl,
	});

	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.verificationFailed);
	}
});

test("non-success transaction status is rejected", () => {
	const result = parsePaystackVerifyResult(true, {
		status: true,
		data: { ...successBody.data, status: "failed" },
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.invalidTransaction);
	}
});

test("incorrect amount is rejected", () => {
	const parsed = parsedSuccess();
	if (!parsed.ok) {
		return;
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: parsed.data,
		artworkPrice: 1000,
		userEmail: "collector@example.com",
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.amountMismatch);
	}
});

test("NGN is accepted when PAYSTACK_CURRENCY is unset", () => {
	assert.equal(getConfiguredPaystackCurrency({}), null);

	const parsed = parsePaystackVerifyResult(true, successBody);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) {
		return;
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: parsed.data,
		artworkPrice: 2500,
		userEmail: "collector@example.com",
	});
	assert.equal(result.ok, true);
});

test("non-NGN currency is rejected when PAYSTACK_CURRENCY is unset", () => {
	assert.equal(getConfiguredPaystackCurrency({}), null);

	const parsed = parsePaystackVerifyResult(true, {
		status: true,
		data: { ...successBody.data, currency: "USD" },
	});
	assert.equal(parsed.ok, false);
	if (!parsed.ok) {
		assert.equal(parsed.error, PAYMENT_ERRORS.currencyMismatch);
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: {
			status: "success",
			reference: "ref-123",
			amount: 250000,
			currency: "GHS",
		},
		artworkPrice: 2500,
		userEmail: "collector@example.com",
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.currencyMismatch);
	}
});

test("missing currency is rejected", () => {
	const parsed = parsePaystackVerifyResult(true, {
		status: true,
		data: { ...successBody.data, currency: undefined },
	});
	assert.equal(parsed.ok, false);
	if (!parsed.ok) {
		assert.equal(parsed.error, PAYMENT_ERRORS.currencyMismatch);
	}

	const emptyCurrency = parsePaystackVerifyResult(true, {
		status: true,
		data: { ...successBody.data, currency: "   " },
	});
	assert.equal(emptyCurrency.ok, false);
});

test("currency comparison is case-insensitive", () => {
	assert.equal(isNgnCurrency("NGN"), true);
	assert.equal(isNgnCurrency("ngn"), true);
	assert.equal(isNgnCurrency("Ngn"), true);

	const parsed = parsePaystackVerifyResult(true, {
		status: true,
		data: { ...successBody.data, currency: "ngn" },
	});
	assert.equal(parsed.ok, true);
	if (!parsed.ok) {
		return;
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: parsed.data,
		artworkPrice: 2500,
		userEmail: "collector@example.com",
	});
	assert.equal(result.ok, true);
});

test("zero, negative, and non-integer Paystack amounts are rejected", () => {
	for (const amount of [0, -250000, 250000.5, Number.NaN, Number.POSITIVE_INFINITY]) {
		const parsed = parsePaystackVerifyResult(true, {
			status: true,
			data: { ...successBody.data, amount },
		});
		assert.equal(parsed.ok, false, `expected Paystack amount ${String(amount)} to be rejected`);
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: {
			status: "success",
			reference: "ref-123",
			amount: 250000.25,
			currency: "NGN",
		},
		artworkPrice: 2500.2525,
		userEmail: "collector@example.com",
	});
	assert.equal(result.ok, false);
});

test("null, zero, negative, and non-finite artwork prices are rejected", () => {
	assert.equal(artworkPriceToKobo(null), null);
	assert.equal(artworkPriceToKobo(undefined), null);
	assert.equal(artworkPriceToKobo(0), null);
	assert.equal(artworkPriceToKobo(-100), null);
	assert.equal(artworkPriceToKobo(Number.NaN), null);
	assert.equal(artworkPriceToKobo(Number.POSITIVE_INFINITY), null);
	assert.equal(artworkPriceToKobo(2500), 250000);

	const parsed = parsedSuccess();
	if (!parsed.ok) {
		return;
	}

	for (const artworkPrice of [null, 0, -50, Number.NaN, Number.NEGATIVE_INFINITY]) {
		const result = assertVerifiedTransaction({
			requestedReference: "ref-123",
			transaction: parsed.data,
			artworkPrice,
			userEmail: "collector@example.com",
		});
		assert.equal(result.ok, false);
		if (!result.ok) {
			assert.equal(result.error, PAYMENT_ERRORS.amountMismatch);
		}
	}
});

test("client-supplied price is ignored in favor of artwork price", () => {
	assert.equal(orderPriceFromArtwork(2500, 1), 2500);
	assert.equal(orderPriceFromArtwork(2500, "99999"), 2500);
});

test("duplicate reference belonging to another user is a conflict", () => {
	assert.equal(
		resolveDuplicateReference({
			existing: null,
			requesterId: "buyer-1",
			requestedArtworkId: "art-1",
		}),
		"new"
	);
	assert.equal(
		resolveDuplicateReference({
			existing: { userId: "buyer-1", artworkId: "art-1" },
			requesterId: "buyer-1",
			requestedArtworkId: "art-1",
		}),
		"idempotent"
	);
	assert.equal(
		resolveDuplicateReference({
			existing: { userId: "buyer-1", artworkId: "art-1" },
			requesterId: "buyer-2",
			requestedArtworkId: "art-1",
		}),
		"conflict"
	);
});

test("existing duplicate reference with missing userId is rejected", () => {
	assert.equal(
		resolveDuplicateReference({
			existing: { userId: "", artworkId: "art-1" },
			requesterId: "buyer-1",
			requestedArtworkId: "art-1",
		}),
		"conflict"
	);
	assert.equal(
		resolveDuplicateReference({
			existing: { userId: null, artworkId: "art-1" },
			requesterId: "buyer-1",
			requestedArtworkId: "art-1",
		}),
		"conflict"
	);
	assert.equal(
		resolveDuplicateReference({
			existing: { artworkId: "art-1" },
			requesterId: "buyer-1",
			requestedArtworkId: "art-1",
		}),
		"conflict"
	);
});

test("same buyer and same reference but different artworkId is rejected", () => {
	assert.equal(
		resolveDuplicateReference({
			existing: { userId: "buyer-1", artworkId: "art-1" },
			requesterId: "buyer-1",
			requestedArtworkId: "art-2",
		}),
		"conflict"
	);
});

test("successful verified payment matches artwork, currency, reference, and collector email", () => {
	const parsed = parsedSuccess();
	if (!parsed.ok) {
		return;
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: parsed.data,
		artworkPrice: 2500,
		userEmail: "Collector@example.com",
	});
	assert.equal(result.ok, true);
});

test("mismatched Paystack customer email is rejected when both emails are present", () => {
	const parsed = parsedSuccess();
	if (!parsed.ok) {
		return;
	}

	const result = assertVerifiedTransaction({
		requestedReference: "ref-123",
		transaction: parsed.data,
		artworkPrice: 2500,
		userEmail: "other@example.com",
	});
	assert.equal(result.ok, false);
	if (!result.ok) {
		assert.equal(result.error, PAYMENT_ERRORS.emailMismatch);
	}
});
