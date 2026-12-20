-- =============================================================================
-- PCForeverMX · Migración incremental 07 (Etapa 7A.8 / 7A.8.1 / 7A.8.1.1 final)
-- Absorción de comisiones por modalidad (9 modalidades), resolución real de
-- tasas por modalidad en pedidos manuales y snapshots contables inmutables en
-- `public.order_admin_accounting` con persistencia y validación atómica.
--
-- Principios de seguridad e integridad:
--   1. Estrictamente aditiva e idempotente; NO modifica migraciones 01..06.
--   2. Validador JSONB libre de ambigüedades NULL (usa `?`, `jsonb_typeof` e
--      `IS DISTINCT FROM`), rechaza claves desconocidas (nivel raíz e interno),
--      valida correspondencia modalidad-canal y exige candado contractual en BD.
--   3. `private.compute_order_internal_commission` integra las tasas reales de
--      `pricing_settings.commission_absorption_policies` (base, adicional MSI,
--      cuota fija, IVA y canal), manteniendo 100% compatibilidad retroactiva
--      con `payment_channel_rates` y tarifas generales cuando no existe política
--      registrada para la modalidad.
--   4. Permisos mínimos explícitos: `EXECUTE` en validador CHECK otorgado
--      únicamente a `authenticated` y `service_role`; helpers internos y trigger
--      restringidos a `service_role`; revocados de `PUBLIC` y `anon`.
--   5. Backfill seguro previo a `NOT NULL`, `CHECK` estrictos por modo (A/B/C)
--      y trigger de coherencia cruzada con `public.orders.total`, sin alterar
--      jamás importes históricos.
--   6. RPCs atómicas (`create_manual_order_atomic`,
--      `update_pending_manual_order_atomic`,
--      `confirm_manual_order_payment_atomic` y `cancel_manual_order_atomic`)
--      persisten/preservan las 8 columnas de snapshot, fallan de forma segura
--      (`P0002`) si faltase la fila contable y mantienen intactos inventario,
--      idempotencia, concurrencia optimista, historial y cero reembolsos
--      automáticos.
--   7. Política pública vigente: Modo A (PC Forever absorbe 100% de las
--      comisiones). Modos B y C permanecen exclusivamente para simulación
--      administrativa hasta liberación contractual explícita.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Validador estricto de `pricing_settings.commission_absorption_policies`
-- -----------------------------------------------------------------------------
-- Convención explícita de modalidades omitidas:
--   - `{}` se acepta como estado inicial seguro.
--   - Cualquier modalidad omitida en el objeto JSONB se resuelve en servidor y
--     aplicación como Modo A (`pc_forever_100`: comercio 100%, cliente 0%,
--     `compliance_authorized = false`) usando las tarifas generales / por canal.
--   - Toda modalidad presente debe ser un objeto completo con las 10 claves
--     obligatorias tipadas (más `compliance_reference` opcional/nullable) y
--     cero claves desconocidas.

CREATE OR REPLACE FUNCTION private.is_valid_commission_absorption_policies(p_policies jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_key text;
  v_val jsonb;
  v_inner_key text;
  v_channel text;
  v_mode text;
  v_base numeric;
  v_msi numeric;
  v_fixed numeric;
  v_iva numeric;
  v_min numeric;
  v_share numeric;
  v_total_with_iva numeric;
  v_auth boolean;
  v_ref text;
BEGIN
  IF p_policies IS NULL OR jsonb_typeof(p_policies) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;

  -- `{}` es válido como configuración inicial segura (modalidades omitidas -> Modo A).
  IF p_policies = '{}'::jsonb THEN
    RETURN true;
  END IF;

  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(p_policies) LOOP
    -- 1) Validar clave de modalidad permitida (exactamente las 9 canónicas)
    IF v_key IS NULL OR NOT (v_key = ANY(ARRAY[
      'tarjeta_debito',
      'tarjeta_credito',
      'enlace_pago',
      'msi_3',
      'msi_6',
      'msi_9',
      'msi_12',
      'msi_18',
      'msi_24'
    ])) THEN
      RETURN false;
    END IF;

    -- 2) Cada modalidad debe ser un objeto JSON (nunca null, escalar ni arreglo)
    IF v_val IS NULL OR jsonb_typeof(v_val) IS DISTINCT FROM 'object' THEN
      RETURN false;
    END IF;

    -- 3) Rechazar claves desconocidas dentro del objeto de política
    FOR v_inner_key IN SELECT jsonb_object_keys(v_val) LOOP
      IF v_inner_key IS NULL OR NOT (v_inner_key = ANY(ARRAY[
        'enabled',
        'channel',
        'base_fee_pct',
        'additional_msi_pct',
        'fixed_fee_mxn',
        'iva_pct',
        'min_amount',
        'absorption_mode',
        'customer_share_pct',
        'compliance_authorized',
        'compliance_reference'
      ])) THEN
        RETURN false;
      END IF;
    END LOOP;

    -- 4) Validar existencia explícita y tipo exacto de los 10 campos obligatorios
    --    (impide que objetos vacíos `{}` o valores JSON `null` superen la validación)
    IF NOT (v_val ? 'enabled') OR jsonb_typeof(v_val -> 'enabled') IS DISTINCT FROM 'boolean' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'channel') OR jsonb_typeof(v_val -> 'channel') IS DISTINCT FROM 'string' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'absorption_mode') OR jsonb_typeof(v_val -> 'absorption_mode') IS DISTINCT FROM 'string' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'base_fee_pct') OR jsonb_typeof(v_val -> 'base_fee_pct') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'additional_msi_pct') OR jsonb_typeof(v_val -> 'additional_msi_pct') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'fixed_fee_mxn') OR jsonb_typeof(v_val -> 'fixed_fee_mxn') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'iva_pct') OR jsonb_typeof(v_val -> 'iva_pct') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'min_amount') OR jsonb_typeof(v_val -> 'min_amount') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'customer_share_pct') OR jsonb_typeof(v_val -> 'customer_share_pct') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    IF NOT (v_val ? 'compliance_authorized') OR jsonb_typeof(v_val -> 'compliance_authorized') IS DISTINCT FROM 'boolean' THEN
      RETURN false;
    END IF;

    -- Campo opcional/nullable `compliance_reference`
    IF (v_val ? 'compliance_reference')
       AND jsonb_typeof(v_val -> 'compliance_reference') IS DISTINCT FROM 'null'
       AND jsonb_typeof(v_val -> 'compliance_reference') IS DISTINCT FROM 'string' THEN
      RETURN false;
    END IF;

    -- 5) Correspondencia estricta entre modalidad y canal de cobro
    v_channel := v_val ->> 'channel';
    IF v_key IN ('tarjeta_debito', 'tarjeta_credito') THEN
      IF v_channel IS DISTINCT FROM 'terminal_fisica' THEN
        RETURN false;
      END IF;
    ELSIF v_key = 'enlace_pago' THEN
      IF v_channel IS DISTINCT FROM 'enlace_manual' THEN
        RETURN false;
      END IF;
    ELSE
      -- Modalidades MSI (msi_3..msi_24): válidas en terminal física o enlace manual
      IF v_channel IS NULL OR NOT (v_channel = ANY(ARRAY['terminal_fisica', 'enlace_manual'])) THEN
        RETURN false;
      END IF;
    END IF;

    -- 6) Validar modo de absorción permitido
    v_mode := v_val ->> 'absorption_mode';
    IF v_mode IS NULL OR NOT (v_mode = ANY(ARRAY['pc_forever_100', 'customer_100', 'shared'])) THEN
      RETURN false;
    END IF;

    -- 7) Validar rangos numéricos y coherencia de porcentajes
    v_base := (v_val ->> 'base_fee_pct')::numeric;
    v_msi := (v_val ->> 'additional_msi_pct')::numeric;
    v_fixed := (v_val ->> 'fixed_fee_mxn')::numeric;
    v_iva := (v_val ->> 'iva_pct')::numeric;
    v_min := (v_val ->> 'min_amount')::numeric;
    v_share := (v_val ->> 'customer_share_pct')::numeric;

    IF v_base IS NULL OR v_base < 0 OR v_base > 50 THEN
      RETURN false;
    END IF;
    IF v_msi IS NULL OR v_msi < 0 OR v_msi >= 100 THEN
      RETURN false;
    END IF;
    IF v_key IN ('tarjeta_debito', 'tarjeta_credito', 'enlace_pago') AND v_msi IS DISTINCT FROM 0 THEN
      RETURN false;
    END IF;
    IF v_fixed IS NULL OR v_fixed < 0 OR v_fixed > 9999.99 THEN
      RETURN false;
    END IF;
    IF v_iva IS NULL OR v_iva < 0 OR v_iva > 50 THEN
      RETURN false;
    END IF;
    IF v_min IS NULL OR v_min < 0 OR v_min > 9999999.99 THEN
      RETURN false;
    END IF;
    IF v_share IS NULL OR v_share < 0 OR v_share > 100 THEN
      RETURN false;
    END IF;

    -- Coherencia estricta modo <-> porcentaje de cliente
    IF v_mode = 'pc_forever_100' AND v_share IS DISTINCT FROM 0 THEN
      RETURN false;
    END IF;
    IF v_mode = 'customer_100' AND v_share IS DISTINCT FROM 100 THEN
      RETURN false;
    END IF;
    IF v_mode = 'shared' AND (v_share <= 0 OR v_share >= 100) THEN
      RETURN false;
    END IF;

    -- Tasa efectiva total con IVA estrictamente < 100%
    v_total_with_iva := (v_base + v_msi) * (1 + v_iva / 100.0);
    IF v_total_with_iva IS NULL OR v_total_with_iva < 0 OR v_total_with_iva >= 100 THEN
      RETURN false;
    END IF;

    -- 8) Candado contractual en base de datos:
    --    Una cadena arbitraria (p. ej. 6 caracteres) NUNCA constituye autorización
    --    contractual. Mientras la activación pública permanezca bloqueada por
    --    política comercial/normativa, `compliance_authorized` debe ser `false`.
    --    Los Modos B y C pueden guardarse con `compliance_authorized = false`
    --    para simulación administrativa sin activar recargos públicos.
    v_auth := (v_val ->> 'compliance_authorized')::boolean;
    IF v_auth IS DISTINCT FROM false THEN
      RETURN false;
    END IF;

    IF (v_val ? 'compliance_reference') AND jsonb_typeof(v_val -> 'compliance_reference') = 'string' THEN
      v_ref := btrim(v_val ->> 'compliance_reference');
      IF length(v_ref) > 240 THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;

  RETURN true;
