import { NextRequest, NextResponse } from "next/server";
import { auth } from "./auth";

export async function requireAuth(
  request: NextRequest
): Promise<{ session: any; response?: NextResponse }> {
  const session = await auth();

  if (!session || !session.user) {
    return {
      session: null,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  return { session };
}

export async function requireAdmin(
  request: NextRequest
): Promise<{ session: any; response?: NextResponse }> {
  const authResult = await requireAuth(request);

  if (authResult.response) {
    return authResult;
  }

  if (authResult.session.user.role !== "admin") {
    return {
      session: null,
      response: NextResponse.json(
        { error: "Forbidden - Admin access required" },
        { status: 403 }
      ),
    };
  }

  return { session: authResult.session };
}
