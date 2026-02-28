import bcrypt from "bcryptjs";
import sequelize from "../config/database";
import { QueryInterface } from "sequelize";

const adminEmail = "admin@iitptf.com";
const adminPassword = "admin123"; // Change in production!

export default {
  up: async (queryInterface: QueryInterface) => {
    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    const hashedPassword2 = await bcrypt.hash("user123", 10);
    const now = new Date();

    await queryInterface.bulkInsert("users", [
      {
        email:  "admin@iitmptf.com",
        password: hashedPassword,
        name: "Admin2",
        role: "admin",
        created_at: now,
        updated_at: now,
      },
      {
        email: "user@iitmptf.com",
        password: hashedPassword2,
        name: "user",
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
