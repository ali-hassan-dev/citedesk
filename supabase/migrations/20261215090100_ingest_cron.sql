-- Stage 2: the safety net for ingestion.
--
-- The web app rings the ingest service's doorbell right after an upload. If
-- that ring is lost (the service was deploying, the request timed out), the
-- job still sits in public.ingestion_jobs. Once a minute, Supabase Cron runs
-- private.ring_ingest_if_due(): it checks in SQL whether anything is waiting,
-- and only then calls the service's POST /v1/sweep with a signed request.
-- When nothing is due, nothing is called.
--
-- The service address and signing secret live in Supabase Vault (secrets
-- "ingest_service_url" and "ingest_signing_secret"). If they aren't set, the
-- function quietly does nothing. Only the signature headers leave the
-- database, never the secret: pending pg_net requests are stored in a table.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault;

-- Standard Webhooks signing (https://www.standardwebhooks.com), the same
-- scheme the web app and the Python service use through their official
-- libraries. Pure function, so pgTAP can check it against shared test vectors.
--   signed content: "{msg_id}.{timestamp}.{body}"
--   key:            the secret without its "whsec_" prefix, base64-decoded
--   signature:      "v1," + base64(HMAC-SHA256(key, signed content))
create function private.standard_webhook_headers(
  p_msg_id text,
  p_timestamp bigint,
  p_body text,
  p_secret text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'webhook-id', p_msg_id,
    'webhook-timestamp', p_timestamp::text,
    'webhook-signature', 'v1,' || encode(
      extensions.hmac(
        convert_to(p_msg_id || '.' || p_timestamp::text || '.' || p_body, 'UTF8'),
        decode(case when p_secret like 'whsec\_%' then substr(p_secret, 7) else p_secret end, 'base64'),
        'sha256'
      ),
      'base64'
    )
  );
$$;

revoke all on function private.standard_webhook_headers(text, bigint, text, text) from public, anon, authenticated;

-- True when the sweep has something to do.
create function private.ingest_work_is_due()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
      select 1 from public.ingestion_jobs as j
      where j.status = 'queued' and j.run_after <= now()
    )
    or exists (
      select 1 from public.ingestion_jobs as j
      where j.status = 'processing' and j.locked_until < now()
    )
    or exists (select 1 from private.storage_cleanup)
    or exists (
      select 1 from public.documents as d
      where d.status = 'uploading' and d.created_at < now() - interval '2 hours'
    );
$$;

revoke all on function private.ingest_work_is_due() from public, anon, authenticated;

-- Called by Cron every minute. Returns the pg_net request id, or null when
-- nothing was sent (nothing due, or the Vault secrets aren't set).
create function private.ring_ingest_if_due()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_body jsonb := '{}'::jsonb;
  v_msg_id text;
  v_timestamp bigint;
  v_headers jsonb;
begin
  if not private.ingest_work_is_due() then
    return null;
  end if;

  select s.decrypted_secret into v_url
  from vault.decrypted_secrets as s
  where s.name = 'ingest_service_url';

  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets as s
  where s.name = 'ingest_signing_secret';

  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return null;
  end if;

  v_msg_id := 'msg_sweep_' || replace(gen_random_uuid()::text, '-', '');
  v_timestamp := extract(epoch from now())::bigint;
  v_headers := private.standard_webhook_headers(v_msg_id, v_timestamp, v_body::text, v_secret)
    || jsonb_build_object('content-type', 'application/json');

  return net.http_post(
    url := rtrim(v_url, '/') || '/v1/sweep',
    body := v_body,
    headers := v_headers,
    -- pg_net gives up after 2 seconds by default; the sweep may take up to 50.
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function private.ring_ingest_if_due() from public, anon, authenticated;

select cron.schedule('ingest-sweep', '* * * * *', 'select private.ring_ingest_if_due()');
