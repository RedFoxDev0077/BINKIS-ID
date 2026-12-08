-- The Binkicoin a figure earns when its owner registers it.
--
-- An outbox, written inside the claim transaction and delivered after it
-- commits, so a slow or unreachable store can never fail a claim and a claim
-- can never quietly fail to owe its point.

CREATE TABLE "loyalty_awards" (
    "id" UUID NOT NULL,
    "piece_id" UUID NOT NULL,
    "serial" TEXT NOT NULL,
    "collector_id" UUID NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 1,
    "delivered_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_awards_pkey" PRIMARY KEY ("id")
);

-- One figure, one point, forever. Two racing claims insert one row between
-- them and a retry inserts nothing.
CREATE UNIQUE INDEX "loyalty_awards_piece_id_key" ON "loyalty_awards"("piece_id");

-- Undelivered first, oldest first: the query the flusher runs.
CREATE INDEX "loyalty_awards_delivered_at_created_at_idx" ON "loyalty_awards"("delivered_at", "created_at");

ALTER TABLE "loyalty_awards" ADD CONSTRAINT "loyalty_awards_piece_id_fkey"
    FOREIGN KEY ("piece_id") REFERENCES "pieces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "loyalty_awards" ADD CONSTRAINT "loyalty_awards_collector_id_fkey"
    FOREIGN KEY ("collector_id") REFERENCES "collector_ids"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
