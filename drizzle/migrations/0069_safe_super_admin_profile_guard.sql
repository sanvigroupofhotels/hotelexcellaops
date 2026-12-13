-- SECURITY DEFINER current_user is the function owner, not the caller.
-- Replace pending 0068's unsafe checks in the same migrator transaction.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=auth.uid() AND role::text IN ('admin','owner')); $$;

CREATE OR REPLACE FUNCTION public.guard_profile_assigned_property()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_property_id IS DISTINCT FROM OLD.assigned_property_id
     OR NEW.assigned_kitchen_id IS DISTINCT FROM OLD.assigned_kitchen_id THEN
    IF COALESCE(auth.role(),'')='service_role'
       OR COALESCE(current_setting('role',true),'')='service_role'
       OR public.is_admin() THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Only Owner or Admin can modify assigned_property_id or assigned_kitchen_id.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid,_permission_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
SELECT CASE
  WHEN _user_id='4c7e698a-051d-44b0-958f-70c2176c4e3f'::uuid
    AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role::text='admin') THEN true
  ELSE (
    WITH active_overrides AS (
      SELECT granted FROM public.user_permission_overrides
      WHERE user_id=_user_id AND permission_key=_permission_key AND (expires_at IS NULL OR expires_at>now())
    ) SELECT CASE
      WHEN EXISTS (SELECT 1 FROM active_overrides WHERE granted=false) THEN false
      WHEN EXISTS (SELECT 1 FROM active_overrides WHERE granted=true) THEN true
      ELSE EXISTS (
        SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp
          ON (rp.role_key=ur.role::text OR (ur.role='owner' AND rp.role_key='admin'))
        WHERE ur.user_id=_user_id AND rp.permission_key=_permission_key
      ) END
  ) END;
$$;

CREATE OR REPLACE FUNCTION public.my_permissions()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
WITH super_check AS (
  SELECT auth.uid()='4c7e698a-051d-44b0-958f-70c2176c4e3f'::uuid
    AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=auth.uid() AND role::text='admin') AS is_super
), all_perms AS (
  SELECT key AS k FROM public.permissions UNION SELECT permission_key AS k FROM public.role_permissions
), role_perms AS (
  SELECT rp.permission_key AS k FROM public.user_roles ur JOIN public.role_permissions rp
    ON (rp.role_key=ur.role::text OR (ur.role='owner' AND rp.role_key='admin')) WHERE ur.user_id=auth.uid()
), active_overrides AS (
  SELECT permission_key AS k,granted FROM public.user_permission_overrides
  WHERE user_id=auth.uid() AND (expires_at IS NULL OR expires_at>now())
), granted AS (
  SELECT k FROM role_perms UNION SELECT k FROM active_overrides WHERE granted=true
), denied AS (SELECT k FROM active_overrides WHERE granted=false)
SELECT DISTINCT k FROM all_perms,super_check WHERE super_check.is_super IS TRUE
UNION
SELECT DISTINCT g.k FROM granted g,super_check WHERE super_check.is_super IS NOT TRUE
  AND NOT EXISTS (SELECT 1 FROM denied d WHERE d.k=g.k);
$$;

-- Transaction-level regression tests. Claims are restored and no user data is changed.
DO $$
DECLARE
 old_claims text:=current_setting('request.jwt.claims',true);
 old_claim text:=current_setting('request.jwt.claim',true);
 old_sub text:=current_setting('request.jwt.claim.sub',true);
 old_role text:=current_setting('request.jwt.claim.role',true);
 expected_count integer;
 actual_count integer;
BEGIN
 PERFORM set_config('request.jwt.claim','',true);
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM set_config('request.jwt.claim.role','',true);
 PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
 IF public.is_admin() OR public.has_permission(NULL,'__regression_unknown_permission__') OR EXISTS (SELECT 1 FROM public.my_permissions()) THEN
   RAISE EXCEPTION 'Anonymous request received permissions'; END IF;
 PERFORM set_config('request.jwt.claims','{"role":"authenticated","sub":"8b41b443-dfaf-4577-aba5-bbbddc5848b2","email":"shobhan.india@gmail.com"}',true);
 IF public.is_admin() OR public.has_permission(auth.uid(),'__regression_unknown_permission__') THEN
   RAISE EXCEPTION 'Kitchen or spoofed email received administrator privileges'; END IF;
 WITH role_perms AS (
   SELECT rp.permission_key AS k FROM public.user_roles ur JOIN public.role_permissions rp
     ON (rp.role_key=ur.role::text OR (ur.role='owner' AND rp.role_key='admin')) WHERE ur.user_id=auth.uid()
 ), overrides AS (
   SELECT permission_key AS k,granted FROM public.user_permission_overrides WHERE user_id=auth.uid() AND (expires_at IS NULL OR expires_at>now())
 ), granted AS (SELECT k FROM role_perms UNION SELECT k FROM overrides WHERE granted)
 SELECT count(*) INTO expected_count FROM granted g WHERE NOT EXISTS (SELECT 1 FROM overrides d WHERE d.k=g.k AND NOT d.granted);
 SELECT count(*) INTO actual_count FROM public.my_permissions();
 IF actual_count<>expected_count THEN RAISE EXCEPTION 'Ordinary permission overrides changed'; END IF;
 PERFORM set_config('request.jwt.claims','{"role":"authenticated","sub":"4c7e698a-051d-44b0-958f-70c2176c4e3f"}',true);
 IF NOT public.is_admin() OR NOT public.has_permission(auth.uid(),'__regression_unknown_permission__') THEN
   RAISE EXCEPTION 'Verified Super Admin lost access'; END IF;
 SELECT count(*) INTO expected_count FROM (SELECT key FROM public.permissions UNION SELECT permission_key FROM public.role_permissions) p;
 SELECT count(*) INTO actual_count FROM public.my_permissions();
 IF actual_count<>expected_count THEN RAISE EXCEPTION 'Super Admin missing registered permissions'; END IF;
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 PERFORM set_config('request.jwt.claim',COALESCE(old_claim,''),true);
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claim.role',COALESCE(old_role,''),true);
END;
$$;