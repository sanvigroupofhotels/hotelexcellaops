-- Migration 0068: Universal Super Admin Permissions Bypass & Service-Role Profile Guard Fix
-- Resolves: "Only Owner or Admin can modify assigned_property_id or assigned_kitchen_id"
-- when server-side supabaseAdmin calls update public.profiles with auth.uid() = NULL
-- and request.jwt.claim.role unset.

-- 1. Update public.is_admin() to recognize service-role contexts & Super Admin identity
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    current_user IN ('service_role', 'postgres', 'supabase_admin')
    OR COALESCE(current_setting('role', true), '') = 'service_role'
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'shobhan.india@gmail.com'
    OR EXISTS (
      SELECT 1
      FROM public.user_roles
      WHERE user_id = auth.uid()
        AND role::text IN ('admin', 'owner')
    );
$$;

-- 2. Update guard_profile_assigned_property() to allow service_role, postgres, supabase_admin,
--    is_admin(), and Super Admin email shobhan.india@gmail.com
CREATE OR REPLACE FUNCTION public.guard_profile_assigned_property()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_property_id IS DISTINCT FROM OLD.assigned_property_id
     OR NEW.assigned_kitchen_id IS DISTINCT FROM OLD.assigned_kitchen_id THEN
    IF current_user IN ('service_role', 'postgres', 'supabase_admin')
       OR COALESCE(current_setting('role', true), '') = 'service_role'
       OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
       OR LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'shobhan.india@gmail.com'
       OR public.is_admin() THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Only Owner or Admin can modify assigned_property_id or assigned_kitchen_id.';
  END IF;
  RETURN NEW;
END;
$$;

-- 3. Update public.has_permission(_user_id, _permission_key) with universal Super Admin bypass
CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid, _permission_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    CASE
      WHEN current_user IN ('service_role', 'postgres', 'supabase_admin')
        OR COALESCE(current_setting('role', true), '') = 'service_role'
        OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
        OR EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = _user_id
            AND LOWER(COALESCE(p.email, '')) = 'shobhan.india@gmail.com'
        )
        OR (
          _user_id = auth.uid()
          AND LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'shobhan.india@gmail.com'
        )
      THEN true
      ELSE (
        WITH active_overrides AS (
          SELECT granted
          FROM public.user_permission_overrides
          WHERE user_id = _user_id
            AND permission_key = _permission_key
            AND (expires_at IS NULL OR expires_at > now())
        )
        SELECT CASE
          WHEN EXISTS (SELECT 1 FROM active_overrides WHERE granted = false) THEN false
          WHEN EXISTS (SELECT 1 FROM active_overrides WHERE granted = true) THEN true
          ELSE EXISTS (
            SELECT 1
            FROM public.user_roles ur
            JOIN public.role_permissions rp
              ON (rp.role_key = ur.role::text OR (ur.role = 'owner' AND rp.role_key = 'admin'))
            WHERE ur.user_id = _user_id
              AND rp.permission_key = _permission_key
          )
        END
      )
    END;
$$;

-- 4. Update public.my_permissions() to grant all known permissions to shobhan.india@gmail.com
CREATE OR REPLACE FUNCTION public.my_permissions()
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH super_check AS (
    SELECT (
      LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'shobhan.india@gmail.com'
      OR EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND LOWER(COALESCE(p.email, '')) = 'shobhan.india@gmail.com'
      )
    ) AS is_super
  ),
  all_perms AS (
    SELECT DISTINCT rp.permission_key AS k
    FROM public.role_permissions rp
  ),
  role_perms AS (
    SELECT rp.permission_key AS k
    FROM public.user_roles ur
    JOIN public.role_permissions rp
      ON (rp.role_key = ur.role::text OR (ur.role = 'owner' AND rp.role_key = 'admin'))
    WHERE ur.user_id = auth.uid()
  ),
  active_overrides AS (
    SELECT permission_key AS k, granted
    FROM public.user_permission_overrides
    WHERE user_id = auth.uid()
      AND (expires_at IS NULL OR expires_at > now())
  ),
  granted AS (
    SELECT k FROM role_perms
    UNION
    SELECT k FROM active_overrides WHERE granted = true
  ),
  denied AS (
    SELECT k FROM active_overrides WHERE granted = false
  )
  SELECT DISTINCT k
  FROM all_perms, super_check
  WHERE super_check.is_super = true
  UNION
  SELECT DISTINCT g.k
  FROM granted g, super_check
  WHERE super_check.is_super = false
    AND g.k NOT IN (SELECT d.k FROM denied d);
$$;
