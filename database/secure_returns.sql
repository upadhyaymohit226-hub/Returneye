-- One-time database setup/upgrade.
-- This intentionally deletes all existing return rows to start fresh.
-- Run only after enabling the Neon Data API and Neon Auth on this branch.
BEGIN;

CREATE TABLE IF NOT EXISTS public.returns (
  id bigserial PRIMARY KEY,
  tracking_number text NOT NULL,
  condition text,
  issue text,
  claim_raised boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.returns DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.returns NO FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  existing_policy record;
BEGIN
  FOR existing_policy IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'returns'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.returns', existing_policy.policyname);
  END LOOP;
END
$$;

DELETE FROM public.returns;

ALTER TABLE public.returns
  ADD COLUMN IF NOT EXISTS user_id text;

-- Keep detail columns nullable so the currently deployed two-step client remains usable during rollout.
ALTER TABLE public.returns
  ALTER COLUMN user_id SET DEFAULT auth.user_id(),
  ALTER COLUMN user_id SET NOT NULL,
  ALTER COLUMN claim_raised SET DEFAULT false,
  ALTER COLUMN claim_raised SET NOT NULL;

ALTER TABLE public.returns
  DROP CONSTRAINT IF EXISTS returns_condition_check,
  DROP CONSTRAINT IF EXISTS returns_issue_check,
  ADD CONSTRAINT returns_condition_check
    CHECK (condition IN ('good', 'bad', 'used')),
  ADD CONSTRAINT returns_issue_check
    CHECK (issue IN ('wrong_item', 'quality_issue', 'logistics_damage', 'no_issue'));

ALTER TABLE public.returns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.returns FROM PUBLIC, anonymous, authenticated;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON TABLE public.returns TO authenticated;
GRANT INSERT (tracking_number, condition, issue, claim_raised)
  ON TABLE public.returns TO authenticated;
GRANT UPDATE (condition, issue, claim_raised)
  ON TABLE public.returns TO authenticated;

REVOKE ALL ON SEQUENCE public.returns_id_seq FROM PUBLIC, anonymous, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.returns_id_seq TO authenticated;

CREATE POLICY returns_select_own ON public.returns
  FOR SELECT TO authenticated
  USING (user_id = auth.user_id());

CREATE POLICY returns_insert_own ON public.returns
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.user_id());

CREATE POLICY returns_update_own ON public.returns
  FOR UPDATE TO authenticated
  USING (user_id = auth.user_id())
  WITH CHECK (user_id = auth.user_id());

CREATE UNIQUE INDEX IF NOT EXISTS returns_user_tracking_number_idx
  ON public.returns (user_id, tracking_number);

COMMIT;
