import { PaymentStatus } from "../model/cartModel";
import { Role } from "../model/userModel";
import { APPLICATION_PAYSTACK_CURRENCY, artworkPriceToKobo } from "./paystackVerification";

export const PAYMENT_INTENT_TTL_MS = 30 * 60 * 1000;

export const PAYMENT_INTENT_ERRORS = {
	collectorOnly: "Only collectors can complete this payment",
	missingArtwork: "Missing artwork",
	artworkNotFound: "Artwork not found",
	auctionArtwork: "Auction artworks cannot be purchased with checkout",
	notForSale: "Artwork is not available for sale",
	soldOut: "This edition is sold out",
	invalidPrice: "Artwork has an invalid price",
	missingEmail: "Collector account has no email",
} as const;

export type PaymentIntentRecord = {
	id: string;
	userID: string;
	artworks: string[];
	status: PaymentStatus;
	reference: string;
};

export type StoredPaymentIntent = {
	reference?: string | null;
	status?: unknown;
	createdAt?: unknown;
	userID?: string | null;
	artworks?: unknown;
};

export type PaymentIntentSuccess = {
	ok: true;
	status: 200;
	body: {
		reference: string;
		amount: number;
		email: string;
		currency: "NGN";
	};
	reused: boolean;
	stored?: PaymentIntentRecord;
};

export type PaymentIntentFailure = {
	ok: false;
	status: number;
	error: string;
};

export type CreatePaymentIntentResult = PaymentIntentSuccess | PaymentIntentFailure;

export type ArtworkForIntent = {
	id?: string;
	artClass?: unknown;
	soldOut?: boolean;
	remaining?: number;
	editionSize?: number;
	price?: unknown;
};

const copiesAvailable = (artwork: ArtworkForIntent): number => {
	if (typeof artwork.remaining === "number") {
		return Math.max(0, artwork.remaining);
	}
	if (artwork.soldOut) {
		return 0;
	}
	return artwork.editionSize ?? 1;
};

export const isValidArtworkPriceNgn = (price: unknown): price is number => {
	return typeof price === "number" && Number.isInteger(price) && Number.isFinite(price) && price > 0;
};

export const parseIntentCreatedAt = (createdAt: unknown): Date | null => {
	if (createdAt instanceof Date && Number.isFinite(createdAt.getTime())) {
		return createdAt;
	}
	if (typeof createdAt === "string" || typeof createdAt === "number") {
		const parsed = new Date(createdAt);
		if (Number.isFinite(parsed.getTime())) {
			return parsed;
		}
	}
	return null;
};

export const isReusablePendingIntent = (intent: StoredPaymentIntent, now: Date = new Date()): boolean => {
	if (intent.status !== PaymentStatus.PENDING) {
		return false;
	}
	const createdAt = parseIntentCreatedAt(intent.createdAt);
	if (!createdAt) {
		return false;
	}
	return now.getTime() - createdAt.getTime() < PAYMENT_INTENT_TTL_MS;
};

export const getPaymentIntentArtworkIds = (artworks: unknown): string[] => {
	if (Array.isArray(artworks)) {
		return artworks.map((value) => String(value).trim()).filter(Boolean);
	}
	if (typeof artworks === "string" && artworks.trim()) {
		return artworks
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean);
	}
	return [];
};

export const paymentIntentMatchesArtwork = (intent: StoredPaymentIntent, artworkId: string): boolean => {
	const ids = getPaymentIntentArtworkIds(intent.artworks);
	return ids.length === 1 && ids[0] === artworkId;
};

export const evaluateArtworkForPaymentIntent = (
	artwork: ArtworkForIntent | null | undefined
): { ok: true; amountKobo: number; price: number } | { ok: false; error: string } => {
	if (!artwork) {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.artworkNotFound };
	}
	if (artwork.artClass === "Auction") {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.auctionArtwork };
	}
	if (artwork.artClass !== "Sale") {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.notForSale };
	}
	if (artwork.soldOut === true) {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.soldOut };
	}
	if (copiesAvailable(artwork) <= 0) {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.soldOut };
	}
	if (!isValidArtworkPriceNgn(artwork.price)) {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.invalidPrice };
	}
	const amountKobo = artworkPriceToKobo(artwork.price);
	if (amountKobo === null) {
		return { ok: false, error: PAYMENT_INTENT_ERRORS.invalidPrice };
	}
	return { ok: true, amountKobo, price: artwork.price };
};

export const buildPaymentIntentRecord = (args: {
	id: string;
	buyerId: string;
	artworkId: string;
	reference: string;
}): PaymentIntentRecord => ({
	id: args.id,
	userID: args.buyerId,
	artworks: [args.artworkId],
	status: PaymentStatus.PENDING,
	reference: args.reference,
});

export const createBuyerPaymentIntent = async (args: {
	buyerId: string;
	buyerRole?: string;
	artworkId: string;
	now?: Date;
	loadArtwork: (artworkId: string) => Promise<ArtworkForIntent | null>;
	loadBuyer: (buyerId: string) => Promise<{ email?: string | null } | null>;
	findPendingIntent: (buyerId: string, artworkId: string) => Promise<StoredPaymentIntent | null>;
	createIntent: (record: PaymentIntentRecord) => Promise<StoredPaymentIntent>;
	newIds: () => { id: string; reference: string };
}): Promise<CreatePaymentIntentResult> => {
	if (args.buyerRole !== Role.User) {
		return { ok: false, status: 403, error: PAYMENT_INTENT_ERRORS.collectorOnly };
	}

	const artworkId = args.artworkId.trim();
	if (!artworkId) {
		return { ok: false, status: 400, error: PAYMENT_INTENT_ERRORS.missingArtwork };
	}

	const buyer = await args.loadBuyer(args.buyerId);
	if (!buyer) {
		return { ok: false, status: 403, error: PAYMENT_INTENT_ERRORS.collectorOnly };
	}
	const email = buyer.email?.trim() ?? "";
	if (!email) {
		return { ok: false, status: 400, error: PAYMENT_INTENT_ERRORS.missingEmail };
	}

	const artwork = await args.loadArtwork(artworkId);
	const eligibility = evaluateArtworkForPaymentIntent(artwork);
	if (!eligibility.ok) {
		return { ok: false, status: 400, error: eligibility.error };
	}

	const existing = await args.findPendingIntent(args.buyerId, artworkId);
	if (
		existing &&
		isReusablePendingIntent(existing, args.now) &&
		existing.userID === args.buyerId &&
		paymentIntentMatchesArtwork(existing, artworkId) &&
		typeof existing.reference === "string" &&
		existing.reference.trim()
	) {
		return {
			ok: true,
			status: 200,
			reused: true,
			body: {
				reference: existing.reference.trim(),
				amount: eligibility.amountKobo,
				email,
				currency: APPLICATION_PAYSTACK_CURRENCY,
			},
		};
	}

	const ids = args.newIds();
	const record = buildPaymentIntentRecord({
		id: ids.id,
		buyerId: args.buyerId,
		artworkId,
		reference: ids.reference,
	});
	await args.createIntent(record);

	return {
		ok: true,
		status: 200,
		reused: false,
		stored: record,
		body: {
			reference: record.reference,
			amount: eligibility.amountKobo,
			email,
			currency: APPLICATION_PAYSTACK_CURRENCY,
		},
	};
};
