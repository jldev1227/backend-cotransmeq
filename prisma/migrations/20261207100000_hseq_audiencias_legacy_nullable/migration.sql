-- Keep records created through legacy public routes without a restricted audience.
ALTER TABLE "encuesta" ALTER COLUMN "audiencia" DROP DEFAULT;
ALTER TABLE "encuesta" ALTER COLUMN "audiencia" DROP NOT NULL;

ALTER TABLE "formularios_asistencia" ALTER COLUMN "audiencia" DROP DEFAULT;
ALTER TABLE "formularios_asistencia" ALTER COLUMN "audiencia" DROP NOT NULL;

ALTER TABLE "Evaluacion" ALTER COLUMN "audiencia" DROP DEFAULT;
ALTER TABLE "Evaluacion" ALTER COLUMN "audiencia" DROP NOT NULL;
