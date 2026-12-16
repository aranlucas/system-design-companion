import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1.ts";
import { SQLiteStatement } from "./sqlite-statement.ts";
import { d1Adapter } from "./d1-adapter.ts";
import { makeEnv } from "./fakes.ts";

const secret = "test-only-long-secret-for-session-signatures";
const migration = readFileSync("migrations/0001_better_auth.sql", "utf8");

export function sessionCookie(sub = "1") {
  const signature = createHmac("sha256", secret).update(sub).digest("base64");

  return `__Secure-better-auth.session_token=${encodeURIComponent(sub + "." + signature)}`;
}

// Real Better Auth tables alongside the inspectable diagram fake.
export function browserEnv(database?: SQLiteD1) {
  const fixture = makeEnv();
  const { db, env } = fixture;
  const auth = database ?? new SQLiteD1();
  auth.sql.exec(migration);
  const subjects = ["1", "2", "123", "456"];

  for (const sub of subjects) {
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 3600000).toISOString();
    auth.sql
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,0,?,?)",
      )
      .run(sub, sub, sub + "@example.test", now, now);
    auth.sql
      .prepare(
        "INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) VALUES(?,?,'sidequest',?,?,?)",
      )
      .run(sub, sub, sub, now, now);
    auth.sql
      .prepare(
        "INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
      )
      .run(sub, sub, sub, expires, now, now);
  }

  env.AUTH_ALLOWED_SUBS = subjects.join(",");
  env.BETTER_AUTH_SECRET = secret;
  env.AUTH_CLIENT_ID = "test-client";
  env.AUTH_CLIENT_SECRET = "test-secret";
  env.DB = database
    ? d1Adapter(database)
    : d1Adapter({
        prepare(query: string) {
          return /"(user|session|account|verification)"|FROM account |sqlite_master|pragma/i.test(
            query,
          )
            ? auth.prepare(query)
            : db.prepare(query);
        },
        batch(statements) {
          if (statements.every((statement) => statement instanceof SQLiteStatement)) {
            return auth.batch(statements);
          }

          return db.batch(statements);
        },
      });

  return fixture;
}
