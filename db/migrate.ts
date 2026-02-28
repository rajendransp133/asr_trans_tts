import { config } from "dotenv";
config({ path: ".env.local" });
import sequelize from "./config/database";
import migration from "./migrations/20250227000001-create-users";

async function migrate() {
  try {
    await sequelize.authenticate();
    console.log("Database connected.");

    const queryInterface = sequelize.getQueryInterface();

    // Check if users table exists
    const [results] = await sequelize.query(
      `SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'users');`
    );
    const exists = (results as { exists: boolean }[])[0]?.exists;

    if (!exists) {
      await migration.up(queryInterface);
      console.log("Migration completed: users table created.");
    } else {
      console.log("users table already exists, skipping migration.");
    }
  } catch (error) {
    console.error("Migration failed:", error);
    process.exit(1);
  } finally {
    await sequelize.close();
  }
}

migrate();
