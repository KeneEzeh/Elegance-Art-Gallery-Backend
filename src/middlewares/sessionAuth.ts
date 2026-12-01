import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { UserInstance } from "../model/userModel";
import ArtistInstance from "../model/artistModel";

const jwtsecret = process.env.JWT_SECRET as string;

export async function sessionAuth(req: Request | any, res: Response, next: NextFunction) {
	try {
		const authorization = req.headers.authorization;
		if (!authorization) {
			return res.status(401).json({ error: "Kindly login or sign up" });
		}

		const token = authorization.slice(7);
		if (!token) {
			return res.status(401).json({ error: "Kindly login or sign up" });
		}

		const verified = jwt.verify(token, jwtsecret) as { id: string };
		const { id } = verified;

		const user = await UserInstance.findOne({ where: { id } });
		const artist = user ? null : await ArtistInstance.findOne({ where: { id } });

		if (!user && !artist) {
			return res.status(401).json({ error: "Kindly sign-up" });
		}

		req.user = {
			id,
			role: user?.dataValues.role ?? artist?.dataValues.role,
		};
		next();
	} catch {
		return res.status(401).json({ error: "Invalid token. You cannot access this route" });
	}
}
