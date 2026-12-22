// Read the latest control order. Never create an attempt or print provider IDs.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";

const docker = (...args) =>
  execFileSync("docker", ["--context", "desktop-linux", ...args], {
    encoding: "utf8",
  }).trim();
const project = "srez-platform-provider-qa";
assert.equal(
  docker(
    "context",
    "inspect",
    "desktop-linux",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ),
  "npipe:////./pipe/dockerDesktopLinuxEngine",
);
assert.equal(docker("port", project + "-frontend-1", "8080"), "127.0.0.1:5187");
const evidence = () =>
  JSON.parse(
    docker(
      "exec",
      project + "-db-1",
      "psql",
      "-XAt",
      "-U",
      "srez",
      "-d",
      "srez_payments_sandbox",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `
 SELECT json_build_object('id',o.id,'status',o.status,'attempt',p.status,'currency',p.currency,
 'origin',p.origin,'test',p.test,'amount',p.amount_kopecks,'capture',p.provider_captured_at,
 'reference',p.provider_id,'successes',(SELECT count(*) FROM payment_attempts WHERE status='succeeded'),
 'operations',(SELECT count(*) FROM payment_operations WHERE operation='succeeded'))
 FROM orders o LEFT JOIN payment_attempts p ON p.order_id=o.id
 WHERE current_setting('cluster_name')='srez_platform_provider_qa' AND o.payment_sandbox
 AND o.user_id=6 AND o.total_kopecks=3000000 AND o.id=(SELECT max(id) FROM orders)
 ORDER BY p.created_at DESC LIMIT 1`,
    ),
  );
const seed = readFileSync(
  new URL("../../.env.platform-provider", import.meta.url),
  "utf8",
).match(/^QA02_LOGIN_SEED=([0-9A-F]{64})\r?$/m)?.[1];
assert.ok(seed);
const identifier = "qa02_admin";
const password = createHmac("sha256", Buffer.from(seed, "hex"))
  .update(identifier)
  .digest("hex")
  .toUpperCase();
let token;
async function request(path, body) {
  const result = await fetch("http://127.0.0.1:5187/api/" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    body: JSON.stringify(body),
    headers: {
      Origin: "http://localhost:5187",
      "Content-Type": "application/json",
      ...(token && !body ? { Authorization: "Bearer " + token } : {}),
    },
  });
  assert.equal(result.status, 200, path);
  if (path !== "payments/yookassa/webhook") return result.json();
}
token = (await request("auth/login", { identifier, password })).access_token;
assert.ok(token);
const before = evidence();
const order = await request("admin/orders/" + before.id);
assert.deepEqual(
  order.brand_orders.map((b) => [
    b.brand_id,
    b.items.length,
    b.items[0].unit_price_kopecks,
    b.total_kopecks,
  ]),
  [1, 2, 3].map((n) => [n, 1, String(n * 500000), String(n * 500000)]),
);
assert.equal(order.total_kopecks, "3000000");
const summary = await request("admin/dashboard");
assert.equal(summary.simulated_payments, 0);
assert.equal(summary.simulated_turnover_kopecks, "0");
console.log({
  order: before.id,
  lifecycle: before.status,
  attempt: before.attempt,
  brands: 3,
  kopecks: order.total_kopecks,
  verified_at: order.verified_at ?? null,
  captures: summary.confirmed_test_payments,
  turnover: summary.test_turnover_kopecks,
});
if (before.attempt !== "succeeded") {
  assert.equal(order.capture_verified, false);
  assert.equal(summary.confirmed_test_payments, 0);
  assert.equal(summary.test_turnover_kopecks, "0");
  console.log("OPEN: no verified sandbox capture");
  process.exitCode = 2;
} else {
  assert.ok(
    before.reference &&
      before.test &&
      before.origin === "yookassa_test" &&
      before.currency === "RUB" &&
      before.amount === 3000000,
  );
  assert.equal(before.successes, 1);
  assert.equal(before.operations, 1);
  assert.equal(order.payment_basis, "test_capture");
  assert.ok(
    order.capture_verified &&
      order.verified_at &&
      new Date(order.verified_at).getTime() ===
        new Date(before.capture).getTime(),
  );
  assert.equal(summary.confirmed_test_payments, 1);
  assert.equal(summary.test_turnover_kopecks, "3000000");
  for (let i = 0; i < 2; i++)
    await request("payments/yookassa/webhook", {
      type: "notification",
      event: "payment.succeeded",
      object: { id: before.reference },
    });
  const after = evidence();
  assert.ok(
    after.reference === before.reference &&
      after.successes === 1 &&
      after.operations === 1,
  );
  assert.deepEqual(await request("admin/dashboard"), summary);
  console.log(
    "PASS: one sandbox capture, two duplicate local notifications, unchanged turnover",
  );
}
