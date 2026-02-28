import { config } from "dotenv";
config({ path: ".env.local" });
import sequelize from "./config/database";
import seeder from "./seeders/001-seed-admin";

async function seed() {
  try {
    await sequelize.authenticate();
    console.log("Database connected.");

    const queryInterface = sequelize.getQueryInterface();

    const [results] = await sequelize.query(
      `SELECT COUNT(*) as count FROM users WHERE email = 'admin@example.com';`
    );
    const count = parseInt(
      (results as { count: string }[])[0]?.count?.toString() || "0",
      10
    );

    if (count === 0) {
      await seeder.up(queryInterface);
      console.log("Seeder completed: admin user created.");
      console.log("  Email: admin@example.com");
      console.log("  Password: admin123");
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
