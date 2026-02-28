import { config } from "dotenv";
import { Sequelize } from "sequelize";

config({ path: ".env.local" });

const dbName = process.env.DB_NAME || "asrtts";
const dbUser = process.env.DB_USER || "postgres";
const dbPassword = process.env.DB_PASSWORD || "";
const dbHost = process.env.DB_HOST || "localhost";
const dbPort = parseInt(process.env.DB_PORT || "5432", 10);

async function createDatabase() {
  const sequelize = new Sequelize({
    database: "postgres",
    username: dbUser,
    password: dbPassword,
    host: dbHost,
    port: dbPort,
    dialect: "postgres",
    logging: false,
  });

  try {
    await sequelize.authenticate();
    console.log("Connected to PostgreSQL.");

    const [results] = await sequelize.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      { bind: [dbName] }
    );
    const exists = (results as { "?column?": number }[]).length > 0;

    if (exists) {
      console.log(`Database "${dbName}" already exists.`);
    } else {
      await sequelize.query(`CREATE DATABASE "${dbName}"`);
      console.log(`Database "${dbName}" created.`);
    }
  } catch (error) {
    console.error("Failed to create database:", error);
    process.exit(1);
  } finally {
    await sequelize.close();
  }
}

createDatabase();
