import "./loadEnv";
import { createServer } from "node:http";
import app from "../app";
import sequelize from "../db";

const server = createServer(app);
const port = Number(process.env.PORT) || 5001;
const host = "0.0.0.0";

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const required = hasDatabaseUrl ? [] : (["DB_NAME", "DB_USER", "DB_HOST", "DB_PORT"] as const);
const missing = required.filter((key) => !process.env[key]?.trim());
if (missing.length > 0) {
	console.error(
		`Missing database settings: ${missing.join(", ")}. Set them in the host Environment (Render dashboard), or set DATABASE_URL.`
	);
	process.exit(1);
}

const sessionSecret = process.env.PASSPORT_SECRET?.trim() || process.env.JWT_SECRET?.trim();
if (!sessionSecret) {
	console.error("Missing JWT_SECRET or PASSPORT_SECRET in the host environment.");
	process.exit(1);
}

sequelize
	.sync()
	.then(() => {
		console.log("Connected to MySql");
		server.listen(port, host, () => {
			console.log(`Server running on ${host}:${port}`);
		});
	})
	.catch((error) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error("Failed to connect to MySQL. Check DB_USER, DB_PASSWORD, DB_NAME, DB_HOST, and DB_PORT.");
		console.error(message);
		if (message.includes("CREATE command denied")) {
			console.error(
				"The login works, but this user cannot CREATE tables in the current database. In the TiDB SQL Editor run: CREATE DATABASE IF NOT EXISTS elegance_gallery; then set DB_NAME=elegance_gallery on Render and redeploy."
			);
		}
		process.exit(1);
	});
