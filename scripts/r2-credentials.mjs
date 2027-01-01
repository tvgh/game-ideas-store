import { createHash } from "node:crypto";

// R2's S3 interface accepts bucket-scoped object tokens. Never put credentials in arguments or logs.
export async function r2Credentials(token) {
  if (!token) throw new Error("Missing R2 token");
  const auth = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!auth.ok) throw new Error("R2 token verification failed: HTTP " + auth.status);
  const { result } = await auth.json();
  if (result?.status !== "active" || !result.id) throw new Error("Inactive R2 token");
  return {
    AWS_ACCESS_KEY_ID: result.id,
    AWS_SECRET_ACCESS_KEY: createHash("sha256").update(token).digest("hex"),
    AWS_REQUEST_CHECKSUM_CALCULATION: "when_required",
  };
}
