// CDP facilitator auth: EdDSA (Ed25519) JWT per request, key + secret from env.
import crypto from "node:crypto";

const KEY_ID = process.env.CDP_API_KEY_ID || "";
const SECRET = process.env.CDP_API_KEY_SECRET || "";
const HOST = "api.cdp.coinbase.com";

// base64 secret -> 64 raw bytes (32-byte seed || 32-byte public key)
function privateKey() {
  const raw = Buffer.from(SECRET, "base64");
  const seed = raw.subarray(0, 32);
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  return crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
}

const b64u = (b) => Buffer.from(b).toString("base64url");

export function cdpJwt(method, path) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "EdDSA", kid: KEY_ID, nonce: crypto.randomBytes(16).toString("hex") };
  const payload = {
    sub: KEY_ID,
    iss: "cdp",
    aud: "cdp_service",
    nbf: now,
    exp: now + 120,
    uri: `${method} ${HOST}${path}`,
  };
  const body = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const sig = crypto.sign(null, Buffer.from(body), privateKey());
  return `${body}.${b64u(sig)}`;
}

// HTTPFacilitatorClient hook: returns headers keyed by operation, fresh JWTs per call
export const createAuthHeaders = async () => ({
  supported: { Authorization: `Bearer ${cdpJwt("GET", "/platform/v2/x402/supported")}` },
  verify: { Authorization: `Bearer ${cdpJwt("POST", "/platform/v2/x402/verify")}` },
  settle: { Authorization: `Bearer ${cdpJwt("POST", "/platform/v2/x402/settle")}` },
});
