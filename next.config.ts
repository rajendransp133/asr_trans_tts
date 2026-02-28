import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "pg-hstore", "sequelize", "bcryptjs"],
};

export default nextConfig;
