export const PAYSTACK_VERIFY_TIMEOUT_MS = 15_000;
export const KOBO_PER_MAJOR_UNIT = 100;
export const APPLICATION_PAYSTACK_CURRENCY = "NGN";

export const PAYMENT_ERRORS = {
	missingSecret: "Payment verification is unavailable",
	verificationFailed: "Unable to verify payment with Paystack",
	invalidTransaction: "Payment could not be verified",
	amountMismatch: "Payment amount does not match this artwork",
	currencyMismatch: "Payment currency must be NGN",
	emailMismatch: "Payment was not made by the authenticated collector",
	referenceMismatch: "Payment reference does not match the verified transaction",
	duplicateReference: "This payment reference is already in use",
	collectorOnly: "Only collectors can complete this payment",
	intentNotFound: "Payment intent not found",
	intentInvalid: "Payment intent is invalid",
	artworkMismatch: "Artwork does not match this payment",
} as const;

export type PaystackCustomer = {
	email?: string;
};

export type PaystackTransactionData = {
	status?: string;
	reference?: string;
	amount?: number;
	currency?: string;
	customer?: PaystackCustomer;
};

export type PaystackVerifyEnvelope = {
	status?: unknown;
	message?: unknown;
	data?: PaystackTransactionData;
};

export type DuplicateReferenceDecision = "new" | "idempotent" | "conflict";

export type ExistingPaymentOrder = {
	userId?: string | null;
	artworkId?: string | null;
};

export type PaymentVerificationFailure = {
	ok: false;
	error: string;
};

export type PaymentVerificationSuccess = {
	ok: true;
	data: {
		status: "success";
		reference: string;
		amount: number;
		currency: string;
		customerEmail?: string;
	};
};

export type PaymentVerificationResult = PaymentVerificationSuccess | PaymentVerificationFailure;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const getPaystackSecret = (env: NodeJS.ProcessEnv = process.env): string | null => {
	const secret = env.PAYSTACK_SECRET_KEY?.trim();
	return secret ? secret : null;
};

export const getPaystackBaseUrl = (env: NodeJS.ProcessEnv = process.env): string => {
	return (env.PAYSTACK_BASE_URL || "https://api.paystack.co").replace(/\/$/, "");
};

export const getConfiguredPaystackCurrency = (env: NodeJS.ProcessEnv = process.env): string | null => {
	const currency = env.PAYSTACK_CURRENCY?.trim();
	return currency ? currency.toUpperCase() : null;
};

export const isValidPaystackAmount = (amount: unknown): amount is number => {
	return typeof amount === "number" && Number.isInteger(amount) && Number.isFinite(amount) && amount > 0;
};

export const artworkPriceToKobo = (artworkPrice: unknown): number | null => {
	if (typeof artworkPrice !== "number" || !Number.isFinite(artworkPrice) || artworkPrice <= 0) {
		return null;
	}
	const kobo = Math.round(artworkPrice * KOBO_PER_MAJOR_UNIT);
	if (!Number.isInteger(kobo) || kobo <= 0) {
		return null;
	}
	return kobo;
};

export const orderPriceFromArtwork = (artworkPrice: number, _clientPrice?: unknown): number => {
	return artworkPrice;
};

export const resolveDuplicateReference = (args: {
	existing: ExistingPaymentOrder | null | undefined;
	requesterId: string;
	requestedArtworkId: string;
}): DuplicateReferenceDecision => {
	if (args.existing == null) {
		return "new";
	}

	const ownerId = typeof args.existing.userId === "string" ? args.existing.userId.trim() : "";
	if (!ownerId || ownerId !== args.requesterId) {
		return "conflict";
	}

	const existingArtworkId =
		typeof args.existing.artworkId === "string" ? args.existing.artworkId.trim() : "";
	if (!existingArtworkId || existingArtworkId !== args.requestedArtworkId.trim()) {
		return "conflict";
	}

	return "idempotent";
};

export const emailsMatchWhenPresent = (
	userEmail: string | null | undefined,
	paystackEmail: string | null | undefined
): boolean => {
	const user = userEmail?.trim();
	const customer = paystackEmail?.trim();
	if (!user || !customer) {
		return true;
	}
	return user.toLowerCase() === customer.toLowerCase();
};

