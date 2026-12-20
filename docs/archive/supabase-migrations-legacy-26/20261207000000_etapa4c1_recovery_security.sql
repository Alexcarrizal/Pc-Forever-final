-- =============================================================================
-- PCForeverMX — Etapa 4C.1: Infraestructura persistente de limitación de tasa
-- y verificación de correo electrónico de un solo uso para recuperación de pedidos.
--
-- NOTA OPERATIVA:
--   Este archivo se entrega listo para revisión y ejecución controlada en Supabase.
--   NO se ejecuta automáticamente durante el desarrollo de la Etapa 4C.1.
--
-- Dependencias previas obligatorias:
--   - 20261205000000_clip_checkout_stage3b.sql (`private` schema,
--     `private.assert_service_role_caller()` y `public.orders`).
--
-- Propiedades de seguridad:
--   1. Tablas confinadas exclusivamente al esquema `private` (sin acceso de
--      `PUBLIC`, `anon` ni `authenticated`).
--   2. Solo almacena hashes SHA-256 / HMAC (`email_hash`, `code_hash`), nunca
--      códigos en texto plano, tokens secretos ni correos sin cifrar/hashear en
--      la tabla de desafíos.
--   3. Desafíos de un solo uso con vigencia corta (10 min por defecto, máx. 15 min),
--      invalidación automática de desafíos previos al reenviar, límite de
--      intentos fallidos por desafío y límite de reenvíos.
--   4. Limitador persistente atómico con bloqueo ordenado (`FOR UPDATE`) para
--      operación segura en múltiples instancias sin condiciones de carrera y
--      limpieza acotada de filas expiradas.
--   5. Funciones RPC `SECURITY DEFINER` con `SET search_path = public, private, pg_temp`
--      y verificación estricta del invocador mediante `private.assert_service_role_caller()`.
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

