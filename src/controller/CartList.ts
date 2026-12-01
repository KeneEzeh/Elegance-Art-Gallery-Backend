import { Request, Response } from "express";
import { CartInstance, PaymentStatus } from "../model/cartModel";
import { v4 as uuidv4 } from "uuid";
import { ArtworkInstance, copiesLeft } from "../model/artworkModel";
import ArtistInstance from "../model/artistModel";

const getArtworkIds = (cart: CartInstance): string[] => {
	const value = cart.get("artworks") as unknown;
	if (Array.isArray(value)) {
		return value.filter(Boolean);
	}
	if (typeof value === "string" && value.length > 0) {
		return value.split(",").filter(Boolean);
	}
	return [];
};

const loadCartItems = async (ids: string[]) => {
	if (ids.length === 0) {
		return [];
	}

	return ArtworkInstance.findAll({
		where: { id: ids },
		include: [{ model: ArtistInstance, as: "artist" }],
	});
};

const getUserId = (req: Request) => (req.user as { id: string }).id;

export const getMyCart = async (req: Request, res: Response) => {
	try {
		const userID = getUserId(req);
		const cart = await CartInstance.findOne({ where: { userID } });
		if (!cart) {
			return res.status(200).json({ message: "Cart is empty", data: [] });
		}

		const items = await loadCartItems(getArtworkIds(cart));
		return res.status(200).json({ message: "Cart retrieved successfully", data: items });
	} catch (error) {
		console.error(error);
		return res.status(500).json({ error: "Internal Server Error" });
	}
};

export const addToCart = async (req: Request, res: Response) => {
	try {
		const userID = getUserId(req);
		const artworkId = req.params.artworkId;
		const artwork = await ArtworkInstance.findByPk(artworkId);

		if (!artwork) {
			return res.status(404).json({ error: "Artwork not found" });
		}

		if (copiesLeft(artwork.dataValues) <= 0) {
			return res.status(400).json({ error: "This edition is sold out" });
		}

		if (artwork.dataValues.artClass === "Auction") {
			return res.status(400).json({ error: "Auction artworks cannot be added to cart" });
		}

		let cart = await CartInstance.findOne({ where: { userID } });
		if (!cart) {
			cart = await CartInstance.create({
				id: uuidv4(),
				userID,
				artworks: artworkId,
				status: PaymentStatus.PENDING,
			});
		} else {
			const ids = getArtworkIds(cart);
			if (ids.includes(artworkId)) {
				return res.status(409).json({ error: "Art already in cart" });
			}
			ids.push(artworkId);
			cart.set("artworks", ids.join(","));
			await cart.save();
		}

		const items = await loadCartItems(getArtworkIds(cart));
		return res.status(201).json({ message: "Art added to cart", data: items });
	} catch (error) {
		console.error(error);
		return res.status(500).json({ error: "Internal Server Error" });
	}
};

export const removeFromCart = async (req: Request, res: Response) => {
	try {
		const userID = getUserId(req);
		const artworkId = req.params.artworkId;
		const cart = await CartInstance.findOne({ where: { userID } });

		if (!cart) {
			return res.status(404).json({ error: "Cart not found" });
		}

		const ids = getArtworkIds(cart).filter((id) => id !== artworkId);
		cart.set("artworks", ids.join(","));
		await cart.save();

		const items = await loadCartItems(ids);
		return res.status(200).json({ message: "Art removed from cart", data: items });
	} catch (error) {
		console.error(error);
		return res.status(500).json({ error: "Internal Server Error" });
	}
};
