import { config } from "dotenv";
import { Sequelize } from "sequelize";

config({ path: ".env.local" });

const dbName = process.env.DB_NAME || "asrtts";
const dbUser = process.env.DB_USER || "postgres";
const dbPassword = String(process.env.DB_PASSWORD || "");
const dbHost = process.env.DB_HOST || "localhost";
const dbPort = parseInt(process.env.DB_PORT || "5432", 10);
const dbSsl = process.env.DB_SSL === "true";

const sequelize = new Sequelize(dbName, dbUser, dbPassword, {
  host: dbHost,
  port: dbPort,
  dialect: "postgres",
  logging: process.env.NODE_ENV === "development" ? false : false,
  dialectOptions: dbSsl ? { ssl: { require: true, rejectUnauthorized: false } } : {},
});

export default sequelize;
