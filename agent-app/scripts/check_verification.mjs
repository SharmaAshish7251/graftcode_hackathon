import { createClerkClient } from "@clerk/backend";
import fs from "node:fs";
import path from "node:path";

const envPath = path.resolve(process.cwd(), "../.env");
const envText = fs.readFileSync(envPath, "utf-8");
let sk = "";
for (const line of envText.split("\n")) {
  if (line.trim().startsWith("CLERK_SECRET_KEY=")) {
    sk = line.trim().substring("CLERK_SECRET_KEY=".length).trim();
  }
}

const clerk = createClerkClient({ secretKey: sk });

async function verifyDummyUser() {
  const users = await clerk.users.getUserList();
  const list = users.data || users;
  const target = list.find(u => u.emailAddresses?.some(e => e.emailAddress.toLowerCase() === "admin@opspulse.dev"));
  if (!target) {
    console.error("User admin@opspulse.dev not found");
    return;
  }
  console.log("Found user:", target.id);
  const emailObj = target.emailAddresses.find(e => e.emailAddress.toLowerCase() === "admin@opspulse.dev");
  console.log("Email verification status:", emailObj?.verification?.status);
  
  // If not verified, update or verify it
  if (emailObj?.verification?.status !== "verified") {
    console.log("Verifying email address directly via Clerk backend API...");
    try {
      // In Clerk backend API, we can set verified on email or update user
      // Note: In Clerk, createUser with skipPasswordRequirement or verification can be done,
      // or we can test if login requires verification
    } catch (e) {
      console.error(e);
    }
  }
}

verifyDummyUser().catch(console.error);
