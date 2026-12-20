-- =============================================================================
-- PCForeverMX — Migración Canónica 03: Pedidos Manuales, Inventario Transaccional e Historial
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.4.A).
-- Estrategia elegida: actualización directa del paquete canónico (6 migraciones),
-- ya que ninguna migración ha sido ejecutada aún sobre una base de datos real.
--
-- Incluye:
--   - Secuencia `public.orders_number_seq` para folios secuenciales `PCF-YYYY-NNNNNN`.
--   - `public.orders`: datos comerciales y de entrega visibles al cliente autenticado
--     dueño del pedido (sin comisiones internas ni notas privadas). Correo opcional,
--     clientes invitados (`user_id IS NULL`), origen de venta, envío pendiente vs gratis.
--   - `public.order_items`: copia histórica normalizada de artículos (producto de
--     catálogo, servicio, ensamble personalizado o concepto manual).
--   - `public.order_admin_accounting`: contabilidad interna exclusivamente admin
--     (comisiones internas, importe neto estimado, motivo de descuento, notas admin,
--     clave de operación de creación para idempotencia y actores responsables).
--   - `public.order_inventory_movements`: libro inmutable append-only de movimientos
--     de inventario (`sale_deduction`, `cancellation_restoration`, `backorder_noted`)
--     con índices únicos parciales que impiden descuentos o devoluciones duplicadas.
--   - `public.order_events`: historial inmutable append-only de creación, ediciones,
--     confirmaciones de pago, cambios de estado y cancelaciones.
--   - 7 funciones RPC transaccionales en PostgreSQL (resolución de M1 con bloqueos
--     `FOR UPDATE` deterministas por UUID ascendente, validación atómica de stock e
--     idempotencia por `operation_key`).
--
-- Garantías de alcance:
--   - Cero columnas o tablas de pagos directos CLIP, webhooks, OTP ni Resend.
--   - Conserva las tasas, comisiones, IVA y plazos MSI vigentes sin alteraciones.
-- =============================================================================

BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.orders_number_seq START WITH 1 INCREMENT BY 1;

-- -----------------------------------------------------------------------------
-- 1. Pedidos (`public.orders`) — información general y visible al propietario
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_email text,
  customer_phone text NOT NULL,
  sales_channel text NOT NULL DEFAULT 'whatsapp',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12,2) NOT NULL DEFAULT 0,
  discount_amount numeric(12,2) NOT NULL DEFAULT 0,
  shipping_cost numeric(12,2) NOT NULL DEFAULT 0,
  shipping_cost_pending boolean NOT NULL DEFAULT false,
  fee numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL DEFAULT 0,
  shipping_method text NOT NULL DEFAULT 'convenir',
  shipping_address text,
  shipping_postal_code text,
  shipping_references text,
  shipping_carrier text,
  tracking_number text,
  payment_method text NOT NULL DEFAULT 'convenir',
  payment_channel text NOT NULL DEFAULT 'convenir',
  msi_months integer,
  payment_reference text,
  payment_confirmed_at timestamptz,
  cancelled_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_customer_name_non_empty CHECK (btrim(customer_name) <> ''),
  CONSTRAINT orders_customer_phone_non_empty CHECK (btrim(customer_phone) <> ''),
  CONSTRAINT orders_customer_email_valid CHECK (
    customer_email IS NULL OR (btrim(customer_email) <> '' AND customer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
  ),
  CONSTRAINT orders_sales_channel_valid CHECK (
    sales_channel IN ('whatsapp', 'facebook_marketplace', 'local', 'web', 'otro')
  ),
  CONSTRAINT orders_status_valid CHECK (
    status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled')
  ),
  CONSTRAINT orders_shipping_method_valid CHECK (
    shipping_method IN ('recoger_tienda', 'convenir', 'uber', 'paqueteria')
  ),
  CONSTRAINT orders_shipping_postal_code_valid CHECK (
    shipping_postal_code IS NULL OR shipping_postal_code ~ '^[0-9]{5}$'
  ),
  CONSTRAINT orders_payment_method_valid CHECK (
    payment_method IN (
      'efectivo',
      'transferencia',
      'tarjeta_debito',
      'tarjeta_credito',
      'msi',
      'enlace_pago',
      'apartado',
      'convenir',
      'clip',
      'clip_msi'
    )
  ),
  CONSTRAINT orders_payment_channel_valid CHECK (
    payment_channel IN (
      'mostrador',
      'terminal_fisica',
      'enlace_manual',
      'transferencia_bancaria',
      'whatsapp',
      'otro',
      'convenir'
    )
  ),
  CONSTRAINT orders_msi_months_valid CHECK (
    msi_months IS NULL OR msi_months IN (3, 6, 9, 12, 18, 24)
  ),
  CONSTRAINT orders_amounts_non_negative CHECK (
    subtotal >= 0 AND discount_amount >= 0 AND shipping_cost >= 0 AND fee >= 0 AND total >= 0
  ),
  CONSTRAINT orders_discount_within_subtotal CHECK (discount_amount <= subtotal),
  CONSTRAINT orders_shipping_pending_zero_cost CHECK (NOT shipping_cost_pending OR shipping_cost = 0),
  CONSTRAINT orders_items_is_array CHECK (jsonb_typeof(items) = 'array')
);

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON public.orders (user_id);
CREATE INDEX IF NOT EXISTS orders_status_idx ON public.orders (status);
CREATE INDEX IF NOT EXISTS orders_sales_channel_idx ON public.orders (sales_channel);
CREATE INDEX IF NOT EXISTS orders_payment_method_idx ON public.orders (payment_method);
CREATE INDEX IF NOT EXISTS orders_shipping_method_idx ON public.orders (shipping_method);
CREATE INDEX IF NOT EXISTS orders_created_at_idx ON public.orders (created_at DESC);

