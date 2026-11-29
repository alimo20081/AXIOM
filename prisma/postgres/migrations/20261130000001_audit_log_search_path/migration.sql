-- Keep the immutable audit-log trigger function independent of caller-controlled search_path.
ALTER FUNCTION public.axiom_audit_log_immutable() SET search_path = pg_catalog;
