import type { ProductCard } from '../../lib/types';
export interface Favorite {
  product_id: number;
  product: ProductCard | null;
}
export interface CartProduct {
  product_id: number;
  brand_id: number;
  name: string;
  preview_image_url: string;
  color: string;
  size: string;
  unit_price_kopecks: number | string;
}
export interface CartLine {
  id: number;
  product_variant_id: number | null;
  quantity: number;
  product: CartProduct | null;
  availability: 'available' | 'insufficient_stock' | 'unavailable';
  subtotal_kopecks: number | string;
}
export interface Cart extends Totals {
  quote_token?: string;
  block?: string;
  promocodes?: Selection[];
  items: CartLine[];
  total_kopecks: number | string;
}
export interface OrderLine {
  image_url?: string;
  product_variant_id: number;
  product_id: number;
  brand_id: number;
  product_name: string;
  color: string;
  size: string;
  quantity: number;
  unit_price_kopecks: number | string;
  subtotal_kopecks: number | string;
}
export interface Order extends Totals {
  id: number;
  status: 'unpaid' | 'cancelled' | 'expired' | 'paid';
  total_kopecks: number | string;
  created_at: string;
  cancel_before: string;
  cancelled_at: string | null;
  expired_at: string | null;
  items: OrderLine[];
}
export interface OrderPayment {
  enabled: boolean;
  test: boolean;
  can_pay: boolean;
  status: string;
  confirmation_url?: string;
  refunded_kopecks: number;
  refund_pending: boolean;
  refund_failed: boolean;
}
import type { Pricing } from '../../lib/pricing';
export type Selection = Pricing & {
  id: number;
  brand_id: number;
  brand_name?: string;
  reason: string;
  code: string;
};
interface Totals extends Partial<Pricing> {
  brands?: Record<string, Pricing>;
}
