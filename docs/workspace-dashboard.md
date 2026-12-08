# Workspace dashboard

`GET /workspace/brands/:id/dashboard` requires a current active membership.
The authorization and query run within the brand management transaction. The
response uses `Cache-Control: no-store`. Unavailable permission sections are
omitted entirely. The endpoint returns aggregates without recipient or
provider identifiers.

| Section | Required permission | Definition |
| --- | --- | --- |
| Finance | `finance.read` | Commercial metrics are unavailable under the sandbox-only schema. Demo counts include either permanent order marker, `is_demo` or `payment_sandbox`. A confirmed demo purchase requires one successful test capture with provider ID, matching amount, currency and confirmed capture time on the paid order. Gross sums the historical line subtotals for this brand only. Refund counts identify BrandOrders with any parent refund attempt, including uncertain or canceled attempts. Refund amounts and net sales are unavailable without an allocation model. |
| Catalog | `products.manage` | Current product counts by publication state. |
| Inventory | `inventory.read` | Current variant counts. Availability comes from the active inventory balance or the legacy catalog quantity when no balance is active. Low stock means 1–5 available units. Zero availability and variants without active inventory have separate counts. |
| Fulfillment | `orders.fulfill` | Current recorded fulfillment state for each BrandOrder in the selected cohort. Ready means awaiting picking. Missing fulfillment records have not entered operational workload. Demo/sandbox and synthetic rows are separate from ordinary operational rows. |

Both dates use UTC calendar days. Provide both `from` (inclusive) and `until`
(exclusive) in YYYY-MM-DD or omit both for the last 30 UTC calendar days,
including today. The maximum is 90 days. Finance and workload use BrandOrder
creation time. Payment and fulfillment states are observed at query time,
so a historical cohort may change as orders progress. Catalog and inventory
show current snapshots regardless of the period. Trend data includes days
with orders. Gross amounts are decimal strings in kopecks.

## Phase 8 backlog

- Recover uncertain fulfillment mutations after reload with the original
  command and key.
- Explicitly clear recipient details when eligibility or fulfillment version
  changes independently of a user action.
- Complete visual exploration, screenshots, responsive acceptance and
  cross-browser verification.
