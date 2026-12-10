export type ImportChoice = { item: number; price?: string; category?: string };
type SourcePrice = { state: string; minor?: string };
export type ImportItem = {
  state: 'ready' | 'warning' | 'error' | 'imported';
  needs_price: boolean;
  price?: string;
  issues: { code: string; severity: 'warning' | 'error'; row?: number; field?: string }[];
  product: {
    id: string;
    name: string;
    description: string;
    currency: string;
    category: string;
    existing_id?: number;
    source_row?: number;
    variants: {
      id: string;
      color: string;
      size: string;
      sku: string;
      archived: boolean;
      price: SourcePrice;
    }[];
  };
};
export type ImportResult = {
  item: number;
  name: string;
  state: 'queued' | 'created' | 'imported' | 'rejected' | 'excluded';
  code?: string;
  product_id?: number;
  source_row?: number;
};
export type ImportJob = {
  state: 'queued' | 'running' | 'completed' | 'cancelled';
  total: number;
  done: number;
  results?: ImportResult[];
};
export type ImportSession = {
  id: number;
  revision: string;
  expires_at: string;
  preview?: { items: ImportItem[]; next?: string };
  selection?: ImportChoice[];
  job?: ImportJob;
};
export type ImportClient = {
  preview(after: string): Promise<ImportSession>;
  session(id: number, signal: AbortSignal): Promise<ImportSession>;
  select(id: number, revision: string, items: ImportChoice[]): Promise<ImportSession>;
  confirm(id: number, revision: string): Promise<ImportSession>;
};
