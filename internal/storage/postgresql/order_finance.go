package postgresql

// Parent financial facts. Every caller supplies the same orders row as o.
// Capture means an authenticated, timely provider result persisted by settlement.
// None of the refund amounts below are exposed as brand-level amounts.
const orderFinanceJoin = `
 LEFT JOIN LATERAL (
   WITH attempts AS (
     SELECT p.* FROM payment_attempts p WHERE p.order_id=o.id AND p.status<>'canceled'
   ), payment AS (
     SELECT count(*) AS attempts,
       count(*) FILTER(WHERE p.status='succeeded' AND o.status='paid'
         AND p.test=o.payment_sandbox AND p.provider_id<>'' AND p.currency='RUB'
         AND p.amount_kopecks=o.total_kopecks AND p.provider_captured_at=o.paid_at)=1
         AND count(*)=1 AS verified,
       count(*) FILTER(WHERE p.status='late_succeeded' AND p.test=o.payment_sandbox
         AND p.provider_id<>'' AND p.currency='RUB' AND p.amount_kopecks=o.total_kopecks
         AND p.provider_captured_at IS NOT NULL)=1 AND count(*)=1 AS late,
       COALESCE(bool_or(p.status IN ('creating','pending','waiting_for_capture')),false) AS pending
     FROM attempts p
   ), refunds AS (
     SELECT count(*)>0 AS present,
       COALESCE(bool_or(r.status='manual_review' OR
         (r.status IN ('canceled','succeeded') AND COALESCE(r.provider_id,'')='')),false) AS uncertain,
       COALESCE(bool_or(r.status IN ('pending','creating')),false) AS pending,
       COALESCE(bool_or(r.status='canceled'),false) AS canceled,
       COALESCE(sum(r.amount_kopecks) FILTER(WHERE r.status='succeeded' AND r.provider_id<>''),0) AS confirmed
     FROM payment_refunds r JOIN attempts p ON p.id=r.payment_id
   )
   SELECT p.verified, r.present, r.confirmed,
     CASE
       WHEN r.uncertain OR r.confirmed>o.total_kopecks OR p.attempts>1 THEN 'manual_review'
       WHEN r.pending THEN 'refund_pending'
       WHEN (p.verified OR p.late) AND r.confirmed=o.total_kopecks THEN 'refunded'
       WHEN r.canceled THEN 'manual_review'
       WHEN p.verified AND r.confirmed>0 THEN 'partially_refunded'
       WHEN p.verified THEN 'paid'
       WHEN o.status='paid' OR (p.attempts>0 AND NOT p.pending) THEN 'manual_review'
       WHEN p.pending THEN 'pending'
       ELSE 'unpaid'
     END AS state
   FROM payment p CROSS JOIN refunds r
 ) financial ON true
`
