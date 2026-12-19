import { copiesLeft } from "../model/artworkModel";
import { PaymentStatus } from "../model/cartModel";
import { Role } from "../model/userModel";
import {
	ArtworkForIntent,
	PAYMENT_INTENT_ERRORS,
	StoredPaymentIntent,
	evaluateArtworkForPaymentIntent,
	getPaymentIntentArtworkIds,
} from "./paymentIntent";
import {
	PAYMENT_ERRORS,
	PaymentVerificationResult,
	assertVerifiedTransaction,
	orderPriceFromArtwork,
	resolveDuplicateReference,
} from "./paystackVerification";

export type ExistingOrderRecord = {
	userId?: string | null;
	artworkId?: string | null;
};

export type CheckoutArtwork = ArtworkForIntent & {
	artistID?: string;
	artName?: string;
};

export type CheckoutBuyer = {
	email?: string | null;
	firstname?: string | null;
	surname?: string | null;
};

export type CreatedOrderRecord = {
	id: string;
	userId: string;
	artworkId: string;
	artistId: string;
	price: number;
	paymentReference: string;
	isPaid: boolean;
	status: string;
	quantity: number;
	checkoutUrl: string;
};

export type CompleteIntentPaymentResult =
	| { ok: true; status: 200; body: { message: string; data: CreatedOrderRecord }; intentMarkedPaid: boolean }
	| { ok: false; status: number; error: string; intentMarkedPaid: boolean };

export type PaymentDbTransaction = unknown;

export type PaymentFulfillmentWork<T> = (transaction: PaymentDbTransaction | undefined) => Promise<T>;

const asOwnerId = (userID: unknown): string => (typeof userID === "string" ? userID.trim() : "");

const MYSQL_DUPLICATE_ENTRY = 1062;

export const isUniqueConstraintError = (err: unknown): boolean => {
	if (!err || typeof err !== "object") {
		return false;
	}
	const named = err as { name?: string; parent?: { errno?: number; code?: string }; original?: { errno?: number; code?: string } };
	if (named.name === "SequelizeUniqueConstraintError") {
		return true;
	}
	const parent = named.parent ?? named.original;
	if (parent?.errno === MYSQL_DUPLICATE_ENTRY || parent?.code === "ER_DUP_ENTRY") {
		return true;
	}
	return false;
};

const defaultRunInTransaction = async <T>(work: PaymentFulfillmentWork<T>): Promise<T> => work(undefined);

export const getSingleIntentArtworkId = (artworks: unknown): string | null => {
	const ids = getPaymentIntentArtworkIds(artworks);
	if (ids.length !== 1) {
		return null;
	}
	return ids[0];
};

export const bindVerifiedIntent = (args: {
	intent: StoredPaymentIntent | null | undefined;
	requesterId: string;
	clientArtworkId?: string;
}):
	| { ok: true; artworkId: string; userID: string; status: PaymentStatus }
	| { ok: false; status: number; error: string } => {
	if (!args.intent) {
		return { ok: false, status: 400, error: PAYMENT_ERRORS.intentNotFound };
	}

	const userID = asOwnerId(args.intent.userID);
	if (!userID) {
		return { ok: false, status: 409, error: PAYMENT_ERRORS.duplicateReference };
	}
	if (userID !== args.requesterId) {
		return { ok: false, status: 409, error: PAYMENT_ERRORS.duplicateReference };
	}

	const artworkId = getSingleIntentArtworkId(args.intent.artworks);
	if (!artworkId) {
		return { ok: false, status: 400, error: PAYMENT_ERRORS.intentInvalid };
	}

	const clientArtworkId = args.clientArtworkId?.trim() ?? "";
	if (clientArtworkId && clientArtworkId !== artworkId) {
		return { ok: false, status: 400, error: PAYMENT_ERRORS.artworkMismatch };
	}

	if (args.intent.status === PaymentStatus.PENDING || args.intent.status === PaymentStatus.PAID) {
		return { ok: true, artworkId, userID, status: args.intent.status };
	}

	return { ok: false, status: 400, error: PAYMENT_ERRORS.intentInvalid };
};