DROP TRIGGER IF EXISTS update_orders_updated_at ON public.orders;
CREATE TRIGGER update_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 2. Artículos históricos del pedido (`public.order_items`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  item_type text NOT NULL DEFAULT 'product',
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
  assembly_quote_id uuid REFERENCES public.assembly_quotes(id) ON DELETE SET NULL,
  product_slug text,
  sku text,
  name text NOT NULL,
  image_url text,
  inventory_mode_snapshot text,
  requires_sourcing boolean NOT NULL DEFAULT false,
  qty integer NOT NULL,
  unit_price numeric(12,2) NOT NULL,
  discount_amount numeric(12,2) NOT NULL DEFAULT 0,
  line_total numeric(12,2) NOT NULL,
  notes text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_items_type_valid CHECK (item_type IN ('product', 'service', 'assembly', 'manual')),
  CONSTRAINT order_items_name_non_empty CHECK (btrim(name) <> ''),
  CONSTRAINT order_items_inventory_mode_valid CHECK (
    inventory_mode_snapshot IS NULL OR inventory_mode_snapshot IN ('tracked', 'backorder', 'untracked')
  ),
  CONSTRAINT order_items_qty_range CHECK (qty >= 1 AND qty <= 100),
  CONSTRAINT order_items_amounts_valid CHECK (
    unit_price >= 0 AND unit_price <= 9999999.99
    AND discount_amount >= 0
    AND line_total >= 0
  )
);

CREATE INDEX IF NOT EXISTS order_items_order_id_idx ON public.order_items (order_id, sort_order);
CREATE INDEX IF NOT EXISTS order_items_product_id_idx ON public.order_items (product_id) WHERE product_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. Contabilidad y metadatos privados administrativos (`public.order_admin_accounting`)
--    (Aislada de `public.orders` para que ningún cliente vea comisiones ni notas internas)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_admin_accounting (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  discount_reason text,
  admin_notes text,
  payment_base_fee_pct numeric(10,6) NOT NULL DEFAULT 0,
  payment_additional_msi_pct numeric(10,6) NOT NULL DEFAULT 0,
  payment_fixed_fee_mxn numeric(10,2) NOT NULL DEFAULT 0,
  payment_fee_iva_pct numeric(10,6) NOT NULL DEFAULT 0,
  payment_channel_snapshot text,
  internal_commission_pct numeric(10,6) NOT NULL DEFAULT 0,
  internal_commission_amount numeric(12,2) NOT NULL DEFAULT 0,
  estimated_net_amount numeric(12,2) NOT NULL DEFAULT 0,
  actual_commission_amount numeric(12,2),
  actual_net_amount numeric(12,2),
  commission_reconciled_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  paid_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  cancelled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  cancellation_reason text,
  creation_operation_key text NOT NULL UNIQUE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_admin_accounting_rates_valid CHECK (
    payment_base_fee_pct >= 0 AND payment_base_fee_pct < 100
    AND payment_additional_msi_pct >= 0 AND payment_additional_msi_pct < 100
    AND payment_fixed_fee_mxn >= 0 AND payment_fixed_fee_mxn <= 9999.99
    AND payment_fee_iva_pct >= 0 AND payment_fee_iva_pct <= 50
    AND internal_commission_pct >= 0 AND internal_commission_pct < 100
    AND internal_commission_amount >= 0
    AND (actual_commission_amount IS NULL OR actual_commission_amount >= 0)
    AND (actual_net_amount IS NULL OR (actual_net_amount >= -9999999.99 AND actual_net_amount <= 9999999.99))
    AND (
      payment_channel_snapshot IS NULL
      OR payment_channel_snapshot IN (
        'mostrador',
        'terminal_fisica',
        'enlace_manual',
        'transferencia_bancaria',
        'whatsapp',
        'otro',
        'convenir'
      )
    )
  )
);

