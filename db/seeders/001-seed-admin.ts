import bcrypt from "bcryptjs";
import { QueryInterface } from "sequelize";

export default {
  up: async (queryInterface: QueryInterface) => {
    const hashedPassword = await bcrypt.hash("info@32mins", 10);
    const hashedPassword2 = await bcrypt.hash("Test@345", 10);
    const now = new Date();

    await queryInterface.bulkInsert("users", [
      {
        email:  "info@32mins.com",
        password: hashedPassword,
        name: "Sri balaji",
        role: "admin",
        created_at: now,
        updated_at: now,
      },
      {
        email: "live@iitmptf.com",
        password: hashedPassword2,
        name: "Live",
        role: "admin",
        created_at: now,
        updated_at: now,
      },
      
    ]);
  },
  down: async (queryInterface: QueryInterface) => {
    await queryInterface.bulkDelete("users", { email: "info@32mins.com" });
    await queryInterface.bulkDelete("users", { email: "live@iitmptf.com" });
  },
};
