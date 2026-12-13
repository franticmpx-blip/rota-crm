CREATE TABLE "OfferAttachment" ("id" TEXT NOT NULL PRIMARY KEY, "offerId" TEXT NOT NULL, "fileName" TEXT NOT NULL, "storageKey" TEXT NOT NULL, "mimeType" TEXT NOT NULL, "size" INTEGER NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "OfferAttachment_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer" ("id") ON DELETE CASCADE ON UPDATE CASCADE);
CREATE UNIQUE INDEX "OfferAttachment_storageKey_key" ON "OfferAttachment"("storageKey");
CREATE INDEX "OfferAttachment_offerId_createdAt_idx" ON "OfferAttachment"("offerId", "createdAt");
