import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

it("preserves Better Auth tables, indexes and users when the migration runs twice", () => {
  const migration = readFileSync("migrations/0001_better_auth.sql", "utf8");
  const db = new DatabaseSync(":memory:");

  try {
    db.exec(migration);
    db.exec(`
      INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt)
      VALUES ('existing', 'Test', 'test@example.invalid', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `);
    db.exec(migration);

    const objects = db
      .prepare(
        "SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
      )
      .all();

    expect(objects).toEqual([
      { type: "index", name: "account_userId_idx" },
      { type: "index", name: "session_userId_idx" },
      { type: "index", name: "sidequest_subject" },
      { type: "index", name: "sidequest_user" },
      { type: "index", name: "verification_identifier_idx" },
      { type: "table", name: "account" },
      { type: "table", name: "session" },
      { type: "table", name: "user" },
      { type: "table", name: "verification" },
    ]);
    expect(db.prepare("SELECT id FROM user").all()).toEqual([{ id: "existing" }]);
  } finally {
    db.close();
  }
});
