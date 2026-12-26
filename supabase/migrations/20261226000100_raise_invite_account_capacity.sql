-- Approved Supreme registration capacity. Keep the existing invite-only hook,
-- Auth insertion trigger, registered counter, roles, and invitation rules intact.
update supreme_private.account_capacity
set account_limit = 1000
where singleton and account_limit = 10;
