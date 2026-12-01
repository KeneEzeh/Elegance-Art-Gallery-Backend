import express, { NextFunction, Request, Response } from "express";
import passport from "passport";
import jwt from "jsonwebtoken";
import { googleLog } from "../controller/UserLogin";
import { isGoogleConfigured } from "../controller/googleAuth";

const router = express.Router();
const jwtsecret = process.env.JWT_SECRET as string;
const frontendUrl = (process.env.FRONTEND_URL || "https://elegance-art-gallery.vercel.app").replace(/\/$/, "");

const getUserId = (user: { id?: string; dataValues?: { id?: string; role?: string }; role?: string }) =>
	user.id ?? user.dataValues?.id;

const getUserRole = (user: { role?: string; dataValues?: { role?: string } }) =>
	user.role ?? user.dataValues?.role ?? "User";

router.get("/auth", (_req: Request, res: Response) => {
	res.send('<a href="/google">Sign in with google</a>');
});

const redirectGoogleDisabled = (_req: Request, res: Response) => {
	return res.redirect(`${frontendUrl}/login?error=${encodeURIComponent("Google sign-in is not configured on the server.")}`);
};

router.get("/", (req: Request, res: Response, next: NextFunction) => {
	if (!isGoogleConfigured()) {
		return redirectGoogleDisabled(req, res);
	}
	return passport.authenticate("google", {
		scope: ["email", "profile"],
	})(req, res, next);
});

router.get("/callback", (req: Request, res: Response, next: NextFunction) => {
	if (!isGoogleConfigured()) {
		return redirectGoogleDisabled(req, res);
	}
	passport.authenticate("google", { session: false }, (err: Error | null, user: any, info: { message?: string }) => {
		if (err || !user) {
			const message = encodeURIComponent(info?.message || "Google sign-in failed");
			return res.redirect(`${frontendUrl}/login?error=${message}`);
		}

		const id = getUserId(user);
		if (!id) {
			return res.redirect(`${frontendUrl}/login?error=${encodeURIComponent("Google sign-in failed")}`);
		}

		const token = jwt.sign({ id }, jwtsecret, { expiresIn: "2d" });
		const role = encodeURIComponent(getUserRole(user));
		return res.redirect(`${frontendUrl}/auth/callback?token=${encodeURIComponent(token)}&role=${role}`);
	})(req, res, next);
});

router.get("/failed", (_req: Request, res: Response) => {
	res.redirect(`${frontendUrl}/login?error=${encodeURIComponent("Google sign-in failed")}`);
});

router.get("/success", googleLog);

export default router;
