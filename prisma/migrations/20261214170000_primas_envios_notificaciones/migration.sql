ALTER TABLE "conductor_notification" ADD COLUMN "prima_id" UUID;
CREATE INDEX "conductor_notification_prima_id_idx" ON "conductor_notification"("prima_id");
ALTER TABLE "conductor_notification" ADD CONSTRAINT "conductor_notification_prima_id_fkey"
  FOREIGN KEY ("prima_id") REFERENCES "primas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "prima_envio" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "prima_id" UUID NOT NULL,
  "conductor_id" UUID NOT NULL,
  "email_destino" VARCHAR(255) NOT NULL,
  "asunto" VARCHAR(255) NOT NULL,
  "estado" VARCHAR(20) NOT NULL DEFAULT 'ENVIANDO',
  "error" TEXT,
  "proveedor" VARCHAR(40),
  "message_id" VARCHAR(255),
  "enviado_por_id" UUID,
  "enviado_por" VARCHAR(255),
  "enviado_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prima_envio_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prima_envio_prima_id_fkey" FOREIGN KEY ("prima_id") REFERENCES "primas"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "prima_envio_prima_id_created_at_idx" ON "prima_envio"("prima_id", "created_at");
CREATE INDEX "prima_envio_conductor_id_created_at_idx" ON "prima_envio"("conductor_id", "created_at");
CREATE INDEX "prima_envio_estado_idx" ON "prima_envio"("estado");