END;
$$;

-- Permisos mínimos requeridos por el CHECK constraint de `public.pricing_settings`
-- (`authenticated` ejecuta el CHECK al actualizar `pricing_settings` siendo admin bajo RLS;
--  `anon` y `PUBLIC` no tienen acceso alguno).
REVOKE ALL ON FUNCTION private.is_valid_commission_absorption_policies(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_valid_commission_absorption_policies(jsonb) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Columna `commission_absorption_policies` en `public.pricing_settings`
-- -----------------------------------------------------------------------------

ALTER TABLE public.pricing_settings
  ADD COLUMN IF NOT EXISTS commission_absorption_policies jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_commission_absorption_valid;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_commission_absorption_valid
  CHECK (private.is_valid_commission_absorption_policies(commission_absorption_policies));

COMMENT ON COLUMN public.pricing_settings.commission_absorption_policies IS
  'Políticas privadas por modalidad (tarjeta_debito, tarjeta_credito, enlace_pago, msi_3..msi_24) para absorción de comisiones y tarifas por modalidad. `{}` resuelve todas las modalidades en Modo A usando tarifas por canal / generales. Modos B y C permanecen restringidos a simulación administrativa mientras el candado contractual esté activo.';

-- -----------------------------------------------------------------------------
-- 3. Helper interno para resolver la clave canónica de modalidad en pedidos
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.resolve_order_modality_key(
  p_payment_method text,
  p_msi_months integer
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
BEGIN
  IF p_payment_method IN ('msi', 'clip_msi')
     AND p_msi_months IN (3, 6, 9, 12, 18, 24) THEN
    RETURN 'msi_' || p_msi_months::text;
  END IF;

  IF p_payment_method = 'clip' AND p_msi_months IN (3, 6, 9, 12, 18, 24) THEN
    RETURN 'msi_' || p_msi_months::text;
  END IF;

  IF p_payment_method IN ('enlace_pago', 'clip') THEN
    RETURN 'enlace_pago';
  END IF;

  IF p_payment_method IN ('tarjeta_debito', 'tarjeta_credito') THEN
    RETURN p_payment_method;
  END IF;

  -- efectivo, transferencia, apartado, convenir y no comisionables -> NULL
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_order_modality_key(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.resolve_order_modality_key(text, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Integración de tasas por modalidad en `private.compute_order_internal_commission`
-- -----------------------------------------------------------------------------
-- Orden de precedencia unificado (idéntico al motor TypeScript
-- `resolveEffectiveModalityCommissionRates`):
--   1. Si existe política explícita en `pricing_settings.commission_absorption_policies`
--      para la modalidad del pedido (`tarjeta_debito`, `tarjeta_credito`,
--      `enlace_pago`, `msi_3`..`msi_24`):
--      - Se aplican sus tasas configuradas (`base_fee_pct`, `additional_msi_pct`,
--        `fixed_fee_mxn`, `iva_pct`) siempre que:
--        (a) sea modalidad de 1 exhibición (canal único canónico), O
--        (b) `p_payment_channel` sea nulo/vacío o coincida con `policy.channel`, O
--        (c) `payment_channel_rates` NO tenga una tarifa diferenciada explícita
--            para el canal alterno solicitado.
--   2. Si no existe política registrada para la modalidad (p. ej. `{}` inicial o
--      modalidad omitida), o si un pedido MSI solicita explícitamente un canal
--      distinto que sí posee tarifa diferenciada en `payment_channel_rates`:
--      - Se conserva exactamente la resolución previa: `payment_channel_rates`
--        del canal -> tarifas generales (`payment_fee`, `payment_fixed_fee`,
--        `payment_fee_iva`, `msi_rates`).
--   3. Fórmula aditiva en 2 pasos (centavo a centavo coherente con TypeScript):
--      `pct_before_iva = round(total * (base + add) / 100, 2)`
--      `before_iva     = round(pct_before_iva + fixed, 2)`
--      `fee_iva        = round(before_iva * iva / 100, 2)`
--      `total_fee      = round(before_iva + fee_iva, 2)`

CREATE OR REPLACE FUNCTION private.compute_order_internal_commission(
  p_total numeric,
  p_payment_method text,
  p_msi_months integer,
  p_payment_channel text DEFAULT NULL
)
RETURNS TABLE (
  base_fee_pct numeric(10,6),
  additional_msi_pct numeric(10,6),
  fixed_fee_mxn numeric(10,2),
  fee_iva_pct numeric(10,6),
  total_with_iva_pct numeric(10,6),
  commission_amount numeric(12,2),
  estimated_net numeric(12,2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_ps record;
  v_modality_key text := NULL;
  v_policy jsonb := NULL;
  v_channel_cfg jsonb := NULL;
  v_has_channel_override boolean := false;
  v_use_policy_rates boolean := false;
  v_clean_channel text := nullif(btrim(coalesce(p_payment_channel, '')), '');
  v_base numeric(10,6) := 0;
  v_add numeric(10,6) := 0;
  v_fixed numeric(10,2) := 0;
  v_iva numeric(10,6) := 0;
  v_total_pct numeric(10,6) := 0;
  v_pct_before_iva numeric(12,2) := 0;
  v_before_iva numeric(12,2) := 0;
  v_fee_iva numeric(12,2) := 0;
  v_fee_mxn numeric(12,2) := 0;
  v_safe_total numeric(12,2) := greatest(0, round(coalesce(p_total, 0), 2));
  v_msi_key text;
  v_msi_raw jsonb;
  v_is_msi boolean := false;
BEGIN
  -- La comisión se aplica una sola vez para métodos de tarjeta / enlace / MSI (nunca doble por método + canal)
  IF p_payment_method IN ('tarjeta_debito', 'tarjeta_credito', 'msi', 'enlace_pago', 'clip', 'clip_msi') THEN
    SELECT
      ps.payment_fee,
      ps.payment_fixed_fee,
      ps.payment_fee_iva,
      ps.msi_rates,
      ps.payment_channel_rates,
      ps.commission_absorption_policies
    INTO v_ps
    FROM public.pricing_settings ps
    WHERE ps.id = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Falta la configuración de financiamiento en pricing_settings'
        USING ERRCODE = 'P0002';
    END IF;

    IF v_ps.payment_fee IS NULL OR v_ps.payment_fee < 0 OR v_ps.payment_fee > 50 THEN
      RAISE EXCEPTION 'La comisión base configurada en pricing_settings es inválida'
        USING ERRCODE = '22023';
    END IF;
    IF v_ps.payment_fixed_fee IS NULL OR v_ps.payment_fixed_fee < 0 OR v_ps.payment_fixed_fee > 9999.99 THEN
      RAISE EXCEPTION 'La comisión fija configurada en pricing_settings es inválida'
        USING ERRCODE = '22023';
    END IF;
    IF v_ps.payment_fee_iva IS NULL OR v_ps.payment_fee_iva < 0 OR v_ps.payment_fee_iva > 50 THEN
      RAISE EXCEPTION 'El IVA sobre comisiones configurado en pricing_settings es inválido'
        USING ERRCODE = '22023';
    END IF;

    v_is_msi := p_payment_method IN ('msi', 'clip_msi')
      OR (p_payment_method = 'clip' AND p_msi_months IS NOT NULL);

    IF v_is_msi THEN
      IF p_msi_months IS NULL OR p_msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
        RAISE EXCEPTION 'Plazo MSI inválido o ausente (% meses)', p_msi_months
          USING ERRCODE = '22023';
      END IF;
    END IF;

    v_modality_key := private.resolve_order_modality_key(p_payment_method, p_msi_months);

    IF v_modality_key IS NOT NULL
       AND v_ps.commission_absorption_policies IS NOT NULL
       AND jsonb_typeof(v_ps.commission_absorption_policies) = 'object'
       AND jsonb_typeof(v_ps.commission_absorption_policies -> v_modality_key) = 'object' THEN
      v_policy := v_ps.commission_absorption_policies -> v_modality_key;
    END IF;

    IF v_clean_channel IN ('terminal_fisica', 'enlace_manual')
       AND v_ps.payment_channel_rates IS NOT NULL
       AND jsonb_typeof(v_ps.payment_channel_rates -> v_clean_channel) = 'object' THEN
      v_channel_cfg := v_ps.payment_channel_rates -> v_clean_channel;
      IF (v_channel_cfg ? 'payment_fee' AND v_channel_cfg -> 'payment_fee' <> 'null'::jsonb)
         OR (v_channel_cfg ? 'payment_fixed_fee' AND v_channel_cfg -> 'payment_fixed_fee' <> 'null'::jsonb)
         OR (
           v_channel_cfg ? 'msi_rates'
           AND jsonb_typeof(v_channel_cfg -> 'msi_rates') = 'object'
           AND v_channel_cfg -> 'msi_rates' <> '{}'::jsonb
         ) THEN
        v_has_channel_override := true;
      END IF;
    END IF;

    -- Aplicar tasas específicas de la política por modalidad cuando corresponda
    IF v_policy IS NOT NULL AND (
      NOT v_is_msi
      OR v_clean_channel IS NULL
      OR v_clean_channel = (v_policy ->> 'channel')
      OR NOT v_has_channel_override
    ) THEN
      v_use_policy_rates := true;
    END IF;

    IF v_use_policy_rates THEN
      IF NOT (v_policy ? 'base_fee_pct') OR jsonb_typeof(v_policy -> 'base_fee_pct') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'La comisión base configurada para la modalidad "%" es inválida', v_modality_key
          USING ERRCODE = '22023';
      END IF;
      v_base := (v_policy ->> 'base_fee_pct')::numeric;
      IF v_base < 0 OR v_base > 50 THEN
        RAISE EXCEPTION 'La comisión base de la modalidad "%" debe estar entre 0%% y 50%%', v_modality_key
          USING ERRCODE = '22023';
      END IF;

      IF NOT (v_policy ? 'fixed_fee_mxn') OR jsonb_typeof(v_policy -> 'fixed_fee_mxn') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'La comisión fija configurada para la modalidad "%" es inválida', v_modality_key
          USING ERRCODE = '22023';
      END IF;
      v_fixed := round((v_policy ->> 'fixed_fee_mxn')::numeric, 2);
      IF v_fixed < 0 OR v_fixed > 9999.99 THEN
        RAISE EXCEPTION 'La comisión fija de la modalidad "%" está fuera de rango', v_modality_key
          USING ERRCODE = '22023';
      END IF;

      IF NOT (v_policy ? 'iva_pct') OR jsonb_typeof(v_policy -> 'iva_pct') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'El IVA configurado para la modalidad "%" es inválido', v_modality_key
          USING ERRCODE = '22023';
      END IF;
      v_iva := (v_policy ->> 'iva_pct')::numeric;
      IF v_iva < 0 OR v_iva > 50 THEN
        RAISE EXCEPTION 'El IVA de la modalidad "%" debe estar entre 0%% y 50%%', v_modality_key
          USING ERRCODE = '22023';
      END IF;

      IF v_is_msi THEN
        IF NOT (v_policy ? 'additional_msi_pct') OR jsonb_typeof(v_policy -> 'additional_msi_pct') IS DISTINCT FROM 'number' THEN
          RAISE EXCEPTION 'No existe una sobretasa MSI válida configurada para la modalidad "%"', v_modality_key
            USING ERRCODE = '22023';
        END IF;
        v_add := (v_policy ->> 'additional_msi_pct')::numeric;
        IF v_add < 0 OR v_add >= 100 THEN
          RAISE EXCEPTION 'La sobretasa MSI de la modalidad "%" (%) está fuera del rango válido [0, 100)', v_modality_key, v_add
            USING ERRCODE = '22023';
        END IF;
      ELSE
        v_add := 0;
      END IF;
    ELSE
      -- Compatibilidad retroactiva: `payment_channel_rates` del canal -> tarifas generales
      v_base := v_ps.payment_fee;
      v_fixed := v_ps.payment_fixed_fee;
      v_iva := v_ps.payment_fee_iva;

      IF v_channel_cfg IS NOT NULL THEN
        IF v_channel_cfg ? 'payment_fee' AND v_channel_cfg -> 'payment_fee' <> 'null'::jsonb THEN
          IF jsonb_typeof(v_channel_cfg -> 'payment_fee') <> 'number' THEN
            RAISE EXCEPTION 'La comisión base configurada para el canal % es inválida', v_clean_channel
              USING ERRCODE = '22023';
          END IF;
          v_base := (v_channel_cfg ->> 'payment_fee')::numeric;
          IF v_base < 0 OR v_base > 50 THEN
            RAISE EXCEPTION 'La comisión base del canal % debe estar entre 0%% y 50%%', v_clean_channel
              USING ERRCODE = '22023';
          END IF;
        END IF;
        IF v_channel_cfg ? 'payment_fixed_fee' AND v_channel_cfg -> 'payment_fixed_fee' <> 'null'::jsonb THEN
          IF jsonb_typeof(v_channel_cfg -> 'payment_fixed_fee') <> 'number' THEN
            RAISE EXCEPTION 'La comisión fija configurada para el canal % es inválida', v_clean_channel
              USING ERRCODE = '22023';
          END IF;
          v_fixed := round((v_channel_cfg ->> 'payment_fixed_fee')::numeric, 2);
          IF v_fixed < 0 OR v_fixed > 9999.99 THEN
            RAISE EXCEPTION 'La comisión fija del canal % está fuera de rango', v_clean_channel
              USING ERRCODE = '22023';
          END IF;
        END IF;
      END IF;

      IF v_is_msi THEN
        v_msi_key := p_msi_months::text;
        v_msi_raw := NULL;

        IF v_channel_cfg IS NOT NULL
           AND v_channel_cfg ? 'msi_rates'
           AND v_channel_cfg -> 'msi_rates' <> 'null'::jsonb THEN
          IF jsonb_typeof(v_channel_cfg -> 'msi_rates') <> 'object' THEN
            RAISE EXCEPTION 'Las sobretasas MSI del canal % tienen formato inválido', v_clean_channel
              USING ERRCODE = '22023';
          END IF;
          IF (v_channel_cfg -> 'msi_rates') ? v_msi_key THEN
            v_msi_raw := (v_channel_cfg -> 'msi_rates') -> v_msi_key;
          END IF;
        END IF;

        IF v_msi_raw IS NULL THEN
          IF v_ps.msi_rates IS NOT NULL
             AND jsonb_typeof(v_ps.msi_rates) = 'object'
             AND v_ps.msi_rates ? v_msi_key THEN
            v_msi_raw := v_ps.msi_rates -> v_msi_key;
          END IF;
        END IF;

        -- Nunca asumir 0% en silencio cuando falta o es inválida una sobretasa MSI
        IF v_msi_raw IS NULL OR jsonb_typeof(v_msi_raw) <> 'number' THEN
          RAISE EXCEPTION 'No existe una sobretasa MSI válida configurada para % meses', p_msi_months
            USING ERRCODE = '22023';
        END IF;

        v_add := (v_msi_raw #>> '{}')::numeric;
        IF v_add < 0 OR v_add >= 100 THEN
          RAISE EXCEPTION 'La sobretasa MSI para % meses (%) está fuera del rango válido [0, 100)', p_msi_months, v_add
            USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;

    v_total_pct := round((v_base + v_add) * (1 + v_iva / 100.0), 6);
    IF v_total_pct >= 100 THEN
      RAISE EXCEPTION 'La comisión total configurada con IVA (%) debe ser menor al 100%%', v_total_pct
        USING ERRCODE = '22023';
    END IF;

    IF v_safe_total > 0 THEN
      -- Fórmula exacta en 2 pasos coherente centavo a centavo con TypeScript (`calculateInternalCommission`)
      v_pct_before_iva := round(v_safe_total * (v_base + v_add) / 100.0, 2);
      v_before_iva := round(v_pct_before_iva + v_fixed, 2);
      v_fee_iva := round(v_before_iva * v_iva / 100.0, 2);
      v_fee_mxn := round(v_before_iva + v_fee_iva, 2);
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    v_base,
    v_add,
    v_fixed,
    v_iva,
    v_total_pct,
    v_fee_mxn,
    round(v_safe_total - v_fee_mxn, 2);
END;
$$;

REVOKE ALL ON FUNCTION private.compute_order_internal_commission(numeric, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.compute_order_internal_commission(numeric, text, integer, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Columnas de snapshot contable en `public.order_admin_accounting`
-- -----------------------------------------------------------------------------

ALTER TABLE public.order_admin_accounting
  ADD COLUMN IF NOT EXISTS modality_key_snapshot text NULL,
  ADD COLUMN IF NOT EXISTS original_amount numeric(12,2) NULL,
  ADD COLUMN IF NOT EXISTS agreed_final_amount numeric(12,2) NULL,
  ADD COLUMN IF NOT EXISTS commission_absorption_mode text NOT NULL DEFAULT 'pc_forever_100',
  ADD COLUMN IF NOT EXISTS merchant_absorption_pct numeric(5,2) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS customer_absorption_pct numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customer_absorbed_commission_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS merchant_absorbed_commission_amount numeric(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.order_admin_accounting.modality_key_snapshot IS
  'Clave canónica de modalidad aplicada al pedido (tarjeta_debito, tarjeta_credito, enlace_pago, msi_3..msi_24) o NULL para efectivo/transferencia/apartado/convenir.';
COMMENT ON COLUMN public.order_admin_accounting.original_amount IS
  'Importe base original del pedido antes de cualquier diferenciación de comisión (MXN). Obligatorio (NOT NULL) e inmutable tras confirmación.';
COMMENT ON COLUMN public.order_admin_accounting.agreed_final_amount IS
  'Importe final acordado con el cliente para la modalidad elegida (MXN). Obligatorio (NOT NULL), coherente con orders.total y en Modo A coincide exactamente con original_amount.';
COMMENT ON COLUMN public.order_admin_accounting.commission_absorption_mode IS
  'Modo de absorción vigente al registrar el pedido: pc_forever_100 (Modo A), customer_100 (Modo B) o shared (Modo C).';
COMMENT ON COLUMN public.order_admin_accounting.merchant_absorption_pct IS
  'Porcentaje de comisión absorbido por PC Forever en este pedido (0..100).';
COMMENT ON COLUMN public.order_admin_accounting.customer_absorption_pct IS
  'Porcentaje de comisión absorbido por el cliente en este pedido (0..100).';
COMMENT ON COLUMN public.order_admin_accounting.customer_absorbed_commission_amount IS
  'Importe de comisión absorbido por el cliente (MXN). En Modo A es estrictamente $0.00.';
COMMENT ON COLUMN public.order_admin_accounting.merchant_absorbed_commission_amount IS
  'Importe de comisión absorbido por PC Forever (MXN). En Modo B es estrictamente $0.00.';

-- -----------------------------------------------------------------------------
-- 6. Backfill seguro e idempotente de pedidos históricos (ANTES de NOT NULL/CHECKs)
-- -----------------------------------------------------------------------------
-- Cubre TODOS los estados (`pending`, `paid`, `shipped`, `delivered`, `cancelled`),
-- efectivo/transferencia/apartado/convenir, tarjeta/enlace/MSI y métodos legados
-- (`clip`, `clip_msi`), protegiendo contra `internal_commission_amount IS NULL`
-- mediante `COALESCE(..., 0)` y sin modificar jamás `orders.total`,
-- `internal_commission_amount` ni `estimated_net_amount`.

UPDATE public.order_admin_accounting a
SET
  modality_key_snapshot = COALESCE(
    a.modality_key_snapshot,
    private.resolve_order_modality_key(o.payment_method, o.msi_months)
  ),
  original_amount = COALESCE(a.original_amount, o.total),
  agreed_final_amount = COALESCE(a.agreed_final_amount, o.total),
  commission_absorption_mode = CASE
    WHEN a.commission_absorption_mode IN ('pc_forever_100', 'customer_100', 'shared')
      THEN a.commission_absorption_mode
    ELSE 'pc_forever_100'
  END,
  merchant_absorption_pct = CASE
    WHEN a.commission_absorption_mode = 'pc_forever_100' THEN 100
    ELSE a.merchant_absorption_pct
  END,
  customer_absorption_pct = CASE
    WHEN a.commission_absorption_mode = 'pc_forever_100' THEN 0
    ELSE a.customer_absorption_pct
  END,
  customer_absorbed_commission_amount = CASE
    WHEN a.commission_absorption_mode = 'pc_forever_100' THEN 0
    ELSE COALESCE(a.customer_absorbed_commission_amount, 0)
  END,
  merchant_absorbed_commission_amount = CASE
    WHEN a.commission_absorption_mode = 'pc_forever_100'
      THEN GREATEST(0, COALESCE(a.internal_commission_amount, 0))
    ELSE GREATEST(0, COALESCE(a.merchant_absorbed_commission_amount, 0))
  END
FROM public.orders o
WHERE o.id = a.order_id
  AND (
    a.original_amount IS NULL
    OR a.agreed_final_amount IS NULL
    OR (
      a.modality_key_snapshot IS NULL
      AND private.resolve_order_modality_key(o.payment_method, o.msi_months) IS NOT NULL
    )
    OR (
      a.commission_absorption_mode = 'pc_forever_100'
      AND (
        a.merchant_absorption_pct IS DISTINCT FROM 100
        OR a.customer_absorption_pct IS DISTINCT FROM 0
        OR a.customer_absorbed_commission_amount IS DISTINCT FROM 0
        OR a.merchant_absorbed_commission_amount IS DISTINCT FROM GREATEST(0, COALESCE(a.internal_commission_amount, 0))
      )
    )
  );

-- -----------------------------------------------------------------------------
-- 7. Endurecer `original_amount` y `agreed_final_amount` como NOT NULL tras backfill
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  v_null_count bigint;
BEGIN
  SELECT count(*) INTO v_null_count
  FROM public.order_admin_accounting
  WHERE original_amount IS NULL OR agreed_final_amount IS NULL;

  IF v_null_count > 0 THEN
    RAISE EXCEPTION 'Existen % filas en order_admin_accounting con original_amount o agreed_final_amount NULL tras el backfill histórico', v_null_count
      USING ERRCODE = '23502';
  END IF;
END $$;

ALTER TABLE public.order_admin_accounting
  ALTER COLUMN original_amount SET NOT NULL,
  ALTER COLUMN agreed_final_amount SET NOT NULL;

-- -----------------------------------------------------------------------------
-- 8. Restricciones CHECK estrictas por modo (A, B y C) en `public.order_admin_accounting`
-- -----------------------------------------------------------------------------

ALTER TABLE public.order_admin_accounting
  DROP CONSTRAINT IF EXISTS order_admin_accounting_modality_key_valid,
  DROP CONSTRAINT IF EXISTS order_admin_accounting_absorption_mode_valid,
  DROP CONSTRAINT IF EXISTS order_admin_accounting_absorption_pcts_valid,
  DROP CONSTRAINT IF EXISTS order_admin_accounting_absorption_amounts_valid;

ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_modality_key_valid
  CHECK (
    modality_key_snapshot IS NULL
    OR modality_key_snapshot IN (
      'tarjeta_debito',
      'tarjeta_credito',
      'enlace_pago',
      'msi_3',
      'msi_6',
      'msi_9',
      'msi_12',
      'msi_18',
      'msi_24'
    )
  );

ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_absorption_mode_valid
  CHECK (commission_absorption_mode IN ('pc_forever_100', 'customer_100', 'shared'));

ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_absorption_pcts_valid
  CHECK (
    merchant_absorption_pct >= 0
    AND merchant_absorption_pct <= 100
    AND customer_absorption_pct >= 0
    AND customer_absorption_pct <= 100
    AND merchant_absorption_pct + customer_absorption_pct = 100
    AND (
      (commission_absorption_mode = 'pc_forever_100' AND merchant_absorption_pct = 100 AND customer_absorption_pct = 0)
      OR (commission_absorption_mode = 'customer_100' AND merchant_absorption_pct = 0 AND customer_absorption_pct = 100)
      OR (
        commission_absorption_mode = 'shared'
        AND merchant_absorption_pct > 0 AND merchant_absorption_pct < 100
        AND customer_absorption_pct > 0 AND customer_absorption_pct < 100
      )
    )
  );

-- Coherencia monetaria estricta por modo + tolerancia justificada de redondeo en centavos:
--   - En redondeo en dos pasos (comisión porcentual + fija -> IVA) la discrepancia máxima
--     verificada analíticamente y por barrido sobre 1,890 escenarios en Modo C es <= $0.01;
--     se establece cota <= 0.02 MXN para cubrir redondeos de frontera en ambos pasos.
--   - Modo A (`pc_forever_100`): cliente absorbe exactamente $0.00, `agreed_final_amount = original_amount`
--     exacto y comercio absorbe el total de la comisión interna (<= $0.01).
--   - Modo B (`customer_100`): comercio absorbe exactamente $0.00 y cliente absorbe el total
--     de la comisión interna (<= $0.02).
--   - Modo C (`shared`): distribución proporcional verificada contra `customer_absorption_pct`
--     y `merchant_absorption_pct` dentro de tolerancia de redondeo <= $0.02.
ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_absorption_amounts_valid
  CHECK (
    original_amount >= 0
    AND agreed_final_amount >= 0
    AND agreed_final_amount >= original_amount
    AND customer_absorbed_commission_amount >= 0
    AND merchant_absorbed_commission_amount >= 0
    AND abs((agreed_final_amount - original_amount) - customer_absorbed_commission_amount) <= 0.01
    AND abs(
      (customer_absorbed_commission_amount + merchant_absorbed_commission_amount)
      - COALESCE(internal_commission_amount, 0)
    ) <= 0.02
    AND (
      (
        commission_absorption_mode = 'pc_forever_100'
        AND customer_absorbed_commission_amount = 0
        AND agreed_final_amount = original_amount
        AND abs(merchant_absorbed_commission_amount - GREATEST(0, COALESCE(internal_commission_amount, 0))) <= 0.01
      )
      OR (
        commission_absorption_mode = 'customer_100'
        AND merchant_absorbed_commission_amount = 0
        AND abs(customer_absorbed_commission_amount - GREATEST(0, COALESCE(internal_commission_amount, 0))) <= 0.02
      )
      OR (
        commission_absorption_mode = 'shared'
        AND abs(
          customer_absorbed_commission_amount
          - round(GREATEST(0, COALESCE(internal_commission_amount, 0)) * customer_absorption_pct / 100.0, 2)
        ) <= 0.02
        AND abs(
          merchant_absorbed_commission_amount
          - round(GREATEST(0, COALESCE(internal_commission_amount, 0)) * merchant_absorption_pct / 100.0, 2)
        ) <= 0.02
      )
    )
  );

-- -----------------------------------------------------------------------------
-- 9. Trigger de coherencia cruzada (`agreed_final_amount` vs `orders.total`)
--    e inmutabilidad del snapshot contable tras salir de `pending`
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.validate_order_accounting_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order record;
BEGIN
  SELECT o.id, o.status, o.total
  INTO v_order
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado a order_admin_accounting', NEW.order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF abs(NEW.agreed_final_amount - v_order.total) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia contable: agreed_final_amount (%) no coincide con orders.total (%) para el pedido %',
      NEW.agreed_final_amount, v_order.total, NEW.order_id
      USING ERRCODE = '22023';
  END IF;

  -- Una vez confirmado, enviado, entregado o cancelado el pedido, el snapshot contable
  -- permanece estrictamente inmutable; únicamente pueden actualizarse campos operativos/conciliación
  -- (`paid_by`, `cancelled_by`, `cancellation_reason`, `admin_notes`, `actual_commission_amount`,
  -- `actual_net_amount`, `commission_reconciled_at`).
  IF TG_OP = 'UPDATE' AND v_order.status <> 'pending' THEN
    IF NEW.modality_key_snapshot IS DISTINCT FROM OLD.modality_key_snapshot
       OR NEW.original_amount IS DISTINCT FROM OLD.original_amount
       OR NEW.agreed_final_amount IS DISTINCT FROM OLD.agreed_final_amount
       OR NEW.commission_absorption_mode IS DISTINCT FROM OLD.commission_absorption_mode
       OR NEW.merchant_absorption_pct IS DISTINCT FROM OLD.merchant_absorption_pct
       OR NEW.customer_absorption_pct IS DISTINCT FROM OLD.customer_absorption_pct
       OR NEW.customer_absorbed_commission_amount IS DISTINCT FROM OLD.customer_absorbed_commission_amount
       OR NEW.merchant_absorbed_commission_amount IS DISTINCT FROM OLD.merchant_absorbed_commission_amount
       OR NEW.internal_commission_pct IS DISTINCT FROM OLD.internal_commission_pct
       OR NEW.internal_commission_amount IS DISTINCT FROM OLD.internal_commission_amount
       OR NEW.estimated_net_amount IS DISTINCT FROM OLD.estimated_net_amount
       OR NEW.payment_base_fee_pct IS DISTINCT FROM OLD.payment_base_fee_pct
       OR NEW.payment_additional_msi_pct IS DISTINCT FROM OLD.payment_additional_msi_pct
       OR NEW.payment_fixed_fee_mxn IS DISTINCT FROM OLD.payment_fixed_fee_mxn
       OR NEW.payment_fee_iva_pct IS DISTINCT FROM OLD.payment_fee_iva_pct THEN
      RAISE EXCEPTION 'El snapshot contable del pedido % es inmutable fuera del estado pendiente (estado actual: %)',
        NEW.order_id, v_order.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_order_accounting_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_order_accounting_integrity() TO service_role;

DROP TRIGGER IF EXISTS trg_order_accounting_validate_integrity ON public.order_admin_accounting;
CREATE TRIGGER trg_order_accounting_validate_integrity
  BEFORE INSERT OR UPDATE ON public.order_admin_accounting
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_accounting_integrity();

-- -----------------------------------------------------------------------------
-- 10. Actualización atómica de RPCs de pedidos manuales (sin tocar migración 03)
-- -----------------------------------------------------------------------------
-- Nota de auditoría:
--   - `create_manual_order_atomic` y `update_pending_manual_order_atomic`
--     invocan la versión actualizada de `private.compute_order_internal_commission`
--     (que respeta `commission_absorption_policies` por modalidad) y escriben las
--     8 columnas de snapshot atómicamente bajo el candado contractual Modo A.
--   - `update_pending_manual_order_atomic`, `confirm_manual_order_payment_atomic`
--     y `cancel_manual_order_atomic` validan `IF NOT FOUND` tras actualizar
--     `public.order_admin_accounting`, fallando con `P0002` en lugar de completar
--     silenciosamente si faltase la fila contable.
--   - Se preservan intactos: idempotencia, concurrencia optimista, descuento y
--     restauración exacta de inventario, historial `order_events`, cero
--     reembolsos automáticos y privilegios mínimos de migración 04.

CREATE OR REPLACE FUNCTION public.create_manual_order_atomic(
  p_payload jsonb,
  p_operation_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_payload_hash text := md5(coalesce(p_payload::text, ''));
  v_existing record;
  v_user_id uuid;
  v_customer_name text;
  v_customer_phone text;
  v_customer_email text;
  v_sales_channel text;
  v_shipping_method text;
  v_shipping_address text;
  v_shipping_postal_code text;
  v_shipping_references text;
  v_shipping_carrier text;
  v_tracking_number text;
  v_shipping_cost numeric(12,2);
  v_shipping_cost_pending boolean;
  v_payment_method text;
  v_payment_channel text;
  v_msi_months integer;
  v_payment_reference text;
  v_discount_amount numeric(12,2);
  v_discount_reason text;
  v_notes text;
  v_admin_notes text;
  v_prepared record;
  v_total numeric(12,2);
  v_comm record;
  v_modality_key text;
  v_order_number text;
  v_order_id uuid;
  v_line jsonb;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para idempotencia'
      USING ERRCODE = '22023';
  END IF;

  -- Serializar solicitudes duplicadas con la misma clave de operación
  PERFORM pg_advisory_xact_lock(hashtext('pcforever:create_order:' || v_op_key));

  SELECT
    o.id,
    o.order_number,
    o.status,
    o.total,
    (
      SELECT e.metadata ->> 'payload_hash'
      FROM public.order_events e
      WHERE e.order_id = o.id
        AND e.operation_key = v_op_key
        AND e.event_type = 'created'
      LIMIT 1
    ) AS prev_payload_hash
  INTO v_existing
  FROM public.order_admin_accounting a
  JOIN public.orders o ON o.id = a.order_id
  WHERE a.creation_operation_key = v_op_key;

  IF FOUND THEN
    IF v_existing.prev_payload_hash IS NOT NULL
       AND v_existing.prev_payload_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para crear un pedido diferente'
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_existing.id,
      'order_number', v_existing.order_number,
      'status', v_existing.status,
      'total', v_existing.total
    );
  END IF;

  -- Validar datos del cliente (nombre y teléfono obligatorios; correo opcional; sin cuentas falsas)
  v_customer_name := nullif(btrim(coalesce(p_payload ->> 'customer_name', '')), '');
  v_customer_phone := nullif(btrim(coalesce(p_payload ->> 'customer_phone', '')), '');
  v_customer_email := nullif(lower(btrim(coalesce(p_payload ->> 'customer_email', ''))), '');

  IF v_customer_name IS NULL OR length(v_customer_name) < 2 THEN
    RAISE EXCEPTION 'El nombre completo del cliente es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF v_customer_phone IS NULL OR length(regexp_replace(v_customer_phone, '\D', '', 'g')) < 8 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (mínimo 8 dígitos)' USING ERRCODE = '22023';
  END IF;
  IF v_customer_email IS NOT NULL AND v_customer_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'El correo electrónico opcional tiene un formato inválido' USING ERRCODE = '22023';
  END IF;

  -- Vincular únicamente por UUID real verificado en auth.users (nunca por correo o teléfono)
  IF nullif(btrim(coalesce(p_payload ->> 'user_id', '')), '') IS NOT NULL THEN
    v_user_id := (p_payload ->> 'user_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    v_user_id := NULL;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), 'whatsapp');
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), 'convenir');
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := coalesce((p_payload ->> 'shipping_cost_pending')::boolean, false);
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE round(coalesce((p_payload ->> 'shipping_cost')::numeric, 0), 2)
  END;

  IF v_shipping_cost < 0 OR v_shipping_cost > 999999.99 THEN
    RAISE EXCEPTION 'El costo de envío no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_shipping_method = 'paqueteria' AND (v_shipping_postal_code IS NULL OR v_shipping_postal_code !~ '^[0-9]{5}$') THEN
    RAISE EXCEPTION 'Los envíos por paquetería requieren un código postal válido de 5 dígitos'
      USING ERRCODE = '22023';
  END IF;
  IF v_shipping_postal_code IS NOT NULL AND v_shipping_postal_code !~ '^[0-9]{5}$' THEN
    RAISE EXCEPTION 'El código postal debe contener exactamente 5 dígitos' USING ERRCODE = '22023';
  END IF;

  v_payment_method := coalesce(nullif(btrim(p_payload ->> 'payment_method'), ''), 'convenir');
  v_payment_channel := coalesce(
    nullif(btrim(p_payload ->> 'payment_channel'), ''),
    CASE
      WHEN v_payment_method IN ('enlace_pago', 'clip') THEN 'enlace_manual'
      WHEN v_payment_method IN ('tarjeta_debito', 'tarjeta_credito', 'msi', 'clip_msi') THEN 'terminal_fisica'
      WHEN v_payment_method = 'transferencia' THEN 'transferencia_bancaria'
      WHEN v_payment_method = 'efectivo' THEN 'mostrador'
      WHEN v_payment_method = 'apartado' THEN 'whatsapp'
      ELSE 'convenir'
    END
  );
  v_msi_months := CASE
    WHEN v_payment_method IN ('msi', 'clip_msi') AND nullif(btrim(coalesce(p_payload ->> 'msi_months', '')), '') IS NOT NULL
      THEN (p_payload ->> 'msi_months')::integer
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := round(coalesce((p_payload ->> 'discount_amount')::numeric, 0), 2);
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount < 0 THEN
    RAISE EXCEPTION 'El descuento administrativo no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  -- Validar y normalizar líneas en servidor
  SELECT * INTO v_prepared FROM private.validate_and_prepare_order_lines(p_payload -> 'items');

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento (%) no puede superar el subtotal (%)',
      v_discount_amount, v_prepared.subtotal_mxn
      USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);
  IF v_total < 0 THEN
    RAISE EXCEPTION 'El total del pedido no puede ser negativo' USING ERRCODE = '22023';
  END IF;

  -- Distinguir registro de venta manual histórica (`is_historical_sale = true`)
  -- frente a nueva oferta comercial vigente en tienda.
  v_is_historical := coalesce((p_payload ->> 'is_historical_sale')::boolean, false);

  IF NOT v_is_historical THEN
    SELECT ss.msi_enabled_months, ss.enabled_payment_methods INTO v_ss FROM public.site_settings ss WHERE ss.id = true;
    IF v_ss.enabled_payment_methods IS NOT NULL
       AND array_length(v_ss.enabled_payment_methods, 1) > 0
       AND NOT (v_payment_method = ANY(v_ss.enabled_payment_methods)) THEN
      RAISE EXCEPTION 'La forma de pago "%" no está habilitada para nuevas ofertas comerciales (marca venta histórica si corresponde)',
        v_payment_method
        USING ERRCODE = '22023';
    END IF;

    -- Validar reglas vigentes de MSI si se eligió pago a meses sin intereses
    IF v_payment_method IN ('msi', 'clip_msi') THEN
      SELECT ps.msi_enabled, ps.msi_min_amount INTO v_ps FROM public.pricing_settings ps WHERE ps.id = true;
      IF NOT coalesce(v_ps.msi_enabled, false) THEN
        RAISE EXCEPTION 'Los meses sin intereses están desactivados en la configuración vigente'
          USING ERRCODE = '22023';
      END IF;
      IF v_msi_months IS NULL OR NOT (v_msi_months = ANY(coalesce(v_ss.msi_enabled_months, ARRAY[]::integer[]))) THEN
        RAISE EXCEPTION 'El plazo MSI seleccionado no está habilitado actualmente' USING ERRCODE = '22023';
      END IF;
      IF v_total < coalesce(v_ps.msi_min_amount, 0) THEN
        RAISE EXCEPTION 'El importe del pedido (%) es menor al mínimo vigente para MSI (%)',
          v_total, v_ps.msi_min_amount
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  -- Calcular comisión interna estimada usando tasas vigentes por modalidad (sin trasladarla al cliente: `fee = 0`, Modo A)
  SELECT * INTO v_comm FROM private.compute_order_internal_commission(
    v_total,
    v_payment_method,
    v_msi_months,
    v_payment_channel
  );
  v_modality_key := private.resolve_order_modality_key(v_payment_method, v_msi_months);

  v_order_number := 'PCF-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.orders_number_seq')::text, 6, '0');

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  INSERT INTO public.orders (
    order_number, user_id, customer_name, customer_email, customer_phone, sales_channel,
    items, subtotal, discount_amount, shipping_cost, shipping_cost_pending, fee, total,
    shipping_method, shipping_address, shipping_postal_code, shipping_references,
    shipping_carrier, tracking_number, payment_method, payment_channel, msi_months, payment_reference,
    status, notes
  )
  VALUES (
    v_order_number, v_user_id, v_customer_name, v_customer_email, v_customer_phone, v_sales_channel,
    v_prepared.items_summary, v_prepared.subtotal_mxn, v_discount_amount, v_shipping_cost,
    v_shipping_cost_pending, 0, v_total,
    v_shipping_method, v_shipping_address, v_shipping_postal_code, v_shipping_references,
    v_shipping_carrier, v_tracking_number, v_payment_method, v_payment_channel, v_msi_months, v_payment_reference,
    'pending', v_notes
  )
  RETURNING id INTO v_order_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    INSERT INTO public.order_items (
      order_id, item_type, product_id, service_id, assembly_quote_id,
      product_slug, sku, name, image_url, inventory_mode_snapshot, requires_sourcing,
      qty, unit_price, discount_amount, line_total, notes, sort_order
    )
    VALUES (
      v_order_id,
      v_line ->> 'item_type',
      nullif(v_line ->> 'product_id', '')::uuid,
      nullif(v_line ->> 'service_id', '')::uuid,
      nullif(v_line ->> 'assembly_quote_id', '')::uuid,
      nullif(v_line ->> 'product_slug', ''),
      nullif(v_line ->> 'sku', ''),
      v_line ->> 'name',
      nullif(v_line ->> 'image_url', ''),
      nullif(v_line ->> 'inventory_mode_snapshot', ''),
      coalesce((v_line ->> 'requires_sourcing')::boolean, false),
      (v_line ->> 'qty')::integer,
      (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'discount_amount')::numeric,
      (v_line ->> 'line_total')::numeric,
      nullif(v_line ->> 'notes', ''),
      (v_line ->> 'sort_order')::integer
    );
  END LOOP;

  -- Persistencia atómica de la contabilidad y las 8 columnas de snapshot de absorción
  -- en la misma transacción (Modo A vigente bajo candado contractual).
  INSERT INTO public.order_admin_accounting (
    order_id, discount_reason, admin_notes,
    payment_base_fee_pct, payment_additional_msi_pct, payment_fixed_fee_mxn, payment_fee_iva_pct,
    payment_channel_snapshot, internal_commission_pct, internal_commission_amount, estimated_net_amount,
    modality_key_snapshot, original_amount, agreed_final_amount,
    commission_absorption_mode, merchant_absorption_pct, customer_absorption_pct,
    customer_absorbed_commission_amount, merchant_absorbed_commission_amount,
    created_by, creation_operation_key
  )
  VALUES (
    v_order_id, v_discount_reason, v_admin_notes,
    v_comm.base_fee_pct, v_comm.additional_msi_pct, v_comm.fixed_fee_mxn, v_comm.fee_iva_pct,
    v_payment_channel, v_comm.total_with_iva_pct, COALESCE(v_comm.commission_amount, 0), v_comm.estimated_net,
    v_modality_key, v_total, v_total,
    'pc_forever_100', 100, 0,
    0, GREATEST(0, COALESCE(v_comm.commission_amount, 0)),
    v_admin_id, v_op_key
  );

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    v_order_id,
    'created',
    NULL,
    'pending',
    v_admin_id,
    v_op_key,
    'Pedido manual registrado en estado pendiente (sin descuento de inventario).',
    jsonb_build_object(
      'sales_channel', v_sales_channel,
      'payment_method', v_payment_method,
      'payment_channel', v_payment_channel,
      'modality_key_snapshot', v_modality_key,
      'commission_absorption_mode', 'pc_forever_100',
      'shipping_method', v_shipping_method,
      'total', v_total,
      'shipping_cost_pending', v_shipping_cost_pending,
      'is_historical_sale', v_is_historical,
      'payload_hash', v_payload_hash
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', v_order_id,
    'order_number', v_order_number,
    'status', 'pending',
    'total', v_total
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_pending_manual_order_atomic(
  p_order_id uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_order record;
  v_user_id uuid;
  v_customer_name text;
  v_customer_phone text;
  v_customer_email text;
  v_sales_channel text;
  v_shipping_method text;
  v_shipping_address text;
  v_shipping_postal_code text;
  v_shipping_references text;
  v_shipping_carrier text;
  v_tracking_number text;
  v_shipping_cost numeric(12,2);
  v_shipping_cost_pending boolean;
  v_payment_method text;
  v_payment_channel text;
  v_msi_months integer;
  v_payment_reference text;
  v_discount_amount numeric(12,2);
  v_discount_reason text;
  v_notes text;
  v_admin_notes text;
  v_prepared record;
  v_total numeric(12,2);
  v_comm record;
  v_modality_key text;
  v_line jsonb;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
  v_expected_updated_at timestamptz;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'Sólo se pueden editar artículos e importes de pedidos en estado pendiente (estado actual: %)',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  -- Control de concurrencia optimista OBLIGATORIO: impide sobrescrituras silenciosas entre administradores
  IF nullif(btrim(coalesce(p_payload ->> 'expected_updated_at', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Se requiere expected_updated_at para guardar cambios con control de concurrencia'
      USING ERRCODE = '22023';
  END IF;
  v_expected_updated_at := (p_payload ->> 'expected_updated_at')::timestamptz;
  IF v_order.updated_at IS DISTINCT FROM v_expected_updated_at THEN
    RAISE EXCEPTION 'El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios'
      USING ERRCODE = '40001';
  END IF;

  v_customer_name := nullif(btrim(coalesce(p_payload ->> 'customer_name', '')), '');
  v_customer_phone := nullif(btrim(coalesce(p_payload ->> 'customer_phone', '')), '');
  v_customer_email := nullif(lower(btrim(coalesce(p_payload ->> 'customer_email', ''))), '');

  IF v_customer_name IS NULL OR length(v_customer_name) < 2 THEN
    RAISE EXCEPTION 'El nombre completo del cliente es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF v_customer_phone IS NULL OR length(regexp_replace(v_customer_phone, '\D', '', 'g')) < 8 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (mínimo 8 dígitos)' USING ERRCODE = '22023';
  END IF;
  IF v_customer_email IS NOT NULL AND v_customer_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'El correo electrónico opcional tiene un formato inválido' USING ERRCODE = '22023';
  END IF;

  IF nullif(btrim(coalesce(p_payload ->> 'user_id', '')), '') IS NOT NULL THEN
    v_user_id := (p_payload ->> 'user_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    v_user_id := NULL;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), v_order.sales_channel);
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), v_order.shipping_method);
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := coalesce((p_payload ->> 'shipping_cost_pending')::boolean, false);
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE round(coalesce((p_payload ->> 'shipping_cost')::numeric, 0), 2)
  END;

  IF v_shipping_cost < 0 OR v_shipping_cost > 999999.99 THEN
    RAISE EXCEPTION 'El costo de envío no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_shipping_method = 'paqueteria' AND (v_shipping_postal_code IS NULL OR v_shipping_postal_code !~ '^[0-9]{5}$') THEN
    RAISE EXCEPTION 'Los envíos por paquetería requieren un código postal válido de 5 dígitos'
      USING ERRCODE = '22023';
  END IF;
  IF v_shipping_postal_code IS NOT NULL AND v_shipping_postal_code !~ '^[0-9]{5}$' THEN
    RAISE EXCEPTION 'El código postal debe contener exactamente 5 dígitos' USING ERRCODE = '22023';
  END IF;

  v_payment_method := coalesce(nullif(btrim(p_payload ->> 'payment_method'), ''), v_order.payment_method);
  v_payment_channel := coalesce(nullif(btrim(p_payload ->> 'payment_channel'), ''), v_order.payment_channel);
  v_msi_months := CASE
    WHEN v_payment_method IN ('msi', 'clip_msi') AND nullif(btrim(coalesce(p_payload ->> 'msi_months', '')), '') IS NOT NULL
      THEN (p_payload ->> 'msi_months')::integer
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := round(coalesce((p_payload ->> 'discount_amount')::numeric, 0), 2);
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount < 0 THEN
    RAISE EXCEPTION 'El descuento administrativo no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prepared FROM private.validate_and_prepare_order_lines(p_payload -> 'items');

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento no puede superar el subtotal del pedido' USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);

  v_is_historical := coalesce((p_payload ->> 'is_historical_sale')::boolean, false);

  IF NOT v_is_historical THEN
    SELECT ss.msi_enabled_months, ss.enabled_payment_methods INTO v_ss FROM public.site_settings ss WHERE ss.id = true;
    IF v_ss.enabled_payment_methods IS NOT NULL
       AND array_length(v_ss.enabled_payment_methods, 1) > 0
       AND NOT (v_payment_method = ANY(v_ss.enabled_payment_methods)) THEN
      RAISE EXCEPTION 'La forma de pago "%" no está habilitada para nuevas ofertas comerciales (marca venta histórica si corresponde)',
        v_payment_method
        USING ERRCODE = '22023';
    END IF;

    IF v_payment_method IN ('msi', 'clip_msi') THEN
      SELECT ps.msi_enabled, ps.msi_min_amount INTO v_ps FROM public.pricing_settings ps WHERE ps.id = true;
      IF NOT coalesce(v_ps.msi_enabled, false) THEN
        RAISE EXCEPTION 'Los meses sin intereses están desactivados en la configuración vigente'
          USING ERRCODE = '22023';
      END IF;
      IF v_msi_months IS NULL OR NOT (v_msi_months = ANY(coalesce(v_ss.msi_enabled_months, ARRAY[]::integer[]))) THEN
        RAISE EXCEPTION 'El plazo MSI seleccionado no está habilitado actualmente' USING ERRCODE = '22023';
      END IF;
      IF v_total < coalesce(v_ps.msi_min_amount, 0) THEN
        RAISE EXCEPTION 'El importe del pedido (%) es menor al mínimo vigente para MSI (%)',
          v_total, v_ps.msi_min_amount
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_comm FROM private.compute_order_internal_commission(
    v_total,
    v_payment_method,
    v_msi_months,
    v_payment_channel
  );
  v_modality_key := private.resolve_order_modality_key(v_payment_method, v_msi_months);

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    user_id = v_user_id,
    customer_name = v_customer_name,
    customer_email = v_customer_email,
    customer_phone = v_customer_phone,
    sales_channel = v_sales_channel,
    items = v_prepared.items_summary,
    subtotal = v_prepared.subtotal_mxn,
    discount_amount = v_discount_amount,
    shipping_cost = v_shipping_cost,
    shipping_cost_pending = v_shipping_cost_pending,
    fee = 0,
    total = v_total,
    shipping_method = v_shipping_method,
    shipping_address = v_shipping_address,
    shipping_postal_code = v_shipping_postal_code,
    shipping_references = v_shipping_references,
    shipping_carrier = v_shipping_carrier,
    tracking_number = v_tracking_number,
    payment_method = v_payment_method,
    payment_channel = v_payment_channel,
    msi_months = v_msi_months,
    payment_reference = v_payment_reference,
    notes = v_notes
  WHERE id = p_order_id;

  DELETE FROM public.order_items WHERE order_id = p_order_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    INSERT INTO public.order_items (
      order_id, item_type, product_id, service_id, assembly_quote_id,
      product_slug, sku, name, image_url, inventory_mode_snapshot, requires_sourcing,
      qty, unit_price, discount_amount, line_total, notes, sort_order
    )
    VALUES (
      p_order_id,
      v_line ->> 'item_type',
      nullif(v_line ->> 'product_id', '')::uuid,
      nullif(v_line ->> 'service_id', '')::uuid,
      nullif(v_line ->> 'assembly_quote_id', '')::uuid,
      nullif(v_line ->> 'product_slug', ''),
      nullif(v_line ->> 'sku', ''),
      v_line ->> 'name',
      nullif(v_line ->> 'image_url', ''),
      nullif(v_line ->> 'inventory_mode_snapshot', ''),
      coalesce((v_line ->> 'requires_sourcing')::boolean, false),
      (v_line ->> 'qty')::integer,
      (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'discount_amount')::numeric,
      (v_line ->> 'line_total')::numeric,
      nullif(v_line ->> 'notes', ''),
      (v_line ->> 'sort_order')::integer
    );
  END LOOP;

  -- Actualización atómica de la contabilidad y las 8 columnas de snapshot de absorción
  -- mientras el pedido permanezca en `pending` (Modo A vigente bajo candado contractual).
  UPDATE public.order_admin_accounting
  SET
    discount_reason = v_discount_reason,
    admin_notes = v_admin_notes,
    payment_base_fee_pct = v_comm.base_fee_pct,
    payment_additional_msi_pct = v_comm.additional_msi_pct,
    payment_fixed_fee_mxn = v_comm.fixed_fee_mxn,
    payment_fee_iva_pct = v_comm.fee_iva_pct,
    payment_channel_snapshot = v_payment_channel,
    internal_commission_pct = v_comm.total_with_iva_pct,
    internal_commission_amount = COALESCE(v_comm.commission_amount, 0),
    estimated_net_amount = v_comm.estimated_net,
    modality_key_snapshot = v_modality_key,
    original_amount = v_total,
    agreed_final_amount = v_total,
    commission_absorption_mode = 'pc_forever_100',
    merchant_absorption_pct = 100,
    customer_absorption_pct = 0,
    customer_absorbed_commission_amount = 0,
    merchant_absorbed_commission_amount = GREATEST(0, COALESCE(v_comm.commission_amount, 0))
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, summary, metadata
  )
  VALUES (
    p_order_id,
    'edited',
    'pending',
    'pending',
    v_admin_id,
    'Pedido pendiente editado por el administrador.',
    jsonb_build_object(
      'previous_total', v_order.total,
      'new_total', v_total,
      'modality_key_snapshot', v_modality_key,
      'commission_absorption_mode', 'pc_forever_100',
      'is_historical_sale', v_is_historical
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'pending',
    'total', v_total
  );
END;
$$;

-- Confirmar pago manualmente (`pending` -> `paid`) con descuento atómico de inventario
-- y verificación obligatoria de existencia de la fila contable (`IF NOT FOUND`).
CREATE OR REPLACE FUNCTION public.confirm_manual_order_payment_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_payment_reference text DEFAULT NULL,
  p_admin_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_order record;
  v_req record;
  v_item record;
  v_prod record;
  v_stock_before integer;
  v_stock_after integer;
  v_deducted_count integer := 0;
  v_backorder_count integer := 0;
  v_confirmed_at timestamptz := now();
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para confirmar el pago'
      USING ERRCODE = '22023';
  END IF;

  -- Bloquear fila del pedido para serializar confirmaciones/cancelaciones concurrentes
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotencia exacta por (order_id, operation_key)
  IF EXISTS (
    SELECT 1 FROM public.order_events e
    WHERE e.order_id = p_order_id AND e.operation_key = v_op_key AND e.event_type = 'payment_confirmed'
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'payment_confirmed_at', v_order.payment_confirmed_at
    );
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'No se puede confirmar el pago porque el pedido ya se encuentra en estado "%"',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = p_order_id) THEN
    RAISE EXCEPTION 'El pedido no contiene artículos registrados' USING ERRCODE = '22023';
  END IF;

  -- Adquirir bloqueos FOR UPDATE sobre todos los productos involucrados en orden determinista (ORDER BY id ASC)
  -- para prevenir deadlocks y condiciones de carrera sobre la última unidad disponible.
  FOR v_req IN
    SELECT oi.product_id, sum(oi.qty)::integer AS total_qty
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'product'
      AND oi.product_id IS NOT NULL
    GROUP BY oi.product_id
    ORDER BY oi.product_id ASC
  LOOP
    SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
    INTO v_prod
    FROM public.products p
    WHERE p.id = v_req.product_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Uno de los productos del pedido ya no existe en el catálogo (ID %)', v_req.product_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_prod.inventory_mode = 'tracked' AND v_prod.stock < v_req.total_qty THEN
      RAISE EXCEPTION 'Inventario insuficiente para "%": disponibles %, requeridos %',
        v_prod.name, v_prod.stock, v_req.total_qty
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  -- Ejecutar descuentos línea por línea y registrar movimientos inmutables
  FOR v_item IN
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'product'
    ORDER BY oi.product_id ASC NULLS LAST, oi.sort_order ASC, oi.id ASC
  LOOP
    IF v_item.product_id IS NULL THEN
      RAISE EXCEPTION 'El artículo de catálogo "%" no tiene producto vinculado válido', v_item.name
        USING ERRCODE = '22023';
    END IF;

    SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
    INTO v_prod
    FROM public.products p
    WHERE p.id = v_item.product_id;

    IF v_prod.inventory_mode = 'tracked' THEN
      v_stock_before := v_prod.stock;
      v_stock_after := v_prod.stock - v_item.qty;
      IF v_stock_after < 0 THEN
        RAISE EXCEPTION 'Inventario insuficiente para "%" durante la confirmación atómica', v_prod.name
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.products
      SET stock = v_stock_after
      WHERE id = v_prod.id;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, notes
      )
      VALUES (
        p_order_id, v_item.id, v_prod.id, v_prod.name, v_prod.sku,
        'sale_deduction', v_item.qty, v_stock_before, v_stock_after, 'tracked',
        v_admin_id, v_op_key, 'Descuento automático al confirmar pago del pedido ' || v_order.order_number
      );

      UPDATE public.order_items
      SET inventory_mode_snapshot = 'tracked', requires_sourcing = false
      WHERE id = v_item.id;

      v_deducted_count := v_deducted_count + 1;

    ELSIF v_prod.inventory_mode = 'backorder' THEN
      -- Producto sobre pedido: nunca crea inventario negativo ni cambia a tracked
      UPDATE public.order_items
      SET inventory_mode_snapshot = 'backorder', requires_sourcing = true
      WHERE id = v_item.id;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, notes
      )
      VALUES (
        p_order_id, v_item.id, v_prod.id, v_prod.name, v_prod.sku,
        'backorder_noted', v_item.qty, NULL, NULL, 'backorder',
        v_admin_id, v_op_key, 'Producto sobre pedido: requiere abastecimiento con proveedor (sin descuento de stock).'
      );

      v_backorder_count := v_backorder_count + 1;

    ELSE
      -- `untracked`: no modifica inventario
      UPDATE public.order_items
      SET inventory_mode_snapshot = 'untracked', requires_sourcing = false
      WHERE id = v_item.id;
    END IF;
  END LOOP;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = 'paid',
    payment_confirmed_at = v_confirmed_at,
    payment_reference = coalesce(nullif(btrim(coalesce(p_payment_reference, '')), ''), payment_reference)
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    paid_by = v_admin_id,
    admin_notes = CASE
      WHEN nullif(btrim(coalesce(p_admin_notes, '')), '') IS NOT NULL
        THEN coalesce(admin_notes || E'\n', '') || btrim(p_admin_notes)
      ELSE admin_notes
    END
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'payment_confirmed',
    'pending',
    'paid',
    v_admin_id,
    v_op_key,
    'Pago confirmado manualmente por el administrador.',
    jsonb_build_object(
      'deducted_lines', v_deducted_count,
      'backorder_lines', v_backorder_count,
      'payment_reference', nullif(btrim(coalesce(p_payment_reference, '')), '')
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'paid',
    'payment_confirmed_at', v_confirmed_at,
    'deducted_lines', v_deducted_count,
    'backorder_lines', v_backorder_count
  );
END;
$$;

-- Cancelar pedido elegible (`pending` o `paid`) restaurando únicamente movimientos descontados
-- y verificando obligatoriamente la existencia de la fila contable (`IF NOT FOUND`).
CREATE OR REPLACE FUNCTION public.cancel_manual_order_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_order record;
  v_mov record;
  v_prod record;
  v_stock_before integer;
  v_stock_after integer;
  v_restored_count integer := 0;
  v_restored_units integer := 0;
  v_cancelled_at timestamptz := now();
  v_note text;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para cancelar el pedido'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotencia exacta por (order_id, operation_key)
  IF EXISTS (
    SELECT 1 FROM public.order_events e
    WHERE e.order_id = p_order_id AND e.operation_key = v_op_key AND e.event_type = 'cancelled'
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'cancelled_at', v_order.cancelled_at
    );
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'El pedido ya fue cancelado previamente' USING ERRCODE = '42501';
  END IF;

  IF v_order.status IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'No se puede cancelar un pedido ya enviado o entregado en el flujo ordinario sin comprobar devolución física'
      USING ERRCODE = '42501';
  END IF;

  -- Si el pedido ya había descontado inventario (`paid`), restaurar EXACTAMENTE desde los movimientos
  -- originales de tipo `sale_deduction` sin depender del modo de inventario actual del producto.
  IF v_order.status = 'paid' THEN
    -- Bloqueo determinista de productos afectados (ORDER BY product_id ASC)
    FOR v_mov IN
      SELECT m.*
      FROM public.order_inventory_movements m
      WHERE m.order_id = p_order_id
        AND m.movement_type = 'sale_deduction'
        AND NOT EXISTS (
          SELECT 1 FROM public.order_inventory_movements r
          WHERE r.reversed_movement_id = m.id
            AND r.movement_type = 'cancellation_restoration'
        )
      ORDER BY m.product_id ASC NULLS FIRST, m.id ASC
    LOOP
      IF v_mov.product_id IS NULL THEN
        RAISE EXCEPTION 'El producto original "%" del movimiento % fue eliminado del catálogo; requiere revisión manual antes de cancelar',
          v_mov.product_name_snapshot, v_mov.id
          USING ERRCODE = 'P0002';
      END IF;

      SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
      INTO v_prod
      FROM public.products p
      WHERE p.id = v_mov.product_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'El producto original "%" ya no existe en el catálogo; requiere revisión manual antes de cancelar',
          v_mov.product_name_snapshot
          USING ERRCODE = 'P0002';
      END IF;

      v_stock_before := v_prod.stock;
      v_stock_after := v_prod.stock + v_mov.quantity;

      UPDATE public.products
      SET stock = v_stock_after
      WHERE id = v_prod.id;

      v_note := CASE
        WHEN v_prod.inventory_mode <> v_mov.inventory_mode_at_movement THEN
          'Restauración exacta por cancelación basada en movimiento original (el modo actual cambió de '
          || v_mov.inventory_mode_at_movement || ' a ' || v_prod.inventory_mode || ').'
        ELSE
          'Restauración exacta de inventario al cancelar pedido pagado ' || v_order.order_number || '.'
      END;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, reversed_movement_id, notes
      )
      VALUES (
        p_order_id, v_mov.order_item_id, v_prod.id, v_mov.product_name_snapshot, v_mov.product_sku_snapshot,
        'cancellation_restoration', v_mov.quantity, v_stock_before, v_stock_after, v_prod.inventory_mode,
        v_admin_id, v_op_key, v_mov.id, v_note
      );

      v_restored_count := v_restored_count + 1;
      v_restored_units := v_restored_units + v_mov.quantity;
    END LOOP;
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = 'cancelled',
    cancelled_at = v_cancelled_at
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    cancelled_by = v_admin_id,
    cancellation_reason = v_reason
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'cancelled',
    v_order.status,
    'cancelled',
    v_admin_id,
    v_op_key,
    CASE
      WHEN v_order.status = 'paid' THEN
        'Pedido pagado cancelado (sin reembolso automático); inventario descontado restaurado.'
      ELSE
        'Pedido pendiente cancelado sin afectar inventario.'
    END,
    jsonb_build_object(
      'reason', v_reason,
      'restored_movements', v_restored_count,
      'restored_units', v_restored_units
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'cancelled',
    'cancelled_at', v_cancelled_at,
    'restored_movements', v_restored_count,
    'restored_units', v_restored_units
  );
END;
$$;

-- Reaplicar privilegios mínimos exactos de migración 04 sobre las 4 RPCs actualizadas
REVOKE ALL ON FUNCTION public.create_manual_order_atomic(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_order_atomic(jsonb, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) TO authenticated, service_role;

COMMIT;
