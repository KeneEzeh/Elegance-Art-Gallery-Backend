import express from "express";
import { PaystackController } from "../controller/paymentControl";
import { sessionAuth } from "../middlewares/sessionAuth";

const router = express.Router();

router.post("/verify", sessionAuth, PaystackController.verifyPayment);

export default router;