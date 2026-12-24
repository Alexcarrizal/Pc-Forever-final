import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const RULES_PATH = path.resolve(process.cwd(), "firestore.rules");
const BLUEPRINT_PATH = path.resolve(process.cwd(), "firebase-blueprint.json");

const rulesSource = fs.readFileSync(RULES_PATH, "utf8");
const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, "utf8")) as {
  firestore: Record<string, { schema: { $ref: string }; description: string }>;
};

test("firestore.rules declares rules_version 2 and default-deny safety net", () => {
  assert.match(rulesSource, /rules_version\s*=\s*'2';/);
  assert.match(rulesSource, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test("every collection declared in firebase-blueprint.json has an explicit match block", () => {
  for (const collectionPath of Object.keys(blueprint.firestore)) {
    const escaped = collectionPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(
      rulesSource,
      new RegExp(`match\\s+${escaped}\\s*\\{`),
      `Missing match block for ${collectionPath}`,
    );
  }
});

test("Dirty Dozen #1: isAdmin mandates verified email to defeat email spoofing", () => {
  assert.match(rulesSource, /function isVerifiedUser\(\)\s*\{\s*return isSignedIn\(\) && request\.auth\.token\.email_verified == true;\s*\}/);
  assert.match(rulesSource, /function isAdmin\(\)\s*\{\s*return isVerifiedUser\(\)/);
});

test("Dirty Dozen #2 & #3: self-admin escalation and profile shadow fields are blocked", () => {
  assert.match(rulesSource, /match \/admins\/\{userId\}[\s\S]*allow create:[\s\S]*isAdmin\(\);/);
  assert.match(rulesSource, /function isValidProfile\(data, userId\)[\s\S]*data\.keys\(\)\.hasOnly\(\['id', 'full_name', 'email', 'avatar_url', 'created_at', 'updated_at'\]\)/);
});

test("Dirty Dozen #4, #5, #6: PII isolation on profiles and strict ownership on orders", () => {
  assert.match(rulesSource, /match \/profiles\/\{userId\}[\s\S]*allow get: if isSignedIn\(\) && isValidId\(userId\) && \(isOwner\(userId\) \|\| isAdmin\(\)\);/);
  assert.match(rulesSource, /match \/profiles\/\{userId\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rulesSource, /match \/orders\/\{orderId\}[\s\S]*allow list: if isSignedIn\(\) && \(existing\(\)\.user_id == request\.auth\.uid \|\| isAdmin\(\)\);/);
});

test("Dirty Dozen #7 & #8: private pricing is strictly admin-only and inactive products are hidden from public", () => {
  assert.match(rulesSource, /match \/product_pricing\/\{productId\}[\s\S]*allow get: if isSignedIn\(\) && isValidId\(productId\) && isAdmin\(\);/);
  assert.match(rulesSource, /match \/product_pricing\/\{productId\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rulesSource, /match \/products\/\{productId\}[\s\S]*allow list: if existing\(\)\.is_active == true \|\| isAdmin\(\);/);
});

test("Dirty Dozen #9, #10, #11, #12: strict server timestamps, immutable fields, path ID hardening, and size limits", () => {
  assert.match(rulesSource, /incoming\(\)\.created_at == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.updated_at == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.created_at == existing\(\)\.created_at/);
  assert.match(rulesSource, /function isValidId\(id\)\s*\{\s*return id is string && id\.size\(\) >= 1 && id\.size\(\) <= 128 && id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\);\s*\}/);
  assert.match(rulesSource, /isOptionalString\(data, 'full_name', 100\)/);
});


test("product slug redirects are publicly readable by exact slug and admin-write-only", () => {
  assert.match(rulesSource, /match \/product_slug_redirects\/\{slug\}[\s\S]*allow get: if isValidSlug\(slug\);/);
  assert.match(rulesSource, /match \/product_slug_redirects\/\{slug\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rulesSource, /match \/product_slug_redirects\/\{slug\}[\s\S]*allow create: if isAdmin\(\)/);
  assert.match(rulesSource, /match \/product_slug_redirects\/\{slug\}[\s\S]*request\.resource\.data\.keys\(\)\.hasOnly\(\['product_id', 'created_at', 'updated_at'\]\)/);
  assert.match(rulesSource, /match \/product_slug_redirects\/\{slug\}[\s\S]*allow delete: if isAdmin\(\)/);
});
