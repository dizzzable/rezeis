-- AlterEnum: add the Cashera payment gateway.
-- Idempotent so a re-run (or a partially-applied deploy) never fails.
ALTER TYPE "PaymentGatewayType" ADD VALUE IF NOT EXISTS 'CASHERA';
