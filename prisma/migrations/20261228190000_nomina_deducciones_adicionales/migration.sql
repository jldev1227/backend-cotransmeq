ALTER TABLE "liquidaciones"
ADD COLUMN IF NOT EXISTS "deducciones_adicionales" JSON;
