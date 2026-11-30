-- Conserva hasta centésimas de día para la nivelación que entra al IBC.
ALTER TABLE "liquidaciones"
  ALTER COLUMN "dias_ajuste_deducciones"
  TYPE DECIMAL(12, 2)
  USING "dias_ajuste_deducciones"::DECIMAL(12, 2);
