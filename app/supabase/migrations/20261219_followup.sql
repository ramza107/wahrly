-- Follow-up after 20261215_security.sql

drop view if exists public.email_connections_meta;

-- One active store transaction cannot unlock two accounts
create unique index if not exists pro_entitlements_active_tx_uidx
  on public.pro_entitlements (transaction_id)
  where transaction_id is not null and active = true;
