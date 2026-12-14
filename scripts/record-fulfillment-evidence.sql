INSERT INTO fulfillment_operator_evidence
    (id, brand_order_id, actor_user_id, action, provenance, variant_id, record_digest)
SELECT $1::uuid, bo.id, m.user_id, $5, 'verified_disposition', i.product_variant_id, $6
FROM brand_orders bo
JOIN brand_memberships m ON m.brand_id=bo.brand_id AND m.role='owner' AND m.status='active'
JOIN order_items i ON i.order_id=bo.order_id AND i.brand_id=bo.brand_id
JOIN order_reservations r ON r.order_id=i.order_id AND r.product_variant_id=i.product_variant_id
JOIN orders o ON o.id=bo.order_id
CROSS JOIN deployment_mode mode
WHERE bo.id=$2 AND m.user_id=$3 AND i.product_variant_id=$4 AND mode.singleton
  AND ($5='verified_other_resolution' OR
       ($5='verified_handover' AND NOT (mode.demo OR o.is_demo OR o.payment_sandbox)))
  AND r.quantity=i.quantity AND r.consumed_at IS NOT NULL AND r.released_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM inventory_obligations v WHERE v.order_item_id=i.id)
  AND NOT EXISTS (
      SELECT 1 FROM legacy_fulfillment_resolutions l
      WHERE l.order_id=i.order_id AND l.variant_id=i.product_variant_id
  )
RETURNING id, recorded_by, recorded_at;
