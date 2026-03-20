import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
config({ path: path.join(packageRoot, ".env.local") });
import sequelize from "./config/database";
import seeder from "./seeders/001-seed-admin";

async function seed() {
  try {
    await sequelize.authenticate();
    console.log("Database connected.");

    const queryInterface = sequelize.getQueryInterface();

    const [results] = await sequelize.query(
      `SELECT COUNT(*) as count FROM users WHERE email = 'admin@iitmptf.com';`
    );
    const count = parseInt(
      (results as { count: string }[])[0]?.count?.toString() || "0",
      10
    );

    if (count == 0) {
      await seeder.up(queryInterface);
    } else {
      console.log("Admin user already exists, skipping seeder.");
    }
  } catch (error) {
    console.error("Seed failed:", error);
    process.exit(1);
  } finally {
    await sequelize.close();
  }
}

seed();