DROP TRIGGER IF EXISTS update_order_admin_accounting_updated_at ON public.order_admin_accounting;
CREATE TRIGGER update_order_admin_accounting_updated_at
  BEFORE UPDATE ON public.order_admin_accounting
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 4. Movimientos inmutables de inventario (`public.order_inventory_movements`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  order_item_id uuid NOT NULL REFERENCES public.order_items(id) ON DELETE RESTRICT,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  product_name_snapshot text NOT NULL,
  product_sku_snapshot text,
  movement_type text NOT NULL,
  quantity integer NOT NULL,
  stock_before integer,
  stock_after integer,
  inventory_mode_at_movement text NOT NULL,
  admin_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  operation_key text NOT NULL,
  reversed_movement_id uuid REFERENCES public.order_inventory_movements(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_inv_mov_type_valid CHECK (
    movement_type IN ('sale_deduction', 'cancellation_restoration', 'backorder_noted')
  ),
  CONSTRAINT order_inv_mov_qty_positive CHECK (quantity > 0),
  CONSTRAINT order_inv_mov_mode_valid CHECK (
    inventory_mode_at_movement IN ('tracked', 'backorder', 'untracked')
  ),
  CONSTRAINT order_inv_mov_stock_non_negative CHECK (
    (stock_before IS NULL OR stock_before >= 0) AND (stock_after IS NULL OR stock_after >= 0)
  ),
  CONSTRAINT order_inv_mov_reversal_ref_required CHECK (
    (movement_type = 'cancellation_restoration' AND reversed_movement_id IS NOT NULL)
    OR (movement_type <> 'cancellation_restoration' AND reversed_movement_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS order_inv_mov_order_id_idx
  ON public.order_inventory_movements (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS order_inv_mov_product_id_idx
  ON public.order_inventory_movements (product_id, created_at DESC)
  WHERE product_id IS NOT NULL;

-- Restricciones únicas parciales: garantizan a nivel motor SQL cero descuentos ni devoluciones duplicadas
CREATE UNIQUE INDEX IF NOT EXISTS order_inv_mov_unique_deduction_idx
  ON public.order_inventory_movements (order_id, order_item_id)
  WHERE movement_type = 'sale_deduction';

CREATE UNIQUE INDEX IF NOT EXISTS order_inv_mov_unique_restoration_idx
  ON public.order_inventory_movements (reversed_movement_id)
  WHERE movement_type = 'cancellation_restoration' AND reversed_movement_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS order_inv_mov_unique_backorder_idx
  ON public.order_inventory_movements (order_id, order_item_id)
  WHERE movement_type = 'backorder_noted';

-- -----------------------------------------------------------------------------
-- 5. Historial administrativo inmutable (`public.order_events`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  admin_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  operation_key text,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_events_type_valid CHECK (
    event_type IN (
      'created',
      'edited',
      'payment_confirmed',
      'status_changed',
      'cancelled',
      'operational_updated'
    )
  ),
  CONSTRAINT order_events_status_valid CHECK (
    (from_status IS NULL OR from_status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled'))
    AND (to_status IS NULL OR to_status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled'))
  ),
  CONSTRAINT order_events_summary_non_empty CHECK (btrim(summary) <> '')
);

CREATE INDEX IF NOT EXISTS order_events_order_id_idx
  ON public.order_events (order_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS order_events_order_op_unique_idx
  ON public.order_events (order_id, operation_key)
  WHERE operation_key IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 6. Triggers de inmutabilidad e integridad de pedidos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.block_immutable_order_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Los registros históricos de inventario y auditoría de pedidos son inmutables'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_order_inv_mov_immutable ON public.order_inventory_movements;
CREATE TRIGGER trg_order_inv_mov_immutable
  BEFORE UPDATE OR DELETE ON public.order_inventory_movements
  FOR EACH ROW
  EXECUTE FUNCTION private.block_immutable_order_audit_mutation();

DROP TRIGGER IF EXISTS trg_order_events_immutable ON public.order_events;
CREATE TRIGGER trg_order_events_immutable
  BEFORE UPDATE OR DELETE ON public.order_events
  FOR EACH ROW
  EXECUTE FUNCTION private.block_immutable_order_audit_mutation();

CREATE OR REPLACE FUNCTION private.validate_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_in_rpc boolean;
  v_is_privileged boolean;
  v_expected_total numeric(12,2);
BEGIN
  v_in_rpc := coalesce(current_setting('pcforever.in_order_rpc', true), '') = '1';
  v_is_privileged :=
    v_in_rpc
    OR coalesce(auth.role(), '') = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin');

  -- Toda creación o mutación debe pasar por las funciones transaccionales autorizadas
  IF NOT v_is_privileged THEN
    RAISE EXCEPTION 'Los pedidos sólo pueden crearse o modificarse mediante las funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

  -- Validar transición de estados (coherente 1-a-1 con `src/lib/order-state.ts`)
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'delivered' THEN
      RAISE EXCEPTION 'Un pedido entregado no puede cambiar de estado en el flujo ordinario'
        USING ERRCODE = '42501';
    ELSIF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'Un pedido cancelado no puede reactivarse ni cambiar de estado automáticamente'
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'paid' AND OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'Sólo se puede confirmar el pago de un pedido en estado pendiente (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'cancelled' AND OLD.status NOT IN ('pending', 'paid') THEN
      RAISE EXCEPTION 'No se puede cancelar un pedido enviado o entregado en el flujo ordinario (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'shipped' AND OLD.status <> 'paid' THEN
      RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido confirmado como pagado (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'delivered' AND OLD.status NOT IN ('paid', 'shipped') THEN
      RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido pagado o enviado (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'pending' AND OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'No se permite regresar un pedido al estado pendiente'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Una vez confirmado el pago (o enviado/entregado/cancelado), importes y artículos son inmutables
  IF TG_OP = 'UPDATE' AND OLD.status <> 'pending' THEN
    IF NEW.order_number IS DISTINCT FROM OLD.order_number
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.items IS DISTINCT FROM OLD.items
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount
       OR NEW.shipping_cost IS DISTINCT FROM OLD.shipping_cost
       OR NEW.shipping_cost_pending IS DISTINCT FROM OLD.shipping_cost_pending
       OR NEW.fee IS DISTINCT FROM OLD.fee
       OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
       OR NEW.payment_channel IS DISTINCT FROM OLD.payment_channel
       OR NEW.msi_months IS DISTINCT FROM OLD.msi_months THEN
      RAISE EXCEPTION 'Los artículos, importes y método de pago de un pedido confirmado son inmutables'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Validar datos básicos obligatorios (correo electrónico es opcional)
  IF coalesce(btrim(NEW.order_number), '') = ''
     OR coalesce(btrim(NEW.customer_name), '') = ''
     OR coalesce(btrim(NEW.customer_phone), '') = '' THEN
    RAISE EXCEPTION 'El pedido requiere número de orden, nombre completo y teléfono del cliente'
      USING ERRCODE = '22023';
  END IF;

  -- Validar coherencia del plazo MSI
  IF NEW.payment_method IN ('msi', 'clip_msi') THEN
    IF NEW.msi_months IS NULL OR NEW.msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
      RAISE EXCEPTION 'Plazo MSI inválido para pago a meses sin intereses (permitidos: 3, 6, 9, 12, 18 o 24)'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.msi_months IS NOT NULL THEN
    RAISE EXCEPTION 'Sólo los pedidos con método MSI pueden especificar msi_months'
      USING ERRCODE = '22023';
  END IF;

  -- Validar coherencia aritmética exacta de totales
  v_expected_total := round(NEW.subtotal - NEW.discount_amount + NEW.shipping_cost + NEW.fee, 2);
  IF NEW.total < 0 OR abs(NEW.total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'El total del pedido (%) no coincide con subtotal - descuento + envío + comisión (%)',
      NEW.total, v_expected_total
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_validate_integrity ON public.orders;
CREATE TRIGGER trg_orders_validate_integrity
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_integrity();

ALTER TABLE public.orders ENABLE TRIGGER trg_orders_validate_integrity;

-- -----------------------------------------------------------------------------
-- 7. Helpers internos privados para RPCs transaccionales de pedidos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.require_admin_actor()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Se requiere autenticación administrativa para operar pedidos'
      USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Permisos insuficientes: se requiere rol administrador'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_uid;
END;
$$;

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
  v_channel_cfg jsonb := NULL;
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
BEGIN
  -- La comisión se aplica una sola vez para métodos de tarjeta / enlace / MSI (nunca doble por método + canal)
  IF p_payment_method IN ('tarjeta_debito', 'tarjeta_credito', 'msi', 'enlace_pago', 'clip', 'clip_msi') THEN
    SELECT ps.payment_fee, ps.payment_fixed_fee, ps.payment_fee_iva, ps.msi_rates, ps.payment_channel_rates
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

    v_base := v_ps.payment_fee;
    v_fixed := v_ps.payment_fixed_fee;
    v_iva := v_ps.payment_fee_iva;

    -- El IVA permanece global; por canal sólo se permiten overrides válidos de comisión base, fija y sobretasa MSI
    IF p_payment_channel IN ('terminal_fisica', 'enlace_manual')
       AND v_ps.payment_channel_rates IS NOT NULL
       AND jsonb_typeof(v_ps.payment_channel_rates -> p_payment_channel) = 'object' THEN
      v_channel_cfg := v_ps.payment_channel_rates -> p_payment_channel;
      IF v_channel_cfg ? 'payment_fee' AND v_channel_cfg -> 'payment_fee' <> 'null'::jsonb THEN
        IF jsonb_typeof(v_channel_cfg -> 'payment_fee') <> 'number' THEN
          RAISE EXCEPTION 'La comisión base configurada para el canal % es inválida', p_payment_channel
            USING ERRCODE = '22023';
        END IF;
        v_base := (v_channel_cfg ->> 'payment_fee')::numeric;
        IF v_base < 0 OR v_base > 50 THEN
          RAISE EXCEPTION 'La comisión base del canal % debe estar entre 0%% y 50%%', p_payment_channel
            USING ERRCODE = '22023';
        END IF;
      END IF;
      IF v_channel_cfg ? 'payment_fixed_fee' AND v_channel_cfg -> 'payment_fixed_fee' <> 'null'::jsonb THEN
        IF jsonb_typeof(v_channel_cfg -> 'payment_fixed_fee') <> 'number' THEN
          RAISE EXCEPTION 'La comisión fija configurada para el canal % es inválida', p_payment_channel
            USING ERRCODE = '22023';
        END IF;
        v_fixed := round((v_channel_cfg ->> 'payment_fixed_fee')::numeric, 2);
        IF v_fixed < 0 OR v_fixed > 9999.99 THEN
          RAISE EXCEPTION 'La comisión fija del canal % está fuera de rango', p_payment_channel
            USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;

    IF p_payment_method IN ('msi', 'clip_msi') THEN
      IF p_msi_months IS NULL OR p_msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
        RAISE EXCEPTION 'Plazo MSI inválido o ausente (% meses)', p_msi_months
          USING ERRCODE = '22023';
      END IF;

      v_msi_key := p_msi_months::text;
      v_msi_raw := NULL;

      IF v_channel_cfg IS NOT NULL
         AND v_channel_cfg ? 'msi_rates'
         AND v_channel_cfg -> 'msi_rates' <> 'null'::jsonb THEN
        IF jsonb_typeof(v_channel_cfg -> 'msi_rates') <> 'object' THEN
          RAISE EXCEPTION 'Las sobretasas MSI del canal % tienen formato inválido', p_payment_channel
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

CREATE OR REPLACE FUNCTION private.validate_and_prepare_order_lines(
  p_raw_items jsonb
)
RETURNS TABLE (
  normalized_items jsonb,
  items_summary jsonb,
  subtotal_mxn numeric(12,2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_elem jsonb;
  v_idx integer := 0;
  v_item_type text;
  v_product_id uuid;
  v_service_id uuid;
  v_assembly_quote_id uuid;
  v_qty integer;
  v_unit_price numeric(12,2);
  v_discount numeric(12,2);
  v_line_gross_cents bigint;
  v_line_disc_cents bigint;
  v_line_total_cents bigint;
  v_subtotal_cents bigint := 0;
  v_total_units integer := 0;
  v_name text;
  v_slug text;
  v_sku text;
  v_image_url text;
  v_inv_mode text;
  v_requires_sourcing boolean;
  v_notes text;
  v_prod record;
  v_srv record;
  v_quote record;
  v_norm_arr jsonb := '[]'::jsonb;
  v_sum_arr jsonb := '[]'::jsonb;
BEGIN
  IF p_raw_items IS NULL OR jsonb_typeof(p_raw_items) <> 'array' OR jsonb_array_length(p_raw_items) = 0 THEN
    RAISE EXCEPTION 'El pedido debe incluir al menos un artículo o concepto'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_raw_items) > 100 THEN
    RAISE EXCEPTION 'Un pedido no puede superar las 100 líneas de artículos'
      USING ERRCODE = '22023';
  END IF;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_raw_items) LOOP
    v_idx := v_idx + 1;

    IF jsonb_typeof(v_elem) <> 'object' THEN
      RAISE EXCEPTION 'Artículo #% con formato inválido', v_idx USING ERRCODE = '22023';
    END IF;

    v_item_type := coalesce(nullif(btrim(v_elem ->> 'item_type'), ''), 'manual');
    IF v_item_type NOT IN ('product', 'service', 'assembly', 'manual') THEN
      RAISE EXCEPTION 'Tipo de artículo inválido (%) en la línea #%', v_item_type, v_idx
        USING ERRCODE = '22023';
    END IF;

    IF (v_elem ->> 'qty') IS NULL OR (v_elem ->> 'qty') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Cantidad inválida en la línea #%', v_idx USING ERRCODE = '22023';
    END IF;
    v_qty := (v_elem ->> 'qty')::integer;
    IF v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'La cantidad en la línea #% debe estar entre 1 y 100', v_idx
        USING ERRCODE = '22023';
    END IF;
    v_total_units := v_total_units + v_qty;
    IF v_total_units > 500 THEN
      RAISE EXCEPTION 'El pedido supera el máximo de 500 unidades totales' USING ERRCODE = '22023';
    END IF;

    v_discount := coalesce((v_elem ->> 'discount_amount')::numeric, 0);
    IF v_discount < 0 OR v_discount > 9999999.99 THEN
      RAISE EXCEPTION 'Descuento de línea inválido en la línea #%', v_idx USING ERRCODE = '22023';
    END IF;

    v_notes := nullif(btrim(coalesce(v_elem ->> 'notes', '')), '');
    v_product_id := NULL;
    v_service_id := NULL;
    v_assembly_quote_id := NULL;
    v_slug := NULL;
    v_sku := NULL;
    v_image_url := NULL;
    v_inv_mode := NULL;
    v_requires_sourcing := false;

    IF v_item_type = 'product' THEN
      IF nullif(btrim(coalesce(v_elem ->> 'product_id', '')), '') IS NULL THEN
        RAISE EXCEPTION 'La línea #% de tipo producto requiere product_id', v_idx USING ERRCODE = '22023';
      END IF;
      v_product_id := (v_elem ->> 'product_id')::uuid;

      SELECT p.id, p.slug, p.sku, p.name, p.image_url, p.price, p.inventory_mode, p.is_active
      INTO v_prod
      FROM public.products p
      WHERE p.id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'El producto de catálogo en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
      END IF;

      -- Siempre usar precio vigente autoritativo del catálogo si no se especifica precio válido;
      -- si se captura un ajuste de precio en el pedido, jamás altera `public.products.price`.
      IF (v_elem ->> 'unit_price') IS NOT NULL AND btrim(v_elem ->> 'unit_price') <> '' THEN
        v_unit_price := round((v_elem ->> 'unit_price')::numeric, 2);
      ELSE
        v_unit_price := round(v_prod.price, 2);
      END IF;

      IF v_unit_price <= 0 OR v_unit_price > 9999999.99 THEN
        RAISE EXCEPTION 'Precio unitario inválido para el producto "%" en la línea #%', v_prod.name, v_idx
          USING ERRCODE = '22023';
      END IF;

      v_name := v_prod.name;
      v_slug := v_prod.slug;
      v_sku := v_prod.sku;
      v_image_url := v_prod.image_url;
      v_inv_mode := v_prod.inventory_mode;
      v_requires_sourcing := (v_prod.inventory_mode = 'backorder');

    ELSIF v_item_type = 'service' THEN
      IF nullif(btrim(coalesce(v_elem ->> 'service_id', '')), '') IS NOT NULL THEN
        v_service_id := (v_elem ->> 'service_id')::uuid;
        SELECT s.id, s.slug, s.name INTO v_srv FROM public.services s WHERE s.id = v_service_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'El servicio seleccionado en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
        END IF;
        v_name := coalesce(nullif(btrim(v_elem ->> 'name'), ''), v_srv.name);
        v_slug := v_srv.slug;
      ELSE
        v_name := nullif(btrim(coalesce(v_elem ->> 'name', '')), '');
        v_slug := 'servicio-manual';
      END IF;

      IF v_name IS NULL THEN
        RAISE EXCEPTION 'La línea #% de servicio requiere un nombre', v_idx USING ERRCODE = '22023';
      END IF;
      IF (v_elem ->> 'unit_price') IS NULL OR btrim(v_elem ->> 'unit_price') = '' THEN
        RAISE EXCEPTION 'La línea #% de servicio requiere precio unitario', v_idx USING ERRCODE = '22023';
      END IF;
      v_unit_price := round((v_elem ->> 'unit_price')::numeric, 2);
      IF v_unit_price < 0 OR v_unit_price > 9999999.99 THEN
        RAISE EXCEPTION 'Precio inválido en servicio línea #%', v_idx USING ERRCODE = '22023';
      END IF;

    ELSIF v_item_type = 'assembly' THEN
      IF nullif(btrim(coalesce(v_elem ->> 'assembly_quote_id', '')), '') IS NOT NULL THEN
        v_assembly_quote_id := (v_elem ->> 'assembly_quote_id')::uuid;
        SELECT aq.id, aq.folio, aq.project_name, aq.total
        INTO v_quote
        FROM public.assembly_quotes aq
        WHERE aq.id = v_assembly_quote_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'La cotización de ensamble en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
        END IF;
        v_name := coalesce(nullif(btrim(v_elem ->> 'name'), ''), v_quote.project_name);
        v_sku := v_quote.folio;
        v_slug := 'ensamble-' || lower(regexp_replace(v_quote.folio, '[^a-zA-Z0-9]+', '-', 'g'));
        v_unit_price := CASE
          WHEN (v_elem ->> 'unit_price') IS NOT NULL AND btrim(v_elem ->> 'unit_price') <> ''
            THEN round((v_elem ->> 'unit_price')::numeric, 2)
          ELSE round(v_quote.total, 2)
        END;
      ELSE
        v_name := nullif(btrim(coalesce(v_elem ->> 'name', '')), '');
        v_slug := 'ensamble-personalizado';
        IF (v_elem ->> 'unit_price') IS NULL OR btrim(v_elem ->> 'unit_price') = '' THEN
          RAISE EXCEPTION 'La línea #% de ensamble requiere precio unitario', v_idx USING ERRCODE = '22023';
        END IF;
        v_unit_price := round((v_elem ->> 'unit_price')::numeric, 2);
      END IF;

      IF v_name IS NULL OR v_unit_price <= 0 OR v_unit_price > 9999999.99 THEN
        RAISE EXCEPTION 'Datos inválidos en el ensamble de la línea #%', v_idx USING ERRCODE = '22023';
      END IF;

    ELSE
      -- Concepto manual libre (no crea productos ni toca inventario)
      v_name := nullif(btrim(coalesce(v_elem ->> 'name', '')), '');
      IF v_name IS NULL THEN
        RAISE EXCEPTION 'La línea #% manual requiere nombre o descripción', v_idx USING ERRCODE = '22023';
      END IF;
      IF (v_elem ->> 'unit_price') IS NULL OR btrim(v_elem ->> 'unit_price') = '' THEN
        RAISE EXCEPTION 'La línea #% manual requiere precio unitario', v_idx USING ERRCODE = '22023';
      END IF;
      v_unit_price := round((v_elem ->> 'unit_price')::numeric, 2);
      IF v_unit_price < 0 OR v_unit_price > 9999999.99 THEN
        RAISE EXCEPTION 'Precio unitario inválido en la línea #%', v_idx USING ERRCODE = '22023';
      END IF;
      v_slug := 'concepto-manual';
      v_sku := nullif(btrim(coalesce(v_elem ->> 'sku', '')), '');
    END IF;

    v_line_gross_cents := round(v_unit_price * 100)::bigint * v_qty;
    v_line_disc_cents := round(v_discount * 100)::bigint;
    IF v_line_disc_cents > v_line_gross_cents THEN
      RAISE EXCEPTION 'El descuento de la línea #% supera el importe del artículo', v_idx
        USING ERRCODE = '22023';
    END IF;
    v_line_total_cents := v_line_gross_cents - v_line_disc_cents;
    v_subtotal_cents := v_subtotal_cents + v_line_total_cents;

    v_norm_arr := v_norm_arr || jsonb_build_array(
      jsonb_build_object(
        'item_type', v_item_type,
        'product_id', v_product_id,
        'service_id', v_service_id,
        'assembly_quote_id', v_assembly_quote_id,
        'product_slug', v_slug,
        'sku', v_sku,
        'name', v_name,
        'image_url', v_image_url,
        'inventory_mode_snapshot', v_inv_mode,
        'requires_sourcing', v_requires_sourcing,
        'qty', v_qty,
        'unit_price', v_unit_price,
        'discount_amount', round(v_line_disc_cents / 100.0, 2),
        'line_total', round(v_line_total_cents / 100.0, 2),
        'notes', v_notes,
        'sort_order', v_idx
      )
    );

    v_sum_arr := v_sum_arr || jsonb_build_array(
      jsonb_build_object(
        'slug', coalesce(v_slug, 'item-' || v_idx::text),
        'name', v_name,
        'qty', v_qty,
        'price', round((v_line_total_cents::numeric / v_qty) / 100.0, 2),
        'item_type', v_item_type,
        'sku', v_sku,
        'product_id', v_product_id
      )
    );
  END LOOP;

  RETURN QUERY
  SELECT v_norm_arr, v_sum_arr, round(v_subtotal_cents / 100.0, 2);
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. RPCs transaccionales públicas (protegidas con `private.require_admin_actor()`)
-- -----------------------------------------------------------------------------

-- 8.1 Listar clientes registrados reales (UUID + nombre + correo) solo para administradores
CREATE OR REPLACE FUNCTION public.list_admin_registered_customers()
RETURNS TABLE (
  id uuid,
  full_name text,
  email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
BEGIN
  PERFORM private.require_admin_actor();

  RETURN QUERY
  SELECT
    u.id,
    coalesce(nullif(btrim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1)) AS full_name,
    u.email::text
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  ORDER BY lower(coalesce(p.full_name, u.email, '')) ASC
  LIMIT 200;
END;
$$;

-- 8.2 Crear pedido manual atómicamente (siempre nace en `pending`, sin descontar stock, idempotente)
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

  -- Calcular comisión interna estimada sin trasladarla al cliente (`fee = 0`)
  SELECT * INTO v_comm FROM private.compute_order_internal_commission(
    v_total,
    v_payment_method,
    v_msi_months,
    v_payment_channel
  );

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

  INSERT INTO public.order_admin_accounting (
    order_id, discount_reason, admin_notes,
    payment_base_fee_pct, payment_additional_msi_pct, payment_fixed_fee_mxn, payment_fee_iva_pct,
    payment_channel_snapshot, internal_commission_pct, internal_commission_amount, estimated_net_amount,
    created_by, creation_operation_key
  )
  VALUES (
    v_order_id, v_discount_reason, v_admin_notes,
    v_comm.base_fee_pct, v_comm.additional_msi_pct, v_comm.fixed_fee_mxn, v_comm.fee_iva_pct,
    v_payment_channel, v_comm.total_with_iva_pct, v_comm.commission_amount, v_comm.estimated_net,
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

-- 8.3 Editar un pedido únicamente mientras esté `pending`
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
    internal_commission_amount = v_comm.commission_amount,
    estimated_net_amount = v_comm.estimated_net
  WHERE order_id = p_order_id;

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

-- 8.4 Confirmar pago manualmente (`pending` -> `paid`) con descuento atómico de inventario (M1)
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

-- 8.5 Cancelar pedido elegible (`pending` o `paid`) restaurando únicamente movimientos descontados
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

-- 8.6 Transiciones operativas posteriores al pago (`paid` -> `shipped`/`delivered`, `shipped` -> `delivered`)
CREATE OR REPLACE FUNCTION public.transition_manual_order_status_atomic(
  p_order_id uuid,
  p_to_status text,
  p_operation_key text,
  p_shipping_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_notes text DEFAULT NULL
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
  v_prev_event record;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida' USING ERRCODE = '22023';
  END IF;

  IF p_to_status NOT IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'Usa las funciones dedicadas para confirmar pago o cancelar; esta función sólo admite shipped o delivered'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT e.to_status
  INTO v_prev_event
  FROM public.order_events e
  WHERE e.order_id = p_order_id
    AND e.operation_key = v_op_key
    AND e.event_type = 'status_changed'
  LIMIT 1;

  IF FOUND THEN
    IF v_prev_event.to_status IS DISTINCT FROM p_to_status THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para la transición hacia "%"',
        v_prev_event.to_status
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status
    );
  END IF;

  IF p_to_status = 'shipped' AND v_order.status <> 'paid' THEN
    RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido en estado pagado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;
  IF p_to_status = 'delivered' AND v_order.status NOT IN ('paid', 'shipped') THEN
    RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido pagado o enviado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = p_to_status,
    shipping_carrier = coalesce(nullif(btrim(coalesce(p_shipping_carrier, '')), ''), shipping_carrier),
    tracking_number = coalesce(nullif(btrim(coalesce(p_tracking_number, '')), ''), tracking_number)
  WHERE id = p_order_id;

  IF nullif(btrim(coalesce(p_notes, '')), '') IS NOT NULL THEN
    UPDATE public.order_admin_accounting
    SET admin_notes = coalesce(admin_notes || E'\n', '') || btrim(p_notes)
    WHERE order_id = p_order_id;
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'status_changed',
    v_order.status,
    p_to_status,
    v_admin_id,
    v_op_key,
    CASE
      WHEN p_to_status = 'shipped' THEN 'Pedido marcado como enviado.'
      ELSE 'Pedido marcado como entregado.'
    END,
    jsonb_build_object(
      'shipping_carrier', nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
      'tracking_number', nullif(btrim(coalesce(p_tracking_number, '')), ''),
      'notes', nullif(btrim(coalesce(p_notes, '')), '')
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', p_to_status
  );
END;
$$;

-- 8.7 Actualizar únicamente campos operativos y conciliación contable interna sin alterar totales ni inventario
CREATE OR REPLACE FUNCTION public.update_order_operational_fields_atomic(
  p_order_id uuid,
  p_expected_updated_at timestamptz,
  p_shipping_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_payment_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_admin_notes text DEFAULT NULL,
  p_actual_commission_amount numeric DEFAULT NULL,
  p_actual_net_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_order record;
  v_actual_comm numeric(12,2) := NULL;
  v_actual_net numeric(12,2) := NULL;
  v_has_reconciliation boolean := (p_actual_commission_amount IS NOT NULL OR p_actual_net_amount IS NOT NULL);
  v_reconciled_at timestamptz := NULL;
BEGIN
  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Se requiere expected_updated_at para guardar datos operativos con control de concurrencia'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios'
      USING ERRCODE = '40001';
  END IF;

  IF v_has_reconciliation THEN
    IF v_order.status = 'pending' THEN
      RAISE EXCEPTION 'La conciliación de comisión real sólo puede registrarse después de confirmar el pago del pedido'
        USING ERRCODE = '22023';
    END IF;

    IF p_actual_commission_amount IS NOT NULL THEN
      v_actual_comm := round(p_actual_commission_amount, 2);
      IF v_actual_comm < 0 OR v_actual_comm > 9999999.99 THEN
        RAISE EXCEPTION 'La comisión real confirmada debe ser mayor o igual a 0 y estar dentro del rango permitido'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF p_actual_net_amount IS NOT NULL THEN
      v_actual_net := round(p_actual_net_amount, 2);
      IF v_actual_net < -9999999.99 OR v_actual_net > v_order.total THEN
        RAISE EXCEPTION 'El neto real confirmado no puede superar el total del pedido (%)', v_order.total
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF v_actual_comm IS NOT NULL AND v_actual_net IS NULL THEN
      v_actual_net := round(v_order.total - v_actual_comm, 2);
    ELSIF v_actual_net IS NOT NULL AND v_actual_comm IS NULL THEN
      v_actual_comm := round(v_order.total - v_actual_net, 2);
    ELSIF abs((v_actual_comm + v_actual_net) - v_order.total) > 0.01 THEN
      RAISE EXCEPTION 'La suma de comisión real (%) y neto real (%) debe coincidir con el total del pedido (%)',
        v_actual_comm, v_actual_net, v_order.total
        USING ERRCODE = '22023';
    END IF;

    v_reconciled_at := now();
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    shipping_carrier = nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
    tracking_number = nullif(btrim(coalesce(p_tracking_number, '')), ''),
    payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
    notes = nullif(btrim(coalesce(p_notes, '')), '')
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    admin_notes = nullif(btrim(coalesce(p_admin_notes, '')), ''),
    actual_commission_amount = CASE WHEN v_has_reconciliation THEN v_actual_comm ELSE actual_commission_amount END,
    actual_net_amount = CASE WHEN v_has_reconciliation THEN v_actual_net ELSE actual_net_amount END,
    commission_reconciled_at = CASE WHEN v_has_reconciliation THEN v_reconciled_at ELSE commission_reconciled_at END
  WHERE order_id = p_order_id;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, summary, metadata
  )
  VALUES (
    p_order_id,
    'operational_updated',
    v_order.status,
    v_order.status,
    v_admin_id,
    CASE
      WHEN v_has_reconciliation THEN
        'Datos operativos y conciliación de comisión real actualizados (sin modificar el total del cliente).'
      ELSE
        'Datos operativos del pedido actualizados (guía, paquetería, referencia u observaciones).'
    END,
    jsonb_build_object(
      'shipping_carrier', nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
      'tracking_number', nullif(btrim(coalesce(p_tracking_number, '')), ''),
      'payment_reference', nullif(btrim(coalesce(p_payment_reference, '')), ''),
      'actual_commission_amount', v_actual_comm,
      'actual_net_amount', v_actual_net
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', v_order.status,
    'actual_commission_amount', v_actual_comm,
    'actual_net_amount', v_actual_net
  );
END;
$$;

COMMIT;
