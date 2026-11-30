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

if (!sk) {
  console.error("No CLERK_SECRET_KEY found in ../.env");
  process.exit(1);
}

const clerk = createClerkClient({ secretKey: sk });

async function main() {
  const users = await clerk.users.getUserList();
  console.log("Total users:", users.totalCount ?? (users.data ? users.data.length : users.length));
  const list = users.data || users;
  for (const u of list) {
    console.log("- User:", u.id, u.firstName, u.lastName, u.emailAddresses?.map(e => e.emailAddress));
  }

  // Check if admin user exists
  const targetEmail = "admin@opspulse.dev";
  const targetPassword = "OpsPulseAdmin2026!";

  const existing = list.find(u => u.emailAddresses?.some(e => e.emailAddress.toLowerCase() === targetEmail.toLowerCase()));
  if (existing) {
    console.log(`Target admin user ${targetEmail} already exists (${existing.id}).`);
    // update password to ensure it matches
    try {
      await clerk.users.updateUser(existing.id, {
        password: targetPassword,
        skipPasswordRequirement: true,
      });
      console.log("Password updated successfully for", targetEmail);
    } catch (err) {
      console.log("Update password note:", err.message);
    }
  } else {
    console.log(`Creating dummy admin user ${targetEmail}...`);
    try {
      const created = await clerk.users.createUser({
        emailAddress: [targetEmail],
        password: targetPassword,
        firstName: "OpsPulse",
        lastName: "Admin",
        skipPasswordRequirement: false,
      });
      console.log("Created dummy admin user:", created.id);
    } catch (err) {
      console.error("Failed to create dummy admin user:", err);
    }
  }
}

main().catch(console.error);
