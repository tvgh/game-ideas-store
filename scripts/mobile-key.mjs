import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fingerprint } from "./mobile-release.mjs";

const dir = join(homedir(), ".config", "ke-wan-ji");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const path = join(dir, "mobile-signing.pem");
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
console.log("已保存签名私钥", path);
console.log("公钥指纹", fingerprint(privateKey));
