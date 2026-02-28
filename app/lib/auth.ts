import { getServerSession } from "next-auth";
import { authOptions } from "@/app/lib/auth-options";

export async function auth() {
  return await getServerSession(authOptions);
}

export { authOptions };
