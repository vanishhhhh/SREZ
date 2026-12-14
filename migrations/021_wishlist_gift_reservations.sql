CREATE TABLE wishlist_gift_reservations (
    item_id BIGINT PRIMARY KEY REFERENCES wishlist_items(id) ON DELETE CASCADE,
    reserved_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX wishlist_gift_reservations_user ON wishlist_gift_reservations(reserved_by);

-- A changed selection invalidates the gift, including a variant removed from the catalog.
CREATE FUNCTION clear_changed_wishlist_gift() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM wishlist_gift_reservations WHERE item_id=NEW.id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER clear_changed_wishlist_gift
    AFTER UPDATE OF product_variant_id ON wishlist_items
    FOR EACH ROW WHEN (OLD.product_variant_id IS DISTINCT FROM NEW.product_variant_id)
    EXECUTE FUNCTION clear_changed_wishlist_gift();
