import "./loadEnv";
import { createServer } from "node:http";
import app from "../app";
import sequelize from "../db";

const server = createServer(app);
const port = process.env.PORT ?? 5001;

const required = ["DB_NAME", "DB_USER", "DB_HOST", "DB_PORT"] as const;
const missing = required.filter((key) => !process.env[key]?.trim());
if (missing.length > 0) {
	console.error(
		`Missing database settings in .env: ${missing.join(", ")}. Copy .env.example to .env and fill in your MySQL credentials.`
	);
	process.exit(1);
}

sequelize
	.sync()
	.then(() => {
		console.log("Connected to MySql");
	})
	.catch((error) => {
		console.error("Failed to connect to MySQL. Check DB_USER, DB_PASSWORD, DB_NAME, and that MySQL is running.");
		console.error(error.message);
		process.exit(1);
	});

server.listen(port, () => {
	console.log(`Server running on port: ${port} `);
});