DO $$
BEGIN
  IF to_regprocedure('private.assert_service_role_caller()') IS NULL THEN
    RAISE EXCEPTION 'Dependencia faltante: ejecuta primero la migración 20261205000000_clip_checkout_stage3b.sql'
      USING ERRCODE = '42P01';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. Tabla privada de cubetas persistentes para limitación de tasa
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.recovery_rate_limits (
  bucket_key text PRIMARY KEY,
  attempt_count integer NOT NULL CHECK (attempt_count >= 0),
  window_expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS recovery_rate_limits_expires_idx
  ON private.recovery_rate_limits (window_expires_at);

ALTER TABLE private.recovery_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.recovery_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.recovery_rate_limits TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Tabla privada de desafíos de verificación por correo (OTP / enlace único)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.guest_order_verification_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_number text NOT NULL,
  email_hash text NOT NULL,
  code_hash text NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  resend_count integer NOT NULL DEFAULT 1 CHECK (resend_count >= 1),
  cooldown_until timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS guest_order_challenges_order_created_idx
  ON private.guest_order_verification_challenges (order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS guest_order_challenges_lookup_idx
  ON private.guest_order_verification_challenges (order_number, email_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS guest_order_challenges_expires_idx
  ON private.guest_order_verification_challenges (expires_at);

ALTER TABLE private.guest_order_verification_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.guest_order_verification_challenges FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.guest_order_verification_challenges TO service_role;

-- -----------------------------------------------------------------------------
-- 3. RPC atómico: verificación e incremento multi-cubeta de limitación de tasa
--    Entrada `p_buckets`: JSON array de objetos:
--      [{ "key": "recovery:req:order:PF-...", "max_attempts": 5, "window_seconds": 900 }]
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_recovery_rate_limit_atomic(
  p_buckets jsonb,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_keys text[];
  v_bucket record;
  v_row private.recovery_rate_limits%ROWTYPE;
  v_blocked_key text := NULL;
  v_retry_after integer := 0;
  v_total_rows integer := 0;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF p_buckets IS NULL OR jsonb_typeof(p_buckets) <> 'array' OR jsonb_array_length(p_buckets) = 0 THEN
    RAISE EXCEPTION 'p_buckets debe ser un arreglo JSON no vacío' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_buckets) > 12 THEN
    RAISE EXCEPTION 'Demasiadas cubetas en una sola evaluación de tasa' USING ERRCODE = '22023';
  END IF;

  -- Purga acotada de cubetas expiradas para evitar crecimiento sin control.
  DELETE FROM private.recovery_rate_limits
  WHERE bucket_key IN (
    SELECT bucket_key
    FROM private.recovery_rate_limits
    WHERE window_expires_at <= v_now
    LIMIT 500
  );

  SELECT count(*)::integer INTO v_total_rows
  FROM private.recovery_rate_limits;

  IF v_total_rows > 50000 THEN
    DELETE FROM private.recovery_rate_limits
    WHERE bucket_key IN (
      SELECT bucket_key
      FROM private.recovery_rate_limits
      ORDER BY updated_at ASC
      LIMIT 2000
    );
  END IF;

  -- Normaliza e inserta cubetas faltantes en orden determinista para evitar deadlocks.
  FOR v_bucket IN
    SELECT DISTINCT ON (trim(b->>'key'))
      trim(b->>'key') AS key,
      greatest(1, least(1000, coalesce((b->>'max_attempts')::integer, 5))) AS max_attempts,
      greatest(10, least(86400, coalesce((b->>'window_seconds')::integer, 900))) AS window_seconds
    FROM jsonb_array_elements(p_buckets) AS b
    WHERE nullif(trim(coalesce(b->>'key', '')), '') IS NOT NULL
    ORDER BY trim(b->>'key')
  LOOP
    INSERT INTO private.recovery_rate_limits (
      bucket_key,
      attempt_count,
      window_expires_at,
      updated_at
    )
    VALUES (
      v_bucket.key,
      0,
      v_now + make_interval(secs => v_bucket.window_seconds),
      v_now
    )
    ON CONFLICT (bucket_key) DO NOTHING;
  END LOOP;

  SELECT array_agg(DISTINCT trim(b->>'key') ORDER BY trim(b->>'key'))
  INTO v_keys
  FROM jsonb_array_elements(p_buckets) AS b
  WHERE nullif(trim(coalesce(b->>'key', '')), '') IS NOT NULL;

  IF v_keys IS NULL OR array_length(v_keys, 1) IS NULL THEN
    RAISE EXCEPTION 'Ninguna cubeta válida proporcionada' USING ERRCODE = '22023';
  END IF;

  -- Bloqueo determinista de filas y comprobación previa de límites.
  FOR v_bucket IN
    SELECT DISTINCT ON (trim(b->>'key'))
      trim(b->>'key') AS key,
      greatest(1, least(1000, coalesce((b->>'max_attempts')::integer, 5))) AS max_attempts,
      greatest(10, least(86400, coalesce((b->>'window_seconds')::integer, 900))) AS window_seconds
    FROM jsonb_array_elements(p_buckets) AS b
    WHERE nullif(trim(coalesce(b->>'key', '')), '') IS NOT NULL
    ORDER BY trim(b->>'key')
  LOOP
    SELECT *
    INTO v_row
    FROM private.recovery_rate_limits
    WHERE bucket_key = v_bucket.key
    FOR UPDATE;

    IF v_row.window_expires_at <= v_now THEN
      UPDATE private.recovery_rate_limits
      SET
        attempt_count = 0,
        window_expires_at = v_now + make_interval(secs => v_bucket.window_seconds),
        updated_at = v_now
      WHERE bucket_key = v_bucket.key;
      v_row.attempt_count := 0;
      v_row.window_expires_at := v_now + make_interval(secs => v_bucket.window_seconds);
    END IF;

    IF v_row.attempt_count >= v_bucket.max_attempts THEN
      v_blocked_key := v_bucket.key;
      v_retry_after := greatest(
        v_retry_after,
        greatest(1, ceil(extract(epoch FROM (v_row.window_expires_at - v_now)))::integer)
      );
    END IF;
  END LOOP;

  IF v_blocked_key IS NOT NULL THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', v_retry_after
    );
  END IF;

  UPDATE private.recovery_rate_limits
  SET
    attempt_count = attempt_count + 1,
    updated_at = v_now
  WHERE bucket_key = ANY(v_keys);

  RETURN jsonb_build_object(
    'allowed', true,
    'retry_after_seconds', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_recovery_rate_limit_atomic(jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_recovery_rate_limit_atomic(jsonb, timestamptz)
  TO service_role;

-- -----------------------------------------------------------------------------
-- 4. RPC atómico: creación de desafío de verificación por correo (invitados)
--    Invalida automáticamente desafíos previos del mismo pedido al reemitir.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_guest_order_verification_challenge_atomic(
  p_order_id uuid,
  p_order_number text,
  p_email_hash text,
  p_code_hash text,
  p_ttl_seconds integer DEFAULT 600,
  p_cooldown_seconds integer DEFAULT 60,
  p_max_attempts integer DEFAULT 5,
  p_max_resends integer DEFAULT 5,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_ttl integer := greatest(300, least(900, coalesce(p_ttl_seconds, 600)));
  v_cooldown integer := greatest(0, least(300, coalesce(p_cooldown_seconds, 60)));
  v_max_attempts integer := greatest(1, least(10, coalesce(p_max_attempts, 5)));
  v_max_resends integer := greatest(1, least(20, coalesce(p_max_resends, 5)));
  v_order record;
  v_active record;
  v_recent_resends integer := 0;
  v_challenge_id uuid;
  v_expires_at timestamptz;
  v_cooldown_until timestamptz;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF nullif(trim(coalesce(p_order_number, '')), '') IS NULL
     OR length(trim(p_email_hash)) <> 64
     OR length(trim(p_code_hash)) <> 64 THEN
    RAISE EXCEPTION 'Parámetros de desafío de verificación inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT id, order_number, user_id
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.order_number <> trim(p_order_number) OR v_order.user_id IS NOT NULL THEN
    RETURN jsonb_build_object('action', 'rejected');
  END IF;

  -- Limpieza acotada de desafíos antiguos ya expirados.
  DELETE FROM private.guest_order_verification_challenges
  WHERE id IN (
    SELECT id
    FROM private.guest_order_verification_challenges
    WHERE expires_at < v_now - interval '24 hours'
    LIMIT 200
  );

  SELECT count(*)::integer
  INTO v_recent_resends
  FROM private.guest_order_verification_challenges
  WHERE order_id = v_order.id
    AND created_at >= v_now - interval '60 minutes';

  IF v_recent_resends >= v_max_resends THEN
    RETURN jsonb_build_object(
      'action', 'resend_limit_exceeded',
      'retry_after_seconds', 900
    );
  END IF;

  SELECT id, cooldown_until
  INTO v_active
  FROM private.guest_order_verification_challenges
  WHERE order_id = v_order.id
    AND consumed_at IS NULL
    AND invalidated_at IS NULL
    AND expires_at > v_now
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND AND v_cooldown > 0 AND v_active.cooldown_until > v_now THEN
    RETURN jsonb_build_object(
      'action', 'cooldown',
      'retry_after_seconds',
      greatest(1, ceil(extract(epoch FROM (v_active.cooldown_until - v_now)))::integer)
    );
  END IF;

  -- Invalida cualquier desafío anterior pendiente para asegurar vigencia de uno solo.
  UPDATE private.guest_order_verification_challenges
  SET invalidated_at = v_now
  WHERE order_id = v_order.id
    AND consumed_at IS NULL
    AND invalidated_at IS NULL;

  v_expires_at := v_now + make_interval(secs => v_ttl);
  v_cooldown_until := v_now + make_interval(secs => v_cooldown);

  INSERT INTO private.guest_order_verification_challenges (
    order_id,
    order_number,
    email_hash,
    code_hash,
    attempt_count,
    max_attempts,
    resend_count,
    cooldown_until,
    expires_at,
    created_at
  )
  VALUES (
    v_order.id,
    v_order.order_number,
    trim(p_email_hash),
    trim(p_code_hash),
    0,
    v_max_attempts,
    v_recent_resends + 1,
    v_cooldown_until,
    v_expires_at,
    v_now
  )
  RETURNING id INTO v_challenge_id;

  RETURN jsonb_build_object(
    'action', 'created',
    'challenge_id', v_challenge_id,
    'expires_at', v_expires_at,
    'cooldown_until', v_cooldown_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_guest_order_verification_challenge_atomic(
  uuid, text, text, text, integer, integer, integer, integer, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_guest_order_verification_challenge_atomic(
  uuid, text, text, text, integer, integer, integer, integer, timestamptz
) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. RPC atómico: validación y consumo único de código / enlace de verificación
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_guest_order_verification_challenge_atomic(
  p_order_number text,
  p_email_hash text,
  p_code_hash text,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_challenge private.guest_order_verification_challenges%ROWTYPE;
  v_next_attempts integer;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF nullif(trim(coalesce(p_order_number, '')), '') IS NULL
     OR length(trim(p_email_hash)) <> 64
     OR length(trim(p_code_hash)) <> 64 THEN
    RETURN jsonb_build_object('verified', false, 'reason', 'invalid_input');
  END IF;

  SELECT *
  INTO v_challenge
  FROM private.guest_order_verification_challenges
  WHERE order_number = trim(p_order_number)
    AND email_hash = trim(p_email_hash)
    AND consumed_at IS NULL
    AND invalidated_at IS NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('verified', false, 'reason', 'not_found_or_consumed');
  END IF;

  IF v_challenge.expires_at <= v_now THEN
    UPDATE private.guest_order_verification_challenges
    SET invalidated_at = v_now
    WHERE id = v_challenge.id;
    RETURN jsonb_build_object('verified', false, 'reason', 'expired');
  END IF;

  IF v_challenge.attempt_count >= v_challenge.max_attempts THEN
    UPDATE private.guest_order_verification_challenges
    SET invalidated_at = v_now
    WHERE id = v_challenge.id;
    RETURN jsonb_build_object('verified', false, 'reason', 'max_attempts_exceeded');
  END IF;

  v_next_attempts := v_challenge.attempt_count + 1;

  IF v_challenge.code_hash <> trim(p_code_hash) THEN
    UPDATE private.guest_order_verification_challenges
    SET
      attempt_count = v_next_attempts,
      invalidated_at = CASE WHEN v_next_attempts >= v_challenge.max_attempts THEN v_now ELSE invalidated_at END
    WHERE id = v_challenge.id;

    RETURN jsonb_build_object(
      'verified', false,
      'reason', CASE WHEN v_next_attempts >= v_challenge.max_attempts THEN 'max_attempts_exceeded' ELSE 'invalid_code' END
    );
  END IF;

  -- Código válido: consumo atómico de un solo uso e invalidación de cualquier otro desafío.
  UPDATE private.guest_order_verification_challenges
  SET
    attempt_count = v_next_attempts,
    consumed_at = v_now
  WHERE id = v_challenge.id;

  RETURN jsonb_build_object(
    'verified', true,
    'challenge_id', v_challenge.id,
    'order_id', v_challenge.order_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_guest_order_verification_challenge_atomic(
  text, text, text, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_guest_order_verification_challenge_atomic(
  text, text, text, timestamptz
) TO service_role;

COMMIT;
