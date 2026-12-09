# Shipment operator API

Phase 5B stores one manually recorded shipment per BrandOrder. Carrier codes are
`postal`, `courier`, `pickup` and `other`. Tracking is an identifier of up to
64 ASCII letters, digits and hyphens. The record is operator-entered data.
Packing finalizes shipment metadata. Fulfillment and shipment metadata each have
their own version.

All paths below are relative to `/workspace/brands/:id/orders/:order_id`.

| Method and path | Contract |
| --- | --- |
| GET `/fulfillment` | Fulfillment state and version, return marker, optional shipment record, currently permitted actions and up to 50 newest events with provenance. Requires order read permission. |
| PUT `/shipment` | `carrier`, `tracking`, `expected_version`. Version zero creates the record. New edits are possible in ready or picking. |
| POST `/fulfillment/transitions` | `action`, `expected_version`, `attested: true`. Packing and handover require shipment metadata. Attestation and state changes commit atomically. |
| POST `/fulfillment/legacy-resolution` | Owner only. Expected version zero, variant, reason and UUID of verified evidence. The evidence must match the order, actor, variant and disposition. |
| POST `/recipient-access` | `expected_version`, `confirmed: true`. Writes authorization for this actor and fulfillment version, valid for 10 minutes. |
| GET `/recipient` | Audited read after explicit authorization. Returns recipient name, phone and structured address. |

Mutations require a lowercase UUID in `Idempotency-Key`. A successful shipment
or lifecycle command responds with `applied: true`. Exact retries return
`applied: false` while the caller remains authorized. Conflicting keys and
versions, or unmet fulfillment prerequisites, can return HTTP 409. Brand
membership and order scope are rechecked every time. Owner and members with
Support rights may operate; Editor alone has no recipient or fulfillment access.

Recipient reads are restricted to ready and picking, with current financial
eligibility, a delivery snapshot and matching allocations. Audit rows contain
actor, order, version and time. Responses use `Cache-Control: no-store`. The
current sandbox payment integration keeps shipment writes and recipient disclosure
disabled in the running application. Positive QA uses synthetic data via a
private Go test fixture.

Verified historical disposition has a separate provenance and immutable evidence
record. The application cannot create these records through the operator API.
A trusted ingestion and verification procedure must be established before
operators can use this workflow outside QA. Unknown or mismatched evidence
leaves the obligation unresolved and the inventory activation guard in place.

Suspension blocks new preparation and handover. The core permits recording
delivery, exceptions, full physical receipt of returns and eligible cancellations
for existing obligations. A financial refund alone does not replenish physical
stock. Cancellation skips released obligations, releases eligible outstanding
allocations and fails atomically on unresolved legacy obligations.

## Trusted intake for historical evidence

Use this procedure in isolated QA with synthetic records. Live use requires
separate operational approval and a named database principal for each verifier
with limited insert access to the evidence table and the read access needed for
verification. Keep that principal separate from the storefront and API login.

1. Obtain the source directly from the carrier or a controlled business
   archive. Verify issuer, actual physical disposition, time, quantity and
   the mapping to the specific brand order and variant. If the record covers
   several lines, check the evidence against each line separately. Keep the
   original and verification decision in the access-restricted audit archive
   according to the retention policy. Do not copy document content, recipient
   details or URLs into the application database.
2. Compute SHA-256 over the exact archived artifact. Use a fresh UUID and
   bind the record to the current active Owner who will review it. Confirm
   the target is an unresolved, consumed and unreleased legacy reservation
   with matching item quantity and no transactional obligation. The verifier
   must leave ambiguous or contradictory cases unresolved.
3. Insert the verified evidence via a parameterized query under the named
   verifier's login. The database supplies `recorded_by` and `recorded_at`.
   Confirm exactly one row was inserted before sharing its UUID with the Owner.

   Run [the intake query](../scripts/record-fulfillment-evidence.sql) with
   parameters in this order: evidence UUID, BrandOrder ID, Owner ID, variant
   ID, disposition code and lowercase SHA-256 digest.


4. The Owner reviews the archived evidence and confirms the action from the
   order screen. The API revalidates the evidence, ownership and current
   obligation in the resolution transaction. The verifier's intake alone
   cannot change inventory. If the Owner or evidence changes, review the
   case again and create a fresh evidence record for the current Owner.
