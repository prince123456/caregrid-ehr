// Prints the current TOTP code for the demo secret (or a secret passed as an argument). Dev only.
import { generateTotp } from "@caregrid/shared";
import { DEMO_TOTP_SECRET } from "../prisma/foundation-seed.js";

const secret = process.argv[2] ?? DEMO_TOTP_SECRET;
const now = Date.now();
const remaining = 30 - (Math.floor(now / 1000) % 30);
console.log(`${generateTotp(secret, now)}  (valid ~${remaining}s)`);
