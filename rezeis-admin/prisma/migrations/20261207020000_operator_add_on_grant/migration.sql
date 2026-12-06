-- An operator grants an add-on to a subscriber from the user card (completeness
-- panel-commerce C3). The entitlement ledger requires a source transaction for
-- every add-on (`add_on_entitlements.source_transaction_id` is NOT NULL), and
-- none of the existing gateway types is honest for a grant: every one is a
-- provider or the partner wallet. The grant's row is amount 0, COMPLETED at
-- once, and never routed to a provider.
--
-- ADD VALUE only appends; no existing row changes.

ALTER TYPE "PaymentGatewayType" ADD VALUE IF NOT EXISTS 'OPERATOR_GRANT';
