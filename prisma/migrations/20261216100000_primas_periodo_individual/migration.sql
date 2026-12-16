ALTER TABLE "primas"
  ADD COLUMN "fecha_inicio_periodo" DATE,
  ADD COLUMN "fecha_fin_periodo" DATE;

-- Reconstruye el inicio individual a partir de los días ya guardados,
-- usando meses laborales de 30 días e incluyendo el primer día.
WITH seriales AS (
  SELECT
    id,
    anio,
    mes AS mes_fin,
    (anio * 360 + (mes - 1) * 30 + 29 - (tiempo_trabajado_dias - 1)) AS inicio_serial
  FROM "primas"
  WHERE mes IN (6, 12)
    AND tiempo_trabajado_dias BETWEEN 1 AND 180
    AND fecha_inicio_periodo IS NULL
    AND fecha_fin_periodo IS NULL
), periodos AS (
  SELECT
    seriales.*,
    (inicio_serial / 360)::int AS anio_inicio,
    ((inicio_serial % 360) / 30 + 1)::int AS mes_inicio,
    (inicio_serial % 30 + 1)::int AS dia_inicio
  FROM seriales
  WHERE ((inicio_serial % 360) / 30 + 1) <> 2
     OR (inicio_serial % 30 + 1) <= CASE
       WHEN ((inicio_serial / 360)::int % 400 = 0)
         OR (((inicio_serial / 360)::int % 4 = 0) AND ((inicio_serial / 360)::int % 100 <> 0))
       THEN 29 ELSE 28 END
)
UPDATE "primas" AS prima
SET
  fecha_inicio_periodo = make_date(
    periodos.anio_inicio,
    periodos.mes_inicio,
    periodos.dia_inicio
  ),
  fecha_fin_periodo = make_date(periodos.anio, periodos.mes_fin, 30)
FROM periodos
WHERE prima.id = periodos.id;
