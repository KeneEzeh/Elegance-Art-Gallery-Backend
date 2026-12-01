import express from "express";
import { addToCart, getMyCart, removeFromCart } from "../controller/CartList";
import { sessionAuth } from "../middlewares/sessionAuth";

const router = express.Router();

router.get("/", sessionAuth, getMyCart);
router.post("/:artworkId", sessionAuth, addToCart);
router.delete("/:artworkId", sessionAuth, removeFromCart);

export default router;
