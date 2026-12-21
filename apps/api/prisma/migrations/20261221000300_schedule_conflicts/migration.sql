-- A provider cannot be double-booked across locations, even across organizations (spec §2).
-- RLS hides other tenants' appointments, so this SECURITY DEFINER function returns only the busy
-- time windows (no patient, no organization) for one provider around a proposed slot.
CREATE FUNCTION provider_busy_windows(p_user uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz, facility_id uuid, mode "VisitMode", appointment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.starts_at, a.ends_at, a.facility_id, a.mode, a.id
  FROM appointments a
  WHERE a.provider_user_id = p_user
    AND a.status NOT IN ('CANCELLED', 'NO_SHOW')
    AND a.starts_at < p_to AND a.ends_at > p_from
$$;
REVOKE ALL ON FUNCTION provider_busy_windows(uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provider_busy_windows(uuid, timestamptz, timestamptz) TO caregrid_app;
