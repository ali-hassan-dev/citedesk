import { createHash, randomBytes } from "node:crypto";

// An invite link carries a random secret. We email the secret and store only
// its SHA-256 hash, so a copy of the database can't be used to accept invites.
// The database hashes the same way: encode(sha256(token), 'hex').

/** 32 random bytes, written in URL-safe base64 (43 characters). */
export function createInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

/** Lowercase hex SHA-256 of the token. */
export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Invite tokens are exactly what createInviteToken makes. */
export function looksLikeInviteToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}
