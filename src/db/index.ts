import "../bin/loadEnv";
import { Sequelize } from "sequelize";

const databaseUrl = process.env.DATABASE_URL?.trim();
const dbHost = process.env.DB_HOST?.trim() ?? "";

const isLocalHost = (host: string): boolean => host === "localhost" || host === "127.0.0.1";

const hostFromUrl = (url: string): string => {
	try {
		return new URL(url).hostname;
	} catch {
		return "";
	}
};

const remoteHost = databaseUrl ? hostFromUrl(databaseUrl) : dbHost;
const useSsl = process.env.DB_SSL === "true" || (!isLocalHost(remoteHost) && process.env.DB_SSL !== "false");

const dialectOptions = useSsl
	? {
			ssl: {
				minVersion: "TLSv1.2",
				rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== "false",
			},
		}
	: {};

const sequelize = databaseUrl
	? new Sequelize(databaseUrl, {
			dialect: "mysql",
			logging: false,
			dialectOptions,
		})
	: new Sequelize(process.env.DB_NAME as string, process.env.DB_USER as string, process.env.DB_PASSWORD as string, {
			dialect: "mysql",
			host: dbHost,
			port: parseInt(process.env.DB_PORT as string, 10) || 3306,
			logging: false,
			dialectOptions,
		});

export default sequelize;
