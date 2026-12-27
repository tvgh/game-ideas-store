import { createHash, createPublicKey, sign } from "node:crypto";
import { payload } from "../web/src/platform/release.ts";

const publicBytes = (key) => createPublicKey(key).export({ type: "spki", format: "der" });
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const fingerprint = (key) => sha256(publicBytes(key));

export function signRelease(release, key) {
  const signature = sign("sha256", payload(release), { key, dsaEncoding: "ieee-p1363" });
  return { ...release, key: publicBytes(key).toString("base64"), signature: signature.toString("base64") };
}
