begin;

-- Only live, unrevoked credentials keep working without a date limit.
-- PostgreSQL's positive infinity preserves the broker's existing expiry checks,
-- so older revoked/expired credentials never become valid again.
alter table supreme_private.api_credentials alter column expires_at set default 'infinity'::timestamptz;
update supreme_private.api_credentials set expires_at='infinity'::timestamptz
  where expires_at>now() and expires_at<'infinity'::timestamptz and revoked_at is null;

commit;
