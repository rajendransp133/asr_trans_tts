import bcrypt from "bcryptjs";
import sequelize from "../config/database";
import { QueryInterface } from "sequelize";

const adminEmail = "admin@example.com";
const adminPassword = "admin123"; // Change in production!

export default {
  up: async (queryInterface: QueryInterface) => {
    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    const now = new Date();

    await queryInterface.bulkInsert("users", [
      {
        email: adminEmail,
        password: hashedPassword,
        name: "Admin",
        role: "admin",
        created_at: now,
        updated_at: now,
      },
    ]);
  },
  down: async (queryInterface: QueryInterface) => {
    await queryInterface.bulkDelete("users", { email: adminEmail });
  },
};
