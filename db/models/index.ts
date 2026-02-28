import sequelize from "../config/database";
import User from "./User";

const models = {
  User,
};

Object.values(models).forEach((model) => {
  if ("associate" in model && typeof model.associate === "function") {
    model.associate(models);
  }
});

export { sequelize };
export default sequelize;
export { User };