const success = (
	order: CreatedOrderRecord,
	intentMarkedPaid: boolean
): CompleteIntentPaymentResult => ({
	ok: true,
	status: 200,
	intentMarkedPaid,
	body: {
		message: "Payment verified successfully",
		data: order,
	},
});

export const completeIntentPayment = async (args: {
	requesterId: string;
	requesterRole?: string;
	submittedReference: string;
	clientArtworkId?: string;
	checkoutUrl?: string;
	verifyPaystack: (reference: string) => Promise<PaymentVerificationResult>;
	runInTransaction?: <T>(work: PaymentFulfillmentWork<T>) => Promise<T>;
	findIntentByReference: (
		reference: string,
		transaction?: PaymentDbTransaction
	) => Promise<StoredPaymentIntent | null>;
	findOrderByReference: (
		reference: string,
		transaction?: PaymentDbTransaction
	) => Promise<ExistingOrderRecord | null>;
	loadArtwork: (artworkId: string, transaction?: PaymentDbTransaction) => Promise<CheckoutArtwork | null>;
	loadBuyer: (buyerId: string, transaction?: PaymentDbTransaction) => Promise<CheckoutBuyer | null>;
	createOrder: (order: CreatedOrderRecord, transaction?: PaymentDbTransaction) => Promise<CreatedOrderRecord>;
	markIntentPaid: (reference: string, transaction?: PaymentDbTransaction) => Promise<void>;
	updateArtworkStock: (
		artworkId: string,
		remaining: number,
		soldOut: boolean,
		transaction?: PaymentDbTransaction
	) => Promise<void>;
	notifyArtist: (message: string) => Promise<void>;
	newOrderId: () => string;
}): Promise<CompleteIntentPaymentResult> => {
	const fail = (status: number, error: string): Extract<CompleteIntentPaymentResult, { ok: false }> => ({
		ok: false,
		status,
		error,
		intentMarkedPaid: false,
	});

	if (args.requesterRole !== Role.User) {
		return fail(403, PAYMENT_ERRORS.collectorOnly);
	}

	const submittedReference = args.submittedReference.trim();
	if (!submittedReference) {
		return fail(400, "Missing reference");
	}

	const verified = await args.verifyPaystack(submittedReference);
	if (!verified.ok) {
		return fail(400, verified.error);
	}
	if (verified.data.reference !== submittedReference) {
		return fail(400, PAYMENT_ERRORS.referenceMismatch);
	}

	const runInTransaction = args.runInTransaction ?? defaultRunInTransaction;

	type FulfillmentFailure = Extract<CompleteIntentPaymentResult, { ok: false }>;
	type FulfillmentOk = {
		ok: true;
		order: CreatedOrderRecord;
		intentMarkedPaid: boolean;
		notifyMessage?: string;
	};
	type FulfillmentResult = FulfillmentOk | FulfillmentFailure;

	let fulfillment: FulfillmentResult;
	try {
		fulfillment = await runInTransaction(async (transaction): Promise<FulfillmentResult> => {
			const intent = await args.findIntentByReference(verified.data.reference, transaction);
			const bound = bindVerifiedIntent({
				intent,
				requesterId: args.requesterId,
				clientArtworkId: args.clientArtworkId,
			});
			if (!bound.ok) {
				return fail(bound.status, bound.error);
			}

			const returnExistingOrder = async (
				existingOrder: ExistingOrderRecord,
				intentStatus: PaymentStatus
			): Promise<FulfillmentResult> => {
				let intentMarkedPaid = intentStatus === PaymentStatus.PAID;
				if (intentStatus === PaymentStatus.PENDING) {
					await args.markIntentPaid(verified.data.reference, transaction);
					intentMarkedPaid = true;
				}
				return {
					ok: true,
					order: existingOrder as CreatedOrderRecord,
					intentMarkedPaid,
				};
			};

			const existingOrder = await args.findOrderByReference(verified.data.reference, transaction);
			const duplicate = resolveDuplicateReference({
				existing: existingOrder,
				requesterId: args.requesterId,
				requestedArtworkId: bound.artworkId,
			});
			if (duplicate === "conflict") {
				return fail(409, PAYMENT_ERRORS.duplicateReference);
			}
			if (duplicate === "idempotent" && existingOrder) {
				return returnExistingOrder(existingOrder, bound.status);
			}

			if (bound.status === PaymentStatus.PAID) {
				return fail(409, PAYMENT_ERRORS.duplicateReference);
			}

			const artwork = await args.loadArtwork(bound.artworkId, transaction);
			const eligibility = evaluateArtworkForPaymentIntent(artwork);
			if (!eligibility.ok) {
				return fail(400, eligibility.error);
			}

			const buyer = await args.loadBuyer(args.requesterId, transaction);
			if (!buyer) {
				return fail(403, PAYMENT_ERRORS.collectorOnly);
			}

			const match = assertVerifiedTransaction({
				requestedReference: submittedReference,
				transaction: verified.data,
				artworkPrice: eligibility.price,
				userEmail: buyer.email,
			});
			if (!match.ok) {
				return fail(400, match.error);
			}

			const remaining = copiesLeft(artwork ?? {});
			if (remaining <= 0) {
				return fail(400, PAYMENT_INTENT_ERRORS.soldOut);
			}

			const artistId = typeof artwork?.artistID === "string" ? artwork.artistID : "";
			if (!artistId) {
				return fail(400, PAYMENT_ERRORS.intentInvalid);
			}

			const recoverDuplicateInsert = async (): Promise<FulfillmentResult> => {
				const racedOrder = await args.findOrderByReference(verified.data.reference, transaction);
				const raced = resolveDuplicateReference({
					existing: racedOrder,
					requesterId: args.requesterId,
					requestedArtworkId: bound.artworkId,
				});
				if (raced === "idempotent" && racedOrder) {
					return returnExistingOrder(racedOrder, bound.status);
				}
				return fail(409, PAYMENT_ERRORS.duplicateReference);
			};

			let order: CreatedOrderRecord;
			try {
				order = await args.createOrder(
					{
						id: args.newOrderId(),
						paymentReference: verified.data.reference,
						isPaid: true,
						userId: bound.userID,
						artistId,
						price: orderPriceFromArtwork(eligibility.price),
						quantity: 1,
						status: "completed",
						artworkId: bound.artworkId,
						checkoutUrl: args.checkoutUrl?.trim() || "/dashboard/order",
					},
					transaction
				);
			} catch (err) {
				if (isUniqueConstraintError(err)) {
					return recoverDuplicateInsert();
				}
				console.error("Payment order creation failed", {
					reason: err instanceof Error ? err.message : "unknown",
				});
				throw err;
			}

			await args.markIntentPaid(verified.data.reference, transaction);

			const nextRemaining = remaining - 1;
			await args.updateArtworkStock(bound.artworkId, nextRemaining, nextRemaining <= 0, transaction);

			const username = `${buyer.firstname ?? ""} ${buyer.surname ?? ""}`.trim() || "a collector";
			return {
				ok: true,
				order,
				intentMarkedPaid: true,
				notifyMessage: `The ${artwork?.artName ?? "artwork"} art has been sold to ${username}`,
			};
		});
	} catch (err) {
		console.error("Payment fulfillment failed", {
			reason: err instanceof Error ? err.message : "unknown",
		});
		return fail(500, "Internal server error");
	}

	if (!fulfillment.ok) {
		return fulfillment;
	}

	if (fulfillment.notifyMessage) {
		try {
			await args.notifyArtist(fulfillment.notifyMessage);
		} catch (err) {
			console.error("Payment notification failed after fulfillment", {
				reason: err instanceof Error ? err.message : "unknown",
			});
		}
	}

	return success(fulfillment.order, fulfillment.intentMarkedPaid);
};
