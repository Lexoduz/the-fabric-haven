-- Add is_in_stock to products. Default TRUE preserves existing rows.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'products'
      AND column_name = 'is_in_stock'
  ) THEN
    ALTER TABLE public.products
      ADD COLUMN is_in_stock BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;