export const isNgnCurrency = (transactionCurrency: string | null | undefined): boolean => {
	if (typeof transactionCurrency !== "string" || !transactionCurrency.trim()) {
		return false;
	}
	return transactionCurrency.trim().toUpperCase() === APPLICATION_PAYSTACK_CURRENCY;
};

const readJsonBody = async (response: Response): Promise<unknown | null> => {
	try {
		return await response.json();
	} catch {
		return null;
	}
};

export const parsePaystackVerifyResult = (
	httpOk: boolean,
	body: unknown
): PaymentVerificationResult => {
	if (!httpOk) {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}
	if (!body || typeof body !== "object") {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}

	const envelope = body as PaystackVerifyEnvelope;
	if (envelope.status !== true) {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}

	const data = envelope.data;
	if (!data || typeof data !== "object") {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}
	if (data.status !== "success") {
		return { ok: false, error: PAYMENT_ERRORS.invalidTransaction };
	}
	if (typeof data.reference !== "string" || data.reference.length === 0) {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}
	if (!isValidPaystackAmount(data.amount)) {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}
	if (!isNgnCurrency(data.currency)) {
		return { ok: false, error: PAYMENT_ERRORS.currencyMismatch };
	}

	const customerEmail =
		typeof data.customer?.email === "string" && data.customer.email.trim()
			? data.customer.email.trim()
			: undefined;

	return {
		ok: true,
		data: {
			status: "success",
			reference: data.reference,
			amount: data.amount,
			currency: data.currency!.trim(),
			customerEmail,
		},
	};
};

export const assertVerifiedTransaction = (args: {
	requestedReference: string;
	transaction: PaymentVerificationSuccess["data"];
	artworkPrice: unknown;
	userEmail?: string | null;
}): PaymentVerificationFailure | { ok: true } => {
	if (args.transaction.reference !== args.requestedReference) {
		return { ok: false, error: PAYMENT_ERRORS.referenceMismatch };
	}
	if (args.transaction.status !== "success") {
		return { ok: false, error: PAYMENT_ERRORS.invalidTransaction };
	}
	if (!isValidPaystackAmount(args.transaction.amount)) {
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	}

	const expectedKobo = artworkPriceToKobo(args.artworkPrice);
	if (expectedKobo === null || args.transaction.amount !== expectedKobo) {
		return { ok: false, error: PAYMENT_ERRORS.amountMismatch };
	}

	if (!isNgnCurrency(args.transaction.currency)) {
		return { ok: false, error: PAYMENT_ERRORS.currencyMismatch };
	}

	if (!emailsMatchWhenPresent(args.userEmail, args.transaction.customerEmail)) {
		return { ok: false, error: PAYMENT_ERRORS.emailMismatch };
	}

	return { ok: true };
};

export const verifyPaystackTransaction = async (args: {
	secret: string;
	baseUrl: string;
	reference: string;
	fetchImpl?: FetchLike;
	timeoutMs?: number;
}): Promise<PaymentVerificationResult> => {
	const fetchImpl = args.fetchImpl ?? fetch;
	const timeoutMs = args.timeoutMs ?? PAYSTACK_VERIFY_TIMEOUT_MS;
	const url = `${args.baseUrl}/transaction/verify/${encodeURIComponent(args.reference)}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const response = await fetchImpl(url, {
			method: "GET",
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${args.secret}`,
			},
			signal: controller.signal,
		});
		const body = await readJsonBody(response);
		return parsePaystackVerifyResult(response.ok, body);
	} catch (error) {
		const aborted =
			(error instanceof Error && error.name === "AbortError") ||
			(typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError");
		if (aborted) {
			console.error("Paystack verification timed out", { reference: args.reference });
		} else {
			console.error("Paystack verification request failed", {
				reference: args.reference,
				reason: error instanceof Error ? error.message : "unknown",
			});
		}
		return { ok: false, error: PAYMENT_ERRORS.verificationFailed };
	} finally {
		clearTimeout(timer);
	}
};
