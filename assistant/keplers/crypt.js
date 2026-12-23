// How two Keplers trust each other: a pairing makes a key only the two know (X25519), with a number both owners' pages
// show — someone in between would have to show two different ones —, and each line between them is encrypted with keys
// of its own made from it (AES-256-GCM). Being able to read the other's first message is the proof of who it is.
import crypto from "node:crypto";

export const sha256 = (...parts) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("base64");
const derive = (secret, salt, what, bytes = 32) => Buffer.from(crypto.hkdfSync("sha256", secret, salt, `kepler ${what}`, bytes));
export const nonce = () => crypto.randomBytes(16).toString("base64");

// One side's half of a pairing. a, b: { id, pub } of who asked and who was asked, the same on both sides.
export function pairHalf() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  return {
    pub: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    agree(theirs, a, b) {
      const other = crypto.createPublicKey({ key: Buffer.from(theirs, "base64"), format: "der", type: "spki" });
      if (other.asymmetricKeyType !== "x25519") throw new Error("not a key for pairing");
      const secret = crypto.diffieHellman({ privateKey, publicKey: other }), salt = sha256(a.id, a.pub, b.id, b.pub);
      const n = derive(secret, salt, "pair number", 6).readUIntBE(0, 6) % 1_000_000;
      return { key: derive(secret, salt, "pair key"), code: String(n).padStart(6, "0") };
    },
  };
}
// The owner's yes on one side, which only the holder of the key can say.
export const yesOf = (key, id) => crypto.createHmac("sha256", key).update(`yes ${id}`).digest("base64");
export const sameText = (a, b) => { const h = (s) => crypto.createHash("sha256").update(s).digest(); return typeof a === "string" && typeof b === "string" && crypto.timingSafeEqual(h(a), h(b)); };

// One direction of a line: messages sealed or opened strictly in order, so none can be left out, repeated or swapped.
// dialer: the id of who opened the line: two lines whose nonces somebody in between made the same still have keys of their
// own; from: the id of who sends in this direction.
export function sealed(key, { dialer, nonces }, from) {
  const k = derive(key, sha256(dialer, ...nonces), `line from ${from}`);
  let n = 0n;
  const iv = () => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n++, 4); return b; };
  return {
    seal(text) {
      const c = crypto.createCipheriv("aes-256-gcm", k, iv());
      return Buffer.concat([c.update(text, "utf8"), c.final(), c.getAuthTag()]);
    },
    open(buf) {
      if (buf.length < 16) throw new Error("cut short");
      const d = crypto.createDecipheriv("aes-256-gcm", k, iv(), { authTagLength: 16 });
      d.setAuthTag(buf.subarray(buf.length - 16));
      return Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString("utf8");
    },
  };
}
