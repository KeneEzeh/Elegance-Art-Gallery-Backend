import { randomUUID } from "crypto";
import { Request, Response } from "express";
import { Transaction } from "sequelize";
import sequelize from "../db";
import { OrderInstance } from "../model/orderModel";
import { UserInstance } from "../model/userModel";
import ArtworkInstance from "../model/artworkModel";
import { PaymentInstance } from "../model/paymentModel";
import { PaymentStatus } from "../model/cartModel";
import { v4 as uuidv4 } from "uuid";
import { sendNotification } from "./auctionController";
import { RecipientType } from "../model/notify";
import {
	PAYMENT_ERRORS,
	getPaystackBaseUrl,
	getPaystackSecret,
	verifyPaystackTransaction,
} from "../utils/paystackVerification";
import { createBuyerPaymentIntent } from "../utils/paymentIntent";
import {
	CreatedOrderRecord,
	PaymentDbTransaction,
	completeIntentPayment,
} from "../utils/completeIntentPayment";

const asSequelizeTransaction = (transaction?: PaymentDbTransaction): Transaction | undefined =>
	transaction ? (transaction as Transaction) : undefined;

const rowLock = (transaction?: Transaction) =>
	transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {};

export class PaystackController {
	static async initializePayment(paymentData: any) {
		let errorMessage;
		try {
			const { amount, email, callbackUrl, name } = paymentData;

			const paymentDetails: any = {
				amount,
				email,
				callback_url: callbackUrl,
				metadata: {
					amount,
					email,
					name,
				},
			};

			let url = process.env.PAYSTACK_BASE_URL + "/transaction/initialize";

			let requestInit = {
				body: JSON.stringify(paymentDetails),
				headers: {
					"Content-Type": "Application/json",
					authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
				},
				method: "POST",
			};

			let response = await fetch(url, requestInit);

			if (!response.ok) {
				errorMessage = await response.text();
			}
			const responseData = (await response.json()) as unknown as any;

			return { errorMessage, checkout_url: responseData.data.authorization_url };
		} catch (err) {
			console.error("Paystack initializePayment failed", {
				reason: err instanceof Error ? err.message : "unknown",
			});
			return err;
		}
	}

	static async createIntent(req: Request, res: Response) {
		try {
			const authUser = req.user as { id?: string; role?: string } | undefined;
			const userId = authUser?.id;
			if (!userId) {
				return res.status(401).json({ error: "Kindly login or sign up" });
			}

			const artworkId = typeof req.body?.artworkId === "string" ? req.body.artworkId.trim() : "";
			const result = await createBuyerPaymentIntent({
				buyerId: userId,
				buyerRole: authUser.role,
				artworkId,
				loadArtwork: async (id) => {
					const artwork = await ArtworkInstance.findOne({ where: { id } });
					return artwork ? artwork.dataValues : null;
				},
				loadBuyer: async (id) => {
					const buyer = await UserInstance.findOne({ where: { id } });
					return buyer ? { email: buyer.dataValues.email } : null;
				},
				findPendingIntent: async (buyerId, artId) => {
					const existing = await PaymentInstance.findOne({
						where: {
							userID: buyerId,
							status: PaymentStatus.PENDING,
							artworks: artId,
						},
						order: [["createdAt", "DESC"]],
					});
					if (!existing) {
						return null;
					}
					return {
						reference: existing.getDataValue("reference"),
						status: existing.getDataValue("status"),
						createdAt: existing.get("createdAt"),
						userID: existing.getDataValue("userID"),
						artworks: existing.get("artworks"),
					};
				},
				createIntent: async (record) => {
					const created = await PaymentInstance.create({
						id: record.id,
						userID: record.userID,
						artworks: record.artworks as unknown as string,
						status: record.status,
						reference: record.reference,
					});
					return {
						reference: created.getDataValue("reference"),
						status: created.getDataValue("status"),
						createdAt: created.get("createdAt"),
						userID: created.getDataValue("userID"),
						artworks: created.get("artworks"),
					};
				},
				newIds: () => ({ id: randomUUID(), reference: randomUUID() }),
			});

			if (!result.ok) {
				return res.status(result.status).json({ error: result.error });
			}
			return res.status(200).json(result.body);
		} catch (err) {
			console.error("Payment intent creation failed", {
				reason: err instanceof Error ? err.message : "unknown",
			});
			return res.status(500).json({
				error: "Internal server error",
			});
		}
	}

