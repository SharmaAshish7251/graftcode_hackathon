import http from "node:http";
import { createClerkClient, verifyToken } from "@clerk/backend";

export interface AuthenticatedAdmin {
  userId: string;
  email: string;
  fullName: string;
}

export type AdminAuthResult =
  | { ok: true; admin: AuthenticatedAdmin }
  | { ok: false; status: number; error: string };

function getKeys() {
  const publishableKey = (process.env.CLERK_PUBLISHABLE_KEY || "").trim();
  const secretKey = (process.env.CLERK_SECRET_KEY || "").trim();
  return { publishableKey, secretKey };
}

export function getClerkPublicConfig() {
  const { publishableKey, secretKey } = getKeys();
  return {
    clerkEnabled: Boolean(publishableKey && secretKey),
    publishableKey: publishableKey && secretKey ? publishableKey : "",
  };
}

function extractSessionToken(req: http.IncomingMessage): string {
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice("Bearer ".length).trim();
  }
  const cookieHeader = req.headers.cookie || "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === "__session") {
      return decodeURIComponent(rest.join("="));
    }
  }
  return "";
}

export async function verifyAdminRequest(req: http.IncomingMessage): Promise<AdminAuthResult> {
  const { publishableKey, secretKey } = getKeys();
  if (!publishableKey || !secretKey) {
    return {
      ok: false,
      status: 503,
      error: "Clerk authentication is not configured. Add CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY to .env.",
    };
  }

  const token = extractSessionToken(req);
  if (!token) {
    return { ok: false, status: 401, error: "Authentication required. Sign in with Clerk." };
  }

  try {
    const claims = await verifyToken(token, { secretKey });
    const userId = claims.sub;
    const clerk = createClerkClient({ secretKey });
    const user = await clerk.users.getUser(userId);

    const primaryEmail =
      user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ||
      user.emailAddresses[0]?.emailAddress ||
      "";
    const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ") || primaryEmail || userId;

    const allowRaw = (process.env.ADMIN_ALLOWED_EMAILS || "").trim();
    if (allowRaw) {
      const allowed = new Set(
        allowRaw
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
      if (!primaryEmail || !allowed.has(primaryEmail.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          error: `Account '${primaryEmail || userId}' is not in ADMIN_ALLOWED_EMAILS.`,
        };
      }
    }

    return {
      ok: true,
      admin: { userId, email: primaryEmail, fullName },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? `Invalid Clerk session: ${err.message}` : "Invalid Clerk session",
    };
  }
}
