import dotenv from "dotenv";
dotenv.config();
import passport from "passport";
import GoogleStrategy from "passport-google-oauth2";
import { Role, UserInstance } from "../model/userModel";
import { v4 as uuid } from "uuid";

export interface Google {
	id: string;
	given_name: string;
	family_name: string;
	email: string;
	verified: boolean;
	picture: string;
}

export const isGoogleConfigured = (): boolean =>
	Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());

if (isGoogleConfigured()) {
	const strategy = GoogleStrategy.Strategy;
	passport.use(
		new strategy(
			{
				clientID: process.env.GOOGLE_CLIENT_ID as string,
				clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
				callbackURL: process.env.GOOGLE_CALLBACK_URL || "https://eag-vkis.onrender.com/google/callback",
				passReqToCallback: true,
			},

			async (_request: any, _accessToken: string, _refreshToken: string, profile: Google, done: any) => {
				try {
					const user = await UserInstance.findOne({
						where: { email: profile.email },
					});
					if (user) {
						if (user.dataValues.googleId == profile.id) {
							done(null, user);
							return;
						}
						done(null, false, { message: "An account with this email already exists. Log in with your password." });
						return;
					}

					const id = uuid();

					const savedUser = new UserInstance({
						id,
						email: profile.email,
						firstname: profile.given_name,
						surname: profile.family_name,
						googleId: profile.id,
						role: Role.User,
						phone: "",
						active: profile.verified,
						password: "",
						verificationToken: "",
						resetPasswordToken: "",
						profilePic: profile.picture,
						otp: 0,
						address: "",
						state: "",
						zipcode: 0,
					});

					await savedUser.save();
					done(null, savedUser);
				} catch (error) {
					done(error);
				}
			}
		)
	);
} else {
	console.warn("Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env to enable it.");
}

passport.deserializeUser((user: Express.User, done) => {
	done(null, user);
});

passport.serializeUser((user, done) => {
	done(null, user);
});
