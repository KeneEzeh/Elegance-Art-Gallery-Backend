import express from "express";
import { sessionAuth } from "../middlewares/sessionAuth";
import {
	getUserAddresses,
	addAddressToUser,
	addAddressToArtist,
	getArtistAddresses,
	listShippingAddresses,
	addShippingAddress,
	attachCheckoutShipping,
} from "../controller/deliveryServices";

const router = express.Router();

router.get("/book", sessionAuth, listShippingAddresses);
router.post("/book", sessionAuth, addShippingAddress);
router.post("/checkout-shipping", sessionAuth, attachCheckoutShipping);

router.get("/:userId/address", getUserAddresses);
router.post("/:userId/add-address", addAddressToUser);

router.get("/:artistId/artist-address", getArtistAddresses);
router.post("/:artistId/add-artist-address", addAddressToArtist);

export default router;
