import cookieParser from "cookie-parser";
import cors from "cors";
import "./controller/googleAuth";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import googleAuth from "./route/googleAuth";
import passport from "passport";
import cookieSession from "cookie-session";
import session from "express-session";
import logger from "morgan";
import artworkRouter from "./route/artwork";
import bidRouter from "./route/bidWinner";
import usersRouter from "./route/users";
import cartRouter from "./route/cart";
import artRouter from "./route/art";
import auctionRouter from "./route/auction";
import { updateAuctionStatus } from "./controller/auctionController";
import cron from "node-cron";
import "./model/shippingAddressModel";
import deliveryServices from "./route/deliveryService";
import artistRouter from "./route/artist";
import paymentRouter from "./route/payment";
import notifyRouter from "./route/notify";

const app = express();

const allowedOrigins = [process.env.FRONTEND_URL, process.env.FRONTEND_URLS]
	.flatMap((value) => (value ?? "").split(","))
	.map((origin) => origin.trim().replace(/\/$/, ""))
	.filter(Boolean);

const sessionSecret = process.env.PASSPORT_SECRET?.trim() || process.env.JWT_SECRET?.trim() || "dev-session-secret";

app.use(logger("dev"));
app.use(
	cors({
		origin: (origin, callback) => {
			if (!origin || allowedOrigins.length === 0) {
				callback(null, true);
				return;
			}
			const requestOrigin = origin.replace(/\/$/, "");
			callback(null, allowedOrigins.includes(requestOrigin));
		},
		credentials: true,
	})
);
app.use(helmet());
app.use(cookieParser());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/health", (_req, res) => {
	res.status(200).json({ ok: true });
});

app.use(
	session({
		secret: sessionSecret,
		resave: false,
		saveUninitialized: true,
		cookie: { secure: process.env.NODE_ENV === "production" },
	})
);

app.use(passport.initialize());
app.use(passport.session());
app.use("/google", googleAuth);

app.use("/users", usersRouter);
app.use("/artwork", artworkRouter);
app.use("/cart", cartRouter);

app.use("/art", artRouter);
app.use("/bid", bidRouter);

app.use("/art", artRouter);

app.use("/delivery", deliveryServices);

app.use("/auction", auctionRouter);
app.use("/artist", artistRouter);

app.use("/notify", notifyRouter);
app.use("/payment", paymentRouter);

cron.schedule("* * * * *", updateAuctionStatus);

export default app;