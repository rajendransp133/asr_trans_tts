import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "pg-hstore", "sequelize", "bcryptjs"],
  experimental: {
    serverActions: {
      allowedOrigins: ["14.194.138.235"],
    },
  },
};

export default nextConfig;