	static async verifyPayment(req: Request, res: Response) {
		try {
			const authUser = req.user as { id?: string; role?: string } | undefined;
			const userId = authUser?.id;
			if (!userId) {
				return res.status(401).json({ error: "Kindly login or sign up" });
			}

			const reference = typeof req.body?.reference === "string" ? req.body.reference.trim() : "";
			const clientArtworkId =
				typeof req.body?.artworkId === "string" ? req.body.artworkId.trim() : "";
			const checkoutUrl =
				typeof req.body?.redirecturl === "string" && req.body.redirecturl.trim()
					? req.body.redirecturl.trim()
					: "/dashboard/order";

			const secret = getPaystackSecret();
			if (!secret) {
				console.error("PAYSTACK_SECRET_KEY is not configured; refusing to create an order");
				return res.status(503).json({ error: PAYMENT_ERRORS.missingSecret });
			}

			const result = await completeIntentPayment({
				requesterId: userId,
				requesterRole: authUser.role,
				submittedReference: reference,
				clientArtworkId: clientArtworkId || undefined,
				checkoutUrl,
				verifyPaystack: (paystackReference) =>
					verifyPaystackTransaction({
						secret,
						baseUrl: getPaystackBaseUrl(),
						reference: paystackReference,
					}),
				runInTransaction: (work) => sequelize.transaction((t) => work(t)),
				findIntentByReference: async (paystackReference, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const intent = await PaymentInstance.findOne({
						where: { reference: paystackReference },
						...rowLock(tx),
					});
					if (!intent) {
						return null;
					}
					return {
						reference: intent.getDataValue("reference"),
						status: intent.getDataValue("status"),
						userID: intent.getDataValue("userID"),
						artworks: intent.get("artworks"),
					};
				},
				findOrderByReference: async (paystackReference, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const order = await OrderInstance.findOne({
						where: { paymentReference: paystackReference },
						transaction: tx,
					});
					return order ? (order.dataValues as CreatedOrderRecord) : null;
				},
				loadArtwork: async (artworkId, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const artwork = await ArtworkInstance.findOne({
						where: { id: artworkId },
						...rowLock(tx),
					});
					return artwork ? artwork.dataValues : null;
				},
				loadBuyer: async (buyerId, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const buyer = await UserInstance.findOne({
						where: { id: buyerId },
						transaction: tx,
					});
					return buyer
						? {
								email: buyer.dataValues.email,
								firstname: buyer.dataValues.firstname,
								surname: buyer.dataValues.surname,
						  }
						: null;
				},
				createOrder: async (order, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const created = await OrderInstance.create(
						{
							id: order.id,
							paymentReference: order.paymentReference,
							isPaid: order.isPaid,
							userId: order.userId,
							artistId: order.artistId,
							price: order.price,
							quantity: order.quantity,
							status: order.status,
							artworkId: order.artworkId,
							checkoutUrl: order.checkoutUrl,
						},
						{ transaction: tx }
					);
					return created.dataValues as CreatedOrderRecord;
				},
				markIntentPaid: async (paystackReference, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					await PaymentInstance.update(
						{ status: PaymentStatus.PAID },
						{ where: { reference: paystackReference }, transaction: tx }
					);
				},
				updateArtworkStock: async (artworkId, remaining, soldOut, transaction) => {
					const tx = asSequelizeTransaction(transaction);
					const [affected] = await ArtworkInstance.update(
						{ remaining, soldOut },
						{ where: { id: artworkId }, transaction: tx }
					);
					if (affected < 1) {
						throw new Error("Artwork stock was not updated");
					}
				},
				notifyArtist: async (message) => {
					await sendNotification(message, RecipientType.ARTIST);
				},
				newOrderId: () => uuidv4(),
			});

			if (!result.ok) {
				return res.status(result.status).json({ error: result.error });
			}
			return res.status(200).json(result.body);
		} catch (err) {
			console.error("Payment verification failed", {
				reason: err instanceof Error ? err.message : "unknown",
			});
			return res.status(500).json({
				error: "Internal server error",
			});
		}
	}
}
