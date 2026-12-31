import type { CapacitorUpdaterPlugin } from "@capgo/capacitor-updater";

type Release = { native: string; build: number; checksum: string };
type SignedRelease = Release & { key: string; signature: string };

export function payload({ native, build, checksum }: Release) {
  return new TextEncoder().encode(JSON.stringify(["net.gameidea.app", native, build, checksum]));
}

function bytes(base64: string) {
  return Uint8Array.from(atob(base64), (x) => x.charCodeAt(0));
}

// The origin is fixed by the client. The signed manifest cannot supply a download URL.
export async function verifyRelease(input: unknown, installed: string, current: number, pin: string) {
  if (!input || typeof input !== "object") return null;
  const { native, build, checksum, signature, key } = input as SignedRelease;
  if (native !== installed || !Number.isSafeInteger(build) || build <= current ||
      typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum) ||
      typeof key !== "string" || typeof signature !== "string") return null;
  const release = { native, build, checksum };
  try {
    const der = bytes(key);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", der));
    if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== pin) return null;
    const publicKey = await crypto.subtle.importKey("spki", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, bytes(signature), payload(release));
    return valid ? release : null;
  } catch {
    return null;
  }
}

export async function stageRelease(
  updater: Pick<CapacitorUpdaterPlugin, "list" | "download" | "next">, release: Release, origin: string,
  manual = false,
): Promise<"ready" | "busy" | "blocked" | "interrupted" | "invalid"> {
  const { native, build, checksum } = release;
  const version = native + "." + build;
  const { bundles } = await updater.list({ raw: true });
  const matches = bundles.filter((b) => b.version === version && b.status !== "deleted");
  if (matches.some((b) => b.status === "downloading" || b.status === "deleting")) return "busy";
  // A failed launch retains its checksum. Only retry an unfinished download on explicit request.
  if (matches.some((b) => b.status === "error" && b.checksum !== "")) return "blocked";
  const pending = matches.find((b) => b.status === "pending");
  if (!pending && matches.some((b) => b.status === "success")) return "blocked";
  if (!pending && matches.length && !manual) return "interrupted";
  const bundle = pending ?? await updater.download({ url: origin + "/" + checksum + ".zip", version, checksum });
  if (bundle.version !== version || bundle.checksum !== checksum || bundle.status !== "pending") return "invalid";
  await updater.next({ id: bundle.id });
  return "ready";
}
