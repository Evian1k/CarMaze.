-- CreateTable
CREATE TABLE "SpotlightPackage" (
    "code" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slots" INTEGER NOT NULL,
    "priceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'KES',
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortRank" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SpotlightCampaign" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "refCode" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "ctaLabel" TEXT NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "mediaKind" TEXT NOT NULL,
    "mediaUrl" TEXT NOT NULL,
    "posterUrl" TEXT,
    "durationMs" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "reviewedById" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" DATETIME,
    "submittedAt" DATETIME,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "packageCode" TEXT,
    "slotsTotal" INTEGER NOT NULL DEFAULT 0,
    "slotsUsed" INTEGER NOT NULL DEFAULT 0,
    "slotsRemaining" INTEGER NOT NULL DEFAULT 0,
    "paymentStatus" TEXT NOT NULL DEFAULT 'UNPAID',
    "invoiceId" TEXT,
    "compGranted" BOOLEAN NOT NULL DEFAULT false,
    "scheduledStartsAt" DATETIME,
    "lastShownAt" DATETIME,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpotlightCampaign_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SpotlightSlot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "startsAt" DATETIME NOT NULL,
    "endsAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpotlightSlot_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "SpotlightCampaign" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SpotlightSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'singleton',
    "slotMinutes" INTEGER NOT NULL DEFAULT 30,
    "rotationEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "SpotlightCampaign_refCode_key" ON "SpotlightCampaign"("refCode");

-- CreateIndex
CREATE INDEX "SpotlightCampaign_orgId_idx" ON "SpotlightCampaign"("orgId");

-- CreateIndex
CREATE INDEX "SpotlightCampaign_status_idx" ON "SpotlightCampaign"("status");

-- CreateIndex
CREATE INDEX "SpotlightCampaign_status_slotsRemaining_idx" ON "SpotlightCampaign"("status", "slotsRemaining");

-- CreateIndex
CREATE INDEX "SpotlightSlot_startsAt_endsAt_idx" ON "SpotlightSlot"("startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "SpotlightSlot_campaignId_idx" ON "SpotlightSlot"("campaignId");

-- CreateIndex
CREATE INDEX "SpotlightSlot_orgId_idx" ON "SpotlightSlot"("orgId");
