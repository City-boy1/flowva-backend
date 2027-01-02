-- Persistent DELVA workspace, generation ownership and auditable credits.
CREATE TABLE "DelvaEditorProject" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "thumbnail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DelvaEditorProject_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DelvaEditorProject_userId_updatedAt_idx" ON "DelvaEditorProject"("userId", "updatedAt");
ALTER TABLE "DelvaEditorProject" ADD CONSTRAINT "DelvaEditorProject_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DelvaCreditAccount" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "balance" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DelvaCreditAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DelvaCreditAccount_userId_key" ON "DelvaCreditAccount"("userId");
CREATE INDEX "DelvaCreditAccount_balance_idx" ON "DelvaCreditAccount"("balance");
ALTER TABLE "DelvaCreditAccount" ADD CONSTRAINT "DelvaCreditAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DelvaCreditLedger" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "delta" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "reference" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DelvaCreditLedger_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DelvaCreditLedger_reference_key" ON "DelvaCreditLedger"("reference");
CREATE INDEX "DelvaCreditLedger_userId_createdAt_idx" ON "DelvaCreditLedger"("userId", "createdAt");
CREATE INDEX "DelvaCreditLedger_accountId_createdAt_idx" ON "DelvaCreditLedger"("accountId", "createdAt");
ALTER TABLE "DelvaCreditLedger" ADD CONSTRAINT "DelvaCreditLedger_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DelvaCreditLedger" ADD CONSTRAINT "DelvaCreditLedger_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "DelvaCreditAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DelvaGenerationJob" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "promptId" TEXT,
  "mode" TEXT NOT NULL,
  "style" TEXT NOT NULL,
  "prompt" TEXT NOT NULL,
  "duration" TEXT NOT NULL,
  "aspectRatio" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SUBMITTING',
  "costCredits" INTEGER NOT NULL,
  "settings" JSONB,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DelvaGenerationJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DelvaGenerationJob_requestKey_key" ON "DelvaGenerationJob"("requestKey");
CREATE UNIQUE INDEX "DelvaGenerationJob_promptId_key" ON "DelvaGenerationJob"("promptId");
CREATE INDEX "DelvaGenerationJob_userId_createdAt_idx" ON "DelvaGenerationJob"("userId", "createdAt");
CREATE INDEX "DelvaGenerationJob_status_createdAt_idx" ON "DelvaGenerationJob"("status", "createdAt");
ALTER TABLE "DelvaGenerationJob" ADD CONSTRAINT "DelvaGenerationJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DelvaChat" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DelvaChat_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DelvaChat_userId_updatedAt_idx" ON "DelvaChat"("userId", "updatedAt");
ALTER TABLE "DelvaChat" ADD CONSTRAINT "DelvaChat_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DelvaChatMessage" (
  "id" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "actions" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DelvaChatMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DelvaChatMessage_chatId_createdAt_idx" ON "DelvaChatMessage"("chatId", "createdAt");
ALTER TABLE "DelvaChatMessage" ADD CONSTRAINT "DelvaChatMessage_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "DelvaChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;
