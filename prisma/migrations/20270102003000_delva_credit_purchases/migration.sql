CREATE TABLE "DelvaCreditPurchase" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "packId" TEXT NOT NULL,
  "credits" INTEGER NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "checkoutUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DelvaCreditPurchase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DelvaCreditPurchase_reference_key" ON "DelvaCreditPurchase"("reference");
CREATE INDEX "DelvaCreditPurchase_userId_createdAt_idx" ON "DelvaCreditPurchase"("userId", "createdAt");
CREATE INDEX "DelvaCreditPurchase_status_createdAt_idx" ON "DelvaCreditPurchase"("status", "createdAt");
ALTER TABLE "DelvaCreditPurchase" ADD CONSTRAINT "DelvaCreditPurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
