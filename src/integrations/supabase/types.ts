// Tipos estáticos alineados con el paquete SQL canónico actualizado en Etapa 4C.4.A.
// Nota: Preparados mediante análisis estático (sin base de datos instalada aún).
// Regenerar y comparar con Supabase CLI después de instalar la nueva base de datos.
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15";
  };
  public: {
    Tables: {
      assembly_quotes: {
        Row: {
          archived_at: string | null;
          archived_by: string | null;
          cost_total: number;
          created_at: string;
          created_by: string;
          customer_contact: string;
          customer_name: string;
          folio: string;
          gain_percent: number;
          id: string;
          items: Json;
          notes: string;
          profit_total: number;
          project_name: string;
          total: number;
          updated_at: string;
          validity_days: number;
        };
        Insert: {
          archived_at?: string | null;
          archived_by?: string | null;
          cost_total?: number;
          created_at?: string;
          created_by?: string;
          customer_contact?: string;
          customer_name?: string;
          folio?: string;
          gain_percent?: number;
          id?: string;
          items?: Json;
          notes?: string;
          profit_total?: number;
          project_name: string;
          total?: number;
          updated_at?: string;
          validity_days?: number;
        };
        Update: {
          archived_at?: string | null;
          archived_by?: string | null;
          cost_total?: number;
          created_at?: string;
          created_by?: string;
          customer_contact?: string;
          customer_name?: string;
          folio?: string;
          gain_percent?: number;
          id?: string;
          items?: Json;
          notes?: string;
          profit_total?: number;
          project_name?: string;
          total?: number;
          updated_at?: string;
          validity_days?: number;
        };
        Relationships: [];
      };
      banners: {
        Row: {
          created_at: string;
          cta_label: string | null;
          ends_at: string | null;
          id: string;
          image_url: string | null;
          is_active: boolean;
          link_url: string | null;
          sort_order: number;
          starts_at: string | null;
          subtitle: string | null;
          title: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          cta_label?: string | null;
          ends_at?: string | null;
          id?: string;
          image_url?: string | null;
          is_active?: boolean;
          link_url?: string | null;
          sort_order?: number;
          starts_at?: string | null;
          subtitle?: string | null;
          title: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          cta_label?: string | null;
          ends_at?: string | null;
          id?: string;
          image_url?: string | null;
          is_active?: boolean;
          link_url?: string | null;
          sort_order?: number;
          starts_at?: string | null;
          subtitle?: string | null;
          title?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      brands: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          slug: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          slug: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          slug?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      categories: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          name: string;
          parent_id: string | null;
          pricing_margin_id: string | null;
          slug: string;
          sort_order: number;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          description?: string | null;
          id?: string;
          name: string;
          parent_id?: string | null;
          pricing_margin_id?: string | null;
          slug: string;
          sort_order?: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          name?: string;
          parent_id?: string | null;
          pricing_margin_id?: string | null;
          slug?: string;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey";
            columns: ["parent_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "categories_pricing_margin_id_fkey";
            columns: ["pricing_margin_id"];
            isOneToOne: false;
            referencedRelation: "pricing_margins";
            referencedColumns: ["id"];
          },
        ];
      };
      order_accounting_history: {
        Row: {
          actor_email: string | null;
          actor_name: string;
          actor_user_id: string;
          change_categories: string[];
          created_at: string;
          delta_summary: Json;
          event_type: string;
          id: string;
          new_snapshot: Json;
          order_id: string;
          previous_snapshot: Json | null;
          previous_version_id: string | null;
          rate_policy_applied: string;
          reason: string;
          version_number: number;
        };
        Insert: {
          actor_email?: string | null;
          actor_name: string;
          actor_user_id: string;
          change_categories?: string[];
          created_at?: string;
          delta_summary?: Json;
          event_type: string;
          id?: string;
          new_snapshot: Json;
          order_id: string;
          previous_snapshot?: Json | null;
          previous_version_id?: string | null;
          rate_policy_applied: string;
          reason: string;
          version_number: number;
        };
        Update: {
          actor_email?: string | null;
          actor_name?: string;
          actor_user_id?: string;
          change_categories?: string[];
          created_at?: string;
          delta_summary?: Json;
          event_type?: string;
          id?: string;
          new_snapshot?: Json;
          order_id?: string;
          previous_snapshot?: Json | null;
          previous_version_id?: string | null;
          rate_policy_applied?: string;
          reason?: string;
          version_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: "order_accounting_history_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_accounting_history_previous_version_id_fkey";
            columns: ["previous_version_id"];
            isOneToOne: false;
            referencedRelation: "order_accounting_history";
            referencedColumns: ["id"];
          },
        ];
      };
      order_admin_accounting: {
        Row: {
          actual_commission_amount: number | null;
          actual_net_amount: number | null;
          admin_notes: string | null;
          agreed_final_amount: number | null;
          cancellation_reason: string | null;
          cancelled_by: string | null;
          commission_absorption_mode: string;
          commission_reconciled_at: string | null;
          created_by: string | null;
          creation_operation_key: string;
          customer_absorbed_commission_amount: number;
          customer_absorption_pct: number;
          discount_reason: string | null;
          estimated_net_amount: number;
          internal_commission_amount: number;
          internal_commission_pct: number;
          merchant_absorbed_commission_amount: number;
          merchant_absorption_pct: number;
          modality_key_snapshot: string | null;
          order_id: string;
          original_amount: number | null;
          paid_by: string | null;
          payment_additional_msi_pct: number;
          payment_base_fee_pct: number;
          payment_channel_snapshot: string | null;
          payment_fee_iva_pct: number;
          payment_fixed_fee_mxn: number;
          updated_at: string;
        };
        Insert: {
          actual_commission_amount?: number | null;
          actual_net_amount?: number | null;
          admin_notes?: string | null;
          agreed_final_amount?: number | null;
          cancellation_reason?: string | null;
          cancelled_by?: string | null;
          commission_absorption_mode?: string;
          commission_reconciled_at?: string | null;
          created_by?: string | null;
          creation_operation_key: string;
          customer_absorbed_commission_amount?: number;
          customer_absorption_pct?: number;
          discount_reason?: string | null;
          estimated_net_amount?: number;
          internal_commission_amount?: number;
          internal_commission_pct?: number;
          merchant_absorbed_commission_amount?: number;
          merchant_absorption_pct?: number;
          modality_key_snapshot?: string | null;
          order_id: string;
          original_amount?: number | null;
          paid_by?: string | null;
          payment_additional_msi_pct?: number;
          payment_base_fee_pct?: number;
          payment_channel_snapshot?: string | null;
          payment_fee_iva_pct?: number;
          payment_fixed_fee_mxn?: number;
          updated_at?: string;
        };
        Update: {
          actual_commission_amount?: number | null;
          actual_net_amount?: number | null;
          admin_notes?: string | null;
          agreed_final_amount?: number | null;
          cancellation_reason?: string | null;
          cancelled_by?: string | null;
          commission_absorption_mode?: string;
          commission_reconciled_at?: string | null;
          created_by?: string | null;
          creation_operation_key?: string;
          customer_absorbed_commission_amount?: number;
          customer_absorption_pct?: number;
          discount_reason?: string | null;
          estimated_net_amount?: number;
          internal_commission_amount?: number;
          internal_commission_pct?: number;
          merchant_absorbed_commission_amount?: number;
          merchant_absorption_pct?: number;
          modality_key_snapshot?: string | null;
          order_id?: string;
          original_amount?: number | null;
          paid_by?: string | null;
          payment_additional_msi_pct?: number;
          payment_base_fee_pct?: number;
          payment_channel_snapshot?: string | null;
          payment_fee_iva_pct?: number;
          payment_fixed_fee_mxn?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_admin_accounting_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: true;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
        ];
      };
      order_assembly_snapshot_events: {
        Row: {
          actor_email: string | null;
          actor_name: string;
          actor_user_id: string;
          created_at: string;
          event_type: string;
          from_assembly_quote_id: string | null;
          from_item_type: string | null;
          from_version_id: string | null;
          id: string;
          line_identity_id: string;
          metadata: Json;
          order_id: string;
          reason: string;
          to_assembly_quote_id: string | null;
          to_item_type: string | null;
          to_version_id: string | null;
        };
        Insert: {
          actor_email?: string | null;
          actor_name: string;
          actor_user_id: string;
          created_at?: string;
          event_type: string;
          from_assembly_quote_id?: string | null;
          from_item_type?: string | null;
          from_version_id?: string | null;
          id?: string;
          line_identity_id: string;
          metadata?: Json;
          order_id: string;
          reason: string;
          to_assembly_quote_id?: string | null;
          to_item_type?: string | null;
          to_version_id?: string | null;
        };
        Update: {
          actor_email?: string | null;
          actor_name?: string;
          actor_user_id?: string;
          created_at?: string;
          event_type?: string;
          from_assembly_quote_id?: string | null;
          from_item_type?: string | null;
          from_version_id?: string | null;
          id?: string;
          line_identity_id?: string;
          metadata?: Json;
          order_id?: string;
          reason?: string;
          to_assembly_quote_id?: string | null;
          to_item_type?: string | null;
          to_version_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_assembly_snapshot_events_from_assembly_quote_id_fkey";
            columns: ["from_assembly_quote_id"];
            isOneToOne: false;
            referencedRelation: "assembly_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_events_from_version_id_fkey";
            columns: ["from_version_id"];
            isOneToOne: false;
            referencedRelation: "order_assembly_snapshot_history";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_events_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_events_to_assembly_quote_id_fkey";
            columns: ["to_assembly_quote_id"];
            isOneToOne: false;
            referencedRelation: "assembly_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_events_to_version_id_fkey";
            columns: ["to_version_id"];
            isOneToOne: false;
            referencedRelation: "order_assembly_snapshot_history";
            referencedColumns: ["id"];
          },
        ];
      };
      order_assembly_snapshot_history: {
        Row: {
          agreed_unit_price: number;
          assembly_quote_id: string | null;
          captured_at: string;
          captured_by: string;
          captured_by_email: string | null;
          captured_by_name: string;
          change_reason: string;
          components: Json;
          event_type: string;
          evidence_reference: string | null;
          id: string;
          line_agreed_total: number;
          line_cost_total_with_iva: number;
          line_discount_amount: number;
          line_gross_margin_pct: number | null;
          line_gross_profit: number;
          line_identity_id: string;
          line_qty: number;
          order_id: string;
          previous_version_id: string | null;
          quote_created_at: string;
          quote_customer_contact: string;
          quote_customer_name: string;
          quote_folio: string;
          quote_notes: string;
          quote_project_name: string;
          quote_updated_at: string;
          quote_validity_days: number;
          quoted_gain_percent: number;
          quoted_unit_profit: number;
          quoted_unit_total: number;
          record_origin: string;
          schema_version: number;
          unit_cost_total_with_iva: number;
          version_number: number;
        };
        Insert: {
          agreed_unit_price: number;
          assembly_quote_id?: string | null;
          captured_at?: string;
          captured_by: string;
          captured_by_email?: string | null;
          captured_by_name: string;
          change_reason: string;
          components: Json;
          event_type: string;
          evidence_reference?: string | null;
          id?: string;
          line_agreed_total: number;
          line_cost_total_with_iva: number;
          line_discount_amount?: number;
          line_gross_margin_pct?: number | null;
          line_gross_profit: number;
          line_identity_id: string;
          line_qty: number;
          order_id: string;
          previous_version_id?: string | null;
          quote_created_at: string;
          quote_customer_contact?: string;
          quote_customer_name: string;
          quote_folio: string;
          quote_notes?: string;
          quote_project_name: string;
          quote_updated_at: string;
          quote_validity_days: number;
          quoted_gain_percent: number;
          quoted_unit_profit: number;
          quoted_unit_total: number;
          record_origin?: string;
          schema_version?: number;
          unit_cost_total_with_iva: number;
          version_number: number;
        };
        Update: {
          agreed_unit_price?: number;
          assembly_quote_id?: string | null;
          captured_at?: string;
          captured_by?: string;
          captured_by_email?: string | null;
          captured_by_name?: string;
          change_reason?: string;
          components?: Json;
          event_type?: string;
          evidence_reference?: string | null;
          id?: string;
          line_agreed_total?: number;
          line_cost_total_with_iva?: number;
          line_discount_amount?: number;
          line_gross_margin_pct?: number | null;
          line_gross_profit?: number;
          line_identity_id?: string;
          line_qty?: number;
          order_id?: string;
          previous_version_id?: string | null;
          quote_created_at?: string;
          quote_customer_contact?: string;
          quote_customer_name?: string;
          quote_folio?: string;
          quote_notes?: string;
          quote_project_name?: string;
          quote_updated_at?: string;
          quote_validity_days?: number;
          quoted_gain_percent?: number;
          quoted_unit_profit?: number;
          quoted_unit_total?: number;
          record_origin?: string;
          schema_version?: number;
          unit_cost_total_with_iva?: number;
          version_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: "order_assembly_snapshot_history_assembly_quote_id_fkey";
            columns: ["assembly_quote_id"];
            isOneToOne: false;
            referencedRelation: "assembly_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_history_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshot_history_previous_version_id_fkey";
            columns: ["previous_version_id"];
            isOneToOne: false;
            referencedRelation: "order_assembly_snapshot_history";
            referencedColumns: ["id"];
          },
        ];
      };
      order_assembly_snapshots: {
        Row: {
          agreed_unit_price: number;
          assembly_quote_id: string;
          captured_at: string;
          captured_by: string;
          captured_by_email: string | null;
          captured_by_name: string;
          change_reason: string;
          components: Json;
          current_version_id: string;
          evidence_reference: string | null;
          id: string;
          line_agreed_total: number;
          line_cost_total_with_iva: number;
          line_discount_amount: number;
          line_gross_margin_pct: number | null;
          line_gross_profit: number;
          line_qty: number;
          order_id: string;
          order_item_id: string;
          order_item_type: string;
          quote_created_at: string;
          quote_customer_contact: string;
          quote_customer_name: string;
          quote_folio: string;
          quote_notes: string;
          quote_project_name: string;
          quote_updated_at: string;
          quote_validity_days: number;
          quoted_gain_percent: number;
          quoted_unit_profit: number;
          quoted_unit_total: number;
          record_origin: string;
          schema_version: number;
          unit_cost_total_with_iva: number;
          updated_at: string;
          version_number: number;
        };
        Insert: {
          agreed_unit_price: number;
          assembly_quote_id: string;
          captured_at?: string;
          captured_by: string;
          captured_by_email?: string | null;
          captured_by_name: string;
          change_reason?: string;
          components: Json;
          current_version_id: string;
          evidence_reference?: string | null;
          id?: string;
          line_agreed_total: number;
          line_cost_total_with_iva: number;
          line_discount_amount?: number;
          line_gross_margin_pct?: number | null;
          line_gross_profit: number;
          line_qty: number;
          order_id: string;
          order_item_id: string;
          order_item_type?: string;
          quote_created_at: string;
          quote_customer_contact?: string;
          quote_customer_name: string;
          quote_folio: string;
          quote_notes?: string;
          quote_project_name: string;
          quote_updated_at: string;
          quote_validity_days: number;
          quoted_gain_percent: number;
          quoted_unit_profit: number;
          quoted_unit_total: number;
          record_origin?: string;
          schema_version?: number;
          unit_cost_total_with_iva: number;
          updated_at?: string;
          version_number?: number;
        };
        Update: {
          agreed_unit_price?: number;
          assembly_quote_id?: string;
          captured_at?: string;
          captured_by?: string;
          captured_by_email?: string | null;
          captured_by_name?: string;
          change_reason?: string;
          components?: Json;
          current_version_id?: string;
          evidence_reference?: string | null;
          id?: string;
          line_agreed_total?: number;
          line_cost_total_with_iva?: number;
          line_discount_amount?: number;
          line_gross_margin_pct?: number | null;
          line_gross_profit?: number;
          line_qty?: number;
          order_id?: string;
          order_item_id?: string;
          order_item_type?: string;
          quote_created_at?: string;
          quote_customer_contact?: string;
          quote_customer_name?: string;
          quote_folio?: string;
          quote_notes?: string;
          quote_project_name?: string;
          quote_updated_at?: string;
          quote_validity_days?: number;
          quoted_gain_percent?: number;
          quoted_unit_profit?: number;
          quoted_unit_total?: number;
          record_origin?: string;
          schema_version?: number;
          unit_cost_total_with_iva?: number;
          updated_at?: string;
          version_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: "order_assembly_snapshots_assembly_quote_id_fkey";
            columns: ["assembly_quote_id"];
            isOneToOne: false;
            referencedRelation: "assembly_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshots_current_version_id_fkey";
            columns: ["current_version_id"];
            isOneToOne: true;
            referencedRelation: "order_assembly_snapshot_history";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshots_current_version_composite_fkey";
            columns: ["current_version_id", "order_id", "order_item_id", "assembly_quote_id"];
            isOneToOne: true;
            referencedRelation: "order_assembly_snapshot_history";
            referencedColumns: ["id", "order_id", "line_identity_id", "assembly_quote_id"];
          },
          {
            foreignKeyName: "order_assembly_snapshots_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshots_order_item_id_fkey";
            columns: ["order_item_id"];
            isOneToOne: true;
            referencedRelation: "order_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_assembly_snapshots_order_item_composite_fkey";
            columns: ["order_item_id", "order_id", "order_item_type", "assembly_quote_id"];
            isOneToOne: true;
            referencedRelation: "order_items";
            referencedColumns: ["id", "order_id", "item_type", "assembly_quote_id"];
          },
        ];
      };
      order_events: {
        Row: {
          admin_user_id: string;
          created_at: string;
          event_type: string;
          from_status: string | null;
          id: string;
          metadata: Json;
          operation_key: string | null;
          order_id: string;
          summary: string;
          to_status: string | null;
        };
        Insert: {
          admin_user_id: string;
          created_at?: string;
          event_type: string;
          from_status?: string | null;
          id?: string;
          metadata?: Json;
          operation_key?: string | null;
          order_id: string;
          summary: string;
          to_status?: string | null;
        };
        Update: {
          admin_user_id?: string;
          created_at?: string;
          event_type?: string;
          from_status?: string | null;
          id?: string;
          metadata?: Json;
          operation_key?: string | null;
          order_id?: string;
          summary?: string;
          to_status?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_events_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
        ];
      };
      order_inventory_movements: {
        Row: {
          admin_user_id: string;
          created_at: string;
          id: string;
          inventory_mode_at_movement: string;
          movement_type: string;
          notes: string | null;
          operation_key: string;
          order_id: string;
          order_item_id: string;
          product_id: string | null;
          product_name_snapshot: string;
          product_sku_snapshot: string | null;
          quantity: number;
          reversed_movement_id: string | null;
          stock_after: number | null;
          stock_before: number | null;
        };
        Insert: {
          admin_user_id: string;
          created_at?: string;
          id?: string;
          inventory_mode_at_movement: string;
          movement_type: string;
          notes?: string | null;
          operation_key: string;
          order_id: string;
          order_item_id: string;
          product_id?: string | null;
          product_name_snapshot: string;
          product_sku_snapshot?: string | null;
          quantity: number;
          reversed_movement_id?: string | null;
          stock_after?: number | null;
          stock_before?: number | null;
        };
        Update: {
          admin_user_id?: string;
          created_at?: string;
          id?: string;
          inventory_mode_at_movement?: string;
          movement_type?: string;
          notes?: string | null;
          operation_key?: string;
          order_id?: string;
          order_item_id?: string;
          product_id?: string | null;
          product_name_snapshot?: string;
          product_sku_snapshot?: string | null;
          quantity?: number;
          reversed_movement_id?: string | null;
          stock_after?: number | null;
          stock_before?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_inventory_movements_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inventory_movements_order_item_id_fkey";
            columns: ["order_item_id"];
            isOneToOne: false;
            referencedRelation: "order_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inventory_movements_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inventory_movements_reversed_movement_id_fkey";
            columns: ["reversed_movement_id"];
            isOneToOne: false;
            referencedRelation: "order_inventory_movements";
            referencedColumns: ["id"];
          },
        ];
      };
      order_items: {
        Row: {
          assembly_quote_id: string | null;
          created_at: string;
          discount_amount: number;
          id: string;
          image_url: string | null;
          inventory_mode_snapshot: string | null;
          item_type: string;
          line_total: number;
          name: string;
          notes: string | null;
          order_id: string;
          product_id: string | null;
          product_slug: string | null;
          qty: number;
          requires_sourcing: boolean;
          service_id: string | null;
          sku: string | null;
          sort_order: number;
          unit_price: number;
        };
        Insert: {
          assembly_quote_id?: string | null;
          created_at?: string;
          discount_amount?: number;
          id?: string;
          image_url?: string | null;
          inventory_mode_snapshot?: string | null;
          item_type?: string;
          line_total: number;
          name: string;
          notes?: string | null;
          order_id: string;
          product_id?: string | null;
          product_slug?: string | null;
          qty: number;
          requires_sourcing?: boolean;
          service_id?: string | null;
          sku?: string | null;
          sort_order?: number;
          unit_price: number;
        };
        Update: {
          assembly_quote_id?: string | null;
          created_at?: string;
          discount_amount?: number;
          id?: string;
          image_url?: string | null;
          inventory_mode_snapshot?: string | null;
          item_type?: string;
          line_total?: number;
          name?: string;
          notes?: string | null;
          order_id?: string;
          product_id?: string | null;
          product_slug?: string | null;
          qty?: number;
          requires_sourcing?: boolean;
          service_id?: string | null;
          sku?: string | null;
          sort_order?: number;
          unit_price?: number;
        };
        Relationships: [
          {
            foreignKeyName: "order_items_assembly_quote_id_fkey";
            columns: ["assembly_quote_id"];
            isOneToOne: false;
            referencedRelation: "assembly_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_service_id_fkey";
            columns: ["service_id"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["id"];
          },
        ];
      };
      orders: {
        Row: {
          cancelled_at: string | null;
          created_at: string;
          customer_email: string | null;
          customer_name: string;
          customer_phone: string;
          discount_amount: number;
          fee: number;
          id: string;
          items: Json;
          msi_months: number | null;
          notes: string | null;
          order_number: string;
          payment_channel: string;
          payment_confirmed_at: string | null;
          payment_method: string;
          payment_reference: string | null;
          sales_channel: string;
          shipping_address: string | null;
          shipping_carrier: string | null;
          shipping_cost: number;
          shipping_cost_pending: boolean;
          shipping_method: string;
          shipping_postal_code: string | null;
          shipping_references: string | null;
          status: string;
          subtotal: number;
          total: number;
          tracking_number: string | null;
          updated_at: string;
          user_id: string | null;
        };
        Insert: {
          cancelled_at?: string | null;
          created_at?: string;
          customer_email?: string | null;
          customer_name: string;
          customer_phone: string;
          discount_amount?: number;
          fee?: number;
          id?: string;
          items?: Json;
          msi_months?: number | null;
          notes?: string | null;
          order_number: string;
          payment_channel?: string;
          payment_confirmed_at?: string | null;
          payment_method?: string;
          payment_reference?: string | null;
          sales_channel?: string;
          shipping_address?: string | null;
          shipping_carrier?: string | null;
          shipping_cost?: number;
          shipping_cost_pending?: boolean;
          shipping_method?: string;
          shipping_postal_code?: string | null;
          shipping_references?: string | null;
          status?: string;
          subtotal?: number;
          total?: number;
          tracking_number?: string | null;
          updated_at?: string;
          user_id?: string | null;
        };
        Update: {
          cancelled_at?: string | null;
          created_at?: string;
          customer_email?: string | null;
          customer_name?: string;
          customer_phone?: string;
          discount_amount?: number;
          fee?: number;
          id?: string;
          items?: Json;
          msi_months?: number | null;
          notes?: string | null;
          order_number?: string;
          payment_channel?: string;
          payment_confirmed_at?: string | null;
          payment_method?: string;
          payment_reference?: string | null;
          sales_channel?: string;
          shipping_address?: string | null;
          shipping_carrier?: string | null;
          shipping_cost?: number;
          shipping_cost_pending?: boolean;
          shipping_method?: string;
          shipping_postal_code?: string | null;
          shipping_references?: string | null;
          status?: string;
          subtotal?: number;
          total?: number;
          tracking_number?: string | null;
          updated_at?: string;
          user_id?: string | null;
        };
        Relationships: [];
      };
      pricing_margins: {
        Row: {
          created_at: string;
          id: string;
          margin: number;
          name: string;
          sort_order: number;
          updated_at: string;
          wholesale_margin: number | null;
        };
        Insert: {
          created_at?: string;
          id?: string;
          margin?: number;
          name: string;
          sort_order?: number;
          updated_at?: string;
          wholesale_margin?: number | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          margin?: number;
          name?: string;
          sort_order?: number;
          updated_at?: string;
          wholesale_margin?: number | null;
        };
        Relationships: [];
      };
      pricing_settings: {
        Row: {
          card_fee: number;
          commission_absorption_policies: Json;
          exchange_rate_updated_at: string | null;
          financing_tariff_reference: string | null;
          financing_tariff_updated_at: string | null;
          green_threshold: number;
          id: boolean;
          min_margin: number;
          msi_enabled: boolean;
          msi_min_amount: number;
          msi_rates: Json;
          other_fee: number;
          payment_channel_rates: Json;
          payment_fee: number;
          payment_fee_iva: number;
          payment_fixed_fee: number;
          rounding: string;
          updated_at: string;
          usd_exchange_rate: number | null;
          wholesale_mode: string;
          yellow_threshold: number;
        };
        Insert: {
          card_fee?: number;
          commission_absorption_policies?: Json;
          exchange_rate_updated_at?: string | null;
          financing_tariff_reference?: string | null;
          financing_tariff_updated_at?: string | null;
          green_threshold?: number;
          id?: boolean;
          min_margin?: number;
          msi_enabled?: boolean;
          msi_min_amount?: number;
          msi_rates?: Json;
          other_fee?: number;
          payment_channel_rates?: Json;
          payment_fee?: number;
          payment_fee_iva?: number;
          payment_fixed_fee?: number;
          rounding?: string;
          updated_at?: string;
          usd_exchange_rate?: number | null;
          wholesale_mode?: string;
          yellow_threshold?: number;
        };
        Update: {
          card_fee?: number;
          commission_absorption_policies?: Json;
          exchange_rate_updated_at?: string | null;
          financing_tariff_reference?: string | null;
          financing_tariff_updated_at?: string | null;
          green_threshold?: number;
          id?: boolean;
          min_margin?: number;
          msi_enabled?: boolean;
          msi_min_amount?: number;
          msi_rates?: Json;
          other_fee?: number;
          payment_channel_rates?: Json;
          payment_fee?: number;
          payment_fee_iva?: number;
          payment_fixed_fee?: number;
          rounding?: string;
          updated_at?: string;
          usd_exchange_rate?: number | null;
          wholesale_mode?: string;
          yellow_threshold?: number;
        };
        Relationships: [];
      };
      product_pricing: {
        Row: {
          add_iva: boolean;
          cost_amount: number | null;
          cost_currency: string;
          cost_price: number | null;
          created_at: string;
          exchange_rate: number | null;
          margin_manual: boolean;
          minimum_price: number | null;
          price_manual: boolean;
          product_id: string;
          profit_amount: number | null;
          real_margin: number | null;
          supplier_url: string | null;
          target_margin: number | null;
          updated_at: string;
        };
        Insert: {
          add_iva?: boolean;
          cost_amount?: number | null;
          cost_currency?: string;
          cost_price?: number | null;
          created_at?: string;
          exchange_rate?: number | null;
          margin_manual?: boolean;
          minimum_price?: number | null;
          price_manual?: boolean;
          product_id: string;
          profit_amount?: number | null;
          real_margin?: number | null;
          supplier_url?: string | null;
          target_margin?: number | null;
          updated_at?: string;
        };
        Update: {
          add_iva?: boolean;
          cost_amount?: number | null;
          cost_currency?: string;
          cost_price?: number | null;
          created_at?: string;
          exchange_rate?: number | null;
          margin_manual?: boolean;
          minimum_price?: number | null;
          price_manual?: boolean;
          product_id?: string;
          profit_amount?: number | null;
          real_margin?: number | null;
          supplier_url?: string | null;
          target_margin?: number | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_pricing_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: true;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      products: {
        Row: {
          badge: string | null;
          brand_id: string | null;
          card_price: number | null;
          category_id: string;
          created_at: string;
          description: string;
          extras: string | null;
          free_shipping: boolean;
          gallery: Json;
          graphics_card: string | null;
          height_cm: number;
          id: string;
          image_url: string | null;
          inventory_mode: string;
          is_active: boolean;
          is_featured: boolean;
          length_cm: number;
          motherboard: string | null;
          name: string;
          old_price: number | null;
          operating_system: string | null;
          pc_case: string | null;
          power_supply: string | null;
          price: number;
          processor: string | null;
          ram: string | null;
          rating: number;
          sku: string | null;
          slug: string;
          specs: Json;
          stock: number;
          storage: string | null;
          transfer_price: number | null;
          updated_at: string;
          video_url: string | null;
          warranty: string | null;
          weight_kg: number;
          wholesale_price: number | null;
          width_cm: number;
        };
        Insert: {
          badge?: string | null;
          brand_id?: string | null;
          card_price?: number | null;
          category_id: string;
          created_at?: string;
          description?: string;
          extras?: string | null;
          free_shipping?: boolean;
          gallery?: Json;
          graphics_card?: string | null;
          height_cm?: number;
          id?: string;
          image_url?: string | null;
          inventory_mode?: string;
          is_active?: boolean;
          is_featured?: boolean;
          length_cm?: number;
          motherboard?: string | null;
          name: string;
          old_price?: number | null;
          operating_system?: string | null;
          pc_case?: string | null;
          power_supply?: string | null;
          price: number;
          processor?: string | null;
          ram?: string | null;
          rating?: number;
          sku?: string | null;
          slug: string;
          specs?: Json;
          stock?: number;
          storage?: string | null;
          transfer_price?: number | null;
          updated_at?: string;
          video_url?: string | null;
          warranty?: string | null;
          weight_kg?: number;
          wholesale_price?: number | null;
          width_cm?: number;
        };
        Update: {
          badge?: string | null;
          brand_id?: string | null;
          card_price?: number | null;
          category_id?: string;
          created_at?: string;
          description?: string;
          extras?: string | null;
          free_shipping?: boolean;
          gallery?: Json;
          graphics_card?: string | null;
          height_cm?: number;
          id?: string;
          image_url?: string | null;
          inventory_mode?: string;
          is_active?: boolean;
          is_featured?: boolean;
          length_cm?: number;
          motherboard?: string | null;
          name?: string;
          old_price?: number | null;
          operating_system?: string | null;
          pc_case?: string | null;
          power_supply?: string | null;
          price?: number;
          processor?: string | null;
          ram?: string | null;
          rating?: number;
          sku?: string | null;
          slug?: string;
          specs?: Json;
          stock?: number;
          storage?: string | null;
          transfer_price?: number | null;
          updated_at?: string;
          video_url?: string | null;
          warranty?: string | null;
          weight_kg?: number;
          wholesale_price?: number | null;
          width_cm?: number;
        };
        Relationships: [
          {
            foreignKeyName: "products_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          avatar_url: string | null;
          created_at: string;
          full_name: string | null;
          id: string;
          updated_at: string;
        };
        Insert: {
          avatar_url?: string | null;
          created_at?: string;
          full_name?: string | null;
          id: string;
          updated_at?: string;
        };
        Update: {
          avatar_url?: string | null;
          created_at?: string;
          full_name?: string | null;
          id?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      services: {
        Row: {
          created_at: string;
          description: string;
          id: string;
          is_active: boolean;
          name: string;
          price: string;
          slug: string;
          sort_order: number;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          description?: string;
          id?: string;
          is_active?: boolean;
          name: string;
          price?: string;
          slug: string;
          sort_order?: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string;
          id?: string;
          is_active?: boolean;
          name?: string;
          price?: string;
          slug?: string;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      site_settings: {
        Row: {
          enabled_payment_methods: string[];
          id: boolean;
          layaway_enabled: boolean;
          layaway_info_text: string;
          maintenance_message: string;
          maintenance_mode: boolean;
          maintenance_title: string;
          msi_enabled_months: number[];
          transfer_discount: number;
          transfer_enabled: boolean;
          updated_at: string;
          wholesale_discount: number;
          wholesale_enabled: boolean;
          wholesale_min_qty: number;
        };
        Insert: {
          enabled_payment_methods?: string[];
          id?: boolean;
          layaway_enabled?: boolean;
          layaway_info_text?: string;
          maintenance_message?: string;
          maintenance_mode?: boolean;
          maintenance_title?: string;
          msi_enabled_months?: number[];
          transfer_discount?: number;
          transfer_enabled?: boolean;
          updated_at?: string;
          wholesale_discount?: number;
          wholesale_enabled?: boolean;
          wholesale_min_qty?: number;
        };
        Update: {
          enabled_payment_methods?: string[];
          id?: boolean;
          layaway_enabled?: boolean;
          layaway_info_text?: string;
          maintenance_message?: string;
          maintenance_mode?: boolean;
          maintenance_title?: string;
          msi_enabled_months?: number[];
          transfer_discount?: number;
          transfer_enabled?: boolean;
          updated_at?: string;
          wholesale_discount?: number;
          wholesale_enabled?: boolean;
          wholesale_min_qty?: number;
        };
        Relationships: [];
      };
      user_roles: {
        Row: {
          created_at: string;
          id: string;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Insert: {
          created_at?: string;
          id?: string;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          role?: Database["public"]["Enums"]["app_role"];
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      cancel_manual_order_atomic: {
        Args: {
          p_operation_key: string;
          p_order_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      category_margins_for: {
        Args: { p_category_id: string };
        Returns: {
          margin: number;
          wholesale_margin: number;
        }[];
      };
      confirm_manual_order_payment_atomic: {
        Args: {
          p_admin_notes?: string | null;
          p_operation_key: string;
          p_order_id: string;
          p_payment_reference?: string | null;
        };
        Returns: Json;
      };
      cost_in_mxn: {
        Args: {
          amount: number;
          currency: string;
          rate: number;
          with_iva: boolean;
        };
        Returns: number;
      };
      create_manual_order_atomic: {
        Args: {
          p_operation_key: string;
          p_payload: Json;
        };
        Returns: Json;
      };
      get_assembly_history_protection_status: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      list_admin_registered_customers: {
        Args: Record<PropertyKey, never>;
        Returns: {
          email: string | null;
          full_name: string | null;
          id: string;
        }[];
      };
      recalc_product_sale_price: {
        Args: { p_product_id: string };
        Returns: undefined;
      };
      reconstruct_legacy_assembly_snapshot_atomic: {
        Args: {
          p_components: Json;
          p_confirm_reconstruction: boolean;
          p_evidence_reference: string;
          p_operation_key?: string | null;
          p_order_id: string;
          p_order_item_id: string;
          p_quote_customer_name?: string | null;
          p_quote_folio?: string | null;
          p_quote_notes?: string | null;
          p_quote_project_name?: string | null;
          p_quoted_gain_percent?: number;
          p_quoted_unit_total?: number | null;
          p_reason: string;
        };
        Returns: Json;
      };
      round_catalog_price: {
        Args: { cost: number; margin: number; mode: string };
        Returns: number;
      };
      set_daily_usd_exchange_rate: { Args: { rate: number }; Returns: number };
      transition_manual_order_status_atomic: {
        Args: {
          p_notes?: string | null;
          p_operation_key: string;
          p_order_id: string;
          p_shipping_carrier?: string | null;
          p_to_status: string;
          p_tracking_number?: string | null;
        };
        Returns: Json;
      };
      update_order_operational_fields_atomic: {
        Args: {
          p_actual_commission_amount?: number | null;
          p_actual_net_amount?: number | null;
          p_admin_notes?: string | null;
          p_expected_updated_at: string;
          p_notes?: string | null;
          p_order_id: string;
          p_payment_reference?: string | null;
          p_shipping_carrier?: string | null;
          p_tracking_number?: string | null;
        };
        Returns: Json;
      };
      update_pending_manual_order_atomic: {
        Args: {
          p_order_id: string;
          p_payload: Json;
        };
        Returns: Json;
      };
    };
    Enums: {
      app_role: "admin" | "moderator" | "user";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "moderator", "user"],
    },
  },
} as const;
